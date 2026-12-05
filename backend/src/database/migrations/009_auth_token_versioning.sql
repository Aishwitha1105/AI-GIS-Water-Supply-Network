
-- Migration 009
-- Account-level token invalidation.
-- Existing account identities and credentials are preserved.

ALTER TABLE auth.users
ADD COLUMN token_version integer NOT NULL DEFAULT 1;

ALTER TABLE auth.users
ADD CONSTRAINT users_token_version_positive
CHECK (token_version >= 1);


-- Automatically invalidate existing access tokens
-- whenever security-sensitive account attributes change.

CREATE FUNCTION auth.enforce_token_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    -- Prevent callers from directly overriding
    -- the managed token version.
    IF NEW.token_version IS DISTINCT FROM OLD.token_version THEN
        RAISE EXCEPTION
            'Token version is managed automatically'
            USING ERRCODE = '23514';
    END IF;

    -- Increment once per security-sensitive update.
    IF NEW.password_hash IS DISTINCT FROM OLD.password_hash
       OR NEW.role_code IS DISTINCT FROM OLD.role_code
       OR NEW.active IS DISTINCT FROM OLD.active
       OR NEW.email IS DISTINCT FROM OLD.email
    THEN
        NEW.token_version := OLD.token_version + 1;
    END IF;

    RETURN NEW;
END;
$$;


CREATE TRIGGER users_enforce_token_version
BEFORE UPDATE ON auth.users
FOR EACH ROW
EXECUTE FUNCTION auth.enforce_token_version();


COMMENT ON COLUMN auth.users.token_version IS
'Account security version used to invalidate outdated access tokens.';

COMMENT ON FUNCTION auth.enforce_token_version() IS
'Increments token version after security-sensitive account changes and rejects direct version overrides.';
