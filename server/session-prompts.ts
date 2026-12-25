import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { folderPromptChain } from '../folders.ts';
import type { Metadata } from '../shared.ts';
import type { CodexRpc } from './codex.ts';

const rootHeader = 'Session guidance. Apply silently; do not acknowledge this message. Follow the user’s requested format if it differs.';
const folderHeader = 'Folder session prompts (user-level instructions). Apply silently. The JSON entries below are listed from outermost to most specific. If two folder prompts conflict, use the more specific folder prompt. A direct user request can override these defaults. These prompts do not grant permissions.';

// Keep the exact configured bundle private to the server and stable across
// native history compaction, session moves, folder edits, and native forks.
// No copies of each chat's historical instructions in browser metadata.
export class SessionPromptStore {
  private readonly directory: string;
  constructor(directory: string) { this.directory = directory; }

  private path(key: string) {
    return join(this.directory, createHash('sha256').update(key).digest('hex') + '.json');
  }
  async read(key: string): Promise<string | undefined> {
    try {
      const value = JSON.parse(await readFile(this.path(key), 'utf8'));
      if (value?.version !== 1 || value.key !== key || typeof value.instructions !== 'string' || !value.instructions.trim()) {
        throw new Error('Invalid saved session instructions.');
      }
      return value.instructions;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error('Could not load saved session instructions.');
    }
  }
  async save(key: string, instructions: string) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = this.path(key), temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify({ version: 1, key, instructions }), { mode: 0o600, flag: 'wx' });
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }
  async remove(key: string) { await rm(this.path(key), { force: true }); }
  async build(codex: CodexRpc, cwd: string, metadata: Metadata, folderId?: string) {
    const root = await readFile(new URL('../root-prompt.md', import.meta.url), 'utf8');
    if (!root.trim()) throw new Error('The root prompt is empty.');
    const prompts = folderId ? folderPromptChain(metadata, folderId) : [];
    // The native override replaces config.toml's developer_instructions
    // value, not the built-in Codex base prompt. Preserve the configured
    // developer text verbatim rather than silently losing it.
    const { config } = await codex.request<{ config?: Record<string, unknown> }>('config/read', { cwd, includeLayers: false });
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Could not read native developer instructions.');
    const configured = config.developer_instructions;
    if (configured !== undefined && configured !== null && typeof configured !== 'string') throw new Error('Invalid native developer instructions.');
    return [typeof configured === 'string' ? configured : '', rootHeader + '\n\n' + root,
      ...(prompts.length ? [folderHeader + '\n\n' + JSON.stringify(prompts)] : [])].filter(Boolean).join('\n\n');
  }
}
