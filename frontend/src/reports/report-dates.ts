export const REPORT_DATE_ORDER_MESSAGE =
  'Reopening date must be later than the closing date.'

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
