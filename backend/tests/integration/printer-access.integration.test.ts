import './test-database-env.js'
import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashToken } from '../../src/auth/tokens.js'
import { PrismaClient } from '../../src/generated/prisma/client.js'
import {
  PrinterAccessCodeCollisionError,
} from '../../src/printer/repository.js'
import { createPrismaPrinterAccessRepository } from '../../src/printer/prisma-repository.js'
import { assertSafeIntegrationTarget } from './target.js'
import { integrationEnvironment } from './test-database-env.js'

/**
 * Live PostgreSQL coverage for the External Printer Access migration.
 *
 * This suite proves the additive migration is coherent with real PostgreSQL:
 * unique access-code hashes, tenant-scoped reads and writes, revocable
 * sessions, code rotation and cascade deletion. It is skipped unless
 * TEST_DATABASE_URL is set, refuses production or the development database, and
 * removes every row it creates.
 */

const testDatabaseUrl = integrationEnvironment.testDatabaseUrl
const configuredDatabaseUrl = integrationEnvironment.configuredDatabaseUrl
const runIntegration = testDatabaseUrl !== undefined

if (runIntegration) {
  assertSafeIntegrationTarget({
    testDatabaseUrl,
    databaseUrl: configuredDatabaseUrl,
    nodeEnv: process.env.NODE_ENV,
  })
}

describe.skipIf(!runIntegration)(
  'PostgreSQL external printer access persistence',
  () => {
    let prisma: PrismaClient
    let repository: ReturnType<typeof createPrismaPrinterAccessRepository>
    let adminUserId: string
    let schoolId: string
    let yearId: string
    let termId: string

    const createdGrantIds: string[] = []

    function nextSuffix(): string {
      return `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
    }

    function hashFor(seed: string): string {
      return hashToken(`printer-integration-${seed}-${randomUUID()}`)
    }

    async function createSchoolFixture() {
      const suffix = nextSuffix()
      const school = await prisma.school.create({
        data: {
          name: `Printer IT ${suffix}`,
          slug: `printer-it-${suffix}`,
          email: `printer-${suffix}@gradely-integration.test`,
        },
        select: { id: true },
      })
      const year = await prisma.academicYear.create({
        data: {
          schoolId: school.id,
          name: `Year ${suffix}`,
          startsOn: new Date('2026-01-01T00:00:00.000Z'),
          endsOn: new Date('2026-12-31T00:00:00.000Z'),
          isCurrent: true,
        },
        select: { id: true },
      })
      const term = await prisma.academicTerm.create({
        data: {
          schoolId: school.id,
          academicYearId: year.id,
          name: `Term ${suffix}`,
          sequence: 1,
          startsOn: new Date('2026-01-01T00:00:00.000Z'),
          endsOn: new Date('2026-04-30T00:00:00.000Z'),
          isCurrent: true,
        },
        select: { id: true },
      })
      const membership = await prisma.schoolMembership.create({
        data: {
          schoolId: school.id,
          userId: adminUserId,
          role: 'SCHOOL_ADMIN',
          status: 'ACTIVE',
        },
        select: { id: true },
      })

      return {
        schoolId: school.id,
        yearId: year.id,
        termId: term.id,
        membershipId: membership.id,
      }
    }

    beforeAll(async () => {
      assertSafeIntegrationTarget({
        testDatabaseUrl: testDatabaseUrl!,
        databaseUrl: configuredDatabaseUrl,
        nodeEnv: process.env.NODE_ENV,
      })

      process.env.DATABASE_URL = testDatabaseUrl!

      prisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: testDatabaseUrl! }),
      })
      repository = createPrismaPrinterAccessRepository()

      const suffix = nextSuffix()
      const admin = await prisma.user.create({
        data: {
          email: `printer-admin-${suffix}@gradely-integration.test`,
          passwordHash: 'integration-test-only',
          firstName: 'Printer',
          lastName: 'Administrator',
        },
        select: { id: true },
      })
      adminUserId = admin.id

      const fixture = await createSchoolFixture()
      schoolId = fixture.schoolId
      yearId = fixture.yearId
      termId = fixture.termId
    }, 30_000)

    afterAll(async () => {
      if (!prisma) {
        return
      }

      try {
        if (createdGrantIds.length > 0) {
          await prisma.auditLog.deleteMany({
            where: { entityId: { in: createdGrantIds } },
          })
        }

        if (schoolId) {
          await prisma.school.deleteMany({ where: { id: schoolId } })
        }

        if (adminUserId) {
          await prisma.user.deleteMany({ where: { id: adminUserId } })
        }
      } finally {
        await prisma.$disconnect()
      }
    }, 30_000)

    it('persists a grant with year/term names and enforces a unique code hash', async () => {
      const now = new Date()
      const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000)
      const codeHash = hashFor('unique')

      const grant = await repository.createGrant({
        schoolId,
        academicYearId: yearId,
        academicTermId: termId,
        createdByUserId: adminUserId,
        printerName: 'Central Press',
        accessCodeHash: codeHash,
        expiresAt,
      })
      createdGrantIds.push(grant.id)

      expect(grant.schoolId).toBe(schoolId)
      expect(grant.academicYearId).toBe(yearId)
      expect(grant.academicTermId).toBe(termId)
      expect(grant.academicYearName).toBeTypeOf('string')
      expect(grant.academicTermName).toBeTypeOf('string')
      expect(grant.createdByName).toContain('Printer')
      expect(grant.printerName).toBe('Central Press')
      expect(grant.revokedAt).toBeNull()
      expect(grant.accessCount).toBe(0)

      await expect(
        repository.createGrant({
          schoolId,
          academicYearId: yearId,
          academicTermId: termId,
          createdByUserId: adminUserId,
          printerName: 'Duplicate Code',
          accessCodeHash: codeHash,
          expiresAt,
        }),
      ).rejects.toBeInstanceOf(PrinterAccessCodeCollisionError)

      const scope = await repository.findActiveGrantByCodeHash(codeHash, now)
      expect(scope?.id).toBe(grant.id)
      expect(scope?.schoolName).toContain('Printer IT')
      expect(scope?.schoolSlug).toContain('printer-it-')
    })

    it('scopes every administrator operation to the owning school', async () => {
      const grant = await repository.createGrant({
        schoolId,
        academicYearId: yearId,
        academicTermId: termId,
        createdByUserId: adminUserId,
        printerName: null,
        accessCodeHash: hashFor('scope'),
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      createdGrantIds.push(grant.id)

      expect(await repository.findGrant(randomUUID(), grant.id)).toBeNull()
      expect(await repository.findGrant(schoolId, grant.id)).not.toBeNull()

      expect(
        await repository.revokeGrant({
          schoolId: randomUUID(),
          grantId: grant.id,
          revokedByUserId: adminUserId,
          now: new Date(),
        }),
      ).toBeNull()

      expect(
        await repository.reissueGrant({
          schoolId: randomUUID(),
          grantId: grant.id,
          accessCodeHash: hashFor('foreign-reissue'),
          now: new Date(),
        }),
      ).toBeNull()

      const listed = await repository.listGrants(schoolId, termId)
      expect(listed.some((item) => item.id === grant.id)).toBe(true)
      // A term filter that does not match yields no rows for this grant.
      const otherTerm = await repository.listGrants(schoolId, randomUUID())
      expect(otherTerm.some((item) => item.id === grant.id)).toBe(false)
    })

    it('issues, touches, revokes and rotates restricted sessions', async () => {
      const now = new Date()
      const codeHash = hashFor('session')
      const grant = await repository.createGrant({
        schoolId,
        academicYearId: yearId,
        academicTermId: termId,
        createdByUserId: adminUserId,
        printerName: 'Session Press',
        accessCodeHash: codeHash,
        expiresAt: new Date(now.getTime() + 86_400_000),
      })
      createdGrantIds.push(grant.id)

      const firstTokenHash = hashToken(`first-session-${randomUUID()}`)
      const session = await repository.createSession({
        grantId: grant.id,
        accessCodeHash: codeHash,
        tokenHash: firstTokenHash,
        expiresAt: new Date(now.getTime() + 3_600_000),
        now,
        ipAddress: '127.0.0.1',
        userAgent: 'printer-integration-test',
      })
      expect(session).not.toBeNull()
      expect(session?.schoolId).toBe(schoolId)
      expect(session?.academicTermName).toBeTypeOf('string')

      const resolved = await repository.findSessionByTokenHash(firstTokenHash)
      expect(resolved?.sessionId).toBe(session?.sessionId)
      expect(resolved?.grantRevokedAt).toBeNull()
      expect(resolved?.sessionRevokedAt).toBeNull()

      await repository.touchSession(session!.sessionId)
      const touched = await repository.findSessionByTokenHash(firstTokenHash)
      expect(touched?.lastUsedAt.getTime()).toBeGreaterThanOrEqual(
        resolved!.lastUsedAt.getTime(),
      )

      // Access count is incremented when a session is issued.
      const afterSession = await repository.findGrant(schoolId, grant.id)
      expect(afterSession?.accessCount).toBe(1)

      // Reissuing rotates the code on the same grant and kills every session.
      const rotatedHash = hashFor('rotated')
      const rotated = await repository.reissueGrant({
        schoolId,
        grantId: grant.id,
        accessCodeHash: rotatedHash,
        now: new Date(now.getTime() + 1_000),
      })
      expect(rotated?.id).toBe(grant.id)
      expect(await repository.findActiveGrantByCodeHash(codeHash, new Date())).toBeNull()
      expect(
        await repository.findActiveGrantByCodeHash(rotatedHash, new Date()),
      ).not.toBeNull()

      const revokedSession = await repository.findSessionByTokenHash(
        firstTokenHash,
      )
      expect(revokedSession?.sessionRevokedAt).not.toBeNull()

      // A fresh session on the rotated code can be revoked with the grant.
      const secondTokenHash = hashToken(`second-session-${randomUUID()}`)
      await repository.createSession({
        grantId: grant.id,
        accessCodeHash: rotatedHash,
        tokenHash: secondTokenHash,
        expiresAt: new Date(now.getTime() + 3_600_000),
        now: new Date(now.getTime() + 2_000),
      })

      const revoked = await repository.revokeGrant({
        schoolId,
        grantId: grant.id,
        revokedByUserId: adminUserId,
        now: new Date(now.getTime() + 3_000),
      })
      expect(revoked?.revokedAt).not.toBeNull()

      const dead = await repository.findSessionByTokenHash(secondTokenHash)
      expect(dead?.grantRevokedAt).not.toBeNull()
      expect(
        await repository.findActiveGrantByCodeHash(rotatedHash, new Date()),
      ).toBeNull()
    })

    it('refuses a session created with a rotated code hash and clips metadata', async () => {
      const now = new Date()
      const originalHash = hashFor('stale-original')
      const grant = await repository.createGrant({
        schoolId,
        academicYearId: yearId,
        academicTermId: termId,
        createdByUserId: adminUserId,
        printerName: 'Race Press',
        accessCodeHash: originalHash,
        expiresAt: new Date(now.getTime() + 86_400_000),
      })
      createdGrantIds.push(grant.id)

      // Simulate a verify that read the old hash, followed by a reissue that
      // rotated it before the session insert could run.
      await repository.reissueGrant({
        schoolId,
        grantId: grant.id,
        accessCodeHash: hashFor('stale-rotated'),
        now: new Date(now.getTime() + 1_000),
      })

      const stale = await repository.createSession({
        grantId: grant.id,
        accessCodeHash: originalHash,
        tokenHash: hashToken(`stale-${randomUUID()}`),
        expiresAt: new Date(now.getTime() + 3_600_000),
        now: new Date(now.getTime() + 2_000),
        ipAddress: 'x'.repeat(80),
        userAgent: 'u'.repeat(900),
      })

      expect(stale).toBeNull()
      expect(
        await prisma.printerAccessSession.count({ where: { grantId: grant.id } }),
      ).toBe(0)

      const currentHash = await prisma.printerAccessGrant.findUniqueOrThrow({
        where: { id: grant.id },
        select: { accessCodeHash: true },
      })
      const freshHash = hashToken(`fresh-${randomUUID()}`)
      const fresh = await repository.createSession({
        grantId: grant.id,
        accessCodeHash: currentHash.accessCodeHash,
        tokenHash: freshHash,
        expiresAt: new Date(now.getTime() + 3_600_000),
        now: new Date(now.getTime() + 3_000),
        ipAddress: 'x'.repeat(80),
        userAgent: 'u'.repeat(900),
      })

      expect(fresh).not.toBeNull()
      const stored = await prisma.printerAccessSession.findUniqueOrThrow({
        where: { tokenHash: freshHash },
        select: { ipAddress: true, userAgent: true },
      })
      expect(stored.ipAddress).toHaveLength(45)
      expect(stored.userAgent).toHaveLength(512)
    })

    it('records a printer audit entry with no user attribution', async () => {
      const grant = await repository.createGrant({
        schoolId,
        academicYearId: yearId,
        academicTermId: termId,
        createdByUserId: adminUserId,
        printerName: null,
        accessCodeHash: hashFor('audit'),
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      createdGrantIds.push(grant.id)

      await repository.recordAudit({
        schoolId,
        actorUserId: null,
        action: 'PRINTER_GRANT_ACCESS',
        entityType: 'PrinterAccessGrant',
        entityId: grant.id,
        metadata: { outcome: 'ok', printerName: 'Audit Press' },
        ipAddress: '127.0.0.1',
        userAgent: 'printer-integration-test',
      })

      const audit = await prisma.auditLog.findFirst({
        where: { entityId: grant.id, action: 'PRINTER_GRANT_ACCESS' },
        orderBy: { createdAt: 'desc' },
      })

      expect(audit).not.toBeNull()
      expect(audit?.schoolId).toBe(schoolId)
      expect(audit?.actorUserId).toBeNull()
      expect(audit?.entityType).toBe('PrinterAccessGrant')
      expect(audit?.metadata).toMatchObject({ outcome: 'ok' })
      expect(audit?.ipAddress).toBe('127.0.0.1')
    })

    it('deletes grants and sessions with the school and keeps membership intact', async () => {
      const fixture = await createSchoolFixture()
      const cascadeHash = hashFor('cascade')
      const grant = await repository.createGrant({
        schoolId: fixture.schoolId,
        academicYearId: fixture.yearId,
        academicTermId: fixture.termId,
        createdByUserId: adminUserId,
        printerName: 'Cascade Press',
        accessCodeHash: cascadeHash,
        expiresAt: new Date(Date.now() + 86_400_000),
      })

      await repository.createSession({
        grantId: grant.id,
        accessCodeHash: cascadeHash,
        tokenHash: hashToken(`cascade-${randomUUID()}`),
        expiresAt: new Date(Date.now() + 3_600_000),
        now: new Date(),
      })

      expect(
        await prisma.printerAccessSession.count({
          where: { grantId: grant.id },
        }),
      ).toBe(1)

      await prisma.school.delete({ where: { id: fixture.schoolId } })

      expect(
        await prisma.printerAccessGrant.count({
          where: { id: grant.id },
        }),
      ).toBe(0)
      expect(
        await prisma.printerAccessSession.count({
          where: { grantId: grant.id },
        }),
      ).toBe(0)

      // The admin user is untouched: only the school-owned rows cascade.
      expect(
        await prisma.user.count({ where: { id: adminUserId } }),
      ).toBe(1)
    })
  },
)
