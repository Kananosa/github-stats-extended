import { AsyncLocalStorage } from "node:async_hooks";

import {
  createConfig,
  setConfigProvider,
} from "@stats-organization/github-readme-stats-core";
import axios from "axios";

const scope = new AsyncLocalStorage();
setConfigProvider(() => scope.getStore()?.config);

// Every upstream attempt is serial. Keeping headroom below 50 leaves room for
// cache operations and prevents retries and redirects from escaping the budget.
const HARD_LIMIT = 40;
const RESPONSE_LIMIT = 16 * 1024 * 1024;

// Wrangler supports JSON values in vars. Normalize the same values for access
// checks, core fetchers, and cache identities before handling a card.
/** @returns {Record<string, unknown>} Validated runtime bindings. */
export function normalizeCardBindings(env) {
  const settings = { ...env };
  for (const name of ["WHITELIST", "GIST_WHITELIST", "EXCLUDE_REPO"]) {
    const value = env[name];
    if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
      // An explicitly empty allowlist must still deny every username.
      settings[name] = value.map((v) => v.trim()).join(",") || ",";
    } else if (value !== undefined && typeof value !== "string") {
      throw new Error(
        `Configure ${name} as a comma-separated string or string array.`,
      );
    }
  }
  for (const [name, pattern] of Object.entries({
    PUBLIC_ONLY_PATS: /^(true|false)$/,
    FETCH_MULTI_PAGE_STARS: /^(true|false|\d+)$/,
    CACHE_SECONDS: /^\d+$/,
    UPSTREAM_TIMEOUT_MS: /^[1-9]\d*$/,
  })) {
    if (env[name] !== undefined) {
      const value = String(env[name]);
      if (
        typeof env[name] === "object" ||
        !pattern.test(value) ||
        (name === "UPSTREAM_TIMEOUT_MS" && Number(value) > 60000)
      ) {
        throw new Error(`Invalid ${name} setting.`);
      }
      settings[name] = value;
    }
  }
  return settings;
}

/** @returns {Promise<string>} Stream and decode at most 16 MiB before parsing JSON. */
async function readBody(response) {
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let size = 0;
  try {
    if (Number(response.headers.get("Content-Length")) > RESPONSE_LIMIT) {
      await reader.cancel();
      throw new Error("Upstream response exceeds size limit");
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > RESPONSE_LIMIT) {
        await reader.cancel();
        throw new Error("Upstream response exceeds size limit");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    reader.releaseLock();
  }
}

/** @returns {Promise<object>} Parsed response for core’s Axios-based fetchers. */
async function fetchJSON(options) {
  const runtime = scope.getStore();
  let url = new URL(options.url);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Invalid upstream URL");
  }
  const headers = new Headers(options.headers.toJSON());
  headers.set("User-Agent", "github-stats-extended-workers");
  if (headers.has("authorization") && url.origin !== "https://api.github.com") {
    throw new Error("Invalid GitHub API origin");
  }
  let method = options.method.toUpperCase();
  let body = options.data;
  const publicWakaHost =
    method === "GET" &&
    !headers.has("Authorization") &&
    !["wakatime.com", "api.github.com"].includes(url.hostname)
      ? url.hostname
      : null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), runtime.timeoutMs);
  try {
    for (let redirects = 0; redirects <= 3; redirects++) {
      // Continuations checkpoint between logical calls. This hard cap also
      // counts each HTTP hop inside the current call.
      if (runtime.attempts >= HARD_LIMIT) {
        throw new Error("Upstream request budget exhausted");
      }
      runtime.attempts++;
      let response;
      let text;
      try {
        response = await fetch(url, {
          method,
          headers,
          body,
          redirect: "manual",
          signal: controller.signal,
        });
        if (
          [301, 302, 303, 307, 308].includes(response.status) &&
          response.headers.has("Location")
        ) {
          await response.body?.cancel();
          const next = new URL(response.headers.get("Location"), url);
          const publicWakaRedirect =
            next.protocol === "http:" && next.hostname === publicWakaHost;
          if (
            (next.protocol !== "https:" && !publicWakaRedirect) ||
            next.username ||
            next.password
          ) {
            throw new Error();
          }
          if (url.origin !== next.origin) {
            // Authenticated requests can carry sensitive queries in their body.
            if (headers.has("authorization")) {
              throw new Error();
            }
          }
          if (
            response.status === 303 ||
            (method === "POST" && [301, 302].includes(response.status))
          ) {
            method = "GET";
            body = undefined;
          }
          url = next;
          continue;
        }
        text = await readBody(response);
      } catch {
        // Do not attach request config, URLs, headers or bodies to errors. Core
        // logs some errors and may include the message in its SVG.
        if (controller.signal.aborted) {
          throw Object.assign(new Error("Upstream request timed out"), {
            code: "ETIMEDOUT",
          });
        }
        throw new Error("Upstream request failed");
      }
      const sent = headers.get("Authorization")?.split(" ")[1];
      if (sent && text.includes(sent)) {
        throw new Error("Upstream response contained credential data");
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = "";
      }
      // Only forward the GitHub error fields required by the existing retryer.
      // Never surface an upstream error dump in a status response or log.
      if (!response.ok) {
        const message = data?.message;
        const rateLimited =
          response.status === 429 ||
          (response.status === 403 &&
            (/rate limit|abuse detection/i.test(message ?? "") ||
              response.headers.get("x-ratelimit-remaining") === "0" ||
              response.headers.has("retry-after") ||
              data?.errors?.some?.(
                (e) =>
                  e?.type === "RATE_LIMITED" ||
                  /rate limit/i.test(e?.message ?? ""),
              )));
        data = {
          message: rateLimited
            ? "GitHub API rate limit exceeded"
            : [
                  "Bad credentials",
                  "Sorry. Your account was suspended.",
                ].includes(message)
              ? message
              : `Upstream HTTP ${response.status}`,
        };
      }
      // Gist ownership can expose secret gists even to tokens with limited scopes.
      if (runtime.checkGist && data?.data?.viewer?.gist) {
        runtime.publicGist = data.data.viewer.gist.isPublic === true;
        runtime.privateData ||= !runtime.publicGist;
      }
      const result = {
        data,
        status: response.status,
        statusText: response.ok ? "OK" : `Upstream HTTP ${response.status}`,
        headers: {},
        config: {},
      };
      if (!response.ok) {
        throw Object.assign(new Error(`Upstream HTTP ${response.status}`), {
          isAxiosError: true,
          response: result,
        });
      }
      return result;
    }
    throw new Error("Too many upstream redirects");
  } finally {
    clearTimeout(timeout);
  }
}

const http = axios.create({ adapter: fetchJSON });

/** @returns {Promise<Response>} The value produced in the request-local core context. */
export function runWithBindings(env, callback) {
  // Bindings such as DB are objects and must never be mistaken for PATs.
  const config = createConfig(
    Object.fromEntries(
      Object.entries(env).filter(
        ([name, value]) =>
          typeof value === "string" &&
          (/^PAT_\d+$/.test(name) ||
            [
              "WHITELIST",
              "GIST_WHITELIST",
              "FETCH_MULTI_PAGE_STARS",
              "EXCLUDE_REPO",
            ].includes(name)),
      ),
    ),
  );
  config.server = true;
  config.http = http;
  const runtime = {
    config,
    attempts: 0,
    privateData: false,
    checkGist: false,
    timeoutMs: Number(env.UPSTREAM_TIMEOUT_MS ?? 15000),
  };
  return scope.run(runtime, () => callback(runtime));
}
