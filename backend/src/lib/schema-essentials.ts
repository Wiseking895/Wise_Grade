import { getPrismaClient } from './prisma.js'

/**
 * Columns that have historically drifted between the Prisma schema and the
 * production database. Each entry lists a table and the columns the running
 * application expects. When any column is missing, the deployed backend is
 * ahead of the database schema and will fail at runtime with a
 * "column does not exist" error, so the check fails loudly instead of letting
 * the mismatch reach a user.
 */
export const CRITICAL_SCHEMA_COLUMNS = [
  { table: 'School', columns: ['reopeningDate', 'closingDate'] },
  { table: 'ReportInput', columns: ['interest', 'conduct'] },
  { table: 'PasswordResetToken', columns: ['revokedAt'] },
] as const

export interface SchemaEssentialsResult {
  ok: boolean
  missing: Array<{ table: string; column: string }>
}

/**
 * Read-only schema-drift verification. Queries the PostgreSQL catalog for the
 * expected columns only — never application data — and reports exactly which
 * columns are absent. Used by the platform health check and available as a
 * deployment diagnostic; it is intentionally not run on every public request.
 *
 * Table and column names are compile-time constants, never user input, so they
 * are interpolated directly rather than passed as query parameters.
 */
export async function checkSchemaEssentials(): Promise<SchemaEssentialsResult> {
  const prisma = getPrismaClient()

  const pairs = CRITICAL_SCHEMA_COLUMNS.flatMap((entry) =>
    entry.columns.map((column) => `('${entry.table}', '${column}')`),
  ).join(', ')

  const rows = await prisma.$queryRawUnsafe<
    Array<{ table_name: string; column_name: string }>
  >(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (table_name, column_name) IN (${pairs})`,
  )

  const present = new Set(
    rows.map((row) => `${row.table_name}.${row.column_name}`),
  )

  const missing: Array<{ table: string; column: string }> = []

  for (const entry of CRITICAL_SCHEMA_COLUMNS) {
    for (const column of entry.columns) {
      if (!present.has(`${entry.table}.${column}`)) {
        missing.push({ table: entry.table, column })
      }
    }
  }

  return { ok: missing.length === 0, missing }
}
