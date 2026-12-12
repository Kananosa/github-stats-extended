import { renderCard } from "./renderCard";

export class SessionExpired extends Error {}

// Only data-affecting parameters belong in the snapshot URL. Every cosmetic
// choice still goes to the local core renderer via the original URL.
const dataParameters = new Set([
  "username",
  "repo",
  "id",
  "owner",
  "show",
  "include_all_commits",
  "commits_year",
  "exclude_repo",
  "role",
  "contribs_include_own_repos",
  "size_weight",
  "count_weight",
  "api_domain",
]);

type Snapshot = { data: unknown } | { errorSvg: string };
interface Entry {
  result: Promise<Snapshot>;
  expires: number;
}
const snapshots = new Map<string, Entry>();
let activeKey: string | null = null;
let controller = new AbortController();

export function resetPreviewSession(key: string | null): void {
  if (key !== activeKey) {
    controller.abort();
    controller = new AbortController();
    snapshots.clear();
    activeKey = key;
  }
}

export async function fetchWorkerCard(
  url: string,
  headers: Headers,
  signal: AbortSignal,
): Promise<Response> {
  // Most cards finish on the first request. Resume checkpoints automatically
  // while the user is waiting; a persistent failure leaves a manual retry.
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { headers, cache: "no-store", signal });
    if (response.status === 401) {
      throw new SessionExpired();
    }
    if (response.status !== 202 || attempt >= 29) {
      return response;
    }
    await response.body?.cancel();
    const delay = Math.min(
      10,
      Math.max(1, Number(response.headers.get("Retry-After")) || 1),
    );
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const timer = setTimeout(() => {
        resolve();
      }, delay * 1000);
      const abort = () => {
        clearTimeout(timer);
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error("Preview request aborted."),
        );
      };
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}

export async function renderWorkerPreview(url: string, key: string) {
  resetPreviewSession(key);
  const request = new URL(url);
  for (const name of [...request.searchParams.keys()]) {
    if (!dataParameters.has(name)) {
      request.searchParams.delete(name);
    }
  }
  request.searchParams.sort();
  const id = request.href;
  let entry = snapshots.get(id);
  if (!entry || entry.expires <= Date.now()) {
    const headers = new Headers({ "X-User-Key": key, "X-GSE-Preview": "data" });
    const result = fetchWorkerCard(id, headers, controller.signal).then(
      async (response): Promise<Snapshot> => {
        if (response.status === 202 || !response.ok) {
          throw new Error("Preview unavailable");
        }
        if (response.headers.get("X-GSE-Card-Status") === "error") {
          return { errorSvg: await response.text() };
        }
        return { data: (await response.json()) as unknown };
      },
    );
    // Keep the current editing session small even when trying many usernames.
    if (snapshots.size >= 32) {
      const oldest = snapshots.keys().next().value;
      if (oldest) {
        snapshots.delete(oldest);
      }
    }
    entry = { result, expires: Date.now() + 5 * 60_000 };
    snapshots.set(id, entry);
  }
  try {
    const snapshot = await entry.result;
    if ("data" in snapshot) {
      return await renderCard(url, () => Promise.resolve(snapshot.data));
    }
    if (snapshots.get(id) === entry) {
      snapshots.delete(id);
    }
    return { status: "error - temporary", content: snapshot.errorSvg } as const;
  } catch (error) {
    if (snapshots.get(id) === entry) {
      snapshots.delete(id);
    }
    throw error;
  }
}
