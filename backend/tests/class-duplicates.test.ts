import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import {
  registrationBody,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from './helpers/auth-fixtures.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakeSchoolRepository } from './helpers/fake-school-repository.js'

/**
 * Duplicate-class regression suite.
 *
 * The production duplicate was caused by year-scoped lookups: a school-wide
 * class (`academicYearId = NULL`) and a year-specific class with the same name
 * were treated as different records. These tests pin the corrected rule: one
 * active class per normalized name per school, with distinct streams kept
 * separate, and no pupil, enrollment, assignment or historical data lost when a
 * duplicate is rejected.
 */

const DUPLICATE_MESSAGE =
  'This class already exists. You cannot create the same class twice.'

interface TestContext {
  app: ReturnType<typeof createApp>
  auth: FakeAuthRepository
  schools: FakeSchoolRepository
  admin: ReturnType<typeof request.agent>
  schoolId: string
  adminUserId: string
}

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
  schools.setSessionDates(schoolId, '2020-01-01', '2999-12-31')

  return { app, auth, schools, admin, schoolId, adminUserId }
}

function normalized(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

describe('duplicate class prevention', () => {
  let auth: FakeAuthRepository
  let schools: FakeSchoolRepository
  let app: ReturnType<typeof createApp>
  let ctx: TestContext

  beforeEach(async () => {
    auth = new FakeAuthRepository()
    schools = new FakeSchoolRepository(auth)
    app = createApp({ authRepository: auth, schoolRepository: schools })
    ctx = await registerSchool(auth, schools, app, {
      schoolName: 'Green Valley Academy',
      email: 'admin@greenvalley.test',
    })
  })

  function registerClass(
    target: TestContext,
    className: string,
    email: string,
    academicYearId?: string,
  ) {
    return target.admin
      .post(`/api/schools/${target.schoolId}/classes/register`)
      .set('Origin', TEST_ORIGIN)
      .send({
        className,
        ...(academicYearId ? { academicYearId } : {}),
        teacher: {
          firstName: 'Class',
          lastName: 'Teacher',
          email,
        },
      })
  }

  async function listClassNames(target: TestContext): Promise<string[]> {
    const response = await target.admin.get(
      `/api/schools/${target.schoolId}/classes`,
    )
    expect(response.status).toBe(200)

    return (response.body.data.classes as Array<{ name: string }>).map(
      (cls) => cls.name,
    )
  }

  function countNormalized(names: string[], target: string): number {
    return names.filter((name) => normalized(name) === normalized(target))
      .length
  }

  it('rejects creating the same class name twice', async () => {
    const audit = { actorUserId: ctx.adminUserId }

    // The seeded school-wide class is the legitimate record.
    await expect(
      schools.createClass(ctx.schoolId, { name: 'Basic 1' }, audit),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: DUPLICATE_MESSAGE,
    })

    // Registering the same name also leaves exactly one active record.
    const first = await registerClass(
      ctx,
      'Basic 3',
      'first-basic3@greenvalley.test',
    )
    expect(first.status).toBe(201)

    const second = await registerClass(
      ctx,
      'Basic 3',
      'second-basic3@greenvalley.test',
    )
    expect(second.status).toBe(409)

    expect(countNormalized(await listClassNames(ctx), 'Basic 3')).toBe(1)
  })

  it('rejects case variations of an existing class name', async () => {
    const first = await registerClass(
      ctx,
      'Basic 4',
      'first-basic4@greenvalley.test',
    )
    expect(first.status).toBe(201)

    const duplicate = await registerClass(
      ctx,
      'bAsIc 4',
      'second-basic4@greenvalley.test',
    )
    expect(duplicate.status).toBe(409)

    expect(countNormalized(await listClassNames(ctx), 'Basic 4')).toBe(1)
  })

  it('rejects whitespace variations of an existing class name', async () => {
    const first = await registerClass(
      ctx,
      'Basic 5',
      'first-basic5@greenvalley.test',
    )
    expect(first.status).toBe(201)

    const duplicate = await registerClass(
      ctx,
      '   Basic    5   ',
      'second-basic5@greenvalley.test',
    )
    expect(duplicate.status).toBe(409)

    expect(countNormalized(await listClassNames(ctx), 'Basic 5')).toBe(1)
  })

  it('keeps legitimate streams such as Basic 1 A and Basic 1 B separate', async () => {
    const streamA = await registerClass(
      ctx,
      'Basic 1 A',
      'stream-a@greenvalley.test',
    )
    const streamB = await registerClass(
      ctx,
      'Basic 1 B',
      'stream-b@greenvalley.test',
    )

    expect(streamA.status).toBe(201)
    expect(streamB.status).toBe(201)
    expect(streamA.body.data.class.id).not.toBe(streamB.body.data.class.id)

    const names = await listClassNames(ctx)
    expect(names).toContain('Basic 1 A')
    expect(names).toContain('Basic 1 B')
  })

  it('allows different schools to create the same class name independently', async () => {
    const other = await registerSchool(auth, schools, app, {
      schoolName: 'Riverside School',
      email: 'admin@riverside.test',
    })

    const ours = await registerClass(
      ctx,
      'Basic 1 A',
      'ours-stream@greenvalley.test',
    )
    const theirs = await registerClass(
      other,
      'Basic 1 A',
      'theirs-stream@riverside.test',
    )

    expect(ours.status).toBe(201)
    expect(theirs.status).toBe(201)
    expect(ours.body.data.class.id).not.toBe(theirs.body.data.class.id)
  })

  it('keeps legitimate zero-pupil classes visible with a zero count', async () => {
    const response = await ctx.admin.get(
      `/api/schools/${ctx.schoolId}/class-subject-counts`,
    )
    expect(response.status).toBe(200)

    const rows = response.body.data.classSubjectCounts as Array<{
      className: string
      pupilCount: number
      isArchived: boolean
    }>

    const basicOne = rows.find((row) => row.className === 'Basic 1')
    expect(basicOne).toMatchObject({
      pupilCount: 0,
      isArchived: false,
    })

    // The class list agrees.
    const classes = await ctx.admin.get(
      `/api/schools/${ctx.schoolId}/classes`,
    )
    const listed = (
      classes.body.data.classes as Array<{
        name: string
        pupilCount: number
      }>
    ).find((cls) => cls.name === 'Basic 1')
    expect(listed).toMatchObject({ pupilCount: 0 })
  })

  it('excludes archived duplicate records from the active class list', async () => {
    const audit = { actorUserId: ctx.adminUserId }

    const legacy = await schools.createClass(
      ctx.schoolId,
      { name: 'Legacy Class' },
      audit,
    )
    expect(legacy.isArchived).toBe(false)

    await schools.updateClass(
      ctx.schoolId,
      legacy.id,
      { isArchived: true },
      audit,
    )

    const activeNames = await listClassNames(ctx)
    expect(activeNames).not.toContain('Legacy Class')

    const counts = await ctx.admin.get(
      `/api/schools/${ctx.schoolId}/class-subject-counts`,
    )
    expect(
      (counts.body.data.classSubjectCounts as Array<{ className: string }>).some(
        (row) => row.className === 'Legacy Class',
      ),
    ).toBe(false)

    // The archived record is still accessible for history/audit.
    const archived = await ctx.admin.get(
      `/api/schools/${ctx.schoolId}/classes?includeArchived=true`,
    )
    expect(
      (archived.body.data.classes as Array<{ name: string }>).some(
        (cls) => cls.name === 'Legacy Class',
      ),
    ).toBe(true)
  })

  it('preserves pupils, enrollments, teacher assignments and class identity when a duplicate is rejected', async () => {
    const audit = { actorUserId: ctx.adminUserId }

    // Reuse the seeded Basic 2 class and assign its class teacher.
    const teacherRegistration = await registerClass(
      ctx,
      'Basic 2',
      'basic2-teacher@greenvalley.test',
    )
    expect(teacherRegistration.status).toBe(201)
    const classId = teacherRegistration.body.data.class.id as string
    const membershipId = teacherRegistration.body.data.teacher
      .membershipId as string

    const year = await schools.createAcademicYear(
      ctx.schoolId,
      {
        name: '2026/2027',
        startsOn: '2026-01-01',
        endsOn: '2026-12-31',
        isCurrent: true,
      },
      audit,
    )

    const pupil = await schools.createPupil(
      ctx.schoolId,
      {
        firstName: 'Ama',
        lastName: 'Mensah',
        admissionNumber: 'ADM-0001',
        classId,
        academicYearId: year.id,
        startedOn: '2026-01-05',
      },
      audit,
    )

    const classBefore = schools.classByName(ctx.schoolId, 'Basic 2')
    const enrollmentIdsBefore = [...schools.enrollments.keys()].sort()

    // A second registration of the same class is rejected and must not alter
    // the legitimate class, its pupils, enrollments or teacher assignment.
    const duplicate = await registerClass(
      ctx,
      'Basic 2',
      'another-basic2-teacher@greenvalley.test',
    )
    expect(duplicate.status).toBe(409)

    const classAfter = schools.classByName(ctx.schoolId, 'Basic 2')
    expect(classAfter.id).toBe(classBefore.id)
    expect(classAfter.createdAt.getTime()).toBe(classBefore.createdAt.getTime())
    expect(classAfter.isArchived).toBe(false)

    const pupils = await schools.listPupils({
      schoolId: ctx.schoolId,
      page: 1,
      pageSize: 50,
    })
    expect(pupils.items.map((item) => item.id)).toContain(pupil.id)

    expect([...schools.enrollments.keys()].sort()).toEqual(enrollmentIdsBefore)
    expect(
      [...schools.enrollments.values()].filter(
        (item) => item.pupilId === pupil.id && item.classId === classId,
      ),
    ).toHaveLength(1)

    const assignments = await schools.listTeacherAssignments(ctx.schoolId)
    expect(
      assignments.classTeachers.filter(
        (item) =>
          item.classId === classId &&
          item.membershipId === membershipId &&
          item.endedAt === null,
      ),
    ).toHaveLength(1)
  })

  it('reports correct on-roll pupil counts per class', async () => {
    const audit = { actorUserId: ctx.adminUserId }
    const basicTwo = schools.classByName(ctx.schoolId, 'Basic 2')

    const year = await schools.createAcademicYear(
      ctx.schoolId,
      {
        name: '2026/2027',
        startsOn: '2026-01-01',
        endsOn: '2026-12-31',
        isCurrent: true,
      },
      audit,
    )

    await schools.createPupil(
      ctx.schoolId,
      {
        firstName: 'Kofi',
        lastName: 'Boateng',
        admissionNumber: 'ADM-0002',
        classId: basicTwo.id,
        academicYearId: year.id,
        startedOn: '2026-01-05',
      },
      audit,
    )

    const counts = await ctx.admin.get(
      `/api/schools/${ctx.schoolId}/class-subject-counts`,
    )
    const rows = counts.body.data.classSubjectCounts as Array<{
      classId: string
      className: string
      pupilCount: number
    }>

    expect(rows.find((row) => row.classId === basicTwo.id)?.pupilCount).toBe(1)
    expect(rows.find((row) => row.className === 'Basic 1')?.pupilCount).toBe(0)
  })

  it('prevents cross-school users from manipulating another school classes', async () => {
    const other = await registerSchool(auth, schools, app, {
      schoolName: 'Riverside School',
      email: 'admin@riverside.test',
    })

    const crossSchoolRead = await ctx.admin.get(
      `/api/schools/${other.schoolId}/classes`,
    )
    expect(crossSchoolRead.status).toBe(403)

    const crossSchoolRegister = await registerClass(
      other,
      'Basic 1 C',
      'cross-tenant@greenvalley.test',
    )
    // The request is made with the other school's own admin agent, so it is
    // valid there. The cross-tenant attempt uses this school's admin instead.
    expect(crossSchoolRegister.status).toBe(201)

    const hijack = await ctx.admin
      .post(`/api/schools/${other.schoolId}/classes/register`)
      .set('Origin', TEST_ORIGIN)
      .send({
        className: 'Basic 1 D',
        teacher: {
          firstName: 'Cross',
          lastName: 'Tenant',
          email: 'hijack@greenvalley.test',
        },
      })
    expect(hijack.status).toBe(403)
  })

  it('does not require a seeded teacher password to prove duplicate isolation', async () => {
    // Guard against accidental password leakage in the duplicate response.
    const response = await registerClass(
      ctx,
      'Basic 6',
      'first-basic6@greenvalley.test',
    )
    expect(response.status).toBe(201)

    const duplicate = await registerClass(
      ctx,
      'BASIC 6',
      'second-basic6@greenvalley.test',
    )
    expect(duplicate.status).toBe(409)
    expect(JSON.stringify(duplicate.body)).not.toContain(TEST_PASSWORD)
  })
})
