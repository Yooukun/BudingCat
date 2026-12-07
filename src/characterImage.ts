import { t } from './i18n';

export const CHARACTER_IMAGE_SIZE = 512;
const MAX_INPUT_BYTES = 15 * 1024 * 1024;
const MAX_INPUT_PIXELS = 24_000_000;
export const CHARACTER_ANCHORS = ['leftEye', 'rightEye', 'leftShoulder', 'rightShoulder', 'leftPaw', 'rightPaw', 'tailRoot'] as const;
export type CharacterAnchor = typeof CHARACTER_ANCHORS[number];
export type CharacterPoint = { x: number; y: number };
export interface CharacterImage {
  version: 1;
  png: string;
  anchors: Record<CharacterAnchor, CharacterPoint>;
}

export const DEFAULT_CHARACTER_ANCHORS: Record<CharacterAnchor, CharacterPoint> = {
  leftEye: { x: .34, y: .31 },
  rightEye: { x: .58, y: .31 },
  leftShoulder: { x: .3, y: .57 },
  rightShoulder: { x: .62, y: .57 },
  leftPaw: { x: .375, y: .934 },
  rightPaw: { x: .456, y: .936 },
  tailRoot: { x: .72, y: .81 },
};

function distanceFrom(data: Uint8ClampedArray, index: number, rgb: number[]): number {
  return Math.max(...rgb.map((channel, i) => Math.abs(data[index + i] - channel)));
}

function removeSolidBackground(pixels: ImageData): void {
  const { width, height, data } = pixels;
  const samples = [0, width - 1, width * (height - 1), width * height - 1];
  const rgb = Array.from(data.subarray(0, 3));
  if (samples.some((i) => distanceFrom(data, i * 4, rgb) > 18)) {
    throw new Error(t('character_import.background_error'));
  }

  const queued = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let next = 0;
  let end = 0;
  const enqueue = (index: number) => {
    if (queued[index] || distanceFrom(data, index * 4, rgb) > 25) return;
    queued[index] = 1;
    queue[end++] = index;
  };
  for (let x = 0; x < width; x++) {
    enqueue(x);
    enqueue(width * (height - 1) + x);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueue(y * width);
    enqueue(y * width + width - 1);
  }
  while (next < end) {
    const index = queue[next++];
    const x = index % width;
    data[index * 4 + 3] = 0;
    if (x > 0) enqueue(index - 1);
    if (x < width - 1) enqueue(index + 1);
    if (index >= width) enqueue(index - width);
    if (index < width * (height - 1)) enqueue(index + width);
  }
  if (end < width * height * .035) {
    throw new Error(t('character_import.background_error'));
  }
}

export async function prepareCharacterImage(file: File): Promise<{ canvas: HTMLCanvasElement; png: string }> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > MAX_INPUT_BYTES) {
    throw new Error(t('character_import.format_error'));
  }

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    const decoded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(t('character_import.open_error')));
    });
    image.src = url;
    await decoded;
    if (Math.min(image.naturalWidth, image.naturalHeight) < 128 || image.naturalWidth * image.naturalHeight > MAX_INPUT_PIXELS) {
      throw new Error(t('character_import.size_error'));
    }

    const working = document.createElement('canvas');
    const scale = Math.min(1, CHARACTER_IMAGE_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
    working.width = Math.max(1, Math.round(image.naturalWidth * scale));
    working.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = working.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0, working.width, working.height);
    const { width, height } = working;
    const pixels = ctx.getImageData(0, 0, width, height);
    let transparentCount = 0;
    for (let offset = 3; offset < pixels.data.length; offset += 4) {
      if (pixels.data[offset] <= 12) transparentCount++;
    }
    if (transparentCount < width * height * .025) {
      removeSolidBackground(pixels);
      ctx.putImageData(pixels, 0, 0);
    }

    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels.data[(y * width + x) * 4 + 3] < 24) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    const cropWidth = right - left + 1;
    const cropHeight = bottom - top + 1;
    if (cropWidth < 32 || cropHeight < 48) {
      throw new Error(t('character_import.subject_error'));
    }

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = CHARACTER_IMAGE_SIZE;
    const contentSize = CHARACTER_IMAGE_SIZE - 24;
    const fit = contentSize / Math.max(cropWidth, cropHeight);
    const dw = cropWidth * fit;
    const dh = cropHeight * fit;
    canvas.getContext('2d')!.drawImage(
      working, left, top, cropWidth, cropHeight,
      (canvas.width - dw) / 2, canvas.height - dh - 12, dw, dh,
    );
    return { canvas, png: canvas.toDataURL('image/png').split(',', 2)[1] };
  } finally {
    URL.revokeObjectURL(url);
  }
}
