export const NOTE_LIMIT = 16_000;
export type NotePolishFailure = 'canvas-auth' | 'codex-auth' | 'timed-out' | 'invalid-result' | 'unavailable';
export function isNotePolishFailure(value: unknown): value is NotePolishFailure {
  return value === 'canvas-auth' || value === 'codex-auth' || value === 'timed-out' || value === 'invalid-result' || value === 'unavailable';
}

const protectedSpans = (text: string) => text.match(/^\s{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\s{0,3}\1[ \t]*$|$(?![\s\S]))|(`+)[^\n]*?\2|\$\$[\s\S]*?\$\$|\$[^\n$]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/gm) ?? [];
const jsonFence = /^\s*(?:\x60{3}|~{3})json[ \t]*\r?\n([\s\S]*?)\r?\n(?:\x60{3}|~{3})\s*$/i;
const looksLikeObject = /^\{\s*["“]/;
const lineEscape = /\\+r\\+n|\\+n/g;

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function envelope(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const [key, ...rest] = Object.keys(value);
  if (rest.length || !['text', 'note', 'notes'].includes(key)) return;
  return (value as Record<string, unknown>)[key];
}

function jsonDocument(value: string) {
  const trimmed = value.trim();
  const fenced = trimmed.match(jsonFence)?.[1];
  if (fenced !== undefined || looksLikeObject.test(trimmed)) return true;
  if (!/^[\[{]/.test(trimmed)) return false;
  const parsed = parseJson(trimmed);
  return parsed !== null && typeof parsed === 'object';
}

// The output schema constrains the outer JSON, not strings inside it. Never
// persist a second envelope or ambiguous escape sequence as polished Markdown.
export function normalizePolishedNote(value: unknown, original: string): string | undefined {
  if (jsonDocument(original)) return original; // A note may intentionally contain JSON.
  for (let depth = 0; depth < 4; depth++) {
    if (typeof value !== 'string') {
      value = envelope(value);
      continue;
    }
    if (value.length > NOTE_LIMIT * 4) return;
    const trimmed = value.trim();
    const fenced = trimmed.match(jsonFence)?.[1];
    const decoded = parseJson(fenced ?? trimmed);
    if (fenced !== undefined || jsonDocument(trimmed)) {
      value = envelope(decoded);
      continue;
    }
    if (typeof decoded === 'string' && jsonDocument(decoded)) {
      value = decoded;
      continue;
    }
    let text = value;
    const sourceEscapes = original.match(lineEscape) ?? [];
    const outputEscapes = text.match(lineEscape) ?? [];
    if (outputEscapes.length && !sourceEscapes.length) {
      // Decode only an entirely escaped layout whose line count agrees with
      // the original note. Otherwise leave the original intact.
      if (/[\r\n]/.test(text) || outputEscapes.length !== (original.match(/\r\n|[\r\n]/g) ?? []).length) return;
      text = text.replace(lineEscape, '\n');
    } else if (JSON.stringify(outputEscapes) !== JSON.stringify(sourceEscapes)) return;
    if (!text.trim() || text.length > NOTE_LIMIT ||
        JSON.stringify(protectedSpans(text)) !== JSON.stringify(protectedSpans(original))) return;
    return text;
  }
}
