import { createHash, randomBytes } from 'node:crypto'
import { generateOpaqueToken, hashToken } from '../auth/tokens.js'
import { HttpError } from '../errors/http-error.js'
import type { ReportActor } from '../reports/repository.js'
import type { ReportService } from '../reports/service.js'
import {
  buildZipCentralSegment,
  buildZipSegment,
  safeZipName,
  type ZipSegmentDescriptor,
} from '../reports/zip.js'
import {
  sha256,
  type StorageAdapter,
} from '../storage/storage.js'
import type {
  PrinterArchiveJobRecord,
  PrinterArchiveRepository,
  PrinterArchiveStatus,
} from './archive-repository.js'
import type {
  PrinterAuditEntry,
  PrinterSessionContext,
} from './repository.js'

export interface PublicPrinterArchiveJob {
  id: string
  status: PrinterArchiveStatus
  stage: string
  fileName: string
  academicTermId: string
  classId: string | null
  versionSetHash: string
  totalEntries: number
  completedEntries: number
  progress: number
  includedCount: number
  excludedCount: number
  excluded: Array<{
    reportCardId: string
    pupilName: string
    admissionNumber: string
    className: string
    reason: string
  }>
  totalBytes: number
  completedBytes: number
  error: string | null
  attempts: number
  createdAt: string
  updatedAt: string
  expiresAt: string
  completedAt: string | null
  ready: boolean
  downloadToken: string | null
  downloadExpiresAt: string | null
}

export interface PrinterArchiveDownload {
  job: PrinterArchiveJobRecord
  keys: string[]
  fileName: string
  byteSize: number
}

export interface PrinterArchiveServiceOptions {
  repository: PrinterArchiveRepository
  reports: ReportService
  storage: StorageAdapter
  now?: () => Date
  /** How long a completed job stays downloadable. */
  jobTtlMs?: number
  /** How long an issued download token remains valid. */
  downloadTtlMs?: number
  /** Worker lease duration. */
  leaseTtlMs?: number
  /** Bounded number of entries processed per worker invocation. */
  maxEntriesPerRun?: number
  audit?: (entry: PrinterAuditEntry) => Promise<void>
  /** Invoked after a job is created or retried so the runtime can kick a worker. */
  onJobReadyToProcess?: (jobId: string) => void
}

const STAGE_LABELS: Record<PrinterArchiveStatus, string> = {
  PREPARING: 'Preparing archive',
  COLLECTING: 'Collecting reports',
  COMPRESSING: 'Compressing reports',
  READY: 'Ready',
  DOWNLOADING: 'Downloading',
  FAILED: 'Failed',
  EXPIRED: 'Expired',
}

function archivePrefix(schoolId: string, jobId: string): string {
  return `schools/${schoolId}/printer-archives/${jobId}/`
}

function errorMessage(error: unknown): string {
  if (error instanceof HttpError) {
    return error.message.slice(0, 1000)
  }

  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.slice(0, 1000)
  }

  return 'Archive preparation failed'
}

/**
 * Durable External Printer archive orchestration.
 *
 * Creating a job resolves and pins an immutable version manifest, then returns
 * immediately. A protected bounded worker packages each released PDF into a
 * private ZIP segment, resumes from persisted progress across invocations and
 * only marks the job READY after every segment and the central directory have
 * been stored and verified.
 */
export class PrinterArchiveService {
  private readonly repository: PrinterArchiveRepository
  private readonly reports: ReportService
  private readonly storage: StorageAdapter
  private readonly now: () => Date
  private readonly jobTtlMs: number
  private readonly downloadTtlMs: number
  private readonly leaseTtlMs: number
  private readonly maxEntriesPerRun: number
  private readonly audit: (entry: PrinterAuditEntry) => Promise<void>
  private readonly onJobReadyToProcess?: (jobId: string) => void
  /** Serialises concurrent creates for the same grant/scope in this process. */
  private readonly createLocks = new Map<string, Promise<void>>()

  constructor(options: PrinterArchiveServiceOptions) {
    this.repository = options.repository
    this.reports = options.reports
    this.storage = options.storage
    this.now = options.now ?? (() => new Date())
    this.jobTtlMs = options.jobTtlMs ?? 6 * 60 * 60 * 1000
    this.downloadTtlMs = options.downloadTtlMs ?? 15 * 60 * 1000
    this.leaseTtlMs = options.leaseTtlMs ?? 2 * 60 * 1000
    this.maxEntriesPerRun = options.maxEntriesPerRun ?? 200
    this.audit = options.audit ?? (async () => undefined)
    this.onJobReadyToProcess = options.onJobReadyToProcess
  }

  private reportActor(session: PrinterSessionContext): ReportActor {
    return {
      schoolId: session.schoolId,
      userId: session.grantId,
      membershipId: null,
      role: 'SCHOOL_ADMIN',
    }
  }

  private async record(entry: PrinterAuditEntry): Promise<void> {
    await this.audit(entry).catch(() => undefined)
  }

  private async ownedJob(
    session: PrinterSessionContext,
    jobId: string,
  ): Promise<PrinterArchiveJobRecord> {
    const job = await this.repository.find(jobId)

    if (
      !job ||
      job.schoolId !== session.schoolId ||
      job.grantId !== session.grantId ||
      job.academicTermId !== session.academicTermId ||
      job.academicYearId !== session.academicYearId
    ) {
      throw new HttpError(404, 'Archive job not found')
    }

    return job
  }

  private async expireIfNeeded(
    job: PrinterArchiveJobRecord,
  ): Promise<PrinterArchiveJobRecord> {
    if (job.status === 'EXPIRED') {
      return job
    }

    if (job.expiresAt.getTime() <= this.now().getTime()) {
      await this.deleteJobObjects(job)
      const updated = await this.repository.update(job.id, {
        status: 'EXPIRED',
        workerLeaseUntil: null,
        workerOwner: null,
      })
      return updated ?? { ...job, status: 'EXPIRED' }
    }

    return job
  }

  private async deleteJobObjects(job: PrinterArchiveJobRecord): Promise<void> {
    const prefix = archivePrefix(job.schoolId, job.id)
    const keys = [
      ...job.manifest.entries
        .map((entry) => entry.segmentKey)
        .filter((key): key is string => Boolean(key)),
      ...(job.centralKey ? [job.centralKey] : []),
    ]

    for (const key of keys) {
      if (!key.startsWith(prefix)) {
        continue
      }

      await this.storage.deleteObject(key).catch(() => undefined)
    }
  }

  private async issueDownloadToken(
    job: PrinterArchiveJobRecord,
  ): Promise<{ job: PrinterArchiveJobRecord; token: string | null }> {
    if (job.status !== 'READY') {
      return { job, token: null }
    }

    const now = this.now()
    const token = generateOpaqueToken()
    const downloadExpiresAt = new Date(
      Math.min(
        now.getTime() + this.downloadTtlMs,
        job.expiresAt.getTime(),
      ),
    )

    const updated = await this.repository.update(job.id, {
      downloadTokenHash: hashToken(token),
      downloadExpiresAt,
    })

    return {
      job: updated ?? job,
      token,
    }
  }

  private toPublic(
    job: PrinterArchiveJobRecord,
    downloadToken: string | null,
  ): PublicPrinterArchiveJob {
    const totalEntries = Math.max(job.totalEntries, job.manifest.entries.length)
    const completedEntries = Math.min(job.completedEntries, totalEntries)

    return {
      id: job.id,
      status: job.status,
      stage: STAGE_LABELS[job.status],
      fileName: job.fileName,
      academicTermId: job.academicTermId,
      classId: job.classId,
      versionSetHash: job.versionSetHash,
      totalEntries,
      completedEntries,
      progress:
        job.status === 'READY' || job.status === 'DOWNLOADING'
          ? 100
          : totalEntries === 0
            ? 0
            : Math.min(
                99,
                Math.round((completedEntries / totalEntries) * 100),
              ),
      includedCount: job.includedCount,
      excludedCount: job.excludedCount,
      excluded: job.manifest.excluded,
      totalBytes: job.totalBytes,
      completedBytes: job.completedBytes,
      error: job.error,
      attempts: job.attempts,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
      expiresAt: job.expiresAt.toISOString(),
      completedAt: job.completedAt?.toISOString() ?? null,
      ready: job.status === 'READY' || job.status === 'DOWNLOADING',
      downloadToken: job.status === 'READY' ? downloadToken : null,
      downloadExpiresAt:
        job.status === 'READY'
          ? (job.downloadExpiresAt?.toISOString() ?? null)
          : null,
    }
  }

  async create(
    session: PrinterSessionContext,
    classId?: string,
  ): Promise<PublicPrinterArchiveJob> {
    const scopeKey = classId ? `class:${classId}` : 'term'
    const lockKey = `${session.grantId}:${scopeKey}`
    const previous = this.createLocks.get(lockKey) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const chained = previous.then(() => gate)
    this.createLocks.set(lockKey, chained)
    await previous

    try {
      return await this.createUnlocked(session, classId, scopeKey)
    } finally {
      release()
      if (this.createLocks.get(lockKey) === chained) {
        this.createLocks.delete(lockKey)
      }
    }
  }

  private async createUnlocked(
    session: PrinterSessionContext,
    classId: string | undefined,
    scopeKey: string,
  ): Promise<PublicPrinterArchiveJob> {
    const now = this.now()
    const actor = this.reportActor(session)
    const { items, excluded } = await this.reports.resolveArchiveSources(
      actor,
      {
        academicTermId: session.academicTermId,
        classId,
      },
    )

    if (items.length === 0) {
      throw new HttpError(
        404,
        'No released reports are available for the selected scope.',
      )
    }

    const versionSetHash = sha256(
      Buffer.from(
        JSON.stringify(
          items
            .map(
              (item) =>
                `${item.card.id}:${item.version.version}:${item.version.checksum}`,
            )
            .sort(),
        ),
      ),
    )

    const reusable = await this.repository.findReusable({
      schoolId: session.schoolId,
      grantId: session.grantId,
      scopeKey,
      versionSetHash,
      now,
    })

    if (reusable) {
      const { job, token } = await this.issueDownloadToken(reusable)
      return this.toPublic(job, token)
    }

    // A changed version set supersedes earlier jobs for this grant/scope.
    const superseded = await this.repository.expireOtherVersions({
      schoolId: session.schoolId,
      grantId: session.grantId,
      scopeKey,
      keepVersionSetHash: versionSetHash,
      now,
    })

    for (const old of superseded) {
      await this.deleteJobObjects(old)
    }

    const usedNames = new Set<string>()
    const entries = items.map((item) => {
      const baseName = safeZipName(
        `${item.card.pupilName} - ${item.card.admissionNumber}`,
        `report-${item.card.id.slice(0, 8)}`,
      )
      let fileName = `${baseName}.pdf`
      let suffix = 2

      while (usedNames.has(fileName)) {
        fileName = `${baseName} (${suffix}).pdf`
        suffix += 1
      }

      usedNames.add(fileName)
      return {
        reportCardId: item.card.id,
        pupilId: item.card.pupilId,
        pupilName: item.card.pupilName,
        admissionNumber: item.card.admissionNumber,
        className: item.card.className,
        version: item.version.version,
        pageCount: item.version.pageCount,
        fileName,
        crc32: 0,
        byteSize: 0,
        localOffset: 0,
        localSize: 0,
        segmentKey: null,
      }
    })

    const id = randomBytes(24).toString('hex')
    const created = await this.repository.create({
      id,
      schoolId: session.schoolId,
      grantId: session.grantId,
      sessionId: session.sessionId,
      academicYearId: session.academicYearId,
      academicTermId: session.academicTermId,
      classId: classId ?? null,
      scopeKey,
      versionSetHash,
      manifest: {
        entries,
        excluded: excluded.map((item) => ({
          reportCardId: item.reportCardId,
          pupilName: item.pupilName,
          admissionNumber: item.admissionNumber,
          className: item.className,
          reason: item.reason,
        })),
      },
      fileName: classId
        ? `class-${classId.slice(0, 8)}-reports.zip`
        : 'term-reports.zip',
      totalEntries: entries.length,
      includedCount: entries.length,
      excludedCount: excluded.length,
      expiresAt: new Date(now.getTime() + this.jobTtlMs),
    })

    if (created.id !== id) {
      // Another instance won the concurrent create race for the exact same
      // version set; resume its status instead of duplicating the job.
      const { job, token } = await this.issueDownloadToken(created)
      return this.toPublic(job, token)
    }

    await this.record({
      schoolId: session.schoolId,
      action: 'PRINTER_ARCHIVE_REQUESTED',
      entityType: 'PrinterArchiveJob',
      entityId: created.id,
      metadata: {
        sessionId: session.sessionId,
        grantId: session.grantId,
        academicTermId: session.academicTermId,
        classId: classId ?? null,
        included: entries.length,
        excluded: excluded.length,
        versionSetHash,
      },
    })

    this.onJobReadyToProcess?.(created.id)

    return this.toPublic(created, null)
  }

  async status(
    session: PrinterSessionContext,
    jobId: string,
  ): Promise<PublicPrinterArchiveJob> {
    let job = await this.ownedJob(session, jobId)
    job = await this.expireIfNeeded(job)

    if (job.status === 'READY') {
      const { job: updated, token } = await this.issueDownloadToken(job)
      return this.toPublic(updated, token)
    }

    return this.toPublic(job, null)
  }

  async retry(
    session: PrinterSessionContext,
    jobId: string,
  ): Promise<PublicPrinterArchiveJob> {
    let job = await this.ownedJob(session, jobId)
    job = await this.expireIfNeeded(job)

    if (job.status === 'EXPIRED') {
      throw new HttpError(410, 'This archive has expired. Request a new one.')
    }

    if (job.status !== 'FAILED') {
      const { job: tokenJob, token } = await this.issueDownloadToken(job)
      return this.toPublic(tokenJob, token)
    }

    const updated = await this.repository.update(job.id, {
      status: 'PREPARING',
      error: null,
      completedAt: null,
      workerOwner: null,
      workerLeaseUntil: null,
    })

    this.onJobReadyToProcess?.(job.id)

    return this.toPublic(updated ?? { ...job, status: 'PREPARING' }, null)
  }

  async prepareDownload(
    session: PrinterSessionContext,
    jobId: string,
    token: string | null,
  ): Promise<PrinterArchiveDownload> {
    let job = await this.ownedJob(session, jobId)
    job = await this.expireIfNeeded(job)

    if (job.status === 'EXPIRED') {
      throw new HttpError(410, 'This archive has expired. Request a new one.')
    }

    if (job.status === 'FAILED') {
      throw new HttpError(
        409,
        'This archive failed to prepare. Retry it before downloading.',
      )
    }

    if (job.status !== 'READY' && job.status !== 'DOWNLOADING') {
      throw new HttpError(409, 'This archive is not ready yet.')
    }

    if (
      !job.downloadTokenHash ||
      !job.downloadExpiresAt ||
      job.downloadExpiresAt.getTime() <= this.now().getTime() ||
      !token ||
      hashToken(token) !== job.downloadTokenHash
    ) {
      throw new HttpError(
        403,
        'The archive download link is invalid or has expired.',
      )
    }

    const keys = job.manifest.entries.map((entry) => entry.segmentKey)
    const centralKey = job.centralKey
    const segmentKeys = keys.filter((key): key is string => Boolean(key))

    if (
      segmentKeys.length !== job.manifest.entries.length ||
      !centralKey ||
      job.manifest.entries.some((entry) => !entry.segmentKey) ||
      !job.byteSize
    ) {
      throw new HttpError(409, 'This archive is incomplete.')
    }

    if (job.status === 'READY') {
      await this.repository.update(job.id, { status: 'DOWNLOADING' })
    }

    await this.record({
      schoolId: session.schoolId,
      action: 'PRINTER_ARCHIVE_DOWNLOADED',
      entityType: 'PrinterArchiveJob',
      entityId: job.id,
      metadata: {
        sessionId: session.sessionId,
        grantId: session.grantId,
        included: job.includedCount,
        excluded: job.excludedCount,
      },
    })

    return {
      job,
      keys: [...segmentKeys, centralKey],
      fileName: job.fileName,
      byteSize: job.byteSize,
    }
  }

  async finishDownload(jobId: string): Promise<void> {
    const job = await this.repository.find(jobId)

    if (job && job.status === 'DOWNLOADING') {
      await this.repository.update(jobId, { status: 'READY' })
    }
  }

  /**
   * Bounded resumable worker pass. Processes one or more runnable jobs,
   * persists after each entry and stops cleanly at the invocation deadline.
   */
  async runWorker(
    options: { jobId?: string; maxJobs?: number; timeBudgetMs?: number } = {},
  ): Promise<{
    jobId: string
    processed: number
    status: PrinterArchiveStatus | null
    error: string | null
  }[]> {
    const startedAt = this.now().getTime()
    const budget = Math.max(1, options.timeBudgetMs ?? 50_000)
    const deadline = startedAt + budget
    const owner = randomBytes(12).toString('hex')
    const results: Array<{
      jobId: string
      processed: number
      status: PrinterArchiveStatus | null
      error: string | null
    }> = []

    if (options.jobId) {
      const job = await this.repository.find(options.jobId)
      results.push(await this.runJob(job, owner, deadline))
      return results
    }

    const runnable = await this.repository.listRunnable(
      this.now(),
      options.maxJobs ?? 2,
    )

    for (const candidate of runnable) {
      if (results.length > 0 && this.now().getTime() >= deadline) {
        break
      }

      const claimed = await this.repository.claim(candidate.id, {
        owner,
        leaseUntil: new Date(this.now().getTime() + this.leaseTtlMs),
        now: this.now(),
      })

      if (!claimed) {
        continue
      }

      results.push(await this.processClaimed(claimed, owner, deadline))
    }

    return results
  }

  private async runJob(
    job: PrinterArchiveJobRecord | null,
    owner: string,
    deadline: number,
  ): Promise<{
    jobId: string
    processed: number
    status: PrinterArchiveStatus | null
    error: string | null
  }> {
    if (!job) {
      return { jobId: '', processed: 0, status: null, error: 'Job not found' }
    }

    const claimed = await this.repository.claim(job.id, {
      owner,
      leaseUntil: new Date(this.now().getTime() + this.leaseTtlMs),
      now: this.now(),
    })

    if (!claimed) {
      return {
        jobId: job.id,
        processed: 0,
        status: job.status,
        error: null,
      }
    }

    return this.processClaimed(claimed, owner, deadline)
  }

  private async processClaimed(
    job: PrinterArchiveJobRecord,
    owner: string,
    deadline: number,
  ): Promise<{
    jobId: string
    processed: number
    status: PrinterArchiveStatus | null
    error: string | null
  }> {
    const session: PrinterSessionContext = {
      sessionId: job.sessionId,
      grantId: job.grantId,
      sessionExpiresAt: job.expiresAt,
      sessionRevokedAt: null,
      lastUsedAt: job.updatedAt,
      grantExpiresAt: job.expiresAt,
      grantRevokedAt: null,
      schoolId: job.schoolId,
      schoolName: '',
      schoolSlug: '',
      academicYearId: job.academicYearId,
      academicYearName: '',
      academicTermId: job.academicTermId,
      academicTermName: '',
      printerName: null,
    }
    const actor = this.reportActor(session)
    let processed = 0

    try {
      if (job.status === 'PREPARING') {
        await this.repository.update(job.id, {
          status: 'COLLECTING',
          startedAt: this.now(),
          error: null,
          workerOwner: owner,
          workerLeaseUntil: new Date(this.now().getTime() + this.leaseTtlMs),
        })
      }

      const { items, excluded } = await this.reports.resolveArchiveSources(
        actor,
        {
          academicTermId: job.academicTermId,
          classId: job.classId ?? undefined,
        },
      )
      const currentHash = sha256(
        Buffer.from(
          JSON.stringify(
            items
              .map(
                (item) =>
                  `${item.card.id}:${item.version.version}:${item.version.checksum}`,
              )
              .sort(),
          ),
        ),
      )

      if (currentHash !== job.versionSetHash) {
        throw new HttpError(
          409,
          'Released report versions changed while this archive was being prepared. Request a new archive.',
        )
      }

      const sourcesByKey = new Map(
        items.map((item) => [
          `${item.card.id}:${item.version.version}`,
          item,
        ]),
      )

      let manifest = job.manifest
      let completedBytes = job.completedBytes
      let completedEntries = job.completedEntries

      // Recompute offsets from whatever was already persisted so a resumed run
      // continues at the exact byte boundary.
      completedBytes = manifest.entries.reduce(
        (total, entry) =>
          entry.segmentKey ? total + entry.localSize : total,
        0,
      )
      completedEntries = manifest.entries.filter(
        (entry) => entry.segmentKey,
      ).length

      for (let index = 0; index < manifest.entries.length; index += 1) {
        const entry = manifest.entries[index]!

        if (entry.segmentKey) {
          continue
        }

        if (
          this.now().getTime() >= deadline ||
          processed >= this.maxEntriesPerRun
        ) {
          break
        }

        const source = sourcesByKey.get(
          `${entry.reportCardId}:${entry.version}`,
        )

        if (!source) {
          throw new HttpError(
            409,
            `Report version ${entry.version} for ${entry.pupilName} is no longer available. Request a new archive.`,
          )
        }

        const rendered = await this.reports.renderArchiveEntry(actor, source)
        const { segment, descriptor } = buildZipSegment(
          { name: entry.fileName, data: rendered.data },
          completedBytes,
        )
        const segmentKey = `${archivePrefix(job.schoolId, job.id)}entries/${index}.zip`
        const stored = await this.storage.putObject(
          segmentKey,
          segment,
          'application/octet-stream',
        )

        const nextEntry = {
          ...entry,
          crc32: descriptor.crc32,
          byteSize: descriptor.byteSize,
          localOffset: descriptor.localOffset,
          localSize: descriptor.localSize,
          segmentKey: stored.key,
        }

        manifest = {
          entries: manifest.entries.map((item, itemIndex) =>
            itemIndex === index ? nextEntry : item,
          ),
          excluded,
        }
        completedBytes = descriptor.localOffset + descriptor.localSize
        completedEntries += 1
        processed += 1

        await this.repository.update(job.id, {
          manifest,
          completedEntries,
          completedBytes,
          totalBytes: completedBytes,
          workerOwner: owner,
          workerLeaseUntil: new Date(
            this.now().getTime() + this.leaseTtlMs,
          ),
        })
      }

      const allComplete = manifest.entries.every((entry) => entry.segmentKey)

      if (!allComplete) {
        // Persist the latest manifest/exclusions and let a later invocation
        // resume; never mark a partial archive READY. Clear the lease so the
        // next scheduler pass can continue immediately.
        await this.repository.update(job.id, {
          status: 'COLLECTING',
          manifest,
          completedEntries,
          completedBytes,
          totalBytes: completedBytes,
          includedCount: manifest.entries.length,
          excludedCount: excluded.length,
          workerOwner: null,
          workerLeaseUntil: null,
        })
        return {
          jobId: job.id,
          processed,
          status: 'COLLECTING',
          error: null,
        }
      }

      await this.repository.update(job.id, {
        status: 'COMPRESSING',
        manifest,
        completedEntries,
        completedBytes,
        includedCount: manifest.entries.length,
        excludedCount: excluded.length,
        workerLeaseUntil: new Date(this.now().getTime() + this.leaseTtlMs),
      })

      const descriptors: ZipSegmentDescriptor[] = manifest.entries.map(
        (entry) => ({
          name: entry.fileName,
          crc32: entry.crc32,
          byteSize: entry.byteSize,
          localOffset: entry.localOffset,
          localSize: entry.localSize,
        }),
      )
      const central = buildZipCentralSegment(descriptors)
      const centralKey = `${archivePrefix(job.schoolId, job.id)}central.zip`
      const centralStored = await this.storage.putObject(
        centralKey,
        central,
        'application/octet-stream',
      )

      // Verify every stored object and compute the archive checksum by
      // streaming one segment at a time (never the whole archive in memory).
      const hash = createHash('sha256')
      let byteSize = 0

      for (const entry of manifest.entries) {
        const data = await this.storage.getObject(entry.segmentKey!)

        if (!data || data.length !== entry.localSize) {
          throw new HttpError(
            500,
            `Archive segment for ${entry.pupilName} failed verification.`,
          )
        }

        hash.update(data)
        byteSize += data.length
      }

      hash.update(central)
      byteSize += central.length
      const checksum = hash.digest('hex')

      const verifiedCentral = await this.storage.statObject(centralKey)

      if (
        !verifiedCentral ||
        verifiedCentral.byteSize !== central.length ||
        (verifiedCentral.checksum !== null &&
          verifiedCentral.checksum !== centralStored.checksum)
      ) {
        throw new HttpError(
          500,
          'The archive central directory failed storage verification.',
        )
      }

      const ready = await this.repository.update(job.id, {
        status: 'READY',
        manifest,
        totalEntries: manifest.entries.length,
        completedEntries: manifest.entries.length,
        totalBytes: byteSize,
        completedBytes: byteSize,
        includedCount: manifest.entries.length,
        excludedCount: excluded.length,
        checksum,
        byteSize,
        objectKey: archivePrefix(job.schoolId, job.id),
        centralKey,
        error: null,
        completedAt: this.now(),
        workerOwner: null,
        workerLeaseUntil: null,
      })

      await this.record({
        schoolId: job.schoolId,
        action: 'PRINTER_ARCHIVE_READY',
        entityType: 'PrinterArchiveJob',
        entityId: job.id,
        metadata: {
          included: manifest.entries.length,
          excluded: excluded.length,
          byteSize,
          attempts: ready?.attempts ?? job.attempts,
        },
      })

      return {
        jobId: job.id,
        processed,
        status: 'READY',
        error: null,
      }
    } catch (error) {
      const message = errorMessage(error)
      await this.repository.update(job.id, {
        status: 'FAILED',
        error: message,
        workerOwner: null,
        workerLeaseUntil: null,
        completedAt: this.now(),
      })
      return {
        jobId: job.id,
        processed,
        status: 'FAILED',
        error: message,
      }
    }
  }

  /**
   * Cleans up expired jobs and their private objects. Only objects under the
   * job's own archive prefix are ever deleted.
   */
  async cleanupExpired(limit = 20): Promise<number> {
    const expired = await this.repository.listExpired(this.now(), limit)

    for (const job of expired) {
      await this.deleteJobObjects(job)
      await this.repository.update(job.id, {
        status: 'EXPIRED',
        workerOwner: null,
        workerLeaseUntil: null,
        centralKey: null,
        manifest: {
          entries: job.manifest.entries.map((entry) => ({
            ...entry,
            segmentKey: null,
          })),
          excluded: job.manifest.excluded,
        },
      })
    }

    return expired.length
  }
}
