import { capabilitySelections, type CapabilitySelection } from '../capabilities.ts';
import type { PromptImage } from '../shared.ts';
import type { Annotation } from './annotations.ts';
export type DraftImage = PromptImage & { id: string; name: string };
export type Draft = { text: string; images: DraftImage[]; annotations: Annotation[]; capabilities?: CapabilitySelection[] };
export const emptyDraft = (): Draft => ({ text: '', images: [], annotations: [] });
function readSavedDraft(raw: string | null): Draft {
  try {
    const value = JSON.parse(raw || 'null');
    if (!value || typeof value.text !== 'string' || value.text.length > 1024 * 1024 || !Array.isArray(value.annotations) || value.annotations.length > 32) return emptyDraft();
    const annotations: Annotation[] = value.annotations.filter((a: Annotation) => a && typeof a.id === 'string' && typeof a.sourceKey === 'string' && a.sourceKey.length < 1000 && typeof a.source === 'string' && a.source.length <= 300 && typeof a.quote === 'string' && a.quote.length > 0 && a.quote.length <= 16_000 && typeof a.comment === 'string' && a.comment.length <= 8000 && typeof a.prefix === 'string' && typeof a.suffix === 'string' && Number.isSafeInteger(a.start) && Number.isSafeInteger(a.end) && a.start >= 0 && a.end >= a.start);
    return { text: value.text, annotations, images: [], capabilities: capabilitySelections(value.capabilities, value.text) };
  } catch { return emptyDraft(); }
}
export function loadDraft(key: string): Draft {
  try { return readSavedDraft(localStorage.getItem(`canvas.draft.${key}`)); }
  catch { return emptyDraft(); }
}
export function getDraft(cache: Record<string, Draft>, key: string): Draft { return Object.hasOwn(cache, key) ? cache[key] : loadDraft(key); }
export function saveDraft(key: string, draft: Draft) {
  try {
    if (!draft.text && !draft.annotations.length) localStorage.removeItem(`canvas.draft.${key}`);
    else localStorage.setItem(`canvas.draft.${key}`, JSON.stringify({ text: draft.text, annotations: draft.annotations, capabilities: draft.capabilities }));
  } catch { /* A full/disabled browser store must not prevent sending. */ }
}
// A submitted draft is held outside the editable composer until its
// admission is known. Persist text/annotations separately so a reload cannot
// quietly turn an unresolved attempt into a new send. Images (as with ordinary
// drafts) remain in memory until the attempt settles.
const pendingKey = (key: string) => `canvas.send.pending.${key}`;
export function loadPendingDraft(key: string): Draft | undefined {
  try {
    const raw = localStorage.getItem(pendingKey(key));
    return raw === null ? undefined : readSavedDraft(raw);
  } catch { return undefined; }
}
export function savePendingDraft(key: string, draft?: Draft) {
  try {
    if (draft) localStorage.setItem(pendingKey(key), JSON.stringify({ text: draft.text, annotations: draft.annotations, capabilities: draft.capabilities }));
    else localStorage.removeItem(pendingKey(key));
  } catch { /* Storage is optional; the live attempt still holds the draft. */ }
}

// Admission failure must preserve the old submission and any edits made
// while it was pending. Shift capability offsets with their own text, not by
// guessing at repeated substrings in the merged message.
export function mergeDrafts(first: Draft, second: Draft): Draft {
  const separator = first.text && second.text ? '\n\n' : '';
  const shift = first.text.length + separator.length;
  const text = first.text + separator + second.text;
  const capabilities = [
    ...(first.capabilities ?? []),
    ...(second.capabilities ?? []).map(item => ({ ...item, start: item.start + shift,
      ...(item.argumentEnd === undefined ? {} : { argumentEnd: item.argumentEnd + shift }) })),
  ];
  const appendUnique = <T extends { id: string }>(a: T[], b: T[]) => [...a, ...b.filter(item => !a.some(existing => existing.id === item.id))];
  return { text, capabilities: capabilities.length ? capabilities : undefined,
    images: appendUnique(first.images, second.images), annotations: appendUnique(first.annotations, second.annotations) };
}
export async function readImages(files: File[], existing: DraftImage[]): Promise<DraftImage[]> {
  if (files.length + existing.length > 6) throw new Error('Attach at most 6 images.');
  let total = existing.reduce((size, image) => size + image.data.length * .75, 0);
  for (const file of files) {
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) throw new Error('Use PNG, JPEG, GIF or WebP images.');
    if (file.size > 8 * 1024 * 1024 || (total += file.size) > 16 * 1024 * 1024) throw new Error('Images exceed the 8 MiB per-image or 16 MiB total limit.');
  }
  return Promise.all(files.map(file => new Promise<DraftImage>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done({ id: crypto.randomUUID(), name: file.name || 'Pasted image', type: 'image', mimeType: file.type, data: String(reader.result).split(',')[1] });
    reader.onerror = () => fail(new Error('Could not read the image.'));
    reader.readAsDataURL(file);
  })));
}
