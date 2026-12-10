/**
 * Copies report runtime assets into the compiled output.
 *
 * TypeScript only emits `.js` files, but the PDF renderer loads embedded fonts
 * and Christmas figure PNGs from paths relative to `dist/reports/`. Running this
 * after `tsc` keeps local production builds and Vercel identical. The Vercel
 * function config includes `dist/**`, so these files ship with the API.
 */

import { cpSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const copies = [
  ['src/reports/fonts', 'dist/reports/fonts'],
  ['src/reports/assets', 'dist/reports/assets'],
]

for (const [from, to] of copies) {
  const source = resolve(from)

  if (!existsSync(source)) {
    throw new Error(`Missing report asset source: ${source}`)
  }

  cpSync(source, resolve(to), { recursive: true })
  console.log(`copied ${from} -> ${to}`)
}
