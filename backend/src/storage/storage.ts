import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { env } from '../config/env.js'

export interface StoredObjectMetadata {
  key: string
  checksum: string
  byteSize: number
}

/**
 * Lightweight metadata returned by a non-destructive storage HEAD/stat probe.
 * `checksum` is the SHA-256 recorded when the object was uploaded, when the
 * backend is able to expose it; legacy objects may omit it.
 */
export interface StoredObjectStat {
  key: string
  byteSize: number
  checksum: string | null
}

export interface StorageRequestOptions {
  /** Aborts the in-flight object request (for example a worker deadline). */
  signal?: AbortSignal
  /** Per-request timeout. Defaults to 20 seconds. */
  timeoutMs?: number
}

export class StorageAbortError extends Error {
  readonly code = 'STORAGE_REQUEST_ABORTED'

  constructor(message = 'Storage request aborted') {
    super(message)
    this.name = 'AbortError'
  }
}

export class StorageTimeoutError extends Error {
  readonly code = 'STORAGE_REQUEST_TIMEOUT'

  constructor(message = 'Storage request timed out') {
    super(message)
    this.name = 'TimeoutError'
  }
}

const DEFAULT_STORAGE_TIMEOUT_MS = 20_000

export function isStorageAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }

  const value = error as { name?: unknown; code?: unknown }

  return (
    value.name === 'AbortError' ||
    value.name === 'TimeoutError' ||
    value.code === 'STORAGE_REQUEST_ABORTED' ||
    value.code === 'STORAGE_REQUEST_TIMEOUT'
  )
}

/**
 * Runs one storage operation with a hard local timeout and optional caller
 * abort signal. The race guarantees the caller regains control even if the
 * underlying SDK socket does not settle promptly after abort.
 */
async function runStorageRequest<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options?: StorageRequestOptions,
): Promise<T> {
  if (options?.signal?.aborted) {
    throw new StorageAbortError()
  }

  const controller = new AbortController()
  const timeoutMs = Math.max(
    1,
    Math.floor(options?.timeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS),
  )
  const timeoutError = new StorageTimeoutError()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined

  const abortPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(timeoutError)
      reject(timeoutError)
    }, timeoutMs)
    timer.unref?.()

    onAbort = () => {
      const reason =
        options?.signal?.reason instanceof Error
          ? options.signal.reason
          : new StorageAbortError()
      controller.abort(reason)
      reject(reason)
    }

    if (options?.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
    }
  })

  let request: Promise<T>

  try {
    request = operation(controller.signal)
  } catch (error) {
    cleanup()
    throw error
  }

  // If the timeout/abort wins the race, ensure a later SDK rejection is still
  // considered handled instead of surfacing as an unhandled rejection.
  void request.catch(() => undefined)

  try {
    return await Promise.race([request, abortPromise])
  } finally {
    cleanup()
  }

  function cleanup() {
    if (timer) {
      clearTimeout(timer)
    }

    if (options?.signal && onAbort) {
      options.signal.removeEventListener('abort', onAbort)
    }
  }
}

function normalizeEtagChecksum(value: unknown): string | null {
  if (typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value.trim())) {
    return value.trim().toLowerCase()
  }

  return null
}

function checksumFromHead(response: {
  Metadata?: Record<string, string>
  ChecksumSHA256?: string
}): string | null {
  const metadataChecksum = normalizeEtagChecksum(response.Metadata?.sha256)

  if (metadataChecksum) {
    return metadataChecksum
  }

  if (response.ChecksumSHA256) {
    try {
      const decoded = Buffer.from(response.ChecksumSHA256, 'base64')
      return decoded.length === 32 ? decoded.toString('hex') : null
    } catch {
      return null
    }
  }

  return null
}

export type StorageMode = 'r2' | 'local' | 'memory' | 'unconfigured'

/**
 * Result of a non-destructive storage probe. It never returns credentials,
 * bucket contents or object keys.
 */
export interface StorageHealth {
  mode: StorageMode
  ok: boolean
  message: string
}

/**
 * Private object storage boundary. No adapter returns or persists a public URL;
 * callers stream bytes through an authorized backend route.
 */
export interface StorageAdapter {
  putObject(
    key: string,
    data: Buffer,
    contentType: string,
    options?: StorageRequestOptions,
  ): Promise<StoredObjectMetadata>
  getObject(
    key: string,
    options?: StorageRequestOptions,
  ): Promise<Buffer | null>
  /** Non-destructive metadata check without downloading the object body. */
  statObject(
    key: string,
    options?: StorageRequestOptions,
  ): Promise<StoredObjectStat | null>
  deleteObject(key: string, options?: StorageRequestOptions): Promise<void>
  /** Non-destructive availability probe used by Platform Health. */
  healthCheck(): Promise<StorageHealth>
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function assertSafeStorageKey(key: string): string {
  const normalized = key.trim()

  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.startsWith('\\') ||
    normalized.includes('..') ||
    normalized.includes('\\') ||
    normalized.includes('\0')
  ) {
    throw new Error('Unsafe storage key')
  }

  return normalized
}

export class MemoryStorageAdapter implements StorageAdapter {
  private readonly objects = new Map<
    string,
    { data: Buffer; contentType: string }
  >()

  async putObject(
    key: string,
    data: Buffer,
    contentType: string,
    _options?: StorageRequestOptions,
  ): Promise<StoredObjectMetadata> {
    const safeKey = assertSafeStorageKey(key)
    this.objects.set(safeKey, { data: Buffer.from(data), contentType })
    return { key: safeKey, checksum: sha256(data), byteSize: data.length }
  }

  async getObject(
    key: string,
    _options?: StorageRequestOptions,
  ): Promise<Buffer | null> {
    const entry = this.objects.get(assertSafeStorageKey(key))
    return entry ? Buffer.from(entry.data) : null
  }

  async statObject(
    key: string,
    _options?: StorageRequestOptions,
  ): Promise<StoredObjectStat | null> {
    const safeKey = assertSafeStorageKey(key)
    const entry = this.objects.get(safeKey)

    if (!entry) {
      return null
    }

    return {
      key: safeKey,
      byteSize: entry.data.length,
      checksum: sha256(entry.data),
    }
  }

  async deleteObject(
    key: string,
    _options?: StorageRequestOptions,
  ): Promise<void> {
    this.objects.delete(assertSafeStorageKey(key))
  }

  async healthCheck(): Promise<StorageHealth> {
    return {
      mode: 'memory',
      ok: true,
      message: 'In-memory storage is available for this process.',
    }
  }

  /** Test-only inspection helper. */
  has(key: string): boolean {
    return this.objects.has(assertSafeStorageKey(key))
  }
}

export class LocalStorageAdapter implements StorageAdapter {
  constructor(
    private readonly root = resolve(process.cwd(), '.storage'),
  ) {}

  private pathFor(key: string): string {
    const safeKey = assertSafeStorageKey(key)
    const target = resolve(this.root, safeKey)

    if (!target.startsWith(`${resolve(this.root)}${sep}`)) {
      throw new Error('Storage key escapes the private storage root')
    }

    return target
  }

  async putObject(
    key: string,
    data: Buffer,
    _contentType: string,
    _options?: StorageRequestOptions,
  ): Promise<StoredObjectMetadata> {
    const target = this.pathFor(key)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data)
    return { key: assertSafeStorageKey(key), checksum: sha256(data), byteSize: data.length }
  }

  async getObject(
    key: string,
    _options?: StorageRequestOptions,
  ): Promise<Buffer | null> {
    try {
      return await readFile(this.pathFor(key))
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        return null
      }

      throw error
    }
  }

  async statObject(
    key: string,
    _options?: StorageRequestOptions,
  ): Promise<StoredObjectStat | null> {
    const safeKey = assertSafeStorageKey(key)

    try {
      const info = await stat(this.pathFor(safeKey))
      return {
        key: safeKey,
        byteSize: info.size,
        checksum: null,
      }
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        return null
      }

      throw error
    }
  }

  async deleteObject(
    key: string,
    _options?: StorageRequestOptions,
  ): Promise<void> {
    await rm(this.pathFor(key), { force: true })
  }

  async healthCheck(): Promise<StorageHealth> {
    try {
      await mkdir(this.root, { recursive: true })
      return {
        mode: 'local',
        ok: true,
        message: 'Local private storage directory is writable.',
      }
    } catch (error) {
      return {
        mode: 'local',
        ok: false,
        message: `Local private storage is unavailable: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      }
    }
  }
}

export class R2StorageAdapter implements StorageAdapter {
  private readonly client: S3Client

  constructor(
    private readonly config: {
      accountId: string
      accessKeyId: string
      secretAccessKey: string
      bucketName: string
    },
  ) {
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    })
  }

  async putObject(
    key: string,
    data: Buffer,
    contentType: string,
    options?: StorageRequestOptions,
  ): Promise<StoredObjectMetadata> {
    const safeKey = assertSafeStorageKey(key)
    const checksum = sha256(data)
    await runStorageRequest(
      (signal) =>
        this.client.send(
          new PutObjectCommand({
            Bucket: this.config.bucketName,
            Key: safeKey,
            Body: data,
            ContentType: contentType,
            ContentLength: data.length,
            CacheControl: 'private, no-store',
            Metadata: { sha256: checksum },
          }),
          { abortSignal: signal },
        ),
      options,
    )

    return { key: safeKey, checksum, byteSize: data.length }
  }

  async getObject(
    key: string,
    options?: StorageRequestOptions,
  ): Promise<Buffer | null> {
    const safeKey = assertSafeStorageKey(key)

    try {
      const response = await runStorageRequest(
        (signal) =>
          this.client.send(
            new GetObjectCommand({
              Bucket: this.config.bucketName,
              Key: safeKey,
            }),
            { abortSignal: signal },
          ),
        options,
      )

      if (!response.Body) {
        return null
      }

      return Buffer.from(await response.Body.transformToByteArray())
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'name' in error &&
        (error.name === 'NoSuchKey' || error.name === 'NotFound')
      ) {
        return null
      }

      throw error
    }
  }

  async statObject(
    key: string,
    options?: StorageRequestOptions,
  ): Promise<StoredObjectStat | null> {
    const safeKey = assertSafeStorageKey(key)

    try {
      const response = await runStorageRequest(
        (signal) =>
          this.client.send(
            new HeadObjectCommand({
              Bucket: this.config.bucketName,
              Key: safeKey,
            }),
            { abortSignal: signal },
          ),
        options,
      )

      if (typeof response.ContentLength !== 'number') {
        return null
      }

      return {
        key: safeKey,
        byteSize: response.ContentLength,
        checksum: checksumFromHead(response),
      }
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        ('name' in error || '$metadata' in error)
      ) {
        const name = 'name' in error ? String(error.name) : ''
        const status =
          '$metadata' in error
            ? (
                error as {
                  $metadata?: { httpStatusCode?: unknown }
                }
              ).$metadata?.httpStatusCode
            : undefined

        if (
          name === 'NoSuchKey' ||
          name === 'NotFound' ||
          status === 404
        ) {
          return null
        }
      }

      throw error
    }
  }

  async deleteObject(
    key: string,
    options?: StorageRequestOptions,
  ): Promise<void> {
    await runStorageRequest(
      (signal) =>
        this.client.send(
          new DeleteObjectCommand({
            Bucket: this.config.bucketName,
            Key: assertSafeStorageKey(key),
          }),
          { abortSignal: signal },
        ),
      options,
    )
  }

  async healthCheck(): Promise<StorageHealth> {
    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.config.bucketName }),
      )
      return {
        mode: 'r2',
        ok: true,
        message: 'Private R2 bucket is reachable with the configured credentials.',
      }
    } catch (error) {
      return {
        mode: 'r2',
        ok: false,
        message: `Private R2 bucket check failed: ${storageFailureMessage(error)}`,
      }
    }
  }
}

class UnconfiguredStorageAdapter implements StorageAdapter {
  private fail(): never {
    throw new Error(
      'Private R2 storage is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME before generating or serving report files.',
    )
  }

  async putObject(): Promise<StoredObjectMetadata> {
    return this.fail()
  }

  async getObject(): Promise<Buffer | null> {
    return this.fail()
  }

  async statObject(): Promise<StoredObjectStat | null> {
    return this.fail()
  }

  async deleteObject(): Promise<void> {
    this.fail()
  }

  async healthCheck(): Promise<StorageHealth> {
    return {
      mode: 'unconfigured',
      ok: false,
      message:
        'Private object storage is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME.',
    }
  }
}

/**
 * Maps an R2/HeadBucket failure to a fixed, administrator-safe message.
 *
 * The raw SDK error is deliberately never returned: it can contain the bucket
 * name, the endpoint host, the object key and request identifiers. Only the
 * error name and HTTP status code are used to choose a safe explanation.
 */
export function storageFailureMessage(error: unknown): string {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : ''

  let httpStatusCode: number | undefined

  if (error && typeof error === 'object' && '$metadata' in error) {
    const metadata = (error as { $metadata?: { httpStatusCode?: unknown } })
      .$metadata

    if (metadata && typeof metadata.httpStatusCode === 'number') {
      httpStatusCode = metadata.httpStatusCode
    }
  }

  if (name === 'NoSuchBucket' || httpStatusCode === 404) {
    return 'The configured private R2 bucket was not found. Check R2_BUCKET_NAME.'
  }

  if (name === 'InvalidAccessKeyId') {
    return 'The configured R2 access key ID was rejected. Check R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY.'
  }

  if (name === 'SignatureDoesNotMatch') {
    return 'The configured R2 secret access key was rejected. Check R2_SECRET_ACCESS_KEY.'
  }

  if (
    name === 'AccessDenied' ||
    name === 'Forbidden' ||
    httpStatusCode === 403
  ) {
    return 'The configured R2 credentials are not authorized to access the private bucket.'
  }

  if (
    name === 'TimeoutError' ||
    name === 'RequestTimeout' ||
    name === 'AbortError' ||
    name === 'ETIMEDOUT'
  ) {
    return 'The private R2 bucket check timed out. Check network access and try again.'
  }

  return 'The private R2 bucket could not be reached. Check the R2 configuration and the server logs.'
}

export type StorageDriver = 'auto' | 'r2' | 'local' | 'memory' | 'unconfigured'

export interface StorageCredentials {
  accountId: string
  accessKeyId: string
  secretAccessKey: string
  bucketName: string
}

export interface StorageFactoryOptions {
  nodeEnv?: string
  /**
   * Explicit adapter selection. `auto` keeps the production behaviour: R2 when
   * complete credentials are available, otherwise local storage outside
   * production and a loudly unconfigured adapter in production.
   */
  driver?: StorageDriver
  /**
   * Explicit credentials. Supplying this object — even an empty one — disables
   * the environment fallback completely, so callers can force an unconfigured
   * adapter without inheriting process credentials.
   */
  credentials?: Partial<StorageCredentials>
  localRoot?: string
}

/**
 * True when this process is an automated test run.
 *
 * Vitest sets both `NODE_ENV=test` and `VITEST=true`; checking both keeps the
 * guard effective even when a caller overrides `nodeEnv` explicitly.
 */
function isTestRuntime(nodeEnv: string): boolean {
  return (
    nodeEnv === 'test' ||
    Boolean(process.env.VITEST) ||
    process.env.VITEST_WORKER_ID !== undefined
  )
}

function hasCompleteCredentials(
  credentials: Partial<StorageCredentials>,
): credentials is StorageCredentials {
  return Boolean(
    credentials.accountId &&
      credentials.accessKeyId &&
      credentials.secretAccessKey &&
      credentials.bucketName,
  )
}

/**
 * Creates the private storage adapter.
 *
 * Safety rules:
 * - In a test runtime the environment is never consulted for credentials, so a
 *   developer's real `.env` cannot point automated tests at production R2.
 * - `auto` never selects R2 in a test runtime; tests must inject a
 *   `MemoryStorageAdapter` or explicitly request `driver: 'r2'` with explicit
 *   credentials.
 * - `driver: 'r2'` only ever uses `options.credentials`, never the environment.
 */
export function createStorageAdapter(
  options: StorageFactoryOptions = {},
): StorageAdapter {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV
  const testRuntime = isTestRuntime(nodeEnv)
  const driver = options.driver ?? 'auto'

  if (driver === 'memory') {
    return new MemoryStorageAdapter()
  }

  if (driver === 'unconfigured') {
    return new UnconfiguredStorageAdapter()
  }

  if (driver === 'local') {
    return new LocalStorageAdapter(options.localRoot)
  }

  // An explicitly supplied credentials object (even `{}`) always wins and
  // disables the environment fallback. A test runtime ignores the environment
  // entirely, which is what keeps the production bucket out of reach.
  const credentials: Partial<StorageCredentials> =
    options.credentials !== undefined
      ? options.credentials
      : testRuntime
        ? {}
        : {
            accountId: env.R2_ACCOUNT_ID,
            accessKeyId: env.R2_ACCESS_KEY_ID,
            secretAccessKey: env.R2_SECRET_ACCESS_KEY,
            bucketName: env.R2_BUCKET_NAME,
          }

  if (driver === 'r2') {
    return hasCompleteCredentials(credentials)
      ? new R2StorageAdapter(credentials)
      : new UnconfiguredStorageAdapter()
  }

  // Automatic selection. R2 is only considered outside a test runtime, so a
  // configured `.env` can never make an integration test use the live bucket.
  if (!testRuntime && hasCompleteCredentials(credentials)) {
    return new R2StorageAdapter(credentials)
  }

  if (nodeEnv === 'production') {
    return new UnconfiguredStorageAdapter()
  }

  if (testRuntime) {
    return new MemoryStorageAdapter()
  }

  return new LocalStorageAdapter(options.localRoot)
}

export function storageMode(): StorageMode {
  const adapter = createStorageAdapter()

  if (adapter instanceof R2StorageAdapter) {
    return 'r2'
  }

  if (adapter instanceof MemoryStorageAdapter) {
    return 'memory'
  }

  if (adapter instanceof LocalStorageAdapter) {
    return 'local'
  }

  return 'unconfigured'
}
