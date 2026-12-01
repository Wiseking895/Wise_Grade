# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 05-responsive.spec.ts >> responsive layout at 1440x900
- Location: tests\e2e\05-responsive.spec.ts:51:3

# Error details

```
TimeoutError: locator.click: Timeout 20000ms exceeded.
Call log:
  - waiting for getByRole('row').filter({ hasText: 'Mensah' }).getByRole('link', { name: 'Preview' })

```

# Page snapshot

```yaml
- generic [ref=f4e3]:
  - complementary [ref=f4e4]:
    - generic [ref=f4e5]:
      - generic [ref=f4e7]:
        - generic [aria-hidden] [ref=f4e9]: P6
        - generic [ref=f4e10]:
          - paragraph [ref=f4e11]: Phase 6C Demo Academy
          - paragraph [ref=f4e12]: School administrator
      - navigation "School dashboard" [ref=f4e13]:
        - link "Overview" [ref=f4e14] [cursor=pointer]:
          - /url: /dashboard
        - link "School profile" [ref=f4e20] [cursor=pointer]:
          - /url: /dashboard/school
        - link "School session" [ref=f4e26] [cursor=pointer]:
          - /url: /dashboard/session-settings
        - link "Calendar" [ref=f4e29] [cursor=pointer]:
          - /url: /dashboard/calendar
        - link "Pupils" [ref=f4e32] [cursor=pointer]:
          - /url: /dashboard/pupils
        - link "Teachers" [ref=f4e36] [cursor=pointer]:
          - /url: /dashboard/teachers
        - link "Pupil duplicates" [ref=f4e40] [cursor=pointer]:
          - /url: /dashboard/pupil-duplicates
        - link "Billing & payments" [ref=f4e45] [cursor=pointer]:
          - /url: /dashboard/billing
        - link "Submissions" [ref=f4e49] [cursor=pointer]:
          - /url: /dashboard/assessments/submissions
        - link "Result review" [ref=f4e53] [cursor=pointer]:
          - /url: /dashboard/assessments/review
        - link "Reports" [ref=f4e58] [cursor=pointer]:
          - /url: /dashboard/reports
      - generic [ref=f4e62]:
        - paragraph [ref=f4e63]: Akosua Admin
        - paragraph [ref=f4e64]: admin.a@phase6c.test
        - button "Sign out" [ref=f4e65]
  - generic [ref=f4e69]:
    - banner [ref=f4e70]:
      - generic [ref=f4e71]:
        - generic [ref=f4e72]:
          - generic [aria-hidden] [ref=f4e74]: P6
          - generic [ref=f4e75]:
            - paragraph [ref=f4e76]: Phase 6C Demo Academy
            - paragraph [ref=f4e77]: School administrator
        - 'button "Location and timezone: Europe/Berlin" [ref=f4e79]':
          - generic [ref=f4e83]:
            - generic [ref=f4e84]: Detect location
            - generic [ref=f4e85]: Europe/Berlin
    - main [ref=f4e86]:
      - generic [ref=f4e87]:
        - generic [ref=f4e88]:
          - generic [ref=f4e89]:
            - heading "Term reports" [level=1] [ref=f4e90]
            - paragraph [ref=f4e91]: Submit one report request for the term once the school administrator has accepted the results. The Wise Grade platform generates every eligible class and the completed reports become available to this school.
          - button "Refresh" [ref=f4e93]
        - generic [ref=f4e99]:
          - generic [ref=f4e100]:
            - generic [ref=f4e101]:
              - generic [ref=f4e102]: Academic term
              - combobox "Academic term" [ref=f4e103]:
                - option "2026/2027 · Term 1" [selected]
            - generic [ref=f4e104]:
              - generic [ref=f4e105]: Class filter
              - combobox "Class filter" [ref=f4e106]:
                - option "All classes" [selected]
                - option "Basic 5A"
              - paragraph [ref=f4e107]: Filter the available report cards below. Selecting a class also enables a printable class collection.
          - generic [ref=f4e108]:
            - generic [ref=f4e109]:
              - paragraph [ref=f4e110]: Term report request
              - paragraph [ref=f4e111]: One request covers every eligible class in 2026/2027 · Term 1.
            - button "Request term reports" [ref=f4e112]
        - generic [ref=f4e116]:
          - heading "No report request for this term" [level=2] [ref=f4e121]
          - paragraph [ref=f4e122]: Submit one term-wide request when the school administrator has accepted the academic results. The platform then generates the reports for every eligible class.
        - generic [ref=f4e123]:
          - generic [ref=f4e124]:
            - generic [ref=f4e125]:
              - heading "Generated reports" [level=2] [ref=f4e126]
              - paragraph [ref=f4e127]: 0 report cards · preview, print or download once generated
            - generic [ref=f4e128]:
              - generic [ref=f4e129]: 0 versions
              - button "Download class collection" [disabled] [ref=f4e133]
          - generic [ref=f4e138]:
            - heading "No generated reports yet" [level=2] [ref=f4e143]
            - paragraph [ref=f4e144]: Report cards appear here after the platform has generated them for this term.
    - contentinfo [ref=f4e145]: Wise Grade · Smarter Reports. Better Learning.
```

# Test source

```ts
  4   | const VIEWPORTS = [
  5   |   { name: '1440x900', width: 1440, height: 900 },
  6   |   { name: '1280x800', width: 1280, height: 800 },
  7   |   { name: '768x1024', width: 768, height: 1024 },
  8   |   { name: '390x844', width: 390, height: 844 },
  9   |   { name: '360x800', width: 360, height: 800 },
  10  | ] as const
  11  | 
  12  | const ADMIN_PAGES = [
  13  |   { path: '/dashboard', label: 'overview' },
  14  |   { path: '/dashboard/teachers', label: 'teachers' },
  15  |   { path: '/dashboard/billing', label: 'billing' },
  16  | ] as const
  17  | 
  18  | const TEACHER_PAGES = [
  19  |   { path: '/dashboard/classes', label: 'classes' },
  20  |   { path: '/dashboard/pupils', label: 'pupils' },
  21  |   { path: '/dashboard/assessments/scores', label: 'score-entry' },
  22  | ] as const
  23  | 
  24  | const PLATFORM_PAGES = [
  25  |   { path: '/platform/assessments', label: 'platform-assessments' },
  26  |   { path: '/platform/reports/generate', label: 'platform-generate' },
  27  |   { path: '/platform/billing', label: 'platform-billing' },
  28  |   { path: '/platform/reports', label: 'platform-reports' },
  29  | ] as const
  30  | 
  31  | async function assertNoHorizontalOverflow(
  32  |   page: Page,
  33  |   label: string,
  34  | ): Promise<void> {
  35  |   const metrics = await page.evaluate(() => ({
  36  |     scrollWidth: document.documentElement.scrollWidth,
  37  |     clientWidth: document.documentElement.clientWidth,
  38  |   }))
  39  | 
  40  |   expect(
  41  |     metrics.scrollWidth,
  42  |     `${label} overflows horizontally (${metrics.scrollWidth} > ${metrics.clientWidth})`,
  43  |   ).toBeLessThanOrEqual(metrics.clientWidth + 1)
  44  | }
  45  | 
  46  | async function waitForPage(page: Page): Promise<void> {
  47  |   await expect(page.locator('main h1').first()).toBeVisible()
  48  | }
  49  | 
  50  | for (const viewport of VIEWPORTS) {
  51  |   test(`responsive layout at ${viewport.name}`, async ({ page }) => {
  52  |     await page.setViewportSize({
  53  |       width: viewport.width,
  54  |       height: viewport.height,
  55  |     })
  56  | 
  57  |     // Administrator surfaces.
  58  |     await login(page, 'admin')
  59  | 
  60  |     for (const target of ADMIN_PAGES) {
  61  |       await page.goto(target.path)
  62  |       await waitForPage(page)
  63  |       await assertNoHorizontalOverflow(page, `${target.label} @ ${viewport.name}`)
  64  |       await page.screenshot({
  65  |         path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-${target.label}.png`,
  66  |         fullPage: true,
  67  |       })
  68  |     }
  69  | 
  70  |     const mobile = viewport.width < 1024
  71  |     const sidebar = page.getByRole('navigation', { name: 'School dashboard' })
  72  | 
  73  |     if (mobile) {
  74  |       await expect(sidebar).toBeHidden()
  75  |       const openMenu = page.getByRole('button', { name: 'Open navigation' })
  76  |       await expect(openMenu).toBeVisible()
  77  |       await openMenu.click()
  78  |       await expect(sidebar).toBeVisible()
  79  |       await page.screenshot({
  80  |         path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-mobile-nav.png`,
  81  |         fullPage: false,
  82  |       })
  83  |       // The backdrop sits behind the panel; click the exposed area on the right
  84  |       // rather than the panel-covered centre.
  85  |       await page
  86  |         .getByRole('button', { name: 'Close navigation overlay' })
  87  |         .click({ position: { x: 350, y: 12 } })
  88  |       await expect(sidebar).toBeHidden()
  89  |     } else {
  90  |       await expect(sidebar).toBeVisible()
  91  |       await expect(
  92  |         page.getByRole('button', { name: 'Open navigation' }),
  93  |       ).toBeHidden()
  94  |     }
  95  | 
  96  |     // Released report card at the same viewport (03 releases it before this
  97  |     // spec runs).
  98  |     await page.goto('/dashboard/reports')
  99  |     await chooseTerm(page)
  100 |     await page
  101 |       .getByRole('row')
  102 |       .filter({ hasText: 'Mensah' })
  103 |       .getByRole('link', { name: 'Preview' })
> 104 |       .click()
      |        ^ TimeoutError: locator.click: Timeout 20000ms exceeded.
  105 |     await waitForPage(page)
  106 |     await expect(
  107 |       page.getByText('RELEASED — PRIVATE SCHOOL ACCESS'),
  108 |     ).toBeVisible()
  109 |     await assertNoHorizontalOverflow(
  110 |       page,
  111 |       `report-card @ ${viewport.name}`,
  112 |     )
  113 |     await page.screenshot({
  114 |       path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-report-card.png`,
  115 |       fullPage: true,
  116 |     })
  117 | 
  118 |     await signOut(page)
  119 | 
  120 |     // Class-teacher surfaces.
  121 |     await login(page, 'teacher')
  122 |     for (const target of TEACHER_PAGES) {
  123 |       await page.goto(target.path)
  124 |       await waitForPage(page)
  125 |       await assertNoHorizontalOverflow(page, `${target.label} @ ${viewport.name}`)
  126 |       await page.screenshot({
  127 |         path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-${target.label}.png`,
  128 |         fullPage: true,
  129 |       })
  130 |     }
  131 |     await signOut(page)
  132 | 
  133 |     // Platform surfaces.
  134 |     await login(page, 'platform')
  135 |     for (const target of PLATFORM_PAGES) {
  136 |       await page.goto(target.path)
  137 |       await waitForPage(page)
  138 |       await assertNoHorizontalOverflow(
  139 |         page,
  140 |         `${target.label} @ ${viewport.name}`,
  141 |       )
  142 |       await page.screenshot({
  143 |         path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-${target.label}.png`,
  144 |         fullPage: true,
  145 |       })
  146 |     }
  147 | 
  148 |     await signOut(page)
  149 |   })
  150 | }
  151 | 
```