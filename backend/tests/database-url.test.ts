import { describe, expect, it } from 'vitest'
import { normalizeDatabaseUrl } from '../src/lib/database-url.js'

describe('normalizeDatabaseUrl', () => {
  it('replaces legacy pg SSL modes with verify-full without touching credentials', () => {
    const raw =
      'postgresql://user:p%40ss%2Fword@ep-pooler.example.neon.tech:5432/db?sslmode=require&channel_binding=require'

    expect(normalizeDatabaseUrl(raw)).toBe(
      'postgresql://user:p%40ss%2Fword@ep-pooler.example.neon.tech:5432/db?sslmode=verify-full&channel_binding=require',
    )
  })

  it('also normalizes prefer and verify-ca aliases', () => {
    expect(
      normalizeDatabaseUrl('postgresql://u:p@host/db?sslmode=prefer'),
    ).toContain('sslmode=verify-full')
    expect(
      normalizeDatabaseUrl('postgresql://u:p@host/db?sslmode=verify-ca'),
    ).toContain('sslmode=verify-full')
  })

  it('leaves already strict or explicitly unsafe modes untouched', () => {
    for (const mode of ['verify-full', 'disable', 'no-verify']) {
      const raw = `postgresql://u:p@host/db?sslmode=${mode}`
      expect(normalizeDatabaseUrl(raw)).toBe(raw)
    }
  })

  it('preserves libpq compatibility mode when explicitly requested', () => {
    const raw =
      'postgresql://u:p@host/db?sslmode=require&uselibpqcompat=true'
    expect(normalizeDatabaseUrl(raw)).toBe(raw)
  })

  it('returns URLs without a query string unchanged', () => {
    const raw = 'postgresql://u:p@host/db'
    expect(normalizeDatabaseUrl(raw)).toBe(raw)
  })
})
