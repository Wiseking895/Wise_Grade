# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 03-billing-release.spec.ts >> Phase 6C · billing, payment and controlled release >> platform issues a per-pupil invoice for the generated batch
- Location: tests\e2e\03-billing-release.spec.ts:30:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('status').filter({ hasText: 'created for 2 unique pupils' })
Expected: visible
Timeout: 15000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByRole('status').filter({ hasText: 'created for 2 unique pupils' }) with timeout 15000ms
  - waiting for getByRole('status').filter({ hasText: 'created for 2 unique pupils' })

```

```yaml
- complementary:
  - link "Wise Grade home":
    - /url: /
  - paragraph: Platform administration
  - paragraph: Super administrator
  - navigation "Platform dashboard":
    - paragraph: Platform
    - link "Overview":
      - /url: /platform
    - link "Schools":
      - /url: /platform/schools
    - link "Accounts":
      - /url: /platform/accounts
    - link "Academic monitoring":
      - /url: /platform/monitoring
    - link "Platform health":
      - /url: /platform/health
    - link "Notifications":
      - /url: /platform/notifications
    - paragraph: Academics
    - link "Report requests":
      - /url: /platform/reports
    - link "Academic calendar":
      - /url: /platform/calendar
    - paragraph: Finance
    - link "Payments":
      - /url: /platform/billing
    - link "Reconciliation":
      - /url: /platform/reconciliation
    - paragraph: System
    - link "Security & sessions":
      - /url: /platform/security
    - link "Data exports":
      - /url: /platform/exports
    - link "Platform settings":
      - /url: /platform/settings
    - link "Audit logs":
      - /url: /platform/audit
    - link "Deleted Accounts History":
      - /url: /platform/accounts/deleted
    - link "My account":
      - /url: /platform/account
  - paragraph: Platform Reviewer
  - paragraph: platform@phase6c.test
  - button "Log out"
- banner:
  - paragraph: Payments
  - paragraph: Pricing, invoices, payment verification and audit
- main:
  - heading "Platform billing" [level=1]
  - paragraph: Manage per-pupil pricing, issue immutable invoices, verify manual payments and audit every billing decision. Verification never releases report cards.
  - button "Refresh"
  - button "Overview"
  - button "Pricing"
  - button "Invoices"
  - button "Payments"
  - button "Audit history"
  - heading "Create a draft invoice" [level=2]
  - paragraph: The backend counts unique eligible pupils, applies the active per-pupil price and calculates every total. Duplicate report versions do not multiply the bill.
  - text: School
  - combobox "School":
    - option "Select a school"
    - option "IT standard policy mwz2evy4-1-7b92e4"
    - option "Phase 6C Demo Academy" [selected]
    - option "Phase 6C Other College"
    - option "Release IT mwzag86x-2-x9okic"
    - option "Release IT mwzbiv9n-3-ossyhk"
  - text: Academic year
  - combobox "Academic year":
    - option "Select a year"
    - option "2026/2027" [selected]
  - text: Term
  - combobox "Term":
    - option "Select a term"
    - option "Term 1" [selected]
  - text: Issue date
  - textbox "Issue date": 2026-12-01
  - text: Due date (optional)
  - textbox "Due date (optional)"
  - text: Adjustment (GHS, optional)
  - textbox "Adjustment (GHS, optional)":
    - /placeholder: e.g. -5.00
  - text: Adjustment reason
  - textbox "Adjustment reason"
  - paragraph: Required whenever the adjustment is not zero.
  - button "Create draft" [disabled]
  - heading "All invoices" [level=2]
  - paragraph: Issued invoices are immutable. Cancel only unpaid invoices.
  - text: Filter by status
  - combobox "Filter by status":
    - option "All statuses" [selected]
    - option "Draft"
    - option "Issued"
    - option "Partially paid"
    - option "Paid"
    - option "Cancelled"
  - table:
    - rowgroup:
      - row "Invoice School / term Pupils Total Outstanding Status Actions":
        - columnheader "Invoice"
        - columnheader "School / term"
        - columnheader "Pupils"
        - columnheader "Total"
        - columnheader "Outstanding"
        - columnheader "Status"
        - columnheader "Actions"
    - rowgroup:
      - row "INV-RL-mwzbiv9n-3-ossyhk Release IT mwzbiv9n-3-ossyhk Year mwzbiv9n-3-ossyhk · Term mwzbiv9n-3-ossyhk 1 ZSO 15.00 ZSO 15.00 Issued View Cancel":
        - cell "INV-RL-mwzbiv9n-3-ossyhk"
        - cell "Release IT mwzbiv9n-3-ossyhk Year mwzbiv9n-3-ossyhk · Term mwzbiv9n-3-ossyhk"
        - cell "1"
        - cell "ZSO 15.00"
        - cell "ZSO 15.00"
        - cell "Issued"
        - cell "View Cancel":
          - button "View"
          - button "Cancel"
      - row "INV-RL-mwzag86x-2-x9okic Release IT mwzag86x-2-x9okic Year mwzag86x-2-x9okic · Term mwzag86x-2-x9okic 1 ZSN 15.00 ZSN 0.00 Paid View":
        - cell "INV-RL-mwzag86x-2-x9okic"
        - cell "Release IT mwzag86x-2-x9okic Year mwzag86x-2-x9okic · Term mwzag86x-2-x9okic"
        - cell "1"
        - cell "ZSN 15.00"
        - cell "ZSN 0.00"
        - cell "Paid"
        - cell "View":
          - button "View"
- contentinfo: Wise Grade · Platform administration
- dialog "Confirm your identity":
  - heading "Confirm your identity" [level=2]
  - paragraph: Creating an invoice snapshots current per-pupil pricing for the selected term. Confirm your identity to continue.
  - button "Close dialog"
  - text: Current password
  - textbox "Current password"
  - text: Authenticator or recovery code
  - textbox "Authenticator or recovery code"
  - paragraph: Required only when multi-factor authentication is enabled.
  - paragraph: The confirmation is valid for five minutes and can be used once.
  - button "Cancel"
  - button "Confirm"
```

# Test source

```ts
  1   | import { Buffer } from 'node:buffer'
  2   | import { expect, test, type Page } from '@playwright/test'
  3   | import {
  4   |   EVIDENCE_PNG_BASE64,
  5   |   SCHOOL_A,
  6   |   chooseTerm,
  7   |   login,
  8   |   signOut,
  9   |   trackPageErrors,
  10  | } from './support'
  11  | 
  12  | const PAYMENT_REFERENCE = 'P6C-BANK-0001'
  13  | 
  14  | async function openPlatformTab(page: Page, tab: string): Promise<void> {
  15  |   await page.goto('/platform/billing')
  16  |   await page.getByRole('button', { name: tab, exact: true }).click()
  17  | }
  18  | 
  19  | async function openPlatformBatch(page: Page): Promise<void> {
  20  |   await page.goto('/platform/reports')
  21  |   const inspect = page.getByRole('button', { name: 'Inspect' }).first()
  22  |   await expect(inspect).toBeVisible()
  23  |   await inspect.click()
  24  |   await expect(
  25  |     page.getByText('Controlled release is deliberate and audited'),
  26  |   ).toBeVisible()
  27  | }
  28  | 
  29  | test.describe.serial('Phase 6C · billing, payment and controlled release', () => {
  30  |   test('platform issues a per-pupil invoice for the generated batch', async ({
  31  |     page,
  32  |   }) => {
  33  |     const pageErrors = trackPageErrors(page)
  34  |     await login(page, 'platform')
  35  |     await openPlatformTab(page, 'Invoices')
  36  | 
  37  |     await page.getByLabel('School').selectOption({ label: SCHOOL_A })
  38  |     await page.getByLabel('Academic year').selectOption({ label: '2026/2027' })
  39  |     await page.getByLabel('Term').selectOption({ label: 'Term 1' })
  40  | 
  41  |     await page.getByRole('button', { name: 'Create draft' }).click()
  42  | 
  43  |     await expect(
  44  |       page.getByRole('status').filter({ hasText: 'created for 2 unique pupils' }),
> 45  |     ).toBeVisible()
      |       ^ Error: expect(locator).toBeVisible() failed
  46  | 
  47  |     const row = page.getByRole('row').filter({ hasText: SCHOOL_A }).first()
  48  |     await expect(row).toContainText('Draft')
  49  |     await expect(row).toContainText('2')
  50  | 
  51  |     await row.getByRole('button', { name: 'Issue', exact: true }).click()
  52  |     const dialog = page.getByRole('dialog')
  53  |     await expect(dialog).toContainText('Issue this invoice?')
  54  |     await dialog.getByRole('button', { name: 'Issue invoice' }).click()
  55  | 
  56  |     await expect(row).toContainText('Issued')
  57  |     await expect(row).toContainText(/GH₵10\.00/)
  58  | 
  59  |     await page.screenshot({
  60  |       path: '.artifacts/phase6c/screenshots/platform-invoice-issued.png',
  61  |       fullPage: true,
  62  |     })
  63  | 
  64  |     expect(pageErrors).toEqual([])
  65  |     await signOut(page)
  66  |   })
  67  | 
  68  |   test('platform cannot approve an unpaid batch', async ({ page }) => {
  69  |     await login(page, 'platform')
  70  |     await openPlatformBatch(page)
  71  | 
  72  |     await expect(
  73  |       page.getByText('Eligibility problems block approval and release'),
  74  |     ).toBeVisible()
  75  |     await expect(
  76  |       page.getByText(
  77  |         'The corresponding invoice is not fully paid. Payment verification alone does not authorise release.',
  78  |       ),
  79  |     ).toBeVisible()
  80  | 
  81  |     await signOut(page)
  82  |   })
  83  | 
  84  |   test('school submits full manual payment evidence', async ({ page }) => {
  85  |     const pageErrors = trackPageErrors(page)
  86  |     await login(page, 'admin')
  87  |     await page.goto('/dashboard/billing')
  88  | 
  89  |     await expect(
  90  |       page.getByRole('heading', { name: 'Billing & payments' }),
  91  |     ).toBeVisible()
  92  | 
  93  |     await page.getByRole('button', { name: 'View invoice' }).first().click()
  94  |     await page.getByRole('button', { name: 'Add payment evidence' }).click()
  95  | 
  96  |     const amount = page.getByLabel(/Amount \(GHS\)/)
  97  |     await expect(amount).toHaveValue('10.00')
  98  | 
  99  |     await page.getByLabel('Payment reference').fill(PAYMENT_REFERENCE)
  100 |     await page
  101 |       .getByLabel('Payer name (optional)')
  102 |       .fill('Phase 6C Demo Academy Bursar')
  103 | 
  104 |     await page.locator('input[type="file"]').setInputFiles({
  105 |       name: 'phase6c-evidence.png',
  106 |       mimeType: 'image/png',
  107 |       buffer: Buffer.from(EVIDENCE_PNG_BASE64, 'base64'),
  108 |     })
  109 | 
  110 |     await page.getByRole('button', { name: 'Submit for verification' }).click()
  111 | 
  112 |     const paymentRow = page
  113 |       .getByRole('row')
  114 |       .filter({ hasText: PAYMENT_REFERENCE })
  115 |       .first()
  116 |     await expect(paymentRow).toBeVisible()
  117 |     await expect(paymentRow).toContainText('Pending')
  118 |     await expect(paymentRow).toContainText(/GH₵10\.00/)
  119 | 
  120 |     await page.screenshot({
  121 |       path: '.artifacts/phase6c/screenshots/payment-submitted-pending.png',
  122 |       fullPage: true,
  123 |     })
  124 | 
  125 |     expect(pageErrors).toEqual([])
  126 |     await signOut(page)
  127 |   })
  128 | 
  129 |   test('platform verifies the payment and updates the invoice balance', async ({
  130 |     page,
  131 |   }) => {
  132 |     const pageErrors = trackPageErrors(page)
  133 |     await login(page, 'platform')
  134 |     await openPlatformTab(page, 'Payments')
  135 | 
  136 |     const pendingCard = page
  137 |       .locator('article')
  138 |       .filter({ hasText: PAYMENT_REFERENCE })
  139 |       .first()
  140 |     await expect(pendingCard).toBeVisible()
  141 |     await expect(
  142 |       page.getByRole('heading', { name: 'Awaiting verification' }),
  143 |     ).toBeVisible()
  144 | 
  145 |     await pendingCard.getByRole('button', { name: 'Verify' }).click()
```