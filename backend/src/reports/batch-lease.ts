import { getPrismaClient } from '../lib/prisma.js'

/**
 * Cross-invocation ownership lease for report-generation batches.
 *
 * The lease reuses the existing `SchedulerLock` table so durable background
 * processing needs no schema migration. Each batch owns a separate row keyed
 * by `report-batch:<batchId>`. An expired lease is treated as free so a worker
 * that was terminated by the serverless runtime can be safely replaced.
 */
export interface BatchLeaseStore {
  /** Atomically takes the lease when it is free or expired. */
  acquire(key: string, owner: string, ttlMs: number): Promise<boolean>
  /** Extends a lease only while `owner` still holds an unexpired lease. */
  renew(key: string, owner: string, ttlMs: number): Promise<boolean>
  /** Deletes the lease only when `owner` still holds it. */
  release(key: string, owner: string): Promise<void>
  now(): Date
}

export const REPORT_BATCH_LEASE_PREFIX = 'report-batch:'

export function reportBatchLeaseKey(batchId: string): string {
  // Batch ids are UUIDs (36 chars); the prefix keeps the key under the 80-char
  // SchedulerLock.key column limit.
  return `${REPORT_BATCH_LEASE_PREFIX}${batchId}`
}

export function createPrismaBatchLeaseStore(options: {
  clock?: () => Date
} = {}): BatchLeaseStore {
  const clock = options.clock ?? (() => new Date())

  return {
    now: clock,

    async acquire(key, owner, ttlMs) {
      const now = clock()
      const expiresAt = new Date(now.getTime() + ttlMs)
      const rows = await getPrismaClient().$queryRaw<Array<{ key: string }>>`
        INSERT INTO "SchedulerLock" ("key", "lockedAt", "lockedBy", "expiresAt", "updatedAt")
        VALUES (${key}, ${now}, ${owner}, ${expiresAt}, ${now})
        ON CONFLICT ("key") DO UPDATE SET
          "lockedAt" = ${now},
          "lockedBy" = ${owner},
          "expiresAt" = ${expiresAt},
          "updatedAt" = ${now}
        WHERE "SchedulerLock"."lockedAt" IS NULL
          OR "SchedulerLock"."expiresAt" IS NULL
          OR "SchedulerLock"."expiresAt" <= ${now}
        RETURNING "key"
      `

      return rows.length === 1
    },

    async renew(key, owner, ttlMs) {
      const now = clock()
      const expiresAt = new Date(now.getTime() + ttlMs)

      return (
        (await getPrismaClient().$executeRaw`
          UPDATE "SchedulerLock"
          SET
            "expiresAt" = ${expiresAt},
            "updatedAt" = ${now}
          WHERE "key" = ${key}
            AND "lockedBy" = ${owner}
            AND ("expiresAt" IS NULL OR "expiresAt" > ${now})
        `) === 1
      )
    },

    async release(key, owner) {
      await getPrismaClient().schedulerLock.deleteMany({
        where: { key, lockedBy: owner },
      })
    },
  }
}

interface MemoryLease {
  owner: string
  expiresAt: number
}

/**
 * In-memory lease store for deterministic unit tests. Production code uses
 * `createPrismaBatchLeaseStore` so ownership survives across serverless
 * instances.
 */
export function createMemoryBatchLeaseStore(options: {
  clock?: () => Date
} = {}): BatchLeaseStore {
  const clock = options.clock ?? (() => new Date())
  const leases = new Map<string, MemoryLease>()

  return {
    now: clock,

    async acquire(key, owner, ttlMs) {
      const now = clock().getTime()
      const existing = leases.get(key)

      if (existing && existing.expiresAt > now) {
        return false
      }

      leases.set(key, { owner, expiresAt: now + ttlMs })
      return true
    },

    async renew(key, owner, ttlMs) {
      const now = clock().getTime()
      const existing = leases.get(key)

      if (!existing || existing.owner !== owner || existing.expiresAt <= now) {
        return false
      }

      existing.expiresAt = now + ttlMs
      return true
    },

    async release(key, owner) {
      const existing = leases.get(key)

      if (existing && existing.owner === owner) {
        leases.delete(key)
      }
    },
  }
}
