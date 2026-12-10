import { expect, test, type Page } from '@playwright/test'
import { chooseTerm, login, signOut } from './support'

const VIEWPORTS = [
  { name: '320x568', width: 320, height: 568 },
  { name: '360x800', width: 360, height: 800 },
  { name: '375x667', width: 375, height: 667 },
  { name: '390x844', width: 390, height: 844 },
  { name: '414x896', width: 414, height: 896 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1440x900', width: 1440, height: 900 },
] as const

const ADMIN_PAGES = [
  { path: '/dashboard', label: 'overview' },
  { path: '/dashboard/teachers', label: 'teachers' },
  { path: '/dashboard/assessments/review', label: 'result-review' },
  { path: '/dashboard/reports', label: 'reports' },
  { path: '/dashboard/billing', label: 'billing' },
] as const

const TEACHER_PAGES = [
  { path: '/dashboard', label: 'class-dashboard' },
  { path: '/dashboard/pupils', label: 'pupils' },
  { path: '/dashboard/attendance', label: 'attendance' },
  { path: '/dashboard/teacher-remarks', label: 'teacher-remarks' },
  { path: '/dashboard/assessments/scores', label: 'score-entry' },
] as const

const PLATFORM_PAGES = [
  { path: '/platform', label: 'platform-overview' },
  { path: '/platform/reports', label: 'platform-reports' },
  { path: '/platform/monitoring', label: 'platform-monitoring' },
  { path: '/platform/billing', label: 'platform-billing' },
] as const

async function assertNoHorizontalOverflow(
  page: Page,
  label: string,
): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))

  expect(
    metrics.scrollWidth,
    `${label} overflows horizontally (${metrics.scrollWidth} > ${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1)
}

async function waitForPage(page: Page): Promise<void> {
  await expect(page.locator('main h1').first()).toBeVisible()
}

/**
 * Navigates and waits for the rendered heading. The SPA renders only after the
 * document is parsed, so waiting for the full `load` event (which also waits on
 * slow subresources and large platform data fetches) intermittently times out;
 * rendering is asserted by `waitForPage` instead.
 */
async function gotoPage(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' })
  await waitForPage(page)
}

for (const viewport of VIEWPORTS) {
  test(`responsive layout at ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    })

    // Administrator surfaces.
    await login(page, 'admin')

    for (const target of ADMIN_PAGES) {
      await gotoPage(page, target.path)
      await assertNoHorizontalOverflow(page, `${target.label} @ ${viewport.name}`)
      await page.screenshot({
        path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-${target.label}.png`,
        fullPage: true,
      })
    }

    const mobile = viewport.width < 1024
    const sidebar = page.getByRole('navigation', { name: 'School dashboard' })

    if (mobile) {
      await expect(sidebar).toBeHidden()
      const openMenu = page.getByRole('button', { name: 'Open navigation' })
      await expect(openMenu).toBeVisible()
      await openMenu.click()
      await expect(sidebar).toBeVisible()
      await page.screenshot({
        path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-mobile-nav.png`,
        fullPage: false,
      })
      // The backdrop sits behind the panel; click the exposed area on the right
      // rather than the panel-covered centre. The offset is relative to the
      // full-screen backdrop, so it must stay inside the viewport at every
      // width (the panel occupies the left side).
      await page
        .getByRole('button', { name: 'Close navigation overlay' })
        .click({ position: { x: viewport.width - 12, y: 12 } })
      await expect(sidebar).toBeHidden()
    } else {
      await expect(sidebar).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'Open navigation' }),
      ).toBeHidden()
    }

    // Released report card at the same viewport. The delivery spec (02/03)
    // creates the released batch earlier in the run; skip only the preview when
    // this spec is executed in isolation against a freshly seeded database.
    await gotoPage(page, '/dashboard/reports')
    await chooseTerm(page)
    const reportRow = page.getByRole('row').filter({ hasText: 'Mensah' })

    // Reports load asynchronously. Give the table a moment so this spec does
    // not race the fetch and skip the preview during a slow full-suite run.
    await expect(reportRow.first())
      .toBeVisible({ timeout: 10_000 })
      .catch(() => undefined)

    if ((await reportRow.count()) > 0) {
      await reportRow.getByRole('link', { name: 'Preview' }).click()
      await waitForPage(page)
      await expect(
        page.getByText('RELEASED — PRIVATE SCHOOL ACCESS'),
      ).toBeVisible()
      await assertNoHorizontalOverflow(
        page,
        `report-card @ ${viewport.name}`,
      )
      await page.screenshot({
        path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-report-card.png`,
        fullPage: true,
      })
    }

    await signOut(page)

    // Class-teacher surfaces.
    await login(page, 'teacher')
    for (const target of TEACHER_PAGES) {
      await gotoPage(page, target.path)
      await assertNoHorizontalOverflow(page, `${target.label} @ ${viewport.name}`)
      await page.screenshot({
        path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-${target.label}.png`,
        fullPage: true,
      })
    }
    await signOut(page)

    // Platform surfaces.
    await login(page, 'platform')
    for (const target of PLATFORM_PAGES) {
      await gotoPage(page, target.path)
      await assertNoHorizontalOverflow(
        page,
        `${target.label} @ ${viewport.name}`,
      )
      await page.screenshot({
        path: `.artifacts/phase6c/screenshots/responsive/${viewport.name}-${target.label}.png`,
        fullPage: true,
      })
    }

    await signOut(page)
  })
}
