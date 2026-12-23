import "server-only";

import { refuse } from "./file-check-room";

/**
 * Slice 14.4a: a small, strict reader for the parts of an Office file. It takes only what every reader
 * takes the same way, and refuses the rest, so nothing can be written that this passes over and Word or
 * Excel does not: no DOCTYPE, no CDATA, no letters written in another way, no tag left open. One pass.
 */

export type Piece =
  /** `name` without its prefix. `said` is read only when asked for. */
  | { type: "open"; name: string; closed: boolean; said: () => Record<string, string> }
  | { type: "close"; name: string }
  | { type: "text"; from: number; to: number };

const SPACE = /[\s]/;
const local = (name: string) => name.slice(name.indexOf(":") + 1);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Words as a reader takes them. A reference it doesn't know is refused, not left. */
export function plain(value: string, message: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([^;&]*));|&/gi, (_, hex, dec, name) => {
    const code = hex ? parseInt(hex, 16) : dec ? parseInt(dec, 10) : 0;
    if (code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
    return (name && NAMED[name as string]) || refuse(message);
  });
}

/** The attributes of one tag, by name without its prefix. The same name twice is refused. */
function attributes(tag: string, message: string): Record<string, string> {
  const said: Record<string, string> = {};
  const one = /\s*(?:([^\s=<>"'/]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')|$)/y;
  while (one.lastIndex < tag.length) {
    const m = one.exec(tag);
    if (!m) return refuse(message);
    if (m[1] === undefined) break;
    const name = local(m[1]).toLowerCase();
    if (Object.hasOwn(said, name)) refuse(message);
    said[name] = plain(m[2] ?? m[3] ?? "", message);
  }
  return said;
}

/** The pieces of `xml`, in order. `message` is what is said of one that isn't read the same everywhere. */
export function* readXml(xml: string, message: string): Generator<Piece> {
  let at = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (xml.startsWith("<?xml", at)) {
    const end = xml.indexOf("?>", at);
    // A real one is under 60 letters.
    if (end < 0 || end - at > 200) refuse(message);
    const written = /encoding\s*=\s*["']([^"']*)["']/i.exec(xml.slice(at, end))?.[1];
    if (written !== undefined && !/^(?:utf-8|us-ascii)$/i.test(written)) refuse(message);
    at = end + 2;
  }
  while (at < xml.length) {
    const tag = xml.indexOf("<", at);
    if (tag < 0) {
      yield { type: "text", from: at, to: xml.length };
      return;
    }
    if (tag > at) yield { type: "text", from: at, to: tag };
    const next = xml.charCodeAt(tag + 1);
    if (next === 0x21) {
      // Only a comment begins with `<!`.
      const end = xml.startsWith("<!--", tag) ? xml.indexOf("-->", tag + 4) : -1;
      if (end < 0) refuse(message);
      at = end + 3;
      continue;
    }
    if (next === 0x3f) {
      const end = xml.indexOf("?>", tag);
      if (end < 0 || /^<\?xml\s/i.test(xml.slice(tag, tag + 6))) refuse(message);
      at = end + 2;
      continue;
    }
    // To the end of the tag: a `>` inside quotes isn't it, and a `<` is never allowed.
    let end = tag + 1;
    let quote = 0;
    for (; end < xml.length; end += 1) {
      const c = xml.charCodeAt(end);
      if (c === 0x3c) return refuse(message);
      if (quote) {
        if (c === quote) quote = 0;
      } else if (c === 0x22 || c === 0x27) quote = c;
      else if (c === 0x3e) break;
    }
    if (end >= xml.length) refuse(message);
    const close = next === 0x2f;
    const closed = !close && xml.charCodeAt(end - 1) === 0x2f;
    const from = tag + (close ? 2 : 1);
    const to = closed ? end - 1 : end;
    let stop = from;
    while (stop < to && !SPACE.test(xml[stop]!)) stop += 1;
    const name = xml.slice(from, stop);
    if (name === "" || /["'=/]/.test(name)) refuse(message);
    if (close) yield { type: "close", name: local(name) };
    else {
      const rest = stop;
      yield {
        type: "open",
        name: local(name),
        closed,
        said: () => attributes(xml.slice(rest, to), message),
      };
    }
    at = end + 1;
  }
}
