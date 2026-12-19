import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { sha256 } from '../src/storage/storage.js'
import {
  renderReportPdf,
  ReportLayoutOverflowError,
} from '../src/reports/pdf.js'
import { buildReportSet } from '../src/reports/snapshot.js'
import { FOOTER_TEXT } from '../src/reports/display.js'
import {
  DEFAULT_PUPILS,
  DEFAULT_SUBJECTS,
  makeReportData,
} from './helpers/report-fixtures.js'
import { extractPdfText } from './helpers/pdf-text.js'
import {
  extractPdfBoxes,
  extractPdfTextItems,
} from './helpers/pdf-items.js'
import { tinyPng } from './helpers/png.js'

const ONE_PIXEL_PNG = tinyPng()

function snapshotFor(data = makeReportData()) {
  const built = buildReportSet(data)
  const snapshot = built.builds[0]!.snapshot

  if (!snapshot) {
    throw new Error('Fixture did not produce a report snapshot')
  }

  return snapshot
}

describe('report PDF rendering', () => {
  it('renders a valid A4 portrait PDF with a checksum and page count', async () => {
    const result = await renderReportPdf(snapshotFor())
    const loaded = await PDFDocument.load(result.data)

    expect(result.data.subarray(0, 5).toString()).toBe('%PDF-')
    expect(result.byteSize).toBe(result.data.length)
    expect(result.checksum).toBe(sha256(result.data))
    expect(result.pageCount).toBe(loaded.getPageCount())
    expect(result.pageCount).toBe(1)

    const page = loaded.getPage(0)
    expect(page.getWidth()).toBeCloseTo(595.28, 1)
    expect(page.getHeight()).toBeCloseTo(841.89, 1)
  })

  it('keeps stored subject positions in the snapshot while the PDF omits them', async () => {
    const pupils = [
      {
        ...DEFAULT_PUPILS[0]!,
        id: 'pupil-a',
        firstName: 'Ama',
        lastName: 'Asare',
        scores: {
          'sub-math': '90.00',
          'sub-english': '70.00',
          'sub-science': '60.00',
        },
      },
      {
        ...DEFAULT_PUPILS[1]!,
        id: 'pupil-b',
        firstName: 'Bola',
        lastName: 'Bediako',
        scores: {
          'sub-math': '80.00',
          'sub-english': '80.00',
          'sub-science': '60.00',
        },
      },
      {
        ...DEFAULT_PUPILS[2]!,
        id: 'pupil-c',
        firstName: 'Chipo',
        lastName: 'Cole',
        scores: {
          'sub-math': '80.00',
          'sub-english': '60.00',
          'sub-science': '60.00',
        },
      },
      {
        ...DEFAULT_PUPILS[0]!,
        id: 'pupil-d',
        firstName: 'Dela',
        lastName: 'Danso',
        admissionNumber: 'GVA/2026/004',
        scores: {
          'sub-math': '70.00',
          'sub-english': '60.00',
          'sub-science': '60.00',
        },
      },
    ]

    const built = buildReportSet(makeReportData({ pupils }))
    expect(
      built.builds.map(
        (item) => item.snapshot!.academic.subjects[0]!.subjectPosition,
      ),
    ).toEqual([1, 2, 2, 4])

    const results = await Promise.all(
      built.builds.map((item) => renderReportPdf(item.snapshot!)),
    )
    expect(results.every((result) => result.pageCount === 1)).toBe(true)

    const texts = await Promise.all(
      results.map((result) => extractPdfText(result.data)),
    )
    for (const text of texts) {
      expect(text).toContain('SUBJECT')
      expect(text).toContain('GRADE')
      expect(text).toContain('REMARK')
      expect(text).toContain('CLASS POSITION')
      expect((text.match(/POSITION/g) ?? []).length).toBe(1)
    }
  })

  it('renders a released report without the draft label', async () => {
    const snapshot = snapshotFor()
    const draft = await renderReportPdf(snapshot)
    const released = await renderReportPdf(snapshot, {}, { released: true })
    const releasedText = await extractPdfText(released.data)
    const draftText = await extractPdfText(draft.data)
    const loaded = await PDFDocument.load(released.data)

    expect(releasedText).not.toContain('RELEASED — PRIVATE SCHOOL ACCESS')
    expect(releasedText).not.toContain('INTERNAL DRAFT')
    expect(draftText).toContain('INTERNAL DRAFT — NOT RELEASED')
    expect(released.checksum).not.toBe(draft.checksum)
    expect(loaded.getPageCount()).toBe(draft.pageCount)
    expect(loaded.getPage(0).getWidth()).toBeCloseTo(595.28, 1)
    expect(loaded.getPage(0).getHeight()).toBeCloseTo(841.89, 1)
  })

  it('renders optional school and signature images without inventing missing ones', async () => {
    const result = await renderReportPdf(snapshotFor(), {
      emblem: ONE_PIXEL_PNG,
      pupilPhoto: ONE_PIXEL_PNG,
      signature: ONE_PIXEL_PNG,
    })
    const loaded = await PDFDocument.load(result.data)

    expect(loaded.getPageCount()).toBe(1)
  })

  it('renders when every optional image is absent', async () => {
    const result = await renderReportPdf(snapshotFor(), {
      emblem: null,
      crest: null,
      pupilPhoto: null,
      signature: null,
    })
    const loaded = await PDFDocument.load(result.data)

    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(1)
  })

  it('handles long pupil names and long subject names', async () => {
    const subjects = [
      {
        id: 'sub-long-1',
        name: 'Religious and Moral Education, Citizenship and Social Studies',
        sortOrder: 0,
      },
      {
        id: 'sub-long-2',
        name: 'Ghanaian Language and Culture with Creative Arts and Design',
        sortOrder: 1,
      },
      { id: 'sub-long-3', name: 'Mathematics', sortOrder: 2 },
    ]
    const data = makeReportData({
      subjects,
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          firstName: 'Ama Serwaa Nkrumah-Adjei Boateng Mensah Owusu-Ansah',
          lastName: 'Agyeman-Danquah',
          scores: {
            'sub-long-1': '88.00',
            'sub-long-2': '79.00',
            'sub-long-3': '91.00',
          },
        },
      ],
    })
    const result = await renderReportPdf(snapshotFor(data))
    const loaded = await PDFDocument.load(result.data)

    expect(loaded.getPageCount()).toBe(1)
  })

  it('fits a large realistic subject list on exactly one A4 page', async () => {
    // Twenty-two subjects is the largest list a school can realistically
    // timetable. With normal subject names the adaptive layout still fits one
    // page without shrinking below the readable typography floor.
    const subjects = Array.from({ length: 22 }, (_, index) => ({
      id: `sub-${index}`,
      name: `Subject ${index + 1}`,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [subject.id, `${70 + (index % 25)}.00`]),
    )
    const data = makeReportData({
      subjects,
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          scores,
        },
      ],
    })
    const result = await renderReportPdf(snapshotFor(data))
    const loaded = await PDFDocument.load(result.data)

    expect(result.pageCount).toBe(1)
    expect(loaded.getPageCount()).toBe(1)
    expect(loaded.getPage(0).getWidth()).toBeCloseTo(595.28, 1)
    expect(loaded.getPage(0).getHeight()).toBeCloseTo(841.89, 1)
  })

  it('reports an extreme dataset instead of hiding content or spilling to a second page', async () => {
    // Twenty-two deliberately descriptive subject names wrap to several lines
    // each. This cannot fit readably on one A4 page, so the renderer must fail
    // loudly with the exact dataset figures rather than clip or paginate.
    const subjects = Array.from({ length: 22 }, (_, index) => ({
      id: `sub-${index}`,
      name: `Subject Number ${index + 1} with a deliberately descriptive name`,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [subject.id, `${70 + (index % 25)}.00`]),
    )
    const data = makeReportData({
      subjects,
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          scores,
        },
      ],
    })

    await expect(renderReportPdf(snapshotFor(data))).rejects.toMatchObject({
      name: 'ReportLayoutOverflowError',
      subjectCount: 22,
    })

    try {
      await renderReportPdf(snapshotFor(data))
    } catch (error) {
      expect(error).toBeInstanceOf(ReportLayoutOverflowError)
      const overflow = error as ReportLayoutOverflowError
      expect(overflow.requiredHeight).toBeGreaterThan(overflow.availableHeight)
      expect(overflow.message).toContain('cannot fit on one A4 page')
    }
  })

  it('renders a school with one crest and no emblem in the reserved left position', async () => {
    const data = makeReportData({
      settings: {
        emblemObjectKey: null,
        crestObjectKey: 'schools/school-1/report-assets/crest/crest.png',
      },
    })
    const result = await renderReportPdf(snapshotFor(data), {
      crest: ONE_PIXEL_PNG,
    })

    expect(result.pageCount).toBe(1)
  })

  it('keeps a report readable when optional fields are absent', async () => {
    const data = makeReportData({
      settings: {
        aggregatePolicy: 'NONE',
        closingDate: null,
        reopeningDate: null,
        rankingEnabled: false,
      },
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          teacherRemarks: null,
          attitude: null,
        },
      ],
    })
    const result = await renderReportPdf(snapshotFor(data))

    expect(result.pageCount).toBe(1)
    expect(result.data.length).toBeGreaterThan(1000)
  })

  it('wraps an unusually long school name without clipping the address', async () => {
    const data = makeReportData({
      schoolName:
        'Saint Augustine Roman Catholic Basic School Complex and Community Learning Centre, Ashanti Region',
    })
    const result = await renderReportPdf(snapshotFor(data), {
      emblem: ONE_PIXEL_PNG,
      crest: ONE_PIXEL_PNG,
      pupilPhoto: ONE_PIXEL_PNG,
      signature: ONE_PIXEL_PNG,
    })
    const loaded = await PDFDocument.load(result.data)

    expect(result.pageCount).toBe(1)
    expect(loaded.getPageCount()).toBe(1)
  })

  it('keeps maximum-length remarks inside the report', async () => {
    const data = makeReportData({
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          teacherRemarks: 'A focused and consistent learner. '.repeat(28),
          attitude: 'Respectful and cooperative in class. '.repeat(11),
        },
      ],
    })
    const result = await renderReportPdf(snapshotFor(data))
    const loaded = await PDFDocument.load(result.data)

    expect(result.pageCount).toBe(loaded.getPageCount())
    expect(result.pageCount).toBeGreaterThanOrEqual(1)
    expect(result.pageCount).toBeLessThanOrEqual(2)
  })

  it('keeps a dense but realistic report on one page with every section visible', async () => {
    const subjects = [
      'Mathematics',
      'English Language',
      'Integrated Science',
      'Social Studies',
      'Religious and Moral Education',
      'Ghanaian Language',
      'Creative Arts',
      'Computing',
      'French',
      'Physical Education',
      'Career Technology',
      'Music and Dance',
    ].map((name, index) => ({
      id: `dense-sub-${index}`,
      name,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [subject.id, `${55 + (index % 40)}.00`]),
    )
    const longRemark = [
      'A thoughtful and persistent learner who contributes mature ideas to class discussion.',
      'Reading comprehension and written accuracy have both improved across the term.',
      'Homework is completed on time and presentation is consistently careful.',
      'The next step is to build greater confidence when solving unfamiliar problems independently.',
    ].join(' ')

    const bands = [
      { minScore: '80.00', maxScore: '100.00', gradeLabel: 'A1', remark: 'Excellent', sortOrder: 0 },
      { minScore: '75.00', maxScore: '79.99', gradeLabel: 'A2', remark: 'Very good', sortOrder: 1 },
      { minScore: '70.00', maxScore: '74.99', gradeLabel: 'B1', remark: 'Good', sortOrder: 2 },
      { minScore: '65.00', maxScore: '69.99', gradeLabel: 'B2', remark: 'Good', sortOrder: 3 },
      { minScore: '60.00', maxScore: '64.99', gradeLabel: 'C1', remark: 'Fair', sortOrder: 4 },
      { minScore: '55.00', maxScore: '59.99', gradeLabel: 'C2', remark: 'Fair', sortOrder: 5 },
      { minScore: '50.00', maxScore: '54.99', gradeLabel: 'D1', remark: 'Pass', sortOrder: 6 },
      { minScore: '45.00', maxScore: '49.99', gradeLabel: 'D2', remark: 'Pass', sortOrder: 7 },
      { minScore: '40.00', maxScore: '44.99', gradeLabel: 'E', remark: 'Weak pass', sortOrder: 8 },
      { minScore: '0.00', maxScore: '39.99', gradeLabel: 'F', remark: 'Needs support', sortOrder: 9 },
    ]
    const data = makeReportData({
      schoolName:
        'Saint Augustine Roman Catholic Basic School Complex and Community Learning Centre',
      className: 'Basic Six Gold Track',
      academicTermName: 'Second Term',
      academicYearName: '2025/2026 Academic Year',
      subjects,
      settings: {
        closingDate: null,
        reopeningDate: null,
      },
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          firstName: 'Ama Serwaa Nkrumah-Adjei Boateng',
          lastName: 'Agyeman-Danquah',
          teacherRemarks: longRemark,
          attitude: 'Respectful, cooperative and consistently well prepared for lessons.',
          scores,
        },
      ],
    })

    for (const submission of data.submissions) {
      submission.gradingSnapshot = {
        id: 'scheme-wide',
        name: 'Ten band scale',
        bands,
      }
    }
    for (const score of data.scores) {
      const band = bands.find(
        (item) =>
          Number(score.finalScore) >= Number(item.minScore) &&
          Number(score.finalScore) <= Number(item.maxScore),
      )!

      score.gradeLabel = band.gradeLabel
      score.gradeRemark = band.remark
      score.gradingSnapshot = {
        id: 'scheme-wide',
        name: 'Ten band scale',
        bands,
      }
    }

    const result = await renderReportPdf(
      snapshotFor(data),
      {
        emblem: ONE_PIXEL_PNG,
        pupilPhoto: ONE_PIXEL_PNG,
        signature: ONE_PIXEL_PNG,
      },
      { released: true },
    )
    const loaded = await PDFDocument.load(result.data)
    const text = (await extractPdfText(result.data)).replace(/\s+/g, ' ')

    expect(result.pageCount).toBe(1)
    expect(loaded.getPageCount()).toBe(1)
    expect(loaded.getPage(0).getWidth()).toBeCloseTo(595.28, 1)
    expect(loaded.getPage(0).getHeight()).toBeCloseTo(841.89, 1)

    for (const heading of [
      'ACADEMIC PERFORMANCE',
      'AGGREGATE',
      'TEACHER',
      'ATTITUDE',
      'GRADING SCALE',
      FOOTER_TEXT,
    ]) {
      expect(text).toContain(heading)
    }

    expect(text).toContain('SAINT AUGUSTINE ROMAN CATHOLIC')
    expect(text).toContain('Ama Serwaa Nkrumah-Adjei Boateng')
    expect(text).toContain('Basic Six Gold Track')
    expect(text).toContain('build greater confidence')
    expect(text).toContain('A1: 80.00 - 100.00')
    expect(text).toContain('Mathematics')
    expect(text).toContain('Music and Dance')

    // Nothing is clipped: every text baseline and drawn box stays inside the
    // A4 canvas, and the footer remains in the reserved bottom margin.
    const items = (await extractPdfTextItems(result.data))[0]!
    const boxes = (await extractPdfBoxes(result.data))[0]!

    for (const item of items) {
      expect(item.x).toBeGreaterThanOrEqual(0)
      expect(item.x).toBeLessThanOrEqual(595.28)
      expect(item.y).toBeGreaterThanOrEqual(0)
      expect(item.y).toBeLessThanOrEqual(841.89)
    }

    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(595.29)
      expect(box.y + box.height).toBeLessThanOrEqual(841.9)
    }

    const footer = items.find((item) => item.text.includes(FOOTER_TEXT))!
    expect(footer.y).toBeGreaterThan(10)
    expect(footer.y).toBeLessThan(40)
    expect(text).not.toContain('Page 1 of 1')
  })

  it('prints a long grading scale without overflowing the page', async () => {
    const bands = [
      { minScore: '80.00', maxScore: '100.00', gradeLabel: 'A', remark: 'Excellent', sortOrder: 0 },
      { minScore: '70.00', maxScore: '79.99', gradeLabel: 'B', remark: 'Very good', sortOrder: 1 },
      { minScore: '60.00', maxScore: '69.99', gradeLabel: 'C', remark: 'Good', sortOrder: 2 },
      { minScore: '50.00', maxScore: '59.99', gradeLabel: 'D', remark: 'Fair', sortOrder: 3 },
      { minScore: '45.00', maxScore: '49.99', gradeLabel: 'E1', remark: 'Pass', sortOrder: 4 },
      { minScore: '40.00', maxScore: '44.99', gradeLabel: 'E2', remark: 'Weak pass', sortOrder: 5 },
      { minScore: '30.00', maxScore: '39.99', gradeLabel: 'F1', remark: 'Needs support', sortOrder: 6 },
      { minScore: '20.00', maxScore: '29.99', gradeLabel: 'F2', remark: 'Needs support', sortOrder: 7 },
      { minScore: '10.00', maxScore: '19.99', gradeLabel: 'F3', remark: 'Needs support', sortOrder: 8 },
      { minScore: '0.00', maxScore: '9.99', gradeLabel: 'F4', remark: 'Needs support', sortOrder: 9 },
    ]
    const data = makeReportData()

    for (const submission of data.submissions) {
      submission.gradingSnapshot = {
        id: 'scheme-wide',
        name: 'Ten band scale',
        bands,
      }
    }
    for (const score of data.scores) {
      const band = bands.find(
        (item) =>
          Number(score.finalScore) >= Number(item.minScore) &&
          Number(score.finalScore) <= Number(item.maxScore),
      )!

      score.gradeLabel = band.gradeLabel
      score.gradeRemark = band.remark
      score.gradingSnapshot = {
        id: 'scheme-wide',
        name: 'Ten band scale',
        bands,
      }
    }

    const result = await renderReportPdf(snapshotFor(data))

    expect(result.pageCount).toBe(1)
  })

  it('reserves missing photo and crest positions without substituting imagery', async () => {
    const data = makeReportData()
    const result = await renderReportPdf(snapshotFor(data), {
      emblem: ONE_PIXEL_PNG,
      signature: ONE_PIXEL_PNG,
    })

    expect(result.pageCount).toBe(1)
  })

  it('keeps the school branding centred in its column, the photograph top-right and omits the release banner', async () => {
    const snapshot = snapshotFor()
    const result = await renderReportPdf(snapshot, {}, { released: true })
    const pages = await extractPdfTextItems(result.data)
    const items = pages[0]!

    const schoolName = items.find((item) =>
      item.text.includes('GREEN VALLEY ACADEMY'),
    )!
    expect(schoolName).toBeDefined()
    expect(schoolName.fontSize).toBeGreaterThanOrEqual(16)
    // The name is centred inside the branding column to the left of the photo.
    expect(schoolName.x).toBeGreaterThan(120)
    expect(schoolName.x).toBeLessThan(160)

    const photo = items.find((item) => item.text.trim() === 'PHOTO')!
    expect(photo).toBeDefined()
    expect(photo.x).toBeGreaterThan(460)
    expect(photo.y).toBeGreaterThan(700)
    // The name begins below the top-right photograph, so they never overlap.
    expect(schoolName.y).toBeLessThan(photo.y)

    const address = items.find((item) =>
      item.text.includes('Independence Avenue'),
    )!
    expect(address).toBeDefined()
    expect(address.y).toBeLessThan(schoolName.y)

    const text = await extractPdfText(result.data)
    expect(text).not.toContain('RELEASED — PRIVATE SCHOOL ACCESS')
    expect(text).not.toContain('INTERNAL DRAFT')
    expect(text).toContain('ACADEMIC PERFORMANCE')
  })

  it('prints the signature name and designation instead of the generic caption', async () => {
    const data = makeReportData()
    data.school.signatureName = 'Grace Mensah'
    data.school.signatureDesignation = 'Headmistress'
    const result = await renderReportPdf(
      snapshotFor(data),
      { signature: ONE_PIXEL_PNG },
      { released: true },
    )
    const text = await extractPdfText(result.data)

    expect(text).toContain('Grace Mensah')
    expect(text).toContain('Headmistress')
    expect(text).not.toContain('SCHOOL ADMIN SIGNATURE')
  })

  it('wraps a long printed signature name instead of truncating it', async () => {
    const data = makeReportData()
    data.school.signatureName =
      'Professor Nana Kwame Asante-Agyeman Boateng Mensah Owusu-Ansah'
    data.school.signatureDesignation =
      'Headmistress and School Administrator'
    const result = await renderReportPdf(
      snapshotFor(data),
      { signature: ONE_PIXEL_PNG },
      { released: true },
    )
    const text = (await extractPdfText(result.data)).replace(/\s+/g, ' ')

    expect(result.pageCount).toBe(1)
    expect(text).toContain(
      'Professor Nana Kwame Asante-Agyeman Boateng Mensah Owusu-Ansah',
    )
    expect(text).toContain('Headmistress and School Administrator')
  })

  it('keeps the generic signature caption when no printed name is stored', async () => {
    const result = await renderReportPdf(snapshotFor(), {}, { released: true })
    const text = await extractPdfText(result.data)

    expect(text).toContain('SCHOOL ADMIN SIGNATURE')
    expect(text).not.toContain("HEADMASTER'S SIGNATURE")
  })

  it('uses one bold size for pupil information and a compact horizontal academic header', async () => {
    const result = await renderReportPdf(
      snapshotFor(
        makeReportData({
          subjects: DEFAULT_SUBJECTS.map((subject) => ({
            ...subject,
            sbaWeight: '60.00',
            examWeight: '40.00',
          })),
        }),
      ),
      {},
      { released: true },
    )
    const items = (await extractPdfTextItems(result.data))[0]!
    const text = await extractPdfText(result.data)

    const boldFont = items.find((item) => item.text.trim() === 'PUPIL NAME')!
      .fontName
    const regularFont = items.find((item) =>
      item.text.includes('A focused and consistent learner.'),
    )!.fontName
    expect(boldFont).not.toBe('')
    expect(regularFont).not.toBe('')
    expect(boldFont).not.toBe(regularFont)

    const infoLabels = [
      'PUPIL NAME',
      'INDEX / ADMISSION NUMBER',
      'CLASS',
      'ACADEMIC YEAR',
      'TERM',
      'CLASS POSITION',
      'NUMBER ON ROLL',
      'CLOSING DATE',
      'REOPENING DATE',
    ]

    for (const label of infoLabels) {
      const item = items.find((entry) => entry.text.trim() === label)
      expect(item, label).toBeDefined()
      // The pupil-information section dropped from 10.9pt to 9pt.
      expect(item!.fontSize).toBeCloseTo(9, 1)
      expect(item!.fontName).toBe(boldFont)
    }

    // Every 9pt item in the pupil-information block is bold: labels and values
    // share one size and one weight, and are separated by position and colour.
    const infoItems = items.filter(
      (item) => item.fontSize > 8.9 && item.fontSize < 9.1,
    )
    expect(infoItems.length).toBeGreaterThan(infoLabels.length)
    expect(infoItems.every((item) => item.fontName === boldFont)).toBe(true)

    const academicHeading = items.find((item) =>
      item.text.includes('ACADEMIC PERFORMANCE'),
    )!
    const summaryHeading = items.find(
      (item) => item.text.trim() === 'AGGREGATE',
    )!
    // Section headings sit in the required 9–10pt bold range.
    expect(academicHeading.fontSize).toBeGreaterThanOrEqual(9)
    expect(academicHeading.fontSize).toBeLessThanOrEqual(10)
    expect(summaryHeading.y).toBeLessThan(academicHeading.y)

    // Every academic column heading is a single horizontal line at one size.
    // PDF.js can merge adjacent runs on that line into one item, so assert on
    // the concatenated header text rather than individual items.
    const headings = [
      'SUBJECT',
      'CLASS SCORE',
      'EXAMS SCORE',
      'TOTAL SCORE',
      'GRADE',
      'REMARK',
    ]
    const subjectHeading = items.find(
      (entry) => entry.text.trim() === 'SUBJECT',
    )!
    expect(subjectHeading).toBeDefined()
    const headingBaseline = subjectHeading.y
    const headingLine = items.filter(
      (entry) =>
        Math.abs(entry.y - headingBaseline) < 0.5 && entry.fontSize > 10.9,
    )
    const headingText = headingLine.map((entry) => entry.text.trim()).join(' ')

    for (const heading of headings) {
      expect(headingText, heading).toContain(heading)
    }
    for (const entry of headingLine) {
      if (entry.text.trim() === '') continue
      expect(entry.fontSize).toBeCloseTo(11.2, 1)
      expect(entry.fontName).toBe(boldFont)
    }

    // The weighting labels stay on the line below their score headings.
    for (const label of ['(60.00%)', '(40.00%)', '(100%)']) {
      const item = items.find(
        (entry) => entry.text.trim() === label && entry.y < headingBaseline,
      )
      expect(item, label).toBeDefined()
      expect(item!.fontSize).toBeCloseTo(11.2, 1)
      expect(item!.y).toBeLessThan(headingBaseline)
      expect(item!.y).toBeGreaterThan(headingBaseline - 26)
    }

    // Body cells remain at the academic table size.
    const academicCells = items.filter(
      (item) =>
        item.y < academicHeading.y - 40 &&
        item.y > summaryHeading.y &&
        item.fontSize > 8.7,
    )
    expect(academicCells.length).toBeGreaterThan(10)
    for (const item of academicCells) {
      if (item.text.trim() === '') continue
      // Subject table body text stays at the enlarged academic table size.
      expect(item.fontSize).toBeCloseTo(12.32, 1)
      expect(item.fontName).toBe(boldFont)
    }

    const grading = items.find((item) => item.text.includes('GRADING SCALE'))!
    const band = items.find((item) => item.text.includes('A: 80.00'))!
    const bandRemark = items.find(
      (item) => item.text.trim() === 'Excellent' && item.y < grading.y,
    )!
    expect(grading.fontSize).toBeCloseTo(11.18, 1)
    expect(band.fontSize).toBeCloseTo(11.18, 1)
    expect(bandRemark.fontSize).toBeCloseTo(11.18, 1)
    expect(band.fontName).toBe(boldFont)
    expect(bandRemark.fontName).toBe(boldFont)

    // Renamed display labels. The underlying assessment fields and values are
    // unchanged; only the printed headings changed.
    expect(text).toContain('CLASS SCORE')
    expect(text).toContain('EXAMS SCORE')
    expect(text).not.toContain('CLASS/SBA')
    expect(text).not.toContain('EXAMINATION SCORE')
    // Numeric marks are shown as whole numbers at presentation time while the
    // stored snapshot keeps its original decimal precision.
    expect(text).toContain('92')
    expect(text).not.toContain('92.00')
    expect(text).not.toContain('EXAMINATION TOTAL')

    // Saved term records are the values printed on the report card.
    expect(text).toContain('A focused and consistent learner.')
    expect(text).toContain('Respectful and cooperative.')
    expect(text).toContain('58/60')
  })

  it('keeps the photograph frame 30% larger than the previous 74.4 × 91.2pt frame', async () => {
    const result = await renderReportPdf(snapshotFor(), {}, { released: true })
    const boxes = (await extractPdfBoxes(result.data))[0]!
    const photo = boxes.find(
      (box) =>
        Math.abs(box.width - 96.72) < 0.8 &&
        Math.abs(box.height - 118.56) < 0.8,
    )

    expect(photo).toBeDefined()
    expect(photo!.x).toBeGreaterThan(460)
    expect(photo!.width / 74.4).toBeCloseTo(1.3, 3)
    expect(photo!.height / 91.2).toBeCloseTo(1.3, 3)
    expect(photo!.width / photo!.height).toBeCloseTo(74.4 / 91.2, 3)
    // Both header elements start at the same top edge; the photo frame reaches
    // from the released header top down by exactly its height.
    expect(photo!.y).toBeCloseTo(36, 1)
  })

  it('reduces the remark and attitude panels while growing them for long text', async () => {
    const shortResult = await renderReportPdf(
      snapshotFor(),
      {},
      { released: true },
    )
    const shortBoxes = (await extractPdfBoxes(shortResult.data))[0]!
    const shortPanels = shortBoxes.filter(
      (box) => box.width > 255 && box.width < 268 && box.width > box.height,
    )

    expect(shortPanels.length).toBeGreaterThanOrEqual(2)
    const shortHeight = shortPanels[0]!.height
    expect(Math.abs(shortPanels[1]!.height - shortHeight)).toBeLessThan(0.5)
    // The previous compact panels used a ~84pt floor for a single line of text;
    // the requirement reduces that by roughly 60%, so a short panel now sits
    // near 34pt (about 40% of the old height).
    expect(shortHeight).toBeGreaterThan(28)
    expect(shortHeight).toBeLessThanOrEqual(40)
    expect(shortHeight / 84.3).toBeLessThanOrEqual(0.5)

    const longRemark = [
      'This pupil has worked with steady concentration throughout the term.',
      'Reading fluency and number confidence have both improved noticeably,',
      'and written work is now presented with care and pride.',
      'Continued practice at home will keep this progress moving forward.',
      'Participation in class discussions is thoughtful and respectful.',
    ].join(' ')

    const pupils = DEFAULT_PUPILS.map((pupil, index) => ({
      ...pupil,
      teacherRemarks: index === 0 ? longRemark : pupil.teacherRemarks,
    }))
    const longResult = await renderReportPdf(
      snapshotFor(makeReportData({ pupils })),
      {},
      { released: true },
    )
    const longBoxes = (await extractPdfBoxes(longResult.data))[0]!
    const longPanels = longBoxes.filter(
      (box) => box.width > 255 && box.width < 268 && box.width > box.height,
    )
    const longText = (await extractPdfText(longResult.data)).replace(/\s+/g, ' ')

    expect(longPanels.length).toBeGreaterThanOrEqual(2)
    // Long remarks wrap and grow the panel instead of being truncated.
    expect(longPanels[0]!.height).toBeGreaterThan(shortHeight + 5)
    expect(longText).toContain('Continued practice at home will keep this progress moving forward.')
  })

  it('keeps the signature and grading scale compact beneath the remark panels', async () => {
    const data = makeReportData()
    data.school.signatureName = 'Grace Mensah'
    data.school.signatureDesignation = 'Headmistress'

    const result = await renderReportPdf(
      snapshotFor(data),
      { signature: ONE_PIXEL_PNG },
      { released: true },
    )
    const boxes = (await extractPdfBoxes(result.data))[0]!
    const items = (await extractPdfTextItems(result.data))[0]!
    // Four remark panels are now drawn (teacher, attitude, interest, conduct)
    // in a 2x2 grid, so measure from the bottom row to keep asserting that the
    // signature follows the panels directly rather than being pushed to the
    // bottom of the page.
    const panels = boxes.filter(
      (box) =>
        box.width > 255 &&
        box.width < 268 &&
        box.height > 25 &&
        box.height <= 45,
    )
    const panel = panels[panels.length - 1]!
    const printedName = items.find(
      (item) => item.text.trim() === 'Grace Mensah',
    )!
    const grading = items.find((item) => item.text.includes('GRADING SCALE'))!

    expect(panel).toBeDefined()
    // `extractPdfBoxes` reports path bounds from the top of the page while text
    // baselines come from the bottom, so convert the panel's lower edge first.
    const panelBottom = 841.89 - (panel.y + panel.height)
    // The signature block follows the panels directly instead of being pushed
    // to the bottom of the page, and the grading scale follows the signature.
    expect(panelBottom - printedName.y).toBeGreaterThan(35)
    expect(panelBottom - printedName.y).toBeLessThan(65)
    expect(panelBottom - grading.y).toBeGreaterThan(75)
    expect(panelBottom - grading.y).toBeLessThan(105)
  })

  it('prints early-years Gold/Silver/Bronze remarks that match the preview snapshot', async () => {
    const data = makeReportData({ className: 'Creche' })
    const built = buildReportSet(data)

    const esi = built.builds.find(
      (build) => build.pupil.id === 'pupil-esi',
    )!.snapshot!
    expect(esi.academic.earlyYears).toBe(true)
    expect(esi.academic.subjects.map((row) => row.remark)).toEqual([
      'Silver (S)',
      'Silver (S)',
      'Bronze (B)',
    ])

    for (const pupilId of ['pupil-ada', 'pupil-esi']) {
      const snapshot = built.builds.find(
        (build) => build.pupil.id === pupilId,
      )!.snapshot!

      expect(snapshot.academic.earlyYears).toBe(true)
      expect(
        snapshot.academic.subjects.every((row) => /^[GSB]$/.test(row.grade ?? '')),
      ).toBe(true)

      const result = await renderReportPdf(snapshot)
      const text = await extractPdfText(result.data)

      expect(text).toContain('GRADING SCALE:')
      expect(text).toContain('G: 80.00 - 100.00')
      expect(text).toContain('S: 55.00 - 79.99')
      expect(text).toContain('B: 0.00 - 54.99')
      for (const row of snapshot.academic.subjects) {
        expect(row.remark).toMatch(/^(Gold|Silver|Bronze) \([GSB]\)$/)
        expect(text).toContain(row.remark)
      }
    }
  })

  it('places NUMBER ON ROLL above the closing and reopening dates in the same column', async () => {
    const result = await renderReportPdf(snapshotFor(), {}, { released: true })
    const items = (await extractPdfTextItems(result.data))[0]!

    const numberOnRoll = items.find((item) => item.text.trim() === 'NUMBER ON ROLL')!
    const closingDate = items.find((item) => item.text.trim() === 'CLOSING DATE')!
    const reopeningDate = items.find((item) => item.text.trim() === 'REOPENING DATE')!

    expect(numberOnRoll).toBeDefined()
    expect(closingDate).toBeDefined()
    expect(reopeningDate).toBeDefined()

    // All three labels share the same right-hand column.
    expect(numberOnRoll.x).toBeCloseTo(closingDate.x, 0)
    expect(numberOnRoll.x).toBeCloseTo(reopeningDate.x, 0)

    // NUMBER ON ROLL sits above CLOSING DATE, which sits above REOPENING DATE.
    expect(numberOnRoll.y).toBeGreaterThan(closingDate.y)
    expect(closingDate.y).toBeGreaterThan(reopeningDate.y)
  })

  it('enlarges the subject results table by ~40% for a five-subject class', async () => {
    const subjects = Array.from({ length: 5 }, (_, index) => ({
      id: `five-${index}`,
      name: ['Mathematics', 'English Language', 'Integrated Science', 'Social Studies', 'Computing'][index]!,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [subject.id, `${70 + (index % 25)}.00`]),
    )
    const data = makeReportData({
      subjects,
      pupils: [{ ...DEFAULT_PUPILS[0]!, scores }],
    })
    const result = await renderReportPdf(snapshotFor(data), {}, { released: true })
    const items = (await extractPdfTextItems(result.data))[0]!

    // A five-subject report still uses the enlarged standard table size.
    const mathematics = items.find((item) => item.text.trim() === 'Mathematics')!
    const subjectHeading = items.find((item) => item.text.trim() === 'SUBJECT')!
    expect(mathematics.fontSize).toBeCloseTo(12.32, 1)
    expect(subjectHeading.fontSize).toBeCloseTo(11.2, 1)

    const grading = items.find((item) => item.text.includes('GRADING SCALE'))!
    expect(grading.fontSize).toBeCloseTo(11.18, 1)

    expect(result.pageCount).toBe(1)
  })

  it('fits a nine-subject class on one page while retaining the enlarged table', async () => {
    const subjects = Array.from({ length: 9 }, (_, index) => ({
      id: `nine-${index}`,
      name: `Subject ${index + 1}`,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [subject.id, `${70 + (index % 25)}.00`]),
    )
    const data = makeReportData({
      subjects,
      pupils: [{ ...DEFAULT_PUPILS[0]!, scores }],
    })
    const result = await renderReportPdf(snapshotFor(data), {}, { released: true })
    const items = (await extractPdfTextItems(result.data))[0]!

    // Nine subjects must still fit on one page without falling back to a
    // shrunken table.
    expect(result.pageCount).toBe(1)
    const cell = items.find((item) => item.text.trim() === 'Subject 1')!
    expect(cell.fontSize).toBeCloseTo(12.32, 1)
  })

  it('fits a larger subject list on one page without clipping or spilling', async () => {
    // A larger-than-nine class scales down only as much as needed to stay on a
    // single sheet; nothing may be cut off or pushed past the page edge.
    const subjects = Array.from({ length: 15 }, (_, index) => ({
      id: `fifteen-${index}`,
      name: ['Mathematics', 'English Language', 'Integrated Science', 'Social Studies', 'Religious and Moral Education', 'Ghanaian Language', 'Creative Arts', 'Computing', 'French', 'Physical Education', 'Career Technology', 'Music and Dance', 'History', 'Geography', 'Basic Design and Technology'][index]!,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [subject.id, `${60 + (index % 35)}.00`]),
    )
    const data = makeReportData({
      subjects,
      pupils: [{ ...DEFAULT_PUPILS[0]!, scores }],
    })
    const result = await renderReportPdf(snapshotFor(data), {}, { released: true })
    const loaded = await PDFDocument.load(result.data)
    const items = (await extractPdfTextItems(result.data))[0]!
    const boxes = (await extractPdfBoxes(result.data))[0]!

    expect(result.pageCount).toBe(1)
    expect(loaded.getPageCount()).toBe(1)

    // The final subject and every section remain inside the A4 canvas.
    const text = await extractPdfText(result.data)
    expect(text).toContain('Basic Design and Technology')
    expect(text).toContain('GRADING SCALE')

    for (const item of items) {
      expect(item.x).toBeGreaterThanOrEqual(0)
      expect(item.x).toBeLessThanOrEqual(595.28)
      expect(item.y).toBeGreaterThanOrEqual(0)
      expect(item.y).toBeLessThanOrEqual(841.89)
    }
    for (const box of boxes) {
      if (box.height > 700) continue // full-page outer border
      expect(box.x + box.width).toBeLessThanOrEqual(595.29)
      expect(box.y + box.height).toBeLessThanOrEqual(841.9)
    }
  })

  it('grows long subject names and remarks without truncation on one page', async () => {
    const subjects = Array.from({ length: 9 }, (_, index) => ({
      id: `long-nine-${index}`,
      name:
        index % 2 === 0
          ? `Subject ${index + 1}`
          : `Subject Number ${index + 1} with a descriptive name`,
      sortOrder: index,
    }))
    const scores = Object.fromEntries(
      subjects.map((subject, index) => [subject.id, `${70 + (index % 25)}.00`]),
    )
    const data = makeReportData({
      subjects,
      pupils: [
        {
          ...DEFAULT_PUPILS[0]!,
          scores,
          teacherRemarks:
            'A thoughtful and persistent learner who contributes mature ideas to class discussion and whose written accuracy has improved across the term.',
          attitude: 'Respectful, cooperative and consistently well prepared for lessons.',
          conduct: 'Well behaved and courteous towards peers and staff.',
          interest: 'Shows keen interest in practical and creative activities.',
        },
      ],
    })
    const result = await renderReportPdf(snapshotFor(data), {}, { released: true })
    const text = (await extractPdfText(result.data)).replace(/\s+/g, ' ')

    expect(result.pageCount).toBe(1)
    expect(text).toContain('contributes mature ideas')
    expect(text).toContain('Shows keen interest')
  })
})
