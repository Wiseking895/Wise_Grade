import type { Prisma } from '../generated/prisma/client.js'
import { getPrismaClient } from '../lib/prisma.js'
import type {
  CreatePrinterArchiveJobInput,
  PrinterArchiveJobPatch,
  PrinterArchiveJobRecord,
  PrinterArchiveJobType,
  PrinterArchiveManifest,
  PrinterArchiveRepository,
  PrinterArchiveRequesterKind,
  PrinterArchiveScopeInput,
  PrinterArchiveStatus,
} from './archive-repository.js'

const ACTIVE_STATUSES: PrinterArchiveStatus[] = [
  'PREPARING',
  'COLLECTING',
  'COMPRESSING',
  'READY',
  'DOWNLOADING',
]

const RUNNABLE_STATUSES: PrinterArchiveStatus[] = [
  'PREPARING',
  'COLLECTING',
  'COMPRESSING',
]

function manifestFromJson(value: unknown): PrinterArchiveManifest {
  if (!value || typeof value !== 'object') {
    return { entries: [], excluded: [] }
  }

  const record = value as Record<string, unknown>
  const assembly = record.assembly
  const progress = record.progress

  return {
    entries: Array.isArray(record.entries)
      ? (record.entries as PrinterArchiveManifest['entries'])
      : [],
    excluded: Array.isArray(record.excluded)
      ? (record.excluded as PrinterArchiveManifest['excluded'])
      : [],
    ...(assembly && typeof assembly === 'object'
      ? { assembly: assembly as PrinterArchiveManifest['assembly'] }
      : {}),
    ...(progress && typeof progress === 'object'
      ? { progress: progress as PrinterArchiveManifest['progress'] }
      : {}),
  }
}

function mapJob(row: {
  id: string
  schoolId: string
  grantId: string | null
  sessionId: string | null
  jobType: string
  requesterKind: string
  requesterUserId: string | null
  requesterMembershipId: string | null
  academicYearId: string
  academicTermId: string
  classId: string | null
  scopeKey: string
  status: string
  versionSetHash: string
  manifest: unknown
  fileName: string
  totalEntries: number
  completedEntries: number
  totalBytes: number
  completedBytes: number
  includedCount: number
  excludedCount: number
  checksum: string | null
  byteSize: number | null
  objectKey: string | null
  centralKey: string | null
  error: string | null
  errorCategory: string | null
  failureCount: number
  nextAttemptAt: Date | null
  attempts: number
  downloadTokenHash: string | null
  downloadExpiresAt: Date | null
  workerLeaseUntil: Date | null
  workerOwner: string | null
  expiresAt: Date
  startedAt: Date | null
  completedAt: Date | null
  createdAt: Date
  updatedAt: Date
}): PrinterArchiveJobRecord {
  return {
    id: row.id,
    schoolId: row.schoolId,
    grantId: row.grantId,
    sessionId: row.sessionId,
    jobType: row.jobType as PrinterArchiveJobType,
    requesterKind: row.requesterKind as PrinterArchiveRequesterKind,
    requesterUserId: row.requesterUserId,
    requesterMembershipId: row.requesterMembershipId,
    academicYearId: row.academicYearId,
    academicTermId: row.academicTermId,
    classId: row.classId,
    scopeKey: row.scopeKey,
    status: row.status as PrinterArchiveStatus,
    versionSetHash: row.versionSetHash,
    manifest: manifestFromJson(row.manifest),
    fileName: row.fileName,
    totalEntries: row.totalEntries,
    completedEntries: row.completedEntries,
    totalBytes: row.totalBytes,
    completedBytes: row.completedBytes,
    includedCount: row.includedCount,
    excludedCount: row.excludedCount,
    checksum: row.checksum,
    byteSize: row.byteSize,
    objectKey: row.objectKey,
    centralKey: row.centralKey,
    error: row.error,
    errorCategory: row.errorCategory,
    failureCount: row.failureCount,
    nextAttemptAt: row.nextAttemptAt,
    attempts: row.attempts,
    downloadTokenHash: row.downloadTokenHash,
    downloadExpiresAt: row.downloadExpiresAt,
    workerLeaseUntil: row.workerLeaseUntil,
    workerOwner: row.workerOwner,
    expiresAt: row.expiresAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function patchData(
  patch: PrinterArchiveJobPatch,
): Prisma.PrinterArchiveJobUpdateManyMutationInput {
  const data: Prisma.PrinterArchiveJobUpdateManyMutationInput = {}

  if (patch.status !== undefined) data.status = patch.status
  if (patch.manifest !== undefined) {
    data.manifest = patch.manifest as unknown as Prisma.InputJsonValue
  }
  if (patch.completedEntries !== undefined) {
    data.completedEntries = patch.completedEntries
  }
  if (patch.completedBytes !== undefined) {
    data.completedBytes = patch.completedBytes
  }
  if (patch.totalEntries !== undefined) data.totalEntries = patch.totalEntries
  if (patch.totalBytes !== undefined) data.totalBytes = patch.totalBytes
  if (patch.includedCount !== undefined) data.includedCount = patch.includedCount
  if (patch.excludedCount !== undefined) data.excludedCount = patch.excludedCount
  if (patch.checksum !== undefined) data.checksum = patch.checksum
  if (patch.byteSize !== undefined) data.byteSize = patch.byteSize
  if (patch.objectKey !== undefined) data.objectKey = patch.objectKey
  if (patch.centralKey !== undefined) data.centralKey = patch.centralKey
  if (patch.error !== undefined) data.error = patch.error
  if (patch.errorCategory !== undefined) data.errorCategory = patch.errorCategory
  if (patch.failureCount !== undefined) data.failureCount = patch.failureCount
  if (patch.nextAttemptAt !== undefined) data.nextAttemptAt = patch.nextAttemptAt
  if (patch.attempts !== undefined) data.attempts = patch.attempts
  if (patch.downloadTokenHash !== undefined) {
    data.downloadTokenHash = patch.downloadTokenHash
  }
  if (patch.downloadExpiresAt !== undefined) {
    data.downloadExpiresAt = patch.downloadExpiresAt
  }
  if (patch.workerLeaseUntil !== undefined) {
    data.workerLeaseUntil = patch.workerLeaseUntil
  }
  if (patch.workerOwner !== undefined) data.workerOwner = patch.workerOwner
  if (patch.startedAt !== undefined) data.startedAt = patch.startedAt
  if (patch.completedAt !== undefined) data.completedAt = patch.completedAt

  return data
}

/**
 * Builds the requester/scope predicate used for dedupe and version supersede.
 * Missing requester identity returns `null` so a query can never accidentally
 * widen to every grant or administrator in the school.
 */
function scopeWhere(
  input: PrinterArchiveScopeInput,
): Prisma.PrinterArchiveJobWhereInput | null {
  const requesterKind = input.requesterKind ?? 'PRINTER_GRANT'
  const jobType = input.jobType ?? 'BULK_ZIP_DOWNLOAD'

  if (requesterKind === 'SCHOOL_ADMIN') {
    if (!input.requesterUserId) {
      return null
    }

    return {
      schoolId: input.schoolId,
      requesterKind,
      requesterUserId: input.requesterUserId,
      scopeKey: input.scopeKey,
      jobType,
    }
  }

  if (!input.grantId) {
    return null
  }

  return {
    schoolId: input.schoolId,
    requesterKind,
    grantId: input.grantId,
    scopeKey: input.scopeKey,
    jobType,
  }
}

export function createPrismaPrinterArchiveRepository(): PrinterArchiveRepository {
  return {
    async create(input: CreatePrinterArchiveJobInput) {
      const requesterKind = input.requesterKind ?? 'PRINTER_GRANT'
      const jobType = input.jobType ?? 'BULK_ZIP_DOWNLOAD'

      try {
        const row = await getPrismaClient().printerArchiveJob.create({
          data: {
            id: input.id,
            schoolId: input.schoolId,
            grantId: input.grantId,
            sessionId: input.sessionId,
            jobType,
            requesterKind,
            requesterUserId: input.requesterUserId ?? null,
            requesterMembershipId: input.requesterMembershipId ?? null,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
            classId: input.classId,
            scopeKey: input.scopeKey,
            versionSetHash: input.versionSetHash,
            manifest: input.manifest as unknown as Prisma.InputJsonValue,
            fileName: input.fileName,
            totalEntries: input.totalEntries,
            includedCount: input.includedCount,
            excludedCount: input.excludedCount,
            expiresAt: input.expiresAt,
          },
        })

        return mapJob(row)
      } catch (error) {
        // The partial unique index on active jobs is the cross-instance guard
        // against duplicate concurrent jobs for the same version set.
        if ((error as { code?: string }).code === 'P2002') {
          const where = scopeWhere({
            schoolId: input.schoolId,
            grantId: input.grantId,
            requesterKind,
            requesterUserId: input.requesterUserId,
            scopeKey: input.scopeKey,
            jobType,
            now: new Date(),
          })
          const reusable = where
            ? await getPrismaClient().printerArchiveJob.findFirst({
                where: {
                  ...where,
                  versionSetHash: input.versionSetHash,
                  status: { in: ACTIVE_STATUSES },
                  expiresAt: { gt: new Date() },
                },
                orderBy: { createdAt: 'desc' },
              })
            : null

          if (reusable) {
            return mapJob(reusable)
          }
        }

        throw error
      }
    },

    async find(jobId) {
      const row = await getPrismaClient().printerArchiveJob.findUnique({
        where: { id: jobId },
      })
      return row ? mapJob(row) : null
    },

    async findReusable(input) {
      const where = scopeWhere(input)

      if (!where) {
        return null
      }

      const row = await getPrismaClient().printerArchiveJob.findFirst({
        where: {
          ...where,
          versionSetHash: input.versionSetHash,
          status: { in: ACTIVE_STATUSES },
          expiresAt: { gt: input.now },
        },
        orderBy: { createdAt: 'desc' },
      })
      return row ? mapJob(row) : null
    },

    async expireOtherVersions(input) {
      const where = scopeWhere(input)

      if (!where) {
        return []
      }

      const prisma = getPrismaClient()
      const rows = await prisma.printerArchiveJob.findMany({
        where: {
          ...where,
          versionSetHash: { not: input.keepVersionSetHash },
          status: { in: ACTIVE_STATUSES },
        },
      })

      if (rows.length === 0) {
        return []
      }

      const now = input.now
      await prisma.printerArchiveJob.updateMany({
        where: { id: { in: rows.map((row) => row.id) } },
        data: { status: 'EXPIRED', updatedAt: now },
      })

      return rows.map((row) =>
        mapJob({ ...row, status: 'EXPIRED', updatedAt: now }),
      )
    },

    async findByDownloadTokenHash(tokenHash) {
      const row = await getPrismaClient().printerArchiveJob.findFirst({
        where: { downloadTokenHash: tokenHash },
      })
      return row ? mapJob(row) : null
    },

    async claim(jobId, input) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        const claimed = await tx.printerArchiveJob.updateMany({
          where: {
            id: jobId,
            status: { in: RUNNABLE_STATUSES },
            AND: [
              {
                OR: [
                  { workerLeaseUntil: null },
                  { workerLeaseUntil: { lt: input.now } },
                ],
              },
              {
                OR: [
                  { nextAttemptAt: null },
                  { nextAttemptAt: { lte: input.now } },
                ],
              },
            ],
          },
          data: {
            workerOwner: input.owner,
            workerLeaseUntil: input.leaseUntil,
            attempts: { increment: 1 },
          },
        })

        if (claimed.count === 0) {
          return null
        }

        const row = await tx.printerArchiveJob.findUnique({
          where: { id: jobId },
        })
        return row ? mapJob(row) : null
      })
    },

    async update(jobId, patch) {
      const prisma = getPrismaClient()
      const data = patchData(patch)

      if (Object.keys(data).length > 0) {
        await prisma.printerArchiveJob.updateMany({
          where: { id: jobId },
          data,
        })
      }

      const row = await prisma.printerArchiveJob.findUnique({
        where: { id: jobId },
      })
      return row ? mapJob(row) : null
    },

    async renewLease(jobId, input) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        const renewed = await tx.printerArchiveJob.updateMany({
          where: {
            id: jobId,
            status: { in: RUNNABLE_STATUSES },
            workerOwner: input.owner,
            workerLeaseUntil: { gte: input.now },
          },
          data: { workerLeaseUntil: input.leaseUntil },
        })

        if (renewed.count === 0) {
          return null
        }

        const row = await tx.printerArchiveJob.findUnique({
          where: { id: jobId },
        })
        return row ? mapJob(row) : null
      })
    },

    async updateOwned(jobId, input, patch) {
      const prisma = getPrismaClient()
      const data = patchData(patch)
      const updated = await prisma.printerArchiveJob.updateMany({
        where: {
          id: jobId,
          status: { in: RUNNABLE_STATUSES },
          workerOwner: input.owner,
          workerLeaseUntil: { gte: input.now },
        },
        data,
      })

      if (updated.count === 0) {
        return null
      }

      const row = await prisma.printerArchiveJob.findUnique({
        where: { id: jobId },
      })
      return row ? mapJob(row) : null
    },

    async listRunnable(now, limit) {
      const rows = await getPrismaClient().printerArchiveJob.findMany({
        where: {
          status: { in: RUNNABLE_STATUSES },
          AND: [
            {
              OR: [
                { workerLeaseUntil: { lt: now } },
                { workerLeaseUntil: null },
              ],
            },
            {
              OR: [
                { nextAttemptAt: null },
                { nextAttemptAt: { lte: now } },
              ],
            },
          ],
          expiresAt: { gt: now },
        },
        orderBy: { createdAt: 'asc' },
        take: Math.max(1, Math.min(limit, 20)),
      })
      return rows.map(mapJob)
    },

    async listExpired(now, limit) {
      const rows = await getPrismaClient().printerArchiveJob.findMany({
        where: {
          expiresAt: { lte: now },
          status: { not: 'EXPIRED' },
        },
        orderBy: { expiresAt: 'asc' },
        take: Math.max(1, Math.min(limit, 50)),
      })
      return rows.map(mapJob)
    },

    async remove(jobId) {
      await getPrismaClient().printerArchiveJob.deleteMany({
        where: { id: jobId },
      })
    },
  }
}
