import { describe, expect, it } from 'vitest'
import {
  closingDateBoundary,
  isSchoolSessionClosed,
  parseSchoolDate,
  schoolLocalDate,
} from '../src/lib/school-time.js'

const CLOSING_DATE = '2026-12-18'

describe('school session date helpers', () => {
  it('parses date-only school dates as UTC midnight without day shift', () => {
    expect(parseSchoolDate('2026-12-18').toISOString()).toBe(
      '2026-12-18T00:00:00.000Z',
    )
    expect(parseSchoolDate('2027-01-01').toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    )
    expect(parseSchoolDate('2026-12-18').toISOString().slice(0, 10)).toBe(
      '2026-12-18',
    )
  })

  it('stores the informational access-code boundary after the closing day', () => {
    expect(closingDateBoundary(CLOSING_DATE).toISOString()).toBe(
      '2026-12-19T00:00:00.000Z',
    )
    expect(closingDateBoundary('2026-12-31').toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    )
  })

  it('resolves the school-local calendar date in different timezones', () => {
    const lateUtc = new Date('2026-12-18T23:30:00.000Z')
    expect(schoolLocalDate(lateUtc, 'Africa/Accra')).toBe('2026-12-18')

    // UTC+14 is already on the next calendar day.
    expect(
      schoolLocalDate(new Date('2026-12-18T12:00:00.000Z'), 'Pacific/Kiritimati'),
    ).toBe('2026-12-19')

    // UTC-8 is still on the previous calendar day.
    expect(
      schoolLocalDate(
        new Date('2026-12-18T03:00:00.000Z'),
        'America/Los_Angeles',
      ),
    ).toBe('2026-12-17')
  })

  it('falls back to UTC when the stored timezone is invalid', () => {
    expect(
      schoolLocalDate(new Date('2026-12-18T23:30:00.000Z'), 'Not/AZone'),
    ).toBe('2026-12-18')
  })

  it('keeps the session open for the entire school-local closing day', () => {
    expect(
      isSchoolSessionClosed(
        new Date('2026-12-18T00:00:00.000Z'),
        CLOSING_DATE,
        'Africa/Accra',
      ),
    ).toBe(false)
    expect(
      isSchoolSessionClosed(
        new Date('2026-12-18T23:59:59.999Z'),
        CLOSING_DATE,
        'Africa/Accra',
      ),
    ).toBe(false)
    expect(
      isSchoolSessionClosed(
        new Date('2026-12-19T00:00:00.000Z'),
        CLOSING_DATE,
        'Africa/Accra',
      ),
    ).toBe(true)
  })

  it('uses the school timezone rather than the UTC date to close the session', () => {
    // Kiritimati (UTC+14) has already reached the day after closing while UTC
    // is still on the closing date.
    expect(
      isSchoolSessionClosed(
        new Date('2026-12-18T10:00:00.000Z'),
        CLOSING_DATE,
        'Pacific/Kiritimati',
      ),
    ).toBe(true)

    // Los Angeles (UTC-8) is still within the closing day after UTC midnight.
    expect(
      isSchoolSessionClosed(
        new Date('2026-12-19T03:00:00.000Z'),
        CLOSING_DATE,
        'America/Los_Angeles',
      ),
    ).toBe(false)
    expect(
      isSchoolSessionClosed(
        new Date('2026-12-19T08:00:00.000Z'),
        CLOSING_DATE,
        'America/Los_Angeles',
      ),
    ).toBe(true)
  })
})
