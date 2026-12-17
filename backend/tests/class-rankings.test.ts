import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { SESSION_COOKIE_NAME } from '../src/lib/cookies.js'
import { ReportService } from '../src/reports/service.js'
import type { ReportActor } from '../src/reports/repository.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import {
  registrationBody,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import {
  DEFAULT_PUPILS,
  DEFAULT_SUBJECTS,
  gradingSnapshot,
  makeReportData,
  policySnapshot,
  type FixturePupil,
} from './helpers/report-fixtures.js'

const admin: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-admin',
  membershipId: 'membership-admin',
  role: 'SCHOOL_ADMIN',
}

const classTeacher: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-class-teacher',
  membershipId: 'membership-class-teacher',
  role: 'CLASS_TEACHER',
}

const subjectTeacher: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-subject-teacher',
  membershipId: 'membership-subject-teacher',
  role: 'SUBJECT_TEACHER',
}

function setup(data: ReportGenerationData | ReportGenerationData[] = makeReportData()) {
  const items = Array.isArray(data) ? data : [data]
  const repository = new FakeReportRepository(items)
  const service = new ReportService({
    repository,
    storage: new MemoryStorageAdapter(),
  })
  const query = {
    academicYearId: 'year-1',
    academicTermId: 'term-1',
    classId: 'class-1',
  }
  return { service, repository, query, data: items[0]! }
}

function scores(
  math: string,
  english: string,
  science: string,
): Record<string, string> {
  return {
    'sub-math': math,
    'sub-english': english,
    'sub-science': science,
  }
}

describe('ReportService.getClassRankings', () => {
  it('returns the official class order, scores, averages and counts', async () => {
    const { service, query } = setup()

    const result = await service.getClassRankings(admin, query)

    expect(result.school).toEqual({ id: 'school-1', name: 'Green Valley Academy' })
    expect(result.class).toEqual({
      id: 'class-1',
      name: 'Basic 6',
      level: 'Primary 6',
    })
    expect(result.academicYear).toEqual({ id: 'year-1', name: '2025/2026' })
    expect(result.academicTerm).toEqual({
      id: 'term-1',
      name: 'Term 3',
      sequence: 3,
    })
    expect(result.rankingEnabled).toBe(true)
    expect(result.tiePolicy).toBe('COMPETITION')
    expect(result.onRoll).toBe(3)
    expect(result.eligibleCount).toBe(3)
    expect(result.rankedCount).toBe(3)
    expect(result.ineligibleCount).toBe(0)
    expect(result.classAverage).toBe('76.00')
    expect(result.lastUpdated).toBe('2026-07-01T00:00:00.000Z')
    expect(result.pupils.map((pupil) => pupil.fullName)).toEqual([
      'Ada Mensah Akosua',
      'Kojo Boateng',
      'Esi Owusu',
    ])
    expect(result.pupils.map((pupil) => pupil.position)).toEqual([1, 2, 3])
    expect(result.pupils.map((pupil) => pupil.total)).toEqual([
      '264.00',
      '240.00',
      '180.00',
    ])
    expect(result.pupils.map((pupil) => pupil.average)).toEqual([
      '88.00',
      '80.00',
      '60.00',
    ])
    expect(
      result.pupils.map((pupil) => ({
        admissionNumber: pupil.admissionNumber,
        eligible: pupil.eligible,
        failure: pupil.failure,
      })),
    ).toEqual([
      {
        admissionNumber: 'GVA/2026/001',
        eligible: true,
        failure: null,
      },
      {
        admissionNumber: 'GVA/2026/002',
        eligible: true,
        failure: null,
      },
      {
        admissionNumber: 'GVA/2026/003',
        eligible: true,
        failure: null,
      },
    ])
  })

  it('preserves each configured tie policy without recalculating scores', async () => {
    const pupils: FixturePupil[] = [
      {
        ...DEFAULT_PUPILS[0]!,
        id: 'pupil-a',
        firstName: 'Ama',
        lastName: 'Asare',
        admissionNumber: 'TIE/001',
        scores: scores('80.00', '80.00', '80.00'),
      },
      {
        ...DEFAULT_PUPILS[1]!,
        id: 'pupil-b',
        firstName: 'Bola',
        lastName: 'Bediako',
        admissionNumber: 'TIE/002',
        scores: scores('80.00', '80.00', '80.00'),
      },
      {
        ...DEFAULT_PUPILS[2]!,
        id: 'pupil-c',
        firstName: 'Chipo',
        lastName: 'Cole',
        admissionNumber: 'TIE/003',
        scores: scores('70.00', '70.00', '70.00'),
      },
    ]

    for (const [tiePolicy, expected] of [
      ['COMPETITION', [1, 1, 3]],
      ['DENSE', [1, 1, 2]],
      ['ORDINAL', [1, 2, 3]],
    ] as const) {
      const { service, query } = setup(
        makeReportData({ pupils, settings: { tiePolicy } }),
      )
      const result = await service.getClassRankings(admin, query)

      expect(result.tiePolicy).toBe(tiePolicy)
      expect(result.pupils.map((pupil) => pupil.pupilId)).toEqual([
        'pupil-a',
        'pupil-b',
        'pupil-c',
      ])
      expect(result.pupils.map((pupil) => pupil.position)).toEqual(expected)
      expect(result.rankedCount).toBe(3)
    }
  })

  it('lists ineligible pupils without invented position or scores', async () => {
    const data = makeReportData()
    data.scores = data.scores.filter(
      (score) =>
        !(score.pupilId === 'pupil-esi' && score.subjectId === 'sub-science'),
    )
    const { service, query } = setup(data)

    const result = await service.getClassRankings(admin, query)

    expect(result.rankingEnabled).toBe(true)
    expect(result.onRoll).toBe(3)
    expect(result.eligibleCount).toBe(2)
    expect(result.rankedCount).toBe(2)
    expect(result.ineligibleCount).toBe(1)
    expect(result.classAverage).toBe('84.00')
    expect(result.pupils.map((pupil) => pupil.fullName)).toEqual([
      'Ada Mensah Akosua',
      'Kojo Boateng',
      'Esi Owusu',
    ])
    expect(result.pupils.map((pupil) => pupil.position)).toEqual([1, 2, null])
    expect(result.pupils.map((pupil) => pupil.total)).toEqual([
      '264.00',
      '240.00',
      null,
    ])
    expect(result.pupils.map((pupil) => pupil.average)).toEqual([
      '88.00',
      '80.00',
      null,
    ])
    const ineligible = result.pupils[2]!
    expect(ineligible.eligible).toBe(false)
    expect(ineligible.failure?.code).toBe('RESULT_MISSING')
    expect(ineligible.failure?.message).toContain('Esi Owusu')
  })

  it('calculates rankings without report-card next-term calendar configuration', async () => {
    const cases = [
      {
        nextTerm: null,
        reportCode: 'REPORT_REOPENING_DATE_MISSING',
      },
      {
        nextTerm: {
          id: 'term-next-invalid',
          academicYearId: 'year-2',
          name: 'Term 1',
          sequence: 1,
          startsOn: '',
          endsOn: '',
        },
        reportCode: 'REPORT_REOPENING_DATE_INVALID',
      },
    ]

    for (const item of cases) {
      const { service, query } = setup(
        makeReportData({ nextTerm: item.nextTerm }),
      )
      const result = await service.getClassRankings(admin, query)

      expect(result.eligibleCount).toBe(3)
      expect(result.rankedCount).toBe(3)
      expect(result.ineligibleCount).toBe(0)
      expect(result.pupils.map((pupil) => pupil.position)).toEqual([1, 2, 3])
      expect(result.pupils.map((pupil) => pupil.total)).toEqual([
        '264.00',
        '240.00',
        '180.00',
      ])
      for (const pupil of result.pupils) {
        expect(pupil.eligible).toBe(true)
        expect(pupil.failure).toBeNull()
      }
      const serialized = JSON.stringify(result).toLowerCase()
      expect(serialized).not.toContain('reopening')
      expect(serialized).not.toContain('next academic term')
      expect(serialized).not.toContain('academic calendar')

      // Report-card eligibility and generation still enforce the calendar.
      const eligibility = await service.checkEligibility(admin, query)
      expect(eligibility.eligibleCount).toBe(0)
      expect(
        eligibility.pupils.every(
          (pupil) => pupil.failure?.code === item.reportCode,
        ),
      ).toBe(true)
    }
  })

  it('calculates rankings without attendance inputs while reports still require them', async () => {
    const missingAttendance = DEFAULT_PUPILS.map((pupil) =>
      pupil.id === 'pupil-kojo'
        ? { ...pupil, daysAttended: null }
        : pupil,
    )

    for (const attendanceRequired of [true, false]) {
      const { service, query } = setup(
        makeReportData({
          pupils: missingAttendance,
          settings: { attendanceRequired },
        }),
      )
      const result = await service.getClassRankings(admin, query)
      const ranked = result.pupils.find(
        (pupil) => pupil.pupilId === 'pupil-kojo',
      )!

      expect(ranked.eligible).toBe(true)
      expect(ranked.position).toBe(2)
      expect(ranked.total).toBe('240.00')
      expect(ranked.average).toBe('80.00')
      expect(ranked.failure).toBeNull()
      expect(result.eligibleCount).toBe(3)
      expect(result.ineligibleCount).toBe(0)
      expect(result.rankedCount).toBe(3)

      if (attendanceRequired) {
        const eligibility = await service.checkEligibility(admin, query)
        const reportBlocked = eligibility.pupils.find(
          (pupil) => pupil.pupilId === 'pupil-kojo',
        )!
        expect(reportBlocked.eligible).toBe(false)
        expect(reportBlocked.failure?.code).toBe('ATTENDANCE_MISSING')
      }
    }
  })

  it('does not let report print-scheme constraints block academic rankings', async () => {
    const submissions = DEFAULT_SUBJECTS.map((subject, index) => ({
      subjectId: subject.id,
      status: 'ACCEPTED',
      policySnapshot: policySnapshot(),
      gradingSnapshot:
        index === 2
          ? { ...gradingSnapshot(), id: 'scheme-2', name: 'Alternate scale' }
          : gradingSnapshot(),
      reviewedAt: new Date('2026-07-01T00:00:00.000Z'),
    }))
    const { service, query } = setup(makeReportData({ submissions }))

    const result = await service.getClassRankings(admin, query)

    expect(result.rankedCount).toBe(3)
    expect(result.pupils.map((pupil) => pupil.position)).toEqual([1, 2, 3])
    for (const pupil of result.pupils) {
      expect(pupil.eligible).toBe(true)
      expect(pupil.failure).toBeNull()
    }

    const eligibility = await service.checkEligibility(admin, query)
    expect(eligibility.eligibleCount).toBe(0)
    expect(
      eligibility.pupils.every(
        (pupil) => pupil.failure?.code === 'MIXED_GRADING_SCHEMES',
      ),
    ).toBe(true)
  })

  it('shows no rankings for classes without accepted scores or pupils', async () => {
    const unaccepted = DEFAULT_SUBJECTS.map((subject) => ({
      subjectId: subject.id,
      status: 'SUBMITTED',
      policySnapshot: policySnapshot(),
      gradingSnapshot: gradingSnapshot(),
      reviewedAt: null,
    }))
    const unacceptedSetup = setup(makeReportData({ submissions: unaccepted }))
    const unacceptedResult = await unacceptedSetup.service.getClassRankings(
      admin,
      unacceptedSetup.query,
    )
    expect(unacceptedResult.onRoll).toBe(3)
    expect(unacceptedResult.eligibleCount).toBe(0)
    expect(unacceptedResult.rankedCount).toBe(0)
    expect(unacceptedResult.ineligibleCount).toBe(3)
    expect(unacceptedResult.classAverage).toBeNull()
    for (const pupil of unacceptedResult.pupils) {
      expect(pupil.eligible).toBe(false)
      expect(pupil.position).toBeNull()
      expect(pupil.total).toBeNull()
      expect(pupil.average).toBeNull()
      expect(pupil.failure?.code).toBe('RESULT_NOT_ACCEPTED')
    }

    const noScores = setup(
      makeReportData({
        pupils: DEFAULT_PUPILS.map((pupil) => ({ ...pupil, scores: {} })),
      }),
    )
    const noScoresResult = await noScores.service.getClassRankings(
      admin,
      noScores.query,
    )
    expect(noScoresResult.onRoll).toBe(3)
    expect(noScoresResult.eligibleCount).toBe(0)
    expect(noScoresResult.rankedCount).toBe(0)
    expect(noScoresResult.ineligibleCount).toBe(3)
    expect(noScoresResult.classAverage).toBeNull()
    for (const pupil of noScoresResult.pupils) {
      expect(pupil.position).toBeNull()
      expect(pupil.total).toBeNull()
      expect(pupil.average).toBeNull()
      expect(pupil.failure?.code).toBe('RESULT_MISSING')
      expect(pupil.failure?.message).toContain(pupil.fullName.split(' ')[0])
    }

    const empty = setup(makeReportData({ pupils: [] }))
    const emptyResult = await empty.service.getClassRankings(
      admin,
      empty.query,
    )
    expect(emptyResult.onRoll).toBe(0)
    expect(emptyResult.pupils).toEqual([])
    expect(emptyResult.eligibleCount).toBe(0)
    expect(emptyResult.rankedCount).toBe(0)
    expect(emptyResult.ineligibleCount).toBe(0)
    expect(emptyResult.classAverage).toBeNull()
  })

  it('handles classes without configured subjects without inventing rankings', async () => {
    const { service, query } = setup(
      makeReportData({
        subjects: [],
        pupils: DEFAULT_PUPILS.map((pupil) => ({ ...pupil, scores: {} })),
      }),
    )

    const result = await service.getClassRankings(admin, query)

    expect(result.onRoll).toBe(3)
    expect(result.eligibleCount).toBe(0)
    expect(result.rankedCount).toBe(0)
    expect(result.ineligibleCount).toBe(3)
    expect(result.classAverage).toBeNull()
    for (const pupil of result.pupils) {
      expect(pupil.eligible).toBe(false)
      expect(pupil.position).toBeNull()
      expect(pupil.total).toBeNull()
      expect(pupil.average).toBeNull()
      expect(pupil.failure?.code).toBe('RESULTS_INCOMPLETE')
    }
  })

  it('ranks small, medium and larger classes with unique positions', async () => {
    for (const size of [2, 5, 8, 12]) {
      const pupils: FixturePupil[] = Array.from({ length: size }, (_, index) => {
        const score = String(100 - index * 2)
        return {
          id: `pupil-${index + 1}`,
          firstName: 'Pupil',
          lastName: String(index + 1).padStart(2, '0'),
          admissionNumber: `SIZE/${String(index + 1).padStart(2, '0')}`,
          scores: scores(score, score, score),
        }
      })
      const { service, query } = setup(makeReportData({ pupils }))
      const result = await service.getClassRankings(admin, query)

      expect(result.onRoll).toBe(size)
      expect(result.eligibleCount).toBe(size)
      expect(result.rankedCount).toBe(size)
      expect(result.ineligibleCount).toBe(0)
      expect(result.pupils.map((pupil) => pupil.position)).toEqual(
        Array.from({ length: size }, (_, index) => index + 1),
      )
      expect(result.pupils.map((pupil) => pupil.pupilId)).toEqual(
        Array.from({ length: size }, (_, index) => `pupil-${index + 1}`),
      )
    }
  })

  it('keeps neutral roster order and no positions when ranking is disabled', async () => {
    const { service, query } = setup(
      makeReportData({ settings: { rankingEnabled: false } }),
    )

    const result = await service.getClassRankings(admin, query)

    expect(result.rankingEnabled).toBe(false)
    expect(result.eligibleCount).toBe(3)
    expect(result.rankedCount).toBe(0)
    expect(result.ineligibleCount).toBe(0)
    expect(result.classAverage).toBe('76.00')
    expect(result.pupils.map((pupil) => pupil.pupilId)).toEqual([
      'pupil-ada',
      'pupil-kojo',
      'pupil-esi',
    ])
    for (const pupil of result.pupils) {
      expect(pupil.position).toBeNull()
      expect(pupil.total).not.toBeNull()
      expect(pupil.average).not.toBeNull()
      expect(pupil.eligible).toBe(true)
    }
  })

  it('keeps each read tied to the requested class, year and term', async () => {
    const first = makeReportData()
    const second = makeReportData({
      className: 'Basic 5',
      academicYearName: '2026/2027',
      academicTermName: 'Term 1',
    })
    second.academicYear.id = 'year-2'
    second.academicTerm.id = 'term-2'
    second.academicTerm.academicYearId = 'year-2'
    second.class.id = 'class-2'
    if (second.settings) {
      second.settings.academicYearId = 'year-2'
      second.settings.academicTermId = 'term-2'
    }
    for (const input of second.inputs) {
      input.academicYearId = 'year-2'
      input.academicTermId = 'term-2'
      input.classId = 'class-2'
    }
    const { service } = setup([first, second])

    const selected = await service.getClassRankings(admin, {
      academicYearId: 'year-2',
      academicTermId: 'term-2',
      classId: 'class-2',
    })
    expect(selected.class.name).toBe('Basic 5')
    expect(selected.academicYear.name).toBe('2026/2027')
    expect(selected.academicTerm.name).toBe('Term 1')
    expect(selected.pupils.map((pupil) => pupil.fullName)).toEqual([
      'Ada Mensah Akosua',
      'Kojo Boateng',
      'Esi Owusu',
    ])

    // No earlier/different term is substituted for an unavailable term.
    await expect(
      service.getClassRankings(admin, {
        academicYearId: 'year-1',
        academicTermId: 'term-2',
        classId: 'class-1',
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'No report data for this school, class and term',
    })
    await expect(
      service.getClassRankings(admin, {
        academicYearId: 'year-2',
        academicTermId: 'term-2',
        classId: 'class-1',
      }),
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('uses only the private authenticated photo URL and never exposes storage keys', async () => {
    const data = makeReportData()
    const updatedAt = new Date('2026-07-02T03:04:05.000Z')
    data.pupils[0]!.photoReference =
      'schools/school-1/pupils/pupil-ada/photo/private-file.jpg'
    data.pupils[0]!.photoUpdatedAt = updatedAt
    // A legacy reference without a timestamp cannot be cache-busted safely.
    data.pupils[1]!.photoReference =
      'schools/school-1/pupils/pupil-kojo/photo/legacy.jpg'
    data.pupils[2]!.photoReference = null
    const { service, query } = setup(data)

    const result = await service.getClassRankings(admin, query)

    expect(result.pupils[0]!.photoUrl).toBe(
      `/api/schools/school-1/pupils/pupil-ada/photo?v=${updatedAt.getTime()}`,
    )
    expect(result.pupils[1]!.photoUrl).toBeNull()
    expect(result.pupils[2]!.photoUrl).toBeNull()
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('private-file.jpg')
    expect(serialized).not.toContain('legacy.jpg')
    expect(serialized).not.toContain('"photoReference"')
  })

  it('reports the newest known settings, input or review timestamp', async () => {
    const data = makeReportData()
    data.submissions[1]!.reviewedAt = new Date('2026-07-05T12:34:56.789Z')
    const { service, query } = setup(data)

    const withReviews = await service.getClassRankings(admin, query)
    expect(withReviews.lastUpdated).toBe('2026-07-05T12:34:56.789Z')

    for (const submission of data.submissions) submission.reviewedAt = null
    for (const input of data.inputs) input.updatedAt = new Date('2026-07-03T00:00:00.000Z')
    if (data.settings) {
      data.settings.updatedAt = new Date('2026-07-04T00:00:00.000Z')
    }
    const fromSettings = await service.getClassRankings(admin, query)
    expect(fromSettings.lastUpdated).toBe('2026-07-04T00:00:00.000Z')

    if (data.settings) data.settings.updatedAt = new Date(NaN)
    for (const input of data.inputs) input.updatedAt = new Date(NaN)
    const unavailable = await service.getClassRankings(admin, query)
    expect(unavailable.lastUpdated).toBeNull()
  })

  it('enforces records-reader and class-assignment permissions', async () => {
    const { service, repository, query } = setup()

    await expect(
      service.getClassRankings(subjectTeacher, query),
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      service.getClassRankings(classTeacher, query),
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      service.getClassRankings(
        { ...admin, schoolId: 'school-2' },
        query,
      ),
    ).rejects.toMatchObject({ statusCode: 400 })

    repository.classTeacherAssignments.add(
      'school-1:membership-class-teacher:class-1',
    )
    const assigned = await service.getClassRankings(classTeacher, query)
    expect(assigned.class.name).toBe('Basic 6')

    repository.classTeacherAssignments.clear()
    repository.classTeacherAssignments.add(
      'school-1:membership-class-teacher:class-2',
    )
    await expect(
      service.getClassRankings(classTeacher, query),
    ).rejects.toMatchObject({ statusCode: 403 })
  })
})

interface HttpIds {
  yearId: string
  termId: string
  classId: string
  pupilIds: Record<string, string>
  subjectIds: Record<string, string>
}

function prepareHttpData(
  data: ReportGenerationData,
  schoolId: string,
): HttpIds {
  const yearId = randomUUID()
  const termId = randomUUID()
  const classId = randomUUID()
  const pupilIds: Record<string, string> = {}
  const subjectIds: Record<string, string> = {}

  data.school.id = schoolId
  data.academicYear.id = yearId
  data.academicTerm.id = termId
  data.academicTerm.academicYearId = yearId
  data.class.id = classId

  for (const subject of data.subjects) {
    const next = randomUUID()
    subjectIds[subject.id] = next
    subject.id = next
  }

  for (const pupil of data.pupils) {
    const next = randomUUID()
    pupilIds[pupil.id] = next
    pupil.id = next
  }

  for (const input of data.inputs) {
    input.schoolId = schoolId
    input.academicYearId = yearId
    input.academicTermId = termId
    input.classId = classId
    input.pupilId = pupilIds[input.pupilId] ?? input.pupilId
  }

  for (const score of data.scores) {
    score.pupilId = pupilIds[score.pupilId] ?? score.pupilId
    score.subjectId = subjectIds[score.subjectId] ?? score.subjectId
  }

  for (const submission of data.submissions) {
    submission.subjectId = subjectIds[submission.subjectId] ?? submission.subjectId
  }

  if (data.settings) {
    data.settings.schoolId = schoolId
    data.settings.academicYearId = yearId
    data.settings.academicTermId = termId
  }

  return { yearId, termId, classId, pupilIds, subjectIds }
}

describe('class rankings HTTP route', () => {
  let auth: FakeAuthRepository
  let reports: FakeReportRepository
  let storage: MemoryStorageAdapter
  let service: ReportService
  let app: ReturnType<typeof createApp>
  let adminAgent: ReturnType<typeof request.agent>
  let otherAgent: ReturnType<typeof request.agent>
  let schoolA: string
  let schoolB: string
  let ids: HttpIds
  let data: ReportGenerationData

  beforeEach(async () => {
    auth = new FakeAuthRepository()
    reports = new FakeReportRepository()
    storage = new MemoryStorageAdapter()
    service = new ReportService({ repository: reports, storage })
    app = createApp({
      authRepository: auth,
      reportRepository: reports,
      reportStorage: storage,
      reportService: service,
    })
    adminAgent = request.agent(app)
    otherAgent = request.agent(app)

    const registrationA = await adminAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Green Valley Academy',
          email: 'admin-a@example.com',
        }),
      )
    const registrationB = await otherAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Blue Ridge College',
          email: 'admin-b@example.com',
        }),
      )

    schoolA = registrationA.body.data.school.id
    schoolB = registrationB.body.data.school.id
    data = makeReportData()
    const photoUpdatedAt = new Date('2026-07-02T03:04:05.000Z')
    data.pupils[0]!.photoReference =
      'schools/private/pupils/pupil-ada/photo/hidden.jpg'
    data.pupils[0]!.photoUpdatedAt = photoUpdatedAt
    ids = prepareHttpData(data, schoolA)
    reports.data.push(data)
  })

  async function issueTeacher(role: 'CLASS_TEACHER' | 'SUBJECT_TEACHER') {
    const user = await auth.createUser({
      email: `${role.toLowerCase()}-${randomUUID()}@example.com`,
      password: TEST_PASSWORD,
      firstName: 'Test',
      lastName: 'Teacher',
    })
    const membershipId = await auth.addMembership(user.id, schoolA, role)
    const token = await auth.issueSessionFor(user.id)
    return { user, membershipId, token }
  }

  function rankingsPath(query: {
    academicYearId: string
    academicTermId: string
    classId: string
  }) {
    const params = new URLSearchParams(query)
    return `/api/schools/${schoolA}/reports/class-rankings?${params.toString()}`
  }

  const validQuery = () => ({
    academicYearId: ids.yearId,
    academicTermId: ids.termId,
    classId: ids.classId,
  })

  it('serves official rankings to a school administrator with private caching', async () => {
    const response = await adminAgent.get(rankingsPath(validQuery()))

    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('private, no-store')
    const rankings = response.body.data.rankings
    expect(rankings.class.name).toBe('Basic 6')
    expect(rankings.rankingEnabled).toBe(true)
    expect(rankings.onRoll).toBe(3)
    expect(rankings.eligibleCount).toBe(3)
    expect(rankings.rankedCount).toBe(3)
    expect(rankings.ineligibleCount).toBe(0)
    expect(rankings.classAverage).toBe('76.00')
    expect(rankings.lastUpdated).toBe('2026-07-01T00:00:00.000Z')
    expect(rankings.pupils.map((pupil: { fullName: string }) => pupil.fullName)).toEqual([
      'Ada Mensah Akosua',
      'Kojo Boateng',
      'Esi Owusu',
    ])
    expect(rankings.pupils.map((pupil: { position: number | null }) => pupil.position)).toEqual([
      1, 2, 3,
    ])
    expect(rankings.pupils.map((pupil: { total: string | null }) => pupil.total)).toEqual([
      '264.00',
      '240.00',
      '180.00',
    ])
    expect(
      rankings.pupils.map((pupil: { average: string | null }) => pupil.average),
    ).toEqual(['88.00', '80.00', '60.00'])
    expect(rankings.pupils[0].photoUrl).toBe(
      `/api/schools/${schoolA}/pupils/${ids.pupilIds['pupil-ada']}/photo?v=${data.pupils[0]!.photoUpdatedAt!.getTime()}`,
    )
    expect(JSON.stringify(response.body)).not.toContain('hidden.jpg')
    expect(JSON.stringify(response.body)).not.toContain('schools/private')
  })

  it('requires authentication and rejects subject teachers', async () => {
    const anonymous = await request(app).get(rankingsPath(validQuery()))
    expect(anonymous.status).toBe(401)

    const teacher = await issueTeacher('SUBJECT_TEACHER')
    reports.subjectTeacherAssignments.add(
      `${schoolA}:${teacher.membershipId}:${ids.classId}`,
    )
    const denied = await request(app)
      .get(rankingsPath(validQuery()))
      .set('Cookie', `${SESSION_COOKIE_NAME}=${teacher.token}`)
    expect(denied.status).toBe(403)
  })

  it('limits class teachers to their assigned class', async () => {
    const teacher = await issueTeacher('CLASS_TEACHER')
    const unassigned = await request(app)
      .get(rankingsPath(validQuery()))
      .set('Cookie', `${SESSION_COOKIE_NAME}=${teacher.token}`)
    expect(unassigned.status).toBe(403)

    reports.classTeacherAssignments.add(
      `${schoolA}:${teacher.membershipId}:${ids.classId}`,
    )
    const assigned = await request(app)
      .get(rankingsPath(validQuery()))
      .set('Cookie', `${SESSION_COOKIE_NAME}=${teacher.token}`)
    expect(assigned.status).toBe(200)
    expect(assigned.headers['cache-control']).toBe('private, no-store')
    expect(assigned.body.data.rankings.class.name).toBe('Basic 6')
    expect(assigned.body.data.rankings.pupils).toHaveLength(3)
  })

  it('returns official positions over HTTP even when the next term is not configured', async () => {
    data.nextTerm = null
    const response = await adminAgent.get(rankingsPath(validQuery()))

    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('private, no-store')
    const rankings = response.body.data.rankings
    expect(rankings.rankedCount).toBe(3)
    expect(rankings.ineligibleCount).toBe(0)
    expect(
      rankings.pupils.map((pupil: { position: number | null }) => pupil.position),
    ).toEqual([1, 2, 3])
    expect(JSON.stringify(response.body).toLowerCase()).not.toContain(
      'reopening',
    )
  })

  it('blocks cross-school reads and validates the query', async () => {
    const crossSchool = await otherAgent.get(rankingsPath(validQuery()))
    expect(crossSchool.status).toBe(403)

    const missingTerm = await adminAgent.get(
      rankingsPath({
        academicYearId: ids.yearId,
        academicTermId: randomUUID(),
        classId: ids.classId,
      }),
    )
    expect(missingTerm.status).toBe(400)

    const invalid = await adminAgent.get(
      rankingsPath({
        academicYearId: 'not-a-uuid',
        academicTermId: ids.termId,
        classId: ids.classId,
      }),
    )
    expect(invalid.status).toBe(400)

    expect(schoolB).not.toBe(schoolA)
  })
})
