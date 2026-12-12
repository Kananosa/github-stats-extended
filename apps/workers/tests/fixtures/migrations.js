import { readFile, readdir } from "node:fs/promises";

/** Apply the tracked schema in the same filename order as Wrangler. */
export async function applyMigrations(db) {
  const dir = new URL("../../migrations/", import.meta.url);
  const files = (await readdir(dir))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, dir), "utf8");
    const statements = sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(statements.map((statement) => db.prepare(statement)));
  }
}
