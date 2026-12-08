interface AlphaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

// Return only the painted run that contains the center, with an exclusive right edge.
export function tailAlphaRun(image: AlphaImage, x: number, y: number): [number, number] | undefined {
  const { width, height, data } = image;
  const row = Math.floor(y), center = Math.floor(x);
  if (row < 0 || row >= height || center < 0 || center >= width) return;
  const painted = (column: number) => data[(row * width + column) * 4 + 3] >= 12;
  if (!painted(center)) return;
  let left = center, right = center + 1;
  while (left > 0 && painted(left - 1)) left--;
  while (right < width && painted(right)) right++;
  return [left, right];
}

export function medianRadius(values: number[], fallback: number): number {
  const sorted = values.filter(value => value > 0).sort((a, b) => a - b);
  if (!sorted.length) return fallback;
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) * .5;
}
