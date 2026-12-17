-- Stock uses the Quotation item list (decided 2026-12-16).
--
-- * One Brand > Category > Item list for Quotations and Stock: quote_groups,
--   quote_categories, quote_items. Stock's own brand / category / item
--   catalog is dropped. stock_items keeps only what is about the store
--   (serial tracking, low-stock level, quantities, average cost, archive),
--   one row per catalog item the store has touched.
-- * A Store Manager who is not a Quote Manager asks for a new item; it waits
--   in item_requests until a Quote Manager or the Super Admin approves it
--   (it then becomes a quote_items row), points it at an item already in the
--   list, or rejects it. Its stock row exists from the start (request_id) so
--   an Inward can carry it; that Inward waits "on hold" until the decision.
-- * Serial numbers are optional on the way in. Units in the store without
--   one are counted (qty_store minus serials in the store), and get one later
--   from the item page. Anything leaving the store still needs its serial.
--
-- Stock starts fresh: its documents, items and catalog are emptied (they
-- were already cleared in production by hand on 2026-12-16). Vendors, stock
-- customers and Store Manager tags are kept. Document numbers restart.
-- Runs inside scripts/migrate.js's transaction.

TRUNCATE stock_movements, stock_serials, stock_documents, stock_items,
         stock_brand_categories, stock_brands, stock_categories;
DELETE FROM stock_doc_counters;

-- ---- new-item requests ----
-- group_id / category_id are set when the request picks an existing brand /
-- category; with no id, *_name is a new one to create on approval. The names
-- are also kept for display if the brand is later renamed or removed.
CREATE TABLE item_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'merged', 'rejected')),
  group_id uuid REFERENCES quote_groups(id) ON DELETE SET NULL,
  group_name text NOT NULL CHECK (length(btrim(group_name)) > 0),
  category_id uuid REFERENCES quote_categories(id) ON DELETE SET NULL,
  category_name text NOT NULL CHECK (length(btrim(category_name)) > 0),
  model_no text NOT NULL CHECK (length(btrim(model_no)) > 0),
  model_name text NOT NULL CHECK (length(btrim(model_name)) > 0),
  series text,
  hsn_code text,
  price numeric(14, 2) CHECK (price IS NULL OR price >= 0),
  gst_rate numeric(5, 2) NOT NULL DEFAULT 18 CHECK (gst_rate >= 0 AND gst_rate <= 100),
  remark text,
  product_link text,
  requested_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  requested_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- approved: the item created from it; merged: the existing item it became.
  quote_item_id uuid REFERENCES quote_items(id) ON DELETE SET NULL,
  decided_by_admin uuid REFERENCES admins(id) ON DELETE SET NULL,
  decided_by_staff uuid REFERENCES back_office(id) ON DELETE SET NULL,
  decided_by_name text,
  decided_at timestamptz,
  decision_note text
);
CREATE INDEX idx_item_requests_status ON item_requests (status, created_at DESC);

-- ---- stock_items: the store's side of a catalog item ----
ALTER TABLE stock_items
  DROP COLUMN brand_id,
  DROP COLUMN category_id,
  DROP COLUMN model_no,
  DROP COLUMN name,
  ADD COLUMN quote_item_id uuid REFERENCES quote_items(id) ON DELETE RESTRICT,
  ADD COLUMN request_id uuid REFERENCES item_requests(id) ON DELETE RESTRICT,
  ADD CONSTRAINT stock_items_catalog_source CHECK (quote_item_id IS NOT NULL OR request_id IS NOT NULL);
CREATE UNIQUE INDEX stock_items_quote_item_unique ON stock_items (quote_item_id) WHERE quote_item_id IS NOT NULL;
CREATE UNIQUE INDEX stock_items_request_unique ON stock_items (request_id) WHERE request_id IS NOT NULL;

DROP TABLE stock_brand_categories;
DROP TABLE stock_brands;
DROP TABLE stock_categories;

-- What each stock row is called: the catalog item once approved, the
-- request until then. catalog_status: approved | pending | rejected.
CREATE VIEW stock_item_names AS
SELECT i.id,
       COALESCE(q.group_id, r.group_id) AS brand_id,
       COALESCE(g.name, rg.name, r.group_name) AS brand_name,
       COALESCE(q.category_id, r.category_id) AS category_id,
       COALESCE(c.name, rc.name, r.category_name) AS category_name,
       COALESCE(q.model_no, r.model_no) AS model_no,
       COALESCE(q.model_name, r.model_name) AS name,
       CASE WHEN i.quote_item_id IS NOT NULL THEN 'approved' ELSE r.status END AS catalog_status
  FROM stock_items i
  LEFT JOIN quote_items q ON q.id = i.quote_item_id
  LEFT JOIN quote_groups g ON g.id = q.group_id
  LEFT JOIN quote_categories c ON c.id = q.category_id
  LEFT JOIN item_requests r ON r.id = i.request_id AND i.quote_item_id IS NULL
  LEFT JOIN quote_groups rg ON rg.id = r.group_id
  LEFT JOIN quote_categories rc ON rc.id = r.category_id;

-- ---- Inward on hold until its new item is decided ----
ALTER TABLE stock_documents
  DROP CONSTRAINT stock_documents_status_check,
  ADD CONSTRAINT stock_documents_status_check CHECK (status IN ('posted', 'pending', 'hold', 'rejected', 'withdrawn')),
  ADD COLUMN hold_note text;

-- ---- serials: which Inward a unit came in on, and typo fixes ----
ALTER TABLE stock_serials
  ADD COLUMN origin_document_id uuid REFERENCES stock_documents(id) ON DELETE SET NULL;
CREATE INDEX idx_stock_serials_origin ON stock_serials (origin_document_id);

CREATE TABLE stock_serial_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  old_serial text NOT NULL,
  new_serial text NOT NULL,
  edited_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  edited_by_name text NOT NULL,
  edited_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_serial_edits_item ON stock_serial_edits (item_id, edited_at DESC);
