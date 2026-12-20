// Reproducible Windows artwork, using the Supercode S mark.
// Uses only Node built-ins; no download, system font, or image tool is required.
import { deflateSync } from 'node:zlib';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const iconSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type), head = Buffer.alloc(4), tail = Buffer.alloc(4);
  head.writeUInt32BE(data.length); tail.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([head, name, data, tail]);
}
function insideRounded(x, y) {
  const edge = 1.5, far = 62.5, radius = 14;
  if (x < edge || y < edge || x > far || y > far) return false;
  const cx = Math.max(edge + radius, Math.min(far - radius, x));
  const cy = Math.max(edge + radius, Math.min(far - radius, y));
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}
function mark(x, y) {
  // Three bars and two diagonally clipped turns match RelayMark in RelayArt.tsx.
  if (x < 16 || x >= 48 || y < 12 || y >= 52) return false;
  if (y < 20) return x + y >= 36;
  if (y < 28) return x < 24;
  if (y < 36) return y - x <= 12 && x - y <= 12;
  if (y < 44) return x >= 40;
  return x + y <= 92;
}
export function relayPng(size) {
  if (!Number.isInteger(size) || size < 16 || size > 512) throw Error('Invalid icon size');
  const data = Buffer.alloc(size * (size * 4 + 1)), samples = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let count = 0, red = 0, green = 0, blue = 0;
    for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
      const px = (x + (sx + .5) / samples) * 64 / size;
      const py = (y + (sy + .5) / samples) * 64 / size;
      if (!insideRounded(px, py)) continue;
      count++;
      if (mark(px, py)) { red += 17; green += 39; blue += 33; }
      else {
        const light = 1 - py / 64;
        red += 135 + light * 38; green += 215 + light * 23; blue += 183 + light * 25;
      }
    }
    const offset = y * (size * 4 + 1) + x * 4 + 1;
    if (count) {
      data[offset] = Math.round(red / count); data[offset + 1] = Math.round(green / count);
      data[offset + 2] = Math.round(blue / count); data[offset + 3] = Math.round(count * 255 / samples ** 2);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(data, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
export function relayIco(sizes = iconSizes) {
  const images = sizes.map(relayPng), head = Buffer.alloc(6 + sizes.length * 16);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, index) => {
    const position = 6 + index * 16;
    head[position] = size === 256 ? 0 : size; head[position + 1] = head[position];
    head.writeUInt16LE(1, position + 4); head.writeUInt16LE(32, position + 6);
    head.writeUInt32LE(images[index].length, position + 8); head.writeUInt32LE(offset, position + 12);
    offset += images[index].length;
  });
  return Buffer.concat([head, ...images]);
}
export async function writeWindowsAssets(root = process.cwd()) {
  const resources = path.join(root, 'build-resources');
  await fs.mkdir(resources, { recursive: true });
  await fs.writeFile(path.join(resources, 'relay.ico'), relayIco());
  await fs.writeFile(path.join(resources, 'relay.png'), relayPng(256));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void writeWindowsAssets().then(() => console.log('Windows icons generated from the Supercode mark.')).catch(error => {
    console.error(error.message); process.exitCode = 1;
  });
}
