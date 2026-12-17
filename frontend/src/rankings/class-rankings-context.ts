import { createContext, useContext } from 'react'
import type { TermOption } from '../reports/use-academic-terms'
import type { ClassDashboardClass } from '../schools/types'
import type { ClassRankingsResult } from './types'

export interface ClassRankingsContextValue {
  /** Authoritative class-teacher assignments (empty for school admins). */
  teacherClasses: ClassDashboardClass[]
  teacherClassesLoading: boolean
  teacherClassesError: string | null
  reloadTeacherClasses: () => Promise<void>
  selectedClassId: string
  selectClass: (classId: string) => void
  activeClass: ClassDashboardClass | null

  termOptions: TermOption[]
  activeTerm: TermOption | null
  selectedTermId: string
  setSelectedTermId: (termId: string) => void
  termsLoading: boolean
  termsError: string | null
  reloadTerms: () => Promise<void>

  /** Official active-class rankings used by the widget and Rankings page. */
  rankings: ClassRankingsResult | null
  rankingsLoading: boolean
  rankingsError: string | null
  loadRankings: (silent?: boolean) => Promise<void>
}

export const ClassRankingsContext =
  createContext<ClassRankingsContextValue | null>(null)

export function useClassRankingsContext(): ClassRankingsContextValue {
  const value = useContext(ClassRankingsContext)

  if (!value) {
    throw new Error(
      'useClassRankingsContext must be used inside ClassRankingsProvider',
    )
  }

  return value
}
