// Dedicated Vercel serverless entry point for the durable report worker.
// Reuses the compiled Express app so authentication, fail-closed CRON_SECRET
// checks and routing stay identical to the main API.
import { createServerlessHandler } from '../dist/serverless.js'

export default createServerlessHandler()
