-- Pupil development notes: Interest and Conduct.
--
-- Extends the existing per-term `ReportInput` record (which already carries
-- attendance, teacher remarks and attitude) with two further qualitative
-- fields — `interest` and `conduct` — so the pupil profile and the generated
-- report card can show all three development sections for the correct
-- academic term.
--
-- Purely additive and nullable: no existing attendance, remark, attitude,
-- academic or report-card data is read, modified or deleted.

ALTER TABLE "ReportInput" ADD COLUMN "interest" VARCHAR(400);
ALTER TABLE "ReportInput" ADD COLUMN "conduct" VARCHAR(400);
