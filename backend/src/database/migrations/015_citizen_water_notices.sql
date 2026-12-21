-- District-scoped project announcements, not official utility bulletins.
-- No seed notices or synthetic household water supply schedules.
CREATE TABLE citizen.water_notices (
    notice_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    district_name text NOT NULL REFERENCES regional.district_catalogue(district_name),
    category text NOT NULL CHECK (category IN ('maintenance','service_update','conservation','general')),
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
    message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 1000),
    published_by bigint NOT NULL REFERENCES auth.users(user_id),
    published_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    withdrawn_by bigint REFERENCES auth.users(user_id),
    withdrawn_at timestamptz,
    withdrawal_reason text,
    CHECK (expires_at > published_at AND expires_at <= published_at + interval '30 days'),
    CHECK ((withdrawn_at IS NULL AND withdrawn_by IS NULL AND withdrawal_reason IS NULL)
        OR (withdrawn_at IS NOT NULL AND withdrawn_at >= published_at AND withdrawn_by IS NOT NULL
            AND withdrawal_reason IS NOT NULL AND char_length(btrim(withdrawal_reason)) BETWEEN 1 AND 500))
);
CREATE INDEX water_notices_district_idx ON citizen.water_notices(district_name,notice_id DESC);
CREATE INDEX water_notices_active_idx ON citizen.water_notices(district_name,expires_at,notice_id DESC)
    WHERE withdrawn_at IS NULL;