import {
  API_BASE_URL,
  API_CONFIGURATION_ERROR,
  ApiError,
  apiRequest,
} from '../lib/api'
import type {
  GenerateReportsInput,
  GenerateReportsResult,
  CanonicalReconciliationResult,
  PlatformReportBatchFilter,
  PlatformReportRecoveryFilter,
  PlatformReportSchoolScope,
  ReportAsset,
  ReportAssetKind,
  ReportBatch,
  ReportBatchDetail,
  ReportCard,
  ReportCardDetail,
  ReportClass,
  ReportCollectionJob,
  ReportCollectionJobType,
  ReportCollectionPlan,
  ReportEligibilityResult,
  ReportInput,
  ReportInputUpsert,
  ReportReleaseBatchDetail,
  ReportReleaseBatchSummary,
  ReportReleaseOverview,
  ReportReleaseStatus,
  ReportRecoveryRetryResult,
  ReportRefreshTask,
  RecoveryDashboard,
  ReportRequestActionResult,
  ReportRequestAdvanceResult,
  ReportRequestClassSummary,
  ReportRequestDetail,
  ReportRequestResult,
  ReportSettings,
  ReportSettingsInput,
  ReportTemplate,
} from './types'
import {
  christmasTemplateAssetPath,
  reportPreviewAssetPath,
  reportPreviewDataPath,
  type PreviewAssetKind,
  type PreviewTemplateChoice,
} from './preview-logic'
import type { ReportPreviewResponse } from './preview-types'

function reportPath(schoolId: string, suffix = ''): string {
  return `/api/schools/${schoolId}/reports${suffix}`
}

function queryString(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams()

  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value)
  }

  return params.size > 0 ? `?${params.toString()}` : ''
}

async function fetchPrivateBlob(
  path: string,
  accept: string,
): Promise<Blob> {
  if (API_CONFIGURATION_ERROR) {
    throw new ApiError(0, API_CONFIGURATION_ERROR)
  }

  let response: Response

  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      credentials: 'include',
      headers: { Accept: accept },
    })
  } catch {
    throw new ApiError(
      0,
      'Could not reach the Wise Grade API. Check that the backend is running.',
    )
  }

  if (!response.ok) {
    const isJson = response.headers
      .get('content-type')
      ?.includes('application/json')
    const payload = isJson
      ? ((await response.json()) as {
          error?: { message?: string; details?: [] }
        })
      : null

    throw new ApiError(
      response.status,
      payload?.error?.message ?? `Request failed (${response.status})`,
      payload?.error?.details ?? [],
    )
  }

  return response.blob()
}

export interface ReportBundle {
  blob: Blob
  fileName: string | null
  includedCount: number | null
  excludedCount: number
  excluded: string[]
}

function decodeHeader(value: string | null): string | null {
  if (!value) return null

  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Shared streaming download for report PDF/ZIP collections. Exported so the
 * restricted printer portal reuses the exact header parsing and error handling
 * instead of duplicating it.
 */
export async function fetchReportBundle(
  path: string,
  accept: string,
): Promise<ReportBundle> {
  if (API_CONFIGURATION_ERROR) {
    throw new ApiError(0, API_CONFIGURATION_ERROR)
  }

  let response: Response

  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      credentials: 'include',
      headers: { Accept: accept },
    })
  } catch {
    throw new ApiError(
      0,
      'Could not reach the Wise Grade API. Check that the backend is running.',
    )
  }

  if (!response.ok) {
    const isJson = response.headers
      .get('content-type')
      ?.includes('application/json')
    const payload = isJson
      ? ((await response.json()) as {
          error?: { message?: string; details?: [] }
        })
      : null

    throw new ApiError(
      response.status,
      payload?.error?.message ?? `Request failed (${response.status})`,
      payload?.error?.details ?? [],
    )
  }

  const blob = await response.blob()
  const excludedRaw = decodeHeader(response.headers.get('X-Report-Excluded'))
  let excluded: string[] = []

  if (excludedRaw) {
    try {
      const parsed: unknown = JSON.parse(excludedRaw)
      if (Array.isArray(parsed)) {
        excluded = parsed.filter(
          (item): item is string => typeof item === 'string',
        )
      }
    } catch {
      excluded = []
    }
  }

  const includedRaw = response.headers.get('X-Report-Included-Count')
  const excludedRawCount = response.headers.get('X-Report-Excluded-Count')
  const includedCount = includedRaw === null ? NaN : Number(includedRaw)
  const excludedCount = excludedRawCount === null ? NaN : Number(excludedRawCount)

  return {
    blob,
    fileName: decodeHeader(response.headers.get('X-Report-File-Name')),
    includedCount: Number.isFinite(includedCount) ? includedCount : null,
    excludedCount: Number.isFinite(excludedCount)
      ? excludedCount
      : excluded.length,
    excluded,
  }
}

export function getReportSettings(
  schoolId: string,
  academicTermId: string,
) {
  return apiRequest<{ settings: ReportSettings | null }>(
    reportPath(schoolId, `/settings${queryString({ academicTermId })}`),
  )
}

export function updateReportSettings(
  schoolId: string,
  input: ReportSettingsInput,
) {
  return apiRequest<{ settings: ReportSettings }>(
    reportPath(schoolId, '/settings'),
    { method: 'PUT', body: input },
  )
}

export function listReportAssets(schoolId: string) {
  return apiRequest<{ assets: ReportAsset[] }>(
    reportPath(schoolId, '/assets'),
  )
}

export function uploadReportAsset(
  schoolId: string,
  input: {
    kind: ReportAssetKind
    mimeType: string
    originalName: string
    base64: string
  },
) {
  return apiRequest<{ asset: ReportAsset }>(reportPath(schoolId, '/assets'), {
    method: 'POST',
    body: input,
  })
}

export function fetchReportAsset(schoolId: string, assetId: string) {
  return fetchPrivateBlob(
    reportPath(schoolId, `/assets/${assetId}/file`),
    'image/*',
  )
}

export function listReportClasses(
  schoolId: string,
  academicYearId: string,
  academicTermId: string,
) {
  return apiRequest<{ classes: ReportClass[] }>(
    reportPath(
      schoolId,
      `/classes${queryString({ academicYearId, academicTermId })}`,
    ),
  )
}

export function listReportInputs(
  schoolId: string,
  query: { academicTermId: string; classId: string },
) {
  return apiRequest<{ inputs: ReportInput[] }>(
    reportPath(schoolId, `/inputs${queryString(query)}`),
  )
}

export function upsertReportInput(
  schoolId: string,
  input: ReportInputUpsert,
) {
  return apiRequest<{ input: ReportInput }>(reportPath(schoolId, '/inputs'), {
    method: 'PUT',
    body: input,
  })
}

export function getReportEligibility(
  schoolId: string,
  query: {
    academicYearId: string
    academicTermId: string
    classId: string
  },
) {
  return apiRequest<{ eligibility: ReportEligibilityResult }>(
    reportPath(schoolId, `/eligibility${queryString(query)}`),
  )
}

export function generateReports(
  schoolId: string,
  input: GenerateReportsInput,
) {
  return apiRequest<GenerateReportsResult>(
    reportPath(schoolId, '/generate'),
    { method: 'POST', body: input },
  )
}

export function listReportBatches(
  schoolId: string,
  academicTermId?: string,
) {
  return apiRequest<{ batches: ReportBatch[] }>(
    reportPath(schoolId, `/batches${queryString({ academicTermId })}`),
  )
}

export function getReportBatch(schoolId: string, batchId: string) {
  return apiRequest<{ batch: ReportBatchDetail }>(
    reportPath(schoolId, `/batches/${batchId}`),
  )
}

export function retryReportBatch(schoolId: string, batchId: string) {
  return apiRequest<{ batches: GenerateReportsResult[] }>(
    reportPath(schoolId, `/batches/${batchId}/retry`),
    { method: 'POST', body: {} },
  )
}

export function listReportCards(
  schoolId: string,
  query: { academicTermId: string; classId?: string; releasedOnly?: boolean },
) {
  return apiRequest<{ cards: ReportCard[] }>(
    reportPath(
      schoolId,
      `/cards${queryString({
        academicTermId: query.academicTermId,
        classId: query.classId,
        releasedOnly: query.releasedOnly ? 'true' : undefined,
      })}`,
    ),
  )
}

export function listReportRefreshTasks(
  schoolId: string,
  query: { academicTermId?: string; reportCardId?: string } = {},
) {
  return apiRequest<{ tasks: ReportRefreshTask[] }>(
    reportPath(
      schoolId,
      `/refresh-tasks${queryString({
        academicTermId: query.academicTermId,
        reportCardId: query.reportCardId,
      })}`,
    ),
  )
}

export function getReportCard(schoolId: string, reportCardId: string) {
  return apiRequest<ReportCardDetail>(
    reportPath(schoolId, `/cards/${reportCardId}`),
  )
}

export function fetchReportPreview(
  schoolId: string,
  reportCardId: string,
  version?: number,
  template?: ReportTemplate,
) {
  return fetchPrivateBlob(
    reportPath(
      schoolId,
      `/cards/${reportCardId}/preview${queryString({
        version: version === undefined ? undefined : String(version),
        template,
      })}`,
    ),
    'application/pdf',
  )
}

export function fetchStoredReportPdf(
  schoolId: string,
  reportCardId: string,
  version: number,
  template?: ReportTemplate,
) {
  return fetchPrivateBlob(
    reportPath(
      schoolId,
      `/cards/${reportCardId}/versions/${version}/pdf${queryString({
        template,
      })}`,
    ),
    'application/pdf',
  )
}

export function getReportPreviewData(
  schoolId: string,
  reportCardId: string,
  version: number | undefined,
  choice: PreviewTemplateChoice,
) {
  return apiRequest<ReportPreviewResponse>(
    reportPreviewDataPath(schoolId, reportCardId, version, choice),
  )
}

export function fetchReportPreviewAsset(
  schoolId: string,
  reportCardId: string,
  kind: PreviewAssetKind,
  version: number | undefined,
) {
  return fetchPrivateBlob(
    reportPreviewAssetPath(schoolId, reportCardId, kind, version),
    'image/*',
  )
}

export function fetchChristmasTemplateAsset(schoolId: string, key: string) {
  return fetchPrivateBlob(
    christmasTemplateAssetPath(schoolId, key),
    'image/png',
  )
}

export function fetchClassCollection(
  schoolId: string,
  classId: string,
  academicTermId: string,
) {
  return fetchPrivateBlob(
    reportPath(
      schoolId,
      `/classes/${classId}/collection${queryString({ academicTermId })}`,
    ),
    'application/pdf',
  )
}

/**
 * Metadata for the bulk Print All / Download All actions: which pupils have a
 * released report and which are excluded, so the UI never silently drops one.
 */
export function getReportCollectionPlan(
  schoolId: string,
  filter: { academicTermId: string; classId?: string },
) {
  return apiRequest<{ plan: ReportCollectionPlan }>(
    reportPath(
      schoolId,
      `/collections/plan${queryString({
        academicTermId: filter.academicTermId,
        classId: filter.classId,
      })}`,
    ),
  )
}

export function fetchReportCollectionPrint(
  schoolId: string,
  filter: { academicTermId: string; classId?: string },
) {
  return fetchReportBundle(
    reportPath(
      schoolId,
      `/collections/print${queryString({
        academicTermId: filter.academicTermId,
        classId: filter.classId,
      })}`,
    ),
    'application/pdf',
  )
}

export function fetchReportCollectionArchive(
  schoolId: string,
  filter: { academicTermId: string; classId?: string },
) {
  return fetchReportBundle(
    reportPath(
      schoolId,
      `/collections/archive${queryString({
        academicTermId: filter.academicTermId,
        classId: filter.classId,
      })}`,
    ),
    'application/zip',
  )
}

/**
 * Durable bulk job endpoints. Creation resolves and pins the exact released
 * versions, then returns immediately; the protected worker prepares the
 * combined PDF or ZIP outside the browser request.
 */
export function createReportCollectionJob(
  schoolId: string,
  input: {
    academicTermId: string
    classId?: string
    jobType: ReportCollectionJobType
  },
) {
  return apiRequest<{ job: ReportCollectionJob }>(
    reportPath(schoolId, '/collections/jobs'),
    {
      method: 'POST',
      body: {
        academicTermId: input.academicTermId,
        classId: input.classId || null,
        jobType: input.jobType,
      },
    },
  )
}

export function getReportCollectionJob(schoolId: string, jobId: string) {
  return apiRequest<{ job: ReportCollectionJob }>(
    reportPath(
      schoolId,
      `/collections/jobs/${encodeURIComponent(jobId)}`,
    ),
  )
}

export function retryReportCollectionJob(schoolId: string, jobId: string) {
  return apiRequest<{ job: ReportCollectionJob }>(
    reportPath(
      schoolId,
      `/collections/jobs/${encodeURIComponent(jobId)}/retry`,
    ),
    { method: 'POST', body: {} },
  )
}

export function downloadReportCollectionJob(
  schoolId: string,
  jobId: string,
  token: string,
  jobType: ReportCollectionJobType,
): Promise<ReportBundle> {
  return fetchReportBundle(
    reportPath(
      schoolId,
      `/collections/jobs/${encodeURIComponent(jobId)}/download${queryString({
        token,
      })}`,
    ),
    jobType === 'BULK_PRINT' ? 'application/pdf' : 'application/zip',
  )
}

// ---------------------------------------------------------------------------
// School report-generation requests
// ---------------------------------------------------------------------------

export function submitReportRequest(
  schoolId: string,
  input: { academicYearId: string; academicTermId: string },
) {
  return apiRequest<ReportRequestResult>(
    reportPath(schoolId, '/requests'),
    { method: 'POST', body: input },
  )
}

export function listReportRequests(
  schoolId: string,
  academicTermId?: string,
) {
  return apiRequest<{ requests: ReportReleaseBatchSummary[] }>(
    reportPath(schoolId, `/requests${queryString({ academicTermId })}`),
  )
}

export function getReportRequest(schoolId: string, batchId: string) {
  return apiRequest<{
    batch: ReportBatchDetail
    classes: ReportRequestClassSummary[]
  }>(reportPath(schoolId, `/requests/${batchId}`))
}

// ---------------------------------------------------------------------------
// School release submission
// ---------------------------------------------------------------------------

export function listReleaseBatches(
  schoolId: string,
  academicTermId?: string,
) {
  return apiRequest<{ batches: ReportReleaseBatchSummary[] }>(
    reportPath(
      schoolId,
      `/release/batches${queryString({ academicTermId })}`,
    ),
  )
}

export function getReleaseBatch(schoolId: string, batchId: string) {
  return apiRequest<{ batch: ReportReleaseBatchDetail }>(
    reportPath(schoolId, `/release/batches/${batchId}`),
  )
}

export function submitReleaseBatch(schoolId: string, batchId: string) {
  return apiRequest<{ batch: ReportReleaseBatchDetail }>(
    reportPath(schoolId, `/release/batches/${batchId}/submit`),
    { method: 'POST', body: {} },
  )
}

// ---------------------------------------------------------------------------
// Platform report review and controlled release
// ---------------------------------------------------------------------------

export function getPlatformReportOverview() {
  return apiRequest<{ overview: ReportReleaseOverview }>(
    '/api/platform/reports/overview',
  )
}

export function listPlatformReportSchools() {
  return apiRequest<{ schools: PlatformReportSchoolScope[] }>(
    '/api/platform/reports/schools',
  )
}

export function listPlatformReportClasses(
  schoolId: string,
  query: { academicYearId: string; academicTermId: string },
) {
  return apiRequest<{ classes: ReportClass[] }>(
    `/api/platform/reports/schools/${schoolId}/report-classes${queryString({
      academicYearId: query.academicYearId,
      academicTermId: query.academicTermId,
    })}`,
  )
}

export function getPlatformReportEligibility(
  schoolId: string,
  query: { academicYearId: string; academicTermId: string; classId: string },
) {
  return apiRequest<{ eligibility: ReportEligibilityResult }>(
    `/api/platform/reports/schools/${schoolId}/report-eligibility${queryString({
      academicYearId: query.academicYearId,
      academicTermId: query.academicTermId,
      classId: query.classId,
    })}`,
  )
}

export function generatePlatformReports(
  schoolId: string,
  input: GenerateReportsInput,
) {
  return apiRequest<GenerateReportsResult>(
    `/api/platform/reports/schools/${schoolId}/reports/generate`,
    { method: 'POST', body: input },
  )
}

export function listPlatformReportBatches(filter: PlatformReportBatchFilter) {
  return apiRequest<{ batches: ReportReleaseBatchSummary[] }>(
    `/api/platform/reports/batches${queryString({
      schoolId: filter.schoolId,
      academicYearId: filter.academicYearId,
      academicTermId: filter.academicTermId,
      status: filter.status,
      submittedFrom: filter.submittedFrom,
      submittedTo: filter.submittedTo,
      history: filter.history ? 'true' : undefined,
    })}`,
  )
}

/**
 * Consolidates legacy duplicate batches for the same school, year, term and
 * scope into one canonical process. Defaults to a non-mutating dry run unless
 * the operator explicitly passes dryRun: false behind reauthentication.
 */
export function reconcilePlatformReportBatches(
  input: {
    schoolId?: string
    academicYearId?: string
    academicTermId?: string
    dryRun?: boolean
  },
  reauthToken?: string,
) {
  return apiRequest<CanonicalReconciliationResult>(
    '/api/platform/reports/reconcile',
    {
      method: 'POST',
      body: input,
      headers: reauthToken ? { 'X-Platform-Reauth': reauthToken } : undefined,
    },
  )
}

export function getPlatformReportBatch(batchId: string) {
  return apiRequest<{ batch: ReportRequestDetail }>(
    `/api/platform/reports/batches/${batchId}`,
  )
}

/**
 * Grouped school/year/term/batch failure recovery dashboard. The backend
 * re-evaluates the live persisted inputs for every active failure, so the
 * returned eligibility states are always current rather than stored guesses.
 */
export function getPlatformReportRecovery(
  filter: PlatformReportRecoveryFilter = {},
) {
  return apiRequest<{ dashboard: RecoveryDashboard }>(
    `/api/platform/reports/recovery${queryString({
      schoolId: filter.schoolId,
      batchId: filter.batchId,
      academicYearId: filter.academicYearId,
      academicTermId: filter.academicTermId,
      classId: filter.classId,
      pupilId: filter.pupilId,
    })}`,
  )
}

/**
 * Retries only the failed pupils in one selected batch whose live state is
 * eligible right now. Successful reports, versions, snapshots and the original
 * batch id are preserved; missing information, unaccepted academic results and
 * failures needing manual intervention are skipped.
 */
export function retryPlatformReportEligibleFailures(
  batchId: string,
  reauthToken?: string,
) {
  return apiRequest<ReportRecoveryRetryResult>(
    `/api/platform/reports/batches/${batchId}/recovery/retry-eligible`,
    {
      method: 'POST',
      body: {},
      headers: reauthToken ? { 'X-Platform-Reauth': reauthToken } : undefined,
    },
  )
}

export function fetchPlatformReportPreview(
  batchId: string,
  versionId: string,
) {
  return fetchPrivateBlob(
    `/api/platform/reports/batches/${batchId}/versions/${versionId}/preview`,
    'application/pdf',
  )
}

/**
 * The developer's single operational action for an admin-accepted request.
 * Academic acceptance has already happened in the school workspace, so this
 * action only generates reports. Payment is never part of this call.
 */
export function generatePlatformReportBatch(
  batchId: string,
  reauthToken?: string,
) {
  return apiRequest<ReportRequestActionResult>(
    `/api/platform/reports/batches/${batchId}/generate`,
    {
      method: 'POST',
      body: {},
      headers: reauthToken ? { 'X-Platform-Reauth': reauthToken } : undefined,
    },
  )
}

/**
 * Advances an already-running background batch by one bounded worker chunk.
 * This is the automatic continuation call; initial Generate/Retry still confirm
 * identity, while chunk continuation needs no additional prompt.
 */
export function advancePlatformReportBatch(batchId: string) {
  return apiRequest<ReportRequestAdvanceResult>(
    `/api/platform/reports/batches/${batchId}/advance`,
    {
      method: 'POST',
      body: {},
    },
  )
}

/**
 * Retries only pupils whose first generation attempt failed. Successful report
 * versions are never regenerated or duplicated.
 */
export function retryPlatformReportBatch(
  batchId: string,
  reauthToken?: string,
) {
  return apiRequest<ReportRequestActionResult>(
    `/api/platform/reports/batches/${batchId}/retry`,
    {
      method: 'POST',
      body: {},
      headers: reauthToken ? { 'X-Platform-Reauth': reauthToken } : undefined,
    },
  )
}

/**
 * Retries one failed pupil inside the existing batch. Successful versions and
 * other pupils' outcomes are preserved and counters refresh afterwards.
 */
export function retryPlatformReportPupil(
  batchId: string,
  pupilId: string,
  reauthToken?: string,
) {
  return apiRequest<ReportRequestActionResult>(
    `/api/platform/reports/batches/${batchId}/pupils/${encodeURIComponent(
      pupilId,
    )}/retry`,
    {
      method: 'POST',
      body: {},
      headers: reauthToken ? { 'X-Platform-Reauth': reauthToken } : undefined,
    },
  )
}

export const PLATFORM_REPORT_STATUS_FILTERS: ReportReleaseStatus[] = [
  'GENERATED',
  'PENDING_PLATFORM_REVIEW',
  'RETURNED',
  'APPROVED',
  'RELEASED',
  'ON_HOLD',
]
