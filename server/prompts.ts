import { readFileSync } from 'node:fs';

export type BuiltinPrompt = 'root-prompt' | 'note-polish' | 'connection-check' |
  'background-transformer' | 'review' | 'progress-checkpoint' | 'background-exit' | 'notify-agent-on-exit';

// Resolve against the installed release, never the chat working directory.
// The root keeps its complete file contents for the saved session bundle.
export function readPrompt(name: BuiltinPrompt): string {
  const content = readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  if (!content.trim()) throw new Error(`The ${name} prompt is empty.`);
  return content;
}

export function promptBody(name: BuiltinPrompt): string { return readPrompt(name).trimEnd(); }
