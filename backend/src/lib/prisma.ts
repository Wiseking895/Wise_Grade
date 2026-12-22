import { PrismaPg } from '@prisma/adapter-pg'
import type {
  SqlDriverAdapter,
  SqlMigrationAwareDriverAdapterFactory,
  Transaction,
} from '@prisma/driver-adapter-utils'
import { env } from '../config/env.js'
import { PrismaClient } from '../generated/prisma/client.js'
import { normalizeDatabaseUrl } from './database-url.js'

let prismaClient: PrismaClient | undefined

type AdapterFactory = SqlMigrationAwareDriverAdapterFactory
type ConnectedAdapter = SqlDriverAdapter
type AdapterTransaction = Transaction

/**
 * Serialises tasks so no two overlap. Used for interactive transactions: an
 * interactive transaction checks out exactly one `pg` client, and Prisma's
 * query interpreter may issue sibling relation loads (for example an `include`
 * with two relations) concurrently. Those must not overlap on that client or
 * `pg` emits `Calling client.query() when the client is already executing a
 * query is deprecated`. The returned promise still rejects individually, while
 * the queue itself always continues with the next task.
 */
function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve()

  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task, task)
    tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}

/**
 * Returns a transaction wrapper whose statements are executed strictly in
 * order on the single underlying client, including commit/rollback/savepoints.
 */
function serializeTransaction(
  transaction: AdapterTransaction,
): AdapterTransaction {
  const run = createSerialQueue()
  const serialized: AdapterTransaction = {
    provider: transaction.provider,
    adapterName: transaction.adapterName,
    options: transaction.options,
    queryRaw: (query) => run(() => transaction.queryRaw(query)),
    executeRaw: (query) => run(() => transaction.executeRaw(query)),
    commit: () => run(() => transaction.commit()),
    rollback: () => run(() => transaction.rollback()),
  }

  if (transaction.createSavepoint) {
    const createSavepoint = transaction.createSavepoint.bind(transaction)
    serialized.createSavepoint = (name) => run(() => createSavepoint(name))
  }
  if (transaction.rollbackToSavepoint) {
    const rollbackToSavepoint =
      transaction.rollbackToSavepoint.bind(transaction)
    serialized.rollbackToSavepoint = (name) =>
      run(() => rollbackToSavepoint(name))
  }
  if (transaction.releaseSavepoint) {
    const releaseSavepoint = transaction.releaseSavepoint.bind(transaction)
    serialized.releaseSavepoint = (name) =>
      run(() => releaseSavepoint(name))
  }

  return serialized
}

/**
 * Wraps the pg adapter connection so every interactive transaction gets a
 * serialized transaction context. Non-transaction queries keep using the pool
 * and are intentionally left untouched.
 */
function serializeTransactions(adapter: ConnectedAdapter): ConnectedAdapter {
  const serialized: ConnectedAdapter = {
    provider: adapter.provider,
    adapterName: adapter.adapterName,
    queryRaw: (query) => adapter.queryRaw(query),
    executeRaw: (query) => adapter.executeRaw(query),
    executeScript: (script) => adapter.executeScript(script),
    startTransaction: async (isolationLevel) =>
      serializeTransaction(await adapter.startTransaction(isolationLevel)),
    dispose: () => adapter.dispose(),
  }

  if (adapter.getConnectionInfo) {
    const getConnectionInfo = adapter.getConnectionInfo.bind(adapter)
    serialized.getConnectionInfo = () => getConnectionInfo()
  }

  return serialized
}

function createPgAdapter(factory: AdapterFactory): AdapterFactory {
  return {
    provider: factory.provider,
    adapterName: factory.adapterName,
    connect: async () => serializeTransactions(await factory.connect()),
    connectToShadowDb: async () =>
      serializeTransactions(await factory.connectToShadowDb()),
  }
}

/**
 * Raised when a database-backed feature is used before a connection string is
 * configured. The error handler maps it to a clear 503 instead of leaking a
 * driver stack trace or crashing the API.
 */
export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super(
      'DATABASE_URL is not configured. Copy .env.example to .env and set a PostgreSQL connection string before using the database.',
    )
    this.name = 'DatabaseNotConfiguredError'
  }
}

/**
 * Returns the shared Prisma Client, creating it on first use.
 *
 * This is intentionally lazy: importing this module (or starting the API) does
 * not open a database connection. Health checks and public pages must remain
 * usable without PostgreSQL or DATABASE_URL.
 */
export function getPrismaClient(): PrismaClient {
  if (!env.DATABASE_URL) {
    throw new DatabaseNotConfiguredError()
  }

  if (!prismaClient) {
    const adapter = createPgAdapter(
      new PrismaPg({
        connectionString: normalizeDatabaseUrl(env.DATABASE_URL),
        // Serverless instances are short-lived and Neon already multiplexes
        // connections. A small pool avoids exhausting the database while still
        // reusing connections across warm invocations of the same instance.
        max: env.DATABASE_POOL_MAX,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 30_000,
        allowExitOnIdle: true,
      }),
    )
    prismaClient = new PrismaClient({ adapter })
  }

  return prismaClient
}
