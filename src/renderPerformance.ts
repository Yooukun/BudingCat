export const IDLE_FRAME_MS = 50;
const TEXTURE_SCALES = [.25, .375, .5, .75, 1, 1.25, 1.5, 2, 2.5, 3, 4];

export function runtimeTextureScale(backingPixelsPerUnit: number): number {
  const demand = Number.isFinite(backingPixelsPerUnit) ? backingPixelsPerUnit * 1.08 : 1;
  return TEXTURE_SCALES.find(scale => scale >= demand) ?? 4;
}

export function runtimeTextureSize(width: number, height: number, scale: number): [number, number] {
  const density = Math.min(scale, 2048 / Math.max(width, height));
  return [Math.max(1, Math.round(width * density)), Math.max(1, Math.round(height * density))];
}

export function pixelBucket(value: number, scale: number): number {
  return Math.round(value * scale * 4);
}

export function hasVisibleKeyPress(animations: Iterable<{ pressed: boolean; pressAmount: number }>): boolean {
  for (const animation of animations) {
    if (animation.pressed || animation.pressAmount > .01) return true;
  }
  return false;
}

export class StaticFrameGate {
  private previous?: string;

  shouldDraw(key?: string): boolean {
    if (key !== undefined && key === this.previous) return false;
    this.previous = key;
    return true;
  }

  reset(): void { this.previous = undefined; }
}

export function releaseCanvas(canvas?: HTMLCanvasElement): void {
  if (!canvas) return;
  canvas.width = canvas.height = 0;
}
