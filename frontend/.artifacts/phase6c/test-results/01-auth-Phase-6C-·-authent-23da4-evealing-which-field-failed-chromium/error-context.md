# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 01-auth.spec.ts >> Phase 6C · authentication and route authorization >> wrong credentials are rejected without revealing which field failed
- Location: tests\e2e\01-auth.spec.ts:127:3

# Error details

```
Error: expect(locator).toContainText(expected) failed

Locator: getByRole('alert')
Expected pattern: /invalid email or password/i
Received string:  "The email address or password is incorrect."
Timeout: 15000ms

Call log:
  - Expect "toContainText" getByRole('alert') with timeout 15000ms
  - waiting for getByRole('alert')
    32 × locator resolved to <div role="alert" class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">The email address or password is incorrect.</div>
       - unexpected value "The email address or password is incorrect."

```

```yaml
- alert: The email address or password is incorrect.
```

# Test source

```ts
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
> 135 |     await expect(page.getByRole('alert')).toContainText(
      |                                           ^ Error: expect(locator).toContainText(expected) failed
  136 |       /invalid email or password/i,
  137 |     )
  138 |     await expect(page).toHaveURL(/\/login$/)
  139 |   })
  140 | })
  141 | 
```