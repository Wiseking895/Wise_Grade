import { describe, expect, it } from 'vitest'
import { renderReportPdf } from '../src/reports/pdf.js'
import { buildReportSet } from '../src/reports/snapshot.js'
import { FOOTER_TEXT } from '../src/reports/display.js'
import { extractPdfText } from './helpers/pdf-text.js'
import { tinyPng } from './helpers/png.js'
import {
  DEFAULT_PUPILS,
  makeReportData,
} from './helpers/report-fixtures.js'

function snapshotFor(data = makeReportData()) {
  const built = buildReportSet(data)
  const snapshot = built.builds[0]!.snapshot

  if (!snapshot) {
    throw new Error('Fixture did not produce a report snapshot')
  }

  return snapshot
}

describe('report PDF template selection', () => {
  it('defaults to the ordinary report and never adds Christmas decoration', async () => {
    const snapshot = snapshotFor()
    const result = await renderReportPdf(snapshot, {
      schoolLogo: tinyPng(6),
      pupilPhoto: tinyPng(6),
    })
    const text = await extractPdfText(result.data)

    expect(result.pageCount).toBe(1)
    expect(text).toContain(
      `${snapshot.academicTerm.name.toUpperCase()} REPORT CARD`,
    )
    expect(text).not.toContain('Merry Christmas')
    expect(text).not.toContain("HEADMASTER'S SIGNATURE")
  })

  it('keeps the ordinary renderer when standard is requested explicitly', async () => {
    const snapshot = snapshotFor()
    const result = await renderReportPdf(
      snapshot,
      { schoolLogo: tinyPng(6) },
      { template: 'standard' },
    )
    const text = await extractPdfText(result.data)

    expect(text).not.toContain('Merry Christmas')
    expect(text).toContain(
      `${snapshot.academicTerm.name.toUpperCase()} REPORT CARD`,
    )
  })

  it('renders the Christmas template only when requested', { timeout: 60_000 }, async () => {
    const snapshot = snapshotFor()
    const result = await renderReportPdf(
      snapshot,
      {
        schoolLogo: tinyPng(6),
        pupilPhoto: tinyPng(6),
        signature: tinyPng(8),
      },
      { released: true, template: 'christmas' },
    )
    const text = await extractPdfText(result.data)

    expect(result.pageCount).toBe(1)
    expect(text).toContain('Merry Christmas')
    expect(text).toContain('REPORT CARD')
    expect(text).toContain('ACADEMIC PERFORMANCE')
    expect(text).toContain('SCHOOL ADMIN SIGNATURE')
    expect(text).toContain('GRADING SCALE:')
    expect(text).toContain('AGGREGATE')
    expect(text).toContain('ATTENDANCE')
    expect(text).toContain(FOOTER_TEXT)
    expect(text).not.toContain('Page 1 of 1')
    expect(text).not.toMatch(/Generated on/i)
    // The old school motto is gone completely; no replacement line or reserved
    // space remains between the title plaque and the academic table.
    expect(text).not.toMatch(/Academic Excellence/i)
    expect(text).not.toMatch(/Our Priority/i)
    // Six academic columns only. POSITION survives solely inside the pupil
    // panel as CLASS POSITION.
    for (const heading of [
      'SUBJECT',
      'CLASS SCORE',
      'EXAMS SCORE',
      'TOTAL SCORE',
      'GRADE',
      'REMARK',
    ]) {
      expect(text).toContain(heading)
    }
    expect((text.match(/POSITION/g) ?? []).length).toBe(1)
    expect(text).toContain('CLASS POSITION')
    // Every Basic School subject with a final score carries a configured grade.
    for (const row of snapshot.academic.subjects) {
      expect(row.grade).toBeTruthy()
      expect(text).toContain(row.grade!)
    }
    expect(text).toContain(snapshot.academic.subjects[0]!.name)
    expect(text).toContain(
      snapshot.academic.subjects[snapshot.academic.subjects.length - 1]!.name,
    )
  })

  it('prints the preschool G/S/B grade for every subject', { timeout: 60_000 }, async () => {
    const snapshot = snapshotFor(
      makeReportData({
        className: 'Creche',
        pupils: [DEFAULT_PUPILS[2]!],
      }),
    )
    const result = await renderReportPdf(
      snapshot,
      { schoolLogo: tinyPng(6), pupilPhoto: tinyPng(6) },
      { released: true, template: 'christmas' },
    )
    const text = await extractPdfText(result.data)

    expect(result.pageCount).toBe(1)
    expect(snapshot.academic.earlyYears).toBe(true)
    expect(
      snapshot.academic.subjects.every((row) => /^[GSB]$/.test(row.grade ?? '')),
    ).toBe(true)
    for (const row of snapshot.academic.subjects) {
      expect(text).toContain(row.grade!)
    }
    expect(text).toContain('Silver (S)')
    expect(text).toContain('Bronze (B)')
    expect(text).not.toMatch(/Academic Excellence/i)
  })

  it('prints NaCCA CCP levels in the subject REMARK column for Basic School', { timeout: 60_000 }, async () => {
    const snapshot = snapshotFor()
    const result = await renderReportPdf(
      snapshot,
      { schoolLogo: tinyPng(6), pupilPhoto: tinyPng(6) },
      { released: true, template: 'christmas' },
    )
    const text = await extractPdfText(result.data)
    const matches = text.match(/\bHP\b/g) ?? []

    expect(result.pageCount).toBe(1)
    // Three subjects at 92/88/84 all reach Highly Proficient.
    expect(matches.length).toBeGreaterThanOrEqual(3)
    // The school grading scale is still printed.
    expect(text).toContain('GRADING SCALE:')
  })

  it('keeps a dense 15-subject Christmas report on a single page without dropping subjects', { timeout: 60_000 }, async () => {
    const subjects = Array.from({ length: 15 }, (_, index) => ({
      id: `subject-${index}`,
      name: `Subject ${index + 1}`,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [
        subject.id,
        `${55 + ((index * 7) % 40)}.00`,
      ]),
    )
    const snapshot = snapshotFor(
      makeReportData({
        subjects,
        pupils: [{ ...DEFAULT_PUPILS[0]!, scores }],
      }),
    )
    const result = await renderReportPdf(snapshot, {}, { template: 'christmas' })
    const text = await extractPdfText(result.data)

    expect(result.pageCount).toBe(1)
    expect(text).toContain('Subject 15')
    expect(text).toContain('Merry Christmas')
  })

  it(
    'keeps long names and long remarks readable on one page without a photo',
    { timeout: 60_000 },
    async () => {
      const longRemarks =
        'This pupil has worked with steady concentration throughout the term. Reading fluency and number confidence have both improved noticeably, and written work is now presented with care and pride. Continued practice at home will keep this progress moving forward.'
      const snapshot = snapshotFor(
        makeReportData({
          pupils: [
            {
              ...DEFAULT_PUPILS[0]!,
              firstName: 'Nana Yaa Serwaa',
              lastName: 'Amoako-Agyemang Boateng',
              otherNames: 'Akosua Adwoa',
              teacherRemarks: longRemarks,
            },
          ],
        }),
      )
      const result = await renderReportPdf(
        snapshot,
        { schoolLogo: tinyPng(6), pupilPhoto: null },
        { released: true, template: 'christmas' },
      )
      const text = await extractPdfText(result.data)

      expect(result.pageCount).toBe(1)
      expect(text).toContain('Serwaa')
      expect(text).toContain('Amoako')
      expect(text).toContain('steady concentration')
      expect(text).toContain('Merry Christmas')
    },
  )

  it(
    'keeps a very long school name and long subjects readable on one page',
    { timeout: 60_000 },
    async () => {
      const subjects = [
        'Religious and Moral Education',
        'Information Communication Technology',
        'Social Studies and Civic Education',
        'English Language and Comprehension',
        'Mathematics and Numeracy Skills',
        'Integrated Science and Technology',
        'Ghanaian Language and Culture',
        'Creative Arts and Design Studies',
        'Physical and Health Education',
      ].map((name, index) => ({
        id: `subject-${index}`,
        name,
        sortOrder: index,
      }))
      const scores = Object.fromEntries(
        subjects.map((subject, index) => [
          subject.id,
          `${58 + ((index * 7) % 40)}.00`,
        ]),
      )
      const snapshot = snapshotFor(
        makeReportData({
          subjects,
          schoolName:
            'Saint Augustine Roman Catholic Basic School Complex and Community Learning Centre, Ashanti Region',
          pupils: [{ ...DEFAULT_PUPILS[0]!, scores }],
        }),
      )
      const result = await renderReportPdf(
        snapshot,
        {},
        { released: true, template: 'christmas' },
      )
      const text = await extractPdfText(result.data)
      const normalized = text.replace(/\s+/g, ' ')

      // The complete school name wraps instead of being truncated, and the whole
      // 9-subject table plus its bottom block still fits on the single page.
      expect(result.pageCount).toBe(1)
      expect(normalized).toContain('SAINT AUGUSTINE')
      expect(normalized).toContain('COMMUNITY LEARNING CENTRE')
      expect(normalized).toContain('REGION')
      expect(normalized).not.toContain('ACADEMIC PERFORMANCE (CONTINUED)')
      expect(normalized).toContain('Physical and Health Education')
      expect(normalized).toContain(FOOTER_TEXT)
    },
  )
})
