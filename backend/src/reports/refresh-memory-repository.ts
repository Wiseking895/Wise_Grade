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

function isRunnable(task: ReportRefreshTaskRecord, maxAttempts: number): boolean {
  if (task.status === 'PENDING' || task.status === 'QUEUED') {
    return true
  }

  return (
    task.status === 'FAILED' &&
    task.attempts < maxAttempts &&
    !(task.lastError ?? '').startsWith('AWAITING_ACCEPTANCE')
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

    async listRunnable(_now, limit, maxAttempts) {
      return [...tasks.values()]
        .filter((task) => isRunnable(task, maxAttempts))
        .sort((a, b) => {
          const timeDiff = a.requestedAt.getTime() - b.requestedAt.getTime()
          return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id)
        })
        .slice(0, Math.max(1, Math.min(limit, 100)))
        .map(clone)
    },

    async claim(id, input) {
      const task = tasks.get(id)

      if (!task || !isRunnable(task, input.maxAttempts)) {
        return null
      }

      task.status = 'RUNNING'
      task.attempts += 1
      task.startedAt = input.now
      task.updatedAt = clock()
      return clone(task)
    },

    async update(id, patch: ReportRefreshTaskPatch) {
      const task = tasks.get(id)

      if (!task) {
        return null
      }

      Object.assign(task, patch)
      task.updatedAt = clock()
      return clone(task)
    },

    async supersedeActive(input) {
      let count = 0

      for (const task of tasks.values()) {
        if (
          task.reportCardId === input.reportCardId &&
          task.dedupeKey !== input.keepDedupeKey &&
          (['PENDING', 'QUEUED', 'RUNNING'].includes(task.status) ||
            (task.status === 'FAILED' &&
              (task.lastError ?? '').startsWith('AWAITING_ACCEPTANCE')))
        ) {
          task.status = 'SUPERSEDED'
          task.completedAt = input.now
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
