import { parseArgs } from "node:util";

import { getPlatformProxy, unstable_readConfig } from "wrangler";

import { UserDatabase } from "../src/database.js";

const { values } = parseArgs({
  options: {
    config: { type: "string", default: "wrangler.jsonc" },
    remote: { type: "boolean", default: false },
  },
});

const config = unstable_readConfig({ config: values.config });
const binding = config.d1_databases.find((db) => db.binding === "DB");
if (!binding || Boolean(binding.remote) !== values.remote) {
  throw new Error(
    "Select a config with a DB binding. For remote rotation, set DB remote to true and pass --remote.",
  );
}

const platform = await getPlatformProxy({
  configPath: values.config,
  remoteBindings: values.remote,
});
try {
  const users = new UserDatabase({
    DB: platform.env.DB,
    TOKEN_ENCRYPTION_KEY:
      process.env.TOKEN_ENCRYPTION_KEY ?? platform.env.TOKEN_ENCRYPTION_KEY,
  });
  let cursor = null;
  let encrypted = 0;
  let unreadable = 0;
  do {
    const page = await users.rotateTokenPage(cursor);
    cursor = page.next;
    encrypted += page.encrypted;
    unreadable += page.failed.length;
  } while (cursor !== null);
  console.log(
    `Re-encrypted ${encrypted} tokens. Unreadable rows: ${unreadable}.`,
  );
  if (unreadable) {
    process.exitCode = 1;
  }
} finally {
  await platform.dispose();
}
