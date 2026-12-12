const TTL_SECONDS = 6 * 60 * 60;
const encoder = new TextEncoder();

/** @returns Batched statements to reclaim expired rows during progress writes. */
function cleanup(db, now) {
  return [
    db
      .prepare(
        `DELETE FROM card_progress_repos WHERE (generation, name) IN (
      SELECT r.generation, r.name FROM card_progress_repos AS r WHERE r.generation =
        (SELECT generation FROM card_progress WHERE expires_at <= ?1 ORDER BY expires_at LIMIT 1)
      LIMIT 512
    )`,
      )
      .bind(now),
    db
      .prepare(
        `DELETE FROM card_progress WHERE generation IN (
      SELECT generation FROM card_progress WHERE expires_at <= ?1 ORDER BY expires_at LIMIT 1
    ) AND NOT EXISTS (SELECT 1 FROM card_progress_repos AS r WHERE r.generation = card_progress.generation)`,
      )
      .bind(now),
  ];
}

/** @returns The complete render result, or a pending marker after saving reduced aggregates. */
export async function withProgress({ db, identity, shouldPause }, render) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(JSON.stringify(identity)),
  );
  const key = Array.from(new Uint8Array(digest), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare(
      `SELECT generation, revision, state, repo_count FROM card_progress
      WHERE request_key = ?1 AND expires_at > ?2`,
    )
    .bind(key, now)
    .first();
  const generation = row?.generation ?? crypto.randomUUID();
  const names = new Set();
  let paused = false;
  const pause = () => {
    paused = true;
    const error = new Error(
      "Card generation will continue on the next request.",
    );
    error.name = "CardGenerationPending";
    throw error;
  };
  const progress = {
    state: row ? JSON.parse(row.state) : {},
    pause,
    beforeAttempt() {
      if (shouldPause() || names.size >= 512) {
        pause();
      }
    },
    addRepo(name) {
      names.add(name);
    },
    async repoCount() {
      if (!row || !names.size) {
        return (row?.repo_count ?? 0) + names.size;
      }
      // Drive indexed lookups from this slice, even for very large saved sets.
      const overlap = await db
        .prepare(
          `SELECT (SELECT count(*) FROM json_each(?1) AS n
        CROSS JOIN card_progress_repos AS r ON r.generation = ?2 AND r.name = n.value) AS matches
        FROM card_progress WHERE generation=?2 AND revision=?3`,
        )
        .bind(JSON.stringify([...names]), generation, row.revision)
        .first("matches");
      if (overlap === null) {
        pause();
      } // A concurrent writer replaced the saved name set.
      return row.repo_count + names.size - overlap;
    },
  };
  let value;
  try {
    value = await render(progress);
  } catch (err) {
    if (!paused) {
      throw err;
    }
  }
  if (!paused) {
    if (row) {
      // Unlink the finished generation. An overlapping request must never delete
      // its successor. Reclaim potentially large sets in bounded chunks.
      await db.batch([
        db
          .prepare(
            `UPDATE card_progress SET request_key=NULL, expires_at=0 WHERE generation=?1 AND revision=?2`,
          )
          .bind(generation, row.revision),
        ...cleanup(db, now),
      ]);
    }
    return { pending: false, value };
  }

  const state = JSON.stringify(progress.state);
  const revision = crypto.randomUUID();
  const expires = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  const statements = [
    // An account with an interrupted, expired job can restart immediately;
    // cleanup may still be deleting its old name set.
    db
      .prepare(
        "UPDATE card_progress SET request_key=NULL WHERE request_key=?1 AND expires_at<=?2",
      )
      .bind(key, now),
    row
      ? db
          .prepare(
            `UPDATE card_progress SET state=?1, revision=?2, expires_at=?3
      WHERE generation=?4 AND revision=?5 AND request_key=?6`,
          )
          .bind(state, revision, expires, generation, row.revision, key)
      : db
          .prepare(
            `INSERT INTO card_progress (generation,request_key,revision,expires_at,state)
          VALUES (?1,?2,?3,?4,?5) ON CONFLICT(request_key) DO NOTHING`,
          )
          .bind(generation, key, revision, expires, state),
  ];
  if (names.size) {
    const batchNames = JSON.stringify([...names]);
    statements.push(
      db
        .prepare(
          `UPDATE card_progress SET repo_count=repo_count+(
        SELECT count(*) FROM json_each(?3) AS n WHERE NOT EXISTS (
          SELECT 1 FROM card_progress_repos AS r WHERE r.generation=?1 AND r.name=n.value
        )
      ) WHERE generation=?1 AND revision=?2`,
        )
        .bind(generation, revision, batchNames),
    );
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO card_progress_repos (generation,name)
      SELECT ?1, value FROM json_each(?2) WHERE EXISTS (
        SELECT 1 FROM card_progress WHERE generation=?1 AND revision=?3
      )`,
        )
        .bind(generation, batchNames, revision),
    );
  }
  await db.batch([...statements, ...cleanup(db, now)]);
  return { pending: true };
}
