import { spawnSync } from "node:child_process";
process.env.PORT = "3141";
const m = (await import("./playwright.config")) as any; const base = m.default?.default ?? m.default;
const s = Array.isArray(base.webServer) ? base.webServer[0] : base.webServer;
const env = { ...process.env, ...s.env };
const run = (c: string, a: string[]) => { const r = spawnSync(c, a, { env, stdio: "inherit" }); if (r.status) process.exit(r.status); };
run("node", ["scripts/build-sw.mjs"]);
run("node_modules/.bin/next", ["build"]);
