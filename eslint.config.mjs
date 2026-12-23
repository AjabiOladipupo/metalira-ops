import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

// The secret-key admin client may only be imported from src/server/ (CLAUDE.md
// rule 2). tests/** is a deliberate exception: the RLS suite builds its own
// secret-key client against the local stack.
const adminClientImport = {
  group: ["@/server/supabase/admin", "**/server/supabase/admin"],
  message: "The secret-key client is server-only: import it only from src/server/.",
};

// Personal data crypto (CLAUDE.md rule 9) holds the decryption key: server-only, and
// imported only from src/server/. Pages call helpers such as src/server/people/pii-access.ts.
// The restore drill's key check (slice 9.1) decrypts too, so it sits behind the same fence.
const piiCryptoImport = {
  group: [
    "@/server/crypto",
    "@/server/crypto/*",
    "**/server/crypto",
    "**/server/crypto/*",
    "@/server/ops/pii-key-check",
    "**/server/ops/pii-key-check",
  ],
  message: "Personal data crypto is server-only: import it only from src/server/.",
};

// Shared UI and isomorphic helpers must never pull in server modules.
const serverModuleImport = {
  group: ["@/server/*", "**/server/*"],
  message: "src/components and src/lib run in the browser too: keep src/server imports out.",
};

// Slice CR.1 (docs/ROLES.md): what a manager may do is read from their packs. Comparing a
// member's kind with a manager role (`x.role === "owner"`) leaves super admins and custom roles
// out; use hasAnyPack, hasOnlyPacks, isOwner or actsAsOwner from src/lib/access.ts. A comparison
// about someone else's role (an invite, a target) may disable it with the reason.
const MANAGER_ROLE_LITERAL =
  "/^(owner|super_admin|admin|hr|finance|ops_manager|line_manager|custom)$/";
const kindComparison = (side) =>
  `BinaryExpression[operator=/^[!=]==$/][${side}.type='MemberExpression'][${side}.property.name='role']`;
const roleComparison = [
  {
    selector: `${kindComparison("left")}[right.value=${MANAGER_ROLE_LITERAL}]`,
    message:
      "Compare packs, not a member's kind: use hasAnyPack, isOwner or actsAsOwner (src/lib/access.ts).",
  },
  {
    selector: `${kindComparison("right")}[left.value=${MANAGER_ROLE_LITERAL}]`,
    message:
      "Compare packs, not a member's kind: use hasAnyPack, isOwner or actsAsOwner (src/lib/access.ts).",
  },
];

// Slice CR.3 (security review M2): a pack check reads the caller's packs (an Access), never their
// kind. Passing `role` or `x.role` as the first argument of hasAnyPack, hasOnlyPacks, isOwner,
// actsAsOwner or any can* helper leaves custom roles out (their kind is "custom"). Pass
// `access` (session.active.access, accessOf(ctx) in a mutation). The helpers' later arguments
// may name someone else's role, and so may a first argument like `target.role` (another
// member's kind): the rule bans the caller's own kind, read from ctx, session.active, viewer or
// actor, or a bare `role`.
const PACK_CHECK = "/^(hasAnyPack|hasOnlyPacks|isOwner|actsAsOwner|can[A-Z][A-Za-z]*)$/";
const PACK_CHECK_MESSAGE =
  "Pass the caller's access (packs), not their kind: session.active.access, or accessOf(ctx) in a mutation (docs/ROLES.md, CR.3).";
// The caller's own objects: `ctx.role`, `session.active.role`, `ctx.viewer.role`, and the same
// with optional chaining (`ctx?.role`, `ctx?.viewer?.role`), or a bare `role` (re-review L3).
const CALLER = "/^(ctx|context|active|viewer|actor|session|me|caller)$/";
const roleOf = (arg) => [
  `${arg}[property.name='role'][object.name=${CALLER}]`,
  `${arg}[property.name='role'][object.property.name=${CALLER}]`,
];
const kindToPackCheck = [
  ...roleOf(
    "CallExpression[callee.name=" + PACK_CHECK + "] > MemberExpression.arguments:first-child",
  ),
  ...roleOf(
    "CallExpression[callee.name=" +
      PACK_CHECK +
      "] > ChainExpression.arguments:first-child > MemberExpression.expression",
  ),
  `CallExpression[callee.name=${PACK_CHECK}] > Identifier.arguments:first-child[name='role']`,
].map((selector) => ({ selector, message: PACK_CHECK_MESSAGE }));

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/access.ts", "src/types/db.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...roleComparison, ...kindToPackCheck],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/server/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [adminClientImport, piiCryptoImport] }],
    },
  },
  {
    // Flat config replaces rule options per matching block, so this block
    // repeats the admin-client pattern. Extend this array; do not add a second
    // no-restricted-imports block for the same files.
    files: ["src/components/**/*.{ts,tsx}", "src/lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [adminClientImport, serverModuleImport] }],
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    "docs/**",
    "marketing/**",
    "next-env.d.ts",
    "src/types/db.ts",
    "public/sw.js",
    "public/alerts-sw.js",
  ]),
]);
