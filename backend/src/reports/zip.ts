/**
 * Minimal dependency-free ZIP writer for bulk report downloads.
 *
 * Report PDFs are already compressed, so every entry is stored (compression
 * method 0). This keeps the implementation small and deterministic while
 * remaining a valid ZIP archive that Windows Explorer, macOS Archive Utility
 * and every browser accept. Stored entries require an accurate CRC-32, which is
 * computed here without an external dependency.
 */

export interface ZipEntry {
  /** File name inside the archive, including the `.pdf` extension. */
  name: string
  data: Buffer
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)

  for (let index = 0; index < 256; index += 1) {
    let value = index

    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }

    table[index] = value >>> 0
  }

  return table
})()

export function zipCrc32(data: Buffer): number {
  return crc32(data)
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff

  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  }

  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { time: number; date: number } {
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2)
  const day =
    (((date.getFullYear() - 1980) & 0x7f) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate()

  return { time, date: day }
}

/**
 * Sanitises a caller-supplied file name so it can never escape the archive
 * directory or include characters that break ZIP readers.
 */
export function safeZipName(value: string, fallback = 'report'): string {
  const withoutControls = Array.from(value)
    .map((char) => (char.charCodeAt(0) < 32 ? '-' : char))
    .join('')
  const cleaned = withoutControls
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()

  return cleaned.length > 0 ? cleaned.slice(0, 150) : fallback
}

/**
 * Sanitises a nested archive path while preserving the folder separators that
 * give bulk exports the canonical `Wise Grade - School - Year - Term/Class/`
 * structure. Every segment is sanitised independently so a crafted pupil or
 * school name can never escape the archive directory.
 */
export function safeZipPath(value: string, fallback = 'report'): string {
  const segments = value
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .map((segment) => safeZipName(segment, fallback))
    .filter((segment) => segment.length > 0)

  if (segments.length === 0) {
    return safeZipName(fallback)
  }

  return segments.join('/').slice(0, 480)
}

export interface ReportArchivePathInput {
  schoolName?: string | null
  academicYearName?: string | null
  academicTermName?: string | null
  className?: string | null
}

/**
 * Canonical bulk-export folder:
 * `Wise Grade - School - Academic Year - Term/Class/`.
 */
export function reportArchiveFolder(input: ReportArchivePathInput): string {
  const school = safeZipName(input.schoolName ?? '', 'School')
  const year = safeZipName(input.academicYearName ?? '', 'Academic Year')
  const term = safeZipName(input.academicTermName ?? '', 'Term')
  const klass = safeZipName(input.className ?? '', 'Class')
  return safeZipPath(`Wise Grade - ${school} - ${year} - ${term}/${klass}`)
}

export interface ZipSegmentDescriptor {
  /** Sanitised file name stored inside the archive. */
  name: string
  crc32: number
  byteSize: number
  /** Offset of this entry's local header from the start of the archive. */
  localOffset: number
  /** Exact number of bytes in the stored local-header segment. */
  localSize: number
}

/**
 * Builds one stored ZIP entry as an independent segment. Persisting each
 * segment separately lets the archive worker package hundreds of PDFs without
 * ever holding the whole archive in memory.
 */
export function buildZipSegment(
  entry: ZipEntry,
  localOffset: number,
): { segment: Buffer; descriptor: ZipSegmentDescriptor } {
  const name = Buffer.from(safeZipPath(entry.name), 'utf8')
  const data = entry.data
  const crc = crc32(data)
  const { time, date } = dosDateTime(new Date())

  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x0800, 6)
  local.writeUInt16LE(0, 8)
  local.writeUInt16LE(time, 10)
  local.writeUInt16LE(date, 12)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  local.writeUInt16LE(0, 28)

  return {
    segment: Buffer.concat([local, name, data]),
    descriptor: {
      name: safeZipPath(entry.name),
      crc32: crc,
      byteSize: data.length,
      localOffset,
      localSize: local.length + name.length + data.length,
    },
  }
}

/**
 * Builds the central directory and end-of-central-directory record for
 * previously stored local segments. The result is persisted as the final ZIP
 * segment and concatenated after every entry segment during download.
 */
export function buildZipCentralSegment(
  descriptors: ZipSegmentDescriptor[],
): Buffer {
  if (descriptors.length === 0) {
    throw new Error('Cannot build an empty ZIP archive')
  }

  const { time, date } = dosDateTime(new Date())
  const parts: Buffer[] = []
  let centralSize = 0

  for (const descriptor of descriptors) {
    const name = Buffer.from(safeZipPath(descriptor.name), 'utf8')
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(descriptor.crc32, 16)
    central.writeUInt32LE(descriptor.byteSize, 20)
    central.writeUInt32LE(descriptor.byteSize, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(descriptor.localOffset, 42)
    parts.push(central, name)
    centralSize += central.length + name.length
  }

  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(descriptors.length, 8)
  end.writeUInt16LE(descriptors.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(
    descriptors.reduce(
      (total, descriptor) => total + descriptor.localSize,
      0,
    ),
    16,
  )
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...parts, end])
}

export function buildZipArchive(entries: ZipEntry[]): Buffer {
  if (entries.length === 0) {
    throw new Error('Cannot build an empty ZIP archive')
  }

  const { time, date } = dosDateTime(new Date())
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(safeZipPath(entry.name), 'utf8')
    const data = entry.data
    const crc = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0) // local file header signature
    local.writeUInt16LE(20, 4) // version needed to extract
    local.writeUInt16LE(0x0800, 6) // UTF-8 file name
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18) // compressed size
    local.writeUInt32LE(data.length, 22) // uncompressed size
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28) // extra field length

    localParts.push(local, name, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0) // central directory signature
    central.writeUInt16LE(20, 4) // version made by
    central.writeUInt16LE(20, 6) // version needed
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10) // stored
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30) // extra length
    central.writeUInt16LE(0, 32) // comment length
    central.writeUInt16LE(0, 34) // disk number start
    central.writeUInt16LE(0, 36) // internal attributes
    central.writeUInt32LE(0, 38) // external attributes
    central.writeUInt32LE(offset, 42) // local header offset

    centralParts.push(central, name)
    offset += local.length + name.length + data.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0) // end of central directory signature
  end.writeUInt16LE(0, 4) // this disk
  end.writeUInt16LE(0, 6) // disk with central directory
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20) // comment length

  return Buffer.concat([...localParts, centralDirectory, end])
}
