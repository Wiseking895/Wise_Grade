import { Buffer } from 'node:buffer'
import { inflateSync } from 'node:zlib'
import { expect, type Page } from '@playwright/test'

export const PASSWORD = 'Phase6C!Testing2026'

export const ACCOUNTS = {
  platform: 'platform@phase6c.test',
  admin: 'admin.a@phase6c.test',
  teacher: 'teacher.a@phase6c.test',
  otherAdmin: 'admin.b@phase6c.test',
} as const

export const SCHOOL_A = 'Phase 6C Demo Academy'
export const SCHOOL_B = 'Phase 6C Other College'

/** 1x1 transparent PNG used as synthetic manual-payment evidence. */
export const EVIDENCE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

export type Role = keyof typeof ACCOUNTS

/**
 * Signs in through the real login form. The caller starts from any page;
 * login always lands on the role-appropriate dashboard.
 */
export async function login(page: Page, role: Role): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('Email address').fill(ACCOUNTS[role])
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/\/login$/)

  if (role === 'platform') {
    await expect(page).toHaveURL(/\/platform/)
  } else {
    await expect(page).toHaveURL(/\/dashboard/)
  }
}

/**
 * Signs out through the sidebar control and waits for the login screen.
 * Below the `lg` breakpoint the sidebar is off-canvas, so open it first.
 */
export async function signOut(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1280

  if (width < 1024) {
    await page.getByRole('button', { name: 'Open navigation' }).click()
  }

  // School sidebars say "Sign out"; the platform console says "Log out".
  await page
    .getByRole('button', { name: /^(Sign out|Log out)$/ })
    .first()
    .click()
  await expect(page).toHaveURL(/\/login$/)
}

/**
 * Switches the active academic term on a report page. Option labels are often
 * formatted ("2026/2027 · Term 1"), so resolve the matching option's value
 * instead of requiring an exact label.
 */
export async function chooseTerm(
  page: Page,
  label = 'Term 1',
): Promise<void> {
  const select = page.getByLabel('Academic term').first()
  const option = select.locator('option', { hasText: label }).first()
  await expect(option).toBeAttached()
  const value = await option.getAttribute('value')

  if (!value) {
    throw new Error(`No academic term option matched "${label}"`)
  }

  await select.selectOption(value)
}

/** Waits for a visible status/notice message. */
export async function expectNotice(
  page: Page,
  pattern: RegExp,
): Promise<void> {
  await expect(page.getByRole('status').filter({ hasText: pattern }).first()).toBeVisible()
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Collects uncaught page exceptions. Callers assert the array is empty after
 * exercising a page; expected 4xx API responses are not page errors.
 */
export function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/**
 * Reads the stored (uncompressed) entries of the bulk-report ZIP produced by
 * the backend. The writer stores PDFs without compression, so no inflate step
 * is needed and the bytes can be validated directly.
 */
export function readStoredZipEntries(
  buffer: Buffer,
): Array<{ name: string; data: Buffer }> {
  const entries: Array<{ name: string; data: Buffer }> = []
  let offset = 0

  while (
    offset + 30 <= buffer.length &&
    buffer.readUInt32LE(offset) === 0x04034b50
  ) {
    const method = buffer.readUInt16LE(offset + 8)
    const compressedSize = buffer.readUInt32LE(offset + 18)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const name = buffer
      .subarray(nameStart, nameStart + nameLength)
      .toString('utf8')
    const dataStart = nameStart + nameLength + extraLength
    const data = buffer.subarray(dataStart, dataStart + compressedSize)

    expect(method, `ZIP entry ${name} is not stored`).toBe(0)
    expect(data.subarray(0, 5).toString('latin1')).toBe('%PDF-')

    entries.push({ name, data: Buffer.from(data) })
    offset = dataStart + compressedSize
  }

  return entries
}

/**
 * Counts PDF pages without a PDF library.
 *
 * Merged collections are produced by pdf-lib, which stores objects inside
 * compressed object streams (`/Type /ObjStm`) by default, so page dictionaries
 * are not visible in the raw bytes. Every FlateDecode stream is inflated and
 * the page objects are counted in the expanded text. Uncompressed report PDFs
 * are counted directly as well.
 */
export function countPdfPages(buffer: Buffer): number {
  const raw = buffer.toString('latin1')
  const texts = [raw]
  const streamStart = /stream\r?\n/g
  let match: RegExpExecArray | null

  while ((match = streamStart.exec(raw)) !== null) {
    const start = match.index + match[0].length
    const end = raw.indexOf('endstream', start)

    if (end === -1) break

    try {
      texts.push(inflateSync(buffer.subarray(start, end)).toString('latin1'))
    } catch {
      // Not a zlib stream (fonts, images, already-plain content). Ignore it.
    }
  }

  return texts.reduce(
    (total, text) =>
      total + (text.match(/\/Type\s*\/Page(?![s])/g) ?? []).length,
    0,
  )
}

