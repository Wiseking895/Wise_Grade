import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  REPORT_DATE_ORDER_MESSAGE,
  reportDateOrderError,
} from '../src/reports/report-dates.ts'

async function source(path: string): Promise<string> {
  return readFileSync(new URL(path, import.meta.url), 'utf8')
}

describe('report date order helper', () => {
  it('uses the exact required message when reopening is not later', () => {
    assert.equal(
      REPORT_DATE_ORDER_MESSAGE,
      'Reopening date must be later than the closing date.',
    )
    assert.equal(
      reportDateOrderError('2026-07-31', '2026-07-31'),
      REPORT_DATE_ORDER_MESSAGE,
    )
    assert.equal(
      reportDateOrderError('2026-09-16', '2026-09-15'),
      REPORT_DATE_ORDER_MESSAGE,
    )
  })

  it('accepts later dates and incomplete pairs', () => {
    assert.equal(reportDateOrderError('2026-07-31', '2026-09-15'), null)
    assert.equal(reportDateOrderError('', '2026-09-15'), null)
    assert.equal(reportDateOrderError('2026-07-31', ''), null)
    assert.equal(reportDateOrderError(null, null), null)
    assert.equal(reportDateOrderError(undefined, undefined), null)
    assert.equal(reportDateOrderError(' 2026-07-31 ', ' 2026-09-15 '), null)
  })
})

describe('report date validation in screens', () => {
  it('blocks report settings auto-save and shows the exact reopening error', async () => {
    const page = await source(
      '../src/pages/dashboard/ReportSettingsPage.tsx',
    )

    assert.match(
      page,
      /import \{ reportDateOrderError \} from '\.\.\/\.\.\/reports\/report-dates'/,
    )
    assert.match(page, /const dateError = reportDateOrderError\(/)
    assert.match(page, /canSave: settingsInput !== null && dateError === null/)
    assert.match(page, /const inputDateError = reportDateOrderError\(/)
    assert.match(page, /if \(inputDateError\) \{\s*throw new Error\(inputDateError\)/)
    assert.match(page, /error=\{dateError \?\? undefined\}/)

    const updateIndex = page.indexOf('await updateReportSettings(schoolId, input)')
    const guardIndex = page.indexOf('throw new Error(inputDateError)')
    assert.ok(updateIndex > 0 && guardIndex > 0 && guardIndex < updateIndex)
  })

  it('blocks saving a report input row with invalid dates and shows the error', async () => {
    const page = await source('../src/pages/dashboard/ReportInputsPage.tsx')

    assert.match(
      page,
      /import \{ reportDateOrderError \} from '\.\.\/\.\.\/reports\/report-dates'/,
    )
    assert.match(page, /const dateError = reportDateOrderError\(/)
    assert.match(page, /if \(dateError\) \{\s*setError\(dateError\)\s*return\s*\}/)
    assert.match(page, /disabled=\{Boolean\(dateError\)\}/)
    assert.match(page, /error=\{dateError \?\? undefined\}/)

    const saveRowStart = page.indexOf('async function saveRow')
    const saveRowEnd = page.indexOf('\n  return (', saveRowStart)
    assert.ok(saveRowStart > 0 && saveRowEnd > saveRowStart)
    const saveRow = page.slice(saveRowStart, saveRowEnd)
    const guardIndex = saveRow.indexOf('setError(dateError)')
    const requestIndex = saveRow.indexOf('await upsertReportInput(')
    assert.ok(guardIndex > 0 && requestIndex > 0 && guardIndex < requestIndex)
  })

  it('shows an unavailable calendar alert and correction link on generation', async () => {
    const page = await source('../src/pages/dashboard/ReportGeneratePage.tsx')

    for (const code of [
      'REPORT_CLOSING_DATE_INVALID',
      'REPORT_REOPENING_DATE_MISSING',
      'REPORT_REOPENING_DATE_INVALID',
    ]) {
      assert.match(page, new RegExp(`'${code}'`))
    }
    assert.match(page, /role="alert"/)
    assert.match(page, /Report dates unavailable/)
    assert.match(page, /No dates are estimated or invented\./)
    assert.match(page, /to="\/dashboard\/calendar"/)
    assert.match(page, /View academic calendar/)
    assert.match(
      page,
      /disabled=\{[\s\S]*?Boolean\(eligibilityCalendarFailure\)[\s\S]*?\}/,
    )
  })
})
