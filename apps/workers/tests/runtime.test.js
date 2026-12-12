import assert from "node:assert/strict";
import { test } from "node:test";

import { retryer } from "@stats-organization/github-readme-stats-core";

import { normalizeCardBindings, runWithBindings } from "../src/runtime.js";

test("native Wrangler vars reach core and invalid allowlists are reported", async () => {
  const env = normalizeCardBindings({
    WHITELIST: ["alice", "bob"],
    FETCH_MULTI_PAGE_STARS: true,
    PUBLIC_ONLY_PATS: false,
    CACHE_SECONDS: 30,
  });
  assert.equal(env.PUBLIC_ONLY_PATS, "false");
  assert.equal(env.CACHE_SECONDS, "30");
  await runWithBindings(env, async ({ config }) => {
    assert.deepEqual(config.whitelist, ["alice", "bob"]);
    assert.equal(config.fetchMultiPageStars, Infinity);
  });
  assert.throws(() => normalizeCardBindings({ WHITELIST: true }), /WHITELIST/);
  assert.throws(
    () => normalizeCardBindings({ UPSTREAM_TIMEOUT_MS: 0 }),
    /UPSTREAM_TIMEOUT_MS/,
  );
});

test("GitHub search rotates on rate limiting and preserves ordinary 403s", async (t) => {
  const credentials = [];
  const responses = [
    Response.json(
      { message: "Access denied" },
      { status: 403, headers: { "retry-after": "2" } },
    ),
    Response.json({ total_count: 27 }),
    Response.json({ message: "Access denied" }, { status: 403 }),
    Response.json({
      errors: [{ type: "OTHER" }, { message: "secondary rate limit" }],
    }),
    Response.json({ total_count: 8 }),
  ];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    credentials.push(init.headers.get("authorization"));
    return responses.shift();
  });
  await runWithBindings(
    { PAT_1: "first", PAT_2: "second" },
    async ({ config }) => {
      const search = (_variables, token) =>
        config.http.get("https://api.github.com/search/issues", {
          headers: { Authorization: `Bearer ${token}` },
        });
      assert.equal((await retryer(search, {})).data.total_count, 27);
      assert.notEqual(credentials[0], credentials[1]);
      assert.equal((await retryer(search, {})).status, 403);
      assert.equal((await retryer(search, {})).data.total_count, 8);
      assert.equal(credentials.length, 5);
    },
  );
});

test("upstream timeout ends the logical call after one attempt", async (t) => {
  const mock = t.mock.method(
    globalThis,
    "fetch",
    (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener(
          "abort",
          () => reject(init.signal.reason),
          { once: true },
        );
      }),
  );
  await runWithBindings(
    { PAT_1: "first", UPSTREAM_TIMEOUT_MS: "10" },
    async ({ config }) => {
      await assert.rejects(
        retryer(
          () => config.http.get("https://api.github.com/search/issues"),
          {},
        ),
        /timed out/,
      );
      assert.equal(mock.mock.callCount(), 1);
    },
  );
});

test("public custom WakaTime GET follows a same-host HTTP redirect", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url.href);
    return calls.length === 1
      ? Response.redirect("http://waka.example/stats")
      : Response.json({ data: { username: "alice" } });
  });
  await runWithBindings({}, async ({ config }) => {
    assert.equal(
      (await config.http.get("https://waka.example/user")).data.data.username,
      "alice",
    );
    assert.deepEqual(calls, [
      "https://waka.example/user",
      "http://waka.example/stats",
    ]);
  });
});
