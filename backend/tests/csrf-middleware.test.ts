import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { errorHandler } from '../src/middleware/error-handler.js'
import {
  PRINTER_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SUBJECT_SESSION_COOKIE_NAME,
} from '../src/lib/cookies.js'
import { requireTrustedOrigin } from '../src/middleware/csrf.js'
import { TEST_ORIGIN } from './helpers/auth-fixtures.js'

/**
 * Direct coverage for the Origin guard.
 *
 * A restricted subject-teacher session is cookie-authenticated exactly like an
 * account session, so its state-changing requests must pass the same Origin
 * allow-list check. This was previously skipped because the guard only looked
 * for the account and printer cookies.
 */
function buildApp() {
  const app = express()
  app.use(express.json())
  app.use('/writes', requireTrustedOrigin([TEST_ORIGIN]))
  app.post('/writes', (_req, res) => {
    res.status(200).json({ data: { ok: true } })
  })
  app.get('/writes', (_req, res) => {
    res.status(200).json({ data: { ok: true } })
  })
  app.use(errorHandler)
  return app
}

const app = buildApp()

function cookie(name: string) {
  return `${name}=test-token`
}

describe('requireTrustedOrigin', () => {
  it('rejects a subject-cookie write with no Origin', async () => {
    const response = await request(app)
      .post('/writes')
      .set('Cookie', cookie(SUBJECT_SESSION_COOKIE_NAME))

    expect(response.status).toBe(403)
    expect(response.body.error.code).toBe('csrf_origin_missing')
  })

  it('rejects a subject-cookie write from a foreign Origin', async () => {
    const response = await request(app)
      .post('/writes')
      .set('Cookie', cookie(SUBJECT_SESSION_COOKIE_NAME))
      .set('Origin', 'http://evil.example')

    expect(response.status).toBe(403)
    expect(response.body.error.code).toBe('csrf_origin_not_allowed')
  })

  it('allows a subject-cookie write from the trusted Origin', async () => {
    const response = await request(app)
      .post('/writes')
      .set('Cookie', cookie(SUBJECT_SESSION_COOKIE_NAME))
      .set('Origin', TEST_ORIGIN)

    expect(response.status).toBe(200)
  })

  it('keeps read-only requests working without an Origin', async () => {
    const response = await request(app)
      .get('/writes')
      .set('Cookie', cookie(SUBJECT_SESSION_COOKIE_NAME))

    expect(response.status).toBe(200)
  })

  it('still requires an Origin for account and printer cookies', async () => {
    for (const name of [SESSION_COOKIE_NAME, PRINTER_SESSION_COOKIE_NAME]) {
      const response = await request(app).post('/writes').set('Cookie', cookie(name))

      expect(response.status).toBe(403)
      expect(response.body.error.code).toBe('csrf_origin_missing')
    }
  })

  it('leaves unauthenticated login/registration writes unaffected', async () => {
    const response = await request(app).post('/writes')

    expect(response.status).toBe(200)
  })

  it('keeps the Bearer-token exemption', async () => {
    const response = await request(app)
      .post('/writes')
      .set('Cookie', cookie(SUBJECT_SESSION_COOKIE_NAME))
      .set('Authorization', 'Bearer opaque-token')

    expect(response.status).toBe(200)
  })
})
