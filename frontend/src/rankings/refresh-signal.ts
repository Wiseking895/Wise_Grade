/**
 * Lightweight in-app signal that saved assessment scores changed.
 *
 * Score entry (draft auto-save), submission and School Admin review dispatch
 * this event after a successful request so the existing rankings provider and
 * admin Ranking page refresh through their existing throttled loader. It never
 * carries scores, pupil data or credentials and creates no second data source.
 */
export const RANKINGS_REFRESH_EVENT = 'gradely:rankings-updated'

export function notifyRankingsChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(RANKINGS_REFRESH_EVENT))
}
