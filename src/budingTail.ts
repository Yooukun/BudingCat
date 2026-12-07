import { ACTOR_SPACE, type BudingManifest } from './budingSkin';
import { BudingRigRenderer, type MeshFace } from './budingRigRenderer';
import { releaseCanvas } from './renderPerformance';
import type { BudingPoint } from './budingTexture';

export interface BudingTailReach {
  target: BudingPoint;
  amount: number;
  impact?: number;
  cue?: 'thump';
}

type TailManifest = BudingManifest['tail'];
type Row = TailManifest['joints'][number];

const SWAY_LIMIT = 5;
const SWAY_STEP = .5;
const SWAY_PHASES = 2 * SWAY_LIMIT / SWAY_STEP + 1;
const ATLAS_COLUMNS = 7;
const SWAY_PADDING_X = 9;
const SWAY_PADDING_Y = 6;

export class BudingTail {
  private readonly rows: Row[];
  private readonly rest: BudingPoint[];
  private readonly tip: number;
  private readonly bentRows: Row[];
  private readonly swayBounds: { x: number; y: number; width: number; height: number };
  private swayAtlas?: CanvasRenderingContext2D;
  private readonly paintedPhases = new Uint8Array(SWAY_PHASES);

  constructor(private readonly image: HTMLCanvasElement, private readonly art: TailManifest, private readonly density: number) {
    this.rows = art.joints.flatMap((row, index) => {
      const next = art.joints[index + 1];
      return next ? [row, [(row[0] + next[0]) / 2, (row[1] + next[1]) / 2, (row[2] + next[2]) / 2]] : [row];
    });
    this.rest = this.rows.map(([y, left, right]) => ({ x: (left + right) / 2, y }));
    this.tip = 2;
    const [baseY] = this.rows[this.rows.length - 1];
    const x = Math.floor(Math.min(...this.rows.map(row => row[1]))) - SWAY_PADDING_X;
    const y = Math.floor(this.rows[0][0]) - SWAY_PADDING_Y;
    this.swayBounds = {
      x, y,
      width: Math.ceil(Math.max(...this.rows.map(row => row[2]))) + SWAY_PADDING_X - x,
      height: Math.ceil(baseY) + SWAY_PADDING_Y - y,
    };
    const shaftY = Math.min(art.shaftEndY - .1, this.rows[Math.floor(this.rows.length / 2)][0]);
    this.bentRows = this.rows.map((row) => {
      if (row[0] <= shaftY) return row;
      // The part cut along the hip is visible only when seated. Use the
      // adjoining full-width fur for the portion that swings into view.
      const y = shaftY + (row[0] - shaftY) / (baseY - shaftY) * (art.shaftEndY - shaftY);
      const next = Math.max(1, this.rows.findIndex(([sampleY]) => sampleY >= y));
      const [a, b] = [this.rows[next - 1], this.rows[next]];
      const t = (y - a[0]) / (b[0] - a[0]);
      return [y, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    });
  }

  private centers(sway: number, reach?: BudingTailReach): BudingPoint[] {
    const root = this.art.root;
    const tip = this.rest[this.tip];
    const amount = Math.min(1, reach?.amount ?? 0);
    const target = reach?.target;
    const reachX = (target?.x ?? root.x) - root.x;
    const base = root;
    // Leave the hip with a steep, gentle tangent; the middle of the tail can cross the body.
    const elbow = { x: root.x + 42 + Math.max(-14, Math.min(17, reachX * .10)),
      y: root.y - (reach?.cue === 'thump' ? 54 : 48) };
    const approach = Math.max(-27, Math.min(57, (root.x + 42 - (target?.x ?? root.x)) * .47));
    const beforeTip = { x: (target?.x ?? root.x) + approach,
      y: (target?.y ?? root.y) - Math.max(9, Math.min(23, Math.abs(approach) * .34)) };
    return this.rest.map((point, i) => {
      const t = Math.max(0, (root.y - point.y) / Math.max(1, root.y - tip.y));
      const flex = t ** 1.65 * sway * (1 - amount);
      if (!target || amount === 0) return { x: point.x + flex, y: point.y + flex * .08 };

      if (point.y >= root.y) return point;
      const extension = Math.min(t, 1);
      const u = 1 - extension;
      const bendX = base.x * u ** 3 + 3 * elbow.x * extension * u ** 2
        + 3 * beforeTip.x * extension ** 2 * u + target.x * extension ** 3;
      const bendY = base.y * u ** 3 + 3 * elbow.y * extension * u ** 2
        + 3 * beforeTip.y * extension ** 2 * u + target.y * extension ** 3;
      const capLength = i < this.tip ? (t - 1) * (root.y - tip.y) * .75 : 0;
      const capNorm = Math.max(1, Math.hypot(target.x - beforeTip.x, target.y - beforeTip.y));
      const swingOut = Math.sin(Math.PI * amount) * extension ** 2 * 22;
      return {
        x: point.x + (bendX + capLength * (target.x - beforeTip.x) / capNorm - point.x) * amount + flex + swingOut,
        y: point.y + (bendY + capLength * (target.y - beforeTip.y) / capNorm - point.y) * amount + flex * .08,
      };
    });
  }

  public points(sway: number, reach?: BudingTailReach): BudingPoint[] {
    return this.centers(sway, reach).slice(this.tip).reverse();
  }

  public draw(ctx: CanvasRenderingContext2D, sway: number, reach?: BudingTailReach): void {
    if (!this.image.width) return;
    if (!reach && Math.abs(sway) <= SWAY_LIMIT && ctx.globalAlpha === 1 && this.drawCachedSway(ctx, sway)) return;
    this.drawMesh(ctx, sway, reach);
  }

  get cachePixels(): number {
    const canvas = this.swayAtlas?.canvas;
    return canvas ? canvas.width * canvas.height : 0;
  }

  dispose(): void {
    releaseCanvas(this.swayAtlas?.canvas);
    this.swayAtlas = undefined;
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
      this.drawMesh(brush, phase * SWAY_STEP - SWAY_LIMIT);
      brush.restore();
      this.paintedPhases[phase] = 1;
    }
    ctx.drawImage(this.swayAtlas.canvas, tx, ty, tileWidth, tileHeight, x, y, width, height);
    return true;
  }

  private drawMesh(ctx: CanvasRenderingContext2D, sway: number, reach?: BudingTailReach): void {
    const points = this.centers(sway, reach);
    const pose = Math.min(1, (reach?.amount ?? 0) * 1.35);
    const texture = this.rows.map((row, i) => row.map((value, j) => value + (this.bentRows[i][j] - value) * pose));
    const sx = this.image.width / ACTOR_SPACE.width, sy = this.image.height / ACTOR_SPACE.height;
    const tex = texture.map(([y, left, right]) => [{ x: left * sx, y: y * sy }, { x: right * sx, y: y * sy }]);
    const edges = this.rows.map(([, left, right], i) => {
      const previous = Math.max(0, i - 1);
      const next = Math.min(points.length - 1, i + 1);
      const a = points[previous], b = points[next];
      const c = this.rest[previous], d = this.rest[next];
      const angle = Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(d.y - c.y, d.x - c.x);
      const center = points[i];
      const radius = (right - left) / 2;
      return [-radius, radius].map(offset => ({
        x: center.x + offset * Math.cos(angle),
        y: center.y + offset * Math.sin(angle),
      }));
    });
    const faces: MeshFace[] = [];
    for (let i = 0; i < tex.length - 1; i++) {
      const [ul, ur] = edges[i], [ll, lr] = edges[i + 1];
      const [sl, sr] = tex[i], [bl, br] = tex[i + 1];
      faces.push({ source: [sl, sr, bl], target: [ul, ur, ll] },
        { source: [sr, br, bl], target: [ur, lr, ll] });
    }
    BudingRigRenderer.draw(ctx, this.image, faces);
  }
}
