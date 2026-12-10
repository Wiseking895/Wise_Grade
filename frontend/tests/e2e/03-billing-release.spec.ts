import { Buffer } from 'node:buffer'
import { expect, test, type Page } from '@playwright/test'
import {
  EVIDENCE_PNG_BASE64,
  PASSWORD,
  SCHOOL_A,
  chooseTerm,
  countPdfPages,
  login,
  readStoredZipEntries,
  signOut,
  trackPageErrors,
} from './support'

const PAYMENT_REFERENCE = 'P6C-BANK-0001'

async function openPlatformTab(page: Page, tab: string): Promise<void> {
  await page.goto('/platform/billing')
  await page.getByRole('button', { name: tab, exact: true }).click()
}

async function openPlatformBatch(page: Page): Promise<void> {
  await page.goto('/platform/reports')
  const row = page.getByRole('row').filter({ hasText: SCHOOL_A }).first()
  await expect(row).toBeVisible()
  // A released batch exposes "View outcome"; a still-pending one says "Inspect".
  await row
    .getByRole('button', { name: /^(Inspect|View outcome)$/ })
    .click()
}

/**
 * Sensitive platform actions require a fresh password confirmation. The modal
 * appears after the action's own confirmation dialog is accepted.
 */
async function confirmPlatformIdentity(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Confirm your identity' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Current password').fill(PASSWORD)
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(dialog).toBeHidden()
}

/**
 * Phase 6C billing and bulk-delivery verification.
 *
 * Payment is now independent of the academic workflow. Reports are generated
 * and released by the platform immediately, so a school can preview and
 * download them even while an invoice is unpaid. This spec therefore exercises
 * invoicing and manual payment separately from report delivery.
 */
test.describe.serial('Phase 6C · billing and bulk report delivery', () => {
  test('platform issues a per-pupil invoice for the generated batch', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'platform')
    await openPlatformTab(page, 'Invoices')

    await page.getByLabel('School').selectOption({ label: SCHOOL_A })
    await page.getByLabel('Academic year').selectOption({ label: '2026/2027' })
    await page.getByLabel('Term').selectOption({ label: 'Term 1' })

    await page.getByRole('button', { name: 'Create draft' }).click()
    await confirmPlatformIdentity(page)

    await expect(
      page.getByRole('status').filter({ hasText: 'created for 2 unique pupils' }),
    ).toBeVisible()

    const row = page.getByRole('row').filter({ hasText: SCHOOL_A }).first()
    await expect(row).toContainText('Draft')
    await expect(row).toContainText('2')

    await row.getByRole('button', { name: 'Issue', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Issue this invoice?')
    await dialog.getByRole('button', { name: 'Issue invoice' }).click()
    await confirmPlatformIdentity(page)

    await expect(row).toContainText('Issued')
    await expect(row).toContainText(/GH₵10\.00/)

    await page.screenshot({
      path: '.artifacts/phase6c/screenshots/platform-invoice-issued.png',
      fullPage: true,
    })

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('released request needs no platform approval or release action', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'platform')
    await openPlatformBatch(page)

    await expect(
      page.getByText(
        'Generated. The school can preview, print and download every report.',
      ),
    ).toBeVisible()
    await expect(
      page.getByText('Complete. No further platform action is required.'),
    ).toBeVisible()

    // The removed two-step approval/release workflow must not reappear.
    await expect(
      page.getByRole('button', { name: 'Approve for release' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Release to school' }),
    ).toHaveCount(0)
    await expect(
      page.getByText('Controlled release is deliberate and audited'),
    ).toHaveCount(0)

    await page.screenshot({
      path: '.artifacts/phase6c/screenshots/platform-batch-released.png',
      fullPage: true,
    })

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('school previews the released report while unpaid, then submits payment', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')

    // Billing independence: the released report is readable before any payment.
    await page.goto('/dashboard/reports')
    await chooseTerm(page)
    const row = page.getByRole('row').filter({ hasText: 'Mensah' })
    await expect(row).toBeVisible()
    await row.getByRole('link', { name: 'Preview' }).click()

    await expect(
      page.getByText('RELEASED — PRIVATE SCHOOL ACCESS'),
    ).toBeVisible()
    await expect(
      page
        .getByRole('article', {
          name: 'Phase 6C Demo Academy report card',
        })
        .first(),
    ).toBeVisible()

    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download PDF' }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i)
    await download.saveAs('./.artifacts/phase6c/ama-mensah-report-card.pdf')

    // Now settle the invoice manually.
    await page.goto('/dashboard/billing')
    await expect(
      page.getByRole('heading', { name: 'Billing & payments' }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'View invoice' }).first().click()
    await page.getByRole('button', { name: 'Add payment evidence' }).click()

    const amount = page.getByLabel(/Amount \(GHS\)/)
    await expect(amount).toHaveValue('10.00')

    await page.getByLabel('Payment reference').fill(PAYMENT_REFERENCE)
    await page
      .getByLabel('Payer name (optional)')
      .fill('Phase 6C Demo Academy Bursar')

    await page.locator('input[type="file"]').setInputFiles({
      name: 'phase6c-evidence.png',
      mimeType: 'image/png',
      buffer: Buffer.from(EVIDENCE_PNG_BASE64, 'base64'),
    })

    await page.getByRole('button', { name: 'Submit for verification' }).click()

    const paymentRow = page
      .getByRole('row')
      .filter({ hasText: PAYMENT_REFERENCE })
      .first()
    await expect(paymentRow).toBeVisible()
    await expect(paymentRow).toContainText('Pending')
    await expect(paymentRow).toContainText(/GH₵10\.00/)

    await page.screenshot({
      path: '.artifacts/phase6c/screenshots/payment-submitted-pending.png',
      fullPage: true,
    })

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('platform verifies the payment and updates the invoice balance', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'platform')
    await openPlatformTab(page, 'Payments')

    const pendingCard = page
      .locator('article')
      .filter({ hasText: PAYMENT_REFERENCE })
      .first()
    await expect(pendingCard).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Awaiting verification' }),
    ).toBeVisible()

    await pendingCard.getByRole('button', { name: 'Verify' }).click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Verify this payment?')
    await dialog.getByRole('button', { name: 'Verify payment' }).click()
    await confirmPlatformIdentity(page)

    await expect(
      page.getByRole('status').filter({ hasText: /Payment verified: .* applied to/ }),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Nothing awaiting verification' }),
    ).toBeVisible()

    await page.screenshot({
      path: '.artifacts/phase6c/screenshots/payment-verified.png',
      fullPage: true,
    })

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('school downloads and prints a class-scoped report collection', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')
    await page.goto('/dashboard/reports')
    await chooseTerm(page)

    await page.getByLabel('Class filter').selectOption({ label: 'Basic 5A' })
    await expect(page.getByText(/2 ready · 0 excluded/).first()).toBeVisible()

    // Class-scoped ZIP: only the two Basic 5A pupils, each a valid PDF.
    await page.getByRole('button', { name: 'Download All Reports' }).click()
    const zipDialog = page.getByRole('dialog', {
      name: 'Download all reports as a ZIP?',
    })
    await expect(zipDialog).toContainText(
      '2 report PDFs for Basic 5A will be packaged into one ZIP.',
    )

    const zipDownloadPromise = page.waitForEvent('download')
    await zipDialog.getByRole('button', { name: 'Download ZIP' }).click()
    const zipDownload = await zipDownloadPromise
    expect(zipDownload.suggestedFilename()).toMatch(/\.zip$/i)

    const zipPath = await zipDownload.path()
    expect(zipPath).toBeTruthy()
    const { readFile } = await import('node:fs/promises')
    const entries = readStoredZipEntries(await readFile(zipPath!))
    expect(entries).toHaveLength(2)
    const names = entries.map((entry) => entry.name)
    expect(names).toContain('Ama Mensah Akua - ADM-6C-001.pdf')
    expect(names).toContain('Kojo Owusu - ADM-6C-002.pdf')
    for (const entry of entries) {
      expect(entry.data.subarray(0, 5).toString('latin1')).toBe('%PDF-')
      expect(countPdfPages(entry.data)).toBeGreaterThanOrEqual(1)
    }

    // Class-scoped combined print: the request carries the class filter and the
    // merged document contains exactly one page per pupil in the class.
    const printResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/reports/collections/print') &&
        response.url().includes('classId=') &&
        response.request().method() === 'GET',
    )
    await page.getByRole('button', { name: 'Print All Reports' }).click()
    const printed = await printResponse
    expect(printed.status()).toBe(200)
    expect(printed.headers()['content-type']).toContain('application/pdf')
    const printPdf = Buffer.from(await printed.body())
    expect(printPdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    // Enlarged report typography paginates; the collection contains at least
    // one A4 page per pupil plus any continuation pages.
    expect(countPdfPages(printPdf)).toBeGreaterThanOrEqual(2)
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Opened 2 reports in one print view' }),
    ).toBeVisible()

    await page.screenshot({
      path: '.artifacts/phase6c/screenshots/class-collection-downloaded.png',
      fullPage: true,
    })

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('teaching staff cannot reach bulk report collections', async ({
    page,
  }) => {
    await login(page, 'teacher')
    await page.goto('/dashboard/reports')
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(
      page.getByRole('button', { name: 'Download All Reports' }),
    ).toHaveCount(0)
    await signOut(page)
  })
})
