/**
 * Pure completion arithmetic shared by the school-wide completion overview.
 *
 * A component counts as complete only when a persisted score row exists for
 * that exact pupil, subject and component. Percentages are always calculated
 * from raw component counts, never by averaging per-pupil percentages, so a
 * class with many pupils cannot be skewed by one small subject.
 */

export interface CompletionComponentLike {
  id: string
  name: string
  category: 'SBA' | 'EXAM'
}

export interface SubjectCompletionSummary {
  pupilCount: number
  totalComponents: number
  completedComponents: number
  percentage: number
  sbaTotal: number
  sbaCompleted: number
  examTotal: number
  examCompleted: number
  incompletePupils: number
  missingSbaComponents: number
  missingExamComponents: number
}

export function completionPercentage(completed: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((completed * 1000) / total) / 10
}

export function summarizeSubjectCompletion(
  components: readonly CompletionComponentLike[],
  pupilIds: readonly string[],
  hasScore: (pupilId: string, componentId: string) => boolean,
): SubjectCompletionSummary {
  let sbaTotal = 0
  let sbaCompleted = 0
  let examTotal = 0
  let examCompleted = 0
  let incompletePupils = 0

  for (const component of components) {
    if (component.category === 'EXAM') {
      examTotal += pupilIds.length
    } else {
      sbaTotal += pupilIds.length
    }
  }

  for (const pupilId of pupilIds) {
    let missing = 0

    for (const component of components) {
      if (!hasScore(pupilId, component.id)) {
        missing += 1
        continue
      }

      if (component.category === 'EXAM') {
        examCompleted += 1
      } else {
        sbaCompleted += 1
      }
    }

    if (missing > 0) {
      incompletePupils += 1
    }
  }

  const total = sbaTotal + examTotal
  const completed = sbaCompleted + examCompleted

  return {
    pupilCount: pupilIds.length,
    totalComponents: total,
    completedComponents: completed,
    percentage: completionPercentage(completed, total),
    sbaTotal,
    sbaCompleted,
    examTotal,
    examCompleted,
    incompletePupils,
    missingSbaComponents: sbaTotal - sbaCompleted,
    missingExamComponents: examTotal - examCompleted,
  }
}
