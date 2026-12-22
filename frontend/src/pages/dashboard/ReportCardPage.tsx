import {
  ArrowLeft,
  Download,
  Eye,
  FileText,
  LayoutTemplate,
  Printer,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  Badge,
  Button,
  ErrorNotice,
  LoadingPanel,
  PageHeader,
  Panel,
} from '../../components/ui'
import {
  fetchChristmasTemplateAsset,
  fetchReportPreviewAsset,
  fetchStoredReportPdf,
  getReportCard,
  getReportPreviewData,
} from '../../reports/api'
import ReportPreview from '../../reports/ReportPreview'
import { ReleaseStatusNotice } from '../../reports/components'
import { formatBytes } from '../../reports/files'
import {
  RELEASE_STATUS_SHORT_LABELS,
  releaseTone,
  versionAttributionLabel,
} from '../../reports/labels'
import {
  type PreviewAssetKind,
  type PreviewTemplateChoice,
} from '../../reports/preview-logic'
import {
  CHRISTMAS_FIGURE_KEYS,
  type ChristmasFigureKey,
  type ReportPreviewAssetUrls,
  type ReportPreviewResponse,
} from '../../reports/preview-types'
import { releaseAllowsPreview } from '../../reports/release-logic'
import type { ReportCardDetail } from '../../reports/types'
import { formatDate, formatDateTime } from '../../lib/format'
import { useSchool } from '../../schools/use-school'

const TEMPLATE_CHOICES: Array<{
  value: PreviewTemplateChoice
  label: string
  description: string
}> = [
  {
    value: 'deployment',
    label: 'Deployment default',
    description:
      'Uses the server’s REPORT_TEMPLATE setting, so preview and PDF match production.',
  },
  {
    value: 'standard',
    label: 'Standard',
    description: 'The ordinary non-seasonal report card.',
  },
  {
    value: 'christmas',
    label: 'Christmas',
    description:
      'The seasonal framed report card with the accepted Christmas artwork.',
  },
]

// Prepared decoration figures are immutable for the running deployment, so a
// single object URL per figure is shared by every pupil preview.
const figureUrlCache = new Map<string, string>()

const EMPTY_ASSETS: ReportPreviewAssetUrls = {
  logo: null,
  photo: null,
  signature: null,
  hat: null,
}

export default function ReportCardPage() {
  const { schoolId } = useSchool()
  const { cardId = '' } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedVersion = Number(searchParams.get('version') ?? '')

  const [detail, setDetail] = useState<ReportCardDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [templateChoice, setTemplateChoice] =
    useState<PreviewTemplateChoice>('deployment')
  const [refreshTick, setRefreshTick] = useState(0)
  // The preview response is stored together with the key it was requested for.
  // Only a response built for the current pupil, version and template is ever
  // shown, so switching a pupil can never briefly display the previous card.
  const [previewData, setPreviewData] = useState<{
    key: string
    response: ReportPreviewResponse
  } | null>(null)
  const [loadError, setLoadError] = useState<{
    key: string
    message: string
  } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [assetUrls, setAssetUrls] =
    useState<ReportPreviewAssetUrls>(EMPTY_ASSETS)
  const [figures, setFigures] = useState<
    Partial<Record<ChristmasFigureKey, string>>
  >({})
  const [downloading, setDownloading] = useState<number | null>(null)
  const [printing, setPrinting] = useState(false)

  const selectedVersion =
    Number.isInteger(requestedVersion) && requestedVersion > 0
      ? requestedVersion
      : (detail?.versions
          .filter((version) => version.releaseStatus === 'RELEASED')
          .reduce<number | null>(
            (latest, version) =>
              latest === null || version.version > latest
                ? version.version
                : latest,
            null,
          ) ??
          detail?.card.currentVersion ??
          null)
  const selectedRecord =
    detail?.versions.find(
      (version) => version.version === selectedVersion,
    ) ?? null
  const selectedReleased = releaseAllowsPreview(selectedRecord?.releaseStatus)
  const currentVersionNumber =
    detail && detail.card.currentVersion > 0
      ? detail.card.currentVersion
      : detail?.versions.reduce(
          (latest, version) =>
            version.version > latest ? version.version : latest,
          0,
        ) ?? 0

  const previewKey =
    !schoolId ||
    !cardId ||
    detail?.card.id !== cardId ||
    selectedVersion === null ||
    !selectedReleased
      ? null
      : `${schoolId}|${cardId}|${selectedVersion}|${templateChoice}|${refreshTick}`

  const activePreview =
    previewData && previewData.key === previewKey ? previewData.response : null
  const activeLoadError =
    loadError && loadError.key === previewKey ? loadError.message : null
  const previewLoading =
    previewKey !== null && activePreview === null && activeLoadError === null
  const previewError = actionError ?? activeLoadError

  // The server resolves the deployment default; never guess it in the client.
  // Until the preview arrives, no template is claimed in the UI.
  const resolvedTemplate = activePreview?.preview.template ?? null

  const previewAssets = useMemo<ReportPreviewAssetUrls>(
    () => ({
      ...assetUrls,
      hat: figures.santaHat ?? null,
    }),
    [assetUrls, figures.santaHat],
  )

  const loadCard = useCallback(async () => {
    if (!schoolId || !cardId) {
      setLoading(false)
      return
    }

    try {
      setLoading(true)
      // Drop a previously viewed pupil immediately so navigating between cards
      // never shows the old pupil's header while the new card loads.
      setDetail((current) =>
        current && current.card.id === cardId ? current : null,
      )
      const response = await getReportCard(schoolId, cardId)
      setDetail(response)
      setError(null)
    } catch (cause) {
      setDetail(null)
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not load this report card.',
      )
    } finally {
      setLoading(false)
    }
  }, [cardId, schoolId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadCard()
  }, [loadCard, refreshTick])

  // Fetching the preview runs against the same keyed request. The previous
  // response is retained in state but not rendered, so a slow response for an
  // older key can never overwrite the card currently on screen.
  useEffect(() => {
    if (
      !previewKey ||
      !schoolId ||
      !cardId ||
      selectedVersion === null
    ) {
      return
    }

    let cancelled = false

    const run = async () => {
      try {
        const response = await getReportPreviewData(
          schoolId,
          cardId,
          selectedVersion,
          templateChoice,
        )

        if (!cancelled) {
          setPreviewData({ key: previewKey, response })
          setLoadError(null)
        }
      } catch (cause) {
        if (!cancelled) {
          setPreviewData(null)
          setLoadError({
            key: previewKey,
            message:
              cause instanceof Error
                ? cause.message
                : 'Could not build the live report preview.',
          })
        }
      }
    }

    void run()

    return () => {
      cancelled = true
    }
  }, [
    previewKey,
    schoolId,
    cardId,
    selectedVersion,
    templateChoice,
  ])

  // Private snapshot images are fetched as blobs and exposed through object
  // URLs. The URLs are revoked when the pupil/version changes or the page
  // unmounts, so the browser never retains another pupil's photograph.
  useEffect(() => {
    if (!activePreview || !schoolId || !cardId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAssetUrls(EMPTY_ASSETS)
      return
    }

    const preview = activePreview.preview
    const requested: PreviewAssetKind[] = []

    if (preview.assets.schoolLogo) requested.push('logo')
    if (preview.assets.pupilPhoto) requested.push('photo')
    if (preview.assets.signature) requested.push('signature')

    let cancelled = false
    const created: string[] = []
    const next: ReportPreviewAssetUrls = { ...EMPTY_ASSETS }

    setAssetUrls(EMPTY_ASSETS)

    const load = async () => {
      await Promise.all(
        requested.map(async (kind) => {
          try {
            const blob = await fetchReportPreviewAsset(
              schoolId,
              cardId,
              kind,
              activePreview.selectedVersion,
            )
            const url = URL.createObjectURL(blob)

            if (cancelled) {
              URL.revokeObjectURL(url)
              return
            }

            created.push(url)
            next[kind] = url
          } catch {
            // A missing photograph, logo or signature falls back to the
            // neutral placeholder drawn by the preview.
          }
        }),
      )

      if (!cancelled) {
        setAssetUrls(next)
      }
    }

    void load()

    return () => {
      cancelled = true
      for (const url of created) {
        URL.revokeObjectURL(url)
      }
    }
  }, [activePreview, schoolId, cardId])

  // Christmas decoration figures come from the backend's prepared asset cache,
  // not from copies bundled in the web client.
  useEffect(() => {
    if (
      !activePreview ||
      !schoolId ||
      activePreview.preview.template !== 'christmas'
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFigures({})
      return
    }

    let cancelled = false

    const load = async () => {
      const entries = await Promise.all(
        CHRISTMAS_FIGURE_KEYS.filter(
          (key) => activePreview.preview.figureAvailability[key],
        ).map(async (key) => {
          const cached = figureUrlCache.get(key)

          if (cached) {
            return [key, cached] as const
          }

          try {
            const blob = await fetchChristmasTemplateAsset(schoolId, key)
            const url = URL.createObjectURL(blob)
            figureUrlCache.set(key, url)
            return [key, url] as const
          } catch {
            return null
          }
        }),
      )

      if (!cancelled) {
        setFigures(
          Object.fromEntries(
            entries.filter(
              (entry): entry is readonly [ChristmasFigureKey, string] =>
                entry !== null,
            ),
          ),
        )
      }
    }

    void load()

    return () => {
      cancelled = true
    }
  }, [activePreview, schoolId])

  async function downloadVersion(version: number) {
    if (!schoolId || !cardId) return

    const record = detail?.versions.find((item) => item.version === version)

    if (!releaseAllowsPreview(record?.releaseStatus)) {
      setActionError(
        'This report has not been released by the platform administrator.',
      )
      return
    }

    try {
      setDownloading(version)
      setActionError(null)
      const blob = await fetchStoredReportPdf(
        schoolId,
        cardId,
        version,
        templateChoice === 'deployment' ? undefined : templateChoice,
      )
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      const downloadTemplate =
        templateChoice === 'deployment' ? resolvedTemplate : templateChoice
      anchor.href = url
      anchor.download = `${detail?.card.admissionNumber ?? 'report'}-v${version}${
        downloadTemplate ? `-${downloadTemplate}` : ''
      }.pdf`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : 'Could not download the stored report PDF.',
      )
    } finally {
      setDownloading(null)
    }
  }

  async function printPreview() {
    if (!activePreview) {
      return
    }

    try {
      setPrinting(true)
      setActionError(null)

      // The print portal already contains the same A4 page. Waiting for the
      // report fonts avoids a fallback-face first print on a cold cache.
      if (typeof document !== 'undefined' && document.fonts) {
        await document.fonts.ready
      }

      window.print()
    } finally {
      setPrinting(false)
    }
  }

  function refreshAll() {
    setActionError(null)
    setRefreshTick((value) => value + 1)
  }

  function selectVersion(version: number) {
    setActionError(null)
    setSearchParams({ version: String(version) })
  }

  if (loading && !detail) {
    return <LoadingPanel label="Loading report card…" />
  }

  if (error || !detail) {
    return (
      <div className="space-y-6">
        <PageHeader title="Report card preview" />
        <ErrorNotice
          message={error ?? 'Report card not found.'}
          onRetry={() => refreshAll()}
        />
        <Link
          to="/dashboard/reports"
          className="inline-flex items-center gap-2 text-sm font-semibold text-gradely-navy hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back to report cards
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Report card preview"
        description="A live, A4 report card built from the same released snapshot, layout planner and template artwork as the PDF. Preview, print and download stay private and server-authorized."
        actions={
          <>
            <Link
              to="/dashboard/reports"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-gradely-text shadow-sm transition-colors hover:bg-gradely-light"
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
              All reports
            </Link>
            <Button
              variant="secondary"
              size="sm"
              onClick={refreshAll}
              loading={loading || previewLoading}
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={printing}
              disabled={!selectedReleased || !activePreview}
              onClick={() => void printPreview()}
            >
              <Printer aria-hidden="true" className="size-4" />
              Print
            </Button>
            <Button
              size="sm"
              loading={downloading === selectedVersion}
              disabled={selectedVersion === null || !selectedReleased}
              onClick={() =>
                selectedVersion !== null
                  ? void downloadVersion(selectedVersion)
                  : undefined
              }
            >
              <Download aria-hidden="true" className="size-4" />
              Download PDF
            </Button>
          </>
        }
      />

      <ReleaseStatusNotice
        status={selectedRecord?.releaseStatus}
        description={
          selectedRecord
            ? undefined
            : 'No report version is selected. Generate a report before requesting release.'
        }
      />

      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-extrabold text-gradely-text">
              {detail.card.pupilName}
            </h2>
            <p className="mt-1 text-sm text-gradely-muted">
              {detail.card.admissionNumber} · {detail.card.className} ·{' '}
              {detail.versions.length} saved version
              {detail.versions.length === 1 ? '' : 's'}
            </p>
            {detail.input ? (
              <p className="mt-1 text-xs text-gradely-muted">
                Attendance {detail.input.daysAttended ?? 'N/A'} /{' '}
                {detail.input.daysOpened ?? 'N/A'} · Closing{' '}
                {formatDate(detail.input.closingDate)} · Reopening{' '}
                {formatDate(detail.input.reopeningDate)}
              </p>
            ) : (
              <p className="mt-1 text-xs text-gradely-muted">
                No authorized report input is currently stored.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info">
              <ShieldCheck aria-hidden="true" className="mr-1 size-3.5" />
              Private preview
            </Badge>
            {selectedRecord?.releaseStatus ? (
              <Badge tone={releaseTone(selectedRecord.releaseStatus)}>
                {RELEASE_STATUS_SHORT_LABELS[selectedRecord.releaseStatus]}
              </Badge>
            ) : null}
            <Badge tone="neutral">Current v{detail.card.currentVersion}</Badge>
          </div>
        </div>
      </Panel>

      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="flex items-center gap-2 text-base font-bold text-gradely-text">
              <LayoutTemplate
                aria-hidden="true"
                className="size-4 text-gradely-muted"
              />
              Preview layout
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-gradely-muted">
              The selected template is used for the live preview, the browser
              print and the downloaded PDF. The deployment default follows the
              server’s REPORT_TEMPLATE setting, which is currently Christmas
              for the season; choose Standard to compare or restore the
              ordinary design.
            </p>
          </div>
          <div
            className="inline-flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1"
            role="group"
            aria-label="Report template"
          >
            {TEMPLATE_CHOICES.map((choice) => {
              const active = templateChoice === choice.value

              return (
                <button
                  key={choice.value}
                  type="button"
                  aria-pressed={active}
                  title={choice.description}
                  onClick={() => {
                    setActionError(null)
                    setTemplateChoice(choice.value)
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-gradely-navy text-white shadow-sm'
                      : 'text-gradely-text hover:bg-white'
                  }`}
                >
                  {choice.label}
                </button>
              )
            })}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Badge tone="info">Live A4 preview</Badge>
          <Badge tone={resolvedTemplate === 'christmas' ? 'success' : 'neutral'}>
            {resolvedTemplate === 'christmas'
              ? 'Christmas template'
              : resolvedTemplate === 'standard'
                ? 'Standard template'
                : 'Deployment template'}
          </Badge>
          {activePreview ? (
            <Badge tone="neutral">
              Layout: {activePreview.preview.metrics.id}
            </Badge>
          ) : null}
          {activePreview?.preview.academic.mixedSubjectWeights ? (
            <Badge tone="warning">Per-subject weights</Badge>
          ) : null}
          {previewLoading ? (
            <span
              className="text-xs font-semibold text-gradely-muted"
              aria-live="polite"
            >
              Updating preview…
            </span>
          ) : null}
        </div>
      </Panel>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel className="overflow-hidden p-0 sm:p-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
            <div className="flex items-center gap-2">
              <FileText
                aria-hidden="true"
                className="size-4 text-gradely-muted"
              />
              <span className="text-sm font-bold text-gradely-text">
                {selectedVersion === null
                  ? 'No version'
                  : `Version ${selectedVersion}`}
              </span>
              {selectedRecord ? (
                <span className="text-xs text-gradely-muted">
                  {selectedRecord.pageCount} page
                  {selectedRecord.pageCount === 1 ? '' : 's'} ·{' '}
                  {formatBytes(selectedRecord.byteSize)}
                </span>
              ) : null}
            </div>
            <span className="text-xs font-semibold text-gradely-muted">
              A4 portrait · print-ready
            </span>
          </div>

          {!selectedRecord ? (
            <div className="p-5">
              <p className="text-sm text-gradely-muted">
                No report preview is available for this version.
              </p>
            </div>
          ) : !selectedReleased ? (
            <div className="p-5">
              <div className="rounded-xl border border-gradely-gold/30 bg-gradely-gold/10 p-4">
                <p className="text-sm font-bold text-[#6b4a00]">
                  Preview locked until platform release
                </p>
                <p className="mt-1 text-sm leading-relaxed text-[#7a5400]">
                  This version is still private. The backend will not return
                  report data or PDF bytes until a platform super administrator
                  explicitly releases the batch. Paid billing and approval alone
                  do not unlock it.
                </p>
              </div>
            </div>
          ) : previewError ? (
            <div className="p-5">
              <ErrorNotice
                message={previewError}
                onRetry={() => refreshAll()}
              />
            </div>
          ) : !activePreview ? (
            <div className="p-5">
              <LoadingPanel label="Building live A4 preview…" />
            </div>
          ) : (
            <ReportPreview
              data={activePreview.preview}
              assets={previewAssets}
              figures={figures}
            />
          )}
        </Panel>

        <Panel>
          <h2 className="text-base font-bold text-gradely-text">
            Version history
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-gradely-muted">
            One current version is shown for this pupil; earlier versions stay
            available as historical records. Each generation stores an
            immutable version with a checksum and attribution. A version can
            only be previewed, printed or downloaded after its batch is
            explicitly released; the backend verifies the stored checksum
            before streaming private bytes.
          </p>

          <div className="mt-4 space-y-2">
            {detail.versions.map((version) => {
              const selected = version.version === selectedVersion
              const isCurrent = version.version === currentVersionNumber
              const versionReleased = releaseAllowsPreview(
                version.releaseStatus,
              )

              return (
                <div
                  key={version.id}
                  className={`rounded-xl border p-3 ${
                    selected
                      ? 'border-gradely-navy bg-gradely-navy/5'
                      : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-gradely-text">
                        Version {version.version}
                      </p>
                      <p className="mt-0.5 text-xs text-gradely-muted">
                        {formatDateTime(version.generatedAt)}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Badge tone={isCurrent ? 'success' : 'neutral'}>
                        {isCurrent ? 'Current' : 'Historical'}
                      </Badge>
                      <Badge tone={selected ? 'info' : 'neutral'}>
                        {version.pageCount}p
                      </Badge>
                      {version.releaseStatus ? (
                        <Badge tone={releaseTone(version.releaseStatus)}>
                          {RELEASE_STATUS_SHORT_LABELS[version.releaseStatus]}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  <p className="mt-2 break-all font-mono text-[10px] leading-relaxed text-gradely-muted">
                    {version.checksum.slice(0, 24)}…
                  </p>
                  <p className="mt-1 text-xs text-gradely-muted">
                    {versionAttributionLabel(version)} ·{' '}
                    {formatBytes(version.byteSize)}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!versionReleased}
                      onClick={() => selectVersion(version.version)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-gradely-text hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Eye aria-hidden="true" className="size-3.5" />
                      Preview
                    </button>
                    <button
                      type="button"
                      disabled={
                        !versionReleased || downloading === version.version
                      }
                      onClick={() => void downloadVersion(version.version)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-gradely-text hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Download aria-hidden="true" className="size-3.5" />
                      PDF
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </Panel>
      </div>
    </div>
  )
}
