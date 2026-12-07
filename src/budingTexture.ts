export interface BudingPoint {
  x: number;
  y: number;
}

type Triangle = readonly [BudingPoint, BudingPoint, BudingPoint];

export function drawBudingTriangle(
  ctx: CanvasRenderingContext2D, image: CanvasImageSource, source: Triangle, target: Triangle,
): void {
  const [s, p, q] = source;
  const [t, u, v] = target;
  const sx = p.x - s.x, sy = p.y - s.y, tx = q.x - s.x, ty = q.y - s.y;
  const det = sx * ty - sy * tx;
  if (Math.abs(det) < 0.01) return;
  const dx = u.x - t.x, dy = u.y - t.y, ex = v.x - t.x, ey = v.y - t.y;
  const a = (dx * ty - ex * sy) / det, b = (dy * ty - ey * sy) / det;
  const c = (ex * sx - dx * tx) / det, d = (ey * sx - dy * tx) / det;

  ctx.save();
  ctx.beginPath();
  // Give adjacent triangles a small overlap so antialiasing cannot open seams.
  const center = { x: (t.x + u.x + v.x) / 3, y: (t.y + u.y + v.y) / 3 };
  target.forEach((point, index) => {
    const x = point.x - center.x, y = point.y - center.y;
    const spread = 1 + .52 / Math.max(1, Math.hypot(x, y));
    const px = center.x + x * spread, py = center.y + y * spread;
    if (index === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, t.x - a * s.x - c * s.y, t.y - b * s.x - d * s.y);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
}
