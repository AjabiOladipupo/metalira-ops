import "server-only";

import http from "node:http";
import https from "node:https";

/**
 * Asks a push service, once, and says how sure the answer is. `fetch` can't tell a service that
 * never answered from one never reached, and that decides whether an alert may be sent again (ML.2).
 * - a number: its answer's status. A redirect is an answer like any other, never followed.
 * - "silent": connected and asked, and no answer came: the alert may have arrived.
 * - "unreached": no address, refused, or not connected in time: nothing can have arrived.
 */
export type Answer = number | "silent" | "unreached";

/** A run's own connections, kept open between its sends; `destroy()` it when the run ends. */
export const pushAgent = (): http.Agent => new https.Agent({ keepAlive: true });

export function postOnce(
  url: string,
  {
    headers,
    body,
    timeoutMs,
    agent,
  }: { headers: Record<string, string>; body: Buffer; timeoutMs: number; agent: http.Agent },
): Promise<Answer> {
  return new Promise((resolve) => {
    // Plain http is the browser tests' own push service on this machine (send.ts, sendTo).
    const secure = url.startsWith("https:");
    let connected = false;
    const request = (secure ? https : http).request(
      url,
      {
        method: "POST",
        headers: { ...headers, "content-length": String(body.length) },
        // The tests' plain http has no use for a TLS agent.
        agent: secure ? agent : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        // The answer is its status: the rest is left unread, whatever becomes of it.
        response.on("error", () => {}).resume();
        resolve(response.statusCode ?? "silent");
      },
    );
    request.on("socket", (socket) => {
      if (request.reusedSocket) connected = true;
      else socket.once(secure ? "secureConnect" : "connect", () => (connected = true));
    });
    // The error is dropped: it can name the address, which is as good as a key to the device.
    request.on("error", () => resolve(connected ? "silent" : "unreached"));
    request.end(body);
  });
}
