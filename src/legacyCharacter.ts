import type { CharacterImage, CharacterPoint } from './characterImage';
import { ImageCharacterArm, lerp } from './imageCharacterArm';
import type { BudingManifest } from './budingSkin';
import { readLayer, type BudingSkinSource } from './budingSkinSource';

const SIZE = 512;
const ACTOR_HEIGHT = 236;
const createCanvas = (w: number, h: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
};

/** One-time layer preparation for saved v1 single-image characters. */
class LegacyLayers {
  constructor(private readonly asset: CharacterImage, private readonly image: HTMLImageElement) {}

  prepare(id: string, name: string): BudingSkinSource {
    const { leftEye, rightEye, leftShoulder, rightShoulder, leftPaw, rightPaw, tailRoot } = this.asset.anchors;
    const span = Math.max(.05, Math.abs(leftPaw.x - rightPaw.x));
    const leftArm = new ImageCharacterArm(this.image, leftShoulder, leftPaw, span, -1);
    const rightArm = new ImageCharacterArm(this.image, rightShoulder, rightPaw, span, 1);
    const originX = 196 - (leftEye.x + rightEye.x) / 2 * ACTOR_HEIGHT;
    const originY = 308 - (1 - 12 / SIZE) * ACTOR_HEIGHT;
    const position = (p: CharacterPoint) => ({ x: originX + p.x * ACTOR_HEIGHT, y: originY + p.y * ACTOR_HEIGHT });
    const flat = createCanvas(SIZE, SIZE);
    const flatCtx = flat.getContext('2d', { willReadFrequently: true })!;
    flatCtx.drawImage(this.image, 0, 0, SIZE, SIZE);
    const original = flatCtx.getImageData(0, 0, SIZE, SIZE);
    const body = new ImageData(original.data.slice(), SIZE, SIZE);
    const leftEdge = this.findPawEdge(original, leftPaw, -1, span);
    const rightEdge = this.findPawEdge(original, rightPaw, 1, span);
    if (leftEdge && rightEdge && leftEdge.x < rightEdge.x &&
        Math.min(leftEdge.y, rightEdge.y) / SIZE - Math.max(leftShoulder.y, rightShoulder.y) >= .1) {
      this.repairBelly(body, leftEdge, rightEdge);
    } else {
      leftArm.hideSeatedPaw(body, original.data);
      rightArm.hideSeatedPaw(body, original.data);
      this.joinBelly(body, original.data);
    }
    const split = this.separateTail(original, body, tailRoot);
    const fullLayer = (pixels: ImageData) => {
      flatCtx.putImageData(pixels, 0, 0);
      const canvas = createCanvas(840, 880);
      canvas.getContext('2d')!.drawImage(flat, originX * 2, originY * 2, ACTOR_HEIGHT * 2, ACTOR_HEIGHT * 2);
      return canvas.toDataURL('image/png');
    };
    const makeArm = (rig: ImageCharacterArm) => ({
      shoulder: position(rig.shoulder), rest: position(rig.paw),
      width: Math.max(.4, Math.min(.95, rig.width * ACTOR_HEIGHT / 15)),
      profile: [.0, .15, .28, .43, .57, .72, .85, 1].map(y => ({ y, left: 0, right: 1, radius: 17 - 2 * y })),
    });
    const eyeRadius = Math.max(3, Math.min(10, Math.abs(rightEye.x - leftEye.x) * ACTOR_HEIGHT * .20));
    const eye = (p: CharacterPoint) => {
      const xy = position(p);
      const x = Math.max(0, Math.min(SIZE - 1, Math.round(p.x * SIZE)));
      const y = Math.max(0, Math.min(SIZE - 1, Math.round((p.y - eyeRadius / ACTOR_HEIGHT - .012) * SIZE)));
      const i = (y * SIZE + x) * 4;
      const lidColor = '#' + [...original.data.slice(i, i + 3)].map(v => v.toString(16).padStart(2, '0')).join('');
      return { ellipse: [xy.x, xy.y, eyeRadius, eyeRadius * .88] as const,
        travel: [eyeRadius * .30, eyeRadius * .24] as const, lidColor, iris: ['#776141', '#a38354'] as const };
    };
    const joints = split.rows.map(([y, left, right]) => [originY + y * ACTOR_HEIGHT,
      originX + left * ACTOR_HEIGHT, originX + right * ACTOR_HEIGHT] as const);
    const center = position({ x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 - .11 });
    const headWidth = Math.max(58, Math.min(128, Math.abs(rightEye.x - leftEye.x) * ACTOR_HEIGHT * 3));
    const layers = { torso: 'layers/torso.png', leftArm: 'layers/left_arm.png', rightArm: 'layers/right_arm.png', tail: 'layers/tail.png' };
    const manifest: BudingManifest = {
      schemaVersion: 2, id, name, canvas: { width: 420, height: 440, centerX: 196, footY: 308 },
      head: { center, headWidth, earTopY: center.y - headWidth * .32, headphonesY: center.y + headWidth * .34 },
      eyes: [eye(leftEye), eye(rightEye)],
      arms: { left: makeArm(leftArm), right: makeArm(rightArm), shoulderBlend: 14,
        deskSpread: [0, 0], gamepadSpread: 0, leanBias: 16, wideLeanBias: 17, leanAngle: .04, tabletYOffset: 0 },
      tail: { root: position(tailRoot), joints, shaftEndY: joints[joints.length - 2][0], frontThreshold: .16 },
      layers,
    };
    const files: Record<string, string> = {
      [layers.torso]: fullLayer(body), [layers.tail]: fullLayer(split.layer),
      [layers.leftArm]: leftArm.image.toDataURL('image/png'), [layers.rightArm]: rightArm.image.toDataURL('image/png'),
    };
    return { manifest, url: path => files[path] };
  }

  private separateTail(original: ImageData, body: ImageData, root: CharacterPoint) {
    const layer = new ImageData(SIZE, SIZE);
    const left = root.x < (this.asset.anchors.leftEye.x + this.asset.anchors.rightEye.x) / 2;
    const sign = left ? -1 : 1;
    const cx = Math.max(.07, Math.min(.93, root.x));
    const baseY = Math.max(.28, Math.min(.96, root.y));
    const topY = Math.max(.03, baseY - .60);
    // The user marks the tail root. Only split a distinct outer silhouette;
    // poses with a hidden tail may therefore retain a transparent tail layer.
    const measured: [number, number, number][] = [];
    for (let row = Math.round(topY * SIZE); row <= Math.round(baseY * SIZE); row++) {
      const y = row / SIZE;
      const cut = cx + sign * Math.max(.025, (baseY - y) * .12);
      const start = left ? 0 : Math.floor(cut * SIZE);
      const end = left ? Math.ceil(cut * SIZE) : SIZE;
      let lo = SIZE, hi = -1;
      for (let x = Math.max(0, start); x < Math.min(SIZE, end); x++) {
        const index = (row * SIZE + x) * 4;
        if (original.data[index + 3] < 8) continue;
        const edge = Math.min(1, Math.abs(x / SIZE - cut) * 100);
        lo = Math.min(lo, x); hi = Math.max(hi, x);
        layer.data.set(original.data.subarray(index, index + 4), index);
        layer.data[index + 3] *= edge;
      }
      if (hi - lo >= 8) measured.push([y, Math.max(0, (lo - 2) / SIZE), Math.min(1, (hi + 3) / SIZE)]);
    }
    if (measured.length > SIZE * .15 && measured[0][0] > .18) {
      for (let i = 3; i < layer.data.length; i += 4) body.data[i] *= 1 - layer.data[i] / 255;
      const rows = Array.from({ length: 10 }, (_, i) => measured[Math.round(i * (measured.length - 1) / 9)]);
      return { layer, rows };
    }
    return { layer: new ImageData(SIZE, SIZE),
      rows: Array.from({ length: 5 }, (_, i) => [topY + (baseY - topY) * i / 4, cx - .015, cx + .015]) };
  }

  private findPawEdge(original: ImageData, paw: CharacterPoint, direction: -1 | 1, spacing: number): CharacterPoint | null {
    const { data, width, height } = original;
    const centerX = Math.min(width - 1, Math.round(paw.x * width));
    const pawRow = Math.min(height - 1, Math.round(paw.y * height));
    const floor = (x: number) => {
      for (let y = Math.min(height - 1, pawRow + 25); y >= Math.max(0, pawRow - 27); y--) {
        if (data[(y * width + x) * 4 + 3] >= 128) return y;
      }
      return -1;
    };
    const toe = floor(centerX);
    if (toe < pawRow - 2) return null;
    const range = Math.round(Math.max(.04, Math.min(.12, spacing * .56)) * width);
    // The front toe normally extends below the join with the hind paw.
    // Trace that dip so a wide toe is not cut using the narrower arm width.
    for (let offset = 6; offset < range; offset++) {
      const x = centerX + direction * offset;
      if (x < 1 || x >= width - 1) return null;
      const y = floor(x);
      if (y < pawRow - 17) return null;
      if (y > toe - 5) continue;
      let edge = { x, y };
      for (let step = 1; step <= 8; step++) {
        const nextX = x + direction * step;
        if (nextX < 1 || nextX >= width - 1) break;
        const nextY = floor(nextX);
        if (nextY < pawRow - 17 || nextY > edge.y + 2) break;
        if (nextY < edge.y) edge = { x: nextX, y: nextY };
      }
      return edge;
    }
    return null;
  }

  private repairBelly(pixels: ImageData, left: CharacterPoint, right: CharacterPoint): void {
    const { data, width, height } = pixels;
    const { leftShoulder, rightShoulder } = this.asset.anchors;
    const shoulderY = (leftShoulder.y + rightShoulder.y) * height / 2;
    const shoulderCenter = (leftShoulder.x + rightShoulder.x) * width / 2;
    const shoulderWidth = Math.abs(rightShoulder.x - leftShoulder.x) * width;
    const bellyCenter = (left.x + right.x) / 2;
    const bellyWidth = right.x - left.x;
    const depth = (left.y + right.y) / 2 - shoulderY;
    const top = Math.floor(shoulderY + depth * .1);
    const lift = Math.min(12, bellyWidth * .05);
    // Sample a single wider block of chest texture across both legs. Sampling
    // separate narrow strips stretches the folds into vertical bands.
    const donor = document.createElement('canvas');
    donor.width = Math.ceil(Math.max(shoulderWidth, bellyWidth));
    donor.height = height - top;
    const ctx = donor.getContext('2d', { willReadFrequently: true })!;
    const sampleWidth = shoulderWidth * .42;
    ctx.drawImage(this.image, shoulderCenter - sampleWidth / 2, shoulderY - depth * .23,
      sampleWidth, depth * .47, 0, 0, donor.width, donor.height);
    const fur = ctx.getImageData(0, 0, donor.width, donor.height).data;
    for (let y = top; y < height; y++) {
      const t = Math.min(1, (y - top) / (depth * .78));
      const start = lerp(shoulderCenter - shoulderWidth / 2, left.x, t);
      const end = lerp(shoulderCenter + shoulderWidth / 2, right.x, t);
      for (let x = Math.ceil(start); x <= Math.floor(end); x++) {
        const u = (x - start) / (end - start);
        const dest = (y * width + x) * 4;
        const source = ((y - top) * donor.width + Math.floor(u * (donor.width - 1))) * 4;
        const blend = Math.min(1, (y - top) / (depth * .32), Math.min(x - start, end - x) / 10) * fur[source + 3] / 255;
        for (let channel = 0; channel < 3; channel++) {
          data[dest + channel] = lerp(data[dest + channel], fur[source + channel], blend);
        }
        const contourY = lerp(left.y, right.y, u) - Math.sin(Math.PI * u) * lift;
        if (t === 1 && x > left.x && x < right.x && y >= Math.floor(contourY)) {
          data[dest + 3] *= Math.max(0, Math.min(1, (contourY - y + 1) / 2));
        }
      }
    }
  }

  private joinBelly(pixels: ImageData, original: Uint8ClampedArray): void {
    const { leftShoulder, rightShoulder, leftPaw, rightPaw } = this.asset.anchors;
    const size = pixels.width;
    const top = (leftShoulder.y + rightShoulder.y) / 2;
    const bottom = (leftPaw.y + rightPaw.y) / 2;
    const center = (leftPaw.x + rightPaw.x) / 2;
    const shoulderCenter = (leftShoulder.x + rightShoulder.x) / 2;
    const lowerWidth = Math.min(.055, Math.abs(rightPaw.x - leftPaw.x) * .63);
    const upperWidth = Math.max(lowerWidth, Math.min(.096, Math.abs(rightShoulder.x - leftShoulder.x) * .42));
    if (bottom - top < .09 || lowerWidth < .012) return;
    for (let row = Math.ceil((top + (bottom - top) * .015) * size); row < Math.min(size, (bottom + .06) * size); row++) {
      const y = row / size;
      const partial = Math.min(1, (y - top) / (bottom - top));
      const mid = lerp(shoulderCenter, center, partial);
      const width = lerp(upperWidth, lowerWidth, Math.min(1, partial / .73));
      const fade = Math.min(1, Math.max(0, (partial - .015) / .20));
      const opacity = fade * fade * (3 - 2 * fade);
      // Borrow intact bib texture from above the seated shoulder folds.
      const sampleY = Math.max(0, Math.min(size - 1, Math.floor(lerp(top, bottom, -.21 + partial * .19) * size)));
      for (let col = Math.max(0, Math.ceil((mid - width) * size)); col < Math.min(size, (mid + width) * size); col++) {
        const distance = Math.abs(col / size - mid) / width;
        const blend = opacity * Math.min(1, (1 - distance) * 3.5);
        const sampleX = Math.max(0, Math.min(size - 1, Math.floor((shoulderCenter + (col / size - mid) * .49) * size)));
        const from = (sampleY * size + sampleX) * 4;
        const to = (row * size + col) * 4;
        if (original[from + 3] < 200 || original[to + 3] < 12) continue;
        const edge = bottom - .008 + distance * distance * .004;
        const cover = Math.max(0, Math.min(1, (edge + .004 - y) * size));
        for (let channel = 0; channel < 4; channel++) {
          const target = channel === 3 ? original[from + 3] * cover : original[from + channel];
          pixels.data[to + channel] = lerp(pixels.data[to + channel], target, blend);
        }
      }
    }
  }


}

export async function adaptLegacyCharacter(id: string, name: string, image: CharacterImage): Promise<BudingSkinSource> {
  const original = await readLayer('data:image/png;base64,' + image.png);
  return new LegacyLayers(image, original).prepare(id, name);
}
