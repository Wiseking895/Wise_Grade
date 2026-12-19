import { describe, expect, it } from 'vitest'
import type {
  PlatformReportActor,
  ReportReleaseAuditContext,
} from '../src/reports/release-repository.js'
import { ReportReleaseService } from '../src/reports/release-service.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import {
  buildReleaseSeed,
  eligibilityIssueCodes,
  FakeReportReleaseRepository,
} from './helpers/fake-release-repository.js'

function platformActor(): PlatformReportActor {
  return { userId: 'platform-user' }
}

function audit(): ReportReleaseAuditContext {
  return {
    actorUserId: 'platform-user',
    actorMembershipId: null,
    actorRole: 'PLATFORM_SUPER_ADMIN',
    ipAddress: '127.0.0.1',
    userAgent: 'unit-test',
  }
}

async function setup(seedOptions: Parameters<typeof buildReleaseSeed>[1]) {
  const storage = new MemoryStorageAdapter()
  const repository = new FakeReportReleaseRepository()
  const seed = await buildReleaseSeed(storage, {
    schoolId: 'school-a',
    ...seedOptions,
  })
  repository.seed(seed)
  const service = new ReportReleaseService({ repository, storage })
  return { storage, repository, seed, service }
}

describe('report release failure diagnostics', () => {
  it('exposes rich per-failure diagnostics and counts only safely retryable failures', async () => {
    const lastAttemptAt = new Date('2026-11-02T12:00:00.000Z')
    const context = await setup({
      releaseStatus: 'APPROVED',
      batchStatus: 'COMPLETED_WITH_FAILURES',
      generatedCount: 1,
      failedCount: 3,
      totalEligible: 4,
      failures: [
        {
          pupilId: 'pupil-ada',
          pupilName: 'Ada Mensah',
          code: 'ATTENDANCE_MISSING',
          message: 'Attendance was missing.',
          // Stored diagnostics are inconsistent/stale: classification must be
          // derived deterministically from the code so migrated rows are safe.
          stage: null,
          category: 'INVALID_DATA',
          retryable: false,
          missingInput: false,
        },
        {
          pupilId: 'pupil-kojo',
          pupilName: 'Kojo Boateng',
          code: 'SCORE_INVALID',
          message: 'A stored accepted score is not a valid number.',
        },
        {
          pupilId: 'pupil-esi',
          pupilName: 'Esi Owusu',
          code: 'GENERATION_FAILED',
          message: 'Uploaded report PDF checksum verification failed in private storage',
          classId: 'class-a',
          className: 'Basic 5',
          stage: 'STORAGE',
          attemptCount: 2,
          lastAttemptAt,
        },
        {
          pupilId: 'pupil-cleared',
          pupilName: 'Cleared Pupil',
          code: 'GENERATION_FAILED',
          message: 'Historic failure already retried successfully.',
          clearedAt: new Date('2026-11-03T08:00:00.000Z'),
        },
      ],
    })

    const detail = await context.service.getPlatformBatch(
      context.seed.record.batch.id,
    )

    expect(detail.failures).toHaveLength(3)
    expect(detail.failures.map((failure) => failure.pupilId)).toEqual([
      'pupil-ada',
      'pupil-kojo',
      'pupil-esi',
    ])

    const [missing, invalid, infrastructure] = detail.failures

    expect(missing).toMatchObject({
      pupilId: 'pupil-ada',
      pupilName: 'Ada Mensah',
      batchId: context.seed.record.batch.id,
      code: 'ATTENDANCE_MISSING',
      message: 'Attendance was missing.',
      stage: 'VALIDATION',
      category: 'MISSING_INPUT',
      retryable: true,
      missingInput: true,
      attemptCount: 1,
      lastAttemptAt: null,
      clearedAt: null,
    })
    expect(missing!.guidance).toMatch(/Attendance was missing/i)

    expect(invalid).toMatchObject({
      pupilId: 'pupil-kojo',
      pupilName: 'Kojo Boateng',
      code: 'SCORE_INVALID',
      stage: 'VALIDATION',
      category: 'INVALID_DATA',
      retryable: false,
      missingInput: false,
      attemptCount: 1,
      lastAttemptAt: null,
      clearedAt: null,
    })
    expect(invalid!.guidance).toMatch(/Correct the score record/i)

    expect(infrastructure).toMatchObject({
      pupilId: 'pupil-esi',
      pupilName: 'Esi Owusu',
      batchId: context.seed.record.batch.id,
      classId: 'class-a',
      className: 'Basic 5',
      code: 'GENERATION_FAILED',
      message:
        'Uploaded report PDF checksum verification failed in private storage',
      stage: 'STORAGE',
      category: 'INFRASTRUCTURE',
      retryable: true,
      missingInput: false,
      attemptCount: 2,
      lastAttemptAt,
      clearedAt: null,
    })
    expect(infrastructure!.guidance).toMatch(/Retry Failed Reports/i)

    expect(detail.failureCodes).toEqual([
      'ATTENDANCE_MISSING',
      'SCORE_INVALID',
      'GENERATION_FAILED',
    ])
    expect(detail.retryableFailureCount).toBe(2)
    expect(detail.progress).toMatchObject({
      status: 'PARTIALLY_FAILED',
      totalEligible: 4,
      generated: 1,
      failed: 3,
      remaining: 0,
      percentage: 100,
    })
    expect(detail.progress.lastProgressUpdate).toEqual(
      context.seed.record.lastProgressUpdate,
    )
    expect(detail.eligibility.eligible).toBe(false)
    expect(eligibilityIssueCodes(detail.eligibility.issues)).toEqual(
      expect.arrayContaining(['GENERATION_INCOMPLETE', 'GENERATION_FAILURES']),
    )

    const summary = (
      await context.service.listPlatformBatches({
        schoolId: context.seed.record.batch.schoolId,
      })
    )[0]

    expect(summary).toMatchObject({
      retryableFailureCount: 2,
      failureCodes: [
        'ATTENDANCE_MISSING',
        'SCORE_INVALID',
        'GENERATION_FAILED',
      ],
    })
    expect(JSON.stringify(summary)).not.toContain('pupil-cleared')
  })

  it('ignores soft-cleared failures when checking file eligibility and releasing', async () => {
    const context = await setup({
      releaseStatus: 'APPROVED',
      batchStatus: 'COMPLETED',
      generatedCount: 1,
      failedCount: 0,
      failures: [
        {
          pupilId: 'pupil-ada',
          pupilName: 'Ada Mensah',
          code: 'GENERATION_FAILED',
          message: 'Earlier storage failure recovered by retry.',
          clearedAt: new Date('2026-11-03T08:00:00.000Z'),
        },
      ],
    })

    const detail = await context.service.getPlatformBatch(
      context.seed.record.batch.id,
    )

    expect(detail.failures).toEqual([])
    expect(detail.failureCodes).toEqual([])
    expect(detail.retryableFailureCount).toBe(0)
    expect(detail.progress).toMatchObject({
      status: 'COMPLETED',
      generated: 1,
      failed: 0,
      remaining: 0,
      percentage: 100,
    })
    expect(detail.eligibility.eligible).toBe(true)
    expect(eligibilityIssueCodes(detail.eligibility.issues)).not.toContain(
      'GENERATION_FAILURES',
    )

    const released = await context.service.release(
      platformActor(),
      context.seed.record.batch.id,
      audit(),
    )
    expect(released.releaseStatus).toBe('RELEASED')
    expect(context.repository.transitions.at(-1)?.next).toBe('RELEASED')
  })

  it('blocks release while an active failure remains even if counters were stale', async () => {
    const context = await setup({
      releaseStatus: 'APPROVED',
      batchStatus: 'COMPLETED',
      generatedCount: 1,
      failedCount: 0,
      failures: [
        {
          pupilId: 'pupil-ada',
          pupilName: 'Ada Mensah',
          code: 'RESULTS_INCOMPLETE',
          message: 'The class has no active subjects with usable result data.',
        },
      ],
    })

    const detail = await context.service.getPlatformBatch(
      context.seed.record.batch.id,
    )
    expect(detail.eligibility.eligible).toBe(false)
    expect(eligibilityIssueCodes(detail.eligibility.issues)).toContain(
      'GENERATION_FAILURES',
    )
    expect(detail.failures).toHaveLength(1)
    expect(detail.failures[0]).toMatchObject({
      pupilId: 'pupil-ada',
      stage: 'VALIDATION',
      category: 'INVALID_DATA',
      retryable: false,
      missingInput: false,
      guidance: expect.stringMatching(/Configure active subjects/i),
    })
    expect(detail.retryableFailureCount).toBe(0)

    await expect(
      context.service.release(
        platformActor(),
        context.seed.record.batch.id,
        audit(),
      ),
    ).rejects.toMatchObject({ statusCode: 409 })

    expect(context.repository.transitions).toHaveLength(0)
    expect(context.repository.failedAttempts).toHaveLength(1)
    expect(context.repository.failedAttempts[0]).toMatchObject({
      action: 'REPORT_RELEASE_FAILED',
    })
    expect(
      context.repository.records.get(context.seed.record.batch.id)?.batch
        .releaseStatus,
    ).toBe('APPROVED')
  })
})
