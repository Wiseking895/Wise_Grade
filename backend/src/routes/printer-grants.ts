import { Router, type Request } from 'express'
import { z } from 'zod'
import type { AuthRepository, MembershipRecord } from '../auth/repository.js'
import { parseBody } from '../auth/validation.js'
import { HttpError } from '../errors/http-error.js'
import { createAuthenticate } from '../middleware/authenticate.js'
import { requireRole, requireSchoolAccess } from '../middleware/authorize.js'
import { noStore } from '../middleware/cache.js'
import { requireTrustedOrigin } from '../middleware/csrf.js'
import type {
  PrinterAccessActor,
  PrinterAccessService,
} from '../printer/service.js'
import { createPrinterGrantSchema } from '../printer/validation.js'

const listQuerySchema = z
  .object({
    academicTermId: z.string().uuid().optional(),
  })
  .strict()

function requireAccess(req: Request): MembershipRecord {
  if (!req.schoolAccess) {
    throw new HttpError(403, 'You do not have access to this school')
  }

  return req.schoolAccess
}

function actorFromRequest(req: Request): PrinterAccessActor {
  const access = requireAccess(req)

  if (!req.auth) {
    throw new HttpError(401, 'Authentication required')
  }

  return {
    schoolId: access.schoolId,
    userId: req.auth.user.id,
    membershipId: access.id,
  }
}

function grantIdParam(req: Request): string {
  const value = req.params.grantId

  // Reject malformed ids before they reach Prisma, which would otherwise raise
  // a UUID cast error and surface as a 500 instead of a clean 400.
  if (
    typeof value !== 'string' ||
    !z.string().uuid().safeParse(value).success
  ) {
    throw new HttpError(400, 'Invalid printer grant identifier')
  }

  return value
}

/**
 * School-administrator management of External Printer Access grants.
 *
 * Every route is authenticated, restricted to an active membership in the
 * school in the path, and then to the SCHOOL_ADMIN role. The repository repeats
 * the school scope on each write, so a forged grant id can never reach another
 * tenant.
 */
export function createPrinterGrantsRouter(
  authRepository: AuthRepository,
  service: PrinterAccessService,
  trustedOrigins: string[],
): Router {
  const router = Router()
  const authenticate = createAuthenticate(authRepository)
  const schoolAccess = requireSchoolAccess(authRepository)
  const trustedOrigin = requireTrustedOrigin(trustedOrigins)
  const admin = requireRole('SCHOOL_ADMIN')

  router.use(
    '/:schoolId/reports/printer-grants',
    noStore,
    authenticate,
    schoolAccess,
    trustedOrigin,
  )

  router.get(
    '/:schoolId/reports/printer-grants',
    admin,
    async (req, res, next) => {
    try {
      const query = listQuerySchema.safeParse(req.query)

      if (!query.success) {
        throw new HttpError(400, 'Validation failed')
      }

      const grants = await service.listGrants(
        actorFromRequest(req),
        query.data.academicTermId,
      )
      res.status(200).json({ data: { grants } })
    } catch (error) {
      next(error)
    }
  })

  router.post(
    '/:schoolId/reports/printer-grants',
    admin,
    async (req, res, next) => {
    try {
      const input = parseBody(createPrinterGrantSchema, req.body)
      const grant = await service.createGrant(actorFromRequest(req), {
        academicYearId: input.academicYearId,
        academicTermId: input.academicTermId,
        printerName: input.printerName ?? null,
        expiresAt: new Date(input.expiresAt),
      })
      res.status(201).json({ data: { grant } })
    } catch (error) {
      next(error)
    }
  })

  router.post(
    '/:schoolId/reports/printer-grants/:grantId/reissue',
    admin,
    async (req, res, next) => {
      try {
        const grant = await service.reissueGrant(
          actorFromRequest(req),
          grantIdParam(req),
        )
        res.status(200).json({ data: { grant } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.post(
    '/:schoolId/reports/printer-grants/:grantId/revoke',
    admin,
    async (req, res, next) => {
      try {
        const grant = await service.revokeGrant(
          actorFromRequest(req),
          grantIdParam(req),
        )
        res.status(200).json({ data: { grant } })
      } catch (error) {
        next(error)
      }
    },
  )

  return router
}
