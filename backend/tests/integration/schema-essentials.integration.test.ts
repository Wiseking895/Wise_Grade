import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { loadEnvFile } from '../../src/config/env-file.js'
import { PrismaClient } from '../../src/generated/prisma/client.js'
import {
  checkSchemaEssentials,
  CRITICAL_SCHEMA_COLUMNS,
} from '../../src/lib/schema-essentials.js'
import { assertSafeIntegrationTarget } from './target.js'

/**
 * Verifies the schema-drift guard against the migrated test database: every
 * column the running backend depends on (the ones that have historically gone
 * missing in production) must exist. This is the same check the platform
 * health endpoint performs, so a drift in the test database fails loudly here
 * before it can reach production.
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

describe.skipIf(!runIntegration)('schema essentials drift check', () => {
  let prisma: PrismaClient

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: testDatabaseUrl! }),
    })
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('reports every critical column as present in the migrated database', async () => {
    const result = await checkSchemaEssentials()

    expect(result.ok).toBe(true)
    expect(result.missing).toEqual([])
  })

  it('covers the two historically missing columns', () => {
    const all = CRITICAL_SCHEMA_COLUMNS.flatMap((entry) =>
      entry.columns.map((column) => `${entry.table}.${column}`),
    )

    expect(all).toContain('School.reopeningDate')
    expect(all).toContain('ReportInput.interest')
  })
})
