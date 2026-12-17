import { BookOpen, Lock } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getScoreEntry, listAuthorizedClassSubjects, saveScoreDraft } from '../assessment/api'
import {
  formatScore,
  formatWholeNumber,
  previewPupilResult,
} from '../assessment/helpers'
import {
  categoryRawTotal,
  isSubmissionLocked,
  normalizeScoreInput,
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
import { notifyRankingsChanged } from '../rankings/refresh-signal'
import AutoSaveIndicator from './AutoSaveIndicator'
import {
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  Modal,
  SelectField,
} from './ui'

type ScoreValues = Record<string, string>

/**
 * Auto-save compares the rounded whole-number value each cell will persist,
 * so normalising the input on blur does not schedule a redundant save.
 */
function serializeScoreValues(values: ScoreValues): string {
  const normalized: ScoreValues = {}

  for (const [componentId, raw] of Object.entries(values)) {
    const text = raw?.trim() ?? ''
    normalized[componentId] =
      text === '' ? '' : (normalizeScoreInput(text) ?? text)
  }

  return JSON.stringify(normalized)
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
  const focusedComponentRef = useRef<string | null>(null)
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
      setValues(
        row
          ? Object.fromEntries(
              Object.entries(row.scores).map(([componentId, score]) => [
                componentId,
                normalizeScoreInput(score) ?? '',
              ]),
            )
          : {},
      )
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

  const hasInvalidInput = useMemo(
    () =>
      components.some(
        (component) =>
          validateScoreInput(values[component.id], component.maximumScore)
            .state === 'invalid',
      ),
    [components, values],
  )

  const autoSave = useAutoSave<ScoreValues>({
    value: values,
    enabled: Boolean(schoolId && view && !loading && !viewLoading && !editsDisabled),
    canSave: Boolean(view && !locked && !readOnly && !hasInvalidInput),
    serialize: serializeScoreValues,
    save: async (snapshot) => {
      const currentView = viewRef.current

      if (!schoolId || !classId || !currentView || !currentView.policy) return

      const policy = currentView.policy
      const version = selectionVersionRef.current

      const input = {
        academicTermId: termId,
        classId,
        subjectId: selectedSubjectId,
        expectedVersion: currentView.submission?.version ?? 0,
        pupils: [
          {
            pupilId: pupil.id,
            scores: policy.components.map((component) => ({
              componentId: component.id,
              score: normalizeScoreInput(snapshot[component.id]),
            })),
          },
        ],
      }

      const response = await saveScoreDraft(schoolId, input)

      // A subject/term switch while the request was in flight supersedes it:
      // never let a stale response overwrite the currently displayed sheet.
      if (selectionVersionRef.current !== version) return

      // Saved draft marks can change the provisional class ranking immediately.
      notifyRankingsChanged()

      // Keep the refreshed sheet (and its bumped version) for any queued
      // follow-up save, without clobbering a newer local edit.
      const savedView = response.scoreEntry
      viewRef.current = savedView
      setView(savedView)

      const savedRow = savedView.pupils.find((item) => item.pupilId === pupil.id)
      const savedScores = savedRow?.scores ?? {}

      setValues((current) => {
        let changed = false
        const next = { ...current }

        for (const component of policy.components) {
          const sent = snapshot[component.id]

          // Ignore cells edited again while this request was in flight, and
          // keep the raw text while the teacher is still typing in the cell.
          if (current[component.id] !== sent) continue
          if (focusedComponentRef.current === component.id) continue

          const savedValue = savedScores[component.id]

          if (sent === undefined && savedValue === undefined) continue

          const normalized = normalizeScoreInput(savedValue) ?? ''

          if (next[component.id] !== normalized) {
            next[component.id] = normalized
            changed = true
          }
        }

        return changed ? next : current
      })
    },
  })

  function updateComponent(componentId: string, raw: string) {
    if (editsDisabled) return

    setValues((current) => ({ ...current, [componentId]: raw }))
  }

  function blurComponent(componentId: string) {
    focusedComponentRef.current = null
    const component = components.find((item) => item.id === componentId)

    setValues((current) => {
      const raw = current[componentId]

      if (raw === undefined) return current

      const validation = component
        ? validateScoreInput(raw, component.maximumScore)
        : null

      if (validation && validation.state !== 'valid') {
        if (raw !== '' && raw.trim() === '') {
          return { ...current, [componentId]: '' }
        }
        return current
      }

      const normalized = normalizeScoreInput(raw) ?? ''

      if (normalized === raw) return current

      return { ...current, [componentId]: normalized }
    })

    void autoSave.flush()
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
                              {formatWholeNumber(Number(component.maximumScore))}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="flex flex-col items-end gap-0.5">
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
                                    onFocus={() => {
                                      focusedComponentRef.current = component.id
                                    }}
                                    onBlur={() => blurComponent(component.id)}
                                    aria-label={`${component.name} score`}
                                    aria-invalid={validation.state === 'invalid'}
                                    aria-describedby={
                                      validation.state === 'invalid'
                                        ? `score-error-${component.id}`
                                        : undefined
                                    }
                                    className={`w-24 rounded-lg border px-2 py-1 text-right text-sm focus:outline-none focus:ring-2 ${
                                      validation.state === 'invalid'
                                        ? 'border-red-400 bg-red-50 focus:ring-red-300'
                                        : 'border-slate-300 focus:border-gradely-blue focus:ring-gradely-blue/25'
                                    }`}
                                  />
                                )}
                                {!editsDisabled &&
                                validation.state === 'invalid' &&
                                validation.message ? (
                                  <p
                                    id={`score-error-${component.id}`}
                                    className="max-w-[13rem] text-right text-[0.65rem] font-medium leading-tight text-red-700"
                                  >
                                    {validation.message}
                                  </p>
                                ) : null}
                              </div>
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
                          / {formatWholeNumber(sbaTotal.maximum)}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold text-gradely-text">
                          {sbaTotal.enteredTotal === null
                            ? '—'
                            : formatScore(sbaTotal.enteredTotal)}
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
                              / {formatWholeNumber(examTotal.maximum)}
                            </td>
                            <td className="px-3 py-2 text-right font-semibold text-gradely-text">
                              {examTotal.enteredTotal === null
                                ? '—'
                                : formatScore(examTotal.enteredTotal)}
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
                    SBA contributes {weightSummary.sba.toFixed(2)}% and the
                    examination {weightSummary.exam.toFixed(2)}% of the final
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
