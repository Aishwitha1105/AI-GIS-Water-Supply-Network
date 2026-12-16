-- Migration 010
-- User identity and profile foundation.
-- Existing account identities, credentials, roles
-- and token versions are preserved.

ALTER TABLE auth.users
    ADD COLUMN first_name text,
    ADD COLUMN last_name text;


-- Validate first name when supplied.
-- NULL is temporarily permitted for existing accounts.

ALTER TABLE auth.users
ADD CONSTRAINT users_first_name_valid
CHECK (
    first_name IS NULL
    OR (
        char_length(first_name) BETWEEN 1 AND 100
        AND first_name = btrim(first_name)
        AND first_name ~ '[^[:space:]]'
        AND first_name !~ '[[:cntrl:]]'
    )
);


-- Validate optional last name when supplied.

ALTER TABLE auth.users
ADD CONSTRAINT users_last_name_valid
CHECK (
    last_name IS NULL
    OR (
        char_length(last_name) BETWEEN 1 AND 100
        AND last_name = btrim(last_name)
        AND last_name ~ '[^[:space:]]'
        AND last_name !~ '[[:cntrl:]]'
    )
);


COMMENT ON COLUMN auth.users.first_name IS
'User-provided first name. Required for new accounts by application validation. NULL permits existing accounts to complete their profiles later.';

COMMENT ON COLUMN auth.users.last_name IS
'Optional user-provided last name.';