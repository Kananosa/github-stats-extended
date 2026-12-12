import { themes } from "@stats-organization/github-readme-stats-core";
import type { APIRoute, GetStaticPaths } from "astro";

import repository from "../../../wizard/mockData/repository.json";
import { renderCard } from "../../../wizard/renderCard";

export const getStaticPaths = (() =>
  Object.keys(themes).flatMap((theme) =>
    ["stats", "pin"].map((kind) => ({ params: { kind, theme } })),
  )) satisfies GetStaticPaths;

// Fixed examples keep all theme swatches comparable and available offline.
const stats = {
  name: "Octocat",
  totalStars: 100,
  totalCommits: 200,
  totalIssues: 30,
  totalPRs: 40,
  contributedTo: 5,
  rank: { level: "B", percentile: 55 },
};

export const GET: APIRoute = async ({ params }) => {
  const isPin = params.kind === "pin";
  const theme = params.theme;
  if (!theme) {
    return new Response("Theme not found", { status: 404 });
  }
  const url = new URL(isPin ? "/api/pin" : "/api", "https://sample.invalid");
  url.searchParams.set("theme", theme);
  url.searchParams.set("username", "octocat");
  url.searchParams.set("hide", "contribs,prs");
  url.searchParams.set("show_icons", "true");
  const { content, status } = await renderCard(url.href, () =>
    Promise.resolve(isPin ? repository.data.user.repository : stats),
  );
  if (status !== "success") {
    throw new Error(
      `Could not generate theme sample for ${url.pathname} ${theme}`,
    );
  }
  return new Response(content, {
    headers: { "Content-Type": "image/svg+xml" },
  });
};
