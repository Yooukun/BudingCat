import { CHARACTER_IMAGE_SIZE, type CharacterPoint } from './characterImage';

const ATLAS_WIDTH = 64;
const ATLAS_HEIGHT = 160;
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

function atlasCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export class ImageCharacterArm {
  readonly width: number;
  readonly image: HTMLCanvasElement;

  constructor(
    source: HTMLImageElement,
    readonly shoulder: CharacterPoint,
    readonly paw: CharacterPoint,
    pawSpacing: number,
    private readonly side: -1 | 1,
  ) {
    this.width = Math.max(.027, Math.min(.049, pawSpacing * .46));
    this.image = this.sampleTexture(source);
  }

  private sampleTexture(source: HTMLImageElement): HTMLCanvasElement {
    const ctx = atlasCanvas(ATLAS_WIDTH, ATLAS_HEIGHT).getContext('2d', { willReadFrequently: true })!;
    const size = CHARACTER_IMAGE_SIZE;
    const tipTop = lerp(this.shoulder.y, this.paw.y, .9);
    const tipBottom = Math.min(1, this.paw.y + .045);
    for (let row = 0; row < ATLAS_HEIGHT; row++) {
      const t = row / ATLAS_HEIGHT;
      const y = t < .81
        ? lerp(this.shoulder.y, tipTop, t / .81)
        : lerp(tipTop, tipBottom, (t - .81) / .19);
      const center = lerp(this.shoulder.x, this.paw.x, Math.min(1, (y - this.shoulder.y) / Math.max(.08, this.paw.y - this.shoulder.y)));
      // The outer seated contour borders the flank. Keep it out of the moving
      // foreleg texture, while still sampling the original toes at the tip.
      const shaft = smooth((t - .13) / .26) * (1 - smooth((t - .78) / .13));
      const x = center - this.side * this.width * .50 * shaft;
      const width = this.width * (1.07 - .16 * t - .23 * shaft);
      ctx.drawImage(source, (x - width) * size, y * size, width * 2 * size, 1.2, 0, row, ATLAS_WIDTH, 1);
    }
    const blend = ctx.createLinearGradient(0, 0, 0, ATLAS_HEIGHT);
    blend.addColorStop(0, 'transparent');
    blend.addColorStop(.27, '#fff');
    blend.addColorStop(1, '#fff');
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = blend;
    ctx.fillRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);
    const texture = ctx.getImageData(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);
    for (let row = 0; row < ATLAS_HEIGHT; row++) {
      const t = (row + .5) / ATLAS_HEIGHT;
      const roundedTip = Math.max(0, (t - .86) / .14);
      const cap = Math.sqrt(1 - roundedTip * roundedTip);
      const shaftOnly = smooth((t - .24) / .18) * (1 - smooth((t - .88) / .055));
      const feather = lerp(.33, .12, smooth(t / .52));
      const contourFade = smooth((t - .28) / .29);
      for (let col = 0; col < ATLAS_WIDTH; col++) {
        const pixel = (row * ATLAS_WIDTH + col) * 4;
        const innerCol = Math.max(12, Math.min(49, col));
        const inner = (row * ATLAS_WIDTH + innerCol) * 4;
        // A strip can still catch the crease at its edge near the wrist.
        // Feather that dark edge into same-row fur and preserve the toe ink.
        const darkness = (
          texture.data[inner] - texture.data[pixel] +
          texture.data[inner + 1] - texture.data[pixel + 1] +
          texture.data[inner + 2] - texture.data[pixel + 2]
        ) / 3;
        const repair = shaftOnly * smooth((darkness - 6) / 20) * texture.data[inner + 3] / 255;
        const across = (col + .5) / ATLAS_WIDTH * 2 - 1;
        const inset = cap - Math.abs(across);
        // Shade inside the moving silhouette, with more definition toward the
        // chest and a gradual fade into the shoulder fur.
        const chestSide = smooth(.5 - across * this.side);
        const contour = contourFade * (1 - smooth((inset - .07) / .27));
        const shade = contour * lerp(.15, .35, chestSide);
        for (let channel = 0; channel < 3; channel++) {
          const fur = lerp(texture.data[pixel + channel], texture.data[inner + channel], repair);
          texture.data[pixel + channel] = fur * (1 - shade * (.85 + channel * .12));
        }
        texture.data[pixel + 3] *= smooth(inset / feather);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.putImageData(texture, 0, 0);
    return ctx.canvas;
  }

  /** Remove the source foreleg from the reusable torso while preserving the hind feet. */
  hideSeatedPaw(pixels: ImageData, original: Uint8ClampedArray): void {
    const size = pixels.width;
    const { data } = pixels;
    const span = Math.max(.08, this.paw.y - this.shoulder.y);
    const y0 = Math.max(0, Math.floor((this.shoulder.y + span * .2) * size));
    for (let row = y0; row < size; row++) {
      const y = row / size;
      const t = Math.min(1, (y - this.shoulder.y) / span);
      const center = lerp(this.shoulder.x, this.paw.x, t);
      const inset = this.width * lerp(1.54, 1.05, t);
      const columnFade = Math.max(.009, inset * .23);
      for (let col = Math.max(0, Math.floor((center - inset) * size)); col < Math.min(size, Math.ceil((center + inset) * size)); col++) {
        const pixel = (row * size + col) * 4;
        if (!data[pixel + 3]) continue;
        const distanceFromCenter = Math.abs(col / size - center);
        const arch = Math.min(1, distanceFromCenter / inset);
        const bellyEdge = this.paw.y - .004 - (1 - arch * arch) * .006;
        const toe = smooth((y - bellyEdge) / .012);
        const edge = 1 - smooth((distanceFromCenter - inset + columnFade) / columnFade);
        const mask = smooth((t - .2) / .34) * edge;
        if (mask < .005) continue;
        // Borrow a small patch from the chest above the legs. Repeating a single
        // donor column or sampling another leg pulls its outline into the patch.
        const donorX = lerp(this.shoulder.x, this.paw.x, .48) - this.side * this.width * .5;
        const donorY = this.shoulder.y + span * (.06 + .19 * t);
        const fromX = Math.max(2, Math.min(size - 3, Math.round((donorX + (col / size - center) * .56) * size)));
        const fromY = Math.max(2, Math.min(size - 3, Math.round(donorY * size)));
        const source = (fromY * size + fromX) * 4;
        const fill = mask * original[source + 3] / 255;
        for (let color = 0; color < 3; color++) {
          const fur = (original[source + color] * 2 + original[source + color - size * 8] +
            original[source + color + size * 8]) * .25;
          data[pixel + color] = lerp(data[pixel + color], fur, fill);
        }
        data[pixel + 3] *= 1 - smooth(edge * 2.7) * toe;
      }
    }
  }

}
