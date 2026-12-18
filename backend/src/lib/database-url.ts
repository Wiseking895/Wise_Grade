/**
 * Normalizes legacy PostgreSQL SSL modes without rewriting credentials.
 *
 * Newer `pg-connection-string` releases treat `prefer`, `require`, and
 * `verify-ca` as aliases for `verify-full` and emit a compatibility warning for
 * them. Rewriting those modes to `sslmode=verify-full` keeps the exact same
 * certificate and hostname verification behavior while silencing the warning.
 *
 * The rewrite is query-only string surgery so percent-encoded usernames,
 * passwords, database names, and unrelated parameters (such as Neon's
 * `channel_binding=require`) stay byte-for-byte untouched. When
 * `uselibpqcompat=true` explicitly requests legacy libpq semantics, the URL is
 * returned unchanged because those modes have different meanings there.
 */
const LEGACY_FULL_VERIFY_MODES = new Set(['prefer', 'require', 'verify-ca'])

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    return value
  }
}

export function normalizeDatabaseUrl(rawUrl: string): string {
  const queryStart = rawUrl.indexOf('?')

  if (queryStart < 0) {
    return rawUrl
  }

  const hashStart = rawUrl.indexOf('#', queryStart)
  const queryEnd = hashStart < 0 ? rawUrl.length : hashStart
  const prefix = rawUrl.slice(0, queryStart + 1)
  const query = rawUrl.slice(queryStart + 1, queryEnd)
  const suffix = hashStart < 0 ? '' : rawUrl.slice(hashStart)

  if (!query) {
    return rawUrl
  }

  const parameters = query.split('&')

  for (const parameter of parameters) {
    const equals = parameter.indexOf('=')

    if (equals < 0) {
      continue
    }

    if (
      safeDecode(parameter.slice(0, equals)) === 'uselibpqcompat' &&
      safeDecode(parameter.slice(equals + 1)) === 'true'
    ) {
      return rawUrl
    }
  }

  let changed = false
  const normalized = parameters.map((parameter) => {
    const equals = parameter.indexOf('=')

    if (equals < 0) {
      return parameter
    }

    if (safeDecode(parameter.slice(0, equals)) !== 'sslmode') {
      return parameter
    }

    const mode = safeDecode(parameter.slice(equals + 1)).toLowerCase()

    if (!LEGACY_FULL_VERIFY_MODES.has(mode)) {
      return parameter
    }

    changed = true
    return `${parameter.slice(0, equals + 1)}verify-full`
  })

  return changed ? `${prefix}${normalized.join('&')}${suffix}` : rawUrl
}
