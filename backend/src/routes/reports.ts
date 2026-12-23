import {
  Router,
  type Request,
  type RequestHandler,
  type Response,
} from 'express'
import type { z } from 'zod'
import { parseBody } from '../auth/validation.js'
import type {
  AuthRepository,
  MembershipRecord,
} from '../auth/repository.js'
import { HttpError } from '../errors/http-error.js'
import { createAuthenticate } from '../middleware/authenticate.js'
import { requireRole, requireSchoolAccess } from '../middleware/authorize.js'
import { requireTrustedOrigin } from '../middleware/csrf.js'
import {
  toPublicReportAsset,
  type ReportActor,
  type ReportAuditContext,
} from '../reports/repository.js'
import type { ReportReleaseActor } from '../reports/release-repository.js'
import {
  sendPdf,
  sendZip,
  setReportBundleHeaders,
} from '../reports/http.js'
import type { ReportService } from '../reports/service.js'
import type { ReportPreviewAssetKind } from '../reports/service.js'
import type { ReportTemplate } from '../reports/pdf.js'
import type { ReportWorkflowService } from '../reports/workflow-service.js'
import {
  triggerReportRecovery,
  type ReportRecoveryService,
} from '../reports/recovery-service.js'
import type { ReportRefreshService } from '../reports/refresh-service.js'
import {
  setArchiveDownloadHeaders,
  streamArchiveDownload,
} from '../printer/archive-http.js'
import type { PrinterArchiveService } from '../printer/archive-service.js'
import type { StorageAdapter } from '../storage/storage.js'
import { withTiming } from '../lib/timing.js'
import {
  classRankingsQuerySchema,
  reportAssetSchema,
  reportClassesQuerySchema,
  reportCollectionJobCreateSchema,
  reportCollectionQuerySchema,
  reportEligibilityQuerySchema,
  reportInputQuerySchema,
  reportInputSchema,
  reportRequestQuerySchema,
  reportRequestSchema,
  reportRefreshQuerySchema,
  reportSettingsSchema,
  reportTermQuerySchema,
} from '../reports/validation.js'

function requireAccess(req: Request): MembershipRecord {
  if (!req.schoolAccess) {
    throw new HttpError(403, 'You do not have access to this school')
  }

  return req.schoolAccess
}

function routeParam(req: Request, name: string): string {
  const value = req.params[name]

  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, 'Invalid route parameter')
  }

  return value
}

function actorFromRequest(req: Request): ReportActor {
  const access = requireAccess(req)

  if (!req.auth) {
    throw new HttpError(401, 'Authentication required')
  }

  return {
    schoolId: access.schoolId,
    userId: req.auth.user.id,
    membershipId: access.id,
    role: access.role,
  }
}

function auditFromRequest(req: Request): ReportAuditContext {
  const access = requireAccess(req)

  if (!req.auth) {
    throw new HttpError(401, 'Authentication required')
  }

  return {
    actorUserId: req.auth.user.id,
    actorMembershipId: access.id,
    ipAddress: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  }
}

function releaseActorFromRequest(req: Request): ReportReleaseActor {
  const access = requireAccess(req)

  return {
    schoolId: access.schoolId,
    userId: req.auth!.user.id,
    membershipId: access.id,
    role: access.role,
  }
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

function parseVersion(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined
  }

  const parsed = Number(value)

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new HttpError(400, 'Report version must be a positive integer')
  }

  return parsed
}

function parseTemplate(value: unknown): ReportTemplate | undefined {
  if (value === undefined) {
    return undefined
  }

  if (value === 'standard' || value === 'christmas') {
    return value
  }

  throw new HttpError(400, 'Report template must be "standard" or "christmas"')
}

function parsePreviewAssetKind(value: string): ReportPreviewAssetKind {
  if (value === 'logo' || value === 'photo' || value === 'signature') {
    return value
  }

  throw new HttpError(400, 'Preview asset must be logo, photo or signature')
}

function sendPreviewAsset(
  req: Request,
  res: Response,
  asset: { data: Buffer; contentType: string; etag: string },
): void {
  res.setHeader('Content-Type', asset.contentType)
  res.setHeader('Cache-Control', 'private, max-age=300')
  res.setHeader('ETag', `"${asset.etag}"`)
  res.setHeader('X-Content-Type-Options', 'nosniff')

  if (req.get('if-none-match') === `"${asset.etag}"`) {
    res.status(304).end()
    return
  }

  res.status(200)
  res.setHeader('Content-Length', String(asset.data.length))
  res.end(asset.data)
}

export interface ReportsArchiveOptions {
  /** Durable bulk job orchestration; required for collection job endpoints. */
  archiveService?: PrinterArchiveService
  archiveStorage?: StorageAdapter
}

/**
 * Phase 5 internal report routes.
 *
 * All routes are school-scoped. School administrators manage settings and run
 * generation; class teachers may edit authorized report inputs; every report
 * read is additionally checked against the caller's class assignment inside the
 * service. There is deliberately no public pupil or parent endpoint.
 */
export function createReportsRouter(
  authRepository: AuthRepository,
  service: ReportService,
  trustedOrigins: string[],
  workflow: ReportWorkflowService,
  recovery?: ReportRecoveryService,
  refresh?: ReportRefreshService,
  archive?: ReportsArchiveOptions,
): Router {
  const router = Router()
  const authenticate = createAuthenticate(authRepository)
  const schoolAccess = requireSchoolAccess(authRepository)
  const trustedOrigin = requireTrustedOrigin(trustedOrigins)
  const archiveService = archive?.archiveService
  const archiveStorage = archive?.archiveStorage
  const admin = requireRole('SCHOOL_ADMIN')
  const classTeacher = requireRole('CLASS_TEACHER')
  const recordsReader = requireRole('SCHOOL_ADMIN', 'CLASS_TEACHER')

  const platformOnly: RequestHandler = (_req, _res, next) => {
    next(
      new HttpError(
        403,
        'Report generation, batch management and release are performed by the Wise Grade platform, not the school workspace.',
      ),
    )
  }

  router.use(
    '/:schoolId/reports',
    authenticate,
    schoolAccess,
    trustedOrigin,
  )

  // -----------------------------------------------------------------------
  // Settings and private branding assets
  // -----------------------------------------------------------------------

  router.get(
    '/:schoolId/reports/settings',
    admin,
    async (req, res, next) => {
      try {
        const query = parseQuery(reportTermQuerySchema, req.query)
        const settings = await service.getSettings(
          actorFromRequest(req),
          query.academicTermId,
        )
        res.status(200).json({ data: { settings } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.put(
    '/:schoolId/reports/settings',
    admin,
    async (req, res, next) => {
      try {
        const input = parseBody(reportSettingsSchema, req.body)
        const actor = actorFromRequest(req)
        const settings = await service.updateSettings(
          actor,
          input,
          auditFromRequest(req),
        )
        await triggerReportRecovery(recovery, {
          schoolId: actor.schoolId,
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          reason: 'REPORT_SETTINGS_UPDATED',
        })
        res.status(200).json({ data: { settings } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/assets',
    admin,
    async (req, res, next) => {
      try {
        const assets = await service.listAssets(actorFromRequest(req))
        res.status(200).json({
          data: { assets: assets.map(toPublicReportAsset) },
        })
      } catch (error) {
        next(error)
      }
    },
  )

  router.post(
    '/:schoolId/reports/assets',
    admin,
    async (req, res, next) => {
      try {
        const input = parseBody(reportAssetSchema, req.body)
        const actor = actorFromRequest(req)
        const asset = await service.uploadAsset(
          actor,
          input,
          auditFromRequest(req),
        )
        await triggerReportRecovery(recovery, {
          schoolId: actor.schoolId,
          reason: 'REPORT_ASSET_UPDATED',
        })
        res.status(201).json({
          data: { asset: toPublicReportAsset(asset) },
        })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/assets/:assetId/file',
    admin,
    async (req, res, next) => {
      try {
        const file = await service.getAssetBytes(
          actorFromRequest(req),
          routeParam(req, 'assetId'),
        )
        res.setHeader('Content-Type', file.mimeType)
        res.setHeader(
          'Content-Disposition',
          `inline; filename="${file.fileName.replace(/["\\]/g, '')}"`,
        )
        res.setHeader('Cache-Control', 'private, no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
        res.status(200).send(file.data)
      } catch (error) {
        next(error)
      }
    },
  )

  // -----------------------------------------------------------------------
  // Classes, authorized inputs and eligibility
  // -----------------------------------------------------------------------

  router.get('/:schoolId/reports/classes', async (req, res, next) => {
    try {
      const query = parseQuery(reportClassesQuerySchema, req.query)
      const classes = await service.listClasses(
        actorFromRequest(req),
        query.academicYearId,
        query.academicTermId,
      )
      res.status(200).json({ data: { classes } })
    } catch (error) {
      next(error)
    }
  })

  router.get(
    '/:schoolId/reports/classes/:classId/collection',
    admin,
    async (req, res, next) => {
      try {
        const query = parseQuery(reportTermQuerySchema, req.query)
        const collection = await service.getClassCollection(
          actorFromRequest(req),
          {
            academicTermId: query.academicTermId,
            classId: routeParam(req, 'classId'),
          },
          auditFromRequest(req),
        )
        sendPdf(res, collection.data, collection.fileName)
      } catch (error) {
        next(error)
      }
    },
  )

  // -----------------------------------------------------------------------
  // Bulk Print All / Download All (term-wide or class-scoped)
  // -----------------------------------------------------------------------

  router.get(
    '/:schoolId/reports/collections/plan',
    admin,
    async (req, res, next) => {
      try {
        const query = parseQuery(reportCollectionQuerySchema, req.query)
        const plan = await service.planReportCollection(
          actorFromRequest(req),
          query,
        )
        res.status(200).json({ data: { plan } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/collections/print',
    admin,
    async (req, res, next) => {
      try {
        const query = parseQuery(reportCollectionQuerySchema, req.query)
        const collection = await service.getReportCollectionPdf(
          actorFromRequest(req),
          query,
          auditFromRequest(req),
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
    },
  )

  router.get(
    '/:schoolId/reports/collections/archive',
    admin,
    async (req, res, next) => {
      try {
        const query = parseQuery(reportCollectionQuerySchema, req.query)
        const archive = await service.getReportArchive(
          actorFromRequest(req),
          query,
          auditFromRequest(req),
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
    },
  )

  // Durable bulk Print All / Download All jobs for school administrators.
  // Creation pins the exact released versions and returns immediately; the
  // protected worker prepares the combined PDF or ZIP in bounded runs.
  router.post(
    '/:schoolId/reports/collections/jobs',
    admin,
    async (req, res, next) => {
      try {
        if (!archiveService) {
          throw new HttpError(
            503,
            'Durable report collections are not configured.',
          )
        }

        const input = parseBody(reportCollectionJobCreateSchema, req.body ?? {})
        const actor = actorFromRequest(req)
        const job = await withTiming('http.admin_job_create', () =>
          archiveService.create(
            { kind: 'SCHOOL_ADMIN', actor },
            input.classId ?? undefined,
            {
              jobType: input.jobType ?? 'BULK_ZIP_DOWNLOAD',
              academicTermId: input.academicTermId,
            },
          ),
        )
        res.status(202).json({ data: { job } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/collections/jobs/:jobId',
    admin,
    async (req, res, next) => {
      try {
        if (!archiveService) {
          throw new HttpError(
            503,
            'Durable report collections are not configured.',
          )
        }

        const job = await withTiming('http.admin_job_status', () =>
          archiveService.status(
            { kind: 'SCHOOL_ADMIN', actor: actorFromRequest(req) },
            routeParam(req, 'jobId'),
          ),
        )
        res.status(200).json({ data: { job } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.post(
    '/:schoolId/reports/collections/jobs/:jobId/retry',
    admin,
    async (req, res, next) => {
      try {
        if (!archiveService) {
          throw new HttpError(
            503,
            'Durable report collections are not configured.',
          )
        }

        const job = await withTiming('http.admin_job_retry', () =>
          archiveService.retry(
            { kind: 'SCHOOL_ADMIN', actor: actorFromRequest(req) },
            routeParam(req, 'jobId'),
          ),
        )
        res.status(202).json({ data: { job } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/collections/jobs/:jobId/download',
    admin,
    async (req, res, next) => {
      try {
        if (!archiveService || !archiveStorage) {
          throw new HttpError(
            503,
            'Durable report collections are not configured.',
          )
        }

        const queryToken =
          typeof req.query.token === 'string' ? req.query.token : null
        const headerToken = req.get('x-archive-token') ?? null
        const download = await withTiming('http.admin_job_prepare_download', () =>
          archiveService.prepareDownload(
            { kind: 'SCHOOL_ADMIN', actor: actorFromRequest(req) },
            routeParam(req, 'jobId'),
            queryToken ?? headerToken,
          ),
        )

        setArchiveDownloadHeaders(res, download)

        try {
          await streamArchiveDownload(res, archiveStorage, download)
          await withTiming('http.admin_job_finish_download', () =>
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
    },
  )

  router.get('/:schoolId/reports/inputs', recordsReader, async (req, res, next) => {
    try {
      const query = parseQuery(reportInputQuerySchema, req.query)
      const inputs = await service.listInputs(actorFromRequest(req), query)
      res.status(200).json({ data: { inputs } })
    } catch (error) {
      next(error)
    }
  })

  router.put('/:schoolId/reports/inputs', classTeacher, async (req, res, next) => {
    try {
      const input = parseBody(reportInputSchema, req.body)
      const actor = actorFromRequest(req)
      const record = await service.upsertInput(
        actor,
        input,
        auditFromRequest(req),
      )
      await triggerReportRecovery(recovery, {
        schoolId: actor.schoolId,
        academicYearId: input.academicYearId,
        academicTermId: input.academicTermId,
        classId: input.classId,
        pupilId: input.pupilId,
        reason: 'REPORT_INPUT_UPDATED',
      })
      res.status(200).json({ data: { input: record } })
    } catch (error) {
      next(error)
    }
  })

  router.get('/:schoolId/reports/eligibility', recordsReader, async (req, res, next) => {
    try {
      const query = parseQuery(reportEligibilityQuerySchema, req.query)
      const eligibility = await service.checkEligibility(
        actorFromRequest(req),
        query,
      )
      res.status(200).json({ data: { eligibility } })
    } catch (error) {
      next(error)
    }
  })

  // Shared official class rankings read for the dashboard widget and the
  // Rankings page. Records-reader middleware rejects subject teachers; the
  // service additionally limits class teachers to their assigned class.
  router.get(
    '/:schoolId/reports/class-rankings',
    recordsReader,
    async (req, res, next) => {
      try {
        const query = parseQuery(classRankingsQuerySchema, req.query)
        const rankings = await service.getClassRankings(
          actorFromRequest(req),
          query,
        )
        res.setHeader('Cache-Control', 'private, no-store')
        res.status(200).json({ data: { rankings } })
      } catch (error) {
        next(error)
      }
    },
  )

  // -----------------------------------------------------------------------
  // School report-generation requests (one term-wide request per term)
  // -----------------------------------------------------------------------

  router.post(
    '/:schoolId/reports/requests',
    admin,
    async (req, res, next) => {
      try {
        const input = parseBody(reportRequestSchema, req.body)
        const result = await workflow.submitRequest(
          releaseActorFromRequest(req),
          input,
          auditFromRequest(req),
        )
        res.status(201).json({ data: result })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/requests',
    admin,
    async (req, res, next) => {
      try {
        const query = parseQuery(reportRequestQuerySchema, req.query)
        const requests = await workflow.listSchoolRequests(
          releaseActorFromRequest(req),
          query,
        )
        res.status(200).json({ data: { requests } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/requests/:batchId',
    admin,
    async (req, res, next) => {
      try {
        const request = await workflow.getSchoolRequest(
          releaseActorFromRequest(req),
          routeParam(req, 'batchId'),
        )
        res.status(200).json({ data: request })
      } catch (error) {
        next(error)
      }
    },
  )

  // -----------------------------------------------------------------------
  // Generation and failure recovery
  // -----------------------------------------------------------------------

  router.post(
    '/:schoolId/reports/generate',
    platformOnly,
    (_req, _res) => undefined,
  )

  router.get(
    '/:schoolId/reports/batches',
    platformOnly,
    (_req, _res) => undefined,
  )

  router.get(
    '/:schoolId/reports/batches/:batchId',
    platformOnly,
    (_req, _res) => undefined,
  )

  router.post(
    '/:schoolId/reports/batches/:batchId/retry',
    platformOnly,
    (_req, _res) => undefined,
  )

  // -----------------------------------------------------------------------
  // Phase 6B platform review submission (platform-owned)
  // -----------------------------------------------------------------------

  router.get(
    '/:schoolId/reports/release/batches',
    platformOnly,
    (_req, _res) => undefined,
  )

  router.get(
    '/:schoolId/reports/release/batches/:batchId',
    platformOnly,
    (_req, _res) => undefined,
  )

  router.post(
    '/:schoolId/reports/release/batches/:batchId/submit',
    platformOnly,
    (_req, _res) => undefined,
  )

  // -----------------------------------------------------------------------
  // Report list, preview and immutable versions
  // -----------------------------------------------------------------------

  // Central stale-report regeneration status for the school workspace. Shows
  // persisted markers/outcomes for affected released cards without exposing
  // task internals for other schools.
  router.get(
    '/:schoolId/reports/refresh-tasks',
    admin,
    async (req, res, next) => {
      try {
        const query = parseQuery(reportRefreshQuerySchema, req.query)
        const access = requireAccess(req)
        const tasks = refresh
          ? await refresh.listForScope({
              schoolId: access.schoolId,
              academicTermId: query.academicTermId,
              reportCardId: query.reportCardId,
              limit: 200,
            })
          : []

        res.setHeader('Cache-Control', 'private, no-store')
        res.status(200).json({
          data: {
            tasks: tasks.map((task) => ({
              id: task.id,
              reportCardId: task.reportCardId,
              pupilId: task.pupilId,
              academicYearId: task.academicYearId,
              academicTermId: task.academicTermId,
              classId: task.classId,
              previousVersion: task.previousVersion,
              newVersion: task.newVersion,
              status: task.status,
              state: refresh?.taskState(task) ?? task.status,
              reason: task.reason,
              error: task.lastError,
              attempts: task.attempts,
              permanentFailure: task.permanentFailure,
              nextAttemptAt: task.nextAttemptAt,
              leaseExpiresAt: task.leaseExpiresAt,
              requestedAt: task.requestedAt,
              startedAt: task.startedAt,
              completedAt: task.completedAt,
              updatedAt: task.updatedAt,
            })),
          },
        })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get('/:schoolId/reports/cards', admin, async (req, res, next) => {
    try {
      const query = parseQuery(reportTermQuerySchema, req.query)
      const cards = await service.listCards(actorFromRequest(req), query)
      res.status(200).json({ data: { cards } })
    } catch (error) {
      next(error)
    }
  })

  router.get(
    '/:schoolId/reports/cards/:reportCardId',
    admin,
    async (req, res, next) => {
      try {
        const card = await service.getCard(
          actorFromRequest(req),
          routeParam(req, 'reportCardId'),
        )
        res.status(200).json({ data: card })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/cards/:reportCardId/preview-data',
    admin,
    async (req, res, next) => {
      try {
        const version = parseVersion(
          typeof req.query.version === 'string' ? req.query.version : undefined,
        )
        const template = parseTemplate(req.query.template)
        const result = await service.getCardPreviewData(
          actorFromRequest(req),
          routeParam(req, 'reportCardId'),
          version,
          template ?? service.deploymentTemplate,
          auditFromRequest(req),
        )
        res.setHeader('Cache-Control', 'private, no-store')
        res.status(200).json({
          data: {
            preview: result.preview,
            selectedVersion: result.selectedVersion,
            template: template ?? service.deploymentTemplate,
          },
        })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/cards/:reportCardId/preview/assets/:kind',
    admin,
    async (req, res, next) => {
      try {
        const version = parseVersion(
          typeof req.query.version === 'string' ? req.query.version : undefined,
        )
        const asset = await service.getCardPreviewAsset(
          actorFromRequest(req),
          routeParam(req, 'reportCardId'),
          version,
          parsePreviewAssetKind(routeParam(req, 'kind')),
        )
        sendPreviewAsset(req, res, asset)
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/christmas-assets/:name',
    admin,
    async (req, res, next) => {
      try {
        const asset = await service.getChristmasTemplateAsset(
          routeParam(req, 'name'),
        )
        sendPreviewAsset(req, res, asset)
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/cards/:reportCardId/preview',
    admin,
    async (req, res, next) => {
      try {
        const version = parseVersion(
          typeof req.query.version === 'string' ? req.query.version : undefined,
        )
        const preview = await service.preview(
          actorFromRequest(req),
          routeParam(req, 'reportCardId'),
          version,
          auditFromRequest(req),
          parseTemplate(req.query.template),
        )
        sendPdf(res, preview.data, preview.fileName)
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:schoolId/reports/cards/:reportCardId/versions/:version/pdf',
    admin,
    async (req, res, next) => {
      try {
        const version = parseVersion(routeParam(req, 'version'))

        if (version === undefined) {
          throw new HttpError(400, 'Report version is required')
        }

        const pdf = await service.getStoredPdf(
          actorFromRequest(req),
          routeParam(req, 'reportCardId'),
          version,
          auditFromRequest(req),
          parseTemplate(req.query.template),
        )
        sendPdf(res, pdf.data, pdf.fileName)
      } catch (error) {
        next(error)
      }
    },
  )

  return router
}
