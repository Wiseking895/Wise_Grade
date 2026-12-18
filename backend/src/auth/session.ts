import type { CookieOptions } from 'express'
import { env } from '../config/env.js'
import {
  PRINTER_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SUBJECT_SESSION_COOKIE_NAME,
} from '../lib/cookies.js'

export function sessionCookieOptions(
  expiresAt: Date,
  nodeEnv: string = env.NODE_ENV,
): CookieOptions {
  return cookieOptions(expiresAt, nodeEnv)
}

export function subjectSessionCookieOptions(
  expiresAt: Date,
  nodeEnv: string = env.NODE_ENV,
): CookieOptions {
  return cookieOptions(expiresAt, nodeEnv)
}

/**
 * The restricted printer session is deliberately separate from both the normal
 * account session and the subject-teacher session. It never inherits teacher or
 * administrator privileges.
 */
export function printerSessionCookieOptions(
  expiresAt: Date,
  nodeEnv: string = env.NODE_ENV,
): CookieOptions {
  return cookieOptions(expiresAt, nodeEnv)
}

function sameSiteFor(nodeEnv: string): CookieOptions['sameSite'] {
  // Production uses the same-origin /api rewrite, so the session cookie is
  // first-party and Lax is both sufficient and stricter than None. A legacy
  // cross-origin deployment can opt into `none` explicitly via
  // AUTH_COOKIE_SAMESITE. Local development uses http://localhost and therefore
  // also uses Lax (Secure is disabled outside production).
  if (nodeEnv === 'production' && env.AUTH_COOKIE_SAMESITE) {
    return env.AUTH_COOKIE_SAMESITE
  }

  return 'lax'
}

function cookieOptions(expiresAt: Date, nodeEnv: string): CookieOptions {
  const isProduction = nodeEnv === 'production'

  return {
    httpOnly: true,
    secure: isProduction,
    // Same-origin proxy deployments keep the session cookie first-party, so
    // production defaults to SameSite=Lax. A legacy cross-site deployment must
    // explicitly opt into SameSite=None (with Secure) via AUTH_COOKIE_SAMESITE.
    // A host-only cookie (no Domain) is always used so both modes stay pinned
    // to their own host.
    sameSite: sameSiteFor(nodeEnv),
    path: '/',
    expires: expiresAt,
    maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
  }
}

export function clearSessionCookieOptions(
  nodeEnv: string = env.NODE_ENV,
): CookieOptions {
  const isProduction = nodeEnv === 'production'

  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: sameSiteFor(nodeEnv),
    path: '/',
  }
}

export { SESSION_COOKIE_NAME, SUBJECT_SESSION_COOKIE_NAME, PRINTER_SESSION_COOKIE_NAME }
