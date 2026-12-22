import { HttpError } from '../errors/http-error.js'
import type {
  PlatformReportActor,
  ReportReleaseActor,
  ReportReleaseAuditContext,
  ReportReleaseBatchFilter,
} from './release-repository.js'
import {
  ReportReleaseService,
  type ReportReleaseBatchDetail,
  type ReportReleaseBatchSummary,
} from './release-service.js'
import type {
  GenerationItemResult,
  ReportRequestClassSummary,
  ReportRequestResult,
} from './service.js'
import { ReportService } from './service.js'
import type { ReportWorkerService } from './worker-service.js'
import type {
  ReportActor,
  ReportAuditContext,
  ReportBatchDetail,
} from './repository.js'

export interface ReportRequestDetail extends ReportReleaseBatchDetail {
  classes: ReportRequestClassSummary[]
}

export interface ReportRequestActionResult {
  batch: ReportRequestDetail
  results: GenerationItemResult[]
}

export interface ReportRequestAdvanceResult {
  batch: ReportRequestDetail
  results: GenerationItemResult[]
  processed: number
  hasMore: boolean
  completed: boolean
}

export interface ReportRequestWorkflowOptions {
  reports: ReportService
  releases: ReportReleaseService
  /**
   * Durable worker invoked for one bounded chunk after a successful claim.
   * Serverless requests never leave an unawaited promise; if the request is
   * terminated the lease expires and the batch remains resumable.
   */
  worker?: ReportWorkerService
}

/**
 * Report-generation workflow.
 *
 * Academic acceptance happens in the school assessment workspace and belongs to
 * the school administrator. A school administrator then submits one term-wide
 * generation request. The platform super administrator has a single operational
 * action for an accepted request: Generate Reports. Generation consumes only
 * accepted results and the completed batch is made available automatically, so
 * there is no separate platform approval or manual release step. Payment is not
 * part of this orchestration; billing services and historical rows are untouched.
 */
export class ReportWorkflowService {
  private readonly reports: ReportService
  private readonly releases: ReportReleaseService
  private readonly worker: ReportWorkerService | undefined

  constructor(options: ReportRequestWorkflowOptions) {
    this.reports = options.reports
    this.releases = options.releases
    this.worker = options.worker
  }

  async submitRequest(
    actor: ReportReleaseActor,
    input: { academicYearId: string; academicTermId: string },
    audit: ReportAuditContext,
  ): Promise<ReportRequestResult> {
    return this.reports.createRequest(actor, input, audit)
  }

  async listSchoolRequests(
    actor: ReportReleaseActor,
    filter: { academicTermId?: string },
  ): Promise<ReportReleaseBatchSummary[]> {
    return this.releases.listSchoolBatches(actor, filter)
  }

  async getSchoolRequest(
    actor: ReportReleaseActor,
    batchId: string,
  ): Promise<{
    batch: ReportBatchDetail
    classes: ReportRequestClassSummary[]
  }> {
    if (actor.role !== 'SCHOOL_ADMIN') {
      throw new HttpError(
        403,
        'Only a school administrator may view report-generation requests.',
      )
    }

    return this.reports.getRequest(actor, batchId)
  }

  async listPlatformRequests(
    filter: ReportReleaseBatchFilter,
  ): Promise<ReportReleaseBatchSummary[]> {
    return this.releases.listPlatformBatches(filter)
  }

  async getPlatformRequest(batchId: string): Promise<ReportRequestDetail> {
    const detail = await this.releases.getPlatformBatch(batchId)
    return this.withClasses(detail)
  }

  /**
   * The developer's only operational action for an accepted request.
   *
   * A request created from accepted results is already APPROVED for generation.
   * Legacy requests queued in PENDING_PLATFORM_REVIEW are normalised
   * automatically as part of this action; the developer never performs a second
   * academic approval. The generated batch is made available to the school as
   * soon as every required report succeeds.
   */
  async generate(
    actor: PlatformReportActor,
    batchId: string,
    audit: ReportReleaseAuditContext,
  ): Promise<ReportRequestActionResult> {
    let detail = await this.releases.getPlatformBatch(batchId)

    if (
      detail.generationStatus === 'SUPERSEDED' &&
      detail.canonicalBatchId &&
      detail.canonicalBatchId !== detail.id
    ) {
      return this.generate(actor, detail.canonicalBatchId, audit)
    }

    // A duplicate Generate while the durable job is active returns the existing
    // job status instead of starting another run or failing the request.
    if (detail.generationStatus === 'RUNNING') {
      return { batch: await this.withClasses(detail), results: [] }
    }

    const canonical = Boolean(detail.canonicalKey)

    if (detail.releaseStatus === 'RELEASED' && !canonical) {
      throw new HttpError(
        409,
        'Reports have already been generated and made available.',
      )
    }

    if (
      canonical &&
      detail.generationStatus === 'COMPLETED' &&
      detail.releaseStatus === 'RELEASED'
    ) {
      // Repeated Generate on the canonical process returns the coherent
      // current state instead of creating a competing batch.
      return { batch: await this.withClasses(detail), results: [] }
    }

    if (detail.releaseStatus === 'ON_HOLD') {
      throw new HttpError(
        409,
        'This request is on hold and cannot be generated.',
      )
    }

    // Older requests were queued for platform review before academic acceptance
    // moved to the school administrator. They were created only after accepted
    // results existed, so normalise them without asking the developer to approve
    // academic scores again.
    if (detail.releaseStatus === 'PENDING_PLATFORM_REVIEW') {
      detail = await this.releases.approveRequest(actor, batchId, audit)
    }

    if (
      detail.releaseStatus !== 'APPROVED' &&
      !(canonical && detail.releaseStatus === 'RELEASED')
    ) {
      throw new HttpError(
        409,
        'This request is not eligible for report generation. Academic results must be accepted by the school administrator first.',
      )
    }

    // A legacy batch may already have been generated before the request
    // workflow existed. It only needs the automatic release step.
    if (detail.generationStatus === 'COMPLETED' && detail.reportCount > 0) {
      const released = await this.releases.release(actor, detail.id, audit)
      return {
        batch: await this.withClasses(released),
        results: [],
      }
    }

    if (detail.generationStatus === 'COMPLETED') {
      throw new HttpError(
        409,
        'This request has already generated every required report.',
      )
    }

    return this.claimAndRun(actor, detail, audit, false)
  }

  /**
   * Advances an already-RUNNING durable batch by one bounded worker chunk.
   *
   * This is the automatic continuation path for a batch whose previous worker
   * invocation ended at the serverless time budget or was interrupted. It never
   * creates a replacement batch, never re-claims a completed batch and never
   * duplicates successful report versions. Legacy requests still queued for
   * platform review are normalised exactly like Generate; terminal or blocked
   * release states are a safe no-op.
   */
  async advance(
    actor: PlatformReportActor,
    batchId: string,
    audit: ReportReleaseAuditContext,
  ): Promise<ReportRequestAdvanceResult> {
    let detail = await this.releases.getPlatformBatch(batchId)
    const blocked =
      (detail.releaseStatus === 'RELEASED' && !detail.canonicalKey) ||
      detail.releaseStatus === 'ON_HOLD' ||
      detail.releaseStatus === 'RETURNED'

    if (detail.generationStatus !== 'RUNNING' || blocked) {
      return {
        batch: await this.withClasses(detail),
        results: [],
        processed: 0,
        hasMore: false,
        completed: false,
      }
    }

    if (detail.releaseStatus === 'PENDING_PLATFORM_REVIEW') {
      detail = await this.releases.approveRequest(actor, batchId, audit)
    }

    if (!this.worker) {
      return {
        batch: await this.withClasses(detail),
        results: [],
        processed: 0,
        hasMore: false,
        completed: false,
      }
    }

    const run = await this.worker.run({ batchId: detail.id, maxBatches: 1 })
    const outcome =
      run.results.find((item) => item.batchId === detail.id) ?? run.results[0]
    let current = await this.releases.getPlatformBatch(detail.id)

    if (
      current.generationStatus === 'COMPLETED' &&
      current.releaseStatus === 'APPROVED' &&
      current.reportCount > 0
    ) {
      current = await this.releases.autoRelease(detail.id, audit)
    }

    const stillRunnable =
      current.generationStatus === 'RUNNING' &&
      current.releaseStatus !== 'RELEASED' &&
      current.releaseStatus !== 'ON_HOLD' &&
      current.releaseStatus !== 'RETURNED'

    return {
      batch: await this.withClasses(current),
      results: [],
      processed: outcome?.processed ?? 0,
      hasMore: stillRunnable && Boolean(outcome?.hasMore),
      completed: Boolean(outcome?.completed),
    }
  }

  /**
   * Retries only pupils whose generation failed. The atomic claim clears only
   * retryable failure rows; successful versions and eligibility failures remain
   * untouched so no pupil is generated twice.
   */
  async retry(
    actor: PlatformReportActor,
    batchId: string,
    audit: ReportReleaseAuditContext,
  ): Promise<ReportRequestActionResult> {
    const detail = await this.releases.getPlatformBatch(batchId)
    const canonical = Boolean(detail.canonicalKey)

    if (
      detail.generationStatus === 'SUPERSEDED' &&
      detail.canonicalBatchId &&
      detail.canonicalBatchId !== detail.id
    ) {
      return this.retry(actor, detail.canonicalBatchId, audit)
    }

    if (
      detail.releaseStatus !== 'APPROVED' &&
      !(canonical && detail.releaseStatus === 'RELEASED')
    ) {
      throw new HttpError(
        409,
        'Only an accepted request with pending generation can be retried.',
      )
    }

    if (detail.generationStatus === 'RUNNING') {
      return { batch: await this.withClasses(detail), results: [] }
    }

    if (detail.generationStatus === 'COMPLETED') {
      throw new HttpError(
        409,
        'This request has already generated every required report.',
      )
    }

    return this.claimAndRun(actor, detail, audit, true, undefined)
  }

  /**
   * Retries one failed pupil inside the existing batch without touching
   * successful versions, other pupils' failures, the batch id or counters
   * belonging to other pupils.
   */
  async retryPupil(
    actor: PlatformReportActor,
    batchId: string,
    pupilId: string,
    audit: ReportReleaseAuditContext,
  ): Promise<ReportRequestActionResult> {
    const detail = await this.releases.getPlatformBatch(batchId)
    const canonical = Boolean(detail.canonicalKey)

    if (
      detail.generationStatus === 'SUPERSEDED' &&
      detail.canonicalBatchId &&
      detail.canonicalBatchId !== detail.id
    ) {
      return this.retryPupil(actor, detail.canonicalBatchId, pupilId, audit)
    }

    if (
      detail.releaseStatus !== 'APPROVED' &&
      !(canonical && detail.releaseStatus === 'RELEASED')
    ) {
      throw new HttpError(
        409,
        'Only an accepted request with pending generation can be retried.',
      )
    }

    if (detail.generationStatus === 'RUNNING') {
      return { batch: await this.withClasses(detail), results: [] }
    }

    if (detail.generationStatus === 'COMPLETED') {
      throw new HttpError(
        409,
        'This request has already generated every required report.',
      )
    }

    return this.claimAndRun(actor, detail, audit, true, [pupilId])
  }

  private async claimAndRun(
    actor: PlatformReportActor,
    detail: ReportReleaseBatchDetail,
    audit: ReportReleaseAuditContext,
    retry: boolean,
    pupilIds?: string[],
  ): Promise<ReportRequestActionResult> {
    if (typeof this.reports.claimBatchGeneration !== 'function') {
      return this.generateSynchronously(actor, detail, audit, retry, pupilIds)
    }

    const reportAudit: ReportAuditContext = {
      actorUserId: audit.actorUserId,
      actorMembershipId: audit.actorMembershipId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
    }

    // Batch events are written with the real platform user id. A placeholder
    // id would fail the UUID foreign-key check in PostgreSQL.
    const reportActor: ReportActor = {
      schoolId: detail.schoolId,
      userId: audit.actorUserId ?? actor.userId,
      membershipId: audit.actorMembershipId ?? null,
      role: 'PLATFORM_SUPER_ADMIN',
    }

    const claim = await this.reports.claimBatchGeneration(
      reportActor,
      detail.id,
      reportAudit,
      retry ? 'retry' : 'generate',
      undefined,
      pupilIds,
    )

    if (claim.outcome !== 'CLAIMED') {
      const current = await this.releases.getPlatformBatch(detail.id)

      if (
        claim.outcome === 'ALREADY_COMPLETED' &&
        current.releaseStatus === 'APPROVED' &&
        current.reportCount > 0
      ) {
        const released = await this.releases.release(actor, detail.id, audit)
        return {
          batch: await this.withClasses(released),
          results: [],
        }
      }

      return { batch: await this.withClasses(current), results: [] }
    }

    if (this.worker) {
      await this.worker.run({ batchId: detail.id })
    }

    const current = await this.releases.getPlatformBatch(detail.id)

    if (
      current.generationStatus === 'COMPLETED' &&
      current.releaseStatus === 'APPROVED' &&
      current.reportCount > 0
    ) {
      const released = await this.releases.autoRelease(detail.id, audit)
      return {
        batch: await this.withClasses(released),
        results: [],
      }
    }

    return { batch: await this.withClasses(current), results: [] }
  }

  /**
   * Backwards-compatible path for legacy test doubles that only implement the
   * original synchronous ReportService methods. Production ReportService always
   * exposes claimBatchGeneration and never takes this branch.
   */
  private async generateSynchronously(
    actor: PlatformReportActor,
    detail: ReportReleaseBatchDetail,
    audit: ReportReleaseAuditContext,
    retry: boolean,
    pupilIds?: string[],
  ): Promise<ReportRequestActionResult> {
    const reportAudit: ReportAuditContext = {
      actorUserId: audit.actorUserId,
      actorMembershipId: audit.actorMembershipId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
    }
    const reportActor: ReportActor = {
      schoolId: detail.schoolId,
      userId: audit.actorUserId ?? actor.userId,
      membershipId: audit.actorMembershipId ?? null,
      role: 'PLATFORM_SUPER_ADMIN',
    }
    let generated

    try {
      generated = await this.reports.generateIntoBatch(
        reportActor,
        detail.id,
        reportAudit,
        { retry, ...(pupilIds ? { pupilIds } : {}) },
      )
    } catch (error) {
      const message =
        error instanceof HttpError
          ? error.message
          : 'Automatic report generation failed.'

      if (!(error instanceof HttpError && error.statusCode === 409)) {
        await this.reports
          .failBatch(reportActor, detail.id, message)
          .catch(() => undefined)
      }

      const alreadyConsolidated =
        error instanceof HttpError &&
        typeof error.details === 'object' &&
        error.details !== null &&
        (error.details as Record<string, unknown>).code ===
          'ALREADY_CONSOLIDATED'

      if (!alreadyConsolidated) {
        await this.releases
          .recordGenerationFailure(detail.id, detail.schoolId, message, audit)
          .catch(() => undefined)
      }

      throw error
    }

    if (generated.batch.status === 'COMPLETED') {
      const released = await this.releases.release(actor, detail.id, audit)
      return {
        batch: await this.withClasses(released),
        results: generated.results,
      }
    }

    const current = await this.releases.getPlatformBatch(detail.id)
    return {
      batch: await this.withClasses(current),
      results: generated.results,
    }
  }

  private async withClasses(
    detail: ReportReleaseBatchDetail,
  ): Promise<ReportRequestDetail> {
    try {
      const { classes } = await this.reports.getRequest(
        this.platformActor(detail.schoolId),
        detail.id,
      )

      return { ...detail, classes }
    } catch (error) {
      // The release repository and the report repository are the same database
      // in production. Unit tests may seed only one of them.
      if (error instanceof HttpError && error.statusCode === 404) {
        return { ...detail, classes: [] }
      }

      throw error
    }
  }

  private platformActor(schoolId: string): ReportActor {
    return {
      schoolId,
      userId: 'platform-report-workflow',
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN',
    }
  }
}
