/**
 * Everything a row says, for "never a personal number" checks: every key and value as text, one a line,
 * except a value that is wholly a uuid or wholly a timestamp. Those are random or the clock's, so a
 * short number such as an account's last 4 is in one of them now and then by chance. A number put
 * anywhere else is still found, also beside an id inside a longer text.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)?$/;

export function searchable(value: unknown): string {
  const said: string[] = [];
  const walk = (v: unknown): void => {
    if (v === null || v === undefined || v instanceof Date) return;
    if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object") {
      for (const [key, inner] of Object.entries(v)) {
        said.push(key);
        walk(inner);
      }
    } else {
      const text = String(v);
      if (!UUID.test(text) && !TIMESTAMP.test(text)) said.push(text);
    }
  };
  walk(value);
  return said.join("\n");
}
