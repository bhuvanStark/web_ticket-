-- Broadcast senders: people the Super Admin lets use the Broadcasts page
-- (send, read receipts, end, remove people, delete) besides the Super Admin
-- themself. Granted and revoked only by the Super Admin, from the Access
-- panel on that page. Checked live on every request (middleware/
-- broadcastAuth.js), so a removal takes effect on the person's next click.
--
-- One-of-four owner columns, like broadcast_recipients plus admins. ON
-- DELETE CASCADE everywhere, so deleting a person drops their access too.
-- broadcasts.created_by stays an admins FK: a broadcast sent by an employee
-- keeps created_by NULL and their name in created_by_name.
-- Runs inside scripts/migrate.js's transaction.

CREATE TABLE IF NOT EXISTS broadcast_senders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid REFERENCES admins(id) ON DELETE CASCADE,
  technician_id uuid REFERENCES technicians(id) ON DELETE CASCADE,
  sales_id uuid REFERENCES sales(id) ON DELETE CASCADE,
  back_office_id uuid REFERENCES back_office(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES admins(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT broadcast_senders_owner_check CHECK (num_nonnulls(admin_id, technician_id, sales_id, back_office_id) = 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_senders_admin ON broadcast_senders (admin_id) WHERE admin_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_senders_technician ON broadcast_senders (technician_id) WHERE technician_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_senders_sales ON broadcast_senders (sales_id) WHERE sales_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_senders_back_office ON broadcast_senders (back_office_id) WHERE back_office_id IS NOT NULL;
