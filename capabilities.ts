export type Capability = { id: string; kind: 'skill' | 'plugin'; name: string; label: string; description: string };
export type CapabilitySelection = Pick<Capability, 'id' | 'name' | 'kind'> & { start: number };
export type CapabilityTag = CapabilitySelection & { label: string };

export function capabilityToken(name: string) { return '$' + name; }

export function validName(name: unknown): name is string {
  return typeof name === 'string' && /^[\p{L}\p{N}_-]{1,160}$/u.test(name);
}

export function capabilityAt(text: string, selection: Pick<CapabilitySelection, 'name' | 'start'>) {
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

export function skillMentions(message: string) {
  // Keep shell snippets as text, not invocations. Longer fences may contain
  // shorter delimiters, and backticks inside a fence don't close it.
  const mentions: { name: string; start: number }[] = [];
  let fence = '', inline = 0;
  for (const match of message.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)|(`+)|\$([\p{L}\p{N}_-]{1,160})/gmu)) {
    const [, marker, suffix, ticks, name] = match;
    if (marker) {
      if (!fence) { fence = marker; inline = 0; }
      else if (marker[0] === fence[0] && marker.length >= fence.length && !suffix.trim()) fence = '';
      continue;
    }
    if (fence) continue;
    if (ticks) { inline = inline === ticks.length ? 0 : inline || ticks.length; continue; }
    const start = match.index;
    if (!inline && name && capabilityAt(message, { name, start })) mentions.push({ name, start });
  }
  return mentions;
}

export function matchSkillMentions(mentions: ReturnType<typeof skillMentions>, catalog: Capability[], selected: CapabilitySelection[]): CapabilityTag[] {
  const skills = new Map<string, Capability | null>();
  for (const item of catalog) if (item.kind === 'skill') skills.set(item.name, skills.has(item.name) ? null : item);
  const found: CapabilityTag[] = [];
  for (const { name, start } of mentions) {
    if (found.length + selected.length >= 24) break;
    const match = skills.get(name);
    if (match && !selected.some(tag => tag.start === start)) {
      const { id, kind, label } = match;
      found.push({ id, kind, label, name, start });
    }
  }
  return found;
}
