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
   * corrections and interrupted archive jobs without a browser or Platform
   * Admin session. Receives the remaining invocation budget in milliseconds
   * and never receives the request secret.
   */
  reconcile?: (budgetMs: number) => Promise<unknown>
  /**
   * Total wall-clock budget for one protected invocation. Capped at 55s so
   * cleanup and response serialization stay inside the 60s function limit.
   */
  endpointBudgetMs?: number
  /**
   * Slice reserved for the durable report-generation worker. Reconciliation
   * receives whatever remains inside `endpointBudgetMs`.
   */
  reportWorkerBudgetMs?: number
}

const DEFAULT_ENDPOINT_BUDGET_MS = 55_000
const MAX_ENDPOINT_BUDGET_MS = 55_000
const DEFAULT_REPORT_WORKER_BUDGET_MS = 20_000

function redactText(value: string, secret: string | undefined): string {
  let next = value

  if (secret) {
    next = next.split(secret).join('[redacted]')
  }

  return next
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
    .replace(/schools\/[A-Za-z0-9_-]+\/[A-Za-z0-9_./-]+/g, '[private-key]')
}

function sanitizeDiagnostic(
  value: unknown,
  secret: string | undefined,
  depth = 0,
): unknown {
  if (depth > 4) {
    return '[truncated]'
  }

  if (typeof value === 'string') {
    return redactText(value, secret).slice(0, 1000)
  }

  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }

  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map((item) => sanitizeDiagnostic(item, secret, depth + 1))
  }

  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}

    for (const [key, entry] of Object.entries(value).slice(0, 50)) {
      result[redactText(key, secret)] = sanitizeDiagnostic(
        entry,
        secret,
        depth + 1,
      )
    }

    return result
  }

  return null
}

function sanitizedErrorMessage(
  error: unknown,
  secret: string | undefined,
): string {
  if (error instanceof Error) {
    return redactText(error.message || error.name, secret).slice(0, 500)
  }

  return 'Reconciliation failed'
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
      const startedAt = Date.now()
      const requestedBudget =
        options.endpointBudgetMs ?? DEFAULT_ENDPOINT_BUDGET_MS
      const totalBudgetMs = Math.max(
        1,
        Math.min(
          MAX_ENDPOINT_BUDGET_MS,
          Math.floor(requestedBudget),
        ),
      )
      const deadlineAt = startedAt + totalBudgetMs
      const remainingBudgetMs = () => Math.max(0, deadlineAt - Date.now())
      const reportWorkerBudgetMs = Math.max(
        1,
        Math.min(
          options.reportWorkerBudgetMs ?? DEFAULT_REPORT_WORKER_BUDGET_MS,
          remainingBudgetMs(),
        ),
      )
      let outcome: Awaited<ReturnType<ReportWorkerService['run']>> | null =
        null
      let workerError: unknown

      try {
        outcome = await worker.run({
          batchId,
          maxBatches,
          timeBudgetMs: reportWorkerBudgetMs,
        })
      } catch (error) {
        workerError = error
      }

      let reconciliation:
        | {
            status: 'COMPLETED' | 'FAILED' | 'SKIPPED'
            budgetMs: number
            result?: unknown
            error?: string
          }
        | undefined

      if (options.reconcile) {
        const budgetMs = remainingBudgetMs()

        if (budgetMs <= 0) {
          reconciliation = { status: 'SKIPPED', budgetMs: 0 }
        } else {
          try {
            const result = await options.reconcile(budgetMs)
            reconciliation = {
              status: 'COMPLETED',
              budgetMs,
              result: sanitizeDiagnostic(result, options.secret),
            }
          } catch (error) {
            // Reconciliation is bounded and best-effort; the durable worker
            // result remains authoritative for the cron/poller response.
            reconciliation = {
              status: 'FAILED',
              budgetMs,
              error: sanitizedErrorMessage(error, options.secret),
            }
          }
        }
      }

      if (workerError) {
        throw workerError
      }

      res.status(200).json({
        data: {
          ...outcome,
          ...(reconciliation ? { reconciliation } : {}),
        },
      })
    } catch (error) {
      next(error)
    }
  }

  router.get('/', handle)
  router.post('/', handle)

  return router
}
