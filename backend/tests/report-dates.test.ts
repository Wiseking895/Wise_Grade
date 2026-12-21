import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { buildReportPreview } from '../src/reports/preview-model.js'
import {
  REPORT_DATE_ORDER_MESSAGE,
  isValidIsoDate,
  reportDateOrderError,
} from '../src/reports/report-dates.js'
import { formatDate } from '../src/reports/display.js'
import { buildReportSet } from '../src/reports/snapshot.js'
import { schoolSessionSettingsSchema } from '../src/schools/validation.js'
import { makeReportData } from './helpers/report-fixtures.js'

function snapshotFor(data = makeReportData()) {
  const snapshot = buildReportSet(data).builds[0]!.snapshot
  if (!snapshot) throw new Error('Fixture did not produce a snapshot')
  return snapshot
}

describe('report date formatting and validation', () => {
  it('formats date-only strings without timezone shifting', () => {
    expect(formatDate('2027-01-05')).toBe('05/01/2027')
    expect(formatDate('2026-12-18')).toBe('18/12/2026')
    expect(formatDate('2027-01-05T23:30:00Z')).toBe('05/01/2027')
    expect(formatDate(null)).toBe('N/A')
    expect(formatDate('')).toBe('N/A')
    expect(formatDate('Not a date')).toBe('Not a date')
  })

  it('accepts only real calendar dates written as YYYY-MM-DD', () => {
    expect(isValidIsoDate('2026-12-18')).toBe(true)
    expect(isValidIsoDate('2027-01-05')).toBe(true)
    expect(isValidIsoDate('2028-02-29')).toBe(true)
    expect(isValidIsoDate('2026-02-30')).toBe(false)
    expect(isValidIsoDate('2027-02-29')).toBe(false)
    expect(isValidIsoDate('2027-13-01')).toBe(false)
    expect(isValidIsoDate('2027-04-31')).toBe(false)
    expect(isValidIsoDate('2027-00-10')).toBe(false)
    expect(isValidIsoDate('18/12/2026')).toBe(false)
    expect(isValidIsoDate('')).toBe(false)
    expect(isValidIsoDate(null)).toBe(false)
    expect(isValidIsoDate(undefined)).toBe(false)
  })

  it('reports date order errors with the exact required message', () => {
    expect(REPORT_DATE_ORDER_MESSAGE).toBe(
      'Reopening date must be later than the closing date.',
    )
    expect(reportDateOrderError('2026-12-18', '2027-01-05')).toBeNull()
    expect(reportDateOrderError('2026-12-18', '2026-12-18')).toBe(
      REPORT_DATE_ORDER_MESSAGE,
    )
    expect(reportDateOrderError('2027-01-05', '2026-12-18')).toBe(
      REPORT_DATE_ORDER_MESSAGE,
    )
  })
})

describe('school session settings validation', () => {
  it('accepts a valid cross-year closing/reopening pair', () => {
    const parsed = schoolSessionSettingsSchema.safeParse({
      closingDate: '2026-12-18',
      reopeningDate: '2027-01-05',
    })
    expect(parsed.success).toBe(true)
  })

  it('rejects equal or reversed dates at the closing date', () => {
    for (const pair of [
      { closingDate: '2026-12-18', reopeningDate: '2026-12-18' },
      { closingDate: '2027-01-05', reopeningDate: '2026-12-18' },
    ]) {
      const parsed = schoolSessionSettingsSchema.safeParse(pair)
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        const issue = parsed.error.issues.find(
          (item) => item.path.join('.') === 'closingDate',
        )
        expect(issue?.message).toBe(
          'The school closing date must be earlier than the school reopening date.',
        )
      }
    }
  })

  it('rejects impossible calendar dates and non-ISO input', () => {
    const impossible = schoolSessionSettingsSchema.safeParse({
      closingDate: '2026-02-30',
      reopeningDate: '2027-01-05',
    })
    expect(impossible.success).toBe(false)
    if (!impossible.success) {
      const issue = impossible.error.issues.find(
        (item) => item.path.join('.') === 'closingDate',
      )
      expect(issue?.message).toBe('Enter a valid date')
    }

    const wrongFormat = schoolSessionSettingsSchema.safeParse({
      closingDate: '18/12/2026',
      reopeningDate: '2027-01-05',
    })
    expect(wrongFormat.success).toBe(false)
    if (!wrongFormat.success) {
      const issue = wrongFormat.error.issues.find(
        (item) => item.path.join('.') === 'closingDate',
      )
      expect(issue?.message).toBe('Use the YYYY-MM-DD format')
    }

    expect(schoolSessionSettingsSchema.safeParse({}).success).toBe(false)
    expect(
      schoolSessionSettingsSchema.safeParse({
        closingDate: '2026-12-18',
      }).success,
    ).toBe(false)
  })
})

describe('report snapshot and preview calendar dates', () => {
  it('uses valid ordered School Admin session dates in snapshots and previews', () => {
    const data = makeReportData()
    data.school.closingDate = '2026-12-18'
    data.school.reopeningDate = '2027-01-05'
    const snapshot = snapshotFor(data)
    expect(snapshot.document.closingDate).toBe('2026-12-18')
    expect(snapshot.document.reopeningDate).toBe('2027-01-05')

    const preview = buildReportPreview({
      snapshot,
      template: 'standard',
      assetAvailability: {
        schoolLogo: false,
        pupilPhoto: false,
        signature: false,
      },
    })
    expect(preview.infoBlocks[2]![1]!.value).toBe('18/12/2026')
    expect(preview.infoBlocks[2]![2]!.value).toBe('05/01/2027')
  })

  it('falls back to term dates when School Admin dates are absent or invalid', () => {
    const unset = snapshotFor(makeReportData())
    expect(unset.document.closingDate).toBe('2026-07-31')
    expect(unset.document.reopeningDate).toBe('2026-09-15')

    const equal = makeReportData()
    equal.school.closingDate = '2026-12-18'
    equal.school.reopeningDate = '2026-12-18'
    const equalSnapshot = snapshotFor(equal)
    expect(equalSnapshot.document.closingDate).toBe('2026-07-31')
    expect(equalSnapshot.document.reopeningDate).toBe('2026-09-15')

    const impossible = makeReportData()
    impossible.school.closingDate = '2026-02-30'
    impossible.school.reopeningDate = '2027-01-05'
    const impossibleSnapshot = snapshotFor(impossible)
    expect(impossibleSnapshot.document.closingDate).toBe('2026-07-31')
    expect(impossibleSnapshot.document.reopeningDate).toBe('2026-09-15')
  })

  it('renders the same calendar date in extreme timezones', () => {
    const script = `
      const { formatDate } = await import(${JSON.stringify(
        new URL('../src/reports/display.ts', import.meta.url).href,
      )});
      process.stdout.write(formatDate('2027-01-05'));
    `

    for (const timezone of ['America/Los_Angeles', 'Pacific/Kiritimati']) {
      const result = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', script],
        {
          env: { ...process.env, TZ: timezone },
          encoding: 'utf8',
        },
      )
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toBe('05/01/2027')
    }
  })
})
