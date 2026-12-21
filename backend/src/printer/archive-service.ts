import { createHash, randomBytes } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { generateOpaqueToken, hashToken } from '../auth/tokens.js'
import { HttpError } from '../errors/http-error.js'
import { withTiming, withTimingContext } from '../lib/timing.js'
import type { ReportActor } from '../reports/repository.js'
import type { ReportService } from '../reports/service.js'
import {
  buildZipCentralSegment,
  buildZipSegment,
  safeZipName,
  zipCrc32,
  type ZipSegmentDescriptor,
} from '../reports/zip.js'
import {
  isStorageAbortError,
  sha256,
  StorageAbortError,
  StorageTimeoutError,
  type StorageAdapter,
} from '../storage/storage.js'
import type {
  PrinterArchiveJobRecord,
  PrinterArchiveJobType,
  PrinterArchiveManifest,
  PrinterArchiveRepository,
  PrinterArchiveRequesterKind,
  PrinterArchiveScopeInput,
  PrinterArchiveStatus,
} from './archive-repository.js'
import type {
  PrinterAuditEntry,
  PrinterSessionContext,
} from './repository.js'

export type ArchiveRequester =
  | PrinterSessionContext
  | { kind: 'SCHOOL_ADMIN'; actor: ReportActor }

export interface PublicPrinterArchiveJob {
  id: string
  jobType: PrinterArchiveJobType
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
  errorCategory: string | null
  failureCount: number
  nextAttemptAt: string | null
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
  /** Bounded number of work units processed per worker invocation. */
  maxEntriesPerRun?: number
  /** Maximum transient failures before a job is permanently failed. */
  maxTransientFailures?: number
  /** Base exponential backoff delay between transient retries. */
  retryBackoffMs?: number
  audit?: (entry: PrinterAuditEntry) => Promise<void>
  /** Invoked after a job is created or retried so the runtime can kick a worker. */
  onJobReadyToProcess?: (jobId: string) => void
  /**
   * Optional per-job authorization check run by the worker. Returning false
   * permanently stops the job (e.g. a revoked or expired printer grant).
   */
  authorizeRequester?: (
    job: PrinterArchiveJobRecord,
  ) => Promise<boolean> | boolean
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

const PRINT_STAGE_LABELS: Record<PrinterArchiveStatus, string> = {
  PREPARING: 'Preparing print job',
  COLLECTING: 'Collecting reports',
  COMPRESSING: 'Assembling print PDF',
  READY: 'Ready',
  DOWNLOADING: 'Downloading',
  FAILED: 'Failed',
  EXPIRED: 'Expired',
}

const STRICT_PDF_LOAD_OPTIONS = {
  ignoreEncryption: false,
  updateMetadata: false,
  throwOnInvalidObject: true,
} as const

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

function isAdminRequester(
  requester: ArchiveRequester,
): requester is { kind: 'SCHOOL_ADMIN'; actor: ReportActor } {
  return 'kind' in requester && requester.kind === 'SCHOOL_ADMIN'
}

async function loadStrictPdf(
  data: Buffer,
  label: string,
): Promise<Awaited<ReturnType<typeof PDFDocument.load>>> {
  if (
    data.length < 8 ||
    data.subarray(0, 5).toString('latin1') !== '%PDF-'
  ) {
    throw new HttpError(
      422,
      `Report PDF for ${label} is invalid or corrupt and cannot be printed.`,
    )
  }

  try {
    const document = await PDFDocument.load(data, STRICT_PDF_LOAD_OPTIONS)

    if (document.getPageCount() < 1) {
      throw new Error('PDF has no pages')
    }

    return document
  } catch (error) {
    if (error instanceof HttpError) {
      throw error
    }

    throw new HttpError(
      422,
      `Report PDF for ${label} is invalid or corrupt and cannot be printed.`,
    )
  }
}

function isTransientFailure(error: unknown): boolean {
  if (error instanceof HttpError) {
    return false
  }

  if (
    error instanceof StorageTimeoutError ||
    error instanceof StorageAbortError ||
    isStorageAbortError(error)
  ) {
    return true
  }

  if (error && typeof error === 'object') {
    const value = error as {
      name?: unknown
      code?: unknown
      $retryable?: unknown
    }

    if (value.$retryable) {
      return true
    }

    if (
      typeof value.code === 'string' &&
      [
        'ECONNRESET',
        'ETIMEDOUT',
        'EPIPE',
        'EAI_AGAIN',
        'ECONNREFUSED',
        'UND_ERR_CONNECT_TIMEOUT',
        'STORAGE_REQUEST_ABORTED',
        'STORAGE_REQUEST_TIMEOUT',
      ].includes(value.code)
    ) {
      return true
    }

    if (value.name === 'TimeoutError' || value.name === 'AbortError') {
      return true
    }
  }

  // Unexpected infrastructure failures (for example a transient database
  // connection error) are retried a bounded number of times before failing.
  return true
}

function isStorageFailure(error: unknown): boolean {
  if (
    error instanceof StorageTimeoutError ||
    error instanceof StorageAbortError ||
    isStorageAbortError(error)
  ) {
    return true
  }

  if (error && typeof error === 'object') {
    const value = error as { name?: unknown; code?: unknown; $metadata?: unknown }

    return (
      value.name === 'TimeoutError' ||
      value.name === 'AbortError' ||
      typeof value.code === 'string' &&
        value.code.startsWith('STORAGE_') ||
      Boolean(value.$metadata)
    )
  }

  return false
}

/**
 * Durable bulk report job orchestration for both printer grants and school
 * administrators.
 *
 * Creating a job resolves and pins an immutable version manifest, then returns
 * immediately. A protected bounded worker packages each released PDF into a
 * private ZIP (BULK_ZIP_DOWNLOAD) or validates and merges them into one
 * print-ready combined PDF (BULK_PRINT), resumes from persisted progress across
 * invocations and only marks the job READY after its output has been stored and
 * verified.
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
  private readonly maxTransientFailures: number
  private readonly retryBackoffMs: number
  private readonly audit: (entry: PrinterAuditEntry) => Promise<void>
  private readonly onJobReadyToProcess?: (jobId: string) => void
  private readonly authorizeRequester?: (
    job: PrinterArchiveJobRecord,
  ) => Promise<boolean> | boolean
  /** Serialises concurrent creates for the same requester/scope/type. */
  private readonly createLocks = new Map<string, Promise<void>>()

  constructor(options: PrinterArchiveServiceOptions) {
    this.repository = options.repository
    this.reports = options.reports
    this.storage = options.storage
    this.now = options.now ?? (() => new Date())
    this.jobTtlMs = options.jobTtlMs ?? 6 * 60 * 60 * 1000
    this.downloadTtlMs = options.downloadTtlMs ?? 15 * 60 * 1000
    this.leaseTtlMs = options.leaseTtlMs ?? 2 * 60 * 1000
    this.maxEntriesPerRun = Math.max(1, options.maxEntriesPerRun ?? 200)
    this.maxTransientFailures = Math.max(
      1,
      options.maxTransientFailures ?? 3,
    )
    this.retryBackoffMs = Math.max(0, options.retryBackoffMs ?? 15_000)
    this.audit = options.audit ?? (async () => undefined)
    this.onJobReadyToProcess = options.onJobReadyToProcess
    this.authorizeRequester = options.authorizeRequester
  }

  private reportActor(session: PrinterSessionContext): ReportActor {
    return {
      schoolId: session.schoolId,
      userId: session.grantId,
      membershipId: null,
      role: 'SCHOOL_ADMIN',
    }
  }

  private requesterActor(requester: ArchiveRequester): ReportActor {
    return isAdminRequester(requester)
      ? requester.actor
      : this.reportActor(requester)
  }

  private requesterKind(
    requester: ArchiveRequester,
  ): PrinterArchiveRequesterKind {
    return isAdminRequester(requester) ? 'SCHOOL_ADMIN' : 'PRINTER_GRANT'
  }

  private requesterLockKey(
    requester: ArchiveRequester,
    scopeKey: string,
    jobType: PrinterArchiveJobType,
  ): string {
    if (isAdminRequester(requester)) {
      return `admin:${requester.actor.schoolId}:${requester.actor.userId}:${scopeKey}:${jobType}`
    }

    return `printer:${requester.grantId}:${scopeKey}:${jobType}`
  }

  private scopeInput(
    requester: ArchiveRequester,
    scopeKey: string,
    jobType: PrinterArchiveJobType,
    now: Date,
    versionSetHash: string,
  ): PrinterArchiveScopeInput & { versionSetHash: string }
  private scopeInput(
    requester: ArchiveRequester,
    scopeKey: string,
    jobType: PrinterArchiveJobType,
    now: Date,
  ): PrinterArchiveScopeInput
  private scopeInput(
    requester: ArchiveRequester,
    scopeKey: string,
    jobType: PrinterArchiveJobType,
    now: Date,
    versionSetHash?: string,
  ): PrinterArchiveScopeInput & { versionSetHash?: string } {
    const base: PrinterArchiveScopeInput & { versionSetHash?: string } = {
      schoolId: isAdminRequester(requester)
        ? requester.actor.schoolId
        : requester.schoolId,
      grantId: isAdminRequester(requester) ? null : requester.grantId,
      requesterKind: this.requesterKind(requester),
      requesterUserId: isAdminRequester(requester)
        ? requester.actor.userId
        : null,
      scopeKey,
      jobType,
      now,
    }

    return versionSetHash ? { ...base, versionSetHash } : base
  }

  private async record(entry: PrinterAuditEntry): Promise<void> {
    await this.audit(entry).catch(() => undefined)
  }

  private async ownedJob(
    requester: ArchiveRequester,
    jobId: string,
  ): Promise<PrinterArchiveJobRecord> {
    const job = await this.repository.find(jobId)

    if (!job) {
      throw new HttpError(404, 'Archive job not found')
    }

    if (isAdminRequester(requester)) {
      if (
        job.schoolId !== requester.actor.schoolId ||
        job.requesterKind !== 'SCHOOL_ADMIN' ||
        job.requesterUserId !== requester.actor.userId
      ) {
        throw new HttpError(404, 'Archive job not found')
      }

      return job
    }

    if (
      job.schoolId !== requester.schoolId ||
      job.requesterKind !== 'PRINTER_GRANT' ||
      job.grantId !== requester.grantId ||
      job.academicTermId !== requester.academicTermId ||
      job.academicYearId !== requester.academicYearId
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

  private jobObjectKeys(job: PrinterArchiveJobRecord): string[] {
    const prefix = archivePrefix(job.schoolId, job.id)
    const keys = new Set<string>()
    const addIfOwned = (key: string | null | undefined): void => {
      // `objectKey` for a ZIP job is a prefix-only marker, never an object.
      if (key && key !== prefix && key.startsWith(prefix)) {
        keys.add(key)
      }
    }

    for (const entry of job.manifest.entries) {
      addIfOwned(entry.segmentKey)
    }
    addIfOwned(job.centralKey)
    addIfOwned(job.objectKey)
    addIfOwned(job.manifest.assembly?.workingKey)

    return [...keys]
  }

  private async deleteJobObjects(job: PrinterArchiveJobRecord): Promise<void> {
    for (const key of this.jobObjectKeys(job)) {
      await this.storage.deleteObject(key).catch(() => undefined)
    }
  }

  private async issueDownloadToken(
    job: PrinterArchiveJobRecord,
  ): Promise<{ job: PrinterArchiveJobRecord; token: string | null }> {
    // A download can be interrupted after the job transitioned to DOWNLOADING
    // (for example a dropped connection or a killed function). Treat that
    // state as still downloadable so a fresh time-limited token can recover it
    // instead of stranding the completed output.
    if (job.status !== 'READY' && job.status !== 'DOWNLOADING') {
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
    let completedEntries = Math.min(job.completedEntries, totalEntries)

    // While a combined print PDF is being assembled, progress reflects the
    // persisted assembly cursor rather than the already-collected count.
    if (
      job.jobType === 'BULK_PRINT' &&
      job.status === 'COMPRESSING' &&
      job.manifest.assembly
    ) {
      completedEntries = Math.min(
        job.manifest.assembly.assembledEntries,
        totalEntries,
      )
    }

    const stageLabels =
      job.jobType === 'BULK_PRINT' ? PRINT_STAGE_LABELS : STAGE_LABELS

    return {
      id: job.id,
      jobType: job.jobType,
      status: job.status,
      stage: stageLabels[job.status],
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
      errorCategory: job.errorCategory,
      failureCount: job.failureCount,
      nextAttemptAt: job.nextAttemptAt?.toISOString() ?? null,
      attempts: job.attempts,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
      expiresAt: job.expiresAt.toISOString(),
      completedAt: job.completedAt?.toISOString() ?? null,
      ready: job.status === 'READY' || job.status === 'DOWNLOADING',
      downloadToken:
        job.status === 'READY' || job.status === 'DOWNLOADING'
          ? downloadToken
          : null,
      downloadExpiresAt:
        job.status === 'READY' || job.status === 'DOWNLOADING'
          ? (job.downloadExpiresAt?.toISOString() ?? null)
          : null,
    }
  }

  async create(
    requester: ArchiveRequester,
    classId?: string,
    options: {
      jobType?: PrinterArchiveJobType
      academicTermId?: string
    } = {},
  ): Promise<PublicPrinterArchiveJob> {
    const scopeKey = classId ? `class:${classId}` : 'term'
    const jobType = options.jobType ?? 'BULK_ZIP_DOWNLOAD'
    const lockKey = this.requesterLockKey(requester, scopeKey, jobType)
    const previous = this.createLocks.get(lockKey) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const chained = previous.then(() => gate)
    this.createLocks.set(lockKey, chained)
    await previous

    try {
      return await this.createUnlocked(
        requester,
        classId,
        scopeKey,
        jobType,
        options.academicTermId,
      )
    } finally {
      release()
      if (this.createLocks.get(lockKey) === chained) {
        this.createLocks.delete(lockKey)
      }
    }
  }

  private async createUnlocked(
    requester: ArchiveRequester,
    classId: string | undefined,
    scopeKey: string,
    jobType: PrinterArchiveJobType,
    requestedTermId: string | undefined,
  ): Promise<PublicPrinterArchiveJob> {
    const now = this.now()
    const actor = this.requesterActor(requester)
    const academicTermId = isAdminRequester(requester)
      ? requestedTermId
      : requester.academicTermId

    if (!academicTermId) {
      throw new HttpError(400, 'academicTermId is required')
    }

    const { items, excluded } = await withTiming(
      'archive.resolve_sources',
      () =>
        this.reports.resolveArchiveSources(actor, {
          academicTermId,
          classId,
        }),
    )

    if (items.length === 0) {
      throw new HttpError(
        404,
        'No released reports are available for the selected scope.',
      )
    }

    const academicYearId = isAdminRequester(requester)
      ? items[0]!.card.academicYearId
      : requester.academicYearId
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

    const reusable = await withTiming('archive.find_reusable', () =>
      this.repository.findReusable(
        this.scopeInput(requester, scopeKey, jobType, now, versionSetHash),
      ),
    )

    if (reusable) {
      const { job, token } = await this.issueDownloadToken(reusable)
      return this.toPublic(job, token)
    }

    // A changed version set supersedes earlier jobs for this requester/scope.
    const superseded = await withTiming('archive.expire_old_versions', () =>
      this.repository.expireOtherVersions({
        ...this.scopeInput(requester, scopeKey, jobType, now),
        keepVersionSetHash: versionSetHash,
      }),
    )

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

    const manifest: PrinterArchiveManifest = {
      entries,
      excluded: excluded.map((item) => ({
        reportCardId: item.reportCardId,
        pupilName: item.pupilName,
        admissionNumber: item.admissionNumber,
        className: item.className,
        reason: item.reason,
      })),
      ...(jobType === 'BULK_PRINT'
        ? { assembly: { assembledEntries: 0, workingKey: null } }
        : {}),
    }

    const scope = classId ? `class-${classId.slice(0, 8)}` : 'term'
    const id = randomBytes(24).toString('hex')
    const created = await withTiming('archive.create_job', () =>
      this.repository.create({
        id,
        schoolId: actor.schoolId,
        grantId: isAdminRequester(requester) ? null : requester.grantId,
        sessionId: isAdminRequester(requester)
          ? null
          : requester.sessionId,
        jobType,
        requesterKind: this.requesterKind(requester),
        requesterUserId: isAdminRequester(requester) ? actor.userId : null,
        requesterMembershipId: isAdminRequester(requester)
          ? actor.membershipId
          : null,
        academicYearId,
        academicTermId,
        classId: classId ?? null,
        scopeKey,
        versionSetHash,
        manifest,
        fileName:
          jobType === 'BULK_PRINT'
            ? `${scope}-reports.pdf`
            : `${scope}-reports.zip`,
        totalEntries: entries.length,
        includedCount: entries.length,
        excludedCount: excluded.length,
        expiresAt: new Date(now.getTime() + this.jobTtlMs),
      }),
    )

    if (created.id !== id) {
      // Another instance won the concurrent create race for the exact same
      // version set; resume its status instead of duplicating the job.
      const { job, token } = await this.issueDownloadToken(created)
      return this.toPublic(job, token)
    }

    await this.record({
      schoolId: actor.schoolId,
      ...(isAdminRequester(requester)
        ? { actorUserId: actor.userId }
        : {}),
      action: 'PRINTER_ARCHIVE_REQUESTED',
      entityType: 'PrinterArchiveJob',
      entityId: created.id,
      metadata: {
        ...(isAdminRequester(requester)
          ? {
              requesterKind: 'SCHOOL_ADMIN',
              requesterUserId: actor.userId,
              requesterMembershipId: actor.membershipId,
            }
          : {
              sessionId: requester.sessionId,
              grantId: requester.grantId,
            }),
        jobType,
        academicTermId,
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
    requester: ArchiveRequester,
    jobId: string,
  ): Promise<PublicPrinterArchiveJob> {
    let job = await this.ownedJob(requester, jobId)
    job = await this.expireIfNeeded(job)

    if (job.status === 'READY' || job.status === 'DOWNLOADING') {
      const { job: updated, token } = await this.issueDownloadToken(job)
      return this.toPublic(updated, token)
    }

    return this.toPublic(job, null)
  }

  async retry(
    requester: ArchiveRequester,
    jobId: string,
  ): Promise<PublicPrinterArchiveJob> {
    let job = await this.ownedJob(requester, jobId)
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
      errorCategory: null,
      failureCount: 0,
      nextAttemptAt: null,
      completedAt: null,
      workerOwner: null,
      workerLeaseUntil: null,
    })

    this.onJobReadyToProcess?.(job.id)

    return this.toPublic(updated ?? { ...job, status: 'PREPARING' }, null)
  }

  async prepareDownload(
    requester: ArchiveRequester,
    jobId: string,
    token: string | null,
  ): Promise<PrinterArchiveDownload> {
    let job = await this.ownedJob(requester, jobId)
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

    const prefix = archivePrefix(job.schoolId, job.id)
    let keys: string[]

    if (job.jobType === 'BULK_PRINT') {
      if (
        !job.objectKey ||
        !job.objectKey.startsWith(prefix) ||
        !job.byteSize ||
        !job.checksum
      ) {
        throw new HttpError(409, 'This print job is incomplete.')
      }

      keys = [job.objectKey]
    } else {
      const segmentKeys = job.manifest.entries
        .map((entry) => entry.segmentKey)
        .filter((key): key is string => Boolean(key))
      const centralKey = job.centralKey

      if (
        segmentKeys.length !== job.manifest.entries.length ||
        !centralKey ||
        job.manifest.entries.some((entry) => !entry.segmentKey) ||
        !job.byteSize
      ) {
        throw new HttpError(409, 'This archive is incomplete.')
      }

      keys = [...segmentKeys, centralKey]
    }

    if (job.status === 'READY') {
      await this.repository.update(job.id, { status: 'DOWNLOADING' })
    }

    await this.record({
      schoolId: job.schoolId,
      ...(job.requesterKind === 'SCHOOL_ADMIN' && job.requesterUserId
        ? { actorUserId: job.requesterUserId }
        : {}),
      action: 'PRINTER_ARCHIVE_DOWNLOADED',
      entityType: 'PrinterArchiveJob',
      entityId: job.id,
      metadata: {
        ...(job.sessionId ? { sessionId: job.sessionId } : {}),
        ...(job.grantId ? { grantId: job.grantId } : {}),
        jobType: job.jobType,
        included: job.includedCount,
        excluded: job.excludedCount,
      },
    })

    return {
      job,
      keys,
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
    return withTimingContext('printer-archive-worker', async () => {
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
    })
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

  private workerActor(job: PrinterArchiveJobRecord): ReportActor {
    if (job.requesterKind === 'SCHOOL_ADMIN') {
      return {
        schoolId: job.schoolId,
        userId: job.requesterUserId ?? job.id,
        membershipId: job.requesterMembershipId,
        role: 'SCHOOL_ADMIN',
      }
    }

    const session: PrinterSessionContext = {
      sessionId: job.sessionId ?? '',
      grantId: job.grantId ?? '',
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

    return this.reportActor(session)
  }

  private classifyError(error: unknown): {
    category: string
    transient: boolean
  } {
    if (isTransientFailure(error)) {
      return {
        category: isStorageFailure(error)
          ? 'TRANSIENT_STORAGE'
          : 'TRANSIENT',
        transient: true,
      }
    }

    if (error instanceof HttpError) {
      const message = error.message.toLowerCase()

      if (message.includes('released report versions changed')) {
        return { category: 'VERSION_CHANGED', transient: false }
      }

      if (
        message.includes('missing from private storage') ||
        message.includes('no longer available')
      ) {
        return { category: 'SOURCE_MISSING', transient: false }
      }

      if (
        message.includes('integrity verification') ||
        message.includes('failed verification')
      ) {
        return { category: 'INTEGRITY_FAILED', transient: false }
      }

      if (
        message.includes('invalid') ||
        message.includes('corrupt') ||
        error.statusCode === 422
      ) {
        return { category: 'INVALID_PDF', transient: false }
      }

      if (error.statusCode === 403) {
        return { category: 'ACCESS_DENIED', transient: false }
      }

      if (error.statusCode === 409) {
        return { category: 'CONFLICT', transient: false }
      }

      if (error.statusCode === 404) {
        return { category: 'NOT_FOUND', transient: false }
      }

      return { category: `HTTP_${error.statusCode}`, transient: false }
    }

    return { category: 'PERMANENT', transient: false }
  }

  private retryDelayMs(failureCount: number): number {
    return Math.min(
      this.retryBackoffMs * 2 ** Math.max(0, failureCount - 1),
      5 * 60 * 1000,
    )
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
    const actor = this.workerActor(job)
    let processed = 0
    let activeStatus: PrinterArchiveStatus = job.status

    try {
      if (this.authorizeRequester) {
        const authorized = await withTiming('archive.authorize_requester', () =>
          this.authorizeRequester!(job),
        )

        if (!authorized) {
          throw new HttpError(
            403,
            'The access grant for this job is no longer active.',
          )
        }
      }

      if (job.status === 'PREPARING') {
        await this.repository.update(job.id, {
          status: 'COLLECTING',
          startedAt: this.now(),
          error: null,
          errorCategory: null,
          nextAttemptAt: null,
          workerOwner: owner,
          workerLeaseUntil: new Date(this.now().getTime() + this.leaseTtlMs),
        })
        activeStatus = 'COLLECTING'
      }

      const { items, excluded } = await withTiming(
        'archive.resolve_sources',
        () =>
          this.reports.resolveArchiveSources(actor, {
            academicTermId: job.academicTermId,
            classId: job.classId ?? undefined,
          }),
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

      let manifest: PrinterArchiveManifest = {
        entries: job.manifest.entries.map((entry) => ({ ...entry })),
        excluded: job.manifest.excluded.map((entry) => ({ ...entry })),
        ...(job.manifest.assembly
          ? { assembly: { ...job.manifest.assembly } }
          : {}),
      }
      let completedBytes = job.completedBytes
      let completedEntries = job.completedEntries

      // Recompute offsets/counts from whatever was already persisted so a
      // resumed run continues at the exact byte boundary.
      completedBytes = manifest.entries.reduce(
        (total, entry) => total + (entry.segmentKey ? entry.localSize : 0),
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

        const rendered = await withTiming('pdf.retrieve_or_render', () =>
          this.reports.renderArchiveEntry(actor, source),
        )

        let segmentKey: string
        let nextEntry:
          | PrinterArchiveManifest['entries'][number]
        let nextCompletedBytes: number

        if (job.jobType === 'BULK_PRINT') {
          const document = await withTiming('pdf.validate_source', () =>
            loadStrictPdf(rendered.data, entry.pupilName),
          )
          // Ensure the source snapshot's pinned page count is consistent with
          // the actual PDF that will be merged into the combined print output.
          if (document.getPageCount() !== entry.pageCount) {
            throw new HttpError(
              500,
              `Report PDF for ${entry.pupilName} page count does not match its pinned version.`,
            )
          }

          segmentKey = `${archivePrefix(job.schoolId, job.id)}entries/${index}.pdf`
          const stored = await withTiming('r2.put_segment', () =>
            this.storage.putObject(
              segmentKey,
              rendered.data,
              'application/pdf',
            ),
          )
          nextEntry = {
            ...entry,
            crc32: zipCrc32(rendered.data),
            byteSize: rendered.data.length,
            localOffset: 0,
            localSize: rendered.data.length,
            segmentKey: stored.key,
          }
          nextCompletedBytes = completedBytes + rendered.data.length
        } else {
          const { segment, descriptor } = buildZipSegment(
            { name: entry.fileName, data: rendered.data },
            completedBytes,
          )
          segmentKey = `${archivePrefix(job.schoolId, job.id)}entries/${index}.zip`
          const stored = await withTiming('r2.put_segment', () =>
            this.storage.putObject(
              segmentKey,
              segment,
              'application/octet-stream',
            ),
          )
          nextEntry = {
            ...entry,
            crc32: descriptor.crc32,
            byteSize: descriptor.byteSize,
            localOffset: descriptor.localOffset,
            localSize: descriptor.localSize,
            segmentKey: stored.key,
          }
          nextCompletedBytes = descriptor.localOffset + descriptor.localSize
        }

        manifest = {
          entries: manifest.entries.map((item, itemIndex) =>
            itemIndex === index ? nextEntry : item,
          ),
          excluded,
          ...(manifest.assembly
            ? { assembly: { ...manifest.assembly } }
            : {}),
        }
        completedBytes = nextCompletedBytes
        completedEntries += 1
        processed += 1

        await this.repository.update(job.id, {
          manifest,
          completedEntries,
          completedBytes,
          totalBytes: completedBytes,
          error: null,
          errorCategory: null,
          nextAttemptAt: null,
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
          error: null,
          errorCategory: null,
          nextAttemptAt: null,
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
        workerOwner: owner,
        workerLeaseUntil: new Date(this.now().getTime() + this.leaseTtlMs),
      })
      activeStatus = 'COMPRESSING'

      if (job.jobType === 'BULK_PRINT') {
        return await this.assemblePrintJob(
          job,
          manifest,
          excluded,
          deadline,
          processed,
        )
      }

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
      const centralStored = await withTiming('r2.put_central_directory', () =>
        this.storage.putObject(
          centralKey,
          central,
          'application/octet-stream',
        ),
      )

      // Verify every stored object and compute the archive checksum by
      // streaming one segment at a time (never the whole archive in memory).
      const hash = createHash('sha256')
      let byteSize = 0

      for (const entry of manifest.entries) {
        const data = await withTiming('r2.read_segment_verify', () =>
          this.storage.getObject(entry.segmentKey!),
        )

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

      const verifiedCentral = await withTiming('r2.stat_output', () =>
        this.storage.statObject(centralKey),
      )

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
        errorCategory: null,
        failureCount: 0,
        nextAttemptAt: null,
        completedAt: this.now(),
        workerOwner: null,
        workerLeaseUntil: null,
      })

      await this.record({
        schoolId: job.schoolId,
        ...(job.requesterKind === 'SCHOOL_ADMIN' && job.requesterUserId
          ? { actorUserId: job.requesterUserId }
          : {}),
        action: 'PRINTER_ARCHIVE_READY',
        entityType: 'PrinterArchiveJob',
        entityId: job.id,
        metadata: {
          jobType: job.jobType,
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
      const { category, transient } = this.classifyError(error)

      if (transient) {
        const failureCount = job.failureCount + 1

        if (failureCount >= this.maxTransientFailures) {
          await this.repository.update(job.id, {
            status: 'FAILED',
            error: message,
            errorCategory: category,
            failureCount,
            nextAttemptAt: null,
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

        const nextAttemptAt = new Date(
          this.now().getTime() + this.retryDelayMs(failureCount),
        )
        const retryStatus: PrinterArchiveStatus =
          activeStatus === 'PREPARING' ? 'COLLECTING' : activeStatus

        await this.repository.update(job.id, {
          status: retryStatus,
          error: message,
          errorCategory: category,
          failureCount,
          nextAttemptAt,
          workerOwner: null,
          workerLeaseUntil: null,
          completedAt: null,
        })

        return {
          jobId: job.id,
          processed,
          status: retryStatus,
          error: message,
        }
      }

      await this.repository.update(job.id, {
        status: 'FAILED',
        error: message,
        errorCategory: category,
        nextAttemptAt: null,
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

  private async assemblePrintJob(
    job: PrinterArchiveJobRecord,
    manifest: PrinterArchiveManifest,
    excluded: PrinterArchiveManifest['excluded'],
    deadline: number,
    processed: number,
  ): Promise<{
    jobId: string
    processed: number
    status: PrinterArchiveStatus | null
    error: string | null
  }> {
    const prefix = archivePrefix(job.schoolId, job.id)
    let assembly = manifest.assembly ?? {
      assembledEntries: 0,
      workingKey: null,
    }
    let currentManifest: PrinterArchiveManifest = {
      entries: manifest.entries,
      excluded,
      assembly: { ...assembly },
    }
    const totalEntries = currentManifest.entries.length

    const persistPartial = async (
      workingBytes?: number,
      status: PrinterArchiveStatus = 'COMPRESSING',
    ): Promise<void> => {
      await this.repository.update(job.id, {
        status,
        manifest: currentManifest,
        totalEntries,
        completedEntries: assembly.assembledEntries,
        ...(workingBytes !== undefined
          ? { completedBytes: workingBytes, totalBytes: workingBytes }
          : {}),
        includedCount: totalEntries,
        excludedCount: excluded.length,
        error: null,
        errorCategory: null,
        nextAttemptAt: null,
        workerOwner: null,
        workerLeaseUntil: null,
      })
    }

    const canStart =
      processed < this.maxEntriesPerRun &&
      this.now().getTime() < deadline

    if (!canStart && assembly.assembledEntries < totalEntries) {
      // No work budget remains in this invocation; keep the persisted cursor.
      await this.repository.update(job.id, {
        status: 'COMPRESSING',
        manifest: currentManifest,
        totalEntries,
        completedEntries: assembly.assembledEntries,
        includedCount: totalEntries,
        excludedCount: excluded.length,
        workerOwner: null,
        workerLeaseUntil: null,
      })
      return {
        jobId: job.id,
        processed,
        status: 'COMPRESSING',
        error: null,
      }
    }

    let document: Awaited<ReturnType<typeof PDFDocument.create>> | null = null
    let loadedFromCheckpoint = false

    if (assembly.workingKey && assembly.assembledEntries > 0) {
      const existing = await withTiming('r2.get_working_pdf', () =>
        this.storage.getObject(assembly.workingKey!),
      )

      if (existing) {
        try {
          document = await PDFDocument.load(
            existing,
            STRICT_PDF_LOAD_OPTIONS,
          )
          loadedFromCheckpoint = true
        } catch {
          // A corrupt checkpoint is safe to discard: every source PDF is
          // separately stored and re-verified before being merged again.
          document = null
          assembly = { assembledEntries: 0, workingKey: null }
          currentManifest = { ...currentManifest, assembly: { ...assembly } }
        }
      } else {
        assembly = { assembledEntries: 0, workingKey: null }
        currentManifest = { ...currentManifest, assembly: { ...assembly } }
      }
    }

    if (!document) {
      document = await PDFDocument.create({ updateMetadata: false })
    }

    let changed = !loadedFromCheckpoint
    let index = assembly.assembledEntries

    for (; index < totalEntries; index += 1) {
      if (
        processed >= this.maxEntriesPerRun ||
        this.now().getTime() >= deadline
      ) {
        break
      }

      const entry = currentManifest.entries[index]!

      if (!entry.segmentKey) {
        throw new HttpError(
          409,
          `Collected report PDF for ${entry.pupilName} is missing. Request a new print job.`,
        )
      }

      const data = await withTiming('r2.get_collected_pdf', () =>
        this.storage.getObject(entry.segmentKey!),
      )

      if (!data) {
        throw new HttpError(
          404,
          `Collected report PDF for ${entry.pupilName} is missing from private storage.`,
        )
      }

      if (
        data.length !== entry.byteSize ||
        zipCrc32(data) !== entry.crc32
      ) {
        throw new HttpError(
          500,
          `Collected report PDF for ${entry.pupilName} failed integrity verification.`,
        )
      }

      const source = await withTiming('pdf.validate_collected', () =>
        loadStrictPdf(data, entry.pupilName),
      )

      if (source.getPageCount() !== entry.pageCount) {
        throw new HttpError(
          500,
          `Collected report PDF for ${entry.pupilName} page count does not match its pinned version.`,
        )
      }

      await withTiming('pdf.copy_pages', async () => {
        const pages = await document!.copyPages(
          source,
          source.getPageIndices(),
        )

        for (const page of pages) {
          document!.addPage(page)
        }
      })

      assembly = {
        ...assembly,
        assembledEntries: index + 1,
      }
      currentManifest = {
        ...currentManifest,
        assembly: { ...assembly },
      }
      processed += 1
      changed = true
    }

    if (assembly.assembledEntries < totalEntries) {
      let workingBytes = 0

      if (changed || !assembly.workingKey) {
        const saved = Buffer.from(await document.save())
        workingBytes = saved.length
        const workingKey = `${prefix}print/working.pdf`
        const stored = await withTiming('r2.put_working_pdf', () =>
          this.storage.putObject(
            workingKey,
            saved,
            'application/pdf',
          ),
        )
        assembly = {
          ...assembly,
          workingKey: stored.key,
        }
        currentManifest = {
          ...currentManifest,
          assembly: { ...assembly },
        }
      }

      await persistPartial(workingBytes || undefined)

      return {
        jobId: job.id,
        processed,
        status: 'COMPRESSING',
        error: null,
      }
    }

    // All pages assembled: persist and verify the combined print-ready PDF
    // before exposing the job as READY.
    const finalBytes = Buffer.from(
      await withTiming('pdf.save_print', () => document!.save()),
    )
    const verifiedDocument = await withTiming('pdf.verify_print', async () => {
      const parsed = await loadStrictPdf(finalBytes, 'combined print output')

      if (parsed.getPageCount() !== document!.getPageCount()) {
        throw new HttpError(
          500,
          'The combined print PDF failed page integrity verification.',
        )
      }

      return parsed
    })
    const expectedPages = currentManifest.entries.reduce(
      (total, entry) => total + entry.pageCount,
      0,
    )

    if (
      expectedPages > 0 &&
      verifiedDocument.getPageCount() !== expectedPages
    ) {
      throw new HttpError(
        500,
        'The combined print PDF page count does not match the pinned report set.',
      )
    }

    const checksum = sha256(finalBytes)
    const finalKey = `${prefix}print.pdf`
    const stored = await withTiming('r2.put_print_pdf', () =>
      this.storage.putObject(finalKey, finalBytes, 'application/pdf'),
    )

    if (stored.checksum !== checksum) {
      throw new HttpError(
        500,
        'The combined print PDF failed checksum verification before storage.',
      )
    }

    const stat = await withTiming('r2.stat_output', () =>
      this.storage.statObject(finalKey),
    )

    if (
      !stat ||
      stat.byteSize !== finalBytes.length ||
      (stat.checksum !== null &&
        stat.checksum.toLowerCase() !== checksum.toLowerCase())
    ) {
      throw new HttpError(
        500,
        'The combined print PDF failed storage verification.',
      )
    }

    if (stat.checksum === null) {
      const readBack = await withTiming('r2.read_output_verify', () =>
        this.storage.getObject(finalKey),
      )

      if (
        !readBack ||
        readBack.length !== finalBytes.length ||
        sha256(readBack) !== checksum
      ) {
        throw new HttpError(
          500,
          'The combined print PDF failed storage read-back verification.',
        )
      }
    }

    const workingKey = currentManifest.assembly?.workingKey

    if (workingKey) {
      await this.storage.deleteObject(workingKey).catch(() => undefined)
    }

    currentManifest = {
      entries: currentManifest.entries,
      excluded,
      assembly: {
        assembledEntries: totalEntries,
        workingKey: null,
      },
    }

    const ready = await this.repository.update(job.id, {
      status: 'READY',
      manifest: currentManifest,
      totalEntries,
      completedEntries: totalEntries,
      totalBytes: finalBytes.length,
      completedBytes: finalBytes.length,
      includedCount: totalEntries,
      excludedCount: excluded.length,
      checksum,
      byteSize: finalBytes.length,
      objectKey: finalKey,
      centralKey: null,
      error: null,
      errorCategory: null,
      failureCount: 0,
      nextAttemptAt: null,
      completedAt: this.now(),
      workerOwner: null,
      workerLeaseUntil: null,
    })

    await this.record({
      schoolId: job.schoolId,
      ...(job.requesterKind === 'SCHOOL_ADMIN' && job.requesterUserId
        ? { actorUserId: job.requesterUserId }
        : {}),
      action: 'PRINTER_ARCHIVE_READY',
      entityType: 'PrinterArchiveJob',
      entityId: job.id,
      metadata: {
        jobType: job.jobType,
        included: totalEntries,
        excluded: excluded.length,
        byteSize: finalBytes.length,
        checksum,
        attempts: ready?.attempts ?? job.attempts,
      },
    })

    return {
      jobId: job.id,
      processed,
      status: 'READY',
      error: null,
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
        objectKey: null,
        manifest: {
          entries: job.manifest.entries.map((entry) => ({
            ...entry,
            segmentKey: null,
          })),
          excluded: job.manifest.excluded,
          ...(job.manifest.assembly
            ? {
                assembly: {
                  assembledEntries: job.manifest.assembly.assembledEntries,
                  workingKey: null,
                },
              }
            : {}),
        },
      })
    }

    return expired.length
  }
}
