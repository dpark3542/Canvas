export type Capability = { id: string; kind: 'skill' | 'plugin'; name: string; label: string; description: string };
export type CapabilitySelection = Pick<Capability, 'id' | 'name' | 'kind'> & { start: number };
export type CapabilityTag = CapabilitySelection & { label: string };

export function capabilityToken(name: string, trigger: '/' | '$' = '/') { return trigger + name; }

export function reservedCapabilityName(name: string) { return name.toLowerCase() === 'goal'; }

export function validName(name: unknown): name is string {
  return typeof name === 'string' && /^[\p{L}\p{N}_-]{1,160}$/u.test(name);
}

export function capabilityAt(text: string, selection: Pick<CapabilitySelection, 'name' | 'start'>, trigger: '/' | '$' = '/') {
  const token = capabilityToken(selection.name, trigger), { start } = selection;
  const next = text[start + token.length] ?? '';
  if (trigger === '/' && (reservedCapabilityName(selection.name) ||
    (start > 0 && !/[\s([{]/u.test(text[start - 1])) ||
    /[/\\]/u.test(next) || (next === '.' && /[\p{L}\p{N}_-]/u.test(text[start + token.length + 1] ?? '')))) return false;
  return text.slice(start, start + token.length) === token &&
    (trigger !== '$' || !start || !/[\p{L}\p{N}_$\\-]/u.test(text[start - 1])) &&
    !/[\p{L}\p{N}_-]/u.test(next);
}

export function capabilitySelections<T extends CapabilitySelection>(value: unknown, text: string, allowLegacy = false): T[] {
  if (!Array.isArray(value) || !value.length) return [];
  const mentions = new Map(capabilityMentions(text).map(item => [item.start, item.name]));
  const sorted = value.slice(0, 24).filter(item => item && ['skill', 'plugin'].includes(item.kind) &&
    typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 4096 &&
    validName(item.name) && Number.isSafeInteger(item.start) && item.start >= 0 &&
    (mentions.get(item.start) === item.name || (allowLegacy && capabilityAt(text, item, '$')))).sort((a, b) => a.start - b.start);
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

export function capabilityMentions(message: string, includeEmpty = false) {
  // Code and math are literal content. Keep the picker out of unfinished
  // formulas too; a single-dollar delimiter cannot span lines.
  const mentions: { name: string; start: number }[] = [];
  let fence = '', inline = 0, math = '';
  for (const match of message.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)|(`+)|(\$+)|(\\[()[\]\\$])|(\r?\n)|\/([\p{L}\p{N}_-]{0,160})/gmu)) {
    const [, marker, suffix, ticks, dollars, escaped, newline, name] = match;
    if (marker) {
      if (!fence && !math) { fence = marker; inline = 0; }
      else if (marker[0] === fence[0] && marker.length >= fence.length && !suffix.trim()) fence = '';
      continue;
    }
    if (fence) continue;
    const start = match.index;
    if (newline) { if (math === '$' || math === '\\)') math = ''; continue; }
    if (ticks && !math) { inline = inline === ticks.length ? 0 : inline || ticks.length; continue; }
    if (inline) continue;
    if (dollars) {
      if (math === dollars && (dollars !== '$' || (/\S/u.test(message[start - 1] ?? '') && !/\d/u.test(message[start + 1] ?? '')))) math = '';
      else if (!math && (dollars === '$$' || (dollars === '$' && /\S/u.test(message[start + 1] ?? '')))) math = dollars;
      continue;
    }
    if (escaped) {
      if (escaped === math) math = '';
      else if (!math && (escaped === '\\(' || escaped === '\\[')) math = escaped === '\\(' ? '\\)' : '\\]';
      continue;
    }
    if (!math && name !== undefined && (name || includeEmpty) && capabilityAt(message, { name, start })) mentions.push({ name, start });
  }
  return mentions;
}

export function matchCapabilityMentions(mentions: ReturnType<typeof capabilityMentions>, catalog: Capability[], selected: CapabilitySelection[]): CapabilityTag[] {
  const unique = new Map<string, Capability | null>();
  for (const item of catalog) if (!reservedCapabilityName(item.name)) unique.set(item.name, unique.has(item.name) ? null : item);
  const found: CapabilityTag[] = [];
  for (const { name, start } of mentions) {
    if (found.length + selected.length >= 24) break;
    const match = unique.get(name);
    if (match && !selected.some(tag => tag.start === start)) {
      const { id, kind, label } = match;
      found.push({ id, kind, label, name, start });
    }
  }
  return found;
}
