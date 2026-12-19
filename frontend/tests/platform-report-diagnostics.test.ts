import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import {
  FAILURE_CATEGORY_LABELS,
  FAILURE_STAGE_LABELS,
  failureCategoryLabel,
  failureCategoryTone,
  failureStageLabel,
} from '../src/reports/labels.ts'

function source(path: string): Promise<string> {
  return readFile(new URL(path, import.meta.url), 'utf8')
}

describe('platform report failure diagnostics labels', () => {
  it('labels every pipeline stage and falls back for unknown/legacy values', () => {
    assert.deepEqual(FAILURE_STAGE_LABELS, {
      VALIDATION: 'Input validation',
      DATA_RETRIEVAL: 'Data retrieval',
      CALCULATION: 'Calculation',
      PDF_GENERATION: 'PDF generation',
      STORAGE: 'Private storage',
      PERSISTENCE: 'Persistence',
      GENERATION: 'Report generation',
    })

    for (const [stage, label] of Object.entries(FAILURE_STAGE_LABELS)) {
      assert.equal(failureStageLabel(stage), label)
    }
    assert.equal(failureStageLabel('CUSTOM_STAGE'), 'CUSTOM_STAGE')
    assert.equal(failureStageLabel(null), 'Unknown stage')
    assert.equal(failureStageLabel(undefined), 'Unknown stage')
  })

  it('labels failure categories distinctly and tones them for operators', () => {
    assert.deepEqual(FAILURE_CATEGORY_LABELS, {
      MISSING_INPUT: 'Missing input — placeholder rendered',
      INVALID_DATA: 'Invalid data — correction required',
      INFRASTRUCTURE: 'Infrastructure / technical',
    })

    for (const [category, label] of Object.entries(FAILURE_CATEGORY_LABELS)) {
      assert.equal(failureCategoryLabel(category), label)
    }
    assert.equal(failureCategoryLabel('SOMETHING_ELSE'), 'SOMETHING_ELSE')
    assert.equal(failureCategoryLabel(null), 'Unclassified')

    assert.equal(failureCategoryTone('MISSING_INPUT'), 'info')
    assert.equal(failureCategoryTone('INVALID_DATA'), 'warning')
    assert.equal(failureCategoryTone('INFRASTRUCTURE'), 'warning')
    assert.equal(failureCategoryTone('SOMETHING_ELSE'), 'neutral')
    assert.equal(failureCategoryTone(null), 'neutral')
  })
})

describe('platform individual failed-pupil retry API', () => {
  it('exports a reauthenticated POST for one failed pupil in the existing batch', async () => {
    const api = await source('../src/reports/api.ts')

    assert.match(api, /export function retryPlatformReportPupil\(/)
    assert.match(
      api,
      /\/api\/platform\/reports\/batches\/\$\{batchId\}\/pupils\/\$\{encodeURIComponent\([\s\S]{0,80}\)\}\/retry/,
    )
    assert.match(api, /method:\s*'POST'/)
    assert.match(api, /'X-Platform-Reauth': reauthToken/)
  })

  it('keeps batch retry and generation endpoints intact', async () => {
    const api = await source('../src/reports/api.ts')

    assert.match(api, /export function generatePlatformReportBatch/)
    assert.match(api, /export function retryPlatformReportBatch/)
    assert.match(api, /\/api\/platform\/reports\/batches\/\$\{batchId\}\/retry/)
    assert.match(api, /\/api\/platform\/reports\/batches\/\$\{batchId\}\/advance/)
  })
})

describe('Platform Reports dashboard diagnostics and recovery', () => {
  it('renders per-pupil failure details explaining the required correction', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(page, /Failure details/)
    for (const field of [
      'failure.pupilName',
      'failure.pupilId',
      'failure.batchId',
      'failure.className',
      'failure.classId',
      'failure.code',
      'failure.message',
      'failure.guidance',
      'failure.attemptCount',
      'failure.lastAttemptAt',
    ]) {
      assert.ok(page.includes(field), `missing failure detail field: ${field}`)
    }

    assert.match(page, /failureStageLabel\(failure\.stage\)/)
    assert.match(page, /failureCategoryLabel\(failure\.category\)/)
    assert.match(page, /failureCategoryTone\(failure\.category\)/)
    assert.match(page, /Stage:/)
    assert.match(page, /Code:/)
    assert.match(page, /Attempts:/)
    assert.match(page, /Last attempt:/)
    assert.match(page, /Required correction:/)
    assert.match(page, /Missing input tolerated/)
  })

  it('offers batch and individual retry actions behind reauthentication and refreshes after them', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(page, /Retry Failed Reports/)
    assert.match(page, /Retry pupil/)
    assert.match(page, /retryPlatformReportPupil\(/)
    assert.match(page, /retryPlatformReportBatch\(/)
    assert.match(page, /ensureReauth\(/)
    assert.match(page, /await refreshAll\(\)/)

    const retryPupilBlock = page.slice(
      page.indexOf('async function retryFailedPupil'),
      page.indexOf('const selectedBatch ='),
    )
    assert.match(retryPupilBlock, /retryPlatformReportPupil\(/)
    assert.match(retryPupilBlock, /await refreshAll\(\)/)

    const runActionBlock = page.slice(
      page.indexOf('async function runAction'),
      page.indexOf('async function retryFailedPupil'),
    )
    assert.match(runActionBlock, /retryPlatformReportBatch\(/)
    assert.match(runActionBlock, /await refreshAll\(\)/)
  })

  it('shows requested, generated, processing, failed, remaining and last-updated counters', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(page, /\['Requested', detail\.requestedPupilCount\]/)
    assert.match(page, /\['Generated', detail\.generatedCount\]/)
    assert.match(page, /\['Skipped', detail\.skippedCount\]/)
    assert.match(page, /\['Failed', detail\.failedCount\]/)
    assert.match(page, /batch\.progress\.processing/)
    assert.match(page, /batch\.progress\.remaining/)
    assert.match(page, /detail\.progress\.remaining/)
    assert.match(page, /lastProgressUpdate/)
    assert.match(page, /Updated \$\{formatDateTime\(batch\.progress\.lastProgressUpdate\)\}/)
  })

  it('keeps polling active runs and never claims success while failures remain', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(page, /window\.setInterval\(/)
    assert.match(page, /loadDetail\(true\)/)
    assert.match(page, /advancePlatformReportBatch/)
    assert.match(page, /Automatic continuation paused/)

    // Success wording is only reachable behind an explicit RELEASED check.
    assert.match(
      page,
      /outcome\.batch\.releaseStatus === 'RELEASED'[\s\S]{0,240}still need attention/,
    )
    assert.match(
      page,
      /detail\.releaseStatus === 'RELEASED' \? \([\s\S]{0,400}Complete\. No further platform action is required\./,
    )
    assert.match(
      page,
      /detail\.failures\.length > 0[\s\S]{0,1200}Retry Failed Reports regenerates only the pupils that failed/,
    )
  })
})
