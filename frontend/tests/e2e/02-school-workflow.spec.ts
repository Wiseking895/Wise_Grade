import { expect, test, type Page } from '@playwright/test'
import {
  chooseTerm,
  countPdfPages,
  login,
  readStoredZipEntries,
  signOut,
  trackPageErrors,
} from './support'

/**
 * Phase 6C end-to-end school workflow, aligned with the current role model.
 *
 * Class teachers enter the five standard components through each pupil's
 * Pupil Session, submit class subject sheets, and the school administrator
 * reviews/accepts them. The platform's only operational action is report
 * generation, which releases a fully successful batch automatically.
 */
test.describe.serial('Phase 6C · school workflow', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  const COMPONENTS = [
    'Individual Test',
    'Group Work',
    'Class Test',
    'Project',
    'Examination',
  ] as const

  const SUBJECTS: Array<{
    name: string
    ama: Record<string, string>
    kojo: Record<string, string>
  }> = [
    {
      name: 'Mathematics',
      ama: {
        'Individual Test': '13',
        'Group Work': '12',
        'Class Test': '14',
        Project: '11',
        Examination: '82',
      },
      kojo: {
        'Individual Test': '10',
        'Group Work': '11',
        'Class Test': '12',
        Project: '9',
        Examination: '68',
      },
    },
    {
      name: 'English Language',
      ama: {
        'Individual Test': '12',
        'Group Work': '14',
        'Class Test': '13',
        Project: '12',
        Examination: '78',
      },
      kojo: {
        'Individual Test': '11',
        'Group Work': '9',
        'Class Test': '10',
        Project: '11',
        Examination: '64',
      },
    },
    {
      name: 'Integrated Science',
      ama: {
        'Individual Test': '14',
        'Group Work': '13',
        'Class Test': '12',
        Project: '13',
        Examination: '84',
      },
      kojo: {
        'Individual Test': '9',
        'Group Work': '10',
        'Class Test': '11',
        Project: '10',
        Examination: '66',
      },
    },
  ]

  async function openPupilSession(
    page: Page,
    lastName: string,
  ): Promise<void> {
    await page.goto('/dashboard/pupils')
    const card = page
      .getByRole('article')
      .filter({ hasText: lastName })
      .first()
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'View', exact: true }).click()
    await expect(page).toHaveURL(/\/dashboard\/pupils\/[0-9a-f-]+$/)
    await expect(
      page.getByRole('button', { name: 'Assessment', exact: true }),
    ).toBeVisible()
  }

  async function enterSubjectScores(
    page: Page,
    subjectName: string,
    scores: Record<string, string>,
  ): Promise<void> {
    await page.getByRole('button', { name: 'Assessment', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: 'Assessment' })
    await expect(dialog).toBeVisible()

    const subject = dialog.getByLabel('Subject', { exact: true })
    await expect(
      subject.locator('option', { hasText: subjectName }).first(),
    ).toBeAttached()
    await subject.selectOption({ label: subjectName })

    await expect(
      dialog.getByRole('heading', { name: 'Assessment components' }),
    ).toBeVisible()

    for (const component of COMPONENTS) {
      const input = dialog.getByLabel(`${component} score`, { exact: true })
      await expect(input).toBeVisible()
      await input.fill(scores[component]!)
    }

    // Blurring the last input flushes the debounced autosave immediately.
    await dialog.getByRole('heading', { name: 'Assessment components' }).click()
    await expect(
      dialog.getByRole('status').filter({ hasText: /^Saved/ }).first(),
    ).toBeVisible()

    await dialog.getByRole('button', { name: 'Close dialog' }).click()
    await expect(dialog).toBeHidden()
  }

  async function submitSubject(page: Page, subjectName: string): Promise<void> {
    await page.getByLabel('Subject', { exact: true }).selectOption({
      label: subjectName,
    })
    await expect(page.getByText('2/2 complete').first()).toBeVisible()

    const submit = page.getByRole('button', { name: 'Submit results' })
    await expect(submit).toBeEnabled()
    await submit.click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Submit results for review?')
    await dialog.getByRole('button', { name: 'Submit and lock' }).click()

    await expect(
      page
        .getByRole('status')
        .filter({ hasText: `Results submitted for Basic 5A ${subjectName}.` }),
    ).toBeVisible()
    await expect(page.getByText('Locked').first()).toBeVisible()
  }

  async function openClassOnReview(page: Page): Promise<void> {
    const expand = page.getByRole('button', { name: /Basic 5A/ }).first()
    await expect(expand).toBeVisible()
    if ((await expand.getAttribute('aria-expanded')) !== 'true') {
      await expand.click()
    }
    await expect(
      page.getByRole('row').filter({ hasText: 'Mathematics' }),
    ).toBeVisible()
  }

  test('administrator sees teachers and assignments without a class listing', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')

    // The overview must not repeat the removed standalone class-listing section.
    await expect(
      page.getByRole('heading', { name: 'Classes', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByText('Read-only school class structure.'),
    ).toHaveCount(0)

    // The removed subject catalogue is replaced by an aggregate count per
    // class. No subject names or abbreviations are shown to the administrator.
    await expect(
      page.getByRole('heading', { name: 'Subjects by class', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Subject catalogue', exact: true }),
    ).toHaveCount(0)
    await expect(page.getByText('Read-only list of subjects')).toHaveCount(0)

    const subjectCountTable = page.getByRole('table').filter({
      has: page.getByRole('columnheader', { name: 'Number of subjects' }),
    })
    await expect(subjectCountTable).toBeVisible()
    await expect(
      subjectCountTable.getByRole('row').filter({ hasText: 'Basic 5A' }),
    ).toContainText('3')
    await expect(subjectCountTable.getByText('Mathematics')).toHaveCount(0)
    await expect(subjectCountTable.getByText('MATH')).toHaveCount(0)

    await page.goto('/dashboard/teachers')
    await expect(
      page.getByRole('heading', { name: 'Classes and teachers', exact: true }),
    ).toBeVisible()

    // The removed class table and its explanatory copy are gone.
    await expect(
      page.getByRole('heading', { name: 'Classes', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByText(
        'Classes are created when a class teacher is registered. This view is read-only.',
      ),
    ).toHaveCount(0)

    // Teachers and their assignments remain visible read-only.
    await expect(page.getByText('Kwame Teacher').first()).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Class teachers' }),
    ).toBeVisible()
    await expect(page.getByText('teacher.a@phase6c.test').first()).toBeVisible()
    await expect(page.getByText('Basic 5A').first()).toBeVisible()

    // The administrator can manage the school profile but not academic work.
    await page.goto('/dashboard/school')
    await expect(
      page.getByRole('heading', { name: 'School profile', exact: true }),
    ).toBeVisible()

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('class teacher enters five-component scores and submits every subject', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'teacher')

    // The Class Dashboard resolves the assigned class automatically.
    await expect(
      page.getByRole('heading', { name: 'Class Dashboard', exact: true }),
    ).toBeVisible()
    await expect(page.getByText(/You are responsible for Basic 5A/)).toBeVisible()
    await expect(page.getByText('Pupils on Roll').first()).toBeVisible()

    for (const subject of SUBJECTS) {
      await openPupilSession(page, 'Mensah')
      await enterSubjectScores(page, subject.name, subject.ama)

      await openPupilSession(page, 'Owusu')
      await enterSubjectScores(page, subject.name, subject.kojo)
    }

    await page.goto('/dashboard/assessments/scores')
    await page.getByLabel('Academic year').selectOption({ label: '2026/2027' })
    await page.getByLabel('Academic term').selectOption({ label: 'Term 1' })

    // The register is read-only; entering happened through each Pupil Session.
    await expect(
      page.getByText('Automatically loaded from your active class assignment.'),
    ).toBeVisible()
    await expect(page.getByLabel('Class', { exact: true })).toHaveCount(0)
    for (const component of COMPONENTS) {
      await expect(
        page.getByRole('columnheader', { name: new RegExp(component) }).first(),
      ).toBeVisible()
    }

    for (const subject of SUBJECTS) {
      await submitSubject(page, subject.name)
    }

    await page.screenshot({
      path: '.artifacts/phase6c/screenshots/teacher-score-entry-locked.png',
      fullPage: true,
    })

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('administrator inspects completion, accepts one subject and returns another', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')
    await page.goto('/dashboard/assessments/review')
    await chooseTerm(page)

    await expect(
      page.getByRole('heading', { name: 'Result review' }),
    ).toBeVisible()
    await expect(page.getByText(/Eligible\s*3/).first()).toBeVisible()

    await openClassOnReview(page)

    // The class expansion exposes every subject and its completion counts.
    for (const subject of SUBJECTS) {
      await expect(
        page.getByRole('row').filter({ hasText: subject.name }),
      ).toBeVisible()
    }

    // Inspect the per-pupil component completion behind one subject.
    const mathsRow = page
      .getByRole('row')
      .filter({ hasText: 'Mathematics' })
      .first()
    await mathsRow.getByRole('button', { name: 'Details' }).click()
    const drawer = page.getByRole('dialog', { name: /Mathematics/ })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByText('2 of 2 pupils complete')).toBeVisible()
    await expect(
      drawer.getByText(
        '0 pupils still missing at least one required component.',
      ),
    ).toBeVisible()
    await expect(drawer.getByText('Ama Akua Mensah')).toBeVisible()
    await expect(drawer.getByText('Kojo Owusu')).toBeVisible()
    await drawer.getByRole('button', { name: 'Close panel' }).click()
    await expect(drawer).toBeHidden()

    // Accept Mathematics individually.
    await mathsRow.getByRole('link', { name: 'Review' }).click()
    await expect(
      page.getByRole('heading', { name: 'Basic 5A · Mathematics' }),
    ).toBeVisible()
    await expect(
      page.getByText("Acceptance is the school's academic decision"),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Accept results' }).click()

    const acceptDialog = page.getByRole('dialog', {
      name: 'Accept these results?',
    })
    await expect(acceptDialog).toContainText(
      'Accepted results become eligible for platform report generation.',
    )
    await acceptDialog
      .getByRole('button', { name: 'Accept results' })
      .click()

    await expect(
      page.getByRole('status').filter({ hasText: /^Results accepted/ }),
    ).toBeVisible()
    await expect(
      page.getByText(
        'These results are accepted and immutable. No further review action is available for this assessment cycle.',
      ),
    ).toBeVisible()

    // Return English for correction with a required comment.
    await page.getByRole('link', { name: 'Back to whole-school review' }).click()
    await openClassOnReview(page)
    const englishRow = page
      .getByRole('row')
      .filter({ hasText: 'English Language' })
      .first()
    await englishRow.getByRole('link', { name: 'Review' }).click()
    await expect(
      page.getByRole('heading', { name: 'Basic 5A · English Language' }),
    ).toBeVisible()

    await page
      .getByLabel('Review comment')
      .fill('Please recheck the English script before resubmitting.')
    await page.getByRole('button', { name: 'Return for correction' }).click()

    const returnDialog = page.getByRole('dialog', {
      name: 'Return these results for correction?',
    })
    await expect(returnDialog).toContainText('Returning unlocks the sheet')
    await returnDialog
      .getByRole('button', { name: 'Return for correction' })
      .click()

    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /^Results returned for correction/ }),
    ).toBeVisible()
    await expect(
      page.getByText(
        'Only a submitted sheet can be reviewed. This submission is not currently awaiting a school decision.',
      ),
    ).toBeVisible()

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('class teacher corrects and resubmits the returned sheet', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'teacher')
    await page.goto('/dashboard/assessments/scores')

    await page.getByLabel('Academic year').selectOption({ label: '2026/2027' })
    await page.getByLabel('Academic term').selectOption({ label: 'Term 1' })
    await submitSubject(page, 'English Language')

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('administrator bulk-accepts every remaining complete submission', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')
    await page.goto('/dashboard/assessments/review')
    await chooseTerm(page)

    await expect(page.getByText(/Eligible\s*2/).first()).toBeVisible()
    await expect(page.getByText(/Accepted\s*1/).first()).toBeVisible()

    await page
      .getByRole('button', { name: 'Accept All Complete Submissions' })
      .click()

    const dialog = page.getByRole('dialog', {
      name: 'Accept all complete submissions?',
    })
    await expect(dialog).toContainText('2 complete submissions will be accepted.')
    await expect(dialog).toContainText(
      '1 already accepted and 0 returned or otherwise ineligible submission',
    )
    await dialog
      .getByRole('button', { name: 'Accept complete submissions' })
      .click()

    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /^Bulk acceptance finished: 2 accepted/ }),
    ).toBeVisible()
    await expect(page.getByText(/Eligible\s*0/).first()).toBeVisible()
    await expect(page.getByText(/Accepted\s*3/).first()).toBeVisible()

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('administrator requests term reports for the accepted results', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')
    await page.goto('/dashboard/reports')
    await chooseTerm(page)

    await expect(
      page.getByRole('heading', { name: 'Term reports' }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Request term reports' }).click()
    await expect(
      page.getByRole('status').filter({
        hasText: /^Report request submitted for 1 class/,
      }),
    ).toBeVisible()
    await expect(
      page.getByText(
        'Awaiting platform generation. No report PDFs are available until the platform generates them.',
      ),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'No generated reports yet' }),
    ).toBeVisible()

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('platform generates the reports and releases the successful batch', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'platform')
    await page.goto('/platform/reports')

    const row = page.getByRole('row').filter({ hasText: 'Phase 6C Demo Academy' })
    await expect(row.first()).toBeVisible()
    await row
      .first()
      .getByRole('button', { name: 'Generate reports', exact: true })
      .click()

    await expect(
      page.getByText(
        'Accepted by the school administrator and ready for generation.',
      ),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'Generate Reports', exact: true })
      .click()

    const confirm = page.getByRole('dialog', {
      name: 'Generate reports for this accepted request?',
    })
    await expect(confirm).toContainText(
      'Fully successful reports become available to the school automatically.',
    )
    await confirm.getByRole('button', { name: 'Generate Reports' }).click()

    const reauth = page.getByRole('dialog', {
      name: 'Confirm your identity',
    })
    await expect(reauth).toBeVisible()
    await reauth.getByLabel('Current password').fill('Phase6C!Testing2026')
    await reauth.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(reauth).toBeHidden()

    await expect(
      page.getByRole('status').filter({
        hasText:
          'Generated 2 reports for Phase 6C Demo Academy. The school can view them now.',
      }),
    ).toBeVisible({ timeout: 60_000 })
    await expect(
      page.getByText(
        'Generated. The school can preview, print and download every report.',
      ),
    ).toBeVisible()
    await expect(
      page.getByText('Complete. No further platform action is required.'),
    ).toBeVisible()

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('school previews and downloads released reports and bulk collections', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')
    await page.goto('/dashboard/reports')
    await chooseTerm(page)

    await expect(
      page.getByText(
        'Reports are ready. You can preview, print and download them below.',
      ),
    ).toBeVisible()

    // Single released report preview + download.
    const row = page.getByRole('row').filter({ hasText: 'Mensah' })
    await expect(row).toBeVisible()
    await row.getByRole('link', { name: 'Preview' }).click()

    await expect(
      page.getByText('RELEASED — PRIVATE SCHOOL ACCESS'),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Report card preview' }),
    ).toBeVisible()
    const previewArticle = page
      .getByRole('article', {
        name: 'Phase 6C Demo Academy report card',
      })
      .first()
    await expect(previewArticle).toBeVisible()

    // One continuous academic table with a single header row and all six
    // reference columns. Basic School remarks show the NaCCA CCP level.
    await expect(previewArticle.locator('.rc-academic-head')).toHaveCount(1)
    const academicHead = previewArticle.locator('.rc-academic-head').first()
    for (const heading of [
      'SUBJECT',
      'CLASS SCORE',
      'EXAMS SCORE',
      'TOTAL SCORE',
      'GRADE',
      'REMARK',
    ]) {
      await expect(
        academicHead.getByText(heading, { exact: true }),
      ).toBeVisible()
    }
    const firstAcademicRow = previewArticle.locator('.rc-academic-row').first()
    await expect(firstAcademicRow.locator('.rc-academic-row-cell')).toHaveCount(6)
    await expect(
      firstAcademicRow.locator('.rc-academic-row-cell').last(),
    ).toHaveText(/^(HP|P|AP|D|E)$/)

    // The Christmas frame and figure layers must actually occupy the page.
    // A zero-width absolute layer silently hides garlands/gifts/artwork.
    await expect(previewArticle.locator('.rc-frame-line').first()).toBeVisible()
    const firstFigure = previewArticle.locator('.rc-decor-image').first()
    await expect(firstFigure).toBeVisible()
    const figureBox = await firstFigure.boundingBox()
    expect(figureBox?.width ?? 0).toBeGreaterThan(0)
    expect(figureBox?.height ?? 0).toBeGreaterThan(0)

    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download PDF' }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i)
    await download.saveAs('./.artifacts/phase6c/ama-mensah-report-card.pdf')

    await page.screenshot({
      path: '.artifacts/phase6c/screenshots/report-card-released.png',
      fullPage: true,
    })

    // Whole-school bulk print produces one combined, valid PDF page per pupil.
    await page.goto('/dashboard/reports')
    await chooseTerm(page)
    await expect(page.getByText(/2 ready · 0 excluded/).first()).toBeVisible()

    const printResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/reports/collections/print') &&
        response.request().method() === 'GET',
    )
    await page.getByRole('button', { name: 'Print All Reports' }).click()
    const printed = await printResponse
    expect(printed.status()).toBe(200)
    expect(printed.headers()['content-type']).toContain('application/pdf')
    const printPdf = Buffer.from(await printed.body())
    expect(printPdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    // Each pupil report is exactly one A4 page, so the combined print has one
    // page per pupil with no continuation pages.
    expect(countPdfPages(printPdf)).toBe(2)
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Opened 2 reports in one print view' }),
    ).toBeVisible()

    // Whole-school ZIP archive: one stored PDF per pupil, named for the pupil
    // and admission number.
    await page.getByRole('button', { name: 'Download All Reports' }).click()
    const zipDialog = page.getByRole('dialog', {
      name: 'Download all reports as a ZIP?',
    })
    await expect(zipDialog).toContainText(
      '2 report PDFs for 2026/2027 · Term 1 will be packaged into one ZIP.',
    )
    const zipDownloadPromise = page.waitForEvent('download')
    await zipDialog.getByRole('button', { name: 'Download ZIP' }).click()
    const zipDownload = await zipDownloadPromise
    expect(zipDownload.suggestedFilename()).toMatch(/\.zip$/i)

    const zipPath = await zipDownload.path()
    expect(zipPath).toBeTruthy()
    const { readFile } = await import('node:fs/promises')
    const zipEntries = readStoredZipEntries(await readFile(zipPath!))
    expect(zipEntries).toHaveLength(2)
    const names = zipEntries.map((entry) => entry.name)
    expect(names).toContain('Ama Mensah Akua - ADM-6C-001.pdf')
    expect(names).toContain('Kojo Owusu - ADM-6C-002.pdf')
    for (const entry of zipEntries) {
      expect(entry.data.subarray(0, 5).toString('latin1')).toBe('%PDF-')
      expect(countPdfPages(entry.data)).toBe(1)
    }
    await expect(
      page.getByRole('status').filter({
        hasText:
          '2 reports downloaded as individual PDFs.',
      }),
    ).toBeVisible()

    expect(pageErrors).toEqual([])
    await signOut(page)
  })

  test('administrator registers a pupil into the existing class and school data stays isolated', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await login(page, 'admin')
    await page.goto('/dashboard/pupils')

    await page.getByRole('button', { name: 'Register New Pupil' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Register pupil' })
    await expect(dialog).toBeVisible()

    await dialog.getByLabel('First name').fill('Zara')
    await dialog.getByLabel('Last name').fill('Boateng')
    await dialog.getByLabel('Admission number').fill('ADM-6C-003')
    await dialog.getByLabel('Gender').selectOption({ label: 'Female' })

    // The only available class is shown read-only and auto-selected.
    await expect(dialog.getByText('Basic 5A').first()).toBeVisible()
    await dialog.getByRole('button', { name: 'Register pupil' }).click()

    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Pupil registered and enrolled.' }),
    ).toBeVisible()
    await expect(dialog).toBeHidden()

    // Search proves the new pupil is immediately visible in the roster.
    await page.getByLabel('Search pupils').fill('ADM-6C-003')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    const card = page.getByRole('article').filter({ hasText: 'Zara Boateng' })
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'View', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Zara Boateng' }),
    ).toBeVisible()
    await expect(page.getByText('Basic 5A').first()).toBeVisible()

    expect(pageErrors).toEqual([])
    await signOut(page)

    // The other tenant cannot see the pupil through its own roster.
    await login(page, 'otherAdmin')
    await page.goto('/dashboard/pupils')
    await page.getByLabel('Search pupils').fill('ADM-6C-003')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await expect(
      page.getByRole('article').filter({ hasText: 'Zara Boateng' }),
    ).toHaveCount(0)

    await signOut(page)
  })
})
