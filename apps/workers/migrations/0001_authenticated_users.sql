CREATE TABLE authenticated_users (
  user_id TEXT PRIMARY KEY NOT NULL,
  access_token TEXT NOT NULL,
  user_key TEXT,
  private_access INTEGER NOT NULL DEFAULT 0 CHECK (private_access IN (0, 1))
) STRICT;

-- A management key can identify at most one account. Keyless rows are allowed.
CREATE UNIQUE INDEX authenticated_users_user_key ON authenticated_users (user_key)
  WHERE user_key IS NOT NULL;
