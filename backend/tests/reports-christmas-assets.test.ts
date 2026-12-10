import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import PDFDocument from 'pdfkit'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  drawChristmasDecoration,
  prepareChristmasFigure,
  type ChristmasFigures,
} from '../src/reports/christmas.js'
import { A4_PORTRAIT } from '../src/reports/layout.js'
import { countPdfPages, extractPdfText } from './helpers/pdf-text.js'

const ASSET_DIR = new URL('../src/reports/assets/christmas/', import.meta.url)
const FONT_PATH = fileURLToPath(
  new URL('../src/reports/fonts/NotoSans-Regular.ttf', import.meta.url),
)

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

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

const FIGURE_KEYS = [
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
] as const satisfies readonly (keyof ChristmasFigures)[]

/**
 * The accepted artwork for gifts-right.png carries a faint green/yellow glow
 * that was explicitly approved. Pinning its digest makes an accidental
 * re-export or "cleanup" of that glow fail loudly instead of silently changing
 * the approved design.
 */
const GIFTS_RIGHT_SHA256 =
  'f8b6b276e10cd014d620bdaab8c52c3183da6d45b712cf1a81a2052f8a3d1e3f'

function assetPath(name: string): string {
  return fileURLToPath(new URL(name, ASSET_DIR))
}

function assetBuffer(name: string): Buffer {
  return readFileSync(assetPath(name))
}

function figures(
  overrides: Partial<ChristmasFigures> = {},
): ChristmasFigures {
  return {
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
    ...overrides,
  }
}

async function renderDecoration(assets: ChristmasFigures): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    autoFirstPage: false,
    compress: true,
  })

  doc.registerFont('ReportRegular', readFileSync(FONT_PATH))
  doc.addPage({ size: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 } })

  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))

  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on('error', reject)
    doc.on('end', () => resolve(Buffer.concat(chunks)))
  })

  drawChristmasDecoration(doc, A4_PORTRAIT, assets)
  doc.end()

  return completed
}

describe('Christmas report assets', () => {
  it('ships exactly the ten production PNGs and the readme', () => {
    const entries = readdirSync(ASSET_DIR).sort()
    const pngs = entries.filter((name) => name.endsWith('.png')).sort()

    expect(pngs).toEqual(Object.values(FIGURE_FILES).sort())
    expect(pngs).toHaveLength(10)
    expect(entries).toContain('README.md')

    // The docs reference image is documentation, never a runtime asset.
    expect(entries.filter((name) => !name.endsWith('.png'))).toEqual([
      'README.md',
    ])
  })

  it('keeps the accepted gifts-right artwork (glow) unchanged', () => {
    const digest = createHash('sha256')
      .update(assetBuffer('gifts-right.png'))
      .digest('hex')

    expect(digest).toBe(GIFTS_RIGHT_SHA256)
  })

  it(
    'prepares the side garlands as feathered continuation tiles',
    { timeout: 120_000 },
    async () => {
      for (const key of ['garlandLeft', 'garlandRight'] as const) {
        const prepared = await prepareChristmasFigure(
          key,
          assetBuffer(FIGURE_FILES[key]),
        )

        expect(prepared).not.toBeNull()

        const meta = await sharp(prepared as Buffer).metadata()
        expect(meta.width).toBe(260)
        expect(meta.height).toBe(420)

        const { data, info } = await sharp(prepared as Buffer)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
        const alphaAt = (row: number) =>
          data[(row * info.width + Math.floor(info.width / 2)) * 4 + 3]!

        // The top and bottom fade into the overlapping tile above/below so no
        // cut ribbon or ornament edge prints as a hard seam.
        expect(alphaAt(0)).toBeLessThan(16)
        expect(alphaAt(info.height - 1)).toBeLessThan(16)
        expect(alphaAt(Math.floor(info.height / 2))).toBeGreaterThan(200)
      }
    },
  )

  it.each(FIGURE_KEYS)(
    'validates and prepares the %s figure',
    { timeout: 120_000 },
    async (key) => {
      const name = FIGURE_FILES[key]
      const source = assetBuffer(name)

      expect(source.subarray(0, 8)).toEqual(PNG_SIGNATURE)

      const meta = await sharp(source).metadata()
      expect(meta.format).toBe('png')
      expect(meta.hasAlpha).toBe(true)
      expect(meta.width ?? 0).toBeGreaterThan(0)
      expect(meta.height ?? 0).toBeGreaterThan(0)

      // Decode a downscaled copy to prove the pixel data is readable, not just
      // the header. A truncated or corrupt PNG fails here.
      await expect(
        sharp(source).resize({ width: 8 }).png().toBuffer(),
      ).resolves.toBeInstanceOf(Buffer)

      const prepared = await prepareChristmasFigure(key, source)
      expect(prepared).not.toBeNull()

      const preparedBuffer = prepared as Buffer
      expect(preparedBuffer.subarray(0, 8)).toEqual(PNG_SIGNATURE)

      const preparedMeta = await sharp(preparedBuffer).metadata()
      expect(preparedMeta.format).toBe('png')
      expect(preparedMeta.hasAlpha).toBe(true)
      expect(preparedMeta.width ?? 0).toBeGreaterThan(0)
      expect(preparedMeta.width ?? 0).toBeLessThanOrEqual(meta.width ?? 0)
    },
  )
})

describe('Christmas asset fallbacks', () => {
  it('returns null for a missing figure so the renderer can use a placeholder', async () => {
    await expect(prepareChristmasFigure('santa', null)).resolves.toBeNull()
  })

  it('returns null for an empty or unreadable figure instead of throwing', async () => {
    await expect(
      prepareChristmasFigure('santa', Buffer.alloc(0)),
    ).resolves.toBeNull()

    await expect(
      prepareChristmasFigure('giftsRight', Buffer.from('not a png at all')),
    ).resolves.toBeNull()

    const truncated = assetBuffer('bow.png').subarray(0, 64)
    await expect(
      prepareChristmasFigure('bow', truncated),
    ).resolves.toBeNull()
  })

  it('renders labelled placeholders for every missing figure on one A4 page', { timeout: 60_000 }, async () => {
    const data = await renderDecoration(figures())
    const text = await extractPdfText(data)

    expect(await countPdfPages(data)).toBe(1)
    expect(text).toContain('garland-top.png')
    // The supplied bells artwork already carries the central red bow, so the
    // standalone bow.png is not placed separately.
    expect(text).toContain('bells.png')
    expect(text).toContain('garland-bottom.png')
    expect(text).toContain('gifts-left.png')
    expect(text).toContain('gifts-right.png')
    expect(text).toContain('santa.png')
  })

  it('falls back to placeholders when figure buffers are corrupt', { timeout: 60_000 }, async () => {
    const corrupt = Buffer.from('definitely not an image')
    const data = await renderDecoration(
      figures(
        Object.fromEntries(
          FIGURE_KEYS.map((key) => [key, corrupt]),
        ) as Partial<ChristmasFigures>,
      ),
    )
    const text = await extractPdfText(data)

    expect(await countPdfPages(data)).toBe(1)
    expect(text).toContain('garland-top.png')
    expect(text).toContain('santa.png')
  })
})
