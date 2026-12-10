/**
 * PART 20 production-entry verification.
 *
 * Exercises the compiled dist/ output (the exact files Vercel packages):
 *  - loads the real `api/index.js` handler and serves the full Express app
 *  - renders ordinary and Christmas reports through `dist/reports/pdf.js`
 *  - streams a PDF and a large ZIP through `dist/reports/http.js` using the
 *    same `createServerlessHandler` adapter, checking chunking, headers,
 *    byte equality and disconnect safety.
 *
 * Run with: npx tsx .artifacts/part20-serverless-e2e.mts
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import express from 'express'
import serverlessEntry from '../api/index.js'
import { createServerlessHandler } from '../dist/serverless.js'
import { loadChristmasFigures } from '../dist/reports/christmas.js'
import { sendPdf, sendZip } from '../dist/reports/http.js'
import { renderReportPdf } from '../dist/reports/pdf.js'
import { buildReportSet } from '../dist/reports/snapshot.js'
import { buildZipArchive } from '../dist/reports/zip.js'
import { makeReportData } from '../tests/helpers/report-fixtures.js'
import { countPdfPages, extractPdfText } from '../tests/helpers/pdf-text.js'

interface Received {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
  hash: string
}

async function listen(
  handler: Parameters<typeof createServer>[0],
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()

  if (!address || typeof address === 'string') {
    throw new Error('server did not bind to a TCP port')
  }

  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  }
}

async function get(
  port: number,
  path: string,
  options: { slow?: boolean } = {},
): Promise<Received> {
  return new Promise<Received>((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path },
      (response) => {
        const chunks: Buffer[] = []
        const hash = createHash('sha256')

        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          hash.update(chunk)

          if (options.slow) {
            // Force the server to hit backpressure and await `drain`.
            response.pause()
            setTimeout(() => response.resume(), 1)
          }
        })
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
            hash: hash.digest('hex'),
          }),
        )
        response.on('error', reject)
      },
    )

    req.on('error', reject)
    req.end()
  })
}

const summarize = (received: Received) => ({
  status: received.status,
  bytes: received.body.length,
  contentType: received.headers['content-type'],
  contentDisposition: received.headers['content-disposition'],
  contentLength: received.headers['content-length'] ?? null,
  transferEncoding: received.headers['transfer-encoding'] ?? null,
  cacheControl: received.headers['cache-control'],
  nosniff: received.headers['x-content-type-options'],
})

const results: Record<string, unknown> = {}

// 1. Full production app through the real Vercel entry point.
const appServer = await listen(serverlessEntry)

try {
  const health = await get(appServer.port, '/api/health')
  assert.equal(health.status, 200)
  const healthBody = JSON.parse(health.body.toString('utf8')) as {
    service?: string
    database?: string
  }
  assert.equal(healthBody.service, 'gradely-api')
  assert.equal(healthBody.database, 'not_checked')
  results.health = summarize(health)

  const missing = await get(appServer.port, '/api/part20-does-not-exist')
  assert.equal(missing.status, 404)
  results.notFound = { status: missing.status }
} finally {
  await appServer.close()
}

// 2. Compiled renderers and packaged assets.
const figures = await loadChristmasFigures()
assert.equal(
  Object.values(figures).filter((figure) => figure !== null).length,
  10,
)

const built = buildReportSet(makeReportData())
const snapshot = built.builds[0]?.snapshot

if (!snapshot) {
  throw new Error('fixture did not produce a report snapshot')
}

const ordinary = await renderReportPdf(snapshot, {})
const christmas = await renderReportPdf(snapshot, {}, { template: 'christmas' })

assert.equal(ordinary.pageCount, 1)
assert.equal(christmas.pageCount, 1)
assert.equal(await countPdfPages(ordinary.data), 1)
assert.equal(await countPdfPages(christmas.data), 1)

const ordinaryText = await extractPdfText(ordinary.data)
const christmasText = await extractPdfText(christmas.data)

assert.ok(ordinaryText.includes('REPORT CARD'))
assert.ok(!ordinaryText.includes('Merry Christmas'))
assert.ok(christmasText.includes('Merry Christmas'))
assert.ok(christmasText.includes(snapshot.pupil.fullName))

results.render = {
  ordinary: { bytes: ordinary.byteSize, pageCount: ordinary.pageCount },
  christmas: { bytes: christmas.byteSize, pageCount: christmas.pageCount },
  figures: Object.values(figures).filter((figure) => figure !== null).length,
  fonts: ['ReportRegular', 'ReportBold'],
}

// 3. Streamed transport through the production serverless adapter.
const zip = buildZipArchive([
  { name: 'ordinary.pdf', data: ordinary.data },
  { name: 'christmas.pdf', data: christmas.data },
  { name: 'christmas-copy.pdf', data: christmas.data },
])
assert.ok(zip.length > 4.5 * 1024 * 1024, 'ZIP must exceed the buffered limit')

const distribution = express()
distribution.get('/download.pdf', (_req, res) => {
  sendPdf(res, christmas.data, 'Wise Grade - Christmas Report.pdf')
})
distribution.get('/archive.zip', (_req, res) => {
  sendZip(res, zip, 'Wise Grade Reports.zip')
})

const transportServer = await listen(createServerlessHandler(() => distribution))

try {
  const pdfResponse = await get(transportServer.port, '/download.pdf', {
    slow: true,
  })
  assert.equal(pdfResponse.status, 200)
  assert.equal(pdfResponse.headers['content-type'], 'application/pdf')
  assert.equal(pdfResponse.headers['content-length'], undefined)
  assert.equal(pdfResponse.headers['transfer-encoding'], 'chunked')
  assert.equal(pdfResponse.headers['cache-control'], 'private, no-store')
  assert.equal(pdfResponse.headers['x-content-type-options'], 'nosniff')
  assert.equal(
    pdfResponse.headers['content-disposition'],
    'inline; filename="Wise Grade - Christmas Report.pdf"',
  )
  assert.equal(
    pdfResponse.hash,
    createHash('sha256').update(christmas.data).digest('hex'),
  )

  const zipResponse = await get(transportServer.port, '/archive.zip', {
    slow: true,
  })
  assert.equal(zipResponse.status, 200)
  assert.equal(zipResponse.headers['content-type'], 'application/zip')
  assert.equal(zipResponse.headers['content-length'], undefined)
  assert.equal(zipResponse.headers['transfer-encoding'], 'chunked')
  assert.equal(
    zipResponse.headers['content-disposition'],
    'attachment; filename="Wise Grade Reports.zip"',
  )
  assert.equal(zipResponse.body.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004')
  assert.equal(
    zipResponse.hash,
    createHash('sha256').update(zip).digest('hex'),
  )

  // Client disconnect mid-stream must not corrupt the next response.
  await new Promise<void>((resolve) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: transportServer.port, path: '/archive.zip' },
      (response) => {
        response.once('data', () => {
          req.destroy()
          resolve()
        })
        response.resume()
      },
    )
    req.on('error', () => resolve())
    req.end()
  })
  await new Promise((resolve) => setTimeout(resolve, 200))

  const afterDisconnect = await get(transportServer.port, '/download.pdf', {
    slow: true,
  })
  assert.equal(afterDisconnect.status, 200)
  assert.equal(
    afterDisconnect.hash,
    createHash('sha256').update(christmas.data).digest('hex'),
  )

  results.transport = {
    pdf: summarize(pdfResponse),
    zip: summarize(zipResponse),
    zipBytes: zip.length,
    disconnectRecovered: true,
  }
} finally {
  await transportServer.close()
}

console.log(JSON.stringify(results, null, 2))
