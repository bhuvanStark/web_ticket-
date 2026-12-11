-- Stock Register: its own customer list, like its vendor list. Delivery
-- challans no longer read the main customer database (customers /
-- locations); the Store Manager adds a stock customer and picks it.
-- stock_documents.customer_id now points at stock_customers, and the site
-- is free text on the challan.
-- Runs inside scripts/migrate.js's transaction.

CREATE TABLE stock_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  gstin text,
  address text,
  city text,
  contact_person text,
  phone text,
  created_by uuid REFERENCES back_office(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX stock_customers_name_lower_unique ON stock_customers (lower(btrim(name)));
CREATE TRIGGER stock_customers_set_updated_at BEFORE UPDATE ON stock_customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Challans made so far: each customer name becomes a stock customer,
-- with the address the challan printed (copied, not linked).
INSERT INTO stock_customers (name, address, city, contact_person, phone)
SELECT DISTINCT ON (lower(btrim(d.customer_name)))
       btrim(d.customer_name), COALESCE(l.address, c.address), COALESCE(l.city, c.city), c.contact_person, c.phone
  FROM stock_documents d
  LEFT JOIN customers c ON c.id = d.customer_id
  LEFT JOIN locations l ON l.id = d.location_id
 WHERE d.doc_type = 'dc' AND length(btrim(COALESCE(d.customer_name, ''))) > 0
 ORDER BY lower(btrim(d.customer_name)), d.created_at;

-- The site name stays on the challan as text.
UPDATE stock_documents d SET site = l.name
  FROM locations l
 WHERE l.id = d.location_id AND d.site IS NULL;

ALTER TABLE stock_documents DROP CONSTRAINT stock_documents_customer_id_fkey;
ALTER TABLE stock_documents DROP COLUMN location_id;

UPDATE stock_documents SET customer_id = NULL;
UPDATE stock_documents d SET customer_id = sc.id
  FROM stock_customers sc
 WHERE d.doc_type = 'dc' AND lower(btrim(d.customer_name)) = lower(btrim(sc.name));
-- Returns and "kept" settling a demo DC carry its customer.
UPDATE stock_documents d SET customer_id = p.customer_id
  FROM stock_documents p
 WHERE d.parent_id = p.id AND p.doc_type = 'dc';

ALTER TABLE stock_documents ADD CONSTRAINT stock_documents_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES stock_customers(id) ON DELETE RESTRICT;
CREATE INDEX idx_stock_documents_customer ON stock_documents (customer_id);
