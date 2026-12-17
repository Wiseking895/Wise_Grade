import { apiRequest } from '../lib/api'
import type { ClassRankingsResult } from './types'

export interface ClassRankingsQuery {
  academicYearId: string
  academicTermId: string
  classId: string
}

/**
 * Shared official class-rankings read used by the floating widget and the
 * Rankings page. The backend computes positions through the report snapshot
 * rules; this client never derives or adjusts a rank.
 */
export function getClassRankings(
  schoolId: string,
  query: ClassRankingsQuery,
) {
  const params = new URLSearchParams({
    academicYearId: query.academicYearId,
    academicTermId: query.academicTermId,
    classId: query.classId,
  })

  return apiRequest<{ rankings: ClassRankingsResult }>(
    `/api/schools/${encodeURIComponent(schoolId)}/reports/class-rankings?${params.toString()}`,
  )
}
