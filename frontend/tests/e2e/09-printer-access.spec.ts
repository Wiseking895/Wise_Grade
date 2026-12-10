import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import {
  SCHOOL_A,
  chooseTerm,
  countPdfPages,
  login,
  readStoredZipEntries,
  signOut,
  trackPageErrors,
} from './support'

const PRINT_ACCESS_CODE =
  /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/

/**
 * Phase 6C External Printer Access.
 *
 * The suite is serial and runs after the school workflow and billing specs, so
 * the seeded Term 1 reports have already been generated and released. This spec
 * proves the full administrator-to-printer hand-off in a real browser: create a
 * grant, sign in through the public portal in a separate context, print and
 * download, exit, revoke, and confirm the old code is rejected.
 */
test.describe.serial('Phase 6C · external printer access', () => {
  test('administrator shares a revocable printer code and the printer uses it', async ({
    browser,
    page,
  }) => {
    const pageErrors = trackPageErrors(page)

    await login(page, 'admin')
    await page.goto('/dashboard/reports')
    await chooseTerm(page)

    // The released term reports from the earlier workflow are visible.
    await expect(page.getByText(/2 ready/).first()).toBeVisible({
      timeout: 30_000,
    })

    // An intentional choice is required before the external panel appears.
    await expect(
      page.getByRole('heading', { name: 'External printer access' }),
    ).toHaveCount(0)
    await page
      .getByRole('radio', { name: /Use an External Printer/ })
      .check()
    await expect(
      page.getByRole('heading', { name: 'External printer access' }),
    ).toBeVisible()

    await page
      .getByLabel('Printer name (optional)')
      .fill('Browser QA Print Shop')
    await page.getByRole('button', { name: 'Create printer access code' }).click()

    const codeNode = page.getByText(PRINT_ACCESS_CODE).first()
    await expect(codeNode).toBeVisible()
    const accessCode = (await codeNode.innerText()).trim()
    expect(accessCode).toMatch(PRINT_ACCESS_CODE)

    // The one-time code is explicitly described as unreadable later.
    await expect(
      page.getByText(/not stored in readable form/i),
    ).toBeVisible()

    // A printer is a separate browser identity: no school account cookie.
    const printerContext = await browser.newContext()
    const printer = await printerContext.newPage()
    const printerErrors = trackPageErrors(printer)

    await printer.goto('/printer-access')
    await printer.getByLabel('Access code').fill(accessCode)
    await printer
      .getByRole('button', { name: 'Open printer workspace' })
      .click()

    await expect(printer.getByText(SCHOOL_A)).toBeVisible()
    await expect(printer.getByText(/2 ready/)).toBeVisible()
    await expect(printer.getByText('Ama Mensah Akua')).toBeVisible()
    await expect(printer.getByText('Kojo Owusu')).toBeVisible()

    // The restricted cookie must not authenticate the school dashboard.
    await printer.goto('/dashboard')
    await expect(printer).toHaveURL(/\/login$/)
    await printer.goto('/printer-access')
    await expect(printer.getByText(SCHOOL_A)).toBeVisible()

    // Download the ZIP of individual released PDFs.
    const downloadPromise = printer.waitForEvent('download')
    await printer.getByRole('button', { name: 'Download ZIP' }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.zip$/i)
    const zipPath = await download.path()
    expect(zipPath).toBeTruthy()
    const entries = readStoredZipEntries(await readFile(zipPath!))
    expect(entries).toHaveLength(2)
    expect(entries.map((entry) => entry.name)).toContain(
      'Ama Mensah Akua - ADM-6C-001.pdf',
    )
    for (const entry of entries) {
      expect(countPdfPages(entry.data)).toBeGreaterThanOrEqual(1)
    }

    // Print the merged collection. The PDF is fetched by the printer session.
    const printResponsePromise = printer.waitForResponse(
      (response) =>
        response.url().includes('/api/printer/reports/print') &&
        response.request().method() === 'GET',
    )
    await printer.getByRole('button', { name: 'Print All Reports' }).click()
    const printResponse = await printResponsePromise
    expect(printResponse.status()).toBe(200)
    expect(printResponse.headers()['content-type']).toContain('application/pdf')
    const printPdf = Buffer.from(await printResponse.body())
    expect(printPdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    // Enlarged report typography paginates; the collection contains at least
    // one A4 page per pupil plus any continuation pages.
    expect(countPdfPages(printPdf)).toBeGreaterThanOrEqual(2)

    await expect(
      printer
        .getByRole('status')
        .filter({ hasText: 'Opened 2 reports in one print view' }),
    ).toBeVisible()

    // Exit returns the printer to the code form.
    await printer.getByRole('button', { name: 'Exit' }).click()
    await expect(printer.getByLabel('Access code')).toBeVisible()

    expect(printerErrors).toEqual([])
    await printerContext.close()

    // The administrator revokes the code immediately.
    const grantRow = page
      .locator('li')
      .filter({ hasText: 'Browser QA Print Shop' })
      .first()
    await expect(grantRow).toBeVisible()
    await grantRow.getByRole('button', { name: 'Revoke' }).click()
    const revokeDialog = page.getByRole('dialog', {
      name: 'Revoke printer access?',
    })
    await expect(revokeDialog).toBeVisible()
    await revokeDialog.getByRole('button', { name: 'Revoke access' }).click()
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'revoked immediately' }),
    ).toBeVisible()

    // The revoked code is rejected with the generic denial message.
    const deniedContext = await browser.newContext()
    const denied = await deniedContext.newPage()
    await denied.goto('/printer-access')
    await denied.getByLabel('Access code').fill(accessCode)
    await denied.getByRole('button', { name: 'Open printer workspace' }).click()
    await expect(denied.getByRole('alert')).toContainText(
      'This access code is invalid, has expired, or has been revoked',
    )
    await deniedContext.close()

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('printer portal fits a mobile viewport without horizontal overflow', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 360, height: 780 },
    })
    const printer = await context.newPage()
    await printer.goto('/printer-access')

    const input = printer.getByLabel('Access code')
    await expect(input).toBeVisible()

    const overflow = () =>
      printer.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      )
    expect(await overflow()).toBeLessThanOrEqual(1)

    // The denial state also has to stay inside the viewport.
    await input.fill('ABCD-2345-JKMN-6789')
    await printer.getByRole('button', { name: 'Open printer workspace' }).click()
    await expect(printer.getByRole('alert')).toContainText(
      'This access code is invalid, has expired, or has been revoked',
    )
    expect(await overflow()).toBeLessThanOrEqual(1)

    await context.close()
  })
})
