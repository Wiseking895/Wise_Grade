export const REPORT_DATE_ORDER_MESSAGE =
  'Reopening date must be later than the closing date.'

export const INVALID_CALENDAR_DATE_MESSAGE = 'Enter a valid calendar date.'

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

/**
 * Report settings and inputs store YYYY-MM-DD dates. Lexical order matches
 * chronological order, and an incomplete pair is allowed until both are set.
 */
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
