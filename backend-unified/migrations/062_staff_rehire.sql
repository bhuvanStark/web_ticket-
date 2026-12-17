-- Staff rehire. A removed employee (migration 040) keeps their row and
-- email, so adding the same email again in the same role finds that row
-- and offers to rehire it: the old account is switched back on with the
-- details just typed, and their access tags start empty.
--
-- Rehiring clears removed_at / removed_by on the employee's row, so each
-- rehire records the removal it undid here, keeping the gap visible.
-- person_id / removed_by / rehired_by have no FK, like removed_by in 040,
-- so deleting a person or an admin later can never break this log.
--
-- Purely additive. Runs inside scripts/migrate.js's transaction.

CREATE TABLE IF NOT EXISTS staff_rehires (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('technician', 'sales', 'back_office')),
  person_id uuid NOT NULL,
  removed_at timestamptz NOT NULL,
  removed_by uuid,
  rehired_at timestamptz NOT NULL DEFAULT now(),
  rehired_by uuid
);

CREATE INDEX IF NOT EXISTS idx_staff_rehires_person ON staff_rehires (role, person_id);
