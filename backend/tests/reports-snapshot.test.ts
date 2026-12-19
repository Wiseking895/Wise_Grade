import { describe, expect, it } from 'vitest'
import {
  DRAFT_LABEL,
  buildReportSet,
  parseGradingSnapshot,
  parsePolicySnapshot,
  subjectWeights,
} from '../src/reports/snapshot.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import {
  DEFAULT_PUPILS,
  DEFAULT_SUBJECTS,
  makeReportData,
} from './helpers/report-fixtures.js'

function snapshotFor(data: ReportGenerationData, pupilId = 'pupil-ada') {
  const built = buildReportSet(data)
  const build = built.builds.find((item) => item.pupil.id === pupilId)

  if (!build) {
    throw new Error(`Missing fixture pupil ${pupilId}`)
  }

  return build
}

describe('report snapshot generation', () => {
  it('builds an eligible immutable snapshot from accepted results', () => {
    const built = buildReportSet(makeReportData())
    const snapshot = built.builds[0]!.snapshot!

    expect(built.eligibleCount).toBe(3)
    expect(snapshot.draft).toBe(true)
    expect(snapshot.draftLabel).toBe(DRAFT_LABEL)
    expect(snapshot.school.name).toBe('Green Valley Academy')
    expect(snapshot.pupil.fullName).toBe('Ada Mensah Akosua')
    expect(snapshot.academic.subjects).toHaveLength(3)
    expect(snapshot.academic.subjects.map((row) => row.name)).toEqual([
      'Mathematics',
      'English Language',
      'Integrated Science',
    ])
    expect(snapshot.academic.subjects[0]).toMatchObject({
      classScore: '46.00',
      examScore: '46.00',
      totalScore: '92.00',
      grade: 'A',
      remark: 'HP',
      subjectPosition: 1,
      weights: { sba: '50.00', exam: '50.00', total: '100.00' },
    })
    expect(snapshot.academic.total).toBe('264.00')
    expect(snapshot.academic.average).toBe('88.00')
    expect(snapshot.academic.examTotal).toBe('132.00')
    expect(snapshot.academic.aggregate.display).toBe('264.00')
    expect(snapshot.document.classPositionDisplay).toBe('1')
    expect(snapshot.document.numberOnRoll).toBe(3)
    expect(snapshot.attendance.display).toBe('58/60')
  })

  it('preserves the configured subject order', () => {
    const subjects = [
      ...DEFAULT_SUBJECTS,
      { id: 'sub-ict', name: 'Information Technology', sortOrder: -1 },
    ]
    const built = buildReportSet(makeReportData({ subjects }))

    expect(built.subjects.map((subject) => subject.name)).toEqual([
      'Information Technology',
      'Mathematics',
      'English Language',
      'Integrated Science',
    ])
  })

  it('uses per-subject assessment weights without misrepresenting scores', () => {
    const subjects = DEFAULT_SUBJECTS.map((subject) =>
      subject.id === 'sub-math'
        ? { ...subject, sbaWeight: '40.00', examWeight: '60.00' }
        : subject,
    )
    const snapshot = snapshotFor(makeReportData({ subjects })).snapshot!

    expect(snapshot.academic.mixedSubjectWeights).toBe(true)
    expect(snapshot.academic.sbaWeight).toBe('MIXED')
    expect(snapshot.academic.examWeight).toBe('MIXED')
    expect(snapshot.academic.subjects[0]!.weights).toEqual({
      sba: '40.00',
      exam: '60.00',
      total: '100.00',
    })
    expect(snapshot.academic.subjects[1]!.weights).not.toBeNull()
    expect(snapshot.academic.subjects[1]!.weights!.sba).toBe('50.00')
  })

  it('summarizes the grouped standard policy as 30% SBA and 70% examination', () => {
    const summary = subjectWeights({
      id: 'standard',
      name: 'Wise Grade Standard Assessment Policy',
      version: 1,
      calculationMode: 'GROUPED_SBA',
      isDefault: true,
      components: [
        {
          key: 'individual-test',
          name: 'Individual Test',
          category: 'SBA',
          maximumScore: '15.00',
          weightPercent: '7.50',
          sortOrder: 0,
        },
        {
          key: 'group-work',
          name: 'Group Work',
          category: 'SBA',
          maximumScore: '15.00',
          weightPercent: '7.50',
          sortOrder: 1,
        },
        {
          key: 'class-test',
          name: 'Class Test',
          category: 'SBA',
          maximumScore: '15.00',
          weightPercent: '7.50',
          sortOrder: 2,
        },
        {
          key: 'project',
          name: 'Project',
          category: 'SBA',
          maximumScore: '15.00',
          weightPercent: '7.50',
          sortOrder: 3,
        },
        {
          key: 'examination',
          name: 'Examination',
          category: 'EXAM',
          maximumScore: '100.00',
          weightPercent: '70.00',
          sortOrder: 4,
        },
      ],
    })

    expect(summary).toEqual({
      sba: '30.00',
      exam: '70.00',
      total: '100.00',
    })
  })

  it('classifies early-years subjects with Gold/Silver/Bronze in grade and remark', () => {
    const data = makeReportData({ className: 'Creche' })
    const snapshot = snapshotFor(data).snapshot!

    expect(snapshot.academic.earlyYears).toBe(true)
    expect(snapshot.academic.grading.name).toBe(
      'Early Years Performance Scale',
    )
    expect(
      snapshot.academic.grading.bands.map((band) => band.gradeLabel),
    ).toEqual(['G', 'S', 'B'])
    expect(snapshot.academic.subjects.map((row) => row.grade)).toEqual([
      'G',
      'G',
      'G',
    ])
    expect(snapshot.academic.subjects.map((row) => row.remark)).toEqual([
      'Gold (G)',
      'Gold (G)',
      'Gold (G)',
    ])

    const esi = snapshotFor(data, 'pupil-esi').snapshot!
    expect(esi.academic.subjects.map((row) => row.grade)).toEqual([
      'S',
      'S',
      'B',
    ])
    expect(esi.academic.subjects.map((row) => row.remark)).toEqual([
      'Silver (S)',
      'Silver (S)',
      'Bronze (B)',
    ])
  })

  it('preserves the stored early-years classification in historical snapshots', () => {
    const data = makeReportData({ className: 'Creche' })
    const score = data.scores.find(
      (item) => item.pupilId === 'pupil-ada' && item.subjectId === 'sub-math',
    )!

    // A historical report keeps the accepted Gold classification even if the
    // numeric score alone would now fall into another band.
    score.finalScore = '50.00'
    score.gradeLabel = 'G'
    score.gradeRemark = 'Gold'

    const snapshot = snapshotFor(data).snapshot!
    const math = snapshot.academic.subjects.find(
      (row) => row.subjectId === 'sub-math',
    )
    expect(math?.grade).toBe('G')
    expect(math?.remark).toBe('Gold (G)')
  })

  it('uses NaCCA CCP levels in Basic School remarks while keeping school grades', () => {
    const snapshot = snapshotFor(makeReportData()).snapshot!

    // Ada scores 92, 88 and 84: Highly Proficient in every subject.
    expect(snapshot.academic.subjects.map((row) => row.remark)).toEqual([
      'HP',
      'HP',
      'HP',
    ])
    // The school's configured grade is untouched.
    expect(snapshot.academic.subjects.map((row) => row.grade)).toEqual([
      'A',
      'A',
      'A',
    ])
    expect(snapshot.academic.aggregate.display).toBe('264.00')
    expect(snapshot.academic.average).toBe('88.00')

    const esi = snapshotFor(makeReportData(), 'pupil-esi').snapshot!
    // 70 -> Proficient, 60 -> Approaching Proficiency, 50 -> Developing.
    expect(esi.academic.subjects.map((row) => row.remark)).toEqual([
      'P',
      'AP',
      'D',
    ])
    expect(esi.academic.subjects.map((row) => row.grade)).toEqual([
      'B',
      'C',
      'D',
    ])
  })

  it('derives the NaCCA stage from the structured class level, not its name', () => {
    const snapshot = snapshotFor(
      makeReportData({ className: 'Primary Six', classLevel: 'Primary 6' }),
    ).snapshot!

    expect(snapshot.academic.subjects[0]!.remark).toBe('HP')
  })

  it('keeps the preschool grading and descriptors for Kindergarten classes', () => {
    const snapshot = snapshotFor(
      makeReportData({ className: 'KG 2', classLevel: 'Kindergarten' }),
    ).snapshot!

    expect(snapshot.academic.earlyYears).toBe(true)
    expect(snapshot.academic.subjects.map((row) => row.remark)).toEqual([
      'Gold (G)',
      'Gold (G)',
      'Gold (G)',
    ])
  })

  it('renders a placeholder subject without inventing marks, totals or positions when a score is missing', () => {
    const data = makeReportData({
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          scores: { 'sub-math': '92.00', 'sub-english': '88.00' },
        },
      ],
    })
    const build = snapshotFor(data)

    expect(build.eligible).toBe(true)
    expect(build.failure).toBeNull()
    const snapshot = build.snapshot!
    const science = snapshot.academic.subjects.find(
      (row) => row.subjectId === 'sub-science',
    )!
    expect(science).toMatchObject({
      classScore: null,
      examScore: null,
      totalScore: null,
      subjectPosition: null,
      grade: null,
      remark: null,
    })
    // A partial accepted set is never summed or positioned as if complete.
    expect(snapshot.academic.total).toBeNull()
    expect(snapshot.academic.average).toBeNull()
    expect(snapshot.academic.examTotal).toBeNull()
    expect(snapshot.academic.aggregate.display).toBe('N/A')
    expect(snapshot.document.classPosition).toBeNull()
    expect(snapshot.document.classPositionDisplay).toBe('N/A')
  })

  it('treats an explicit zero as a complete score', () => {
    const data = makeReportData({
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          scores: { 'sub-math': '0.00', 'sub-english': '88.00', 'sub-science': '84.00' },
        },
      ],
    })
    const build = snapshotFor(data)

    expect(build.eligible).toBe(true)
    expect(build.snapshot!.academic.subjects[0]!.totalScore).toBe('0.00')
    expect(build.snapshot!.academic.subjects[0]!.grade).toBe('F')
  })

  it('uses the stored grading scale when a stored grade label contradicts it', () => {
    const data = makeReportData()
    data.scores[0] = { ...data.scores[0]!, gradeLabel: 'Z' }
    const build = snapshotFor(data)

    expect(build.eligible).toBe(true)
    expect(build.failure).toBeNull()
    expect(build.snapshot!.academic.subjects[0]).toMatchObject({
      totalScore: '92.00',
      grade: 'A',
    })
  })

  it('renders a placeholder when a subject submission is not accepted', () => {
    const data = makeReportData()
    data.submissions[1] = { ...data.submissions[1]!, status: 'SUBMITTED' }
    const build = snapshotFor(data)

    expect(build.eligible).toBe(true)
    expect(build.failure).toBeNull()
    const snapshot = build.snapshot!
    const english = snapshot.academic.subjects.find(
      (row) => row.subjectId === 'sub-english',
    )!
    expect(english).toMatchObject({
      classScore: null,
      examScore: null,
      totalScore: null,
      grade: null,
      remark: null,
      weights: null,
      policyId: null,
      gradingSchemeId: null,
    })
    expect(snapshot.academic.total).toBeNull()
    expect(snapshot.academic.average).toBeNull()
    expect(snapshot.academic.aggregate.display).toBe('N/A')
    expect(snapshot.source.acceptedSubmissions).toBe(2)
  })

  it('tolerates missing attendance as N/A but rejects contradictory bounds', () => {
    const missing = makeReportData({
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          daysOpened: null,
          daysAttended: null,
        },
      ],
    })
    const missingBuild = snapshotFor(missing)
    expect(missingBuild.eligible).toBe(true)
    expect(missingBuild.failure).toBeNull()
    expect(missingBuild.snapshot!.attendance).toMatchObject({
      daysOpened: null,
      daysAttended: null,
      display: 'N/A',
      complete: false,
    })
    expect(missingBuild.snapshot!.academic.total).toBe('264.00')

    const invalid = makeReportData({
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          daysOpened: 40,
          daysAttended: 41,
        },
      ],
    })
    const invalidBuild = snapshotFor(invalid)
    expect(invalidBuild.eligible).toBe(false)
    expect(invalidBuild.failure?.code).toBe('ATTENDANCE_INVALID')
    expect(invalidBuild.snapshot).toBeNull()

    const optional = makeReportData({
      settings: { attendanceRequired: false },
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          daysOpened: null,
          daysAttended: null,
        },
      ],
    })
    const optionalBuild = snapshotFor(optional)
    expect(optionalBuild.eligible).toBe(true)
    expect(optionalBuild.snapshot!.attendance.display).toBe('N/A')
  })

  it('handles competition, dense and ordinal ties deterministically', () => {
    const tiedPupils = [
      {
        ...DEFAULT_PUPILS[0]!,
        id: 'pupil-a',
        firstName: 'Ama',
        lastName: 'Asare',
        scores: { 'sub-math': '80.00', 'sub-english': '80.00', 'sub-science': '80.00' },
      },
      {
        ...DEFAULT_PUPILS[1]!,
        id: 'pupil-b',
        firstName: 'Bola',
        lastName: 'Bediako',
        scores: { 'sub-math': '80.00', 'sub-english': '80.00', 'sub-science': '80.00' },
      },
      {
        ...DEFAULT_PUPILS[2]!,
        id: 'pupil-c',
        firstName: 'Chipo',
        lastName: 'Cole',
        scores: { 'sub-math': '70.00', 'sub-english': '70.00', 'sub-science': '70.00' },
      },
    ]

    const competition = buildReportSet(
      makeReportData({ pupils: tiedPupils, settings: { tiePolicy: 'COMPETITION' } }),
    )
    expect(competition.builds.map((item) => item.snapshot!.document.classPosition)).toEqual([
      1, 1, 3,
    ])

    const dense = buildReportSet(
      makeReportData({ pupils: tiedPupils, settings: { tiePolicy: 'DENSE' } }),
    )
    expect(dense.builds.map((item) => item.snapshot!.document.classPosition)).toEqual([
      1, 1, 2,
    ])

    const ordinal = buildReportSet(
      makeReportData({ pupils: tiedPupils, settings: { tiePolicy: 'ORDINAL' } }),
    )
    expect(ordinal.builds.map((item) => item.snapshot!.document.classPosition)).toEqual([
      1, 2, 3,
    ])
  })

  it('ranks subject positions across the class with the configured tie policy', () => {
    const pupils = [
      { ...DEFAULT_PUPILS[0]!, id: 'pupil-a', scores: { 'sub-math': '90.00', 'sub-english': '70.00', 'sub-science': '60.00' } },
      { ...DEFAULT_PUPILS[1]!, id: 'pupil-b', scores: { 'sub-math': '80.00', 'sub-english': '80.00', 'sub-science': '60.00' } },
      { ...DEFAULT_PUPILS[2]!, id: 'pupil-c', scores: { 'sub-math': '80.00', 'sub-english': '60.00', 'sub-science': '60.00' } },
    ]
    const built = buildReportSet(makeReportData({ pupils }))
    const math = built.builds.map(
      (item) => item.snapshot!.academic.subjects[0]!.subjectPosition,
    )

    expect(math).toEqual([1, 2, 2])
  })

  it('disables ranks without inventing positions when ranking is off', () => {
    const built = buildReportSet(
      makeReportData({ settings: { rankingEnabled: false } }),
    )

    for (const item of built.builds) {
      expect(item.snapshot!.document.classPosition).toBeNull()
      expect(item.snapshot!.document.classPositionDisplay).toBe('N/A')
      expect(
        item.snapshot!.academic.subjects.every(
          (row) => row.subjectPosition === null,
        ),
      ).toBe(true)
    }
  })

  it('computes documented aggregate, average and total policies', () => {
    const sumAll = buildReportSet(
      makeReportData({ settings: { aggregatePolicy: 'SUM_ALL_SUBJECTS' } }),
    )
    expect(sumAll.builds[0]!.snapshot!.academic.aggregate.display).toBe('264.00')

    const bestSixAverage = buildReportSet(
      makeReportData({ settings: { aggregatePolicy: 'BEST_SIX_AVERAGE' } }),
    )
    expect(bestSixAverage.builds[0]!.snapshot!.academic.aggregate.display).toBe('88.00')

    const none = buildReportSet(
      makeReportData({ settings: { aggregatePolicy: 'NONE' } }),
    )
    expect(none.builds[0]!.snapshot!.academic.aggregate.display).toBe('N/A')
  })

  it('preserves branding, remarks, dates and signature configuration', () => {
    const snapshot = snapshotFor(makeReportData()).snapshot!

    expect(snapshot.school.emblemObjectKey).toContain('/emblem/')
    expect(snapshot.school.crestObjectKey).toBeNull()
    expect(snapshot.document.signatureObjectKey).toContain('/signature/')
    expect(snapshot.document.closingDate).toBe('2026-07-31')
    expect(snapshot.document.reopeningDate).toBe('2026-09-15')
    expect(snapshot.remarks.teacher).toBe('A focused and consistent learner.')
    expect(snapshot.remarks.attitude).toBe('Respectful and cooperative.')
  })

  it('snapshots the school signature, printed name and designation when no term override exists', () => {
    const data = makeReportData({
      settings: {
        signatureObjectKey: null,
      },
    })
    data.school.signatureObjectKey = 'schools/school-1/signature/admin.png'
    data.school.signatureName = 'Grace Mensah'
    data.school.signatureDesignation = 'Headmistress'

    const snapshot = snapshotFor(data).snapshot!

    expect(snapshot.document.signatureObjectKey).toBe(
      'schools/school-1/signature/admin.png',
    )
    expect(snapshot.document.signatureName).toBe('Grace Mensah')
    expect(snapshot.document.signatureDesignation).toBe('Headmistress')
  })

  it('prefers the school-level signature over a legacy term-scoped asset', () => {
    const data = makeReportData()
    data.school.signatureObjectKey = 'schools/school-1/signature/admin.png'
    data.school.signatureName = 'Grace Mensah'
    data.school.signatureDesignation = 'Headmistress'

    const snapshot = snapshotFor(data).snapshot!

    expect(snapshot.document.signatureObjectKey).toBe(
      'schools/school-1/signature/admin.png',
    )
  })

  it('keeps an existing snapshot unchanged when the current photo or signature is replaced', () => {
    const data = makeReportData({
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          photoReference: 'schools/school-1/pupils/pupil-ada/photo/old.jpg',
        },
      ],
    })

    const snapshot = snapshotFor(data).snapshot!
    const originalPhoto = snapshot.pupil.photoObjectKey
    const originalSignature = snapshot.document.signatureObjectKey
    const originalFingerprint = snapshot.fingerprint

    data.pupils[0]!.photoReference =
      'schools/school-1/pupils/pupil-ada/photo/new.jpg'
    data.school.signatureObjectKey = 'schools/school-1/signature/new.png'
    data.school.signatureName = 'New Administrator'

    expect(snapshot.pupil.photoObjectKey).toBe(originalPhoto)
    expect(snapshot.document.signatureObjectKey).toBe(originalSignature)
    expect(snapshot.fingerprint).toBe(originalFingerprint)

    const regenerated = snapshotFor(data).snapshot!
    expect(regenerated.pupil.photoObjectKey).not.toBe(originalPhoto)
    expect(regenerated.fingerprint).not.toBe(originalFingerprint)
  })

  it('changes the fingerprint when authorized inputs change', () => {
    const first = snapshotFor(makeReportData()).snapshot!
    const changed = snapshotFor(
      makeReportData({
        pupils: [
          {
            ...DEFAULT_PUPILS[0]!,
            teacherRemarks: 'A different authorized remark.',
          },
        ],
      }),
    ).snapshot!

    expect(changed.fingerprint).not.toBe(first.fingerprint)
  })

  it('handles long pupil and subject names without dropping data', () => {
    const longName = 'Ama Serwaa Nkrumah-Adjei Boateng Mensah Owusu-Ansah'
    const subjects = [
      {
        id: 'sub-long',
        name: 'Religious and Moral Education, Citizenship and Social Studies',
        sortOrder: 0,
      },
    ]
    const built = buildReportSet(
      makeReportData({
        subjects,
        pupils: [
          {
            ...DEFAULT_PUPILS[0]!,
            firstName: longName,
            lastName: 'Agyeman',
            scores: { 'sub-long': '88.00' },
          },
        ],
      }),
    )

    expect(built.builds[0]!.snapshot!.pupil.fullName).toContain(longName)
    expect(built.builds[0]!.snapshot!.academic.subjects[0]!.name).toContain(
      'Citizenship',
    )
  })

  it('parses stored policy and grading snapshots defensively', () => {
    expect(parsePolicySnapshot({ components: [] })).toBeNull()
    expect(parseGradingSnapshot({ bands: [] })).toBeNull()
    expect(
      parsePolicySnapshot({
        id: 'p',
        name: 'Policy',
        version: 1,
        components: [
          {
            key: 'sba',
            name: 'SBA',
            category: 'SBA',
            maximumScore: '100.00',
            weightPercent: '100.00',
            sortOrder: 0,
          },
        ],
      }),
    ).not.toBeNull()
  })

  it('derives report dates from the academic calendar, not settings', () => {
    const snapshot = snapshotFor(
      makeReportData({
        settings: {
          closingDate: '2026-01-01',
          reopeningDate: '2026-12-31',
        },
      }),
    ).snapshot!

    expect(snapshot.document.closingDate).toBe('2026-07-31')
    expect(snapshot.document.reopeningDate).toBe('2026-09-15')
  })

  it('renders N/A reopening date when the next academic term is not configured', () => {
    const data = makeReportData({
      nextTerm: null,
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          daysOpened: null,
          daysAttended: null,
        },
      ],
    })
    const built = buildReportSet(data)
    const build = built.builds[0]!

    expect(built.eligibleCount).toBe(1)
    expect(build.eligible).toBe(true)
    expect(build.failure).toBeNull()
    expect(build.snapshot).not.toBeNull()
    expect(build.snapshot!.document.closingDate).toBe('2026-07-31')
    expect(build.snapshot!.document.reopeningDate).toBeNull()
    expect(build.snapshot!.attendance.display).toBe('N/A')
  })

  it('renders N/A closing date when the term closing date is invalid', () => {
    const data = makeReportData()
    data.academicTerm.endsOn = '2026-02-30'
    const built = buildReportSet(data)

    expect(built.eligibleCount).toBe(3)
    const build = built.builds[0]!
    expect(build.eligible).toBe(true)
    expect(build.failure).toBeNull()
    expect(build.snapshot!.document.closingDate).toBeNull()
    expect(build.snapshot!.document.reopeningDate).toBe('2026-09-15')
  })

  it('renders N/A reopening date when it is invalid or not later than closing', () => {
    const invalid = makeReportData({
      nextTerm: {
        id: 'term-next-1',
        academicYearId: 'year-2',
        name: 'Term 1',
        sequence: 1,
        startsOn: '2026-02-30',
        endsOn: '2026-12-18',
      },
    })
    const invalidBuild = buildReportSet(invalid).builds[0]!
    expect(invalidBuild.eligible).toBe(true)
    expect(invalidBuild.failure).toBeNull()
    expect(invalidBuild.snapshot!.document.reopeningDate).toBeNull()

    for (const startsOn of ['2026-07-31', '2026-07-30']) {
      const reversed = makeReportData({
        nextTerm: {
          id: 'term-next-1',
          academicYearId: 'year-2',
          name: 'Term 1',
          sequence: 1,
          startsOn,
          endsOn: '2026-12-18',
        },
      })
      const build = buildReportSet(reversed).builds[0]!
      expect(build.eligible, startsOn).toBe(true)
      expect(build.failure, startsOn).toBeNull()
      expect(build.snapshot!.document.reopeningDate, startsOn).toBeNull()
    }
  })

  it('changes snapshot dates and fingerprint when the calendar changes', () => {
    const base = snapshotFor(makeReportData()).snapshot!
    const laterNextTerm = makeReportData({
      nextTerm: {
        id: 'term-next-1',
        academicYearId: 'year-2',
        name: 'Term 1',
        sequence: 1,
        startsOn: '2026-09-16',
        endsOn: '2026-12-18',
      },
    })
    const changedReopening = snapshotFor(laterNextTerm).snapshot!

    expect(changedReopening.document.reopeningDate).toBe('2026-09-16')
    expect(changedReopening.fingerprint).not.toBe(base.fingerprint)

    const laterClosing = makeReportData()
    laterClosing.academicTerm.endsOn = '2026-08-01'
    const changedClosing = snapshotFor(laterClosing).snapshot!

    expect(changedClosing.document.closingDate).toBe('2026-08-01')
    expect(changedClosing.fingerprint).not.toBe(base.fingerprint)
  })
})
