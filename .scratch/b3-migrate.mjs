// Stage 39 B3: assert the DB host is the dev Neon endpoint, then run `prisma migrate deploy` with DATABASE_URL_UNPOOLED.
import fs from "node:fs";
import { spawnSync } from "node:child_process";
process.chdir("d:/projects/vistra/quotation-system/.worktrees/stage-39-batch-3");
const env = {};
for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
const url = env.DATABASE_URL_UNPOOLED;
if (!url) { console.log("ABORT: DATABASE_URL_UNPOOLED not in .env.local"); process.exit(2); }
const host = new URL(url).hostname;
console.log("host:", host.replace(/^([^.]+).*/, "$1") + " (rest hidden)");
const endpoint = host.split(".")[0].replace(/-pooler$/, "");
if (endpoint !== "ep-solitary-unit-ais3pnxi" || host.includes("ep-little-paper-aipm0o0i")) {
  console.log("ABORT: not the dev endpoint ep-solitary-unit-ais3pnxi");
  process.exit(3);
}
console.log("endpoint confirmed: dev (ep-solitary-unit-ais3pnxi)");
const r = spawnSync("npx", ["prisma", "migrate", "deploy"], {
  shell: true, encoding: "utf8",
  env: { ...process.env, DATABASE_URL: url, DATABASE_URL_UNPOOLED: url },
});
console.log((r.stdout || "").replace(/postgres(ql)?:\/\/\S+/g, "[url]"));
console.log((r.stderr || "").replace(/postgres(ql)?:\/\/\S+/g, "[url]"));
process.exit(r.status ?? 1);
