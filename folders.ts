import type { Folder } from './shared.ts';

export const UNSORTED = 'canvas.unsorted';
export function unsortedFolder(collapsed = false): Folder { return { id: UNSORTED, name: 'Unsorted', collapsed }; }
export function folderChildren(groups: Folder[], parentId?: string) { return groups.filter(f => f.parentId === parentId); }
export function folderAncestors(groups: Folder[], id: string): string[] {
  const ancestors: string[] = [];
  let folder = groups.find(f => f.id === id);
  while (folder?.parentId && !ancestors.includes(folder.parentId)) {
    ancestors.push(folder.parentId); folder = groups.find(f => f.id === folder!.parentId);
  }
  return ancestors;
}
export function orderedFolders(groups: Folder[], parentId?: string): Folder[] {
  return folderChildren(groups, parentId).flatMap(f => [f, ...orderedFolders(groups, f.id)]);
}
export function relocateFolder(groups: Folder[], id: string, parentId?: string, beforeId?: string): Folder[] {
  const folder = groups.find(f => f.id === id);
  if (!folder || parentId === id || (parentId && (!groups.some(f => f.id === parentId) || folderAncestors(groups, parentId).includes(id)))) return groups;
  const next = groups.filter(f => f.id !== id);
  const moved: Folder = { ...folder, parentId };
  const before = beforeId ? next.findIndex(f => f.id === beforeId && f.parentId === parentId) : -1;
  next.splice(before < 0 ? next.length : before, 0, moved);
  return next;
}
export function dropFolder(groups: Folder[], id: string, target: string, position: 'before' | 'inside' | 'after'): Folder[] {
  if (id === target) return groups;
  const destination = groups.find(f => f.id === target);
  if (!destination) return groups;
  if (position === 'inside') return relocateFolder(groups, id, target);
  const siblings = folderChildren(groups, destination.parentId).filter(f => f.id !== id);
  const index = siblings.findIndex(f => f.id === target);
  return relocateFolder(groups, id, destination.parentId, position === 'before' ? target : siblings[index + 1]?.id);
}
export function removeFolder(groups: Folder[], id: string): Folder[] {
  const folder = groups.find(f => f.id === id);
  if (!folder || id === UNSORTED) return groups;
  // Promote children at the removed parent's displayed position, even when
  // creation/reordering left the flat storage array in non-preorder form.
  return orderedFolders(groups).filter(f => f.id !== id).map(f => f.parentId === id ? { ...f, parentId: folder.parentId } : f);
}


// Manual order stays authoritative within each folder. Unarranged chats go
// newest-created first, never by activity or resume time.
export function orderedSessions<T extends { path: string; created: string }>(sessions: T[], order: readonly string[] | undefined): T[] {
  const positions = new Map(order?.map((path, index) => [path, index]));
  return [...sessions].sort((a, b) => (positions.get(a.path) ?? -1) - (positions.get(b.path) ?? -1)
    || (a.created === b.created ? a.path.localeCompare(b.path) : a.created < b.created ? 1 : -1));
}

export function placeSession(order: readonly string[] | undefined, destination: readonly string[], source: string, target: string, position: 'before' | 'after'): string[] | undefined {
  if (source === target || !destination.includes(target)) return;
  const arranged = destination.filter(path => path !== source);
  arranged.splice(arranged.indexOf(target) + Number(position === 'after'), 0, source);
  if (arranged.length === destination.length && arranged.every((path, index) => path === destination[index])) return;
  const moved = new Set(arranged);
  return [...(order ?? []).filter(path => !moved.has(path)), ...arranged];
}
