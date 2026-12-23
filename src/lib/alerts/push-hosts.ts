/**
 * Slice 14.5: where phone alerts may be sent. The address comes from the person's browser, so it is
 * held to the push services browsers use, by exact host: nothing else is ever asked by this server.
 * `private.push_endpoint_ok` holds the same rule (tests/rls/phone-alerts.test.ts compares them).
 */
const HOSTS = new Set([
  "fcm.googleapis.com", // Chrome, Samsung Internet, Opera, Edge on Android
  "updates.push.services.mozilla.com", // Firefox
  "web.push.apple.com", // Safari, and apps on an iPhone's home screen
]);
/** Edge on Windows: one label before it. */
const WINDOWS = /^[a-z0-9-]{1,63}\.notify\.windows\.com$/;

export function pushAddressOk(address: string): boolean {
  // Printable ASCII only, and none of what a URL parser reads in more than one way.
  if (address.length > 1000 || !/^https:\/\/[a-z0-9.-]+\/[!-~]+$/.test(address)) return false;
  if (/[\\#]/.test(address)) return false;
  try {
    const { host, username, password, protocol } = new URL(address);
    return (
      protocol === "https:" && !username && !password && (HOSTS.has(host) || WINDOWS.test(host))
    );
  } catch {
    return false;
  }
}
