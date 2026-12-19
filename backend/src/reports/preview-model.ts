/**
 * Browser report-preview model.
 *
 * The PDF renderers stay the source of truth for the printed report. This module
 * maps the immutable snapshot into a semantic presentation model and attaches
 * the exact typography/spacing metrics selected by the PDF layout planner for
 * the same snapshot. The web preview therefore shows the same content, in the
 * same order, with the same template composition and the same compaction for
 * long reports instead of maintaining a second, drifting copy of report data.
 *
 * It is deliberately free of Express and storage access so it can be unit
 * tested against the real snapshot fixtures. The service supplies the asset
 * availability flags and routes serve the private bytes.
 */

import {
  ACADEMIC_COLUMNS,
  A4_PORTRAIT,
  CHRISTMAS_ACADEMIC_COLUMNS,
  SUMMARY_CELLS,
  type AcademicColumnKey,
} from './layout.js'
import {
  GREETING_LINE_1,
  GREETING_LINE_2,
  GRADING_HEADING,
  REPORT_CARD_TITLE,
  academicRowValues,
  display,
  footerText,
  formatDate,
  gradingBandLabel,
  gradingRowsFor,
  reportHeading,
  safeText,
  schoolAddress,
  schoolContact,
  summaryValues,
} from './display.js'
import {
  christmasPageDecorations,
  christmasPhotoHat,
} from './christmas.js'
import type { ReportPresentationMetrics, ReportTemplate } from './pdf-shared.js'
import type { ReportSnapshot } from './snapshot.js'
import {
  CHRISTMAS_FLOW_BOTTOM_PT,
  CHRISTMAS_GRADING_LAYOUT,
  christmasGradingPreviewRows,
  christmasPreviewPlan,
} from './pdf-christmas.js'
import { standardPresentationMetrics } from './pdf-standard.js'

export const CHRISTMAS_FIGURE_KEYS = [
  'garlandTop',
  'garlandBottom',
  'garlandLeft',
  'garlandRight',
  'bow',
  'bells',
  'santa',
  'giftsLeft',
  'giftsRight',
  'santaHat',
] as const

export type ChristmasFigureKey = (typeof CHRISTMAS_FIGURE_KEYS)[number]

export const PAGE_LEFT_PT = 36
export const PAGE_RIGHT_PT = A4_PORTRAIT.width - 36
export const PAGE_TOP_PT = 73
export const PAGE_BOTTOM_PT = 714
export const CONTENT_WIDTH_PT = PAGE_RIGHT_PT - PAGE_LEFT_PT
export const HEADER_COLUMN_GAP_PT = 14

export interface ReportPreviewInfoRow {
  label: string
  value: string
  /** The pupil-name row is emphasised exactly as in the PDFs. */
  emphasis: boolean
}

export interface ReportPreviewColumn {
  key: AcademicColumnKey
  label: string
  sublabel: string | null
  align: 'left' | 'center'
  widthRatio: number
}

export interface ReportPreviewRemark {
  label: string
  value: string
}

export interface ReportPreviewGradingBand {
  label: string
  remark: string
}

export interface ReportPreviewDecoration {
  key: ChristmasFigureKey
  xPt: number
  yPt: number
  widthPt: number
  heightPt: number
}

export interface ReportPreviewFigurePlacement {
  key: ChristmasFigureKey
  xPt: number
  yPt: number
  widthPt: number
  heightPt: number
  rotationDeg: number
}

export interface ReportPreviewTheme {
  ink: string
  border: string
  muted: string
  white: string
  photoFill: string
  photoLine: string
  navy: string
  green: string
  darkGreen: string
  paleGreen: string
  cream: string
  gold: string
  red: string
}

export interface ReportPreviewPagePlan {
  /** Indices into `academic.rows` rendered on this page. */
  rowIndices: number[]
  first: boolean
  continuationHeader: boolean
  showBottom: boolean
}

/**
 * Academic table composition chosen by the PDF planner. One continuous table
 * with one header row; `size` drives subject/remark text and `numericSize`
 * keeps scores and ordinals on a single line.
 */
export interface ReportPreviewAcademicLayout {
  size: number
  numericSize: number
  headerSize: number
  rowPadding: number
  lineGap: number
  headerHeight: number
  columns: Array<{ key: AcademicColumnKey; widthRatio: number }>
}

export interface ReportPreviewData {
  template: ReportTemplate
  /** Christmas only: teacher remark spans the full width, three remarks below. */
  remarksSpan: boolean
  page: {
    widthPt: number
    heightPt: number
    leftPt: number
    rightPt: number
    topPt: number
    bottomPt: number
    /** Bottom of the full-width flow area, clear of the Santa illustration. */
    flowBottomPt: number
    contentWidthPt: number
    releasedTopPt: number
  }
  metrics: ReportPresentationMetrics
  theme: ReportPreviewTheme
  released: boolean
  draftLabel: string
  fileNameHint: string
  header: {
    schoolName: string
    address: string
    contact: string
    /** Christmas-only festive greeting. */
    greeting: string[] | null
    /** Christmas-only REPORT CARD plaque. */
    plaqueTitle: string | null
    /** Ordinary template heading: "<TERM> REPORT CARD". */
    heading: string | null
    logoWidthPt: number
    logoHeightPt: number
    photoWidthPt: number
    photoHeightPt: number
    columnGapPt: number
  }
  assets: {
    schoolLogo: boolean
    pupilPhoto: boolean
    signature: boolean
    logoPlaceholderLabel: string
    photoPlaceholderLabel: string
  }
  infoBlocks: ReportPreviewInfoRow[][]
  academic: {
    mixedSubjectWeights: boolean
    note: string | null
    columns: ReportPreviewColumn[]
    rows: Array<Record<AcademicColumnKey, string>>
    layout: ReportPreviewAcademicLayout
  }
  summary: Array<{ label: string; value: string }>
  remarks: ReportPreviewRemark[]
  signature: {
    /** Christmas prints a fixed label; the ordinary report does not. */
    label: string | null
    name: string | null
    designation: string | null
    caption: string | null
  }
  grading: {
    heading: string
    rows: ReportPreviewGradingBand[][]
    /** Width of the legend panel in points. The Christmas layout reserves the
     * bottom-right corner for Santa; the standard layout keeps full width. */
    widthPt: number
    /** Padding between the legend and the bottom content boundary. */
    bottomInsetPt: number
  }
  footer: string
  decorations: ReportPreviewDecoration[]
  figureAvailability: Record<ChristmasFigureKey, boolean>
  photoHat: ReportPreviewFigurePlacement | null
  /** Page-by-page row split and bottom-section placement. */
  pages: ReportPreviewPagePlan[]
}

const CHRISTMAS_THEME: ReportPreviewTheme = {
  ink: '#111827',
  border: '#1d3557',
  muted: '#374151',
  white: '#ffffff',
  photoFill: '#eaf4f4',
  photoLine: '#94a3b8',
  navy: '#1d3557',
  green: '#2d6a4f',
  darkGreen: '#1b4332',
  paleGreen: '#d8f3dc',
  cream: '#fdf6e3',
  gold: '#eab308',
  red: '#c1121f',
}

const STANDARD_THEME: ReportPreviewTheme = {
  ink: '#111827',
  border: '#1f2937',
  muted: '#374151',
  white: '#ffffff',
  photoFill: '#f3f4f6',
  photoLine: '#9ca3af',
  navy: '#1f2937',
  green: '#1f2937',
  darkGreen: '#1f2937',
  paleGreen: '#ffffff',
  cream: '#ffffff',
  gold: '#9ca3af',
  red: '#9b1c1c',
}

function percent(value: string | null): string {
  if (value === null || value === '') {
    return 'N/A'
  }

  return value.includes('%') ? value : `${value}%`
}

function academicColumns(
  snapshot: ReportSnapshot,
  template: ReportTemplate,
): ReportPreviewColumn[] {
  const columns =
    template === 'christmas' ? CHRISTMAS_ACADEMIC_COLUMNS : ACADEMIC_COLUMNS
  const weights = snapshot.academic.mixedSubjectWeights
    ? { sba: 'SBA', exam: 'EXAM' }
    : {
        sba: percent(snapshot.academic.sbaWeight),
        exam: percent(snapshot.academic.examWeight),
      }
  const sublabels: Partial<Record<AcademicColumnKey, string>> = {
    classScore: `(${weights.sba})`,
    examScore: `(${weights.exam})`,
    totalScore: '(100%)',
  }

  return columns.map((column) => ({
    key: column.key,
    label: column.label,
    sublabel: sublabels[column.key] ?? null,
    align:
      column.key === 'subject' || column.key === 'remark' ? 'left' : 'center',
    widthRatio: column.widthRatio,
  }))
}

function decorationsFor(
  template: ReportTemplate,
  photoWidthPt: number,
): {
  decorations: ReportPreviewDecoration[]
  photoHat: ReportPreviewFigurePlacement | null
} {
  if (template !== 'christmas') {
    return { decorations: [], photoHat: null }
  }

  const { width, height } = A4_PORTRAIT
  const decorations: ReportPreviewDecoration[] = christmasPageDecorations(
    width,
    height,
  )
  const hat = christmasPhotoHat(photoWidthPt)

  return {
    decorations,
    photoHat: {
      key: 'santaHat',
      xPt: hat.xPt,
      yPt: hat.yPt,
      widthPt: hat.widthPt,
      heightPt: hat.heightPt,
      rotationDeg: hat.rotationDeg,
    },
  }
}

export interface BuildReportPreviewInput {
  snapshot: ReportSnapshot
  template: ReportTemplate
  /** Figure availability from the prepared asset loader. */
  figureAvailability?: Partial<Record<ChristmasFigureKey, boolean>>
  /** Which private images the service could read from storage. */
  assetAvailability?: {
    schoolLogo: boolean
    pupilPhoto: boolean
    signature: boolean
  }
  fileNameHint?: string
}

/**
 * Builds the semantic preview model. Never invents data: every value comes from
 * the same snapshot the PDF renders, with unavailable values shown as N/A.
 */
export function buildReportPreview({
  snapshot,
  template,
  figureAvailability,
  assetAvailability,
  fileNameHint,
}: BuildReportPreviewInput): ReportPreviewData {
  const christmasPlan =
    template === 'christmas' ? christmasPreviewPlan(snapshot, true) : null
  const metrics = christmasPlan
    ? christmasPlan.metrics
    : standardPresentationMetrics(snapshot, true)
  const christmas = template === 'christmas'
  const { decorations, photoHat } = decorationsFor(
    template,
    metrics.photoWidth,
  )

  const infoBlocks: ReportPreviewInfoRow[][] = [
    [
      {
        label: 'PUPIL NAME',
        value: display(snapshot.pupil.fullName),
        emphasis: true,
      },
      {
        label: 'INDEX / ADMISSION NUMBER',
        value: display(snapshot.pupil.admissionNumber),
        emphasis: false,
      },
      { label: 'CLASS', value: display(snapshot.class.name), emphasis: false },
    ],
    [
      {
        label: 'ACADEMIC YEAR',
        value: display(snapshot.academicYear.name),
        emphasis: false,
      },
      { label: 'TERM', value: display(snapshot.academicTerm.name), emphasis: false },
      {
        label: 'CLASS POSITION',
        value: display(snapshot.document.classPositionDisplay),
        emphasis: false,
      },
    ],
    [
      {
        label: 'NUMBER ON ROLL',
        value: display(snapshot.document.numberOnRoll),
        emphasis: false,
      },
      {
        label: 'CLOSING DATE',
        value: formatDate(snapshot.document.closingDate),
        emphasis: false,
      },
      {
        label: 'REOPENING DATE',
        value: formatDate(snapshot.document.reopeningDate),
        emphasis: false,
      },
    ],
  ]

  const values = summaryValues(snapshot)
  const printedName = safeText(snapshot.document.signatureName ?? null)
  const designation = safeText(snapshot.document.signatureDesignation ?? null)
  const caption = safeText(snapshot.document.headteacherLabel ?? null)

  const availability = {} as Record<ChristmasFigureKey, boolean>

  for (const key of CHRISTMAS_FIGURE_KEYS) {
    availability[key] = figureAvailability?.[key] === true
  }

  const academicRows = snapshot.academic.subjects.map((subject) =>
    academicRowValues(snapshot, subject),
  )
  const pages = christmasPlan
    ? christmasPlan.pages
    : [
        {
          rowIndices: academicRows.map((_, index) => index),
          first: true,
          continuationHeader: false,
          showBottom: true,
        },
      ]
  const previewColumns = academicColumns(snapshot, template)
  const table = christmasPlan?.table ?? null
  const academicLayout: ReportPreviewAcademicLayout = {
    size: table?.size ?? metrics.tableSize,
    numericSize: table?.numericSize ?? metrics.tableSize,
    headerSize: table?.headerSize ?? metrics.tableHeaderSize,
    rowPadding: table?.rowPadding ?? metrics.rowPadding,
    lineGap: table?.lineGap ?? 0,
    headerHeight: table?.headerHeight ?? 0,
    columns: (table?.columns ?? previewColumns).map((column) => ({
      key: column.key,
      widthRatio: column.widthRatio,
    })),
  }

  return {
    template,
    remarksSpan: christmasPlan?.remarksSpan ?? false,
    page: {
      widthPt: A4_PORTRAIT.width,
      heightPt: A4_PORTRAIT.height,
      leftPt: PAGE_LEFT_PT,
      rightPt: PAGE_RIGHT_PT,
      topPt: PAGE_TOP_PT,
      bottomPt: PAGE_BOTTOM_PT,
      flowBottomPt: christmas ? CHRISTMAS_FLOW_BOTTOM_PT : PAGE_BOTTOM_PT,
      contentWidthPt: CONTENT_WIDTH_PT,
      releasedTopPt: PAGE_TOP_PT + 2,
    },
    metrics,
    theme: christmas ? CHRISTMAS_THEME : STANDARD_THEME,
    released: true,
    draftLabel: snapshot.draftLabel,
    fileNameHint:
      fileNameHint ?? `${snapshot.pupil.admissionNumber}-report-card.pdf`,
    header: {
      schoolName: snapshot.school.name.toUpperCase(),
      address: schoolAddress(snapshot),
      contact: schoolContact(snapshot),
      greeting: christmas ? [GREETING_LINE_1, GREETING_LINE_2] : null,
      plaqueTitle: christmas ? REPORT_CARD_TITLE : null,
      heading: christmas ? null : reportHeading(snapshot),
      logoWidthPt: metrics.logoWidth,
      logoHeightPt: metrics.logoHeight,
      photoWidthPt: metrics.photoWidth,
      photoHeightPt: metrics.photoHeight,
      columnGapPt: HEADER_COLUMN_GAP_PT,
    },
    assets: {
      schoolLogo: assetAvailability?.schoolLogo === true,
      pupilPhoto: assetAvailability?.pupilPhoto === true,
      signature: assetAvailability?.signature === true,
      logoPlaceholderLabel: 'SCHOOL LOGO',
      photoPlaceholderLabel: christmas ? "Pupil's Photo Here" : 'PHOTO',
    },
    infoBlocks,
    academic: {
      mixedSubjectWeights: snapshot.academic.mixedSubjectWeights,
      note: snapshot.academic.mixedSubjectWeights
        ? 'Per-subject weights are shown beside each score as (weight %).'
        : null,
      columns: previewColumns,
      rows: academicRows,
      layout: academicLayout,
    },
    summary: SUMMARY_CELLS.map((label, index) => ({
      label,
      value: values[index] ?? 'N/A',
    })),
    remarks: [
      { label: "TEACHER'S REMARKS", value: safeText(snapshot.remarks.teacher) },
      { label: 'ATTITUDE', value: safeText(snapshot.remarks.attitude) },
      { label: 'INTEREST', value: safeText(snapshot.remarks.interest) },
      { label: 'CONDUCT', value: safeText(snapshot.remarks.conduct) },
    ],
    signature: {
      label: null,
      name: printedName || null,
      designation: printedName || designation ? designation || 'School Administrator' : null,
      caption:
        printedName || designation
          ? null
          : caption || 'SCHOOL ADMIN SIGNATURE',
    },
    grading: {
      heading: GRADING_HEADING,
      rows: christmas
        ? christmasGradingPreviewRows(snapshot)
        : gradingRowsFor(snapshot).map((row) =>
            row.map((band) => ({
              label: gradingBandLabel(band),
              remark: band.remark,
            })),
          ),
      widthPt: christmas ? CHRISTMAS_GRADING_LAYOUT.widthPt : CONTENT_WIDTH_PT,
      bottomInsetPt: christmas
        ? CHRISTMAS_GRADING_LAYOUT.bottomInsetPt
        : 0,
    },
    footer: footerText(),
    decorations,
    figureAvailability: availability,
    photoHat,
    pages,
  }
}
