-- Stock Register: archived items. Deleting an item that has stock history
-- archives it instead: it leaves the item list, the totals and the pickers,
-- while its ledger, serials and documents stay intact. It can be restored.
-- Items with no history are still deleted outright.
-- Runs inside scripts/migrate.js's transaction.

ALTER TABLE stock_items
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  ADD COLUMN archive_reason text;

CREATE INDEX idx_stock_items_archived ON stock_items (archived_at) WHERE archived_at IS NOT NULL;
