import http from "node:http";
import net, { type AddressInfo } from "node:net";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { postOnce, pushAgent } from "@/server/alerts/post";

/** Slice ML.2: how sure an answer is, against servers on this machine. */

const agent = pushAgent();
const open: { close: () => unknown }[] = [];
afterAll(() => agent.destroy());
afterEach(() => {
  for (const server of open.splice(0)) server.close();
});
async function listen(server: net.Server): Promise<string> {
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
}
const ask = (url: string, timeoutMs = 300) =>
  postOnce(url, { headers: { ttl: "1800" }, body: Buffer.from("sealed"), timeoutMs, agent });

describe("asking a push service", () => {
  it("sends the whole message once and gives its status; a redirect isn't followed", async () => {
    const got: string[] = [];
    const url = await listen(
      http.createServer((request, response) => {
        let body = "";
        request.on("data", (part: Buffer) => (body += part.toString()));
        request.on("end", () => {
          got.push(
            `${request.method} ${request.headers.ttl} ${request.headers["content-length"]} ${body}`,
          );
          response.writeHead(302, { location: "http://127.0.0.1:1/other" }).end("moved");
        });
      }),
    );
    expect(await ask(url)).toBe(302);
    expect(got).toEqual(["POST 1800 6 sealed"]);
  });

  it("asked and not answered is silent: too slow, or cut off", async () => {
    expect(await ask(await listen(http.createServer(() => {})))).toBe("silent");
    const cut = http.createServer((request) => request.on("data", () => request.socket.destroy()));
    expect(await ask(await listen(cut))).toBe("silent");
  });

  it("refused, no address, or never securely connected is unreached", async () => {
    const sockets: net.Socket[] = [];
    const url = await listen(
      net.createServer((socket) => sockets.push(socket.on("error", () => {}))),
    );
    const { port } = new URL(url);
    // It takes the connection and never answers the handshake: nothing was sent.
    expect(await ask(`https://127.0.0.1:${port}/x`)).toBe("unreached");
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => (open.pop() as net.Server).close(resolve));
    expect(await ask(url)).toBe("unreached");
    expect(await ask("https://nowhere.invalid/x", 3_000)).toBe("unreached");
  });
});
