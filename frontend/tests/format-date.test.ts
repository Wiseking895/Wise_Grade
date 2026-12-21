import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { formatDate } from '../src/lib/format.ts'

describe('frontend date-only formatting', () => {
  it('renders calendar dates without shifting a day', () => {
    assert.equal(formatDate('2027-01-05'), '5 Jan 2027')
    assert.equal(formatDate('2026-12-18'), '18 Dec 2026')
    assert.equal(formatDate('2027-01-05T23:30:00Z'), '5 Jan 2027')
    assert.equal(formatDate('2028-02-29'), '29 Feb 2028')
  })

  it('renders a dash for missing or invalid dates', () => {
    assert.equal(formatDate(null), '—')
    assert.equal(formatDate(undefined), '—')
    assert.equal(formatDate(''), '—')
    assert.equal(formatDate('2026-02-30'), '—')
    assert.equal(formatDate('2027-02-29'), '—')
    assert.equal(formatDate('nope'), '—')
  })

  it('renders the same calendar date in extreme timezones', () => {
    const script = `
      const { formatDate } = await import(${JSON.stringify(
        new URL('../src/lib/format.ts', import.meta.url).href,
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
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '5 Jan 2027')
    }
  })
})
