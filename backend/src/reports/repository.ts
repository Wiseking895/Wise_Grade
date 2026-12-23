import { createHash } from 'node:crypto'
import type { SchoolRole } from '../auth/roles.js'

/**
 * Deterministic identity for one canonical report-generation process.
 * Repeated Generate clicks, duplicate tabs and request/refresh paths for the
 * same school, year, term, scope and population converge on this key; the
 * database enforces it with a unique index.
 */
export function canonicalReportBatchKey(input: {
  schoolId: string
  academicYearId: string
  academicTermId: string
  scope: ReportGenerationScope
  classId?: string | null
  pupilIds?: string[] | null
}): string {
  const population =
    input.scope === 'INDIVIDUAL' && input.pupilIds && input.pupilIds.length > 0
      ? createHash('sha256')
          .update([...new Set(input.pupilIds)].sort().join(','))
          .digest('hex')
          .slice(0, 24)
      : input.scope === 'INDIVIDUAL'
        ? 'NONE'
        : 'ALL'
  const raw = [
    input.schoolId,
    input.academicYearId,
    input.academicTermId,
    input.scope,
    input.classId ?? 'TERM',
    population,
  ].join(':')
  return raw.length <= 320
    ? raw
    : `${raw.slice(0, 240)}:${createHash('sha256').update(raw).digest('hex').slice(0, 64)}`
}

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
export type ReportReleaseStatus =
  | 'GENERATED'
  | 'PENDING_PLATFORM_REVIEW'
  | 'RETURNED'
  | 'APPROVED'
  | 'RELEASED'
  | 'ON_HOLD'

export interface ReportActor {
  schoolId: string
  userId: string
  membershipId: string | null
  role: SchoolRole | 'PLATFORM_SUPER_ADMIN'
}

export interface ReportAuditContext {
  /** Real platform user UUID, or null for background/system work. */
  actorUserId: string | null
  actorMembershipId: string | null
  ipAddress?: string | null
  userAgent?: string | null
}

export interface ReportSkippedPupil {
  pupilId: string
  fingerprint: string | null
  version: number | null
  recordedAt: Date
}

export interface ReportRunnableBatch {
  id: string
  schoolId: string
}

export interface ReportBatchClaimResult {
  outcome: 'CLAIMED' | 'ALREADY_RUNNING' | 'ALREADY_COMPLETED'
  batch: ReportBatchRecord
}

export interface ReportBatchProgressUpdate {
  generatedCount: number
  skippedCount: number
  failedCount: number
  processingCount: number
  totalEligible?: number
}

export interface ReportSettingsRecord {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  emblemObjectKey: string | null
  crestObjectKey: string | null
  signatureObjectKey: string | null
  headteacherLabel: string
  rankingEnabled: boolean
  tiePolicy: ReportTiePolicy
  aggregatePolicy: ReportAggregatePolicy
  attendanceRequired: boolean
  closingDate: string | null
  reopeningDate: string | null
  createdAt: Date
  updatedAt: Date
}

export interface ReportSettingsInput {
  academicYearId: string
  academicTermId: string
  emblemObjectKey?: string | null
  crestObjectKey?: string | null
  signatureObjectKey?: string | null
  /**
   * Preferred public identifiers. The service resolves these to private object
   * keys so clients never need to know or send a storage key.
   */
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

/**
 * Client-facing report settings. Attached branding is identified by its asset
 * id; private object keys stay inside the backend.
 */
export interface PublicReportSettings {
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
  createdAt: Date
  updatedAt: Date
}

export interface ReportAssetRecord {
  id: string
  schoolId: string
  kind: ReportAssetKind
  storageKey: string
  mimeType: string
  byteSize: number
  checksum: string
  originalName: string
  createdAt: Date
}

export interface ReportAssetCreateInput {
  kind: ReportAssetKind
  storageKey: string
  mimeType: string
  byteSize: number
  checksum: string
  originalName: string
}

/**
 * Client-facing view of a report asset. The internal `storageKey` must never
 * leave the backend, matching the sanitisation already applied to report
 * versions.
 */
export type PublicReportAsset = Omit<ReportAssetRecord, 'storageKey'>

export function toPublicReportAsset(
  asset: ReportAssetRecord,
): PublicReportAsset {
  return {
    id: asset.id,
    schoolId: asset.schoolId,
    kind: asset.kind,
    mimeType: asset.mimeType,
    byteSize: asset.byteSize,
    checksum: asset.checksum,
    originalName: asset.originalName,
    createdAt: asset.createdAt,
  }
}

export interface ReportInputRecord {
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
  updatedAt: Date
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

export interface ReportSchoolRecord {
  id: string
  name: string
  slug: string
  email: string | null
  phone: string | null
  address: string | null
  landmark: string | null
  timezone: string
  logoObjectKey: string | null
  signatureObjectKey: string | null
  signatureName: string | null
  signatureDesignation: string | null
  /**
   * School Admin session dates (YYYY-MM-DD). When both are valid and ordered
   * they are authoritative for the report calendar; legacy rows that have not
   * configured a session keep `undefined`/null and fall back to term dates.
   */
  closingDate?: string | null
  reopeningDate?: string | null
}

export interface ReportYearRecord {
  id: string
  name: string
  startsOn: string
  endsOn: string
}

export interface ReportTermRecord {
  id: string
  academicYearId: string
  name: string
  sequence: number
  startsOn: string
  endsOn: string
}

export interface ReportClassRecord {
  id: string
  name: string
  level: string | null
}

export interface ReportPupilRecord {
  id: string
  firstName: string
  lastName: string
  otherNames: string | null
  admissionNumber: string
  gender: string | null
  photoReference: string | null
  /**
   * Time the current profile photograph was stored. Used only to build the
   * existing cache-busted private photo URL; the storage key is never exposed.
   */
  photoUpdatedAt?: Date | null
  status: string
  /**
   * When the pupil joined this class for the academic year. Used to reconstruct
   * the pupil snapshot of a historical request: a pupil enrolled after the
   * request was created was never part of that request and must not be added
   * to it retrospectively.
   */
  enrolledAt?: Date | null
}

export interface ReportSubjectRecord {
  id: string
  name: string
  code: string | null
  sortOrder: number
}

export interface ReportSubmissionRecord {
  subjectId: string
  status: string
  policySnapshot: unknown
  gradingSnapshot: unknown
  reviewedAt: Date | null
}

export interface ReportScoreRecord {
  pupilId: string
  subjectId: string
  sbaContribution: string | null
  examContribution: string | null
  finalScore: string | null
  gradeLabel: string | null
  gradeRemark: string | null
  policySnapshot: unknown
  gradingSnapshot: unknown
  /**
   * Time the latest saved score was persisted. Used only for the ranking
   * "last updated" timestamp so a draft save is visible before submission.
   * Optional because historical fixtures and snapshots may omit it.
   */
  updatedAt?: Date | null
}

/**
 * Everything needed to build reports and calculate rankings for one class and
 * term in a single read. The service applies eligibility and snapshot rules to
 * this data; it never recalculates scores from current policies.
 */
export interface ReportGenerationData {
  school: ReportSchoolRecord
  academicYear: ReportYearRecord
  academicTerm: ReportTermRecord
  /**
   * The immediately following term in the school calendar. Its configured
   * start date supplies the report reopening date; it is never invented from
   * an offset or assumed to be a fourth term.
   */
  nextTerm?: ReportTermRecord | null
  class: ReportClassRecord
  settings: ReportSettingsRecord | null
  subjects: ReportSubjectRecord[]
  pupils: ReportPupilRecord[]
  inputs: ReportInputRecord[]
  submissions: ReportSubmissionRecord[]
  scores: ReportScoreRecord[]
  onRoll: number
}

export interface ReportGenerationRequest {
  academicYearId: string
  academicTermId: string
  classId: string
  pupilIds?: string[]
}

export interface ReportBatchCreateInput {
  academicYearId: string
  academicTermId: string
  classId: string | null
  scope: ReportGenerationScope
  requestedPupilCount: number
  /** Canonical process identity; unique per school/year/term/scope/population. */
  canonicalKey?: string | null
  sourceFingerprint?: string | null
  /** Request batches start PENDING; direct generation starts PENDING too. */
  status?: ReportBatchStatus
  /** A school request is created directly in the platform review queue. */
  releaseStatus?: ReportReleaseStatus
  submittedAt?: Date | null
  submittedByMembershipId?: string | null
  /** Overrides the default REPORT_BATCH_REQUESTED audit action. */
  auditAction?: string
}

export interface ReportBatchRecord {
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
  startedAt: Date | null
  completedAt: Date | null
  releaseStatus: ReportReleaseStatus
  previousReleaseStatus: ReportReleaseStatus | null
  submittedAt: Date | null
  submittedByMembershipId: string | null
  reviewedAt: Date | null
  reviewedByUserId: string | null
  returnedReason: string | null
  holdReason: string | null
  heldAt: Date | null
  heldByUserId: string | null
  releasedAt: Date | null
  releasedByUserId: string | null
  createdAt: Date
  updatedAt: Date
  canonicalKey?: string | null
  canonicalBatchId?: string | null
  supersededAt?: Date | null
  supersededReason?: string | null
  sourceFingerprint?: string | null
}

export interface ReportCanonicalBatchResult {
  batch: ReportBatchRecord
  created: boolean
  supersededBatchIds: string[]
}

export interface ReportFailureRecord {
  id: string
  batchId: string
  classId: string
  pupilId: string | null
  pupilName: string | null
  code: string
  message: string
  stage: string | null
  category: string | null
  retryable: boolean
  missingInput: boolean
  attemptCount: number
  lastAttemptAt: Date | null
  clearedAt: Date | null
  createdAt: Date
  /** Human-readable correction/retry guidance derived from the code. */
  guidance?: string
}

export interface ReportCardRecord {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string
  className: string
  /** Display names captured for canonical ZIP folder structure. */
  schoolName?: string | null
  academicYearName?: string | null
  academicTermName?: string | null
  pupilId: string
  pupilName: string
  admissionNumber: string
  currentVersion: number
  versionCount: number
  createdAt: Date
  updatedAt: Date
}

export interface ReportVersionRecord {
  id: string
  reportCardId: string
  batchId: string | null
  releaseStatus: ReportReleaseStatus | null
  version: number
  checksum: string
  byteSize: number
  pageCount: number
  generatedAt: Date
  generatedByName: string | null
  generationActorType?: string | null
  generationActorName?: string | null
  snapshot: unknown
  /** Private source object key; never exposed in public version summaries. */
  storageKey?: string | null
  /** Private released-copy artifact cached without changing the snapshot. */
  releasedStorageKey?: string | null
  releasedChecksum?: string | null
  releasedByteSize?: number | null
}

/**
 * Public version metadata. The snapshot and storage object key stay inside the
 * backend: they contain private storage paths and the full pupil report data.
 */
export type ReportVersionSummary = Omit<ReportVersionRecord, 'snapshot'>

export interface SaveGeneratedReportInput {
  versionId: string
  batchId: string
  reportCardId?: string | null
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string
  snapshot: unknown
  storageKey: string
  checksum: string
  byteSize: number
  pageCount: number
  /**
   * Stale-report refreshes create a new immutable version inside the same
   * released batch, so the normal one-version-per-batch idempotency check must
   * be bypassed explicitly for this authorised path.
   */
  allowNewVersion?: boolean
  /** Marks the version's own artifact as rendered without the draft band. */
  releasedArtifact?: {
    storageKey: string
    checksum: string
    byteSize: number
  }
}

export interface StoredObject {
  data: Buffer
  mimeType: string
  fileName: string
  checksum: string
}

export interface ReportFailureRecordInput {
  batchId: string
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string | null
  pupilName?: string | null
  code: string
  message: string
  /** Actual pipeline phase; defaults from code classification when omitted. */
  stage?: string | null
}

/**
 * Bounded, index-friendly lookup of active (uncleared) generation failures
 * joined with their batch/context names for grouped recovery dashboards and
 * scheduled reconciliation. Never unbounded: callers pass a limit and the
 * repository caps it.
 */
export interface ReportRecoveryCandidateFilter {
  schoolId?: string
  batchId?: string
  academicYearId?: string
  academicTermId?: string
  classId?: string
  pupilId?: string
  releaseStatuses?: ReportReleaseStatus[]
  batchStatuses?: ReportBatchStatus[]
  limit?: number
}

export interface ReportRecoveryCandidate {
  failure: ReportFailureRecord
  batch: ReportBatchRecord
  schoolName: string
  academicYearName: string
  academicTermName: string
  className: string | null
  pupilName: string | null
  processingCount: number
  totalEligible: number | null
  lastProgressUpdate: Date | null
  lastActivityAt: Date | null
}

export interface ReportBatchDetail extends ReportBatchRecord {
  className: string | null
  academicTermName: string
  failures: ReportFailureRecord[]
  versions: Array<{
    id: string
    reportCardId: string
    pupilId: string
    pupilName: string
    classId: string
    version: number
    generatedAt: Date
    /** Deterministic source snapshot fingerprint stored with this version. */
    fingerprint?: string | null
    /** Accepted subject results captured in this version's immutable snapshot. */
    acceptedResultCount: number
  }>
}

/**
 * Persistence boundary for Phase 5. All methods are tenant-scoped by the
 * actor's schoolId; no method accepts a school id that can override it.
 */
/**
 * One card plus every version it owns. Returned by the batched collection
 * lookup so bulk print/archive planning does not issue a query per pupil.
 */
export interface ReportCollectionSource {
  card: ReportCardRecord
  versions: ReportVersionRecord[]
}

export interface ReportRepository {
  getSettings(
    actor: ReportActor,
    academicTermId: string,
  ): Promise<ReportSettingsRecord | null>

  updateSettings(
    actor: ReportActor,
    input: ReportSettingsInput,
    audit: ReportAuditContext,
  ): Promise<ReportSettingsRecord>

  uploadAsset(
    actor: ReportActor,
    input: ReportAssetCreateInput,
    audit: ReportAuditContext,
  ): Promise<ReportAssetRecord>

  getAsset(
    actor: ReportActor,
    assetId: string,
  ): Promise<ReportAssetRecord | null>

  listAssets(actor: ReportActor): Promise<ReportAssetRecord[]>

  upsertInput(
    actor: ReportActor,
    input: ReportInputUpsert,
    audit: ReportAuditContext,
  ): Promise<ReportInputRecord>

  listInputs(
    actor: ReportActor,
    filter: { academicTermId: string; classId: string },
  ): Promise<ReportInputRecord[]>

  listAccessibleClassIds(actor: ReportActor): Promise<string[] | null>

  hasClassTeacherAssignment(
    actor: ReportActor,
    classId: string,
  ): Promise<boolean>

  hasSubjectTeacherAssignment(
    actor: ReportActor,
    classId: string,
  ): Promise<boolean>

  loadGenerationData(
    actor: ReportActor,
    request: ReportGenerationRequest,
  ): Promise<ReportGenerationData>

  listClassesForTerm(
    actor: ReportActor,
    academicYearId: string,
    academicTermId: string,
  ): Promise<ReportClassRecord[]>

  getLatestVersionForPupil(
    actor: ReportActor,
    input: { academicTermId: string; pupilId: string },
  ): Promise<{
    reportCardId: string
    version: number
    snapshot: unknown
    storageKey: string
    checksum: string
    batchId: string | null
    /**
     * Release state of the batch that produced the version. A final report is
     * only reusable by another request when it has already been released,
     * because only then is the school able to read it.
     */
    releaseStatus: ReportReleaseStatus | null
  } | null>

  createBatch(
    actor: ReportActor,
    input: ReportBatchCreateInput,
    audit: ReportAuditContext,
  ): Promise<ReportBatchRecord>

  /**
   * Creates a school term request while holding a per-school/term lock and
   * rejecting a second request while one is still pending or running. Terminal
   * batches do not block a new request: the service separately refuses one
   * when every pupil already has a released final report, and generation
   * reuses released final reports instead of duplicating them.
   */
  createRequestBatch(
    actor: ReportActor,
    input: ReportBatchCreateInput,
    audit: ReportAuditContext,
  ): Promise<ReportBatchRecord>

  /**
   * Finds or creates the single canonical batch for a canonical key and
   * consolidates legacy duplicate rows into it (marking them SUPERSEDED with a
   * canonicalBatchId; never deleting history or versions).
   */
  ensureCanonicalBatch?(
    actor: ReportActor,
    input: ReportBatchCreateInput & {
      canonicalKey: string
      /** Prefer adopting this existing released/legacy row as canonical. */
      preferredBatchId?: string
    },
    audit: ReportAuditContext,
  ): Promise<ReportCanonicalBatchResult>

  /** Reopens/reset a canonical batch for a fresh bounded run. */
  prepareCanonicalBatchRun?(
    actor: ReportActor,
    batchId: string,
    input: { requestedPupilCount: number },
  ): Promise<ReportBatchRecord>

  /**
   * Batched latest-version lookup for a term, used by the canonical worker plan
   * to decide per pupil whether the latest stored version already matches live
   * data instead of issuing one query per pupil.
   */
  listLatestVersionsForTerm?(
    actor: ReportActor,
    academicTermId: string,
    pupilIds?: string[],
  ): Promise<
    Array<{
      reportCardId: string
      pupilId: string
      version: number
      fingerprint: string | null
      batchId: string | null
      releaseStatus: ReportReleaseStatus | null
      storageKey?: string | null
      checksum?: string | null
    }>
  >

  /** Active canonical refresh work linked to a batch (dashboard/status). */
  countActiveRefreshTasks?(batchId: string): Promise<{
    pending: number
    processing: number
    awaitingAcceptance: number
    retryScheduled?: number
    failed?: number
  }>

  /**
   * Distinct released-report scopes for periodic server-side stale detection.
   * Bounded and query-efficient; never enumerates all cards or pupils.
   */
  listRefreshSweepScopes?(limit: number): Promise<
    Array<{
      schoolId: string
      academicYearId: string
      academicTermId: string
      classId: string
    }>
  >

  /**
   * Lists historical batches for explicit canonical reconciliation. Read-only:
   * the reconciliation service inspects them and only marks duplicates
   * SUPERSEDED through ensureCanonicalBatch; nothing is deleted.
   */
  listCanonicalCandidates?(filter: {
    schoolId?: string
    academicYearId?: string
    academicTermId?: string
  }): Promise<ReportBatchRecord[]>

  /**
   * Atomically claims the batch for generation. For a first run the caller can
   * replace `requestedPupilCount` with the exact pupil snapshot being
   * generated, so the stored counters always reconcile.
   */
  markBatchRunning(
    actor: ReportActor,
    batchId: string,
    requestedPupilCount?: number,
  ): Promise<void>

  recordBatchEvent(
    actor: ReportActor,
    batchId: string,
    action: string,
    metadata?: Record<string, unknown>,
    auditContext?: ReportAuditContext,
  ): Promise<void>

  /**
   * Atomically claims a batch for background generation. A second Generate
   * while the batch is RUNNING returns `ALREADY_RUNNING` rather than starting a
   * duplicate run. In Generate mode all failure rows are cleared so eligibility
   * is re-evaluated; in Retry mode only retryable GENERATION_FAILED rows are
   * cleared while eligibility failures remain authoritative.
   */
  claimBatchGeneration(
    actor: ReportActor,
    batchId: string,
    input: {
      mode: 'generate' | 'retry'
      audit: ReportAuditContext
      requestedPupilCount?: number
      /** When present, retry only the active failures for these pupils. */
      pupilIds?: string[]
    },
  ): Promise<ReportBatchClaimResult>

  /** Persists incremental counters and a progress audit event. */
  updateBatchProgress(
    actor: ReportActor,
    batchId: string,
    progress: ReportBatchProgressUpdate,
    auditContext?: ReportAuditContext,
  ): Promise<ReportBatchRecord>

  /** Skip events persisted as audits so interrupted runs can resume safely. */
  listSkippedPupils(
    actor: ReportActor,
    batchId: string,
  ): Promise<ReportSkippedPupil[]>

  /** RUNNING batches eligible for the background worker. */
  listRunnableBatches(limit: number): Promise<ReportRunnableBatch[]>

  /** Internal lookup used by the worker before a tenant actor is constructed. */
  getBatchForWorker(batchId: string): Promise<ReportBatchDetail | null>

  /** Real platform user who queued/retried the batch, when one exists. */
  getGenerationActor(batchId: string): Promise<string | null>

  /** Removes resolved per-pupil failure rows after a successful retry. */
  deleteFailures(
    actor: ReportActor,
    batchId: string,
    pupilIds: string[],
  ): Promise<void>

  recordReportAccess(
    actor: ReportActor,
    reportCardId: string,
    action: string,
    audit: ReportAuditContext,
  ): Promise<void>

  completeBatch(
    actor: ReportActor,
    batchId: string,
    result: {
      status: 'COMPLETED' | 'COMPLETED_WITH_FAILURES' | 'FAILED'
      generatedCount: number
      skippedCount: number
      failedCount: number
      fatalError?: string | null
    },
  ): Promise<ReportBatchRecord>

  recordFailure(
    actor: ReportActor,
    input: ReportFailureRecordInput,
  ): Promise<ReportFailureRecord>

  saveGeneratedReport(
    actor: ReportActor,
    input: SaveGeneratedReportInput,
    audit: ReportAuditContext,
  ): Promise<ReportVersionRecord>

  /**
   * Records a cached released rendering for an existing immutable version.
   * Never changes its snapshot, checksum or version number.
   */
  setReleasedArtifact?(
    actor: ReportActor,
    versionId: string,
    artifact: {
      storageKey: string
      checksum: string
      byteSize: number
    },
  ): Promise<void>

  listCards(
    actor: ReportActor,
    filter: {
      academicTermId?: string
      classId?: string
      releasedOnly?: boolean
      accessibleClassIds: string[] | null
    },
  ): Promise<ReportCardRecord[]>

  /**
   * Loads every card in the term/class scope together with all of its versions
   * in one bounded round trip. Bulk print/archive planning must not issue one
   * query per pupil. When `includeSnapshot` is false the (potentially large)
   * snapshot JSON is not selected, which keeps the metadata-only plan cheap.
   */
  listCollectionSources(
    actor: ReportActor,
    filter: { academicTermId: string; classId?: string },
    options?: { includeSnapshot?: boolean },
  ): Promise<ReportCollectionSource[]>

  getCard(
    actor: ReportActor,
    reportCardId: string,
  ): Promise<{
    card: ReportCardRecord
    versions: ReportVersionRecord[]
    input: ReportInputRecord | null
  } | null>

  getVersion(
    actor: ReportActor,
    reportCardId: string,
    version: number,
  ): Promise<{
    card: ReportCardRecord
    version: ReportVersionRecord
    storageKey: string
  } | null>

  /**
   * Batched immutable-version lookup for archive/print worker waves. Each ref
   * is scoped to the actor's school; missing or cross-school refs are omitted.
   */
  getVersionsForCards(
    actor: ReportActor,
    refs: Array<{ reportCardId: string; version: number }>,
  ): Promise<
    Array<{
      card: ReportCardRecord
      version: ReportVersionRecord
      storageKey: string
    }>
  >

  listBatches(
    actor: ReportActor,
    filter: { academicTermId?: string; classIds: string[] | null },
  ): Promise<ReportBatchRecord[]>

  getBatch(
    actor: ReportActor,
    batchId: string,
  ): Promise<ReportBatchDetail | null>

  /**
   * Lists active failures across batches within the optional tenant/scope
   * filter, bounded by `limit` (capped by the repository). Ordered by most
   * recent attempt so recovery workers and dashboards work on fresh failures.
   */
  listActiveFailureCandidates(
    filter: ReportRecoveryCandidateFilter,
  ): Promise<ReportRecoveryCandidate[]>
}
