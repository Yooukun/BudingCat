import type { AgentStatusKind } from './agentCompanion';
import { paintBudingHeadphones } from './budingAccessories';
import { paintBudingEyes } from './budingEyes';
import type { HandoverPose } from './budingHandover';
import type { BudingMotion } from './budingMotion';
import { BudingRig, type BudingArmPose, type BudingLimbs } from './budingRig';
import { ACTOR_SPACE, type BudingEye, type BudingManifest } from './budingSkin';
import { actorSpace, readLayer, type BudingSkinSource } from './budingSkinSource';
import { BudingTail, type BudingTailReach } from './budingTail';
import type { BudingPoint } from './budingTexture';
import { BudingRigRenderer } from './budingRigRenderer';
import { releaseCanvas, runtimeTextureSize } from './renderPerformance';
import type { DeskSkins } from './deskSkins';

const { width, height, footY, centerX } = ACTOR_SPACE;
const neutralGaze = { x: 0, y: 0 };
const clamp = (n: number) => Math.max(0, Math.min(1, n));
type Expression = 'thinking' | 'done' | 'error';

interface Frame {
  image: HTMLCanvasElement;
  pose: string;
  stageTap: boolean;
  offset: BudingPoint;
  rotation: number;
  gaze: BudingPoint;
  blink: number;
  petSmile: number;
  converge: number;
  spiral?: { amount: number; phase: number };
  sway: number;
  earFlick?: number;
  rebound?: number;
  limbs?: BudingLimbs;
  armPose: BudingArmPose;
  tailReach?: BudingTailReach;
  thump?: BudingTailReach;
}

function rasterLayer(image: HTMLImageElement, density: number, manifest?: BudingManifest): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  if (manifest) {
    const { scale, x, y } = actorSpace(manifest);
    [canvas.width, canvas.height] = runtimeTextureSize(width, height, Math.min(density,
      sourceWidth / (manifest.canvas.width * scale), sourceHeight / (manifest.canvas.height * scale)));
    const brush = canvas.getContext('2d')!;
    brush.imageSmoothingQuality = 'high';
    brush.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    brush.drawImage(image, x, y, manifest.canvas.width * scale, manifest.canvas.height * scale);
    brush.resetTransform();
  } else {
    [canvas.width, canvas.height] = runtimeTextureSize(sourceWidth, sourceHeight, Math.min(1, density * 224 / sourceHeight));
    const brush = canvas.getContext('2d')!;
    brush.imageSmoothingQuality = 'high';
    brush.drawImage(image, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

export class BudingActor {
  readonly id: string;
  readonly ready: Promise<void>;
  readonly head: BudingManifest['head'];
  readonly reach: BudingManifest['arms'];
  private readonly eyes: readonly [BudingEye, BudingEye];
  private readonly extras = new Map<string, HTMLCanvasElement>();
  private torso?: HTMLCanvasElement;
  private textures: HTMLCanvasElement[] = [];
  private density = 0;
  private installedDensity = 0;
  private revision = 0;
  private disposed = false;
  private readonly tailArt: BudingManifest['tail'];
  private rig?: BudingRig;
  private tail?: BudingTail;
  private overDesk?: HTMLCanvasElement;
  private status: AgentStatusKind = 'idle';
  private autoType = false;
  private pulse?: { pose: Expression; end: number };
  private tapAt = -Infinity;

  constructor(private readonly source: BudingSkinSource, private readonly onUpdate: () => void, density = 1) {
    const manifest = source.manifest;
    this.id = manifest.id;
    const { position, scale, x, y } = actorSpace(manifest);
    this.head = {
      center: position(manifest.head.center),
      earTopY: manifest.head.earTopY * scale + y,
      headphonesY: manifest.head.headphonesY * scale + y,
      headWidth: manifest.head.headWidth * scale,
    };
    const [left, right] = manifest.eyes.map((eye): BudingEye => ({
      ...eye, ellipse: [eye.ellipse[0] * scale + x, eye.ellipse[1] * scale + y, eye.ellipse[2] * scale, eye.ellipse[3] * scale],
      travel: [eye.travel[0] * scale, eye.travel[1] * scale],
    }));
    this.eyes = [left, right];
    const arm = (limb: BudingManifest['arms']['left']) => ({
      ...limb, shoulder: position(limb.shoulder), rest: position(limb.rest),
      profile: limb.profile.map(section => ({ ...section, radius: section.radius * scale })),
    });
    this.reach = {
      ...manifest.arms, left: arm(manifest.arms.left), right: arm(manifest.arms.right),
      deskSpread: [manifest.arms.deskSpread[0] * scale, manifest.arms.deskSpread[1] * scale],
      gamepadSpread: manifest.arms.gamepadSpread * scale,
      shoulderBlend: manifest.arms.shoulderBlend * scale,
      leanBias: manifest.arms.leanBias * scale, wideLeanBias: manifest.arms.wideLeanBias * scale,
      tabletYOffset: manifest.arms.tabletYOffset * scale,
      wideMouse: manifest.arms.wideMouse && { x: manifest.arms.wideMouse.x * scale, y: manifest.arms.wideMouse.y * scale },
      wideTablet: manifest.arms.wideTablet && { x: manifest.arms.wideTablet.x * scale, y: manifest.arms.wideTablet.y * scale },
      typingSpan: manifest.arms.typingSpan === undefined ? undefined : manifest.arms.typingSpan * scale,
    };
    this.tailArt = {
      ...manifest.tail, root: position(manifest.tail.root),
      shaftEndY: manifest.tail.shaftEndY * scale + y,
      joints: manifest.tail.joints.map(([row, l, r]) => [row * scale + y, l * scale + x, r * scale + x]),
    };
    this.frontThreshold = manifest.tail.frontThreshold;
    this.ready = this.setTextureScale(density);
  }

  async setTextureScale(density: number): Promise<void> {
    if (this.disposed || density === this.density) return;
    this.density = density;
    const revision = ++this.revision;
    const { manifest, url } = this.source;
    const { torso, leftArm, rightArm, tail } = manifest.layers;
    try {
      const images = await Promise.all([torso, leftArm, rightArm, tail].map(path => readLayer(url(path))));
      if (revision !== this.revision) return;
      const textures = images.map((image, index) => rasterLayer(image, density, index % 3 === 0 ? manifest : undefined));
      this.releaseTextures();
      this.installedDensity = density;
      this.textures = textures;
      this.torso = textures[0];
      this.rig = new BudingRig([textures[1], textures[2]], this.reach, density);
      this.tail = new BudingTail(textures[3], this.tailArt, density);
      this.onUpdate();
      for (const [name, path] of Object.entries(manifest.extras ?? {})) {
        void readLayer(url(path)).then(image => {
          if (revision !== this.revision) return;
          const texture = rasterLayer(image, density, manifest);
          this.extras.set(name, texture);
          this.textures.push(texture);
          this.onUpdate();
        }).catch(() => {}); // Missing optional artwork leaves the base rig available.
      }
    } catch (error) {
      if (revision !== this.revision) return;
      this.density = this.installedDensity;
      if (!this.loaded) throw error;
      console.warn('Could not resize BudingCat skin textures', error);
    }
  }

  private releaseTextures(): void {
    BudingRigRenderer.dropTextures(this.textures);
    for (const texture of this.textures) releaseCanvas(texture);
    this.textures = [];
    this.extras.clear();
    this.rig?.dispose();
    this.tail?.dispose();
    releaseCanvas(this.overDesk);
    this.overDesk = undefined;
  }

  get rasterStats() {
    return {
      density: this.installedDensity,
      textures: this.textures.map(({ width, height }) => ({ width, height })),
      offscreenPixels: (this.rig?.cachePixels ?? 0) + (this.tail?.cachePixels ?? 0) +
        (this.overDesk ? this.overDesk.width * this.overDesk.height : 0),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.revision++;
    this.releaseTextures();
    this.torso = undefined;
    this.rig = undefined;
    this.tail = undefined;
  }

  readonly frontThreshold: number;
  get loaded(): boolean { return this.torso !== undefined; }

  updateStatus(status: AgentStatusKind, autoType: boolean, _now: number): boolean {
    const changed = this.status !== status || this.autoType !== autoType;
    this.status = status;
    this.autoType = autoType;
    return changed;
  }

  react(pose: Expression, now: number, duration: number): void {
    this.pulse = { pose, end: now + duration };
  }
  tap(now: number): void { if (now - this.tapAt > 500) this.tapAt = now; }
  cancelTap(): void { this.tapAt = -Infinity; }
  cancelSmile(): void { if (this.pulse?.pose === 'done') this.pulse = undefined; }
  clearTransient(): void { this.cancelTap(); this.pulse = undefined; }
  get hasAgentPose(): boolean { return this.status !== 'idle'; }
  isActive(now: number): boolean {
    return now - this.tapAt < 500 || (this.pulse?.end ?? 0) > now || this.hasAgentPose;
  }

  private restingLimbs(seat: BudingPoint): BudingLimbs {
    const rest = (position: BudingPoint) => ({
      x: position.x + seat.x - centerX, y: position.y + seat.y - footY, idle: 1, pressed: 0, mode: 'idle',
    });
    return { left: rest(this.reach.left.rest), right: rest(this.reach.right.rest) };
  }

  sample(now: number, _enter: BudingPoint, asleep: boolean, privateMode: boolean, waking: boolean,
    curious: boolean, motion: BudingMotion = {}): Frame | null {
    if (!this.torso) return null;
    const seat = motion.seat ?? { x: centerX, y: footY };
    const busy = Boolean(motion.typing || motion.pointer || motion.deskBusy);
    const depth = motion.sleepDepth ?? (asleep ? 1 : 0);
    const expression = motion.expression;
    let blink = Math.max(motion.blink ?? 0, motion.doze?.lids ?? 0);
    let bob = Math.sin(now / 600) * .55;
    let rotation = motion.deskLean ?? 0;
    let pose = 'torso';
    let petSmile = 0;
    let earFlick = 0;
    let gaze = motion.gaze ?? neutralGaze;
    let limbs = motion.limbs ?? this.restingLimbs(seat);
    if (privateMode) {
      blink = 1;
      gaze = neutralGaze;
    } else if (expression === 'sleep' || (!expression && depth > .18 && (asleep || !busy))) {
      pose = depth > .75 ? 'sleep' : depth > .5 ? 'sleepSettle' : depth > .32 ? 'sleepLower' : 'sleepTuck';
      blink = !this.extras.has('sleep') || depth > .48 ? 1 : depth;
      bob = Math.sin(now / 650) * .85;
      rotation += this.extras.has(pose) ? 0 : depth * .018 + Math.sin(now / 1130) * .013;
    } else if (expression === 'happy') {
      if (this.extras.has('happy')) pose = 'happy';
      else petSmile = 1;
      gaze = neutralGaze;
      bob -= (1 + Math.sin(now / 125)) * 1.6;
      rotation += Math.sin(now / 145) * .018;
    } else if (expression === 'angry') {
      pose = 'angry';
      earFlick = -1.8;
      rotation += .022 * (motion.cross?.lash ?? 0);
      blink = 0;
    } else if (expression === 'chin') {
      petSmile = .96;
      gaze = neutralGaze;
      bob -= 2.4;
      rotation += .069 * Math.sin(now / 210);
    } else if (expression === 'boop' && motion.boop) {
      blink = motion.boop.sneeze;
      rotation += motion.boop.shake * .62;
      bob += motion.boop.converge * 3.4 + motion.boop.sneeze * 5;
    } else if (expression === 'dizzy' && motion.dizzy) {
      blink = 0;
      rotation += Math.sin(motion.dizzy.wobble) * .16 * motion.dizzy.amount;
    } else if (motion.doze && !busy && !this.extras.has('sleep')) {
      if (motion.doze.lids > .42) blink = 1;
      rotation += motion.doze.nod * .032;
      bob += motion.doze.nod * 2.8;
    } else if (motion.scruff) {
      pose = 'scruff';
      bob = -22 * motion.scruff.amount;
      rotation += motion.scruff.swing * motion.scruff.amount * .065;
    } else if (motion.treat === 'licking') {
      pose = 'feed';
      blink = .22 + .32 * Math.max(0, Math.sin(motion.lick ?? 0));
    } else if (motion.cross) {
      if (!busy) pose = 'angry';
      rotation += .022 * motion.cross.lash;
      blink = Math.max(blink, .35 * motion.cross.amount);
    } else if (motion.boop) {
      rotation += motion.boop.shake * .55;
      blink = Math.max(blink, motion.boop.sneeze);
      bob += motion.boop.sneeze * 6;
    } else if (motion.dizzy) {
      rotation += Math.sin(motion.dizzy.wobble) * .14 * motion.dizzy.amount;
    } else if ((motion.petSmile ?? 0) > .025 || (!busy && this.status === 'done')) {
      petSmile = Math.max(clamp(motion.petSmile ?? 0), this.status === 'done' ? .98 : 0);
      gaze = neutralGaze;
      rotation += Math.sin(now / 190) * .018 * petSmile;
      bob += Math.sin(now / 106) * .65 * petSmile;
    } else if (!busy && (motion.happy || motion.treat === 'afterglow' || (this.pulse?.pose === 'done' && this.pulse.end > now))) {
      pose = 'happy';
      blink = Math.max(blink, .3);
    } else if (!busy && (this.status === 'error' || (this.pulse?.pose === 'error' && this.pulse.end > now))) {
      pose = 'angry';
      earFlick = -.75;
    } else if (!busy && this.status === 'waiting') {
      gaze = { x: 0, y: -.96 };
      bob -= 3.6;
      earFlick = Math.sin(now / 144) * 1.4;
    } else if (!busy && this.status === 'thinking') {
      gaze = { x: -.68, y: -.76 };
      rotation += .107;
    } else if (!busy && (motion.idle === 'stretch' || motion.idle === 'groom' || motion.idle === 'yawn')) {
      pose = motion.idle;
      if (pose === 'stretch' && (motion.stretch ?? 0) < .6) pose = 'stretchReach';
      if (pose === 'groom' && (motion.idleProgress ?? 0) > .45 && this.extras.has('groomWipe')) pose = 'groomWipe';
      if (pose === 'yawn') blink = Math.max(blink, motion.yawn ?? 0);
    } else if (!busy && motion.chin) {
      blink = Math.max(blink, motion.chin * .9);
      rotation += .027 * Math.sin(now / 180);
    } else if (waking) {
      blink = Math.max(blink, .6);
    } else if (!busy && curious) {
      rotation += .027;
    }
    if (!privateMode && depth <= .18 && this.status === 'working' && pose === 'torso' &&
      !expression && !petSmile && !motion.boop && !motion.dizzy && !motion.scruff) {
      gaze = { x: 0, y: .72 };
      bob += 1.8;
    }
    if (!privateMode && !busy && now - this.tapAt < 500) {
      bob += Math.sin((now - this.tapAt) / 500 * Math.PI) * -3;
    }
    if ((privateMode || pose.startsWith('sleep') || expression === 'chin' || expression === 'happy') &&
      !this.extras.has(pose)) limbs = this.restingLimbs(seat);
    const extra = this.extras.get(pose);
    return {
      image: extra ?? this.torso, pose, stageTap: false,
      offset: { x: seat.x - centerX, y: seat.y - footY + bob },
      rotation, gaze, blink, petSmile, earFlick, converge: privateMode ? 0 : motion.boop?.converge ?? 0,
      spiral: privateMode ? undefined : motion.dizzy,
      sway: privateMode ? 0 : Math.sin(now / 575) * (motion.idle === 'tail' ? 11 : 5) - (motion.tailReaction ?? 0) * 12,
      limbs: extra ? undefined : limbs,
      armPose: motion.desk === 'gamepad' ? 'gamepad' : motion.desk === 'tablet' ? 'reach' : 'typing',
      tailReach: !privateMode && !extra ? motion.tailReach : undefined,
      thump: !privateMode && motion.cross ? { target: { x: 311, y: 319 - motion.cross.lift * 38 }, amount: motion.cross.amount * (.25 + .75 * motion.cross.lift), cue: 'thump' } : undefined,
    };
  }

  private worldToActor(frame: Frame, p: BudingPoint): BudingPoint {
    const x = p.x - frame.offset.x - centerX;
    const y = p.y - frame.offset.y - footY;
    const c = Math.cos(frame.rotation), s = Math.sin(frame.rotation);
    return { x: centerX + x * c + y * s, y: footY - x * s + y * c };
  }

  headHitZones(seat: BudingPoint, rotation: number) {
    const { center, headWidth, earTopY } = this.head;
    const eyeY = (this.eyes[0].ellipse[1] + this.eyes[1].ellipse[1]) / 2;
    const ellipse = (y: number, rx: number, ry: number) => {
      const x = center.x - centerX;
      const dy = y - footY;
      return {
        x: seat.x + x * Math.cos(rotation) - dy * Math.sin(rotation),
        y: seat.y + x * Math.sin(rotation) + dy * Math.cos(rotation),
        rx, ry,
      };
    };
    const crown = Math.min(center.y - 8, earTopY);
    const lowerFace = Math.max(eyeY + headWidth * .34, center.y + headWidth * .37);
    // The ears sit diagonally outward from the crown. Extend the upper half
    // so the ellipse hugs both ear tips without adding reach below the face.
    const headTop = crown - headWidth * .23;
    const headBottom = lowerFace + headWidth * .14;
    return {
      head: ellipse((headTop + headBottom) / 2, headWidth * .65, (headBottom - headTop) / 2),
      nose: ellipse(eyeY + headWidth * .14, headWidth * .21, headWidth * .16),
      chin: ellipse(eyeY + headWidth * .34, headWidth * .30, headWidth * .14),
    };
  }

  private actorToWorld(frame: Frame, p: BudingPoint): BudingPoint {
    const x = p.x - centerX, y = p.y - footY;
    const c = Math.cos(frame.rotation), s = Math.sin(frame.rotation);
    return { x: centerX + frame.offset.x + x * c - y * s,
      y: footY + frame.offset.y + x * s + y * c };
  }

  private transform(ctx: CanvasRenderingContext2D, frame: Frame): void {
    ctx.translate(frame.offset.x + centerX, frame.offset.y + footY);
    ctx.rotate(frame.rotation);
    ctx.translate(-centerX, -footY);
  }

  private localReach(frame: Frame): BudingTailReach | undefined {
    if (frame.thump) return frame.thump;
    if (frame.tailReach) return { ...frame.tailReach, target: this.worldToActor(frame, frame.tailReach.target) };
  }

  collarAnchor(frame: Frame): BudingPoint | null {
    if (!frame.limbs) return null;
    return this.actorToWorld(frame, { x: this.head.center.x, y: this.head.headphonesY + this.head.headWidth * .62 });
  }

  tailPoints(frame: Frame): BudingPoint[] {
    return this.tail?.points(frame.sway, this.localReach(frame)).map(p => this.actorToWorld(frame, p)) ?? [];
  }

  drawDeskContact(ctx: CanvasRenderingContext2D, frame: Frame): void {
    if (!frame.tailReach || frame.tailReach.amount < .2) return;
    const { x, y } = frame.tailReach.target;
    const gradient = ctx.createRadialGradient(x, y + 6, 1, x, y + 6, 22);
    gradient.addColorStop(0, 'rgba(47, 27, 20, .30)');
    gradient.addColorStop(1, 'rgba(47, 27, 20, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(x - 22, y - 16, 44, 44);
  }

  drawTailOverDesk(ctx: CanvasRenderingContext2D, frame: Frame): void {
    const reach = this.localReach(frame);
    if (!reach || !this.tail) return;
    if (!this.overDesk) {
      this.overDesk = document.createElement('canvas');
      [this.overDesk.width, this.overDesk.height] = runtimeTextureSize(width, height, this.installedDensity);
    }
    const brush = this.overDesk.getContext('2d')!;
    brush.setTransform(this.overDesk.width / width, 0, 0, this.overDesk.height / height, 0, 0);
    brush.clearRect(0, 0, width, height);
    this.tail.draw(brush, frame.sway, reach);
    brush.globalCompositeOperation = 'destination-out';
    brush.drawImage(frame.image, 0, 0, width, height);
    brush.globalCompositeOperation = 'source-over';
    ctx.save();
    this.transform(ctx, frame);
    ctx.drawImage(this.overDesk, 0, 0, width, height);
    ctx.restore();
  }

  private drawTorso(ctx: CanvasRenderingContext2D, frame: Frame): void {
    if (!frame.earFlick && !frame.rebound) {
      ctx.drawImage(frame.image, 0, 0, width, height);
      return;
    }
    const earY = Math.max(8, Math.min(footY - 44, this.head.earTopY));
    const headY = Math.max(earY + 12, Math.min(footY - 28,
      ...this.eyes.map(eye => eye.ellipse[1] - eye.ellipse[3] - 4)));
    const chestY = Math.min(footY - 9, Math.max(headY + 10, (this.reach.left.shoulder.y + this.reach.right.shoulder.y) / 2 + 40));
    const sourceY = [0, earY, headY, chestY, footY, height];
    const targetY = [0, earY + (frame.earFlick ?? 0) * 1.8, headY, chestY + (frame.rebound ?? 0) * 2.2, footY, height];
    for (let i = 1; i < sourceY.length; i++) {
      const span = sourceY[i] - sourceY[i - 1];
      const drawn = targetY[i] - targetY[i - 1];
      const sy = frame.image.height / height;
      ctx.drawImage(frame.image, 0, sy * sourceY[i - 1], frame.image.width, sy * span,
        0, targetY[i - 1], width, drawn);
    }
  }

  draw(ctx: CanvasRenderingContext2D, frame: Frame, foreground = false, headphones = 0,
    tailOverDesk = false, headset: DeskSkins['headphones'] = 'silver'): void {
    ctx.save();
    this.transform(ctx, frame);
    if (foreground) {
      if (frame.limbs && this.rig) {
        for (const side of ['left', 'right'] as const) {
          const paw = frame.limbs[side];
          const rest = this.extras.get(side === 'left' ? 'leftRest' : 'rightRest');
          if (rest && frame.armPose !== 'gamepad' && paw.mode === 'idle' && paw.idle > .995) {
            ctx.drawImage(rest, 0, 0, width, height);
          } else {
            this.rig.draw(ctx, { ...paw, ...this.worldToActor(frame, paw) }, side, frame.armPose, frame.image);
          }
        }
      }
    } else {
      const { center, headphonesY, headWidth } = this.head;
      if (headphones > 0) paintBudingHeadphones(ctx, center.x, headphonesY, headWidth / 112, false, headphones, headset);
      if (!tailOverDesk && (frame.limbs || frame.pose === 'angry')) this.tail?.draw(ctx, frame.sway, this.localReach(frame));
      this.drawTorso(ctx, frame);
      if (frame.limbs) paintBudingEyes(ctx, this.eyes, frame.image, frame.gaze, frame.blink, frame.converge,
        frame.spiral, frame.petSmile, frame.pose === 'angry');
      if (headphones > 0) paintBudingHeadphones(ctx, center.x, headphonesY, headWidth / 112, true, headphones, headset);
    }
    ctx.restore();
  }

  drawEdgePaw(ctx: CanvasRenderingContext2D): boolean {
    return this.rig?.drawEdgePaw(ctx) ?? false;
  }

  drawHandover(ctx: CanvasRenderingContext2D, seat: BudingPoint, motion: HandoverPose,
    shoulderTarget: BudingPoint | undefined, headphones: number, headset: DeskSkins['headphones'],
    deskLimbs?: BudingLimbs): void {
    if (!this.torso || motion.opacity <= 0) return;
    const nextSeat = { x: seat.x + motion.x, y: seat.y + motion.y };
    const limbs = this.restingLimbs(nextSeat);
    if (deskLimbs && motion.settlePaws > 0) {
      for (const side of ['left', 'right'] as const) {
        const paw = limbs[side], desk = deskLimbs[side];
        paw.x += (desk.x - paw.x) * motion.settlePaws;
        paw.y += (desk.y - paw.y) * motion.settlePaws;
        paw.idle += (desk.idle - paw.idle) * motion.settlePaws;
        paw.mode = desk.mode;
      }
    }
    if (motion.tap > 0 && shoulderTarget) {
      const side = motion.x > 0 ? 'left' : 'right';
      const paw = limbs[side];
      paw.x += (shoulderTarget.x - paw.x) * motion.tap;
      paw.y += (shoulderTarget.y - paw.y) * motion.tap;
      paw.pressed = motion.tap;
      paw.idle = 1 - motion.tap;
      paw.mode = 'poke';
    }
    const frame: Frame = {
      image: this.torso, pose: 'torso', stageTap: false,
      offset: { x: nextSeat.x - centerX, y: nextSeat.y - footY },
      rotation: motion.tilt, gaze: motion.gaze, blink: .48 * motion.surprise,
      petSmile: 0, converge: 0, sway: motion.sway, earFlick: motion.surprise, rebound: motion.rebound, limbs, armPose: 'typing',
    };
    ctx.save();
    ctx.globalAlpha *= motion.opacity;
    this.draw(ctx, frame, false, headphones, false, headset);
    this.draw(ctx, frame, true);
    ctx.restore();
  }
}
