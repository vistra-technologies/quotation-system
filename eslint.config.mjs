import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vercel CLI build output (generated; not source)
    ".vercel/**",
    // Sibling git worktrees and agent scratch (not this checkout's source)
    ".worktrees/**",
    ".engineering/**",
    // Playwright test artifacts (generated; not source)
    "playwright-report/**",
    "test-results/**",
  ]),
  // Ban direct prisma imports under app/ — all DB access must go through
  // lib/data/*.ts so tenancy checks and org-scoping are enforced in one place.
  {
    files: ["app/**/*.ts", "app/**/*.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{
          name: "@/lib/prisma",
          message: "Import prisma only from lib/data/*.ts — direct app/ imports bypass tenancy checks.",
        }],
      }],
    },
  },
  // Ban direct lib/data/* imports from org-scoped pages and actions.
  // Stage 12 layer separation: all DB access from app/[orgSlug]/** must go through
  // internalFetch → API route handler → DAL. API routes (app/api/**) are exempt.
  // Deferred files (design/*, design/add-wall/*) use eslint-disable with a note per stage-12.md.
  {
    files: ["app/\\[orgSlug\\]/**/*.ts", "app/\\[orgSlug\\]/**/*.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          {
            group: ["@/lib/data/*"],
            message: "Org-scoped pages/actions must not import lib/data/* — use internalFetch against API routes instead (Stage 12 layer separation). Deferred files may use eslint-disable with a note per stage-12.md.",
          },
          {
            // FLAG-4 (Stage 16): also ban the two-level superadmin/* glob explicitly.
            // The single-level @/lib/data/* glob above catches @/lib/data/admin but
            // NOT @/lib/data/superadmin/orgs (two levels). Superadmin data functions
            // are intentionally cross-org; org-scoped pages must never call them.
            group: ["@/lib/data/superadmin/*"],
            message: "Org-scoped pages must not use superadmin data functions — these are intentionally cross-org and bypass tenancy isolation.",
          },
        ],
      }],
    },
  },
  // Stage 30 (S30-13): server code logs through lib/logger.ts, never console.*. Client components,
  // scripts/** and prisma/** are exempt; lib/logger.ts is the one sanctioned writer (inline disable).
  {
    files: [
      "app/api/**/*.ts",
      "lib/**/*.ts",
      "lib/**/*.tsx",
      "instrumentation.ts",
      "app/**/actions.ts",
      "app/**/admin-actions.ts",
    ],
    rules: {
      "no-console": "error",
    },
  },
]);

export default eslintConfig;
