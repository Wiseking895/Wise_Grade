import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { NextFunction, Request, RequestHandler, Response } from 'express'

/**
 * Lightweight request/worker timing instrumentation.
 *
 * Spans are collected in an AsyncLocalStorage context. HTTP responses expose
 * them through a standard `Server-Timing` header and, outside tests (or when
 * TIMING_LOGS is explicitly enabled), emit one structured JSON log line.
 */

export interface TimingSpan {
  name: string
  durationMs: number
  offsetMs: number
}

interface TimingStore {
  id: string
  source: string
  startedAt: number
  spans: TimingSpan[]
  logged: boolean
}

const timingStorage = new AsyncLocalStorage<TimingStore>()

function clockNow(): number {
  return performance.now()
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100
}

export function timingLogsEnabled(): boolean {
  if (
    process.env.TIMING_LOGS === '1' ||
    process.env.TIMING_LOGS === 'true'
  ) {
    return true
  }

  return process.env.NODE_ENV !== 'test'
}

export function sanitizeTimingName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 60)
  return cleaned.length > 0 ? cleaned : 'span'
}

function formatServerTiming(
  spans: TimingSpan[],
  totalMs: number,
): string {
  const metrics = spans.map((span, index) => {
    const name = sanitizeTimingName(span.name)
    return `${name}_${index};dur=${span.durationMs}`
  })

  metrics.push(`total;dur=${roundMs(totalMs)}`)
  return metrics.join(', ')
}

function logTimingStore(
  store: TimingStore,
  extra: Record<string, unknown> = {},
): void {
  if (!timingLogsEnabled() || store.logged) {
    return
  }

  store.logged = true
  const totalMs = roundMs(clockNow() - store.startedAt)

  console.info(
    JSON.stringify({
      type: 'timing',
      source: store.source,
      id: store.id,
      totalMs,
      ...extra,
      spans: store.spans,
    }),
  )
}

/**
 * Wraps an async operation in a named span. When no timing context exists
 * (for example a direct unit call), the operation simply runs uninstrumented.
 */
export async function withTiming<T>(
  name: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  const store = timingStorage.getStore()

  if (!store) {
    return await fn()
  }

  const startedAt = clockNow()

  try {
    return await fn()
  } finally {
    store.spans.push({
      name,
      durationMs: roundMs(clockNow() - startedAt),
      offsetMs: roundMs(startedAt - store.startedAt),
    })
  }
}

export function withTimingSync<T>(name: string, fn: () => T): T {
  const store = timingStorage.getStore()

  if (!store) {
    return fn()
  }

  const startedAt = clockNow()

  try {
    return fn()
  } finally {
    store.spans.push({
      name,
      durationMs: roundMs(clockNow() - startedAt),
      offsetMs: roundMs(startedAt - store.startedAt),
    })
  }
}

export function recordTiming(name: string, durationMs: number): void {
  const store = timingStorage.getStore()

  if (!store) {
    return
  }

  store.spans.push({
    name,
    durationMs: roundMs(Math.max(0, durationMs)),
    offsetMs: roundMs(clockNow() - store.startedAt),
  })
}

/**
 * Starts a standalone timing scope for background work (e.g. a durable job
 * worker) and emits its structured log when the work completes. Reuses an
 * existing HTTP context when one is already active.
 */
export async function withTimingContext<T>(
  source: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (timingStorage.getStore()) {
    return withTiming(source, fn)
  }

  const store: TimingStore = {
    id: randomUUID(),
    source,
    startedAt: clockNow(),
    spans: [],
    logged: false,
  }

  return timingStorage.run(store, async () => {
    try {
      return await withTiming(source, fn)
    } finally {
      logTimingStore(store)
    }
  })
}

/**
 * Flushes collected spans into `Server-Timing` before a response starts
 * streaming. Safe to call more than once; later calls are ignored once headers
 * are sent.
 */
export function flushServerTiming(res: Response): void {
  const store = timingStorage.getStore()

  if (!store || res.headersSent) {
    return
  }

  res.setHeader(
    'Server-Timing',
    formatServerTiming(store.spans, clockNow() - store.startedAt),
  )
}

/**
 * Global Express middleware. Sets up the timing context, adds a `Server-Timing`
 * header before the response completes and logs the request summary.
 */
export function requestTimingMiddleware(): RequestHandler {
  return function timingMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0] ?? ''
    const store: TimingStore = {
      id: randomUUID(),
      source: 'http',
      startedAt: clockNow(),
      spans: [],
      logged: false,
    }

    timingStorage.run(store, () => {
      let completed = false
      const originalWriteHead = res.writeHead

      const setHeaderIfNeeded = (): void => {
        if (res.headersSent) {
          return
        }

        res.setHeader(
          'Server-Timing',
          formatServerTiming(store.spans, clockNow() - store.startedAt),
        )
      }

      // `finish` fires only after the headers have been written, so patch the
      // first header write to include the timing metrics collected so far.
      res.writeHead = function (
        this: Response,
        ...args: Parameters<Response['writeHead']>
      ) {
        setHeaderIfNeeded()
        return originalWriteHead.apply(this, args)
      } as Response['writeHead']

      const finish = (): void => {
        if (completed) {
          return
        }

        completed = true
        setHeaderIfNeeded()

        logTimingStore(store, {
          method: req.method,
          path,
          statusCode: res.statusCode,
        })
      }

      res.once('finish', finish)
      res.once('close', finish)
      next()
    })
  }
}
