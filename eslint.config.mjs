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
const piiCryptoImport = {
  group: ["@/server/crypto", "@/server/crypto/*", "**/server/crypto", "**/server/crypto/*"],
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

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/access.ts", "src/types/db.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...roleComparison],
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
  ]),
]);
