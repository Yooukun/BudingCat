import { ACTOR_SPACE, type BudingEye } from './budingSkin';
import type { BudingPoint } from './budingTexture';

/** The socket stays fixed. Only the iris detail moves inside its clipped aperture. */
export function paintBudingEyes(
  ctx: CanvasRenderingContext2D, pair: readonly [BudingEye, BudingEye], source: HTMLCanvasElement,
  gaze: BudingPoint, blink: number, converge: number, spiral?: { amount: number; phase: number },
  petSmile = 0,
  angry = false,
): void {
  for (const [index, eye] of pair.entries()) {
    const [x, y, rx, ry] = eye.ellipse;
    const tilt = eye.tilt ?? 0;
    const lateral = Math.max(-1, Math.min(1, gaze.x)) * (1 - converge) + (index === 0 ? 1 : -1) * converge;
    const vertical = Math.max(-1, Math.min(1, gaze.y)) * (1 - converge) + .4 * converge;
    const dx = lateral * (eye.travel[0] * (1 - converge) + Math.max(eye.travel[0], rx * .80) * converge);
    const dy = vertical * eye.travel[1];
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, tilt, 0, Math.PI * 2);
    ctx.clip();
    if (blink < .88 && (spiral || Math.abs(dx) + Math.abs(dy) > .15)) {
      const iris = ctx.createLinearGradient(x, y - ry, x, y + ry);
      iris.addColorStop(0, eye.iris[0]);
      iris.addColorStop(1, eye.iris[1]);
      ctx.fillStyle = iris;
      ctx.fillRect(x - rx - 2, y - ry - 2, rx * 2 + 4, ry * 2 + 4);
      if (spiral) {
        ctx.beginPath();
        for (let step = 0; step <= 34; step++) {
          const t = step / 34;
          const angle = (index === 0 ? 1 : -1) * t * Math.PI * 4 + spiral.phase;
          const px = x + Math.cos(angle) * t * rx * .83;
          const py = y + Math.sin(angle) * t * ry * .83;
          if (!step) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(2.1, rx * .23);
        ctx.strokeStyle = '#523627';
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.ellipse(x + dx, y + dy, rx * .73, ry * .86, tilt, 0, Math.PI * 2);
        ctx.clip();
        const sx = source.width / ACTOR_SPACE.width, sy = source.height / ACTOR_SPACE.height;
        ctx.drawImage(source, (x - rx) * sx, (y - ry) * sy, rx * 2 * sx, ry * 2 * sy,
          x - rx + dx, y - ry + dy, rx * 2, ry * 2);
      }
    }
    ctx.restore();

    if (blink > .04 || petSmile > .025) {
      const closure = Math.min(1, Math.max(blink, petSmile * 1.38) * 1.16);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(tilt);
      ctx.beginPath();
      const coverX = rx * 1.36, coverY = ry * 1.31;
      ctx.ellipse(0, 0, coverX, coverY, 0, 0, Math.PI * 2);
      ctx.clip();
      const edgeY = closure >= .96 ? 1.1 : -1 + 2 * closure;
      // Keep the gradient and its lid path in the same normalized eye coordinates.
      ctx.save();
      ctx.scale(coverX, coverY);
      const feather = ctx.createRadialGradient(0, 0, .8, 0, 0, 1);
      feather.addColorStop(0, eye.lidColor);
      feather.addColorStop(1, `${eye.lidColor}00`);
      ctx.beginPath();
      ctx.moveTo(-1, -1);
      ctx.lineTo(1, -1);
      ctx.lineTo(1, edgeY - .06);
      ctx.quadraticCurveTo(0, edgeY + .18, -1, edgeY - .06);
      ctx.closePath();
      ctx.fillStyle = feather;
      ctx.fill();
      ctx.restore();
      if (closure >= .96) {
        ctx.beginPath();
        ctx.moveTo(-rx * .87, -ry * .03);
        ctx.quadraticCurveTo(0, ry * (petSmile > .5 ? -.88 : .51), rx * .87, -ry * .03);
        ctx.lineWidth = Math.max(.8, rx * .13);
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#504037';
        ctx.stroke();
      }
      ctx.restore();
    }
    if (angry) {
      const inward = index === 0 ? 1 : -1;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x - inward * rx * .9, y - ry * 1.27);
      ctx.lineTo(x + inward * rx * .73, y - ry * .72);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.25, rx * .19);
      ctx.strokeStyle = '#553a2f';
      ctx.stroke();
      ctx.restore();
    }
    if (petSmile > .18) {
      ctx.save();
      ctx.translate(x + (index === 0 ? -.47 : .47) * rx, y + 1.42 * ry);
      ctx.rotate(tilt);
      ctx.scale(rx * 1.04, ry * .54);
      ctx.globalAlpha *= petSmile;
      const blush = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      blush.addColorStop(0, '#F08578AB');
      blush.addColorStop(1, '#F0857800');
      ctx.fillStyle = blush;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
  }
}
