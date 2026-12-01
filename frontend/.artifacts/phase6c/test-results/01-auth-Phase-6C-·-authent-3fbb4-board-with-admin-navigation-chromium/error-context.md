# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 01-auth.spec.ts >> Phase 6C · authentication and route authorization >> school administrator lands on the dashboard with admin navigation
- Location: tests\e2e\01-auth.spec.ts:16:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('navigation', { name: 'School dashboard' }).getByRole('link', { name: 'Released reports' })
Expected: visible
Timeout: 15000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByRole('navigation', { name: 'School dashboard' }).getByRole('link', { name: 'Released reports' }) with timeout 15000ms
  - waiting for getByRole('navigation', { name: 'School dashboard' }).getByRole('link', { name: 'Released reports' })

```

```yaml
- complementary:
  - paragraph: Phase 6C Demo Academy
  - paragraph: School administrator
  - navigation "School dashboard":
    - link "Overview":
      - /url: /dashboard
    - link "School profile":
      - /url: /dashboard/school
    - link "School session":
      - /url: /dashboard/session-settings
    - link "Calendar":
      - /url: /dashboard/calendar
    - link "Pupils":
      - /url: /dashboard/pupils
    - link "Teachers":
      - /url: /dashboard/teachers
    - link "Pupil duplicates":
      - /url: /dashboard/pupil-duplicates
    - link "Billing & payments":
      - /url: /dashboard/billing
    - link "Submissions":
      - /url: /dashboard/assessments/submissions
    - link "Result review":
      - /url: /dashboard/assessments/review
    - link "Reports":
      - /url: /dashboard/reports
  - paragraph: Akosua Admin
  - paragraph: admin.a@phase6c.test
  - button "Sign out"
- banner:
  - paragraph: Phase 6C Demo Academy
  - paragraph: School administrator
  - 'button "Location and timezone: Europe/Berlin"': Detect location Europe/Berlin
- main:
  - heading "Welcome, Phase 6C Demo Academy" [level=1]
  - paragraph: You are signed in as School administrator. This dashboard shows live data from your school's Wise Grade workspace.
  - text: Active membership
  - paragraph: Active classes
  - paragraph: "1"
  - paragraph: Active pupils
  - paragraph: "2"
  - paragraph: Class subjects
  - paragraph: "3"
  - heading "School profile" [level=2]
  - paragraph: Phase 6C Demo Academy
  - term: Contact email
  - definition: school-a@phase6c.test
  - term: Phone
  - definition: "+233200000001"
  - term: School timezone
  - definition: Africa/Accra
  - link "Edit school profile":
    - /url: /dashboard/school
  - heading "Subjects by class" [level=2]
  - paragraph: Number of subjects each class currently offers. Subject details are managed by the assigned class teacher.
  - table:
    - rowgroup:
      - row "Class Class teacher Number of subjects Status":
        - columnheader "Class"
        - columnheader "Class teacher"
        - columnheader "Number of subjects"
        - columnheader "Status"
    - rowgroup:
      - row "Basic 5A Kwame Teacher 3 Active":
        - cell "Basic 5A"
        - cell "Kwame Teacher"
        - cell "3"
        - cell "Active"
  - heading "Pupils" [level=2]
  - paragraph: Read-only pupil information. Registration and updates are handled by the assigned class teacher.
  - table:
    - rowgroup:
      - row "Pupil Admission number Class Status":
        - columnheader "Pupil"
        - columnheader "Admission number"
        - columnheader "Class"
        - columnheader "Status"
    - rowgroup:
      - row "Ama Mensah ADM-6C-001 Basic 5A Active":
        - cell "Ama Mensah"
        - cell "ADM-6C-001"
        - cell "Basic 5A"
        - cell "Active"
      - row "Kojo Owusu ADM-6C-002 Basic 5A Active":
        - cell "Kojo Owusu"
        - cell "ADM-6C-002"
        - cell "Basic 5A"
        - cell "Active"
- contentinfo: Wise Grade · Smarter Reports. Better Learning.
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
> 34  |       await expect(nav.getByRole('link', { name: label })).toBeVisible()
      |                                                            ^ Error: expect(locator).toBeVisible() failed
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
  94  |     ).toBeVisible()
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
```