import { randomUUID } from 'node:crypto'
import { HttpError } from '../errors/http-error.js'
import { reportBatchLeaseKey, type BatchLeaseStore } from './batch-lease.js'
import type { ReportReleaseService } from './release-service.js'
import type {
  GenerationItemResult,
  ReportService,
} from './service.js'
import type {
  ReportActor,
  ReportAuditContext,
  ReportBatchDetail,
  ReportBatchRecord,
} from './repository.js'
import {
  ReportWorkerDeferredError,
  createDeadlineSignal,
  isReportWorkerDeferredError,
  raceWithAbort,
} from './worker-abort.js'

export interface ReportWorkerOptions {
  reports: ReportService
  releases?: ReportReleaseService
  leaseStore: BatchLeaseStore
  /** Maximum pupils processed concurrently in one invocation. */
  concurrency: number
  /** Maximum pupils attempted in one invocation (durable chunk). */
  batchSize: number
  /**
   * Wall-clock budget for the entire invocation, measured from the moment
   * `run()` is entered (including candidate lookup and plan loading).
   */
  timeBudgetMs: number
  /** Lease duration renewed before each pupil and before finalization. */
  leaseTtlMs: number
  clock?: () => Date
  /** Override worker owner id for deterministic tests. */
  ownerId?: string
}

export interface ReportWorkerBatchResult {
  batchId: string
  schoolId: string | null
  claimed: boolean
  processed: number
  completed: boolean
  hasMore: boolean
  released: boolean
  status: ReportBatchRecord['status'] | null
  error: string | null
}

export interface ReportWorkerRunResult {
  results: ReportWorkerBatchResult[]
}

interface InvocationDeadline {
  /** Hard point at which the invocation must stop starting new work. */
  hardDeadlineAt: number
  /** Earlier point that leaves time to persist progress/finalize. */
  workDeadlineAt: number
  /** Remaining milliseconds before the hard deadline. */
  remaining: () => number
}

function errorMessage(error: unknown): string {
  if (error instanceof HttpError) {
    return error.message
  }

  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.slice(0, 1000)
  }

  return 'Report worker failed'
}

function isPermanentPlanError(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  )
}

/**
 * Lease-owned durable report-generation worker.
 *
 * One invocation claims a RUNNING batch's lease, processes a bounded chunk of
 * pupils with bounded concurrency, persists progress after each outcome, and
 * finalizes only when every target pupil has an outcome. The wall-clock budget
 * starts at invocation entry and applies across every batch and pupil attempted
 * by that invocation; in-flight pupils receive an abort signal so slow storage
 * or a serverless deadline cannot leave them as permanent failures.
 *
 * The work is resumable: an expired lease, an interrupted invocation, a
 * deadline or a transient error leaves the batch RUNNING with every completed
 * per-pupil result already persisted and no failure row for deferred pupils.
 */
export class ReportWorkerService {
  private readonly reports: ReportService
  private readonly releases: ReportReleaseService | undefined
  private readonly leaseStore: BatchLeaseStore
  private readonly concurrency: number
  private readonly batchSize: number
  private readonly timeBudgetMs: number
  private readonly leaseTtlMs: number
  private readonly clock: () => Date
  private readonly ownerId: string

  constructor(options: ReportWorkerOptions) {
    this.reports = options.reports
    this.releases = options.releases
    this.leaseStore = options.leaseStore
    this.concurrency = Math.max(1, Math.floor(options.concurrency))
    this.batchSize = Math.max(1, Math.floor(options.batchSize))
    this.timeBudgetMs = Math.max(1, options.timeBudgetMs)
    this.leaseTtlMs = Math.max(1000, options.leaseTtlMs)
    this.clock = options.clock ?? (() => new Date())
    this.ownerId = options.ownerId ?? randomUUID()
  }

  async run(
    options: {
      batchId?: string
      maxBatches?: number
      /**
       * Optional per-invocation budget override (for example when a shared
       * cron endpoint reserves time for reconciliation). It can tighten the
       * configured budget but never extend it.
       */
      timeBudgetMs?: number
    } = {},
  ): Promise<ReportWorkerRunResult> {
    const effectiveBudgetMs =
      options.timeBudgetMs === undefined
        ? this.timeBudgetMs
        : Math.min(
            this.timeBudgetMs,
            Math.max(1, Math.floor(options.timeBudgetMs)),
          )
    const startedAt = this.clock().getTime()
    const hardDeadlineAt = startedAt + effectiveBudgetMs
    // Reserve enough time to persist the final progress snapshot and, when a
    // chunk finishes the batch, complete it and run the automatic release.
    // Keep the reserve bounded so tiny test budgets still make progress.
    const reserveMs = Math.min(
      10_000,
      Math.max(250, Math.floor(effectiveBudgetMs * 0.25)),
    )
    const deadline: InvocationDeadline = {
      hardDeadlineAt,
      workDeadlineAt: Math.max(startedAt, hardDeadlineAt - reserveMs),
      remaining: () => Math.max(0, hardDeadlineAt - this.clock().getTime()),
    }

    const candidates = options.batchId
      ? [{ id: options.batchId, schoolId: '' }]
      : await this.reports.listRunnableBatches(
          Math.max(1, Math.floor(options.maxBatches ?? 10)),
        )

    const results: ReportWorkerBatchResult[] = []

    for (const candidate of candidates) {
      // The budget is invocation-wide. Stop starting another batch once the
      // work deadline is reached instead of serializing several full budgets.
      if (
        results.length > 0 &&
        this.clock().getTime() >= deadline.workDeadlineAt
      ) {
        break
      }

      results.push(await this.runBatch(candidate.id, deadline))
    }

    return { results }
  }

  private async runBatch(
    batchId: string,
    deadline: InvocationDeadline,
  ): Promise<ReportWorkerBatchResult> {
    const leaseKey = reportBatchLeaseKey(batchId)
    const acquired = await this.leaseStore.acquire(
      leaseKey,
      this.ownerId,
      this.leaseTtlMs,
    )

    if (!acquired) {
      return {
        batchId,
        schoolId: null,
        claimed: false,
        processed: 0,
        completed: false,
        hasMore: true,
        released: false,
        status: null,
        error: null,
      }
    }

    let result: ReportWorkerBatchResult = {
      batchId,
      schoolId: null,
      claimed: true,
      processed: 0,
      completed: false,
      hasMore: false,
      released: false,
      status: null,
      error: null,
    }

    try {
      const batch = await this.reports.getWorkerBatch(batchId)
      const canonical =
        typeof this.reports.supportsCanonicalBatches === 'function' &&
        this.reports.supportsCanonicalBatches() &&
        Boolean(batch?.canonicalKey)
      // A released canonical process may be reopened for newly eligible pupils
      // or a refresh while preserving its RELEASED outputs. Legacy released
      // batches remain immutable, and ON_HOLD/RETURNED always block work.
      const blockedRelease =
        (batch?.releaseStatus === 'RELEASED' && !canonical) ||
        batch?.releaseStatus === 'ON_HOLD' ||
        batch?.releaseStatus === 'RETURNED'

      if (!batch || batch.status !== 'RUNNING' || blockedRelease) {
        result = {
          ...result,
          schoolId: batch?.schoolId ?? null,
          status: batch?.status ?? null,
          hasMore: false,
        }
        return result
      }

      const schoolId = batch.schoolId
      result.schoolId = schoolId
      const actor = this.workerActor(schoolId)
      const auditActor = await this.reports.getWorkerAuditActor(batchId)
      const audit = this.workerAudit(auditActor)

      if (this.clock().getTime() >= deadline.workDeadlineAt) {
        return {
          ...result,
          status: batch.status,
          hasMore: true,
        }
      }

      let plan
      const planDeadline = createDeadlineSignal(
        undefined,
        Math.max(1, deadline.remaining()),
      )
      try {
        plan = await raceWithAbort(
          this.reports.loadWorkerPlan(actor, batch, {
            signal: planDeadline.signal,
          }),
          planDeadline.signal,
        )
      } catch (error) {
        if (
          isReportWorkerDeferredError(error) ||
          planDeadline.timedOut() ||
          this.clock().getTime() >= deadline.hardDeadlineAt
        ) {
          return {
            ...result,
            status: batch.status,
            hasMore: true,
          }
        }

        if (!isPermanentPlanError(error)) {
          return { ...result, error: errorMessage(error), hasMore: true }
        }

        planDeadline.dispose()

        const failedCount = Math.max(
          batch.failedCount,
          batch.requestedPupilCount - batch.generatedCount - batch.skippedCount,
        )
        const failed = await this.reports.completeWorkerBatch(
          actor,
          batchId,
          audit,
          {
            generatedCount: batch.generatedCount,
            skippedCount: batch.skippedCount,
            failedCount,
            fatalError: errorMessage(error),
          },
        )

        return {
          ...result,
          completed: true,
          status: failed.status,
          error: errorMessage(error),
        }
      } finally {
        planDeadline.dispose()
      }

      const now = this.clock().getTime()

      if (now >= deadline.hardDeadlineAt) {
        return {
          ...result,
          status: batch.status,
          hasMore: true,
        }
      }

      if (plan.targets.length === 0) {
        if (now >= deadline.workDeadlineAt) {
          return {
            ...result,
            status: batch.status,
            hasMore: true,
          }
        }

        const completedResult = await this.finalize(
          batch,
          actor,
          audit,
          auditActor,
          plan.generatedPupilIds.size,
          plan.skippedPupilIds.size,
          plan.failedPupilIds.size,
          deadline,
        )
        return { ...result, ...completedResult }
      }

      if (now >= deadline.workDeadlineAt) {
        return {
          ...result,
          status: batch.status,
          hasMore: true,
        }
      }

      const generated = new Set(plan.generatedPupilIds)
      const failed = new Set(plan.failedPupilIds)
      const skipped = new Set(plan.skippedPupilIds)
      let index = 0
      let processed = 0
      let inFlight = 0
      let stop = false
      let leaseLost = false
      let abortError: unknown = null
      let deferred = false
      let progressChain: Promise<unknown> = Promise.resolve()
      const limit = Math.min(plan.targets.length, this.batchSize)

      const persistProgress = () => {
        const snapshot = {
          generatedCount: generated.size,
          skippedCount: skipped.size,
          failedCount: failed.size,
          processingCount: inFlight,
          totalEligible: plan.totalEligible,
        }

        const write = progressChain.then(() =>
          this.reports.updateWorkerProgress(actor, batchId, snapshot, audit),
        )
        progressChain = write.catch(() => undefined)
        return write
      }

      const lane = async () => {
        while (!stop) {
          if (this.clock().getTime() >= deadline.workDeadlineAt) {
            deferred = true
            stop = true
            break
          }

          if (index >= limit) {
            break
          }

          const targetIndex = index
          index += 1
          const renewed = await this.leaseStore.renew(
            leaseKey,
            this.ownerId,
            this.leaseTtlMs,
          )

          if (!renewed) {
            leaseLost = true
            stop = true
            break
          }

          const remainingToWork =
            deadline.workDeadlineAt - this.clock().getTime()

          if (remainingToWork <= 0) {
            deferred = true
            stop = true
            break
          }

          const pupilDeadline = createDeadlineSignal(
            undefined,
            Math.min(remainingToWork, deadline.remaining()),
          )

          inFlight += 1
          let outcome: GenerationItemResult

          try {
            outcome = await this.reports.processWorkerPupil(
              actor,
              batch,
              audit,
              plan.targets[targetIndex]!,
              { signal: pupilDeadline.signal },
            )
          } catch (error) {
            pupilDeadline.dispose()
            inFlight = Math.max(0, inFlight - 1)
            abortError = error
            deferred =
              isReportWorkerDeferredError(error) ||
              this.clock().getTime() >= deadline.workDeadlineAt
            stop = true
            break
          }

          pupilDeadline.dispose()
          inFlight = Math.max(0, inFlight - 1)
          processed += 1

          if (outcome.status === 'GENERATED') {
            generated.add(outcome.pupilId)
          } else if (outcome.status === 'SKIPPED') {
            skipped.add(outcome.pupilId)
          } else {
            failed.add(outcome.pupilId)
          }

          try {
            await persistProgress()
          } catch (error) {
            abortError = error
            stop = true
            break
          }
        }
      }

      await Promise.all(
        Array.from({ length: Math.min(this.concurrency, limit) }, () => lane()),
      )
      await progressChain

      result = { ...result, processed }

      if (leaseLost || abortError) {
        if (deferred) {
          // Normalize the persisted in-flight count without spending long past
          // the work deadline. A later invocation will continue the same batch.
          try {
            await persistProgress()
          } catch {
            // The per-pupil progress already persisted remains authoritative.
          }
          const current = await this.reports
            .getWorkerBatch(batchId)
            .catch(() => null)

          return {
            ...result,
            status: current?.status ?? batch.status,
            error: null,
            hasMore: true,
          }
        }

        return {
          ...result,
          error: abortError
            ? errorMessage(abortError)
            : 'Report batch lease lost',
          hasMore: true,
        }
      }

      if (processed === plan.targets.length) {
        if (this.clock().getTime() >= deadline.workDeadlineAt) {
          return {
            ...result,
            status: batch.status,
            hasMore: true,
          }
        }

        const finalized = await this.finalize(
          batch,
          actor,
          audit,
          auditActor,
          generated.size,
          skipped.size,
          failed.size,
          deadline,
        )
        return { ...result, ...finalized, processed }
      }

      // Persist a zero in-flight count after this bounded chunk pauses.
      try {
        await persistProgress()
      } catch (error) {
        return { ...result, error: errorMessage(error), hasMore: true }
      }

      const current = await this.reports.getWorkerBatch(batchId)
      return {
        ...result,
        status: current?.status ?? null,
        hasMore: true,
      }
    } catch (error) {
      return {
        ...result,
        error: errorMessage(error),
        hasMore: true,
      }
    } finally {
      await this.leaseStore.release(leaseKey, this.ownerId)
    }
  }

  private async finalize(
    batch: ReportBatchDetail,
    actor: ReportActor,
    audit: ReportAuditContext,
    auditActor: string | null,
    generatedCount: number,
    skippedCount: number,
    failedCount: number,
    deadline: InvocationDeadline,
  ): Promise<{
    completed: boolean
    hasMore: boolean
    released: boolean
    status: ReportBatchRecord['status']
    error: string | null
  }> {
    if (this.clock().getTime() >= deadline.workDeadlineAt) {
      return {
        completed: false,
        hasMore: true,
        released: false,
        status: batch.status,
        error: null,
      }
    }

    const leaseKey = reportBatchLeaseKey(batch.id)
    const renewed = await this.leaseStore.renew(
      leaseKey,
      this.ownerId,
      this.leaseTtlMs,
    )

    if (!renewed) {
      return {
        completed: false,
        hasMore: true,
        released: false,
        status: batch.status,
        error: 'Report batch lease lost',
      }
    }

    const completed = await this.reports.completeWorkerBatch(
      actor,
      batch.id,
      audit,
      { generatedCount, skippedCount, failedCount },
    )

    let released = false
    let releaseError: string | null = null

    if (
      completed.status === 'COMPLETED' &&
      completed.releaseStatus === 'APPROVED' &&
      this.releases
    ) {
      try {
        await this.releases.autoRelease(batch.id, {
          actorUserId: auditActor,
          actorMembershipId: null,
          actorRole: 'SYSTEM_REPORT_WORKER',
          ipAddress: null,
          userAgent: null,
        })
        released = true
      } catch (error) {
        releaseError =
          error instanceof ReportWorkerDeferredError
            ? null
            : errorMessage(error)
      }
    }

    return {
      completed: true,
      hasMore: false,
      released,
      status: completed.status,
      error: releaseError,
    }
  }

  private workerActor(schoolId: string): ReportActor {
    return {
      schoolId,
      userId: '',
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN',
    }
  }

  private workerAudit(actorUserId: string | null): ReportAuditContext {
    return {
      actorUserId,
      actorMembershipId: null,
      ipAddress: null,
      userAgent: null,
    }
  }
}
