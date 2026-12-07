import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { HttpError } from '../errors/http-error.js'
import {
  parseCookies,
  PRINTER_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SUBJECT_SESSION_COOKIE_NAME,
} from '../lib/cookies.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * CSRF defence for cookie-authenticated state changes.
 *
 * Browsers attach cookies to cross-site form posts, so a mutating request that
 * authenticates via a cookie (account, restricted subject-teacher, or printer
 * session) must come from an allowed Origin. Bearer-token clients are exempt
 * because browsers do not attach those automatically, and requests without any
 * session cookie (login/register) are unaffected.
 */
export function requireTrustedOrigin(allowedOrigins: string[]): RequestHandler {
  return function trustedOrigin(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): void {
    if (SAFE_METHODS.has(req.method)) {
      next()
      return
    }

    const cookies = parseCookies(req.headers.cookie)
    const hasSessionCookie = Boolean(
      cookies[SESSION_COOKIE_NAME] ??
        cookies[SUBJECT_SESSION_COOKIE_NAME] ??
        cookies[PRINTER_SESSION_COOKIE_NAME],
    )
    const usesBearerToken = Boolean(req.headers.authorization?.startsWith('Bearer '))

    if (!hasSessionCookie || usesBearerToken) {
      next()
      return
    }

    const origin = req.headers.origin

    if (!origin) {
      next(
        new HttpError(
          403,
          'Origin header is required for cookie-authenticated requests',
          undefined,
          'csrf_origin_missing',
        ),
      )
      return
    }

    if (!allowedOrigins.includes(origin)) {
      next(
        new HttpError(
          403,
          `Origin is not allowed: ${origin}`,
          undefined,
          'csrf_origin_not_allowed',
        ),
      )
      return
    }

    next()
  }
}
