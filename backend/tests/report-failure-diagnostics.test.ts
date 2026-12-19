import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  INVALID_DATA_CODES,
  TOLERANT_MISSING_INPUT_CODES,
  failureDiagnosticFor,
  guidanceForFailureCode,
  isMissingInputFailureCode,
  isRetryableFailureCode,
} from '../src/reports/failure-diagnostics.js'
import type {
  ReportActor,
  ReportAuditContext,
} from '../src/reports/repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import { makeReportData } from './helpers/report-fixtures.js'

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

function migrationSource(): string {
  return readFileSync(
    fileURLToPath(
      new URL(
        '../prisma/migrations/20261219120000_report_failure_diagnostics/migration.sql',
        import.meta.url,
      ),
    ),
    'utf8',
  )
}

function schemaSource(): string {
  return readFileSync(
    fileURLToPath(new URL('../prisma/schema.prisma', import.meta.url)),
    'utf8',
  )
}

describe('report failure diagnostics classification', () => {
  it('classifies legacy missing-input codes as retryable placeholders', () => {
    for (const code of TOLERANT_MISSING_INPUT_CODES) {
      expect(failureDiagnosticFor(code)).toMatchObject({
        category: 'MISSING_INPUT',
        retryable: true,
        missingInput: true,
      })
      expect(isRetryableFailureCode(code)).toBe(true)
      expect(isMissingInputFailureCode(code)).toBe(true)
      expect(guidanceForFailureCode(code)).not.toMatch(/^Report generation failed$/i)
    }
  })

  it('classifies corrupt/invalid data as non-retryable correction work', () => {
    for (const code of INVALID_DATA_CODES) {
      expect(failureDiagnosticFor(code)).toMatchObject({
        category: 'INVALID_DATA',
        retryable: false,
        missingInput: false,
      })
      expect(isRetryableFailureCode(code)).toBe(false)
      expect(isMissingInputFailureCode(code)).toBe(false)
      expect(guidanceForFailureCode(code)).toMatch(/correct|accept|standardise/i)
    }
  })

  it('keeps GENERATION_FAILED retryable infrastructure at the actual failing stage', () => {
    for (const stage of [
      'DATA_RETRIEVAL',
      'CALCULATION',
      'PDF_GENERATION',
      'STORAGE',
      'PERSISTENCE',
    ] as const) {
      const diagnostic = failureDiagnosticFor('GENERATION_FAILED', stage)

      expect(diagnostic).toMatchObject({
        stage,
        category: 'INFRASTRUCTURE',
        retryable: true,
        missingInput: false,
      })
      expect(diagnostic.guidance).toMatch(/Retry Failed Reports/i)
    }

    // Legacy rows without an explicit phase stay on the historical stage.
    expect(failureDiagnosticFor('GENERATION_FAILED').stage).toBe('GENERATION')
  })

  it('treats unknown legacy codes as invalid data needing correction', () => {
    expect(failureDiagnosticFor('LEGACY_UNKNOWN_CODE')).toMatchObject({
      stage: 'VALIDATION',
      category: 'INVALID_DATA',
      retryable: false,
      missingInput: false,
    })
  })
})

describe('report failure diagnostics migration compatibility', () => {
  it('extends ReportGenerationFailure additively with diagnostics and soft-clear indexes', () => {
    const migration = migrationSource()

    for (const column of [
      '"stage"',
      '"category"',
      '"retryable"',
      '"missingInput"',
      '"attemptCount"',
      '"lastAttemptAt"',
      '"pupilName"',
      '"clearedAt"',
    ]) {
      expect(migration).toContain(column)
    }

    expect(migration).toMatch(/ADD COLUMN "retryable" BOOLEAN NOT NULL DEFAULT false/)
    expect(migration).toMatch(/ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 1/)
    expect(migration).toContain(
      'CREATE INDEX "ReportGenerationFailure_batchId_clearedAt_idx"',
    )
    expect(migration).toContain(
      'CREATE INDEX "ReportGenerationFailure_batchId_pupilId_clearedAt_idx"',
    )
    // Legacy rows are backfilled in place so historical failures become visible
    // and retryable without recreating batches or deleting records.
    expect(migration).toMatch(
      /UPDATE "ReportGenerationFailure"[\s\S]*?"category" = 'MISSING_INPUT'/,
    )
    expect(migration).toMatch(
      /UPDATE "ReportGenerationFailure"[\s\S]*?"category" = 'INFRASTRUCTURE'/,
    )
    expect(migration).toMatch(
      /UPDATE "ReportGenerationFailure"[\s\S]*?"category" = 'INVALID_DATA'/,
    )
    expect(migration).toMatch(
      /UPDATE "ReportGenerationFailure"[\s\S]*?"lastAttemptAt" = "createdAt"/,
    )
    expect(migration).not.toMatch(/\b(DROP|DELETE|TRUNCATE)\b/i)
  })

  it('declares the matching additive Prisma fields and indexes', () => {
    const schema = schemaSource()
    const model = schema.slice(
      schema.indexOf('model ReportGenerationFailure {'),
      schema.indexOf('}', schema.indexOf('model ReportGenerationFailure {')) + 1,
    )

    for (const field of [
      'stage',
      'category',
      'retryable',
      'missingInput',
      'attemptCount',
      'lastAttemptAt',
      'pupilName',
      'clearedAt',
    ]) {
      expect(model).toMatch(new RegExp(`\\b${field}\\b`))
    }

    expect(model).toContain('@@index([batchId, clearedAt])')
    expect(model).toContain('@@index([batchId, pupilId, clearedAt])')
  })
})

describe('report failure repository diagnostics and retries', () => {
  it('persists rich diagnostics, increments attempts on reactivation, and soft-clears', async () => {
    const data = makeReportData()
    const repository = new FakeReportRepository([data])
    const batch = await repository.createBatch(
      admin,
      {
        academicYearId: data.academicYear.id,
        academicTermId: data.academicTerm.id,
        classId: data.class.id,
        scope: 'CLASS',
        requestedPupilCount: 3,
      },
      audit,
    )

    const missing = await repository.recordFailure(admin, {
      batchId: batch.id,
      academicYearId: data.academicYear.id,
      academicTermId: data.academicTerm.id,
      classId: data.class.id,
      pupilId: 'pupil-ada',
      pupilName: 'Ada Mensah Akosua',
      code: 'ATTENDANCE_MISSING',
      message: 'Attendance was missing.',
      stage: 'VALIDATION',
    })

    expect(missing).toMatchObject({
      pupilId: 'pupil-ada',
      pupilName: 'Ada Mensah Akosua',
      code: 'ATTENDANCE_MISSING',
      stage: 'VALIDATION',
      category: 'MISSING_INPUT',
      retryable: true,
      missingInput: true,
      attemptCount: 1,
      clearedAt: null,
    })
    expect(missing.lastAttemptAt).toBeInstanceOf(Date)

    const storageFailure = await repository.recordFailure(admin, {
      batchId: batch.id,
      academicYearId: data.academicYear.id,
      academicTermId: data.academicTerm.id,
      classId: data.class.id,
      pupilId: 'pupil-kojo',
      pupilName: 'Kojo Boateng',
      code: 'GENERATION_FAILED',
      message: 'Uploaded report PDF checksum verification failed in private storage',
      stage: 'STORAGE',
    })

    expect(storageFailure).toMatchObject({
      pupilId: 'pupil-kojo',
      stage: 'STORAGE',
      category: 'INFRASTRUCTURE',
      retryable: true,
      missingInput: false,
      attemptCount: 1,
    })

    await repository.deleteFailures(admin, batch.id, ['pupil-ada'])
    expect(missing.clearedAt).toBeInstanceOf(Date)

    const activeAfterClear = await repository.getBatch(admin, batch.id)
    expect(activeAfterClear?.failures.map((item) => item.pupilId)).toEqual([
      'pupil-kojo',
    ])
    expect(activeAfterClear?.failures[0]).toMatchObject({
      stage: 'STORAGE',
      category: 'INFRASTRUCTURE',
      retryable: true,
    })

    const firstAttemptAt = missing.lastAttemptAt!.getTime()
    const reactivated = await repository.recordFailure(admin, {
      batchId: batch.id,
      academicYearId: data.academicYear.id,
      academicTermId: data.academicTerm.id,
      classId: data.class.id,
      pupilId: 'pupil-ada',
      pupilName: 'Ada Mensah Akosua',
      code: 'SCORE_INVALID',
      message: 'A stored accepted score is not a valid number.',
      stage: 'VALIDATION',
    })

    expect(reactivated.id).toBe(missing.id)
    expect(reactivated).toMatchObject({
      code: 'SCORE_INVALID',
      category: 'INVALID_DATA',
      retryable: false,
      missingInput: false,
      attemptCount: 2,
      clearedAt: null,
    })
    expect(reactivated.lastAttemptAt!.getTime()).toBeGreaterThanOrEqual(
      firstAttemptAt,
    )

    const detail = await repository.getBatch(admin, batch.id)
    expect(detail?.failures).toHaveLength(2)
  })

  it('clears only the targeted pupil on individual retry and rejects unknown pupils', async () => {
    const data = makeReportData()
    const repository = new FakeReportRepository([data])
    const batch = await repository.createBatch(
      admin,
      {
        academicYearId: data.academicYear.id,
        academicTermId: data.academicTerm.id,
        classId: data.class.id,
        scope: 'CLASS',
        requestedPupilCount: 3,
      },
      audit,
    )
    const storedBatch = repository.batches.get(batch.id)!
    storedBatch.status = 'COMPLETED_WITH_FAILURES'
    storedBatch.generatedCount = 1
    storedBatch.failedCount = 2

    for (const pupilId of ['pupil-ada', 'pupil-kojo']) {
      await repository.recordFailure(admin, {
        batchId: batch.id,
        academicYearId: data.academicYear.id,
        academicTermId: data.academicTerm.id,
        classId: data.class.id,
        pupilId,
        code: 'GENERATION_FAILED',
        message: 'Simulated storage outage',
        stage: 'STORAGE',
      })
    }

    const unknown = await repository
      .claimBatchGeneration(admin, batch.id, {
        mode: 'retry',
        audit,
        pupilIds: ['pupil-ghost'],
      })
      .catch((error: unknown) => error)

    expect(unknown).toMatchObject({
      statusCode: 404,
      message: 'The selected pupil has no active generation failure to retry.',
    })
    expect(
      repository.failures.filter(
        (failure) => failure.batchId === batch.id && failure.clearedAt === null,
      ),
    ).toHaveLength(2)
    expect(storedBatch.status).toBe('COMPLETED_WITH_FAILURES')

    const claim = await repository.claimBatchGeneration(admin, batch.id, {
      mode: 'retry',
      audit,
      pupilIds: ['pupil-ada'],
    })

    expect(claim.outcome).toBe('CLAIMED')
    expect(storedBatch).toMatchObject({
      status: 'RUNNING',
      generatedCount: 1,
      failedCount: 1,
    })

    const active = repository.failures.filter(
      (failure) => failure.batchId === batch.id && failure.clearedAt === null,
    )
    expect(active.map((failure) => failure.pupilId)).toEqual(['pupil-kojo'])

    const adaRow = repository.failures.find(
      (failure) =>
        failure.batchId === batch.id && failure.pupilId === 'pupil-ada',
    )!
    expect(adaRow.clearedAt).toBeInstanceOf(Date)
    expect(adaRow.attemptCount).toBe(1)

    // A full batch retry claims and clears every remaining active failure and
    // keeps the historical rows for attempt counts/audit.
    storedBatch.status = 'COMPLETED_WITH_FAILURES'
    storedBatch.failedCount = 1
    const fullClaim = await repository.claimBatchGeneration(admin, batch.id, {
      mode: 'retry',
      audit,
    })

    expect(fullClaim.outcome).toBe('CLAIMED')
    expect(storedBatch.failedCount).toBe(0)
    expect(
      repository.failures.filter(
        (failure) =>
          failure.batchId === batch.id && failure.clearedAt === null,
      ),
    ).toHaveLength(0)
    expect(
      repository.failures.filter((failure) => failure.batchId === batch.id),
    ).toHaveLength(2)
  })
})
