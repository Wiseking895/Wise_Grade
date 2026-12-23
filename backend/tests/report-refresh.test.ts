import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { silentNotifier } from '../src/platform/notifications.js'
import { PrinterAccessService } from '../src/printer/service.js'
import type { PrinterArchiveService } from '../src/printer/archive-service.js'
import { ReportService } from '../src/reports/service.js'
import { classifyRefreshReasons } from '../src/reports/refresh-service.js'
import type { ReportRefreshService } from '../src/reports/refresh-service.js'
import { buildReportSet } from '../src/reports/snapshot.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import type { ReportWorkerService } from '../src/reports/worker-service.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import {
  registrationBody,
  TEST_ORIGIN,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakePrinterAccessRepository } from './helpers/fake-printer-repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import { FakeSchoolRepository } from './helpers/fake-school-repository.js'
import { makeReportData } from './helpers/report-fixtures.js'
import { extractPdfText } from './helpers/pdf-text.js'
import { tinyPng } from './helpers/png.js'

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

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

interface ParsedZipEntry {
  name: string
  data: Buffer
}

/** Minimal ZIP reader that trusts the stored central directory and checks CRC. */
function readZipEntries(buffer: Buffer): ParsedZipEntry[] {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  expect(eocd).toBeGreaterThanOrEqual(0)
  const count = buffer.readUInt16LE(eocd + 10)
  const centralSize = buffer.readUInt32LE(eocd + 12)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  let offset = centralOffset
  const entries: ParsedZipEntry[] = []

  for (let index = 0; index < count; index += 1) {
    expect(buffer.readUInt32LE(offset)).toBe(0x02014b50)
    const compressed = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString('utf8')
    expect(buffer.readUInt32LE(localOffset)).toBe(0x04034b50)
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart =
      localOffset + 30 + localNameLength + localExtraLength
    entries.push({
      name,
      data: buffer.subarray(dataStart, dataStart + compressed),
    })
    offset += 46 + nameLength + extraLength + commentLength
  }

  expect(offset).toBe(centralOffset + centralSize)
  return entries
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function snapshotFor(data: ReportGenerationData) {
  const snapshot = buildReportSet(data).builds[0]!.snapshot
  if (!snapshot) throw new Error('Fixture did not produce a snapshot')
  return snapshot
}

describe('central stale-report detection and regeneration', () => {
  let auth: FakeAuthRepository
  let schools: FakeSchoolRepository
  let reports: FakeReportRepository
  let storage: MemoryStorageAdapter
  let reportService: ReportService
  let printerRepo: FakePrinterAccessRepository
  let printerService: PrinterAccessService
  let app: ReturnType<typeof createApp>
  let adminAgent: ReturnType<typeof request.agent>
  let schoolId: string
  let adminUserId: string
  let ids: HttpIds
  let data: ReportGenerationData
  let adaId: string
  let adaCardId: string
  let refreshNow: Date

  const cronSecret = 'test-cron-secret'
  const workerStub = {
    run: async () => ({ results: [] }),
  } as unknown as ReportWorkerService

  beforeEach(async () => {
    refreshNow = new Date('2026-12-23T10:00:00.000Z')
    auth = new FakeAuthRepository()
    schools = new FakeSchoolRepository(auth)
    reports = new FakeReportRepository()
    storage = new MemoryStorageAdapter()
    reportService = new ReportService({ repository: reports, storage })
    printerRepo = new FakePrinterAccessRepository()
    printerService = new PrinterAccessService(
      printerRepo,
      reportService,
      storage,
    )

    app = createApp({
      authRepository: auth,
      schoolRepository: schools,
      reportRepository: reports,
      reportStorage: storage,
      reportService,
      reportRefreshClock: () => refreshNow,
      reportRefreshRetryBaseDelayMs: 5_000,
      reportRefreshMaxRetryDelayMs: 60_000,
      printerAccessRepository: printerRepo,
      printerAccessService: printerService,
      printerAccessRateLimit: { windowMs: 60_000, max: 100 },
      reportWorkerService: workerStub,
      cronSecret,
      platformNotifier: silentNotifier,
    })

    adminAgent = request.agent(app)
    const registration = await adminAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Bright World Academy',
          email: 'admin@brightworld.example',
        }),
      )
    expect(registration.status).toBe(201)
    schoolId = registration.body.data.school.id as string
    adminUserId = registration.body.data.user.id as string
    const storedSchool = auth.schools.get(schoolId)!
    schools.seedSchool({
      id: schoolId,
      name: storedSchool.name,
      slug: storedSchool.slug,
      email: storedSchool.email,
      phone: storedSchool.phone,
      address: storedSchool.address,
      landmark: storedSchool.landmark,
      logoObjectKey: storedSchool.logoObjectKey,
      logoMimeType: storedSchool.logoMimeType,
      logoUpdatedAt: storedSchool.logoUpdatedAt,
    })
    schools.seedDefaults(schoolId, adminUserId)

    data = makeReportData({ schoolName: 'Bright World Academy' })
    data.school.slug = storedSchool.slug
    data.school.email = 'admin@brightworld.example'
    data.school.logoObjectKey = `schools/${schoolId}/school-logo/logo.png`
    data.settings!.signatureObjectKey = null
    await storage.putObject(
      data.school.logoObjectKey,
      tinyPng(4),
      'image/png',
    )
    ids = prepareHttpData(data, schoolId)
    adaId = ids.pupilIds['pupil-ada']!
    reports.data.push(data)

    printerRepo.termScopes.set(`${schoolId}:${ids.yearId}:${ids.termId}`, {
      schoolName: 'Bright World Academy',
      schoolSlug: storedSchool.slug,
      academicYearName: '2025/2026',
      academicTermName: 'Term 3',
    })

    const generated = await reportService.generate(
      {
        schoolId,
        userId: adminUserId,
        membershipId: 'admin-membership',
        role: 'SCHOOL_ADMIN',
      },
      {
        academicYearId: ids.yearId,
        academicTermId: ids.termId,
        classId: ids.classId,
        scope: 'CLASS',
      },
      { actorUserId: adminUserId, actorMembershipId: 'admin-membership' },
    )
    reports.markBatchReleased(generated.batch.id)

    const cardsResponse = await adminAgent.get(
      `/api/schools/${schoolId}/reports/cards?academicTermId=${ids.termId}&classId=${ids.classId}`,
    )
    expect(cardsResponse.status).toBe(200)
    const cards = cardsResponse.body.data.cards as Array<{
      id: string
      pupilId: string
    }>
    expect(cards).toHaveLength(3)
    adaCardId = cards.find((card) => card.pupilId === adaId)!.id
    expect(reports.cards.size).toBe(3)
    expect(reports.versions.size).toBe(3)
  })

  async function driveCronUntilSettled(maxCalls = 4): Promise<void> {
    for (let attempt = 0; attempt < maxCalls; attempt += 1) {
      const cron = await request(app)
        .post('/api/internal/reports')
        .set('Authorization', `Bearer ${cronSecret}`)
        .send({})
      expect(cron.status).toBe(200)
      const tasks = app.locals
        .reportRefreshTaskRepository as {
          list(input: Record<string, unknown>): Promise<
            Array<{ status: string }>
          >
        }
      const current = await tasks.list({ schoolId })
      if (
        !current.some((task) =>
          ['PENDING', 'QUEUED', 'RUNNING'].includes(task.status),
        )
      ) {
        return
      }
    }
    throw new Error('Refresh tasks did not settle within the cron budget')
  }

  async function listRefreshTasks() {
    const response = await adminAgent.get(
      `/api/schools/${schoolId}/reports/refresh-tasks?academicTermId=${ids.termId}`,
    )
    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('private, no-store')
    return response.body.data.tasks as Array<{
      id: string
      reportCardId: string
      pupilId: string
      previousVersion: number | null
      newVersion: number | null
      status: string
      state?: string
      reason: string
      error: string | null
      attempts: number
      nextAttemptAt?: string | null
      permanentFailure?: boolean
    }>
  }

  async function getPdfText(path: string): Promise<string> {
    const response = await adminAgent
      .get(path)
      .buffer(true)
      .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
    expect(response.status).toBe(200)
    return normalize(await extractPdfText(response.body as Buffer))
  }

  it(
    'Bright World: stale report picks up the real signature and cross-year dates everywhere and stays single-batch',
    async () => {
      // Initial released report has no uploaded signature and term fallback dates.
      const initial = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data`,
      )
      expect(initial.status).toBe(200)
      expect(initial.body.data.selectedVersion).toBe(1)
      expect(initial.body.data.preview.assets.signature).toBe(false)
      expect(initial.body.data.preview.signature.name).toBeNull()
      expect(initial.body.data.preview.signature.caption).toBe(
        'SCHOOL ADMIN SIGNATURE',
      )
      expect(initial.body.data.preview.infoBlocks[2][1].value).toBe(
        '31/07/2026',
      )
      expect(initial.body.data.preview.infoBlocks[2][2].value).toBe(
        '15/09/2026',
      )
      const missingAsset = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview/assets/signature`,
      )
      expect(missingAsset.status).toBe(404)

      const signatureBytes = tinyPng(6)
      const uploaded = await adminAgent
        .post(`/api/schools/${schoolId}/profile/signature`)
        .set('Origin', TEST_ORIGIN)
        .send({
          signature: {
            mimeType: 'image/png',
            base64: signatureBytes.toString('base64'),
          },
          name: 'Dr. Ama Mensah',
          designation: 'Headteacher',
        })
      expect(uploaded.status).toBe(200)
      const signatureInfo = await adminAgent.get(
        `/api/schools/${schoolId}/profile/signature`,
      )
      expect(signatureInfo.body.data.signature).toMatchObject({
        hasSignature: true,
        name: 'Dr. Ama Mensah',
        designation: 'Headteacher',
      })
      const signatureFile = await adminAgent
        .get(`/api/schools/${schoolId}/profile/signature/file`)
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(signatureFile.status).toBe(200)
      expect((signatureFile.body as Buffer).equals(signatureBytes)).toBe(true)
      const savedSignature = await schools.getSchoolSignature(schoolId)
      expect(savedSignature).not.toBeNull()

      // Mirror the saved School Admin values into live report source data.
      data.school.signatureObjectKey = savedSignature!.storageKey
      data.school.signatureName = savedSignature!.name
      data.school.signatureDesignation = savedSignature!.designation
      data.school.closingDate = '2026-12-18'
      data.school.reopeningDate = '2027-01-05'

      const savedDates = await adminAgent
        .patch(`/api/schools/${schoolId}/session-settings`)
        .set('Origin', TEST_ORIGIN)
        .send({
          closingDate: '2026-12-18',
          reopeningDate: '2027-01-05',
        })
      expect(savedDates.status).toBe(200)
      expect(savedDates.body.data.settings).toMatchObject({
        closingDate: '2026-12-18',
        reopeningDate: '2027-01-05',
      })

      const queued = await listRefreshTasks()
      expect(queued).toHaveLength(3)
      for (const task of queued) {
        expect(task.status).toBe('PENDING')
        expect(task.previousVersion).toBe(1)
        expect(task.newVersion).toBeNull()
        expect(task.reason).toContain('SESSION_SETTINGS_UPDATED')
        expect(task.reason).toContain('SCHOOL_SIGNATURE_CHANGED')
        expect(task.reason).toContain('SESSION_DATES_CHANGED')
      }

      // Until the worker runs, the browser still sees the old released version.
      const beforeWorker = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data`,
      )
      expect(beforeWorker.body.data.selectedVersion).toBe(1)
      expect(beforeWorker.body.data.preview.assets.signature).toBe(false)
      expect(beforeWorker.body.data.preview.infoBlocks[2][1].value).toBe(
        '31/07/2026',
      )

      await driveCronUntilSettled()

      const completed = await listRefreshTasks()
      expect(completed).toHaveLength(3)
      for (const task of completed) {
        expect(task.status).toBe('COMPLETED')
        expect(task.newVersion).toBe(2)
        expect(task.error).toBeNull()
      }
      expect(new Set(completed.map((task) => task.reportCardId)).size).toBe(3)
      expect(reports.batches.size).toBe(1)
      expect(reports.cards.size).toBe(3)
      expect(reports.versions.size).toBe(6)

      // Latest browser preview now shows the saved signature and 18 Dec / 5 Jan.
      const latest = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data`,
      )
      expect(latest.status).toBe(200)
      expect(latest.body.data.selectedVersion).toBe(2)
      const preview = latest.body.data.preview
      expect(preview.assets.signature).toBe(true)
      expect(preview.signature).toMatchObject({
        name: 'Dr. Ama Mensah',
        designation: 'Headteacher',
        caption: null,
      })
      expect(preview.infoBlocks[2][1].value).toBe('18/12/2026')
      expect(preview.infoBlocks[2][2].value).toBe('05/01/2027')
      const previewSignature = await adminAgent
        .get(
          `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview/assets/signature`,
        )
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(previewSignature.status).toBe(200)
      expect((previewSignature.body as Buffer).equals(signatureBytes)).toBe(
        true,
      )

      // Standard + Christmas individual PDFs.
      for (const path of [
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/versions/2/pdf`,
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/versions/2/pdf?template=christmas`,
      ]) {
        const text = await getPdfText(path)
        expect(text).toContain('18/12/2026')
        expect(text).toContain('05/01/2027')
        expect(text).toContain('Dr. Ama Mensah')
        expect(text).toContain('Headteacher')
        expect(text).not.toContain('06/01/2027')
        expect(text).not.toContain('31/07/2026')
        expect(text).not.toContain('15/09/2026')
      }

      // Class collection + combined print PDF use the latest released version.
      for (const path of [
        `/api/schools/${schoolId}/reports/classes/${ids.classId}/collection?academicTermId=${ids.termId}`,
        `/api/schools/${schoolId}/reports/collections/print?academicTermId=${ids.termId}`,
      ]) {
        const text = await getPdfText(path)
        expect(text).toContain('18/12/2026')
        expect(text).toContain('05/01/2027')
        expect(text).toContain('Dr. Ama Mensah')
        expect(text).not.toContain('06/01/2027')
        expect(text).not.toContain('31/07/2026')
        expect(text).not.toContain('15/09/2026')
      }

      // Legacy ZIP endpoint packages the latest released versions too.
      const archiveResponse = await adminAgent
        .get(
          `/api/schools/${schoolId}/reports/collections/archive?academicTermId=${ids.termId}`,
        )
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(archiveResponse.status).toBe(200)
      const archiveEntries = readZipEntries(archiveResponse.body as Buffer)
      expect(archiveEntries).toHaveLength(3)
      for (const entry of archiveEntries) {
        const text = normalize(await extractPdfText(entry.data))
        expect(text).toContain('18/12/2026')
        expect(text).toContain('05/01/2027')
        expect(text).toContain('Dr. Ama Mensah')
        expect(text).not.toContain('06/01/2027')
        expect(text).not.toContain('31/07/2026')
        expect(text).not.toContain('15/09/2026')
      }

      // Historical version 1 remains immutable and accessible.
      const historical = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data?version=1`,
      )
      expect(historical.status).toBe(200)
      expect(historical.body.data.selectedVersion).toBe(1)
      expect(historical.body.data.preview.assets.signature).toBe(false)
      expect(historical.body.data.preview.signature.name).toBeNull()
      expect(historical.body.data.preview.signature.caption).toBe(
        'SCHOOL ADMIN SIGNATURE',
      )
      expect(historical.body.data.preview.infoBlocks[2][1].value).toBe(
        '31/07/2026',
      )
      expect(historical.body.data.preview.infoBlocks[2][2].value).toBe(
        '15/09/2026',
      )
      const historicalPdf = await getPdfText(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/versions/1/pdf`,
      )
      expect(historicalPdf).toContain('31/07/2026')
      expect(historicalPdf).toContain('15/09/2026')
      expect(historicalPdf).not.toContain('18/12/2026')
      expect(historicalPdf).not.toContain('05/01/2027')
      expect(historicalPdf).not.toContain('Dr. Ama Mensah')

      // Saving identical settings again does not queue duplicate work.
      const repeat = await adminAgent
        .patch(`/api/schools/${schoolId}/session-settings`)
        .set('Origin', TEST_ORIGIN)
        .send({
          closingDate: '2026-12-18',
          reopeningDate: '2027-01-05',
        })
      expect(repeat.status).toBe(200)
      expect(await listRefreshTasks()).toHaveLength(3)
      expect(reports.versions.size).toBe(6)
      expect(reports.cards.size).toBe(3)
      expect(reports.batches.size).toBe(1)

      // Durable printer archive pins version 2 and packages the corrected reports.
      const grantResponse = await adminAgent
        .post(`/api/schools/${schoolId}/reports/printer-grants`)
        .set('Origin', TEST_ORIGIN)
        .send({
          academicYearId: ids.yearId,
          academicTermId: ids.termId,
          printerName: 'City Print & Copy',
          expiresAt: daysFromNow(7),
        })
      expect(grantResponse.status).toBe(201)
      const printerAgent = request.agent(app)
      const entered = await printerAgent
        .post('/api/printer/access')
        .set('Origin', TEST_ORIGIN)
        .send({ code: grantResponse.body.data.grant.accessCode })
      expect(entered.status).toBe(200)
      const jobResponse = await printerAgent
        .post('/api/printer/reports/archive/jobs')
        .set('Origin', TEST_ORIGIN)
        .send({})
      expect(jobResponse.status).toBe(202)
      const job = jobResponse.body.data.job as {
        id: string
        status: string
        totalEntries: number
      }
      expect(job.status).toBe('PREPARING')
      expect(job.totalEntries).toBe(3)

      const workerResult = await (
        app.locals.printerArchiveService as PrinterArchiveService
      ).runWorker({ jobId: job.id, timeBudgetMs: 30_000 })
      expect(workerResult[0]).toMatchObject({
        jobId: job.id,
        processed: 3,
        status: 'READY',
      })
      const readyResponse = await printerAgent.get(
        `/api/printer/reports/archive/jobs/${job.id}`,
      )
      expect(readyResponse.status).toBe(200)
      expect(readyResponse.body.data.job.status).toBe('READY')
      const token = readyResponse.body.data.job.downloadToken as string
      const download = await printerAgent
        .get(
          `/api/printer/reports/archive/jobs/${job.id}/download?token=${encodeURIComponent(
            token,
          )}`,
        )
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(download.status).toBe(200)
      const zipEntries = readZipEntries(download.body as Buffer)
      expect(zipEntries).toHaveLength(3)
      for (const entry of zipEntries) {
        const text = normalize(await extractPdfText(entry.data))
        expect(text).toContain('18/12/2026')
        expect(text).toContain('05/01/2027')
        expect(text).toContain('Dr. Ama Mensah')
        expect(text).not.toContain('06/01/2027')
        expect(text).not.toContain('31/07/2026')
        expect(text).not.toContain('15/09/2026')
      }
      const repository = app.locals.printerArchiveRepository as {
        find(jobId: string): Promise<{
          manifest: { entries: Array<{ version: number }> }
        } | null>
      }
      const storedJob = await repository.find(job.id)
      expect(storedJob).not.toBeNull()
      expect(storedJob!.manifest.entries).toHaveLength(3)
      for (const entry of storedJob!.manifest.entries) {
        expect(entry.version).toBe(2)
      }
      // Packaging never generated new report versions.
      expect(reports.versions.size).toBe(6)
      expect(reports.batches.size).toBe(1)
    },
    180_000,
  )

  it('classifies each rendered field change into the persisted refresh reasons', () => {
    const base = snapshotFor(makeReportData())
    const mutated = (
      change: (live: ReturnType<typeof snapshotFor>) => void,
    ) => {
      const live = JSON.parse(JSON.stringify(base)) as ReturnType<
        typeof snapshotFor
      >
      change(live)
      return classifyRefreshReasons(base, live)
    }

    expect(mutated((live) => (live.school.name = 'Another School'))).toEqual([
      'SCHOOL_IDENTITY_CHANGED',
    ])
    expect(
      mutated((live) => (live.document.signatureObjectKey = 'sig-key')),
    ).toEqual(['SCHOOL_SIGNATURE_CHANGED'])
    expect(
      mutated((live) => (live.document.closingDate = '2026-12-18')),
    ).toEqual(['SESSION_DATES_CHANGED'])
    expect(
      mutated((live) => (live.document.headteacherLabel = 'HEAD')),
    ).toEqual(['REPORT_SETTINGS_CHANGED'])
    expect(mutated((live) => (live.document.numberOnRoll = 99))).toEqual([
      'AGGREGATES_CHANGED',
    ])
    expect(mutated((live) => (live.academicYear.name = '2026/2027'))).toEqual([
      'YEAR_TERM_CHANGED',
    ])
    expect(mutated((live) => (live.class.name = 'Basic 7'))).toEqual([
      'CLASS_CHANGED',
    ])
    expect(mutated((live) => (live.pupil.firstName = 'Adwoa'))).toEqual([
      'PUPIL_DETAILS_CHANGED',
    ])
    expect(mutated((live) => (live.attendance.daysAttended = 12))).toEqual([
      'ATTENDANCE_CHANGED',
    ])
    expect(mutated((live) => (live.remarks.teacher = 'New remark'))).toEqual([
      'REMARKS_CHANGED',
    ])
    expect(mutated((live) => (live.ranking.note = 'Changed'))).toEqual([
      'RANKING_CHANGED',
    ])
    expect(mutated((live) => (live.academic.subjects = []))).toEqual([
      'SUBJECTS_CHANGED',
    ])
    expect(
      mutated((live) => (live.academic.subjects[0]!.totalScore = '99.00')),
    ).toEqual(['SUBJECT_RESULTS_CHANGED'])
    expect(
      mutated((live) => (live.academic.subjects[0]!.policyVersion = 99)),
    ).toEqual(['ASSESSMENT_POLICY_CHANGED'])
    expect(
      mutated(
        (live) =>
          (live.academic.grading = {
            ...live.academic.grading,
            name: 'New scale',
          }),
      ),
    ).toEqual(['GRADING_CHANGED'])
    expect(mutated((live) => (live.source.acceptedSubmissions = 2))).toEqual([
      'ACCEPTED_RESULTS_CHANGED',
    ])
  })

  it(
    'queues and regenerates only the changed pupil, leaving classmates untouched',
    async () => {
      const ada = data.pupils.find((pupil) => pupil.id === adaId)!
      ada.firstName = 'Adwoa'
      const adaInput = data.inputs.find((input) => input.pupilId === adaId)!
      adaInput.teacherRemarks = 'Updated remark after parent meeting.'

      const recovery = app.locals.reportRecoveryService as {
        onSourceDataChanged(trigger: Record<string, unknown>): Promise<unknown>
      }
      await recovery.onSourceDataChanged({
        schoolId,
        academicYearId: ids.yearId,
        academicTermId: ids.termId,
        classId: ids.classId,
        pupilId: adaId,
        reason: 'PUPIL_UPDATED',
      })

      const queued = await listRefreshTasks()
      expect(queued).toHaveLength(1)
      expect(queued[0]).toMatchObject({
        reportCardId: adaCardId,
        pupilId: adaId,
        status: 'PENDING',
        previousVersion: 1,
      })
      expect(queued[0]!.reason).toContain('PUPIL_UPDATED')
      expect(queued[0]!.reason).toContain('PUPIL_DETAILS_CHANGED')
      expect(queued[0]!.reason).toContain('REMARKS_CHANGED')

      await driveCronUntilSettled()

      const completed = await listRefreshTasks()
      expect(completed).toHaveLength(1)
      expect(completed[0]).toMatchObject({
        status: 'COMPLETED',
        newVersion: 2,
      })
      expect(reports.versions.size).toBe(4)
      expect(reports.cards.size).toBe(3)
      expect(reports.batches.size).toBe(1)

      const adaCard = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}`,
      )
      expect(adaCard.body.data.card.versionCount).toBe(2)
      const adaPreview = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data`,
      )
      expect(adaPreview.body.data.selectedVersion).toBe(2)
      expect(adaPreview.body.data.preview.infoBlocks[0][0].value).toBe(
        'Adwoa Mensah Akosua',
      )
      expect(adaPreview.body.data.preview.remarks[0].value).toBe(
        'Updated remark after parent meeting.',
      )

      const cards = [...reports.cards.values()]
      const kojoCard = cards.find((card) => card.pupilId !== adaId)!
      const otherPreview = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${kojoCard.id}/preview-data`,
      )
      expect(otherPreview.body.data.selectedVersion).toBe(1)
      expect(otherPreview.body.data.preview.infoBlocks[0][0].value).not.toBe(
        'Adwoa Mensah Akosua',
      )
    },
    120_000,
  )

  it(
    'persists an awaiting-acceptance marker and never regenerates unaccepted results',
    async () => {
      data.submissions[0]!.status = 'SUBMITTED'
      const firstSubjectId = data.subjects[0]!.id

      const recovery = app.locals.reportRecoveryService as {
        onSourceDataChanged(trigger: Record<string, unknown>): Promise<unknown>
      }
      await recovery.onSourceDataChanged({
        schoolId,
        academicYearId: ids.yearId,
        academicTermId: ids.termId,
        classId: ids.classId,
        reason: 'ASSESSMENT_SOURCE_CHANGED',
      })

      const queued = await listRefreshTasks()
      expect(queued).toHaveLength(3)
      for (const task of queued) {
        expect(task.status).toBe('FAILED')
        expect(task.attempts).toBe(0)
        expect(task.error).toMatch(/^AWAITING_ACCEPTANCE:/)
      }

      await driveCronUntilSettled(2)
      const afterCron = await listRefreshTasks()
      expect(afterCron).toHaveLength(3)
      for (const task of afterCron) {
        expect(task.status).toBe('FAILED')
        expect(task.attempts).toBe(0)
        expect(task.newVersion).toBeNull()
      }
      expect(reports.versions.size).toBe(3)
      expect(reports.cards.size).toBe(3)
      expect(reports.batches.size).toBe(1)

      const live = await reportService.liveSnapshotsForRefresh(schoolId, {
        academicYearId: ids.yearId,
        academicTermId: ids.termId,
        classId: ids.classId,
      })
      const ada = live.get(adaId)!
      expect(ada.snapshot).not.toBeNull()
      expect(ada.snapshot!.source.acceptedSubmissions).toBe(2)
      const row = ada.snapshot!.academic.subjects.find(
        (subject) => subject.subjectId === firstSubjectId,
      )!
      expect(row).toBeDefined()
      expect(row.classScore).toBeNull()
      expect(row.examScore).toBeNull()
      expect(row.totalScore).toBeNull()
      expect(row.subjectPosition).toBeNull()
      expect(row.grade).toBeNull()
      expect(row.remark).toBeNull()

      // The released version still shows the accepted results.
      const preview = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data`,
      )
      expect(preview.body.data.selectedVersion).toBe(1)
      const mathRow = preview.body.data.preview.academic.rows.find(
        (row: { subject: string }) => row.subject === 'Mathematics',
      ) as { totalScore: string; grade: string } | undefined
      expect(mathRow).toBeDefined()
      expect(mathRow!.totalScore).not.toBe('—')
      expect(mathRow!.totalScore).not.toBe('N/A')
      expect(mathRow!.grade).not.toBe('—')
    },
    120_000,
  )

  it(
    'keeps the last successful report when regeneration storage fails, then retries via cron',
    async () => {
      data.school.name = 'Bright World Academy Updated'
      const recovery = app.locals.reportRecoveryService as {
        onSourceDataChanged(trigger: Record<string, unknown>): Promise<unknown>
      }
      await recovery.onSourceDataChanged({
        schoolId,
        reason: 'SCHOOL_PROFILE_UPDATED',
      })

      const queued = await listRefreshTasks()
      expect(queued).toHaveLength(3)
      for (const task of queued) {
        expect(task.reason).toContain('SCHOOL_IDENTITY_CHANGED')
      }

      const originalPut = storage.putObject.bind(storage)
      storage.putObject = async () => {
        throw new Error('storage unavailable')
      }

      try {
        const refresh = app.locals
          .reportRefreshService as ReportRefreshService
        const failedRun = await refresh.processPending({ budgetMs: 30_000 })
        expect(failedRun.tasksChecked).toBe(3)
        expect(failedRun.tasksRetryScheduled).toBe(3)
        expect(failedRun.tasksFailed).toBe(0)
        expect(failedRun.tasksCompleted).toBe(0)
      } finally {
        storage.putObject = originalPut
      }

      const failedTasks = await listRefreshTasks()
      expect(failedTasks).toHaveLength(3)
      for (const task of failedTasks) {
        expect(task.status).toBe('FAILED')
        expect(task.attempts).toBe(1)
        expect(task.error).toContain('storage unavailable')
        expect(task.state).toBe('RETRY_SCHEDULED')
        expect(task.permanentFailure).toBe(false)
        expect(task.nextAttemptAt).not.toBeNull()
      }
      expect(reports.versions.size).toBe(3)
      expect(reports.cards.size).toBe(3)
      const unchangedCard = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}`,
      )
      expect(unchangedCard.body.data.card.versionCount).toBe(1)
      const unchangedPreview = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data`,
      )
      expect(unchangedPreview.body.data.selectedVersion).toBe(1)
      expect(unchangedPreview.body.data.preview.header.schoolName).toBe(
        'BRIGHT WORLD ACADEMY',
      )

      // The bounded backoff has elapsed; the next scheduled cron run retries.
      refreshNow = new Date(refreshNow.getTime() + 6_000)
      await driveCronUntilSettled()
      const retried = await listRefreshTasks()
      expect(retried).toHaveLength(3)
      for (const task of retried) {
        expect(task.status).toBe('COMPLETED')
        expect(task.attempts).toBe(2)
        expect(task.newVersion).toBe(2)
        expect(task.error).toBeNull()
      }
      expect(reports.versions.size).toBe(6)
      expect(reports.cards.size).toBe(3)
      expect(reports.batches.size).toBe(1)
      const latestPreview = await adminAgent.get(
        `/api/schools/${schoolId}/reports/cards/${adaCardId}/preview-data`,
      )
      expect(latestPreview.body.data.selectedVersion).toBe(2)
      expect(latestPreview.body.data.preview.header.schoolName).toBe(
        'BRIGHT WORLD ACADEMY UPDATED',
      )
    },
    120_000,
  )
})
