import type { ReportTiePolicy } from '../reports/types'

export interface ClassRankingFailure {
  code: string
  message: string
}

export interface ClassRankingPupil {
  pupilId: string
  fullName: string
  admissionNumber: string
  /** Private authenticated photo endpoint; null renders the default avatar. */
  photoUrl: string | null
  /** Official class position, or null when not ranked. */
  position: number | null
  total: string | null
  average: string | null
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
  onRoll: number
  eligibleCount: number
  rankedCount: number
  ineligibleCount: number
  classAverage: string | null
  lastUpdated: string | null
  pupils: ClassRankingPupil[]
}
