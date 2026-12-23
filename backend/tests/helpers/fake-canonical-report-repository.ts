import { randomUUID } from 'node:crypto'
import { HttpError } from '../../src/errors/http-error.js'
import type { ReportRefreshTaskRepository } from '../../src/reports/refresh-repository.js'
import type {
  ReportActor,
  ReportAuditContext,
  ReportBatchCreateInput,
  ReportBatchRecord,
  ReportCanonicalBatchResult,
  ReportGenerationData,
  ReportRepository,
  ReportReleaseStatus,
  ReportVersionRecord,
  SaveGeneratedReportInput,
} from '../../src/reports/repository.js'
import {
  FakeReportRepository,
  snapshotFingerprint,
  snapshotsHaveSameContent,
  type StoredVersion,
} from './fake-report-repository.js'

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

function cardKey(schoolId: string, academicTermId: string, pupilId: string) {
  return `${schoolId}:${academicTermId}:${pupilId}`
}

/**
 * In-memory repository that mirrors the production canonical batch contract:
 * advisory-lock style single-process claiming, SUPERSEDED duplicate history,
 * deterministic fingerprint version reuse and generation attribution.
 *
 * Legacy tests deliberately use FakeReportRepository (without the optional
 * canonical methods); canonical scenarios opt into this double through the
 * report runtime harness.
 */
export class FakeCanonicalReportRepository
  extends FakeReportRepository
  implements ReportRepository
{
  private refreshTasks: ReportRefreshTaskRepository | null = null
  private refreshClock: () => Date = () => new Date()

  attachRefreshTasks(
    tasks: ReportRefreshTaskRepository,
    clock?: () => Date,
  ): void {
    this.refreshTasks = tasks
    if (clock) this.refreshClock = clock
  }

  private releaseStatusForVersion(
    version: ReportVersionRecord,
  ): ReportReleaseStatus | null {
    if (version.batchId) {
      const batch = this.batches.get(version.batchId)
      if (batch) return batch.releaseStatus
    }
    return version.releaseStatus ?? null
  }

  private canonicalBatchOrThrow(batchId: string): ReportBatchRecord | undefined {
    return this.batches.get(batchId)
  }

  private assertNotSuperseded(batchId: string): void {
    const batch = this.batches.get(batchId)
    if (batch?.status === 'SUPERSEDED') {
      throw new HttpError(
        409,
        'This historical report batch was consolidated into the canonical batch.',
        { canonicalBatchId: batch.canonicalBatchId },
      )
    }
  }

  async ensureCanonicalBatch(
    actor: ReportActor,
    input: ReportBatchCreateInput & {
      canonicalKey: string
      preferredBatchId?: string
    },
    audit: ReportAuditContext,
  ): Promise<ReportCanonicalBatchResult> {
    const canonicalKey = input.canonicalKey
    const rows = [...this.batches.values()].filter((row) => {
      if (
        row.schoolId !== actor.schoolId ||
        row.academicYearId !== input.academicYearId ||
        row.academicTermId !== input.academicTermId
      ) {
        return false
      }
      if (row.canonicalKey === canonicalKey) return true
      if (input.preferredBatchId && row.id === input.preferredBatchId) {
        return (row.canonicalKey ?? null) === null
      }
      if (input.scope === 'INDIVIDUAL') return false
      return (
        (row.canonicalKey ?? null) === null &&
        row.scope === input.scope &&
        (row.classId ?? null) === (input.classId ?? null)
      )
    })

    const score = (row: ReportBatchRecord): number => {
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

    const selectable = rows.filter(
      (row) =>
        row.status !== 'SUPERSEDED' || row.canonicalKey === canonicalKey,
    )
    selectable.sort((left, right) => {
      const delta = score(right) - score(left)
      if (delta !== 0) return delta
      return left.createdAt.getTime() - right.createdAt.getTime()
    })
    const selected = selectable[0]

    if (!selected) {
      const created = await super.createBatch(actor, input, audit)
      const row: ReportBatchRecord = {
        ...created,
        canonicalKey,
        canonicalBatchId: null,
        supersededAt: null,
        supersededReason: null,
        sourceFingerprint: input.sourceFingerprint ?? null,
      }
      this.batches.set(row.id, row)
      return {
        batch: { ...row },
        created: true,
        supersededBatchIds: [],
      }
    }

    selected.canonicalKey = canonicalKey
    if (input.sourceFingerprint !== undefined) {
      selected.sourceFingerprint = input.sourceFingerprint
    }
    selected.updatedAt = new Date()

    const duplicates = rows.filter(
      (row) => row.id !== selected.id && row.status !== 'SUPERSEDED',
    )
    const now = new Date()
    for (const duplicate of duplicates) {
      duplicate.status = 'SUPERSEDED'
      duplicate.canonicalBatchId = selected.id
      duplicate.supersededAt = now
      duplicate.supersededReason = 'CONSOLIDATED_CANONICAL'
      duplicate.updatedAt = now
    }
    if (duplicates.length > 0) {
      this.audits.push({
        action: 'REPORT_BATCH_CONSOLIDATED',
        entityId: selected.id,
        metadata: {
          canonicalKey,
          supersededBatchIds: duplicates.map((row) => row.id),
        },
        actorUserId: audit.actorUserId,
        createdAt: now,
      })
    }

    return {
      batch: { ...selected },
      created: false,
      supersededBatchIds: duplicates.map((row) => row.id),
    }
  }

  async prepareCanonicalBatchRun(
    actor: ReportActor,
    batchId: string,
    input: { requestedPupilCount: number },
  ): Promise<ReportBatchRecord> {
    const batch = this.batches.get(batchId)
    if (!batch || batch.schoolId !== actor.schoolId) {
      throw new HttpError(404, 'Report generation batch not found')
    }
    this.assertNotSuperseded(batchId)

    if (batch.status === 'RUNNING') {
      return { ...batch }
    }

    const clearedAt = new Date()
    for (const failure of this.failures) {
      if (
        failure.batchId === batchId &&
        failure.clearedAt === null
      ) {
        failure.clearedAt = clearedAt
      }
    }

    batch.status = 'PENDING'
    batch.requestedPupilCount = input.requestedPupilCount
    batch.generatedCount = 0
    batch.skippedCount = 0
    batch.failedCount = 0
    batch.fatalError = null
    batch.startedAt = null
    batch.completedAt = null
    batch.updatedAt = new Date()
    return { ...batch }
  }

  async listLatestVersionsForTerm(
    actor: ReportActor,
    academicTermId: string,
    pupilIds?: string[],
  ) {
    const allowed = pupilIds ? new Set(pupilIds) : null
    const cards = [...this.cards.values()].filter(
      (card) =>
        card.schoolId === actor.schoolId &&
        card.academicTermId === academicTermId &&
        (!allowed || allowed.has(card.pupilId)),
    )
    const results: Array<{
      reportCardId: string
      pupilId: string
      version: number
      fingerprint: string | null
      batchId: string | null
      releaseStatus: ReportReleaseStatus | null
      storageKey: string
      checksum: string
    }> = []

    for (const card of cards) {
      const latest = [...this.versions.values()]
        .filter((version) => version.reportCardId === card.id)
        .sort((left, right) => right.version - left.version)[0]
      if (!latest) continue
      results.push({
        reportCardId: card.id,
        pupilId: card.pupilId,
        version: latest.version,
        fingerprint: snapshotFingerprint(latest.snapshot),
        batchId: latest.batchId,
        releaseStatus: this.releaseStatusForVersion(latest),
        storageKey: latest.storageKey,
        checksum: latest.checksum,
      })
    }

    return results
  }

  async listCanonicalCandidates(filter: {
    schoolId?: string
    academicYearId?: string
    academicTermId?: string
  }): Promise<ReportBatchRecord[]> {
    return [...this.batches.values()]
      .filter(
        (batch) =>
          (!filter.schoolId || batch.schoolId === filter.schoolId) &&
          (!filter.academicYearId ||
            batch.academicYearId === filter.academicYearId) &&
          (!filter.academicTermId ||
            batch.academicTermId === filter.academicTermId),
      )
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .map((batch) => ({ ...batch }))
  }

  async countActiveRefreshTasks(batchId: string): Promise<{
    pending: number
    processing: number
    awaitingAcceptance: number
    retryScheduled: number
    failed: number
  }> {
    if (!this.refreshTasks) {
      return {
        pending: 0,
        processing: 0,
        awaitingAcceptance: 0,
        retryScheduled: 0,
        failed: 0,
      }
    }
    const tasks = await this.refreshTasks.list({ limit: 500 })
    const scoped = tasks.filter((task) => task.batchId === batchId)
    const now = this.refreshClock()
    const isAwaiting = (task: (typeof scoped)[number]) =>
      task.status === 'FAILED' &&
      (task.lastError ?? '').startsWith('AWAITING_ACCEPTANCE')
    const isPermanent = (task: (typeof scoped)[number]) =>
      task.status === 'FAILED' &&
      !isAwaiting(task) &&
      (task.permanentFailure || task.attempts >= 3)
    return {
      pending: scoped.filter(
        (task) => task.status === 'PENDING' || task.status === 'QUEUED',
      ).length,
      processing: scoped.filter(
        (task) =>
          task.status === 'RUNNING' &&
          task.leaseExpiresAt !== null &&
          task.leaseExpiresAt.getTime() > now.getTime(),
      ).length,
      awaitingAcceptance: scoped.filter(isAwaiting).length,
      retryScheduled: scoped.filter(
        (task) =>
          (task.status === 'RUNNING' &&
            (task.leaseExpiresAt === null ||
              task.leaseExpiresAt.getTime() <= now.getTime())) ||
          (task.status === 'FAILED' &&
            !isAwaiting(task) &&
            !isPermanent(task)),
      ).length,
      failed: scoped.filter(isPermanent).length,
    }
  }

  async listRefreshSweepScopes(limit: number): Promise<
    Array<{
      schoolId: string
      academicYearId: string
      academicTermId: string
      classId: string
    }>
  > {
    const scopes = new Map<
      string,
      {
        schoolId: string
        academicYearId: string
        academicTermId: string
        classId: string
      }
    >()

    for (const version of this.versions.values()) {
      if (this.releaseStatusForVersion(version) !== 'RELEASED') continue
      const card = [...this.cards.values()].find(
        (item) => item.id === version.reportCardId,
      )
      if (!card) continue
      const key = [
        card.schoolId,
        card.academicYearId,
        card.academicTermId,
        card.classId,
      ].join('|')
      if (!scopes.has(key)) {
        scopes.set(key, {
          schoolId: card.schoolId,
          academicYearId: card.academicYearId,
          academicTermId: card.academicTermId,
          classId: card.classId,
        })
      }
      if (scopes.size >= Math.max(1, limit)) break
    }

    return [...scopes.values()]
  }

  override async listRunnableBatches(limit: number) {
    return [...this.batches.values()]
      .filter(
        (batch) =>
          batch.status === 'RUNNING' &&
          batch.releaseStatus !== 'ON_HOLD' &&
          batch.releaseStatus !== 'RETURNED' &&
          (batch.releaseStatus !== 'RELEASED' ||
            Boolean(batch.canonicalKey)),
      )
      .sort((left, right) => left.updatedAt.getTime() - right.updatedAt.getTime())
      .slice(0, limit)
      .map((batch) => ({ id: batch.id, schoolId: batch.schoolId }))
  }

  override async markBatchRunning(
    actor: ReportActor,
    batchId: string,
    requestedPupilCount?: number,
  ) {
    const batch = this.canonicalBatchOrThrow(batchId)
    if (!batch || batch.schoolId !== actor.schoolId) {
      throw new HttpError(404, 'Report generation batch not found')
    }
    this.assertNotSuperseded(batchId)
    return super.markBatchRunning(actor, batchId, requestedPupilCount)
  }

  override async claimBatchGeneration(
    actor: ReportActor,
    batchId: string,
    input: Parameters<FakeReportRepository['claimBatchGeneration']>[2],
  ) {
    const batch = this.canonicalBatchOrThrow(batchId)
    if (batch && batch.schoolId === actor.schoolId) {
      this.assertNotSuperseded(batchId)
    }
    return super.claimBatchGeneration(actor, batchId, input)
  }

  override async saveGeneratedReport(
    actor: ReportActor,
    input: SaveGeneratedReportInput,
    audit: ReportAuditContext,
  ): Promise<StoredVersion> {
    this.assertNotSuperseded(input.batchId)

    const existing = [...this.versions.values()]
      .filter((version) => {
        if (version.batchId !== input.batchId) return false
        const existingCard = [...this.cards.values()].find(
          (card) => card.id === version.reportCardId,
        )
        return existingCard?.pupilId === input.pupilId
      })
      .sort((left, right) => right.version - left.version)[0]

    if (
      !input.allowNewVersion &&
      existing &&
      snapshotsHaveSameContent(existing.snapshot, input.snapshot)
    ) {
      return {
        ...existing,
        releaseStatus: this.releaseStatusForVersion(existing),
      }
    }

    const data: ReportGenerationData | null =
      this.data.find(
        (item) =>
          item.school.id === actor.schoolId &&
          item.class.id === input.classId,
      ) ?? null
    const pupil = data?.pupils.find((item) => item.id === input.pupilId)
    const lookupKey = cardKey(
      actor.schoolId,
      input.academicTermId,
      input.pupilId,
    )
    let card =
      this.cards.get(lookupKey) ??
      [...this.cards.values()].find(
        (item) =>
          item.id === input.reportCardId ||
          (item.schoolId === actor.schoolId &&
            item.academicTermId === input.academicTermId &&
            item.pupilId === input.pupilId),
      )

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
      this.cards.set(lookupKey, card)
    }

    const versionNumber = card.currentVersion + 1
    card.currentVersion = versionNumber
    card.versionCount += 1
    card.updatedAt = new Date()

    const generationActorType =
      actor.role === 'PLATFORM_SUPER_ADMIN'
        ? audit.actorUserId
          ? 'PLATFORM_SUPER_ADMIN'
          : 'AUTOMATIC_WORKER'
        : 'SCHOOL_STAFF'
    const generationActorName =
      generationActorType === 'AUTOMATIC_WORKER'
        ? 'Automatic report worker'
        : generationActorType === 'PLATFORM_SUPER_ADMIN'
          ? 'Platform Super Admin'
          : 'School Administrator'

    const version: StoredVersion = {
      id: input.versionId,
      reportCardId: card.id,
      batchId: input.batchId,
      releaseStatus:
        this.batches.get(input.batchId)?.releaseStatus ?? 'GENERATED',
      version: versionNumber,
      checksum: input.checksum,
      byteSize: input.byteSize,
      pageCount: input.pageCount,
      generatedAt: new Date(),
      generatedByName: generationActorName,
      generationActorType,
      generationActorName,
      snapshot: input.snapshot,
      schoolId: actor.schoolId,
      storageKey: input.storageKey,
      releasedStorageKey: input.releasedArtifact?.storageKey ?? null,
      releasedChecksum: input.releasedArtifact?.checksum ?? null,
      releasedByteSize: input.releasedArtifact?.byteSize ?? null,
    }

    this.versions.set(`${card.id}:${versionNumber}`, version)
    this.audits.push({
      action: 'REPORT_VERSION_GENERATED',
      entityId: version.id,
      metadata: {
        reportCardId: card.id,
        pupilId: input.pupilId,
        version: versionNumber,
        checksum: input.checksum,
        batchId: input.batchId,
      },
      actorUserId: audit.actorUserId,
      createdAt: new Date(),
    })
    return version
  }
}
