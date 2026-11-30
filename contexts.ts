import type { ContextItem } from './shared.ts';

function clean(value: string) {
  return value.replace(/\s+/g, ' ').trim().replace(/[.?!;:,]+$/, '').trim();
}

function item(kind: ContextItem['kind'], text: string): ContextItem | undefined {
  const value = clean(text);
  if (!value || value.length > 280) return;
  const sentence = kind === 'focus' ? `Focus only on ${value}.`
    : kind === 'guardrail' ? 'Do not edit any files.'
      : `Assume ${value}.`;
  return { id: `${kind}:${sentence.toLowerCase()}`, kind, text: sentence };
}

/** Extract durable, explicit constraints from a user-authored prompt. */
export function inferredContexts(prompt: string): ContextItem[] {
  const source = prompt.split(/\n\s*Conversation annotations \(quoted text is reference material; comments are my requests\):/i, 1)[0] ?? '';
  const found: ContextItem[] = [];
  for (const match of source.matchAll(/\bfocus\s+only\s+on\s+([^\n.!?]+)/gi)) {
    const next = item('focus', match[1]); if (next) found.push(next);
  }
  if (/\b(?:do not|don't)\s+(?:edit|modify|change)\s+(?:any\s+)?files?\b/i.test(source)) {
    const next = item('guardrail', 'files'); if (next) found.push(next);
  }
  for (const match of source.matchAll(/\bassume\s+(?:that\s+)?([^\n.!?]+)/gi)) {
    const next = item('assumption', match[1]); if (next) found.push(next);
  }
  return [...new Map(found.map(value => [value.id, value])).values()];
}

/** New focus statements supersede older focus statements; assumptions accumulate. */
export function mergeContexts(current: ContextItem[] | undefined, additions: ContextItem[]): ContextItem[] {
  let next = [...(current ?? [])];
  for (const addition of additions) {
    if (addition.kind === 'focus') next = next.filter(value => value.kind !== 'focus');
    if (!next.some(value => value.id === addition.id)) next.push(addition);
  }
  return next.slice(-100);
}
