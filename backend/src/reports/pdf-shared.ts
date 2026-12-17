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

interface PdfGlyphLike {
  bbox?: {
    minX?: number
    minY?: number
    maxX?: number
    maxY?: number
  }
}

interface PdfGlyphPositionLike {
  xAdvance?: number
  advanceWidth?: number
  xOffset?: number
  yOffset?: number
}

interface PdfFontInternals {
  ascender?: number
  descender?: number
  scale?: number
  layout?: (
    text: string,
  ) => {
    glyphs?: PdfGlyphLike[]
    positions?: PdfGlyphPositionLike[]
  }
}

export interface PdfInkBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

const DEFAULT_FONT_ASCENDER = 750
const DEFAULT_FONT_DESCENDER = -250

function numberOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Measures the actual glyph ink box of a single line of text relative to its
 * pen origin and alphabetic baseline. PDFKit exposes the embedded font's
 * fontkit layout runs, so digit bounds come from the real font outlines rather
 * than line-height estimates. The bare AFM metrics are only a fallback for the
 * standard fonts used when a custom TTF could not be loaded.
 */
export function measurePdfTextInk(
  doc: PDFKit.PDFDocument,
  text: string,
  fontSize: number,
): PdfInkBounds {
  const internal = doc as unknown as {
    _font?: PdfFontInternals | null
    widthOfString?: (value: string) => number
  }
  const font = internal._font
  const fallbackWidth =
    typeof internal.widthOfString === 'function'
      ? internal.widthOfString(text)
      : 0
  const ascender = numberOr(font?.ascender, DEFAULT_FONT_ASCENDER)
  const descender = numberOr(font?.descender, DEFAULT_FONT_DESCENDER)
  const fallback: PdfInkBounds = {
    minX: 0,
    maxX: fallbackWidth,
    minY: (descender * fontSize) / 1000,
    maxY: (ascender * fontSize) / 1000,
  }

  if (!font || typeof font.layout !== 'function' || text.length === 0) {
    return fallback
  }

  const run = font.layout(text)
  const glyphs = run.glyphs ?? []
  const positions = run.positions ?? []

  if (glyphs.length === 0 || positions.length === 0) {
    return fallback
  }

  const fontScale = numberOr(font.scale, 1)
  const unitsToPoints = fontScale * (fontSize / 1000)
  let penX = 0
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let foundInk = false

  for (let index = 0; index < positions.length; index += 1) {
    const position = positions[index]!
    const glyph = glyphs[index]
    const bbox = glyph?.bbox
    const xOffset = numberOr(position.xOffset, 0) * (fontSize / 1000)
    const yOffset = numberOr(position.yOffset, 0) * (fontSize / 1000)

    if (
      bbox &&
      typeof bbox.minX === 'number' &&
      typeof bbox.minY === 'number' &&
      typeof bbox.maxX === 'number' &&
      typeof bbox.maxY === 'number' &&
      Number.isFinite(bbox.minX) &&
      Number.isFinite(bbox.minY) &&
      Number.isFinite(bbox.maxX) &&
      Number.isFinite(bbox.maxY) &&
      (bbox.maxX > bbox.minX || bbox.maxY > bbox.minY)
    ) {
      const glyphLeft = penX + xOffset + bbox.minX * unitsToPoints
      const glyphRight = penX + xOffset + bbox.maxX * unitsToPoints
      const glyphBottom = bbox.minY * unitsToPoints + yOffset
      const glyphTop = bbox.maxY * unitsToPoints + yOffset
      minX = Math.min(minX, glyphLeft)
      maxX = Math.max(maxX, glyphRight)
      minY = Math.min(minY, glyphBottom)
      maxY = Math.max(maxY, glyphTop)
      foundInk = true
    }

    penX +=
      numberOr(position.xAdvance, numberOr(position.advanceWidth, 0)) *
      (fontSize / 1000)
  }

  if (!foundInk) {
    return fallback
  }

  return { minX, maxX, minY, maxY }
}

export interface PdfTextBox {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Draws one line centred by its real glyph ink bounds inside the supplied body
 * box. Borders, dividers and typography stay untouched; only the text origin
 * and alphabetic baseline move to the computed ink centre.
 */
export function drawCenteredText(
  doc: PDFKit.PDFDocument,
  fontName: string,
  fontSize: number,
  text: string,
  box: PdfTextBox,
  color: string,
): void {
  doc.font(fontName).fontSize(fontSize).fillColor(color)
  const ink = measurePdfTextInk(doc, text, fontSize)
  const centerX = box.x + box.width / 2
  const centerY = box.y + box.height / 2
  const textX = centerX - (ink.minX + ink.maxX) / 2
  const baselineY = centerY + (ink.maxY + ink.minY) / 2

  doc.text(text, textX, baselineY, {
    lineBreak: false,
    baseline: 'alphabetic',
  })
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
