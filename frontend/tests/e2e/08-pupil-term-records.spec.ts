import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { login } from './support'

const WIDTHS = [320, 360, 390, 430, 768, 1024, 1280, 1440] as const

const FEATURES = [
  { path: '/dashboard/attendance', heading: 'Class attendance', field: 'Days present' },
  { path: '/dashboard/interest', heading: 'Interest', field: 'Interest' },
  { path: '/dashboard/conduct', heading: 'Conduct', field: 'Conduct' },
  { path: '/dashboard/attitude', heading: 'Attitude', field: 'Attitude' },
] as const

const SAVED = /^Saved(?: at \d|$)/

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

async function openPupil(
  page: Page,
  path: string,
  pupilName = 'Kojo Owusu',
): Promise<void> {
  await page.goto(path)
  await waitForPage(page)

  await page
    .locator('main')
    .getByRole('button', { name: new RegExp(pupilName) })
    .first()
    .click()

  await expect(page).toHaveURL(/pupilId=/)
  await expect(
    page.getByRole('heading', { name: new RegExp(pupilName) }),
  ).toBeVisible()
}

async function waitForSaved(page: Page): Promise<void> {
  await expect(page.getByText(SAVED).first()).toBeVisible()
}

test('selecting a pupil opens that pupil directly in all four features', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await login(page, 'teacher')

  for (const feature of FEATURES) {
    await openPupil(page, feature.path)

    // The individual working interface is visible straight away, with no
    // intermediate pupil list and no scroll jump.
    await expect(page.getByLabel(feature.field)).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Previous' }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next' })).toBeVisible()

    const position = page.getByText(/^Pupil \d+ of \d+$/)
    // Kojo (Owusu) sorts last among the class roster, so the position counter
    // reads "Pupil N of N" for the final pupil regardless of the roster size.
    await expect(position).toHaveText(/^Pupil (\d+) of \1$/)
    // Kojo is the last pupil, so Next is correctly unavailable.
    await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()
    await expect(
      page.getByRole('button', { name: 'Previous' }),
    ).toBeEnabled()

    // Returning to the class view remains available.
    await page.getByRole('button', { name: 'All pupils' }).click()
    await expect(page).not.toHaveURL(/pupilId=/)
    await expect(
      page.locator('main').getByRole('button', { name: /Kojo Owusu/ }).first(),
    ).toBeVisible()
  }
})

test('attendance autosaves, survives reload and never leaks between pupils', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await login(page, 'teacher')
  await openPupil(page, '/dashboard/attendance')

  // Delay the request so the Saving state is observable, not just guessed.
  await page.route('**/api/schools/**/reports/inputs', async (route) => {
    if (route.request().method() === 'PUT') {
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    await route.continue()
  })

  const daysPresent = page.getByLabel('Days present')

  await expect(daysPresent).toHaveValue('55')
  await daysPresent.fill('57')
  await daysPresent.blur()
  await expect(page.getByText('Saving…')).toBeVisible()
  await waitForSaved(page)

  await page.reload()
  await expect(
    page.getByRole('heading', { name: /Kojo Owusu/ }),
  ).toBeVisible()
  await expect(page.getByLabel('Days present')).toHaveValue('57')

  // The class total travels with the pupil record.
  await expect(page.getByLabel('School days in the term')).toHaveValue('62')

  // Switching pupils loads that pupil's own saved value.
  await page.getByLabel('Pupil').selectOption({ label: 'Ama Mensah Akua' })
  await expect(
    page.getByRole('heading', { name: /Ama Mensah/ }),
  ).toBeVisible()
  await expect(page.getByLabel('Days present')).toHaveValue('60')

  await page.getByLabel('Pupil').selectOption({ label: 'Kojo Owusu' })
  await expect(page.getByLabel('Days present')).toHaveValue('57')

  await page.unroute('**/api/schools/**/reports/inputs')
})

test('interest autosaves rapidly, shows a failure and retries safely', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await login(page, 'teacher')
  await openPupil(page, '/dashboard/interest')

  const interest = page.getByLabel('Interest')

  // Rapid edits must coalesce into the newest value.
  await interest.fill('R')
  await interest.fill('Reads')
  await interest.fill('Reads widely and enjoys science club.')
  await interest.blur()
  await waitForSaved(page)

  await page.reload()
  await expect(
    page.getByRole('heading', { name: /Kojo Owusu/ }),
  ).toBeVisible()
  await expect(page.getByLabel('Interest')).toHaveValue(
    'Reads widely and enjoys science club.',
  )

  // Fail exactly one request, then let the explicit Retry succeed.
  let failNext = true
  await page.route('**/api/schools/**/reports/inputs', async (route) => {
    if (route.request().method() === 'PUT' && failNext) {
      failNext = false
      await route.abort('failed')
      return
    }

    await route.continue()
  })

  const retryValue = 'Retried after a dropped connection.'
  await interest.fill(retryValue)
  await interest.blur()

  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: /could not reach the server|could not save/i })
      .first(),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Retry' }).click()
  await waitForSaved(page)

  await page.reload()
  await expect(page.getByLabel('Interest')).toHaveValue(retryValue)

  // Clearing the field persists as an empty (null) stored value.
  await interest.fill('')
  await interest.blur()
  await waitForSaved(page)
  await page.reload()
  await expect(page.getByLabel('Interest')).toHaveValue('')

  await page.unroute('**/api/schools/**/reports/inputs')
})

test('pending text is flushed before switching pupil', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await login(page, 'teacher')
  await openPupil(page, '/dashboard/conduct')

  const conduct = page.getByLabel('Conduct')
  const pendingValue = 'Completes work carefully and helps others.'

  await conduct.fill(pendingValue)
  // No blur and no wait: switch pupil immediately while the save is pending.
  await page.getByLabel('Pupil').selectOption({ label: 'Ama Mensah Akua' })

  await expect(
    page.getByRole('heading', { name: /Ama Mensah/ }),
  ).toBeVisible()
  await expect(page.getByLabel('Conduct')).not.toHaveValue(pendingValue)

  await page.getByLabel('Pupil').selectOption({ label: 'Kojo Owusu' })
  await expect(page.getByLabel('Conduct')).toHaveValue(pendingValue)
})

test('backend rejects an input for a pupil outside the selected class', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await login(page, 'teacher')
  await openPupil(page, '/dashboard/attendance')

  let savedBody: Record<string, unknown> | null = null
  let savedUrl = ''
  page.on('request', (request) => {
    if (
      request.method() === 'PUT' &&
      request.url().includes('/reports/inputs')
    ) {
      savedUrl = request.url()
      savedBody = request.postDataJSON() as Record<string, unknown>
    }
  })

  const daysPresent = page.getByLabel('Days present')
  await daysPresent.fill('58')
  await daysPresent.blur()
  await waitForSaved(page)

  expect(savedBody).not.toBeNull()
  expect(savedUrl).toContain('/reports/inputs')

  const response = await page.request.put(savedUrl, {
    data: {
      ...savedBody!,
      pupilId: randomUUID(),
    },
    failOnStatusCode: false,
  })

  expect([400, 403, 404]).toContain(response.status())
})

for (const width of WIDTHS) {
  test(`responsive pupil record layout at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await login(page, 'teacher')

    for (const feature of FEATURES) {
      await page.goto(feature.path)
      await waitForPage(page)
      await assertNoHorizontalOverflow(
        page,
        `${feature.heading} roster @ ${width}px`,
      )

      await page
        .locator('main')
        .getByRole('button', { name: /Kojo Owusu/ })
        .first()
        .click()
      await expect(
        page.getByRole('heading', { name: /Kojo Owusu/ }),
      ).toBeVisible()
      await assertNoHorizontalOverflow(
        page,
        `${feature.heading} pupil @ ${width}px`,
      )
    }
  })
}
