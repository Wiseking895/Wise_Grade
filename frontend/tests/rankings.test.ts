import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import {
  AWAITING_SUFFICIENT_SCORES_LABEL,
  INSUFFICIENT_ASSESSMENT_LABEL,
  RANKING_DISABLED_LABEL,
  RANKINGS_PAGE_SIZE,
  filterRankingPupils,
  paginateRankingPupils,
  phaseLabel,
  positionText,
  rankingStatusDescription,
  rankingStatusLabel,
  scoreText,
  tiePolicyText,
} from '../src/rankings/rankings-logic.ts'
import type {
  ClassRankingPupil,
  ClassRankingsResult,
} from '../src/rankings/types.ts'
import {
  RankingsPlayback,
  RankingsPlaybackClock,
  SMALL_CLASS_LIMIT,
  TOP_WINDOW,
  WIDGET_EMPTY_MESSAGE,
  WIDGET_POLL_MS,
  WIDGET_SLOT_MS,
  WIDGET_TICK_MS,
  advancePlayback,
  buildWidgetSlots,
  frameForSlots,
  rankingsContextKey,
  shouldShowRankingsWidget,
  widgetEmptyMessage,
  type WidgetFrame,
} from '../src/rankings/widget-logic.ts'

function source(path: string): Promise<string> {
  return readFile(new URL(path, import.meta.url), 'utf8')
}

function rankedPupil(
  number: number,
  overrides: Partial<ClassRankingPupil> = {},
): ClassRankingPupil {
  const label = String(number).padStart(2, '0')
  return {
    pupilId: `pupil-${number}`,
    fullName: `Pupil ${label}`,
    admissionNumber: `ADM/${label}`,
    photoUrl: null,
    position: number,
    total: `${300 - number}.00`,
    average: `${(90 - number / 10).toFixed(2)}`,
    subjectCount: 3,
    eligible: true,
    failure: null,
    ...overrides,
  }
}

const DEFAULT_COMPARISON_SUBJECTS = [
  { id: 'sub-math', name: 'Mathematics' },
  { id: 'sub-english', name: 'English Language' },
  { id: 'sub-science', name: 'Integrated Science' },
]

function makeRankings(
  count: number,
  overrides: Partial<ClassRankingsResult> = {},
): ClassRankingsResult {
  const pupils = Array.from({ length: count }, (_, index) =>
    rankedPupil(index + 1),
  )
  return {
    school: { id: 'school-1', name: 'Green Valley Academy' },
    academicYear: { id: 'year-1', name: '2025/2026' },
    academicTerm: { id: 'term-1', name: 'Term 3', sequence: 3 },
    class: { id: 'class-1', name: 'Basic 6', level: 'Primary 6' },
    rankingEnabled: true,
    tiePolicy: 'COMPETITION',
    rankingStatus: 'FINAL',
    comparisonSubjects: DEFAULT_COMPARISON_SUBJECTS,
    onRoll: count,
    eligibleCount: count,
    rankedCount: count,
    ineligibleCount: 0,
    classAverage: '76.00',
    lastUpdated: '2026-07-01T00:00:00.000Z',
    pupils,
    ...overrides,
  }
}

function chooseWidgetSlots(pathname: string) {
  return shouldShowRankingsWidget({
    pathname,
    role: 'CLASS_TEACHER',
    isSubjectSession: false,
    hasSlots: true,
  })
}

describe('Overall Position widget slot sequence', () => {
  it('shows the first five in order then the last five from lowest upward', () => {
    const slots = buildWidgetSlots(makeRankings(12))

    assert.equal(slots.length, 10)
    assert.deepEqual(
      slots.map((slot) => [slot.phase, slot.order, slot.phaseSize, slot.pupil.pupilId]),
      [
        ['TOP', 1, 5, 'pupil-1'],
        ['TOP', 2, 5, 'pupil-2'],
        ['TOP', 3, 5, 'pupil-3'],
        ['TOP', 4, 5, 'pupil-4'],
        ['TOP', 5, 5, 'pupil-5'],
        ['LAST', 1, 5, 'pupil-12'],
        ['LAST', 2, 5, 'pupil-11'],
        ['LAST', 3, 5, 'pupil-10'],
        ['LAST', 4, 5, 'pupil-9'],
        ['LAST', 5, 5, 'pupil-8'],
      ],
    )
    // Pupils 6 and 7 are neither top five nor bottom five.
    assert.equal(new Set(slots.map((slot) => slot.pupil.pupilId)).size, 10)
    assert.ok(!slots.some((slot) => slot.pupil.pupilId === 'pupil-6'))
    assert.ok(!slots.some((slot) => slot.pupil.pupilId === 'pupil-7'))
  })

  it('shows exactly ten pupils without duplicates and no empty LAST phase', () => {
    const slots = buildWidgetSlots(makeRankings(10))

    assert.equal(slots.length, 10)
    assert.equal(new Set(slots.map((slot) => slot.pupil.pupilId)).size, 10)
    assert.deepEqual(
      slots.map((slot) => slot.pupil.pupilId),
      [
        'pupil-1',
        'pupil-2',
        'pupil-3',
        'pupil-4',
        'pupil-5',
        'pupil-10',
        'pupil-9',
        'pupil-8',
        'pupil-7',
        'pupil-6',
      ],
    )
    assert.equal(slots.filter((slot) => slot.phase === 'TOP').length, TOP_WINDOW)
    assert.equal(slots.filter((slot) => slot.phase === 'LAST').length, TOP_WINDOW)
  })

  it('shows only the available pupils in TOP for classes of five or fewer', () => {
    for (const count of [1, 2, 3, 5]) {
      const slots = buildWidgetSlots(makeRankings(count))

      assert.equal(slots.length, count)
      assert.ok(slots.every((slot) => slot.phase === 'TOP'))
      assert.equal(new Set(slots.map((slot) => slot.pupil.pupilId)).size, count)
      assert.deepEqual(
        slots.map((slot) => slot.order),
        Array.from({ length: count }, (_, index) => index + 1),
      )
      assert.ok(slots.every((slot) => slot.phaseSize === count))
    }
  })

  it('shows TOP five then the remaining pupils as LAST for classes of six to nine', () => {
    for (const count of [6, 7, 8, 9]) {
      const slots = buildWidgetSlots(makeRankings(count))
      const top = slots.filter((slot) => slot.phase === 'TOP')
      const last = slots.filter((slot) => slot.phase === 'LAST')
      const remaining = Array.from(
        { length: count - TOP_WINDOW },
        (_, index) => `pupil-${count - index}`,
      )

      assert.equal(top.length, TOP_WINDOW)
      assert.equal(last.length, count - TOP_WINDOW)
      assert.equal(slots.length, count)
      assert.equal(new Set(slots.map((slot) => slot.pupil.pupilId)).size, count)
      assert.deepEqual(
        top.map((slot) => slot.pupil.pupilId),
        ['pupil-1', 'pupil-2', 'pupil-3', 'pupil-4', 'pupil-5'],
      )
      // LAST is ordered from the lowest remaining position upward.
      assert.deepEqual(
        last.map((slot) => slot.pupil.pupilId),
        remaining,
      )
      assert.ok(top.every((slot) => slot.phaseSize === TOP_WINDOW))
      assert.ok(last.every((slot) => slot.phaseSize === count - TOP_WINDOW))
      assert.deepEqual(
        last.map((slot) => slot.order),
        Array.from({ length: count - TOP_WINDOW }, (_, index) => index + 1),
      )
    }
    // The historical ten-pupil threshold remains exported for compatibility.
    assert.equal(SMALL_CLASS_LIMIT, 10)
  })

  it('handles zero, one and two ranked pupils without inventing rows', () => {
    assert.deepEqual(buildWidgetSlots(makeRankings(0)), [])
    assert.equal(buildWidgetSlots(makeRankings(1)).length, 1)
    assert.equal(buildWidgetSlots(makeRankings(2)).length, 2)
    assert.deepEqual(buildWidgetSlots(null), [])
  })

  it('uses an explicit empty-state message instead of fake pupil cards', () => {
    assert.equal(WIDGET_EMPTY_MESSAGE, 'Rankings will appear once assessment scores are available.')
    assert.equal(widgetEmptyMessage(null), WIDGET_EMPTY_MESSAGE)
    assert.equal(widgetEmptyMessage(makeRankings(0)), 'No pupils are enrolled in this class yet.')
    assert.equal(widgetEmptyMessage(makeRankings(3, {
      pupils: [],
      eligibleCount: 0,
      rankedCount: 0,
      ineligibleCount: 3,
    })), WIDGET_EMPTY_MESSAGE)
    assert.equal(widgetEmptyMessage(makeRankings(0, {
      pupils: [],
      rankingEnabled: false,
    })), 'Ranking is disabled for this school and term.')
  })

  it('uses only eligible ranked pupils and hides when ranking is disabled', () => {
    const pupils = [
      rankedPupil(1),
      rankedPupil(2, { eligible: false, position: null, total: null, average: null }),
      rankedPupil(3),
      rankedPupil(4, { eligible: false, position: 4 }),
      rankedPupil(5, { position: null }),
    ]
    const slots = buildWidgetSlots(
      makeRankings(0, {
        pupils,
        onRoll: 5,
        eligibleCount: 2,
        rankedCount: 2,
        ineligibleCount: 3,
      }),
    )

    assert.deepEqual(
      slots.map((slot) => slot.pupil.pupilId),
      ['pupil-1', 'pupil-3'],
    )
    assert.deepEqual(buildWidgetSlots(makeRankings(12, { rankingEnabled: false })), [])
  })

  it('keeps official tie order and positions in the display slots', () => {
    const pupils = Array.from({ length: 10 }, (_, index) => {
      const position = [1, 1, 3, 4, 5, 6, 7, 8, 9, 10][index]!
      return rankedPupil(index + 1, { position })
    })
    const slots = buildWidgetSlots(makeRankings(10, { pupils }))

    assert.deepEqual(
      slots.map((slot) => [slot.pupil.pupilId, slot.pupil.position]),
      [
        ['pupil-1', 1],
        ['pupil-2', 1],
        ['pupil-3', 3],
        ['pupil-4', 4],
        ['pupil-5', 5],
        ['pupil-10', 10],
        ['pupil-9', 9],
        ['pupil-8', 8],
        ['pupil-7', 7],
        ['pupil-6', 6],
      ],
    )
  })
})

describe('Overall Position widget 30-second playback and state', () => {
  it('starts each slot at 30 seconds and transitions exactly at 30,000ms', () => {
    const slots = buildWidgetSlots(makeRankings(10))
    assert.equal(WIDGET_SLOT_MS, 30_000)

    const atStart = frameForSlots(slots, { index: 0, startedAt: 0 }, 0)!
    assert.equal(atStart.slot.pupil.pupilId, 'pupil-1')
    assert.equal(atStart.slot.phase, 'TOP')
    assert.equal(atStart.elapsedMs, 0)
    assert.equal(atStart.remainingMs, 30_000)
    assert.equal(atStart.remainingSeconds, 30)
    assert.equal(atStart.progress, 0)

    const justBefore = frameForSlots(slots, { index: 0, startedAt: 0 }, 29_999)!
    assert.equal(justBefore.slot.pupil.pupilId, 'pupil-1')
    assert.equal(justBefore.remainingMs, 1)
    assert.equal(justBefore.remainingSeconds, 1)
    assert.ok(justBefore.progress > 0.999)

    const atBoundary = frameForSlots(slots, { index: 0, startedAt: 0 }, 30_000)!
    assert.equal(atBoundary.slot.pupil.pupilId, 'pupil-2')
    assert.equal(atBoundary.slot.phase, 'TOP')
    assert.equal(atBoundary.slot.order, 2)
    assert.equal(atBoundary.index, 1)
    assert.equal(atBoundary.elapsedMs, 0)
    assert.equal(atBoundary.remainingMs, 30_000)
    assert.equal(atBoundary.remainingSeconds, 30)
    assert.equal(atBoundary.progress, 0)
  })

  it('reports countdown and progress throughout a slot', () => {
    const slots = buildWidgetSlots(makeRankings(10))

    for (const [elapsed, expectedSeconds, expectedProgress, expectedIndex] of [
      [0, 30, 0, 0],
      [250, 30, 250 / 30_000, 0],
      [7_500, 23, 0.25, 0],
      [15_000, 15, 0.5, 0],
      [22_500, 8, 0.75, 0],
      [29_750, 1, 29_750 / 30_000, 0],
      [30_000, 30, 0, 1],
    ] as const) {
      const frame = frameForSlots(slots, { index: 0, startedAt: 0 }, elapsed)!
      assert.equal(frame.remainingSeconds, expectedSeconds, `seconds at ${elapsed}`)
      assert.ok(
        Math.abs(frame.progress - expectedProgress) < 1e-9,
        `progress at ${elapsed}`,
      )
      assert.equal(frame.index, expectedIndex, `index at ${elapsed}`)
    }
  })

  it('plays every slot in sequence and loops automatically', () => {
    const slots = buildWidgetSlots(makeRankings(3))
    const expected = ['pupil-1', 'pupil-2', 'pupil-3']

    for (let step = 0; step < 9; step += 1) {
      const frame = frameForSlots(
        slots,
        { index: 0, startedAt: 0 },
        step * WIDGET_SLOT_MS,
      )!
      assert.equal(frame.slot.pupil.pupilId, expected[step % expected.length])
      assert.equal(frame.slot.phase, 'TOP')
      assert.equal(frame.elapsedMs, 0)
    }

    const wrapped = advancePlayback(
      { index: 2, startedAt: 60_000 },
      slots.length,
      90_000,
    )
    assert.deepEqual(wrapped, { index: 0, startedAt: 90_000 })
  })

  it('starts a full first slot when data arrives after initial empty state', () => {
    const slots = buildWidgetSlots(makeRankings(3))
    const playback = new RankingsPlayback([], 'school|class|year|term', 0)

    playback.update(slots, 'school|class|year|term', 5_000)
    assert.deepEqual(playback.currentState, { index: 0, startedAt: 5_000 })

    const frame = playback.frame(5_000)!
    assert.equal(frame.slot.pupil.pupilId, 'pupil-1')
    assert.equal(frame.elapsedMs, 0)
    assert.equal(frame.remainingMs, 30_000)
  })

  it('preserves current slot and elapsed time across same-context data refreshes', () => {
    const slots = buildWidgetSlots(makeRankings(10))
    const playback = new RankingsPlayback(slots, 'school|class|year|term', 1_000)

    const before = playback.frame(11_000)!
    assert.equal(before.slot.pupil.pupilId, 'pupil-1')
    assert.equal(before.elapsedMs, 10_000)
    assert.equal(before.remainingSeconds, 20)

    // A 60-second poll refresh replaces pupil data without restarting playback.
    const refreshedSlots = buildWidgetSlots(
      makeRankings(10, {
        pupils: makeRankings(10).pupils.map((pupil) =>
          pupil.pupilId === 'pupil-1'
            ? { ...pupil, total: '299.50' }
            : pupil,
        ),
      }),
    )
    playback.update(refreshedSlots, 'school|class|year|term', 11_000)

    const after = playback.frame(11_000)!
    assert.equal(after.slot.pupil.pupilId, 'pupil-1')
    assert.equal(after.slot.pupil.total, '299.50')
    assert.equal(after.elapsedMs, 10_000)
    assert.equal(after.remainingSeconds, 20)
    assert.deepEqual(playback.currentState, { index: 0, startedAt: 1_000 })

    const later = playback.frame(31_000)!
    assert.equal(later.slot.pupil.pupilId, 'pupil-2')
    assert.equal(later.slot.phase, 'TOP')
  })

  it('resets index, phase and clock when school, class, year or term changes', () => {
    const slots = buildWidgetSlots(makeRankings(10))
    const playback = new RankingsPlayback(slots, 'school-1|class-1|year-1|term-1', 0)

    playback.frame(35_000)
    assert.equal(playback.currentState.index, 1)

    const nextSlots = buildWidgetSlots(
      makeRankings(12, {
        class: { id: 'class-2', name: 'Basic 5', level: 'Primary 5' },
      }),
    )
    playback.update(nextSlots, 'school-1|class-2|year-1|term-1', 35_000)

    assert.deepEqual(playback.currentState, { index: 0, startedAt: 35_000 })
    const frame = playback.frame(35_000)!
    assert.equal(frame.slot.pupil.pupilId, 'pupil-1')
    assert.equal(frame.slot.phase, 'TOP')
    assert.equal(frame.elapsedMs, 0)
    assert.equal(frame.remainingMs, 30_000)
  })

  it('handles a backwards clock safely', () => {
    const slots = buildWidgetSlots(makeRankings(3))
    const frame = frameForSlots(slots, { index: 1, startedAt: 10_000 }, 5_000)!
    assert.equal(frame.index, 1)
    assert.equal(frame.slot.pupil.pupilId, 'pupil-2')
    assert.equal(frame.elapsedMs, 0)
    assert.equal(frame.remainingMs, 30_000)
  })

  it('drives the shared playback on a 250ms interval with fake timers and stops cleanly', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] })
    const slots = buildWidgetSlots(makeRankings(10))
    let now = 0
    const frames: Array<WidgetFrame | null> = []
    const playback = new RankingsPlayback(slots, 'context', now)
    const clock = new RankingsPlaybackClock(
      playback,
      () => slots,
      () => 'context',
      (frame) => frames.push(frame),
      () => now,
      WIDGET_TICK_MS,
    )
    t.after(() => clock.stop())

    const tickBy = (duration: number) => {
      for (let elapsed = 0; elapsed < duration; elapsed += WIDGET_TICK_MS) {
        now += WIDGET_TICK_MS
        t.mock.timers.tick(WIDGET_TICK_MS)
      }
    }

    clock.start()
    assert.equal(frames.length, 1)
    assert.equal(frames[0]?.slot.pupil.pupilId, 'pupil-1')
    assert.equal(frames[0]?.remainingMs, 30_000)

    // Starting twice replaces the interval instead of creating a duplicate.
    clock.start()
    const afterSecondStart = frames.length
    tickBy(WIDGET_TICK_MS)
    assert.equal(frames.length, afterSecondStart + 1)

    tickBy(29_750 - WIDGET_TICK_MS)
    assert.equal(frames.at(-1)?.slot.pupil.pupilId, 'pupil-1')
    assert.equal(frames.at(-1)?.remainingMs, 250)
    assert.equal(frames.at(-1)?.remainingSeconds, 1)

    tickBy(WIDGET_TICK_MS)
    assert.equal(frames.at(-1)?.slot.pupil.pupilId, 'pupil-2')
    assert.equal(frames.at(-1)?.slot.phase, 'TOP')
    assert.equal(frames.at(-1)?.remainingMs, 30_000)

    tickBy(30_000)
    assert.equal(frames.at(-1)?.slot.pupil.pupilId, 'pupil-3')

    tickBy(8 * 30_000)
    assert.equal(frames.at(-1)?.slot.pupil.pupilId, 'pupil-1')
    assert.equal(frames.at(-1)?.slot.phase, 'TOP')

    clock.stop()
    const afterStop = frames.length
    tickBy(30_000)
    assert.equal(frames.length, afterStop)
  })

  it('keeps the 60-second poll interval separate from the 30-second slot timer', () => {
    assert.equal(WIDGET_POLL_MS, 60_000)
    assert.equal(WIDGET_TICK_MS, 250)
    assert.notEqual(WIDGET_POLL_MS, WIDGET_SLOT_MS)
  })

  it('builds stable context keys from school, class, year and term only', () => {
    assert.equal(
      rankingsContextKey('school-1', 'class-1', 'year-1', 'term-1'),
      'school-1|class-1|year-1|term-1',
    )
    assert.notEqual(
      rankingsContextKey('school-1', 'class-1', 'year-1', 'term-1'),
      rankingsContextKey('school-1', 'class-2', 'year-1', 'term-1'),
    )
    assert.notEqual(
      rankingsContextKey('school-1', 'class-1', 'year-1', 'term-1'),
      rankingsContextKey('school-1', 'class-1', 'year-1', 'term-2'),
    )
  })
})

describe('Overall Position widget lifecycle and visibility', () => {
  it('shows only for eligible class-teacher dashboard routes', () => {
    assert.equal(chooseWidgetSlots('/dashboard'), true)
    assert.equal(chooseWidgetSlots('/dashboard/pupils'), true)
    assert.equal(chooseWidgetSlots('/dashboard/rankings'), false)
    assert.equal(chooseWidgetSlots('/dashboard/rankings/'), false)
    assert.equal(chooseWidgetSlots('/'), false)
    assert.equal(chooseWidgetSlots('/login'), false)
    assert.equal(chooseWidgetSlots('/dashboard-other'), false)
    assert.equal(chooseWidgetSlots('/platform'), false)
    assert.equal(chooseWidgetSlots('/platform/schools'), false)
  })

  it('hides for platform roles, subject sessions and missing class context', () => {
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard',
        role: 'CLASS_TEACHER',
        isSubjectSession: false,
        hasClassContext: true,
        hasSlots: false,
      }),
      true,
    )
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard/rankings',
        role: 'CLASS_TEACHER',
        isSubjectSession: false,
        hasClassContext: true,
      }),
      false,
    )
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard',
        role: 'SCHOOL_ADMIN',
        isSubjectSession: false,
        hasClassContext: true,
        hasSlots: true,
      }),
      false,
    )
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard',
        role: 'SUBJECT_TEACHER',
        isSubjectSession: false,
        hasSlots: true,
      }),
      false,
    )
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard',
        role: 'CLASS_TEACHER',
        isSubjectSession: true,
        hasClassContext: true,
      }),
      false,
    )
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard',
        role: null,
        isSubjectSession: false,
        hasSlots: true,
      }),
      false,
    )
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard',
        role: 'CLASS_TEACHER',
        isSubjectSession: false,
        hasClassContext: false,
        hasSlots: false,
      }),
      false,
    )
    assert.equal(
      shouldShowRankingsWidget({
        pathname: '/dashboard',
        role: 'CLASS_TEACHER',
        isSubjectSession: false,
        hasSlots: false,
      }),
      false,
    )
  })

  it('preserves playback state while hidden on Rankings and minimizes without navigating', () => {
    const slots = buildWidgetSlots(makeRankings(10))
    const playback = new RankingsPlayback(slots, 'context', 0)

    // 5 seconds on dashboard, then navigate to Rankings (widget hidden).
    const beforeHide = playback.frame(5_000)!
    assert.equal(beforeHide.slot.pupil.pupilId, 'pupil-1')
    assert.equal(chooseWidgetSlots('/dashboard/rankings'), false)

    // Returning 20 seconds later resumes the same slot with 5 seconds left.
    const afterReturn = playback.frame(25_000)!
    assert.equal(afterReturn.slot.pupil.pupilId, 'pupil-1')
    assert.equal(afterReturn.slot.phase, 'TOP')
    assert.equal(afterReturn.elapsedMs, 25_000)
    assert.equal(afterReturn.remainingSeconds, 5)
    assert.equal(chooseWidgetSlots('/dashboard'), true)

    // Playback keeps advancing while hidden, so a full 30s away has moved on.
    const afterLongHide = playback.frame(35_000)!
    assert.equal(afterLongHide.slot.pupil.pupilId, 'pupil-2')
    assert.equal(afterLongHide.slot.phase, 'TOP')
  })

  it('renders a single persistent provider and widget in the dashboard layout', async () => {
    const layout = await source('../src/components/DashboardLayout.tsx')
    const widget = await source('../src/rankings/OverallPositionWidget.tsx')
    const provider = await source('../src/rankings/ClassRankingsProvider.tsx')

    assert.equal((layout.match(/<ClassRankingsProvider>/g) ?? []).length, 1)
    assert.equal((layout.match(/<OverallPositionWidget \/>/g) ?? []).length, 1)
    assert.match(
      layout,
      /<ClassRankingsProvider>[\s\S]*<Outlet \/>[\s\S]*<OverallPositionWidget \/>[\s\S]*<\/ClassRankingsProvider>/,
    )
    assert.match(widget, /shouldShowRankingsWidget\(/)
    assert.match(widget, /if \(!visible\) return null/)
    assert.match(widget, /hasClassContext/)
    assert.match(widget, /widgetEmptyMessage\(rankings\)/)
    assert.match(widget, /new RankingsPlaybackClock\(/)
    assert.match(widget, /clock\.stop\(\)/)
    assert.match(widget, /preloadedPhotos = useRef\(new Map/)
    assert.match(widget, /new Image\(\)/)
    assert.match(widget, /image\.crossOrigin = 'use-credentials'/)
    assert.match(widget, /image\.src = apiAssetUrl\(source\)/)
    assert.match(widget, /normalisedPathname === '\/dashboard\/rankings'/)
    assert.match(widget, /setMinimised\(false\)/)
    assert.doesNotMatch(widget, /getClassRankings/)
    assert.doesNotMatch(widget, /setInterval/)
    assert.match(provider, /setInterval\([\s\S]*WIDGET_POLL_MS/)
    assert.match(provider, /clearInterval\(timer\)/)
    assert.match(provider, /getClassRankings\(/)
    assert.match(provider, /rankingsRequest\.current/)
    // The provider refreshes on focus/visibility return and after a score
    // save/acceptance signal without a duplicate burst.
    assert.match(provider, /window\.addEventListener\('focus', refreshOnReturn\)/)
    assert.match(provider, /window\.addEventListener\(RANKINGS_REFRESH_EVENT, refreshOnReturn\)/)
    assert.match(provider, /document\.addEventListener\('visibilitychange', refreshOnReturn\)/)
    assert.match(provider, /document\.visibilityState === 'hidden'/)
    assert.match(provider, /const wait = 5_000 - \(now - lastRefresh\)/)
    assert.match(provider, /trailingRefresh = setTimeout\(/)
    assert.match(provider, /if \(trailingRefresh !== null\) clearTimeout\(trailingRefresh\)/)
    // Loaded rankings are keyed so a context switch never renders stale pupils.
    assert.match(provider, /loadedRankings\.key === rankingKey/)
    assert.match(provider, /contextPending/)
    assert.match(provider, /setLoadedRankings\(\{\s*key: queryKey/)
  })

  it('keeps minimise, restore and open actions keyboard-accessible and separate', async () => {
    const widget = await source('../src/rankings/OverallPositionWidget.tsx')

    // The whole-card open action is a real button; minimise is a sibling
    // button, so there is no nested interactive control.
    assert.doesNotMatch(widget, /role="link"/)
    assert.match(widget, /onClick=\{openRankings\}/)
    assert.match(widget, /aria-label=\{`Overall Position for /)
    assert.match(widget, /aria-label="Restore Overall Position widget"/)
    assert.match(widget, /aria-expanded=\{false\}/)
    assert.match(widget, /aria-label="Minimise Overall Position widget"/)
    assert.match(widget, /aria-expanded=\{!minimised\}/)
    assert.match(widget, /aria-controls="overall-position-widget-body"/)
    assert.equal(
      (widget.match(/setMinimised\(\(current\) => !current\)/g) ?? []).length,
      2,
    )
    assert.doesNotMatch(widget, /\.stopPropagation\(\)/)
    assert.doesNotMatch(widget, /Widget minimised; live playback continues\./)

    // Minimise/restore state is local; these buttons never navigate to Rankings.
    const restoreAt = widget.indexOf('aria-label="Restore Overall Position widget"')
    assert.ok(restoreAt > 0)
    const restoreButton = widget.slice(restoreAt, widget.indexOf('</button>', restoreAt))
    assert.match(restoreButton, /setMinimised\(\(current\) => !current\)/)
    assert.doesNotMatch(restoreButton, /openRankings|navigate\(/)

    const minimiseAt = widget.indexOf('aria-label="Minimise Overall Position widget"')
    assert.ok(minimiseAt > 0)
    const minimiseButton = widget.slice(minimiseAt, widget.indexOf('</button>', minimiseAt))
    assert.match(minimiseButton, /setMinimised\(\(current\) => !current\)/)
    assert.doesNotMatch(minimiseButton, /openRankings|navigate\(/)
  })

  it('renders fallback avatars, progress, countdown and reduced-motion support', async () => {
    const widget = await source('../src/rankings/OverallPositionWidget.tsx')

    assert.match(widget, /alt=\{`\$\{pupil\.fullName\} profile photograph`\}/)
    assert.match(widget, /loading="eager"/)
    assert.match(widget, /onError=\{\(\) => setFailedUrl\(source\)\}/)
    assert.match(widget, /aria-label=\{`\$\{pupil\.fullName\} default avatar`\}/)
    assert.match(widget, /<UserRound aria-hidden="true" className="size-6" \/>/)
    assert.match(widget, /role="progressbar"/)
    assert.match(widget, /aria-valuemin=\{0\}/)
    assert.match(widget, /aria-valuemax=\{30\}/)
    assert.match(
      widget,
      /aria-valuenow=\{Math\.min\(\s*30,\s*Math\.floor\(activeFrame\.elapsedMs \/ 1000\),?\s*\)\}/,
    )
    assert.match(widget, /Next in \{activeFrame\.remainingSeconds\}s/)
    assert.match(widget, /Updates automatically/)
    assert.match(widget, /rankingStatusLabel/)
    assert.match(widget, /rankingStatusTone/)
    assert.match(widget, /rankingStatus \?\? 'PROVISIONAL'/)
    assert.match(widget, /View all rankings/)
    assert.match(widget, /motion-reduce:hidden/)
    assert.match(widget, /motion-reduce:transition-none/)
    assert.match(widget, /w-\[min\(19rem,calc\(100vw-1\.5rem\)\)\]/)
    assert.match(widget, /fixed right-3 bottom-3/)
    assert.match(widget, /sm:right-6 sm:bottom-6/)
    // Dots are decorative; slot order/size and countdown carry meaning.
    assert.match(widget, /Array\.from\(\{ length: slot\.phaseSize \}/)
    assert.match(
      widget,
      /Playback slot \$\{slot\.order\} of \$\{slot\.phaseSize\}/,
    )
    // Zero eligible pupils yields an explicit message, never a fake card.
    assert.match(widget, /widgetEmptyMessage\(rankings\)/)
    assert.match(widget, /Rankings are temporarily unavailable/)
    assert.match(widget, /Loading current rankings/)
  })
})

describe('Rankings page pure logic', () => {
  const pupils = [
    rankedPupil(1, { fullName: 'Ada Mensah Akosua', admissionNumber: 'GVA/2026/001' }),
    rankedPupil(2, { fullName: 'Kojo Boateng', admissionNumber: 'GVA/2026/010' }),
    rankedPupil(3, { fullName: 'Esi Owusu', admissionNumber: 'GVA/2026/003' }),
  ]

  it('searches by name or admission number without changing official order', () => {
    assert.equal(filterRankingPupils(pupils, '').length, 3)
    assert.equal(filterRankingPupils(pupils, '   ').length, 3)
    assert.deepEqual(
      filterRankingPupils(pupils, '  ada   MENSAH ').map((pupil) => pupil.pupilId),
      ['pupil-1'],
    )
    assert.deepEqual(
      filterRankingPupils(pupils, 'boateng').map((pupil) => pupil.pupilId),
      ['pupil-2'],
    )
    assert.deepEqual(
      filterRankingPupils(pupils, '2026/00').map((pupil) => pupil.pupilId),
      ['pupil-1', 'pupil-3'],
    )
    assert.deepEqual(filterRankingPupils(pupils, '2026/010'), [pupils[1]])
    assert.deepEqual(filterRankingPupils(pupils, 'not a pupil'), [])
    assert.equal(filterRankingPupils(pupils, 'pupil').length, 0)
  })

  it('paginates ten rows per page and clamps out-of-range requests', () => {
    const items = Array.from({ length: 23 }, (_, index) => index + 1)
    assert.equal(RANKINGS_PAGE_SIZE, 10)

    const first = paginateRankingPupils(items, 1)
    assert.deepEqual(first, {
      items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      page: 1,
      totalPages: 3,
      totalItems: 23,
      startIndex: 1,
      endIndex: 10,
    })

    const second = paginateRankingPupils(items, 2)
    assert.deepEqual(second.items, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
    assert.equal(second.startIndex, 11)
    assert.equal(second.endIndex, 20)

    const last = paginateRankingPupils(items, 3)
    assert.deepEqual(last.items, [21, 22, 23])
    assert.equal(last.startIndex, 21)
    assert.equal(last.endIndex, 23)

    assert.equal(paginateRankingPupils(items, 99).page, 3)
    assert.equal(paginateRankingPupils(items, 0).page, 1)
    assert.equal(paginateRankingPupils(items, -4).page, 1)
    assert.equal(paginateRankingPupils(items, Number.NaN).page, 1)
    assert.equal(paginateRankingPupils(items, 2, 0).items.length, 1)
  })

  it('paginates empty and single-page result sets safely', () => {
    assert.deepEqual(paginateRankingPupils([], 4), {
      items: [],
      page: 1,
      totalPages: 1,
      totalItems: 0,
      startIndex: 0,
      endIndex: 0,
    })
    const single = paginateRankingPupils([1, 2], 5)
    assert.equal(single.page, 1)
    assert.equal(single.totalPages, 1)
    assert.equal(single.startIndex, 1)
    assert.equal(single.endIndex, 2)
  })

  it('labels positions with text rather than colour alone', () => {
    assert.equal(positionText({ eligible: true, position: 1 }, true), '#1')
    assert.equal(positionText({ eligible: true, position: 12 }, true), '#12')
    assert.equal(
      positionText({ eligible: true, position: 12 }, false),
      RANKING_DISABLED_LABEL,
    )
    assert.equal(
      positionText({ eligible: true, position: null }, true),
      AWAITING_SUFFICIENT_SCORES_LABEL,
    )
    assert.equal(
      positionText({ eligible: false, position: null }, true),
      AWAITING_SUFFICIENT_SCORES_LABEL,
    )
    assert.equal(
      positionText({ eligible: false, position: 4 }, true),
      AWAITING_SUFFICIENT_SCORES_LABEL,
    )
    assert.equal(
      positionText({ eligible: true, position: null }, false),
      RANKING_DISABLED_LABEL,
    )
    assert.equal(
      positionText({ eligible: false, position: null }, false),
      AWAITING_SUFFICIENT_SCORES_LABEL,
    )
    assert.equal(AWAITING_SUFFICIENT_SCORES_LABEL, 'Awaiting sufficient scores')
    assert.equal(
      INSUFFICIENT_ASSESSMENT_LABEL,
      AWAITING_SUFFICIENT_SCORES_LABEL,
    )
    assert.equal(RANKING_DISABLED_LABEL, 'Ranking disabled')
  })

  it('labels the single ranking as PROVISIONAL or FINAL without starting another ranking', () => {
    assert.equal(rankingStatusLabel('PROVISIONAL'), 'PROVISIONAL')
    assert.equal(rankingStatusLabel('FINAL'), 'FINAL')
    const provisional = rankingStatusDescription('PROVISIONAL', 1)
    assert.match(provisional, /^Provisional ranking:/)
    assert.match(provisional, /1 subject with saved scores/)
    assert.match(provisional, /awaiting completion or acceptance/)
    const final = rankingStatusDescription('FINAL', 3)
    assert.match(final, /^Final ranking:/)
    assert.match(final, /every active subject result has been accepted \(3 subjects with saved scores\)/)
    assert.match(
      rankingStatusDescription('PROVISIONAL', 0),
      /no subjects with saved scores yet/,
    )
  })

  it('dispatches one shared refresh signal after score saves, submissions and reviews', async () => {
    const signal = await source('../src/rankings/refresh-signal.ts')
    const modal = await source('../src/components/PupilAssessmentModal.tsx')
    const entry = await source('../src/pages/dashboard/ScoreEntryPage.tsx')
    const review = await source('../src/pages/dashboard/ResultReviewPage.tsx')

    assert.match(signal, /export const RANKINGS_REFRESH_EVENT = 'gradely:rankings-updated'/)
    assert.match(signal, /window\.dispatchEvent\(new Event\(RANKINGS_REFRESH_EVENT\)\)/)
    assert.doesNotMatch(signal, /fetch\(|apiRequest|localStorage|sessionStorage/)

    // Each save/submit/review call is followed by the signal once the request
    // succeeds; failure paths never dispatch it.
    const modalSave = modal.indexOf('saveScoreDraft(schoolId, input)')
    assert.ok(modalSave > 0)
    assert.ok(
      modal.indexOf('notifyRankingsChanged()', modalSave) > modalSave,
    )
    const submit = entry.indexOf('submitScoreResults(schoolId, input)')
    assert.ok(submit > 0)
    assert.ok(entry.indexOf('notifyRankingsChanged()', submit) > submit)
    const decision = review.indexOf('reviewSubmission(schoolId, submission.id,')
    assert.ok(decision > 0)
    assert.ok(review.indexOf('notifyRankingsChanged()', decision) > decision)
    const bulk = review.indexOf('bulkAcceptComplete(schoolId,')
    assert.ok(bulk > 0)
    assert.ok(review.indexOf('notifyRankingsChanged()', bulk) > bulk)
  })

  it('renders real scores or explicit unavailable labels, never dashes', () => {
    assert.equal(scoreText('264.00'), '264.00')
    assert.equal(scoreText('80.00', { suffix: '%' }), '80.00%')
    assert.equal(scoreText(null), 'Not available')
    assert.equal(
      scoreText(null, { unavailable: 'Not available' }),
      'Not available',
    )
    assert.notEqual(scoreText(null), '—')
    assert.notEqual(scoreText(null, { suffix: '%' }), '—')
    assert.equal(
      positionText({ eligible: true, position: 2 }, true),
      '#2',
    )
    assert.match(phaseLabel('TOP'), /^TOP/)
  })

  it('names tie policies and phases explicitly', () => {
    assert.equal(tiePolicyText('COMPETITION'), 'Competition (1, 2, 2, 4)')
    assert.equal(tiePolicyText('DENSE'), 'Dense (1, 2, 2, 3)')
    assert.equal(tiePolicyText('ORDINAL'), 'Ordinal (1, 2, 3, 4)')
    assert.equal(phaseLabel('TOP'), 'TOP 5')
    assert.equal(phaseLabel('LAST'), 'LAST 5')
  })
})

describe('Rankings page, navigation and permissions wiring', () => {
  it('adds the Rankings navigation item while preserving existing entries', async () => {
    const layout = await source('../src/components/DashboardLayout.tsx')

    assert.match(
      layout,
      /to: '\/dashboard\/rankings',\s*label: 'Rankings',\s*icon: Trophy,\s*roles: \['SCHOOL_ADMIN', 'CLASS_TEACHER'\],/,
    )
    for (const existing of [
      '/dashboard',
      '/dashboard/school',
      '/dashboard/session-settings',
      '/dashboard/calendar',
      '/dashboard/classes',
      '/dashboard/pupils',
      '/dashboard/attendance',
      '/dashboard/teacher-remarks',
      '/dashboard/teachers',
      '/dashboard/pupil-duplicates',
      '/dashboard/billing',
      '/dashboard/assessments/scores',
      '/dashboard/assessments/submissions',
      '/dashboard/assessments/review',
      '/dashboard/reports',
    ]) {
      assert.ok(layout.includes(`to: '${existing}'`), `missing nav item ${existing}`)
    }
    // Existing NavLink active styling remains in use for the new item.
    assert.match(layout, /<NavLink[\s\S]*isActive[\s\S]*<\/NavLink>/)
    assert.match(layout, /end=\{item\.end\}/)
  })

  it('registers the guarded Rankings route', async () => {
    const app = await source('../src/App.tsx')
    const guards = await source('../src/components/ProtectedRoute.tsx')

    assert.match(
      app,
      /<Route\s+path="rankings"\s+element=\{[\s\S]{0,100}<RankingsRoute>[\s\S]{0,80}<RankingsPage \/>[\s\S]{0,80}<\/RankingsRoute>[\s\S]{0,30}\}\s*\/>/,
    )
    const guardStart = guards.indexOf('export function RankingsRoute')
    assert.ok(guardStart >= 0)
    const rankingsGuard = guards.slice(guardStart, guards.indexOf('export function PupilRecordsRoute'))
    assert.match(rankingsGuard, /isSubjectSession/)
    assert.match(rankingsGuard, /role !== 'SCHOOL_ADMIN' && role !== 'CLASS_TEACHER'/)
    assert.match(rankingsGuard, /<Navigate to="\/dashboard" replace \/>/)
  })

  it('shares one authoritative class context between Class Dashboard, widget and page', async () => {
    const overview = await source('../src/pages/dashboard/DashboardOverviewPage.tsx')
    const provider = await source('../src/rankings/ClassRankingsProvider.tsx')

    assert.match(overview, /useClassRankingsContext\(\)/)
    assert.match(overview, /selectClass\(event\.target\.value\)/)
    assert.match(overview, /activeClass\?\.subjects/)
    assert.match(overview, /<ClassSubjectsManager/)
    assert.match(overview, /listAcademicYears\(schoolId\)/)
    assert.doesNotMatch(overview, /getClassDashboard/)

    assert.match(provider, /getClassDashboard\(schoolId\)/)
    assert.match(provider, /role === 'CLASS_TEACHER'/)
    assert.match(provider, /!isSubjectSession/)
    assert.match(provider, /useAcademicTerms\(schoolId\)/)
    assert.match(provider, /rankingsContextKey\.current !== rankingKey/)
    assert.match(provider, /selectClass = useCallback/)
    assert.match(provider, /selectedClassId: activeClass\?\.classId \?\? ''/)
  })

  it('renders the complete official ranking table, mobile cards and page states', async () => {
    const page = await source('../src/pages/dashboard/RankingsPage.tsx')

    assert.match(page, /title="CLASS RANKINGS"/)
    assert.match(page, /listReportClasses\(schoolId, activeTerm\.yearId, activeTerm\.termId\)/)
    assert.match(page, /getClassRankings\(/)
    assert.match(page, /filterRankingPupils\(ranking\?\.pupils \?\? \[\], query\)/)
    assert.match(page, /paginateRankingPupils\(filteredPupils, page\)/)
    assert.match(page, /positionText\(\s*pupil,\s*ranking\.rankingEnabled,?\s*\)/)
    assert.match(page, /Unified class ranking/)
    assert.match(page, /rankingStatusLabel\(ranking\.rankingStatus\)/)
    assert.match(
      page,
      /rankingStatusDescription\(\s*ranking\.rankingStatus,\s*ranking\.comparisonSubjects\.length,?\s*\)/,
    )
    assert.match(page, /ranking\.comparisonSubjects/)
    assert.match(page, /Pupils are never ranked against different subject coverage/)
    assert.match(page, /Tie policy: \{tiePolicyText\(ranking\.tiePolicy\)\}/)
    assert.match(page, /Pupils on roll/)
    assert.match(page, /Ranked pupils/)
    assert.match(page, /Awaiting scores/)
    assert.match(page, /Class average/)
    assert.match(page, /Last updated/)
    assert.match(page, /formatDateTime\(ranking\.lastUpdated\)/)
    assert.match(page, /Ranking is disabled for this school and term/)
    assert.match(page, /Awaiting sufficient scores\. Positions, totals and averages appear/)
    assert.match(
      page,
      /No position, total score or average has\s+been estimated/,
    )
    assert.match(page, /awaiting sufficient scores for every subject in the comparison\s+basis/)
    assert.match(page, /no missing mark is treated as zero/)
    // The page never claims acceptance is required to see provisional rankings
    // and never mentions next-term reopening/dates or stale categories.
    assert.doesNotMatch(page, /Insufficient data/)
    assert.doesNotMatch(page, /Official class ranking/)
    assert.doesNotMatch(
      page,
      /Rankings will appear once valid assessment scores are submitted/,
    )
    assert.doesNotMatch(page, /complete accepted results for every active class subject/)
    assert.doesNotMatch(page, /insufficient assessment data for ranking/)
    assert.doesNotMatch(page, /Not ranked/)
    assert.doesNotMatch(page, /—/)
    assert.doesNotMatch(page, /attendance/i)
    assert.doesNotMatch(page, /reopening|REPORT_REOPENING|next academic term/i)

    // Official order is rendered as received; the page only filters/paginates.
    assert.doesNotMatch(page, /\.sort\(/)
    assert.doesNotMatch(page, /rankClassPositions|rankSubjectScores|averageCenti/)

    // Live refresh on score changes: polling, focus/visibility, save signal and
    // manual retry.
    assert.match(page, /WIDGET_POLL_MS/)
    assert.match(page, /setInterval\([\s\S]{0,160}WIDGET_POLL_MS/)
    assert.match(page, /document\.visibilityState === 'hidden'/)
    assert.match(page, /window\.addEventListener\('focus', refreshOnReturn\)/)
    assert.match(page, /window\.addEventListener\(RANKINGS_REFRESH_EVENT, refreshOnReturn\)/)
    assert.match(page, /document\.addEventListener\('visibilitychange', refreshOnReturn\)/)
    assert.match(page, /window\.removeEventListener\(RANKINGS_REFRESH_EVENT, refreshOnReturn\)/)
    assert.match(page, /loadAdminRankings\(true\)/)
    assert.match(page, /loadTeacherRankings\(true\)/)
    // Admin rankings are keyed by class/year/term to prevent cross-context flash.
    assert.match(page, /adminLoadedRankings\.key === adminRankingKey/)
    assert.match(page, /adminContextPending/)
    assert.match(page, /setAdminLoadedRankings/)

    // Search by name or admission number.
    assert.match(page, /Search pupils/)
    assert.match(page, /placeholder="Search by name or admission number"/)
    assert.match(page, /No pupils match your search/)
    assert.match(page, /Clear search/)

    // Desktop table, mobile cards and accessible semantics.
    assert.match(page, /hidden overflow-x-auto md:block/)
    assert.match(page, /<table className="w-full min-w-\[720px\] text-left text-sm">/)
    assert.match(page, /<caption className="sr-only">/)
    assert.match(page, /scope="col"[\s\S]{0,80}Position/)
    assert.match(page, /scope="col"[\s\S]{0,80}Pupil/)
    assert.match(page, /scope="col"[\s\S]{0,80}Admission number/)
    assert.match(page, /Total score/)
    assert.match(page, /Average/)
    assert.match(page, /scoreText\(pupil\.total, \{/)
    assert.match(page, /scoreText\(pupil\.average, \{/)
    assert.match(page, /unavailable: 'Not available'/)
    assert.match(page, /pupil\.position === 1/)
    assert.match(page, /pupil\.position === 2/)
    assert.match(page, /pupil\.position === 3/)
    assert.doesNotMatch(page, />Trend</)
    assert.doesNotMatch(page, />POSITION<\/th>/)
    assert.match(page, /<ul className="divide-y divide-slate-200 md:hidden">/)
    assert.match(page, /aria-label="Previous page of rankings"/)
    assert.match(page, /aria-label="Next page of rankings"/)
    assert.match(page, /Page \{pageInfo\.page\} of \{pageInfo\.totalPages\}/)

    // Loading, empty, search-empty and retry states.
    assert.match(page, /<LoadingPanel label="Loading class rankings…" \/>/)
    assert.match(page, /<ErrorNotice message=\{error\} onRetry=\{handleRefresh\} \/>/)
    assert.match(page, /No class selected for this term/)
    assert.match(page, /No assigned class yet/)
    assert.match(page, /No pupils on roll/)
    assert.match(page, /Refresh/)
  })

  it('keeps admin class selection and class-teacher terms within their roles and year', async () => {
    const page = await source('../src/pages/dashboard/RankingsPage.tsx')

    assert.match(page, /const ranking = isAdmin \? adminRankings : teacherRankings/)
    assert.match(page, /isAdmin\s*\?\s*adminClasses\.map/)
    assert.match(page, /teacherClasses\.map/)
    assert.match(page, /termOptions\.filter\(\s*\(option\) => option\.yearId === activeClass\.academicYearId,?\s*\)/)
    assert.match(page, /const displayedTermId = isAdmin\s*\?\s*selectedTermId\s*:\s*\(activeTerm\?\.termId \?\? selectedTermId\)/)
    assert.match(page, /No active class assignment is linked to your account/)
    assert.match(page, /Only terms in your assigned class academic year can be selected/)
  })

  it('uses the single shared rankings API and private authenticated photo URLs', async () => {
    const api = await source('../src/rankings/api.ts')
    const widget = await source('../src/rankings/OverallPositionWidget.tsx')
    const widgetLogic = await source('../src/rankings/widget-logic.ts')

    assert.match(api, /\/api\/schools\/\$\{encodeURIComponent\(schoolId\)\}\/reports\/class-rankings\?\$\{params\.toString\(\)\}/)
    assert.match(api, /apiRequest<\{ rankings: ClassRankingsResult \}>/)
    assert.match(api, /new URLSearchParams/)
    assert.match(api, /academicYearId: query\.academicYearId/)
    assert.match(api, /academicTermId: query\.academicTermId/)
    assert.match(api, /classId: query\.classId/)
    assert.doesNotMatch(api, /localStorage|sessionStorage|document\.cookie/)
    assert.match(widget, /apiAssetUrl\(source\)/)
    assert.match(widget, /crossOrigin="use-credentials"/)
    assert.doesNotMatch(widget, /\/photo\?v=/)
    assert.doesNotMatch(widgetLogic, /localStorage|sessionStorage|document\.cookie/)
  })
})
