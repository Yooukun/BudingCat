export interface PixelPoint { x: number; y: number }
export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}
export type Color = [number, number, number];
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export const raster = (width: number, height: number, data?: ArrayLike<number>): Raster => ({
  width, height, data: data ? new Uint8ClampedArray(data) : new Uint8ClampedArray(width * height * 4),
});
export const copyRaster = (image: Raster) => raster(image.width, image.height, image.data);
const offset = (image: Raster, x: number, y: number) => (clamp(Math.round(y), 0, image.height - 1) * image.width + clamp(Math.round(x), 0, image.width - 1)) * 4;
export const getColor = (image: Raster, x: number, y: number): Color => {
  const i = offset(image, x, y);
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
};
export const hexColor = (color: Color) => '#' + color.map(n => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
const distance = (data: Uint8ClampedArray, i: number, color: Color) =>
  Math.max(Math.abs(data[i] - color[0]), Math.abs(data[i + 1] - color[1]), Math.abs(data[i + 2] - color[2]));

function neighbors(i: number, width: number, height: number, accept: (n: number) => void): void {
  if (i % width) accept(i - 1);
  if (i % width < width - 1) accept(i + 1);
  if (i >= width) accept(i - width);
  if (i < width * (height - 1)) accept(i + width);
}

export function alphaBounds(image: Raster, threshold = 20) {
  let left = image.width, top = image.height, right = -1, bottom = -1;
  for (let i = 0; i < image.width * image.height; i++) {
    if (image.data[i * 4 + 3] <= threshold) continue;
    const x = i % image.width, y = Math.floor(i / image.width);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return right < 0 ? undefined : { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 };
}

/** Flood only pixels reachable from an edge or one of the picked points. */
export function removeBackground(image: Raster, tolerance: number, points?: readonly PixelPoint[]): Raster {
  const { width, height, data } = image;
  const result = copyRaster(image);
  const count = width * height;
  const visited = new Uint8Array(count);
  const queue = new Int32Array(count);
  const edge = [];
  for (let x = 0; x < width; x++) edge.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) edge.push(y * width, y * width + width - 1);
  const seeds = points?.map(p => offset(image, p.x, p.y) / 4) ?? edge;
  if (!points && edge.filter(i => data[4 * i + 3] <= 15).length > edge.length * .75) return result;
  const key = (i: number) => [data[i * 4] >> 4, data[i * 4 + 1] >> 4, data[i * 4 + 2] >> 4].join(',');
  const edgeColors = new Map<string, { index: number; count: number }>();
  for (const i of seeds) {
    if (data[i * 4 + 3] <= 15) continue;
    const k = key(i), group = edgeColors.get(k);
    if (group) group.count++;
    else edgeColors.set(k, { index: i, count: 1 });
  }
  const palette = [...edgeColors.values()]
    .filter(group => points || group.count > Math.max(1, edge.length * .007))
    .sort((a, b) => b.count - a.count).slice(0, points ? 32 : 12)
    .map(({ index }) => getColor(image, index % width, Math.floor(index / width)));
  if (!palette.length) return result;
  let read = 0, write = 0;
  const add = (i: number) => {
    if (visited[i]) return;
    visited[i] = 1;
    if (data[i * 4 + 3] > 15 && !palette.some(color => distance(data, i * 4, color) <= tolerance)) return;
    queue[write++] = i;
    result.data[i * 4 + 3] = 0;
  };
  for (const i of seeds) add(i);
  while (read < write) neighbors(queue[read++], width, height, add);
  return result;
}

/** Keep the principal silhouette and any substantial separate pieces (for example a detached tail). */
export function cleanIslands(image: Raster, fraction = .006): Raster {
  const { width, height, data } = image;
  const seen = new Uint8Array(width * height), queue = new Int32Array(seen.length);
  const components: number[][] = [];
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] || data[i * 4 + 3] <= 7) continue;
    let head = 0, tail = 1;
    queue[0] = i; seen[i] = 1;
    while (head < tail) {
      neighbors(queue[head++], width, height, n => {
        if (seen[n] || data[n * 4 + 3] <= 7) return;
        seen[n] = 1; queue[tail++] = n;
      });
    }
    components.push(Array.from(queue.subarray(0, tail)));
  }
  const largest = components.reduce((size, part) => Math.max(size, part.length), 0);
  const result = copyRaster(image);
  for (let i = 0; i < seen.length; i++) if (!seen[i]) result.data[i * 4 + 3] = 0;
  for (const part of components) if (part.length < Math.max(3, largest * fraction)) {
    for (const i of part) result.data[i * 4 + 3] = 0;
  }
  return result;
}

/** Replace matte-contaminated edge RGB with nearby opaque foreground colors, preserving alpha. */
export function defringe(image: Raster): Raster {
  const result = copyRaster(image);
  const { width, height, data } = image;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, alpha = data[i + 3];
    if (alpha === 0 || alpha >= 244) continue;
    let best = 17, donor = -1;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const distance = dx * dx + dy * dy;
      if (distance >= best || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
      const candidate = ((y + dy) * width + x + dx) * 4;
      if (data[candidate + 3] >= 248) { best = distance; donor = candidate; }
    }
    if (donor >= 0) {
      const mix = (1 - alpha / 255) * .95;
      for (let c = 0; c < 3; c++) result.data[i + c] = data[i + c] * (1 - mix) + data[donor + c] * mix;
    }
  }
  return result;
}

export function paintDisk(width: number, height: number, at: PixelPoint, radius: number, softness: number,
  apply: (index: number, weight: number, x: number, y: number) => void): void {
  const falloff = Math.max(.1, radius * softness);
  for (let y = Math.max(0, Math.floor(at.y - radius)); y <= Math.min(height - 1, at.y + radius); y++) {
    for (let x = Math.max(0, Math.floor(at.x - radius)); x <= Math.min(width - 1, at.x + radius); x++) {
      const weight = clamp((radius - Math.hypot(x - at.x, y - at.y)) / falloff, 0, 1);
      if (weight) apply(y * width + x, weight, x, y);
    }
  }
}

/** Find local texture donors by matching the known pixels around a small block. */
export function inpaintPatches(image: Raster, hole: Uint8Array): Raster {
  const { width, height, data } = image;
  const output = copyRaster(image), done = new Uint8Array(hole.length);
  const bounds = alphaBounds(image);
  if (!bounds) return output;
  const block = 5, stride = 3;
  const at = (x: number, y: number) => y * width + x;
  const known = (i: number) => data[i * 4 + 3] > 180 && (!hole[i] || !!done[i]);
  for (let y = bounds.top; y <= bounds.bottom; y += block) {
    for (let x = bounds.left; x <= bounds.right; x += block) {
      const missing: [number, number][] = [];
      for (let j = y; j < Math.min(height, y + block); j++) for (let i = x; i < Math.min(width, x + block); i++) {
        if (hole[at(i, j)] && data[at(i, j) * 4 + 3]) missing.push([i, j]);
      }
      if (!missing.length) continue;
      const context: [number, number][] = [];
      for (let j = Math.max(bounds.top, y - stride); j <= Math.min(bounds.bottom, y + block + stride); j += 2) {
        for (let i = Math.max(bounds.left, x - stride); i <= Math.min(bounds.right, x + block + stride); i += 2) {
          if (known(at(i, j))) context.push([i, j]);
        }
      }
      let best = Infinity, dx = 0, dy = 0;
      for (let sy = Math.max(bounds.top + stride, y - 39); sy < Math.min(bounds.bottom - block, height - block - stride, y + 14); sy += stride) {
        for (let sx = Math.max(bounds.left + stride, x - 33); sx < Math.min(bounds.right - block, width - block - stride, x + 34); sx += stride) {
          const px = sx - x, py = sy - y;
          if (missing.some(([i, j]) => {
            const n = at(i + px, j + py);
            return hole[n] || data[n * 4 + 3] < 210;
          })) continue;
          let error = Math.hypot(px, py) * 22 + Math.abs(py) * 3;
          for (const [i, j] of context) {
            const a = at(i, j) * 4, b = at(i + px, j + py) * 4;
            if (data[b + 3] < 195 || hole[b / 4]) { error += 210; continue; }
            for (let c = 0; c < 3; c++) error += Math.abs(output.data[a + c] - data[b + c]);
            if (error >= best) break;
          }
          if (error < best) { best = error; dx = px; dy = py; }
        }
      }
      for (const [i, j] of missing) {
        const n = at(i, j), target = n * 4;
        if (!Number.isFinite(best)) continue;
        const donor = at(i + dx, j + dy) * 4;
        const weight = hole[n] / 255;
        for (let c = 0; c < 3; c++) output.data[target + c] = data[target + c] * (1 - weight) + data[donor + c] * weight;
        done[n] = 1;
      }
    }
  }
  const softened = copyRaster(output);
  for (let y = bounds.top + 1; y < bounds.bottom; y++) for (let x = bounds.left + 1; x < bounds.right; x++) {
    const i = y * width + x, weight = hole[i] / 255;
    if (!weight || !done[i]) continue;
    const nearby = [i - 1, i + 1, i - width, i + width].filter(n => output.data[n * 4 + 3] > 170);
    if (!nearby.length) continue;
    for (let channel = 0; channel < 3; channel++) {
      const average = nearby.reduce((sum, n) => sum + output.data[n * 4 + channel], 0) / nearby.length;
      softened.data[i * 4 + channel] += (average - output.data[i * 4 + channel]) * weight * .48;
    }
  }
  return softened;
}
