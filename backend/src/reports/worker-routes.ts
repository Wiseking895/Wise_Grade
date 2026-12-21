import { timingSafeEqual } from 'node:crypto'
import { Router, type NextFunction, type Request, type Response } from 'express'
import { HttpError } from '../errors/http-error.js'
import type { ReportWorkerService } from './worker-service.js'

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)

  if (a.length !== b.length) {
    return false
  }

  return timingSafeEqual(a, b)
}

export interface ReportWorkerRouterOptions {
  /**
   * Shared secret from `CRON_SECRET`. Vercel Cron sends it automatically as
   * `Authorization: Bearer $CRON_SECRET`; external pollers use the same header.
   */
  secret?: string
  /**
   * Optional bounded failure-recovery reconciliation invoked after the worker
   * pass. Lets the protected cron/poller endpoint automatically resume
   * corrections that happened outside an in-request trigger without a browser
   * or Platform Admin session. Never receives the request secret.
   */
  reconcile?: () => Promise<unknown>
}

function optionalBatchId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }

  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HttpError(400, 'Invalid batchId')
  }

  return value.trim()
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }

  const parsed = Number(value)

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
    throw new HttpError(400, `Invalid ${field}`)
  }

  return parsed
}

/**
 * Protected internal endpoint for durable report generation.
 *
 * Fails closed when CRON_SECRET is missing. GET and POST are both accepted so
 * Vercel Cron or an external frequent poller can drive bounded worker chunks.
 */
export function createReportWorkerRouter(
  worker: ReportWorkerService,
  options: ReportWorkerRouterOptions,
): Router {
  const router = Router()

  async function handle(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    if (!options.secret) {
      res.status(503).json({
        error: {
          message:
            'The report worker endpoint is disabled because CRON_SECRET is not configured.',
        },
      })
      return
    }

    const authorization = req.get('authorization') ?? ''

    if (!safeEqual(authorization, `Bearer ${options.secret}`)) {
      next(new HttpError(401, 'Report worker authentication failed'))
      return
    }

    try {
      const source =
        req.method === 'GET'
          ? (req.query as Record<string, unknown>)
          : ((req.body ?? {}) as Record<string, unknown>)
      const batchId = optionalBatchId(source.batchId)
      const maxBatches = optionalNumber(source.maxBatches, 'maxBatches')
      const outcome = await worker.run({ batchId, maxBatches })

      if (options.reconcile) {
        try {
          await options.reconcile()
        } catch {
          // Reconciliation is bounded and best-effort; the durable worker
          // result remains authoritative for the cron/poller response.
        }
      }

      res.status(200).json({ data: outcome })
    } catch (error) {
      next(error)
    }
  }

  router.get('/', handle)
  router.post('/', handle)

  return router
}
