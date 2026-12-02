-- SM (margin over OSP) on supply only: Room Total Price − OSP Supply Total,
-- as a % of the Room Total Price. OSP Services and Professional Service are
-- left out (quoteEngine.js marginOf).
--
-- Only for quotations from now on. Adding the column with DEFAULT 'all'
-- stamps every existing version with the old rule (all prices − all OSP), so
-- the SM of quotes already made never changes. The default then switches to
-- 'supply', so every version created after this (a new quotation or a new
-- version of an old one) uses the new rule. Prices are not affected; this is
-- only the internal SM figure.
-- Runs inside scripts/migrate.js's transaction.

ALTER TABLE quote_versions
  ADD COLUMN margin_basis text NOT NULL DEFAULT 'all' CHECK (margin_basis IN ('supply', 'all'));

ALTER TABLE quote_versions ALTER COLUMN margin_basis SET DEFAULT 'supply';
