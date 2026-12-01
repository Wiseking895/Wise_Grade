# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 05-responsive.spec.ts >> responsive layout at 768x1024
- Location: tests\e2e\05-responsive.spec.ts:51:3

# Error details

```
TimeoutError: locator.click: Timeout 20000ms exceeded.
Call log:
  - waiting for getByRole('row').filter({ hasText: 'Mensah' }).getByRole('link', { name: 'Preview' })

```

# Page snapshot

```yaml
- generic [ref=f4e4]:
  - banner [ref=f4e5]:
    - generic [ref=f4e6]:
      - generic [ref=f4e7]:
        - button "Open navigation" [ref=f4e8]
        - generic [aria-hidden] [ref=f4e11]: P6
        - generic [ref=f4e12]:
          - paragraph [ref=f4e13]: Phase 6C Demo Academy
          - paragraph [ref=f4e14]: School administrator
      - 'button "Location and timezone: Europe/Berlin" [ref=f4e16]':
        - generic [ref=f4e20]:
          - generic [ref=f4e21]: Detect location
          - generic [ref=f4e22]: Europe/Berlin
  - main [ref=f4e23]:
    - generic [ref=f4e24]:
      - generic [ref=f4e25]:
        - generic [ref=f4e26]:
          - heading "Term reports" [level=1] [ref=f4e27]
          - paragraph [ref=f4e28]: Submit one report request for the term once the school administrator has accepted the results. The Wise Grade platform generates every eligible class and the completed reports become available to this school.
        - button "Refresh" [ref=f4e30]
      - generic [ref=f4e36]:
        - generic [ref=f4e37]:
          - generic [ref=f4e38]:
            - generic [ref=f4e39]: Academic term
            - combobox "Academic term" [ref=f4e40]:
              - option "2026/2027 · Term 1" [selected]
          - generic [ref=f4e41]:
            - generic [ref=f4e42]: Class filter
            - combobox "Class filter" [ref=f4e43]:
              - option "All classes" [selected]
              - option "Basic 5A"
            - paragraph [ref=f4e44]: Filter the available report cards below. Selecting a class also enables a printable class collection.
        - generic [ref=f4e45]:
          - generic [ref=f4e46]:
            - paragraph [ref=f4e47]: Term report request
            - paragraph [ref=f4e48]: One request covers every eligible class in 2026/2027 · Term 1.
          - button "Request term reports" [ref=f4e49]
      - generic [ref=f4e53]:
        - heading "No report request for this term" [level=2] [ref=f4e58]
        - paragraph [ref=f4e59]: Submit one term-wide request when the school administrator has accepted the academic results. The platform then generates the reports for every eligible class.
      - generic [ref=f4e60]:
        - generic [ref=f4e61]:
          - generic [ref=f4e62]:
            - heading "Generated reports" [level=2] [ref=f4e63]
            - paragraph [ref=f4e64]: 0 report cards · preview, print or download once generated
          - generic [ref=f4e65]:
            - generic [ref=f4e66]: 0 versions
            - button "Download class collection" [disabled] [ref=f4e70]
        - generic [ref=f4e75]:
          - heading "No generated reports yet" [level=2] [ref=f4e80]
          - paragraph [ref=f4e81]: Report cards appear here after the platform has generated them for this term.
  - contentinfo [ref=f4e82]: Wise Grade · Smarter Reports. Better Learning.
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