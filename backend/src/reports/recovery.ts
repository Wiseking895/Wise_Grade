/**
 * Grouped failure recovery for distributed Wise Grade report generation.
 *
 * Recovery is classified into four deterministic failure classes from the
 * persisted diagnostic code:
 *   A - missing/optional input that can be corrected (legacy tolerant codes)
 *   B - transient infrastructure failure (`GENERATION_FAILED`)
 *   C - permanent invalid data/config requiring correction first
 *   D - academic/permission approval required before retry
 *
 * Eligibility is always re-evaluated against the live persisted
 * `ReportGenerationData`, never from the stored diagnostic alone. The snapshot
 * builder intentionally tolerates missing/non-accepted submissions and missing
 * attendance (rendering placeholders), so this module additionally verifies
 * those inputs and acceptance state before any recovery action is queued.
 */

import {
  INVALID_DATA_CODES,
  TOLERANT_MISSING_INPUT_CODES,
  failureDiagnosticFor,
  type ReportFailureCategory,
} from './failure-diagnostics.js'
import {
  buildReportSet,
  effectiveSettings,
  type BuiltReportSet,
  type PupilReportBuild,
} from './snapshot.js'
import type {
  ReportBatchStatus,
  ReportFailureRecord,
  ReportGenerationData,
  ReportReleaseStatus,
} from './repository.js'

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

const INFRASTRUCTURE_CODES = new Set(['GENERATION_FAILED'])

const ACADEMIC_APPROVAL_CODES = new Set(['RESULT_NOT_ACCEPTED'])

/**
 * Permission/approval codes are class D even though they are not tolerant
 * missing-input codes. They wait for an authorised action and then re-evaluate.
 */
const PERMISSION_APPROVAL_CODES = new Set([
  'ACADEMIC_APPROVAL_REQUIRED',
  'PERMISSION_DENIED',
  'UNAUTHORIZED',
  'FORBIDDEN',
])

/** Maximum infrastructure attempts before manual intervention is required. */
export const RECOVERY_MAX_INFRASTRUCTURE_ATTEMPTS = 5

/** Base and ceiling for exponential backoff between automatic retries. */
export const RECOVERY_BACKOFF_BASE_MS = 5 * 60 * 1000
export const RECOVERY_BACKOFF_MAX_MS = 6 * 60 * 60 * 1000

export function failureClassFor(code: string): ReportFailureClass {
  if (INFRASTRUCTURE_CODES.has(code)) return 'B'
  if (
    ACADEMIC_APPROVAL_CODES.has(code) ||
    PERMISSION_APPROVAL_CODES.has(code)
  ) {
    return 'D'
  }
  if (TOLERANT_MISSING_INPUT_CODES.has(code)) return 'A'
  // Includes INVALID_DATA_CODES and unknown codes, which are non-retryable
  // until the source data/config is corrected.
  return 'C'
}

export function isAcademicApprovalFailureCode(code: string): boolean {
  return failureClassFor(code) === 'D'
}

export function isInvalidDataFailureCode(code: string): boolean {
  return INVALID_DATA_CODES.has(code)
}

/**
 * Bounded exponential backoff keyed by the persisted attempt count. A first
 * failure waits the base delay; each subsequent failure doubles the delay up to
 * the ceiling.
 */
export function automaticBackoffMs(attemptCount: number): number {
  const exponent = Math.min(10, Math.max(0, attemptCount - 1))
  return Math.min(
    RECOVERY_BACKOFF_MAX_MS,
    RECOVERY_BACKOFF_BASE_MS * 2 ** exponent,
  )
}

function validIsoDate(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(time)
}

function calendarDatesResolved(data: ReportGenerationData): boolean {
  const closingRaw = data.academicTerm.endsOn?.trim() ?? ''
  if (!validIsoDate(closingRaw)) return false
  if (!data.nextTerm) return false
  const reopeningRaw = data.nextTerm.startsOn?.trim() ?? ''
  return validIsoDate(reopeningRaw) && reopeningRaw > closingRaw
}

function scoreFor(
  data: ReportGenerationData,
  pupilId: string,
  subjectId: string,
): ReportGenerationData['scores'][number] | undefined {
  return data.scores.find(
    (score) => score.pupilId === pupilId && score.subjectId === subjectId,
  )
}

function submissionFor(data: ReportGenerationData, subjectId: string) {
  return data.submissions.find(
    (submission) => submission.subjectId === subjectId,
  )
}

/**
 * Every active class subject must be accepted and have a saved final score for
 * the pupil. Draft/submitted/returned results never qualify for automatic
 * recovery; they wait for the school administrator's academic acceptance.
 */
function academicResultsState(
  data: ReportGenerationData,
  pupilId: string,
): { complete: boolean; requiresAcceptance: boolean; reason: string } {
  if (data.subjects.length === 0) {
    return {
      complete: false,
      requiresAcceptance: false,
      reason: 'No active class subjects are configured.',
    }
  }

  for (const subject of data.subjects) {
    const submission = submissionFor(data, subject.id)

    if (!submission || submission.status !== 'ACCEPTED') {
      return {
        complete: false,
        requiresAcceptance: true,
        reason: `${subject.name} has not been accepted by the school administrator.`,
      }
    }

    const score = scoreFor(data, pupilId, subject.id)

    if (!score || score.finalScore === null) {
      return {
        complete: false,
        requiresAcceptance: false,
        reason: `${subject.name} has no saved score for this pupil.`,
      }
    }
  }

  return {
    complete: true,
    requiresAcceptance: false,
    reason: 'All active subject results are accepted and scored.',
  }
}

/**
 * Attendance is required by default. The snapshot builder renders missing
 * attendance as N/A, so recovery verifies it separately before declaring a
 * stored cause resolved.
 */
function attendanceState(
  data: ReportGenerationData,
  pupilId: string,
): { complete: boolean; reason: string } {
  const required = effectiveSettings(data).attendanceRequired !== false
  const input = data.inputs.find((item) => item.pupilId === pupilId)
  const hasDays =
    Boolean(input) &&
    input!.daysOpened !== null &&
    input!.daysAttended !== null

  if (hasDays) {
    return {
      complete: true,
      reason: 'Attendance days opened and attended are recorded.',
    }
  }

  if (!required) {
    return {
      complete: true,
      reason: 'Attendance is not required for this term.',
    }
  }

  return {
    complete: false,
    reason: 'Attendance days opened and attended are still missing.',
  }
}

export interface LiveCauseEvaluation {
  resolved: boolean
  requiresAcademicAcceptance: boolean
  reason: string
}

/**
 * Evaluates whether the persisted cause of a failure has actually been
 * corrected. Returns `resolved: false` whenever the live data cannot be trusted
 * so a retry is never queued blindly.
 */
export function evaluateLiveCause(
  failure: Pick<ReportFailureRecord, 'code' | 'pupilId'>,
  data: ReportGenerationData,
): LiveCauseEvaluation {
  const code = failure.code
  const pupilId = failure.pupilId

  if (PERMISSION_APPROVAL_CODES.has(code)) {
    return {
      resolved: false,
      requiresAcademicAcceptance: false,
      reason:
        'Authorization or permission was denied for this report. An authorised platform or school administrator must resolve access before retrying.',
    }
  }

  if (!pupilId) {
    return {
      resolved: false,
      requiresAcademicAcceptance: false,
      reason: 'A batch-level failure requires manual intervention.',
    }
  }

  let built: BuiltReportSet

  try {
    built = buildReportSet(data)
  } catch {
    return {
      resolved: false,
      requiresAcademicAcceptance: false,
      reason: 'Stored report data could not be evaluated.',
    }
  }

  const build: PupilReportBuild | undefined = built.builds.find(
    (item) => item.pupil.id === pupilId,
  )

  if (!build) {
    return {
      resolved: false,
      requiresAcademicAcceptance: false,
      reason: 'The pupil is no longer on roll in the class.',
    }
  }

  if (!build.eligible) {
    const remaining = build.failure
    return {
      resolved: false,
      requiresAcademicAcceptance: false,
      reason: remaining
        ? `${remaining.message} (${remaining.code})`
        : 'The class still reports an eligibility failure.',
    }
  }

  // From here the snapshot builder considers the pupil eligible. The builder
  // tolerates missing inputs and non-accepted submissions as placeholders, so
  // academic acceptance/scoring and attendance must be verified across every
  // pupil-level failure, regardless of the stored diagnostic code.
  const results = academicResultsState(data, pupilId)

  if (!results.complete) {
    return {
      resolved: false,
      requiresAcademicAcceptance: results.requiresAcceptance,
      reason: results.reason,
    }
  }

  const attendance = attendanceState(data, pupilId)

  if (!attendance.complete) {
    return {
      resolved: false,
      requiresAcademicAcceptance: false,
      reason: attendance.reason,
    }
  }

  // From here the live inputs are accepted, scored and have required
  // attendance. Only causes needing a more specific condition remain.
  switch (code) {
    case 'REPORT_CLOSING_DATE_INVALID': {
      const resolved = validIsoDate(data.academicTerm.endsOn)
      return {
        resolved,
        requiresAcademicAcceptance: false,
        reason: resolved
          ? 'The term closing date is now valid.'
          : 'The term closing date is still missing or invalid.',
      }
    }

    case 'REPORT_REOPENING_DATE_MISSING':
    case 'REPORT_REOPENING_DATE_INVALID': {
      const resolved = calendarDatesResolved(data)
      return {
        resolved,
        requiresAcademicAcceptance: false,
        reason: resolved
          ? 'The next term reopening date is now configured and valid.'
          : 'The next term reopening date is still missing or invalid.',
      }
    }

    default: {
      return {
        resolved: true,
        requiresAcademicAcceptance: false,
        reason:
          failureClassFor(code) === 'B'
            ? 'The stored inputs remain valid and the infrastructure failure can be retried.'
            : 'The stored inputs now satisfy report eligibility.',
      }
    }
  }
}

export interface RecoveryFailureInput {
  id: string | null
  batchId: string
  classId: string | null
  className: string | null
  pupilId: string | null
  pupilName: string | null
  code: string
  message: string
  stage: string | null
  attemptCount: number
  lastAttemptAt: Date | null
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
  category: ReportFailureCategory
  failureClass: ReportFailureClass
  state: ReportRecoveryState
  eligibleForRetry: boolean
  automaticRetryEligible: boolean
  requiresAcademicAcceptance: boolean
  reason: string
  guidance: string
  attemptCount: number
  lastAttemptAt: Date | null
  nextAutomaticAttemptAt: Date | null
}

export interface RecoveryCounts {
  activeFailures: number
  recoverable: number
  awaitingMissingInformation: number
  awaitingAcademicAcceptance: number
  requiresManualIntervention: number
  retryQueued: number
  processing: number
}

export function emptyRecoveryCounts(): RecoveryCounts {
  return {
    activeFailures: 0,
    recoverable: 0,
    awaitingMissingInformation: 0,
    awaitingAcademicAcceptance: 0,
    requiresManualIntervention: 0,
    retryQueued: 0,
    processing: 0,
  }
}

export function addRecoveryCounts(
  target: RecoveryCounts,
  source: RecoveryCounts,
): RecoveryCounts {
  target.activeFailures += source.activeFailures
  target.recoverable += source.recoverable
  target.awaitingMissingInformation += source.awaitingMissingInformation
  target.awaitingAcademicAcceptance += source.awaitingAcademicAcceptance
  target.requiresManualIntervention += source.requiresManualIntervention
  target.retryQueued += source.retryQueued
  target.processing += source.processing
  return target
}

export function countsForAssessments(
  assessments: RecoveryAssessment[],
): RecoveryCounts {
  const counts = emptyRecoveryCounts()
  counts.activeFailures = assessments.length

  for (const assessment of assessments) {
    if (assessment.state === 'READY_FOR_RETRY') {
      counts.recoverable += 1
    } else if (assessment.state === 'RETRY_QUEUED') {
      counts.retryQueued += 1
    } else if (assessment.state === 'PROCESSING') {
      counts.processing += 1
    } else if (assessment.state === 'AWAITING_CORRECTION') {
      counts.awaitingMissingInformation += 1
    } else if (assessment.state === 'AWAITING_ACADEMIC_ACCEPTANCE') {
      counts.awaitingAcademicAcceptance += 1
    } else if (
      assessment.state === 'REQUIRES_MANUAL_INTERVENTION' ||
      assessment.state === 'RETRY_FAILED'
    ) {
      counts.requiresManualIntervention += 1
    }
  }

  return counts
}

/**
 * While a batch is RUNNING, every still-active failure belongs to the
 * in-flight run: it is processing right now rather than ready to be queued by
 * another click. Overlaying the eligibility keeps counters and bulk actions
 * consistent with the batch's live status.
 */
export function applyBatchRunningOverlay(
  assessments: RecoveryAssessment[],
): RecoveryAssessment[] {
  return assessments.map((assessment) => {
    if (assessment.state !== 'READY_FOR_RETRY') {
      return assessment
    }

    return {
      ...assessment,
      state: 'PROCESSING',
      eligibleForRetry: false,
      automaticRetryEligible: false,
      nextAutomaticAttemptAt: null,
      reason: 'This batch is currently running; recovery is already in progress.',
    }
  })
}

export function assessFailure(
  failure: RecoveryFailureInput,
  live: LiveCauseEvaluation,
  now: Date = new Date(),
): RecoveryAssessment {
  const failureClass = failureClassFor(failure.code)
  const diagnostic = failureDiagnosticFor(
    failure.code,
    (failure.stage as Parameters<typeof failureDiagnosticFor>[1]) ?? undefined,
  )
  const attemptCount = Math.max(1, failure.attemptCount)

  let state: ReportRecoveryState
  let eligibleForRetry = false
  let automaticRetryEligible = false
  let nextAutomaticAttemptAt: Date | null = null
  let reason = live.reason

  if (!failure.pupilId) {
    state = 'REQUIRES_MANUAL_INTERVENTION'
    reason = 'A batch-level failure has no pupil to requeue; manual intervention is required.'
  } else if (failureClass === 'B') {
    if (attemptCount >= RECOVERY_MAX_INFRASTRUCTURE_ATTEMPTS) {
      state = 'REQUIRES_MANUAL_INTERVENTION'
      reason = `Infrastructure retry limit (${RECOVERY_MAX_INFRASTRUCTURE_ATTEMPTS}) reached; manual intervention is required.`
    } else if (!live.resolved) {
      // Infrastructure failures are retryable only while the live data remains
      // valid. Missing accepted/scored inputs or attendance must be corrected
      // first instead of retrying into placeholders.
      state = live.requiresAcademicAcceptance
        ? 'AWAITING_ACADEMIC_ACCEPTANCE'
        : 'AWAITING_CORRECTION'
      reason = live.reason
    } else {
      state = 'READY_FOR_RETRY'
      eligibleForRetry = true
      const nextAt = failure.lastAttemptAt
        ? new Date(
            failure.lastAttemptAt.getTime() + automaticBackoffMs(attemptCount),
          )
        : null
      if (!nextAt || nextAt.getTime() <= now.getTime()) {
        automaticRetryEligible = true
      } else {
        nextAutomaticAttemptAt = nextAt
      }
    }
  } else if (failureClass === 'C') {
    if (live.resolved) {
      state = 'READY_FOR_RETRY'
      eligibleForRetry = true
      automaticRetryEligible = true
    } else if (live.requiresAcademicAcceptance) {
      state = 'AWAITING_ACADEMIC_ACCEPTANCE'
    } else {
      state = 'REQUIRES_MANUAL_INTERVENTION'
      reason = `${live.reason} Correct the source data or configuration before retrying.`
    }
  } else if (failureClass === 'A') {
    if (live.resolved) {
      state = 'READY_FOR_RETRY'
      eligibleForRetry = true
      automaticRetryEligible = true
    } else if (live.requiresAcademicAcceptance) {
      state = 'AWAITING_ACADEMIC_ACCEPTANCE'
    } else {
      state = 'AWAITING_CORRECTION'
    }
  } else {
    // Class D: academic acceptance or permission action required.
    if (live.resolved) {
      state = 'READY_FOR_RETRY'
      eligibleForRetry = true
      automaticRetryEligible = true
    } else if (live.requiresAcademicAcceptance) {
      state = 'AWAITING_ACADEMIC_ACCEPTANCE'
    } else {
      state = 'REQUIRES_MANUAL_INTERVENTION'
      reason = `${live.reason} Manual intervention is required before retrying.`
    }
  }

  return {
    id: failure.id,
    batchId: failure.batchId,
    classId: failure.classId,
    className: failure.className,
    pupilId: failure.pupilId,
    pupilName: failure.pupilName,
    code: failure.code,
    message: failure.message,
    stage: failure.stage ?? diagnostic.stage,
    category: diagnostic.category,
    failureClass,
    state,
    eligibleForRetry,
    automaticRetryEligible,
    requiresAcademicAcceptance: live.requiresAcademicAcceptance,
    reason,
    guidance: diagnostic.guidance,
    attemptCount,
    lastAttemptAt: failure.lastAttemptAt,
    nextAutomaticAttemptAt,
  }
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
  lastActivityAt: Date | null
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
  lastActivityAt: Date | null
}

export interface RecoveryDashboard {
  groups: RecoveryGroupSummary[]
  totals: RecoveryCounts
  generatedAt: Date
}

export function recoveryGroupKey(input: {
  schoolId: string
  academicYearId: string
  academicTermId: string
}): string {
  return `${input.schoolId}|${input.academicYearId}|${input.academicTermId}`
}

export function eligiblePupilIdsFor(
  assessments: RecoveryAssessment[],
): string[] {
  const ids = new Set<string>()

  for (const assessment of assessments) {
    if (assessment.eligibleForRetry && assessment.pupilId) {
      ids.add(assessment.pupilId)
    }
  }

  return [...ids].sort()
}

export function automaticPupilIdsFor(
  assessments: RecoveryAssessment[],
): string[] {
  const ids = new Set<string>()

  for (const assessment of assessments) {
    if (assessment.automaticRetryEligible && assessment.pupilId) {
      ids.add(assessment.pupilId)
    }
  }

  return [...ids].sort()
}
