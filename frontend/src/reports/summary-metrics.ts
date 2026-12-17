/**
 * Ink-metric placement for the four terminal-report summary values.
 *
 * The PDF renderers centre the value text by its real glyph ink bounds, not by
 * the taller font line box. The browser preview measures the same TrueType
 * face with Canvas TextMetrics and applies the same geometry here so both
 * renderings share one centring rule while leaving the panels untouched.
 */

export interface SummaryTextMetrics {
  actualBoundingBoxLeft: number
  actualBoundingBoxRight: number
  actualBoundingBoxAscent: number
  actualBoundingBoxDescent: number
  fontBoundingBoxAscent?: number
  fontBoundingBoxDescent?: number
}

export interface SummaryTextPlacementInput {
  boxWidth: number
  boxHeight: number
  fontSizePx: number
  lineHeightPx?: number
  metrics: SummaryTextMetrics
}

export interface SummaryTextPlacement {
  left: number
  top: number
  lineHeightPx: number
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function placeSummaryText(
  input: SummaryTextPlacementInput,
): SummaryTextPlacement {
  const { boxWidth, boxHeight, fontSizePx, metrics } = input
  const lineHeightPx = input.lineHeightPx ?? fontSizePx
  const fontAscent = finiteOr(
    metrics.fontBoundingBoxAscent,
    fontSizePx * 0.88,
  )
  const fontDescent = finiteOr(
    metrics.fontBoundingBoxDescent,
    fontSizePx * 0.24,
  )

  // Canvas TextMetrics measures the alignment point to each ink edge. The
  // alignment point of a left-aligned DOM text span is its own left edge.
  const inkCenterOffsetX =
    (metrics.actualBoundingBoxRight - metrics.actualBoundingBoxLeft) / 2
  const left = boxWidth / 2 - inkCenterOffsetX

  // With a fixed line-height, the baseline sits at half-leading plus the font
  // ascent below the top of the line box. Then centre the ink bounds around
  // the middle of the value body.
  const baselineFromTop =
    (lineHeightPx - (fontAscent + fontDescent)) / 2 + fontAscent
  const baselineY =
    boxHeight / 2 +
    (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
  const top = baselineY - baselineFromTop

  return { left, top, lineHeightPx }
}
