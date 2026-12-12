-- Each successful login starts a new authorization lifetime for private continuations.
ALTER TABLE authenticated_users ADD COLUMN auth_revision TEXT;
UPDATE authenticated_users SET auth_revision = lower(hex(randomblob(16)));
