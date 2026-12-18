import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { IMAGE_BYTES } from './input.ts';

export function attachmentType(name: string) {
  const extension = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/.exec(name)?.[1];
  return extension ? `image/${extension === 'jpg' ? 'jpeg' : extension}` : undefined;
}

// Only Canvas-generated names, never an arbitrary path from a native item.
// Refuse symlinks and use the checked handle for serving and restoring bytes.
export async function openCanvasAttachment(directory: string, name: string) {
  const contentType = attachmentType(name);
  if (!contentType) return;
  const path = join(directory, name);
  try {
    if (!(await lstat(directory)).isDirectory() || !(await lstat(path)).isFile()) return;
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      const named = await lstat(path);
      if (info.isFile() && named.isFile() && info.dev === named.dev && info.ino === named.ino && info.size > 0 && info.size <= IMAGE_BYTES) {
        return { handle, contentType, size: info.size };
      }
    } catch { /* The attachment disappeared while being opened. */ }
    await handle.close();
  } catch { /* Missing or inaccessible attachments are not served. */ }
}
