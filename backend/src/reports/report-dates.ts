export const REPORT_DATE_ORDER_MESSAGE =
  'Reopening date must be later than the closing date.'

/** Lexical YYYY-MM-DD comparison matches chronological order. */
export function reportDateOrderError(
  closingDate: string | null | undefined,
  reopeningDate: string | null | undefined,
): string | null {
  const closing = closingDate?.trim() ?? ''
  const reopening = reopeningDate?.trim() ?? ''

  if (closing !== '' && reopening !== '' && reopening <= closing) {
    return REPORT_DATE_ORDER_MESSAGE
  }

  return null
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isValidIsoDate(value: string | null | undefined): boolean {
  const text = value?.trim() ?? ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)

  if (!match) {
    return false
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}
