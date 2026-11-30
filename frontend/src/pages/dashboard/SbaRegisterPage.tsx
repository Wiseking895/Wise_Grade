import { ClipboardList, Lock } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  formatScore,
  previewPupilResult,
  pupilName,
} from '../../assessment/helpers'
import {
  categoryRawTotal,
  splitComponents,
} from '../../assessment/register'
import { getScoreEntry, listAuthorizedClassSubjects } from '../../assessment/api'
import type {
  AuthorizedClassSubject,
  ScoreEntryView,
} from '../../assessment/types'
import {
  getClassDashboard,
  listAcademicYears,
} from '../../schools/api'
import type { AcademicYear, ClassDashboardClass } from '../../schools/types'
import { apiErrorMessage } from '../../lib/api-error-message'
import {
  Badge,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  PageHeader,
  Panel,
  SelectField,
} from '../../components/ui'
import { useSchool } from '../../schools/use-school'

/**
 * Read-only SBA register. Teachers can inspect every pupil's SBA marks, class
 * score and calculated SBA score for a selected subject and term, but cannot
 * enter or change anything here. Score entry lives on the individual pupil's
 * Pupil Session (Assessment → Select Subject). The backend score-entry write is
 * the only path that can persist marks.
 */
export default function SbaRegisterPage() {
  const { schoolId, role, isSubjectSession } = useSchool()

  const [years, setYears] = useState<AcademicYear[]>([])
  const [authorized, setAuthorized] = useState<AuthorizedClassSubject[]>([])
  const [assignedClasses, setAssignedClasses] = useState<ClassDashboardClass[]>([])
  const [classId, setClassId] = useState('')
  const [subjectId, setSubjectId] = useState('')
  const [termId, setTermId] = useState('')

  const [view, setView] = useState<ScoreEntryView | null>(null)
  const [loading, setLoading] = useState(true)
  const [viewLoading, setViewLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadOptions = useCallback(async () => {
    if (!schoolId) return

    setLoading(true)
    setError(null)

    try {
      const [yearResponse, pairResponse, dashboardResponse] = await Promise.all([
        listAcademicYears(schoolId),
        listAuthorizedClassSubjects(schoolId),
        role === 'CLASS_TEACHER'
          ? getClassDashboard(schoolId)
          : Promise.resolve({ classes: [] as ClassDashboardClass[] }),
      ])
      const pairs = pairResponse.classSubjects
      const assigned = dashboardResponse.classes
      const classIds = [
        ...new Set([
          ...pairs.map((pair) => pair.classId),
          ...assigned.map((item) => item.classId),
        ]),
      ]

      setYears(yearResponse.academicYears)
      setAuthorized(pairs)
      setAssignedClasses(assigned)

      const currentYear =
        yearResponse.academicYears.find((year) => year.isCurrent) ??
        yearResponse.academicYears[0]
      const currentTerm =
        currentYear?.terms.find((term) => term.isCurrent) ??
        currentYear?.terms[0]

      setTermId(currentTerm?.id ?? '')

      const resolvedClassId =
        classIds.length === 1 ? classIds[0] ?? '' : (classIds[0] ?? '')

      setClassId(resolvedClassId)
      setSubjectId(
        pairs.find((pair) => pair.classId === resolvedClassId)?.subjectId ?? '',
      )
    } catch (cause) {
      setError(apiErrorMessage(cause, 'Could not load the SBA register.'))
    } finally {
      setLoading(false)
    }
  }, [schoolId, role])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadOptions()
  }, [loadOptions])

  const classOptions = useMemo(() => {
    const map = new Map<string, string>()

    for (const cls of assignedClasses) {
      map.set(cls.classId, cls.className)
    }

    for (const pair of authorized) {
      map.set(pair.classId, pair.className)
    }

    return [...map.entries()].map(([id, name]) => ({ id, name }))
  }, [assignedClasses, authorized])

  const subjectOptions = useMemo(
    () => authorized.filter((pair) => pair.classId === classId),
    [authorized, classId],
  )

  const currentYear = years.find((year) =>
    year.terms.some((term) => term.id === termId),
  )

  const loadView = useCallback(async () => {
    if (!schoolId || !classId || !subjectId || !termId) {
      setView(null)
      return
    }

    setViewLoading(true)
    setError(null)

    try {
      const { scoreEntry } = await getScoreEntry(schoolId, {
        academicTermId: termId,
        classId,
        subjectId,
      })
      setView(scoreEntry)
    } catch (cause) {
      setView(null)
      setError(apiErrorMessage(cause, 'Could not load the SBA register.'))
    } finally {
      setViewLoading(false)
    }
  }, [schoolId, classId, subjectId, termId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadView()
  }, [loadView])

  const components = useMemo(() => view?.policy?.components ?? [], [view])
  const groups = useMemo(() => splitComponents(components), [components])
  const sbaComponents = groups.sba
  const examComponents = groups.exam
  const allComponents = [...sbaComponents, ...examComponents]

  const locked = Boolean(
    view?.submission &&
      (view.submission.status === 'SUBMITTED' ||
        view.submission.status === 'ACCEPTED'),
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="SBA register"
        description="Read-only view of each pupil's SBA marks for a subject and term. To enter or change marks, open the pupil and use Assessment → Select Subject."
      />

      {loading ? (
        <LoadingPanel label="Loading register…" />
      ) : error && !view ? (
        <ErrorNotice message={error} onRetry={() => void loadOptions()} />
      ) : authorized.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title="No subjects available"
          description="No registered subjects are available to your account yet."
        />
      ) : (
        <Panel>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {classOptions.length > 1 ? (
              <SelectField
                label="Class"
                value={classId}
                onChange={(event) => {
                  setClassId(event.target.value)
                  const firstSubject = authorized.find(
                    (pair) => pair.classId === event.target.value,
                  )
                  setSubjectId(firstSubject?.subjectId ?? '')
                }}
              >
                {classOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </SelectField>
            ) : null}

            <SelectField
              label="Subject"
              value={subjectId}
              onChange={(event) => setSubjectId(event.target.value)}
            >
              <option value="">Select a subject…</option>
              {subjectOptions.map((pair) => (
                <option key={pair.subjectId} value={pair.subjectId}>
                  {pair.subjectName}
                </option>
              ))}
            </SelectField>

            <SelectField
              label="Term"
              value={termId}
              onChange={(event) => setTermId(event.target.value)}
            >
              {currentYear?.terms.map((term) => (
                <option key={term.id} value={term.id}>
                  {term.name}
                </option>
              ))}
            </SelectField>
          </div>

          {viewLoading ? (
            <LoadingPanel label="Loading pupils…" />
          ) : !view || !view.policy ? (
            <p className="mt-4 text-sm text-gradely-muted">
              No assessment policy applies to this class and term yet.
            </p>
          ) : view.pupils.length === 0 ? (
            <EmptyState
              icon={ClipboardList}
              title="No pupils on roll"
              description="No active pupils are enrolled in this class for the selected term."
            />
          ) : (
            <div className="mt-4 overflow-x-auto">
              {locked ? (
                <p className="mb-3 flex items-center gap-2 text-xs font-medium text-gradely-muted">
                  <Lock aria-hidden="true" className="size-4" />
                  This sheet is {view.submission?.status.toLowerCase()}; its
                  values are the accepted record.
                </p>
              ) : null}

              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="border-b border-slate-200 bg-gradely-light text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                  <tr>
                    <th scope="col" className="sticky left-0 z-10 bg-gradely-light px-3 py-2">
                      Pupil
                    </th>
                    {sbaComponents.map((component) => (
                      <th key={component.id} scope="col" className="px-3 py-2 text-right">
                        {component.name}
                        <span className="block font-normal normal-case text-gradely-muted">
                          /{component.maximumScore}
                        </span>
                      </th>
                    ))}
                    <th scope="col" className="px-3 py-2 text-right">
                      Class score
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      SBA score
                    </th>
                    <th scope="col" className="px-3 py-2 text-center">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {view.pupils.map((pupil) => {
                    const sbaTotal = categoryRawTotal(
                      sbaComponents,
                      pupil.scores,
                    )
                    const preview = previewPupilResult(
                      allComponents.map((component) => ({
                        id: component.id,
                        maximumScore: component.maximumScore,
                        weightPercent: component.weightPercent,
                        category: component.category,
                      })),
                      pupil.scores,
                      view.policy!.calculationMode,
                    )
                    const incomplete = pupil.missingComponentIds.length > 0

                    return (
                      <tr key={pupil.pupilId}>
                        <td className="sticky left-0 z-10 bg-white px-3 py-2">
                          <p className="font-semibold text-gradely-text">
                            {pupilName(pupil)}
                          </p>
                          <p className="text-xs text-gradely-muted">
                            {pupil.admissionNumber}
                          </p>
                        </td>
                        {sbaComponents.map((component) => (
                          <td
                            key={component.id}
                            className="px-3 py-2 text-right text-gradely-text"
                          >
                            {pupil.scores[component.id]?.trim() || '—'}
                          </td>
                        ))}
                        <td className="px-3 py-2 text-right font-medium text-gradely-text">
                          {sbaTotal.enteredTotal === null
                            ? '—'
                            : sbaTotal.enteredTotal.toFixed(2)}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold text-gradely-navy">
                          {preview.sba === null
                            ? '—'
                            : formatScore(preview.sba)}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <Badge tone={incomplete ? 'warning' : 'success'}>
                            {incomplete ? 'Incomplete' : 'Complete'}
                          </Badge>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {isSubjectSession ? (
            <p className="mt-3 text-xs text-gradely-muted">
              Restricted subject sessions see only their assigned subject.
            </p>
          ) : null}

          <p className="mt-3 text-xs text-gradely-muted">
            This register is read-only. Marks are entered from each pupil's
            Pupil Session.
          </p>
        </Panel>
      )}
    </div>
  )
}
