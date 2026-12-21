import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { hashToken } from '../auth/tokens.js'
import { env } from '../config/env.js'
import { HttpError } from '../errors/http-error.js'
import {
  parseCookies,
  PRINTER_SESSION_COOKIE_NAME,
} from '../lib/cookies.js'
import { withTiming } from '../lib/timing.js'
import type {
  PrinterAccessRepository,
  PrinterSessionContext,
} from '../printer/repository.js'

export type PrinterAuthContext = PrinterSessionContext

export function extractPrinterSessionToken(req: Request): string | null {
  const token = parseCookies(req.headers.cookie)[PRINTER_SESSION_COOKIE_NAME]

  return token || null
}

function printerSessionError(): HttpError {
  return new HttpError(
    401,
    'Your printer session is invalid or has expired. Enter the access code again.',
    undefined,
    'printer_session_expired',
  )
}

/**
 * Resolves the restricted printer-session cookie.
 *
 * The grant is re-read on every request, so revoking it (or rotating its code)
 * immediately invalidates existing sessions. A printer session can never
 * authenticate a normal account or a school membership.
 */
export async function resolvePrinterAuth(
  repository: PrinterAccessRepository,
  req: Request,
): Promise<PrinterAuthContext> {
  const token = extractPrinterSessionToken(req)

  if (!token) {
    throw new HttpError(401, 'Authentication required', undefined, 'auth_missing')
  }

  const session = await withTiming('auth.printer_session_lookup', () =>
    repository.findSessionByTokenHash(hashToken(token)),
  )

  if (!session) {
    throw printerSessionError()
  }

  const now = new Date()

  if (
    session.sessionRevokedAt !== null ||
    session.grantRevokedAt !== null ||
    session.sessionExpiresAt <= now ||
    session.grantExpiresAt <= now
  ) {
    throw printerSessionError()
  }

  const idleTimeoutMs = env.PRINTER_IDLE_TIMEOUT_SECONDS * 1000

  if (now.getTime() - session.lastUsedAt.getTime() >= idleTimeoutMs) {
    throw printerSessionError()
  }

  // Activity tracking is awaited so the update cannot outlive a serverless
  // invocation, but a persistence failure must never fail a valid printer
  // request.
  try {
    await withTiming('auth.printer_touch_session', () =>
      repository.touchSession(session.sessionId),
    )
  } catch {
    // Best-effort activity tracking; printer authentication already succeeded.
  }

  return session
}

export function createAuthenticatePrinter(
  repository: PrinterAccessRepository,
): RequestHandler {
  return async function authenticatePrinter(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      req.printerAuth = await resolvePrinterAuth(repository, req)
      next()
    } catch (error) {
      next(error)
    }
  }
}
