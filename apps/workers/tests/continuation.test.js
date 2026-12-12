import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { Miniflare } from "miniflare";

import statsFixture from "../../frontend/src/wizard/mockData/user_stats.json" with { type: "json" };

import { applyMigrations } from "./fixtures/migrations.js";

test("the same card URL completes 51 star pages, adaptive date ranges and PAT retries across workerd requests", async (t) => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/index.js", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["@stats/source"],
    external: ["node:async_hooks"],
  });
  const pages = [];
  const ranges = [];
  const retryTokens = [];
  const bindings = { FETCH_MULTI_PAGE_STARS: "true", CACHE_SECONDS: "0" };
  for (let index = 1; index <= 13; index++) {
    bindings[`PAT_${index}`] = `fixture-${index}`;
  }
  let attempts = 0;
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2026-01-01",
    compatibilityFlags: ["nodejs_als"],
    bindings,
    d1Databases: ["DB"],
    outboundService: async (request) => {
      attempts++;
      const { query, variables } = await request.json();
      if (query.includes("query userReposContributedTo")) {
        const blocks = [
          ...query.matchAll(
            /(range_\d+): contributionsCollection\(from: "([^"]+)", to: "([^"]+)"\)/g,
          ),
        ];
        assert.ok(blocks.length > 0 && blocks.length <= 2);
        const user = {};
        for (const [, key, from, to] of blocks) {
          const date = from.slice(0, 10);
          const fullYear =
            from.slice(5, 10) === "01-01" && to.slice(5, 10) === "12-31";
          ranges.push([from, to]);
          const repoNames = fullYear
            ? Array.from({ length: 100 }, (_, i) => `saturated/${i}`)
            : ["counted/common", `counted/${date}`, "Test/own"];
          user[key] = {
            commitContributionsByRepository: repoNames.map((nameWithOwner) => ({
              repository: { nameWithOwner },
            })),
            issueContributionsByRepository: [],
            pullRequestContributionsByRepository: [],
          };
        }
        return Response.json({ data: { user } });
      }
      const page = variables.after ? Number(variables.after) + 1 : 1;
      if (page === 5 && retryTokens.length < 10) {
        retryTokens.push(request.headers.get("Authorization"));
        return Response.json({
          errors: [{ type: "RATE_LIMITED", message: "rate limit" }],
        });
      }
      if (page === 5) {
        retryTokens.push(request.headers.get("Authorization"));
      }
      pages.push(page);
      const nodes = Array.from({ length: page === 51 ? 1 : 100 }, () => ({
        name: "starred",
        stargazerCount: 2,
      }));
      const repositories = {
        totalCount: 5001,
        pageInfo: { hasNextPage: page < 51, endCursor: String(page) },
        nodes,
      };
      const user =
        page === 1
          ? {
              ...statsFixture.data.user,
              login: "Test",
              repositories,
              contributionsCollection: {
                contributionYears: [2020, 2021, 2022, 2023, 2024, 2025],
              },
            }
          : { repositories };
      return Response.json({ data: { user } });
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await applyMigrations(db);
  let url =
    "http://local.test/api?username=Test&show=all_time_contribs&number_format=long";
  let pending = 0;
  for (let i = 0; i < 25; i++) {
    attempts = 0;
    const response = await mf.dispatchFetch(url, { redirect: "manual" });
    const text = await response.text();
    assert.ok(attempts <= 32);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
    if (response.status === 200) {
      assert.match(text, /data-testid="stars"\s*>10[,.]?002</);
      assert.match(text, /data-testid="all_time_contribs"\s*>13</);
      break;
    }
    assert.equal(response.status, 307, text);
    const next = new URL(response.headers.get("Location"));
    assert.equal(next.origin, new URL(url).origin);
    assert.equal(next.searchParams.get("__gse_continue"), String(pending + 1));
    // A domain change on the same instance must preserve the saved generation.
    next.host = "another.test";
    url = next.href;
    pending++;
  }
  assert.deepEqual(
    pages,
    Array.from({ length: 51 }, (_, i) => i + 1),
  );
  assert.equal(new Set(retryTokens).size, 11);
  assert.equal(ranges.length, 18);
  assert.ok(pending >= 1 && pending <= 3);
  assert.equal(
    await db.prepare("SELECT COUNT(*) AS n FROM card_progress").first("n"),
    0,
  );
  assert.equal(
    await db
      .prepare("SELECT COUNT(*) AS n FROM card_progress_repos")
      .first("n"),
    0,
  );
});

test("concurrent checkpoints, auth revision changes and expiry isolate generations", async (t) => {
  const fixture = `import {withProgress} from './src/continuation.js';
  export default {fetch: async (request, env) => {
    const headers = request.headers;
    const result=await withProgress({db:env.DB,identity:['card',headers.get('revision')],shouldPause:()=>true},async p=> {
      const steps=p.state.steps ?? 0;
      if (headers.get('finish')) return {steps,count:await p.repoCount()};
      // Let competing invocations read the same checkpoint before their batch.
      await new Promise(resolve=>setTimeout(resolve,5));
      p.state.steps=steps+1;
      p.addRepo('common'); p.addRepo('step'+steps);
      p.beforeAttempt();
    });
    return Response.json(result);
  }};`;
  const mf = new Miniflare({
    modules: true,
    script: fixture,
    scriptPath: fileURLToPath(new URL("../fixture.js", import.meta.url)),
    modulesRoot: fileURLToPath(new URL("../", import.meta.url)),
    modulesRules: [{ type: "ESModule", include: ["**/*.js"] }],
    compatibilityDate: "2026-01-01",
    d1Databases: ["DB"],
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await applyMigrations(db);
  const request = async (revision, finish = false) =>
    (
      await mf.dispatchFetch("http://local.test/card", {
        headers: finish ? { revision, finish: "1" } : { revision },
      })
    ).json();
  await request("old");
  assert.deepEqual(await request("new", true), {
    pending: false,
    value: { steps: 0, count: 0 },
  });
  await Promise.all([request("old"), request("old")]);
  const { value } = await request("old", true);
  // A later caller can observe the first one's committed step. Either ordering
  // gives exactly one unique entry per completed step plus the shared name.
  assert.ok(value.steps === 2 || value.steps === 3);
  assert.equal(value.count, value.steps + 1);
  await request("expired");
  await db.prepare("UPDATE card_progress SET expires_at=1").run();
  await request("expired");
  assert.deepEqual(await request("expired", true), {
    pending: false,
    value: { steps: 1, count: 2 },
  });
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM card_progress").first("n"),
    0,
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) AS n FROM card_progress_repos")
      .first("n"),
    0,
  );
});
