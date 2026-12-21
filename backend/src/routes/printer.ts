import { Router, type Request, type RequestHandler } from 'express'
import type { z } from 'zod'
import { parseBody } from '../auth/validation.js'
import {
  clearSessionCookieOptions,
  printerSessionCookieOptions,
  PRINTER_SESSION_COOKIE_NAME,
} from '../auth/session.js'
import { HttpError } from '../errors/http-error.js'
import { noStore } from '../middleware/cache.js'
import { requireTrustedOrigin } from '../middleware/csrf.js'
import { createAuthenticatePrinter } from '../middleware/printer-authenticate.js'
import { createRateLimiter } from '../middleware/rate-limit.js'
import type { StorageAdapter } from '../storage/storage.js'
import {
  setArchiveDownloadHeaders,
  streamArchiveDownload,
} from '../printer/archive-http.js'
import type { PrinterArchiveJobType } from '../printer/archive-repository.js'
import type { PrinterArchiveService } from '../printer/archive-service.js'
import type { PrinterAccessRepository } from '../printer/repository.js'
import {
  publicPrinterSession,
  type PrinterAccessService,
} from '../printer/service.js'
import {
  printerAccessCodeSchema,
  printerArchiveJobCreateSchema,
  printerCollectionQuerySchema,
} from '../printer/validation.js'
import {
  sendPdf,
  sendZip,
  setReportBundleHeaders,
} from '../reports/http.js'
import { withTiming } from '../lib/timing.js'

export interface PrinterRouterOptions {
  /** Injectable code-entry limiter so tests never depend on wall-clock time. */
  accessRateLimit?: { windowMs: number; max: number }
  /** Durable archive job orchestration; required for job endpoints. */
  archiveService?: PrinterArchiveService
  archiveStorage?: StorageAdapter
}

function parseQuery<T>(schema: z.ZodType<T>, query: unknown): T {
  const result = schema.safeParse(query)

  if (!result.success) {
    throw new HttpError(
      400,
      'Validation failed',
      result.error.issues.map((issue) => ({
        field: issue.path.map(String).join('.') || 'query',
        message: issue.message,
      })),
    )
  }

  return result.data
}

/**
 * Public External Printer portal.
 *
 * The only public entry point is `/printer-access` in the web client, which
 * calls these routes. A printer session is a distinct HttpOnly cookie that can
 * never authenticate an account or a school membership.
 */
export function createPrinterRouter(
  service: PrinterAccessService,
  repository: PrinterAccessRepository,
  trustedOrigins: string[],
  options: PrinterRouterOptions = {},
): Router {
  const router = Router()
  router.use(noStore)
  const trustedOrigin = requireTrustedOrigin(trustedOrigins)
  const authenticate = createAuthenticatePrinter(repository)
  const archiveService = options.archiveService
  const archiveStorage = options.archiveStorage
  const accessLimiter = createRateLimiter({
    windowMs: options.accessRateLimit?.windowMs ?? 10 * 60 * 1000,
    max: options.accessRateLimit?.max ?? 10,
    scope: 'printer access code',
  })

  router.post(
    '/access',
    trustedOrigin,
    accessLimiter.middleware,
    async (req: Request, res, next) => {
      try {
        const input = parseBody(printerAccessCodeSchema, req.body)
        const verified = await service.verifyAccessCode(input.code, {
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        })

        res.cookie(
          PRINTER_SESSION_COOKIE_NAME,
          verified.token,
          printerSessionCookieOptions(verified.session.sessionExpiresAt),
        )

        res.status(200).json({
          data: { session: publicPrinterSession(verified.session) },
        })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get('/session', authenticate, (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      res.status(200).json({
        data: { session: publicPrinterSession(req.printerAuth) },
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/classes', authenticate, async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      const classes = await service.listClasses(req.printerAuth)
      res.status(200).json({
        data: {
          classes: classes.map((item) => ({
            id: item.id,
            name: item.name,
          })),
        },
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/reports/plan', authenticate, async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      const query = parseQuery(printerCollectionQuerySchema, req.query)
      const plan = await service.plan(req.printerAuth, query.classId)
      res.status(200).json({ data: { plan } })
    } catch (error) {
      next(error)
    }
  })

  router.get('/reports/print', authenticate, async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      const query = parseQuery(printerCollectionQuerySchema, req.query)
      const collection = await service.printReports(
        req.printerAuth,
        query.classId,
      )

      setReportBundleHeaders(res, {
        included: collection.included,
        excluded: collection.excluded,
        fileName: collection.fileName,
      })
      sendPdf(res, collection.data, collection.fileName)
    } catch (error) {
      next(error)
    }
  })

  router.get('/reports/archive', authenticate, async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      const query = parseQuery(printerCollectionQuerySchema, req.query)
      const archive = await service.downloadReports(
        req.printerAuth,
        query.classId,
      )

      setReportBundleHeaders(res, {
        included: archive.included.length,
        excluded: archive.excluded,
        fileName: archive.fileName,
      })
      sendZip(res, archive.data, archive.fileName)
    } catch (error) {
      next(error)
    }
  })

  // Durable archive jobs: creation returns immediately with a pinned version
  // manifest; a protected bounded worker packages releases in the background.
  const handleCreateJob = (
    forcedJobType?: PrinterArchiveJobType,
  ): RequestHandler => {
    return async (req, res, next) => {
      try {
        if (!req.printerAuth) {
          throw new HttpError(401, 'Authentication required')
        }

        if (!archiveService) {
          throw new HttpError(
            503,
            'Durable report archives are not configured.',
          )
        }

        const input = parseBody(
          printerArchiveJobCreateSchema,
          req.body ?? {},
        )
        if (
          forcedJobType &&
          input.jobType &&
          input.jobType !== forcedJobType
        ) {
          throw new HttpError(
            400,
            'This endpoint only creates print-ready PDF jobs.',
          )
        }
        const jobType = forcedJobType ?? input.jobType ?? 'BULK_ZIP_DOWNLOAD'
        const job = await withTiming('http.archive_create', () =>
          archiveService.create(req.printerAuth!, input.classId ?? undefined, {
            jobType,
          }),
        )

        res.status(202).json({ data: { job } })
      } catch (error) {
        next(error)
      }
    }
  }

  const handleJobStatus: RequestHandler = async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      if (!archiveService) {
        throw new HttpError(
          503,
          'Durable report archives are not configured.',
        )
      }

      const job = await withTiming('http.archive_status', () =>
        archiveService.status(
          req.printerAuth!,
          String(req.params.jobId ?? ''),
        ),
      )
      res.status(200).json({ data: { job } })
    } catch (error) {
      next(error)
    }
  }

  const handleJobRetry: RequestHandler = async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      if (!archiveService) {
        throw new HttpError(
          503,
          'Durable report archives are not configured.',
        )
      }

      const job = await withTiming('http.archive_retry', () =>
        archiveService.retry(
          req.printerAuth!,
          String(req.params.jobId ?? ''),
        ),
      )
      res.status(202).json({ data: { job } })
    } catch (error) {
      next(error)
    }
  }

  const handleJobDownload: RequestHandler = async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      if (!archiveService || !archiveStorage) {
        throw new HttpError(
          503,
          'Durable report archives are not configured.',
        )
      }

      const queryToken =
        typeof req.query.token === 'string' ? req.query.token : null
      const headerToken = req.get('x-archive-token') ?? null
      const download = await withTiming('http.archive_prepare_download', () =>
        archiveService.prepareDownload(
          req.printerAuth!,
          String(req.params.jobId ?? ''),
          queryToken ?? headerToken,
        ),
      )

      setArchiveDownloadHeaders(res, download)

      try {
        await streamArchiveDownload(res, archiveStorage, download)
        await withTiming('http.archive_finish_download', () =>
          archiveService.finishDownload(download.job.id),
        )
      } catch (error) {
        if (res.headersSent) {
          res.destroy()
          return
        }
        throw error
      }
    } catch (error) {
      next(error)
    }
  }

  router.post(
    '/reports/archive/jobs',
    trustedOrigin,
    authenticate,
    handleCreateJob(),
  )
  router.get('/reports/archive/jobs/:jobId', authenticate, handleJobStatus)
  router.post(
    '/reports/archive/jobs/:jobId/retry',
    trustedOrigin,
    authenticate,
    handleJobRetry,
  )
  router.get(
    '/reports/archive/jobs/:jobId/download',
    authenticate,
    handleJobDownload,
  )

  // Print-ready combined PDF jobs. These use the same durable architecture as
  // ZIP archives but always produce a single verified PDF for inline printing.
  router.post(
    '/reports/print/jobs',
    trustedOrigin,
    authenticate,
    handleCreateJob('BULK_PRINT'),
  )
  router.get('/reports/print/jobs/:jobId', authenticate, handleJobStatus)
  router.post(
    '/reports/print/jobs/:jobId/retry',
    trustedOrigin,
    authenticate,
    handleJobRetry,
  )
  router.get(
    '/reports/print/jobs/:jobId/download',
    authenticate,
    handleJobDownload,
  )

  router.get('/school-logo', authenticate, async (req, res, next) => {
    try {
      if (!req.printerAuth) {
        throw new HttpError(401, 'Authentication required')
      }

      const logo = await service.getSchoolLogo(req.printerAuth)

      if (!logo) {
        throw new HttpError(404, 'This school has not uploaded a logo')
      }

      res.setHeader('Content-Type', logo.mimeType)
      res.setHeader('Content-Length', String(logo.data.length))
      res.setHeader('Cache-Control', 'private, max-age=300')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      // The web app and API are different origins. Helmet's default
      // same-origin CORP header would block this authenticated <img>.
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      res.status(200).send(logo.data)
    } catch (error) {
      next(error)
    }
  })

  router.post(
    '/logout',
    trustedOrigin,
    authenticate,
    async (req, res, next) => {
      try {
        if (!req.printerAuth) {
          throw new HttpError(401, 'Authentication required')
        }

        await service.logout(req.printerAuth)
        res.clearCookie(
          PRINTER_SESSION_COOKIE_NAME,
          clearSessionCookieOptions(),
        )
        res.status(200).json({ data: { message: 'Signed out' } })
      } catch (error) {
        next(error)
      }
    },
  )

  return router
}
