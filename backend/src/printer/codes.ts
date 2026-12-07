import { randomInt } from 'node:crypto'
import { hashToken } from '../auth/tokens.js'

/**
 * External printer access codes use Crockford-style Base32.
 *
 * The alphabet excludes I, L, O and U so a code read from a printed invitation
 * can be typed back without ambiguity:
 *
 *   0-9 A-H J K M N P-T V-Z
 *
 * A code is 16 characters (four groups of four) = 80 bits of entropy. That is
 * far stronger than the 7-character subject-teacher code because this code is
 * reachable from the public internet. Only the canonical 16-character form is
 * ever hashed, and only the hash is stored.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const GROUP_SIZE = 4
const GROUP_COUNT = 4

export const PRINTER_ACCESS_CODE_LENGTH = GROUP_SIZE * GROUP_COUNT

const CANONICAL_PATTERN = new RegExp(
  `^[${ALPHABET}]{${PRINTER_ACCESS_CODE_LENGTH}}$`,
)

/** Generates one CSPRNG-backed access code in canonical (unformatted) form. */
export function generatePrinterAccessCode(): string {
  let code = ''

  for (let index = 0; index < PRINTER_ACCESS_CODE_LENGTH; index += 1) {
    // `randomInt` uses the platform CSPRNG and avoids modulo bias.
    code += ALPHABET[randomInt(0, ALPHABET.length)] as string
  }

  return code
}

/** Groups a canonical code for display: ABCD-EFGH-JKMN-PQRS. */
export function formatPrinterAccessCode(code: string): string {
  const groups: string[] = []

  for (let index = 0; index < code.length; index += GROUP_SIZE) {
    groups.push(code.slice(index, index + GROUP_SIZE))
  }

  return groups.join('-')
}

/**
 * Canonicalises what the printer typed.
 *
 * Hyphens, spaces and lower-case letters are accepted. I/L are read as 1 and O
 * as 0, matching the Crockford convention. Anything that still does not match
 * the canonical alphabet/length returns null so invalid input is rejected
 * rather than silently repaired.
 */
export function normalizePrinterAccessCode(value: string): string | null {
  const compact = value
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0')

  return CANONICAL_PATTERN.test(compact) ? compact : null
}

/** Only the SHA-256 hash of a normalized access code is stored or compared. */
export function hashPrinterAccessCode(code: string): string {
  return hashToken(code)
}
