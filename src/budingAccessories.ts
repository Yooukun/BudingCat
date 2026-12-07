import { drawBudingMinimalLogo } from './budingMark';
import type { DeskSkins } from './deskSkins';

export const dualSense = {
  left: { x: -19, y: 12 }, right: { x: 19, y: 12 },
  pad: { x: -37, y: -5 }, face: { x: 37, y: -5 },
};

export function paintBudingHeadphones(
  ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, front: boolean, amount = 1, style: DeskSkins['headphones'] = 'silver',
): void {
  if (amount <= .015) return;
  ctx.save();
  ctx.translate(x, y - 31 * (1 - amount));
  ctx.scale(scale, scale);
  ctx.globalAlpha *= Math.min(1, amount * 1.5);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (style === 'classic') {
    if (front) {
      for (const sign of [-1, 1]) {
        ctx.fillStyle = '#343f50';
        ctx.strokeStyle = '#7e8ba5';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(sign * 53, 8, 12, 20, sign * .07, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#7ebcf3';
        ctx.beginPath();
        ctx.ellipse(sign * 55, 8, 4.2, 10, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.beginPath();
      ctx.moveTo(-54, 4);
      ctx.bezierCurveTo(-65, -65, 65, -65, 54, 4);
      ctx.strokeStyle = '#8c9bb3';
      ctx.lineWidth = 11;
      ctx.stroke();
      ctx.strokeStyle = '#303747';
      ctx.lineWidth = 8.5;
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  if (!front) {
    ctx.beginPath();
    ctx.moveTo(-55, 4);
    ctx.bezierCurveTo(-60, -39, -31, -50, 0, -50);
    ctx.bezierCurveTo(31, -50, 60, -39, 55, 4);
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#a6a298';
    ctx.stroke();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#f4f0e9';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-30, -43);
    ctx.quadraticCurveTo(0, -52, 30, -43);
    ctx.strokeStyle = '#d1cbc0';
    ctx.lineWidth = 5.4;
    ctx.setLineDash([.7, 1.6]);
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    for (const sign of [-1, 1]) {
      ctx.save();
      ctx.translate(sign * 52, 8);
      ctx.rotate(sign * .15);
      const metal = ctx.createLinearGradient(-12, -18, 12, 19);
      metal.addColorStop(0, '#fffdfa');
      metal.addColorStop(.58, '#e8e3db');
      metal.addColorStop(1, '#bbb6ad');
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = '#aca89f';
      ctx.beginPath();
      ctx.moveTo(sign * 4, -12);
      ctx.lineTo(sign * 6, -27);
      ctx.stroke();
      ctx.fillStyle = '#d0c9be';
      ctx.beginPath();
      ctx.roundRect(-9 - 2 * sign, -16, 18, 35, 6.5);
      ctx.fill();
      ctx.fillStyle = metal;
      ctx.strokeStyle = '#b4aea4';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.roundRect(-10 + 2.3 * sign, -18, 19, 35, 7);
      ctx.fill();
      ctx.stroke();
      if (sign === 1) {
        ctx.fillStyle = '#a39b90';
        ctx.beginPath();
        ctx.roundRect(1, -20, 5, 2.3, 1);
        ctx.fill();
      }
      ctx.restore();
    }
  }
  ctx.restore();
}

interface DualSenseState {
  lx: number; ly: number; rx: number; ry: number; lt: number; rt: number;
  buttons: ArrayLike<number>;
}

const ink = '#252632';
const lit = '#82c9ff';

function slab(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, color: string): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = color;
  ctx.fill();
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

export function traceBudingControllerShell(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(-39, -31);
  ctx.quadraticCurveTo(-61, -36, -67, -13);
  ctx.quadraticCurveTo(-78, 13, -69, 45);
  ctx.quadraticCurveTo(-61, 58, -47, 43);
  ctx.quadraticCurveTo(-33, 23, -23, 21);
  ctx.quadraticCurveTo(0, 18, 23, 21);
  ctx.quadraticCurveTo(33, 23, 47, 43);
  ctx.quadraticCurveTo(61, 58, 69, 45);
  ctx.quadraticCurveTo(78, 13, 67, -13);
  ctx.quadraticCurveTo(61, -36, 39, -31);
  ctx.closePath();
}

export function paintBudingGamepad(ctx: CanvasRenderingContext2D, state: DualSenseState): void {
  const { buttons } = state;
  for (const s of [-1, 1]) {
    const x = s * 38;
    const trigger = s === -1 ? state.lt : state.rt;
    slab(ctx, x - 12, -47 + trigger * 3, 24, 13, 5, trigger > .08 ? lit : ink);
    slab(ctx, x - 14, -39, 28, 11, 4, buttons[s === -1 ? 4 : 5] > .08 ? lit : '#414151');
  }
  const shell = ctx.createLinearGradient(0, -34, 0, 49);
  shell.addColorStop(0, '#fffdfa');
  shell.addColorStop(1, '#d9d5ce');
  traceBudingControllerShell(ctx);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#8c8790';
  ctx.fillStyle = shell;
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(-26, -30); ctx.lineTo(26, -30); ctx.lineTo(34, 21);
  ctx.quadraticCurveTo(0, 34, -34, 21); ctx.closePath();
  ctx.fillStyle = '#292935';
  ctx.fill();
  slab(ctx, -23, -28, 46, 24, 4.6, '#12141a');
  slab(ctx, -24.8, -24, 1.4, 16, .7, lit);
  slab(ctx, 23.4, -24, 1.4, 16, .7, lit);

  const sticks = [[dualSense.left, state.lx, state.ly], [dualSense.right, state.rx, state.ry]] as const;
  for (const [p, vx, vy] of sticks) {
    circle(ctx, p.x, p.y, 13.0, '#14151d');
    const active = Math.hypot(vx, vy) > .1;
    circle(ctx, p.x + vx * 6.8, p.y - vy * 6.8, 9.5, active ? lit : '#686875');
    circle(ctx, p.x + vx * 6.8, p.y - vy * 6.8, 7.4, '#343643');
  }
  const { x: dx, y: dy } = dualSense.pad;
  slab(ctx, dx - 4, dy - 11, 8, 22, 1.8, ink);
  slab(ctx, dx - 11, dy - 4, 22, 8, 1.8, ink);
  for (const [i, x, y] of [[6, 0, -7], [7, 0, 7], [8, -7, 0], [9, 7, 0]]) {
    if (buttons[i] > .07) slab(ctx, dx + x - 3, dy + y - 3, 6, 6, 1.4, lit);
  }
  const { x, y } = dualSense.face;
  const symbols = [[0, 10.5, '×'], [10.5, 0, '○'], [-10.5, 0, '□'], [0, -10.5, '△']] as const;
  symbols.forEach(([ox, oy, label], i) => {
    circle(ctx, x + ox, y + oy + 1.1, 5.4, '#4d4b55');
    circle(ctx, x + ox, y + oy, 5.1, buttons[i] > .08 ? lit : '#31313d');
    ctx.fillStyle = buttons[i] > .08 ? '#212a40' : '#eeeef3';
    ctx.font = '8px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + ox, y + oy + .2);
  });
  slab(ctx, -18.8, -13, 8.4, 4, 1.7, buttons[11] > .08 ? lit : '#7a7a82');
  slab(ctx, 10.4, -13, 8.4, 4, 1.7, buttons[10] > .08 ? lit : '#7a7a82');
  circle(ctx, 0, 4, 3.0, '#747482');
  slab(ctx, -27, 22, 7.8, 3, 1, '#777887');
  slab(ctx, 19.2, 22, 7.8, 3, 1, '#777887');
}

export const xbe = {
  left: { x: -40, y: -10 }, right: { x: 19, y: 15 },
  pad: { x: -20, y: 15 }, face: { x: 41, y: -9 },
};

export function paintXbeGamepad(ctx: CanvasRenderingContext2D, state: DualSenseState): void {
  const { buttons } = state;
  for (const sign of [-1, 1]) {
    const x = sign * 38;
    const trigger = sign < 0 ? state.lt : state.rt;
    slab(ctx, x - 12, -45 + trigger * 3, 24, 13, 5, trigger > .08 ? lit : '#222329');
    slab(ctx, x - 14, -39, 28, 11, 4, buttons[sign < 0 ? 4 : 5] > .08 ? lit : '#52535A');
  }
  const shell = ctx.createLinearGradient(0, -37, 0, 50);
  shell.addColorStop(0, '#FEFEFD');
  shell.addColorStop(.63, '#DFE0E1');
  shell.addColorStop(1, '#ABACAE');
  traceBudingControllerShell(ctx);
  ctx.fillStyle = shell;
  ctx.fill();
  ctx.lineWidth = 1.7;
  ctx.strokeStyle = '#42454A';
  ctx.stroke();
  ctx.save();
  ctx.clip();
  for (const sign of [-1, 1]) {
    ctx.save();
    ctx.scale(sign, 1);
    const grip = ctx.createLinearGradient(37, 0, 73, 39);
    grip.addColorStop(0, '#33353A');
    grip.addColorStop(1, '#15161A');
    ctx.beginPath();
    ctx.moveTo(50, 1);
    ctx.quadraticCurveTo(61, -9, 71, -14);
    ctx.lineTo(85, 59);
    ctx.lineTo(24, 59);
    ctx.quadraticCurveTo(29, 32, 50, 1);
    ctx.fillStyle = grip;
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  for (const [p, vx, vy] of [[xbe.left, state.lx, state.ly], [xbe.right, state.rx, state.ry]] as const) {
    circle(ctx, p.x, p.y, 12.2, '#212125');
    circle(ctx, p.x + vx * 5, p.y - vy * 5, 9.8, '#4A4C53');
    circle(ctx, p.x + vx * 5, p.y - vy * 5, 7.9, '#25272C');
    circle(ctx, p.x + vx * 5 - 1.4, p.y - vy * 5 - 1.6, 4.7, '#31343A');
  }

  const { x: dx, y: dy } = xbe.pad;
  circle(ctx, dx, dy + 1.1, 13.5, '#41434A');
  circle(ctx, dx, dy, 13, '#A8AEB6');
  const silver = ['#F7F8F9', '#CFD4DB', '#DFE3E7', '#A0A7B0', '#CFD2D7', '#E9EBED', '#A7ACB4', '#F5F5F7'];
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4 - Math.PI / 8, b = a + Math.PI / 4;
    const active = (i === 0 && buttons[9] > .08) || (i === 2 && buttons[7] > .08)
      || (i === 4 && buttons[8] > .08) || (i === 6 && buttons[6] > .08);
    ctx.beginPath();
    ctx.moveTo(dx, dy);
    ctx.lineTo(dx + 12.2 * Math.cos(a), dy + 12.2 * Math.sin(a));
    ctx.lineTo(dx + 12.2 * Math.cos(b), dy + 12.2 * Math.sin(b));
    ctx.closePath();
    ctx.fillStyle = active ? lit : silver[i];
    ctx.fill();
  }
  ctx.fillStyle = '#A0A5AC';
  ctx.fillRect(dx - 1, dy - 7, 2, 14);
  ctx.fillRect(dx - 7, dy - 1, 14, 2);

  const { x, y } = xbe.face;
  const labels = [[0, 10.5, 'A'], [10.5, 0, 'B'], [-10.5, 0, 'X'], [0, -10.5, 'Y']] as const;
  labels.forEach(([ox, oy, label], i) => {
    circle(ctx, x + ox, y + oy + 1.2, 5.8, '#8C9097');
    circle(ctx, x + ox, y + oy, 5.4, buttons[i] > .08 ? lit : '#F8F8F8');
    ctx.fillStyle = '#4E5159';
    ctx.font = '650 7px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + ox, y + oy);
  });
  for (let i = -1; i <= 1; i++) slab(ctx, -2.1, 1.3 + i * 2.5, 4.2, 1.12, .5, i === 0 ? '#4C515B' : '#9EA2A9');
  slab(ctx, -16, -11, 7, 4, 1.7, buttons[11] > .08 ? lit : '#F7F7F7');
  slab(ctx, 9, -11, 7, 4, 1.7, buttons[10] > .08 ? lit : '#F7F7F7');
  circle(ctx, 0, -24, 8.1, '#222326');
  drawBudingMinimalLogo(ctx, 0, -24, 13, '#FAFAFA');
}
