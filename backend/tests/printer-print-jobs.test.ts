import { randomUUID } from 'node:crypto'
import express from 'express'
import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { HttpError } from '../src/errors/http-error.js'
import {
  requestTimingMiddleware,
  withTiming,
} from '../src/lib/timing.js'
import { silentNotifier } from '../src/platform/notifications.js'
import { PrinterAccessService } from '../src/printer/service.js'
import {
  PrinterArchiveService,
  type PublicPrinterArchiveJob,
} from '../src/printer/archive-service.js'
import { createMemoryPrinterArchiveRepository } from '../src/printer/archive-memory-repository.js'
import type { PrinterSessionContext } from '../src/printer/repository.js'
import type { ReportActor } from '../src/reports/repository.js'
import type { ReportService } from '../src/reports/service.js'
import type { ReportWorkerService } from '../src/reports/worker-service.js'
import {
  MemoryStorageAdapter,
  sha256,
  StorageTimeoutError,
  type StorageAdapter,
} from '../src/storage/storage.js'
import {
  registrationBody,
  TEST_ORIGIN,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakePrinterAccessRepository } from './helpers/fake-printer-repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'

interface PrintTestEntry {
  index: number
  version: number
  pupilName: string
  admissionNumber: string
  className: string
  classId: string
  schoolId: string
  pageCount: number
  actualPageCount: number
  widths: number[]
  data: Buffer
}

interface SourceState {
  schoolId: string
  yearId: string
  termId: string
  entries: PrintTestEntry[]
}

function makeClock(start = '2026-12-21T00:00:00.000Z') {
  let nowMs = Date.parse(start)

  return {
    now: () => new Date(nowMs),
    advance: (ms: number) => {
      nowMs += ms
    },
  }
}

async function makePdf(widths: number[]): Promise<Buffer> {
  const document = await PDFDocument.create()

  for (const width of widths) {
    document.addPage([width, width + 10])
  }

  return Buffer.from(await document.save())
}

async function makeTestEntries(
  count: number,
  options: {
    schoolId?: string
    yearId?: string
    termId?: string
    classId?: string
    className?: string
    widthsPerEntry?: (index: number) => number[]
  } = {},
): Promise<PrintTestEntry[]> {
  const entries: PrintTestEntry[] = []

  for (let index = 0; index < count; index += 1) {
    const widths = options.widthsPerEntry
      ? options.widthsPerEntry(index)
      : [200 + index * 10]
    const data = await makePdf(widths)

    entries.push({
      index,
      version: 1,
      pupilName: `Pupil ${String(index + 1).padStart(2, '0')}`,
      admissionNumber: `ADM-${String(index + 1).padStart(4, '0')}`,
      className: options.className ?? 'Basic 6',
      classId: options.classId ?? 'class-print',
      schoolId: options.schoolId ?? 'school-print',
      pageCount: widths.length,
      actualPageCount: widths.length,
      widths,
      data,
    })
  }

  return entries
}

async function pdfPageWidths(data: Buffer): Promise<number[]> {
  const document = await PDFDocument.load(data)
  return document
    .getPages()
    .map((page) => Math.round(page.getWidth()))
}

function makeSession(
  state: SourceState,
  overrides: Partial<PrinterSessionContext> = {},
): PrinterSessionContext {
  const expiresAt = new Date('2030-01-01T00:00:00.000Z')

  return {
    sessionId: 'session-print',
    grantId: 'grant-print',
    sessionExpiresAt: expiresAt,
    sessionRevokedAt: null,
    lastUsedAt: new Date('2026-12-21T00:00:00.000Z'),
    grantExpiresAt: expiresAt,
    grantRevokedAt: null,
    schoolId: state.schoolId,
    schoolName: 'Print Test School',
    schoolSlug: 'print-test-school',
    academicYearId: state.yearId,
    academicYearName: '2025/2026',
    academicTermId: state.termId,
    academicTermName: 'Term 3',
    printerName: 'Test Printer',
    ...overrides,
  }
}

function createSource(
  state: SourceState,
  hooks: {
    onResolve?: () => void
    onRender?: (
      source: {
        card: { id: string; pupilName: string }
        version: { id: string; version: number }
      },
      call: number,
    ) => Promise<void> | void
  } = {},
) {
  let resolveCalls = 0
  let renderCalls = 0

  const service = {
    async planReportCollection(
      _actor: ReportActor,
      filter: { academicTermId?: string; classId?: string },
    ) {
      const selected = state.entries.filter(
        (entry) =>
          entry.classId === (filter.classId ?? entry.classId) &&
          state.termId === (filter.academicTermId ?? state.termId),
      )

      return {
        academicTermId: state.termId,
        classId: filter.classId ?? null,
        totalCards: selected.length,
        included: selected.map((entry) => ({
          reportCardId: `card-${entry.index}`,
          pupilName: entry.pupilName,
          admissionNumber: entry.admissionNumber,
          className: entry.className,
          version: entry.version,
          pageCount: entry.pageCount,
        })),
        excluded: [],
      }
    },

    async resolveArchiveSources(
      _actor: ReportActor,
      filter: { academicTermId?: string; classId?: string },
    ) {
      resolveCalls += 1
      hooks.onResolve?.()
      const selected = state.entries.filter(
        (entry) =>
          entry.classId === (filter.classId ?? entry.classId) &&
          state.termId === (filter.academicTermId ?? state.termId),
      )

      return {
        items: selected.map((entry) => {
          const storageKey = `schools/${state.schoolId}/source/${entry.index}-v${entry.version}.pdf`

          return {
            card: {
              id: `card-${entry.index}`,
              schoolId: state.schoolId,
              academicYearId: state.yearId,
              academicTermId: state.termId,
              classId: entry.classId,
              className: entry.className,
              pupilId: `pupil-${entry.index}`,
              pupilName: entry.pupilName,
              admissionNumber: entry.admissionNumber,
              currentVersion: entry.version,
              versionCount: entry.version,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            },
            version: {
              id: `version-${entry.index}-${entry.version}`,
              reportCardId: `card-${entry.index}`,
              releaseStatus: 'RELEASED',
              version: entry.version,
              checksum: sha256(entry.data),
              byteSize: entry.data.length,
              pageCount: entry.pageCount,
              generatedAt: new Date(0),
              generatedByName: 'Test',
              snapshot: {},
              storageKey,
              batchId: 'batch-test',
            },
            storageKey,
          }
        }),
        excluded: [],
      }
    },

    async renderArchiveEntry(
      _actor: ReportActor,
      source: {
        card: { id: string; pupilName: string }
        version: { id: string; version: number }
      },
    ) {
      const call = renderCalls
      renderCalls += 1
      await hooks.onRender?.(source, call)
      const match = /^card-(\d+)$/.exec(source.card.id)
      const entry = match
        ? state.entries.find((item) => item.index === Number(match[1]))
        : undefined

      if (!entry) {
        throw new HttpError(
          404,
          `Report PDF for ${source.card.pupilName} is missing from private storage.`,
        )
      }

      return {
        data: entry.data,
        pageCount: entry.actualPageCount,
        checksum: sha256(entry.data),
      }
    },
  }

  return {
    service: service as unknown as ReportService,
    getResolveCalls: () => resolveCalls,
    getRenderCalls: () => renderCalls,
  }
}

describe('durable printer print jobs', () => {
  it('builds one verified print-ready PDF in pinned report/page order', async () => {
    const entries = await makeTestEntries(3, {
      widthsPerEntry: (index) =>
        index === 0 ? [200, 201] : index === 1 ? [210] : [220, 230],
    })
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    const source = createSource(state)
    const storage = new MemoryStorageAdapter()
    const repository = createMemoryPrinterArchiveRepository()
    const service = new PrinterArchiveService({
      repository,
      reports: source.service,
      storage,
    })
    const session = makeSession(state)

    const job = await service.create(session, undefined, {
      jobType: 'BULK_PRINT',
    })
    expect(job.jobType).toBe('BULK_PRINT')
    expect(job.status).toBe('PREPARING')
    expect(job.stage).toBe('Preparing print job')
    expect(job.fileName).toBe('term-reports.pdf')
    expect(job.totalEntries).toBe(3)

    const pass = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(pass[0]).toMatchObject({
      jobId: job.id,
      status: 'READY',
      error: null,
    })

    const prefix = `schools/school-print/printer-archives/${job.id}/`
    const record = await repository.find(job.id)
    const finalKey = `${prefix}print.pdf`
    expect(record).toMatchObject({
      status: 'READY',
      jobType: 'BULK_PRINT',
      objectKey: finalKey,
      centralKey: null,
      completedEntries: 3,
      totalEntries: 3,
      includedCount: 3,
      error: null,
      errorCategory: null,
      failureCount: 0,
    })
    expect(record?.manifest.assembly).toEqual({
      assembledEntries: 3,
      workingKey: null,
    })
    expect(storage.has(finalKey)).toBe(true)
    expect(storage.has(`${prefix}print/working.pdf`)).toBe(false)
    expect(record?.manifest.entries.map((entry) => entry.segmentKey)).toEqual([
      `${prefix}entries/0.pdf`,
      `${prefix}entries/1.pdf`,
      `${prefix}entries/2.pdf`,
    ])

    const finalBytes = await storage.getObject(finalKey)
    expect(finalBytes).toBeTruthy()
    expect(sha256(finalBytes!)).toBe(record?.checksum)
    expect(finalBytes?.length).toBe(record?.byteSize)
    expect(await pdfPageWidths(finalBytes!)).toEqual([
      200, 201, 210, 220, 230,
    ])

    const status = await service.status(session, job.id)
    expect(status).toMatchObject({
      status: 'READY',
      stage: 'Ready',
      ready: true,
      progress: 100,
    })
    expect(status.downloadToken).toBeTruthy()

    await expect(
      service.prepareDownload(session, job.id, null),
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      service.prepareDownload(session, job.id, 'wrong-token'),
    ).rejects.toMatchObject({ statusCode: 403 })

    const download = await service.prepareDownload(
      session,
      job.id,
      status.downloadToken,
    )
    expect(download.keys).toEqual([finalKey])
    expect(download.fileName).toBe('term-reports.pdf')
    expect(download.byteSize).toBe(record?.byteSize)
    expect((await repository.find(job.id))?.status).toBe('DOWNLOADING')

    // A dropped connection or tab close after the job became DOWNLOADING must
    // not strand the output: status issues a fresh token and download resumes.
    const recovered = await service.status(session, job.id)
    expect(recovered).toMatchObject({
      status: 'DOWNLOADING',
      ready: true,
    })
    expect(recovered.downloadToken).toBeTruthy()
    const resumed = await service.prepareDownload(
      session,
      job.id,
      recovered.downloadToken,
    )
    expect(resumed.keys).toEqual([finalKey])

    await service.finishDownload(job.id)
    expect((await repository.find(job.id))?.status).toBe('READY')
  })

  it('dedupes print jobs separately from ZIP jobs and per requester', async () => {
    const entries = await makeTestEntries(2)
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    const source = createSource(state)
    const storage = new MemoryStorageAdapter()
    const repository = createMemoryPrinterArchiveRepository()
    const service = new PrinterArchiveService({
      repository,
      reports: source.service,
      storage,
    })
    const sessionA = makeSession(state, {
      grantId: 'grant-a',
      sessionId: 'session-a',
    })
    const sessionB = makeSession(state, {
      grantId: 'grant-b',
      sessionId: 'session-b',
    })

    const print = await service.create(sessionA, undefined, {
      jobType: 'BULK_PRINT',
    })
    const repeated = await service.create(sessionA, undefined, {
      jobType: 'BULK_PRINT',
    })
    expect(repeated.id).toBe(print.id)

    const zip = await service.create(sessionA, undefined, {
      jobType: 'BULK_ZIP_DOWNLOAD',
    })
    expect(zip.id).not.toBe(print.id)
    expect(zip.jobType).toBe('BULK_ZIP_DOWNLOAD')
    expect(zip.fileName).toBe('term-reports.zip')

    const otherGrant = await service.create(sessionB, undefined, {
      jobType: 'BULK_PRINT',
    })
    expect(otherGrant.id).not.toBe(print.id)

    const classPrint = await service.create(sessionA, 'class-print', {
      jobType: 'BULK_PRINT',
    })
    expect(classPrint.id).not.toBe(print.id)
    expect(classPrint.fileName).toMatch(/^class-.+-reports\.pdf$/)

    await service.runWorker({ jobId: print.id, timeBudgetMs: 30_000 })
    const oldRecord = await repository.find(print.id)
    const oldKeys = [
      ...oldRecord!.manifest.entries.map((entry) => entry.segmentKey),
      oldRecord!.objectKey,
    ].filter((key): key is string => Boolean(key))
    expect(oldKeys.length).toBe(3)
    for (const key of oldKeys) {
      expect(storage.has(key)).toBe(true)
    }

    // Changing a released report version supersedes only the old print job.
    entries[0]!.data = await makePdf([300])
    entries[0]!.widths = [300]
    const changed = await service.create(sessionA, undefined, {
      jobType: 'BULK_PRINT',
    })
    expect(changed.id).not.toBe(print.id)
    expect((await repository.find(print.id))?.status).toBe('EXPIRED')
    expect((await repository.find(zip.id))?.status).toBe('PREPARING')
    for (const key of oldKeys) {
      expect(storage.has(key)).toBe(false)
    }
  })

  it('discovers and completes both pending BULK_PRINT and ZIP jobs', async () => {
    const entries = await makeTestEntries(2)
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    const source = createSource(state)
    const storage = new MemoryStorageAdapter()
    const repository = createMemoryPrinterArchiveRepository()
    const service = new PrinterArchiveService({
      repository,
      reports: source.service,
      storage,
    })
    const session = makeSession(state)

    const print = await service.create(session, undefined, {
      jobType: 'BULK_PRINT',
    })
    const zip = await service.create(session, undefined, {
      jobType: 'BULK_ZIP_DOWNLOAD',
    })

    const results = await service.runWorker({
      maxJobs: 4,
      timeBudgetMs: 30_000,
    })
    expect(results).toHaveLength(2)
    expect(new Set(results.map((item) => item.jobId))).toEqual(
      new Set([print.id, zip.id]),
    )
    expect(results.every((item) => item.status === 'READY')).toBe(true)

    expect((await repository.find(print.id))?.objectKey).toBe(
      `schools/school-print/printer-archives/${print.id}/print.pdf`,
    )
    expect((await repository.find(zip.id))?.centralKey).toBe(
      `schools/school-print/printer-archives/${zip.id}/central.zip`,
    )
  })

  it('rejects corrupt source PDFs and pinned page-count mismatches', async () => {
    const invalidEntries = await makeTestEntries(1)
    invalidEntries[0]!.data = Buffer.from(
      '%PDF-1.4\n% corrupt payload\n%%EOF\n',
    )
    const invalidState: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries: invalidEntries,
    }
    const invalidSource = createSource(invalidState)
    const invalidStorage = new MemoryStorageAdapter()
    const invalidRepository = createMemoryPrinterArchiveRepository()
    const invalidService = new PrinterArchiveService({
      repository: invalidRepository,
      reports: invalidSource.service,
      storage: invalidStorage,
    })
    const invalidJob = await invalidService.create(
      makeSession(invalidState),
      undefined,
      { jobType: 'BULK_PRINT' },
    )
    const invalidPass = await invalidService.runWorker({
      jobId: invalidJob.id,
      timeBudgetMs: 30_000,
    })
    expect(invalidPass[0]?.status).toBe('FAILED')
    const invalidRecord = await invalidRepository.find(invalidJob.id)
    expect(invalidRecord).toMatchObject({
      status: 'FAILED',
      errorCategory: 'INVALID_PDF',
      objectKey: null,
    })
    expect(invalidRecord?.error).toMatch(/invalid or corrupt/i)
    expect(invalidRecord?.failureCount).toBe(0)
    expect(
      invalidStorage.has(
        `schools/school-print/printer-archives/${invalidJob.id}/print.pdf`,
      ),
    ).toBe(false)

    const mismatchEntries = await makeTestEntries(1, {
      widthsPerEntry: () => [240],
    })
    mismatchEntries[0]!.pageCount = 2
    const mismatchState: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries: mismatchEntries,
    }
    const mismatchSource = createSource(mismatchState)
    const mismatchStorage = new MemoryStorageAdapter()
    const mismatchRepository = createMemoryPrinterArchiveRepository()
    const mismatchService = new PrinterArchiveService({
      repository: mismatchRepository,
      reports: mismatchSource.service,
      storage: mismatchStorage,
    })
    const mismatchJob = await mismatchService.create(
      makeSession(mismatchState),
      undefined,
      { jobType: 'BULK_PRINT' },
    )
    const mismatchPass = await mismatchService.runWorker({
      jobId: mismatchJob.id,
      timeBudgetMs: 30_000,
    })
    expect(mismatchPass[0]?.status).toBe('FAILED')
    const mismatchRecord = await mismatchRepository.find(mismatchJob.id)
    expect(mismatchRecord?.status).toBe('FAILED')
    expect(mismatchRecord?.error).toMatch(/page count does not match/i)
    expect(mismatchRecord?.errorCategory).toBe('HTTP_500')
  })

  it('resumes bounded print assembly from a private checkpoint', async () => {
    const entries = await makeTestEntries(5)
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    const source = createSource(state)
    const storage = new MemoryStorageAdapter()
    const repository = createMemoryPrinterArchiveRepository()
    const service = new PrinterArchiveService({
      repository,
      reports: source.service,
      storage,
      maxEntriesPerRun: 2,
    })
    const session = makeSession(state)
    const job = await service.create(session, undefined, {
      jobType: 'BULK_PRINT',
    })
    const prefix = `schools/school-print/printer-archives/${job.id}/`
    const workingKey = `${prefix}print/working.pdf`

    const first = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(first[0]).toMatchObject({ processed: 2, status: 'COLLECTING' })
    expect(await repository.find(job.id)).toMatchObject({
      status: 'COLLECTING',
      completedEntries: 2,
      totalEntries: 5,
    })
    expect(storage.has(workingKey)).toBe(false)

    const second = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(second[0]).toMatchObject({ processed: 2, status: 'COLLECTING' })

    const third = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(third[0]).toMatchObject({ processed: 2, status: 'COMPRESSING' })
    const afterThird = await repository.find(job.id)
    expect(afterThird?.manifest.assembly?.assembledEntries).toBe(1)
    expect(afterThird?.manifest.assembly?.workingKey).toBe(workingKey)
    expect(storage.has(workingKey)).toBe(true)
    const partialStatus = await service.status(session, job.id)
    expect(partialStatus).toMatchObject({
      status: 'COMPRESSING',
      stage: 'Assembling print PDF',
      completedEntries: 1,
      totalEntries: 5,
      progress: 20,
      ready: false,
      downloadToken: null,
    })
    await expect(
      service.prepareDownload(session, job.id, 'anything'),
    ).rejects.toMatchObject({ statusCode: 409 })

    const fourth = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(fourth[0]).toMatchObject({ processed: 2, status: 'COMPRESSING' })
    expect((await repository.find(job.id))?.manifest.assembly).toEqual({
      assembledEntries: 3,
      workingKey,
    })

    const fifth = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(fifth[0]).toMatchObject({ processed: 2, status: 'READY' })
    expect(storage.has(workingKey)).toBe(false)
    expect(storage.has(`${prefix}print.pdf`)).toBe(true)
    const ready = await service.status(session, job.id)
    expect(ready).toMatchObject({
      status: 'READY',
      ready: true,
      progress: 100,
    })
    const download = await service.prepareDownload(
      session,
      job.id,
      ready.downloadToken,
    )
    const finalBytes = await storage.getObject(download.keys[0]!)
    expect(await pdfPageWidths(finalBytes!)).toEqual(
      entries.flatMap((entry) => entry.widths),
    )
  })

  it('stops permanently on version, missing-source and integrity failures', async () => {
    // Released version changed while the pinned job was waiting.
    const versionEntries = await makeTestEntries(1)
    const versionState: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries: versionEntries,
    }
    const versionSource = createSource(versionState)
    const versionRepository = createMemoryPrinterArchiveRepository()
    const versionService = new PrinterArchiveService({
      repository: versionRepository,
      reports: versionSource.service,
      storage: new MemoryStorageAdapter(),
    })
    const versionJob = await versionService.create(
      makeSession(versionState),
      undefined,
      { jobType: 'BULK_PRINT' },
    )
    versionEntries[0]!.data = await makePdf([250])
    versionEntries[0]!.widths = [250]
    const versionPass = await versionService.runWorker({
      jobId: versionJob.id,
      timeBudgetMs: 30_000,
    })
    expect(versionPass[0]?.status).toBe('FAILED')
    expect(await versionRepository.find(versionJob.id)).toMatchObject({
      status: 'FAILED',
      errorCategory: 'VERSION_CHANGED',
      failureCount: 0,
    })

    // Source missing from private storage, then restored and explicitly retried.
    const missingEntries = await makeTestEntries(1)
    const missingState: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries: missingEntries,
    }
    let failRender = true
    const missingSource = createSource(missingState, {
      onRender: () => {
        if (failRender) {
          throw new HttpError(
            404,
            'Report PDF for Pupil 01 is missing from private storage.',
          )
        }
      },
    })
    const missingRepository = createMemoryPrinterArchiveRepository()
    const missingService = new PrinterArchiveService({
      repository: missingRepository,
      reports: missingSource.service,
      storage: new MemoryStorageAdapter(),
    })
    const missingSession = makeSession(missingState)
    const missingJob = await missingService.create(missingSession, undefined, {
      jobType: 'BULK_PRINT',
    })
    const missingPass = await missingService.runWorker({
      jobId: missingJob.id,
      timeBudgetMs: 30_000,
    })
    expect(missingPass[0]?.status).toBe('FAILED')
    expect(await missingRepository.find(missingJob.id)).toMatchObject({
      status: 'FAILED',
      errorCategory: 'SOURCE_MISSING',
      failureCount: 0,
    })

    failRender = false
    const retried = await missingService.retry(missingSession, missingJob.id)
    expect(retried).toMatchObject({
      status: 'PREPARING',
      error: null,
      errorCategory: null,
      failureCount: 0,
      nextAttemptAt: null,
      downloadToken: null,
    })
    const retryPass = await missingService.runWorker({
      jobId: missingJob.id,
      timeBudgetMs: 30_000,
    })
    expect(retryPass[0]?.status).toBe('READY')

    // Collected bytes tampered before assembly are caught by CRC/byteSize checks.
    const integrityEntries = await makeTestEntries(2)
    const integrityState: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries: integrityEntries,
    }
    const integritySource = createSource(integrityState)
    const integrityStorage = new MemoryStorageAdapter()
    const integrityRepository = createMemoryPrinterArchiveRepository()
    const integrityService = new PrinterArchiveService({
      repository: integrityRepository,
      reports: integritySource.service,
      storage: integrityStorage,
      maxEntriesPerRun: 1,
    })
    const integrityJob = await integrityService.create(
      makeSession(integrityState),
      undefined,
      { jobType: 'BULK_PRINT' },
    )
    await integrityService.runWorker({
      jobId: integrityJob.id,
      timeBudgetMs: 30_000,
    })
    await integrityService.runWorker({
      jobId: integrityJob.id,
      timeBudgetMs: 30_000,
    })
    const beforeTamper = await integrityRepository.find(integrityJob.id)
    expect(beforeTamper?.status).toBe('COMPRESSING')
    const firstSegment = beforeTamper!.manifest.entries[0]!.segmentKey!
    await integrityStorage.putObject(
      firstSegment,
      await makePdf([999]),
      'application/pdf',
    )
    const tamperedPass = await integrityService.runWorker({
      jobId: integrityJob.id,
      timeBudgetMs: 30_000,
    })
    expect(tamperedPass[0]?.status).toBe('FAILED')
    expect(await integrityRepository.find(integrityJob.id)).toMatchObject({
      status: 'FAILED',
      errorCategory: 'INTEGRITY_FAILED',
    })
  })

  it('scopes admin jobs by school, administrator and job type', async () => {
    const entries = await makeTestEntries(2, {
      schoolId: 'school-admin',
      classId: 'class-admin',
    })
    const state: SourceState = {
      schoolId: 'school-admin',
      yearId: 'year-admin',
      termId: 'term-admin',
      entries,
    }
    const source = createSource(state)
    const storage = new MemoryStorageAdapter()
    const repository = createMemoryPrinterArchiveRepository()
    const service = new PrinterArchiveService({
      repository,
      reports: source.service,
      storage,
    })
    const adminA = {
      kind: 'SCHOOL_ADMIN' as const,
      actor: {
        schoolId: 'school-admin',
        userId: 'admin-1',
        membershipId: 'membership-1',
        role: 'SCHOOL_ADMIN' as const,
      },
    }
    const adminB = {
      kind: 'SCHOOL_ADMIN' as const,
      actor: {
        schoolId: 'school-admin',
        userId: 'admin-2',
        membershipId: 'membership-2',
        role: 'SCHOOL_ADMIN' as const,
      },
    }
    const otherSchoolAdmin = {
      kind: 'SCHOOL_ADMIN' as const,
      actor: {
        schoolId: 'other-school',
        userId: 'admin-1',
        membershipId: 'membership-3',
        role: 'SCHOOL_ADMIN' as const,
      },
    }
    const printerSession = makeSession(state, { grantId: 'grant-admin' })

    const job = await service.create(adminA, undefined, {
      jobType: 'BULK_PRINT',
      academicTermId: 'term-admin',
    })
    expect(job).toMatchObject({
      jobType: 'BULK_PRINT',
      status: 'PREPARING',
      stage: 'Preparing print job',
      fileName: 'term-reports.pdf',
      academicTermId: 'term-admin',
    })
    expect(await repository.find(job.id)).toMatchObject({
      requesterKind: 'SCHOOL_ADMIN',
      requesterUserId: 'admin-1',
      requesterMembershipId: 'membership-1',
      grantId: null,
      sessionId: null,
      academicYearId: 'year-admin',
      academicTermId: 'term-admin',
      classId: null,
      scopeKey: 'term',
    })

    await expect(
      service.create(adminA, undefined, { jobType: 'BULK_PRINT' }),
    ).rejects.toMatchObject({ statusCode: 400 })

    const duplicate = await service.create(adminA, undefined, {
      jobType: 'BULK_PRINT',
      academicTermId: 'term-admin',
    })
    expect(duplicate.id).toBe(job.id)

    const otherAdminJob = await service.create(adminB, undefined, {
      jobType: 'BULK_PRINT',
      academicTermId: 'term-admin',
    })
    expect(otherAdminJob.id).not.toBe(job.id)

    const otherSchoolJob = await service.create(otherSchoolAdmin, undefined, {
      jobType: 'BULK_PRINT',
      academicTermId: 'term-admin',
    })
    expect(otherSchoolJob.id).not.toBe(job.id)

    const zipJob = await service.create(adminA, undefined, {
      jobType: 'BULK_ZIP_DOWNLOAD',
      academicTermId: 'term-admin',
    })
    expect(zipJob.id).not.toBe(job.id)
    expect(zipJob.fileName).toBe('term-reports.zip')

    const printerJob = await service.create(printerSession, undefined, {
      jobType: 'BULK_PRINT',
    })
    expect(printerJob.id).not.toBe(job.id)

    const classJob = await service.create(adminA, 'class-admin', {
      jobType: 'BULK_ZIP_DOWNLOAD',
      academicTermId: 'term-admin',
    })
    expect(classJob.id).not.toBe(job.id)
    expect(classJob.classId).toBe('class-admin')
    expect(classJob.fileName).toMatch(/\.zip$/)

    await expect(service.status(adminB, job.id)).rejects.toMatchObject({
      statusCode: 404,
    })
    await expect(
      service.status(otherSchoolAdmin, job.id),
    ).rejects.toMatchObject({ statusCode: 404 })
    await expect(
      service.status(printerSession, job.id),
    ).rejects.toMatchObject({ statusCode: 404 })

    const pass = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(pass[0]?.status).toBe('READY')
    const ready = await service.status(adminA, job.id)
    expect(ready.downloadToken).toBeTruthy()
    await expect(
      service.status(adminB, job.id),
    ).rejects.toMatchObject({ statusCode: 404 })
    await expect(
      service.prepareDownload(adminB, job.id, ready.downloadToken),
    ).rejects.toMatchObject({ statusCode: 404 })
    const download = await service.prepareDownload(
      adminA,
      job.id,
      ready.downloadToken,
    )
    const bytes = await storage.getObject(download.keys[0]!)
    expect(await pdfPageWidths(bytes!)).toEqual([200, 210])
  })

  it('retries transient storage failures with bounded exponential backoff', async () => {
    const clock = makeClock()
    const entries = await makeTestEntries(1)
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    const source = createSource(state)
    const backing = new MemoryStorageAdapter()
    let failWrites = true
    let failedWrites = 0
    const flakyStorage: StorageAdapter = {
      async putObject(...args) {
        if (failWrites) {
          failedWrites += 1
          throw new StorageTimeoutError('R2 upload timed out')
        }
        return backing.putObject(...args)
      },
      getObject: (...args) => backing.getObject(...args),
      statObject: (...args) => backing.statObject(...args),
      deleteObject: (...args) => backing.deleteObject(...args),
      healthCheck: () => backing.healthCheck(),
    }
    const repository = createMemoryPrinterArchiveRepository(clock.now)
    const service = new PrinterArchiveService({
      repository,
      reports: source.service,
      storage: flakyStorage,
      now: clock.now,
      retryBackoffMs: 1_000,
      maxTransientFailures: 3,
    })
    const session = makeSession(state)

    const job = await service.create(session, undefined, {
      jobType: 'BULK_PRINT',
    })

    const first = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(first[0]?.status).toBe('COLLECTING')
    const firstRecord = await repository.find(job.id)
    expect(firstRecord).toMatchObject({
      status: 'COLLECTING',
      failureCount: 1,
      errorCategory: 'TRANSIENT_STORAGE',
      attempts: 1,
      workerOwner: null,
      workerLeaseUntil: null,
    })
    expect(firstRecord?.nextAttemptAt?.getTime()).toBe(
      clock.now().getTime() + 1_000,
    )
    const firstStatus = await service.status(session, job.id)
    expect(firstStatus).toMatchObject({
      status: 'COLLECTING',
      failureCount: 1,
      ready: false,
      downloadToken: null,
    })
    expect(firstStatus.nextAttemptAt).toBe(
      firstRecord?.nextAttemptAt?.toISOString(),
    )
    expect(firstStatus.error).toMatch(/timed out/i)

    // Backoff gate: not discovered before nextAttemptAt.
    clock.advance(500)
    expect(await service.runWorker({ maxJobs: 4 })).toHaveLength(0)

    clock.advance(500)
    const second = await service.runWorker({ maxJobs: 4 })
    expect(second).toHaveLength(1)
    expect(second[0]?.status).toBe('COLLECTING')
    const secondRecord = await repository.find(job.id)
    expect(secondRecord).toMatchObject({
      failureCount: 2,
      errorCategory: 'TRANSIENT_STORAGE',
      attempts: 2,
    })
    expect(secondRecord?.nextAttemptAt?.getTime()).toBe(
      clock.now().getTime() + 2_000,
    )

    clock.advance(2_000)
    const third = await service.runWorker({ maxJobs: 4 })
    expect(third).toHaveLength(1)
    expect(third[0]?.status).toBe('FAILED')
    const failed = await repository.find(job.id)
    expect(failed).toMatchObject({
      status: 'FAILED',
      failureCount: 3,
      errorCategory: 'TRANSIENT_STORAGE',
      nextAttemptAt: null,
      workerOwner: null,
      workerLeaseUntil: null,
    })
    expect(failed?.completedAt).not.toBeNull()
    expect(failedWrites).toBe(3)

    // Permanent failure is never retried indefinitely by the scheduler.
    expect(await service.runWorker({ maxJobs: 4 })).toHaveLength(0)
    const skipped = await service.runWorker({ jobId: job.id })
    expect(skipped[0]).toMatchObject({
      processed: 0,
      status: 'FAILED',
      error: null,
    })
    expect((await repository.find(job.id))?.attempts).toBe(3)

    // Explicit retry clears the backoff/failure counters and can succeed.
    const retried = await service.retry(session, job.id)
    expect(retried).toMatchObject({
      status: 'PREPARING',
      error: null,
      errorCategory: null,
      failureCount: 0,
      nextAttemptAt: null,
    })
    failWrites = false
    const completed = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(completed[0]?.status).toBe('READY')
    expect(await repository.find(job.id)).toMatchObject({
      status: 'READY',
      error: null,
      errorCategory: null,
      failureCount: 0,
      nextAttemptAt: null,
      attempts: 4,
    })
  })

  it('retries unknown infrastructure failures as transient', async () => {
    const clock = makeClock()
    const entries = await makeTestEntries(1)
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    let failRender = true
    const source = createSource(state, {
      onRender: () => {
        if (failRender) {
          throw Object.assign(new Error('socket hang up'), {
            code: 'ECONNRESET',
          })
        }
      },
    })
    const repository = createMemoryPrinterArchiveRepository(clock.now)
    const service = new PrinterArchiveService({
      repository,
      reports: source.service,
      storage: new MemoryStorageAdapter(),
      now: clock.now,
      retryBackoffMs: 0,
      maxTransientFailures: 2,
    })
    const job = await service.create(makeSession(state), undefined, {
      jobType: 'BULK_PRINT',
    })

    const first = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(first[0]?.status).toBe('COLLECTING')
    const record = await repository.find(job.id)
    expect(record).toMatchObject({
      failureCount: 1,
      errorCategory: 'TRANSIENT',
      status: 'COLLECTING',
    })

    failRender = false
    const second = await service.runWorker({ maxJobs: 4 })
    expect(second).toHaveLength(1)
    expect(second[0]?.status).toBe('READY')
  })

  it('re-checks requester authorization every pass and never reuses revoked access', async () => {
    const clock = makeClock()
    const entries = await makeTestEntries(2)
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    let mode: 'allow' | 'deny' | 'throw' = 'allow'
    let authorizationCalls = 0
    const repository = createMemoryPrinterArchiveRepository(clock.now)
    const service = new PrinterArchiveService({
      repository,
      reports: createSource(state).service,
      storage: new MemoryStorageAdapter(),
      now: clock.now,
      maxEntriesPerRun: 1,
      retryBackoffMs: 1_000,
      maxTransientFailures: 2,
      authorizeRequester: async () => {
        authorizationCalls += 1
        if (mode === 'deny') return false
        if (mode === 'throw') {
          throw Object.assign(new Error('database connection reset'), {
            code: 'ECONNRESET',
          })
        }
        return true
      },
    })
    const session = makeSession(state)
    const job = await service.create(session, undefined, {
      jobType: 'BULK_PRINT',
    })

    const first = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(first[0]).toMatchObject({ processed: 1, status: 'COLLECTING' })

    mode = 'deny'
    const denied = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(denied[0]?.status).toBe('FAILED')
    expect(await repository.find(job.id)).toMatchObject({
      status: 'FAILED',
      errorCategory: 'ACCESS_DENIED',
      failureCount: 0,
    })
    expect((await repository.find(job.id))?.error).toMatch(
      /access grant.*no longer active/i,
    )
    const failedStatus = await service.status(session, job.id)
    expect(failedStatus).toMatchObject({
      status: 'FAILED',
      ready: false,
      downloadToken: null,
    })
    await expect(
      service.prepareDownload(session, job.id, 'token'),
    ).rejects.toMatchObject({ statusCode: 409 })

    const retried = await service.retry(session, job.id)
    expect(retried).toMatchObject({
      status: 'PREPARING',
      error: null,
      errorCategory: null,
    })

    // A transient database failure in the authorization check is retried
    // with backoff instead of permanently killing the job.
    mode = 'throw'
    const infraFailure = await service.runWorker({
      jobId: job.id,
      timeBudgetMs: 30_000,
    })
    expect(infraFailure[0]?.status).toBe('COLLECTING')
    const infraRecord = await repository.find(job.id)
    expect(infraRecord).toMatchObject({
      status: 'COLLECTING',
      failureCount: 1,
      errorCategory: 'TRANSIENT',
    })
    expect(infraRecord?.nextAttemptAt?.getTime()).toBe(
      clock.now().getTime() + 1_000,
    )

    clock.advance(1_000)
    mode = 'allow'
    let status = 'COLLECTING'
    let runs = 0
    while (status !== 'READY' && runs < 8) {
      const next = await service.runWorker({
        jobId: job.id,
        timeBudgetMs: 30_000,
      })
      runs += 1
      status = next[0]?.status ?? 'FAILED'
    }
    expect(status).toBe('READY')
    expect(await repository.find(job.id)).toMatchObject({
      status: 'READY',
      error: null,
      errorCategory: null,
      failureCount: 0,
      nextAttemptAt: null,
    })
    expect(authorizationCalls).toBeGreaterThanOrEqual(4)
  })

  it('cleans only the print job prefix, including working checkpoints', async () => {
    const clock = makeClock()
    const entries = await makeTestEntries(3)
    const state: SourceState = {
      schoolId: 'school-print',
      yearId: 'year-print',
      termId: 'term-print',
      entries,
    }
    const storage = new MemoryStorageAdapter()
    const repository = createMemoryPrinterArchiveRepository(clock.now)
    const service = new PrinterArchiveService({
      repository,
      reports: createSource(state).service,
      storage,
      now: clock.now,
      maxEntriesPerRun: 1,
      jobTtlMs: 5_000,
      downloadTtlMs: 1_000,
    })
    const session = makeSession(state)
    await storage.putObject(
      'schools/school-print/other/keep.pdf',
      Buffer.from('%PDF-keep'),
      'application/pdf',
    )

    const job = await service.create(session, undefined, {
      jobType: 'BULK_PRINT',
    })
    const prefix = `schools/school-print/printer-archives/${job.id}/`
    for (let passIndex = 0; passIndex < 4; passIndex += 1) {
      await service.runWorker({ jobId: job.id, timeBudgetMs: 30_000 })
    }
    const partial = await repository.find(job.id)
    expect(partial?.status).toBe('COMPRESSING')
    const workingKey = partial?.manifest.assembly?.workingKey
    expect(workingKey).toBe(`${prefix}print/working.pdf`)
    const keys = [
      ...partial!.manifest.entries.map((entry) => entry.segmentKey),
      workingKey,
    ].filter((key): key is string => Boolean(key))
    expect(keys).toHaveLength(4)
    for (const key of keys) {
      expect(storage.has(key)).toBe(true)
    }

    clock.advance(10_000)
    expect(await service.cleanupExpired(10)).toBe(1)
    const expired = await repository.find(job.id)
    expect(expired).toMatchObject({
      status: 'EXPIRED',
      objectKey: null,
      centralKey: null,
    })
    expect(
      expired?.manifest.entries.every((entry) => entry.segmentKey === null),
    ).toBe(true)
    expect(expired?.manifest.assembly?.workingKey).toBeNull()
    for (const key of keys) {
      expect(storage.has(key)).toBe(false)
    }
    expect(storage.has('schools/school-print/other/keep.pdf')).toBe(true)
    await expect(
      service.prepareDownload(session, job.id, 'anything'),
    ).rejects.toMatchObject({ statusCode: 410 })
    await expect(service.retry(session, job.id)).rejects.toMatchObject({
      statusCode: 410,
    })

    // A completed print job also deletes its final verified PDF on expiry.
    const completedRepository = createMemoryPrinterArchiveRepository(clock.now)
    const completedService = new PrinterArchiveService({
      repository: completedRepository,
      reports: createSource(state).service,
      storage,
      now: clock.now,
      jobTtlMs: 5_000,
      downloadTtlMs: 1_000,
    })
    const completedJob = await completedService.create(session, undefined, {
      jobType: 'BULK_PRINT',
    })
    const completedPass = await completedService.runWorker({
      jobId: completedJob.id,
      timeBudgetMs: 30_000,
    })
    expect(completedPass[0]?.status).toBe('READY')
    const finalKey = `schools/school-print/printer-archives/${completedJob.id}/print.pdf`
    expect(storage.has(finalKey)).toBe(true)
    clock.advance(10_000)
    expect(await completedService.cleanupExpired(10)).toBe(1)
    expect(storage.has(finalKey)).toBe(false)
  })

  it('adds Server-Timing headers and structured request timing logs', async () => {
    const mini = express()
    mini.use(requestTimingMiddleware())
    mini.get('/timed', async (_req, res) => {
      await withTiming('test.operation', async () => {
        await Promise.resolve()
      })
      res.json({ ok: true })
    })

    const previous = process.env.TIMING_LOGS
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)

    try {
      process.env.TIMING_LOGS = '1'
      const response = await request(mini).get('/timed')
      expect(response.status).toBe(200)
      expect(response.headers['server-timing']).toMatch(
        /test\.operation_\d+;dur=/,
      )
      expect(response.headers['server-timing']).toMatch(/total;dur=/)
      expect(info).toHaveBeenCalled()
      const logs = info.mock.calls
        .map((args) => String(args[0]))
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.type === 'timing')
      const requestLog = logs.at(-1)
      expect(requestLog).toMatchObject({
        type: 'timing',
        source: 'http',
        method: 'GET',
        path: '/timed',
        statusCode: 200,
      })
      const spans = requestLog?.spans as Array<{ name: string }>
      expect(spans.some((span) => span.name === 'test.operation')).toBe(true)
    } finally {
      info.mockRestore()
      if (previous === undefined) {
        delete process.env.TIMING_LOGS
      } else {
        process.env.TIMING_LOGS = previous
      }
    }
  })
})

describe('durable print job HTTP routes', () => {
  it('serves printer and admin print jobs, secure downloads, aliases and cron', async () => {
    const yearId = randomUUID()
    const termId = randomUUID()
    const classId = randomUUID()
    const entries = await makeTestEntries(2, {
      schoolId: 'placeholder-school',
      yearId,
      termId,
      classId,
      className: 'Basic 6',
    })
    const state: SourceState = {
      schoolId: 'placeholder-school',
      yearId,
      termId,
      entries,
    }
    const source = createSource(state)
    const storage = new MemoryStorageAdapter()
    const auth = new FakeAuthRepository()
    const reportRepository = new FakeReportRepository()
    const printerRepo = new FakePrinterAccessRepository()
    const printerService = new PrinterAccessService(
      printerRepo,
      source.service,
      storage,
    )
    const cronSecret = 'test-cron-secret'
    const workerStub = {
      run: async () => ({ results: [] }),
    } as unknown as ReportWorkerService
    const app = createApp({
      authRepository: auth,
      reportRepository,
      reportStorage: storage,
      reportService: source.service,
      printerAccessRepository: printerRepo,
      printerAccessService: printerService,
      printerAccessRateLimit: { windowMs: 60_000, max: 100 },
      reportWorkerService: workerStub,
      cronSecret,
      platformNotifier: silentNotifier,
    })

    const adminAgent = request.agent(app)
    const otherAgent = request.agent(app)
    const registrationA = await adminAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Green Valley Academy',
          email: 'print-admin-a@example.com',
        }),
      )
    const registrationB = await otherAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Blue Ridge College',
          email: 'print-admin-b@example.com',
        }),
      )
    expect(registrationA.status).toBe(201)
    expect(registrationB.status).toBe(201)
    const schoolA = registrationA.body.data.school.id as string
    const schoolB = registrationB.body.data.school.id as string
    state.schoolId = schoolA

    printerRepo.termScopes.set(`${schoolA}:${yearId}:${termId}`, {
      schoolName: 'Green Valley Academy',
      schoolSlug: 'green-valley-academy',
      academicYearName: '2025/2026',
      academicTermName: 'Term 3',
    })

    async function createGrant(printerName: string) {
      const response = await adminAgent
        .post(`/api/schools/${schoolA}/reports/printer-grants`)
        .set('Origin', TEST_ORIGIN)
        .send({
          academicYearId: yearId,
          academicTermId: termId,
          printerName,
          expiresAt: new Date(
            Date.now() + 7 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        })
      expect(response.status).toBe(201)
      return response.body.data.grant as { id: string; accessCode: string }
    }

    async function enterPrinter(code: string) {
      const agent = request.agent(app)
      const entered = await agent
        .post('/api/printer/access')
        .set('Origin', TEST_ORIGIN)
        .send({ code })
      expect(entered.status).toBe(200)
      return agent
    }

    const grant = await createGrant('City Print')
    const printerAgent = await enterPrinter(grant.accessCode)

    const created = await printerAgent
      .post('/api/printer/reports/print/jobs')
      .set('Origin', TEST_ORIGIN)
      .send({})
    expect(created.status).toBe(202)
    const job = created.body.data.job as PublicPrinterArchiveJob
    expect(job).toMatchObject({
      jobType: 'BULK_PRINT',
      status: 'PREPARING',
      stage: 'Preparing print job',
      fileName: 'term-reports.pdf',
    })
    expect(job.id).toMatch(/^[a-f0-9]{48}$/)

    const pendingStatus = await printerAgent
      .get(`/api/printer/reports/print/jobs/${job.id}`)
      .set('Origin', TEST_ORIGIN)
    expect(pendingStatus.status).toBe(200)
    expect(pendingStatus.body.data.job.status).toBe('PREPARING')
    expect(pendingStatus.headers['server-timing']).toMatch(/total;dur=/)
    expect(
      String(pendingStatus.headers['access-control-expose-headers']),
    ).toMatch(/Server-Timing/i)

    const badBody = await printerAgent
      .post('/api/printer/reports/print/jobs')
      .set('Origin', TEST_ORIGIN)
      .send({ jobType: 'BULK_ZIP_DOWNLOAD' })
    expect(badBody.status).toBe(400)

    const alias = await printerAgent
      .post('/api/printer/reports/archive/jobs')
      .set('Origin', TEST_ORIGIN)
      .send({ jobType: 'BULK_PRINT' })
    expect(alias.status).toBe(202)
    expect(alias.body.data.job.id).toBe(job.id)

    const workerPass = await (
      app.locals.printerArchiveService as PrinterArchiveService
    ).runWorker({ jobId: job.id, timeBudgetMs: 30_000 })
    expect(workerPass[0]?.status).toBe('READY')

    const ready = await printerAgent
      .get(`/api/printer/reports/print/jobs/${job.id}`)
      .set('Origin', TEST_ORIGIN)
    expect(ready.status).toBe(200)
    const token = ready.body.data.job.downloadToken as string
    expect(ready.body.data.job).toMatchObject({
      status: 'READY',
      ready: true,
      jobType: 'BULK_PRINT',
      progress: 100,
    })
    expect(token).toBeTruthy()

    const downloaded = await printerAgent
      .get(
        `/api/printer/reports/print/jobs/${job.id}/download?token=${encodeURIComponent(
          token,
        )}`,
      )
      .set('Origin', TEST_ORIGIN)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        response.on('end', () => callback(null, Buffer.concat(chunks)))
      })
    expect(downloaded.status).toBe(200)
    expect(downloaded.headers['content-type']).toContain('application/pdf')
    expect(downloaded.headers['content-disposition']).toMatch(/^inline;/i)
    expect(downloaded.headers['cache-control']).toBe('private, no-store')
    expect(downloaded.headers['x-content-type-options']).toBe('nosniff')
    expect(downloaded.headers['server-timing']).toMatch(/total;dur=/)
    expect(downloaded.headers['x-report-included-count']).toBe('2')
    expect(await pdfPageWidths(downloaded.body as Buffer)).toEqual([200, 210])

    const afterDownload = await printerAgent.get(
      `/api/printer/reports/print/jobs/${job.id}`,
    )
    expect(afterDownload.body.data.job.status).toBe('READY')

    // A different printer grant can never see or download this job.
    const secondGrant = await createGrant('Other Print')
    const secondPrinter = await enterPrinter(secondGrant.accessCode)
    const crossGrantStatus = await secondPrinter.get(
      `/api/printer/reports/print/jobs/${job.id}`,
    )
    expect(crossGrantStatus.status).toBe(404)
    const crossGrantDownload = await secondPrinter.get(
      `/api/printer/reports/print/jobs/${job.id}/download?token=${encodeURIComponent(
        token,
      )}`,
    )
    expect(crossGrantDownload.status).toBe(404)

    // Revoked grants stop pending work permanently in the worker.
    const revokedGrant = await createGrant('Revoked Print')
    const revokedAgent = await enterPrinter(revokedGrant.accessCode)
    const revokedCreate = await revokedAgent
      .post('/api/printer/reports/print/jobs')
      .set('Origin', TEST_ORIGIN)
      .send({})
    expect(revokedCreate.status).toBe(202)
    const revokedJobId = revokedCreate.body.data.job.id as string
    await printerRepo.revokeGrant({
      schoolId: schoolA,
      grantId: revokedGrant.id,
      revokedByUserId: 'admin-a-user',
      now: new Date(),
    })
    const revokedPass = await (
      app.locals.printerArchiveService as PrinterArchiveService
    ).runWorker({ jobId: revokedJobId, timeBudgetMs: 30_000 })
    expect(revokedPass[0]?.status).toBe('FAILED')
    const revokedRecord = await (
      app.locals.printerArchiveRepository as ReturnType<
        typeof createMemoryPrinterArchiveRepository
      >
    ).find(revokedJobId)
    expect(revokedRecord).toMatchObject({
      status: 'FAILED',
      errorCategory: 'ACCESS_DENIED',
    })

    // School administrator durable bulk jobs use the same worker/storage.
    const adminCreated = await adminAgent
      .post(`/api/schools/${schoolA}/reports/collections/jobs`)
      .set('Origin', TEST_ORIGIN)
      .send({ academicTermId: termId, jobType: 'BULK_PRINT' })
    expect(adminCreated.status).toBe(202)
    const adminJob = adminCreated.body.data.job as PublicPrinterArchiveJob
    expect(adminJob).toMatchObject({
      jobType: 'BULK_PRINT',
      status: 'PREPARING',
      fileName: 'term-reports.pdf',
    })
    expect(adminJob.id).not.toBe(job.id)

    const adminPending = await adminAgent
      .get(`/api/schools/${schoolA}/reports/collections/jobs/${adminJob.id}`)
      .set('Origin', TEST_ORIGIN)
    expect(adminPending.status).toBe(200)
    expect(adminPending.headers['server-timing']).toMatch(/total;dur=/)

    await (
      app.locals.printerArchiveService as PrinterArchiveService
    ).runWorker({ jobId: adminJob.id, timeBudgetMs: 30_000 })
    const adminReady = await adminAgent.get(
      `/api/schools/${schoolA}/reports/collections/jobs/${adminJob.id}`,
    )
    expect(adminReady.status).toBe(200)
    expect(adminReady.body.data.job.status).toBe('READY')
    const adminToken = adminReady.body.data.job.downloadToken as string
    const adminDownload = await adminAgent
      .get(
        `/api/schools/${schoolA}/reports/collections/jobs/${adminJob.id}/download?token=${encodeURIComponent(
          adminToken,
        )}`,
      )
      .set('Origin', TEST_ORIGIN)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        response.on('end', () => callback(null, Buffer.concat(chunks)))
      })
    expect(adminDownload.status).toBe(200)
    expect(adminDownload.headers['content-type']).toContain('application/pdf')
    expect(adminDownload.headers['content-disposition']).toMatch(/^inline;/i)
    expect(await pdfPageWidths(adminDownload.body as Buffer)).toEqual([
      200, 210,
    ])

    const otherSchoolStatus = await otherAgent.get(
      `/api/schools/${schoolB}/reports/collections/jobs/${adminJob.id}`,
    )
    expect(otherSchoolStatus.status).toBe(404)
    const deniedSchool = await otherAgent.get(
      `/api/schools/${schoolA}/reports/collections/jobs/${adminJob.id}`,
    )
    expect(deniedSchool.status).toBe(403)

    // Protected cron continuation drives both pending job types end to end.
    const cronGrant = await createGrant('Cron Print')
    const cronPrinter = await enterPrinter(cronGrant.accessCode)
    const cronPrint = await cronPrinter
      .post('/api/printer/reports/print/jobs')
      .set('Origin', TEST_ORIGIN)
      .send({})
    const cronZip = await cronPrinter
      .post('/api/printer/reports/archive/jobs')
      .set('Origin', TEST_ORIGIN)
      .send({})
    expect(cronPrint.status).toBe(202)
    expect(cronZip.status).toBe(202)
    const cronPrintId = cronPrint.body.data.job.id as string
    const cronZipId = cronZip.body.data.job.id as string

    const unauthorized = await request(app)
      .post('/api/internal/reports')
      .send({})
    expect(unauthorized.status).toBe(401)
    const cronResponse = await request(app)
      .post('/api/internal/reports')
      .set('Authorization', `Bearer ${cronSecret}`)
      .send({})
    expect(cronResponse.status).toBe(200)

    const cronPrintStatus = await cronPrinter.get(
      `/api/printer/reports/print/jobs/${cronPrintId}`,
    )
    const cronZipStatus = await cronPrinter.get(
      `/api/printer/reports/archive/jobs/${cronZipId}`,
    )
    expect(cronPrintStatus.body.data.job.status).toBe('READY')
    expect(cronPrintStatus.body.data.job.jobType).toBe('BULK_PRINT')
    expect(cronZipStatus.body.data.job.status).toBe('READY')
    expect(cronZipStatus.body.data.job.jobType).toBe('BULK_ZIP_DOWNLOAD')

    const cronPrintDownload = await cronPrinter
      .get(
        `/api/printer/reports/print/jobs/${cronPrintId}/download?token=${encodeURIComponent(
          cronPrintStatus.body.data.job.downloadToken as string,
        )}`,
      )
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        response.on('end', () => callback(null, Buffer.concat(chunks)))
      })
    expect(cronPrintDownload.status).toBe(200)
    expect(await pdfPageWidths(cronPrintDownload.body as Buffer)).toEqual([
      200, 210,
    ])

    const cronZipDownload = await cronPrinter
      .get(
        `/api/printer/reports/archive/jobs/${cronZipId}/download?token=${encodeURIComponent(
          cronZipStatus.body.data.job.downloadToken as string,
        )}`,
      )
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        response.on('end', () => callback(null, Buffer.concat(chunks)))
      })
    expect(cronZipDownload.status).toBe(200)
    expect(cronZipDownload.headers['content-type']).toContain(
      'application/zip',
    )
    expect(cronZipDownload.headers['content-disposition']).toMatch(
      /^attachment;/i,
    )
    expect((cronZipDownload.body as Buffer).subarray(0, 4).toString('latin1')).toBe(
      'PK\u0003\u0004',
    )
  })
})
