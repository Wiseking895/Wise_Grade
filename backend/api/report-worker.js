// Dedicated Vercel serverless entry point for the durable report worker.
// Reuses the compiled Express app so authentication, fail-closed CRON_SECRET
// checks and routing stay identical to the main API. The wrapper also accepts
// direct `/api/report-worker` invocations and normalises them to the protected
// `/api/internal/reports` route.
import { createReportWorkerHandler } from '../dist/serverless.js'

export default createReportWorkerHandler()
