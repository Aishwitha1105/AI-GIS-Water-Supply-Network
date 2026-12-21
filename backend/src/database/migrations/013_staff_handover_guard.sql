-- Prevent generic account actions from leaving open assignments without staff.
-- The dedicated staff handover transaction transfers duties before changing role.
CREATE FUNCTION auth.guard_staff_open_duties()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.role_code IN ('municipality_officer', 'field_engineer')
       AND (NEW.role_code IS DISTINCT FROM OLD.role_code OR (OLD.active AND NOT NEW.active)) THEN
        IF EXISTS (SELECT 1 FROM citizen.complaints
                   WHERE assigned_officer_id = OLD.user_id AND status <> 'closed')
           OR EXISTS (SELECT 1 FROM operations.work_order_assignments a
                      JOIN operations.work_orders w USING(work_order_id)
                      WHERE a.engineer_id = OLD.user_id AND a.ended_at IS NULL
                        AND w.status NOT IN ('completed', 'cancelled')) THEN
            RAISE EXCEPTION 'Staff has open assigned duties. Transfer or complete them first.'
                USING ERRCODE = '23514', CONSTRAINT = 'staff_open_assigned_duties';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER guard_staff_open_duties
BEFORE UPDATE OF role_code, active ON auth.users
FOR EACH ROW EXECUTE FUNCTION auth.guard_staff_open_duties();