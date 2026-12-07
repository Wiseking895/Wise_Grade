/**
 * External Printer Access persistence contract.
 *
 * The repository is deliberately scoped by `schoolId` on every administrator
 * operation so a school can never read or revoke another school's grants. The
 * public printer flow resolves everything from the grant itself; a caller can
 * never widen its scope with a request parameter.
 */

export type PrinterGrantStatus = 'active' | 'expired' | 'revoked'

export interface PrinterGrantSummary {
  id: string
  schoolId: string
  academicYearId: string
  academicYearName: string
  academicTermId: string
  academicTermName: string
  createdByUserId: string
  createdByName: string
  printerName: string | null
  expiresAt: Date
  revokedAt: Date | null
  lastAccessedAt: Date | null
  accessCount: number
  createdAt: Date
  updatedAt: Date
}

/** Grant plus the tenant identity needed by the public printer portal. */
export interface PrinterGrantScope extends PrinterGrantSummary {
  schoolName: string
  schoolSlug: string
}

export interface PrinterSessionContext {
  sessionId: string
  grantId: string
  sessionExpiresAt: Date
  sessionRevokedAt: Date | null
  lastUsedAt: Date
  grantExpiresAt: Date
  grantRevokedAt: Date | null
  schoolId: string
  schoolName: string
  schoolSlug: string
  academicYearId: string
  academicYearName: string
  academicTermId: string
  academicTermName: string
  printerName: string | null
}

export interface PrinterAuditEntry {
  schoolId: string | null
  actorUserId?: string | null
  action: string
  entityType: string
  entityId?: string | null
  metadata?: Record<string, unknown> | null
  ipAddress?: string | null
  userAgent?: string | null
}

export interface CreatePrinterGrantInput {
  schoolId: string
  academicYearId: string
  academicTermId: string
  createdByUserId: string
  printerName: string | null
  accessCodeHash: string
  expiresAt: Date
}

export interface TermScope {
  schoolName: string
  schoolSlug: string
  academicYearName: string
  academicTermName: string
}

export interface SchoolLogoRecord {
  storageKey: string
  mimeType: string
}

/** Raised when a generated access-code hash collides with an existing grant. */
export class PrinterAccessCodeCollisionError extends Error {
  constructor() {
    super('Printer access code collision')
    this.name = 'PrinterAccessCodeCollisionError'
  }
}

export interface PrinterAccessRepository {
  createGrant(input: CreatePrinterGrantInput): Promise<PrinterGrantSummary>

  listGrants(
    schoolId: string,
    academicTermId?: string,
  ): Promise<PrinterGrantSummary[]>

  findGrant(
    schoolId: string,
    grantId: string,
  ): Promise<PrinterGrantSummary | null>

  reissueGrant(input: {
    schoolId: string
    grantId: string
    accessCodeHash: string
    now: Date
  }): Promise<PrinterGrantSummary | null>

  revokeGrant(input: {
    schoolId: string
    grantId: string
    revokedByUserId: string
    now: Date
  }): Promise<PrinterGrantSummary | null>

  findActiveGrantByCodeHash(
    codeHash: string,
    now: Date,
  ): Promise<PrinterGrantScope | null>

  createSession(input: {
    grantId: string
    /**
     * The hash used to verify the code. Re-checked under a row lock so a code
     * rotated between verification and session creation cannot still sign in.
     */
    accessCodeHash: string
    tokenHash: string
    expiresAt: Date
    now: Date
    ipAddress?: string | null
    userAgent?: string | null
  }): Promise<PrinterSessionContext | null>

  findSessionByTokenHash(
    tokenHash: string,
  ): Promise<PrinterSessionContext | null>

  touchSession(sessionId: string): Promise<void>

  revokeSession(sessionId: string, now: Date): Promise<void>

  revokeSessionsForGrant(grantId: string, now: Date): Promise<void>

  recordAudit(entry: PrinterAuditEntry): Promise<void>

  resolveTermScope(input: {
    schoolId: string
    academicYearId: string
    academicTermId: string
  }): Promise<TermScope | null>

  getSchoolLogo(schoolId: string): Promise<SchoolLogoRecord | null>
}
