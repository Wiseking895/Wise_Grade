import express from 'express'
import type { RequestHandler } from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { MockPaymentProvider } from '../src/billing/provider.js'
import { HttpError } from '../src/errors/http-error.js'
import { SESSION_COOKIE_NAME } from '../src/lib/cookies.js'
import { errorHandler } from '../src/middleware/error-handler.js'
import { ReportRecoveryService } from '../src/reports/recovery-service.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import { createReportWorkerRouter } from '../src/reports/worker-routes.js'
import { createPlatformReportsRouter } from '../src/routes/report-release.js'
import { TEST_ORIGIN } from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { makeReportData } from './helpers/report-fixtures.js'
import {
  createReportRuntime,
  stubRenderPdf,
  type ReportRuntime,
} from './helpers/report-runtime-harness.js'

const REAUTH_TOKEN = 'reauth-ok'
const CRON_SECRET = 'report-recovery-cron-secret'
const WEBHOOK_SECRET = 'test-report-recovery-webhook-secret'

function pupilInput(data: ReportGenerationData, pupilId: string) {
  const input = data.inputs.find((item) => item.pupilId === pupilId)

  if (!input) {
    throw new Error(`Missing report input for ${pupilId}`)
  }

  return input
}

function recoveryFor(runtime: ReportRuntime) {
  return new ReportRecoveryService({
    repository: runtime.repository,
    reports: runtime.reportService,
    releases: runtime.releaseService,
    worker: runtime.workerService,
  })
}

async function setupScenario(
  options: {
    template?: 'standard' | 'christmas'
    renderCalls?: Array<{ pupilId: string; template: string | undefined }>
  } = {},
) {
  const renderAttempts = new Map<string, number>()
  const runtime = createReportRuntime({
    data: makeReportData(),
    template: options.template,
    worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    renderPdf: async (snapshot, assets, renderOptions) => {
      const pupilId = snapshot.pupil.id
      const attempt = (renderAttempts.get(pupilId) ?? 0) + 1
      renderAttempts.set(pupilId, attempt)
      options.renderCalls?.push({
        pupilId,
        template: renderOptions?.template,
      })

      if (pupilId === 'pupil-kojo' && attempt === 1) {
        throw new Error('temporary render outage')
      }
      if (pupilId === 'pupil-esi' && attempt === 1) {
        throw new Error('initial render failure')
      }

      return stubRenderPdf()(snapshot, assets, renderOptions)
    },
  })

  const created = await runtime.createRequest()
  const batchId = created.batch.id
  const generated = await runtime.workflow.generate(
    runtime.platformActor,
    batchId,
    runtime.platformReleaseAudit,
  )

  expect(generated.batch).toMatchObject({
    id: batchId,
    generationStatus: 'COMPLETED_WITH_FAILURES',
    releaseStatus: 'APPROVED',
    generatedCount: 1,
    failedCount: 2,
  })

  // Esi's stored failure is a missing-attendance class A cause whose live
  // attendance inputs are still missing, so she is not eligible for retry.
  const esiFailure = runtime.repository.failures.find(
    (failure) => failure.pupilId === 'pupil-esi',
  )
  expect(esiFailure).toBeDefined()
  esiFailure!.code = 'ATTENDANCE_MISSING'
  esiFailure!.message = 'Attendance is missing.'
  pupilInput(runtime.data, 'pupil-esi').daysOpened = null
  pupilInput(runtime.data, 'pupil-esi').daysAttended = null

  const recovery = recoveryFor(runtime)
  const auth = new FakeAuthRepository()
  const platformUser = await auth.createUser({
    email: `report-recovery-platform-${Date.now()}@example.com`,
    password: 'PlatformPassw0rd!',
    firstName: 'Platform',
    lastName: 'Supervisor',
    isPlatformAdmin: true,
  })
  const platformToken = await auth.issueSessionFor(platformUser.id)
  const schoolUser = await auth.createUser({
    email: `report-recovery-school-${Date.now()}@example.com`,
    password: 'SchoolPassw0rd!',
    firstName: 'School',
    lastName: 'Admin',
  })
  await auth.addMembership(schoolUser.id, runtime.schoolId, 'SCHOOL_ADMIN')
  const schoolToken = await auth.issueSessionFor(schoolUser.id)
  const teacherUser = await auth.createUser({
    email: `report-recovery-teacher-${Date.now()}@example.com`,
    password: 'TeacherPassw0rd!',
    firstName: 'Class',
    lastName: 'Teacher',
  })
  await auth.addMembership(teacherUser.id, runtime.schoolId, 'CLASS_TEACHER')
  const teacherToken = await auth.issueSessionFor(teacherUser.id)

  let reauthChecks = 0
  const requireReauth: RequestHandler = (req, _res, next) => {
    reauthChecks += 1
    if (req.get('X-Platform-Reauth') !== REAUTH_TOKEN) {
      next(
        new HttpError(
          403,
          'Re-authentication is required for this action.',
          undefined,
          'reauth_required',
        ),
      )
      return
    }
    next()
  }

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
    reportBatchLeaseStore: runtime.leaseStore,
    allowedOrigins: [TEST_ORIGIN],
    cronSecret: CRON_SECRET,
    platformReportRateLimits: {
      requireReauth,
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

  function getRecovery(
    query = '',
    requestOptions: { token?: string } = {},
  ) {
    let agent = request(app).get(`/api/platform/reports/recovery${query}`)
    if (requestOptions.token) {
      agent = agent.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${requestOptions.token}`,
      )
    }
    return agent
  }

  function postEligibleRetry(
    requestOptions: {
      token?: string
      origin?: string | null
      reauth?: boolean
    } = {},
  ) {
    let agent = request(app).post(
      `/api/platform/reports/batches/${batchId}/recovery/retry-eligible`,
    )

    if (requestOptions.origin !== null) {
      agent = agent.set('Origin', requestOptions.origin ?? TEST_ORIGIN)
    }
    if (requestOptions.token) {
      agent = agent.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${requestOptions.token}`,
      )
    }
    if (requestOptions.reauth !== false) {
      agent = agent.set('X-Platform-Reauth', REAUTH_TOKEN)
    }

    return agent
  }

  return {
    runtime,
    recovery,
    auth,
    app,
    batchId,
    platformToken,
    schoolToken,
    teacherToken,
    renderAttempts,
    renderCalls: options.renderCalls ?? [],
    getRecovery,
    postEligibleRetry,
    getReauthChecks: () => reauthChecks,
  }
}

function postLegacyRetry(
  app: ReturnType<typeof createApp>,
  path: string,
  options: {
    token?: string
    origin?: string | null
    reauth?: boolean
  } = {},
) {
  let agent = request(app).post(path)

  if (options.origin !== null) {
    agent = agent.set('Origin', options.origin ?? TEST_ORIGIN)
  }
  if (options.token) {
    agent = agent.set('Cookie', `${SESSION_COOKIE_NAME}=${options.token}`)
  }
  if (options.reauth !== false) {
    agent = agent.set('X-Platform-Reauth', REAUTH_TOKEN)
  }

  return agent
}

describe('platform report recovery HTTP routes', () => {
  it('serves the grouped recovery dashboard only to platform admins with validated filters', async () => {
    const scenario = await setupScenario()

    const anonymous = await request(scenario.app).get(
      '/api/platform/reports/recovery',
    )
    expect(anonymous.status).toBe(401)

    const schoolAdmin = await scenario.getRecovery('', {
      token: scenario.schoolToken,
    })
    expect(schoolAdmin.status).toBe(403)

    const teacher = await scenario.getRecovery('', {
      token: scenario.teacherToken,
    })
    expect(teacher.status).toBe(403)

    const dashboardResponse = await scenario.getRecovery('', {
      token: scenario.platformToken,
    })
    expect(dashboardResponse.status).toBe(200)
    const dashboard = dashboardResponse.body.data.dashboard
    expect(dashboard.groups).toHaveLength(1)
    expect(dashboard.groups[0]).toMatchObject({
      key: 'school-1|year-1|term-1',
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
    expect(dashboard.totals).toEqual({
      activeFailures: 2,
      recoverable: 1,
      awaitingMissingInformation: 1,
      awaitingAcademicAcceptance: 0,
      requiresManualIntervention: 0,
      retryQueued: 0,
      processing: 0,
    })
    expect(typeof dashboard.generatedAt).toBe('string')

    const summary = dashboard.groups[0].batches[0]
    expect(summary).toMatchObject({
      batchId: scenario.batchId,
      batchStatus: 'COMPLETED_WITH_FAILURES',
      releaseStatus: 'APPROVED',
      requestedPupilCount: 3,
      generatedCount: 1,
      processingCount: 0,
      failedCount: 2,
      remainingCount: 0,
      eligiblePupilIds: ['pupil-kojo'],
    })
    const kojoAssessment = summary.assessments.find(
      (item: { pupilId: string | null }) => item.pupilId === 'pupil-kojo',
    )
    expect(kojoAssessment).toMatchObject({
      pupilId: 'pupil-kojo',
      pupilName: 'Kojo Boateng',
      code: 'GENERATION_FAILED',
      failureClass: 'B',
      state: 'READY_FOR_RETRY',
      eligibleForRetry: true,
    })
    const esiAssessment = summary.assessments.find(
      (item: { pupilId: string | null }) => item.pupilId === 'pupil-esi',
    )
    expect(esiAssessment).toMatchObject({
      pupilId: 'pupil-esi',
      pupilName: 'Esi Owusu',
      code: 'ATTENDANCE_MISSING',
      failureClass: 'A',
      state: 'AWAITING_CORRECTION',
      eligibleForRetry: false,
      automaticRetryEligible: false,
    })

    const bySchool = await scenario.getRecovery('?schoolId=school-1', {
      token: scenario.platformToken,
    })
    expect(bySchool.status).toBe(200)
    expect(bySchool.body.data.dashboard.groups).toHaveLength(1)
    expect(bySchool.body.data.dashboard.totals.activeFailures).toBe(2)

    const otherSchool = await scenario.getRecovery('?schoolId=school-2', {
      token: scenario.platformToken,
    })
    expect(otherSchool.status).toBe(200)
    expect(otherSchool.body.data.dashboard.groups).toEqual([])
    expect(otherSchool.body.data.dashboard.totals.activeFailures).toBe(0)

    const crossSchool = await scenario.getRecovery(
      '?schoolId=school-2&pupilId=pupil-kojo',
      { token: scenario.platformToken },
    )
    expect(crossSchool.status).toBe(200)
    expect(crossSchool.body.data.dashboard.groups).toEqual([])

    const byBatch = await scenario.getRecovery(
      `?batchId=${encodeURIComponent(scenario.batchId)}`,
      { token: scenario.platformToken },
    )
    expect(byBatch.status).toBe(200)
    expect(byBatch.body.data.dashboard.groups).toHaveLength(1)
    expect(byBatch.body.data.dashboard.groups[0].batches).toHaveLength(1)
    expect(
      byBatch.body.data.dashboard.groups[0].batches[0].batchId,
    ).toBe(scenario.batchId)

    const byPupil = await scenario.getRecovery('?pupilId=pupil-kojo', {
      token: scenario.platformToken,
    })
    expect(byPupil.status).toBe(200)
    expect(
      byPupil.body.data.dashboard.groups[0].batches[0].assessments,
    ).toHaveLength(1)
    expect(
      byPupil.body.data.dashboard.groups[0].batches[0].assessments[0].pupilId,
    ).toBe('pupil-kojo')

    const byTerm = await scenario.getRecovery(
      '?academicYearId=year-1&academicTermId=term-1',
      { token: scenario.platformToken },
    )
    expect(byTerm.status).toBe(200)
    expect(byTerm.body.data.dashboard.groups).toHaveLength(1)

    const byClass = await scenario.getRecovery('?classId=class-1', {
      token: scenario.platformToken,
    })
    expect(byClass.status).toBe(200)
    expect(byClass.body.data.dashboard.groups).toHaveLength(1)

    const blankFilter = await scenario.getRecovery('?schoolId=', {
      token: scenario.platformToken,
    })
    expect(blankFilter.status).toBe(400)

    const whitespaceFilter = await scenario.getRecovery('?schoolId=%20%20', {
      token: scenario.platformToken,
    })
    expect(whitespaceFilter.status).toBe(400)

    const unknownFilter = await scenario.getRecovery('?unknown=value', {
      token: scenario.platformToken,
    })
    expect(unknownFilter.status).toBe(400)

    const longFilter = await scenario.getRecovery(
      `?pupilId=${'x'.repeat(201)}`,
      { token: scenario.platformToken },
    )
    expect(longFilter.status).toBe(400)
  })

  it('protects bulk eligible retry with auth, platform role, trusted origin and reauth while keeping legacy routes protected', async () => {
    const scenario = await setupScenario()
    const legacyBatchPath = `/api/platform/reports/batches/${scenario.batchId}/retry`
    const legacyPupilPath = `/api/platform/reports/batches/${scenario.batchId}/pupils/pupil-kojo/retry`

    const anonymous = await postLegacyRetry(
      scenario.app,
      `/api/platform/reports/batches/${scenario.batchId}/recovery/retry-eligible`,
    )
    expect(anonymous.status).toBe(401)

    const schoolAdmin = await scenario.postEligibleRetry({
      token: scenario.schoolToken,
    })
    expect(schoolAdmin.status).toBe(403)

    const teacher = await scenario.postEligibleRetry({
      token: scenario.teacherToken,
    })
    expect(teacher.status).toBe(403)

    const missingOrigin = await scenario.postEligibleRetry({
      token: scenario.platformToken,
      origin: null,
    })
    expect(missingOrigin.status).toBe(403)
    expect(missingOrigin.body.error).toMatchObject({
      code: 'csrf_origin_missing',
    })

    const untrustedOrigin = await scenario.postEligibleRetry({
      token: scenario.platformToken,
      origin: 'https://untrusted.example',
    })
    expect(untrustedOrigin.status).toBe(403)
    expect(untrustedOrigin.body.error.message).toMatch(
      /Origin is not allowed/i,
    )

    const missingReauth = await scenario.postEligibleRetry({
      token: scenario.platformToken,
      reauth: false,
    })
    expect(missingReauth.status).toBe(403)
    expect(missingReauth.body.error).toMatchObject({
      code: 'reauth_required',
    })
    expect(scenario.getReauthChecks()).toBe(1)

    // Legacy batch and per-pupil retry contracts remain protected.
    const legacyAnonymous = await postLegacyRetry(
      scenario.app,
      legacyBatchPath,
    )
    expect(legacyAnonymous.status).toBe(401)
    const legacySchool = await postLegacyRetry(scenario.app, legacyBatchPath, {
      token: scenario.schoolToken,
    })
    expect(legacySchool.status).toBe(403)
    const legacyPupilAnonymous = await postLegacyRetry(
      scenario.app,
      legacyPupilPath,
    )
    expect(legacyPupilAnonymous.status).toBe(401)
    const legacyPupilSchool = await postLegacyRetry(
      scenario.app,
      legacyPupilPath,
      { token: scenario.schoolToken },
    )
    expect(legacyPupilSchool.status).toBe(403)

    expect(scenario.runtime.repository.versions.size).toBe(1)
    expect(
      scenario.runtime.repository.failures.filter(
        (failure) => failure.clearedAt === null,
      ),
    ).toHaveLength(2)
    expect(scenario.runtime.releaseRepository.transitions).toHaveLength(0)
    expect(
      scenario.runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_RETRY_QUEUED',
      ),
    ).toHaveLength(0)
  })

  it('retries only eligible failed pupils over HTTP, preserves successes and batch id, and surfaces genuine conflicts', async () => {
    const scenario = await setupScenario()
    const { runtime, batchId } = scenario
    const initialVersions = [...runtime.repository.versions.values()]
    expect(initialVersions).toHaveLength(1)
    const adaVersion = initialVersions[0]!
    const adaVersionEntry = [...runtime.repository.versions.entries()].find(
      ([, version]) => version === adaVersion,
    )
    expect(adaVersionEntry).toBeDefined()

    const first = await scenario.postEligibleRetry({
      token: scenario.platformToken,
    })
    expect(first.status).toBe(200)
    expect(first.body.data).toMatchObject({
      outcome: 'CLAIMED',
      alreadyRunning: false,
      eligiblePupilIds: ['pupil-kojo'],
      claimedPupilIds: ['pupil-kojo'],
      skippedPupilIds: ['pupil-esi'],
    })
    expect(first.body.data.batch).toMatchObject({
      id: batchId,
      schoolId: 'school-1',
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
    expect(first.body.data.batch.failures).toHaveLength(1)
    expect(
      first.body.data.batch.failures[0].pupilId,
    ).toBe('pupil-esi')
    expect(first.body.data.batch.versions).toHaveLength(2)
    expect(JSON.stringify(first.body)).not.toContain('storageKey')

    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.versions.get(adaVersionEntry![0])).toBe(
      adaVersion,
    )
    expect(runtime.storage.has(adaVersion.storageKey)).toBe(true)
    expect(scenario.renderAttempts.get('pupil-ada')).toBe(1)
    expect(scenario.renderAttempts.get('pupil-kojo')).toBe(2)
    expect(scenario.renderAttempts.get('pupil-esi')).toBe(1)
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
    expect(
      runtime.repository.audits.find(
        (audit) => audit.action === 'REPORT_RECOVERY_RETRY_QUEUED',
      ),
    ).toMatchObject({
      entityId: batchId,
      metadata: {
        eligiblePupilIds: ['pupil-kojo'],
        skippedPupilIds: ['pupil-esi'],
        source: 'PLATFORM_MANUAL',
      },
    })

    // A repeated click while only unresolved missing information remains is a
    // 409 conflict with counts and triggers no rendering.
    const rejected = await scenario.postEligibleRetry({
      token: scenario.platformToken,
    })
    expect(rejected.status).toBe(409)
    expect(rejected.body.error.message).toMatch(
      /no failed reports are eligible/i,
    )
    expect(rejected.body.error.details).toMatchObject({
      counts: {
        activeFailures: 1,
        awaitingMissingInformation: 1,
        recoverable: 0,
      },
    })
    expect(scenario.renderAttempts.get('pupil-kojo')).toBe(2)
    expect(runtime.repository.versions.size).toBe(2)

    // The live correction makes Esi eligible on the original batch; the last
    // recovered failure finalizes and releases it without touching successes.
    pupilInput(runtime.data, 'pupil-esi').daysOpened = 60
    pupilInput(runtime.data, 'pupil-esi').daysAttended = 54
    const final = await scenario.postEligibleRetry({
      token: scenario.platformToken,
    })
    expect(final.status).toBe(200)
    expect(final.body.data).toMatchObject({
      outcome: 'CLAIMED',
      alreadyRunning: false,
      eligiblePupilIds: ['pupil-esi'],
      claimedPupilIds: ['pupil-esi'],
      skippedPupilIds: [],
    })
    expect(final.body.data.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED',
      releaseStatus: 'RELEASED',
      requestedPupilCount: 3,
      generatedCount: 3,
      failedCount: 0,
      reportCount: 3,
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
    expect(final.body.data.batch.versions).toHaveLength(3)
    expect(runtime.repository.versions.get(adaVersionEntry![0])).toBe(
      adaVersion,
    )
    expect(runtime.repository.versions.size).toBe(3)
    expect(scenario.renderAttempts.get('pupil-ada')).toBe(1)
    expect(scenario.renderAttempts.get('pupil-kojo')).toBe(2)
    expect(scenario.renderAttempts.get('pupil-esi')).toBe(2)
    expect(
      runtime.repository.failures.every(
        (failure) => failure.clearedAt !== null,
      ),
    ).toBe(true)
    expect(
      runtime.releaseRepository.transitions.map(
        (transition) => transition.action,
      ),
    ).toEqual(['REPORT_RELEASE_RELEASED'])

    const versionId = final.body.data.batch.versions[0].id as string
    const preview = await request(scenario.app)
      .get(
        `/api/platform/reports/batches/${batchId}/versions/${versionId}/preview`,
      )
      .set('Cookie', `${SESSION_COOKIE_NAME}=${scenario.platformToken}`)
    expect(preview.status).toBe(200)
    expect(preview.headers['content-type']).toContain('application/pdf')
    expect(preview.headers['cache-control']).toBe('private, no-store')
    expect(Buffer.from(preview.body).subarray(0, 5).toString()).toBe('%PDF-')

    // After completion the same action is a genuine 409 and never creates a
    // duplicate batch, version or render.
    const afterComplete = await scenario.postEligibleRetry({
      token: scenario.platformToken,
    })
    expect(afterComplete.status).toBe(409)
    expect(afterComplete.body.error.message).toMatch(
      /only an accepted request with pending generation/i,
    )
    expect(scenario.renderAttempts.get('pupil-ada')).toBe(1)
    expect(runtime.repository.versions.size).toBe(3)
  })

  it.each(['standard', 'christmas'] as const)(
    'preserves the %s template through HTTP recovery and streams recovered PDFs',
    async (template) => {
      const renderCalls: Array<{
        pupilId: string
        template: string | undefined
      }> = []
      const scenario = await setupScenario({ template, renderCalls })

      const outcome = await scenario.postEligibleRetry({
        token: scenario.platformToken,
      })
      expect(outcome.status).toBe(200)
      expect(outcome.body.data.batch).toMatchObject({
        id: scenario.batchId,
        generationStatus: 'COMPLETED_WITH_FAILURES',
        releaseStatus: 'APPROVED',
        generatedCount: 2,
        failedCount: 1,
      })
      expect(renderCalls.length).toBeGreaterThanOrEqual(3)
      expect(
        renderCalls.every((call) => call.template === template),
      ).toBe(true)

      const kojoVersion = outcome.body.data.batch.versions.find(
        (version: { pupilId: string }) => version.pupilId === 'pupil-kojo',
      )
      expect(kojoVersion).toBeDefined()
      const preview = await request(scenario.app)
        .get(
          `/api/platform/reports/batches/${scenario.batchId}/versions/${kojoVersion.id}/preview`,
        )
        .set('Cookie', `${SESSION_COOKIE_NAME}=${scenario.platformToken}`)
      expect(preview.status).toBe(200)
      expect(preview.headers['content-type']).toContain('application/pdf')
      expect(Buffer.from(preview.body).subarray(0, 5).toString()).toBe('%PDF-')
    },
  )

  it('fails recovery endpoints closed with 503 when no recovery service is mounted while legacy routes stay available', async () => {
    const scenario = await setupScenario()
    const miniApp = express()
    miniApp.use(express.json())
    miniApp.use(
      '/api/platform/reports',
      createPlatformReportsRouter(
        scenario.auth,
        scenario.runtime.releaseService,
        scenario.runtime.reportService,
        scenario.runtime.workflow,
        [TEST_ORIGIN],
      ),
    )
    miniApp.use(errorHandler)

    const platformCookie = `${SESSION_COOKIE_NAME}=${scenario.platformToken}`
    const recovery = await request(miniApp)
      .get('/api/platform/reports/recovery')
      .set('Cookie', platformCookie)
    expect(recovery.status).toBe(503)
    expect(recovery.body.error).toBeTruthy()

    const retryEligible = await request(miniApp)
      .post(
        `/api/platform/reports/batches/${scenario.batchId}/recovery/retry-eligible`,
      )
      .set('Cookie', platformCookie)
      .set('Origin', TEST_ORIGIN)
      .set('X-Platform-Reauth', REAUTH_TOKEN)
    expect(retryEligible.status).toBe(503)
    expect(retryEligible.body.error).toBeTruthy()

    const legacyOverview = await request(miniApp)
      .get('/api/platform/reports/overview')
      .set('Cookie', platformCookie)
    expect(legacyOverview.status).toBe(200)
    expect(scenario.runtime.repository.versions.size).toBe(1)
  })
})

describe('protected report worker cron recovery reconciliation', () => {
  it('reconciles corrected eligible failures without a browser session or secret leakage', async () => {
    const renderAttempts = new Map<string, number>()
    const runtime = createReportRuntime({
      data: makeReportData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, renderOptions) => {
        const attempt = (renderAttempts.get(snapshot.pupil.id) ?? 0) + 1
        renderAttempts.set(snapshot.pupil.id, attempt)

        if (snapshot.pupil.id === 'pupil-esi' && attempt === 1) {
          throw new Error('initial render failure')
        }

        return stubRenderPdf()(snapshot, assets, renderOptions)
      },
    })
    const created = await runtime.createRequest()
    const batchId = created.batch.id
    const generated = await runtime.workflow.generate(
      runtime.platformActor,
      batchId,
      runtime.platformReleaseAudit,
    )
    expect(generated.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED_WITH_FAILURES',
      releaseStatus: 'APPROVED',
      generatedCount: 2,
      failedCount: 1,
    })

    const failure = runtime.repository.failures.find(
      (item) => item.pupilId === 'pupil-esi',
    )
    expect(failure).toBeDefined()
    failure!.code = 'ATTENDANCE_MISSING'
    failure!.message = 'Attendance is missing.'
    pupilInput(runtime.data, 'pupil-esi').daysOpened = null
    pupilInput(runtime.data, 'pupil-esi').daysAttended = null

    const recovery = recoveryFor(runtime)

    function appWith(cronSecret: string) {
      return createApp({
        authRepository: new FakeAuthRepository(),
        reportRepository: runtime.repository,
        reportStorage: runtime.storage,
        reportService: runtime.reportService,
        reportReleaseRepository: runtime.releaseRepository,
        reportReleaseService: runtime.releaseService,
        reportWorkflowService: runtime.workflow,
        reportWorkerService: runtime.workerService,
        reportRecoveryService: recovery,
        reportBatchLeaseStore: runtime.leaseStore,
        allowedOrigins: [TEST_ORIGIN],
        cronSecret,
        paymentProvider: new MockPaymentProvider({
          webhookSecret: WEBHOOK_SECRET,
          maxSkewSeconds: 300,
        }),
        calendarScheduler: {
          async run() {
            return { executed: false, reason: 'DISABLED' }
          },
        },
      })
    }

    const disabled = await request(appWith('')).get('/api/internal/reports')
    expect(disabled.status).toBe(503)
    expect(disabled.body.error.message).toMatch(/CRON_SECRET/)

    const app = appWith(CRON_SECRET)
    const missingAuth = await request(app).get('/api/internal/reports')
    expect(missingAuth.status).toBe(401)
    const wrongAuth = await request(app)
      .post('/api/internal/reports')
      .set('Authorization', 'Bearer wrong-secret')
      .send({})
    expect(wrongAuth.status).toBe(401)
    const invalidMaxBatches = await request(app)
      .get('/api/internal/reports?maxBatches=999')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
    expect(invalidMaxBatches.status).toBe(400)

    // Before the attendance correction is persisted, scheduled reconciliation
    // must not retry the still-unresolved failure.
    const beforeCorrection = await request(app)
      .post('/api/internal/reports')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .send({ maxBatches: 1 })
    expect(beforeCorrection.status).toBe(200)
    expect(beforeCorrection.body.data.results).toEqual([])
    expect(renderAttempts.get('pupil-esi')).toBe(1)
    expect(runtime.repository.versions.size).toBe(2)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED_WITH_FAILURES',
      generatedCount: 2,
      failedCount: 1,
      releaseStatus: 'APPROVED',
    })
    expect(
      runtime.repository.failures.find(
        (item) => item.pupilId === 'pupil-esi',
      )?.clearedAt,
    ).toBeNull()
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toHaveLength(0)

    // The correction is persisted without any browser trigger; the next cron
    // invocation finds, queues, generates and releases the same original batch.
    pupilInput(runtime.data, 'pupil-esi').daysOpened = 60
    pupilInput(runtime.data, 'pupil-esi').daysAttended = 51
    const reconciled = await request(app)
      .post('/api/internal/reports')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .send({ maxBatches: 1 })
    expect(reconciled.status).toBe(200)
    expect(Array.isArray(reconciled.body.data.results)).toBe(true)
    const serialized = JSON.stringify(reconciled.body)
    expect(serialized).not.toContain(CRON_SECRET)
    expect(serialized).not.toContain('storageKey')
    expect(serialized).not.toContain('Bearer')

    expect(renderAttempts.get('pupil-esi')).toBe(2)
    expect(runtime.repository.versions.size).toBe(3)
    expect(runtime.repository.batches.get(batchId)).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 3,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
    expect(
      runtime.repository.failures.find(
        (item) => item.pupilId === 'pupil-esi',
      )?.clearedAt,
    ).toBeInstanceOf(Date)
    expect(
      runtime.repository.audits.find(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toMatchObject({
      entityId: batchId,
      metadata: {
        pupilIds: ['pupil-esi'],
        reason: 'SCHEDULED_RECONCILIATION',
      },
    })
    expect(
      runtime.releaseRepository.transitions.map(
        (transition) => transition.action,
      ),
    ).toEqual(['REPORT_RELEASE_RELEASED'])

    // A subsequent cron pass is idempotent and queues nothing new.
    const second = await request(app)
      .get('/api/internal/reports')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
    expect(second.status).toBe(200)
    expect(second.body.data.results).toEqual([])
    expect(runtime.repository.versions.size).toBe(3)
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_RECOVERY_AUTO_QUEUED',
      ),
    ).toHaveLength(1)
  })

  it('keeps the protected worker response when reconciliation throws', async () => {
    const runtime = createReportRuntime({
      data: makeReportData(),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    })
    const miniApp = express()
    miniApp.use(express.json())
    miniApp.use(
      '/api/internal/reports',
      createReportWorkerRouter(runtime.workerService, {
        secret: CRON_SECRET,
        reconcile: async () => {
          throw new Error('reconciliation failed')
        },
      }),
    )
    miniApp.use(errorHandler)

    const response = await request(miniApp)
      .get('/api/internal/reports')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
    expect(response.status).toBe(200)
    expect(response.body.data.results).toEqual([])
    expect(JSON.stringify(response.body)).not.toContain(CRON_SECRET)
  })
})
