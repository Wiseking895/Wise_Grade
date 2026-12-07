import { describe, expect, it } from 'vitest'
import {
  PRINTER_ACCESS_CODE_LENGTH,
  formatPrinterAccessCode,
  generatePrinterAccessCode,
  hashPrinterAccessCode,
  normalizePrinterAccessCode,
} from '../src/printer/codes.js'

const CANONICAL = /^[0-9A-HJKMNP-TV-Z]{16}$/

describe('external printer access codes', () => {
  it('generates canonical 16-character codes with at least 80 bits of entropy', () => {
    expect(PRINTER_ACCESS_CODE_LENGTH).toBe(16)

    const codes = new Set<string>()

    for (let index = 0; index < 500; index += 1) {
      const code = generatePrinterAccessCode()
      expect(code).toMatch(CANONICAL)
      expect(code).toHaveLength(16)
      codes.add(code)
    }

    // 500 CSPRNG draws from an 80-bit space must all be distinct.
    expect(codes.size).toBe(500)
  })

  it('never emits ambiguous characters', () => {
    for (let index = 0; index < 200; index += 1) {
      expect(generatePrinterAccessCode()).not.toMatch(/[ILOU]/)
    }
  })

  it('formats, normalizes and hashes the same canonical value', () => {
    const code = 'ABCD2345JKMN6789'
    const formatted = formatPrinterAccessCode(code)

    expect(formatted).toBe('ABCD-2345-JKMN-6789')
    expect(normalizePrinterAccessCode(formatted)).toBe(code)
    expect(normalizePrinterAccessCode(formatted.toLowerCase())).toBe(code)
    expect(normalizePrinterAccessCode(`  ${formatted.replace(/-/g, ' ')}  `)).toBe(
      code,
    )
    expect(hashPrinterAccessCode(code)).toBe(hashPrinterAccessCode(code))
    expect(hashPrinterAccessCode(code)).not.toContain(code)
    expect(hashPrinterAccessCode(code)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads ambiguous typed characters as their Crockford equivalents', () => {
    // I and L read as 1, O reads as 0. Z is a real alphabet character and is
    // preserved rather than remapped.
    expect(normalizePrinterAccessCode('OIL2-3456-JKMN-7849')).toBe(
      '01123456JKMN7849',
    )
    expect(normalizePrinterAccessCode('ABCD-Z345-JKMN-6789')).toBe(
      'ABCDZ345JKMN6789',
    )
  })

  it('rejects codes that are the wrong length or contain excluded letters', () => {
    expect(normalizePrinterAccessCode('')).toBeNull()
    expect(normalizePrinterAccessCode('ABCD-2345-JKMN-678')).toBeNull()
    expect(normalizePrinterAccessCode('ABCD-2345-JKMN-67890')).toBeNull()
    expect(normalizePrinterAccessCode('ABCD-2345-JKMN-678U')).toBeNull()
    expect(normalizePrinterAccessCode('pupil-admission-123')).toBeNull()
  })
})
