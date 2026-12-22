import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, type AppOptions } from '../src/app.js'
import {
  clearSessionCookieOptions,
  sessionCookieOptions,
  subjectSessionCookieOptions,
} from '../src/auth/session.js'
import {
  MockPaymentProvider,
  signMockWebhook,
} from '../src/billing/provider.js'
import {
  createReportWorkerHandler,
  createServerlessHandler,
  getServerlessApp,
  REPORT_WORKER_TARGET_PATH,
} from '../src/serverless.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import { registrationBody } from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'

const FRONTEND_ORIGIN = 'https://frontend-esf6.vercel.app'
const WEBHOOK_SECRET = 'serverless-raw-body-test-secret'

function createTestApp(overrides: Partial<AppOptions> = {}) {
  return createApp({
    authRepository: new FakeAuthRepository(),
    reportStorage: new MemoryStorageAdapter(),
    paymentProvider: new MockPaymentProvider({
      webhookSecret: WEBHOOK_SECRET,
      maxSkewSeconds: 300,
    }),
    allowedOrigins: [FRONTEND_ORIGIN],
    calendarScheduler: {
      async run() {
        return { executed: false, reason: 'DISABLED' }
      },
    },
    cronSecret: '',
    ...overrides,
  })
}

describe('Vercel serverless entry point', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('serves /api/health through the handler without listen or a database', async () => {
    const handler = createServerlessHandler(createTestApp)

    const response = await request(handler).get('/api/health')

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'gradely-api',
      database: 'not_checked',
    })
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it('serves /api/ready through the handler with the injected database probe', async () => {
    const check = vi.fn(async () => {})
    const handler = createServerlessHandler(() =>
      createTestApp({ databaseReadinessCheck: check }),
    )

    const response = await request(handler).get('/api/ready')

    expect(check).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'gradely-api',
      database: 'connected',
    })
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it('serves a sanitized 503 from /api/ready through the handler', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const handler = createServerlessHandler(() =>
      createTestApp({
        databaseReadinessCheck: async () => {
          throw new Error(
            'connect ECONNREFUSED postgresql://gradely:super-secret@db.internal.example:5432/gradely',
          )
        },
      }),
    )

    const response = await request(handler).get('/api/ready')

    expect(response.status).toBe(503)
    expect(response.body).toMatchObject({
      status: 'error',
      service: 'gradely-api',
      database: 'unavailable',
    })
    expect(response.headers['cache-control']).toBe('no-store')

    const publicBody = JSON.stringify(response.body)
    expect(publicBody).not.toContain('super-secret')
    expect(publicBody).not.toContain('db.internal.example')
  })

  it('reuses one Express instance per warm function instance', () => {
    const first = getServerlessApp()
    const second = getServerlessApp()

    expect(first).toBe(second)
  })

  it('keeps the production CORS allow-list and credentials in the handler', async () => {
    const handler = createServerlessHandler(createTestApp)

    const response = await request(handler)
      .options('/api/auth/login')
      .set('Origin', FRONTEND_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBe(FRONTEND_ORIGIN)
    expect(response.headers['access-control-allow-credentials']).toBe('true')
    expect(response.headers['access-control-allow-origin']).not.toBe('*')
  })

  it('issues the session cookie through the handler', async () => {
    const handler = createServerlessHandler(createTestApp)

    const registration = await request(handler)
      .post('/api/auth/register-school')
      .set('Origin', FRONTEND_ORIGIN)
      .send(registrationBody())

    expect(registration.status).toBe(201)

    const cookies = registration.headers['set-cookie'] as unknown as string[]
    const session = cookies.find((value) =>
      value.startsWith('gradely_session='),
    )

    expect(session).toContain('HttpOnly')
    expect(session).toContain('SameSite=Lax')
  })

  it('preserves the raw webhook body before JSON parsing', async () => {
    const handler = createServerlessHandler(createTestApp)
    // Deliberately malformed JSON. The signature must be computed over these
    // exact bytes, and the provider must be the component that reports the
    // parse error ("not valid JSON"). If express.json() ran first, the body
    // parser would instead answer "Invalid JSON payload".
    const rawBody = '{"id": "evt-serverless", "type": '
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = signMockWebhook({
      webhookSecret: WEBHOOK_SECRET,
      timestamp,
      rawBody,
    })

    const response = await request(handler)
      .post('/api/webhooks/payments/mock')
      .set('Content-Type', 'application/json')
      .set('x-gradely-timestamp', timestamp)
      .set('x-gradely-signature', signature)
      .send(rawBody)

    expect(response.status).toBe(400)
    expect(response.body.error.message).toBe('Webhook payload is not valid JSON')
  })

  it('keeps unknown routes on the structured 404 handler', async () => {
    const handler = createServerlessHandler(createTestApp)

    const response = await request(handler).get('/api/does-not-exist')

    expect(response.status).toBe(404)
    expect(response.body.error.message).toBe('Route not found')
  })
})

describe('dedicated report worker serverless entry', () => {
  it('normalises a direct /api/report-worker invocation to the protected route', async () => {
    const app = express()
    app.get(REPORT_WORKER_TARGET_PATH, (req, res) => {
      res.json({ url: req.url })
    })
    const handler = createReportWorkerHandler(() => app)

    const response = await request(handler).get(
      '/api/report-worker?maxBatches=2',
    )

    expect(response.status).toBe(200)
    expect(response.body.url).toBe('/api/internal/reports?maxBatches=2')
  })

  it('serves the worker route directly instead of falling through to 404', async () => {
    const handler = createReportWorkerHandler(createTestApp)

    const direct = await request(handler).get('/api/report-worker')
    const internal = await request(handler).get('/api/internal/reports')

    expect(direct.status).toBe(503)
    expect(direct.body.error.message).toContain('CRON_SECRET')
    expect(internal.status).toBe(503)
    expect(internal.body.error.message).toContain('CRON_SECRET')
  })

  it('keeps the direct worker entry fail-closed when the secret does not match', async () => {
    const handler = createReportWorkerHandler(() =>
      createTestApp({ cronSecret: 'expected-secret' }),
    )

    const response = await request(handler)
      .post('/api/report-worker')
      .set('Authorization', 'Bearer wrong-secret')
      .send({})

    expect(response.status).toBe(401)
  })
})

describe('session cookie attributes by environment', () => {
  const expiresAt = new Date('2026-11-17T12:00:00.000Z')

  it('uses HttpOnly, Secure and SameSite=Lax in production for same-origin auth', () => {
    expect(sessionCookieOptions(expiresAt, 'production')).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    })
    expect(subjectSessionCookieOptions(expiresAt, 'production')).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    })
    expect(clearSessionCookieOptions('production')).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    })
  })

  it('keeps local development usable over http://localhost', () => {
    const options = sessionCookieOptions(expiresAt, 'development')

    expect(options.httpOnly).toBe(true)
    expect(options.secure).toBe(false)
    expect(options.sameSite).toBe('lax')
  })
})
