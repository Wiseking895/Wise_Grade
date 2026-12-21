import { randomUUID } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { centiToNumber } from '../assessment/calculation.js'
import { HttpError } from '../errors/http-error.js'
import {
  sha256,
  type StorageAdapter,
} from '../storage/storage.js'
import { missingSchoolIdentityFields } from '../lib/school-branding.js'
import {
  ReportWorkerDeferredError,
  isWorkerInterruption,
  raceWithAbort,
  throwIfAborted,
} from './worker-abort.js'
import {
  renderReportPdf,
  type ReportPdfAssets,
  type ReportPdfOptions,
  type ReportPdfResult,
  type ReportTemplate,
} from './pdf.js'
import type {
  ReportActor,
  ReportAssetRecord,
  ReportAuditContext,
  ReportBatchClaimResult,
  ReportBatchDetail,
  ReportBatchProgressUpdate,
  ReportBatchRecord,
  ReportCardRecord,
  ReportClassRecord,
  ReportGenerationData,
  ReportGenerationScope,
  ReportInputRecord,
  ReportInputUpsert,
  ReportRepository,
  ReportRunnableBatch,
  ReportSettingsInput,
  ReportSettingsRecord,
  ReportTiePolicy,
  PublicReportSettings,
  ReportVersionRecord,
  ReportVersionSummary,
  StoredObject,
} from './repository.js'
import {
  buildReportSet,
  type EligibilityFailure,
  type RankingStatus,
  type ReportSnapshot,
} from './snapshot.js'
import { buildZipArchive, safeZipName } from './zip.js'
import { averageCenti } from './ranking.js'
import {
  CHRISTMAS_FIGURE_KEYS,
  buildReportPreview,
  type ChristmasFigureKey,
  type ReportPreviewData,
} from './preview-model.js'
import { loadChristmasFigures } from './christmas.js'
import { reportDateOrderError } from './report-dates.js'
import { withTiming } from '../lib/timing.js'
import type { ReportFailureStage } from './failure-diagnostics.js'

export interface UploadReportAssetInput {
  kind: 'EMBLEM' | 'CREST' | 'SIGNATURE'
  mimeType: string
  originalName: string
  base64: string
}

export interface GenerateReportsInput {
  academicYearId: string
  academicTermId: string
  classId?: string | null
  pupilIds?: string[]
  scope: ReportGenerationScope
}

export type GenerationOutcome = 'GENERATED' | 'SKIPPED' | 'FAILED'

export interface GenerationItemResult {
  pupilId: string
  pupilName: string
  classId: string
  status: GenerationOutcome
  version: number | null
  failureCode: string | null
  failureMessage: string | null
}

export interface GenerateReportsResult {
  batch: ReportBatchRecord
  results: GenerationItemResult[]
}

type ReportSetBuild = ReturnType<typeof buildReportSet>['builds'][number]

export interface ReportWorkerTarget {
  data: ReportGenerationData
  build: ReportSetBuild
}

export interface ReportWorkerPlan {
  totalEligible: number
  targets: ReportWorkerTarget[]
  generatedPupilIds: Set<string>
  failedPupilIds: Set<string>
  skippedPupilIds: Set<string>
}

export interface ReportWorkerPupilOptions {
  /** Aborts storage/render-bound work when the invocation budget is exhausted. */
  signal?: AbortSignal
}

export interface ReportEligibilityItem {
  pupilId: string
  pupilName: string
  eligible: boolean
  acceptedResultCount: number
  failure: EligibilityFailure | null
}

export interface ReportEligibilityResult {
  className: string
  onRoll: number
  eligibleCount: number
  pupils: ReportEligibilityItem[]
}

export interface ClassRankingPupil {
  pupilId: string
  fullName: string
  admissionNumber: string
  /** Existing authenticated pupil-photo endpoint, or null for a default avatar. */
  photoUrl: string | null
  /** Class position from the single unified ranking; null while awaiting scores. */
  position: number | null
  /** Saved-score total for the comparison basis; null while awaiting scores. */
  total: string | null
  /** Saved-score average for the comparison basis; null while awaiting scores. */
  average: string | null
  /** Number of subjects in the comparison basis covered by this pupil. */
  subjectCount: number
  eligible: boolean
  failure: EligibilityFailure | null
}

export interface ClassRankingsResult {
  school: { id: string; name: string }
  academicYear: { id: string; name: string }
  academicTerm: { id: string; name: string; sequence: number }
  class: { id: string; name: string; level: string | null }
  rankingEnabled: boolean
  tiePolicy: ReportTiePolicy
  /** PROVISIONAL until every active subject result is accepted, then FINAL. */
  rankingStatus: RankingStatus
  /**
   * Subjects every ranked pupil covers. The provisional ranking is calculated
   * only from these subjects so no two ranked pupils are compared on different
   * assessment coverage.
   */
  comparisonSubjects: Array<{ id: string; name: string }>
  onRoll: number
  eligibleCount: number
  rankedCount: number
  ineligibleCount: number
  /** Mean of the ranked pupils' saved-score totals across the comparison basis. */
  classAverage: string | null
  /** Latest saved score, settings, input or review update for this class/term. */
  lastUpdated: string | null
  pupils: ClassRankingPupil[]
}

export type ReportRequestClassStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'

export interface ReportRequestClassSummary {
  classId: string
  className: string
  pupilCount: number
  eligiblePupilCount: number
  acceptedResultCount: number
  ineligiblePupilCount: number
  generatedCount: number
  failedCount: number
  status: ReportRequestClassStatus
}

export interface ReportRequestResult {
  batch: ReportBatchRecord
  classes: ReportRequestClassSummary[]
}

export interface ReportPreviewResult {
  data: Buffer
  pageCount: number
  fileName: string
  checksum: string
}

export type ReportPreviewAssetKind = 'logo' | 'photo' | 'signature'

export interface ReportPreviewAsset {
  data: Buffer
  contentType: string
  etag: string
}

export interface ReportPreviewDataResult {
  preview: ReportPreviewData
  selectedVersion: number
}

export interface ReportCollectionItem {
  reportCardId: string
  pupilName: string
  admissionNumber: string
  className: string
  version: number
  pageCount: number
}

export interface ReportCollectionExclusion {
  reportCardId: string
  pupilName: string
  admissionNumber: string
  className: string
  currentVersion: number
  reason: string
}

export interface ReportCollectionPlan {
  academicTermId: string
  classId: string | null
  totalCards: number
  included: ReportCollectionItem[]
  excluded: ReportCollectionExclusion[]
}

export interface ReportArchiveResult {
  data: Buffer
  fileName: string
  checksum: string
  included: ReportCollectionItem[]
  excluded: ReportCollectionExclusion[]
}

/** One exact released report version resolved for durable archive packaging. */
export interface ReportArchiveSource {
  card: ReportCardRecord
  version: ReportVersionRecord
  storageKey: string
}

export interface ReportServiceOptions {
  repository: ReportRepository
  storage: StorageAdapter
  /** Deployment-wide report presentation template. Defaults to standard. */
  template?: ReportTemplate
  renderPdf?: (
    snapshot: ReportSnapshot,
    assets?: ReportPdfAssets,
    options?: ReportPdfOptions,
  ) => Promise<ReportPdfResult>
}

const ALLOWED_ASSET_MIME_TYPES = new Set(['image/png', 'image/jpeg'])
const MAX_ASSET_BYTES = 512 * 1024

function systemActor(schoolId: string): ReportActor {
  return {
    schoolId,
    userId: '',
    membershipId: null,
    role: 'PLATFORM_SUPER_ADMIN',
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The single latest-version rule used by preview, individual PDF, combined
 * PDF, ZIP and archive jobs: the highest version number whose batch is
 * RELEASED. A newer unreleased draft never masks the latest final report.
 */
function latestReleasedVersion<
  T extends {
    version: number
    releaseStatus: ReportVersionSummary['releaseStatus']
  },
>(versions: T[]): T | undefined {
  return [...versions]
    .sort((left, right) => right.version - left.version)
    .find((version) => version.releaseStatus === 'RELEASED')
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

function isSnapshot(value: unknown): value is ReportSnapshot {
  return (
    isRecord(value) &&
    isRecord(value.school) &&
    isRecord(value.pupil) &&
    isRecord(value.academic) &&
    typeof value.draftLabel === 'string' &&
    Array.isArray(value.academic.subjects)
  )
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof HttpError) {
    return error.message
  }

  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.slice(0, 1000)
  }

  return 'An unexpected technical error interrupted report generation. Retry the failed pupil; successful reports are preserved and no data was changed.'
}

/**
 * Phase 5 report orchestration.
 *
 * The service never recalculates assessment results. It consumes the accepted
 * result snapshots through `buildReportSet`, produces an immutable JSON snapshot,
 * renders the PDF, writes the bytes through the private storage adapter, and
 * records the version. A generation run is not a release: stored artifacts keep
 * the INTERNAL DRAFT label. Once a platform administrator releases a batch,
 * preview and download re-render the same snapshot with the released label.
 */
export class ReportService {
  private readonly repository: ReportRepository
  private readonly storage: StorageAdapter
  private readonly renderPdf: NonNullable<ReportServiceOptions['renderPdf']>
  private readonly template: ReportTemplate
  /**
   * Static school mark/signature bytes reused across pupils in one warm worker
   * invocation. Pupil photos are deliberately never cached.
   */
  private readonly workerStaticAssetCache = new Map<string, Buffer | null>()

  constructor(options: ReportServiceOptions) {
    this.repository = options.repository
    this.storage = options.storage
    this.renderPdf = options.renderPdf ?? renderReportPdf
    this.template = options.template ?? 'standard'
  }

  /** Deployment-wide template used when a request omits `template`. */
  get deploymentTemplate(): ReportTemplate {
    return this.template
  }

  /**
   * Renders a report with the deployment-selected presentation template so
   * every generated, previewed, downloaded and merged PDF stays consistent.
   */
  private render(
    snapshot: ReportSnapshot,
    assets?: ReportPdfAssets,
    options: ReportPdfOptions = {},
  ): Promise<ReportPdfResult> {
    return this.renderPdf(snapshot, assets, {
      ...options,
      template: options.template ?? this.template,
    })
  }

  private releasedArtifactKey(
    schoolId: string,
    reportCardId: string,
    version: number,
    template: ReportTemplate,
  ): string {
    return `schools/${schoolId}/released-reports/${reportCardId}/v${version}-${template}.pdf`
  }

  /**
   * Verifies that an existing immutable report object is still present and
   * matches its recorded size/checksum. Uses metadata first so a healthy R2
   * object never has to be downloaded just to be checked.
   */
  private async verifyExistingPdfObject(
    storageKey: string,
    expected: { checksum: string; byteSize: number },
    messages: { missing: string; integrity: string },
  ): Promise<void> {
    const stat = await this.storage.statObject(storageKey)

    if (stat) {
      if (
        stat.byteSize !== expected.byteSize ||
        (stat.checksum !== null &&
          stat.checksum.toLowerCase() !== expected.checksum.toLowerCase())
      ) {
        throw new HttpError(500, messages.integrity)
      }

      if (stat.checksum !== null) {
        return
      }
    }

    const data = await this.storage.getObject(storageKey)

    if (!data) {
      throw new HttpError(404, messages.missing)
    }

    if (
      data.length !== expected.byteSize ||
      sha256(data).toLowerCase() !== expected.checksum.toLowerCase()
    ) {
      throw new HttpError(500, messages.integrity)
    }
  }

  /**
   * Returns a previously cached released rendering only when it belongs to
   * the active deployment template and still matches its recorded checksum.
   * Alternate templates never reuse the deployment cache.
   */
  private async loadVerifiedReleasedArtifact(
    actor: ReportActor,
    reportCardId: string,
    version: ReportVersionRecord,
  ): Promise<{ data: Buffer; checksum: string; byteSize: number } | null> {
    const expectedKey = this.releasedArtifactKey(
      actor.schoolId,
      reportCardId,
      version.version,
      this.deploymentTemplate,
    )

    if (
      version.releasedStorageKey !== expectedKey ||
      !version.releasedChecksum ||
      !version.releasedByteSize
    ) {
      return null
    }

    const cached = await withTiming('r2.get_released_cache', () =>
      this.storage.getObject(expectedKey),
    )

    if (
      !cached ||
      cached.length !== version.releasedByteSize ||
      sha256(cached).toLowerCase() !== version.releasedChecksum.toLowerCase()
    ) {
      return null
    }

    return {
      data: cached,
      checksum: version.releasedChecksum,
      byteSize: cached.length,
    }
  }

  /** Caches the released deployment-template rendering as a private object. */
  private async cacheReleasedArtifact(
    actor: ReportActor,
    reportCardId: string,
    version: ReportVersionRecord,
    rendered: { data: Buffer; checksum: string },
  ): Promise<void> {
    if (!this.repository.setReleasedArtifact) {
      return
    }

    const key = this.releasedArtifactKey(
      actor.schoolId,
      reportCardId,
      version.version,
      this.deploymentTemplate,
    )

    try {
      const stored = await withTiming('r2.put_released_cache', () =>
        this.storage.putObject(key, rendered.data, 'application/pdf'),
      )
      await withTiming('db.set_released_artifact', () =>
        this.repository.setReleasedArtifact!(actor, version.id, {
          storageKey: stored.key,
          checksum: stored.checksum,
          byteSize: stored.byteSize,
        }),
      )
    } catch {
      // Caching is an optimisation; the released rendering is still valid.
    }
  }

  /**
   * Verifies that an uploaded report object exists in private storage with the
   * expected size and content. Uses a metadata probe first; when the adapter
   * cannot report a checksum (legacy/local objects) it falls back to reading
   * the bytes once and comparing their SHA-256. Success is only persisted
   * after this check passes.
   */
  private async verifyStoredPdf(
    storageKey: string,
    expected: { data: Buffer; checksum: string; byteSize: number },
    signal?: AbortSignal,
  ): Promise<void> {
    const stat = await this.storage.statObject(storageKey, { signal })

    if (!stat) {
      throw new HttpError(
        500,
        'Uploaded report PDF could not be found in private storage during verification',
      )
    }

    if (stat.byteSize !== expected.byteSize) {
      throw new HttpError(
        500,
        `Uploaded report PDF size verification failed (expected ${expected.byteSize} bytes, stored ${stat.byteSize})`,
      )
    }

    if (stat.checksum !== null) {
      if (stat.checksum.toLowerCase() !== expected.checksum.toLowerCase()) {
        throw new HttpError(
          500,
          'Uploaded report PDF checksum verification failed in private storage',
        )
      }
      return
    }

    const stored = await this.storage.getObject(storageKey, { signal })

    if (!stored) {
      throw new HttpError(
        500,
        'Uploaded report PDF disappeared from private storage before verification',
      )
    }

    if (
      stored.length !== expected.byteSize ||
      stored.length !== expected.data.length ||
      sha256(stored) !== expected.checksum
    ) {
      throw new HttpError(
        500,
        'Uploaded report PDF integrity verification failed in private storage',
      )
    }
  }

  async getSettings(
    actor: ReportActor,
    academicTermId: string,
  ): Promise<PublicReportSettings | null> {
    const settings = await this.repository.getSettings(actor, academicTermId)

    return settings ? this.publicSettings(actor, settings) : null
  }

  async updateSettings(
    actor: ReportActor,
    input: ReportSettingsInput,
    audit: ReportAuditContext,
  ): Promise<PublicReportSettings> {
    const resolved: ReportSettingsInput = { ...input }
    const bindings = [
      {
        kind: 'EMBLEM',
        assetId: input.emblemAssetId,
        field: 'emblemObjectKey',
      },
      {
        kind: 'CREST',
        assetId: input.crestAssetId,
        field: 'crestObjectKey',
      },
      {
        kind: 'SIGNATURE',
        assetId: input.signatureAssetId,
        field: 'signatureObjectKey',
      },
    ] as const

    for (const binding of bindings) {
      if (binding.assetId === undefined) {
        continue
      }

      if (binding.assetId === null) {
        resolved[binding.field] = null
        continue
      }

      const asset = await this.repository.getAsset(actor, binding.assetId)

      if (!asset || asset.kind !== binding.kind) {
        throw new HttpError(400, 'Selected branding asset was not found')
      }

      resolved[binding.field] = asset.storageKey
    }

    const schoolPrefix = `schools/${actor.schoolId}/`

    for (const key of [
      resolved.emblemObjectKey,
      resolved.crestObjectKey,
      resolved.signatureObjectKey,
    ]) {
      if (key === undefined || key === null) {
        continue
      }

      if (!key.startsWith(schoolPrefix)) {
        throw new HttpError(
          400,
          'Branding assets must belong to the current school',
        )
      }
    }

    const existing = await this.repository.getSettings(
      actor,
      input.academicTermId,
    )
    const dateError = reportDateOrderError(
      input.closingDate !== undefined
        ? input.closingDate
        : existing?.closingDate,
      input.reopeningDate !== undefined
        ? input.reopeningDate
        : existing?.reopeningDate,
    )

    if (dateError) {
      throw new HttpError(400, dateError)
    }

    const saved = await this.repository.updateSettings(actor, resolved, audit)

    return this.publicSettings(actor, saved)
  }

  /**
   * Converts internal settings (which store private object keys) into the
   * client-facing shape. Branding is referenced by asset id only.
   */
  private async publicSettings(
    actor: ReportActor,
    settings: ReportSettingsRecord,
  ): Promise<PublicReportSettings> {
    const assets = await this.repository.listAssets(actor)
    const assetIdByKey = new Map(
      assets.map((asset) => [asset.storageKey, asset.id]),
    )
    const assetIdFor = (key: string | null) =>
      key ? (assetIdByKey.get(key) ?? null) : null

    return {
      id: settings.id,
      schoolId: settings.schoolId,
      academicYearId: settings.academicYearId,
      academicTermId: settings.academicTermId,
      emblemAssetId: assetIdFor(settings.emblemObjectKey),
      crestAssetId: assetIdFor(settings.crestObjectKey),
      signatureAssetId: assetIdFor(settings.signatureObjectKey),
      headteacherLabel: settings.headteacherLabel,
      rankingEnabled: settings.rankingEnabled,
      tiePolicy: settings.tiePolicy,
      aggregatePolicy: settings.aggregatePolicy,
      attendanceRequired: settings.attendanceRequired,
      closingDate: settings.closingDate,
      reopeningDate: settings.reopeningDate,
      createdAt: settings.createdAt,
      updatedAt: settings.updatedAt,
    }
  }

  async listAssets(actor: ReportActor): Promise<ReportAssetRecord[]> {
    return this.repository.listAssets(actor)
  }

  async uploadAsset(
    actor: ReportActor,
    input: UploadReportAssetInput,
    audit: ReportAuditContext,
  ): Promise<ReportAssetRecord> {
    if (!ALLOWED_ASSET_MIME_TYPES.has(input.mimeType)) {
      throw new HttpError(
        400,
        'Branding assets must be PNG or JPEG images',
      )
    }

    const data = Buffer.from(input.base64, 'base64')

    if (data.length === 0) {
      throw new HttpError(400, 'The uploaded image is empty')
    }

    if (data.length > MAX_ASSET_BYTES) {
      throw new HttpError(
        400,
        'Branding images must be 512 KB or smaller',
      )
    }

    const extension = input.mimeType === 'image/png' ? 'png' : 'jpg'
    const storageKey = `schools/${actor.schoolId}/report-assets/${input.kind.toLowerCase()}/${randomUUID()}.${extension}`

    await this.storage.putObject(storageKey, data, input.mimeType)

    try {
      return await this.repository.uploadAsset(
        actor,
        {
          kind: input.kind,
          storageKey,
          mimeType: input.mimeType,
          byteSize: data.length,
          checksum: sha256(data),
          originalName: input.originalName.slice(0, 255),
        },
        audit,
      )
    } catch (error) {
      await this.storage.deleteObject(storageKey).catch(() => undefined)
      throw error
    }
  }

  async getAssetBytes(
    actor: ReportActor,
    assetId: string,
  ): Promise<StoredObject> {
    const asset = await this.repository.getAsset(actor, assetId)

    if (!asset) {
      throw new HttpError(404, 'Report asset not found')
    }

    const data = await this.storage.getObject(asset.storageKey)

    if (!data) {
      throw new HttpError(404, 'Report asset file is missing from private storage')
    }

    if (sha256(data) !== asset.checksum) {
      throw new HttpError(500, 'Report asset failed integrity verification')
    }

    return {
      data,
      mimeType: asset.mimeType,
      fileName: asset.originalName,
      checksum: asset.checksum,
    }
  }

  async listInputs(
    actor: ReportActor,
    filter: { academicTermId: string; classId: string },
  ): Promise<ReportInputRecord[]> {
    this.assertRecordsReader(actor)
    await this.assertRecordsClassReadable(actor, filter.classId)
    return this.repository.listInputs(actor, filter)
  }

  async upsertInput(
    actor: ReportActor,
    input: ReportInputUpsert,
    audit: ReportAuditContext,
  ): Promise<ReportInputRecord> {
    if (actor.role !== 'CLASS_TEACHER') {
      throw new HttpError(
        403,
        'Only the assigned class teacher may edit report inputs for this class',
      )
    }

    const assigned = await this.repository.hasClassTeacherAssignment(
      actor,
      input.classId,
    )

    if (!assigned) {
      throw new HttpError(
        403,
        'Only the assigned class teacher may edit report inputs for this class',
      )
    }

    const existing = (
      await this.repository.listInputs(actor, {
        academicTermId: input.academicTermId,
        classId: input.classId,
      })
    ).find((item) => item.pupilId === input.pupilId)
    const dateError = reportDateOrderError(
      input.closingDate !== undefined
        ? input.closingDate
        : existing?.closingDate,
      input.reopeningDate !== undefined
        ? input.reopeningDate
        : existing?.reopeningDate,
    )

    if (dateError) {
      throw new HttpError(400, dateError)
    }

    return this.repository.upsertInput(actor, input, audit)
  }

  async listClasses(
    actor: ReportActor,
    academicYearId: string,
    academicTermId: string,
  ): Promise<ReportClassRecord[]> {
    const classes = await this.repository.listClassesForTerm(
      actor,
      academicYearId,
      academicTermId,
    )
    const accessible = await this.repository.listAccessibleClassIds(actor)

    if (accessible === null) {
      return classes
    }

    const allowed = new Set(accessible)
    return classes.filter((item) => allowed.has(item.id))
  }

  async checkEligibility(
    actor: ReportActor,
    input: { academicYearId: string; academicTermId: string; classId: string },
  ): Promise<ReportEligibilityResult> {
    this.assertRecordsReader(actor)
    await this.assertRecordsClassReadable(actor, input.classId)
    const data = await this.repository.loadGenerationData(actor, input)
    const built = buildReportSet(data)

    return {
      className: data.class.name,
      onRoll: data.onRoll,
      eligibleCount: built.eligibleCount,
      pupils: built.builds.map((build) => ({
        pupilId: build.pupil.id,
        pupilName: fullName(build.pupil),
        eligible: build.eligible,
        acceptedResultCount: build.snapshot?.source.acceptedSubmissions ?? 0,
        failure: build.failure,
      })),
    }
  }

  /**
   * Complete class ranking for one class, academic year and term.
   *
   * This is the single ranking read used by both the Ranking page and the
   * floating widget. Positions, totals and averages come from the provisional
   * ranking entries in `buildReportSet`, which use the latest saved subject
   * scores whether they are draft, saved-but-unsubmitted, submitted or
   * accepted. Ranking eligibility never depends on report-card calendar,
   * reopening-date, attendance or print constraints. Pupils without comparable
   * data are returned with null position/score values and an explicit
   * "awaiting sufficient scores" failure rather than invented results. The
   * same ranking reports PROVISIONAL until every active subject result is
   * accepted, then FINAL. The same records-reader and class-assignment checks
   * as report eligibility protect this read.
   */
  async getClassRankings(
    actor: ReportActor,
    input: { academicYearId: string; academicTermId: string; classId: string },
  ): Promise<ClassRankingsResult> {
    this.assertRecordsReader(actor)
    await this.assertRecordsClassReadable(actor, input.classId)
    const data = await this.repository.loadGenerationData(actor, input)
    const built = buildReportSet(data)
    const entriesById = new Map(
      built.rankingEntries.map((entry) => [entry.pupil.id, entry]),
    )
    const ordered: typeof built.rankingEntries = []
    const included = new Set<string>()

    if (built.settings.rankingEnabled) {
      for (const ranking of built.rankingPositions) {
        const entry = entriesById.get(ranking.pupilId)

        if (entry && !included.has(entry.pupil.id)) {
          ordered.push(entry)
          included.add(entry.pupil.id)
        }
      }
    }

    for (const entry of built.rankingEntries) {
      if (!included.has(entry.pupil.id)) {
        ordered.push(entry)
        included.add(entry.pupil.id)
      }
    }

    let totalCenti = 0
    let subjectResults = 0
    const timestamps: Date[] = []
    const considerDate = (value: Date | null | undefined): void => {
      if (!value) return
      if (!Number.isFinite(value.getTime())) return
      timestamps.push(value)
    }

    considerDate(data.settings?.updatedAt)
    for (const row of data.inputs) considerDate(row.updatedAt)
    for (const row of data.submissions) considerDate(row.reviewedAt)
    // A draft save updates its PupilSubjectScore rows without touching a
    // submission review timestamp, so include the saved score time as well.
    for (const row of data.scores) considerDate(row.updatedAt)
    const latest = timestamps.reduce<Date | null>((newest, value) => {
      if (!newest || value.getTime() > newest.getTime()) return value
      return newest
    }, null)

    const pupils: ClassRankingPupil[] = ordered.map((entry) => {
      if (
        entry.eligible &&
        entry.totalCenti !== null &&
        entry.subjectCount > 0
      ) {
        totalCenti += entry.totalCenti
        subjectResults += entry.subjectCount
      }

      return {
        pupilId: entry.pupil.id,
        fullName: fullName(entry.pupil),
        admissionNumber: entry.pupil.admissionNumber,
        photoUrl:
          entry.pupil.photoReference && entry.pupil.photoUpdatedAt
            ? `/api/schools/${encodeURIComponent(actor.schoolId)}/pupils/${encodeURIComponent(entry.pupil.id)}/photo?v=${entry.pupil.photoUpdatedAt.getTime()}`
            : null,
        position: entry.position,
        total: entry.total,
        average: entry.average,
        subjectCount: entry.subjectCount,
        eligible: entry.eligible,
        failure: entry.failure,
      }
    })

    return {
      school: { id: data.school.id, name: data.school.name },
      academicYear: { id: data.academicYear.id, name: data.academicYear.name },
      academicTerm: {
        id: data.academicTerm.id,
        name: data.academicTerm.name,
        sequence: data.academicTerm.sequence,
      },
      class: {
        id: data.class.id,
        name: data.class.name,
        level: data.class.level,
      },
      rankingEnabled: built.settings.rankingEnabled,
      tiePolicy: built.settings.tiePolicy,
      rankingStatus: built.rankingStatus,
      comparisonSubjects: built.comparisonSubjects.map((subject) => ({
        id: subject.id,
        name: subject.name,
      })),
      onRoll: data.onRoll,
      eligibleCount: built.rankingEligibleCount,
      rankedCount: pupils.filter((pupil) => pupil.position !== null).length,
      ineligibleCount: pupils.filter((pupil) => !pupil.eligible).length,
      classAverage:
        subjectResults > 0
          ? centiToNumber(averageCenti(totalCenti, subjectResults)).toFixed(2)
          : null,
      lastUpdated: latest?.toISOString() ?? null,
      pupils,
    }
  }

  async generate(
    actor: ReportActor,
    input: GenerateReportsInput,
    audit: ReportAuditContext,
  ): Promise<GenerateReportsResult> {
    if (input.scope === 'TERM' && input.classId) {
      throw new HttpError(
        400,
        'A term-wide generation run must not target a single class',
      )
    }

    if (input.scope !== 'TERM' && !input.classId) {
      throw new HttpError(400, 'A class is required for this generation run')
    }

    const classIds =
      input.scope === 'TERM'
        ? (
            await this.repository.listClassesForTerm(
              actor,
              input.academicYearId,
              input.academicTermId,
            )
          ).map((item) => item.id)
        : [input.classId!]

    if (classIds.length === 0) {
      throw new HttpError(
        400,
        'No classes with active pupil enrollments were found for this term',
      )
    }

    const datasets: ReportGenerationData[] = []

    for (const classId of classIds) {
      datasets.push(
        await this.repository.loadGenerationData(actor, {
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          classId,
        }),
      )
    }

    // A report is a formal school document. New generations are blocked until
    // the school has supplied the identity details printed on it. Historical
    // snapshots remain downloadable because this guard runs only on generate.
    this.assertSchoolIdentityComplete(datasets[0]!.school)

    const allBuilds = datasets.flatMap((data) =>
      buildReportSet(data).builds.map((build) => ({ data, build })),
    )
    let targets = allBuilds

    if (input.pupilIds && input.pupilIds.length > 0) {
      const requested = new Set(input.pupilIds)
      const available = new Set(allBuilds.map((item) => item.build.pupil.id))

      for (const pupilId of requested) {
        if (!available.has(pupilId)) {
          throw new HttpError(
            400,
            'One or more selected pupils are not actively enrolled in the target class or term',
          )
        }
      }

      targets = allBuilds.filter((item) => requested.has(item.build.pupil.id))
    }

    if (targets.length === 0) {
      throw new HttpError(
        400,
        'There are no pupils to generate reports for in the selected scope',
      )
    }

    const batch = await this.repository.createBatch(
      actor,
      {
        academicYearId: input.academicYearId,
        academicTermId: input.academicTermId,
        classId: input.scope === 'TERM' ? null : input.classId!,
        scope: input.scope,
        requestedPupilCount: targets.length,
      },
      audit,
    )

    await this.repository.markBatchRunning(actor, batch.id)

    const results: GenerationItemResult[] = []
    let generatedCount = 0
    let skippedCount = 0
    let failedCount = 0

    for (const { data, build } of targets) {
      const pupilName = fullName(build.pupil)

      if (!build.eligible || !build.snapshot) {
        const failure = build.failure ?? {
          code: 'RESULTS_INCOMPLETE',
          message: 'Required accepted results are incomplete.',
        }

        await this.repository.recordFailure(actor, {
          batchId: batch.id,
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          classId: data.class.id,
          pupilId: build.pupil.id,
          pupilName,
          code: failure.code,
          message: failure.message,
          stage: 'VALIDATION',
        })

        failedCount += 1
        results.push({
          pupilId: build.pupil.id,
          pupilName,
          classId: data.class.id,
          status: 'FAILED',
          version: null,
          failureCode: failure.code,
          failureMessage: failure.message,
        })
        continue
      }

      let phase: ReportFailureStage = 'DATA_RETRIEVAL'
      let uploaded = false
      let putAttempted = false
      const versionId = randomUUID()
      const storageKey = `schools/${actor.schoolId}/reports/${input.academicTermId}/${build.pupil.id}/${versionId}.pdf`

      try {
        phase = 'DATA_RETRIEVAL'
        const skipped = await this.canSkipGeneration(
          actor,
          input.academicTermId,
          build.snapshot,
          build.pupil.id,
        )

        if (skipped !== null) {
          skippedCount += 1
          results.push({
            pupilId: build.pupil.id,
            pupilName,
            classId: data.class.id,
            status: 'SKIPPED',
            version: skipped,
            failureCode: null,
            failureMessage: null,
          })
          continue
        }

        phase = 'DATA_RETRIEVAL'
        const assets = await this.loadAssets(build.snapshot)
        phase = 'PDF_GENERATION'
        const pdf = await this.render(build.snapshot, assets)
        phase = 'STORAGE'
        putAttempted = true
        await this.storage.putObject(storageKey, pdf.data, 'application/pdf')
        uploaded = true
        await this.verifyStoredPdf(storageKey, pdf)
        phase = 'PERSISTENCE'
        const saved = await this.repository.saveGeneratedReport(
          actor,
          {
            versionId,
            batchId: batch.id,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
            classId: data.class.id,
            pupilId: build.pupil.id,
            snapshot: build.snapshot,
            storageKey,
            checksum: pdf.checksum,
            byteSize: pdf.byteSize,
            pageCount: pdf.pageCount,
          },
          audit,
        )

        if (saved.id !== versionId) {
          await this.storage.deleteObject(storageKey).catch(() => undefined)
          uploaded = false
        }

        generatedCount += 1
        results.push({
          pupilId: build.pupil.id,
          pupilName,
          classId: data.class.id,
          status: 'GENERATED',
          version: saved.version,
          failureCode: null,
          failureMessage: null,
        })
      } catch (error) {
        if (uploaded || putAttempted) {
          await this.storage.deleteObject(storageKey).catch(() => undefined)
        }

        const message = safeFailureMessage(error)

        await this.repository
          .recordFailure(actor, {
            batchId: batch.id,
            academicYearId: input.academicYearId,
            academicTermId: input.academicTermId,
            classId: data.class.id,
            pupilId: build.pupil.id,
            pupilName,
            code: 'GENERATION_FAILED',
            message,
            stage: phase,
          })
          .catch(() => undefined)

        failedCount += 1
        results.push({
          pupilId: build.pupil.id,
          pupilName,
          classId: data.class.id,
          status: 'FAILED',
          version: null,
          failureCode: 'GENERATION_FAILED',
          failureMessage: message,
        })
      }
    }

    const status =
      generatedCount + skippedCount === 0 && failedCount > 0
        ? 'FAILED'
        : failedCount > 0
          ? 'COMPLETED_WITH_FAILURES'
          : 'COMPLETED'

    const completed = await this.repository.completeBatch(actor, batch.id, {
      status,
      generatedCount,
      skippedCount,
      failedCount,
    })

    return { batch: completed, results }
  }

  /**
   * Builds a per-class preflight for a term. This is the request-time view the
   * school administrator and platform reviewer see before generation.
   */
  async buildClassSummaries(
    actor: ReportActor,
    academicYearId: string,
    academicTermId: string,
  ): Promise<ReportRequestClassSummary[]> {
    const classes = await this.repository.listClassesForTerm(
      actor,
      academicYearId,
      academicTermId,
    )
    const summaries: ReportRequestClassSummary[] = []

    for (const item of classes) {
      const eligibility = await this.checkEligibility(actor, {
        academicYearId,
        academicTermId,
        classId: item.id,
      })
      const acceptedResultCount = eligibility.pupils.reduce(
        (total, pupil) => total + pupil.acceptedResultCount,
        0,
      )

      summaries.push({
        classId: item.id,
        className: item.name,
        pupilCount: eligibility.pupils.length,
        eligiblePupilCount: eligibility.eligibleCount,
        acceptedResultCount,
        ineligiblePupilCount:
          eligibility.pupils.length - eligibility.eligibleCount,
        generatedCount: 0,
        failedCount: 0,
        status: 'PENDING',
      })
    }

    return summaries
  }

  /**
   * Creates the school's report-generation request. Academic acceptance has
   * already happened in the school workspace; the request is therefore created
   * in the APPROVED state, ready for the platform's single Generate Reports
   * action. No developer approval step exists.
   */
  async createRequest(
    actor: ReportActor,
    input: { academicYearId: string; academicTermId: string },
    audit: ReportAuditContext,
  ): Promise<ReportRequestResult> {
    if (actor.role !== 'SCHOOL_ADMIN') {
      throw new HttpError(
        403,
        'Only a school administrator may submit a report-generation request.',
      )
    }

    const classes = await this.buildClassSummaries(
      actor,
      input.academicYearId,
      input.academicTermId,
    )

    if (classes.length === 0) {
      throw new HttpError(
        400,
        'No classes with active pupil enrollments were found for this term.',
      )
    }

    const eligiblePupilCount = classes.reduce(
      (total, item) => total + item.eligiblePupilCount,
      0,
    )
    // Missing optional/incomplete inputs are tolerated at generation time,
    // but a term with no accepted academic result at all has not completed
    // academic review and must never produce a report request.
    const acceptedResultCount = classes.reduce(
      (total, item) => total + item.acceptedResultCount,
      0,
    )

    if (eligiblePupilCount === 0 || acceptedResultCount === 0) {
      throw new HttpError(
        400,
        'No accepted academic results are available for this term. Complete academic review and acceptance before requesting report generation.',
        {
          issues: classes.map((item) => ({
            classId: item.classId,
            className: item.className,
            ineligiblePupilCount: item.ineligiblePupilCount,
          })),
        },
      )
    }

    // Reports are consolidated per pupil per term. A pupil whose released
    // final report still matches the accepted data needs no new version, so a
    // request that would only repeat already-reported pupils is refused. This
    // is what lets a later request cover a newly enrolled pupil without
    // duplicating the reports of everyone else.
    const datasets = await this.loadTermDatasets(
      actor,
      input.academicYearId,
      input.academicTermId,
    )
    let uncoveredEligiblePupils = 0

    for (const data of datasets) {
      for (const build of buildReportSet(data).builds) {
        if (!build.eligible || !build.snapshot) {
          continue
        }

        const reusable = await this.findReusableFinalReport(
          actor,
          input.academicTermId,
          build.snapshot,
          build.pupil.id,
        )

        if (reusable === null) {
          uncoveredEligiblePupils += 1
        }
      }
    }

    if (uncoveredEligiblePupils === 0) {
      throw new HttpError(
        400,
        'Every eligible pupil already has a released final report for this term. There is nothing new to request.',
      )
    }

    // The request snapshot is the current on-roll population for the term, not
    // only the currently eligible subset. Ineligible pupils stay in the
    // snapshot and are recorded with a clear reason during generation, so the
    // request counters always reconcile with the pupils it covered. Pupils who
    // already have a matching released final report are counted as skipped
    // rather than generating a duplicate version.
    const requestedPupilCount = classes.reduce(
      (total, item) => total + item.pupilCount,
      0,
    )

    const batch = await this.repository.createRequestBatch(
      actor,
      {
        academicYearId: input.academicYearId,
        academicTermId: input.academicTermId,
        classId: null,
        scope: 'TERM',
        requestedPupilCount,
        status: 'PENDING',
        releaseStatus: 'APPROVED',
        submittedAt: new Date(),
        submittedByMembershipId: actor.membershipId,
        auditAction: 'REPORT_REQUEST_SUBMITTED',
      },
      audit,
    )

    return { batch, classes }
  }

  /**
   * Returns a request batch with its class breakdown.
   *
   * Once a batch has started, its class rows are derived from the batch's own
   * versions and failures. Recomputing them from the live roster made a later
   * enrollment appear inside an earlier request (for example Requested 1 but
   * Pupils 2 / Ineligible 2). A request that has not started yet still shows the
   * live accepted-result preflight, because that is the snapshot generation
   * will consume.
   */
  async getRequest(
    actor: ReportActor,
    batchId: string,
  ): Promise<{ batch: ReportBatchDetail; classes: ReportRequestClassSummary[] }> {
    const batch = await this.getBatch(actor, batchId)

    if (
      batch.status === 'PENDING' &&
      batch.versions.length === 0 &&
      batch.failures.length === 0
    ) {
      return {
        batch,
        classes: await this.buildClassSummaries(
          actor,
          batch.academicYearId,
          batch.academicTermId,
        ),
      }
    }

    return { batch, classes: await this.batchClassSummaries(actor, batch) }
  }

  private async batchClassSummaries(
    actor: ReportActor,
    batch: ReportBatchDetail,
  ): Promise<ReportRequestClassSummary[]> {
    const classNames = new Map<string, string>()

    try {
      const classes = await this.repository.listClassesForTerm(
        actor,
        batch.academicYearId,
        batch.academicTermId,
      )

      for (const item of classes) {
        classNames.set(item.id, item.name)
      }
    } catch {
      // Class names are cosmetic. A batch must remain viewable even when its
      // class has since been archived.
    }

    if (batch.classId && batch.className) {
      classNames.set(batch.classId, batch.className)
    }

    const generated = new Map<string, Set<string>>()
    const failed = new Map<string, Set<string>>()
    const acceptedResults = new Map<string, number>()

    const addPupil = (
      target: Map<string, Set<string>>,
      classId: string,
      pupilId: string,
    ) => {
      const pupils = target.get(classId) ?? new Set<string>()
      pupils.add(pupilId)
      target.set(classId, pupils)
    }

    for (const version of batch.versions) {
      addPupil(generated, version.classId, version.pupilId)
      // Accepted results come from the immutable snapshot captured when the
      // report was generated, so a later academic edit cannot rewrite history.
      acceptedResults.set(
        version.classId,
        (acceptedResults.get(version.classId) ?? 0) +
          version.acceptedResultCount,
      )
    }

    for (const failure of batch.failures) {
      if (failure.pupilId) {
        addPupil(failed, failure.classId, failure.pupilId)
      }
    }

    const classIds = new Set<string>([
      ...generated.keys(),
      ...failed.keys(),
    ])

    if (batch.classId) {
      classIds.add(batch.classId)
    }

    // A fatal error can leave pupils unprocessed without a failure row. The
    // batch counters still include them, so attribute the remainder to the
    // class row instead of silently dropping pupils from the breakdown.
    let attributedFailures = 0

    for (const pupils of failed.values()) {
      attributedFailures += pupils.size
    }

    let unattributedFailures = Math.max(
      0,
      batch.failedCount - attributedFailures,
    )
    const fallbackClassId =
      batch.classId ??
      [...classIds][0] ??
      'all-classes'

    if (unattributedFailures > 0) {
      classIds.add(fallbackClassId)
    }

    const summaries: ReportRequestClassSummary[] = []

    for (const classId of classIds) {
      const generatedCount = generated.get(classId)?.size ?? 0
      const failedCount = failed.get(classId)?.size ?? 0
      const extraFailures =
        classId === fallbackClassId ? unattributedFailures : 0
      unattributedFailures -= extraFailures
      const skippedCount =
        classIds.size === 1 ? batch.skippedCount : 0
      const totalFailed = failedCount + extraFailures
      const pupilCount = generatedCount + skippedCount + totalFailed

      if (pupilCount === 0) {
        continue
      }

      let status: ReportRequestClassSummary['status'] = 'PENDING'

      if (batch.status === 'RUNNING') {
        status = 'RUNNING'
      } else if (totalFailed > 0 && generatedCount + skippedCount > 0) {
        status = 'PARTIAL'
      } else if (totalFailed > 0) {
        status = 'FAILED'
      } else if (generatedCount + skippedCount > 0) {
        status = 'COMPLETED'
      }

      summaries.push({
        classId,
        className: classNames.get(classId) ?? 'All classes',
        pupilCount,
        eligiblePupilCount: generatedCount + skippedCount,
        acceptedResultCount: acceptedResults.get(classId) ?? 0,
        ineligiblePupilCount: totalFailed,
        generatedCount,
        failedCount: totalFailed,
        status,
      })
    }

    if (summaries.length > 0) {
      return summaries.sort((a, b) => a.className.localeCompare(b.className))
    }

    // No per-pupil records and no class name: show the aggregate outcome so a
    // failed batch can never look like a fresh, successful one.
    return [
      {
        classId: fallbackClassId,
        className: batch.className ?? 'All classes',
        pupilCount: batch.requestedPupilCount,
        eligiblePupilCount: batch.generatedCount + batch.skippedCount,
        acceptedResultCount: [...acceptedResults.values()].reduce(
          (total, count) => total + count,
          0,
        ),
        ineligiblePupilCount: batch.failedCount,
        generatedCount: batch.generatedCount,
        failedCount: batch.failedCount,
        status:
          batch.status === 'RUNNING'
            ? 'RUNNING'
            : batch.failedCount > 0
              ? batch.generatedCount > 0
                ? 'PARTIAL'
                : 'FAILED'
              : batch.generatedCount > 0
                ? 'COMPLETED'
                : 'PENDING',
      },
    ]
  }

  /**
   * Loads the durable worker plan for a claimed request. Versions, failure rows
   * and skip audits are authoritative; creation-time enrollment timestamps
   * reconstruct pupils not yet attempted, so an interrupted invocation resumes
   * without dropping original pupils or adding later enrollments.
   */
  async loadWorkerPlan(
    actor: ReportActor,
    batch: ReportBatchDetail,
    options: { signal?: AbortSignal } = {},
  ): Promise<ReportWorkerPlan> {
    const signal = options.signal
    throwIfAborted(signal)
    const datasets = batch.classId
      ? await this.loadClassDatasets(
          actor,
          batch.academicYearId,
          batch.academicTermId,
          [batch.classId],
        )
      : await this.loadTermDatasets(
          actor,
          batch.academicYearId,
          batch.academicTermId,
        )

    throwIfAborted(signal)
    this.assertSchoolIdentityComplete(datasets[0]!.school)

    const builds = datasets.flatMap((data) =>
      buildReportSet(data).builds.map((build) => ({ data, build })),
    )
    throwIfAborted(signal)
    const skipEvents = await this.repository.listSkippedPupils(actor, batch.id)
    throwIfAborted(signal)
    const latestSkips = new Map<string, (typeof skipEvents)[number]>()
    for (const event of skipEvents) {
      const existing = latestSkips.get(event.pupilId)
      if (!existing || event.recordedAt >= existing.recordedAt) {
        latestSkips.set(event.pupilId, event)
      }
    }

    const snapshot = this.requestPupilSnapshot(
      batch,
      builds,
      new Set(skipEvents.map((event) => event.pupilId)),
    )
    const generatedPupilIds = new Set(
      batch.versions.map((version) => version.pupilId),
    )
    const failedPupilIds = new Set(
      batch.failures
        .map((failure) => failure.pupilId)
        .filter(
          (pupilId): pupilId is string =>
            Boolean(pupilId) && !generatedPupilIds.has(pupilId!),
        ),
    )
    const skippedPupilIds = new Set<string>()

    for (const { build } of builds) {
      const pupilId = build.pupil.id
      if (
        !snapshot.has(pupilId) ||
        generatedPupilIds.has(pupilId) ||
        failedPupilIds.has(pupilId)
      ) {
        continue
      }

      const event = latestSkips.get(pupilId)
      if (
        event?.fingerprint &&
        build.snapshot &&
        event.fingerprint === build.snapshot.fingerprint
      ) {
        skippedPupilIds.add(pupilId)
      }
    }

    const targets = builds.filter(({ build }) => {
      const pupilId = build.pupil.id
      return (
        snapshot.has(pupilId) &&
        !generatedPupilIds.has(pupilId) &&
        !failedPupilIds.has(pupilId) &&
        !skippedPupilIds.has(pupilId)
      )
    })

    return {
      totalEligible: snapshot.size,
      targets,
      generatedPupilIds,
      failedPupilIds,
      skippedPupilIds,
    }
  }

  /**
   * Processes one pupil inside a lease-owned worker invocation. Per-pupil
   * rendering/storage failures become GENERATION_FAILED rows and do not abort
   * the remaining pupils. A deadline/abort interruption is different: it is
   * re-thrown as a deferred result so no failure row is written and the same
   * pupil is retried by a later invocation.
   */
  async processWorkerPupil(
    actor: ReportActor,
    batch: ReportBatchDetail,
    audit: ReportAuditContext,
    target: ReportWorkerTarget,
    options: ReportWorkerPupilOptions = {},
  ): Promise<GenerationItemResult> {
    const { data, build } = target
    const pupilName = fullName(build.pupil)
    const signal = options.signal
    throwIfAborted(signal)

    if (!build.eligible || !build.snapshot) {
      const failure = build.failure ?? {
        code: 'RESULTS_INCOMPLETE',
        message: 'Required accepted results are incomplete.',
      }

      await this.repository.recordFailure(actor, {
        batchId: batch.id,
        academicYearId: batch.academicYearId,
        academicTermId: batch.academicTermId,
        classId: data.class.id,
        pupilId: build.pupil.id,
        pupilName,
        code: failure.code,
        message: failure.message,
        stage: 'VALIDATION',
      })

      return {
        pupilId: build.pupil.id,
        pupilName,
        classId: data.class.id,
        status: 'FAILED',
        version: null,
        failureCode: failure.code,
        failureMessage: failure.message,
      }
    }

    let uploaded = false
    let putAttempted = false
    let phase: ReportFailureStage = 'DATA_RETRIEVAL'
    const versionId = randomUUID()
    const storageKey = `schools/${actor.schoolId}/reports/${batch.academicTermId}/${build.pupil.id}/${versionId}.pdf`

    try {
      phase = 'DATA_RETRIEVAL'
      const reusable = await raceWithAbort(
        this.findReusableFinalReport(
          actor,
          batch.academicTermId,
          build.snapshot,
          build.pupil.id,
          signal,
        ),
        signal,
      )

      throwIfAborted(signal)

      if (reusable !== null) {
        await this.repository.recordBatchEvent(
          actor,
          batch.id,
          'REPORT_PUPIL_SKIPPED',
          {
            pupilId: build.pupil.id,
            fingerprint: build.snapshot.fingerprint,
            version: reusable,
          },
          audit,
        )

        return {
          pupilId: build.pupil.id,
          pupilName,
          classId: data.class.id,
          status: 'SKIPPED',
          version: reusable,
          failureCode: null,
          failureMessage: null,
        }
      }

      phase = 'DATA_RETRIEVAL'
      const assets = await raceWithAbort(
        this.loadAssets(build.snapshot, true, signal),
        signal,
      )
      throwIfAborted(signal)
      phase = 'PDF_GENERATION'
      const pdf = await raceWithAbort(
        this.render(build.snapshot, assets),
        signal,
      )
      throwIfAborted(signal)

      phase = 'STORAGE'
      putAttempted = true
      await raceWithAbort(
        this.storage.putObject(storageKey, pdf.data, 'application/pdf', {
          signal,
        }),
        signal,
      )
      uploaded = true
      await raceWithAbort(
        this.verifyStoredPdf(storageKey, pdf, signal),
        signal,
      )
      throwIfAborted(signal)

      phase = 'PERSISTENCE'
      const saved = await this.repository.saveGeneratedReport(
        actor,
        {
          versionId,
          batchId: batch.id,
          academicYearId: batch.academicYearId,
          academicTermId: batch.academicTermId,
          classId: data.class.id,
          pupilId: build.pupil.id,
          snapshot: build.snapshot,
          storageKey,
          checksum: pdf.checksum,
          byteSize: pdf.byteSize,
          pageCount: pdf.pageCount,
        },
        audit,
      )

      if (saved.id !== versionId) {
        await this.storage
          .deleteObject(storageKey, { timeoutMs: 5_000 })
          .catch(() => undefined)
      }

      return {
        pupilId: build.pupil.id,
        pupilName,
        classId: data.class.id,
        status: 'GENERATED',
        version: saved.version,
        failureCode: null,
        failureMessage: null,
      }
    } catch (error) {
      const interrupted =
        signal?.aborted === true || isWorkerInterruption(error)

      if (uploaded || (putAttempted && interrupted)) {
        // Best-effort cleanup with its own short timeout so a hanging delete
        // cannot consume the invocation reserve after the deadline.
        await this.storage
          .deleteObject(storageKey, { timeoutMs: 5_000 })
          .catch(() => undefined)
      }

      // A deadline or storage timeout means the pupil was not completed. Do
      // not write a permanent failure row: the durable batch stays RUNNING and
      // the next invocation resumes from the last persisted pupil outcome.
      if (interrupted) {
        throw new ReportWorkerDeferredError(
          signal?.reason instanceof Error
            ? signal.reason.message
            : 'Report worker time budget reached',
        )
      }

      const message = safeFailureMessage(error)

      await this.repository.recordFailure(actor, {
        batchId: batch.id,
        academicYearId: batch.academicYearId,
        academicTermId: batch.academicTermId,
        classId: data.class.id,
        pupilId: build.pupil.id,
        pupilName,
        code: 'GENERATION_FAILED',
        message,
        stage: phase,
      })

      return {
        pupilId: build.pupil.id,
        pupilName,
        classId: data.class.id,
        status: 'FAILED',
        version: null,
        failureCode: 'GENERATION_FAILED',
        failureMessage: message,
      }
    }
  }

  async claimBatchGeneration(
    actor: ReportActor,
    batchId: string,
    audit: ReportAuditContext,
    mode: 'generate' | 'retry',
    requestedPupilCount?: number,
    pupilIds?: string[],
  ): Promise<ReportBatchClaimResult> {
    return this.repository.claimBatchGeneration(actor, batchId, {
      mode,
      audit,
      requestedPupilCount,
      pupilIds,
    })
  }

  async listRunnableBatches(limit = 10): Promise<ReportRunnableBatch[]> {
    return this.repository.listRunnableBatches(limit)
  }

  async getWorkerBatch(batchId: string): Promise<ReportBatchDetail | null> {
    return this.repository.getBatchForWorker(batchId)
  }

  async getWorkerAuditActor(batchId: string): Promise<string | null> {
    return this.repository.getGenerationActor(batchId)
  }

  async updateWorkerProgress(
    actor: ReportActor,
    batchId: string,
    progress: ReportBatchProgressUpdate,
    audit: ReportAuditContext,
  ): Promise<ReportBatchRecord> {
    return this.repository.updateBatchProgress(
      actor,
      batchId,
      progress,
      audit,
    )
  }

  async recordWorkerEvent(
    actor: ReportActor,
    batchId: string,
    action: string,
    metadata: Record<string, unknown> | undefined,
    audit: ReportAuditContext,
  ): Promise<void> {
    return this.repository.recordBatchEvent(
      actor,
      batchId,
      action,
      metadata,
      audit,
    )
  }

  async completeWorkerBatch(
    actor: ReportActor,
    batchId: string,
    audit: ReportAuditContext,
    counts: {
      generatedCount: number
      skippedCount: number
      failedCount: number
      fatalError?: string | null
    },
  ): Promise<ReportBatchRecord> {
    const fatalError = counts.fatalError ?? null
    const status = fatalError
      ? 'FAILED'
      : counts.generatedCount + counts.skippedCount === 0 &&
          counts.failedCount > 0
        ? 'FAILED'
        : counts.failedCount > 0
          ? 'COMPLETED_WITH_FAILURES'
          : 'COMPLETED'
    const completed = await this.repository.completeBatch(actor, batchId, {
      status,
      generatedCount: counts.generatedCount,
      skippedCount: counts.skippedCount,
      failedCount: counts.failedCount,
      fatalError,
    })

    await this.repository.recordBatchEvent(
      actor,
      batchId,
      fatalError
        ? 'REPORT_GENERATION_FAILED'
        : status === 'FAILED'
          ? 'REPORT_GENERATION_FAILED'
          : status === 'COMPLETED_WITH_FAILURES'
            ? 'REPORT_GENERATION_PARTIAL_FAILURE'
            : 'REPORT_GENERATION_COMPLETED',
      {
        generatedCount: counts.generatedCount,
        failedCount: counts.failedCount,
        skippedCount: counts.skippedCount,
        ...(fatalError ? { fatalError } : {}),
      },
      audit,
    )

    return completed
  }

  /**
   * Generates an existing request into the pupil snapshot it was created with.
   *
   * A pupil whose identical final report has already been released is counted
   * as skipped instead of receiving a duplicate version. If every pupil in the
   * request is already consolidated, nothing is written and the request is
   * left untouched so its audit history remains accurate.
   */
  async generateIntoBatch(
    actor: ReportActor,
    batchId: string,
    audit: ReportAuditContext,
    options: { retry?: boolean; pupilIds?: string[] } = {},
  ): Promise<GenerateReportsResult> {
    const batch = await this.getBatch(actor, batchId)

    if (batch.status === 'RUNNING') {
      throw new HttpError(
        409,
        'Report generation is already running for this request.',
      )
    }

    if (options.retry) {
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
        options.pupilIds && options.pupilIds.length > 0
          ? new Set(options.pupilIds)
          : null
      const activeFailures = batch.failures.filter(
        (failure) => failure.clearedAt == null,
      )
      const failedPupils = new Set(
        activeFailures
          .filter(
            (failure) =>
              failure.pupilId !== null &&
              (requestedPupilIds === null ||
                requestedPupilIds.has(failure.pupilId)),
          )
          .map((failure) => failure.pupilId)
          .filter((pupilId): pupilId is string => Boolean(pupilId)),
      )

      if (requestedPupilIds !== null) {
        const missing = [...requestedPupilIds].filter(
          (pupilId) => !failedPupils.has(pupilId),
        )

        if (missing.length > 0) {
          throw new HttpError(
            400,
            'The selected pupil has no active generation failure to retry.',
          )
        }
      }

      if (failedPupils.size === 0) {
        if (
          requestedPupilIds !== null ||
          batch.status !== 'FAILED' ||
          !batch.fatalError
        ) {
          throw new HttpError(
            400,
            'This request has no generation failures to retry. Correct the records and use Generate Reports to re-evaluate eligibility.',
          )
        }

        // A fatal generation error may occur before any pupil is processed.
        // The batch is marked FAILED, so retry safely falls through to a full
        // rerun of the original pupils instead of remaining stuck.
      } else {
        const classIds = [
          ...new Set(
            activeFailures
              .filter(
                (failure) =>
                  failure.pupilId !== null &&
                  failedPupils.has(failure.pupilId),
              )
              .map((failure) => failure.classId),
          ),
        ]
        const datasets = await this.loadClassDatasets(
          actor,
          batch.academicYearId,
          batch.academicTermId,
          classIds,
        )

        this.assertSchoolIdentityComplete(datasets[0]!.school)

        const targets = datasets
          .flatMap((data) =>
            buildReportSet(data).builds.map((build) => ({ data, build })),
          )
          .filter((item) => failedPupils.has(item.build.pupil.id))

        if (targets.length === 0) {
          throw new HttpError(
            400,
            'The failed pupils are no longer enrolled in this term.',
          )
        }

        await this.repository.deleteFailures(
          actor,
          batchId,
          targets.map((item) => item.build.pupil.id),
        )
        await this.repository.recordBatchEvent(
          actor,
          batchId,
          'REPORT_GENERATION_RETRIED',
          {
            pupilCount: targets.length,
            ...(requestedPupilIds ? { pupilIds: [...requestedPupilIds] } : {}),
          },
        )

        return this.runIntoBatch(actor, batch, targets, audit, {
          allowSkip: false,
          previousGenerated: batch.generatedCount,
          previousSkipped: batch.skippedCount,
          previousFailed: Math.max(0, batch.failedCount - targets.length),
          requestedPupilCount: null,
        })
      }
    }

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

    const datasets = await this.loadTermDatasets(
      actor,
      batch.academicYearId,
      batch.academicTermId,
    )

    this.assertSchoolIdentityComplete(datasets[0]!.school)

    // Preserve the request's original pupil snapshot. Successful versions and
    // failure rows are authoritative; when a run aborted before recording any
    // per-pupil row, the pupils already enrolled when the request was created
    // are the snapshot. A later enrollment is never added to an old request.
    //
    // Every original pupil is processed, including ineligible ones, so a stale
    // eligibility failure is always replaced with the reason from the latest
    // academic and attendance records. Eligible pupils are generated exactly
    // once because pupils with an existing version are excluded.
    const allBuilds = datasets.flatMap((data) =>
      buildReportSet(data).builds.map((build) => ({ data, build })),
    )
    const originalPupilIds = this.requestPupilSnapshot(batch, allBuilds)
    const generatedPupilIds = new Set(
      batch.versions.map((version) => version.pupilId),
    )
    const targets = allBuilds.filter(
      (item) =>
        originalPupilIds.has(item.build.pupil.id) &&
        !generatedPupilIds.has(item.build.pupil.id),
    )

    if (targets.length === 0) {
      throw new HttpError(
        400,
        'There are no pupils remaining to generate reports for in this request. Complete academic review and acceptance first.',
      )
    }

    // Reuse a final report only when it has been released and the live
    // accepted data still produces the identical snapshot. This keeps one
    // consolidated report per pupil per term across historical requests while
    // still allowing a genuinely corrected report to create a new version.
    const reusableVersions = new Map<string, number>()

    for (const item of targets) {
      if (!item.build.snapshot) {
        continue
      }

      const reusable = await this.findReusableFinalReport(
        actor,
        batch.academicTermId,
        item.build.snapshot,
        item.build.pupil.id,
      )

      if (reusable !== null) {
        reusableVersions.set(item.build.pupil.id, reusable)
      }
    }

    if (reusableVersions.size === targets.length) {
      throw new HttpError(
        409,
        'Every pupil in this request already has a released final report for this term. No new report version was generated.',
        {
          code: 'ALREADY_CONSOLIDATED',
          pupilIds: [...reusableVersions.keys()],
        },
      )
    }

    const targetPupilIds = new Set(
      targets.map((item) => item.build.pupil.id),
    )
    const remainingFailedPupils = new Set(
      batch.failures
        .filter((failure) => failure.clearedAt == null)
        .map((failure) => failure.pupilId)
        .filter(
          (pupilId): pupilId is string =>
            Boolean(pupilId) && !targetPupilIds.has(pupilId!),
        ),
    )
    const previousGenerated =
      batch.versions.length > 0 ? batch.generatedCount : 0
    const previousSkipped = batch.versions.length > 0 ? batch.skippedCount : 0
    const previousFailed = remainingFailedPupils.size

    await this.repository.deleteFailures(
      actor,
      batchId,
      [...targetPupilIds],
    )

    return this.runIntoBatch(actor, batch, targets, audit, {
      allowSkip: false,
      reusableVersions,
      previousGenerated,
      previousSkipped,
      previousFailed,
      requestedPupilCount:
        previousGenerated + previousSkipped + previousFailed + targets.length,
    })
  }

  /**
   * Reconstructs the pupils that belonged to a request when it was created.
   *
   * Generated versions and failure rows are the most precise record: they name
   * exactly the pupils the request attempted. When an abort happened before any
   * per-pupil row was written, enrollment timestamps reconstruct the snapshot.
   * The returned set is never widened by a later enrollment.
   */
  private requestPupilSnapshot(
    batch: ReportBatchDetail,
    builds: Array<{
      build: ReportSetBuild
    }>,
    extraPupilIds: Set<string> = new Set(),
  ): Set<string> {
    const snapshot = new Set<string>()

    for (const { build } of builds) {
      const enrolledAt = build.pupil.enrolledAt

      if (
        !enrolledAt ||
        enrolledAt.getTime() <= batch.createdAt.getTime()
      ) {
        snapshot.add(build.pupil.id)
      }
    }

    for (const version of batch.versions) {
      snapshot.add(version.pupilId)
    }

    for (const failure of batch.failures) {
      if (failure.pupilId) {
        snapshot.add(failure.pupilId)
      }
    }

    for (const pupilId of extraPupilIds) {
      snapshot.add(pupilId)
    }

    return snapshot
  }

  private async runIntoBatch(
    actor: ReportActor,
    batch: ReportBatchDetail,
    targets: Array<{ data: ReportGenerationData; build: ReturnType<typeof buildReportSet>['builds'][number] }>,
    audit: ReportAuditContext,
    options: {
      allowSkip: boolean
      /**
       * Released final reports that already match the live data, keyed by
       * pupil. Request generation reuses them instead of creating a duplicate
       * version. Direct generation leaves this unset.
       */
      reusableVersions?: Map<string, number>
      previousGenerated: number
      previousSkipped: number
      previousFailed: number
      /** First-run snapshot size; null on retry so the request is unchanged. */
      requestedPupilCount: number | null
    },
  ): Promise<GenerateReportsResult> {
    await this.repository.markBatchRunning(
      actor,
      batch.id,
      options.requestedPupilCount ?? undefined,
    )
    await this.repository.recordBatchEvent(
      actor,
      batch.id,
      'REPORT_GENERATION_STARTED',
      { pupilCount: targets.length },
    )

    const results: GenerationItemResult[] = []
    let generatedCount = 0
    let skippedCount = 0
    let failedCount = 0

    for (const { data, build } of targets) {
      const pupilName = fullName(build.pupil)

      if (!build.eligible || !build.snapshot) {
        const failure = build.failure ?? {
          code: 'RESULTS_INCOMPLETE',
          message: 'Required accepted results are incomplete.',
        }

        await this.repository.recordFailure(actor, {
          batchId: batch.id,
          academicYearId: batch.academicYearId,
          academicTermId: batch.academicTermId,
          classId: data.class.id,
          pupilId: build.pupil.id,
          pupilName,
          code: failure.code,
          message: failure.message,
          stage: 'VALIDATION',
        })

        failedCount += 1
        results.push({
          pupilId: build.pupil.id,
          pupilName,
          classId: data.class.id,
          status: 'FAILED',
          version: null,
          failureCode: failure.code,
          failureMessage: failure.message,
        })
        continue
      }

      let phase: ReportFailureStage = 'DATA_RETRIEVAL'
      let uploaded = false
      let putAttempted = false
      const versionId = randomUUID()
      const storageKey = `schools/${actor.schoolId}/reports/${batch.academicTermId}/${build.pupil.id}/${versionId}.pdf`

      try {
        phase = 'DATA_RETRIEVAL'
        const reusable = options.reusableVersions?.get(build.pupil.id)
        const skipped =
          reusable !== undefined
            ? reusable
            : options.allowSkip
              ? await this.canSkipGeneration(
                  actor,
                  batch.academicTermId,
                  build.snapshot,
                  build.pupil.id,
                )
              : null

        if (skipped !== null) {
          skippedCount += 1
          results.push({
            pupilId: build.pupil.id,
            pupilName,
            classId: data.class.id,
            status: 'SKIPPED',
            version: skipped,
            failureCode: null,
            failureMessage: null,
          })
          continue
        }

        phase = 'DATA_RETRIEVAL'
        const assets = await this.loadAssets(build.snapshot)
        phase = 'PDF_GENERATION'
        const pdf = await this.render(build.snapshot, assets)
        phase = 'STORAGE'
        putAttempted = true
        await this.storage.putObject(storageKey, pdf.data, 'application/pdf')
        uploaded = true
        await this.verifyStoredPdf(storageKey, pdf)
        phase = 'PERSISTENCE'
        const saved = await this.repository.saveGeneratedReport(
          actor,
          {
            versionId,
            batchId: batch.id,
            academicYearId: batch.academicYearId,
            academicTermId: batch.academicTermId,
            classId: data.class.id,
            pupilId: build.pupil.id,
            snapshot: build.snapshot,
            storageKey,
            checksum: pdf.checksum,
            byteSize: pdf.byteSize,
            pageCount: pdf.pageCount,
          },
          audit,
        )

        if (saved.id !== versionId) {
          await this.storage.deleteObject(storageKey).catch(() => undefined)
          uploaded = false
        }

        generatedCount += 1
        results.push({
          pupilId: build.pupil.id,
          pupilName,
          classId: data.class.id,
          status: 'GENERATED',
          version: saved.version,
          failureCode: null,
          failureMessage: null,
        })
      } catch (error) {
        if (uploaded || putAttempted) {
          await this.storage.deleteObject(storageKey).catch(() => undefined)
        }

        const message = safeFailureMessage(error)

        await this.repository
          .recordFailure(actor, {
            batchId: batch.id,
            academicYearId: batch.academicYearId,
            academicTermId: batch.academicTermId,
            classId: data.class.id,
            pupilId: build.pupil.id,
            pupilName,
            code: 'GENERATION_FAILED',
            message,
            stage: phase,
          })
          .catch(() => undefined)

        failedCount += 1
        results.push({
          pupilId: build.pupil.id,
          pupilName,
          classId: data.class.id,
          status: 'FAILED',
          version: null,
          failureCode: 'GENERATION_FAILED',
          failureMessage: message,
        })
      }
    }

    const totalGenerated = options.previousGenerated + generatedCount
    const totalSkipped = options.previousSkipped + skippedCount
    const totalFailed = options.previousFailed + failedCount
    const status =
      totalGenerated + totalSkipped === 0 && totalFailed > 0
        ? 'FAILED'
        : totalFailed > 0
          ? 'COMPLETED_WITH_FAILURES'
          : 'COMPLETED'

    const completed = await this.repository.completeBatch(actor, batch.id, {
      status,
      generatedCount: totalGenerated,
      skippedCount: totalSkipped,
      failedCount: totalFailed,
    })

    await this.repository.recordBatchEvent(
      actor,
      batch.id,
      status === 'FAILED'
        ? 'REPORT_GENERATION_FAILED'
        : status === 'COMPLETED_WITH_FAILURES'
          ? 'REPORT_GENERATION_PARTIAL_FAILURE'
          : 'REPORT_GENERATION_COMPLETED',
      {
        generatedCount: totalGenerated,
        failedCount: totalFailed,
        skippedCount: totalSkipped,
      },
    )

    return { batch: completed, results }
  }

  private async loadTermDatasets(
    actor: ReportActor,
    academicYearId: string,
    academicTermId: string,
  ): Promise<ReportGenerationData[]> {
    const classIds = (
      await this.repository.listClassesForTerm(
        actor,
        academicYearId,
        academicTermId,
      )
    ).map((item) => item.id)

    if (classIds.length === 0) {
      throw new HttpError(
        400,
        'No classes with active pupil enrollments were found for this term.',
      )
    }

    return this.loadClassDatasets(
      actor,
      academicYearId,
      academicTermId,
      classIds,
    )
  }

  private async loadClassDatasets(
    actor: ReportActor,
    academicYearId: string,
    academicTermId: string,
    classIds: string[],
  ): Promise<ReportGenerationData[]> {
    const datasets: ReportGenerationData[] = []

    for (const classId of classIds) {
      datasets.push(
        await this.repository.loadGenerationData(actor, {
          academicYearId,
          academicTermId,
          classId,
        }),
      )
    }

    return datasets
  }

  async listCards(
    actor: ReportActor,
    filter: {
      academicTermId: string
      classId?: string
      releasedOnly?: boolean
    },
  ): Promise<ReportCardRecord[]> {
    const accessibleClassIds =
      await this.repository.listAccessibleClassIds(actor)

    return this.repository.listCards(actor, {
      academicTermId: filter.academicTermId,
      classId: filter.classId,
      releasedOnly: filter.releasedOnly,
      accessibleClassIds,
    })
  }

  async getCard(
    actor: ReportActor,
    reportCardId: string,
  ): Promise<{
    card: ReportCardRecord
    versions: ReportVersionSummary[]
    input: ReportInputRecord | null
  }> {
    const detail = await this.repository.getCard(actor, reportCardId)

    if (!detail) {
      throw new HttpError(404, 'Report card not found')
    }

    await this.assertClassReadable(actor, detail.card.classId)

    return {
      card: detail.card,
      versions: detail.versions.map((version) => ({
        id: version.id,
        reportCardId: version.reportCardId,
        batchId: version.batchId,
        releaseStatus: version.releaseStatus,
        version: version.version,
        checksum: version.checksum,
        byteSize: version.byteSize,
        pageCount: version.pageCount,
        generatedAt: version.generatedAt,
        generatedByName: version.generatedByName,
      })),
      input: detail.input,
    }
  }

  async preview(
    actor: ReportActor,
    reportCardId: string,
    version?: number,
    audit?: ReportAuditContext,
    template?: ReportTemplate,
  ): Promise<ReportPreviewResult> {
    const detail = await this.repository.getCard(actor, reportCardId)

    if (!detail) {
      throw new HttpError(404, 'Report card not found')
    }

    await this.assertClassReadable(actor, detail.card.classId)

    const selected =
      version === undefined
        ? (latestReleasedVersion(detail.versions) ??
          [...detail.versions].sort(
            (left, right) => right.version - left.version,
          )[0])
        : detail.versions.find((item) => item.version === version)

    if (!selected) {
      throw new HttpError(404, 'Report version not found')
    }

    if (selected.releaseStatus !== 'RELEASED') {
      throw new HttpError(
        403,
        'This report has not been released by the platform administrator.',
      )
    }

    if (!isSnapshot(selected.snapshot)) {
      throw new HttpError(500, 'The stored report snapshot is invalid')
    }

    const assets = await this.loadAssets(selected.snapshot)
    const pdf = await this.render(selected.snapshot, assets, {
      released: true,
      template,
    })

    if (audit) {
      await this.repository.recordReportAccess(
        actor,
        detail.card.id,
        'REPORT_ACCESSED',
        audit,
      )
    }

    return {
      data: pdf.data,
      pageCount: pdf.pageCount,
      fileName: reportFileName(
        selected.snapshot.pupil.admissionNumber,
        selected.version,
      ),
      checksum: pdf.checksum,
    }
  }

  /**
   * Resolves the requested immutable version and enforces the same release and
   * class-access rules as the PDF preview. Every preview route shares this so a
   * new representation can never bypass the release gate.
   */
  private async selectReleasedVersion(
    actor: ReportActor,
    reportCardId: string,
    version?: number,
  ): Promise<{
    snapshot: ReportSnapshot
    version: number
    cardId: string
  }> {
    const detail = await this.repository.getCard(actor, reportCardId)

    if (!detail) {
      throw new HttpError(404, 'Report card not found')
    }

    await this.assertClassReadable(actor, detail.card.classId)

    const selected =
      version === undefined
        ? (latestReleasedVersion(detail.versions) ??
          [...detail.versions].sort(
            (left, right) => right.version - left.version,
          )[0])
        : detail.versions.find((item) => item.version === version)

    if (!selected) {
      throw new HttpError(404, 'Report version not found')
    }

    if (selected.releaseStatus !== 'RELEASED') {
      throw new HttpError(
        403,
        'This report has not been released by the platform administrator.',
      )
    }

    if (!isSnapshot(selected.snapshot)) {
      throw new HttpError(500, 'The stored report snapshot is invalid')
    }

    return {
      snapshot: selected.snapshot,
      version: selected.version,
      cardId: detail.card.id,
    }
  }

  /**
   * Builds the semantic data model for the live browser preview. The model is
   * derived from the same immutable snapshot and the same layout planner as the
   * PDF, so the on-screen card and the printed card always agree.
   */
  async getCardPreviewData(
    actor: ReportActor,
    reportCardId: string,
    version: number | undefined,
    template: ReportTemplate,
    audit?: ReportAuditContext,
  ): Promise<ReportPreviewDataResult> {
    const selected = await this.selectReleasedVersion(
      actor,
      reportCardId,
      version,
    )
    const assets = await this.loadAssets(selected.snapshot)

    let figureAvailability:
      | Partial<Record<ChristmasFigureKey, boolean>>
      | undefined

    if (template === 'christmas') {
      const figures = await loadChristmasFigures()
      figureAvailability = {}

      for (const key of CHRISTMAS_FIGURE_KEYS) {
        figureAvailability[key] = Boolean(figures[key]?.length)
      }
    }

    const preview = buildReportPreview({
      snapshot: selected.snapshot,
      template,
      figureAvailability,
      assetAvailability: {
        schoolLogo: Boolean(
          assets.schoolLogo ?? assets.emblem ?? assets.crest,
        ),
        pupilPhoto: Boolean(assets.pupilPhoto),
        signature: Boolean(assets.signature),
      },
      fileNameHint: reportFileName(
        selected.snapshot.pupil.admissionNumber,
        selected.version,
      ).replace(/\.pdf$/, ''),
    })

    if (audit) {
      await this.repository.recordReportAccess(
        actor,
        selected.cardId,
        'REPORT_ACCESSED',
        audit,
      )
    }

    return { preview, selectedVersion: selected.version }
  }

  /**
   * Serves one private image used by the browser preview. The bytes come from
   * the snapshot's storage keys, never from a client-supplied path, so a caller
   * cannot read another school's object or probe the storage layout.
   */
  async getCardPreviewAsset(
    actor: ReportActor,
    reportCardId: string,
    version: number | undefined,
    kind: ReportPreviewAssetKind,
  ): Promise<ReportPreviewAsset> {
    const selected = await this.selectReleasedVersion(
      actor,
      reportCardId,
      version,
    )
    const snapshot = selected.snapshot

    const key =
      kind === 'logo'
        ? (snapshot.school.logoObjectKey ??
          snapshot.school.emblemObjectKey ??
          snapshot.school.crestObjectKey)
        : kind === 'photo'
          ? snapshot.pupil.photoObjectKey
          : snapshot.document.signatureObjectKey

    const data = await this.readOptional(key ?? null)

    if (!data || data.length === 0) {
      throw new HttpError(404, 'Preview asset not available')
    }

    return {
      data,
      contentType: imageContentType(data),
      etag: sha256(data),
    }
  }

  /** Serves one prepared Christmas decoration figure to an authorized admin. */
  async getChristmasTemplateAsset(name: string): Promise<ReportPreviewAsset> {
    if (!CHRISTMAS_FIGURE_KEYS.includes(name as ChristmasFigureKey)) {
      throw new HttpError(404, 'Template asset not found')
    }

    const figures = await loadChristmasFigures()
    const data = figures[name as ChristmasFigureKey]

    if (!data || data.length === 0) {
      throw new HttpError(404, 'Template asset not found')
    }

    return {
      data,
      contentType: 'image/png',
      etag: sha256(data),
    }
  }

  async getStoredPdf(
    actor: ReportActor,
    reportCardId: string,
    version: number,
    audit?: ReportAuditContext,
    template?: ReportTemplate,
  ): Promise<ReportPreviewResult> {
    const found = await withTiming('db.get_version', () =>
      this.repository.getVersion(actor, reportCardId, version),
    )

    if (!found) {
      throw new HttpError(404, 'Report version not found')
    }

    await this.assertClassReadable(actor, found.card.classId)

    if (found.version.releaseStatus !== 'RELEASED') {
      throw new HttpError(
        403,
        'This report has not been released by the platform administrator.',
      )
    }

    // The stored artifact is the immutable generation-time PDF and therefore
    // carries the INTERNAL DRAFT band. A released download must never serve
    // that label. Verify the stored generation artifact still exists and
    // matches its checksum without downloading it when storage exposes
    // metadata, then reuse a verified cached released copy when available.
    await withTiming('report.verify_source', () =>
      this.verifyExistingPdfObject(
        found.storageKey,
        {
          checksum: found.version.checksum,
          byteSize: found.version.byteSize,
        },
        {
          missing: 'Stored report PDF is missing from private storage',
          integrity: 'Stored report PDF failed integrity verification',
        },
      ),
    )

    const effectiveTemplate = template ?? this.deploymentTemplate
    const fileName = reportFileName(found.card.admissionNumber, version)
    let result: ReportPreviewResult | null = null

    if (effectiveTemplate === this.deploymentTemplate) {
      const cached = await this.loadVerifiedReleasedArtifact(
        actor,
        found.card.id,
        found.version,
      )

      if (cached) {
        result = {
          data: cached.data,
          pageCount: found.version.pageCount,
          fileName,
          checksum: cached.checksum,
        }
      }
    }

    if (!result) {
      if (!isSnapshot(found.version.snapshot)) {
        throw new HttpError(500, 'The stored report snapshot is invalid')
      }

      const assets = await withTiming('report.load_assets', () =>
        this.loadAssets(found.version.snapshot as ReportSnapshot),
      )
      const pdf = await withTiming('report.render_released', () =>
        this.render(found.version.snapshot as ReportSnapshot, assets, {
          released: true,
          template: effectiveTemplate,
        }),
      )

      if (effectiveTemplate === this.deploymentTemplate) {
        await this.cacheReleasedArtifact(
          actor,
          found.card.id,
          found.version,
          pdf,
        )
      }

      result = {
        data: pdf.data,
        pageCount: pdf.pageCount,
        fileName,
        checksum: pdf.checksum,
      }
    }

    if (audit) {
      await withTiming('report.record_download_audit', () =>
        this.repository.recordReportAccess(
          actor,
          found.card.id,
          'REPORT_DOWNLOADED',
          audit,
        ),
      )
    }

    return result
  }

  /**
   * Merges every released pupil report for one class into a single printable
   * PDF. Individual PDFs are re-rendered from their immutable snapshots; no
   * generation-time draft artifact is ever served.
   */
  async getClassCollection(
    actor: ReportActor,
    filter: { academicTermId: string; classId: string },
    audit?: ReportAuditContext,
  ): Promise<ReportPreviewResult> {
    const cards = await this.repository.listCards(actor, {
      academicTermId: filter.academicTermId,
      classId: filter.classId,
      releasedOnly: true,
      accessibleClassIds: null,
    })

    if (cards.length === 0) {
      throw new HttpError(
        404,
        'No released reports are available for this class.',
      )
    }

    const merged = await PDFDocument.create()
    let included = 0

    for (const card of cards) {
      const detail = await this.repository.getCard(actor, card.id)
      const selected = detail
        ? latestReleasedVersion(detail.versions)
        : undefined

      if (!selected || !isSnapshot(selected.snapshot)) {
        continue
      }

      const assets = await this.loadAssets(selected.snapshot)
      const rendered = await this.render(selected.snapshot, assets, {
        released: true,
      })
      const source = await PDFDocument.load(rendered.data)
      const pages = await merged.copyPages(source, source.getPageIndices())

      for (const page of pages) {
        merged.addPage(page)
      }

      included += 1

      if (audit) {
        await this.repository.recordReportAccess(
          actor,
          card.id,
          'REPORT_COLLECTION_DOWNLOADED',
          audit,
        )
      }
    }

    if (included === 0) {
      throw new HttpError(
        404,
        'No released reports are available for this class.',
      )
    }

    const data = Buffer.from(await merged.save())
    const safeClass = cards[0]!.className.replace(/[^A-Za-z0-9_-]+/g, '-')

    return {
      data,
      pageCount: merged.getPageCount(),
      fileName: `class-reports-${safeClass}.pdf`,
      checksum: sha256(data),
    }
  }

  /**
   * Resolves the released report versions for a term-wide or class-scoped
   * collection. Cards without a released version are returned as explicit
   * exclusions so the UI can explain why a pupil is absent from a bulk action.
   */
  private async collectReleasedCards(
    actor: ReportActor,
    filter: { academicTermId: string; classId?: string },
  ): Promise<{
    items: Array<{ card: ReportCardRecord; version: ReportVersionRecord }>
    excluded: ReportCollectionExclusion[]
  }> {
    const [allCards, releasedCards] = await withTiming('db.list_cards', () =>
      Promise.all([
        this.repository.listCards(actor, {
          academicTermId: filter.academicTermId,
          classId: filter.classId,
          releasedOnly: false,
          accessibleClassIds: null,
        }),
        this.repository.listCards(actor, {
          academicTermId: filter.academicTermId,
          classId: filter.classId,
          releasedOnly: true,
          accessibleClassIds: null,
        }),
      ]),
    )

    const releasedIds = new Set(releasedCards.map((card) => card.id))
    const items: Array<{
      card: ReportCardRecord
      version: ReportVersionRecord
    }> = []
    const excluded: ReportCollectionExclusion[] = []

    for (const card of allCards) {
      if (!releasedIds.has(card.id)) {
        excluded.push({
          reportCardId: card.id,
          pupilName: card.pupilName,
          admissionNumber: card.admissionNumber,
          className: card.className,
          currentVersion: card.currentVersion,
          reason: 'No released report version is available for this pupil.',
        })
        continue
      }

      const detail = await withTiming('db.get_card', () =>
        this.repository.getCard(actor, card.id),
      )
      const selected = detail
        ? latestReleasedVersion(detail.versions)
        : undefined

      if (!selected) {
        excluded.push({
          reportCardId: card.id,
          pupilName: card.pupilName,
          admissionNumber: card.admissionNumber,
          className: card.className,
          currentVersion: card.currentVersion,
          reason: 'No released report version is available for this pupil.',
        })
        continue
      }

      items.push({ card, version: selected })
    }

    return { items, excluded }
  }

  /**
   * Metadata-only plan for the prominent Print All / Download All actions. It
   * lets the UI show counts, exclusions and partial-failure context before any
   * bytes are generated.
   */
  async planReportCollection(
    actor: ReportActor,
    filter: { academicTermId: string; classId?: string },
  ): Promise<ReportCollectionPlan> {
    const { items, excluded } = await this.collectReleasedCards(actor, filter)

    return {
      academicTermId: filter.academicTermId,
      classId: filter.classId ?? null,
      totalCards:
        items.length +
        excluded.length,
      included: items.map(({ card, version }) => ({
        reportCardId: card.id,
        pupilName: card.pupilName,
        admissionNumber: card.admissionNumber,
        className: card.className,
        version: version.version,
        pageCount: version.pageCount,
      })),
      excluded,
    }
  }

  private collectionFileName(
    filter: { academicTermId: string; classId?: string },
    kind: 'print' | 'archive',
  ): string {
    const scope = filter.classId
      ? `class-${filter.classId.slice(0, 8)}`
      : 'term'

    return kind === 'print'
      ? `${scope}-reports.pdf`
      : `${scope}-reports.zip`
  }

  /**
   * Merges every released report in scope into one printable PDF so Print All
   * uses a single print dialog with each pupil on new pages. Failures are
   * skipped and reported rather than aborting the whole batch.
   */
  async getReportCollectionPdf(
    actor: ReportActor,
    filter: { academicTermId: string; classId?: string },
    audit?: ReportAuditContext,
  ): Promise<
    ReportPreviewResult & {
      included: number
      excluded: ReportCollectionExclusion[]
    }
  > {
    const { items, excluded } = await withTiming('report.collect_sources', () =>
      this.collectReleasedCards(actor, filter),
    )
    const merged = await PDFDocument.create()
    let included = 0

    for (const { card, version } of items) {
      try {
        if (!isSnapshot(version.snapshot)) {
          excluded.push({
            reportCardId: card.id,
            pupilName: card.pupilName,
            admissionNumber: card.admissionNumber,
            className: card.className,
            currentVersion: card.currentVersion,
            reason: 'The released report snapshot could not be read.',
          })
          continue
        }

        const assets = await withTiming('report.load_assets', () =>
          this.loadAssets(version.snapshot as ReportSnapshot),
        )
        const rendered = await withTiming('report.render_entry', () =>
          this.render(version.snapshot as ReportSnapshot, assets, {
            released: true,
          }),
        )
        await withTiming('report.merge_entry', async () => {
          const source = await PDFDocument.load(rendered.data)
          const pages = await merged.copyPages(
            source,
            source.getPageIndices(),
          )

          for (const page of pages) {
            merged.addPage(page)
          }
        })

        included += 1

        if (audit) {
          await withTiming('report.record_collection_audit', () =>
            this.repository.recordReportAccess(
              actor,
              card.id,
              'REPORT_COLLECTION_DOWNLOADED',
              audit,
            ),
          )
        }
      } catch {
        excluded.push({
          reportCardId: card.id,
          pupilName: card.pupilName,
          admissionNumber: card.admissionNumber,
          className: card.className,
          currentVersion: card.currentVersion,
          reason: 'This report could not be rendered and was excluded.',
        })
      }
    }

    if (included === 0) {
      throw new HttpError(
        404,
        'No released reports are available for the selected scope.',
      )
    }

    const data = Buffer.from(await merged.save())

    return {
      data,
      pageCount: merged.getPageCount(),
      fileName: this.collectionFileName(filter, 'print'),
      checksum: sha256(data),
      included,
      excluded,
    }
  }

  /**
   * Bundles every released report in scope into a ZIP of individual PDFs named
   * after the pupil and admission number. Rendering failures are collected as
   * exclusions so a partial batch is still usable.
   */
  async getReportArchive(
    actor: ReportActor,
    filter: { academicTermId: string; classId?: string },
    audit?: ReportAuditContext,
  ): Promise<ReportArchiveResult> {
    const { items, excluded } = await withTiming('report.collect_sources', () =>
      this.collectReleasedCards(actor, filter),
    )
    const entries: Array<{ name: string; data: Buffer }> = []
    const usedNames = new Set<string>()
    const included: ReportCollectionItem[] = []

    for (const { card, version } of items) {
      try {
        if (!isSnapshot(version.snapshot)) {
          excluded.push({
            reportCardId: card.id,
            pupilName: card.pupilName,
            admissionNumber: card.admissionNumber,
            className: card.className,
            currentVersion: card.currentVersion,
            reason: 'The released report snapshot could not be read.',
          })
          continue
        }

        const assets = await withTiming('report.load_assets', () =>
          this.loadAssets(version.snapshot as ReportSnapshot),
        )
        const rendered = await withTiming('report.render_entry', () =>
          this.render(version.snapshot as ReportSnapshot, assets, {
            released: true,
          }),
        )

        const baseName = safeZipName(
          `${card.pupilName} - ${card.admissionNumber}`,
          `report-${card.id.slice(0, 8)}`,
        )
        let fileName = `${baseName}.pdf`
        let suffix = 2

        while (usedNames.has(fileName)) {
          fileName = `${baseName} (${suffix}).pdf`
          suffix += 1
        }

        usedNames.add(fileName)
        entries.push({ name: fileName, data: rendered.data })
        included.push({
          reportCardId: card.id,
          pupilName: card.pupilName,
          admissionNumber: card.admissionNumber,
          className: card.className,
          version: version.version,
          pageCount: version.pageCount,
        })

        if (audit) {
          await this.repository.recordReportAccess(
            actor,
            card.id,
            'REPORT_COLLECTION_DOWNLOADED',
            audit,
          )
        }
      } catch {
        excluded.push({
          reportCardId: card.id,
          pupilName: card.pupilName,
          admissionNumber: card.admissionNumber,
          className: card.className,
          currentVersion: card.currentVersion,
          reason: 'This report could not be rendered and was excluded.',
        })
      }
    }

    if (entries.length === 0) {
      throw new HttpError(
        404,
        'No released reports are available for the selected scope.',
      )
    }

    const data = buildZipArchive(entries)

    return {
      data,
      fileName: this.collectionFileName(filter, 'archive'),
      checksum: sha256(data),
      included,
      excluded,
    }
  }

  /**
   * Resolves the exact released report version set for durable packaging.
   *
   * This is a read-only, metadata-only pass: it verifies the latest released
   * version for every included card and returns snapshots so a background
   * worker can later package them without recomputing report data or creating
   * new report versions.
   */
  async resolveArchiveSources(
    actor: ReportActor,
    filter: { academicTermId: string; classId?: string },
  ): Promise<{
    items: ReportArchiveSource[]
    excluded: ReportCollectionExclusion[]
  }> {
    const { items, excluded } = await withTiming('report.collect_sources', () =>
      this.collectReleasedCards(actor, filter),
    )
    const sources: ReportArchiveSource[] = []
    const finalExcluded = [...excluded]

    for (const { card, version } of items) {
      let sourceCard = card
      let sourceVersion = version
      let storageKey = version.storageKey ?? null

      // The card detail already carries the immutable snapshot and private
      // object key, so no per-card version lookup is needed on the normal
      // path. Fall back only when a repository omitted either field.
      if (!isSnapshot(sourceVersion.snapshot) || !storageKey) {
        const found = await withTiming('db.get_version', () =>
          this.repository.getVersion(actor, card.id, version.version),
        )

        if (!found || !isSnapshot(found.version.snapshot)) {
          finalExcluded.push({
            reportCardId: card.id,
            pupilName: card.pupilName,
            admissionNumber: card.admissionNumber,
            className: card.className,
            currentVersion: card.currentVersion,
            reason: 'The released report snapshot could not be read.',
          })
          continue
        }

        sourceCard = found.card
        sourceVersion = found.version
        storageKey = found.storageKey
      }

      sources.push({
        card: sourceCard,
        version: sourceVersion,
        storageKey,
      })
    }

    return { items: sources, excluded: finalExcluded }
  }

  /**
   * Returns the released rendering of one exact version as bytes suitable for
   * ZIP packaging. A previously cached released copy is integrity-checked
   * first; otherwise the PDF is rendered from the immutable snapshot and the
   * cached copy is recorded without changing the historical version.
   */
  async renderArchiveEntry(
    actor: ReportActor,
    source: ReportArchiveSource,
    template?: ReportTemplate,
  ): Promise<{ data: Buffer; pageCount: number; checksum: string }> {
    const effectiveTemplate = template ?? this.deploymentTemplate

    // The pinned source version's stored PDF must still exist and match the
    // checksum captured in the manifest. A missing/corrupt source is an
    // explicit failure, never an opportunity to silently regenerate history.
    await withTiming('report.verify_source', () =>
      this.verifyExistingPdfObject(
        source.storageKey,
        {
          checksum: source.version.checksum,
          byteSize: source.version.byteSize,
        },
        {
          missing: `Stored report PDF for ${source.card.pupilName} is missing from private storage.`,
          integrity: `Stored report PDF for ${source.card.pupilName} failed integrity verification.`,
        },
      ),
    )

    if (effectiveTemplate === this.deploymentTemplate) {
      const cached = await this.loadVerifiedReleasedArtifact(
        actor,
        source.card.id,
        source.version,
      )

      if (cached) {
        return {
          data: cached.data,
          pageCount: source.version.pageCount,
          checksum: cached.checksum,
        }
      }
    }

    if (!isSnapshot(source.version.snapshot)) {
      throw new HttpError(500, 'The stored report snapshot is invalid')
    }

    const assets = await withTiming('report.load_assets', () =>
      this.loadAssets(source.version.snapshot as ReportSnapshot),
    )
    const rendered = await withTiming('report.render_entry', () =>
      this.render(source.version.snapshot as ReportSnapshot, assets, {
        released: true,
        template: effectiveTemplate,
      }),
    )

    if (effectiveTemplate === this.deploymentTemplate) {
      await this.cacheReleasedArtifact(
        actor,
        source.card.id,
        source.version,
        rendered,
      )
    }

    return {
      data: rendered.data,
      pageCount: rendered.pageCount,
      checksum: rendered.checksum,
    }
  }

  /**
   * Lists released report cards for central stale detection. Passing no term
   * scans every released card in the school so school-wide identity, signature
   * and session-date changes reach all affected terms.
   */
  async releasedCardsForRefresh(
    schoolId: string,
    filter: {
      academicYearId?: string
      academicTermId?: string
      classId?: string
      pupilId?: string
    },
  ): Promise<ReportCardRecord[]> {
    const actor = systemActor(schoolId)
    const cards = await this.repository.listCards(actor, {
      academicTermId: filter.academicTermId,
      classId: filter.classId,
      releasedOnly: true,
      accessibleClassIds: null,
    })

    return cards.filter(
      (card) =>
        (!filter.academicYearId ||
          card.academicYearId === filter.academicYearId) &&
        (!filter.classId || card.classId === filter.classId) &&
        (!filter.pupilId || card.pupilId === filter.pupilId),
    )
  }

  /**
   * Builds live snapshots for one class/term for stale comparison. Uses the
   * exact same buildReportSet rules as report generation; never invents
   * marks or bypasses accepted-result requirements.
   */
  async liveSnapshotsForRefresh(
    schoolId: string,
    input: {
      academicYearId: string
      academicTermId: string
      classId: string
    },
  ): Promise<
    Map<
      string,
      {
        snapshot: ReportSnapshot | null
        failure: EligibilityFailure | null
        fingerprint: string
      }
    >
  > {
    const actor = systemActor(schoolId)
    const data = await this.repository.loadGenerationData(actor, {
      academicYearId: input.academicYearId,
      academicTermId: input.academicTermId,
      classId: input.classId,
    })
    const built = buildReportSet(data)
    const result = new Map<
      string,
      {
        snapshot: ReportSnapshot | null
        failure: EligibilityFailure | null
        fingerprint: string
      }
    >()

    for (const item of built.builds) {
      result.set(item.pupil.id, {
        snapshot: item.snapshot,
        failure: item.failure,
        fingerprint: item.snapshot?.fingerprint ?? '',
      })
    }

    return result
  }

  async latestReleasedForRefresh(
    schoolId: string,
    reportCardId: string,
  ): Promise<{
    card: ReportCardRecord
    version: ReportVersionRecord
    snapshot: ReportSnapshot
    storageKey: string
  } | null> {
    const actor = systemActor(schoolId)
    const detail = await this.repository.getCard(actor, reportCardId)

    if (!detail) {
      return null
    }

    const selected = latestReleasedVersion(detail.versions)

    if (!selected || !isSnapshot(selected.snapshot)) {
      return null
    }

    return {
      card: detail.card,
      version: selected,
      snapshot: selected.snapshot,
      storageKey: `schools/${schoolId}/reports/${detail.card.academicTermId}/${detail.card.pupilId}/${selected.id}.pdf`,
    }
  }

  /**
   * Browser-independent stale refresh: renders and stores a new RELEASED
   * version inside the existing released batch only after storage verification.
   * Historical versions remain untouched and the previous successful PDF stays
   * latest if anything fails before persistence.
   */
  async regenerateReleasedVersion(
    schoolId: string,
    input: {
      academicYearId: string
      academicTermId: string
      classId: string
      pupilId: string
      batchId: string
      snapshot: ReportSnapshot
      storageKeyPrefix?: string
    },
  ): Promise<ReportVersionRecord> {
    const actor = systemActor(schoolId)
    const audit: ReportAuditContext = {
      actorUserId: null,
      actorMembershipId: null,
      ipAddress: null,
      userAgent: null,
    }
    const versionId = randomUUID()
    const storageKey =
      input.storageKeyPrefix ??
      `schools/${schoolId}/reports/${input.academicTermId}/${input.pupilId}/${versionId}.pdf`
    const assets = await this.loadAssets(input.snapshot)
    const pdf = await this.render(input.snapshot, assets, { released: true })

    try {
      await this.storage.putObject(storageKey, pdf.data, 'application/pdf')
      await this.verifyStoredPdf(storageKey, pdf)
      return await this.repository.saveGeneratedReport(
        actor,
        {
          versionId,
          batchId: input.batchId,
          academicYearId: input.academicYearId,
          academicTermId: input.academicTermId,
          classId: input.classId,
          pupilId: input.pupilId,
          snapshot: input.snapshot,
          storageKey,
          checksum: pdf.checksum,
          byteSize: pdf.byteSize,
          pageCount: pdf.pageCount,
          allowNewVersion: true,
          releasedArtifact: {
            storageKey,
            checksum: pdf.checksum,
            byteSize: pdf.byteSize,
          },
        },
        audit,
      )
    } catch (error) {
      await this.storage.deleteObject(storageKey).catch(() => undefined)
      throw error
    }
  }

  async listBatches(
    actor: ReportActor,
    filter: { academicTermId?: string },
  ): Promise<ReportBatchRecord[]> {
    const classIds = await this.repository.listAccessibleClassIds(actor)
    return this.repository.listBatches(actor, {
      academicTermId: filter.academicTermId,
      classIds,
    })
  }

  async getBatch(
    actor: ReportActor,
    batchId: string,
  ): Promise<ReportBatchDetail> {
    const batch = await this.repository.getBatch(actor, batchId)

    if (!batch) {
      throw new HttpError(404, 'Report generation batch not found')
    }

    return batch
  }

  async retryBatch(
    actor: ReportActor,
    batchId: string,
    audit: ReportAuditContext,
  ): Promise<GenerateReportsResult[]> {
    const batch = await this.getBatch(actor, batchId)

    const retryable = batch.failures.filter(
      (failure) => failure.clearedAt == null && failure.pupilId !== null,
    )

    if (retryable.length === 0) {
      throw new HttpError(
        400,
        'This batch has no generation failures to retry. Use Generate Reports to re-evaluate eligibility after correcting records.',
      )
    }

    return [await this.generateIntoBatch(actor, batchId, audit, { retry: true })]
  }

  /**
   * Retries a single failed pupil inside the existing batch. Successful
   * versions, other pupils' failure rows and the batch id are preserved.
   */
  async retryFailedPupil(
    actor: ReportActor,
    batchId: string,
    pupilId: string,
    audit: ReportAuditContext,
  ): Promise<GenerateReportsResult> {
    const batch = await this.getBatch(actor, batchId)
    const active = batch.failures.some(
      (failure) =>
        failure.clearedAt == null && failure.pupilId === pupilId,
    )

    if (!active) {
      throw new HttpError(
        404,
        'The selected pupil has no active generation failure to retry.',
      )
    }

    if (batch.status === 'RUNNING') {
      throw new HttpError(
        409,
        'Report generation is already running for this request.',
      )
    }

    return this.generateIntoBatch(actor, batchId, audit, {
      retry: true,
      pupilIds: [pupilId],
    })
  }

  /**
   * Marks a request FAILED after a fatal generation error. Without this, the
   * batch would stay RUNNING forever and no retry could ever be accepted.
   */
  async failBatch(
    actor: ReportActor,
    batchId: string,
    message: string,
  ): Promise<void> {
    const batch = await this.getBatch(actor, batchId)
    // Everything that was requested but neither generated nor skipped is a
    // failure, including pupils the abort prevented from being attempted.
    const failedCount = Math.max(
      batch.failedCount,
      batch.requestedPupilCount - batch.generatedCount - batch.skippedCount,
    )

    await this.repository.completeBatch(actor, batchId, {
      status: 'FAILED',
      generatedCount: batch.generatedCount,
      skippedCount: batch.skippedCount,
      failedCount,
      fatalError: message,
    })

    await this.repository.recordBatchEvent(
      actor,
      batchId,
      'REPORT_GENERATION_ABORTED',
      { message },
    )
  }

  private assertRecordsReader(actor: ReportActor): void {
    // School administrators retain read access for review, and the assigned
    // class teacher owns the records. The platform reviewer also needs read
    // access because approving a term request re-runs the live eligibility
    // preflight through `buildClassSummaries`. Subject teachers are denied.
    if (
      actor.role !== 'SCHOOL_ADMIN' &&
      actor.role !== 'CLASS_TEACHER' &&
      actor.role !== 'PLATFORM_SUPER_ADMIN'
    ) {
      throw new HttpError(
        403,
        'Attendance, teacher remarks and attitude records are limited to school administrators and class teachers',
      )
    }
  }

  /**
   * Term records are stricter than general report reads: a class teacher may
   * only reach the class they are actually assigned to, and a subject-teacher
   * assignment in another class never widens that access. Administrators keep
   * their existing school-wide read access, and the platform reviewer needs the
   * same read path during approval preflight.
   */
  private async assertRecordsClassReadable(
    actor: ReportActor,
    classId: string,
  ): Promise<void> {
    if (
      actor.role === 'SCHOOL_ADMIN' ||
      actor.role === 'PLATFORM_SUPER_ADMIN'
    ) {
      return
    }

    const assigned = await this.repository.hasClassTeacherAssignment(
      actor,
      classId,
    )

    if (!assigned) {
      throw new HttpError(
        403,
        'You do not have access to attendance, teacher remarks or attitude records for this class',
      )
    }
  }

  private async assertClassReadable(
    actor: ReportActor,
    classId: string,
  ): Promise<void> {
    if (
      actor.role === 'SCHOOL_ADMIN' ||
      actor.role === 'PLATFORM_SUPER_ADMIN'
    ) {
      return
    }

    const [classTeacher, subjectTeacher] = await Promise.all([
      this.repository.hasClassTeacherAssignment(actor, classId),
      this.repository.hasSubjectTeacherAssignment(actor, classId),
    ])

    if (!classTeacher && !subjectTeacher) {
      throw new HttpError(
        403,
        'You do not have access to reports for this class',
      )
    }
  }

  private async canSkipGeneration(
    actor: ReportActor,
    academicTermId: string,
    snapshot: ReportSnapshot,
    pupilId: string,
  ): Promise<number | null> {
    const latest = await this.repository.getLatestVersionForPupil(actor, {
      academicTermId,
      pupilId,
    })

    if (!latest || !isRecord(latest.snapshot)) {
      return null
    }

    if (latest.snapshot.fingerprint !== snapshot.fingerprint) {
      return null
    }

    try {
      const existing = await this.storage.getObject(latest.storageKey)

      if (!existing || sha256(existing) !== latest.checksum) {
        return null
      }
    } catch {
      return null
    }

    return latest.version
  }

  /**
   * Returns the existing version number when the pupil's latest final report
   * is already released and still matches the live accepted data.
   *
   * This is the consolidation rule: one pupil receives one final report per
   * term, and later requests reuse it rather than appending duplicate versions.
   * A changed score, remark or attendance figure produces a different
   * fingerprint, so a genuine correction still creates a new version.
   */
  private async findReusableFinalReport(
    actor: ReportActor,
    academicTermId: string,
    snapshot: ReportSnapshot,
    pupilId: string,
    signal?: AbortSignal,
  ): Promise<number | null> {
    throwIfAborted(signal)
    const latest = await this.repository.getLatestVersionForPupil(actor, {
      academicTermId,
      pupilId,
    })

    if (
      !latest ||
      latest.releaseStatus !== 'RELEASED' ||
      !isRecord(latest.snapshot)
    ) {
      return null
    }

    if (latest.snapshot.fingerprint !== snapshot.fingerprint) {
      return null
    }

    try {
      // New objects carry a SHA-256 metadata header, so a HEAD probe is enough
      // to prove integrity without downloading the whole PDF. Legacy objects
      // without metadata fall back to the original full verification.
      const metadata = await this.storage.statObject(latest.storageKey, {
        signal,
      })

      if (!metadata) {
        return null
      }

      if (metadata.checksum !== null) {
        return metadata.checksum === latest.checksum ? latest.version : null
      }

      const existing = await this.storage.getObject(latest.storageKey, {
        signal,
      })

      if (!existing || sha256(existing) !== latest.checksum) {
        return null
      }
    } catch (error) {
      if (signal?.aborted || isWorkerInterruption(error)) {
        throw new ReportWorkerDeferredError()
      }

      return null
    }

    return latest.version
  }

  private async loadAssets(
    snapshot: ReportSnapshot,
    cacheStatic = false,
    signal?: AbortSignal,
  ): Promise<ReportPdfAssets> {
    throwIfAborted(signal)
    const readStatic = (key: string | null) =>
      cacheStatic
        ? this.readCachedOptional(key, signal)
        : this.readOptional(key, signal)
    const [schoolLogo, emblem, crest, pupilPhoto, signature] =
      await Promise.all([
        readStatic(snapshot.school.logoObjectKey ?? null),
        readStatic(snapshot.school.emblemObjectKey ?? null),
        readStatic(snapshot.school.crestObjectKey ?? null),
        this.readOptional(snapshot.pupil.photoObjectKey, signal),
        readStatic(snapshot.document.signatureObjectKey),
      ])

    throwIfAborted(signal)
    return { schoolLogo, emblem, crest, pupilPhoto, signature }
  }

  private async readCachedOptional(
    key: string | null,
    signal?: AbortSignal,
  ): Promise<Buffer | null> {
    if (!key) {
      return null
    }

    if (this.workerStaticAssetCache.has(key)) {
      return this.workerStaticAssetCache.get(key) ?? null
    }

    const value = await this.readOptional(key, signal)

    if (!signal?.aborted) {
      this.workerStaticAssetCache.set(key, value)
    }

    return value
  }

  private assertSchoolIdentityComplete(school: {
    logoObjectKey: string | null
    landmark: string | null
    address: string | null
    phone: string | null
  }): void {
    const missing = missingSchoolIdentityFields(school)

    if (missing.length > 0) {
      throw new HttpError(
        400,
        `Complete the school profile before generating reports. Missing: ${missing.join(', ')}.`,
      )
    }
  }

  private async readOptional(
    key: string | null,
    signal?: AbortSignal,
  ): Promise<Buffer | null> {
    if (!key) {
      return null
    }

    throwIfAborted(signal)

    try {
      return await this.storage.getObject(key, { signal })
    } catch (error) {
      if (signal?.aborted || isWorkerInterruption(error)) {
        throw new ReportWorkerDeferredError()
      }

      // A missing or unreadable optional image must never block a report.
      return null
    }
  }
}

function reportFileName(admissionNumber: string, version: number): string {
  const safeAdmission = admissionNumber.replace(/[^A-Za-z0-9_-]+/g, '-')
  return `report-${safeAdmission}-v${version}.pdf`
}

function imageContentType(data: Buffer): string {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xd8) {
    return 'image/jpeg'
  }

  return 'image/png'
}
