import { budingAssetPaths, parseBudingManifest, type BudingManifest } from '../budingSkin';

export const SKIN_ARCHIVE_LIMIT = 6 * 1024 * 1024;
export const SKIN_LAYER_LIMIT = 3 * 1024 * 1024;
const EXPANDED_LIMIT = 8 * 1024 * 1024;
const MANIFEST_LIMIT = 32 * 1024;
const FILE_COUNT_LIMIT = 24;
const UTF8 = 1 << 11;
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });

export interface SkinArchive {
  manifest: BudingManifest;
  files: Record<string, Uint8Array>;
}

function pathAllowed(name: string) {
  return /^(?:manifest\.json|preview\.(?:png|webp)|(?:layers|extras)\/[a-z][a-z_0-9-]{0,39}\.(?:png|webp))$/.test(name);
}
const limit = (path: string) => path === 'manifest.json' ? MANIFEST_LIMIT : SKIN_LAYER_LIMIT;

const table = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let crc = i;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  table[i] = crc;
}
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
function view(bytes: Uint8Array) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
function bytesOf(size: number) { const bytes = new Uint8Array(size); return { bytes, header: view(bytes) }; }

function matchesManifest({ manifest, files }: SkinArchive) {
  const paths = budingAssetPaths(manifest);
  if (Object.keys(files).length !== paths.length || !paths.every(path => files[path]?.byteLength > 0)) {
    throw new Error('ZIP 内容和 manifest 引用的图层不一致。');
  }
}

export function buildSkinArchive(archive: SkinArchive): Uint8Array {
  const manifest = parseBudingManifest(archive.manifest);
  matchesManifest(archive);
  const entries = [['manifest.json', encoder.encode(JSON.stringify(manifest, null, 2))] as const, ...Object.entries(archive.files)];
  if (entries.length > FILE_COUNT_LIMIT) throw new Error('皮肤包文件数超过限制。');
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0, centralSize = 0;
  for (const [name, data] of entries) {
    if (!pathAllowed(name) || !data.byteLength || data.byteLength > limit(name)) throw new Error(`文件无效或过大：${name}`);
    const filename = encoder.encode(name), crc = crc32(data);
    const local = bytesOf(30 + filename.length), entry = bytesOf(46 + filename.length);
    local.header.setUint32(0, 0x04034b50, true);
    local.header.setUint16(4, 20, true);
    local.header.setUint16(6, UTF8, true);
    local.header.setUint16(12, 33, true);
    local.header.setUint32(14, crc, true);
    local.header.setUint32(18, data.byteLength, true);
    local.header.setUint32(22, data.byteLength, true);
    local.header.setUint16(26, filename.length, true);
    local.bytes.set(filename, 30);
    entry.header.setUint32(0, 0x02014b50, true);
    entry.header.setUint16(4, 20, true);
    entry.header.setUint16(6, 20, true);
    entry.header.setUint16(8, UTF8, true);
    entry.header.setUint16(14, 33, true);
    entry.header.setUint32(16, crc, true);
    entry.header.setUint32(20, data.byteLength, true);
    entry.header.setUint32(24, data.byteLength, true);
    entry.header.setUint16(28, filename.length, true);
    entry.header.setUint32(42, offset, true);
    entry.bytes.set(filename, 46);
    parts.push(local.bytes, data);
    central.push(entry.bytes);
    offset += local.bytes.length + data.length;
    centralSize += entry.bytes.length;
  }
  const size = offset + centralSize + 22;
  if (size > SKIN_ARCHIVE_LIMIT) throw new Error('ZIP 超过 6 MiB，请缩小图层后重试。');
  const end = bytesOf(22);
  end.header.setUint32(0, 0x06054b50, true);
  end.header.setUint16(8, entries.length, true);
  end.header.setUint16(10, entries.length, true);
  end.header.setUint32(12, centralSize, true);
  end.header.setUint32(16, offset, true);
  const result = new Uint8Array(size);
  let cursor = 0;
  for (const part of [...parts, ...central, end.bytes]) {
    result.set(part, cursor);
    cursor += part.length;
  }
  return result;
}

export class RawDeflateUnavailable extends Error {}

async function inflate(bytes: Uint8Array, size: number): Promise<Uint8Array> {
  let stream: DecompressionStream;
  try {
    stream = new DecompressionStream('deflate-raw');
  } catch {
    throw new RawDeflateUnavailable('此浏览器无法解压 Deflate ZIP，请在桌面工坊打开。');
  }
  const reader = new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(stream).getReader();
  const result = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new Error('ZIP 实际解压大小超过声明。');
      result.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (offset !== size) throw new Error('ZIP 解压大小不正确。');
  return result;
}

export async function readSkinArchive(input: Uint8Array): Promise<SkinArchive> {
  if (input.length < 22 || input.length > SKIN_ARCHIVE_LIMIT) throw new Error('ZIP 无效或超过 6 MiB。');
  const data = view(input);
  const u16 = (i: number) => data.getUint16(i, true);
  const u32 = (i: number) => data.getUint32(i, true);
  let end = input.length - 22;
  while (end >= Math.max(0, input.length - 65_557) && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== input.length)) end--;
  if (end < Math.max(0, input.length - 65_557)) throw new Error('找不到 ZIP 文件目录。');
  const count = u16(end + 10), start = u32(end + 16), size = u32(end + 12);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || count > FILE_COUNT_LIMIT || start + size !== end) {
    throw new Error('ZIP 文件目录无效。');
  }
  const files: Record<string, Uint8Array> = Object.create(null);
  const seen = new Set<string>();
  let total = 0, offset = start;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) throw new Error('ZIP 文件项无效。');
    const flags = u16(offset + 8), method = u16(offset + 10);
    const crc = u32(offset + 16), packed = u32(offset + 20), unpacked = u32(offset + 24);
    const nameLength = u16(offset + 28), filenameEnd = offset + 46 + nameLength;
    const next = filenameEnd + u16(offset + 30) + u16(offset + 32);
    const mode = (u32(offset + 38) >>> 16) & 0xf000, local = u32(offset + 42);
    if (next > end || (flags & 1) !== 0 || mode === 0xa000 || (method !== 0 && method !== 8)) {
      throw new Error('ZIP 包含不支持的文件项。');
    }
    const name = decoder.decode(input.subarray(offset + 46, filenameEnd));
    if (seen.has(name)) throw new Error('ZIP 包含重复路径。');
    seen.add(name);
    offset = next;
    if ((name === 'layers/' || name === 'extras/') && !unpacked) continue;
    total += unpacked;
    if (!pathAllowed(name) || !unpacked || unpacked > limit(name) || total > EXPANDED_LIMIT) throw new Error(`ZIP 文件无效或过大：${name}`);
    if (local + 30 > start || u32(local) !== 0x04034b50 || u16(local + 8) !== method || u16(local + 26) !== nameLength ||
        decoder.decode(input.subarray(local + 30, local + 30 + nameLength)) !== name) throw new Error('ZIP 文件头与目录不一致。');
    const begin = local + 30 + nameLength + u16(local + 28);
    if (begin + packed > start || (method === 0 && packed !== unpacked)) throw new Error('ZIP 图层数据不完整。');
    const compressed = input.subarray(begin, begin + packed);
    const bytes = method === 0 ? compressed.slice() : await inflate(compressed, unpacked);
    if (crc32(bytes) !== crc) throw new Error(`ZIP 文件校验失败：${name}`);
    files[name] = bytes;
  }
  if (offset !== end || !files['manifest.json']) throw new Error('ZIP 缺少有效的 manifest.json。');
  const manifest = parseBudingManifest(JSON.parse(decoder.decode(files['manifest.json'])));
  delete files['manifest.json'];
  const archive = { manifest, files };
  matchesManifest(archive);
  return archive;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export function decodeBase64(data: string): Uint8Array { return Uint8Array.from(atob(data), ch => ch.charCodeAt(0)); }
