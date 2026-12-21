-- Administrative service location, not a verified physical GIS asset location.
-- Keep legacy records unlocated; no inferred or fabricated district backfill.
ALTER TABLE citizen.complaints
    ADD COLUMN district_name text REFERENCES regional.district_catalogue(district_name),
    ADD COLUMN municipality text,
    ADD COLUMN assigned_officer_id bigint REFERENCES auth.users(user_id),
    ADD COLUMN officer_assigned_at timestamptz,
    ADD CONSTRAINT complaint_service_location_pair CHECK (
        (district_name IS NULL AND municipality IS NULL) OR
        (district_name IS NOT NULL AND municipality IS NOT NULL
            AND char_length(btrim(municipality)) BETWEEN 1 AND 120)
    ),
    ADD CONSTRAINT complaint_officer_route_pair CHECK (
        (assigned_officer_id IS NULL AND officer_assigned_at IS NULL) OR
        (assigned_officer_id IS NOT NULL AND officer_assigned_at IS NOT NULL
            AND district_name IS NOT NULL)
    );
ALTER TABLE operations.work_orders
    ADD COLUMN district_name text REFERENCES regional.district_catalogue(district_name),
    ADD COLUMN municipality text,
    ADD CONSTRAINT work_service_location_pair CHECK (
        (district_name IS NULL AND municipality IS NULL) OR
        (district_name IS NOT NULL AND municipality IS NOT NULL
            AND char_length(btrim(municipality)) BETWEEN 1 AND 120)
    );
CREATE INDEX complaints_district_queue_idx
    ON citizen.complaints(district_name, status, created_at DESC);
CREATE INDEX complaints_officer_queue_idx
    ON citizen.complaints(assigned_officer_id, status);
CREATE INDEX work_orders_district_queue_idx
    ON operations.work_orders(district_name, status, created_at DESC);