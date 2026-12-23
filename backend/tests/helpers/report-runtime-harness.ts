import { randomUUID } from 'node:crypto'
import {
  createMemoryBatchLeaseStore,
  type BatchLeaseStore,
} from '../../src/reports/batch-lease.js'
import type {
  PlatformReportActor,
  ReportReleaseActor,
  ReportReleaseAuditContext,
  ReportReleaseBatchRecord,
  ReportReleaseEligibleClass,
} from '../../src/reports/release-repository.js'
import { createMemoryReportRefreshTaskRepository } from '../../src/reports/refresh-memory-repository.js'
import type { ReportRefreshTaskRepository } from '../../src/reports/refresh-repository.js'
import { ReportRefreshService } from '../../src/reports/refresh-service.js'
import { ReportReleaseService } from '../../src/reports/release-service.js'
import type {
  ReportActor,
  ReportAuditContext,
  ReportBatchRecord,
  ReportGenerationData,
  ReportSkippedPupil,
} from '../../src/reports/repository.js'
import {
  ReportService,
  type ReportServiceOptions,
} from '../../src/reports/service.js'
import type { ReportTemplate } from '../../src/reports/pdf-shared.js'
import { ReportWorkflowService } from '../../src/reports/workflow-service.js'
import {
  ReportWorkerService,
  type ReportWorkerOptions,
} from '../../src/reports/worker-service.js'
import { MemoryStorageAdapter, sha256 } from '../../src/storage/storage.js'
import {
  buildReleaseSeed,
  FakeReportReleaseRepository,
  type FakeReleaseSeed,
} from './fake-release-repository.js'
import { FakeReportRepository } from './fake-report-repository.js'
import { FakeCanonicalReportRepository } from './fake-canonical-report-repository.js'
import { makeReportData } from './report-fixtures.js'

export const PLATFORM_USER_ID = '11111111-1111-4111-8111-111111111111'
export const SCHOOL_ADMIN_USER_ID = '22222222-2222-4222-8222-222222222222'
export const SCHOOL_ADMIN_MEMBERSHIP_ID =
  '33333333-3333-4333-8333-333333333333'

const STUB_PDF = Buffer.from('%PDF-1.7\n% durable worker stub\n')
export const STUB_PDF_BYTES = STUB_PDF.length
export const STUB_PDF_CHECKSUM = sha256(STUB_PDF)

export function stubRenderPdf(
  calls?: Array<{ pupilId: string; template: ReportTemplate | undefined }>,
): NonNullable<ReportServiceOptions['renderPdf']> {
  return async (snapshot, _assets, options) => {
    calls?.push({
      pupilId: snapshot.pupil.id,
      template: options?.template,
    })
    return {
      data: Buffer.from(STUB_PDF),
      pageCount: 1,
      byteSize: STUB_PDF_BYTES,
      checksum: STUB_PDF_CHECKSUM,
    }
  }
}

function cloneBatch(batch: ReportBatchRecord): ReportBatchRecord {
  return { ...batch }
}

/**
 * Release repository double backed by the same in-memory rows as
 * FakeReportRepository. Production uses one PostgreSQL database, so the two
 * Prisma repositories observe one batch row. Syncing both directions here keeps
 * workflow, worker and auto-release integration tests faithful without a DB.
 */
export class SyncedReleaseRepository extends FakeReportReleaseRepository {
  constructor(private readonly reports: FakeReportRepository) {
    super()
  }

  private syncBatch(batchId: string): ReportReleaseBatchRecord | null {
    const reportBatch = this.reports.batches.get(batchId)

    if (!reportBatch) {
      return this.records.get(batchId) ?? null
    }

    const existing = this.records.get(batchId)
    const data =
      this.reports.data.find(
        (item) =>
          item.school.id === reportBatch.schoolId &&
          item.academicYear.id === reportBatch.academicYearId &&
          item.academicTerm.id === reportBatch.academicTermId,
      ) ?? this.reports.data.find((item) => item.school.id === reportBatch.schoolId)
    const classData = reportBatch.classId
      ? this.reports.data.find(
          (item) =>
            item.school.id === reportBatch.schoolId &&
            item.class.id === reportBatch.classId,
        )
      : null

    const versions = [...this.reports.versions.values()]
      .filter((version) => version.batchId === batchId)
      .map((version) => {
        const card = [...this.reports.cards.values()].find(
          (item) => item.id === version.reportCardId,
        )

        if (!card) {
          throw new Error(
            `Report card ${version.reportCardId} missing for version ${version.id}`,
          )
        }

        return {
          id: version.id,
          schoolId: version.schoolId,
          reportCardId: version.reportCardId,
          reportCardSchoolId: card.schoolId,
          pupilId: card.pupilId,
          pupilName: card.pupilName,
          admissionNumber: card.admissionNumber,
          version: version.version,
          generatedAt: version.generatedAt,
          storageKey: version.storageKey,
          checksum: version.checksum,
          byteSize: version.byteSize,
          academicYearId: card.academicYearId,
          academicTermId: card.academicTermId,
          classId: card.classId,
          snapshot: version.snapshot,
          generatedByName: version.generatedByName ?? null,
          generationActorType: version.generationActorType ?? null,
          generationActorName: version.generationActorName ?? null,
        }
      })

    const failures = this.reports.failures
      .filter(
        (failure) =>
          failure.batchId === batchId && failure.clearedAt === null,
      )
      .map((failure) => ({
        id: failure.id,
        batchId: failure.batchId,
        classId: failure.classId,
        className:
          data?.class.id === failure.classId ? data.class.name : null,
        pupilId: failure.pupilId,
        pupilName: failure.pupilName,
        code: failure.code,
        message: failure.message,
        stage: failure.stage,
        category: failure.category,
        retryable: failure.retryable,
        missingInput: failure.missingInput,
        attemptCount: failure.attemptCount,
        lastAttemptAt: failure.lastAttemptAt,
        clearedAt: failure.clearedAt,
      }))

    const progressActions = new Set([
      'REPORT_GENERATION_QUEUED',
      'REPORT_GENERATION_RETRIED',
      'REPORT_GENERATION_PROGRESS',
    ])
    let latestProgressAudit:
      | (typeof this.reports.audits)[number]
      | undefined

    for (const audit of this.reports.audits) {
      if (audit.entityId === batchId && progressActions.has(audit.action)) {
        latestProgressAudit = audit
      }
    }

    const metadata = latestProgressAudit?.metadata ?? {}
    const processingCount =
      typeof metadata.processingCount === 'number' &&
      Number.isFinite(metadata.processingCount)
        ? Math.max(0, metadata.processingCount)
        : 0
    const totalEligible =
      typeof metadata.totalEligible === 'number' &&
      Number.isFinite(metadata.totalEligible)
        ? Math.max(0, Math.floor(metadata.totalEligible))
        : undefined

    const eligibleClassMap = new Map<string, string>()
    if (reportBatch.classId) {
      const name =
        this.reports.data.find(
          (item) =>
            item.school.id === reportBatch.schoolId &&
            item.class.id === reportBatch.classId,
        )?.class.name ??
        classData?.class.name ??
        existing?.className ??
        'Class'
      eligibleClassMap.set(reportBatch.classId, name)
    } else {
      for (const item of this.reports.data) {
        if (
          item.school.id === reportBatch.schoolId &&
          item.academicYear.id === reportBatch.academicYearId &&
          item.academicTerm.id === reportBatch.academicTermId
        ) {
          eligibleClassMap.set(item.class.id, item.class.name)
        }
      }
    }
    for (const version of versions) {
      const card = [...this.reports.cards.values()].find(
        (item) => item.id === version.reportCardId,
      )
      if (card && !eligibleClassMap.has(card.classId)) {
        eligibleClassMap.set(card.classId, card.className ?? 'Class')
      }
    }
    const eligibleClasses: ReportReleaseEligibleClass[] = [
      ...eligibleClassMap.entries(),
    ]
      .map(([classId, className]) => ({ classId, className }))
      .sort((left, right) => left.className.localeCompare(right.className))

    const record: ReportReleaseBatchRecord = {
      batch: cloneBatch(reportBatch),
      schoolName: data?.school.name ?? existing?.schoolName ?? 'School',
      schoolIsActive: existing?.schoolIsActive ?? true,
      academicYearName:
        data?.academicYear.name ??
        existing?.academicYearName ??
        reportBatch.academicYearId,
      academicYearSchoolId: reportBatch.schoolId,
      academicTermName:
        data?.academicTerm.name ??
        existing?.academicTermName ??
        reportBatch.academicTermId,
      academicTermSchoolId: reportBatch.schoolId,
      academicTermYearId: reportBatch.academicYearId,
      className:
        classData?.class.name ??
        (reportBatch.classId
          ? (existing?.className ?? null)
          : null),
      eligibleClasses,
      requestedByName: existing?.requestedByName ?? null,
      submittedByName: existing?.submittedByName ?? null,
      reviewedByName: existing?.reviewedByName ?? null,
      heldByName: existing?.heldByName ?? null,
      releasedByName: existing?.releasedByName ?? null,
      invoice: existing?.invoice ?? null,
      versions,
      failures,
      processingCount,
      ...(totalEligible === undefined ? {} : { totalEligible }),
      lastProgressUpdate:
        latestProgressAudit?.createdAt ?? reportBatch.updatedAt,
    }

    this.records.set(batchId, record)
    return record
  }

  private async syncRefreshCounts(batchId: string): Promise<void> {
    const counter = (
      this.reports as FakeReportRepository &
        Partial<Pick<import('../../src/reports/repository.js').ReportRepository, 'countActiveRefreshTasks'>>
    ).countActiveRefreshTasks
    if (typeof counter !== 'function') {
      return
    }
    const counts = await counter.call(this.reports, batchId)
    const record = this.records.get(batchId)
    if (record) {
      record.refreshPending = counts.pending
      record.refreshProcessing = counts.processing
      record.refreshAwaitingAcceptance = counts.awaitingAcceptance
      record.refreshRetryScheduled = counts.retryScheduled ?? 0
      record.refreshFailed = counts.failed ?? 0
    }
  }

  private async syncAllBatches(): Promise<void> {
    const batchIds = [...this.reports.batches.keys()]
    for (const batchId of batchIds) {
      this.syncBatch(batchId)
      await this.syncRefreshCounts(batchId)
    }
  }

  override async listSchoolBatches(
    actor: ReportReleaseActor,
    filter: { academicTermId?: string },
  ) {
    await this.syncAllBatches()
    return (await super.listSchoolBatches(actor, filter)).filter(
      (record) => record.batch.status !== 'SUPERSEDED',
    )
  }

  override async getSchoolBatch(actor: ReportReleaseActor, batchId: string) {
    this.syncBatch(batchId)
    await this.syncRefreshCounts(batchId)
    return super.getSchoolBatch(actor, batchId)
  }

  override async listPlatformBatches(
    filter: Parameters<FakeReportReleaseRepository['listPlatformBatches']>[0],
  ) {
    await this.syncAllBatches()
    return super.listPlatformBatches(filter)
  }

  override async getPlatformBatch(batchId: string) {
    this.syncBatch(batchId)
    await this.syncRefreshCounts(batchId)
    return super.getPlatformBatch(batchId)
  }

  override async overview() {
    await this.syncAllBatches()
    const records = [...this.records.values()].filter(
      (record) => record.batch.status !== 'SUPERSEDED',
    )
    const count = (status: ReportReleaseBatchRecord['batch']['releaseStatus']) =>
      records.filter((record) => record.batch.releaseStatus === status).length

    return {
      totalGenerated: records.length,
      generated: count('GENERATED'),
      pendingReview: count('PENDING_PLATFORM_REVIEW'),
      returned: count('RETURNED'),
      approvedUnreleased: count('APPROVED'),
      released: count('RELEASED'),
      onHold: count('ON_HOLD'),
    }
  }

  override async transition(
    input: Parameters<FakeReportReleaseRepository['transition']>[0],
  ) {
    this.syncBatch(input.batchId)
    const updated = await super.transition(input)
    const reportBatch = this.reports.batches.get(input.batchId)

    if (reportBatch) {
      Object.assign(reportBatch, input.set, {
        releaseStatus: input.next,
        updatedAt: new Date(),
      })
    }

    const record = this.records.get(input.batchId)

    if (record) {
      record.batch = cloneBatch({
        ...record.batch,
        ...input.set,
        releaseStatus: input.next,
      })
    }

    return {
      ...(reportBatch ?? record?.batch ?? updated),
    }
  }

  override async getPreview(batchId: string, versionId: string) {
    this.syncBatch(batchId)
    return super.getPreview(batchId, versionId)
  }
}

export interface ReportRuntimeOptions {
  data?: ReportGenerationData
  storage?: MemoryStorageAdapter
  template?: ReportTemplate
  renderPdf?: ReportServiceOptions['renderPdf']
  leaseStore?: BatchLeaseStore
  /** Opt into the production canonical batch contract in the fake repository. */
  canonical?: boolean
  refreshClock?: () => Date
  refreshRetryBaseDelayMs?: number
  refreshMaxRetryDelayMs?: number
  refreshLeaseTtlMs?: number
  refreshMaxAttempts?: number
  worker?: Partial<
    Pick<
      ReportWorkerOptions,
      | 'concurrency'
      | 'batchSize'
      | 'timeBudgetMs'
      | 'leaseTtlMs'
      | 'clock'
      | 'ownerId'
    >
  >
  platformUserId?: string
}

export interface ReportRuntime {
  data: ReportGenerationData
  schoolId: string
  repository: FakeReportRepository
  storage: MemoryStorageAdapter
  releaseRepository: SyncedReleaseRepository
  reportService: ReportService
  releaseService: ReportReleaseService
  refreshTasks: ReportRefreshTaskRepository
  refreshService: ReportRefreshService
  leaseStore: BatchLeaseStore
  workerService: ReportWorkerService
  workflow: ReportWorkflowService
  adminReleaseActor: ReportReleaseActor
  adminReportActor: ReportActor
  platformActor: PlatformReportActor
  platformReleaseAudit: ReportReleaseAuditContext
  adminReportAudit: ReportAuditContext
  createRequest: () => Promise<{
    batch: ReportBatchRecord
  }>
  createWorker: (
    overrides?: Partial<ReportWorkerOptions>,
  ) => ReportWorkerService
}

export function createReportRuntime(
  options: ReportRuntimeOptions = {},
): ReportRuntime {
  const data = options.data ?? makeReportData()
  const schoolId = data.school.id
  const repository: FakeReportRepository = options.canonical
    ? new FakeCanonicalReportRepository([data])
    : new FakeReportRepository([data])
  const storage = options.storage ?? new MemoryStorageAdapter()
  const releaseRepository = new SyncedReleaseRepository(repository)
  const refreshTasks = createMemoryReportRefreshTaskRepository(
    options.refreshClock,
  )
  if (repository instanceof FakeCanonicalReportRepository) {
    repository.attachRefreshTasks(refreshTasks, options.refreshClock)
  }
  const reportService = new ReportService({
    repository,
    storage,
    template: options.template ?? 'standard',
    renderPdf: options.renderPdf ?? stubRenderPdf(),
  })
  const refreshService = new ReportRefreshService({
    reports: reportService,
    tasks: refreshTasks,
    clock: options.refreshClock,
    retryBaseDelayMs: options.refreshRetryBaseDelayMs,
    maxRetryDelayMs: options.refreshMaxRetryDelayMs,
    leaseTtlMs: options.refreshLeaseTtlMs,
    maxAttempts: options.refreshMaxAttempts,
  })
  const releaseService = new ReportReleaseService({
    repository: releaseRepository,
    storage,
  })
  const leaseStore =
    options.leaseStore ?? createMemoryBatchLeaseStore()
  const workerConfig = options.worker ?? {}
  const makeWorker = (overrides: Partial<ReportWorkerOptions> = {}) =>
    new ReportWorkerService({
      reports: reportService,
      releases: releaseService,
      leaseStore,
      concurrency: workerConfig.concurrency ?? 2,
      batchSize: workerConfig.batchSize ?? 50,
      timeBudgetMs: workerConfig.timeBudgetMs ?? 60_000,
      leaseTtlMs: workerConfig.leaseTtlMs ?? 60_000,
      clock: workerConfig.clock,
      ownerId: workerConfig.ownerId,
      ...overrides,
    })
  const workerService = makeWorker()
  const workflow = new ReportWorkflowService({
    reports: reportService,
    releases: releaseService,
    worker: workerService,
  })

  const adminReleaseActor: ReportReleaseActor = {
    schoolId,
    userId: SCHOOL_ADMIN_USER_ID,
    membershipId: SCHOOL_ADMIN_MEMBERSHIP_ID,
    role: 'SCHOOL_ADMIN',
  }
  const adminReportActor: ReportActor = {
    ...adminReleaseActor,
  }
  const platformUserId = options.platformUserId ?? PLATFORM_USER_ID
  const platformActor: PlatformReportActor = { userId: platformUserId }
  const platformReleaseAudit: ReportReleaseAuditContext = {
    actorUserId: platformUserId,
    actorMembershipId: null,
    actorRole: 'PLATFORM_SUPER_ADMIN',
    ipAddress: null,
    userAgent: null,
  }
  const adminReportAudit: ReportAuditContext = {
    actorUserId: SCHOOL_ADMIN_USER_ID,
    actorMembershipId: SCHOOL_ADMIN_MEMBERSHIP_ID,
    ipAddress: null,
    userAgent: null,
  }

  async function createRequest() {
    return reportService.createRequest(
      adminReportActor,
      {
        academicYearId: data.academicYear.id,
        academicTermId: data.academicTerm.id,
      },
      adminReportAudit,
    )
  }

  return {
    data,
    schoolId,
    repository,
    storage,
    releaseRepository,
    reportService,
    releaseService,
    refreshTasks,
    refreshService,
    leaseStore,
    workerService,
    workflow,
    adminReleaseActor,
    adminReportActor,
    platformActor,
    platformReleaseAudit,
    adminReportAudit,
    createRequest,
    createWorker: makeWorker,
  }
}

/**
 * Runs bounded worker chunks until the batch reaches a terminal status or the
 * loop guard trips, recording the per-chunk results for assertions.
 */
export async function drainWorker(
  worker: ReportWorkerService,
  batchId: string,
  limit = 500,
) {
  const runs: Awaited<ReturnType<ReportWorkerService['run']>>[] = []

  for (let index = 0; index < limit; index += 1) {
    const outcome = await worker.run({ batchId })
    runs.push(outcome)
    const result = outcome.results[0]

    if (!result || !result.hasMore || result.completed) {
      return { runs, last: result ?? null }
    }
  }

  throw new Error(`Worker did not finish batch ${batchId} within ${limit} runs`)
}

export async function seedRuntimeReleaseRequest(
  runtime: ReportRuntime,
  options: {
    releaseStatus?: ReportReleaseBatchRecord['batch']['releaseStatus']
    batchStatus?: ReportBatchRecord['status']
    requestedPupilCount?: number
    generatedCount?: number
    failedCount?: number
    skippedCount?: number
    failures?: Array<{
      pupilId: string | null
      pupilName: string | null
      code: string
      message: string
    }>
    submittedAt?: Date | null
  } = {},
): Promise<FakeReleaseSeed> {
  const seed = await buildReleaseSeed(runtime.storage, {
    schoolId: runtime.schoolId,
    academicYearId: runtime.data.academicYear.id,
    academicTermId: runtime.data.academicTerm.id,
    classId: runtime.data.class.id,
    releaseStatus: options.releaseStatus ?? 'APPROVED',
    batchStatus: options.batchStatus ?? 'PENDING',
    requestedPupilCount: options.requestedPupilCount ?? 1,
    generatedCount: options.generatedCount ?? 0,
    failedCount: options.failedCount ?? 0,
    skippedCount: options.skippedCount ?? 0,
    failures: options.failures ?? [],
    submittedAt: options.submittedAt ?? new Date(),
    includeInvoice: false,
    versionClassId: runtime.data.class.id,
  })

  runtime.releaseRepository.seed(seed)
  runtime.repository.batches.set(seed.record.batch.id, {
    ...seed.record.batch,
  })
  return seed
}

export function makeSkippedPupil(
  pupilId: string,
  fingerprint: string | null,
  version: number | null,
): ReportSkippedPupil {
  return {
    pupilId,
    fingerprint,
    version,
    recordedAt: new Date(),
  }
}

export function randomBatchId(): string {
  return randomUUID()
}
