export const MAX_RESULT_CHARS = 60_000;

// "2" -> 2000000, "2.5" -> 2500000. Card amounts are micro-units of USD.
export function toMicroUnits(amount: unknown): number | undefined {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(String(amount ?? "").trim());
  if (!match) return undefined;
  return Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"));
}

interface FoundArray {
  holder: Record<string, unknown>;
  key: string;
  path: string;
  size: number;
}

// The longest array in value, with the object that holds it.
function longestArray(value: unknown, path = ""): FoundArray | undefined {
  if (!value || typeof value !== "object") return undefined;
  let best: FoundArray | undefined;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (Array.isArray(child)) {
      const size = JSON.stringify(child).length;
      if (!best || size > best.size) best = { holder: value as Record<string, unknown>, key, path: childPath, size };
    }
    const inner = longestArray(child, childPath);
    if (inner && (!best || inner.size > best.size)) best = inner;
  }
  return best;
}

// A tool result as text. Results over the limit lose items from their
// longest list, not their end, so fields after the list (next_cursor,
// has_more) survive.
export function text(value: unknown): string {
  const out = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (out.length <= MAX_RESULT_CHARS) return out;
  const room = MAX_RESULT_CHARS - 300;
  if (value && typeof value === "object") {
    const copy = { result: structuredClone(value) };
    const found = longestArray(copy);
    if (found) {
      const items = found.holder[found.key] as unknown[];
      let lo = 0;
      let hi = items.length;
      // The most items that still fit.
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        found.holder[found.key] = items.slice(0, mid);
        if (JSON.stringify(copy.result, null, 2).length <= room) lo = mid;
        else hi = mid - 1;
      }
      found.holder[found.key] = items.slice(0, lo);
      const fitted = JSON.stringify(copy.result, null, 2);
      if (fitted.length <= room) {
        const where = found.path.replace(/^result\.?/, "") || "the result";
        return `${fitted}\n… (truncated: showing ${lo} of ${items.length} items in ${where}. Use filters, a smaller limit, or the pagination fields above to see the rest.)`;
      }
    }
  }
  return `${out.slice(0, MAX_RESULT_CHARS)}\n… (truncated: ${out.length} characters. Use filters or pagination to narrow the result.)`;
}
