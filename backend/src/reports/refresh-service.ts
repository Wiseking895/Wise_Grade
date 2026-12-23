import { randomUUID } from 'node:crypto'
import { HttpError } from '../errors/http-error.js'
import { sha256 } from '../storage/storage.js'
import type {
  ReportRefreshState,
  ReportRefreshStatus,
  ReportRefreshTaskRecord,
  ReportRefreshTaskRepository,
} from './refresh-repository.js'
import type { ReportCardRecord, ReportVersionRecord } from './repository.js'
import type { ReportService } from './service.js'
import { ReportSourceChangedError } from './service.js'
import type { ReportSnapshot } from './snapshot.js'

export interface ReportRefreshTrigger {
  schoolId: string
  academicYearId?: string
  academicTermId?: string
  classId?: string
  pupilId?: string
  reason?: string
}

export interface ReportRefreshDetectionSummary {
  cardsChecked: number
  tasksQueued: number
  tasksAwaitingAcceptance: number
  tasksAlreadyCurrent: number
  tasksSuperseded: number
}

export interface ReportRefreshRunSummary {
  tasksChecked: number
  tasksCompleted: number
  tasksSuperseded: number
  tasksFailed: number
  tasksAwaitingAcceptance: number
  tasksRecovered: number
  tasksRetryScheduled: number
}

export interface ReportRefreshServiceOptions {
  reports: ReportService
  tasks: ReportRefreshTaskRepository
  clock?: () => Date
  maxTasksPerRun?: number
  maxAttempts?: number
  /** Lease duration for one claimed refresh task. */
  leaseTtlMs?: number
  /** First retry delay; doubles per failed attempt up to maxRetryDelayMs. */
  retryBaseDelayMs?: number
  maxRetryDelayMs?: number
  /** Optional stable worker owner prefix (unique suffix per run is added). */
  ownerId?: string
  /** Best-effort kick after queueing so long-running runtimes can start now. */
  onTasksQueued?: () => void
}

function awaitingAcceptance(task: {
  status: string
  lastError: string | null
}): boolean {
  return (
    task.status === 'FAILED' &&
    (task.lastError ?? '').startsWith('AWAITING_ACCEPTANCE')
  )
}

/**
 * Derives the observable task state from persisted status, lease validity,
 * retry schedule and permanent-failure marker. RUNNING only means Processing
 * while a lease is still valid; stale or legacy RUNNING rows are recoverable.
 */
export function deriveReportRefreshState(
  task: Pick<
    ReportRefreshTaskRecord,
    | 'status'
    | 'lastError'
    | 'attempts'
    | 'leaseExpiresAt'
    | 'nextAttemptAt'
    | 'permanentFailure'
  >,
  now: Date,
  maxAttempts = 3,
): ReportRefreshState {
  if (task.status === 'COMPLETED') return 'COMPLETED'
  if (task.status === 'SUPERSEDED') return 'SUPERSEDED'
  if (task.status === 'PENDING' || task.status === 'QUEUED') return 'QUEUED'

  if (task.status === 'RUNNING') {
    return task.leaseExpiresAt &&
      task.leaseExpiresAt.getTime() > now.getTime()
      ? 'PROCESSING'
      : 'RETRY_SCHEDULED'
  }

  if (awaitingAcceptance(task)) return 'AWAITING_ACCEPTANCE'

  if (task.permanentFailure || task.attempts >= maxAttempts) return 'FAILED'

  return 'RETRY_SCHEDULED'
}

function isPermanentRefreshFailure(error: unknown, message: string): boolean {
  if (error instanceof HttpError) {
    return (
      error.statusCode >= 400 &&
      error.statusCode < 500 &&
      error.statusCode !== 408 &&
      error.statusCode !== 429
    )
  }

  return /no longer (exists|available)|not attached to a batch|not actively enrolled|report data could not be built/i.test(
    message,
  )
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function errorMessage(error: unknown): string {
  if (error instanceof HttpError) return error.message.slice(0, 900)
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.slice(0, 900)
  }
  return 'Report refresh failed'
}

/**
 * Classifies exactly which rendered data changed between the stored snapshot
 * and the live snapshot so every persisted marker carries a useful reason.
 */
export function classifyRefreshReasons(
  previous: ReportSnapshot,
  live: ReportSnapshot,
): string[] {
  const reasons: string[] = []
  const prevSchool = record(previous.school) ?? {}
  const liveSchool = record(live.school) ?? {}
  if (
    ['name', 'address', 'landmark', 'phone', 'email', 'timezone', 'logoObjectKey'].some(
      (key) => !same(prevSchool[key], liveSchool[key]),
    )
  ) {
    reasons.push('SCHOOL_IDENTITY_CHANGED')
  }

  const prevDocument = record(previous.document) ?? {}
  const liveDocument = record(live.document) ?? {}
  if (
    ['signatureObjectKey', 'signatureName', 'signatureDesignation'].some(
      (key) => !same(prevDocument[key], liveDocument[key]),
    )
  ) {
    reasons.push('SCHOOL_SIGNATURE_CHANGED')
  }
  if (
    !same(prevDocument.closingDate, liveDocument.closingDate) ||
    !same(prevDocument.reopeningDate, liveDocument.reopeningDate)
  ) {
    reasons.push('SESSION_DATES_CHANGED')
  }
  if (!same(prevDocument.headteacherLabel, liveDocument.headteacherLabel)) {
    reasons.push('REPORT_SETTINGS_CHANGED')
  }
  if (
    !same(prevDocument.numberOnRoll, liveDocument.numberOnRoll) ||
    !same(prevDocument.classPosition, liveDocument.classPosition) ||
    !same(prevDocument.classPositionDisplay, liveDocument.classPositionDisplay)
  ) {
    reasons.push('AGGREGATES_CHANGED')
  }

  if (
    !same(previous.academicYear, live.academicYear) ||
    !same(previous.academicTerm, live.academicTerm)
  ) {
    reasons.push('YEAR_TERM_CHANGED')
  }
  if (!same(previous.class, live.class)) {
    reasons.push('CLASS_CHANGED')
  }
  if (!same(previous.pupil, live.pupil)) {
    reasons.push('PUPIL_DETAILS_CHANGED')
  }
  if (!same(previous.attendance, live.attendance)) {
    reasons.push('ATTENDANCE_CHANGED')
  }
  if (!same(previous.remarks, live.remarks)) {
    reasons.push('REMARKS_CHANGED')
  }
  if (!same(previous.ranking, live.ranking)) {
    reasons.push('RANKING_CHANGED')
  }

  const prevAcademic = record(previous.academic) ?? {}
  const liveAcademic = record(live.academic) ?? {}
  const prevSubjects = Array.isArray(prevAcademic.subjects)
    ? (prevAcademic.subjects as Array<Record<string, unknown>>)
    : []
  const liveSubjects = Array.isArray(liveAcademic.subjects)
    ? (liveAcademic.subjects as Array<Record<string, unknown>>)
    : []
  const scoreFields = [
    'classScore',
    'examScore',
    'totalScore',
    'subjectPosition',
    'grade',
    'remark',
  ]
  const policyFields = [
    'weights',
    'policyId',
    'policyName',
    'policyVersion',
    'calculationMode',
    'policyIsDefault',
  ]
  const subjectMetaFields = ['name', 'code']
  const gradingFields = ['gradingSchemeId', 'gradingSchemeName']

  if (prevSubjects.length !== liveSubjects.length) {
    reasons.push('SUBJECTS_CHANGED')
  } else {
    for (let index = 0; index < prevSubjects.length; index += 1) {
      const prevSubject = prevSubjects[index]!
      const liveSubject = liveSubjects[index]!
      if (
        !same(prevSubject.subjectId, liveSubject.subjectId) ||
        subjectMetaFields.some((key) => !same(prevSubject[key], liveSubject[key]))
      ) {
        reasons.push('SUBJECTS_CHANGED')
      }
      if (scoreFields.some((key) => !same(prevSubject[key], liveSubject[key]))) {
        reasons.push('SUBJECT_RESULTS_CHANGED')
      }
      if (policyFields.some((key) => !same(prevSubject[key], liveSubject[key]))) {
        reasons.push('ASSESSMENT_POLICY_CHANGED')
      }
      if (
        gradingFields.some((key) => !same(prevSubject[key], liveSubject[key]))
      ) {
        reasons.push('GRADING_CHANGED')
      }
    }
  }

  if (!same(prevAcademic.grading, liveAcademic.grading)) {
    reasons.push('GRADING_CHANGED')
  }
  for (const key of ['aggregate', 'average', 'total', 'examTotal']) {
    if (!same(prevAcademic[key], liveAcademic[key])) {
      reasons.push('AGGREGATES_CHANGED')
      break
    }
  }
  if (
    !same(previous.source, live.source) &&
    reasons.length === 0
  ) {
    reasons.push('ACCEPTED_RESULTS_CHANGED')
  }

  return [...new Set(reasons)]
}

/**
 * Central stale-report detection and browser-independent regeneration.
 *
 * Detection compares the immutable snapshot fingerprint of each latest
 * RELEASED version with the live build report set. Only affected report cards
 * are queued. Every refresh creates a new version in the same released batch
 * and never mutates historical versions or accepts unaccepted scores.
 */
export class ReportRefreshService {
  private readonly reports: ReportService
  private readonly tasks: ReportRefreshTaskRepository
  private readonly clock: () => Date
  private readonly maxTasksPerRun: number
  private readonly maxAttempts: number
  private readonly leaseTtlMs: number
  private readonly retryBaseDelayMs: number
  private readonly maxRetryDelayMs: number
  private readonly ownerId: string
  private readonly onTasksQueued?: () => void
  private running = false

  constructor(options: ReportRefreshServiceOptions) {
    this.reports = options.reports
    this.tasks = options.tasks
    this.clock = options.clock ?? (() => new Date())
    this.maxTasksPerRun = Math.max(1, options.maxTasksPerRun ?? 10)
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3)
    this.leaseTtlMs = Math.max(5_000, options.leaseTtlMs ?? 60_000)
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 15_000)
    this.maxRetryDelayMs = Math.max(
      this.retryBaseDelayMs,
      options.maxRetryDelayMs ?? 300_000,
    )
    this.ownerId = options.ownerId ?? 'report-refresh-worker'
    this.onTasksQueued = options.onTasksQueued
  }

  /** Observable state for API/dashboard display using the configured limits. */
  taskState(
    task: ReportRefreshTaskRecord,
    now: Date = this.clock(),
  ): ReportRefreshState {
    return deriveReportRefreshState(task, now, this.maxAttempts)
  }

  private retryDelayMs(attempts: number): number {
    if (this.retryBaseDelayMs === 0) return 0
    const exponent = Math.max(0, attempts - 1)
    return Math.min(
      this.maxRetryDelayMs,
      this.retryBaseDelayMs * 2 ** Math.min(exponent, 10),
    )
  }

  async detectStale(
    trigger: ReportRefreshTrigger,
  ): Promise<ReportRefreshDetectionSummary> {
    const summary: ReportRefreshDetectionSummary = {
      cardsChecked: 0,
      tasksQueued: 0,
      tasksAwaitingAcceptance: 0,
      tasksAlreadyCurrent: 0,
      tasksSuperseded: 0,
    }
    const now = this.clock()

    try {
      const cards = await this.reports.releasedCardsForRefresh(trigger.schoolId, {
        academicYearId: trigger.academicYearId,
        academicTermId: trigger.academicTermId,
        classId: trigger.classId,
        pupilId: trigger.pupilId,
      })
      const groups = new Map<
        string,
        {
          academicYearId: string
          academicTermId: string
          classId: string
          cards: ReportCardRecord[]
        }
      >()

      for (const card of cards) {
        if (
          trigger.academicYearId &&
          card.academicYearId !== trigger.academicYearId
        ) {
          continue
        }
        if (
          trigger.academicTermId &&
          card.academicTermId !== trigger.academicTermId
        ) {
          continue
        }
        if (trigger.classId && card.classId !== trigger.classId) continue
        if (trigger.pupilId && card.pupilId !== trigger.pupilId) continue

        const key = `${card.academicYearId}|${card.academicTermId}|${card.classId}`
        const group = groups.get(key) ?? {
          academicYearId: card.academicYearId,
          academicTermId: card.academicTermId,
          classId: card.classId,
          cards: [],
        }
        group.cards.push(card)
        groups.set(key, group)
      }

      let queuedAny = false

      for (const group of groups.values()) {
        const liveByPupil = await this.reports
          .liveSnapshotsForRefresh(trigger.schoolId, {
            academicYearId: group.academicYearId,
            academicTermId: group.academicTermId,
            classId: group.classId,
          })
          .catch(() => null)

        if (!liveByPupil) continue

        for (const card of group.cards) {
          summary.cardsChecked += 1
          const latest = await this.reports.latestReleasedForRefresh(
            trigger.schoolId,
            card.id,
          )

          if (!latest) continue

          const live = liveByPupil.get(card.pupilId)
          const storedFingerprint = latest.snapshot.fingerprint

          if (!live || !live.snapshot || !live.fingerprint) {
            continue
          }

          if (live.fingerprint === storedFingerprint) {
            summary.tasksAlreadyCurrent += 1
            summary.tasksSuperseded += await this.tasks.supersedeActive({
              reportCardId: card.id,
              now,
            })
            continue
          }

          const dedupeKey = `${card.id}:${latest.version.version}:${sha256(
            Buffer.from(live.fingerprint),
          )}`
          const reasons = classifyRefreshReasons(latest.snapshot, live.snapshot)
          const reason = [
            trigger.reason ?? '',
            ...(reasons.length > 0 ? reasons : ['REPORT_DATA_CHANGED']),
          ]
            .filter(Boolean)
            .join(':')
            .slice(0, 200)
          const storedAccepted =
            latest.snapshot.source?.acceptedSubmissions ?? 0
          const liveAccepted = live.snapshot.source?.acceptedSubmissions ?? 0
          let taskBatchId = latest.version.batchId
          if (
            taskBatchId &&
            typeof this.reports.resolveRefreshBatchId === 'function'
          ) {
            try {
              taskBatchId = await this.reports.resolveRefreshBatchId(
                trigger.schoolId,
                {
                  batchId: taskBatchId,
                  academicYearId: group.academicYearId,
                  academicTermId: group.academicTermId,
                  classId: group.classId,
                  pupilId: card.pupilId,
                },
              )
            } catch {
              // Keep the original batch link if canonical adoption is
              // temporarily unavailable; processing retries resolution.
            }
          }

          if (liveAccepted < storedAccepted) {
            // A newer result is awaiting School Admin acceptance or an
            // accepted result was withdrawn. Never replace the final report
            // with incomplete placeholders; persist the marker instead.
            const awaitingReason = `AWAITING_ACCEPTANCE:${reason}:stored=${storedAccepted},live=${liveAccepted}`.slice(
              0,
              900,
            )
            const { created } = await this.tasks.createOrGet({
              id: randomUUID(),
              schoolId: trigger.schoolId,
              academicYearId: group.academicYearId,
              academicTermId: group.academicTermId,
              classId: group.classId,
              pupilId: card.pupilId,
              reportCardId: card.id,
              batchId: taskBatchId,
              reason: reason.slice(0, 200),
              dedupeKey,
              sourceFingerprint: sha256(Buffer.from(live.fingerprint)),
              previousVersion: latest.version.version,
              status: 'FAILED',
              lastError: awaitingReason,
              now,
            })
            summary.tasksAwaitingAcceptance += 1
            summary.tasksSuperseded += await this.tasks.supersedeActive({
              reportCardId: card.id,
              keepDedupeKey: dedupeKey,
              now,
            })
            void created
            continue
          }

          const { task, created } = await this.tasks.createOrGet({
            id: randomUUID(),
            schoolId: trigger.schoolId,
            academicYearId: group.academicYearId,
            academicTermId: group.academicTermId,
            classId: group.classId,
            pupilId: card.pupilId,
            reportCardId: card.id,
            batchId: taskBatchId,
            reason: reason.slice(0, 200),
            dedupeKey,
            sourceFingerprint: sha256(Buffer.from(live.fingerprint)),
            previousVersion: latest.version.version,
            status: 'PENDING',
            now,
          })

          if (
            !created &&
            task.status === 'FAILED' &&
            !(task.lastError ?? '').startsWith('AWAITING_ACCEPTANCE') &&
            !task.permanentFailure &&
            task.attempts < this.maxAttempts
          ) {
            await this.tasks.update(task.id, {
              status: 'PENDING',
              lastError: null,
              completedAt: null,
              nextAttemptAt: null,
              leaseOwner: null,
              leaseExpiresAt: null,
            })
          }

          if (
            created ||
            task.status === 'FAILED' ||
            task.status === 'SUPERSEDED'
          ) {
            summary.tasksQueued += 1
            queuedAny = true
          }

          summary.tasksSuperseded += await this.tasks.supersedeActive({
            reportCardId: card.id,
            keepDedupeKey: dedupeKey,
            now,
          })
        }
      }

      if (queuedAny) {
        this.onTasksQueued?.()
      }
    } catch {
      // Stale detection is best-effort follow-up and must never break the
      // original authorised source mutation.
    }

    return summary
  }

  async processPending(
    options: { limit?: number; budgetMs?: number } = {},
  ): Promise<ReportRefreshRunSummary> {
    const summary: ReportRefreshRunSummary = {
      tasksChecked: 0,
      tasksCompleted: 0,
      tasksSuperseded: 0,
      tasksFailed: 0,
      tasksAwaitingAcceptance: 0,
      tasksRecovered: 0,
      tasksRetryScheduled: 0,
    }

    if (this.running) {
      return summary
    }

    this.running = true
    const startedAt = Date.now()
    const budgetMs = Math.max(100, options.budgetMs ?? 45_000)
    const limit = Math.max(1, Math.min(options.limit ?? this.maxTasksPerRun, 100))
    const runOwner = `${this.ownerId}:${randomUUID()}`

    try {
      const recovery = await this.tasks.recoverExpiredLeases(
        this.clock(),
        this.maxAttempts,
      )
      summary.tasksRecovered = recovery.recovered
      if (recovery.exhausted > 0) summary.tasksFailed += recovery.exhausted

      const runnable = await this.tasks.listRunnable(
        this.clock(),
        limit,
        this.maxAttempts,
      )

      for (const candidate of runnable) {
        if (Date.now() - startedAt >= budgetMs) break

        const claimed = await this.tasks.claim(candidate.id, {
          now: this.clock(),
          maxAttempts: this.maxAttempts,
          owner: runOwner,
          leaseTtlMs: this.leaseTtlMs,
        })

        if (!claimed) continue
        summary.tasksChecked += 1
        const outcome = await this.processClaimed(claimed)
        summary[outcome] += 1
      }
    } catch {
      // Bounded reconciliation never throws to the scheduler endpoint.
    } finally {
      this.running = false
    }

    return summary
  }

  async handleReconciliation(options: {
    limit?: number
    budgetMs?: number
  } = {}): Promise<ReportRefreshRunSummary> {
    return this.processPending(options)
  }

  async listForScope(filter: {
    schoolId: string
    academicTermId?: string
    reportCardId?: string
    statuses?: ReportRefreshStatus[]
    limit?: number
  }) {
    return this.tasks.list(filter)
  }

  private async processClaimed(
    task: ReportRefreshTaskRecord,
  ): Promise<
    | 'tasksCompleted'
    | 'tasksSuperseded'
    | 'tasksFailed'
    | 'tasksAwaitingAcceptance'
    | 'tasksRetryScheduled'
  > {
    const now = this.clock()
    const leaseOwner = task.leaseOwner ?? undefined
    const clearLease = {
      leaseOwner: null,
      leaseExpiresAt: null,
    } as const

    const finish = async (
      patch: Parameters<ReportRefreshTaskRepository['update']>[1],
    ) => {
      await this.tasks.update(task.id, patch, leaseOwner)
    }

    try {
      const latest = await this.reports.latestReleasedForRefresh(
        task.schoolId,
        task.reportCardId,
      )

      if (!latest) {
        await finish({
          status: 'FAILED',
          permanentFailure: true,
          lastError: 'The released report card or version no longer exists.',
          nextAttemptAt: null,
          completedAt: now,
          ...clearLease,
        })
        return 'tasksFailed'
      }

      // A concurrent or prior run already regenerated this exact live state.
      const latestFingerprintHash = sha256(
        Buffer.from(latest.snapshot.fingerprint),
      )
      if (
        latestFingerprintHash === task.sourceFingerprint &&
        latest.version.version !== (task.previousVersion ?? -1)
      ) {
        await finish({
          status: 'COMPLETED',
          newVersion: latest.version.version,
          lastError: null,
          permanentFailure: false,
          nextAttemptAt: null,
          completedAt: now,
          ...clearLease,
        })
        return 'tasksCompleted'
      }

      const liveByPupil = await this.reports.liveSnapshotsForRefresh(
        task.schoolId,
        {
          academicYearId: latest.card.academicYearId,
          academicTermId: latest.card.academicTermId,
          classId: latest.card.classId,
        },
      )
      const live = liveByPupil.get(task.pupilId)

      if (!live || !live.snapshot) {
        await finish({
          status: 'FAILED',
          permanentFailure: true,
          lastError: `Live report data could not be built: ${
            live?.failure?.message ?? 'Pupil is not actively enrolled.'
          }`.slice(0, 900),
          nextAttemptAt: null,
          completedAt: now,
          ...clearLease,
        })
        return 'tasksFailed'
      }

      if (live.snapshot.fingerprint === latest.snapshot.fingerprint) {
        await finish({
          status: 'SUPERSEDED',
          lastError: 'Live report already matches the latest released version.',
          permanentFailure: false,
          nextAttemptAt: null,
          completedAt: now,
          ...clearLease,
        })
        return 'tasksSuperseded'
      }

      const storedAccepted = latest.snapshot.source?.acceptedSubmissions ?? 0
      const liveAccepted = live.snapshot.source?.acceptedSubmissions ?? 0

      if (liveAccepted < storedAccepted) {
        await finish({
          status: 'FAILED',
          permanentFailure: false,
          nextAttemptAt: null,
          completedAt: null,
          lastError: `AWAITING_ACCEPTANCE:stored=${storedAccepted},live=${liveAccepted}`,
          ...clearLease,
        })
        return 'tasksAwaitingAcceptance'
      }

      // Re-check after building the live snapshot: another worker may have
      // just released a version for the same data. Never create duplicates.
      const refreshedLatest = await this.reports.latestReleasedForRefresh(
        task.schoolId,
        task.reportCardId,
      )

      if (refreshedLatest) {
        if (
          refreshedLatest.snapshot.fingerprint === live.snapshot.fingerprint
        ) {
          await finish({
            status: 'COMPLETED',
            newVersion: refreshedLatest.version.version,
            lastError: null,
            permanentFailure: false,
            nextAttemptAt: null,
            completedAt: this.clock(),
            ...clearLease,
          })
          return 'tasksCompleted'
        }
      }

      let batchId =
        (refreshedLatest ?? latest).version.batchId ?? task.batchId

      if (!batchId) {
        await finish({
          status: 'FAILED',
          permanentFailure: true,
          lastError: 'The released report version is not attached to a batch.',
          nextAttemptAt: null,
          completedAt: now,
          ...clearLease,
        })
        return 'tasksFailed'
      }

      if (typeof this.reports.resolveRefreshBatchId === 'function') {
        batchId = await this.reports.resolveRefreshBatchId(task.schoolId, {
          batchId,
          academicYearId: latest.card.academicYearId,
          academicTermId: latest.card.academicTermId,
          classId: latest.card.classId,
          pupilId: latest.card.pupilId,
        })
      }

      const saved: ReportVersionRecord =
        await this.reports.regenerateReleasedVersion(task.schoolId, {
          academicYearId: latest.card.academicYearId,
          academicTermId: latest.card.academicTermId,
          classId: latest.card.classId,
          pupilId: latest.card.pupilId,
          batchId,
          snapshot: live.snapshot,
        })

      await finish({
        status: 'COMPLETED',
        batchId,
        newVersion: saved.version,
        lastError: null,
        permanentFailure: false,
        nextAttemptAt: null,
        completedAt: this.clock(),
        ...clearLease,
      })
      return 'tasksCompleted'
    } catch (error) {
      if (error instanceof ReportSourceChangedError) {
        // Source data changed while rendering. Never mark the stale PDF
        // current: requeue the task against fresh source data and reset the
        // attempt budget so a burst of edits cannot exhaust it.
        await finish({
          status: 'PENDING',
          attempts: 0,
          lastError: null,
          startedAt: null,
          completedAt: null,
          permanentFailure: false,
          nextAttemptAt: null,
          ...clearLease,
        })
        return 'tasksSuperseded'
      }
      const message = errorMessage(error)
      const awaiting = message.startsWith('AWAITING_ACCEPTANCE')

      if (awaiting) {
        await finish({
          status: 'FAILED',
          lastError: message,
          permanentFailure: false,
          nextAttemptAt: null,
          completedAt: null,
          ...clearLease,
        })
        return 'tasksAwaitingAcceptance'
      }

      const permanent =
        isPermanentRefreshFailure(error, message) ||
        task.attempts >= this.maxAttempts

      if (permanent) {
        await finish({
          status: 'FAILED',
          lastError:
            task.attempts >= this.maxAttempts &&
            !isPermanentRefreshFailure(error, message)
              ? `RETRY_EXHAUSTED: ${message}`.slice(0, 900)
              : message,
          permanentFailure: true,
          nextAttemptAt: null,
          completedAt: this.clock(),
          ...clearLease,
        })
        return 'tasksFailed'
      }

      const delayMs = this.retryDelayMs(task.attempts)
      await finish({
        status: 'FAILED',
        lastError: message,
        permanentFailure: false,
        nextAttemptAt: new Date(this.clock().getTime() + delayMs),
        completedAt: null,
        ...clearLease,
      })
      return 'tasksRetryScheduled'
    }
  }
}
