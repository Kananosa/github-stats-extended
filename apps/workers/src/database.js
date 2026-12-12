import { AccessTokenCipher, TokenDecryptionError } from "./token-encryption.js";

export class UserDatabase {
  #db;
  #secret;
  #cipher;

  constructor({ DB, TOKEN_ENCRYPTION_KEY }) {
    if (typeof DB?.prepare !== "function" || typeof DB.batch !== "function") {
      throw new Error(
        "Configure a D1 binding named DB and apply the Workers migrations.",
      );
    }
    this.#db = DB;
    this.#secret = TOKEN_ENCRYPTION_KEY;
  }

  #getCipher() {
    return (this.#cipher ??= AccessTokenCipher.fromSecret(this.#secret));
  }

  async storeUser(userId, accessToken, userKey, privateAccess) {
    const cipher = await this.#getCipher();
    await this.#db.batch([
      this.#db
        .prepare(
          "DELETE FROM authenticated_users WHERE user_id = ?1 COLLATE NOCASE AND user_id <> ?1",
        )
        .bind(userId),
      this.#db
        .prepare(
          `
      INSERT INTO authenticated_users (user_id, access_token, user_key, private_access, auth_revision)
      VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT (user_id) DO UPDATE SET
        access_token = excluded.access_token,
        user_key = excluded.user_key,
        private_access = excluded.private_access,
        auth_revision = excluded.auth_revision
    `,
        )
        .bind(
          userId,
          await cipher.encrypt(accessToken, userId),
          userKey ?? null,
          privateAccess ? 1 : 0,
          crypto.randomUUID(),
        ),
    ]);
  }

  async #userAccess(statement) {
    const row = await statement.first();
    if (!row) {
      return null;
    }
    let token;
    try {
      const cipher = await this.#getCipher();
      ({ token } = await cipher.open(row.access_token, row.user_id));
    } catch (err) {
      if (!(err instanceof TokenDecryptionError)) {
        throw err;
      }
      token = null;
    }
    return {
      userId: row.user_id,
      authRevision: row.auth_revision,
      token,
      privateAccess: row.private_access === 1,
    };
  }

  getUserAccessByName(userId) {
    return this.#userAccess(
      this.#db
        .prepare(
          `
      SELECT user_id, access_token, private_access, auth_revision FROM authenticated_users WHERE user_id = ?1 COLLATE NOCASE
      ORDER BY (user_id = ?1) DESC, user_id LIMIT 1
    `,
        )
        .bind(userId),
    );
  }

  getUserAccessByKey(userKey) {
    return this.#userAccess(
      this.#db
        .prepare(
          `
      SELECT user_id, access_token, private_access, auth_revision FROM authenticated_users WHERE user_key = ?1
    `,
        )
        .bind(userKey ?? null),
    );
  }

  async deleteUser(userKey) {
    const result = await this.#db
      .prepare("DELETE FROM authenticated_users WHERE user_key = ?1")
      .bind(userKey ?? null)
      .run();
    return result.meta.changes;
  }

  async deleteUserIfCurrent(userKey, authRevision) {
    const result = await this.#db
      .prepare(
        "DELETE FROM authenticated_users WHERE user_key = ?1 AND auth_revision = ?2",
      )
      .bind(userKey, authRevision)
      .run();
    return result.meta.changes;
  }

  // Explicit maintenance, one indexed page per invocation. A concurrent OAuth login wins the CAS.
  async rotateTokenPage(afterUserId = null, dryRun = false) {
    const cipher = await this.#getCipher();
    const pageSize = 16;
    const columns = "SELECT user_id, access_token FROM authenticated_users";
    const order = "ORDER BY user_id LIMIT ?1";
    const query =
      afterUserId === null
        ? this.#db.prepare(`${columns} ${order}`).bind(pageSize)
        : this.#db
            .prepare(`${columns} WHERE user_id > ?2 ${order}`)
            .bind(pageSize, afterUserId);
    const { results } = await query.all();
    const writes = [];
    const failed = [];
    let candidates = 0;
    for (const { user_id, access_token } of results) {
      try {
        const { token, current } = await cipher.open(access_token, user_id);
        if (!current) {
          candidates++;
          if (dryRun) {
            continue;
          }
          writes.push(
            this.#db
              .prepare(
                `
            UPDATE authenticated_users SET access_token = ?1 WHERE user_id = ?2 AND access_token = ?3
          `,
              )
              .bind(
                await cipher.encrypt(token, user_id),
                user_id,
                access_token,
              ),
          );
        }
      } catch (err) {
        if (!(err instanceof TokenDecryptionError)) {
          throw err;
        }
        failed.push(user_id);
      }
    }
    const changes = writes.length ? await this.#db.batch(writes) : [];
    return {
      candidates,
      encrypted: changes.reduce(
        (count, result) => count + result.meta.changes,
        0,
      ),
      failed,
      next: results.length === pageSize ? results.at(-1).user_id : null,
    };
  }
}
