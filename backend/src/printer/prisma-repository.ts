import type { Prisma } from '../generated/prisma/client.js'
import { getPrismaClient } from '../lib/prisma.js'
import {
  PrinterAccessCodeCollisionError,
  type CreatePrinterGrantInput,
  type PrinterAccessRepository,
  type PrinterAuditEntry,
  type PrinterGrantScope,
  type PrinterGrantSummary,
  type PrinterSessionContext,
  type SchoolLogoRecord,
  type TermScope,
} from './repository.js'

const grantInclude = {
  academicYear: { select: { name: true } },
  academicTerm: { select: { name: true } },
  createdBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.PrinterAccessGrantInclude

const scopeInclude = {
  ...grantInclude,
  school: { select: { name: true, slug: true } },
} satisfies Prisma.PrinterAccessGrantInclude

type GrantRow = Prisma.PrinterAccessGrantGetPayload<{
  include: typeof grantInclude
}>

type ScopeRow = Prisma.PrinterAccessGrantGetPayload<{
  include: typeof scopeInclude
}>

function fullName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`.replace(/\s+/g, ' ').trim()
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown }).code === 'P2002'
}

/** Clips free-form request metadata to its database column width. */
function clip(value: string | null | undefined, max: number): string | null {
  if (!value) {
    return null
  }

  return value.length > max ? value.slice(0, max) : value
}

function mapGrant(row: GrantRow): PrinterGrantSummary {
  return {
    id: row.id,
    schoolId: row.schoolId,
    academicYearId: row.academicYearId,
    academicYearName: row.academicYear.name,
    academicTermId: row.academicTermId,
    academicTermName: row.academicTerm.name,
    createdByUserId: row.createdByUserId,
    createdByName: fullName(row.createdBy),
    printerName: row.printerName,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    lastAccessedAt: row.lastAccessedAt,
    accessCount: row.accessCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapScope(row: ScopeRow): PrinterGrantScope {
  return {
    ...mapGrant(row),
    schoolName: row.school.name,
    schoolSlug: row.school.slug,
  }
}

function sessionContext(
  session: {
    id: string
    grantId: string
    expiresAt: Date
    revokedAt: Date | null
    lastUsedAt: Date
  },
  grant: ScopeRow,
): PrinterSessionContext {
  return {
    sessionId: session.id,
    grantId: grant.id,
    sessionExpiresAt: session.expiresAt,
    sessionRevokedAt: session.revokedAt,
    lastUsedAt: session.lastUsedAt,
    grantExpiresAt: grant.expiresAt,
    grantRevokedAt: grant.revokedAt,
    schoolId: grant.schoolId,
    schoolName: grant.school.name,
    schoolSlug: grant.school.slug,
    academicYearId: grant.academicYearId,
    academicYearName: grant.academicYear.name,
    academicTermId: grant.academicTermId,
    academicTermName: grant.academicTerm.name,
    printerName: grant.printerName,
  }
}

export function createPrismaPrinterAccessRepository(): PrinterAccessRepository {
  return {
    async createGrant(input: CreatePrinterGrantInput) {
      const prisma = getPrismaClient()

      try {
        const row = await prisma.printerAccessGrant.create({
          data: {
            schoolId: input.schoolId,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
            createdByUserId: input.createdByUserId,
            printerName: input.printerName,
            accessCodeHash: input.accessCodeHash,
            expiresAt: input.expiresAt,
          },
          include: grantInclude,
        })

        return mapGrant(row)
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new PrinterAccessCodeCollisionError()
        }

        throw error
      }
    },

    async listGrants(schoolId, academicTermId) {
      const prisma = getPrismaClient()
      const rows = await prisma.printerAccessGrant.findMany({
        where: {
          schoolId,
          ...(academicTermId ? { academicTermId } : {}),
        },
        include: grantInclude,
        orderBy: { createdAt: 'desc' },
      })

      return rows.map(mapGrant)
    },

    async findGrant(schoolId, grantId) {
      const prisma = getPrismaClient()
      const row = await prisma.printerAccessGrant.findFirst({
        where: { id: grantId, schoolId },
        include: grantInclude,
      })

      return row ? mapGrant(row) : null
    },

    async reissueGrant(input) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        // Lock the grant row so a concurrent verification cannot create a
        // session between the code rotation and the session revocation below.
        await tx.$queryRaw`SELECT "id" FROM "PrinterAccessGrant" WHERE "id" = ${input.grantId} AND "schoolId" = ${input.schoolId} FOR UPDATE`

        const existing = await tx.printerAccessGrant.findFirst({
          where: {
            id: input.grantId,
            schoolId: input.schoolId,
            revokedAt: null,
            expiresAt: { gt: input.now },
          },
          select: { id: true },
        })

        if (!existing) {
          return null
        }

        // Rotating the code must invalidate every existing printer session.
        await tx.printerAccessSession.updateMany({
          where: { grantId: existing.id, revokedAt: null },
          data: { revokedAt: input.now },
        })

        try {
          const row = await tx.printerAccessGrant.update({
            where: { id: existing.id },
            data: { accessCodeHash: input.accessCodeHash },
            include: grantInclude,
          })

          return mapGrant(row)
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new PrinterAccessCodeCollisionError()
          }

          throw error
        }
      })
    },

    async revokeGrant(input) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        // Same lock ordering as reissue so revocation also waits for any
        // in-flight verification to finish before revoking its session.
        await tx.$queryRaw`SELECT "id" FROM "PrinterAccessGrant" WHERE "id" = ${input.grantId} AND "schoolId" = ${input.schoolId} FOR UPDATE`

        const existing = await tx.printerAccessGrant.findFirst({
          where: {
            id: input.grantId,
            schoolId: input.schoolId,
            revokedAt: null,
          },
          select: { id: true },
        })

        if (!existing) {
          return null
        }

        await tx.printerAccessSession.updateMany({
          where: { grantId: existing.id, revokedAt: null },
          data: { revokedAt: input.now },
        })

        const row = await tx.printerAccessGrant.update({
          where: { id: existing.id },
          data: {
            revokedAt: input.now,
            revokedByUserId: input.revokedByUserId,
          },
          include: grantInclude,
        })

        return mapGrant(row)
      })
    },

    async findActiveGrantByCodeHash(codeHash, now) {
      const prisma = getPrismaClient()
      const row = await prisma.printerAccessGrant.findFirst({
        where: {
          accessCodeHash: codeHash,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        include: scopeInclude,
      })

      return row ? mapScope(row) : null
    },

    async createSession(input) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        // Lock the grant before re-checking the code hash. A concurrent reissue
        // or revoke must wait for this transaction, and this transaction must
        // see the rotated hash and refuse to mint a session from the old code.
        const locked = await tx.$queryRaw<Array<{ accessCodeHash: string }>>`
          SELECT "accessCodeHash" FROM "PrinterAccessGrant"
          WHERE "id" = ${input.grantId}
            AND "revokedAt" IS NULL
          FOR UPDATE
        `

        const lockedRow = locked[0]

        if (!lockedRow || lockedRow.accessCodeHash !== input.accessCodeHash) {
          return null
        }

        const grant = await tx.printerAccessGrant.findFirst({
          where: {
            id: input.grantId,
            revokedAt: null,
            expiresAt: { gt: input.now },
          },
          include: scopeInclude,
        })

        if (!grant) {
          return null
        }

        const session = await tx.printerAccessSession.create({
          data: {
            grantId: grant.id,
            tokenHash: input.tokenHash,
            expiresAt: input.expiresAt,
            ipAddress: clip(input.ipAddress, 45),
            userAgent: clip(input.userAgent, 512),
          },
        })

        await tx.printerAccessGrant.update({
          where: { id: grant.id },
          data: {
            accessCount: { increment: 1 },
            lastAccessedAt: input.now,
          },
        })

        return sessionContext(session, grant)
      })
    },

    async findSessionByTokenHash(tokenHash) {
      const prisma = getPrismaClient()
      const session = await prisma.printerAccessSession.findUnique({
        where: { tokenHash },
        include: {
          grant: { include: scopeInclude },
        },
      })

      if (!session) {
        return null
      }

      return sessionContext(session, session.grant)
    },

    async touchSession(sessionId) {
      const prisma = getPrismaClient()
      await prisma.printerAccessSession.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { lastUsedAt: new Date() },
      })
    },

    async revokeSession(sessionId, now) {
      const prisma = getPrismaClient()
      await prisma.printerAccessSession.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: now },
      })
    },

    async revokeSessionsForGrant(grantId, now) {
      const prisma = getPrismaClient()
      await prisma.printerAccessSession.updateMany({
        where: { grantId, revokedAt: null },
        data: { revokedAt: now },
      })
    },

    async recordAudit(entry: PrinterAuditEntry) {
      const prisma = getPrismaClient()
      await prisma.auditLog.create({
        data: {
          schoolId: entry.schoolId,
          actorUserId: entry.actorUserId ?? null,
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId ?? null,
          metadata:
            entry.metadata === undefined || entry.metadata === null
              ? undefined
              : (entry.metadata as Prisma.InputJsonValue),
          ipAddress: clip(entry.ipAddress, 45),
          userAgent: clip(entry.userAgent, 512),
        },
      })
    },

    async resolveTermScope(input): Promise<TermScope | null> {
      const prisma = getPrismaClient()
      const term = await prisma.academicTerm.findFirst({
        where: {
          id: input.academicTermId,
          schoolId: input.schoolId,
          academicYearId: input.academicYearId,
        },
        select: {
          name: true,
          school: { select: { name: true, slug: true } },
          academicYear: { select: { name: true } },
        },
      })

      if (!term) {
        return null
      }

      return {
        schoolName: term.school.name,
        schoolSlug: term.school.slug,
        academicYearName: term.academicYear.name,
        academicTermName: term.name,
      }
    },

    async getSchoolLogo(schoolId): Promise<SchoolLogoRecord | null> {
      const prisma = getPrismaClient()
      const school = await prisma.school.findUnique({
        where: { id: schoolId },
        select: { logoObjectKey: true, logoMimeType: true },
      })

      if (!school?.logoObjectKey || !school.logoMimeType) {
        return null
      }

      return { storageKey: school.logoObjectKey, mimeType: school.logoMimeType }
    },
  }
}
