import { query } from '../../config/database.js';

export const cashierCodesMigration = `
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '45s';
ALTER TABLE users ADD COLUMN IF NOT EXISTS cashier_code_hash CHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_cashier_code ON users(store_id, cashier_code_hash)
  WHERE cashier_code_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION clear_staff_badge_on_access_change() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role_id IS DISTINCT FROM OLD.role_id OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    NEW.staff_badge_hash := NULL;
    NEW.staff_badge_issued_at := NULL;
    NEW.register_pin_hash := NULL;
    NEW.cashier_code_hash := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION revoke_remembered_devices_on_access_change() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role_id IS DISTINCT FROM OLD.role_id OR NEW.is_active IS DISTINCT FROM OLD.is_active
    OR NEW.password_hash IS DISTINCT FROM OLD.password_hash THEN
    DELETE FROM refresh_tokens WHERE user_id = NEW.id AND expires_at = 'infinity'::timestamp;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS revoke_remembered_devices ON users;
CREATE TRIGGER revoke_remembered_devices AFTER UPDATE OF role_id, is_active, password_hash ON users
  FOR EACH ROW EXECUTE FUNCTION revoke_remembered_devices_on_access_change();
COMMIT;
`;

export const up = () => query(cashierCodesMigration);
