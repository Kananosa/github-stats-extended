import { execFileSync } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { unstable_readConfig } from "wrangler";

const worker = fileURLToPath(new URL("..", import.meta.url));
const frontend = path.resolve(worker, "../frontend");
const assets = path.join(worker, "build/assets");
const config = unstable_readConfig({
  config: path.join(worker, "wrangler.jsonc"),
});
const production = process.argv.includes("--production");
const origin = process.env.SITE_ORIGIN || config.vars?.SITE_ORIGIN;
if (production) {
  const db = config.d1_databases.find((binding) => binding.binding === "DB");
  if (
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(db?.database_id) ||
    db.database_id === "00000000-0000-0000-0000-000000000000"
  ) {
    throw new Error("Set the production DB database_id in wrangler.jsonc.");
  }
  if (!origin) {
    throw new Error(
      "Set SITE_ORIGIN in the environment or wrangler.jsonc vars before deployment.",
    );
  }
}
const site = new URL(origin || "http://localhost:8787");
if (
  !["http:", "https:"].includes(site.protocol) ||
  (production && site.protocol !== "https:") ||
  site.href !== `${site.origin}/`
) {
  throw new Error("SITE_ORIGIN must be a bare origin (HTTPS for deployment).");
}
if (
  production &&
  config.vars?.OAUTH_REDIRECT_URI &&
  config.vars.OAUTH_REDIRECT_URI !== `${site.origin}/frontend`
) {
  throw new Error(
    "Set OAUTH_REDIRECT_URI to SITE_ORIGIN followed by /frontend.",
  );
}
console.log(`Building the Workers Wizard and docs for ${site.origin}`);
const requireFrontend = createRequire(path.join(frontend, "package.json"));
const astroRoot = path.dirname(requireFrontend.resolve("astro/package.json"));
const astro = path.join(
  astroRoot,
  requireFrontend("astro/package.json").bin.astro,
);
await rm(assets, { recursive: true, force: true });
await mkdir(assets, { recursive: true });
execFileSync(
  process.execPath,
  [astro, "build", "--outDir", path.join(assets, "frontend")],
  {
    cwd: frontend,
    env: { ...process.env, SITE_ORIGIN: site.origin, PUBLIC_WORKERS: "true" },
    stdio: "inherit",
  },
);
for (const name of ["favicon.ico", "robots.txt"]) {
  await copyFile(path.join(assets, "frontend", name), path.join(assets, name));
}
