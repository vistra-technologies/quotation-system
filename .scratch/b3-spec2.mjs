import fs from "node:fs";
process.chdir("d:/projects/vistra/quotation-system/.worktrees/stage-39-batch-3/tests/regression/api");
const p = "org-settings.spec.ts";
let s = fs.readFileSync(p, "utf8"); const crlf = s.includes("\r\n"); s = s.replace(/\r\n/g, "\n");
const rep = (a, b) => { if (!s.includes(a)) throw new Error("missing " + a.slice(0, 50)); s = s.replace(a, () => b); };
rep(`import { ok, rejected } from "./design-helpers";`, `import { ok, rejected } from "./design-helpers";
import { submittedWall } from "./quotation-helpers";`);
rep(`test.describe("organization settings: default currency and minimum margin", () => {`, `test.describe("organization settings: minimum margin has no reader (AC3, Test Org, restored)", () => {
  test("setting a margin leaves a project's calculation, project and quotation responses byte-identical; /me has no margin key", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url); // ledgered by the factory; a quotation is never created here
    const reads = async () => {
      const out: Record<string, string> = {};
      for (const [k, path] of [["calculation", \`/projects/\${projectId}/calculation\`], ["project", \`/projects/\${projectId}\`], ["quotation", \`/projects/\${projectId}/quotation\`]] as const) {
        const r = await as.admin.get(url(path));
        out[k] = \`\${r.status()} \${await r.text()}\`;
      }
      return out;
    };
    const before = await reads();
    expect(before.calculation.startsWith("200 ")).toBe(true);
    const original = (await ok<{ minMarginPct: string | null }>(await as.admin.get(url("/settings")))).minMarginPct; // rule 10: restore exactly this
    try {
      await ok(await as.admin.patch(url("/settings"), { data: { minMarginPct: 33.33 } }));
      expect(await reads()).toEqual(before);
      expect(Object.keys(await ok<Record<string, unknown>>(await as.admin.get(url("/me"))))).not.toContain("minMarginPct");
    } finally {
      const back = await as.admin.patch(url("/settings"), { data: { minMarginPct: original } });
      expect(back.status(), await back.text()).toBe(200);
    }
    expect((await ok<{ minMarginPct: string | null }>(await as.admin.get(url("/settings")))).minMarginPct).toBe(original);
  });
});

test.describe("organization settings: default currency and minimum margin", () => {`);
rep(`the Test Org's own settings are never written.`, `the Test Org's own settings are never written, except by the AC3 no-reader test below, which records the Test Org's margin and restores exactly that value in \`finally\` (rule 10).`);
if (crlf) s = s.replace(/\n/g, "\r\n");
fs.writeFileSync(p, s); console.log("ok");
