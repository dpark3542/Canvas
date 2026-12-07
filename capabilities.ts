export type Capability = { id: string; kind: 'skill' | 'plugin'; name: string; label: string; description: string };
export type CapabilitySelection = Pick<Capability, 'id' | 'name' | 'kind'> & { start: number };
export type CapabilityTag = CapabilitySelection & { label: string };

export function capabilityToken(name: string) { return '$' + name; }

export function validName(name: unknown): name is string {
  return typeof name === 'string' && /^[\p{L}\p{N}_-]{1,160}$/u.test(name);
}

export function capabilityAt(text: string, selection: CapabilitySelection) {
  const token = capabilityToken(selection.name), { start } = selection;
  return text.slice(start, start + token.length) === token &&
    (!start || !/[\p{L}\p{N}_$\\-]/u.test(text[start - 1])) &&
    !/[\p{L}\p{N}_-]/u.test(text[start + token.length] ?? '');
}

export function capabilitySelections<T extends CapabilitySelection>(value: unknown, text: string): T[] {
  if (!Array.isArray(value)) return [];
  const sorted = value.slice(0, 24).filter(item => item && ['skill', 'plugin'].includes(item.kind) &&
    typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 4096 &&
    validName(item.name) && Number.isSafeInteger(item.start) && item.start >= 0 &&
    capabilityAt(text, item)).sort((a, b) => a.start - b.start);
  return sorted.filter((item, index) => !index || item.start >= sorted[index - 1].start + capabilityToken(sorted[index - 1].name).length);
}

// Preserve selections before or after a contiguous edit, never inside it.
export function moveCapabilities<T extends CapabilitySelection>(items: T[] | undefined, before: string, after: string): T[] {
  if (!items?.length || before === after) return items ?? [];
  let start = 0, tail = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  while (tail < Math.min(before.length, after.length) - start && before[before.length - tail - 1] === after[after.length - tail - 1]) tail++;
  const end = before.length - tail;
  return capabilitySelections<T>(items.flatMap(item => item.start >= end ? [{ ...item, start: item.start + after.length - before.length }] :
    item.start + capabilityToken(item.name).length <= start ? [item] : []), after);
}
