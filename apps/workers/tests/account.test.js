import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Miniflare } from "miniflare";

import { applyMigrations } from "./fixtures/migrations.js";

// Only synthetic credentials enter this disposable workerd instance and its D1 database.
test("Workers OAuth and account lifecycle", async (t) => {
  const token = randomBytes(20).toString("hex");
  const origin = "https://example.test";
  const clientSecret = randomBytes(20).toString("hex");
  const redirectUri = `${origin}/frontend`;
  let scope = "user,repo";
  let rejectExchange = false;
  let revocationStatus = 204;
  const requests = [];
  const mf = new Miniflare({
    script:
      'import { handleAccount } from "./src/account.js"; export default { fetch: handleAccount }',
    scriptPath: fileURLToPath(new URL("../account-test.js", import.meta.url)),
    modulesRoot: fileURLToPath(new URL("../", import.meta.url)),
    modules: true,
    modulesRules: [{ type: "ESModule", include: ["**/*.js"] }],
    compatibilityDate: "2026-01-01",
    d1Databases: ["DB"],
    bindings: {
      OAUTH_CLIENT_ID: "fixture",
      OAUTH_CLIENT_SECRET: clientSecret,
      OAUTH_REDIRECT_URI: redirectUri,
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    },
    outboundService: async (req) => {
      requests.push(req.url);
      assert.equal(req.headers.has("X-User-Key"), false);
      if (req.url === "https://github.com/login/oauth/access_token") {
        const data = new URLSearchParams(await req.text());
        assert.equal(data.get("client_secret"), clientSecret);
        assert.equal(data.get("redirect_uri"), redirectUri);
        return Response.json(
          rejectExchange
            ? { error_description: token }
            : { access_token: token, scope },
        );
      }
      if (req.url === "https://api.github.com/user") {
        assert.equal(req.headers.get("Authorization"), `Bearer ${token}`);
        return Response.json({ login: "octocat" });
      }
      assert.equal(
        req.url,
        "https://api.github.com/applications/fixture/grant",
      );
      assert.equal(req.method, "DELETE");
      assert.deepEqual(await req.json(), { access_token: token });
      assert.equal(
        req.headers.get("Authorization"),
        `Basic ${btoa(`fixture:${clientSecret}`)}`,
      );
      return new Response(null, { status: revocationStatus });
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await applyMigrations(db);
  const call = (path, init = {}) =>
    mf.dispatchFetch(origin + path, { ...init, redirect: "manual" });
  assert.deepEqual(await (await call("/api/oauth/availability")).json(), {
    enabled: true,
  });
  const alternate = await mf.dispatchFetch(
    "https://alias.test/api/oauth/authorize?mode=private",
    { redirect: "manual" },
  );
  assert.equal(
    alternate.headers.get("Location"),
    `${origin}/api/oauth/authorize?mode=private`,
  );
  assert.equal(alternate.headers.get("Set-Cookie"), null);
  const auth = async (options = {}) => {
    const {
      mode = "private",
      key = "first-key",
      invalidState = false,
    } = options;
    const start = await call(`/api/oauth/authorize?mode=${mode}`);
    assert.equal(start.status, 302);
    const cookie = start.headers.get("Set-Cookie");
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    const url = new URL(start.headers.get("Location"));
    assert.equal(
      url.searchParams.get("scope"),
      mode === "private" ? "user,repo" : null,
    );
    assert.equal(url.searchParams.get("redirect_uri"), redirectUri);
    assert.equal(url.searchParams.get("client_secret"), null);
    return call("/api/authenticate", {
      method: "POST",
      headers: { Cookie: cookie.split(";")[0], "X-User-Key": key },
      body: new URLSearchParams({
        code: "github-fixture-code",
        state: invalidState ? "mismatch" : url.searchParams.get("state"),
      }),
    });
  };
  const metadata = (key) =>
    call("/api/user-access/", { headers: { "X-User-Key": key } });
  assert.equal((await auth({ invalidState: true })).status, 400);
  assert.deepEqual(requests, []);
  const oversized = await call("/api/authenticate", {
    method: "POST",
    body: new URLSearchParams({ code: "a".repeat(17 * 1024) }),
  });
  assert.equal(oversized.status, 413);
  assert.deepEqual(requests, []);
  const login = await auth({ mode: "private" });
  assert.equal(
    login.status,
    200,
    JSON.stringify([requests, await login.text()]),
  );
  const info = await metadata("first-key");
  assert.deepEqual(await info.json(), { privateAccess: true });
  assert.match(info.headers.get("Cache-Control"), /private, no-store/);
  const row = () =>
    db
      .prepare(
        "SELECT auth_revision,access_token FROM authenticated_users WHERE user_id='octocat'",
      )
      .first();
  const first = await row();
  assert.match(first.access_token, /^gse\.v1\./);
  const secondLogin = await auth({ mode: "public", key: "second-key" });
  assert.deepEqual(await secondLogin.json(), {
    userId: "octocat",
    needDowngrade: true,
  });
  assert.notEqual((await row()).auth_revision, first.auth_revision);
  assert.equal((await metadata("first-key")).status, 404);
  revocationStatus = 500;
  const failedDowngrade = await call("/api/downgrade?user_key=second-key", {
    headers: { Accept: "text/html" },
  });
  assert.equal(failedDowngrade.status, 500);
  assert.match(await failedDowngrade.text(), /Return to the Wizard/);
  assert.equal((await metadata("second-key")).status, 200);
  revocationStatus = 204;
  const grant = await call("/api/downgrade", {
    method: "POST",
    body: new URLSearchParams({ user_key: "second-key" }),
  });
  assert.equal(grant.status, 302);
  assert.equal(
    new URL(grant.headers.get("Location")).searchParams.get("scope"),
    null,
  );
  assert.equal((await metadata("second-key")).status, 404);
  scope = "";
  const publicLogin = await auth({ mode: "public", key: "third-key" });
  assert.deepEqual(await publicLogin.json(), {
    userId: "octocat",
    needDowngrade: false,
  });
  assert.deepEqual(await (await metadata("third-key")).json(), {
    privateAccess: false,
  });
  assert.equal((await call("/api/downgrade?user_key=third-key")).status, 400);
  assert.equal((await call("/api/delete-user?user_key=third-key")).status, 200);
  assert.equal(await row(), null);
  rejectExchange = true;
  const error = await auth();
  assert.equal(error.status, 400);
  assert.ok(!(await error.text()).includes(token));
  assert.equal(await row(), null);
});
