import { randomUUID } from 'node:crypto'
import { HttpError } from '../../src/errors/http-error.js'
import type {
  ReportActor,
  ReportAssetCreateInput,
  ReportAssetRecord,
  ReportAuditContext,
  ReportBatchClaimResult,
  ReportBatchCreateInput,
  ReportBatchDetail,
  ReportBatchProgressUpdate,
  ReportBatchRecord,
  ReportCardRecord,
  ReportClassRecord,
  ReportFailureRecord,
  ReportGenerationData,
  ReportGenerationRequest,
  ReportInputRecord,
  ReportInputUpsert,
  ReportRecoveryCandidate,
  ReportRecoveryCandidateFilter,
  ReportRepository,
  ReportRunnableBatch,
  ReportSettingsInput,
  ReportSettingsRecord,
  ReportSkippedPupil,
  ReportVersionRecord,
  SaveGeneratedReportInput,
} from '../../src/reports/repository.js'
import { blocksNewTermRequest } from '../../src/reports/request-guard.js'
import { failureDiagnosticFor } from '../../src/reports/failure-diagnostics.js'

interface StoredCard extends ReportCardRecord {
  academicTermId: string
}

export interface StoredVersion extends ReportVersionRecord {
  schoolId: string
  storageKey: string
  snapshot: unknown
  batchId: string | null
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

function key(...parts: string[]): string {
  return parts.join(':')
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

export function snapshotFingerprint(snapshot: unknown): string | null {
  if (typeof snapshot !== 'object' || snapshot === null) {
    return null
  }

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

export function snapshotsHaveSameContent(
  existing: unknown,
  incoming: unknown,
): boolean {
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

  return stableSnapshotContent(existing) === stableSnapshotContent(incoming)
}

/**
 * In-memory Phase 5 repository used by service and HTTP tests. It mirrors the
 * tenant scoping and immutable-version behaviour of the Prisma implementation
 * without touching PostgreSQL.
 */
export class FakeReportRepository implements ReportRepository {
  readonly data: ReportGenerationData[] = []
  readonly settings = new Map<string, ReportSettingsRecord>()
  readonly assets = new Map<string, ReportAssetRecord>()
  readonly inputs = new Map<string, ReportInputRecord>()
  readonly batches = new Map<string, ReportBatchRecord>()
  readonly failures: ReportFailureRecord[] = []
  readonly cards = new Map<string, StoredCard>()
  readonly versions = new Map<string, StoredVersion>()
  readonly classTeacherAssignments = new Set<string>()
  readonly subjectTeacherAssignments = new Set<string>()
  readonly audits: Array<{
    action: string
    entityId: string | null
    metadata?: Record<string, unknown>
    actorUserId?: string | null
    createdAt?: Date
  }> = []

  constructor(data: ReportGenerationData[] = []) {
    this.data.push(...data)
  }

  private findData(schoolId: string, classId: string): ReportGenerationData | null {
    return (
      this.data.find(
        (item) => item.school.id === schoolId && item.class.id === classId,
      ) ?? null
    )
  }

  private withCardContext(card: StoredCard): StoredCard {
    const data = this.findData(card.schoolId, card.classId)
    return {
      ...card,
      schoolName: card.schoolName ?? data?.school.name ?? null,
      academicYearName: card.academicYearName ?? data?.academicYear.name ?? null,
      academicTermName: card.academicTermName ?? data?.academicTerm.name ?? null,
    }
  }

  async getSettings(actor: ReportActor, academicTermId: string) {
    return this.settings.get(key(actor.schoolId, academicTermId)) ?? null
  }

  async updateSettings(
    actor: ReportActor,
    input: ReportSettingsInput,
    audit: ReportAuditContext,
  ) {
    const existing = this.settings.get(key(actor.schoolId, input.academicTermId))
    const now = new Date()
    const record: ReportSettingsRecord = {
      id: existing?.id ?? randomUUID(),
      schoolId: actor.schoolId,
      academicYearId: input.academicYearId,
      academicTermId: input.academicTermId,
      emblemObjectKey:
        input.emblemObjectKey !== undefined
          ? input.emblemObjectKey
          : (existing?.emblemObjectKey ?? null),
      crestObjectKey:
        input.crestObjectKey !== undefined
          ? input.crestObjectKey
          : (existing?.crestObjectKey ?? null),
      signatureObjectKey:
        input.signatureObjectKey !== undefined
          ? input.signatureObjectKey
          : (existing?.signatureObjectKey ?? null),
      headteacherLabel:
        input.headteacherLabel ??
        existing?.headteacherLabel ??
        'SCHOOL ADMIN SIGNATURE',
      rankingEnabled: input.rankingEnabled ?? existing?.rankingEnabled ?? true,
      tiePolicy: input.tiePolicy ?? existing?.tiePolicy ?? 'COMPETITION',
      aggregatePolicy:
        input.aggregatePolicy ?? existing?.aggregatePolicy ?? 'NONE',
      attendanceRequired:
        input.attendanceRequired ?? existing?.attendanceRequired ?? true,
      closingDate:
        input.closingDate !== undefined
          ? input.closingDate
          : (existing?.closingDate ?? null),
      reopeningDate:
        input.reopeningDate !== undefined
          ? input.reopeningDate
          : (existing?.reopeningDate ?? null),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }

    this.settings.set(key(actor.schoolId, input.academicTermId), record)
    this.audits.push({
      action: 'REPORT_SETTINGS_UPDATED',
      entityId: record.id,
    })
    void audit
    return record
  }

  async uploadAsset(
    actor: ReportActor,
    input: ReportAssetCreateInput,
    audit: ReportAuditContext,
  ) {
    const record: ReportAssetRecord = {
      id: randomUUID(),
      schoolId: actor.schoolId,
      kind: input.kind,
      storageKey: input.storageKey,
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      checksum: input.checksum,
      originalName: input.originalName,
      createdAt: new Date(),
    }
    this.assets.set(record.id, record)
    this.audits.push({ action: 'REPORT_ASSET_UPLOADED', entityId: record.id })
    void audit
    return record
  }

  async getAsset(actor: ReportActor, assetId: string) {
    const record = this.assets.get(assetId)
    return record && record.schoolId === actor.schoolId ? record : null
  }

  async listAssets(actor: ReportActor) {
    return [...this.assets.values()].filter(
      (record) => record.schoolId === actor.schoolId,
    )
  }

  async upsertInput(
    actor: ReportActor,
    input: ReportInputUpsert,
    audit: ReportAuditContext,
  ) {
    const inputKey = key(actor.schoolId, input.academicTermId, input.pupilId)
    const existing = this.inputs.get(inputKey)
    const record: ReportInputRecord = {
      id: existing?.id ?? randomUUID(),
      schoolId: actor.schoolId,
      academicYearId: input.academicYearId,
      academicTermId: input.academicTermId,
      classId: input.classId,
      pupilId: input.pupilId,
      daysOpened:
        input.daysOpened !== undefined
          ? input.daysOpened
          : (existing?.daysOpened ?? null),
      daysAttended:
        input.daysAttended !== undefined
          ? input.daysAttended
          : (existing?.daysAttended ?? null),
      teacherRemarks:
        input.teacherRemarks !== undefined
          ? input.teacherRemarks
          : (existing?.teacherRemarks ?? null),
      attitude:
        input.attitude !== undefined
          ? input.attitude
          : (existing?.attitude ?? null),
      interest:
        input.interest !== undefined
          ? input.interest
          : (existing?.interest ?? null),
      conduct:
        input.conduct !== undefined
          ? input.conduct
          : (existing?.conduct ?? null),
      closingDate:
        input.closingDate !== undefined
          ? input.closingDate
          : (existing?.closingDate ?? null),
      reopeningDate:
        input.reopeningDate !== undefined
          ? input.reopeningDate
          : (existing?.reopeningDate ?? null),
      updatedAt: new Date(),
    }

    this.inputs.set(inputKey, record)
    this.audits.push({
      action: existing ? 'REPORT_INPUT_UPDATED' : 'REPORT_INPUT_CREATED',
      entityId: record.id,
      metadata: {
        pupilId: record.pupilId,
        classId: record.classId,
        academicYearId: record.academicYearId,
        academicTermId: record.academicTermId,
        daysOpened: record.daysOpened,
        daysAttended: record.daysAttended,
        hasTeacherRemarks:
          record.teacherRemarks !== null &&
          record.teacherRemarks.trim() !== '',
        hasAttitude:
          record.attitude !== null && record.attitude.trim() !== '',
        actorMembershipId: audit.actorMembershipId,
      },
    })
    return record
  }

  async listInputs(
    actor: ReportActor,
    filter: { academicTermId: string; classId: string },
  ) {
    return [...this.inputs.values()].filter(
      (record) =>
        record.schoolId === actor.schoolId &&
        record.academicTermId === filter.academicTermId &&
        record.classId === filter.classId,
    )
  }

  async listAccessibleClassIds(actor: ReportActor) {
    if (actor.role === 'SCHOOL_ADMIN') {
      return null
    }

    const ids = new Set<string>()

    for (const item of this.classTeacherAssignments) {
      const [schoolId, membershipId, classId] = item.split(':')
      if (schoolId === actor.schoolId && membershipId === actor.membershipId && classId) {
        ids.add(classId)
      }
    }

    for (const item of this.subjectTeacherAssignments) {
      const [schoolId, membershipId, classId] = item.split(':')
      if (schoolId === actor.schoolId && membershipId === actor.membershipId && classId) {
        ids.add(classId)
      }
    }

    return [...ids]
  }

  async hasClassTeacherAssignment(actor: ReportActor, classId: string) {
    if (!actor.membershipId) {
      return false
    }

    return this.classTeacherAssignments.has(
      key(actor.schoolId, actor.membershipId, classId),
    )
  }

  async hasSubjectTeacherAssignment(actor: ReportActor, classId: string) {
    if (!actor.membershipId) {
      return false
    }

    return this.subjectTeacherAssignments.has(
      key(actor.schoolId, actor.membershipId, classId),
    )
  }

  async loadGenerationData(
    actor: ReportActor,
    request: ReportGenerationRequest,
  ) {
    const data = this.findData(actor.schoolId, request.classId)

    if (
      !data ||
      data.academicYear.id !== request.academicYearId ||
      data.academicTerm.id !== request.academicTermId
    ) {
      throw new HttpError(400, 'No report data for this school, class and term')
    }

    return data
  }

  async listClassesForTerm(
    actor: ReportActor,
    academicYearId: string,
    academicTermId: string,
  ): Promise<ReportClassRecord[]> {
    return this.data
      .filter(
        (item) =>
          item.school.id === actor.schoolId &&
          item.academicYear.id === academicYearId &&
          item.academicTerm.id === academicTermId,
      )
      .map((item) => ({
        id: item.class.id,
        name: item.class.name,
        level: item.class.level,
      }))
  }

  async getLatestVersionForPupil(
    actor: ReportActor,
    input: { academicTermId: string; pupilId: string },
  ) {
    const card = [...this.cards.values()].find(
      (item) =>
        item.schoolId === actor.schoolId &&
        item.academicTermId === input.academicTermId &&
        item.pupilId === input.pupilId,
    )

    if (!card) {
      return null
    }

    const latest = [...this.versions.values()]
      .filter((item) => item.reportCardId === card.id)
      .sort((a, b) => b.version - a.version)[0]

    if (!latest) {
      return null
    }

    return {
      reportCardId: card.id,
      version: latest.version,
      snapshot: latest.snapshot,
      storageKey: latest.storageKey,
      checksum: latest.checksum,
      batchId: latest.batchId,
      releaseStatus:
        (latest.batchId
          ? this.batches.get(latest.batchId)?.releaseStatus
          : null) ?? null,
    }
  }

  /**
   * Test helper: simulates the platform release step for a batch so that its
   * final reports become reusable by later requests.
   */
  markReleased(batchId: string): void {
    const batch = this.batches.get(batchId)

    if (!batch) {
      throw new Error(`Unknown batch ${batchId}`)
    }

    batch.releaseStatus = 'RELEASED'
    batch.releasedAt = new Date()
  }

  async createBatch(
    actor: ReportActor,
    input: ReportBatchCreateInput,
    audit: ReportAuditContext,
  ) {
    const record: ReportBatchRecord = {
      id: randomUUID(),
      schoolId: actor.schoolId,
      academicYearId: input.academicYearId,
      academicTermId: input.academicTermId,
      classId: input.classId,
      scope: input.scope,
      status: input.status ?? 'PENDING',
      requestedPupilCount: input.requestedPupilCount,
      generatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      fatalError: null,
      startedAt: null,
      completedAt: null,
      releaseStatus: input.releaseStatus ?? 'GENERATED',
      previousReleaseStatus: null,
      submittedAt: input.submittedAt ?? null,
      submittedByMembershipId: input.submittedByMembershipId ?? null,
      reviewedAt: null,
      reviewedByUserId: null,
      returnedReason: null,
      holdReason: null,
      heldAt: null,
      heldByUserId: null,
      releasedAt: null,
      releasedByUserId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    this.batches.set(record.id, record)
    this.audits.push({
      action: input.auditAction ?? 'REPORT_BATCH_REQUESTED',
      entityId: record.id,
      actorUserId: audit.actorUserId,
      createdAt: new Date(),
    })
    void audit
    return record
  }

  async createRequestBatch(
    actor: ReportActor,
    input: ReportBatchCreateInput,
    audit: ReportAuditContext,
  ) {
    const blocking = [...this.batches.values()].find(
      (batch) =>
        batch.schoolId === actor.schoolId &&
        batch.academicYearId === input.academicYearId &&
        batch.academicTermId === input.academicTermId &&
        blocksNewTermRequest(batch),
    )

    if (blocking) {
      throw new HttpError(
        409,
        'A report-generation request for this term is already awaiting generation.',
        { batchId: blocking.id },
      )
    }

    return this.createBatch(actor, input, audit)
  }

  async markBatchRunning(
    actor: ReportActor,
    batchId: string,
    requestedPupilCount?: number,
  ) {
    const batch = this.batches.get(batchId)

    if (!batch || batch.schoolId !== actor.schoolId) {
      throw new HttpError(404, 'Report generation batch not found')
    }

    if (
      batch.status !== 'PENDING' &&
      batch.status !== 'FAILED' &&
      batch.status !== 'COMPLETED_WITH_FAILURES'
    ) {
      throw new HttpError(
        409,
        'Report generation is already running or this request has already been generated.',
      )
    }

    batch.status = 'RUNNING'
    batch.startedAt = new Date()
    batch.updatedAt = new Date()

    if (requestedPupilCount !== undefined) {
      batch.requestedPupilCount = requestedPupilCount
    }
  }

  async recordBatchEvent(
    actor: ReportActor,
    batchId: string,
    action: string,
    metadata?: Record<string, unknown>,
    auditContext?: ReportAuditContext,
  ) {
    const batch = this.batches.get(batchId)

    if (!batch || batch.schoolId !== actor.schoolId) {
      throw new HttpError(404, 'Report generation batch not found')
    }

    this.audits.push({
      action,
      entityId: batchId,
      metadata,
      actorUserId: auditContext?.actorUserId,
      createdAt: new Date(),
    })
  }

  async claimBatchGeneration(
    actor: ReportActor,
    batchId: string,
    input: {
      mode: 'generate' | 'retry'
      audit: ReportAuditContext
      requestedPupilCount?: number
      pupilIds?: string[]
    },
  ): Promise<ReportBatchClaimResult> {
    const batch = this.batches.get(batchId)

    if (!batch || batch.schoolId !== actor.schoolId) {
      throw new HttpError(404, 'Report generation batch not found')
    }

    if (batch.status === 'RUNNING') {
      return { outcome: 'ALREADY_RUNNING', batch }
    }

    if (batch.status === 'COMPLETED') {
      if (input.mode === 'generate') {
        return { outcome: 'ALREADY_COMPLETED', batch }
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
        batch.status !== 'COMPLETED_WITH_FAILURES' &&
        batch.status !== 'FAILED'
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
      const allActive = this.failures.filter(
        (failure) =>
          failure.batchId === batchId && failure.clearedAt === null,
      )

      if (requestedPupilIds !== null) {
        const missing = [...requestedPupilIds].filter(
          (pupilId) =>
            !allActive.some((failure) => failure.pupilId === pupilId),
        )

        if (missing.length > 0) {
          throw new HttpError(
            404,
            'The selected pupil has no active generation failure to retry.',
          )
        }
      }

      const active = allActive.filter(
        (failure) =>
          requestedPupilIds === null ||
          (failure.pupilId !== null && requestedPupilIds.has(failure.pupilId)),
      )

      if (
        active.length === 0 &&
        requestedPupilIds === null &&
        !(batch.status === 'FAILED' && batch.fatalError)
      ) {
        throw new HttpError(
          400,
          'This request has no generation failures to retry. Correct the records and use Generate Reports to re-evaluate eligibility.',
        )
      }

      const clearedAt = new Date()
      for (const failure of active) {
        failure.clearedAt = clearedAt
      }
      const distinctPupils = new Set(
        active
          .map((failure) => failure.pupilId)
          .filter((pupilId): pupilId is string => Boolean(pupilId)),
      ).size
      failedCount = Math.max(0, batch.failedCount - distinctPupils)
    } else {
      if (
        batch.status !== 'PENDING' &&
        batch.status !== 'FAILED' &&
        batch.status !== 'COMPLETED_WITH_FAILURES'
      ) {
        throw new HttpError(
          409,
          'This request has already been generated and cannot be generated again.',
        )
      }

      const clearedAt = new Date()
      for (const failure of this.failures) {
        if (failure.batchId === batchId && failure.clearedAt === null) {
          failure.clearedAt = clearedAt
        }
      }
      failedCount = 0
    }

    const previousStatus = batch.status
    batch.status = 'RUNNING'
    batch.failedCount = failedCount
    batch.fatalError = null
    batch.completedAt = null
    batch.startedAt = batch.startedAt ?? new Date()
    batch.updatedAt = new Date()

    if (input.requestedPupilCount !== undefined) {
      batch.requestedPupilCount = input.requestedPupilCount
    }

    this.audits.push({
      action:
        mode === 'retry'
          ? 'REPORT_GENERATION_RETRIED'
          : 'REPORT_GENERATION_QUEUED',
      entityId: batchId,
      metadata: {
        mode,
        previousStatus,
        requestedPupilCount: batch.requestedPupilCount,
      },
      actorUserId: input.audit.actorUserId,
      createdAt: new Date(),
    })

    return { outcome: 'CLAIMED', batch }
  }

  async updateBatchProgress(
    actor: ReportActor,
    batchId: string,
    progress: ReportBatchProgressUpdate,
    auditContext?: ReportAuditContext,
  ) {
    const batch = this.batches.get(batchId)

    if (!batch || batch.schoolId !== actor.schoolId) {
      throw new HttpError(404, 'Report generation batch not found')
    }

    batch.generatedCount = progress.generatedCount
    batch.skippedCount = progress.skippedCount
    batch.failedCount = progress.failedCount
    batch.updatedAt = new Date()

    this.audits.push({
      action: 'REPORT_GENERATION_PROGRESS',
      entityId: batchId,
      metadata: {
        generatedCount: progress.generatedCount,
        skippedCount: progress.skippedCount,
        failedCount: progress.failedCount,
        processingCount: progress.processingCount,
        totalEligible: progress.totalEligible ?? batch.requestedPupilCount,
        lastProgressUpdate: new Date().toISOString(),
      },
      actorUserId: auditContext?.actorUserId,
      createdAt: new Date(),
    })

    return batch
  }

  async listSkippedPupils(
    actor: ReportActor,
    batchId: string,
  ): Promise<ReportSkippedPupil[]> {
    const batch = this.batches.get(batchId)

    if (!batch || batch.schoolId !== actor.schoolId) {
      return []
    }

    const skips: ReportSkippedPupil[] = []

    for (const audit of this.audits) {
      if (
        audit.action !== 'REPORT_PUPIL_SKIPPED' ||
        audit.entityId !== batchId
      ) {
        continue
      }
      const metadata = audit.metadata ?? {}
      if (typeof metadata.pupilId !== 'string') {
        continue
      }
      skips.push({
        pupilId: metadata.pupilId,
        fingerprint:
          typeof metadata.fingerprint === 'string'
            ? metadata.fingerprint
            : null,
        version: typeof metadata.version === 'number' ? metadata.version : null,
        recordedAt: audit.createdAt ?? new Date(),
      })
    }

    return skips
  }

  async listRunnableBatches(limit: number): Promise<ReportRunnableBatch[]> {
    return [...this.batches.values()]
      .filter(
        (batch) =>
          batch.status === 'RUNNING' &&
          batch.releaseStatus !== 'RELEASED' &&
          batch.releaseStatus !== 'ON_HOLD' &&
          batch.releaseStatus !== 'RETURNED',
      )
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .slice(0, limit)
      .map((batch) => ({ id: batch.id, schoolId: batch.schoolId }))
  }

  async getBatchForWorker(batchId: string): Promise<ReportBatchDetail | null> {
    const batch = this.batches.get(batchId)

    if (!batch) {
      return null
    }

    return this.getBatch(
      {
        schoolId: batch.schoolId,
        userId: '',
        membershipId: null,
        role: 'PLATFORM_SUPER_ADMIN',
      },
      batchId,
    )
  }

  async getGenerationActor(batchId: string): Promise<string | null> {
    for (let index = this.audits.length - 1; index >= 0; index -= 1) {
      const audit = this.audits[index]!
      if (
        audit.entityId === batchId &&
        (audit.action === 'REPORT_GENERATION_QUEUED' ||
          audit.action === 'REPORT_GENERATION_RETRIED') &&
        audit.actorUserId
      ) {
        return audit.actorUserId
      }
    }

    return null
  }

  async deleteFailures(
    actor: ReportActor,
    batchId: string,
    pupilIds: string[],
  ) {
    const remove = new Set(pupilIds)

    const clearAt = new Date()
    for (const failure of this.failures) {
      if (
        failure.batchId === batchId &&
        failure.pupilId !== null &&
        remove.has(failure.pupilId) &&
        failure.clearedAt === null
      ) {
        failure.clearedAt = clearAt
      }
    }

    void actor
  }

  async recordReportAccess(
    actor: ReportActor,
    reportCardId: string,
    action: string,
    audit: ReportAuditContext,
  ) {
    this.audits.push({ action, entityId: reportCardId })
    void actor
    void audit
  }

  async completeBatch(
    actor: ReportActor,
    batchId: string,
    result: {
      status: ReportBatchRecord['status']
      generatedCount: number
      skippedCount: number
      failedCount: number
      fatalError?: string | null
    },
  ) {
    const batch = this.batches.get(batchId)

    if (!batch || batch.schoolId !== actor.schoolId) {
      throw new HttpError(404, 'Report generation batch not found')
    }

    batch.status = result.status
    batch.generatedCount = result.generatedCount
    batch.skippedCount = result.skippedCount
    batch.failedCount = result.failedCount
    batch.fatalError = result.fatalError ?? null
    batch.completedAt = new Date()
    batch.updatedAt = new Date()

    return batch
  }

  async recordFailure(
    actor: ReportActor,
    input: {
      batchId: string
      academicYearId: string
      academicTermId: string
      classId: string
      pupilId: string | null
      pupilName?: string | null
      code: string
      message: string
      stage?: string | null
    },
  ) {
    const data = this.findData(actor.schoolId, input.classId)
    const pupil = data?.pupils.find((item) => item.id === input.pupilId)
    const diagnostic = failureDiagnosticFor(
      input.code,
      (input.stage as never) ?? undefined,
    )
    const now = new Date()
    const existing = this.failures.find(
      (failure) =>
        failure.batchId === input.batchId &&
        failure.pupilId === input.pupilId,
    )

    if (existing) {
      existing.classId = input.classId
      existing.code = input.code
      existing.message = input.message
      existing.stage = diagnostic.stage
      existing.category = diagnostic.category
      existing.retryable = diagnostic.retryable
      existing.missingInput = diagnostic.missingInput
      existing.attemptCount += 1
      existing.lastAttemptAt = now
      existing.clearedAt = null
      existing.guidance = diagnostic.guidance
      if (input.pupilName) {
        existing.pupilName = input.pupilName
      }
      return existing
    }

    const record: ReportFailureRecord = {
      id: randomUUID(),
      batchId: input.batchId,
      classId: input.classId,
      pupilId: input.pupilId,
      pupilName: input.pupilName ?? (pupil ? fullName(pupil) : null),
      code: input.code,
      message: input.message,
      stage: diagnostic.stage,
      category: diagnostic.category,
      retryable: diagnostic.retryable,
      missingInput: diagnostic.missingInput,
      attemptCount: 1,
      lastAttemptAt: now,
      clearedAt: null,
      createdAt: now,
      guidance: diagnostic.guidance,
    }

    this.failures.push(record)
    return record
  }

  async saveGeneratedReport(
    actor: ReportActor,
    input: SaveGeneratedReportInput,
    audit: ReportAuditContext,
  ) {
    const existing = input.allowNewVersion
      ? undefined
      : [...this.versions.values()].find((version) => {
          if (version.batchId !== input.batchId) {
            return false
          }
          const existingCard = [...this.cards.values()].find(
            (item) => item.id === version.reportCardId,
          )
          return existingCard?.pupilId === input.pupilId
        })

    if (existing) {
      return this.withReleaseStatus(existing)
    }

    const cardKey = key(actor.schoolId, input.academicTermId, input.pupilId)
    const data = this.findData(actor.schoolId, input.classId)
    const pupil = data?.pupils.find((item) => item.id === input.pupilId)
    let card = this.cards.get(cardKey)

    if (!card) {
      card = {
        id: input.reportCardId ?? randomUUID(),
        schoolId: actor.schoolId,
        academicYearId: input.academicYearId,
        academicTermId: input.academicTermId,
        classId: input.classId,
        className: data?.class.name ?? 'Unknown class',
        schoolName: data?.school.name ?? null,
        academicYearName: data?.academicYear.name ?? null,
        academicTermName: data?.academicTerm.name ?? null,
        pupilId: input.pupilId,
        pupilName: pupil ? fullName(pupil) : 'Unknown pupil',
        admissionNumber: pupil?.admissionNumber ?? '',
        currentVersion: 0,
        versionCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      this.cards.set(cardKey, card)
    }

    const versionNumber = card.currentVersion + 1
    card.currentVersion = versionNumber
    card.versionCount += 1
    card.updatedAt = new Date()

    const version: StoredVersion = {
      id: input.versionId,
      reportCardId: card.id,
      releaseStatus:
        this.batches.get(input.batchId)?.releaseStatus ?? 'GENERATED',
      version: versionNumber,
      checksum: input.checksum,
      byteSize: input.byteSize,
      pageCount: input.pageCount,
      generatedAt: new Date(),
      generatedByName: 'Test Administrator',
      snapshot: input.snapshot,
      schoolId: actor.schoolId,
      storageKey: input.storageKey,
      batchId: input.batchId,
      releasedStorageKey: input.releasedArtifact?.storageKey ?? null,
      releasedChecksum: input.releasedArtifact?.checksum ?? null,
      releasedByteSize: input.releasedArtifact?.byteSize ?? null,
    }

    this.versions.set(key(card.id, String(versionNumber)), version)
    this.audits.push({
      action: 'REPORT_VERSION_GENERATED',
      entityId: version.id,
    })
    void audit
    return version
  }

  async listCards(
    actor: ReportActor,
    filter: {
      academicTermId?: string
      classId?: string
      releasedOnly?: boolean
      accessibleClassIds: string[] | null
    },
  ) {
    return [...this.cards.values()]
      .map((card) => this.withCardContext(card))
      .filter((card) => {
        if (card.schoolId !== actor.schoolId) return false
        if (
          filter.academicTermId &&
          card.academicTermId !== filter.academicTermId
        ) {
          return false
        }
        if (filter.classId && card.classId !== filter.classId) return false
        if (
          filter.accessibleClassIds !== null &&
          !filter.accessibleClassIds.includes(card.classId)
        ) {
          return false
        }
        if (filter.releasedOnly) {
          const hasReleased = [...this.versions.values()].some(
            (version) =>
              version.reportCardId === card.id &&
              this.withReleaseStatus(version).releaseStatus === 'RELEASED',
          )
          if (!hasReleased) return false
        }
        return true
      })
  }

  async listCollectionSources(
    actor: ReportActor,
    filter: { academicTermId: string; classId?: string },
    options?: { includeSnapshot?: boolean },
  ) {
    const includeSnapshot = options?.includeSnapshot ?? false

    return [...this.cards.values()]
      .filter((card) => {
        if (card.schoolId !== actor.schoolId) return false
        if (card.academicTermId !== filter.academicTermId) return false
        if (filter.classId && card.classId !== filter.classId) return false
        return true
      })
      .map((card) => ({
        card: this.withCardContext(card),
        versions: [...this.versions.values()]
          .filter((item) => item.reportCardId === card.id)
          .sort((a, b) => b.version - a.version)
          .map((version) => {
            const resolved = this.withReleaseStatus(version)
            return includeSnapshot
              ? resolved
              : { ...resolved, snapshot: null }
          }),
      }))
  }

  async getCard(actor: ReportActor, reportCardId: string) {
    const card = [...this.cards.values()].find(
      (item) => item.id === reportCardId && item.schoolId === actor.schoolId,
    )

    if (!card) {
      return null
    }

    const versions = [...this.versions.values()]
      .filter((item) => item.reportCardId === card.id)
      .sort((a, b) => b.version - a.version)
      .map((version) => this.withReleaseStatus(version))
    const input =
      this.inputs.get(
        key(actor.schoolId, card.academicTermId, card.pupilId),
      ) ?? null

    return { card: this.withCardContext(card), versions, input }
  }

  async setReleasedArtifact(
    actor: ReportActor,
    versionId: string,
    artifact: { storageKey: string; checksum: string; byteSize: number },
  ) {
    for (const version of this.versions.values()) {
      if (version.id === versionId && version.schoolId === actor.schoolId) {
        version.releasedStorageKey = artifact.storageKey
        version.releasedChecksum = artifact.checksum
        version.releasedByteSize = artifact.byteSize
      }
    }
  }

  async getVersion(
    actor: ReportActor,
    reportCardId: string,
    version: number,
  ) {
    const card = [...this.cards.values()].find(
      (item) => item.id === reportCardId && item.schoolId === actor.schoolId,
    )

    if (!card) {
      return null
    }

    const found = this.versions.get(key(reportCardId, String(version)))

    if (!found || found.schoolId !== actor.schoolId) {
      return null
    }

    return {
      card: this.withCardContext(card),
      version: this.withReleaseStatus(found),
      storageKey: found.storageKey,
    }
  }

  async getVersionsForCards(
    actor: ReportActor,
    refs: Array<{ reportCardId: string; version: number }>,
  ) {
    const results: Array<{
      card: ReportCardRecord
      version: ReportVersionRecord
      storageKey: string
    }> = []

    for (const ref of refs) {
      const card = [...this.cards.values()].find(
        (item) =>
          item.id === ref.reportCardId && item.schoolId === actor.schoolId,
      )
      const found = this.versions.get(
        key(ref.reportCardId, String(ref.version)),
      )

      if (!card || !found || found.schoolId !== actor.schoolId) {
        continue
      }

      results.push({
        card: this.withCardContext(card),
        version: this.withReleaseStatus(found),
        storageKey: found.storageKey,
      })
    }

    return results
  }

  /**
   * Test-only release shortcut for Phase 5 report-access tests. Production
   * release goes through ReportReleaseService and its audited state machine.
   */
  markBatchReleased(batchId: string, releasedByUserId = 'platform-test-user') {
    const batch = this.batches.get(batchId)

    if (!batch) {
      throw new Error('Batch not found')
    }

    batch.releaseStatus = 'RELEASED'
    batch.releasedAt = new Date()
    batch.releasedByUserId = releasedByUserId
    this.audits.push({
      action: 'REPORT_RELEASE_RELEASED',
      entityId: batch.id,
    })

    return batch
  }

  private withReleaseStatus(version: StoredVersion): StoredVersion {
    const batch = version.batchId ? this.batches.get(version.batchId) : null

    return {
      ...version,
      releaseStatus: batch?.releaseStatus ?? version.releaseStatus,
    }
  }

  async listBatches(
    actor: ReportActor,
    filter: { academicTermId?: string; classIds: string[] | null },
  ) {
    return [...this.batches.values()].filter(
      (batch) =>
        batch.schoolId === actor.schoolId &&
        (!filter.academicTermId ||
          batch.academicTermId === filter.academicTermId) &&
        (filter.classIds === null ||
          (batch.classId !== null && filter.classIds.includes(batch.classId))),
    )
  }

  async getBatch(actor: ReportActor, batchId: string): Promise<ReportBatchDetail | null> {
    const batch = this.batches.get(batchId)

    if (!batch || batch.schoolId !== actor.schoolId) {
      return null
    }

    const data = batch.classId
      ? this.findData(actor.schoolId, batch.classId)
      : null
    const failures = this.failures.filter(
      (failure) =>
        failure.batchId === batch.id && failure.clearedAt === null,
    )
    const versions = [...this.versions.values()]
      .filter((version) => version.batchId === batch.id)
      .map((version) => {
        const card = [...this.cards.values()].find(
          (item) => item.id === version.reportCardId,
        )!
        return {
          id: version.id,
          reportCardId: version.reportCardId,
          pupilId: card.pupilId,
          pupilName: card.pupilName,
          classId: card.classId,
          version: version.version,
          generatedAt: version.generatedAt,
          fingerprint: snapshotFingerprint(version.snapshot),
          acceptedResultCount: acceptedSubmissionsFromSnapshot(
            version.snapshot,
          ),
        }
      })

    return {
      ...batch,
      className: data?.class.name ?? null,
      academicTermName: data?.academicTerm.name ?? 'Term',
      failures,
      versions,
    }
  }

  async listActiveFailureCandidates(
    filter: ReportRecoveryCandidateFilter,
  ): Promise<ReportRecoveryCandidate[]> {
    const take = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 200)))

    const candidates = this.failures
      .filter((failure) => failure.clearedAt === null)
      .filter((failure) => {
        if (filter.batchId && failure.batchId !== filter.batchId) return false
        if (filter.pupilId && failure.pupilId !== filter.pupilId) return false
        if (filter.classId && failure.classId !== filter.classId) return false

        const batch = this.batches.get(failure.batchId)
        if (!batch) return false
        if (filter.schoolId && batch.schoolId !== filter.schoolId) return false
        if (
          filter.academicYearId &&
          batch.academicYearId !== filter.academicYearId
        ) {
          return false
        }
        if (
          filter.academicTermId &&
          batch.academicTermId !== filter.academicTermId
        ) {
          return false
        }
        if (
          filter.releaseStatuses &&
          filter.releaseStatuses.length > 0 &&
          !filter.releaseStatuses.includes(batch.releaseStatus)
        ) {
          return false
        }
        if (
          filter.batchStatuses &&
          filter.batchStatuses.length > 0 &&
          !filter.batchStatuses.includes(batch.status)
        ) {
          return false
        }
        if (
          (!filter.batchStatuses || filter.batchStatuses.length === 0) &&
          batch.status === 'SUPERSEDED'
        ) {
          return false
        }
        return true
      })
      .map((failure) => {
        const batch = this.batches.get(failure.batchId)!
        const classData =
          this.data.find(
            (item) =>
              item.school.id === batch.schoolId &&
              item.class.id === failure.classId,
          ) ??
          this.data.find(
            (item) =>
              item.school.id === batch.schoolId &&
              item.class.id === batch.classId,
          ) ??
          this.data.find((item) => item.school.id === batch.schoolId)
        const schoolName = classData?.school.name ?? 'School'
        const academicYearName =
          this.data.find(
            (item) =>
              item.school.id === batch.schoolId &&
              item.academicYear.id === batch.academicYearId,
          )?.academicYear.name ?? 'Academic year'
        const academicTermName =
          this.data.find(
            (item) =>
              item.school.id === batch.schoolId &&
              item.academicTerm.id === batch.academicTermId,
          )?.academicTerm.name ?? 'Term'
        const className =
          this.data.find(
            (item) =>
              item.school.id === batch.schoolId &&
              item.class.id === failure.classId,
          )?.class.name ??
          this.data.find(
            (item) =>
              item.school.id === batch.schoolId &&
              item.class.id === batch.classId,
          )?.class.name ??
          null
        const pupil = failure.pupilId
          ? this.data
              .flatMap((item) => item.pupils)
              .find((item) => item.id === failure.pupilId)
          : undefined
        const pupilName =
          failure.pupilName ?? (pupil ? fullName(pupil) : null)

        let latestAudit:
          | {
              action: string
              metadata?: Record<string, unknown>
              createdAt?: Date
            }
          | undefined
        for (let index = this.audits.length - 1; index >= 0; index -= 1) {
          const audit = this.audits[index]!
          if (
            audit.entityId === batch.id &&
            (audit.action === 'REPORT_GENERATION_QUEUED' ||
              audit.action === 'REPORT_GENERATION_RETRIED' ||
              audit.action === 'REPORT_GENERATION_PROGRESS')
          ) {
            latestAudit = audit
            break
          }
        }
        const metadata = latestAudit?.metadata ?? {}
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
        const lastProgressUpdate = latestAudit?.createdAt ?? batch.updatedAt
        const activityTimes = [
          lastProgressUpdate,
          failure.lastAttemptAt,
          failure.createdAt,
          batch.updatedAt,
        ]
          .filter((value): value is Date => value instanceof Date)
          .map((value) => value.getTime())
        const lastActivityAt =
          activityTimes.length > 0 ? new Date(Math.max(...activityTimes)) : null

        return {
          failure: { ...failure, pupilName },
          batch: { ...batch },
          schoolName,
          academicYearName,
          academicTermName,
          className,
          pupilName,
          processingCount,
          totalEligible,
          lastProgressUpdate,
          lastActivityAt,
        } satisfies ReportRecoveryCandidate
      })

    candidates.sort((left, right) => {
      const leftAttempt =
        left.failure.lastAttemptAt?.getTime() ??
        left.failure.createdAt.getTime()
      const rightAttempt =
        right.failure.lastAttemptAt?.getTime() ??
        right.failure.createdAt.getTime()
      if (rightAttempt !== leftAttempt) return rightAttempt - leftAttempt
      return right.failure.createdAt.getTime() - left.failure.createdAt.getTime()
    })

    return candidates.slice(0, take)
  }
}
