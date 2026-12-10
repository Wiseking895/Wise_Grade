/**
 * Pure helpers for the live report preview. Kept outside React so the URL and
 * template rules can be unit tested with Node's test runner.
 */

import type { ReportTemplate } from './types'

export type PreviewTemplateChoice = 'deployment' | 'standard' | 'christmas'
export type PreviewAssetKind = 'logo' | 'photo' | 'signature'

export const PREVIEW_ASSET_KINDS: PreviewAssetKind[] = [
  'logo',
  'photo',
  'signature',
]

/**
 * Resolves the template sent to the API. `deployment` deliberately omits the
 * query parameter so the backend's `REPORT_TEMPLATE` default stays in charge.
 */
export function resolvePreviewTemplate(
  choice: PreviewTemplateChoice,
  deploymentTemplate: ReportTemplate,
): ReportTemplate {
  return choice === 'deployment' ? deploymentTemplate : choice
}

export function templateQueryValue(
  choice: PreviewTemplateChoice,
): ReportTemplate | undefined {
  return choice === 'deployment' ? undefined : choice
}

function encode(value: string): string {
  return encodeURIComponent(value)
}

function reportsBase(schoolId: string): string {
  return `/api/schools/${encode(schoolId)}/reports`
}

function versionQuery(version: number | undefined): string {
  return version === undefined ? '' : `?version=${encodeURIComponent(version)}`
}

export function reportPreviewDataPath(
  schoolId: string,
  cardId: string,
  version: number | undefined,
  choice: PreviewTemplateChoice,
): string {
  const params = new URLSearchParams()

  if (version !== undefined) {
    params.set('version', String(version))
  }

  const template = templateQueryValue(choice)

  if (template) {
    params.set('template', template)
  }

  const query = params.size > 0 ? `?${params.toString()}` : ''

  return `${reportsBase(schoolId)}/cards/${encode(cardId)}/preview-data${query}`
}

export function reportPreviewAssetPath(
  schoolId: string,
  cardId: string,
  kind: PreviewAssetKind,
  version: number | undefined,
): string {
  return `${reportsBase(schoolId)}/cards/${encode(cardId)}/preview/assets/${kind}${versionQuery(version)}`
}

export function christmasTemplateAssetPath(
  schoolId: string,
  key: string,
): string {
  return `${reportsBase(schoolId)}/christmas-assets/${encode(key)}`
}

export function reportPdfQuery(choice: PreviewTemplateChoice): string {
  const template = templateQueryValue(choice)
  return template ? `template=${template}` : ''
}

export function previewAssetDescription(kind: PreviewAssetKind): string {
  if (kind === 'logo') {
    return 'school logo'
  }

  if (kind === 'photo') {
    return 'pupil photograph'
  }

  return 'headteacher signature'
}
