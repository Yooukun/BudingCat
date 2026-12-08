import { ACTOR_SPACE, type BudingManifest } from './budingSkin';
import { BudingRigRenderer, type MeshFace } from './budingRigRenderer';
import { medianRadius, tailAlphaRun } from './tailProfile';
import { releaseCanvas } from './renderPerformance';
import type { BudingPoint } from './budingTexture';

export interface BudingTailReach {
  target: BudingPoint;
  destination?: BudingPoint;
  amount: number;
  impact?: number;
  cue?: 'thump';
}

type TailManifest = BudingManifest['tail'];
type Row = TailManifest['joints'][number];
type TailLayer = 'whole' | 'root' | 'front';

const SWAY_LIMIT = 5;
const SWAY_STEP = .5;
const SWAY_PHASES = 2 * SWAY_LIMIT / SWAY_STEP + 1;
const ATLAS_COLUMNS = 7;
const SWAY_PADDING_X = 9;
const SWAY_PADDING_Y = 6;
const REACH_BLEND = .25;

function cubic(a: BudingPoint, b: BudingPoint, c: BudingPoint, d: BudingPoint, t: number): BudingPoint {
  const u = 1 - t;
  return {
    x: a.x * u ** 3 + 3 * b.x * t * u ** 2 + 3 * c.x * t ** 2 * u + d.x * t ** 3,
    y: a.y * u ** 3 + 3 * b.y * t * u ** 2 + 3 * c.y * t ** 2 * u + d.y * t ** 3,
  };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const unit = (v: number) => Math.max(0, Math.min(1, v));
const lerp = (a: BudingPoint, b: BudingPoint, t: number): BudingPoint => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) });
const normal = (a: BudingPoint, b: BudingPoint): BudingPoint => {
  const x = b.x - a.x, y = b.y - a.y;
  const length = Math.hypot(x, y);
  return length > 1e-6 ? { x: -y / length, y: x / length } : { x: 1, y: 0 };
};

function resample(points: readonly BudingPoint[], segments: number) {
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const length = distances.at(-1)!;
  let next = 1;
  const samples = Array.from({ length: segments + 1 }, (_, i) => {
    if (i === 0 || i === segments) return points[i === 0 ? 0 : points.length - 1];
    const distance = length * i / segments;
    while (next < distances.length - 1 && distances[next] < distance) next++;
    const span = distances[next] - distances[next - 1];
    return lerp(points[next - 1], points[next], span > 0 ? (distance - distances[next - 1]) / span : 0);
  });
  return { samples, length };
}

function roundGuide(points: BudingPoint[], passes: number) {
  // Round the guide before taking normals. Keep the attachment and key contact pinned.
  for (let pass = 0; pass < passes; pass++) {
    const last = points.length - 1;
    points = points.map((p, i) => i === 0 || i === last ? p : lerp(p, {
      x: (points[i - 1].x + points[i + 1].x) * .5,
      y: (points[i - 1].y + points[i + 1].y) * .5,
    }, .68));
  }
  return points;
}

function crossingSections(edges: readonly BudingPoint[][]): Set<number> {
  const last = edges.length - 1;
  const section = (i: number) => i <= last ? i : 2 * last + 1 - i;
  const point = (i: number) => edges[section(i)][i <= last ? 0 : 1];
  const side = (a: BudingPoint, b: BudingPoint, c: BudingPoint) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const crossings = new Set<number>();
  const count = edges.length * 2;
  for (let i = 0; i < count - 2; i++) {
    const a = point(i), b = point(i + 1);
    const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
    const top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y);
    for (let j = i + 2; j < count - (i === 0 ? 1 : 0); j++) {
      const k = (j + 1) % count;
      const c = point(j), d = point(k);
      if (Math.max(c.x, d.x) <= left || Math.min(c.x, d.x) >= right ||
        Math.max(c.y, d.y) <= top || Math.min(c.y, d.y) >= bottom) continue;
      if (side(a, b, c) * side(a, b, d) >= -1e-6 || side(c, d, a) * side(c, d, b) >= -1e-6) continue;
      for (const index of [i, i + 1, j, k]) crossings.add(section(index));
    }
  }
  return crossings;
}

type TailMesh = { points: BudingPoint[]; faces: MeshFace[]; seam: number };

const tailPixels = new WeakMap<HTMLCanvasElement, ImageData>();

function readTailPixels(image: HTMLCanvasElement) {
  const cached = tailPixels.get(image);
  if (cached) return cached;
  const pixels = image.getContext?.('2d')?.getImageData(0, 0, image.width, image.height);
  if (pixels) tailPixels.set(image, pixels);
  return pixels;
}

function paintedBounds(image: HTMLCanvasElement, rows: TailManifest['joints']) {
  const { width, height } = ACTOR_SPACE;
  const rgba = readTailPixels(image)?.data;
  let left = image.width, right = 0, top = image.height, bottom = 0;
  if (rgba) {
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (!rgba[(y * image.width + x) * 4 + 3]) continue;
        left = Math.min(left, x);
        right = Math.max(right, x + 1);
        top = Math.min(top, y);
        bottom = y + 1;
      }
    }
  }
  const sx = width / image.width, sy = height / image.height;
  return {
    left: Math.max(0, Math.min(left * sx, ...rows.map(row => row[1])) - 2),
    right: Math.min(width, Math.max(right * sx, ...rows.map(row => row[2])) + 2),
    top: Math.min(top * sy, rows[0][0]) - 2,
    bottom: Math.max(bottom * sy, rows.at(-1)![0]) + 2,
  };
}

function torsoSide(torso: HTMLCanvasElement | undefined, hipY: number, side: 1 | -1) {
  const brush = torso?.getContext('2d');
  if (!brush || !torso?.width || !torso.height) return;
  const sx = torso.width / ACTOR_SPACE.width, sy = torso.height / ACTOR_SPACE.height;
  const top = Math.max(0, Math.floor((hipY - 66) * sy));
  const bottom = Math.min(torso.height, Math.ceil((hipY + 74) * sy));
  if (bottom <= top) return;
  const { data } = brush.getImageData(0, top, torso.width, bottom - top);
  const edge = new Float32Array(bottom - top).fill(NaN);
  for (let y = 0; y < edge.length; y++) {
    const start = side === 1 ? torso.width - 1 : 0;
    for (let x = start; x >= 0 && x < torso.width; x -= side) {
      if (data[(y * torso.width + x) * 4 + 3] < 72) continue;
      edge[y] = x / sx;
      break;
    }
  }
  return (p: BudingPoint) => edge[Math.round(p.y * sy) - top];
}

export class BudingTail {
  private readonly root: BudingPoint;
  private readonly side: 1 | -1;
  private readonly rootInset: number;
  private readonly rootRadius: number;
  private readonly activeRadii: number[];
  private readonly rest: BudingPoint[];
  private readonly texture: Row[];
  private readonly capDepth: number;
  private readonly idleBounds: ReturnType<typeof paintedBounds>;
  private readonly idleTexture: Row[];
  private readonly idleCenters: BudingPoint[];
  private readonly hipEdge?: (p: BudingPoint) => number | undefined;
  private readonly swayBounds: { x: number; y: number; width: number; height: number };
  private swayAtlas?: CanvasRenderingContext2D;
  private readonly paintedPhases = new Uint8Array(SWAY_PHASES);
  private lastMesh?: { key: string; mesh: TailMesh };

  constructor(private readonly image: HTMLCanvasElement, private readonly art: TailManifest, private readonly density: number,
    torso?: HTMLCanvasElement) {
    const rows = art.joints;
    const tipY = rows[0][0];
    const baseY = rows.at(-1)![0];
    const sampleRow = (y: number): Row => {
      const next = Math.max(1, y >= baseY ? rows.length - 1 : rows.findIndex(row => row[0] >= y));
      const [a, b] = [rows[next - 1], rows[next]];
      const t = unit((y - a[0]) / (b[0] - a[0]));
      return [y, mix(a[1], b[1], t), mix(a[2], b[2], t)];
    };
    this.capDepth = Math.min(8, rows[1][0] - tipY);
    const contactY = tipY + this.capDepth;
    const pixels = readTailPixels(image);
    const sx = image.width / ACTOR_SPACE.width, sy = image.height / ACTOR_SPACE.height;
    const paintedRun = ([y, lo, hi]: Row) => pixels && tailAlphaRun(pixels, (lo + hi) * .5 * sx, y * sy);
    const shaftLength = art.shaftEndY - tipY;
    const shaftSamples = Array.from({ length: 11 }, (_, i) => sampleRow(tipY + shaftLength * (.38 + .49 * i / 10)));
    const shaftRadius = medianRadius(shaftSamples.map(row => {
      const run = paintedRun(row);
      return run ? (run[1] - run[0]) / (2 * sx) : (row[2] - row[1]) * .5;
    }), 10);
    const shaft = sampleRow(art.shaftEndY);
    this.rootRadius = Math.max(shaftRadius * .80, Math.min((shaft[2] - shaft[1]) * .5, shaftRadius * 1.2));
    this.side = art.root.x >= ACTOR_SPACE.centerX ? 1 : -1;
    this.rootInset = Math.min(35, Math.max(12, this.rootRadius * 1.4 + 5));
    this.hipEdge = torsoSide(torso, art.root.y, this.side);
    const edge = this.hipEdge?.(art.root);
    const anchor = edge !== undefined && Number.isFinite(edge) && (art.root.x - edge) * this.side > 5 ? edge : art.root.x;
    this.root = { x: anchor - this.side * this.rootInset, y: art.root.y - Math.min(5, this.rootRadius * .3) };
    const guide = [this.root];
    const shoulder = Math.max(14, this.rootInset * 1.05);
    for (const [y, lo, hi] of [sampleRow(contactY), ...rows.filter(row => row[0] > contactY && row[0] < this.root.y)].reverse()) {
      guide.push({ x: (lo + hi) * .5 - this.side * this.rootInset * unit(1 - (this.root.y - y) / shoulder) ** 2, y });
    }
    const sections = Math.max(30, Math.min(64, Math.ceil((baseY - tipY + this.rootInset) / 3.8)));
    this.rest = resample(guide, sections).samples;
    const blendStart = Math.min(art.shaftEndY - .001, Math.max(contactY, art.shaftEndY - 24));
    this.texture = this.rest.map((_, i) => {
      const y = mix(baseY, contactY, i / sections);
      // Stretch full-width shaft material into the hip. The last source rows
      // were cut against the seated torso and can be only one pixel wide.
      const sourceY = y > blendStart
        ? mix(blendStart, art.shaftEndY, unit((y - blendStart) / (baseY - blendStart))) : y;
      return sampleRow(sourceY);
    });
    this.texture.push(sampleRow(tipY + this.capDepth * .5), rows[0]);
    // A transverse curl can be much longer than it is thick. Fit the
    // connected painted run into the mesh instead of widening its geometry.
    this.activeRadii = this.texture.map(([y, left, right], i) => {
      const fromTip = y - tipY;
      const limit = shaftRadius * mix(1.06, 1.35, unit(fromTip / (shaftLength * .40)));
      const cap = Math.max(.12, Math.sqrt(1 - (1 - unit(fromTip / Math.max(this.capDepth, shaftRadius * .86))) ** 2));
      const run = fromTip < shaftLength * .40 ? paintedRun(this.texture[i]) : undefined;
      if (run && (Math.max(right - left, (run[1] - run[0]) / sx) > 2 * limit)) {
        this.texture[i] = [y, run[0] / sx, run[1] / sx];
      }
      return Math.min((right - left) * .5, limit * cap);
    });
    this.idleBounds = paintedBounds(image, rows);
    const { left, right, top, bottom } = this.idleBounds;
    this.idleTexture = this.rest.map((_, i) => [mix(bottom, tipY, i / sections), left, right]);
    this.idleTexture.push([(tipY + top) * .5, left, right], [top, left, right]);
    this.idleCenters = this.idleTexture.map(([y]) => {
      const [row, l, r] = sampleRow(Math.max(tipY, Math.min(baseY, y)));
      return { x: (l + r) * .5, y: row };
    });
    const x = Math.floor(left) - SWAY_PADDING_X;
    const y = Math.floor(top) - SWAY_PADDING_Y;
    this.swayBounds = {
      x, y,
      width: Math.ceil(right) + SWAY_PADDING_X - x,
      height: Math.ceil(bottom) + SWAY_PADDING_Y - y,
    };
  }

  private idleShift(y: number, sway: number): BudingPoint {
    const top = this.art.joints[0][0], bottom = this.art.joints.at(-1)![0];
    const x = unit((bottom - y) / (bottom - top)) ** 1.65 * sway;
    return { x, y: x * .08 };
  }

  private centerline(sway: number, reach: BudingTailReach) {
    const root = this.root;
    const side = this.side;
    const hip = this.art.root;
    const amount = unit(reach.amount);
    const segments = this.rest.length - 1;
    const flex = (u: number) => u ** 1.65 * sway * (1 - amount);
    const target = reach.target;
    const goal = reach.destination ?? target;
    const across = reach.cue === 'thump' ? 0 : unit(((hip.x - goal.x) * side - 9) / 42);
    const cross = across * across * (3 - 2 * across);
    const bend = Math.max(19, Math.min(34, this.rootRadius * 1.65));
    const belowBelly = ACTOR_SPACE.footY + 17;
    const contact = {
      x: mix(goal.x, target.x, amount),
      y: target.y + Math.max(0, belowBelly - target.y) * (1 - unit((amount - .91) / .09)),
    };
    const deckY = Math.max(belowBelly + 7, contact.y + 1, hip.y + 28);
    const circle = { x: hip.x + side * 22, y: deckY - bend };
    const arcStart = { x: circle.x, y: circle.y - bend };
    const arcEnd = { x: circle.x, y: circle.y + bend };
    const approachSpan = Math.max(26, Math.abs(arcEnd.x - contact.x) * .40);
    const lead = { x: hip.x + side * 11, y: root.y - 6 };
    const nearApproach = { x: target.x + side * Math.max(-16, Math.min(20, (hip.x + side * 20 - target.x) * side * .27)), y: target.y - 33 };
    const steps = segments * 2;
    const nearGuide = Array.from({ length: steps + 1 }, (_, i) => cubic(root,
      { x: hip.x + side * 39, y: root.y - (reach.cue === 'thump' ? 42 : 23) }, nearApproach, target, i / steps));
    const loopGuide = cross > 0 ? resample(Array.from({ length: steps + 1 }, (_, i) => {
      const u = i / steps;
      if (u < .20) return cubic(root, lead, { x: arcStart.x - side * 14, y: arcStart.y }, arcStart, u / .20);
      if (u < .58) {
        const angle = Math.PI * ((u - .20) / .38 - .5);
        return { x: circle.x + side * bend * Math.cos(angle), y: circle.y + bend * Math.sin(angle) };
      }
      return cubic(arcEnd, { x: arcEnd.x - side * approachSpan, y: arcEnd.y },
        { x: contact.x + side * approachSpan * .65, y: contact.y - 5 }, contact, (u - .58) / .42);
    }), segments).samples : this.rest;
    const near = resample(nearGuide, segments).samples;
    const roll = amount * amount * (2 - amount);
    const mid = Math.sin(Math.PI * amount);
    const pose = (to: BudingPoint) => {
      const x = (to.x - root.x) * side, y = to.y - root.y;
      const radians = Math.atan2(y, x);
      return { angle: radians < -Math.PI * .72 ? radians + Math.PI * 2 : radians, length: Math.hypot(x, y) };
    };
    const guide = this.rest.map((p, i) => {
      const u = i / segments;
      if (i === 0) return root;
      // Blend the two routes before rolling the pose around the hip. Straight
      // position blends collapse the strip when adjacent keys use different bends.
      const atRest = pose(p);
      const nearPose = pose(near[i]);
      const crossPose = cross > 0 ? pose(loopGuide[i]) : nearPose;
      const angle = mix(atRest.angle, mix(nearPose.angle, crossPose.angle, cross), mix(amount, roll, cross));
      const distance = mix(atRest.length, mix(nearPose.length, crossPose.length, cross), amount) * (1 - .30 * mid * u * cross);
      const x = root.x + side * Math.cos(angle) * distance;
      const y = root.y + Math.sin(angle) * distance;
      const excess = Math.max(0, y - Math.max(belowBelly + 31, target.y));
      const swayX = flex(u);
      return { x: x + swayX, y: y - excess * mid * .55 * cross + swayX * .08 };
    });
    // Use the actual seated tip for the zero pose and exact cap center for full contact.
    if (amount === 1) guide[segments] = target;
    return guide;
  }

  private mesh(sway: number, reach: BudingTailReach): TailMesh {
    const key = [sway, reach.amount, reach.target.x, reach.target.y, reach.destination?.x, reach.destination?.y, reach.cue].join();
    if (this.lastMesh?.key === key) return this.lastMesh.mesh;
    const count = this.rest.length - 1;
    const raw = resample(this.centerline(sway, reach), count);
    const roughStep = raw.length / count;
    const bendPasses = Math.min(24, Math.max(6, (this.rootRadius / Math.max(1, roughStep)) ** 2));
    const passes = Math.round(mix(2, bendPasses, unit(reach.amount * 6)));
    const { samples: points, length } = resample(roundGuide(raw.samples, passes), count);
    const step = length / count;
    const end = points[count];
    const endNormal = normal(points[count - 1], end);
    for (const fraction of [.5, 1]) points.push({ x: end.x + endNormal.y * this.capDepth * fraction,
      y: end.y - endNormal.x * this.capDepth * fraction });
    const segmentNormals = points.slice(1).map((p, i) => normal(points[i], p));
    const directions = points.map((_, i) => {
      const prev = segmentNormals[Math.max(0, i - 1)];
      const next = segmentNormals[Math.min(segmentNormals.length - 1, i)];
      const x = prev.x + next.x, y = prev.y + next.y;
      const norm = Math.hypot(x, y);
      return norm > 1e-6 ? { x: x / norm, y: y / norm } : next;
    });
    const radii = this.activeRadii.slice();
    // Bound the offset by the local bend radius. This keeps the inner edge
    // moving forward through each cross-section, even on thick DIY rigs.
    for (let i = 1; i <= count; i++) {
      const a = directions[i - 1], b = directions[i];
      const turn = Math.hypot(a.x - b.x, a.y - b.y);
      if (turn < 1e-5) continue;
      const limit = step * .78 / turn;
      radii[i - 1] = Math.min(radii[i - 1], limit);
      radii[i] = Math.min(radii[i], limit);
      // The two triangle windings have opposite radius bounds. Use the
      // actual chord as well as the arc step at a tight turn.
      const dx = points[i].x - points[i - 1].x, dy = points[i].y - points[i - 1].y;
      const wedge = a.x * b.y - a.y * b.x;
      if (wedge > 1e-5) radii[i - 1] = Math.min(radii[i - 1], Math.max(0, b.y * dx - b.x * dy) * .84 / wedge);
      if (wedge < -1e-5) radii[i] = Math.min(radii[i], Math.max(0, a.y * dx - a.x * dy) * .84 / -wedge);
    }
    const sx = this.image.width / ACTOR_SPACE.width, sy = this.image.height / ACTOR_SPACE.height;
    const uv = ([y, l, r]: Row) => [{ x: l * sx, y: y * sy }, { x: r * sx, y: y * sy }];
    const tex = this.texture.map(uv);
    const outline = () => points.map((p, i) => {
      const { x, y } = directions[i];
      const r = radii[i];
      return [{ x: p.x - x * r, y: p.y - y * r }, { x: p.x + x * r, y: p.y + y * r }];
    });
    const featherWidths = () => {
      for (let i = 1; i < radii.length; i++) radii[i] = Math.min(radii[i], radii[i - 1] + step * .55);
      for (let i = radii.length - 2; i >= 0; i--) radii[i] = Math.min(radii[i], radii[i + 1] + step * .55);
    };
    featherWidths();
    let edges = outline();
    // Adjacent winding alone misses contacts between separated parts of a turn.
    // Correct the intersecting strip sections locally, leaving the hip full.
    for (let pass = 0; pass < 5; pass++) {
      const crossings = crossingSections(edges);
      if (!crossings.size) break;
      for (const i of crossings) {
        if (i > 1) radii[i] *= .78;
      }
      featherWidths();
      edges = outline();
    }
    const spacing = Math.max(.01, step);
    let seam = Math.max(2, Math.min(count - 1, Math.round((this.rootInset + this.rootRadius * .26) / spacing)));
    if (this.hipEdge) {
      const lastHipStrip = Math.min(count - 1, Math.round((this.rootInset + this.rootRadius + 22) / spacing));
      // Only check the short attachment around the hip. The later sweep may
      // intentionally cross in front of the torso and must remain visible.
      for (; seam < lastHipStrip; seam++) {
        const clear = edges[seam].every(p => {
          const edge = this.hipEdge!(p);
          return edge === undefined || !Number.isFinite(edge) || (p.x - edge) * this.side > 1;
        });
        if (clear) break;
      }
    }
    const amount = unit(reach.amount / REACH_BLEND);
    const blend = amount ** 2 * (3 - 2 * amount);
    if (blend < 1) {
      // Start at the original horizontal strips. Move both their UVs and the
      // painted edges into the bent mesh, so the slanted root and curled tip
      // never swap textures at the start or end of the action.
      this.idleTexture.forEach((row, i) => {
        const [y, left, right] = row;
        const shift = this.idleShift(y, sway);
        const [l, r] = uv(row);
        tex[i] = [lerp(l, tex[i][0], blend), lerp(r, tex[i][1], blend)];
        edges[i] = [lerp({ x: left + shift.x, y: y + shift.y }, edges[i][0], blend),
          lerp({ x: right + shift.x, y: y + shift.y }, edges[i][1], blend)];
        const center = this.idleCenters[i];
        points[i] = lerp({ x: center.x + shift.x, y: center.y + shift.y }, points[i], blend);
      });
      // The painted tail begins behind the torso. Hand its outside strips
      // forward progressively, keeping one shared strip at the seam.
      seam = Math.round(mix(edges.length - 2, seam, blend));
    }
    const mesh = { points: points.slice(0, count + 1), faces: this.stripFaces(tex, edges), seam };
    this.lastMesh = { key, mesh };
    return mesh;
  }

  public points(sway: number, reach?: BudingTailReach): BudingPoint[] {
    if (reach && reach.amount > 0) return this.mesh(sway, reach).points;
    return this.art.joints.map(([y, lo, hi]) => {
      const shift = this.idleShift(y, sway);
      return { x: (lo + hi) * .5 + shift.x, y: y + shift.y };
    }).reverse();
  }

  public draw(ctx: CanvasRenderingContext2D, sway: number, reach?: BudingTailReach, layer: TailLayer = 'whole'): void {
    if (!this.image.width) return;
    if (reach && reach.amount > 0) {
      this.drawMesh(ctx, sway, reach, layer);
    } else if (layer !== 'front') {
      if (sway === 0 || Math.abs(sway) > SWAY_LIMIT || ctx.globalAlpha !== 1 || !this.drawCachedSway(ctx, sway)) {
        this.drawIdle(ctx, sway);
      }
    }
  }

  get cachePixels(): number {
    const canvas = this.swayAtlas?.canvas;
    return canvas ? canvas.width * canvas.height : 0;
  }

  dispose(): void {
    releaseCanvas(this.swayAtlas?.canvas);
    this.swayAtlas = undefined;
    this.paintedPhases.fill(0);
  }

  private drawCachedSway(ctx: CanvasRenderingContext2D, sway: number): boolean {
    const phase = Math.round((sway + SWAY_LIMIT) / SWAY_STEP);
    const { x, y, width, height } = this.swayBounds;
    const tileWidth = Math.ceil(width * this.density);
    const tileHeight = Math.ceil(height * this.density);
    if (!this.swayAtlas) {
      const canvas = document.createElement('canvas');
      canvas.width = tileWidth * ATLAS_COLUMNS;
      canvas.height = tileHeight * Math.ceil(SWAY_PHASES / ATLAS_COLUMNS);
      const brush = canvas.getContext('2d');
      if (!brush) return false;
      this.swayAtlas = brush;
    }
    const tx = phase % ATLAS_COLUMNS * tileWidth;
    const ty = Math.floor(phase / ATLAS_COLUMNS) * tileHeight;
    if (!this.paintedPhases[phase]) {
      // Paint each small sway once. Keyboard contact and larger gestures use the live mesh.
      const brush = this.swayAtlas;
      brush.save();
      brush.beginPath();
      brush.rect(tx, ty, tileWidth, tileHeight);
      brush.clip();
      const sx = tileWidth / width, sy = tileHeight / height;
      brush.setTransform(sx, 0, 0, sy, tx - x * sx, ty - y * sy);
      this.drawIdle(brush, phase * SWAY_STEP - SWAY_LIMIT);
      brush.restore();
      this.paintedPhases[phase] = 1;
    }
    ctx.drawImage(this.swayAtlas.canvas, tx, ty, tileWidth, tileHeight, x, y, width, height);
    return true;
  }

  private stripFaces(texture: BudingPoint[][], edges: BudingPoint[][]): MeshFace[] {
    const faces: MeshFace[] = [];
    for (let i = 0; i < texture.length - 1; i++) {
      const [a, b] = edges[i], [c, d] = edges[i + 1];
      const [sa, sb] = texture[i], [sc, sd] = texture[i + 1];
      faces.push({ source: [sa, sb, sc], target: [a, b, c] }, { source: [sb, sd, sc], target: [b, d, c] });
    }
    return faces;
  }

  private drawIdle(ctx: CanvasRenderingContext2D, sway: number): void {
    const { width, height } = ACTOR_SPACE;
    if (sway === 0) {
      ctx.drawImage(this.image, 0, 0, width, height);
      return;
    }
    const { left, right, top, bottom } = this.idleBounds;
    const rows = [top, ...this.art.joints.map(row => row[0]), bottom];
    const offsets = rows.map(y => this.idleShift(y, sway));
    // A horizontal translation at each original joint preserves its width
    // and every pixel out to the soft edges of the art.
    const tex = rows.map(y => [left, right].map(x => ({ x: x * this.image.width / width, y: y * this.image.height / height })));
    const edges = rows.map((y, i) => [left, right].map(x => ({ x: x + offsets[i].x, y: y + offsets[i].y })));
    BudingRigRenderer.draw(ctx, this.image, this.stripFaces(tex, edges));
  }

  private drawMesh(ctx: CanvasRenderingContext2D, sway: number, reach: BudingTailReach, layer: TailLayer): void {
    const { faces, seam } = this.mesh(sway, reach);
    // Share one strip at the hip to cover the independently antialiased edges.
    const selection = layer === 'root' ? faces.slice(0, (seam + 1) * 2)
      : layer === 'front' ? faces.slice(seam * 2) : faces;
    BudingRigRenderer.draw(ctx, this.image, selection);
  }
}
