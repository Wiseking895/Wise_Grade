import { isStorageAbortError } from '../storage/storage.js'

/**
 * Raised when a bounded worker invocation reaches its wall-clock deadline while
 * a pupil is in flight. Unlike a rendering/storage/database failure, this is not
 * a permanent pupil failure: no failure row is recorded, the lease is released
 * and a later invocation resumes the same pupil.
 */
export class ReportWorkerDeferredError extends Error {
  readonly code = 'REPORT_WORKER_DEFERRED'

  constructor(message = 'Report worker time budget reached') {
    super(message)
    this.name = 'ReportWorkerDeferredError'
  }
}

export function isReportWorkerDeferredError(error: unknown): boolean {
  return (
    error instanceof ReportWorkerDeferredError ||
    (error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 'REPORT_WORKER_DEFERRED')
  )
}

export function isWorkerInterruption(error: unknown): boolean {
  return isReportWorkerDeferredError(error) || isStorageAbortError(error)
}

export function throwIfAborted(
  signal: AbortSignal | undefined,
  message = 'Report worker time budget reached',
): void {
  if (!signal?.aborted) {
    return
  }

  if (signal.reason instanceof ReportWorkerDeferredError) {
    throw signal.reason
  }

  throw new ReportWorkerDeferredError(message)
}

/**
 * Races a pending operation against a deadline signal so a stalled adapter,
 * renderer or database read cannot hold the invocation past its budget. The
 * underlying promise keeps its own rejection handler attached, avoiding an
 * unhandled rejection if it settles after the deadline wins.
 */
export function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) {
    return promise
  }

  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.reject(
      signal.reason instanceof ReportWorkerDeferredError
        ? signal.reason
        : new ReportWorkerDeferredError(),
    )
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof ReportWorkerDeferredError
          ? signal.reason
          : new ReportWorkerDeferredError(),
      )
    }

    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * Returns a child signal that aborts when either the invocation deadline fires
 * or the parent signal aborts. The timer is cleared by the returned cleanup.
 */
export function createDeadlineSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): {
  signal: AbortSignal
  dispose: () => void
  timedOut: () => boolean
} {
  const controller = new AbortController()
  let didTimeOut = false

  const onParentAbort = () => {
    controller.abort(
      parent?.reason ?? new ReportWorkerDeferredError(),
    )
  }

  if (parent?.aborted) {
    onParentAbort()
  } else {
    parent?.addEventListener('abort', onParentAbort, { once: true })
  }

  const timer = setTimeout(() => {
    didTimeOut = true
    controller.abort(
      new ReportWorkerDeferredError('Report worker time budget reached'),
    )
  }, Math.max(1, Math.floor(timeoutMs)))
  timer.unref?.()

  return {
    signal: controller.signal,
    timedOut: () => didTimeOut || controller.signal.aborted,
    dispose: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    },
  }
}
