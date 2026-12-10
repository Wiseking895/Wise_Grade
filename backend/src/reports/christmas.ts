/**
 * Christmas report-card decoration layer.
 *
 * This module owns every purely decorative drawing operation so the report
 * layout stays readable and the decorations can be upgraded independently.
 *
 * Two classes of decoration are handled here:
 *
 * 1. Vector ornaments and plaques (frame, title plaques, baubles, berries,
 *    stars, ribbons) are drawn directly. Plaques are authored as SVG and
 *    rasterised with @resvg/resvg-js so gradients and gold trim stay crisp at
 *    print resolution.
 * 2. Photorealistic figures (evergreen garlands, the central bow, gold bells,
 *    Santa, gift boxes, the Santa hat) are loaded from
 *    `src/reports/assets/christmas/`. When a file is absent the renderer draws
 *    a subtle, clearly labelled placeholder slot instead of substituting an
 *    inferior vector figure. Drop a transparent PNG in that folder and it
 *    appears automatically.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import sharp from 'sharp'

type Doc = PDFKit.PDFDocument

export const PALETTE = {
  red: '#c1121f',
  darkRed: '#780000',
  brightRed: '#e5383b',
  gold: '#eab308',
  deepGold: '#b8860b',
  lightGold: '#fde68a',
  green: '#2d6a4f',
  darkGreen: '#1b4332',
  evergreen: '#1e5631',
  lightGreen: '#52b788',
  paleGreen: '#d8f3dc',
  cream: '#fdf6e3',
  navy: '#1d3557',
  ink: '#111827',
  muted: '#374151',
  white: '#ffffff',
} as const

const ASSET_DIR = new URL('./assets/christmas/', import.meta.url)

export interface ChristmasFigures {
  garlandTop: Buffer | null
  garlandBottom: Buffer | null
  garlandLeft: Buffer | null
  garlandRight: Buffer | null
  bow: Buffer | null
  bells: Buffer | null
  santa: Buffer | null
  giftsLeft: Buffer | null
  giftsRight: Buffer | null
  santaHat: Buffer | null
}

const FIGURE_FILES: Record<keyof ChristmasFigures, string> = {
  garlandTop: 'garland-top.png',
  garlandBottom: 'garland-bottom.png',
  garlandLeft: 'garland-left.png',
  garlandRight: 'garland-right.png',
  bow: 'bow.png',
  bells: 'bells.png',
  santa: 'santa.png',
  giftsLeft: 'gifts-left.png',
  giftsRight: 'gifts-right.png',
  santaHat: 'santa-hat.png',
}

/**
 * Target widths keep the embedded PNGs at print resolution without carrying
 * the multi-megabyte transparent canvases produced by the image generator.
 */
const FIGURE_WIDTHS: Record<keyof ChristmasFigures, number> = {
  // The strips are already authored at 1536 px wide; keeping them there gives
  // the full-width border roughly 190 DPI at A4 rather than a soft 75 DPI.
  garlandTop: 1536,
  garlandBottom: 1536,
  garlandLeft: 260,
  garlandRight: 260,
  bow: 380,
  bells: 300,
  santa: 280,
  giftsLeft: 440,
  giftsRight: 440,
  santaHat: 260,
}

// The supplied side garlands carry their own bow and bells at the top. The
// report already has one central bow, so crop that repeated motif (and the
// ribbon tails that cut across the tile edge) off and use the remaining
// evergreen/ornament run as a side swag.
const SIDE_GARLAND_CROP = 0.4

// A single side tile is prepared at this exact aspect and tiled down both
// edges. A soft alpha fade at the top and bottom lets consecutive tiles blend
// into one continuous swag instead of showing the cut ends of ribbons and
// ornaments as hard horizontal seams.
const SIDE_GARLAND_TILE = { width: 260, height: 420, feather: 0.08 } as const

// Tiled border strips. Widths stay at or below the trimmed source width so the
// preparation step never upscales the artwork.
const GARLAND_TOP_STRIP = { width: 1500, height: 195 } as const
const GARLAND_BOTTOM_STRIP = { width: 1500, height: 322 } as const

/** Prepared-figure aspect ratios, kept in sync with buildGarlandStrip. */
const FIGURE_ASPECT = {
  garlandTop: GARLAND_TOP_STRIP.width / GARLAND_TOP_STRIP.height,
  garlandBottom: GARLAND_BOTTOM_STRIP.width / GARLAND_BOTTOM_STRIP.height,
  garlandSide: SIDE_GARLAND_TILE.width / SIDE_GARLAND_TILE.height,
  bells: 1405 / 991,
  gift: 1.5,
  santa: 664 / 1024,
  hat: 1528 / 1008,
} as const

export interface ChristmasFigurePlacement {
  key: keyof ChristmasFigures
  xPt: number
  yPt: number
  widthPt: number
  heightPt: number
}

export interface ChristmasPhotoHatPlacement {
  xPt: number
  yPt: number
  widthPt: number
  heightPt: number
  rotationDeg: number
}

/**
 * The single source of truth for frame decoration positions. Both the PDF and
 * the browser preview consume these point coordinates, so the two renderers can
 * never drift into unrelated Christmas compositions.
 */
export function christmasPageDecorations(
  pageWidth: number,
  pageHeight: number,
): ChristmasFigurePlacement[] {
  const centreX = pageWidth / 2
  const placements: ChristmasFigurePlacement[] = []

  // Continuous top garland, slightly beyond the trim edge so no white corner
  // shows through, with the large bow-and-bells motif layered over its centre.
  const topWidth = pageWidth - 4
  placements.push({
    key: 'garlandTop',
    xPt: 2,
    yPt: -6,
    widthPt: topWidth,
    heightPt: topWidth / FIGURE_ASPECT.garlandTop,
  })

  const motifWidth = 146
  placements.push({
    key: 'bells',
    xPt: centreX - motifWidth / 2,
    yPt: -30,
    widthPt: motifWidth,
    heightPt: motifWidth / FIGURE_ASPECT.bells,
  })

  // Substantial side borders reaching from the top garland to the bottom one.
  // The tall tiles overlap heavily so their cut ends are hidden under the next
  // tile instead of showing as regular seams down the edge.
  const sideWidth = 68
  const sideHeight = sideWidth / FIGURE_ASPECT.garlandSide
  const sideLeft = -30
  const sideRight = pageWidth - 38
  const sideStep = Math.round(sideHeight * 0.72)
  const sideYs: number[] = []

  for (let y = 56; y < pageHeight - 40; y += sideStep) {
    sideYs.push(y)
  }

  for (const y of sideYs) {
    placements.push({
      key: 'garlandLeft',
      xPt: sideLeft,
      yPt: y,
      widthPt: sideWidth,
      heightPt: sideHeight,
    })
    placements.push({
      key: 'garlandRight',
      xPt: sideRight,
      yPt: y,
      widthPt: sideWidth,
      heightPt: sideHeight,
    })
  }

  // Continuous bottom garland connecting both gift arrangements.
  const bottomWidth = pageWidth - 8
  placements.push({
    key: 'garlandBottom',
    xPt: 4,
    yPt: pageHeight - 126,
    widthPt: bottomWidth,
    heightPt: bottomWidth / FIGURE_ASPECT.garlandBottom,
  })

  placements.push({
    key: 'giftsLeft',
    xPt: -18,
    yPt: pageHeight - 120,
    widthPt: 160,
    heightPt: 160 / FIGURE_ASPECT.gift,
  })
  placements.push({
    key: 'giftsRight',
    xPt: pageWidth - 150,
    yPt: pageHeight - 112,
    widthPt: 150,
    heightPt: 150 / FIGURE_ASPECT.gift,
  })
  placements.push({
    key: 'santa',
    xPt: pageWidth - 92,
    yPt: pageHeight - 152,
    widthPt: 88,
    heightPt: 88 / FIGURE_ASPECT.santa,
  })

  return placements
}

/**
 * The Santa hat is anchored to the top-right corner of the portrait frame, as
 * though it has been hung over that corner. The photo frame's right edge is the
 * horizontal anchor and its top border is the vertical anchor:
 *
 * - width stays comfortably below the photo width, so the hat never stretches
 *   across the centre of the portrait or covers the pupil's face;
 * - only a small brim overlap dips into the photo along the upper-right edge;
 * - the crown and pom-pom sit above/right of that corner;
 * - the whole hat remains in front of the frame because the renderer draws it
 *   after the portrait.
 *
 * Coordinates are relative to the photo frame's top-left corner.
 */
export function christmasPhotoHat(
  photoWidthPt: number,
): ChristmasPhotoHatPlacement {
  // 66% of the frame width keeps the hat prominent but clearly on one corner.
  const widthPt = Math.max(42, photoWidthPt * 0.66)
  const heightPt = widthPt / FIGURE_ASPECT.hat
  // The brim (bottom of the artwork) rests visibly on the top border. A
  // proportional dip gives real contact without reaching the forehead.
  const brimOverlapPt = Math.max(8, Math.min(14, heightPt * 0.24))

  return {
    // The right edge hooks 6pt past the frame so the hat reads as hung over the
    // corner rather than floating above it.
    xPt: photoWidthPt - widthPt + 6,
    // Brim bottom = brimOverlapPt, i.e. only that sliver enters the frame.
    yPt: brimOverlapPt - heightPt,
    widthPt,
    heightPt,
    // Clockwise tilt matches the reference: the brim dips towards the right and
    // the pom-pom hangs just outside the frame's right edge.
    rotationDeg: 7,
  }
}

function readFigure(file: string): Buffer | null {
  try {
    return readFileSync(fileURLToPath(new URL(file, ASSET_DIR)))
  } catch {
    return null
  }
}

/**
 * gifts-right.png arrives with a soft green bokeh background rather than a
 * clean alpha cut-out. Masking the outer edge with a feathered ellipse keeps
 * the gift cluster and its festive glow while removing the rectangular block.
 * The untouched source is preserved under `.artifacts/christmas/originals/`.
 */
async function softenGiftBackground(input: Buffer): Promise<Buffer> {
  const meta = await sharp(input).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0

  if (!width || !height) {
    return input
  }

  const mask = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<defs><radialGradient id="g" cx="50%" cy="50%" r="50%">` +
      `<stop offset="45%" stop-color="#fff" stop-opacity="1"/>` +
      `<stop offset="100%" stop-color="#fff" stop-opacity="0"/>` +
      `</radialGradient></defs>` +
      `<rect width="100%" height="100%" fill="url(#g)"/></svg>`,
  )

  return sharp(input)
    .composite([{ input: mask, blend: 'dest-in' }])
    .png({ compressionLevel: 9 })
    .toBuffer()
}

/**
 * Trims, crops, resizes and compresses one supplied figure.
 *
 * Exported so asset tests can prove the fallback contract without deleting the
 * real artwork: a missing (`null`/empty) or unreadable source resolves to
 * `null`, and the renderer draws its labelled placeholder slot instead. A
 * genuine rendering failure must never abort report generation.
 */
/**
 * Builds a long, continuous border strip from one of the supplied square-ish
 * garland clusters. The sources carry the bow/bells motif in the centre, so the
 * outer branch run is tiled (alternately mirrored) and the independent bow and
 * bells figures are layered over the centre by the renderer. This is what lets
 * the frame run edge-to-edge without stretching the artwork or leaving gaps.
 */
async function buildGarlandStrip(
  input: Buffer,
  targetWidth: number,
  targetHeight: number,
): Promise<Buffer> {
  const meta = await sharp(input).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0

  if (!width || !height) {
    return input
  }

  const segmentWidth = Math.max(1, Math.round(width * 0.3))
  const segment = await sharp(input)
    .extract({ left: 0, top: 0, width: segmentWidth, height })
    .resize({ height: targetHeight })
    .png()
    .toBuffer()
  const segmentMeta = await sharp(segment).metadata()
  const tileWidth = segmentMeta.width ?? 0

  if (!tileWidth) {
    return input
  }

  const mirrored = await sharp(segment).flop().png().toBuffer()
  // Heavy overlap keeps the evergreen run dense instead of showing seams.
  const step = Math.max(1, Math.round(tileWidth * 0.62))
  const layers: Array<{ input: Buffer; left: number; top: number }> = []

  for (let x = 0, index = 0; x < targetWidth; x += step, index += 1) {
    let tile = index % 2 === 0 ? segment : mirrored
    const remaining = targetWidth - x

    if (remaining < tileWidth) {
      tile = await sharp(tile)
        .extract({
          left: tileWidth - remaining,
          top: 0,
          width: remaining,
          height: targetHeight,
        })
        .toBuffer()
    }

    layers.push({ input: tile, left: x, top: 0 })
  }

  return sharp({
    create: {
      width: targetWidth,
      height: targetHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(layers)
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer()
}

/**
 * Fades the top and bottom of a side tile to transparency so the overlapping
 * tiles in `christmasPageDecorations` cross-fade into one continuous swag. The
 * fade also hides the flat cut where the crop crosses a ribbon or ornament.
 */
async function featherSideTile(input: Buffer): Promise<Buffer> {
  const { width, height, feather } = SIDE_GARLAND_TILE
  const fade = Math.min(0.45, Math.max(0.01, feather))
  const mask = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#fff" stop-opacity="0"/>` +
      `<stop offset="${fade}" stop-color="#fff" stop-opacity="1"/>` +
      `<stop offset="${(1 - fade).toFixed(4)}" stop-color="#fff" stop-opacity="1"/>` +
      `<stop offset="1" stop-color="#fff" stop-opacity="0"/>` +
      `</linearGradient></defs>` +
      `<rect width="${width}" height="${height}" fill="url(#g)"/></svg>`,
  )

  return sharp(input)
    .composite([{ input: mask, blend: 'dest-in' }])
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer()
}

export async function prepareChristmasFigure(
  key: keyof ChristmasFigures,
  source: Buffer | null,
): Promise<Buffer | null> {
  if (!source || source.length === 0) {
    return null
  }

  try {
    let trimmed: Buffer = await sharp(source).trim({ threshold: 1 }).toBuffer()

    if (key === 'garlandTop' || key === 'garlandBottom') {
      const strip =
        key === 'garlandTop' ? GARLAND_TOP_STRIP : GARLAND_BOTTOM_STRIP
      trimmed = await buildGarlandStrip(trimmed, strip.width, strip.height)
    }

    if (key === 'garlandLeft' || key === 'garlandRight') {
      const meta = await sharp(trimmed).metadata()
      const width = meta.width ?? 0
      const height = meta.height ?? 0
      const top = Math.round(height * SIDE_GARLAND_CROP)

      if (width > 0 && height > top + 20) {
        trimmed = await sharp(trimmed)
          .extract({ left: 0, top, width, height: height - top })
          .toBuffer()
      }

      const tile = await sharp(trimmed)
        .resize({
          width: SIDE_GARLAND_TILE.width,
          height: SIDE_GARLAND_TILE.height,
          fit: 'fill',
        })
        .png()
        .toBuffer()

      return await featherSideTile(tile)
    }

    let output: Buffer = await sharp(trimmed)
      .resize({ width: FIGURE_WIDTHS[key], withoutEnlargement: true })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer()

    if (key === 'giftsRight') {
      output = await softenGiftBackground(output)
    }

    return output
  } catch {
    // A corrupt or unsupported asset must not stop report generation; the
    // renderer will fall back to its labelled placeholder slot.
    return null
  }
}

async function prepareFigure(
  key: keyof ChristmasFigures,
  file: string,
): Promise<Buffer | null> {
  return prepareChristmasFigure(key, readFigure(file))
}

let figuresPromise: Promise<ChristmasFigures> | null = null

/** Loads, trims and compresses every figure once per process. */
export function loadChristmasFigures(): Promise<ChristmasFigures> {
  if (!figuresPromise) {
    figuresPromise = (async () => {
      const figures = {} as ChristmasFigures

      // Prepare the figures one at a time. Decoding all ten 1536×1024 sources
      // concurrently briefly spikes memory in every worker process, which is
      // enough to crash the test runner on memory-constrained machines. The
      // result is cached, so the slightly longer one-time load is negligible.
      for (const key of Object.keys(FIGURE_FILES) as Array<
        keyof ChristmasFigures
      >) {
        figures[key] = await prepareFigure(key, FIGURE_FILES[key])
      }

      return figures
    })()
  }

  return figuresPromise
}

function svgPlaque(
  width: number,
  height: number,
  tone: 'red' | 'green',
): Buffer {
  const colors =
    tone === 'red'
      ? { light: '#ef4b57', mid: '#c1121f', dark: '#780000' }
      : { light: '#4c9d6c', mid: '#2d6a4f', dark: '#143d2c' }
  const radius = Math.max(2, (height - 4) / 2)
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${colors.light}"/>
      <stop offset="0.45" stop-color="${colors.mid}"/>
      <stop offset="1" stop-color="${colors.dark}"/>
    </linearGradient>
  </defs>
  <rect x="3" y="3" width="${width - 6}" height="${height - 4}" rx="${radius}" fill="${colors.dark}" opacity="0.85"/>
  <rect x="3" y="1" width="${width - 6}" height="${height - 4}" rx="${radius}" fill="url(#bg)"/>
  <rect x="3" y="1" width="${width - 6}" height="${height - 4}" rx="${radius}" fill="none" stroke="${PALETTE.gold}" stroke-width="2"/>
  <rect x="7" y="3.5" width="${width - 14}" height="4.5" rx="2.25" fill="#ffffff" opacity="0.16"/>
</svg>`

  const resvg = new Resvg(svg, { fitTo: { mode: 'zoom', value: 3 } })
  return Buffer.from(resvg.render().asPng())
}

const plaqueCache = new Map<string, Buffer>()

/**
 * Draws a glossy rounded title plaque. Text is drawn separately by the caller
 * with the embedded report fonts (SVG cannot rely on system fonts).
 */
export function drawPlaque(
  doc: Doc,
  x: number,
  y: number,
  width: number,
  height: number,
  tone: 'red' | 'green',
): void {
  const key = `${width.toFixed(0)}x${height.toFixed(0)}:${tone}`
  let png = plaqueCache.get(key)

  if (!png) {
    try {
      png = svgPlaque(width, height, tone)
      plaqueCache.set(key, png)
    } catch {
      // Native rasterisation can fail on an unusual platform. Fall back to a
      // native PDF vector plaque so the report always renders.
      const base = tone === 'red' ? PALETTE.red : PALETTE.green

      doc.save()
      doc
        .roundedRect(x, y, width, height, Math.max(2, height / 2))
        .fillColor(base)
        .fill()
      doc
        .roundedRect(x, y, width, height, Math.max(2, height / 2))
        .lineWidth(1.5)
        .strokeColor(PALETTE.gold)
        .stroke()
      doc.restore()

      return
    }
  }

  doc.image(png, x, y, { width, height })
}

/** A faint dashed slot marking where a photorealistic figure will be placed. */
export function drawFigureSlot(
  doc: Doc,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
): void {
  doc.save()
  doc.opacity(0.45)
  doc.dash(1.4, { space: 2.4 })
  doc
    .roundedRect(x, y, width, height, 3)
    .lineWidth(0.6)
    .strokeColor('#c3cdd9')
    .stroke()
  doc.undash()

  if (height >= 10 && width >= 28) {
    doc
      .font('ReportRegular')
      .fontSize(5.2)
      .fillColor('#9aa6b5')
      .text(label, x, y + height / 2 - 2.6, {
        width,
        align: 'center',
        height: 6,
        lineBreak: false,
        ellipsis: true,
      })
  }

  doc.restore()
}

/**
 * Draws the crisp gold page edge under the evergreen garlands.
 */
export function drawFrame(doc: Doc, page: { width: number; height: number }): void {
  const { width, height } = page

  doc.save()
  doc.lineCap('round').lineJoin('round')

  // The garlands carry the season. A single crisp gold edge defines the page,
  // with a whisper-thin evergreen inner line replacing the old red bands.
  doc.strokeColor(PALETTE.gold).lineWidth(1.2)
  doc.rect(3, 3, width - 6, height - 6).stroke()

  doc.strokeColor(PALETTE.darkGreen).lineWidth(0.35)
  doc.rect(5.6, 5.6, width - 11.2, height - 11.2).stroke()

  doc.restore()
}

function drawBerry(doc: Doc, cx: number, cy: number, r: number): void {
  doc.save()
  doc.circle(cx, cy, r).fillColor(PALETTE.brightRed).fill()
  doc
    .circle(cx - r * 0.3, cy - r * 0.3, r * 0.25)
    .fillColor(PALETTE.white)
    .opacity(0.5)
    .fill()
  doc.restore()
}
/**
 * PDFKit only de-duplicates images registered by string key. Reusing one
 * prepared buffer is not enough: every `doc.image(buffer, ...)` call embeds a
 * fresh copy, which made the tiled side garlands alone add several megabytes to
 * each report. Wrapping each figure in a cached data URI lets PDFKit register
 * the artwork once and reference it for every tile, page and pupil.
 */
const imageSourceCache = new WeakMap<Buffer, string>()

function imageSource(data: Buffer): string {
  let source = imageSourceCache.get(data)

  if (!source) {
    source = `data:image/png;base64,${data.toString('base64')}`
    imageSourceCache.set(data, source)
  }

  return source
}

/**
 * Places every Christmas asset at the shared, page-relative coordinates from
 * `christmasPageDecorations`. Because the PDF and the browser preview both use
 * those coordinates, the printed card and the on-screen card stay aligned.
 */
export function drawChristmasFigures(
  doc: Doc,
  page: { width: number; height: number },
  figures: ChristmasFigures,
): void {
  const placements = christmasPageDecorations(page.width, page.height)

  for (const placement of placements) {
    const data = figures[placement.key]

    if (data && data.length > 0) {
      try {
        // The prepared buffers are authored at the placement aspect ratio, so
        // an explicit width/height fills the slot without letterbox gaps.
        doc.image(imageSource(data), placement.xPt, placement.yPt, {
          width: placement.widthPt,
          height: placement.heightPt,
        })
        continue
      } catch {
        // Fall through to the placeholder so a corrupt asset cannot break the
        // generated report.
      }
    }

    drawFigureSlot(
      doc,
      placement.xPt,
      placement.yPt,
      placement.widthPt,
      placement.heightPt,
      FIGURE_FILES[placement.key],
    )
  }
}

/**
 * Decoration for the pupil-photograph frame. The Santa hat is rotated about its
 * centre so it rests diagonally across the top/right edge of the frame and
 * remains in front of the portrait. When the asset is missing nothing is drawn
 * over the photograph (no placeholder box on top of the pupil picture).
 */
export function drawPhotoFrameDecoration(
  doc: Doc,
  x: number,
  y: number,
  width: number,
  height: number,
  figures: ChristmasFigures,
): void {
  if (figures.santaHat && figures.santaHat.length > 0) {
    const hat = christmasPhotoHat(width)
    const centreX = x + hat.xPt + hat.widthPt / 2
    const centreY = y + hat.yPt + hat.heightPt / 2

    try {
      doc.save()
      doc.rotate(hat.rotationDeg, { origin: [centreX, centreY] })
      doc.image(
        imageSource(figures.santaHat),
        centreX - hat.widthPt / 2,
        centreY - hat.heightPt / 2,
        { width: hat.widthPt, height: hat.heightPt },
      )
      doc.restore()
    } catch {
      // Ignore a corrupt hat asset.
    }
  }

  // Small evergreen sprig and berries at the lower-left corner of the frame.
  doc.save()
  doc
    .moveTo(x + 2, y + height - 1)
    .lineTo(x + 12, y + height - 13)
    .lineTo(x + 15, y + height - 3)
    .lineTo(x + 22, y + height - 10)
    .lineTo(x + 24, y + height)
    .lineTo(x + 2, y + height)
    .fillColor(PALETTE.evergreen)
    .fill()
  doc.restore()
  drawBerry(doc, x + 8, y + height - 5, 1.8)
  drawBerry(doc, x + 18, y + height - 7, 1.8)
}

/** Draws the full Christmas frame and figure composition. */
export function drawChristmasDecoration(
  doc: Doc,
  page: { width: number; height: number },
  figures: ChristmasFigures,
): void {
  drawFrame(doc, page)
  drawChristmasFigures(doc, page, figures)
}
