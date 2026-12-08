import { medianRadius, tailAlphaRun } from '../tailProfile';
import { ACTOR_SPACE, parseBudingManifest, type BudingEye, type BudingManifest } from '../budingSkin';
import { alphaBounds, clamp, getColor, hexColor, inpaintPatches, raster, type Color, type PixelPoint, type Raster } from './raster';

export const PARTS = ['leftArm', 'rightArm', 'tail'] as const;
export type Part = typeof PARTS[number];
export type Masks = Record<Part, Uint8Array>;
export type RasterLayers = Record<'torso' | Part, Raster>;
export type RestLayers = Partial<Record<'leftRest' | 'rightRest', Raster>>;
export type Fallback = { paws: boolean; tail: boolean };
const { width, height, centerX, footY } = ACTOR_SPACE;
const point = (x: number, y: number) => ({ x, y });
const LAYER_PATHS = { torso: 'layers/torso.png', leftArm: 'layers/left_arm.png', rightArm: 'layers/right_arm.png', tail: 'layers/tail.png' };
const armRadii = [15, 17, 17, 15, 13, 12, 13, 14, 13];
const stripWidth = 64, stripHeight = 160;
type Joint = BudingManifest['tail']['joints'][number];

export function subdivideTailJoints(joints: readonly Joint[], subdivisions: number): Joint[] {
  const rows: Joint[] = [joints[0]];
  for (let i = 1; i < joints.length; i++) {
    const [a, b] = [joints[i - 1], joints[i]];
    for (let step = 1; step < subdivisions; step++) {
      const t = step / subdivisions;
      rows.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
    rows.push(b);
  }
  return rows;
}

export function safeSkinId(value: string): string {
  const id = value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/g, '').slice(0, 36).replace(/-+$/, '') || 'custom-cat';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id) ? `cat-${id}` : id;
}

export function sampleFur(image: Raster, at: PixelPoint, radius = 5): Color {
  const colors: Color[] = [];
  for (let y = Math.round(at.y) - radius; y <= Math.round(at.y) + radius; y++) {
    for (let x = Math.round(at.x) - radius; x <= Math.round(at.x) + radius; x++) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height || image.data[(y * image.width + x) * 4 + 3] < 200) continue;
      colors.push(getColor(image, x, y));
    }
  }
  if (!colors.length) return [182, 142, 106];
  // Find a common color instead of averaging across different fur stripes.
  const bins = new Map<number, Color[]>();
  for (const color of colors) {
    const key = ((color[0] >> 4) << 8) | ((color[1] >> 4) << 4) | (color[2] >> 4);
    const bucket = bins.get(key) ?? [];
    if (!bins.has(key)) bins.set(key, bucket);
    bucket.push(color);
  }
  const cluster = [...bins.values()].sort((a, b) => b.length - a.length)[0];
  return [0, 1, 2].map(i => cluster.reduce((sum, color) => sum + color[i], 0) / cluster.length) as Color;
}

function rowRuns(image: Raster, y: number): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  for (let x = 0; x <= image.width; x++) {
    if (x < image.width && image.data[(y * image.width + x) * 4 + 3] > 55) {
      if (start < 0) start = x;
    } else if (start >= 0) {
      if (x - start >= 4) runs.push([start, x]);
      start = -1;
    }
  }
  return runs;
}

function tailChain(image: Raster, bodyX: number, top: number, bottom: number, headWidth: number): { joints: Joint[]; detected: boolean } {
  const rows: Array<{ y: number; right?: [number, number]; left?: [number, number] }> = [];
  for (let y = Math.max(1, Math.round(top + 25)); y < Math.min(image.height - 2, bottom - 4); y++) {
    const runs = rowRuns(image, y);
    if (runs.length < 2) continue;
    const body = runs.find(([l, r]) => l <= bodyX && r >= bodyX);
    if (!body) continue;
    const right = runs.find(([l, r]) => l > body[1] && r > bodyX + headWidth * .52);
    const left = runs.find(([l, r]) => r < body[0] && l < bodyX - headWidth * .52);
    if (right || left) rows.push({ y, right, left });
  }
  const side = rows.filter(row => row.right).length >= rows.filter(row => row.left).length ? 'right' : 'left';
  const tail = rows.filter(row => row[side]);
  const detected = tail.length > 17;
  if (!detected) {
    const rootY = clamp(bottom - 10, 36, image.height - 2);
    const high = Math.max(1, rootY - Math.min(120, Math.max(24, (bottom - top) * .59)));
    const joints = Array.from({ length: 6 }, (_, i): Joint => {
      const t = i / 5, y = high + (rootY - high) * t;
      const x = clamp(bodyX + headWidth * (.92 - .45 * t) + Math.sin(t * Math.PI) * 16, 14, image.width - 15);
      const radius = 9 + Math.sin(t * Math.PI) * 3;
      return [y, x - radius, x + radius];
    });
    return { joints, detected };
  }
  const joints = Array.from({ length: 7 }, (_, i): Joint => {
    const row = tail[Math.round((tail.length - 1) * i / 6)];
    const [left, right] = row[side]!;
    return [row.y, Math.max(0, left - 2), Math.min(image.width, right + 2)];
  });
  const first = tail[0].y, last = joints[joints.length - 1];
  const tipScan = Math.max(Math.round(top + 20), first - 14);
  for (let y = tipScan; y < first; y++) {
    const sample = rowRuns(image, y).find(([l, r]) =>
      r >= joints[0][1] && l <= joints[0][2] && (side === 'right' ? l >= bodyX + headWidth * .4 : r <= bodyX - headWidth * .4));
    if (sample) { joints.unshift([y, Math.max(0, sample[0] - 2), Math.min(image.width, sample[1] + 2)]); break; }
  }
  if (last[0] < bottom - 9) {
    const y = Math.min(bottom - 4, last[0] + 32);
    const shift = (side === 'right' ? -1 : 1) * Math.min(13, (y - last[0]) * .38);
    joints.push([y, clamp(last[1] + shift, 0, image.width - 4), clamp(last[2] + shift, 4, image.width)]);
  }
  return { joints, detected };
}

function guessEye(image: Raster, x: number, y: number, radius: number): BudingEye {
  let total = 0, cx = 0, cy = 0;
  const span = Math.max(5, radius * 1.35);
  for (let yy = Math.max(0, Math.floor(y - span)); yy < Math.min(image.height, y + span); yy++) {
    for (let xx = Math.max(0, Math.floor(x - span)); xx < Math.min(image.width, x + span); xx++) {
      const i = (yy * image.width + xx) * 4, [r, g, b] = image.data.subarray(i, i + 3);
      if (image.data[i + 3] < 215 || r - b < 28 || g < b + 9) continue;
      const weight = (r - b - 28) * (1 + .18 * (1 - Math.hypot(xx - x, yy - y) / span));
      total += weight; cx += weight * xx; cy += weight * yy;
    }
  }
  if (total > 50) {
    x = clamp(cx / total, x - radius * .6, x + radius * .6);
    y = clamp(cy / total, y - radius * .6, y + radius * .6);
  }
  return {
    ellipse: [x, y, radius, radius * .86], tilt: 0,
    travel: [radius * .33, radius * .24],
    lidColor: hexColor(sampleFur(image, point(x, y - radius - 4))),
    iris: [hexColor(sampleFur(image, point(x + radius * .55, y), 2)), '#b28556'],
  };
}

export function guessManifest(image: Raster, id: string, name: string): { manifest: BudingManifest; hasTail: boolean } {
  const bounds = alphaBounds(image);
  if (!bounds) throw new Error('画布上没有可拆分的主体。');
  const span = bounds.height, foot = clamp(bounds.bottom, 36, height - 1);
  const top = clamp(bounds.top, 0, foot - 28), axis = clamp(centerX, bounds.left + 3, bounds.right - 3);
  const faceRow = clamp(Math.round(top + span * .27), 0, height - 1);
  const face = rowRuns(image, faceRow).find(([a, b]) => a <= axis && b >= axis);
  const headWidth = clamp(face ? face[1] - face[0] : span * .42, 20, width - 8);
  const profile = armRadii.map((radius, i) => ({ y: i / (armRadii.length - 1), left: 0, right: 1, radius: radius * clamp(span / 232, .55, 1.35) }));
  const arm = (side: -1 | 1) => ({
    shoulder: point(clamp(axis + side * headWidth * .29, 4, width - 4), clamp(top + span * .52, top + 4, foot - 10)),
    rest: point(clamp(axis + side * headWidth * .145, 4, width - 4), foot - 3),
    width: .9, profile,
  });
  const inferred = tailChain(image, axis, top, foot, headWidth);
  const last = inferred.joints[inferred.joints.length - 1];
  const eyeY = top + span * .232, radius = clamp(headWidth * .115, 3, 15);
  const manifest: BudingManifest = {
    schemaVersion: 2, id: safeSkinId(id), name: name.trim() || '我的猫',
    canvas: { width, height, centerX, footY },
    head: { center: point(axis, top + span * .17), headWidth, earTopY: top, headphonesY: clamp(eyeY + 5, 0, height) },
    eyes: [guessEye(image, axis - headWidth * .19, eyeY, radius), guessEye(image, axis + headWidth * .19, eyeY, radius)],
    arms: { left: arm(-1), right: arm(1), shoulderBlend: 8, deskSpread: [1, 1], gamepadSpread: 6,
      leanBias: 21, wideLeanBias: 32, leanAngle: .05, tabletYOffset: 0,
      wideMouse: { x: -11, y: -22 }, wideTablet: { x: -10, y: -40 } },
    tail: { root: point((last[1] + last[2]) / 2, last[0]), joints: subdivideTailJoints(inferred.joints, 4),
      shaftEndY: inferred.joints[inferred.joints.length - 2][0], frontThreshold: .25 },
    layers: { ...LAYER_PATHS }, preview: 'preview.png',
  };
  return { manifest: parseBudingManifest(manifest), hasTail: inferred.detected };
}

function limbAxis(arm: BudingManifest['arms']['left']) {
  const dx = arm.rest.x - arm.shoulder.x, dy = arm.rest.y - arm.shoulder.y;
  const length = Math.max(1, Math.hypot(dx, dy));
  return { length, ux: dx / length, uy: dy / length, nx: dy / length, ny: -dx / length };
}

function sectionAt(t: number, profile: BudingManifest['arms']['left']['profile']) {
  const high = profile.findIndex(row => row.y >= t);
  if (high <= 0) return high === 0 ? profile[0].radius : profile[profile.length - 1].radius;
  const a = profile[high - 1], b = profile[high];
  return a.radius + (b.radius - a.radius) * ((t - a.y) / (b.y - a.y));
}

export function tailSpan(joints: readonly Joint[], y: number): [number, number] | undefined {
  const index = joints.findIndex(row => row[0] >= y);
  if (y < joints[0][0] || index < 0) return;
  if (!index) return [joints[0][1], joints[0][2]];
  const a = joints[index - 1], b = joints[index], t = (y - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function guessMasks(image: Raster, manifest: BudingManifest): Masks {
  const masks = Object.fromEntries(PARTS.map(part => [part, new Uint8Array(image.width * image.height)])) as Masks;
  for (const [part, side, sign] of [['leftArm', 'left', -1], ['rightArm', 'right', 1]] as const) {
    const arm = manifest.arms[side], { nx, ny, ux, uy, length } = limbAxis(arm);
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const index = y * image.width + x;
      if (!image.data[index * 4 + 3] || (x - manifest.canvas.centerX) * sign < 0) continue;
      const px = x - arm.shoulder.x, py = y - arm.shoulder.y;
      const along = px * ux + py * uy, across = px * nx + py * ny;
      const t = along / length;
      if (t < -.025 || t > 1.075) continue;
      const cap = Math.min(1, (t + .025) * 35, (1.075 - t) * 33);
      const radius = sectionAt(clamp(t, 0, 1), arm.profile) * (.93 + .05 * t);
      const outside = across * nx * sign > 0;
      const inset = outside ? 2 * clamp((.97 - t) / .25, 0, 1) : 0;
      masks[part][index] = Math.round(clamp((radius - Math.abs(across) - inset) / 2.2, 0, 1) * cap * 255);
    }
  }
  for (let y = 0; y < image.height; y++) {
    const span = tailSpan(manifest.tail.joints, y);
    if (!span) continue;
    const middle = (span[0] + span[1]) / 2;
    const outer = rowRuns(image, y).find(([l, r]) => l < span[1] && r > span[0] &&
      (middle > manifest.canvas.centerX ? l > manifest.canvas.centerX + 14 : r < manifest.canvas.centerX - 14));
    const left = outer ? Math.min(span[0], outer[0] - 2) : span[0];
    const right = outer ? Math.max(span[1], outer[1] + 2) : span[1];
    for (let x = Math.max(0, Math.ceil(left)); x <= Math.min(image.width - 1, right); x++) {
      const index = y * image.width + x;
      if (image.data[index * 4 + 3]) masks.tail[index] = 255;
    }
  }
  return masks;
}

function automaticStrip(image: Raster, arm: BudingManifest['arms']['left'], mask: Uint8Array): { strip: Raster; profile: typeof arm.profile } {
  const out = raster(stripWidth, stripHeight);
  const { ux, uy, nx, ny, length } = limbAxis(arm);
  const ext = Math.max(...arm.profile.map(row => row.radius)) * 1.25 + 2;
  for (let y = 0; y < out.height; y++) {
    const t = y / (out.height - 1), along = (t * 1.09 - .025) * length;
    for (let x = 0; x < out.width; x++) {
      const a = (x / (out.width - 1) * 2 - 1) * ext;
      const sx = Math.round(arm.shoulder.x + ux * along + nx * a), sy = Math.round(arm.shoulder.y + uy * along + ny * a);
      if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue;
      const i = sy * image.width + sx;
      const dst = (y * out.width + x) * 4;
      out.data.set(image.data.subarray(i * 4, i * 4 + 3), dst);
      out.data[dst + 3] = image.data[i * 4 + 3] * mask[i] / 255;
    }
  }
  const profile = arm.profile.map((row) => {
    const y = Math.round(row.y * (out.height - 1));
    let left = out.width, right = -1;
    for (let yy = Math.max(0, y - 5); yy <= Math.min(out.height - 1, y + 5); yy++) {
      for (let x = 0; x < out.width; x++) if (out.data[(yy * out.width + x) * 4 + 3] > 10) {
        left = Math.min(left, x); right = Math.max(right, x);
      }
    }
    return { ...row, left: right > left ? Math.max(0, (left - 1) / out.width) : .1,
      right: right > left ? Math.min(1, (right + 2) / out.width) : .9 };
  });
  return { strip: out, profile };
}

function coloredPixel(out: Raster, x: number, y: number, primary: Color, stripe: Color, tone: number, alpha: number) {
  const i = (y * out.width + x) * 4;
  const grain = ((((x * 47 + y * 127) % 37) - 18) * .42);
  for (let channel = 0; channel < 3; channel++) {
    out.data[i + channel] = primary[channel] * (1 - tone) + stripe[channel] * tone + grain;
  }
  out.data[i + 3] = clamp(alpha, 0, 1) * 255;
}

function genericStrip(primary: Color, stripe: Color) {
  const out = raster(stripWidth, stripHeight);
  for (let y = 0; y < out.height; y++) {
    const t = y / (out.height - 1), roundEnd = clamp((1 - t) / .13, 0, 1);
    const radius = (23 - 4 * Math.sin(t * Math.PI) + 4 * t) * Math.sqrt(roundEnd * (2 - roundEnd));
    for (let x = 0; x < out.width; x++) {
      const strength = .33 * clamp((Math.sin(t * 33 + Math.abs(x - 31) * .08) + .28) * 2, 0, 1);
      coloredPixel(out, x, y, primary, stripe, strength, (radius - Math.abs(x - 31)) / 1.5);
    }
  }
  return out;
}

function seatedLayer(image: Raster, selection: Uint8Array): Raster {
  const result = raster(image.width, image.height);
  for (let i = 0; i < selection.length; i++) {
    if (!selection[i]) continue;
    const at = i * 4;
    result.data.set(image.data.subarray(at, at + 3), at);
    result.data[at + 3] = image.data[at + 3] * selection[i] / 255;
  }
  return result;
}

function coverPaws(image: Raster, masks: Masks, manifest: BudingManifest) {
  const { width, height } = image;
  const hole = new Uint8Array(width * height);
  // Include old paw outlines in the repair footprint, while keeping the extraction masks editable.
  for (let i = 0; i < hole.length; i++) hole[i] = Math.max(masks.leftArm[i], masks.rightArm[i]);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    if (Math.max(masks.leftArm[i], masks.rightArm[i]) < 45) continue;
    for (const n of [i - 1, i + 1, i - width, i + width]) hole[n] = Math.max(hole[n], 166);
  }
  for (const side of ['left', 'right'] as const) {
    const arm = manifest.arms[side];
    const selected = masks[side === 'left' ? 'leftArm' : 'rightArm'];
    const foot = Math.round(arm.rest.y) * width + Math.round(arm.rest.x);
    if (!selected[foot] && !selected[Math.max(0, foot - width * 5)]) continue;
    const half = clamp(arm.profile[arm.profile.length - 1].radius * 1.03, 5, 27);
    for (let y = Math.max(0, Math.round(arm.rest.y - 25)); y < Math.min(height, arm.rest.y + 9); y++) {
      for (let x = Math.max(0, Math.round(arm.rest.x - half)); x <= Math.min(width - 1, arm.rest.x + half); x++) {
        const i = y * width + x;
        if (hole[i] || Math.abs(x - arm.rest.x) < half - 2) hole[i] = Math.max(hole[i], 244);
      }
    }
  }
  return hole;
}

function fitTailWidths(image: Raster, manifest: BudingManifest) {
  const rows = manifest.tail.joints;
  const tipY = rows[0][0], shaftY = manifest.tail.shaftEndY;
  const span = shaftY - tipY;
  const samples = rows.map(([y, left, right]) => {
    const center = (left + right) * .5;
    return { y, center, width: right - left, run: tailAlphaRun(image, center, y) };
  });
  const shaft = samples.filter(({ y }) => y >= tipY + span * .38 && y <= tipY + span * .88);
  const typical = medianRadius(shaft.map(({ run }) => run ? (run[1] - run[0]) * .5 : 0),
    medianRadius(shaft.map(({ width }) => width * .5), 10));
  // Keep the authored centerline and the original mask. Widths describe the
  // material at the bone, so a painted curl to one side cannot double them.
  manifest.tail.joints = samples.map(({ y, center, width, run }) => {
    const radius = run ? (run[1] - run[0]) * .5 : width * .5;
    const t = clamp((y - tipY) / (span * .35), 0, 1);
    const maxRadius = typical * (1.05 + .32 * t);
    const half = Math.min(center, image.width - center, clamp(radius, .1, maxRadius));
    return [y, center - half, center + half];
  });
}

export function splitLayers(image: Raster, draft: BudingManifest, masks: Masks, fallback: Fallback):
  { layers: RasterLayers; manifest: BudingManifest; rest: RestLayers } {
  const manifest = JSON.parse(JSON.stringify(draft)) as BudingManifest;
  const { width, height } = image;
  const hole = coverPaws(image, masks, manifest), tail = raster(width, height);
  const torso = inpaintPatches(image, hole);
  const rest: RestLayers = fallback.paws ? {} : {
    leftRest: seatedLayer(image, masks.leftArm), rightRest: seatedLayer(image, masks.rightArm),
  };
  const primary = sampleFur(image, manifest.arms.left.rest, 6);
  const stripe = sampleFur(image, manifest.arms.right.shoulder, 8);
  const arms = (['left', 'right'] as const).map(side => {
    const limb = manifest.arms[side];
    const automatic = automaticStrip(image, limb, masks[side === 'left' ? 'leftArm' : 'rightArm']);
    if (!fallback.paws && alphaBounds(automatic.strip)) {
      limb.profile = automatic.profile;
      return automatic.strip;
    }
    limb.profile = limb.profile.map(row => ({ ...row, left: .05, right: .95 }));
    return genericStrip(sampleFur(image, limb.rest, 6), sampleFur(image, limb.shoulder, 6));
  });
  for (let y = 0; y < height; y++) {
    const span = tailSpan(manifest.tail.joints, y);
    for (let x = 0; x < width; x++) {
      const i = y * width + x, offset = i * 4;
      if (masks.tail[i]) {
        tail.data.set(image.data.subarray(offset, offset + 3), offset);
        tail.data[offset + 3] = image.data[offset + 3] * masks.tail[i] / 255;
        torso.data[offset + 3] *= 1 - masks.tail[i] / 255;
      }
      if (hole[i]) {
        const mid = (manifest.arms.left.rest.x + manifest.arms.right.rest.x) / 2;
        const paws = Math.max(8, Math.abs(manifest.arms.right.rest.x - manifest.arms.left.rest.x) * .82);
        const bottomEdge = Math.min(manifest.arms.left.rest.y, manifest.arms.right.rest.y) - 10
          + clamp(Math.abs(x - mid) / paws, 0, 1) ** 2 * 9;
        if (y >= bottomEdge) torso.data[offset + 3] *= 1 - hole[i] / 255 * clamp((y - bottomEdge) / 2, 0, 1);
      }
      if (fallback.tail && span) {
        const [l, r] = span;
        const t = (y - manifest.tail.joints[0][0]) / (manifest.tail.root.y - manifest.tail.joints[0][0]);
        const cap = clamp(t / .11, 0, 1), radius = (r - l) * .5 * Math.sqrt(cap * (2 - cap));
        const a = (radius - Math.abs(x - (l + r) / 2)) / 1.2;
        coloredPixel(tail, x, y, primary, stripe, .37 * clamp(Math.sin(y / 5.7) * 2, 0, 1), a);
      }
    }
  }
  if (!fallback.tail) fitTailWidths(tail, manifest);
  return { manifest, rest, layers: { torso, leftArm: arms[0], rightArm: arms[1], tail } };
}
