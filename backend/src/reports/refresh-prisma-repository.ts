import type { Prisma } from '../generated/prisma/client.js'
import { getPrismaClient } from '../lib/prisma.js'
import type {
  CreateReportRefreshTaskInput,
  ReportRefreshStatus,
  ReportRefreshTaskRecord,
  ReportRefreshTaskRepository,
} from './refresh-repository.js'

function mapTask(row: {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string
  reportCardId: string
  batchId: string | null
  reason: string
  dedupeKey: string
  sourceFingerprint: string
  previousVersion: number | null
  newVersion: number | null
  status: string
  attempts: number
  lastError: string | null
  leaseOwner: string | null
  leaseExpiresAt: Date | null
  nextAttemptAt: Date | null
  permanentFailure: boolean
  requestedAt: Date
  startedAt: Date | null
  completedAt: Date | null
  updatedAt: Date
}): ReportRefreshTaskRecord {
  return {
    id: row.id,
    schoolId: row.schoolId,
    academicYearId: row.academicYearId,
    academicTermId: row.academicTermId,
    classId: row.classId,
    pupilId: row.pupilId,
    reportCardId: row.reportCardId,
    batchId: row.batchId,
    reason: row.reason,
    dedupeKey: row.dedupeKey,
    sourceFingerprint: row.sourceFingerprint,
    previousVersion: row.previousVersion,
    newVersion: row.newVersion,
    status: row.status as ReportRefreshStatus,
    attempts: row.attempts,
    lastError: row.lastError,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: row.leaseExpiresAt,
    nextAttemptAt: row.nextAttemptAt,
    permanentFailure: row.permanentFailure,
    requestedAt: row.requestedAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    updatedAt: row.updatedAt,
  }
}

function runnableWhere(
  now: Date,
  maxAttempts: number,
): Prisma.ReportRefreshTaskWhereInput {
  return {
    AND: [
      {
        OR: [
          { status: { in: ['PENDING', 'QUEUED'] } },
          {
            status: 'FAILED',
            permanentFailure: false,
            attempts: { lt: maxAttempts },
            AND: [
              {
                OR: [
                  { lastError: null },
                  {
                    NOT: {
                      lastError: { startsWith: 'AWAITING_ACCEPTANCE' },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        OR: [
          { nextAttemptAt: null },
          { nextAttemptAt: { lte: now } },
        ],
      },
    ],
  }
}

function expiredLeaseWhere(now: Date): Prisma.ReportRefreshTaskWhereInput {
  return {
    status: 'RUNNING',
    OR: [
      { leaseExpiresAt: null },
      { leaseExpiresAt: { lte: now } },
    ],
  }
}

export function createPrismaReportRefreshTaskRepository(): ReportRefreshTaskRepository {
  return {
    async createOrGet(input: CreateReportRefreshTaskInput) {
      const prisma = getPrismaClient()
      const existing = await prisma.reportRefreshTask.findUnique({
        where: { dedupeKey: input.dedupeKey },
      })

      if (existing) {
        return { task: mapTask(existing), created: false }
      }

      try {
        const row = await prisma.reportRefreshTask.create({
          data: {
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
            status: input.status ?? 'PENDING',
            lastError: input.lastError ?? null,
            requestedAt: input.now,
          },
        })
        return { task: mapTask(row), created: true }
      } catch {
        // Concurrent insertion of the same dedupe key: return the winner.
        const raced = await prisma.reportRefreshTask.findUnique({
          where: { dedupeKey: input.dedupeKey },
        })
        if (raced) {
          return { task: mapTask(raced), created: false }
        }
        throw new Error('Could not persist report refresh task')
      }
    },

    async findById(id) {
      const row = await getPrismaClient().reportRefreshTask.findUnique({
        where: { id },
      })
      return row ? mapTask(row) : null
    },

    async findByDedupeKey(dedupeKey) {
      const row = await getPrismaClient().reportRefreshTask.findUnique({
        where: { dedupeKey },
      })
      return row ? mapTask(row) : null
    },

    async recoverExpiredLeases(now, maxAttempts) {
      const prisma = getPrismaClient()
      return prisma.$transaction(async (tx) => {
        const exhausted = await tx.reportRefreshTask.updateMany({
          where: {
            ...expiredLeaseWhere(now),
            attempts: { gte: maxAttempts },
          },
          data: {
            status: 'FAILED',
            permanentFailure: true,
            lastError:
              'LEASE_EXPIRED: worker stopped after the maximum number of attempts',
            leaseOwner: null,
            leaseExpiresAt: null,
            nextAttemptAt: null,
            completedAt: now,
          },
        })

        const recovered = await tx.reportRefreshTask.updateMany({
          where: {
            ...expiredLeaseWhere(now),
            attempts: { lt: maxAttempts },
          },
          data: {
            status: 'PENDING',
            permanentFailure: false,
            lastError: 'LEASE_EXPIRED: previous worker lease expired',
            leaseOwner: null,
            leaseExpiresAt: null,
            nextAttemptAt: null,
            completedAt: null,
          },
        })

        return { recovered: recovered.count, exhausted: exhausted.count }
      })
    },

    async listRunnable(now, limit, maxAttempts) {
      const rows = await getPrismaClient().reportRefreshTask.findMany({
        where: runnableWhere(now, maxAttempts),
        orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
        take: Math.max(1, Math.min(limit, 100)),
      })
      return rows.map(mapTask)
    },

    async claim(id, input) {
      const prisma = getPrismaClient()
      const leaseOwner = input.owner ?? 'report-refresh-worker'
      const leaseExpiresAt = new Date(
        input.now.getTime() + Math.max(1_000, input.leaseTtlMs ?? 60_000),
      )

      return prisma.$transaction(async (tx) => {
        const changed = await tx.reportRefreshTask.updateMany({
          where: {
            AND: [{ id }, runnableWhere(input.now, input.maxAttempts)],
          },
          data: {
            status: 'RUNNING',
            attempts: { increment: 1 },
            startedAt: input.now,
            completedAt: null,
            lastError: null,
            permanentFailure: false,
            nextAttemptAt: null,
            leaseOwner,
            leaseExpiresAt,
          },
        })

        if (changed.count === 0) {
          return null
        }

        const row = await tx.reportRefreshTask.findUnique({ where: { id } })
        return row ? mapTask(row) : null
      })
    },

    async update(id, patch, leaseOwner) {
      const data: Prisma.ReportRefreshTaskUpdateManyMutationInput = {}

      if (patch.status !== undefined) data.status = patch.status
      if (patch.batchId !== undefined) data.batchId = patch.batchId
      if (patch.newVersion !== undefined) data.newVersion = patch.newVersion
      if (patch.attempts !== undefined) data.attempts = patch.attempts
      if (patch.lastError !== undefined) data.lastError = patch.lastError
      if (patch.startedAt !== undefined) data.startedAt = patch.startedAt
      if (patch.completedAt !== undefined) data.completedAt = patch.completedAt
      if (patch.leaseOwner !== undefined) data.leaseOwner = patch.leaseOwner
      if (patch.leaseExpiresAt !== undefined) {
        data.leaseExpiresAt = patch.leaseExpiresAt
      }
      if (patch.nextAttemptAt !== undefined) {
        data.nextAttemptAt = patch.nextAttemptAt
      }
      if (patch.permanentFailure !== undefined) {
        data.permanentFailure = patch.permanentFailure
      }

      const prisma = getPrismaClient()

      if (Object.keys(data).length > 0) {
        const result = await prisma.reportRefreshTask.updateMany({
          where: {
            id,
            ...(leaseOwner !== undefined ? { leaseOwner } : {}),
          },
          data,
        })
        if (result.count === 0) {
          return null
        }
      }

      const row = await prisma.reportRefreshTask.findUnique({ where: { id } })
      return row ? mapTask(row) : null
    },

    async supersedeActive(input) {
      const prisma = getPrismaClient()
      const where: Prisma.ReportRefreshTaskWhereInput = {
        reportCardId: input.reportCardId,
        OR: [
          { status: { in: ['PENDING', 'QUEUED', 'RUNNING'] } },
          { status: 'FAILED', permanentFailure: false },
        ],
        ...(input.keepDedupeKey
          ? { dedupeKey: { not: input.keepDedupeKey } }
          : {}),
      }
      const result = await prisma.reportRefreshTask.updateMany({
        where,
        data: {
          status: 'SUPERSEDED',
          completedAt: input.now,
          nextAttemptAt: null,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      })
      return result.count
    },

    async list(input) {
      const rows = await getPrismaClient().reportRefreshTask.findMany({
        where: {
          ...(input.schoolId ? { schoolId: input.schoolId } : {}),
          ...(input.academicTermId
            ? { academicTermId: input.academicTermId }
            : {}),
          ...(input.reportCardId
            ? { reportCardId: input.reportCardId }
            : {}),
          ...(input.statuses ? { status: { in: input.statuses } } : {}),
        },
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        take: Math.max(1, Math.min(input.limit ?? 100, 500)),
      })
      return rows.map(mapTask)
    },
  }
}
