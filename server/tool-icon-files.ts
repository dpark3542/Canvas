import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { isToolIconPath } from '../tool-rendering.ts';

const maxBytes = 2 * 1024 * 1024;
// Explicit configured local images, including assets in sibling directories.
// Keep private Codex and repository metadata unavailable even via symlink.
async function resolveIcon(directory: string, path: unknown) {
  if (typeof path !== 'string' || !isToolIconPath(path) || (process.platform !== 'win32' && /^[a-z]:/i.test(path))) return;
  const candidate = resolve(directory, /^~[\\/]/.test(path) ? resolve(homedir(), path.slice(2)) : path);
  const blocked = (file: string) => file.split(sep).some(part => /^\.(?:codex|git)(?:[ .]*)$/i.test(part)) ||
    /^[\\/]{2}/.test(file);
  if (blocked(candidate)) return;
  try {
    const file = await realpath(candidate);
    if (blocked(file)) return;
    const info = await stat(file, { bigint: true });
    if (!info.isFile() || info.size < 4n || info.size > BigInt(maxBytes)) return;
    return { file, info };
  } catch { /* Missing/unreadable images are ordinary fallback icons. */ }
}
export async function toolIconRevision(directory: string, path: string) {
  const asset = await resolveIcon(directory, path);
  if (!asset) return 'missing';
  const { file, info } = asset;
  return createHash('sha256').update(JSON.stringify([file, info.dev, info.ino, info.mtimeNs, info.ctimeNs, info.size].map(String))).digest('hex').slice(0, 24);
}
function contentType(path: string, bytes: Buffer) {
  const four = bytes.toString('ascii', 0, 4);
  switch (extname(path).toLowerCase()) {
    case '.png': return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png' : undefined;
    case '.jpg': case '.jpeg': return bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'image/jpeg' : undefined;
    case '.gif': return /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6)) ? 'image/gif' : undefined;
    case '.webp': return four === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : undefined;
    case '.avif': return bytes.toString('ascii', 4, 8) === 'ftyp' && /^(avif|avis)$/.test(bytes.toString('ascii', 8, 12)) ? 'image/avif' : undefined;
    case '.bmp': return four.startsWith('BM') ? 'image/bmp' : undefined;
    case '.ico': return bytes.subarray(0, 4).equals(Buffer.from('00000100', 'hex')) ? 'image/x-icon' : undefined;
    case '.svg': {
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) return;
      // Script, external resources, etc. are also blocked by response CSP.
      if (/^\s*(?:<\?xml\s+[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|\/?>)/i.test(source)) return 'image/svg+xml';
    }
  }
}
export async function readToolIcon(directory: string, path: string) {
  const asset = await resolveIcon(directory, path);
  if (!asset) return;
  try {
    const handle = await open(asset.file, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || info.dev !== asset.info.dev || info.ino !== asset.info.ino || info.size !== asset.info.size ||
          await realpath(asset.file) !== asset.file) return;
      const bytes = Buffer.alloc(Number(info.size));
      if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) return;
      const type = contentType(path, bytes);
      if (type) return { bytes, type };
    } finally { await handle.close(); }
  } catch { /* Never disclose arbitrary local paths or filesystem errors. */ }
}
