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
import {
  downloadBlob,
  openBlobForPrint,
  openPrintWindow,
} from '../../lib/download'
import { formatDateTime } from '../../lib/format'
import { useSchool } from '../../schools/use-school'
import {
  fetchClassCollection,
  fetchReportCollectionArchive,
  fetchReportCollectionPrint,
  fetchStoredReportPdf,
  getReportCollectionPlan,
  getReportRequest,
  listReportCards,
  listReportClasses,
  listReportRequests,
  listReportRefreshTasks,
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
  ReportCollectionPlan,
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
  const [collectionBusy, setCollectionBusy] = useState(false)
  const [plan, setPlan] = useState<ReportCollectionPlan | null>(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)
  const [planRefreshKey, setPlanRefreshKey] = useState(0)
  const [bulkPrintBusy, setBulkPrintBusy] = useState(false)
  const [bulkDownloadBusy, setBulkDownloadBusy] = useState(false)
  const [bulkNotice, setBulkNotice] = useState<string | null>(null)
  const [exclusionsOpen, setExclusionsOpen] = useState(false)
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false)
  const [printLocation, setPrintLocation] = useState<'school' | 'external'>(
    'school',
  )

  useEffect(() => {
    if (!schoolId || !selected) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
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
      // eslint-disable-next-line react-hooks/set-state-in-effect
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
    // eslint-disable-next-line react-hooks/set-state-in-effect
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
  const hasActiveRefresh = latestRefreshTasks.some((task) =>
    ['PENDING', 'QUEUED', 'RUNNING'].includes(task.status),
  )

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
          const stillActive = response.tasks.some((task) =>
            ['PENDING', 'QUEUED', 'RUNNING'].includes(task.status),
          )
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
    ['PENDING', 'QUEUED', 'RUNNING'].includes(task.status),
  ).length
  const awaitingAcceptanceCount = latestRefreshTasks.filter((task) =>
    (task.error ?? '').startsWith('AWAITING_ACCEPTANCE'),
  ).length
  const failedRefreshCount = latestRefreshTasks.filter(
    (task) =>
      task.status === 'FAILED' &&
      !(task.error ?? '').startsWith('AWAITING_ACCEPTANCE'),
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

  async function downloadCollection() {
    if (!schoolId || !selected || !classId) return

    try {
      setCollectionBusy(true)
      setError(null)
      const blob = await fetchClassCollection(
        schoolId,
        classId,
        selected.termId,
      )
      const className =
        classes.find((item) => item.id === classId)?.name ?? 'class'
      downloadBlob(
        blob,
        `class-reports-${className.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf`,
      )
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not download the class report collection.',
      )
    } finally {
      setCollectionBusy(false)
    }
  }

  async function printAllReports() {
    if (!schoolId || !selectedTermId) return

    // Open the print tab synchronously in the click gesture; the combined PDF
    // is fetched afterwards and loaded into that tab. Opening after the await
    // is blocked by popup blockers in most browsers.
    const printWindow = openPrintWindow()

    try {
      setBulkPrintBusy(true)
      setError(null)
      setBulkNotice(null)
      const bundle = await fetchReportCollectionPrint(schoolId, {
        academicTermId: selectedTermId,
        classId: classId || undefined,
      })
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

      setBulkNotice(`${parts.join(' · ')}. Each pupil starts on a new page.`)
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not prepare the combined reports for printing.',
      )
    } finally {
      setBulkPrintBusy(false)
    }
  }

  async function downloadAllReports() {
    if (!schoolId || !selectedTermId) return

    try {
      setBulkDownloadBusy(true)
      setError(null)
      setBulkNotice(null)
      const bundle = await fetchReportCollectionArchive(schoolId, {
        academicTermId: selectedTermId,
        classId: classId || undefined,
      })
      downloadBlob(bundle.blob, bundle.fileName ?? 'reports.zip')

      const parts = [
        `${bundle.includedCount ?? 'All'} report${
          bundle.includedCount === 1 ? '' : 's'
        } downloaded as individual PDFs`,
      ]

      if (bundle.excludedCount > 0) {
        parts.push(
          `${bundle.excludedCount} excluded${
            bundle.excluded.length > 0
              ? `: ${bundle.excluded.slice(0, 5).join('; ')}${
                  bundle.excluded.length > 5 ? '…' : ''
                }`
              : ''
          }`,
        )
      }

      setBulkNotice(`${parts.join(' · ')}.`)
      setConfirmArchiveOpen(false)
      setPlanRefreshKey((current) => current + 1)
    } catch (cause) {
      setConfirmArchiveOpen(false)
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not prepare the report archive.',
      )
    } finally {
      setBulkDownloadBusy(false)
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
              disabled={!classId || collectionBusy || cards.length === 0}
              loading={collectionBusy}
              onClick={() => void downloadCollection()}
            >
              <Download aria-hidden="true" className="size-4" />
              Download class collection
            </Button>
          </div>
        </div>

        {activeRefreshCount > 0 ||
        awaitingAcceptanceCount > 0 ||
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
            (awaitingAcceptanceCount > 0 || failedRefreshCount > 0)
              ? ' '
              : null}
            {awaitingAcceptanceCount > 0
              ? `${awaitingAcceptanceCount} report${
                  awaitingAcceptanceCount === 1 ? '' : 's'
                } awaiting School Admin academic acceptance before the final report can be replaced.`
              : null}
            {awaitingAcceptanceCount > 0 && failedRefreshCount > 0 ? ' ' : null}
            {failedRefreshCount > 0
              ? `${failedRefreshCount} stale report refresh${
                  failedRefreshCount === 1 ? '' : 'es'
                } failed; the previous released report is preserved and retry is automatic.`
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
                onClick={() => void printAllReports()}
                loading={bulkPrintBusy}
                disabled={!bulkReady}
              >
                <Printer aria-hidden="true" className="size-4" />
                Print All Reports
              </Button>
              <Button
                variant="secondary"
                onClick={() => setConfirmArchiveOpen(true)}
                disabled={!bulkReady || bulkDownloadBusy}
              >
                <Download aria-hidden="true" className="size-4" />
                Download All Reports
              </Button>
            </div>
          </div>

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
                        if (
                          ['PENDING', 'QUEUED', 'RUNNING'].includes(task.status)
                        ) {
                          return (
                            <span className="mt-1 inline-flex rounded-full bg-gradely-blue/10 px-2 py-0.5 text-[11px] font-semibold text-gradely-navy">
                              Regenerating latest version
                            </span>
                          )
                        }
                        if (
                          task.status === 'FAILED' &&
                          (task.error ?? '').startsWith('AWAITING_ACCEPTANCE')
                        ) {
                          return (
                            <span className="mt-1 inline-flex rounded-full bg-gradely-gold/20 px-2 py-0.5 text-[11px] font-semibold text-[#7a5400]">
                              Awaiting acceptance
                            </span>
                          )
                        }
                        if (task.status === 'FAILED') {
                          return (
                            <span className="mt-1 inline-flex rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                              Refresh failed · previous version kept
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
        confirmLabel="Download ZIP"
        busy={bulkDownloadBusy}
        onConfirm={() => void downloadAllReports()}
        onCancel={() => setConfirmArchiveOpen(false)}
      />
    </div>
  )
}
