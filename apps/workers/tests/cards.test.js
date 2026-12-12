import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { Miniflare } from "miniflare";

import { AccessTokenCipher } from "../../backend/src/common/tokenEncryption.js";

import { applyMigrations } from "./fixtures/migrations.js";

const fixture = async (name) =>
  JSON.parse(
    await readFile(
      new URL(
        `../../frontend/src/wizard/mockData/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );

// Fault injection goes in the test entry, leaving the deployed Worker free of test bindings.
const entry = `import { handleCards } from './src/cards.js';
export default { async fetch(request, env) {
 if (request.headers.has('X-Test-Cache-Failure')) {
   Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: { match() { throw Error(); }, put() { throw Error(); } } } });
 }
 if (request.headers.has('X-Test-Cache-Ttl')) env = {...env, CACHE_SECONDS:'60', PUBLIC_ONLY_PATS:'false'};
 if (request.headers.has('X-Test-No-Key')) env = {...env, TOKEN_ENCRYPTION_KEY:''};
 if (request.headers.has('X-Test-Invalid-Database')) env = {...env, DB:{prepare(){}}};
 if (request.headers.has('X-Test-Unmigrated')) env = {...env, DB:env.EMPTY_DB};
 if (request.headers.has('X-Test-Whitelist')) env = {...env, WHITELIST:'allowed'};
 if (request.headers.has('X-Test-Many-Pat')) env = {...env, VERSION:{id:'many-pats-'+request.headers.get('X-Test-Many-Pat')}, ...Object.fromEntries(Array.from({length:Number(request.headers.get('X-Test-Many-Pat'))-2},(_,i)=>['PAT_'+(3+i),'fixture-'+i]))};
 const result = await handleCards(request, env);
 return result ?? new Response(null, { status: 404 });
} };`;
const bundled = await build({
  stdin: {
    contents: entry,
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  external: ["node:async_hooks"],
  write: false,
});

test("card HTTP behavior in workerd with D1 and Cache API", async (t) => {
  const key = randomBytes(32);
  const token = randomBytes(24).toString("hex");
  const patOne = "instance-token-one";
  const patTwo = "instance-token-two";
  const gists = await fixture("gist-graphql");
  const repo = await fixture("repository");
  const stats = await fixture("user_stats");
  const langs = await fixture("top_languages");
  const waka = await fixture("wakatime_proxy");
  let calls = 0;
  let rejected;
  let slow = false;
  let systemError = false;
  const mf = new Miniflare({
    modules: true,
    script: bundled.outputFiles[0].text,
    compatibilityDate: "2026-01-01",
    compatibilityFlags: ["nodejs_als"],
    d1Databases: ["DB", "EMPTY_DB"],
    bindings: {
      PAT_1: patOne,
      PAT_2: patTwo,
      PUBLIC_ONLY_PATS: "true",
      CACHE_SECONDS: "1",
      TOKEN_ENCRYPTION_KEY: key.toString("hex"),
    },
    outboundService: async (req) => {
      calls++;
      assert.equal(req.headers.has("X-User-Key"), false);
      if (slow) {
        await new Promise((resolve) => setTimeout(resolve, 1250));
      }
      if (new URL(req.url).hostname === "wakatime.com") {
        return Response.json({ data: waka });
      }
      const { query, variables } = await req.json();
      const credential = req.headers.get("Authorization").split(" ")[1];
      if (systemError) {
        return Response.json({ message: credential }, { status: 503 });
      }
      if (query.includes("rateLimit")) {
        return Response.json({ data: { rateLimit: { remaining: 17 } } });
      }
      if (query.includes("query gistInfo")) {
        if (
          variables.gistName === "rotate" &&
          (!rejected || rejected === credential)
        ) {
          rejected = credential;
          return Response.json({ message: "Bad credentials" }, { status: 401 });
        }
        const data = structuredClone(gists);
        data.data.viewer.gist.isPublic = variables.gistName !== "secret";
        data.data.viewer.gist.description = `description-${variables.gistName}`;
        return Response.json(data);
      }
      if (query.includes("query getRepo")) {
        return Response.json(repo);
      }
      if (query.includes("query topLanguages")) {
        return Response.json(langs);
      }
      if (query.includes("query userInfo")) {
        const data = structuredClone(stats);
        data.data.user.name =
          credential === token ? "Authenticated" : "Instance";
        return Response.json(data);
      }
      throw Error("Unexpected GitHub request");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await applyMigrations(db);
  const get = (path, init) =>
    mf.dispatchFetch("https://example.test" + path, init);
  await t.test(
    "all five SVG routes, validation, proxy, status and duplicate query keys",
    async () => {
      for (const path of [
        "/api?username=fixture",
        "/api/top-langs?username=fixture",
        "/api/pin?username=fixture&repo=public",
        "/api/wakatime?username=alan",
        "/api/gist/?id=first&id=last",
      ]) {
        const response = await get(path);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("Content-Type"), "image/svg+xml");
        const body = await response.text();
        assert.match(body, /<svg\b/);
        if (path.includes("gist")) {
          assert.match(body, /description-last/);
        }
      }
      const before = calls;
      assert.match(
        await (await get("/api/top-langs?username=xyz&layout=invalid")).text(),
        /Incorrect layout/,
      );
      assert.equal(calls, before);
      assert.equal(
        (await (await get("/api/status/up?type=json")).json()).up,
        true,
      );
      assert.deepEqual(
        (await (await get("/api/status/pat-info")).json()).validPATs,
        ["PAT_1", "PAT_2"],
      );
      assert.deepEqual(
        await (await get("/api/wakatime-proxy?username=alan")).json(),
        waka,
      );
    },
  );
  await t.test(
    "unbound databases fall back to uncached embeds and allowlists reject before contacting GitHub",
    async () => {
      const before = calls;
      const dbFailure = await get("/api?username=fixture", {
        headers: { "X-Test-Invalid-Database": "1" },
      });
      assert.equal(dbFailure.status, 200);
      assert.match(await dbFailure.text(), /Instance/);
      assert.match(dbFailure.headers.get("Cache-Control"), /no-store/);
      assert.equal(
        dbFailure.headers.get("X-GSE-Account-Fallback"),
        "account-storage-unavailable",
      );
      const denied = await get("/api?username=fixture", {
        headers: { "X-Test-Whitelist": "1" },
      });
      assert.match(await denied.text(), /not whitelisted/);
      assert.equal(calls, before + 1);
      assert.match(
        await (
          await get("/api?username=ALLOWED", {
            headers: { "X-Test-Whitelist": "1" },
          })
        ).text(),
        /Instance/,
      );
    },
  );
  await t.test(
    "fresh D1 without tables still serves the three username cards from the instance",
    async () => {
      for (const path of [
        "/api?username=fixture",
        "/api/top-langs?username=fixture",
        "/api/pin?username=fixture&repo=public",
      ]) {
        const response = await get(path, {
          headers: { "X-Test-Unmigrated": "1" },
        });
        assert.equal(response.status, 200);
        assert.equal(
          response.headers.get("X-GSE-Account-Fallback"),
          "account-storage-unavailable",
        );
        assert.match(await response.text(), /<svg/);
        assert.equal(response.headers.has("X-GSE-Card-Status"), false);
      }
    },
  );
  await t.test(
    "rate-limited or rejected PAT rotates; public card caches until expiry",
    async () => {
      const before = calls;
      const first = await get("/api/gist?id=rotate");
      assert.equal(first.headers.get("X-GSE-Cache"), "MISS");
      assert.match(await first.text(), /description-rotate/);
      assert.equal(calls, before + 2);
      const hit = await get("/api/gist?id=rotate");
      assert.equal(hit.headers.get("X-GSE-Cache"), "HIT");
      await hit.text();
      assert.equal(calls, before + 2);
      await new Promise((resolve) => setTimeout(resolve, 2100));
      await (await get("/api/gist?id=rotate")).text();
      assert.ok(calls > before + 2);
    },
  );
  await t.test(
    "public gist hits return remaining freshness without aggregate PAT attestation",
    async () => {
      const init = { headers: { "X-Test-Cache-Ttl": "1" } };
      await (await get("/api/gist?id=public", init)).text();
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const hit = await get("/api/gist?id=public", init);
      assert.equal(hit.headers.get("X-GSE-Cache"), "HIT");
      const remaining = Number(
        /max-age=(\d+)/.exec(hit.headers.get("Cache-Control"))[1],
      );
      assert.ok(remaining > 0 && remaining < 60);
    },
  );
  await t.test("public concurrent misses return complete SVGs", async () => {
    slow = true;
    const before = calls;
    const results = await Promise.all([
      get("/api/gist?id=pending"),
      get("/api/gist?id=pending"),
    ]);
    slow = false;
    for (const response of results) {
      assert.match(await response.text(), /description-pending/);
    }
    assert.equal(calls, before + 1);
  });
  await t.test(
    "private previews, private gists and account transitions bypass cached responses",
    async () => {
      assert.match(
        await (await get("/api?username=private")).text(),
        /Instance/,
      );
      await db
        .prepare(
          "INSERT INTO authenticated_users (user_id,access_token,user_key,private_access,auth_revision) VALUES (?,?,?,?,?)",
        )
        .bind(
          "private",
          new AccessTokenCipher([key]).encrypt(token, "private"),
          "viewer",
          1,
          "revision",
        )
        .run();
      const response = await get("/api?username=PRIVATE");
      assert.match(response.headers.get("Cache-Control"), /private.*no-store/);
      const body = await response.text();
      assert.match(body, /Authenticated/);
      assert.ok(!body.includes(token));
      assert.equal(
        (await get("/api/gist?id=x", { headers: { "X-User-Key": "unknown" } }))
          .status,
        401,
      );
      const snapshot = await get("/api?username=private", {
        headers: { "X-User-Key": "viewer", "X-GSE-Preview": "data" },
      });
      assert.match(snapshot.headers.get("Cache-Control"), /no-store/);
      assert.equal((await snapshot.json()).name, "Authenticated");
      const authenticated = await get("/api/gist?id=x", {
        headers: { "X-User-Key": "viewer" },
      });
      assert.match(authenticated.headers.get("Cache-Control"), /no-store/);
      for (const path of [
        "/api/gist?id=secret",
        "/api/gist?id=z&code=credential",
      ]) {
        const before = calls;
        for (let i = 0; i < 2; i++) {
          assert.match(
            (await get(path)).headers.get("Cache-Control"),
            /no-store/,
          );
        }
        assert.equal(calls, before + 2);
      }
    },
  );
  await t.test(
    "unreadable account keys use uncached instance cards while management requests require reauthorization",
    async () => {
      await db
        .prepare(
          "UPDATE authenticated_users SET access_token='gse.v1.corrupt' WHERE user_id='private'",
        )
        .run();
      const before = calls;
      const response = await get("/api?username=private");
      assert.match(response.headers.get("Cache-Control"), /no-store/);
      assert.match(await response.text(), /Instance/);
      assert.equal(
        response.headers.get("X-GSE-Account-Fallback"),
        "account-token-unavailable",
      );
      assert.equal(calls, before + 1);
      const misconfigured = await get("/api?username=private", {
        headers: { "X-Test-No-Key": "1" },
      });
      assert.match(await misconfigured.text(), /Instance/);
      assert.match(misconfigured.headers.get("Cache-Control"), /no-store/);
      assert.equal(
        (
          await get("/api?username=private", {
            headers: { "X-User-Key": "viewer" },
          })
        ).status,
        401,
      );
    },
  );
  await t.test(
    "a 12-token diagnostic completes in one HTTP request",
    async () => {
      const before = calls;
      const options = { headers: { "X-Test-Many-Pat": "12" } };
      const finished = await get("/api/status/pat-info", options);
      assert.equal(finished.status, 200);
      assert.equal((await finished.json()).validPATs.length, 12);
      assert.equal(calls - before, 12);
    },
  );
  await t.test("40 PATs redirect once to a complete diagnostic", async () => {
    const before = calls;
    const options = {
      headers: { "X-Test-Many-Pat": "40" },
      redirect: "manual",
    };
    const redirect = await get("/api/status/pat-info", options);
    assert.equal(redirect.status, 307);
    assert.match(redirect.headers.get("Cache-Control"), /no-store/);
    const finished = await mf.dispatchFetch(
      redirect.headers.get("Location"),
      options,
    );
    assert.equal(finished.status, 200);
    assert.equal((await finished.json()).validPATs.length, 40);
    assert.equal(calls - before, 40);
  });
  await t.test(
    "upstream errors omit credentials; both Cache API failures fall back to rendering",
    async () => {
      systemError = true;
      const response = await get("/api/gist?id=fail");
      const body = await response.text();
      assert.ok(!body.includes(patOne) && !body.includes(patTwo));
      systemError = false;
      const before = calls;
      for (let i = 0; i < 2; i++) {
        assert.match(
          await (
            await get("/api/gist?id=broken-cache", {
              headers: { "X-Test-Cache-Failure": "1" },
            })
          ).text(),
          /description-broken-cache/,
        );
      }
      assert.equal(calls, before + 2);
    },
  );
});
