import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  FileText,
  ListChecks,
  Printer,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import ExternalPrinterPanel from '../../components/ExternalPrinterPanel'
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  PageHeader,
  Panel,
  SelectField,
} from '../../components/ui'
import { ApiError } from '../../lib/api'

// Legacy synchronous collection helpers (fetchClassCollection,
// fetchReportCollectionPrint, fetchReportCollectionArchive) remain exported by
// reports/api.ts for compatibility, but this page now queues durable
// createReportCollectionJob jobs and polls getReportCollectionJob so large
// Print All / Download All requests never work inside a single browser call.
import {
  downloadBlob,
  openBlobForPrint,
  openPrintWindow,
} from '../../lib/download'
import { formatDateTime } from '../../lib/format'
import { useSchool } from '../../schools/use-school'
import {
  createReportCollectionJob,
  downloadReportCollectionJob,
  fetchStoredReportPdf,
  getReportCollectionJob,
  getReportCollectionPlan,
  getReportRequest,
  listReportCards,
  listReportClasses,
  listReportRequests,
  listReportRefreshTasks,
  retryReportCollectionJob,
  submitReportRequest,
} from '../../reports/api'
import {
  BATCH_STATUS_LABELS,
  RELEASE_STATUS_SHORT_LABELS,
  batchTone,
  releaseTone,
} from '../../reports/labels'
import type {
  ReportBatchDetail,
  ReportCard,
  ReportClass,
  ReportCollectionJob,
  ReportCollectionJobType,
  ReportCollectionPlan,
  ReportRefreshState,
  ReportRefreshTask,
  ReportReleaseBatchSummary,
  ReportRequestClassSummary,
} from '../../reports/types'
import { useAcademicTerms } from '../../reports/use-academic-terms'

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

function refreshTaskState(task: ReportRefreshTask): ReportRefreshState {
  if (task.state) return task.state
  if (task.status === 'PENDING' || task.status === 'QUEUED') return 'QUEUED'
  if (task.status === 'RUNNING') return 'PROCESSING'
  if (task.status === 'COMPLETED') return 'COMPLETED'
  if (task.status === 'SUPERSEDED') return 'SUPERSEDED'
  if ((task.error ?? '').startsWith('AWAITING_ACCEPTANCE')) {
    return 'AWAITING_ACCEPTANCE'
  }
  if (task.permanentFailure || task.attempts >= 3) return 'FAILED'
  return 'RETRY_SCHEDULED'
}

function refreshIsActive(task: ReportRefreshTask): boolean {
  return ['QUEUED', 'PROCESSING', 'RETRY_SCHEDULED'].includes(
    refreshTaskState(task),
  )
}

function activeRequest(
  requests: ReportReleaseBatchSummary[],
): ReportReleaseBatchSummary | null {
  return (
    requests.find(
      (request) =>
        request.releaseStatus === 'PENDING_PLATFORM_REVIEW' ||
        request.releaseStatus === 'APPROVED',
    ) ??
    requests[0] ??
    null
  )
}

const COLLECTION_JOB_TYPES: ReportCollectionJobType[] = [
  'BULK_PRINT',
  'BULK_ZIP_DOWNLOAD',
]
const COLLECTION_PENDING_STATUSES = ['PREPARING', 'COLLECTING', 'COMPRESSING']
const COLLECTION_POLL_INTERVAL_MS = 2000

function collectionJobStateKey(
  jobType: ReportCollectionJobType,
  classId: string | null,
): string {
  return `${jobType}:${classId ?? 'term'}`
}

function collectionJobStorageKey(
  schoolId: string,
  academicTermId: string,
  classId: string | null,
  jobType: ReportCollectionJobType,
): string {
  return `gradely.reports.collection.${schoolId}.${academicTermId}.${
    classId ?? 'term'
  }.${jobType}`
}

function readStoredJobId(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStoredJobId(key: string, jobId: string | null): void {
  try {
    if (jobId) {
      window.localStorage.setItem(key, jobId)
    } else {
      window.localStorage.removeItem(key)
    }
  } catch {
    // Storage can be unavailable in privacy modes; polling still works.
  }
}

function collectionJobPending(job: ReportCollectionJob | null): boolean {
  return job !== null && COLLECTION_PENDING_STATUSES.includes(job.status)
}

function collectionJobTone(
  status: ReportCollectionJob['status'],
): 'neutral' | 'success' | 'warning' | 'info' {
  if (status === 'READY') return 'success'
  if (status === 'FAILED' || status === 'EXPIRED') return 'warning'
  if (status === 'DOWNLOADING') return 'neutral'
  return 'info'
}

function collectionJobStatusLabel(job: ReportCollectionJob): string {
  switch (job.status) {
    case 'READY':
      return 'Ready'
    case 'DOWNLOADING':
      return 'Downloading'
    case 'FAILED':
      return 'Failed'
    case 'EXPIRED':
      return 'Expired'
    default:
      return `${job.progress}%`
  }
}

function CollectionJobStatus({
  title,
  job,
  error,
  retryBusy,
  onRetry,
}: {
  title: string
  job: ReportCollectionJob
  error?: string | null
  retryBusy: boolean
  onRetry: () => void
}) {
  const pending = collectionJobPending(job)

  return (
    <div
      role="status"
      aria-live="polite"
      className="mt-3 rounded-xl border border-slate-200 bg-white p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-gradely-text">{title}</p>
        <div className="flex items-center gap-2">
          <Badge tone={collectionJobTone(job.status)}>
            {collectionJobStatusLabel(job)}
          </Badge>
          {job.status === 'FAILED' ? (
            <Button
              size="sm"
              variant="secondary"
              loading={retryBusy}
              onClick={onRetry}
            >
              Retry
            </Button>
          ) : null}
        </div>
      </div>
      {pending || job.status === 'READY' ? (
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200">
          <div
            className="h-full rounded-full bg-gradely-blue transition-all"
            style={{ width: `${job.progress}%` }}
          />
        </div>
      ) : null}
      <p className="mt-2 text-xs text-gradely-muted">
        {job.completedEntries} of {job.totalEntries} report
        {job.totalEntries === 1 ? '' : 's'} ready
        {job.excludedCount > 0 ? `, ${job.excludedCount} excluded` : ''}. File{' '}
        {job.fileName} expires {formatDateTime(job.expiresAt)}.
      </p>
      {job.error || error ? (
        <p className="mt-2 text-xs font-semibold text-red-700">
          {job.error ?? error}
        </p>
      ) : null}
    </div>
  )
}

export default function ReportsPage() {
  const { schoolId, school } = useSchool()
  const {
    options,
    selected,
    selectedTermId,
    setSelectedTermId,
    loading: termsLoading,
    error: termsError,
    reload: reloadTerms,
  } = useAcademicTerms(schoolId)

  const [classes, setClasses] = useState<ReportClass[]>([])
  const [classId, setClassId] = useState('')
  const [cards, setCards] = useState<ReportCard[]>([])
  const [refreshTasks, setRefreshTasks] = useState<ReportRefreshTask[]>([])
  const [requestDetail, setRequestDetail] = useState<{
    batch: ReportBatchDetail
    classes: ReportRequestClassSummary[]
  } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [busyCardId, setBusyCardId] = useState<string | null>(null)
  const [plan, setPlan] = useState<ReportCollectionPlan | null>(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)
  const [planRefreshKey, setPlanRefreshKey] = useState(0)
  const [bulkJobs, setBulkJobs] = useState<Record<string, ReportCollectionJob>>(
    {},
  )
  const [bulkJobBusy, setBulkJobBusy] = useState<Record<string, boolean>>({})
  const [bulkJobErrors, setBulkJobErrors] = useState<Record<string, string>>({})
  const [bulkNotice, setBulkNotice] = useState<string | null>(null)
  const [exclusionsOpen, setExclusionsOpen] = useState(false)
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false)
  const [printLocation, setPrintLocation] = useState<'school' | 'external'>(
    'school',
  )

  const scopeClassId = classId || null
  const printJobKey = collectionJobStateKey('BULK_PRINT', scopeClassId)
  const zipJobKey = collectionJobStateKey('BULK_ZIP_DOWNLOAD', scopeClassId)
  const printJob = bulkJobs[printJobKey] ?? null
  const zipJob = bulkJobs[zipJobKey] ?? null
  const printJobPending = collectionJobPending(printJob)
  const zipJobPending = collectionJobPending(zipJob)
  const printJobBusy = Boolean(bulkJobBusy[printJobKey])
  const zipJobBusy = Boolean(bulkJobBusy[zipJobKey])

  useEffect(() => {
    if (!schoolId || !selected) {
      setClasses([])
      setClassId('')
      return
    }

    let cancelled = false

    void (async () => {
      try {
        const response = await listReportClasses(
          schoolId,
          selected.yearId,
          selected.termId,
        )

        if (!cancelled) {
          setClasses(response.classes)
          setClassId((current) =>
            response.classes.some((item) => item.id === current) ? current : '',
          )
        }
      } catch {
        if (!cancelled) setClasses([])
      }
    })()

    return () => {
      cancelled = true
    }
  }, [schoolId, selected])

  useEffect(() => {
    if (!schoolId || !selectedTermId) {
      setPlan(null)
      return
    }

    let cancelled = false

    void (async () => {
      try {
        setPlanLoading(true)
        setPlanError(null)
        const response = await getReportCollectionPlan(schoolId, {
          academicTermId: selectedTermId,
          classId: classId || undefined,
        })
        if (!cancelled) setPlan(response.plan)
      } catch (cause) {
        if (!cancelled) {
          setPlan(null)
          setPlanError(
            cause instanceof Error
              ? cause.message
              : 'Could not check which reports are ready for bulk actions.',
          )
        }
      } finally {
        if (!cancelled) setPlanLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [schoolId, selectedTermId, classId, planRefreshKey])

  // Restore durable bulk jobs persisted for this school/term/scope. A user who
  // leaves the page and returns later reconnects to the same server-side job.
  useEffect(() => {
    if (!schoolId || !selectedTermId) return

    let cancelled = false

    for (const jobType of COLLECTION_JOB_TYPES) {
      const storageKey = collectionJobStorageKey(
        schoolId,
        selectedTermId,
        scopeClassId,
        jobType,
      )
      const storedId = readStoredJobId(storageKey)

      if (!storedId) continue

      void (async () => {
        try {
          const response = await getReportCollectionJob(schoolId, storedId)
          if (cancelled) return

          const job = response.job

          if (
            job.jobType !== jobType ||
            job.academicTermId !== selectedTermId ||
            (job.classId ?? null) !== scopeClassId
          ) {
            writeStoredJobId(storageKey, null)
            return
          }

          setBulkJobs((current) => ({
            ...current,
            [collectionJobStateKey(jobType, scopeClassId)]: job,
          }))
        } catch (cause) {
          if (cancelled) return
          if (
            cause instanceof ApiError &&
            (cause.status === 404 || cause.status === 410)
          ) {
            writeStoredJobId(storageKey, null)
          }
        }
      })()
    }

    return () => {
      cancelled = true
    }
  }, [schoolId, selectedTermId, scopeClassId])

  // Poll only while a durable job for the currently selected scope is active.
  useEffect(() => {
    if (!schoolId || !selectedTermId) return

    const active = [
      { key: printJobKey, job: printJob },
      { key: zipJobKey, job: zipJob },
    ].filter(
      (entry): entry is { key: string; job: ReportCollectionJob } =>
        entry.job !== null && collectionJobPending(entry.job),
    )

    if (active.length === 0) return

    let cancelled = false
    const termId = selectedTermId
    const currentClassId = scopeClassId

    const timer = window.setTimeout(() => {
      void (async () => {
        for (const entry of active) {
          try {
            const response = await getReportCollectionJob(
              schoolId,
              entry.job.id,
            )
            if (cancelled) return
            setBulkJobs((current) =>
              current[entry.key]?.id === entry.job.id
                ? { ...current, [entry.key]: response.job }
                : current,
            )
          } catch (cause) {
            if (cancelled) return
            if (
              cause instanceof ApiError &&
              (cause.status === 404 || cause.status === 410)
            ) {
              writeStoredJobId(
                collectionJobStorageKey(
                  schoolId,
                  termId,
                  currentClassId,
                  entry.job.jobType,
                ),
                null,
              )
              setBulkJobs((current) => {
                const next = { ...current }
                delete next[entry.key]
                return next
              })
              continue
            }
            setBulkJobErrors((current) => ({
              ...current,
              [entry.key]:
                cause instanceof Error
                  ? cause.message
                  : 'Could not check bulk job progress.',
            }))
            // Keep the poll loop alive after a transient status error.
            setBulkJobs((current) =>
              current[entry.key]
                ? { ...current, [entry.key]: { ...current[entry.key] } }
                : current,
            )
          }
        }
      })()
    }, COLLECTION_POLL_INTERVAL_MS)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    schoolId,
    selectedTermId,
    scopeClassId,
    printJobKey,
    zipJobKey,
    printJob,
    zipJob,
  ])

  function storeBulkJob(job: ReportCollectionJob | null, jobType: ReportCollectionJobType) {
    if (!schoolId || !selectedTermId) return
    const classScope = job ? job.classId : scopeClassId
    const key = collectionJobStateKey(jobType, classScope)
    const storageKey = collectionJobStorageKey(
      schoolId,
      job?.academicTermId ?? selectedTermId,
      classScope,
      jobType,
    )

    setBulkJobs((current) => {
      const next = { ...current }
      if (job) {
        next[key] = job
      } else {
        delete next[key]
      }
      return next
    })
    writeStoredJobId(storageKey, job?.id ?? null)
  }

  function currentJobFor(jobType: ReportCollectionJobType) {
    return jobType === 'BULK_PRINT' ? printJob : zipJob
  }

  function currentJobKey(jobType: ReportCollectionJobType) {
    return jobType === 'BULK_PRINT' ? printJobKey : zipJobKey
  }

  function setJobBusy(jobType: ReportCollectionJobType, busy: boolean) {
    const key = currentJobKey(jobType)
    setBulkJobBusy((current) => ({ ...current, [key]: busy }))
  }

  function setJobError(jobType: ReportCollectionJobType, message: string | null) {
    const key = currentJobKey(jobType)
    setBulkJobErrors((current) => {
      const next = { ...current }
      if (message) {
        next[key] = message
      } else {
        delete next[key]
      }
      return next
    })
  }

  function handleJobFailure(
    jobType: ReportCollectionJobType,
    cause: unknown,
    fallback: string,
  ) {
    if (cause instanceof ApiError && cause.status === 401) {
      setError('Your session has expired. Sign in again to continue.')
      return
    }
    setJobError(
      jobType,
      cause instanceof Error ? cause.message : fallback,
    )
  }

  async function refreshBulkJob(
    job: ReportCollectionJob,
  ): Promise<ReportCollectionJob> {
    if (!schoolId) return job
    try {
      const response = await getReportCollectionJob(schoolId, job.id)
      storeBulkJob(response.job, job.jobType)
      return response.job
    } catch {
      return job
    }
  }

  async function fetchJobBundle(job: ReportCollectionJob) {
    if (!schoolId) {
      throw new Error('School workspace is not ready.')
    }

    let current = job

    if (!current.downloadToken) {
      const fresh = await getReportCollectionJob(schoolId, current.id)
      storeBulkJob(fresh.job, current.jobType)
      current = fresh.job

      if (!current.downloadToken) {
        throw new Error('The download link is not ready. Try again shortly.')
      }
    }

    let bundle

    try {
      bundle = await downloadReportCollectionJob(
        schoolId,
        current.id,
        current.downloadToken,
        current.jobType,
      )
    } catch (cause) {
      if (!(cause instanceof ApiError) || cause.status !== 403) {
        throw cause
      }

      // Refresh an expired time-limited download token and retry once.
      const fresh = await getReportCollectionJob(schoolId, current.id)
      storeBulkJob(fresh.job, current.jobType)

      if (!fresh.job.downloadToken) {
        throw cause
      }

      bundle = await downloadReportCollectionJob(
        schoolId,
        fresh.job.id,
        fresh.job.downloadToken,
        current.jobType,
      )
    }

    await refreshBulkJob(current)
    return bundle
  }

  async function createBulkJob(jobType: ReportCollectionJobType) {
    if (!schoolId || !selectedTermId) return

    try {
      setJobBusy(jobType, true)
      setJobError(jobType, null)
      setBulkNotice(null)
      const response = await createReportCollectionJob(schoolId, {
        academicTermId: selectedTermId,
        classId: classId || undefined,
        jobType,
      })
      storeBulkJob(response.job, jobType)

      if (response.job.ready) {
        setBulkNotice(
          jobType === 'BULK_PRINT'
            ? 'The combined PDF is ready. Choose Print Ready Reports to open it.'
            : 'The ZIP archive is ready. Choose Download Ready ZIP to save it.',
        )
        return
      }

      setBulkNotice(
        `${response.job.stage}. You can leave this page and return later; progress is saved for this term and scope.`,
      )
    } catch (cause) {
      handleJobFailure(jobType, cause, 'Could not queue the bulk job.')
    } finally {
      setJobBusy(jobType, false)
    }
  }

  async function retryBulkJob(jobType: ReportCollectionJobType) {
    if (!schoolId) return
    const job = currentJobFor(jobType)
    if (!job || job.status !== 'FAILED') return

    try {
      setJobBusy(jobType, true)
      setJobError(jobType, null)
      setBulkNotice(null)
      const response = await retryReportCollectionJob(schoolId, job.id)
      storeBulkJob(response.job, jobType)
      setBulkNotice(`${response.job.stage}. The job is being prepared again.`)
    } catch (cause) {
      handleJobFailure(jobType, cause, 'Could not retry the bulk job.')
    } finally {
      setJobBusy(jobType, false)
    }
  }

  async function downloadReadyBulkJob(
    job: ReportCollectionJob,
    fileNameOverride?: string,
  ) {
    try {
      setJobBusy(job.jobType, true)
      setJobError(job.jobType, null)
      setBulkNotice(null)
      const bundle = await fetchJobBundle(job)
      downloadBlob(
        bundle.blob,
        fileNameOverride ?? bundle.fileName ?? job.fileName,
      )
      const count = bundle.includedCount ?? job.includedCount
      setBulkNotice(
        job.jobType === 'BULK_PRINT'
          ? `Downloaded ${count} report${count === 1 ? '' : 's'} as one PDF.`
          : `Downloaded ${count} report${count === 1 ? '' : 's'} as a ZIP of individual PDFs.`,
      )
      if (job.jobType === 'BULK_ZIP_DOWNLOAD') {
        setConfirmArchiveOpen(false)
        setPlanRefreshKey((current) => current + 1)
      }
    } catch (cause) {
      setConfirmArchiveOpen(false)
      handleJobFailure(
        job.jobType,
        cause,
        'Could not download the prepared reports.',
      )
    } finally {
      setJobBusy(job.jobType, false)
    }
  }

  async function handlePrintAll() {
    if (!schoolId || !selectedTermId || printJobPending) return
    if (printJobBusy) return

    setJobError('BULK_PRINT', null)
    setBulkNotice(null)

    if (printJob?.status === 'FAILED') {
      await retryBulkJob('BULK_PRINT')
      return
    }

    if (printJob?.ready && printJob.status !== 'EXPIRED') {
      // Open the print tab synchronously in the click gesture; the durable job
      // already prepared the PDF, so only the download/display happens here.
      const printWindow = openPrintWindow()

      try {
        setJobBusy('BULK_PRINT', true)
        const bundle = await fetchJobBundle(printJob)
        const opened = openBlobForPrint(bundle.blob, printWindow)

        if (!opened) {
          setError('Allow pop-ups to open the combined reports for printing.')
          return
        }

        const parts = [
          `Opened ${bundle.includedCount ?? 'all'} report${
            bundle.includedCount === 1 ? '' : 's'
          } in one print view`,
        ]

        if (bundle.excludedCount > 0) {
          parts.push(`${bundle.excludedCount} excluded`)
        }

        setBulkNotice(
          `${parts.join(' · ')}. Each pupil starts on a new page.`,
        )
      } catch (cause) {
        if (printWindow && !printWindow.closed) {
          printWindow.close()
        }
        handleJobFailure(
          'BULK_PRINT',
          cause,
          'Could not open the combined reports for printing.',
        )
      } finally {
        setJobBusy('BULK_PRINT', false)
      }
      return
    }

    await createBulkJob('BULK_PRINT')
  }

  async function handleDownloadAllClick() {
    if (!schoolId || !selectedTermId || zipJobPending) return
    if (zipJobBusy) return

    setJobError('BULK_ZIP_DOWNLOAD', null)
    setBulkNotice(null)

    if (zipJob?.status === 'FAILED') {
      await retryBulkJob('BULK_ZIP_DOWNLOAD')
      return
    }

    if (zipJob?.ready && zipJob.status !== 'EXPIRED') {
      await downloadReadyBulkJob(zipJob)
      return
    }

    setConfirmArchiveOpen(true)
  }

  async function downloadAllReports() {
    if (!schoolId || !selectedTermId || zipJobPending || zipJobBusy) return
    setConfirmArchiveOpen(false)
    await createBulkJob('BULK_ZIP_DOWNLOAD')
  }

  async function handleClassCollection() {
    if (!schoolId || !selected || !classId || printJobPending) return
    if (printJobBusy) return

    setJobError('BULK_PRINT', null)
    setBulkNotice(null)

    if (printJob?.status === 'FAILED') {
      await retryBulkJob('BULK_PRINT')
      return
    }

    if (printJob?.ready && printJob.status !== 'EXPIRED') {
      const className =
        classes.find((item) => item.id === classId)?.name ?? 'class'
      await downloadReadyBulkJob(
        printJob,
        `class-reports-${className.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf`,
      )
      return
    }

    await createBulkJob('BULK_PRINT')
  }

  const loadWorkspace = useCallback(async () => {
    if (!schoolId || !selected) {
      setCards([])
      setRequestDetail(null)
      return
    }

    try {
      setLoading(true)
      const [requestList, cardList, refreshList] = await Promise.all([
        listReportRequests(schoolId, selected.termId),
        listReportCards(schoolId, {
          academicTermId: selected.termId,
          classId: classId || undefined,
          releasedOnly: true,
        }),
        listReportRefreshTasks(schoolId, {
          academicTermId: selected.termId,
        }).catch(() => ({ tasks: [] as ReportRefreshTask[] })),
      ])

      setCards(cardList.cards)
      setRefreshTasks(refreshList.tasks)

      const current = activeRequest(requestList.requests)

      if (current) {
        const detail = await getReportRequest(schoolId, current.id)
        setRequestDetail(detail)
      } else {
        setRequestDetail(null)
      }

      setError(null)
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not load the reports workspace.',
      )
    } finally {
      setLoading(false)
    }
  }, [schoolId, selected, classId])

  useEffect(() => {
    void loadWorkspace()
  }, [loadWorkspace])

  // Only the newest persisted task per report card describes its current
  // refresh state; older failed/awaiting rows are historical audit entries.
  const latestRefreshByCard = new Map<string, ReportRefreshTask>()

  for (const task of refreshTasks) {
    if (!latestRefreshByCard.has(task.reportCardId)) {
      latestRefreshByCard.set(task.reportCardId, task)
    }
  }

  const latestRefreshTasks = [...latestRefreshByCard.values()]
  const hasActiveRefresh = latestRefreshTasks.some(refreshIsActive)

  useEffect(() => {
    if (!schoolId || !selectedTermId || !hasActiveRefresh) {
      return
    }

    let cancelled = false

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await listReportRefreshTasks(schoolId, {
            academicTermId: selectedTermId,
          })
          if (cancelled) return
          setRefreshTasks(response.tasks)
          const stillActive = response.tasks.some(refreshIsActive)
          if (!stillActive) {
            setPlanRefreshKey((current) => current + 1)
            await loadWorkspace()
          }
        } catch {
          // Transient poll failure: the next persisted check retries.
        }
      })()
    }, 4000)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [schoolId, selectedTermId, hasActiveRefresh, refreshTasks, loadWorkspace])

  const refreshByCard = latestRefreshByCard
  const activeRefreshCount = latestRefreshTasks.filter((task) =>
    ['QUEUED', 'PROCESSING'].includes(refreshTaskState(task)),
  ).length
  const awaitingAcceptanceCount = latestRefreshTasks.filter(
    (task) => refreshTaskState(task) === 'AWAITING_ACCEPTANCE',
  ).length
  const retryScheduledCount = latestRefreshTasks.filter(
    (task) => refreshTaskState(task) === 'RETRY_SCHEDULED',
  ).length
  const failedRefreshCount = latestRefreshTasks.filter(
    (task) => refreshTaskState(task) === 'FAILED',
  ).length

  const currentRequest = requestDetail?.batch ?? null
  // Requests created from accepted results are auto-approved for generation.
  // They still wait for the platform until every report has been produced, so
  // the school must see the "awaiting platform generation" notice for APPROVED
  // requests that have not generated anything yet. Legacy requests queued for
  // platform review are covered as well.
  const awaitingGeneration =
    currentRequest?.releaseStatus === 'PENDING_PLATFORM_REVIEW' ||
    (currentRequest?.releaseStatus === 'APPROVED' &&
      currentRequest.generatedCount === 0 &&
      currentRequest.failedCount === 0)
  const requestInFlight =
    currentRequest?.releaseStatus === 'PENDING_PLATFORM_REVIEW' ||
    currentRequest?.releaseStatus === 'APPROVED'
  const canRequest =
    Boolean(selected) && !requestInFlight && !submitting && !loading

  async function requestReports() {
    if (!schoolId || !selected) return

    try {
      setSubmitting(true)
      setError(null)
      setNotice(null)
      const result = await submitReportRequest(schoolId, {
        academicYearId: selected.yearId,
        academicTermId: selected.termId,
      })
      setNotice(
        `Report request submitted for ${result.classes.length} class${
          result.classes.length === 1 ? '' : 'es'
        }. The Wise Grade platform will generate the reports.`,
      )
      await loadWorkspace()
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not submit the report request.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  async function downloadCard(card: ReportCard) {
    if (!schoolId) return

    try {
      setBusyCardId(card.id)
      setError(null)
      const blob = await fetchStoredReportPdf(
        schoolId,
        card.id,
        card.currentVersion,
      )
      downloadBlob(
        blob,
        `${card.admissionNumber}-v${card.currentVersion}.pdf`,
      )
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not download the report PDF.',
      )
    } finally {
      setBusyCardId(null)
    }
  }

  async function printCard(card: ReportCard) {
    if (!schoolId) return

    try {
      setBusyCardId(card.id)
      setError(null)
      const blob = await fetchStoredReportPdf(
        schoolId,
        card.id,
        card.currentVersion,
      )
      const opened = openBlobForPrint(blob)

      if (!opened) {
        setError('Allow pop-ups to open the report for printing.')
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not open the report for printing.',
      )
    } finally {
      setBusyCardId(null)
    }
  }

  const headerActions = (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => {
        void loadWorkspace()
        void reloadTerms()
        setPlanRefreshKey((current) => current + 1)
      }}
      loading={loading || termsLoading}
    >
      <RefreshCw aria-hidden="true" className="size-4" />
      Refresh
    </Button>
  )

  const classSummaries = requestDetail?.classes ?? []
  const selectedClassName = classes.find((item) => item.id === classId)?.name
  const collectionScopeLabel = classId
    ? (selectedClassName ?? 'the selected class')
    : (selected?.label ?? 'this term')
  const bulkReady = Boolean(plan && plan.included.length > 0) && !planLoading
  const classCollectionBusy = printJobPending || printJobBusy
  const printButtonLabel = printJobPending
    ? (printJob?.stage ?? 'Preparing print job')
    : printJob?.status === 'FAILED'
      ? 'Retry Print All'
      : printJob?.ready
        ? 'Print Ready Reports'
        : 'Print All Reports'
  const downloadButtonLabel = zipJobPending
    ? (zipJob?.stage ?? 'Preparing archive')
    : zipJob?.status === 'FAILED'
      ? 'Retry Download All'
      : zipJob?.ready
        ? 'Download Ready ZIP'
        : 'Download All Reports'

  return (
    <div className="space-y-6">
      <PageHeader
        title="Term reports"
        description="Submit one report request for the term once the school administrator has accepted the results. The Wise Grade platform generates every eligible class and the completed reports become available to this school."
        actions={headerActions}
      />

      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Academic term"
            value={selectedTermId}
            onChange={(event) => setSelectedTermId(event.target.value)}
            disabled={termsLoading || options.length === 0}
          >
            {options.length === 0 ? (
              <option value="">No terms available</option>
            ) : null}
            {options.map((option) => (
              <option key={option.termId} value={option.termId}>
                {option.label}
              </option>
            ))}
          </SelectField>

          <SelectField
            label="Class filter"
            value={classId}
            onChange={(event) => setClassId(event.target.value)}
            hint="Filter the available report cards below. Selecting a class also enables a printable class collection."
          >
            <option value="">All classes</option>
            {classes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </SelectField>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
          <div>
            <p className="text-sm font-bold text-gradely-text">
              Term report request
            </p>
            <p className="mt-0.5 text-xs text-gradely-muted">
              {selected
                ? `One request covers every eligible class in ${selected.label}.`
                : 'Select an academic term to request reports.'}
            </p>
          </div>
          <Button
            onClick={() => void requestReports()}
            loading={submitting}
            disabled={!canRequest}
          >
            <Send aria-hidden="true" className="size-4" />
            {currentRequest?.releaseStatus === 'RETURNED'
              ? 'Resubmit request'
              : 'Request term reports'}
          </Button>
        </div>
      </Panel>

      {termsError ? (
        <ErrorNotice message={termsError} onRetry={() => void reloadTerms()} />
      ) : null}

      {error ? (
        <ErrorNotice message={error} onRetry={() => void loadWorkspace()} />
      ) : null}

      {notice ? (
        <div
          role="status"
          className="rounded-2xl border border-gradely-green/30 bg-gradely-green/10 p-4 text-sm font-semibold text-[#137026]"
        >
          {notice}
        </div>
      ) : null}

      {currentRequest ? (
        <Panel>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-gradely-text">
                  Request status
                </h2>
                <Badge tone={releaseTone(currentRequest.releaseStatus)}>
                  {RELEASE_STATUS_SHORT_LABELS[currentRequest.releaseStatus]}
                </Badge>
                <Badge tone={batchTone(currentRequest.status)}>
                  {BATCH_STATUS_LABELS[currentRequest.status]}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-gradely-muted">
                {currentRequest.submittedAt
                  ? `Submitted ${formatDateTime(currentRequest.submittedAt)}`
                  : 'Not submitted'}
                {currentRequest.reviewedAt
                  ? ` · Reviewed ${formatDateTime(currentRequest.reviewedAt)}`
                  : ''}
                {currentRequest.releasedAt
                  ? ` · Released ${formatDateTime(currentRequest.releasedAt)}`
                  : ''}
              </p>
            </div>
            <div className="text-right text-xs text-gradely-muted">
              <p>
                {currentRequest.generatedCount} generated ·{' '}
                {currentRequest.failedCount} failed
              </p>
              <p>{currentRequest.requestedPupilCount} pupils requested</p>
            </div>
          </div>

          {awaitingGeneration ? (
            <p className="mt-4 rounded-xl bg-gradely-blue/5 px-4 py-3 text-sm font-semibold text-gradely-navy">
              Awaiting platform generation. No report PDFs are available until
              the platform generates them.
            </p>
          ) : null}

          {currentRequest.releaseStatus === 'RETURNED' ? (
            <div className="mt-4 rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 p-4">
              <p className="flex items-center gap-2 text-sm font-bold text-[#6b4a00]">
                <XCircle aria-hidden="true" className="size-4" />
                Request returned earlier
              </p>
              <p className="mt-1 text-sm leading-relaxed text-[#7a5400]">
                {currentRequest.returnedReason ??
                  'No reason was recorded. Contact the platform administrator.'}
              </p>
            </div>
          ) : null}

          {currentRequest.releaseStatus === 'APPROVED' &&
          currentRequest.failedCount > 0 ? (
            <div className="mt-4 rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 p-4">
              <p className="flex items-center gap-2 text-sm font-bold text-[#6b4a00]">
                <XCircle aria-hidden="true" className="size-4" />
                Some reports need a platform retry
              </p>
              <p className="mt-1 text-sm leading-relaxed text-[#7a5400]">
                {currentRequest.failedCount} report
                {currentRequest.failedCount === 1 ? '' : 's'} could not be
                generated. The platform administrator can retry the failed
                pupils without regenerating the successful reports.
              </p>
            </div>
          ) : null}

          {currentRequest.releaseStatus === 'RELEASED' ? (
            <p className="mt-4 flex items-center gap-2 rounded-xl bg-gradely-green/10 px-4 py-3 text-sm font-semibold text-[#137026]">
              <CheckCircle2 aria-hidden="true" className="size-4" />
              Reports are ready. You can preview, print and download them below.
            </p>
          ) : null}

          {classSummaries.length > 0 ? (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-gradely-muted">
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Class
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Pupils
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Eligible
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Accepted results
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Generated
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Failed
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {classSummaries.map((item) => (
                    <tr
                      key={item.classId}
                      className="border-b border-slate-100 last:border-0"
                    >
                      <td className="px-4 py-2 font-semibold text-gradely-text">
                        {item.className}
                      </td>
                      <td className="px-4 py-2 text-gradely-text">
                        {item.pupilCount}
                      </td>
                      <td className="px-4 py-2 text-gradely-text">
                        {item.eligiblePupilCount}
                      </td>
                      <td className="px-4 py-2 text-gradely-text">
                        {item.acceptedResultCount}
                      </td>
                      <td className="px-4 py-2 text-gradely-text">
                        {item.generatedCount}
                      </td>
                      <td className="px-4 py-2 text-gradely-text">
                        {item.failedCount}
                      </td>
                      <td className="px-4 py-2">
                        <Badge tone={classStatusTone(item.status)}>
                          {CLASS_STATUS_LABELS[item.status]}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Panel>
      ) : (
        <EmptyState
          icon={Send}
          title="No report request for this term"
          description="Submit one term-wide request when the school administrator has accepted the academic results. The platform then generates the reports for every eligible class."
        />
      )}

      <Panel>
        <fieldset>
          <legend className="text-base font-bold text-gradely-text">
            Where will these reports be printed?
          </legend>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-gradely-muted">
            Choose how the released reports for{' '}
            {selected?.label ?? 'this term'} should be handled. Printing at
            school keeps the existing print and download actions. Using an
            external printer creates a temporary, revocable access code for a
            trusted print shop.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label
              className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${
                printLocation === 'school'
                  ? 'border-gradely-navy/40 bg-gradely-blue/5'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <input
                type="radio"
                name="print-location"
                value="school"
                checked={printLocation === 'school'}
                onChange={() => setPrintLocation('school')}
                className="mt-1 size-4 accent-gradely-navy"
              />
              <span>
                <span className="flex items-center gap-2 text-sm font-bold text-gradely-text">
                  <Printer aria-hidden="true" className="size-4" />
                  Print at School
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-gradely-muted">
                  Print or download the reports here, signed in as a school
                  administrator.
                </span>
              </span>
            </label>
            <label
              className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${
                printLocation === 'external'
                  ? 'border-gradely-navy/40 bg-gradely-blue/5'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <input
                type="radio"
                name="print-location"
                value="external"
                checked={printLocation === 'external'}
                onChange={() => setPrintLocation('external')}
                className="mt-1 size-4 accent-gradely-navy"
              />
              <span>
                <span className="flex items-center gap-2 text-sm font-bold text-gradely-text">
                  <FileText aria-hidden="true" className="size-4" />
                  Use an External Printer
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-gradely-muted">
                  Share a one-time access code with a print shop. It can be
                  revoked at any time and expires automatically.
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      </Panel>

      {printLocation === 'external' && schoolId && selected ? (
        <ExternalPrinterPanel
          schoolId={schoolId}
          schoolName={school?.name ?? 'your school'}
          academicYearId={selected.yearId}
          academicTermId={selected.termId}
          termLabel={selected.label}
          readyCount={plan?.included.length ?? 0}
          excludedCount={plan?.excluded.length ?? 0}
        />
      ) : null}

      <Panel className="overflow-hidden p-0 sm:p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-bold text-gradely-text">
              Generated reports
            </h2>
            <p className="mt-0.5 text-xs text-gradely-muted">
              {cards.length} report card{cards.length === 1 ? '' : 's'} ·
              preview, print or download once generated
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info">
              <ListChecks aria-hidden="true" className="mr-1 size-3.5" />
              {cards.reduce((sum, card) => sum + card.versionCount, 0)} versions
            </Badge>
            <Button
              size="sm"
              variant="secondary"
              disabled={!classId || printJobPending || cards.length === 0}
              loading={classCollectionBusy}
              onClick={() => void handleClassCollection()}
            >
              <Download aria-hidden="true" className="size-4" />
              {printJobPending
                ? (printJob?.stage ?? 'Preparing class collection')
                : printJob?.status === 'FAILED'
                  ? 'Retry class collection'
                  : 'Download class collection'}
            </Button>
          </div>
        </div>

        {activeRefreshCount > 0 ||
        awaitingAcceptanceCount > 0 ||
        retryScheduledCount > 0 ||
        failedRefreshCount > 0 ? (
          <div
            role="status"
            aria-live="polite"
            className="border-b border-gradely-gold/30 bg-gradely-gold/10 px-5 py-3 text-xs text-[#7a5400]"
          >
            {activeRefreshCount > 0
              ? `${activeRefreshCount} released report${
                  activeRefreshCount === 1 ? '' : 's'
                } updated in the school or assessment records and ${
                  activeRefreshCount === 1 ? 'is' : 'are'
                } being regenerated in the background. The latest released version is shown until the verified replacement is ready.`
              : null}
            {activeRefreshCount > 0 &&
            (awaitingAcceptanceCount > 0 ||
              retryScheduledCount > 0 ||
              failedRefreshCount > 0)
              ? ' '
              : null}
            {awaitingAcceptanceCount > 0
              ? `${awaitingAcceptanceCount} report${
                  awaitingAcceptanceCount === 1 ? '' : 's'
                } awaiting School Admin academic acceptance before the final report can be replaced.`
              : null}
            {awaitingAcceptanceCount > 0 &&
            (retryScheduledCount > 0 || failedRefreshCount > 0)
              ? ' '
              : null}
            {retryScheduledCount > 0
              ? `${retryScheduledCount} stale report refresh${
                  retryScheduledCount === 1 ? '' : 'es'
                } scheduled to retry automatically; the previous released report is preserved until a verified replacement is ready.`
              : null}
            {retryScheduledCount > 0 && failedRefreshCount > 0 ? ' ' : null}
            {failedRefreshCount > 0
              ? `${failedRefreshCount} stale report refresh${
                  failedRefreshCount === 1 ? '' : 'es'
                } failed permanently; the previous released report is preserved and the failure needs attention.`
              : null}
          </div>
        ) : null}

        {printLocation === 'school' ? (
          <div className="border-b border-slate-200 bg-gradely-blue/5 px-4 py-4 sm:px-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-bold text-gradely-text">
                Bulk report actions
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-gradely-muted">
                {selected
                  ? `${classId ? 'Selected class' : 'Whole school'} · ${selected.label}`
                  : 'Select an academic term to print or download every released report.'}
                {planLoading
                  ? ' · Checking released reports…'
                  : plan
                    ? ` · ${plan.included.length} ready · ${plan.excluded.length} excluded`
                    : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => void handlePrintAll()}
                loading={printJobBusy || printJobPending}
                disabled={!bulkReady || printJobPending}
              >
                <Printer aria-hidden="true" className="size-4" />
                {printButtonLabel}
              </Button>
              <Button
                variant="secondary"
                onClick={() => void handleDownloadAllClick()}
                loading={zipJobBusy || zipJobPending}
                disabled={!bulkReady || zipJobPending}
              >
                <Download aria-hidden="true" className="size-4" />
                {downloadButtonLabel}
              </Button>
            </div>
          </div>

          {printJob ? (
            <CollectionJobStatus
              title={`Combined print PDF${classId ? ` · ${collectionScopeLabel}` : ''}`}
              job={printJob}
              error={bulkJobErrors[printJobKey]}
              retryBusy={printJobBusy}
              onRetry={() => void retryBulkJob('BULK_PRINT')}
            />
          ) : null}

          {zipJob ? (
            <CollectionJobStatus
              title={`ZIP archive${classId ? ` · ${collectionScopeLabel}` : ''}`}
              job={zipJob}
              error={bulkJobErrors[zipJobKey]}
              retryBusy={zipJobBusy}
              onRetry={() => void retryBulkJob('BULK_ZIP_DOWNLOAD')}
            />
          ) : null}

          {planError ? (
            <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {planError}
            </p>
          ) : null}

          {plan && plan.excluded.length > 0 ? (
            <div className="mt-3 rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 p-3">
              <button
                type="button"
                onClick={() => setExclusionsOpen((current) => !current)}
                aria-expanded={exclusionsOpen}
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2 text-sm font-semibold text-[#7a5400]">
                  <AlertTriangle aria-hidden="true" className="size-4" />
                  {plan.excluded.length} report
                  {plan.excluded.length === 1 ? '' : 's'} will be excluded
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={`size-4 shrink-0 text-[#7a5400] transition-transform ${
                    exclusionsOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {exclusionsOpen ? (
                <ul className="mt-2 space-y-1 text-xs text-[#7a5400]">
                  {plan.excluded.map((item) => (
                    <li key={item.reportCardId}>
                      <span className="font-semibold">{item.pupilName}</span>{' '}
                      ({item.admissionNumber}, {item.className}): {item.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {bulkNotice ? (
            <p
              role="status"
              className="mt-3 rounded-xl border border-gradely-green/30 bg-gradely-green/10 px-3 py-2 text-sm font-medium text-[#137026]"
            >
              {bulkNotice}
            </p>
          ) : null}
          </div>
        ) : null}

        {loading || termsLoading ? (
          <div className="p-5">
            <LoadingPanel label="Loading generated reports…" />
          </div>
        ) : cards.length === 0 ? (
          <div className="p-5">
            <EmptyState
              icon={FileText}
              title="No generated reports yet"
              description="Report cards appear here after the platform has generated them for this term."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-gradely-muted">
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Pupil
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Admission no.
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Class
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Version
                  </th>
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Updated
                  </th>
                  <th scope="col" className="px-5 py-3 text-right font-semibold">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {cards.map((card) => (
                  <tr
                    key={card.id}
                    className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70"
                  >
                    <td className="px-5 py-3">
                      <p className="font-semibold text-gradely-text">
                        {card.pupilName}
                      </p>
                      <p className="text-xs text-gradely-muted">
                        {card.versionCount} saved version
                        {card.versionCount === 1 ? '' : 's'}
                      </p>
                      {(() => {
                        const task = refreshByCard.get(card.id)
                        if (!task) return null
                        const state = refreshTaskState(task)
                        if (state === 'QUEUED' || state === 'PROCESSING') {
                          return (
                            <span className="mt-1 inline-flex rounded-full bg-gradely-blue/10 px-2 py-0.5 text-[11px] font-semibold text-gradely-navy">
                              {state === 'PROCESSING'
                                ? 'Regenerating latest version'
                                : 'Regeneration queued'}
                            </span>
                          )
                        }
                        if (state === 'AWAITING_ACCEPTANCE') {
                          return (
                            <span className="mt-1 inline-flex rounded-full bg-gradely-gold/20 px-2 py-0.5 text-[11px] font-semibold text-[#7a5400]">
                              Awaiting academic acceptance
                            </span>
                          )
                        }
                        if (state === 'RETRY_SCHEDULED') {
                          return (
                            <span className="mt-1 inline-flex rounded-full bg-gradely-gold/20 px-2 py-0.5 text-[11px] font-semibold text-[#7a5400]">
                              Retry scheduled
                              {task.nextAttemptAt
                                ? ` for ${formatDateTime(task.nextAttemptAt)}`
                                : ''}
                            </span>
                          )
                        }
                        if (state === 'FAILED') {
                          return (
                            <span className="mt-1 inline-flex rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                              Refresh failed permanently · previous version kept
                            </span>
                          )
                        }
                        return null
                      })()}
                    </td>
                    <td className="px-5 py-3 font-mono text-xs whitespace-nowrap text-gradely-muted">
                      {card.admissionNumber}
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap text-gradely-text">
                      {card.className}
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <Badge tone="info">v{card.currentVersion}</Badge>
                    </td>
                    <td className="px-5 py-3 text-xs whitespace-nowrap text-gradely-muted">
                      {formatDateTime(card.updatedAt)}
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                        <Link
                          to={`/dashboard/reports/cards/${card.id}`}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-navy hover:bg-gradely-navy/5"
                        >
                          <Eye aria-hidden="true" className="size-4" />
                          Preview
                        </Link>
                        <button
                          type="button"
                          onClick={() => void printCard(card)}
                          disabled={busyCardId === card.id}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-navy hover:bg-gradely-navy/5 disabled:opacity-60"
                        >
                          <Printer aria-hidden="true" className="size-4" />
                          Print
                        </button>
                        <button
                          type="button"
                          onClick={() => void downloadCard(card)}
                          disabled={busyCardId === card.id}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gradely-navy hover:bg-gradely-navy/5 disabled:opacity-60"
                        >
                          <Download aria-hidden="true" className="size-4" />
                          Download
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <ConfirmDialog
        open={confirmArchiveOpen}
        title="Download all reports as a ZIP?"
        description={
          plan
            ? `${plan.included.length} report PDF${
                plan.included.length === 1 ? '' : 's'
              } for ${collectionScopeLabel} will be packaged into one ZIP. Each file is named with the pupil name and admission number.${
                plan.excluded.length > 0
                  ? ` ${plan.excluded.length} report${
                      plan.excluded.length === 1 ? '' : 's'
                    } will be excluded because no released version is available.`
                  : ''
              }`
            : 'No released reports are available for the selected scope.'
        }
        confirmLabel="Queue ZIP job"
        busy={zipJobBusy}
        onConfirm={() => void downloadAllReports()}
        onCancel={() => setConfirmArchiveOpen(false)}
      />
    </div>
  )
}
