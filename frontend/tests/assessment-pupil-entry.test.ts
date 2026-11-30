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
    assert.match(modal, /currentView\.policy\.components\.map/)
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
