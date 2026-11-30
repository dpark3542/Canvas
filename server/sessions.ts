import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import {
  getAgentDir, SessionManager, SettingsManager, sessionEntryToContextMessages,
  type SessionEntry,
} from '@earendil-works/pi-coding-agent';
import type { Bookmark, ContextItem, Folder, Message, Metadata, Preferences, SessionItem } from '../shared.ts';
import { UNSORTED, unsortedFolder } from '../folders.ts';

export function expandPath(path: string, cwd = process.cwd()): string {
  const homeRelative = path.startsWith('~/') || (process.platform === 'win32' && path.startsWith('~\\'));
  return resolve(cwd, path === '~' ? homedir() : homeRelative ? resolve(homedir(), path.slice(2)) : path);
}

async function replaceMetadataFile(temporary: string, target: string) {
  // Antivirus and indexers can hold a just-replaced file briefly on Windows.
  for (let attempt = 0; ; attempt++) {
    try { await rename(temporary, target); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || !['EACCES', 'EBUSY', 'EPERM'].includes(code ?? '') || attempt === 4) throw error;
      await new Promise<void>(done => setTimeout(done, 25 * 2 ** attempt));
    }
  }
}

export function validatePreferences(input: unknown): Preferences {
  if (!input || typeof input !== 'object') throw new Error('Invalid sidebar preferences.');
  const p = input as Preferences;
  if (!Array.isArray(p.groups) || typeof p.sidebarCollapsed !== 'boolean' || typeof p.ungroupedCollapsed !== 'boolean' ||
      !p.sessionGroups || typeof p.sessionGroups !== 'object' || Array.isArray(p.sessionGroups)) throw new Error('Invalid sidebar preferences.');
  if (p.sidebarWidth !== undefined && (!Number.isFinite(p.sidebarWidth) || p.sidebarWidth < 220 || p.sidebarWidth > 480)) throw new Error('Invalid sidebar width.');
  const ids = new Set<string>();
  if (p.groups.length > 500) throw new Error('Too many folders.');
  const groups: Folder[] = p.groups.map(folder => {
    if (!folder || typeof folder.id !== 'string' || !folder.id || ids.has(folder.id) ||
        typeof folder.name !== 'string' || !folder.name.trim() || folder.name.length > 200 || typeof folder.collapsed !== 'boolean' ||
        (folder.parentId !== undefined && (typeof folder.parentId !== 'string' || !folder.parentId))) throw new Error('Invalid or duplicate folder.');
    ids.add(folder.id);
    return { id: folder.id, name: folder.name.trim(), collapsed: folder.collapsed, ...(folder.parentId ? { parentId: folder.parentId } : {}) };
  });
  if (!ids.has(UNSORTED)) { groups.push(unsortedFolder(p.ungroupedCollapsed)); ids.add(UNSORTED); }
  const byId = new Map(groups.map(f => [f.id, f]));
  for (const folder of groups) {
    const seen = new Set([folder.id]);
    let parent = folder.parentId;
    while (parent) {
      if (!byId.has(parent) || seen.has(parent) || seen.size > 32) throw new Error('Invalid folder hierarchy.');
      seen.add(parent); parent = byId.get(parent)!.parentId;
    }
  }
  const sessionGroups = Object.fromEntries(Object.entries(p.sessionGroups).map(([path, id]) => {
    if (!path || typeof id !== 'string' || !ids.has(id)) throw new Error('Unknown session folder.');
    return [path, id];
  }));
  return { groups, sessionGroups, sidebarCollapsed: p.sidebarCollapsed, ...(p.sidebarWidth !== undefined ? { sidebarWidth: p.sidebarWidth } : {}), ungroupedCollapsed: byId.get(UNSORTED)!.collapsed };
}

export function validateSessionContexts(value: unknown): Record<string, ContextItem[]> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session contexts.');
  const result: Record<string, ContextItem[]> = {};
  let count = 0;
  for (const [path, entries] of Object.entries(value)) {
    if (!path || !Array.isArray(entries) || entries.length > 100) throw new Error('Invalid session contexts.');
    result[path] = entries.map(entry => {
      if (!entry || typeof entry !== 'object') throw new Error('Invalid session context.');
      const item = entry as ContextItem;
      if (typeof item.id !== 'string' || !item.id || item.id.length > 600 || !['focus', 'guardrail', 'assumption'].includes(item.kind) ||
          typeof item.text !== 'string' || !item.text.trim() || item.text.length > 320) throw new Error('Invalid session context.');
      return { id: item.id, kind: item.kind, text: item.text.trim() };
    });
    count += result[path].length;
    if (count > 5_000) throw new Error('Too many session contexts.');
  }
  return result;
}
export function validateSessionBookmarks(value: unknown): Record<string, Bookmark[]> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session bookmarks.');
  const result: Record<string, Bookmark[]> = {};
  let count = 0;
  for (const [path, entries] of Object.entries(value)) {
    if (!path || !Array.isArray(entries) || entries.length > 500) throw new Error('Invalid session bookmarks.');
    result[path] = entries.map(entry => {
      if (!entry || typeof entry !== 'object') throw new Error('Invalid session bookmark.');
      const bookmark = entry as Bookmark;
      if (typeof bookmark.id !== 'string' || !bookmark.id || bookmark.id.length > 800 || typeof bookmark.source !== 'string' || !bookmark.source || bookmark.source.length > 800 ||
          !['code', 'diagram'].includes(bookmark.kind) || typeof bookmark.label !== 'string' || !bookmark.label.trim() || bookmark.label.length > 300 ||
          !Number.isSafeInteger(bookmark.updated) || bookmark.updated < 0) throw new Error('Invalid session bookmark.');
      return { id: bookmark.id, source: bookmark.source, kind: bookmark.kind, label: bookmark.label.trim(), updated: bookmark.updated };
    });
    count += result[path].length;
    if (count > 10_000) throw new Error('Too many session bookmarks.');
  }
  return result;
}

export class MetadataStore {
  private value: Metadata = {
    version: 1, groups: [unsortedFolder()], sessionGroups: {}, sidebarCollapsed: false, ungroupedCollapsed: false, sessionDirs: [], sessionActivity: {}, sessionContexts: {}, sessionBookmarks: {},
  };
  private writes: Promise<unknown> = Promise.resolve();
  path: string;

  constructor(path: string) { this.path = path; }
  async load(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.path, 'utf8')) as Metadata;
      if (stored.version !== 1 || !Array.isArray(stored.sessionDirs) || stored.sessionDirs.some(p => typeof p !== 'string') ||
          (stored.lastSession !== undefined && typeof stored.lastSession !== 'string')) throw new Error('Unsupported UI metadata.');
      const activity = stored.sessionActivity ?? {};
      if (!activity || typeof activity !== 'object' || Array.isArray(activity) || Object.values(activity).some(a => !a || !Number.isSafeInteger(a.completed) || !Number.isSafeInteger(a.read) || a.read < 0 || a.completed < 0)) throw new Error('Invalid session activity.');
      this.value = { ...validatePreferences(stored), version: 1, lastSession: stored.lastSession, sessionDirs: stored.sessionDirs, sessionActivity: activity,
        sessionContexts: validateSessionContexts(stored.sessionContexts), sessionBookmarks: validateSessionBookmarks(stored.sessionBookmarks) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${this.path}: ${String(error)}`);
    }
  }
  get(): Metadata { return structuredClone(this.value); }
  async flush() { await this.writes; }
  update(change: (value: Metadata) => Metadata): Promise<Metadata> {
    const operation = this.writes.then(async () => {
      const changed = change(this.get());
      const next = { ...changed, ...validatePreferences(changed),
        sessionContexts: validateSessionContexts(changed.sessionContexts), sessionBookmarks: validateSessionBookmarks(changed.sessionBookmarks) };
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      let replaced = false;
      try {
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
        await replaceMetadataFile(temporary, this.path);
        replaced = true;
        this.value = next;
        return this.get();
      } finally {
        if (!replaced) await rm(temporary, { force: true }).catch(() => {});
      }
    });
    this.writes = operation.catch(() => {});
    return operation;
  }
}

export const SESSION_PAGE_SIZE = 40;
export class Sessions {
  cwd: string;
  metadata: MetadataStore;
  private known = new Map<string, SessionItem>();
  private items: SessionItem[] = [];
  private listing?: Promise<SessionItem[]>;
  private discoveryVersion = 0;
  private hasCompletedDiscovery = false;
  private listeners = new Set<(items: SessionItem[]) => void>();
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

  /** The immediately available, recent-first part of discovery. */
  cached(): SessionItem[] { return [...this.items]; }
  watch(listener: (items: SessionItem[]) => void) {
    this.listeners.add(listener);
    listener(this.cached());
    return () => this.listeners.delete(listener);
  }
  discoverInBackground(): void {
    void this.list().catch(() => { /* A later request retries discovery. */ });
  }
  private publish(items: SessionItem[], complete = false) {
    this.items = items;
    if (complete) { this.known = new Map(items.map(item => [item.path, item])); this.hasCompletedDiscovery = true; }
    else for (const item of items) this.known.set(item.path, item);
    for (const listener of this.listeners) listener(this.cached());
  }

  list(): Promise<SessionItem[]> {
    // Coalesce tabs/events without losing a session created/renamed during the scan.
    return this.listing ??= this.discoverLatest().finally(() => { this.listing = undefined; });
  }

  private async discoverLatest(): Promise<SessionItem[]> {
    let version: number, items: SessionItem[];
    do {
      version = this.discoveryVersion;
      items = await this.discover(value => {
        // Keep an already complete sidebar stable during later refreshes. The
        // staged page is for cold bootstrap, not a reason to hide known rows.
        if (version === this.discoveryVersion && !this.hasCompletedDiscovery) this.publish(value);
      });
    } while (version !== this.discoveryVersion);
    this.publish(items, true);
    return items;
  }

  private async discover(onPage: (items: SessionItem[]) => void): Promise<SessionItem[]> {
    const unique = new Map<string, Awaited<ReturnType<typeof SessionManager.listAll>>[number]>();
    const toItems = () => [...unique.values()].sort((a, b) => b.modified.getTime() - a.modified.getTime()).map(s => ({
      path: s.path, id: s.id, cwd: s.cwd, name: s.name, parentSessionPath: s.parentSessionPath,
      created: s.created.toISOString(), modified: s.modified.toISOString(), messageCount: s.messageCount,
      firstMessage: s.firstMessage.trimStart().slice(0, 200), // Sidebar preview, not conversation storage.
    }));
    const merge = (entries: readonly Awaited<ReturnType<typeof SessionManager.listAll>>[number][]) => {
      for (const entry of entries) unique.set(entry.path, entry);
      // Pi visits candidates by mtime. While the remaining transcript tree is
      // still being read, expose only a recent page; discoverLatest publishes
      // the complete sorted list once the background scan finishes.
      const recent = toItems();
      for (const item of recent) this.known.set(item.path, item);
      onPage(recent.slice(0, SESSION_PAGE_SIZE));
    };
    const native = await SessionManager.listAll((_loaded, _total, partial) => { if (partial) merge(partial); });
    merge(native);
    const directories = new Set(this.metadata.get().sessionDirs);
    for (const cwd of new Set([this.cwd, ...native.map(s => s.cwd).filter(Boolean)])) {
      const custom = this.configuredDirectory(cwd);
      if (custom) directories.add(custom);
    }
    await Promise.all([...directories].map(async directory => {
      const listed = await SessionManager.listAll(directory, (_loaded, _total, partial) => { if (partial) merge(partial); });
      merge(listed);
    }));
    return toItems();
  }

  async requireKnown(path: string): Promise<SessionItem> {
    // A native CLI can create a session between cache publications. First use
    // the cache, then one coalesced scan, then explicitly rescan if that scan
    // began before the path was created.
    let item = this.known.get(path) ?? (await this.list()).find(s => s.path === path);
    if (!item && existsSync(path)) {
      this.invalidate();
      item = (await this.list()).find(s => s.path === path);
    }
    if (!item || !(await stat(path)).isFile()) throw new Error('Session no longer exists or is outside the discovered Pi session directories.');
    return item;
  }
}

// Let Pi traverse the active branch. Display raw history, including pre-compaction messages;
// context edits must not rewrite the human-visible transcript.
export function historyMessages(cwd: string, state: { sessionId: string }, entries: SessionEntry[], leafId: string | null): Message[] {
  const manager = SessionManager.inMemory(cwd, undefined, [{
    type: 'session', version: 3, id: state.sessionId, cwd, timestamp: new Date().toISOString(),
  }, ...entries]);
  if (leafId === null) manager.resetLeaf();
  else manager.branch(leafId);
  const branch = manager.getBranch();
  const edited = new Set(branch.flatMap(entry => entry.type === 'custom' && entry.customType === 'canvas.rewrite' && entry.data && typeof entry.data === 'object' && 'replacementId' in entry.data ? [String(entry.data.replacementId)] : []));
  return branch.flatMap(entry => sessionEntryToContextMessages(entry).map(message => ({ ...message, entryId: entry.id, ...(edited.has(entry.id) ? { edited: true } : {}) })));
}
