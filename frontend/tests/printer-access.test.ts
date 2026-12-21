import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

function source(path: string): Promise<string> {
  return readFile(new URL(path, import.meta.url), 'utf8')
}

/**
 * Static contracts for the External Printer Access UI.
 *
 * The heavy behavioural coverage lives in the backend HTTP and PostgreSQL
 * suites. These tests guard the wiring that a TypeScript build cannot: the
 * public route, the administrator entry point, and the rule that a plaintext
 * code is never persisted in the browser.
 */
describe('public printer portal route', () => {
  it('registers /printer-access as a public route without a dashboard redirect', async () => {
    const app = await source('../src/App.tsx')

    assert.match(
      app,
      /<Route path="\/printer-access" element=\{<PrinterAccessPage \/>\} \/>/,
    )
    assert.match(app, /import PrinterAccessPage from '\.\/pages\/PrinterAccessPage'/)
    // The route must not sit inside the protected dashboard subtree.
    assert.doesNotMatch(app, /printer-access[\s\S]{0,200}ProtectedRoute/)
    assert.doesNotMatch(app, /printer-access[\s\S]{0,120}<Navigate/)
  })

  it('restores a printer session and exits without account navigation', async () => {
    const page = await source('../src/pages/PrinterAccessPage.tsx')

    assert.match(page, /getPrinterSession\(\)/)
    assert.match(page, /enterPrinterAccessCode\(/)
    assert.match(page, /fetchPrinterPrint\(/)
    assert.match(page, /createPrinterArchiveJob\(/)
    assert.match(page, /getPrinterArchiveJob\(/)
    assert.match(page, /downloadPrinterArchiveJob\(/)
    assert.match(page, /retryPrinterArchiveJob\(/)
    assert.match(page, /logoutPrinter\(/)
    assert.match(page, /printerLogoSrc\(\)/)
    assert.match(page, /crossOrigin="use-credentials"/)
    // A printer session stays on /printer-access; it is never sent to a dashboard.
    assert.doesNotMatch(page, /Navigate|to="\/dashboard"|navigate\('\/dashboard/)
  })

  it('opens the print tab inside the click before awaiting the PDF', async () => {
    const page = await source('../src/pages/PrinterAccessPage.tsx')
    const openIndex = page.indexOf('const printWindow = openPrintWindow()')
    const awaitIndex = page.indexOf('await fetchPrinterPrint')

    assert.ok(openIndex >= 0, 'print window must be opened explicitly')
    assert.ok(awaitIndex > openIndex, 'the tab must open before the PDF fetch')
  })
})

describe('administrator printer entry in Generated Reports', () => {
  it('offers both print locations and only shows the external panel on demand', async () => {
    const reports = await source('../src/pages/dashboard/ReportsPage.tsx')

    assert.match(reports, /Where will these reports be printed\?/)
    assert.match(reports, /Print at School/)
    assert.match(reports, /Use an External Printer/)
    assert.match(
      reports,
      /printLocation === 'external' && schoolId && selected/,
    )
    assert.match(reports, /<ExternalPrinterPanel/)
  })

  it('reuses the shared download and print helpers', async () => {
    const reports = await source('../src/pages/dashboard/ReportsPage.tsx')

    assert.match(
      reports,
      /import \{\s*downloadBlob,\s*openBlobForPrint,\s*openPrintWindow,\s*\} from '\.\.\/\.\.\/lib\/download'/,
    )
    assert.doesNotMatch(reports, /function downloadBlob\(/)
    assert.doesNotMatch(reports, /function openPrintWindow\(/)
  })
})

describe('printer access client API and code handling', () => {
  it('calls the restricted printer endpoints and never an account route', async () => {
    const api = await source('../src/printer/api.ts')

    assert.match(api, /'\/api\/printer\/access'/)
    assert.match(api, /'\/api\/printer\/session'/)
    assert.match(api, /'\/api\/printer\/logout'/)
    assert.match(api, /'\/api\/printer\/classes'/)
    assert.match(api, /`\/api\/printer\/reports\/plan/)
    assert.match(api, /`\/api\/printer\/reports\/print/)
    assert.match(api, /`\/api\/printer\/reports\/archive/)
    assert.match(api, /\/api\/printer\/school-logo/)
    // Printer code management belongs to the school grant endpoints.
    assert.match(
      api,
      /\/api\/schools\/\$\{schoolId\}\/reports\/printer-grants/,
    )
  })

  it('shows a new code once and never stores it in browser storage', async () => {
    const panel = await source('../src/components/ExternalPrinterPanel.tsx')

    assert.match(panel, /not stored in readable form|shown once/i)
    assert.doesNotMatch(panel, /localStorage|sessionStorage|indexedDB/)
    // The list type omits the raw code; only create/reissue returns it.
    assert.match(panel, /CreatedPrinterGrant/)
    assert.match(panel, /createdGrant\.accessCode/)
  })

  it('uses the shared, generic denial copy on the portal', async () => {
    const page = await source('../src/pages/PrinterAccessPage.tsx')

    assert.match(
      page,
      /This access code is invalid, has expired, or has been revoked/,
    )
  })

  it('keeps printer 401s out of the global account sign-out path', async () => {
    const provider = await source('../src/auth/AuthProvider.tsx')

    // An expired printer code must not sign out an administrator or teacher.
    assert.match(provider, /failure\.path\.startsWith\('\/api\/printer\/'\)/)
    const guardIndex = provider.indexOf(
      "failure.path.startsWith('/api/printer/')",
    )
    const signOutIndex = provider.indexOf('setState(ANONYMOUS)')
    assert.ok(guardIndex >= 0 && guardIndex < signOutIndex)
  })
})
