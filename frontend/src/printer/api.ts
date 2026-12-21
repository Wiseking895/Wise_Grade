import { API_BASE_URL, apiRequest } from '../lib/api'
import {
  fetchReportBundle,
  type ReportBundle,
} from '../reports/api'
import type {
  CreatedPrinterGrant,
  PrinterArchiveJob,
  PrinterClass,
  PrinterGrant,
  PrinterPlan,
  PrinterSession,
} from './types'

function queryString(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams()

  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value)
  }

  return params.size > 0 ? `?${params.toString()}` : ''
}

function grantPath(schoolId: string, suffix = ''): string {
  return `/api/schools/${schoolId}/reports/printer-grants${suffix}`
}

// ---------------------------------------------------------------------------
// School administrator grant management
// ---------------------------------------------------------------------------

export function listPrinterGrants(
  schoolId: string,
  academicTermId: string,
) {
  return apiRequest<{ grants: PrinterGrant[] }>(
    grantPath(schoolId, queryString({ academicTermId })),
  )
}

export function createPrinterGrant(
  schoolId: string,
  input: {
    academicYearId: string
    academicTermId: string
    printerName: string | null
    expiresAt: string
  },
) {
  return apiRequest<{ grant: CreatedPrinterGrant }>(grantPath(schoolId), {
    method: 'POST',
    body: input,
  })
}

export function reissuePrinterGrant(schoolId: string, grantId: string) {
  return apiRequest<{ grant: CreatedPrinterGrant }>(
    grantPath(schoolId, `/${grantId}/reissue`),
    { method: 'POST', body: {} },
  )
}

export function revokePrinterGrant(schoolId: string, grantId: string) {
  return apiRequest<{ grant: PrinterGrant }>(
    grantPath(schoolId, `/${grantId}/revoke`),
    { method: 'POST', body: {} },
  )
}

// ---------------------------------------------------------------------------
// Public printer portal
// ---------------------------------------------------------------------------

export function enterPrinterAccessCode(code: string) {
  return apiRequest<{ session: PrinterSession }>('/api/printer/access', {
    method: 'POST',
    body: { code },
  })
}

export function getPrinterSession() {
  return apiRequest<{ session: PrinterSession }>('/api/printer/session')
}

export function logoutPrinter() {
  return apiRequest<{ message: string }>('/api/printer/logout', {
    method: 'POST',
    body: {},
  })
}

export function getPrinterClasses() {
  return apiRequest<{ classes: PrinterClass[] }>('/api/printer/classes')
}

export function getPrinterPlan(classId?: string) {
  return apiRequest<{ plan: PrinterPlan }>(
    `/api/printer/reports/plan${queryString({ classId })}`,
  )
}

export function fetchPrinterPrint(classId?: string): Promise<ReportBundle> {
  return fetchReportBundle(
    `/api/printer/reports/print${queryString({ classId })}`,
    'application/pdf',
  )
}

export function fetchPrinterArchive(classId?: string): Promise<ReportBundle> {
  return fetchReportBundle(
    `/api/printer/reports/archive${queryString({ classId })}`,
    'application/zip',
  )
}

export function createPrinterArchiveJob(classId?: string) {
  return apiRequest<{ job: PrinterArchiveJob }>(
    '/api/printer/reports/archive/jobs',
    { method: 'POST', body: { classId: classId || null } },
  )
}

export function getPrinterArchiveJob(jobId: string) {
  return apiRequest<{ job: PrinterArchiveJob }>(
    `/api/printer/reports/archive/jobs/${encodeURIComponent(jobId)}`,
  )
}

export function retryPrinterArchiveJob(jobId: string) {
  return apiRequest<{ job: PrinterArchiveJob }>(
    `/api/printer/reports/archive/jobs/${encodeURIComponent(jobId)}/retry`,
    { method: 'POST', body: {} },
  )
}

export function downloadPrinterArchiveJob(
  jobId: string,
  token: string,
): Promise<ReportBundle> {
  return fetchReportBundle(
    `/api/printer/reports/archive/jobs/${encodeURIComponent(jobId)}/download${queryString({ token })}`,
    'application/zip',
  )
}

export function createPrinterPrintJob(classId?: string) {
  return apiRequest<{ job: PrinterArchiveJob }>(
    '/api/printer/reports/print/jobs',
    { method: 'POST', body: { classId: classId || null } },
  )
}

export function getPrinterPrintJob(jobId: string) {
  return apiRequest<{ job: PrinterArchiveJob }>(
    `/api/printer/reports/print/jobs/${encodeURIComponent(jobId)}`,
  )
}

export function retryPrinterPrintJob(jobId: string) {
  return apiRequest<{ job: PrinterArchiveJob }>(
    `/api/printer/reports/print/jobs/${encodeURIComponent(jobId)}/retry`,
    { method: 'POST', body: {} },
  )
}

export function downloadPrinterPrintJob(
  jobId: string,
  token: string,
): Promise<ReportBundle> {
  return fetchReportBundle(
    `/api/printer/reports/print/jobs/${encodeURIComponent(jobId)}/download${queryString({ token })}`,
    'application/pdf',
  )
}

/**
 * The logo is served through the authenticated printer session. The browser
 * must send the printer cookie, so callers render it with
 * `crossOrigin="use-credentials"`.
 */
export function printerLogoSrc(): string {
  return `${API_BASE_URL}/api/printer/school-logo`
}
