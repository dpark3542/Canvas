import { capabilitySelections } from '../capabilities.ts';
import { annotationHeader, type PromptAnnotation, type PromptImage } from '../shared.ts';

export const PROMPT_REQUEST_BYTES = 24 * 1024 * 1024;
export const IMAGE_BYTES = 8 * 1024 * 1024;
export const IMAGE_TOTAL_BYTES = 16 * 1024 * 1024;
export function promptImages(value: unknown): PromptImage[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 6) throw new Error('Attach at most 6 images.');
  let total = 0;
  return value.map(image => {
    if (!image || image.type !== 'image' || typeof image.data !== 'string' || !image.data.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data) || image.data.length % 4 !== 0 || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image.mimeType)) throw new Error('Invalid image attachment. Use PNG, JPEG, GIF or WebP.');
    const data = Buffer.from(image.data, 'base64');
    total += data.length;
    if (data.length > IMAGE_BYTES || total > IMAGE_TOTAL_BYTES) throw new Error('Images exceed the 8 MiB per-image or 16 MiB total limit.');
    const valid = image.mimeType === 'image/png' ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : image.mimeType === 'image/jpeg' ? data[0] === 255 && data[1] === 216 && data[2] === 255
      : image.mimeType === 'image/gif' ? /^GIF8[79]a$/.test(data.subarray(0, 6).toString('ascii'))
      : data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP';
    if (!valid || data.toString('base64') !== image.data) throw new Error('Image content does not match its format.');
    return { type: 'image', mimeType: image.mimeType, data: image.data };
  });
}
export function promptAnnotations(value: unknown): PromptAnnotation[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw new Error('Use at most 32 annotations per message.');
  return value.map(note => {
    if (!note || typeof note.quote !== 'string' || !note.quote.trim() || note.quote.length > 16_000 || typeof note.comment !== 'string' || !note.comment.trim() || note.comment.length > 8000 || typeof note.source !== 'string' || !note.source.trim() || note.source.length > 300) throw new Error('Invalid conversation annotation.');
    const anchor = note.anchor;
    if (anchor !== undefined && (!anchor || typeof anchor.sourceKey !== 'string' || !anchor.sourceKey || anchor.sourceKey.length > 1000 ||
      !Number.isSafeInteger(anchor.start) || anchor.start < 0 || !Number.isSafeInteger(anchor.end) || anchor.end - anchor.start !== note.quote.length ||
      (anchor.projection !== undefined && anchor.projection !== 'display-glyphs') ||
      typeof anchor.prefix !== 'string' || anchor.prefix.length > 48 || typeof anchor.suffix !== 'string' || anchor.suffix.length > 48)) throw new Error('Invalid annotation location.');
    return { quote: note.quote, comment: note.comment, source: note.source, ...(anchor ? { anchor: {
      sourceKey: anchor.sourceKey, start: anchor.start, end: anchor.end, prefix: anchor.prefix, suffix: anchor.suffix, ...(anchor.projection ? { projection: anchor.projection } : {}),
    } } : {}) };
  });
}
export function promptInput(value: Record<string, unknown>) {
  const notes = promptAnnotations(value.annotations);
  if (typeof value.message !== 'string') throw new Error('Missing message.');
  if (Buffer.byteLength(value.message) > 1024 * 1024) throw new Error('Message exceeds 1 MiB.');
  const images = promptImages(value.images);
  const capabilities = capabilitySelections(value.capabilities, value.message);
  if (!value.message.trim() && !notes.length && !images?.length) throw new Error('Missing message.');
  const streamingBehavior = value.streamingBehavior === 'steer' ? 'steer' as const : value.streamingBehavior === 'followUp' ? 'followUp' as const : undefined;
  return { type: 'prompt' as const, message: value.message.trim() ? value.message : '', ...(notes.length ? { annotations: notes } : {}), ...(images?.length ? { images } : {}), ...(capabilities.length ? { capabilities } : {}), ...(streamingBehavior ? { streamingBehavior } : {}) };
}

// Codex owns the persisted input. Decode only Canvas's dedicated trailing
// annotation section, preserving unrecognized text as ordinary message content.
export function splitAnnotatedPrompt(text: string): { message: string; annotations?: PromptAnnotation[] } {
  const header = annotationHeader + '\n\n';
  let from = text.length;
  for (let candidates = 0; from >= 0 && candidates < 32; candidates++) {
    const start = text.lastIndexOf(header, from);
    if (start < 0) break;
    from = start - 1;
    if (start && text.slice(start - 2, start) !== '\n\n') continue;
    const wire = text.slice(start + header.length);
    const message = start ? text.slice(0, start - 2) : '';
    try {
      if (wire.startsWith('[')) {
        const decoded = promptAnnotations(JSON.parse(wire));
        if (decoded.length && JSON.stringify(decoded, null, 2) === wire) return { message, annotations: decoded };
        continue;
      }
      // Existing Canvas messages used numbered lines with JSON-escaped quotes.
      const starts = [...wire.matchAll(/(?:^|\n\n)([1-9]\d*)\. ([^\n]+)\nQuoted text: ("(?:[^"\\\n]|\\.)*")\nMy comment: /g)];
      if (!starts.length || starts.length > 32 || starts[0].index !== 0 || starts.some((entry, i) => Number(entry[1]) !== i + 1)) continue;
      const decoded = promptAnnotations(starts.map((entry, i) => ({
        source: entry[2], quote: JSON.parse(entry[3]), comment: wire.slice(entry.index + entry[0].length, starts[i + 1]?.index),
      })));
      return { message, annotations: decoded };
    } catch { /* A lookalike or corrupt section is plain text. */ }
  }
  return { message: text };
}
