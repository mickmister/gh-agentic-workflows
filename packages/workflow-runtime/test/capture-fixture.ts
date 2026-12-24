// Controlled raster only; never application/UI acceptance evidence.
import { deflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { captureScenarios } from '../src/remote-captures.ts';

export const captureSource = { bundle: 'a'.repeat(64), member: 'app', repository: 'fixture/app', candidate: 'b'.repeat(40) };

export function pngFixture(width = 64, height = 64, uncompressed = false) {
  function chunk(type: string, value: Buffer) {
    const body = Buffer.concat([Buffer.from(type), value]); let crc = 0xffffffff;

    for (const byte of body) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }

    const size = Buffer.alloc(4), sum = Buffer.alloc(4);

    size.writeUInt32BE(value.length); sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);

    return Buffer.concat([size, body, sum]);
  }

  const header = Buffer.alloc(13);

  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const raster = Buffer.alloc(height * (width * 4 + 1), 127);

  for (let y = 0; y < height; y++) raster[y * (width * 4 + 1)] = 0;

  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(raster, { level: uncompressed ? 0 : 6 })), chunk('IEND', Buffer.alloc(0))]);
}

export async function writeCaptureFixtures(directory?: string) {
  if (directory) for (const name of captureScenarios) await writeFile(join(directory, `${name}.png`), pngFixture());
}
