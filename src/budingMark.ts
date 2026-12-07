/** Rounded cheek and ear outline from the BudingCat tray mark, on a 24×24 grid. */
const HEAD = 'M4.3 9.8 3.5 4.4Q3.1 2.1 5.2 3.2L9 6.2Q12 5.2 15 6.2l3.8-3q2.1-1.1 1.7 1.2l-.8 5.4q1.4 2.2 1.4 4.7c0 4.9-3.6 6.7-9.1 6.7s-9.1-1.8-9.1-6.7q0-2.5 1.4-4.7Z';
const FACE = 'M8.2 12.2h.08m7.44 0h.08M10.9 14.5q1.1-1 2.2 0M12 14.8q-.55 2.15-2.3 1.35m2.3-1.35q.55 2.15 2.3 1.35';

let head: Path2D | undefined;
let face: Path2D | undefined;
export const budingHeadOutline = (): Path2D => head ??= new Path2D(HEAD);

export function drawBudingMinimalLogo(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, color: string): void {
  ctx.save();
  ctx.translate(x - size / 2, y - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.6;
  ctx.stroke(budingHeadOutline());
  ctx.lineWidth = 1.8;
  ctx.stroke(face ??= new Path2D(FACE));
  ctx.restore();
}
