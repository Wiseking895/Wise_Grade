import type {
  ReportAggregatePolicy,
  ReportBatchStatus,
  ReportFailureClass,
  ReportGenerationScope,
  ReportProgressStatus,
  ReportRecoveryState,
  ReportReleaseStatus,
  ReportTiePolicy,
} from './types'

export const BATCH_STATUS_LABELS: Record<ReportBatchStatus, string> = {
  PENDING: 'Pending',
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  COMPLETED_WITH_FAILURES: 'Completed with failures',
  FAILED: 'Failed',
  SUPERSEDED: 'Superseded',
}

export const PROGRESS_STATUS_LABELS: Record<ReportProgressStatus, string> = {
  PENDING: 'Pending',
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  PARTIALLY_FAILED: 'Partially failed',
  FAILED: 'Failed',
  SUPERSEDED: 'Superseded',
}

export const OVERALL_STATUS_LABELS: Record<string, string> = {
  CURRENT: 'Current',
  OUTDATED: 'Outdated',
  REFRESHING: 'Refreshing',
  AWAITING_ACCEPTANCE: 'Awaiting academic acceptance',
  RETRY_SCHEDULED: 'Retry scheduled',
  PENDING: 'Pending',
  RUNNING: 'Processing',
  FAILED: 'Failed',
  PARTIALLY_FAILED: 'Partially failed',
  SUPERSEDED: 'Superseded',
}

export const ACADEMIC_REVIEW_STATUS_LABELS: Record<string, string> = {
  AWAITING_ACCEPTANCE: 'Awaiting acceptance',
  ACCEPTED: 'Accepted',
  PENDING_REVIEW: 'Pending review',
}

export function overallStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown'
  return OVERALL_STATUS_LABELS[status] ?? status
}

export function overallStatusTone(
  status: string | null | undefined,
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (status) {
    case 'CURRENT':
      return 'success'
    case 'OUTDATED':
    case 'AWAITING_ACCEPTANCE':
    case 'RETRY_SCHEDULED':
    case 'FAILED':
    case 'PARTIALLY_FAILED':
      return 'warning'
    case 'REFRESHING':
    case 'PENDING':
    case 'RUNNING':
      return 'info'
    default:
      return 'neutral'
  }
}

export function academicReviewStatusLabel(
  status: string | null | undefined,
): string {
  if (!status) return 'Pending review'
  return ACADEMIC_REVIEW_STATUS_LABELS[status] ?? status
}

export function academicReviewStatusTone(
  status: string | null | undefined,
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (status) {
    case 'ACCEPTED':
      return 'success'
    case 'AWAITING_ACCEPTANCE':
    case 'PENDING_REVIEW':
      return 'warning'
    default:
      return 'neutral'
  }
}

/**
 * Accurate version attribution: named school staff, the automatic worker, the
 * platform super administrator, or a legacy record that predates attribution.
 */
export function versionAttributionLabel(version: {
  generatedByName?: string | null
  generationActorType?: string | null
  generationActorName?: string | null
}): string {
  const named = version.generatedByName?.trim()
  if (named) return named

  const actorName = version.generationActorName?.trim()
  if (actorName) return actorName

  switch (version.generationActorType) {
    case 'AUTOMATIC_WORKER':
      return 'Automatic report worker'
    case 'PLATFORM_SUPER_ADMIN':
      return 'Platform Super Admin'
    case 'SCHOOL_STAFF':
      return 'School staff'
    default:
      return 'Legacy generation record'
  }
}

export function progressTone(
  status: ReportProgressStatus,
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (status) {
    case 'COMPLETED':
      return 'success'
    case 'PARTIALLY_FAILED':
    case 'FAILED':
      return 'warning'
    case 'RUNNING':
      return 'info'
    default:
      return 'neutral'
  }
}

export function batchTone(
  status: ReportBatchStatus,
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (status) {
    case 'COMPLETED':
      return 'success'
    case 'COMPLETED_WITH_FAILURES':
      return 'warning'
    case 'FAILED':
      return 'warning'
    case 'RUNNING':
      return 'info'
    default:
      return 'neutral'
  }
}

export const TIE_POLICY_LABELS: Record<ReportTiePolicy, string> = {
  COMPETITION: 'Competition (1, 2, 2, 4)',
  DENSE: 'Dense (1, 2, 2, 3)',
  ORDINAL: 'Ordinal (1, 2, 3, 4)',
}

export const AGGREGATE_POLICY_LABELS: Record<ReportAggregatePolicy, string> = {
  NONE: 'No aggregate',
  SUM_ALL_SUBJECTS: 'Sum of all subjects',
  BEST_SIX_TOTAL: 'Best six subjects - total',
  BEST_SIX_AVERAGE: 'Best six subjects - average',
}

export const GENERATION_SCOPE_LABELS: Record<ReportGenerationScope, string> = {
  INDIVIDUAL: 'One pupil',
  CLASS: 'Whole class',
  TERM: 'Whole term (all accessible classes)',
}

export const REPORT_CARD_DRAFT_LABEL = 'INTERNAL DRAFT — NOT RELEASED'

export const RELEASE_STATUS_LABELS: Record<ReportReleaseStatus, string> = {
  GENERATED: 'Generated — not submitted',
  PENDING_PLATFORM_REVIEW: 'Pending platform review',
  RETURNED: 'Returned for correction',
  APPROVED: 'Approved — not released',
  RELEASED: 'Released',
  ON_HOLD: 'On hold',
}

export const RELEASE_STATUS_SHORT_LABELS: Record<ReportReleaseStatus, string> = {
  GENERATED: 'Not submitted',
  PENDING_PLATFORM_REVIEW: 'Pending review',
  RETURNED: 'Returned',
  APPROVED: 'Approved',
  RELEASED: 'Released',
  ON_HOLD: 'On hold',
}

export function releaseTone(
  status: ReportReleaseStatus,
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (status) {
    case 'RELEASED':
      return 'success'
    case 'RETURNED':
    case 'ON_HOLD':
      return 'warning'
    case 'PENDING_PLATFORM_REVIEW':
    case 'APPROVED':
      return 'info'
    default:
      return 'neutral'
  }
}

export const FAILURE_STAGE_LABELS: Record<string, string> = {
  VALIDATION: 'Input validation',
  DATA_RETRIEVAL: 'Data retrieval',
  CALCULATION: 'Calculation',
  PDF_GENERATION: 'PDF generation',
  STORAGE: 'Private storage',
  PERSISTENCE: 'Persistence',
  GENERATION: 'Report generation',
}

export const FAILURE_CATEGORY_LABELS: Record<string, string> = {
  MISSING_INPUT: 'Missing input — placeholder rendered',
  INVALID_DATA: 'Invalid data — correction required',
  INFRASTRUCTURE: 'Infrastructure / technical',
}

export function failureStageLabel(stage: string | null | undefined): string {
  if (!stage) return 'Unknown stage'
  return FAILURE_STAGE_LABELS[stage] ?? stage
}

export function failureCategoryLabel(
  category: string | null | undefined,
): string {
  if (!category) return 'Unclassified'
  return FAILURE_CATEGORY_LABELS[category] ?? category
}

export function failureCategoryTone(
  category: string | null | undefined,
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (category) {
    case 'INFRASTRUCTURE':
      return 'warning'
    case 'MISSING_INPUT':
      return 'info'
    case 'INVALID_DATA':
      return 'warning'
    default:
      return 'neutral'
  }
}

export const RECOVERY_STATE_LABELS: Record<ReportRecoveryState, string> = {
  AWAITING_CORRECTION: 'Awaiting correction',
  AWAITING_ACADEMIC_ACCEPTANCE: 'Awaiting academic acceptance',
  READY_FOR_RETRY: 'Ready for automatic retry',
  RETRY_QUEUED: 'Retry queued',
  PROCESSING: 'Processing',
  RETRY_SUCCEEDED: 'Retry successful',
  RETRY_FAILED: 'Retry failed',
  REQUIRES_MANUAL_INTERVENTION: 'Requires manual intervention',
}

export function recoveryStateLabel(state: ReportRecoveryState): string {
  return RECOVERY_STATE_LABELS[state] ?? state
}

export function recoveryStateTone(
  state: ReportRecoveryState,
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (state) {
    case 'RETRY_SUCCEEDED':
      return 'success'
    case 'READY_FOR_RETRY':
    case 'RETRY_QUEUED':
    case 'PROCESSING':
      return 'info'
    case 'AWAITING_CORRECTION':
    case 'AWAITING_ACADEMIC_ACCEPTANCE':
    case 'RETRY_FAILED':
    case 'REQUIRES_MANUAL_INTERVENTION':
      return 'warning'
    default:
      return 'neutral'
  }
}

export const FAILURE_CLASS_LABELS: Record<ReportFailureClass, string> = {
  A: 'Missing input — waits for correction',
  B: 'Transient infrastructure — automatic backoff',
  C: 'Permanent data/configuration — correction required',
  D: 'Permission or academic acceptance — authorised action required',
}

export function failureClassLabel(failureClass: ReportFailureClass): string {
  return FAILURE_CLASS_LABELS[failureClass] ?? failureClass
}

export const RELEASE_STATUS_DESCRIPTIONS: Record<
  ReportReleaseStatus,
  string
> = {
  GENERATED:
    'The batch exists only inside the school. Submit it for platform review when it is eligible.',
  PENDING_PLATFORM_REVIEW:
    'The school has submitted this batch. A platform super administrator must review it.',
  RETURNED:
    'The platform administrator returned this batch for correction. Fix the issue and resubmit.',
  APPROVED:
    'Approved for release but still private. Approval alone does not grant the school access.',
  RELEASED:
    'Released by a platform super administrator. Authorized school users may now open the private PDFs.',
  ON_HOLD:
    'Access is blocked while the platform administrator investigates. The batch must be unheld first.',
}
