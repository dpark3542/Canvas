import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

const maxBytes = 12 * 1024 * 1024;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const signatures: Record<string, (bytes: Buffer) => string | undefined> = {
  '.png': b => b.subarray(0, 8).equals(png) ? 'image/png' : undefined,
  '.jpg': jpeg,
  '.jpeg': jpeg,
  '.gif': b => /^GIF8[79]a$/.test(b.toString('ascii', 0, 6)) ? 'image/gif' : undefined,
  '.webp': b => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : undefined,
};
function jpeg(b: Buffer) {
  return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : undefined;
}
function inside(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}
function visibleImagePath(file: string) {
  // The active working directory is a resolution base, not a file-visibility
  // boundary. Continue excluding private application and repository metadata
  // anywhere on the local filesystem, including canonical symlink targets.
  return isAbsolute(file) && !/^[\\/]{2}/.test(file) &&
    !relative(parse(file).root, file).split(sep).some(segment =>
      segment.includes(':') || /^\.(?:canvas|codex|git)(?:[ .]*)$/i.test(segment));
}

/** Read a bounded local raster image; resolve relative paths against the chat cwd. */
export async function workspaceImage(cwd: string, path: string, privateDataDir: string) {
  if (!path || path.length > 4096 || path.includes('\0') || /^[\\/]{2}/.test(path)) return;
  if (/^[a-z][a-z\d+.-]*:/i.test(path) && !(process.platform === 'win32' && /^[a-z]:[\\/]/i.test(path))) return;
  const identify = signatures[extname(path).toLowerCase()];
  if (!identify) return;
  try {
    const candidate = isAbsolute(path) ? resolve(path) : resolve(await realpath(cwd), path);
    if (!visibleImagePath(candidate) || inside(privateDataDir, candidate)) return;
    const file = await realpath(candidate);
    const privateRoot = await realpath(privateDataDir).catch(() => privateDataDir);
    if (!visibleImagePath(file) || inside(privateRoot, file)) return;
    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const handle = await open(file, flags);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size < 12 || info.size > maxBytes || await realpath(file) !== file) return;
      const current = await stat(file);
      if (info.dev !== current.dev || info.ino !== current.ino) return;
      const bytes = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== bytes.length) return;
      const contentType = identify(bytes);
      if (contentType) return { bytes, contentType };
    } finally { await handle.close(); }
  } catch { /* Do not reveal local paths or which files exist. */ }
}
