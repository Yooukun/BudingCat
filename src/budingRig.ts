import type { BudingPoint } from './budingTexture';
import { ACTOR_SPACE, type BudingArm, type BudingManifest } from './budingSkin';
import { pixelBucket, releaseCanvas, runtimeTextureSize } from './renderPerformance';
import { BudingRigRenderer, type MeshFace } from './budingRigRenderer';

export interface BudingPaw extends BudingPoint {
  idle: number;
  pressed: number;
  curl?: number;
  mode?: string;
  wristAngle?: number;
}

export interface BudingLimbs {
  left: BudingPaw;
  right: BudingPaw;
}

export type BudingArmPose = 'typing' | 'reach' | 'gamepad';

const armPoses = {
  typing: { shoulderTravel: .06, shoulderLimit: 5, elbowSide: 6, shoulderBlend: 53, span: 182 },
  reach: { shoulderTravel: .08, shoulderLimit: 6, elbowSide: 5, shoulderBlend: 58, span: 197 },
  gamepad: { shoulderTravel: .06, shoulderLimit: 5, elbowSide: 5, shoulderBlend: 52, span: 198 },
};
type ArmTextures = readonly [HTMLCanvasElement, HTMLCanvasElement];
const { width, height } = ACTOR_SPACE;
type RestCache = { key: string; image: HTMLCanvasElement; x: number; y: number; w: number; h: number };

export class BudingRig {
  private readonly armLayer = document.createElement('canvas');
  private shoulderMask?: HTMLCanvasElement;
  private readonly brush = this.armLayer.getContext('2d')!;

  private readonly rests: Partial<Record<'left' | 'right', RestCache>> = {};
  private readonly sx: number;
  private readonly sy: number;

  constructor(private readonly textures: ArmTextures, private readonly art: BudingManifest['arms'], density: number) {
    [this.armLayer.width, this.armLayer.height] = runtimeTextureSize(width, height, density);
    this.sx = this.armLayer.width / width;
    this.sy = this.armLayer.height / height;
  }

  get cachePixels(): number {
    const pixels = (image?: HTMLCanvasElement) => image ? image.width * image.height : 0;
    return pixels(this.armLayer) + pixels(this.shoulderMask) + pixels(this.rests.left?.image) + pixels(this.rests.right?.image);
  }

  dispose(): void {
    releaseCanvas(this.armLayer);
    releaseCanvas(this.shoulderMask);
    releaseCanvas(this.rests.left?.image);
    releaseCanvas(this.rests.right?.image);
  }

  public get ready(): boolean {
    return this.textures.every(image => image.width > 0);
  }

  public drawEdgePaw(ctx: CanvasRenderingContext2D): boolean {
    if (!this.ready) return false;
    ctx.save();
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(this.textures[0], 0, this.textures[0].height * .82,
      this.textures[0].width * .63, this.textures[0].height * .18,-11.5,-16,23,34);
    ctx.restore();
    return true;
  }

  private feather(root: BudingPoint, along: BudingPoint, span: number, torso: HTMLCanvasElement,
    innerEdge: BudingPoint[]): void {
    const brush = this.brush;
    const x=along.x-root.x,y=along.y-root.y;
    const length=Math.max(1,Math.hypot(x,y));
    const gradient = (ctx: CanvasRenderingContext2D, distance: number): CanvasGradient =>
      ctx.createLinearGradient(root.x,root.y,root.x+x/length*distance,root.y+y/length*distance);
    const blendWidth = this.art.shoulderBlend;
    const soften=gradient(brush,span * .67);
    soften.addColorStop(.06,'rgba(255,255,255,0)');
    if (blendWidth) {
      // Keep the exposed shoulder opaque. Only its cap fades into the chest.
      soften.addColorStop(.24,'rgba(255,255,255,.65)');
      soften.addColorStop(.48,'#fff');
    } else {
      soften.addColorStop(.49,'rgba(255,255,255,.43)');
    }
    soften.addColorStop(1,'#fff');
    brush.globalCompositeOperation='destination-in';
    brush.fillStyle=soften;
    brush.fillRect(0,0,420,440);
    brush.globalCompositeOperation='source-over';
    if (!blendWidth) return;

    if (!this.shoulderMask) {
      this.shoulderMask = document.createElement('canvas');
      this.shoulderMask.width = this.armLayer.width;
      this.shoulderMask.height = this.armLayer.height;
    }
    const mask = this.shoulderMask.getContext('2d')!;
    mask.setTransform(this.sx, 0, 0, this.sy, 0, 0);
    mask.clearRect(0,0,420,440);
    mask.beginPath();
    mask.moveTo(innerEdge[0].x, innerEdge[0].y);
    for (const point of innerEdge.slice(1)) mask.lineTo(point.x, point.y);
    // Gradually widen the blend over the chest on the inward side of the shoulder.
    mask.globalAlpha = .34;
    for (const fraction of [1, .73, .47, .22]) {
      mask.lineWidth = blendWidth * fraction;
      mask.stroke();
    }
    mask.globalAlpha = 1;
    mask.globalCompositeOperation='destination-in';
    mask.drawImage(torso,0,0,420,440);
    mask.globalCompositeOperation='source-over';
    brush.globalCompositeOperation='destination-out';
    brush.drawImage(this.shoulderMask,0,0,420,440);
    brush.globalCompositeOperation='source-over';
  }

  public draw(
    ctx: CanvasRenderingContext2D, paw: BudingPaw, side: 'left' | 'right', pose: BudingArmPose, torso: HTMLCanvasElement,
  ): void {
    const sign = side === 'left' ? -1 : 1;
    const index = side === 'left' ? 0 : 1;
    const foreleg = this.textures[index];
    const arm: BudingArm = this.art[side];
    const restKey = pose === 'typing' && paw.mode === 'idle' && paw.idle > .995 && paw.pressed < .005 && (paw.curl ?? 0) < .005
      ? [pixelBucket(paw.x, this.sx), pixelBucket(paw.y, this.sy)].join(':') : undefined;
    const previous = this.rests[side];
    if (restKey !== undefined && previous?.key === restKey) {
      ctx.drawImage(previous.image, previous.x, previous.y, previous.w, previous.h);
      return;
    }
    const mirror = arm.mirror === true;
    const shape = armPoses[paw.mode === 'mouse' ? 'reach' : pose];
    const rest = arm.rest;
    const origin = arm.shoulder;
    const usingPad = pose === 'gamepad';
    const lift = usingPad ? 0 : Math.max(0,Math.min(1,paw.curl ?? 0));
    const supported = usingPad ? 0 : Math.max(paw.idle,lift);
    // Keep the resting paw near the back edge of the desk. It can start a
    // new tap smoothly as the engine blends out of its curled anticipation.
    const sourceY = paw.mode === 'curled' && !usingPad ? Math.max(paw.y,rest.y-13) : paw.y;
    const target = {
      x:paw.x+(rest.x-paw.x)*supported,
      y:sourceY+(rest.y-lift*5-sourceY)*supported,
    };
    const shoulderShift = (distance: number): number =>
      Math.max(-shape.shoulderLimit, Math.min(shape.shoulderLimit, distance * shape.shoulderTravel));
    const deskSpread = this.art.deskSpread[index];
    const rootSpread = usingPad ? (this.art.gamepadSpread) : deskSpread;
    const shoulder = {
      x: origin.x + shoulderShift(target.x - rest.x) + sign * rootSpread,
      y: origin.y + shoulderShift(target.y - rest.y) * .65,
    };
    let dx = target.x - shoulder.x, dy = target.y - shoulder.y;
    const distance = Math.hypot(dx, dy);
    const span = pose === 'typing' && paw.mode === 'poke' ? (this.art.typingSpan ?? shape.span) : shape.span;
    if (distance > span) {
      dx *= span / distance;
      dy *= span / distance;
    }

    const grip = { x: shoulder.x + dx, y: shoulder.y + dy };
    const end = { x: grip.x, y: grip.y + (usingPad ? 6 : 8) - paw.pressed * 2 };
    const stretchWidth = paw.mode === 'mouse' ? 1 + Math.min(.15, Math.abs(dx) / 750) : 1;
    const paintedElbowTravel = paw.mode === 'mouse' ? .30 : .16;
    // During an outward reach the upper arm follows the chest for longer.
    // The wrist and paw still follow the same input target.
    const outwardElbowTravel = usingPad ? undefined : this.art.outwardElbowTravel;
    const outwardReach = Math.max(0, Math.min(1, (dx * sign - 48) / 42));
    const elbowTravel = paintedElbowTravel + ((outwardElbowTravel ?? paintedElbowTravel) - paintedElbowTravel) * outwardReach;
    const elbowOut = 1.5;
    const elbow = {
      x:shoulder.x+dx*elbowTravel+sign*(elbowOut+lift*2),
      y:shoulder.y+dy*(.43+lift*.04),
    };
    const wrist = { x: end.x - dx * .22 + sign * lift * 2, y: end.y - Math.max(9, dy * .14) };
    const armSections = arm.profile;
    const artLength = armSections[armSections.length - 1].y;
    const edges = armSections.map(({ y, radius }) => {
      const t = y / artLength, inv = 1 - t;
      const center = {
        x: inv ** 3 * shoulder.x + 3 * inv ** 2 * t * elbow.x + 3 * inv * t ** 2 * wrist.x + t ** 3 * end.x,
        y: inv ** 3 * shoulder.y + 3 * inv ** 2 * t * elbow.y + 3 * inv * t ** 2 * wrist.y + t ** 3 * end.y,
      };
      const tangent = {
        x: inv ** 2 * (elbow.x - shoulder.x) + 2 * inv * t * (wrist.x - elbow.x) + t ** 2 * (end.x - wrist.x),
        y: inv ** 2 * (elbow.y - shoulder.y) + 2 * inv * t * (wrist.y - elbow.y) + t ** 2 * (end.y - wrist.y),
      };
      // Both sides of the upper arm follow the same curve and width profile.
      const shoulderT = Math.min(1, t / .40);
      const rootWidth = .66;
      const rootTaper = rootWidth + (1 - rootWidth) * shoulderT ** 2 * (3 - 2 * shoulderT);
      const width = (radius + .9 * paw.pressed * t) * arm.width * rootTaper * stretchWidth;
      const norm = Math.max(1, Math.hypot(tangent.x, tangent.y));
      const ox = tangent.y / norm * width, oy = -tangent.x / norm * width;
      return [{ x: center.x - ox, y: center.y - oy }, { x: center.x + ox, y: center.y + oy }] as const;
    });

    // Most poses cover a small fraction of the full actor canvas.
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const [a, b] of edges) {
      left = Math.min(left, a.x, b.x);
      right = Math.max(right, a.x, b.x);
      top = Math.min(top, a.y, b.y);
      bottom = Math.max(bottom, a.y, b.y);
    }
    const x = Math.max(0, Math.floor(left - 2));
    const y = Math.max(0, Math.floor(top - 2));
    const w = Math.min(420, Math.ceil(right + 2)) - x;
    const h = Math.min(440, Math.ceil(bottom + 2)) - y;
    if (w <= 0 || h <= 0) return;

    const brush = this.brush;
    brush.setTransform(this.sx, 0, 0, this.sy, 0, 0);
    brush.clearRect(0, 0, 420, 440);
    brush.save();
    brush.beginPath();
    brush.rect(x, y, w, h);
    brush.clip();
    const faces: MeshFace[] = [];
    const uv = (section: (typeof armSections)[number], right: boolean) => ({
      x: (right === mirror ? section.left : section.right) * foreleg.width,
      y: section.y * foreleg.height,
    });
    for (let i = 0; i + 1 < armSections.length; i++) {
      const [upper, lower] = [armSections[i], armSections[i + 1]];
      const [ul, ur] = edges[i], [ll, lr] = edges[i + 1];
      const sUL = uv(upper, false), sUR = uv(upper, true);
      const sLL = uv(lower, false), sLR = uv(lower, true);
      faces.push({ source: [sUL, sUR, sLL], target: [ul, ur, ll] },
        { source: [sUR, sLR, sLL], target: [ur, lr, ll] });
    }
    BudingRigRenderer.draw(brush, foreleg, faces, { x, y, width: w, height: h });

    const chestEdge = edges.slice(0,5).map(edge => edge[side === 'left' ? 1 : 0]);
    this.feather(shoulder,elbow,shape.shoulderBlend,torso,chestEdge);
    brush.restore();
    const px = Math.floor(x * this.sx), py = Math.floor(y * this.sy);
    const pw = Math.ceil((x + w) * this.sx) - px, ph = Math.ceil((y + h) * this.sy) - py;
    const bounds = { x: px / this.sx, y: py / this.sy, w: pw / this.sx, h: ph / this.sy };
    if (restKey !== undefined) {
      const image = previous?.image ?? document.createElement('canvas');
      if (image.width !== pw || image.height !== ph) {
        image.width = pw;
        image.height = ph;
      }
      const copy = image.getContext('2d')!;
      copy.clearRect(0, 0, pw, ph);
      copy.drawImage(this.armLayer, px, py, pw, ph, 0, 0, pw, ph);
      this.rests[side] = { key: restKey, image, ...bounds };
    }
    ctx.drawImage(this.armLayer, px, py, pw, ph, bounds.x, bounds.y, bounds.w, bounds.h);
  }
}
