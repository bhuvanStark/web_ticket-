-- Stock Register: the store's physical stock, separate from every other
-- module (Quotations keeps its own catalog; nothing here is shared).
--
-- Catalog: Brand > Category > Item, the same rules as the quotation catalog
-- (brand names unique case-insensitive, categories one shared list a brand
-- links to, an item identified by brand + model no) but in its own tables.
--
-- Stock moves only through documents. Each document posts one or more lines
-- to the ledger (stock_movements), each line moving a quantity of one item
-- from one state to another:
--   store   in the store, available
--   out     with a technician (for a ticket) or on demo (returnable DC)
--   client  sold on a delivery challan, or used at a ticket's site
--   faulty  damaged, set aside
--   gone    written off / removed by an approved correction
-- Posted documents are never edited; corrections are new documents.
-- Faulty, write-off and count corrections wait for the Super Admin's
-- approval and move nothing until approved.
-- Runs inside scripts/migrate.js's transaction.

-- Back-Office employees the Super Admin tags as Store Manager.
CREATE TABLE stock_managers (
  back_office_id uuid PRIMARY KEY REFERENCES back_office(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES admins(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  created_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX stock_brands_name_lower_unique ON stock_brands (lower(btrim(name)));
CREATE TRIGGER stock_brands_set_updated_at BEFORE UPDATE ON stock_brands
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE stock_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  created_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX stock_categories_name_lower_unique ON stock_categories (lower(btrim(name)));
CREATE TRIGGER stock_categories_set_updated_at BEFORE UPDATE ON stock_categories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Which categories a brand uses. Unlinking is refused while items use it.
CREATE TABLE stock_brand_categories (
  brand_id uuid NOT NULL REFERENCES stock_brands(id) ON DELETE CASCADE,
  category_id uuid NOT NULL REFERENCES stock_categories(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, category_id)
);
CREATE INDEX idx_stock_brand_categories_category ON stock_brand_categories (category_id);

-- Quantities per state are kept on the item (updated in the same
-- transaction as the ledger line, under a row lock) so balances are one read.
-- avg_cost is the weighted average purchase cost of the units still owned
-- (store + out + faulty), updated on every goods-in.
CREATE TABLE stock_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id uuid NOT NULL REFERENCES stock_brands(id) ON DELETE RESTRICT,
  category_id uuid NOT NULL REFERENCES stock_categories(id) ON DELETE RESTRICT,
  model_no text NOT NULL CHECK (length(btrim(model_no)) > 0),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  serialised boolean NOT NULL DEFAULT false,
  min_qty integer NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  qty_store integer NOT NULL DEFAULT 0 CHECK (qty_store >= 0),
  qty_out integer NOT NULL DEFAULT 0 CHECK (qty_out >= 0),
  qty_faulty integer NOT NULL DEFAULT 0 CHECK (qty_faulty >= 0),
  qty_client integer NOT NULL DEFAULT 0 CHECK (qty_client >= 0),
  avg_cost numeric(14, 2) NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  created_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX stock_items_brand_model_no_unique ON stock_items (brand_id, lower(btrim(model_no)));
CREATE INDEX idx_stock_items_category ON stock_items (category_id);
CREATE TRIGGER stock_items_set_updated_at BEFORE UPDATE ON stock_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE stock_vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  gstin text,
  created_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX stock_vendors_name_lower_unique ON stock_vendors (lower(btrim(name)));
CREATE TRIGGER stock_vendors_set_updated_at BEFORE UPDATE ON stock_vendors
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Document numbers run per type per financial year: IN/26-27/0001.
CREATE TABLE stock_doc_counters (
  prefix text NOT NULL,
  fy text NOT NULL,
  last_no integer NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, fy)
);

-- One row per document.
--   inward      goods in from a vendor                       -> store
--   dc          delivery challan to a client (sold)          store -> client
--               returnable = true: demo, goes out and back   store -> out
--   issue       parts given to a technician for a ticket    store -> out
--   return      back from an issue / returnable DC           out -> store
--   consume     used at the ticket's site / kept by client   out -> client
--   faulty      set aside as damaged          (approval)     store -> faulty
--   repaired    back from faulty                             faulty -> store
--   write_off   faulty unit scrapped          (approval)     faulty -> gone
--   correction  count fix, + or -             (approval)     gone <-> store
-- return / consume point at the issue or returnable DC they settle (parent_id).
CREATE TABLE stock_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type text NOT NULL CHECK (doc_type IN
    ('inward', 'dc', 'issue', 'return', 'consume', 'faulty', 'repaired', 'write_off', 'correction')),
  doc_no text NOT NULL UNIQUE,
  doc_date date NOT NULL,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'pending', 'rejected', 'withdrawn')),
  parent_id uuid REFERENCES stock_documents(id) ON DELETE RESTRICT,
  -- goods in
  vendor_id uuid REFERENCES stock_vendors(id) ON DELETE RESTRICT,
  vendor_invoice_no text,
  vendor_invoice_date date,
  -- delivery challan: a customer from the master, or a typed one-off name
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  customer_name text,
  location_id uuid REFERENCES locations(id) ON DELETE SET NULL,
  site text,
  po_reference text,
  returnable boolean NOT NULL DEFAULT false,
  return_by date,
  -- issue to a ticket
  service_request_id uuid REFERENCES service_requests(id) ON DELETE SET NULL,
  ticket_number text,
  technician_id uuid REFERENCES technicians(id) ON DELETE SET NULL,
  -- corrections
  direction smallint CHECK (direction IS NULL OR direction IN (-1, 1)),
  reason text,
  notes text,
  -- Names are kept with the document, so the record stays readable even if
  -- the person's account is later deleted (the id then clears itself).
  created_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  created_by_name text NOT NULL,
  decided_by uuid REFERENCES admins(id) ON DELETE SET NULL,
  decided_by_name text,
  decided_at timestamptz,
  decision_note text,
  -- the form's one-time key: a double submit returns the first document
  request_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz
);
CREATE INDEX idx_stock_documents_type_date ON stock_documents (doc_type, doc_date DESC);
CREATE INDEX idx_stock_documents_parent ON stock_documents (parent_id);
CREATE INDEX idx_stock_documents_status ON stock_documents (status);
CREATE INDEX idx_stock_documents_ticket ON stock_documents (service_request_id);
CREATE INDEX idx_stock_documents_technician ON stock_documents (technician_id);

-- Document lines. Written when the document is created; they move stock
-- only once the document is posted (posted_at set on the document).
CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES stock_documents(id) ON DELETE CASCADE,
  line_no integer NOT NULL,
  item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  qty integer NOT NULL CHECK (qty > 0),
  from_state text CHECK (from_state IN ('store', 'out', 'client', 'faulty', 'gone')),
  to_state text CHECK (to_state IN ('store', 'out', 'client', 'faulty', 'gone')),
  unit_cost numeric(14, 2) CHECK (unit_cost IS NULL OR unit_cost >= 0),
  serials text[] NOT NULL DEFAULT '{}',
  store_after integer,
  UNIQUE (document_id, line_no)
);
CREATE INDEX idx_stock_movements_item ON stock_movements (item_id);

-- One row per serialised unit, with where it is now.
CREATE TABLE stock_serials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  serial text NOT NULL CHECK (length(btrim(serial)) > 0),
  state text NOT NULL CHECK (state IN ('store', 'out', 'client', 'faulty', 'gone')),
  document_id uuid REFERENCES stock_documents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX stock_serials_item_serial_unique ON stock_serials (item_id, lower(btrim(serial)));
CREATE INDEX idx_stock_serials_serial ON stock_serials (lower(btrim(serial)));
CREATE TRIGGER stock_serials_set_updated_at BEFORE UPDATE ON stock_serials
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
