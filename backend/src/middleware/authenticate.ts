import type { NextFunction, Request, Response } from 'express'
import type {
  AuthRepository,
  MembershipRecord,
  UserRecord,
} from '../auth/repository.js'
import { usableMemberships } from '../auth/membership-access.js'
import { hashToken } from '../auth/tokens.js'
import { env } from '../config/env.js'
import { HttpError } from '../errors/http-error.js'
import { parseCookies, SESSION_COOKIE_NAME } from '../lib/cookies.js'
import { withTiming } from '../lib/timing.js'

export interface AuthContext {
  user: UserRecord
  memberships: MembershipRecord[]
  sessionId: string
  /** True when the request authenticated with the HttpOnly session cookie. */
  viaCookie: boolean
}

export function extractSessionToken(
  req: Request,
): { token: string; viaCookie: boolean } | null {
  const header = req.headers.authorization

  if (header?.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim()

    if (token) {
      return { token, viaCookie: false }
    }
  }

  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME]

  if (token) {
    return { token, viaCookie: true }
  }

  return null
}

function sessionIdleError(): HttpError {
  return new HttpError(
    401,
    'Your session expired after a period of inactivity',
    undefined,
    'session_idle_timeout',
  )
}

/**
 * Resolves the session cookie (or Bearer token) into an account context.
 *
 * Sessions are opaque, server-side, and stored as hashes. Expired, revoked,
 * unknown, inactive-user and idle sessions all produce a generic 401 so clients
 * cannot probe account state. The idle check is enforced here, on the server,
 * so a suppressed or throttled browser timer cannot keep a session alive.
 */
export async function resolveAccountAuth(
  repository: AuthRepository,
  req: Request,
): Promise<AuthContext> {
  const extracted = extractSessionToken(req)

  if (!extracted) {
    throw new HttpError(401, 'Authentication required', undefined, 'auth_missing')
  }

  const session = await withTiming('auth.session_lookup', () =>
    repository.findSessionByTokenHash(hashToken(extracted.token)),
  )
  const now = new Date()
  const idleTimeoutMs = env.AUTH_IDLE_TIMEOUT_SECONDS * 1000

  if (
    !session ||
    session.revokedAt !== null ||
    session.expiresAt <= now ||
    !session.user.isActive ||
    session.user.deletedAt
  ) {
    throw new HttpError(
      401,
      'Session is invalid or has expired',
      undefined,
      'session_expired',
    )
  }

  if (
    !session.lastUsedAt ||
    now.getTime() - session.lastUsedAt.getTime() >= idleTimeoutMs
  ) {
    throw sessionIdleError()
  }

  const context = await withTiming('auth.memberships_lookup', () =>
    repository.findUserWithMemberships(session.user.id),
  )

  if (!context || !context.user.isActive || context.user.deletedAt) {
    throw new HttpError(
      401,
      'Session is invalid or has expired',
      undefined,
      'session_expired',
    )
  }

  // Activity tracking is awaited so the update cannot outlive a serverless
  // invocation, but a persistence failure must never block or fail a valid
  // request or turn a live session into a 401.
  try {
    await withTiming('auth.touch_session', () => repository.touchSession(session.id))
  } catch {
    // Best-effort activity tracking; authentication itself already succeeded.
  }

  // A user who still has to replace a temporary password may only reach the
  // endpoints needed to do so. This closes the direct-API bypass: every
  // school, report, assessment and billing route authenticates through this
  // middleware, so none of them can be used before the password changes.
  if (context.user.mustChangePassword === true) {
    const path = (req.originalUrl ?? req.path).split('?')[0] ?? ''
    const allowed =
      path === '/api/auth/me' ||
      path === '/api/auth/logout' ||
      path === '/api/auth/heartbeat' ||
      path === '/api/auth/change-password' ||
      path.startsWith('/api/auth/email-verification/')

    if (!allowed) {
      throw new HttpError(
        403,
        'Set a new password before continuing. Your account still uses its temporary password.',
        undefined,
        'password_change_required',
      )
    }
  }

  return {
    user: context.user,
    // Only memberships that currently grant access are exposed. A user who
    // belongs to several schools keeps the ones whose school is active; a
    // suspended school simply disappears from the list instead of leaking
    // suspension state or disabling the whole account.
    memberships: usableMemberships(context.memberships),
    sessionId: session.id,
    viaCookie: extracted.viaCookie,
  }
}

export function createAuthenticate(repository: AuthRepository) {
  return async function authenticate(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      req.auth = await resolveAccountAuth(repository, req)
      next()
    } catch (error) {
      next(error)
    }
  }
}
