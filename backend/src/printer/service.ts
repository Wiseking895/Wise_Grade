import { generateOpaqueToken, hashToken } from '../auth/tokens.js'
import { env } from '../config/env.js'
import { HttpError } from '../errors/http-error.js'
import type { StorageAdapter } from '../storage/storage.js'
import type {
  ReportActor,
  ReportClassRecord,
} from '../reports/repository.js'
import type {
  ReportCollectionPlan,
  ReportService,
} from '../reports/service.js'
import {
  formatPrinterAccessCode,
  generatePrinterAccessCode,
  hashPrinterAccessCode,
  normalizePrinterAccessCode,
} from './codes.js'
import {
  PrinterAccessCodeCollisionError,
  type PrinterAccessRepository,
  type PrinterGrantScope,
  type PrinterGrantStatus,
  type PrinterGrantSummary,
  type PrinterSessionContext,
} from './repository.js'

/** A grant may not be issued further than 90 days ahead. */
const MAX_GRANT_DAYS = 90
const CODE_GENERATION_ATTEMPTS = 5

export const PRINTER_ACCESS_DENIED_MESSAGE =
  'This access code is invalid, has expired, or has been revoked'

export interface PrinterAccessActor {
  schoolId: string
  userId: string
  membershipId: string
}

export interface CreatePrinterGrantInput {
  academicYearId: string
  academicTermId: string
  printerName?: string | null
  expiresAt: Date
}

export interface PublicPrinterGrant {
  id: string
  schoolId: string
  academicYearId: string
  academicYearName: string
  academicTermId: string
  academicTermName: string
  createdByUserId: string
  createdByName: string
  printerName: string | null
  expiresAt: string
  revokedAt: string | null
  lastAccessedAt: string | null
  accessCount: number
  createdAt: string
  updatedAt: string
  status: PrinterGrantStatus
}

export interface CreatedPrinterGrant extends PublicPrinterGrant {
  /** Shown once at creation or reissue. Never stored or re-readable. */
  accessCode: string
}

export interface PublicPrinterSession {
  grantId: string
  school: { id: string; name: string; slug: string }
  academicYear: { id: string; name: string }
  academicTerm: { id: string; name: string }
  printerName: string | null
  expiresAt: string
}

export interface PrinterRequestMeta {
  ipAddress?: string | null
  userAgent?: string | null
}

export interface VerifiedPrinterAccess {
  token: string
  grant: PrinterGrantScope
  session: PrinterSessionContext
}

function grantStatus(
  grant: { expiresAt: Date; revokedAt: Date | null },
  now: Date,
): PrinterGrantStatus {
  if (grant.revokedAt !== null) {
    return 'revoked'
  }

  return grant.expiresAt <= now ? 'expired' : 'active'
}

function toPublicGrant(
  grant: PrinterGrantSummary,
  now: Date,
): PublicPrinterGrant {
  return {
    id: grant.id,
    schoolId: grant.schoolId,
    academicYearId: grant.academicYearId,
    academicYearName: grant.academicYearName,
    academicTermId: grant.academicTermId,
    academicTermName: grant.academicTermName,
    createdByUserId: grant.createdByUserId,
    createdByName: grant.createdByName,
    printerName: grant.printerName,
    expiresAt: grant.expiresAt.toISOString(),
    revokedAt: grant.revokedAt?.toISOString() ?? null,
    lastAccessedAt: grant.lastAccessedAt?.toISOString() ?? null,
    accessCount: grant.accessCount,
    createdAt: grant.createdAt.toISOString(),
    updatedAt: grant.updatedAt.toISOString(),
    status: grantStatus(grant, now),
  }
}

export function publicPrinterSession(
  session: PrinterSessionContext,
): PublicPrinterSession {
  return {
    grantId: session.grantId,
    school: {
      id: session.schoolId,
      name: session.schoolName,
      slug: session.schoolSlug,
    },
    academicYear: {
      id: session.academicYearId,
      name: session.academicYearName,
    },
    academicTerm: {
      id: session.academicTermId,
      name: session.academicTermName,
    },
    printerName: session.printerName,
    expiresAt: session.sessionExpiresAt.toISOString(),
  }
}

/**
 * External Printer Access orchestration.
 *
 * Admin operations are always scoped by the caller's school. Printer operations
 * resolve their school, year and term exclusively from the persisted grant, so
 * a request parameter can never widen the authorized scope.
 */
export class PrinterAccessService {
  constructor(
    private readonly repository: PrinterAccessRepository,
    private readonly reports: ReportService,
    private readonly storage: StorageAdapter,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private reportActor(schoolId: string, userId: string): ReportActor {
    return {
      schoolId,
      userId,
      membershipId: null,
      role: 'SCHOOL_ADMIN',
    }
  }

  private async audit(
    entry: Parameters<PrinterAccessRepository['recordAudit']>[0],
  ): Promise<void> {
    // Auditing must never turn a successful operation into a 500. Failed
    // attempts are still rate-limited by the route before they reach here.
    await this.repository.recordAudit(entry).catch(() => undefined)
  }

  async createGrant(
    actor: PrinterAccessActor,
    input: CreatePrinterGrantInput,
  ): Promise<CreatedPrinterGrant> {
    const now = this.now()

    if (input.expiresAt.getTime() <= now.getTime()) {
      throw new HttpError(
        400,
        'Choose an expiry date and time in the future',
        undefined,
        'printer_expiry_invalid',
      )
    }

    if (
      input.expiresAt.getTime() >
      now.getTime() + MAX_GRANT_DAYS * 24 * 60 * 60 * 1000
    ) {
      throw new HttpError(
        400,
        `Printer access can be granted for at most ${MAX_GRANT_DAYS} days`,
        undefined,
        'printer_expiry_too_far',
      )
    }

    const scope = await this.repository.resolveTermScope({
      schoolId: actor.schoolId,
      academicYearId: input.academicYearId,
      academicTermId: input.academicTermId,
    })

    if (!scope) {
      throw new HttpError(
        404,
        'The selected academic year and term do not belong to this school',
        undefined,
        'printer_scope_not_found',
      )
    }

    // A grant is only useful when there is something released to print.
    const plan = await this.reports.planReportCollection(
      this.reportActor(actor.schoolId, actor.userId),
      { academicTermId: input.academicTermId },
    )

    if (plan.included.length === 0) {
      throw new HttpError(
        409,
        'No released reports are available for this term yet. Generate and release the reports before creating printer access.',
        undefined,
        'printer_no_released_reports',
      )
    }

    const printerName = input.printerName?.trim() || null
    let created: PrinterGrantSummary | null = null
    let accessCode = ''

    for (let attempt = 0; attempt < CODE_GENERATION_ATTEMPTS; attempt += 1) {
      accessCode = generatePrinterAccessCode()

      try {
        created = await this.repository.createGrant({
          schoolId: actor.schoolId,
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          createdByUserId: actor.userId,
          printerName,
          accessCodeHash: hashPrinterAccessCode(accessCode),
          expiresAt: input.expiresAt,
        })
        break
      } catch (error) {
        if (!(error instanceof PrinterAccessCodeCollisionError)) {
          throw error
        }
      }
    }

    if (!created) {
      throw new HttpError(
        503,
        'Could not allocate a unique printer access code. Please try again.',
        undefined,
        'printer_code_unavailable',
      )
    }

    await this.audit({
      schoolId: actor.schoolId,
      actorUserId: actor.userId,
      action: 'PRINTER_GRANT_CREATED',
      entityType: 'PrinterAccessGrant',
      entityId: created.id,
      metadata: {
        academicYearId: created.academicYearId,
        academicTermId: created.academicTermId,
        printerName,
        expiresAt: created.expiresAt.toISOString(),
      },
    })

    return {
      ...toPublicGrant(created, now),
      accessCode: formatPrinterAccessCode(accessCode),
    }
  }

  async listGrants(
    actor: PrinterAccessActor,
    academicTermId?: string,
  ): Promise<PublicPrinterGrant[]> {
    const now = this.now()
    const grants = await this.repository.listGrants(
      actor.schoolId,
      academicTermId,
    )

    return grants.map((grant) => toPublicGrant(grant, now))
  }

  async revokeGrant(
    actor: PrinterAccessActor,
    grantId: string,
  ): Promise<PublicPrinterGrant> {
    const now = this.now()
    const revoked = await this.repository.revokeGrant({
      schoolId: actor.schoolId,
      grantId,
      revokedByUserId: actor.userId,
      now,
    })

    if (!revoked) {
      throw new HttpError(
        404,
        'This printer grant is not available or has already been revoked',
        undefined,
        'printer_grant_not_found',
      )
    }

    await this.audit({
      schoolId: actor.schoolId,
      actorUserId: actor.userId,
      action: 'PRINTER_GRANT_REVOKED',
      entityType: 'PrinterAccessGrant',
      entityId: revoked.id,
    })

    return toPublicGrant(revoked, now)
  }

  /**
   * Rotates the access code on the same grant and revokes every existing
   * printer session. No duplicate grant is created, and the raw code is again
   * returned exactly once.
   */
  async reissueGrant(
    actor: PrinterAccessActor,
    grantId: string,
  ): Promise<CreatedPrinterGrant> {
    const now = this.now()
    let rotated: PrinterGrantSummary | null = null
    let accessCode = ''

    for (let attempt = 0; attempt < CODE_GENERATION_ATTEMPTS; attempt += 1) {
      accessCode = generatePrinterAccessCode()

      try {
        rotated = await this.repository.reissueGrant({
          schoolId: actor.schoolId,
          grantId,
          accessCodeHash: hashPrinterAccessCode(accessCode),
          now,
        })
        break
      } catch (error) {
        if (!(error instanceof PrinterAccessCodeCollisionError)) {
          throw error
        }
      }
    }

    if (!rotated) {
      throw new HttpError(
        409,
        'Only an active printer grant can be reissued',
        undefined,
        'printer_grant_not_active',
      )
    }

    await this.audit({
      schoolId: actor.schoolId,
      actorUserId: actor.userId,
      action: 'PRINTER_GRANT_CODE_REISSUED',
      entityType: 'PrinterAccessGrant',
      entityId: rotated.id,
    })

    return {
      ...toPublicGrant(rotated, now),
      accessCode: formatPrinterAccessCode(accessCode),
    }
  }

  async verifyAccessCode(
    rawCode: string,
    meta: PrinterRequestMeta,
  ): Promise<VerifiedPrinterAccess> {
    const now = this.now()
    const normalized = normalizePrinterAccessCode(rawCode)

    if (!normalized) {
      await this.audit({
        schoolId: null,
        action: 'PRINTER_ACCESS_FAILED',
        entityType: 'PrinterAccessGrant',
        metadata: { outcome: 'invalid_code' },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      })

      throw new HttpError(
        401,
        PRINTER_ACCESS_DENIED_MESSAGE,
        undefined,
        'printer_access_denied',
      )
    }

    const accessCodeHash = hashPrinterAccessCode(normalized)
    const grant = await this.repository.findActiveGrantByCodeHash(
      accessCodeHash,
      now,
    )

    if (!grant) {
      await this.audit({
        schoolId: null,
        action: 'PRINTER_ACCESS_FAILED',
        entityType: 'PrinterAccessGrant',
        metadata: { outcome: 'not_active' },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      })

      throw new HttpError(
        401,
        PRINTER_ACCESS_DENIED_MESSAGE,
        undefined,
        'printer_access_denied',
      )
    }

    const token = generateOpaqueToken()
    const ttlMs = env.PRINTER_SESSION_TTL_MINUTES * 60 * 1000
    const expiresAt = new Date(
      Math.min(now.getTime() + ttlMs, grant.expiresAt.getTime()),
    )

    const session = await this.repository.createSession({
      grantId: grant.id,
      accessCodeHash,
      tokenHash: hashToken(token),
      expiresAt,
      now,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    })

    if (!session) {
      throw new HttpError(
        401,
        PRINTER_ACCESS_DENIED_MESSAGE,
        undefined,
        'printer_access_denied',
      )
    }

    await this.audit({
      schoolId: grant.schoolId,
      action: 'PRINTER_GRANT_ACCESS',
      entityType: 'PrinterAccessGrant',
      entityId: grant.id,
      metadata: { sessionId: session.sessionId, printerName: grant.printerName },
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    })

    return { token, grant, session }
  }

  async plan(
    session: PrinterSessionContext,
    classId?: string,
  ): Promise<ReportCollectionPlan> {
    return this.reports.planReportCollection(
      this.reportActor(session.schoolId, session.grantId),
      { academicTermId: session.academicTermId, classId },
    )
  }

  async listClasses(
    session: PrinterSessionContext,
  ): Promise<ReportClassRecord[]> {
    return this.reports.listClasses(
      this.reportActor(session.schoolId, session.grantId),
      session.academicYearId,
      session.academicTermId,
    )
  }

  async printReports(
    session: PrinterSessionContext,
    classId?: string,
  ): Promise<
    Awaited<ReturnType<ReportService['getReportCollectionPdf']>>
  > {
    const collection = await this.reports.getReportCollectionPdf(
      this.reportActor(session.schoolId, session.grantId),
      { academicTermId: session.academicTermId, classId },
    )

    await this.audit({
      schoolId: session.schoolId,
      action: 'PRINTER_REPORTS_PRINTED',
      entityType: 'PrinterAccessGrant',
      entityId: session.grantId,
      metadata: {
        sessionId: session.sessionId,
        academicTermId: session.academicTermId,
        classId: classId ?? null,
        included: collection.included,
        excluded: collection.excluded.length,
        pageCount: collection.pageCount,
      },
      ipAddress: null,
      userAgent: null,
    })

    return collection
  }

  async downloadReports(
    session: PrinterSessionContext,
    classId?: string,
  ): Promise<Awaited<ReturnType<ReportService['getReportArchive']>>> {
    const archive = await this.reports.getReportArchive(
      this.reportActor(session.schoolId, session.grantId),
      { academicTermId: session.academicTermId, classId },
    )

    await this.audit({
      schoolId: session.schoolId,
      action: 'PRINTER_REPORTS_DOWNLOADED',
      entityType: 'PrinterAccessGrant',
      entityId: session.grantId,
      metadata: {
        sessionId: session.sessionId,
        academicTermId: session.academicTermId,
        classId: classId ?? null,
        included: archive.included.length,
        excluded: archive.excluded.length,
      },
    })

    return archive
  }

  async logout(session: PrinterSessionContext): Promise<void> {
    await this.repository.revokeSession(session.sessionId, this.now())

    await this.audit({
      schoolId: session.schoolId,
      action: 'PRINTER_SESSION_LOGOUT',
      entityType: 'PrinterAccessSession',
      entityId: session.sessionId,
      metadata: { grantId: session.grantId },
    })
  }

  async getSchoolLogo(
    session: PrinterSessionContext,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    const logo = await this.repository.getSchoolLogo(session.schoolId)

    if (!logo) {
      return null
    }

    const data = await this.storage.getObject(logo.storageKey)

    return data ? { data, mimeType: logo.mimeType } : null
  }
}
