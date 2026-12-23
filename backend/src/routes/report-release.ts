import { Router, type Request, type RequestHandler } from 'express'
import type { z } from 'zod'
import type { AuthRepository } from '../auth/repository.js'
import { HttpError } from '../errors/http-error.js'
import { createAuthenticate } from '../middleware/authenticate.js'
import { requirePlatformAdmin } from '../middleware/authorize.js'
import { requireTrustedOrigin } from '../middleware/csrf.js'
import { createRateLimiter } from '../middleware/rate-limit.js'
import {
  silentNotifier,
  type PlatformNotifier,
} from '../platform/notifications.js'
import { sendPdf } from '../reports/http.js'
import type {
  ReportActor,
} from '../reports/repository.js'
import type { ReportReleaseAuditContext } from '../reports/release-repository.js'
import type { ReportRecoveryService } from '../reports/recovery-service.js'
import type {
  ReportReleaseBatchDetail,
  ReportReleaseService,
} from '../reports/release-service.js'
import type { ReportService } from '../reports/service.js'
import type { ReportWorkflowService } from '../reports/workflow-service.js'
import {
  canonicalReconcileSchema,
  generateReportsSchema,
  platformReportBatchesQuerySchema,
  reportClassesQuerySchema,
  reportEligibilityQuerySchema,
  reportRecoveryDashboardQuerySchema,
} from '../reports/validation.js'

export interface PlatformReportsRouterOptions {
  writeRateLimit?: { windowMs: number; max: number }
  /**
   * Separate budget for automatic continuation of RUNNING batches. A 473-pupil
   * batch needs dozens of bounded chunks, so it must not be throttled by the
   * interactive Generate/Retry write limit.
   */
  advanceRateLimit?: { windowMs: number; max: number }
  /** Best-effort platform notification sink. */
  notifier?: PlatformNotifier
  /** Reauthentication gate for release decisions. */
  requireReauth?: RequestHandler
  /**
   * Optional grouped failure recovery service. When omitted the legacy batch
   * and pupil retry contracts remain fully available and recovery endpoints
   * fail closed with 503.
   */
  recovery?: ReportRecoveryService
}

function actorKey(req: Request): string {
  return `${req.ip ?? 'unknown'}|${req.auth?.user.id ?? 'anonymous'}`
}

function requireAuth(req: Request) {
  if (!req.auth) {
    throw new HttpError(401, 'Authentication required')
  }

  return req.auth
}

function routeParam(req: Request, name: string): string {
  const value = req.params[name]

  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, 'Invalid route parameter')
  }

  return value
}

function auditFromRequest(req: Request): ReportReleaseAuditContext {
  const auth = requireAuth(req)

  return {
    actorUserId: auth.user.id,
    actorMembershipId: null,
    actorRole: 'PLATFORM_SUPER_ADMIN',
    ipAddress: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  }
}

function platformReportActor(req: Request, schoolId: string): ReportActor {
  const auth = requireAuth(req)

  return {
    schoolId,
    userId: auth.user.id,
    membershipId: null,
    role: 'PLATFORM_SUPER_ADMIN',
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

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body)

  if (!result.success) {
    throw new HttpError(
      400,
      'Validation failed',
      result.error.issues.map((issue) => ({
        field: issue.path.map(String).join('.') || 'body',
        message: issue.message,
      })),
    )
  }

  return result.data
}

/**
 * Platform-super-admin report generation routes.
 *
 * An accepted request has exactly two operational actions: Generate Reports and,
 * after a partial or fatal failure, Retry. Generation consumes only accepted
 * academic results and the completed batch becomes available automatically.
 * There is no platform academic review, second approval or manual release route.
 * Every action is audited and previews stream private bytes through the backend.
 */
export function createPlatformReportsRouter(
  authRepository: AuthRepository,
  service: ReportReleaseService,
  reportService: ReportService,
  workflow: ReportWorkflowService,
  trustedOrigins: string[],
  options: PlatformReportsRouterOptions = {},
): Router {
  const router = Router()
  const authenticate = createAuthenticate(authRepository)
  const platformAdmin = requirePlatformAdmin()
  const trustedOrigin = requireTrustedOrigin(trustedOrigins)
  const notifier = options.notifier ?? silentNotifier
  const reauth: RequestHandler =
    options.requireReauth ?? ((_req, _res, next) => next())

  async function notifyBatch(
    type: string,
    severity: 'INFO' | 'SUCCESS' | 'WARNING' | 'CRITICAL',
    title: string,
    batch: ReportReleaseBatchDetail,
    dedupeSuffix: string,
  ): Promise<void> {
    await notifier.notify({
      type,
      severity,
      title,
      body: `${batch.schoolName} · ${batch.academicTermName} · ${batch.reportCount} report(s)`,
      schoolId: batch.schoolId,
      entityType: 'ReportGenerationBatch',
      entityId: batch.id,
      link: '/platform/reports',
      dedupeKey: `${type.toLowerCase()}:${batch.id}:${dedupeSuffix}`,
    })
  }

  const writeLimiter = createRateLimiter({
    windowMs: options.writeRateLimit?.windowMs ?? 15 * 60 * 1000,
    max: options.writeRateLimit?.max ?? 60,
    scope: 'platform-report-release',
    keyGenerator: actorKey,
  }).middleware

  const advanceLimiter = createRateLimiter({
    windowMs: options.advanceRateLimit?.windowMs ?? 15 * 60 * 1000,
    max: options.advanceRateLimit?.max ?? 600,
    scope: 'platform-report-advance',
    keyGenerator: actorKey,
  }).middleware

  router.use(authenticate, platformAdmin, trustedOrigin)

  router.get('/overview', async (_req, res, next) => {
    try {
      const overview = await service.overview()
      res.status(200).json({ data: { overview } })
    } catch (error) {
      next(error)
    }
  })

  router.get('/schools', async (_req, res, next) => {
    try {
      const schools = await service.listPlatformSchools()
      res.status(200).json({ data: { schools } })
    } catch (error) {
      next(error)
    }
  })

  router.get('/schools/:schoolId/report-classes', async (req, res, next) => {
    try {
      const query = parseQuery(reportClassesQuerySchema, req.query)
      const classes = await reportService.listClasses(
        platformReportActor(req, routeParam(req, 'schoolId')),
        query.academicYearId,
        query.academicTermId,
      )
      res.status(200).json({ data: { classes } })
    } catch (error) {
      next(error)
    }
  })

  router.get(
    '/schools/:schoolId/report-eligibility',
    async (req, res, next) => {
      try {
        const query = parseQuery(reportEligibilityQuerySchema, req.query)
        const eligibility = await reportService.checkEligibility(
          platformReportActor(req, routeParam(req, 'schoolId')),
          query,
        )
        res.status(200).json({ data: { eligibility } })
      } catch (error) {
        next(error)
      }
    },
  )

  // Grouped, live-evaluated failure recovery dashboard. Grouping and
  // eligibility are computed from the persisted source data, never from the
  // stored diagnostic code alone.
  router.get('/recovery', async (req, res, next) => {
    try {
      const recovery = options.recovery

      if (!recovery) {
        throw new HttpError(503, 'Report recovery is not available.')
      }

      const query = parseQuery(reportRecoveryDashboardQuerySchema, req.query)
      const dashboard = await recovery.getDashboard(query)
      res.status(200).json({ data: { dashboard } })
    } catch (error) {
      next(error)
    }
  })

  // Direct platform generation for a class, selected pupils or a whole term.
  // Uses the same canonical batch identity as school requests, so repeated
  // clicks or duplicate tabs reconcile onto one durable process.
  router.post(
    '/schools/:schoolId/reports/generate',
    writeLimiter,
    reauth,
    async (req, res, next) => {
      try {
        const schoolId = routeParam(req, 'schoolId')
        const input = parseBody(generateReportsSchema, req.body)
        const actor = platformReportActor(req, schoolId)
        const audit = auditFromRequest(req)
        const outcome = await reportService.generate(actor, input, audit)
        let batch = outcome.batch

        if (
          outcome.batch.status === 'COMPLETED' &&
          outcome.batch.failedCount === 0 &&
          outcome.batch.generatedCount > 0
        ) {
          // Routine replacement generation activates automatically once the
          // canonical policy and verified PDFs pass; no separate manual release.
          const activated = await service.autoActivateCompleted(
            outcome.batch.id,
            audit,
            { actor: { userId: req.auth?.user.id ?? audit.actorUserId ?? '' } },
          )

          if (activated.releaseStatus === 'RELEASED') {
            const fresh = await reportService
              .getBatch(actor, outcome.batch.id)
              .catch(() => null)
            if (fresh) batch = fresh
          }
        }

        res.status(200).json({ data: { ...outcome, batch } })
      } catch (error) {
        next(error)
      }
    },
  )

  // Explicit, non-destructive canonical consolidation of historical batches.
  // dryRun defaults to true so a misconfigured invocation cannot mutate data;
  // callers must opt into applying the consolidation explicitly.
  router.post(
    '/reconcile',
    writeLimiter,
    reauth,
    async (req, res, next) => {
      try {
        const input = parseBody(canonicalReconcileSchema, req.body ?? {})
        const dryRun = input.dryRun !== false
        const reconciliation = await reportService.reconcileCanonicalBatches(
          {
            schoolId: input.schoolId,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
          },
          auditFromRequest(req),
          { dryRun },
        )
        res.status(200).json({ data: { reconciliation } })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get('/batches', async (req, res, next) => {
    try {
      const query = parseQuery(platformReportBatchesQuerySchema, req.query)
      const batches = await service.listPlatformBatches({
        schoolId: query.schoolId,
        academicYearId: query.academicYearId,
        academicTermId: query.academicTermId,
        status: query.status,
        submittedFrom: query.submittedFrom
          ? new Date(`${query.submittedFrom}T00:00:00.000Z`)
          : undefined,
        submittedTo: query.submittedTo
          ? new Date(`${query.submittedTo}T23:59:59.999Z`)
          : undefined,
        history: query.history === 'true',
      })

      res.status(200).json({ data: { batches } })
    } catch (error) {
      next(error)
    }
  })

  router.get('/batches/:batchId', async (req, res, next) => {
    try {
      const batch = await workflow.getPlatformRequest(
        routeParam(req, 'batchId'),
      )
      res.status(200).json({ data: { batch } })
    } catch (error) {
      next(error)
    }
  })

  router.get(
    '/batches/:batchId/versions/:versionId/preview',
    async (req, res, next) => {
      try {
        const preview = await service.previewPlatformVersion(
          routeParam(req, 'batchId'),
          routeParam(req, 'versionId'),
        )
        sendPdf(res, preview.data, preview.fileName)
      } catch (error) {
        next(error)
      }
    },
  )

  // The developer's only operational action for an accepted request.
  router.post(
    '/batches/:batchId/generate',
    writeLimiter,
    reauth,
    async (req, res, next) => {
      try {
        const outcome = await workflow.generate(
          { userId: requireAuth(req).user.id },
          routeParam(req, 'batchId'),
          auditFromRequest(req),
        )
        if (
          outcome.batch.generationStatus === 'RUNNING' ||
          outcome.batch.generationStatus === 'PENDING'
        ) {
          await notifyBatch(
            'REPORT_GENERATION_QUEUED',
            'INFO',
            `Report generation queued for ${outcome.batch.schoolName}`,
            outcome.batch,
            `queued`,
          )
        } else {
          await notifyBatch(
            'REPORT_REQUEST_GENERATED',
            outcome.batch.releaseStatus === 'RELEASED' ? 'SUCCESS' : 'WARNING',
            outcome.batch.releaseStatus === 'RELEASED'
              ? `Reports generated for ${outcome.batch.schoolName}`
              : `Report generation needs attention for ${outcome.batch.schoolName}`,
            outcome.batch,
            `${outcome.batch.generatedCount}:${outcome.batch.failedCount}`,
          )
        }
        res.status(200).json({ data: outcome })
      } catch (error) {
        next(error)
      }
    },
  )

  // Retry only the failed pupils whose live state is eligible right now for
  // one selected batch. Successful reports, unresolved failures, missing-input
  // failures, unaccepted results and the original batch id are preserved.
  router.post(
    '/batches/:batchId/recovery/retry-eligible',
    writeLimiter,
    reauth,
    async (req, res, next) => {
      try {
        const recovery = options.recovery

        if (!recovery) {
          throw new HttpError(503, 'Report recovery is not available.')
        }

        const auth = requireAuth(req)
        const outcome = await recovery.retryEligible(
          { userId: auth.user.id },
          routeParam(req, 'batchId'),
          auditFromRequest(req),
        )

        if (outcome.claimedPupilIds.length > 0) {
          await notifyBatch(
            'REPORT_GENERATION_RETRIED',
            outcome.batch.releaseStatus === 'RELEASED'
              ? 'SUCCESS'
              : 'WARNING',
            `Eligible failed reports retried for ${outcome.batch.schoolName}`,
            outcome.batch,
            `recovery-eligible:${outcome.claimedPupilIds.length}:${outcome.batch.generatedCount}:${outcome.batch.failedCount}`,
          )
        } else if (outcome.alreadyRunning) {
          await notifyBatch(
            'REPORT_GENERATION_RETRIED',
            'INFO',
            `Report generation is already running for ${outcome.batch.schoolName}`,
            outcome.batch,
            `recovery-already-running:${outcome.batch.failedCount}`,
          )
        }

        res.status(200).json({ data: outcome })
      } catch (error) {
        next(error)
      }
    },
  )

  // Bounded automatic continuation for an already-RUNNING durable batch. The
  // initial Generate/Retry confirm reauthentication with the interactive write
  // limiter; subsequent chunks do not require another user confirmation and use
  // their own generous limiter so a large batch can finish.
  router.post(
    '/batches/:batchId/advance',
    advanceLimiter,
    async (req, res, next) => {
      try {
        const outcome = await workflow.advance(
          { userId: requireAuth(req).user.id },
          routeParam(req, 'batchId'),
          auditFromRequest(req),
        )
        res.status(200).json({ data: outcome })
      } catch (error) {
        next(error)
      }
    },
  )

  router.post(
    '/batches/:batchId/retry',
    writeLimiter,
    reauth,
    async (req, res, next) => {
      try {
        const outcome = await workflow.retry(
          { userId: requireAuth(req).user.id },
          routeParam(req, 'batchId'),
          auditFromRequest(req),
        )
        if (
          outcome.batch.generationStatus === 'RUNNING' ||
          outcome.batch.generationStatus === 'PENDING'
        ) {
          await notifyBatch(
            'REPORT_GENERATION_RETRIED',
            'INFO',
            `Report generation retry queued for ${outcome.batch.schoolName}`,
            outcome.batch,
            `retry-queued:${outcome.batch.generatedCount}:${outcome.batch.failedCount}`,
          )
        } else {
          await notifyBatch(
            'REPORT_GENERATION_RETRIED',
            outcome.batch.releaseStatus === 'RELEASED' ? 'SUCCESS' : 'WARNING',
            `Report generation retried for ${outcome.batch.schoolName}`,
            outcome.batch,
            `${outcome.batch.generatedCount}:${outcome.batch.failedCount}`,
          )
        }
        res.status(200).json({ data: outcome })
      } catch (error) {
        next(error)
      }
    },
  )

  router.post(
    '/batches/:batchId/pupils/:pupilId/retry',
    writeLimiter,
    reauth,
    async (req, res, next) => {
      try {
        const pupilId = routeParam(req, 'pupilId')
        const outcome = await workflow.retryPupil(
          { userId: requireAuth(req).user.id },
          routeParam(req, 'batchId'),
          pupilId,
          auditFromRequest(req),
        )
        if (
          outcome.batch.generationStatus === 'RUNNING' ||
          outcome.batch.generationStatus === 'PENDING'
        ) {
          await notifyBatch(
            'REPORT_GENERATION_RETRIED',
            'INFO',
            `Report generation retry queued for ${outcome.batch.schoolName}`,
            outcome.batch,
            `pupil-retry-queued:${pupilId}`,
          )
        } else {
          await notifyBatch(
            'REPORT_GENERATION_RETRIED',
            outcome.batch.releaseStatus === 'RELEASED' ? 'SUCCESS' : 'WARNING',
            `Report generation retried for ${outcome.batch.schoolName}`,
            outcome.batch,
            `pupil-retry:${pupilId}:${outcome.batch.generatedCount}:${outcome.batch.failedCount}`,
          )
        }
        res.status(200).json({ data: outcome })
      } catch (error) {
        next(error)
      }
    },
  )

  return router
}
