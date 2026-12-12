# Deploy on Cloudflare Workers Free

One Worker serves the five card endpoints, the Wizard at `/frontend/`, the documentation at `/frontend/docs/`, and account management on the same origin. The deployment uses D1, Workers Static Assets and the Workers Cache API. It requires no PostgreSQL, KV, queue, Cron Trigger or external server.

## Run locally

Install **Node 24.x** and activate the exact pnpm release pinned in the root `package.json`. With Corepack installed, run these commands from the repository root in a shell or PowerShell.

```sh
corepack enable
corepack install
pnpm install --frozen-lockfile
cd apps/workers
pnpm exec wrangler d1 migrations apply DB --local
pnpm dev
```

Open `/frontend/` at the address printed by Wrangler. For a specific local port use `pnpm dev --port 8788`. `pnpm dev` builds the current core and frontend, then starts Wrangler. Wrangler reloads Worker source changes. After editing the core or frontend, run `pnpm build` in another terminal in `apps/workers` and reload the page. The root `pnpm build:workers` command builds the same artifacts. `pnpm build:frontend` produces the separate Docker/Vercel frontend.

Guest previews use fixtures. For live GitHub cards set `PAT_1` in the ignored `apps/workers/.dev.vars` file. Number additional tokens `PAT_2`, `PAT_3`, and so on. WakaTime uses its own API. For local OAuth, register a GitHub OAuth application with a callback at the Wrangler origin followed by `/frontend` and use the same URL for `OAUTH_REDIRECT_URI`.

| Binding or setting                                             | Purpose                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DB`                                                           | D1 database with all tracked migrations for accounts and resumable calculations. The all-zero UUID is reserved for local setup.                                                                                          |
| `ASSETS`, `VERSION`                                            | Wrangler binds the built files and version metadata. New versions get fresh cache entries.                                                                                                                               |
| `PAT_1`, `PAT_2`, …                                            | GitHub credentials for instance-backed cards. Use public-only tokens for a public instance.                                                                                                                              |
| `PUBLIC_ONLY_PATS`                                             | Set to `"true"` when **every** instance PAT can access public data only. Enables shared caching of eligible public GitHub aggregates. A private-capable instance PAT can change totals even on requests without a login. |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REDIRECT_URI` | Runtime settings for public/private login, downgrade and grant revocation.                                                                                                                                               |
| `TOKEN_ENCRYPTION_KEY`                                         | Account token storage uses a 32-byte key in base64 or hex. The first key in a comma-separated list encrypts, and the full list can decrypt.                                                                              |
| `WHITELIST`, `GIST_WHITELIST`, `EXCLUDE_REPO`                  | Comma-separated names or a JSON array of names.                                                                                                                                                                          |
| `FETCH_MULTI_PAGE_STARS`                                       | Set `true` for all pages or a positive page count. Defaults to one page.                                                                                                                                                 |
| `CACHE_SECONDS`                                                | Override the default card cache duration in seconds. Zero turns off caching.                                                                                                                                             |
| `UPSTREAM_TIMEOUT_MS`                                          | Timeout for an upstream attempt including redirects. Defaults to 15000 ms and accepts integers from 1 to 60000.                                                                                                          |
| `SITE_ORIGIN`                                                  | Canonical site origin for the built sitemap and pages. Set in `wrangler.jsonc` vars or in the build environment. Production builds require an HTTPS origin. Local builds default to `http://localhost:8787`.             |

From `apps/workers`, run `pnpm build` and `pnpm test:workers` for local workerd, D1, cache, asset and mocked upstream tests. The `nodejs_als` flag exposes `AsyncLocalStorage` to carry per-request configuration, credentials and budgets through the existing async fetchers. [Compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#nodejs-asynclocalstorage)

## Production setup

Run the following from `apps/workers`.

1. Sign in with `pnpm exec wrangler login`. Select your account's **Workers & Pages** overview and find or register its `workers.dev` subdomain. The default hostname is `<name>.<account-subdomain>.workers.dev`, with `name` from `wrangler.jsonc`. You can select a custom hostname as the canonical origin instead. [Cloudflare workers.dev subdomains](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
2. Run `pnpm exec wrangler d1 create github-stats-extended`. Replace `database_id` in `wrangler.jsonc` with the returned UUID. Set `vars.SITE_ORIGIN` to your canonical HTTPS origin, for example `https://stats.example.com`. For public-only instance tokens, set `vars.PUBLIC_ONLY_PATS` to `"true"`. Wrangler preserves dashboard variables on deployment. Put settings used by the static build, including `SITE_ORIGIN`, in the local config or build environment.
3. Run `pnpm dry-run` to validate the D1 ID and origin, clean and build the Workers assets, and bundle the Worker locally. Run **`pnpm run deploy`** to build, check the bundle, apply outstanding D1 migrations remotely and deploy. The command stops if any step fails. Add a custom domain under **Workers & Pages → your Worker → Settings → Domains & Routes** if applicable. [Cloudflare custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
4. Set `PAT_1` with `pnpm exec wrangler secret put PAT_1`. Add additional PATs using the next numbered name.
5. To enable accounts, register a GitHub OAuth app using the canonical origin followed by `/frontend` as the callback. Set `OAUTH_CLIENT_ID` and `OAUTH_REDIRECT_URI` in `wrangler.jsonc` vars. Store `OAUTH_CLIENT_SECRET` and `TOKEN_ENCRYPTION_KEY` using `pnpm exec wrangler secret put NAME`. Generate the key with `openssl rand -base64 32` or an equivalent secure generator, and keep a recoverable copy. Run `pnpm run deploy` after changing vars or the origin. Use the callback hostname for login and account management when serving cards on multiple hostnames.
6. Check `/api/status/up?type=json`, a real card, `/frontend/docs/` and the OAuth flow on the canonical origin.

### Upgrade an existing deployment

Update the checkout and run `pnpm install --frozen-lockfile` from the repository root using Node 24.x. Preserve the instance's database UUID, origin and settings. From `apps/workers`, run `pnpm exec wrangler d1 migrations list DB --remote` to review pending migrations and `pnpm run deploy` to rebuild, migrate and publish. A failed deploy after a successful migration can be retried. Keep new migrations compatible with the running Worker because it continues to serve during the upgrade.

## Storage, cache and resuming large cards

D1 replaces the PostgreSQL account table. It stores the login, encrypted OAuth token, management key, private-access flag and authorization revision. Reauthorization replaces the management key and revision. The browser receives account metadata and rendered SVGs; the Worker keeps GitHub credentials server-side. Existing PostgreSQL data is not imported. Users log in again. User-authorized README aggregate embeds continue to work by username; their responses use `private, no-store`.

`caches.default` stores eligible public HTTP responses after validation and account lookup. The default public card TTL is ten hours. `cache_seconds` follows the existing card limits, temporary errors use ten minutes, and `CACHE_SECONDS=0` disables caching. Requests with credentials, an account token, unknown parameters or a custom WakaTime host bypass shared caching. The Worker checks gist visibility. Cache errors fall back to generation, and a valid hit makes zero GitHub requests. A hit on an account-sensitive path can still require an indexed D1 lookup.

Cache entries and the best-effort merging of simultaneous public misses are local to a data center and an isolate respectively. Eviction or concurrent misses in different locations can cause duplicate work. A TTL controls how long a response is reusable. Reaching it does not schedule a fetch. There is no proactive replay on this target; `POST /api/repeat-recent` returns 410 and the Worker records no replay history. Downstream cache headers preserve `stale-while-revalidate`; `cache.match` and `cache.put` use strict expiry. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

To verify Cache API operation on the deployed hostname, set `CARD_URL` to a cache-eligible public card with a fresh `custom_title`. Run `curl -sS -D - -o /dev/null "$CARD_URL"` twice from the same location. Expect `X-GSE-Cache: MISS` followed by `X-GSE-Cache: HIT` within its TTL. The Worker emits `HIT` only on a successful `caches.default.match`. An absent header can indicate a cache bypass. The dashboard editor and Playground do not exercise production cache storage. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

Large cold cards checkpoint between upstream calls. A slice normally allows up to 32 upstream attempts. A public README embed can continue through up to three same-origin redirects on one image fetch if the image client follows them. Very large cards can still return **HTTP 202** with `Retry-After: 1` and `no-store`; request the original URL again to continue. Status clients should also handle 202 when the full set of PATs exceeds the per-invocation budget. No partial total is published as complete. Ordinary requests within budget complete in one response.

D1 stores cursors, reduced statistics, completed searches and, for cross-year deduplication, temporary repository names that can be private. Progress is scoped to the options and authorization. The same D1 binding can resume compatible work across hosts and Worker versions. Compare-and-swap updates handle concurrent resumes. Progress expires after six idle hours. Completion and later progress writes reclaim expired data in bounded batches. Each resume consumes another Worker request and may consume D1 reads and writes.

## Token key rotation

Keep a recoverable copy of both keys. Set the deployed `TOKEN_ENCRYPTION_KEY` to `new-key,old-key` using Wrangler's secret prompt. Sign in again through the canonical production Wizard with your own GitHub account. Its token will be encrypted with the deployed first key; the rotation CLI uses that row to check the operator's first key before writing.

From `apps/workers`, `pnpm rotate-tokens --dry-run` checks a local migrated D1 database. The CLI uses `TOKEN_ENCRYPTION_KEY` from the invoking environment or local development settings and prints counts. Use `--apply` to write locally. A scan stops writes when the supplied keys cannot decrypt every row. Conditional writes protect concurrent logins.

For a production rotation, copy `wrangler.jsonc` to the ignored `wrangler.rotation.jsonc` in the same directory. Set `remote: true` on its `DB` binding and verify the UUID. Supply the same ordered key list securely to the local process. Replace `YOUR_LOGIN` with the GitHub login you just used on the deployed Worker.

```sh
pnpm rotate-tokens --config wrangler.rotation.jsonc --remote --dry-run --verify-user YOUR_LOGIN
pnpm rotate-tokens --config wrangler.rotation.jsonc --remote --apply --verify-user YOUR_LOGIN
pnpm rotate-tokens --config wrangler.rotation.jsonc --remote --dry-run --verify-user YOUR_LOGIN
```

Remove the old key from the deployed secret only after the final scan reports zero candidates and zero unreadable rows.

## Free-plan limits

Workers Free allows 10 ms CPU per request, 50 external subrequests, six connections awaiting headers and 100,000 Worker requests per day. Static asset requests are free with standard asset-first routing. The transport runs upstream calls serially, counts redirect hops, enforces timeouts and limits response size. D1 Free allows 50 queries per invocation, 5 million rows read and 100,000 rows written per day, plus 500 MB per database. A heavily used instance or one with many unfinished private cards can exhaust these quotas. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Static Assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

In the local rendering spike, the most expensive fixture used 7.23–9.64 ms of process CPU on its first request and at most 2.24 ms at the warm 95th percentile. Runtime tests also exercise a 51-page cold miss across multiple invocations. Local CPU includes fixture transport and cannot establish production edge CPU usage. Inspect the deployed Worker's CPU metrics for cold, warm, authenticated and high-volume cards before relying on Free for a particular workload. [Benchmark and reproduction instructions](../scripts/workers-cpu/README.md)
