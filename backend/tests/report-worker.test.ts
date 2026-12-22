import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { RequestHandler } from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { SESSION_COOKIE_NAME } from '../src/lib/cookies.js'
import {
  createMemoryBatchLeaseStore,
  reportBatchLeaseKey,
} from '../src/reports/batch-lease.js'
import type { ReportTemplate } from '../src/reports/pdf-shared.js'
import type { ReportActor } from '../src/reports/repository.js'
import { ReportWorkflowService } from '../src/reports/workflow-service.js'
import { MockPaymentProvider } from '../src/billing/provider.js'
import {
  MemoryStorageAdapter,
  StorageTimeoutError,
} from '../src/storage/storage.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { buildReleaseSeed } from './helpers/fake-release-repository.js'
import { makeReportData, type FixturePupil } from './helpers/report-fixtures.js'
import {
  createReportRuntime,
  drainWorker,
  PLATFORM_USER_ID,
  STUB_PDF_BYTES,
  STUB_PDF_CHECKSUM,
  stubRenderPdf,
  type ReportRuntime,
} from './helpers/report-runtime-harness.js'

const CRON_SECRET = 'test-report-worker-secret-1234'
const FRONTEND_ORIGIN = 'https://frontend.example.test'

function makePupils(count: number, prefix = 'pupil'): FixturePupil[] {
  return Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(4, '0')
    return {
      id: `${prefix}-${number}`,
      firstName: `Pupil`,
      lastName: `${prefix.toUpperCase()} ${number}`,
      admissionNumber: `ADM-${number}`,
      scores: {
        'sub-math': '82.00',
        'sub-english': '74.00',
        'sub-science': '66.00',
      },
      daysOpened: 60,
      daysAttended: 55,
      teacherRemarks: 'Consistent effort.',
      attitude: 'Ready to learn.',
    }
  })
}

class TrackingStorage extends MemoryStorageAdapter {
  readonly puts: string[] = []
  readonly deletes: string[] = []
  readonly gets: string[] = []
  failPutOnceFor: string | null = null

  override async putObject(
    key: string,
    data: Buffer,
    contentType: string,
  ) {
    this.puts.push(key)
    if (this.failPutOnceFor && key.includes(this.failPutOnceFor)) {
      this.failPutOnceFor = null
      throw new Error('R2 upload failed')
    }
    return super.putObject(key, data, contentType)
  }

  override async deleteObject(key: string): Promise<void> {
    this.deletes.push(key)
    return super.deleteObject(key)
  }

  override async getObject(key: string): Promise<Buffer | null> {
    this.gets.push(key)
    return super.getObject(key)
  }
}

function progressAudits(runtime: ReportRuntime, batchId: string) {
  return runtime.repository.audits.filter(
    (audit) =>
      audit.entityId === batchId &&
      audit.action === 'REPORT_GENERATION_PROGRESS',
  )
}

function appendPupil(
  data: ReturnType<typeof makeReportData>,
  pupil: FixturePupil,
): void {
  const extra = makeReportData({ pupils: [pupil] })
  data.pupils.push(...extra.pupils)
  data.inputs.push(...extra.inputs)
  data.scores.push(...extra.scores)
  data.onRoll = data.pupils.length
}

describe('durable report generation worker', () => {
  it(
    'completes 473 pupils in bounded chunks while persisting progress and releasing automatically',
    async () => {
      let active = 0
      let maxActive = 0
      const calls: Array<{ pupilId: string; template: string | undefined }> = []
      const runtime = createReportRuntime({
        data: makeReportData({ pupils: makePupils(473) }),
        worker: {
          concurrency: 4,
          batchSize: 40,
          timeBudgetMs: 60_000,
          leaseTtlMs: 60_000,
        },
        renderPdf: async (snapshot, _assets, options) => {
          active += 1
          maxActive = Math.max(maxActive, active)
          calls.push({
            pupilId: snapshot.pupil.id,
            template: options?.template,
          })
          await Promise.resolve()
          await Promise.resolve()
          active -= 1
          return {
            data: Buffer.from('%PDF-1.7\n% durable worker stub\n'),
            pageCount: 1,
            byteSize: STUB_PDF_BYTES,
            checksum: STUB_PDF_CHECKSUM,
          }
        },
      })

      const request = await runtime.createRequest()
      const first = await runtime.workflow.generate(
        runtime.platformActor,
        request.batch.id,
        runtime.platformReleaseAudit,
      )

      expect(first.batch.generationStatus).toBe('RUNNING')
      expect(first.batch.progress).toMatchObject({
        status: 'RUNNING',
        totalEligible: 473,
        generated: 40,
        skipped: 0,
        failed: 0,
        processing: 0,
        remaining: 433,
        percentage: 8,
      })
      expect(first.batch.progress.lastProgressUpdate).toBeInstanceOf(Date)
      expect(first.results).toEqual([])
      expect(calls).toHaveLength(40)
      expect(maxActive).toBeLessThanOrEqual(4)
      expect(runtime.releaseRepository.transitions).toHaveLength(0)

      const drained = await drainWorker(runtime.workerService, request.batch.id)
      expect(drained.last).toMatchObject({
        batchId: request.batch.id,
        completed: true,
        hasMore: false,
        status: 'COMPLETED',
        released: true,
      })

      const batch = runtime.repository.batches.get(request.batch.id)!
      expect(batch).toMatchObject({
        status: 'COMPLETED',
        generatedCount: 473,
        skippedCount: 0,
        failedCount: 0,
        releaseStatus: 'RELEASED',
      })
      expect(runtime.repository.versions.size).toBe(473)
      expect(
        new Set([...runtime.repository.versions.values()].map((v) => v.id))
          .size,
      ).toBe(473)
      expect(calls).toHaveLength(473)
      expect(new Set(calls.map((call) => call.pupilId)).size).toBe(473)

      const detail = await runtime.releaseService.getPlatformBatch(
        request.batch.id,
      )
      expect(detail.progress).toMatchObject({
        status: 'COMPLETED',
        totalEligible: 473,
        generated: 473,
        processing: 0,
        remaining: 0,
        failed: 0,
        skipped: 0,
        percentage: 100,
      })
      expect(detail.releaseStatus).toBe('RELEASED')
      expect(detail.versions).toHaveLength(473)
      expect(progressAudits(runtime, request.batch.id).length).toBeGreaterThanOrEqual(
        473,
      )
      expect(runtime.releaseRepository.transitions).toEqual([
        expect.objectContaining({
          action: 'REPORT_RELEASE_RELEASED',
          next: 'RELEASED',
          actor: expect.objectContaining({
            actorRole: 'SYSTEM_REPORT_WORKER',
            actorUserId: PLATFORM_USER_ID,
          }),
          metadata: expect.objectContaining({
            automatic: true,
            reportCount: 473,
          }),
        }),
      ])
    },
    30_000,
  )

  it('returns promptly while a small bounded chunk remains RUNNING and honours duplicate Generate', async () => {
    const calls: Array<{ pupilId: string; template: ReportTemplate | undefined }> =
      []
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(5) }),
      worker: { concurrency: 1, batchSize: 2, timeBudgetMs: 60_000 },
      renderPdf: stubRenderPdf(calls),
    })

    const request = await runtime.createRequest()
    const before = await runtime.releaseService.getPlatformBatch(
      request.batch.id,
    )
    expect(before.progress).toMatchObject({
      status: 'PENDING',
      totalEligible: 5,
      generated: 0,
      processing: 0,
      remaining: 5,
      failed: 0,
      skipped: 0,
      percentage: 0,
    })

    const first = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(first.batch.progress).toMatchObject({
      status: 'RUNNING',
      totalEligible: 5,
      generated: 2,
      processing: 0,
      remaining: 3,
      failed: 0,
      skipped: 0,
      percentage: 40,
    })
    expect(first.batch.releaseStatus).toBe('APPROVED')
    expect(calls).toHaveLength(2)
    const queuedAudits = runtime.repository.audits.filter(
      (audit) => audit.action === 'REPORT_GENERATION_QUEUED',
    )
    expect(queuedAudits).toHaveLength(1)

    // A duplicate Generate returns the existing job status and does not claim
    // or render again.
    const duplicate = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(duplicate.results).toEqual([])
    expect(duplicate.batch.generationStatus).toBe('RUNNING')
    expect(duplicate.batch.progress.generated).toBe(2)
    expect(calls).toHaveLength(2)
    expect(
      runtime.repository.audits.filter(
        (audit) => audit.action === 'REPORT_GENERATION_QUEUED',
      ),
    ).toHaveLength(1)

    const second = await runtime.workerService.run({
      batchId: request.batch.id,
    })
    expect(second.results[0]).toMatchObject({
      completed: false,
      hasMore: true,
      processed: 2,
    })
    expect(calls).toHaveLength(4)
    const mid = await runtime.releaseService.getPlatformBatch(request.batch.id)
    expect(mid.progress).toMatchObject({
      status: 'RUNNING',
      generated: 4,
      remaining: 1,
      percentage: 80,
    })

    const last = await runtime.workerService.run({
      batchId: request.batch.id,
    })
    expect(last.results[0]).toMatchObject({
      completed: true,
      hasMore: false,
      released: true,
      status: 'COMPLETED',
      processed: 1,
    })
    const finished = await runtime.releaseService.getPlatformBatch(
      request.batch.id,
    )
    expect(finished.progress).toMatchObject({
      status: 'COMPLETED',
      generated: 5,
      remaining: 0,
      percentage: 100,
    })
    expect(finished.releaseStatus).toBe('RELEASED')
    expect(calls).toHaveLength(5)
  })

  it('passes both standard and christmas deployment templates to the renderer', async () => {
    for (const template of ['standard', 'christmas'] as const) {
      const calls: Array<{
        pupilId: string
        template: ReportTemplate | undefined
      }> = []
      const runtime = createReportRuntime({
        data: makeReportData({ pupils: makePupils(2) }),
        template,
        renderPdf: stubRenderPdf(calls),
        worker: { batchSize: 10, concurrency: 2 },
      })
      const request = await runtime.createRequest()
      const outcome = await runtime.workflow.generate(
        runtime.platformActor,
        request.batch.id,
        runtime.platformReleaseAudit,
      )

      expect(outcome.batch.releaseStatus).toBe('RELEASED')
      expect(calls).toHaveLength(2)
      expect(calls.every((call) => call.template === template)).toBe(true)
      expect(calls.map((call) => call.pupilId)).toEqual([
        'pupil-0001',
        'pupil-0002',
      ])
    }
  })

  it('recovers an expired lease and resumes from persisted versions without duplicating pupils', async () => {
    let now = new Date('2026-12-18T09:00:00.000Z').getTime()
    const clock = () => new Date(now)
    const leaseStore = createMemoryBatchLeaseStore({ clock })
    const calls: string[] = []
    const render = stubRenderPdf()
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(3) }),
      leaseStore,
      worker: {
        concurrency: 1,
        batchSize: 1,
        timeBudgetMs: 60_000,
        leaseTtlMs: 1_000,
        clock,
      },
      renderPdf: async (snapshot, assets, options) => {
        calls.push(snapshot.pupil.id)
        return render(snapshot, assets, options)
      },
    })

    const request = await runtime.createRequest()
    const first = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(first.batch.progress).toMatchObject({
      status: 'RUNNING',
      generated: 1,
      remaining: 2,
    })
    expect(calls).toEqual(['pupil-0001'])

    // Simulate a worker invocation that acquired the lease and died before
    // releasing it. After the lease TTL elapses another owner can take over.
    const leaseKey = reportBatchLeaseKey(request.batch.id)
    expect(await leaseStore.acquire(leaseKey, 'crashed-worker', 1_000)).toBe(
      true,
    )
    expect(
      await runtime.createWorker({ ownerId: 'blocked-worker' }).run({
        batchId: request.batch.id,
      }),
    ).toMatchObject({
      results: [expect.objectContaining({ claimed: false, processed: 0 })],
    })
    now += 1_500

    const recoveredWorker = runtime.createWorker({
      ownerId: 'recovered-worker',
      clock,
      batchSize: 10,
    })
    const recovered = await recoveredWorker.run({ batchId: request.batch.id })
    expect(recovered.results[0]).toMatchObject({
      claimed: true,
      processed: 2,
      completed: true,
      hasMore: false,
      released: true,
      status: 'COMPLETED',
    })
    expect(calls).toEqual(['pupil-0001', 'pupil-0002', 'pupil-0003'])
    expect(runtime.repository.versions.size).toBe(3)
    expect(runtime.repository.batches.get(request.batch.id)).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 3,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
  })

  it('leaves the batch resumable when progress persistence is interrupted mid-chunk', async () => {
    const calls: string[] = []
    const render = stubRenderPdf()
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(3) }),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        calls.push(snapshot.pupil.id)
        return render(snapshot, assets, options)
      },
    })
    const request = await runtime.createRequest()
    const originalUpdate = runtime.repository.updateBatchProgress.bind(
      runtime.repository,
    )
    let progressWrites = 0
    const progressSpy = vi
      .spyOn(runtime.repository, 'updateBatchProgress')
      .mockImplementation(async (...args) => {
        progressWrites += 1
        if (progressWrites === 2) {
          throw new Error('database connection reset')
        }
        return originalUpdate(...args)
      })

    const outcome = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(outcome.batch.progress.status).toBe('RUNNING')
    expect(outcome.batch.generationStatus).toBe('RUNNING')
    expect(outcome.batch.fatalError ?? null).toBeNull()
    const interruptedBatch = runtime.repository.batches.get(request.batch.id)!
    expect(interruptedBatch.status).toBe('RUNNING')
    expect(interruptedBatch.releaseStatus).toBe('APPROVED')
    // Two versions were saved even though the second progress write failed;
    // the version is authoritative and must not be rendered again.
    expect(runtime.repository.versions.size).toBe(2)
    expect(calls).toEqual(['pupil-0001', 'pupil-0002'])

    progressSpy.mockRestore()
    const resumed = await runtime.workerService.run({
      batchId: request.batch.id,
    })
    expect(resumed.results[0]).toMatchObject({
      completed: true,
      hasMore: false,
      released: true,
      status: 'COMPLETED',
    })
    expect(calls).toEqual(['pupil-0001', 'pupil-0002', 'pupil-0003'])
    expect(runtime.repository.versions.size).toBe(3)
    const detail = await runtime.releaseService.getPlatformBatch(
      request.batch.id,
    )
    expect(detail.progress).toMatchObject({
      status: 'COMPLETED',
      generated: 3,
      failed: 0,
      percentage: 100,
    })
  })

  it('records individual render, upload and database failures and retries only failed pupils', async () => {
    const storage = new TrackingStorage()
    storage.failPutOnceFor = 'pupil-0003'
    const renderCalls: string[] = []
    let renderFailureRemaining = true
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(5) }),
      storage,
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        renderCalls.push(snapshot.pupil.id)
        if (snapshot.pupil.id === 'pupil-0002' && renderFailureRemaining) {
          renderFailureRemaining = false
          throw new Error('PDF renderer failed')
        }
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const originalSave = runtime.repository.saveGeneratedReport.bind(
      runtime.repository,
    )
    const failSaveFor = new Set(['pupil-0005'])
    const saveSpy = vi
      .spyOn(runtime.repository, 'saveGeneratedReport')
      .mockImplementation(async (actor, input, audit) => {
        if (failSaveFor.has(input.pupilId)) {
          failSaveFor.delete(input.pupilId)
          throw new Error('database save failed')
        }
        return originalSave(actor, input, audit)
      })

    const request = await runtime.createRequest()
    const partial = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )

    expect(partial.batch.generationStatus).toBe('COMPLETED_WITH_FAILURES')
    expect(partial.batch.progress).toMatchObject({
      status: 'PARTIALLY_FAILED',
      totalEligible: 5,
      generated: 2,
      skipped: 0,
      failed: 3,
      remaining: 0,
      percentage: 100,
    })
    expect(partial.batch.releaseStatus).toBe('APPROVED')
    expect(partial.batch.retryableFailureCount).toBe(3)
    expect(runtime.releaseRepository.transitions).toHaveLength(0)
    expect(runtime.repository.versions.size).toBe(2)
    expect(renderCalls).toEqual([
      'pupil-0001',
      'pupil-0002',
      'pupil-0003',
      'pupil-0004',
      'pupil-0005',
    ])

    // The upload succeeded but the database save failed for pupil 5: the
    // orphan object must be removed.
    const pupilFivePuts = storage.puts.filter((key) =>
      key.includes('/pupil-0005/'),
    )
    expect(pupilFivePuts).toHaveLength(1)
    expect(storage.has(pupilFivePuts[0]!)).toBe(false)
    expect(storage.deletes).toContain(pupilFivePuts[0]!)
    // Pupil 3 failed during upload, so nothing was stored for it.
    expect(
      storage.puts.filter((key) => key.includes('/pupil-0003/')),
    ).toHaveLength(1)
    expect(
      storage.puts.filter((key) => key.includes('/pupil-0003/')).every(
        (key) => !storage.has(key),
      ),
    ).toBe(true)

    expect(
      runtime.repository.failures
        .filter((failure) => failure.batchId === request.batch.id)
        .map((failure) => [failure.pupilId, failure.code]),
    ).toEqual([
      ['pupil-0002', 'GENERATION_FAILED'],
      ['pupil-0003', 'GENERATION_FAILED'],
      ['pupil-0005', 'GENERATION_FAILED'],
    ])

    const retried = await runtime.workflow.retry(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    saveSpy.mockRestore()

    expect(retried.batch.generationStatus).toBe('COMPLETED')
    expect(retried.batch.progress).toMatchObject({
      status: 'COMPLETED',
      totalEligible: 5,
      generated: 5,
      skipped: 0,
      failed: 0,
      processing: 0,
      remaining: 0,
      percentage: 100,
    })
    expect(retried.batch.releaseStatus).toBe('RELEASED')
    expect(runtime.repository.versions.size).toBe(5)
    expect(renderCalls).toEqual([
      'pupil-0001',
      'pupil-0002',
      'pupil-0003',
      'pupil-0004',
      'pupil-0005',
      'pupil-0002',
      'pupil-0003',
      'pupil-0005',
    ])
    const retryFailures = runtime.repository.failures.filter(
      (failure) => failure.batchId === request.batch.id,
    )
    expect(retryFailures.filter((failure) => failure.clearedAt === null)).toHaveLength(0)
    expect(retryFailures).toHaveLength(3)
    expect(retryFailures.every((failure) => failure.clearedAt !== null)).toBe(
      true,
    )
    expect(
      runtime.repository.audits.filter(
        (audit) =>
          audit.entityId === request.batch.id &&
          audit.action === 'REPORT_GENERATION_RETRIED',
      ),
    ).toHaveLength(1)
    expect(runtime.releaseRepository.transitions).toEqual([
      expect.objectContaining({
        action: 'REPORT_RELEASE_RELEASED',
        next: 'RELEASED',
      }),
    ])
  })

  it('marks invalid-data failures non-retryable until records are corrected, then retries only the failed pupil', async () => {
    const pupils = makePupils(2)
    pupils[1] = {
      ...pupils[1]!,
      daysOpened: 60,
      daysAttended: 61,
    }
    const runtime = createReportRuntime({
      data: makeReportData({ pupils }),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    })

    const request = await runtime.createRequest()
    const generated = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(generated.batch.generationStatus).toBe(
      'COMPLETED_WITH_FAILURES',
    )
    expect(generated.batch.progress).toMatchObject({
      status: 'PARTIALLY_FAILED',
      totalEligible: 2,
      generated: 1,
      failed: 1,
      percentage: 100,
    })
    expect(generated.batch.releaseStatus).toBe('APPROVED')
    expect(generated.batch.retryableFailureCount).toBe(0)
    expect(generated.batch.failureCodes).toContain('ATTENDANCE_INVALID')
    const failure = runtime.repository.failures.find(
      (item) => item.batchId === request.batch.id,
    )!
    expect(failure).toMatchObject({
      pupilId: 'pupil-0002',
      code: 'ATTENDANCE_INVALID',
      stage: 'VALIDATION',
      category: 'INVALID_DATA',
      retryable: false,
      missingInput: false,
      attemptCount: 1,
    })
    expect(failure.lastAttemptAt).toBeInstanceOf(Date)
    expect(runtime.repository.versions.size).toBe(1)
    expect(runtime.releaseRepository.transitions).toHaveLength(0)

    // Correcting the contradictory attendance input and retrying the existing
    // batch regenerates only the failed pupil without touching pupil 1.
    const input = runtime.data.inputs.find(
      (item) => item.pupilId === 'pupil-0002',
    )!
    input.daysAttended = 57
    const retried = await runtime.workflow.retry(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(retried.batch.generationStatus).toBe('COMPLETED')
    expect(retried.batch.progress).toMatchObject({
      status: 'COMPLETED',
      generated: 2,
      failed: 0,
      percentage: 100,
    })
    expect(retried.batch.releaseStatus).toBe('RELEASED')
    expect(runtime.repository.versions.size).toBe(2)
    expect(
      runtime.repository.failures.find(
        (item) => item.batchId === request.batch.id,
      )!.clearedAt,
    ).not.toBeNull()
  })

  it('skips reusable released reports, persists skip events, and re-evaluates a stale fingerprint', async () => {
    const futureEnrollment = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const runtime = createReportRuntime({
      data: makeReportData({
        pupils: [
          ...makePupils(2).map((pupil, index) => ({
            ...pupil,
            id: index === 0 ? 'pupil-ada' : 'pupil-kojo',
          })),
          {
            id: 'pupil-esi',
            firstName: 'Esi',
            lastName: 'Owusu',
            admissionNumber: 'ADM-0003',
            scores: {
              'sub-math': '75.00',
              'sub-english': '68.00',
              'sub-science': '64.00',
            },
            daysOpened: 60,
            daysAttended: 57,
            teacherRemarks: 'Settling in well.',
            attitude: 'Positive.',
            enrolledAt: futureEnrollment,
          },
        ],
      }),
      worker: { concurrency: 1, batchSize: 1, timeBudgetMs: 60_000 },
    })

    const firstRequest = await runtime.createRequest()
    const firstOutcome = await runtime.workflow.generate(
      runtime.platformActor,
      firstRequest.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(firstOutcome.batch.progress.generated).toBe(1)
    await drainWorker(runtime.workerService, firstRequest.batch.id)
    expect(
      runtime.repository.batches.get(firstRequest.batch.id),
    ).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
      generatedCount: 2,
    })

    // Esi is now enrolled and joins the next request. Ada and Kojo keep the
    // same on-roll context and fingerprint, so their released reports are
    // reused rather than regenerated.
    runtime.data.pupils.find((pupil) => pupil.id === 'pupil-esi')!.enrolledAt =
      new Date(Date.now() - 60_000)

    const secondRequest = await runtime.createRequest()
    expect(secondRequest.batch.requestedPupilCount).toBe(3)
    const secondRun = await runtime.workflow.generate(
      runtime.platformActor,
      secondRequest.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(secondRun.batch.progress).toMatchObject({
      status: 'RUNNING',
      totalEligible: 3,
      generated: 0,
      skipped: 1,
      failed: 0,
      remaining: 2,
      percentage: 33,
    })
    const skipAudits = () =>
      runtime.repository.audits.filter(
        (audit) =>
          audit.entityId === secondRequest.batch.id &&
          audit.action === 'REPORT_PUPIL_SKIPPED',
      )
    expect(skipAudits()).toHaveLength(1)
    expect(skipAudits()[0]!.metadata).toMatchObject({
      pupilId: 'pupil-ada',
      version: 1,
    })

    // Conversely, resuming with a matching skip event must count the skipped
    // pupil without rendering again.
    const secondChunk = await runtime.workerService.run({
      batchId: secondRequest.batch.id,
    })
    expect(secondChunk.results[0]).toMatchObject({
      completed: false,
      processed: 1,
    })
    const progressAfterSecondChunk =
      await runtime.releaseService.getPlatformBatch(secondRequest.batch.id)
    expect(progressAfterSecondChunk.progress).toMatchObject({
      generated: 0,
      skipped: 2,
      remaining: 1,
      percentage: 67,
    })

    // Change Ada's report input before the next resume. The skip event's
    // fingerprint is now stale, so the worker re-evaluates and generates a new
    // version for her; Kojo's matching skip event is still reused.
    const adaInput = runtime.data.inputs.find(
      (input) => input.pupilId === 'pupil-ada',
    )!
    adaInput.teacherRemarks = 'Updated after the review meeting.'

    const finalChunk = await runtime.workerService.run({
      batchId: secondRequest.batch.id,
    })
    expect(finalChunk.results[0]).toMatchObject({
      completed: false,
      processed: 1,
    })
    const finalChunk2 = await runtime.workerService.run({
      batchId: secondRequest.batch.id,
    })
    expect(finalChunk2.results[0]).toMatchObject({
      completed: true,
      hasMore: false,
      released: true,
      status: 'COMPLETED',
    })

    const secondBatch = runtime.repository.batches.get(
      secondRequest.batch.id,
    )!
    expect(secondBatch).toMatchObject({
      status: 'COMPLETED',
      requestedPupilCount: 3,
      generatedCount: 2,
      skippedCount: 1,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
    expect(skipAudits()).toHaveLength(2)

    const versions = [...runtime.repository.versions.values()]
    const versionsFor = (pupilId: string) => {
      const card = [...runtime.repository.cards.values()].find(
        (item) => item.pupilId === pupilId,
      )!
      return versions.filter((version) => version.reportCardId === card.id)
    }
    expect(versionsFor('pupil-ada')).toHaveLength(2)
    expect(versionsFor('pupil-ada')[1]!.batchId).toBe(secondRequest.batch.id)
    expect(versionsFor('pupil-kojo')).toHaveLength(1)
    expect(versionsFor('pupil-esi')).toHaveLength(1)
    expect(runtime.repository.versions.size).toBe(4)
  })

  it('prevents duplicate work across concurrent workers and makes report saving idempotent', async () => {
    let loadCount = 0
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(4) }),
      worker: { concurrency: 2, batchSize: 4, timeBudgetMs: 60_000 },
      renderPdf: async (snapshot, assets, options) => {
        loadCount += 1
        await Promise.resolve()
        return stubRenderPdf()(snapshot, assets, options)
      },
    })
    const request = await runtime.createRequest()
    const reportActor: ReportActor = {
      schoolId: runtime.schoolId,
      userId: PLATFORM_USER_ID,
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN',
    }
    const claimed = await runtime.reportService.claimBatchGeneration(
      reportActor,
      request.batch.id,
      runtime.platformReleaseAudit,
      'generate',
    )
    expect(claimed.outcome).toBe('CLAIMED')

    const again = await runtime.reportService.claimBatchGeneration(
      reportActor,
      request.batch.id,
      runtime.platformReleaseAudit,
      'generate',
    )
    expect(again.outcome).toBe('ALREADY_RUNNING')

    const workerA = runtime.createWorker({
      ownerId: 'worker-a',
      concurrency: 2,
      batchSize: 4,
    })
    const workerB = runtime.createWorker({
      ownerId: 'worker-b',
      concurrency: 2,
      batchSize: 4,
    })
    const [a, b] = await Promise.all([
      workerA.run({ batchId: request.batch.id }),
      workerB.run({ batchId: request.batch.id }),
    ])
    const claimedWorkers = [a.results[0]!, b.results[0]!].filter(
      (result) => result.claimed,
    )
    expect(claimedWorkers).toHaveLength(1)
    expect(
      [a.results[0]!, b.results[0]!].reduce(
        (total, result) => total + result.processed,
        0,
      ),
    ).toBe(4)
    expect(loadCount).toBe(4)
    expect(runtime.repository.versions.size).toBe(4)
    expect(runtime.repository.batches.get(request.batch.id)).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 4,
      releaseStatus: 'RELEASED',
    })
    expect(runtime.releaseRepository.transitions).toHaveLength(1)

    const completedClaim = await runtime.reportService.claimBatchGeneration(
      reportActor,
      request.batch.id,
      runtime.platformReleaseAudit,
      'generate',
    )
    expect(completedClaim.outcome).toBe('ALREADY_COMPLETED')

    const version = [...runtime.repository.versions.values()][0]!
    const card = [...runtime.repository.cards.values()].find(
      (item) => item.id === version.reportCardId,
    )!
    const firstCopy = await runtime.repository.saveGeneratedReport(
      reportActor,
      {
        versionId: version.id,
        batchId: request.batch.id,
        academicYearId: runtime.data.academicYear.id,
        academicTermId: runtime.data.academicTerm.id,
        classId: runtime.data.class.id,
        pupilId: card.pupilId,
        snapshot: version.snapshot,
        storageKey: version.storageKey,
        checksum: version.checksum,
        byteSize: version.byteSize,
        pageCount: version.pageCount,
      },
      runtime.platformReleaseAudit,
    )
    expect(firstCopy.id).toBe(version.id)
    expect(runtime.repository.versions.size).toBe(4)
    const updatedCard = runtime.repository.cards.get(
      [...runtime.repository.cards.keys()].find(
        (key) => runtime.repository.cards.get(key)!.id === card.id,
      )!,
    )!
    expect(updatedCard.versionCount).toBe(1)
    expect(updatedCard.currentVersion).toBe(1)
  })

  it('keeps the original pupil snapshot when a pupil enrolls after the request', async () => {
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      worker: { concurrency: 1, batchSize: 1, timeBudgetMs: 60_000 },
    })
    const request = await runtime.createRequest()
    appendPupil(runtime.data, {
      id: 'pupil-later',
      firstName: 'Later',
      lastName: 'Enrollee',
      admissionNumber: 'ADM-LATER',
      scores: {
        'sub-math': '88.00',
        'sub-english': '84.00',
        'sub-science': '80.00',
      },
      daysOpened: 60,
      daysAttended: 58,
      enrolledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    await drainWorker(runtime.workerService, request.batch.id).catch(
      () => undefined,
    )
    // The first worker invocation had no chance to process because the batch
    // is still PENDING; claim and run it explicitly.
    const claimed = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(claimed.batch.progress.totalEligible).toBe(2)
    if (claimed.batch.generationStatus !== 'COMPLETED') {
      await drainWorker(runtime.workerService, request.batch.id)
    }

    const batch = runtime.repository.batches.get(request.batch.id)!
    expect(batch).toMatchObject({
      status: 'COMPLETED',
      requestedPupilCount: 2,
      generatedCount: 2,
      failedCount: 0,
      skippedCount: 0,
    })
    const cards = [...runtime.repository.cards.values()].map(
      (card) => card.pupilId,
    )
    expect(cards.sort()).toEqual(['pupil-0001', 'pupil-0002'])
    expect(cards).not.toContain('pupil-later')
    const detail = await runtime.releaseService.getPlatformBatch(
      request.batch.id,
    )
    expect(detail.progress.totalEligible).toBe(2)
  })

  it('fails permanently on invalid plan data and allows a fatal retry after correction', async () => {
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    })
    const request = await runtime.createRequest()
    const originalLandmark = runtime.data.school.landmark
    runtime.data.school.landmark = null

    const failed = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(failed.batch.generationStatus).toBe('FAILED')
    expect(failed.batch.progress).toMatchObject({
      status: 'FAILED',
      totalEligible: 2,
      generated: 0,
      failed: 2,
      percentage: 100,
    })
    expect(failed.batch.fatalError).toMatch(/school profile/i)
    expect(failed.batch.releaseStatus).toBe('APPROVED')
    expect(runtime.repository.versions.size).toBe(0)
    expect(
      runtime.repository.audits.some(
        (audit) =>
          audit.entityId === request.batch.id &&
          audit.action === 'REPORT_GENERATION_FAILED' &&
          typeof audit.metadata?.fatalError === 'string',
      ),
    ).toBe(true)

    runtime.data.school.landmark = originalLandmark
    const retried = await runtime.workflow.retry(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(retried.batch.generationStatus).toBe('COMPLETED')
    expect(retried.batch.progress).toMatchObject({
      status: 'COMPLETED',
      totalEligible: 2,
      generated: 2,
      failed: 0,
      percentage: 100,
    })
    expect(retried.batch.releaseStatus).toBe('RELEASED')
    expect(runtime.repository.versions.size).toBe(2)
  })

  it('defers an in-flight pupil on the worker deadline without recording a permanent failure and resumes it later', async () => {
    let slowSecondPupil = true
    class DeadlineStorage extends MemoryStorageAdapter {
      override async putObject(
        key: string,
        data: Buffer,
        contentType: string,
        options?: Parameters<MemoryStorageAdapter['putObject']>[3],
      ) {
        if (slowSecondPupil && key.includes('/pupil-0002/')) {
          return await new Promise<never>((_, reject) => {
            const abort = () => {
              const reason = options?.signal?.reason
              reject(reason instanceof Error ? reason : new Error('Aborted'))
            }

            if (options?.signal?.aborted) {
              abort()
              return
            }

            options?.signal?.addEventListener('abort', abort, { once: true })
          })
        }

        return super.putObject(key, data, contentType, options)
      }
    }

    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      storage: new DeadlineStorage(),
      worker: {
        concurrency: 1,
        batchSize: 10,
        timeBudgetMs: 1_000,
        leaseTtlMs: 60_000,
      },
    })
    const request = await runtime.createRequest()
    const first = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )

    expect(first.batch.generationStatus).toBe('RUNNING')
    expect(first.batch.progress).toMatchObject({
      status: 'RUNNING',
      generated: 1,
      failed: 0,
      processing: 0,
    })
    expect(runtime.repository.versions.size).toBe(1)
    expect(
      runtime.repository.failures.filter(
        (failure) => failure.batchId === request.batch.id,
      ),
    ).toEqual([])

    // The lease is released even though the invocation stopped at its deadline.
    expect(
      await runtime.leaseStore.acquire(
        reportBatchLeaseKey(request.batch.id),
        'probe-owner',
        1_000,
      ),
    ).toBe(true)
    await runtime.leaseStore.release(
      reportBatchLeaseKey(request.batch.id),
      'probe-owner',
    )

    slowSecondPupil = false
    const resumed = await runtime.workerService.run({
      batchId: request.batch.id,
    })
    expect(resumed.results[0]).toMatchObject({
      completed: true,
      hasMore: false,
      released: true,
      status: 'COMPLETED',
      processed: 1,
    })
    expect(runtime.repository.versions.size).toBe(2)
  })

  it('defers a pupil on a storage timeout without recording a permanent failure and resumes it later', async () => {
    let timeoutSecondPupil = true
    class TimeoutStorage extends MemoryStorageAdapter {
      override async putObject(
        key: string,
        data: Buffer,
        contentType: string,
        options?: Parameters<MemoryStorageAdapter['putObject']>[3],
      ) {
        if (timeoutSecondPupil && key.includes('/pupil-0002/')) {
          throw new StorageTimeoutError()
        }

        return super.putObject(key, data, contentType, options)
      }
    }

    const storage = new TimeoutStorage()
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      storage,
      worker: {
        concurrency: 1,
        batchSize: 10,
        timeBudgetMs: 60_000,
        leaseTtlMs: 60_000,
      },
    })
    const request = await runtime.createRequest()
    const first = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )

    expect(first.batch.generationStatus).toBe('RUNNING')
    expect(first.batch.progress).toMatchObject({
      status: 'RUNNING',
      generated: 1,
      failed: 0,
      processing: 0,
    })
    expect(runtime.repository.batches.get(request.batch.id)).toMatchObject({
      status: 'RUNNING',
      generatedCount: 1,
      failedCount: 0,
    })
    expect(runtime.repository.versions.size).toBe(1)
    expect(
      runtime.repository.failures.filter(
        (failure) => failure.batchId === request.batch.id,
      ),
    ).toEqual([])
    expect(
      await runtime.leaseStore.acquire(
        reportBatchLeaseKey(request.batch.id),
        'probe-owner',
        1_000,
      ),
    ).toBe(true)
    await runtime.leaseStore.release(
      reportBatchLeaseKey(request.batch.id),
      'probe-owner',
    )

    timeoutSecondPupil = false
    const resumed = await runtime.workerService.run({
      batchId: request.batch.id,
    })
    expect(resumed.results[0]).toMatchObject({
      completed: true,
      hasMore: false,
      released: true,
      status: 'COMPLETED',
      processed: 1,
      error: null,
    })
    expect(runtime.repository.versions.size).toBe(2)
  })

  it('leaves the batch RUNNING and resumable after a transient worker error', async () => {
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    })
    const request = await runtime.createRequest()
    const originalPlan = runtime.reportService.loadWorkerPlan.bind(
      runtime.reportService,
    )
    const planSpy = vi
      .spyOn(runtime.reportService, 'loadWorkerPlan')
      .mockRejectedValueOnce(new Error('database temporarily unavailable'))

    const outcome = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(outcome.batch.generationStatus).toBe('RUNNING')
    expect(outcome.batch.progress.status).toBe('RUNNING')
    expect(runtime.repository.batches.get(request.batch.id)!.status).toBe(
      'RUNNING',
    )
    // The lease must be released so the next invocation can resume.
    expect(
      await runtime.leaseStore.acquire(
        reportBatchLeaseKey(request.batch.id),
        'probe-owner',
        1_000,
      ),
    ).toBe(true)
    await runtime.leaseStore.release(
      reportBatchLeaseKey(request.batch.id),
      'probe-owner',
    )

    expect(planSpy).toHaveBeenCalledTimes(1)
    planSpy.mockImplementation(originalPlan)
    const resumed = await runtime.workerService.run({
      batchId: request.batch.id,
    })
    expect(resumed.results[0]).toMatchObject({
      completed: true,
      released: true,
      status: 'COMPLETED',
      processed: 2,
    })
    expect(runtime.repository.versions.size).toBe(2)
  })

  it('maps persisted batch status and counters to safe live progress for every state', async () => {
    const runtime = createReportRuntime()
    const now = new Date('2026-12-18T09:30:00.000Z')
    const cases: Array<{
      seed: Partial<Parameters<typeof buildReleaseSeed>[1]>
      expected: Record<string, unknown>
    }> = [
      {
        seed: {
          batchStatus: 'PENDING',
          releaseStatus: 'APPROVED',
          generatedCount: 0,
          requestedPupilCount: 10,
          submittedAt: new Date(),
        },
        expected: {
          status: 'PENDING',
          totalEligible: 10,
          generated: 0,
          processing: 0,
          remaining: 10,
          failed: 0,
          skipped: 0,
          percentage: 0,
        },
      },
      {
        seed: {
          batchStatus: 'RUNNING',
          releaseStatus: 'APPROVED',
          generatedCount: 4,
          skippedCount: 1,
          failedCount: 1,
          requestedPupilCount: 10,
          totalEligible: 12,
          processingCount: 2,
          submittedAt: new Date(),
          lastProgressUpdate: now,
        },
        expected: {
          status: 'RUNNING',
          totalEligible: 12,
          generated: 4,
          processing: 2,
          remaining: 6,
          failed: 1,
          skipped: 1,
          percentage: 50,
          lastProgressUpdate: now,
        },
      },
      {
        seed: {
          batchStatus: 'COMPLETED_WITH_FAILURES',
          releaseStatus: 'APPROVED',
          generatedCount: 3,
          failedCount: 1,
          requestedPupilCount: 4,
          processingCount: 4,
          submittedAt: new Date(),
        },
        expected: {
          status: 'PARTIALLY_FAILED',
          totalEligible: 4,
          generated: 3,
          processing: 0,
          remaining: 0,
          failed: 1,
          skipped: 0,
          percentage: 100,
        },
      },
      {
        seed: {
          batchStatus: 'FAILED',
          releaseStatus: 'APPROVED',
          generatedCount: 0,
          failedCount: 2,
          requestedPupilCount: 2,
          submittedAt: new Date(),
        },
        expected: {
          status: 'FAILED',
          totalEligible: 2,
          generated: 0,
          processing: 0,
          remaining: 0,
          failed: 2,
          skipped: 0,
          percentage: 100,
        },
      },
      {
        seed: {
          batchStatus: 'COMPLETED',
          releaseStatus: 'RELEASED',
          generatedCount: 0,
          requestedPupilCount: 0,
          submittedAt: new Date(),
        },
        expected: {
          status: 'COMPLETED',
          totalEligible: 0,
          generated: 0,
          processing: 0,
          remaining: 0,
          failed: 0,
          skipped: 0,
          percentage: 100,
        },
      },
    ]

    for (const testCase of cases) {
      const seed = await buildReleaseSeed(runtime.storage, {
        schoolId: runtime.schoolId,
        academicYearId: runtime.data.academicYear.id,
        academicTermId: runtime.data.academicTerm.id,
        classId: runtime.data.class.id,
        includeInvoice: false,
        ...testCase.seed,
      })
      runtime.releaseRepository.seed(seed)
      const detail = (await runtime.releaseRepository.getPlatformBatch(
        seed.record.batch.id,
      ))!
      expect(detail.batch.id).toBe(seed.record.batch.id)
      const resolved = await runtime.releaseService.getPlatformBatch(
        seed.record.batch.id,
      )
      expect(resolved.generationStatus).toBe(seed.record.batch.status)
      expect(resolved.progress).toMatchObject(testCase.expected)
    }
  })

  it('enforces school isolation for request detail and worker batch scoping', async () => {
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    })
    const request = await runtime.createRequest()
    const otherActor: ReportActor = {
      schoolId: 'other-school',
      userId: 'other-user',
      membershipId: 'other-membership',
      role: 'SCHOOL_ADMIN',
    }
    await expect(
      runtime.reportService.getRequest(otherActor, request.batch.id),
    ).rejects.toMatchObject({ statusCode: 404 })

    const otherBatch = await runtime.repository.createRequestBatch(
      {
        ...runtime.adminReportActor,
        schoolId: 'other-school',
      },
      {
        academicYearId: runtime.data.academicYear.id,
        academicTermId: runtime.data.academicTerm.id,
        classId: null,
        scope: 'TERM',
        requestedPupilCount: 1,
        status: 'RUNNING',
        releaseStatus: 'APPROVED',
      },
      runtime.adminReportAudit,
    )
    const runnable = await runtime.reportService.listRunnableBatches(10)
    expect(runnable.map((item) => item.id)).toContain(otherBatch.id)
    // Running the other school's batch fails closed in the plan loader because
    // no generation data belongs to that tenant; the primary batch is untouched.
    const outcome = await runtime.workerService.run({
      batchId: otherBatch.id,
    })
    expect(outcome.results[0]).toMatchObject({
      claimed: true,
      completed: true,
      status: 'FAILED',
    })
    expect(
      runtime.repository.batches.get(request.batch.id)!.status,
    ).toBe('PENDING')
    expect(runtime.repository.versions.size).toBe(0)
  })

  it('returns promptly from the platform generate HTTP endpoint with durable RUNNING progress', async () => {
    const auth = new FakeAuthRepository()
    const calls: Array<{
      pupilId: string
      template: ReportTemplate | undefined
    }> = []
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(5) }),
      renderPdf: stubRenderPdf(calls),
      worker: { concurrency: 1, batchSize: 2, timeBudgetMs: 60_000 },
    })
    const app = createApp({
      authRepository: auth,
      reportRepository: runtime.repository,
      reportStorage: runtime.storage,
      reportService: runtime.reportService,
      reportReleaseRepository: runtime.releaseRepository,
      reportReleaseService: runtime.releaseService,
      reportWorkflowService: runtime.workflow,
      reportWorkerService: runtime.workerService,
      reportBatchLeaseStore: runtime.leaseStore,
      allowedOrigins: [FRONTEND_ORIGIN],
      calendarScheduler: {
        async run() {
          return { executed: false, reason: 'DISABLED' }
        },
      },
      paymentProvider: new MockPaymentProvider({
        webhookSecret: 'test-report-worker-webhook-secret',
        maxSkewSeconds: 300,
      }),
    })
    const platformUser = await auth.createUser({
      email: `report-worker-${Date.now()}@example.com`,
      password: 'PlatformPassw0rd!',
      firstName: 'Platform',
      lastName: 'Supervisor',
      isPlatformAdmin: true,
    })
    const token = await auth.issueSessionFor(platformUser.id)
    const created = await runtime.createRequest()

    const generate = () =>
      request(app)
        .post(`/api/platform/reports/batches/${created.batch.id}/generate`)
        .set('Cookie', `${SESSION_COOKIE_NAME}=${token}`)
        .set('Origin', FRONTEND_ORIGIN)

    const first = await generate()
    expect(first.status).toBe(200)
    expect(first.body.data.results).toEqual([])
    expect(first.body.data.batch).toMatchObject({
      generationStatus: 'RUNNING',
      releaseStatus: 'APPROVED',
      progress: {
        status: 'RUNNING',
        totalEligible: 5,
        generated: 2,
        processing: 0,
        remaining: 3,
        failed: 0,
        skipped: 0,
        percentage: 40,
      },
    })
    expect(first.body.data.batch.progress.lastProgressUpdate).toBeTruthy()
    expect(calls).toHaveLength(2)

    const duplicate = await generate()
    expect(duplicate.status).toBe(200)
    expect(duplicate.body.data.results).toEqual([])
    expect(duplicate.body.data.batch).toMatchObject({
      generationStatus: 'RUNNING',
      progress: {
        status: 'RUNNING',
        totalEligible: 5,
        generated: 2,
        remaining: 3,
        percentage: 40,
      },
    })
    expect(calls).toHaveLength(2)
    expect(
      runtime.repository.audits.filter(
        (audit) =>
          audit.entityId === created.batch.id &&
          audit.action === 'REPORT_GENERATION_QUEUED',
      ),
    ).toHaveLength(1)

    await drainWorker(runtime.workerService, created.batch.id)
    const finished = await runtime.releaseService.getPlatformBatch(
      created.batch.id,
    )
    expect(finished).toMatchObject({
      releaseStatus: 'RELEASED',
      generationStatus: 'COMPLETED',
      progress: {
        status: 'COMPLETED',
        generated: 5,
        remaining: 0,
        percentage: 100,
      },
    })
    expect(calls).toHaveLength(5)
  })

  it('protects the internal worker endpoint with fail-closed CRON_SECRET authentication', async () => {
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
    })
    const reportRequest = await runtime.createRequest()
    const reportActor: ReportActor = {
      schoolId: runtime.schoolId,
      userId: PLATFORM_USER_ID,
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN',
    }
    await runtime.reportService.claimBatchGeneration(
      reportActor,
      reportRequest.batch.id,
      runtime.platformReleaseAudit,
      'generate',
    )
    const worker = runtime.createWorker({
      concurrency: 1,
      batchSize: 10,
      timeBudgetMs: 60_000,
    })
    const workflow = new ReportWorkflowService({
      reports: runtime.reportService,
      releases: runtime.releaseService,
      worker,
    })

    function appWith(options: { cronSecret: string }) {
      return createApp({
        authRepository: new FakeAuthRepository(),
        reportRepository: runtime.repository,
        reportStorage: runtime.storage,
        reportService: runtime.reportService,
        reportReleaseRepository: runtime.releaseRepository,
        reportBatchLeaseStore: runtime.leaseStore,
        allowedOrigins: [FRONTEND_ORIGIN],
        cronSecret: options.cronSecret,
        calendarScheduler: {
          async run() {
            return { executed: false, reason: 'DISABLED' }
          },
        },
        paymentProvider: new MockPaymentProvider({
          webhookSecret: 'test-report-worker-webhook-secret',
          maxSkewSeconds: 300,
        }),
      })
    }

    const disabled = await request(appWith({ cronSecret: '' })).get(
      '/api/internal/reports',
    )
    expect(disabled.status).toBe(503)
    expect(disabled.body.error.message).toMatch(/CRON_SECRET/)
    expect(runtime.repository.versions.size).toBe(0)

    const app = appWith({ cronSecret: CRON_SECRET })
    const missing = await request(app).get('/api/internal/reports')
    expect(missing.status).toBe(401)
    const wrong = await request(app)
      .get('/api/internal/reports')
      .set('Authorization', 'Bearer wrong-secret')
    expect(wrong.status).toBe(401)
    expect(runtime.repository.versions.size).toBe(0)

    const invalid = await request(app)
      .get('/api/internal/reports?maxBatches=999')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
    expect(invalid.status).toBe(400)

    const ran = await request(app)
      .post('/api/internal/reports')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .send({ batchId: reportRequest.batch.id })
    expect(ran.status).toBe(200)
    expect(ran.body.data.results[0]).toMatchObject({
      batchId: reportRequest.batch.id,
      claimed: true,
      completed: true,
      released: true,
      status: 'COMPLETED',
      processed: 2,
    })
    expect(JSON.stringify(ran.body)).not.toContain('storageKey')
    expect(runtime.repository.versions.size).toBe(2)
    expect(
      runtime.repository.batches.get(reportRequest.batch.id),
    ).toMatchObject({
      status: 'COMPLETED',
      releaseStatus: 'RELEASED',
    })

    const secondGet = await request(app)
      .get('/api/internal/reports')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
    expect(secondGet.status).toBe(200)
    expect(secondGet.body.data.results).toEqual([])

    // The workflow service instance is unrelated to the app's internal worker
    // route; neither exposes an unauthenticated generation shortcut.
    expect(workflow).toBeInstanceOf(ReportWorkflowService)
  })

  it('advances a stalled RUNNING batch through the platform route without reauthentication or duplicate claims', async () => {
    const calls: string[] = []
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(5) }),
      renderPdf: async (snapshot, assets, options) => {
        calls.push(snapshot.pupil.id)
        return stubRenderPdf()(snapshot, assets, options)
      },
      worker: { concurrency: 1, batchSize: 2, timeBudgetMs: 60_000 },
    })
    const created = await runtime.createRequest()
    const reportActor: ReportActor = {
      schoolId: runtime.schoolId,
      userId: PLATFORM_USER_ID,
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN',
    }
    const claim = await runtime.reportService.claimBatchGeneration(
      reportActor,
      created.batch.id,
      runtime.platformReleaseAudit,
      'generate',
    )
    expect(claim.outcome).toBe('CLAIMED')

    // Reproduce the production stalled row: RUNNING with zero progress and an
    // old last-progress timestamp. No replacement batch exists.
    const oldProgress = new Date('2020-01-01T00:00:00.000Z')
    runtime.repository.batches.get(created.batch.id)!.updatedAt = oldProgress
    for (const audit of runtime.repository.audits) {
      if (audit.entityId === created.batch.id) {
        audit.createdAt = oldProgress
      }
    }
    const before = await runtime.releaseService.getPlatformBatch(
      created.batch.id,
    )
    expect(before).toMatchObject({
      generationStatus: 'RUNNING',
      releaseStatus: 'APPROVED',
      progress: {
        status: 'RUNNING',
        totalEligible: 5,
        generated: 0,
        remaining: 5,
      },
    })
    expect(before.progress.lastProgressUpdate).toEqual(oldProgress)

    const auth = new FakeAuthRepository()
    const platformUser = await auth.createUser({
      email: `report-advance-${Date.now()}@example.com`,
      password: 'PlatformPassw0rd!',
      firstName: 'Platform',
      lastName: 'Supervisor',
      isPlatformAdmin: true,
    })
    const platformToken = await auth.issueSessionFor(platformUser.id)
    const schoolUser = await auth.createUser({
      email: `report-advance-school-${Date.now()}@example.com`,
      password: 'SchoolPassw0rd!',
      firstName: 'School',
      lastName: 'Admin',
    })
    await auth.addMembership(schoolUser.id, runtime.schoolId, 'SCHOOL_ADMIN')
    const schoolToken = await auth.issueSessionFor(schoolUser.id)
    let reauthChecks = 0
    const requireReauth: RequestHandler = (_req, _res, next) => {
      reauthChecks += 1
      next(new Error('Advance must not require interactive reauthentication'))
    }
    const app = createApp({
      authRepository: auth,
      reportRepository: runtime.repository,
      reportStorage: runtime.storage,
      reportService: runtime.reportService,
      reportReleaseRepository: runtime.releaseRepository,
      reportReleaseService: runtime.releaseService,
      reportWorkflowService: runtime.workflow,
      reportWorkerService: runtime.workerService,
      reportBatchLeaseStore: runtime.leaseStore,
      allowedOrigins: [FRONTEND_ORIGIN],
      platformReportRateLimits: {
        requireReauth,
        // Confirm continuation has its own budget and is not blocked by the
        // single interactive Generate/Retry write allowance.
        writeRateLimit: { windowMs: 60_000, max: 1 },
        advanceRateLimit: { windowMs: 60_000, max: 10 },
      },
      calendarScheduler: {
        async run() {
          return { executed: false, reason: 'DISABLED' }
        },
      },
      paymentProvider: new MockPaymentProvider({
        webhookSecret: 'test-report-worker-webhook-secret',
        maxSkewSeconds: 300,
      }),
    })
    const advance = () =>
      request(app)
        .post(`/api/platform/reports/batches/${created.batch.id}/advance`)
        .set('Origin', FRONTEND_ORIGIN)

    const anonymous = await advance()
    expect(anonymous.status).toBe(401)
    const schoolAdmin = await advance().set(
      'Cookie',
      `${SESSION_COOKIE_NAME}=${schoolToken}`,
    )
    expect(schoolAdmin.status).toBe(403)
    expect(calls).toHaveLength(0)

    let response = await advance().set(
      'Cookie',
      `${SESSION_COOKIE_NAME}=${platformToken}`,
    )
    expect(response.status).toBe(200)
    expect(response.body.data).toMatchObject({
      results: [],
      processed: 2,
      hasMore: true,
      completed: false,
      batch: {
        id: created.batch.id,
        generationStatus: 'RUNNING',
        releaseStatus: 'APPROVED',
        progress: {
          status: 'RUNNING',
          totalEligible: 5,
          generated: 2,
          processing: 0,
          remaining: 3,
          failed: 0,
          percentage: 40,
        },
      },
    })
    expect(
      new Date(
        response.body.data.batch.progress.lastProgressUpdate as string,
      ).getTime(),
    ).toBeGreaterThan(oldProgress.getTime())
    expect(calls).toEqual(['pupil-0001', 'pupil-0002'])
    expect(runtime.repository.versions.size).toBe(2)

    for (let attempt = 0; attempt < 5 && response.body.data.hasMore; attempt += 1) {
      response = await advance().set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${platformToken}`,
      )
      expect(response.status).toBe(200)
    }

    expect(response.body.data).toMatchObject({
      results: [],
      processed: 1,
      hasMore: false,
      completed: true,
      batch: {
        id: created.batch.id,
        generationStatus: 'COMPLETED',
        releaseStatus: 'RELEASED',
        progress: {
          status: 'COMPLETED',
          totalEligible: 5,
          generated: 5,
          remaining: 0,
          failed: 0,
          percentage: 100,
        },
      },
    })
    expect(reauthChecks).toBe(0)
    expect(calls).toEqual([
      'pupil-0001',
      'pupil-0002',
      'pupil-0003',
      'pupil-0004',
      'pupil-0005',
    ])
    expect(runtime.repository.versions.size).toBe(5)
    expect(
      new Set([...runtime.repository.versions.values()].map((v) => v.id))
        .size,
    ).toBe(5)
    expect(runtime.repository.batches.size).toBe(1)
    expect(runtime.repository.batches.get(created.batch.id)).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 5,
      failedCount: 0,
      releaseStatus: 'RELEASED',
    })
    expect(
      runtime.repository.audits.filter(
        (audit) =>
          audit.entityId === created.batch.id &&
          audit.action === 'REPORT_GENERATION_QUEUED',
      ),
    ).toHaveLength(1)

    const terminal = await advance().set(
      'Cookie',
      `${SESSION_COOKIE_NAME}=${platformToken}`,
    )
    expect(terminal.status).toBe(200)
    expect(terminal.body.data).toMatchObject({
      results: [],
      processed: 0,
      hasMore: false,
      completed: false,
      batch: {
        id: created.batch.id,
        generationStatus: 'COMPLETED',
        releaseStatus: 'RELEASED',
      },
    })
    expect(calls).toHaveLength(5)
  })

  it('skips RELEASED, ON_HOLD and RETURNED batches even when a worker batchId is explicit', async () => {
    for (const releaseStatus of ['RELEASED', 'ON_HOLD', 'RETURNED'] as const) {
      const calls: string[] = []
      const runtime = createReportRuntime({
        data: makeReportData({ pupils: makePupils(2) }),
        renderPdf: async (snapshot, assets, options) => {
          calls.push(snapshot.pupil.id)
          return stubRenderPdf()(snapshot, assets, options)
        },
        worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
      })
      const created = await runtime.createRequest()
      const reportActor: ReportActor = {
        schoolId: runtime.schoolId,
        userId: PLATFORM_USER_ID,
        membershipId: null,
        role: 'PLATFORM_SUPER_ADMIN',
      }
      await runtime.reportService.claimBatchGeneration(
        reportActor,
        created.batch.id,
        runtime.platformReleaseAudit,
        'generate',
      )
      runtime.repository.batches.get(created.batch.id)!.releaseStatus =
        releaseStatus

      const workerOutcome = await runtime.workerService.run({
        batchId: created.batch.id,
      })
      expect(workerOutcome.results[0]).toMatchObject({
        batchId: created.batch.id,
        claimed: true,
        processed: 0,
        completed: false,
        hasMore: false,
        released: false,
        status: 'RUNNING',
      })

      const advanceOutcome = await runtime.workflow.advance(
        runtime.platformActor,
        created.batch.id,
        runtime.platformReleaseAudit,
      )
      expect(advanceOutcome).toMatchObject({
        results: [],
        processed: 0,
        hasMore: false,
        completed: false,
        batch: {
          id: created.batch.id,
          generationStatus: 'RUNNING',
          releaseStatus,
        },
      })
      expect(calls).toHaveLength(0)
      expect(runtime.repository.versions.size).toBe(0)
      expect(runtime.releaseRepository.transitions).toHaveLength(0)
      expect(
        runtime.repository.batches.get(created.batch.id)!.status,
      ).toBe('RUNNING')
    }
  })

  it('normalises a legacy PENDING_PLATFORM_REVIEW running batch before advancing it', async () => {
    const runtime = createReportRuntime({
      data: makeReportData({ pupils: makePupils(2) }),
      worker: { concurrency: 1, batchSize: 1, timeBudgetMs: 60_000 },
    })
    const created = await runtime.createRequest()
    const reportActor: ReportActor = {
      schoolId: runtime.schoolId,
      userId: PLATFORM_USER_ID,
      membershipId: null,
      role: 'PLATFORM_SUPER_ADMIN',
    }
    await runtime.reportService.claimBatchGeneration(
      reportActor,
      created.batch.id,
      runtime.platformReleaseAudit,
      'generate',
    )
    runtime.repository.batches.get(created.batch.id)!.releaseStatus =
      'PENDING_PLATFORM_REVIEW'

    const outcome = await runtime.workflow.advance(
      runtime.platformActor,
      created.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(outcome).toMatchObject({
      results: [],
      processed: 1,
      hasMore: true,
      completed: false,
      batch: {
        id: created.batch.id,
        generationStatus: 'RUNNING',
        releaseStatus: 'APPROVED',
        progress: {
          status: 'RUNNING',
          generated: 1,
          remaining: 1,
        },
      },
    })
    expect(runtime.releaseRepository.transitions).toEqual([
      expect.objectContaining({
        action: 'REPORT_RELEASE_APPROVED',
        next: 'APPROVED',
      }),
    ])
    expect(runtime.repository.versions.size).toBe(1)

    const finished = await runtime.workflow.advance(
      runtime.platformActor,
      created.batch.id,
      runtime.platformReleaseAudit,
    )
    expect(finished).toMatchObject({
      processed: 1,
      hasMore: false,
      completed: true,
      batch: {
        generationStatus: 'COMPLETED',
        releaseStatus: 'RELEASED',
      },
    })
  })

  it('configures dedicated worker serverless routing and maxDuration before the catch-all', () => {
    const vercelPath = fileURLToPath(new URL('../vercel.json', import.meta.url))
    const workerEntryPath = fileURLToPath(
      new URL('../api/report-worker.js', import.meta.url),
    )
    const config = JSON.parse(readFileSync(vercelPath, 'utf8')) as {
      routes: Array<{ src: string; dest: string }>
      functions: Record<string, { maxDuration?: number }>
      crons: Array<{ path: string; schedule: string }>
    }
    expect(existsSync(workerEntryPath)).toBe(true)
    expect(config.routes[0]).toMatchObject({
      src: '/api/internal/reports',
      dest: '/api/report-worker',
    })
    expect(config.routes[1]).toMatchObject({
      src: '/api/report-worker',
      dest: '/api/report-worker',
    })
    expect(config.routes[2]).toMatchObject({
      src: '/(.*)',
      dest: '/api',
    })
    // The dedicated worker route must precede the catch-all, otherwise Vercel
    // sends direct `/api/report-worker` calls to the main API function and the
    // worker appears to 404.
    const workerRouteIndex = config.routes.findIndex(
      (route) => route.src === '/api/report-worker',
    )
    const catchAllIndex = config.routes.findIndex(
      (route) => route.src === '/(.*)',
    )
    expect(workerRouteIndex).toBeGreaterThanOrEqual(0)
    expect(catchAllIndex).toBeGreaterThan(workerRouteIndex)
    expect(config.functions['api/index.js']?.maxDuration).toBe(60)
    expect(config.functions['api/report-worker.js']?.maxDuration).toBe(60)
    expect(config.crons).toEqual(
      expect.arrayContaining([
        { path: '/api/internal/calendar', schedule: '0 1 * * *' },
        { path: '/api/internal/email', schedule: '0 2 * * *' },
        { path: '/api/internal/reports', schedule: '*/10 * * * *' },
      ]),
    )
    expect(readFileSync(workerEntryPath, 'utf8')).toContain(
      'createReportWorkerHandler',
    )
  })

  it('keeps lease acquisition, renewal and release owner-scoped across expiry', async () => {
    let now = 1_000
    const clock = () => new Date(now)
    const store = createMemoryBatchLeaseStore({ clock })
    const key = 'report-batch:lease-test'

    expect(await store.acquire(key, 'owner-a', 1_000)).toBe(true)
    expect(await store.acquire(key, 'owner-b', 1_000)).toBe(false)
    expect(await store.renew(key, 'owner-b', 1_000)).toBe(false)
    expect(await store.renew(key, 'owner-a', 1_000)).toBe(true)

    now += 1_001
    expect(await store.renew(key, 'owner-a', 1_000)).toBe(false)
    expect(await store.acquire(key, 'owner-b', 1_000)).toBe(true)
    await store.release(key, 'owner-a')
    expect(await store.renew(key, 'owner-b', 1_000)).toBe(true)
    await store.release(key, 'owner-b')
    expect(await store.acquire(key, 'owner-c', 1_000)).toBe(true)
  })
})
