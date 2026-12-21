-- In-app events for newly committed application activity only.
-- No historical backfill, external messages, or real infrastructure control.
CREATE TABLE auth.notifications (
    notification_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recipient_user_id bigint NOT NULL REFERENCES auth.users(user_id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN (
        'staff_application_received','staff_application_approved','staff_application_rejected',
        'staff_account_created','staff_access_changed','district_confirmed',
        'complaint_received','complaint_routed','complaint_under_review','complaint_assigned',
        'complaint_in_progress','complaint_closed','work_assigned','work_reassigned','inspection_completed'
    )),
    reference_id bigint NOT NULL CHECK (reference_id > 0),
    audience_role text REFERENCES auth.roles(role_code),
    district_name text REFERENCES regional.district_catalogue(district_name),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    read_at timestamptz,
    CHECK (read_at IS NULL OR read_at >= created_at),
    CHECK ((
        (audience_role IS NULL AND district_name IS NULL) OR
        (audience_role = 'admin' AND district_name IS NULL) OR
        (audience_role IN ('municipality_officer','field_engineer') AND district_name IS NOT NULL)
    ) IS TRUE)
);
CREATE INDEX notifications_recipient_idx ON auth.notifications(recipient_user_id, notification_id DESC);
CREATE INDEX notifications_unread_idx ON auth.notifications(recipient_user_id, notification_id DESC)
    WHERE read_at IS NULL;

-- Fixed event codes + IDs only: no names, contact details, descriptions,
-- passwords, review remarks, inspection findings or sensor measurements.
CREATE FUNCTION auth.notify_person(p_user bigint, p_kind text, p_reference bigint,
    p_role text DEFAULT NULL, p_district text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO auth.notifications(recipient_user_id,kind,reference_id,audience_role,district_name)
    SELECT u.user_id,p_kind,p_reference,p_role,p_district
    FROM auth.users u
    WHERE u.user_id = p_user AND u.active IS TRUE
      AND (p_role IS NULL OR u.role_code = p_role)
      AND (p_district IS NULL OR EXISTS (
          SELECT 1 FROM auth.staff_jurisdictions j
          WHERE j.user_id = u.user_id AND j.role_code = u.role_code AND j.district_name = p_district
      ));
$$;

CREATE FUNCTION auth.notify_admins(p_kind text, p_reference bigint)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO auth.notifications(recipient_user_id,kind,reference_id,audience_role)
    SELECT user_id,p_kind,p_reference,'admin'
    FROM auth.users WHERE role_code = 'admin' AND active IS TRUE ORDER BY user_id;
$$;

CREATE FUNCTION auth.notify_staff_application()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'pending' THEN
            PERFORM auth.notify_admins('staff_application_received', NEW.application_id);
        END IF;
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NEW.status = 'approved' THEN
            PERFORM auth.notify_person(NEW.user_id,'staff_application_approved',NEW.application_id);
        ELSIF NEW.status = 'rejected' THEN
            PERFORM auth.notify_person(NEW.user_id,'staff_application_rejected',NEW.application_id);
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER notify_staff_application
AFTER INSERT OR UPDATE OF status ON auth.staff_applications
FOR EACH ROW EXECUTE FUNCTION auth.notify_staff_application();

CREATE FUNCTION auth.notify_staff_account()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.role_code IN ('municipality_officer','field_engineer') THEN
            PERFORM auth.notify_person(NEW.user_id,'staff_account_created',NEW.user_id);
        END IF;
    ELSIF OLD.role_code IS DISTINCT FROM NEW.role_code AND
        OLD.role_code IN ('municipality_officer','field_engineer') THEN
        PERFORM auth.notify_person(NEW.user_id,'staff_access_changed',NEW.user_id);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER notify_staff_account
AFTER INSERT OR UPDATE OF role_code ON auth.users
FOR EACH ROW EXECUTE FUNCTION auth.notify_staff_account();

CREATE FUNCTION auth.notify_district_confirmation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (NEW.role_code,NEW.district_name,NEW.municipality,NEW.department,NEW.designation)
          IS NOT DISTINCT FROM
           (OLD.role_code,OLD.district_name,OLD.municipality,OLD.department,OLD.designation) THEN
            RETURN NEW;
        END IF;
    END IF;
    PERFORM auth.notify_person(NEW.user_id,'district_confirmed',NEW.user_id);
    RETURN NEW;
END;
$$;
CREATE TRIGGER notify_district_confirmation
AFTER INSERT OR UPDATE ON auth.staff_jurisdictions
FOR EACH ROW EXECUTE FUNCTION auth.notify_district_confirmation();

CREATE FUNCTION auth.notify_complaint_activity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT NEW.is_demonstration THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' THEN
        PERFORM auth.notify_admins('complaint_received',NEW.complaint_id);
    ELSE
        IF NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id
           AND NEW.assigned_officer_id IS NOT NULL AND NEW.district_name IS NOT NULL THEN
            PERFORM auth.notify_person(NEW.assigned_officer_id,'complaint_routed',NEW.complaint_id,
                'municipality_officer',NEW.district_name);
        END IF;
        IF NEW.status IS DISTINCT FROM OLD.status
           AND NEW.status IN ('under_review','assigned','in_progress','closed') THEN
            PERFORM auth.notify_person(NEW.user_id,'complaint_' || NEW.status,NEW.complaint_id);
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER notify_complaint_activity
AFTER INSERT OR UPDATE OF status, assigned_officer_id ON citizen.complaints
FOR EACH ROW EXECUTE FUNCTION auth.notify_complaint_activity();

CREATE FUNCTION auth.notify_work_assignment()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    service_district text;
    event_kind text;
BEGIN
    IF NEW.ended_at IS NOT NULL THEN RETURN NEW; END IF;
    SELECT district_name INTO service_district FROM operations.work_orders
    WHERE work_order_id = NEW.work_order_id AND is_demonstration IS TRUE
      AND status NOT IN ('completed','cancelled');
    IF service_district IS NULL THEN RETURN NEW; END IF;
    SELECT CASE WHEN EXISTS (
        SELECT 1 FROM operations.work_order_assignments a
        WHERE a.work_order_id = NEW.work_order_id AND a.assignment_id <> NEW.assignment_id
    ) THEN 'work_reassigned' ELSE 'work_assigned' END INTO event_kind;
    PERFORM auth.notify_person(NEW.engineer_id,event_kind,NEW.work_order_id,
        'field_engineer',service_district);
    RETURN NEW;
END;
$$;
CREATE TRIGGER notify_work_assignment
AFTER INSERT ON operations.work_order_assignments
FOR EACH ROW EXECUTE FUNCTION auth.notify_work_assignment();

CREATE FUNCTION auth.notify_inspection_completion()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.is_demonstration AND NEW.status = 'completed' AND OLD.status IS DISTINCT FROM NEW.status THEN
        PERFORM auth.notify_admins('inspection_completed',NEW.work_order_id);
        IF NEW.district_name IS NOT NULL THEN
            -- Local reviewing officer(s) for the linked complaint or work creator.
            -- UNION prevents duplicate delivery to a creator who is also assigned officer.
            INSERT INTO auth.notifications(recipient_user_id,kind,reference_id,audience_role,district_name)
            SELECT u.user_id,'inspection_completed',NEW.work_order_id,'municipality_officer',NEW.district_name
            FROM auth.users u JOIN auth.staff_jurisdictions j
                ON j.user_id=u.user_id AND j.role_code=u.role_code AND j.district_name=NEW.district_name
            WHERE u.active AND u.role_code='municipality_officer' AND u.user_id IN (
                SELECT NEW.created_by
                UNION
                SELECT c.assigned_officer_id FROM citizen.complaint_work_orders l
                JOIN citizen.complaints c USING(complaint_id) WHERE l.work_order_id=NEW.work_order_id
            )
            ORDER BY u.user_id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER notify_inspection_completion
AFTER UPDATE OF status ON operations.work_orders
FOR EACH ROW EXECUTE FUNCTION auth.notify_inspection_completion();