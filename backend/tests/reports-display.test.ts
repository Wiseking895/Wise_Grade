import { describe, expect, it } from 'vitest'
import { display, summaryValues } from '../src/reports/display.js'
import { buildReportSet } from '../src/reports/snapshot.js'
import { makeReportData } from './helpers/report-fixtures.js'

describe('shared report value display', () => {
  it('rounds numeric marks half-up to whole numbers only at display', () => {
    expect(display('79.86')).toBe('80')
    expect(display('79.49')).toBe('79')
    expect(display('79.50')).toBe('80')
    expect(display('718.70')).toBe('719')
    expect(display('718.49')).toBe('718')
    expect(display('718.50')).toBe('719')
    expect(display(79.5)).toBe('80')
    expect(display('N/A')).toBe('N/A')
    expect(display(null)).toBe('N/A')
    expect(display(undefined)).toBe('N/A')
    // Non-score display values pass through unchanged.
    expect(display('57/66')).toBe('57/66')
    expect(display('2026-07-31')).toBe('2026-07-31')
  })

  it('returns whole-number summary values without rewriting raw snapshot strings', () => {
    const snapshot = buildReportSet(makeReportData()).builds[0]!.snapshot!
    expect(snapshot.academic.average).toBe('88.00')
    expect(snapshot.academic.total).toBe('264.00')

    const rounded = {
      ...snapshot,
      attendance: { ...snapshot.attendance, display: '57/66' },
      academic: {
        ...snapshot.academic,
        aggregate: {
          ...snapshot.academic.aggregate,
          policy: 'SUM_ALL_SUBJECTS',
          value: '718.70',
          display: '718.70',
        },
        average: '79.50',
        total: '718.70',
      },
    }

    expect(summaryValues(rounded)).toEqual(['719', '80', '57/66', '719'])
    expect(rounded.academic.average).toBe('79.50')
    expect(rounded.academic.total).toBe('718.70')

    const none = {
      ...rounded,
      academic: {
        ...rounded.academic,
        aggregate: {
          ...rounded.academic.aggregate,
          policy: 'NONE',
          value: null,
          display: 'N/A',
        },
      },
    }

    expect(summaryValues(none)).toEqual(['N/A', '80', '57/66', '719'])
  })
})
