import type { Raster } from './raster';
import { releaseCanvas } from '../renderPerformance';
import { ACTOR_SPACE, type BudingManifest } from '../budingSkin';
import { asCanvas, type WorkshopDocument } from './document';
import { PARTS, type Part, type RasterLayers } from './rig';
import { clamp, raster, type PixelPoint } from './raster';
import { defaultViewport, panViewport, viewportPoint, worldPoint, zoomViewport } from './viewport';

export type ViewMode = 'source' | 'masks' | 'torso' | 'part';
interface Handle {
  position: PixelPoint;
  color: string;
  hint: string;
  label?: string;
  outline?: boolean;
  move: (next: PixelPoint) => void;
}
const { width, height } = ACTOR_SPACE;
const eyeColor = '#295d92', armColor = '#b75e2e', tailColor = '#377950';
export const MASK_COLORS = { leftArm: '#FF2D95', rightArm: '#00D4FF', tail: '#A855F7' } as const;

function maskArtwork(doc: WorkshopDocument, part: Part) {
  const tinted = raster(width, height);
  const outline = new Path2D();
  const active = doc.masks[part];
  const filled = (x: number, y: number) => {
    const i = y * width + x;
    return x >= 0 && y >= 0 && x < width && y < height && active[i] >= 32 && doc.source.data[i * 4 + 3] > 0;
  };
  for (const key of [...PARTS.filter(key => key !== part), part]) {
    const hex = MASK_COLORS[key];
    const rgb = [1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16));
    const mask = doc.masks[key];
    for (let i = 0; i < mask.length; i++) {
      const at = i * 4;
      if (!mask[i] || !doc.source.data[at + 3]) continue;
      tinted.data[at] = rgb[0];
      tinted.data[at + 1] = rgb[1];
      tinted.data[at + 2] = rgb[2];
      tinted.data[at + 3] = mask[i] * (key === part ? .58 : .24);
      if (key !== part || mask[i] < 32) continue;
      const x = i % width, y = Math.floor(i / width);
      if (!filled(x - 1, y)) { outline.moveTo(x, y); outline.lineTo(x, y + 1); }
      if (!filled(x + 1, y)) { outline.moveTo(x + 1, y); outline.lineTo(x + 1, y + 1); }
      if (!filled(x, y - 1)) { outline.moveTo(x, y); outline.lineTo(x + 1, y); }
      if (!filled(x, y + 1)) { outline.moveTo(x, y + 1); outline.lineTo(x + 1, y + 1); }
    }
  }
  return { source: doc.source, masks: doc.masks, part, canvas: asCanvas(tinted), outline };
}

function shoulders(manifest: BudingManifest): Handle[] {
  return (['left', 'right'] as const).flatMap(side =>
    (['shoulder', 'rest'] as const).map(key => ({
      position: manifest.arms[side][key], color: armColor,
      hint: `拖动移动${side === 'left' ? '左' : '右'}${key === 'shoulder' ? '肩' : '前爪'}锚点`,
      move: (p: PixelPoint) => { manifest.arms[side][key] = p; },
    })));
}

function eyes(manifest: BudingManifest): Handle[] {
  return manifest.eyes.flatMap((eye, i) => {
    const name = i === 0 ? '左眼' : '右眼';
    const [x, y, rx, ry] = eye.ellipse, angle = eye.tilt ?? 0;
    const c = Math.cos(angle), s = Math.sin(angle);
    return [
      { position: { x, y }, color: eyeColor, hint: `拖动移动${name}位置`, move: (p: PixelPoint) => { eye.ellipse = [p.x, p.y, rx, ry]; } },
      { position: { x: x + c * rx, y: y + s * rx }, color: eyeColor, outline: true, hint: `拖动调整${name}眼眶宽度`,
        move: (p: PixelPoint) => { eye.ellipse = [x, y, clamp(Math.hypot(p.x - x, p.y - y), 2, 35), ry]; } },
      { position: { x: x - s * ry, y: y + c * ry }, color: eyeColor, outline: true, hint: `拖动调整${name}眼眶高度`,
        move: (p: PixelPoint) => { eye.ellipse = [x, y, rx, clamp(Math.hypot(p.x - x, p.y - y), 2, 32)]; } },
      { position: { x: x - s * -(ry + 9), y: y + c * -(ry + 9) }, color: eyeColor, outline: true, hint: `拖动调整${name}眼眶倾角`,
        move: (p: PixelPoint) => { eye.tilt = Math.atan2(p.x - x, y - p.y); } },
    ];
  });
}

type Tail = BudingManifest['tail'];
type Joint = Tail['joints'][number];

function jointCenter([y, left, right]: Joint): PixelPoint {
  return { x: (left + right) / 2, y };
}

const simpleTailLabels = [
  ['尾尖', '放在尾巴最末端，决定伸尾拍键的落点。'],
  ['尾中', '放在尾巴明显弯曲的地方，拖这里可以顺整条尾巴的弧度。'],
  ['尾根', '放在尾巴和屁股相接的地方，决定尾巴从哪里长出来。'],
] as const;

function limitDelta(delta: number, constraints: readonly (readonly [weight: number, min: number, max: number])[]) {
  let low = -Infinity, high = Infinity;
  for (const [weight, min, max] of constraints) {
    if (Math.abs(weight) < 1e-12) continue;
    low = Math.max(low, (weight > 0 ? min : max) / weight);
    high = Math.min(high, (weight > 0 ? max : min) / weight);
  }
  return clamp(delta, low, high);
}

export function simpleTailHandles(tail: Tail): Handle[] {
  const { joints, root, shaftEndY } = tail;
  const first = joints[0], mid = joints[Math.floor((joints.length - 1) / 2)], last = joints.at(-1)!;
  const length = last[0] - first[0];
  const m = (mid[0] - first[0]) / length;
  const centers = [jointCenter(first), jointCenter(mid), root];
  return simpleTailLabels.map(([label, explanation], i) => ({
    position: centers[i], color: tailColor, label, hint: `${label}：${explanation}`,
    move(p) {
      // Evaluate a quadratic Bézier displacement through the three visible
      // points and apply it to the existing curve so subtle curls survive.
      const a = Number(i === 0), b = Number(i === 2);
      const control = (Number(i === 1) - (1 - m) ** 2 * a - m ** 2 * b) / (2 * m * (1 - m));
      const swing = (y: number) => {
        const t = (y - first[0]) / length, u = 1 - t;
        return u * u * a + 2 * u * t * control + t * t * b;
      };
      const weights = joints.map(([y]) => swing(y));
      const dx = limitDelta(p.x - centers[i].x, [
        ...joints.map(([, left, right], j) => [weights[j], -left, width - right] as const),
        [b, -root.x, width - root.x],
      ]);
      const dy = limitDelta(p.y - centers[i].y, [
        ...joints.map(([y], j) => [weights[j], -y, height - y] as const),
        ...joints.slice(1).map(([y], j) => {
          const gap = y - joints[j][0];
          return [weights[j + 1] - weights[j], Math.min(.1, gap) - gap, Infinity] as const;
        }),
        [b, -root.y, height - root.y],
      ]);
      tail.joints = joints.map(([y, left, right], j) => [y + weights[j] * dy, left + weights[j] * dx, right + weights[j] * dx]);
      if (i === 2) tail.root = { x: root.x + dx, y: root.y + dy };
      const min = tail.joints[0][0], max = tail.joints.at(-1)![0];
      const margin = Math.min(.01, (max - min) / 3);
      tail.shaftEndY = clamp(shaftEndY + swing(shaftEndY) * dy, min + margin, max - margin);
    },
  }));
}

function detailedTailHandles(manifest: BudingManifest): Handle[] {
  function move(index: number, p: PixelPoint) {
    const joints = manifest.tail.joints.map(row => [...row] as [number, number, number]);
    const [oldY, left, right] = joints[index], half = (right - left) / 2;
    const previous = index > 0 ? joints[index - 1][0] + 1 : 0;
    const next = index + 1 < joints.length ? joints[index + 1][0] - 1 : height;
    const x = clamp(p.x, half, width - half), y = next >= previous ? clamp(p.y, previous, next) : oldY;
    joints[index] = [y, x - half, x + half];
    manifest.tail.joints = joints;
    manifest.tail.shaftEndY = clamp(manifest.tail.shaftEndY, joints[0][0] + .01, joints[joints.length - 1][0] - .01);
    if (index === joints.length - 1) manifest.tail.root = { x, y };
  }
  const { tail } = manifest;
  const rows: Handle[] = tail.joints.map((joint, i) => ({
    position: jointCenter(joint), color: tailColor,
    hint: `尾骨第 ${i + 1} / ${tail.joints.length} 节：把这个点放在这一行尾巴的正中。`,
    move: p => move(i, p),
  }));
  const last = rows.at(-1)!.position;
  if (Math.hypot(last.x - tail.root.x, last.y - tail.root.y) > 1) {
    rows.push({ position: tail.root, color: tailColor, label: '尾根', hint: `尾根：${simpleTailLabels[2][1]}`,
      move: p => { tail.root = p; } });
  }
  return rows;
}

function handles(m: BudingManifest, preciseTail: boolean): Handle[] {
  return [
    ...eyes(m), ...shoulders(m), ...(preciseTail ? detailedTailHandles(m) : simpleTailHandles(m.tail)),
    { position: { x: m.head.center.x, y: m.head.earTopY }, color: eyeColor, hint: '拖动调整耳顶位置',
      move: p => { m.head.earTopY = Math.min(m.canvas.footY, p.y); m.head.center.x = p.x; } },
  ];
}

export class WorkshopEditor {
  private cachedRaster?: Raster;
  private cachedArt?: HTMLCanvasElement;
  private overlay?: ReturnType<typeof maskArtwork>;
  private readonly ctx: CanvasRenderingContext2D;
  private viewport = defaultViewport();
  get scale() { return this.viewport.scale; }
  get atDefaultView() { return this.scale === 1 && this.viewport.offset.x === 0 && this.viewport.offset.y === 0; }

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  private art(image: Raster): HTMLCanvasElement {
    if (image !== this.cachedRaster || !this.cachedArt) {
      releaseCanvas(this.cachedArt);
      this.cachedArt = asCanvas(image);
      this.cachedRaster = image;
    }
    return this.cachedArt;
  }

  dispose(): void {
    releaseCanvas(this.cachedArt);
    releaseCanvas(this.overlay?.canvas);
    this.overlay = undefined;
    this.cachedArt = undefined;
    this.cachedRaster = undefined;
    releaseCanvas(this.canvas);
  }

  viewportCoordinates(event: Pick<MouseEvent, 'clientX' | 'clientY'>): PixelPoint {
    return viewportPoint({ x: event.clientX, y: event.clientY }, this.canvas.getBoundingClientRect());
  }

  coordinates(event: PointerEvent): PixelPoint {
    return worldPoint(this.viewport, this.viewportCoordinates(event));
  }

  zoomBy(factor: number, pivot = { x: width / 2, y: height / 2 }) {
    this.viewport = zoomViewport(this.viewport, this.scale * factor, pivot);
  }

  pan(from: PixelPoint, to: PixelPoint) { this.viewport = panViewport(this.viewport, from, to); }
  resetView() { this.viewport = defaultViewport(); }

  pickHandle(draft: BudingManifest, p: PixelPoint, preciseTail: boolean) {
    return handles(draft, preciseTail).map(handle => ({ handle, distance: Math.hypot(handle.position.x - p.x, handle.position.y - p.y) }))
      .sort((a, b) => a.distance - b.distance).find(candidate => candidate.distance * this.screenScale < 9)?.handle;
  }

  private get screenScale() {
    return this.scale * Math.max(.1, this.canvas.clientWidth / width);
  }

  private drawAnchors(m: BudingManifest, preciseTail: boolean) {
    const ctx = this.ctx;
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = eyeColor;
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(m.head.center.x - m.head.headWidth * .57, m.head.earTopY);
    ctx.lineTo(m.head.center.x + m.head.headWidth * .57, m.head.earTopY); ctx.stroke();
    ctx.strokeStyle = '#998575';
    ctx.beginPath(); ctx.moveTo(m.canvas.centerX - 98, m.canvas.footY); ctx.lineTo(m.canvas.centerX + 100, m.canvas.footY); ctx.stroke();
    ctx.setLineDash([]);
    for (const [i, eye] of m.eyes.entries()) {
      const [x, y, rx, ry] = eye.ellipse;
      ctx.strokeStyle = eyeColor; ctx.fillStyle = '#3170bc32';
      ctx.beginPath(); ctx.ellipse(x, y, rx, ry, eye.tilt ?? 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      const labelY = y + ry + 11 / this.screenScale;
      ctx.font = `${11 / this.screenScale}px system-ui`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 2.5 / this.screenScale;
      ctx.strokeStyle = '#fcf9f2'; ctx.fillStyle = '#124d86';
      const label = i === 0 ? '左眼' : '右眼';
      ctx.strokeText(label, x, labelY); ctx.fillText(label, x, labelY);
      ctx.lineWidth = 1.25;
    }
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = armColor;
    for (const arm of Object.values({ left: m.arms.left, right: m.arms.right })) {
      ctx.beginPath(); ctx.moveTo(arm.shoulder.x, arm.shoulder.y); ctx.lineTo(arm.rest.x, arm.rest.y); ctx.stroke();
    }
    ctx.strokeStyle = tailColor; ctx.beginPath();
    for (const [y, a, b] of m.tail.joints) ctx.lineTo((a + b) / 2, y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const handle of handles(m, preciseTail)) {
      ctx.fillStyle = handle.outline ? '#fffcf5' : handle.color;
      ctx.strokeStyle = handle.outline ? handle.color : '#fffcf5';
      ctx.lineWidth = 1.2 / this.screenScale;
      const { x, y } = handle.position;
      ctx.beginPath(); ctx.arc(x, y, (handle.label ? 4.8 : 3.5) / this.screenScale, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (handle.label) {
        ctx.font = `600 ${12 / this.screenScale}px system-ui`;
        ctx.textAlign = x > width * .85 ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3 / this.screenScale;
        const labelX = x + (ctx.textAlign === 'left' ? 9 : -9) / this.screenScale;
        ctx.strokeText(handle.label, labelX, y);
        ctx.fillText(handle.label, labelX, y);
        ctx.textBaseline = 'alphabetic';
      }
    }
  }

  draw(doc: WorkshopDocument | null, layers: RasterLayers | undefined, mode: ViewMode, part: Part, core: keyof RasterLayers,
    { showAnchors, preciseTail, dimSource, live, brush, sample }: { showAnchors: boolean; preciseTail: boolean; dimSource: boolean; live: boolean;
      brush?: { at: PixelPoint; radius: number }; sample?: PixelPoint }) {
    const ctx = this.ctx;
    ctx.setTransform(this.canvas.width / width, 0, 0, this.canvas.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!doc) return;
    ctx.translate(this.viewport.offset.x, this.viewport.offset.y);
    ctx.scale(this.scale, this.scale);
    if (mode === 'part') {
      const layer = layers?.[core];
      if (!layer) return;
      const s = core === 'leftArm' || core === 'rightArm' ? Math.min(160 / layer.width, 310 / layer.height) : 1;
      ctx.drawImage(this.art(layer), (width - layer.width * s) / 2, (height - layer.height * s) / 2, layer.width * s, layer.height * s);
      return;
    }
    const visible = mode === 'torso' ? doc.repaired ?? doc.layerReplacements?.torso ?? layers?.torso : doc.source;
    const source = visible ?? doc.source;
    ctx.save();
    if (mode === 'masks' && dimSource) ctx.filter = 'grayscale(48%) brightness(82%)';
    if (live && (source === doc.source || source === doc.repaired)) {
      const working = asCanvas(source);
      ctx.drawImage(working, 0, 0);
      releaseCanvas(working);
    } else {
      ctx.drawImage(this.art(source), 0, 0);
    }
    ctx.restore();
    if (mode === 'masks') {
      if (live || !this.overlay || this.overlay.source !== doc.source || this.overlay.masks !== doc.masks || this.overlay.part !== part) {
        releaseCanvas(this.overlay?.canvas);
        this.overlay = maskArtwork(doc, part);
      }
      ctx.drawImage(this.overlay.canvas, 0, 0);
      ctx.strokeStyle = MASK_COLORS[part];
      ctx.lineWidth = 1.5 / this.screenScale;
      ctx.lineJoin = 'round';
      ctx.stroke(this.overlay.outline);
    }
    if (showAnchors) this.drawAnchors(doc.draft, preciseTail);
    if (sample) {
      ctx.lineWidth = 1; ctx.strokeStyle = '#27526e';
      ctx.beginPath(); ctx.moveTo(sample.x - 5, sample.y); ctx.lineTo(sample.x + 5, sample.y);
      ctx.moveTo(sample.x, sample.y - 5); ctx.lineTo(sample.x, sample.y + 5); ctx.stroke();
    }
    if (brush) {
      ctx.lineWidth = .8; ctx.strokeStyle = '#3b2720';
      ctx.beginPath(); ctx.arc(brush.at.x, brush.at.y, brush.radius, 0, Math.PI * 2); ctx.stroke();
    }
  }
}
