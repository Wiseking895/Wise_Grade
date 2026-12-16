/**
 * Browser report-preview contract.
 *
 * Mirrors the backend presentation model. Keep this file data-only so the
 * preview can be rendered from a fixture in tests without importing React.
 */

import type { ReportTemplate } from './types'

export type AcademicColumnKey =
  | 'subject'
  | 'classScore'
  | 'examScore'
  | 'totalScore'
  | 'grade'
  | 'remark'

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

export interface ReportPresentationMetrics {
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
  /** Gap between the ACADEMIC PERFORMANCE plaque and the table header. */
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

export interface ReportPreviewInfoRow {
  label: string
  value: string
  emphasis: boolean
}

export interface ReportPreviewColumn {
  key: AcademicColumnKey
  label: string
  sublabel: string | null
  align: 'left' | 'center'
  widthRatio: number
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
  rowIndices: number[]
  first: boolean
  continuationHeader: boolean
  showBottom: boolean
}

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
    greeting: string[] | null
    plaqueTitle: string | null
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
  remarks: Array<{ label: string; value: string }>
  signature: {
    label: string | null
    name: string | null
    designation: string | null
    caption: string | null
  }
  grading: {
    heading: string
    rows: Array<Array<{ label: string; remark: string }>>
    /** Legend panel width in points (Christmas reserves space for Santa). */
    widthPt: number
    /** Gap between the legend and the bottom content boundary. */
    bottomInsetPt: number
  }
  footer: string
  decorations: ReportPreviewDecoration[]
  figureAvailability: Record<ChristmasFigureKey, boolean>
  photoHat: ReportPreviewFigurePlacement | null
  pages: ReportPreviewPagePlan[]
}

export interface ReportPreviewResponse {
  preview: ReportPreviewData
  selectedVersion: number
  template: ReportTemplate
}

export interface ReportPreviewAssetUrls {
  logo: string | null
  photo: string | null
  signature: string | null
  /** Prepared Santa-hat overlay for the Christmas photo frame. */
  hat: string | null
}
