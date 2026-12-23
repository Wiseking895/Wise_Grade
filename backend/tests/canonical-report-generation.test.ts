import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { ReportRecoveryService } from '../src/reports/recovery-service.js'
import { canonicalReportBatchKey } from '../src/reports/repository.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import {
  canonicalReconcileSchema,
  platformReportBatchesQuerySchema,
} from '../src/reports/validation.js'
import { buildReportSet } from '../src/reports/snapshot.js'
import { zipCrc32 } from '../src/reports/zip.js'
import { sha256 } from '../src/storage/storage.js'
import {
  DEFAULT_PUPILS,
  makeReportData,
} from './helpers/report-fixtures.js'
import {
  createReportRuntime,
  drainWorker,
  PLATFORM_USER_ID,
  SCHOOL_ADMIN_MEMBERSHIP_ID,
  SCHOOL_ADMIN_USER_ID,
  type ReportRuntime,
} from './helpers/report-runtime-harness.js'
import { extractPdfText } from './helpers/pdf-text.js'

interface ParsedZipEntry {
  name: string
  data: Buffer
  crc32: number
}

/** Minimal ZIP reader that verifies the stored central directory and CRC. */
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
    const crc = buffer.readUInt32LE(offset + 16)
    const size = buffer.readUInt32LE(offset + 20)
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
    const data = buffer.subarray(dataStart, dataStart + size)
    expect(zipCrc32(data)).toBe(crc)
    entries.push({ name, data, crc32: crc })
    offset += 46 + nameLength + extraLength + commentLength
  }

  expect(offset).toBe(centralOffset + centralSize)
  return entries
}

function validPdfRender(options: {
  textFor?: (snapshot: {
    pupil: { fullName: string }
    remarks?: { teacher?: string | null }
  }) => string
  pagesFor?: (snapshot: {
    pupil: { fullName: string }
    remarks?: { teacher?: string | null }
  }) => number
} = {}) {
  return async (snapshot: {
    pupil: { fullName: string }
    remarks?: { teacher?: string | null }
  }) => {
    const document = await PDFDocument.create()
    const pages = options.pagesFor?.(snapshot) ?? 1

    for (let index = 0; index < pages; index += 1) {
      const page = document.addPage()
      page.drawText(
        options.textFor?.(snapshot) ??
          `${snapshot.pupil.fullName} ${snapshot.remarks?.teacher ?? ''}`,
        { x: 24, y: 740, size: 10 },
      )
    }

    const data = Buffer.from(await document.save())

    return {
      data,
      pageCount: document.getPageCount(),
      byteSize: data.length,
      checksum: sha256(data),
    }
  }
}

function inputFor(runtime: ReportRuntime) {
  return {
    academicYearId: runtime.data.academicYear.id,
    academicTermId: runtime.data.academicTerm.id,
  }
}

function classInput(runtime: ReportRuntime) {
  return {
    ...inputFor(runtime),
    classId: runtime.data.class.id,
    scope: 'CLASS' as const,
  }
}

async function releaseTerm(runtime: ReportRuntime) {
  const submitted = await runtime.workflow.submitRequest(
    runtime.adminReleaseActor,
    inputFor(runtime),
    runtime.adminReportAudit,
  )
  const generated = await runtime.workflow.generate(
    runtime.platformActor,
    submitted.batch.id,
    runtime.platformReleaseAudit,
  )
  return generated.batch
}

function cardFor(runtime: ReportRuntime, pupilId: string) {
  const card = [...runtime.repository.cards.values()].find(
    (item) =>
      item.schoolId === runtime.schoolId &&
      item.academicTermId === runtime.data.academicTerm.id &&
      item.pupilId === pupilId,
  )
  if (!card) throw new Error(`Missing card for ${pupilId}`)
  return card
}

function inputRecordFor(runtime: ReportRuntime, pupilId: string) {
  const input = runtime.data.inputs.find((item) => item.pupilId === pupilId)
  if (!input) throw new Error(`Missing input for ${pupilId}`)
  return input
}

function remapSchoolData(
  target: ReportGenerationData,
  suffix: string,
): ReportGenerationData {
  const schoolId = `school-${suffix}`
  const yearId = `year-${suffix}`
  const termId = `term-${suffix}`
  const classId = `class-${suffix}`
  const subjectIds = new Map<string, string>()
  const pupilIds = new Map<string, string>()

  target.school.id = schoolId
  target.school.slug = `school-${suffix}`
  target.school.name = `Bright Future School ${suffix}`
  target.academicYear.id = yearId
  target.academicTerm.id = termId
  target.academicTerm.academicYearId = yearId
  target.class.id = classId

  for (const subject of target.subjects) {
    const next = `${subject.id}-${suffix}`
    subjectIds.set(subject.id, next)
    subject.id = next
  }
  for (const pupil of target.pupils) {
    const next = `${pupil.id}-${suffix}`
    pupilIds.set(pupil.id, next)
    pupil.id = next
  }
  for (const score of target.scores) {
    score.pupilId = pupilIds.get(score.pupilId) ?? score.pupilId
    score.subjectId = subjectIds.get(score.subjectId) ?? score.subjectId
  }
  for (const submission of target.submissions) {
    submission.subjectId =
      subjectIds.get(submission.subjectId) ?? submission.subjectId
  }
  for (const input of target.inputs) {
    input.id = `${input.id}-${suffix}`
    input.schoolId = schoolId
    input.academicYearId = yearId
    input.academicTermId = termId
    input.classId = classId
    input.pupilId = pupilIds.get(input.pupilId) ?? input.pupilId
  }
  if (target.settings) {
    target.settings.id = `${target.settings.id}-${suffix}`
    target.settings.schoolId = schoolId
    target.settings.academicYearId = yearId
    target.settings.academicTermId = termId
  }

  return target
}

describe('canonical Wise Grade report generation', () => {
  it('converges simultaneous Generate clicks on one canonical process', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const submitted = await runtime.workflow.submitRequest(
      runtime.adminReleaseActor,
      inputFor(runtime),
      runtime.adminReportAudit,
    )

    const [first, second] = await Promise.all([
      runtime.workflow.generate(
        runtime.platformActor,
        submitted.batch.id,
        runtime.platformReleaseAudit,
      ),
      runtime.workflow.generate(
        runtime.platformActor,
        submitted.batch.id,
        runtime.platformReleaseAudit,
      ),
    ])

    expect(first.batch.id).toBe(submitted.batch.id)
    expect(second.batch.id).toBe(submitted.batch.id)
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_GENERATION_QUEUED',
      ),
    ).toHaveLength(1)

    const batches = await runtime.releaseService.listPlatformBatches({
      schoolId: runtime.schoolId,
    })
    expect(batches).toHaveLength(1)
    expect(batches[0]).toMatchObject({
      id: submitted.batch.id,
      generationStatus: 'COMPLETED',
      releaseStatus: 'RELEASED',
    })
    expect(batches[0]!.eligibleClasses).toEqual([
      {
        classId: runtime.data.class.id,
        className: runtime.data.class.name,
      },
    ])
    expect(batches[0]!.canonicalKey).toContain(runtime.schoolId)
    expect(platformReportBatchesQuerySchema.parse({ history: 'true' }).history)
      .toBe('true')
    expect(
      canonicalReconcileSchema.parse({}).dryRun,
    ).toBeUndefined()
  })

  it('returns the existing canonical batch when duplicate tabs click Generate again after release', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const released = await releaseTerm(runtime)
    const versionsBefore = runtime.repository.versions.size

    const duplicateA = await runtime.workflow.generate(
      runtime.platformActor,
      released.id,
      runtime.platformReleaseAudit,
    )
    const duplicateB = await runtime.workflow.generate(
      runtime.platformActor,
      released.id,
      runtime.platformReleaseAudit,
    )

    expect(duplicateA.batch.id).toBe(released.id)
    expect(duplicateB.batch.id).toBe(released.id)
    expect(duplicateA.batch.releaseStatus).toBe('RELEASED')
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(versionsBefore)
  })

  it('reconciles legacy duplicate runs without deleting versions or stored PDFs', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const generated = await runtime.reportService.generate(
      runtime.adminReportActor,
      classInput(runtime),
      runtime.adminReportAudit,
    )
    const canonicalId = generated.batch.id
    const versionsBefore = runtime.repository.versions.size
    const canonicalKey = canonicalReportBatchKey({
      schoolId: runtime.schoolId,
      academicYearId: runtime.data.academicYear.id,
      academicTermId: runtime.data.academicTerm.id,
      scope: 'CLASS',
      classId: runtime.data.class.id,
    })

    const legacyOne = await runtime.repository.createBatch(
      runtime.adminReportActor,
      {
        ...inputFor(runtime),
        classId: runtime.data.class.id,
        scope: 'CLASS',
        requestedPupilCount: 3,
        status: 'COMPLETED',
        releaseStatus: 'RELEASED',
      },
      runtime.adminReportAudit,
    )
    const legacyTwo = await runtime.repository.createBatch(
      runtime.adminReportActor,
      {
        ...inputFor(runtime),
        classId: runtime.data.class.id,
        scope: 'CLASS',
        requestedPupilCount: 3,
        status: 'COMPLETED',
        releaseStatus: 'GENERATED',
      },
      runtime.adminReportAudit,
    )
    const legacyIndividual = await runtime.repository.createBatch(
      runtime.adminReportActor,
      {
        ...inputFor(runtime),
        classId: runtime.data.class.id,
        scope: 'INDIVIDUAL',
        requestedPupilCount: 1,
        status: 'COMPLETED',
        releaseStatus: 'RELEASED',
      },
      runtime.adminReportAudit,
    )

    const snapshot = buildReportSet(runtime.data).builds[0]!.snapshot!
    const legacyPdf = Buffer.from('%PDF-1.7 legacy retained output')
    const legacyStorageKey = `schools/${runtime.schoolId}/reports/legacy/ada-v1.pdf`
    await runtime.storage.putObject(
      legacyStorageKey,
      legacyPdf,
      'application/pdf',
    )
    const legacyVersion = await runtime.repository.saveGeneratedReport(
      runtime.adminReportActor,
      {
        versionId: 'legacy-ada-version',
        batchId: legacyOne.id,
        academicYearId: runtime.data.academicYear.id,
        academicTermId: runtime.data.academicTerm.id,
        classId: runtime.data.class.id,
        pupilId: snapshot.pupil.id,
        snapshot,
        storageKey: legacyStorageKey,
        checksum: sha256(legacyPdf),
        byteSize: legacyPdf.length,
        pageCount: 1,
      },
      runtime.adminReportAudit,
    )

    const dryRun = await runtime.reportService.reconcileCanonicalBatches(
      { schoolId: runtime.schoolId },
      runtime.adminReportAudit,
      { dryRun: true },
    )
    expect(dryRun.dryRun).toBe(true)
    expect(dryRun.skippedIndividualBatchIds).toEqual([legacyIndividual.id])
    const dryGroup = dryRun.groups.find(
      (group) => group.canonicalKey === canonicalKey,
    )
    expect(dryGroup).toBeDefined()
    expect(dryGroup!.canonicalBatchId).toBe(canonicalId)
    expect(dryGroup!.supersededBatchIds).toEqual([])
    expect(new Set(dryGroup!.batchIds)).toEqual(
      new Set([canonicalId, legacyOne.id, legacyTwo.id]),
    )
    expect(runtime.repository.batches.get(legacyOne.id)!.status).toBe(
      'COMPLETED',
    )

    const applied = await runtime.reportService.reconcileCanonicalBatches(
      { schoolId: runtime.schoolId },
      runtime.adminReportAudit,
      { dryRun: false },
    )
    const appliedGroup = applied.groups.find(
      (group) => group.canonicalKey === canonicalKey,
    )
    expect(appliedGroup!.canonicalBatchId).toBe(canonicalId)
    expect(new Set(appliedGroup!.supersededBatchIds)).toEqual(
      new Set([legacyOne.id, legacyTwo.id]),
    )

    for (const legacyId of [legacyOne.id, legacyTwo.id]) {
      const row = runtime.repository.batches.get(legacyId)!
      expect(row.status).toBe('SUPERSEDED')
      expect(row.canonicalBatchId).toBe(canonicalId)
      expect(row.supersededAt).toBeInstanceOf(Date)
      expect(row.supersededReason).toBe('CONSOLIDATED_CANONICAL')
    }
    expect(runtime.repository.batches.get(legacyIndividual.id)!.status).toBe(
      'COMPLETED',
    )

    const listed = await runtime.releaseService.listPlatformBatches({
      schoolId: runtime.schoolId,
    })
    expect(listed.some((batch) => batch.id === canonicalId)).toBe(true)
    expect(listed.some((batch) => batch.id === legacyOne.id)).toBe(false)
    expect(listed.some((batch) => batch.id === legacyTwo.id)).toBe(false)
    const history = await runtime.releaseService.listPlatformBatches({
      schoolId: runtime.schoolId,
      history: true,
    })
    expect(new Set(history.map((batch) => batch.id))).toEqual(
      new Set([legacyOne.id, legacyTwo.id]),
    )
    for (const historical of history) {
      expect(historical.generationStatus).toBe('SUPERSEDED')
      expect(historical.canonicalBatchId).toBe(canonicalId)
    }
    expect(
      (await runtime.releaseService.overview()).totalGenerated,
    ).toBe(2)

    const legacyDetail = await runtime.releaseService.getPlatformBatch(
      legacyOne.id,
    )
    expect(legacyDetail.generationStatus).toBe('SUPERSEDED')
    expect(legacyDetail.canonicalBatchId).toBe(canonicalId)

    expect(runtime.repository.versions.size).toBe(versionsBefore + 1)
    expect(
      [...runtime.repository.versions.values()].find(
        (version) => version.id === legacyVersion.id,
      )?.storageKey,
    ).toBe(legacyStorageKey)
    expect(await runtime.storage.getObject(legacyStorageKey)).toEqual(
      legacyPdf,
    )
  })

  it('resumes an interrupted durable worker without duplicating versions', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const submitted = await runtime.workflow.submitRequest(
      runtime.adminReleaseActor,
      inputFor(runtime),
      runtime.adminReportAudit,
    )
    const batchId = submitted.batch.id
    const reportActor = {
      schoolId: runtime.schoolId,
      userId: PLATFORM_USER_ID,
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN' as const,
    }
    const claim = await runtime.reportService.claimBatchGeneration(
      reportActor,
      batchId,
      runtime.platformReleaseAudit,
      'generate',
      3,
    )
    expect(claim.outcome).toBe('CLAIMED')

    const worker = runtime.createWorker({ batchSize: 1, concurrency: 1 })
    const drained = await drainWorker(worker, batchId)

    expect(drained.runs).toHaveLength(3)
    for (const run of drained.runs) {
      const result = run.results[0]!
      expect(result.error).toBeNull()
    }
    expect(runtime.repository.failures).toHaveLength(0)
    expect(runtime.repository.versions.size).toBe(3)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
      generatedCount: 3,
      failedCount: 0,
    })
  })

  it('fences stale rendering when source data changes mid-generation and requeues the latest data', async () => {
    const data = makeReportData()
    let mutated = false
    const runtime = createReportRuntime({
      canonical: true,
      data,
      renderPdf: async (snapshot) => {
        if (!mutated) {
          mutated = true
          data.school.name = 'Green Valley Academy Renamed'
        }
        return validPdfRender()(snapshot)
      },
    })
    const submitted = await runtime.workflow.submitRequest(
      runtime.adminReleaseActor,
      inputFor(runtime),
      runtime.adminReportAudit,
    )
    const batchId = submitted.batch.id
    const reportActor = {
      schoolId: runtime.schoolId,
      userId: PLATFORM_USER_ID,
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN' as const,
    }
    await runtime.reportService.claimBatchGeneration(
      reportActor,
      batchId,
      runtime.platformReleaseAudit,
      'generate',
      3,
    )

    const worker = runtime.createWorker({ batchSize: 1, concurrency: 1 })
    const firstRun = await worker.run({ batchId })
    const firstResult = firstRun.results[0]!
    expect(firstResult.error).toBeNull()
    expect(firstResult.hasMore).toBe(true)
    expect(runtime.repository.failures).toHaveLength(0)
    expect(runtime.repository.versions.size).toBe(0)
    expect(runtime.repository.batches.get(batchId)!.status).toBe('RUNNING')

    const drained = await drainWorker(worker, batchId)
    expect(drained.runs).toHaveLength(3)
    expect(runtime.repository.versions.size).toBe(3)
    for (const version of runtime.repository.versions.values()) {
      expect(
        (version.snapshot as { school: { name: string } }).school.name,
      ).toBe('Green Valley Academy Renamed')
    }
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
    })
  })

  it(
    'retries a failed refresh without corrupting the current version and skips unchanged data afterwards',
    async () => {
      let refreshNow = new Date('2026-12-23T10:00:00.000Z')
      const runtime = createReportRuntime({
        canonical: true,
        refreshClock: () => refreshNow,
        refreshRetryBaseDelayMs: 5_000,
        refreshMaxRetryDelayMs: 60_000,
      })
      const released = await releaseTerm(runtime)
      const adaCard = cardFor(runtime, 'pupil-ada')
      const versionsBefore = runtime.repository.versions.size
      inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
        'Updated after storage outage.'

      const detected = await runtime.refreshService.detectStale({
        schoolId: runtime.schoolId,
        ...inputFor(runtime),
      })
      expect(detected.tasksQueued).toBe(1)
      expect(detected.tasksAlreadyCurrent).toBe(2)

      const originalPut = runtime.storage.putObject.bind(runtime.storage)
      runtime.storage.putObject = async () => {
        throw new Error('storage offline')
      }
      const failed = await runtime.refreshService.processPending({})
      expect(failed.tasksChecked).toBe(1)
      expect(failed.tasksRetryScheduled).toBe(1)
      expect(failed.tasksFailed).toBe(0)
      expect(runtime.repository.versions.size).toBe(versionsBefore)
      expect(runtime.repository.batches.get(released.id)!.status).toBe(
        'COMPLETED',
      )
      const scheduled = await runtime.refreshTasks.list({
        schoolId: runtime.schoolId,
        reportCardId: adaCard.id,
      })
      expect(scheduled[0]).toMatchObject({
        status: 'FAILED',
        attempts: 1,
        permanentFailure: false,
      })
      expect(scheduled[0]!.nextAttemptAt).not.toBeNull()
      expect(
        runtime.refreshService.taskState(scheduled[0]!),
      ).toBe('RETRY_SCHEDULED')

      // Before the bounded retry delay elapses no duplicate attempt runs.
      const tooEarly = await runtime.refreshService.processPending({})
      expect(tooEarly.tasksChecked).toBe(0)

      refreshNow = new Date(refreshNow.getTime() + 6_000)
      runtime.storage.putObject =
        originalPut as typeof runtime.storage.putObject
      const retried = await runtime.refreshService.processPending({})
      expect(retried.tasksChecked).toBe(1)
      expect(retried.tasksCompleted).toBe(1)
      expect(runtime.repository.versions.size).toBe(versionsBefore + 1)

      const card = await runtime.reportService.getCard(
        runtime.adminReportActor,
        adaCard.id,
      )
      expect(card.versions.map((version) => version.version)).toEqual([2, 1])
      expect(card.versions[0]!.generationActorType).toBe('AUTOMATIC_WORKER')
      expect(card.versions[0]!.generationActorName).toBe(
        'Automatic report worker',
      )

      const recheck = await runtime.refreshService.detectStale({
        schoolId: runtime.schoolId,
        ...inputFor(runtime),
        pupilId: 'pupil-ada',
      })
      expect(recheck.tasksAlreadyCurrent).toBe(1)
      expect(recheck.tasksQueued).toBe(0)
      expect(runtime.repository.versions.size).toBe(versionsBefore + 1)
    },
  )

  it('creates a new version only for a genuine pupil update and preserves history attribution', async () => {
    const runtime = createReportRuntime({ canonical: true })
    await releaseTerm(runtime)
    const adaCard = cardFor(runtime, 'pupil-ada')
    const kojoCard = cardFor(runtime, 'pupil-kojo')
    runtime.data.pupils.find((pupil) => pupil.id === 'pupil-ada')!.firstName =
      'Adwoa'
    inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
      'Updated performance remark.'

    const detected = await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
    })
    expect(detected.tasksQueued).toBe(1)
    const processed = await runtime.refreshService.processPending({})
    expect(processed.tasksCompleted).toBe(1)

    expect(runtime.repository.versions.size).toBe(4)
    const ada = await runtime.reportService.getCard(
      runtime.adminReportActor,
      adaCard.id,
    )
    expect(ada.versions.map((version) => version.version)).toEqual([2, 1])
    expect(ada.versions[1]).toMatchObject({
      generationActorType: 'PLATFORM_SUPER_ADMIN',
      generationActorName: 'Platform Super Admin',
    })
    expect(ada.versions[0]).toMatchObject({
      generationActorType: 'AUTOMATIC_WORKER',
      generationActorName: 'Automatic report worker',
    })
    const kojo = await runtime.reportService.getCard(
      runtime.adminReportActor,
      kojoCard.id,
    )
    expect(kojo.versions.map((version) => version.version)).toEqual([1])
  })

  it('requeues direct generation on a mid-render source change without a false failure', async () => {
    const data = makeReportData()
    let mutated = false
    const runtime = createReportRuntime({
      canonical: true,
      data,
      renderPdf: async (snapshot) => {
        const rendered = await validPdfRender()(snapshot)
        if (!mutated) {
          mutated = true
          data.school.name = 'Green Valley Academy Renamed'
        }
        return rendered
      },
    })

    const generated = await runtime.reportService.generate(
      runtime.adminReportActor,
      classInput(runtime),
      runtime.adminReportAudit,
    )

    expect(generated.batch.status).toBe('COMPLETED')
    expect(generated.batch.generatedCount).toBe(3)
    expect(generated.batch.failedCount).toBe(0)
    expect(runtime.repository.failures).toHaveLength(0)
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
    for (const version of runtime.repository.versions.values()) {
      expect(
        (version.snapshot as { school: { name: string } }).school.name,
      ).toBe('Green Valley Academy Renamed')
    }
  })

  it('excludes superseded historical batches from recovery work and redirects retry', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const generated = await runtime.reportService.generate(
      runtime.adminReportActor,
      classInput(runtime),
      runtime.adminReportAudit,
    )
    const canonicalId = generated.batch.id
    const legacy = await runtime.repository.createBatch(
      runtime.adminReportActor,
      {
        ...inputFor(runtime),
        classId: runtime.data.class.id,
        scope: 'CLASS',
        requestedPupilCount: 3,
        status: 'COMPLETED_WITH_FAILURES',
        releaseStatus: 'APPROVED',
      },
      runtime.adminReportAudit,
    )
    runtime.repository.batches.get(canonicalId)!.releaseStatus = 'APPROVED'
    await runtime.repository.recordFailure(runtime.adminReportActor, {
      batchId: legacy.id,
      academicYearId: runtime.data.academicYear.id,
      academicTermId: runtime.data.academicTerm.id,
      classId: runtime.data.class.id,
      pupilId: DEFAULT_PUPILS[0]!.id,
      pupilName: 'Ada Mensah Akosua',
      code: 'GENERATION_FAILED',
      message: 'legacy duplicate failure',
      stage: 'STORAGE',
    })

    await runtime.reportService.reconcileCanonicalBatches(
      { schoolId: runtime.schoolId },
      runtime.adminReportAudit,
      { dryRun: false },
    )
    expect(runtime.repository.batches.get(legacy.id)!.status).toBe(
      'SUPERSEDED',
    )

    const candidates = await runtime.repository.listActiveFailureCandidates({
      schoolId: runtime.schoolId,
    })
    expect(
      candidates.some((candidate) => candidate.batch.id === legacy.id),
    ).toBe(false)

    const recovery = new ReportRecoveryService({
      repository: runtime.repository,
      reports: runtime.reportService,
      releases: runtime.releaseService,
      worker: runtime.workerService,
      refresh: runtime.refreshService,
    })
    const dashboard = await recovery.getDashboard({
      schoolId: runtime.schoolId,
    })
    const batchIds = dashboard.groups.flatMap((group) =>
      group.batches.map((batch) => batch.batchId),
    )
    expect(batchIds).not.toContain(legacy.id)
    expect(batchIds.every((id) => id !== legacy.id)).toBe(true)

    // Retrying the historical row is redirected to the canonical process; it
    // never operates on the superseded duplicate's failure row.
    await expect(
      recovery.retryEligible(
        { userId: PLATFORM_USER_ID },
        legacy.id,
        runtime.platformReleaseAudit,
      ),
    ).rejects.toThrow(
      'This request has already generated every required report.',
    )
    expect(canonicalId).toBe(
      runtime.repository.batches.get(legacy.id)!.canonicalBatchId,
    )
  })

  it('reuses matching stored reports on repeated Generate without new versions or batches', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const first = await runtime.reportService.generate(
      runtime.adminReportActor,
      classInput(runtime),
      runtime.adminReportAudit,
    )
    expect(runtime.repository.versions.size).toBe(3)

    const second = await runtime.reportService.generate(
      runtime.adminReportActor,
      classInput(runtime),
      runtime.adminReportAudit,
    )

    expect(second.batch.id).toBe(first.batch.id)
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
    expect(second.results.every((result) => result.status === 'SKIPPED')).toBe(
      true,
    )
    expect(second.results.map((result) => result.version)).toEqual([1, 1, 1])
    expect(second.batch.skippedCount).toBe(3)
    expect(second.batch.generatedCount).toBe(0)
  })

  it('refreshes every report when school identity and signature change', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const released = await releaseTerm(runtime)
    runtime.data.school.name = 'Green Valley Academy New Campus'
    runtime.data.settings!.signatureObjectKey =
      'schools/school-1/report-assets/signature/signature-v2.png'

    const detected = await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
    })
    expect(detected.tasksQueued).toBe(3)
    const tasks = await runtime.refreshService.listForScope({
      schoolId: runtime.schoolId,
      academicTermId: runtime.data.academicTerm.id,
    })
    for (const task of tasks) {
      expect(task.reason).toContain('SCHOOL_IDENTITY_CHANGED')
      expect(task.reason).toContain('SCHOOL_SIGNATURE_CHANGED')
    }

    const processed = await runtime.refreshService.processPending({})
    expect(processed.tasksCompleted).toBe(3)
    expect(runtime.repository.versions.size).toBe(6)
    expect(runtime.repository.batches.size).toBe(1)

    const summary = (
      await runtime.releaseService.listPlatformBatches({
        schoolId: runtime.schoolId,
      })
    ).find((batch) => batch.id === released.id)!
    expect(summary.overallStatus).toBe('CURRENT')
    expect(summary.progress.successful).toBe(3)
    expect(summary.progress.successPercentage).toBe(100)
    expect(summary.progress.outdated).toBe(0)
  })

  it('blocks refresh until results are accepted again, then refreshes only the changed pupil', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const released = await releaseTerm(runtime)
    const adaCard = cardFor(runtime, 'pupil-ada')
    runtime.data.submissions[0]!.status = 'SUBMITTED'

    const awaiting = await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
    })
    expect(awaiting.tasksAwaitingAcceptance).toBe(3)
    const awaitingTasks = await runtime.refreshService.listForScope({
      schoolId: runtime.schoolId,
      academicTermId: runtime.data.academicTerm.id,
    })
    expect(awaitingTasks).toHaveLength(3)
    for (const task of awaitingTasks) {
      expect(task.status).toBe('FAILED')
      expect(task.attempts).toBe(0)
      expect(task.lastError).toMatch(/^AWAITING_ACCEPTANCE:/)
    }

    const summary = (
      await runtime.releaseService.listPlatformBatches({
        schoolId: runtime.schoolId,
      })
    ).find((batch) => batch.id === released.id)!
    expect(summary.overallStatus).toBe('AWAITING_ACCEPTANCE')
    expect(summary.academicReviewStatus).toBe('AWAITING_ACCEPTANCE')
    expect(summary.progress.awaitingAcceptance).toBe(3)
    expect(summary.progress.outdated).toBe(3)

    const noop = await runtime.refreshService.processPending({})
    expect(noop.tasksChecked).toBe(0)
    expect(runtime.repository.versions.size).toBe(3)

    runtime.data.submissions[0]!.status = 'ACCEPTED'
    const math = runtime.data.scores.find(
      (score) =>
        score.pupilId === 'pupil-ada' && score.subjectId === 'sub-math',
    )!
    math.sbaContribution = '47.50'
    math.examContribution = '47.50'
    math.finalScore = '95.00'
    math.gradeLabel = 'A'
    math.gradeRemark = 'Excellent'

    const requeued = await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
    })
    expect(requeued.tasksQueued).toBe(1)
    expect(requeued.tasksAlreadyCurrent).toBe(2)
    expect(requeued.tasksSuperseded).toBe(3)
    const processed = await runtime.refreshService.processPending({})
    expect(processed.tasksCompleted).toBe(1)

    expect(runtime.repository.versions.size).toBe(4)
    const ada = await runtime.reportService.getCard(
      runtime.adminReportActor,
      adaCard.id,
    )
    expect(ada.versions.map((version) => version.version)).toEqual([2, 1])
    const allTasks = await runtime.refreshService.listForScope({
      schoolId: runtime.schoolId,
      academicTermId: runtime.data.academicTerm.id,
    })
    expect(allTasks).toHaveLength(4)
    expect(allTasks.filter((task) => task.status === 'SUPERSEDED')).toHaveLength(
      3,
    )
    expect(allTasks.filter((task) => task.status === 'COMPLETED')).toHaveLength(
      1,
    )
  })

  it('isolates canonical batches, cards and reconciliation across schools', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const secondData = remapSchoolData(
      makeReportData({
        schoolName: 'Bright Future School B',
        className: 'Basic 4',
        academicYearName: '2026/2027',
        academicTermName: 'Term 1',
      }),
      'b',
    )
    runtime.repository.data.push(secondData)

    const secondSchoolId = secondData.school.id
    const secondAdmin = {
      schoolId: secondSchoolId,
      userId: SCHOOL_ADMIN_USER_ID,
      membershipId: SCHOOL_ADMIN_MEMBERSHIP_ID,
      role: 'SCHOOL_ADMIN' as const,
    }

    const firstRequest = await runtime.workflow.submitRequest(
      runtime.adminReleaseActor,
      inputFor(runtime),
      runtime.adminReportAudit,
    )
    const secondRequest = await runtime.workflow.submitRequest(
      secondAdmin,
      {
        academicYearId: secondData.academicYear.id,
        academicTermId: secondData.academicTerm.id,
      },
      runtime.adminReportAudit,
    )
    const firstGenerated = await runtime.workflow.generate(
      runtime.platformActor,
      firstRequest.batch.id,
      runtime.platformReleaseAudit,
    )
    const secondGenerated = await runtime.workflow.generate(
      runtime.platformActor,
      secondRequest.batch.id,
      runtime.platformReleaseAudit,
    )

    expect(runtime.repository.batches.size).toBe(2)
    expect(runtime.repository.versions.size).toBe(6)
    const firstRow = runtime.repository.batches.get(firstGenerated.batch.id)!
    const secondRow = runtime.repository.batches.get(
      secondGenerated.batch.id,
    )!
    expect(firstRow.canonicalKey).toContain(runtime.schoolId)
    expect(secondRow.canonicalKey).toContain(secondSchoolId)
    expect(firstRow.canonicalKey).not.toBe(secondRow.canonicalKey)

    const firstList = await runtime.releaseService.listPlatformBatches({
      schoolId: runtime.schoolId,
    })
    const secondList = await runtime.releaseService.listPlatformBatches({
      schoolId: secondSchoolId,
    })
    expect(firstList.map((batch) => batch.id)).toEqual([firstRow.id])
    expect(secondList.map((batch) => batch.id)).toEqual([secondRow.id])

    const secondCard = [...runtime.repository.cards.values()].find(
      (card) => card.schoolId === secondSchoolId,
    )!
    await expect(
      runtime.reportService.getCard(
        runtime.adminReportActor,
        secondCard.id,
      ),
    ).rejects.toMatchObject({ statusCode: 404 })

    const reconciled = await runtime.reportService.reconcileCanonicalBatches(
      { schoolId: secondSchoolId },
      runtime.adminReportAudit,
      { dryRun: true },
    )
    expect(reconciled.groups).toHaveLength(1)
    expect(reconciled.groups[0]!.canonicalKey).toContain(secondSchoolId)
    expect(reconciled.groups[0]!.batchIds).toEqual([secondRow.id])
  })

  it(
    'serves current and historical versions accurately for preview and individual download with attribution',
    async () => {
      const data = makeReportData()
      const runtime = createReportRuntime({
        canonical: true,
        data,
        renderPdf: validPdfRender({
          textFor: (snapshot) =>
            `${snapshot.pupil.fullName} | ${snapshot.remarks?.teacher ?? ''}`,
        }),
      })
      await releaseTerm(runtime)
      const adaCard = cardFor(runtime, 'pupil-ada')
      inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
        'Updated remark for version two.'
      await runtime.refreshService.detectStale({
        schoolId: runtime.schoolId,
        ...inputFor(runtime),
      })
      await runtime.refreshService.processPending({})
      const versionsBefore = runtime.repository.versions.size
      expect(versionsBefore).toBe(4)

      const current = await runtime.reportService.preview(
        runtime.adminReportActor,
        adaCard.id,
        undefined,
        runtime.adminReportAudit,
      )
      const currentText = await extractPdfText(current.data)
      expect(currentText).toContain('Updated remark for version two.')
      expect(currentText).toContain('Ada Mensah Akosua')

      const historical = await runtime.reportService.preview(
        runtime.adminReportActor,
        adaCard.id,
        1,
        runtime.adminReportAudit,
      )
      const historicalText = await extractPdfText(historical.data)
      expect(historicalText).toContain('A focused and consistent learner.')
      expect(historicalText).not.toContain('Updated remark for version two.')

      const downloaded = await runtime.reportService.getStoredPdf(
        runtime.adminReportActor,
        adaCard.id,
        1,
        runtime.adminReportAudit,
      )
      expect(await extractPdfText(downloaded.data)).toBe(historicalText)
      expect(runtime.repository.versions.size).toBe(versionsBefore)

      const card = await runtime.reportService.getCard(
        runtime.adminReportActor,
        adaCard.id,
      )
      expect(card.versions.map((version) => version.version)).toEqual([2, 1])
      expect(card.versions[1]).toMatchObject({
        generationActorType: 'PLATFORM_SUPER_ADMIN',
        generationActorName: 'Platform Super Admin',
      })

      const storedV1 = [...runtime.repository.versions.values()].find(
        (version) =>
          version.reportCardId === adaCard.id && version.version === 1,
      )!
      storedV1.generatedByName = null
      storedV1.generationActorType = null
      storedV1.generationActorName = null
      const legacyCard = await runtime.reportService.getCard(
        runtime.adminReportActor,
        adaCard.id,
      )
      const legacyVersion = legacyCard.versions.find(
        (version) => version.version === 1,
      )!
      expect(legacyVersion.generatedByName).toBeNull()
      expect(legacyVersion.generationActorType).toBeNull()
      expect(legacyVersion.generationActorName).toBeNull()
    },
  )

  it(
    'merges the canonical current released versions for Print All without creating versions',
    async () => {
      const data = makeReportData()
      const runtime = createReportRuntime({
        canonical: true,
        data,
        renderPdf: validPdfRender({
          textFor: (snapshot) =>
            `${snapshot.pupil.fullName} | ${snapshot.remarks?.teacher ?? ''}`,
          pagesFor: (snapshot) =>
            (snapshot.remarks?.teacher ?? '').includes('Updated remark')
              ? 2
              : 1,
        }),
      })
      await releaseTerm(runtime)
      inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
        'Updated remark for two pages.'
      await runtime.refreshService.detectStale({
        schoolId: runtime.schoolId,
        ...inputFor(runtime),
      })
      await runtime.refreshService.processPending({})
      expect(runtime.repository.versions.size).toBe(4)

      const printAll = await runtime.reportService.getReportCollectionPdf(
        runtime.adminReportActor,
        {
          academicTermId: runtime.data.academicTerm.id,
          classId: runtime.data.class.id,
        },
        runtime.adminReportAudit,
      )

      expect(printAll.included).toBe(3)
      expect(printAll.excluded).toHaveLength(0)
      expect(printAll.pageCount).toBe(4)
      const merged = await PDFDocument.load(printAll.data)
      expect(merged.getPageCount()).toBe(4)
      expect(runtime.repository.versions.size).toBe(4)
      expect(runtime.repository.batches.size).toBe(1)
    },
  )

  it(
    'packages released PDFs into the canonical ZIP structure without regenerating or altering versions',
    async () => {
      const runtime = createReportRuntime({
        canonical: true,
        renderPdf: validPdfRender(),
      })
      await releaseTerm(runtime)
      const versionsBefore = runtime.repository.versions.size

      const archive = await runtime.reportService.getReportArchive(
        runtime.adminReportActor,
        {
          academicTermId: runtime.data.academicTerm.id,
          classId: runtime.data.class.id,
        },
        runtime.adminReportAudit,
      )

      expect(archive.included).toHaveLength(3)
      expect(archive.excluded).toHaveLength(0)
      expect(runtime.repository.versions.size).toBe(versionsBefore)
      expect(runtime.repository.batches.size).toBe(1)

      const entries = readZipEntries(archive.data).sort((left, right) =>
        left.name.localeCompare(right.name),
      )
      expect(entries.map((entry) => entry.name)).toEqual([
        'Wise Grade - Green Valley Academy - 2025-2026 - Term 3/Basic 6/Ada Mensah Akosua - GVA-2026-001.pdf',
        'Wise Grade - Green Valley Academy - 2025-2026 - Term 3/Basic 6/Esi Owusu - GVA-2026-003.pdf',
        'Wise Grade - Green Valley Academy - 2025-2026 - Term 3/Basic 6/Kojo Boateng - GVA-2026-002.pdf',
      ])
      for (const entry of entries) {
        const document = await PDFDocument.load(entry.data)
        expect(document.getPageCount()).toBe(1)
      }
    },
  )

  it('reports processing completion separately from successful generation when some pupils fail', async () => {
    const data = makeReportData({
      pupils: [
        DEFAULT_PUPILS[0]!,
        {
          ...DEFAULT_PUPILS[1]!,
          daysOpened: 10,
          daysAttended: 20,
        },
      ],
    })
    const runtime = createReportRuntime({ canonical: true, data })
    const generated = await runtime.reportService.generate(
      runtime.adminReportActor,
      classInput(runtime),
      runtime.adminReportAudit,
    )

    expect(generated.batch.status).toBe('COMPLETED_WITH_FAILURES')
    expect(generated.batch.generatedCount).toBe(1)
    expect(generated.batch.failedCount).toBe(1)

    const detail = await runtime.releaseService.getPlatformBatch(
      generated.batch.id,
    )
    expect(detail.generationStatus).toBe('COMPLETED_WITH_FAILURES')
    expect(detail.progress).toMatchObject({
      status: 'PARTIALLY_FAILED',
      totalEligible: 2,
      generated: 1,
      failed: 1,
      percentage: 100,
      processingPercentage: 100,
      successful: 1,
      successPercentage: 50,
    })
    expect(detail.overallStatus).toBe('PARTIALLY_FAILED')
  })

  it('never persists a stale refresh rendering when source data changes during rendering', async () => {
    const data = makeReportData()
    let armed = false
    const runtime = createReportRuntime({
      canonical: true,
      data,
      renderPdf: async (snapshot) => {
        const rendered = await validPdfRender({
          textFor: (item) =>
            `${item.pupil.fullName} | ${item.remarks?.teacher ?? ''}`,
        })(snapshot)
        if (armed) {
          armed = false
          inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
            'Latest remark after mid-render edit'
        }
        return rendered
      },
    })
    const released = await releaseTerm(runtime)
    const adaCard = cardFor(runtime, 'pupil-ada')
    inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
      'Intermediate remark'
    await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
      pupilId: 'pupil-ada',
    })
    armed = true

    const deferred = await runtime.refreshService.processPending({})
    expect(deferred.tasksSuperseded).toBe(1)
    expect(deferred.tasksCompleted).toBe(0)
    expect(runtime.repository.versions.size).toBe(3)
    const task = (
      await runtime.refreshService.listForScope({
        schoolId: runtime.schoolId,
        academicTermId: runtime.data.academicTerm.id,
        reportCardId: adaCard.id,
      })
    )[0]!
    expect(task.status).toBe('PENDING')
    expect(task.attempts).toBe(0)
    expect(task.lastError).toBeNull()

    const latestStored = (
      await runtime.reportService.latestReleasedForRefresh(
        runtime.schoolId,
        adaCard.id,
      )
    )!
    expect(latestStored.version.version).toBe(1)
    expect(
      (
        latestStored.snapshot as {
          remarks: { teacher: string | null }
        }
      ).remarks.teacher,
    ).toBe('A focused and consistent learner.')
    expect(runtime.repository.batches.get(released.id)!.status).toBe(
      'COMPLETED',
    )

    const completed = await runtime.refreshService.processPending({})
    expect(completed.tasksCompleted).toBe(1)
    expect(runtime.repository.versions.size).toBe(4)
    const card = await runtime.reportService.getCard(
      runtime.adminReportActor,
      adaCard.id,
    )
    expect(card.versions.map((version) => version.version)).toEqual([2, 1])
    const current = await runtime.reportService.preview(
      runtime.adminReportActor,
      adaCard.id,
    )
    expect(await extractPdfText(current.data)).toContain(
      'Latest remark after mid-render edit',
    )
  })

  it('reuses verified released artifacts for Print All and ZIP without re-rendering or creating versions', async () => {
    let renderCalls = 0
    const baseRender = validPdfRender()
    const runtime = createReportRuntime({
      canonical: true,
      renderPdf: async (snapshot, assets, options) => {
        renderCalls += 1
        void assets
        void options
        return baseRender(snapshot)
      },
    })
    await releaseTerm(runtime)
    expect(renderCalls).toBe(3)
    const versionsBefore = runtime.repository.versions.size

    const print = await runtime.reportService.getReportCollectionPdf(
      runtime.adminReportActor,
      {
        academicTermId: runtime.data.academicTerm.id,
        classId: runtime.data.class.id,
      },
    )
    expect(print.included).toBe(3)
    expect(renderCalls).toBe(6)

    const printAgain = await runtime.reportService.getReportCollectionPdf(
      runtime.adminReportActor,
      {
        academicTermId: runtime.data.academicTerm.id,
        classId: runtime.data.class.id,
      },
    )
    expect(printAgain.included).toBe(3)
    expect(renderCalls).toBe(6)

    const archive = await runtime.reportService.getReportArchive(
      runtime.adminReportActor,
      {
        academicTermId: runtime.data.academicTerm.id,
        classId: runtime.data.class.id,
      },
    )
    expect(archive.included).toHaveLength(3)
    expect(renderCalls).toBe(6)
    expect(runtime.repository.versions.size).toBe(versionsBefore)
    expect(runtime.repository.batches.size).toBe(1)
  })

  it('creates a new version when a legacy snapshot without a fingerprint changed', async () => {
    const runtime = createReportRuntime({ canonical: true })
    const batch = await runtime.repository.createBatch(
      runtime.adminReportActor,
      {
        ...inputFor(runtime),
        classId: runtime.data.class.id,
        scope: 'CLASS',
        requestedPupilCount: 1,
        status: 'PENDING',
      },
      runtime.adminReportAudit,
    )
    const base = structuredClone(
      buildReportSet(runtime.data).builds[0]!.snapshot!,
    ) as unknown as Record<string, unknown>
    delete base.fingerprint
    const baseSnapshot = base as unknown as Parameters<
      typeof runtime.repository.saveGeneratedReport
    >[1]['snapshot']
    const save = (
      versionId: string,
      snapshot: typeof baseSnapshot,
    ) =>
      runtime.repository.saveGeneratedReport(
        runtime.adminReportActor,
        {
          versionId,
          batchId: batch.id,
          academicYearId: runtime.data.academicYear.id,
          academicTermId: runtime.data.academicTerm.id,
          classId: runtime.data.class.id,
          pupilId: 'pupil-ada',
          snapshot,
          storageKey: `schools/${runtime.schoolId}/reports/legacy/${versionId}.pdf`,
          checksum: 'a'.repeat(64),
          byteSize: 10,
          pageCount: 1,
        },
        runtime.adminReportAudit,
      )

    const first = await save('legacy-v1', baseSnapshot)
    expect(first.version).toBe(1)

    const changed = structuredClone(base)
    changed.remarks = {
      ...((changed.remarks as Record<string, unknown> | undefined) ?? {}),
      teacher: 'Changed legacy remark',
    }
    const second = await save(
      'legacy-v2',
      changed as unknown as typeof baseSnapshot,
    )
    expect(second.version).toBe(2)
    expect(second.id).toBe('legacy-v2')

    const unchanged = structuredClone(changed)
    unchanged.generatedAt = new Date().toISOString()
    unchanged.reportCardId = 'different-card-id'
    const third = await save(
      'legacy-v3',
      unchanged as unknown as typeof baseSnapshot,
    )
    expect(third.version).toBe(2)
    expect(third.id).toBe('legacy-v2')
    expect(runtime.repository.versions.size).toBe(2)
  })
})
