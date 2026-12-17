import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  TrendingDown,
  Trophy,
  UserRound,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { apiAssetUrl } from '../lib/api'
import { useSchool } from '../schools/use-school'
import { useClassRankingsContext } from './class-rankings-context'
import { phaseLabel, rankingStatusLabel, scoreText } from './rankings-logic'
import type { ClassRankingPupil, RankingStatus } from './types'
import {
  RankingsPlayback,
  RankingsPlaybackClock,
  WIDGET_TICK_MS,
  buildWidgetSlots,
  rankingsContextKey,
  shouldShowRankingsWidget,
  widgetEmptyMessage,
  type WidgetFrame,
  type WidgetSlot,
} from './widget-logic'

function initialsFor(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

function rankingStatusTone(status: RankingStatus): string {
  return status === 'FINAL'
    ? 'bg-[#137026]/12 text-[#137026]'
    : 'bg-amber-100 text-[#7a5400]'
}

export function RankingPupilAvatar({
  pupil,
  className = 'size-16',
}: {
  pupil: Pick<ClassRankingPupil, 'fullName' | 'photoUrl'>
  className?: string
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const source =
    pupil.photoUrl && pupil.photoUrl !== failedUrl ? pupil.photoUrl : null

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-gradely-gold bg-gradely-light text-gradely-navy shadow-sm ${className}`}
    >
      {source ? (
        <img
          src={apiAssetUrl(source)}
          alt={`${pupil.fullName} profile photograph`}
          crossOrigin="use-credentials"
          loading="eager"
          decoding="async"
          onError={() => setFailedUrl(source)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span
          role="img"
          aria-label={`${pupil.fullName} default avatar`}
          className="inline-flex h-full w-full items-center justify-center"
        >
          {initialsFor(pupil.fullName) ? (
            <span
              aria-hidden="true"
              className="text-sm font-extrabold tracking-wide"
            >
              {initialsFor(pupil.fullName)}
            </span>
          ) : (
            <UserRound aria-hidden="true" className="size-6" />
          )}
        </span>
      )}
    </span>
  )
}

/**
 * Persistent floating Overall Position widget.
 *
 * Mounted once inside DashboardLayout, so route navigation never unmounts its
 * playback. Hiding on the Rankings page returns null from the same mounted
 * component, preserving the pupil index, phase and elapsed 30-second clock.
 * It stays visible in a compact no-scores state whenever a permitted class
 * context exists, instead of inventing pupil cards.
 */
export default function OverallPositionWidget() {
  const navigate = useNavigate()
  const location = useLocation()
  const { role, isSubjectSession } = useSchool()
  const {
    rankings,
    rankingsLoading,
    rankingsError,
    activeClass,
    activeTerm,
  } = useClassRankingsContext()
  const [minimised, setMinimised] = useState(false)
  const [frame, setFrame] = useState<WidgetFrame | null>(null)
  const [playback] = useState(() => new RankingsPlayback())
  const preloadedPhotos = useRef(new Map<string, HTMLImageElement>())

  const slots = useMemo(() => buildWidgetSlots(rankings), [rankings])
  const contextKey = rankingsContextKey(
    rankings?.school.id ?? null,
    rankings?.class.id ?? activeClass?.classId ?? null,
    rankings?.academicYear.id ?? activeTerm?.yearId ?? null,
    rankings?.academicTerm.id ?? activeTerm?.termId ?? null,
  )
  const normalisedPathname = location.pathname.replace(/\/+$/, '') || '/'

  const slotsRef = useRef<WidgetSlot[]>(slots)
  const contextKeyRef = useRef(contextKey)

  useEffect(() => {
    slotsRef.current = slots
    contextKeyRef.current = contextKey
    const now = Date.now()
    playback.update(slots, contextKey, now)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFrame(playback.frame(now))
  }, [contextKey, playback, slots])

  useEffect(() => {
    const clock = new RankingsPlaybackClock(
      playback,
      () => slotsRef.current,
      () => contextKeyRef.current,
      setFrame,
      () => Date.now(),
      WIDGET_TICK_MS,
    )
    clock.start()
    return () => clock.stop()
  }, [playback])

  // Leaving and returning to Rankings always restores the normal expanded
  // widget automatically, without requiring a page refresh.
  useEffect(() => {
    if (normalisedPathname === '/dashboard/rankings') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMinimised(false)
    }
  }, [normalisedPathname])

  // The private photo endpoint already sets a private cache lifetime; keeping
  // one Image instance per URL prevents requests being repeated as the widget
  // cycles through the same pupils every 30 seconds.
  useEffect(() => {
    if (typeof Image === 'undefined') return

    for (const item of slots) {
      const source = item.pupil.photoUrl
      if (!source || preloadedPhotos.current.has(source)) continue
      const image = new Image()
      image.crossOrigin = 'use-credentials'
      image.src = apiAssetUrl(source)
      preloadedPhotos.current.set(source, image)
    }
  }, [slots])

  const hasClassContext = Boolean(activeClass?.classId || rankings?.class.id)
  const visible = shouldShowRankingsWidget({
    pathname: location.pathname,
    role,
    isSubjectSession,
    hasClassContext,
  })

  if (!visible) return null

  const className =
    rankings?.class.name ?? activeClass?.className ?? 'Selected class'
  const onRoll = rankings?.onRoll ?? activeClass?.pupilsOnRoll ?? 0

  if (minimised) {
    return (
      <aside
        aria-label="Overall Position live class ranking"
        className="fixed right-3 bottom-3 z-40 print:hidden sm:right-6 sm:bottom-6"
      >
        <button
          type="button"
          aria-label="Restore Overall Position widget"
          aria-expanded={false}
          aria-controls="overall-position-widget-body"
          title="Restore Overall Position widget"
          onClick={() => setMinimised((current) => !current)}
          className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-extrabold text-gradely-navy shadow-[0_10px_30px_rgba(15,23,42,0.2)] ring-1 ring-black/5 transition-colors hover:bg-gradely-light focus-visible:ring-2 focus-visible:ring-gradely-blue focus-visible:ring-offset-2 focus-visible:outline-none"
        >
          <span
            aria-hidden="true"
            className="relative inline-flex size-2"
          >
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-gradely-green opacity-40 motion-reduce:hidden" />
            <span className="relative inline-flex size-2 rounded-full bg-gradely-green" />
          </span>
          <Trophy aria-hidden="true" className="size-3.5 text-[#9a6b00]" />
          <span>Overall Position</span>
          <ChevronUp aria-hidden="true" className="size-3.5" />
        </button>
      </aside>
    )
  }

  const activeFrame = slots.length > 0 ? frame : null
  const slot = activeFrame?.slot ?? null
  const pupil = slot?.pupil ?? null
  const isTop = slot?.phase === 'TOP'
  const PhaseIcon = isTop ? Trophy : TrendingDown
  const phaseTone = isTop
    ? 'border-amber-300/80 bg-gradient-to-br from-amber-50 via-amber-100/80 to-white'
    : 'border-slate-300 bg-gradient-to-br from-slate-50 via-slate-100 to-white'
  const phaseBadgeTone = isTop
    ? 'bg-[#7a5400] text-white'
    : 'bg-slate-700 text-white'
  const emptyMessage = rankingsLoading && !rankings
    ? 'Loading current rankings…'
    : rankingsError && !rankings
      ? 'Rankings are temporarily unavailable. Tick refresh or reopen later.'
      : widgetEmptyMessage(rankings)

  function openRankings() {
    navigate('/dashboard/rankings')
  }

  return (
    <aside
      aria-label="Overall Position live class ranking"
      className="fixed right-3 bottom-3 z-40 w-[min(19rem,calc(100vw-1.5rem))] print:hidden sm:right-6 sm:bottom-6"
    >
      <div className="group relative rounded-3xl border border-slate-200 bg-white shadow-[0_14px_40px_rgba(15,23,42,0.18)] ring-1 ring-black/5 transition-shadow hover:shadow-[0_16px_44px_rgba(15,23,42,0.24)]">
        <button
          type="button"
          onClick={openRankings}
          aria-label={`Overall Position for ${className}. Open all rankings.`}
          className="absolute inset-0 z-20 cursor-pointer rounded-3xl focus-visible:ring-2 focus-visible:ring-gradely-blue focus-visible:ring-offset-2 focus-visible:outline-none"
        />

        <div className="pointer-events-none relative z-10 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 text-[10px] font-extrabold tracking-[0.16em] text-[#137026]">
                <span
                  aria-hidden="true"
                  className="relative inline-flex size-2"
                >
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-gradely-green opacity-40 motion-reduce:hidden" />
                  <span className="relative inline-flex size-2 rounded-full bg-gradely-green" />
                </span>
                LIVE
              </p>
              <h2 className="mt-1 truncate text-base font-extrabold tracking-tight text-gradely-navy">
                Overall Position
              </h2>
              <p className="mt-0.5 truncate text-[11px] font-medium text-gradely-muted">
                {className}
                {' · '}
                {onRoll} {onRoll === 1 ? 'pupil' : 'pupils'}
              </p>
            </div>
            <span aria-hidden="true" className="size-8 shrink-0" />
          </div>

          <div id="overall-position-widget-body">
            {pupil && slot && activeFrame ? (
              <>
                <div
                  className={`mt-3 rounded-2xl border p-3 ${phaseTone}`}
                  aria-live="off"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-extrabold tracking-[0.12em] ${phaseBadgeTone}`}
                    >
                      <PhaseIcon aria-hidden="true" className="size-3" />
                      {phaseLabel(slot.phase)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-semibold text-gradely-muted">
                        {slot.order} of {slot.phaseSize}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-extrabold tracking-[0.1em] ${rankingStatusTone(
                          rankings?.rankingStatus ?? 'PROVISIONAL',
                        )}`}
                      >
                        {rankingStatusLabel(
                          rankings?.rankingStatus ?? 'PROVISIONAL',
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center gap-3">
                    <RankingPupilAvatar pupil={pupil} className="size-16" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="line-clamp-2 text-sm leading-snug font-extrabold break-words text-gradely-text">
                          {pupil.fullName}
                        </p>
                        <span
                          aria-label={`Position ${pupil.position ?? 'unavailable'}`}
                          className="shrink-0 rounded-full bg-gradely-navy px-2 py-0.5 text-[11px] font-extrabold text-white"
                        >
                          {pupil.position !== null
                            ? `#${pupil.position}`
                            : 'Unavailable'}
                        </span>
                      </div>
                      <dl className="mt-1.5 grid grid-cols-2 gap-2 text-[11px]">
                        <div>
                          <dt className="font-semibold text-gradely-muted">
                            Total
                          </dt>
                          <dd className="font-extrabold text-gradely-text">
                            {scoreText(pupil.total)}
                          </dd>
                        </div>
                        <div>
                          <dt className="font-semibold text-gradely-muted">
                            Average
                          </dt>
                          <dd className="font-extrabold text-gradely-text">
                            {scoreText(pupil.average, { suffix: '%' })}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div
                      className="flex items-center gap-1.5"
                      aria-label={`Playback slot ${slot.order} of ${slot.phaseSize}`}
                    >
                      {Array.from({ length: slot.phaseSize }, (_, index) => (
                        <span
                          key={index}
                          aria-hidden="true"
                          className={`size-1.5 rounded-full transition-colors ${
                            index === slot.order - 1
                              ? isTop
                                ? 'bg-[#9a6b00]'
                                : 'bg-slate-700'
                              : 'bg-slate-300'
                          }`}
                        />
                      ))}
                    </div>
                    <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-bold text-gradely-muted">
                      Next in {activeFrame.remainingSeconds}s
                    </span>
                  </div>
                </div>

                <div
                  role="progressbar"
                  aria-label="Time until the next pupil is shown"
                  aria-valuemin={0}
                  aria-valuemax={30}
                  aria-valuenow={Math.min(
                    30,
                    Math.floor(activeFrame.elapsedMs / 1000),
                  )}
                  className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100"
                >
                  <div
                    key={activeFrame.slotStartedAt}
                    className="h-full w-full origin-left rounded-full bg-gradely-green transition-transform duration-200 ease-linear motion-reduce:transition-none"
                    style={{ transform: `scaleX(${activeFrame.progress})` }}
                  />
                </div>

                <div className="mt-2 flex items-center justify-between gap-2 text-[10px] font-semibold text-gradely-muted">
                  <span>Updates automatically</span>
                  <span className="inline-flex items-center gap-1 font-extrabold text-gradely-navy">
                    View all rankings
                    <ArrowRight aria-hidden="true" className="size-3" />
                  </span>
                </div>
              </>
            ) : (
              <div className="mt-3 rounded-2xl border border-slate-200 bg-gradely-light p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-700 px-2 py-0.5 text-[10px] font-extrabold tracking-[0.12em] text-white">
                    <Trophy aria-hidden="true" className="size-3" />
                    OVERALL RANKING
                  </span>
                  {rankings ? (
                    <span
                      className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-extrabold tracking-[0.1em] ${rankingStatusTone(
                        rankings.rankingStatus,
                      )}`}
                    >
                      {rankingStatusLabel(rankings.rankingStatus)}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 text-xs leading-relaxed font-semibold text-gradely-muted">
                  {emptyMessage}
                </p>
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          aria-label="Minimise Overall Position widget"
          aria-expanded={!minimised}
          aria-controls="overall-position-widget-body"
          title="Minimise widget"
          onClick={() => setMinimised((current) => !current)}
          className="absolute top-4 right-4 z-30 inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-gradely-muted shadow-sm transition-colors hover:bg-gradely-light hover:text-gradely-navy focus-visible:ring-2 focus-visible:ring-gradely-blue focus-visible:outline-none"
        >
          <ChevronDown aria-hidden="true" className="size-4" />
        </button>
      </div>
    </aside>
  )
}
