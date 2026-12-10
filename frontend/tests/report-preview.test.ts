import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  PREVIEW_ASSET_KINDS,
  christmasTemplateAssetPath,
  previewAssetDescription,
  reportPdfQuery,
  reportPreviewAssetPath,
  reportPreviewDataPath,
  resolvePreviewTemplate,
  templateQueryValue,
} from '../src/reports/preview-logic.ts'
import { CHRISTMAS_FIGURE_KEYS } from '../src/reports/preview-types.ts'

describe('report preview template selection', () => {
  it('lets the deployment default omit the template query', () => {
    assert.equal(templateQueryValue('deployment'), undefined)
    assert.equal(templateQueryValue('standard'), 'standard')
    assert.equal(templateQueryValue('christmas'), 'christmas')
    assert.equal(resolvePreviewTemplate('deployment', 'christmas'), 'christmas')
    assert.equal(resolvePreviewTemplate('standard', 'christmas'), 'standard')
  })

  it('signs the PDF query consistently with the preview choice', () => {
    assert.equal(reportPdfQuery('deployment'), '')
    assert.equal(reportPdfQuery('standard'), 'template=standard')
    assert.equal(reportPdfQuery('christmas'), 'template=christmas')
  })
})

describe('report preview API paths', () => {
  it('builds the preview-data path with version and template', () => {
    assert.equal(
      reportPreviewDataPath('school-a', 'card-1', 2, 'christmas'),
      '/api/schools/school-a/reports/cards/card-1/preview-data?version=2&template=christmas',
    )
    assert.equal(
      reportPreviewDataPath('school-a', 'card-1', undefined, 'deployment'),
      '/api/schools/school-a/reports/cards/card-1/preview-data',
    )
  })

  it('encodes ids so unusual values cannot alter the route', () => {
    assert.equal(
      reportPreviewDataPath('school/a', 'card 1', 1, 'standard'),
      '/api/schools/school%2Fa/reports/cards/card%201/preview-data?version=1&template=standard',
    )
  })

  it('builds private asset paths with an optional version', () => {
    assert.equal(
      reportPreviewAssetPath('school-a', 'card-1', 'photo', 3),
      '/api/schools/school-a/reports/cards/card-1/preview/assets/photo?version=3',
    )
    assert.equal(
      reportPreviewAssetPath('school-a', 'card-1', 'logo', undefined),
      '/api/schools/school-a/reports/cards/card-1/preview/assets/logo',
    )
    assert.deepEqual(PREVIEW_ASSET_KINDS, ['logo', 'photo', 'signature'])
    assert.equal(previewAssetDescription('signature'), 'headteacher signature')
  })

  it('serves the prepared Christmas figures by key', () => {
    assert.equal(
      christmasTemplateAssetPath('school-a', 'gifts-right'),
      '/api/schools/school-a/reports/christmas-assets/gifts-right',
    )
    assert.equal(CHRISTMAS_FIGURE_KEYS.length, 10)
    assert.equal(new Set(CHRISTMAS_FIGURE_KEYS).size, 10)
    assert.ok(CHRISTMAS_FIGURE_KEYS.includes('santaHat'))
    assert.ok(CHRISTMAS_FIGURE_KEYS.includes('bells'))
    assert.ok(CHRISTMAS_FIGURE_KEYS.includes('giftsRight'))
  })
})

describe('Christmas preview layering', () => {
  it('sizes the decoration layers so figures are not clamped to zero width', () => {
    const css = readFileSync(
      new URL('../src/reports/report-preview.css', import.meta.url),
      'utf8',
    )
    const layers = css.match(/\.rc-frame,\s*\.rc-decor\s*{([^}]*)}/)

    assert.ok(layers, 'expected the shared absolute-layer rule')
    assert.match(layers[1], /inset:\s*0/)
    assert.match(css, /\.rc-decor-image\s*{[^}]*max-width:\s*none/)
  })

  it('removes the old vector ornaments and keeps the Christmas footer green', () => {
    const source = readFileSync(
      new URL('../src/reports/ReportPreview.tsx', import.meta.url),
      'utf8',
    )
    const css = readFileSync(
      new URL('../src/reports/report-preview.css', import.meta.url),
      'utf8',
    )

    assert.doesNotMatch(source, /ChristmasOrnaments|rc-ornaments/)
    assert.doesNotMatch(css, /rc-ornament/)
    assert.match(css, /\.rc-footer--christmas\s*{[^}]*border-radius/)
    assert.match(css, /\.rc-bottom-group\s*{[^}]*flex-direction:\s*column/)
    assert.match(css, /\.rc-plaque--flourish::before/)
  })
})
