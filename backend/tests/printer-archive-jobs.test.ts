import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { HttpError } from '../src/errors/http-error.js'
import { silentNotifier } from '../src/platform/notifications.js'
import { PrinterAccessService } from '../src/printer/service.js'
import { PrinterArchiveService, type PublicPrinterArchiveJob } from '../src/printer/archive-service.js'
import { createMemoryPrinterArchiveRepository } from '../src/printer/archive-memory-repository.js'
import type { PrinterSessionContext } from '../src/printer/repository.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import { ReportService } from '../src/reports/service.js'
import type { ReportSnapshot } from '../src/reports/snapshot.js'
import type { ReportWorkerService } from '../src/reports/worker-service.js'
import {
  MemoryStorageAdapter,
  sha256,
  type StorageAdapter,
} from '../src/storage/storage.js'
import { zipCrc32 } from '../src/reports/zip.js'
import {
  registrationBody,
  TEST_ORIGIN,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakePrinterAccessRepository } from './helpers/fake-printer-repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import { makeReportData } from './helpers/report-fixtures.js'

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

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

interface ParsedZipEntry {
  name: string
  data: Buffer
}

/** Verifies local headers, central directory, CRC32 and stored entry bytes. */
function readZip(buffer: Buffer): ParsedZipEntry[] {
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  const eocd = buffer.lastIndexOf(endSignature)
  expect(eocd).toBeGreaterThanOrEqual(0)

  const count = buffer.readUInt16LE(eocd + 10)
  const centralSize = buffer.readUInt32LE(eocd + 12)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  expect(centralOffset + centralSize).toBe(eocd)

  let offset = centralOffset
  const entries: ParsedZipEntry[] = []

  for (let index = 0; index < count; index += 1) {
    expect(buffer.readUInt32LE(offset)).toBe(0x02014b50)

    const centralCrc = buffer.readUInt32LE(offset + 16)
    const centralCompressed = buffer.readUInt32LE(offset + 20)
    const centralUncompressed = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString('utf8')

    expect(buffer.readUInt32LE(localOffset)).toBe(0x04034b50)
    expect(buffer.readUInt32LE(localOffset + 14)).toBe(centralCrc)
    expect(buffer.readUInt32LE(localOffset + 18)).toBe(centralCompressed)
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const localName = buffer
      .subarray(
        localOffset + 30,
        localOffset + 30 + localNameLength,
      )
      .toString('utf8')
    expect(localName).toBe(name)

    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const data = buffer.subarray(dataStart, dataStart + centralCompressed)
    expect(data.length).toBe(centralCompressed)
    expect(data.length).toBe(centralUncompressed)
    expect(zipCrc32(data)).toBe(centralCrc)

    entries.push({ name, data })
    offset += 46 + nameLength + extraLength + commentLength
  }

  expect(offset).toBe(centralOffset + centralSize)
  return entries
}

interface SyntheticEntry {
  index: number
  pupilName: string
  data: Buffer
}

function syntheticSourceService(entries: SyntheticEntry[]): ReportService {
  const items = entries.map((entry) => {
    const versionId = randomUUID()
    const data = entry.data
    return {
      card: {
        id: `card-${entry.index}`,
        schoolId: 'school-synth',
        academicYearId: 'year-synth',
        academicTermId: 'term-synth',
        classId: 'class-synth',
        className: 'Basic 6',
        pupilId: `pupil-${entry.index}`,
        pupilName: entry.pupilName,
        admissionNumber: `ADM-${String(entry.index).padStart(4, '0')}`,
        currentVersion: 1,
        versionCount: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      version: {
        id: versionId,
        reportCardId: `card-${entry.index}`,
        releaseStatus: 'RELEASED',
        version: 1,
        checksum: sha256(data),
        byteSize: data.length,
        pageCount: 1,
        generatedAt: new Date(),
        generatedByName: 'Test',
        snapshot: {},
        storageKey: `schools/school-synth/source/${versionId}.pdf`,
        batchId: 'batch-synth',
      },
      storageKey: `schools/school-synth/source/${versionId}.pdf`,
      data,
    }
  })

  const fake = {
    async resolveArchiveSources() {
      return {
        items: items.map((item) => ({
          card: item.card,
          version: item.version,
          storageKey: item.storageKey,
        })),
        excluded: [],
      }
    },
    async renderArchiveEntry(
      _actor: unknown,
      source: { version: { id: string }; card: { pupilName: string } },
    ) {
      const found = items.find((item) => item.version.id === source.version.id)
      if (!found) {
        throw new HttpError(404, 'missing synthetic source')
      }
      return {
        data: found.data,
        pageCount: 1,
        checksum: sha256(found.data),
      }
    },
  }

  return fake as unknown as ReportService
}

function syntheticEntries(count: number): SyntheticEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    pupilName: `Pupil ${String(index + 1).padStart(3, '0')}`,
    data: Buffer.from(
      `%PDF-1.4\n% synthetic report ${index + 1}\n${'x'.repeat(200 + (index % 17))}\n%%EOF\n`,
      'utf8',
    ),
  }))
}

function syntheticSession(overrides: Partial<PrinterSessionContext> = {}): PrinterSessionContext {
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000)
  return {
    sessionId: 'session-synth',
    grantId: 'grant-synth',
    sessionExpiresAt: expiresAt,
    sessionRevokedAt: null,
    lastUsedAt: new Date(),
    grantExpiresAt: expiresAt,
    grantRevokedAt: null,
    schoolId: 'school-synth',
    schoolName: 'Synthetic School',
    schoolSlug: 'synthetic-school',
    academicYearId: 'year-synth',
    academicYearName: '2025/2026',
    academicTermId: 'term-synth',
    academicTermName: 'Term 3',
    printerName: 'Synthetic Printer',
    ...overrides,
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('durable printer archive jobs', () => {
  let auth: FakeAuthRepository
  let reports: FakeReportRepository
  let storage: MemoryStorageAdapter
  let reportService: ReportService
  let printerRepo: FakePrinterAccessRepository
  let printerService: PrinterAccessService
  let app: ReturnType<typeof createApp>
  let adminAgent: ReturnType<typeof request.agent>
  let otherAgent: ReturnType<typeof request.agent>
  let schoolA: string
  let schoolB: string
  let ids: HttpIds
  let data: ReportGenerationData
  let generatedBatchId: string

  const cronSecret = 'test-cron-secret'
  const workerStub = {
    run: async () => ({ results: [] }),
  } as unknown as ReportWorkerService

  beforeEach(async () => {
    auth = new FakeAuthRepository()
    reports = new FakeReportRepository()
    storage = new MemoryStorageAdapter()
    reportService = new ReportService({ repository: reports, storage })
    printerRepo = new FakePrinterAccessRepository()
    printerService = new PrinterAccessService(printerRepo, reportService, storage)

    app = createApp({
      authRepository: auth,
      reportRepository: reports,
      reportStorage: storage,
      reportService,
      printerAccessRepository: printerRepo,
      printerAccessService: printerService,
      printerAccessRateLimit: { windowMs: 60_000, max: 100 },
      reportWorkerService: workerStub,
      cronSecret,
      platformNotifier: silentNotifier,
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
    ids = prepareHttpData(data, schoolA)
    reports.data.push(data)

    printerRepo.termScopes.set(`${schoolA}:${ids.yearId}:${ids.termId}`, {
      schoolName: 'Green Valley Academy',
      schoolSlug: 'green-valley-academy',
      academicYearName: '2025/2026',
      academicTermName: 'Term 3',
    })
    printerRepo.termScopes.set(`${schoolB}:${ids.yearId}:${ids.termId}`, {
      schoolName: 'Blue Ridge College',
      schoolSlug: 'blue-ridge-college',
      academicYearName: '2025/2026',
      academicTermName: 'Term 3',
    })

    const generated = await reportService.generate(
      {
        schoolId: schoolA,
        userId: 'admin-a-user',
        membershipId: 'admin-a-membership',
        role: 'SCHOOL_ADMIN',
      },
      {
        academicYearId: ids.yearId,
        academicTermId: ids.termId,
        classId: ids.classId,
        scope: 'CLASS',
      },
      { actorUserId: 'admin-a-user', actorMembershipId: 'admin-a-membership' },
    )
    generatedBatchId = generated.batch.id
    reports.markBatchReleased(generatedBatchId)
  })

  function grantBody(overrides: Record<string, unknown> = {}) {
    return {
      academicYearId: ids.yearId,
      academicTermId: ids.termId,
      printerName: 'City Print & Copy',
      expiresAt: daysFromNow(7),
      ...overrides,
    }
  }

  async function createGrant(overrides: Record<string, unknown> = {}) {
    const response = await adminAgent
      .post(`/api/schools/${schoolA}/reports/printer-grants`)
      .set('Origin', TEST_ORIGIN)
      .send(grantBody(overrides))
    expect(response.status).toBe(201)
    return response.body.data.grant as {
      id: string
      accessCode: string
      status: string
      academicTermId: string
    }
  }

  async function printerSession(
    code: string,
    targetApp: ReturnType<typeof createApp> = app,
  ) {
    const agent = request.agent(targetApp)
    const entered = await agent
      .post('/api/printer/access')
      .set('Origin', TEST_ORIGIN)
      .send({ code })
    expect(entered.status).toBe(200)
    return agent
  }

  function createJobRequest(
    agent: ReturnType<typeof request>,
    body: Record<string, unknown> = {},
  ) {
    return agent
      .post('/api/printer/reports/archive/jobs')
      .set('Origin', TEST_ORIGIN)
      .send(body)
  }

  function driveWorker(jobId: string, targetApp = app) {
    return (targetApp.locals.printerArchiveService as PrinterArchiveService).runWorker({
      jobId,
      timeBudgetMs: 30_000,
    })
  }

  async function addReleasedVersion(
    options: { schoolId?: string; yearId?: string; termId?: string; classId?: string; pupilId?: string } = {},
  ) {
    const schoolId = options.schoolId ?? schoolA
    const cards = [...reports.cards.values()].filter(
      (card) =>
        card.schoolId === schoolId &&
        (!options.pupilId || card.pupilId === options.pupilId),
    )
    expect(cards.length).toBeGreaterThan(0)
    const card = cards[0]!
    const versions = [...reports.versions.values()]
      .filter((version) => version.reportCardId === card.id)
      .sort((left, right) => left.version - right.version)
    const latest = versions[versions.length - 1]!
    return reportService.regenerateReleasedVersion(schoolId, {
      academicYearId: options.yearId ?? card.academicYearId,
      academicTermId: options.termId ?? card.academicTermId,
      classId: options.classId ?? card.classId,
      pupilId: card.pupilId,
      batchId: latest.batchId!,
      snapshot: latest.snapshot as ReportSnapshot,
    })
  }

  it(
    'creates a durable job, exposes polling progress, and downloads a verified ZIP',
    async () => {
      const grant = await createGrant()
      const agent = await printerSession(grant.accessCode)

      const created = await createJobRequest(agent, {})
      expect(created.status).toBe(202)
      const job = created.body.data.job as PublicPrinterArchiveJob
      expect(job.id).toMatch(/^[a-f0-9]{48}$/)
      expect(job.status).toBe('PREPARING')
      expect(job.stage).toBe('Preparing archive')
      expect(job.totalEntries).toBe(3)
      expect(job.completedEntries).toBe(0)
      expect(job.progress).toBe(0)
      expect(job.ready).toBe(false)
      expect(job.downloadToken).toBeNull()
      expect(job.versionSetHash).toMatch(/^[a-f0-9]{64}$/)

      const polled = await agent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      expect(polled.status).toBe(200)
      expect(polled.headers['cache-control']).toBe('no-store')
      expect(polled.body.data.job.status).toBe('PREPARING')
      expect(polled.body.data.job.downloadToken).toBeNull()

      const worker = await driveWorker(job.id)
      expect(worker).toHaveLength(1)
      expect(worker[0]).toMatchObject({
        jobId: job.id,
        processed: 3,
        status: 'READY',
        error: null,
      })

      const ready = await agent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      expect(ready.status).toBe(200)
      const readyJob = ready.body.data.job as PublicPrinterArchiveJob
      expect(readyJob.status).toBe('READY')
      expect(readyJob.stage).toBe('Ready')
      expect(readyJob.ready).toBe(true)
      expect(readyJob.progress).toBe(100)
      expect(readyJob.completedEntries).toBe(3)
      expect(readyJob.totalBytes).toBeGreaterThan(0)
      expect(readyJob.downloadToken).toBeTruthy()
      expect(readyJob.downloadExpiresAt).toBeTruthy()

      const noToken = await agent
        .get(`/api/printer/reports/archive/jobs/${job.id}/download`)
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(noToken.status).toBe(403)

      const wrongToken = await agent
        .get(`/api/printer/reports/archive/jobs/${job.id}/download?token=wrong`)
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(wrongToken.status).toBe(403)

      const downloaded = await agent
        .get(
          `/api/printer/reports/archive/jobs/${job.id}/download?token=${encodeURIComponent(
            readyJob.downloadToken!,
          )}`,
        )
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(downloaded.status).toBe(200)
      expect(downloaded.headers['content-type']).toContain('application/zip')
      expect(downloaded.headers['cache-control']).toBe('private, no-store')
      expect(downloaded.headers['x-report-included-count']).toBe('3')
      const bytes = downloaded.body as Buffer
      expect(Number(downloaded.headers['content-length'])).toBe(bytes.length)

      const entries = readZip(bytes)
      expect(entries).toHaveLength(3)
      expect(new Set(entries.map((entry) => entry.name)).size).toBe(3)
      for (const entry of entries) {
        expect(entry.name).toMatch(/\.pdf$/)
        expect(entry.name).not.toContain('/')
        expect(entry.name).not.toContain('\\')
        expect(entry.data.subarray(0, 5).toString()).toBe('%PDF-')
      }
      const names = entries.map((entry) => entry.name)
      for (const admission of [
        'GVA-2026-001',
        'GVA-2026-002',
        'GVA-2026-003',
      ]) {
        expect(names.some((name) => name.includes(admission))).toBe(true)
      }

      // A completed download returns the job to READY and status reissues a
      // fresh time-limited token rather than exposing a static download URL.
      const after = await agent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      expect(after.body.data.job.status).toBe('READY')
      expect(after.body.data.job.downloadToken).toBeTruthy()
      expect(after.body.data.job.downloadToken).not.toBe(readyJob.downloadToken)

      expect(
        printerRepo.audits.some(
          (entry) =>
            entry.action === 'PRINTER_ARCHIVE_REQUESTED' &&
            entry.entityId === job.id,
        ),
      ).toBe(true)
      expect(
        printerRepo.audits.some(
          (entry) =>
            entry.action === 'PRINTER_ARCHIVE_READY' &&
            entry.entityId === job.id,
        ),
      ).toBe(true)
      expect(
        printerRepo.audits.some(
          (entry) =>
            entry.action === 'PRINTER_ARCHIVE_DOWNLOADED' &&
            entry.entityId === job.id,
        ),
      ).toBe(true)
    },
    30_000,
  )

  it(
    'persists real intermediate progress while a bounded worker resumes across invocations',
    async () => {
      const grant = await createGrant()
      const progressRepo = createMemoryPrinterArchiveRepository()
      const progressService = new PrinterArchiveService({
        repository: progressRepo,
        reports: reportService,
        storage,
        maxEntriesPerRun: 1,
        audit: (entry) => printerRepo.recordAudit(entry),
      })
      const progressApp = createApp({
        authRepository: auth,
        reportRepository: reports,
        reportStorage: storage,
        reportService,
        printerAccessRepository: printerRepo,
        printerAccessService: printerService,
        printerArchiveRepository: progressRepo,
        printerArchiveService: progressService,
        printerAccessRateLimit: { windowMs: 60_000, max: 100 },
        reportWorkerService: workerStub,
        cronSecret,
        platformNotifier: silentNotifier,
      })
      const agent = await printerSession(grant.accessCode, progressApp)
      const created = await createJobRequest(agent, {})
      expect(created.status).toBe(202)
      const jobId = created.body.data.job.id as string

      const first = await driveWorker(jobId, progressApp)
      expect(first[0]).toMatchObject({
        jobId,
        processed: 1,
        status: 'COLLECTING',
      })
      const afterFirst = await agent.get(
        `/api/printer/reports/archive/jobs/${jobId}`,
      )
      expect(afterFirst.status).toBe(200)
      expect(afterFirst.body.data.job).toMatchObject({
        status: 'COLLECTING',
        stage: 'Collecting reports',
        completedEntries: 1,
        totalEntries: 3,
        progress: 33,
        ready: false,
        downloadToken: null,
      })

      const second = await driveWorker(jobId, progressApp)
      expect(second[0]).toMatchObject({
        jobId,
        processed: 1,
        status: 'COLLECTING',
      })
      const afterSecond = await agent.get(
        `/api/printer/reports/archive/jobs/${jobId}`,
      )
      expect(afterSecond.body.data.job).toMatchObject({
        status: 'COLLECTING',
        completedEntries: 2,
        progress: 67,
        ready: false,
      })

      // An incomplete archive can never be downloaded.
      const premature = await agent.get(
        `/api/printer/reports/archive/jobs/${jobId}/download?token=anything`,
      )
      expect(premature.status).toBe(409)

      const third = await driveWorker(jobId, progressApp)
      expect(third[0]).toMatchObject({
        jobId,
        processed: 1,
        status: 'READY',
      })
      const ready = await agent.get(`/api/printer/reports/archive/jobs/${jobId}`)
      expect(ready.body.data.job).toMatchObject({
        status: 'READY',
        completedEntries: 3,
        progress: 100,
        ready: true,
      })
      expect(ready.body.data.job.downloadToken).toBeTruthy()
    },
    30_000,
  )

  it(
    'deduplicates concurrent and repeated create requests for the exact same version set',
    async () => {
      const grant = await createGrant()
      const agent = await printerSession(grant.accessCode)

      const responses = await Promise.all([
        createJobRequest(agent, {}),
        createJobRequest(agent, {}),
        createJobRequest(agent, {}),
      ])
      for (const response of responses) {
        expect(response.status).toBe(202)
      }
      const idsSet = new Set(
        responses.map((response) => response.body.data.job.id as string),
      )
      expect(idsSet.size).toBe(1)
      const jobId = [...idsSet][0]!
      const repository = app.locals.printerArchiveRepository as ReturnType<
        typeof createMemoryPrinterArchiveRepository
      >
      const jobsBefore = await repository.listRunnable(new Date(), 10)
      expect(jobsBefore).toHaveLength(1)

      // Repeated requests while the job is in progress keep returning the same
      // active job and never start a duplicate.
      const repeatedPending = await createJobRequest(agent, {})
      expect(repeatedPending.status).toBe(202)
      expect(repeatedPending.body.data.job.id).toBe(jobId)
      expect(repeatedPending.body.data.job.status).toBe('PREPARING')

      await driveWorker(jobId)

      const repeatedReady = await createJobRequest(agent, {})
      expect(repeatedReady.status).toBe(202)
      expect(repeatedReady.body.data.job.id).toBe(jobId)
      expect(repeatedReady.body.data.job.status).toBe('READY')
      expect(repeatedReady.body.data.job.downloadToken).toBeTruthy()

      const jobs = await repository.findReusable({
        schoolId: schoolA,
        grantId: grant.id,
        scopeKey: 'term',
        versionSetHash: repeatedReady.body.data.job.versionSetHash,
        now: new Date(),
      })
      expect(jobs?.id).toBe(jobId)
      expect(jobs?.attempts).toBe(1)
      expect(
        printerRepo.audits.filter(
          (entry) =>
            entry.action === 'PRINTER_ARCHIVE_REQUESTED' &&
            entry.entityId === jobId,
        ),
      ).toHaveLength(1)

      // Retry on a non-failed job is idempotent and returns the same job.
      const retry = await agent
        .post(`/api/printer/reports/archive/jobs/${jobId}/retry`)
        .set('Origin', TEST_ORIGIN)
        .send({})
      expect(retry.status).toBe(202)
      expect(retry.body.data.job.id).toBe(jobId)
      expect(retry.body.data.job.status).toBe('READY')
    },
    30_000,
  )

  it(
    'expires old jobs and deletes their archive objects when the version set changes',
    async () => {
      const grant = await createGrant()
      const agent = await printerSession(grant.accessCode)

      const oldResponse = await createJobRequest(agent, {})
      const oldJob = oldResponse.body.data.job as PublicPrinterArchiveJob
      await driveWorker(oldJob.id)
      const oldReady = await agent.get(
        `/api/printer/reports/archive/jobs/${oldJob.id}`,
      )
      const oldToken = oldReady.body.data.job.downloadToken as string
      const repository = app.locals.printerArchiveRepository as ReturnType<
        typeof createMemoryPrinterArchiveRepository
      >
      const oldRecord = await repository.find(oldJob.id)
      expect(oldRecord).toBeTruthy()
      const oldKeys = [
        ...oldRecord!.manifest.entries.map((entry) => entry.segmentKey),
        oldRecord!.centralKey,
      ].filter((key): key is string => Boolean(key))
      expect(oldKeys.length).toBe(4)
      for (const key of oldKeys) {
        expect(key.startsWith(`schools/${schoolA}/printer-archives/${oldJob.id}/`)).toBe(true)
        expect(storage.has(key)).toBe(true)
      }

      await addReleasedVersion()

      const newResponse = await createJobRequest(agent, {})
      expect(newResponse.status).toBe(202)
      const newJob = newResponse.body.data.job as PublicPrinterArchiveJob
      expect(newJob.id).not.toBe(oldJob.id)
      expect(newJob.status).toBe('PREPARING')
      expect(newJob.versionSetHash).not.toBe(oldJob.versionSetHash)

      const oldAfter = await repository.find(oldJob.id)
      expect(oldAfter?.status).toBe('EXPIRED')
      for (const key of oldKeys) {
        expect(storage.has(key)).toBe(false)
      }
      const oldDownload = await agent.get(
        `/api/printer/reports/archive/jobs/${oldJob.id}/download?token=${encodeURIComponent(
          oldToken,
        )}`,
      )
      expect(oldDownload.status).toBe(410)
      const oldStatus = await agent.get(
        `/api/printer/reports/archive/jobs/${oldJob.id}`,
      )
      expect(oldStatus.status).toBe(200)
      expect(oldStatus.body.data.job.status).toBe('EXPIRED')

      const worker = await driveWorker(newJob.id)
      expect(worker[0]).toMatchObject({ jobId: newJob.id, status: 'READY' })
    },
    30_000,
  )

  it(
    'fails explicitly when a source PDF is missing and recovers on retry after restoration',
    async () => {
      const grant = await createGrant()
      const agent = await printerSession(grant.accessCode)
      const created = await createJobRequest(agent, {})
      const job = created.body.data.job as PublicPrinterArchiveJob

      const storedVersion = [...reports.versions.values()].find(
        (version) => version.storageKey.includes(`schools/${schoolA}/`),
      )
      expect(storedVersion).toBeTruthy()
      const key = storedVersion!.storageKey
      const original = await storage.getObject(key)
      expect(original).toBeTruthy()
      await storage.deleteObject(key)

      const worker = await driveWorker(job.id)
      expect(worker[0]?.status).toBe('FAILED')
      expect(worker[0]?.error).toContain('missing from private storage')

      const failed = await agent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      expect(failed.status).toBe(200)
      expect(failed.body.data.job.status).toBe('FAILED')
      expect(failed.body.data.job.stage).toBe('Failed')
      expect(failed.body.data.job.ready).toBe(false)
      expect(failed.body.data.job.error).toContain('missing from private storage')
      expect(failed.body.data.job.downloadToken).toBeNull()

      const download = await agent.get(
        `/api/printer/reports/archive/jobs/${job.id}/download?token=anything`,
      )
      expect(download.status).toBe(409)

      await storage.putObject(key, original!, 'application/pdf')
      const retried = await agent
        .post(`/api/printer/reports/archive/jobs/${job.id}/retry`)
        .set('Origin', TEST_ORIGIN)
        .send({})
      expect(retried.status).toBe(202)
      expect(retried.body.data.job.status).toBe('PREPARING')
      expect(retried.body.data.job.error).toBeNull()

      const retryWorker = await driveWorker(job.id)
      expect(retryWorker[0]).toMatchObject({
        jobId: job.id,
        status: 'READY',
      })
      expect(retryWorker[0]?.processed).toBeGreaterThanOrEqual(1)
      const ready = await agent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      expect(ready.body.data.job.status).toBe('READY')
      expect(ready.body.data.job.downloadToken).toBeTruthy()
    },
    30_000,
  )

  it(
    'fails a job if released versions change while it is being prepared',
    async () => {
      const grant = await createGrant()
      const agent = await printerSession(grant.accessCode)
      const created = await createJobRequest(agent, {})
      const job = created.body.data.job as PublicPrinterArchiveJob

      await addReleasedVersion()
      const worker = await driveWorker(job.id)
      expect(worker[0]?.status).toBe('FAILED')
      expect(worker[0]?.error).toContain('Released report versions changed')

      const status = await agent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      expect(status.body.data.job.status).toBe('FAILED')
      const download = await agent.get(
        `/api/printer/reports/archive/jobs/${job.id}/download?token=anything`,
      )
      expect(download.status).toBe(409)

      const fresh = await createJobRequest(agent, {})
      expect(fresh.status).toBe(202)
      expect(fresh.body.data.job.id).not.toBe(job.id)
      expect(fresh.body.data.job.status).toBe('PREPARING')
    },
    30_000,
  )

  it(
    'rejects expired download tokens and refreshes them only for authenticated owners',
    async () => {
      const grant = await createGrant()
      const agent = await printerSession(grant.accessCode)
      const created = await createJobRequest(agent, {})
      const job = created.body.data.job as PublicPrinterArchiveJob
      await driveWorker(job.id)

      const ready = await agent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      const token = ready.body.data.job.downloadToken as string
      const repository = app.locals.printerArchiveRepository as ReturnType<
        typeof createMemoryPrinterArchiveRepository
      >
      await repository.update(job.id, {
        downloadExpiresAt: new Date(Date.now() - 1_000),
      })

      const expired = await agent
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
      expect(expired.status).toBe(403)

      const refreshed = await agent.get(
        `/api/printer/reports/archive/jobs/${job.id}`,
      )
      const freshToken = refreshed.body.data.job.downloadToken as string
      expect(freshToken).toBeTruthy()
      expect(freshToken).not.toBe(token)

      const downloaded = await agent
        .get(
          `/api/printer/reports/archive/jobs/${job.id}/download?token=${encodeURIComponent(
            freshToken,
          )}`,
        )
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(downloaded.status).toBe(200)
      expect(readZip(downloaded.body as Buffer)).toHaveLength(3)
    },
    30_000,
  )

  it(
    'isolates jobs across printer grants, schools and account sessions and rejects expired sessions',
    async () => {
      const firstGrant = await createGrant({ printerName: 'First Press' })
      const secondGrant = await createGrant({ printerName: 'Second Press' })
      const firstAgent = await printerSession(firstGrant.accessCode)
      const secondAgent = await printerSession(secondGrant.accessCode)

      const created = await createJobRequest(firstAgent, {})
      const job = created.body.data.job as PublicPrinterArchiveJob
      await driveWorker(job.id)
      const token = (
        await firstAgent.get(`/api/printer/reports/archive/jobs/${job.id}`)
      ).body.data.job.downloadToken as string

      // Another grant in the same school can never see, retry or download it.
      expect(
        (await secondAgent.get(`/api/printer/reports/archive/jobs/${job.id}`)).status,
      ).toBe(404)
      expect(
        (
          await secondAgent
            .post(`/api/printer/reports/archive/jobs/${job.id}/retry`)
            .set('Origin', TEST_ORIGIN)
            .send({})
        ).status,
      ).toBe(404)
      expect(
        (
          await secondAgent.get(
            `/api/printer/reports/archive/jobs/${job.id}/download?token=${encodeURIComponent(
              token,
            )}`,
          )
        ).status,
      ).toBe(404)

      // A normal school-admin session cookie cannot authenticate printer routes.
      expect(
        (
          await adminAgent.get(`/api/printer/reports/archive/jobs/${job.id}`)
        ).status,
      ).toBe(401)
      expect(
        (
          await adminAgent
            .post('/api/printer/reports/archive/jobs')
            .set('Origin', TEST_ORIGIN)
            .send({})
        ).status,
      ).toBe(401)

      // A different school's printer cannot reach the job either.
      const dataB = makeReportData({ schoolName: 'Blue Ridge College' })
      const idsB = prepareHttpData(dataB, schoolB)
      reports.data.push(dataB)
      printerRepo.termScopes.set(`${schoolB}:${idsB.yearId}:${idsB.termId}`, {
        schoolName: 'Blue Ridge College',
        schoolSlug: 'blue-ridge-college',
        academicYearName: '2025/2026',
        academicTermName: 'Term 3',
      })
      const generatedB = await reportService.generate(
        {
          schoolId: schoolB,
          userId: 'admin-b-user',
          membershipId: 'admin-b-membership',
          role: 'SCHOOL_ADMIN',
        },
        {
          academicYearId: idsB.yearId,
          academicTermId: idsB.termId,
          classId: idsB.classId,
          scope: 'CLASS',
        },
        { actorUserId: 'admin-b-user', actorMembershipId: 'admin-b-membership' },
      )
      reports.markBatchReleased(generatedB.batch.id)
      const grantBResponse = await otherAgent
        .post(`/api/schools/${schoolB}/reports/printer-grants`)
        .set('Origin', TEST_ORIGIN)
        .send({
          academicYearId: idsB.yearId,
          academicTermId: idsB.termId,
          printerName: 'Blue Ridge Printers',
          expiresAt: daysFromNow(7),
        })
      expect(grantBResponse.status).toBe(201)
      const printerB = await printerSession(
        grantBResponse.body.data.grant.accessCode,
      )
      expect(
        (await printerB.get(`/api/printer/reports/archive/jobs/${job.id}`)).status,
      ).toBe(404)
      expect(
        (
          await printerB.get(
            `/api/printer/reports/archive/jobs/${job.id}/download?token=${encodeURIComponent(
              token,
            )}`,
          )
        ).status,
      ).toBe(404)

      // A malformed/unknown job id is a clean 404 for the owner.
      expect(
        (await firstAgent.get('/api/printer/reports/archive/jobs/not-a-job')).status,
      ).toBe(404)

      // School B creates its own independent job in its own term.
      const createdB = await createJobRequest(printerB, {})
      expect(createdB.status).toBe(202)
      expect(createdB.body.data.job.id).not.toBe(job.id)
      expect(createdB.body.data.job.academicTermId).toBe(idsB.termId)

      // An idle-expired printer session is rejected before any job access.
      const storedSession = [...printerRepo.sessions.values()].find(
        (item) => item.grantId === firstGrant.id && item.revokedAt === null,
      )
      expect(storedSession).toBeDefined()
      if (storedSession) {
        storedSession.lastUsedAt = new Date(
          Date.now() - (30 * 60 + 60) * 1000,
        )
      }
      const expiredSession = await firstAgent.get(
        `/api/printer/reports/archive/jobs/${job.id}`,
      )
      expect(expiredSession.status).toBe(401)
      expect(expiredSession.body.error.code).toBe('printer_session_expired')
    },
    45_000,
  )

  it(
    'drives pending archive jobs through the protected cron continuation endpoint',
    async () => {
      const grant = await createGrant()
      const agent = await printerSession(grant.accessCode)
      const created = await createJobRequest(agent, {})
      const job = created.body.data.job as PublicPrinterArchiveJob
      expect(job.status).toBe('PREPARING')

      const missing = await request(app).post('/api/internal/reports').send({})
      expect(missing.status).toBe(401)
      const wrong = await request(app)
        .post('/api/internal/reports')
        .set('Authorization', 'Bearer wrong-secret')
        .send({})
      expect(wrong.status).toBe(401)

      const disabledApp = createApp({
        authRepository: auth,
        reportRepository: reports,
        reportStorage: storage,
        reportService,
        printerAccessRepository: printerRepo,
        printerAccessService: printerService,
        reportWorkerService: workerStub,
        cronSecret: '',
        platformNotifier: silentNotifier,
      })
      const disabled = await request(disabledApp)
        .post('/api/internal/reports')
        .send({})
      expect(disabled.status).toBe(503)

      const cron = await request(app)
        .post('/api/internal/reports')
        .set('Authorization', `Bearer ${cronSecret}`)
        .send({})
      expect(cron.status).toBe(200)

      // No browser or worker call touched this job: the protected scheduler
      // continuation completed it and it is immediately downloadable.
      const status = await agent.get(
        `/api/printer/reports/archive/jobs/${job.id}`,
      )
      expect(status.status).toBe(200)
      expect(status.body.data.job.status).toBe('READY')
      expect(status.body.data.job.downloadToken).toBeTruthy()

      const downloaded = await agent
        .get(
          `/api/printer/reports/archive/jobs/${job.id}/download?token=${encodeURIComponent(
            status.body.data.job.downloadToken,
          )}`,
        )
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => callback(null, Buffer.concat(chunks)))
        })
      expect(downloaded.status).toBe(200)
      expect(readZip(downloaded.body as Buffer)).toHaveLength(3)
    },
    30_000,
  )

  it(
    'packages hundreds of reports without reloading the whole archive into memory',
    async () => {
      const entries = syntheticEntries(250)
      const repository = createMemoryPrinterArchiveRepository()
      const service = new PrinterArchiveService({
        repository,
        reports: syntheticSourceService(entries),
        storage,
      })
      const session = syntheticSession()

      const job = await service.create(session)
      expect(job.totalEntries).toBe(250)
      expect(job.status).toBe('PREPARING')

      const firstPass = await service.runWorker({
        jobId: job.id,
        timeBudgetMs: 60_000,
      })
      expect(firstPass[0]).toMatchObject({
        jobId: job.id,
        processed: 200,
        status: 'COLLECTING',
      })
      const secondPass = await service.runWorker({
        jobId: job.id,
        timeBudgetMs: 60_000,
      })
      expect(secondPass[0]).toMatchObject({
        jobId: job.id,
        processed: 50,
        status: 'READY',
      })

      const ready = await service.status(session, job.id)
      expect(ready.status).toBe('READY')
      expect(ready.downloadToken).toBeTruthy()

      const download = await service.prepareDownload(
        session,
        job.id,
        ready.downloadToken,
      )
      expect(download.keys).toHaveLength(251)
      const chunks: Buffer[] = []
      for (const key of download.keys) {
        const chunk = await storage.getObject(key)
        expect(chunk).toBeTruthy()
        chunks.push(chunk!)
      }
      const archive = Buffer.concat(chunks)
      expect(archive.length).toBe(download.byteSize)

      const parsed = readZip(archive)
      expect(parsed).toHaveLength(250)
      expect(new Set(parsed.map((entry) => entry.name)).size).toBe(250)
      const sample = new Map(entries.map((entry) => [entry.index, entry]))
      for (const [index, parsedEntry] of parsed.entries()) {
        expect(parsedEntry.name).toContain(
          `Pupil ${String(index + 1).padStart(3, '0')}`,
        )
        expect(parsedEntry.data.equals(sample.get(index)!.data)).toBe(true)
      }
      const record = await repository.find(job.id)
      expect(record?.checksum).toMatch(/^[a-f0-9]{64}$/)
      expect(record?.objectKey).toBe(`schools/school-synth/printer-archives/${job.id}/`)
    },
    60_000,
  )

  it(
    'uses bounded sequential storage access and resumes after a persisted time budget',
    async () => {
      const entries = syntheticEntries(5)
      const delayedStorage: StorageAdapter = {
        putObject: async (...args) => {
          active += 1
          peak = Math.max(peak, active)
          try {
            await delay(4)
            return await storage.putObject(...args)
          } finally {
            active -= 1
          }
        },
        getObject: async (...args) => {
          active += 1
          peak = Math.max(peak, active)
          try {
            await delay(4)
            return await storage.getObject(...args)
          } finally {
            active -= 1
          }
        },
        statObject: async (...args) => {
          active += 1
          peak = Math.max(peak, active)
          try {
            return await storage.statObject(...args)
          } finally {
            active -= 1
          }
        },
        deleteObject: async (...args) => storage.deleteObject(...args),
        healthCheck: async () => storage.healthCheck(),
      }
      let active = 0
      let peak = 0

      const repository = createMemoryPrinterArchiveRepository()
      const service = new PrinterArchiveService({
        repository,
        reports: syntheticSourceService(entries),
        storage: delayedStorage,
        maxEntriesPerRun: 2,
      })
      const session = syntheticSession()
      const job = await service.create(session)

      const first = await service.runWorker({ jobId: job.id, timeBudgetMs: 30_000 })
      expect(first[0]).toMatchObject({ processed: 2, status: 'COLLECTING' })
      const afterFirst = await repository.find(job.id)
      expect(afterFirst?.completedEntries).toBe(2)
      expect(afterFirst?.workerLeaseUntil).toBeNull()
      expect(afterFirst?.workerOwner).toBeNull()
      expect(afterFirst?.centralKey).toBeNull()
      await expect(
        service.prepareDownload(session, job.id, 'anything'),
      ).rejects.toMatchObject({ statusCode: 409 })

      const second = await service.runWorker({ jobId: job.id, timeBudgetMs: 30_000 })
      expect(second[0]).toMatchObject({ processed: 2, status: 'COLLECTING' })
      const third = await service.runWorker({ jobId: job.id, timeBudgetMs: 30_000 })
      expect(third[0]).toMatchObject({ processed: 1, status: 'READY' })
      expect(peak).toBe(1)

      const ready = await service.status(session, job.id)
      const download = await service.prepareDownload(
        session,
        job.id,
        ready.downloadToken,
      )
      const parts = await Promise.all(
        download.keys.map((key) => storage.getObject(key)),
      )
      const archive = Buffer.concat(
        parts.filter((part): part is Buffer => part !== null),
      )
      const parsed = readZip(archive)
      expect(parsed).toHaveLength(5)
      expect(parsed.map((entry) => entry.data.toString())).toEqual(
        entries.map((entry) => entry.data.toString()),
      )
    },
    30_000,
  )

  it(
    'stops a worker at its time budget and clears the lease for the next invocation',
    async () => {
      const entries = syntheticEntries(5)
      let nowMs = Date.parse('2026-12-21T00:00:00.000Z')
      const clock = () => new Date(nowMs)
      const advancingStorage: StorageAdapter = {
        putObject: async (...args) => {
          nowMs += 60_000
          return storage.putObject(...args)
        },
        getObject: async (...args) => storage.getObject(...args),
        statObject: async (...args) => storage.statObject(...args),
        deleteObject: async (...args) => storage.deleteObject(...args),
        healthCheck: async () => storage.healthCheck(),
      }
      const repository = createMemoryPrinterArchiveRepository(clock)
      const service = new PrinterArchiveService({
        repository,
        reports: syntheticSourceService(entries),
        storage: advancingStorage,
        now: clock,
      })
      const session = syntheticSession({
        sessionExpiresAt: new Date('2026-12-22T00:00:00.000Z'),
        grantExpiresAt: new Date('2026-12-22T00:00:00.000Z'),
      })
      const job = await service.create(session)

      const first = await service.runWorker({ jobId: job.id, timeBudgetMs: 1 })
      expect(first[0]).toMatchObject({ processed: 1, status: 'COLLECTING' })
      const partial = await repository.find(job.id)
      expect(partial?.status).toBe('COLLECTING')
      expect(partial?.workerLeaseUntil).toBeNull()
      expect(partial?.completedEntries).toBe(1)

      let runs = 1
      let status = first[0]!.status
      while (status !== 'READY' && runs < 8) {
        const next = await service.runWorker({
          jobId: job.id,
          timeBudgetMs: 1,
        })
        runs += 1
        status = next[0]!.status
        expect(next[0]!.processed).toBeGreaterThanOrEqual(1)
      }
      expect(status).toBe('READY')
      expect(runs).toBe(5)
      const ready = await repository.find(job.id)
      expect(ready?.completedEntries).toBe(5)
      expect(ready?.totalEntries).toBe(5)
    },
    30_000,
  )

  it(
    'expires jobs, removes only their private objects and rejects late access',
    async () => {
      const entries = syntheticEntries(3)
      let now = new Date('2026-12-21T00:00:00.000Z')
      const clock = () => now
      const repository = createMemoryPrinterArchiveRepository(clock)
      const service = new PrinterArchiveService({
        repository,
        reports: syntheticSourceService(entries),
        storage,
        now: clock,
        jobTtlMs: 5_000,
        downloadTtlMs: 1_000,
      })
      const session = syntheticSession({
        sessionExpiresAt: new Date('2026-12-22T00:00:00.000Z'),
        grantExpiresAt: new Date('2026-12-22T00:00:00.000Z'),
      })

      await storage.putObject(
        'schools/school-synth/other/keep.pdf',
        Buffer.from('%PDF-keep'),
        'application/pdf',
      )
      await storage.putObject(
        'schools/other-school/printer-archives/foreign/entries/0.zip',
        Buffer.from('keep'),
        'application/octet-stream',
      )

      const job = await service.create(session)
      await service.runWorker({ jobId: job.id, timeBudgetMs: 30_000 })
      const ready = await service.status(session, job.id)
      expect(ready.status).toBe('READY')
      const token = ready.downloadToken!
      const record = await repository.find(job.id)
      const jobKeys = [
        ...record!.manifest.entries.map((entry) => entry.segmentKey),
        record!.centralKey,
      ].filter((key): key is string => Boolean(key))
      expect(jobKeys.length).toBe(4)
      for (const key of jobKeys) {
        expect(storage.has(key)).toBe(true)
      }

      // Download token expires before the job itself.
      now = new Date(now.getTime() + 2_000)
      await expect(
        service.prepareDownload(session, job.id, token),
      ).rejects.toMatchObject({ statusCode: 403 })
      expect((await service.status(session, job.id)).downloadToken).toBeTruthy()

      // Job expires: cleanup removes only its own archive prefix.
      now = new Date(now.getTime() + 10_000)
      const cleaned = await service.cleanupExpired(10)
      expect(cleaned).toBe(1)
      const expired = await repository.find(job.id)
      expect(expired?.status).toBe('EXPIRED')
      expect(expired?.centralKey).toBeNull()
      expect(
        expired?.manifest.entries.every((entry) => entry.segmentKey === null),
      ).toBe(true)
      for (const key of jobKeys) {
        expect(storage.has(key)).toBe(false)
      }
      expect(storage.has('schools/school-synth/other/keep.pdf')).toBe(true)
      expect(
        storage.has('schools/other-school/printer-archives/foreign/entries/0.zip'),
      ).toBe(true)

      const status = await service.status(session, job.id)
      expect(status.status).toBe('EXPIRED')
      expect(status.ready).toBe(false)
      expect(status.downloadToken).toBeNull()
      await expect(
        service.prepareDownload(session, job.id, token),
      ).rejects.toMatchObject({ statusCode: 410 })
      await expect(service.retry(session, job.id)).rejects.toMatchObject({
        statusCode: 410,
      })
    },
    30_000,
  )
})
