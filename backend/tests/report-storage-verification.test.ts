import { describe, expect, it, vi } from 'vitest'
import type { ReportActor, ReportAuditContext } from '../src/reports/repository.js'
import { ReportService } from '../src/reports/service.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import { DEFAULT_PUPILS, makeReportData } from './helpers/report-fixtures.js'
import { createReportRuntime } from './helpers/report-runtime-harness.js'

type StatMode =
  | 'normal'
  | 'missing'
  | 'size-mismatch'
  | 'checksum-mismatch'
  | 'null-checksum'

class VerificationStorage extends MemoryStorageAdapter {
  readonly puts: string[] = []
  readonly gets: string[] = []
  readonly deletes: string[] = []
  statMode: StatMode = 'normal'
  corruptReadBytes = false

  override async putObject(
    key: string,
    data: Buffer,
    contentType: string,
  ) {
    this.puts.push(key)
    return super.putObject(key, data, contentType)
  }

  override async getObject(key: string, options?: { signal?: AbortSignal; timeoutMs?: number }) {
    this.gets.push(key)
    const stored = await super.getObject(key, options)

    if (stored && this.corruptReadBytes) {
      const corrupted = Buffer.from(stored)
      corrupted[0] = (corrupted[0] ?? 0) ^ 0xff
      return corrupted
    }

    return stored
  }

  override async statObject(key: string, options?: { signal?: AbortSignal; timeoutMs?: number }) {
    const stat = await super.statObject(key, options)

    if (!stat) return null
    if (this.statMode === 'missing') return null
    if (this.statMode === 'size-mismatch') {
      return { ...stat, byteSize: stat.byteSize + 1 }
    }
    if (this.statMode === 'checksum-mismatch') {
      return { ...stat, checksum: 'f'.repeat(64) }
    }
    if (this.statMode === 'null-checksum') {
      return { ...stat, checksum: null }
    }

    return stat
  }

  override async deleteObject(key: string, options?: { timeoutMs?: number }) {
    this.deletes.push(key)
    return super.deleteObject(key, options)
  }
}

const admin: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-admin',
  membershipId: 'membership-admin',
  role: 'SCHOOL_ADMIN',
}

const audit: ReportAuditContext = {
  actorUserId: admin.userId,
  actorMembershipId: admin.membershipId,
  ipAddress: '127.0.0.1',
  userAgent: 'unit-test',
}

function singlePupilRuntime(storage: VerificationStorage) {
  return createReportRuntime({
    data: makeReportData({ pupils: [DEFAULT_PUPILS[0]!] }),
    storage,
    worker: { concurrency: 1, batchSize: 10, timeBudgetMs: 60_000 },
  })
}

describe('post-upload report PDF verification', () => {
  it('persists only after metadata verification succeeds', async () => {
    const storage = new VerificationStorage()
    const runtime = singlePupilRuntime(storage)
    const request = await runtime.createRequest()

    const outcome = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )

    expect(outcome.batch.generationStatus).toBe('COMPLETED')
    expect(outcome.batch.releaseStatus).toBe('RELEASED')
    expect(runtime.repository.versions.size).toBe(1)
    expect(runtime.repository.failures).toHaveLength(0)
    expect(storage.puts).toHaveLength(1)
    expect(storage.deletes).toHaveLength(0)
    expect(storage.has(storage.puts[0]!)).toBe(true)
    // Metadata verification had a checksum, so no full object download was
    // needed for verification (the only earlier reads were school assets).
    const pdfReads = storage.gets.filter((key) => key === storage.puts[0])
    expect(pdfReads).toHaveLength(0)
  })

  it('falls back to reading full bytes when storage cannot expose a checksum', async () => {
    const storage = new VerificationStorage()
    storage.statMode = 'null-checksum'
    const runtime = singlePupilRuntime(storage)
    const request = await runtime.createRequest()

    const outcome = await runtime.workflow.generate(
      runtime.platformActor,
      request.batch.id,
      runtime.platformReleaseAudit,
    )

    expect(outcome.batch.generationStatus).toBe('COMPLETED')
    expect(outcome.batch.releaseStatus).toBe('RELEASED')
    expect(runtime.repository.versions.size).toBe(1)
    expect(runtime.repository.failures).toHaveLength(0)
    expect(storage.gets.filter((key) => key === storage.puts[0])).toEqual([
      storage.puts[0],
    ])
    expect(storage.deletes).toHaveLength(0)
  })

  const failures: Array<{
    name: string
    configure: (storage: VerificationStorage) => void
    message: string
  }> = [
    {
      name: 'missing object after upload',
      configure: (storage) => {
        storage.statMode = 'missing'
      },
      message: 'could not be found in private storage during verification',
    },
    {
      name: 'size mismatch',
      configure: (storage) => {
        storage.statMode = 'size-mismatch'
      },
      message: 'size verification failed',
    },
    {
      name: 'checksum mismatch',
      configure: (storage) => {
        storage.statMode = 'checksum-mismatch'
      },
      message: 'checksum verification failed in private storage',
    },
    {
      name: 'full-read integrity failure when no checksum is exposed',
      configure: (storage) => {
        storage.statMode = 'null-checksum'
        storage.corruptReadBytes = true
      },
      message: 'integrity verification failed in private storage',
    },
  ]

  for (const scenario of failures) {
    it(`fails storage stage and removes the uploaded orphan on ${scenario.name}`, async () => {
      const storage = new VerificationStorage()
      scenario.configure(storage)
      const runtime = singlePupilRuntime(storage)
      const saveSpy = vi.spyOn(runtime.repository, 'saveGeneratedReport')
      const request = await runtime.createRequest()

      const outcome = await runtime.workflow.generate(
        runtime.platformActor,
        request.batch.id,
        runtime.platformReleaseAudit,
      )

      expect(outcome.batch.generationStatus).toBe('FAILED')
      expect(outcome.batch.releaseStatus).toBe('APPROVED')
      expect(runtime.repository.versions.size).toBe(0)
      expect(saveSpy).not.toHaveBeenCalled()
      expect(runtime.repository.failures).toHaveLength(1)

      const failure = runtime.repository.failures[0]!
      expect(failure).toMatchObject({
        pupilId: 'pupil-ada',
        pupilName: 'Ada Mensah Akosua',
        code: 'GENERATION_FAILED',
        stage: 'STORAGE',
        category: 'INFRASTRUCTURE',
        retryable: true,
        missingInput: false,
        attemptCount: 1,
        clearedAt: null,
      })
      expect(failure.message.toLowerCase()).toContain(scenario.message)
      expect(failure.message).not.toBe('Report generation failed')
      expect(failure.lastAttemptAt).toBeInstanceOf(Date)

      expect(storage.puts).toHaveLength(1)
      expect(storage.deletes).toEqual([storage.puts[0]])
      expect(storage.has(storage.puts[0]!)).toBe(false)
    })
  }

  it('removes the uploaded object when an idempotent save resolves to a duplicate version', async () => {
    const data = makeReportData({ pupils: [DEFAULT_PUPILS[0]!] })
    const storage = new VerificationStorage()
    const repository = new FakeReportRepository([data])
    const service = new ReportService({ repository, storage })
    const saveSpy = vi
      .spyOn(repository, 'saveGeneratedReport')
      .mockResolvedValue({
        id: 'existing-version-id',
        reportCardId: 'existing-card-id',
        batchId: 'existing-batch-id',
        releaseStatus: 'APPROVED',
        version: 1,
        checksum: 'checksum',
        byteSize: 10,
        pageCount: 1,
        generatedAt: new Date(),
        generatedByName: 'Test Administrator',
        snapshot: {},
      } as never)

    const result = await service.generate(
      admin,
      {
        academicYearId: data.academicYear.id,
        academicTermId: data.academicTerm.id,
        classId: data.class.id,
        scope: 'CLASS',
      },
      audit,
    )

    expect(result.batch).toMatchObject({
      status: 'COMPLETED',
      generatedCount: 1,
      failedCount: 0,
    })
    expect(result.results).toHaveLength(1)
    expect(result.results[0]).toMatchObject({
      pupilId: 'pupil-ada',
      status: 'GENERATED',
      version: 1,
      failureCode: null,
    })
    expect(saveSpy).toHaveBeenCalledTimes(1)
    expect(storage.puts).toHaveLength(1)
    expect(storage.deletes).toEqual([storage.puts[0]])
    expect(storage.has(storage.puts[0]!)).toBe(false)
    expect(repository.failures).toHaveLength(0)
  })
})
