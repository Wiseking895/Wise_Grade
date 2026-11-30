import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import {
  academicStartYearFor,
  buildAcademicYearPlan,
  todayInCalendar,
} from '../src/calendar/logic.js'
import {
  registrationBody,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakeSchoolRepository } from './helpers/fake-school-repository.js'

interface TestContext {
  app: ReturnType<typeof createApp>
  auth: FakeAuthRepository
  schools: FakeSchoolRepository
  admin: ReturnType<typeof request.agent>
  schoolId: string
  adminUserId: string
}

let currentAuth: FakeAuthRepository

async function registerSchool(
  auth: FakeAuthRepository,
  schools: FakeSchoolRepository,
  app: ReturnType<typeof createApp>,
  overrides: { schoolName: string; email: string },
): Promise<TestContext> {
  const admin = request.agent(app)

  const response = await admin
    .post('/api/auth/register-school')
    .set('Origin', TEST_ORIGIN)
    .send(
      registrationBody({
        schoolName: overrides.schoolName,
        email: overrides.email,
      }),
    )

  expect(response.status).toBe(201)

  const schoolId = response.body.data.school.id as string
  const adminUserId = response.body.data.user.id as string

  schools.seedSchool({
    id: schoolId,
    name: overrides.schoolName,
    slug: response.body.data.school.slug,
    email: overrides.email,
  })
  schools.seedDefaults(schoolId, adminUserId)

  return { app, auth, schools, admin, schoolId, adminUserId }
}

async function login(app: ReturnType<typeof createApp>, email: string) {
  await currentAuth.setPasswordForTesting(email, TEST_PASSWORD)

  const agent = request.agent(app)
  const response = await agent
    .post('/api/auth/login')
    .set('Origin', TEST_ORIGIN)
    .send({ email, password: TEST_PASSWORD })

  return { agent, response }
}

describe('pupil performance history HTTP', () => {
  let auth: FakeAuthRepository
  let schools: FakeSchoolRepository
  let app: ReturnType<typeof createApp>
  let ctx: TestContext

  beforeEach(async () => {
    auth = new FakeAuthRepository()
    currentAuth = auth
    schools = new FakeSchoolRepository(auth)
    app = createApp({ authRepository: auth, schoolRepository: schools })
    ctx = await registerSchool(auth, schools, app, {
      schoolName: 'Green Valley Academy',
      email: 'admin@greenvalley.test',
    })
  })

  async function setupTeacher(className: string, email: string) {
    const response = await ctx.admin
      .post(`/api/schools/${ctx.schoolId}/teachers`)
      .set('Origin', TEST_ORIGIN)
      .send({ firstName: 'Class', lastName: 'Teacher', email, role: 'CLASS_TEACHER', className })

    expect(response.status).toBe(201)

    const { agent, response: loginResponse } = await login(app, email)
    expect(loginResponse.status).toBe(200)

    const classId = schools.classByName(ctx.schoolId, className).id

    const plan = buildAcademicYearPlan(academicStartYearFor(todayInCalendar()))
    const year = await schools.createAcademicYear(
      ctx.schoolId,
      { name: plan.name, startsOn: plan.startsOn, endsOn: plan.endsOn, isCurrent: true },
      { actorUserId: ctx.adminUserId },
    )

    async function postPupil(body: Record<string, unknown>) {
      return agent
        .post(`/api/schools/${ctx.schoolId}/pupils`)
        .set('Origin', TEST_ORIGIN)
        .send({ lastName: 'Mensah', classId, academicYearId: year.id, startedOn: year.startsOn, ...body })
    }

    return { agent, classId, year, postPupil }
  }

  it('returns the selected pupil performance history to the class teacher', async () => {
    const { agent, postPupil } = await setupTeacher(
      'Basic 2',
      'perf-teacher@greenvalley.test',
    )

    const created = await postPupil({ firstName: 'Ama', admissionNumber: 'PERF-001' })
    expect(created.status).toBe(201)
    const pupilId = created.body.data.pupil.id as string

    const response = await agent.get(
      `/api/schools/${ctx.schoolId}/pupils/${pupilId}/performance`,
    )
    expect(response.status).toBe(200)
    expect(response.body.data.performance).toMatchObject({
      pupilId,
      fullName: 'Ama Mensah',
    })
    expect(Array.isArray(response.body.data.performance.classes)).toBe(true)
  })

  it('rejects an unknown pupil with 404', async () => {
    const { agent } = await setupTeacher(
      'Basic 2',
      'perf-teacher-404@greenvalley.test',
    )

    const response = await agent.get(
      `/api/schools/${ctx.schoolId}/pupils/00000000-0000-4000-8000-000000000000/performance`,
    )
    expect(response.status).toBe(404)
  })

  it('blocks cross-school access to performance history', async () => {
    const other = await registerSchool(auth, schools, app, {
      schoolName: 'Riverside School',
      email: 'admin@riverside.test',
    })

    const { postPupil } = await setupTeacher(
      'Basic 2',
      'perf-teacher-isolation@greenvalley.test',
    )
    const created = await postPupil({ firstName: 'Kojo', admissionNumber: 'PERF-002' })
    expect(created.status).toBe(201)
    const pupilId = created.body.data.pupil.id as string

    const response = await other.admin.get(
      `/api/schools/${ctx.schoolId}/pupils/${pupilId}/performance`,
    )
    expect(response.status).toBe(403)
  })
})
