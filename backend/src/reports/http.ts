import type { Response } from 'express'

/**
 * Shared response helpers for report PDF/ZIP downloads.
 *
 * Both the school administrator and the restricted printer portal stream the
 * exact same report-collection output, so the headers must behave identically
 * in both flows.
 */
export function sendPdf(res: Response, data: Buffer, fileName: string): void {
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${fileName.replace(/["\\]/g, '')}"`,
  )
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.status(200).send(data)
}

export function sendZip(res: Response, data: Buffer, fileName: string): void {
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${fileName.replace(/["\\]/g, '')}"`,
  )
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.status(200).send(data)
}

/**
 * Exposes partial-batch metadata for the bulk report actions. The values are
 * URL-encoded so non-ASCII pupil names remain valid HTTP header content.
 */
export function setReportBundleHeaders(
  res: Response,
  options: {
    included: number
    excluded: Array<{
      pupilName: string
      admissionNumber: string
      reason: string
    }>
    fileName: string
  },
): void {
  res.setHeader('X-Report-File-Name', encodeURIComponent(options.fileName))
  res.setHeader('X-Report-Included-Count', String(options.included))
  res.setHeader('X-Report-Excluded-Count', String(options.excluded.length))
  res.setHeader(
    'X-Report-Excluded',
    encodeURIComponent(
      JSON.stringify(
        options.excluded.map(
          (item) =>
            `${item.pupilName} (${item.admissionNumber}): ${item.reason}`,
        ),
      ),
    ),
  )
}
