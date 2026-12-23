export type ReportAssetKind = 'EMBLEM' | 'CREST' | 'SIGNATURE'
export type ReportTiePolicy = 'COMPETITION' | 'DENSE' | 'ORDINAL'
export type ReportAggregatePolicy =
  | 'NONE'
  | 'SUM_ALL_SUBJECTS'
  | 'BEST_SIX_TOTAL'
  | 'BEST_SIX_AVERAGE'
export type ReportGenerationScope = 'INDIVIDUAL' | 'CLASS' | 'TERM'
export type ReportBatchStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_FAILURES'
  | 'FAILED'
  | 'SUPERSEDED'
export type GenerationOutcome = 'GENERATED' | 'SKIPPED' | 'FAILED'
export type ReportProgressStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'PARTIALLY_FAILED'
  | 'FAILED'
  | 'SUPERSEDED'

export type ReportOverallStatus =
  | 'CURRENT'
  | 'OUTDATED'
  | 'REFRESHING'
  | 'AWAITING_ACCEPTANCE'
  | 'RETRY_SCHEDULED'
  | 'PENDING'
  | 'RUNNING'
  | 'FAILED'
  | 'PARTIALLY_FAILED'
  | 'SUPERSEDED'

export type ReportAcademicReviewStatus =
  | 'AWAITING_ACCEPTANCE'
  | 'ACCEPTED'
  | 'PENDING_REVIEW'

export interface ReportReleaseEligibleClass {
  classId: string
  className: string
}

export interface ReportReleaseProgress {
  status: ReportProgressStatus
  totalEligible: number
  generated: number
  processing: number
  remaining: number
  failed: number
  skipped: number
  /** Completion of processing attempts (generated + skipped + failed). */
  percentage: number
  /** Same processing completion, named explicitly for the dashboard. */
  processingPercentage?: number
  /** Current valid outputs only (generated + reused skipped); never failures. */
  successful?: number
  successPercentage?: number
  awaitingAcceptance?: number
  outdated?: number
  retryScheduled?: number
  failedRefresh?: number
  lastProgressUpdate: string | null
}
export type ReportReleaseStatus =
  | 'GENERATED'
  | 'PENDING_PLATFORM_REVIEW'
  | 'RETURNED'
  | 'APPROVED'
  | 'RELEASED'
  | 'ON_HOLD'

/** Report card presentation template chosen for one preview/download. */
export type ReportTemplate = 'standard' | 'christmas'

export interface ReportSettings {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  emblemAssetId: string | null
  crestAssetId: string | null
  signatureAssetId: string | null
  headteacherLabel: string
  rankingEnabled: boolean
  tiePolicy: ReportTiePolicy
  aggregatePolicy: ReportAggregatePolicy
  attendanceRequired: boolean
  closingDate: string | null
  reopeningDate: string | null
  createdAt: string
  updatedAt: string
}

export interface ReportSettingsInput {
  academicYearId: string
  academicTermId: string
  emblemAssetId?: string | null
  crestAssetId?: string | null
  signatureAssetId?: string | null
  headteacherLabel?: string
  rankingEnabled?: boolean
  tiePolicy?: ReportTiePolicy
  aggregatePolicy?: ReportAggregatePolicy
  attendanceRequired?: boolean
  closingDate?: string | null
  reopeningDate?: string | null
}

export interface ReportAsset {
  id: string
  schoolId: string
  kind: ReportAssetKind
  mimeType: string
  byteSize: number
  checksum: string
  originalName: string
  createdAt: string
}

export interface ReportInput {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string
  daysOpened: number | null
  daysAttended: number | null
  teacherRemarks: string | null
  attitude: string | null
  interest: string | null
  conduct: string | null
  closingDate: string | null
  reopeningDate: string | null
  updatedAt: string
}

export interface ReportInputUpsert {
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string
  daysOpened?: number | null
  daysAttended?: number | null
  teacherRemarks?: string | null
  attitude?: string | null
  interest?: string | null
  conduct?: string | null
  closingDate?: string | null
  reopeningDate?: string | null
}

export interface ReportClass {
  id: string
  name: string
  level: string | null
}

export interface EligibilityFailure {
  code: string
  message: string
}

export interface ReportEligibilityItem {
  pupilId: string
  pupilName: string
  eligible: boolean
  acceptedResultCount: number
  failure: EligibilityFailure | null
}

export interface ReportEligibilityResult {
  className: string
  onRoll: number
  eligibleCount: number
  pupils: ReportEligibilityItem[]
}

export type ReportRequestClassStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'

export interface ReportRequestClassSummary {
  classId: string
  className: string
  pupilCount: number
  eligiblePupilCount: number
  acceptedResultCount: number
  ineligiblePupilCount: number
  generatedCount: number
  failedCount: number
  status: ReportRequestClassStatus
}

export interface ReportFailure {
  id: string
  batchId: string
  classId: string
  pupilId: string | null
  pupilName: string | null
  code: string
  message: string
  createdAt: string
  stage?: string | null
  category?: string | null
  retryable?: boolean
  missingInput?: boolean
  attemptCount?: number
  lastAttemptAt?: string | null
  clearedAt?: string | null
  guidance?: string
}

export interface ReportBatch {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string | null
  scope: ReportGenerationScope
  status: ReportBatchStatus
  requestedPupilCount: number
  generatedCount: number
  skippedCount: number
  failedCount: number
  fatalError: string | null
  startedAt: string | null
  completedAt: string | null
  releaseStatus: ReportReleaseStatus
  previousReleaseStatus: ReportReleaseStatus | null
  submittedAt: string | null
  submittedByMembershipId: string | null
  reviewedAt: string | null
  reviewedByUserId: string | null
  returnedReason: string | null
  holdReason: string | null
  heldAt: string | null
  heldByUserId: string | null
  releasedAt: string | null
  releasedByUserId: string | null
  createdAt: string
}

export interface ReportBatchDetail extends ReportBatch {
  className: string | null
  academicTermName: string
  failures: ReportFailure[]
  versions: Array<{
    id: string
    reportCardId: string
    pupilId: string
    pupilName: string
    classId: string
    version: number
    generatedAt: string
  }>
}

export interface GenerationItemResult {
  pupilId: string
  pupilName: string
  classId: string
  status: GenerationOutcome
  version: number | null
  failureCode: string | null
  failureMessage: string | null
}

export interface GenerateReportsResult {
  batch: ReportBatch
  results: GenerationItemResult[]
}

export interface ReportCard {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string
  className: string
  pupilId: string
  pupilName: string
  admissionNumber: string
  currentVersion: number
  versionCount: number
  createdAt: string
  updatedAt: string
}

export interface ReportVersion {
  id: string
  reportCardId: string
  batchId: string | null
  releaseStatus: ReportReleaseStatus | null
  version: number
  checksum: string
  byteSize: number
  pageCount: number
  generatedAt: string
  generatedByName: string | null
  generationActorType?: string | null
  generationActorName?: string | null
}

export interface ReportCardDetail {
  card: ReportCard
  versions: ReportVersion[]
  input: ReportInput | null
}

export type ReportRefreshStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'SUPERSEDED'

export type ReportRefreshState =
  | 'QUEUED'
  | 'PROCESSING'
  | 'AWAITING_ACCEPTANCE'
  | 'RETRY_SCHEDULED'
  | 'COMPLETED'
  | 'FAILED'
  | 'SUPERSEDED'

export interface ReportRefreshTask {
  id: string
  reportCardId: string
  pupilId: string
  academicYearId: string
  academicTermId: string
  classId: string
  previousVersion: number | null
  newVersion: number | null
  status: ReportRefreshStatus
  state?: ReportRefreshState
  reason: string
  error: string | null
  attempts: number
  permanentFailure?: boolean
  nextAttemptAt?: string | null
  leaseExpiresAt?: string | null
  requestedAt: string
  startedAt: string | null
  completedAt: string | null
  updatedAt: string
}

export interface ReportCollectionItem {
  reportCardId: string
  pupilName: string
  admissionNumber: string
  className: string
  version: number
  pageCount: number
}

export interface ReportCollectionExclusion {
  reportCardId: string
  pupilName: string
  admissionNumber: string
  className: string
  currentVersion: number
  reason: string
}

export interface ReportCollectionPlan {
  academicTermId: string
  classId: string | null
  totalCards: number
  included: ReportCollectionItem[]
  excluded: ReportCollectionExclusion[]
}

export type ReportCollectionJobType = 'BULK_PRINT' | 'BULK_ZIP_DOWNLOAD'

export type ReportCollectionJobStatus =
  | 'PREPARING'
  | 'COLLECTING'
  | 'COMPRESSING'
  | 'READY'
  | 'DOWNLOADING'
  | 'FAILED'
  | 'EXPIRED'

/**
 * Durable admin bulk Print All / Download All job. The manifest is pinned
 * server-side; the browser only sees progress, counts and a short-lived
 * download token when the output is READY.
 */
export interface ReportCollectionJob {
  id: string
  jobType: ReportCollectionJobType
  status: ReportCollectionJobStatus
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
  excluded: ReportCollectionExclusion[]
  totalBytes: number
  completedBytes: number
  error: string | null
  errorCategory?: string | null
  failureCount?: number
  nextAttemptAt?: string | null
  attempts: number
  createdAt: string
  updatedAt: string
  expiresAt: string
  completedAt: string | null
  ready: boolean
  downloadToken: string | null
  downloadExpiresAt: string | null
}

export interface GenerateReportsInput {
  academicYearId: string
  academicTermId: string
  classId?: string | null
  pupilIds?: string[]
  scope: ReportGenerationScope
}

export interface ReportReleaseEligibility {
  eligible: boolean
  issues: EligibilityFailure[]
}

export interface ReportReleaseInvoiceSummary {
  id: string
  invoiceNumber: string
  status: string
  currency: string
  totalMinor: number
  paidMinor: number
  outstandingMinor: number
}

export interface ReportReleaseBatchSummary {
  id: string
  schoolId: string
  schoolName: string
  academicYearId: string
  academicYearName: string
  academicTermId: string
  academicTermName: string
  classId: string | null
  className: string | null
  /** Classes covered by the canonical process (all eligible classes for term scope). */
  eligibleClasses?: ReportReleaseEligibleClass[]
  scope: ReportGenerationScope
  generationStatus: ReportBatchStatus
  /** Coherent dashboard status across generation, refresh and acceptance. */
  overallStatus?: ReportOverallStatus | string
  academicReviewStatus?: ReportAcademicReviewStatus | string
  progress: ReportReleaseProgress
  requestedPupilCount: number
  generatedCount: number
  skippedCount: number
  failedCount: number
  reportCount: number
  fatalError: string | null
  failureCodes: string[]
  retryableFailureCount: number
  releaseStatus: ReportReleaseStatus
  previousReleaseStatus: ReportReleaseStatus | null
  submittedAt: string | null
  submittedByName: string | null
  reviewedAt: string | null
  reviewedByName: string | null
  returnedReason: string | null
  holdReason: string | null
  heldAt: string | null
  heldByName: string | null
  releasedAt: string | null
  releasedByName: string | null
  invoice: ReportReleaseInvoiceSummary | null
  eligibility: ReportReleaseEligibility
  createdAt: string
  completedAt: string | null
  canonicalKey?: string | null
  canonicalBatchId?: string | null
  supersededAt?: string | null
  supersededReason?: string | null
}

export interface ReportReleaseVersionSummary {
  id: string
  reportCardId: string
  pupilId: string
  pupilName: string
  admissionNumber: string
  version: number
  generatedAt: string
  releaseStatus: ReportReleaseStatus
  generatedByName?: string | null
  generationActorType?: string | null
  generationActorName?: string | null
}

export interface ReportReleaseFailureSummary {
  id: string | null
  batchId: string
  classId: string | null
  className: string | null
  pupilId: string | null
  pupilName: string | null
  code: string
  message: string
  stage: string
  category: string
  retryable: boolean
  missingInput: boolean
  attemptCount: number
  lastAttemptAt: string | null
  clearedAt: string | null
  guidance: string
}

export interface ReportReleaseBatchDetail extends ReportReleaseBatchSummary {
  versions: ReportReleaseVersionSummary[]
  failures: ReportReleaseFailureSummary[]
}

export interface ReportRequestDetail extends ReportReleaseBatchDetail {
  classes: ReportRequestClassSummary[]
}

export interface ReportRequestResult {
  batch: ReportBatch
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

export interface ReportReleaseOverview {
  totalGenerated: number
  generated: number
  pendingReview: number
  returned: number
  approvedUnreleased: number
  released: number
  onHold: number
}

export interface PlatformReportSchoolScope {
  id: string
  name: string
  isActive: boolean
  academicYears: Array<{
    id: string
    name: string
    terms: Array<{ id: string; name: string }>
  }>
}

export interface PlatformReportBatchFilter {
  schoolId?: string
  academicYearId?: string
  academicTermId?: string
  status?: ReportReleaseStatus
  submittedFrom?: string
  submittedTo?: string
  /** Load consolidated historical rows instead of active canonical work. */
  history?: boolean
}

export interface CanonicalReconciliationResult {
  reconciliation: {
    dryRun: boolean
    groups: Array<{
      canonicalKey: string
      batchIds: string[]
      canonicalBatchId: string | null
      supersededBatchIds: string[]
    }>
    skippedIndividualBatchIds: string[]
  }
}

// ---------------------------------------------------------------------------
// Grouped failure recovery
// ---------------------------------------------------------------------------

export type ReportFailureClass = 'A' | 'B' | 'C' | 'D'

export type ReportRecoveryState =
  | 'AWAITING_CORRECTION'
  | 'AWAITING_ACADEMIC_ACCEPTANCE'
  | 'READY_FOR_RETRY'
  | 'RETRY_QUEUED'
  | 'PROCESSING'
  | 'RETRY_SUCCEEDED'
  | 'RETRY_FAILED'
  | 'REQUIRES_MANUAL_INTERVENTION'

export interface RecoveryCounts {
  activeFailures: number
  recoverable: number
  awaitingMissingInformation: number
  awaitingAcademicAcceptance: number
  requiresManualIntervention: number
  retryQueued: number
  processing: number
}

export interface RecoveryAssessment {
  id: string | null
  batchId: string
  classId: string | null
  className: string | null
  pupilId: string | null
  pupilName: string | null
  code: string
  message: string
  stage: string
  category: string
  failureClass: ReportFailureClass
  state: ReportRecoveryState
  eligibleForRetry: boolean
  automaticRetryEligible: boolean
  requiresAcademicAcceptance: boolean
  reason: string
  guidance: string
  attemptCount: number
  lastAttemptAt: string | null
  nextAutomaticAttemptAt: string | null
}

export interface RecoveryBatchSummary {
  batchId: string
  schoolId: string
  schoolName: string
  academicYearId: string
  academicYearName: string
  academicTermId: string
  academicTermName: string
  classId: string | null
  className: string | null
  batchStatus: ReportBatchStatus
  releaseStatus: ReportReleaseStatus
  requestedPupilCount: number
  generatedCount: number
  processingCount: number
  failedCount: number
  remainingCount: number
  lastActivityAt: string | null
  counts: RecoveryCounts
  eligiblePupilIds: string[]
  assessments: RecoveryAssessment[]
}

export interface RecoveryGroupSummary {
  key: string
  schoolId: string
  schoolName: string
  academicYearId: string
  academicYearName: string
  academicTermId: string
  academicTermName: string
  batches: RecoveryBatchSummary[]
  counts: RecoveryCounts
  lastActivityAt: string | null
}

export interface RecoveryDashboard {
  groups: RecoveryGroupSummary[]
  totals: RecoveryCounts
  generatedAt: string
}

export interface PlatformReportRecoveryFilter {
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
  outcome: 'CLAIMED' | 'ALREADY_RUNNING' | 'ALREADY_COMPLETED'
  alreadyRunning: boolean
}
