import {
  api,
  gist,
  loadConfigFromEnv,
  pin,
  topLangs,
  wakatime,
} from "../../packages/core/src/index.ts";

// workerd routes every outbound fetch to the fixture service.
loadConfigFromEnv({ PAT_1: "local-fixture", FETCH_MULTI_PAGE_STARS: "true" });
const cards = new Map([
  ["/api", api],
  ["/api/top-langs", topLangs],
  ["/api/pin", pin],
  ["/api/gist", gist],
  ["/api/wakatime", wakatime],
]);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const render = cards.get(url.pathname);
    if (!render) {
      return new Response(null, { status: 404 });
    }
    const result = await render(Object.fromEntries(url.searchParams));
    if (result.status !== "success") {
      return new Response(JSON.stringify(result), { status: 500 });
    }
    return new Response(result.content, {
      headers: { "Content-Type": "image/svg+xml" },
    });
  },
};
