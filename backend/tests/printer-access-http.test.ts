import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashToken } from '../src/auth/tokens.js'
import {
  PRINTER_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from '../src/lib/cookies.js'
import {
  hashPrinterAccessCode,
  normalizePrinterAccessCode,
} from '../src/printer/codes.js'
import { silentNotifier } from '../src/platform/notifications.js'
import { PrinterAccessService } from '../src/printer/service.js'
import type { ReportGenerationData } from '../src/reports/repository.js'
import { ReportService } from '../src/reports/service.js'
import { MemoryStorageAdapter } from '../src/storage/storage.js'
import {
  registrationBody,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakePrinterAccessRepository } from './helpers/fake-printer-repository.js'
import { FakeReportRepository } from './helpers/fake-report-repository.js'
import { makeReportData } from './helpers/report-fixtures.js'

interface HttpIds {
  yearId: string
  termId: string
  classId: string
  pupilIds: Record<string, string>
  subjectIds: Record<string, string>
}

function prepareHttpData(
  data: ReportGenerationData,
  schoolId: string,
): HttpIds {
  const yearId = randomUUID()
  const termId = randomUUID()
  const classId = randomUUID()
  const pupilIds: Record<string, string> = {}
  const subjectIds: Record<string, string> = {}

  data.school.id = schoolId
  data.academicYear.id = yearId
  data.academicTerm.id = termId
  data.academicTerm.academicYearId = yearId
  data.class.id = classId

  for (const subject of data.subjects) {
    const next = randomUUID()
    subjectIds[subject.id] = next
    subject.id = next
  }

  for (const pupil of data.pupils) {
    const next = randomUUID()
    pupilIds[pupil.id] = next
    pupil.id = next
  }

  for (const input of data.inputs) {
    input.schoolId = schoolId
    input.academicYearId = yearId
    input.academicTermId = termId
    input.classId = classId
    input.pupilId = pupilIds[input.pupilId] ?? input.pupilId
  }

  for (const score of data.scores) {
    score.pupilId = pupilIds[score.pupilId] ?? score.pupilId
    score.subjectId = subjectIds[score.subjectId] ?? score.subjectId
  }

  for (const submission of data.submissions) {
    submission.subjectId = subjectIds[submission.subjectId] ?? submission.subjectId
  }

  if (data.settings) {
    data.settings.schoolId = schoolId
    data.settings.academicYearId = yearId
    data.settings.academicTermId = termId
  }

  return { yearId, termId, classId, pupilIds, subjectIds }
}

function setCookies(response: request.Response): string[] {
  const header = response.headers['set-cookie'] as unknown

  if (Array.isArray(header)) {
    return header as string[]
  }

  return typeof header === 'string' ? [header] : []
}

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

describe('external printer access HTTP routes', () => {
  let auth: FakeAuthRepository
  let reports: FakeReportRepository
  let storage: MemoryStorageAdapter
  let reportService: ReportService
  let printerRepo: FakePrinterAccessRepository
  let printerService: PrinterAccessService
  let app: ReturnType<typeof createApp>
  let adminAgent: ReturnType<typeof request.agent>
  let otherAgent: ReturnType<typeof request.agent>
  let schoolA: string
  let schoolB: string
  let ids: HttpIds
  let data: ReportGenerationData

  beforeEach(async () => {
    auth = new FakeAuthRepository()
    reports = new FakeReportRepository()
    storage = new MemoryStorageAdapter()
    reportService = new ReportService({ repository: reports, storage })
    printerRepo = new FakePrinterAccessRepository()
    printerService = new PrinterAccessService(printerRepo, reportService, storage)

    app = createApp({
      authRepository: auth,
      reportRepository: reports,
      reportStorage: storage,
      reportService,
      printerAccessRepository: printerRepo,
      printerAccessService: printerService,
      printerAccessRateLimit: { windowMs: 60_000, max: 100 },
      platformNotifier: silentNotifier,
    })

    adminAgent = request.agent(app)
    otherAgent = request.agent(app)

    const registrationA = await adminAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Green Valley Academy',
          email: 'admin-a@example.com',
        }),
      )
    const registrationB = await otherAgent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Blue Ridge College',
          email: 'admin-b@example.com',
        }),
      )

    schoolA = registrationA.body.data.school.id
    schoolB = registrationB.body.data.school.id
    data = makeReportData()
    ids = prepareHttpData(data, schoolA)
    reports.data.push(data)

    printerRepo.termScopes.set(`${schoolA}:${ids.yearId}:${ids.termId}`, {
      schoolName: 'Green Valley Academy',
      schoolSlug: 'green-valley-academy',
      academicYearName: '2025/2026',
      academicTermName: 'Term 3',
    })
    printerRepo.termScopes.set(`${schoolB}:${ids.yearId}:${ids.termId}`, {
      schoolName: 'Blue Ridge College',
      schoolSlug: 'blue-ridge-college',
      academicYearName: '2025/2026',
      academicTermName: 'Term 3',
    })

    // Generate and release the term's reports once. Printer access is only
    // meaningful when released snapshots exist, so every grant test needs this.
    const generated = await reportService.generate(
      {
        schoolId: schoolA,
        userId: 'admin-a-user',
        membershipId: 'admin-a-membership',
        role: 'SCHOOL_ADMIN',
      },
      {
        academicYearId: ids.yearId,
        academicTermId: ids.termId,
        classId: ids.classId,
        scope: 'CLASS',
      },
      { actorUserId: 'admin-a-user', actorMembershipId: 'admin-a-membership' },
    )
    reports.markBatchReleased(generated.batch.id)
  })

  function grantBody(overrides: Record<string, unknown> = {}) {
    return {
      academicYearId: ids.yearId,
      academicTermId: ids.termId,
      printerName: 'City Print & Copy',
      expiresAt: daysFromNow(7),
      ...overrides,
    }
  }

  function postGrant(overrides: Record<string, unknown> = {}) {
    return adminAgent
      .post(`/api/schools/${schoolA}/reports/printer-grants`)
      .set('Origin', TEST_ORIGIN)
      .send(grantBody(overrides))
  }

  async function createGrant(overrides: Record<string, unknown> = {}) {
    const response = await postGrant(overrides)
    expect(response.status).toBe(201)
    return response.body.data.grant as {
      id: string
      accessCode: string
      status: string
      academicTermId: string
    }
  }

  function enterCode(
    agent: ReturnType<typeof request>,
    code: string,
    origin = TEST_ORIGIN,
  ) {
    return agent
      .post('/api/printer/access')
      .set('Origin', origin)
      .send({ code })
  }

  async function printerSession(code: string) {
    const agent = request.agent(app)
    const entered = await enterCode(agent, code)
    expect(entered.status).toBe(200)
    return agent
  }

  it('creates a grant scoped to the term, stores only a hash and returns the code once', async () => {
    const response = await postGrant()
    expect(response.status).toBe(201)

    const grant = response.body.data.grant
    expect(grant.accessCode).toMatch(
      /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/,
    )
    expect(grant.schoolId).toBe(schoolA)
    expect(grant.academicYearId).toBe(ids.yearId)
    expect(grant.academicTermId).toBe(ids.termId)
    expect(grant.status).toBe('active')
    expect(grant.printerName).toBe('City Print & Copy')

    const canonical = normalizePrinterAccessCode(grant.accessCode)
    expect(canonical).not.toBeNull()

    const stored = [...printerRepo.grants.values()][0]
    expect(stored).toBeDefined()
    expect(stored?.accessCodeHash).toBe(hashPrinterAccessCode(canonical!))
    expect(stored?.accessCodeHash).not.toContain(
      canonical!.slice(0, 8),
    )
    expect(stored?.accessCodeHash).toMatch(/^[0-9a-f]{64}$/)

    expect(
      printerRepo.audits.some(
        (entry) =>
          entry.action === 'PRINTER_GRANT_CREATED' &&
          entry.entityId === grant.id &&
          entry.actorUserId === grant.createdByUserId,
      ),
    ).toBe(true)
  })

  it('refuses to create a grant when the term has no released reports', async () => {
    const response = await otherAgent
      .post(`/api/schools/${schoolB}/reports/printer-grants`)
      .set('Origin', TEST_ORIGIN)
      .send(grantBody())

    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('printer_no_released_reports')
    expect(printerRepo.grants.size).toBe(0)
  })

  it('rejects a past expiry and an expiry beyond the 90-day maximum', async () => {
    const past = await postGrant({ expiresAt: daysFromNow(-1) })
    expect(past.status).toBe(400)
    expect(past.body.error.code).toBe('printer_expiry_invalid')

    const farFuture = await postGrant({ expiresAt: daysFromNow(91) })
    expect(farFuture.status).toBe(400)
    expect(farFuture.body.error.code).toBe('printer_expiry_too_far')

    // A year/term that does not belong to the school is rejected.
    const foreign = await postGrant({ academicYearId: randomUUID() })
    expect(foreign.status).toBe(404)
    expect(foreign.body.error.code).toBe('printer_scope_not_found')
  })

  it('verifies a code once and issues a restricted HttpOnly printer session', async () => {
    const grant = await createGrant()
    const agent = request.agent(app)
    const entered = await enterCode(agent, grant.accessCode)

    expect(entered.status).toBe(200)
    expect(entered.body.data.session.grantId).toBe(grant.id)
    expect(entered.body.data.session.school.id).toBe(schoolA)
    expect(entered.body.data.session.academicTerm.id).toBe(ids.termId)
    // The raw code is never echoed back in the session payload.
    expect(JSON.stringify(entered.body.data.session)).not.toContain(
      grant.accessCode.replace(/-/g, ''),
    )

    const cookies = setCookies(entered)
    const printerCookie = cookies.find((cookie) =>
      cookie.startsWith(`${PRINTER_SESSION_COOKIE_NAME}=`),
    )
    expect(printerCookie).toBeDefined()
    expect(printerCookie).toMatch(/HttpOnly/i)
    expect(printerCookie).toMatch(/SameSite=Lax/i)

    const session = await agent.get('/api/printer/session')
    expect(session.status).toBe(200)
    expect(session.body.data.session.grantId).toBe(grant.id)

    // A printer cookie must never authenticate an account route, even though it
    // belongs to the same browser and origin.
    const accountRoute = await agent.get(
      `/api/schools/${schoolA}/reports/cards?academicTermId=${ids.termId}`,
    )
    expect(accountRoute.status).toBe(401)

    expect(
      printerRepo.audits.some(
        (entry) =>
          entry.action === 'PRINTER_GRANT_ACCESS' &&
          entry.entityId === grant.id,
      ),
    ).toBe(true)
  })

  it('rejects invalid, expired and revoked codes with one generic message', async () => {
    const invalid = await enterCode(request(app), 'ABCD-2345-JKMN-6789')
    expect(invalid.status).toBe(401)
    expect(invalid.body.error.code).toBe('printer_access_denied')
    expect(invalid.body.error.message).toBe(
      'This access code is invalid, has expired, or has been revoked',
    )

    const expiredGrant = await createGrant()
    const stored = printerRepo.grants.get(expiredGrant.id)
    expect(stored).toBeDefined()
    if (stored) {
      stored.expiresAt = new Date(Date.now() - 60_000)
    }

    const expired = await enterCode(request(app), expiredGrant.accessCode)
    expect(expired.status).toBe(401)
    expect(expired.body.error.message).toBe(invalid.body.error.message)

    const revokedGrant = await createGrant()
    const revoked = await adminAgent
      .post(
        `/api/schools/${schoolA}/reports/printer-grants/${revokedGrant.id}/revoke`,
      )
      .set('Origin', TEST_ORIGIN)
    expect(revoked.status).toBe(200)

    const revokedAccess = await enterCode(
      request(app),
      revokedGrant.accessCode,
    )
    expect(revokedAccess.status).toBe(401)
    expect(revokedAccess.body.error.message).toBe(invalid.body.error.message)

    // A malformed code never reaches a grant lookup but uses the same response.
    const malformed = await enterCode(request(app), 'not-a-code')
    expect(malformed.status).toBe(401)
    expect(malformed.body.error.message).toBe(invalid.body.error.message)
  })

  it('plans, prints and downloads only released reports in the grant term', async () => {
    const grant = await createGrant()
    const agent = await printerSession(grant.accessCode)

    const classes = await agent.get('/api/printer/classes')
    expect(classes.status).toBe(200)
    expect(classes.body.data.classes).toHaveLength(1)

    const plan = await agent.get('/api/printer/reports/plan')
    expect(plan.status).toBe(200)
    expect(plan.body.data.plan.academicTermId).toBe(ids.termId)
    expect(plan.body.data.plan.included).toHaveLength(3)
    expect(plan.body.data.plan.excluded).toHaveLength(0)

    const print = await agent.get('/api/printer/reports/print')
    expect(print.status).toBe(200)
    expect(print.headers['content-type']).toContain('application/pdf')
    expect(print.headers['cache-control']).toBe('private, no-store')
    expect(print.headers['x-report-included-count']).toBe('3')
    expect(Buffer.from(print.body).subarray(0, 5).toString()).toBe('%PDF-')

    const archive = await agent
      .get('/api/printer/reports/archive')
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        response.on('end', () => callback(null, Buffer.concat(chunks)))
      })
    expect(archive.status).toBe(200)
    expect(archive.headers['content-type']).toContain('application/zip')
    expect(Buffer.from(archive.body as Buffer).subarray(0, 2).toString()).toBe(
      'PK',
    )

    expect(
      printerRepo.audits.some(
        (entry) =>
          entry.action === 'PRINTER_REPORTS_PRINTED' &&
          entry.entityId === grant.id,
      ),
    ).toBe(true)
    expect(
      printerRepo.audits.some(
        (entry) =>
          entry.action === 'PRINTER_REPORTS_DOWNLOADED' &&
          entry.entityId === grant.id,
      ),
    ).toBe(true)
  })

  it('serves the school logo to the printer session across origins', async () => {
    const grant = await createGrant()
    const agent = await printerSession(grant.accessCode)
    const key = 'schools/green-valley/school-logo/logo.png'
    const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    await storage.putObject(key, logo, 'image/png')
    printerRepo.logos.set(schoolA, { storageKey: key, mimeType: 'image/png' })

    const response = await agent.get('/api/printer/school-logo')
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('image/png')
    expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin')
    expect(Buffer.from(response.body).subarray(0, 4)).toEqual(logo)
  })

  it('revokes existing printer sessions immediately', async () => {
    const grant = await createGrant()
    const agent = await printerSession(grant.accessCode)

    expect((await agent.get('/api/printer/session')).status).toBe(200)

    const revoked = await adminAgent
      .post(
        `/api/schools/${schoolA}/reports/printer-grants/${grant.id}/revoke`,
      )
      .set('Origin', TEST_ORIGIN)
    expect(revoked.status).toBe(200)
    expect(revoked.body.data.grant.status).toBe('revoked')

    const session = await agent.get('/api/printer/session')
    expect(session.status).toBe(401)
    expect(session.body.error.code).toBe('printer_session_expired')

    const print = await agent.get('/api/printer/reports/print')
    expect(print.status).toBe(401)

    expect(
      printerRepo.audits.some(
        (entry) =>
          entry.action === 'PRINTER_GRANT_REVOKED' &&
          entry.entityId === grant.id,
      ),
    ).toBe(true)
  })

  it('reissues the code on the same grant and invalidates the old sessions', async () => {
    const grant = await createGrant()
    const oldAgent = await printerSession(grant.accessCode)

    const reissued = await adminAgent
      .post(
        `/api/schools/${schoolA}/reports/printer-grants/${grant.id}/reissue`,
      )
      .set('Origin', TEST_ORIGIN)

    expect(reissued.status).toBe(200)
    const rotated = reissued.body.data.grant
    expect(rotated.id).toBe(grant.id)
    expect(rotated.accessCode).not.toBe(grant.accessCode)

    // The old code and every session created from it are dead immediately.
    expect((await enterCode(request(app), grant.accessCode)).status).toBe(401)
    expect((await oldAgent.get('/api/printer/session')).status).toBe(401)

    const newAgent = await printerSession(rotated.accessCode)
    expect((await newAgent.get('/api/printer/session')).status).toBe(200)

    const list = await adminAgent.get(
      `/api/schools/${schoolA}/reports/printer-grants?academicTermId=${ids.termId}`,
    )
    expect(list.status).toBe(200)
    // A reissue rotates the same authorization; it never creates a duplicate.
    expect(list.body.data.grants).toHaveLength(1)
  })

  it('keeps multiple independent grants for one term and isolates tenants', async () => {
    const first = await createGrant({ printerName: 'Downtown Press' })
    const second = await createGrant({ printerName: 'Campus Copiers' })
    expect(first.id).not.toBe(second.id)

    const list = await adminAgent.get(
      `/api/schools/${schoolA}/reports/printer-grants?academicTermId=${ids.termId}`,
    )
    expect(list.status).toBe(200)
    expect(list.body.data.grants).toHaveLength(2)

    const firstAgent = await printerSession(first.accessCode)
    const secondAgent = await printerSession(second.accessCode)

    await adminAgent
      .post(
        `/api/schools/${schoolA}/reports/printer-grants/${first.id}/revoke`,
      )
      .set('Origin', TEST_ORIGIN)

    expect((await firstAgent.get('/api/printer/session')).status).toBe(401)
    expect((await secondAgent.get('/api/printer/session')).status).toBe(200)

    // A different school may not list, revoke or reissue another tenant's grant.
    const foreignList = await otherAgent.get(
      `/api/schools/${schoolA}/reports/printer-grants?academicTermId=${ids.termId}`,
    )
    expect(foreignList.status).toBe(403)

    const foreignRevoke = await otherAgent
      .post(
        `/api/schools/${schoolA}/reports/printer-grants/${second.id}/revoke`,
      )
      .set('Origin', TEST_ORIGIN)
    expect(foreignRevoke.status).toBe(403)

    // The second grant remains active for its own school.
    const stillActive = await adminAgent.get(
      `/api/schools/${schoolA}/reports/printer-grants?academicTermId=${ids.termId}`,
    )
    expect(
      stillActive.body.data.grants.find(
        (item: { id: string }) => item.id === second.id,
      ).status,
    ).toBe('active')
  })

  it('restricts grant management to school administrators', async () => {
    const grant = await createGrant()
    const teacher = await auth.createUser({
      email: `teacher-${randomUUID()}@example.com`,
      password: TEST_PASSWORD,
      firstName: 'Test',
      lastName: 'Teacher',
    })
    await auth.addMembership(teacher.id, schoolA, 'CLASS_TEACHER')
    const token = await auth.issueSessionFor(teacher.id)

    const list = await request(app)
      .get(`/api/schools/${schoolA}/reports/printer-grants`)
      .set('Cookie', `${SESSION_COOKIE_NAME}=${token}`)
    expect(list.status).toBe(403)

    const created = await request(app)
      .post(`/api/schools/${schoolA}/reports/printer-grants`)
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${SESSION_COOKIE_NAME}=${token}`)
      .send(grantBody())
    expect(created.status).toBe(403)

    const revoked = await request(app)
      .post(
        `/api/schools/${schoolA}/reports/printer-grants/${grant.id}/revoke`,
      )
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${SESSION_COOKIE_NAME}=${token}`)
    expect(revoked.status).toBe(403)

    // Unauthenticated callers are rejected before role checks.
    const anonymous = await request(app).get(
      `/api/schools/${schoolA}/reports/printer-grants`,
    )
    expect(anonymous.status).toBe(401)
  })

  it('rate limits repeated access-code attempts', async () => {
    const limitedApp = createApp({
      authRepository: auth,
      reportRepository: reports,
      reportStorage: storage,
      reportService,
      printerAccessRepository: printerRepo,
      printerAccessService: printerService,
      printerAccessRateLimit: { windowMs: 60_000, max: 2 },
      platformNotifier: silentNotifier,
    })

    const first = await enterCode(request(limitedApp), 'ABCD-2345-JKMN-6789')
    expect(first.status).toBe(401)
    const second = await enterCode(request(limitedApp), 'ABCD-2345-JKMN-6789')
    expect(second.status).toBe(401)
    const third = await enterCode(request(limitedApp), 'ABCD-2345-JKMN-6789')

    expect(third.status).toBe(429)
    expect(third.headers['retry-after']).toBeDefined()
    expect(third.body.error.message).toContain('Too many printer access code')
  })

  it('audits failed and successful access without recording the raw code', async () => {
    const grant = await createGrant()
    const canonical = normalizePrinterAccessCode(grant.accessCode)!

    await enterCode(request(app), 'not-a-code')
    await enterCode(request(app), grant.accessCode)

    const failed = printerRepo.audits.filter(
      (entry) => entry.action === 'PRINTER_ACCESS_FAILED',
    )
    expect(failed.length).toBeGreaterThan(0)
    expect(failed[0]?.metadata).toMatchObject({ outcome: 'invalid_code' })

    const serialized = JSON.stringify(printerRepo.audits)
    expect(serialized).not.toContain(canonical)
    expect(serialized).not.toContain(grant.accessCode)
    // Even the hash is not copied into audit metadata.
    expect(serialized).not.toContain(hashToken(canonical))
  })

  it('rejects a session cookie that has been idle past the timeout or expired', async () => {
    const grant = await createGrant()
    const agent = await printerSession(grant.accessCode)

    const stored = [...printerRepo.sessions.values()].find(
      (item) => item.grantId === grant.id && item.revokedAt === null,
    )
    expect(stored).toBeDefined()

    // Idle past the 30-minute window.
    if (stored) {
      stored.lastUsedAt = new Date(
        Date.now() - (30 * 60 + 60) * 1000,
      )
    }
    const idle = await agent.get('/api/printer/session')
    expect(idle.status).toBe(401)
    expect(idle.body.error.code).toBe('printer_session_expired')

    // A fresh session whose absolute expiry has passed is also rejected.
    const second = await printerSession(grant.accessCode)
    const secondStored = [...printerRepo.sessions.values()].find(
      (item) =>
        item.grantId === grant.id &&
        item.revokedAt === null &&
        item.id !== stored?.id,
    )
    expect(secondStored).toBeDefined()
    if (secondStored) {
      secondStored.expiresAt = new Date(Date.now() - 60_000)
    }
    expect((await second.get('/api/printer/session')).status).toBe(401)
  })

  it('never treats an account session as a printer session', async () => {
    const grant = await createGrant()
    // The administrator agent holds gradely_session, not gradely_printer_session.
    const response = await adminAgent.get('/api/printer/session')
    expect(response.status).toBe(401)
    expect(response.body.error.code).toBe('auth_missing')

    // The real printer session still works and is unaffected.
    const printer = await printerSession(grant.accessCode)
    expect((await printer.get('/api/printer/session')).status).toBe(200)
    expect((await adminAgent.get('/api/auth/me')).status).toBe(200)
  })

  it('rejects a malformed grant id with 400 instead of a database error', async () => {
    for (const action of ['reissue', 'revoke']) {
      const response = await adminAgent
        .post(
          `/api/schools/${schoolA}/reports/printer-grants/not-a-uuid/${action}`,
        )
        .set('Origin', TEST_ORIGIN)
      expect(response.status).toBe(400)
      expect(response.body.error.message).toBe(
        'Invalid printer grant identifier',
      )
    }
  })

  it('marks printer and grant responses as non-cacheable', async () => {
    const grant = await createGrant()

    const list = await adminAgent.get(
      `/api/schools/${schoolA}/reports/printer-grants?academicTermId=${ids.termId}`,
    )
    expect(list.headers['cache-control']).toBe('no-store')

    const agent = await printerSession(grant.accessCode)
    const session = await agent.get('/api/printer/session')
    expect(session.headers['cache-control']).toBe('no-store')

    const plan = await agent.get('/api/printer/reports/plan')
    expect(plan.headers['cache-control']).toBe('no-store')
  })

  it('clips an oversized user agent rather than failing the session', async () => {
    const grant = await createGrant()
    const agent = request.agent(app)
    const hugeAgent = 'P'.repeat(4000)

    const entered = await request(app)
      .post('/api/printer/access')
      .set('Origin', TEST_ORIGIN)
      .set('User-Agent', hugeAgent)
      .send({ code: grant.accessCode })

    expect(entered.status).toBe(200)
    const stored = [...printerRepo.sessions.values()].at(-1)
    expect(stored?.userAgent).toHaveLength(512)
    expect((await agent.get('/api/printer/session')).status).toBe(401)
  })

  it('logs out by revoking the session and clearing the cookie', async () => {
    const grant = await createGrant()
    const agent = await printerSession(grant.accessCode)

    const logout = await agent
      .post('/api/printer/logout')
      .set('Origin', TEST_ORIGIN)
    expect(logout.status).toBe(200)

    const cookies = setCookies(logout)
    const cleared = cookies.find((cookie) =>
      cookie.startsWith(`${PRINTER_SESSION_COOKIE_NAME}=;`),
    )
    expect(cleared).toBeDefined()

    expect((await agent.get('/api/printer/session')).status).toBe(401)
    expect(
      printerRepo.audits.some(
        (entry) => entry.action === 'PRINTER_SESSION_LOGOUT',
      ),
    ).toBe(true)
  })
})
