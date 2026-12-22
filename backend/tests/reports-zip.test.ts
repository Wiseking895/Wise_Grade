import { describe, expect, it } from 'vitest'
import {
  buildZipArchive,
  reportArchiveFolder,
  safeZipName,
  safeZipPath,
} from '../src/reports/zip.js'

interface ParsedEntry {
  name: string
  data: string
}

/** Minimal reader for the store-only archives produced by `buildZipArchive`. */
function readZip(buffer: Buffer): ParsedEntry[] {
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  const eocd = buffer.lastIndexOf(endSignature)
  expect(eocd).toBeGreaterThanOrEqual(0)

  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries: ParsedEntry[] = []

  for (let index = 0; index < count; index += 1) {
    expect(buffer.readUInt32LE(offset)).toBe(0x02014b50)

    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString('utf8')

    expect(buffer.readUInt32LE(localOffset)).toBe(0x04034b50)
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const compressedSize = buffer.readUInt32LE(localOffset + 18)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const data = buffer
      .subarray(dataStart, dataStart + compressedSize)
      .toString('utf8')

    entries.push({ name, data })
    offset += 46 + nameLength + extraLength + commentLength
  }

  return entries
}

describe('report ZIP archive', () => {
  it('stores each report as an individual file', () => {
    const archive = buildZipArchive([
      { name: 'Ada Lovelace - ADM-001.pdf', data: Buffer.from('%PDF-ada') },
      { name: 'Grace Hopper - ADM-002.pdf', data: Buffer.from('%PDF-grace') },
    ])

    expect(archive.subarray(0, 2).toString()).toBe('PK')
    const entries = readZip(archive)

    expect(entries).toEqual([
      { name: 'Ada Lovelace - ADM-001.pdf', data: '%PDF-ada' },
      { name: 'Grace Hopper - ADM-002.pdf', data: '%PDF-grace' },
    ])
  })

  it('refuses to build an empty archive', () => {
    expect(() => buildZipArchive([])).toThrow(/empty/i)
  })

  it('sanitises unsafe file names so entries stay inside the archive', () => {
    expect(safeZipName('../evil/../../report.pdf')).toBe('..-evil-..-..-report.pdf')
    expect(safeZipName('   ')).toBe('report')
    expect(safeZipName('', 'fallback')).toBe('fallback')
    expect(safeZipName('Pupil: 1/2 * "quoted"')).toBe('Pupil- 1-2 - -quoted-')
  })

  it('preserves canonical nested archive paths while sanitising each segment', () => {
    expect(safeZipPath('Wise Grade - School - Year - Term/Basic 6/Ada.pdf')).toBe(
      'Wise Grade - School - Year - Term/Basic 6/Ada.pdf',
    )
    expect(safeZipPath('../evil/../../Ada.pdf')).toBe('evil/Ada.pdf')
    expect(safeZipPath('School\\Term/../Class/Ada.pdf')).toBe(
      'School/Term/Class/Ada.pdf',
    )
    expect(
      reportArchiveFolder({
        schoolName: 'Green Valley: Academy',
        academicYearName: '2025/2026',
        academicTermName: 'Term 1',
        className: 'Basic 6',
      }),
    ).toBe(
      'Wise Grade - Green Valley- Academy - 2025-2026 - Term 1/Basic 6',
    )
    expect(reportArchiveFolder({})).toBe(
      'Wise Grade - School - Academic Year - Term/Class',
    )

    const archive = buildZipArchive([
      {
        name: 'Wise Grade - School - Year - Term/Basic 6/Ada.pdf',
        data: Buffer.from('%PDF-ada'),
      },
    ])
    expect(readZip(archive)).toEqual([
      {
        name: 'Wise Grade - School - Year - Term/Basic 6/Ada.pdf',
        data: '%PDF-ada',
      },
    ])
  })
})
