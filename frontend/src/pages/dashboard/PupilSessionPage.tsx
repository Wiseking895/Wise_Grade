import {
  Archive,
  ArrowLeft,
  BarChart3,
  CalendarCheck,
  ClipboardList,
  GraduationCap,
  HeartHandshake,
  Pencil,
  Search,
  ShieldCheck,
  Sparkles,
  UserRound,
  Users,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ApiError, apiAssetUrl } from '../../lib/api'
import { apiErrorMessage } from '../../lib/api-error-message'
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorNotice,
  LoadingPanel,
  Panel,
} from '../../components/ui'
import PupilPhotoField from '../../components/PupilPhotoField'
import PupilAssessmentModal from '../../components/PupilAssessmentModal'
import { formatScore } from '../../assessment/helpers'
import { formatDate, pupilName } from '../../lib/format'
import type { PreparedPupilPhoto } from '../../lib/images'
import {
  archivePupil,
  getPupil,
  getPupilPerformanceHistory,
  listPupils,
  removePupilPhoto,
  updatePupil,
  uploadPupilPhoto,
} from '../../schools/api'
import type {
  Pupil,
  PupilDetail,
  PupilPerformanceHistory,
  PupilStatus,
} from '../../schools/types'
import { useSchool } from '../../schools/use-school'

const STATUS_META: Record<
  PupilStatus,
  { label: string; tone: 'success' | 'warning' | 'neutral'; dot: string }
> = {
  ACTIVE: { label: 'Active', tone: 'success', dot: 'bg-gradely-green' },
  INACTIVE: { label: 'Suspended', tone: 'warning', dot: 'bg-gradely-gold' },
  ARCHIVED: { label: 'Withdrawn', tone: 'neutral', dot: 'bg-red-500' },
}

function StatusDot({ status }: { status: PupilStatus }) {
  const meta = STATUS_META[status]

  return (
    <span
      role="status"
      aria-label={`Status: ${meta.label}`}
      title={`Status: ${meta.label}`}
      className="absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-full border border-white bg-white/95 px-2 py-0.5 text-[11px] font-semibold text-gradely-text shadow-sm"
    >
      <span className={`size-2.5 rounded-full ${meta.dot}`} />
      {meta.label}
    </span>
  )
}

/** Compact search-and-switch control shown above the pupil card. */
function PupilSwitcher({
  schoolId,
  currentPupilId,
}: {
  schoolId: string
  currentPupilId: string
}) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Pupil[]>([])
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !schoolId) return

    let cancelled = false
    const handle = window.setTimeout(async () => {
      setLoading(true)

      try {
        const response = await listPupils(schoolId, {
          q: query.trim() || undefined,
          pageSize: 50,
        })

        if (!cancelled) {
          setResults(response.pupils)
          setError(null)
          setLoaded(true)
        }
      } catch (cause) {
        if (!cancelled) {
          setError(apiErrorMessage(cause, 'Could not load pupils.'))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 200)

    return () => {
      cancelled = true
      window.clearTimeout(handle)
    }
  }, [open, query, schoolId])

  function select(pupil: Pupil) {
    setOpen(false)
    setQuery('')
    navigate(`/dashboard/pupils/${pupil.id}`)
  }

  return (
    <div className="relative">
      <Button
        variant="secondary"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((current) => !current)}
      >
        <Users aria-hidden="true" className="size-4" />
        Switch pupil
      </Button>

      {open ? (
        <div className="absolute left-0 z-30 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">
          <label
            htmlFor="pupil-switch-search"
            className="block text-xs font-semibold text-gradely-text"
          >
            Find a pupil
          </label>
          <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-2.5">
            <Search aria-hidden="true" className="size-4 text-gradely-muted" />
            <input
              id="pupil-switch-search"
              autoFocus
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setOpen(false)
              }}
              placeholder="Name or admission number"
              className="w-full bg-transparent py-2 text-sm focus:outline-none"
            />
          </div>

          {loading ? (
            <p className="mt-3 text-xs text-gradely-muted">Searching…</p>
          ) : null}
          {error ? (
            <p role="alert" className="mt-3 text-xs font-medium text-red-700">
              {error}
            </p>
          ) : null}

          <ul role="listbox" className="mt-2 max-h-72 space-y-1 overflow-y-auto">
            {results.map((pupil) => {
              const meta = STATUS_META[pupil.status]

              return (
                <li key={pupil.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={pupil.id === currentPupilId}
                    onClick={() => select(pupil)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left text-sm transition-colors hover:bg-gradely-light ${
                      pupil.id === currentPupilId ? 'bg-gradely-light' : ''
                    }`}
                  >
                    <span className="relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gradely-light">
                      {pupil.photoUrl ? (
                        <img
                          src={apiAssetUrl(pupil.photoUrl)}
                          alt=""
                          crossOrigin="use-credentials"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <UserRound
                          aria-hidden="true"
                          className="size-4 text-gradely-muted"
                        />
                      )}
                      <span
                        aria-hidden="true"
                        title={meta.label}
                        className={`absolute right-0 top-0 size-2.5 rounded-full border border-white ${meta.dot}`}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-gradely-text">
                        {pupilName(pupil)}
                      </span>
                      <span className="block truncate text-xs text-gradely-muted">
                        {pupil.admissionNumber}
                        {pupil.currentClassName
                          ? ` · ${pupil.currentClassName}`
                          : ''}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>

          {loaded && !loading && results.length === 0 ? (
            <p className="mt-2 px-2 text-xs text-gradely-muted">
              No pupils match this search.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

type Section = 'overview' | 'performance'

export default function PupilSessionPage() {
  const { schoolId, role } = useSchool()
  const { pupilId } = useParams<{ pupilId: string }>()
  const navigate = useNavigate()

  const [pupil, setPupil] = useState<PupilDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [section, setSection] = useState<Section>('overview')
  const [performance, setPerformance] = useState<PupilPerformanceHistory | null>(
    null,
  )
  const [performanceLoading, setPerformanceLoading] = useState(false)
  const [performanceError, setPerformanceError] = useState<string | null>(null)

  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [pendingPhoto, setPendingPhoto] = useState<PreparedPupilPhoto | null>(
    null,
  )

  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [withdrawBusy, setWithdrawBusy] = useState(false)

  const [statusBusy, setStatusBusy] = useState(false)
  const [assessmentOpen, setAssessmentOpen] = useState(false)

  // Pupil-record management stays with the assigned class teacher and school
  // administrator. A subject teacher may open the profile and enter SBA for
  // their own subjects, but never manages the pupil record itself.
  const canManage = role === 'CLASS_TEACHER' || role === 'SCHOOL_ADMIN'
  const isSubjectTeacher = role === 'SUBJECT_TEACHER'
  const canEnterAssessment = canManage || isSubjectTeacher

  const load = useCallback(async () => {
    if (!schoolId || !pupilId) return

    setLoading(true)

    try {
      const { pupil: result } = await getPupil(schoolId, pupilId)
      setPupil(result)
      setError(null)
    } catch (cause) {
      setPupil(null)
      setError(apiErrorMessage(cause, 'Could not load this pupil.'))
    } finally {
      setLoading(false)
    }
  }, [schoolId, pupilId])

  useEffect(() => {
    // The route parameter is the single source of truth for the selected pupil.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSection('overview')
    setPerformance(null)
    setPerformanceError(null)
    setPendingPhoto(null)
    void load()
  }, [load])

  const loadPerformance = useCallback(async () => {
    if (!schoolId || !pupilId) return

    setPerformanceLoading(true)
    setPerformanceError(null)

    try {
      const { performance: result } = await getPupilPerformanceHistory(
        schoolId,
        pupilId,
      )
      setPerformance(result)
    } catch (cause) {
      setPerformanceError(apiErrorMessage(cause, 'Could not load performance.'))
    } finally {
      setPerformanceLoading(false)
    }
  }, [schoolId, pupilId])

  function openSection(next: Section) {
    setSection(next)
    if (next === 'performance' && performance === null) {
      void loadPerformance()
    }
  }

  async function savePhoto() {
    if (!schoolId || !pupilId || !pendingPhoto) return

    setPhotoBusy(true)
    setPhotoError(null)

    try {
      const { pupil: updated } = await uploadPupilPhoto(schoolId, pupilId, {
        mimeType: pendingPhoto.mimeType,
        base64: pendingPhoto.base64,
        originalName: pendingPhoto.originalName,
      })
      setPupil(updated)
      URL.revokeObjectURL(pendingPhoto.previewUrl)
      setPendingPhoto(null)
    } catch (cause) {
      setPhotoError(
        cause instanceof ApiError
          ? cause.message
          : 'Could not upload the photograph.',
      )
    } finally {
      setPhotoBusy(false)
    }
  }

  function discardPhoto() {
    if (pendingPhoto) {
      URL.revokeObjectURL(pendingPhoto.previewUrl)
    }
    setPendingPhoto(null)
  }

  async function removePhoto() {
    if (!schoolId || !pupilId) return

    setPhotoBusy(true)
    setPhotoError(null)

    try {
      const { pupil: updated } = await removePupilPhoto(schoolId, pupilId)
      setPupil(updated)
    } catch (cause) {
      setPhotoError(
        cause instanceof ApiError
          ? cause.message
          : 'Could not remove the photograph.',
      )
    } finally {
      setPhotoBusy(false)
    }
  }

  async function toggleStatus() {
    if (!schoolId || !pupilId || !pupil) return

    const next: PupilStatus =
      pupil.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE'

    setStatusBusy(true)

    try {
      const { pupil: updated } = await updatePupil(schoolId, pupilId, {
        firstName: pupil.firstName,
        lastName: pupil.lastName,
        otherNames: pupil.otherNames,
        admissionNumber: pupil.admissionNumber,
        gender: pupil.gender,
        dateOfBirth: pupil.dateOfBirth ?? undefined,
        status: next,
      })
      setPupil(updated)
    } catch (cause) {
      setError(apiErrorMessage(cause, 'Could not update the status.'))
    } finally {
      setStatusBusy(false)
    }
  }

  async function withdraw() {
    if (!schoolId || !pupilId) return

    setWithdrawBusy(true)

    try {
      const { pupil: updated } = await archivePupil(schoolId, pupilId)
      setPupil(updated)
      setWithdrawOpen(false)
    } catch (cause) {
      setError(apiErrorMessage(cause, 'Could not withdraw this pupil.'))
    } finally {
      setWithdrawBusy(false)
    }
  }

  if (loading) {
    return <LoadingPanel label="Loading pupil…" />
  }

  if (error || !pupil) {
    return (
      <div className="space-y-4">
        <ErrorNotice message={error ?? 'Pupil not found'} onRetry={() => void load()} />
        <Button variant="secondary" onClick={() => navigate('/dashboard/pupils')}>
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back to pupils
        </Button>
      </div>
    )
  }

  const meta = STATUS_META[pupil.status]
  const fullName = pupilName(pupil)
  const firstEnrollment = [...pupil.enrollments].sort((a, b) =>
    a.startedOn.localeCompare(b.startedOn),
  )[0]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" onClick={() => navigate('/dashboard/pupils')}>
          <ArrowLeft aria-hidden="true" className="size-4" />
          All pupils
        </Button>
        {schoolId ? (
          <PupilSwitcher schoolId={schoolId} currentPupilId={pupil.id} />
        ) : null}
      </div>

      {/* Pupil profile card */}
      <section className="relative overflow-hidden rounded-3xl border border-slate-200 bg-gradely-white shadow-sm">
        <div
          aria-hidden="true"
          className="h-1.5 bg-gradient-to-r from-gradely-navy via-gradely-blue to-gradely-green"
        />
        <div className="p-5 pt-10 sm:p-8 sm:pt-10">
          <StatusDot status={pupil.status} />

          <div className="grid gap-6 lg:grid-cols-[10rem_minmax(0,1fr)] xl:grid-cols-[10rem_minmax(0,1fr)_19rem] xl:items-start">
            {/* Exactly one photograph for the whole card. */}
            <div className="mx-auto w-32 sm:w-40 lg:mx-0">
              <div className="relative flex aspect-[4/5] w-full items-center justify-center overflow-hidden rounded-2xl border border-slate-200 bg-gradely-light">
                {pendingPhoto ? (
                  <img
                    src={pendingPhoto.previewUrl}
                    alt={`New photograph of ${fullName}`}
                    className="h-full w-full object-cover"
                  />
                ) : pupil.photoUrl ? (
                  <img
                    src={apiAssetUrl(pupil.photoUrl)}
                    alt={fullName}
                    crossOrigin="use-credentials"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <UserRound
                    aria-hidden="true"
                    className="size-16 text-gradely-muted"
                  />
                )}
              </div>
            </div>

            <div className="min-w-0 text-center lg:text-left">
              <h1 className="text-2xl font-extrabold tracking-tight text-gradely-navy sm:text-3xl">
                {fullName}
              </h1>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2 lg:justify-start">
                <Badge tone={meta.tone}>{meta.label}</Badge>
                {pupil.currentClassName ? (
                  <span className="text-sm font-medium text-gradely-muted">
                    {pupil.currentClassName}
                  </span>
                ) : null}
              </div>

              <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 text-left text-sm sm:grid-cols-3">
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Admission No.
                  </dt>
                  <dd className="truncate font-medium text-gradely-text">
                    {pupil.admissionNumber}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Gender
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {pupil.gender ? titleCase(pupil.gender) : '—'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Date of birth
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {formatDate(pupil.dateOfBirth)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Current class
                  </dt>
                  <dd className="truncate font-medium text-gradely-text">
                    {pupil.currentClassName ?? 'Not enrolled'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Admitted
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {firstEnrollment
                      ? formatDate(firstEnrollment.startedOn)
                      : '—'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Registered
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {formatDate(pupil.createdAt)}
                  </dd>
                </div>
              </dl>
            </div>

            {canManage ? (
              <div className="min-w-0 lg:col-span-2 xl:col-span-1">
                <PupilPhotoField
                  pupilName={fullName}
                  currentUrl={pupil.photoUrl}
                  pending={pendingPhoto}
                  onChange={setPendingPhoto}
                  onRemoveSaved={() => void removePhoto()}
                  disabled={photoBusy}
                  hidePreview
                />
                {pendingPhoto ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      loading={photoBusy}
                      onClick={() => void savePhoto()}
                    >
                      Save photograph
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={discardPhoto}
                    >
                      Discard
                    </Button>
                  </div>
                ) : null}
                {photoError ? (
                  <p role="alert" className="mt-2 text-xs font-medium text-red-700">
                    {photoError}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* Two-column action layout. A subject teacher only sees the individual
          Assessment entry point; every other profile section belongs to the
          class teacher or school administrator. */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-3">
          <ActionButton
            icon={ClipboardList}
            label="Assessment"
            onClick={() => setAssessmentOpen(true)}
          />
          {!isSubjectTeacher ? (
            <>
              <ActionButton
                icon={Pencil}
                label="Edit"
                onClick={() =>
                  navigate(`/dashboard/pupils?edit=${pupil.id}`)
                }
              />
              <ActionButton
                icon={HeartHandshake}
                label="Attitude"
                onClick={() =>
                  navigate(
                    `/dashboard/attitude?pupilId=${pupil.id}${
                      pupil.currentClassId
                        ? `&classId=${pupil.currentClassId}`
                        : ''
                    }`,
                  )
                }
              />
              <ActionButton
                icon={Sparkles}
                label="Interest"
                onClick={() =>
                  navigate(
                    `/dashboard/interest?pupilId=${pupil.id}${
                      pupil.currentClassId
                        ? `&classId=${pupil.currentClassId}`
                        : ''
                    }`,
                  )
                }
              />
              <ActionButton
                icon={CalendarCheck}
                label="Attendance"
                onClick={() =>
                  navigate(
                    `/dashboard/attendance?pupilId=${pupil.id}${
                      pupil.currentClassId
                        ? `&classId=${pupil.currentClassId}`
                        : ''
                    }`,
                  )
                }
              />
            </>
          ) : null}
        </div>

        {!isSubjectTeacher ? (
          <div className="space-y-3">
            <ActionButton
              icon={BarChart3}
              label="Performance"
              active={section === 'performance'}
              onClick={() => openSection('performance')}
            />
            <ActionButton
              icon={Archive}
              label="Withdraw"
              tone="danger"
              disabled={pupil.status === 'ARCHIVED'}
              onClick={() => setWithdrawOpen(true)}
            />
            <ActionButton
              icon={ShieldCheck}
              label="Conduct"
              onClick={() =>
                navigate(
                  `/dashboard/conduct?pupilId=${pupil.id}${
                    pupil.currentClassId
                      ? `&classId=${pupil.currentClassId}`
                      : ''
                  }`,
                )
              }
            />
          </div>
        ) : null}
      </div>

      {/* Status management */}
      {canManage && pupil.status !== 'ARCHIVED' ? (
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-gradely-text">
                Status
              </h2>
              <p className="mt-1 text-sm text-gradely-muted">
                {pupil.status === 'ACTIVE'
                  ? 'This pupil is active. Suspend them to pause enrolment.'
                  : 'This pupil is suspended. Reactivate to restore enrolment.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {role === 'CLASS_TEACHER' ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    navigate(`/dashboard/pupils?move=${pupil.id}`)
                  }
                >
                  Move class
                </Button>
              ) : null}
              <Button
                variant="secondary"
                loading={statusBusy}
                onClick={() => void toggleStatus()}
              >
                {pupil.status === 'ACTIVE'
                  ? 'Suspend pupil'
                  : 'Reactivate pupil'}
              </Button>
            </div>
          </div>
        </Panel>
      ) : null}

      {pupil.status === 'ARCHIVED' ? (
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          This pupil is withdrawn. Their profile, enrollments, scores and reports
          are retained for historical records.
        </p>
      ) : null}

      {/* Performance view */}
      {section === 'performance' ? (
        <PerformancePanel
          performance={performance}
          loading={performanceLoading}
          error={performanceError}
          onRetry={() => void loadPerformance()}
          onBack={() => setSection('overview')}
        />
      ) : null}

      <ConfirmDialog
        open={withdrawOpen}
        title="Withdraw this pupil?"
        description={`${fullName} will be marked as Withdrawn. Their records, academic history and reports are retained and remain available.`}
        confirmLabel="Withdraw pupil"
        danger
        busy={withdrawBusy}
        onConfirm={() => void withdraw()}
        onCancel={() => setWithdrawOpen(false)}
      />

      {schoolId ? (
        <PupilAssessmentModal
          open={assessmentOpen}
          schoolId={schoolId}
          pupil={pupil}
          canEdit={canEnterAssessment}
          onClose={() => setAssessmentOpen(false)}
        />
      ) : null}
    </div>
  )
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase()
}

function ActionButton({
  icon: Icon,
  label,
  onClick,
  tone = 'default',
  active = false,
  disabled = false,
}: {
  icon: typeof GraduationCap
  label: string
  onClick: () => void
  tone?: 'default' | 'danger'
  active?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      disabled={disabled}
      className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3.5 text-left text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        active
          ? 'border-gradely-blue bg-gradely-blue/10 text-gradely-navy'
          : tone === 'danger'
            ? 'border-red-200 bg-white text-red-700 hover:bg-red-50'
            : 'border-slate-200 bg-white text-gradely-text hover:bg-gradely-light'
      }`}
    >
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      {label}
    </button>
  )
}

function PerformancePanel({
  performance,
  loading,
  error,
  onRetry,
  onBack,
}: {
  performance: PupilPerformanceHistory | null
  loading: boolean
  error: string | null
  onRetry: () => void
  onBack: () => void
}) {
  const [detail, setDetail] = useState<{
    className: string
    subjectName: string
    average: number | null
    termCount: number
    terms: PupilPerformanceHistory['classes'][number]['subjects'][number]['terms']
  } | null>(null)

  if (loading) {
    return <LoadingPanel label="Loading performance…" />
  }

  if (error) {
    return <ErrorNotice message={error} onRetry={onRetry} />
  }

  if (!performance || performance.classes.length === 0) {
    return (
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-gradely-text">Performance</h2>
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden="true" className="size-4" />
            Back
          </Button>
        </div>
        <p className="mt-2 text-sm text-gradely-muted">
          No academic performance history is available for this pupil yet.
        </p>
      </Panel>
    )
  }

  // Union of all subjects across the pupil's classes, preserving first-seen order.
  const subjectColumns: Array<{ subjectId: string; subjectName: string }> = []
  const seen = new Set<string>()

  for (const cls of performance.classes) {
    for (const subject of cls.subjects) {
      if (!seen.has(subject.subjectId)) {
        seen.add(subject.subjectId)
        subjectColumns.push({
          subjectId: subject.subjectId,
          subjectName: subject.subjectName,
        })
      }
    }
  }

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-gradely-text">Performance</h2>
          <p className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
            Subjects / Av. Score for 3 Terms
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back
        </Button>
      </div>

      <div className="mt-4 max-w-full overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-20 border border-slate-200 bg-gradely-light px-3 py-2 text-left font-semibold text-gradely-text">
                Class
              </th>
              {subjectColumns.map((subject) => (
                <th
                  key={subject.subjectId}
                  className="sticky top-0 z-10 border border-slate-200 bg-gradely-light px-3 py-2 text-left font-semibold text-gradely-text"
                >
                  {subject.subjectName}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {performance.classes.map((cls) => (
              <tr key={cls.classId}>
                <td className="sticky left-0 z-10 border border-slate-200 bg-white px-3 py-2 font-semibold text-gradely-text">
                  {cls.className}
                  <span className="block text-xs font-normal text-gradely-muted">
                    {cls.academicYearName}
                  </span>
                </td>
                {subjectColumns.map((subject) => {
                  const cell = cls.subjects.find(
                    (s) => s.subjectId === subject.subjectId,
                  )

                  return (
                    <td
                      key={subject.subjectId}
                      className="border border-slate-200 px-3 py-2 text-gradely-text"
                    >
                      {cell && cell.average !== null ? (
                        <button
                          type="button"
                          onClick={() =>
                            setDetail({
                              className: cls.className,
                              subjectName: subject.subjectName,
                              average: cell.average,
                              termCount: cell.termCount,
                              terms: cell.terms,
                            })
                          }
                          className="font-semibold text-gradely-navy underline decoration-gradely-blue/30 underline-offset-2 hover:text-gradely-blue"
                          title="View term scores"
                        >
                          {formatScore(cell.average)} — {cell.termCount}{' '}
                          {cell.termCount === 1 ? 'term' : 'terms'}
                        </button>
                      ) : (
                        <span className="text-gradely-muted">—</span>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {detail ? (
        <div className="mt-4 rounded-xl border border-slate-200 bg-gradely-light/60 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold text-gradely-text">
              {detail.subjectName} · {detail.className}
            </h3>
            <button
              type="button"
              onClick={() => setDetail(null)}
              className="text-xs font-semibold text-gradely-navy underline underline-offset-2"
            >
              Close
            </button>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {detail.terms.map((term) => (
              <div key={term.academicTermId}>
                <dt className="text-xs text-gradely-muted">{term.termName}</dt>
                <dd className="font-medium text-gradely-text">
                  {term.score === null ? '—' : formatScore(term.score)}
                </dd>
              </div>
            ))}
            <div>
              <dt className="text-xs text-gradely-muted">Three-term average</dt>
              <dd className="font-bold text-gradely-navy">
                {detail.average === null ? '—' : formatScore(detail.average)} —{' '}
                {detail.termCount}{' '}
                {detail.termCount === 1 ? 'term' : 'terms'}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}
    </Panel>
  )
}
