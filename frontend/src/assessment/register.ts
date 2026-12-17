/**
 * Pure helpers for the SBA register presentation.
 *
 * These helpers only group configured components, validate a single score cell
 * and sum raw marks for display. Scaled contributions, final scores, grades
 * and remarks remain the backend's responsibility; the editable grid preview
 * mirrors the backend formula and is replaced by the server response on save.
 */

export type RegisterCategory = 'SBA' | 'EXAM'

export interface RegisterComponentLike {
  id: string
  category: RegisterCategory
  name: string
  sortOrder: number
  maximumScore: string
  weightPercent: string
}

export interface SplitComponents<T extends RegisterComponentLike> {
  sba: T[]
  exam: T[]
}

export function splitComponents<T extends RegisterComponentLike>(
  components: readonly T[],
): SplitComponents<T> {
  const sorted = [...components].sort(
    (left, right) =>
      left.sortOrder - right.sortOrder || left.name.localeCompare(right.name),
  )

  return {
    sba: sorted.filter((component) => component.category === 'SBA'),
    exam: sorted.filter((component) => component.category === 'EXAM'),
  }
}

export type ScoreInputState = 'missing' | 'valid' | 'invalid'

export interface ScoreInputResult {
  state: ScoreInputState
  value: number | null
  message: string | null
}

/**
 * Score entry accepts up to two decimal places while typing. A trailing dot
 * (`12.`) and a leading dot (`.5`) are intermediate forms that stay valid so
 * the input never flashes an error mid-decimal; blur/save normalises them.
 */
const SCORE_INPUT_PATTERN = /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/
const WHOLE_NUMERIC_PATTERN = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/

function roundedWholeText(value: string): string {
  const match = WHOLE_NUMERIC_PATTERN.exec(value)

  if (!match) {
    return value
  }

  const [
    ,
    sign = '',
    wholePart = '',
    wholeFraction = '',
    leadingFraction = '',
  ] = match
  const integerPart = wholePart || '0'
  const fractionPart =
    wholePart !== '' ? (wholeFraction ?? '') : (leadingFraction ?? '')
  let rounded = integerPart.replace(/^0+(?=\d)/, '') || '0'

  if ((fractionPart.charAt(0) ?? '') >= '5') {
    const digits = rounded.split('')
    let carry = 1

    for (let index = digits.length - 1; index >= 0 && carry === 1; index -= 1) {
      const digit = Number(digits[index]) + carry

      if (digit >= 10) {
        digits[index] = '0'
      } else {
        digits[index] = String(digit)
        carry = 0
      }
    }

    if (carry === 1) {
      digits.unshift('1')
    }

    rounded = digits.join('')
  }

  const isZero = /^0+$/.test(rounded)
  return `${sign === '-' && !isZero ? '-' : ''}${rounded}`
}

function roundedWholeNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return '0'
  }

  const rounded = Math.sign(value) * Math.floor(Math.abs(value) + 0.5)
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

/** Parses one entered score (including intermediate decimal forms) into hundredths. */
function toCenti(value: string): number | null {
  const text = value.trim()

  if (!SCORE_INPUT_PATTERN.test(text)) {
    return null
  }

  const normalized = text.startsWith('.') ? `0${text}` : text
  const [wholePart = '0', fractionPart = ''] = normalized.split('.')
  const whole = Number(wholePart)

  if (!Number.isSafeInteger(whole) || whole > Number.MAX_SAFE_INTEGER / 100) {
    return null
  }

  const centi = whole * 100 + Number(fractionPart.padEnd(2, '0') || '0')
  return Number.isSafeInteger(centi) ? centi : null
}

/**
 * Normalises a valid entered score to its saved whole-number string using
 * standard half-up rounding (12.5 -> 13, 12.4 -> 12, 15.0 -> 15).
 * Blanks become null (an omitted score); invalid text is returned trimmed so
 * the backend can reject it rather than silently changing it.
 */
export function normalizeScoreInput(value: string | undefined): string | null {
  if (value === undefined) {
    return null
  }

  const text = value.trim()

  if (text === '') {
    return null
  }

  return toCenti(text) === null ? text : roundedWholeText(text)
}

/**
 * Validates one score cell against the configured maximum.
 *
 * Blank means missing and is never coerced to zero. An explicit "0" is a real
 * score and remains valid. Decimals are accepted; the original numeric value
 * is checked against the maximum before any rounding happens on save.
 */
export function validateScoreInput(
  raw: string | undefined,
  maximumScore: string,
): ScoreInputResult {
  const text = raw?.trim() ?? ''

  if (text === '') {
    return { state: 'missing', value: null, message: null }
  }

  const maximum = toCenti(maximumScore)
  const valueCenti = toCenti(text)

  if (valueCenti === null) {
    return {
      state: 'invalid',
      value: null,
      message: /[.,]/.test(text)
        ? 'Enter a score from 0 upwards with at most two decimal places.'
        : 'Enter a score from 0 upwards.',
    }
  }

  if (maximum === null || maximum <= 0) {
    return {
      state: 'invalid',
      value: null,
      message: 'The component maximum is misconfigured.',
    }
  }

  if (valueCenti > maximum) {
    return {
      state: 'invalid',
      value: null,
      message: `Score cannot exceed the maximum of ${roundedWholeNumber(maximum / 100)}.`,
    }
  }

  return { state: 'valid', value: valueCenti / 100, message: null }
}

export interface CategoryRawTotal {
  /** Sum of valid entered marks, or null when no valid mark was entered. */
  enteredTotal: number | null
  /** Sum of the category's configured maxima. */
  maximum: number
  /** Sum of the category's configured weights. */
  weight: number
  missingCount: number
  invalidCount: number
  complete: boolean
}

/**
 * Sums the raw marks for one category. This is a display total only: the
 * backend recalculates every contribution and the final result on save.
 */
export function categoryRawTotal(
  components: readonly RegisterComponentLike[],
  values: Record<string, string>,
): CategoryRawTotal {
  let enteredCenti = 0
  let maximumCenti = 0
  let weightCenti = 0
  let entered = 0
  let missingCount = 0
  let invalidCount = 0

  for (const component of components) {
    const maximum = toCenti(component.maximumScore)
    const weight = toCenti(component.weightPercent)
    const raw = values[component.id]?.trim() ?? ''

    if (maximum !== null) {
      maximumCenti += maximum
    }

    if (weight !== null) {
      weightCenti += weight
    }

    if (raw === '') {
      missingCount += 1
      continue
    }

    // Stored marks may contain decimals (legacy or rounded-on-save input).
    // This read-only preview sums the entered values as-is and rounds only on
    // display; the backend rounds each valid score half-up when saving.
    const stored = toCenti(raw)

    if (stored === null || maximum === null || maximum <= 0 || stored > maximum) {
      invalidCount += 1
    } else {
      entered += 1
      enteredCenti += stored
    }
  }

  return {
    enteredTotal: entered > 0 ? enteredCenti / 100 : null,
    maximum: maximumCenti / 100,
    weight: weightCenti / 100,
    missingCount,
    invalidCount,
    complete:
      components.length > 0 && missingCount === 0 && invalidCount === 0,
  }
}

export interface RegisterReadiness {
  totalPupils: number
  completePupils: number
  incompletePupils: number
  invalidPupils: number
  canSubmit: boolean
  reason: string | null
}

export interface ReadinessPupil {
  pupilId: string
}

/**
 * Calculates local readiness from the current unsaved grid. It blocks the
 * submit dialog early; the backend remains the final authority.
 */
export function registerReadiness(
  components: readonly RegisterComponentLike[],
  pupils: readonly ReadinessPupil[],
  values: Record<string, Record<string, string>>,
): RegisterReadiness {
  let completePupils = 0
  let invalidPupils = 0

  for (const pupil of pupils) {
    const pupilValues = values[pupil.pupilId] ?? {}
    let invalid = false
    let missing = false

    for (const component of components) {
      const result = validateScoreInput(
        pupilValues[component.id],
        component.maximumScore,
      )

      if (result.state === 'invalid') {
        invalid = true
      } else if (result.state === 'missing') {
        missing = true
      }
    }

    if (invalid) {
      invalidPupils += 1
    } else if (missing) {
      continue
    } else {
      completePupils += 1
    }
  }

  const totalPupils = pupils.length
  const incompletePupils = totalPupils - completePupils
  const canSubmit = totalPupils > 0 && incompletePupils === 0

  return {
    totalPupils,
    completePupils,
    incompletePupils,
    invalidPupils,
    canSubmit,
    reason:
      totalPupils === 0
        ? 'There are no active pupils on this sheet.'
        : invalidPupils > 0
          ? `${invalidPupils} pupil${invalidPupils === 1 ? '' : 's'} have an invalid score.`
          : incompletePupils > 0
            ? `${incompletePupils} pupil${incompletePupils === 1 ? '' : 's'} still need one or more scores.`
            : null,
  }
}

export function isSubmissionLocked(
  status: 'DRAFT' | 'SUBMITTED' | 'RETURNED_FOR_CORRECTION' | 'ACCEPTED' | null,
): boolean {
  return status === 'SUBMITTED' || status === 'ACCEPTED'
}

/**
 * Resolves the next score cell for vertical keyboard movement. Returns null
 * for keys the grid does not handle (notably Tab, which keeps its native
 * left-to-right browser behaviour).
 */
export function scoreNavigationTarget(
  key: string,
  pupilIndex: number,
  componentIndex: number,
  rowCount: number,
  shiftKey = false,
): string | null {
  if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(key)) {
    return null
  }

  const offset =
    key === 'ArrowUp' || (key === 'Enter' && shiftKey) ? -1 : 1
  const targetIndex = Math.min(
    Math.max(pupilIndex + offset, 0),
    Math.max(rowCount - 1, 0),
  )

  return `score-${targetIndex}-${componentIndex}`
}

/** Printed values are whole numbers; a real zero stays 0, a blank stays blank. */
export function printableScore(raw: string | undefined): string {
  const text = raw?.trim() ?? ''

  return text === '' ? '' : roundedWholeText(text)
}
