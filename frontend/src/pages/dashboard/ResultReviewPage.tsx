import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Users,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  AccessDenied,
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  PageHeader,
  Panel,
  SelectField,
  TextareaField,
} from '../../components/ui'
import {
  bulkAcceptComplete,
  getAssessmentCompletion,
  getScoreEntry,
  getSubmission,
  listSubmissionHistory,
  listSubmissionReviews,
  previewBulkAccept,
  reviewSubmission,
} from '../../assessment/api'
import {
  SUBMISSION_STATUS_LABELS,
  formatScore,
  pupilName,
  submissionTone,
} from '../../assessment/helpers'
import { printableScore } from '../../assessment/register'
import type {
  AssessmentCompletionOverview,
  BulkAcceptPreview,
  CompletionClass,
  CompletionSubject,
  ResultAuditEntry,
  ResultReview,
  ResultReviewDecision,
  ResultSubmission,
  ResultSubmissionStatus,
  ScoreEntryView,
} from '../../assessment/types'
import { formatDateTime, statusLabel } from '../../lib/format'
import { notifyRankingsChanged } from '../../rankings/refresh-signal'
import { useAcademicTerms } from '../../reports/use-academic-terms'
import { useSchool } from '../../schools/use-school'

const REVIEW_DECISION_LABELS: Record<ResultReviewDecision, string> = {
  ACCEPTED: 'Accepted',
  RETURNED_FOR_CORRECTION: 'Returned for correction',
}

type ReviewFilter =
  | 'ALL'
  | 'PENDING'
  | 'ACCEPTED'
  | 'RETURNED'
  | 'INCOMPLETE'
  | 'NO_SUBMISSION'

type SubjectState = {
  key: string
  label: string
  tone: 'neutral' | 'success' | 'warning' | 'info'
}

function subjectState(subject: CompletionSubject): SubjectState {
  const complete =
    subject.totalComponents > 0 &&
    subject.completedComponents >= subject.totalComponents

  if (!subject.submission) {
    return { key: 'NO_SUBMISSION', label: 'No submission', tone: 'neutral' }
  }

  if (!complete || subject.incompletePupils > 0) {
    return { key: 'INCOMPLETE', label: 'Incomplete', tone: 'warning' }
  }

  switch (subject.submission.status) {
    case 'SUBMITTED':
      return { key: 'PENDING', label: 'Pending review', tone: 'info' }
    case 'ACCEPTED':
      return { key: 'ACCEPTED', label: 'Accepted', tone: 'success' }
    case 'RETURNED_FOR_CORRECTION':
      return { key: 'RETURNED', label: 'Returned', tone: 'warning' }
    default:
      return { key: 'DRAFT', label: 'Draft', tone: 'neutral' }
  }
}

function matchesFilter(subject: CompletionSubject, filter: ReviewFilter): boolean {
  if (filter === 'ALL') return true
  const state = subjectState(subject)
  if (filter === 'PENDING') return state.key === 'PENDING'
  if (filter === 'ACCEPTED') return state.key === 'ACCEPTED'
  if (filter === 'RETURNED') return state.key === 'RETURNED'
  if (filter === 'INCOMPLETE') return state.key === 'INCOMPLETE'
  return state.key === 'NO_SUBMISSION'
}

function percentage(completed: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((completed * 1000) / total) / 10
}

function MiniBar({ value }: { value: number }) {
  const safe = Math.min(100, Math.max(0, value))

  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(safe)}
      className="block h-1.5 w-full overflow-hidden rounded-full bg-slate-200"
    >
      <span
        className={`block h-full ${
          safe >= 100 ? 'bg-gradely-green' : 'bg-gradely-blue'
        }`}
        style={{ width: `${safe}%` }}
      />
    </span>
  )
}

function SummaryCard({
  label,
  value,
  icon: Icon,
  tone = 'neutral',
}: {
  label: string
  value: number | string
  icon: typeof Users
  tone?: 'neutral' | 'success' | 'warning' | 'info'
}) {
  const tones = {
    neutral: 'bg-slate-100 text-slate-700',
    success: 'bg-gradely-green/10 text-[#137026]',
    warning: 'bg-gradely-gold/15 text-[#7a5400]',
    info: 'bg-gradely-blue/10 text-gradely-navy',
  }

  return (
    <div className="flex items-start justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="min-w-0">
        <p className="truncate text-[0.65rem] font-bold tracking-wide text-gradely-muted uppercase">
          {label}
        </p>
        <p className="mt-1 text-2xl font-extrabold tabular-nums text-gradely-navy">
          {value}
        </p>
      </div>
      <span className={`shrink-0 rounded-lg p-2 ${tones[tone]}`}>
        <Icon aria-hidden="true" className="size-4" />
      </span>
    </div>
  )
}

interface DrawerTarget {
  classId: string
  className: string
  subjectId: string
  subjectName: string
}

export default function ResultReviewPage() {
  const { schoolId, isAdmin } = useSchool()
  const [searchParams] = useSearchParams()
  const submissionId = searchParams.get('submissionId') ?? ''
  const classIdParam = searchParams.get('classId') ?? ''

  const {
    options: termOptions,
    selectedTermId,
    setSelectedTermId,
    loading: termsLoading,
  } = useAcademicTerms(schoolId)

  const [overview, setOverview] = useState<AssessmentCompletionOverview | null>(
    null,
  )
  const [overviewLoading, setOverviewLoading] = useState(true)
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [preview, setPreview] = useState<BulkAcceptPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<ReviewFilter>('ALL')
  const [expanded, setExpanded] = useState<string[]>([])
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [success, setSuccess] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  const [drawerTarget, setDrawerTarget] = useState<DrawerTarget | null>(null)
  const [drawerView, setDrawerView] = useState<ScoreEntryView | null>(null)
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [drawerError, setDrawerError] = useState<string | null>(null)

  // Individual submission review (the established workflow).
  const [submission, setSubmission] = useState<ResultSubmission | null>(null)
  const [view, setView] = useState<ScoreEntryView | null>(null)
  const [reviews, setReviews] = useState<ResultReview[]>([])
  const [history, setHistory] = useState<ResultAuditEntry[]>([])
  const [detailLoading, setDetailLoading] = useState(Boolean(submissionId))
  const [detailError, setDetailError] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [confirmDecision, setConfirmDecision] =
    useState<ResultReviewDecision | null>(null)
  const [reviewing, setReviewing] = useState(false)

  useEffect(() => {
    const termId = searchParams.get('termId')
    if (!termId) return
    if (!termOptions.some((option) => option.termId === termId)) return
    if (termId !== selectedTermId) setSelectedTermId(termId)
  }, [searchParams, termOptions, selectedTermId, setSelectedTermId])

  const loadOverview = useCallback(async () => {
    if (!schoolId || !isAdmin || !selectedTermId) {
      setOverview(null)
      setOverviewLoading(false)
      return
    }

    try {
      setOverviewLoading(true)
      setOverviewError(null)
      const response = await getAssessmentCompletion(schoolId, {
        academicTermId: selectedTermId,
      })
      setOverview(response.overview)
    } catch (cause) {
      setOverviewError(
        cause instanceof Error
          ? cause.message
          : 'Could not load whole-school assessment progress.',
      )
    } finally {
      setOverviewLoading(false)
    }
  }, [schoolId, isAdmin, selectedTermId])

  const loadPreview = useCallback(async () => {
    if (!schoolId || !isAdmin || !selectedTermId) {
      setPreview(null)
      setPreviewLoading(false)
      return
    }

    try {
      setPreviewLoading(true)
      setPreviewError(null)
      const response = await previewBulkAccept(schoolId, {
        academicTermId: selectedTermId,
      })
      setPreview(response.preview)
    } catch (cause) {
      setPreviewError(
        cause instanceof Error
          ? cause.message
          : 'Could not load bulk acceptance eligibility.',
      )
    } finally {
      setPreviewLoading(false)
    }
  }, [schoolId, isAdmin, selectedTermId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadOverview()
  }, [loadOverview, refreshKey])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPreview()
  }, [loadPreview, refreshKey])

  useEffect(() => {
    if (!classIdParam || !overview) return
    if (!overview.classes.some((cls) => cls.classId === classIdParam)) return

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setExpanded((current) =>
      current.includes(classIdParam) ? current : [...current, classIdParam],
    )
  }, [classIdParam, overview])

  const loadDetail = useCallback(async () => {
    if (!schoolId || !isAdmin || !submissionId) {
      setSubmission(null)
      setView(null)
      setReviews([])
      setHistory([])
      setDetailLoading(false)
      return
    }

    try {
      setDetailLoading(true)
      const submissionResponse = await getSubmission(schoolId, submissionId)
      const selected = submissionResponse.submission
      const [entryResponse, reviewResponse, historyResponse] = await Promise.all([
        getScoreEntry(schoolId, {
          academicTermId: selected.academicTermId,
          classId: selected.classId,
          subjectId: selected.subjectId,
        }),
        listSubmissionReviews(schoolId, selected.id),
        listSubmissionHistory(schoolId, selected.id),
      ])

      setSubmission(selected)
      setView(entryResponse.scoreEntry)
      setReviews(reviewResponse.reviews)
      setHistory(historyResponse.history)
      setDetailError(null)
    } catch (cause) {
      setSubmission(null)
      setView(null)
      setReviews([])
      setHistory([])
      setDetailError(
        cause instanceof Error
          ? cause.message
          : 'Could not load the result submission.',
      )
    } finally {
      setDetailLoading(false)
    }
  }, [isAdmin, schoolId, submissionId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadDetail()
  }, [loadDetail])

  const openDrawer = useCallback(
    async (target: DrawerTarget) => {
      setDrawerTarget(target)
      setDrawerView(null)
      setDrawerError(null)

      if (!schoolId || !selectedTermId) return

      try {
        setDrawerLoading(true)
        const response = await getScoreEntry(schoolId, {
          academicTermId: selectedTermId,
          classId: target.classId,
          subjectId: target.subjectId,
        })
        setDrawerView(response.scoreEntry)
      } catch (cause) {
        setDrawerError(
          cause instanceof Error
            ? cause.message
            : 'Could not load pupil-level completion details.',
        )
      } finally {
        setDrawerLoading(false)
      }
    },
    [schoolId, selectedTermId],
  )

  const visibleClasses = useMemo(() => {
    if (!overview) return []
    const query = search.trim().toLowerCase()

    return overview.classes
      .map((cls) => {
        const classNameMatches =
          query.length > 0 && cls.className.toLowerCase().includes(query)

        const subjects = cls.subjects.filter((subject) => {
          if (!matchesFilter(subject, filter)) return false
          if (!query || classNameMatches) return true

          return (
            subject.subjectName.toLowerCase().includes(query) ||
            (subject.submission?.createdByName.toLowerCase().includes(query) ??
              false)
          )
        })

        return { cls, subjects, classNameMatches }
      })
      .filter((item) => {
        if (item.subjects.length > 0) return true
        if (query && item.classNameMatches) return true
        return query.length === 0 && filter === 'ALL' && item.cls.subjects.length === 0
      })
  }, [overview, search, filter])

  if (!isAdmin) {
    return (
      <AccessDenied message="Only a school administrator can review submitted results." />
    )
  }

  function toggleClass(classId: string) {
    setExpanded((current) =>
      current.includes(classId)
        ? current.filter((item) => item !== classId)
        : [...current, classId],
    )
  }

  function requestReview(decision: ResultReviewDecision) {
    setActionError(null)

    if (decision === 'RETURNED_FOR_CORRECTION' && !comment.trim()) {
      setActionError(
        'Add a comment explaining what must be corrected before returning this sheet.',
      )
      return
    }

    setConfirmDecision(decision)
  }

  async function confirmReview() {
    if (!schoolId || !submission || !confirmDecision) return

    setReviewing(true)
    setActionError(null)

    try {
      const response = await reviewSubmission(schoolId, submission.id, {
        decision: confirmDecision,
        comment: comment.trim() || null,
        expectedVersion: submission.version,
      })
      setSuccess(
        response.submission.status === 'ACCEPTED'
          ? 'Results accepted. They are now immutable and eligible for the platform to generate report cards.'
          : 'Results returned for correction and unlocked for the teacher.',
      )
      // Acceptance changes the shared ranking status to FINAL (or a return
      // changes it back to PROVISIONAL); refresh rankings immediately.
      notifyRankingsChanged()
      setComment('')
      setConfirmDecision(null)
      await Promise.all([loadDetail(), loadOverview(), loadPreview()])
    } catch (cause) {
      setConfirmDecision(null)
      setActionError(
        cause instanceof Error
          ? cause.message
          : 'Could not record the review decision.',
      )
    } finally {
      setReviewing(false)
    }
  }

  async function confirmBulkAccept() {
    if (!schoolId || !selectedTermId) return

    setBulkBusy(true)
    setActionError(null)
    setSuccess(null)

    try {
      const response = await bulkAcceptComplete(schoolId, {
        academicTermId: selectedTermId,
      })
      const result = response.result
      const parts = [
        `${result.accepted} accepted`,
        `${result.skippedIncomplete} incomplete excluded`,
        `${result.skippedAlreadyAccepted} already accepted`,
        `${result.skippedIneligible} returned or ineligible excluded`,
      ]

      if (result.failed > 0) {
        parts.push(`${result.failed} failed`)
      }

      setSuccess(`Bulk acceptance finished: ${parts.join(' · ')}.`)
      // Several subjects may have changed status; refresh the shared ranking.
      notifyRankingsChanged()
      if (result.failures.length > 0) {
        setActionError(
          result.failures
            .map(
              (failure) =>
                `${failure.className} ${failure.subjectName}: ${failure.message}`,
            )
            .join(' '),
        )
      }
      setBulkOpen(false)
      await Promise.all([loadOverview(), loadPreview()])
    } catch (cause) {
      setBulkOpen(false)
      setActionError(
        cause instanceof Error
          ? cause.message
          : 'Could not accept the complete submissions.',
      )
    } finally {
      setBulkBusy(false)
    }
  }

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {termOptions.length > 0 ? (
        <div className="min-w-52">
          <SelectField
            label="Academic term"
            value={selectedTermId}
            onChange={(event) => setSelectedTermId(event.target.value)}
            disabled={termsLoading}
          >
            {termOptions.map((option) => (
              <option key={option.termId} value={option.termId}>
                {option.label}
              </option>
            ))}
          </SelectField>
        </div>
      ) : null}
      <Button
        variant="secondary"
        size="sm"
        onClick={() => setRefreshKey((current) => current + 1)}
        loading={overviewLoading || previewLoading}
      >
        <RefreshCw aria-hidden="true" className="size-4" />
        Refresh
      </Button>
    </div>
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Result review"
        description="Review every class and subject in one place. Confirm complete SBA and examination entries, inspect incomplete pupils and record the school's academic acceptance."
        actions={headerActions}
      />

      {overviewError ? (
        <ErrorNotice
          message={overviewError}
          onRetry={() => setRefreshKey((current) => current + 1)}
        />
      ) : null}
      {success ? (
        <div
          role="status"
          className="rounded-2xl border border-gradely-green/30 bg-gradely-green/10 p-4 text-sm font-medium text-[#137026]"
        >
          {success}
        </div>
      ) : null}
      {actionError ? (
        <ErrorNotice message={actionError} />
      ) : null}

      {submissionId ? (
        <IndividualReview
          termId={selectedTermId}
          loading={detailLoading}
          error={detailError}
          submission={submission}
          view={view}
          reviews={reviews}
          history={history}
          comment={comment}
          actionError={actionError}
          reviewing={reviewing}
          onCommentChange={setComment}
          onRetry={() => void loadDetail()}
          onRequestReview={requestReview}
          confirmDecision={confirmDecision}
          onConfirmReview={() => void confirmReview()}
          onCancelConfirm={() => setConfirmDecision(null)}
        />
      ) : (
        <>
          {overviewLoading && !overview ? (
            <LoadingPanel label="Loading whole-school assessment progress…" />
          ) : null}

          {!overviewLoading && !overviewError && overview ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
                <SummaryCard
                  label="Classes"
                  value={overview.classes.length}
                  icon={Users}
                  tone="info"
                />
                <SummaryCard
                  label="Applicable subjects"
                  value={overview.totalSubjects}
                  icon={BookOpen}
                  tone="info"
                />
                <SummaryCard
                  label="Submissions"
                  value={overview.summary.totalSubmissions}
                  icon={ClipboardList}
                />
                <SummaryCard
                  label="Pending review"
                  value={overview.summary.pending}
                  icon={ShieldCheck}
                  tone="info"
                />
                <SummaryCard
                  label="Accepted"
                  value={overview.summary.accepted}
                  icon={CheckCircle2}
                  tone="success"
                />
                <SummaryCard
                  label="Returned"
                  value={overview.summary.returned}
                  icon={RotateCcw}
                  tone="warning"
                />
                <SummaryCard
                  label="Incomplete submissions"
                  value={overview.summary.incompleteSubmissions}
                  icon={AlertTriangle}
                  tone="warning"
                />
              </div>

              <Panel className="border-gradely-blue/20 bg-gradely-blue/5">
                <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                  <div className="flex items-start gap-3">
                    <span className="rounded-xl bg-white p-2.5 shadow-sm">
                      <CheckCircle2
                        aria-hidden="true"
                        className="size-5 text-gradely-navy"
                      />
                    </span>
                    <div>
                      <h2 className="text-base font-bold text-gradely-text">
                        Accept All Complete Submissions
                      </h2>
                      <p className="mt-1 text-sm leading-relaxed text-gradely-muted">
                        Accepts submitted results where every required SBA and
                        examination component is persisted. Incomplete, already
                        accepted and returned sheets are never overridden.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    {previewLoading && !preview ? (
                      <span className="text-sm text-gradely-muted">
                        Checking eligibility…
                      </span>
                    ) : preview ? (
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gradely-muted">
                        <span>
                          Eligible{' '}
                          <strong className="text-gradely-text">
                            {preview.eligible.length}
                          </strong>
                        </span>
                        <span>
                          Incomplete{' '}
                          <strong className="text-[#7a5400]">
                            {preview.incomplete}
                          </strong>
                        </span>
                        <span>
                          Accepted{' '}
                          <strong className="text-[#137026]">
                            {preview.alreadyAccepted}
                          </strong>
                        </span>
                        <span>
                          Excluded{' '}
                          <strong className="text-gradely-text">
                            {preview.ineligible}
                          </strong>
                        </span>
                      </div>
                    ) : null}

                    <Button
                      onClick={() => setBulkOpen(true)}
                      disabled={
                        previewLoading ||
                        !preview ||
                        preview.eligible.length === 0
                      }
                    >
                      <CheckCircle2 aria-hidden="true" className="size-4" />
                      Accept All Complete Submissions
                    </Button>
                  </div>
                </div>

                {previewError ? (
                  <p className="mt-3 text-sm text-red-700">{previewError}</p>
                ) : null}

                {preview && preview.eligible.length === 0 ? (
                  <p className="mt-3 rounded-xl border border-slate-200 bg-white p-3 text-sm text-gradely-muted">
                    No complete submitted results are waiting. The action is
                    disabled because there is nothing eligible to accept.
                  </p>
                ) : null}
              </Panel>

              <Panel className="overflow-hidden p-0">
                <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                    <div>
                      <h2 className="text-base font-bold text-gradely-text">
                        Whole-school submissions
                      </h2>
                      <p className="mt-1 text-sm text-gradely-muted">
                        Every class and applicable subject, grouped for review.
                        Expand a class to inspect subject completion and pupil
                        gaps.
                      </p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 lg:w-[30rem]">
                      <label className="block">
                        <span className="block text-sm font-semibold text-gradely-text">
                          Search
                        </span>
                        <span className="mt-1.5 flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 shadow-sm focus-within:border-gradely-blue focus-within:ring-2 focus-within:ring-gradely-blue/25">
                          <Search
                            aria-hidden="true"
                            className="size-4 text-gradely-muted"
                          />
                          <input
                            type="search"
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder="Class, subject or teacher"
                            className="w-full bg-transparent text-sm text-gradely-text focus:outline-none"
                          />
                        </span>
                      </label>
                      <SelectField
                        label="Review status"
                        value={filter}
                        onChange={(event) =>
                          setFilter(event.target.value as ReviewFilter)
                        }
                      >
                        <option value="ALL">All statuses</option>
                        <option value="PENDING">Pending review</option>
                        <option value="ACCEPTED">Accepted</option>
                        <option value="RETURNED">Returned</option>
                        <option value="INCOMPLETE">Incomplete</option>
                        <option value="NO_SUBMISSION">No submission</option>
                      </SelectField>
                    </div>
                  </div>
                </div>

                {visibleClasses.length === 0 ? (
                  <div className="p-4 sm:p-5">
                    <EmptyState
                      icon={ClipboardList}
                      title={
                        overview.classes.length === 0
                          ? 'No classes are available'
                          : 'No submissions match these filters'
                      }
                      description={
                        overview.classes.length === 0
                          ? 'Create classes, enrol pupils and register class subjects to start reviewing results.'
                          : 'Adjust the search or status filter to see other classes and subjects.'
                      }
                    />
                  </div>
                ) : (
                  <>
                    <div className="hidden xl:block">
                      <div className="max-h-[70vh] overflow-y-auto">
                        <table className="w-full border-collapse text-sm">
                          <caption className="sr-only">
                            Whole-school result submissions grouped by class
                          </caption>
                          <thead className="sticky top-0 z-10 bg-gradely-light shadow-sm">
                            <tr className="text-left text-xs font-bold tracking-wide text-gradely-muted uppercase">
                              <th scope="col" className="px-4 py-3">
                                Subject
                              </th>
                              <th scope="col" className="px-3 py-3">
                                Teacher
                              </th>
                              <th scope="col" className="px-3 py-3">
                                SBA
                              </th>
                              <th scope="col" className="px-3 py-3">
                                Examination
                              </th>
                              <th scope="col" className="px-3 py-3">
                                Combined
                              </th>
                              <th scope="col" className="px-3 py-3">
                                Submitted
                              </th>
                              <th scope="col" className="px-3 py-3">
                                Status
                              </th>
                              <th scope="col" className="px-4 py-3 text-right">
                                Actions
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleClasses.map(({ cls, subjects }) => (
                              <ClassGroupRows
                                key={cls.classId}
                                cls={cls}
                                subjects={subjects}
                                expanded={expanded.includes(cls.classId)}
                                onToggle={() => toggleClass(cls.classId)}
                                onDetails={openDrawer}
                              />
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100 xl:hidden">
                      {visibleClasses.map(({ cls, subjects }) => (
                        <ClassGroupCards
                          key={cls.classId}
                          cls={cls}
                          subjects={subjects}
                          expanded={expanded.includes(cls.classId)}
                          onToggle={() => toggleClass(cls.classId)}
                          onDetails={openDrawer}
                        />
                      ))}
                    </div>
                  </>
                )}
              </Panel>
            </>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={bulkOpen}
        title="Accept all complete submissions?"
        description={
          preview
            ? `${preview.eligible.length} complete submission${
                preview.eligible.length === 1 ? '' : 's'
              } will be accepted. ${preview.incomplete} incomplete, ${
                preview.alreadyAccepted
              } already accepted and ${
                preview.ineligible
              } returned or otherwise ineligible submission${
                preview.ineligible === 1 ? '' : 's'
              } will be excluded. Each accepted result is recorded in the audit trail and becomes immutable.`
            : 'No eligible submissions were found.'
        }
        confirmLabel="Accept complete submissions"
        busy={bulkBusy}
        onConfirm={() => void confirmBulkAccept()}
        onCancel={() => setBulkOpen(false)}
      />

      <Drawer
        open={drawerTarget !== null}
        title={
          drawerTarget
            ? `${drawerTarget.className} · ${drawerTarget.subjectName}`
            : 'Subject completion'
        }
        description="Every enrolled pupil and the exact SBA and examination components still missing."
        onClose={() => {
          setDrawerTarget(null)
          setDrawerView(null)
          setDrawerError(null)
        }}
      >
        {drawerLoading ? (
          <LoadingPanel label="Loading pupil completion…" />
        ) : drawerError ? (
          <ErrorNotice message={drawerError} />
        ) : drawerView ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-gradely-light p-3 text-sm">
              <p className="font-semibold text-gradely-text">
                {drawerView.readiness.completePupils} of{' '}
                {drawerView.readiness.totalPupils} pupils complete
              </p>
              <p className="mt-1 text-gradely-muted">
                {drawerView.readiness.incompletePupils} pupil
                {drawerView.readiness.incompletePupils === 1 ? '' : 's'} still
                missing at least one required component.
              </p>
              {drawerView.submission ? (
                <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gradely-muted">
                  <Badge tone={submissionTone(drawerView.submission.status)}>
                    {SUBMISSION_STATUS_LABELS[drawerView.submission.status]}
                  </Badge>
                  <span>
                    {drawerView.submission.createdByName} ·{' '}
                    {formatDateTime(drawerView.submission.submittedAt)}
                  </span>
                </p>
              ) : (
                <p className="mt-2 text-xs text-gradely-muted">
                  No teacher submission recorded for this subject yet.
                </p>
              )}
            </div>

            <ul className="space-y-2">
              {drawerView.pupils.map((pupil) => {
                const missing = (drawerView.policy?.components ?? []).filter(
                  (component) =>
                    pupil.missingComponentIds.includes(component.id),
                )
                const complete = missing.length === 0

                return (
                  <li
                    key={pupil.pupilId}
                    className="rounded-xl border border-slate-200 p-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-gradely-text">
                          {pupilName(pupil)}
                        </p>
                        <p className="text-xs text-gradely-muted">
                          {pupil.admissionNumber}
                        </p>
                      </div>
                      <Badge tone={complete ? 'success' : 'warning'}>
                        {complete ? 'Complete' : 'Incomplete'}
                      </Badge>
                    </div>

                    {complete ? (
                      <p className="mt-2 text-xs text-gradely-muted">
                        Final {formatScore(pupil.finalScore)}
                        {pupil.gradeLabel ? ` · ${pupil.gradeLabel}` : ''}
                      </p>
                    ) : (
                      <div className="mt-2">
                        <p className="text-xs font-semibold text-[#7a5400]">
                          Missing components
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {missing.map((component) => (
                            <span
                              key={component.id}
                              className="inline-flex rounded-full bg-gradely-gold/15 px-2 py-0.5 text-[0.65rem] font-semibold text-[#7a5400]"
                            >
                              {component.name}
                              {component.category === 'EXAM'
                                ? ' (Examination)'
                                : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}
      </Drawer>
    </div>
  )
}

function ClassGroupRows({
  cls,
  subjects,
  expanded,
  onToggle,
  onDetails,
}: {
  cls: CompletionClass
  subjects: CompletionSubject[]
  expanded: boolean
  onToggle: () => void
  onDetails: (target: DrawerTarget) => void
}) {
  const sbaCompleted = cls.subjects.reduce(
    (sum, subject) => sum + subject.sbaCompleted,
    0,
  )
  const examCompleted = cls.subjects.reduce(
    (sum, subject) => sum + subject.examCompleted,
    0,
  )

  return (
    <>
      <tr className="border-y border-slate-200 bg-gradely-light/60">
        <th scope="row" colSpan={8} className="px-4 py-3 text-left">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="flex w-full flex-wrap items-center gap-3 text-left"
          >
            <span className="rounded-lg bg-white p-1.5 shadow-sm">
              {expanded ? (
                <ChevronDown aria-hidden="true" className="size-4" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-4" />
              )}
            </span>
            <span className="min-w-0">
              <span className="block font-bold text-gradely-text">
                {cls.className}
              </span>
              <span className="block text-xs font-normal text-gradely-muted">
                {cls.pupilCount} pupils · {cls.subjectCount} subjects ·{' '}
                {cls.completedComponents.toLocaleString()} of{' '}
                {cls.totalComponents.toLocaleString()} entries
              </span>
            </span>
            <span className="ml-auto flex items-center gap-3">
              <span className="w-32">
                <MiniBar value={cls.percentage} />
              </span>
              <span className="w-12 text-right text-sm font-bold tabular-nums text-gradely-navy">
                {cls.percentage.toFixed(1)}%
              </span>
              <Badge
                tone={
                  cls.totalComponents === 0
                    ? 'neutral'
                    : cls.completedComponents >= cls.totalComponents
                      ? 'success'
                      : 'warning'
                }
              >
                {cls.totalComponents === 0
                  ? 'No entries'
                  : cls.completedComponents >= cls.totalComponents
                    ? 'Complete'
                    : `${cls.outstandingComponents} outstanding`}
              </Badge>
            </span>
          </button>
          <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[0.65rem] font-normal text-gradely-muted">
            <span>
              SBA {sbaCompleted} /{' '}
              {cls.subjects.reduce((sum, subject) => sum + subject.sbaTotal, 0)}
            </span>
            <span>
              Examination {examCompleted} /{' '}
              {cls.subjects.reduce(
                (sum, subject) => sum + subject.examTotal,
                0,
              )}
            </span>
            <span>{cls.subjectsOutstanding} subject(s) outstanding</span>
          </span>
        </th>
      </tr>

      {expanded ? (
        subjects.length === 0 ? (
          <tr>
            <td colSpan={8} className="px-6 py-4 text-sm text-gradely-muted">
              No applicable subjects are registered for this class.
            </td>
          </tr>
        ) : (
          subjects.map((subject) => {
            const state = subjectState(subject)
            const sbaPct = percentage(
              subject.sbaCompleted,
              subject.sbaTotal,
            )
            const examPct = percentage(
              subject.examCompleted,
              subject.examTotal,
            )

            return (
              <tr
                key={`${subject.classId}:${subject.subjectId}`}
                className="border-b border-slate-100"
              >
                <td className="px-4 py-3">
                  <p className="font-semibold text-gradely-text">
                    {subject.subjectName}
                  </p>
                  <p className="text-xs text-gradely-muted">
                    {subject.incompletePupils} of {subject.pupilCount} pupils
                    incomplete
                  </p>
                </td>
                <td className="px-3 py-3 text-gradely-muted">
                  {subject.submission?.createdByName ?? 'Not submitted'}
                </td>
                <td className="px-3 py-3">
                  <p className="text-xs font-semibold tabular-nums text-gradely-text">
                    {sbaPct.toFixed(1)}%
                  </p>
                  <p className="text-[0.65rem] text-gradely-muted">
                    {subject.sbaCompleted}/{subject.sbaTotal}
                  </p>
                </td>
                <td className="px-3 py-3">
                  <p className="text-xs font-semibold tabular-nums text-gradely-text">
                    {examPct.toFixed(1)}%
                  </p>
                  <p className="text-[0.65rem] text-gradely-muted">
                    {subject.examCompleted}/{subject.examTotal}
                  </p>
                </td>
                <td className="px-3 py-3">
                  <div className="min-w-28">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold tabular-nums text-gradely-navy">
                        {subject.percentage.toFixed(1)}%
                      </span>
                      <span className="text-[0.65rem] text-gradely-muted">
                        {subject.completedComponents}/{subject.totalComponents}
                      </span>
                    </div>
                    <MiniBar value={subject.percentage} />
                  </div>
                </td>
                <td className="px-3 py-3 text-xs text-gradely-muted">
                  {formatDateTime(subject.submission?.submittedAt)}
                </td>
                <td className="px-3 py-3">
                  <Badge tone={state.tone}>{state.label}</Badge>
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        onDetails({
                          classId: subject.classId,
                          className: subject.className,
                          subjectId: subject.subjectId,
                          subjectName: subject.subjectName,
                        })
                      }
                    >
                      Details
                    </Button>
                    {subject.submission ? (
                      <Link
                        to={`/dashboard/assessments/review?submissionId=${subject.submission.id}${
                          cls.classId ? `&classId=${cls.classId}` : ''
                        }`}
                        className="inline-flex items-center rounded-xl bg-gradely-navy px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-[#123c80]"
                      >
                        Review
                      </Link>
                    ) : null}
                  </div>
                </td>
              </tr>
            )
          })
        )
      ) : null}
    </>
  )
}

function ClassGroupCards({
  cls,
  subjects,
  expanded,
  onToggle,
  onDetails,
}: {
  cls: CompletionClass
  subjects: CompletionSubject[]
  expanded: boolean
  onToggle: () => void
  onDetails: (target: DrawerTarget) => void
}) {
  return (
    <div className="p-4">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-start justify-between gap-3 text-left"
      >
        <div className="flex min-w-0 items-start gap-2">
          <span className="mt-0.5 rounded-lg bg-slate-100 p-1.5">
            {expanded ? (
              <ChevronDown aria-hidden="true" className="size-4" />
            ) : (
              <ChevronRight aria-hidden="true" className="size-4" />
            )}
          </span>
          <span className="min-w-0">
            <span className="block truncate font-bold text-gradely-text">
              {cls.className}
            </span>
            <span className="block text-xs text-gradely-muted">
              {cls.pupilCount} pupils · {cls.subjectCount} subjects
            </span>
          </span>
        </div>
        <Badge
          tone={
            cls.totalComponents === 0
              ? 'neutral'
              : cls.completedComponents >= cls.totalComponents
                ? 'success'
                : 'warning'
          }
        >
          {cls.percentage.toFixed(1)}%
        </Badge>
      </button>

      <div className="mt-3 flex items-center gap-2">
        <span className="flex-1">
          <MiniBar value={cls.percentage} />
        </span>
        <span className="text-xs tabular-nums text-gradely-muted">
          {cls.completedComponents}/{cls.totalComponents}
        </span>
      </div>

      {expanded ? (
        <div className="mt-3 space-y-2">
          {subjects.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 p-3 text-sm text-gradely-muted">
              No applicable subjects are registered for this class.
            </p>
          ) : (
            subjects.map((subject) => {
              const state = subjectState(subject)

              return (
                <div
                  key={`${subject.classId}:${subject.subjectId}`}
                  className="rounded-xl border border-slate-200 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-gradely-text">
                        {subject.subjectName}
                      </p>
                      <p className="text-xs text-gradely-muted">
                        {subject.submission?.createdByName ?? 'Not submitted'}
                      </p>
                    </div>
                    <Badge tone={state.tone}>{state.label}</Badge>
                  </div>

                  <div className="mt-2 flex items-center gap-2">
                    <span className="flex-1">
                      <MiniBar value={subject.percentage} />
                    </span>
                    <span className="text-xs font-bold tabular-nums text-gradely-navy">
                      {subject.percentage.toFixed(1)}%
                    </span>
                  </div>

                  <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-gradely-muted">
                    <span>
                      SBA {subject.sbaCompleted}/{subject.sbaTotal}
                    </span>
                    <span>
                      Exam {subject.examCompleted}/{subject.examTotal}
                    </span>
                    <span>
                      {subject.incompletePupils} incomplete pupil
                      {subject.incompletePupils === 1 ? '' : 's'}
                    </span>
                    <span className="truncate">
                      {formatDateTime(subject.submission?.submittedAt)}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        onDetails({
                          classId: subject.classId,
                          className: subject.className,
                          subjectId: subject.subjectId,
                          subjectName: subject.subjectName,
                        })
                      }
                    >
                      Details
                    </Button>
                    {subject.submission ? (
                      <Link
                        to={`/dashboard/assessments/review?submissionId=${subject.submission.id}&classId=${cls.classId}`}
                        className="inline-flex items-center rounded-xl bg-gradely-navy px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-[#123c80]"
                      >
                        Review
                      </Link>
                    ) : null}
                  </div>
                </div>
              )
            })
          )}
        </div>
      ) : null}
    </div>
  )
}

function IndividualReview({
  termId,
  loading,
  error,
  submission,
  view,
  reviews,
  history,
  comment,
  actionError,
  reviewing,
  onCommentChange,
  onRetry,
  onRequestReview,
  confirmDecision,
  onConfirmReview,
  onCancelConfirm,
}: {
  termId: string
  loading: boolean
  error: string | null
  submission: ResultSubmission | null
  view: ScoreEntryView | null
  reviews: ResultReview[]
  history: ResultAuditEntry[]
  comment: string
  actionError: string | null
  reviewing: boolean
  onCommentChange: (value: string) => void
  onRetry: () => void
  onRequestReview: (decision: ResultReviewDecision) => void
  confirmDecision: ResultReviewDecision | null
  onConfirmReview: () => void
  onCancelConfirm: () => void
}) {
  const backTo = termId
    ? `/dashboard/assessments/review?termId=${termId}`
    : '/dashboard/assessments/review'

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={backTo}
          className="inline-flex items-center gap-2 text-sm font-semibold text-gradely-navy underline decoration-gradely-blue/40 underline-offset-2 hover:text-gradely-blue"
        >
          <ChevronRight aria-hidden="true" className="size-4 rotate-180" />
          Back to whole-school review
        </Link>
      </div>

      {error ? <ErrorNotice message={error} onRetry={onRetry} /> : null}

      {loading ? (
        <LoadingPanel label="Loading result submission…" />
      ) : !submission ? (
        <EmptyState
          icon={ClipboardList}
          title="Submission not found"
          description="The result sheet may have been removed or belongs to another school. Return to the review queue and choose another submission."
        />
      ) : (
        <>
          <Panel>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-gradely-text">
                    {submission.className} · {submission.subjectName}
                  </h2>
                  <Badge tone={submissionTone(submission.status)}>
                    {SUBMISSION_STATUS_LABELS[submission.status]}
                  </Badge>
                  <Badge tone="info">v{submission.version}</Badge>
                </div>
                <p className="mt-1 text-sm text-gradely-muted">
                  Submitted by {submission.createdByName} on{' '}
                  {formatDateTime(submission.submittedAt)}.
                </p>
                <p className="mt-1 text-sm text-gradely-muted">
                  {submission.completePupilCount} of {submission.pupilCount}{' '}
                  pupils have a complete result.
                </p>
              </div>
              <span className="inline-flex items-center gap-2 rounded-xl bg-gradely-green/10 px-3 py-1.5 text-xs font-semibold text-[#137026]">
                <ShieldCheck aria-hidden="true" className="size-4" />
                School review only
              </span>
            </div>

            <div className="mt-4 rounded-xl border border-gradely-blue/20 bg-gradely-blue/5 p-3 text-sm leading-relaxed text-gradely-navy">
              <p className="font-semibold">
                Acceptance is the school's academic decision
              </p>
              <p className="mt-1 text-gradely-muted">
                It records school approval of the entered results. Once every
                required subject is accepted, the school can request report
                generation and the platform generates the reports. There is no
                separate approval, manual release or payment step. Accepted
                results become immutable; later changes need a new assessment
                cycle.
              </p>
            </div>

            {submission.lastComment ? (
              <p className="mt-3 rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 p-3 text-sm text-[#7a5400]">
                <span className="font-bold">Latest review comment:</span>{' '}
                {submission.lastComment}
              </p>
            ) : null}
          </Panel>

          {view?.policy ? (
            <Panel className="p-0 sm:p-0">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 className="text-base font-bold text-gradely-text">
                  Score sheet snapshot
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-gradely-muted">
                  Policy: {view.policy.name} (v{view.policy.version}) · grading
                  scheme: {view.policy.gradingScheme.name}. These are the scores
                  recorded with this submission.
                </p>
              </div>
              <div className="max-h-[70vh] overflow-auto">
                <table className="w-full min-w-[52rem] border-collapse text-sm">
                  <caption className="sr-only">
                    Submitted scores for {submission.className}{' '}
                    {submission.subjectName}
                  </caption>
                  <thead className="sticky top-0 z-10 bg-white shadow-sm">
                    <tr className="border-b border-slate-200 text-left text-xs font-bold tracking-wide text-gradely-muted uppercase">
                      <th scope="col" className="px-3 py-3">
                        #
                      </th>
                      <th scope="col" className="px-3 py-3">
                        Pupil
                      </th>
                      {view.policy.components.map((component) => (
                        <th
                          key={component.id}
                          scope="col"
                          className="px-2 py-3 text-center"
                        >
                          <span className="block">{component.name}</span>
                          <span className="block font-normal normal-case text-[0.65rem]">
                            max {printableScore(component.maximumScore)}
                          </span>
                        </th>
                      ))}
                      <th scope="col" className="px-3 py-3 text-right">
                        SBA
                      </th>
                      <th scope="col" className="px-3 py-3 text-right">
                        Exam
                      </th>
                      <th scope="col" className="px-3 py-3 text-right">
                        Final
                      </th>
                      <th scope="col" className="px-3 py-3">
                        Grade
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.pupils.map((pupil, index) => (
                      <tr
                        key={pupil.pupilId}
                        className="border-b border-slate-100"
                      >
                        <td className="px-3 py-2 text-xs tabular-nums text-gradely-muted">
                          {index + 1}
                        </td>
                        <th scope="row" className="px-3 py-2 text-left">
                          <p className="font-semibold text-gradely-text">
                            {pupilName(pupil)}
                          </p>
                          <p className="text-xs font-normal text-gradely-muted">
                            {pupil.admissionNumber}
                          </p>
                        </th>
                        {view.policy!.components.map((component) => (
                          <td
                            key={component.id}
                            className="px-2 py-2 text-center tabular-nums"
                          >
                            {printableScore(pupil.scores[component.id]) || '—'}
                          </td>
                        ))}
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatScore(pupil.sbaContribution)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatScore(pupil.examContribution)}
                        </td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums">
                          {formatScore(pupil.finalScore)}
                        </td>
                        <td className="px-3 py-2">
                          {pupil.gradeLabel ? (
                            <div>
                              <p className="font-bold text-gradely-text">
                                {pupil.gradeLabel}
                              </p>
                              <p className="text-xs text-gradely-muted">
                                {pupil.gradeRemark ?? '—'}
                              </p>
                            </div>
                          ) : (
                            <span className="text-xs text-gradely-muted">
                              Incomplete
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          ) : null}

          {submission.status === 'SUBMITTED' ? (
            <Panel>
              <div className="flex items-start gap-3">
                <span className="rounded-xl bg-gradely-gold/15 p-2">
                  <CheckCircle2
                    aria-hidden="true"
                    className="size-5 text-[#7a5400]"
                  />
                </span>
                <div>
                  <h2 className="text-base font-bold text-gradely-text">
                    Record a review decision
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-gradely-muted">
                    Add a comment for the teacher. A comment is required when
                    returning a sheet for correction and optional when
                    accepting.
                  </p>
                </div>
              </div>

              {actionError ? (
                <div className="mt-4">
                  <ErrorNotice message={actionError} />
                </div>
              ) : null}

              <div className="mt-4">
                <TextareaField
                  label="Review comment"
                  value={comment}
                  onChange={(event) => onCommentChange(event.target.value)}
                  rows={3}
                  maxLength={1000}
                  hint="Required to return a submission. Shared with the teacher and stored in the review history."
                />
              </div>

              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <Button
                  variant="secondary"
                  onClick={() => onRequestReview('RETURNED_FOR_CORRECTION')}
                  disabled={reviewing}
                >
                  <RotateCcw aria-hidden="true" className="size-4" />
                  Return for correction
                </Button>
                <Button
                  onClick={() => onRequestReview('ACCEPTED')}
                  loading={reviewing}
                  disabled={reviewing}
                >
                  <CheckCircle2 aria-hidden="true" className="size-4" />
                  Accept results
                </Button>
              </div>
            </Panel>
          ) : (
            <Panel>
              <p className="text-sm leading-relaxed text-gradely-muted">
                {submission.status === 'ACCEPTED'
                  ? 'These results are accepted and immutable. No further review action is available for this assessment cycle.'
                  : 'Only a submitted sheet can be reviewed. This submission is not currently awaiting a school decision.'}
              </p>
            </Panel>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel>
              <h2 className="text-base font-bold text-gradely-text">
                Review history
              </h2>
              {reviews.length === 0 ? (
                <p className="mt-3 text-sm text-gradely-muted">
                  No review decisions recorded yet.
                </p>
              ) : (
                <ol className="mt-4 space-y-3">
                  {reviews.map((review) => (
                    <li
                      key={review.id}
                      className="rounded-xl border border-slate-200 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          tone={
                            review.decision === 'ACCEPTED'
                              ? 'success'
                              : 'warning'
                          }
                        >
                          {REVIEW_DECISION_LABELS[review.decision]}
                        </Badge>
                        <span className="text-xs text-gradely-muted">
                          {formatDateTime(review.createdAt)}
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-semibold text-gradely-text">
                        {review.reviewerName}
                      </p>
                      {review.comment ? (
                        <p className="mt-1 text-sm text-gradely-muted">
                          {review.comment}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </Panel>

            <Panel>
              <h2 className="text-base font-bold text-gradely-text">
                Audit trail
              </h2>
              {history.length === 0 ? (
                <p className="mt-3 text-sm text-gradely-muted">
                  No audit entries recorded for this submission.
                </p>
              ) : (
                <ol className="mt-4 space-y-2">
                  {history.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex flex-col gap-1 border-b border-slate-100 pb-2 text-sm last:border-0 last:pb-0"
                    >
                      <span className="font-semibold text-gradely-text">
                        {statusLabel(entry.action)}
                      </span>
                      <span className="text-xs text-gradely-muted">
                        {entry.actorName ?? 'System'} ·{' '}
                        {formatDateTime(entry.createdAt)}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          </div>

          <ConfirmDialog
            open={confirmDecision !== null}
            title={
              confirmDecision === 'ACCEPTED'
                ? 'Accept these results?'
                : 'Return these results for correction?'
            }
            description={
              confirmDecision === 'ACCEPTED'
                ? 'Accepting records the school academic decision and makes the results immutable. Accepted results become eligible for platform report generation. Use a new assessment cycle for later changes.'
                : 'Returning unlocks the sheet so the teacher can correct it and resubmit. The review comment is shared with the teacher and kept in the audit trail.'
            }
            confirmLabel={
              confirmDecision === 'ACCEPTED'
                ? 'Accept results'
                : 'Return for correction'
            }
            danger={confirmDecision === 'RETURNED_FOR_CORRECTION'}
            busy={reviewing}
            onConfirm={onConfirmReview}
            onCancel={onCancelConfirm}
          />
        </>
      )}
    </div>
  )
}

// Keep the imported status type referenced for documentation of the queue
// statuses accepted by the API.
export type { ResultSubmissionStatus }
