import { randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { env } from '../config/env.js'
import { HttpError } from '../errors/http-error.js'
import { DatabaseNotConfiguredError } from '../lib/prisma.js'

/**
 * Redacts credential and private-object identifiers from a log message.
 *
 * AWS SDK error messages can echo the bucket name, the object key and request
 * identifiers. The access key and secret are also scrubbed defensively in case
 * a third-party error interpolates them.
 */
const AWS_ACCESS_KEY_PATTERN = /\b(?:AKIA|ASIA|A3T[A-Z0-9])[A-Z0-9]{12,20}\b/g
const PRIVATE_STORAGE_KEY_PATTERN =
  /\b(?:schools|billing)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+/g

function redactSensitive(value: string): string {
  let output = value

  for (const secret of [env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY]) {
    if (secret && secret.length >= 8) {
      output = output.split(secret).join('[redacted]')
    }
  }

  return output
    .replace(AWS_ACCESS_KEY_PATTERN, '[redacted-access-key]')
    .replace(PRIVATE_STORAGE_KEY_PATTERN, '[redacted-storage-key]')
    .slice(0, 500)
}

function isAwsSdkError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      '$metadata' in error &&
      typeof (error as { $metadata?: unknown }).$metadata === 'object',
  )
}

export interface SafeErrorLogEntry {
  name: string
  message?: string
  httpStatusCode?: number
}

/**
 * Builds a log-safe descriptor for a 5xx error.
 *
 * AWS SDK errors are reduced to their name and HTTP status, never their raw
 * message (which may include the bucket, object key or request details). Other
 * errors keep a redacted, length-limited message.
 */
export function safeErrorLogEntry(error: unknown): SafeErrorLogEntry {
  if (isAwsSdkError(error)) {
    const candidate = error as {
      name?: unknown
      $metadata?: { httpStatusCode?: unknown }
    }
    const name =
      typeof candidate.name === 'string' && candidate.name.length > 0
        ? candidate.name
        : 'AwsSdkError'
    const status = candidate.$metadata?.httpStatusCode

    return typeof status === 'number'
      ? { name, httpStatusCode: status }
      : { name }
  }

  if (error instanceof Error) {
    return { name: error.name, message: redactSensitive(error.message) }
  }

  return { name: 'UnknownError' }
}

function isInvalidJsonError(
  error: unknown,
): error is SyntaxError & { status: number } {
  return (
    error instanceof SyntaxError &&
    'status' in error &&
    (error as { status?: unknown }).status === 400
  )
}

function isInvalidUuidError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }

  const code = (error as { code?: unknown }).code
  const message = error instanceof Error ? error.message : ''

  return (
    code === 'P2007' &&
    /invalid input syntax for type uuid/i.test(message)
  )
}

interface DatabaseErrorLike {
  code?: string
  meta?: { target?: unknown; field_name?: unknown }
}

/**
 * Maps well-known Prisma/PostgreSQL errors to the appropriate HTTP status so a
 * database constraint, missing row or transaction conflict never surfaces as a
 * misleading 500. Unknown database errors fall through and remain a 500, but
 * are now logged with full request context.
 */
function mapDatabaseError(error: unknown): HttpError | null {
  if (!error || typeof error !== 'object') {
    return null
  }

  const code = (error as DatabaseErrorLike).code
  const meta = (error as DatabaseErrorLike).meta

  if (typeof code !== 'string') {
    return null
  }

  switch (code) {
    case 'P2002': {
      const target = Array.isArray(meta?.target) ? meta.target.join(', ') : null
      return new HttpError(
        409,
        'This change conflicts with an existing record.',
        undefined,
        'unique_constraint_violation',
        target ? { constraint: target } : undefined,
      )
    }
    case 'P2003':
      return new HttpError(
        409,
        'This change references a record that no longer exists.',
        undefined,
        'foreign_key_violation',
      )
    case 'P2025':
      return new HttpError(
        404,
        'The record you tried to change no longer exists.',
        undefined,
        'record_not_found',
      )
    case 'P2000':
    case 'P2001':
    case 'P2004':
    case 'P2011':
    case 'P2019':
      return new HttpError(
        400,
        'The submitted data is not valid for this operation.',
        undefined,
        'invalid_database_value',
      )
    // Transaction conflicts and deadlocks are transient: a retry is safe.
    case 'P2028':
    case 'P2034':
      return new HttpError(
        503,
        'The server was busy and could not complete the write. Try again.',
        undefined,
        'transaction_conflict',
      )
    default:
      return null
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      message: 'Route not found',
      path: req.originalUrl,
    },
  })
}

export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(error)
    return
  }

  if (isInvalidJsonError(error)) {
    res.status(400).json({
      error: {
        message: 'Invalid JSON payload',
        code: 'invalid_json',
      },
    })
    return
  }

  if (isInvalidUuidError(error)) {
    res.status(400).json({
      error: {
        message: 'Invalid identifier',
        code: 'invalid_identifier',
      },
    })
    return
  }

  if (error instanceof DatabaseNotConfiguredError) {
    res.status(503).json({
      error: {
        message:
          'Database is not configured. Set DATABASE_URL before using this feature.',
      },
    })
    return
  }

  // A mapped database error keeps the same stable response shape as HttpError.
  const mapped = error instanceof HttpError ? null : mapDatabaseError(error)
  const httpError: HttpError | null =
    mapped ?? (error instanceof HttpError ? error : null)
  const isHttpError = httpError !== null
  const statusCode = isHttpError ? httpError.statusCode : 500

  if (statusCode >= 500) {
    const requestId = randomUUID()
    const context = {
      requestId,
      method: req.method,
      path: req.originalUrl ?? req.path,
      userId: req.auth?.user.id ?? null,
      schoolId: req.schoolAccess?.schoolId ?? req.params.schoolId ?? null,
      ...safeErrorLogEntry(error),
      // The stack is server-only and never returned to the client. It is the
      // single most useful diagnostic for a production 500 and is deliberately
      // omitted from the client response below.
      stack: error instanceof Error ? redactSensitive(error.stack ?? '') : null,
    }

    console.error('[gradely-api] unhandled error:', JSON.stringify(context))
  }

  let message = 'Internal server error'

  if (statusCode >= 500 && env.NODE_ENV === 'production') {
    message = 'Internal server error'
  } else if (httpError) {
    message = httpError.message
  } else if (error instanceof Error) {
    message = redactSensitive(error.message)
  }

  res.status(statusCode).json({
    error: {
      message,
      ...(httpError && httpError.code !== undefined
        ? { code: httpError.code }
        : {}),
      ...(httpError && httpError.details !== undefined
        ? { details: httpError.details }
        : {}),
      ...(httpError && httpError.meta !== undefined
        ? { meta: httpError.meta }
        : {}),
    },
  })
}
