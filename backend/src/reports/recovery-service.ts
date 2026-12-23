import { HttpError } from '../errors/http-error.js'
import type { ReportReleaseAuditContext } from './release-repository.js'
import type {
  ReportReleaseBatchDetail,
  ReportReleaseService,
} from './release-service.js'
import {
  addRecoveryCounts,
  applyBatchRunningOverlay,
  assessFailure,
  automaticPupilIdsFor,
  countsForAssessments,
  eligiblePupilIdsFor,
  emptyRecoveryCounts,
  evaluateLiveCause,
  recoveryGroupKey,
  type LiveCauseEvaluation,
  type RecoveryAssessment,
  type RecoveryBatchSummary,
  type RecoveryCounts,
  type RecoveryDashboard,
  type RecoveryFailureInput,
  type RecoveryGroupSummary,
} from './recovery.js'
import type {
  ReportActor,
  ReportAuditContext,
  ReportBatchClaimResult,
  ReportGenerationData,
  ReportRecoveryCandidate,
  ReportRecoveryCandidateFilter,
  ReportRepository,
} from './repository.js'
import type { ReportService } from './service.js'
import type { ReportRefreshService } from './refresh-service.js'
import type { ReportWorkerService } from './worker-service.js'

export interface ReportRecoveryTrigger {
  schoolId: string
  academicYearId?: string
  academicTermId?: string
  classId?: string
  pupilId?: string
  reason?: string
}

export interface ReportRecoveryDashboardFilter {
  schoolId?: string
  batchId?: string
  academicYearId?: string
  academicTermId?: string
  classId?: string
  pupilId?: string
}

export interface ReportRecoveryRetryResult {
  batch: ReportReleaseBatchDetail
  eligiblePupilIds: string[]
  claimedPupilIds: string[]
  skippedPupilIds: string[]
  outcome: ReportBatchClaimResult['outcome']
  alreadyRunning: boolean
}

export interface ReportRecoveryRunSummary {
  batchesChecked: number
  batchesQueued: number
  pupilsQueued: number
}

export interface ReportRecoveryServiceOptions {
  repository: ReportRepository
  reports: ReportService
  releases: ReportReleaseService
  worker?: ReportWorkerService
  /** Central stale-report detection and background regeneration. */
  refresh?: ReportRefreshService
  clock?: () => Date
  /** Bounded number of batches handled by one mutation-triggered pass. */
  triggerMaxBatches?: number
  /** Bounded number of batches handled by one scheduled reconciliation pass. */
  reconciliationMaxBatches?: number
  /** Distinct released-report scopes checked for bypassed mutations per pass. */
  reconciliationSweepScopes?: number
  /** Wall-clock budget for one scheduled reconciliation pass. */
  reconciliationBudgetMs?: number
}

interface EvaluationDataResult {
  data: ReportGenerationData | null
  error: string | null
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.slice(0, 300)
  }

  return 'Unknown error'
}

function systemReportActor(schoolId: string): ReportActor {
  return {
    schoolId,
    userId: '',
    membershipId: null,
    role: 'PLATFORM_SUPER_ADMIN',
  }
}

const SYSTEM_REPORT_AUDIT: ReportAuditContext = {
  actorUserId: null,
  actorMembershipId: null,
  ipAddress: null,
  userAgent: null,
}

const SYSTEM_RELEASE_AUDIT: ReportReleaseAuditContext = {
  actorUserId: null,
  actorMembershipId: null,
  actorRole: 'SYSTEM_REPORT_RECOVERY',
  ipAddress: null,
  userAgent: null,
}

/**
 * Orchestrates grouped failure recovery without replacing the existing report
 * generation, worker, lease, release or diagnostic paths.
 *
 * - Dashboards and bulk retry always re-evaluate the live persisted data, so a
 *   stored diagnostic row alone never makes a pupil eligible.
 * - Manual eligible retry claims only the re-evaluated pupil ids in the
 *   original batch and runs the same durable worker/auto-release pipeline.
 * - Authorised source-data mutations and scheduled reconciliation reuse the
 *   same evaluation and claim rules, with infrastructure backoff and finite
 *   attempt limits.
 */
export class ReportRecoveryService {
  private readonly repository: ReportRepository
  private readonly reports: ReportService
  private readonly releases: ReportReleaseService
  private readonly worker: ReportWorkerService | undefined
  private readonly refresh: ReportRefreshService | undefined
  private readonly clock: () => Date
  private readonly triggerMaxBatches: number
  private readonly reconciliationMaxBatches: number
  private readonly reconciliationSweepScopes: number
  private readonly reconciliationBudgetMs: number
  private readonly inFlightBatches = new Set<string>()

  constructor(options: ReportRecoveryServiceOptions) {
    this.repository = options.repository
    this.reports = options.reports
    this.releases = options.releases
    this.worker = options.worker
    this.refresh = options.refresh
    this.clock = options.clock ?? (() => new Date())
    this.triggerMaxBatches = Math.max(
      1,
      Math.floor(options.triggerMaxBatches ?? 10),
    )
    this.reconciliationMaxBatches = Math.max(
      1,
      Math.floor(options.reconciliationMaxBatches ?? 5),
    )
    this.reconciliationSweepScopes = Math.max(
      1,
      Math.floor(options.reconciliationSweepScopes ?? 4),
    )
    this.reconciliationBudgetMs = Math.max(
      1_000,
      options.reconciliationBudgetMs ?? 25_000,
    )
  }

  async getDashboard(
    filter: ReportRecoveryDashboardFilter = {},
  ): Promise<RecoveryDashboard> {
    const now = this.clock()
    const candidates = await this.repository.listActiveFailureCandidates({
      schoolId: filter.schoolId,
      batchId: filter.batchId,
      academicYearId: filter.academicYearId,
      academicTermId: filter.academicTermId,
      classId: filter.classId,
      pupilId: filter.pupilId,
      limit: 500,
    })
    const assessmentsByBatch = await this.evaluateCandidates(candidates, now)
    const batchMeta = new Map<string, ReportRecoveryCandidate>()

    for (const candidate of candidates) {
      if (!batchMeta.has(candidate.batch.id)) {
        batchMeta.set(candidate.batch.id, candidate)
      }
    }

    const groups = new Map<string, RecoveryGroupSummary>()

    for (const [batchId, meta] of batchMeta) {
      const rawAssessments = assessmentsByBatch.get(batchId) ?? []
      const assessments =
        meta.batch.status === 'RUNNING'
          ? applyBatchRunningOverlay(rawAssessments)
          : rawAssessments
      const counts = countsForAssessments(assessments)
      const totalEligible =
        meta.totalEligible ?? meta.batch.requestedPupilCount
      const remainingCount = Math.max(
        0,
        totalEligible -
          meta.batch.generatedCount -
          meta.batch.skippedCount -
          meta.batch.failedCount,
      )
      const processingCount =
        meta.batch.status === 'RUNNING'
          ? Math.max(meta.processingCount, counts.processing)
          : 0
      const batchSummary: RecoveryBatchSummary = {
        batchId,
        schoolId: meta.batch.schoolId,
        schoolName: meta.schoolName,
        academicYearId: meta.batch.academicYearId,
        academicYearName: meta.academicYearName,
        academicTermId: meta.batch.academicTermId,
        academicTermName: meta.academicTermName,
        classId: meta.batch.classId,
        className: meta.className,
        batchStatus: meta.batch.status,
        releaseStatus: meta.batch.releaseStatus,
        requestedPupilCount: meta.batch.requestedPupilCount,
        generatedCount: meta.batch.generatedCount,
        processingCount,
        failedCount: meta.batch.failedCount,
        remainingCount,
        lastActivityAt: meta.lastActivityAt,
        counts,
        eligiblePupilIds: eligiblePupilIdsFor(assessments),
        assessments,
      }
      const key = recoveryGroupKey({
        schoolId: meta.batch.schoolId,
        academicYearId: meta.batch.academicYearId,
        academicTermId: meta.batch.academicTermId,
      })
      const group = groups.get(key) ?? {
        key,
        schoolId: meta.batch.schoolId,
        schoolName: meta.schoolName,
        academicYearId: meta.batch.academicYearId,
        academicYearName: meta.academicYearName,
        academicTermId: meta.batch.academicTermId,
        academicTermName: meta.academicTermName,
        batches: [],
        counts: emptyRecoveryCounts(),
        lastActivityAt: null,
      }
      group.batches.push(batchSummary)
      addRecoveryCounts(group.counts, counts)
      if (
        meta.lastActivityAt &&
        (!group.lastActivityAt ||
          meta.lastActivityAt.getTime() > group.lastActivityAt.getTime())
      ) {
        group.lastActivityAt = meta.lastActivityAt
      }
      groups.set(key, group)
    }

    const totals = emptyRecoveryCounts()
    const groupList = [...groups.values()]

    for (const group of groupList) {
      addRecoveryCounts(totals, group.counts)
      group.batches.sort((left, right) => {
        const leftTime =
          left.lastActivityAt?.getTime() ?? Number.NEGATIVE_INFINITY
        const rightTime =
          right.lastActivityAt?.getTime() ?? Number.NEGATIVE_INFINITY
        if (rightTime !== leftTime) return rightTime - leftTime
        return left.batchId.localeCompare(right.batchId)
      })
    }

    groupList.sort((left, right) => {
      const leftTime =
        left.lastActivityAt?.getTime() ?? Number.NEGATIVE_INFINITY
      const rightTime =
        right.lastActivityAt?.getTime() ?? Number.NEGATIVE_INFINITY
      if (rightTime !== leftTime) return rightTime - leftTime
      return left.key.localeCompare(right.key)
    })

    return {
      groups: groupList,
      totals,
      generatedAt: now,
    }
  }

  /**
   * Re-evaluates live data for one batch and retries only the failures that
   * are actually eligible right now. Successes, other unresolved failures and
   * the batch id are preserved.
   */
  async retryEligible(
    actor: { userId: string },
    batchId: string,
    audit: ReportReleaseAuditContext,
  ): Promise<ReportRecoveryRetryResult> {
    const detail = await this.releases.getPlatformBatch(batchId)

    if (
      detail.generationStatus === 'SUPERSEDED' &&
      detail.canonicalBatchId &&
      detail.canonicalBatchId !== detail.id
    ) {
      return this.retryEligible(actor, detail.canonicalBatchId, audit)
    }

    if (detail.releaseStatus !== 'APPROVED') {
      throw new HttpError(
        409,
        'Only an accepted request with pending generation can be retried.',
      )
    }

    if (detail.generationStatus === 'RUNNING') {
      return {
        batch: detail,
        eligiblePupilIds: [],
        claimedPupilIds: [],
        skippedPupilIds: [],
        outcome: 'ALREADY_RUNNING',
        alreadyRunning: true,
      }
    }

    if (detail.generationStatus === 'COMPLETED') {
      throw new HttpError(
        409,
        'This request has already generated every required report.',
      )
    }

    if (
      detail.generationStatus !== 'COMPLETED_WITH_FAILURES' &&
      detail.generationStatus !== 'FAILED'
    ) {
      throw new HttpError(
        409,
        'Only a request with failed reports can be retried.',
      )
    }

    const now = this.clock()
    const candidates = await this.repository.listActiveFailureCandidates({
      batchId,
      limit: 500,
    })
    const assessmentsByBatch = await this.evaluateCandidates(candidates, now)
    const assessments = assessmentsByBatch.get(batchId) ?? []
    const eligiblePupilIds = eligiblePupilIdsFor(assessments)
    const failedPupilIds = new Set(
      assessments
        .map((assessment) => assessment.pupilId)
        .filter((pupilId): pupilId is string => Boolean(pupilId)),
    )
    const eligibleSet = new Set(eligiblePupilIds)
    const skippedPupilIds = [...failedPupilIds]
      .filter((pupilId) => !eligibleSet.has(pupilId))
      .sort()

    if (eligiblePupilIds.length === 0) {
      const counts = countsForAssessments(assessments)
      throw new HttpError(
        409,
        'No failed reports are eligible for retry right now. Correct missing information, await school administrator acceptance, or resolve failures that require manual intervention.',
        { counts },
      )
    }

    const reportActor: ReportActor = {
      schoolId: detail.schoolId,
      userId: audit.actorUserId ?? actor.userId,
      membershipId: audit.actorMembershipId,
      role: 'PLATFORM_SUPER_ADMIN',
    }
    const reportAudit: ReportAuditContext = {
      actorUserId: audit.actorUserId ?? actor.userId,
      actorMembershipId: audit.actorMembershipId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
    }

    const claim = await this.reports.claimBatchGeneration(
      reportActor,
      batchId,
      reportAudit,
      'retry',
      undefined,
      eligiblePupilIds,
    )

    if (claim.outcome !== 'CLAIMED') {
      const current = await this.releases.getPlatformBatch(batchId)
      return {
        batch: current,
        eligiblePupilIds,
        claimedPupilIds: [],
        skippedPupilIds,
        outcome: claim.outcome,
        alreadyRunning: claim.outcome === 'ALREADY_RUNNING',
      }
    }

    await this.reports
      .recordWorkerEvent(
        reportActor,
        batchId,
        'REPORT_RECOVERY_RETRY_QUEUED',
        {
          eligiblePupilIds,
          skippedPupilIds,
          source: 'PLATFORM_MANUAL',
        },
        reportAudit,
      )
      .catch(() => undefined)

    try {
      await this.worker?.run({ batchId, maxBatches: 1 })
    } catch {
      // The batch remains RUNNING under the durable lease; the platform
      // advance/cron continuation path resumes it without a duplicate claim.
    }

    let current = await this.releases.getPlatformBatch(batchId)

    if (
      current.generationStatus === 'COMPLETED' &&
      current.releaseStatus === 'APPROVED' &&
      current.reportCount > 0
    ) {
      current = await this.releases.autoRelease(batchId, audit)
    }

    return {
      batch: current,
      eligiblePupilIds,
      claimedPupilIds: eligiblePupilIds,
      skippedPupilIds,
      outcome: 'CLAIMED',
      alreadyRunning: false,
    }
  }

  /**
   * Event-driven recovery after an authorised source-data mutation. Failures
   * matching the affected school/term/class/pupil are re-evaluated against the
   * persisted data and only genuinely eligible pupils are queued. Never throws
   * so the originating save operation cannot fail because of recovery.
   */
  async onSourceDataChanged(
    trigger: ReportRecoveryTrigger,
  ): Promise<ReportRecoveryRunSummary> {
    const summary: ReportRecoveryRunSummary = {
      batchesChecked: 0,
      batchesQueued: 0,
      pupilsQueued: 0,
    }

    try {
      const now = this.clock()
      const candidates = await this.repository.listActiveFailureCandidates({
        schoolId: trigger.schoolId,
        academicYearId: trigger.academicYearId,
        academicTermId: trigger.academicTermId,
        classId: trigger.classId,
        pupilId: trigger.pupilId,
        batchStatuses: ['FAILED', 'COMPLETED_WITH_FAILURES'],
        releaseStatuses: ['APPROVED'],
        limit: 250,
      })

      if (candidates.length === 0) {
        await this.detectStaleReports(trigger)
        return summary
      }

      const byBatch = new Map<string, ReportRecoveryCandidate[]>()
      for (const candidate of candidates) {
        const list = byBatch.get(candidate.batch.id) ?? []
        list.push(candidate)
        byBatch.set(candidate.batch.id, list)
      }

      for (const [batchId, batchCandidates] of byBatch) {
        if (summary.batchesChecked >= this.triggerMaxBatches) break
        summary.batchesChecked += 1

        const meta = batchCandidates[0]!
        const detail = await this.releases
          .getPlatformBatch(batchId)
          .catch(() => null)

        if (!detail || !this.batchAllowsAutomaticRetry(detail)) {
          continue
        }

        const assessmentsByBatch = await this.evaluateCandidates(
          batchCandidates,
          now,
        )
        const assessments = assessmentsByBatch.get(batchId) ?? []
        const pupilIds = automaticPupilIdsFor(assessments)

        if (pupilIds.length === 0) {
          continue
        }

        const queued = await this.queueAutomaticRetry(
          batchId,
          meta.batch.schoolId,
          pupilIds,
          trigger.reason ?? 'SOURCE_DATA_CHANGED',
        )

        if (queued) {
          summary.batchesQueued += 1
          summary.pupilsQueued += pupilIds.length
        }
      }
    } catch {
      // Recovery is best-effort event-driven follow-up; the mutation response
      // and its own transactional semantics are authoritative.
    }

    await this.detectStaleReports(trigger)

    return summary
  }

  /**
   * Detects released reports whose rendered snapshot no longer matches live
   * School Admin/assessment data and persists deduplicated refresh markers.
   * Called by authorised source mutation routes through onSourceDataChanged.
   */
  async detectStaleReports(trigger: ReportRecoveryTrigger) {
    if (!this.refresh) return null

    try {
      return await this.refresh.detectStale(trigger)
    } catch {
      return null
    }
  }

  /**
   * Bounded browser-independent scheduled reconciliation. Finds failures whose
   * inputs/acceptance were corrected without an in-request trigger, honours
   * infrastructure backoff/attempt limits, and queues only eligible pupils.
   */
  async handleReconciliation(options: {
    now?: Date
    maxBatches?: number
    budgetMs?: number
  } = {}): Promise<ReportRecoveryRunSummary> {
    const summary: ReportRecoveryRunSummary = {
      batchesChecked: 0,
      batchesQueued: 0,
      pupilsQueued: 0,
    }
    const startedAt = Date.now()
    const budgetMs = Math.max(
      100,
      options.budgetMs ?? this.reconciliationBudgetMs,
    )
    const deadlineAt = startedAt + budgetMs
    const remaining = () => Math.max(0, deadlineAt - Date.now())
    const now = options.now ?? this.clock()

    try {
      const maxBatches = Math.max(
        1,
        Math.floor(options.maxBatches ?? this.reconciliationMaxBatches),
      )
      const candidates = await this.repository.listActiveFailureCandidates({
        batchStatuses: ['FAILED', 'COMPLETED_WITH_FAILURES'],
        releaseStatuses: ['APPROVED'],
        limit: 300,
      })

      const byBatch = new Map<string, ReportRecoveryCandidate[]>()
      for (const candidate of candidates) {
        const list = byBatch.get(candidate.batch.id) ?? []
        list.push(candidate)
        byBatch.set(candidate.batch.id, list)
      }

      for (const [batchId, batchCandidates] of byBatch) {
        if (
          summary.batchesChecked >= maxBatches ||
          remaining() <= 0
        ) {
          break
        }
        summary.batchesChecked += 1

        const meta = batchCandidates[0]!
        const assessmentsByBatch = await this.evaluateCandidates(
          batchCandidates,
          now,
        )
        const assessments = assessmentsByBatch.get(batchId) ?? []
        const pupilIds = automaticPupilIdsFor(assessments)

        if (pupilIds.length === 0) {
          continue
        }

        if (remaining() <= 0) {
          break
        }

        const detail = await this.releases
          .getPlatformBatch(batchId)
          .catch(() => null)

        if (!detail || !this.batchAllowsAutomaticRetry(detail)) {
          continue
        }

        const queued = await this.queueAutomaticRetry(
          batchId,
          meta.batch.schoolId,
          pupilIds,
          'SCHEDULED_RECONCILIATION',
        )

        if (queued) {
          summary.batchesQueued += 1
          summary.pupilsQueued += pupilIds.length
        }
      }
    } catch {
      // Scheduled recovery never throws to the worker/cron endpoint.
    }

    // Periodic bounded stale sweep catches authorised mutations that bypassed
    // an in-request trigger while the browser/session was offline.
    if (this.refresh && remaining() >= 250) {
      try {
        const scopes = await this.repository.listRefreshSweepScopes?.(
          this.reconciliationSweepScopes,
        )
        for (const scope of scopes ?? []) {
          if (remaining() < 250) break
          await this.refresh.detectStale({
            schoolId: scope.schoolId,
            academicYearId: scope.academicYearId,
            academicTermId: scope.academicTermId,
            classId: scope.classId,
            reason: 'SCHEDULED_STALE_SWEEP',
          })
        }
      } catch {
        // Stale sweep is bounded and best-effort.
      }
    }

    const refreshBudgetMs = remaining()
    if (this.refresh && refreshBudgetMs >= 200) {
      try {
        await this.refresh.processPending({
          limit: 25,
          budgetMs: refreshBudgetMs,
        })
      } catch {
        // Stale refresh processing is bounded and best-effort.
      }
    }

    return summary
  }

  private async evaluateCandidates(
    candidates: ReportRecoveryCandidate[],
    now: Date,
  ): Promise<Map<string, RecoveryAssessment[]>> {
    const dataCache = new Map<string, EvaluationDataResult>()
    const byBatch = new Map<string, RecoveryAssessment[]>()

    for (const candidate of candidates) {
      const dataKey = [
        candidate.batch.schoolId,
        candidate.batch.academicYearId,
        candidate.batch.academicTermId,
        candidate.failure.classId,
      ].join('|')
      let dataResult = dataCache.get(dataKey)

      if (!dataResult) {
        try {
          const data = await this.repository.loadGenerationData(
            systemReportActor(candidate.batch.schoolId),
            {
              academicYearId: candidate.batch.academicYearId,
              academicTermId: candidate.batch.academicTermId,
              classId: candidate.failure.classId,
            },
          )
          dataResult = { data, error: null }
        } catch (error) {
          dataResult = { data: null, error: errorMessage(error) }
        }
        dataCache.set(dataKey, dataResult)
      }

      const live: LiveCauseEvaluation = dataResult.data
        ? evaluateLiveCause(candidate.failure, dataResult.data)
        : {
            resolved: false,
            requiresAcademicAcceptance: false,
            reason: `Stored report data could not be loaded: ${dataResult.error}`,
          }
      const input: RecoveryFailureInput = {
        id: candidate.failure.id,
        batchId: candidate.failure.batchId,
        classId: candidate.failure.classId,
        className: candidate.className,
        pupilId: candidate.failure.pupilId,
        pupilName: candidate.pupilName ?? candidate.failure.pupilName,
        code: candidate.failure.code,
        message: candidate.failure.message,
        stage: candidate.failure.stage,
        attemptCount: candidate.failure.attemptCount,
        lastAttemptAt: candidate.failure.lastAttemptAt,
      }
      const assessment = assessFailure(input, live, now)
      const list = byBatch.get(candidate.batch.id) ?? []
      list.push(assessment)
      byBatch.set(candidate.batch.id, list)
    }

    return byBatch
  }

  private batchAllowsAutomaticRetry(
    detail: ReportReleaseBatchDetail,
  ): boolean {
    if (detail.releaseStatus !== 'APPROVED') return false
    if (
      detail.generationStatus !== 'FAILED' &&
      detail.generationStatus !== 'COMPLETED_WITH_FAILURES'
    ) {
      return false
    }

    return !detail.eligibility.issues.some(
      (issue) =>
        issue.code === 'SCHOOL_INACTIVE' ||
        issue.code === 'YEAR_TERM_INVALID' ||
        issue.code === 'REPORT_SCOPE_INVALID',
    )
  }

  private async queueAutomaticRetry(
    batchId: string,
    schoolId: string,
    pupilIds: string[],
    reason: string,
  ): Promise<boolean> {
    if (pupilIds.length === 0 || this.inFlightBatches.has(batchId)) {
      return false
    }

    this.inFlightBatches.add(batchId)

    try {
      const actor = systemReportActor(schoolId)
      const claim = await this.reports
        .claimBatchGeneration(
          actor,
          batchId,
          SYSTEM_REPORT_AUDIT,
          'retry',
          undefined,
          pupilIds,
        )
        .catch(() => null)

      if (!claim || claim.outcome !== 'CLAIMED') {
        return false
      }

      await this.reports
        .recordWorkerEvent(
          actor,
          batchId,
          'REPORT_RECOVERY_AUTO_QUEUED',
          { pupilIds, reason },
          SYSTEM_REPORT_AUDIT,
        )
        .catch(() => undefined)

      try {
        await this.worker?.run({ batchId, maxBatches: 1 })
      } catch {
        // Leave the RUNNING batch to the scheduled worker continuation.
      }

      const current = await this.releases
        .getPlatformBatch(batchId)
        .catch(() => null)

      if (
        current &&
        current.generationStatus === 'COMPLETED' &&
        current.releaseStatus === 'APPROVED' &&
        current.reportCount > 0
      ) {
        await this.releases
          .autoRelease(batchId, SYSTEM_RELEASE_AUDIT)
          .catch(() => undefined)
      }

      return true
    } catch {
      return false
    } finally {
      this.inFlightBatches.delete(batchId)
    }
  }
}

/**
 * Best-effort event-driven recovery helper for authorised source-data
 * mutation routes. It never throws so the originating save/update response and
 * its own transaction semantics remain authoritative.
 */
export async function triggerReportRecovery(
  recovery: ReportRecoveryService | undefined,
  trigger: ReportRecoveryTrigger,
): Promise<ReportRecoveryRunSummary | null> {
  if (!recovery) {
    return null
  }

  try {
    return await recovery.onSourceDataChanged(trigger)
  } catch {
    return null
  }
}

export type {
  RecoveryAssessment,
  RecoveryBatchSummary,
  RecoveryCounts,
  RecoveryDashboard,
  RecoveryGroupSummary,
  ReportRecoveryCandidateFilter,
}
