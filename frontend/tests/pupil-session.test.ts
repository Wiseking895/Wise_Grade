import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

function source(path: string): Promise<string> {
  return readFile(new URL(path, import.meta.url), 'utf8')
}

describe('pupil session experience', () => {
  it('opens the selected pupil session from the pupil list instead of the old wide table', async () => {
    const page = await source('../src/pages/dashboard/PupilsPage.tsx')

    assert.match(page, /navigate\(`\/dashboard\/pupils\/\$\{pupil\.id\}`\)/)
    assert.doesNotMatch(page, /<table[\s\S]*Admission no\./)
    assert.doesNotMatch(page, /min-w-\[1000px\]/)
  })

  it('keeps exactly one photograph on the profile card', async () => {
    const page = await source('../src/pages/dashboard/PupilSessionPage.tsx')
    const field = await source('../src/components/PupilPhotoField.tsx')

    // The card renders the canonical photograph; the upload field is told not
    // to draw its own copy of the saved image.
    assert.match(page, /<PupilPhotoField[\s\S]*?hidePreview/)
    assert.match(field, /hidePreview \? null : \(/)
  })

  it('maps the existing pupil status values to the three status colours', async () => {
    const page = await source('../src/pages/dashboard/PupilSessionPage.tsx')

    assert.match(page, /ACTIVE: \{ label: 'Active'/)
    assert.match(page, /INACTIVE: \{ label: 'Suspended'/)
    assert.match(page, /ARCHIVED: \{ label: 'Withdrawn'/)
    assert.match(page, /dot: 'bg-gradely-green'/)
    assert.match(page, /dot: 'bg-gradely-gold'/)
    assert.match(page, /dot: 'bg-red-500'/)
  })

  it('renders the required two-column actions without Delete or Repeated', async () => {
    const page = await source('../src/pages/dashboard/PupilSessionPage.tsx')

    for (const label of [
      'Assessment',
      'Performance',
      'Edit',
      'Withdraw',
      'Attitude',
      'Conduct',
      'Interest',
    ]) {
      assert.match(page, new RegExp(`label="${label}"`))
    }

    assert.doesNotMatch(page, /label="Delete"/)
    assert.doesNotMatch(page, /label="Repeated"/)
    assert.match(page, /archivePupil/)
  })

  it('supports searching and switching pupils without the old table', async () => {
    const page = await source('../src/pages/dashboard/PupilSessionPage.tsx')

    assert.match(page, /function PupilSwitcher/)
    assert.match(page, /listPupils\(schoolId, \{/)
    assert.match(page, /Name or admission number/)
    assert.match(page, /navigate\(`\/dashboard\/pupils\/\$\{pupil\.id\}`\)/)
  })

  it('opens the existing pupil edit and move workflows from the session', async () => {
    const session = await source('../src/pages/dashboard/PupilSessionPage.tsx')
    const list = await source('../src/pages/dashboard/PupilsPage.tsx')

    assert.match(session, /\/dashboard\/pupils\?edit=\$\{pupil\.id\}/)
    assert.match(session, /\/dashboard\/pupils\?move=\$\{pupil\.id\}/)
    assert.match(list, /searchParams\.get\('edit'\)/)
    assert.match(list, /searchParams\.get\('move'\)/)
  })

  it('renders the performance table with sticky class column and subject header', async () => {
    const page = await source('../src/pages/dashboard/PupilSessionPage.tsx')

    assert.match(page, /Subjects \/ Av\. Score for 3 Terms/)
    assert.match(page, /sticky left-0 top-0 z-20/)
    assert.match(page, /sticky top-0 z-10/)
    assert.match(page, /Three-term average/)
  })
})
