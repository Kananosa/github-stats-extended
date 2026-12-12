-- Existing case variants remain readable until GitHub confirms a fresh login.
CREATE INDEX authenticated_users_login_nocase ON authenticated_users (user_id COLLATE NOCASE);
