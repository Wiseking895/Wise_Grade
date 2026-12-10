import type { Response } from 'express'

const STREAM_CHUNK_BYTES = 256 * 1024

/**
 * Writes a report buffer as a chunked response instead of a single
 * `res.send()` payload. Vercel limits non-streamed response bodies to 4.5 MB;
 * a Christmas report is roughly 3.7 MB and a multi-pupil merged PDF or ZIP is
 * larger than that. Chunked streaming keeps those downloads inside the
 * platform's streamed-response allowance without changing the bytes.
 */
function sendBuffer(res: Response, data: Buffer): void {
  res.status(200)

  let offset = 0

  const writeNext = (): void => {
    if (res.destroyed || res.writableEnded) {
      return
    }

    while (offset < data.length) {
      const end = Math.min(offset + STREAM_CHUNK_BYTES, data.length)
      const canContinue = res.write(data.subarray(offset, end))
      offset = end

      if (!canContinue) {
        res.once('drain', writeNext)
        return
      }
    }

    res.end()
  }

  writeNext()
}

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
  sendBuffer(res, data)
}

export function sendZip(res: Response, data: Buffer, fileName: string): void {
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${fileName.replace(/["\\]/g, '')}"`,
  )
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  sendBuffer(res, data)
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
