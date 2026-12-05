import { PrismaPg } from '@prisma/adapter-pg'
import type { Express } from 'express'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { loadEnvFile } from '../../src/config/env-file.js'
import { PrismaClient } from '../../src/generated/prisma/client.js'
import type { SchoolRepository } from '../../src/schools/repository.js'
import {
  registrationBody,
  TEST_ORIGIN,
} from '../helpers/auth-fixtures.js'
import { assertSafeIntegrationTarget } from './target.js'

/**
 * Live duplicate-class integration suite.
 *
 * Covers the paths that need real PostgreSQL semantics: the school-wide
 * transaction-scoped advisory lock, the normalized duplicate lookup across
 * academic years, and the exact 409 message. It never touches the development
 * or production database and removes the school it creates.
 */

loadEnvFile(
  process.env.GRADELY_ENV_FILE ??
    fileURLToPath(new URL('../../.env', import.meta.url)),
)

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || undefined
const configuredDatabaseUrl = process.env.DATABASE_URL?.trim() || undefined
const runIntegration = testDatabaseUrl !== undefined

if (runIntegration) {
  assertSafeIntegrationTarget({
    testDatabaseUrl,
    databaseUrl: configuredDatabaseUrl,
    nodeEnv: process.env.NODE_ENV,
  })
}

const DUPLICATE_MESSAGE =
  'This class already exists. You cannot create the same class twice.'

describe.skipIf(!runIntegration)('class duplicate integration', () => {
  let app: Express
  let prisma: PrismaClient
  let repository: SchoolRepository
  let admin: ReturnType<typeof request.agent>
  let schoolId: string
  let adminUserId: string
  const createdSchoolIds: string[] = []
  const createdUserIds: string[] = []
  let counter = 0

  function nextSuffix(): string {
    counter += 1
    return `${Date.now().toString(36)}-${counter}-${Math.random()
      .toString(36)
      .slice(2, 8)}`
  }

  function registerClass(className: string, email: string) {
    return admin
      .post(`/api/schools/${schoolId}/classes/register`)
      .set('Origin', TEST_ORIGIN)
      .send({
        className,
        teacher: {
          firstName: 'Class',
          lastName: 'Teacher',
          email,
        },
      })
  }

  async function classNames(): Promise<string[]> {
    const rows = await prisma.schoolClass.findMany({
      where: { schoolId, isArchived: false },
      select: { name: true },
    })
    return rows.map((row) => row.name)
  }

  function normalized(value: string): string {
    return value.trim().replace(/\s+/g, ' ').toLowerCase()
  }

  beforeAll(async () => {
    assertSafeIntegrationTarget({
      testDatabaseUrl: testDatabaseUrl!,
      databaseUrl: configuredDatabaseUrl,
      nodeEnv: process.env.NODE_ENV,
    })

    process.env.DATABASE_URL = testDatabaseUrl

    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: testDatabaseUrl! }),
    })

    const { createApp } = await import('../../src/app.js')
    const { createPrismaSchoolRepository } = await import(
      '../../src/schools/prisma-repository.js'
    )

    repository = createPrismaSchoolRepository()
    app = createApp({
      loginRateLimit: { windowMs: 60_000, max: 1_000 },
      registrationRateLimit: { windowMs: 60_000, max: 1_000 },
      passwordResetRateLimit: { windowMs: 60_000, max: 1_000 },
    })

    const suffix = nextSuffix()
    admin = request.agent(app)
    const registration = await admin
      .post('/api/auth/register-school')
      .set('Origin', TEST_ORIGIN)
      .send(
        registrationBody({
          schoolName: `IT class duplicates ${suffix}`,
          firstName: 'Class',
          lastName: 'Admin',
          email: `it-class-dup-${suffix}@gradely-integration.test`,
        }),
      )

    expect(registration.status).toBe(201)
    schoolId = registration.body.data.school.id as string
    adminUserId = registration.body.data.user.id as string
    createdSchoolIds.push(schoolId)
    createdUserIds.push(adminUserId)

    await prisma.user.update({
      where: { id: adminUserId },
      data: { emailVerifiedAt: new Date(), emailVerificationRequired: false },
    })
  }, 60_000)

  afterAll(async () => {
    if (!prisma) {
      return
    }

    try {
      if (createdSchoolIds.length > 0) {
        await prisma.school.deleteMany({
          where: { id: { in: createdSchoolIds } },
        })
      }

      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        })
      }
    } finally {
      await prisma.$disconnect()
    }
  }, 30_000)

  it('returns the exact duplicate message for a school-wide name and its variants', async () => {
    const audit = { actorUserId: adminUserId }

    await expect(
      repository.createClass(schoolId, { name: 'Basic 1' }, audit),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: DUPLICATE_MESSAGE,
    })

    await expect(
      repository.createClass(schoolId, { name: '  bAsIc   1 ' }, audit),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: DUPLICATE_MESSAGE,
    })
  })

  it('does not create a second year-scoped record for an existing school-wide class', async () => {
    const before = (await classNames()).filter(
      (name) => normalized(name) === 'basic 1',
    )
    expect(before).toHaveLength(1)

    // Registering the same class name with a year association must reuse the
    // existing school-wide class, not create a second record.
    const response = await registerClass(
      'Basic 1',
      `it-class-dup-year-${nextSuffix()}@gradely-integration.test`,
    )

    // The seeded class already has no teacher, so this registration reuses it
    // and succeeds. Either way exactly one active Basic 1 remains.
    expect([201, 409]).toContain(response.status)

    const after = (await classNames()).filter(
      (name) => normalized(name) === 'basic 1',
    )
    expect(after).toHaveLength(1)
  })

  it('serializes concurrent creation of the same new class name', async () => {
    const className = `Concurrent ${nextSuffix()}`
    const suffix = nextSuffix()

    const [left, right] = await Promise.all([
      registerClass(
        className,
        `it-class-dup-race-a-${suffix}@gradely-integration.test`,
      ),
      registerClass(
        className,
        `it-class-dup-race-b-${suffix}@gradely-integration.test`,
      ),
    ])

    expect([left.status, right.status].sort()).toEqual([201, 409])

    const rows = await prisma.schoolClass.findMany({
      where: { schoolId, isArchived: false },
      select: { name: true },
    })
    expect(
      rows.filter((row) => normalized(row.name) === normalized(className)),
    ).toHaveLength(1)
  })

  it('keeps distinct streams separate in the real database', async () => {
    const suffix = nextSuffix()
    const streamA = await registerClass(
      'Basic 1 A',
      `it-class-dup-stream-a-${suffix}@gradely-integration.test`,
    )
    const streamB = await registerClass(
      'Basic 1 B',
      `it-class-dup-stream-b-${suffix}@gradely-integration.test`,
    )

    expect(streamA.status).toBe(201)
    expect(streamB.status).toBe(201)

    const names = await classNames()
    expect(names).toContain('Basic 1 A')
    expect(names).toContain('Basic 1 B')
  })
})
