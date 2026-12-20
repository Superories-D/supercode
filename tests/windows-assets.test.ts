import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
const { relayPng, relayIco, iconSizes, crc32 } = createRequire(import.meta.url)('../scripts/windows-assets.mjs');

it('creates deterministic decodable Windows icon sizes with valid PNG checksums and alpha', () => {
  for (const size of iconSizes) {
    const png: Buffer = relayPng(size);
    expect(png.equals(relayPng(size))).toBe(true);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.readUInt32BE(16)).toBe(size); expect(png.readUInt32BE(20)).toBe(size);
    let position = 8, pixels: Buffer | undefined;
    while (position < png.length) {
      const length = png.readUInt32BE(position);
      const name = png.subarray(position + 4, position + 8).toString();
      expect(png.readUInt32BE(position + 8 + length)).toBe(crc32(png.subarray(position + 4, position + 8 + length)));
      if (name === 'IDAT') pixels = inflateSync(png.subarray(position + 8, position + 8 + length));
      position += length + 12;
    }
    expect(pixels?.length).toBe(size * (size * 4 + 1));
    expect(pixels?.[4]).toBe(0); // Rounded corner remains transparent.
  }
});

it('publishes every ICO directory entry at the exact PNG offset, including 256px', () => {
  const ico: Buffer = relayIco();
  expect(ico.readUInt16LE(0)).toBe(0); expect(ico.readUInt16LE(2)).toBe(1);
  expect(ico.readUInt16LE(4)).toBe(iconSizes.length);
  iconSizes.forEach((size: number, index: number) => {
    const entry = 6 + index * 16, bytes = ico.readUInt32LE(entry + 8), offset = ico.readUInt32LE(entry + 12);
    expect(ico[entry] || 256).toBe(size);
    expect(ico.subarray(offset, offset + bytes)).toEqual(relayPng(size));
  });
  expect(() => relayPng(0)).toThrow(); expect(() => relayPng(Infinity)).toThrow();
});
