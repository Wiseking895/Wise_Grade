import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileText,
  KeyRound,
  Loader2,
  LogOut,
  Printer,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import AuthLayout from '../components/AuthLayout'
import FormField from '../components/FormField'
import {
  Badge,
  Button,
  EmptyState,
  ErrorNotice,
  LoadingPanel,
  Panel,
  SelectField,
} from '../components/ui'
import { ApiError } from '../lib/api'
import {
  downloadBlob,
  openBlobForPrint,
  openPrintWindow,
} from '../lib/download'
import { formatDateTime } from '../lib/format'
import {
  createPrinterArchiveJob,
  downloadPrinterArchiveJob,
  enterPrinterAccessCode,
  fetchPrinterPrint,
  getPrinterArchiveJob,
  getPrinterClasses,
  getPrinterPlan,
  getPrinterSession,
  logoutPrinter,
  printerLogoSrc,
  retryPrinterArchiveJob,
} from '../printer/api'
import type {
  PrinterArchiveJob,
  PrinterClass,
  PrinterPlan,
  PrinterSession,
} from '../printer/types'

type PortalState = 'checking' | 'code' | 'active'

const DENIED_FALLBACK =
  'This access code is invalid, has expired, or has been revoked'

function sessionError(cause: unknown): string {
  if (cause instanceof ApiError) {
    return cause.message
  }

  return 'Could not open the printer workspace. Please try again.'
}

function planSummary(plan: PrinterPlan | null): string {
  if (!plan) return 'Checking released reports…'

  const included = `${plan.included.length} ready`
  const excluded =
    plan.excluded.length > 0 ? ` · ${plan.excluded.length} excluded` : ''

  return included + excluded
}

/**
 * Public External Printer portal.
 *
 * This page is intentionally outside the authenticated application shell. A
 * print shop enters the one-time code an administrator shared, and the server
 * grants only a short-lived, revocable printer session scoped to one school,
 * academic year and term. No account, membership or dashboard is created.
 */
export default function PrinterAccessPage() {
  const [portalState, setPortalState] = useState<PortalState>('checking')
  const [session, setSession] = useState<PrinterSession | null>(null)

  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [classes, setClasses] = useState<PrinterClass[]>([])
  const [classId, setClassId] = useState('')
  const [plan, setPlan] = useState<PrinterPlan | null>(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)
  const [planRefreshKey, setPlanRefreshKey] = useState(0)

  const [printBusy, setPrintBusy] = useState(false)
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [archiveJob, setArchiveJob] = useState<PrinterArchiveJob | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const [logoFailed, setLogoFailed] = useState(false)

  const archiveJobPending =
    archiveJob !== null &&
    ['PREPARING', 'COLLECTING', 'COMPRESSING'].includes(archiveJob.status)

  const clearArchiveJob = useCallback(() => {
    setArchiveJob(null)
    try {
      window.sessionStorage.removeItem('gradely.printer.archive.job')
    } catch {
      // Storage can be unavailable in privacy modes; polling state still works.
    }
  }, [])

  const resetWorkspace = useCallback(() => {
    setSession(null)
    setClasses([])
    setClassId('')
    setPlan(null)
    setPlanError(null)
    setActionError(null)
    setActionNotice(null)
    setLogoFailed(false)
    clearArchiveJob()
    setPortalState('code')
  }, [clearArchiveJob])

  // Restore an existing printer session on load. A missing or expired session
  // simply shows the code form; it is not an error the printer needs to see.
  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        const response = await getPrinterSession()
        if (!cancelled) {
          setSession(response.session)
          setPortalState('active')
        }
      } catch {
        if (!cancelled) {
          setPortalState('code')
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  // Load the classes and the released-report plan once a session exists.
  useEffect(() => {
    if (portalState !== 'active' || !session) {
      return
    }

    let cancelled = false

    void (async () => {
      try {
        const response = await getPrinterClasses()
        if (!cancelled) {
          setClasses(response.classes)
        }
      } catch (cause) {
        if (!cancelled) {
          if (cause instanceof ApiError && cause.status === 401) {
            resetWorkspace()
            return
          }
          setPlanError(sessionError(cause))
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [portalState, session, resetWorkspace])

  useEffect(() => {
    if (portalState !== 'active' || !session) {
      return
    }

    let cancelled = false

    void (async () => {
      try {
        setPlanLoading(true)
        setPlanError(null)
        const response = await getPrinterPlan(classId || undefined)
        if (!cancelled) {
          setPlan(response.plan)
        }
      } catch (cause) {
        if (!cancelled) {
          setPlan(null)
          if (cause instanceof ApiError && cause.status === 401) {
            resetWorkspace()
            return
          }
          setPlanError(
            cause instanceof ApiError
              ? cause.message
              : 'Could not check the released reports for this term.',
          )
        }
      } finally {
        if (!cancelled) setPlanLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [portalState, session, classId, planRefreshKey, resetWorkspace])

  // Restore a persisted archive job after a reload so a closable browser tab
  // can reconnect to the same server-side packaging job.
  useEffect(() => {
    if (portalState !== 'active' || !session || archiveJob) {
      return
    }

    let storedId: string | null = null

    try {
      storedId = window.sessionStorage.getItem('gradely.printer.archive.job')
    } catch {
      storedId = null
    }

    if (!storedId) return

    let cancelled = false

    void (async () => {
      try {
        const response = await getPrinterArchiveJob(storedId)
        if (!cancelled) setArchiveJob(response.job)
      } catch {
        if (!cancelled) clearArchiveJob()
      }
    })()

    return () => {
      cancelled = true
    }
  }, [portalState, session, archiveJob, clearArchiveJob])

  // Poll only persisted server progress while the durable job is active.
  useEffect(() => {
    if (
      portalState !== 'active' ||
      !session ||
      !archiveJob ||
      !['PREPARING', 'COLLECTING', 'COMPRESSING'].includes(archiveJob.status)
    ) {
      return
    }

    let cancelled = false
    const jobId = archiveJob.id

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await getPrinterArchiveJob(jobId)
          if (!cancelled) setArchiveJob(response.job)
        } catch (cause) {
          if (cancelled) return
          if (cause instanceof ApiError && cause.status === 401) {
            resetWorkspace()
            setFormError(DENIED_FALLBACK)
            return
          }
          if (cause instanceof ApiError && cause.status === 404) {
            clearArchiveJob()
            return
          }
          setActionError(
            cause instanceof Error
              ? cause.message
              : 'Could not check archive progress.',
          )
        }
      })()
    }, 1500)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [portalState, session, archiveJob, resetWorkspace, clearArchiveJob])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (submitting) return

    setFormError(null)
    setCodeError(null)

    const entered = code.trim()

    if (entered === '') {
      setCodeError('Enter the access code the school shared with you.')
      return
    }

    try {
      setSubmitting(true)
      const response = await enterPrinterAccessCode(entered)
      setSession(response.session)
      setPortalState('active')
      setCode('')
    } catch (cause) {
      setFormError(sessionError(cause))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleLogout() {
    if (logoutBusy) return

    try {
      setLogoutBusy(true)
      await logoutPrinter()
    } catch {
      // Even if the request fails, clear the local view; the cookie is
      // HttpOnly and the session may already be gone.
    } finally {
      setLogoutBusy(false)
      resetWorkspace()
    }
  }

  async function handlePrint() {
    if (printBusy || !session) return

    // Open the tab inside the click gesture so popup blockers allow it, then
    // fetch the combined PDF and load it into that tab.
    const printWindow = openPrintWindow()

    try {
      setPrintBusy(true)
      setActionError(null)
      setActionNotice(null)
      const bundle = await fetchPrinterPrint(classId || undefined)
      const opened = openBlobForPrint(bundle.blob, printWindow)

      if (!opened) {
        setActionError('Allow pop-ups to open the reports for printing.')
        return
      }

      const parts = [
        `Opened ${bundle.includedCount ?? 'all'} report${
          bundle.includedCount === 1 ? '' : 's'
        } in one print view`,
      ]

      if (bundle.excludedCount > 0) {
        parts.push(`${bundle.excludedCount} excluded`)
      }

      setActionNotice(`${parts.join(' · ')}. Each pupil starts on a new page.`)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        resetWorkspace()
        setFormError(DENIED_FALLBACK)
        return
      }
      setActionError(
        cause instanceof Error
          ? cause.message
          : 'Could not prepare the reports for printing.',
      )
    } finally {
      setPrintBusy(false)
    }
  }

  function persistArchiveJob(job: PrinterArchiveJob | null) {
    setArchiveJob(job)
    try {
      if (job) {
        window.sessionStorage.setItem('gradely.printer.archive.job', job.id)
      } else {
        window.sessionStorage.removeItem('gradely.printer.archive.job')
      }
    } catch {
      // Ignore storage failures; the in-memory job still drives polling.
    }
  }

  function handleDownloadError(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 401) {
      resetWorkspace()
      setFormError(DENIED_FALLBACK)
      return
    }
    setActionError(
      cause instanceof Error
        ? cause.message
        : 'Could not prepare the report archive.',
    )
  }

  async function downloadCompletedJob(job: PrinterArchiveJob) {
    if (!job.downloadToken) {
      const fresh = await getPrinterArchiveJob(job.id)
      setArchiveJob(fresh.job)
      if (!fresh.job.downloadToken) {
        throw new Error('The archive download link is not ready. Try again.')
      }
      job = fresh.job
    }

    const bundle = await downloadPrinterArchiveJob(job.id, job.downloadToken!)
    downloadBlob(bundle.blob, bundle.fileName ?? job.fileName)
    setActionNotice(
      `Downloaded ${bundle.includedCount ?? job.includedCount} report${
        (bundle.includedCount ?? job.includedCount) === 1 ? '' : 's'
      } as a ZIP of individual PDFs.`,
    )

    try {
      const refreshed = await getPrinterArchiveJob(job.id)
      setArchiveJob(refreshed.job)
    } catch {
      // The download itself succeeded; a transient status refresh is harmless.
    }
  }

  async function handleDownload() {
    if (downloadBusy || !session) return

    try {
      setDownloadBusy(true)
      setActionError(null)
      setActionNotice(null)

      if (archiveJob?.ready && archiveJob.status !== 'EXPIRED') {
        await downloadCompletedJob(archiveJob)
        return
      }

      if (archiveJob && archiveJobPending) {
        return
      }

      // Expired jobs are replaced by a fresh creation; failed jobs use Retry.
      if (archiveJob?.status === 'FAILED') {
        return
      }

      const response = await createPrinterArchiveJob(classId || undefined)
      persistArchiveJob(response.job)

      if (response.job.ready && response.job.downloadToken) {
        await downloadCompletedJob(response.job)
        return
      }

      setActionNotice(
        `${response.job.stage}. You can close this page and return later; progress is saved for this printer session.`,
      )
    } catch (cause) {
      handleDownloadError(cause)
    } finally {
      setDownloadBusy(false)
    }
  }

  async function handleRetryArchive() {
    if (downloadBusy || !archiveJob || !session) return

    try {
      setDownloadBusy(true)
      setActionError(null)
      setActionNotice(null)
      const response = await retryPrinterArchiveJob(archiveJob.id)
      persistArchiveJob(response.job)
      if (response.job.ready && response.job.downloadToken) {
        await downloadCompletedJob(response.job)
        return
      }
      setActionNotice(
        `${response.job.stage}. The archive is being prepared again.`,
      )
    } catch (cause) {
      handleDownloadError(cause)
    } finally {
      setDownloadBusy(false)
    }
  }

  if (portalState === 'checking') {
    return (
      <AuthLayout
        title="Printer access"
        subtitle="Checking your printer session…"
      >
        <div className="flex items-center justify-center py-8 text-gradely-muted">
          <Loader2 aria-hidden="true" className="size-6 animate-spin" />
        </div>
      </AuthLayout>
    )
  }

  if (portalState === 'code' || !session) {
    return (
      <AuthLayout
        title="Printer access"
        subtitle="Enter the temporary access code a school administrator shared with you. It opens only that school's released reports for one academic term."
      >
        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          {formError ? (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {formError}
            </div>
          ) : null}

          <FormField
            label="Access code"
            name="code"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            required
            value={code}
            error={codeError ?? undefined}
            hint="Enter the code exactly as shared. Letter case and dashes do not matter."
            onChange={(event) => {
              setCode(event.target.value)
              if (codeError) setCodeError(null)
              if (formError) setFormError(null)
            }}
          />

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradely-navy px-4 py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-gradely-blue disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? (
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              <KeyRound aria-hidden="true" className="size-4" />
            )}
            {submitting ? 'Checking code…' : 'Open printer workspace'}
          </button>

          <p className="flex items-start gap-2 text-xs leading-relaxed text-gradely-muted">
            <ShieldCheck
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-gradely-green"
            />
            This is a restricted printer session. It cannot access school
            accounts, and the school can revoke it at any time.
          </p>
        </form>
      </AuthLayout>
    )
  }

  const showLogo = !logoFailed && session.school.id
  const canAct = plan !== null && plan.included.length > 0 && !planLoading

  return (
    <div className="min-h-screen bg-gradely-light">
      <header className="border-b border-slate-200 bg-gradely-white">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            {showLogo ? (
              <img
                src={printerLogoSrc()}
                alt=""
                crossOrigin="use-credentials"
                onError={() => setLogoFailed(true)}
                className="size-11 rounded-xl border border-slate-200 bg-white object-contain p-1"
              />
            ) : (
              <span className="flex size-11 items-center justify-center rounded-xl bg-gradely-blue/10 text-gradely-navy">
                <Printer aria-hidden="true" className="size-5" />
              </span>
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-gradely-text">
                {session.school.name}
              </p>
              <p className="truncate text-xs text-gradely-muted">
                {session.academicYear.name} · {session.academicTerm.name}
                {session.printerName ? ` · ${session.printerName}` : ''}
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={logoutBusy}
            onClick={() => void handleLogout()}
          >
            <LogOut aria-hidden="true" className="size-4" />
            Exit
          </Button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl space-y-5 px-5 py-6 sm:px-8 sm:py-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-gradely-navy sm:text-2xl">
              Print released reports
            </h1>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-gradely-muted">
              These are the reports the school has released for this term. Print
              the combined PDF or download a ZIP of individual pupil PDFs.
            </p>
          </div>
          <Badge tone="info">
            <ShieldCheck aria-hidden="true" className="mr-1 size-3.5" />
            Access expires {formatDateTime(session.expiresAt)}
          </Badge>
        </div>

        {formError ? <ErrorNotice message={formError} /> : null}
        {actionError ? <ErrorNotice message={actionError} /> : null}

        {actionNotice ? (
          <p
            role="status"
            className="flex items-center gap-2 rounded-2xl border border-gradely-green/30 bg-gradely-green/10 px-4 py-3 text-sm font-semibold text-[#137026]"
          >
            <CheckCircle2 aria-hidden="true" className="size-4" />
            {actionNotice}
          </p>
        ) : null}

        <Panel>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="w-full max-w-sm">
              <SelectField
                label="Class filter"
                value={classId}
                onChange={(event) => {
                  setClassId(event.target.value)
                  clearArchiveJob()
                  setActionError(null)
                  setActionNotice(null)
                }}
                hint="Leave on all classes to print the whole term."
              >
                <option value="">All classes</option>
                {classes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </SelectField>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setPlanRefreshKey((current) => current + 1)}
              disabled={planLoading}
            >
              <RefreshCw
                aria-hidden="true"
                className={`size-4 ${planLoading ? 'animate-spin' : ''}`}
              />
              Refresh
            </Button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={plan && plan.excluded.length > 0 ? 'warning' : 'success'}>
              {planSummary(plan)}
            </Badge>
            {plan ? (
              <span className="text-xs text-gradely-muted">
                {plan.totalCards} report card
                {plan.totalCards === 1 ? '' : 's'} in this term
                {classId ? ' (filtered class)' : ''}
              </span>
            ) : null}
          </div>

          {planError ? (
            <div className="mt-4">
              <ErrorNotice
                message={planError}
                onRetry={() => setPlanRefreshKey((current) => current + 1)}
              />
            </div>
          ) : null}

          {plan && plan.excluded.length > 0 ? (
            <div className="mt-4 rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-[#7a5400]">
                <AlertTriangle aria-hidden="true" className="size-4" />
                {plan.excluded.length} report
                {plan.excluded.length === 1 ? '' : 's'} cannot be printed
              </p>
              <ul className="mt-2 space-y-1 text-xs text-[#7a5400]">
                {plan.excluded.map((item) => (
                  <li key={item.reportCardId}>
                    <span className="font-semibold">{item.pupilName}</span> (
                    {item.admissionNumber}, {item.className}): {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-200 pt-4">
            <Button
              onClick={() => void handlePrint()}
              loading={printBusy}
              disabled={!canAct}
            >
              <Printer aria-hidden="true" className="size-4" />
              Print All Reports
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                if (archiveJob?.status === 'FAILED') {
                  void handleRetryArchive()
                } else {
                  void handleDownload()
                }
              }}
              loading={downloadBusy || archiveJobPending}
              disabled={!canAct || archiveJobPending}
            >
              <Download aria-hidden="true" className="size-4" />
              {archiveJobPending
                ? archiveJob?.stage ?? 'Preparing archive'
                : archiveJob?.status === 'FAILED'
                  ? 'Retry Archive'
                  : archiveJob?.ready
                    ? 'Download Ready ZIP'
                    : 'Download ZIP'}
            </Button>
          </div>

          {archiveJob ? (
            <div
              role="status"
              aria-live="polite"
              className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold text-gradely-text">
                  {archiveJob.stage}
                </p>
                <Badge
                  tone={
                    archiveJob.status === 'READY'
                      ? 'success'
                      : archiveJob.status === 'FAILED' ||
                          archiveJob.status === 'EXPIRED'
                        ? 'warning'
                        : 'info'
                  }
                >
                  {archiveJob.status === 'READY'
                    ? 'Ready'
                    : archiveJob.status === 'FAILED'
                      ? 'Failed'
                      : archiveJob.status === 'EXPIRED'
                        ? 'Expired'
                        : archiveJob.status === 'DOWNLOADING'
                          ? 'Downloading'
                          : `${archiveJob.progress}%`}
                </Badge>
              </div>
              {archiveJob.status !== 'FAILED' &&
              archiveJob.status !== 'EXPIRED' ? (
                <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-gradely-blue transition-all"
                    style={{ width: `${archiveJob.progress}%` }}
                  />
                </div>
              ) : null}
              <p className="mt-2 text-xs text-gradely-muted">
                {archiveJob.completedEntries} of {archiveJob.totalEntries}{' '}
                report{archiveJob.totalEntries === 1 ? '' : 's'} packaged
                {archiveJob.excludedCount > 0
                  ? `, ${archiveJob.excludedCount} excluded`
                  : ''}
                . Archive {archiveJob.fileName} expires{' '}
                {formatDateTime(archiveJob.expiresAt)}.
              </p>
              {archiveJob.error ? (
                <p className="mt-2 text-xs font-semibold text-red-700">
                  {archiveJob.error}
                </p>
              ) : null}
            </div>
          ) : null}
        </Panel>

        <Panel>
          <h2 className="text-sm font-bold text-gradely-text">
            Reports included in this print run
          </h2>
          {planLoading && !plan ? (
            <div className="mt-3">
              <LoadingPanel label="Loading released reports…" />
            </div>
          ) : !plan || plan.included.length === 0 ? (
            <div className="mt-3">
              <EmptyState
                icon={FileText}
                title="No released reports to print"
                description="The school has not released any reports for this term and class yet. Ask the school administrator to release them, then refresh."
              />
            </div>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-gradely-muted">
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Pupil
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Admission no.
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Class
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Version
                    </th>
                    <th scope="col" className="px-4 py-2 font-semibold">
                      Pages
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {plan.included.map((item) => (
                    <tr
                      key={item.reportCardId}
                      className="border-b border-slate-100 last:border-0"
                    >
                      <td className="px-4 py-2 font-semibold text-gradely-text">
                        {item.pupilName}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs whitespace-nowrap text-gradely-muted">
                        {item.admissionNumber}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-gradely-text">
                        {item.className}
                      </td>
                      <td className="px-4 py-2 text-gradely-text">
                        v{item.version}
                      </td>
                      <td className="px-4 py-2 text-gradely-text">
                        {item.pageCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <p className="flex items-start gap-2 text-xs leading-relaxed text-gradely-muted">
          <ArrowRight
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-gradely-blue"
          />
          This workspace is limited to one school, academic year and term. It
          cannot edit reports, manage the school, or see any other term. The
          school can revoke access immediately at any time.
        </p>
      </main>
    </div>
  )
}
