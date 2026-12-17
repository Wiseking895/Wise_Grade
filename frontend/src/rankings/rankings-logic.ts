import type { ClassRankingPupil, RankingStatus } from './types'

export const RANKINGS_PAGE_SIZE = 10

export interface RankingPage<T> {
  items: T[]
  page: number
  totalPages: number
  totalItems: number
  startIndex: number
  endIndex: number
}

/** Searches the loaded official row set by full name or admission number. */
export function filterRankingPupils(
  pupils: ClassRankingPupil[],
  query: string,
): ClassRankingPupil[] {
  const needle = query.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!needle) return pupils

  return pupils.filter((pupil) => {
    const name = pupil.fullName.toLowerCase().replace(/\s+/g, ' ')
    const admission = pupil.admissionNumber.toLowerCase()
    return name.includes(needle) || admission.includes(needle)
  })
}

/** Clamps the requested page to the available rows and returns that page. */
export function paginateRankingPupils<T>(
  items: T[],
  requestedPage: number,
  pageSize = RANKINGS_PAGE_SIZE,
): RankingPage<T> {
  const size = Math.max(1, Math.floor(pageSize))
  const totalItems = items.length
  const totalPages = Math.max(1, Math.ceil(totalItems / size))
  const safeRequested = Number.isFinite(requestedPage)
    ? Math.floor(requestedPage)
    : 1
  const page = Math.min(Math.max(1, safeRequested), totalPages)
  const start = (page - 1) * size
  const pageItems = items.slice(start, start + size)

  return {
    items: pageItems,
    page,
    totalPages,
    totalItems,
    startIndex: totalItems === 0 ? 0 : start + 1,
    endIndex: totalItems === 0 ? 0 : start + pageItems.length,
  }
}

export const AWAITING_SUFFICIENT_SCORES_LABEL = 'Awaiting sufficient scores'
/** Backward-compatible alias for the single explicit awaiting-scores label. */
export const INSUFFICIENT_ASSESSMENT_LABEL = AWAITING_SUFFICIENT_SCORES_LABEL
export const RANKING_DISABLED_LABEL = 'Ranking disabled'

/** Text position label; colour is never the sole carrier of rank meaning. */
export function positionText(
  pupil: Pick<ClassRankingPupil, 'eligible' | 'position'>,
  rankingEnabled: boolean,
): string {
  if (!pupil.eligible) return AWAITING_SUFFICIENT_SCORES_LABEL
  if (!rankingEnabled) return RANKING_DISABLED_LABEL
  if (pupil.position === null) return AWAITING_SUFFICIENT_SCORES_LABEL
  return `#${pupil.position}`
}

export function rankingStatusLabel(status: RankingStatus): string {
  return status === 'FINAL' ? 'FINAL' : 'PROVISIONAL'
}

/**
 * Explains the status of the same ranking in plain language. It never implies
 * acceptance is required before a provisional position is shown.
 */
export function rankingStatusDescription(
  status: RankingStatus,
  comparisonSubjectCount: number,
): string {
  const basis =
    comparisonSubjectCount > 0
      ? `${comparisonSubjectCount} ${
          comparisonSubjectCount === 1 ? 'subject' : 'subjects'
        } with saved scores`
      : 'no subjects with saved scores yet'

  return status === 'FINAL'
    ? `Final ranking: every active subject result has been accepted (${basis}).`
    : `Provisional ranking: calculated from the latest saved scores (${basis}); results are still awaiting completion or acceptance.`
}

/** Renders a real score value or an explicit unavailable label, never a dash. */
export function scoreText(
  value: string | null,
  options: { suffix?: string; unavailable?: string } = {},
): string {
  if (value === null) return options.unavailable ?? 'Not available'
  return `${value}${options.suffix ?? ''}`
}

export function tiePolicyText(
  policy: 'COMPETITION' | 'DENSE' | 'ORDINAL',
): string {
  switch (policy) {
    case 'COMPETITION':
      return 'Competition (1, 2, 2, 4)'
    case 'DENSE':
      return 'Dense (1, 2, 2, 3)'
    case 'ORDINAL':
      return 'Ordinal (1, 2, 3, 4)'
  }
}

export function phaseLabel(phase: 'TOP' | 'LAST'): string {
  return phase === 'TOP' ? 'TOP 5' : 'LAST 5'
}
