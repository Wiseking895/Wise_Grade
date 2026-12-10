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

    expect(result.pageCount).toBeGreaterThanOrEqual(2)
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
    expect(text).toContain(snapshot.academic.subjects[0]!.name)
    expect(text).toContain(
      snapshot.academic.subjects[snapshot.academic.subjects.length - 1]!.name,
    )
  })

  it('paginates a dense 15-subject Christmas report without dropping subjects', { timeout: 60_000 }, async () => {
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

    expect(result.pageCount).toBeGreaterThanOrEqual(2)
    expect(text).toContain('Subject 15')
    expect(text).toContain('Merry Christmas')
  })

  it(
    'paginates long names and long remarks without a photo',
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

      expect(result.pageCount).toBeGreaterThanOrEqual(2)
      expect(text).toContain('Serwaa')
      expect(text).toContain('Amoako')
      expect(text).toContain('steady concentration')
      expect(text).toContain('Merry Christmas')
    },
  )

  it(
    'keeps a very long school name and long subjects readable across pages',
    { timeout: 60_000 },
    async () => {
      const subjects = Array.from({ length: 9 }, (_, index) => ({
        id: `subject-${index}`,
        name: `Subject Number ${index + 1} with a descriptive name`,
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

      // The identity block takes its own page when the long name leaves no room
      // for even one subject row, and the table continues with the complete
      // school name instead of silently truncating it.
      expect(result.pageCount).toBeGreaterThanOrEqual(4)
      expect(normalized).toContain('SAINT AUGUSTINE')
      expect(normalized).toContain('COMMUNITY LEARNING CENTRE')
      expect(normalized).toContain('REGION')
      expect(normalized).toContain('ACADEMIC PERFORMANCE (CONTINUED)')
      expect(normalized).toContain('Subject Number 9 with a descriptive name')
      expect(normalized).toContain(FOOTER_TEXT)
    },
  )
})
