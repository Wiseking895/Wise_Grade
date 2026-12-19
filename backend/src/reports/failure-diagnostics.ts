/**
 * Failure classification for per-pupil report generation failures.
 *
 * Requirement: operators must know which stage failed, whether the failure is
 * an infrastructure retry candidate, a safely-tolerable missing input or
 * genuinely invalid/corrupt data that needs correction before a retry can
 * succeed. Every classification here is deterministic from the persisted code
 * so legacy rows migrated after the fact receive the same diagnostics as new
 * rows.
 */

export type ReportFailureStage =
  | 'VALIDATION'
  | 'DATA_RETRIEVAL'
  | 'CALCULATION'
  | 'PDF_GENERATION'
  | 'STORAGE'
  | 'PERSISTENCE'
  /** Historical pre-diagnostics rows only. */
  | 'GENERATION'

export type ReportFailureCategory =
  | 'MISSING_INPUT'
  | 'INVALID_DATA'
  | 'INFRASTRUCTURE'

export interface ReportFailureDiagnostic {
  stage: ReportFailureStage
  category: ReportFailureCategory
  retryable: boolean
  missingInput: boolean
  guidance: string
}

/**
 * Legacy eligibility codes whose missing input can now be represented safely
 * with placeholders/dashes. These remain retryable on an existing batch so
 * historical failures can be recovered without recreating the batch.
 */
export const TOLERANT_MISSING_INPUT_CODES = new Set([
  'ATTENDANCE_MISSING',
  'RESULT_MISSING',
  'RESULT_NOT_ACCEPTED',
  'GRADE_SNAPSHOT_MISMATCH',
  'REPORT_CLOSING_DATE_INVALID',
  'REPORT_REOPENING_DATE_MISSING',
  'REPORT_REOPENING_DATE_INVALID',
])

/**
 * Codes that mean the stored academic snapshot itself is corrupt or
 * contradictory. Retrying without correcting the source data would fail again.
 */
export const INVALID_DATA_CODES = new Set([
  'SCORE_INVALID',
  'GRADE_NOT_FOUND',
  'SNAPSHOT_MISSING',
  'SNAPSHOT_INVALID',
  'MIXED_GRADING_SCHEMES',
  'ATTENDANCE_INVALID',
  'EARLY_YEARS_CLASSIFICATION_MISSING',
  'RESULTS_INCOMPLETE',
])

const INFRASTRUCTURE_CODES = new Set(['GENERATION_FAILED'])

const GUIDANCE: Record<string, string> = {
  ATTENDANCE_MISSING:
    'Attendance was missing. The report now prints N/A for attendance; retry the failed pupil or batch.',
  RESULT_MISSING:
    'A subject score was missing. The report now renders the subject with placeholders and excludes it from totals; retry the failed pupil or batch.',
  RESULT_NOT_ACCEPTED:
    'A subject result was not accepted. The report now renders the subject with placeholders and excludes it from totals; retry the failed pupil or batch.',
  GRADE_SNAPSHOT_MISMATCH:
    'The stored grade label disagreed with the stored grading scale. The computed grade from that scale is now used; retry the failed pupil or batch.',
  REPORT_CLOSING_DATE_INVALID:
    'The term closing date was invalid or missing. The report now prints N/A for that date; correct the academic calendar and retry whenever convenient.',
  REPORT_REOPENING_DATE_MISSING:
    'The next term reopening date was missing. The report now prints N/A for that date; configure the next term and retry whenever convenient.',
  REPORT_REOPENING_DATE_INVALID:
    'The next term reopening date was invalid. The report now prints N/A for that date; correct the academic calendar and retry whenever convenient.',
  GENERATION_FAILED:
    'A technical error occurred during report generation. Use Retry Failed Reports; successful reports and versions are preserved. If it repeats, inspect PDF rendering and private storage availability.',
  SCORE_INVALID:
    'A stored accepted score is not a valid number. Correct the score record in the assessment workspace, then retry or generate again.',
  GRADE_NOT_FOUND:
    'A score does not fall within the stored grading scale. Correct the score or the grading scheme, then retry.',
  SNAPSHOT_MISSING:
    'An accepted subject is missing its stored policy or grading snapshot. Re-accept the subject result to create a complete snapshot, then retry.',
  SNAPSHOT_INVALID:
    'An accepted subject has an invalid policy weighting snapshot (weights must total 100%). Correct the policy and re-accept the result, then retry.',
  MIXED_GRADING_SCHEMES:
    'Accepted subjects reference more than one grading scheme. Standardise the grading scheme for the class subjects, then retry.',
  ATTENDANCE_INVALID:
    'Attendance figures are contradictory (days attended must be between 0 and days opened, and days opened must be positive). Correct the attendance input, then retry.',
  EARLY_YEARS_CLASSIFICATION_MISSING:
    'An early-years subject result has no valid G/S/B performance classification. Correct the score or stored descriptor, then retry.',
  RESULTS_INCOMPLETE:
    'The class has no active subjects with usable result data. Configure active subjects and accepted results, then retry.',
}

export function failureDiagnosticFor(
  code: string,
  explicitStage?: ReportFailureStage | null,
): ReportFailureDiagnostic {
  if (INFRASTRUCTURE_CODES.has(code)) {
    return {
      stage: explicitStage ?? 'GENERATION',
      category: 'INFRASTRUCTURE',
      retryable: true,
      missingInput: false,
      guidance:
        GUIDANCE[code] ??
        'A technical error occurred. Retry Failed Reports; successful reports are preserved.',
    }
  }

  if (TOLERANT_MISSING_INPUT_CODES.has(code)) {
    return {
      stage: explicitStage ?? 'VALIDATION',
      category: 'MISSING_INPUT',
      retryable: true,
      missingInput: true,
      guidance:
        GUIDANCE[code] ??
        'An optional input was missing and is now rendered as a placeholder. Retry the failed pupil or batch.',
    }
  }

  if (INVALID_DATA_CODES.has(code)) {
    return {
      stage: explicitStage ?? 'VALIDATION',
      category: 'INVALID_DATA',
      retryable: false,
      missingInput: false,
      guidance:
        GUIDANCE[code] ??
        'Correct the invalid or incomplete academic data, then retry or generate again.',
    }
  }

  return {
    stage: explicitStage ?? 'VALIDATION',
    category: 'INVALID_DATA',
    retryable: false,
    missingInput: false,
    guidance:
      'Correct the reported data issue, then generate or retry the failed pupil.',
  }
}

/** Legacy or current code that can safely be retried without editing data. */
export function isRetryableFailureCode(code: string): boolean {
  return (
    INFRASTRUCTURE_CODES.has(code) || TOLERANT_MISSING_INPUT_CODES.has(code)
  )
}

export function isMissingInputFailureCode(code: string): boolean {
  return TOLERANT_MISSING_INPUT_CODES.has(code)
}

export function guidanceForFailureCode(code: string): string {
  return failureDiagnosticFor(code).guidance
}
