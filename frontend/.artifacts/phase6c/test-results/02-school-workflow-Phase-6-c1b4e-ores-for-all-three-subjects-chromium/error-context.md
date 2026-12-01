# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 02-school-workflow.spec.ts >> Phase 6C · school workflow >> class teacher enters and submits complete scores for all three subjects
- Location: tests\e2e\02-school-workflow.spec.ts:80:3

# Error details

```
Error: expect(locator).toBeEnabled() failed

Locator: locator('#score-0-0')
Expected: enabled
Timeout: 15000ms
Error: element(s) not found

Call log:
  - Expect "toBeEnabled" locator('#score-0-0') with timeout 15000ms
  - waiting for locator('#score-0-0')

```

```yaml
- complementary:
  - paragraph: Phase 6C Demo Academy
  - paragraph: Class teacher
  - navigation "School dashboard":
    - link "Class Dashboard":
      - /url: /dashboard
    - link "Calendar":
      - /url: /dashboard/calendar
    - link "Pupils":
      - /url: /dashboard/pupils
    - link "Attendance":
      - /url: /dashboard/attendance
    - link "Teacher's remarks":
      - /url: /dashboard/teacher-remarks
    - link "Score entry":
      - /url: /dashboard/assessments/scores
    - link "Submissions":
      - /url: /dashboard/assessments/submissions
  - paragraph: Kwame Teacher
  - paragraph: teacher.a@phase6c.test
  - button "Sign out"
- banner:
  - paragraph: Phase 6C Demo Academy
  - paragraph: Class teacher
  - 'button "Location and timezone: Europe/Berlin"': Detect location Europe/Berlin
- main:
  - paragraph: WISE GRADE
  - heading "SCHOOL-BASED ASSESSMENT (SBA)" [level=1]
  - paragraph: Smarter Reports. Better Learning.
  - term: School
  - definition: Phase 6C Demo Academy
  - term: Academic year
  - definition: 2026/2027
  - term: Term
  - definition: Term 1
  - term: Class
  - definition: Basic 5A
  - term: Subject
  - definition: Mathematics
  - term: Teacher / entered by
  - definition: Class teacher
  - term: Pupils on roll
  - definition: "2"
  - button "Reload" [disabled]
  - button "Submit results" [disabled]
  - button "Print register"
  - text: Academic year
  - combobox "Academic year":
    - option "Select a year"
    - option "2026/2027" [selected]
  - text: Academic term
  - combobox "Academic term":
    - option "Select a term"
    - option "Term 1" [selected]
  - paragraph: Class
  - paragraph: Basic 5A
  - paragraph: Automatically loaded from your active class assignment.
  - text: Subject
  - combobox "Subject":
    - option "Select a subject"
    - option "English Language"
    - option "Integrated Science"
    - option "Mathematics" [selected]
  - heading "Score sheet" [level=2]
  - heading "Basic 5A - Mathematics register" [level=2]
  - paragraph: This register is read-only. To enter or update SBA, open a pupil and use Assessment → Select Subject.
  - paragraph: 0/2 complete
  - paragraph: Blank means missing 0 is a real score Invalid input is marked in red Provisional positions update as scores change
  - table "SBA score register for the selected class and subject":
    - caption: SBA score register for the selected class and subject
    - rowgroup:
      - row "No. Admission no. Pupil Continuous assessment (SBA) Class Score /40 SBA Scaled /40 End-of-Term Examination Examination Scaled /60 Final Score /100 Position Grade Remark":
        - columnheader "No."
        - columnheader "Admission no."
        - columnheader "Pupil"
        - columnheader "Continuous assessment (SBA)"
        - columnheader "Class Score /40"
        - columnheader "SBA Scaled /40"
        - columnheader "End-of-Term Examination"
        - columnheader "Examination Scaled /60"
        - columnheader "Final Score /100"
        - columnheader "Position"
        - columnheader "Grade"
        - columnheader "Remark"
      - row "Class Score max 40 (40.00%) End of Term Exam max 60 (60.00%)":
        - columnheader "Class Score max 40 (40.00%)"
        - columnheader "End of Term Exam max 60 (60.00%)"
    - rowgroup:
      - row "01 ADM-6C-001 Ama Akua Mensah 2 missing — --/40 --/40 — --/60 --/100 — -- --":
        - cell "01"
        - cell "ADM-6C-001"
        - rowheader "Ama Akua Mensah 2 missing":
          - paragraph: Ama Akua Mensah
          - text: 2 missing
        - cell "—"
        - cell "--/40"
        - cell "--/40"
        - cell "—"
        - cell "--/60"
        - cell "--/100"
        - cell "—"
        - cell "--"
        - cell "--"
      - row "02 ADM-6C-002 Kojo Owusu 2 missing — --/40 --/40 — --/60 --/100 — -- --":
        - cell "02"
        - cell "ADM-6C-002"
        - rowheader "Kojo Owusu 2 missing":
          - paragraph: Kojo Owusu
          - text: 2 missing
        - cell "—"
        - cell "--/40"
        - cell "--/40"
        - cell "—"
        - cell "--/60"
        - cell "--/100"
        - cell "—"
        - cell "--"
        - cell "--"
  - paragraph: All changes saved
- contentinfo: Wise Grade · Smarter Reports. Better Learning.
```

# Test source

```ts
  24  |       page.getByText('Read-only school class structure.'),
  25  |     ).toHaveCount(0)
  26  | 
  27  |     // The removed subject catalogue is replaced by an aggregate count per
  28  |     // class. No subject names or abbreviations are shown to the administrator.
  29  |     await expect(
  30  |       page.getByRole('heading', { name: 'Subjects by class', exact: true }),
  31  |     ).toBeVisible()
  32  |     await expect(
  33  |       page.getByRole('heading', { name: 'Subject catalogue', exact: true }),
  34  |     ).toHaveCount(0)
  35  |     await expect(page.getByText('Read-only list of subjects')).toHaveCount(0)
  36  | 
  37  |     const subjectCountTable = page.getByRole('table').filter({
  38  |       has: page.getByRole('columnheader', { name: 'Number of subjects' }),
  39  |     })
  40  |     await expect(subjectCountTable).toBeVisible()
  41  |     await expect(
  42  |       subjectCountTable.getByRole('row').filter({ hasText: 'Basic 5A' }),
  43  |     ).toContainText('3')
  44  |     await expect(subjectCountTable.getByText('Mathematics')).toHaveCount(0)
  45  |     await expect(subjectCountTable.getByText('MATH')).toHaveCount(0)
  46  | 
  47  |     await page.goto('/dashboard/teachers')
  48  |     await expect(
  49  |       page.getByRole('heading', { name: 'Classes and teachers', exact: true }),
  50  |     ).toBeVisible()
  51  | 
  52  |     // The removed class table and its explanatory copy are gone.
  53  |     await expect(
  54  |       page.getByRole('heading', { name: 'Classes', exact: true }),
  55  |     ).toHaveCount(0)
  56  |     await expect(
  57  |       page.getByText(
  58  |         'Classes are created when a class teacher is registered. This view is read-only.',
  59  |       ),
  60  |     ).toHaveCount(0)
  61  | 
  62  |     // Teachers and their assignments remain visible read-only.
  63  |     await expect(page.getByText('Kwame Teacher').first()).toBeVisible()
  64  |     await expect(
  65  |       page.getByRole('heading', { name: 'Class teachers' }),
  66  |     ).toBeVisible()
  67  |     await expect(page.getByText('teacher.a@phase6c.test').first()).toBeVisible()
  68  |     await expect(page.getByText('Basic 5A').first()).toBeVisible()
  69  | 
  70  |     // The administrator can manage the school profile but not academic work.
  71  |     await page.goto('/dashboard/school')
  72  |     await expect(
  73  |       page.getByRole('heading', { name: 'School profile', exact: true }),
  74  |     ).toBeVisible()
  75  | 
  76  |     expect(pageErrors).toEqual([])
  77  |     await signOut(page)
  78  |   })
  79  | 
  80  |   test('class teacher enters and submits complete scores for all three subjects', async ({
  81  |     page,
  82  |   }) => {
  83  |     const pageErrors = trackPageErrors(page)
  84  |     await login(page, 'teacher')
  85  | 
  86  |     // The Class Dashboard resolves the assigned class automatically and the
  87  |     // standalone class listing is no longer part of class-teacher navigation.
  88  |     await expect(
  89  |       page.getByRole('heading', { name: 'Class Dashboard', exact: true }),
  90  |     ).toBeVisible()
  91  |     await expect(page.getByText(/You are responsible for Basic 5A/)).toBeVisible()
  92  |     await expect(page.getByText('Pupils on Roll').first()).toBeVisible()
  93  |     await expect(
  94  |       page.getByRole('link', { name: 'Classes', exact: true }),
  95  |     ).toHaveCount(0)
  96  |     await expect(page.getByLabel('Class', { exact: true })).toHaveCount(0)
  97  | 
  98  |     await page.goto('/dashboard/assessments/scores')
  99  | 
  100 |     await page.getByLabel('Academic year').selectOption({ label: '2026/2027' })
  101 |     await page.getByLabel('Academic term').selectOption({ label: 'Term 1' })
  102 | 
  103 |     // The assigned class is displayed read-only; there is no class selector.
  104 |     await expect(
  105 |       page.getByText('Automatically loaded from your active class assignment.'),
  106 |     ).toBeVisible()
  107 |     await expect(page.getByLabel('Class', { exact: true })).toHaveCount(0)
  108 | 
  109 |     const subjects: Array<{
  110 |       name: string
  111 |       scores: [string, string, string, string]
  112 |     }> = [
  113 |       { name: 'Mathematics', scores: ['36', '54', '32', '48'] },
  114 |       { name: 'English Language', scores: ['34', '50', '30', '46'] },
  115 |       { name: 'Integrated Science', scores: ['30', '44', '28', '42'] },
  116 |     ]
  117 | 
  118 |     for (const subject of subjects) {
  119 |       await page.getByLabel('Subject').selectOption({ label: subject.name })
  120 |       // Wait for the newly selected sheet to replace the previous register
  121 |       // before typing; otherwise fills can land on the outgoing view.
  122 |       await expect(page.getByText('0/2 complete').first()).toBeVisible()
  123 |       const firstCell = page.locator('#score-0-0')
> 124 |       await expect(firstCell).toBeEnabled()
      |                               ^ Error: expect(locator).toBeEnabled() failed
  125 |       await expect(firstCell).toHaveValue('')
  126 |       await expect(
  127 |         page.getByRole('columnheader', { name: 'Position' }),
  128 |       ).toBeVisible()
  129 |       await expect(page.getByText('Not saved yet')).toHaveCount(0)
  130 |       await expect(page.getByText(/Grading scheme:/)).toHaveCount(0)
  131 | 
  132 |       const cells = [
  133 |         '#score-0-0',
  134 |         '#score-0-1',
  135 |         '#score-1-0',
  136 |         '#score-1-1',
  137 |       ]
  138 | 
  139 |       for (let index = 0; index < cells.length; index += 1) {
  140 |         const cell = page.locator(cells[index])
  141 |         await cell.fill(subject.scores[index])
  142 |       }
  143 | 
  144 |       await expect(page.getByText('2/2 complete').first()).toBeVisible()
  145 | 
  146 |       // Provisional positions are available immediately, before submission.
  147 |       const registerTable = page
  148 |         .getByRole('table')
  149 |         .filter({
  150 |           has: page.getByRole('columnheader', { name: 'Position' }),
  151 |         })
  152 |         .first()
  153 |       await expect(
  154 |         page.getByText('Provisional positions update as scores change'),
  155 |       ).toBeVisible()
  156 |       await expect(registerTable.getByText('1st', { exact: true })).toBeVisible()
  157 |       await expect(registerTable.getByText('2nd', { exact: true })).toBeVisible()
  158 |       await expect(registerTable.getByText('—', { exact: true })).toHaveCount(0)
  159 | 
  160 |       const submit = page.getByRole('button', { name: 'Submit results' })
  161 |       await expect(submit).toBeEnabled()
  162 |       await submit.click()
  163 | 
  164 |       const dialog = page.getByRole('dialog')
  165 |       await expect(dialog).toContainText('Submit results for review?')
  166 |       await dialog.getByRole('button', { name: 'Submit and lock' }).click()
  167 | 
  168 |       await expect(
  169 |         page
  170 |           .getByRole('status')
  171 |           .filter({ hasText: `Results submitted for Basic 5A ${subject.name}.` }),
  172 |       ).toBeVisible()
  173 |       await expect(page.getByText('Locked').first()).toBeVisible()
  174 |       await expect(page.getByText('All changes saved').first()).toBeVisible()
  175 | 
  176 |       // Provisional positions remain visible after submission, and workflow
  177 |       // wording never appears in the Position column.
  178 |       await expect(registerTable.getByText('1st', { exact: true })).toBeVisible()
  179 |       await expect(registerTable.getByText('2nd', { exact: true })).toBeVisible()
  180 |       await expect(registerTable.getByText('Pending review')).toHaveCount(0)
  181 |       await expect(
  182 |         registerTable.getByText('Pending submission'),
  183 |       ).toHaveCount(0)
  184 |     }
  185 | 
  186 |     await page.screenshot({
  187 |       path: '.artifacts/phase6c/screenshots/teacher-score-entry-locked.png',
  188 |       fullPage: true,
  189 |     })
  190 | 
  191 |     expect(pageErrors).toEqual([])
  192 |     await signOut(page)
  193 |   })
  194 | 
  195 |   test('platform accepts every submitted subject sheet', async ({ page }) => {
  196 |     const pageErrors = trackPageErrors(page)
  197 |     await login(page, 'platform')
  198 |     await page.goto('/platform/assessments')
  199 | 
  200 |     await page
  201 |       .getByLabel('School')
  202 |       .selectOption({ label: 'Phase 6C Demo Academy' })
  203 |     await page
  204 |       .getByLabel('Academic term')
  205 |       .selectOption({ label: '2026/2027 · Term 1' })
  206 | 
  207 |     for (const subject of [
  208 |       'Mathematics',
  209 |       'English Language',
  210 |       'Integrated Science',
  211 |     ]) {
  212 |       const row = page.getByRole('row').filter({ hasText: subject })
  213 |       await expect(row).toBeVisible()
  214 |       await row.getByRole('button', { name: 'Review' }).click()
  215 | 
  216 |       await expect(
  217 |         page.getByRole('heading', { name: 'Result submission review' }),
  218 |       ).toBeVisible()
  219 |       await page.getByRole('button', { name: 'Accept results' }).click()
  220 | 
  221 |       const dialog = page.getByRole('dialog', {
  222 |         name: 'Accept these results?',
  223 |       })
  224 |       await expect(dialog).toContainText('Accept these results?')
```