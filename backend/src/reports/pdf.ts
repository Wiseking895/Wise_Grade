import type { ReportSnapshot } from './snapshot.js'
import {
  ReportLayoutOverflowError,
  type ReportPdfAssets,
  type ReportPdfOptions,
  type ReportPdfResult,
  type ReportTemplate,
} from './pdf-shared.js'
import { renderReportPdf as renderStandardReportPdf } from './pdf-standard.js'
import { renderReportPdf as renderChristmasReportPdf } from './pdf-christmas.js'

export {
  ReportLayoutOverflowError,
  type ReportPdfAssets,
  type ReportPdfOptions,
  type ReportPdfResult,
  type ReportTemplate,
}

/**
 * Public report renderer facade.
 *
 * Ordinary terminal reports use the original standard renderer and remain the
 * default. The Christmas renderer is only selected when the caller asks for it
 * explicitly, either per render or through the deployment-wide
 * `REPORT_TEMPLATE` setting wired in by the report service.
 */
export async function renderReportPdf(
  snapshot: ReportSnapshot,
  assets: ReportPdfAssets = {},
  options: ReportPdfOptions = {},
): Promise<ReportPdfResult> {
  if (options.template === 'christmas') {
    return renderChristmasReportPdf(snapshot, assets, options)
  }

  return renderStandardReportPdf(snapshot, assets, options)
}
