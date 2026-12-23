import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { SESSION_COOKIE_NAME } from '../src/lib/cookies.js'
import { ReportRecoveryService } from '../src/reports/recovery-service.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import { TEST_ORIGIN } from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakeCanonicalReportRepository } from './helpers/fake-canonical-report-repository.js'
import { makeReportData } from './helpers/report-fixtures.js'
import { tinyPng } from './helpers/png.js'
import {
  createReportRuntime,
  type ReportRuntime,
} from './helpers/report-runtime-harness.js'

function inputFor(runtime: ReportRuntime) {
  return {
    academicYearId: runtime.data.academicYear.id,
    academicTermId: runtime.data.academicTerm.id,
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

function assignUuidIdentifiers(data: ReportGenerationData) {
  data.school.id = randomUUID()
  data.academicYear.id = randomUUID()
  data.academicTerm.id = randomUUID()
  data.academicTerm.academicYearId = data.academicYear.id
  data.class.id = randomUUID()

  const subjectIds = new Map<string, string>()
  for (const subject of data.subjects) {
    const next = randomUUID()
    subjectIds.set(subject.id, next)
    subject.id = next
  }

  const pupilIds = new Map<string, string>()
  for (const pupil of data.pupils) {
    const next = randomUUID()
    pupilIds.set(pupil.id, next)
    pupil.id = next
  }

  for (const input of data.inputs) {
    input.schoolId = data.school.id
    input.academicYearId = data.academicYear.id
    input.academicTermId = data.academicTerm.id
    input.classId = data.class.id
    input.pupilId = pupilIds.get(input.pupilId) ?? input.pupilId
  }

  for (const score of data.scores) {
    score.pupilId = pupilIds.get(score.pupilId) ?? score.pupilId
    score.subjectId = subjectIds.get(score.subjectId) ?? score.subjectId
  }

  for (const submission of data.submissions) {
    submission.subjectId =
      subjectIds.get(submission.subjectId) ?? submission.subjectId
  }

  if (data.settings) {
    data.settings.schoolId = data.school.id
    data.settings.academicYearId = data.academicYear.id
    data.settings.academicTermId = data.academicTerm.id
  }
}

async function createHttpHarness(runtime: ReportRuntime) {
  const auth = new FakeAuthRepository()
  auth.seedSchool({
    id: runtime.schoolId,
    name: runtime.data.school.name,
    slug: runtime.data.school.slug,
  })
  const platformUser = await auth.createUser({
    email: `resilience-platform-${randomUUID()}@example.com`,
    password: 'PlatformPassw0rd!',
    firstName: 'Platform',
    lastName: 'Supervisor',
    isPlatformAdmin: true,
  })
  const platformToken = await auth.issueSessionFor(platformUser.id)
  const schoolUser = await auth.createUser({
    email: `resilience-school-${randomUUID()}@example.com`,
    password: 'SchoolPassw0rd!',
    firstName: 'School',
    lastName: 'Admin',
  })
  await auth.addMembership(schoolUser.id, runtime.schoolId, 'SCHOOL_ADMIN')
  const schoolToken = await auth.issueSessionFor(schoolUser.id)
  const recovery = new ReportRecoveryService({
    repository: runtime.repository,
    reports: runtime.reportService,
    releases: runtime.releaseService,
    worker: runtime.workerService,
    refresh: runtime.refreshService,
  })
  const app = createApp({
    authRepository: auth,
    reportRepository: runtime.repository,
    reportStorage: runtime.storage,
    reportService: runtime.reportService,
    reportReleaseRepository: runtime.releaseRepository,
    reportReleaseService: runtime.releaseService,
    reportWorkflowService: runtime.workflow,
    reportWorkerService: runtime.workerService,
    reportRecoveryService: recovery,
    reportRefreshTaskRepository: runtime.refreshTasks,
    reportRefreshService: runtime.refreshService,
    reportBatchLeaseStore: runtime.leaseStore,
    allowedOrigins: [TEST_ORIGIN],
    platformReportRateLimits: {
      requireReauth: (_req, _res, next) => next(),
      notifier: {
        async notify() {
          return null
        },
      },
      writeRateLimit: { windowMs: 60_000, max: 100 },
      advanceRateLimit: { windowMs: 60_000, max: 100 },
    },
    calendarScheduler: {
      async run() {
        return { executed: false, reason: 'DISABLED' }
      },
    },
  })

  return { app, recovery, platformToken, schoolToken }
}

describe('report refresh lease, retry and automatic activation resilience', () => {
  it('recovers an expired lease, fences the stale worker, and completes the refresh', async () => {
    let now = new Date('2026-12-23T10:00:00.000Z')
    const runtime = createReportRuntime({
      canonical: true,
      refreshClock: () => now,
      refreshLeaseTtlMs: 10_000,
      refreshMaxAttempts: 3,
    })
    const released = await releaseTerm(runtime)
    const adaCard = cardFor(runtime, 'pupil-ada')
    const versionsBefore = runtime.repository.versions.size
    inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
      'Updated while a worker held the lease.'

    const detected = await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
      pupilId: 'pupil-ada',
    })
    expect(detected.tasksQueued).toBe(1)
    const queued = (
      await runtime.refreshService.listForScope({
        schoolId: runtime.schoolId,
        academicTermId: runtime.data.academicTerm.id,
        reportCardId: adaCard.id,
      })
    )[0]!
    const claimed = await runtime.refreshTasks.claim(queued.id, {
      now,
      maxAttempts: 3,
      owner: 'worker-a',
      leaseTtlMs: 10_000,
    })
    expect(claimed).toMatchObject({
      status: 'RUNNING',
      attempts: 1,
      leaseOwner: 'worker-a',
    })
    expect(claimed!.leaseExpiresAt).toEqual(new Date(now.getTime() + 10_000))
    expect(runtime.refreshService.taskState(claimed!)).toBe('PROCESSING')

    const processing = await runtime.releaseService.getPlatformBatch(
      released.id,
    )
    expect(processing.overallStatus).toBe('REFRESHING')
    expect(processing.progress).toMatchObject({
      retryScheduled: 0,
      failedRefresh: 0,
      outdated: 1,
    })

    // A different worker identity cannot overwrite the active lease.
    expect(
      await runtime.refreshTasks.update(
        queued.id,
        { lastError: 'stale worker overwrite' },
        'worker-b',
      ),
    ).toBeNull()
    expect((await runtime.refreshTasks.findById(queued.id))!.lastError).toBeNull()

    now = new Date(now.getTime() + 10_001)
    const expired = (await runtime.refreshTasks.findById(queued.id))!
    expect(runtime.refreshService.taskState(expired)).toBe('RETRY_SCHEDULED')
    const waiting = await runtime.releaseService.getPlatformBatch(released.id)
    expect(waiting.overallStatus).toBe('RETRY_SCHEDULED')
    expect(waiting.progress).toMatchObject({
      retryScheduled: 1,
      failedRefresh: 0,
      outdated: 1,
    })

    const recovered = await runtime.refreshService.processPending({})
    expect(recovered).toMatchObject({
      tasksRecovered: 1,
      tasksChecked: 1,
      tasksCompleted: 1,
      tasksFailed: 0,
      tasksRetryScheduled: 0,
    })
    expect(runtime.repository.versions.size).toBe(versionsBefore + 1)
    const completed = (await runtime.refreshTasks.findById(queued.id))!
    expect(completed).toMatchObject({
      status: 'COMPLETED',
      attempts: 2,
      newVersion: 2,
      leaseOwner: null,
      leaseExpiresAt: null,
    })
    // The old worker's lease is gone, so even its final update is fenced out.
    expect(
      await runtime.refreshTasks.update(
        queued.id,
        { lastError: 'late stale worker write' },
        'worker-a',
      ),
    ).toBeNull()

    const current = await runtime.releaseService.getPlatformBatch(released.id)
    expect(current.overallStatus).toBe('CURRENT')
    expect(current.progress).toMatchObject({
      retryScheduled: 0,
      failedRefresh: 0,
      outdated: 0,
    })
    const card = await runtime.reportService.getCard(
      runtime.adminReportActor,
      adaCard.id,
    )
    expect(card.versions.map((version) => version.version)).toEqual([2, 1])
    expect(card.versions[0]).toMatchObject({
      generationActorType: 'AUTOMATIC_WORKER',
      generationActorName: 'Automatic report worker',
    })
  })

  it('recovers legacy RUNNING rows without a lease', async () => {
    const now = new Date('2026-12-23T10:00:00.000Z')
    const runtime = createReportRuntime({
      canonical: true,
      refreshClock: () => now,
      refreshMaxAttempts: 3,
    })
    const released = await releaseTerm(runtime)
    const kojoCard = cardFor(runtime, 'pupil-kojo')
    inputRecordFor(runtime, 'pupil-kojo').teacherRemarks =
      'Legacy running row recovery.'

    await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
      pupilId: 'pupil-kojo',
    })
    const task = (
      await runtime.refreshService.listForScope({
        schoolId: runtime.schoolId,
        academicTermId: runtime.data.academicTerm.id,
        reportCardId: kojoCard.id,
      })
    )[0]!
    const legacy = (await runtime.refreshTasks.update(task.id, {
      status: 'RUNNING',
      attempts: 1,
      startedAt: now,
      leaseOwner: null,
      leaseExpiresAt: null,
    }))!
    expect(runtime.refreshService.taskState(legacy)).toBe('RETRY_SCHEDULED')
    const dashboard = await runtime.releaseService.getPlatformBatch(released.id)
    expect(dashboard.overallStatus).toBe('RETRY_SCHEDULED')
    expect(dashboard.progress).toMatchObject({
      retryScheduled: 1,
      failedRefresh: 0,
    })

    const recovered = await runtime.refreshService.processPending({})
    expect(recovered).toMatchObject({
      tasksRecovered: 1,
      tasksChecked: 1,
      tasksCompleted: 1,
    })
    expect(runtime.repository.versions.size).toBe(4)
    const completed = (await runtime.refreshTasks.findById(task.id))!
    expect(completed).toMatchObject({
      status: 'COMPLETED',
      attempts: 2,
      newVersion: 2,
      leaseOwner: null,
      leaseExpiresAt: null,
    })
  })

  it('fails an exhausted expired lease permanently without replacing the current version', async () => {
    let now = new Date('2026-12-23T10:00:00.000Z')
    const runtime = createReportRuntime({
      canonical: true,
      refreshClock: () => now,
      refreshLeaseTtlMs: 10_000,
      refreshMaxAttempts: 1,
    })
    const released = await releaseTerm(runtime)
    const adaCard = cardFor(runtime, 'pupil-ada')
    inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
      'Exhausted lease must not publish stale data.'

    await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
      pupilId: 'pupil-ada',
    })
    const task = (
      await runtime.refreshService.listForScope({
        schoolId: runtime.schoolId,
        academicTermId: runtime.data.academicTerm.id,
        reportCardId: adaCard.id,
      })
    )[0]!
    await runtime.refreshTasks.claim(task.id, {
      now,
      maxAttempts: 1,
      owner: 'worker-gone',
      leaseTtlMs: 10_000,
    })
    now = new Date(now.getTime() + 11_000)

    const recovered = await runtime.refreshService.processPending({})
    expect(recovered).toMatchObject({
      tasksRecovered: 0,
      tasksChecked: 0,
      tasksCompleted: 0,
      tasksFailed: 1,
      tasksRetryScheduled: 0,
    })
    const failed = (await runtime.refreshTasks.findById(task.id))!
    expect(failed).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      permanentFailure: true,
      nextAttemptAt: null,
      completedAt: now,
    })
    expect(failed.lastError).toMatch(/^LEASE_EXPIRED:/)
    expect(runtime.repository.versions.size).toBe(3)
    expect((await runtime.refreshTasks.listRunnable(now, 10, 1)).length).toBe(0)

    const dashboard = await runtime.releaseService.getPlatformBatch(released.id)
    expect(dashboard.overallStatus).toBe('PARTIALLY_FAILED')
    expect(dashboard.progress).toMatchObject({
      retryScheduled: 0,
      failedRefresh: 1,
      outdated: 1,
    })
    const card = await runtime.reportService.getCard(
      runtime.adminReportActor,
      adaCard.id,
    )
    expect(card.versions.map((version) => version.version)).toEqual([1])
  })

  it('bounds retry backoff and marks exhausted transient failures permanently failed', async () => {
    let now = new Date('2026-12-23T10:00:00.000Z')
    const runtime = createReportRuntime({
      canonical: true,
      refreshClock: () => now,
      refreshMaxAttempts: 3,
      refreshRetryBaseDelayMs: 10_000,
      refreshMaxRetryDelayMs: 15_000,
    })
    const released = await releaseTerm(runtime)
    const adaCard = cardFor(runtime, 'pupil-ada')
    inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
      'Storage outage must preserve the released report.'
    await runtime.refreshService.detectStale({
      schoolId: runtime.schoolId,
      ...inputFor(runtime),
      pupilId: 'pupil-ada',
    })
    const originalPut = runtime.storage.putObject.bind(runtime.storage)
    runtime.storage.putObject = async () => {
      throw new Error('storage offline')
    }

    const first = await runtime.refreshService.processPending({})
    expect(first).toMatchObject({
      tasksChecked: 1,
      tasksRetryScheduled: 1,
      tasksCompleted: 0,
      tasksFailed: 0,
    })
    const taskId = (
      await runtime.refreshService.listForScope({
        schoolId: runtime.schoolId,
        academicTermId: runtime.data.academicTerm.id,
        reportCardId: adaCard.id,
      })
    )[0]!.id
    let task = (await runtime.refreshTasks.findById(taskId))!
    expect(task).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      permanentFailure: false,
      lastError: 'storage offline',
    })
    expect(task.nextAttemptAt).toEqual(new Date(now.getTime() + 10_000))
    expect(runtime.refreshService.taskState(task)).toBe('RETRY_SCHEDULED')
    let dashboard = await runtime.releaseService.getPlatformBatch(released.id)
    expect(dashboard.overallStatus).toBe('RETRY_SCHEDULED')
    expect(dashboard.progress).toMatchObject({
      retryScheduled: 1,
      failedRefresh: 0,
      outdated: 1,
    })

    const tooEarly = await runtime.refreshService.processPending({})
    expect(tooEarly.tasksChecked).toBe(0)

    now = new Date(now.getTime() + 10_000)
    const second = await runtime.refreshService.processPending({})
    expect(second).toMatchObject({
      tasksChecked: 1,
      tasksRetryScheduled: 1,
      tasksCompleted: 0,
      tasksFailed: 0,
    })
    task = (await runtime.refreshTasks.findById(taskId))!
    expect(task.attempts).toBe(2)
    expect(task.permanentFailure).toBe(false)
    // Exponential delay is capped at maxRetryDelayMs (10s * 2 is capped at 15s).
    expect(task.nextAttemptAt).toEqual(new Date(now.getTime() + 15_000))
    expect(runtime.repository.versions.size).toBe(3)

    now = new Date(now.getTime() + 15_000)
    const third = await runtime.refreshService.processPending({})
    expect(third).toMatchObject({
      tasksChecked: 1,
      tasksFailed: 1,
      tasksRetryScheduled: 0,
    })
    task = (await runtime.refreshTasks.findById(taskId))!
    expect(task).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      permanentFailure: true,
      nextAttemptAt: null,
    })
    expect(task.lastError).toMatch(/^RETRY_EXHAUSTED: storage offline/)
    expect(runtime.refreshService.taskState(task)).toBe('FAILED')
    expect(runtime.repository.versions.size).toBe(3)
    expect(runtime.repository.batches.get(released.id)).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
    })
    dashboard = await runtime.releaseService.getPlatformBatch(released.id)
    expect(dashboard.overallStatus).toBe('PARTIALLY_FAILED')
    expect(dashboard.progress).toMatchObject({
      retryScheduled: 0,
      failedRefresh: 1,
      outdated: 1,
    })
    expect(
      (await runtime.reportService.getCard(runtime.adminReportActor, adaCard.id))
        .versions.map((version) => version.version),
    ).toEqual([1])

    runtime.storage.putObject = originalPut as typeof runtime.storage.putObject
    now = new Date(now.getTime() + 60_000)
    const afterRestore = await runtime.refreshService.processPending({})
    expect(afterRestore.tasksChecked).toBe(0)
    expect(runtime.repository.versions.size).toBe(3)
  })

  it('runs a bounded scheduled stale sweep and completes refresh without a browser session', async () => {
    const runtime = createReportRuntime({ canonical: true })
    await releaseTerm(runtime)
    inputRecordFor(runtime, 'pupil-ada').teacherRemarks =
      'Bypassed mutation caught by scheduled sweep.'
    const sweep = vi.spyOn(
      runtime.repository as FakeCanonicalReportRepository,
      'listRefreshSweepScopes',
    )
    const recovery = new ReportRecoveryService({
      repository: runtime.repository,
      reports: runtime.reportService,
      releases: runtime.releaseService,
      worker: runtime.workerService,
      refresh: runtime.refreshService,
      reconciliationSweepScopes: 1,
    })

    const summary = await recovery.handleReconciliation({ budgetMs: 25_000 })
    expect(summary).toEqual({
      batchesChecked: 0,
      batchesQueued: 0,
      pupilsQueued: 0,
    })
    expect(sweep).toHaveBeenCalledWith(1)
    expect(runtime.repository.versions.size).toBe(4)
    const tasks = await runtime.refreshService.listForScope({
      schoolId: runtime.schoolId,
      academicTermId: runtime.data.academicTerm.id,
    })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      status: 'COMPLETED',
      newVersion: 2,
    })
    expect(tasks[0]!.reason).toMatch(/^SCHEDULED_STALE_SWEEP:/)
    expect(tasks[0]!.reason).toContain('REMARKS_CHANGED')
  })

  it('auto-activates direct platform generation once and leaves released batches untouched', async () => {
    const data = makeReportData()
    assignUuidIdentifiers(data)
    const runtime = createReportRuntime({ canonical: true, data })
    const { app, platformToken } = await createHttpHarness(runtime)
    const generate = () =>
      request(app)
        .post(`/api/platform/reports/schools/${runtime.schoolId}/reports/generate`)
        .set('Cookie', `${SESSION_COOKIE_NAME}=${platformToken}`)
        .set('Origin', TEST_ORIGIN)
        .send({
          academicYearId: runtime.data.academicYear.id,
          academicTermId: runtime.data.academicTerm.id,
          classId: runtime.data.class.id,
          scope: 'CLASS',
        })

    const first = await generate()
    expect(first.status).toBe(200)
    const batchId = first.body.data.batch.id as string
    expect(first.body.data.batch).toMatchObject({
      id: batchId,
      status: 'COMPLETED',
      generatedCount: 3,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
    expect(
      runtime.releaseRepository.transitions.map((transition) => transition.action),
    ).toEqual(['REPORT_RELEASE_APPROVED', 'REPORT_RELEASE_RELEASED'])

    const second = await generate()
    expect(second.status).toBe(200)
    expect(second.body.data.batch).toMatchObject({
      id: batchId,
      releaseStatus: 'RELEASED',
      generatedCount: 3,
    })
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
    expect(
      runtime.releaseRepository.transitions.map((transition) => transition.action),
    ).toEqual(['REPORT_RELEASE_APPROVED', 'REPORT_RELEASE_RELEASED'])

    const storedSnapshots = [...runtime.repository.versions.values()].map(
      (version) =>
        (version.snapshot as { school: { name: string } }).school.name,
    )
    const originalSchoolName = runtime.data.school.name
    runtime.data.school.name = 'Renamed After Release Academy'
    const third = await generate()
    expect(third.status).toBe(200)
    expect(third.body.data.batch).toMatchObject({
      id: batchId,
      releaseStatus: 'RELEASED',
      generatedCount: 3,
    })
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
    expect(
      [...runtime.repository.versions.values()].map(
        (version) =>
          (version.snapshot as { school: { name: string } }).school.name,
      ),
    ).toEqual(storedSnapshots)
    expect(storedSnapshots.every((name) => name === originalSchoolName)).toBe(
      true,
    )
    expect(
      runtime.releaseRepository.transitions.map((transition) => transition.action),
    ).toEqual(['REPORT_RELEASE_APPROVED', 'REPORT_RELEASE_RELEASED'])
  })

  it('never auto-releases a completed direct generation without accepted results', async () => {
    const data = makeReportData()
    for (const submission of data.submissions) {
      submission.status = 'RETURNED'
    }
    assignUuidIdentifiers(data)
    const runtime = createReportRuntime({ canonical: true, data })
    const { app, platformToken } = await createHttpHarness(runtime)

    const response = await request(app)
      .post(`/api/platform/reports/schools/${runtime.schoolId}/reports/generate`)
      .set('Cookie', `${SESSION_COOKIE_NAME}=${platformToken}`)
      .set('Origin', TEST_ORIGIN)
      .send({
        academicYearId: runtime.data.academicYear.id,
        academicTermId: runtime.data.academicTerm.id,
        classId: runtime.data.class.id,
        scope: 'CLASS',
      })

    expect(response.status).toBe(200)
    const batchId = response.body.data.batch.id as string
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
    expect(runtime.releaseRepository.transitions).toHaveLength(0)
    const detail = await runtime.releaseService.getPlatformBatch(batchId)
    expect(detail.releaseStatus).toBe('GENERATED')
    expect(detail.eligibility.eligible).toBe(false)
    expect(detail.eligibility.issues.map((issue) => issue.code)).toContain(
      'RESULTS_NOT_ACCEPTED',
    )
    expect(runtime.repository.batches.get(batchId)!.releaseStatus).toBe(
      'GENERATED',
    )
  })

  it('queues stale-report recovery after an authorised report asset upload', async () => {
    const data = makeReportData()
    assignUuidIdentifiers(data)
    const runtime = createReportRuntime({ canonical: true, data })
    await releaseTerm(runtime)
    runtime.data.school.name = 'Asset Updated Academy'
    const { app, schoolToken } = await createHttpHarness(runtime)

    const response = await request(app)
      .post(`/api/schools/${runtime.schoolId}/reports/assets`)
      .set('Cookie', `${SESSION_COOKIE_NAME}=${schoolToken}`)
      .set('Origin', TEST_ORIGIN)
      .send({
        kind: 'CREST',
        mimeType: 'image/png',
        originalName: 'crest.png',
        base64: tinyPng(4).toString('base64'),
      })

    expect(response.status).toBe(201)
    expect(response.body.data.asset).toMatchObject({
      kind: 'CREST',
      mimeType: 'image/png',
      originalName: 'crest.png',
    })
    const tasks = await runtime.refreshService.listForScope({
      schoolId: runtime.schoolId,
      academicTermId: runtime.data.academicTerm.id,
    })
    expect(tasks).toHaveLength(3)
    for (const task of tasks) {
      expect(task.status).toBe('PENDING')
      expect(task.reason).toMatch(/^REPORT_ASSET_UPDATED:/)
      expect(task.reason).toContain('SCHOOL_IDENTITY_CHANGED')
    }
    expect(runtime.repository.versions.size).toBe(3)
  })
})
