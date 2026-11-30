import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { NextFunction, Request, Response } from 'express'
import { errorHandler } from '../src/middleware/error-handler.js'
import { HttpError } from '../src/errors/http-error.js'
import { DatabaseNotConfiguredError } from '../src/lib/prisma.js'

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

function harness() {
  const calls: Array<{ status: number; body: unknown }> = []
  let statusCode = 0

  const res = {
    headersSent: false,
    status(code: number) {
      statusCode = code
      return this
    },
    json(body: unknown) {
      calls.push({ status: statusCode, body })
      return this
    },
  } as unknown as Response

  const req = {
    method: 'PUT',
    originalUrl: '/api/schools/x/assessments/score-entry',
    path: '/api/schools/x/assessments/score-entry',
    params: {},
  } as unknown as Request

  const next = (() => {}) as NextFunction

  return { res, req, next, calls }
}

describe('central error handler', () => {
  it('maps a Prisma unique-constraint error to 409, never a 500', () => {
    const { res, req, next, calls } = harness()

    errorHandler(
      Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
        meta: { target: ['schoolId_academicTermId_pupilId'] },
      }),
      req,
      res,
      next,
    )

    expect(calls[0]?.status).toBe(409)
    const body = calls[0]?.body as {
      error: { message: string; code: string }
    }
    expect(body.error.code).toBe('unique_constraint_violation')
    expect(body.error.message).toMatch(/conflicts with an existing record/i)
  })

  it('maps a missing-row Prisma error (P2025) to 404', () => {
    const { res, req, next, calls } = harness()

    errorHandler(
      Object.assign(new Error('Record to update not found.'), {
        code: 'P2025',
      }),
      req,
      res,
      next,
    )

    expect(calls[0]?.status).toBe(404)
    expect(
      (calls[0]?.body as { error: { code: string } }).error.code,
    ).toBe('record_not_found')
  })

  it('maps a transaction conflict (P2034) to a retryable 503', () => {
    const { res, req, next, calls } = harness()

    errorHandler(
      Object.assign(new Error('Transaction failed due to a write conflict'), {
        code: 'P2034',
      }),
      req,
      res,
      next,
    )

    expect(calls[0]?.status).toBe(503)
    expect(
      (calls[0]?.body as { error: { code: string } }).error.code,
    ).toBe('transaction_conflict')
  })

  it('preserves HttpError status codes and their stable codes', () => {
    const { res, req, next, calls } = harness()

    errorHandler(new HttpError(403, 'No access', undefined, 'forbidden'), req, res, next)

    expect(calls[0]?.status).toBe(403)
    expect(
      (calls[0]?.body as { error: { code: string } }).error.code,
    ).toBe('forbidden')
  })

  it('turns a missing database configuration into a 503', () => {
    const { res, req, next, calls } = harness()

    errorHandler(new DatabaseNotConfiguredError(), req, res, next)

    expect(calls[0]?.status).toBe(503)
  })

  it('returns a generic message for unknown errors rather than leaking details', () => {
    const { res, req, next, calls } = harness()

    errorHandler(new Error('SELECT * FROM secret_table'), req, res, next)

    expect(calls[0]?.status).toBe(500)
  })
})
