import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useAcademicTerms } from '../reports/use-academic-terms'
import { getClassDashboard } from '../schools/api'
import { useSchool } from '../schools/use-school'
import type { ClassDashboardClass } from '../schools/types'
import { getClassRankings } from './api'
import {
  ClassRankingsContext,
  type ClassRankingsContextValue,
} from './class-rankings-context'
import type { ClassRankingsResult } from './types'
import { RANKINGS_REFRESH_EVENT } from './refresh-signal'
import { WIDGET_POLL_MS } from './widget-logic'

/**
 * Persistent rankings owner mounted once by DashboardLayout.
 *
 * It shares the class teacher's authoritative active class with the Class
 * Dashboard and widget, selects the active academic term, and keeps the
 * widget's official data fresh on a separate 60-second poll. That poll never
 * touches the 30-second display playback, which lives in the widget itself.
 */
export function ClassRankingsProvider({ children }: { children: ReactNode }) {
  const { schoolId, role, isSubjectSession } = useSchool()
  const canLoadTeacherClasses =
    Boolean(schoolId) && (role === 'CLASS_TEACHER' || isSubjectSession)

  const [teacherClasses, setTeacherClasses] = useState<ClassDashboardClass[]>(
    [],
  )
  const [teacherClassesLoading, setTeacherClassesLoading] = useState(false)
  const [teacherClassesError, setTeacherClassesError] = useState<string | null>(
    null,
  )
  const [selectedClassId, setSelectedClassId] = useState('')

  const teacherClassesRequest = useRef(0)

  const reloadTeacherClasses = useCallback(async () => {
    const requestId = ++teacherClassesRequest.current

    if (!schoolId || !canLoadTeacherClasses) {
      setTeacherClasses([])
      setSelectedClassId('')
      setTeacherClassesError(null)
      setTeacherClassesLoading(false)
      return
    }

    setTeacherClassesLoading(true)

    try {
      const response = await getClassDashboard(schoolId)

      if (requestId !== teacherClassesRequest.current) return

      setTeacherClasses(response.classes)
      setSelectedClassId((current) =>
        current &&
        response.classes.some((item) => item.classId === current)
          ? current
          : (response.classes[0]?.classId ?? ''),
      )
      setTeacherClassesError(null)
    } catch (cause) {
      if (requestId !== teacherClassesRequest.current) return

      setTeacherClasses([])
      setTeacherClassesError(
        cause instanceof Error
          ? cause.message
          : 'Could not load your assigned class.',
      )
    } finally {
      if (requestId === teacherClassesRequest.current) {
        setTeacherClassesLoading(false)
      }
    }
  }, [canLoadTeacherClasses, schoolId])

  useEffect(() => {
    // Clear stale class context immediately when the school or identity changes.
    setTeacherClasses([])
    setSelectedClassId('')
    void reloadTeacherClasses()
  }, [reloadTeacherClasses])

  const {
    options: termOptions,
    selected: selectedTerm,
    selectedTermId,
    setSelectedTermId,
    loading: termsLoading,
    error: termsError,
    reload: reloadTerms,
  } = useAcademicTerms(schoolId)

  const activeClass =
    teacherClasses.find((item) => item.classId === selectedClassId) ??
    teacherClasses[0] ??
    null

  const classAcademicYearId = activeClass?.academicYearId ?? null
  const activeTerm = useMemo(() => {
    if (!selectedTerm) return null

    // A class is associated with one academic year. If the calendar's current
    // term belongs to another year, keep the class's own year rather than
    // reading rankings from an unrelated term.
    if (
      classAcademicYearId &&
      selectedTerm.yearId !== classAcademicYearId
    ) {
      return (
        termOptions.find(
          (option) =>
            option.yearId === classAcademicYearId && option.isCurrent,
        ) ??
        termOptions.find((option) => option.yearId === classAcademicYearId) ??
        selectedTerm
      )
    }

    return selectedTerm
  }, [classAcademicYearId, selectedTerm, termOptions])

  const activeClassId = activeClass?.classId ?? null
  const activeYearId = activeTerm?.yearId ?? null
  const activeTermId = activeTerm?.termId ?? null
  const canLoadRankings =
    Boolean(schoolId && activeClassId && activeYearId && activeTermId) &&
    role === 'CLASS_TEACHER' &&
    !isSubjectSession

  // Depend only on the authoritative primitive identifiers. A same-context
  // class/term reload produces fresh objects but must not clear rankings or
  // restart the widget's playback; a real class, year, term or school change
  // produces a new query and does.
  const rankingQuery = useMemo(
    () =>
      canLoadRankings && schoolId && activeClassId && activeYearId && activeTermId
        ? {
            schoolId,
            academicYearId: activeYearId,
            academicTermId: activeTermId,
            classId: activeClassId,
          }
        : null,
    [
      activeClassId,
      activeTermId,
      activeYearId,
      canLoadRankings,
      schoolId,
    ],
  )

  // Rankings are stored with the context key they were loaded for, so a
  // class, term or school switch can never render the previous context's
  // pupils while the new request is still in flight.
  const [loadedRankings, setLoadedRankings] = useState<{
    key: string | null
    rankings: ClassRankingsResult | null
    error: string | null
  }>({ key: null, rankings: null, error: null })
  const [rankingsLoadingState, setRankingsLoadingState] = useState(false)
  const rankingsRequest = useRef(0)
  const rankingsContextKey = useRef<string | null>(null)
  const rankingKey = rankingQuery
    ? [
        rankingQuery.schoolId,
        rankingQuery.classId,
        rankingQuery.academicYearId,
        rankingQuery.academicTermId,
      ].join('|')
    : null

  const loadRankings = useCallback(
    async (silent = false) => {
      if (!rankingQuery) {
        rankingsRequest.current += 1
        setLoadedRankings({ key: null, rankings: null, error: null })
        setRankingsLoadingState(false)
        return
      }

      const queryKey = [
        rankingQuery.schoolId,
        rankingQuery.classId,
        rankingQuery.academicYearId,
        rankingQuery.academicTermId,
      ].join('|')
      const requestId = ++rankingsRequest.current

      if (!silent) {
        setRankingsLoadingState(true)
        setLoadedRankings((current) =>
          current.key === queryKey
            ? { ...current, error: null }
            : { key: queryKey, rankings: null, error: null },
        )
      }

      try {
        const response = await getClassRankings(rankingQuery.schoolId, {
          academicYearId: rankingQuery.academicYearId,
          academicTermId: rankingQuery.academicTermId,
          classId: rankingQuery.classId,
        })

        if (requestId !== rankingsRequest.current) return

        setLoadedRankings({
          key: queryKey,
          rankings: response.rankings,
          error: null,
        })
      } catch (cause) {
        if (requestId !== rankingsRequest.current) return

        setLoadedRankings((current) => ({
          key: queryKey,
          rankings: current.key === queryKey ? current.rankings : null,
          error:
            cause instanceof Error
              ? cause.message
              : 'Could not load the official class rankings.',
        }))
      } finally {
        if (requestId === rankingsRequest.current) {
          setRankingsLoadingState(false)
        }
      }
    },
    [rankingQuery],
  )

  useEffect(() => {
    const contextChanged = rankingsContextKey.current !== rankingKey
    rankingsContextKey.current = rankingKey
    rankingsRequest.current += 1

    // Context changes must clear immediately so another class or term can never
    // flash behind the new widget/page. Same-context refreshes keep the data.
    if (contextChanged || !rankingQuery) {
      setLoadedRankings({ key: rankingKey, rankings: null, error: null })
      setRankingsLoadingState(false)
    }

    if (!rankingQuery) return

    void loadRankings(false)
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void loadRankings(true)
    }, WIDGET_POLL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [loadRankings, rankingKey, rankingQuery])

  // Refresh promptly when the user returns to the tab/page after submitting or
  // accepting scores, without a rapid burst of duplicate requests. The same
  // throttled refresh reacts to completed score saves and review decisions
  // through the in-app signal, so draft saves update rankings automatically.
  useEffect(() => {
    if (!rankingQuery) return

    let lastRefresh = 0
    let trailingRefresh: ReturnType<typeof setTimeout> | null = null
    const refreshOnReturn = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      const wait = 5_000 - (now - lastRefresh)

      if (wait > 0) {
        // Trailing refresh: the latest save still shows once the throttle
        // window ends, while at most one request runs per five seconds.
        if (trailingRefresh === null) {
          trailingRefresh = setTimeout(() => {
            trailingRefresh = null
            refreshOnReturn()
          }, wait)
        }
        return
      }

      lastRefresh = now
      void loadRankings(true)
    }

    window.addEventListener('focus', refreshOnReturn)
    window.addEventListener(RANKINGS_REFRESH_EVENT, refreshOnReturn)
    document.addEventListener('visibilitychange', refreshOnReturn)

    return () => {
      window.removeEventListener('focus', refreshOnReturn)
      window.removeEventListener(RANKINGS_REFRESH_EVENT, refreshOnReturn)
      document.removeEventListener('visibilitychange', refreshOnReturn)
      if (trailingRefresh !== null) clearTimeout(trailingRefresh)
    }
  }, [loadRankings, rankingQuery])

  const loadedForCurrentContext = loadedRankings.key === rankingKey
  const rankings = loadedForCurrentContext ? loadedRankings.rankings : null
  const rankingsError = loadedForCurrentContext ? loadedRankings.error : null
  const contextPending =
    rankingQuery !== null && loadedRankings.key !== rankingKey
  const rankingsLoading =
    rankingsLoadingState || contextPending

  const selectClass = useCallback((classId: string) => {
    setSelectedClassId(classId)
  }, [])

  const value = useMemo<ClassRankingsContextValue>(
    () => ({
      teacherClasses,
      teacherClassesLoading,
      teacherClassesError,
      reloadTeacherClasses,
      selectedClassId: activeClass?.classId ?? '',
      selectClass,
      activeClass,
      termOptions,
      activeTerm,
      selectedTermId,
      setSelectedTermId,
      termsLoading,
      termsError,
      reloadTerms,
      rankings,
      rankingsLoading,
      rankingsError,
      loadRankings,
    }),
    [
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
      rankings,
      rankingsLoading,
      rankingsError,
      loadRankings,
    ],
  )

  return (
    <ClassRankingsContext.Provider value={value}>
      {children}
    </ClassRankingsContext.Provider>
  )
}
