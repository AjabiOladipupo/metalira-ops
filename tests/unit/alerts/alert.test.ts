import { beforeEach, describe, expect, it, vi } from "vitest";

import { chatAlert, ownPath, plainAlert, plainName, readAlert, whatToDo } from "@/lib/alerts/alert";
import { scrubPathTokens } from "@/lib/observability/scrub";
import { listenForAlerts } from "@/sw/alerts";

/** Slice 14.5: what an alert says, and what the service worker does with one. */

const CHAT = "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6b";
const claim = {
  owner: "mark-a",
  app: "m" as const,
  conversationId: CHAT,
  direct: true,
  senderName: "Ngozi Eze",
  chatTitle: null,
  showNames: true,
  urgent: false,
  companyName: null,
};

describe("what an alert says", () => {
  it("who wrote, and the group's name; never the message", () => {
    expect(chatAlert(claim)).toEqual({
      owner: "mark-a",
      title: "Ngozi Eze sent you a message",
      tag: `chat-${CHAT}`,
      path: `/m/chat?c=${CHAT}`,
    });
    const group = { ...claim, direct: false, chatTitle: "Night team", app: "app" as const };
    expect(chatAlert(group)).toMatchObject({
      title: "Ngozi Eze sent a message in Night team",
      path: `/app/chat?c=${CHAT}`,
    });
    expect(chatAlert({ ...group, urgent: true, companyName: "Second Ltd" })).toMatchObject({
      title: "Ngozi Eze sent an urgent message in Night team",
      body: "Second Ltd",
      urgent: true,
    });
  });

  it("why, when it names or answers this person (14.4b)", () => {
    const group = { ...claim, direct: false, chatTitle: "Night team" };
    const title = (over: object) => chatAlert({ ...group, ...over }).title;
    expect(title({ about: "mention" })).toBe("Ngozi Eze mentioned you in Night team");
    expect(title({ about: "reply" })).toBe("Ngozi Eze replied to you in Night team");
    expect(title({ about: "everyone" })).toBe("Ngozi Eze mentioned everyone in Night team");
    expect(title({ about: "mention", urgent: true })).toContain("an urgent message");
    expect(title({ about: "mention", showNames: false })).toBe("You have a new message");
  });

  it("no name and no group when the person hid them", () => {
    for (const direct of [true, false]) {
      const hidden = chatAlert({ ...claim, direct, chatTitle: "Night team", showNames: false });
      expect(JSON.stringify(hidden)).not.toMatch(/Ngozi|Night/);
      expect(hidden.title).toBe("You have a new message");
    }
    expect(chatAlert({ ...claim, showNames: false, urgent: true }).title).toBe(
      "You have an urgent message",
    );
  });

  it("a name can't break the line, turn the words round or run on", () => {
    expect(plainName("Ada\n\u202eevil\u200b  Obi", "x")).toBe("Ada evil Obi");
    expect(plainName("  \u2066 ", "Someone")).toBe("Someone");
    expect([...plainName("😀".repeat(80), "x")].length).toBe(60);
  });

  it("a plain one has fixed words", () => {
    expect(plainAlert("morning_brief", { owner: "o", app: "app", companyName: null })).toEqual({
      owner: "o",
      title: "Your morning brief is ready",
      tag: "morning_brief",
      path: "/app/brief",
    });
  });
});

describe("where a pressed alert goes", () => {
  it("only to a page of its own app", () => {
    expect(ownPath(`/m/chat?c=${CHAT}`, "m")).toBe(`/m/chat?c=${CHAT}`);
    for (const path of [
      "https://evil.example",
      "//evil.example",
      "/app/chat",
      "/manager",
      "/m/../app",
      "/m/chat#x",
      "javascript:alert(1)",
      null,
      7,
    ]) {
      expect(ownPath(path, "m")).toBe("/m");
    }
  });

  it("and nothing that isn't ours is read", () => {
    for (const text of ["", "null", "[]", "{", '{"owner":1,"title":"x","tag":"y"}']) {
      expect(readAlert(text, "m")).toBeNull();
    }
  });
});

describe("whether it is shown", () => {
  const alert = chatAlert(claim);
  it("only on the phone of the person it is for, and not while they look at the app", () => {
    expect(whatToDo(alert, "mark-a", false, false)).toBe("show");
    expect(whatToDo(alert, "mark-a", true, false)).toBe("nothing");
    expect(whatToDo(alert, "mark-a", true, true)).toBe("flash");
    expect(whatToDo(alert, "mark-b", false, false)).toBe("stop");
    expect(whatToDo(alert, null, false, false)).toBe("stop");
    expect(whatToDo(null, "mark-a", false, false)).toBe("stop");
  });
});

/** The parts of a service worker the alerts use, with everything it did kept. */
function worker(app: "m" | "app", mark: string | null) {
  const handlers = new Map<string, (event: unknown) => void>();
  const windows: {
    url: string;
    visibilityState: string;
    focus: () => void;
    postMessage: () => void;
  }[] = [];
  const kept = new Map<string, unknown>(
    mark ? [[`/phone-alerts/${app}`, { userId: "u", mark }]] : [],
  );
  vi.stubGlobal("caches", {
    has: async () => true,
    open: async () => ({
      match: async (at: string) => (kept.has(at) ? Response.json(kept.get(at)) : undefined),
      delete: async (at: string) => kept.delete(at),
    }),
  });
  const did = {
    shown: vi.fn(),
    unsubscribed: vi.fn(),
    opened: vi.fn(),
    focused: vi.fn(),
    said: vi.fn(),
    closed: vi.fn(),
  };
  const self = {
    navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130" },
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
    clients: { matchAll: async () => windows, openWindow: did.opened },
    registration: {
      showNotification: did.shown,
      getNotifications: async () => [{ close: did.closed }],
      pushManager: { getSubscription: async () => ({ unsubscribe: did.unsubscribed }) },
    },
  };
  listenForAlerts(self as unknown as ServiceWorkerGlobalScope, app);
  const fire = async (type: string, event: object) => {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };
  const push = (data: unknown) => fire("push", { data: { text: () => JSON.stringify(data) } });
  const press = (data: unknown) =>
    fire("notificationclick", { notification: { data, close: () => {} } });
  const open = (url: string, visibilityState: string) =>
    windows.push({ url, visibilityState, focus: did.focused, postMessage: did.said });
  return { did, push, press, open, kept };
}

describe("the service worker", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("shows an alert once for each chat, with nothing but what was sent", async () => {
    const sw = worker("m", "mark-a");
    await sw.push(chatAlert(claim));
    expect(sw.did.shown).toHaveBeenCalledWith(
      "Ngozi Eze sent you a message",
      expect.objectContaining({
        tag: `chat-${CHAT}`,
        renotify: false,
        data: { path: `/m/chat?c=${CHAT}`, owner: "mark-a" },
      }),
    );
  });

  it("someone else has the phone now: nothing shows, and it asks for no more", async () => {
    for (const mark of ["mark-b", null]) {
      const sw = worker("m", mark);
      await sw.push(chatAlert(claim));
      expect(sw.did.shown).not.toHaveBeenCalled();
      expect(sw.did.unsubscribed).toHaveBeenCalledOnce();
      expect(sw.kept.size).toBe(0);
      // What stood on the lock screen for the last person goes too.
      expect(sw.did.closed).toHaveBeenCalledOnce();
    }
  });

  it("nothing while its own app is on screen; another app or a hidden page doesn't count", async () => {
    const sw = worker("m", "mark-a");
    sw.open("https://ops.example/app/chat", "visible");
    sw.open("https://ops.example/m/pay", "hidden");
    await sw.push(chatAlert(claim));
    expect(sw.did.shown).toHaveBeenCalledOnce();
    sw.open("https://ops.example/m", "visible");
    await sw.push(chatAlert(claim));
    expect(sw.did.shown).toHaveBeenCalledOnce();
  });

  it("a press opens the chat, or tells the open app to go there itself", async () => {
    const data = { path: `/m/chat?c=${CHAT}`, owner: "mark-a" };
    const closed = worker("m", "mark-a");
    await closed.press(data);
    expect(closed.did.opened).toHaveBeenCalledWith(data.path);
    const open = worker("m", "mark-a");
    open.open("https://ops.example/m/clock", "hidden");
    await open.press(data);
    expect(open.did.opened).not.toHaveBeenCalled();
    expect(open.did.focused).toHaveBeenCalledOnce();
    expect(open.did.said).toHaveBeenCalledWith(expect.objectContaining({ path: data.path }));
    // The phone changed hands while it stood there: the app, not the chat.
    const other = worker("m", "mark-b");
    await other.press(data);
    expect(other.did.opened).toHaveBeenCalledWith("/m");
  });
});

describe("a device's address", () => {
  it("never reaches an error report", () => {
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc:DEF_1-2",
      "https://web.push.apple.com/QHk0?x=1",
      "https://wns2-db5p.notify.windows.com/w/?token=BQY",
    ]) {
      const said = scrubPathTokens(`POST ${url} failed`);
      expect(said).toMatch(/^POST https:\/\/[a-z0-9.-]+\/\[Filtered\] failed$/);
    }
  });
});
