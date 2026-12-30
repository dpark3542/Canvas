import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data = Buffer.alloc(0)) {
  const name = Buffer.from(type), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}
const header = Buffer.alloc(13); header.writeUInt32BE(16, 0); header.writeUInt32BE(16, 4); header[8] = 8; header[9] = 6;
const pixels = Buffer.alloc(16 * (16 * 4 + 1));
for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const offset = y * 65 + 1 + x * 4; pixels[offset] = 240; pixels[offset + 1] = 180; pixels[offset + 2] = 60; pixels[offset + 3] = 255; }
export const testPng = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND')]).toString('base64');

export function noisyPng(size: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 2;
  const stride = size * 3 + 1, pixels = randomBytes(size * stride);
  for (let y = 0; y < size; y++) pixels[y * stride] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND')]);
}
