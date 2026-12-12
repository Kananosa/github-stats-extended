import { handleAccount } from "./account.js";
import { handleCards } from "./cards.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/" && ["GET", "HEAD"].includes(request.method)) {
      return Response.redirect(new URL("/frontend/docs/", url), 302);
    }
    if (path === "/frontend" || path.startsWith("/frontend/")) {
      return env.ASSETS.fetch(request);
    }
    if (path === "/api" || path.startsWith("/api/")) {
      try {
        if (path.replace(/\/$/, "") === "/api/repeat-recent") {
          const isPost = request.method === "POST";
          return Response.json(
            {
              error: isPost
                ? "Proactive regeneration is disabled"
                : "Method Not Allowed",
            },
            {
              status: isPost ? 410 : 405,
              headers: { "Cache-Control": "no-store" },
            },
          );
        }
        const result =
          (await handleAccount(request, env)) ??
          (await handleCards(request, env, ctx));
        if (result) {
          return request.method === "HEAD"
            ? new Response(null, result)
            : result;
        }
      } catch {
        // GitHub and D1 errors can carry Authorization headers or bound values.
        // Keep the final error boundary free of request URLs and exception text.
        return new Response("Internal Server Error", {
          status: 500,
          headers: { "Cache-Control": "no-store" },
        });
      }
    }
    return new Response("Not Found", { status: 404 });
  },
};
