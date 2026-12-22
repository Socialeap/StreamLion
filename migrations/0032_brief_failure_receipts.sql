-- Keep a bounded diagnostic receipt on new failed jobs. Historical jobs keep NULL.
-- The existing pending-to-failed transition and refund trigger still run together.
ALTER TABLE streamlion_brief_jobs_v1 ADD COLUMN failure_receipt TEXT
  CHECK(failure_receipt IS NULL OR (
    state='failed' AND length(failure_receipt) BETWEEN 1 AND 256
    AND json_valid(failure_receipt)
  ));
