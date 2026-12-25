import { promptBody } from './prompts.ts';
import { BackgroundFailure } from './background.ts';
import { NOTE_LIMIT, normalizePolishedNote } from '../note-format.ts';

type RunBackground = (prompt: string, schema: object) => Promise<unknown>;
const noteSchema = {
  type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } },
};
export async function polishNote(run: RunBackground, text: string) {
  if (!text.trim() || text.length > NOTE_LIMIT) throw new Error('Invalid note text.');
  const prompt = promptBody('note-polish') + '\n\n';
  const result = normalizePolishedNote(await run(prompt + JSON.stringify({ note: text }), noteSchema), text);
  if (result === undefined) throw new BackgroundFailure('invalid-result', 'The formatter could not preserve the note as written.');
  return result;
}
