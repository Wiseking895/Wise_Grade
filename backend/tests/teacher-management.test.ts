import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import {
  registrationBody,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from './helpers/auth-fixtures.js'
import { CaptureEmailService } from './helpers/capture-email-service.js'
import { FakeAuthRepository } from './helpers/fake-auth-repository.js'
import { FakeSchoolRepository } from './helpers/fake-school-repository.js'

/**
 * Administrator teacher management:
 * PATCH /api/schools/:schoolId/teachers/:membershipId
 * DELETE /api/schools/:schoolId/teachers/:membershipId
 *
 * These routes must normalize identity fields, never accept or return a
 * password, reject cross-tenant membership ids, report email dispatch honestly,
 * and soft-remove access without deleting the account or academic history.
 */

interface TestContext {
  app: ReturnType<typeof createApp>
  auth: FakeAuthRepository
  schools: FakeSchoolRepository
  email: CaptureEmailService
  admin: ReturnType<typeof request.agent>
  schoolId: string
  adminUserId: string
}

const SCHOOL_NAME = 'Green Valley Academy'
const ADMIN_EMAIL = 'admin@greenvalley.test'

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

  return {
    app,
    auth,
    schools,
    email: new CaptureEmailService(),
    admin,
    schoolId,
    adminUserId,
  }
}

describe('administrator teacher management', () => {
  let ctx: TestContext
  let sequence = 0

  beforeEach(async () => {
    const auth = new FakeAuthRepository()
    const schools = new FakeSchoolRepository(auth)
    const email = new CaptureEmailService()
    const app = createApp({
      authRepository: auth,
      schoolRepository: schools,
      emailService: email,
    })
    ctx = await registerSchool(auth, schools, app, {
      schoolName: SCHOOL_NAME,
      email: ADMIN_EMAIL,
    })
    ctx.email = email
  })

  function uniqueEmail(local = 'teacher') {
    sequence += 1
    return `${local}${sequence}@greenvalley.test`
  }

  async function registerClassTeacher(options: {
    email?: string
    className?: string
  } = {}) {
    const response = await ctx.admin
      .post(`/api/schools/${ctx.schoolId}/classes/register`)
      .set('Origin', TEST_ORIGIN)
      .send({
        className: options.className ?? 'Basic 1',
        level: null,
        academicYearId: null,
        teacher: {
          firstName: 'Ama',
          lastName: 'Mensah',
          email: options.email ?? uniqueEmail(),
          phone: null,
        },
      })

    expect(response.status).toBe(201)
    return response.body.data as {
      class: { id: string; name: string }
      teacher: {
        membershipId: string
        userId: string
        email: string
        firstName: string
        lastName: string
        status: string
      }
      accountCreated: boolean
      onboardingEmail: string
    }
  }

  async function createSecondSchool(): Promise<string> {
    const agent = request.agent(ctx.app)
    const response = await agent
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: 'Riverside Academy',
          email: `riverside-${sequence}@example.test`,
        }),
      )

    expect(response.status).toBe(201)
    const schoolId = response.body.data.school.id as string
    ctx.schools.seedSchool({
      id: schoolId,
      name: 'Riverside Academy',
      slug: response.body.data.school.slug,
      email: `riverside-${sequence}@example.test`,
    })

    return schoolId
  }

  function patchTeacher(
    membershipId: string,
    body: Record<string, unknown>,
    schoolId = ctx.schoolId,
  ) {
    return ctx.admin
      .patch(`/api/schools/${schoolId}/teachers/${membershipId}`)
      .set('Origin', TEST_ORIGIN)
      .send(body)
  }

  function deleteTeacher(
    membershipId: string,
    body: Record<string, unknown>,
    schoolId = ctx.schoolId,
  ) {
    return ctx.admin
      .delete(`/api/schools/${schoolId}/teachers/${membershipId}`)
      .set('Origin', TEST_ORIGIN)
      .send(body)
  }

  function restoreTeacher(
    membershipId: string,
    body: Record<string, unknown>,
    schoolId = ctx.schoolId,
  ) {
    return ctx.admin
      .post(`/api/schools/${schoolId}/teachers/${membershipId}/restore`)
      .set('Origin', TEST_ORIGIN)
      .send(body)
  }

  it('edits permitted teacher fields without changing the sign-in email', async () => {
    const teacher = await registerClassTeacher()
    ctx.email.messages.length = 0

    const response = await patchTeacher(teacher.teacher.membershipId, {
      firstName: ' Ama ',
      lastName: 'Owusu',
      phone: '+233241234567',
    })

    expect(response.status).toBe(200)
    expect(response.body.data.teacher).toMatchObject({
      firstName: 'Ama',
      lastName: 'Owusu',
      email: teacher.teacher.email,
      phone: '+233241234567',
    })
    expect(JSON.stringify(response.body)).not.toMatch(
      /password|temporaryPassword|token/i,
    )

    // The global identity is untouched and no email-change message is sent.
    expect(ctx.auth.getUserSnapshot(teacher.teacher.email)?.email).toBe(
      teacher.teacher.email,
    )
    expect(ctx.email.all('email-change-verification')).toHaveLength(0)
  })

  it('changes a teacher email in place and starts verification without a new account', async () => {
    const teacher = await registerClassTeacher()
    const newEmail = 'ama.renamed@greenvalley.test'
    await ctx.auth.setPasswordForTesting(teacher.teacher.email, TEST_PASSWORD)
    ctx.email.messages.length = 0

    const response = await patchTeacher(teacher.teacher.membershipId, {
      email: `  ${newEmail.toUpperCase()}  `,
    })

    expect(response.status).toBe(200)
    expect(response.body.data.emailChanged).toBe(true)
    expect(response.body.data.emailVerificationEmail).toBe('sent')
    expect(response.body.data.teacher).toMatchObject({
      membershipId: teacher.teacher.membershipId,
      userId: teacher.teacher.userId,
      email: newEmail,
      role: 'CLASS_TEACHER',
      firstName: 'Ama',
    })
    expect(JSON.stringify(response.body)).not.toMatch(
      /password|temporaryPassword|token/i,
    )

    // The same account was updated, not replaced. The new address is unverified
    // and the old address no longer identifies it.
    const account = ctx.auth.getUserSnapshot(newEmail)
    expect(account?.id).toBe(teacher.teacher.userId)
    expect(account?.emailVerificationRequired).toBe(true)
    expect(account?.emailVerifiedAt).toBeNull()
    expect(ctx.auth.getUserSnapshot(teacher.teacher.email)).toBeUndefined()

    // Membership, role, school and the active class assignment are preserved.
    const membership = ctx.auth.getMembershipById(teacher.teacher.membershipId)
    expect(membership?.userId).toBe(teacher.teacher.userId)
    expect(membership?.role).toBe('CLASS_TEACHER')
    expect(membership?.schoolId).toBe(ctx.schoolId)
    expect(membership?.status).toBe('ACTIVE')
    const assignments = await ctx.schools.listTeacherAssignments(ctx.schoolId)
    expect(
      assignments.classTeachers.some(
        (assignment) =>
          assignment.membershipId === teacher.teacher.membershipId &&
          assignment.endedAt === null,
      ),
    ).toBe(true)

    // The verification message goes to the new address, and the change is
    // audited against the account that was edited.
    const message = ctx.email.last('email-change-verification')
    expect(message?.to).toBe(newEmail)
    expect(message?.data).toMatchObject({
      previousEmail: teacher.teacher.email,
    })
    expect(
      ctx.schools.audits.some(
        (audit) =>
          audit.action === 'TEACHER_EMAIL_CHANGED' &&
          audit.entityId === teacher.teacher.userId,
      ),
    ).toBe(true)

    // The new address signs in. The old address no longer resolves to the
    // account, so it cannot be used for a password reset either.
    const loginNew = await request(ctx.app)
      .post('/api/auth/login')
      .set('Origin', TEST_ORIGIN)
      .send({ email: newEmail, password: TEST_PASSWORD })
    expect(loginNew.status).toBe(200)

    const loginOld = await request(ctx.app)
      .post('/api/auth/login')
      .set('Origin', TEST_ORIGIN)
      .send({ email: teacher.teacher.email, password: TEST_PASSWORD })
    expect(loginOld.status).toBe(401)

    const resetNew = await request(ctx.app)
      .post('/api/auth/password-reset/request')
      .set('Origin', TEST_ORIGIN)
      .send({ email: newEmail })
    expect(resetNew.status).toBe(202)
    expect(ctx.email.last('password-reset')?.to).toBe(newEmail)

    ctx.email.messages.length = 0
    const resetOld = await request(ctx.app)
      .post('/api/auth/password-reset/request')
      .set('Origin', TEST_ORIGIN)
      .send({ email: teacher.teacher.email })
    expect(resetOld.status).toBe(202)
    expect(ctx.email.all('password-reset')).toHaveLength(0)
  })

  it('updates a permitted field together with a new email in one request', async () => {
    const teacher = await registerClassTeacher()

    const response = await patchTeacher(teacher.teacher.membershipId, {
      firstName: 'Changed',
      email: 'mixed@greenvalley.test',
    })

    expect(response.status).toBe(200)
    expect(response.body.data.teacher).toMatchObject({
      firstName: 'Changed',
      email: 'mixed@greenvalley.test',
    })
    expect(
      ctx.auth.getUserSnapshot('mixed@greenvalley.test')?.firstName,
    ).toBe('Changed')
    expect(ctx.auth.getUserSnapshot(teacher.teacher.email)).toBeUndefined()
  })

  it('rejects an email that another account already owns without changing anything', async () => {
    const first = await registerClassTeacher({ email: uniqueEmail('owner') })
    const second = await registerClassTeacher({
      email: uniqueEmail('taken'),
      className: 'Basic 2',
    })
    ctx.email.messages.length = 0

    const response = await patchTeacher(first.teacher.membershipId, {
      email: second.teacher.email,
    })

    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('email_in_use')
    expect(ctx.auth.getUserSnapshot(first.teacher.email)?.email).toBe(
      first.teacher.email,
    )
    expect(ctx.auth.getUserSnapshot(second.teacher.email)?.id).toBe(
      second.teacher.userId,
    )
    expect(ctx.email.all('email-change-verification')).toHaveLength(0)
  })

  it('rejects an invalid email and denies the change to non-administrators', async () => {
    const teacher = await registerClassTeacher()
    await ctx.auth.setPasswordForTesting(teacher.teacher.email, TEST_PASSWORD)
    ctx.email.messages.length = 0

    const invalid = await patchTeacher(teacher.teacher.membershipId, {
      email: 'not-an-email',
    })
    expect(invalid.status).toBe(400)
    expect(ctx.auth.getUserSnapshot(teacher.teacher.email)?.email).toBe(
      teacher.teacher.email,
    )

    const teacherAgent = request.agent(ctx.app)
    const login = await teacherAgent
      .post('/api/auth/login')
      .set('Origin', TEST_ORIGIN)
      .send({ email: teacher.teacher.email, password: TEST_PASSWORD })
    expect(login.status).toBe(200)

    const denied = await teacherAgent
      .patch(
        `/api/schools/${ctx.schoolId}/teachers/${teacher.teacher.membershipId}`,
      )
      .set('Origin', TEST_ORIGIN)
      .send({ email: 'teacher-cannot@greenvalley.test' })
    expect(denied.status).toBe(403)
    expect(ctx.auth.getUserSnapshot(teacher.teacher.email)?.email).toBe(
      teacher.teacher.email,
    )
    expect(ctx.email.all('email-change-verification')).toHaveLength(0)
  })

  it('rejects a cross-school membership id for both edit and removal', async () => {
    const teacher = await registerClassTeacher()
    const otherSchoolId = await createSecondSchool()
    const otherMembershipId = await ctx.auth.addMembership(
      teacher.teacher.userId,
      otherSchoolId,
      'CLASS_TEACHER',
    )

    const edit = await patchTeacher(otherMembershipId, { firstName: 'Hijack' })
    expect(edit.status).toBe(404)
    expect(edit.body.error.code).toBe('teacher_not_found')

    const removal = await deleteTeacher(otherMembershipId, {
      confirmEmail: teacher.teacher.email,
    })
    expect(removal.status).toBe(404)
    expect(removal.body.error.code).toBe('teacher_not_found')

    expect(
      ctx.auth
        .listMembershipsForSchool(otherSchoolId)
        .find((membership) => membership.id === otherMembershipId)?.status,
    ).toBe('ACTIVE')
  })

  it('requires the exact current email before removing access', async () => {
    const teacher = await registerClassTeacher()

    const response = await deleteTeacher(teacher.teacher.membershipId, {
      confirmEmail: 'wrong@greenvalley.test',
    })

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('email_confirmation_mismatch')
    expect(
      ctx.auth.getMembershipById(teacher.teacher.membershipId)?.status,
    ).toBe('ACTIVE')
  })

  it('soft-removes one school membership and preserves the account and other-school access', async () => {
    const teacher = await registerClassTeacher()
    const otherSchoolId = await createSecondSchool()
    const otherMembershipId = await ctx.auth.addMembership(
      teacher.teacher.userId,
      otherSchoolId,
      'CLASS_TEACHER',
    )
    ctx.email.messages.length = 0

    const response = await deleteTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email.toUpperCase(),
      reason: 'Moved to another school',
    })

    expect(response.status).toBe(200)
    expect(response.body.data.teacher.status).toBe('SUSPENDED')
    expect(response.body.data.message).toMatch(/preserved/i)
    expect(JSON.stringify(response.body)).not.toMatch(
      /password|temporaryPassword/i,
    )

    // The account is not deleted and the other school's membership is intact.
    expect(ctx.auth.users.has(teacher.teacher.userId)).toBe(true)
    expect(
      ctx.auth
        .listMembershipsForSchool(otherSchoolId)
        .find((membership) => membership.id === otherMembershipId)?.status,
    ).toBe('ACTIVE')

    // This school's active assignments ended.
    const assignments = await ctx.schools.listTeacherAssignments(ctx.schoolId)
    expect(
      assignments.classTeachers.some(
        (assignment) =>
          assignment.membershipId === teacher.teacher.membershipId &&
          assignment.endedAt === null,
      ),
    ).toBe(false)

    // The school still lists the membership for audit, but as removed.
    const listed = (await ctx.schools.listTeachers(ctx.schoolId)).find(
      (item) => item.membershipId === teacher.teacher.membershipId,
    )
    expect(listed?.status).toBe('SUSPENDED')

    expect(
      ctx.schools.audits.some(
        (audit) => audit.action === 'TEACHER_MEMBERSHIP_REMOVED',
      ),
    ).toBe(true)
  })

  it('does not generate or email another password when a same-school teacher is reused', async () => {
    const email = uniqueEmail('reuse')
    const first = await registerClassTeacher({ email, className: 'Basic 2' })
    const firstMessages = ctx.email.all('teacher-credentials').length

    const second = await registerClassTeacher({
      email: email.toUpperCase(),
      className: 'Basic 3',
    })

    expect(second.accountCreated).toBe(false)
    expect(second.teacher.membershipId).toBe(first.teacher.membershipId)
    expect(second.onboardingEmail).toBe('not_sent')
    expect(ctx.email.all('teacher-credentials')).toHaveLength(firstMessages)
  })

  it('rejects an edit on a membership that was already removed', async () => {
    const teacher = await registerClassTeacher()
    await deleteTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email,
    })

    const response = await patchTeacher(teacher.teacher.membershipId, {
      firstName: 'Again',
    })

    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('teacher_inactive')
  })

  it('restores a suspended membership in this school only and audits the actor', async () => {
    const teacher = await registerClassTeacher()
    const otherSchoolId = await createSecondSchool()
    const otherMembershipId = await ctx.auth.addMembership(
      teacher.teacher.userId,
      otherSchoolId,
      'CLASS_TEACHER',
    )

    await deleteTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email,
    })

    const response = await restoreTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email.toUpperCase(),
      reason: 'Teacher returned',
    })

    expect(response.status).toBe(200)
    expect(response.body.data.teacher.status).toBe('ACTIVE')
    expect(response.body.data.message).toMatch(/this school only/i)
    expect(
      ctx.auth.getMembershipById(teacher.teacher.membershipId)?.status,
    ).toBe('ACTIVE')

    // The other school is untouched.
    expect(
      ctx.auth
        .listMembershipsForSchool(otherSchoolId)
        .find((membership) => membership.id === otherMembershipId)?.status,
    ).toBe('ACTIVE')

    // Restoration is audited with the acting membership and timestamp.
    const audit = ctx.schools.audits.find(
      (entry) => entry.action === 'TEACHER_MEMBERSHIP_RESTORED',
    )
    expect(audit).toBeDefined()
    expect(audit?.metadata).toMatchObject({
      userId: teacher.teacher.userId,
      reason: 'Teacher returned',
      recreatedAssignments: false,
    })

    // Ended class assignments are not silently recreated.
    const assignments = await ctx.schools.listTeacherAssignments(ctx.schoolId)
    expect(
      assignments.classTeachers.some(
        (assignment) =>
          assignment.membershipId === teacher.teacher.membershipId,
      ),
    ).toBe(false)
  })

  it('requires the exact current email before restoring access', async () => {
    const teacher = await registerClassTeacher()
    await deleteTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email,
    })

    const response = await restoreTeacher(teacher.teacher.membershipId, {
      confirmEmail: 'wrong@greenvalley.test',
    })

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('email_confirmation_mismatch')
    expect(
      ctx.auth.getMembershipById(teacher.teacher.membershipId)?.status,
    ).toBe('SUSPENDED')
  })

  it('rejects restoring a membership that is already active', async () => {
    const teacher = await registerClassTeacher()

    const response = await restoreTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email,
    })

    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('teacher_already_active')
  })

  it('never allows the teacher directory to be cached', async () => {
    await registerClassTeacher()

    const response = await ctx.admin
      .get(`/api/schools/${ctx.schoolId}/teachers`)
      .set('Origin', TEST_ORIGIN)

    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it('rejects a cross-school membership id when restoring', async () => {
    const teacher = await registerClassTeacher()
    const otherSchoolId = await createSecondSchool()
    const otherMembershipId = await ctx.auth.addMembership(
      teacher.teacher.userId,
      otherSchoolId,
      'CLASS_TEACHER',
    )

    const response = await restoreTeacher(otherMembershipId, {
      confirmEmail: teacher.teacher.email,
    })

    expect(response.status).toBe(404)
    expect(response.body.error.code).toBe('teacher_not_found')
    expect(
      ctx.auth.getMembershipById(otherMembershipId)?.status,
    ).toBe('ACTIVE')
  })

  it('refuses to restore a deleted account without platform review', async () => {
    const teacher = await registerClassTeacher()
    await deleteTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email,
    })
    ctx.auth.markUserDeleted(teacher.teacher.userId)

    const response = await restoreTeacher(teacher.teacher.membershipId, {
      confirmEmail: teacher.teacher.email,
    })

    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('account_not_restorable')
    expect(
      ctx.auth.getMembershipById(teacher.teacher.membershipId)?.status,
    ).toBe('SUSPENDED')
  })
})
