import type { RequestHandler } from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { HttpError } from '../src/errors/http-error.js'
import { SESSION_COOKIE_NAME } from '../src/lib/cookies.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { TEST_ORIGIN } from './helpers/auth-fixtures.js'
import { makeReportData } from './helpers/report-fixtures.js'
import {
  createReportRuntime,
  stubRenderPdf,
} from './helpers/report-runtime-harness.js'

const REAUTH_TOKEN = 'reauth-ok'

async function setupScenario() {
  const renderAttempts = new Map<string, number>()
  const failureBudget = new Map([
    ['pupil-kojo', 2],
    ['pupil-esi', 1],
  ])
  const runtime = createReportRuntime({
    data: makeReportData(),
    worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    renderPdf: async (snapshot, assets, options) => {
      const pupilId = snapshot.pupil.id
      const attempt = (renderAttempts.get(pupilId) ?? 0) + 1
      renderAttempts.set(pupilId, attempt)

      if (attempt <= (failureBudget.get(pupilId) ?? 0)) {
        throw new Error(`render failed for ${pupilId} attempt ${attempt}`)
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
  expect(generated.batch.releaseStatus).toBe('APPROVED')
  expect(generated.batch.generatedCount).toBe(1)
  expect(generated.batch.failedCount).toBe(2)

  const auth = new FakeAuthRepository()
  const platformUser = await auth.createUser({
    email: `report-pupil-retry-${Date.now()}@example.com`,
    password: 'PlatformPassw0rd!',
    firstName: 'Platform',
    lastName: 'Supervisor',
    isPlatformAdmin: true,
  })
  const platformToken = await auth.issueSessionFor(platformUser.id)
  const schoolUser = await auth.createUser({
    email: `report-pupil-school-${Date.now()}@example.com`,
    password: 'SchoolPassw0rd!',
    firstName: 'School',
    lastName: 'Admin',
  })
  await auth.addMembership(schoolUser.id, runtime.schoolId, 'SCHOOL_ADMIN')
  const schoolToken = await auth.issueSessionFor(schoolUser.id)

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
    reportBatchLeaseStore: runtime.leaseStore,
    allowedOrigins: [TEST_ORIGIN],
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

  function postRetry(
    pupilId: string,
    options: {
      token?: string
      origin?: string | null
      reauth?: boolean
    } = {},
  ) {
    let agent = request(app).post(
      `/api/platform/reports/batches/${batchId}/pupils/${encodeURIComponent(
        pupilId,
      )}/retry`,
    )

    if (options.origin !== null) {
      agent = agent.set('Origin', options.origin ?? TEST_ORIGIN)
    }
    if (options.token) {
      agent = agent.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${options.token}`,
      )
    }
    if (options.reauth !== false) {
      agent = agent.set('X-Platform-Reauth', REAUTH_TOKEN)
    }

    return agent
  }

  function postBatchRetry(options: { token?: string; reauth?: boolean } = {}) {
    let agent = request(app)
      .post(`/api/platform/reports/batches/${batchId}/retry`)
      .set('Origin', TEST_ORIGIN)

    if (options.token) {
      agent = agent.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${options.token}`,
      )
    }
    if (options.reauth !== false) {
      agent = agent.set('X-Platform-Reauth', REAUTH_TOKEN)
    }

    return agent
  }

  return {
    runtime,
    app,
    batchId,
    platformToken,
    schoolToken,
    renderAttempts,
    postRetry,
    postBatchRetry,
    getReauthChecks: () => reauthChecks,
  }
}

describe('platform individual failed-pupil retry HTTP route', () => {
  it('keeps the route behind authentication, platform admin, trusted origin and reauth', async () => {
    const scenario = await setupScenario()

    const anonymous = await scenario.postRetry('pupil-kojo')
    expect(anonymous.status).toBe(401)

    const schoolAdmin = await scenario.postRetry('pupil-kojo', {
      token: scenario.schoolToken,
    })
    expect(schoolAdmin.status).toBe(403)

    const untrustedOrigin = await scenario.postRetry('pupil-kojo', {
      token: scenario.platformToken,
      origin: null,
    })
    expect(untrustedOrigin.status).toBe(403)

    const missingReauth = await scenario.postRetry('pupil-kojo', {
      token: scenario.platformToken,
      reauth: false,
    })
    expect(missingReauth.status).toBe(403)
    expect(missingReauth.body.error).toMatchObject({
      code: 'reauth_required',
    })
    expect(scenario.getReauthChecks()).toBe(1)

    const unauthorizedUnknown = await scenario.postRetry(
      'pupil-does-not-exist',
      { token: scenario.schoolToken },
    )
    expect(unauthorizedUnknown.status).toBe(403)

    expect(scenario.runtime.repository.versions.size).toBe(1)
    expect(
      scenario.runtime.repository.failures.filter(
        (failure) => failure.clearedAt === null,
      ),
    ).toHaveLength(2)
    expect(scenario.runtime.releaseRepository.transitions).toHaveLength(0)
  })

  it('retries failed pupils in the same batch, increments attempts, preserves versions, and auto-releases only when all succeed', async () => {
    const scenario = await setupScenario()
    const { runtime, batchId } = scenario

    expect(
      runtime.repository.failures
        .filter(
          (failure) =>
            failure.batchId === batchId && failure.clearedAt === null,
        )
        .map((failure) => failure.pupilId)
        .sort(),
    ).toEqual(['pupil-esi', 'pupil-kojo'])

    const initialVersions = [...runtime.repository.versions.values()]
    expect(initialVersions).toHaveLength(1)
    const adaVersion = initialVersions[0]!

    const unknown = await scenario.postRetry('pupil-ghost', {
      token: scenario.platformToken,
    })
    expect(unknown.status).toBe(404)
    expect(unknown.body.error.message).toMatch(/no active generation failure/i)
    expect(runtime.repository.versions.size).toBe(1)

    // First retry of Kojo fails again: the failure row is reactivated with an
    // incremented attempt count and a new lastAttemptAt; counters stay accurate.
    const firstKojoFailure = runtime.repository.failures.find(
      (failure) => failure.pupilId === 'pupil-kojo',
    )!
    const firstAttemptAt = firstKojoFailure.lastAttemptAt!.getTime()

    const failedAgain = await scenario.postRetry('pupil-kojo', {
      token: scenario.platformToken,
    })
    expect(failedAgain.status).toBe(200)
    expect(failedAgain.body.data.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED_WITH_FAILURES',
      releaseStatus: 'APPROVED',
      requestedPupilCount: 3,
      generatedCount: 1,
      failedCount: 2,
      progress: {
        status: 'PARTIALLY_FAILED',
        totalEligible: 3,
        generated: 1,
        failed: 2,
        remaining: 0,
        percentage: 100,
      },
    })
    expect(failedAgain.body.data.batch.failures).toHaveLength(2)
    const kojoAfterRetryFailure = failedAgain.body.data.batch.failures.find(
      (failure: { pupilId: string }) => failure.pupilId === 'pupil-kojo',
    )
    expect(kojoAfterRetryFailure).toMatchObject({
      pupilName: 'Kojo Boateng',
      code: 'GENERATION_FAILED',
      stage: 'PDF_GENERATION',
      category: 'INFRASTRUCTURE',
      retryable: true,
      missingInput: false,
      attemptCount: 2,
      clearedAt: null,
    })
    expect(kojoAfterRetryFailure.message).toContain(
      'render failed for pupil-kojo attempt 2',
    )
    expect(firstKojoFailure.attemptCount).toBe(2)
    expect(firstKojoFailure.clearedAt).toBeNull()
    expect(firstKojoFailure.lastAttemptAt!.getTime()).toBeGreaterThanOrEqual(
      firstAttemptAt,
    )
    expect(runtime.repository.versions.size).toBe(1)
    expect(runtime.releaseRepository.transitions).toHaveLength(0)

    // Second retry succeeds for Kojo only; Ada's report is untouched and Esi
    // remains an active failure so the batch is still not released.
    const kojoSucceeded = await scenario.postRetry('pupil-kojo', {
      token: scenario.platformToken,
    })
    expect(kojoSucceeded.status).toBe(200)
    expect(kojoSucceeded.body.data.batch).toMatchObject({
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
      kojoSucceeded.body.data.batch.failures.map(
        (failure: { pupilId: string }) => failure.pupilId,
      ),
    ).toEqual(['pupil-esi'])
    expect(runtime.repository.versions.size).toBe(2)
    const kojoVersion = [...runtime.repository.versions.values()].find(
      (version) => version.batchId === batchId && version.id !== adaVersion.id,
    )!
    expect(kojoVersion).toBeDefined()
    expect(runtime.repository.versions.get(
      [...runtime.repository.versions.keys()].find(
        (key) => runtime.repository.versions.get(key) === adaVersion,
      )!,
    )).toBe(adaVersion)
    expect(runtime.storage.has(adaVersion.storageKey)).toBe(true)
    expect(runtime.storage.has(kojoVersion.storageKey)).toBe(true)
    expect(kojoVersion.storageKey).not.toBe(adaVersion.storageKey)
    expect(runtime.repository.failures.find((item) => item.pupilId === 'pupil-kojo')).toMatchObject({
      attemptCount: 2,
    })
    expect(
      runtime.repository.failures.find((item) => item.pupilId === 'pupil-kojo')
        ?.clearedAt,
    ).toBeInstanceOf(Date)
    expect(runtime.releaseRepository.transitions).toHaveLength(0)

    // Retry Failed Reports finishes the remaining failed pupil in the original
    // batch and releases automatically only after all reports succeed.
    const finalRetry = await scenario.postBatchRetry({
      token: scenario.platformToken,
    })
    expect(finalRetry.status).toBe(200)
    expect(finalRetry.body.data.batch).toMatchObject({
      id: batchId,
      generationStatus: 'COMPLETED',
      releaseStatus: 'RELEASED',
      requestedPupilCount: 3,
      generatedCount: 3,
      failedCount: 0,
      failureCodes: [],
      retryableFailureCount: 0,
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

    const finalVersions = [...runtime.repository.versions.values()]
    expect(finalVersions).toHaveLength(3)
    expect(new Set(finalVersions.map((version) => version.id)).size).toBe(3)
    expect(finalVersions.every((version) => version.batchId === batchId)).toBe(
      true,
    )
    expect(finalVersions.find((version) => version.id === adaVersion.id)).toBe(
      adaVersion,
    )
    expect(finalVersions.find((version) => version.id === kojoVersion.id)).toBe(
      kojoVersion,
    )
    expect(
      finalVersions.every((version) => runtime.storage.has(version.storageKey)),
    ).toBe(true)

    expect(
      runtime.repository.failures
        .filter((failure) => failure.batchId === batchId)
        .map((failure) => failure.clearedAt !== null),
    ).toEqual([true, true])
    expect(scenario.renderAttempts.get('pupil-ada')).toBe(1)
    expect(scenario.renderAttempts.get('pupil-kojo')).toBe(3)
    expect(scenario.renderAttempts.get('pupil-esi')).toBe(2)

    expect(
      runtime.releaseRepository.transitions.map((item) => item.action),
    ).toEqual(['REPORT_RELEASE_RELEASED'])
  })
})
