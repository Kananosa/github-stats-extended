import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Miniflare } from "miniflare";

import { AccessTokenCipher } from "../../backend/src/common/tokenEncryption.js";

test("Workers D1 user storage and backend cipher interoperability", async (t) => {
  const key = randomBytes(32);
  const old = randomBytes(32);
  const nodeCipher = new AccessTokenCipher([key]);
  const oldCipher = new AccessTokenCipher([old]);
  const runtime = new Miniflare({
    modules: true,
    modulesRules: [{ type: "ESModule", include: ["**/*.js"] }],
    scriptPath: fileURLToPath(
      new URL("./fixtures/database-worker.js", import.meta.url),
    ),
    modulesRoot: fileURLToPath(new URL("../", import.meta.url)),
    compatibilityDate: "2026-01-01",
    bindings: {
      TOKEN_ENCRYPTION_KEY: `${key.toString("hex")}, ${old.toString("base64")}`,
    },
    d1Databases: ["DB"],
  });
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database("DB");
  const users = await runtime.getWorker();

  const sql = await readFile(
    new URL("../migrations/0001_authenticated_users.sql", import.meta.url),
    "utf8",
  );
  await db.batch(
    sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => db.prepare(s)),
  );

  const stored = (name) =>
    db
      .prepare(
        "SELECT access_token FROM authenticated_users WHERE user_id = ?1",
      )
      .bind(name)
      .first("access_token");
  const assertAccess = (row, expected) => {
    assert.equal(row.userId, expected.userId);
    assert.equal(row.token, expected.token);
    assert.equal(row.privateAccess, expected.privateAccess);
  };

  await t.test(
    "rejects missing or invalid bindings before writing credentials",
    async () => {
      assert.match(await users.configurationError("DB"), /D1 binding named DB/);
      assert.match(
        await users.configurationError(""),
        /Set TOKEN_ENCRYPTION_KEY/,
      );
      assert.match(
        await users.configurationError("malformed"),
        /Invalid TOKEN_ENCRYPTION_KEY/,
      );
      assert.equal(await stored("test"), null);
    },
  );

  await t.test(
    "inserts, updates, protects unique management keys and deletes",
    async () => {
      const firstToken = randomBytes(8).toString("hex") + "α";
      const secondToken = randomBytes(8).toString("hex") + "β";
      await users.storeUser("Ada", firstToken, "first", true);
      const sealed = await stored("Ada");
      assert.match(sealed, /^gse\.v1\./);
      assert.equal(nodeCipher.decrypt(sealed, "Ada"), firstToken);
      const expected = {
        userId: "Ada",
        token: firstToken,
        privateAccess: true,
      };
      assertAccess(await users.byName("Ada"), expected);
      assertAccess(await users.byKey("first"), expected);
      assert.equal(await users.byName("ada"), null);
      await assert.rejects(
        async () => users.storeUser("Bob", "fixture", "first", true),
        /UNIQUE constraint/,
      );
      assert.equal(await users.byName("Bob"), null);
      await users.storeUser("Ada", secondToken, "second", false);
      assert.equal(await users.byKey("first"), null);
      assertAccess(await users.byKey("second"), {
        userId: "Ada",
        token: secondToken,
        privateAccess: false,
      });
      assert.equal(await users.remove("second"), 1);
      assert.equal(await users.remove("second"), 0);
    },
  );

  await t.test(
    "authenticates Node ciphertext, rotates previous keys and legacy rows in bounded pages",
    async () => {
      const insert = (name, value) =>
        db
          .prepare(
            "INSERT INTO authenticated_users (user_id, access_token) VALUES (?1, ?2)",
          )
          .bind(name, value);
      const previous = oldCipher.encrypt("fixture-previous", "ada");
      const original = nodeCipher.encrypt("fixture-current", "current");
      await db.batch([
        insert("ada", previous),
        insert("bob", previous),
        insert("current", original),
        insert("legacy", "fixture-plaintext"),
        insert("corrupt", "gse.v1.bad"),
        ...Array.from({ length: 12 }, (_, i) => insert(`user-${i}`, "fixture")),
      ]);
      assert.equal((await users.byName("ada")).token, "fixture-previous");
      assert.equal((await users.byName("bob")).token, null);
      assert.equal((await users.byName("corrupt")).token, null);
      assert.equal(await users.byKey(null), null);
      assert.equal(await users.remove(null), 0);
      const page = await users.rotate(null);
      assert.deepEqual(page.failed, ["bob", "corrupt"]);
      assert.ok(page.next);
      const last = await users.rotate(page.next);
      assert.equal(last.next, null);
      assert.equal(page.encrypted + last.encrypted, 14);
      assert.equal(
        nodeCipher.decrypt(await stored("ada"), "ada"),
        "fixture-previous",
      );
      assert.equal(
        nodeCipher.decrypt(await stored("legacy"), "legacy"),
        "fixture-plaintext",
      );
      assert.equal(await stored("current"), original);
      assert.equal(await stored("bob"), previous);
    },
  );
});
