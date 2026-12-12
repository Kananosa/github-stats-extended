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
import { normalizeCardBindings, runWithBindings } from "./runtime.js";

/** @typedef {(query: any, token?: string, resolveData?: <T>(load: () => Promise<T>) => Promise<T>) => Promise<{content: string, status: string}>} CardHandler */
/** @type {Map<string, [CardHandler, typeof CACHE_TTL.STATS_CARD]>} */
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

/** @returns {Promise<string>} Hex digest of a structured cache or continuation identity. */
async function digest(identity) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(identity)),
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

// Public, normalized options only. A digest keeps arbitrary user text and
// unknown parameters out of the synthetic HTTP key stored in the Cache API.
/** @returns {Promise<Request>} Origin-local key with no plaintext URL options. */
async function keyFor(origin, identity) {
  return new Request(`${origin}/.gse-cache/${await digest(identity)}`);
}

/** @returns {Promise<Response | undefined>} Cached copy when available. */
async function lookup(key) {
  try {
    const cached = await caches.default.match(key);
    if (!cached) {
      return cached;
    }
    const response = new Response(cached.body, cached);
    const storedAt = Number(response.headers.get("X-GSE-Stored-At"));
    if (!storedAt) {
      return undefined;
    }
    const age = Math.max(0, Math.ceil((Date.now() - storedAt) / 1000));
    const control = response.headers.get("Cache-Control") ?? "";
    const lifetime = Number(/s-maxage=(\d+)/.exec(control)?.[1]);
    if (age > lifetime) {
      return undefined;
    }
    response.headers.delete("X-GSE-Stored-At");
    response.headers.delete("Age");
    response.headers.set("Date", new Date().toUTCString());
    response.headers.set(
      "Cache-Control",
      control.replace(
        /(s-maxage|max-age)=(\d+)/g,
        (_, name, seconds) => `${name}=${Math.max(0, Number(seconds) - age)}`,
      ),
    );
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
    stored.headers.set("X-GSE-Stored-At", String(Date.now()));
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
  const hop = Number(query.__gse_continue ?? 0);
  delete query.__gse_continue;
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
  const snapshot =
    keyed && !!card && request.headers.get("X-GSE-Preview") === "data";
  const db =
    typeof env.DB?.prepare === "function" && typeof env.DB.batch === "function"
      ? env.DB
      : null;
  let account;
  let fallback;
  if (keyed) {
    account = await new UserDatabase(env).getUserAccessByKey(
      request.headers.get("X-User-Key"),
    );
    if (!account?.token) {
      return result("Invalid account key", "text/plain", noStore, 401);
    }
  } else if (card && !denied && type === "username" && query.username) {
    try {
      account = await new UserDatabase(env).getUserAccessByName(query.username);
      if (account && !account.token) {
        fallback = "account-token-unavailable";
      }
    } catch (error) {
      if (/TOKEN_ENCRYPTION_KEY/.test(error.message)) {
        fallback = "account-token-unavailable";
      } else if (
        /no such (table|column)|D1 binding named DB/.test(error.message)
      ) {
        fallback = "account-storage-unavailable";
      } else {
        throw error;
      }
    }
  }
  runtime.checkGist = type === "gist";
  const unknown = Object.keys(query).some((name) => !knownOptions.has(name));
  const credentialed =
    Boolean(query.api_domain && query.api_domain !== "wakatime.com") ||
    keyed ||
    Boolean(account || fallback) ||
    request.headers.has("Authorization") ||
    request.headers.has("Cookie") ||
    unknown;
  const publicScope =
    !credentialed &&
    (denied ||
      type === "wakatime" ||
      type === "gist" ||
      (path === "/api/pin" && !query.show) ||
      !card ||
      env.PUBLIC_ONLY_PATS === "true");
  const cacheable =
    request.method === "GET" && publicScope && ttl > 0 && path !== proxy;
  const options = Object.entries(query)
    .filter(([name]) => knownOptions.has(name))
    .sort(([a], [b]) => a.localeCompare(b));
  const identity = [
    "progress-v2",
    path,
    options,
    env.EXCLUDE_REPO,
    env.FETCH_MULTI_PAGE_STARS,
    env.WHITELIST,
    env.GIST_WHITELIST,
    env.PUBLIC_ONLY_PATS,
    fallback,
    account?.token ? account.authRevision : "instance",
    account?.userId ?? null,
    snapshot ? "snapshot" : keyed ? "wizard" : "embed",
  ];
  const key = cacheable
    ? await keyFor(url.origin, [env.VERSION?.id, env.CACHE_SECONDS, identity])
    : null;
  if (key) {
    const hit = await lookup(key);
    if (hit) {
      return hit;
    }
  }
  let existing = key && inFlight.get(key.url);
  if (existing) {
    // Share the completion signal only; recheck visibility in Cache API before serving.
    let timer;
    try {
      await Promise.race([
        existing.done,
        new Promise((resolve) => {
          timer = setTimeout(
            resolve,
            Math.max(0, existing.expires - Date.now()),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (existing.expires <= Date.now() && existing === inFlight.get(key.url)) {
      inFlight.delete(key.url);
    }
    existing = inFlight.get(key.url);
    const hit = await lookup(key);
    if (hit) {
      return hit;
    }
  }
  /** @type {(() => void) | undefined} */
  let release;
  let flight;
  if (key && !existing && inFlight.size < 1024) {
    flight = {
      expires: Date.now() + 30_000,
      done: new Promise((resolve) => {
        release = () => resolve(undefined);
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
      response.headers.set("X-GSE-Card-Status", "error");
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
          if (snapshot) {
            let data;
            const rendered = await card[0](
              query,
              account.token,
              async (load) => (data = await load()),
            );
            return { ...rendered, data };
          }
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
      let work;
      if (db && needsProgress) {
        // Instance token changes invalidate saved pages and retry indices. Only a
        // digest ever reaches D1, and account-backed jobs use their auth revision.
        const auth = account?.token
          ? account.authRevision
          : await digest(runtime.config.pats);
        try {
          work = await withProgress(
            {
              db,
              identity: [...identity, auth],
              shouldPause: () => runtime.attempts >= 32,
            },
            render,
          );
        } catch (error) {
          if (
            !/no such (table|column)/.test(error.message) ||
            runtime.attempts
          ) {
            throw error;
          }
        }
      }
      work ??= { value: await render(undefined) };
      if (work.pending) {
        if (
          (card || path === "/api/status/pat-info") &&
          !keyed &&
          request.method === "GET" &&
          Number.isInteger(hop) &&
          hop >= 0 &&
          hop < 3
        ) {
          url.searchParams.set("__gse_continue", String(hop + 1));
          return new Response(null, {
            status: 307,
            headers: { ...noStore, Location: url.href },
          });
        }
        return pending(path);
      }
      if (snapshot && work.value.status === "success") {
        return Response.json(work.value.data, { headers: noStore });
      }
      if (card) {
        const duration =
          work.value.status === "error - temporary" ? CACHE_TTL.ERROR : ttl;
        const headers =
          publicScope &&
          !runtime.privateData &&
          (type !== "gist" ||
            runtime.publicGist ||
            env.PUBLIC_ONLY_PATS === "true") &&
          ttl > 0
            ? { "Cache-Control": cacheTTL(duration) }
            : noStore;
        response = result(work.value.content, svgType, headers);
        if (work.value.status !== "success") {
          response.headers.set("X-GSE-Card-Status", "error");
        }
        if (fallback) {
          response.headers.set("X-GSE-Account-Fallback", fallback);
        }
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
  try {
    env = normalizeCardBindings(env);
  } catch (error) {
    return Promise.resolve(
      cards.has(path)
        ? result(renderError({ message: error.message }), svgType, noStore, 503)
        : Response.json(
            { error: error.message },
            { status: 503, headers: noStore },
          ),
    );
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
