/**
 * Shared report PDF contracts used by both the ordinary (standard) and the
 * seasonal Christmas renderers. Keeping these in one module lets the renderers
 * stay independent without importing each other or the public facade.
 */

export interface ReportPdfAssets {
  emblem?: Buffer | null
  crest?: Buffer | null
  pupilPhoto?: Buffer | null
  signature?: Buffer | null
  /** School profile logo. Rendered in the centred header branding slot. */
  schoolLogo?: Buffer | null
}

export interface ReportPdfResult {
  data: Buffer
  pageCount: number
  byteSize: number
  checksum: string
}

/**
 * Asks PDF viewers to open the document fitted to the page width. This is a
 * best-effort hint stored as the catalog `OpenAction`; some browser viewers
 * (notably Chrome's built-in one) ignore it, so the PDF must remain readable
 * at the default zoom too.
 */
export function setFitWidthOpenAction(doc: unknown): void {
  const target = doc as {
    _root?: { data: Record<string, unknown> }
    page?: { dictionary: unknown }
  }

  if (!target._root || !target.page) {
    return
  }

  // `/FitH null` fits the page width; viewer support varies by application.
  target._root.data.OpenAction = [target.page.dictionary, 'FitH', null]
}

/**
 * Report presentation templates. `standard` is the original, non-seasonal
 * report card and remains the default so ordinary reports are unchanged.
 */
export type ReportTemplate = 'standard' | 'christmas'

/**
 * Presentation metrics chosen by the PDF layout planner for one snapshot.
 *
 * The browser preview consumes the exact same values (font sizes, gaps, row
 * padding, image slots) so both renderers fit the same report into the same A4
 * page with the same typography instead of guessing independently.
 */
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

export interface ReportPdfOptions {
  /**
   * Released rendering removes the INTERNAL DRAFT band and watermark. The
   * released state is never printed as a banner: the header carries the
   * school's own logo and branding instead. The release status remains in the
   * database, audit trail and administrative workflow.
   */
  released?: boolean
  /**
   * Presentation template. Defaults to `standard`; callers opt in to the
   * Christmas decoration layer explicitly.
   */
  template?: ReportTemplate
}

/**
 * Raised when even the most compact readable layout cannot fit the report on a
 * single A4 page. The error carries the exact dataset figures so the platform
 * can report the case instead of silently hiding content.
 */
export class ReportLayoutOverflowError extends Error {
  readonly subjectCount: number
  readonly requiredHeight: number
  readonly availableHeight: number

  constructor(input: {
    subjectCount: number
    requiredHeight: number
    availableHeight: number
  }) {
    super(
      `The report cannot fit on one A4 page: ${input.subjectCount} subjects require ${input.requiredHeight.toFixed(1)}pt but only ${input.availableHeight.toFixed(1)}pt are available. Reduce the subject count or shorten the remarks.`,
    )
    this.name = 'ReportLayoutOverflowError'
    this.subjectCount = input.subjectCount
    this.requiredHeight = input.requiredHeight
    this.availableHeight = input.availableHeight
  }
}
