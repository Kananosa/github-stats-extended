-- Only overflow writes a job. The request key hashes public options and the
-- current authorization revision. A fresh generation separates concurrent jobs.
CREATE TABLE card_progress (
  generation TEXT PRIMARY KEY NOT NULL,
  request_key TEXT UNIQUE,
  revision TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  repo_count INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX card_progress_expiry ON card_progress (expires_at);

-- Cross-request deduplication for all_time_contribs. Work on a large account
-- never requires loading its whole historical set into the next invocation.
CREATE TABLE card_progress_repos (
  generation TEXT NOT NULL REFERENCES card_progress(generation),
  name TEXT NOT NULL,
  PRIMARY KEY (generation, name)
) STRICT, WITHOUT ROWID;
