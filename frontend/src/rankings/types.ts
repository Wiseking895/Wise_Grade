import type { ReportTiePolicy } from '../reports/types'

export interface ClassRankingFailure {
  code: string
  message: string
}

/**
 * Review state of the single unified class ranking. PROVISIONAL while any
 * active subject result is incomplete, draft, submitted or returned; FINAL
 * once every active subject result has been accepted. Acceptance updates this
 * status only and never creates a separate ranking.
 */
export type RankingStatus = 'PROVISIONAL' | 'FINAL'

export interface ClassRankingPupil {
  pupilId: string
  fullName: string
  admissionNumber: string
  /** Private authenticated photo endpoint; null renders the default avatar. */
  photoUrl: string | null
  /** Class position from the unified ranking; null while awaiting scores. */
  position: number | null
  total: string | null
  average: string | null
  /** Subjects in the comparison basis covered by this pupil. */
  subjectCount: number
  eligible: boolean
  failure: ClassRankingFailure | null
}

export interface ClassRankingsResult {
  school: { id: string; name: string }
  academicYear: { id: string; name: string }
  academicTerm: { id: string; name: string; sequence: number }
  class: { id: string; name: string; level: string | null }
  rankingEnabled: boolean
  tiePolicy: ReportTiePolicy
  rankingStatus: RankingStatus
  comparisonSubjects: Array<{ id: string; name: string }>
  onRoll: number
  eligibleCount: number
  rankedCount: number
  ineligibleCount: number
  classAverage: string | null
  lastUpdated: string | null
  pupils: ClassRankingPupil[]
}
