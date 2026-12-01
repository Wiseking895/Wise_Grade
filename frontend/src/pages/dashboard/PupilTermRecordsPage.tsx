import {
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useSearchParams } from 'react-router-dom'
import AutoSaveIndicator from '../../components/AutoSaveIndicator'
import FormField from '../../components/FormField'
import {
  Badge,
  Button,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  PageHeader,
  Panel,
  SelectField,
  TextareaField,
} from '../../components/ui'
import { useAutoSave, type UseAutoSaveResult } from '../../lib/use-auto-save'
import {
  getReportEligibility,
  listReportClasses,
  listReportInputs,
  upsertReportInput,
} from '../../reports/api'
import { PAGE_COPY } from '../../reports/term-record-copy'
import type { ReportClass } from '../../reports/types'
import {
  buildAttendancePlan,
  buildTextPlan,
  completionSummary,
  initialDaysOpened,
  isRowComplete,
  parseWholeNumber,
  rowsFromInputs,
  TEXT_FIELD,
  TEXT_SAVED_FIELD,
  type TermRecordKind,
  type TermRecordRow,
  type TextRecordKind,
} from '../../reports/term-records'
import { useAcademicTerms } from '../../reports/use-academic-terms'
import { useSchool } from '../../schools/use-school'

/** Attendance, Interest, Conduct and Attitude are entered per pupil. */
export type PupilTermRecordKind = Exclude<TermRecordKind, 'remarks'>

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback
}

function savedLabel(value: string | null): string | null {
  if (!value) return null

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return null

  return date.toLocaleString('en-GB')
}

/** Keeps the parent navigation guard pointed at the mounted editor. */
function useRegisterFlush(
  flush: () => Promise<boolean>,
  register: (flush: (() => Promise<boolean>) | null) => void,
) {
  useEffect(() => {
    register(flush)

    return () => register(null)
  }, [flush, register])
}

/**
 * Shared frame for one pupil's working interface. It mirrors the Assessment
 * flow: the pupil is opened directly, the class/term never change underneath
 * the editor, and moving to another pupil is explicit.
 */
function PupilEditorFrame({
  kind,
  row,
  position,
  total,
  rows,
  className,
  termLabel,
  autoSave,
  onOpenPupil,
  onBack,
  children,
}: {
  kind: PupilTermRecordKind
  row: TermRecordRow
  position: number
  total: number
  rows: TermRecordRow[]
  className: string
  termLabel: string
  autoSave: UseAutoSaveResult
  onOpenPupil: (pupilId: string) => void
  onBack: () => void
  children: ReactNode
}) {
  const copy = PAGE_COPY[kind]
  const Icon = copy.icon
  const previous = position > 0 ? rows[position - 1] : undefined
  const next = position >= 0 && position < total - 1 ? rows[position + 1] : undefined
  const complete = isRowComplete(kind, row)
  const updated = savedLabel(row.savedAt)

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <Button variant="ghost" size="sm" onClick={onBack}>
                <ArrowLeft aria-hidden="true" className="size-4" />
                All pupils
              </Button>
              <h2 className="mt-2 flex min-w-0 items-start gap-2 text-xl font-extrabold tracking-tight text-gradely-navy sm:text-2xl">
                <Icon
                  aria-hidden="true"
                  className="mt-0.5 size-5 shrink-0 text-gradely-blue"
                />
                <span className="min-w-0 break-words">{row.pupilName}</span>
              </h2>
              <p className="mt-1 break-words text-sm text-gradely-muted">
                {className || 'Class'}
                {termLabel ? ` · ${termLabel}` : ''}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge tone={complete ? 'success' : 'warning'}>
                  {complete ? 'Recorded' : 'Missing'}
                </Badge>
                <span className="text-xs text-gradely-muted">
                  Pupil {position + 1} of {total}
                </span>
                {updated ? (
                  <span className="inline-flex items-center gap-1 text-xs text-gradely-muted">
                    <CheckCircle2
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-gradely-green"
                    />
                    Last saved {updated}
                  </span>
                ) : (
                  <span className="text-xs text-gradely-muted">
                    No saved entry yet
                  </span>
                )}
              </div>
            </div>

            <AutoSaveIndicator
              {...autoSave}
              onRetry={() => void autoSave.retry()}
            />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
            <div className="col-span-2 min-w-0 sm:order-1 sm:col-span-1">
              <SelectField
                label="Pupil"
                value={row.pupilId}
                onChange={(event) => onOpenPupil(event.target.value)}
                hint="Switching pupil saves any pending edit first."
              >
                {rows.map((item) => (
                  <option key={item.pupilId} value={item.pupilId}>
                    {item.pupilName}
                  </option>
                ))}
              </SelectField>
            </div>
            <Button
              variant="secondary"
              className="w-full sm:order-2 sm:w-auto"
              disabled={!previous}
              onClick={() => previous && onOpenPupil(previous.pupilId)}
            >
              <ChevronLeft aria-hidden="true" className="size-4" />
              Previous
            </Button>
            <Button
              variant="secondary"
              className="w-full sm:order-3 sm:w-auto"
              disabled={!next}
              onClick={() => next && onOpenPupil(next.pupilId)}
            >
              Next
              <ChevronRight aria-hidden="true" className="size-4" />
            </Button>
          </div>
        </div>
      </Panel>

      <Panel>
        {!row.eligible ? (
          <p className="mb-4 break-words rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 p-3 text-xs font-medium text-[#7a5400]">
            Report generation would currently skip this pupil
            {row.failureMessage ? `: ${row.failureMessage}` : '.'}
          </p>
        ) : null}
        {children}
      </Panel>
    </div>
  )
}

/** Attendance uses two linked fields, so both save together. */
function AttendanceEditor({
  row,
  rows,
  className,
  termLabel,
  schoolId,
  yearId,
  termId,
  classId,
  onSaved,
  onRegisterFlush,
  onOpenPupil,
  onBack,
  position,
}: {
  row: TermRecordRow
  rows: TermRecordRow[]
  className: string
  termLabel: string
  schoolId: string
  yearId: string
  termId: string
  classId: string
  onSaved: (pupilId: string, patch: Partial<TermRecordRow>) => void
  onRegisterFlush: (flush: (() => Promise<boolean>) | null) => void
  onOpenPupil: (pupilId: string) => void
  onBack: () => void
  position: number
}) {
  // A pupil with no saved total inherits the class total so the teacher never
  // has to retype it. It is still stored on this pupil's own record.
  const fallbackTotal = useMemo(() => initialDaysOpened(rows), [rows])
  const [daysOpened, setDaysOpened] = useState(
    () => row.daysOpened || fallbackTotal,
  )
  const [daysAttended, setDaysAttended] = useState(() => row.daysAttended)

  const draft = useMemo(
    () => ({ daysOpened, daysAttended }),
    [daysOpened, daysAttended],
  )
  const plan = useMemo(
    () =>
      buildAttendancePlan(daysOpened, [
        { ...row, daysOpened, daysAttended },
      ]),
    [row, daysOpened, daysAttended],
  )
  const planRow = plan.rows[0]
  const canSave = plan.valid

  const autoSave = useAutoSave<{ daysOpened: string; daysAttended: string }>({
    value: draft,
    canSave,
    save: async (value) => {
      const opened = parseWholeNumber(value.daysOpened, {
        label: 'School days in the term',
        min: 1,
        max: 400,
      }).value
      const attended = parseWholeNumber(value.daysAttended, {
        label: 'Days present',
        min: 0,
        max: 400,
      }).value

      if (opened === null) return

      const response = await upsertReportInput(schoolId, {
        academicYearId: yearId,
        academicTermId: termId,
        classId,
        pupilId: row.pupilId,
        daysOpened: opened,
        daysAttended: attended,
      })

      onSaved(row.pupilId, {
        daysOpened: String(opened),
        daysAttended: attended === null ? '' : String(attended),
        savedDaysOpened: opened,
        savedDaysAttended: attended,
        savedAt: response.input.updatedAt,
      })
    },
  })

  useRegisterFlush(autoSave.flush, onRegisterFlush)

  return (
    <PupilEditorFrame
      kind="attendance"
      row={row}
      position={position}
      total={rows.length}
      rows={rows}
      className={className}
      termLabel={termLabel}
      autoSave={autoSave}
      onOpenPupil={onOpenPupil}
      onBack={onBack}
    >
      <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
        <FormField
          label="School days in the term"
          type="number"
          inputMode="numeric"
          min={1}
          max={400}
          step={1}
          value={daysOpened}
          onChange={(event) => setDaysOpened(event.target.value)}
          onBlur={() => void autoSave.flush()}
          error={plan.totalError ?? undefined}
          hint="Saved with this pupil's attendance record."
          placeholder="e.g. 60"
        />
        <FormField
          label="Days present"
          type="number"
          inputMode="numeric"
          min={0}
          max={400}
          step={1}
          value={daysAttended}
          onChange={(event) => setDaysAttended(event.target.value)}
          onBlur={() => void autoSave.flush()}
          error={planRow?.error ?? undefined}
          hint="Leave blank when attendance is not recorded. A blank value is never saved as zero."
          placeholder="e.g. 58"
        />
      </div>

      <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gradely-muted">
        <span className="font-semibold text-gradely-text">Saved record:</span>
        {row.savedDaysOpened === null && row.savedDaysAttended === null ? (
          <span>No attendance saved for this pupil yet.</span>
        ) : (
          <span>
            {row.savedDaysAttended === null ? '--' : row.savedDaysAttended} of{' '}
            {row.savedDaysOpened ?? '--'} days present.
          </span>
        )}
      </p>
    </PupilEditorFrame>
  )
}

/** Interest, Conduct and Attitude save a single free-text field. */
function TextRecordEditor({
  kind,
  row,
  rows,
  className,
  termLabel,
  schoolId,
  yearId,
  termId,
  classId,
  onSaved,
  onRegisterFlush,
  onOpenPupil,
  onBack,
  position,
}: {
  kind: Exclude<TextRecordKind, 'remarks'>
  row: TermRecordRow
  rows: TermRecordRow[]
  className: string
  termLabel: string
  schoolId: string
  yearId: string
  termId: string
  classId: string
  onSaved: (pupilId: string, patch: Partial<TermRecordRow>) => void
  onRegisterFlush: (flush: (() => Promise<boolean>) | null) => void
  onOpenPupil: (pupilId: string) => void
  onBack: () => void
  position: number
}) {
  const copy = PAGE_COPY[kind]
  const field = TEXT_FIELD[kind]
  const savedField = TEXT_SAVED_FIELD[kind]
  const maxLength = 400
  const [draft, setDraft] = useState(() => row[field])

  const planRow = useMemo(() => {
    const plan = buildTextPlan(kind, [{ ...row, [field]: draft }])
    return plan.rows[0]
  }, [kind, row, field, draft])

  const canSave = planRow !== undefined && planRow.error === null

  const autoSave = useAutoSave<string>({
    value: draft,
    canSave,
    save: async (value) => {
      const trimmed = value.trim()
      const stored = trimmed === '' ? null : trimmed
      const response = await upsertReportInput(schoolId, {
        academicYearId: yearId,
        academicTermId: termId,
        classId,
        pupilId: row.pupilId,
        [field]: stored,
      })

      onSaved(row.pupilId, {
        [field]: trimmed,
        [savedField]: stored,
        savedAt: response.input.updatedAt,
      })
    },
  })

  useRegisterFlush(autoSave.flush, onRegisterFlush)

  return (
    <PupilEditorFrame
      kind={kind}
      row={row}
      position={position}
      total={rows.length}
      rows={rows}
      className={className}
      termLabel={termLabel}
      autoSave={autoSave}
      onOpenPupil={onOpenPupil}
      onBack={onBack}
    >
      <div className="max-w-2xl">
        <TextareaField
          label={copy.noun}
          rows={4}
          maxLength={maxLength}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void autoSave.flush()}
          error={planRow?.error ?? undefined}
          placeholder={`Describe this pupil's ${copy.noun.toLowerCase()} in the same free-text form used on the report card. Leave blank rather than inventing a note.`}
          hint={`${draft.length}/${maxLength} characters. Printed on the report card exactly as written.`}
        />
      </div>
    </PupilEditorFrame>
  )
}

function RosterCard({
  kind,
  row,
  onOpen,
}: {
  kind: PupilTermRecordKind
  row: TermRecordRow
  onOpen: () => void
}) {
  const complete = isRowComplete(kind, row)
  const summary =
    kind === 'attendance'
      ? row.savedDaysOpened === null && row.savedDaysAttended === null
        ? 'No saved attendance yet.'
        : `${row.savedDaysAttended === null ? '--' : row.savedDaysAttended} of ${
            row.savedDaysOpened ?? '--'
          } days present.`
      : row[TEXT_FIELD[kind]].trim() || 'No saved note yet.'

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full min-w-0 flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition-colors hover:border-gradely-blue/50 hover:bg-gradely-light/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gradely-blue/40"
    >
      <span className="flex min-w-0 items-start justify-between gap-2">
        <span className="min-w-0 break-words text-sm font-bold text-gradely-text">
          {row.pupilName}
        </span>
        <Badge tone={complete ? 'success' : 'warning'}>
          {complete ? 'Recorded' : 'Missing'}
        </Badge>
      </span>
      <span className="line-clamp-2 break-words text-sm text-gradely-muted">
        {summary}
      </span>
      {!row.eligible ? (
        <span className="break-words text-xs text-gradely-muted">
          Report generation would currently skip this pupil.
        </span>
      ) : null}
      <span className="text-xs font-semibold text-gradely-navy">
        Open pupil
      </span>
    </button>
  )
}

/**
 * Pupil-level Attendance, Interest, Conduct and Attitude.
 *
 * Opening `?pupilId=...` renders that pupil's editor directly, exactly like the
 * Assessment pupil session. Without a pupil id the same page shows the class
 * roster used to pick one. The class is never changed to fit a pupil; the
 * backend re-checks the class-teacher assignment on every save.
 */
export default function PupilTermRecordsPage({
  kind,
}: {
  kind: PupilTermRecordKind
}) {
  const copy = PAGE_COPY[kind]
  const { schoolId } = useSchool()
  const [searchParams, setSearchParams] = useSearchParams()

  const pupilId = searchParams.get('pupilId') ?? ''
  const classIdParam = searchParams.get('classId') ?? ''
  const termIdParam = searchParams.get('termId') ?? ''

  const {
    options,
    selectedTermId,
    loading: termsLoading,
    error: termsError,
    reload: reloadTerms,
  } = useAcademicTerms(schoolId)

  // The URL wins when it names a real term, so a refresh or a shared link
  // always reopens the same academic year and term.
  const urlTermId = options.some((option) => option.termId === termIdParam)
    ? termIdParam
    : ''
  const effectiveTermId = urlTermId || selectedTermId
  const term =
    options.find((option) => option.termId === effectiveTermId) ?? null

  const [classes, setClasses] = useState<ReportClass[]>([])
  const [classId, setClassId] = useState(classIdParam)
  const [className, setClassName] = useState('')
  const [rows, setRows] = useState<TermRecordRow[]>([])
  const [loadingClasses, setLoadingClasses] = useState(false)
  const [loadingRows, setLoadingRows] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [blockedMessage, setBlockedMessage] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const loadSequence = useRef(0)
  const flushRef = useRef<(() => Promise<boolean>) | null>(null)

  const registerFlush = useCallback(
    (flush: (() => Promise<boolean>) | null) => {
      flushRef.current = flush
    },
    [],
  )

  // A class switch must never leave a pending edit behind. The editor flushes
  // and the backend confirms before the route changes.
  const guardNavigation = useCallback(async (): Promise<boolean> => {
    const flush = flushRef.current

    if (!flush) return true

    const clean = await flush()

    if (!clean) {
      setBlockedMessage(
        'Your latest change has not been saved yet. Retry the save before leaving this pupil.',
      )
      return false
    }

    setBlockedMessage(null)
    return true
  }, [])

  const loadClasses = useCallback(async () => {
    if (!schoolId || !term) {
      setClasses([])
      return
    }

    try {
      setLoadingClasses(true)
      const response = await listReportClasses(
        schoolId,
        term.yearId,
        term.termId,
      )
      setClasses(response.classes)
      setClassId((current) => {
        if (response.classes.some((item) => item.id === classIdParam)) {
          return classIdParam
        }

        if (response.classes.some((item) => item.id === current)) {
          return current
        }

        return response.classes[0]?.id ?? ''
      })
    } catch (cause) {
      setClasses([])
      setError(
        errorMessage(cause, 'Could not load the classes available to you.'),
      )
    } finally {
      setLoadingClasses(false)
    }
  }, [schoolId, term, classIdParam])

  const loadRows = useCallback(async () => {
    const sequence = loadSequence.current + 1
    loadSequence.current = sequence

    if (!schoolId || !term || !classId) {
      setRows([])
      return
    }

    try {
      setLoadingRows(true)
      const [eligibilityResponse, inputsResponse] = await Promise.all([
        getReportEligibility(schoolId, {
          academicYearId: term.yearId,
          academicTermId: term.termId,
          classId,
        }),
        listReportInputs(schoolId, {
          academicTermId: term.termId,
          classId,
        }),
      ])

      if (sequence !== loadSequence.current) return

      setClassName(eligibilityResponse.eligibility.className)
      setRows(
        rowsFromInputs(
          eligibilityResponse.eligibility.pupils,
          inputsResponse.inputs,
        ),
      )
      setError(null)
    } catch (cause) {
      if (sequence !== loadSequence.current) return
      setRows([])
      setError(
        errorMessage(
          cause,
          'Could not load the saved records for this class and term.',
        ),
      )
    } finally {
      if (sequence === loadSequence.current) setLoadingRows(false)
    }
  }, [schoolId, term, classId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadClasses()
  }, [loadClasses])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadRows()
  }, [loadRows])

  const patchSavedRow = useCallback(
    (savedPupilId: string, patch: Partial<TermRecordRow>) => {
      setRows((current) =>
        current.map((item) =>
          item.pupilId === savedPupilId ? { ...item, ...patch } : item,
        ),
      )
    },
    [],
  )

  const withContext = useCallback(
    (next: URLSearchParams) => {
      if (classId) next.set('classId', classId)
      if (effectiveTermId) next.set('termId', effectiveTermId)
      return next
    },
    [classId, effectiveTermId],
  )

  const openPupil = useCallback(
    async (nextPupilId: string) => {
      if (!nextPupilId || !(await guardNavigation())) return

      setQuery('')
      setSearchParams((current) => {
        const next = withContext(new URLSearchParams(current))
        next.set('pupilId', nextPupilId)
        return next
      })
    },
    [guardNavigation, setSearchParams, withContext],
  )

  const backToRoster = useCallback(async () => {
    if (!(await guardNavigation())) return

    setQuery('')
    setSearchParams((current) => {
      const next = withContext(new URLSearchParams(current))
      next.delete('pupilId')
      return next
    })
  }, [guardNavigation, setSearchParams, withContext])

  const changeTerm = useCallback(
    async (nextTermId: string) => {
      if (nextTermId === effectiveTermId) return
      if (!(await guardNavigation())) return

      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current)
          next.set('termId', nextTermId)
          return next
        },
        { replace: true },
      )
    },
    [effectiveTermId, guardNavigation, setSearchParams],
  )

  const changeClass = useCallback(
    async (nextClassId: string) => {
      if (nextClassId === classId) return
      if (!(await guardNavigation())) return

      setClassId(nextClassId)
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current)
          next.set('classId', nextClassId)
          // A pupil from the previous class must not be shown under the new one.
          next.delete('pupilId')
          return next
        },
        { replace: true },
      )
    },
    [classId, guardNavigation, setSearchParams],
  )

  const refresh = useCallback(async () => {
    if (!(await guardNavigation())) return

    await reloadTerms()
    await loadClasses()
    await loadRows()
  }, [guardNavigation, reloadTerms, loadClasses, loadRows])

  const retryPending = useCallback(async () => {
    const flush = flushRef.current

    if (!flush) return

    const clean = await flush()

    if (clean) setBlockedMessage(null)
  }, [])

  const busy = termsLoading || loadingClasses || loadingRows
  const selectedRow = rows.find((row) => row.pupilId === pupilId) ?? null
  const selectedIndex = selectedRow
    ? rows.findIndex((row) => row.pupilId === selectedRow.pupilId)
    : -1
  const Icon = copy.icon
  const normalizedQuery = query.trim().toLowerCase()
  const visibleRows = normalizedQuery
    ? rows.filter((row) =>
        row.pupilName.toLowerCase().includes(normalizedQuery),
      )
    : rows
  const completed = rows.filter((row) => isRowComplete(kind, row)).length

  return (
    <div className="space-y-6">
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void refresh()}
            loading={busy}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            Refresh
          </Button>
        }
      />

      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Academic term"
            value={effectiveTermId}
            onChange={(event) => void changeTerm(event.target.value)}
            disabled={termsLoading || options.length === 0}
            hint="Records are stored separately for every academic year and term."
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
            label="Class"
            value={classId}
            onChange={(event) => void changeClass(event.target.value)}
            disabled={loadingClasses || classes.length === 0}
            hint="Only the class assigned to you is listed for a class teacher."
          >
            {classes.length === 0 ? (
              <option value="">No classes available</option>
            ) : null}
            {classes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </SelectField>
        </div>

        {term ? (
          <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gradely-muted">
            <span className="font-semibold text-gradely-text">
              {className || 'Class'}
            </span>
            <span aria-hidden="true">-</span>
            <span>{term.label}</span>
          </p>
        ) : null}
      </Panel>

      {termsError ? (
        <ErrorNotice message={termsError} onRetry={() => void reloadTerms()} />
      ) : null}
      {error ? (
        <ErrorNotice message={error} onRetry={() => void loadRows()} />
      ) : null}
      {blockedMessage ? (
        <ErrorNotice message={blockedMessage} onRetry={() => void retryPending()} />
      ) : null}

      {busy ? (
        <LoadingPanel label={`Loading ${copy.noun.toLowerCase()} records...`} />
      ) : !term ? (
        <Panel>
          <p className="text-sm text-gradely-muted">
            Create an academic year and term before recording{' '}
            {copy.noun.toLowerCase()}.
          </p>
        </Panel>
      ) : classes.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No class available"
          description="Only a class you are assigned to as its class teacher can be used on this page."
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Icon}
          title={copy.emptyTitle}
          description={copy.emptyDescription}
        />
      ) : pupilId ? (
        selectedRow ? (
          kind === 'attendance' ? (
            <AttendanceEditor
              key={selectedRow.pupilId}
              row={selectedRow}
              rows={rows}
              className={className}
              termLabel={term.label}
              schoolId={schoolId!}
              yearId={term.yearId}
              termId={term.termId}
              classId={classId}
              position={selectedIndex}
              onSaved={patchSavedRow}
              onRegisterFlush={registerFlush}
              onOpenPupil={(id) => void openPupil(id)}
              onBack={() => void backToRoster()}
            />
          ) : (
            <TextRecordEditor
              key={selectedRow.pupilId}
              kind={kind}
              row={selectedRow}
              rows={rows}
              className={className}
              termLabel={term.label}
              schoolId={schoolId!}
              yearId={term.yearId}
              termId={term.termId}
              classId={classId}
              position={selectedIndex}
              onSaved={patchSavedRow}
              onRegisterFlush={registerFlush}
              onOpenPupil={(id) => void openPupil(id)}
              onBack={() => void backToRoster()}
            />
          )
        ) : (
          <EmptyState
            icon={Users}
            title="Pupil not found in this class"
            description="The pupil is not actively enrolled in the selected class for this academic year and term, or the link is out of date."
            action={
              <Button variant="secondary" onClick={() => void backToRoster()}>
                <ArrowLeft aria-hidden="true" className="size-4" />
                Back to all pupils
              </Button>
            }
          />
        )
      ) : (
        <div className="space-y-4">
          <Panel className="border-gradely-blue/20 bg-gradely-light/40">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex flex-wrap items-center gap-2 text-base font-bold text-gradely-text">
                  <Icon
                    aria-hidden="true"
                    className="size-4.5 shrink-0 text-gradely-blue"
                  />
                  {copy.noun}
                  <span className="font-normal text-gradely-muted">
                    ({rows.length} {rows.length === 1 ? 'pupil' : 'pupils'})
                  </span>
                </h2>
                <p className="mt-1 text-sm text-gradely-muted">
                  {completionSummary(kind, completed, rows.length)}
                </p>
              </div>
              <Badge tone={completed === rows.length ? 'success' : 'warning'}>
                {completed === rows.length ? 'Complete' : 'Incomplete'}
              </Badge>
            </div>

            <div className="mt-4 max-w-sm">
              <label
                htmlFor="term-record-search"
                className="block text-sm font-semibold text-gradely-text"
              >
                Find a pupil
              </label>
              <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3">
                <Search
                  aria-hidden="true"
                  className="size-4 shrink-0 text-gradely-muted"
                />
                <input
                  id="term-record-search"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Name"
                  className="w-full min-w-0 bg-transparent py-2.5 text-sm focus:outline-none"
                />
              </div>
            </div>
          </Panel>

          {visibleRows.length === 0 ? (
            <EmptyState
              icon={Search}
              title="No pupils match this search"
              description="Clear the search to see every pupil in this class."
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {visibleRows.map((row) => (
                <RosterCard
                  key={row.pupilId}
                  kind={kind}
                  row={row}
                  onOpen={() => void openPupil(row.pupilId)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
