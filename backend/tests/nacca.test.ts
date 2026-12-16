import { describe, expect, it } from 'vitest'
import {
  isBasicSchoolClass,
  naccaPerformance,
  naccaRemark,
} from '../src/assessment/nacca.js'

describe('NaCCA CCP proficiency levels', () => {
  it('maps final scores to the published CCP bands', () => {
    expect(naccaRemark(100)).toBe('HP')
    expect(naccaRemark(80)).toBe('HP')
    expect(naccaRemark(79.99)).toBe('P')
    expect(naccaRemark(68)).toBe('P')
    expect(naccaRemark(67.99)).toBe('AP')
    expect(naccaRemark(54)).toBe('AP')
    expect(naccaRemark(53.99)).toBe('D')
    expect(naccaRemark(40)).toBe('D')
    expect(naccaRemark(39.99)).toBe('E')
    expect(naccaRemark(0)).toBe('E')
  })

  it('rejects missing and out-of-range scores instead of guessing', () => {
    expect(naccaRemark(null)).toBeNull()
    expect(naccaRemark(undefined)).toBeNull()
    expect(naccaRemark(Number.NaN)).toBeNull()
    expect(naccaRemark(-1)).toBeNull()
    expect(naccaRemark(101)).toBeNull()
    expect(naccaPerformance('not-a-score')).toBeNull()
  })

  it('recognizes Basic School stages from the structured level only', () => {
    expect(isBasicSchoolClass({ name: 'Any name', level: 'Basic 6' })).toBe(true)
    expect(isBasicSchoolClass({ name: 'Any name', level: 'Primary 3' })).toBe(
      true,
    )
    expect(isBasicSchoolClass({ name: 'Any name', level: 'JHS 2' })).toBe(true)
    expect(isBasicSchoolClass({ name: 'Basic 6', level: null })).toBe(false)
  })

  it('never applies NaCCA to early-years classes', () => {
    expect(
      isBasicSchoolClass({ name: 'KG 2', level: 'Kindergarten' }),
    ).toBe(false)
    expect(isBasicSchoolClass({ name: 'Nursery 1', level: 'Nursery' })).toBe(
      false,
    )
    expect(isBasicSchoolClass({ name: 'Creche', level: 'Creche' })).toBe(false)
  })
})
