import { randomBytes } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { generateOpaqueToken, hashToken } from '../auth/tokens.js'
import { HttpError } from '../errors/http-error.js'
import { withTiming, withTimingContext } from '../lib/timing.js'
import type { ReportActor } from '../reports/repository.js'
import type { ReportArchiveSource, ReportService } from '../reports/service.js'
import {
  buildZipCentralSegment,
  buildZipSegment,
  reportArchiveFolder,
  safeZipName,
  zipCrc32,
  type ZipSegmentDescriptor,
} from '../reports/zip.js'
import {
  createDeadlineSignal,
  isReportWorkerDeferredError,
  raceWithAbort,
} from '../reports/worker-abort.js'
import {
  isStorageAbortError,
  sha256,
  StorageAbortError,
  StorageTimeoutError,
  type StorageAdapter,
} from '../storage/storage.js'
import type {
  PrinterArchiveJobPatch,
  PrinterArchiveJobRecord,
  PrinterArchiveJobType,
  PrinterArchiveManifest,
  PrinterArchiveProgressState,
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

export type ArchiveConstructionStatus =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'VERIFYING'
  | 'READY'
  | 'FAILED'
  | 'EXPIRED'

export interface PublicPrinterArchiveJob {
  id: string
  jobType: PrinterArchiveJobType
  status: PrinterArchiveStatus
  stage: string
  /** Persisted current stage, falling back to the status stage label. */
  currentStage: string
  /** Machine-readable construction phase persisted in the manifest. */
  phase: string
  /** High-level archive construction state derived from status and progress. */
  archiveConstructionStatus: ArchiveConstructionStatus
  fileName: string
  academicTermId: string
  classId: string | null
  versionSetHash: string
  totalEntries: number
  completedEntries: number
  /** Reports whose segments have been collected, based on persisted progress. */
  collectedEntries: number
  /** Reports whose stored segments have been verified. */
  verifiedEntries: number
  /** ISO timestamp of the last persisted progress checkpoint. */
  lastProgressAt: string | null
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
  /** Bounded concurrency for per-report archive collection/verification waves. */
  concurrency?: number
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

export const DEFAULT_ARCHIVE_WORKER_CONCURRENCY = 4
export const MAX_ARCHIVE_WORKER_CONCURRENCY = 8
const ZIP_VERIFICATION_SEED = 'gradely-printer-archive-v1'

class ArchiveLeaseLostError extends Error {
  constructor() {
    super('Archive worker lease was lost')
    this.name = 'ArchiveLeaseLostError'
  }
}

interface LeaseHeartbeat {
  state: { lost: boolean }
  stop: () => void
}

interface ArchiveWorkerResult {
  jobId: string
  processed: number
  status: PrinterArchiveStatus | null
  error: string | null
}

function stageLabelsFor(jobType: PrinterArchiveJobType): Record<
  PrinterArchiveStatus,
  string
> {
  return jobType === 'BULK_PRINT' ? PRINT_STAGE_LABELS : STAGE_LABELS
}

function derivedArchivePhase(job: PrinterArchiveJobRecord): string {
  const persisted = job.manifest.progress?.phase
  if (persisted) {
    return persisted
  }

  switch (job.status) {
    case 'PREPARING':
      return 'QUEUED'
    case 'COLLECTING':
      return 'COLLECTING'
    case 'COMPRESSING':
      return job.jobType === 'BULK_PRINT' ? 'ASSEMBLING' : 'PACKAGING'
    case 'READY':
    case 'DOWNLOADING':
      return 'READY'
    case 'FAILED':
      return 'FAILED'
    case 'EXPIRED':
      return 'EXPIRED'
  }
}

function archiveConstructionStatusFor(
  job: PrinterArchiveJobRecord,
): ArchiveConstructionStatus {
  if (job.status === 'FAILED') return 'FAILED'
  if (job.status === 'EXPIRED') return 'EXPIRED'
  if (job.status === 'READY' || job.status === 'DOWNLOADING') return 'READY'

  const phase = job.manifest.progress?.phase
  if (phase === 'VERIFYING') return 'VERIFYING'
  if (job.status === 'PREPARING' && (!phase || phase === 'QUEUED')) {
    return 'NOT_STARTED'
  }

  return 'IN_PROGRESS'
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

function isArchiveInterruption(error: unknown): boolean {
  if (
    isReportWorkerDeferredError(error) ||
    error instanceof StorageAbortError
  ) {
    return true
  }

  if (error && typeof error === 'object') {
    const value = error as { name?: unknown; code?: unknown }

    return (
      value.name === 'AbortError' ||
      value.code === 'STORAGE_REQUEST_ABORTED'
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
  private readonly concurrency: number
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
    this.concurrency = Math.min(
      MAX_ARCHIVE_WORKER_CONCURRENCY,
      Math.max(
        1,
        Math.floor(options.concurrency ?? DEFAULT_ARCHIVE_WORKER_CONCURRENCY),
      ),
    )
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
        centralKey: null,
        objectKey: null,
        manifest: this.expiredManifest(job, this.now()),
      })
      return updated ?? { ...job, status: 'EXPIRED' }
    }

    return job
  }

  private expiredManifest(
    job: PrinterArchiveJobRecord,
    now: Date,
  ): PrinterArchiveManifest {
    const stageLabels = stageLabelsFor(job.jobType)
    const progress = job.manifest.progress ?? {}

    return {
      entries: job.manifest.entries.map((entry) => ({
        ...entry,
        segmentKey: null,
      })),
      excluded: job.manifest.excluded.map((entry) => ({ ...entry })),
      ...(job.manifest.assembly
        ? {
            assembly: {
              assembledEntries: job.manifest.assembly.assembledEntries,
              workingKey: null,
            },
          }
        : {}),
      progress: {
        ...progress,
        phase: 'EXPIRED',
        currentStage: stageLabels.EXPIRED,
        collectedEntries: progress.collectedEntries ?? 0,
        centralVerified: false,
        lastProgressAt: now.toISOString(),
      },
    }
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

    const stageLabels = stageLabelsFor(job.jobType)
    const progressState = job.manifest.progress ?? {}
    const collectedEntries = Math.min(
      totalEntries,
      Math.max(
        progressState.collectedEntries ?? 0,
        job.manifest.entries.filter((entry) => Boolean(entry.segmentKey))
          .length,
      ),
    )
    const verifiedEntries = Math.min(
      totalEntries,
      progressState.verifiedEntries ??
        (job.status === 'READY' || job.status === 'DOWNLOADING'
          ? totalEntries
          : 0),
    )

    return {
      id: job.id,
      jobType: job.jobType,
      status: job.status,
      stage: stageLabels[job.status],
      currentStage: progressState.currentStage ?? stageLabels[job.status],
      phase: derivedArchivePhase(job),
      archiveConstructionStatus: archiveConstructionStatusFor(job),
      fileName: job.fileName,
      academicTermId: job.academicTermId,
      classId: job.classId,
      versionSetHash: job.versionSetHash,
      totalEntries,
      completedEntries,
      collectedEntries,
      verifiedEntries,
      lastProgressAt:
        progressState.lastProgressAt ?? job.updatedAt.toISOString(),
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
        this.reports.resolveArchiveSources(
          actor,
          {
            academicTermId,
            classId,
          },
          { includeSnapshots: false },
        ),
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
      const folder = reportArchiveFolder({
        schoolName: item.card.schoolName,
        academicYearName: item.card.academicYearName,
        academicTermName: item.card.academicTermName,
        className: item.card.className,
      })
      const baseName = safeZipName(
        `${item.card.pupilName} - ${item.card.admissionNumber}`,
        `report-${item.card.id.slice(0, 8)}`,
      )
      let fileName = `${folder}/${baseName}.pdf`
      let suffix = 2

      while (usedNames.has(fileName)) {
        fileName = `${folder}/${baseName} (${suffix}).pdf`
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
      progress: {
        phase: 'QUEUED',
        currentStage:
          jobType === 'BULK_PRINT'
            ? PRINT_STAGE_LABELS.PREPARING
            : STAGE_LABELS.PREPARING,
        collectedEntries: 0,
        verifiedEntries: 0,
        verifiedBytes: 0,
        verificationChain: null,
        centralChecksum: null,
        centralByteSize: 0,
        centralVerified: false,
        lastProgressAt: now.toISOString(),
      },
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

    const now = this.now()
    const stageLabels = stageLabelsFor(job.jobType)
    const retryManifest: PrinterArchiveManifest = {
      entries: job.manifest.entries.map((entry) => ({ ...entry })),
      excluded: job.manifest.excluded.map((entry) => ({ ...entry })),
      ...(job.manifest.assembly
        ? { assembly: { ...job.manifest.assembly } }
        : {}),
      progress: {
        ...(job.manifest.progress ?? {}),
        phase: 'QUEUED',
        currentStage: stageLabels.PREPARING,
        centralVerified: false,
        lastProgressAt: now.toISOString(),
      },
    }
    const updated = await this.repository.update(job.id, {
      status: 'PREPARING',
      manifest: retryManifest,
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
  ): Promise<ArchiveWorkerResult> {
    const actor = this.workerActor(job)
    let processed = 0
    let activeStatus: PrinterArchiveStatus = job.status
    const heartbeat = this.startLeaseHeartbeat(job.id, owner)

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
        await this.updateOwnedRecord(job.id, owner, heartbeat, {
          status: 'COLLECTING',
          startedAt: job.startedAt ?? this.now(),
          error: null,
          errorCategory: null,
          nextAttemptAt: null,
        })
        activeStatus = 'COLLECTING'
      }

      let manifest: PrinterArchiveManifest = {
        entries: job.manifest.entries.map((entry) => ({ ...entry })),
        excluded: job.manifest.excluded.map((entry) => ({ ...entry })),
        ...(job.manifest.assembly
          ? { assembly: { ...job.manifest.assembly } }
          : {}),
        ...(job.manifest.progress
          ? { progress: { ...job.manifest.progress } }
          : {}),
      }

      // Recompute offsets/counts from whatever was already persisted so a
      // resumed run continues at the exact byte boundary.
      let completedBytes = manifest.entries.reduce(
        (total, entry) => total + (entry.segmentKey ? entry.localSize : 0),
        0,
      )
      let completedEntries = manifest.entries.filter(
        (entry) => entry.segmentKey,
      ).length
      let progress: PrinterArchiveProgressState = {
        phase:
          manifest.progress?.phase ??
          (job.status === 'PREPARING' ? 'QUEUED' : 'COLLECTING'),
        currentStage:
          manifest.progress?.currentStage ??
          stageLabelsFor(job.jobType)[job.status],
        collectedEntries: Math.max(
          manifest.progress?.collectedEntries ?? 0,
          completedEntries,
        ),
        verifiedEntries: manifest.progress?.verifiedEntries ?? 0,
        verifiedBytes: manifest.progress?.verifiedBytes ?? 0,
        verificationChain: manifest.progress?.verificationChain ?? null,
        centralChecksum: manifest.progress?.centralChecksum ?? null,
        centralByteSize: manifest.progress?.centralByteSize ?? 0,
        centralVerified: manifest.progress?.centralVerified ?? false,
        lastProgressAt:
          manifest.progress?.lastProgressAt ?? job.updatedAt.toISOString(),
      }

      const allCollected = manifest.entries.every((entry) => entry.segmentKey)
      let excluded = manifest.excluded.map((item) => ({ ...item }))
      let sourcesByKey: Map<string, ReportArchiveSource> | null = null

      if (!allCollected) {
        const resolved = await withTiming('archive.resolve_sources', () =>
          this.reports.resolveArchiveSources(
            actor,
            {
              academicTermId: job.academicTermId,
              classId: job.classId ?? undefined,
            },
            { includeSnapshots: false },
          ),
        )
        const currentHash = sha256(
          Buffer.from(
            JSON.stringify(
              resolved.items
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

        sourcesByKey = new Map(
          resolved.items.map((item) => [
            `${item.card.id}:${item.version.version}`,
            item,
          ]),
        )
        excluded = resolved.excluded.map((item) => ({
          reportCardId: item.reportCardId,
          pupilName: item.pupilName,
          admissionNumber: item.admissionNumber,
          className: item.className,
          reason: item.reason,
        }))
      }

      const pending = manifest.entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => !entry.segmentKey)
      const hydrateSources = (
        this.reports as unknown as {
          hydrateArchiveSources?: (
            actor: ReportActor,
            sources: ReportArchiveSource[],
          ) => Promise<ReportArchiveSource[]>
        }
      ).hydrateArchiveSources
      const prefix = archivePrefix(job.schoolId, job.id)
      let cursor = 0

      while (cursor < pending.length && processed < this.maxEntriesPerRun) {
        if (this.now().getTime() >= deadline) {
          break
        }
        if (heartbeat.state.lost) {
          throw new ArchiveLeaseLostError()
        }

        const waveSize = Math.min(
          this.concurrency,
          this.maxEntriesPerRun - processed,
          pending.length - cursor,
        )
        const wave = pending.slice(cursor, cursor + waveSize)
        const waveBudget = createDeadlineSignal(
          undefined,
          Math.max(1, deadline - this.now().getTime()),
        )
        const signal = waveBudget.signal

        try {
          const waveSources = wave.map(({ entry }) => {
            const source = sourcesByKey?.get(
              `${entry.reportCardId}:${entry.version}`,
            )

            if (!source) {
              throw new HttpError(
                409,
                `Report version ${entry.version} for ${entry.pupilName} is no longer available. Request a new archive.`,
              )
            }

            return source
          })
          const hydrated = hydrateSources
            ? await raceWithAbort(
                withTiming('archive.hydrate_wave', () =>
                  hydrateSources.call(this.reports, actor, waveSources),
                ),
                signal,
              )
            : waveSources
          const waveSourceByKey = new Map(
            hydrated.map((source) => [
              `${source.card.id}:${source.version.version}`,
              source,
            ]),
          )

          const rendered = await raceWithAbort(
            Promise.all(
              wave.map(async ({ entry, index }) => {
                const source = waveSourceByKey.get(
                  `${entry.reportCardId}:${entry.version}`,
                )

                if (!source) {
                  throw new HttpError(
                    409,
                    `Report version ${entry.version} for ${entry.pupilName} is no longer available. Request a new archive.`,
                  )
                }

                const result = await raceWithAbort(
                  withTiming('pdf.retrieve_or_render', () =>
                    this.reports.renderArchiveEntry(
                      actor,
                      source,
                      undefined,
                      { signal },
                    ),
                  ),
                  signal,
                )

                if (job.jobType === 'BULK_PRINT') {
                  const document = await withTiming(
                    'pdf.validate_source',
                    () => loadStrictPdf(result.data, entry.pupilName),
                  )

                  if (document.getPageCount() !== entry.pageCount) {
                    throw new HttpError(
                      500,
                      `Report PDF for ${entry.pupilName} page count does not match its pinned version.`,
                    )
                  }
                }

                return { index, entry, rendered: result }
              }),
            ),
            signal,
          )

          let waveOffset = completedBytes
          const planned = rendered.map(
            ({ index, entry, rendered: result }) => {
              if (job.jobType === 'BULK_PRINT') {
                const data = result.data
                const checksum = sha256(data)
                waveOffset += data.length
                return {
                  index,
                  segmentKey: `${prefix}entries/${index}.pdf`,
                  data,
                  contentType: 'application/pdf',
                  segmentChecksum: checksum,
                  endOffset: waveOffset,
                  nextEntry: {
                    ...entry,
                    crc32: zipCrc32(data),
                    byteSize: data.length,
                    localOffset: 0,
                    localSize: data.length,
                    segmentKey: null as string | null,
                    segmentChecksum: checksum,
                  },
                }
              }

              const { segment, descriptor } = buildZipSegment(
                { name: entry.fileName, data: result.data },
                waveOffset,
              )
              waveOffset = descriptor.localOffset + descriptor.localSize
              const checksum = sha256(segment)
              return {
                index,
                segmentKey: `${prefix}entries/${index}.zip`,
                data: segment,
                contentType: 'application/octet-stream',
                segmentChecksum: checksum,
                endOffset: waveOffset,
                nextEntry: {
                  ...entry,
                  crc32: descriptor.crc32,
                  byteSize: descriptor.byteSize,
                  localOffset: descriptor.localOffset,
                  localSize: descriptor.localSize,
                  segmentKey: null as string | null,
                  segmentChecksum: checksum,
                },
              }
            },
          )

          const storedSegments = await raceWithAbort(
            Promise.all(
              planned.map((item) =>
                withTiming('r2.put_segment', () =>
                  this.storage.putObject(
                    item.segmentKey,
                    item.data,
                    item.contentType,
                    { signal },
                  ),
                ).then((stored) => {
                  if (
                    stored.checksum &&
                    stored.checksum.toLowerCase() !==
                      item.segmentChecksum.toLowerCase()
                  ) {
                    throw new HttpError(
                      500,
                      `Archive segment for ${item.nextEntry.pupilName} failed storage verification.`,
                    )
                  }

                  return stored
                }),
              ),
            ),
            signal,
          )

          for (
            let waveIndex = 0;
            waveIndex < planned.length;
            waveIndex += 1
          ) {
            const item = planned[waveIndex]!
            const stored = storedSegments[waveIndex]!
            const nextEntry = {
              ...item.nextEntry,
              segmentKey: stored.key,
            }
            completedBytes = item.endOffset
            completedEntries += 1
            const now = this.now()
            progress = {
              ...progress,
              phase: 'COLLECTING',
              currentStage:
                job.jobType === 'BULK_PRINT'
                  ? PRINT_STAGE_LABELS.COLLECTING
                  : STAGE_LABELS.COLLECTING,
              collectedEntries: completedEntries,
              lastProgressAt: now.toISOString(),
            }
            manifest = {
              entries: manifest.entries.map((existing, existingIndex) =>
                existingIndex === item.index ? nextEntry : existing,
              ),
              excluded,
              ...(manifest.assembly
                ? { assembly: { ...manifest.assembly } }
                : {}),
              progress,
            }
            await this.updateOwnedRecord(job.id, owner, heartbeat, {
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
            })
            processed += 1
          }

          cursor += wave.length
        } finally {
          waveBudget.dispose()
        }
      }

      const allComplete = manifest.entries.every((entry) => entry.segmentKey)

      if (!allComplete) {
        const now = this.now()
        progress = {
          ...progress,
          phase: 'COLLECTING',
          currentStage: stageLabelsFor(job.jobType).COLLECTING,
          collectedEntries: completedEntries,
          lastProgressAt: now.toISOString(),
        }
        manifest = {
          entries: manifest.entries,
          excluded,
          ...(manifest.assembly
            ? { assembly: { ...manifest.assembly } }
            : {}),
          progress,
        }
        heartbeat.stop()
        await this.updateOwnedRecord(job.id, owner, heartbeat, {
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

      activeStatus = 'COMPRESSING'
      const now = this.now()
      progress = {
        ...progress,
        phase: job.jobType === 'BULK_PRINT' ? 'ASSEMBLING' : 'PACKAGING',
        currentStage:
          job.jobType === 'BULK_PRINT'
            ? PRINT_STAGE_LABELS.COMPRESSING
            : 'Packaging archive',
        collectedEntries: manifest.entries.length,
        lastProgressAt: now.toISOString(),
      }
      manifest = {
        entries: manifest.entries,
        excluded,
        ...(manifest.assembly
          ? { assembly: { ...manifest.assembly } }
          : {}),
        progress,
      }
      await this.updateOwnedRecord(job.id, owner, heartbeat, {
        status: 'COMPRESSING',
        manifest,
        completedEntries: manifest.entries.length,
        completedBytes,
        totalBytes: completedBytes,
        includedCount: manifest.entries.length,
        excludedCount: excluded.length,
      })

      if (job.jobType === 'BULK_PRINT') {
        return await this.assemblePrintJob({
          job,
          manifest,
          owner,
          heartbeat,
          deadline,
          processed,
        })
      }

      return await this.finalizeZipArchive({
        job,
        manifest,
        owner,
        heartbeat,
        deadline,
        processed,
      })
    } catch (error) {
      if (error instanceof ArchiveLeaseLostError) {
        heartbeat.stop()
        return await this.leaseLostResult(job.id, processed)
      }

      if (isArchiveInterruption(error)) {
        // A wall-clock deadline or storage abort is not a report failure: keep
        // the last persisted checkpoint and release our lease so a later
        // invocation resumes from it instead of incrementing failure counts.
        heartbeat.stop()
        let latest = await this.repository.find(job.id).catch(() => null)

        if (latest && latest.workerOwner === owner) {
          await this.repository
            .updateOwned(
              job.id,
              { owner, now: this.now() },
              { workerOwner: null, workerLeaseUntil: null },
            )
            .catch(() => null)
          latest = await this.repository.find(job.id).catch(() => latest)
        }

        return {
          jobId: job.id,
          processed,
          status: latest?.status ?? null,
          error: null,
        }
      }

      const message = errorMessage(error)
      const { category, transient } = this.classifyError(error)
      const latest = await this.repository.find(job.id).catch(() => null)
      const currentFailureCount = latest?.failureCount ?? job.failureCount
      const baseManifest = latest?.manifest ?? job.manifest
      const stageLabels = stageLabelsFor(job.jobType)
      const now = this.now()
      heartbeat.stop()

      const persistFailure = async (
        patch: PrinterArchiveJobPatch,
        status: PrinterArchiveStatus,
      ): Promise<ArchiveWorkerResult> => {
        try {
          await this.updateOwnedRecord(job.id, owner, heartbeat, patch)
        } catch (updateError) {
          if (updateError instanceof ArchiveLeaseLostError) {
            return await this.leaseLostResult(job.id, processed)
          }
          // The database is unreachable; return the failure without throwing
          // so one job cannot abort the rest of the worker pass.
        }

        return {
          jobId: job.id,
          processed,
          status,
          error: message,
        }
      }

      if (transient) {
        const failureCount = currentFailureCount + 1
        const terminal = failureCount >= this.maxTransientFailures
        const retryStatus: PrinterArchiveStatus = terminal
          ? 'FAILED'
          : activeStatus === 'PREPARING'
            ? 'COLLECTING'
            : activeStatus
        const nextAttemptAt = terminal
          ? null
          : new Date(now.getTime() + this.retryDelayMs(failureCount))
        const failureManifest: PrinterArchiveManifest = {
          entries: baseManifest.entries.map((entry) => ({ ...entry })),
          excluded: baseManifest.excluded.map((entry) => ({ ...entry })),
          ...(baseManifest.assembly
            ? { assembly: { ...baseManifest.assembly } }
            : {}),
          progress: {
            ...(baseManifest.progress ?? {}),
            phase: terminal ? 'FAILED' : 'RETRYING',
            currentStage: terminal ? stageLabels.FAILED : 'Retry scheduled',
            lastProgressAt: now.toISOString(),
          },
        }

        return await persistFailure(
          {
            status: retryStatus,
            manifest: failureManifest,
            error: message,
            errorCategory: category,
            failureCount,
            nextAttemptAt,
            completedAt: terminal ? now : null,
            workerOwner: null,
            workerLeaseUntil: null,
          },
          retryStatus,
        )
      }

      const failureManifest: PrinterArchiveManifest = {
        entries: baseManifest.entries.map((entry) => ({ ...entry })),
        excluded: baseManifest.excluded.map((entry) => ({ ...entry })),
        ...(baseManifest.assembly
          ? { assembly: { ...baseManifest.assembly } }
          : {}),
        progress: {
          ...(baseManifest.progress ?? {}),
          phase: 'FAILED',
          currentStage: stageLabels.FAILED,
          lastProgressAt: now.toISOString(),
        },
      }

      return await persistFailure(
        {
          status: 'FAILED',
          manifest: failureManifest,
          error: message,
          errorCategory: category,
          nextAttemptAt: null,
          workerOwner: null,
          workerLeaseUntil: null,
          completedAt: now,
        },
        'FAILED',
      )
    }
  }

  private startLeaseHeartbeat(jobId: string, owner: string): LeaseHeartbeat {
    const state = { lost: false }
    const intervalMs = Math.max(10, Math.floor(this.leaseTtlMs / 3))
    let stopping = false
    let inFlight = false
    const timer = setInterval(() => {
      if (stopping || state.lost || inFlight) {
        return
      }

      inFlight = true
      const now = this.now()
      void this.repository
        .renewLease(jobId, {
          owner,
          now,
          leaseUntil: new Date(now.getTime() + this.leaseTtlMs),
        })
        .then((renewed) => {
          if (!stopping && !renewed) {
            state.lost = true
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false
        })
    }, intervalMs)
    ;(timer as unknown as { unref?: () => void }).unref?.()

    return {
      state,
      stop: () => {
        stopping = true
        clearInterval(timer)
      },
    }
  }

  private async updateOwnedRecord(
    jobId: string,
    owner: string,
    heartbeat: LeaseHeartbeat,
    patch: PrinterArchiveJobPatch,
  ): Promise<PrinterArchiveJobRecord> {
    if (heartbeat.state.lost) {
      throw new ArchiveLeaseLostError()
    }

    const now = this.now()
    const payload: PrinterArchiveJobPatch = { ...patch }

    if (payload.workerOwner === undefined) {
      payload.workerOwner = owner
    }
    if (payload.workerLeaseUntil === undefined) {
      payload.workerLeaseUntil = new Date(now.getTime() + this.leaseTtlMs)
    }

    const updated = await this.repository.updateOwned(
      jobId,
      { owner, now },
      payload,
    )

    if (!updated) {
      throw new ArchiveLeaseLostError()
    }

    return updated
  }

  private async leaseLostResult(
    jobId: string,
    processed: number,
  ): Promise<ArchiveWorkerResult> {
    const latest = await this.repository.find(jobId).catch(() => null)

    return {
      jobId,
      processed,
      status: latest?.status ?? null,
      error: null,
    }
  }

  private async finalizeZipArchive(input: {
    job: PrinterArchiveJobRecord
    manifest: PrinterArchiveManifest
    owner: string
    heartbeat: LeaseHeartbeat
    deadline: number
    processed: number
  }): Promise<ArchiveWorkerResult> {
    const { job, owner, heartbeat, deadline, processed } = input
    const totalEntries = input.manifest.entries.length
    const excluded = input.manifest.excluded
    const prefix = archivePrefix(job.schoolId, job.id)
    const centralKey =
      job.centralKey && job.centralKey.startsWith(prefix)
        ? job.centralKey
        : `${prefix}central.zip`
    const descriptors: ZipSegmentDescriptor[] = input.manifest.entries.map(
      (entry) => ({
        name: entry.fileName,
        crc32: entry.crc32,
        byteSize: entry.byteSize,
        localOffset: entry.localOffset,
        localSize: entry.localSize,
      }),
    )
    const segmentTotalBytes = input.manifest.entries.reduce(
      (total, entry) => total + entry.localSize,
      0,
    )
    let manifest: PrinterArchiveManifest = {
      ...input.manifest,
      entries: input.manifest.entries.map((entry) => ({ ...entry })),
      excluded: excluded.map((entry) => ({ ...entry })),
      progress: { ...(input.manifest.progress ?? {}) },
    }
    let progress: PrinterArchiveProgressState = manifest.progress ?? {}
    let centralChecksum: string | null = progress.centralChecksum ?? null
    let centralByteSize = progress.centralByteSize ?? 0

    if (this.now().getTime() >= deadline) {
      const now = this.now()
      progress = {
        ...progress,
        phase: 'PACKAGING',
        currentStage: 'Packaging archive',
        collectedEntries: totalEntries,
        lastProgressAt: now.toISOString(),
      }
      manifest = { ...manifest, progress }
      heartbeat.stop()
      await this.updateOwnedRecord(job.id, owner, heartbeat, {
        status: 'COMPRESSING',
        manifest,
        totalEntries,
        completedEntries: totalEntries,
        completedBytes: segmentTotalBytes,
        totalBytes: segmentTotalBytes + centralByteSize,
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

    if (!job.centralKey || !centralChecksum || !centralByteSize) {
      const central = buildZipCentralSegment(descriptors)
      const centralBudget = createDeadlineSignal(
        undefined,
        Math.max(1, deadline - this.now().getTime()),
      )
      let stored: Awaited<ReturnType<StorageAdapter['putObject']>>

      try {
        stored = await raceWithAbort(
          withTiming('r2.put_central_directory', () =>
            this.storage.putObject(
              centralKey,
              central,
              'application/octet-stream',
              { signal: centralBudget.signal },
            ),
          ),
          centralBudget.signal,
        )
      } finally {
        centralBudget.dispose()
      }
      centralChecksum = sha256(central)
      centralByteSize = central.length

      if (
        stored.checksum &&
        stored.checksum.toLowerCase() !== centralChecksum.toLowerCase()
      ) {
        throw new HttpError(
          500,
          'The archive central directory failed storage verification.',
        )
      }

      const now = this.now()
      progress = {
        ...progress,
        phase: 'PACKAGING',
        currentStage: 'Packaging archive',
        collectedEntries: totalEntries,
        centralChecksum,
        centralByteSize,
        centralVerified: false,
        lastProgressAt: now.toISOString(),
      }
      manifest = { ...manifest, progress }
      await this.updateOwnedRecord(job.id, owner, heartbeat, {
        status: 'COMPRESSING',
        manifest,
        centralKey,
        totalEntries,
        completedEntries: totalEntries,
        completedBytes: segmentTotalBytes,
        totalBytes: segmentTotalBytes + centralByteSize,
        includedCount: totalEntries,
        excludedCount: excluded.length,
        error: null,
        errorCategory: null,
        nextAttemptAt: null,
      })
    }

    const expectedCentralChecksum = centralChecksum!
    const expectedCentralSize = centralByteSize
    const seed = sha256(Buffer.from(ZIP_VERIFICATION_SEED))
    let verifiedEntries = progress.verifiedEntries ?? 0
    let verifiedBytes = progress.verifiedBytes ?? 0
    let chain = progress.verificationChain

    if (
      !chain ||
      !Number.isInteger(verifiedEntries) ||
      verifiedEntries < 0 ||
      verifiedEntries > totalEntries ||
      verifiedBytes < 0 ||
      (verifiedEntries === 0 && verifiedBytes !== 0)
    ) {
      verifiedEntries = 0
      verifiedBytes = 0
      chain = seed
    }

    const verificationChain = chain!
    let currentChain = verificationChain

    while (verifiedEntries < totalEntries) {
      if (this.now().getTime() >= deadline) {
        const now = this.now()
        progress = {
          ...progress,
          phase: 'VERIFYING',
          currentStage: 'Verifying archive',
          collectedEntries: totalEntries,
          verifiedEntries,
          verifiedBytes,
          verificationChain: currentChain,
          centralChecksum: expectedCentralChecksum,
          centralByteSize: expectedCentralSize,
          centralVerified: false,
          lastProgressAt: now.toISOString(),
        }
        manifest = { ...manifest, progress }
        heartbeat.stop()
        await this.updateOwnedRecord(job.id, owner, heartbeat, {
          status: 'COMPRESSING',
          manifest,
          totalEntries,
          completedEntries: totalEntries,
          completedBytes: verifiedBytes,
          totalBytes: segmentTotalBytes + expectedCentralSize,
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

      if (heartbeat.state.lost) {
        throw new ArchiveLeaseLostError()
      }

      const waveStart = verifiedEntries
      const waveEnd = Math.min(totalEntries, waveStart + this.concurrency)
      const waveEntries = manifest.entries.slice(waveStart, waveEnd)
      const waveBudget = createDeadlineSignal(
        undefined,
        Math.max(1, deadline - this.now().getTime()),
      )
      const signal = waveBudget.signal
      let waveData: Array<Buffer | null>

      try {
        waveData = await raceWithAbort(
          Promise.all(
            waveEntries.map((entry) =>
              withTiming('r2.read_segment_verify', () => {
                if (!entry.segmentKey) {
                  throw new HttpError(
                    409,
                    `Collected report PDF for ${entry.pupilName} is missing. Request a new archive.`,
                  )
                }

                return this.storage.getObject(entry.segmentKey, { signal })
              }),
            ),
          ),
          signal,
        )
      } finally {
        waveBudget.dispose()
      }

      for (let waveIndex = 0; waveIndex < waveEntries.length; waveIndex += 1) {
        const entry = waveEntries[waveIndex]!
        const data = waveData[waveIndex]

        if (!data || data.length !== entry.localSize) {
          throw new HttpError(
            500,
            `Archive segment for ${entry.pupilName} failed verification.`,
          )
        }

        const digest = sha256(data)

        if (
          entry.segmentChecksum &&
          digest.toLowerCase() !== entry.segmentChecksum.toLowerCase()
        ) {
          throw new HttpError(
            500,
            `Archive segment for ${entry.pupilName} failed integrity verification.`,
          )
        }

        manifest.entries[waveStart + waveIndex] = {
          ...entry,
          segmentChecksum: digest,
        }
        currentChain = sha256(
          Buffer.from(`${currentChain}:${digest}`),
        )
        verifiedBytes += data.length
        verifiedEntries += 1
      }

      const now = this.now()
      progress = {
        ...progress,
        phase: 'VERIFYING',
        currentStage: 'Verifying archive',
        collectedEntries: totalEntries,
        verifiedEntries,
        verifiedBytes,
        verificationChain: currentChain,
        centralChecksum: expectedCentralChecksum,
        centralByteSize: expectedCentralSize,
        centralVerified: false,
        lastProgressAt: now.toISOString(),
      }
      manifest = { ...manifest, progress }
      await this.updateOwnedRecord(job.id, owner, heartbeat, {
        status: 'COMPRESSING',
        manifest,
        totalEntries,
        completedEntries: totalEntries,
        completedBytes: verifiedBytes,
        totalBytes: segmentTotalBytes + expectedCentralSize,
        includedCount: totalEntries,
        excludedCount: excluded.length,
        error: null,
        errorCategory: null,
        nextAttemptAt: null,
      })
    }

    if (this.now().getTime() >= deadline) {
      const now = this.now()
      progress = {
        ...progress,
        phase: 'VERIFYING',
        currentStage: 'Verifying archive',
        collectedEntries: totalEntries,
        verifiedEntries: totalEntries,
        verifiedBytes,
        verificationChain: currentChain,
        centralChecksum: expectedCentralChecksum,
        centralByteSize: expectedCentralSize,
        centralVerified: false,
        lastProgressAt: now.toISOString(),
      }
      manifest = { ...manifest, progress }
      heartbeat.stop()
      await this.updateOwnedRecord(job.id, owner, heartbeat, {
        status: 'COMPRESSING',
        manifest,
        totalEntries,
        completedEntries: totalEntries,
        completedBytes: verifiedBytes,
        totalBytes: segmentTotalBytes + expectedCentralSize,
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

    const finalBudget = createDeadlineSignal(
      undefined,
      Math.max(1, deadline - this.now().getTime()),
    )
    let centralData: Buffer | null
    let verifiedCentral: Awaited<ReturnType<StorageAdapter['statObject']>>

    try {
      const signal = finalBudget.signal
      centralData = await raceWithAbort(
        withTiming('r2.read_central_verify', () =>
          this.storage.getObject(centralKey, { signal }),
        ),
        signal,
      )
      verifiedCentral = await raceWithAbort(
        withTiming('r2.stat_output', () =>
          this.storage.statObject(centralKey, { signal }),
        ),
        signal,
      )
    } finally {
      finalBudget.dispose()
    }

    if (
      !centralData ||
      centralData.length !== expectedCentralSize ||
      sha256(centralData).toLowerCase() !==
        expectedCentralChecksum.toLowerCase()
    ) {
      throw new HttpError(
        500,
        'The archive central directory failed integrity verification.',
      )
    }

    if (
      !verifiedCentral ||
      verifiedCentral.byteSize !== centralData.length ||
      (verifiedCentral.checksum !== null &&
        verifiedCentral.checksum.toLowerCase() !==
          expectedCentralChecksum.toLowerCase())
    ) {
      throw new HttpError(
        500,
        'The archive central directory failed storage verification.',
      )
    }

    const byteSize = verifiedBytes + centralData.length
    const checksum = sha256(
      Buffer.from(`${currentChain}:${expectedCentralChecksum}`),
    )
    const now = this.now()
    progress = {
      ...progress,
      phase: 'READY',
      currentStage: 'Ready',
      collectedEntries: totalEntries,
      verifiedEntries: totalEntries,
      verifiedBytes,
      verificationChain: checksum,
      centralChecksum: expectedCentralChecksum,
      centralByteSize: centralData.length,
      centralVerified: true,
      lastProgressAt: now.toISOString(),
    }
    manifest = { ...manifest, progress }
    heartbeat.stop()
    const ready = await this.updateOwnedRecord(job.id, owner, heartbeat, {
      status: 'READY',
      manifest,
      totalEntries,
      completedEntries: totalEntries,
      totalBytes: byteSize,
      completedBytes: byteSize,
      includedCount: totalEntries,
      excludedCount: excluded.length,
      checksum,
      byteSize,
      objectKey: prefix,
      centralKey,
      error: null,
      errorCategory: null,
      failureCount: 0,
      nextAttemptAt: null,
      completedAt: now,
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
        byteSize,
        attempts: ready.attempts,
      },
    })

    return {
      jobId: job.id,
      processed,
      status: 'READY',
      error: null,
    }
  }

  private async assemblePrintJob(input: {
    job: PrinterArchiveJobRecord
    manifest: PrinterArchiveManifest
    owner: string
    heartbeat: LeaseHeartbeat
    deadline: number
    processed: number
  }): Promise<ArchiveWorkerResult> {
    const { job, owner, heartbeat, deadline } = input
    let processed = input.processed
    const prefix = archivePrefix(job.schoolId, job.id)
    const excluded = input.manifest.excluded.map((entry) => ({ ...entry }))
    let assembly = input.manifest.assembly
      ? { ...input.manifest.assembly }
      : { assembledEntries: 0, workingKey: null }
    let progress: PrinterArchiveProgressState = {
      ...(input.manifest.progress ?? {}),
      phase: 'ASSEMBLING',
      currentStage: PRINT_STAGE_LABELS.COMPRESSING,
      collectedEntries: input.manifest.entries.length,
    }
    let currentManifest: PrinterArchiveManifest = {
      entries: input.manifest.entries.map((entry) => ({ ...entry })),
      excluded,
      assembly: { ...assembly },
      progress,
    }
    const totalEntries = currentManifest.entries.length

    const persistPartial = async (
      workingBytes?: number,
    ): Promise<ArchiveWorkerResult> => {
      const now = this.now()
      progress = {
        ...progress,
        phase: 'ASSEMBLING',
        currentStage: PRINT_STAGE_LABELS.COMPRESSING,
        collectedEntries: totalEntries,
        lastProgressAt: now.toISOString(),
      }
      currentManifest = {
        ...currentManifest,
        excluded,
        assembly: { ...assembly },
        progress,
      }
      heartbeat.stop()
      await this.updateOwnedRecord(job.id, owner, heartbeat, {
        status: 'COMPRESSING',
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

      return {
        jobId: job.id,
        processed,
        status: 'COMPRESSING',
        error: null,
      }
    }

    const canStart =
      processed < this.maxEntriesPerRun &&
      this.now().getTime() < deadline

    if (!canStart && assembly.assembledEntries < totalEntries) {
      // No work budget remains in this invocation; keep the persisted cursor.
      return await persistPartial()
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
      if (heartbeat.state.lost) {
        throw new ArchiveLeaseLostError()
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

      return await persistPartial(workingBytes || undefined)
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

    if (stored.checksum && stored.checksum.toLowerCase() !== checksum.toLowerCase()) {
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

    const now = this.now()
    progress = {
      ...progress,
      phase: 'READY',
      currentStage: 'Ready',
      collectedEntries: totalEntries,
      verifiedEntries: totalEntries,
      verifiedBytes: finalBytes.length,
      verificationChain: checksum,
      centralChecksum: null,
      centralByteSize: 0,
      centralVerified: false,
      lastProgressAt: now.toISOString(),
    }
    currentManifest = {
      entries: currentManifest.entries,
      excluded,
      assembly: {
        assembledEntries: totalEntries,
        workingKey: null,
      },
      progress,
    }
    heartbeat.stop()
    const ready = await this.updateOwnedRecord(job.id, owner, heartbeat, {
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
      completedAt: now,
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
        attempts: ready.attempts,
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
        manifest: this.expiredManifest(job, this.now()),
      })
    }

    return expired.length
  }
}
