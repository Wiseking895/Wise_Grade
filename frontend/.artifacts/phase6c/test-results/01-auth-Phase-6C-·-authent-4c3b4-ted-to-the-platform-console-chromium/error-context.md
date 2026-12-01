# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 01-auth.spec.ts >> Phase 6C · authentication and route authorization >> platform administrator is isolated to the platform console
- Location: tests\e2e\01-auth.spec.ts:86:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('heading', { name: 'Platform billing' })
Expected: visible
Timeout: 15000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByRole('heading', { name: 'Platform billing' }) with timeout 15000ms
  - waiting for getByRole('heading', { name: 'Platform billing' })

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
  - paragraph: Platform overview
  - paragraph: Live figures across every Wise Grade school
- main:
  - heading "Platform overview" [level=1]
  - paragraph: Live figures calculated from Wise Grade records across every school.
  - button "Refresh"
  - region "School figures":
    - paragraph: Registered schools
    - paragraph: "5"
    - paragraph: 5 active · 0 suspended
    - paragraph: Registered pupils
    - paragraph: "11"
    - paragraph: Active pupils across all schools
    - paragraph: Registered teachers
    - paragraph: "3"
    - paragraph: 10 active platform users
    - paragraph: Academic years
    - paragraph: "5"
    - paragraph: "1 open terms · current: Term 1"
    - paragraph: Reports prepared
    - paragraph: "2"
    - paragraph: 0 awaiting platform generation
    - paragraph: Reports released
    - paragraph: "0"
    - paragraph: 0 awaiting generation · 0 on hold
    - paragraph: Payments awaiting verification
    - paragraph: "0"
    - paragraph: Submitted payments that have not been verified
    - paragraph: Verified payments
    - paragraph: ZSN 0.00
    - paragraph: 0 verified payment record(s)
    - paragraph: Outstanding school payments
    - paragraph: ZSN 15.00
    - paragraph: Issued and partially paid invoices
  - heading "Recent platform activity" [level=2]
  - paragraph: Append-only audit events from platform, billing and calendar sources.
  - link "View all audit logs":
    - /url: /platform/audit
  - table:
    - rowgroup:
      - row "When Source Action School Actor":
        - columnheader "When"
        - columnheader "Source"
        - columnheader "Action"
        - columnheader "School"
        - columnheader "Actor"
    - rowgroup:
      - row "1 Dec 2026, 05:04 Platform Login Succeeded Platform Platform Reviewer":
        - cell "1 Dec 2026, 05:04"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "Platform Reviewer"
      - row "1 Dec 2026, 05:04 Platform Login Succeeded Platform Kwame Teacher":
        - cell "1 Dec 2026, 05:04"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "Kwame Teacher"
      - row "1 Dec 2026, 05:03 Platform Login Succeeded Platform Akosua Admin":
        - cell "1 Dec 2026, 05:03"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "Akosua Admin"
      - row "1 Dec 2026, 05:02 Platform Login Succeeded Platform System":
        - cell "1 Dec 2026, 05:02"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 05:01 Platform Login Succeeded Platform System":
        - cell "1 Dec 2026, 05:01"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 05:01 Platform Login Succeeded Platform System":
        - cell "1 Dec 2026, 05:01"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 05:00 Platform Login Succeeded Platform System":
        - cell "1 Dec 2026, 05:00"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 05:00 Platform Login Succeeded Platform System":
        - cell "1 Dec 2026, 05:00"
        - cell "Platform"
        - cell "Login Succeeded"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Invoice Cancelled Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Invoice Cancelled"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Invoice Cancelled Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Invoice Cancelled"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Online Payment Verified Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Online Payment Verified"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Manual Payment Verified Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Manual Payment Verified"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Manual Payment Verified Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Manual Payment Verified"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Manual Payment Verified Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Manual Payment Verified"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Manual Payment Verified Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Manual Payment Verified"
        - cell "Platform"
        - cell "System"
      - row "1 Dec 2026, 03:50 Billing Manual Payment Verified Platform System":
        - cell "1 Dec 2026, 03:50"
        - cell "Billing"
        - cell "Manual Payment Verified"
        - cell "Platform"
        - cell "System"
  - heading "Calculated 1 Dec 2026, 05:04" [level=2]
  - paragraph: Every figure above is queried from PostgreSQL at request time. Report release remains separate from academic acceptance and payment verification.
- contentinfo: Wise Grade · Platform administration
```

# Test source

```ts
  1   | import { expect, test } from '@playwright/test'
  2   | import { ACCOUNTS, SCHOOL_A, login, signOut } from './support'
  3   | 
  4   | test.describe('Phase 6C · authentication and route authorization', () => {
  5   |   test('anonymous visitors are redirected to the login screen', async ({
  6   |     page,
  7   |   }) => {
  8   |     await page.goto('/dashboard')
  9   |     await expect(page).toHaveURL(/\/login$/)
  10  |     await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  11  | 
  12  |     await page.goto('/platform/billing')
  13  |     await expect(page).toHaveURL(/\/login$/)
  14  |   })
  15  | 
  16  |   test('school administrator lands on the dashboard with admin navigation', async ({
  17  |     page,
  18  |   }) => {
  19  |     await login(page, 'admin')
  20  | 
  21  |     await expect(
  22  |       page.getByRole('heading', { name: `Welcome, ${SCHOOL_A}` }),
  23  |     ).toBeVisible()
  24  | 
  25  |     const nav = page.getByRole('navigation', { name: 'School dashboard' })
  26  |     for (const label of [
  27  |       'Overview',
  28  |       'School profile',
  29  |       'Calendar',
  30  |       'Teachers',
  31  |       'Billing & payments',
  32  |       'Released reports',
  33  |     ]) {
  34  |       await expect(nav.getByRole('link', { name: label })).toBeVisible()
  35  |     }
  36  | 
  37  |     // Academic operations belong to teaching staff, and report generation,
  38  |     // review and release belong to the platform console.
  39  |     for (const label of [
  40  |       'Classes',
  41  |       'Pupils',
  42  |       'Subjects',
  43  |       'Score entry',
  44  |       'Submissions',
  45  |       'Report release',
  46  |     ]) {
  47  |       await expect(nav.getByRole('link', { name: label })).toHaveCount(0)
  48  |     }
  49  | 
  50  |     // Session survives a full reload (cookie + /auth/me).
  51  |     await page.reload()
  52  |     await expect(
  53  |       page.getByRole('heading', { name: `Welcome, ${SCHOOL_A}` }),
  54  |     ).toBeVisible()
  55  |   })
  56  | 
  57  |   test('class teacher never receives administrator navigation or billing routes', async ({
  58  |     page,
  59  |   }) => {
  60  |     await login(page, 'teacher')
  61  | 
  62  |     const nav = page.getByRole('navigation', { name: 'School dashboard' })
  63  |     await expect(nav.getByRole('link', { name: 'Calendar' })).toBeVisible()
  64  |     // Class teachers manage their class from the Class Dashboard; the
  65  |     // standalone class listing belongs to subject teachers only.
  66  |     await expect(nav.getByRole('link', { name: 'Classes' })).toHaveCount(0)
  67  |     await expect(
  68  |       nav.getByRole('link', { name: 'Class Dashboard' }),
  69  |     ).toBeVisible()
  70  |     await expect(nav.getByRole('link', { name: 'Score entry' })).toBeVisible()
  71  |     await expect(nav.getByRole('link', { name: 'Pupils' })).toBeVisible()
  72  |     await expect(nav.getByRole('link', { name: 'Billing & payments' })).toHaveCount(0)
  73  |     await expect(nav.getByRole('link', { name: 'Report release' })).toHaveCount(0)
  74  |     await expect(nav.getByRole('link', { name: 'Teachers' })).toHaveCount(0)
  75  | 
  76  |     // Direct navigation to an admin-only route bounces back to the dashboard.
  77  |     await page.goto('/dashboard/teachers')
  78  |     await expect(page).toHaveURL(/\/dashboard$/)
  79  |     await page.goto('/dashboard/billing')
  80  |     await expect(page).toHaveURL(/\/dashboard$/)
  81  |     // The class listing is no longer a class-teacher route either.
  82  |     await page.goto('/dashboard/classes')
  83  |     await expect(page).toHaveURL(/\/dashboard$/)
  84  |   })
  85  | 
  86  |   test('platform administrator is isolated to the platform console', async ({
  87  |     page,
  88  |   }) => {
  89  |     await login(page, 'platform')
  90  | 
  91  |     await expect(page).toHaveURL(/\/platform/)
  92  |     await expect(
  93  |       page.getByRole('heading', { name: 'Platform billing' }),
> 94  |     ).toBeVisible()
      |       ^ Error: expect(locator).toBeVisible() failed
  95  | 
  96  |     const nav = page.getByRole('navigation', { name: 'Platform dashboard' })
  97  |     await expect(
  98  |       nav.getByRole('link', { name: 'Report review & release' }),
  99  |     ).toBeVisible()
  100 |     await expect(
  101 |       nav.getByRole('link', { name: 'Billing & payments' }),
  102 |     ).toBeVisible()
  103 | 
  104 |     // Platform admins have no school membership. The dashboard shell renders a
  105 |     // deliberate no-membership screen instead of exposing any school data.
  106 |     await page.goto('/dashboard')
  107 |     await expect(
  108 |       page.getByRole('heading', { name: 'No active school membership' }),
  109 |     ).toBeVisible()
  110 |     await expect(
  111 |       page.getByRole('navigation', { name: 'School dashboard' }),
  112 |     ).toHaveCount(0)
  113 | 
  114 |     await signOut(page)
  115 |   })
  116 | 
  117 |   test('school administrator cannot enter the platform console', async ({
  118 |     page,
  119 |   }) => {
  120 |     await login(page, 'admin')
  121 |     await page.goto('/platform/billing')
  122 |     await expect(page).toHaveURL(/\/dashboard$/)
  123 | 
  124 |     await signOut(page)
  125 |   })
  126 | 
  127 |   test('wrong credentials are rejected without revealing which field failed', async ({
  128 |     page,
  129 |   }) => {
  130 |     await page.goto('/login')
  131 |     await page.getByLabel('Email address').fill(ACCOUNTS.admin)
  132 |     await page.getByLabel('Password').fill('Definitely-Wrong-2026')
  133 |     await page.getByRole('button', { name: 'Sign in' }).click()
  134 | 
  135 |     await expect(page.getByRole('alert')).toContainText(
  136 |       /invalid email or password/i,
  137 |     )
  138 |     await expect(page).toHaveURL(/\/login$/)
  139 |   })
  140 | })
  141 | 
```