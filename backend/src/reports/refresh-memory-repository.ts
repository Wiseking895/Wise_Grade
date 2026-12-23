import type {
  CreateReportRefreshTaskInput,
  ReportRefreshStatus,
  ReportRefreshTaskPatch,
  ReportRefreshTaskRecord,
  ReportRefreshTaskRepository,
} from './refresh-repository.js'
import { randomUUID } from 'node:crypto'

function clone(task: ReportRefreshTaskRecord): ReportRefreshTaskRecord {
  return { ...task }
}

function isAwaitingAcceptance(task: ReportRefreshTaskRecord): boolean {
  return (
    task.status === 'FAILED' &&
    (task.lastError ?? '').startsWith('AWAITING_ACCEPTANCE')
  )
}

function isDue(task: ReportRefreshTaskRecord, now: Date): boolean {
  return task.nextAttemptAt === null || task.nextAttemptAt.getTime() <= now.getTime()
}

function isRunnable(
  task: ReportRefreshTaskRecord,
  maxAttempts: number,
  now: Date,
): boolean {
  if (task.status === 'PENDING' || task.status === 'QUEUED') {
    return isDue(task, now)
  }

  return (
    task.status === 'FAILED' &&
    !task.permanentFailure &&
    !isAwaitingAcceptance(task) &&
    task.attempts < maxAttempts &&
    isDue(task, now)
  )
}

/**
 * In-memory stale-refresh task repository used by credential-free tests and
 * memory-mode runtimes. Mirrors the Prisma contract.
 */
export function createMemoryReportRefreshTaskRepository(
  clock: () => Date = () => new Date(),
): ReportRefreshTaskRepository {
  const tasks = new Map<string, ReportRefreshTaskRecord>()

  return {
    async createOrGet(input: CreateReportRefreshTaskInput) {
      const existing = [...tasks.values()].find(
        (task) => task.dedupeKey === input.dedupeKey,
      )

      if (existing) {
        return { task: clone(existing), created: false }
      }

      const now = input.now
      const task: ReportRefreshTaskRecord = {
        id: input.id,
        schoolId: input.schoolId,
        academicYearId: input.academicYearId,
        academicTermId: input.academicTermId,
        classId: input.classId,
        pupilId: input.pupilId,
        reportCardId: input.reportCardId,
        batchId: input.batchId,
        reason: input.reason,
        dedupeKey: input.dedupeKey,
        sourceFingerprint: input.sourceFingerprint,
        previousVersion: input.previousVersion,
        newVersion: null,
        status: input.status ?? 'PENDING',
        attempts: 0,
        lastError: input.lastError ?? null,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextAttemptAt: null,
        permanentFailure: false,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      }
      tasks.set(task.id, task)
      return { task: clone(task), created: true }
    },

    async findById(id) {
      const task = tasks.get(id)
      return task ? clone(task) : null
    },

    async findByDedupeKey(dedupeKey) {
      const task = [...tasks.values()].find(
        (item) => item.dedupeKey === dedupeKey,
      )
      return task ? clone(task) : null
    },

    async recoverExpiredLeases(now, maxAttempts) {
      let recovered = 0
      let exhausted = 0

      for (const task of tasks.values()) {
        if (task.status !== 'RUNNING') continue
        if (
          task.leaseExpiresAt !== null &&
          task.leaseExpiresAt.getTime() > now.getTime()
        ) {
          continue
        }

        task.leaseOwner = null
        task.leaseExpiresAt = null
        task.updatedAt = now

        if (task.attempts >= maxAttempts) {
          task.status = 'FAILED'
          task.permanentFailure = true
          task.lastError =
            'LEASE_EXPIRED: worker stopped after the maximum number of attempts'
          task.nextAttemptAt = null
          task.completedAt = now
          exhausted += 1
        } else {
          task.status = 'PENDING'
          task.permanentFailure = false
          task.lastError = 'LEASE_EXPIRED: previous worker lease expired'
          task.nextAttemptAt = null
          task.completedAt = null
          recovered += 1
        }
      }

      return { recovered, exhausted }
    },

    async listRunnable(now, limit, maxAttempts) {
      return [...tasks.values()]
        .filter((task) => isRunnable(task, maxAttempts, now))
        .sort((a, b) => {
          const timeDiff = a.requestedAt.getTime() - b.requestedAt.getTime()
          return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id)
        })
        .slice(0, Math.max(1, Math.min(limit, 100)))
        .map(clone)
    },

    async claim(id, input) {
      const task = tasks.get(id)

      if (!task || !isRunnable(task, input.maxAttempts, input.now)) {
        return null
      }

      task.status = 'RUNNING'
      task.attempts += 1
      task.startedAt = input.now
      task.completedAt = null
      task.lastError = null
      task.permanentFailure = false
      task.nextAttemptAt = null
      task.leaseOwner = input.owner ?? 'report-refresh-worker'
      task.leaseExpiresAt = new Date(
        input.now.getTime() + Math.max(1_000, input.leaseTtlMs ?? 60_000),
      )
      task.updatedAt = input.now
      return clone(task)
    },

    async update(id, patch: ReportRefreshTaskPatch, leaseOwner?: string) {
      const task = tasks.get(id)

      if (!task) {
        return null
      }

      if (leaseOwner !== undefined && task.leaseOwner !== leaseOwner) {
        return null
      }

      Object.assign(task, patch)
      task.updatedAt = patch.completedAt ?? clock()
      return clone(task)
    },

    async supersedeActive(input) {
      let count = 0

      for (const task of tasks.values()) {
        if (
          task.reportCardId === input.reportCardId &&
          task.dedupeKey !== input.keepDedupeKey &&
          (['PENDING', 'QUEUED', 'RUNNING'].includes(task.status) ||
            (task.status === 'FAILED' && !task.permanentFailure))
        ) {
          task.status = 'SUPERSEDED'
          task.completedAt = input.now
          task.nextAttemptAt = null
          task.leaseOwner = null
          task.leaseExpiresAt = null
          task.updatedAt = input.now
          count += 1
        }
      }

      return count
    },

    async list(input) {
      const statuses = input.statuses ? new Set(input.statuses) : null
      return [...tasks.values()]
        .filter(
          (task) =>
            (!input.schoolId || task.schoolId === input.schoolId) &&
            (!input.academicTermId ||
              task.academicTermId === input.academicTermId) &&
            (!input.reportCardId ||
              task.reportCardId === input.reportCardId) &&
            (!statuses || statuses.has(task.status)),
        )
        .sort(
          (a, b) =>
            b.requestedAt.getTime() - a.requestedAt.getTime() ||
            b.id.localeCompare(a.id),
        )
        .slice(0, Math.max(1, Math.min(input.limit ?? 100, 500)))
        .map(clone)
    },
  }
}

export function createMemoryRefreshTaskId(): string {
  return randomUUID()
}

export type { ReportRefreshStatus }
