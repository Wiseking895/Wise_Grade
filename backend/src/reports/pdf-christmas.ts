import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import PDFDocument from 'pdfkit'
import { sha256 } from '../storage/storage.js'
import {
  drawChristmasDecoration,
  drawPhotoFrameDecoration,
  drawPlaque,
  loadChristmasFigures,
  PALETTE,
  type ChristmasFigures,
} from './christmas.js'
import {
  CHRISTMAS_ACADEMIC_COLUMNS,
  A4_PORTRAIT,
  SUMMARY_CELLS,
  type AcademicColumnKey,
} from './layout.js'
import type { ReportSnapshot, SnapshotSubjectRow } from './snapshot.js'
import {
  ReportLayoutOverflowError,
  setFitWidthOpenAction,
  type ReportPdfAssets,
  type ReportPdfOptions,
  type ReportPdfResult,
  type ReportPresentationMetrics,
} from './pdf-shared.js'
import {
  GREETING_LINE_1,
  GREETING_LINE_2,
  REPORT_CARD_SUBTITLE,
  REPORT_CARD_TITLE,
  academicRowValues,
  display,
  footerText,
  formatDate,
  safeText,
  schoolAddress,
  schoolContact,
} from './display.js'

const PAGE = A4_PORTRAIT
// The reference composition frames the page with evergreen garlands. Content
// starts below the top garland/bow motif and stops above the bottom garland,
// which itself carries the gifts, Santa and footer plaque.
const LEFT = 36
const RIGHT = PAGE.width - 36
const TOP = 73
const BOTTOM = 714
const CONTENT_WIDTH = RIGHT - LEFT
const REMARK_GAP = 8
const SUMMARY_GAP = 6

// The bottom-right corner is reserved for the full-bodied Santa illustration.
// The grading legend is deliberately narrower than the content width and is
// lifted clear of the bottom garland, so the panel never covers Santa's face,
// hat or body and never touches the evergreen border.
const GRADING_RIGHT_RESERVE = 68
const GRADING_BOTTOM_INSET = 10
const GRADING_WIDTH = CONTENT_WIDTH - GRADING_RIGHT_RESERVE
const GRADING_BOTTOM = BOTTOM - GRADING_BOTTOM_INSET

/** Shared with the browser preview so both renderers reserve the same space. */
export const CHRISTMAS_GRADING_LAYOUT = {
  widthPt: GRADING_WIDTH,
  rightInsetPt: GRADING_RIGHT_RESERVE,
  bottomInsetPt: GRADING_BOTTOM_INSET,
} as const

// Header composition. The school logo occupies the upper-left crest position,
// the pupil photograph the upper-right portrait frame, and everything between
// them stacks greeting, school identity, the REPORT CARD plaque and subtitle.
// Every measurable text/plaque token below is 1.4x the previous typography.
const HEADER_COLUMN_GAP = 14
const GREETING_MAIN_SIZE = 14
const GREETING_MAIN_HEIGHT = 17
const GREETING_SUB_SIZE = 11.2
const GREETING_SUB_HEIGHT = 11.2
const GREETING_GAP = 0
const REPORT_PLAQUE_HEIGHT = 39
const REPORT_PLAQUE_GAP = 5.6
const REPORT_TITLE_SIZE = 25.2
const SUBTITLE_SIZE = 14.28
const SUBTITLE_GAP = 2.8
// Remark panel metrics. The label sits at the top, the value wraps below it,
// and the panel height is the value's natural height plus these fixed
// offsets, with `remarksMin` setting the floor for short content.
const REMARK_LABEL_TOP = 2.2
const REMARK_LABEL_HEIGHT = 12
const REMARK_VALUE_TOP = 16
const REMARK_VALUE_BOTTOM = 1.4

const COLORS = {
  ink: '#111827',
  border: '#1d3557',
  muted: '#374151',
  draftInk: '#9b1c1c',
  draftFill: '#fdecec',
  photoFill: '#eaf4f4',
  photoLine: '#94a3b8',
  white: '#ffffff',
  navy: PALETTE.navy,
  green: PALETTE.green,
  darkGreen: PALETTE.darkGreen,
  paleGreen: PALETTE.paleGreen,
  cream: PALETTE.cream,
  gold: PALETTE.gold,
  red: PALETTE.red,
}

/**
 * Vertical layout profiles, tried from the most comfortable to the most
 * compact. Typography stays inside the required readable range for the first
 * three profiles; the last profile is only used for genuinely extreme subject
 * counts. If even that cannot fit, rendering fails loudly instead of clipping
 * content or spilling onto a second page.
 */
interface ReportStyle {
  id: 'standard' | 'compact' | 'dense' | 'extreme'
  schoolNameSize: number
  reportHeadingSize: number
  pupilNameSize: number
  pupilValueSize: number
  pupilLabelSize: number
  sectionHeadingSize: number
  tableSize: number
  tableHeaderSize: number
  remarkSize: number
  remarkLabelSize: number
  gradingSize: number
  footerSize: number
  metaSize: number
  rowPadding: number
  sectionGap: number
  headerGap: number
  logoWidth: number
  logoHeight: number
  photoWidth: number
  photoHeight: number
  pupilInfoMin: number
  academicTitleHeight: number
  columnHeaderHeight: number
  summaryHeight: number
  remarksMin: number
  signatureHeight: number
  gradingHeader: number
  gradingRow: number
}

/**
 * The report now uses one readable typography profile. Every text token is
 * 1.4x the previous baseline; reports that need more room continue onto a
 * second A4 page instead of shrinking the type or clipping the content.
 */
const REPORT_STYLE: ReportStyle = {
  id: 'standard',
  schoolNameSize: 24.5,
  reportHeadingSize: 18.9,
  pupilNameSize: 14.7,
  pupilValueSize: 12.6,
  pupilLabelSize: 12.6,
  sectionHeadingSize: 14,
  tableSize: 17.25,
  tableHeaderSize: 11.76,
  remarkSize: 12.04,
  remarkLabelSize: 10.36,
  gradingSize: 15.65,
  footerSize: 10.08,
  metaSize: 11.2,
  rowPadding: 3.5,
  sectionGap: 6.3,
  headerGap: 5.6,
  logoWidth: 76,
  logoHeight: 62,
  photoWidth: 100,
  photoHeight: 118,
  pupilInfoMin: 104,
  academicTitleHeight: 22,
  columnHeaderHeight: 50,
  summaryHeight: 53,
  remarksMin: 36,
  // Substantially taller than the old 44pt signature area: the name, role and
  // uploaded signature image all need clear space above the signature line.
  signatureHeight: 92,
  gradingHeader: 21,
  gradingRow: 15.4,
}

/**
 * The full-width academic rows stop above the lower-right Santa illustration
 * (Santa's top edge is at pageHeight - 152). This keeps every row and every
 * full-width panel clear of his hat, face and body while the narrower grading
 * plaque still reaches the reserved bottom line.
 */
export const CHRISTMAS_FLOW_BOTTOM_PT = PAGE.height - 156
const FLOW_BOTTOM = CHRISTMAS_FLOW_BOTTOM_PT

// Compact running header repeated on continuation pages. It carries the school
// identity without repeating the portrait, plaque or greeting. Its height is
// measured from the wrapped school name so long names are never clipped.
const CONTINUATION_HEADER_GAP = 6


let regularFont: Buffer | null | undefined
let boldFont: Buffer | null | undefined

function loadFont(file: string): Buffer | null {
  try {
    return readFileSync(fileURLToPath(new URL(file, import.meta.url)))
  } catch {
    return null
  }
}

function fonts(): { regular: Buffer | null; bold: Buffer | null } {
  if (regularFont === undefined) {
    regularFont = loadFont('./fonts/NotoSans-Regular.ttf')
  }
  if (boldFont === undefined) {
    boldFont = loadFont('./fonts/NotoSans-Bold.ttf')
  }
  return { regular: regularFont, bold: boldFont }
}

interface RenderState {
  doc: PDFKit.PDFDocument
  y: number
  page: number
  fontRegular: string
  fontBold: string
  snapshot: ReportSnapshot
  assets: ReportPdfAssets
  figures: ChristmasFigures
  label: string
  released: boolean
}

export async function renderReportPdf(
  snapshot: ReportSnapshot,
  assets: ReportPdfAssets = {},
  options: ReportPdfOptions = {},
): Promise<ReportPdfResult> {
  const released = options.released === true
  const loaded = fonts()
  const christmasFigures = await loadChristmasFigures()
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    autoFirstPage: false,
    compress: true,
    info: {
      Title: `Report Card - ${snapshot.pupil.fullName}`,
      Author: snapshot.school.name,
      Subject: `${snapshot.academicTerm.name}, ${snapshot.academicYear.name}`,
      Creator: 'Wise Grade',
      Producer: 'Wise Grade Phase 5',
      Keywords: `${snapshot.pupil.admissionNumber}, ${snapshot.class.name}`,
    },
  })

  const fontRegular = loaded.regular ? 'ReportRegular' : 'Helvetica'
  const fontBold = loaded.bold ? 'ReportBold' : 'Helvetica-Bold'

  if (loaded.regular) {
    doc.registerFont('ReportRegular', loaded.regular)
  }
  if (loaded.bold) {
    doc.registerFont('ReportBold', loaded.bold)
  }

  const state: RenderState = {
    doc,
    y: TOP,
    page: 0,
    fontRegular,
    fontBold,
    snapshot,
    assets,
    figures: christmasFigures,
    label: snapshot.draftLabel,
    released,
  }

  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))

  const completed = new Promise<ReportPdfResult>((resolve, reject) => {
    doc.on('error', reject)
    doc.on('end', () => {
      const data = Buffer.concat(chunks)
      resolve({
        data,
        pageCount: state.page,
        byteSize: data.length,
        checksum: sha256(data),
      })
    })
  })

  startPage(state)
  setFitWidthOpenAction(doc)

  const style = REPORT_STYLE
  const pages = planReportPages(state, style)

  pages.forEach((page, pageIndex) => {
    if (pageIndex > 0) {
      startPage(state)
    }

    let y = pageStartY(state)

    if (page.first) {
      y = drawSchoolHeader(state, style)
      y = drawPupilInformation(state, y, style)
    } else if (page.continuationHeader) {
      y = drawContinuationHeader(state, y, style)
    }

    if (page.rows.length > 0) {
      y = drawAcademicTable(state, y, style, {
        indices: page.rows,
        continued: !page.first,
      })
    }

    if (page.showBottom) {
      y = drawSummary(state, page.rows.length > 0 ? y : y, style)
      y = drawRemarks(state, y, style)

      // The signature and grading plaque are anchored to the reserved bottom
      // area. The page planner only marks `showBottom` when the measured stack
      // fits above this line, so they can never collide with remarks or Santa.
      const gradingHeight = measureGradingHeight(state, style)
      const gradingTop = GRADING_BOTTOM - gradingHeight
      const signatureHeight = measureSignatureHeight(state, style)
      const signatureTop = Math.max(
        y,
        gradingTop - style.sectionGap - signatureHeight,
      )

      drawSignature(state, signatureTop, style)
      drawGradingScale(state, gradingTop, style)
    }

    drawPageFooter(state, style)
  })

  doc.end()

  return completed
}

interface ChristmasPagePlan {
  /** Indices into `snapshot.academic.subjects` rendered on this page. */
  rows: number[]
  first: boolean
  continuationHeader: boolean
  showBottom: boolean
}

function pageStartY(state: RenderState): number {
  return TOP + (state.released ? 2 : 16)
}

function mixedWeightNoteHeight(state: RenderState, style: ReportStyle): number {
  if (!state.snapshot.academic.mixedSubjectWeights) {
    return 0
  }

  return (
    textHeight(
      state,
      'Per-subject weights are shown beside each score as (weight %).',
      'bold',
      style.metaSize,
      CONTENT_WIDTH - 6,
      0.3,
    ) + 2
  )
}

function firstRowsStart(state: RenderState, style: ReportStyle): number {
  return (
    pageStartY(state) +
    measureHeaderHeight(state, style) +
    measurePupilInformation(state, style).height +
    style.sectionGap +
    style.academicTitleHeight +
    academicColumnHeaderHeight(style) +
    mixedWeightNoteHeight(state, style)
  )
}

function continuationHeaderHeight(
  state: RenderState,
  style: ReportStyle,
): number {
  const nameSize = Math.min(style.schoolNameSize, 17.5)
  const nameHeight = textHeight(
    state,
    state.snapshot.school.name.toUpperCase(),
    'bold',
    nameSize,
    CONTENT_WIDTH,
    0.2,
  )

  // School name, the "continued" tag and a little breathing room above the
  // gold rule that closes the running header.
  return Math.max(58, Math.ceil(nameHeight + 1 + 13 + 10))
}

function continuationRowsStart(state: RenderState, style: ReportStyle): number {
  return (
    pageStartY(state) +
    continuationHeaderHeight(state, style) +
    CONTINUATION_HEADER_GAP +
    style.academicTitleHeight +
    academicColumnHeaderHeight(style) +
    mixedWeightNoteHeight(state, style)
  )
}

/**
 * Splits the measured academic rows across as many A4 pages as needed. Each
 * page fills down to `FLOW_BOTTOM`, which is deliberately above the lower-right
 * Santa illustration. The summary/remarks/signature/grading stack is placed on
 * the last row page when it fits; otherwise it gets a dedicated continuation
 * page, so the typography is never reduced to force a single sheet.
 */
function planReportPages(
  state: RenderState,
  style: ReportStyle,
): ChristmasPagePlan[] {
  const rowHeights = state.snapshot.academic.subjects.map((subject) =>
    measureAcademicRowHeight(state, style, subject),
  )
  const pages: ChristmasPagePlan[] = []
  let index = 0
  let first = true

  while (index < state.snapshot.academic.subjects.length) {
    const start = first
      ? firstRowsStart(state, style)
      : continuationRowsStart(state, style)
    const rows: number[] = []
    let y = start

    while (index < rowHeights.length && y + rowHeights[index]! <= FLOW_BOTTOM) {
      rows.push(index)
      y += rowHeights[index]!
      index += 1
    }

    if (rows.length === 0) {
      if (first) {
        // A very long school name can make the first-page header taller than
        // the space one long subject row needs. Keep the identity block on its
        // own page and begin the table on the next page rather than clipping or
        // shrinking the typography.
        pages.push({
          rows: [],
          first: true,
          continuationHeader: false,
          showBottom: false,
        })
        first = false
        continue
      }

      throw new ReportLayoutOverflowError({
        subjectCount: state.snapshot.academic.subjects.length,
        requiredHeight: rowHeights[index] ?? 0,
        availableHeight: FLOW_BOTTOM - start,
      })
    }

    pages.push({
      rows,
      first,
      continuationHeader: !first,
      showBottom: false,
    })
    first = false
  }

  if (pages.length === 0) {
    pages.push({
      rows: [],
      first: true,
      continuationHeader: false,
      showBottom: true,
    })

    return pages
  }

  const last = pages[pages.length - 1]!
  const lastStart = last.first
    ? firstRowsStart(state, style)
    : continuationRowsStart(state, style)
  const lastEnd =
    lastStart + last.rows.reduce((sum, row) => sum + (rowHeights[row] ?? 0), 0)
  const bottomStack =
    style.sectionGap * 3 +
    style.summaryHeight +
    measureRemarksHeight(state, style) +
    measureSignatureHeight(state, style) +
    measureGradingHeight(state, style)

  if (lastEnd + bottomStack <= GRADING_BOTTOM) {
    last.showBottom = true
    return pages
  }

  const bottomOnlyStart =
    pageStartY(state) +
    continuationHeaderHeight(state, style) +
    CONTINUATION_HEADER_GAP

  if (bottomOnlyStart + bottomStack <= GRADING_BOTTOM) {
    pages.push({
      rows: [],
      first: false,
      continuationHeader: true,
      showBottom: true,
    })
    return pages
  }

  throw new ReportLayoutOverflowError({
    subjectCount: state.snapshot.academic.subjects.length,
    requiredHeight: bottomStack,
    availableHeight: GRADING_BOTTOM - bottomOnlyStart,
  })
}


function startPage(state: RenderState): void {
  const { doc } = state
  doc.addPage({ size: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 } })
  state.page += 1
  state.y = pageStartY(state)

  drawChristmasDecoration(doc, PAGE, state.figures)

  // Released reports deliberately show no release banner. The top of the page
  // belongs to the school's own logo and name. Draft reports keep the internal
  // review band and watermark so an unreleased copy can never be mistaken for
  // a released report.
  if (!state.released) {
    doc.save()
    doc.fillColor(COLORS.draftFill)
    doc.rect(LEFT, TOP, CONTENT_WIDTH, 13).fill()
    doc.restore()
    doc
      .font(state.fontBold)
      .fontSize(7.6)
      .fillColor(COLORS.draftInk)
      .text(state.label, LEFT, TOP + 3.2, {
        width: CONTENT_WIDTH,
        align: 'center',
        characterSpacing: 0.4,
        lineBreak: false,
        ellipsis: true,
      })

    doc.save()
    doc.rotate(-34, { origin: [PAGE.width / 2, PAGE.height / 2] })
    doc
      .font(state.fontBold)
      .fontSize(48)
      .fillColor('#b91c1c')
      .opacity(0.06)
      .text(state.label, 40, PAGE.height / 2 - 24, {
        width: PAGE.width - 80,
        align: 'center',
        lineBreak: false,
        ellipsis: true,
      })
    doc.restore()
  }

  doc.fillColor(COLORS.ink).opacity(1)
  state.y = TOP + (state.released ? 2 : 16)
}

function textHeight(
  state: RenderState,
  value: string,
  weight: 'regular' | 'bold',
  size: number,
  width: number,
  lineGap: number,
): number {
  const font = weight === 'bold' ? state.fontBold : state.fontRegular

  return state.doc
    .font(font)
    .fontSize(size)
    .heightOfString(value.trim() || ' ', { width, lineGap })
}

/** Width of the centre header column, between the crest and the photograph. */
function headerCenterWidth(style: ReportStyle): number {
  return (
    RIGHT -
    style.photoWidth -
    HEADER_COLUMN_GAP -
    (LEFT + style.logoWidth + HEADER_COLUMN_GAP)
  )
}

function headerCenterLeft(style: ReportStyle): number {
  return LEFT + style.logoWidth + HEADER_COLUMN_GAP
}

function subtitleHeight(state: RenderState): number {
  return textHeight(
    state,
    REPORT_CARD_SUBTITLE,
    'regular',
    SUBTITLE_SIZE,
    CONTENT_WIDTH,
    0.4,
  )
}

/**
 * Measured height of the stacked centre column: greeting, school name,
 * address, contact, the REPORT CARD plaque and the subtitle. The plaque lives
 * inside this stack (beside the taller photograph), so it does not add a
 * separate full-width band to the header.
 */
function centerColumnHeight(state: RenderState, style: ReportStyle): number {
  const { snapshot } = state
  const width = headerCenterWidth(style)
  let height = 0

  height += GREETING_MAIN_HEIGHT + GREETING_SUB_HEIGHT + GREETING_GAP
  height += textHeight(
    state,
    snapshot.school.name.toUpperCase(),
    'bold',
    style.schoolNameSize,
    width,
    0.4,
  )
  height += 1

  const address = schoolAddress(snapshot)

  if (address) {
    height += textHeight(state, address, 'regular', style.metaSize, width, 0.4)
  }

  const contact = schoolContact(snapshot)

  if (contact) {
    height +=
      1 +
      textHeight(
        state,
        contact,
        'regular',
        Math.max(7, style.metaSize - 0.4),
        width,
        0.4,
      )
  }

  height += REPORT_PLAQUE_GAP + REPORT_PLAQUE_HEIGHT
  height += SUBTITLE_GAP + subtitleHeight(state)

  return height
}

function measureHeaderHeight(state: RenderState, style: ReportStyle): number {
  const rowHeight = Math.max(
    style.photoHeight,
    style.logoHeight,
    centerColumnHeight(state, style),
  )

  return rowHeight + style.headerGap
}

function measurePupilInformation(
  state: RenderState,
  style: ReportStyle,
): {
  blocks: Array<
    Array<{
      label: string
      value: string
      labelHeight: number
      valueHeight: number
      height: number
      prominence: number
      valueSize: number
    }>
  >
  widths: number[]
  naturalHeights: number[]
  height: number
} {
  const { snapshot } = state
  const blockWidths = [
    CONTENT_WIDTH * 0.37,
    CONTENT_WIDTH * 0.34,
    CONTENT_WIDTH * 0.29,
  ]
  const blocks: Array<{
    rows: Array<[string, string]>
    nameRow?: boolean
  }> = [
    {
      rows: [
        ['PUPIL NAME', display(snapshot.pupil.fullName)],
        ['INDEX / ADMISSION NUMBER', display(snapshot.pupil.admissionNumber)],
        ['CLASS', display(snapshot.class.name)],
      ],
      nameRow: true,
    },
    {
      rows: [
        ['ACADEMIC YEAR', display(snapshot.academicYear.name)],
        ['TERM', display(snapshot.academicTerm.name)],
        ['CLASS POSITION', display(snapshot.document.classPositionDisplay)],
      ],
    },
    {
      rows: [
        ['NUMBER ON ROLL', display(snapshot.document.numberOnRoll)],
        ['CLOSING DATE', formatDate(snapshot.document.closingDate)],
        ['REOPENING DATE', formatDate(snapshot.document.reopeningDate)],
      ],
    },
  ]

  const measured = blocks.map((block, blockIndex) => {
    const width = (blockWidths[blockIndex] ?? CONTENT_WIDTH / 3) - 8

    return block.rows.map(([label, value], rowIndex) => {
      const isName = block.nameRow === true && rowIndex === 0
      const valueSize = isName ? style.pupilNameSize : style.pupilValueSize
      const labelHeight = textHeight(
        state,
        label,
        'bold',
        style.pupilLabelSize,
        width,
        0.4,
      )
      const valueHeight = textHeight(
        state,
        value,
        'bold',
        valueSize,
        width,
        0.4,
      )
      const prominence = isName ? 2 : 0

      return {
        label,
        value,
        labelHeight,
        valueHeight,
        height: labelHeight + valueHeight + 1.2 + prominence,
        prominence,
        valueSize,
      }
    })
  })

  const naturalHeights = measured.map((rows) =>
    rows.reduce((sum, row) => sum + row.height, 0),
  )
  const height = Math.max(style.pupilInfoMin, ...naturalHeights)

  return { blocks: measured, widths: blockWidths, naturalHeights, height }
}

function measureAcademicRowHeight(
  state: RenderState,
  style: ReportStyle,
  subject: SnapshotSubjectRow,
): number {
  const values = academicRowValues(state.snapshot, subject)
  const textHeights = CHRISTMAS_ACADEMIC_COLUMNS.map((column) =>
    textHeight(
      state,
      values[column.key],
      'bold',
      style.tableSize,
      academicColumnWidth(column.key) - 5,
      0.1,
    ),
  )

  return Math.max(
    style.tableSize + style.rowPadding * 2 + 1,
    Math.max(...textHeights) + style.rowPadding * 2,
  )
}

function academicColumnHeaderHeight(style: ReportStyle): number {
  // The heading may wrap onto two lines (e.g. EXAMS / SCORE) and the weight
  // percentage sits on a third line beneath it. Both must stay inside the band.
  return Math.max(style.columnHeaderHeight, style.tableHeaderSize * 3.4 + 6)
}

function measureRemarksHeight(
  state: RenderState,
  style: ReportStyle,
): number {
  const width = (CONTENT_WIDTH - REMARK_GAP) / 2 - 8
  const teacher = safeText(state.snapshot.remarks.teacher)
  const attitude = safeText(state.snapshot.remarks.attitude)
  const interest = safeText(state.snapshot.remarks.interest)
  const conduct = safeText(state.snapshot.remarks.conduct)

  const rowOne = Math.max(
    textHeight(state, teacher, 'regular', style.remarkSize, width, 0.6),
    textHeight(state, attitude, 'regular', style.remarkSize, width, 0.6),
  )
  const rowTwo = Math.max(
    textHeight(state, interest, 'regular', style.remarkSize, width, 0.6),
    textHeight(state, conduct, 'regular', style.remarkSize, width, 0.6),
  )

  return (
    Math.max(style.remarksMin, rowOne + REMARK_VALUE_TOP + REMARK_VALUE_BOTTOM) +
    Math.max(style.remarksMin, rowTwo + REMARK_VALUE_TOP + REMARK_VALUE_BOTTOM) +
    4
  )
}

type GradingBand = ReportSnapshot['academic']['grading']['bands'][number]

interface GradingBandRow {
  bands: Array<{ band: GradingBand; width: number }>
  height: number
}

/** The grading legend uses the full 1.4x typography token where width allows. */
function gradingSize(style: ReportStyle): number {
  return style.gradingSize
}

/** Drops the stored trailing zeros so the legend matches the compact print. */
function compactScore(score: string): string {
  if (!score.includes('.')) {
    return score
  }

  return score.replace(/0+$/, '').replace(/\.$/, '')
}

function gradingBandLabel(band: GradingBand): string {
  return `${compactScore(band.minScore)}-${compactScore(band.maxScore)}: ${band.gradeLabel}`
}

function gradingBandRemark(band: GradingBand): string {
  const remark = band.remark.trim()

  return remark ? `(${remark})` : ''
}

/**
 * Packs the grading bands into as few measured rows as fit the content width.
 * The rows are balanced by their measured text width rather than a fixed
 * two-column grid, so nine bands become two tidy lines (5 + 4) at normal
 * sizes and only add a third line when a school supplies an unusually long
 * legend. This keeps the legend at the very bottom of the page without ever
 * colliding with the garland or footer.
 */
function gradingRows(state: RenderState, style: ReportStyle): GradingBandRow[] {
  const bands = state.snapshot.academic.grading.bands
  const size = gradingSize(style)
  const doc = state.doc
  const available = GRADING_WIDTH - 12
  const gap = 10

  doc.font(state.fontBold).fontSize(size)

  const measured = bands.map((band) => {
    const label = gradingBandLabel(band)
    const remark = gradingBandRemark(band)

    return {
      band,
      width:
        doc.widthOfString(label) +
        (remark ? 3 + doc.widthOfString(remark) : 0),
    }
  })

  if (measured.length === 0) {
    return []
  }

  const rows: Array<Array<{ band: GradingBand; width: number }>> = []
  let current: Array<{ band: GradingBand; width: number }> = []
  let currentWidth = 0

  // Greedy width-safe packing: every row (unless it holds a single band that
  // is itself wider than the panel) stays inside the available legend width,
  // so no text can spill past the Santa reserve.
  for (const item of measured) {
    const extra = current.length === 0 ? 0 : gap
    const nextWidth = currentWidth + extra + item.width

    if (current.length > 0 && nextWidth > available) {
      rows.push(current)
      current = [item]
      currentWidth = item.width
      continue
    }

    current.push(item)
    currentWidth = nextWidth
  }

  if (current.length > 0) {
    rows.push(current)
  }

  return rows.map((row) => ({
    bands: row,
    height: Math.max(style.gradingRow, size + 2),
  }))
}

function measureGradingHeight(
  state: RenderState,
  style: ReportStyle,
): number {
  const rows = gradingRows(state, style)
  const rowHeight = rows.reduce((sum, row) => sum + row.height, 0)

  return style.gradingHeader + rowHeight + 2
}

function signatureLineOffset(style: ReportStyle): number {
  return Math.max(12, style.signatureHeight - 30)
}

function measureSignatureHeight(
  state: RenderState,
  style: ReportStyle,
): number {
  const printedName = safeText(state.snapshot.document.signatureName ?? null)
  const designation = safeText(
    state.snapshot.document.signatureDesignation ?? null,
  )
  const textTop = signatureLineOffset(style) + 5
  const nameSize = 14
  const designationSize = 10.5
  const captionSize = 10.5

  if (printedName || designation) {
    const nameHeight = printedName
      ? textHeight(state, printedName, 'bold', nameSize, 300, 0.3)
      : 0
    const designationHeight = textHeight(
      state,
      designation || 'School Administrator',
      'regular',
      designationSize,
      300,
      0.3,
    )

    return Math.max(
      style.signatureHeight,
      textTop + nameHeight + (printedName ? 1 : 0) + designationHeight + 2,
    )
  }

  const caption = textHeight(
    state,
    safeText(state.snapshot.document.headteacherLabel ?? null) ||
      'SCHOOL ADMIN SIGNATURE',
    'bold',
    captionSize,
    300,
    0.3,
  )

  return Math.max(style.signatureHeight, textTop + caption + 2)
}

const EMPTY_FIGURES: ChristmasFigures = {
  garlandTop: null,
  garlandBottom: null,
  garlandLeft: null,
  garlandRight: null,
  bow: null,
  bells: null,
  santa: null,
  giftsLeft: null,
  giftsRight: null,
  santaHat: null,
}

/**
 * Returns the fixed Christmas typography profile. Multi-page reports keep this
 * same readable profile on every page instead of falling back to smaller text.
 */
export function christmasPresentationMetrics(
  _snapshot: ReportSnapshot,
  _released = true,
): ReportPresentationMetrics {
  return { ...REPORT_STYLE }
}

/**
 * Returns the grading legend exactly as the Christmas PDF packs it. The web
 * preview uses this instead of a guessed column split, so both renderers place
 * the same bands on the same number of lines.
 */
export function christmasGradingPreviewRows(
  snapshot: ReportSnapshot,
): Array<Array<{ label: string; remark: string }>> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    autoFirstPage: false,
    compress: true,
  })
  const loaded = fonts()

  if (loaded.bold) {
    doc.registerFont('ReportBold', loaded.bold)
  }

  const state: RenderState = {
    doc,
    y: TOP,
    page: 0,
    fontRegular: loaded.regular ? 'ReportRegular' : 'Helvetica',
    fontBold: loaded.bold ? 'ReportBold' : 'Helvetica-Bold',
    snapshot,
    assets: {},
    figures: EMPTY_FIGURES,
    label: snapshot.draftLabel,
    released: true,
  }

  try {
    return gradingRows(state, REPORT_STYLE).map((row) =>
      row.bands.map(({ band }) => ({
        label: gradingBandLabel(band),
        remark: gradingBandRemark(band),
      })),
    )
  } finally {
    doc.end()
  }
}

/**
 * Returns the authoritative Christmas page plan plus typography. The browser
 * preview renders the same row split and the same bottom-section placement, so
 * a multi-page PDF and the live preview stay in step.
 */
export function christmasPreviewPlan(
  snapshot: ReportSnapshot,
  released = true,
): {
  metrics: ReportPresentationMetrics
  pages: Array<{
    rowIndices: number[]
    first: boolean
    continuationHeader: boolean
    showBottom: boolean
  }>
} {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    autoFirstPage: false,
    compress: true,
  })
  const loaded = fonts()

  if (loaded.regular) {
    doc.registerFont('ReportRegular', loaded.regular)
  }
  if (loaded.bold) {
    doc.registerFont('ReportBold', loaded.bold)
  }

  const state: RenderState = {
    doc,
    y: TOP + (released ? 2 : 16),
    page: 0,
    fontRegular: loaded.regular ? 'ReportRegular' : 'Helvetica',
    fontBold: loaded.bold ? 'ReportBold' : 'Helvetica-Bold',
    snapshot,
    assets: {},
    figures: EMPTY_FIGURES,
    label: snapshot.draftLabel,
    released,
  }

  try {
    return {
      metrics: { ...REPORT_STYLE },
      pages: planReportPages(state, REPORT_STYLE).map((page) => ({
        rowIndices: page.rows,
        first: page.first,
        continuationHeader: page.continuationHeader,
        showBottom: page.showBottom,
      })),
    }
  } finally {
    doc.end()
  }
}

function drawSchoolHeader(state: RenderState, style: ReportStyle): number {
  const { doc, snapshot, assets } = state
  const headerTop = state.y

  drawPupilPhoto(
    state,
    assets.pupilPhoto,
    RIGHT - style.photoWidth,
    headerTop,
    style.photoWidth,
    style.photoHeight,
  )

  drawCenteredImage(
    state,
    assets.schoolLogo ?? assets.emblem ?? assets.crest,
    LEFT,
    headerTop,
    style.logoWidth,
    style.logoHeight,
    true,
  )

  const centerX = headerCenterLeft(style)
  const centerWidth = headerCenterWidth(style)
  let y = headerTop

  // Festive greeting, right-aligned at the top of the centre column.
  doc
    .fillColor(COLORS.red)
    .font(state.fontBold)
    .fontSize(GREETING_MAIN_SIZE)
    .text(GREETING_LINE_1, centerX, y, {
      width: centerWidth,
      align: 'right',
      height: GREETING_MAIN_HEIGHT,
      lineBreak: false,
      ellipsis: true,
    })
  y += GREETING_MAIN_HEIGHT
  doc
    .fillColor(COLORS.green)
    .font(state.fontRegular)
    .fontSize(GREETING_SUB_SIZE)
    .text(GREETING_LINE_2, centerX, y, {
      width: centerWidth,
      align: 'right',
      height: GREETING_SUB_HEIGHT,
      lineBreak: false,
      ellipsis: true,
    })
  y += GREETING_SUB_HEIGHT + GREETING_GAP

  // School name: large, bold, dark navy, centred in the header column.
  const schoolName = snapshot.school.name.toUpperCase()
  const nameHeight = textHeight(
    state,
    schoolName,
    'bold',
    style.schoolNameSize,
    centerWidth,
    0.4,
  )

  doc
    .fillColor(COLORS.navy)
    .font(state.fontBold)
    .fontSize(style.schoolNameSize)
    .text(schoolName, centerX, y, {
      width: centerWidth,
      align: 'center',
      height: nameHeight + 1,
      lineGap: 0.4,
    })
  y += nameHeight + 1

  const address = schoolAddress(snapshot)

  if (address) {
    const addressHeight = textHeight(
      state,
      address,
      'regular',
      style.metaSize,
      centerWidth,
      0.4,
    )

    doc
      .fillColor(COLORS.navy)
      .font(state.fontRegular)
      .fontSize(style.metaSize)
      .text(address, centerX, y, {
        width: centerWidth,
        align: 'center',
        height: addressHeight + 1,
        lineGap: 0.4,
      })
    y += addressHeight
  }

  const contact = schoolContact(snapshot)

  if (contact) {
    const contactSize = Math.max(7, style.metaSize - 0.4)
    const contactHeight = textHeight(
      state,
      contact,
      'regular',
      contactSize,
      centerWidth,
      0.4,
    )

    doc
      .font(state.fontRegular)
      .fontSize(contactSize)
      .fillColor(COLORS.navy)
      .text(contact, centerX, y + 1, {
        width: centerWidth,
        align: 'center',
        height: contactHeight + 1,
        lineGap: 0.4,
      })
    y += 1 + contactHeight
  }

  // REPORT CARD plaque sits under the school identity and beside the
  // photograph, exactly where the reference places it.
  y += REPORT_PLAQUE_GAP
  drawPlaqueFlourish(doc, centerX, y, centerWidth, REPORT_PLAQUE_HEIGHT)
  drawPlaque(doc, centerX, y, centerWidth, REPORT_PLAQUE_HEIGHT, 'red')
  doc
    .fillColor(COLORS.white)
    .font(state.fontBold)
    .fontSize(REPORT_TITLE_SIZE)
    .text(
      REPORT_CARD_TITLE,
      centerX,
      y + (REPORT_PLAQUE_HEIGHT - REPORT_TITLE_SIZE) / 2 + 1,
      {
        width: centerWidth,
        align: 'center',
        height: REPORT_TITLE_SIZE + 4,
        lineBreak: false,
        characterSpacing: 1.4,
      },
    )
  y += REPORT_PLAQUE_HEIGHT

  // Academic Excellence... Our Priority
  y += SUBTITLE_GAP
  doc
    .fillColor(COLORS.navy)
    .font(state.fontRegular)
    .fontSize(SUBTITLE_SIZE)
    .text(REPORT_CARD_SUBTITLE, centerX, y, {
      width: centerWidth,
      align: 'center',
      height: subtitleHeight(state) + 1,
      lineBreak: false,
      ellipsis: true,
    })

  return headerTop + measureHeaderHeight(state, style)
}

/** Gold side flourishes flanking the REPORT CARD plaque. */
function drawPlaqueFlourish(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const cy = y + height / 2
  const reach = 13

  doc.save()
  doc.lineCap('round').lineJoin('round')
  doc.strokeColor(COLORS.gold)

  for (const direction of [-1, 1] as const) {
    const edge = direction === -1 ? x : x + width
    const outer = edge + direction * reach

    doc.lineWidth(2.1)
    doc.moveTo(edge, cy).lineTo(outer, cy).stroke()
    doc.lineWidth(1.2)
    doc
      .moveTo(edge, cy)
      .lineTo(edge + direction * (reach * 0.72), cy - 3.4)
      .stroke()
    doc
      .moveTo(edge, cy)
      .lineTo(edge + direction * (reach * 0.72), cy + 3.4)
      .stroke()
    doc
      .circle(outer, cy, 1.7)
      .fillColor(COLORS.gold)
      .fill()
  }

  doc.restore()
}

function drawCenteredImage(
  state: RenderState,
  data: Buffer | null | undefined,
  x: number,
  y: number,
  width: number,
  height: number,
  placeholder = false,
): void {
  if (data && data.length > 0) {
    try {
      state.doc.image(data, x, y, {
        fit: [width, height],
        align: 'center',
        valign: 'center',
      })
      return
    } catch {
      // A corrupt image must never prevent the rest of the report from
      // printing. Fall through to the placeholder.
    }
  }

  if (!placeholder) {
    return
  }

  drawLogoPlaceholder(state, x, y, width, height)
}

/**
 * Neutral crest-position placeholder used only when a school has not uploaded
 * its own logo. It never imitates a real crest or national emblem.
 */
function drawLogoPlaceholder(
  state: RenderState,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const { doc } = state
  const cx = x + width / 2
  const cy = y + height / 2
  const radius = Math.min(width, height) / 2 - 2

  doc.save()
  doc
    .circle(cx, cy, radius)
    .fillColor(COLORS.cream)
    .fill()
  doc
    .circle(cx, cy, radius)
    .lineWidth(1.6)
    .strokeColor(COLORS.gold)
    .stroke()
  doc
    .circle(cx, cy, radius - 4)
    .lineWidth(0.7)
    .strokeColor(COLORS.navy)
    .stroke()
  doc
    .font(state.fontBold)
    .fontSize(7)
    .fillColor(COLORS.muted)
    .text('SCHOOL LOGO', x, cy - 4, {
      width,
      align: 'center',
      height: 9,
      lineBreak: false,
      ellipsis: true,
    })
  doc.restore()
}

function drawPupilPhoto(
  state: RenderState,
  data: Buffer | null | undefined,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const { doc } = state

  // Soft shadow behind the portrait frame for a dimensional finish.
  doc.save()
  doc
    .roundedRect(x - 1.5, y - 0.5, width + 3, height + 3, 4)
    .fillColor('#000000')
    .opacity(0.07)
    .fill()
  doc.restore()

  // Pale photograph background and clipped image (cover fit, never stretched).
  doc.save()
  doc.roundedRect(x, y, width, height, 3).clip()
  doc.rect(x, y, width, height).fill(COLORS.photoFill)
  doc.restore()

  if (data && data.length > 0) {
    doc.save()
    doc.roundedRect(x, y, width, height, 3).clip()
    try {
      doc.image(data, x, y, {
        cover: [width, height],
        align: 'center',
        valign: 'center',
      })
    } catch {
      doc.rect(x, y, width, height).fill(COLORS.photoFill)
    }
    doc.restore()
  } else {
    // Clean silhouette placeholder — never another pupil's photograph.
    const cx = x + width / 2
    const headR = Math.max(8, width * 0.13)
    const headY = y + height * 0.34

    doc.save()
    doc.circle(cx, headY, headR).fillColor(COLORS.photoLine).fill()
    doc
      .moveTo(cx - width * 0.28, y + height * 0.9)
      .lineTo(cx - width * 0.24, y + height * 0.63)
      .lineTo(cx - width * 0.1, y + height * 0.5)
      .lineTo(cx, headY + headR + 2)
      .lineTo(cx + width * 0.1, y + height * 0.5)
      .lineTo(cx + width * 0.24, y + height * 0.63)
      .lineTo(cx + width * 0.28, y + height * 0.9)
      .closePath()
      .fillColor(COLORS.photoLine)
      .fill()
    doc.restore()

    doc
      .font(state.fontBold)
      .fontSize(6.4)
      .fillColor('#3f5f86')
      .text("Pupil's Photo Here", x, y + height - 16, {
        width,
        align: 'center',
        height: 8,
        lineBreak: false,
        ellipsis: true,
      })
  }

  // Thick gold outer border, deep navy inner border and gold corner accents.
  doc.save()
  doc
    .roundedRect(x - 1.6, y - 1.6, width + 3.2, height + 3.2, 4.5)
    .lineWidth(3.2)
    .strokeColor(COLORS.gold)
    .stroke()
  doc
    .roundedRect(x - 0.4, y - 0.4, width + 0.8, height + 0.8, 3.4)
    .lineWidth(1.2)
    .strokeColor(COLORS.navy)
    .stroke()
  doc.restore()

  drawPhotoFrameDecoration(doc, x, y, width, height, state.figures)
}

function drawPupilInformation(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  const { doc } = state
  const y = startY
  const measured = measurePupilInformation(state, style)
  const height = measured.height

  doc.save()
  doc
    .rect(LEFT, y, CONTENT_WIDTH, height)
    .fillColor(COLORS.cream)
    .fill()
  doc.strokeColor(COLORS.gold).lineWidth(1.2)
  doc.rect(LEFT, y, CONTENT_WIDTH, height).stroke()
  doc
    .rect(LEFT + 1.4, y + 1.4, CONTENT_WIDTH - 2.8, height - 2.8)
    .lineWidth(0.5)
    .strokeColor(COLORS.darkGreen)
    .stroke()
  const firstDivider = LEFT + measured.widths[0]!
  const secondDivider = firstDivider + measured.widths[1]!
  doc.strokeColor(COLORS.darkGreen).lineWidth(0.7)
  doc
    .moveTo(firstDivider, y)
    .lineTo(firstDivider, y + height)
    .stroke()
  doc
    .moveTo(secondDivider, y)
    .lineTo(secondDivider, y + height)
    .stroke()
  doc.restore()

  let blockX = LEFT

  measured.blocks.forEach((rows, blockIndex) => {
    const blockWidth = measured.widths[blockIndex] ?? CONTENT_WIDTH / 3
    const spare = height - (measured.naturalHeights[blockIndex] ?? height)
    const extraPerRow = rows.length > 0 ? spare / rows.length : 0

    if (blockIndex === 0 && rows[0]) {
      const nameRowHeight = rows[0].height + extraPerRow
      doc.save()
      doc
        .fillColor('#fbf1cf')
        .rect(LEFT + 1.2, y + 1.2, blockWidth - 2.4, nameRowHeight - 0.6)
        .fill()
      doc.restore()
    }

    let rowY = y

    rows.forEach((row) => {
      const rowHeight = row.height + extraPerRow
      const labelY = rowY + 2 + (row.prominence > 0 ? 1 : 0)

      doc
        .font(state.fontBold)
        .fontSize(style.pupilLabelSize)
        .fillColor(COLORS.darkGreen)
        .text(row.label, blockX + 4, labelY, {
          width: blockWidth - 8,
          height: row.labelHeight + 1,
          lineGap: 0.4,
        })
      doc
        .font(state.fontBold)
        .fontSize(row.valueSize)
        .fillColor(COLORS.ink)
        .text(row.value, blockX + 4, labelY + row.labelHeight + 1, {
          width: blockWidth - 8,
          height: row.valueHeight + 1,
          lineGap: 0.4,
        })

      rowY += rowHeight
    })

    blockX += blockWidth
  })

  return y + height + style.sectionGap
}

function academicColumnWidth(key: AcademicColumnKey): number {
  const column = CHRISTMAS_ACADEMIC_COLUMNS.find((item) => item.key === key)
  return CONTENT_WIDTH * (column?.widthRatio ?? 0.14)
}

function academicColumnX(key: AcademicColumnKey): number {
  let x = LEFT

  for (const column of CHRISTMAS_ACADEMIC_COLUMNS) {
    if (column.key === key) {
      return x
    }

    x += academicColumnWidth(column.key)
  }

  return x
}

function drawAcademicTable(
  state: RenderState,
  startY: number,
  style: ReportStyle,
  options: { indices: number[]; continued: boolean },
): number {
  const { doc, snapshot } = state
  let y = startY

  const plaqueInset = Math.min(40, CONTENT_WIDTH * 0.08)
  const plaqueHeight = style.academicTitleHeight + 3
  drawPlaque(
    doc,
    LEFT + plaqueInset,
    y - 2,
    CONTENT_WIDTH - plaqueInset * 2,
    plaqueHeight,
    'green',
  )
  doc
    .font(state.fontBold)
    .fontSize(style.sectionHeadingSize)
    .fillColor(COLORS.white)
    .text(
      options.continued
        ? 'ACADEMIC PERFORMANCE (CONTINUED)'
        : 'ACADEMIC PERFORMANCE',
      LEFT + plaqueInset,
      y - 2 + (plaqueHeight - style.sectionHeadingSize) / 2,
      {
        width: CONTENT_WIDTH - plaqueInset * 2,
        align: 'center',
        height: style.sectionHeadingSize + 2,
        lineBreak: false,
        ellipsis: true,
        characterSpacing: 0.5,
      },
    )
  y += style.academicTitleHeight

  y = drawAcademicColumnHeader(state, y, style)

  if (snapshot.academic.mixedSubjectWeights) {
    const note =
      'Per-subject weights are shown beside each score as (weight %).'
    const noteHeight = textHeight(
      state,
      note,
      'bold',
      style.metaSize,
      CONTENT_WIDTH - 6,
      0.3,
    )

    doc
      .font(state.fontBold)
      .fontSize(style.metaSize)
      .fillColor(COLORS.muted)
      .text(note, LEFT + 3, y + 1, {
        width: CONTENT_WIDTH - 6,
        height: noteHeight + 1,
      })
    y += noteHeight + 2
  }

  options.indices.forEach((subjectIndex) => {
    const subject = snapshot.academic.subjects[subjectIndex]

    if (!subject) {
      return
    }

    const rowHeight = measureAcademicRowHeight(state, style, subject)
    y = drawAcademicRow(state, y, subject, subjectIndex, rowHeight, style)
  })

  return y + style.sectionGap
}

function drawContinuationHeader(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  const { doc } = state
  const width = CONTENT_WIDTH
  const nameSize = Math.min(style.schoolNameSize, 17.5)
  const nameHeight = textHeight(
    state,
    state.snapshot.school.name.toUpperCase(),
    'bold',
    nameSize,
    width,
    0.2,
  )
  const headerHeight = continuationHeaderHeight(state, style)

  doc
    .font(state.fontBold)
    .fontSize(nameSize)
    .fillColor(COLORS.navy)
    .text(state.snapshot.school.name.toUpperCase(), LEFT, startY, {
      width,
      align: 'center',
      height: nameHeight,
      lineGap: 0.2,
    })

  doc
    .font(state.fontBold)
    .fontSize(10)
    .fillColor(COLORS.green)
    .text(
      'WISE GRADE • REPORT CARD CONTINUED',
      LEFT,
      startY + nameHeight + 1,
      {
        width,
        align: 'center',
        height: 13,
        lineBreak: false,
        ellipsis: true,
        characterSpacing: 0.5,
      },
    )

  doc.save()
  doc
    .moveTo(LEFT + 40, startY + headerHeight - 2)
    .lineTo(RIGHT - 40, startY + headerHeight - 2)
    .lineWidth(1)
    .strokeColor(COLORS.gold)
    .stroke()
  doc.restore()

  return startY + headerHeight + CONTINUATION_HEADER_GAP
}

function drawAcademicColumnHeader(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  const { doc, snapshot } = state
  const height = academicColumnHeaderHeight(style)
  const y = startY

  doc.save()
  doc
    .rect(LEFT, y, CONTENT_WIDTH, height)
    .fillColor(COLORS.paleGreen)
    .fill()
  doc.strokeColor(COLORS.darkGreen).lineWidth(0.9)
  doc.rect(LEFT, y, CONTENT_WIDTH, height).stroke()
  doc
    .moveTo(LEFT, y + height)
    .lineTo(RIGHT, y + height)
    .lineWidth(1.2)
    .strokeColor(COLORS.gold)
    .stroke()
  doc.restore()

  const weights = snapshot.academic.mixedSubjectWeights
    ? { sba: 'SBA', exam: 'EXAM' }
    : { sba: snapshot.academic.sbaWeight, exam: snapshot.academic.examWeight }
  const percent = (value: string) => (value.includes('%') ? value : `${value}%`)
  const headings: Record<AcademicColumnKey, string> = {
    subject: 'SUBJECT',
    classScore: 'CLASS SCORE',
    examScore: 'EXAMS SCORE',
    totalScore: 'TOTAL SCORE',
    subjectPosition: 'POSITION',
    grade: 'GRADE',
    remark: 'REMARK',
  }
  const percentages: Partial<Record<AcademicColumnKey, string>> = {
    classScore: `(${percent(weights.sba)})`,
    examScore: `(${percent(weights.exam)})`,
    totalScore: '(100%)',
  }

  for (const column of CHRISTMAS_ACADEMIC_COLUMNS) {
    const x = academicColumnX(column.key)
    const width = academicColumnWidth(column.key)
    const align =
      column.key === 'subject' || column.key === 'remark' ? 'left' : 'center'

    if (column.key !== 'subject') {
      doc.save()
      doc.strokeColor(COLORS.darkGreen).lineWidth(0.5)
      doc.moveTo(x, y).lineTo(x, y + height).stroke()
      doc.restore()
    }

    const percentage = percentages[column.key]
    doc
      .font(state.fontBold)
      .fontSize(style.tableHeaderSize)
      .fillColor(COLORS.ink)
      .text(headings[column.key], x + 2, y + 3.5, {
        width: width - 4,
        height: style.tableHeaderSize * 2.4,
        align,
        lineGap: 0,
      })

    if (percentage) {
      doc
        .font(state.fontBold)
        .fontSize(style.tableHeaderSize)
        .fillColor(COLORS.darkGreen)
        .text(
          percentage,
          x + 2,
          y + 4 + style.tableHeaderSize * 2.4,
          {
            width: width - 4,
            height: style.tableHeaderSize + 2,
            align,
            lineBreak: false,
            ellipsis: true,
          },
        )
    }
  }

  return y + height
}

function drawAcademicRow(
  state: RenderState,
  startY: number,
  subject: SnapshotSubjectRow,
  index: number,
  height: number,
  style: ReportStyle,
): number {
  const { doc, snapshot } = state
  const y = startY

  doc.save()
  doc
    .rect(LEFT, y, CONTENT_WIDTH, height)
    .fillColor(index % 2 === 0 ? COLORS.white : '#f4fbf5')
    .fill()
  doc.strokeColor(COLORS.darkGreen).lineWidth(0.55)
  doc.rect(LEFT, y, CONTENT_WIDTH, height).stroke()

  for (const column of CHRISTMAS_ACADEMIC_COLUMNS) {
    if (column.key === 'subject') {
      continue
    }

    const x = academicColumnX(column.key)
    doc.moveTo(x, y).lineTo(x, y + height).stroke()
  }
  doc.restore()

  const values = academicRowValues(snapshot, subject)

  for (const column of CHRISTMAS_ACADEMIC_COLUMNS) {
    const x = academicColumnX(column.key)
    const width = academicColumnWidth(column.key)
    const align =
      column.key === 'subject' || column.key === 'remark' ? 'left' : 'center'

    doc
      .font(state.fontBold)
      .fontSize(style.tableSize)
      .fillColor(COLORS.ink)
      .text(values[column.key], x + 2.5, y + style.rowPadding, {
        width: width - 5,
        height: height - style.rowPadding * 2 + 1,
        align,
        lineGap: 0.1,
      })
  }

  if (index % 2 === 1) {
    doc.save()
    doc
      .moveTo(LEFT, y + height)
      .lineTo(RIGHT, y + height)
      .lineWidth(0.35)
      .strokeColor('#cbd5e1')
      .stroke()
    doc.restore()
  }

  return y + height
}

function drawSummary(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  const { doc, snapshot } = state
  const y = startY
  const height = style.summaryHeight
  const width = (CONTENT_WIDTH - SUMMARY_GAP * 3) / 4
  const headerHeight = Math.min(18, height * 0.38)
  const labelSize = 9.52
  const values = [
    snapshot.academic.aggregate.display,
    display(snapshot.academic.average),
    snapshot.attendance.display,
    display(snapshot.academic.total),
  ]

  SUMMARY_CELLS.forEach((label, index) => {
    const x = LEFT + index * (width + SUMMARY_GAP)

    doc.save()
    // Cream body with a gold edge and a thin evergreen inner line.
    doc.rect(x, y, width, height).fillColor(COLORS.cream).fill()
    doc.strokeColor(COLORS.gold).lineWidth(1)
    doc.rect(x, y, width, height).stroke()
    doc.strokeColor(COLORS.darkGreen).lineWidth(0.4)
    doc.rect(x + 1.2, y + 1.2, width - 2.4, height - 2.4).stroke()

    // Navy title bar, matching the reference's four separate summary panels.
    doc.rect(x + 1.2, y + 1.2, width - 2.4, headerHeight).fillColor(COLORS.navy).fill()
    doc.restore()

    doc
      .font(state.fontBold)
      .fontSize(labelSize)
      .fillColor(COLORS.white)
      .text(label, x + 3, y + 1.2 + (headerHeight - labelSize) / 2 + 0.2, {
        width: width - 6,
        align: 'center',
        height: headerHeight,
        lineBreak: false,
        ellipsis: true,
      })

    const valueSize = Math.min(
      16.1,
      Math.max(10.5, (height - headerHeight - 2) * 0.72),
    )
    const valueTop =
      y + headerHeight + Math.max(1, (height - headerHeight - valueSize) / 2)

    doc
      .font(state.fontBold)
      .fontSize(valueSize)
      .fillColor(COLORS.ink)
      .text(values[index] ?? 'N/A', x + 3, valueTop, {
        width: width - 6,
        align: 'center',
        height: valueSize + 1,
        lineBreak: false,
        ellipsis: true,
      })
  })

  return y + height + style.sectionGap
}

function drawRemarks(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  const { doc, snapshot } = state
  const width = (CONTENT_WIDTH - REMARK_GAP) / 2
  const rowOneHeight = Math.max(
    style.remarksMin,
    Math.max(
      textHeight(
        state,
        safeText(snapshot.remarks.teacher),
        'regular',
        style.remarkSize,
        width - 8,
        1,
      ),
      textHeight(
        state,
        safeText(snapshot.remarks.attitude),
        'regular',
        style.remarkSize,
        width - 8,
        1,
      ),
    ) +
      REMARK_VALUE_TOP +
      REMARK_VALUE_BOTTOM,
  )
  const rowTwoHeight = Math.max(
    style.remarksMin,
    Math.max(
      textHeight(
        state,
        safeText(snapshot.remarks.interest),
        'regular',
        style.remarkSize,
        width - 8,
        1,
      ),
      textHeight(
        state,
        safeText(snapshot.remarks.conduct),
        'regular',
        style.remarkSize,
        width - 8,
        1,
      ),
    ) +
      REMARK_VALUE_TOP +
      REMARK_VALUE_BOTTOM,
  )

  const boxes: Array<{ label: string; value: string }> = [
    { label: "TEACHER'S REMARKS", value: safeText(snapshot.remarks.teacher) },
    { label: 'ATTITUDE', value: safeText(snapshot.remarks.attitude) },
    { label: 'INTEREST', value: safeText(snapshot.remarks.interest) },
    { label: 'CONDUCT', value: safeText(snapshot.remarks.conduct) },
  ]

  boxes.forEach((box, index) => {
    const column = index % 2
    const row = Math.floor(index / 2)
    const x = LEFT + column * (width + REMARK_GAP)
    const y = row === 0 ? startY : startY + rowOneHeight + 4
    const height = row === 0 ? rowOneHeight : rowTwoHeight

    doc.save()
    doc.rect(x, y, width, height).fillColor(COLORS.cream).fill()
    doc.strokeColor(COLORS.gold).lineWidth(1)
    doc.rect(x, y, width, height).stroke()
    doc.strokeColor(COLORS.darkGreen).lineWidth(0.4)
    doc.rect(x + 1.2, y + 1.2, width - 2.4, height - 2.4).stroke()
    // Navy heading bar with a fine gold edge, as in the reference.
    doc
      .roundedRect(x + 4, y + 1, width - 8, 14.5, 3)
      .fillColor(COLORS.navy)
      .fill()
    doc
      .roundedRect(x + 4, y + 1, width - 8, 14.5, 3)
      .lineWidth(0.7)
      .strokeColor(COLORS.gold)
      .stroke()
    doc.restore()
    doc
      .font(state.fontBold)
      .fontSize(style.remarkLabelSize)
      .fillColor(COLORS.white)
      .text(box.label, x + 4, y + REMARK_LABEL_TOP, {
        width: width - 8,
        align: 'center',
        height: REMARK_LABEL_HEIGHT,
        lineBreak: false,
        ellipsis: true,
      })
    doc
      .font(state.fontRegular)
      .fontSize(style.remarkSize)
      .fillColor(COLORS.ink)
      .text(box.value, x + 4, y + REMARK_VALUE_TOP, {
        width: width - 8,
        height: height - REMARK_VALUE_TOP - REMARK_VALUE_BOTTOM,
        lineGap: 0.6,
      })
  })

  return startY + rowOneHeight + rowTwoHeight + 4 + style.sectionGap
}

function drawSignature(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  const { doc, snapshot, assets } = state
  const y = startY
  const height = measureSignatureHeight(state, style)
  const lineWidth = Math.min(470, CONTENT_WIDTH - 20)
  const lineX = PAGE.width / 2 - lineWidth / 2
  const lineY = y + signatureLineOffset(style)
  const nameSize = 14
  const designationSize = 10.5
  const captionSize = 10.5

  if (assets.signature) {
    // The uploaded signature keeps its aspect ratio inside a much larger
    // transparent box. It is centred above the line and never stretched.
    drawCenteredImage(
      state,
      assets.signature,
      PAGE.width / 2 - 105,
      y + 4,
      210,
      Math.max(18, lineY - y - 10),
    )
  }

  doc.save()
  doc.strokeColor('#1f2937').lineWidth(0.9)
  doc.moveTo(lineX, lineY).lineTo(lineX + lineWidth, lineY).stroke()
  doc.restore()

  const printedName = safeText(snapshot.document.signatureName ?? null)
  const designation = safeText(snapshot.document.signatureDesignation ?? null)

  if (printedName || designation) {
    let textY = lineY + 5

    if (printedName) {
      const nameHeight = textHeight(
        state,
        printedName,
        'bold',
        nameSize,
        lineWidth,
        0.3,
      )

      doc
        .font(state.fontBold)
        .fontSize(nameSize)
        .fillColor(COLORS.ink)
        .text(printedName, lineX, textY, {
          width: lineWidth,
          align: 'center',
          height: nameHeight + 1,
          lineGap: 0.3,
        })
      textY += nameHeight + 1
    }

    const designationText = designation || 'School Administrator'
    const designationHeight = textHeight(
      state,
      designationText,
      'regular',
      designationSize,
      lineWidth,
      0.3,
    )

    doc
      .font(state.fontRegular)
      .fontSize(designationSize)
      .fillColor(COLORS.muted)
      .text(designationText, lineX, textY, {
        width: lineWidth,
        align: 'center',
        height: designationHeight + 1,
        lineGap: 0.3,
      })
  } else {
    const caption =
      snapshot.document.headteacherLabel || 'SCHOOL ADMIN SIGNATURE'
    const captionHeight = textHeight(
      state,
      caption,
      'bold',
      captionSize,
      lineWidth,
      0.3,
    )

    doc
      .font(state.fontBold)
      .fontSize(captionSize)
      .fillColor(COLORS.ink)
      .text(caption, lineX, lineY + 5, {
        width: lineWidth,
        align: 'center',
        height: captionHeight + 1,
        lineGap: 0.3,
      })
  }

  return y + height + style.sectionGap
}

function drawGradingScale(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  const { doc } = state
  const rows = gradingRows(state, style)
  const height = measureGradingHeight(state, style)
  // The legend is physically anchored to the last content line: it always sits
  // immediately above the bottom garland, even when an expanded short report
  // leaves unused space above it.
  const y = Math.min(startY, GRADING_BOTTOM - height)
  const size = gradingSize(style)

  doc.save()
  doc
    .roundedRect(LEFT, y, GRADING_WIDTH, height, 5)
    .fillColor(COLORS.paleGreen)
    .fill()
  doc
    .roundedRect(LEFT, y, GRADING_WIDTH, height, 5)
    .lineWidth(1)
    .strokeColor(COLORS.darkGreen)
    .stroke()
  doc
    .roundedRect(LEFT + 1.6, y + 1.6, GRADING_WIDTH - 3.2, height - 3.2, 4)
    .lineWidth(0.4)
    .strokeColor(COLORS.gold)
    .stroke()
  doc.restore()

  const headingHeight = Math.max(12, style.gradingHeader - 2)
  const headingWidth = Math.min(180, GRADING_WIDTH * 0.36)
  drawPlaque(
    doc,
    LEFT + (GRADING_WIDTH - headingWidth) / 2,
    y + 2,
    headingWidth,
    headingHeight,
    'green',
  )
  doc.font(state.fontBold).fontSize(size)
  const headingTextHeight = doc.heightOfString('GRADING SCALE:', {
    width: GRADING_WIDTH,
    align: 'center',
  })
  doc
    .fillColor(COLORS.white)
    .text(
      'GRADING SCALE:',
      LEFT,
      y + 2 + (headingHeight - headingTextHeight) / 2 - 0.5,
      {
        width: GRADING_WIDTH,
        align: 'center',
        height: headingHeight,
        lineBreak: false,
      },
    )

  const gap = 10
  const maxRowWidth = GRADING_WIDTH - 12
  let rowY = y + style.gradingHeader

  rows.forEach((row) => {
    const rowWidth =
      row.bands.reduce((sum, band) => sum + band.width, 0) +
      gap * Math.max(0, row.bands.length - 1)
    let x =
      rowWidth <= maxRowWidth
        ? LEFT + (GRADING_WIDTH - rowWidth) / 2
        : LEFT + 6
    const maxX = LEFT + GRADING_WIDTH - 6

    row.bands.forEach(({ band, width }) => {
      const drawWidth = Math.min(width, maxX - x)

      if (drawWidth <= 0) {
        return
      }

      const label = gradingBandLabel(band)
      doc
        .font(state.fontBold)
        .fontSize(size)
        .fillColor(COLORS.ink)
        .text(label, x, rowY + (row.height - size) / 2, {
          width: drawWidth,
          height: row.height,
          lineBreak: false,
          ellipsis: true,
        })

      const remark = gradingBandRemark(band)

      if (remark) {
        const labelWidth = Math.min(doc.widthOfString(label), drawWidth)

        doc
          .font(state.fontBold)
          .fontSize(size)
          .fillColor(COLORS.muted)
          .text(
            remark,
            x + labelWidth + 3,
            rowY + (row.height - size) / 2,
            {
              width: Math.max(1, drawWidth - labelWidth - 3),
              height: row.height,
              lineBreak: false,
              ellipsis: true,
            },
          )
      }

      x += width + gap
    })

    rowY += row.height
  })

  return y + height
}

function drawPageFooter(state: RenderState, style: ReportStyle): void {
  const { doc } = state
  const label = footerText()
  const size = Math.max(style.footerSize, 9)
  const width = Math.min(CONTENT_WIDTH - 40, 380)
  const height = 23
  const x = PAGE.width / 2 - width / 2
  const y = PAGE.height - 55

  doc.save()
  doc
    .roundedRect(x, y, width, height, height / 2)
    .fillColor(COLORS.green)
    .fill()
  doc
    .roundedRect(x, y, width, height, height / 2)
    .lineWidth(1.1)
    .strokeColor(COLORS.gold)
    .stroke()
  doc
    .roundedRect(x + 1.4, y + 1.4, width - 2.8, height - 2.8, height / 2)
    .lineWidth(0.4)
    .strokeColor(PALETTE.lightGreen)
    .stroke()
  doc.restore()

  doc
    .font(state.fontBold)
    .fontSize(size)
    .fillColor(COLORS.white)
    .text(label, x, y + (height - size) / 2 + 0.5, {
      width,
      align: 'center',
      height: height - 2,
      lineBreak: false,
      ellipsis: true,
    })
}
