/// <reference lib="webworker" />
/**
 * The manager app's service worker (slice 14.5), bundled by scripts/build-sw.mjs into
 * public/alerts-sw.js. Phone alerts and nothing else: no fetch handler and no cache of pages, so a
 * page always comes from the server and a new version of the app is never held back. Its scope is
 * /app/, apart from the worker app's /m. Registered only once a manager turns alerts on, and taken
 * away when they turn them off or sign out.
 */
import { listenForAlerts } from "./alerts";

declare const self: ServiceWorkerGlobalScope;

listenForAlerts(self, "app");
// Nothing is cached, so a new version can take over at once.
self.addEventListener("install", () => void self.skipWaiting());
