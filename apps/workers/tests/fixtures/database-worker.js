// eslint-disable-next-line import-x/no-unresolved -- Built into workerd.
import { WorkerEntrypoint } from "cloudflare:workers";

import { UserDatabase } from "../../src/database.js";

// Only the local Miniflare test instantiates this entrypoint.
export default class DatabaseFixture extends WorkerEntrypoint {
  storeUser(...args) {
    return new UserDatabase(this.env).storeUser(...args);
  }

  byKey(key) {
    return new UserDatabase(this.env).getUserAccessByKey(key);
  }

  byName(name) {
    return new UserDatabase(this.env).getUserAccessByName(name);
  }

  remove(key) {
    return new UserDatabase(this.env).deleteUser(key);
  }

  rotate(after, dryRun) {
    return new UserDatabase(this.env).rotateTokenPage(after, dryRun);
  }

  async configurationError(key) {
    try {
      const env =
        key === "DB"
          ? { DB: {} }
          : { DB: this.env.DB, TOKEN_ENCRYPTION_KEY: key };
      await new UserDatabase(env).storeUser("test", "fixture", "key", false);
      return null;
    } catch (err) {
      return err.message;
    }
  }
}
