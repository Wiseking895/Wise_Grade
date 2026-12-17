import type { SchoolRole } from '../auth/types'
import type { ClassRankingPupil, ClassRankingsResult } from './types'

export const WIDGET_SLOT_MS = 30_000
export const WIDGET_TICK_MS = 250
export const WIDGET_POLL_MS = 60_000
export const TOP_WINDOW = 5
export const LAST_WINDOW = 5
/** Kept for compatibility with callers describing the historical threshold. */
export const SMALL_CLASS_LIMIT = 10
export const WIDGET_EMPTY_MESSAGE =
  'Rankings will appear once assessment scores are available.'

export type RankingPhase = 'TOP' | 'LAST'

export interface WidgetSlot {
  pupil: ClassRankingPupil
  phase: RankingPhase
  /** 1-based position inside the phase sequence. */
  order: number
  phaseSize: number
}

export interface PlaybackState {
  index: number
  startedAt: number
}

export interface WidgetFrame {
  slot: WidgetSlot
  index: number
  elapsedMs: number
  remainingMs: number
  remainingSeconds: number
  progress: number
  slotStartedAt: number
}

/**
 * Builds the widget's official display sequence without changing rank order.
 *
 * - Ranked pupils arrive in the backend's official order (tie policy applied).
 * - TOP shows the first five pupils (or every ranked pupil when the class has
 *   five or fewer ranked pupils).
 * - LAST shows the lowest-ranked five remaining pupils from lowest position
 *   upward. Classes with six to nine ranked pupils therefore show the first
 *   five in TOP and the remaining pupils in LAST, without duplicates.
 * - Ineligible pupils are never shown in the widget.
 */
export function buildWidgetSlots(
  rankings: Pick<ClassRankingsResult, 'pupils' | 'rankingEnabled'> | null,
): WidgetSlot[] {
  if (!rankings?.rankingEnabled) return []

  const ranked = rankings.pupils.filter(
    (pupil): pupil is ClassRankingPupil & { position: number } =>
      pupil.eligible && pupil.position !== null,
  )

  if (ranked.length === 0) return []

  const top = ranked.slice(0, TOP_WINDOW)
  const topIds = new Set(top.map((pupil) => pupil.pupilId))
  const lastAscending = ranked
    .slice(-LAST_WINDOW)
    .filter((pupil) => !topIds.has(pupil.pupilId))
    .reverse()

  return [
    ...top.map((pupil, index) => ({
      pupil,
      phase: 'TOP' as const,
      order: index + 1,
      phaseSize: top.length,
    })),
    ...lastAscending.map((pupil, index) => ({
      pupil,
      phase: 'LAST' as const,
      order: index + 1,
      phaseSize: lastAscending.length,
    })),
  ]
}

/** Message shown in place of pupil cards when no eligible rankings exist. */
export function widgetEmptyMessage(
  rankings: Pick<ClassRankingsResult, 'pupils' | 'rankingEnabled' | 'onRoll'> | null,
): string {
  if (!rankings) return WIDGET_EMPTY_MESSAGE
  if (!rankings.rankingEnabled) {
    return 'Ranking is disabled for this school and term.'
  }
  if (rankings.pupils.length === 0) {
    return rankings.onRoll === 0
      ? 'No pupils are enrolled in this class yet.'
      : WIDGET_EMPTY_MESSAGE
  }
  return WIDGET_EMPTY_MESSAGE
}

/**
 * Advances the 30-second deterministic playback to `now`, looping over all
 * slots. A clock that moved backwards restarts the current slot cleanly.
 */
export function advancePlayback(
  state: PlaybackState,
  slotCount: number,
  now: number,
): PlaybackState {
  if (slotCount <= 0) return { index: 0, startedAt: now }

  const startedAt =
    Number.isFinite(state.startedAt) && state.startedAt <= now
      ? state.startedAt
      : now
  const elapsed = now - startedAt
  const steps = Math.floor(elapsed / WIDGET_SLOT_MS)
  const index =
    (((state.index + steps) % slotCount) + slotCount) % slotCount

  return {
    index,
    startedAt: startedAt + steps * WIDGET_SLOT_MS,
  }
}

export function frameForSlots(
  slots: WidgetSlot[],
  state: PlaybackState,
  now: number,
): WidgetFrame | null {
  if (slots.length === 0) return null

  const next = advancePlayback(state, slots.length, now)
  const elapsedMs = Math.max(0, now - next.startedAt)
  const remainingMs = Math.max(0, WIDGET_SLOT_MS - elapsedMs)
  const slot = slots[next.index % slots.length]!

  return {
    slot,
    index: next.index,
    elapsedMs,
    remainingMs,
    remainingSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    progress: Math.min(1, Math.max(0, elapsedMs / WIDGET_SLOT_MS)),
    slotStartedAt: next.startedAt,
  }
}

/**
 * Stateful playback holder. Context changes (school/class/term) reset to the
 * first slot; same-context data refreshes update the pupil data in place and
 * never restart the current slot or its 30-second clock.
 */
export class RankingsPlayback {
  private slots: WidgetSlot[] = []
  private contextKey = ''
  private state: PlaybackState = { index: 0, startedAt: 0 }

  constructor(slots: WidgetSlot[] = [], contextKey = '', now = Date.now()) {
    this.update(slots, contextKey, now)
  }

  update(slots: WidgetSlot[], contextKey: string, now = Date.now()): void {
    const hadSlots = this.slots.length > 0
    const contextChanged = contextKey !== this.contextKey
    this.slots = slots
    this.contextKey = contextKey

    // Start the first slot at full duration whenever playback begins (no
    // previous slots) or the class/year/term/school context changes. Ordinary
    // data refreshes keep the current slot and its elapsed time.
    if (
      contextChanged ||
      !hadSlots ||
      slots.length === 0 ||
      !Number.isFinite(this.state.startedAt)
    ) {
      this.state = { index: 0, startedAt: now }
      return
    }

    this.state = advancePlayback(this.state, slots.length, now)
  }

  frame(now = Date.now()): WidgetFrame | null {
    if (this.slots.length === 0) return null
    this.state = advancePlayback(this.state, this.slots.length, now)
    return frameForSlots(this.slots, this.state, now)
  }

  get currentState(): PlaybackState {
    return { ...this.state }
  }
}

/**
 * Drives the shared playback holder with a real interval. Kept separate from
 * data polling: polls only replace slot data while this clock keeps ticking.
 */
export class RankingsPlaybackClock {
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly playback: RankingsPlayback
  private readonly getSlots: () => WidgetSlot[]
  private readonly getContextKey: () => string
  private readonly onFrame: (frame: WidgetFrame | null) => void
  private readonly now: () => number
  private readonly intervalMs: number

  constructor(
    playback: RankingsPlayback,
    getSlots: () => WidgetSlot[],
    getContextKey: () => string,
    onFrame: (frame: WidgetFrame | null) => void,
    now: () => number = () => Date.now(),
    intervalMs = WIDGET_TICK_MS,
  ) {
    this.playback = playback
    this.getSlots = getSlots
    this.getContextKey = getContextKey
    this.onFrame = onFrame
    this.now = now
    this.intervalMs = intervalMs
  }

  start(): void {
    this.stop()
    this.emit()
    this.timer = setInterval(() => this.emit(), this.intervalMs)
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  emit(): void {
    const now = this.now()
    this.playback.update(this.getSlots(), this.getContextKey(), now)
    this.onFrame(this.playback.frame(now))
  }
}

export function rankingsContextKey(
  schoolId: string | null,
  classId: string | null,
  academicYearId: string | null,
  academicTermId: string | null,
): string {
  return [schoolId ?? '', classId ?? '', academicYearId ?? '', academicTermId ?? ''].join('|')
}

/**
 * The widget is a persistent class-dashboard surface only. It is hidden for
 * restricted subject sessions and non-class-teacher roles, outside `/dashboard`,
 * and completely hidden on the dedicated Rankings page (while its component
 * stays mounted so playback resumes unchanged when the user navigates back).
 */
export function shouldShowRankingsWidget(input: {
  pathname: string
  role: SchoolRole | null
  isSubjectSession: boolean
  /** True whenever the permitted class context exists, even before scores. */
  hasClassContext?: boolean
  /** Backward-compatible alias used by earlier callers/tests. */
  hasSlots?: boolean
}): boolean {
  if (input.isSubjectSession || input.role !== 'CLASS_TEACHER') return false
  const hasContext = input.hasClassContext ?? input.hasSlots ?? false
  if (!hasContext) return false
  const pathname = input.pathname.replace(/\/+$/, '') || '/'
  if (pathname !== '/dashboard' && !pathname.startsWith('/dashboard/')) {
    return false
  }
  if (pathname === '/dashboard/rankings') return false
  return true
}
