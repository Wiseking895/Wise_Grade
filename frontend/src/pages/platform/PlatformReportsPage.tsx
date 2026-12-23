import {
  CheckCircle2,
  Clock3,
  Eye,
  FileCheck2,
  FileText,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import FormField from '../../components/FormField'
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  Modal,
  PageHeader,
  Panel,
  SelectField,
} from '../../components/ui'
import {
  advancePlatformReportBatch,
  fetchPlatformReportPreview,
  generatePlatformReportBatch,
  getPlatformReportBatch,
  getPlatformReportOverview,
  getPlatformReportRecovery,
  listPlatformReportBatches,
  listPlatformReportSchools,
  retryPlatformReportBatch,
  retryPlatformReportEligibleFailures,
  retryPlatformReportPupil,
} from '../../reports/api'
import {
  BATCH_STATUS_LABELS,
  PROGRESS_STATUS_LABELS,
  RECOVERY_STATE_LABELS,
  RELEASE_STATUS_LABELS,
  academicReviewStatusLabel,
  academicReviewStatusTone,
  batchTone,
  failureCategoryLabel,
  failureCategoryTone,
  failureClassLabel,
  failureStageLabel,
  overallStatusLabel,
  overallStatusTone,
  progressTone,
  recoveryStateTone,
  versionAttributionLabel,
} from '../../reports/labels'
import {
  eligibleClassesLabel,
  progressProcessingPercentage,
  progressSuccessPercentage,
  progressSuccessfulCount,
} from '../../reports/release-logic'
import type {
  RecoveryBatchSummary,
  RecoveryDashboard,
  ReportReleaseBatchSummary,
  ReportReleaseFailureSummary,
  ReportReleaseOverview,
  ReportReleaseStatus,
  ReportReleaseVersionSummary,
  ReportRequestAdvanceResult,
  ReportRequestClassSummary,
  ReportRequestDetail,
} from '../../reports/types'
import { ApiError } from '../../lib/api'
import { formatDateTime } from '../../lib/format'
import { usePlatformReauth } from '../../platform/reauth-context'
import { PLATFORM_REAUTH_PURPOSE } from '../../platform/reauth-purpose'

type StatusFilter = ReportReleaseStatus | ''
type ConfirmAction = 'generate' | 'retry'

interface EligibleConfirmState {
  batchId: string
  schoolName: string
  eligibleCount: number
  skippedCount: number
  failedCount: number
}

function recoverySkippedCount(batch: RecoveryBatchSummary): number {
  const eligible = new Set(batch.eligiblePupilIds)
  const failedPupils = new Set<string>()

  for (const assessment of batch.assessments) {
    if (assessment.pupilId) failedPupils.add(assessment.pupilId)
  }

  let skipped = 0
  for (const pupilId of failedPupils) {
    if (!eligible.has(pupilId)) skipped += 1
  }
  return skipped
}

function isConflictError(cause: unknown): cause is ApiError {
  return cause instanceof ApiError && cause.status === 409
}

const CLASS_STATUS_LABELS: Record<ReportRequestClassSummary['status'], string> = {
  PENDING: 'Not generated',
  RUNNING: 'Generating',
  COMPLETED: 'Generated',
  PARTIAL: 'Partial failure',
  FAILED: 'Failed',
}

function classStatusTone(
  status: ReportRequestClassSummary['status'],
): 'neutral' | 'success' | 'warning' | 'info' {
  switch (status) {
    case 'COMPLETED':
      return 'success'
    case 'PARTIAL':
    case 'FAILED':
      return 'warning'
    case 'RUNNING':
      return 'info'
    default:
      return 'neutral'
  }
}

/**
 * Academic acceptance is owned by the school administrator. Requests only
 * reach this queue after accepted results exist, so this label describes the
 * source data rather than an approval action the developer performs.
 */
function academicReviewLabel(batch: ReportReleaseBatchSummary): string {
  if (batch.releaseStatus === 'RETURNED') {
    return 'Returned by school'
  }

  if (batch.releaseStatus === 'ON_HOLD') {
    return 'Accepted · on hold'
  }

  if (batch.academicReviewStatus) {
    return academicReviewStatusLabel(batch.academicReviewStatus)
  }

  return 'Accepted'
}

function academicReviewTone(
  batch: ReportReleaseBatchSummary,
): 'success' | 'warning' | 'neutral' | 'info' {
  if (batch.releaseStatus === 'RETURNED' || batch.releaseStatus === 'ON_HOLD') {
    return 'warning'
  }

  if (batch.academicReviewStatus) {
    return academicReviewStatusTone(batch.academicReviewStatus)
  }

  return 'success'
}

/**
 * Retry is available whenever failed pupils remain on an approved batch. The
 * backend retries only failed pupils and re-evaluates each one: infrastructure
 * failures, and legacy missing-input failures now rendered with placeholders,
 * can recover without editing records; invalid-data failures explain the exact
 * correction required and will fail again with diagnostics until it is made.
 */
function isRetryable(
  batch: Pick<
    ReportReleaseBatchSummary,
    'retryableFailureCount' | 'failedCount' | 'fatalError' | 'progress'
  > & { failures?: ReportReleaseFailureSummary[] },
): boolean {
  return (
    batch.failedCount > 0 ||
    batch.progress.failed > 0 ||
    (batch.failures?.length ?? 0) > 0 ||
    (batch.progress.status === 'FAILED' && Boolean(batch.fatalError))
  )
}

/**
 * Some failures need source-data correction (invalid/corrupt records) rather
 * than a blind retry. The Retry Failed Reports action remains available after
 * correction, but the UI calls out that these pupils need attention first.
 */
function needsEligibilityCorrection(
  batch: ReportReleaseBatchSummary & {
    failures?: ReportReleaseFailureSummary[]
  },
): boolean {
  const failed = Math.max(batch.failedCount, batch.progress.failed)
  return (
    !batch.fatalError &&
    failed > batch.retryableFailureCount &&
    (batch.failures?.length ?? 0) > 0
  )
}

function canGenerateBatch(batch: ReportReleaseBatchSummary): boolean {
  return (
    batch.generationStatus !== 'SUPERSEDED' &&
    batch.releaseStatus !== 'RELEASED' &&
    batch.releaseStatus !== 'ON_HOLD' &&
    batch.releaseStatus !== 'RETURNED' &&
    batch.progress.status !== 'RUNNING' &&
    batch.progress.status !== 'COMPLETED'
  )
}

function isActiveProgress(status: ReportReleaseBatchSummary['progress']['status']) {
  return status === 'PENDING' || status === 'RUNNING'
}

function isRunnableRunningBatch(
  batch: ReportReleaseBatchSummary,
): boolean {
  return (
    batch.generationStatus === 'RUNNING' &&
    batch.releaseStatus !== 'RELEASED' &&
    batch.releaseStatus !== 'ON_HOLD' &&
    batch.releaseStatus !== 'RETURNED'
  )
}

function StatCard({
  label,
  value,
  hint,
  emphasis = false,
}: {
  label: string
  value: number
  hint?: string
  emphasis?: boolean
}) {
  return (
    <div
      className={`rounded-2xl border p-4 shadow-sm ${
        emphasis
          ? 'border-gradely-navy/20 bg-gradely-navy text-white'
          : 'border-slate-200 bg-white'
      }`}
    >
      <p
        className={`text-xs font-semibold uppercase tracking-wide ${
          emphasis ? 'text-white/70' : 'text-gradely-muted'
        }`}
      >
        {label}
      </p>
      <p
        className={`mt-1.5 text-2xl font-extrabold tracking-tight ${
          emphasis ? 'text-white' : 'text-gradely-navy'
        }`}
      >
        {value}
      </p>
      {hint ? (
        <p
          className={`mt-1 text-xs ${
            emphasis ? 'text-white/70' : 'text-gradely-muted'
          }`}
        >
          {hint}
        </p>
      ) : null}
    </div>
  )
}

export default function PlatformReportsPage() {
  const { ensureReauth } = usePlatformReauth()
  const [overview, setOverview] = useState<ReportReleaseOverview | null>(null)
  const [schools, setSchools] = useState<
    Awaited<ReturnType<typeof listPlatformReportSchools>>['schools']
  >([])
  const [batches, setBatches] = useState<ReportReleaseBatchSummary[]>([])
  const [historyBatches, setHistoryBatches] = useState<
    ReportReleaseBatchSummary[]
  >([])
  const [recovery, setRecovery] = useState<RecoveryDashboard | null>(null)
  const [recoveryLoading, setRecoveryLoading] = useState(false)
  const [referenceLoading, setReferenceLoading] = useState(true)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [schoolFilter, setSchoolFilter] = useState('')
  const [yearFilter, setYearFilter] = useState('')
  const [termFilter, setTermFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('')
  const [submittedFrom, setSubmittedFrom] = useState('')
  const [submittedTo, setSubmittedTo] = useState('')

  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ReportRequestDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const [eligibleConfirm, setEligibleConfirm] =
    useState<EligibleConfirmState | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [eligibleBusy, setEligibleBusy] = useState(false)

  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewLabel, setPreviewLabel] = useState('')
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const previewUrlRef = useRef<string | null>(null)
  const advanceTimerRef = useRef<number | null>(null)
  const advanceInFlightRef = useRef(false)
  const runnableBatchesRef = useRef<ReportReleaseBatchSummary[]>([])
  const eligibleInFlightRef = useRef(false)

  const selectedSchool =
    schools.find((school) => school.id === schoolFilter) ?? null
  const yearOptions = selectedSchool?.academicYears ?? []
  const selectedYear =
    yearOptions.find((year) => year.id === yearFilter) ?? null
  const termOptions = selectedYear?.terms ?? []

  const loadReference = useCallback(async (silent = false) => {
    try {
      if (!silent) setReferenceLoading(true)
      const [overviewResult, schoolResult] = await Promise.all([
        getPlatformReportOverview(),
        listPlatformReportSchools(),
      ])
      setOverview(overviewResult.overview)
      setSchools(schoolResult.schools)
    } catch (cause) {
      if (!silent) {
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not load the platform report overview.',
        )
      }
    } finally {
      if (!silent) setReferenceLoading(false)
    }
  }, [])

  const loadBatches = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true)
      const filter = {
        schoolId: schoolFilter || undefined,
        academicYearId: yearFilter || undefined,
        academicTermId: termFilter || undefined,
        status: statusFilter || undefined,
        submittedFrom: submittedFrom || undefined,
        submittedTo: submittedTo || undefined,
      }
      const [response, historyResponse] = await Promise.all([
        listPlatformReportBatches(filter),
        listPlatformReportBatches({ ...filter, history: true }),
      ])
      // Active work is displayed as one canonical row per process; legacy
      // consolidated duplicates live only in the separate history section.
      setBatches(
        response.batches.filter(
          (batch) => batch.generationStatus !== 'SUPERSEDED',
        ),
      )
      setHistoryBatches(
        historyResponse.batches.filter(
          (batch) => batch.generationStatus === 'SUPERSEDED',
        ),
      )
      if (!silent) setError(null)
    } catch (cause) {
      if (!silent) {
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not load the report request queue.',
        )
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [schoolFilter, yearFilter, termFilter, statusFilter, submittedFrom, submittedTo])

  const loadDetail = useCallback(async (silent = false) => {
    if (!selectedBatchId) {
      setDetail(null)
      return
    }

    try {
      if (!silent) setDetailLoading(true)
      const response = await getPlatformReportBatch(selectedBatchId)
      setDetail(response.batch)
      if (!silent) setError(null)
    } catch (cause) {
      if (!silent) {
        setDetail(null)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not load the report request detail.',
        )
      }
    } finally {
      if (!silent) setDetailLoading(false)
    }
  }, [selectedBatchId])

  const loadRecovery = useCallback(async (silent = false) => {
    try {
      if (!silent) setRecoveryLoading(true)
      const response = await getPlatformReportRecovery({
        schoolId: schoolFilter || undefined,
        academicYearId: yearFilter || undefined,
        academicTermId: termFilter || undefined,
      })
      setRecovery(response.dashboard)
    } catch (cause) {
      if (!silent) {
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not load grouped failure recovery status.',
        )
      }
    } finally {
      if (!silent) setRecoveryLoading(false)
    }
  }, [schoolFilter, yearFilter, termFilter])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadReference()
  }, [loadReference])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadBatches()
  }, [loadBatches])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadDetail()
  }, [loadDetail])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadRecovery()
  }, [loadRecovery])

  // Poll persisted progress while any background generation job is active.
  // Polling is silent so the page keeps showing the last confirmed progress
  // instead of flashing a loading panel on every refresh.
  const runnableBatches: ReportReleaseBatchSummary[] = []
  const runnableIds = new Set<string>()

  for (const batch of batches) {
    if (isRunnableRunningBatch(batch) && !runnableIds.has(batch.id)) {
      runnableBatches.push(batch)
      runnableIds.add(batch.id)
    }
  }

  if (detail && isRunnableRunningBatch(detail) && !runnableIds.has(detail.id)) {
    runnableBatches.push(detail)
  }

  const runnableBatchIdsKey = runnableBatches
    .map((batch) => batch.id)
    .sort()
    .join('|')
  const hasActiveRun =
    batches.some((batch) => isActiveProgress(batch.progress.status)) ||
    (detail ? isActiveProgress(detail.progress.status) : false)

  useEffect(() => {
    if (!hasActiveRun) return
    const timer = window.setInterval(() => {
      void loadReference(true)
      void loadBatches(true)
      if (selectedBatchId) void loadDetail(true)
      void loadRecovery(true)
    }, 4000)
    return () => window.clearInterval(timer)
  }, [hasActiveRun, selectedBatchId, loadReference, loadBatches, loadDetail, loadRecovery])

  const applyAdvanceOutcome = useCallback(
    (outcome: ReportRequestAdvanceResult) => {
      setBatches((current) =>
        current.map((batch) =>
          batch.id === outcome.batch.id ? outcome.batch : batch,
        ),
      )
      setDetail((current) =>
        current && current.id === outcome.batch.id ? outcome.batch : current,
      )
    },
    [],
  )

  // Keep the loop's latest candidate list fresh without restarting its timer
  // on every progress refresh.
  useEffect(() => {
    runnableBatchesRef.current = runnableBatches
  })

  // Automatically continue an already-running batch by one bounded worker
  // chunk per request. Chunks run sequentially (never overlapping), back off
  // when a chunk makes no progress or a request fails, and stop after a small
  // bounded number of consecutive failures/no-progress responses so the UI
  // never retries an unhealthy request forever. Initial Generate/Retry still
  // require the interactive reauthentication confirmation.
  useEffect(() => {
    if (!runnableBatchIdsKey) return
    let cancelled = false
    let attemptsWithoutProgress = 0
    const maxAttemptsWithoutProgress = 3

    function schedule(delay: number) {
      if (cancelled) return
      advanceTimerRef.current = window.setTimeout(() => {
        advanceTimerRef.current = null
        void tick()
      }, delay)
    }

    async function tick() {
      if (cancelled) return
      const target = runnableBatchesRef.current[0]
      if (!target) return

      if (advanceInFlightRef.current) {
        schedule(250)
        return
      }

      advanceInFlightRef.current = true
      let outcome: ReportRequestAdvanceResult | null
      let requestFailure: string | null = null
      try {
        outcome = await advancePlatformReportBatch(target.id)
      } catch (cause) {
        outcome = null
        requestFailure =
          cause instanceof Error
            ? cause.message
            : 'Could not continue report generation automatically.'
      } finally {
        advanceInFlightRef.current = false
      }

      if (cancelled) return

      if (!outcome) {
        attemptsWithoutProgress += 1
        if (attemptsWithoutProgress >= maxAttemptsWithoutProgress) {
          setError(
            `${requestFailure ?? 'Could not continue report generation automatically.'} Automatic continuation paused after ${maxAttemptsWithoutProgress} attempts. Refresh the page to resume, or check the batch status before trying again.`,
          )
          return
        }
        setError(requestFailure)
        schedule(
          Math.min(
            30_000,
            3_000 * 2 ** Math.min(4, attemptsWithoutProgress - 1),
          ),
        )
        return
      }

      applyAdvanceOutcome(outcome)
      const stillRunnable = isRunnableRunningBatch(outcome.batch)

      if (outcome.processed > 0 || !stillRunnable) {
        setError(null)
      }

      if (!stillRunnable || outcome.completed) {
        void loadReference(true)
      }

      if (!stillRunnable) {
        return
      }

      if (outcome.processed > 0 && outcome.hasMore) {
        attemptsWithoutProgress = 0
        schedule(200)
        return
      }

      attemptsWithoutProgress += 1
      if (attemptsWithoutProgress >= maxAttemptsWithoutProgress) {
        setError(
          'Report generation is not making progress. Automatic continuation paused; refresh the page to resume, or inspect the batch before retrying.',
        )
        return
      }
      schedule(
        Math.min(
          30_000,
          3_000 * 2 ** Math.min(4, attemptsWithoutProgress - 1),
        ),
      )
    }

    void tick()

    return () => {
      cancelled = true
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current)
        advanceTimerRef.current = null
      }
    }
  }, [applyAdvanceOutcome, loadReference, runnableBatchIdsKey])

  useEffect(
    () => () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = null
      }
    },
    [],
  )

  function clearPreviewUrl() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
    setPreviewUrl(null)
  }

  function closePreview() {
    setPreviewOpen(false)
    clearPreviewUrl()
  }

  async function openPreview(version: ReportReleaseVersionSummary) {
    if (!detail) return

    setPreviewOpen(true)
    setPreviewLabel(
      `${version.pupilName} · ${version.admissionNumber} · v${version.version}`,
    )
    setPreviewError(null)
    setPreviewLoading(true)
    clearPreviewUrl()

    try {
      const blob = await fetchPlatformReportPreview(detail.id, version.id)
      const url = URL.createObjectURL(blob)
      previewUrlRef.current = url
      setPreviewUrl(url)
    } catch (cause) {
      setPreviewError(
        cause instanceof Error
          ? cause.message
          : 'Could not render this private report preview.',
      )
    } finally {
      setPreviewLoading(false)
    }
  }

  async function refreshAll() {
    await Promise.all([
      loadReference(),
      loadBatches(),
      loadDetail(),
      loadRecovery(),
    ])
  }

  async function runAction(action: ConfirmAction) {
    if (!detail) return

    setActionBusy(true)
    setError(null)
    setNotice(null)

    const token = await ensureReauth(
      PLATFORM_REAUTH_PURPOSE.sensitive,
      action === 'generate'
        ? 'Generating reports makes every eligible report available to the school. Confirm your identity to continue.'
        : 'Retrying regenerates only the failed reports. Confirm your identity to continue.',
    )

    if (!token) {
      setActionBusy(false)
      return
    }

    try {
      if (action === 'generate') {
        const outcome = await generatePlatformReportBatch(detail.id, token)
        const progress = outcome.batch.progress
        setNotice(
          isActiveProgress(progress.status)
            ? `Report generation has been queued for ${outcome.batch.schoolName}. ${progressSuccessfulCount(progress)} of ${progress.totalEligible} reports are currently successful; processing is ${progressProcessingPercentage(progress)}% complete and refreshes automatically until the job finishes.`
            : outcome.batch.releaseStatus === 'RELEASED'
              ? `Generated ${outcome.batch.reportCount} report${
                  outcome.batch.reportCount === 1 ? '' : 's'
                } for ${outcome.batch.schoolName}${
                  outcome.batch.skippedCount > 0
                    ? `; ${outcome.batch.skippedCount} pupil(s) already had a released final report and were not duplicated`
                    : ''
                }. The school can view them now.`
              : `Generated ${outcome.batch.generatedCount} of ${
                  outcome.batch.requestedPupilCount
                } reports for ${outcome.batch.schoolName}. ${
                  outcome.batch.failedCount >
                  outcome.batch.retryableFailureCount
                    ? `${
                        outcome.batch.failedCount -
                        outcome.batch.retryableFailureCount
                      } pupil(s) are not yet eligible. Correct the records shown in the request detail and generate again.`
                    : `${outcome.batch.failedCount} failed during rendering or storage and can be retried.`
                }`,
        )
      } else {
        const outcome = await retryPlatformReportBatch(detail.id, token)
        setNotice(
          isActiveProgress(outcome.batch.progress.status)
            ? `Report generation retry has been queued for ${outcome.batch.schoolName}. Only failed pupils are regenerated; progress refreshes automatically.`
            : outcome.batch.releaseStatus === 'RELEASED'
              ? 'Retry complete. All reports are generated and available to the school.'
              : `Retry finished. ${outcome.batch.failedCount} report${
                  outcome.batch.failedCount === 1 ? '' : 's'
                } still need attention.`,
        )
      }

      setConfirmAction(null)
      await refreshAll()
    } catch (cause) {
      if (isConflictError(cause)) {
        setConfirmAction(null)
        setEligibleConfirm(null)
        await refreshAll()
        let currentBatch: ReportRequestDetail | null
        try {
          currentBatch = (await getPlatformReportBatch(detail.id)).batch
        } catch {
          currentBatch = null
        }
        if (currentBatch) {
          const freshBatch = currentBatch
          setDetail((current) =>
            current && current.id === freshBatch.id ? freshBatch : current,
          )
          if (isRunnableRunningBatch(freshBatch)) {
            setError(null)
            setNotice(
              `Report generation is already running for ${freshBatch.schoolName}. No duplicate request was created; bounded automatic continuation is resuming and progress refreshes until the request finishes.`,
            )
            return
          }
        }
        setNotice(null)
        setError(cause.message)
        return
      }
      setError(
        cause instanceof Error
          ? cause.message
          : 'The report request action failed.',
      )
    } finally {
      setActionBusy(false)
    }
  }

  async function retryFailedPupil(failure: ReportReleaseFailureSummary) {
    if (!detail || !failure.pupilId) return

    setActionBusy(true)
    setError(null)
    setNotice(null)

    const label = failure.pupilName ?? 'the selected pupil'
    const token = await ensureReauth(
      PLATFORM_REAUTH_PURPOSE.sensitive,
      `Retrying ${label} regenerates only that failed report. Confirm your identity to continue.`,
    )

    if (!token) {
      setActionBusy(false)
      return
    }

    try {
      const outcome = await retryPlatformReportPupil(
        detail.id,
        failure.pupilId,
        token,
      )
      setNotice(
        isActiveProgress(outcome.batch.progress.status)
          ? `Retry queued for ${label}. Only the selected failed pupil is regenerated; progress refreshes automatically.`
          : outcome.batch.releaseStatus === 'RELEASED'
            ? `Retry finished for ${label}. All reports are generated and available to the school.`
            : `Retry finished for ${label}. ${outcome.batch.failedCount} report${
                outcome.batch.failedCount === 1 ? '' : 's'
              } still need attention.`,
      )
      await refreshAll()
    } catch (cause) {
      if (isConflictError(cause)) {
        setConfirmAction(null)
        setEligibleConfirm(null)
        await refreshAll()
        let currentBatch: ReportRequestDetail | null
        try {
          currentBatch = (await getPlatformReportBatch(detail.id)).batch
        } catch {
          currentBatch = null
        }
        if (currentBatch) {
          const freshBatch = currentBatch
          setDetail((current) =>
            current && current.id === freshBatch.id ? freshBatch : current,
          )
          if (isRunnableRunningBatch(freshBatch)) {
            setError(null)
            setNotice(
              `Report generation is already running for ${freshBatch.schoolName}. No duplicate request was created; bounded automatic continuation is resuming and progress refreshes until the request finishes.`,
            )
            return
          }
        }
        setNotice(null)
        setError(cause.message)
        return
      }
      setError(
        cause instanceof Error
          ? cause.message
          : 'The individual report retry failed.',
      )
    } finally {
      setActionBusy(false)
    }
  }

  const selectedBatch =
    batches.find((batch) => batch.id === selectedBatchId) ?? null
  const canGenerate = detail ? canGenerateBatch(detail) : false
  const canRetry = detail
    ? detail.generationStatus !== 'SUPERSEDED' &&
      detail.releaseStatus === 'APPROVED' &&
      !isActiveProgress(detail.progress.status) &&
      isRetryable(detail)
    : false
  const detailProcessingPct = detail
    ? progressProcessingPercentage(detail.progress)
    : 0
  const detailSuccessPct = detail
    ? progressSuccessPercentage(detail.progress)
    : 0
  const detailSuccessful = detail
    ? progressSuccessfulCount(detail.progress)
    : 0
  const failureStats = detail
    ? detail.failures.reduce(
        (counts, failure) => {
          if (failure.category === 'MISSING_INPUT') counts.missingInput += 1
          else if (failure.category === 'INVALID_DATA') counts.invalidData += 1
          else counts.infrastructure += 1
          if (failure.retryable) counts.retryable += 1
          return counts
        },
        { missingInput: 0, invalidData: 0, infrastructure: 0, retryable: 0 },
      )
    : null

  const recoveryBatchList = recovery
    ? recovery.groups.flatMap((group) => group.batches)
    : []
  const selectedRecoveryBatch = selectedBatchId
    ? recoveryBatchList.find((batch) => batch.batchId === selectedBatchId) ?? null
    : null

  function startEligibleRetry(batch: RecoveryBatchSummary) {
    if (actionBusy || eligibleBusy || eligibleInFlightRef.current) return
    if (
      batch.batchStatus === 'RUNNING' ||
      batch.eligiblePupilIds.length === 0
    ) {
      return
    }

    setError(null)
    setNotice(null)
    setEligibleConfirm({
      batchId: batch.batchId,
      schoolName: batch.schoolName,
      eligibleCount: batch.eligiblePupilIds.length,
      skippedCount: recoverySkippedCount(batch),
      failedCount: batch.failedCount,
    })
  }

  async function runEligibleRetry() {
    const target = eligibleConfirm
    if (!target || actionBusy || eligibleBusy || eligibleInFlightRef.current) {
      return
    }

    eligibleInFlightRef.current = true
    setEligibleBusy(true)
    setError(null)
    setNotice(null)

    let token: string | null | undefined
    try {
      token = await ensureReauth(
        PLATFORM_REAUTH_PURPOSE.sensitive,
        `Retrying all eligible failed reports in ${target.schoolName} rechecks each failed pupil's live eligibility and regenerates only those who can recover now. Confirm your identity to continue.`,
      )
      if (!token) return

      const outcome = await retryPlatformReportEligibleFailures(
        target.batchId,
        token,
      )
      const claimed = outcome.claimedPupilIds.length
      const skipped = outcome.skippedPupilIds.length

      if (outcome.alreadyRunning || outcome.outcome === 'ALREADY_RUNNING') {
        setNotice(
          `Report generation is already running for ${outcome.batch.schoolName}. No duplicate retry was queued; bounded automatic continuation is resuming and progress refreshes until the request finishes.`,
        )
      } else if (claimed > 0) {
        if (isActiveProgress(outcome.batch.progress.status)) {
          setNotice(
            `Retry queued for ${claimed} eligible failed report${
              claimed === 1 ? '' : 's'
            } in ${outcome.batch.schoolName}. Successful reports are preserved; bounded automatic continuation refreshes progress until the request finishes.`,
          )
        } else if (outcome.batch.releaseStatus === 'RELEASED') {
          setNotice(
            `Eligible failed reports retried successfully for ${outcome.batch.schoolName}. All reports are generated and available to the school.`,
          )
        } else if (outcome.batch.failedCount > 0) {
          setNotice(
            `Retried ${claimed} eligible failed report${
              claimed === 1 ? '' : 's'
            } for ${outcome.batch.schoolName}. ${outcome.batch.failedCount} failed report${
              outcome.batch.failedCount === 1 ? '' : 's'
            } still need attention${
              skipped > 0
                ? ` (${skipped} skipped because live eligibility was not met)`
                : ''
            }.`,
          )
        } else {
          setNotice(
            `Retried ${claimed} eligible failed report${
              claimed === 1 ? '' : 's'
            } for ${outcome.batch.schoolName}. Review the refreshed batch status.`,
          )
        }
      } else {
        setNotice(
          `No eligible failed reports were queued for ${outcome.batch.schoolName}; batch status has been refreshed.`,
        )
      }

      setEligibleConfirm(null)
      await refreshAll()
    } catch (cause) {
      if (isConflictError(cause)) {
        setEligibleConfirm(null)
        setConfirmAction(null)
        await refreshAll()
        let currentBatch: ReportRequestDetail | null
        try {
          currentBatch = (await getPlatformReportBatch(target.batchId)).batch
        } catch {
          currentBatch = null
        }
        if (currentBatch) {
          const freshBatch = currentBatch
          if (selectedBatchId === freshBatch.id) {
            setDetail(freshBatch)
          }
          if (isRunnableRunningBatch(freshBatch)) {
            setError(null)
            setNotice(
              `Report generation is already running for ${freshBatch.schoolName}. No duplicate retry was queued; bounded automatic continuation is resuming and progress refreshes until the request finishes.`,
            )
            return
          }
        }
        setNotice(null)
        setError(cause.message)
        return
      }
      setError(
        cause instanceof Error
          ? cause.message
          : 'The eligible failed-report retry failed.',
      )
    } finally {
      eligibleInFlightRef.current = false
      setEligibleBusy(false)
    }
  }

  function rowAction(batch: ReportReleaseBatchSummary) {
    if (batch.generationStatus === 'SUPERSEDED') {
      return (
        <button
          type="button"
          onClick={() => setSelectedBatchId(batch.id)}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-muted hover:bg-slate-100"
        >
          <Eye aria-hidden="true" className="size-4" />
          View history
        </button>
      )
    }

    if (batch.progress.status === 'RUNNING') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-gradely-muted">
          <Clock3 aria-hidden="true" className="size-4" />
          Processing · {progressProcessingPercentage(batch.progress)}% processed
        </span>
      )
    }

    if (batch.progress.status === 'PENDING') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-gradely-muted">
          <Clock3 aria-hidden="true" className="size-4" />
          Awaiting generation
        </span>
      )
    }

    if (batch.releaseStatus === 'RELEASED') {
      return (
        <button
          type="button"
          onClick={() => setSelectedBatchId(batch.id)}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-navy hover:bg-gradely-navy/5"
        >
          <Eye aria-hidden="true" className="size-4" />
          View outcome
        </button>
      )
    }

    if (batch.releaseStatus === 'APPROVED' && isRetryable(batch)) {
      return (
        <button
          type="button"
          onClick={() => setSelectedBatchId(batch.id)}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#7a5400] hover:bg-gradely-gold/10"
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          Retry failed
        </button>
      )
    }

    if (canGenerateBatch(batch)) {
      return (
        <button
          type="button"
          onClick={() => setSelectedBatchId(batch.id)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-gradely-navy px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-gradely-navy/90"
        >
          <FileText aria-hidden="true" className="size-4" />
          Generate reports
        </button>
      )
    }

    return (
      <button
        type="button"
        onClick={() => setSelectedBatchId(batch.id)}
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-navy hover:bg-gradely-navy/5"
      >
        <FileText aria-hidden="true" className="size-4" />
        Inspect
      </button>
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Report requests"
        description="School administrators accept academic results. Your only operational action is Generate Reports. Payment and invoicing are not part of this workflow."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void refreshAll()}
            loading={referenceLoading || loading || detailLoading}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            Refresh
          </Button>
        }
      />

      <div className="flex items-start gap-3 rounded-2xl border border-gradely-blue/20 bg-gradely-blue/5 p-4">
        <ShieldCheck
          aria-hidden="true"
          className="mt-0.5 size-5 shrink-0 text-gradely-navy"
        />
        <div>
          <p className="text-sm font-extrabold text-gradely-navy">
            Academic acceptance happens in the school workspace
          </p>
          <p className="mt-1 text-sm leading-relaxed text-gradely-muted">
            Every request in this queue already has administrator-accepted
            results. Generate Reports produces every eligible class into the
            same batch and makes fully successful reports available to the
            school. No second approval, manual release or payment step exists.
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label="Awaiting generation"
          value={overview?.approvedUnreleased ?? 0}
          hint="Accepted requests ready for Generate Reports"
          emphasis
        />
        <StatCard
          label="Generated"
          value={overview?.released ?? 0}
          hint="Available to the school"
        />
        <StatCard
          label="Legacy review queue"
          value={overview?.pendingReview ?? 0}
          hint="Old requests normalised on generate"
        />
      </div>

      {error ? (
        <ErrorNotice message={error} onRetry={() => void refreshAll()} />
      ) : null}
      {notice ? (
        <div
          role="status"
          className="rounded-2xl border border-gradely-green/30 bg-gradely-green/10 p-4 text-sm font-semibold text-[#137026]"
        >
          {notice}
        </div>
      ) : null}

      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-gradely-text">
              Failure recovery
            </h2>
            <p className="mt-0.5 text-xs text-gradely-muted">
              Grouped by school, academic year, term and batch. Eligibility is
              rechecked against the live source data and academic acceptance;
              missing information, unaccepted results and manual-only failures
              are never blindly retried.
            </p>
          </div>
          <div className="text-right text-[11px] text-gradely-muted">
            {recoveryLoading ? <p>Refreshing recovery status…</p> : null}
            {recovery?.generatedAt ? (
              <p>Last checked {formatDateTime(recovery.generatedAt)}</p>
            ) : null}
          </div>
        </div>

        {recovery ? (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {[
                ['Active failures', recovery.totals.activeFailures],
                ['Recoverable now', recovery.totals.recoverable],
                [
                  'Awaiting missing information',
                  recovery.totals.awaitingMissingInformation,
                ],
                [
                  'Awaiting academic acceptance',
                  recovery.totals.awaitingAcademicAcceptance,
                ],
                [
                  'Manual intervention / retry failed',
                  recovery.totals.requiresManualIntervention,
                ],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="rounded-xl border border-slate-200 bg-gradely-light/60 px-3 py-2"
                >
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-gradely-muted">
                    {label}
                  </p>
                  <p className="mt-1 text-xl font-extrabold text-gradely-text">
                    {value}
                  </p>
                </div>
              ))}
            </div>

            {recovery.groups.length === 0 ? (
              <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-gradely-muted">
                No active failed reports match the current school, year or term
                filters. Historical resolved failures are kept in audit history.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                {recovery.groups.map((group) => (
                  <section
                    key={group.key}
                    className="rounded-xl border border-slate-200 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-extrabold text-gradely-text">
                          {group.schoolName}
                        </h3>
                        <p className="mt-0.5 text-xs text-gradely-muted">
                          {group.academicYearName} · {group.academicTermName}
                        </p>
                      </div>
                      <p className="text-[11px] text-gradely-muted">
                        {group.lastActivityAt
                          ? `Last activity ${formatDateTime(group.lastActivityAt)}`
                          : 'No recorded activity'}
                      </p>
                    </div>
                    <p className="mt-2 text-[11px] text-gradely-muted">
                      {group.counts.activeFailures} active failure
                      {group.counts.activeFailures === 1 ? '' : 's'} ·{' '}
                      {group.counts.recoverable} recoverable ·{' '}
                      {group.counts.retryQueued} retry queued ·{' '}
                      {group.counts.processing} processing ·{' '}
                      {group.counts.awaitingMissingInformation} awaiting missing
                      information · {group.counts.awaitingAcademicAcceptance}{' '}
                      awaiting academic acceptance ·{' '}
                      {group.counts.requiresManualIntervention} manual
                      intervention or retry failed
                    </p>

                    <ul className="mt-3 space-y-3">
                      {group.batches.map((batch) => (
                        <li
                          key={batch.batchId}
                          className={`rounded-xl border p-3 ${
                            selectedBatchId === batch.batchId
                              ? 'border-gradely-navy/30 bg-gradely-blue/5'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <p className="text-xs font-bold text-gradely-text">
                                Batch{' '}
                                <span className="font-mono font-normal text-gradely-muted">
                                  {batch.batchId}
                                </span>
                              </p>
                              <p className="mt-0.5 text-[11px] text-gradely-muted">
                                {batch.className ?? 'All eligible classes'} ·{' '}
                                {batch.schoolName}
                              </p>
                              <p className="mt-1 text-[11px] text-gradely-text">
                                Requested {batch.requestedPupilCount} · Generated{' '}
                                {batch.generatedCount} · Processing{' '}
                                {batch.processingCount} · Failed{' '}
                                {batch.failedCount} · Remaining{' '}
                                {batch.remainingCount}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge tone={batchTone(batch.batchStatus)}>
                                {BATCH_STATUS_LABELS[batch.batchStatus]}
                              </Badge>
                              <Badge tone="neutral">
                                {RELEASE_STATUS_LABELS[batch.releaseStatus]}
                              </Badge>
                              {batch.eligiblePupilIds.length > 0 ? (
                                <Badge tone="success">
                                  {batch.eligiblePupilIds.length} eligible
                                </Badge>
                              ) : null}
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setSelectedBatchId(batch.batchId)}
                              >
                                Inspect batch
                              </Button>
                            </div>
                          </div>

                          <p className="mt-2 text-[11px] text-gradely-muted">
                            Recoverable {batch.counts.recoverable} · Retry
                            queued {batch.counts.retryQueued} · Processing{' '}
                            {batch.counts.processing} · Awaiting correction{' '}
                            {batch.counts.awaitingMissingInformation} · Awaiting
                            academic acceptance{' '}
                            {batch.counts.awaitingAcademicAcceptance} · Manual
                            intervention{' '}
                            {batch.counts.requiresManualIntervention} · Last
                            activity{' '}
                            {batch.lastActivityAt
                              ? formatDateTime(batch.lastActivityAt)
                              : 'none recorded'}
                          </p>

                          {batch.batchId === selectedBatchId &&
                          batch.eligiblePupilIds.length > 0 &&
                          batch.batchStatus !== 'RUNNING' ? (
                            <div className="mt-3 rounded-lg border border-gradely-green/30 bg-gradely-green/10 p-3">
                              <Button
                                size="sm"
                                disabled={actionBusy || eligibleBusy}
                                onClick={() => startEligibleRetry(batch)}
                              >
                                <ShieldCheck
                                  aria-hidden="true"
                                  className="size-4"
                                />
                                RETRY ALL ELIGIBLE FAILED REPORTS
                              </Button>
                              <p className="mt-1.5 text-[11px] text-gradely-muted">
                                Applies only to this selected school and batch.
                                Rechecks the original cause and corrected inputs,
                                retries only eligible failures, and preserves
                                successful reports and versions.
                              </p>
                            </div>
                          ) : null}

                          {batch.assessments.length > 0 ? (
                            <ul className="mt-3 space-y-1.5">
                              {batch.assessments.map((assessment, index) => (
                                <li
                                  key={`${
                                    assessment.id ??
                                    `${assessment.pupilId ?? 'batch'}-${
                                      assessment.code
                                    }-${index}`
                                  }`}
                                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="font-semibold text-gradely-text">
                                      {assessment.pupilName ??
                                        'Batch-level failure'}
                                      {assessment.className ? (
                                        <span className="ml-1 font-normal text-gradely-muted">
                                          · {assessment.className}
                                        </span>
                                      ) : null}
                                    </p>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge
                                        tone={recoveryStateTone(assessment.state)}
                                      >
                                        {RECOVERY_STATE_LABELS[assessment.state]}
                                      </Badge>
                                      <Badge tone="neutral">
                                        Class {assessment.failureClass}
                                      </Badge>
                                    </div>
                                  </div>
                                  <p className="mt-1 text-gradely-text">
                                    {assessment.reason}
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-gradely-muted">
                                    {failureClassLabel(assessment.failureClass)} ·
                                    Code {assessment.code} · Attempts{' '}
                                    {assessment.attemptCount}
                                    {assessment.nextAutomaticAttemptAt
                                      ? ` · Next automatic attempt ${formatDateTime(
                                          assessment.nextAutomaticAttemptAt,
                                        )}`
                                      : ''}
                                  </p>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="mt-3 text-xs text-gradely-muted">
            Failure recovery status is not loaded yet.
          </p>
        )}
      </Panel>

      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-gradely-text">
              Accepted requests
            </h2>
            <p className="mt-0.5 text-xs text-gradely-muted">
              {batches.length} request{batches.length === 1 ? '' : 's'} match the
              current filters.
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSchoolFilter('')
              setYearFilter('')
              setTermFilter('')
              setStatusFilter('')
              setSubmittedFrom('')
              setSubmittedTo('')
            }}
          >
            Clear filters
          </Button>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <SelectField
            label="School"
            value={schoolFilter}
            onChange={(event) => {
              setSchoolFilter(event.target.value)
              setYearFilter('')
              setTermFilter('')
            }}
          >
            <option value="">All schools</option>
            {schools.map((school) => (
              <option key={school.id} value={school.id}>
                {school.name}
                {school.isActive ? '' : ' (inactive)'}
              </option>
            ))}
          </SelectField>

          <SelectField
            label="Academic year"
            value={yearFilter}
            onChange={(event) => {
              setYearFilter(event.target.value)
              setTermFilter('')
            }}
            disabled={!selectedSchool}
          >
            <option value="">All years</option>
            {yearOptions.map((year) => (
              <option key={year.id} value={year.id}>
                {year.name}
              </option>
            ))}
          </SelectField>

          <SelectField
            label="Academic term"
            value={termFilter}
            onChange={(event) => setTermFilter(event.target.value)}
            disabled={!selectedYear}
          >
            <option value="">All terms</option>
            {termOptions.map((term) => (
              <option key={term.id} value={term.id}>
                {term.name}
              </option>
            ))}
          </SelectField>

          <SelectField
            label="Request status"
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as StatusFilter)
            }
          >
            <option value="">All statuses</option>
            {(
              Object.keys(RELEASE_STATUS_LABELS) as ReportReleaseStatus[]
            ).map((status) => (
              <option key={status} value={status}>
                {RELEASE_STATUS_LABELS[status]}
              </option>
            ))}
          </SelectField>

          <FormField
            label="Submitted from"
            type="date"
            value={submittedFrom}
            onChange={(event) => setSubmittedFrom(event.target.value)}
          />
          <FormField
            label="Submitted to"
            type="date"
            value={submittedTo}
            onChange={(event) => setSubmittedTo(event.target.value)}
          />
        </div>
      </Panel>

      {loading || referenceLoading ? (
        <LoadingPanel label="Loading report requests…" />
      ) : batches.length === 0 ? (
        <EmptyState
          icon={FileCheck2}
          title="No accepted requests in this queue"
          description="Requests appear here after a school administrator accepts the term's academic results. Adjust the filters to see more."
        />
      ) : (
        <Panel className="overflow-hidden p-0 sm:p-0">
          <div className="border-b border-slate-200 px-5 py-3">
            <h2 className="text-base font-bold text-gradely-text">
              Accepted requests
            </h2>
            <p className="mt-0.5 text-xs text-gradely-muted">
              One canonical row per school, academic year, term and scope.{' '}
              {batches.length} process{batches.length === 1 ? '' : 'es'} match
              the current filters. Processing completion and successful
              generation are reported separately.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1500px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-gradely-muted">
                  <th scope="col" className="px-5 py-3 font-semibold">
                    School
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Year
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Term
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Eligible classes
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Total eligible
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Current success
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Processing completion
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Awaiting generation / refresh
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Failed
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Academic review
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Overall status
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Last activity
                  </th>
                  <th scope="col" className="px-5 py-3 text-right font-semibold">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => {
                  const successful = progressSuccessfulCount(batch.progress)
                  const successPct = progressSuccessPercentage(batch.progress)
                  const processingPct = progressProcessingPercentage(
                    batch.progress,
                  )
                  const overall =
                    batch.overallStatus ?? batch.progress.status

                  return (
                    <tr
                      key={batch.id}
                      className={`border-b border-slate-100 last:border-0 ${
                        selectedBatchId === batch.id
                          ? 'bg-gradely-blue/5'
                          : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="px-5 py-3 font-semibold text-gradely-text">
                        {batch.schoolName}
                      </td>
                      <td className="px-5 py-3 text-gradely-text">
                        {batch.academicYearName}
                      </td>
                      <td className="px-5 py-3 text-gradely-text">
                        {batch.academicTermName}
                      </td>
                      <td className="max-w-[220px] px-5 py-3 text-xs text-gradely-text">
                        {eligibleClassesLabel(
                          batch.eligibleClasses,
                          batch.className,
                        )}
                      </td>
                      <td className="px-5 py-3">
                        <p className="font-semibold text-gradely-text">
                          {batch.progress.totalEligible}
                        </p>
                        <p className="text-xs text-gradely-muted">
                          {batch.requestedPupilCount} requested
                        </p>
                      </td>
                      <td className="px-5 py-3">
                        <p className="font-semibold text-gradely-text">
                          {successful} / {batch.progress.totalEligible} ·{' '}
                          {successPct}% successful
                        </p>
                        <div
                          className="mt-1 h-1.5 w-32 overflow-hidden rounded-full bg-slate-100"
                          role="progressbar"
                          aria-valuenow={successPct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={`Successful report generation for ${batch.schoolName}`}
                        >
                          <div
                            className="h-full rounded-full bg-gradely-green"
                            style={{ width: `${successPct}%` }}
                          />
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        <p className="font-semibold text-gradely-text">
                          {processingPct}% processed
                        </p>
                        <p className="mt-1 text-xs text-gradely-muted">
                          {batch.progress.processing} processing ·{' '}
                          {batch.progress.remaining} remaining ·{' '}
                          {batch.progress.skipped} reused
                        </p>
                      </td>
                      <td className="px-5 py-3 text-xs text-gradely-text">
                        <p>{batch.progress.remaining} awaiting generation</p>
                        <p className="text-gradely-muted">
                          {batch.progress.outdated ?? 0} awaiting refresh
                          {batch.progress.awaitingAcceptance
                            ? ` (${batch.progress.awaitingAcceptance} awaiting academic acceptance)`
                            : ''}
                        </p>
                        {(batch.progress.retryScheduled ?? 0) > 0 ? (
                          <p className="text-gradely-muted">
                            {batch.progress.retryScheduled} retry scheduled
                          </p>
                        ) : null}
                        {(batch.progress.failedRefresh ?? 0) > 0 ? (
                          <p className="font-semibold text-[#7a5400]">
                            {batch.progress.failedRefresh} refresh failed
                            permanently
                          </p>
                        ) : null}
                      </td>
                      <td className="px-5 py-3 font-semibold text-gradely-text">
                        {batch.progress.failed}
                      </td>
                      <td className="px-5 py-3">
                        <Badge tone={academicReviewTone(batch)}>
                          {academicReviewLabel(batch)}
                        </Badge>
                      </td>
                      <td className="px-5 py-3">
                        <Badge tone={overallStatusTone(overall)}>
                          {overallStatusLabel(overall)}
                        </Badge>
                        {batch.generationStatus === 'COMPLETED_WITH_FAILURES' ||
                        batch.progress.failed > 0 ? (
                          <p className="mt-1 text-[11px] text-gradely-muted">
                            {successPct}% successful · not complete
                          </p>
                        ) : null}
                      </td>
                      <td className="px-5 py-3 text-xs text-gradely-muted">
                        {batch.progress.lastProgressUpdate ? (
                          `Updated ${formatDateTime(batch.progress.lastProgressUpdate)}`
                        ) : (
                          'No progress yet'
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {rowAction(batch)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {selectedBatchId && detailLoading ? (
        <LoadingPanel label="Loading request detail…" />
      ) : selectedBatchId && detail ? (
        <Panel>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold text-gradely-text">
                  {detail.schoolName}
                </h2>
                <Badge tone={progressTone(detail.progress.status)}>
                  {PROGRESS_STATUS_LABELS[detail.progress.status]}
                </Badge>
                <Badge
                  tone={overallStatusTone(
                    detail.overallStatus ?? detail.progress.status,
                  )}
                >
                  {overallStatusLabel(
                    detail.overallStatus ?? detail.progress.status,
                  )}
                </Badge>
                <Badge tone={academicReviewTone(detail)}>
                  {academicReviewLabel(detail)}
                </Badge>
                {detail.releaseStatus === 'RELEASED' ? (
                  <Badge tone="success">Generated</Badge>
                ) : null}
              </div>
              <p className="mt-1 text-sm text-gradely-muted">
                {detail.academicYearName} · {detail.academicTermName} ·{' '}
                {eligibleClassesLabel(detail.eligibleClasses, detail.className)}{' '}
                · request {detail.id.slice(0, 8)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedBatchId(null)}
              className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-muted hover:bg-slate-100"
            >
              Close detail
            </button>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-gradely-text">
                Generation progress
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {isActiveProgress(detail.progress.status) ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-gradely-navy">
                    <Clock3 aria-hidden="true" className="size-3.5" />
                    Live · auto-refreshing
                  </span>
                ) : null}
                <Badge tone={progressTone(detail.progress.status)}>
                  {PROGRESS_STATUS_LABELS[detail.progress.status]}
                </Badge>
              </div>
            </div>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div>
                <div className="flex items-center justify-between gap-3 text-xs font-semibold text-gradely-muted">
                  <span>Processing completion</span>
                  <span>{detailProcessingPct}%</span>
                </div>
                <div className="mt-1 flex items-center gap-3">
                  <div
                    className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100"
                    role="progressbar"
                    aria-valuenow={detailProcessingPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Report processing completion"
                  >
                    <div
                      className="h-full rounded-full bg-gradely-navy transition-all"
                      style={{ width: `${detailProcessingPct}%` }}
                    />
                  </div>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-3 text-xs font-semibold text-gradely-muted">
                  <span>
                    Successful reports · {detailSuccessful} /{' '}
                    {detail.progress.totalEligible}
                  </span>
                  <span>{detailSuccessPct}%</span>
                </div>
                <div className="mt-1 flex items-center gap-3">
                  <div
                    className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100"
                    role="progressbar"
                    aria-valuenow={detailSuccessPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Successful report generation"
                  >
                    <div
                      className="h-full rounded-full bg-gradely-green transition-all"
                      style={{ width: `${detailSuccessPct}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
            <p className="mt-2 text-xs text-gradely-muted">
              Processing completion counts every finished attempt; successful
              reports count only current valid outputs and never include
              failures.
            </p>
            <p className="mt-2 text-xs text-gradely-muted">
              Last progress update:{' '}
              {detail.progress.lastProgressUpdate
                ? formatDateTime(detail.progress.lastProgressUpdate)
                : 'No progress recorded yet'}
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-5">
              {[
                ['Total eligible', detail.progress.totalEligible],
                ['Successful', detailSuccessful],
                ['Generated', detail.progress.generated],
                ['Processing', detail.progress.processing],
                ['Remaining', detail.progress.remaining],
                ['Failed', detail.progress.failed],
                ['Skipped', detail.progress.skipped],
                [
                  'Awaiting refresh',
                  detail.progress.outdated ?? 0,
                ],
                [
                  'Retry scheduled',
                  detail.progress.retryScheduled ?? 0,
                ],
                [
                  'Failed refresh',
                  detail.progress.failedRefresh ?? 0,
                ],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="rounded-lg border border-slate-200 bg-gradely-light/60 px-3 py-2"
                >
                  <dt className="font-semibold uppercase tracking-wide text-gradely-muted">
                    {label}
                  </dt>
                  <dd className="mt-1 text-lg font-extrabold text-gradely-text">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-gradely-muted">
              {detail.schoolName} · {detail.academicYearName} ·{' '}
              {detail.academicTermName}
            </p>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Requested', detail.requestedPupilCount],
              ['Generated', detail.generatedCount],
              ['Skipped', detail.skippedCount],
              ['Failed', detail.failedCount],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-xl border border-slate-200 bg-gradely-light/60 px-4 py-3"
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                  {label}
                </p>
                <p className="mt-1 text-xl font-extrabold text-gradely-text">
                  {value}
                </p>
              </div>
            ))}
          </div>

          {detail.generationStatus === 'SUPERSEDED' ? (
            <div className="mt-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm font-semibold text-gradely-text">
                This historical run was consolidated into the canonical process
                and is read-only. Its versions, failures and audit trail are
                preserved.
              </p>
              {detail.canonicalBatchId ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setSelectedBatchId(detail.canonicalBatchId ?? null)}
                >
                  Open canonical process
                </Button>
              ) : null}
            </div>
          ) : detail.releaseStatus === 'RELEASED' ? (
            <div className="mt-4 space-y-1">
              <p className="flex items-center gap-2 text-sm font-semibold text-[#137026]">
                <CheckCircle2 aria-hidden="true" className="size-4" />
                Generated. The school can preview, print and download every
                report.
              </p>
              {detail.progress.outdated ? (
                <div className="space-y-1">
                  <p className="flex items-center gap-2 text-sm font-semibold text-[#7a5400]">
                    <RefreshCw aria-hidden="true" className="size-4" />
                    {detail.progress.outdated} report refresh
                    {detail.progress.outdated === 1 ? ' is' : 'es are'} queued,
                    processing, retry scheduled or awaiting academic acceptance.
                    The current released version stays available until the
                    refreshed report is verified.
                  </p>
                  {(detail.progress.awaitingAcceptance ?? 0) > 0 ? (
                    <p className="text-xs text-gradely-muted">
                      {detail.progress.awaitingAcceptance} awaiting academic
                      acceptance from the school administrator before the
                      replacement can be released.
                    </p>
                  ) : null}
                  {(detail.progress.retryScheduled ?? 0) > 0 ? (
                    <p className="text-xs text-gradely-muted">
                      {detail.progress.retryScheduled} scheduled to retry
                      automatically with bounded backoff; no manual release is
                      needed.
                    </p>
                  ) : null}
                  {(detail.progress.failedRefresh ?? 0) > 0 ? (
                    <p className="text-xs font-semibold text-[#7a5400]">
                      {detail.progress.failedRefresh} refresh
                      {detail.progress.failedRefresh === 1 ? '' : 'es'} failed
                      permanently after retries; the previous released version
                      is preserved and the underlying failure needs attention.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : detail.progress.status === 'RUNNING' || detail.progress.status === 'PENDING' ? (
            <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-gradely-navy">
              <Clock3 aria-hidden="true" className="size-4" />
              Generation is running in the background. This page automatically
              continues it in bounded chunks and refreshes after progress is
              persisted until the request finishes.
            </p>
          ) : detail.failedCount > 0 ||
            detail.progress.status === 'PARTIALLY_FAILED' ||
            detail.progress.status === 'FAILED' ||
            detail.failures.length > 0 ? (
            <div className="mt-4 space-y-2">
              <p className="flex items-center gap-2 text-sm font-semibold text-[#7a5400]">
                <TriangleAlert aria-hidden="true" className="size-4" />
                {detail.generatedCount} of {detail.requestedPupilCount} reports
                generated; {detail.failedCount} failed.{' '}
                {needsEligibilityCorrection(detail)
                  ? 'Some failures need the source data corrected as explained below, then use Retry Failed Reports (or Generate Reports) so each pupil is re-evaluated.'
                  : 'Retry Failed Reports regenerates only the pupils that failed; successful reports and existing versions are never duplicated.'}
              </p>
              {detail.failures.length > 0 && failureStats ? (
                <div className="rounded-xl border border-gradely-gold/30 bg-gradely-gold/5 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-extrabold uppercase tracking-wide text-[#7a5400]">
                      Failure details
                    </h4>
                    <p className="text-[11px] text-gradely-muted">
                      {detail.failures.length} active failure
                      {detail.failures.length === 1 ? '' : 's'} ·{' '}
                      {failureStats.retryable} retryable without edits ·{' '}
                      {failureStats.missingInput} missing input ·{' '}
                      {failureStats.invalidData} invalid data ·{' '}
                      {failureStats.infrastructure} infrastructure
                    </p>
                  </div>
                  <ul className="mt-3 space-y-2">
                    {detail.failures.map((failure, index) => (
                      <li
                        key={
                          failure.id ??
                          `${failure.pupilId ?? failure.batchId ?? 'batch'}-${
                            failure.code
                          }-${index}`
                        }
                        className="rounded-lg border border-slate-200 bg-white p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="font-bold text-gradely-text">
                              {failure.pupilName ?? 'Batch-level failure'}
                              {failure.pupilId ? (
                                <span className="ml-2 font-mono text-[11px] font-normal text-gradely-muted">
                                  {failure.pupilId}
                                </span>
                              ) : null}
                            </p>
                            <p className="mt-0.5 text-[11px] text-gradely-muted">
                              Batch{' '}
                              <span className="font-mono">
                                {failure.batchId ?? detail.id}
                              </span>{' '}
                              · Class{' '}
                              {failure.className ??
                                failure.classId ??
                                detail.className ??
                                'All eligible classes'}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={failureCategoryTone(failure.category)}>
                              {failureCategoryLabel(failure.category)}
                            </Badge>
                            {failure.missingInput ? (
                              <Badge tone="info">Missing input tolerated</Badge>
                            ) : null}
                            {failure.retryable ? (
                              <Badge tone="success">Retryable</Badge>
                            ) : (
                              <Badge tone="warning">Correct data first</Badge>
                            )}
                          </div>
                        </div>
                        <p className="mt-2 text-gradely-text">
                          {failure.message}
                        </p>
                        <dl className="mt-2 grid gap-1 text-[11px] text-gradely-muted sm:grid-cols-2">
                          <div>
                            <dt className="inline font-semibold">Stage: </dt>
                            <dd className="inline">
                              {failureStageLabel(failure.stage)}
                            </dd>
                          </div>
                          <div>
                            <dt className="inline font-semibold">Code: </dt>
                            <dd className="inline font-mono">{failure.code}</dd>
                          </div>
                          <div>
                            <dt className="inline font-semibold">Attempts: </dt>
                            <dd className="inline">
                              {Math.max(1, failure.attemptCount ?? 1)}
                            </dd>
                          </div>
                          <div>
                            <dt className="inline font-semibold">
                              Last attempt:{' '}
                            </dt>
                            <dd className="inline">
                              {failure.lastAttemptAt
                                ? formatDateTime(failure.lastAttemptAt)
                                : 'Not recorded'}
                            </dd>
                          </div>
                        </dl>
                        <p className="mt-2 rounded-md bg-gradely-blue/5 px-2 py-1.5 text-[11px] text-gradely-navy">
                          <span className="font-semibold">
                            Required correction:{' '}
                          </span>
                          {failure.guidance}
                        </p>
                        {failure.pupilId &&
                        detail.generationStatus !== 'SUPERSEDED' &&
                        detail.releaseStatus === 'APPROVED' &&
                        !isActiveProgress(detail.progress.status) ? (
                          <div className="mt-2 flex justify-end">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={actionBusy}
                              onClick={() => void retryFailedPupil(failure)}
                            >
                              <RefreshCw
                                aria-hidden="true"
                                className="size-3.5"
                              />
                              Retry pupil
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="rounded-lg bg-gradely-gold/10 px-3 py-2 text-xs text-[#7a5400]">
                  The batch reports a failure count but no per-pupil diagnostic
                  rows are available yet. Refresh, or inspect the batch event
                  history before retrying.
                </p>
              )}
            </div>
          ) : detail.releaseStatus === 'APPROVED' ? (
            <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-gradely-navy">
              <FileText aria-hidden="true" className="size-4" />
              Accepted by the school administrator and ready for generation.
            </p>
          ) : detail.releaseStatus === 'PENDING_PLATFORM_REVIEW' ? (
            <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-gradely-navy">
              <FileText aria-hidden="true" className="size-4" />
              Accepted by the school administrator. Generate Reports normalises
              this legacy request automatically; no second academic review is
              required.
            </p>
          ) : null}

          {detail.returnedReason ? (
            <p className="mt-3 rounded-lg bg-gradely-gold/10 px-3 py-2 text-xs font-semibold text-[#7a5400]">
              Returned reason: {detail.returnedReason}
            </p>
          ) : null}

          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-sm font-bold text-gradely-text">
                Outcome trail
              </h3>
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between gap-3">
                  <dt className="text-gradely-muted">Submitted</dt>
                  <dd className="text-right font-semibold text-gradely-text">
                    {detail.submittedAt
                      ? `${formatDateTime(detail.submittedAt)}${
                          detail.submittedByName
                            ? ` · ${detail.submittedByName}`
                            : ''
                        }`
                      : 'Not submitted'}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-gradely-muted">Generated</dt>
                  <dd className="text-right font-semibold text-gradely-text">
                    {detail.generatedCount} / {detail.requestedPupilCount}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-gradely-muted">Completed</dt>
                  <dd className="text-right font-semibold text-gradely-text">
                    {detail.completedAt
                      ? formatDateTime(detail.completedAt)
                      : 'Not completed'}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-sm font-bold text-gradely-text">
                Progress by class
              </h3>
              <p className="mt-1 text-xs text-gradely-muted">
                Accepted results are counted from each pupil&apos;s accepted
                assessment snapshot.
              </p>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[420px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-gradely-muted">
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Class
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Pupils
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Accepted
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Ineligible
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Done
                      </th>
                      <th scope="col" className="py-1.5 font-semibold">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.classes.map((item) => (
                      <tr
                        key={item.classId}
                        className="border-b border-slate-100 last:border-0"
                      >
                        <td className="py-1.5 pr-3 font-semibold text-gradely-text">
                          {item.className}
                        </td>
                        <td className="py-1.5 pr-3 text-gradely-text">
                          {item.pupilCount}
                        </td>
                        <td className="py-1.5 pr-3 text-gradely-text">
                          {item.acceptedResultCount}
                        </td>
                        <td className="py-1.5 pr-3 text-gradely-text">
                          {item.ineligiblePupilCount}
                        </td>
                        <td className="py-1.5 pr-3 text-gradely-text">
                          {item.generatedCount}
                          {item.failedCount > 0
                            ? ` / ${item.failedCount} failed`
                            : ''}
                        </td>
                        <td className="py-1.5">
                          <Badge tone={classStatusTone(item.status)}>
                            {CLASS_STATUS_LABELS[item.status]}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={!canGenerate || actionBusy}
              onClick={() => setConfirmAction('generate')}
            >
              <FileText aria-hidden="true" className="size-4" />
              Generate Reports
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!canRetry || actionBusy}
              onClick={() => setConfirmAction('retry')}
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              Retry Failed Reports
            </Button>
            {detail.releaseStatus === 'RELEASED' ? (
              <p className="flex items-center gap-2 text-sm font-semibold text-[#137026]">
                <ShieldCheck aria-hidden="true" className="size-4" />
                {detail.generationStatus === 'SUPERSEDED'
                  ? 'Historical run. Open the canonical process for current work.'
                  : 'Complete. No further platform action is required.'}
              </p>
            ) : null}
          </div>

          {selectedRecoveryBatch &&
          selectedRecoveryBatch.eligiblePupilIds.length > 0 &&
          detail.generationStatus !== 'SUPERSEDED' &&
          detail.releaseStatus === 'APPROVED' &&
          detail.generationStatus !== 'RUNNING' ? (
            <div className="mt-4 rounded-xl border border-gradely-green/30 bg-gradely-green/10 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-extrabold text-gradely-navy">
                    Eligible failure recovery
                  </h3>
                  <p className="mt-1 max-w-3xl text-xs leading-relaxed text-gradely-muted">
                    {selectedRecoveryBatch.eligiblePupilIds.length} failed
                    report
                    {selectedRecoveryBatch.eligiblePupilIds.length === 1
                      ? ' is'
                      : 's are'}{' '}
                    eligible now after rechecking the original cause and
                    corrected inputs
                    {recoverySkippedCount(selectedRecoveryBatch) > 0
                      ? `; ${
                          selectedRecoveryBatch.eligiblePupilIds.length > 0
                            ? recoverySkippedCount(selectedRecoveryBatch)
                            : 0
                        } failed pupil(s) are not eligible and will not be retried`
                      : ''}
                    . Only eligible pupils in this selected batch are queued;
                    successful reports, versions and the batch id stay intact.
                  </p>
                </div>
                <Button
                  size="sm"
                  disabled={actionBusy || eligibleBusy}
                  onClick={() => startEligibleRetry(selectedRecoveryBatch)}
                >
                  <ShieldCheck aria-hidden="true" className="size-4" />
                  RETRY ALL ELIGIBLE FAILED REPORTS
                </Button>
              </div>
            </div>
          ) : null}

          <div className="mt-5">
            <h3 className="text-sm font-bold text-gradely-text">
              Generated report versions
            </h3>
            <p className="mt-1 text-xs text-gradely-muted">
              Previews stream the exact stored bytes through the authenticated
              backend. Storage keys are never exposed.
            </p>
            <p className="mt-1 text-xs text-gradely-muted">
              Attribution identifies the named staff member, the automatic
              report worker, the Platform Super Admin, or a legacy generation
              record.
            </p>
            {detail.versions.length === 0 ? (
              <p className="mt-3 text-xs text-gradely-muted">
                No report versions have been generated for this request yet.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-gradely-muted">
                      <th scope="col" className="px-3 py-2 font-semibold">
                        Pupil
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold">
                        Admission no.
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold">
                        Version
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold">
                        Generated
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold">
                        Generated by
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-semibold">
                        Private preview
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.versions.map((version) => (
                      <tr
                        key={version.id}
                        className="border-b border-slate-100 last:border-0"
                      >
                        <td className="px-3 py-2 font-semibold text-gradely-text">
                          {version.pupilName}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-gradely-muted">
                          {version.admissionNumber}
                        </td>
                        <td className="px-3 py-2 text-gradely-muted">
                          v{version.version}
                        </td>
                        <td className="px-3 py-2 text-xs text-gradely-muted">
                          {formatDateTime(version.generatedAt)}
                        </td>
                        <td className="px-3 py-2 text-xs text-gradely-text">
                          {versionAttributionLabel(version)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => void openPreview(version)}
                            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-navy hover:bg-gradely-navy/5"
                          >
                            <Eye aria-hidden="true" className="size-4" />
                            Preview
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Panel>
      ) : selectedBatchId && selectedBatch ? (
        <ErrorNotice
          message="Could not load this request detail. Try refreshing the queue."
          onRetry={() => void loadDetail()}
        />
      ) : null}

      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-gradely-text">
              Run history
            </h2>
            <p className="mt-0.5 text-xs text-gradely-muted">
              Consolidated duplicate runs are kept separately from current
              work. Their versions, failures and audit trail are never
              deleted, and each record points to the canonical process that
              superseded it.
            </p>
          </div>
          <p className="text-xs text-gradely-muted">
            {historyBatches.length} historical run
            {historyBatches.length === 1 ? '' : 's'}
          </p>
        </div>
        {historyBatches.length === 0 ? (
          <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-gradely-muted">
            No superseded runs match the current filters.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[900px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-gradely-muted">
                  <th scope="col" className="px-3 py-2 font-semibold">
                    School
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Year / term
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Eligible classes
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Superseded
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Canonical process
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {historyBatches.map((batch) => (
                  <tr
                    key={batch.id}
                    className="border-b border-slate-100 last:border-0"
                  >
                    <td className="px-3 py-2 font-semibold text-gradely-text">
                      {batch.schoolName}
                    </td>
                    <td className="px-3 py-2 text-gradely-text">
                      {batch.academicYearName} · {batch.academicTermName}
                    </td>
                    <td className="px-3 py-2 text-xs text-gradely-text">
                      {eligibleClassesLabel(
                        batch.eligibleClasses,
                        batch.className,
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs text-gradely-muted">
                      {batch.supersededAt
                        ? formatDateTime(batch.supersededAt)
                        : 'Not recorded'}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-gradely-muted">
                      {batch.canonicalBatchId
                        ? batch.canonicalBatchId.slice(0, 8)
                        : 'Not linked'}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setSelectedBatchId(batch.id)}
                      >
                        View history
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Modal
        open={previewOpen}
        onClose={closePreview}
        title="Private report preview"
        description={previewLabel}
        wide
      >
        {previewLoading ? (
          <LoadingPanel label="Verifying and rendering private PDF…" />
        ) : previewError ? (
          <ErrorNotice message={previewError} />
        ) : previewUrl ? (
          <iframe
            key={previewUrl}
            title={`Private report preview for ${previewLabel}`}
            src={previewUrl}
            className="h-[70vh] min-h-[480px] w-full rounded-xl border border-slate-200 bg-slate-100"
          />
        ) : (
          <p className="text-sm text-gradely-muted">
            No preview is available for this version.
          </p>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction === 'generate'
            ? 'Generate reports for this accepted request?'
            : 'Retry the failed reports?'
        }
        description={
          confirmAction === 'generate'
            ? 'Every eligible class is generated into the same request batch. Fully successful reports become available to the school automatically. If any report fails, successful reports stay private until the failures are retried.'
            : 'Only the pupils that failed are regenerated into the same request batch. Successful reports are never duplicated. The request is made available automatically if every report succeeds.'
        }
        confirmLabel={
          confirmAction === 'generate' ? 'Generate Reports' : 'Retry reports'
        }
        busy={actionBusy}
        onConfirm={() => {
          if (confirmAction) void runAction(confirmAction)
        }}
        onCancel={() => {
          if (!actionBusy) setConfirmAction(null)
        }}
      />

      <ConfirmDialog
        open={eligibleConfirm !== null}
        title="Retry all eligible failed reports?"
        description={
          eligibleConfirm
            ? `Selected batch: ${eligibleConfirm.schoolName} · request ${eligibleConfirm.batchId.slice(
                0,
                8,
              )}. ${eligibleConfirm.eligibleCount} of ${
                eligibleConfirm.failedCount
              } failed report${
                eligibleConfirm.failedCount === 1 ? '' : 's'
              } are eligible after rechecking the original cause and corrected inputs.${
                eligibleConfirm.skippedCount > 0
                  ? ` ${eligibleConfirm.skippedCount} failed pupil${
                      eligibleConfirm.skippedCount === 1 ? '' : 's'
                    } are not eligible and will not be retried (missing information, academic acceptance, or manual intervention).`
                  : ''
              } Successful reports and existing versions are preserved; only eligible pupils in this selected school batch are queued.`
            : ''
        }
        confirmLabel="Retry eligible failures"
        busy={eligibleBusy}
        onConfirm={() => {
          if (!eligibleInFlightRef.current) void runEligibleRetry()
        }}
        onCancel={() => {
          if (!eligibleBusy && !eligibleInFlightRef.current) {
            setEligibleConfirm(null)
          }
        }}
      />
    </div>
  )
}
