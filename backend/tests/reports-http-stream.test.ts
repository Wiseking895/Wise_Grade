import { createHash } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { sendPdf, sendZip } from '../src/reports/http.js'

function buildApp(payload: Buffer) {
  const app = express()
  app.get('/pdf', (_req, res) => sendPdf(res, payload, 'sample.pdf'))
  app.get('/zip', (_req, res) => sendZip(res, payload, 'sample.zip'))
  return app
}

function patternedBuffer(size: number): Buffer {
  const buffer = Buffer.alloc(size)
  for (let index = 0; index < size; index += 1) {
    buffer[index] = index % 251
  }
  return buffer
}

describe('report download responses', () => {
  it('streams a multi-megabyte PDF byte-for-byte without a fixed content length', async () => {
    // Larger than Vercel's 4.5 MB non-streamed response limit.
    const payload = patternedBuffer(6 * 1024 * 1024)
    const response = await request(buildApp(payload)).get('/pdf').buffer(true)

    const body = response.body as Buffer

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/pdf')
    expect(response.headers['content-disposition']).toBe(
      'inline; filename="sample.pdf"',
    )
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['transfer-encoding']).toBe('chunked')
    expect(response.headers['content-length']).toBeUndefined()
    expect(Buffer.isBuffer(body)).toBe(true)
    expect(body.length).toBe(payload.length)
    expect(createHash('sha256').update(body).digest('hex')).toBe(
      createHash('sha256').update(payload).digest('hex'),
    )
  }, 30_000)

  it('sends ZIP archives as downloadable attachments', async () => {
    const payload = patternedBuffer(1024)
    const response = await request(buildApp(payload)).get('/zip').buffer(true)

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/zip')
    expect(response.headers['content-disposition']).toBe(
      'attachment; filename="sample.zip"',
    )
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['transfer-encoding']).toBe('chunked')
  })

  it('ends cleanly for an empty payload', async () => {
    const response = await request(buildApp(Buffer.alloc(0)))
      .get('/pdf')
      .buffer(true)

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/pdf')
    expect(Buffer.isBuffer(response.body)).toBe(true)
    expect((response.body as Buffer).length).toBe(0)
  })

  it('sanitises quotes and backslashes in the download file name', async () => {
    const app = express()
    app.get('/pdf', (_req, res) => sendPdf(res, Buffer.alloc(1), 'a"b\\c.pdf'))
    const response = await request(app).get('/pdf').buffer(true)

    expect(response.headers['content-disposition']).toBe(
      'inline; filename="abc.pdf"',
    )
  })
})