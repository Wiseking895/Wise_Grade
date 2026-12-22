import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Express } from 'express'
import { createApp } from './app.js'

export type ServerlessHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => void

let cachedApp: Express | undefined

/**
 * Returns the Express application for the serverless runtime.
 *
 * Creating the app is cheap and opens no database connection: Prisma, storage
 * and payment clients are all lazily initialised on first use. The instance is
 * cached per warm function invocation so Neon connections and other clients are
 * reused instead of being recreated on every request.
 */
export function getServerlessApp(): Express {
  cachedApp ??= createApp()
  return cachedApp
}

/**
 * Adapts the existing Express application factory to a Vercel Node function
 * without calling `listen`, starting the interval scheduler or changing any
 * middleware order. Express remains the single request handler, so routing,
 * cookie authentication, raw webhook bodies, CSRF checks and error handling are
 * exactly the same as the long-running server.
 */
export function createServerlessHandler(
  resolveApp: () => Express = getServerlessApp,
): ServerlessHandler {
  return function serverlessHandler(req, res) {
    resolveApp()(req, res)
  }
}

export const REPORT_WORKER_PATH = '/api/report-worker'
export const REPORT_WORKER_TARGET_PATH = '/api/internal/reports'

function rewriteReportWorkerPath(url: string | undefined): string | undefined {
  if (!url) {
    return url
  }

  const queryIndex = url.indexOf('?')
  const pathname = queryIndex === -1 ? url : url.slice(0, queryIndex)
  const query = queryIndex === -1 ? '' : url.slice(queryIndex)

  if (
    pathname === REPORT_WORKER_PATH ||
    pathname === `${REPORT_WORKER_PATH}/`
  ) {
    return `${REPORT_WORKER_TARGET_PATH}${query}`
  }

  return url
}

/**
 * Dedicated serverless handler for the durable report/archive worker.
 *
 * Vercel invokes this function both through the protected cron path
 * (`/api/internal/reports`) and directly at its own file path
 * (`/api/report-worker`). Express only registers the protected path, so the
 * direct path is normalised here instead of duplicating routes. Authentication,
 * the fail-closed CRON_SECRET check and method handling remain identical.
 */
export function createReportWorkerHandler(
  resolveApp: () => Express = getServerlessApp,
): ServerlessHandler {
  const handler = createServerlessHandler(resolveApp)

  return function reportWorkerHandler(req, res) {
    req.url = rewriteReportWorkerPath(req.url)
    handler(req, res)
  }
}
