-- Additive migration. Existing users, model assets, complaints and work orders
-- are not rewritten. Districts identify service jurisdictions, not model pipes.

CREATE TABLE auth.staff_applications (
    application_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES auth.users(user_id),
    requested_role text NOT NULL REFERENCES auth.roles(role_code)
        CHECK (requested_role IN ('municipality_officer', 'field_engineer')),
    district_name text NOT NULL REFERENCES regional.district_catalogue(district_name),
    municipality text NOT NULL CHECK (char_length(btrim(municipality)) BETWEEN 1 AND 120),
    department text NOT NULL CHECK (char_length(btrim(department)) BETWEEN 1 AND 120),
    designation text NOT NULL CHECK (char_length(btrim(designation)) BETWEEN 1 AND 120),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    submitted_at timestamptz NOT NULL DEFAULT now(),
    reviewed_by bigint REFERENCES auth.users(user_id),
    reviewed_at timestamptz,
    review_remarks text CHECK (char_length(btrim(review_remarks)) BETWEEN 1 AND 1000),
    CHECK (
        (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND review_remarks IS NULL)
        OR
        (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL
            AND reviewed_at IS NOT NULL AND review_remarks IS NOT NULL AND reviewed_by <> user_id)
    )
);

CREATE UNIQUE INDEX staff_applications_one_pending_idx
    ON auth.staff_applications(user_id) WHERE status = 'pending';
CREATE INDEX staff_applications_review_idx
    ON auth.staff_applications(status, submitted_at DESC, application_id DESC);
CREATE INDEX staff_applications_user_idx
    ON auth.staff_applications(user_id, application_id DESC);

-- One current, administrator-confirmed district per staff member.
-- The application history is retained separately.
CREATE TABLE auth.staff_jurisdictions (
    user_id bigint PRIMARY KEY REFERENCES auth.users(user_id),
    role_code text NOT NULL REFERENCES auth.roles(role_code)
        CHECK (role_code IN ('municipality_officer', 'field_engineer')),
    district_name text NOT NULL REFERENCES regional.district_catalogue(district_name),
    municipality text NOT NULL CHECK (char_length(btrim(municipality)) BETWEEN 1 AND 120),
    department text NOT NULL CHECK (char_length(btrim(department)) BETWEEN 1 AND 120),
    designation text NOT NULL CHECK (char_length(btrim(designation)) BETWEEN 1 AND 120),
    confirmed_by bigint NOT NULL REFERENCES auth.users(user_id),
    confirmed_at timestamptz NOT NULL DEFAULT now(),
    CHECK (confirmed_by <> user_id)
);
CREATE INDEX staff_jurisdictions_district_idx
    ON auth.staff_jurisdictions(district_name, role_code, user_id);

-- Ensure a jurisdiction cannot be silently inherited after a role change.
-- Existing administrative role changes continue working. An administrator
-- must confirm the new staff role's jurisdiction explicitly.
CREATE FUNCTION auth.clear_staff_jurisdiction_on_role_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.role_code IS DISTINCT FROM OLD.role_code THEN
        DELETE FROM auth.staff_jurisdictions WHERE user_id = NEW.user_id;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER clear_staff_jurisdiction_after_role_change
AFTER UPDATE OF role_code ON auth.users
FOR EACH ROW
WHEN (OLD.role_code IS DISTINCT FROM NEW.role_code)
EXECUTE FUNCTION auth.clear_staff_jurisdiction_on_role_change();

-- No synthetic network coordinates or legacy complaints are assigned districts
-- in this migration. Geographic complaint routing is the next integration.