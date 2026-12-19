/**
 * Shared report presentation values.
 *
 * Both the PDF renderers and the browser preview model use these functions so
 * a pupil's report shows exactly the same names, dates, ordinals, weight labels
 * and section values everywhere. Keep this module free of PDFKit and browser
 * dependencies; it is pure data mapping.
 */

import type { AcademicColumnKey } from './layout.js'
import type { ReportSnapshot, SnapshotSubjectRow } from './snapshot.js'

export const GREETING_LINE_1 = 'Merry Christmas'
export const GREETING_LINE_2 = 'and a Prosperous New Year!'
export const REPORT_CARD_TITLE = 'REPORT CARD'
export const GRADING_HEADING = 'GRADING SCALE:'

export function formatDate(value: string | null): string {
  if (!value) {
    return 'N/A'
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)

  if (!match) {
    return value
  }

  return `${match[3]}/${match[2]}/${match[1]}`
}

function wholeNumberString(value: string): string {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value)

  if (!match) {
    return value
  }

  const [, sign = '', integerPart = '', fractionPart = ''] = match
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

export function display(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return 'N/A'
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return String(value)
    }

    return wholeNumberString(String(value))
  }

  return wholeNumberString(value)
}

export function safeText(value: string | null): string {
  return value && value.trim() !== '' ? value.trim() : ''
}

/**
 * Formats a saved subject position as an ordinal. The snapshot stores the
 * integer rank so historical reports keep the exact value that was released;
 * only the presentation changes here.
 */
export function formatOrdinal(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return 'N/A'
  }

  const rank = Math.trunc(value)
  const mod100 = Math.abs(rank) % 100
  const mod10 = Math.abs(rank) % 10
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? 'th'
      : mod10 === 1
        ? 'st'
        : mod10 === 2
          ? 'nd'
          : mod10 === 3
            ? 'rd'
            : 'th'

  return `${rank}${suffix}`
}

export function schoolAddress(snapshot: ReportSnapshot): string {
  return [snapshot.school.landmark, snapshot.school.address]
    .map((value) => safeText(value ?? null))
    .filter((value) => value !== '')
    .join('  •  ')
}

export function schoolContact(snapshot: ReportSnapshot): string {
  return [snapshot.school.phone, snapshot.school.email]
    .filter((value): value is string => Boolean(value && value.trim()))
    .join('  •  ')
}

/** Ordinary (non-seasonal) heading: "<TERM> REPORT CARD". */
export function reportHeading(snapshot: ReportSnapshot): string {
  return `${snapshot.academicTerm.name.toUpperCase()} REPORT CARD`
}

export function withWeight(
  score: string | null,
  weight: string | null,
  mixed: boolean,
): string {
  const value = display(score)
  return mixed && weight ? `${value} (${weight}%)` : value
}

export function academicRowValues(
  snapshot: ReportSnapshot,
  subject: SnapshotSubjectRow,
): Record<AcademicColumnKey, string> {
  const mixed = snapshot.academic.mixedSubjectWeights

  return {
    subject: subject.name,
    classScore: withWeight(subject.classScore, subject.weights?.sba ?? null, mixed),
    examScore: withWeight(subject.examScore, subject.weights?.exam ?? null, mixed),
    totalScore: display(subject.totalScore),
    grade: safeText(subject.grade),
    remark: subject.remark ?? '',
  }
}

/** Values of the four summary cells, in SUMMARY_CELLS order. */
export function summaryValues(snapshot: ReportSnapshot): string[] {
  return [
    snapshot.academic.aggregate.policy === 'NONE'
      ? 'N/A'
      : display(snapshot.academic.aggregate.display),
    display(snapshot.academic.average),
    snapshot.attendance.display,
    display(snapshot.academic.total),
  ]
}

export interface RemarkBoxValue {
  label: string
  value: string
}

/** The four remark panels, in reading order. */
export function remarkBoxes(snapshot: ReportSnapshot): RemarkBoxValue[] {
  return [
    { label: "TEACHER'S REMARKS", value: safeText(snapshot.remarks.teacher) },
    { label: 'ATTITUDE', value: safeText(snapshot.remarks.attitude) },
    { label: 'INTEREST', value: safeText(snapshot.remarks.interest) },
    { label: 'CONDUCT', value: safeText(snapshot.remarks.conduct) },
  ]
}

export interface GradingBandValue {
  gradeLabel: string
  minScore: string
  maxScore: string
  remark: string
}

/** Grading bands paired two-per-row exactly as the PDFs print them. */
export function gradingRowsFor(snapshot: ReportSnapshot): GradingBandValue[][] {
  const bands = snapshot.academic.grading.bands
  const rows: GradingBandValue[][] = []

  for (let index = 0; index < bands.length; index += 2) {
    rows.push(
      bands.slice(index, index + 2).map((band) => ({
        gradeLabel: band.gradeLabel,
        minScore: band.minScore,
        maxScore: band.maxScore,
        remark: band.remark,
      })),
    )
  }

  return rows
}

export function gradingBandLabel(band: GradingBandValue): string {
  return `${band.gradeLabel}: ${band.minScore} - ${band.maxScore}`
}

/** Fixed footer text, identical in both PDF templates and the web preview. */
export const FOOTER_TEXT = 'Generated by Wisegrade • Contact: 233(0)549630339.'

export function footerText(): string {
  return FOOTER_TEXT
}
