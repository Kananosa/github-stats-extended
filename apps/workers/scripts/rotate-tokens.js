import { parseArgs } from "node:util";

import { getPlatformProxy, unstable_readConfig } from "wrangler";

import { UserDatabase } from "../src/database.js";
import { AccessTokenCipher } from "../src/token-encryption.js";

const { values } = parseArgs({
  options: {
    config: { type: "string", default: "wrangler.jsonc" },
    remote: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    apply: { type: "boolean", default: false },
    "verify-user": { type: "string" },
  },
});
if (values.apply && values["dry-run"]) {
  throw new Error("Choose --dry-run or --apply.");
}
const config = unstable_readConfig({ config: values.config });
const binding = config.d1_databases.find((db) => db.binding === "DB");
if (!binding || Boolean(binding.remote) !== values.remote) {
  throw new Error(
    "Select a config with a DB binding. For remote rotation, set DB remote to true and pass --remote.",
  );
}
if (values.remote && values.apply && !values["verify-user"]) {
  throw new Error(
    "For remote writes, sign in to the deployed Worker with the new key configured and pass --verify-user YOUR_LOGIN.",
  );
}
const platform = await getPlatformProxy({
  configPath: values.config,
  remoteBindings: values.remote,
});
try {
  const secret =
    process.env.TOKEN_ENCRYPTION_KEY ?? platform.env.TOKEN_ENCRYPTION_KEY;
  const db = platform.env.DB;
  const users = new UserDatabase({ DB: db, TOKEN_ENCRYPTION_KEY: secret });
  if (values["verify-user"]) {
    const row = await db
      .prepare(
        "SELECT user_id, access_token FROM authenticated_users WHERE user_id = ?1 COLLATE NOCASE",
      )
      .bind(values["verify-user"])
      .first();
    const cipher = await AccessTokenCipher.fromSecret(secret);
    if (!row || !(await cipher.open(row.access_token, row.user_id)).current) {
      throw new Error(
        "The verification account was not encrypted with the first local key. Check the deployed key order and sign in again.",
      );
    }
  }
  /** @returns {Promise<number>} Number of rows that could not be decrypted. */
  async function walk(dryRun) {
    let cursor = null;
    let count = 0;
    let unreadable = 0;
    do {
      const page = await users.rotateTokenPage(cursor, dryRun);
      cursor = page.next;
      count += dryRun ? page.candidates : page.encrypted;
      unreadable += page.failed.length;
    } while (cursor !== null);
    console.log(
      `${dryRun ? "Tokens to re-encrypt" : "Re-encrypted tokens"}: ${count}. Unreadable rows: ${unreadable}.`,
    );
    return unreadable;
  }
  if (await walk(true)) {
    process.exitCode = 1;
  } else if (values.apply && (await walk(false))) {
    process.exitCode = 1;
  }
} finally {
  await platform.dispose();
}
