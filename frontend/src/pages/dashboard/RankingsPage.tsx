import {
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  Trophy,
  UserRound,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  PageHeader,
  Panel,
  SelectField,
} from '../../components/ui'
import { formatDateTime } from '../../lib/format'
import { listReportClasses } from '../../reports/api'
import type { ReportClass } from '../../reports/types'
import { useSchool } from '../../schools/use-school'
import { getClassRankings } from '../../rankings/api'
import { useClassRankingsContext } from '../../rankings/class-rankings-context'
import { RankingPupilAvatar } from '../../rankings/OverallPositionWidget'
import {
  filterRankingPupils,
  paginateRankingPupils,
  positionText,
  rankingStatusDescription,
  rankingStatusLabel,
  scoreText,
  tiePolicyText,
} from '../../rankings/rankings-logic'
import { RANKINGS_REFRESH_EVENT } from '../../rankings/refresh-signal'
import { WIDGET_POLL_MS } from '../../rankings/widget-logic'
import type { ClassRankingsResult, RankingStatus } from '../../rankings/types'

function rankingStatusTone(status: RankingStatus): string {
  return status === 'FINAL'
    ? 'bg-[#137026]/12 text-[#137026]'
    : 'bg-amber-100 text-[#7a5400]'
}

function positionBadgeClass(
  pupil: ClassRankingsResult['pupils'][number],
  rankingEnabled: boolean,
): string {
  if (!pupil.eligible || !rankingEnabled || pupil.position === null) {
    return 'border border-slate-300 bg-slate-50 text-slate-700'
  }
  if (pupil.position === 1) {
    return 'border border-amber-300 bg-amber-50 text-[#6b4a00]'
  }
  if (pupil.position === 2) {
    return 'border border-slate-300 bg-slate-100 text-slate-700'
  }
  if (pupil.position === 3) {
    return 'border border-orange-300 bg-orange-50 text-[#7c3a00]'
  }
  return 'border border-gradely-blue/25 bg-gradely-blue/10 text-gradely-navy'
}

export default function RankingsPage() {
  const { schoolId, role, isAdmin } = useSchool()
  const {
    teacherClasses,
    teacherClassesLoading,
    teacherClassesError,
    reloadTeacherClasses,
    activeClass,
    selectClass,
    termOptions,
    activeTerm,
    selectedTermId,
    setSelectedTermId,
    termsLoading,
    termsError,
    reloadTerms,
    rankings: teacherRankings,
    rankingsLoading: teacherRankingsLoading,
    rankingsError: teacherRankingsError,
    loadRankings: loadTeacherRankings,
  } = useClassRankingsContext()

  // School administrators have no single assigned class, so this page uses the
  // same class list as reports to choose one. Class teachers use the shared
  // active-class context that also drives the widget and Class Dashboard.
  const [adminClasses, setAdminClasses] = useState<ReportClass[]>([])
  const [adminClassId, setAdminClassId] = useState('')
  const [adminClassesLoading, setAdminClassesLoading] = useState(false)
  const [adminClassesError, setAdminClassesError] = useState<string | null>(null)
  const [adminLoadedRankings, setAdminLoadedRankings] = useState<{
    key: string | null
    rankings: ClassRankingsResult | null
    error: string | null
  }>({ key: null, rankings: null, error: null })
  const [adminRankingsLoadingState, setAdminRankingsLoadingState] =
    useState(false)
  const [adminRefreshKey, setAdminRefreshKey] = useState(0)
  const didRefreshTeacherOnOpen = useRef(false)

  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const adminRankingKey =
    isAdmin && schoolId && activeTerm && adminClassId
      ? [schoolId, adminClassId, activeTerm.yearId, activeTerm.termId].join('|')
      : null

  useEffect(() => {
    if (!isAdmin || !schoolId || !activeTerm) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAdminClasses([])
      setAdminClassId('')
      setAdminClassesError(null)
      setAdminClassesLoading(false)
      return
    }

    let cancelled = false
    setAdminClassesLoading(true)
    setAdminClassesError(null)

    void listReportClasses(schoolId, activeTerm.yearId, activeTerm.termId)
      .then((response) => {
        if (cancelled) return
        setAdminClasses(response.classes)
        setAdminClassId((current) =>
          current && response.classes.some((item) => item.id === current)
            ? current
            : (response.classes[0]?.id ?? ''),
        )
      })
      .catch((cause) => {
        if (cancelled) return
        setAdminClasses([])
        setAdminClassId('')
        setAdminClassesError(
          cause instanceof Error
            ? cause.message
            : 'Could not load the classes for this term.',
        )
      })
      .finally(() => {
        if (!cancelled) setAdminClassesLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [activeTerm, adminRefreshKey, isAdmin, schoolId])

  useEffect(() => {
    if (!isAdmin || !schoolId || !activeTerm || !adminClassId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAdminLoadedRankings({ key: null, rankings: null, error: null })
      setAdminRankingsLoadingState(false)
      return
    }

    const contextKey = [
      schoolId,
      adminClassId,
      activeTerm.yearId,
      activeTerm.termId,
    ].join('|')
    let cancelled = false
    const loadAdminRankings = (silent: boolean) => {
      if (!silent) {
        setAdminLoadedRankings((current) =>
          current.key === contextKey
            ? { ...current, error: null }
            : { key: contextKey, rankings: null, error: null },
        )
        setAdminRankingsLoadingState(true)
      }

      void getClassRankings(schoolId, {
        academicYearId: activeTerm.yearId,
        academicTermId: activeTerm.termId,
        classId: adminClassId,
      })
        .then((response) => {
          if (!cancelled) {
            setAdminLoadedRankings({
              key: contextKey,
              rankings: response.rankings,
              error: null,
            })
          }
        })
        .catch((cause) => {
          if (!cancelled && !silent) {
            setAdminLoadedRankings((current) => ({
              key: contextKey,
              rankings: current.key === contextKey ? current.rankings : null,
              error:
                cause instanceof Error
                  ? cause.message
                  : 'Could not load the official class rankings.',
            }))
          }
        })
        .finally(() => {
          if (!cancelled && !silent) setAdminRankingsLoadingState(false)
        })
    }

    loadAdminRankings(false)
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      loadAdminRankings(true)
    }, WIDGET_POLL_MS)
    let lastRefresh = 0
    let trailingRefresh: ReturnType<typeof setTimeout> | null = null
    const refreshOnReturn = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      const wait = 5_000 - (now - lastRefresh)

      if (wait > 0) {
        // Trailing refresh: a save or review decision still updates the page
        // once the throttle window ends, without a burst of requests.
        if (trailingRefresh === null) {
          trailingRefresh = setTimeout(() => {
            trailingRefresh = null
            refreshOnReturn()
          }, wait)
        }
        return
      }

      lastRefresh = now
      loadAdminRankings(true)
    }
    window.addEventListener('focus', refreshOnReturn)
    window.addEventListener(RANKINGS_REFRESH_EVENT, refreshOnReturn)
    document.addEventListener('visibilitychange', refreshOnReturn)

    return () => {
      cancelled = true
      clearInterval(timer)
      window.removeEventListener('focus', refreshOnReturn)
      window.removeEventListener(RANKINGS_REFRESH_EVENT, refreshOnReturn)
      document.removeEventListener('visibilitychange', refreshOnReturn)
      if (trailingRefresh !== null) clearTimeout(trailingRefresh)
    }
  }, [
    activeTerm,
    adminClassId,
    adminRefreshKey,
    isAdmin,
    schoolId,
  ])

  // Refresh once when a class teacher opens the full Ranking page so recently
  // accepted scores are reflected immediately, then rely on the shared poll.
  useEffect(() => {
    if (isAdmin || !activeTerm || didRefreshTeacherOnOpen.current) return
    didRefreshTeacherOnOpen.current = true
    void loadTeacherRankings(true)
  }, [activeTerm, isAdmin, loadTeacherRankings])

  const adminLoadedForContext = adminLoadedRankings.key === adminRankingKey
  const adminRankings = adminLoadedForContext
    ? adminLoadedRankings.rankings
    : null
  const adminRankingsError = adminLoadedForContext
    ? adminLoadedRankings.error
    : null
  const adminContextPending =
    adminRankingKey !== null && adminLoadedRankings.key !== adminRankingKey
  const adminRankingsLoading =
    adminRankingsLoadingState || adminContextPending

  const ranking = isAdmin ? adminRankings : teacherRankings
  const loading = isAdmin
    ? adminRankingsLoading || adminClassesLoading || termsLoading
    : teacherRankingsLoading || teacherClassesLoading || termsLoading
  const error = isAdmin
    ? (adminClassesError ?? adminRankingsError)
    : (teacherClassesError ?? teacherRankingsError)
  const termOptionsForRole =
    isAdmin || !activeClass?.academicYearId
      ? termOptions
      : termOptions.filter(
          (option) => option.yearId === activeClass.academicYearId,
        )
  const displayedTermId = isAdmin
    ? selectedTermId
    : (activeTerm?.termId ?? selectedTermId)
  const classOptions = isAdmin
    ? adminClasses.map((item) => ({ id: item.id, label: item.name }))
    : teacherClasses.map((item) => ({
        id: item.classId,
        label: item.className,
      }))
  const selectedClassId = isAdmin ? adminClassId : (activeClass?.classId ?? '')

  const handleRefresh = useCallback(() => {
    if (isAdmin) {
      setAdminRefreshKey((current) => current + 1)
      void reloadTerms()
    } else {
      void reloadTeacherClasses()
      void loadTeacherRankings(false)
      void reloadTerms()
    }
  }, [
    isAdmin,
    loadTeacherRankings,
    reloadTeacherClasses,
    reloadTerms,
  ])

  const filteredPupils = useMemo(
    () => filterRankingPupils(ranking?.pupils ?? [], query),
    [query, ranking],
  )
  const pageInfo = useMemo(
    () => paginateRankingPupils(filteredPupils, page),
    [filteredPupils, page],
  )

  const rankedCount = ranking?.rankedCount ?? 0
  const hasRows = Boolean(ranking && ranking.pupils.length > 0)
  const hasSearch = query.trim().length > 0

  return (
    <div className="space-y-6">
      <PageHeader
        title="CLASS RANKINGS"
        description="Class positions calculated from the latest saved assessment scores for the active academic year and term, including drafts not yet submitted or accepted. Acceptance changes the status from provisional to final; it never starts a separate ranking. Ties follow the school's configured ranking policy."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRefresh}
            loading={loading}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            Refresh
          </Button>
        }
      />

      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Academic term"
            value={displayedTermId}
            onChange={(event) => {
              setSelectedTermId(event.target.value)
              setPage(1)
            }}
            disabled={termsLoading || termOptionsForRole.length === 0}
            hint={
              isAdmin
                ? 'Rankings are always read from the selected term; no earlier term is substituted.'
                : 'Only terms in your assigned class academic year can be selected.'
            }
          >
            {termOptionsForRole.length === 0 ? (
              <option value="">No terms available</option>
            ) : null}
            {termOptionsForRole.map((option) => (
              <option key={option.termId} value={option.termId}>
                {option.label}
              </option>
            ))}
          </SelectField>

          <SelectField
            label={isAdmin ? 'Class' : 'Assigned class'}
            value={selectedClassId}
            onChange={(event) => {
              if (isAdmin) {
                setAdminClassId(event.target.value)
              } else {
                selectClass(event.target.value)
              }
              setPage(1)
            }}
            disabled={
              loading || classOptions.length === 0 || classOptions.length === 1
            }
            hint={
              classOptions.length === 1
                ? isAdmin
                  ? 'This is the only class available for the selected term.'
                  : 'Your only active class assignment is selected.'
                : undefined
            }
          >
            {classOptions.length === 0 ? (
              <option value="">No classes available</option>
            ) : null}
            {classOptions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </SelectField>
        </div>
      </Panel>

      {termsError ? (
        <ErrorNotice
          message={termsError}
          onRetry={() => void reloadTerms()}
        />
      ) : null}

      {error && !ranking ? (
        <ErrorNotice message={error} onRetry={handleRefresh} />
      ) : null}

      {loading && !ranking ? (
        <LoadingPanel label="Loading class rankings…" />
      ) : null}

      {!loading && !error && !termsError && !ranking ? (
        <EmptyState
          icon={UserRound}
          title={
            isAdmin
              ? 'No class selected for this term'
              : 'No assigned class yet'
          }
          description={
            isAdmin
              ? 'There are no classes with active pupil enrollments for the selected academic term.'
              : 'No active class assignment is linked to your account. Ask a school administrator to assign you to a class.'
          }
        />
      ) : null}

      {ranking ? (
        <>
          {error ? <ErrorNotice message={error} onRetry={handleRefresh} /> : null}

          <Panel>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-bold tracking-wide text-gradely-muted uppercase">
                  Unified class ranking
                </p>
                <h2 className="mt-1 flex items-center gap-2 text-2xl font-extrabold tracking-tight text-gradely-navy">
                  <Trophy
                    aria-hidden="true"
                    className="size-6 shrink-0 text-[#9a6b00]"
                  />
                  <span className="min-w-0 break-words">
                    {ranking.class.name}
                  </span>
                </h2>
                <p className="mt-1 text-sm text-gradely-muted">
                  {ranking.school.name}
                  {' · '}
                  {ranking.academicYear.name}
                  {' · '}
                  {ranking.academicTerm.name}
                </p>
              </div>
              <div className="flex flex-col items-start gap-2 sm:items-end">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-extrabold tracking-[0.12em] ${rankingStatusTone(
                    ranking.rankingStatus,
                  )}`}
                >
                  {rankingStatusLabel(ranking.rankingStatus)}
                </span>
                {ranking.rankingEnabled ? (
                  <p className="rounded-full bg-gradely-blue/10 px-3 py-1 text-xs font-semibold text-gradely-navy">
                    Tie policy: {tiePolicyText(ranking.tiePolicy)}
                  </p>
                ) : null}
              </div>
            </div>

            <p className="mt-3 text-sm text-gradely-muted">
              {rankingStatusDescription(
                ranking.rankingStatus,
                ranking.comparisonSubjects.length,
              )}
            </p>

            <p className="mt-2 text-sm text-gradely-muted">
              {ranking.comparisonSubjects.length > 0 ? (
                <>
                  Compared across{' '}
                  <span className="font-semibold text-gradely-text">
                    {ranking.comparisonSubjects
                      .map((subject) => subject.name)
                      .join(', ')}
                  </span>
                  . Pupils are never ranked against different subject coverage.
                </>
              ) : (
                'No subject has a complete saved score yet, so no positions, totals or averages are shown.'
              )}
            </p>

            <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-200 pt-5 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <dt className="text-xs font-semibold text-gradely-muted">
                  Pupils on roll
                </dt>
                <dd className="mt-1 text-lg font-extrabold text-gradely-text">
                  {ranking.onRoll}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-gradely-muted">
                  Ranked pupils
                </dt>
                <dd className="mt-1 text-lg font-extrabold text-gradely-text">
                  {rankedCount}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-gradely-muted">
                  Awaiting scores
                </dt>
                <dd className="mt-1 text-lg font-extrabold text-gradely-text">
                  {ranking.ineligibleCount}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-gradely-muted">
                  Class average
                </dt>
                <dd className="mt-1 text-lg font-extrabold text-gradely-text">
                  {scoreText(ranking.classAverage, {
                    suffix: '%',
                    unavailable: 'Not available',
                  })}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-gradely-muted">
                  Academic year
                </dt>
                <dd className="mt-1 text-sm font-bold text-gradely-text">
                  {ranking.academicYear.name}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-gradely-muted">
                  Last updated
                </dt>
                <dd className="mt-1 text-sm font-bold text-gradely-text">
                  {ranking.lastUpdated
                    ? formatDateTime(ranking.lastUpdated)
                    : 'Not available'}
                </dd>
              </div>
            </dl>
          </Panel>

          {!ranking.rankingEnabled ? (
            <div
              role="status"
              className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
            >
              Ranking is disabled for this school and term. Complete totals and
              averages remain visible, but no class positions are assigned.
            </div>
          ) : null}

          {ranking.rankingEnabled &&
          ranking.pupils.length > 0 &&
          rankedCount === 0 ? (
            <div
              role="status"
              className="rounded-2xl border border-gradely-blue/25 bg-gradely-blue/5 p-4 text-sm text-gradely-navy"
            >
              Awaiting sufficient scores. Positions, totals and averages appear
              automatically once complete saved scores cover the same subjects;
              submission or School Admin acceptance is not required to see
              provisional rankings. No position, total score or average has
              been estimated.
            </div>
          ) : null}

          {ranking.rankingEnabled &&
          ranking.ineligibleCount > 0 &&
          rankedCount > 0 ? (
            <div
              role="status"
              className="rounded-2xl border border-slate-300 bg-white p-4 text-sm text-gradely-muted"
            >
              {ranking.ineligibleCount}{' '}
              {ranking.ineligibleCount === 1 ? 'pupil is' : 'pupils are'}{' '}
              awaiting sufficient scores for every subject in the comparison
              basis. They are listed without a position, total score or average;
              no missing mark is treated as zero and no value has been
              estimated.
            </div>
          ) : null}

          <Panel className="overflow-hidden p-0">
            <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="w-full max-w-md">
                <label
                  htmlFor="rankings-search"
                  className="block text-sm font-semibold text-gradely-text"
                >
                  Search pupils
                </label>
                <div className="relative mt-1.5">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gradely-muted"
                  />
                  <input
                    id="rankings-search"
                    type="search"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value)
                      setPage(1)
                    }}
                    placeholder="Search by name or admission number"
                    className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-3 pl-9 text-sm text-gradely-text shadow-sm transition-colors placeholder:text-slate-400 focus:border-gradely-blue focus:ring-2 focus:ring-gradely-blue/25 focus:outline-none"
                  />
                </div>
              </div>
              <p
                aria-live="polite"
                className="text-xs font-semibold text-gradely-muted"
              >
                {pageInfo.totalItems}{' '}
                {pageInfo.totalItems === 1 ? 'pupil' : 'pupils'} shown
                {hasSearch ? ' for your search' : ''}
              </p>
            </div>

            {!hasRows ? (
              <div className="p-6">
                <EmptyState
                  icon={UserRound}
                  title="No pupils on roll"
                  description="No active pupils are enrolled in this class for the selected academic year and term."
                />
              </div>
            ) : filteredPupils.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={Search}
                  title="No pupils match your search"
                  description="Check the spelling or search by admission number."
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setQuery('')
                        setPage(1)
                      }}
                    >
                      Clear search
                    </Button>
                  }
                />
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[720px] text-left text-sm">
                    <caption className="sr-only">
                      Class rankings for {ranking.class.name},{' '}
                      {ranking.academicYear.name} {ranking.academicTerm.name}
                    </caption>
                    <thead className="bg-gradely-light text-xs tracking-wide text-gradely-muted uppercase">
                      <tr>
                        <th scope="col" className="px-4 py-3 font-bold">
                          Position
                        </th>
                        <th scope="col" className="px-4 py-3 font-bold">
                          Pupil
                        </th>
                        <th scope="col" className="px-4 py-3 font-bold">
                          Admission number
                        </th>
                        <th
                          scope="col"
                          className="px-4 py-3 text-right font-bold"
                        >
                          Total score
                        </th>
                        <th
                          scope="col"
                          className="px-4 py-3 text-right font-bold"
                        >
                          Average
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {pageInfo.items.map((pupil) => (
                        <tr
                          key={pupil.pupilId}
                          className="align-middle hover:bg-gradely-light/70"
                        >
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`inline-flex max-w-[11rem] justify-center rounded-full px-2.5 py-1 text-center text-xs leading-tight font-extrabold ${positionBadgeClass(
                                pupil,
                                ranking.rankingEnabled,
                              )}`}
                            >
                              {positionText(
                                pupil,
                                ranking.rankingEnabled,
                              )}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex min-w-0 items-center gap-3">
                              <RankingPupilAvatar
                                pupil={pupil}
                                className="size-10"
                              />
                              <div className="min-w-0">
                                <p className="max-w-[16rem] font-bold break-words text-gradely-text">
                                  {pupil.fullName}
                                </p>
                                {!pupil.eligible && pupil.failure ? (
                                  <p className="mt-0.5 max-w-md text-xs text-slate-600">
                                    {pupil.failure.message}
                                  </p>
                                ) : null}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs font-semibold whitespace-nowrap text-gradely-muted">
                            {pupil.admissionNumber}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold whitespace-nowrap text-gradely-text">
                            {scoreText(pupil.total, {
                              unavailable: 'Not available',
                            })}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold whitespace-nowrap text-gradely-text">
                            {scoreText(pupil.average, {
                              suffix: '%',
                              unavailable: 'Not available',
                            })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <ul className="divide-y divide-slate-200 md:hidden">
                  {pageInfo.items.map((pupil) => (
                    <li key={pupil.pupilId}>
                      <article className="p-4">
                        <div className="flex items-start gap-3">
                          <RankingPupilAvatar
                            pupil={pupil}
                            className="size-12"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h3 className="text-sm font-extrabold text-gradely-text">
                                  {pupil.fullName}
                                </h3>
                                <p className="mt-0.5 text-xs text-gradely-muted">
                                  {pupil.admissionNumber}
                                </p>
                              </div>
                              <span
                                className={`inline-flex max-w-[10rem] shrink-0 justify-center rounded-full px-2.5 py-1 text-center text-xs leading-tight font-extrabold ${positionBadgeClass(
                                  pupil,
                                  ranking.rankingEnabled,
                                )}`}
                              >
                                {positionText(
                                  pupil,
                                  ranking.rankingEnabled,
                                )}
                              </span>
                            </div>
                            <dl className="mt-3 grid grid-cols-2 gap-3 rounded-xl bg-gradely-light p-3 text-xs">
                              <div>
                                <dt className="font-semibold text-gradely-muted">
                                  Total score
                                </dt>
                                <dd className="mt-0.5 font-extrabold text-gradely-text">
                                  {scoreText(pupil.total, {
                                    unavailable: 'Not available',
                                  })}
                                </dd>
                              </div>
                              <div>
                                <dt className="font-semibold text-gradely-muted">
                                  Average
                                </dt>
                                <dd className="mt-0.5 font-extrabold text-gradely-text">
                                  {scoreText(pupil.average, {
                                    suffix: '%',
                                    unavailable: 'Not available',
                                  })}
                                </dd>
                              </div>
                            </dl>
                            {!pupil.eligible && pupil.failure ? (
                              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                                {pupil.failure.message}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </article>
                    </li>
                  ))}
                </ul>

                <div className="flex flex-col gap-3 border-t border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs font-semibold text-gradely-muted">
                    Showing {pageInfo.startIndex}–{pageInfo.endIndex} of{' '}
                    {pageInfo.totalItems}
                  </p>
                  <div className="flex items-center justify-between gap-2 sm:justify-end">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={pageInfo.page <= 1}
                      onClick={() =>
                        setPage(Math.max(1, pageInfo.page - 1))
                      }
                      aria-label="Previous page of rankings"
                    >
                      <ChevronLeft aria-hidden="true" className="size-4" />
                      Previous
                    </Button>
                    <span className="px-1 text-xs font-bold text-gradely-text">
                      Page {pageInfo.page} of {pageInfo.totalPages}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={pageInfo.page >= pageInfo.totalPages}
                      onClick={() =>
                        setPage(Math.min(pageInfo.totalPages, pageInfo.page + 1))
                      }
                      aria-label="Next page of rankings"
                    >
                      Next
                      <ChevronRight aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </div>
              </>
            )}
          </Panel>
        </>
      ) : null}

      {/* The role comes from the authenticated membership; kept here so the
          rendered page and tests make the permissions boundary explicit. */}
      <p className="sr-only">
        Rankings access is limited to school administrators and assigned class
        teachers for {role === 'SCHOOL_ADMIN' ? 'their school' : 'their class'}.
      </p>
    </div>
  )
}
