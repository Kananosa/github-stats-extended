import {
  COLOR_PARAM_KEYS,
  api,
  fetchWakatimeStats,
  gist,
  pin,
  renderError,
  topLangs,
  wakatime,
} from "@stats-organization/github-readme-stats-core";

import patInfo from "../../backend/api/status/pat-info.js";
import statusUp from "../../backend/api/status/up.js";
import { guardAccess } from "../../backend/src/common/access.js";
import { CACHE_TTL } from "../../backend/src/common/cache.js";

import { withProgress } from "./continuation.js";
import { UserDatabase } from "./database.js";
import { runWithBindings } from "./runtime.js";

const cards = new Map([
  ["/api", [api, CACHE_TTL.STATS_CARD]],
  ["/api/top-langs", [topLangs, CACHE_TTL.TOP_LANGS_CARD]],
  ["/api/gist", [gist, CACHE_TTL.GIST_CARD]],
  ["/api/pin", [pin, CACHE_TTL.PIN_CARD]],
  ["/api/wakatime", [wakatime, CACHE_TTL.WAKATIME_CARD]],
]);
const statusRoutes = new Map([
  ["/api/status/up", statusUp],
  ["/api/status/pat-info", patInfo],
]);
const proxy = "/api/wakatime-proxy";
const knownOptions = new Set([
  ...COLOR_PARAM_KEYS,
  ...`username repo owner hide hide_title hide_border card_width hide_rank show_icons include_all_commits commits_year line_height text_bold exclude_repo custom_title locale disable_animations border_radius number_format role number_precision rank_icon show contribs_include_own_repos id show_owner browser_rendering layout langs_count size_weight count_weight hide_progress hide_values stats_format description_lines_count api_domain display_format cache_seconds client type`.split(
    " ",
  ),
]);
const noStore = {
  "Cache-Control":
    "private, no-cache, no-store, must-revalidate, max-age=0, s-maxage=0",
  Pragma: "no-cache",
  Expires: "0",
};
const inFlight = new Map();
const svgType = "image/svg+xml";
const cacheTTL = (seconds) =>
  `max-age=${seconds}, s-maxage=${seconds}, stale-while-revalidate=86400`;

/** @returns {Response} An HTTP response with an explicit media type. */
function result(body, type, headers = {}, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": type, ...headers },
  });
}

/** @returns {Response} A retriable progress response for the requested resource. */
function pending(path) {
  const headers = { ...noStore, "Retry-After": "1" };
  if (cards.has(path)) {
    return result(
      renderError({
        message: "Computing complete statistics",
        secondaryMessage: "Request this card again to continue.",
      }),
      svgType,
      headers,
      202,
    );
  }
  return Response.json({ pending: true }, { status: 202, headers });
}

// Public, normalized options only. A digest keeps arbitrary user text and
// unknown parameters out of the synthetic HTTP key stored in the Cache API.
/** @returns {Promise<Request>} Origin-local key with no plaintext URL options. */
async function keyFor(origin, identity) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(identity)),
  );
  const hex = Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  return new Request(`${origin}/.gse-cache/${hex}`);
}

/** @returns {Promise<Response | undefined>} Cached copy when available. */
async function lookup(key) {
  try {
    const cached = await caches.default.match(key);
    if (!cached) {
      return cached;
    }
    const response = new Response(cached.body, cached);
    response.headers.set("X-GSE-Cache", "HIT");
    if (response.headers.get("Content-Type") === svgType) {
      response.headers.append("Cache-Control", "stale-while-revalidate=86400");
    }
    return response;
  } catch {
    return undefined;
  }
}
/** Store only completed, publicly cacheable responses. */
async function save(key, response) {
  try {
    const stored = response.clone();
    // Cache API entries expire strictly at s-maxage. Keep SWR only on the
    // downstream HTTP response (Miniflare includes SWR in its storage TTL).
    if (stored.headers.get("Content-Type") === svgType) {
      stored.headers.set(
        "Cache-Control",
        stored.headers
          .get("Cache-Control")
          .replace(", stale-while-revalidate=86400", ""),
      );
    }
    await caches.default.put(key, stored);
  } catch {
    /* Serve the generated SVG when edge storage is unavailable. */
  }
}

/** @returns {Promise<Response>} Card or diagnostic response using this request’s bindings. */
async function serve(request, env, url, path, runtime) {
  const query = Object.fromEntries(url.searchParams); // Express uses the last value.
  const card = cards.get(path);
  const type =
    path === "/api/gist"
      ? "gist"
      : path === "/api/wakatime"
        ? "wakatime"
        : "username";
  const ttlOverride = parseInt(env.CACHE_SECONDS, 10);
  const requestedTTL = parseInt(query.cache_seconds, 10);
  const ttl = Number.isFinite(ttlOverride)
    ? ttlOverride
    : card
      ? Math.min(
          card[1].MAX,
          Math.max(
            card[1].MIN,
            Number.isNaN(requestedTTL) ? card[1].DEFAULT : requestedTTL,
          ),
        )
      : 180;
  let denied;
  if (card) {
    const guard = guardAccess({
      id: type === "gist" ? query.id : query.username,
      type,
      colors: {
        title_color: query.title_color,
        text_color: query.text_color,
        bg_color: query.bg_color,
        border_color: query.border_color,
        theme: query.theme,
      },
    });
    if (!guard.isPassed) {
      denied = guard.result;
    }
  }
  const keyed = request.headers.has("X-User-Key");
  if (
    path !== proxy &&
    (keyed ||
      path === "/api" ||
      path === "/api/pin" ||
      path === "/api/top-langs" ||
      runtime.config.pats.length > 5) &&
    (typeof env.DB?.prepare !== "function" ||
      typeof env.DB.batch !== "function")
  ) {
    return result(
      "Configure a D1 binding named DB and apply the Workers migrations.",
      "text/plain",
      noStore,
      503,
    );
  }
  let account;
  if (keyed || (card && !denied && type === "username" && query.username)) {
    const users = new UserDatabase(env);
    if (keyed) {
      account = await users.getUserAccessByKey(
        request.headers.get("X-User-Key"),
      );
      if (!account?.token) {
        return result("Invalid account key", "text/plain", noStore, 401);
      }
      runtime.config.fetchMultiPageStars = 10;
    } else {
      account = await users.getUserAccessByName(query.username);
      if (account && !account.token) {
        return result(
          renderError({
            message: "Please reauthorize this account in the Wizard",
          }),
          svgType,
          noStore,
        );
      }
    }
  }
  runtime.checkGist = type === "gist";
  const unknown = Object.keys(query).some((name) => !knownOptions.has(name));
  const credentialed =
    Boolean(query.api_domain && query.api_domain !== "wakatime.com") ||
    keyed ||
    Boolean(account) ||
    request.headers.has("Authorization") ||
    request.headers.has("Cookie") ||
    unknown;
  const publicScope =
    !credentialed &&
    (denied ||
      type === "wakatime" ||
      (path === "/api/pin" && !query.show) ||
      !card ||
      env.PUBLIC_ONLY_PATS === "true");
  const cacheable =
    request.method === "GET" && publicScope && ttl > 0 && path !== proxy;
  const options = Object.entries(query)
    .filter(([name]) => knownOptions.has(name))
    .sort(([a], [b]) => a.localeCompare(b));
  const identity = [
    env.VERSION?.id ?? "local",
    url.origin,
    path,
    options,
    env.EXCLUDE_REPO,
    env.FETCH_MULTI_PAGE_STARS,
    env.WHITELIST,
    env.GIST_WHITELIST,
    env.CACHE_SECONDS,
    env.PUBLIC_ONLY_PATS,
    account?.authRevision ?? "instance",
    account?.userId ?? null,
    keyed ? "wizard" : "embed",
  ];
  const key = cacheable ? await keyFor(url.origin, identity) : null;
  if (key) {
    const hit = await lookup(key);
    if (hit) {
      return hit;
    }
  }
  let existing = key && inFlight.get(key.url);
  if (existing && existing.expires < Date.now()) {
    inFlight.delete(key.url);
    existing = null;
  }
  if (existing) {
    // Share only a completion signal; a private/failed response must never be
    // delivered across requests, including while its visibility is unknown.
    let timer;
    try {
      await Promise.race([
        existing.done,
        new Promise((resolve) => {
          timer = setTimeout(resolve, 1000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const hit = await lookup(key);
    if (hit) {
      return hit;
    }
  }
  let release;
  let flight;
  if (key && !existing && inFlight.size < 1024) {
    flight = {
      expires: Date.now() + 1000,
      done: new Promise((resolve) => {
        release = resolve;
      }),
    };
    inFlight.set(key.url, flight);
  }
  try {
    let response;
    if (denied) {
      response = result(
        denied,
        svgType,
        publicScope && ttl > 0 ? { "Cache-Control": cacheTTL(ttl) } : noStore,
      );
    } else if (path === proxy) {
      try {
        response = Response.json(
          await fetchWakatimeStats({ username: query.username }),
          { headers: noStore },
        );
      } catch (error) {
        response = result(
          `Something went wrong: ${error.message}`,
          "application/json",
          noStore,
        );
      }
    } else {
      const render = async (progress) => {
        runtime.config.progress = progress;
        if (card) {
          return card[0](query, account?.token);
        }
        // Reuse the status handlers' body formatting, PAT inspection and errors.
        const headers = new Headers();
        let body;
        await statusRoutes.get(path)(
          { query },
          {
            setHeader: (name, value) => headers.set(name, value),
            send: (value) => {
              body = typeof value === "string" ? value : JSON.stringify(value);
            },
          },
        );
        return new Response(body, { headers });
      };
      // D1 progress is relevant for GitHub routes that rotate, page, or aggregate.
      const needsProgress =
        path === "/api" ||
        path === "/api/pin" ||
        (path !== "/api/wakatime" && runtime.config.pats.length > 5);
      const work = needsProgress
        ? await withProgress(
            { db: env.DB, identity, shouldPause: () => runtime.attempts >= 8 },
            render,
          )
        : { value: await render(undefined) };
      if (work.pending) {
        return pending(path);
      }
      if (card) {
        const duration =
          work.value.status === "error - temporary" ? CACHE_TTL.ERROR : ttl;
        const headers =
          publicScope && !runtime.privateData && ttl > 0
            ? { "Cache-Control": cacheTTL(duration) }
            : noStore;
        response = result(work.value.content, svgType, headers);
      } else {
        response = work.value;
        if (!publicScope || ttl <= 0) {
          response.headers.set("Cache-Control", noStore["Cache-Control"]);
        }
      }
    }
    if (key && !response.headers.get("Cache-Control")?.includes("no-store")) {
      await save(key, response);
      response.headers.set("X-GSE-Cache", "MISS");
    }
    return response;
  } finally {
    if (release) {
      if (inFlight.get(key.url) === flight) {
        inFlight.delete(key.url);
      }
      release();
    }
  }
}

/** @returns {Promise<Response> | null} A response for known card and diagnostic paths. */
export function handleCards(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  if (!cards.has(path) && !statusRoutes.has(path) && path !== proxy) {
    return null;
  }
  return runWithBindings(env, async (runtime) => {
    try {
      return await serve(request, env, url, path, runtime);
    } catch (error) {
      if (/TOKEN_ENCRYPTION_KEY/.test(error.message)) {
        return result(
          "Configure TOKEN_ENCRYPTION_KEY with valid 32-byte keys.",
          "text/plain",
          noStore,
          503,
        );
      }
      if (/no such (table|column)|D1 binding named DB/.test(error.message)) {
        return result(
          "Configure a D1 binding named DB and apply the Workers migrations.",
          "text/plain",
          noStore,
          503,
        );
      }
      throw error;
    }
  });
}
