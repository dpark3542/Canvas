import { constants } from 'node:fs';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { isWorkspaceVideoPath } from '../workspace-video.ts';

function inside(root: string, target: string) {
  const path = relative(root, target);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function visible(root: string, target: string) {
  return inside(root, target) && !relative(root, target).split(sep).some(part =>
    part.includes(':') || /^\.(?:canvas|codex|git)(?:[ .]*)$/i.test(part));
}

// Identify the actual container, not just the filename. WebM has a WebM
// DocType element in its EBML header; a Matroska file is not necessarily WebM.
function isWebM(bytes: Buffer) {
  if (bytes.readUInt32BE(0) !== 0x1a45dfa3) return false;
  function vint(offset: number, stripMarker: boolean) {
    const first = bytes[offset];
    if (!first) return;
    const width = Math.clz32(first) - 23;
    if (width > 6 || offset + width > bytes.length) return;
    let value = stripMarker ? first & (0xff >> width) : first;
    for (let i = 1; i < width; ++i) value = value * 256 + bytes[offset + i];
    return { width, value };
  }
  const header = vint(4, true);
  if (!header) return false;
  let cursor = 4 + header.width;
  const end = cursor + header.value;
  if (end > bytes.length) return false;
  while (cursor < end) {
    const id = vint(cursor, false);
    if (!id) return false;
    cursor += id.width;
    const size = vint(cursor, true);
    if (!size) return false;
    cursor += size.width;
    const next = cursor + size.value;
    if (next > end) return false;
    if (id.value === 0x4282) return bytes.toString('latin1', cursor, next) === 'webm';
    cursor = next;
  }
  return false;
}

function isMp4(bytes: Buffer, size: number) {
  if (bytes.toString('latin1', 4, 8) !== 'ftyp') return false;
  const length = bytes.readUInt32BE(0);
  if (length < 16 || length > size || length % 4) return false;
  for (let offset = 8; offset + 4 <= Math.min(bytes.length, length); offset += 4) {
    if (offset === 12) continue; // Minor version, not a brand.
    if (/^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV|cmf[cs])$/.test(bytes.toString('latin1', offset, offset + 4))) return true;
  }
  return false;
}

export async function openWorkspaceVideo(cwd: string, path: string, privateDataDir: string) {
  if (!isWorkspaceVideoPath(path)) return;
  let handle: FileHandle | undefined;
  try {
    const root = await realpath(cwd);
    const candidate = resolve(root, path);
    if (!visible(root, candidate) || inside(privateDataDir, candidate)) return;
    const file = await realpath(candidate);
    const privateRoot = await realpath(privateDataDir).catch(() => privateDataDir);
    if (!visible(root, file) || inside(privateRoot, file)) return;
    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    handle = await open(file, flags);
    const info = await handle.stat();
    if (!info.isFile() || info.size < 16 || !Number.isSafeInteger(info.size) || await realpath(file) !== file) return;
    const current = await stat(file);
    if (info.dev !== current.dev || info.ino !== current.ino) return;
    const bytes = Buffer.alloc(Math.min(info.size, 4096));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead < 16) return;
    const header = bytes.subarray(0, bytesRead);
    const webm = extname(path).toLowerCase() === '.webm';
    if (!(webm ? isWebM(header) : isMp4(header, info.size))) return;
    const result = { handle, size: info.size, contentType: webm ? 'video/webm' : 'video/mp4' };
    handle = undefined; // Hand ownership to the caller.
    return result;
  } catch {
    // Do not reveal local paths or which files exist.
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function videoRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return;
  const parse = (digits: string) => Number(digits);
  let start: number, end: number;
  if (!match[1]) {
    const suffix = parse(match[2]);
    if (!suffix) return;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = parse(match[1]);
    end = match[2] ? Math.min(parse(match[2]), size - 1) : size - 1;
    if (start > end) return;
  }
  return { start, end };
}
