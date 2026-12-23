import { HttpError } from '../errors/http-error.js'
import { getPrismaClient } from '../lib/prisma.js'
import type { Prisma } from '../generated/prisma/client.js'
import type {
  ReportAssetRecord,
  ReportAuditContext,
  ReportBatchClaimResult,
  ReportBatchDetail,
  ReportBatchRecord,
  ReportCardRecord,
  ReportClassRecord,
  ReportFailureRecord,
  ReportGenerationData,
  ReportInputRecord,
  ReportRecoveryCandidate,
  ReportRecoveryCandidateFilter,
  ReportReleaseStatus,
  ReportRepository,
  ReportRunnableBatch,
  ReportSettingsRecord,
  ReportSkippedPupil,
  ReportVersionRecord,
} from './repository.js'
import { blocksNewTermRequest } from './request-guard.js'
import {
  failureDiagnosticFor,
  type ReportFailureStage,
} from './failure-diagnostics.js'
import type { ReportFailureRecordInput } from './repository.js'

type Tx = Prisma.TransactionClient

type DecimalLike = { toString(): string }

function decimalString(value: DecimalLike | null | undefined): string | null {
  return value === null || value === undefined ? null : value.toString()
}

function dateOnly(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null
  }

  return typeof value === 'string'
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10)
}

function parseDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) {
    return undefined
  }

  if (value === null) {
    return null
  }

  return new Date(`${value}T00:00:00.000Z`)
}

function jsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue
}

function fullName(pupil: {
  firstName: string
  lastName: string
  otherNames: string | null
}): string {
  return [pupil.firstName, pupil.lastName, pupil.otherNames]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function mapCollectionCard(
  row: {
    id: string
    schoolId: string
    academicYearId: string
    academicTermId: string
    classId: string
    pupilId: string
    currentVersion: number
    createdAt: Date
    updatedAt: Date
    class: { name: string }
    school: { name: string }
    academicYear: { name: string }
    academicTerm: { name: string }
    pupil: {
      firstName: string
      lastName: string
      otherNames: string | null
      admissionNumber: string
    }
  },
  versionCount: number,
): ReportCardRecord {
  return {
    id: row.id,
    schoolId: row.schoolId,
    academicYearId: row.academicYearId,
    academicTermId: row.academicTermId,
    classId: row.classId,
    className: row.class.name,
    schoolName: row.school.name,
    academicYearName: row.academicYear.name,
    academicTermName: row.academicTerm.name,
    pupilId: row.pupilId,
    pupilName: fullName(row.pupil),
    admissionNumber: row.pupil.admissionNumber,
    currentVersion: row.currentVersion,
    versionCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapFailureRow(
  row: {
    id: string
    batchId: string
    classId: string
    pupilId: string | null
    pupilName: string | null
    code: string
    message: string
    stage: string | null
    category: string | null
    retryable: boolean
    missingInput: boolean
    attemptCount: number
    lastAttemptAt: Date | null
    clearedAt: Date | null
    createdAt: Date
  },
  pupilNameFallback: string | null,
): ReportFailureRecord {
  const diagnostic = failureDiagnosticFor(
    row.code,
    (row.stage as ReportFailureStage | null) ?? undefined,
  )

  return {
    id: row.id,
    batchId: row.batchId,
    classId: row.classId,
    pupilId: row.pupilId,
    pupilName: row.pupilName ?? pupilNameFallback,
    code: row.code,
    message: row.message,
    stage: row.stage ?? diagnostic.stage,
    category: row.category ?? diagnostic.category,
    retryable: row.retryable || diagnostic.retryable,
    missingInput: row.missingInput || diagnostic.missingInput,
    attemptCount: row.attemptCount,
    lastAttemptAt: row.lastAttemptAt ?? row.createdAt,
    clearedAt: row.clearedAt,
    createdAt: row.createdAt,
    guidance: diagnostic.guidance,
  }
}

function mapSettings(row: {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  emblemObjectKey: string | null
  crestObjectKey: string | null
  signatureObjectKey: string | null
  headteacherLabel: string
  rankingEnabled: boolean
  tiePolicy: string
  aggregatePolicy: string
  attendanceRequired: boolean
  closingDate: Date | null
  reopeningDate: Date | null
  createdAt: Date
  updatedAt: Date
}): ReportSettingsRecord {
  return {
    id: row.id,
    schoolId: row.schoolId,
    academicYearId: row.academicYearId,
    academicTermId: row.academicTermId,
    emblemObjectKey: row.emblemObjectKey,
    crestObjectKey: row.crestObjectKey,
    signatureObjectKey: row.signatureObjectKey,
    headteacherLabel: row.headteacherLabel,
    rankingEnabled: row.rankingEnabled,
    tiePolicy: row.tiePolicy as ReportSettingsRecord['tiePolicy'],
    aggregatePolicy:
      row.aggregatePolicy as ReportSettingsRecord['aggregatePolicy'],
    attendanceRequired: row.attendanceRequired,
    closingDate: dateOnly(row.closingDate),
    reopeningDate: dateOnly(row.reopeningDate),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapInput(row: {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string
  daysOpened: number | null
  daysAttended: number | null
  teacherRemarks: string | null
  attitude: string | null
  interest: string | null
  conduct: string | null
  closingDate: Date | null
  reopeningDate: Date | null
  updatedAt: Date
}): ReportInputRecord {
  return {
    id: row.id,
    schoolId: row.schoolId,
    academicYearId: row.academicYearId,
    academicTermId: row.academicTermId,
    classId: row.classId,
    pupilId: row.pupilId,
    daysOpened: row.daysOpened,
    daysAttended: row.daysAttended,
    teacherRemarks: row.teacherRemarks,
    attitude: row.attitude,
    interest: row.interest,
    conduct: row.conduct,
    closingDate: dateOnly(row.closingDate),
    reopeningDate: dateOnly(row.reopeningDate),
    updatedAt: row.updatedAt,
  }
}

/**
 * The exact ReportInput columns the report-input and report-card workflows
 * read. Every query that feeds `mapInput` uses this explicit select (never a
 * bare full read) so a future additive column on ReportInput cannot break the
 * term-records screens or report retrieval before its migration is applied —
 * the same defence already applied to the `School` reads.
 */
const REPORT_INPUT_SELECT = {
  id: true,
  schoolId: true,
  academicYearId: true,
  academicTermId: true,
  classId: true,
  pupilId: true,
  daysOpened: true,
  daysAttended: true,
  teacherRemarks: true,
  attitude: true,
  interest: true,
  conduct: true,
  closingDate: true,
  reopeningDate: true,
  updatedAt: true,
} as const

function mapAsset(row: {
  id: string
  schoolId: string
  kind: string
  storageKey: string
  mimeType: string
  byteSize: number
  checksum: string
  originalName: string
  createdAt: Date
}): ReportAssetRecord {
  return {
    id: row.id,
    schoolId: row.schoolId,
    kind: row.kind as ReportAssetRecord['kind'],
    storageKey: row.storageKey,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    checksum: row.checksum,
    originalName: row.originalName,
    createdAt: row.createdAt,
  }
}

export function mapReportBatch(row: {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string | null
  scope: string
  status: string
  requestedPupilCount: number
  generatedCount: number
  skippedCount: number
  failedCount: number
  fatalError: string | null
  startedAt: Date | null
  completedAt: Date | null
  releaseStatus: string
  previousReleaseStatus: string | null
  submittedAt: Date | null
  submittedByMembershipId: string | null
  reviewedAt: Date | null
  reviewedByUserId: string | null
  returnedReason: string | null
  holdReason: string | null
  heldAt: Date | null
  heldByUserId: string | null
  releasedAt: Date | null
  releasedByUserId: string | null
  createdAt: Date
  updatedAt: Date
  canonicalKey?: string | null
  canonicalBatchId?: string | null
  supersededAt?: Date | null
  supersededReason?: string | null
  sourceFingerprint?: string | null
}): ReportBatchRecord {
  return {
    canonicalKey: row.canonicalKey ?? null,
    canonicalBatchId: row.canonicalBatchId ?? null,
    supersededAt: row.supersededAt ?? null,
    supersededReason: row.supersededReason ?? null,
    sourceFingerprint: row.sourceFingerprint ?? null,
    id: row.id,
    schoolId: row.schoolId,
    academicYearId: row.academicYearId,
    academicTermId: row.academicTermId,
    classId: row.classId,
    scope: row.scope as ReportBatchRecord['scope'],
    status: row.status as ReportBatchRecord['status'],
    requestedPupilCount: row.requestedPupilCount,
    generatedCount: row.generatedCount,
    skippedCount: row.skippedCount,
    failedCount: row.failedCount,
    fatalError: row.fatalError,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    releaseStatus: row.releaseStatus as ReportBatchRecord['releaseStatus'],
    previousReleaseStatus:
      row.previousReleaseStatus as ReportBatchRecord['previousReleaseStatus'],
    submittedAt: row.submittedAt,
    submittedByMembershipId: row.submittedByMembershipId,
    reviewedAt: row.reviewedAt,
    reviewedByUserId: row.reviewedByUserId,
    returnedReason: row.returnedReason,
    holdReason: row.holdReason,
    heldAt: row.heldAt,
    heldByUserId: row.heldByUserId,
    releasedAt: row.releasedAt,
    releasedByUserId: row.releasedByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function snapshotFingerprint(snapshot: unknown): string | null {
  if (typeof snapshot !== 'object' || snapshot === null) return null
  const value = (snapshot as Record<string, unknown>).fingerprint
  return typeof value === 'string' && value.length > 0 ? value : null
}

const VOLATILE_SNAPSHOT_KEYS = new Set([
  'fingerprint',
  'generatedAt',
  'reportCardId',
  'version',
])

function stableSnapshotContent(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSnapshotContent).join(',')}]`
  }

  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => !VOLATILE_SNAPSHOT_KEYS.has(key))
      .sort()

    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableSnapshotContent(record[key])}`,
      )
      .join(',')}}`
  }

  return JSON.stringify(value) ?? 'null'
}

/**
 * Deterministic version identity: current snapshots carry their source
 * fingerprint; legacy snapshots without one are compared by stable rendered
 * content after removing volatile metadata. A legacy record is never assumed to
 * match merely because its fingerprint is missing.
 */
function snapshotsHaveSameContent(existing: unknown, incoming: unknown): boolean {
  const existingFingerprint = snapshotFingerprint(existing)
  const incomingFingerprint = snapshotFingerprint(incoming)

  if (existingFingerprint !== null && incomingFingerprint !== null) {
    return existingFingerprint === incomingFingerprint
  }

  if (
    typeof existing !== 'object' ||
    existing === null ||
    typeof incoming !== 'object' ||
    incoming === null
  ) {
    return false
  }

  return (
    stableSnapshotContent(existing) === stableSnapshotContent(incoming)
  )
}

function acceptedSubmissionsFromSnapshot(snapshot: unknown): number {
  if (typeof snapshot !== 'object' || snapshot === null) {
    return 0
  }

  const source = (snapshot as Record<string, unknown>).source

  if (typeof source !== 'object' || source === null) {
    return 0
  }

  const value = (source as Record<string, unknown>).acceptedSubmissions

  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function mapVersion(
  row: {
    id: string
    reportCardId: string
    batchId: string | null
    version: number
    checksum: string
    byteSize: number
    pageCount: number
    generatedAt: Date
    snapshot: unknown
    storageKey: string
    batch: { releaseStatus: string } | null
    releasedStorageKey: string | null
    releasedChecksum: string | null
    releasedByteSize: number | null
    generationActorType?: string | null
    generationActorName?: string | null
    sourceFingerprint?: string | null
  },
  generatedByName: string | null,
): ReportVersionRecord {
  return {
    id: row.id,
    reportCardId: row.reportCardId,
    batchId: row.batchId,
    releaseStatus:
      (row.batch?.releaseStatus as ReportVersionRecord['releaseStatus']) ??
      null,
    version: row.version,
    checksum: row.checksum,
    byteSize: row.byteSize,
    pageCount: row.pageCount,
    generatedAt: row.generatedAt,
    generatedByName:
      generatedByName ?? row.generationActorName ?? null,
    generationActorType: row.generationActorType ?? null,
    generationActorName: row.generationActorName ?? null,
    snapshot: row.snapshot,
    storageKey: row.storageKey,
    releasedStorageKey: row.releasedStorageKey,
    releasedChecksum: row.releasedChecksum,
    releasedByteSize: row.releasedByteSize,
  }
}

const versionGeneratorInclude = {
  generatedBy: {
    include: { user: { select: { firstName: true, lastName: true } } },
  },
  batch: { select: { releaseStatus: true } },
} satisfies Prisma.ReportCardVersionInclude

function generatorName(row: {
  generatedBy: { user: { firstName: string; lastName: string } } | null
}): string | null {
  return row.generatedBy
    ? `${row.generatedBy.user.firstName} ${row.generatedBy.user.lastName}`.trim()
    : null
}

/**
 * Version fields needed for bulk planning. `snapshot` is deliberately absent:
 * the metadata-only plan must not transfer every report's JSON body.
 */
const collectionVersionSelect = {
  id: true,
  reportCardId: true,
  batchId: true,
  version: true,
  checksum: true,
  byteSize: true,
  pageCount: true,
  generatedAt: true,
  storageKey: true,
  releasedStorageKey: true,
  releasedChecksum: true,
  releasedByteSize: true,
  generationActorType: true,
  generationActorName: true,
  sourceFingerprint: true,
  generatedBy: {
    include: { user: { select: { firstName: true, lastName: true } } },
  },
  batch: { select: { releaseStatus: true } },
} satisfies Prisma.ReportCardVersionSelect

async function audit(
  tx: Tx | ReturnType<typeof getPrismaClient>,
  schoolId: string,
  context: ReportAuditContext,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata?: unknown,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      schoolId,
      actorUserId: context.actorUserId,
      action,
      entityType,
      entityId,
      metadata: metadata === undefined ? undefined : jsonValue(metadata),
      ipAddress: context.ipAddress ?? null,
      userAgent: context.userAgent ?? null,
    },
  })
}

async function assertTermAndClass(
  schoolId: string,
  academicYearId: string,
  academicTermId: string,
  classId: string,
): Promise<void> {
  const prisma = getPrismaClient()
  const [term, classroom] = await Promise.all([
    prisma.academicTerm.findFirst({
      where: {
        id: academicTermId,
        schoolId,
        academicYearId,
      },
      select: { id: true },
    }),
    prisma.schoolClass.findFirst({
      where: { id: classId, schoolId },
      select: { id: true },
    }),
  ])

  if (!term) {
    throw new HttpError(
      400,
      'The selected academic term does not belong to this school and academic year',
    )
  }

  if (!classroom) {
    throw new HttpError(400, 'The selected class does not belong to this school')
  }
}

export function createPrismaReportRepository(): ReportRepository {
  const repo: ReportRepository = {
    async getSettings(actor, academicTermId) {
      const prisma = getPrismaClient()
      const row = await prisma.reportSettings.findUnique({
        where: {
          schoolId_academicTermId: {
            schoolId: actor.schoolId,
            academicTermId,
          },
        },
      })

      return row ? mapSettings(row) : null
    },

    async updateSettings(actor, input, auditContext) {
      const prisma = getPrismaClient()
      const term = await prisma.academicTerm.findFirst({
        where: {
          id: input.academicTermId,
          schoolId: actor.schoolId,
          academicYearId: input.academicYearId,
        },
        select: { id: true },
      })

      if (!term) {
        throw new HttpError(
          400,
          'The selected academic term does not belong to this school and academic year',
        )
      }

      const assetKeys = [
        input.emblemObjectKey,
        input.crestObjectKey,
        input.signatureObjectKey,
      ].filter((key): key is string => Boolean(key))

      if (assetKeys.length > 0) {
        const found = await prisma.reportAsset.findMany({
          where: { schoolId: actor.schoolId, storageKey: { in: assetKeys } },
          select: { storageKey: true },
        })
        const known = new Set(found.map((asset) => asset.storageKey))

        for (const key of assetKeys) {
          if (!known.has(key)) {
            throw new HttpError(
              400,
              'A branding asset does not belong to this school',
            )
          }
        }
      }

      const row = await prisma.reportSettings.upsert({
        where: {
          schoolId_academicTermId: {
            schoolId: actor.schoolId,
            academicTermId: input.academicTermId,
          },
        },
        create: {
          schoolId: actor.schoolId,
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          emblemObjectKey: input.emblemObjectKey ?? null,
          crestObjectKey: input.crestObjectKey ?? null,
          signatureObjectKey: input.signatureObjectKey ?? null,
          headteacherLabel:
            input.headteacherLabel ?? "HEADMASTER'S SIGNATURE",
          rankingEnabled: input.rankingEnabled ?? true,
          tiePolicy: input.tiePolicy ?? 'COMPETITION',
          aggregatePolicy: input.aggregatePolicy ?? 'NONE',
          attendanceRequired: input.attendanceRequired ?? true,
          closingDate: parseDate(input.closingDate) ?? null,
          reopeningDate: parseDate(input.reopeningDate) ?? null,
        },
        update: {
          ...(input.emblemObjectKey !== undefined
            ? { emblemObjectKey: input.emblemObjectKey }
            : {}),
          ...(input.crestObjectKey !== undefined
            ? { crestObjectKey: input.crestObjectKey }
            : {}),
          ...(input.signatureObjectKey !== undefined
            ? { signatureObjectKey: input.signatureObjectKey }
            : {}),
          ...(input.headteacherLabel !== undefined
            ? { headteacherLabel: input.headteacherLabel }
            : {}),
          ...(input.rankingEnabled !== undefined
            ? { rankingEnabled: input.rankingEnabled }
            : {}),
          ...(input.tiePolicy !== undefined
            ? { tiePolicy: input.tiePolicy }
            : {}),
          ...(input.aggregatePolicy !== undefined
            ? { aggregatePolicy: input.aggregatePolicy }
            : {}),
          ...(input.attendanceRequired !== undefined
            ? { attendanceRequired: input.attendanceRequired }
            : {}),
          ...(input.closingDate !== undefined
            ? { closingDate: parseDate(input.closingDate) }
            : {}),
          ...(input.reopeningDate !== undefined
            ? { reopeningDate: parseDate(input.reopeningDate) }
            : {}),
        },
      })

      await audit(
        prisma,
        actor.schoolId,
        auditContext,
        'REPORT_SETTINGS_UPDATED',
        'ReportSettings',
        row.id,
        {
          academicYearId: row.academicYearId,
          academicTermId: row.academicTermId,
          rankingEnabled: row.rankingEnabled,
          tiePolicy: row.tiePolicy,
          aggregatePolicy: row.aggregatePolicy,
        },
      )

      return mapSettings(row)
    },

    async uploadAsset(actor, input, auditContext) {
      const prisma = getPrismaClient()
      const row = await prisma.reportAsset.create({
        data: {
          schoolId: actor.schoolId,
          kind: input.kind,
          storageKey: input.storageKey,
          mimeType: input.mimeType,
          byteSize: input.byteSize,
          checksum: input.checksum,
          originalName: input.originalName,
          uploadedByMembershipId: actor.membershipId,
        },
      })

      await audit(
        prisma,
        actor.schoolId,
        auditContext,
        'REPORT_ASSET_UPLOADED',
        'ReportAsset',
        row.id,
        { kind: row.kind, storageKey: row.storageKey, checksum: row.checksum },
      )

      return mapAsset(row)
    },

    async getAsset(actor, assetId) {
      const prisma = getPrismaClient()
      const row = await prisma.reportAsset.findFirst({
        where: { id: assetId, schoolId: actor.schoolId },
      })

      return row ? mapAsset(row) : null
    },

    async listAssets(actor) {
      const prisma = getPrismaClient()
      const rows = await prisma.reportAsset.findMany({
        where: { schoolId: actor.schoolId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })

      return rows.map(mapAsset)
    },

    async upsertInput(actor, input, auditContext) {
      const prisma = getPrismaClient()
      await assertTermAndClass(
        actor.schoolId,
        input.academicYearId,
        input.academicTermId,
        input.classId,
      )

      const enrollment = await prisma.pupilEnrollment.findFirst({
        where: {
          schoolId: actor.schoolId,
          academicYearId: input.academicYearId,
          classId: input.classId,
          pupilId: input.pupilId,
          status: 'ACTIVE',
        },
        select: { id: true },
      })

      if (!enrollment) {
        throw new HttpError(
          400,
          'The pupil is not actively enrolled in this class for the selected academic year',
        )
      }

      if (
        input.daysOpened !== null &&
        input.daysOpened !== undefined &&
        input.daysOpened <= 0
      ) {
        throw new HttpError(400, 'School days opened must be greater than zero')
      }

      if (
        input.daysOpened !== null &&
        input.daysOpened !== undefined &&
        input.daysAttended !== null &&
        input.daysAttended !== undefined &&
        (input.daysAttended < 0 || input.daysAttended > input.daysOpened)
      ) {
        throw new HttpError(
          400,
          'Days attended must be between zero and school days opened',
        )
      }

      const existing = await prisma.reportInput.findUnique({
        where: {
          schoolId_academicTermId_pupilId: {
            schoolId: actor.schoolId,
            academicTermId: input.academicTermId,
            pupilId: input.pupilId,
          },
        },
        select: { id: true },
      })

      const row = await prisma.reportInput.upsert({
        where: {
          schoolId_academicTermId_pupilId: {
            schoolId: actor.schoolId,
            academicTermId: input.academicTermId,
            pupilId: input.pupilId,
          },
        },
        create: {
          schoolId: actor.schoolId,
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          classId: input.classId,
          pupilId: input.pupilId,
          daysOpened: input.daysOpened ?? null,
          daysAttended: input.daysAttended ?? null,
          teacherRemarks: input.teacherRemarks ?? null,
          attitude: input.attitude ?? null,
          interest: input.interest ?? null,
          conduct: input.conduct ?? null,
          closingDate: parseDate(input.closingDate) ?? null,
          reopeningDate: parseDate(input.reopeningDate) ?? null,
          updatedByMembershipId: actor.membershipId,
        },
        update: {
          academicYearId: input.academicYearId,
          classId: input.classId,
          ...(input.daysOpened !== undefined
            ? { daysOpened: input.daysOpened }
            : {}),
          ...(input.daysAttended !== undefined
            ? { daysAttended: input.daysAttended }
            : {}),
          ...(input.teacherRemarks !== undefined
            ? { teacherRemarks: input.teacherRemarks }
            : {}),
          ...(input.attitude !== undefined ? { attitude: input.attitude } : {}),
          ...(input.interest !== undefined ? { interest: input.interest } : {}),
          ...(input.conduct !== undefined ? { conduct: input.conduct } : {}),
          ...(input.closingDate !== undefined
            ? { closingDate: parseDate(input.closingDate) }
            : {}),
          ...(input.reopeningDate !== undefined
            ? { reopeningDate: parseDate(input.reopeningDate) }
            : {}),
          updatedByMembershipId: actor.membershipId,
        },
      })

      await audit(
        prisma,
        actor.schoolId,
        auditContext,
        existing ? 'REPORT_INPUT_UPDATED' : 'REPORT_INPUT_CREATED',
        'ReportInput',
        row.id,
        {
          pupilId: row.pupilId,
          classId: row.classId,
          academicYearId: row.academicYearId,
          academicTermId: row.academicTermId,
          daysOpened: row.daysOpened,
          daysAttended: row.daysAttended,
          hasTeacherRemarks:
            row.teacherRemarks !== null && row.teacherRemarks.trim() !== '',
          hasAttitude: row.attitude !== null && row.attitude.trim() !== '',
          hasInterest: row.interest !== null && row.interest.trim() !== '',
          hasConduct: row.conduct !== null && row.conduct.trim() !== '',
        },
      )

      return mapInput(row)
    },

    async listInputs(actor, filter) {
      const prisma = getPrismaClient()
      const rows = await prisma.reportInput.findMany({
        where: {
          schoolId: actor.schoolId,
          academicTermId: filter.academicTermId,
          classId: filter.classId,
        },
        select: REPORT_INPUT_SELECT,
        orderBy: [{ pupil: { lastName: 'asc' } }, { pupil: { firstName: 'asc' } }],
      })

      return rows.map(mapInput)
    },

    async listAccessibleClassIds(actor) {
      if (
        actor.role === 'SCHOOL_ADMIN' ||
        actor.role === 'PLATFORM_SUPER_ADMIN'
      ) {
        return null
      }

      if (!actor.membershipId) {
        return []
      }

      const membershipId = actor.membershipId
      const prisma = getPrismaClient()

      if (actor.role === 'CLASS_TEACHER') {
        const rows = await prisma.classTeacherAssignment.findMany({
          where: {
            schoolId: actor.schoolId,
            membershipId,
            endedAt: null,
          },
          select: { classId: true },
        })

        return [...new Set(rows.map((row) => row.classId))]
      }

      if (actor.role === 'SUBJECT_TEACHER') {
        const rows = await prisma.subjectTeacherAssignment.findMany({
          where: {
            schoolId: actor.schoolId,
            membershipId,
            endedAt: null,
          },
          select: { classId: true },
        })

        return [...new Set(rows.map((row) => row.classId))]
      }

      return []
    },

    async hasClassTeacherAssignment(actor, classId) {
      if (!actor.membershipId) {
        return false
      }

      const prisma = getPrismaClient()
      const row = await prisma.classTeacherAssignment.findFirst({
        where: {
          schoolId: actor.schoolId,
          classId,
          membershipId: actor.membershipId,
          endedAt: null,
        },
        select: { id: true },
      })

      return Boolean(row)
    },

    async hasSubjectTeacherAssignment(actor, classId) {
      if (!actor.membershipId) {
        return false
      }

      const prisma = getPrismaClient()
      const row = await prisma.subjectTeacherAssignment.findFirst({
        where: {
          schoolId: actor.schoolId,
          classId,
          membershipId: actor.membershipId,
          endedAt: null,
        },
        select: { id: true },
      })

      return Boolean(row)
    },

    async loadGenerationData(actor, request) {
      const prisma = getPrismaClient()
      const school = await prisma.school.findFirst({
        where: { id: actor.schoolId, isActive: true },
        select: {
          id: true,
          name: true,
          slug: true,
          email: true,
          phone: true,
          address: true,
          landmark: true,
          timezone: true,
          logoObjectKey: true,
          signatureObjectKey: true,
          signatureName: true,
          signatureDesignation: true,
          closingDate: true,
          reopeningDate: true,
        },
      })

      if (!school) {
        throw new HttpError(404, 'School not found')
      }

      const [year, term, classroom] = await Promise.all([
        prisma.academicYear.findFirst({
          where: { id: request.academicYearId, schoolId: actor.schoolId },
          select: { id: true, name: true, startsOn: true, endsOn: true },
        }),
        prisma.academicTerm.findFirst({
          where: {
            id: request.academicTermId,
            schoolId: actor.schoolId,
            academicYearId: request.academicYearId,
          },
          select: {
            id: true,
            academicYearId: true,
            name: true,
            sequence: true,
            startsOn: true,
            endsOn: true,
          },
        }),
        prisma.schoolClass.findFirst({
          where: { id: request.classId, schoolId: actor.schoolId },
          select: { id: true, name: true, level: true },
        }),
      ])

      if (!year || !term) {
        throw new HttpError(
          400,
          'The selected academic year and term do not belong to this school',
        )
      }

      if (!classroom) {
        throw new HttpError(400, 'The selected class does not belong to this school')
      }

      const [classSubjects, enrollments, settings, nextTermRow] =
        await Promise.all([
          prisma.classSubject.findMany({
            where: {
              schoolId: actor.schoolId,
              classId: classroom.id,
              isActive: true,
              subject: { isArchived: false },
            },
            include: {
              subject: { select: { id: true, name: true, code: true } },
            },
            orderBy: [
              { sortOrder: 'asc' },
              { subject: { name: 'asc' } },
            ],
          }),
          prisma.pupilEnrollment.findMany({
            where: {
              schoolId: actor.schoolId,
              academicYearId: year.id,
              classId: classroom.id,
              status: 'ACTIVE',
              pupil: { status: 'ACTIVE' },
            },
            include: {
              pupil: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  otherNames: true,
                  admissionNumber: true,
                  gender: true,
                  photoReference: true,
                  photoUpdatedAt: true,
                  status: true,
                },
              },
            },
            orderBy: [
              { pupil: { lastName: 'asc' } },
              { pupil: { firstName: 'asc' } },
            ],
          }),
          prisma.reportSettings.findUnique({
            where: {
              schoolId_academicTermId: {
                schoolId: actor.schoolId,
                academicTermId: term.id,
              },
            },
          }),
          // The report reopening date comes from the configured next term:
          // the next sequence within the same academic year, or Term 1 of the
          // next academic year after a terminal term (never an assumed Term 4).
          term.sequence < 3
            ? prisma.academicTerm.findFirst({
                where: {
                  schoolId: actor.schoolId,
                  academicYearId: year.id,
                  sequence: term.sequence + 1,
                },
                orderBy: { startsOn: 'asc' },
                select: {
                  id: true,
                  academicYearId: true,
                  name: true,
                  sequence: true,
                  startsOn: true,
                  endsOn: true,
                },
              })
            : (async () => {
                const nextYear = await prisma.academicYear.findFirst({
                  where: {
                    schoolId: actor.schoolId,
                    startsOn: { gt: year.startsOn },
                  },
                  orderBy: [{ startsOn: 'asc' }, { id: 'asc' }],
                  select: { id: true },
                })

                if (!nextYear) {
                  return null
                }

                return prisma.academicTerm.findFirst({
                  where: {
                    schoolId: actor.schoolId,
                    academicYearId: nextYear.id,
                    sequence: 1,
                  },
                  orderBy: { startsOn: 'asc' },
                  select: {
                    id: true,
                    academicYearId: true,
                    name: true,
                    sequence: true,
                    startsOn: true,
                    endsOn: true,
                  },
                })
              })(),
        ])

      const pupilIds = enrollments.map((enrollment) => enrollment.pupilId)

      const [inputs, submissions, scores] = await Promise.all([
        pupilIds.length === 0
          ? Promise.resolve([])
          : prisma.reportInput.findMany({
              where: {
                schoolId: actor.schoolId,
                academicTermId: term.id,
                classId: classroom.id,
                pupilId: { in: pupilIds },
              },
              select: REPORT_INPUT_SELECT,
            }),
        prisma.resultSubmission.findMany({
          where: {
            schoolId: actor.schoolId,
            academicTermId: term.id,
            classId: classroom.id,
          },
          select: {
            subjectId: true,
            status: true,
            policySnapshot: true,
            gradingSnapshot: true,
            reviewedAt: true,
          },
        }),
        pupilIds.length === 0
          ? Promise.resolve([])
          : prisma.pupilSubjectScore.findMany({
              where: {
                schoolId: actor.schoolId,
                academicTermId: term.id,
                classId: classroom.id,
                pupilId: { in: pupilIds },
              },
              select: {
                pupilId: true,
                subjectId: true,
                sbaContribution: true,
                examContribution: true,
                finalScore: true,
                gradeLabel: true,
                gradeRemark: true,
                policySnapshot: true,
                gradingSnapshot: true,
                updatedAt: true,
              },
            }),
      ])

      const data: ReportGenerationData = {
        school: {
          ...school,
          closingDate: dateOnly(school.closingDate),
          reopeningDate: dateOnly(school.reopeningDate),
        },
        academicYear: {
          id: year.id,
          name: year.name,
          startsOn: dateOnly(year.startsOn) ?? '',
          endsOn: dateOnly(year.endsOn) ?? '',
        },
        academicTerm: {
          id: term.id,
          academicYearId: term.academicYearId,
          name: term.name,
          sequence: term.sequence,
          startsOn: dateOnly(term.startsOn) ?? '',
          endsOn: dateOnly(term.endsOn) ?? '',
        },
        nextTerm: nextTermRow
          ? {
              id: nextTermRow.id,
              academicYearId: nextTermRow.academicYearId,
              name: nextTermRow.name,
              sequence: nextTermRow.sequence,
              startsOn: dateOnly(nextTermRow.startsOn) ?? '',
              endsOn: dateOnly(nextTermRow.endsOn) ?? '',
            }
          : null,
        class: classroom,
        settings: settings ? mapSettings(settings) : null,
        subjects: classSubjects.map((classSubject) => ({
          id: classSubject.subject.id,
          name: classSubject.subject.name,
          code: classSubject.subject.code,
          sortOrder: classSubject.sortOrder,
        })),
        pupils: enrollments.map((enrollment) => ({
          id: enrollment.pupil.id,
          firstName: enrollment.pupil.firstName,
          lastName: enrollment.pupil.lastName,
          otherNames: enrollment.pupil.otherNames,
          admissionNumber: enrollment.pupil.admissionNumber,
          gender: enrollment.pupil.gender,
          photoReference: enrollment.pupil.photoReference,
          photoUpdatedAt: enrollment.pupil.photoUpdatedAt,
          status: enrollment.pupil.status,
          enrolledAt: enrollment.createdAt,
        })),
        inputs: inputs.map(mapInput),
        submissions: submissions.map((submission) => ({
          subjectId: submission.subjectId,
          status: submission.status,
          policySnapshot: submission.policySnapshot,
          gradingSnapshot: submission.gradingSnapshot,
          reviewedAt: submission.reviewedAt,
        })),
        scores: scores.map((score) => ({
          pupilId: score.pupilId,
          subjectId: score.subjectId,
          sbaContribution: decimalString(score.sbaContribution),
          examContribution: decimalString(score.examContribution),
          finalScore: decimalString(score.finalScore),
          gradeLabel: score.gradeLabel,
          gradeRemark: score.gradeRemark,
          policySnapshot: score.policySnapshot,
          gradingSnapshot: score.gradingSnapshot,
          updatedAt: score.updatedAt,
        })),
        onRoll: enrollments.length,
      }

      return data
    },

    async listClassesForTerm(actor, academicYearId, academicTermId) {
      const prisma = getPrismaClient()
      const term = await prisma.academicTerm.findFirst({
        where: {
          id: academicTermId,
          schoolId: actor.schoolId,
          academicYearId,
        },
        select: { id: true },
      })

      if (!term) {
        throw new HttpError(
          400,
          'The selected academic term does not belong to this school and academic year',
        )
      }

      const rows = await prisma.schoolClass.findMany({
        where: {
          schoolId: actor.schoolId,
          isArchived: false,
          enrollments: {
            some: { academicYearId, status: 'ACTIVE' },
          },
        },
        select: { id: true, name: true, level: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      })

      return rows.map(
        (row): ReportClassRecord => ({
          id: row.id,
          name: row.name,
          level: row.level,
        }),
      )
    },

    async getLatestVersionForPupil(actor, input) {
      const prisma = getPrismaClient()
      const card = await prisma.reportCard.findUnique({
        where: {
          schoolId_academicTermId_pupilId: {
            schoolId: actor.schoolId,
            academicTermId: input.academicTermId,
            pupilId: input.pupilId,
          },
        },
        include: {
          versions: {
            orderBy: { version: 'desc' },
            take: 1,
            include: {
              batch: { select: { id: true, releaseStatus: true } },
            },
          },
        },
      })

      const latest = card?.versions[0]

      if (!card || !latest) {
        return null
      }

      return {
        reportCardId: card.id,
        version: latest.version,
        snapshot: latest.snapshot,
        storageKey: latest.storageKey,
        checksum: latest.checksum,
        batchId: latest.batch?.id ?? null,
        releaseStatus:
          (latest.batch?.releaseStatus as ReportReleaseStatus | undefined) ??
          null,
      }
    },

    async createBatch(actor, input, auditContext) {
      const prisma = getPrismaClient()
      const row = await prisma.reportGenerationBatch.create({
        data: {
          schoolId: actor.schoolId,
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          classId: input.classId,
          scope: input.scope,
          status: input.status ?? 'PENDING',
          releaseStatus: input.releaseStatus ?? 'GENERATED',
          requestedByMembershipId: actor.membershipId,
          requestedPupilCount: input.requestedPupilCount,
          canonicalKey: input.canonicalKey ?? null,
          sourceFingerprint: input.sourceFingerprint ?? null,
          submittedAt: input.submittedAt ?? null,
          submittedByMembershipId: input.submittedByMembershipId ?? null,
        },
      })

      await audit(
        prisma,
        actor.schoolId,
        auditContext,
        input.auditAction ?? 'REPORT_BATCH_REQUESTED',
        'ReportGenerationBatch',
        row.id,
        {
          scope: row.scope,
          classId: row.classId,
          requestedPupilCount: row.requestedPupilCount,
          releaseStatus: row.releaseStatus,
        },
      )

      return mapReportBatch(row)
    },

    async createRequestBatch(actor, input, auditContext) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        // Serialise concurrent request submissions for the same reporting
        // period. The key is tenant-scoped, so unrelated schools never wait.
        const lockKey = `report-request:${actor.schoolId}:${input.academicYearId}:${input.academicTermId}`
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`

        const existingRows = await tx.reportGenerationBatch.findMany({
          where: {
            schoolId: actor.schoolId,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
          },
          orderBy: { createdAt: 'desc' },
        })
        const blocking = existingRows
          .map(mapReportBatch)
          .find(blocksNewTermRequest)

        if (blocking) {
          throw new HttpError(
            409,
            'A report-generation request for this term is already awaiting generation.',
            { batchId: blocking.id },
          )
        }

        const row = await tx.reportGenerationBatch.create({
          data: {
            schoolId: actor.schoolId,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
            classId: input.classId,
            scope: input.scope,
            status: input.status ?? 'PENDING',
            releaseStatus: input.releaseStatus ?? 'GENERATED',
            requestedByMembershipId: actor.membershipId,
            requestedPupilCount: input.requestedPupilCount,
            canonicalKey: input.canonicalKey ?? null,
            sourceFingerprint: input.sourceFingerprint ?? null,
            submittedAt: input.submittedAt ?? null,
            submittedByMembershipId: input.submittedByMembershipId ?? null,
          },
        })

        await audit(
          tx,
          actor.schoolId,
          auditContext,
          input.auditAction ?? 'REPORT_BATCH_REQUESTED',
          'ReportGenerationBatch',
          row.id,
          {
            scope: row.scope,
            classId: row.classId,
            requestedPupilCount: row.requestedPupilCount,
            releaseStatus: row.releaseStatus,
          },
        )

        return mapReportBatch(row)
      })
    },

    async ensureCanonicalBatch(actor, input, auditContext) {
      const prisma = getPrismaClient()
      const canonicalKey = input.canonicalKey

      return prisma.$transaction(async (tx) => {
        const lockKey = `report-canonical:${canonicalKey}`
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`

        const legacyScope =
          input.scope === 'INDIVIDUAL'
            ? []
            : [
                {
                  canonicalKey: null,
                  scope: input.scope,
                  classId: input.classId ?? null,
                },
              ]
        const rows = await tx.reportGenerationBatch.findMany({
          where: {
            schoolId: actor.schoolId,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
            OR: [
              { canonicalKey },
              ...legacyScope,
              ...(input.preferredBatchId
                ? [{ id: input.preferredBatchId, canonicalKey: null }]
                : []),
            ],
          },
          orderBy: { createdAt: 'asc' },
        })

        const score = (row: (typeof rows)[number]): number => {
          if (row.canonicalKey === canonicalKey) return 1000
          if (input.preferredBatchId && row.id === input.preferredBatchId) {
            return 900
          }
          if (row.releaseStatus === 'RELEASED') return 500
          if (row.status === 'COMPLETED') return 400
          if (row.status === 'RUNNING') return 300
          if (row.status === 'COMPLETED_WITH_FAILURES') return 200
          if (row.status === 'PENDING') return 150
          if (row.status === 'FAILED') return 100
          return 0
        }

        const selectable = rows.filter((row) => row.status !== 'SUPERSEDED' || row.canonicalKey === canonicalKey)
        selectable.sort((left, right) => {
          const delta = score(right) - score(left)
          if (delta !== 0) return delta
          return left.createdAt.getTime() - right.createdAt.getTime()
        })
        const selected = selectable[0]

        if (!selected) {
          const row = await tx.reportGenerationBatch.create({
            data: {
              schoolId: actor.schoolId,
              academicYearId: input.academicYearId,
              academicTermId: input.academicTermId,
              classId: input.classId,
              scope: input.scope,
              status: input.status ?? 'PENDING',
              releaseStatus: input.releaseStatus ?? 'GENERATED',
              requestedByMembershipId: actor.membershipId,
              requestedPupilCount: input.requestedPupilCount,
              canonicalKey,
              sourceFingerprint: input.sourceFingerprint ?? null,
              submittedAt: input.submittedAt ?? null,
              submittedByMembershipId: input.submittedByMembershipId ?? null,
            },
          })

          await audit(
            tx,
            actor.schoolId,
            auditContext,
            input.auditAction ?? 'REPORT_BATCH_REQUESTED',
            'ReportGenerationBatch',
            row.id,
            {
              scope: row.scope,
              classId: row.classId,
              requestedPupilCount: row.requestedPupilCount,
              releaseStatus: row.releaseStatus,
              canonicalKey,
            },
          )

          return {
            batch: mapReportBatch(row),
            created: true,
            supersededBatchIds: [],
          }
        }

        const canonical = await tx.reportGenerationBatch.update({
          where: { id: selected.id },
          data: {
            canonicalKey,
            ...(input.sourceFingerprint === undefined
              ? {}
              : { sourceFingerprint: input.sourceFingerprint }),
          },
        })

        const duplicates = rows.filter(
          (row) => row.id !== selected.id && row.status !== 'SUPERSEDED',
        )
        const now = new Date()

        for (const duplicate of duplicates) {
          await tx.reportGenerationBatch.update({
            where: { id: duplicate.id },
            data: {
              status: 'SUPERSEDED',
              canonicalBatchId: selected.id,
              supersededAt: now,
              supersededReason: 'CONSOLIDATED_CANONICAL',
            },
          })
        }

        if (duplicates.length > 0) {
          await audit(
            tx,
            actor.schoolId,
            auditContext,
            'REPORT_BATCH_CONSOLIDATED',
            'ReportGenerationBatch',
            selected.id,
            {
              canonicalKey,
              supersededBatchIds: duplicates.map((row) => row.id),
            },
          )
        }

        return {
          batch: mapReportBatch(canonical),
          created: false,
          supersededBatchIds: duplicates.map((row) => row.id),
        }
      })
    },

    async prepareCanonicalBatchRun(actor, batchId, input) {
      const prisma = getPrismaClient()
      return prisma.$transaction(async (tx) => {
        // Serialise preparation with concurrent Generate/retry clicks. A
        // process already RUNNING must never be reset to PENDING by a second
        // caller that read the row before the first claim succeeded.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`report-batch-prepare:${batchId}`}))`
        const existing = await tx.reportGenerationBatch.findFirst({
          where: { id: batchId, schoolId: actor.schoolId },
        })
        if (!existing) {
          throw new HttpError(404, 'Report generation batch not found')
        }
        if (existing.status === 'SUPERSEDED') {
          throw new HttpError(
            409,
            'This historical report batch was consolidated into the canonical batch.',
            { canonicalBatchId: existing.canonicalBatchId },
          )
        }
        if (existing.status === 'RUNNING') {
          return mapReportBatch(existing)
        }

        await tx.reportGenerationFailure.updateMany({
          where: {
            schoolId: actor.schoolId,
            batchId,
            clearedAt: null,
          },
          data: { clearedAt: new Date() },
        })

        const row = await tx.reportGenerationBatch.update({
          where: { id: batchId },
          data: {
            status: 'PENDING',
            requestedPupilCount: input.requestedPupilCount,
            generatedCount: 0,
            skippedCount: 0,
            failedCount: 0,
            fatalError: null,
            startedAt: null,
            completedAt: null,
          },
        })
        return mapReportBatch(row)
      })
    },

    async listLatestVersionsForTerm(actor, academicTermId, pupilIds) {
      const rows = await getPrismaClient().reportCard.findMany({
        where: {
          schoolId: actor.schoolId,
          academicTermId,
          ...(pupilIds ? { pupilId: { in: pupilIds } } : {}),
        },
        select: {
          id: true,
          pupilId: true,
          versions: {
            orderBy: { version: 'desc' },
            take: 1,
            select: {
              version: true,
              snapshot: true,
              batchId: true,
              storageKey: true,
              checksum: true,
              batch: { select: { releaseStatus: true } },
            },
          },
        },
      })

      return rows
        .filter((row) => row.versions.length > 0)
        .map((row) => {
          const version = row.versions[0]!
          return {
            reportCardId: row.id,
            pupilId: row.pupilId,
            version: version.version,
            fingerprint: snapshotFingerprint(version.snapshot),
            batchId: version.batchId,
            releaseStatus:
              (version.batch?.releaseStatus as ReportReleaseStatus | null) ??
              null,
            storageKey: version.storageKey,
            checksum: version.checksum,
          }
        })
    },

    async listCanonicalCandidates(filter) {
      const rows = await getPrismaClient().reportGenerationBatch.findMany({
        where: {
          ...(filter.schoolId ? { schoolId: filter.schoolId } : {}),
          ...(filter.academicYearId
            ? { academicYearId: filter.academicYearId }
            : {}),
          ...(filter.academicTermId
            ? { academicTermId: filter.academicTermId }
            : {}),
        },
        orderBy: [{ createdAt: 'asc' }],
      })
      return rows.map(mapReportBatch)
    },

    async countActiveRefreshTasks(batchId) {
      const rows = await getPrismaClient().reportRefreshTask.findMany({
        where: {
          batchId,
          status: { in: ['PENDING', 'QUEUED', 'RUNNING', 'FAILED'] },
        },
        select: {
          status: true,
          lastError: true,
          attempts: true,
          leaseExpiresAt: true,
          nextAttemptAt: true,
          permanentFailure: true,
        },
      })
      const now = new Date()
      return {
        pending: rows.filter(
          (row) => row.status === 'PENDING' || row.status === 'QUEUED',
        ).length,
        processing: rows.filter(
          (row) =>
            row.status === 'RUNNING' &&
            row.leaseExpiresAt !== null &&
            row.leaseExpiresAt.getTime() > now.getTime(),
        ).length,
        awaitingAcceptance: rows.filter(
          (row) =>
            row.status === 'FAILED' &&
            (row.lastError ?? '').startsWith('AWAITING_ACCEPTANCE'),
        ).length,
        retryScheduled: rows.filter(
          (row) =>
            (row.status === 'RUNNING' &&
              (row.leaseExpiresAt === null ||
                row.leaseExpiresAt.getTime() <= now.getTime())) ||
            (row.status === 'FAILED' &&
              !row.permanentFailure &&
              !(row.lastError ?? '').startsWith('AWAITING_ACCEPTANCE') &&
              row.attempts < 3),
        ).length,
        failed: rows.filter(
          (row) =>
            row.status === 'FAILED' &&
            !(row.lastError ?? '').startsWith('AWAITING_ACCEPTANCE') &&
            (row.permanentFailure || row.attempts >= 3),
        ).length,
      }
    },

    async listRefreshSweepScopes(limit) {
      const rows = await getPrismaClient().reportCard.findMany({
        where: {
          versions: {
            some: { batch: { releaseStatus: 'RELEASED' } },
          },
        },
        select: {
          schoolId: true,
          academicYearId: true,
          academicTermId: true,
          classId: true,
        },
        distinct: ['schoolId', 'academicYearId', 'academicTermId', 'classId'],
        orderBy: [
          { schoolId: 'asc' },
          { academicYearId: 'asc' },
          { academicTermId: 'asc' },
          { classId: 'asc' },
        ],
        take: Math.max(1, Math.min(limit, 50)),
      })
      return rows
    },

    async markBatchRunning(actor, batchId, requestedPupilCount) {
      const prisma = getPrismaClient()
      // Claim the batch atomically. A concurrent click sees the RUNNING (or
      // already-completed) row and cannot start a second generation run.
      const result = await prisma.reportGenerationBatch.updateMany({
        where: {
          id: batchId,
          schoolId: actor.schoolId,
          status: { in: ['PENDING', 'FAILED', 'COMPLETED_WITH_FAILURES'] },
        },
        data: {
          status: 'RUNNING',
          startedAt: new Date(),
          ...(requestedPupilCount === undefined ? {} : { requestedPupilCount }),
        },
      })

      if (result.count === 0) {
        const exists = await prisma.reportGenerationBatch.findFirst({
          where: { id: batchId, schoolId: actor.schoolId },
          select: { id: true },
        })

        if (!exists) {
          throw new HttpError(404, 'Report generation batch not found')
        }

        throw new HttpError(
          409,
          'Report generation is already running or this request has already been generated.',
        )
      }
    },

    async recordBatchEvent(actor, batchId, action, metadata, auditContext) {
      const prisma = getPrismaClient()
      await audit(
        prisma,
        actor.schoolId,
        auditContext ?? {
          actorUserId: actor.userId,
          actorMembershipId: actor.membershipId,
        },
        action,
        'ReportGenerationBatch',
        batchId,
        metadata,
      )
    },

    async claimBatchGeneration(actor, batchId, input): Promise<ReportBatchClaimResult> {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ReportGenerationBatch" WHERE "id" = CAST(${batchId} AS uuid) FOR UPDATE`
        const row = await tx.reportGenerationBatch.findFirst({
          where: { id: batchId, schoolId: actor.schoolId },
        })

        if (!row) {
          throw new HttpError(404, 'Report generation batch not found')
        }

        if (row.status === 'RUNNING') {
          return { outcome: 'ALREADY_RUNNING', batch: mapReportBatch(row) }
        }

        if (row.status === 'COMPLETED') {
          if (input.mode === 'generate') {
            return { outcome: 'ALREADY_COMPLETED', batch: mapReportBatch(row) }
          }

          throw new HttpError(
            409,
            'This request has already generated every required report.',
          )
        }

        const mode = input.mode
        let failedCount: number

        if (mode === 'retry') {
          if (
            row.status !== 'COMPLETED_WITH_FAILURES' &&
            row.status !== 'FAILED'
          ) {
            throw new HttpError(
              409,
              'Only a request with failed reports can be retried.',
            )
          }

          const requestedPupilIds =
            input.pupilIds && input.pupilIds.length > 0
              ? new Set(input.pupilIds)
              : null
          const allActiveFailures =
            await tx.reportGenerationFailure.findMany({
              where: {
                schoolId: actor.schoolId,
                batchId,
                clearedAt: null,
              },
              select: { id: true, pupilId: true },
            })

          if (requestedPupilIds !== null) {
            const missing = [...requestedPupilIds].filter(
              (pupilId) =>
                !allActiveFailures.some(
                  (failure) => failure.pupilId === pupilId,
                ),
            )

            if (missing.length > 0) {
              throw new HttpError(
                404,
                'The selected pupil has no active generation failure to retry.',
              )
            }
          }

          const activeFailures = allActiveFailures.filter(
            (failure) =>
              requestedPupilIds === null ||
              (failure.pupilId !== null &&
                requestedPupilIds.has(failure.pupilId)),
          )

          if (
            activeFailures.length === 0 &&
            requestedPupilIds === null &&
            !(row.status === 'FAILED' && row.fatalError)
          ) {
            throw new HttpError(
              400,
              'This request has no generation failures to retry. Correct the records and use Generate Reports to re-evaluate eligibility.',
            )
          }

          // Soft-clear every selected active failure row (all active rows for
          // a batch retry, only the selected pupil's rows for an individual
          // retry). Legacy eligibility codes are retryable now that missing
          // inputs render as placeholders, while genuinely invalid data will
          // be recorded again with diagnostics if it still fails after retry.
          if (activeFailures.length > 0) {
            await tx.reportGenerationFailure.updateMany({
              where: {
                schoolId: actor.schoolId,
                batchId,
                clearedAt: null,
                id: { in: activeFailures.map((failure) => failure.id) },
              },
              data: { clearedAt: new Date() },
            })
          }
          const distinctPupils = new Set(
            activeFailures
              .map((failure) => failure.pupilId)
              .filter((pupilId): pupilId is string => Boolean(pupilId)),
          ).size
          failedCount = Math.max(0, row.failedCount - distinctPupils)
        } else {
          if (
            row.status !== 'PENDING' &&
            row.status !== 'FAILED' &&
            row.status !== 'COMPLETED_WITH_FAILURES'
          ) {
            throw new HttpError(
              409,
              'This request has already been generated and cannot be generated again.',
            )
          }

          await tx.reportGenerationFailure.updateMany({
            where: {
              schoolId: actor.schoolId,
              batchId,
              clearedAt: null,
            },
            data: { clearedAt: new Date() },
          })
          failedCount = 0
        }

        const now = new Date()
        const updated = await tx.reportGenerationBatch.update({
          where: { id: batchId },
          data: {
            status: 'RUNNING',
            failedCount,
            fatalError: null,
            completedAt: null,
            startedAt: row.startedAt ?? now,
            ...(input.requestedPupilCount === undefined
              ? {}
              : { requestedPupilCount: input.requestedPupilCount }),
          },
        })

        await audit(
          tx,
          actor.schoolId,
          input.audit,
          mode === 'retry'
            ? 'REPORT_GENERATION_RETRIED'
            : 'REPORT_GENERATION_QUEUED',
          'ReportGenerationBatch',
          batchId,
          {
            mode,
            previousStatus: row.status,
            requestedPupilCount: updated.requestedPupilCount,
          },
        )

        return { outcome: 'CLAIMED', batch: mapReportBatch(updated) }
      })
    },

    async updateBatchProgress(actor, batchId, progress, auditContext) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        const updated = await tx.reportGenerationBatch.update({
          where: { id: batchId, schoolId: actor.schoolId },
          data: {
            generatedCount: progress.generatedCount,
            skippedCount: progress.skippedCount,
            failedCount: progress.failedCount,
          },
        })

        await audit(
          tx,
          actor.schoolId,
          auditContext ?? {
            actorUserId: actor.userId,
            actorMembershipId: actor.membershipId,
          },
          'REPORT_GENERATION_PROGRESS',
          'ReportGenerationBatch',
          batchId,
          {
            generatedCount: progress.generatedCount,
            skippedCount: progress.skippedCount,
            failedCount: progress.failedCount,
            processingCount: progress.processingCount,
            totalEligible: progress.totalEligible ?? updated.requestedPupilCount,
            lastProgressUpdate: new Date().toISOString(),
          },
        )

        return mapReportBatch(updated)
      })
    },

    async listSkippedPupils(actor, batchId) {
      const rows = await getPrismaClient().auditLog.findMany({
        where: {
          schoolId: actor.schoolId,
          entityType: 'ReportGenerationBatch',
          entityId: batchId,
          action: 'REPORT_PUPIL_SKIPPED',
        },
        orderBy: { createdAt: 'asc' },
      })

      const skips: ReportSkippedPupil[] = []

      for (const row of rows) {
        const metadata =
          typeof row.metadata === 'object' && row.metadata !== null
            ? (row.metadata as Record<string, unknown>)
            : {}
        const pupilId = metadata.pupilId

        if (typeof pupilId !== 'string') {
          continue
        }

        skips.push({
          pupilId,
          fingerprint:
            typeof metadata.fingerprint === 'string'
              ? metadata.fingerprint
              : null,
          version:
            typeof metadata.version === 'number' ? metadata.version : null,
          recordedAt: row.createdAt,
        })
      }

      return skips
    },

    async listRunnableBatches(limit) {
      const rows = await getPrismaClient().reportGenerationBatch.findMany({
        where: {
          status: 'RUNNING',
          OR: [
            { releaseStatus: { notIn: ['RELEASED', 'ON_HOLD', 'RETURNED'] } },
            { releaseStatus: 'RELEASED', canonicalKey: { not: null } },
          ],
        },
        orderBy: { updatedAt: 'asc' },
        take: Math.max(1, limit),
        select: { id: true, schoolId: true },
      })

      return rows satisfies ReportRunnableBatch[]
    },

    async getBatchForWorker(batchId) {
      const prisma = getPrismaClient()
      const row = await prisma.reportGenerationBatch.findUnique({
        where: { id: batchId },
        include: {
          class: { select: { name: true } },
          academicTerm: { select: { name: true } },
          failures: {
            where: { clearedAt: null },
            orderBy: [{ createdAt: 'asc' }],
            include: {
              pupil: {
                select: {
                  firstName: true,
                  lastName: true,
                  otherNames: true,
                },
              },
            },
          },
          versions: {
            orderBy: [{ generatedAt: 'desc' }],
            include: {
              reportCard: {
                include: {
                  pupil: {
                    select: {
                      firstName: true,
                      lastName: true,
                      otherNames: true,
                    },
                  },
                },
              },
            },
          },
        },
      })

      if (!row) {
        return null
      }

      return {
        ...mapReportBatch(row),
        className: row.class?.name ?? null,
        academicTermName: row.academicTerm.name,
        failures: row.failures.map((failure) =>
          mapFailureRow(
            failure,
            failure.pupil ? fullName(failure.pupil) : null,
          ),
        ),
        versions: row.versions.map((version) => ({
          id: version.id,
          reportCardId: version.reportCardId,
          pupilId: version.reportCard.pupilId,
          pupilName: fullName(version.reportCard.pupil),
          classId: version.reportCard.classId,
          version: version.version,
          generatedAt: version.generatedAt,
          fingerprint: snapshotFingerprint(version.snapshot),
          acceptedResultCount: acceptedSubmissionsFromSnapshot(
            version.snapshot,
          ),
        })),
      } satisfies ReportBatchDetail
    },

    async getGenerationActor(batchId) {
      const row = await getPrismaClient().auditLog.findFirst({
        where: {
          entityType: 'ReportGenerationBatch',
          entityId: batchId,
          action: { in: ['REPORT_GENERATION_QUEUED', 'REPORT_GENERATION_RETRIED'] },
          actorUserId: { not: null },
        },
        orderBy: { createdAt: 'desc' },
        select: { actorUserId: true },
      })

      return row?.actorUserId ?? null
    },

    async deleteFailures(actor, batchId, pupilIds) {
      if (pupilIds.length === 0) {
        return
      }

      const prisma = getPrismaClient()
      // Soft-clear rather than delete so attempt counts, lastAttemptAt and
      // audit history survive a retry that later succeeds.
      await prisma.reportGenerationFailure.updateMany({
        where: {
          schoolId: actor.schoolId,
          batchId,
          pupilId: { in: pupilIds },
          clearedAt: null,
        },
        data: { clearedAt: new Date() },
      })
    },

    async recordReportAccess(actor, reportCardId, action, auditContext) {
      const prisma = getPrismaClient()
      await audit(
        prisma,
        actor.schoolId,
        auditContext,
        action,
        'ReportCard',
        reportCardId,
        { role: actor.role },
      )
    },

    async completeBatch(actor, batchId, result) {
      const prisma = getPrismaClient()
      const row = await prisma.reportGenerationBatch.update({
        where: { id: batchId, schoolId: actor.schoolId },
        data: {
          status: result.status,
          generatedCount: result.generatedCount,
          skippedCount: result.skippedCount,
          failedCount: result.failedCount,
          fatalError: result.fatalError ?? null,
          completedAt: new Date(),
        },
      })

      return mapReportBatch(row)
    },

    async recordFailure(actor, input: ReportFailureRecordInput) {
      const prisma = getPrismaClient()
      const diagnostic = failureDiagnosticFor(
        input.code,
        (input.stage as ReportFailureStage | null) ?? undefined,
      )
      const now = new Date()

      return prisma.$transaction(async (tx) => {
        const lockKey = `report-failure:${actor.schoolId}:${input.batchId}:${input.pupilId ?? 'batch'}`
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`

        const existing = await tx.reportGenerationFailure.findFirst({
          where: {
            schoolId: actor.schoolId,
            batchId: input.batchId,
            pupilId: input.pupilId,
          },
          orderBy: [{ lastAttemptAt: 'desc' }, { createdAt: 'desc' }],
        })

        const data = {
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          classId: input.classId,
          code: input.code,
          message: input.message,
          stage: diagnostic.stage,
          category: diagnostic.category,
          retryable: diagnostic.retryable,
          missingInput: diagnostic.missingInput,
          lastAttemptAt: now,
          pupilName: input.pupilName ?? existing?.pupilName ?? null,
          clearedAt: null,
        }

        const row = existing
          ? await tx.reportGenerationFailure.update({
              where: { id: existing.id },
              data: {
                ...data,
                attemptCount: { increment: 1 },
              },
            })
          : await tx.reportGenerationFailure.create({
              data: {
                schoolId: actor.schoolId,
                batchId: input.batchId,
                pupilId: input.pupilId,
                ...data,
                attemptCount: 1,
              },
            })

        return mapFailureRow(row, null)
      })
    },

    async saveGeneratedReport(actor, input, auditContext) {
      const prisma = getPrismaClient()

      return prisma.$transaction(async (tx) => {
        // Idempotency per (batch, pupil): two workers or a resumed invocation
        // can never create a second report version for the same pupil in one
        // batch. The existing version is returned so the caller can clean up
        // any orphaned upload it just made.
        const lockKey = `report-version:${actor.schoolId}:${input.batchId}:${input.pupilId}`
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`

        // Historical duplicate rows consolidated into a canonical process are
        // immutable: never write a new version into a SUPERSEDED batch.
        const batch = await tx.reportGenerationBatch.findFirst({
          where: { id: input.batchId, schoolId: actor.schoolId },
          select: { status: true, canonicalBatchId: true },
        })
        if (batch?.status === 'SUPERSEDED') {
          throw new HttpError(
            409,
            'This historical report batch was consolidated into the canonical batch.',
            { canonicalBatchId: batch.canonicalBatchId },
          )
        }

        const incomingFingerprint = snapshotFingerprint(input.snapshot)
        const existing = await tx.reportCardVersion.findFirst({
          where: {
            schoolId: actor.schoolId,
            batchId: input.batchId,
            reportCard: { pupilId: input.pupilId },
          },
          orderBy: { version: 'desc' },
          include: versionGeneratorInclude,
        })

        if (
          existing &&
          !input.allowNewVersion &&
          snapshotsHaveSameContent(existing.snapshot, input.snapshot)
        ) {
          // Deterministic version rule: identical rendered content (even on a
          // retry or a repeated canonical run) reuses the valid existing PDF.
          // A genuinely changed snapshot or an authorised released refresh
          // creates exactly one new immutable version.
          return mapVersion(existing, generatorName(existing))
        }

        const generationActorType =
          actor.role === 'PLATFORM_SUPER_ADMIN'
            ? auditContext.actorUserId
              ? 'PLATFORM_SUPER_ADMIN'
              : 'AUTOMATIC_WORKER'
            : 'SCHOOL_STAFF'
        let generationActorName: string | null =
          generationActorType === 'AUTOMATIC_WORKER'
            ? 'Automatic report worker'
            : generationActorType === 'PLATFORM_SUPER_ADMIN'
              ? 'Platform Super Admin'
              : null
        if (
          generationActorType === 'PLATFORM_SUPER_ADMIN' &&
          auditContext.actorUserId
        ) {
          const user = await tx.user.findUnique({
            where: { id: auditContext.actorUserId },
            select: { firstName: true, lastName: true },
          })
          if (user) {
            const name = `${user.firstName} ${user.lastName}`.trim()
            if (name.length > 0) generationActorName = name
          }
        }

        const card = await tx.reportCard.upsert({
          where: {
            schoolId_academicTermId_pupilId: {
              schoolId: actor.schoolId,
              academicTermId: input.academicTermId,
              pupilId: input.pupilId,
            },
          },
          create: {
            schoolId: actor.schoolId,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
            classId: input.classId,
            pupilId: input.pupilId,
            currentVersion: 0,
            createdByMembershipId: actor.membershipId,
          },
          update: {},
        })

        const incremented = await tx.reportCard.update({
          where: { id: card.id },
          data: { currentVersion: { increment: 1 } },
          select: { currentVersion: true },
        })

        const row = await tx.reportCardVersion.create({
          data: {
            id: input.versionId,
            schoolId: actor.schoolId,
            reportCardId: card.id,
            batchId: input.batchId,
            version: incremented.currentVersion,
            snapshot: jsonValue(input.snapshot),
            storageKey: input.storageKey,
            checksum: input.checksum,
            byteSize: input.byteSize,
            pageCount: input.pageCount,
            generatedByMembershipId: actor.membershipId,
            generationActorType,
            generationActorName,
            sourceFingerprint: incomingFingerprint,
            releasedStorageKey: input.releasedArtifact?.storageKey ?? null,
            releasedChecksum: input.releasedArtifact?.checksum ?? null,
            releasedByteSize: input.releasedArtifact?.byteSize ?? null,
          },
          include: versionGeneratorInclude,
        })

        await audit(
          tx,
          actor.schoolId,
          auditContext,
          'REPORT_VERSION_GENERATED',
          'ReportCardVersion',
          row.id,
          {
            reportCardId: card.id,
            pupilId: input.pupilId,
            version: row.version,
            checksum: row.checksum,
            batchId: input.batchId,
          },
        )

        return mapVersion(row, generatorName(row))
      })
    },

    async setReleasedArtifact(actor, versionId, artifact) {
      await getPrismaClient().reportCardVersion.updateMany({
        where: { id: versionId, schoolId: actor.schoolId },
        data: {
          releasedStorageKey: artifact.storageKey,
          releasedChecksum: artifact.checksum,
          releasedByteSize: artifact.byteSize,
        },
      })
    },

    async listCards(actor, filter) {
      const prisma = getPrismaClient()
      const where: Prisma.ReportCardWhereInput = {
        schoolId: actor.schoolId,
        ...(filter.academicTermId
          ? { academicTermId: filter.academicTermId }
          : {}),
        ...(filter.classId ? { classId: filter.classId } : {}),
        ...(filter.accessibleClassIds
          ? { classId: { in: filter.accessibleClassIds } }
          : {}),
        ...(filter.releasedOnly
          ? {
              versions: {
                some: { batch: { releaseStatus: 'RELEASED' } },
              },
            }
          : {}),
      }

      const rows = await prisma.reportCard.findMany({
        where,
        include: {
          class: { select: { name: true } },
          school: { select: { name: true } },
          academicYear: { select: { name: true } },
          academicTerm: { select: { name: true } },
          pupil: {
            select: {
              firstName: true,
              lastName: true,
              otherNames: true,
              admissionNumber: true,
            },
          },
          _count: { select: { versions: true } },
        },
        orderBy: [
          { class: { sortOrder: 'asc' } },
          { pupil: { lastName: 'asc' } },
          { pupil: { firstName: 'asc' } },
        ],
      })

      return rows.map(
        (row): ReportCardRecord => ({
          id: row.id,
          schoolId: row.schoolId,
          academicYearId: row.academicYearId,
          academicTermId: row.academicTermId,
          classId: row.classId,
          className: row.class.name,
          schoolName: row.school.name,
          academicYearName: row.academicYear.name,
          academicTermName: row.academicTerm.name,
          pupilId: row.pupilId,
          pupilName: fullName(row.pupil),
          admissionNumber: row.pupil.admissionNumber,
          currentVersion: row.currentVersion,
          versionCount: row._count.versions,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        }),
      )
    },

    async listCollectionSources(actor, filter, options) {
      const prisma = getPrismaClient()
      const includeSnapshot = options?.includeSnapshot ?? false
      const where: Prisma.ReportCardWhereInput = {
        schoolId: actor.schoolId,
        academicTermId: filter.academicTermId,
        ...(filter.classId ? { classId: filter.classId } : {}),
      }
      const orderBy: Prisma.ReportCardOrderByWithRelationInput[] = [
        { class: { sortOrder: 'asc' } },
        { pupil: { lastName: 'asc' } },
        { pupil: { firstName: 'asc' } },
      ]
      const cardSelect = {
        id: true,
        schoolId: true,
        academicYearId: true,
        academicTermId: true,
        classId: true,
        pupilId: true,
        currentVersion: true,
        createdAt: true,
        updatedAt: true,
        class: { select: { name: true } },
        school: { select: { name: true } },
        academicYear: { select: { name: true } },
        academicTerm: { select: { name: true } },
        pupil: {
          select: {
            firstName: true,
            lastName: true,
            otherNames: true,
            admissionNumber: true,
          },
        },
      } satisfies Prisma.ReportCardSelect

      if (includeSnapshot) {
        const rows = await prisma.reportCard.findMany({
          where,
          orderBy,
          select: {
            ...cardSelect,
            versions: {
              orderBy: { version: 'desc' },
              include: versionGeneratorInclude,
            },
          },
        })

        return rows.map((row) => ({
          card: mapCollectionCard(row, row.versions.length),
          versions: row.versions.map((version) =>
            mapVersion(version, generatorName(version)),
          ),
        }))
      }

      const rows = await prisma.reportCard.findMany({
        where,
        orderBy,
        select: {
          ...cardSelect,
          versions: {
            orderBy: { version: 'desc' },
            select: collectionVersionSelect,
          },
        },
      })

      return rows.map((row) => ({
        card: mapCollectionCard(row, row.versions.length),
        versions: row.versions.map((version) =>
          mapVersion({ ...version, snapshot: null }, generatorName(version)),
        ),
      }))
    },

    async getCard(actor, reportCardId) {
      const prisma = getPrismaClient()
      const row = await prisma.reportCard.findFirst({
        where: { id: reportCardId, schoolId: actor.schoolId },
        include: {
          class: { select: { name: true } },
          school: { select: { name: true } },
          academicYear: { select: { name: true } },
          academicTerm: { select: { name: true } },
          pupil: {
            select: {
              firstName: true,
              lastName: true,
              otherNames: true,
              admissionNumber: true,
            },
          },
          versions: {
            orderBy: { version: 'desc' },
            include: versionGeneratorInclude,
          },
        },
      })

      if (!row) {
        return null
      }

      const input = await prisma.reportInput.findUnique({
        where: {
          schoolId_academicTermId_pupilId: {
            schoolId: actor.schoolId,
            academicTermId: row.academicTermId,
            pupilId: row.pupilId,
          },
        },
        select: REPORT_INPUT_SELECT,
      })

      return {
        card: {
          id: row.id,
          schoolId: row.schoolId,
          academicYearId: row.academicYearId,
          academicTermId: row.academicTermId,
          classId: row.classId,
          className: row.class.name,
          schoolName: row.school.name,
          academicYearName: row.academicYear.name,
          academicTermName: row.academicTerm.name,
          pupilId: row.pupilId,
          pupilName: fullName(row.pupil),
          admissionNumber: row.pupil.admissionNumber,
          currentVersion: row.currentVersion,
          versionCount: row.versions.length,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        },
        versions: row.versions.map((version) =>
          mapVersion(version, generatorName(version)),
        ),
        input: input ? mapInput(input) : null,
      }
    },

    async getVersion(actor, reportCardId, version) {
      const prisma = getPrismaClient()
      const card = await prisma.reportCard.findFirst({
        where: { id: reportCardId, schoolId: actor.schoolId },
        include: {
          class: { select: { name: true } },
          school: { select: { name: true } },
          academicYear: { select: { name: true } },
          academicTerm: { select: { name: true } },
          pupil: {
            select: {
              firstName: true,
              lastName: true,
              otherNames: true,
              admissionNumber: true,
            },
          },
        },
      })

      if (!card) {
        return null
      }

      const row = await prisma.reportCardVersion.findUnique({
        where: {
          reportCardId_version: { reportCardId, version },
        },
        include: versionGeneratorInclude,
      })

      if (!row || row.schoolId !== actor.schoolId) {
        return null
      }

      return {
        card: {
          id: card.id,
          schoolId: card.schoolId,
          academicYearId: card.academicYearId,
          academicTermId: card.academicTermId,
          classId: card.classId,
          className: card.class.name,
          schoolName: card.school.name,
          academicYearName: card.academicYear.name,
          academicTermName: card.academicTerm.name,
          pupilId: card.pupilId,
          pupilName: fullName(card.pupil),
          admissionNumber: card.pupil.admissionNumber,
          currentVersion: card.currentVersion,
          versionCount: card.currentVersion,
          createdAt: card.createdAt,
          updatedAt: card.updatedAt,
        },
        version: mapVersion(row, generatorName(row)),
        storageKey: row.storageKey,
      }
    },

    async getVersionsForCards(actor, refs) {
      if (refs.length === 0) {
        return []
      }

      const requested = new Map(
        refs.map((ref) => [`${ref.reportCardId}:${ref.version}`, ref]),
      )
      const rows = await getPrismaClient().reportCardVersion.findMany({
        where: {
          schoolId: actor.schoolId,
          OR: refs.map((ref) => ({
            reportCardId: ref.reportCardId,
            version: ref.version,
          })),
        },
        include: {
          ...versionGeneratorInclude,
          reportCard: {
            include: {
              class: { select: { name: true } },
              school: { select: { name: true } },
              academicYear: { select: { name: true } },
              academicTerm: { select: { name: true } },
              pupil: {
                select: {
                  firstName: true,
                  lastName: true,
                  otherNames: true,
                  admissionNumber: true,
                },
              },
            },
          },
        },
      })
      const found = new Map(
        rows.map((row) => [
          `${row.reportCardId}:${row.version}`,
          {
            card: {
              id: row.reportCard.id,
              schoolId: row.reportCard.schoolId,
              academicYearId: row.reportCard.academicYearId,
              academicTermId: row.reportCard.academicTermId,
              classId: row.reportCard.classId,
              className: row.reportCard.class.name,
              schoolName: row.reportCard.school.name,
              academicYearName: row.reportCard.academicYear.name,
              academicTermName: row.reportCard.academicTerm.name,
              pupilId: row.reportCard.pupilId,
              pupilName: fullName(row.reportCard.pupil),
              admissionNumber: row.reportCard.pupil.admissionNumber,
              currentVersion: row.reportCard.currentVersion,
              versionCount: row.reportCard.currentVersion,
              createdAt: row.reportCard.createdAt,
              updatedAt: row.reportCard.updatedAt,
            },
            version: mapVersion(row, generatorName(row)),
            storageKey: row.storageKey,
          },
        ]),
      )

      return [...requested.keys()]
        .map((key) => found.get(key))
        .filter((item): item is NonNullable<typeof item> => item !== undefined)
    },

    async listBatches(actor, filter) {
      const prisma = getPrismaClient()
      const where: Prisma.ReportGenerationBatchWhereInput = {
        schoolId: actor.schoolId,
        ...(filter.academicTermId
          ? { academicTermId: filter.academicTermId }
          : {}),
        ...(filter.classIds ? { classId: { in: filter.classIds } } : {}),
      }

      const rows = await prisma.reportGenerationBatch.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
      })

      return rows.map(mapReportBatch)
    },

    async getBatch(actor, batchId) {
      const prisma = getPrismaClient()
      const row = await prisma.reportGenerationBatch.findFirst({
        where: { id: batchId, schoolId: actor.schoolId },
        include: {
          class: { select: { name: true } },
          academicTerm: { select: { name: true } },
          failures: {
            where: { clearedAt: null },
            orderBy: [{ createdAt: 'asc' }],
            include: {
              pupil: {
                select: {
                  firstName: true,
                  lastName: true,
                  otherNames: true,
                },
              },
            },
          },
          versions: {
            orderBy: [{ generatedAt: 'desc' }],
            include: {
              reportCard: {
                include: {
                  pupil: {
                    select: {
                      firstName: true,
                      lastName: true,
                      otherNames: true,
                    },
                  },
                },
              },
            },
          },
        },
      })

      if (!row) {
        return null
      }

      const failures: ReportFailureRecord[] = row.failures.map((failure) =>
        mapFailureRow(
          failure,
          failure.pupil ? fullName(failure.pupil) : null,
        ),
      )

      return {
        ...mapReportBatch(row),
        className: row.class?.name ?? null,
        academicTermName: row.academicTerm.name,
        failures,
        versions: row.versions.map((version) => ({
          id: version.id,
          reportCardId: version.reportCardId,
          pupilId: version.reportCard.pupilId,
          pupilName: fullName(version.reportCard.pupil),
          classId: version.reportCard.classId,
          version: version.version,
          generatedAt: version.generatedAt,
          fingerprint: snapshotFingerprint(version.snapshot),
          acceptedResultCount: acceptedSubmissionsFromSnapshot(
            version.snapshot,
          ),
        })),
      } satisfies ReportBatchDetail
    },

    async listActiveFailureCandidates(
      filter: ReportRecoveryCandidateFilter,
    ): Promise<ReportRecoveryCandidate[]> {
      const prisma = getPrismaClient()
      const take = Math.min(
        500,
        Math.max(1, Math.floor(filter.limit ?? 200)),
      )
      const batchWhere: Prisma.ReportGenerationBatchWhereInput = {
        ...(filter.schoolId ? { schoolId: filter.schoolId } : {}),
        ...(filter.academicYearId
          ? { academicYearId: filter.academicYearId }
          : {}),
        ...(filter.academicTermId
          ? { academicTermId: filter.academicTermId }
          : {}),
        ...(filter.releaseStatuses && filter.releaseStatuses.length > 0
          ? { releaseStatus: { in: filter.releaseStatuses } }
          : {}),
        ...(filter.batchStatuses && filter.batchStatuses.length > 0
          ? { status: { in: filter.batchStatuses } }
          : { status: { not: 'SUPERSEDED' } }),
      }
      const where: Prisma.ReportGenerationFailureWhereInput = {
        clearedAt: null,
        ...(filter.batchId ? { batchId: filter.batchId } : {}),
        ...(filter.pupilId ? { pupilId: filter.pupilId } : {}),
        ...(filter.classId ? { classId: filter.classId } : {}),
        ...(Object.keys(batchWhere).length > 0 ? { batch: batchWhere } : {}),
      }

      const rows = await prisma.reportGenerationFailure.findMany({
        where,
        orderBy: [{ lastAttemptAt: 'desc' }, { createdAt: 'desc' }],
        take,
        include: {
          class: { select: { name: true } },
          pupil: {
            select: { firstName: true, lastName: true, otherNames: true },
          },
          batch: {
            include: {
              school: { select: { name: true } },
              academicYear: { select: { name: true } },
              academicTerm: { select: { name: true } },
              class: { select: { name: true } },
            },
          },
        },
      })

      if (rows.length === 0) {
        return []
      }

      const batchIds = [...new Set(rows.map((row) => row.batchId))]
      const audits = await prisma.auditLog.findMany({
        where: {
          entityType: 'ReportGenerationBatch',
          entityId: { in: batchIds },
          action: {
            in: [
              'REPORT_GENERATION_QUEUED',
              'REPORT_GENERATION_RETRIED',
              'REPORT_GENERATION_PROGRESS',
            ],
          },
        },
        orderBy: { createdAt: 'desc' },
        select: { entityId: true, metadata: true, createdAt: true },
      })
      const latestAudit = new Map<
        string,
        { metadata: unknown; createdAt: Date }
      >()

      for (const audit of audits) {
        if (audit.entityId && !latestAudit.has(audit.entityId)) {
          latestAudit.set(audit.entityId, {
            metadata: audit.metadata,
            createdAt: audit.createdAt,
          })
        }
      }

      return rows.map((row) => {
        const failure = mapFailureRow(
          row,
          row.pupil ? fullName(row.pupil) : null,
        )
        const audit = latestAudit.get(row.batchId)
        const metadata =
          audit &&
          typeof audit.metadata === 'object' &&
          audit.metadata !== null &&
          !Array.isArray(audit.metadata)
            ? (audit.metadata as Record<string, unknown>)
            : {}
        const processingCount =
          typeof metadata.processingCount === 'number' &&
          Number.isFinite(metadata.processingCount)
            ? Math.max(0, Math.floor(metadata.processingCount))
            : 0
        const totalEligible =
          typeof metadata.totalEligible === 'number' &&
          Number.isFinite(metadata.totalEligible)
            ? Math.max(0, Math.floor(metadata.totalEligible))
            : null
        const lastProgressUpdate = audit?.createdAt ?? row.batch.updatedAt
        const lastActivityCandidates = [
          lastProgressUpdate,
          failure.lastAttemptAt,
          failure.createdAt,
          row.batch.updatedAt,
        ].filter((value): value is Date => value instanceof Date)
        const lastActivityAt =
          lastActivityCandidates.length > 0
            ? new Date(
                Math.max(
                  ...lastActivityCandidates.map((value) => value.getTime()),
                ),
              )
            : null

        return {
          failure,
          batch: mapReportBatch(row.batch),
          schoolName: row.batch.school.name,
          academicYearName: row.batch.academicYear.name,
          academicTermName: row.batch.academicTerm.name,
          className:
            row.class?.name ?? row.batch.class?.name ?? null,
          pupilName: failure.pupilName,
          processingCount,
          totalEligible,
          lastProgressUpdate,
          lastActivityAt,
        } satisfies ReportRecoveryCandidate
      })
    },
  }

  return repo
}
