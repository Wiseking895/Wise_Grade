import { describe, expect, it, vi } from 'vitest'
import { HttpError } from '../src/errors/http-error.js'
import { ReportService } from '../src/reports/service.js'
import { FOOTER_TEXT } from '../src/reports/display.js'
import { REPORT_DATE_ORDER_MESSAGE } from '../src/reports/report-dates.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import type { ReportActor } from '../src/reports/repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import { extractPdfText } from './helpers/pdf-text.js'
import { makeReportData } from './helpers/report-fixtures.js'

const admin: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-admin',
  membershipId: 'membership-admin',
  role: 'SCHOOL_ADMIN',
}

const classTeacher: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-teacher',
  membershipId: 'membership-teacher',
  role: 'CLASS_TEACHER',
}

const audit = {
  actorUserId: admin.userId,
  actorMembershipId: admin.membershipId,
  ipAddress: '127.0.0.1',
  userAgent: 'vitest',
}

const subjectTeacher: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-subject-teacher',
  membershipId: 'membership-subject-teacher',
  role: 'SUBJECT_TEACHER',
}

const platformReviewer: ReportActor = {
  schoolId: 'school-1',
  userId: 'user-platform',
  membershipId: null,
  role: 'PLATFORM_SUPER_ADMIN',
}

function setup(
  data = makeReportData(),
  storage: MemoryStorageAdapter = new MemoryStorageAdapter(),
) {
  const repository = new FakeReportRepository([data])
  const service = new ReportService({ repository, storage })
  return { data, repository, storage, service }
}

class FlakyStorage extends MemoryStorageAdapter {
  failFor: string | null = null

  override async putObject(
    key: string,
    data: Buffer,
    contentType: string,
  ) {
    if (this.failFor && key.includes(this.failFor)) {
      throw new Error('Simulated storage outage')
    }

    return super.putObject(key, data, contentType)
  }
}

describe('report service generation', () => {
  it('generates class-wide reports and stores private PDFs with versions', async () => {
    const { service, repository, storage } = setup()

    const result = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )

    expect(result.batch.status).toBe('COMPLETED')
    expect(result.batch.generatedCount).toBe(3)
    expect(result.batch.failedCount).toBe(0)
    expect(result.results.every((item) => item.status === 'GENERATED')).toBe(true)
    expect(repository.cards.size).toBe(3)
    expect(repository.versions.size).toBe(3)

    for (const version of repository.versions.values()) {
      const stored = await storage.getObject(version.storageKey)
      expect(stored).not.toBeNull()
      expect(stored!.subarray(0, 5).toString()).toBe('%PDF-')
      expect(version.snapshot).toMatchObject({
        draftLabel: 'INTERNAL DRAFT — NOT RELEASED',
      })
    }
  })

  it('is idempotent when results and inputs are unchanged', async () => {
    const { service, repository } = setup()
    const request = {
      academicYearId: 'year-1',
      academicTermId: 'term-1',
      classId: 'class-1',
      scope: 'CLASS' as const,
    }

    await service.generate(admin, request, audit)
    const second = await service.generate(admin, request, audit)

    expect(second.batch.status).toBe('COMPLETED')
    expect(second.batch.generatedCount).toBe(0)
    expect(second.batch.skippedCount).toBe(3)
    expect(second.results.every((item) => item.status === 'SKIPPED')).toBe(true)
    expect(repository.versions.size).toBe(3)
  })

  it('creates a new immutable version after authorized input changes', async () => {
    const { service, repository, data } = setup()
    const request = {
      academicYearId: 'year-1',
      academicTermId: 'term-1',
      classId: 'class-1',
      scope: 'CLASS' as const,
    }

    await service.generate(admin, request, audit)
    data.inputs[0]!.teacherRemarks = 'Updated authorized remark.'
    const second = await service.generate(admin, request, audit)

    expect(second.batch.generatedCount).toBe(1)
    expect(second.batch.skippedCount).toBe(2)
    expect(repository.versions.size).toBe(4)
    expect(
      [...repository.versions.values()].some(
        (version) =>
          (version.snapshot as { remarks: { teacher: string } }).remarks
            .teacher === 'Updated authorized remark.',
      ),
    ).toBe(true)
  })

  it('keeps older versions immutable and hides their snapshots from card reads', async () => {
    const { service, repository, data } = setup()
    const request = {
      academicYearId: 'year-1',
      academicTermId: 'term-1',
      classId: 'class-1',
      scope: 'CLASS' as const,
    }

    await service.generate(admin, request, audit)
    data.inputs[0]!.teacherRemarks = 'Second authorized remark.'
    await service.generate(admin, request, audit)

    const cardId = [...repository.cards.values()][0]!.id
    const detail = await service.getCard(admin, cardId)

    expect(detail.versions.map((version) => version.version)).toEqual([2, 1])
    for (const version of detail.versions) {
      expect(version).not.toHaveProperty('snapshot')
      expect(version).not.toHaveProperty('storageKey')
    }

    const stored = [...repository.versions.values()]
      .filter((version) => version.reportCardId === cardId)
      .sort((a, b) => a.version - b.version)
    expect(
      (stored[0]!.snapshot as { remarks: { teacher: string } }).remarks.teacher,
    ).toBe('A focused and consistent learner.')
    expect(
      (stored[1]!.snapshot as { remarks: { teacher: string } }).remarks.teacher,
    ).toBe('Second authorized remark.')
  })

  it('renders placeholder subjects for missing marks instead of failing or producing invented totals', async () => {
    const data = makeReportData()
    data.scores = data.scores.filter(
      (score) =>
        !(score.pupilId === 'pupil-esi' && score.subjectId === 'sub-science'),
    )
    const { service, repository } = setup(data)

    const result = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )

    expect(result.batch.status).toBe('COMPLETED')
    expect(result.batch.generatedCount).toBe(3)
    expect(result.batch.failedCount).toBe(0)
    expect(repository.failures).toHaveLength(0)
    expect(repository.cards.size).toBe(3)
    const esiVersion = [...repository.versions.values()].find(
      (version) =>
        [...repository.cards.values()].some(
          (card) =>
            card.id === version.reportCardId &&
            card.pupilId === 'pupil-esi',
        ),
    )!
    const snapshot = esiVersion.snapshot as {
      academic: {
        subjects: Array<{ subjectId: string; totalScore: string | null }>
        total: string | null
        aggregate: { display: string }
      }
    }
    expect(
      snapshot.academic.subjects.find(
        (subject) => subject.subjectId === 'sub-science',
      )?.totalScore,
    ).toBeNull()
    expect(snapshot.academic.total).toBeNull()
    expect(snapshot.academic.aggregate.display).toBe('N/A')
  })

  it('retries only pupils whose generation actually failed', async () => {
    const storage = new FlakyStorage()
    storage.failFor = 'pupil-esi'
    const { service, repository } = setup(makeReportData(), storage)

    const first = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )

    expect(first.batch.status).toBe('COMPLETED_WITH_FAILURES')
    expect(first.batch.generatedCount).toBe(2)
    expect(first.batch.failedCount).toBe(1)
    expect(repository.failures[0]!.code).toBe('GENERATION_FAILED')

    storage.failFor = null

    const retried = await service.retryBatch(admin, first.batch.id, audit)

    expect(retried).toHaveLength(1)
    expect(retried[0]!.batch.generatedCount).toBe(3)
    expect(retried[0]!.batch.failedCount).toBe(0)
    expect(retried[0]!.batch.status).toBe('COMPLETED')
    expect(retried[0]!.results).toHaveLength(1)
    expect(retried[0]!.results[0]!.pupilId).toBe('pupil-esi')
    expect(repository.failures).toHaveLength(1)
    expect(repository.failures[0]!.clearedAt).not.toBeNull()
    expect(repository.failures[0]!.attemptCount).toBe(1)
    expect(repository.cards.size).toBe(3)
  })

  it('tolerates missing scores as placeholders and reports no retryable failures remain', async () => {
    const data = makeReportData()
    data.scores = data.scores.filter(
      (score) =>
        !(score.pupilId === 'pupil-esi' && score.subjectId === 'sub-science'),
    )
    const { service, repository } = setup(data)

    const first = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )

    expect(first.batch.status).toBe('COMPLETED')
    expect(repository.failures).toHaveLength(0)

    await expect(
      service.retryBatch(admin, first.batch.id, audit),
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('supports individual and term-wide generation scopes', async () => {
    const { service, repository } = setup()

    const individual = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        pupilIds: ['pupil-ada'],
        scope: 'INDIVIDUAL',
      },
      audit,
    )

    expect(individual.batch.generatedCount).toBe(1)
    expect(individual.results[0]!.pupilId).toBe('pupil-ada')

    const term = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        scope: 'TERM',
      },
      audit,
    )

    expect(term.batch.scope).toBe('TERM')
    expect(term.batch.classId).toBeNull()
    expect(term.batch.requestedPupilCount).toBe(3)
    expect(term.batch.generatedCount).toBe(2)
    expect(term.batch.skippedCount).toBe(1)
    expect(repository.versions.size).toBe(3)
  })

  it('rejects pupil ids outside the target class', async () => {
    const { service } = setup()

    await expect(
      service.generate(
        admin,
        {
          academicYearId: 'year-1',
          academicTermId: 'term-1',
          classId: 'class-1',
          pupilIds: ['not-enrolled'],
          scope: 'INDIVIDUAL',
        },
        audit,
      ),
    ).rejects.toBeInstanceOf(HttpError)
  })

  it('blocks preview and stored PDF access until a batch is released', async () => {
    const { service, repository } = setup()
    await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )
    const cardId = [...repository.cards.values()][0]!.id

    await expect(service.preview(admin, cardId)).rejects.toMatchObject({
      statusCode: 403,
      message: 'This report has not been released by the platform administrator.',
    })
    await expect(
      service.getStoredPdf(admin, cardId, 1),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('serves a released preview from the stored snapshot', async () => {
    const { service, repository } = setup()
    const generated = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )
    repository.markBatchReleased(generated.batch.id)
    const cardId = [...repository.cards.values()][0]!.id

    const preview = await service.preview(admin, cardId)

    expect(preview.data.subarray(0, 5).toString()).toBe('%PDF-')
    expect(preview.pageCount).toBe(1)
    expect(preview.fileName).toMatch(/^report-.*-v1\.pdf$/)
    expect(generated.batch.status).toBe('COMPLETED')
  })

  it('detects tampering with a released stored PDF checksum', async () => {
    const { service, repository, storage } = setup()
    const generated = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )
    repository.markBatchReleased(generated.batch.id)
    const cardId = [...repository.cards.values()][0]!.id
    const version = [...repository.versions.values()][0]!
    await storage.putObject(version.storageKey, Buffer.from('tampered'), 'application/pdf')

    await expect(
      service.getStoredPdf(admin, cardId, 1),
    ).rejects.toMatchObject({ statusCode: 500 })
  })

  it('enforces school and class assignment boundaries for released previews', async () => {
    const { service, repository } = setup()
    const generated = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )
    repository.markBatchReleased(generated.batch.id)
    const cardId = [...repository.cards.values()][0]!.id

    await expect(
      service.preview({ ...admin, schoolId: 'school-2' }, cardId),
    ).rejects.toMatchObject({ statusCode: 404 })

    await expect(
      service.preview(classTeacher, cardId),
    ).rejects.toMatchObject({ statusCode: 403 })

    repository.classTeacherAssignments.add(
      'school-1:membership-teacher:class-1',
    )
    const allowed = await service.preview(classTeacher, cardId)
    expect(allowed.data.subarray(0, 5).toString()).toBe('%PDF-')
  })

  it('allows only the assigned class teacher to edit inputs', async () => {
    const { service, repository } = setup()
    const input = {
      academicYearId: 'year-1',
      academicTermId: 'term-1',
      classId: 'class-1',
      pupilId: 'pupil-ada',
      teacherRemarks: 'Authorized remark',
    }

    await expect(
      service.upsertInput(classTeacher, input, audit),
    ).rejects.toMatchObject({ statusCode: 403 })

    repository.classTeacherAssignments.add(
      'school-1:membership-teacher:class-1',
    )
    const saved = await service.upsertInput(classTeacher, input, audit)
    expect(saved.teacherRemarks).toBe('Authorized remark')

    await expect(
      service.upsertInput(admin, input, audit),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('limits term-record reads to administrators and the assigned class teacher', async () => {
    const { service, repository } = setup()
    const filter = { academicTermId: 'term-1', classId: 'class-1' }
    const eligibility = {
      academicYearId: 'year-1',
      academicTermId: 'term-1',
      classId: 'class-1',
    }

    await expect(
      service.listInputs(subjectTeacher, filter),
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      service.checkEligibility(subjectTeacher, eligibility),
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      service.listInputs(classTeacher, filter),
    ).rejects.toMatchObject({ statusCode: 403 })

    repository.classTeacherAssignments.add(
      'school-1:membership-teacher:class-1',
    )
    await expect(
      service.listInputs(classTeacher, filter),
    ).resolves.toEqual([])
    await expect(
      service.checkEligibility(classTeacher, eligibility),
    ).resolves.toMatchObject({ className: 'Basic 6' })

    await expect(service.listInputs(admin, filter)).resolves.toEqual([])

    // The platform reviewer re-runs the live eligibility preflight when it
    // approves a term request, so it must be able to read the same records.
    await expect(
      service.checkEligibility(platformReviewer, eligibility),
    ).resolves.toMatchObject({ className: 'Basic 6' })
    await expect(service.listInputs(platformReviewer, filter)).resolves.toEqual(
      [],
    )

    // An unassigned class in the same school is still out of bounds, even when
    // the same class teacher also has a subject-teacher assignment there.
    repository.subjectTeacherAssignments.add(
      'school-1:membership-teacher:class-2',
    )
    await expect(
      service.listInputs(classTeacher, {
        academicTermId: 'term-1',
        classId: 'class-2',
      }),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('keeps missing attendance null when only a remark or attitude is saved', async () => {
    const { service, repository } = setup()
    repository.classTeacherAssignments.add(
      'school-1:membership-teacher:class-1',
    )
    const base = {
      academicYearId: 'year-1',
      academicTermId: 'term-1',
      classId: 'class-1',
      pupilId: 'pupil-ada',
    }

    await service.upsertInput(
      classTeacher,
      { ...base, teacherRemarks: 'A thoughtful term.' },
      audit,
    )
    const withAttitude = await service.upsertInput(
      classTeacher,
      { ...base, attitude: 'Kind and cooperative.' },
      audit,
    )

    expect(withAttitude.teacherRemarks).toBe('A thoughtful term.')
    expect(withAttitude.attitude).toBe('Kind and cooperative.')
    // An omitted attendance field is not silently converted to zero.
    expect(withAttitude.daysOpened).toBeNull()
    expect(withAttitude.daysAttended).toBeNull()
  })
})

describe('bulk report collections', () => {
  async function releasedSetup() {
    const context = setup()
    const generated = await context.service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )
    context.repository.markBatchReleased(generated.batch.id)
    return { ...context, generated }
  }

  it('plans every released report with pupil and admission identifiers', async () => {
    const { service } = await releasedSetup()

    const plan = await service.planReportCollection(admin, {
      academicTermId: 'term-1',
    })

    expect(plan.totalCards).toBe(3)
    expect(plan.included).toHaveLength(3)
    expect(plan.excluded).toHaveLength(0)
    expect(plan.classId).toBeNull()

    for (const item of plan.included) {
      expect(item.pupilName.length).toBeGreaterThan(0)
      expect(item.admissionNumber.length).toBeGreaterThan(0)
      expect(item.version).toBe(1)
    }
  })

  it('resolves every bulk source with one bounded lookup regardless of pupil count', async () => {
    const { service, repository } = await releasedSetup()
    const listSpy = vi.spyOn(repository, 'listCollectionSources')
    const cardSpy = vi.spyOn(repository, 'getCard')

    const first = await service.planReportCollection(admin, {
      academicTermId: 'term-1',
    })
    expect(first.included).toHaveLength(3)
    expect(listSpy).toHaveBeenCalledTimes(1)
    expect(listSpy.mock.calls[0]?.[2]).toEqual({ includeSnapshot: false })

    const baseCard = [...repository.cards.values()][0]!
    const baseVersion = [...repository.versions.values()][0]!

    for (let index = 0; index < 60; index += 1) {
      const cardId = `card-bulk-${index}`
      repository.cards.set(cardId, {
        ...baseCard,
        id: cardId,
        pupilId: `pupil-bulk-${index}`,
        pupilName: `Bulk Pupil ${index}`,
        admissionNumber: `ADM-B${index}`,
      })
      repository.versions.set(`${cardId}:1`, {
        ...baseVersion,
        id: `version-bulk-${index}`,
        reportCardId: cardId,
        version: 1,
      })
    }

    const second = await service.planReportCollection(admin, {
      academicTermId: 'term-1',
    })

    expect(second.included).toHaveLength(63)
    // One bounded lookup per plan, never one getCard per pupil.
    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(cardSpy).not.toHaveBeenCalled()
  })

  it('archives individual released PDFs and records a bulk audit entry', async () => {
    const { service, repository } = await releasedSetup()

    const archive = await service.getReportArchive(
      admin,
      { academicTermId: 'term-1' },
      audit,
    )

    expect(archive.data.subarray(0, 2).toString()).toBe('PK')
    expect(archive.included).toHaveLength(3)
    expect(archive.excluded).toHaveLength(0)
    expect(archive.fileName).toMatch(/^term-reports\.zip$/)
    expect(archive.checksum).toMatch(/^[0-9a-f]{64}$/)
    expect(
      repository.audits.filter(
        (entry) => entry.action === 'REPORT_COLLECTION_DOWNLOADED',
      ),
    ).toHaveLength(3)
  })

  it('scopes the collection to a single class', async () => {
    const { service } = await releasedSetup()

    const plan = await service.planReportCollection(admin, {
      academicTermId: 'term-1',
      classId: 'class-1',
    })

    expect(plan.classId).toBe('class-1')
    expect(plan.included).toHaveLength(3)

    const archive = await service.getReportArchive(admin, {
      academicTermId: 'term-1',
      classId: 'class-1',
    })

    expect(archive.fileName).toBe('class-class-1-reports.zip')
    expect(archive.included).toHaveLength(3)
  })

  it('disambiguates identical pupil names in the archive', async () => {
    const { service, repository } = await releasedSetup()
    const cards = [...repository.cards.values()]

    expect(cards.length).toBeGreaterThanOrEqual(2)

    for (const card of cards.slice(0, 2)) {
      card.pupilName = 'Same Pupil'
      card.admissionNumber = 'ADM-001'
    }

    const archive = await service.getReportArchive(admin, {
      academicTermId: 'term-1',
    })
    const text = archive.data.toString('latin1')

    expect(text).toContain('Same Pupil - ADM-001.pdf')
    expect(text).toContain('Same Pupil - ADM-001 (2).pdf')
  })

  it('merges released reports into one printable PDF', async () => {
    const { service } = await releasedSetup()

    const print = await service.getReportCollectionPdf(
      admin,
      { academicTermId: 'term-1' },
      audit,
    )

    expect(print.data.subarray(0, 5).toString()).toBe('%PDF-')
    expect(print.included).toBe(3)
    // Each pupil report is exactly one A4 page, so the merged PDF is 3 pages.
    expect(print.pageCount).toBe(3)
    expect(print.fileName).toMatch(/^term-reports\.pdf$/)
  })

  it('renders merged PDFs with the deployment Christmas template', async () => {
    const { repository, storage } = await releasedSetup()
    // Mirrors app wiring: the deployment template is injected once and every
    // merged/zip render inherits it without a per-call override.
    const christmas = new ReportService({
      repository,
      storage,
      template: 'christmas',
    })

    expect(christmas.deploymentTemplate).toBe('christmas')

    const print = await christmas.getReportCollectionPdf(
      admin,
      { academicTermId: 'term-1' },
      audit,
    )
    const text = await extractPdfText(print.data)

    expect(print.included).toBe(3)
    expect(text).toContain('Merry Christmas')
    expect(text).toContain('REPORT CARD')
    expect(text).toContain('ACADEMIC PERFORMANCE')
    expect(text).toContain(FOOTER_TEXT)
    expect(text).not.toContain('Page 1 of 1')
    // One page per pupil for the Christmas template too.
    expect(print.pageCount).toBe(3)
  }, 60_000)

  it('reports cards without a released version as explicit exclusions', async () => {
    const { service, repository } = await releasedSetup()
    const version = [...repository.versions.values()][0]!

    // Detach one version from its released batch to simulate a pupil whose
    // report exists but has not been released to the school.
    version.batchId = null

    const plan = await service.planReportCollection(admin, {
      academicTermId: 'term-1',
    })

    expect(plan.included).toHaveLength(2)
    expect(plan.excluded).toHaveLength(1)
    expect(plan.excluded[0]!.reason).toMatch(/released/i)
    expect(plan.totalCards).toBe(3)
  })

  it('enforces tenant isolation for bulk collections', async () => {
    const { service } = await releasedSetup()
    const otherSchool = { ...admin, schoolId: 'school-2' }

    const plan = await service.planReportCollection(otherSchool, {
      academicTermId: 'term-1',
    })
    expect(plan.included).toHaveLength(0)
    expect(plan.excluded).toHaveLength(0)

    await expect(
      service.getReportArchive(
        otherSchool,
        { academicTermId: 'term-1' },
        audit,
      ),
    ).rejects.toMatchObject({ statusCode: 404 })

    await expect(
      service.getReportCollectionPdf(
        otherSchool,
        { academicTermId: 'term-1' },
        audit,
      ),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('report date order validation', () => {
  const settingsBase = {
    academicYearId: 'year-1',
    academicTermId: 'term-1',
  }
  const inputBase = {
    academicYearId: 'year-1',
    academicTermId: 'term-1',
    classId: 'class-1',
    pupilId: 'pupil-ada',
  }

  it('rejects equal or earlier reopening dates when updating settings', async () => {
    const { service } = setup()

    await expect(
      service.updateSettings(
        admin,
        {
          ...settingsBase,
          closingDate: '2026-09-15',
          reopeningDate: '2026-09-15',
        },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })

    await expect(
      service.updateSettings(
        admin,
        {
          ...settingsBase,
          closingDate: '2026-09-16',
          reopeningDate: '2026-09-15',
        },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })
  })

  it('merges omitted date fields with stored settings before validating', async () => {
    const { service } = setup()

    const saved = await service.updateSettings(
      admin,
      {
        ...settingsBase,
        closingDate: '2026-07-31',
        reopeningDate: '2026-09-15',
      },
      audit,
    )
    expect(saved).toMatchObject({
      closingDate: '2026-07-31',
      reopeningDate: '2026-09-15',
    })

    await expect(
      service.updateSettings(
        admin,
        { ...settingsBase, reopeningDate: '2026-07-31' },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })

    await expect(
      service.updateSettings(
        admin,
        { ...settingsBase, closingDate: '2026-09-16' },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })

    const unchanged = await service.getSettings(admin, 'term-1')
    expect(unchanged).toMatchObject({
      closingDate: '2026-07-31',
      reopeningDate: '2026-09-15',
    })

    const otherField = await service.updateSettings(
      admin,
      { ...settingsBase, headteacherLabel: 'HEAD TEACHER' },
      audit,
    )
    expect(otherField).toMatchObject({
      headteacherLabel: 'HEAD TEACHER',
      closingDate: '2026-07-31',
      reopeningDate: '2026-09-15',
    })
  })

  it('rejects invalid date order when saving report inputs and respects stored dates', async () => {
    const { service, repository } = setup()
    repository.classTeacherAssignments.add(
      'school-1:membership-teacher:class-1',
    )

    await expect(
      service.upsertInput(
        classTeacher,
        {
          ...inputBase,
          closingDate: '2026-09-15',
          reopeningDate: '2026-09-15',
        },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })

    await expect(
      service.upsertInput(
        classTeacher,
        {
          ...inputBase,
          closingDate: '2026-09-16',
          reopeningDate: '2026-09-15',
        },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })
    expect(repository.inputs.size).toBe(0)

    const saved = await service.upsertInput(
      classTeacher,
      {
        ...inputBase,
        closingDate: '2026-07-31',
        reopeningDate: '2026-09-15',
      },
      audit,
    )
    expect(saved).toMatchObject({
      closingDate: '2026-07-31',
      reopeningDate: '2026-09-15',
    })

    const remarks = await service.upsertInput(
      classTeacher,
      { ...inputBase, teacherRemarks: 'Updated remark.' },
      audit,
    )
    expect(remarks).toMatchObject({
      teacherRemarks: 'Updated remark.',
      closingDate: '2026-07-31',
      reopeningDate: '2026-09-15',
    })

    await expect(
      service.upsertInput(
        classTeacher,
        { ...inputBase, reopeningDate: '2026-07-31' },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })

    await expect(
      service.upsertInput(
        classTeacher,
        { ...inputBase, closingDate: '2026-09-16' },
        audit,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: REPORT_DATE_ORDER_MESSAGE,
    })

    const [stored] = await repository.listInputs(admin, {
      academicTermId: 'term-1',
      classId: 'class-1',
    })
    expect(stored).toMatchObject({
      closingDate: '2026-07-31',
      reopeningDate: '2026-09-15',
      teacherRemarks: 'Updated remark.',
    })
  })

  it('tolerates missing calendar dates through eligibility and generates N/A placeholders', async () => {
    const { service, repository } = setup(
      makeReportData({ nextTerm: null }),
    )

    const eligibility = await service.checkEligibility(admin, {
      academicYearId: 'year-1',
      academicTermId: 'term-1',
      classId: 'class-1',
    })

    expect(eligibility.eligibleCount).toBe(3)
    expect(eligibility.pupils).toHaveLength(3)
    for (const pupil of eligibility.pupils) {
      expect(pupil.eligible).toBe(true)
      expect(pupil.failure).toBeNull()
    }

    const generated = await service.generate(
      admin,
      {
        academicYearId: 'year-1',
        academicTermId: 'term-1',
        classId: 'class-1',
        scope: 'CLASS',
      },
      audit,
    )

    expect(generated.batch.status).toBe('COMPLETED')
    expect(generated.batch.generatedCount).toBe(3)
    expect(generated.batch.failedCount).toBe(0)
    expect(generated.results).toHaveLength(3)
    expect(repository.versions.size).toBe(3)
    for (const version of repository.versions.values()) {
      expect(version.snapshot).toMatchObject({
        document: { closingDate: '2026-07-31', reopeningDate: null },
      })
    }
  })
})
