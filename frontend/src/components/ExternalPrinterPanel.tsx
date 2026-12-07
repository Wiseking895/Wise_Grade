import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Mail,
  MessageCircle,
  Printer,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import FormField from './FormField'
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  Panel,
  SelectField,
} from './ui'
import { ApiError } from '../lib/api'
import { formatDateTime } from '../lib/format'
import {
  createPrinterGrant,
  listPrinterGrants,
  reissuePrinterGrant,
  revokePrinterGrant,
} from '../printer/api'
import type {
  CreatedPrinterGrant,
  PrinterGrant,
  PrinterGrantStatus,
} from '../printer/types'

const VALIDITY_OPTIONS = [
  { days: 1, label: '1 day' },
  { days: 3, label: '3 days' },
  { days: 7, label: '7 days' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
  { days: 60, label: '60 days' },
  { days: 90, label: '90 days (maximum)' },
] as const

const MAX_VALIDITY_DAYS = 90

const STATUS_LABELS: Record<PrinterGrantStatus, string> = {
  active: 'Active',
  expired: 'Expired',
  revoked: 'Revoked',
}

function statusTone(
  status: PrinterGrantStatus,
): 'success' | 'warning' | 'neutral' {
  switch (status) {
    case 'active':
      return 'success'
    case 'expired':
      return 'warning'
    default:
      return 'neutral'
  }
}

function portalLink(): string {
  return `${window.location.origin}/printer-access`
}

function shareText(
  grant: CreatedPrinterGrant,
  schoolName: string,
  termLabel: string,
): string {
  return [
    `Wise Grade report printing for ${schoolName} (${termLabel}).`,
    '',
    `Open: ${portalLink()}`,
    `Access code: ${grant.accessCode}`,
    `Expires: ${formatDateTime(grant.expiresAt)}`,
    '',
    'This code is only for printing the released reports of this school and term. It can be revoked at any time.',
  ].join('\n')
}

async function copyText(text: string): Promise<void> {
  if (!navigator.clipboard) {
    throw new Error('Copying is not available in this browser.')
  }

  await navigator.clipboard.writeText(text)
}

interface ExternalPrinterPanelProps {
  schoolId: string
  schoolName: string
  academicYearId: string
  academicTermId: string
  termLabel: string
  readyCount: number
  excludedCount: number
}

/**
 * School-administrator management of External Printer Access.
 *
 * The raw access code is only rendered immediately after create or reissue.
 * The list below never shows a stored code because none is stored in plaintext.
 */
export default function ExternalPrinterPanel({
  schoolId,
  schoolName,
  academicYearId,
  academicTermId,
  termLabel,
  readyCount,
  excludedCount,
}: ExternalPrinterPanelProps) {
  const [grants, setGrants] = useState<PrinterGrant[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  const [printerName, setPrinterName] = useState('')
  const [validityDays, setValidityDays] = useState(7)
  const [creating, setCreating] = useState(false)
  const [createdGrant, setCreatedGrant] = useState<CreatedPrinterGrant | null>(
    null,
  )

  const [busyGrantId, setBusyGrantId] = useState<string | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<PrinterGrant | null>(null)
  const [reissueTarget, setReissueTarget] = useState<PrinterGrant | null>(null)

  useEffect(() => {
    // A different term must never keep showing the previous term's one-time code.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCreatedGrant(null)
    setNotice(null)
    setError(null)
    setPrinterName('')
  }, [academicTermId])

  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        setLoading(true)
        const response = await listPrinterGrants(schoolId, academicTermId)
        if (!cancelled) {
          setGrants(response.grants)
          setError(null)
        }
      } catch (cause) {
        if (!cancelled) {
          setError(
            cause instanceof ApiError
              ? cause.message
              : 'Could not load printer access for this term.',
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [schoolId, academicTermId, refreshKey])

  const handleCreate = useCallback(async () => {
    if (creating || readyCount === 0) {
      return
    }

    try {
      setCreating(true)
      setError(null)
      setNotice(null)
      // Compute the expiry at action time: rendering must stay pure, and the
      // validity window should start when the administrator creates the code.
      const expiresAt = new Date(
        Date.now() + Math.min(validityDays, MAX_VALIDITY_DAYS) * 86_400_000,
      )
      const response = await createPrinterGrant(schoolId, {
        academicYearId,
        academicTermId,
        printerName: printerName.trim() === '' ? null : printerName.trim(),
        expiresAt: expiresAt.toISOString(),
      })
      setCreatedGrant(response.grant)
      setGrants((current) => [response.grant, ...current])
      setNotice('Printer access created. Share the code before leaving this page.')
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : 'Could not create printer access. Please try again.',
      )
    } finally {
      setCreating(false)
    }
  }, [
    academicTermId,
    academicYearId,
    creating,
    printerName,
    readyCount,
    schoolId,
    validityDays,
  ])

  const handleReissue = useCallback(async () => {
    if (!reissueTarget) {
      return
    }

    const grant = reissueTarget
    try {
      setBusyGrantId(grant.id)
      setError(null)
      setNotice(null)
      const response = await reissuePrinterGrant(schoolId, grant.id)
      setCreatedGrant(response.grant)
      setGrants((current) =>
        current.map((item) =>
          item.id === response.grant.id ? response.grant : item,
        ),
      )
      setReissueTarget(null)
      setNotice(
        'A new code was issued. The previous code and any signed-in printer session no longer work.',
      )
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : 'Could not reissue this printer access code.',
      )
    } finally {
      setBusyGrantId(null)
    }
  }, [reissueTarget, schoolId])

  const handleRevoke = useCallback(async () => {
    if (!revokeTarget) {
      return
    }

    const grant = revokeTarget
    try {
      setBusyGrantId(grant.id)
      setError(null)
      setNotice(null)
      const response = await revokePrinterGrant(schoolId, grant.id)
      setGrants((current) =>
        current.map((item) =>
          item.id === response.grant.id ? response.grant : item,
        ),
      )
      setCreatedGrant((current) =>
        current?.id === response.grant.id ? null : current,
      )
      setRevokeTarget(null)
      setNotice('Printer access revoked immediately.')
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : 'Could not revoke this printer access grant.',
      )
    } finally {
      setBusyGrantId(null)
    }
  }, [revokeTarget, schoolId])

  return (
    <Panel className="border-gradely-blue/25 bg-gradely-blue/[0.02]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl bg-gradely-blue/10 text-gradely-navy">
            <Printer aria-hidden="true" className="size-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-gradely-text">
              External printer access
            </h2>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-gradely-muted">
              Give a trusted print shop its own secure, temporary access to the
              released reports for {termLabel}. The printer sees only this
              school&apos;s released reports and never gets a school account.
            </p>
          </div>
        </div>
        <Badge tone="info">
          <ShieldCheck aria-hidden="true" className="mr-1 size-3.5" />
          Restricted, revocable access
        </Badge>
      </div>

      {error ? (
        <div className="mt-4">
          <ErrorNotice message={error} />
        </div>
      ) : null}

      {notice ? (
        <p
          role="status"
          className="mt-4 rounded-xl border border-gradely-green/30 bg-gradely-green/10 px-3 py-2 text-sm font-medium text-[#137026]"
        >
          {notice}
        </p>
      ) : null}

      {readyCount === 0 ? (
        <p className="mt-4 rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 px-3 py-2 text-sm text-[#7a5400]">
          No released reports are available for this term yet. Generate and
          release the reports before creating printer access.
        </p>
      ) : null}

      {createdGrant ? (
        <section
          aria-labelledby="printer-code-heading"
          className="mt-5 rounded-2xl border border-gradely-green/30 bg-gradely-green/[0.06] p-4 sm:p-5"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3
                id="printer-code-heading"
                className="flex items-center gap-2 text-sm font-bold text-[#137026]"
              >
                <CheckCircle2 aria-hidden="true" className="size-4" />
                Share this access code now
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#137026]/80">
                This code is shown once and is not stored in readable form.
                If it is lost, reissue a new code.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCreatedGrant(null)}
              aria-label="Hide the access code"
              className="rounded-lg p-1.5 text-[#137026] hover:bg-gradely-green/10"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>

          <div className="mt-3 rounded-xl border border-gradely-green/20 bg-white px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-gradely-muted">
              Access code
            </p>
            <p className="mt-1 font-mono text-xl font-bold tracking-wider text-gradely-text select-all">
              {createdGrant.accessCode}
            </p>
            <p className="mt-1 text-xs text-gradely-muted">
              Portal: {portalLink()} · Expires{' '}
              {formatDateTime(createdGrant.expiresAt)}
            </p>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void copyText(createdGrant.accessCode).then(
                  () => setNotice('Access code copied.'),
                  () => setError('Could not copy the access code.'),
                )
              }}
            >
              <Copy aria-hidden="true" className="size-4" />
              Copy code
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void copyText(portalLink()).then(
                  () => setNotice('Portal link copied.'),
                  () => setError('Could not copy the portal link.'),
                )
              }}
            >
              <ExternalLink aria-hidden="true" className="size-4" />
              Copy link
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void copyText(
                  shareText(createdGrant, schoolName, termLabel),
                ).then(
                  () => setNotice('Share message copied.'),
                  () => setError('Could not copy the share message.'),
                )
              }}
            >
              <Copy aria-hidden="true" className="size-4" />
              Copy message
            </Button>
            <a
              href={`https://wa.me/?text=${encodeURIComponent(
                shareText(createdGrant, schoolName, termLabel),
              )}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-gradely-text shadow-sm hover:bg-gradely-light"
            >
              <MessageCircle aria-hidden="true" className="size-4" />
              WhatsApp
            </a>
            <a
              href={`mailto:?subject=${encodeURIComponent(
                `Report printing access for ${schoolName}`,
              )}&body=${encodeURIComponent(
                shareText(createdGrant, schoolName, termLabel),
              )}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-gradely-text shadow-sm hover:bg-gradely-light"
            >
              <Mail aria-hidden="true" className="size-4" />
              Email
            </a>
            {typeof navigator.share === 'function' ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  void navigator
                    .share({
                      title: `Report printing access for ${schoolName}`,
                      text: shareText(createdGrant, schoolName, termLabel),
                      url: portalLink(),
                    })
                    .catch(() => undefined)
                }}
              >
                <Share2 aria-hidden="true" className="size-4" />
                Share
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <section
          aria-labelledby="create-printer-access-heading"
          className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
        >
          <h3
            id="create-printer-access-heading"
            className="text-sm font-bold text-gradely-text"
          >
            Create printer access
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-gradely-muted">
            {readyCount} released report{readyCount === 1 ? '' : 's'} will be
            available
            {excludedCount > 0
              ? ` · ${excludedCount} report${
                  excludedCount === 1 ? '' : 's'
                } currently excluded`
              : ''}
            .
          </p>

          <div className="mt-4 space-y-4">
            <FormField
              label="Printer name (optional)"
              name="printerName"
              maxLength={120}
              value={printerName}
              placeholder="e.g. City Print & Copy"
              hint="Helps you tell multiple print shops apart."
              onChange={(event) => setPrinterName(event.target.value)}
            />
            <SelectField
              label="Access valid for"
              name="validityDays"
              value={validityDays}
              hint={`Access expires ${validityDays} day${
                validityDays === 1 ? '' : 's'
              } after you create it. It is mandatory to expire and can be revoked sooner.`}
              onChange={(event) =>
                setValidityDays(Number(event.target.value))
              }
            >
              {VALIDITY_OPTIONS.map((option) => (
                <option key={option.days} value={option.days}>
                  {option.label}
                </option>
              ))}
            </SelectField>
            <Button
              onClick={() => void handleCreate()}
              loading={creating}
              disabled={creating || readyCount === 0}
            >
              <Printer aria-hidden="true" className="size-4" />
              Create printer access code
            </Button>
          </div>
        </section>

        <section
          aria-labelledby="printer-grants-heading"
          className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3
                id="printer-grants-heading"
                className="text-sm font-bold text-gradely-text"
              >
                Access for this term
              </h3>
              <p className="mt-0.5 text-xs text-gradely-muted">
                {grants.length} grant{grants.length === 1 ? '' : 's'} issued
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setRefreshKey((current) => current + 1)}
              disabled={loading}
            >
              <RefreshCw
                aria-hidden="true"
                className={`size-4 ${loading ? 'animate-spin' : ''}`}
              />
              Refresh
            </Button>
          </div>

          <div className="mt-3">
            {loading ? (
              <LoadingPanel label="Loading printer access…" />
            ) : grants.length === 0 ? (
              <EmptyState
                icon={Printer}
                title="No printer access yet"
                description="Create a code when you are ready to send the released reports to an external print shop."
              />
            ) : (
              <ul className="divide-y divide-slate-100">
                {grants.map((grant) => (
                  <li
                    key={grant.id}
                    className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-gradely-text">
                          {grant.printerName ?? 'Unnamed printer'}
                        </p>
                        <p className="text-xs text-gradely-muted">
                          Created by {grant.createdByName} ·{' '}
                          {formatDateTime(grant.createdAt)}
                        </p>
                      </div>
                      <Badge tone={statusTone(grant.status)}>
                        {STATUS_LABELS[grant.status]}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gradely-muted">
                      <span>Expires {formatDateTime(grant.expiresAt)}</span>
                      <span>
                        Last used{' '}
                        {grant.lastAccessedAt
                          ? formatDateTime(grant.lastAccessedAt)
                          : 'never'}
                      </span>
                      <span>
                        {grant.accessCount} access
                        {grant.accessCount === 1 ? '' : 'es'}
                      </span>
                    </div>
                    {grant.status === 'active' ? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busyGrantId === grant.id}
                          onClick={() => setReissueTarget(grant)}
                        >
                          <RotateCcw aria-hidden="true" className="size-4" />
                          Reissue code
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busyGrantId === grant.id}
                          onClick={() => setRevokeTarget(grant)}
                        >
                          <Trash2 aria-hidden="true" className="size-4" />
                          Revoke
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={revokeTarget !== null}
        title="Revoke printer access?"
        description={
          revokeTarget
            ? `The code for ${revokeTarget.printerName ?? 'this printer'} and any printer session already signed in will stop working immediately. Reports already printed cannot be recalled.`
            : ''
        }
        confirmLabel="Revoke access"
        danger
        busy={busyGrantId !== null}
        onConfirm={() => void handleRevoke()}
        onCancel={() => setRevokeTarget(null)}
      />

      <ConfirmDialog
        open={reissueTarget !== null}
        title="Reissue the access code?"
        description={
          reissueTarget
            ? `A new code will be shown once. The current code for ${
                reissueTarget.printerName ?? 'this printer'
              } and every printer session using it will stop working immediately.`
            : ''
        }
        confirmLabel="Reissue code"
        busy={busyGrantId !== null}
        onConfirm={() => void handleReissue()}
        onCancel={() => setReissueTarget(null)}
      />
    </Panel>
  )
}
