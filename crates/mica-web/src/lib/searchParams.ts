// Custom TanStack Router search-param serialization.
//
// The router default JSON-encodes values that look like JSON, so a
// search query of `123` lands in the URL as `?q=%22123%22`. Mica's
// only search param is the plain-text `q`, so values travel literally:
// strings as-is, numbers/booleans in their string form, repeated keys
// as arrays, anything else JSON-encoded. Parsing is the exact inverse
// for those shapes, so `123`, `"123"`, `true`, and `[x]` all
// round-trip unchanged and the URL stays readable.

export function stringifySearchParams(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined || item === null) continue;
        params.append(key, scalarToString(item));
      }
    } else {
      params.append(key, scalarToString(value));
    }
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

export function parseSearchParams(searchStr: string): Record<string, unknown> {
  const query = searchStr.startsWith("?") ? searchStr.slice(1) : searchStr;
  const params = new URLSearchParams(query);
  const out: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    out[key] = values.length === 1 ? values[0] : values;
  }
  return out;
}

function scalarToString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return JSON.stringify(value) ?? "";
}
