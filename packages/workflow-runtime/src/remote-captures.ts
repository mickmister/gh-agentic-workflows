// Trusted bounded PNG-only bridge into the existing private invocation retention.
import { mkdtemp, mkdir, lstat, readdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
export const captureScenarios = ['phone-portrait', 'phone-landscape', 'tablet-portrait', 'tablet-landscape', 'desktop-portrait', 'desktop-landscape'];
export type CaptureSource = { bundle: string; member: string; repository: string; candidate: string };
export function validateCaptureSource(source: CaptureSource) {
  if (!/^[a-f0-9]{64}$/.test(source.bundle) || !/^[a-f0-9]{40}$/.test(source.candidate) ||
    !/^[\w.-]{1,100}$/.test(source.member) || !/^[\w.-]+\/[\w.-]+$/.test(source.repository)) throw Error('Invalid capture source identity');
}
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function crc(bytes: Buffer) {
  let value = 0xffffffff;
  for (const byte of bytes) { value ^= byte; for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0); }
  return (value ^ 0xffffffff) >>> 0;
}
/** Validate structure, CRCs and bounded decoded raster; never trust extension alone. */
export function validateCapturePng(bytes: Buffer) {
  if (bytes.length > 2_000_000 || bytes.length < 57 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error('Invalid/bounded capture PNG');
  let offset = 8, width = 0, height = 0, channels = 0, ended = false;
  const data: Buffer[] = [];
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length || ended) throw Error('Invalid PNG chunks');
    const size = bytes.readUInt32BE(offset), end = offset + 12 + size;
    if (end > bytes.length) throw Error('Invalid PNG chunk size');
    const type = bytes.toString('ascii', offset + 4, offset + 8), value = bytes.subarray(offset + 8, end - 4);
    if (crc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw Error('Invalid PNG CRC');
    if (offset === 8 && type !== 'IHDR') throw Error('Missing PNG header');
    if (type === 'IHDR') {
      if (offset !== 8 || size !== 13) throw Error('Invalid PNG header');
      width = value.readUInt32BE(0); height = value.readUInt32BE(4); channels = value[9] === 6 ? 4 : value[9] === 2 ? 3 : 0;
      if (width < 64 || height < 64 || width > 4096 || height > 4096 || width * height > 8_000_000 || value[8] !== 8 || !channels || value[10] || value[11] || value[12]) throw Error('Unsupported/bounded PNG raster');
    } else if (type === 'IDAT') data.push(value);
    else if (type === 'IEND') { if (size) throw Error('Invalid PNG end'); ended = true; }
    // Only screenshot raster chunks: reject metadata/text that could retain secrets.
    else throw Error('Unexpected PNG metadata/chunk');
    offset = end;
  }
  if (!ended || !data.length) throw Error('Incomplete PNG');
  const stride = width * channels + 1, raster = inflateSync(Buffer.concat(data), { maxOutputLength: stride * height });
  if (raster.length !== stride * height) throw Error('Invalid PNG raster length');
  for (let row = 0; row < height; row++) if (raster[row * stride] > 4) throw Error('Invalid PNG filter');
  return { width, height };
}
export async function beginCaptures(home: string, source: CaptureSource) {
  validateCaptureSource(source);
  const root = join(await realpath(home), 'source-captures');
  try { await mkdir(root, { mode: 0o700 }); } catch (error: any) { if (error.code !== 'EEXIST') throw error; }
  if ((await lstat(root)).isSymbolicLink() || !(await lstat(root)).isDirectory()) throw Error('Unsafe capture root');
  const directory = await mkdtemp(join(root, 'check-'));
  return { directory, source: { ...source }, invocation: directory.slice(root.length + 1) };
}
export async function finishCaptures(capture: Awaited<ReturnType<typeof beginCaptures>>, retained = false) {
  if ((await lstat(capture.directory)).isSymbolicLink()) throw Error('Unsafe capture directory');
  const names = (await readdir(capture.directory)).filter(name => !retained || name !== 'manifest.json').sort(), expected = captureScenarios.map(name => `${name}.png`).sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) throw Error('Required six scenario PNG captures missing/unexpected');
  let total = 0;
  const files = [];
  for (const path of names) {
    const file = join(capture.directory, path), info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 2_000_000 || (total += info.size) > 8_000_000) throw Error('Unsafe/unbounded capture file');
    const bytes = await readFile(file), dimensions = validateCapturePng(bytes);
    files.push({ path, bytes: bytes.length, sha256: hash(bytes), ...dimensions });
  }
  const manifest = { version: 1, check: 'devframe:github-ultimate-form', invocation: capture.invocation, source: capture.source, files };
  if (!retained) await writeFile(join(capture.directory, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600, flag: 'wx' });
  return manifest;
}
export async function verifyRetainedCaptures(directory: string, invocation: string) {
  const file = join(directory, 'manifest.json'), info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 16000) throw Error('Unsafe capture manifest');
  const bytes = await readFile(file), manifest = JSON.parse(bytes.toString('utf8'));
  validateCaptureSource(manifest.source);
  const verified = await finishCaptures({ directory, invocation, source: manifest.source }, true);
  if (JSON.stringify(verified) !== bytes.toString('utf8')) throw Error('Capture manifest/source mismatch');
  return new Map([['manifest.json', hash(bytes)], ...verified.files.map(file => [file.path, file.sha256] as [string, string])]);
}
export async function discardCaptures(capture: Awaited<ReturnType<typeof beginCaptures>>) { await rm(capture.directory, { recursive: true, force: true }); }
