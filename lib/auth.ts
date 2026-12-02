import { betterAuth, APIError } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { prisma } from "@/lib/prisma";
import { ORG_SUSPENDED_CODE, ORG_SUSPENDED_MESSAGE } from "@/lib/org-suspended";
import { getCookiePrefix } from "@/lib/cookie-prefix";

/**
 * better-auth server instance.
 *
 * Authentication strategy: emailAndPassword with a synthetic email key.
 * The `email` field below stores `{username}@{orgSlug}.internal` — NOT a
 * real user email.  See lib/auth-utils.ts → toAuthEmail().
 *
 * D1 guardrail: keep requireEmailVerification: false, enable NO better-auth
 * email plugin, and do NOT send email from this instance.
 * // TODO: if enabling email features, migrate email field first
 *
 * Real user email lives only in the `profileEmail` additionalField.
 */
export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",

  // Allow browser requests from preview deployments and production subdomains
  // in addition to the canonical baseURL origin (which covers localhost).
  //
  // Origins trusted:
  //   1. The raw per-deploy Vercel URL — auto-injected as VERCEL_URL on every
  //      build (no manual config needed); absent on local dev.
  //   2. Every URL shape Vercel generates for this specific project+team:
  //      - Per-deploy hash URLs: quotation-system-<hash>-vistra-indias-projects.vercel.app
  //      - Branch-alias URLs:    quotation-system-git-<branch>-vistra-indias-projects.vercel.app
  //      The wildcard covers both shapes and is scoped to this project+team prefix only
  //      (does NOT trust all of *.vercel.app or other teams' projects).
  //      better-auth 1.6.23 wildcardMatch() supports mid-label * in a hostname segment
  //      (verified from dist/auth/trusted-origins.mjs + dist/utils/wildcard.mjs: * maps to
  //      [^/\\]*? which matches any chars except the path separator — fine for hostnames).
  //      Project name and team slug confirmed from .vercel/project.json and observed URLs.
  //   3. All easeetool.com subdomains — covers both *.easeetool.com (prod) and
  //      *.test.easeetool.com (staging), since test.easeetool.com is a subdomain
  //      of easeetool.com and the single-label * matches "foo.test" as a whole.
  //
  // trustedOrigins is a top-level BetterAuthOptions field (string[] | async-function).
  trustedOrigins: [
    ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
    "https://quotation-system-*-vistra-indias-projects.vercel.app", // all preview URL shapes
    "https://*.easeetool.com", // all org subdomains (Stage 10 subdomain routing)
  ],

  // Synthetic-email field is NOT a real email — block all email flows.
  // TODO: if enabling email features, migrate email field first
  emailAndPassword: {
    enabled: true,
    // Users are provisioned server-side only (Vistra staff, no public self-serve signup).
    // Without this flag the /api/auth/sign-up/email route is publicly live and accepts
    // arbitrary additionalFields, allowing anyone to self-provision a user into any org/role.
    disableSignUp: true,
    requireEmailVerification: false,
  },

  // 30-day sliding session: refresh daily.
  session: {
    expiresIn: 60 * 60 * 24 * 30, // 30 days in seconds
    updateAge: 60 * 60 * 24, // refresh session token once per day
  },

  // Use the Prisma 7 singleton from lib/prisma.ts.
  database: prismaAdapter(prisma, { provider: "postgresql" }),

  advanced: {
    // Env-driven cookie prefix (default "qs", so Production is unchanged). The staging Preview sets
    // COOKIE_PREFIX=qs-stg: both environments use Domain=.easeetool.com, and one shared name made a test
    // sign-in overwrite the production cookie (hotfix 2026-12-02).
    cookiePrefix: getCookiePrefix(),
    // Share the session cookie across all *.easeetool.com subdomains (Stage 10
    // subdomain routing).  Each org lives on its own subdomain; without this the
    // browser treats acme-glass.easeetool.com and vistra.easeetool.com as
    // independent cookie jars and cannot share a single-signon session.
    //
    // `enabled` is driven by a per-branch Vercel env var, NOT a BETTER_AUTH_URL
    // heuristic.  The prior heuristic (BETTER_AUTH_URL.includes("easeetool.com"))
    // broke ad-hoc preview builds: Vercel's Preview tier shares BETTER_AUTH_URL
    // between the staging branch AND every ad-hoc *.vercel.app branch preview.
    // Result: cross-subdomain cookies fired on *.vercel.app hosts where browsers
    // reject a Domain=.easeetool.com cookie (RFC 6265 §5.3 host-match failure),
    // silently dropping the session token → auth redirect loop on every preview URL.
    //
    // Fix: CROSS_SUBDOMAIN_COOKIES_ENABLED is set to "true" only for:
    //   - Production (easeetool.com)  — Vercel Production target env var
    //   - staging branch previews     — Vercel Preview env var scoped to gitBranch=staging
    // All other Preview builds (ad-hoc feature/hotfix branches) get no value → false.
    // Local dev also gets no value → false (path-based routing, no subdomains anyway).
    crossSubDomainCookies: {
      enabled: process.env.CROSS_SUBDOMAIN_COOKIES_ENABLED === "true",
      domain: ".easeetool.com",
    },
  },

  // Declare domain additionalFields so better-auth saves/returns them
  // alongside the standard user fields.
  //
  // Every field is `input: false`: none may be written by a client through better-auth's own endpoints
  // (POST /api/auth/update-user is exposed by the catch-all route and would otherwise let any signed-in user
  // rewrite their own roleId/externalCompanyId/organizationId/active/username). Users are created and edited
  // only server-side via Prisma (lib/data/users.ts, lib/data/superadmin/*, prisma/seed.ts); the user's own
  // editable profile fields go through PATCH /api/v1/orgs/[orgSlug]/me.
  user: {
    additionalFields: {
      organizationId: {
        type: "string",
        input: false,
        required: true,
        returned: true,
      },
      username: {
        type: "string",
        input: false,
        required: true,
        returned: true,
      },
      active: {
        type: "boolean",
        input: false,
        required: false,
        defaultValue: true,
        returned: true,
      },
      roleId: {
        type: "string",
        input: false,
        required: true,
        returned: true,
      },
      externalCompanyId: {
        type: "string",
        input: false,
        required: false,
        returned: true,
      },
      profileEmail: {
        type: "string",
        input: false,
        required: false,
        returned: true,
      },
    },
  },

  plugins: [
    // Handles RSC / Server-Action cookie lifecycle in Next.js App Router.
    nextCookies(),
  ],

  // Reject sign-in for deactivated users at the auth layer (defense-in-depth).
  // The page-level guard in lib/session.ts also rejects them, but this hook
  // ensures no valid session token is ever issued for an inactive account,
  // even for callers that bypass getSession().
  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          const user = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { active: true, organization: { select: { isSuspended: true } } },
          });
          if (user?.active === false) {
            throw new APIError("UNAUTHORIZED", {
              message: "Account is deactivated.",
              code: "ACCOUNT_DEACTIVATED",
            });
          }
          // Stage 29 (S29-9): a suspended org's users cannot sign in at all; no session is issued.
          // Reactivation restores everything (existing sessions were never deleted).
          if (user?.organization.isSuspended) {
            throw new APIError("FORBIDDEN", {
              message: ORG_SUSPENDED_MESSAGE,
              code: ORG_SUSPENDED_CODE,
            });
          }
        },
      },
    },
  },
});

export type Auth = typeof auth;
