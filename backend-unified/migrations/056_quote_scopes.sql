-- Scopes: a lead (customer + project) may hold more than one quotation, one
-- per scope ("Supply & Installation", "Phase 2 – Training Room", "AMC").
-- Each scope has its own versions, status, PO and Won / Lost; revisions are
-- still versions, extra rooms on the same PO are still sections.
--
--   * quotes_lead_unique (049, one quotation per lead) is dropped.
--   * quotes.scope_title names the scope; unique within the lead (case and
--     spacing ignored, same key as leads). A lead with a single quotation may
--     leave it empty, so existing quotations look exactly as before. The
--     service requires a title on every scope once a lead has two or more,
--     caps a lead at 10 and refuses filler titles ("Scope", "New", …).
--   * quote_versions.issued_scope_title is snapshotted with the other issued_*
--     fields when a version is superseded, so a version that went out keeps
--     the scope title it was printed with.
-- Runs inside scripts/migrate.js's transaction.

DROP INDEX IF EXISTS quotes_lead_unique;

ALTER TABLE quotes
  ADD COLUMN scope_title text CHECK (scope_title IS NULL OR length(btrim(scope_title)) BETWEEN 1 AND 60);

CREATE UNIQUE INDEX quotes_lead_scope_unique ON quotes (lead_id, quote_lead_key(scope_title))
  WHERE scope_title IS NOT NULL;

ALTER TABLE quote_versions ADD COLUMN issued_scope_title text;
