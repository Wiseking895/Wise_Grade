import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import {
  FAILURE_CLASS_LABELS,
  RECOVERY_STATE_LABELS,
  failureClassLabel,
  recoveryStateLabel,
  recoveryStateTone,
} from '../src/reports/labels.ts'
import type {
  ReportFailureClass,
  ReportRecoveryState,
} from '../src/reports/types.ts'

function source(path: string): Promise<string> {
  return readFile(new URL(path, import.meta.url), 'utf8')
}

const ALL_RECOVERY_STATES: ReportRecoveryState[] = [
  'AWAITING_CORRECTION',
  'AWAITING_ACADEMIC_ACCEPTANCE',
  'READY_FOR_RETRY',
  'RETRY_QUEUED',
  'PROCESSING',
  'RETRY_SUCCEEDED',
  'RETRY_FAILED',
  'REQUIRES_MANUAL_INTERVENTION',
]

const ALL_FAILURE_CLASSES: ReportFailureClass[] = ['A', 'B', 'C', 'D']

describe('report failure recovery labels and tones', () => {
  it('labels every recovery state distinctly and falls back for unknown values', () => {
    assert.deepEqual(RECOVERY_STATE_LABELS, {
      AWAITING_CORRECTION: 'Awaiting correction',
      AWAITING_ACADEMIC_ACCEPTANCE: 'Awaiting academic acceptance',
      READY_FOR_RETRY: 'Ready for automatic retry',
      RETRY_QUEUED: 'Retry queued',
      PROCESSING: 'Processing',
      RETRY_SUCCEEDED: 'Retry successful',
      RETRY_FAILED: 'Retry failed',
      REQUIRES_MANUAL_INTERVENTION: 'Requires manual intervention',
    })

    const labels = Object.values(RECOVERY_STATE_LABELS)
    assert.equal(new Set(labels).size, ALL_RECOVERY_STATES.length)

    for (const state of ALL_RECOVERY_STATES) {
      assert.equal(recoveryStateLabel(state), RECOVERY_STATE_LABELS[state])
      assert.ok(RECOVERY_STATE_LABELS[state].length > 0)
    }
    assert.equal(
      recoveryStateLabel('SOMETHING_ELSE' as ReportRecoveryState),
      'SOMETHING_ELSE',
    )
  })

  it('tones recovery states so only retry success is a success', () => {
    assert.equal(recoveryStateTone('RETRY_SUCCEEDED'), 'success')
    for (const state of [
      'READY_FOR_RETRY',
      'RETRY_QUEUED',
      'PROCESSING',
    ] as const) {
      assert.equal(recoveryStateTone(state), 'info')
    }
    for (const state of [
      'AWAITING_CORRECTION',
      'AWAITING_ACADEMIC_ACCEPTANCE',
      'RETRY_FAILED',
      'REQUIRES_MANUAL_INTERVENTION',
    ] as const) {
      assert.equal(recoveryStateTone(state), 'warning')
    }
    assert.equal(
      recoveryStateTone('SOMETHING_ELSE' as ReportRecoveryState),
      'neutral',
    )
  })

  it('labels every failure class A-D without collapsing their meaning', () => {
    assert.deepEqual(FAILURE_CLASS_LABELS, {
      A: 'Missing input — waits for correction',
      B: 'Transient infrastructure — automatic backoff',
      C: 'Permanent data/configuration — correction required',
      D: 'Permission or academic acceptance — authorised action required',
    })
    assert.equal(new Set(Object.values(FAILURE_CLASS_LABELS)).size, 4)

    for (const failureClass of ALL_FAILURE_CLASSES) {
      assert.equal(
        failureClassLabel(failureClass),
        FAILURE_CLASS_LABELS[failureClass],
      )
    }
    assert.equal(
      failureClassLabel('Z' as ReportFailureClass),
      'Z',
    )
  })
})

describe('platform report recovery API contracts', () => {
  it('exposes grouped recovery dashboard reading with validated filters', async () => {
    const api = await source('../src/reports/api.ts')

    assert.match(api, /export function getPlatformReportRecovery\(/)
    assert.match(api, /`\/api\/platform\/reports\/recovery\$\{queryString\({/)
    for (const key of [
      'schoolId',
      'batchId',
      'academicYearId',
      'academicTermId',
      'classId',
      'pupilId',
    ]) {
      assert.match(api, new RegExp(`${key}: filter\\.${key}`))
    }

    const block = api.slice(
      api.indexOf('export function getPlatformReportRecovery'),
      api.indexOf('export function retryPlatformReportEligibleFailures'),
    )
    assert.doesNotMatch(block, /method:\s*'POST'/)
    assert.match(block, /apiRequest<\{ dashboard: RecoveryDashboard \}>/)
  })

  it('exposes one reauthenticated POST for retrying eligible failed reports in a batch', async () => {
    const api = await source('../src/reports/api.ts')

    assert.match(
      api,
      /export function retryPlatformReportEligibleFailures\(/,
    )
    assert.match(
      api,
      /\/api\/platform\/reports\/batches\/\$\{batchId\}\/recovery\/retry-eligible/,
    )
    const block = api.slice(
      api.indexOf('export function retryPlatformReportEligibleFailures'),
      api.indexOf('export function fetchPlatformReportPreview'),
    )
    assert.match(block, /method:\s*'POST'/)
    assert.match(block, /'X-Platform-Reauth': reauthToken/)
    assert.match(block, /apiRequest<ReportRecoveryRetryResult>/)
  })

  it('keeps the legacy generate, batch retry, pupil retry and advance endpoints intact', async () => {
    const api = await source('../src/reports/api.ts')

    assert.match(api, /export function generatePlatformReportBatch/)
    assert.match(api, /export function retryPlatformReportBatch/)
    assert.match(api, /export function retryPlatformReportPupil/)
    assert.match(api, /export function advancePlatformReportBatch/)
    assert.match(api, /\/api\/platform\/reports\/batches\/\$\{batchId\}\/generate/)
    assert.match(api, /\/api\/platform\/reports\/batches\/\$\{batchId\}\/retry/)
    assert.match(
      api,
      /\/api\/platform\/reports\/batches\/\$\{batchId\}\/pupils\/\$\{encodeURIComponent\([\s\S]{0,80}\)\}\/retry/,
    )
    assert.match(api, /\/api\/platform\/reports\/batches\/\$\{batchId\}\/advance/)
  })
})

describe('Platform Reports grouped recovery dashboard', () => {
  it('groups failures by school, year, term and batch with requested/generated/processing/failed/remaining counters', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(page, /Failure recovery/)
    assert.match(page, /Grouped by school, academic year, term and batch/)
    assert.match(page, /group\.schoolName/)
    assert.match(page, /group\.academicYearName/)
    assert.match(page, /group\.academicTermName/)
    assert.match(page, /Last activity/)
    assert.match(page, /Requested \{batch\.requestedPupilCount\}/)
    assert.match(page, /Generated\{' '\}\s*\{batch\.generatedCount\}/)
    assert.match(page, /Processing\{' '\}\s*\{batch\.processingCount\}/)
    assert.match(page, /Failed\{' '\}\s*\{batch\.failedCount\}/)
    assert.match(page, /Remaining\{' '\}\s*\{batch\.remainingCount\}/)
    assert.match(page, /BATCH_STATUS_LABELS\[batch\.batchStatus\]/)
    assert.match(page, /RELEASE_STATUS_LABELS\[batch\.releaseStatus\]/)
    assert.match(page, /Recoverable \{batch\.counts\.recoverable\}/)
    assert.match(page, /Awaiting correction/)
    assert.match(page, /Awaiting academic acceptance/)
    assert.match(page, /RECOVERY_STATE_LABELS\[assessment\.state\]/)
    assert.match(page, /failureClassLabel\(assessment\.failureClass\)/)
  })

  it('shows the prominent eligible-retry action only for the selected school batch', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    const occurrences =
      page.split('RETRY ALL ELIGIBLE FAILED REPORTS').length - 1
    assert.equal(occurrences, 2)

    assert.match(
      page,
      /batch\.batchId === selectedBatchId[\s\S]{0,220}batch\.eligiblePupilIds\.length > 0[\s\S]{0,120}batch\.batchStatus !== 'RUNNING'[\s\S]{0,700}RETRY ALL ELIGIBLE FAILED REPORTS/,
    )
    assert.match(page, /Applies only to this selected school and batch/)
    assert.match(
      page,
      /selectedRecoveryBatch &&\s*selectedRecoveryBatch\.eligiblePupilIds\.length > 0[\s\S]{0,2200}RETRY ALL ELIGIBLE FAILED REPORTS/,
    )
  })

  it('requires eligibility confirmation showing eligible, failed and skipped counts', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(page, /function recoverySkippedCount\(/)
    assert.match(page, /assessment\.pupilId/)
    assert.match(page, /title="Retry all eligible failed reports\?"/)
    assert.match(page, /eligibleConfirm\.eligibleCount/)
    assert.match(page, /eligibleConfirm\.failedCount/)
    assert.match(page, /eligibleConfirm\.skippedCount/)
    assert.match(page, /eligibleConfirm\.schoolName/)
    assert.match(page, /are not eligible and will not be retried/)
    assert.match(page, /missing information, academic acceptance, or manual intervention/)
    assert.match(page, /Successful reports and existing versions are preserved/)
    assert.match(page, /confirmLabel="Retry eligible failures"/)
  })

  it('rechecks eligibility, reauthenticates, guards duplicate clicks and gates success on RELEASED', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    const runEligibleBlock = page.slice(
      page.indexOf('async function runEligibleRetry'),
      page.indexOf('function rowAction'),
    )
    assert.match(runEligibleBlock, /ensureReauth\(/)
    assert.match(runEligibleBlock, /retryPlatformReportEligibleFailures\(/)
    assert.match(runEligibleBlock, /await refreshAll\(\)/)
    assert.match(runEligibleBlock, /eligibleInFlightRef\.current = false/)

    // Concurrency guards around the confirmed action and its click handlers.
    assert.match(page, /const eligibleInFlightRef = useRef\(false\)/)
    assert.match(page, /const \[eligibleBusy, setEligibleBusy\] = useState\(false\)/)
    assert.match(
      page,
      /if \(actionBusy \|\| eligibleBusy \|\| eligibleInFlightRef\.current\) return/,
    )
    assert.match(
      page,
      /async function runEligibleRetry\(\)[\s\S]{0,220}if \(!target \|\| actionBusy \|\| eligibleBusy \|\| eligibleInFlightRef\.current\)[\s\S]{0,120}return/,
    )
    assert.match(
      page,
      /disabled=\{actionBusy \|\| eligibleBusy\}[\s\S]{0,220}startEligibleRetry\(batch\)/,
    )
    assert.match(
      page,
      /disabled=\{actionBusy \|\| eligibleBusy\}[\s\S]{0,220}startEligibleRetry\(selectedRecoveryBatch\)/,
    )
    assert.match(
      page,
      /if \(!eligibleInFlightRef\.current\) void runEligibleRetry\(\)/,
    )
    assert.match(
      page,
      /if \(!eligibleBusy && !eligibleInFlightRef\.current\) \{[\s\S]{0,120}setEligibleConfirm\(null\)/,
    )

    // Success wording for the eligible retry is only reachable behind RELEASED.
    const activeIndex = runEligibleBlock.indexOf(
      'if (isActiveProgress(outcome.batch.progress.status))',
    )
    const queuedIndex = runEligibleBlock.indexOf('Retry queued for ${claimed}')
    const releasedIndex = runEligibleBlock.indexOf(
      "else if (outcome.batch.releaseStatus === 'RELEASED')",
    )
    const successIndex = runEligibleBlock.indexOf('retried successfully')
    const failedIndex = runEligibleBlock.indexOf(
      'else if (outcome.batch.failedCount > 0)',
    )
    assert.ok(activeIndex >= 0, 'missing active progress branch')
    assert.ok(queuedIndex > activeIndex, 'missing queued notice')
    assert.ok(releasedIndex > queuedIndex, 'missing RELEASED branch')
    assert.ok(successIndex > releasedIndex, 'missing released success notice')
    assert.ok(failedIndex > successIndex, 'missing remaining failures branch')
    assert.match(runEligibleBlock, /still need attention/)
    assert.match(runEligibleBlock, /successful reports are preserved/i)
    assert.match(runEligibleBlock, /live eligibility was not met/)
  })

  it('refreshes recovery status and continues polling active runs', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(page, /await getPlatformReportRecovery\(/)
    const refreshAllBlock = page.slice(
      page.indexOf('async function refreshAll'),
      page.indexOf('async function runAction'),
    )
    assert.match(refreshAllBlock, /loadRecovery\(\)/)
    assert.match(refreshAllBlock, /loadDetail\(\)/)
    assert.match(refreshAllBlock, /loadBatches\(\)/)

    const pollingBlock = page.slice(
      page.indexOf('const timer = window.setInterval'),
      page.indexOf('const applyAdvanceOutcome'),
    )
    assert.match(pollingBlock, /void loadRecovery\(true\)/)
    assert.match(pollingBlock, /loadDetail\(true\)/)
  })
})

describe('Platform Reports 409 conflict handling', () => {
  it('recognises only ApiError status 409 as a conflict', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    assert.match(
      page,
      /function isConflictError\(cause: unknown\): cause is ApiError \{\s*return cause instanceof ApiError && cause\.status === 409\s*\}/,
    )
  })

  it('refreshes, inspects a fresh batch and resumes RUNNING batches on Generate Reports 409', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    const runActionBlock = page.slice(
      page.indexOf('async function runAction'),
      page.indexOf('async function retryFailedPupil'),
    )
    assert.match(runActionBlock, /if \(isConflictError\(cause\)\)/)
    assert.match(runActionBlock, /await refreshAll\(\)/)
    assert.match(runActionBlock, /getPlatformReportBatch\(detail\.id\)/)
    assert.match(runActionBlock, /isRunnableRunningBatch\(freshBatch\)/)
    assert.match(runActionBlock, /No duplicate request was created/)
    assert.match(runActionBlock, /bounded automatic continuation is resuming/)
    assert.match(runActionBlock, /setNotice\(null\)\s*setError\(cause\.message\)/)
    assert.match(runActionBlock, /setError\(cause\.message\)/)
  })

  it('keeps the same 409 handling for batch retry, individual retry and eligible recovery', async () => {
    const page = await source(
      '../src/pages/platform/PlatformReportsPage.tsx',
    )

    const retryPupilBlock = page.slice(
      page.indexOf('async function retryFailedPupil'),
      page.indexOf('const selectedBatch ='),
    )
    assert.match(retryPupilBlock, /if \(isConflictError\(cause\)\)/)
    assert.match(retryPupilBlock, /await refreshAll\(\)/)
    assert.match(retryPupilBlock, /getPlatformReportBatch\(detail\.id\)/)
    assert.match(retryPupilBlock, /isRunnableRunningBatch\(freshBatch\)/)
    assert.match(retryPupilBlock, /No duplicate request was created/)
    assert.match(retryPupilBlock, /setNotice\(null\)\s*setError\(cause\.message\)/)

    const runEligibleBlock = page.slice(
      page.indexOf('async function runEligibleRetry'),
      page.indexOf('function rowAction'),
    )
    assert.match(runEligibleBlock, /if \(isConflictError\(cause\)\)/)
    assert.match(runEligibleBlock, /await refreshAll\(\)/)
    assert.match(runEligibleBlock, /getPlatformReportBatch\(target\.batchId\)/)
    assert.match(runEligibleBlock, /isRunnableRunningBatch\(freshBatch\)/)
    assert.match(runEligibleBlock, /No duplicate retry was queued/)
    assert.match(runEligibleBlock, /setNotice\(null\)\s*setError\(cause\.message\)/)
    // A genuine 409 (unresolved ineligible failures, completed request) still
    // surfaces the server message instead of being hidden as a RUNNING notice.
    assert.match(runEligibleBlock, /setError\(cause\.message\)/)
  })
})

describe('strict /api/auth/me session validation in the frontend', () => {
  it('distinguishes a 401 from network and server failures without treating them as signed out', async () => {
    const provider = await source('../src/auth/AuthProvider.tsx')

    assert.match(provider, /const session = await fetchSession\(\)/)
    assert.match(
      provider,
      /if \(!\(error instanceof ApiError\)\) \{\s*return errorState\('network'\)\s*\}/,
    )
    assert.match(
      provider,
      /if \(error\.status === 0 \|\| error\.status >= 500\) \{\s*return errorState\(error\.status === 0 \? 'network' : 'server'\)\s*\}/,
    )
    assert.match(
      provider,
      /if \(error\.status !== 401\) \{\s*return ANONYMOUS\s*\}/,
    )
  })

  it('only probes the restricted subject session after a 401 and when the hint exists', async () => {
    const provider = await source('../src/auth/AuthProvider.tsx')

    const not401Index = provider.indexOf('if (error.status !== 401)')
    const hintIndex = provider.indexOf('if (!hasSubjectSessionHint())')
    const probeIndex = provider.indexOf('await fetchSubjectSession()')

    assert.ok(not401Index >= 0, 'missing 401-only anonymous branch')
    assert.ok(hintIndex > not401Index, 'subject hint must follow the 401 branch')
    assert.ok(probeIndex > hintIndex, 'subject probe must be gated by the hint')
  })

  it('keeps auth and printer 401s out of the global sign-out path', async () => {
    const provider = await source('../src/auth/AuthProvider.tsx')

    const authGuardIndex = provider.indexOf(
      "if (failure.path.startsWith('/api/auth/')) return",
    )
    const printerGuardIndex = provider.indexOf(
      "if (failure.path.startsWith('/api/printer/')) return",
    )
    const signOutIndex = provider.indexOf('setState(ANONYMOUS)')

    assert.ok(authGuardIndex >= 0, 'missing /api/auth/ exclusion')
    assert.ok(printerGuardIndex > authGuardIndex, 'missing /api/printer/ exclusion')
    assert.ok(
      printerGuardIndex < signOutIndex,
      'exclusions must run before the global sign-out',
    )
  })

  it('keeps the session fetch on the strict /api/auth/me endpoint with credentials', async () => {
    const api = await source('../src/lib/api.ts')

    assert.match(
      api,
      /export function fetchSession\(\): Promise<AuthSession> \{\s*return apiRequest<AuthSession>\('\/api\/auth\/me'\)\s*\}/,
    )
    assert.match(api, /credentials: 'include'/)
  })
})

describe('frontend Content-Security-Policy for Vercel Live feedback', () => {
  it('allowlists only the Vercel feedback script without weakening script-src', async () => {
    const config = JSON.parse(await source('../vercel.json')) as {
      headers?: Array<{
        source: string
        headers: Array<{ key: string; value: string }>
      }>
    }

    const allHeaders =
      config.headers?.find((entry) => entry.source === '/(.*)')?.headers ?? []
    const csp = allHeaders.find(
      (header) => header.key === 'Content-Security-Policy',
    )?.value
    assert.ok(csp, 'missing Content-Security-Policy header')

    assert.equal(
      csp,
      "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; object-src 'none'; script-src 'self' https://vercel.live/_next-live/feedback/feedback.js; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; upgrade-insecure-requests",
    )

    const directives = new Map(
      csp.split(';').map((part) => {
        const [name, ...values] = part.trim().split(/\s+/)
        return [name, values.join(' ')]
      }),
    )

    assert.equal(
      directives.get('script-src'),
      "'self' https://vercel.live/_next-live/feedback/feedback.js",
    )
    assert.equal(directives.get('script-src-attr'), "'none'")
    assert.doesNotMatch(directives.get('script-src') ?? '', /unsafe-inline/)
    assert.doesNotMatch(directives.get('script-src') ?? '', /unsafe-eval/)
    assert.doesNotMatch(csp, /unsafe-eval/)
    // Other security headers remain in place.
    const keys = allHeaders.map((header) => header.key)
    for (const key of [
      'Strict-Transport-Security',
      'X-Content-Type-Options',
      'Referrer-Policy',
      'X-Frame-Options',
      'Permissions-Policy',
    ]) {
      assert.ok(keys.includes(key), `missing preserved header: ${key}`)
    }
  })
})
