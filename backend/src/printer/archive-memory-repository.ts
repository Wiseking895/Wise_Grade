import type {
  PrinterArchiveJobPatch,
  PrinterArchiveJobRecord,
  PrinterArchiveRepository,
} from './archive-repository.js'

function clone(job: PrinterArchiveJobRecord): PrinterArchiveJobRecord {
  return {
    ...job,
    manifest: {
      entries: job.manifest.entries.map((entry) => ({ ...entry })),
      excluded: job.manifest.excluded.map((entry) => ({ ...entry })),
    },
  }
}

/**
 * In-memory archive job repository used by tests and explicit memory-mode
 * runtimes. Mirrors the Prisma contract, including lease claiming and
 * version-set scoping.
 */
export function createMemoryPrinterArchiveRepository(
  clock: () => Date = () => new Date(),
): PrinterArchiveRepository {
  const jobs = new Map<string, PrinterArchiveJobRecord>()

  return {
    async create(input) {
      const active = [...jobs.values()].find(
        (existing) =>
          existing.grantId === input.grantId &&
          existing.scopeKey === input.scopeKey &&
          existing.versionSetHash === input.versionSetHash &&
          ['PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING'].includes(
            existing.status,
          ),
      )

      if (active) {
        return clone(active)
      }

      const now = clock()
      const job: PrinterArchiveJobRecord = {
        ...input,
        manifest: {
          entries: input.manifest.entries.map((entry) => ({ ...entry })),
          excluded: input.manifest.excluded.map((entry) => ({ ...entry })),
        },
        status: 'PREPARING',
        completedEntries: 0,
        totalBytes: 0,
        completedBytes: 0,
        checksum: null,
        byteSize: null,
        objectKey: null,
        centralKey: null,
        error: null,
        attempts: 0,
        downloadTokenHash: null,
        downloadExpiresAt: null,
        workerLeaseUntil: null,
        workerOwner: null,
        startedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      }
      jobs.set(job.id, job)
      return clone(job)
    },

    async find(jobId) {
      const job = jobs.get(jobId)
      return job ? clone(job) : null
    },

    async findReusable(input) {
      const candidates = [...jobs.values()]
        .filter(
          (job) =>
            job.schoolId === input.schoolId &&
            job.grantId === input.grantId &&
            job.scopeKey === input.scopeKey &&
            job.versionSetHash === input.versionSetHash &&
            ['PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING'].includes(
              job.status,
            ) &&
            job.expiresAt > input.now,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      return candidates[0] ? clone(candidates[0]) : null
    },

    async expireOtherVersions(input) {
      const changed: PrinterArchiveJobRecord[] = []

      for (const job of jobs.values()) {
        if (
          job.schoolId === input.schoolId &&
          job.grantId === input.grantId &&
          job.scopeKey === input.scopeKey &&
          job.versionSetHash !== input.keepVersionSetHash &&
          ['PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING'].includes(
            job.status,
          )
        ) {
          job.status = 'EXPIRED'
          job.updatedAt = input.now
          changed.push(clone(job))
        }
      }

      return changed
    },

    async findByDownloadTokenHash(tokenHash) {
      const job = [...jobs.values()].find(
        (item) => item.downloadTokenHash === tokenHash,
      )
      return job ? clone(job) : null
    },

    async claim(jobId, input) {
      const job = jobs.get(jobId)

      if (
        !job ||
        !['PREPARING', 'COLLECTING', 'COMPRESSING'].includes(job.status) ||
        (job.workerLeaseUntil !== null && job.workerLeaseUntil >= input.now)
      ) {
        return null
      }

      job.workerOwner = input.owner
      job.workerLeaseUntil = input.leaseUntil
      job.attempts += 1
      job.updatedAt = input.now
      return clone(job)
    },

    async update(jobId, patch: PrinterArchiveJobPatch) {
      const job = jobs.get(jobId)

      if (!job) {
        return null
      }

      Object.assign(job, patch)
      job.updatedAt = clock()
      return clone(job)
    },

    async listRunnable(now, limit) {
      return [...jobs.values()]
        .filter(
          (job) =>
            ['PREPARING', 'COLLECTING', 'COMPRESSING'].includes(job.status) &&
            (job.workerLeaseUntil === null || job.workerLeaseUntil < now) &&
            job.expiresAt > now,
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, Math.max(1, Math.min(limit, 20)))
        .map(clone)
    },

    async listExpired(now, limit) {
      return [...jobs.values()]
        .filter((job) => job.expiresAt <= now && job.status !== 'EXPIRED')
        .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
        .slice(0, Math.max(1, Math.min(limit, 50)))
        .map(clone)
    },

    async remove(jobId) {
      jobs.delete(jobId)
    },
  }
}
