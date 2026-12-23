/**
 * Slice 14.5: what an alert is, shared by the server that sends it and the service worker that shows
 * it. It says who wrote and never what (docs/PHASE_14.md decision 6). Pure.
 */

export type AlertApp = "m" | "app";

export interface Alert {
  /** Whose phone it is for, as a random mark: shown only where the phone holds the same one. */
  owner: string;
  title: string;
  /** The company, for someone who works in more than one. */
  body?: string;
  /** One on screen for each chat: a newer one takes its place. */
  tag: string;
  /** The page it opens, inside the app. */
  path: string;
  urgent?: boolean;
}

const HOME: Record<AlertApp, string> = { m: "/m", app: "/app" };

/** A name as an alert shows it: no line breaks, no hidden or direction marks, not endless. */
export function plainName(name: string | null | undefined, fallback: string): string {
  const plain = (name ?? "")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...plain];
  return letters.length === 0
    ? fallback
    : letters.length > 60
      ? `${letters.slice(0, 59).join("").trimEnd()}…`
      : plain;
}

export const chatTag = (conversationId: string) => `chat-${conversationId}`;

/** Slice 14.4b: why this person is told, in a group: named, answered, or everyone named. */
export type ChatAlertAbout = "mention" | "reply" | "everyone";
const ABOUT: Record<ChatAlertAbout, string> = {
  mention: "mentioned you",
  reply: "replied to you",
  everyone: "mentioned everyone",
};

export function chatAlert(claim: {
  owner: string;
  app: AlertApp;
  conversationId: string;
  direct: boolean;
  senderName: string | null;
  chatTitle: string | null;
  showNames: boolean;
  urgent: boolean;
  companyName: string | null;
  about?: ChatAlertAbout | null;
}): Alert {
  const what = claim.urgent ? "an urgent message" : "a message";
  const did = claim.about && !claim.urgent ? ABOUT[claim.about] : `sent ${what}`;
  const title = !claim.showNames
    ? claim.urgent
      ? "You have an urgent message"
      : "You have a new message"
    : claim.direct
      ? `${plainName(claim.senderName, "Someone")} sent you ${what}`
      : `${plainName(claim.senderName, "Someone")} ${did} in ${plainName(claim.chatTitle, "a group")}`;
  return {
    owner: claim.owner,
    title,
    ...(claim.companyName ? { body: plainName(claim.companyName, "") } : {}),
    tag: chatTag(claim.conversationId),
    path: `${HOME[claim.app]}/chat?c=${claim.conversationId}`,
    ...(claim.urgent ? { urgent: true } : {}),
  };
}

/** Alerts with fixed words, once a day each. `private.phone_alert_days` lists the same kinds. */
export const PLAIN_ALERTS = {
  morning_brief: {
    title: "Your morning brief is ready",
    path: { m: "/m/brief", app: "/app/brief" },
  },
} as const satisfies Record<string, { title: string; path: Record<AlertApp, string> }>;
export type PlainAlertKind = keyof typeof PLAIN_ALERTS;

export function plainAlert(
  kind: PlainAlertKind,
  claim: { owner: string; app: AlertApp; companyName: string | null },
): Alert {
  const { title, path } = PLAIN_ALERTS[kind];
  return {
    owner: claim.owner,
    title,
    ...(claim.companyName ? { body: plainName(claim.companyName, "") } : {}),
    tag: kind,
    path: path[claim.app],
  };
}

/** What arrived, or null for anything that isn't one of ours. The path stays inside this app. */
export function readAlert(text: string, app: AlertApp): Alert | null {
  let data: Partial<Record<keyof Alert, unknown>> | null;
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const { owner, title, body, tag, path, urgent } = data;
  if (typeof owner !== "string" || typeof title !== "string" || typeof tag !== "string")
    return null;
  return {
    owner,
    title,
    ...(typeof body === "string" ? { body } : {}),
    tag,
    path: ownPath(path, app),
    ...(urgent === true ? { urgent } : {}),
  };
}

/** A page of this app, or its first one. */
export function ownPath(path: unknown, app: AlertApp): string {
  const home = HOME[app];
  return typeof path === "string" &&
    (path === home || path.startsWith(`${home}/`)) &&
    /^[\w/?=&.-]+$/.test(path) &&
    !path.includes("..")
    ? path
    : home;
}

/**
 * What the service worker does with an alert. Not whose phone it is now: nothing, and this phone
 * stops asking for them. The app is on screen: nothing, the chat's own unread number says it.
 * Safari counts an alert that isn't shown against the app, so there it shows for a moment.
 */
export function whatToDo(
  alert: Alert | null,
  owner: string | null,
  onScreen: boolean,
  safari: boolean,
): "show" | "nothing" | "flash" | "stop" {
  if (!alert || owner === null || alert.owner !== owner) return "stop";
  if (!onScreen) return "show";
  return safari ? "flash" : "nothing";
}
