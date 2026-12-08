import { releaseCanvas } from '../renderPerformance';
import { invoke } from '@tauri-apps/api/core';
import { ACTOR_SPACE, BUDING_LAYER_KEYS, budingAssetPaths, parseBudingManifest, type BudingManifest, type BudingSkinData } from '../budingSkin';
import { actorSpace } from '../budingSkinSource';
import { buildSkinArchive, decodeBase64, encodeBase64, RawDeflateUnavailable, readSkinArchive, SKIN_ARCHIVE_LIMIT, SKIN_LAYER_LIMIT, type SkinArchive } from './archive';
import { alphaBounds, clamp, cleanIslands, copyRaster, defringe, raster, removeBackground, type Raster } from './raster';
import { guessManifest, guessMasks, safeSkinId, splitLayers, PARTS, type Fallback, type Masks, type Part, type RasterLayers } from './rig';

const { width, height, centerX, footY } = ACTOR_SPACE;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_PIXELS = 24_000_000;
export const EXTRA_NAMES = { sleep: '趴睡', happy: '开心', angry: '生气', scruff: '拎后颈' };
export const native = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const duplicateManifest = (m: BudingManifest): BudingManifest => JSON.parse(JSON.stringify(m));

export interface Placement { scale: number; x: number; y: number }
export interface Extras { [key: string]: Raster }
export interface WorkshopDocument {
  filename: string;
  original: Raster;
  source: Raster;
  input?: { raw: Raster; clean: Raster };
  placement: Placement;
  draft: BudingManifest;
  masks: Masks;
  fallback: Fallback;
  extras: Extras;
  structured: boolean;
  split: boolean;
  layers?: RasterLayers;
  layerReplacements?: Partial<RasterLayers>;
  repaired?: Raster;
}

export function beginMaskStroke(doc: WorkshopDocument, part: Part): WorkshopDocument {
  return { ...doc, masks: { ...doc.masks, [part]: doc.masks[part].slice() },
    structured: false, split: true, repaired: undefined };
}

export function finishAnchorMove(doc: WorkshopDocument, previous: WorkshopDocument, tailMoved = false): void {
  if (doc.structured || doc.split || tailMoved) return;
  doc.masks = guessMasks(doc.source, doc.draft);
  if (doc.fallback.tail && !previous.masks.tail.some(Boolean)) doc.masks.tail.fill(0);
}

export function setLidColor(doc: WorkshopDocument, eye: 0 | 1, color: string): void {
  doc.draft.eyes[eye].lidColor = color;
}

export class DocumentHistory {
  private past: (WorkshopDocument | null)[] = [];
  private future: (WorkshopDocument | null)[] = [];
  clear() { this.past = []; this.future = []; }
  get undoCount() { return this.past.length; }
  get redoCount() { return this.future.length; }
  get undoable() { return this.undoCount > 0; }
  get redoable() { return this.redoCount > 0; }

  capture(doc: WorkshopDocument | null) {
    this.past.push(doc);
    if (this.past.length > 16) this.past.shift();
    this.future = [];
  }
  undo(doc: WorkshopDocument | null) {
    if (!this.undoable) return doc;
    this.future.push(doc);
    return this.past.pop()!;
  }
  redo(doc: WorkshopDocument | null) {
    if (!this.redoable) return doc;
    this.past.push(doc);
    return this.future.pop()!;
  }
}

export function asCanvas(image: Raster): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  return canvas;
}

function drawRaster(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): Raster {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  try {
    draw(ctx);
    return raster(w, h, ctx.getImageData(0, 0, w, h).data);
  } finally { releaseCanvas(canvas); }
}

export async function decodeImage(file: Blob, maxSide = 840) {
  if (file.size > MAX_IMAGE_BYTES) throw new Error('图片不能超过 15 MiB。');
  const url = URL.createObjectURL(file);
  activeUrls.set(url, undefined);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > MAX_PIXELS) throw new Error('图片像素过多。');
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const w = Math.max(1, Math.round(image.naturalWidth * scale)), h = Math.max(1, Math.round(image.naturalHeight * scale));
    return drawRaster(w, h, ctx => ctx.drawImage(image, 0, 0, w, h));
  } finally {
    revokeUrl(url);
  }
}

function fitted(input: Raster, clean: Raster, placement: Placement) {
  const bounds = alphaBounds(clean);
  if (!bounds || bounds.width < 8 || bounds.height < 14) throw new Error('去底后没有找到完整的猫咪。请降低容差或恢复原图。');
  const band = Math.max(3, Math.floor(bounds.height * .045));
  let left = clean.width, right = -1;
  for (let y = Math.max(bounds.top, bounds.bottom - band); y <= bounds.bottom; y++) {
    for (let x = bounds.left; x <= bounds.right; x++) if (clean.data[(y * clean.width + x) * 4 + 3] > 75) {
      left = Math.min(left, x); right = Math.max(right, x);
    }
  }
  const axis = right > left ? (left + right) / 2 : (bounds.left + bounds.right) / 2;
  const scale = Math.min(234 / bounds.height, 302 / bounds.width) * placement.scale;
  const x = centerX - axis * scale + placement.x, y = footY - bounds.bottom * scale + placement.y;
  return drawRaster(width, height, ctx => ctx.drawImage(asCanvas(input), x, y, input.width * scale, input.height * scale));
}

export function reposition(doc: WorkshopDocument, placement: Placement): WorkshopDocument {
  const scale = placement.scale / doc.placement.scale;
  const x = centerX + placement.x - (centerX + doc.placement.x) * scale;
  const y = footY + placement.y - (footY + doc.placement.y) * scale;
  const transform = (image: Raster) =>
    drawRaster(width, height, ctx => ctx.drawImage(asCanvas(image), x, y, width * scale, height * scale));
  const source = doc.input ? fitted(doc.input.clean, doc.input.clean, placement) : transform(doc.source);
  const original = doc.input ? fitted(doc.input.raw, doc.input.clean, placement) : transform(doc.original);
  const { manifest, hasTail } = guessManifest(source, doc.draft.id, doc.draft.name);
  const masks = doc.split ? { ...doc.masks } : guessMasks(source, manifest);
  if (doc.split) {
    for (const part of PARTS) {
      const mask = new Uint8Array(width * height);
      for (let row = 0; row < height; row++) {
        const sy = Math.floor((row + .5 - y) / scale);
        if (sy < 0 || sy >= height) continue;
        for (let col = 0; col < width; col++) {
          const sx = Math.floor((col + .5 - x) / scale);
          if (sx >= 0 && sx < width) mask[row * width + col] = doc.masks[part][sy * width + sx];
        }
      }
      masks[part] = mask;
    }
  } else if (!hasTail) masks.tail.fill(0);
  return { ...doc, source, original, draft: manifest, masks, placement, structured: false,
    fallback: { paws: doc.fallback.paws, tail: doc.split ? doc.fallback.tail : !hasTail }, layers: undefined, repaired: undefined,
    layerReplacements: doc.layerReplacements ? { ...doc.layerReplacements,
      ...(doc.layerReplacements.torso && { torso: transform(doc.repaired ?? doc.layerReplacements.torso) }),
      ...(doc.layerReplacements.tail && { tail: transform(doc.layerReplacements.tail) }),
    } : undefined };
}

function normalizeLayer(image: Raster, manifest: BudingManifest) {
  const { scale, x, y } = actorSpace(manifest);
  return drawRaster(width, height, ctx => ctx.drawImage(asCanvas(image), x, y, manifest.canvas.width * scale, manifest.canvas.height * scale));
}

function canonical(manifest: BudingManifest): BudingManifest {
  const { position, scale, x, y } = actorSpace(manifest);
  const m = duplicateManifest(manifest);
  const limitPoint = (value: { x: number; y: number }) => {
    const p = position(value);
    return { x: clamp(p.x, 0, width - 1), y: clamp(p.y, 0, height - 1) };
  };
  m.canvas = { ...ACTOR_SPACE };
  m.head = { center: limitPoint(m.head.center), earTopY: clamp(m.head.earTopY * scale + y, 0, footY),
    headWidth: clamp(m.head.headWidth * scale, 12, width), headphonesY: clamp(m.head.headphonesY * scale + y, 0, height) };
  m.eyes = m.eyes.map(eye => ({
    ...eye, ellipse: [clamp(eye.ellipse[0] * scale + x, 0, width), clamp(eye.ellipse[1] * scale + y, 0, height),
      Math.max(.5, eye.ellipse[2] * scale), Math.max(.5, eye.ellipse[3] * scale)],
    travel: [eye.travel[0] * scale, eye.travel[1] * scale],
  })) as unknown as BudingManifest['eyes'];
  for (const side of ['left', 'right'] as const) {
    const arm = m.arms[side];
    arm.shoulder = limitPoint(arm.shoulder);
    arm.rest = limitPoint(arm.rest);
    arm.profile = arm.profile.map(row => ({ ...row, radius: Math.max(1, row.radius * scale) }));
  }
  for (const key of ['shoulderBlend', 'gamepadSpread', 'leanBias', 'wideLeanBias', 'tabletYOffset'] as const) m.arms[key] *= scale;
  m.arms.deskSpread = [m.arms.deskSpread[0] * scale, m.arms.deskSpread[1] * scale];
  if (m.arms.typingSpan) m.arms.typingSpan = clamp(m.arms.typingSpan * scale, 32, 512);
  for (const key of ['wideMouse','wideTablet'] as const) {
    const offset = m.arms[key];
    if (offset) m.arms[key] = { x: offset.x * scale, y: offset.y * scale };
  }
  m.tail.root = limitPoint(m.tail.root);
  const minY = m.tail.joints[0][0] * scale + y;
  const maxY = m.tail.joints[m.tail.joints.length - 1][0] * scale + y;
  const targetTop = clamp(minY, 0, height - 3), targetEnd = clamp(maxY, targetTop + 2, height);
  const mapY = (row: number) => targetTop + (targetEnd - targetTop) * ((row * scale + y - minY) / (maxY - minY));
  m.tail.shaftEndY = mapY(m.tail.shaftEndY);
  m.tail.joints = m.tail.joints.map(([row, a, b]) => [
    mapY(row), clamp(a * scale + x, 0, width - 1), clamp(b * scale + x, clamp(a * scale + x, 0, width - 1) + .01, width),
  ]);
  return parseBudingManifest(m);
}

function reassemble(layers: RasterLayers, draft: BudingManifest) {
  return drawRaster(width, height, ctx => {
    ctx.drawImage(asCanvas(layers.tail), 0, 0);
    ctx.drawImage(asCanvas(layers.torso), 0, 0);
    for (const side of ['left', 'right'] as const) {
      const arm = draft.arms[side], dx = arm.rest.x - arm.shoulder.x, dy = arm.rest.y - arm.shoulder.y;
      const strip = asCanvas(layers[side === 'left' ? 'leftArm' : 'rightArm']);
      const radius = Math.max(...arm.profile.map(row => row.radius));
      ctx.save();
      ctx.translate(arm.shoulder.x, arm.shoulder.y);
      ctx.rotate(Math.atan2(-dx, dy));
      if (arm.mirror) ctx.scale(-1, 1);
      ctx.drawImage(strip, -radius, 0, radius * 2, Math.max(3, Math.hypot(dx, dy) + 4));
      ctx.restore();
    }
  });
}

async function openZip(file: File): Promise<SkinArchive> {
  if (file.size > SKIN_ARCHIVE_LIMIT) throw new Error('皮肤包不能超过 6 MiB。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return await readSkinArchive(bytes);
  } catch (error) {
    if (!(error instanceof RawDeflateUnavailable) || !native) throw error;
    const decoded = await invoke<BudingSkinData>('read_workshop_skin', { archive: encodeBase64(bytes) });
    return { manifest: parseBudingManifest(decoded.manifest),
      files: Object.fromEntries(Object.entries(decoded.files).map(([name, data]) => [name, decodeBase64(data)])) };
  }
}

export function clipboardImage(data: Pick<DataTransfer, 'items' | 'files'> | null): File | undefined {
  const supported = (type: string) => /^image\/(png|jpeg|webp)$/i.test(type);
  for (const item of Array.from(data?.items ?? [])) {
    if (item.kind === 'file' && supported(item.type)) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  return Array.from(data?.files ?? []).find(file => supported(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name));
}

export async function openDocument(file: File, tolerance: number): Promise<WorkshopDocument> {
  const placement = { scale: 1, x: 0, y: 0 };
  if (/\.budingcat$/i.test(file.name) || file.type === 'application/zip') {
    const { manifest, files } = await openZip(file);
    const get = async (path: string, normalize: boolean) => {
      const image = await decodeImage(new Blob([Uint8Array.from(files[path])]), normalize ? 840 : 500);
      return normalize ? normalizeLayer(image, manifest) : image;
    };
    const [torso, tail, leftArm, rightArm, extras] = await Promise.all([
      get(manifest.layers.torso, true), get(manifest.layers.tail, true),
      get(manifest.layers.leftArm, false), get(manifest.layers.rightArm, false),
      Promise.all(Object.entries(manifest.extras ?? {}).map(async ([key, path]) => [key, await get(path, true)] as const)),
    ]);
    const draft = canonical(manifest), layers = { torso, tail, leftArm, rightArm };
    const source = reassemble(layers, draft);
    return { filename: file.name, original: source, source, placement, draft,
      masks: guessMasks(source, draft), fallback: { paws: false, tail: false }, extras: Object.fromEntries(extras),
      structured: true, split: true, layers };
  }
  const raw = await decodeImage(file);
  const clean = defringe(cleanIslands(removeBackground(raw, tolerance)));
  const original = fitted(raw, clean, placement), source = fitted(clean, clean, placement);
  const filename = file.name.replace(/\.[^.]+$/, '').trim();
  const id = safeSkinId(filename) === 'custom-cat' ? 'diy-' + Date.now().toString(36) : safeSkinId(filename) + '-diy';
  const { manifest, hasTail } = guessManifest(source, safeSkinId(id), [...filename].slice(0, 40).join('') || '我的猫');
  const masks = guessMasks(source, manifest);
  if (!hasTail) masks.tail.fill(0);
  return { filename: file.name, original, source, input: { raw, clean }, placement, draft: manifest,
    masks, fallback: { paws: false, tail: !hasTail }, extras: {}, structured: false, split: false };
}

export function assembly(doc: WorkshopDocument): { layers: RasterLayers; manifest: BudingManifest; extras: Extras } {
  const parts = doc.layers && doc.structured
    ? { layers: doc.layers, manifest: duplicateManifest(doc.draft), rest: {} }
    : splitLayers(doc.source, doc.draft, doc.masks, doc.fallback);
  const extras = { ...doc.extras, ...parts.rest };
  if (doc.layerReplacements) {
    parts.layers = { ...parts.layers, ...doc.layerReplacements };
    // An idle-only rest overlay would hide the new strip and bring the old paw back.
    if (doc.layerReplacements.leftArm) delete extras.leftRest;
    if (doc.layerReplacements.rightArm) delete extras.rightRest;
  }
  if (doc.repaired) parts.layers = { ...parts.layers, torso: doc.repaired };
  return { layers: parts.layers, manifest: parts.manifest, extras };
}

function checkLayerSize(image: Pick<Raster, 'width' | 'height'>, expected: Pick<Raster, 'width' | 'height'>) {
  if (image.width !== expected.width || image.height !== expected.height) {
    throw new Error(`请保留图层画布尺寸 ${expected.width} × ${expected.height} px，当前为 ${image.width} × ${image.height} px。`);
  }
}

export function replaceLayer(doc: WorkshopDocument, key: keyof RasterLayers, image: Raster, expected: Raster): WorkshopDocument {
  checkLayerSize(image, expected);
  if (!alphaBounds(image)) throw new Error('替换 PNG 不能是全透明图。');
  return { ...doc, layerReplacements: { ...doc.layerReplacements, [key]: image },
    repaired: key === 'torso' ? undefined : doc.repaired };
}

export async function decodeLayerPng(file: Blob, expected: Raster) {
  if (file.size > SKIN_LAYER_LIMIT) throw new Error('单层 PNG 不能超过 3 MiB。');
  const header = new DataView(await file.slice(0, 24).arrayBuffer());
  if (header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) throw new Error('请选择有效的 PNG 图层。');
  checkLayerSize({ width: header.getUint32(16), height: header.getUint32(20) }, expected);
  return decodeImage(file, Math.max(expected.width, expected.height));
}

export async function extraFromFile(file: File): Promise<Raster> {
  const image = await decodeImage(file);
  if (!alphaBounds(image) || !image.data.some((value, i) => i % 4 === 3 && value < 20)) throw new Error('增强层需要带透明背景的图片。');
  if (Math.abs(image.width / image.height - width / height) < .04) {
    return drawRaster(width, height, ctx => ctx.drawImage(asCanvas(image), 0, 0, width, height));
  }
  return fitted(image, image, { scale: 1, x: 0, y: 0 });
}

async function png(image: Raster): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    const canvas = asCanvas(image);
    canvas.toBlob(value => {
      releaseCanvas(canvas);
      if (value) resolve(value);
      else reject(new Error('图层编码失败。'));
    }, 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

function makePreview(image: Raster) {
  const b = alphaBounds(image);
  if (!b) throw new Error('无法生成角色预览。');
  const s = Math.min(224 / b.width, 224 / b.height), w = b.width * s, h = b.height * s;
  return drawRaster(256, 256, ctx => ctx.drawImage(asCanvas(image), b.left, b.top, b.width, b.height, (256 - w) / 2, (256 - h) / 2, w, h));
}

export async function encodeDocument(doc: WorkshopDocument, parts = assembly(doc)): Promise<SkinArchive> {
  const { layers } = parts;
  const manifest = duplicateManifest(parts.manifest);
  const rasters: Record<string, Raster> = {};
  for (const name of BUDING_LAYER_KEYS) {
    if (!alphaBounds(layers[name])) throw new Error(`图层为空：${name}。可补画遮罩或启用通用部件。`);
    const path = `layers/${name.replace(/[A-Z]/g, char => '_' + char.toLowerCase())}.png`;
    manifest.layers[name] = path;
    rasters[path] = layers[name];
  }
  manifest.preview = 'preview.png';
  rasters[manifest.preview] = makePreview(doc.layerReplacements ? reassemble(layers, manifest) : doc.source);
  manifest.extras = {};
  for (const [key, value] of Object.entries(parts.extras)) {
    if (!alphaBounds(value)) continue;
    const path = `extras/${key.replace(/[A-Z]/g, char => '-' + char.toLowerCase())}.png`;
    manifest.extras[key] = path;
    rasters[path] = value;
  }
  return { manifest: parseBudingManifest(manifest),
    files: Object.fromEntries(await Promise.all(budingAssetPaths(manifest).map(async path => [path, await png(rasters[path])]))) };
}

export function asSkinData(archive: SkinArchive): BudingSkinData {
  return { manifest: archive.manifest,
    files: Object.fromEntries(Object.entries(archive.files).map(([name, bytes]) => [name, encodeBase64(bytes)])) };
}

export async function saveArchive(archive: SkinArchive, bytes = buildSkinArchive(archive)) {
  if (native) return invoke<string>('save_workshop_export', { archive: encodeBase64(bytes) });
  return download(bytes, 'application/zip', `${archive.manifest.id}.budingcat`);
}

export async function saveLayerPng(id: string, key: keyof RasterLayers, layer: Raster) {
  const bytes = await png(layer);
  if (native) return invoke<string>('save_workshop_layer_png', { id, layer: key, png: encodeBase64(bytes) });
  const name = key.replace(/[A-Z]/g, char => '-' + char.toLowerCase());
  return download(bytes, 'image/png', `${id}-${name}.png`);
}

const activeUrls = new Map<string, number | undefined>();

function revokeUrl(url: string): void {
  window.clearTimeout(activeUrls.get(url));
  activeUrls.delete(url);
  URL.revokeObjectURL(url);
}

export function releaseWorkshopUrls(): void {
  for (const url of activeUrls.keys()) revokeUrl(url);
}

function download(bytes: Uint8Array, type: string, filename: string) {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  activeUrls.set(url, window.setTimeout(() => revokeUrl(url), 3000));
  return link.download;
}
