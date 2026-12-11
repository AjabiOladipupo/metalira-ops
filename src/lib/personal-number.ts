/**
 * Personal numbers in free text (CLAUDE.md rule 9: NIN, BVN, account numbers, RSA PIN), as the
 * database's private.has_personal_number decides (migrations 20261122190000, 20261122250000 and
 * 20261211110000): 10 or more digits in a row once every character but letters and digits is
 * ignored (security review L3, slice 5.9c: dots, slashes and brackets too), or PEN followed by 12
 * digits. Since slice 8.1's review (L5) the text is NFKC-normalised and Arabic-Indic digits are
 * mapped to 0 to 9 first, so full-width, circled, mathematical and Arabic-Indic digits count.
 * Email addresses are left as they are. Pure.
 */
export function normaliseDigits(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export function hasPersonalNumber(text: string): boolean {
  const squeezed = normaliseDigits(text).replace(/[^\p{L}\p{N}]/gu, "");
  return /[0-9]{10}/.test(squeezed) || /PEN[0-9]{12}/i.test(squeezed);
}

export const PERSONAL_NUMBER_MESSAGE =
  "Leave personal numbers out (10 or more digits, or an RSA PIN)";
