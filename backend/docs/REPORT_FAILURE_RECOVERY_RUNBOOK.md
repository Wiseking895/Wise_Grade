# Report failure diagnostics and operator recovery runbook

This runbook covers safe recovery of an existing accepted report batch after
per-pupil failure diagnostics, tolerant placeholder rendering, post-upload
verification and bounded retries are deployed.

> **Operator safety rules**
>
> - Never recreate, reset or delete the batch to recover it.
> - Never delete report files, report versions, failure rows or successful
>   reports. Failure rows are soft-cleared (`clearedAt`) so attempt history is
>   preserved.
> - Never edit production tables by hand to clear a failure. Correct invalid
>   source data through the authorized application workflow, then retry.
> - Do not run the retry or the report worker automatically as part of a
>   deployment. Retries are explicit operator actions.
> - Do not drop columns or roll back the additive migration destructively.

## Target production batch

| Field | Value |
| ---- | ----- |
| School | PRIME ROYAL PREPARATORY SCHOOL |
| Batch ID | `fcf22c3c-2a9d-424b-a6c3-0641a1659f93` |
| State when this runbook was written | 473 requested, 375 generated, 98 failed |

Re-read the live counters and failure cards after deployment; the values above
are the starting point, not a reason to bypass inspection.

## 1. Deploy the additive change

Both parts are required: the backend writes and classifies the new failure
fields, and the frontend displays per-pupil diagnostics and retry controls.

1. Take or confirm the normal production database backup/snapshot before any
   schema change, following the existing backup procedure.
2. Apply only the additive Prisma migration
   `20261219120000_report_failure_diagnostics` with the normal production
   migration process (`prisma migrate deploy` against the production
   `DATABASE_URL` from the secure deployment environment, never from a local
   `.env` committed to the repository). It adds nullable diagnostic columns,
   defaults and indexes, and classifies existing failure rows. Confirm
   `prisma migrate status` reports no pending migrations.
3. Build and deploy the backend, then the frontend, through the normal release
   pipeline. This change does not require new production environment
   variables. Do not change worker tuning variables as part of the release
   unless a separate, approved operational decision requires it.
4. Confirm the platform admin session works on the deployed frontend:
   - `GET /api/auth/me` returns `200` for a valid platform admin session.
   - Platform Reports loads `/api/platform/reports/overview`,
     `/schools`, `/batches` and batch detail with `200`.
   - A missing, expired or unknown session still returns `401`; authentication
     has not been weakened.
   - Session activity tracking (`touchSession`) is now awaited in a guarded
     block, so a transient activity-write failure cannot turn a valid session
     into a `401`.

## 2. Inspect the existing batch before retrying

1. Sign in as a platform administrator and open **Platform Reports**.
2. Locate PRIME ROYAL PREPARATORY SCHOOL and open batch
   `fcf22c3c-2a9d-424b-a6c3-0641a1659f93`. Do not create a new request.
3. Record the batch counters: **Requested**, **Generated**, **Skipped**,
   **Failed**, **Processing**, **Remaining** and **Last updated**.
4. Open **Failure details** and inspect each active failure card. Every card
   identifies the pupil name and ID, class, batch, actual pipeline stage,
   category, exact message, machine code, attempt count, last attempt time,
   retryability, missing-input status and the required correction.
5. Note that a batch with active failures must never be treated as completely
   successful, even if some older counters look stale. Release eligibility is
   computed from the active failures and blocks release while any remain.

## 3. Classify each failure before acting

The failure card's category and **Required correction** guidance are
authoritative. The categories are:

### Missing/incomplete input (safely representable)

Older eligibility failures such as `ATTENDANCE_MISSING`, `RESULT_MISSING`,
`RESULT_NOT_ACCEPTED`, `GRADE_SNAPSHOT_MISMATCH` and calendar-date codes may
already be shown as missing-input failures after the migration. Tolerant
generation renders blanks, dashes or labelled placeholders (`N/A`) for missing
optional attendance, conduct, interest, remarks, marks or components. It never
invents marks, grades, aggregates, positions, attendance or remarks.

If a pupil has partial or all-placeholder subjects, totals, average,
aggregate, exam total and class position are intentionally left unavailable,
and that pupil is not used to finalize class rankings. No source correction is
required to recover safely; retry the pupil. If the school later supplies the
missing data, a subsequent regeneration/retry can render the complete values.

### Invalid/corrupt data (correction required before retry)

Codes such as `SCORE_INVALID`, `GRADE_NOT_FOUND`, `SNAPSHOT_MISSING`,
`SNAPSHOT_INVALID`, `MIXED_GRADING_SCHEMES`, `ATTENDANCE_INVALID`,
`EARLY_YEARS_CLASSIFICATION_MISSING`, `RESULTS_INCOMPLETE` and unknown legacy
codes are non-retryable. Do not blindly retry these. Use the card's guidance to
have the authorized school administrator/teacher correct the result,
attendance, grading or classification data through the application, then retry
that pupil. If retried before correction, the pupil fails again with the same
diagnostic and an incremented attempt count.

### Infrastructure/technical failure

`GENERATION_FAILED` and stage-tagged technical failures (data retrieval,
calculation, PDF generation, private storage or persistence) are retryable.
Check the stage and exact message, confirm the transient issue has cleared, and
retry. A report is persisted only after the PDF is generated, uploaded and
verified (metadata size/checksum, or full-object SHA-256 fallback). A failed
upload is cleaned up and cannot be marked successful.

## 4. Retry only failed pupils on the existing batch

Use the existing batch; its ID, successful report versions and files are
preserved.

1. For a single corrected pupil, use **Retry pupil** on that failure card.
2. For all currently failed pupils, use **Retry Failed Reports**. The action
   prompts for platform reauthentication and is protected by the existing
   platform-admin, trusted-origin, write rate-limit and reauthentication
   controls.
3. The retry atomically claims the batch for failed pupils only and clears
   only active failure rows softly. It does not regenerate pupils that already
   have successful reports. Generation is idempotent and duplicate protection
   remains in place.
4. Large batches run in bounded worker chunks. The dashboard continues
   automatically through `/batches/:batchId/advance` and refreshes counters and
   failure details. If automatic continuation pauses because there is no
   progress or a transient request error, refresh the page, inspect status,
   reauthenticate if needed and resume with **Retry Failed Reports** only if
   active failures remain. Do not open multiple concurrent retries.

### Optional direct worker operation

If the normal UI continuation cannot be used, an operator with access to the
existing protected worker trigger may drive the same bounded recovery with
`POST` (or `GET`) to `/api/internal/reports` using
`Authorization: Bearer $CRON_SECRET` and body
`{ "batchId": "fcf22c3c-2a9d-424b-a6c3-0641a1659f93", "maxBatches": 1 }`.
Never expose `CRON_SECRET` in browser code, logs or tickets. Inspect
`data.results[0]` (`claimed`, `processed`, `completed`, `hasMore`, `released`,
`status`, `error`) and repeat only while `hasMore` is true and the batch still
has active work. Stop on repeated errors, lease loss or unexpected `status`.
Worker chunks are bounded by the deployed defaults
(`REPORT_WORKER_CONCURRENCY`, `REPORT_WORKER_BATCH_SIZE`,
`REPORT_WORKER_TIME_BUDGET_MS`, `REPORT_WORKER_LEASE_TTL_MS`); leases and
per-pupil persistence prevent overlapping workers from duplicating reports.

## 5. Verify completion

After every retry batch or pupil retry:

1. Confirm the UI refreshes and shows updated **Generated**, **Failed**,
   **Processing**, **Remaining** and **Last updated** values.
2. Re-open **Failure details**. A retried pupil that still fails appears with
   updated attempt count and last-attempt time; do not assume success from a
   submitted retry alone.
3. Record any new or remaining failure codes/stages and correct the underlying
   invalid data as above before retrying again.
4. Treat the batch as successful only when all of the following are true:
   - **Failed** is `0` and there are no active failure cards;
   - **Remaining** is `0` and processing has finished;
   - every requested pupil is generated or legitimately skipped;
   - the resulting report versions are available and the batch reaches its
     normal accepted/released state.
5. Preserve the batch ID and all successful versions (for example the original
   375 reports) throughout; confirm no duplicate report versions were created.

## 6. Stop conditions and escalation

Pause retries and escalate to engineering with the batch ID, pupil ID, failure
code, stage, message, attempt count and timestamp if:

- the same infrastructure failure repeats across attempts;
- worker responses report lease loss, time budget exhaustion without progress,
  or unexpected status;
- counters do not refresh or disagree with active failure details;
- a failure looks like corrupt data that the application cannot correct safely.

Do not delete rows, drop columns, recreate the batch or edit production data
directly as a workaround.
