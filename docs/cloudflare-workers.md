# Deploy on Cloudflare Workers Free

One Worker serves the five card endpoints, the Wizard at `/frontend/`, the documentation at `/frontend/docs/`, and account management on the same origin. The deployment uses D1, Workers Static Assets and the Workers Cache API. It requires no PostgreSQL, KV, queue, Cron Trigger or external server.

## Run locally

Use Node 24 and the version of pnpm pinned in the root `package.json`. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter ./apps/workers build
cd apps/workers
pnpm exec wrangler d1 migrations apply DB --local
pnpm dev
```

Open `http://localhost:8787/frontend/`. The guest Wizard has fixture previews. For live GitHub cards set `PAT_1` in the ignored `apps/workers/.dev.vars` file. Number additional tokens `PAT_2`, `PAT_3`, and so on. The Worker rotates between them on rejection or rate limiting. WakaTime uses its own API. For local OAuth, register a GitHub OAuth application with callback `http://localhost:8787/frontend` and use that exact value for `OAUTH_REDIRECT_URI`.

| Binding or setting                                                                       | How it is used                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DB`                                                                                     | D1 database with all tracked migrations. The all-zero UUID in `wrangler.jsonc` is for local setup.                                                                                                                                                  |
| `ASSETS`, `VERSION`                                                                      | Wrangler binds the built files and version metadata. Version changes isolate cache entries and unfinished work.                                                                                                                                     |
| `PAT_1`, `PAT_2`, …                                                                      | Secrets for GitHub-backed cards. Use public-only tokens for a public instance.                                                                                                                                                                      |
| `PUBLIC_ONLY_PATS`                                                                       | Set the string `"true"` only when **every** instance PAT can access public data only. Enables shared caching of eligible GitHub aggregates. A PAT with access to private repositories can change aggregate totals even on requests without a login. |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REDIRECT_URI`                           | Enable public/private login, downgrade and grant revocation. The Workers Wizard starts authorization at a same-origin endpoint which reads runtime settings.                                                                                        |
| `TOKEN_ENCRYPTION_KEY`                                                                   | Required for account token storage. Use a 32-byte key in base64 or hex. The first key in a comma-separated list encrypts, and all listed keys can decrypt.                                                                                          |
| `WHITELIST`, `GIST_WHITELIST`, `EXCLUDE_REPO`, `FETCH_MULTI_PAGE_STARS`, `CACHE_SECONDS` | Existing backend options. `FETCH_MULTI_PAGE_STARS` accepts `true` for all pages or a positive page count, with one page by default. Signed-in Wizard previews use up to ten pages.                                                                  |
| `SITE_ORIGIN`                                                                            | Optional **build-time** origin for the Astro sitemap and canonical links. Pass your public origin when building production assets. Card and OAuth URLs in the Wizard use the current origin.                                                        |

From `apps/workers`, run `pnpm test:workers` after the build to exercise workerd, local D1, the Cache API, static assets and mocked upstreams. `pnpm dry-run` bundles the deployable entry without uploading. Rebuild after editing core or frontend sources. The `nodejs_als` flag exposes `AsyncLocalStorage` to carry per-request configuration, credentials and budgets through the existing async fetchers. Both the HTTP handler and outbound transport use Fetch. [Compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#nodejs-asynclocalstorage)

## Production setup

The following commands create or change remote resources. Run them when ready to provision the deployment. Commands are relative to `apps/workers` unless stated otherwise.

1. Sign in with `pnpm exec wrangler login`, then run `pnpm exec wrangler d1 create github-stats-extended`. Replace `database_id` in `wrangler.jsonc` with the returned UUID and keep the binding name `DB` and the `migrations_dir` setting.
2. Set non-secret values under `vars` in `wrangler.jsonc` or in your deployment configuration. For OAuth, set `OAUTH_CLIENT_ID` and `OAUTH_REDIRECT_URI`; register exactly that callback URL with GitHub (for example `https://stats.example.com/frontend`). Set `PUBLIC_ONLY_PATS = "true"` if your instance meets the public-only condition above.
3. Apply the production schema with `pnpm exec wrangler d1 migrations apply DB --remote`. Use `pnpm exec wrangler d1 migrations list DB --remote` to check for outstanding migrations.
4. From the **repository root**, run `SITE_ORIGIN=https://stats.example.com pnpm --filter ./apps/workers build`. From `apps/workers`, run `pnpm dry-run`, then `pnpm exec wrangler deploy`. On a fresh Worker, provision the secrets below before directing traffic to it. On an existing Worker, keep the current secrets when updating code.

   ```sh
   pnpm exec wrangler secret put PAT_1
   pnpm exec wrangler secret put OAUTH_CLIENT_SECRET
   pnpm exec wrangler secret put TOKEN_ENCRYPTION_KEY
   ```

   Each command prompts for its value. Generate a random 32-byte key locally with `openssl rand -base64 32`. Store a recoverable copy. Additional PATs use the same `secret put` command with the next numbered name. OAuth secrets are needed only for account features.

5. Use the assigned `workers.dev` URL or configure a custom domain in **Workers & Pages → your Worker → Settings → Domains & Routes → Add → Custom Domain**. Update the GitHub callback and public origin to match. Check `/api/status/up?type=json`, a real card URL and `/frontend/docs/` on the final hostname. [Cloudflare custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

## Storage, cache and resuming large cards

D1 replaces the PostgreSQL account table. It stores the login, encrypted OAuth token, management key, private-access flag and authorization revision. Reauthorization replaces the management key and revision. The browser receives account metadata and rendered SVGs; the Worker keeps GitHub credentials server-side. Existing PostgreSQL data is not imported. Users log in again. User-authorized README aggregate embeds continue to work by username; their responses use `private, no-store`.

`caches.default` stores eligible public HTTP responses after validation and account lookup. The default public card TTL is ten hours. `cache_seconds` follows the existing card limits, temporary errors use ten minutes, and `CACHE_SECONDS=0` disables caching. Requests with credentials, an account token, unknown parameters or a custom WakaTime host bypass shared caching. The Worker checks gist visibility. Cache errors fall back to generation, and a valid hit makes zero GitHub requests. A hit on an account-sensitive path can still require an indexed D1 lookup.

Cache entries and the best-effort merging of simultaneous public misses are local to a data center and an isolate respectively. Eviction or concurrent misses in different locations can cause duplicate work. A TTL controls how long a response is reusable. Reaching it does not schedule a fetch. There is no proactive replay on this target; `POST /api/repeat-recent` returns 410 and the Worker records no replay history. Downstream cache headers preserve `stale-while-revalidate`; `cache.match` and `cache.put` use strict expiry. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

To verify Cache API operation on the deployed hostname, set `CARD_URL` to a cache-eligible public card with a fresh `custom_title`. Run `curl -sS -D - -o /dev/null "$CARD_URL"` twice from the same location. Expect `X-GSE-Cache: MISS` followed by `X-GSE-Cache: HIT` within its TTL. The Worker emits `HIT` only on a successful `caches.default.match`. An absent header can indicate a cache bypass. The dashboard editor and Playground do not exercise production cache storage. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

For a large cold card, the Worker checkpoints between upstream calls. A pending request returns **HTTP 202**, `Retry-After: 1` and `no-store`. Request the **same URL** again to continue. The Wizard also provides a manual continuation action. A README viewer or image proxy may require a refresh. A pending SVG displays progress text and never presents a partial total as the final card. Ordinary requests within budget complete in one response. No requests means no regeneration or polling.

D1 stores cursors, reduced statistics, completed searches and, for cross-year deduplication, temporary repository names that can be private. Progress is scoped to the deployment, options and current authorization. Compare-and-swap updates handle concurrent resumes. The progress expires after six idle hours and cannot then be resumed. Completion and later progress writes reclaim expired data in bounded batches. An idle instance can retain logically expired rows until the next cleanup. Each resume consumes another Worker request and may consume D1 reads and writes.

## Token key rotation

Keep previous keys configured until active accounts have reauthorized or their stored tokens have been re-encrypted. Set the secret to `new-key,old-key`; newly stored tokens use the new key. From `apps/workers`, run `pnpm rotate-tokens` against your local migrated D1 to exercise the maintenance operation. It reads the configured secret from your local development settings or `TOKEN_ENCRYPTION_KEY` in the invoking process. It reports counts only. The CLI works in pages of 16, and conditional writes protect concurrent logins.

For an operator-approved production rotation, use a temporary copy of the Wrangler config **in the same directory**, set `remote: true` on its `DB` entry, confirm its UUID, authenticate Wrangler and supply the same ordered `TOKEN_ENCRYPTION_KEY` securely to your local environment. Run `pnpm rotate-tokens --config wrangler.rotation.jsonc --remote`. This uses Wrangler's remote D1 binding and performs writes. Repeat after fixing any unreadable rows before removing the old key. Keep account secrets out of config files. Remote rotation requires Cloudflare credentials; the automated tests exercise local D1.

## Free-plan limits

Workers Free allows 10 ms CPU per request, 50 external subrequests, six connections awaiting headers and 100,000 Worker requests per day. Static asset requests are free with standard asset-first routing. The transport runs upstream calls serially, counts redirect hops, enforces timeouts and limits response size. D1 Free allows 50 queries per invocation, 5 million rows read and 100,000 rows written per day, plus 500 MB per database. A heavily used instance or one with many unfinished private cards can exhaust these quotas. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Static Assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

In the local rendering spike, the most expensive fixture used 7.23–9.64 ms of process CPU on its first request and at most 2.24 ms at the warm 95th percentile. Runtime tests also exercise a 51-page cold miss across multiple invocations. Local CPU includes fixture transport and cannot establish production edge CPU usage. Inspect the deployed Worker's CPU metrics for cold, warm, authenticated and high-volume cards before relying on Free for a particular workload. [Benchmark and reproduction instructions](../scripts/workers-cpu/README.md)
