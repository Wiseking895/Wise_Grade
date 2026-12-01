import { BookOpen, Lock } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getScoreEntry, listAuthorizedClassSubjects, saveScoreDraft } from '../assessment/api'
import { formatScore, previewPupilResult } from '../assessment/helpers'
import {
  categoryRawTotal,
  isSubmissionLocked,
  printableScore,
  splitComponents,
  validateScoreInput,
} from '../assessment/register'
import type { AuthorizedClassSubject, ScoreEntryView } from '../assessment/types'
import { listAcademicYears } from '../schools/api'
import type { AcademicYear, PupilDetail } from '../schools/types'
import { apiErrorMessage } from '../lib/api-error-message'
import { pupilName } from '../lib/format'
import { useAutoSave } from '../lib/use-auto-save'
import AutoSaveIndicator from './AutoSaveIndicator'
import {
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  Modal,
  SelectField,
} from './ui'

type ScoreValues = Record<string, string>

function normalizeScore(value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') {
    return null
  }
  return value.trim()
}

interface PupilAssessmentModalProps {
  open: boolean
  schoolId: string
  pupil: PupilDetail
  canEdit: boolean
  onClose: () => void
}

/**
 * Subject-based SBA entry for one pupil, opened from the Pupil Session.
 *
 * It reuses the existing score-entry read (`getScoreEntry`) and draft write
 * (`saveScoreDraft`), so there is no second scoring structure. Only the SBA
 * components are editable; examination marks are preserved untouched from the
 * saved sheet so a partial SBA save never clears the exam contribution or the
 * final score. Every valid change auto-saves; submission remains a separate,
 * class-level action.
 */
export default function PupilAssessmentModal({
  open,
  schoolId,
  pupil,
  canEdit,
  onClose,
}: PupilAssessmentModalProps) {
  const [subjects, setSubjects] = useState<AuthorizedClassSubject[]>([])
  const [years, setYears] = useState<AcademicYear[]>([])
  const [selectedSubjectId, setSelectedSubjectId] = useState('')
  const [termId, setTermId] = useState('')

  const [view, setView] = useState<ScoreEntryView | null>(null)
  const [loading, setLoading] = useState(true)
  const [viewLoading, setViewLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [values, setValues] = useState<ScoreValues>({})

  const classId = pupil.currentClassId
  const viewRef = useRef(view)
  const valuesRef = useRef(values)
  const loadRequestRef = useRef(0)
  const selectionVersionRef = useRef(0)

  useEffect(() => {
    viewRef.current = view
  }, [view])

  useEffect(() => {
    valuesRef.current = values
  }, [values])

  const loadOptions = useCallback(async () => {
    if (!schoolId || !classId) return

    setLoading(true)
    setError(null)

    try {
      const [pairResponse, yearResponse] = await Promise.all([
        listAuthorizedClassSubjects(schoolId),
        listAcademicYears(schoolId),
      ])

      const classSubjects = pairResponse.classSubjects.filter(
        (pair) => pair.classId === classId,
      )
      const currentYear =
        yearResponse.academicYears.find((year) => year.isCurrent) ??
        yearResponse.academicYears[0]
      const currentTerm =
        currentYear?.terms.find((term) => term.isCurrent) ??
        currentYear?.terms[0]

      setSubjects(classSubjects)
      setYears(yearResponse.academicYears)
      setTermId(currentTerm?.id ?? '')
      setSelectedSubjectId('')
      setView(null)
      setValues({})
    } catch (cause) {
      setError(apiErrorMessage(cause, 'Could not load assessment subjects.'))
    } finally {
      setLoading(false)
    }
  }, [schoolId, classId])

  useEffect(() => {
    if (!open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadOptions()
  }, [open, loadOptions])

  const selectedSubject = subjects.find(
    (subject) => subject.subjectId === selectedSubjectId,
  )
  const currentYear = years.find((year) =>
    year.terms.some((term) => term.id === termId),
  )

  const loadSheet = useCallback(async () => {
    if (!schoolId || !classId || !selectedSubjectId || !termId) return

    const requestId = loadRequestRef.current + 1
    loadRequestRef.current = requestId

    setViewLoading(true)
    setError(null)

    try {
      const { scoreEntry } = await getScoreEntry(schoolId, {
        academicTermId: termId,
        classId,
        subjectId: selectedSubjectId,
      })

      // A later subject/term switch supersedes this response.
      if (requestId !== loadRequestRef.current) return

      const row = scoreEntry.pupils.find((item) => item.pupilId === pupil.id)

      setView(scoreEntry)
      setValues(row ? { ...row.scores } : {})
    } catch (cause) {
      if (requestId !== loadRequestRef.current) return

      setView(null)
      setError(apiErrorMessage(cause, 'Could not load this pupil\'s scores.'))
    } finally {
      if (requestId === loadRequestRef.current) {
        setViewLoading(false)
      }
    }
  }, [schoolId, classId, selectedSubjectId, termId, pupil.id])

  useEffect(() => {
    if (!selectedSubjectId) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadSheet()
  }, [selectedSubjectId, termId, loadSheet])

  const locked = isSubmissionLocked(view?.submission?.status ?? null)
  const readOnly = view?.readOnly ?? selectedSubject?.readOnly ?? false
  const editsDisabled = !canEdit || locked || readOnly || viewLoading

  const components = useMemo(
    () => view?.policy?.components ?? [],
    [view],
  )
  const groups = useMemo(() => splitComponents(components), [components])
  const sbaComponents = groups.sba
  const examComponents = groups.exam

  const sbaTotal = useMemo(
    () => categoryRawTotal(sbaComponents, values),
    [sbaComponents, values],
  )
  const examTotal = useMemo(
    () => categoryRawTotal(examComponents, values),
    [examComponents, values],
  )
  const weightSummary = useMemo(() => {
    const sum = (items: typeof components) =>
      items.reduce((total, component) => total + Number(component.weightPercent), 0)

    return {
      sba: sum(sbaComponents),
      exam: sum(examComponents),
    }
  }, [examComponents, sbaComponents])
  const preview = useMemo(
    () =>
      view?.policy
        ? previewPupilResult(
            components.map((component) => ({
              id: component.id,
              maximumScore: component.maximumScore,
              weightPercent: component.weightPercent,
              category: component.category,
            })),
            values,
            view.policy.calculationMode,
          )
        : null,
    [components, values, view],
  )

  const autoSave = useAutoSave<ScoreValues>({
    value: values,
    enabled: Boolean(schoolId && view && !loading && !viewLoading && !editsDisabled),
    canSave: Boolean(view && !locked && !readOnly),
    save: async (snapshot) => {
      const currentView = viewRef.current

      if (!schoolId || !classId || !currentView || !currentView.policy) return

      const version = selectionVersionRef.current

      const input = {
        academicTermId: termId,
        classId,
        subjectId: selectedSubjectId,
        expectedVersion: currentView.submission?.version ?? 0,
        pupils: [
          {
            pupilId: pupil.id,
            scores: currentView.policy.components.map((component) => ({
              componentId: component.id,
              score: normalizeScore(snapshot[component.id]),
            })),
          },
        ],
      }

      const response = await saveScoreDraft(schoolId, input)

      // A subject/term switch while the request was in flight supersedes it:
      // never let a stale response overwrite the currently displayed sheet.
      if (selectionVersionRef.current !== version) return

      // Keep the refreshed sheet (and its bumped version) for any queued
      // follow-up save, without clobbering a newer local edit.
      viewRef.current = response.scoreEntry
      setView(response.scoreEntry)
    },
  })

  function updateComponent(componentId: string, raw: string) {
    if (editsDisabled) return

    setValues((current) => ({ ...current, [componentId]: raw }))
  }

  function changeSubject(nextSubjectId: string) {
    selectionVersionRef.current += 1
    setSelectedSubjectId(nextSubjectId)
    setValues({})
  }

  function changeTerm(nextTermId: string) {
    selectionVersionRef.current += 1
    setTermId(nextTermId)
    setValues({})
  }

  const fullName = pupilName(pupil)

  return (
    <Modal
      open={open}
      title="Assessment"
      description={`Enter ${fullName}'s SBA marks for the selected subject. Changes save automatically.`}
      onClose={onClose}
      wide
    >
      <div className="space-y-5">
        {loading ? (
          <LoadingPanel label="Loading subjects…" />
        ) : error && !view ? (
          <ErrorNotice message={error} onRetry={() => void loadOptions()} />
        ) : subjects.length === 0 ? (
          <EmptyState
            icon={BookOpen}
            title="No subjects registered"
            description={`No subjects are registered for ${pupil.currentClassName ?? 'this class'} yet. A subject must be added to the class before SBA can be entered.`}
          />
        ) : (
          <>
            {/* Pupil and context */}
            <div className="rounded-xl border border-slate-200 bg-gradely-light/50 p-4">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Pupil
                  </dt>
                  <dd className="font-medium text-gradely-text">{fullName}</dd>
                </div>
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
                    Class
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {pupil.currentClassName ?? 'Not enrolled'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                    Academic year
                  </dt>
                  <dd className="font-medium text-gradely-text">
                    {currentYear?.name ?? '—'}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField
                label="Subject"
                value={selectedSubjectId}
                onChange={(event) => changeSubject(event.target.value)}
              >
                <option value="">Select a subject…</option>
                {subjects.map((subject) => (
                  <option key={subject.subjectId} value={subject.subjectId}>
                    {subject.subjectName}
                  </option>
                ))}
              </SelectField>

              <SelectField
                label="Term"
                value={termId}
                onChange={(event) => changeTerm(event.target.value)}
              >
                {currentYear?.terms.map((term) => (
                  <option key={term.id} value={term.id}>
                    {term.name}
                  </option>
                ))}
              </SelectField>
            </div>

            {viewLoading ? (
              <LoadingPanel label="Loading scores…" />
            ) : view && view.policy ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-gradely-text">
                    Assessment components
                  </h3>
                  <AutoSaveIndicator {...autoSave} />
                </div>

                {locked || readOnly ? (
                  <p className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-gradely-muted">
                    <Lock aria-hidden="true" className="size-4" />
                    {locked
                      ? 'This sheet has been submitted or accepted and is read-only.'
                      : 'This subject is entered by its subject teacher.'}
                  </p>
                ) : null}

                <div className="overflow-hidden rounded-xl border border-slate-200">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-gradely-light text-xs font-semibold uppercase tracking-wide text-gradely-muted">
                      <tr>
                        <th scope="col" className="px-3 py-2">
                          Component
                        </th>
                        <th scope="col" className="px-3 py-2 text-right">
                          Maximum
                        </th>
                        <th scope="col" className="px-3 py-2 text-right">
                          Score
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {[...sbaComponents, ...examComponents].map((component) => {
                        const raw = values[component.id] ?? ''
                        const validation = validateScoreInput(
                          raw,
                          component.maximumScore,
                        )

                        return (
                          <tr key={component.id}>
                            <td className="px-3 py-2 font-medium text-gradely-text">
                              {component.name}
                            </td>
                            <td className="px-3 py-2 text-right text-gradely-muted">
                              {component.maximumScore}
                            </td>
                            <td className="px-3 py-2 text-right">
                              {editsDisabled ? (
                                <span className="font-medium text-gradely-text">
                                  {printableScore(raw) || '—'}
                                </span>
                              ) : (
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={raw}
                                  onChange={(event) =>
                                    updateComponent(
                                      component.id,
                                      event.target.value,
                                    )
                                  }
                                  onBlur={() => void autoSave.flush()}
                                  aria-label={`${component.name} score`}
                                  aria-invalid={validation.state === 'invalid'}
                                  className={`w-24 rounded-lg border px-2 py-1 text-right text-sm focus:outline-none focus:ring-2 ${
                                    validation.state === 'invalid'
                                      ? 'border-red-400 bg-red-50 focus:ring-red-300'
                                      : 'border-slate-300 focus:border-gradely-blue focus:ring-gradely-blue/25'
                                  }`}
                                />
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                    <tfoot className="border-t border-slate-200 bg-gradely-light/60">
                      <tr>
                        <td className="px-3 py-2 font-semibold text-gradely-text">
                          Class score
                        </td>
                        <td className="px-3 py-2 text-right text-gradely-muted">
                          / {sbaTotal.maximum.toFixed(2)}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold text-gradely-text">
                          {sbaTotal.enteredTotal === null
                            ? '—'
                            : sbaTotal.enteredTotal.toFixed(2)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-2 font-semibold text-gradely-text">
                          Calculated SBA score
                        </td>
                        <td className="px-3 py-2 text-right text-gradely-muted">
                          {sbaTotal.weight.toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-right font-semibold text-gradely-navy">
                          {preview === null || preview.sba === null
                            ? '—'
                            : formatScore(preview.sba)}
                        </td>
                      </tr>
                      {examComponents.length > 0 ? (
                        <>
                          <tr>
                            <td className="px-3 py-2 font-semibold text-gradely-text">
                              Examination score
                            </td>
                            <td className="px-3 py-2 text-right text-gradely-muted">
                              / {examTotal.maximum.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 text-right font-semibold text-gradely-text">
                              {examTotal.enteredTotal === null
                                ? '—'
                                : examTotal.enteredTotal.toFixed(2)}
                            </td>
                          </tr>
                          <tr>
                            <td className="px-3 py-2 font-semibold text-gradely-text">
                              Calculated examination score
                            </td>
                            <td className="px-3 py-2 text-right text-gradely-muted">
                              {examTotal.weight.toFixed(2)}%
                            </td>
                            <td className="px-3 py-2 text-right font-semibold text-gradely-navy">
                              {preview === null || preview.exam === null
                                ? '—'
                                : formatScore(preview.exam)}
                            </td>
                          </tr>
                        </>
                      ) : null}
                      <tr>
                        <td className="px-3 py-2 font-semibold text-gradely-text">
                          Total score
                        </td>
                        <td className="px-3 py-2 text-right text-gradely-muted">
                          /100
                        </td>
                        <td className="px-3 py-2 text-right font-semibold text-gradely-navy">
                          {preview === null || preview.final === null
                            ? '—'
                            : formatScore(preview.final)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {examComponents.length > 0 ? (
                  <p className="text-xs text-gradely-muted">
                    SBA contributes {formatScore(weightSummary.sba)}% and the
                    examination {formatScore(weightSummary.exam)}% of the final
                    score out of 100. Changes save automatically and are kept as
                    a draft until the class teacher submits the sheet.
                  </p>
                ) : null}

                {error ? <ErrorNotice message={error} /> : null}
              </div>
            ) : selectedSubjectId ? (
              <EmptyState
                icon={BookOpen}
                title="No assessment policy"
                description="No active assessment policy applies to this class and term yet. Configure an assessment policy before entering SBA."
              />
            ) : (
              <p className="text-sm text-gradely-muted">
                Select a subject to load this pupil's SBA entry.
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
