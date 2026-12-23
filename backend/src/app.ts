import cors from 'cors'
import express, { type Express } from 'express'
import helmet from 'helmet'
import type { AuthRepository } from './auth/repository.js'
import { createPrismaAuthRepository } from './auth/prisma-repository.js'
import { getAllowedOrigins } from './config/env.js'
import { HttpError } from './errors/http-error.js'
import {
  errorHandler,
  notFoundHandler,
} from './middleware/error-handler.js'
import { createAuthRouter } from './routes/auth.js'
import { healthRouter } from './routes/health.js'
import {
  createReadinessRouter,
  type DatabaseReadinessCheck,
} from './routes/readiness.js'
import { createSchoolsRouter } from './routes/schools.js'
import type { CalendarRepository } from './calendar/types.js'
import type { CalendarService } from './calendar/service.js'
import { createCalendarService } from './calendar/service.js'
import { createPrismaCalendarRepository } from './calendar/prisma-repository.js'
import { createReportPreparation } from './calendar/report-preparation.js'
import {
  createCalendarSchedulerRunner,
  notifyCalendarSchedulerFailure,
  recordCalendarSchedulerRun,
  type CalendarSchedulerRunner,
} from './calendar/scheduler-run.js'
import { createPrismaSchedulerLock } from './calendar/scheduler-lock.js'
import { createCalendarSchedulerRouter } from './calendar/scheduler-routes.js'
import {
  createPlatformCalendarRouter,
  createSchoolCalendarRouter,
} from './calendar/routes.js'
import {
  createAssessmentsRouter,
  createPlatformAssessmentsRouter,
} from './routes/assessments.js'
import { createReportsRouter } from './routes/reports.js'
import {
  createPrinterRouter,
  type PrinterRouterOptions,
} from './routes/printer.js'
import { createPrinterGrantsRouter } from './routes/printer-grants.js'
import type { PrinterAccessRepository } from './printer/repository.js'
import { createPrismaPrinterAccessRepository } from './printer/prisma-repository.js'
import { PrinterAccessService } from './printer/service.js'
import type { PrinterArchiveRepository } from './printer/archive-repository.js'
import { createPrismaPrinterArchiveRepository } from './printer/archive-prisma-repository.js'
import { createMemoryPrinterArchiveRepository } from './printer/archive-memory-repository.js'
import { PrinterArchiveService } from './printer/archive-service.js'
import {
  createPlatformReportsRouter,
  type PlatformReportsRouterOptions,
} from './routes/report-release.js'
import type { SchoolRepository } from './schools/repository.js'
import { createPrismaSchoolRepository } from './schools/prisma-repository.js'
import type { AssessmentRepository } from './assessment/repository.js'
import { createPrismaAssessmentRepository } from './assessment/prisma-repository.js'
import type { ReportRepository } from './reports/repository.js'
import { createPrismaReportRepository } from './reports/prisma-repository.js'
import { ReportService } from './reports/service.js'
import type { ReportReleaseRepository } from './reports/release-repository.js'
import { createPrismaReportReleaseRepository } from './reports/release-prisma-repository.js'
import { ReportReleaseService } from './reports/release-service.js'
import { ReportWorkflowService } from './reports/workflow-service.js'
import { ReportRecoveryService } from './reports/recovery-service.js'
import type { ReportRefreshTaskRepository } from './reports/refresh-repository.js'
import { createMemoryReportRefreshTaskRepository } from './reports/refresh-memory-repository.js'
import { createPrismaReportRefreshTaskRepository } from './reports/refresh-prisma-repository.js'
import { ReportRefreshService } from './reports/refresh-service.js'
import { ReportWorkerService } from './reports/worker-service.js'
import {
  createPrismaBatchLeaseStore,
  type BatchLeaseStore,
} from './reports/batch-lease.js'
import { createReportWorkerRouter } from './reports/worker-routes.js'
import type { BillingRepository } from './billing/repository.js'
import { createPrismaBillingRepository } from './billing/prisma-repository.js'
import { BillingService } from './billing/service.js'
import type { PaymentProvider } from './billing/provider.js'
import { paymentProviderFromEnvironment } from './billing/provider.js'
import {
  createBillingRouter,
  createPaymentWebhookRouter,
  createPlatformBillingRouter,
  type BillingRouterOptions,
} from './routes/billing.js'
import type { StorageAdapter } from './storage/storage.js'
import { createStorageAdapter } from './storage/storage.js'
import type { PlatformRepository } from './platform/repository.js'
import { createPrismaPlatformRepository } from './platform/prisma-repository.js'
import {
  createPlatformRouter,
  type PlatformRouterOptions,
} from './platform/routes.js'
import type { PlatformOperationsRepository } from './platform/operations-repository.js'
import { createPrismaOperationsRepository } from './platform/prisma-operations-repository.js'
import { createPlatformNotifier, type PlatformNotifier } from './platform/notifications.js'
import { createPlatformHealthService, type PlatformHealthService } from './platform/health.js'
import {
  createPlatformSecurityService,
  type PlatformSecurityService,
} from './platform/security.js'
import { createPlatformOperationsRouter } from './platform/operations-routes.js'
import { createRequireReauth } from './platform/reauth.js'
import { env } from './config/env.js'
import { requestTimingMiddleware } from './lib/timing.js'
import {
  createEmailOutboxRouter,
  createPlatformEmailRouter,
} from './email/routes.js'
import {
  NoopEmailService,
  TransactionalEmailService,
  type EmailService,
} from './email/service.js'
import type { ReverseGeocoder } from './location/types.js'
import { reverseGeocoderFromEnvironment } from './location/reverse-geocoder.js'
import {
  createLocationRouter,
  type LocationRouterOptions,
} from './location/routes.js'

export interface AppOptions {
  /**
   * Injectable persistence for tests. Production uses the Prisma-backed
   * repository, which opens no database connection until a request needs one.
   */
  authRepository?: AuthRepository
  /** Injectable Phase 3 persistence for credential-free HTTP tests. */
  schoolRepository?: SchoolRepository
  /** Injectable Phase 4 persistence for credential-free HTTP tests. */
  assessmentRepository?: AssessmentRepository
  /** Injectable Phase 5 persistence and private storage for HTTP tests. */
  reportRepository?: ReportRepository
  reportStorage?: StorageAdapter
  reportService?: ReportService
  /** Injectable Phase 6B release persistence for HTTP tests. */
  reportReleaseRepository?: ReportReleaseRepository
  reportReleaseService?: ReportReleaseService
  reportWorkflowService?: ReportWorkflowService
  reportWorkerService?: ReportWorkerService
  /** Optional grouped failure-recovery orchestration override for tests. */
  reportRecoveryService?: ReportRecoveryService
  /** Inject central stale-report refresh persistence/service for tests. */
  reportRefreshTaskRepository?: ReportRefreshTaskRepository
  reportRefreshService?: ReportRefreshService
  /** Injectable refresh clock/retry bounds for deterministic tests. */
  reportRefreshClock?: () => Date
  reportRefreshRetryBaseDelayMs?: number
  reportRefreshMaxRetryDelayMs?: number
  reportBatchLeaseStore?: BatchLeaseStore
  platformReportRateLimits?: PlatformReportsRouterOptions
  /** Injectable External Printer Access persistence/service for HTTP tests. */
  printerAccessRepository?: PrinterAccessRepository
  printerAccessService?: PrinterAccessService
  printerAccessRateLimit?: PrinterRouterOptions['accessRateLimit']
  /** Injectable durable archive persistence/service for HTTP tests. */
  printerArchiveRepository?: PrinterArchiveRepository
  printerArchiveService?: PrinterArchiveService
  /** Injectable Phase 6A persistence, private storage and payment provider. */
  billingRepository?: BillingRepository
  billingStorage?: StorageAdapter
  billingService?: BillingService
  paymentProvider?: PaymentProvider | null
  /** Injectable automatic academic calendar persistence and service. */
  calendarRepository?: CalendarRepository
  calendarService?: CalendarService
  /**
   * Injectable scheduled-calendar runner. Production uses the PostgreSQL-locked
   * runner; tests inject a deterministic stub.
   */
  calendarScheduler?: CalendarSchedulerRunner
  /** Override CRON_SECRET. An empty string deliberately disables the endpoint. */
  cronSecret?: string
  /** Injectable Phase 9 platform administration persistence. */
  platformRepository?: PlatformRepository
  /** Injectable platform operations persistence, health, security and notifier. */
  platformOperationsRepository?: PlatformOperationsRepository
  platformHealthService?: PlatformHealthService
  platformSecurityService?: PlatformSecurityService
  platformNotifier?: PlatformNotifier
  platformRateLimits?: Pick<
    PlatformRouterOptions,
    'accountRateLimit' | 'schoolCreationRateLimit'
  >
  /** Optional override for the central school-registration switch. */
  registrationGuard?: () => Promise<boolean>
  /** Injectable reverse geocoder for deterministic location tests. */
  reverseGeocoder?: ReverseGeocoder
  locationRateLimit?: LocationRouterOptions['rateLimit']
  /** Optional overrides for sensitive billing endpoint rate limits. */
  billingRateLimits?: BillingRouterOptions
  loginRateLimit?: { windowMs: number; max: number }
  registrationRateLimit?: { windowMs: number; max: number }
  passwordResetRateLimit?: { windowMs: number; max: number }
  emailVerificationRateLimit?: { windowMs: number; max: number }
  passwordChangeRateLimit?: { windowMs: number; max: number }
  smtpTestRateLimit?: { windowMs: number; max: number }
  /**
   * Injectable transactional email service. Tests pass a capture double (or
   * rely on the automatic no-op service) so no SMTP connection is attempted.
   */
  emailService?: EmailService
  emailVerificationExpiryHours?: number
  /**
   * Injectable origin allow-list for tests. Production and development both
   * derive it from configuration via `getAllowedOrigins()`.
   */
  allowedOrigins?: string[]
  /**
   * Injectable public database-readiness probe. Production reuses the shared
   * Prisma client for a read-only `SELECT 1`; tests inject a deterministic
   * check so they never contact a real database.
   */
  databaseReadinessCheck?: DatabaseReadinessCheck
}

export function createApp(options: AppOptions = {}): Express {
  const app = express()
  const allowedOrigins = options.allowedOrigins ?? getAllowedOrigins()
  const authRepository = options.authRepository ?? createPrismaAuthRepository()
  const schoolRepository =
    options.schoolRepository ?? createPrismaSchoolRepository()
  const assessmentRepository =
    options.assessmentRepository ?? createPrismaAssessmentRepository()
  const reportRepository =
    options.reportRepository ?? createPrismaReportRepository()
  const reportStorage = options.reportStorage ?? createStorageAdapter()
  const reportService =
    options.reportService ??
    new ReportService({
      repository: reportRepository,
      storage: reportStorage,
      template: env.REPORT_TEMPLATE,
    })
  const printerAccessRepository =
    options.printerAccessRepository ?? createPrismaPrinterAccessRepository()
  const printerAccessService =
    options.printerAccessService ??
    new PrinterAccessService(
      printerAccessRepository,
      reportService,
      reportStorage,
    )
  const printerArchiveRepository =
    options.printerArchiveRepository ??
    (options.reportRepository
      ? createMemoryPrinterArchiveRepository()
      : createPrismaPrinterArchiveRepository())
  const printerArchiveService =
    options.printerArchiveService ??
    new PrinterArchiveService({
      repository: printerArchiveRepository,
      reports: reportService,
      storage: reportStorage,
      concurrency: env.ARCHIVE_WORKER_CONCURRENCY,
      leaseTtlMs: env.ARCHIVE_WORKER_LEASE_TTL_MS,
      maxEntriesPerRun: env.ARCHIVE_WORKER_MAX_ENTRIES_PER_RUN,
      audit: (entry) => printerAccessRepository.recordAudit(entry),
      authorizeRequester: async (job) => {
        if (job.requesterKind === 'SCHOOL_ADMIN') {
          return true
        }

        if (!job.grantId) {
          return false
        }

        const grant = await printerAccessRepository.findGrant(
          job.schoolId,
          job.grantId,
        )

        if (!grant || grant.revokedAt) {
          return false
        }

        if (grant.expiresAt.getTime() <= Date.now()) {
          return false
        }

        return (
          grant.academicYearId === job.academicYearId &&
          grant.academicTermId === job.academicTermId
        )
      },
      ...(options.reportRepository
        ? {}
        : {
            onJobReadyToProcess: (jobId) => {
              // Best-effort kick for long-running Node runtimes. Serverless
              // continuations are driven by the protected cron reconcile.
              setImmediate(() => {
                void printerArchiveService
                  .runWorker({ jobId, maxJobs: 1, timeBudgetMs: 30_000 })
                  .catch(() => undefined)
              })
            },
          }),
    })
  const reportReleaseRepository =
    options.reportReleaseRepository ?? createPrismaReportReleaseRepository()
  const reportReleaseService =
    options.reportReleaseService ??
    new ReportReleaseService({
      repository: reportReleaseRepository,
      storage: reportStorage,
    })
  const reportWorkerService =
    options.reportWorkerService ??
    new ReportWorkerService({
      reports: reportService,
      releases: reportReleaseService,
      leaseStore: options.reportBatchLeaseStore ?? createPrismaBatchLeaseStore(),
      concurrency: env.REPORT_WORKER_CONCURRENCY,
      batchSize: env.REPORT_WORKER_BATCH_SIZE,
      timeBudgetMs: env.REPORT_WORKER_TIME_BUDGET_MS,
      leaseTtlMs: env.REPORT_WORKER_LEASE_TTL_MS,
    })
  const reportWorkflowService =
    options.reportWorkflowService ??
    new ReportWorkflowService({
      reports: reportService,
      releases: reportReleaseService,
      worker: reportWorkerService,
    })
  const reportRefreshTaskRepository =
    options.reportRefreshTaskRepository ??
    (options.reportRepository || options.reportService
      ? createMemoryReportRefreshTaskRepository(options.reportRefreshClock)
      : createPrismaReportRefreshTaskRepository())
  const reportRefreshService =
    options.reportRefreshService ??
    new ReportRefreshService({
      reports: reportService,
      tasks: reportRefreshTaskRepository,
      clock: options.reportRefreshClock,
      retryBaseDelayMs: options.reportRefreshRetryBaseDelayMs,
      maxRetryDelayMs: options.reportRefreshMaxRetryDelayMs,
      ...(options.reportRepository || options.reportService
        ? {}
        : {
            onTasksQueued: () => {
              // Best-effort immediate start for long-running Node runtimes;
              // serverless continues via protected cron reconciliation.
              setImmediate(() => {
                void reportRefreshService
                  .processPending({ limit: 5, budgetMs: 30_000 })
                  .catch(() => undefined)
              })
            },
          }),
    })
  const reportRecoveryService =
    options.reportRecoveryService ??
    new ReportRecoveryService({
      repository: reportRepository,
      reports: reportService,
      releases: reportReleaseService,
      worker: reportWorkerService,
      refresh: reportRefreshService,
    })
  const billingRepository =
    options.billingRepository ?? createPrismaBillingRepository()
  const billingStorage = options.billingStorage ?? reportStorage
  const billingService =
    options.billingService ??
    new BillingService({
      repository: billingRepository,
      storage: billingStorage,
      provider:
        options.paymentProvider !== undefined
          ? options.paymentProvider
          : paymentProviderFromEnvironment(),
    })
  const calendarRepository =
    options.calendarRepository ?? createPrismaCalendarRepository()
  const calendarService =
    options.calendarService ??
    createCalendarService({
      repository: calendarRepository,
      prepareReports: createReportPreparation(reportService, calendarRepository),
    })
  const platformRepository =
    options.platformRepository ?? createPrismaPlatformRepository()
  const platformOperations =
    options.platformOperationsRepository ?? createPrismaOperationsRepository()
  const platformNotifier =
    options.platformNotifier ?? createPlatformNotifier(platformOperations)
  // The long-running interval scheduler in src/index.ts is for local
  // development. Production on Vercel invokes the same runner through the
  // protected /api/internal/calendar endpoint. The PostgreSQL lock prevents
  // overlapping runs across concurrent serverless instances.
  const calendarScheduler =
    options.calendarScheduler ??
    createCalendarSchedulerRunner({
      service: calendarService,
      recordRun: (summary, trigger) =>
        recordCalendarSchedulerRun(platformOperations, summary, trigger),
      notifyFailure: (summary) =>
        notifyCalendarSchedulerFailure(platformNotifier, summary),
      lock: createPrismaSchedulerLock(),
      enabled: env.CALENDAR_SCHEDULER_ENABLED,
    })
  const cronSecret =
    options.cronSecret !== undefined ? options.cronSecret : env.CRON_SECRET
  const platformHealth =
    options.platformHealthService ??
    createPlatformHealthService({
      storage: reportStorage,
      operations: platformOperations,
    })
  const platformSecurity =
    options.platformSecurityService ??
    createPlatformSecurityService({
      authRepository,
      operations: platformOperations,
    })
  const requireSensitiveReauth = createRequireReauth(
    platformOperations,
    'SENSITIVE_ACTION',
  )
  // Credential-free unit tests must not open a database just to read the
  // registration switch. Production and development use the persisted value.
  const registrationGuard =
    options.registrationGuard ??
    (env.NODE_ENV === 'test'
      ? undefined
      : () => platformRepository.isRegistrationEnabled())
  const reverseGeocoder =
    options.reverseGeocoder ?? reverseGeocoderFromEnvironment()
  // Email is fully injectable. Under NODE_ENV=test the default is a no-op so a
  // unit test can never open an SMTP connection or touch the outbox table by
  // accident; production uses the SMTP service backed by the persisted outbox.
  const emailService: EmailService =
    options.emailService ??
    (env.NODE_ENV === 'test'
      ? new NoopEmailService()
      : new TransactionalEmailService())

  app.disable('x-powered-by')
  // Vercel terminates TLS at a single edge proxy. Trusting exactly one hop
  // makes req.ip reflect the real client for rate limits and audit records
  // without allowing a client to spoof the header through a chain of proxies.
  app.set('trust proxy', 1)

  // Request timing context runs before every other middleware so auth, body
  // parsing, database work, storage streaming and responses all appear in one
  // Server-Timing header and structured log line.
  app.use(requestTimingMiddleware())
  app.use(helmet())
  // CORS must run before every route, body parser and error handler so that
  // both preflight and actual responses carry the correct headers. Allowed
  // origins are an explicit list; credentials are enabled because the session
  // is an HttpOnly cookie, so a wildcard is never used.
  app.use(
    cors({
      origin(origin, callback) {
        // Requests without an Origin header (curl, server-to-server,
        // same-origin) are not browser cross-origin requests.
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true)
          return
        }

        callback(new HttpError(403, `Origin is not allowed: ${origin}`))
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Platform-Reauth'],
      // Cross-origin JavaScript can only read safelisted response headers
      // unless they are explicitly exposed. CSV downloads use the server's
      // filename from Content-Disposition.
      exposedHeaders: [
        'Content-Disposition',
        'Server-Timing',
        'X-Report-File-Name',
        'X-Report-Included-Count',
        'X-Report-Excluded-Count',
        'X-Report-Excluded',
      ],
      // Answer preflights directly with 204 and cache the result for 10 minutes.
      preflightContinue: false,
      optionsSuccessStatus: 204,
      maxAge: 600,
    }),
  )
  // Webhooks must see the exact raw bytes, so this mount runs before the JSON
  // body parser. Signatures are verified against the unmodified payload.
  app.use(
    '/api/webhooks',
    express.raw({ type: 'application/json', limit: '1mb' }),
    createPaymentWebhookRouter(billingService, options.billingRateLimits),
  )

  // Pupil photographs are compressed in the browser, but a 5 MB JPEG/PNG is
  // still roughly 6.7 MB once base64-encoded. Allow that envelope while keeping
  // the hard decoded limits in the school-image validators.
  app.use(express.json({ limit: '8mb' }))
  app.use(express.urlencoded({ extended: false, limit: '1mb' }))

  app.use('/api/health', healthRouter)
  app.use('/api/ready', createReadinessRouter(options.databaseReadinessCheck))
  app.use(
    '/api/auth',
    createAuthRouter(authRepository, {
      trustedOrigins: allowedOrigins,
      storage: reportStorage,
      loginRateLimit: options.loginRateLimit,
      registrationRateLimit: options.registrationRateLimit,
      passwordResetRateLimit: options.passwordResetRateLimit,
      emailVerificationRateLimit: options.emailVerificationRateLimit,
      passwordChangeRateLimit: options.passwordChangeRateLimit,
      email: emailService,
      emailVerificationExpiryHours: options.emailVerificationExpiryHours,
      registrationGuard,
      notifier: platformNotifier,
    }),
  )
  app.use(
    '/api/schools',
    createSchoolsRouter(
      authRepository,
      schoolRepository,
      allowedOrigins,
      reportStorage,
      emailService,
      reportRecoveryService,
    ),
  )
  // One-shot, authenticated reverse geocoding for the location indicator. It is
  // not school-scoped because it only resolves the signed-in user's own view.
  app.use(
    '/api/location',
    createLocationRouter(authRepository, reverseGeocoder, {
      rateLimit: options.locationRateLimit,
    }),
  )
  // The assessments router accepts restricted subject sessions, so it must run
  // before the calendar router, whose normal-user middleware would reject them
  // before they reach their assignment-scoped endpoints.
  app.use(
    '/api/schools',
    createAssessmentsRouter(
      authRepository,
      assessmentRepository,
      allowedOrigins,
      reportRecoveryService,
    ),
  )
  app.use(
    '/api/schools',
    createSchoolCalendarRouter(
      authRepository,
      calendarService,
      allowedOrigins,
    ),
  )
  app.use(
    '/api/printer',
    createPrinterRouter(
      printerAccessService,
      printerAccessRepository,
      allowedOrigins,
      {
        accessRateLimit: options.printerAccessRateLimit,
        archiveService: printerArchiveService,
        archiveStorage: reportStorage,
      },
    ),
  )
  app.use(
    '/api/schools',
    createPrinterGrantsRouter(
      authRepository,
      printerAccessService,
      allowedOrigins,
    ),
  )
  app.use(
    '/api/schools',
    createReportsRouter(
      authRepository,
      reportService,
      allowedOrigins,
      reportWorkflowService,
      reportRecoveryService,
      reportRefreshService,
      {
        archiveService: printerArchiveService,
        archiveStorage: reportStorage,
      },
    ),
  )
  app.use(
    '/api/schools',
    createBillingRouter(
      authRepository,
      billingService,
      allowedOrigins,
      {
        ...options.billingRateLimits,
        notifier: options.billingRateLimits?.notifier ?? platformNotifier,
        requireReauth:
          options.billingRateLimits?.requireReauth ?? requireSensitiveReauth,
      },
    ),
  )
  app.use(
    '/api/platform/assessments',
    createPlatformAssessmentsRouter(
      authRepository,
      assessmentRepository,
      allowedOrigins,
    ),
  )
  app.use(
    '/api/platform/billing',
    createPlatformBillingRouter(
      authRepository,
      billingService,
      allowedOrigins,
      {
        ...options.billingRateLimits,
        notifier: options.billingRateLimits?.notifier ?? platformNotifier,
        requireReauth:
          options.billingRateLimits?.requireReauth ?? requireSensitiveReauth,
      },
    ),
  )
  app.use(
    '/api/platform/reports',
    createPlatformReportsRouter(
      authRepository,
      reportReleaseService,
      reportService,
      reportWorkflowService,
      allowedOrigins,
      {
        ...options.platformReportRateLimits,
        notifier: options.platformReportRateLimits?.notifier ?? platformNotifier,
        requireReauth:
          options.platformReportRateLimits?.requireReauth ??
          requireSensitiveReauth,
        recovery: reportRecoveryService,
      },
    ),
  )
  app.use(
    '/api/platform/calendar',
    createPlatformCalendarRouter(
      authRepository,
      calendarService,
      allowedOrigins,
      {
        requireReauth: requireSensitiveReauth,
        recovery: reportRecoveryService,
      },
    ),
  )
  // Administrator-only SMTP diagnostics. Mounted before the generic platform
  // router so the specific path keeps precedence.
  app.use(
    '/api/platform/email',
    createPlatformEmailRouter(authRepository, emailService, allowedOrigins, {
      testRateLimit: options.smtpTestRateLimit,
    }),
  )
  // Operational platform surfaces run before the generic router so their
  // specific paths keep precedence and share the same authentication guards.
  app.use(
    '/api/platform',
    createPlatformOperationsRouter(authRepository, {
      operations: platformOperations,
      health: platformHealth,
      security: platformSecurity,
      trustedOrigins: allowedOrigins,
    }),
  )
  // Mounted last so the more specific platform routers above keep precedence.
  app.use(
    '/api/platform',
    createPlatformRouter(
      authRepository,
      platformRepository,
      allowedOrigins,
      {
        storage: reportStorage,
        notifier: platformNotifier,
        requireReauth: requireSensitiveReauth,
        ...options.platformRateLimits,
      },
    ),
  )

  // Protected scheduled-calendar trigger. It is mounted outside the cookie
  // namespace, before the 404 handler, so Vercel Cron and an external worker
  // can both invoke it. It never starts a timer and never calls listen.
  app.use(
    '/api/internal/calendar',
    createCalendarSchedulerRouter(calendarScheduler, { secret: cronSecret }),
  )
  // Protected outbox drain for retries in serverless deployments. Fails closed
  // when CRON_SECRET is absent and shares the same bearer secret as the cron.
  app.use(
    '/api/internal/email',
    createEmailOutboxRouter(emailService, { secret: cronSecret }),
  )
  // The protected worker is shared by the cron path and the dedicated
  // serverless entry so both always execute identical auth and budget logic.
  const reportWorkerRouter = createReportWorkerRouter(reportWorkerService, {
    secret: cronSecret,
    reconcile: async (budgetMs) => {
      const startedAt = Date.now()
      const reconcileBudgetMs = Math.max(0, Math.floor(budgetMs))
      const deadlineAt = startedAt + reconcileBudgetMs
      const remainingBudgetMs = () => Math.max(0, deadlineAt - Date.now())
      // Archive collection/verification runs first because it is the long
      // pole; reserve enough of the remaining budget for report recovery.
      const recoveryReserveMs = Math.min(
        8_000,
        Math.max(0, Math.floor(reconcileBudgetMs * 0.25)),
      )
      const archiveBudgetMs = Math.max(
        0,
        Math.min(30_000, reconcileBudgetMs - recoveryReserveMs),
      )
      let archiveJobs: Awaited<
        ReturnType<PrinterArchiveService['runWorker']>
      > = []
      let expiredArchives = 0
      let archiveError: string | null = null

      if (archiveBudgetMs > 0) {
        try {
          archiveJobs = await printerArchiveService.runWorker({
            maxJobs: 4,
            timeBudgetMs: archiveBudgetMs,
          })
        } catch (error) {
          archiveError =
            error instanceof Error
              ? error.message.slice(0, 300)
              : 'Archive reconciliation failed'
        }

        try {
          expiredArchives = await printerArchiveService.cleanupExpired(20)
        } catch (error) {
          archiveError ??= (
            error instanceof Error
              ? error.message
              : 'Archive cleanup failed'
          ).slice(0, 300)
        }
      }

      let recovery: Awaited<
        ReturnType<ReportRecoveryService['handleReconciliation']>
      > | null = null
      let recoveryError: string | null = null
      const recoveryBudgetMs = Math.min(8_000, remainingBudgetMs())

      if (recoveryBudgetMs > 0) {
        try {
          recovery = await reportRecoveryService.handleReconciliation({
            maxBatches: 3,
            budgetMs: recoveryBudgetMs,
          })
        } catch (error) {
          recoveryError = (
            error instanceof Error
              ? error.message
              : 'Report recovery failed'
          ).slice(0, 300)
        }
      }

      return {
        budgetMs: reconcileBudgetMs,
        archive: {
          status:
            archiveBudgetMs <= 0
              ? ('SKIPPED' as const)
              : archiveError
                ? ('FAILED' as const)
                : ('COMPLETED' as const),
          budgetMs: archiveBudgetMs,
          jobs: archiveJobs,
          expiredArchives,
          error: archiveError,
        },
        recovery: {
          status:
            recoveryBudgetMs <= 0
              ? ('SKIPPED' as const)
              : recoveryError
                ? ('FAILED' as const)
                : ('COMPLETED' as const),
          budgetMs: recoveryBudgetMs,
          summary: recovery,
          error: recoveryError,
        },
        elapsedMs: Date.now() - startedAt,
      }
    },
  })
  app.use('/api/internal/reports', reportWorkerRouter)
  app.use('/api/report-worker', reportWorkerRouter)

  app.locals.calendarService = calendarService
  app.locals.calendarScheduler = calendarScheduler
  app.locals.reportWorkerService = reportWorkerService
  app.locals.reportRecoveryService = reportRecoveryService
  app.locals.reportRefreshService = reportRefreshService
  app.locals.reportRefreshTaskRepository = reportRefreshTaskRepository
  app.locals.printerArchiveService = printerArchiveService
  app.locals.printerArchiveRepository = printerArchiveRepository
  app.locals.platformOperations = platformOperations
  app.locals.platformNotifier = platformNotifier
  app.locals.emailService = emailService

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
