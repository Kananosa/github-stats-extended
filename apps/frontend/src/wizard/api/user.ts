import { WORKERS } from "../../constants";

// Navigate with a form so the browser follows the OAuth redirect. Keep the
// Workers bearer key out of browser history, referrers and access-log URLs.
export function downgrade(userKey: string): void {
  if (!WORKERS) {
    window.location.assign(
      `/api/downgrade?user_key=${encodeURIComponent(userKey)}`,
    );
    return;
  }
  const form = document.createElement("form");
  form.method = "post";
  form.action = "/api/downgrade";
  const key = document.createElement("input");
  key.type = "hidden";
  key.name = "user_key";
  key.value = userKey;
  form.append(key);
  document.body.append(form);
  form.submit();
  form.remove();
}

export async function authenticate(
  code: string,
  privateAccess: boolean,
  userKey: string,
  state: string | null,
): Promise<string> {
  const params = new URLSearchParams({
    code,
    private_access: String(privateAccess),
  });
  if (state) {
    params.set("state", state);
  }
  if (!WORKERS) {
    params.set("user_key", userKey);
  }
  const response = await fetch(
    WORKERS ? "/api/authenticate" : `/api/authenticate?${params}`,
    {
      method: "POST",
      cache: "no-store",
      ...(WORKERS && { body: params, headers: { "X-User-Key": userKey } }),
    },
  );
  if (!response.ok) {
    const reason = WORKERS ? await response.text() : "";
    throw new Error(
      `GitHub login failed. ${reason || "Start the login again."}`,
    );
  }
  const { userId, needDowngrade } = (await response.json()) as {
    userId: string;
    needDowngrade: boolean;
  };
  if (needDowngrade) {
    downgrade(userKey);
  }
  return userId;
}

interface UserMetadata {
  token?: string;
  privateAccess: boolean;
}

function accountRequest(path: string, userKey: string): Promise<Response> {
  return fetch(
    WORKERS ? path : `${path}?user_key=${encodeURIComponent(userKey)}`,
    {
      cache: "no-store",
      ...(WORKERS && { headers: { "X-User-Key": userKey } }),
    },
  );
}

export async function getUserMetadata(
  userKey: string,
): Promise<UserMetadata | null> {
  const response = await accountRequest("/api/user-access", userKey);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error("Account details are temporarily unavailable.");
  }
  return (await response.json()) as UserMetadata;
}

export async function deleteAccount(
  _userId: string,
  userKey: string,
): Promise<boolean> {
  const response = await accountRequest("/api/delete-user", userKey);
  return response.ok && (await response.text()) === "ok";
}
