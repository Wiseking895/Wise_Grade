import type {
  PrinterArchiveJobPatch,
  PrinterArchiveJobRecord,
  PrinterArchiveManifest,
  PrinterArchiveRepository,
  PrinterArchiveScopeInput,
} from './archive-repository.js'

const ACTIVE_STATUSES = [
  'PREPARING',
  'COLLECTING',
  'COMPRESSING',
  'READY',
  'DOWNLOADING',
] as const

const RUNNABLE_STATUSES = ['PREPARING', 'COLLECTING', 'COMPRESSING'] as const

function clone(job: PrinterArchiveJobRecord): PrinterArchiveJobRecord {
  return {
    ...job,
    manifest: {
      entries: job.manifest.entries.map((entry) => ({ ...entry })),
      excluded: job.manifest.excluded.map((entry) => ({ ...entry })),
      ...(job.manifest.assembly
        ? { assembly: { ...job.manifest.assembly } }
        : {}),
      ...(job.manifest.progress
        ? { progress: { ...job.manifest.progress } }
        : {}),
    },
  }
}

function applyManifest(
  manifest: PrinterArchiveManifest,
): PrinterArchiveManifest {
  return {
    entries: manifest.entries.map((entry) => ({ ...entry })),
    excluded: manifest.excluded.map((entry) => ({ ...entry })),
    ...(manifest.assembly ? { assembly: { ...manifest.assembly } } : {}),
    ...(manifest.progress ? { progress: { ...manifest.progress } } : {}),
  }
}

function applyPatch(
  job: PrinterArchiveJobRecord,
  patch: PrinterArchiveJobPatch,
  now: Date,
): void {
  if (patch.manifest !== undefined) {
    job.manifest = applyManifest(patch.manifest)
  }

  const { manifest: _manifest, ...rest } = patch
  Object.assign(job, rest)
  job.updatedAt = now
}

function scopeMatches(
  job: PrinterArchiveJobRecord,
  input: PrinterArchiveScopeInput,
): boolean {
  const requesterKind = input.requesterKind ?? 'PRINTER_GRANT'
  const jobType = input.jobType ?? 'BULK_ZIP_DOWNLOAD'

  if (
    job.schoolId !== input.schoolId ||
    job.scopeKey !== input.scopeKey ||
    job.jobType !== jobType ||
    job.requesterKind !== requesterKind
  ) {
    return false
  }

  if (requesterKind === 'SCHOOL_ADMIN') {
    return (
      input.requesterUserId != null &&
      job.requesterUserId === input.requesterUserId
    )
  }

  return input.grantId != null && job.grantId === input.grantId
}

/**
 * In-memory bulk job repository used by tests and explicit memory-mode
 * runtimes. Mirrors the Prisma contract, including lease claiming and
 * version-set scoping.
 */
export function createMemoryPrinterArchiveRepository(
  clock: () => Date = () => new Date(),
): PrinterArchiveRepository {
  const jobs = new Map<string, PrinterArchiveJobRecord>()

  return {
    async create(input) {
      const now = clock()
      const requesterKind = input.requesterKind ?? 'PRINTER_GRANT'
      const jobType = input.jobType ?? 'BULK_ZIP_DOWNLOAD'
      const active = [...jobs.values()].find(
        (existing) =>
          scopeMatches(existing, {
            schoolId: input.schoolId,
            grantId: input.grantId,
            requesterKind,
            requesterUserId: input.requesterUserId ?? null,
            scopeKey: input.scopeKey,
            jobType,
            now,
          }) &&
          existing.versionSetHash === input.versionSetHash &&
          (ACTIVE_STATUSES as readonly string[]).includes(existing.status) &&
          existing.expiresAt > now,
      )

      if (active) {
        return clone(active)
      }

      const job: PrinterArchiveJobRecord = {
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
        status: 'PREPARING',
        versionSetHash: input.versionSetHash,
        manifest: applyManifest(input.manifest),
        fileName: input.fileName,
        totalEntries: input.totalEntries,
        completedEntries: 0,
        totalBytes: 0,
        completedBytes: 0,
        includedCount: input.includedCount,
        excludedCount: input.excludedCount,
        checksum: null,
        byteSize: null,
        objectKey: null,
        centralKey: null,
        error: null,
        errorCategory: null,
        failureCount: 0,
        nextAttemptAt: null,
        attempts: 0,
        downloadTokenHash: null,
        downloadExpiresAt: null,
        workerLeaseUntil: null,
        workerOwner: null,
        expiresAt: input.expiresAt,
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
            scopeMatches(job, input) &&
            job.versionSetHash === input.versionSetHash &&
            (ACTIVE_STATUSES as readonly string[]).includes(job.status) &&
            job.expiresAt > input.now,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      return candidates[0] ? clone(candidates[0]) : null
    },

    async expireOtherVersions(input) {
      const changed: PrinterArchiveJobRecord[] = []

      for (const job of jobs.values()) {
        if (
          scopeMatches(job, input) &&
          job.versionSetHash !== input.keepVersionSetHash &&
          (ACTIVE_STATUSES as readonly string[]).includes(job.status)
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
        !(RUNNABLE_STATUSES as readonly string[]).includes(job.status) ||
        (job.workerLeaseUntil !== null && job.workerLeaseUntil >= input.now) ||
        (job.nextAttemptAt !== null && job.nextAttemptAt > input.now)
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

      applyPatch(job, patch, clock())
      return clone(job)
    },

    async renewLease(jobId, input) {
      const job = jobs.get(jobId)

      if (
        !job ||
        !(RUNNABLE_STATUSES as readonly string[]).includes(job.status) ||
        job.workerOwner !== input.owner ||
        job.workerLeaseUntil === null ||
        job.workerLeaseUntil < input.now
      ) {
        return null
      }

      job.workerLeaseUntil = input.leaseUntil
      job.updatedAt = input.now
      return clone(job)
    },

    async updateOwned(jobId, input, patch) {
      const job = jobs.get(jobId)

      if (
        !job ||
        !(RUNNABLE_STATUSES as readonly string[]).includes(job.status) ||
        job.workerOwner !== input.owner ||
        job.workerLeaseUntil === null ||
        job.workerLeaseUntil < input.now
      ) {
        return null
      }

      applyPatch(job, patch, input.now)
      return clone(job)
    },

    async listRunnable(now, limit) {
      return [...jobs.values()]
        .filter(
          (job) =>
            (RUNNABLE_STATUSES as readonly string[]).includes(job.status) &&
            (job.workerLeaseUntil === null || job.workerLeaseUntil < now) &&
            (job.nextAttemptAt === null || job.nextAttemptAt <= now) &&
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
