import {
  centiToNumber,
  decimalToCenti,
  findGradeBand,
  type GradeBandDefinition,
} from '../assessment/calculation.js'
import {
  EARLY_YEARS_SCALE,
  earlyYearsPerformance,
  isEarlyYearsClass,
} from '../assessment/early-years.js'
import { isBasicSchoolClass, naccaRemark } from '../assessment/nacca.js'
import type {
  ReportGenerationData,
  ReportInputRecord,
  ReportPupilRecord,
  ReportScoreRecord,
  ReportSettingsRecord,
  ReportSubjectRecord,
  ReportTiePolicy,
} from './repository.js'
import {
  averageCenti,
  rankClassPositions,
  rankSubjectScores,
} from './ranking.js'
import { isValidIsoDate } from './report-dates.js'

export const DRAFT_LABEL = 'INTERNAL DRAFT — NOT RELEASED'
export const SNAPSHOT_SCHEMA_VERSION = 2

export interface ReportPolicyComponent {
  key: string
  name: string
  category: 'SBA' | 'EXAM'
  maximumScore: string
  weightPercent: string
  sortOrder: number
}

export type ReportCalculationMode =
  | 'COMPONENT_WEIGHTED'
  | 'GROUPED_SBA'
  | null

export interface ReportPolicySnapshot {
  id: string | null
  name: string | null
  version: number | null
  /** Explicit calculation mode stored with the accepted result. */
  calculationMode: ReportCalculationMode
  /** True when the snapshot came from the system standard policy. */
  isDefault: boolean
  components: ReportPolicyComponent[]
}

export interface ReportGradingBand extends GradeBandDefinition {
  sortOrder: number
}

export interface ReportGradingSnapshot {
  id: string | null
  name: string | null
  bands: ReportGradingBand[]
}

export interface SubjectWeightSummary {
  sba: string
  exam: string
  total: '100.00'
}

export interface SnapshotSubjectRow {
  subjectId: string
  name: string
  code: string | null
  classScore: string | null
  examScore: string | null
  totalScore: string | null
  subjectPosition: number | null
  /** Null for early-years subjects: no conventional letter grade is shown. */
  grade: string | null
  /** For early years this is "Gold (G)", "Silver (S)" or "Bronze (B)". */
  remark: string | null
  /** Null for placeholder subjects without an accepted weighting snapshot. */
  weights: SubjectWeightSummary | null
  policyId: string | null
  policyName: string | null
  policyVersion: number | null
  calculationMode: ReportCalculationMode
  policyIsDefault: boolean
  gradingSchemeId: string | null
  gradingSchemeName: string | null
}

export interface ReportSnapshot {
  schemaVersion: number
  draft: true
  draftLabel: string
  fingerprint: string
  generatedAt: string
  reportCardId: string | null
  version: number
  school: {
    id: string
    name: string
    address: string | null
    landmark: string | null
    phone: string | null
    email: string | null
    timezone: string
    logoObjectKey: string | null
    emblemObjectKey: string | null
    crestObjectKey: string | null
  }
  pupil: {
    id: string
    fullName: string
    firstName: string
    lastName: string
    otherNames: string | null
    admissionNumber: string
    gender: string | null
    photoObjectKey: string | null
  }
  class: { id: string; name: string; level: string | null }
  academicYear: { id: string; name: string }
  academicTerm: { id: string; name: string; sequence: number }
  document: {
    closingDate: string | null
    reopeningDate: string | null
    headteacherLabel: string
    signatureObjectKey: string | null
    /** Printed name captured with the signature at generation time. */
    signatureName?: string | null
    /** Designation captured with the signature at generation time. */
    signatureDesignation?: string | null
    numberOnRoll: number
    classPosition: number | null
    classPositionDisplay: string
  }
  attendance: {
    daysOpened: number | null
    daysAttended: number | null
    display: string
    complete: boolean
  }
  academic: {
    subjects: SnapshotSubjectRow[]
    subjectCount: number
    /** True when this class uses the fixed early-years performance scale. */
    earlyYears: boolean
    /** Null when no complete accepted subject supplies a weight summary. */
    sbaWeight: string | null
    examWeight: string | null
    calculationMode: ReportCalculationMode | 'MIXED'
    mixedSubjectWeights: boolean
    aggregate: { policy: string; value: string | null; display: string }
    average: string | null
    total: string | null
    examTotal: string | null
    grading: ReportGradingSnapshot
  }
  remarks: {
    teacher: string | null
    attitude: string | null
    interest: string | null
    conduct: string | null
  }
  ranking: {
    enabled: boolean
    tiePolicy: ReportTiePolicy
    classPosition: number | null
    numberOnRoll: number
    note: string | null
  }
  source: {
    acceptedSubmissions: number
    policyVersions: Array<{
      subjectId: string
      policyId: string | null
      policyVersion: number | null
    }>
    gradingSchemeIds: string[]
    attendanceInputId: string | null
  }
}

export interface EligibilityFailure {
  code: string
  message: string
}

export interface PupilReportBuild {
  pupil: ReportPupilRecord
  eligible: boolean
  failure: EligibilityFailure | null
  fingerprint: string
  snapshot: ReportSnapshot | null
}

export interface ClassRankingPosition {
  pupilId: string
  rank: number
}

/**
 * Review state of the single unified class ranking.
 *
 * PROVISIONAL means at least one active class subject still has an incomplete,
 * draft, submitted or returned result. FINAL means every active class subject
 * result has been accepted. The positions, totals and averages are the same
 * ranking in both states; acceptance never starts a second ranking.
 */
export type RankingStatus = 'PROVISIONAL' | 'FINAL'

/**
 * One pupil's class ranking result. Eligibility depends only on comparable
 * saved subject scores; report-card calendar, attendance and print constraints
 * are deliberately excluded. Scores may be draft, saved-but-unsubmitted,
 * submitted or accepted, but a pupil is only ranked when every subject in the
 * comparison basis has a complete saved score, so missing marks are never
 * treated as zero and pupils are never compared on different coverage.
 */
export interface RankingPupilBuild {
  pupil: ReportPupilRecord
  eligible: boolean
  failure: EligibilityFailure | null
  position: number | null
  total: string | null
  average: string | null
  /** Total in hundredths, used only for the class average. */
  totalCenti: number | null
  subjectCount: number
}

export interface BuiltReportSet {
  settings: ReportSettingsRecord
  subjects: ReportSubjectRecord[]
  builds: PupilReportBuild[]
  eligibleCount: number
  /**
   * Official class order produced by `rankClassPositions` using the school's
   * configured tie policy. Empty when ranking is disabled. Retained for
   * report-card generation/eligibility and independent of the ranking view.
   */
  classRankings: ClassRankingPosition[]
  /**
   * Academic ranking entries used by the Ranking page and floating widget.
   * They include every pupil on roll. A pupil receives a real position, total
   * and average only when every subject in `comparisonSubjects` has a complete
   * saved score; otherwise the entry carries an explicit "awaiting sufficient
   * scores" failure and no invented values.
   */
  rankingEntries: RankingPupilBuild[]
  rankingEligibleCount: number
  /**
   * Active class subjects that form the comparison basis: every subject with
   * at least one complete, valid saved score. Every ranked pupil covers this
   * exact set, so no two ranked pupils are compared on different coverage.
   */
  comparisonSubjects: ReportSubjectRecord[]
  /**
   * PROVISIONAL until every active class subject result is accepted, then
   * FINAL. Acceptance changes this status only; it never creates a new ranking.
   */
  rankingStatus: RankingStatus
  /**
   * Official academic class order produced by `rankClassPositions`. Empty when
   * ranking is disabled, and independent of report-card calendar/attendance
   * eligibility so missing next-term dates never block rankings.
   */
  rankingPositions: ClassRankingPosition[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decimalString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value.toFixed(2)
  }

  if (typeof value === 'string') {
    const centi = decimalToCenti(value)
    return centi === null ? null : centiToNumber(centi).toFixed(2)
  }

  return null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

export function parsePolicySnapshot(value: unknown): ReportPolicySnapshot | null {
  if (!isRecord(value) || !Array.isArray(value.components)) {
    return null
  }

  const components: ReportPolicyComponent[] = []

  for (const component of value.components) {
    if (!isRecord(component)) {
      return null
    }

    const key = text(component.key)
    const name = text(component.name)
    const category = component.category
    const maximumScore = decimalString(component.maximumScore)
    const weightPercent = decimalString(component.weightPercent)

    if (
      !key ||
      !name ||
      (category !== 'SBA' && category !== 'EXAM') ||
      !maximumScore ||
      !weightPercent
    ) {
      return null
    }

    components.push({
      key,
      name,
      category,
      maximumScore,
      weightPercent,
      sortOrder:
        typeof component.sortOrder === 'number' ? component.sortOrder : 0,
    })
  }

  if (components.length === 0) {
    return null
  }

  const mode = value.calculationMode

  return {
    id: text(value.id),
    name: text(value.name),
    version: typeof value.version === 'number' ? value.version : null,
    calculationMode:
      mode === 'COMPONENT_WEIGHTED' || mode === 'GROUPED_SBA' ? mode : null,
    isDefault: value.isDefault === true,
    components: components.sort((a, b) => a.sortOrder - b.sortOrder),
  }
}

export function parseGradingSnapshot(
  value: unknown,
): ReportGradingSnapshot | null {
  if (!isRecord(value) || !Array.isArray(value.bands)) {
    return null
  }

  const bands: ReportGradingBand[] = []

  for (const band of value.bands) {
    if (!isRecord(band)) {
      return null
    }

    const minScore = decimalString(band.minScore)
    const maxScore = decimalString(band.maxScore)
    const gradeLabel = text(band.gradeLabel)
    const remark = text(band.remark)

    if (!minScore || !maxScore || !gradeLabel || !remark) {
      return null
    }

    bands.push({
      minScore,
      maxScore,
      gradeLabel,
      remark,
      sortOrder: typeof band.sortOrder === 'number' ? band.sortOrder : 0,
    })
  }

  if (bands.length === 0) {
    return null
  }

  bands.sort((a, b) => a.sortOrder - b.sortOrder)

  return {
    id: text(value.id),
    name: text(value.name),
    bands,
  }
}

export function subjectWeights(
  policy: ReportPolicySnapshot,
): SubjectWeightSummary | null {
  let sba = 0
  let exam = 0

  for (const component of policy.components) {
    const weight = decimalToCenti(component.weightPercent)

    if (weight === null || weight <= 0) {
      return null
    }

    if (component.category === 'SBA') {
      sba += weight
    } else {
      exam += weight
    }
  }

  if (sba + exam !== 10_000) {
    return null
  }

  return {
    sba: centiToNumber(sba).toFixed(2),
    exam: centiToNumber(exam).toFixed(2),
    total: '100.00',
  }
}

function defaultSettings(data: ReportGenerationData): ReportSettingsRecord {
  return {
    id: 'defaults',
    schoolId: data.school.id,
    academicYearId: data.academicYear.id,
    academicTermId: data.academicTerm.id,
    emblemObjectKey: null,
    crestObjectKey: null,
    signatureObjectKey: null,
    headteacherLabel: 'SCHOOL ADMIN SIGNATURE',
    rankingEnabled: true,
    tiePolicy: 'COMPETITION',
    aggregatePolicy: 'NONE',
    attendanceRequired: true,
    closingDate: null,
    reopeningDate: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }
}

export function effectiveSettings(
  data: ReportGenerationData,
): ReportSettingsRecord {
  return data.settings ?? defaultSettings(data)
}

function fullName(pupil: ReportPupilRecord): string {
  return [pupil.firstName, pupil.lastName, pupil.otherNames]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Calendar dates are printed when they are valid ISO dates. A missing or
 * invalid closing/reopening date is tolerated as a placeholder (N/A) instead
 * of blocking report generation, so accepted academic results can still be
 * reported before the calendar is corrected.
 */
function calendarDatesFor(data: ReportGenerationData): {
  closingDate: string | null
  reopeningDate: string | null
} {
  // School Admin session settings are authoritative when both dates are real
  // calendar dates in the correct order. Legacy schools without configured
  // session dates keep the existing term/next-term fallback.
  const schoolClosing = data.school.closingDate?.trim() ?? ''
  const schoolReopening = data.school.reopeningDate?.trim() ?? ''

  if (
    isValidIsoDate(schoolClosing) &&
    isValidIsoDate(schoolReopening) &&
    schoolReopening > schoolClosing
  ) {
    return {
      closingDate: schoolClosing,
      reopeningDate: schoolReopening,
    }
  }

  const closingRaw = data.academicTerm.endsOn?.trim() ?? ''
  const closingValid = isValidIsoDate(closingRaw)
  const closingDate = closingValid ? closingRaw : null
  const reopeningRaw = data.nextTerm?.startsOn?.trim() ?? ''
  let reopeningDate: string | null = null

  if (
    data.nextTerm &&
    isValidIsoDate(reopeningRaw) &&
    (!closingValid || reopeningRaw > closingRaw)
  ) {
    reopeningDate = reopeningRaw
  }

  return { closingDate, reopeningDate }
}

function attendanceFailure(
  input: ReportInputRecord | undefined,
): EligibilityFailure | null {
  if (
    !input ||
    input.daysOpened === null ||
    input.daysAttended === null
  ) {
    // Missing attendance is safely representable as N/A and never blocks a
    // report. Only contradictory supplied figures need correction.
    return null
  }

  if (input.daysOpened <= 0) {
    return {
      code: 'ATTENDANCE_INVALID',
      message: 'School days opened must be greater than zero.',
    }
  }

  if (input.daysAttended < 0 || input.daysAttended > input.daysOpened) {
    return {
      code: 'ATTENDANCE_INVALID',
      message: 'Days attended must be between zero and school days opened.',
    }
  }

  return null
}

interface PreparedSubject {
  subject: ReportSubjectRecord
  submission: {
    policy: ReportPolicySnapshot
    grading: ReportGradingSnapshot
    weights: SubjectWeightSummary
  } | null
  failure: EligibilityFailure | null
}

interface PreparedScore {
  score: ReportScoreRecord
  centi: number
  band: ReportGradingBand
  policy: ReportPolicySnapshot
  grading: ReportGradingSnapshot
}

/**
 * Resolves the fixed early-years descriptor for an accepted subject. Newly
 * accepted results store the symbol computed from the unrounded final score;
 * legacy results without a stored G/S/B symbol fall back to the stored final.
 *
 * The stored symbol is only trusted together with its matching descriptor, so
 * a legacy conventional grade such as "B" (which shares the Bronze symbol) is
 * never mistaken for an early-years classification.
 */
function earlyYearsBand(
  storedLabel: string | null,
  storedRemark: string | null,
  finalScore: string,
): ReportGradingBand | null {
  const symbol = storedLabel?.trim().toUpperCase()
  const remark = storedRemark?.trim().toLowerCase()
  const stored = EARLY_YEARS_SCALE.find(
    (band) =>
      band.gradeLabel === symbol && band.remark.toLowerCase() === remark,
  )

  if (stored) {
    return { ...stored }
  }

  const performance = earlyYearsPerformance(finalScore)

  if (!performance) {
    return null
  }

  const band = EARLY_YEARS_SCALE.find(
    (item) => item.gradeLabel === performance.symbol,
  )

  return band ? { ...band } : null
}

function fingerprintFor(
  data: ReportGenerationData,
  settings: ReportSettingsRecord,
  pupil: ReportPupilRecord,
  subjectRows: SnapshotSubjectRow[],
  input: ReportInputRecord | undefined,
  classPosition: number | null,
): string {
  return JSON.stringify({
    school: data.school.id,
    schoolIdentity: {
      name: data.school.name,
      landmark: data.school.landmark,
      address: data.school.address,
      phone: data.school.phone,
      email: data.school.email,
      timezone: data.school.timezone,
      logo: data.school.logoObjectKey,
      signature: data.school.signatureObjectKey,
      signatureName: data.school.signatureName,
      signatureDesignation: data.school.signatureDesignation,
      closingDate: data.school.closingDate ?? null,
      reopeningDate: data.school.reopeningDate ?? null,
    },
    year: data.academicYear.id,
    yearName: data.academicYear.name,
    term: data.academicTerm.id,
    termName: data.academicTerm.name,
    calendar: {
      termStartsOn: data.academicTerm.startsOn,
      termEndsOn: data.academicTerm.endsOn,
      nextTermId: data.nextTerm?.id ?? null,
      nextTermStartsOn: data.nextTerm?.startsOn ?? null,
      nextTermEndsOn: data.nextTerm?.endsOn ?? null,
    },
    class: data.class.id,
    className: data.class.name,
    classLevel: data.class.level,
    pupil: pupil.id,
    name: fullName(pupil),
    admissionNumber: pupil.admissionNumber,
    photo: pupil.photoReference,
    settings: {
      headteacherLabel: settings.headteacherLabel,
      rankingEnabled: settings.rankingEnabled,
      tiePolicy: settings.tiePolicy,
      aggregatePolicy: settings.aggregatePolicy,
      attendanceRequired: settings.attendanceRequired,
      closingDate: settings.closingDate,
      reopeningDate: settings.reopeningDate,
      emblem: settings.emblemObjectKey,
      crest: settings.crestObjectKey,
      signature: settings.signatureObjectKey,
    },
    input: input
      ? {
          daysOpened: input.daysOpened,
          daysAttended: input.daysAttended,
          teacherRemarks: input.teacherRemarks,
          attitude: input.attitude,
          interest: input.interest,
          conduct: input.conduct,
          closingDate: input.closingDate,
          reopeningDate: input.reopeningDate,
        }
      : null,
    subjects: subjectRows.map((row) => ({
      id: row.subjectId,
      name: row.name,
      classScore: row.classScore,
      examScore: row.examScore,
      totalScore: row.totalScore,
      position: row.subjectPosition,
      grade: row.grade,
      remark: row.remark,
      weights: row.weights,
      policyId: row.policyId,
      policyVersion: row.policyVersion,
      calculationMode: row.calculationMode,
      policyIsDefault: row.policyIsDefault,
      gradingSchemeId: row.gradingSchemeId,
    })),
    earlyYears: isEarlyYearsClass(data.class),
    classPosition,
    onRoll: data.onRoll,
  })
}

/**
 * Builds eligibility, ranking and immutable snapshots for every pupil in the
 * class. Missing/non-accepted inputs render as labelled placeholders and never
 * invent marks, totals or positions; genuinely invalid/corrupt stored data
 * still returns a failure instead of a snapshot.
 */
export function buildReportSet(
  data: ReportGenerationData,
  options: { pupilIds?: ReadonlySet<string> } = {},
): BuiltReportSet {
  const settings = effectiveSettings(data)
  const earlyYears = isEarlyYearsClass(data.class)
  // NaCCA CCP levels apply only to Basic School classes and are printed in the
  // subject Remark column. They never replace the school's subject grade and
  // never feed the aggregate, average or total calculations.
  const basicSchool = !earlyYears && isBasicSchoolClass(data.class)
  const subjects = [...data.subjects].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
  )
  const submissionsBySubject = new Map(
    data.submissions.map((submission) => [submission.subjectId, submission]),
  )

  const preparedSubjects: PreparedSubject[] = subjects.map((subject) => {
    const submission = submissionsBySubject.get(subject.id)

    if (!submission) {
      // A missing submission is a safely representable missing input: the
      // pupil still gets a report with this subject shown as a placeholder and
      // excluded from totals, averages, aggregates and rankings.
      return { subject, submission: null, failure: null }
    }

    if (submission.status !== 'ACCEPTED') {
      // Draft, submitted or returned results are not final yet. They are
      // rendered as placeholders rather than blocking the pupil's report.
      return { subject, submission: null, failure: null }
    }

    const policy = parsePolicySnapshot(submission.policySnapshot)
    const grading = parseGradingSnapshot(submission.gradingSnapshot)

    if (!policy || !grading) {
      return {
        subject,
        submission: null,
        failure: {
          code: 'SNAPSHOT_MISSING',
          message: `${subject.name} is missing its stored policy or grading snapshot.`,
        },
      }
    }

    const weights = subjectWeights(policy)

    if (!weights) {
      return {
        subject,
        submission: null,
        failure: {
          code: 'SNAPSHOT_INVALID',
          message: `${subject.name} has an invalid stored weighting snapshot.`,
        },
      }
    }

    return { subject, submission: { policy, grading, weights }, failure: null }
  })

  const subjectFailures = preparedSubjects
    .map((item) => item.failure)
    .filter((failure): failure is EligibilityFailure => failure !== null)
  const calendarDates = calendarDatesFor(data)

  const gradingSchemeIds = [
    ...new Set(
      preparedSubjects
        .map((item) => item.submission?.grading.id)
        .filter((id): id is string => Boolean(id)),
    ),
  ]

  const mixedGrading =
    gradingSchemeIds.length > 1
      ? {
          code: 'MIXED_GRADING_SCHEMES',
          message:
            'Accepted subjects reference more than one grading scheme, so a single grading scale cannot be printed.',
        }
      : null

  const scoresByPupil = new Map<string, Map<string, ReportScoreRecord>>()

  for (const score of data.scores) {
    let map = scoresByPupil.get(score.pupilId)

    if (!map) {
      map = new Map()
      scoresByPupil.set(score.pupilId, map)
    }

    map.set(score.subjectId, score)
  }

  const inputsByPupil = new Map(
    data.inputs.map((input) => [input.pupilId, input]),
  )

  const scoreCentiBySubject = new Map<string, Map<string, number>>()
  const preparedByPupil = new Map<
    string,
    {
      prepared: Map<string, PreparedScore>
      failures: EligibilityFailure[]
      totalCenti: number
    }
  >()

  for (const pupil of data.pupils) {
    const scoreMap = scoresByPupil.get(pupil.id) ?? new Map()
    const prepared = new Map<string, PreparedScore>()
    const failures: EligibilityFailure[] = [...subjectFailures]

    if (mixedGrading) {
      failures.push(mixedGrading)
    }

    for (const item of preparedSubjects) {
      if (!item.submission || item.failure) {
        continue
      }

      const score = scoreMap.get(item.subject.id)

      if (!score || score.finalScore === null) {
        // Missing accepted score: tolerate as a placeholder subject row and
        // never count it in totals or positions.
        continue
      }

      const centi = decimalToCenti(score.finalScore)

      if (centi === null) {
        const failure: EligibilityFailure = {
          code: 'SCORE_INVALID',
          message: `${item.subject.name} has a non-numeric accepted score.`,
        }
        failures.push(failure)
        continue
      }

      const grading = parseGradingSnapshot(score.gradingSnapshot) ?? item.submission.grading
      const policy = parsePolicySnapshot(score.policySnapshot) ?? item.submission.policy
      const band = earlyYears
        ? earlyYearsBand(score.gradeLabel, score.gradeRemark, score.finalScore)
        : findGradeBand(grading.bands, score.finalScore)

      if (!band) {
        const failure: EligibilityFailure = {
          code: earlyYears
            ? 'EARLY_YEARS_CLASSIFICATION_MISSING'
            : 'GRADE_NOT_FOUND',
          message: earlyYears
            ? `${item.subject.name} has no early-years performance classification.`
            : `${item.subject.name} score does not fall inside the stored grading scale.`,
        }
        failures.push(failure)
        continue
      }

      // A stored grade label that disagrees with the grading scale no longer
      // blocks generation: the computed band from the stored scale is used.

      prepared.set(item.subject.id, {
        score,
        centi,
        band: {
          ...band,
          sortOrder:
            'sortOrder' in band && typeof band.sortOrder === 'number'
              ? band.sortOrder
              : 0,
        },
        policy,
        grading,
      })

      let subjectMap = scoreCentiBySubject.get(item.subject.id)

      if (!subjectMap) {
        subjectMap = new Map()
        scoreCentiBySubject.set(item.subject.id, subjectMap)
      }

      subjectMap.set(pupil.id, centi)
    }

    const attendance = attendanceFailure(inputsByPupil.get(pupil.id))

    if (attendance) {
      failures.push(attendance)
    }

    const totalCenti = [...prepared.values()].reduce(
      (sum, item) => sum + item.centi,
      0,
    )

    preparedByPupil.set(pupil.id, {
      prepared,
      failures,
      totalCenti,
    })
  }

  // Provisional class ranking uses the latest saved subject results regardless
  // of submission status: draft, saved-but-unsubmitted, submitted and accepted
  // score rows all contribute. A subject enters the comparison basis as soon as
  // at least one pupil on roll has a complete, valid saved score for it. A pupil
  // is ranked only when they cover the whole basis, so every ranked pupil is
  // compared on identical subject coverage and a missing score is never treated
  // as zero. The basis is recalculated on every read, which is what makes the
  // ranking update automatically as scores are saved.
  const activeSubjectIds = new Set(subjects.map((subject) => subject.id))
  const savedCentiByPupil = new Map<string, Map<string, number>>()

  for (const score of data.scores) {
    if (!activeSubjectIds.has(score.subjectId) || score.finalScore === null) {
      continue
    }

    const centi = decimalToCenti(score.finalScore)

    if (centi === null) {
      continue
    }

    let map = savedCentiByPupil.get(score.pupilId)

    if (!map) {
      map = new Map()
      savedCentiByPupil.set(score.pupilId, map)
    }

    map.set(score.subjectId, centi)
  }

  const onRollPupilIds = new Set(data.pupils.map((pupil) => pupil.id))
  const subjectsWithSavedScores = new Set<string>()

  for (const [pupilId, savedScores] of savedCentiByPupil) {
    if (!onRollPupilIds.has(pupilId)) {
      continue
    }

    for (const subjectId of savedScores.keys()) {
      subjectsWithSavedScores.add(subjectId)
    }
  }

  const comparisonSubjects = subjects.filter((subject) =>
    subjectsWithSavedScores.has(subject.id),
  )

  const rankingTotals = new Map<string, number>()
  const rankingCandidates = data.pupils
    .map((pupil) => {
      const coverage = savedCentiByPupil.get(pupil.id)

      if (!coverage || comparisonSubjects.length === 0) {
        return null
      }

      let totalCenti = 0

      for (const subject of comparisonSubjects) {
        const centi = coverage.get(subject.id)

        if (centi === undefined) {
          return null
        }

        totalCenti += centi
      }

      rankingTotals.set(pupil.id, totalCenti)

      return {
        pupilId: pupil.id,
        name: fullName(pupil),
        totalCenti,
        subjectCount: comparisonSubjects.length,
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  const rankingPositions = settings.rankingEnabled
    ? rankClassPositions(rankingCandidates, settings.tiePolicy)
    : []
  const rankingRankById = new Map(
    rankingPositions.map((item) => [item.pupilId, item.rank]),
  )

  // FINAL requires every active class subject to be part of the comparison
  // basis and to have an accepted result. One accepted subject never makes the
  // ranking final while other relevant results are still incomplete, draft,
  // submitted or returned for correction.
  const acceptedSubjectIds = new Set(
    data.submissions
      .filter((submission) => submission.status === 'ACCEPTED')
      .map((submission) => submission.subjectId),
  )
  const rankingStatus: RankingStatus =
    subjects.length > 0 &&
    comparisonSubjects.length === subjects.length &&
    subjects.every((subject) => acceptedSubjectIds.has(subject.id))
      ? 'FINAL'
      : 'PROVISIONAL'

  const rankingEntries: RankingPupilBuild[] = data.pupils.map((pupil) => {
    const coverage = savedCentiByPupil.get(pupil.id)
    const missing = comparisonSubjects.filter(
      (subject) => coverage?.get(subject.id) === undefined,
    )
    const eligible =
      comparisonSubjects.length > 0 && missing.length === 0
    const name = fullName(pupil)

    let failure: EligibilityFailure | null = null

    if (!eligible) {
      if (comparisonSubjects.length === 0) {
        failure = {
          code: 'AWAITING_SUFFICIENT_SCORES',
          message:
            'Awaiting sufficient scores. No active class subject has a complete saved score yet.',
        }
      } else if (!coverage || coverage.size === 0) {
        failure = {
          code: 'AWAITING_SUFFICIENT_SCORES',
          message: `Awaiting sufficient scores. ${name} has no complete saved scores for this term.`,
        }
      } else {
        failure = {
          code: 'AWAITING_SUFFICIENT_SCORES',
          message: `Awaiting sufficient scores for ${missing.length} of ${comparisonSubjects.length} subjects (${missing
            .map((subject) => subject.name)
            .join(', ')}).`,
        }
      }
    }

    const totalCenti = eligible ? (rankingTotals.get(pupil.id) ?? null) : null

    return {
      pupil,
      eligible,
      failure,
      position: eligible ? (rankingRankById.get(pupil.id) ?? null) : null,
      total:
        totalCenti === null
          ? null
          : centiToNumber(totalCenti).toFixed(2),
      average:
        totalCenti === null
          ? null
          : centiToNumber(
              averageCenti(totalCenti, comparisonSubjects.length),
            ).toFixed(2),
      totalCenti,
      subjectCount: eligible ? comparisonSubjects.length : 0,
    }
  })

  const classRankCandidates = data.pupils
    .map((pupil) => {
      const entry = preparedByPupil.get(pupil.id)
      const eligible =
        entry &&
        entry.failures.length === 0 &&
        entry.prepared.size === preparedSubjects.length &&
        preparedSubjects.length > 0

      if (!eligible || !entry) {
        return null
      }

      return {
        pupilId: pupil.id,
        name: fullName(pupil),
        totalCenti: entry.totalCenti,
        subjectCount: entry.prepared.size,
      }
    })
    .filter(
      (item): item is NonNullable<typeof item> => item !== null,
    )

  const classRankings = settings.rankingEnabled
    ? rankClassPositions(classRankCandidates, settings.tiePolicy)
    : []
  const classRanks = new Map(
    classRankings.map((item) => [item.pupilId, item.rank]),
  )

  const subjectRanks = new Map<string, Map<string, number>>()

  if (settings.rankingEnabled) {
    for (const item of preparedSubjects) {
      if (!item.submission || item.failure) {
        continue
      }

      const centiMap = scoreCentiBySubject.get(item.subject.id) ?? new Map()
      const entries = data.pupils.map((pupil) => ({
        pupilId: pupil.id,
        name: fullName(pupil),
        score:
          centiMap.get(pupil.id) === undefined
            ? null
            : centiToNumber(centiMap.get(pupil.id)!).toFixed(2),
      }))

      subjectRanks.set(
        item.subject.id,
        new Map(
          rankSubjectScores(entries, settings.tiePolicy).map((rank) => [
            rank.pupilId,
            rank.rank,
          ]),
        ),
      )
    }
  }

  // Any accepted subject supplies the snapshot grading scale. When no accepted
  // submission exists yet, keep a labelled fallback scale with no bands so the
  // report still renders subject placeholders without inventing grades.
  const gradingSource =
    preparedSubjects.find((item) => item.submission !== null)?.submission ??
    null
  const grading: ReportGradingSnapshot = gradingSource
    ? gradingSource.grading
    : { id: null, name: 'Not available', bands: [] }
  const targetPupils = options.pupilIds
    ? data.pupils.filter((pupil) => options.pupilIds!.has(pupil.id))
    : data.pupils
  const builds: PupilReportBuild[] = targetPupils.map((pupil) => {
    const entry = preparedByPupil.get(pupil.id)!
    const failures = entry.failures
    // Missing or non-accepted subjects are tolerated as placeholder rows. Only
    // corrupt/invalid stored data (or a class with no active subjects) blocks
    // generation.
    const eligible =
      failures.length === 0 && preparedSubjects.length > 0

    if (!eligible) {
      const first = failures[0] ?? {
        code: 'RESULTS_INCOMPLETE',
        message: 'The report cannot be generated because results are incomplete.',
      }

      return {
        pupil,
        eligible: false,
        failure: first,
        fingerprint: '',
        snapshot: null,
      }
    }

    const subjectRows: SnapshotSubjectRow[] = preparedSubjects.map((item) => {
      const prepared = entry.prepared.get(item.subject.id)

      if (!prepared) {
        const submission = item.submission
        const policy = submission?.policy ?? null
        const gradingSnapshot = submission?.grading ?? null

        return {
          subjectId: item.subject.id,
          name: item.subject.name,
          code: item.subject.code,
          classScore: null,
          examScore: null,
          totalScore: null,
          subjectPosition: null,
          grade: null,
          remark: null,
          weights: submission?.weights ?? null,
          policyId: policy?.id ?? null,
          policyName: policy?.name ?? null,
          policyVersion: policy?.version ?? null,
          calculationMode: policy?.calculationMode ?? null,
          policyIsDefault: policy?.isDefault ?? false,
          gradingSchemeId: earlyYears ? null : (gradingSnapshot?.id ?? null),
          gradingSchemeName: earlyYears
            ? submission
              ? 'Early Years Performance Scale'
              : null
            : (gradingSnapshot?.name ?? null),
        }
      }

      const policy = prepared.policy
      const gradingSnapshot = prepared.grading

      return {
        subjectId: item.subject.id,
        name: item.subject.name,
        code: item.subject.code,
        classScore:
          prepared.score.sbaContribution === null
            ? null
            : decimalString(prepared.score.sbaContribution),
        examScore:
          prepared.score.examContribution === null
            ? null
            : decimalString(prepared.score.examContribution),
        totalScore: decimalString(prepared.score.finalScore),
        subjectPosition:
          subjectRanks.get(item.subject.id)?.get(pupil.id) ?? null,
        grade: prepared.band.gradeLabel,
        remark: earlyYears
          ? `${prepared.band.remark} (${prepared.band.gradeLabel})`
          : basicSchool
            ? (naccaRemark(prepared.score.finalScore) ?? prepared.band.remark)
            : prepared.band.remark,
        weights: item.submission!.weights,
        policyId: policy.id,
        policyName: policy.name,
        policyVersion: policy.version,
        calculationMode: policy.calculationMode,
        policyIsDefault: policy.isDefault,
        gradingSchemeId: earlyYears ? null : gradingSnapshot.id,
        gradingSchemeName: earlyYears
          ? 'Early Years Performance Scale'
          : gradingSnapshot.name,
      }
    })

    // Totals, averages and aggregates are only meaningful when every active
    // subject has a complete accepted final score. Any placeholder keeps them
    // unavailable rather than summing a partial set.
    const allSubjectsComplete =
      subjectRows.length > 0 &&
      subjectRows.every((row) => row.totalScore !== null)
    const totals = allSubjectsComplete
      ? subjectRows.map((row) => decimalToCenti(row.totalScore!)!)
      : []
    const totalCenti = totals.reduce((sum, value) => sum + value, 0)
    const average = averageCenti(totalCenti, totals.length)
    const examTotals =
      allSubjectsComplete &&
      subjectRows.every((row) => row.examScore !== null)
        ? subjectRows.map((row) => decimalToCenti(row.examScore!)!)
        : []
    const examTotalCenti = examTotals.reduce((sum, value) => sum + value, 0)
    const bestSix = [...totals].sort((a, b) => b - a).slice(0, 6)
    const bestSixTotal = bestSix.reduce((sum, value) => sum + value, 0)
    const bestSixAverage = averageCenti(bestSixTotal, bestSix.length)

    let aggregateValue: string | null = null

    if (allSubjectsComplete) {
      switch (settings.aggregatePolicy) {
        case 'SUM_ALL_SUBJECTS':
          aggregateValue = centiToNumber(totalCenti).toFixed(2)
          break
        case 'BEST_SIX_TOTAL':
          aggregateValue = centiToNumber(bestSixTotal).toFixed(2)
          break
        case 'BEST_SIX_AVERAGE':
          aggregateValue = centiToNumber(bestSixAverage).toFixed(2)
          break
        case 'NONE':
          aggregateValue = null
          break
      }
    }

    const input = inputsByPupil.get(pupil.id)
    const attendanceDisplay =
      input && input.daysOpened !== null && input.daysAttended !== null
        ? `${input.daysAttended}/${input.daysOpened}`
        : 'N/A'
    const classPosition = classRanks.get(pupil.id) ?? null
    const fingerprint = fingerprintFor(
      data,
      settings,
      pupil,
      subjectRows,
      input,
      classPosition,
    )

    const sbaWeights = new Set(
      subjectRows
        .map((row) => row.weights?.sba)
        .filter((value): value is string => value !== undefined),
    )
    const examWeights = new Set(
      subjectRows
        .map((row) => row.weights?.exam)
        .filter((value): value is string => value !== undefined),
    )
    const calculationModes = new Set(
      subjectRows
        .map((row) => row.calculationMode)
        .filter(
          (value): value is Exclude<ReportCalculationMode, null> =>
            value !== null,
        ),
    )
    const distinctGradingIds = new Set(
      subjectRows
        .map((row) => row.gradingSchemeId)
        .filter((id): id is string => Boolean(id)),
    )

    return {
      pupil,
      eligible: true,
      failure: null,
      fingerprint,
      snapshot: {
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        draft: true,
        draftLabel: DRAFT_LABEL,
        fingerprint,
        generatedAt: new Date().toISOString(),
        reportCardId: null,
        version: 0,
        school: {
          id: data.school.id,
          name: data.school.name,
          address: data.school.address,
          landmark: data.school.landmark,
          phone: data.school.phone,
          email: data.school.email,
          timezone: data.school.timezone,
          logoObjectKey: data.school.logoObjectKey,
          emblemObjectKey: settings.emblemObjectKey,
          crestObjectKey: settings.crestObjectKey,
        },
        pupil: {
          id: pupil.id,
          fullName: fullName(pupil),
          firstName: pupil.firstName,
          lastName: pupil.lastName,
          otherNames: pupil.otherNames,
          admissionNumber: pupil.admissionNumber,
          gender: pupil.gender,
          photoObjectKey: pupil.photoReference,
        },
        class: {
          id: data.class.id,
          name: data.class.name,
          level: data.class.level,
        },
        academicYear: {
          id: data.academicYear.id,
          name: data.academicYear.name,
        },
        academicTerm: {
          id: data.academicTerm.id,
          name: data.academicTerm.name,
          sequence: data.academicTerm.sequence,
        },
        document: {
          closingDate: calendarDates.closingDate,
          reopeningDate: calendarDates.reopeningDate,
          headteacherLabel: settings.headteacherLabel,
          signatureObjectKey:
            data.school.signatureObjectKey ?? settings.signatureObjectKey,
          signatureName: data.school.signatureName,
          signatureDesignation: data.school.signatureDesignation,
          numberOnRoll: data.onRoll,
          classPosition,
          classPositionDisplay:
            !settings.rankingEnabled || classPosition === null
              ? 'N/A'
              : String(classPosition),
        },
        attendance: {
          daysOpened: input?.daysOpened ?? null,
          daysAttended: input?.daysAttended ?? null,
          display: attendanceDisplay,
          complete:
            input !== undefined &&
            input.daysOpened !== null &&
            input.daysAttended !== null,
        },
        academic: {
          subjects: subjectRows,
          subjectCount: subjectRows.length,
          earlyYears,
          sbaWeight:
            sbaWeights.size === 0
              ? null
              : sbaWeights.size === 1
                ? [...sbaWeights][0]!
                : 'MIXED',
          examWeight:
            examWeights.size === 0
              ? null
              : examWeights.size === 1
                ? [...examWeights][0]!
                : 'MIXED',
          calculationMode:
            calculationModes.size === 0
              ? null
              : calculationModes.size === 1
                ? [...calculationModes][0]!
                : 'MIXED',
          mixedSubjectWeights: sbaWeights.size > 1 || examWeights.size > 1,
          aggregate: {
            policy: settings.aggregatePolicy,
            value: aggregateValue,
            display: aggregateValue ?? 'N/A',
          },
          average:
            totals.length > 0 ? centiToNumber(average).toFixed(2) : null,
          total:
            totals.length > 0 ? centiToNumber(totalCenti).toFixed(2) : null,
          examTotal:
            examTotals.length > 0
              ? centiToNumber(examTotalCenti).toFixed(2)
              : null,
          grading: earlyYears
            ? {
                id: null,
                name: 'Early Years Performance Scale',
                bands: EARLY_YEARS_SCALE.map((band) => ({ ...band })),
              }
            : distinctGradingIds.size > 1
              ? {
                  id: null,
                  name: 'Mixed grading schemes',
                  bands: [],
                }
              : {
                  id: distinctGradingIds.size === 1 ? grading.id : null,
                  name: grading.name,
                  bands: grading.bands,
                },
        },
        remarks: {
          teacher: text(input?.teacherRemarks),
          attitude: text(input?.attitude),
          interest: text(input?.interest),
          conduct: text(input?.conduct),
        },
        ranking: {
          enabled: settings.rankingEnabled,
          tiePolicy: settings.tiePolicy,
          classPosition,
          numberOnRoll: data.onRoll,
          note: settings.rankingEnabled
            ? null
            : 'Ranking is disabled for this school and term.',
        },
        source: {
          acceptedSubmissions: preparedSubjects.filter(
            (item) => item.submission !== null,
          ).length,
          policyVersions: preparedSubjects.map((item) => ({
            subjectId: item.subject.id,
            policyId: item.submission?.policy.id ?? null,
            policyVersion: item.submission?.policy.version ?? null,
          })),
          gradingSchemeIds: [...distinctGradingIds].filter(
            (id): id is string => Boolean(id),
          ),
          attendanceInputId: input?.id ?? null,
        },
      },
    }
  })

  return {
    settings,
    subjects,
    builds,
    eligibleCount: builds.filter((build) => build.eligible).length,
    classRankings,
    rankingEntries,
    rankingEligibleCount: rankingEntries.filter((entry) => entry.eligible)
      .length,
    comparisonSubjects,
    rankingStatus,
    rankingPositions,
  }
}
