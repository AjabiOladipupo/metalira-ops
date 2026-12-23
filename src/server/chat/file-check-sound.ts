import "server-only";

/**
 * Slice 14.4a: a voice note is one track of sound and nothing beside it. The whole file is walked. What
 * a recorder may add and nobody needs (tags, titles, padding) is blanked where it stands, so nothing
 * moves; anything else is refused with null.
 */

const latin = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
/** A 5 minute note has a few thousand parts at most. */
const MOST_PARTS = 100_000;

// ---------------------------------------------------------------------------------------------
// MP4
// ---------------------------------------------------------------------------------------------

type Rule = "keep" | "blank" | { [type: string]: Rule };

const FRAGMENT: Rule = {
  mfhd: "keep",
  traf: {
    tfhd: "keep",
    tfdt: "keep",
    trun: "keep",
    sbgp: "keep",
    sgpd: "keep",
    saiz: "keep",
    saio: "keep",
    subs: "keep",
  },
};
const TRACK: Rule = {
  tkhd: "keep",
  edts: "keep",
  mdia: {
    mdhd: "keep",
    hdlr: "keep",
    elng: "keep",
    minf: { smhd: "keep", nmhd: "keep", hdlr: "blank", dinf: "keep", stbl: "keep" },
  },
};
/** What may be where. A name that isn't here is refused; `blank` keeps its place and none of its bytes. */
const MP4: Rule = {
  ftyp: "keep",
  styp: "keep",
  sidx: "keep",
  mdat: "keep",
  mfra: "keep",
  prft: "blank",
  moov: { mvhd: "keep", iods: "blank", mvex: "keep", trak: TRACK },
  moof: FRAGMENT,
};
const ALWAYS_BLANK = new Set(["free", "skip", "wide", "udta", "meta", "uuid"]);

export function soundOnlyMp4(bytes: Uint8Array): Uint8Array | null {
  const b = Buffer.from(bytes);
  const seen = new Map<string, number>();
  let parts = 0;
  let sound = true;

  const walk = (
    from: number,
    to: number,
    rule: { [type: string]: Rule },
    path: string,
  ): boolean => {
    let at = from;
    while (at < to) {
      parts += 1;
      if (at + 8 > to || parts > MOST_PARTS) return false;
      let size = b.readUInt32BE(at);
      let head = 8;
      if (size === 1) {
        if (at + 16 > to) return false;
        size = Number(b.readBigUInt64BE(at + 8));
        head = 16;
      } else if (size === 0) size = to - at;
      if (size < head || at + size > to) return false;
      const type = b.toString("latin1", at + 4, at + 8);
      const what = ALWAYS_BLANK.has(type)
        ? "blank"
        : Object.hasOwn(rule, type)
          ? rule[type]!
          : null;
      if (what === null) return false;
      const here = `${path}/${type}`;
      seen.set(here, (seen.get(here) ?? 0) + 1);
      if (what === "blank") {
        b.write("free", at + 4, "latin1");
        b.fill(0, at + head, at + size);
      } else if (what !== "keep") {
        if (!walk(at + head, at + size, what, here)) return false;
      } else if (here === "/moov/trak/mdia/hdlr") {
        if (size - head < 24 || b.toString("latin1", at + head + 8, at + head + 12) !== "soun")
          sound = false;
        // The name of whatever made it.
        else b.fill(0, at + head + 24, at + size);
      }
      at += size;
    }
    return true;
  };

  if (b.length < 12 || b.toString("latin1", 4, 8) !== "ftyp") return null;
  if (!walk(0, b.length, MP4 as { [type: string]: Rule }, "") || !sound) return null;
  const once = ["/ftyp", "/moov", "/moov/trak", "/moov/trak/mdia", "/moov/trak/mdia/hdlr"];
  return once.every((part) => seen.get(part) === 1) && seen.has("/mdat") ? new Uint8Array(b) : null;
}

// ---------------------------------------------------------------------------------------------
// WebM
// ---------------------------------------------------------------------------------------------

/** An EBML element's id and size at `at`, or null. A size of -1 is "unknown" (a live recording). */
function ebml(b: Buffer, at: number): { id: number; size: number; body: number } | null {
  const first = b[at];
  if (first === undefined || first === 0) return null;
  const idLength = Math.clz32(first) - 23;
  if (idLength > 4 || at + idLength >= b.length) return null;
  const id = b.readUIntBE(at, idLength);
  const number = vint(b, at + idLength);
  return number && { id, size: number.value, body: at + idLength + number.length };
}

/** A number as EBML writes it: -1 when every bit of it is set. */
function vint(b: Buffer, at: number): { value: number; length: number } | null {
  const lead = b[at];
  if (lead === undefined || lead === 0) return null;
  const length = Math.clz32(lead) - 23;
  if (at + length > b.length) return null;
  const most = (1 << (8 - length)) - 1;
  let value = lead & most;
  let all = value === most;
  for (let i = 1; i < length; i += 1) {
    const byte = b[at + i]!;
    if (byte !== 0xff) all = false;
    value = value * 256 + byte;
  }
  return { value: all ? -1 : value, length };
}

const EBML_HEAD = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;
const CUES = 0x1c53bb6b;
const SEEK_HEAD = 0x114d9b74;
const TAGS = 0x1254c367;
const VOID = 0xec;
const CRC = 0xbf;
const TRACK_ENTRY = 0xae;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
/** Title, the date, and the programs that wrote it. */
const INFO_BLANKED = new Set([0x7ba9, 0x4461, 0x4d80, 0x5741]);
/** Timecode, position, the size before. */
const CLUSTER_KEPT = new Set([0xe7, 0xa7, 0xab]);
/** Duration and what to leave out at the end. */
const GROUP_KEPT = new Set([0x9b, 0x75a2, 0xfb]);
const TOP = new Set([SEGMENT, INFO, TRACKS, CLUSTER, CUES, SEEK_HEAD, TAGS]);

export function soundOnlyWebm(bytes: Uint8Array): Uint8Array | null {
  const b = Buffer.from(bytes);
  const head = ebml(b, 0);
  if (head?.id !== EBML_HEAD || head.size < 0 || head.body + head.size > b.length) return null;
  if (!b.subarray(head.body, head.body + head.size).includes("\x42\x82\x84webm", 0, "latin1"))
    return null;
  const segment = ebml(b, head.body + head.size);
  if (segment?.id !== SEGMENT) return null;
  // Nothing may follow the one segment.
  if (segment.size >= 0 && segment.body + segment.size !== b.length) return null;

  let parts = 0;
  let track = -1;
  let blocks = 0;
  const each = (
    from: number,
    to: number,
    take: (id: number, body: number, end: number) => boolean,
  ) => {
    for (let at = from; at < to;) {
      parts += 1;
      const e = ebml(b, at);
      if (!e || parts > MOST_PARTS || e.size < 0 || e.body + e.size > to) return false;
      if (!take(e.id, e.body, e.body + e.size)) return false;
      at = e.body + e.size;
    }
    return true;
  };
  const blank = (body: number, end: number) => {
    b.fill(0, body, end);
    return true;
  };
  const ofTrack = (body: number) => {
    blocks += 1;
    return vint(b, body)?.value === track;
  };
  const inCluster = (id: number, body: number, end: number) => {
    if (id === SIMPLE_BLOCK) return ofTrack(body);
    if (id === BLOCK_GROUP) {
      return each(body, end, (inner, at) =>
        inner === BLOCK ? ofTrack(at) : GROUP_KEPT.has(inner),
      );
    }
    return id === VOID ? blank(body, end) : CLUSTER_KEPT.has(id);
  };
  const readTracks = (body: number, end: number) => {
    if (track >= 0) return false;
    return each(body, end, (id, from, to) => {
      if (id === VOID) return blank(from, to);
      if (id !== TRACK_ENTRY || track >= 0) return false;
      let type = 0;
      let codec = "";
      let number = -1;
      const whole = each(from, to, (field, at, stop) => {
        if (field === 0x83 && stop - at === 1) type = b[at]!;
        if (field === 0x86) codec = b.toString("latin1", at, stop);
        if (field === 0xd7 && stop - at === 1) number = b[at]!;
        // The track's name.
        return field === 0x536e || field === VOID ? blank(at, stop) : true;
      });
      track = number;
      return whole && type === 2 && codec === "A_OPUS" && number > 0;
    });
  };

  let at = segment.body;
  while (at < b.length) {
    parts += 1;
    const e = ebml(b, at);
    if (!e || parts > MOST_PARTS) return null;
    if (e.size < 0) {
      // A live recording doesn't know how long a cluster is: it ends where the next part begins.
      if (e.id !== CLUSTER || track < 0) return null;
      at = e.body;
      while (at < b.length) {
        const inner = ebml(b, at);
        parts += 1;
        if (!inner || parts > MOST_PARTS) return null;
        if (TOP.has(inner.id)) break;
        const end = inner.body + inner.size;
        if (inner.size < 0 || end > b.length || !inCluster(inner.id, inner.body, end)) return null;
        at = end;
      }
      continue;
    }
    const end = e.body + e.size;
    if (end > b.length) return null;
    let fine: boolean;
    if (e.id === TRACKS) fine = readTracks(e.body, end);
    else if (e.id === CLUSTER) fine = track >= 0 && each(e.body, end, inCluster);
    else if (e.id === INFO) {
      fine = each(e.body, end, (id, body, to) =>
        INFO_BLANKED.has(id) || id === VOID ? blank(body, to) : true,
      );
    } else if (e.id === TAGS && at + 9 <= end) {
      // Its own name goes too: what is left is padding.
      b.fill(0, at, end);
      b[at] = VOID;
      b[at + 1] = 0x01;
      b.writeUIntBE(end - at - 9, at + 3, 6);
      fine = true;
    } else if (e.id === VOID) fine = blank(e.body, end);
    else fine = e.id === CUES || e.id === SEEK_HEAD || e.id === CRC;
    if (!fine) return null;
    at = end;
  }
  return blocks > 0 ? new Uint8Array(b) : null;
}
