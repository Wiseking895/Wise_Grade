import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { SESSION_COOKIE_NAME } from '../src/lib/cookies.js'
import { TEST_ORIGIN } from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { createReportRuntime } from './helpers/report-runtime-harness.js'

class ResilientAuthRepository extends FakeAuthRepository {
  touchCalls = 0
  touchCompleted = 0
  touchDelayMs = 0
  touchFailure: Error | null = null

  override async touchSession(sessionId: string): Promise<void> {
    this.touchCalls += 1

    if (this.touchDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.touchDelayMs))
    }

    if (this.touchFailure) {
      throw this.touchFailure
    }

    await super.touchSession(sessionId)
    this.touchCompleted += 1
  }
}

async function setup(touchFailure: Error | null) {
  const runtime = createReportRuntime()
  const created = await runtime.createRequest()
  const auth = new ResilientAuthRepository()
  auth.touchFailure = touchFailure
  const platformUser = await auth.createUser({
    email: `report-auth-${Date.now()}-${Math.random()}@example.com`,
    password: 'PlatformPassw0rd!',
    firstName: 'Platform',
    lastName: 'Supervisor',
    isPlatformAdmin: true,
  })
  const token = await auth.issueSessionFor(platformUser.id)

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

  const cookie = `${SESSION_COOKIE_NAME}=${token}`

  return {
    app,
    auth,
    runtime,
    batchId: created.batch.id,
    platformUser,
    cookie,
    token,
  }
}

describe('auth activity tracking resilience on report routes', () => {
  it('keeps valid sessions authenticated when touchSession fails', async () => {
    const context = await setup(new Error('activity tracking write failed'))

    const me = await request(context.app)
      .get('/api/auth/me')
      .set('Cookie', context.cookie)
    expect(me.status).toBe(200)
    expect(me.body.data.user.id).toBe(context.platformUser.id)

    const overview = await request(context.app)
      .get('/api/platform/reports/overview')
      .set('Cookie', context.cookie)
    expect(overview.status).toBe(200)

    const schools = await request(context.app)
      .get('/api/platform/reports/schools')
      .set('Cookie', context.cookie)
    expect(schools.status).toBe(200)
    expect(Array.isArray(schools.body.data.schools)).toBe(true)

    const batches = await request(context.app)
      .get('/api/platform/reports/batches')
      .set('Cookie', context.cookie)
    expect(batches.status).toBe(200)
    expect(Array.isArray(batches.body.data.batches)).toBe(true)

    const advance = await request(context.app)
      .post(`/api/platform/reports/batches/${context.batchId}/advance`)
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', context.cookie)
    expect(advance.status).toBe(200)

    expect(context.auth.touchCalls).toBe(5)
    expect(context.auth.touchCompleted).toBe(0)
  })

  it('still rejects missing and expired sessions without weakening auth', async () => {
    const context = await setup(new Error('activity tracking write failed'))

    const anonymous = await request(context.app).get(
      '/api/platform/reports/overview',
    )
    expect(anonymous.status).toBe(401)

    const expiredToken = await context.auth.issueSessionFor(
      context.platformUser.id,
      { expiresAt: new Date(Date.now() - 60_000) },
    )
    const expired = await request(context.app)
      .get('/api/auth/me')
      .set('Cookie', `${SESSION_COOKIE_NAME}=${expiredToken}`)
    expect(expired.status).toBe(401)
    expect(expired.body.error.code).toBe('session_expired')

    const unknown = await request(context.app)
      .get('/api/platform/reports/batches')
      .set('Cookie', `${SESSION_COOKIE_NAME}=not-a-real-session`)
    expect(unknown.status).toBe(401)

    expect(context.auth.touchCalls).toBe(0)
  })

  it('awaits activity tracking before completing a successful request', async () => {
    const context = await setup(null)
    context.auth.touchDelayMs = 40

    const me = await request(context.app)
      .get('/api/auth/me')
      .set('Cookie', context.cookie)

    expect(me.status).toBe(200)
    expect(context.auth.touchCalls).toBe(1)
    expect(context.auth.touchCompleted).toBe(1)
  })
})
