import type { Response } from 'express'
import { HttpError } from '../errors/http-error.js'
import { flushServerTiming, withTiming } from '../lib/timing.js'
import { setReportBundleHeaders } from '../reports/http.js'
import type { StorageAdapter } from '../storage/storage.js'
import type { PrinterArchiveDownload } from './archive-service.js'

export function setArchiveDownloadHeaders(
  res: Response,
  download: PrinterArchiveDownload,
): void {
  setReportBundleHeaders(res, {
    included: download.job.includedCount,
    excluded: download.job.manifest.excluded.map((item) => ({
      pupilName: item.pupilName,
      admissionNumber: item.admissionNumber,
      reason: item.reason,
    })),
    fileName: download.fileName,
  })
}

async function writeWithBackpressure(
  res: Response,
  data: Buffer,
): Promise<void> {
  if (!res.write(data)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        res.off('close', onClose)
        resolve()
      }
      const onClose = () => {
        res.off('drain', onDrain)
        reject(new HttpError(499, 'Download cancelled'))
      }
      res.once('drain', onDrain)
      res.once('close', onClose)
    })
  }
}

/**
 * Streams a completed durable job output. ZIP archives stream concatenated
 * private segments as an attachment; combined print jobs stream the verified
 * PDF inline for the browser print workflow.
 */
export async function streamArchiveDownload(
  res: Response,
  storage: StorageAdapter,
  download: PrinterArchiveDownload,
): Promise<void> {
  const isPrint = download.job.jobType === 'BULK_PRINT'
  const safeName = download.fileName.replace(/["\\]/g, '')

  flushServerTiming(res)
  res.status(200)
  res.setHeader('Content-Type', isPrint ? 'application/pdf' : 'application/zip')
  res.setHeader(
    'Content-Disposition',
    `${isPrint ? 'inline' : 'attachment'}; filename="${safeName}"`,
  )
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Length', String(download.byteSize))

  for (const key of download.keys) {
    const data = await withTiming('r2.stream_download_segment', () =>
      storage.getObject(key),
    )

    if (!data) {
      throw new HttpError(
        isPrint
          ? 410
          : 410,
        isPrint
          ? 'The prepared print PDF is no longer available.'
          : 'A packaged archive segment is no longer available.',
      )
    }

    await writeWithBackpressure(res, data)
  }

  res.end()
}
