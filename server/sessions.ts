import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import {
  getAgentDir, SessionManager, SettingsManager, sessionEntryToContextMessages,
  type SessionEntry, type RpcSessionState,
} from '@earendil-works/pi-coding-agent';
import type { Message, Metadata, Preferences, SessionItem } from '../shared.ts';

export function expandPath(path: string, cwd = process.cwd()): string {
  return resolve(cwd, path === '~' ? homedir() : path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : path);
}

export function validatePreferences(input: unknown): Preferences {
  if (!input || typeof input !== 'object') throw new Error('Invalid sidebar preferences.');
  const p = input as Preferences;
  if (!Array.isArray(p.groups) || typeof p.sidebarCollapsed !== 'boolean' || typeof p.ungroupedCollapsed !== 'boolean' ||
      !p.sessionGroups || typeof p.sessionGroups !== 'object' || Array.isArray(p.sessionGroups)) throw new Error('Invalid sidebar preferences.');
  const ids = new Set<string>();
  const groups = p.groups.map(folder => {
    if (!folder || typeof folder.id !== 'string' || !folder.id || ids.has(folder.id) ||
        typeof folder.name !== 'string' || !folder.name.trim() || typeof folder.collapsed !== 'boolean') throw new Error('Invalid or duplicate folder.');
    ids.add(folder.id);
    return { id: folder.id, name: folder.name.trim(), collapsed: folder.collapsed };
  });
  const sessionGroups = Object.fromEntries(Object.entries(p.sessionGroups).map(([path, id]) => {
    if (!path || typeof id !== 'string' || !ids.has(id)) throw new Error('Unknown session folder.');
    return [path, id];
  }));
  return { groups, sessionGroups, sidebarCollapsed: p.sidebarCollapsed, ungroupedCollapsed: p.ungroupedCollapsed };
}

export class MetadataStore {
  private value: Metadata = {
    version: 1, groups: [], sessionGroups: {}, sidebarCollapsed: false, ungroupedCollapsed: false, sessionDirs: [],
  };
  private writes: Promise<unknown> = Promise.resolve();
  path: string;

  constructor(path: string) { this.path = path; }
  async load(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.path, 'utf8')) as Metadata;
      if (stored.version !== 1 || !Array.isArray(stored.sessionDirs) || stored.sessionDirs.some(p => typeof p !== 'string') ||
          (stored.lastSession !== undefined && typeof stored.lastSession !== 'string')) throw new Error('Unsupported UI metadata.');
      this.value = { ...validatePreferences(stored), version: 1, lastSession: stored.lastSession, sessionDirs: stored.sessionDirs };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${this.path}: ${String(error)}`);
    }
  }
  get(): Metadata { return structuredClone(this.value); }
  update(change: (value: Metadata) => Metadata): Promise<Metadata> {
    const operation = this.writes.then(async () => {
      const next = change(this.get());
      validatePreferences(next);
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, this.path);
      this.value = next;
      return this.get();
    });
    this.writes = operation.catch(() => {});
    return operation;
  }
}

export class Sessions {
  cwd: string;
  metadata: MetadataStore;
  private known = new Map<string, SessionItem>();
  private listing?: Promise<SessionItem[]>;
  private discoveryVersion = 0;
  constructor(cwd: string, metadata: MetadataStore) { this.cwd = cwd; this.metadata = metadata; }

  configuredDirectory(cwd: string): string | undefined {
    // Pi reads sessionDir even before project trust is granted.
    const setting = process.env.PI_CODING_AGENT_SESSION_DIR || SettingsManager.create(cwd, getAgentDir()).getSessionDir();
    return setting ? expandPath(setting, cwd) : undefined;
  }

  async rememberDirectory(cwd: string): Promise<void> {
    const directory = this.configuredDirectory(cwd);
    if (directory && !this.metadata.get().sessionDirs.includes(directory)) {
      await this.metadata.update(m => ({ ...m, sessionDirs: [...new Set([...m.sessionDirs, directory])] }));
    }
  }

  invalidate() { this.discoveryVersion++; }

  list(): Promise<SessionItem[]> {
    // Coalesce tabs/events without losing a session created/renamed during the scan.
    return this.listing ??= this.discoverLatest().finally(() => { this.listing = undefined; });
  }

  private async discoverLatest(): Promise<SessionItem[]> {
    let version: number, items: SessionItem[];
    do {
      version = this.discoveryVersion;
      items = await this.discover();
    } while (version !== this.discoveryVersion);
    return items;
  }

  private async discover(): Promise<SessionItem[]> {
    const native = await SessionManager.listAll();
    const directories = new Set(this.metadata.get().sessionDirs);
    for (const cwd of new Set([this.cwd, ...native.map(s => s.cwd).filter(Boolean)])) {
      const custom = this.configuredDirectory(cwd);
      if (custom) directories.add(custom);
    }
    const custom = await Promise.all([...directories].map(dir => SessionManager.listAll(dir)));
    const unique = new Map([...native, ...custom.flat()].map(s => [s.path, s]));
    const items = [...unique.values()].sort((a, b) => b.modified.getTime() - a.modified.getTime()).map(s => ({
      path: s.path, id: s.id, cwd: s.cwd, name: s.name, parentSessionPath: s.parentSessionPath,
      created: s.created.toISOString(), modified: s.modified.toISOString(), messageCount: s.messageCount,
      firstMessage: s.firstMessage.trimStart().slice(0, 200), // Sidebar preview, not conversation storage.
    }));
    this.known = new Map(items.map(item => [item.path, item]));
    return items;
  }

  async requireKnown(path: string): Promise<SessionItem> {
    // Resuming a discovered session must not re-read every other conversation first.
    const item = this.known.get(path) ?? (await this.list()).find(s => s.path === path);
    if (!item || !(await stat(path)).isFile()) throw new Error('Session no longer exists or is outside the discovered Pi session directories.');
    return item;
  }
}

// Let Pi traverse the active branch. Display raw history, including pre-compaction messages;
// context edits must not rewrite the human-visible transcript.
export function historyMessages(cwd: string, state: RpcSessionState, entries: SessionEntry[], leafId: string | null): Message[] {
  const manager = SessionManager.inMemory(cwd, undefined, [{
    type: 'session', version: 3, id: state.sessionId, cwd, timestamp: new Date().toISOString(),
  }, ...entries]);
  if (leafId === null) manager.resetLeaf();
  else manager.branch(leafId);
  return manager.getBranch().flatMap(sessionEntryToContextMessages);
}
