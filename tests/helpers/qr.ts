/**
 * A small QR reader for tests (versions 1 to 6, level M, as ID cards use): reads the squares a
 * card really shows back into the text a phone would open. No error correction on purpose: a
 * wrong square anywhere in the data makes the text wrong, so the test fails.
 */

/** Per version: codewords in all, error correction codewords a block, blocks. Level M. */
const LEVEL_M: Record<number, [number, number, number]> = {
  1: [26, 10, 1],
  2: [44, 16, 1],
  3: [70, 26, 1],
  4: [100, 18, 2],
  5: [134, 24, 2],
  6: [172, 16, 4],
};

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

/** The squares an SVG path of `M<x> <y>h<run>v1h-<run>z` pieces draws, row by row. */
export function pathSquares(path: string, size: number): boolean[] {
  const out = Array<boolean>(size * size).fill(false);
  for (const [, x, y, run] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let i = 0; i < Number(run); i += 1) out[Number(y) * size + Number(x) + i] = true;
  }
  return out;
}

/** The text of a code, from its squares row by row (true is dark), with no quiet zone. */
export function readQr(squares: boolean[], size: number): string {
  const version = (size - 17) / 4;
  const table = LEVEL_M[version];
  if (!table || squares.length !== size * size) throw new Error(`Can't read a code of ${size}`);
  const at = (r: number, c: number) => squares[r * size + c]!;

  // Format: 15 bits beside the top left corner square, most significant first.
  const spots: [number, number][] = [
    ...[0, 1, 2, 3, 4, 5, 7, 8].map((c) => [8, c] as [number, number]),
    ...[7, 5, 4, 3, 2, 1, 0].map((r) => [r, 8] as [number, number]),
  ];
  const format = spots.reduce((v, [r, c]) => (v << 1) | Number(at(r, c)), 0) ^ 0x5412;
  if (format >> 13 !== 0) throw new Error("The code isn't level M");
  const mask = MASKS[(format >> 10) & 7]!;

  const middle = size - 7;
  const fixed = (r: number, c: number) =>
    (r < 9 && c < 9) ||
    (r < 9 && c >= size - 8) ||
    (r >= size - 8 && c < 9) ||
    r === 6 ||
    c === 6 ||
    (version > 1 && Math.abs(r - middle) <= 2 && Math.abs(c - middle) <= 2);

  const words: number[] = [];
  let word = 0;
  let count = 0;
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let i = 0; i < size; i += 1) {
      const r = up ? size - 1 - i : i;
      for (const c of [right, right - 1]) {
        if (fixed(r, c)) continue;
        word = (word << 1) | Number(at(r, c) !== mask(r, c));
        count += 1;
        if (count === 8) {
          words.push(word);
          word = 0;
          count = 0;
        }
      }
    }
    up = !up;
  }

  // The data blocks (equal lengths in these versions) are laid out a word from each in turn.
  const [total, ec, blocks] = table;
  const each = total / blocks - ec;
  let bits = "";
  for (let b = 0; b < blocks; b += 1) {
    for (let i = 0; i < each; i += 1) bits += words[i * blocks + b]!.toString(2).padStart(8, "0");
  }
  let read = 0;
  const take = (n: number) => parseInt(bits.slice(read, (read += n)) || "0", 2);
  let text = "";
  while (read + 4 <= bits.length) {
    const mode = take(4);
    if (mode === 0) break;
    if (mode === 4) {
      const bytes = Array.from({ length: take(8) }, () => take(8));
      text += Buffer.from(bytes).toString("utf8");
    } else if (mode === 1) {
      let left = take(10);
      for (; left >= 3; left -= 3) text += String(take(10)).padStart(3, "0");
      if (left > 0) text += String(take(left === 2 ? 7 : 4)).padStart(left, "0");
    } else if (mode === 2) {
      let left = take(9);
      for (; left >= 2; left -= 2) {
        const pair = take(11);
        text += ALPHANUMERIC[Math.floor(pair / 45)]! + ALPHANUMERIC[pair % 45]!;
      }
      if (left > 0) text += ALPHANUMERIC[take(6)]!;
    } else {
      throw new Error(`The code holds something we don't write (${mode})`);
    }
  }
  return text;
}
