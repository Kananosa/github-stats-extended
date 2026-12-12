import additionalStars from "../../apps/frontend/src/wizard/mockData/additional_user_stars.json";
import commentedIssues from "../../apps/frontend/src/wizard/mockData/commented_issues.json";
import commentedPrs from "../../apps/frontend/src/wizard/mockData/commented_prs.json";
import commits from "../../apps/frontend/src/wizard/mockData/commits.json";
import contributions from "../../apps/frontend/src/wizard/mockData/contributions.json";
import gist from "../../apps/frontend/src/wizard/mockData/gist-graphql.json";
import reposContributedTo from "../../apps/frontend/src/wizard/mockData/repos_contributed_to.json";
import repo from "../../apps/frontend/src/wizard/mockData/repository.json";
import reviewedPrs from "../../apps/frontend/src/wizard/mockData/reviewed_prs.json";
import topLanguages from "../../apps/frontend/src/wizard/mockData/top_languages.json";
import userStats from "../../apps/frontend/src/wizard/mockData/user_stats.json";
import wakatime from "../../apps/frontend/src/wizard/mockData/wakatime_proxy.json";

// Keep the serialized bodies so the client has to decode and parse every reply.
const bodies = Object.fromEntries(
  Object.entries({
    userInfo: userStats,
    userRepos: additionalStars,
    userContributions: contributions,
    userReposContributedTo: reposContributedTo,
    topLanguages,
    getRepo: repo,
    gistInfo: gist,
    commits,
    reviewedPrs,
    commentedPrs,
    commentedIssues,
    wakatime: { data: wakatime },
  }).map(([key, data]) => [key, JSON.stringify(data)]),
);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    let key;
    if (url.pathname === "/graphql") {
      const { query } = await request.json();
      key = /\bquery\s+(\w+)/.exec(query)?.[1];
    } else if (url.pathname === "/search/commits") {
      key = "commits";
    } else if (url.pathname === "/search/issues") {
      const filter = url.searchParams.get("q");
      if (filter.includes("reviewed-by:")) {
        key = "reviewedPrs";
      } else if (filter.includes("type:pr")) {
        key = "commentedPrs";
      } else {
        key = "commentedIssues";
      }
    } else if (url.hostname === "wakatime.com") {
      key = "wakatime";
    }
    if (!Object.hasOwn(bodies, key)) {
      return new Response(null, { status: 404 });
    }
    return new Response(bodies[key], {
      headers: { "Content-Type": "application/json" },
    });
  },
};
