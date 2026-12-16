/**
 * NaCCA Common Core Programme (CCP) proficiency levels.
 *
 * Basic School report cards print the applicable CCP level in the subject
 * REMARK column while the school's own configured grade stays in the GRADE
 * column. The levels are descriptive only: they never feed the aggregate,
 * average, total or any other academic calculation.
 *
 * Published CCP bands:
 *
 *   >= 80       HP  Highly Proficient
 *   >= 68 < 80  P   Proficient
 *   >= 54 < 68  AP  Approaching Proficiency
 *   >= 40 < 54  D   Developing
 *   < 40        E   Emerging
 */

import { isEarlyYearsClass } from './early-years.js'

export type NaccaCcpLevel = 'HP' | 'P' | 'AP' | 'D' | 'E'

export interface NaccaCcpDescriptor {
  level: NaccaCcpLevel
  label: string
}

export const NACCA_CCP_SCALE = [
  {
    minScore: '80.00',
    maxScore: '100.00',
    level: 'HP',
    label: 'Highly Proficient',
    sortOrder: 0,
  },
  {
    minScore: '68.00',
    maxScore: '79.99',
    level: 'P',
    label: 'Proficient',
    sortOrder: 1,
  },
  {
    minScore: '54.00',
    maxScore: '67.99',
    level: 'AP',
    label: 'Approaching Proficiency',
    sortOrder: 2,
  },
  {
    minScore: '40.00',
    maxScore: '53.99',
    level: 'D',
    label: 'Developing',
    sortOrder: 3,
  },
  {
    minScore: '0.00',
    maxScore: '39.99',
    level: 'E',
    label: 'Emerging',
    sortOrder: 4,
  },
] as const satisfies ReadonlyArray<{
  minScore: string
  maxScore: string
  level: NaccaCcpLevel
  label: string
  sortOrder: number
}>

/** Normalizes a structured class level for tolerant matching. */
function normalizeLevel(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Structured levels that identify a Basic School class: Basic 1-9, Primary
 * 1-6, JHS/JSS 1-3 and common equivalents. Matching is on the stored `level`
 * field only; class names are never consulted here.
 */
const BASIC_SCHOOL_LEVEL =
  /^(basic[1-9]?|primary[1-6]?|upperprimary[1-6]?|lowerprimary[1-6]?|jhs[1-3]?|jss[1-3]?|junior[1-3]?|juniorhigh[1-3]?|middle[1-4]?)$/

/**
 * Returns true only for Basic School classes, determined from the structured
 * class level. Creche, Nursery, Kindergarten and other preschool classes are
 * always excluded, even if a malformed level happens to contain "basic".
 */
export function isBasicSchoolClass(input: {
  name?: string | null
  level?: string | null
}): boolean {
  // The class name remains authoritative for early years (as before), so a
  // Basic School class with a malformed level is never treated as preschool.
  if (isEarlyYearsClass(input)) {
    return false
  }

  const level = normalizeLevel(input.level)

  return level !== '' && BASIC_SCHOOL_LEVEL.test(level)
}

/**
 * Classifies an unrounded final subject score out of 100. Missing scores and
 * out-of-range values are rejected rather than clamped.
 */
export function naccaPerformance(
  score: number | string | null | undefined,
): NaccaCcpDescriptor | null {
  if (score === null || score === undefined) {
    return null
  }

  const numeric = typeof score === 'number' ? score : Number(score)

  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) {
    return null
  }

  if (numeric >= 80) {
    return { level: 'HP', label: 'Highly Proficient' }
  }

  if (numeric >= 68) {
    return { level: 'P', label: 'Proficient' }
  }

  if (numeric >= 54) {
    return { level: 'AP', label: 'Approaching Proficiency' }
  }

  if (numeric >= 40) {
    return { level: 'D', label: 'Developing' }
  }

  return { level: 'E', label: 'Emerging' }
}

/** Convenience wrapper returning the CCP level shown in the Remark column. */
export function naccaRemark(
  score: number | string | null | undefined,
): NaccaCcpLevel | null {
  return naccaPerformance(score)?.level ?? null
}
