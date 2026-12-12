import { UserDatabase } from "./database.js";

const routes = new Set([
  "/api/oauth/authorize",
  "/api/oauth/settings",
  "/api/oauth/availability",
  "/api/authenticate",
  "/api/user-access",
  "/api/delete-user",
  "/api/downgrade",
]);
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

class AccountError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @returns {Response} Private redirect for the OAuth browser handoff. */
function redirect(location, extra = {}) {
  return new Response(null, {
    status: 302,
    headers: { ...privateHeaders, ...extra, Location: location },
  });
}

/** @returns {string} A short-lived browser-bound OAuth state cookie. */
function oauthCookie(request, value, age) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `gse_oauth=${value}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
}

/** @returns {Response} GitHub authorization redirect with a fresh CSRF state. */
function beginLogin(request, env, privateAccess) {
  const origin = new URL(env.OAUTH_REDIRECT_URI).origin;
  if (new URL(request.url).origin !== origin) {
    return redirect(
      `${origin}/api/oauth/authorize?mode=${privateAccess ? "private" : "public"}`,
    );
  }
  const state = crypto.randomUUID();
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", env.OAUTH_CLIENT_ID);
  url.searchParams.set("redirect_uri", env.OAUTH_REDIRECT_URI);
  url.searchParams.set("state", state);
  if (privateAccess) {
    url.searchParams.set("scope", "user,repo");
  }
  return redirect(url, {
    "Set-Cookie": oauthCookie(
      request,
      `${state}.${privateAccess ? "private" : "public"}`,
      600,
    ),
  });
}

/** @returns {Promise<Response>} The direct upstream response within the OAuth timeout. */
async function github(url, init) {
  try {
    const result = await fetch(url, {
      ...init,
      headers: {
        Accept: "application/json",
        "User-Agent": "GitHub-Stats-Extended",
        ...init.headers,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    return result;
  } catch {
    throw new AccountError(502, "Could not reach GitHub.");
  }
}

/** @returns {Promise<Response>} Public account metadata after a successful exchange. */
async function exchangeCode(request, env, params, key, users) {
  if (!params.code) {
    throw new AccountError(400, "missing code");
  }
  const cookie = request.headers
    .get("Cookie")
    ?.split(/;\s*/)
    .find((part) => part.startsWith("gse_oauth="));
  let privateAccess = params.private_access === "true";
  // Browser logins start with a one-use GitHub code and a same-origin state cookie.
  // The original API also supports direct code exchanges using query parameters.
  if (cookie || params.state || request.headers.has("X-User-Key")) {
    const [state, mode] = (cookie ?? "").slice("gse_oauth=".length).split(".");
    if (
      !state ||
      state !== params.state ||
      !["private", "public"].includes(mode)
    ) {
      throw new AccountError(
        400,
        "OAuth state expired or invalid. Start the login again.",
      );
    }
    privateAccess = mode === "private";
  }
  const exchange = await github("https://github.com/login/oauth/access_token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.OAUTH_CLIENT_ID,
      client_secret: env.OAUTH_CLIENT_SECRET,
      redirect_uri: env.OAUTH_REDIRECT_URI,
      code: params.code,
    }),
  });
  if (!exchange.ok) {
    throw new AccountError(502, "GitHub rejected the OAuth exchange.");
  }
  const { access_token: token, scope } = await exchange.json();
  if (typeof token !== "string" || !token) {
    throw new AccountError(
      400,
      "GitHub did not accept this authorization code.",
    );
  }
  const identity = await github("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!identity.ok) {
    throw new AccountError(502, "GitHub could not verify the account.");
  }
  const { login } = await identity.json();
  if (typeof login !== "string" || !login) {
    throw new AccountError(502, "GitHub returned an invalid account.");
  }
  const needDowngrade = Boolean(scope) && !privateAccess;
  await users.storeUser(login, token, key, privateAccess || needDowngrade);
  return Response.json(
    { userId: login, needDowngrade },
    {
      headers: { ...privateHeaders, "Set-Cookie": oauthCookie(request, "", 0) },
    },
  );
}

/** @returns {Promise<URLSearchParams>} A bounded browser form containing the OAuth code or management key. */
async function readForm(request) {
  const reader = request.body?.getReader();
  if (!reader) {
    return new URLSearchParams();
  }
  const limit = 16 * 1024;
  const bytes = new Uint8Array(limit);
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      return new URLSearchParams(
        new TextDecoder().decode(bytes.subarray(0, size)),
      );
    }
    if (size + value.length > limit) {
      await reader.cancel();
      throw new AccountError(413, "Account request body is too large.");
    }
    bytes.set(value, size);
    size += value.length;
  }
}

/** @returns {Promise<Response | null>} An uncached account response, or null for other paths. */
export async function handleAccount(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  if (!routes.has(path)) {
    return null;
  }
  try {
    let params = Object.fromEntries(url.searchParams);
    if (
      request.method === "POST" &&
      request.headers
        .get("Content-Type")
        ?.startsWith("application/x-www-form-urlencoded")
    ) {
      params = {
        ...params,
        ...Object.fromEntries(await readForm(request)),
      };
    }
    const oauthConfigured = Boolean(
      env.OAUTH_CLIENT_ID &&
      env.OAUTH_CLIENT_SECRET &&
      env.OAUTH_REDIRECT_URI &&
      env.DB?.prepare &&
      env.TOKEN_ENCRYPTION_KEY,
    );
    if (path === "/api/oauth/availability") {
      return Response.json(
        { enabled: oauthConfigured },
        { headers: privateHeaders },
      );
    }
    if (path === "/api/oauth/settings") {
      if (!env.OAUTH_CLIENT_ID) {
        throw new AccountError(503, "Configure OAUTH_CLIENT_ID.");
      }
      return redirect(
        `https://github.com/settings/connections/applications/${encodeURIComponent(env.OAUTH_CLIENT_ID)}`,
      );
    }
    if (
      ["/api/oauth/authorize", "/api/authenticate", "/api/downgrade"].includes(
        path,
      ) &&
      !oauthConfigured
    ) {
      throw new AccountError(
        503,
        "GitHub sign-in requires OAuth settings, account storage and an encryption key on this instance.",
      );
    }
    if (path === "/api/oauth/authorize") {
      return beginLogin(request, env, params.mode === "private");
    }
    const key = request.headers.get("X-User-Key") ?? params.user_key;
    if (!key) {
      throw new AccountError(400, "missing user_key");
    }
    const users = new UserDatabase(env);
    if (path === "/api/authenticate") {
      return await exchangeCode(request, env, params, key, users);
    }
    if (path === "/api/delete-user") {
      await users.deleteUser(key);
      return new Response("ok", { headers: privateHeaders });
    }
    const account = await users.getUserAccessByKey(key);
    if (!account) {
      throw new AccountError(404, "user not found");
    }
    if (path === "/api/user-access") {
      if (!account.token) {
        throw new AccountError(404, "user must log in again");
      }
      return Response.json(
        { privateAccess: account.privateAccess },
        { headers: privateHeaders },
      );
    }
    if (!account.privateAccess) {
      throw new AccountError(400, "user does not have private access");
    }
    if (account.token) {
      const revoked = await github(
        `https://api.github.com/applications/${encodeURIComponent(env.OAUTH_CLIENT_ID)}/grant`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Basic ${btoa(`${env.OAUTH_CLIENT_ID}:${env.OAUTH_CLIENT_SECRET}`)}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ access_token: account.token }),
        },
      );
      // A retry after successful remote revocation can find the grant already gone.
      if (!revoked.ok && revoked.status !== 404) {
        throw new AccountError(
          500,
          "Failed to delete GitHub authorization with private access",
        );
      }
    }
    if (!(await users.deleteUserIfCurrent(key, account.authRevision))) {
      throw new AccountError(
        409,
        "Account authorization changed. Reload before retrying.",
      );
    }
    return beginLogin(request, env, false);
  } catch (error) {
    const status = error instanceof AccountError ? error.status : 503;
    const message =
      error instanceof AccountError
        ? error.message
        : /TOKEN_ENCRYPTION_KEY/.test(error.message)
          ? "Configure TOKEN_ENCRYPTION_KEY with valid 32-byte keys."
          : "Account storage is unavailable. Check the DB binding and apply D1 migrations.";
    if (
      [
        "/api/oauth/authorize",
        "/api/oauth/settings",
        "/api/downgrade",
      ].includes(path) &&
      request.headers.get("Accept")?.includes("text/html")
    ) {
      return new Response(
        `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>GitHub account access</title><main><h1>GitHub account access</h1><p>${message}</p><a href="/frontend/">Return to the Wizard</a></main></html>`,
        {
          status,
          headers: {
            ...privateHeaders,
            "Content-Type": "text/html; charset=utf-8",
          },
        },
      );
    }
    return new Response(message, { status, headers: privateHeaders });
  }
}
