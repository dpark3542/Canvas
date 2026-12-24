import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const ico = Buffer.from('00000100', 'hex');

// Determine the HTTP media type from the opened file, not its name. A valid
// image may have any extension or no extension at all. The browser decodes it.
function imageType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(png)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && /^(avif|avis)$/.test(bytes.toString('ascii', 8, 12))) return 'image/avif';
  if (bytes.toString('ascii', 0, 2) === 'BM') return 'image/bmp';
  if (bytes.subarray(0, 4).equals(ico)) return 'image/x-icon';
  if (/^\s*(?:<\?xml\s+[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|\/?>)/i.test(bytes.toString('utf8'))) return 'image/svg+xml';
}

// The current directory is a base for relative paths, never a visibility
// boundary. No private-directory, extension, symlink or size allowlist applies
// to image files. Use the filesystem's ordinary read access; do not grant
// elevated OS access or fetch paths from another host.
function localPath(cwd: string, path: string, home: string) {
  if (!path || path.includes('\0')) return;
  if (/^file:/i.test(path)) {
    const url = new URL(path);
    if (url.hostname && url.hostname !== 'localhost') return;
    path = fileURLToPath(url);
  } else if (/^[a-z][a-z\d+.-]*:/i.test(path) && !(process.platform === 'win32' && /^[a-z]:[\\/]/i.test(path))) return;
  if (process.platform === 'win32' && /^[\\/]{2}/.test(path)) return;
  if (path.startsWith('~/') || (process.platform === 'win32' && path.startsWith('~\\'))) return resolve(home, path.slice(2));
  return resolve(cwd, path);
}

export async function openLocalImage(cwd: string, path: string, home = homedir()) {
  let handle: FileHandle | undefined;
  try {
    const file = localPath(cwd, path, home);
    if (!file) return;
    // Serve a regular file through the same handle we opened; never stream a
    // device or FIFO. The endpoint remains image-only and authenticated.
    handle = await open(file, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK));
    const info = await handle.stat();
    if (!info.isFile()) return;
    const header = Buffer.alloc(Math.min(info.size, 4096));
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const contentType = imageType(header.subarray(0, bytesRead));
    if (!contentType) return;
    const result = { handle, contentType, size: info.size };
    handle = undefined;
    return result;
  } catch { /* Missing or unreadable image. */ }
  finally { await handle?.close().catch(() => {}); }
}
