import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { ReportService } from '../src/reports/service.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import { buildReportPreview } from '../src/reports/preview-model.js'
import { buildReportSet } from '../src/reports/snapshot.js'
import { christmasPageDecorations, christmasPhotoHat } from '../src/reports/christmas.js'
import { FOOTER_TEXT, display } from '../src/reports/display.js'
import { christmasPreviewPlan } from '../src/reports/pdf-christmas.js'
import { standardPresentationMetrics } from '../src/reports/pdf-standard.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import {
  registrationBody,
  TEST_ORIGIN,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import {
  DEFAULT_PUPILS,
  makeReportData,
} from './helpers/report-fixtures.js'
import { tinyPng } from './helpers/png.js'

function snapshotFor(data = makeReportData()) {
  const built = buildReportSet(data)
  const snapshot = built.builds[0]!.snapshot

  if (!snapshot) {
    throw new Error('Fixture did not produce a report snapshot')
  }

  return snapshot
}

describe('report preview model', () => {
  it('maps every report section from the snapshot for the ordinary template', () => {
    const data = makeReportData()
    const snapshot = snapshotFor(data)
    const preview = buildReportPreview({
      snapshot,
      template: 'standard',
    })

    expect(preview.template).toBe('standard')
    expect(preview.page.widthPt).toBeCloseTo(595.28, 2)
    expect(preview.page.heightPt).toBeCloseTo(841.89, 2)
    expect(preview.header.schoolName).toBe(snapshot.school.name.toUpperCase())
    expect(preview.header.heading).toBe('TERM 3 REPORT CARD')
    expect(preview.header.greeting).toBeNull()
    expect(preview.header.plaqueTitle).toBeNull()
    expect(preview.decorations).toEqual([])
    expect(preview.photoHat).toBeNull()
    expect(preview.grading.widthPt).toBeCloseTo(
      preview.page.contentWidthPt,
      5,
    )
    expect(preview.grading.bottomInsetPt).toBe(0)

    expect(preview.infoBlocks).toHaveLength(3)
    expect(preview.infoBlocks[0]![0]!).toMatchObject({
      label: 'PUPIL NAME',
      value: snapshot.pupil.fullName,
      emphasis: true,
    })
    expect(preview.infoBlocks[0]![1]!.value).toBe(
      snapshot.pupil.admissionNumber,
    )
    expect(preview.infoBlocks[1]![2]!.value).toBe(
      snapshot.document.classPositionDisplay,
    )
    expect(preview.infoBlocks[2]![1]!.value).toBe('31/07/2026')

    expect(preview.academic.columns).toHaveLength(6)
    expect(preview.academic.columns[1]!.sublabel).toBe('(50.00%)')
    expect(preview.academic.columns[2]!.sublabel).toBe('(50.00%)')
    expect(preview.academic.columns[3]!.sublabel).toBe('(100%)')
    expect(preview.academic.rows).toHaveLength(
      snapshot.academic.subjects.length,
    )
    expect(preview.academic.rows[0]!.subject).toBe(
      snapshot.academic.subjects[0]!.name,
    )

    expect(preview.summary.map((cell) => cell.label)).toEqual([
      'AGGREGATE',
      'AVERAGE',
      'ATTENDANCE',
      'TOTAL',
    ])
    expect(preview.summary[0]!.value).toBe(
      display(snapshot.academic.aggregate.display),
    )
    // The raw snapshot keeps its stored precision; only the display rounds.
    expect(snapshot.academic.aggregate.display).toBe('264.00')
    expect(preview.summary[0]!.value).toBe('264')

    expect(preview.remarks.map((box) => box.label)).toEqual([
      "TEACHER'S REMARKS",
      'ATTITUDE',
      'INTEREST',
      'CONDUCT',
    ])
    expect(preview.remarks[0]!.value).toBe(snapshot.remarks.teacher)

    expect(preview.signature.label).toBeNull()
    expect(preview.grading.heading).toBe('GRADING SCALE:')
    expect(preview.grading.rows.length).toBeGreaterThan(0)
    expect(preview.footer).toBe(FOOTER_TEXT)
    expect(preview.footer).not.toContain('Page 1 of 1')
    expect(preview.footer).not.toContain('INTERNAL DRAFT')
  })

  it('adds the Christmas composition, decorations and greeting', () => {
    const preview = buildReportPreview({
      snapshot: snapshotFor(),
      template: 'christmas',
      figureAvailability: { bow: true, giftsRight: true },
    })

    expect(preview.template).toBe('christmas')
    expect(preview.header.greeting).toEqual([
      'Merry Christmas',
      'and a Prosperous New Year!',
    ])
    expect(preview.header.plaqueTitle).toBe('REPORT CARD')
    expect(preview.header.heading).toBeNull()
    expect(preview.signature.label).toBeNull()

    const keys = preview.decorations.map((decoration) => decoration.key)
    expect(keys).toEqual(
      expect.arrayContaining([
        'garlandTop',
        'garlandBottom',
        'garlandLeft',
        'garlandRight',
        'bells',
        'santa',
        'giftsLeft',
        'giftsRight',
      ]),
    )
    // The supplied bells artwork already carries the central bow, so no
    // separate bow.png is placed over it.
    expect(keys).not.toContain('bow')

    const page = christmasPageDecorations(
      preview.page.widthPt,
      preview.page.heightPt,
    )
    expect(preview.decorations).toEqual(page)

    const hat = christmasPhotoHat(preview.header.photoWidthPt)
    expect(preview.photoHat).toEqual({
      key: 'santaHat',
      ...hat,
    })
    // The hat is anchored to the top-right corner: narrower than the frame,
    // hanging just over its right edge, with only a sliver of brim inside.
    expect(preview.photoHat!.rotationDeg).toBeGreaterThan(0)
    expect(preview.photoHat!.widthPt).toBeLessThan(
      preview.header.photoWidthPt,
    )
    expect(
      preview.photoHat!.xPt + preview.photoHat!.widthPt,
    ).toBeCloseTo(preview.header.photoWidthPt + 6, 5)
    expect(preview.photoHat!.xPt).toBeGreaterThan(0)
    expect(preview.photoHat!.yPt + preview.photoHat!.heightPt).toBeGreaterThanOrEqual(
      8,
    )
    expect(preview.photoHat!.yPt + preview.photoHat!.heightPt).toBeLessThanOrEqual(
      14,
    )
    expect(preview.grading.widthPt).toBeLessThan(preview.page.contentWidthPt)
    expect(preview.grading.bottomInsetPt).toBeGreaterThan(0)

    // The narrower legend must stop before Santa's reserved corner, and its
    // bottom inset must keep it clear of the bottom garland.
    const santa = preview.decorations.find(
      (decoration) => decoration.key === 'santa',
    )!
    expect(preview.page.leftPt + preview.grading.widthPt).toBeLessThan(
      santa.xPt,
    )
    const bottomGarland = preview.decorations.find(
      (decoration) => decoration.key === 'garlandBottom',
    )!
    expect(bottomGarland.yPt).toBeGreaterThan(
      preview.page.bottomPt - preview.grading.bottomInsetPt,
    )

    expect(preview.summary.map((cell) => cell.label)).toEqual([
      'AGGREGATE',
      'AVERAGE',
      'ATTENDANCE',
      'TOTAL',
    ])
    expect(preview.remarks.map((box) => box.label)).toEqual([
      "TEACHER'S REMARKS",
      'ATTITUDE',
      'INTEREST',
      'CONDUCT',
    ])
    expect(preview.grading.rows.flat().length).toBeGreaterThan(0)
    expect(preview.footer).toBe(FOOTER_TEXT)

    expect(preview.figureAvailability.bow).toBe(true)
    expect(preview.figureAvailability.giftsRight).toBe(true)
    expect(preview.figureAvailability.santa).toBe(false)
  })

  it('uses the same planner metrics as the printed report', () => {
    const snapshot = snapshotFor()
    const standard = buildReportPreview({ snapshot, template: 'standard' })
    const christmas = buildReportPreview({ snapshot, template: 'christmas' })

    expect(standard.metrics).toEqual(
      standardPresentationMetrics(snapshot, true),
    )
    expect(christmas.metrics).toEqual(
      christmasPreviewPlan(snapshot, true).metrics,
    )
    expect(christmas.metrics.sectionGap).toBeGreaterThan(0)
    expect(christmas.metrics.logoWidth).toBeGreaterThan(0)
    // The enlarged typography now fits on a single A4 page; every subject
    // appears exactly once in the one-page flow plan.
    expect(christmas.pages).toHaveLength(1)
    expect(christmas.pages[0]!.first).toBe(true)
    expect(christmas.pages[0]!.rowIndices).toEqual(
      christmas.academic.rows.map((_, index) => index),
    )
    expect(christmas.page.flowBottomPt).toBeLessThan(christmas.page.bottomPt)
    // One continuous table: every column present, one plan row per subject.
    expect(christmas.academic.layout.columns.map((column) => column.key)).toEqual([
      'subject',
      'classScore',
      'examScore',
      'totalScore',
      'grade',
      'remark',
    ])
    expect(christmas.academic.layout.size).toBeGreaterThanOrEqual(10.5)
    expect(christmas.academic.layout.numericSize).toBeGreaterThanOrEqual(10.5)
    expect(typeof christmas.remarksSpan).toBe('boolean')
  })

  it('shows N/A instead of inventing missing report values', () => {
    const data = makeReportData({
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          teacherRemarks: null,
          attitude: null,
          interest: null,
          conduct: null,
        },
      ],
    })
    const preview = buildReportPreview({
      snapshot: snapshotFor(data),
      template: 'christmas',
    })

    expect(preview.remarks.every((box) => box.value === '')).toBe(true)
    expect(preview.signature.caption).toBe('SCHOOL ADMIN SIGNATURE')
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
    submission.subjectId =
      subjectIds[submission.subjectId] ?? submission.subjectId
  }

  if (data.settings) {
    data.settings.schoolId = schoolId
    data.settings.academicYearId = yearId
    data.settings.academicTermId = termId
  }

  return { yearId, termId, classId, pupilIds, subjectIds }
}

describe('report preview HTTP routes', () => {
  let auth: FakeAuthRepository
  let reports: FakeReportRepository
  let storage: MemoryStorageAdapter
  let service: ReportService
  let app: ReturnType<typeof createApp>
  let adminAgent: ReturnType<typeof request.agent>
  let otherAgent: ReturnType<typeof request.agent>
  let schoolA: string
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
    await otherAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Blue Ridge College',
          email: 'admin-b@example.com',
        }),
      )

    schoolA = registrationA.body.data.school.id
    data = makeReportData()
    ids = prepareHttpData(data, schoolA)
    reports.data.push(data)
  })

  function reportActor() {
    return {
      schoolId: schoolA,
      userId: 'admin-a-user',
      membershipId: 'admin-a-membership',
      role: 'SCHOOL_ADMIN' as const,
    }
  }

  async function generateReports() {
    return service.generate(
      reportActor(),
      {
        academicYearId: ids.yearId,
        academicTermId: ids.termId,
        classId: ids.classId,
        scope: 'CLASS',
      },
      { actorUserId: 'admin-a-user', actorMembershipId: 'admin-a-membership' },
    )
  }

  async function firstCardId() {
    const cards = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards?academicTermId=${ids.termId}`,
    )
    expect(cards.status).toBe(200)
    return cards.body.data.cards[0].id as string
  }

  it('returns a complete preview model and honours template switching', async () => {
    const generated = await generateReports()
    reports.markBatchReleased(generated.batch.id)
    const cardId = await firstCardId()

    const standard = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview-data`,
    )
    expect(standard.status).toBe(200)
    expect(standard.headers['cache-control']).toBe('private, no-store')
    expect(standard.body.data.template).toBe('standard')
    expect(standard.body.data.selectedVersion).toBe(1)
    expect(standard.body.data.preview.header.heading).toContain('REPORT CARD')
    expect(standard.body.data.preview.decorations).toEqual([])
    expect(standard.body.data.preview.academic.rows).toHaveLength(
      data.subjects.length,
    )
    expect(standard.body.data.preview.summary).toHaveLength(4)

    const christmas = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview-data?template=christmas`,
    )
    expect(christmas.status).toBe(200)
    expect(christmas.body.data.preview.template).toBe('christmas')
    expect(christmas.body.data.preview.header.greeting[0]).toBe(
      'Merry Christmas',
    )
    expect(christmas.body.data.preview.decorations.length).toBeGreaterThan(0)
    expect(christmas.body.data.preview.photoHat.key).toBe('santaHat')

    const invalidTemplate = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview-data?template=easter`,
    )
    expect(invalidTemplate.status).toBe(400)

    const invalidVersion = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview-data?version=abc`,
    )
    expect(invalidVersion.status).toBe(400)
  }, 60_000)

  it('applies the per-request template to the PDF preview and download', async () => {
    const generated = await generateReports()
    reports.markBatchReleased(generated.batch.id)
    const cardId = await firstCardId()

    const christmas = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview?template=christmas`,
    )
    expect(christmas.status).toBe(200)
    expect(Buffer.from(christmas.body).subarray(0, 5).toString()).toBe('%PDF-')

    const standardDownload = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/versions/1/pdf?template=standard`,
    )
    expect(standardDownload.status).toBe(200)

    const invalid = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview?template=easter`,
    )
    expect(invalid.status).toBe(400)
  }, 60_000)

  it('serves private snapshot images with caching and integrity headers', async () => {
    const logoKey = data.school.logoObjectKey!
    const signatureKey = data.settings!.signatureObjectKey!
    const photoKey = 'schools/test/pupil/photo.png'

    await storage.putObject(logoKey, tinyPng(4), 'image/png')
    await storage.putObject(signatureKey, tinyPng(5), 'image/png')
    await storage.putObject(photoKey, tinyPng(6), 'image/png')

    for (const pupil of data.pupils) {
      pupil.photoReference = photoKey
    }

    const generated = await generateReports()
    reports.markBatchReleased(generated.batch.id)
    const cardId = await firstCardId()

    for (const kind of ['logo', 'signature']) {
      const asset = await adminAgent.get(
        `/api/schools/${schoolA}/reports/cards/${cardId}/preview/assets/${kind}`,
      )
      expect(asset.status).toBe(200)
      expect(asset.headers['content-type']).toBe('image/png')
      expect(asset.headers['cache-control']).toBe('private, max-age=300')
      const etag = asset.headers.etag as string
      expect(etag).toMatch(/^"[a-f0-9]{64}"$/)
      expect(Buffer.from(asset.body).subarray(1, 4).toString()).toBe('PNG')

      const cached = await adminAgent
        .get(
          `/api/schools/${schoolA}/reports/cards/${cardId}/preview/assets/${kind}`,
        )
        .set('If-None-Match', etag)
      expect(cached.status).toBe(304)
    }

    const previewData = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview-data`,
    )
    expect(previewData.body.data.preview.assets.schoolLogo).toBe(true)
    expect(previewData.body.data.preview.assets.signature).toBe(true)
    expect(previewData.body.data.preview.assets.pupilPhoto).toBe(true)

    const photo = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview/assets/photo`,
    )
    expect(photo.status).toBe(200)
  })

  it('404s an image that is not stored and validates the asset kind', async () => {
    const generated = await generateReports()
    reports.markBatchReleased(generated.batch.id)
    const cardId = await firstCardId()

    const missing = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview/assets/logo`,
    )
    expect(missing.status).toBe(404)

    const invalid = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview/assets/selfie`,
    )
    expect(invalid.status).toBe(400)
  })

  it('keeps the release gate, school isolation and admin role on preview data', async () => {
    const generated = await generateReports()
    const cardId = await firstCardId()

    const unreleased = await adminAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview-data`,
    )
    expect(unreleased.status).toBe(403)

    reports.markBatchReleased(generated.batch.id)

    const crossSchool = await otherAgent.get(
      `/api/schools/${schoolA}/reports/cards/${cardId}/preview-data`,
    )
    expect(crossSchool.status).toBe(403)

    const user = await auth.createUser({
      email: `class-teacher-${randomUUID()}@example.com`,
      password: 'correct-horse-battery',
      firstName: 'Class',
      lastName: 'Teacher',
    })
    await auth.addMembership(user.id, schoolA, 'CLASS_TEACHER')
    const token = await auth.issueSessionFor(user.id)
    const teacher = await request(app)
      .get(`/api/schools/${schoolA}/reports/cards/${cardId}/preview-data`)
      .set('Cookie', `gradely_session=${token}`)
    expect(teacher.status).toBe(403)
  })

  it('serves prepared Christmas figures only to school admins', async () => {
    const asset = await adminAgent.get(
      `/api/schools/${schoolA}/reports/christmas-assets/bow`,
    )
    expect(asset.status).toBe(200)
    expect(asset.headers['content-type']).toBe('image/png')
    expect(asset.headers['cache-control']).toBe('private, max-age=300')
    expect(Buffer.from(asset.body).subarray(1, 4).toString()).toBe('PNG')

    const unknown = await adminAgent.get(
      `/api/schools/${schoolA}/reports/christmas-assets/not-a-figure.png`,
    )
    expect(unknown.status).toBe(404)

    const anonymous = await request(app).get(
      `/api/schools/${schoolA}/reports/christmas-assets/bow`,
    )
    expect(anonymous.status).toBe(401)
  }, 30_000)
})
