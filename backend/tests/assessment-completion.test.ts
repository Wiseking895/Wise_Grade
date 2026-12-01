import { describe, expect, it } from 'vitest'
import {
  completionPercentage,
  summarizeSubjectCompletion,
  type CompletionComponentLike,
} from '../src/assessment/completion.js'

const components: CompletionComponentLike[] = [
  { id: 'individual', name: 'Individual Test', category: 'SBA' },
  { id: 'group', name: 'Group Work', category: 'SBA' },
  { id: 'class', name: 'Class Test', category: 'SBA' },
  { id: 'project', name: 'Project', category: 'SBA' },
  { id: 'exam', name: 'Examination', category: 'EXAM' },
]

function hasScoreFrom(saved: string[]) {
  const keys = new Set(saved)
  return (pupilId: string, componentId: string) =>
    keys.has(`${pupilId}:${componentId}`)
}

describe('assessment completion arithmetic', () => {
  it('counts every required SBA and examination component for every pupil', () => {
    const saved = ['ada:individual', 'ada:group', 'ada:class', 'ada:project', 'ada:exam']
    const summary = summarizeSubjectCompletion(
      components,
      ['ada'],
      hasScoreFrom(saved),
    )

    expect(summary).toMatchObject({
      pupilCount: 1,
      totalComponents: 5,
      completedComponents: 5,
      percentage: 100,
      sbaTotal: 4,
      sbaCompleted: 4,
      examTotal: 1,
      examCompleted: 1,
      incompletePupils: 0,
      missingSbaComponents: 0,
      missingExamComponents: 0,
    })
  })

  it('marks a pupil incomplete when the examination score is missing', () => {
    const saved = [
      'ada:individual',
      'ada:group',
      'ada:class',
      'ada:project',
      'ada:exam',
      'grace:individual',
      'grace:group',
      'grace:class',
      'grace:project',
    ]
    const summary = summarizeSubjectCompletion(
      components,
      ['ada', 'grace'],
      hasScoreFrom(saved),
    )

    expect(summary.totalComponents).toBe(10)
    expect(summary.completedComponents).toBe(9)
    expect(summary.percentage).toBe(90)
    expect(summary.examCompleted).toBe(1)
    expect(summary.incompletePupils).toBe(1)
    expect(summary.missingExamComponents).toBe(1)
  })

  it('tracks missing SBA components separately from the examination', () => {
    const saved = [
      'ada:individual',
      'ada:group',
      'ada:class',
      'ada:project',
      'ada:exam',
      'grace:individual',
      'grace:group',
      'grace:exam',
    ]
    const summary = summarizeSubjectCompletion(
      components,
      ['ada', 'grace'],
      hasScoreFrom(saved),
    )

    expect(summary.completedComponents).toBe(8)
    expect(summary.percentage).toBe(80)
    expect(summary.missingSbaComponents).toBe(2)
    expect(summary.missingExamComponents).toBe(0)
    expect(summary.incompletePupils).toBe(1)
  })

  it('contributes nothing to the denominator when a subject has no pupils', () => {
    const summary = summarizeSubjectCompletion(components, [], () => false)

    expect(summary.totalComponents).toBe(0)
    expect(summary.completedComponents).toBe(0)
    expect(summary.percentage).toBe(0)
    expect(summary.incompletePupils).toBe(0)
  })

  it('handles a class policy with no components without dividing by zero', () => {
    const summary = summarizeSubjectCompletion([], ['ada'], () => false)

    expect(summary.totalComponents).toBe(0)
    expect(summary.percentage).toBe(0)
    expect(summary.incompletePupils).toBe(0)
  })

  it('rounds percentages from raw component counts to one decimal', () => {
    expect(completionPercentage(1, 3)).toBe(33.3)
    expect(completionPercentage(2, 3)).toBe(66.7)
    expect(completionPercentage(0, 0)).toBe(0)
    expect(completionPercentage(5, 5)).toBe(100)
  })
})
