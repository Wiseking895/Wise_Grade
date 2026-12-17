import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

function source(path: string): Promise<string> {
  return readFile(new URL(path, import.meta.url), 'utf8')
}

describe('subject-based pupil assessment', () => {
  it('opens the Assessment pop-up from the Pupil Session', async () => {
    const page = await source('../src/pages/dashboard/PupilSessionPage.tsx')

    assert.match(page, /<PupilAssessmentModal/)
    assert.match(page, /label="Assessment"/)
    assert.match(page, /setAssessmentOpen\(true\)/)
  })

  it('loads only the subjects registered for the pupil current class', async () => {
    const modal = await source('../src/components/PupilAssessmentModal.tsx')

    assert.match(modal, /listAuthorizedClassSubjects/)
    assert.match(modal, /pair\.classId === classId/)
    assert.match(modal, /getScoreEntry/)
  })

  it('autosaves a single pupil without a second scoring structure', async () => {
    const modal = await source('../src/components/PupilAssessmentModal.tsx')

    assert.match(modal, /useAutoSave<ScoreValues>/)
    assert.match(modal, /saveScoreDraft/)
    assert.match(modal, /pupils: \[\s*\{\s*pupilId: pupil\.id/)
    assert.match(modal, /expectedVersion: currentView\.submission\?\.version/)
    // Preserve examination marks so a partial SBA save never clears the exam.
    assert.match(modal, /const policy = currentView\.policy/)
    assert.match(modal, /policy\.components\.map/)
  })

  it('accepts decimal assessment scores while typing and normalises on blur and save', async () => {
    const modal = await source('../src/components/PupilAssessmentModal.tsx')

    // Decimal keyboard hint for touch devices.
    assert.match(modal, /inputMode="decimal"/)
    // The typed value is preserved while editing; blur normalises it.
    assert.match(modal, /onChange=\{\(event\) =>\s*updateComponent\(/)
    assert.match(modal, /onFocus=\{\(\) => \{\s*focusedComponentRef\.current = component\.id/)
    assert.match(modal, /onBlur=\{\(\) => blurComponent\(component\.id\)\}/)
    assert.match(modal, /function blurComponent\(/)
    assert.match(modal, /const normalized = normalizeScoreInput\(raw\) \?\? ''/)
    // The modal uses the shared rounder, never a second local score parser.
    assert.doesNotMatch(modal, /function normalizeScore\(/)
    assert.match(
      modal,
      /score: normalizeScoreInput\(snapshot\[component\.id\]\),/,
    )
    // Loaded API scores are displayed as whole numbers.
    assert.match(modal, /normalizeScoreInput\(score\) \?\? ''/)
    // Auto-save compares the rounded persisted value so blur does not requeue.
    assert.match(modal, /serialize: serializeScoreValues,/)
    assert.match(modal, /function serializeScoreValues\(values: ScoreValues\)/)
  })

  it('uses the same normalisation for bulk register submission', async () => {
    const page = await source('../src/pages/dashboard/ScoreEntryPage.tsx')

    assert.match(
      page,
      /score: normalizeScoreInput\(pupil\.scores\[component\.id\]\),/,
    )
    assert.doesNotMatch(page, /function normalizeScore\(/)
  })

  it('removes the separate SBA register in favour of the single read-only Entry Scores page', async () => {
    const layout = await source('../src/components/DashboardLayout.tsx')
    const app = await source('../src/App.tsx')

    assert.doesNotMatch(layout, /label: 'SBA register'/)
    assert.doesNotMatch(layout, /assessments\/register/)
    assert.doesNotMatch(app, /SbaRegisterPage/)
    assert.doesNotMatch(app, /path="assessments\/register"/)
  })
})
