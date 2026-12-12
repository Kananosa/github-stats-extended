import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { unstable_dev } from "wrangler";

test("Wrangler serves the Wizard, nested docs and static files on the API origin", async (t) => {
  const worker = await unstable_dev(
    fileURLToPath(new URL("../src/index.js", import.meta.url)),
    {
      config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
      local: true,
      persist: false,
      port: 0,
      inspectorPort: 0,
      logLevel: "error",
      experimental: {
        disableExperimentalWarning: true,
        disableDevRegistry: true,
      },
    },
  );
  t.after(() => worker.stop());

  const home = await worker.fetch("/", { redirect: "manual" });
  assert.equal(home.status, 302);
  assert.equal(
    new URL(home.headers.get("Location")).pathname,
    "/frontend/docs/",
  );

  const callback = await worker.fetch("/frontend?code=fixture&mode=private", {
    redirect: "manual",
  });
  assert.ok([200, 307, 308].includes(callback.status));
  if (callback.status !== 200) {
    const location = new URL(
      callback.headers.get("Location"),
      "http://localhost",
    );
    assert.equal(location.pathname, "/frontend/");
    assert.equal(location.search, "?code=fixture&mode=private");
  }

  const wizard = await worker.fetch("/frontend/");
  assert.equal(wizard.status, 200);
  const html = await wizard.text();
  assert.match(html, /Card wizard/i);
  const stylesheet = html.match(/href="(\/frontend\/_astro\/[^"\s]+\.css)"/);
  assert.ok(stylesheet, "built stylesheet URL");
  assert.match(
    (await worker.fetch(stylesheet[1])).headers.get("Content-Type"),
    /text\/css/,
  );

  const docs = await worker.fetch("/frontend/docs/cards/stats/");
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /Stats Card/i);
  for (const path of ["/robots.txt", "/favicon.ico"]) {
    const rootAsset = await worker.fetch(path);
    assert.equal(rootAsset.status, 200, path);
    assert.deepEqual(
      await rootAsset.arrayBuffer(),
      await (await worker.fetch(`/frontend${path}`)).arrayBuffer(),
    );
  }
  for (const path of [
    "/frontend/unknown-asset.js",
    "/api/unknown",
    "/unknown",
  ]) {
    assert.equal((await worker.fetch(path)).status, 404, path);
  }
  const replay = await worker.fetch("/api/repeat-recent", { method: "POST" });
  assert.equal(replay.status, 410);
  const invalid = await worker.fetch("/api/gist");
  assert.equal(invalid.status, 200);
  assert.match(invalid.headers.get("Content-Type"), /image\/svg\+xml/);
  assert.match(await invalid.text(), /<svg\b/);
});
