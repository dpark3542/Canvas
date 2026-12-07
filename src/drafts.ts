import { capabilitySelections, type CapabilitySelection } from '../capabilities.ts';
import type { PromptImage } from '../shared.ts';
import type { Annotation } from './annotations.ts';
export type DraftImage = PromptImage & { id: string; name: string };
export type Draft = { text: string; images: DraftImage[]; annotations: Annotation[]; capabilities?: CapabilitySelection[] };
export const emptyDraft = (): Draft => ({ text: '', images: [], annotations: [] });
export function loadDraft(key: string): Draft {
  try {
    const value = JSON.parse(localStorage.getItem(`canvas.draft.${key}`) || 'null');
    if (!value || typeof value.text !== 'string' || value.text.length > 1024 * 1024 || !Array.isArray(value.annotations) || value.annotations.length > 32) return emptyDraft();
    const annotations: Annotation[] = value.annotations.filter((a: Annotation) => a && typeof a.id === 'string' && typeof a.sourceKey === 'string' && a.sourceKey.length < 1000 && typeof a.source === 'string' && a.source.length <= 300 && typeof a.quote === 'string' && a.quote.length > 0 && a.quote.length <= 16_000 && typeof a.comment === 'string' && a.comment.length <= 8000 && typeof a.prefix === 'string' && typeof a.suffix === 'string' && Number.isSafeInteger(a.start) && Number.isSafeInteger(a.end) && a.start >= 0 && a.end >= a.start);
    return { text: value.text, annotations, images: [], capabilities: capabilitySelections(value.capabilities, value.text) };
  } catch { return emptyDraft(); }
}
export function getDraft(cache: Record<string, Draft>, key: string): Draft { return Object.hasOwn(cache, key) ? cache[key] : loadDraft(key); }
export function saveDraft(key: string, draft: Draft) {
  try {
    if (!draft.text && !draft.annotations.length) localStorage.removeItem(`canvas.draft.${key}`);
    else localStorage.setItem(`canvas.draft.${key}`, JSON.stringify({ text: draft.text, annotations: draft.annotations, capabilities: draft.capabilities }));
  } catch { /* A full/disabled browser store must not prevent sending. */ }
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
