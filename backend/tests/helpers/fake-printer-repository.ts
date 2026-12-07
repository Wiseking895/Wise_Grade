import { randomUUID } from 'node:crypto'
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
} from '../../src/printer/repository.js'

interface StoredGrant extends PrinterGrantSummary {
  schoolName: string
  schoolSlug: string
  accessCodeHash: string
}

interface StoredSession {
  id: string
  grantId: string
  tokenHash: string
  expiresAt: Date
  revokedAt: Date | null
  lastUsedAt: Date
  ipAddress: string | null
  userAgent: string | null
  createdAt: Date
}

export class FakePrinterAccessRepository implements PrinterAccessRepository {
  readonly grants = new Map<string, StoredGrant>()
  readonly sessions = new Map<string, StoredSession>()
  readonly audits: PrinterAuditEntry[] = []
  readonly termScopes = new Map<string, TermScope>()
  logos = new Map<string, SchoolLogoRecord>()

  private summary(grant: StoredGrant): PrinterGrantSummary {
    const { schoolName: _schoolName, schoolSlug: _schoolSlug, accessCodeHash: _hash, ...summary } =
      grant
    return summary
  }

  private scope(grant: StoredGrant): PrinterGrantScope {
    return {
      ...this.summary(grant),
      schoolName: grant.schoolName,
      schoolSlug: grant.schoolSlug,
    }
  }

  private sessionContext(
    session: StoredSession,
    grant: StoredGrant,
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
      schoolName: grant.schoolName,
      schoolSlug: grant.schoolSlug,
      academicYearId: grant.academicYearId,
      academicYearName: grant.academicYearName,
      academicTermId: grant.academicTermId,
      academicTermName: grant.academicTermName,
      printerName: grant.printerName,
    }
  }

  async createGrant(input: CreatePrinterGrantInput): Promise<PrinterGrantSummary> {
    for (const grant of this.grants.values()) {
      if (grant.accessCodeHash === input.accessCodeHash) {
        throw new PrinterAccessCodeCollisionError()
      }
    }

    const scope = this.termScopes.get(
      `${input.schoolId}:${input.academicYearId}:${input.academicTermId}`,
    )
    const now = new Date()
    const grant: StoredGrant = {
      id: randomUUID(),
      schoolId: input.schoolId,
      academicYearId: input.academicYearId,
      academicYearName: scope?.academicYearName ?? 'Year',
      academicTermId: input.academicTermId,
      academicTermName: scope?.academicTermName ?? 'Term',
      createdByUserId: input.createdByUserId,
      createdByName: 'Test Administrator',
      printerName: input.printerName,
      expiresAt: input.expiresAt,
      revokedAt: null,
      lastAccessedAt: null,
      accessCount: 0,
      createdAt: now,
      updatedAt: now,
      schoolName: scope?.schoolName ?? 'Test School',
      schoolSlug: scope?.schoolSlug ?? 'test-school',
      accessCodeHash: input.accessCodeHash,
    }

    this.grants.set(grant.id, grant)
    return this.summary(grant)
  }

  async listGrants(
    schoolId: string,
    academicTermId?: string,
  ): Promise<PrinterGrantSummary[]> {
    return [...this.grants.values()]
      .filter(
        (grant) =>
          grant.schoolId === schoolId &&
          (academicTermId === undefined ||
            grant.academicTermId === academicTermId),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((grant) => this.summary(grant))
  }

  async findGrant(
    schoolId: string,
    grantId: string,
  ): Promise<PrinterGrantSummary | null> {
    const grant = this.grants.get(grantId)
    return grant && grant.schoolId === schoolId ? this.summary(grant) : null
  }

  async reissueGrant(input: {
    schoolId: string
    grantId: string
    accessCodeHash: string
    now: Date
  }): Promise<PrinterGrantSummary | null> {
    const grant = this.grants.get(input.grantId)

    if (
      !grant ||
      grant.schoolId !== input.schoolId ||
      grant.revokedAt !== null ||
      grant.expiresAt <= input.now
    ) {
      return null
    }

    for (const session of this.sessions.values()) {
      if (session.grantId === grant.id && session.revokedAt === null) {
        session.revokedAt = input.now
      }
    }

    grant.accessCodeHash = input.accessCodeHash
    grant.updatedAt = input.now
    return this.summary(grant)
  }

  async revokeGrant(input: {
    schoolId: string
    grantId: string
    revokedByUserId: string
    now: Date
  }): Promise<PrinterGrantSummary | null> {
    const grant = this.grants.get(input.grantId)

    if (!grant || grant.schoolId !== input.schoolId || grant.revokedAt !== null) {
      return null
    }

    grant.revokedAt = input.now
    grant.updatedAt = input.now

    for (const session of this.sessions.values()) {
      if (session.grantId === grant.id && session.revokedAt === null) {
        session.revokedAt = input.now
      }
    }

    return this.summary(grant)
  }

  async findActiveGrantByCodeHash(
    codeHash: string,
    now: Date,
  ): Promise<PrinterGrantScope | null> {
    for (const grant of this.grants.values()) {
      if (
        grant.accessCodeHash === codeHash &&
        grant.revokedAt === null &&
        grant.expiresAt > now
      ) {
        return this.scope(grant)
      }
    }

    return null
  }

  async createSession(input: {
    grantId: string
    accessCodeHash: string
    tokenHash: string
    expiresAt: Date
    now: Date
    ipAddress?: string | null
    userAgent?: string | null
  }): Promise<PrinterSessionContext | null> {
    const grant = this.grants.get(input.grantId)

    if (
      !grant ||
      grant.revokedAt !== null ||
      grant.expiresAt <= input.now ||
      grant.accessCodeHash !== input.accessCodeHash
    ) {
      return null
    }

    const clip = (value: string | null | undefined, max: number) =>
      value ? value.slice(0, max) : null

    const session: StoredSession = {
      id: randomUUID(),
      grantId: grant.id,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      lastUsedAt: input.now,
      ipAddress: clip(input.ipAddress, 45),
      userAgent: clip(input.userAgent, 512),
      createdAt: input.now,
    }

    this.sessions.set(session.id, session)
    grant.accessCount += 1
    grant.lastAccessedAt = input.now

    return this.sessionContext(session, grant)
  }

  async findSessionByTokenHash(
    tokenHash: string,
  ): Promise<PrinterSessionContext | null> {
    const session = [...this.sessions.values()].find(
      (item) => item.tokenHash === tokenHash,
    )
    const grant = session ? this.grants.get(session.grantId) : undefined

    return session && grant ? this.sessionContext(session, grant) : null
  }

  async touchSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)

    if (session) {
      session.lastUsedAt = new Date()
    }
  }

  async revokeSession(sessionId: string, now: Date): Promise<void> {
    const session = this.sessions.get(sessionId)

    if (session && session.revokedAt === null) {
      session.revokedAt = now
    }
  }

  async revokeSessionsForGrant(grantId: string, now: Date): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.grantId === grantId && session.revokedAt === null) {
        session.revokedAt = now
      }
    }
  }

  async recordAudit(entry: PrinterAuditEntry): Promise<void> {
    this.audits.push(entry)
  }

  async resolveTermScope(input: {
    schoolId: string
    academicYearId: string
    academicTermId: string
  }): Promise<TermScope | null> {
    return (
      this.termScopes.get(
        `${input.schoolId}:${input.academicYearId}:${input.academicTermId}`,
      ) ?? null
    )
  }

  async getSchoolLogo(schoolId: string): Promise<SchoolLogoRecord | null> {
    return this.logos.get(schoolId) ?? null
  }
}
