import { eligibleContext } from '../contexts.ts';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { sidebarSizes, type Bookmark, type ContextItem, type Folder, type Metadata, type Preferences, type SessionItem } from '../shared.ts';
import { folderPromptLimit, UNSORTED, unsortedFolder } from '../folders.ts';
import type { CodexRpc } from './codex.ts';

function isHomeRelative(path: string) {
  return path.startsWith('~/') || (process.platform === 'win32' && path.startsWith('~\\'));
}

export function expandPath(path: string, cwd = process.cwd(), home = homedir()): string {
  return resolve(cwd, path === '~' ? home : isHomeRelative(path) ? resolve(home, path.slice(2)) : path);
}

export async function workingDirectory(value: string, home = homedir()): Promise<string> {
  if (value.includes('\0') || (!isAbsolute(value) && value !== '~' && !isHomeRelative(value))) {
    throw new Error('Enter an absolute working directory.');
  }
  try {
    const cwd = await realpath(expandPath(value, process.cwd(), home));
    if ((await stat(cwd)).isDirectory()) return cwd;
  } catch { /* Report only the actionable error, not internal paths. */ }
  throw new Error('Working directory does not exist or is not a directory.');
}

export function folderDirectory(preferences: Preferences, path: string, home: string) {
  // Existing native chats that Canvas has never organized keep their original
  // working directory. Explicitly moving to Unsorted binds the chat to home.
  const id = Object.hasOwn(preferences.sessionGroups, path) ? preferences.sessionGroups[path] : undefined;
  return id === undefined ? undefined : preferences.groups.find(folder => folder.id === id)?.cwd ?? home;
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
  if (p.sidebarWidth !== undefined && (!Number.isFinite(p.sidebarWidth) || p.sidebarWidth < sidebarSizes.min || p.sidebarWidth > sidebarSizes.max)) throw new Error('Invalid sidebar width.');
  if (p.contextEnabled !== undefined && typeof p.contextEnabled !== 'boolean') throw new Error('Invalid Context setting.');
  if (p.notePolishEnabled !== undefined && typeof p.notePolishEnabled !== 'boolean') throw new Error('Invalid Notes setting.');
  if (p.autoUpdateEnabled !== undefined && typeof p.autoUpdateEnabled !== 'boolean') throw new Error('Invalid auto-update setting.');
  if (p.autoShutdownEnabled !== undefined && typeof p.autoShutdownEnabled !== 'boolean') throw new Error('Invalid auto-shutdown setting.');
  const ids = new Set<string>();
  if (p.groups.length > 500) throw new Error('Too many folders.');
  const groups: Folder[] = p.groups.map(folder => {
    if (!folder || typeof folder.id !== 'string' || !folder.id || ids.has(folder.id) ||
        typeof folder.name !== 'string' || !folder.name.trim() || folder.name.length > 200 || typeof folder.collapsed !== 'boolean' ||
        (folder.parentId !== undefined && (typeof folder.parentId !== 'string' || !folder.parentId)) ||
        (folder.cwd !== undefined && (folder.id === UNSORTED || typeof folder.cwd !== 'string' || !folder.cwd.trim() || folder.cwd.length > 4096))) throw new Error('Invalid or duplicate folder.');
    ids.add(folder.id);
    return { id: folder.id, name: folder.name.trim(), collapsed: folder.collapsed, ...(folder.parentId ? { parentId: folder.parentId } : {}), ...(folder.cwd ? { cwd: folder.cwd } : {}) };
  });
  if (!ids.has(UNSORTED)) { groups.push(unsortedFolder(p.ungroupedCollapsed)); ids.add(UNSORTED); }
  const byId = new Map(groups.map(folder => [folder.id, folder]));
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
  if (p.sessionOrder !== undefined && (!Array.isArray(p.sessionOrder) || p.sessionOrder.length > 5_000 ||
      p.sessionOrder.some(path => typeof path !== 'string' || !path || path.length > 256))) throw new Error('Invalid chat order.');
  return { groups, sessionGroups, ...(p.sessionOrder !== undefined ? { sessionOrder: [...new Set(p.sessionOrder)] } : {}), ...(p.contextEnabled !== undefined ? { contextEnabled: p.contextEnabled } : {}), ...(p.notePolishEnabled !== undefined ? { notePolishEnabled: p.notePolishEnabled } : {}), ...(p.autoUpdateEnabled !== undefined ? { autoUpdateEnabled: p.autoUpdateEnabled } : {}), ...(p.autoShutdownEnabled !== undefined ? { autoShutdownEnabled: p.autoShutdownEnabled } : {}), sidebarCollapsed: p.sidebarCollapsed, ...(p.sidebarWidth !== undefined ? { sidebarWidth: p.sidebarWidth } : {}), ungroupedCollapsed: byId.get(UNSORTED)!.collapsed };
}

// This width is persisted independently from the full sidebar preference form.
export function validateRightPaneWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < sidebarSizes.min || value > sidebarSizes.max) throw new Error('Invalid Details sidebar width.');
  return value;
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
    result[path] = result[path].filter(eligibleContext);
    count += entries.length;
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
      const bookmark = entry as { id: unknown; source: unknown; kind: unknown; label: unknown; updated: unknown };
      const updated = bookmark.updated;
      if (typeof bookmark.id !== 'string' || !bookmark.id || bookmark.id.length > 800 || typeof bookmark.source !== 'string' || !bookmark.source || bookmark.source.length > 800 ||
          (bookmark.kind !== 'code' && bookmark.kind !== 'diagram' && bookmark.kind !== 'image' && bookmark.kind !== 'table') || typeof bookmark.label !== 'string' || !bookmark.label.trim() || bookmark.label.length > 300 ||
          typeof updated !== 'number' || !Number.isSafeInteger(updated) || updated < 0) throw new Error('Invalid session bookmark.');
      return { id: bookmark.id, source: bookmark.source, kind: bookmark.kind, label: bookmark.label.trim(), updated };
    });
    count += result[path].length;
    if (count > 10_000) throw new Error('Too many session bookmarks.');
  }
  return result;
}

// Each edit has one stable Canvas key and an ordered set of native versions.
function validateSessionVersions(value: unknown): Record<string, string[]> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid conversation versions.');
  const seen = new Set<string>();
  return Object.fromEntries(Object.entries(value).map(([key, versions]) => {
    if (!Array.isArray(versions) || versions.length < 2 || versions[0] !== key) throw new Error('Invalid conversation version chain.');
    for (const id of versions) {
      if (typeof id !== 'string' || !id || id.length > 256 || seen.has(id)) throw new Error('Invalid conversation version id.');
      seen.add(id);
    }
    return [key, [...versions]];
  }));
}

export function validateFolderPrompt(value: unknown) {
  if (typeof value !== 'string' || value.length > folderPromptLimit) throw new Error('Invalid session start prompt.');
  return value.trim();
}

function validateFolderPrompts(value: unknown, groups: Folder[]): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid folder start prompts.');
  const ids = new Set(groups.map(folder => folder.id));
  return Object.fromEntries(Object.entries(value).flatMap(([id, input]) => {
    if (!ids.has(id)) return [];
    const prompt = validateFolderPrompt(input);
    return prompt ? [[id, prompt]] : [];
  }));
}

function validateSessionIds(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id || id.length > 256)) throw new Error(`Invalid ${label}.`);
  return [...new Set(value)];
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
      if (stored.version !== 1 || !Array.isArray(stored.sessionDirs) || stored.sessionDirs.some(path => typeof path !== 'string') ||
          (stored.lastSession !== undefined && typeof stored.lastSession !== 'string')) throw new Error('Unsupported UI metadata.');
      const activity = stored.sessionActivity ?? {};
      if (!activity || typeof activity !== 'object' || Array.isArray(activity) || Object.values(activity).some(value => !value || !Number.isSafeInteger(value.completed) || !Number.isSafeInteger(value.read) || value.read < 0 || value.completed < 0)) throw new Error('Invalid session activity.');
      const preferences = validatePreferences(stored);
      this.value = { ...preferences, version: 1, lastSession: stored.lastSession, sessionDirs: stored.sessionDirs, sessionActivity: activity,
        sessionContexts: validateSessionContexts(stored.sessionContexts), sessionBookmarks: validateSessionBookmarks(stored.sessionBookmarks), sessionVersions: validateSessionVersions(stored.sessionVersions), archivedSessions: validateSessionIds(stored.archivedSessions, 'archived conversations'),
        outputGuideSessions: validateSessionIds(stored.outputGuideSessions, 'output guide delivery records'),
        folderPrompts: validateFolderPrompts(stored.folderPrompts, preferences.groups), folderPromptSessions: validateSessionIds(stored.folderPromptSessions, 'folder prompt delivery records'),
        ...(stored.rightPaneWidth === undefined ? {} : { rightPaneWidth: validateRightPaneWidth(stored.rightPaneWidth) }) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${this.path}: ${String(error)}`);
    }
  }
  get(): Metadata { return structuredClone(this.value); }
  async flush() { await this.writes; }
  update(change: (value: Metadata) => Metadata): Promise<Metadata> {
    const operation = this.writes.then(async () => {
      const changed = change(this.get());
      const preferences = validatePreferences(changed);
      const next = { ...changed, ...preferences,
        sessionContexts: validateSessionContexts(changed.sessionContexts), sessionBookmarks: validateSessionBookmarks(changed.sessionBookmarks), sessionVersions: validateSessionVersions(changed.sessionVersions), archivedSessions: validateSessionIds(changed.archivedSessions, 'archived conversations'),
        outputGuideSessions: validateSessionIds(changed.outputGuideSessions, 'output guide delivery records'),
        folderPrompts: validateFolderPrompts(changed.folderPrompts, preferences.groups), folderPromptSessions: validateSessionIds(changed.folderPromptSessions, 'folder prompt delivery records'),
        ...(changed.rightPaneWidth === undefined ? {} : { rightPaneWidth: validateRightPaneWidth(changed.rightPaneWidth) }) };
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
type CodexThread = {
  id: string; cwd: string; name?: string | null; forkedFromId?: string | null; preview?: string | null;
  createdAt?: number; updatedAt?: number; recencyAt?: number | null; turns?: unknown[];
};
type ThreadListResponse = { data?: unknown[]; nextCursor?: string | null };

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function thread(value: unknown): CodexThread | undefined {
  const item = record(value);
  if (!item || typeof item.id !== 'string' || !item.id || typeof item.cwd !== 'string' || !item.cwd) return;
  return item as unknown as CodexThread;
}
function iso(seconds: unknown) {
  const value = typeof seconds === 'number' && Number.isFinite(seconds) ? seconds * 1000 : Date.now();
  return new Date(value).toISOString();
}
export function sessionFromThread(value: unknown): SessionItem | undefined {
  const item = thread(value);
  if (!item) return;
  return {
    path: item.id, id: item.id, cwd: item.cwd, ...(item.name ? { name: item.name } : {}), ...(item.forkedFromId ? { parentSessionPath: item.forkedFromId } : {}),
    created: iso(item.createdAt ?? 0), modified: iso(item.updatedAt ?? item.recencyAt), messageCount: Array.isArray(item.turns) ? item.turns.length : 0,
    firstMessage: (item.preview ?? '').trimStart().slice(0, 200),
  };
}

/** Codex-backed discovery: path is the stable Canvas key, id is the current native thread. */
export class Sessions {
  cwd: string;
  metadata: MetadataStore;
  readonly homeDirectory: string;
  private readonly codex?: CodexRpc;
  private known = new Map<string, SessionItem>();
  private items: SessionItem[] = [];
  private listing?: Promise<SessionItem[]>;
  private discoveryVersion = 0;
  private replacing = false;
  private abandoned = new Set<string>();
  private hasCompletedDiscovery = false;
  private listeners = new Set<(items: SessionItem[]) => void>();

  constructor(cwd: string, metadata: MetadataStore, codex?: CodexRpc, homeDirectory = homedir()) {
    this.cwd = cwd;
    this.homeDirectory = homeDirectory;
    this.metadata = metadata;
    this.codex = codex;
  }
  private client(): CodexRpc {
    if (!this.codex) throw new Error('Codex app-server is not configured.');
    return this.codex;
  }

  // Retain a record of directories Canvas has created chats in. The metadata key
  // predates Codex and is intentionally kept for compatibility with existing UI data.
  async rememberDirectory(cwd: string): Promise<void> {
    if (!this.metadata.get().sessionDirs.includes(cwd)) {
      await this.metadata.update(value => ({ ...value, sessionDirs: [...new Set([...value.sessionDirs, cwd])] }));
    }
  }

  invalidate() { this.discoveryVersion++; }
  beginReplacement() { this.replacing = true; this.invalidate(); }
  endReplacement() { this.replacing = false; this.invalidate(); }
  hideAbandoned(id: string) { this.abandoned.add(id); this.invalidate(); }
  versions(path: string, metadata = this.metadata.get()): string[] {
    return metadata.sessionVersions && Object.hasOwn(metadata.sessionVersions, path) ? metadata.sessionVersions[path] : [path];
  }
  private revisionKeys(versions: Record<string, string[]>): ReadonlyMap<string, string | null> {
    const keys = new Map<string, string | null>();
    // Superseded versions remain recoverable in native Codex, not in Canvas.
    for (const [key, chain] of Object.entries(versions)) {
      for (const id of chain) keys.set(id, null);
      keys.set(chain.at(-1)!, key);
    }
    return keys;
  }
  private project(item: SessionItem, keys: ReadonlyMap<string, string | null>, archived: ReadonlySet<string>, metadata: Metadata): SessionItem | undefined {
    const path = keys.get(item.id);
    if (path === null || archived.has(path ?? item.path) || this.abandoned.has(item.id)) return;
    const projected = path === undefined ? item : { ...item, path, parentSessionPath: undefined };
    const cwd = folderDirectory(metadata, projected.path, this.homeDirectory);
    return cwd && cwd !== projected.cwd ? { ...projected, cwd } : projected;
  }
  forget(path: string) {
    this.invalidate();
    this.known.delete(path);
    this.publish(this.items.filter(item => item.path !== path));
  }
  cached(): SessionItem[] { return [...this.items]; }
  watch(listener: (items: SessionItem[]) => void) {
    this.listeners.add(listener);
    listener(this.cached());
    return () => this.listeners.delete(listener);
  }
  discoverInBackground(): void { void this.list().catch(() => { /* Later browser/API request retries. */ }); }
  private publish(items: SessionItem[], complete = false) {
    this.items = items;
    if (complete) { this.known = new Map(items.map(item => [item.path, item])); this.hasCompletedDiscovery = true; }
    else for (const item of items) this.known.set(item.path, item);
    for (const listener of this.listeners) listener(this.cached());
  }

  list(): Promise<SessionItem[]> {
    if (this.replacing) return Promise.resolve(this.cached());
    return this.listing ??= this.discoverLatest().finally(() => { this.listing = undefined; });
  }
  private async discoverLatest(): Promise<SessionItem[]> {
    let version: number, items: SessionItem[];
    do {
      version = this.discoveryVersion;
      items = await this.discover(value => {
        if (!this.replacing && version === this.discoveryVersion && !this.hasCompletedDiscovery) this.publish(value);
      });
      if (this.replacing) return this.cached();
    } while (version !== this.discoveryVersion);
    this.publish(items, true);
    return items;
  }
  private async discover(onPage: (items: SessionItem[]) => void): Promise<SessionItem[]> {
    const unique = new Map<string, SessionItem>();
    const metadata = this.metadata.get();
    const keys = this.revisionKeys(metadata.sessionVersions ?? {});
    const archived = new Set(metadata.archivedSessions);
    const originals = new Map<string, string>();
    const sorted = () => [...unique.values()].map(item => {
      if (item.path === item.id) return item;
      // A Canvas rewrite swaps native IDs, not the sidebar row's birthday.
      const created = originals.get(item.path) ?? this.known.get(item.path)?.created ?? item.created;
      return created === item.created ? item : { ...item, created };
    }).sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
    let cursor: string | null | undefined;
    let pages = 0;
    do {
      const response = await this.client().request<ThreadListResponse>('thread/list', { limit: 100, cursor: cursor ?? null, sortDirection: 'desc' });
      for (const raw of response.data ?? []) {
        const native = sessionFromThread(raw);
        if (native && Object.hasOwn(metadata.sessionVersions ?? {}, native.id)) originals.set(native.id, native.created);
        const item = native && this.project(native, keys, archived, metadata);
        if (item) unique.set(item.path, item);
      }
      onPage(sorted().slice(0, SESSION_PAGE_SIZE));
      cursor = response.nextCursor;
      if (++pages > 10_000) throw new Error('Codex returned too many conversation pages.');
    } while (cursor);
    return sorted();
  }

  async requireKnown(path: string): Promise<SessionItem> {
    const metadata = this.metadata.get();
    const archived = new Set(metadata.archivedSessions);
    if (archived.has(path)) throw new Error('This conversation is archived in Canvas.');
    const target = this.versions(path, metadata).at(-1)!;
    const keys = this.revisionKeys(metadata.sessionVersions ?? {});
    let item = this.known.get(path);
    if (item?.id === target) {
      const projected = this.project(item, keys, archived, metadata);
      if (projected?.path === path) return projected;
    }
    item = (await this.list()).find(value => value.path === path && value.id === target);
    if (item) return item;
    // A thread can be created by another connected Codex client between scans.
    // Resolve by opaque thread id only; no arbitrary local paths are accepted.
    const response = await this.client().request<{ thread?: unknown }>('thread/read', { threadId: target, includeTurns: false }).catch(() => undefined);
    const native = sessionFromThread(response?.thread);
    const current = this.metadata.get();
    item = native && this.project(native, this.revisionKeys(current.sessionVersions ?? {}), new Set(current.archivedSessions), current);
    if (!item || item.path !== path || item.id !== target) throw new Error('Conversation no longer exists or is not available to Codex.');
    this.known.set(item.path, item);
    return item;
  }
}
