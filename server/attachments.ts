import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { IMAGE_BYTES } from './input.ts';

export function attachmentType(name: string) {
  const extension = /^(?:import-[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(png|jpg|gif|webp)$/.exec(name)?.[1];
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
      if (info.isFile() && named.isFile() && info.dev === named.dev && info.ino === named.ino && info.size > 0 && info.size <= (name.startsWith('import-') ? IMPORT_IMAGE_BYTES : IMAGE_BYTES)) {
        return { handle, contentType, size: info.size };
      }
    } catch { /* The attachment disappeared while being opened. */ }
    await handle.close();
  } catch { /* Missing or inaccessible attachments are not served. */ }
}

const IMPORT_IMAGE_BYTES = 32 * 1024 * 1024;

// Native history may contain inline images from clients other than Canvas.
// Copy only into Canvas's private attachment store; never rewrite native history.
export async function importInlineAttachment(directory: string, url: string): Promise<string | undefined> {
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!match || match[2].length > Math.ceil(IMPORT_IMAGE_BYTES / 3) * 4) return;
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > IMPORT_IMAGE_BYTES) return;
  const name = `import-${createHash('sha256').update(bytes).digest('hex')}.${match[1] === 'jpeg' ? 'jpg' : match[1]}`;
  const path = join(directory, name);
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) return;
    const existing = await openCanvasAttachment(directory, name);
    if (existing) {
      await existing.handle.close();
      return path;
    }
    await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
    return path;
  } catch { return; }
  finally { await rm(temporary, { force: true }).catch(() => {}); }
}
