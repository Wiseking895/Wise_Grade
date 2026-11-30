import {
  Archive,
  ArrowLeft,
  BarChart3,
  ClipboardList,
  GraduationCap,
  HeartHandshake,
  Pencil,
  ShieldCheck,
  Sparkles,
  UserRound,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  ApiError,
  apiAssetUrl,
} from '../../lib/api'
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
import { formatDate, pupilName } from '../../lib/format'
import type { PreparedPupilPhoto } from '../../lib/images'
import {
  archivePupil,
  getPupil,
  getPupilPerformanceHistory,
  removePupilPhoto,
  updatePupil,
  uploadPupilPhoto,
} from '../../schools/api'
import type {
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
      className={`absolute right-3 top-3 flex items-center gap-1.5 rounded-full border border-white bg-white/90 px-2 py-0.5 text-[11px] font-semibold text-gradely-text shadow-sm`}
    >
      <span className={`size-2.5 rounded-full ${meta.dot}`} />
      {meta.label}
    </span>
  )
}

type Section =
  | 'overview'
  | 'performance'
  | 'attitude'
  | 'interest'
  | 'conduct'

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

  const canManage =
    role === 'CLASS_TEACHER' || role === 'SCHOOL_ADMIN'

  const load = useCallback(async () => {
    if (!schoolId || !pupilId) return

    try {
      const { pupil: result } = await getPupil(schoolId, pupilId)
      setPupil(result)
      setError(null)
    } catch (cause) {
      setError(apiErrorMessage(cause, 'Could not load this pupil.'))
    } finally {
      setLoading(false)
    }
  }, [schoolId, pupilId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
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

  return (
    <div className="space-y-6">
      <Button variant="ghost" onClick={() => navigate('/dashboard/pupils')}>
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to pupils
      </Button>

      {/* Pupil profile card */}
      <section className="relative overflow-hidden rounded-3xl border border-slate-200 bg-gradely-white shadow-sm">
        <div
          aria-hidden="true"
          className="h-1.5 bg-gradient-to-r from-gradely-navy via-gradely-blue to-gradely-green"
        />
        <div className="p-6 sm:p-8">
          <StatusDot status={pupil.status} />

          <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-center">
            <div className="relative flex size-40 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-slate-200 bg-gradely-light">
              {pupil.photoUrl ? (
                <img
                  src={apiAssetUrl(pupil.photoUrl)}
                  alt={fullName}
                  crossOrigin="use-credentials"
                  className="h-full w-full object-cover"
                />
              ) : (
                <UserRound
                  aria-hidden="true"
                  className="size-20 text-gradely-muted"
                />
              )}
            </div>

            <div className="min-w-0 flex-1 text-center sm:text-left">
              <h1 className="text-2xl font-extrabold tracking-tight text-gradely-navy">
                {fullName}
              </h1>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                <Badge tone={meta.tone}>{meta.label}</Badge>
                {pupil.currentClassName ? (
                  <span className="text-sm text-gradely-muted">
                    {pupil.currentClassName}
                  </span>
                ) : null}
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Admission No.
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {pupil.admissionNumber}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Gender
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {pupil.gender ?? '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Date of birth
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {formatDate(pupil.dateOfBirth)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Current class
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {pupil.currentClassName ?? 'Not enrolled'}
                  </dd>
                </div>
                <div>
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
              <div className="shrink-0">
                <PupilPhotoField
                  pupilName={fullName}
                  currentUrl={pupil.photoUrl}
                  pending={pendingPhoto}
                  onChange={setPendingPhoto}
                  onRemoveSaved={() => void removePhoto()}
                />
                {pendingPhoto ? (
                  <Button
                    type="button"
                    className="mt-3 w-full"
                    loading={photoBusy}
                    onClick={() => void savePhoto()}
                  >
                    Save photograph
                  </Button>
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

      {/* Two-column action layout */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-3">
          <ActionButton
            icon={ClipboardList}
            label="Assessment"
            onClick={() => navigate('/dashboard/assessments/scores')}
          />
          <ActionButton
            icon={Pencil}
            label="Edit"
            onClick={() => navigate('/dashboard/pupils', { state: { editPupilId: pupil.id } })}
          />
          <ActionButton
            icon={HeartHandshake}
            label="Attitude"
            active={section === 'attitude'}
            onClick={() => navigate('/dashboard/attitude')}
          />
          <ActionButton
            icon={Sparkles}
            label="Interest"
            active={section === 'interest'}
            onClick={() => navigate('/dashboard/interest')}
          />
        </div>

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
            onClick={() => setWithdrawOpen(true)}
          />
          <ActionButton
            icon={ShieldCheck}
            label="Conduct"
            active={section === 'conduct'}
            onClick={() => navigate('/dashboard/conduct')}
          />
        </div>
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
            <Button
              variant="secondary"
              loading={statusBusy}
              onClick={() => void toggleStatus()}
            >
              {pupil.status === 'ACTIVE' ? 'Suspend pupil' : 'Reactivate pupil'}
            </Button>
          </div>
        </Panel>
      ) : null}

      {/* Performance view */}
      {section === 'performance' ? (
        <PerformancePanel
          performance={performance}
          loading={performanceLoading}
          error={performanceError}
          onRetry={() => void loadPerformance()}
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
    </div>
  )
}

function ActionButton({
  icon: Icon,
  label,
  onClick,
  tone = 'default',
  active = false,
}: {
  icon: typeof GraduationCap
  label: string
  onClick: () => void
  tone?: 'default' | 'danger'
  active?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left text-sm font-semibold transition-colors ${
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
}: {
  performance: PupilPerformanceHistory | null
  loading: boolean
  error: string | null
  onRetry: () => void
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
        <h2 className="text-lg font-bold text-gradely-text">Performance</h2>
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
        <h2 className="text-lg font-bold text-gradely-text">Performance</h2>
        <span className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
          Subjects / Av. Score for 3 Terms
        </span>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 border border-slate-200 bg-gradely-light px-3 py-2 text-left font-semibold text-gradely-text">
                Class
              </th>
              {subjectColumns.map((subject) => (
                <th
                  key={subject.subjectId}
                  className="border border-slate-200 bg-gradely-light px-3 py-2 text-left font-semibold text-gradely-text"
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
                  const value =
                    cell && cell.average !== null
                      ? `${cell.average} — ${cell.termCount} ${cell.termCount === 1 ? 'term' : 'terms'}`
                      : '—'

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
                        >
                          {cell.average}
                        </button>
                      ) : (
                        <span className="text-gradely-muted">{value}</span>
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
                  {term.score ?? '—'}
                </dd>
              </div>
            ))}
            <div>
              <dt className="text-xs text-gradely-muted">Average</dt>
              <dd className="font-bold text-gradely-navy">
                {detail.average} — {detail.termCount}{' '}
                {detail.termCount === 1 ? 'term' : 'terms'}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}
    </Panel>
  )
}
