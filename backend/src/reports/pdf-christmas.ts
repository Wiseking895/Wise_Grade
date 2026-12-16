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
// Text tokens are 1.25x the original baseline; the header geometry is compact
// so every report can keep that typography on a single sheet.
const HEADER_COLUMN_GAP = 14
const GREETING_MAIN_SIZE = 12
const GREETING_MAIN_HEIGHT = 16
const REPORT_PLAQUE_HEIGHT = 26
const REPORT_PLAQUE_GAP = 2
const REPORT_TITLE_SIZE = 22.5
// Remark panel metrics. The label sits at the top, the value wraps below it,
// and the panel height is the value's natural height plus these fixed
// offsets, with `remarksMin` setting the floor for short content.
const REMARK_LABEL_TOP = 1.8
const REMARK_LABEL_HEIGHT = 10.5
const REMARK_VALUE_TOP = 14
const REMARK_VALUE_BOTTOM = 1.2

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
  /** Line gap used by the academic table; negative values tighten line height. */
  tableLineGap: number
  sectionGap: number
  headerGap: number
  /** Measured gap between the ACADEMIC PERFORMANCE plaque and the table header. */
  titleGap: number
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
 * The Christmas typography profile, measured from the preferred reference
 * (`0075-v1-christmas.pdf`): school name 24.5pt, table body 17.25pt, table
 * header 11.76pt, summary value 16.1pt, remarks 12.04pt, grading 15.65pt and
 * footer 10.08pt. The reference itself paginates; this profile is the top of a
 * measured ladder that keeps those proportions while always composing one A4
 * page. The table is the only token that steps down (in 0.2pt increments) and
 * only as far as the content requires.
 */
const REPORT_STYLE: ReportStyle = {
  id: 'standard',
  schoolNameSize: 24.5,
  reportHeadingSize: 22.5,
  pupilNameSize: 13.5,
  pupilValueSize: 11.75,
  pupilLabelSize: 11.75,
  sectionHeadingSize: 13,
  tableSize: 17.25,
  tableHeaderSize: 11.76,
  remarkSize: 10.75,
  remarkLabelSize: 9.5,
  gradingSize: 13,
  footerSize: 9.5,
  metaSize: 10,
  rowPadding: 2,
  tableLineGap: 0.6,
  sectionGap: 5,
  headerGap: 5,
  titleGap: 4,
  logoWidth: 64,
  logoHeight: 54,
  photoWidth: 84,
  photoHeight: 100,
  pupilInfoMin: 52,
  academicTitleHeight: 18,
  columnHeaderHeight: 34,
  summaryHeight: 32,
  remarksMin: 24,
  // Tall enough for a large, aspect-ratio-preserving signature image above the
  // grading scale, with the bolder caption beneath the rule.
  signatureHeight: 76,
  gradingHeader: 17,
  gradingRow: 12.5,
}

/**
 * The full-width academic rows stop above the lower-right Santa illustration
 * (Santa's top edge is at pageHeight - 152). This keeps every row and every
 * full-width panel clear of his hat, face and body while the narrower grading
 * plaque still reaches the reserved bottom line.
 */
export const CHRISTMAS_FLOW_BOTTOM_PT = PAGE.height - 156
/**
 * The single table accepts a measured reduction only when a dense subject list
 * or genuinely long names require it. The floor stays readable; every column,
 * subject, score and remark is still printed in full.
 */
const EXTREME_TABLE_FLOOR = 9.5
const NUMERIC_TABLE_FLOOR = 9.2
const TABLE_RATIO_VARIANTS = [
  CHRISTMAS_ACADEMIC_COLUMNS,
  // Long subject names take priority while numeric headings still fit.
  [
    { key: 'subject', widthRatio: 0.31 },
    { key: 'classScore', widthRatio: 0.125 },
    { key: 'examScore', widthRatio: 0.135 },
    { key: 'totalScore', widthRatio: 0.125 },
    { key: 'grade', widthRatio: 0.09 },
    { key: 'remark', widthRatio: 0.215 },
  ],
  // Long grading remarks take priority over subject width.
  [
    { key: 'subject', widthRatio: 0.21 },
    { key: 'classScore', widthRatio: 0.13 },
    { key: 'examScore', widthRatio: 0.14 },
    { key: 'totalScore', widthRatio: 0.13 },
    { key: 'grade', widthRatio: 0.09 },
    { key: 'remark', widthRatio: 0.3 },
  ],
] as const satisfies ReadonlyArray<
  ReadonlyArray<{ key: AcademicColumnKey; widthRatio: number }>
>

type AcademicColumn = { key: AcademicColumnKey; widthRatio: number }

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

  const layout = planChristmasLayout(state, REPORT_STYLE)
  const style = layout.style

  let y = drawSchoolHeader(state, style)
  y = drawPupilInformation(state, y, style)
  y = drawAcademicTable(state, y, style, layout.table)
  y = drawSummary(state, y, style)
  y = drawRemarks(state, y, style, layout.remarksSpan)

  // Signature and grading are anchored to the reserved bottom area. The
  // planner only returns a layout whose measured stack fits above this line.
  const gradingHeight = measureGradingHeight(state, style)
  const gradingTop = GRADING_BOTTOM - gradingHeight
  const signatureHeight = measureSignatureHeight(state, style)
  const signatureTop = Math.max(
    y,
    gradingTop - style.sectionGap - signatureHeight,
  )

  drawSignature(state, signatureTop, style)
  drawGradingScale(state, gradingTop, style)
  drawPageFooter(state, style)

  doc.end()

  return completed
}

export interface AcademicTableLayout {
  /** Subject and Remark font size. */
  size: number
  /** Numeric font size, reduced only to keep score tokens on one line. */
  numericSize: number
  headerSize: number
  rowPadding: number
  /** Per-line gap used by both measurement and drawing. */
  lineGap: number
  headerHeight: number
  columns: readonly AcademicColumn[]
}

interface ChristmasLayoutPlan {
  style: ReportStyle
  table: AcademicTableLayout
  /**
   * When true the very long teacher's remark occupies the full content width
   * and the three short attitude/interest/conduct remarks share one row below
   * it. This keeps every character visible when the two-by-two grid would push
   * the report past the bottom of a single A4 page.
   */
  remarksSpan: boolean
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

/** Slightly smaller school name only when an unusually long name needs it. */
function fitHeaderStyle(state: RenderState, style: ReportStyle): ReportStyle {
  let nameSize = style.schoolNameSize
  const width = headerCenterWidth(style)
  const name = state.snapshot.school.name.toUpperCase()
  let height = textHeight(state, name, 'bold', nameSize, width, 0.4)

  // Normal names keep the full 1.25x size. Exceptionally long names shrink
  // only until they occupy at most three lines; the floor keeps them larger and
  // more prominent than ordinary body text.
  while (nameSize > 15 && height > nameSize * 1.4 * 3) {
    nameSize = Math.max(15, Math.round((nameSize - 0.5) * 10) / 10)
    height = textHeight(state, name, 'bold', nameSize, width, 0.4)
  }

  return nameSize === style.schoolNameSize
    ? style
    : { ...style, schoolNameSize: nameSize }
}

/**
 * Last-resort header profile for an exceptionally long school name.
 *
 * The table typography is never reduced to make room for the identity block.
 * Instead the school name, its meta line and the academic plaque are allowed to
 * tighten together, and only when every ordinary composition at the current
 * table size has already failed. Short names never reach this profile because
 * the planner accepts the first, full-size candidate.
 */
function compactHeaderStyle(style: ReportStyle): ReportStyle {
  return {
    ...style,
    schoolNameSize: Math.min(style.schoolNameSize, 11),
    metaSize: Math.min(style.metaSize, 9.4),
    academicTitleHeight: Math.min(style.academicTitleHeight, 13),
  }
}

function bottomStackHeight(
  state: RenderState,
  style: ReportStyle,
  remarksSpan = false,
): number {
  return (
    style.summaryHeight +
    style.sectionGap +
    measureRemarksHeight(state, style, remarksSpan) +
    style.sectionGap +
    measureSignatureHeight(state, style) +
    style.sectionGap +
    measureGradingHeight(state, style)
  )
}

function academicTitleBlockHeight(style: ReportStyle): number {
  // The green plaque is drawn at the exact top of the academic section and the
  // first table row starts immediately below it. Measuring the real plaque
  // height prevents the heading from overlapping the pupil panel.
  return style.academicTitleHeight + 3
}

/** Top of the academic section, immediately below the pupil information panel. */
function academicSectionStart(state: RenderState, style: ReportStyle): number {
  return (
    pageStartY(state) +
    measureHeaderHeight(state, style) +
    measurePupilInformation(state, style).height +
    style.sectionGap
  )
}

/** First point of the academic table, below the heading and any weight note. */
function academicTableTop(state: RenderState, style: ReportStyle): number {
  return (
    academicSectionStart(state, style) +
    academicTitleBlockHeight(style) +
    style.titleGap +
    mixedWeightNoteHeight(state, style)
  )
}

/**
 * Second rung of the measured layout ladder. The bottom block keeps readable
 * panel sizes and 10pt remarks while the inter-section gaps tighten from the
 * comfortable profile. It is only selected when the comfortable profile cannot
 * fit even at its smallest table size.
 */
function compactStyle(style: ReportStyle): ReportStyle {
  return {
    ...style,
    sectionGap: 4,
    headerGap: 4,
    titleGap: 3,
    remarksMin: 26,
    remarkSize: 10,
    remarkLabelSize: 9.2,
    signatureHeight: 70,
    gradingSize: 11.5,
    gradingHeader: 15,
    gradingRow: 11,
    academicTitleHeight: Math.min(style.academicTitleHeight, 16),
    rowPadding: 1.4,
    tableLineGap: 0.2,
  }
}

/** Third rung: a dense but still legible single-page composition. */
function denseStyle(style: ReportStyle): ReportStyle {
  return {
    ...style,
    sectionGap: 4,
    headerGap: 4,
    titleGap: 3,
    summaryHeight: 28,
    remarksMin: 24,
    remarkSize: 9.5,
    remarkLabelSize: 9,
    signatureHeight: 64,
    gradingSize: 10.5,
    gradingHeader: 14,
    gradingRow: 10.2,
    sectionHeadingSize: Math.min(style.sectionHeadingSize, 12.5),
    academicTitleHeight: Math.min(style.academicTitleHeight, 15),
    rowPadding: 1,
    tableLineGap: 0,
  }
}

/**
 * Extreme rung: used when a 9+ subject report still needs more space than the
 * dense profile. The signature stays prominent (44pt image), remarks stay at
 * 9.5pt and every panel keeps its internal padding.
 */
function extremeStyle(style: ReportStyle): ReportStyle {
  return {
    ...style,
    sectionGap: 3.5,
    headerGap: 3.5,
    titleGap: 2.5,
    pupilNameSize: 12.5,
    pupilValueSize: 11,
    pupilLabelSize: 11,
    summaryHeight: 24,
    remarksMin: 22,
    remarkSize: 9.5,
    remarkLabelSize: 8.5,
    signatureHeight: 64,
    gradingSize: 10,
    gradingHeader: 12.5,
    gradingRow: 9.6,
    // The plaque shrinks with the profile, so the heading shrinks with it to
    // stay fully inside the green box instead of touching its gold border.
    sectionHeadingSize: Math.min(style.sectionHeadingSize, 11.5),
    academicTitleHeight: Math.min(style.academicTitleHeight, 14),
    rowPadding: 0.5,
    tableLineGap: 0,
  }
}

/**
 * Final rung, reserved for fifteen short subjects. Remarks never fall below
 * 9.5pt; only panel padding, pupil-field sizes, gaps, signature and grading
 * space are reduced, and the table header compresses to two lines. The
 * signature keeps its full prominence unless the subject count leaves no room
 * for it, in which case the caller passes a reduced height.
 */
function ultraStyle(style: ReportStyle, signatureHeight = 64): ReportStyle {
  return {
    ...style,
    sectionGap: 3,
    headerGap: 3,
    titleGap: 2,
    pupilNameSize: 12,
    pupilValueSize: 10.75,
    pupilLabelSize: 10.75,
    summaryHeight: 22,
    remarksMin: 22,
    remarkSize: 9.5,
    remarkLabelSize: 8.5,
    signatureHeight,
    gradingSize: 9.5,
    gradingHeader: 12.5,
    gradingRow: 9.4,
    sectionHeadingSize: Math.min(style.sectionHeadingSize, 11),
    academicTitleHeight: Math.min(style.academicTitleHeight, 13),
    rowPadding: 0.4,
    tableLineGap: 0,
  }
}

/**
 * Draft-only rung. An unreleased copy prints a review band above the school
 * header, which costs fourteen points of vertical space. The same panels are
 * kept, but the summary/remark padding, title plaque and row gaps tighten
 * slightly so a fifteen-subject draft still fits on one page with the same
 * table size as the released report.
 */
function draftStyle(style: ReportStyle): ReportStyle {
  return {
    ...ultraStyle(style, 48),
    sectionGap: 2,
    headerGap: 2,
    titleGap: 2,
    summaryHeight: 20,
    remarksMin: 20,
    gradingHeader: 11.5,
    gradingRow: 9,
    sectionHeadingSize: Math.min(style.sectionHeadingSize, 10.5),
    academicTitleHeight: Math.min(style.academicTitleHeight, 12),
  }
}

/**
 * Chooses the single-page composition before anything is drawn.
 *
 * The report always uses one continuous academic table with one header row and
 * every subject in its existing order. For each vertical profile the planner
 * finds the largest table size that fits, then scores that composition as
 * `tableSize - profilePenalty`. The penalties are measured in table points: a
 * 1pt table reduction is preferred to losing the prominent signature and the
 * panel breathing room of a roomier profile. This keeps the table as close to
 * the preferred reference typography as the page allows without ever trading
 * readable remarks or all of the signature space just to inflate the table.
 *
 * The result is always one page; if no readable composition fits, rendering
 * fails loudly rather than emitting a clipped or second page.
 */
function planChristmasLayout(
  state: RenderState,
  baseStyle: ReportStyle,
): ChristmasLayoutPlan {
  const comfortable = fitHeaderStyle(state, baseStyle)
  const profiles: Array<{ style: ReportStyle; penalty: number }> = [
    { style: comfortable, penalty: 0 },
    { style: compactStyle(comfortable), penalty: 0.5 },
    { style: denseStyle(comfortable), penalty: 1.2 },
    { style: extremeStyle(comfortable), penalty: 2 },
    { style: ultraStyle(comfortable), penalty: 2.6 },
    // Only the longest class lists trade the tall signature box for the last
    // point of table size. Everything else in this profile is unchanged.
    { style: ultraStyle(comfortable, 48), penalty: 4 },
  ]

  // Draft copies carry a review band at the top, so the tight bottom profiles
  // get an extra rung that keeps the same table size by trimming panel padding.
  if (!state.released) {
    profiles.push({ style: draftStyle(comfortable), penalty: 4.2 })
  }

  // A very long school name can make the identity block taller than the pupil
  // panel. Only then may the tightest profiles also compress the name and
  // plaque, so ordinary reports keep their full heading typography.
  if (
    comfortable.schoolNameSize < baseStyle.schoolNameSize &&
    comfortable.schoolNameSize <= 16
  ) {
    profiles.push(
      { style: compactHeaderStyle(extremeStyle(comfortable)), penalty: 2 },
      { style: compactHeaderStyle(ultraStyle(comfortable)), penalty: 2.6 },
      { style: compactHeaderStyle(ultraStyle(comfortable, 48)), penalty: 4 },
      ...(state.released
        ? []
        : [
            {
              style: compactHeaderStyle(draftStyle(comfortable)),
              penalty: 4.2,
            },
          ]),
    )
  }

  let best: ChristmasLayoutPlan | null = null
  let bestScore = Number.NEGATIVE_INFINITY

  for (const profile of profiles) {
    for (
      let size = Math.round(comfortable.tableSize * 10) / 10;
      size >= EXTREME_TABLE_FLOOR - 1e-9;
      size = Math.round((size - 0.2) * 10) / 10
    ) {
      const style = profile.style
      let fitted: ChristmasLayoutPlan | null = null

      // The teacher's remark spanning the full width is the more economical
      // arrangement for long text; both arrangements are measured.
      for (const remarksSpan of [false, true]) {
        const tableTop = academicTableTop(state, style)
        const bottom = bottomStackHeight(state, style, remarksSpan)

        for (const columns of TABLE_RATIO_VARIANTS) {
          const measured = measureAcademicTable(
            state,
            style,
            size,
            columns,
          )

          if (!measured.wordSafe || !measured.numericSafe) {
            continue
          }

          if (
            tableTop +
              measured.height +
              style.sectionGap +
              bottom <=
            GRADING_BOTTOM
          ) {
            fitted = { style, table: measured.layout, remarksSpan }
            break
          }
        }

        if (fitted) {
          break
        }
      }

      if (fitted) {
        const score = size - profile.penalty

        if (score > bestScore) {
          best = fitted
          bestScore = score
        }

        break
      }
    }
  }

  if (best) {
    return best
  }

  const fallbackTop = academicTableTop(state, comfortable)
  const fallback = measureAcademicTable(
    state,
    comfortable,
    EXTREME_TABLE_FLOOR,
    CHRISTMAS_ACADEMIC_COLUMNS,
  )

  throw new ReportLayoutOverflowError({
    subjectCount: state.snapshot.academic.subjects.length,
    requiredHeight:
      fallbackTop +
      fallback.height +
      comfortable.sectionGap +
      bottomStackHeight(state, comfortable, false) -
      pageStartY(state),
    availableHeight: GRADING_BOTTOM - pageStartY(state),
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

/**
 * Measured height of the stacked centre column: greeting, school name,
 * address, contact and the REPORT CARD plaque. The plaque lives inside this
 * stack (beside the taller photograph), so it does not add a separate
 * full-width band to the header.
 */
function centerColumnHeight(state: RenderState, style: ReportStyle): number {
  const { snapshot } = state
  const width = headerCenterWidth(style)
  let height = 0

  // The two greeting phrases share one right-aligned line: both remain fully
  // visible while the centre identity column stays compact.
  height += greetingHeight(state, style)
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
  const contact = schoolContact(snapshot)
  const combined = combinedAddressContact(state, style)

  if (combined) {
    height += textHeight(state, combined, 'regular', style.metaSize, width, 0.4)
  } else {
    if (address) {
      height += textHeight(state, address, 'regular', style.metaSize, width, 0.4)
    }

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
  }

  height += REPORT_PLAQUE_GAP + REPORT_PLAQUE_HEIGHT

  return height
}

function greetingLine(): string {
  return `${GREETING_LINE_1} ${GREETING_LINE_2}`
}

function greetingHeight(state: RenderState, style: ReportStyle): number {
  return Math.max(
    GREETING_MAIN_HEIGHT,
    textHeight(
      state,
      greetingLine(),
      'bold',
      GREETING_MAIN_SIZE,
      headerCenterWidth(style),
      0.3,
    ),
  )
}

/**
 * Address and contact share one centred line whenever the combined string fits
 * the centre column. Both values remain fully visible; the saved line is what
 * lets dense reports keep their 1.25x typography on one page.
 */
function combinedAddressContact(
  state: RenderState,
  style: ReportStyle,
): string | null {
  const address = schoolAddress(state.snapshot)
  const contact = schoolContact(state.snapshot)

  if (!address || !contact) {
    return null
  }

  const combined = `${address}  •  ${contact}`

  return textWidth(state, combined, 'regular', style.metaSize) <=
    headerCenterWidth(style)
    ? combined
    : null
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
      labelWidth: number
      inline: boolean
    }>
  >
  widths: number[]
  naturalHeights: number[]
  height: number
} {
  const { snapshot } = state
  // Wider first column lets the pupil name and the long admission-number
  // label sit on fewer lines; the balanced outer columns keep every date field
  // visible without increasing the panel height.
  const blockWidths = [
    CONTENT_WIDTH * 0.41,
    CONTENT_WIDTH * 0.29,
    CONTENT_WIDTH * 0.3,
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
      const labelWidth = textWidth(
        state,
        label,
        'bold',
        style.pupilLabelSize,
      )
      const availableValueWidth = width - labelWidth - 4
      const inline =
        availableValueWidth > 18 &&
        textWidth(state, value, 'bold', valueSize) <= availableValueWidth
      const valueHeight = textHeight(
        state,
        value,
        'bold',
        valueSize,
        inline ? availableValueWidth : width,
        0.4,
      )
      const prominence = isName ? 1.5 : 0
      const height = inline
        ? Math.max(labelHeight, valueHeight) + 0.8 + prominence
        : labelHeight + valueHeight + 1 + prominence

      return {
        label,
        value,
        labelHeight,
        valueHeight,
        height,
        prominence,
        valueSize,
        labelWidth,
        inline,
      }
    })
  })

  const naturalHeights = measured.map((rows) =>
    rows.reduce((sum, row) => sum + row.height, 0),
  )
  // Two points of measured breathing room below the tallest column keep the
  // CLASS value and every other field fully inside the panel, even when the
  // name, admission number and class wrap to several lines.
  const height = Math.max(style.pupilInfoMin, ...naturalHeights) + 2

  return { blocks: measured, widths: blockWidths, naturalHeights, height }
}

const TABLE_HEADINGS: Record<AcademicColumnKey, string> = {
  subject: 'SUBJECT',
  classScore: 'CLASS SCORE',
  examScore: 'EXAMS SCORE',
  totalScore: 'TOTAL SCORE',
  grade: 'GRADE',
  remark: 'REMARK',
}

const NUMERIC_COLUMN_KEYS: AcademicColumnKey[] = [
  'classScore',
  'examScore',
  'totalScore',
  'grade',
]

function tableColumnWidth(
  columns: readonly AcademicColumn[],
  key: AcademicColumnKey,
): number {
  const column = columns.find((item) => item.key === key)
  return CONTENT_WIDTH * (column?.widthRatio ?? 0.14)
}

function tableHeaderCells(
  state: RenderState,
  columns: readonly AcademicColumn[],
): Array<{
  key: AcademicColumnKey
  label: string
  sublabel: string | null
}> {
  const weights = state.snapshot.academic.mixedSubjectWeights
    ? { sba: 'SBA', exam: 'EXAM' }
    : {
        sba: state.snapshot.academic.sbaWeight,
        exam: state.snapshot.academic.examWeight,
      }
  const percent = (value: string) =>
    value.includes('%') ? value : `${value}%`
  const sublabels: Partial<Record<AcademicColumnKey, string>> = {
    classScore: `(${percent(weights.sba)})`,
    examScore: `(${percent(weights.exam)})`,
    totalScore: '(100%)',
  }

  return columns.map((column) => ({
    key: column.key,
    label: TABLE_HEADINGS[column.key],
    sublabel: sublabels[column.key] ?? null,
  }))
}

function measureTableHeaderHeight(
  state: RenderState,
  headerSize: number,
  columns: readonly AcademicColumn[],
  lineGap: number,
): number {
  const height = tableHeaderCells(state, columns).reduce(
    (tallest, cell) => {
      const width = tableColumnWidth(columns, cell.key) - 4
      const labelHeight = textHeight(
        state,
        cell.label,
        'bold',
        headerSize,
        width,
        lineGap,
      )
      const sublabelHeight = cell.sublabel
        ? 1 + textHeight(state, cell.sublabel, 'bold', headerSize, width, lineGap)
        : 0

      return Math.max(tallest, labelHeight + sublabelHeight)
    },
    0,
  )

  return Math.max(22, height + 4)
}

function measureAcademicRowHeight(
  state: RenderState,
  layout: AcademicTableLayout,
  row: Record<AcademicColumnKey, string>,
): number {
  const textHeights = layout.columns.map((column) => {
    const numeric =
      column.key !== 'subject' && column.key !== 'remark'
    const size = numeric ? layout.numericSize : layout.size

    return textHeight(
      state,
      row[column.key],
      'bold',
      size,
      tableColumnWidth(layout.columns, column.key) - 5,
      layout.lineGap,
    )
  })

  return Math.max(...textHeights) + layout.rowPadding * 2
}

/**
 * Measures the one continuous academic table. Word-safe wrapping is allowed for
 * subject names and remarks; numeric tokens are checked separately so scores
 * and ordinals such as 1st, 10th and 21st never break across lines.
 */
function measureAcademicTable(
  state: RenderState,
  style: ReportStyle,
  requestedSize: number,
  columns: readonly AcademicColumn[],
): {
  layout: AcademicTableLayout
  height: number
  wordSafe: boolean
  numericSafe: boolean
} {
  const values = state.snapshot.academic.subjects.map((subject) =>
    academicRowValues(state.snapshot, subject),
  )
  const subjectWidth = tableColumnWidth(columns, 'subject') - 5
  const remarkWidth = tableColumnWidth(columns, 'remark') - 5

  const wordsFit = (
    texts: string[],
    width: number,
    size: number,
  ): boolean =>
    texts.every((text) =>
      text
        .split(/\s+/)
        .filter(Boolean)
        .every((word) => textWidth(state, word, 'bold', size) <= width),
    )

  const wordSafe =
    wordsFit(
      state.snapshot.academic.subjects.map((subject) => subject.name),
      subjectWidth,
      requestedSize,
    ) &&
    wordsFit(
      values.map((row) => row.remark),
      remarkWidth,
      requestedSize,
    )

  const numericFits = (size: number): boolean =>
    NUMERIC_COLUMN_KEYS.every((key) => {
      const width = tableColumnWidth(columns, key) - 5

      return values.every(
        (row) => textWidth(state, row[key], 'bold', size) <= width,
      )
    })

  let numericSize = requestedSize

  while (numericSize > NUMERIC_TABLE_FLOOR && !numericFits(numericSize)) {
    numericSize = Math.round((numericSize - 0.2) * 10) / 10
  }

  const numericSafe = numericFits(numericSize)
  const headerSize = Math.max(
    9,
    Math.min(style.tableHeaderSize, requestedSize),
  )
  const rowPadding = Math.max(
    0.4,
    Math.min(
      style.rowPadding,
      requestedSize < 10 ? requestedSize * 0.06 : style.rowPadding,
    ),
  )
  const layout: AcademicTableLayout = {
    size: requestedSize,
    numericSize,
    headerSize,
    rowPadding,
    lineGap: style.tableLineGap,
    headerHeight: measureTableHeaderHeight(
      state,
      headerSize,
      columns,
      style.tableLineGap,
    ),
    columns,
  }
  const rowsHeight = values.reduce(
    (sum, row) => sum + measureAcademicRowHeight(state, layout, row),
    0,
  )

  return {
    layout,
    height: layout.headerHeight + rowsHeight,
    wordSafe,
    numericSafe,
  }
}

function textWidth(
  state: RenderState,
  value: string,
  weight: 'regular' | 'bold',
  size: number,
): number {
  return state.doc
    .font(weight === 'bold' ? state.fontBold : state.fontRegular)
    .fontSize(size)
    .widthOfString(value)
}

function measureRemarksHeight(
  state: RenderState,
  style: ReportStyle,
  span = false,
): number {
  const teacher = safeText(state.snapshot.remarks.teacher)
  const attitude = safeText(state.snapshot.remarks.attitude)
  const interest = safeText(state.snapshot.remarks.interest)
  const conduct = safeText(state.snapshot.remarks.conduct)

  if (span) {
    // Teacher's remark across the full content width, then the three short
    // remarks side by side beneath it.
    const teacherHeight = textHeight(
      state,
      teacher,
      'regular',
      style.remarkSize,
      CONTENT_WIDTH - 8,
      0.6,
    )
    const threeWidth = (CONTENT_WIDTH - REMARK_GAP * 2) / 3 - 8
    const threeHeight = Math.max(
      textHeight(state, attitude, 'regular', style.remarkSize, threeWidth, 0.6),
      textHeight(state, interest, 'regular', style.remarkSize, threeWidth, 0.6),
      textHeight(state, conduct, 'regular', style.remarkSize, threeWidth, 0.6),
    )

    return (
      Math.max(style.remarksMin, teacherHeight + REMARK_VALUE_TOP + REMARK_VALUE_BOTTOM) +
      Math.max(style.remarksMin, threeHeight + REMARK_VALUE_TOP + REMARK_VALUE_BOTTOM) +
      4
    )
  }

  const width = (CONTENT_WIDTH - REMARK_GAP) / 2 - 8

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

const SIGNATURE_IMAGE_WIDTH = 360
const SIGNATURE_IMAGE_HEIGHT = 60
const SIGNATURE_NAME_SIZE = 15
const SIGNATURE_DESIGNATION_SIZE = 11
const SIGNATURE_CAPTION_SIZE = 11.5

function signatureLineOffset(style: ReportStyle): number {
  return Math.max(12, style.signatureHeight - 16)
}

function measureSignatureHeight(
  state: RenderState,
  style: ReportStyle,
): number {
  const printedName = safeText(state.snapshot.document.signatureName ?? null)
  const designation = safeText(
    state.snapshot.document.signatureDesignation ?? null,
  )
  const textTop = signatureLineOffset(style) + 4
  const nameSize = SIGNATURE_NAME_SIZE
  const designationSize = SIGNATURE_DESIGNATION_SIZE
  const captionSize = SIGNATURE_CAPTION_SIZE

  if (printedName || designation) {
    const nameHeight = printedName
      ? textHeight(state, printedName, 'bold', nameSize, SIGNATURE_IMAGE_WIDTH, 0.3)
      : 0
    const designationHeight = textHeight(
      state,
      designation || 'School Administrator',
      'regular',
      designationSize,
      SIGNATURE_IMAGE_WIDTH,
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
    SIGNATURE_IMAGE_WIDTH,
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
 * Returns the authoritative Christmas one-page plan plus typography. The
 * browser preview renders the same table mode, panel split and metrics, so the
 * live preview and the PDF never disagree about the page count.
 */
export function christmasPreviewPlan(
  snapshot: ReportSnapshot,
  released = true,
): {
  metrics: ReportPresentationMetrics
  table: AcademicTableLayout
  remarksSpan: boolean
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
    const layout = planChristmasLayout(state, REPORT_STYLE)

    return {
      metrics: { ...layout.style },
      table: layout.table,
      remarksSpan: layout.remarksSpan,
      pages: [
        {
          rowIndices: snapshot.academic.subjects.map((_, index) => index),
          first: true,
          continuationHeader: false,
          showBottom: true,
        },
      ],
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
  const greeting = greetingHeight(state, style)
  doc
    .fillColor(COLORS.red)
    .font(state.fontBold)
    .fontSize(GREETING_MAIN_SIZE)
    .text(greetingLine(), centerX, y, {
      width: centerWidth,
      align: 'right',
      height: greeting,
      lineBreak: false,
      ellipsis: true,
      characterSpacing: 0.2,
    })
  y += greeting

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
  const contact = schoolContact(snapshot)
  const combined = combinedAddressContact(state, style)

  if (combined) {
    const combinedHeight = textHeight(
      state,
      combined,
      'regular',
      style.metaSize,
      centerWidth,
      0.4,
    )

    doc
      .fillColor(COLORS.navy)
      .font(state.fontRegular)
      .fontSize(style.metaSize)
      .text(combined, centerX, y, {
        width: centerWidth,
        align: 'center',
        height: combinedHeight + 1,
        lineGap: 0.4,
      })
    y += combinedHeight
  } else {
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
  }

  // REPORT CARD plaque sits under the school identity and beside the
  // photograph, exactly where the reference places it.
  y += REPORT_PLAQUE_GAP
  drawPlaqueFlourish(doc, centerX, y, centerWidth, REPORT_PLAQUE_HEIGHT)
  drawPlaque(doc, centerX, y, centerWidth, REPORT_PLAQUE_HEIGHT, 'red')
  doc.fillColor(COLORS.white).font(state.fontBold).fontSize(REPORT_TITLE_SIZE)
  // Centre the real line box inside the plaque so the capital-only label has
  // equal space above and below. This is derived from font metrics, not a
  // hand-tuned baseline offset.
  const titleLineHeight = doc.currentLineHeight()
  doc.text(
    REPORT_CARD_TITLE,
    centerX,
    y + (REPORT_PLAQUE_HEIGHT - titleLineHeight) / 2,
    {
      width: centerWidth,
      align: 'center',
      height: titleLineHeight + 1,
      lineBreak: false,
      characterSpacing: 1.4,
    },
  )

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
    // Clean silhouette placeholder â€” never another pupil's photograph.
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
        .text(
          row.label,
          blockX + 4,
          labelY,
          row.inline
            ? {
                width: row.labelWidth + 2,
                height: rowHeight,
                lineBreak: false,
                ellipsis: true,
              }
            : {
                width: blockWidth - 8,
                height: row.labelHeight + 1,
                lineGap: 0.4,
              },
        )
      doc
        .font(state.fontBold)
        .fontSize(row.valueSize)
        .fillColor(COLORS.ink)
        .text(
          row.value,
          row.inline ? blockX + 4 + row.labelWidth + 4 : blockX + 4,
          row.inline ? labelY : labelY + row.labelHeight + 1,
          {
            width: row.inline
              ? blockWidth - 8 - row.labelWidth - 4
              : blockWidth - 8,
            height: row.inline ? rowHeight : row.valueHeight + 1,
            lineGap: 0.4,
          },
        )

      rowY += rowHeight
    })

    blockX += blockWidth
  })

  return y + height + style.sectionGap
}

function academicColumnX(
  columns: readonly AcademicColumn[],
  key: AcademicColumnKey,
): number {
  let x = LEFT

  for (const column of columns) {
    if (column.key === key) {
      return x
    }

    x += tableColumnWidth(columns, column.key)
  }

  return x
}

function drawAcademicTable(
  state: RenderState,
  startY: number,
  style: ReportStyle,
  layout: AcademicTableLayout,
): number {
  const { doc, snapshot } = state
  let y = startY

  const plaqueInset = Math.min(40, CONTENT_WIDTH * 0.08)
  const plaqueHeight = academicTitleBlockHeight(style)
  drawPlaque(
    doc,
    LEFT + plaqueInset,
    y,
    CONTENT_WIDTH - plaqueInset * 2,
    plaqueHeight,
    'green',
  )
  doc
    .font(state.fontBold)
    .fontSize(style.sectionHeadingSize)
    .fillColor(COLORS.white)
  const headingLineHeight = doc.currentLineHeight()
  doc.text(
    'ACADEMIC PERFORMANCE',
    LEFT + plaqueInset,
    y + (plaqueHeight - headingLineHeight) / 2,
    {
      width: CONTENT_WIDTH - plaqueInset * 2,
      align: 'center',
      height: headingLineHeight + 1,
      lineBreak: false,
      ellipsis: true,
      characterSpacing: 0.5,
    },
  )
  y += plaqueHeight
  y += style.titleGap

  y = drawMixedWeightNote(state, y, style)
  y = drawAcademicColumnHeader(state, y, layout)

  snapshot.academic.subjects.forEach((subject, index) => {
    const rowHeight = measureAcademicRowHeight(
      state,
      layout,
      academicRowValues(snapshot, subject),
    )
    y = drawAcademicRow(state, y, subject, index, rowHeight, layout)
  })

  return y + style.sectionGap
}

function drawMixedWeightNote(
  state: RenderState,
  startY: number,
  style: ReportStyle,
): number {
  if (!state.snapshot.academic.mixedSubjectWeights) {
    return startY
  }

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

  state.doc
    .font(state.fontBold)
    .fontSize(style.metaSize)
    .fillColor(COLORS.muted)
    .text(note, LEFT + 3, startY + 1, {
      width: CONTENT_WIDTH - 6,
      height: noteHeight + 1,
    })

  return startY + noteHeight + 2
}

function drawAcademicColumnHeader(
  state: RenderState,
  startY: number,
  layout: AcademicTableLayout,
): number {
  const { doc } = state
  const height = layout.headerHeight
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

  for (const [index, cell] of tableHeaderCells(state, layout.columns).entries()) {
    const x = academicColumnX(layout.columns, cell.key)
    const width = tableColumnWidth(layout.columns, cell.key)
    const align =
      cell.key === 'subject' || cell.key === 'remark' ? 'left' : 'center'

    if (index > 0) {
      doc.save()
      doc.strokeColor(COLORS.darkGreen).lineWidth(0.5)
      doc.moveTo(x, y).lineTo(x, y + height).stroke()
      doc.restore()
    }

    const labelHeight = textHeight(
      state,
      cell.label,
      'bold',
      layout.headerSize,
      width - 4,
      layout.lineGap,
    )

    doc
      .font(state.fontBold)
      .fontSize(layout.headerSize)
      .fillColor(COLORS.ink)
      .text(cell.label, x + 2, y + 3.5, {
        width: width - 4,
        align,
        lineGap: layout.lineGap,
      })

    if (cell.sublabel) {
      doc
        .font(state.fontBold)
        .fontSize(layout.headerSize)
        .fillColor(COLORS.darkGreen)
        .text(cell.sublabel, x + 2, y + 3.5 + labelHeight + 1, {
          width: width - 4,
          height: layout.headerSize + 2,
          align,
          lineBreak: false,
          ellipsis: true,
        })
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
  layout: AcademicTableLayout,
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

  for (const column of layout.columns) {
    if (column.key === 'subject') {
      continue
    }

    const x = academicColumnX(layout.columns, column.key)
    doc.moveTo(x, y).lineTo(x, y + height).stroke()
  }
  doc.restore()

  const values = academicRowValues(snapshot, subject)

  for (const column of layout.columns) {
    const x = academicColumnX(layout.columns, column.key)
    const width = tableColumnWidth(layout.columns, column.key)
    const numeric = NUMERIC_COLUMN_KEYS.includes(column.key)
    const align =
      column.key === 'subject' || column.key === 'remark' ? 'left' : 'center'

    doc
      .font(state.fontBold)
      .fontSize(numeric ? layout.numericSize : layout.size)
      .fillColor(COLORS.ink)
      .text(values[column.key], x + (numeric ? 1 : 2.5), y + layout.rowPadding + layout.lineGap, {
        width: width - (numeric ? 2 : 5),
        align,
        lineGap: layout.lineGap,
        lineBreak: !numeric,
        ellipsis: numeric,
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
  // Full-height panels use the 9.5pt summary heading; the 20pt dense panel
  // keeps 8.5pt so the heading still fits above its value on one page.
  const labelSize = style.summaryHeight >= 28 ? 9.5 : 8.5
  // Never let the navy title bar collapse below the label it holds; at the
  // tight bottom profile the summary panel is only 20pt tall, so deriving the
  // bar from the label keeps AGGREGATE/AVERAGE fully visible instead of
  // clipping their ascenders.
  const headerHeight = Math.max(labelSize + 0.6, Math.min(14, height * 0.42))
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
      14,
      Math.max(9.5, (height - headerHeight - 1.2) * 0.9),
    )
    const bodyTop = y + 1.2 + headerHeight
    const bodyHeight = Math.max(valueSize + 0.5, height - 1.2 - headerHeight)
    const valueTop = bodyTop + Math.max(0, (bodyHeight - valueSize) / 2)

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
  span = false,
): number {
  const { doc, snapshot } = state
  const boxes: Array<{ label: string; value: string }> = [
    { label: "TEACHER'S REMARKS", value: safeText(snapshot.remarks.teacher) },
    { label: 'ATTITUDE', value: safeText(snapshot.remarks.attitude) },
    { label: 'INTEREST', value: safeText(snapshot.remarks.interest) },
    { label: 'CONDUCT', value: safeText(snapshot.remarks.conduct) },
  ]

  const paint = (
    box: { label: string; value: string },
    x: number,
    y: number,
    width: number,
    height: number,
  ) => {
    doc.save()
    doc.rect(x, y, width, height).fillColor(COLORS.cream).fill()
    doc.strokeColor(COLORS.gold).lineWidth(1)
    doc.rect(x, y, width, height).stroke()
    doc.strokeColor(COLORS.darkGreen).lineWidth(0.4)
    doc.rect(x + 1.2, y + 1.2, width - 2.4, height - 2.4).stroke()
    // Navy heading bar with a fine gold edge, as in the reference.
    doc
      .roundedRect(x + 4, y + 1, width - 8, 12.5, 3)
      .fillColor(COLORS.navy)
      .fill()
    doc
      .roundedRect(x + 4, y + 1, width - 8, 12.5, 3)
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
  }

  if (span) {
    const teacher = boxes[0]!
    const teacherHeight = Math.max(
      style.remarksMin,
      textHeight(
        state,
        teacher.value,
        'regular',
        style.remarkSize,
        CONTENT_WIDTH - 8,
        0.6,
      ) +
        REMARK_VALUE_TOP +
        REMARK_VALUE_BOTTOM,
    )
    const threeWidth = (CONTENT_WIDTH - REMARK_GAP * 2) / 3
    const threeHeight = Math.max(
      style.remarksMin,
      Math.max(
        ...boxes.slice(1).map((box) =>
          textHeight(
            state,
            box.value,
            'regular',
            style.remarkSize,
            threeWidth - 8,
            0.6,
          ),
        ),
      ) +
        REMARK_VALUE_TOP +
        REMARK_VALUE_BOTTOM,
    )

    paint(teacher, LEFT, startY, CONTENT_WIDTH, teacherHeight)
    boxes.slice(1).forEach((box, index) => {
      paint(
        box,
        LEFT + index * (threeWidth + REMARK_GAP),
        startY + teacherHeight + 4,
        threeWidth,
        threeHeight,
      )
    })

    return startY + teacherHeight + threeHeight + 4 + style.sectionGap
  }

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
        0.6,
      ),
      textHeight(
        state,
        safeText(snapshot.remarks.attitude),
        'regular',
        style.remarkSize,
        width - 8,
        0.6,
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
        0.6,
      ),
      textHeight(
        state,
        safeText(snapshot.remarks.conduct),
        'regular',
        style.remarkSize,
        width - 8,
        0.6,
      ),
    ) +
      REMARK_VALUE_TOP +
      REMARK_VALUE_BOTTOM,
  )

  boxes.forEach((box, index) => {
    const column = index % 2
    const row = Math.floor(index / 2)
    const x = LEFT + column * (width + REMARK_GAP)
    const y = row === 0 ? startY : startY + rowOneHeight + 4
    const height = row === 0 ? rowOneHeight : rowTwoHeight

    paint(box, x, y, width, height)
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
  const lineWidth = Math.min(500, CONTENT_WIDTH - 20)
  const lineX = PAGE.width / 2 - lineWidth / 2
  const lineY = y + signatureLineOffset(style)
  const nameSize = SIGNATURE_NAME_SIZE
  const designationSize = SIGNATURE_DESIGNATION_SIZE
  const captionSize = SIGNATURE_CAPTION_SIZE

  if (assets.signature) {
    // The uploaded signature keeps its aspect ratio inside a prominent
    // transparent box. It is centred above the line and never stretched. The
    // box shrinks with the active profile so the image can never cross the rule.
    const imageHeight = Math.min(
      SIGNATURE_IMAGE_HEIGHT,
      Math.max(20, signatureLineOffset(style) - 4),
    )
    drawCenteredImage(
      state,
      assets.signature,
      PAGE.width / 2 - SIGNATURE_IMAGE_WIDTH / 2,
      y + 3,
      SIGNATURE_IMAGE_WIDTH,
      imageHeight,
    )
  }

  doc.save()
  doc.strokeColor('#111827').lineWidth(1.4)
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
