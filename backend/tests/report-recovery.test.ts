import { describe, expect, it } from 'vitest'
import { HttpError } from '../src/errors/http-error.js'
import {
  RECOVERY_BACKOFF_BASE_MS,
  RECOVERY_BACKOFF_MAX_MS,
  RECOVERY_MAX_INFRASTRUCTURE_ATTEMPTS,
  applyBatchRunningOverlay,
  assessFailure,
  automaticBackoffMs,
  automaticPupilIdsFor,
  countsForAssessments,
  eligiblePupilIdsFor,
  evaluateLiveCause,
  failureClassFor,
  type LiveCauseEvaluation,
  type RecoveryFailureInput,
} from '../src/reports/recovery.js'
import {
  ReportRecoveryService,
  triggerReportRecovery,
} from '../src/reports/recovery-service.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import type { ReportWorkerService } from '../src/reports/worker-service.js'
import { reportBatchLeaseKey } from '../src/reports/batch-lease.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import { buildReleaseSeed } from './helpers/fake-release-repository.js'
import { DEFAULT_PUPILS, makeReportData } from './helpers/report-fixtures.js'
import {
  createReportRuntime,
  drainWorker,
  PLATFORM_USER_ID,
  seedRuntimeReleaseRequest,
  stubRenderPdf,
  type ReportRuntime,
} from './helpers/report-runtime-harness.js'

function recoveryFor(
  runtime: ReportRuntime,
  options: {
    clock?: () => Date
    worker?: ReportWorkerService
    triggerMaxBatches?: number
    reconciliationMaxBatches?: number
    reconciliationBudgetMs?: number
  } = {},
) {
  return new ReportRecoveryService({
    repository: runtime.repository,
    reports: runtime.reportService,
    releases: runtime.releaseService,
    worker: options.worker ?? runtime.workerService,
    clock: options.clock,
    triggerMaxBatches: options.triggerMaxBatches,
    reconciliationMaxBatches: options.reconciliationMaxBatches,
    reconciliationBudgetMs: options.reconciliationBudgetMs,
  })
}

function twoPupilData(): ReportGenerationData {
  return makeReportData({ pupils: DEFAULT_PUPILS.slice(0, 2) })
}

function failureInput(
  overrides: Partial<RecoveryFailureInput> = {},
): RecoveryFailureInput {
  return {
    id: 'failure-1',
    batchId: 'batch-1',
    classId: 'class-1',
    className: 'Basic 6',
    pupilId: 'pupil-ada',
    pupilName: 'Ada Mensah',
    code: 'ATTENDANCE_MISSING',
    message: 'Attendance is missing.',
    stage: null,
    attemptCount: 1,
    lastAttemptAt: null,
    ...overrides,
  }
}

const liveResolved: LiveCauseEvaluation = {
  resolved: true,
  requiresAcademicAcceptance: false,
  reason: 'Stored inputs satisfy report eligibility.',
}

const liveResolvedInfrastructure: LiveCauseEvaluation = {
  resolved: true,
  requiresAcademicAcceptance: false,
  reason: 'Stored inputs remain valid.',
}

function liveUnresolved(
  requiresAcademicAcceptance = false,
): LiveCauseEvaluation {
  return {
    resolved: false,
    requiresAcademicAcceptance,
    reason: requiresAcademicAcceptance
      ? 'A subject has not been accepted.'
      : 'Attendance is still missing.',
  }
}

async function expectHttpError(
  promise: Promise<unknown>,
  statusCode: number,
): Promise<HttpError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError)
    const httpError = error as HttpError
    expect(httpError.statusCode).toBe(statusCode)
    return httpError
  }

  throw new Error(`Expected HttpError ${statusCode}`)
}

function pupilInput(data: ReportGenerationData, pupilId: string) {
  const input = data.inputs.find((item) => item.pupilId === pupilId)
  if (!input) throw new Error(`Missing input for ${pupilId}`)
  return input
}

function secondSchoolData(): ReportGenerationData {
  const data = makeReportData({
    pupils: [
      {
        id: 'pupil-zane',
        firstName: 'Zane',
        lastName: 'Other',
        admissionNumber: 'OTH/2026/001',
        scores: {
          'sub-math': '75.00',
          'sub-english': '72.00',
          'sub-science': '68.00',
        },
        daysOpened: 60,
        daysAttended: 50,
        teacherRemarks: 'Good progress.',
        attitude: 'Positive.',
      },
    ],
    schoolName: 'Other Academy',
    className: 'Basic 4',
    classLevel: 'Primary 4',
    academicYearName: '2026/2027',
    academicTermName: 'Term 1',
  })
  data.school.id = 'school-2'
  data.school.slug = 'other-academy'
  data.academicYear.id = 'year-2'
  data.academicTerm.id = 'term-2'
  data.academicTerm.academicYearId = 'year-2'
  data.nextTerm = {
    id: 'term-next-2',
    academicYearId: 'year-3',
    name: 'Term 2',
    sequence: 2,
    startsOn: '2027-01-12',
    endsOn: '2027-04-02',
  }
  data.class.id = 'class-2'
  if (data.settings) {
    data.settings.schoolId = 'school-2'
    data.settings.academicYearId = 'year-2'
    data.settings.academicTermId = 'term-2'
  }
  for (const input of data.inputs) {
    input.schoolId = 'school-2'
    input.academicYearId = 'year-2'
    input.academicTermId = 'term-2'
    input.classId = 'class-2'
  }
  return data
}

describe('report recovery classification and eligibility', () => {
  it('classifies failure codes into the four deterministic recovery classes', () => {
    expect(failureClassFor('ATTENDANCE_MISSING')).toBe('A')
    expect(failureClassFor('RESULT_MISSING')).toBe('A')
    expect(failureClassFor('GRADE_SNAPSHOT_MISMATCH')).toBe('A')
    expect(failureClassFor('REPORT_CLOSING_DATE_INVALID')).toBe('A')
    expect(failureClassFor('REPORT_REOPENING_DATE_MISSING')).toBe('A')
    expect(failureClassFor('REPORT_REOPENING_DATE_INVALID')).toBe('A')

    expect(failureClassFor('GENERATION_FAILED')).toBe('B')

    expect(failureClassFor('SCORE_INVALID')).toBe('C')
    expect(failureClassFor('GRADE_NOT_FOUND')).toBe('C')
    expect(failureClassFor('RESULTS_INCOMPLETE')).toBe('C')
    expect(failureClassFor('SOMETHING_UNKNOWN')).toBe('C')

    expect(failureClassFor('RESULT_NOT_ACCEPTED')).toBe('D')
    expect(failureClassFor('ACADEMIC_APPROVAL_REQUIRED')).toBe('D')
    expect(failureClassFor('PERMISSION_DENIED')).toBe('D')
    expect(failureClassFor('UNAUTHORIZED')).toBe('D')
    expect(failureClassFor('FORBIDDEN')).toBe('D')
  })

  it('computes bounded exponential infrastructure backoff', () => {
    expect(automaticBackoffMs(0)).toBe(RECOVERY_BACKOFF_BASE_MS)
    expect(automaticBackoffMs(1)).toBe(RECOVERY_BACKOFF_BASE_MS)
    expect(automaticBackoffMs(2)).toBe(RECOVERY_BACKOFF_BASE_MS * 2)
    expect(automaticBackoffMs(3)).toBe(RECOVERY_BACKOFF_BASE_MS * 4)
    expect(automaticBackoffMs(4)).toBe(RECOVERY_BACKOFF_BASE_MS * 8)
    expect(automaticBackoffMs(8)).toBe(RECOVERY_BACKOFF_MAX_MS)
    expect(automaticBackoffMs(50)).toBe(RECOVERY_BACKOFF_MAX_MS)
  })

  it('requires live accepted academic results, saved scores and required attendance', () => {
    const missingAttendance = twoPupilData()
    pupilInput(missingAttendance, 'pupil-ada').daysOpened = null
    pupilInput(missingAttendance, 'pupil-ada').daysAttended = null

    const attendanceResult = evaluateLiveCause(
      { code: 'ATTENDANCE_MISSING', pupilId: 'pupil-ada' },
      missingAttendance,
    )
    expect(attendanceResult).toMatchObject({
      resolved: false,
      requiresAcademicAcceptance: false,
    })
    expect(attendanceResult.reason).toMatch(/attendance/i)

    const attendanceOptional = twoPupilData()
    attendanceOptional.settings!.attendanceRequired = false
    pupilInput(attendanceOptional, 'pupil-ada').daysOpened = null
    pupilInput(attendanceOptional, 'pupil-ada').daysAttended = null
    expect(
      evaluateLiveCause(
        { code: 'ATTENDANCE_MISSING', pupilId: 'pupil-ada' },
        attendanceOptional,
      ).resolved,
    ).toBe(true)

    const missingScore = twoPupilData()
    missingScore.scores = missingScore.scores.filter(
      (score) =>
        !(score.pupilId === 'pupil-ada' && score.subjectId === 'sub-math'),
    )
    const scoreResult = evaluateLiveCause(
      { code: 'RESULT_MISSING', pupilId: 'pupil-ada' },
      missingScore,
    )
    expect(scoreResult).toMatchObject({
      resolved: false,
      requiresAcademicAcceptance: false,
    })
    expect(scoreResult.reason).toMatch(/no saved score/i)

    for (const status of ['DRAFT', 'SUBMITTED', 'RETURNED']) {
      const unaccepted = twoPupilData()
      const submission = unaccepted.submissions.find(
        (item) => item.subjectId === 'sub-math',
      )!
      submission.status = status
      const result = evaluateLiveCause(
        { code: 'GENERATION_FAILED', pupilId: 'pupil-ada' },
        unaccepted,
      )
      expect(result).toMatchObject({
        resolved: false,
        requiresAcademicAcceptance: true,
      })
      expect(result.reason).toMatch(/not been accepted/i)
    }

    const missingSubmission = twoPupilData()
    missingSubmission.submissions = missingSubmission.submissions.filter(
      (submission) => submission.subjectId !== 'sub-math',
    )
    expect(
      evaluateLiveCause(
        { code: 'RESULT_NOT_ACCEPTED', pupilId: 'pupil-ada' },
        missingSubmission,
      ),
    ).toMatchObject({
      resolved: false,
      requiresAcademicAcceptance: true,
    })

    expect(
      evaluateLiveCause(
        { code: 'RESULT_NOT_ACCEPTED', pupilId: 'pupil-ada' },
        twoPupilData(),
      ).resolved,
    ).toBe(true)
  })

  it('validates calendar-date failures and permanent invalid-data states', () => {
    const closing = twoPupilData()
    closing.academicTerm.endsOn = 'not-a-date'
    const closingFailure = {
      code: 'REPORT_CLOSING_DATE_INVALID',
      pupilId: 'pupil-ada',
    }
    expect(evaluateLiveCause(closingFailure, closing).resolved).toBe(false)
    closing.academicTerm.endsOn = '2026-07-31'
    expect(evaluateLiveCause(closingFailure, closing).resolved).toBe(true)

    const reopening = twoPupilData()
    const reopeningFailure = {
      code: 'REPORT_REOPENING_DATE_MISSING',
      pupilId: 'pupil-ada',
    }
    reopening.nextTerm = null
    expect(evaluateLiveCause(reopeningFailure, reopening).resolved).toBe(false)
    reopening.nextTerm = {
      id: 'term-next',
      academicYearId: 'year-2',
      name: 'Term 1',
      sequence: 1,
      startsOn: '2026-07-01',
      endsOn: '2026-12-18',
    }
    expect(evaluateLiveCause(reopeningFailure, reopening).resolved).toBe(false)
    reopening.nextTerm.startsOn = '2026-09-15'
    expect(evaluateLiveCause(reopeningFailure, reopening).resolved).toBe(true)

    const invalidScore = twoPupilData()
    invalidScore.scores.find(
      (score) =>
        score.pupilId === 'pupil-ada' && score.subjectId === 'sub-math',
    )!.finalScore = 'not-a-number'
    expect(
      evaluateLiveCause(
        { code: 'SCORE_INVALID', pupilId: 'pupil-ada' },
        invalidScore,
      ).resolved,
    ).toBe(false)
    invalidScore.scores.find(
      (score) =>
        score.pupilId === 'pupil-ada' && score.subjectId === 'sub-math',
    )!.finalScore = '92.00'
    expect(
      evaluateLiveCause(
        { code: 'SCORE_INVALID', pupilId: 'pupil-ada' },
        invalidScore,
      ).resolved,
    ).toBe(true)

    const missingGrade = twoPupilData()
    missingGrade.scores.find(
      (score) =>
        score.pupilId === 'pupil-ada' && score.subjectId === 'sub-math',
    )!.finalScore = '150.00'
    expect(
      evaluateLiveCause(
        { code: 'GRADE_NOT_FOUND', pupilId: 'pupil-ada' },
        missingGrade,
      ).resolved,
    ).toBe(false)
  })

  it('never resolves permission or batch-level failures automatically and requires the pupil on roll', () => {
    const data = twoPupilData()
    const permission = evaluateLiveCause(
      { code: 'PERMISSION_DENIED', pupilId: 'pupil-ada' },
      data,
    )
    expect(permission).toMatchObject({
      resolved: false,
      requiresAcademicAcceptance: false,
    })
    expect(permission.reason).toMatch(/permission|authori[sz]ed/i)

    const batchLevel = evaluateLiveCause(
      { code: 'ATTENDANCE_MISSING', pupilId: null },
      data,
    )
    expect(batchLevel.resolved).toBe(false)
    expect(batchLevel.reason).toMatch(/batch-level/i)

    const missingPupil = evaluateLiveCause(
      { code: 'ATTENDANCE_MISSING', pupilId: 'pupil-ghost' },
      data,
    )
    expect(missingPupil.resolved).toBe(false)
    expect(missingPupil.reason).toMatch(/no longer on roll/i)
  })

  it('assesses classes A, B, C and D with states, backoff, caps and manual intervention', () => {
    const now = new Date('2026-12-18T10:00:00.000Z')
    const lastAttemptAt = new Date('2026-12-18T09:30:00.000Z')

    const classAWaiting = assessFailure(
      failureInput({ code: 'ATTENDANCE_MISSING' }),
      liveUnresolved(),
      now,
    )
    expect(classAWaiting).toMatchObject({
      failureClass: 'A',
      state: 'AWAITING_CORRECTION',
      eligibleForRetry: false,
      automaticRetryEligible: false,
    })

    const classAAcademic = assessFailure(
      failureInput({ code: 'RESULT_MISSING' }),
      liveUnresolved(true),
      now,
    )
    expect(classAAcademic).toMatchObject({
      state: 'AWAITING_ACADEMIC_ACCEPTANCE',
      requiresAcademicAcceptance: true,
      eligibleForRetry: false,
    })

    const classAReady = assessFailure(
      failureInput({ code: 'ATTENDANCE_MISSING' }),
      liveResolved,
      now,
    )
    expect(classAReady).toMatchObject({
      state: 'READY_FOR_RETRY',
      eligibleForRetry: true,
      automaticRetryEligible: true,
      nextAutomaticAttemptAt: null,
    })

    const classBBackoff = assessFailure(
      failureInput({
        code: 'GENERATION_FAILED',
        attemptCount: 1,
        lastAttemptAt: now,
      }),
      liveResolvedInfrastructure,
      now,
    )
    expect(classBBackoff).toMatchObject({
      failureClass: 'B',
      state: 'READY_FOR_RETRY',
      eligibleForRetry: true,
      automaticRetryEligible: false,
    })
    expect(classBBackoff.nextAutomaticAttemptAt).toEqual(
      new Date(now.getTime() + RECOVERY_BACKOFF_BASE_MS),
    )

    const classBDue = assessFailure(
      failureInput({
        code: 'GENERATION_FAILED',
        attemptCount: 1,
        lastAttemptAt: now,
      }),
      liveResolvedInfrastructure,
      new Date(now.getTime() + RECOVERY_BACKOFF_BASE_MS),
    )
    expect(classBDue).toMatchObject({
      state: 'READY_FOR_RETRY',
      automaticRetryEligible: true,
      nextAutomaticAttemptAt: null,
    })

    const classBSecond = assessFailure(
      failureInput({
        code: 'GENERATION_FAILED',
        attemptCount: 2,
        lastAttemptAt: now,
      }),
      liveResolvedInfrastructure,
      new Date(now.getTime() + RECOVERY_BACKOFF_BASE_MS * 2),
    )
    expect(classBSecond.automaticRetryEligible).toBe(true)

    const classBUnresolvedAcademic = assessFailure(
      failureInput({
        code: 'GENERATION_FAILED',
        attemptCount: 1,
        lastAttemptAt,
      }),
      liveUnresolved(true),
      now,
    )
    expect(classBUnresolvedAcademic).toMatchObject({
      state: 'AWAITING_ACADEMIC_ACCEPTANCE',
      eligibleForRetry: false,
      automaticRetryEligible: false,
    })

    const classBUnresolvedData = assessFailure(
      failureInput({
        code: 'GENERATION_FAILED',
        attemptCount: 1,
        lastAttemptAt,
      }),
      liveUnresolved(false),
      now,
    )
    expect(classBUnresolvedData).toMatchObject({
      state: 'AWAITING_CORRECTION',
      eligibleForRetry: false,
    })

    const classBCapped = assessFailure(
      failureInput({
        code: 'GENERATION_FAILED',
        attemptCount: RECOVERY_MAX_INFRASTRUCTURE_ATTEMPTS,
        lastAttemptAt,
      }),
      liveResolvedInfrastructure,
      now,
    )
    expect(classBCapped).toMatchObject({
      state: 'REQUIRES_MANUAL_INTERVENTION',
      eligibleForRetry: false,
      automaticRetryEligible: false,
    })
    expect(classBCapped.reason).toMatch(/retry limit/i)

    const classCManual = assessFailure(
      failureInput({ code: 'SCORE_INVALID' }),
      liveUnresolved(false),
      now,
    )
    expect(classCManual).toMatchObject({
      failureClass: 'C',
      state: 'REQUIRES_MANUAL_INTERVENTION',
      eligibleForRetry: false,
    })
    expect(classCManual.reason).toMatch(/correct the source data/i)

    const classCAcademic = assessFailure(
      failureInput({ code: 'RESULTS_INCOMPLETE' }),
      liveUnresolved(true),
      now,
    )
    expect(classCAcademic).toMatchObject({
      state: 'AWAITING_ACADEMIC_ACCEPTANCE',
      eligibleForRetry: false,
    })

    const classCReady = assessFailure(
      failureInput({ code: 'SCORE_INVALID' }),
      liveResolved,
      now,
    )
    expect(classCReady).toMatchObject({
      state: 'READY_FOR_RETRY',
      eligibleForRetry: true,
      automaticRetryEligible: true,
    })

    const classDAcademic = assessFailure(
      failureInput({ code: 'RESULT_NOT_ACCEPTED' }),
      liveUnresolved(true),
      now,
    )
    expect(classDAcademic).toMatchObject({
      failureClass: 'D',
      state: 'AWAITING_ACADEMIC_ACCEPTANCE',
      requiresAcademicAcceptance: true,
      eligibleForRetry: false,
    })

    const classDPermission = assessFailure(
      failureInput({ code: 'PERMISSION_DENIED' }),
      {
        resolved: false,
        requiresAcademicAcceptance: false,
        reason: 'Authorization was denied.',
      },
      now,
    )
    expect(classDPermission).toMatchObject({
      failureClass: 'D',
      state: 'REQUIRES_MANUAL_INTERVENTION',
      eligibleForRetry: false,
    })
    expect(classDPermission.reason).toMatch(/manual intervention/i)

    const batchLevel = assessFailure(
      failureInput({ code: 'ATTENDANCE_MISSING', pupilId: null }),
      liveResolved,
      now,
    )
    expect(batchLevel).toMatchObject({
      state: 'REQUIRES_MANUAL_INTERVENTION',
      eligibleForRetry: false,
      automaticRetryEligible: false,
    })
    expect(batchLevel.reason).toMatch(/batch-level/i)
  })

  it('counts assessments, overlays RUNNING batches and extracts eligible pupil ids', () => {
    const now = new Date('2026-12-18T10:00:00.000Z')
    const lastAttemptAt = new Date(now.getTime() + 60_000)
    const assessments = [
      assessFailure(
        failureInput({
          id: 'f-ready-a',
          pupilId: 'pupil-a',
          code: 'ATTENDANCE_MISSING',
        }),
        liveResolved,
        now,
      ),
      assessFailure(
        failureInput({
          id: 'f-ready-b',
          pupilId: 'pupil-b',
          code: 'GENERATION_FAILED',
          lastAttemptAt,
        }),
        liveResolvedInfrastructure,
        now,
      ),
      assessFailure(
        failureInput({
          id: 'f-waiting',
          pupilId: 'pupil-c',
          code: 'ATTENDANCE_MISSING',
        }),
        liveUnresolved(),
        now,
      ),
      assessFailure(
        failureInput({
          id: 'f-academic',
          pupilId: 'pupil-d',
          code: 'RESULT_NOT_ACCEPTED',
        }),
        liveUnresolved(true),
        now,
      ),
      assessFailure(
        failureInput({
          id: 'f-manual',
          pupilId: 'pupil-e',
          code: 'SCORE_INVALID',
        }),
        liveUnresolved(),
        now,
      ),
      assessFailure(
        failureInput({
          id: 'f-duplicate',
          pupilId: 'pupil-a',
          code: 'SCORE_INVALID',
        }),
        liveUnresolved(),
        now,
      ),
      assessFailure(
        failureInput({
          id: 'f-batch',
          pupilId: null,
          code: 'ATTENDANCE_MISSING',
        }),
        liveResolved,
        now,
      ),
    ]

    expect(countsForAssessments(assessments)).toEqual({
      activeFailures: 7,
      recoverable: 2,
      awaitingMissingInformation: 1,
      awaitingAcademicAcceptance: 1,
      requiresManualIntervention: 3,
      retryQueued: 0,
      processing: 0,
    })
    expect(eligiblePupilIdsFor(assessments)).toEqual(['pupil-a', 'pupil-b'])
    expect(automaticPupilIdsFor(assessments)).toEqual(['pupil-a'])

    const overlaid = applyBatchRunningOverlay(assessments)
    expect(overlaid[0]).toMatchObject({
      state: 'PROCESSING',
      eligibleForRetry: false,
      automaticRetryEligible: false,
      nextAutomaticAttemptAt: null,
    })
    expect(overlaid[1]).toMatchObject({
      state: 'PROCESSING',
      eligibleForRetry: false,
    })
    expect(overlaid[2]).toMatchObject({ state: 'AWAITING_CORRECTION' })
    expect(assessments[0]).toMatchObject({ state: 'READY_FOR_RETRY' })
    expect(countsForAssessments(overlaid)).toMatchObject({
      activeFailures: 7,
      recoverable: 0,
      processing: 2,
      awaitingMissingInformation: 1,
      awaitingAcademicAcceptance: 1,
      requiresManualIntervention: 3,
    })
  })
})

describe('report recovery service', () => {
  it('groups failures by school, year, term and batch with live counts and filters', async () => {
    const runtime = createReportRuntime({
      data: makeReportData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          throw new Error('transient render failure')
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })

    const created = await runtime.createRequest()
    const generated = await runtime.workflow.generate(
      runtime.platformActor,
      created.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(generated.batch.generationStatus).toBe('COMPLETED_WITH_FAILURES')
    const realBatchId = created.batch.id

    const seededSameGroup = await seedRuntimeReleaseRequest(runtime, {
      releaseStatus: 'APPROVED',
      batchStatus: 'COMPLETED_WITH_FAILURES',
      requestedPupilCount: 3,
      generatedCount: 2,
      failedCount: 1,
    })
    await runtime.repository.recordFailure(runtime.adminReportActor, {
      batchId: seededSameGroup.record.batch.id,
      academicYearId: runtime.data.academicYear.id,
      academicTermId: runtime.data.academicTerm.id,
      classId: runtime.data.class.id,
      pupilId: 'pupil-esi',
      pupilName: 'Esi Owusu',
      code: 'ATTENDANCE_MISSING',
      message: 'Attendance is missing.',
    })
    pupilInput(runtime.data, 'pupil-esi').daysOpened = null
    pupilInput(runtime.data, 'pupil-esi').daysAttended = null

    const otherData = secondSchoolData()
    runtime.repository.data.push(otherData)
    const otherSeed = await buildReleaseSeed(runtime.storage, {
      schoolId: 'school-2',
      academicYearId: 'year-2',
      academicTermId: 'term-2',
      classId: 'class-2',
      releaseStatus: 'APPROVED',
      batchStatus: 'COMPLETED_WITH_FAILURES',
      requestedPupilCount: 1,
      generatedCount: 0,
      failedCount: 1,
      includeInvoice: false,
      versionClassId: 'class-2',
      versionSchoolId: 'school-2',
    })
    runtime.releaseRepository.seed(otherSeed)
    runtime.repository.batches.set(otherSeed.record.batch.id, {
      ...otherSeed.record.batch,
    })
    const otherSchoolActor = {
      schoolId: 'school-2',
      userId: 'other-admin',
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN' as const,
    }
    await runtime.repository.recordFailure(otherSchoolActor, {
      batchId: otherSeed.record.batch.id,
      academicYearId: 'year-2',
      academicTermId: 'term-2',
      classId: 'class-2',
      pupilId: 'pupil-zane',
      pupilName: 'Zane Other',
      code: 'GENERATION_FAILED',
      message: 'Render failed on another school.',
    })
    const otherBatchId = otherSeed.record.batch.id

    const recovery = recoveryFor(runtime)
    const dashboard = await recovery.getDashboard()

    expect(dashboard.groups).toHaveLength(2)
    const homeGroup = dashboard.groups.find(
      (group) => group.key === 'school-1|year-1|term-1',
    )!
    const otherGroup = dashboard.groups.find(
      (group) => group.key === 'school-2|year-2|term-2',
    )!
    expect(homeGroup).toMatchObject({
      schoolId: 'school-1',
      schoolName: 'Green Valley Academy',
      academicYearName: '2025/2026',
      academicTermName: 'Term 3',
      counts: {
        activeFailures: 2,
        recoverable: 1,
        awaitingMissingInformation: 1,
        awaitingAcademicAcceptance: 0,
        requiresManualIntervention: 0,
      },
    })
    expect(homeGroup.batches.map((batch) => batch.batchId).sort()).toEqual(
      [realBatchId, seededSameGroup.record.batch.id].sort(),
    )
    const homeRealBatch = homeGroup.batches.find(
      (batch) => batch.batchId === realBatchId,
    )!
    expect(homeRealBatch).toMatchObject({
      schoolName: 'Green Valley Academy',
      className: 'Basic 6',
      batchStatus: 'COMPLETED_WITH_FAILURES',
      releaseStatus: 'APPROVED',
      requestedPupilCount: 3,
      generatedCount: 2,
      failedCount: 1,
      processingCount: 0,
      remainingCount: 0,
    })
    expect(homeRealBatch.lastActivityAt).toBeInstanceOf(Date)
    expect(homeRealBatch.eligiblePupilIds).toEqual(['pupil-kojo'])
    expect(homeRealBatch.assessments).toEqual([
      expect.objectContaining({
        pupilId: 'pupil-kojo',
        code: 'GENERATION_FAILED',
        failureClass: 'B',
        state: 'READY_FOR_RETRY',
        eligibleForRetry: true,
      }),
    ])
    const homeSeededBatch = homeGroup.batches.find(
      (batch) => batch.batchId === seededSameGroup.record.batch.id,
    )!
    expect(homeSeededBatch).toMatchObject({
      requestedPupilCount: 3,
      generatedCount: 2,
      failedCount: 1,
      remainingCount: 0,
      eligiblePupilIds: [],
      counts: { activeFailures: 1, awaitingMissingInformation: 1 },
    })
    expect(homeSeededBatch.assessments[0]).toMatchObject({
      pupilId: 'pupil-esi',
      code: 'ATTENDANCE_MISSING',
      failureClass: 'A',
      state: 'AWAITING_CORRECTION',
      eligibleForRetry: false,
    })

    expect(otherGroup).toMatchObject({
      schoolId: 'school-2',
      schoolName: 'Other Academy',
      academicYearName: '2026/2027',
      academicTermName: 'Term 1',
      counts: { activeFailures: 1, recoverable: 1 },
    })
    expect(otherGroup.batches).toHaveLength(1)
    expect(otherGroup.batches[0]).toMatchObject({
      batchId: otherBatchId,
      className: 'Basic 4',
      eligiblePupilIds: ['pupil-zane'],
    })

    expect(dashboard.totals).toEqual({
      activeFailures: 3,
      recoverable: 2,
      awaitingMissingInformation: 1,
      awaitingAcademicAcceptance: 0,
      requiresManualIntervention: 0,
      retryQueued: 0,
      processing: 0,
    })

    const bySchool = await recovery.getDashboard({ schoolId: 'school-2' })
    expect(bySchool.groups).toHaveLength(1)
    expect(bySchool.groups[0]!.key).toBe('school-2|year-2|term-2')
    expect(bySchool.totals.activeFailures).toBe(1)

    const byBatch = await recovery.getDashboard({
      batchId: seededSameGroup.record.batch.id,
    })
    expect(byBatch.groups).toHaveLength(1)
    expect(byBatch.groups[0]!.batches).toHaveLength(1)
    expect(byBatch.groups[0]!.batches[0]!.assessments).toHaveLength(1)
    expect(byBatch.groups[0]!.batches[0]!.assessments[0]!.pupilId).toBe(
      'pupil-esi',
    )

    const byPupil = await recovery.getDashboard({ pupilId: 'pupil-kojo' })
    expect(byPupil.groups).toHaveLength(1)
    expect(byPupil.groups[0]!.batches).toHaveLength(1)
    expect(byPupil.groups[0]!.batches[0]!.batchId).toBe(realBatchId)

    const byTerm = await recovery.getDashboard({
      academicYearId: 'year-2',
      academicTermId: 'term-2',
    })
    expect(byTerm.groups.map((group) => group.key)).toEqual([
      'school-2|year-2|term-2',
    ])

    const byClass = await recovery.getDashboard({ classId: 'class-2' })
    expect(byClass.groups.map((group) => group.key)).toEqual([
      'school-2|year-2|term-2',
    ])

    const crossSchool = await recovery.getDashboard({
      schoolId: 'school-1',
      pupilId: 'pupil-zane',
    })
    expect(crossSchool.groups).toEqual([])
    expect(crossSchool.totals).toEqual({
      activeFailures: 0,
      recoverable: 0,
      awaitingMissingInformation: 0,
      awaitingAcademicAcceptance: 0,
      requiresManualIntervention: 0,
      retryQueued: 0,
      processing: 0,
    })
  })

  it('retries only eligible failures, preserves successes and batch ids, then auto-releases the last eligible recovery', async () => {
    const attempts = new Map<string, number>()
    const calls: string[] = []
    const runtime = createReportRuntime({
      data: makeReportData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        const pupilId = snapshot.pupil.id
        const attempt = (attempts.get(pupilId) ?? 0) + 1
        attempts.set(pupilId, attempt)
        calls.push(pupilId)
        if (pupilId === 'pupil-kojo' && attempt === 1) {
          throw new Error('temporary render outage')
        }
        if (pupilId === 'pupil-esi' && attempt === 1) {
          throw new Error('initial render failure')
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    const generated = await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(generated.batch.generationStatus).toBe('COMPLETED_WITH_FAILURES')
    expect(generated.batch.generatedCount).toBe(1)
    expect(generated.batch.failedCount).toBe(2)
    expect(generated.batch.releaseStatus).toBe('APPROVED')

    const adaVersionEntry = [...runtime.repository.versions.entries()].find(
      ([, version]) =>
        [...runtime.repository.cards.values()].some(
          (card) =>
            card.id === version.reportCardId &&
            card.pupilId === 'pupil-ada',
        ),
    )!
    expect(adaVersionEntry).toBeDefined()
    const adaVersion = adaVersionEntry[1]

    // Esi's stored failure is a missing-attendance class A cause that is still
    // unresolved; her attendance days remain missing from live data.
    const esiFailure = runtime.repository.failures.find(
      (failure) => failure.pupilId === 'pupil-esi',
    )!
    esiFailure.code = 'ATTENDANCE_MISSING'
    esiFailure.message = 'Attendance is missing.'
    pupilInput(runtime.data, 'pupil-esi').daysOpened = null
    pupilInput(runtime.data, 'pupil-esi').daysAttended = null

    const recovery = recoveryFor(runtime)
    const dashboard = await recovery.getDashboard({ batchId })
    const summary = dashboard.groups[0]!.batches[0]!
    expect(summary.counts).toEqual({
      activeFailures: 2,
      recoverable: 1,
      awaitingMissingInformation: 1,
      awaitingAcademicAcceptance: 0,
      requiresManualIntervention: 0,
      retryQueued: 0,
      processing: 0,
    })
    expect(summary.eligiblePupilIds).toEqual(['pupil-kojo'])

    const outcome = await recovery.retryEligible(
      { userId: PLATFORM_USER_ID },
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(outcome).toMatchObject({
      outcome: 'CLAIMED',
      alreadyRunning: false,
      eligiblePupilIds: ['pupil-kojo'],
      claimedPupilIds: ['pupil-kojo'],
      skippedPupilIds: ['pupil-esi'],
    })
    expect(outcome.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED_WITH_FAILURES',
      releaseStatus: 'APPROVED',
      requestedPupilCount: 3,
      generatedCount: 2,
      failedCount: 1,
      progress: {
        status: 'PARTIALLY_FAILED',
        totalEligible: 3,
        generated: 2,
        failed: 1,
        remaining: 0,
        percentage: 100,
      },
    })
    expect(
      outcome.batch.failures.map((failure) => failure.pupilId),
    ).toEqual(['pupil-esi'])
    expect(attempts.get('pupil-kojo')).toBe(2)
    expect(attempts.get('pupil-esi')).toBe(1)
    expect(calls.filter((id) => id === 'pupil-ada')).toHaveLength(1)
    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.versions.get(adaVersionEntry[0])).toBe(
      adaVersion,
    )
    expect(runtime.storage.has(adaVersion.storageKey)).toBe(true)
    expect(
      runtime.repository.failures.find(
        (failure) => failure.pupilId === 'pupil-kojo',
      )?.clearedAt,
    ).toBeInstanceOf(Date)
    expect(
      runtime.repository.failures.find(
        (failure) => failure.pupilId === 'pupil-esi',
      )?.clearedAt,
    ).toBeNull()
    expect(runtime.releaseRepository.transitions).toHaveLength(0)
    const retryAudit = runtime.repository.audits.find(
      (audit) => audit.action === 'REPORT_RECOVERY_RETRY_QUEUED',
    )
    expect(retryAudit).toMatchObject({
      entityId: batchId,
      metadata: {
        eligiblePupilIds: ['pupil-kojo'],
        skippedPupilIds: ['pupil-esi'],
        source: 'PLATFORM_MANUAL',
      },
    })

    // A second click while only an unresolved missing-input failure remains is
    // rejected without rendering or changing the batch.
    const rejected = await expectHttpError(
      recovery.retryEligible(
        { userId: PLATFORM_USER_ID },
        batchId,
        runtime.platformReleaseAudit,
      ),
      409,
    )
    expect(rejected.message).toMatch(/no failed reports are eligible/i)
    expect(rejected.details).toMatchObject({
      counts: { awaitingMissingInformation: 1, recoverable: 0 },
    })
    expect(attempts.get('pupil-kojo')).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)

    // Correcting Esi's attendance makes the same original batch eligible again;
    // the last successful recovery finalizes and auto-releases it.
    pupilInput(runtime.data, 'pupil-esi').daysOpened = 60
    pupilInput(runtime.data, 'pupil-esi').daysAttended = 54
    const finalOutcome = await recovery.retryEligible(
      { userId: PLATFORM_USER_ID },
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(finalOutcome).toMatchObject({
      outcome: 'CLAIMED',
      eligiblePupilIds: ['pupil-esi'],
      claimedPupilIds: ['pupil-esi'],
      skippedPupilIds: [],
    })
    expect(finalOutcome.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED',
      releaseStatus: 'RELEASED',
      requestedPupilCount: 3,
      generatedCount: 3,
      failedCount: 0,
      failures: [],
      progress: {
        status: 'COMPLETED',
        totalEligible: 3,
        generated: 3,
        failed: 0,
        remaining: 0,
        percentage: 100,
      },
    })
    expect(runtime.repository.versions.size).toBe(3)
    expect(runtime.repository.versions.get(adaVersionEntry[0])).toBe(
      adaVersion
    )
    expect(attempts.get('pupil-ada')).toBe(1)
    expect(attempts.get('pupil-kojo')).toBe(2)
    expect(attempts.get('pupil-esi')).toBe(2)
    expect(
      runtime.releaseRepository.transitions.map((item) => item.action),
    ).toEqual(['REPORT_RELEASE_RELEASED'])
    expect(
      runtime.repository.failures.every(
        (failure) => failure.clearedAt !== null,
      ),
    ).toBe(true)
  })

  it('requires live academic acceptance for class B and class D failures and never retries drafts or rejected results', async () => {
    const attempts = new Map<string, number>()
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        const pupilId = snapshot.pupil.id
        const attempt = (attempts.get(pupilId) ?? 0) + 1
        attempts.set(pupilId, attempt)
        if (pupilId === 'pupil-kojo' && attempt === 1) {
          throw new Error('initial render failure')
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    const generated = await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(generated.batch.generationStatus).toBe('COMPLETED_WITH_FAILURES')
    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    const recovery = recoveryFor(runtime)
    const submission = runtime.data.submissions.find(
      (item) => item.subjectId === 'sub-math',
    )!

    for (const status of ['DRAFT', 'SUBMITTED']) {
      submission.status = status
      const dashboard = await recovery.getDashboard({ batchId })
      expect(
        dashboard.groups[0]!.batches[0]!.assessments[0],
      ).toMatchObject({
        pupilId: 'pupil-kojo',
        failureClass: 'B',
        state: 'AWAITING_ACADEMIC_ACCEPTANCE',
        requiresAcademicAcceptance: true,
        eligibleForRetry: false,
        automaticRetryEligible: false,
      })
      expect(dashboard.totals.awaitingAcademicAcceptance).toBe(1)
      expect(dashboard.totals.recoverable).toBe(0)

      const rejected = await expectHttpError(
        recovery.retryEligible(
          { userId: PLATFORM_USER_ID },
          batchId,
          runtime.platformReleaseAudit,
        ),
        409,
      )
      expect(rejected.details).toMatchObject({
        counts: { awaitingAcademicAcceptance: 1 },
      })
      expect(
        await recovery.onSourceDataChanged({
          schoolId: runtime.schoolId,
          pupilId: 'pupil-kojo',
        }),
      ).toMatchObject({ batchesQueued: 0, pupilsQueued: 0 })
      expect(
        await recovery.handleReconciliation({ now: new Date() }),
      ).toMatchObject({ batchesQueued: 0, pupilsQueued: 0 })
      expect(attempts.get('pupil-kojo')).toBe(1)
      expect(runtime.repository.versions.size).toBe(1)
    }

    // Class D academic-approval failure also waits for actual acceptance.
    failure.code = 'RESULT_NOT_ACCEPTED'
    failure.message = 'Result was not accepted.'
    submission.status = 'RETURNED'
    const returnedDashboard = await recovery.getDashboard({ batchId })
    expect(
      returnedDashboard.groups[0]!.batches[0]!.assessments[0],
    ).toMatchObject({
      failureClass: 'D',
      state: 'AWAITING_ACADEMIC_ACCEPTANCE',
      requiresAcademicAcceptance: true,
      eligibleForRetry: false,
    })
    await expectHttpError(
      recovery.retryEligible(
        { userId: PLATFORM_USER_ID },
        batchId,
        runtime.platformReleaseAudit,
      ),
      409,
    )
    expect(attempts.get('pupil-kojo')).toBe(1)

    submission.status = 'ACCEPTED'
    const acceptedDashboard = await recovery.getDashboard({ batchId })
    expect(
      acceptedDashboard.groups[0]!.batches[0]!.assessments[0],
    ).toMatchObject({
      failureClass: 'D',
      state: 'READY_FOR_RETRY',
      requiresAcademicAcceptance: false,
      eligibleForRetry: true,
      automaticRetryEligible: true,
    })
    const outcome = await recovery.retryEligible(
      { userId: PLATFORM_USER_ID },
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(outcome.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED',
      releaseStatus: 'RELEASED',
      generatedCount: 2,
      failedCount: 0,
    })
    expect(attempts.get('pupil-kojo')).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)
  })

  it('triggers automatic recovery after an authorised correction only when the live cause is resolved', async () => {
    let attemptsForKojo = 0
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          attemptsForKojo += 1
          if (attemptsForKojo === 1) {
            throw new Error('initial render failure')
          }
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    const generated = await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(generated.batch.generationStatus).toBe('COMPLETED_WITH_FAILURES')

    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    failure.code = 'ATTENDANCE_MISSING'
    failure.message = 'Attendance is missing.'
    pupilInput(runtime.data, 'pupil-kojo').daysOpened = null
    pupilInput(runtime.data, 'pupil-kojo').daysAttended = null

    const recovery = recoveryFor(runtime)

    // Another school cannot trigger or see this school's batch.
    expect(
      await recovery.onSourceDataChanged({
        schoolId: 'school-other',
        pupilId: 'pupil-kojo',
      }),
    ).toEqual({ batchesChecked: 0, batchesQueued: 0, pupilsQueued: 0 })

    // Saving while the required attendance is still missing does not retry.
    expect(
      await recovery.onSourceDataChanged({
        schoolId: runtime.schoolId,
        pupilId: 'pupil-kojo',
        reason: 'UNRELATED_SAVE',
      }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 0, pupilsQueued: 0 })
    expect(attemptsForKojo).toBe(1)
    expect(runtime.repository.versions.size).toBe(1)
    expect(
      runtime.repository.audits.some(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toBe(false)
    expect(
      runtime.repository.failures.find(
        (item) => item.pupilId === 'pupil-kojo',
      )?.clearedAt,
    ).toBeNull()

    pupilInput(runtime.data, 'pupil-kojo').daysOpened = 60
    pupilInput(runtime.data, 'pupil-kojo').daysAttended = 52
    const corrected = await recovery.onSourceDataChanged({
      schoolId: runtime.schoolId,
      pupilId: 'pupil-kojo',
      reason: 'ATTENDANCE_UPDATED',
    })
    expect(corrected).toEqual({
      batchesChecked: 1,
      batchesQueued: 1,
      pupilsQueued: 1,
    })
    expect(attemptsForKojo).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 2,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
    expect(
      runtime.repository.failures.find(
        (item) => item.pupilId === 'pupil-kojo',
      )?.clearedAt,
    ).toBeInstanceOf(Date)
    expect(
      runtime.repository.audits.find(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toMatchObject({
      entityId: batchId,
      metadata: {
        pupilIds: ['pupil-kojo'],
        reason: 'ATTENDANCE_UPDATED',
      },
    })
    expect(
      runtime.repository.audits.some(
        (audit) => audit.action === 'REPORT_RECOVERY_RETRY_QUEUED',
      ),
    ).toBe(false)
    expect(
      runtime.releaseRepository.transitions.map((item) => item.action),
    ).toEqual(['REPORT_RELEASE_RELEASED'])

    // The helper is safe and never throws when recovery is absent or failing.
    expect(
      await triggerReportRecovery(undefined, {
        schoolId: runtime.schoolId,
      }),
    ).toBeNull()
    expect(
      await triggerReportRecovery(recovery, {
        schoolId: runtime.schoolId,
      }),
    ).toEqual({ batchesChecked: 0, batchesQueued: 0, pupilsQueued: 0 })

    const original = runtime.repository.listActiveFailureCandidates
    runtime.repository.listActiveFailureCandidates = async () => {
      throw new Error('database unavailable')
    }
    expect(
      await recovery.onSourceDataChanged({ schoolId: runtime.schoolId }),
    ).toEqual({ batchesChecked: 0, batchesQueued: 0, pupilsQueued: 0 })
    runtime.repository.listActiveFailureCandidates = original
  })

  it('honours infrastructure backoff, records failed retries and reconciles once due', async () => {
    let kojoFails = true
    let kojoAttempts = 0
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoFails) {
            throw new Error(`render outage attempt ${kojoAttempts}`)
          }
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    const generated = await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(generated.batch.generationStatus).toBe('COMPLETED_WITH_FAILURES')
    expect(kojoAttempts).toBe(1)

    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    const base = new Date('2026-12-18T10:00:00.000Z')
    failure.code = 'GENERATION_FAILED'
    failure.attemptCount = 1
    failure.lastAttemptAt = base
    const recovery = recoveryFor(runtime, { clock: () => new Date(base) })

    // Before the 5 minute backoff expires no automatic retry is queued.
    expect(
      await recovery.handleReconciliation({
        now: new Date(base.getTime() + RECOVERY_BACKOFF_BASE_MS - 1),
      }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 0, pupilsQueued: 0 })
    expect(kojoAttempts).toBe(1)

    // At the due time the automatic retry runs, fails again, and records the
    // incremented attempt without releasing or hiding the failure.
    const firstDueAt = new Date(base.getTime() + RECOVERY_BACKOFF_BASE_MS)
    expect(
      await recovery.handleReconciliation({ now: firstDueAt }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 1, pupilsQueued: 1 })
    expect(kojoAttempts).toBe(2)
    expect(runtime.repository.versions.size).toBe(1)
    const afterFirstRetry = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    expect(afterFirstRetry).toMatchObject({
      attemptCount: 2,
      code: 'GENERATION_FAILED',
      clearedAt: null,
    })
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED_WITH_FAILURES',
      generatedCount: 1,
      failedCount: 1,
      releaseStatus: 'APPROVED',
    })
    expect(runtime.releaseRepository.transitions).toHaveLength(0)
    const dashboardAfterFailure = await recovery.getDashboard({ batchId })
    expect(
      dashboardAfterFailure.groups[0]!.batches[0]!.assessments[0],
    ).toMatchObject({
      state: 'READY_FOR_RETRY',
      attemptCount: 2,
      eligibleForRetry: true,
      automaticRetryEligible: false,
    })

    // The next automatic attempt waits the doubled 10 minute delay.
    afterFirstRetry.lastAttemptAt = firstDueAt
    expect(
      await recovery.handleReconciliation({
        now: new Date(firstDueAt.getTime() + RECOVERY_BACKOFF_BASE_MS * 2 - 1),
      }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 0, pupilsQueued: 0 })
    expect(kojoAttempts).toBe(2)

    kojoFails = false
    expect(
      await recovery.handleReconciliation({
        now: new Date(firstDueAt.getTime() + RECOVERY_BACKOFF_BASE_MS * 2),
      }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 1, pupilsQueued: 1 })
    expect(kojoAttempts).toBe(3)
    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 2,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toHaveLength(2)
    expect(
      runtime.releaseRepository.transitions.map((item) => item.action),
    ).toEqual(['REPORT_RELEASE_RELEASED'])
  })

  it('stops retrying infrastructure failures at the attempt cap and requires manual intervention', async () => {
    let kojoAttempts = 0
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoAttempts === 1) {
            throw new Error('render outage')
          }
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    failure.code = 'GENERATION_FAILED'
    failure.attemptCount = RECOVERY_MAX_INFRASTRUCTURE_ATTEMPTS
    failure.lastAttemptAt = new Date('2026-01-01T00:00:00.000Z')
    const recovery = recoveryFor(runtime)

    const dashboard = await recovery.getDashboard({ batchId })
    expect(dashboard.groups[0]!.batches[0]!.assessments[0]).toMatchObject({
      failureClass: 'B',
      state: 'REQUIRES_MANUAL_INTERVENTION',
      eligibleForRetry: false,
      automaticRetryEligible: false,
    })
    expect(dashboard.totals.requiresManualIntervention).toBe(1)
    expect(dashboard.totals.recoverable).toBe(0)

    const rejected = await expectHttpError(
      recovery.retryEligible(
        { userId: PLATFORM_USER_ID },
        batchId,
        runtime.platformReleaseAudit,
      ),
      409,
    )
    expect(rejected.message).toMatch(/no failed reports are eligible/i)
    expect(
      await recovery.handleReconciliation({ now: new Date() }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 0, pupilsQueued: 0 })
    expect(kojoAttempts).toBe(1)
    expect(runtime.repository.versions.size).toBe(1)
    expect(runtime.releaseRepository.transitions).toHaveLength(0)
  })

  it('does not retry permanent class C failures until the incorrect data is corrected', async () => {
    let kojoAttempts = 0
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoAttempts === 1) {
            throw new Error('initial render failure')
          }
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    failure.code = 'SCORE_INVALID'
    failure.message = 'Mathematics has a non-numeric accepted score.'
    const kojoMathScore = runtime.data.scores.find(
      (score) =>
        score.pupilId === 'pupil-kojo' && score.subjectId === 'sub-math',
    )!
    kojoMathScore.finalScore = 'invalid-score'
    const recovery = recoveryFor(runtime)

    const dashboard = await recovery.getDashboard({ batchId })
    expect(dashboard.groups[0]!.batches[0]!.assessments[0]).toMatchObject({
      failureClass: 'C',
      state: 'REQUIRES_MANUAL_INTERVENTION',
      eligibleForRetry: false,
      automaticRetryEligible: false,
    })
    await expectHttpError(
      recovery.retryEligible(
        { userId: PLATFORM_USER_ID },
        batchId,
        runtime.platformReleaseAudit,
      ),
      409,
    )
    expect(
      await recovery.onSourceDataChanged({
        schoolId: runtime.schoolId,
        pupilId: 'pupil-kojo',
      }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 0, pupilsQueued: 0 })
    expect(
      await recovery.handleReconciliation({ now: new Date() }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 0, pupilsQueued: 0 })
    expect(kojoAttempts).toBe(1)

    kojoMathScore.finalScore = '80.00'
    const correctedDashboard = await recovery.getDashboard({ batchId })
    expect(
      correctedDashboard.groups[0]!.batches[0]!.assessments[0],
    ).toMatchObject({
      failureClass: 'C',
      state: 'READY_FOR_RETRY',
      eligibleForRetry: true,
      automaticRetryEligible: true,
    })
    expect(
      await recovery.handleReconciliation({ now: new Date() }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 1, pupilsQueued: 1 })
    expect(kojoAttempts).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
      generatedCount: 2,
      failedCount: 0,
    })
  })

  it('prevents duplicate concurrent manual retries and returns the existing RUNNING state', async () => {
    let kojoAttempts = 0
    let releaseRender: (() => void) | null = null
    const renderGate = new Promise<void>((resolve) => {
      releaseRender = resolve
    })
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoAttempts === 1) {
            throw new Error('initial render failure')
          }
          await renderGate
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    const recovery = recoveryFor(runtime)

    const first = recovery.retryEligible(
      { userId: PLATFORM_USER_ID },
      batchId,
      runtime.platformReleaseAudit,
    )
    for (let index = 0; index < 200 && kojoAttempts < 2; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(kojoAttempts).toBe(2)

    const duplicate = await recovery.retryEligible(
      { userId: PLATFORM_USER_ID },
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(duplicate).toMatchObject({
      outcome: 'ALREADY_RUNNING',
      alreadyRunning: true,
      claimedPupilIds: [],
      eligiblePupilIds: [],
    })
    expect(duplicate.batch.generationStatus).toBe('RUNNING')

    releaseRender!()
    const finished = await first
    expect(finished.outcome).toBe('CLAIMED')
    expect(finished.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED',
      releaseStatus: 'RELEASED',
      generatedCount: 2,
      failedCount: 0,
    })
    expect(kojoAttempts).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_RETRY_QUEUED',
      ),
    ).toHaveLength(1)
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toHaveLength(0)
    expect(runtime.releaseRepository.transitions).toHaveLength(1)

    await expectHttpError(
      recovery.retryEligible(
        { userId: PLATFORM_USER_ID },
        batchId,
        runtime.platformReleaseAudit,
      ),
      409,
    )
  })

  it('deduplicates concurrent automatic recovery triggers', async () => {
    let kojoAttempts = 0
    let releaseRender: (() => void) | null = null
    const renderGate = new Promise<void>((resolve) => {
      releaseRender = resolve
    })
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoAttempts === 1) {
            throw new Error('initial render failure')
          }
          await renderGate
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    failure.code = 'ATTENDANCE_MISSING'
    const recovery = recoveryFor(runtime)

    const firstTrigger = recovery.onSourceDataChanged({
      schoolId: runtime.schoolId,
      pupilId: 'pupil-kojo',
      reason: 'CORRECTED',
    })
    for (let index = 0; index < 200 && kojoAttempts < 2; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(kojoAttempts).toBe(2)

    const duplicateTrigger = await recovery.onSourceDataChanged({
      schoolId: runtime.schoolId,
      pupilId: 'pupil-kojo',
      reason: 'CORRECTED_AGAIN',
    })
    expect(duplicateTrigger).toEqual({
      batchesChecked: 0,
      batchesQueued: 0,
      pupilsQueued: 0,
    })

    releaseRender!()
    expect(await firstTrigger).toEqual({
      batchesChecked: 1,
      batchesQueued: 1,
      pupilsQueued: 1,
    })
    expect(kojoAttempts).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toHaveLength(1)
    expect(
      runtime.repository.batches.get(batchId),
    ).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
    })
  })

  it('leaves a timed-out automatic retry RUNNING for durable worker continuation without a duplicate claim', async () => {
    let kojoAttempts = 0
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoAttempts === 1) {
            throw new Error('initial render failure')
          }
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    failure.code = 'ATTENDANCE_MISSING'
    const deadlineWorker = runtime.createWorker({
      concurrency: 1,
      batchSize: 10,
      timeBudgetMs: 1,
      leaseTtlMs: 60_000,
    })
    const recovery = recoveryFor(runtime, { worker: deadlineWorker })

    expect(
      await recovery.handleReconciliation({ now: new Date() }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 1, pupilsQueued: 1 })
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'RUNNING',
      releaseStatus: 'APPROVED',
    })
    expect(kojoAttempts).toBe(1)
    expect(runtime.repository.versions.size).toBe(1)

    const drained = await drainWorker(runtime.workerService, batchId)
    expect(drained.last).toMatchObject({
      completed: true,
      hasMore: false,
      status: 'COMPLETED',
      released: true,
    })
    expect(kojoAttempts).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 2,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toHaveLength(1)
  })

  it('resumes an automatically queued retry after a held worker lease is released', async () => {
    let kojoAttempts = 0
    const runtime = createReportRuntime({
      data: twoPupilData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoAttempts === 1) {
            throw new Error('initial render failure')
          }
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    failure.code = 'ATTENDANCE_MISSING'
    const recovery = recoveryFor(runtime)

    const leaseKey = reportBatchLeaseKey(batchId)
    expect(
      await runtime.leaseStore.acquire(leaseKey, 'other-worker', 60_000),
    ).toBe(true)

    expect(
      await recovery.handleReconciliation({ now: new Date() }),
    ).toEqual({ batchesChecked: 1, batchesQueued: 1, pupilsQueued: 1 })
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'RUNNING',
      releaseStatus: 'APPROVED',
    })
    expect(kojoAttempts).toBe(1)

    await runtime.leaseStore.release(leaseKey, 'other-worker')
    const resumed = await runtime.workerService.run({ batchId })
    expect(resumed.results[0]).toMatchObject({
      batchId,
      claimed: true,
      completed: true,
      released: true,
      status: 'COMPLETED',
    })
    expect(kojoAttempts).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
      generatedCount: 2,
      failedCount: 0,
    })
  })

  it('does not mark a retry successful until storage and stored PDF verification succeed', async () => {
    class TrackingStorage extends MemoryStorageAdapter {
      failNextKojoPut = false

      override async putObject(
        key: string,
        data: Buffer,
        contentType: string,
        options?: Parameters<MemoryStorageAdapter['putObject']>[3],
      ) {
        if (this.failNextKojoPut && key.includes('pupil-kojo')) {
          this.failNextKojoPut = false
          throw new Error('R2 upload failed')
        }
        return super.putObject(key, data, contentType, options)
      }
    }

    const storage = new TrackingStorage()
    let kojoAttempts = 0
    const runtime = createReportRuntime({
      data: twoPupilData(),
      storage,
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        if (snapshot.pupil.id === 'pupil-kojo') {
          kojoAttempts += 1
          if (kojoAttempts === 1) {
            throw new Error('initial render failure')
          }
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    const recovery = recoveryFor(runtime)

    storage.failNextKojoPut = true
    const failedRetry = await recovery.retryEligible(
      { userId: PLATFORM_USER_ID },
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(failedRetry.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED_WITH_FAILURES',
      releaseStatus: 'APPROVED',
      generatedCount: 1,
      failedCount: 1,
    })
    expect(kojoAttempts).toBe(2)
    expect(runtime.repository.versions.size).toBe(1)
    expect(runtime.releaseRepository.transitions).toHaveLength(0)
    const failedRow = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-kojo',
    )!
    expect(failedRow).toMatchObject({
      code: 'GENERATION_FAILED',
      stage: 'STORAGE',
      attemptCount: 2,
      clearedAt: null,
    })

    const succeededRetry = await recovery.retryEligible(
      { userId: PLATFORM_USER_ID },
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(succeededRetry.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED',
      releaseStatus: 'RELEASED',
      generatedCount: 2,
      failedCount: 0,
    })
    expect(kojoAttempts).toBe(3)
    expect(runtime.repository.versions.size).toBe(2)
    expect(
      [...runtime.repository.versions.values()].every((version) =>
        storage.has(version.storageKey),
      ),
    ).toBe(true)
    expect(
      runtime.releaseRepository.transitions.map((item) => item.action),
    ).toEqual(['REPORT_RELEASE_RELEASED'])
  })

  it.each(['standard', 'christmas'] as const)(
    'preserves the %s template through recovery and serves recovered PDF previews',
    async (template) => {
      const calls: Array<{
        pupilId: string
        template: string | undefined
      }> = []
      let kojoAttempts = 0
      const render = stubRenderPdf()
      const runtime = createReportRuntime({
        data: twoPupilData(),
        template,
        worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
        renderPdf: async (snapshot, assets, options) => {
          calls.push({
            pupilId: snapshot.pupil.id,
            template: options?.template,
          })
          if (snapshot.pupil.id === 'pupil-kojo') {
            kojoAttempts += 1
            if (kojoAttempts === 1) {
              throw new Error('initial render failure')
            }
          }
          return render(snapshot, assets, options)
        },
      })
      const created = await runtime.createRequest()
      const batchId = created.batch.id
      await runtime.workflow.generate(
        runtime.platformActor,
        batchId,
        runtime.platformReleaseAudit,
      )
      const recovery = recoveryFor(runtime)
      const outcome = await recovery.retryEligible(
        { userId: PLATFORM_USER_ID },
        batchId,
        runtime.platformReleaseAudit,
      )
      expect(outcome.batch).toMatchObject({
        id: batchId,
        generationStatus: 'COMPLETED',
        releaseStatus: 'RELEASED',
        reportCount: 2,
      })
      expect(calls).toHaveLength(3)
      expect(calls.every((call) => call.template === template)).toBe(true)
      expect(calls.map((call) => call.pupilId).sort()).toEqual([
        'pupil-ada',
        'pupil-kojo',
        'pupil-kojo',
      ])

      const storedVersions = [...runtime.repository.versions.values()].filter(
        (version) => version.batchId === batchId,
      )
      expect(storedVersions).toHaveLength(2)
      for (const version of storedVersions) {
        const bytes = await runtime.storage.getObject(version.storageKey)
        expect(bytes).not.toBeNull()
        expect(bytes!.subarray(0, 5).toString()).toBe('%PDF-')
      }
      const preview = await runtime.releaseService.previewPlatformVersion(
        batchId,
        outcome.batch.versions[0]!.id,
      )
      expect(preview.data.subarray(0, 5).toString()).toBe('%PDF-')
      expect(preview.fileName.endsWith('.pdf')).toBe(true)
    },
  )
})
