import { drawBudingMinimalLogo } from './budingMark';
import { drawMiniPawVector } from './catNameTag';
import type { KeySpec } from './keyboardLayout';

export const campCase = {
  shell: '#718464',
  rim: '#8d9b78',
  base: '#4a5842',
  plate: '#4d5946',
  screw: '#4a4936',
};

const cream = { top: '#f0e6d0', side: '#c0b196', ink: '#526145' };
const sage = { top: '#a2a975', side: '#777f51', ink: '#354932' };
const pine = { top: '#354f3d', side: '#24382d', ink: '#f5e9cd' };
const yellow = { top: '#e8b950', side: '#b18031', ink: '#543f24' };

const arrows = new Set(['left', 'down', 'up', 'right']);
const darkFunctionKeys = new Set(['f5', 'f6', 'f7', 'f8']);
const modifierLabels: Record<string, string> = {
  '⌃': 'Ctrl',
  '⌥': 'Opt',
  '⌘': 'Cmd',
  '⇪': 'Caps',
  '⇧': 'Shift',
  '⇥': 'Tab',
  '↹': 'Tab',
  '⌫': 'Backspace',
};

export function campKeyColors(key: KeySpec) {
  if (key.id === 'space' || key.id === 'enter' || darkFunctionKeys.has(key.id)) return pine;
  if (key.id === 'esc' || arrows.has(key.id)) return yellow;
  if (/^f\d+$/.test(key.id)) return cream;
  if (key.accent === 'mod' && key.id !== 'bslash') return sage;
  return cream;
}

export function paintCampLegend(
  ctx: CanvasRenderingContext2D,
  key: KeySpec,
  width: number,
  height: number,
  rotated: boolean,
  active = false,
): void {
  ctx.save();
  if (rotated) ctx.rotate(Math.PI);
  const ink = active ? '#17231b' : campKeyColors(key).ink;
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const space = key.id === 'space';
  if (space && !active) {
    const x = width * 0.21;
    ctx.font = `800 ${height * 0.52}px system-ui, sans-serif`;
    ctx.fillText('BUDINGCAT', -x, 0, width * 0.47);

    // Campsite silhouette printed across the rest of the spacebar.
    const y = height * 0.29;
    const h = height * 0.31;
    ctx.globalAlpha = 0.56;
    ctx.lineWidth = height * 0.064;
    ctx.beginPath();
    ctx.moveTo(width * 0.06, y);
    ctx.lineTo(width * 0.19, -h);
    ctx.lineTo(width * 0.24, -h * 0.26);
    ctx.lineTo(width * 0.27, -h * 0.71);
    ctx.lineTo(width * 0.42, y);
    ctx.closePath();
    ctx.moveTo(width * 0.15, -h * 0.34);
    ctx.lineTo(width * 0.19, -h * 0.02);
    ctx.lineTo(width * 0.21, -h * 0.37);
    ctx.stroke();
  } else if (key.id === 'enter' && !active) {
    ctx.font = `850 ${height * 0.41}px system-ui, sans-serif`;
    ctx.fillText('BUDING', 0, -height * 0.18, width * 0.82);
    ctx.font = `750 ${height * 0.28}px system-ui, sans-serif`;
    ctx.fillText('C A T', 0, height * 0.20, width * 0.82);
  } else if (key.id === 'esc' && !active) {
    ctx.lineWidth = height * 0.095;
    ctx.beginPath();
    ctx.moveTo(-height * 0.36, -height * 0.01);
    ctx.lineTo(0, -height * 0.36);
    ctx.lineTo(height * 0.36, -height * 0.01);
    ctx.closePath();
    ctx.moveTo(-height * 0.12, -height * 0.01);
    ctx.lineTo(0, -height * 0.16);
    ctx.lineTo(height * 0.12, -height * 0.01);
    ctx.stroke();
    ctx.font = `800 ${height * 0.31}px system-ui, sans-serif`;
    ctx.fillText('Esc', 0, height * 0.25);
  } else {
    const label = key.id === 'esc' ? 'Esc' : modifierLabels[key.label] ?? key.label;
    const size = label.length === 1 ? 0.63 : label.length > 5 ? 0.44 : 0.53;
    ctx.font = `750 ${height * size}px system-ui, sans-serif`;
    ctx.fillText(label, 0, 0, width * 0.88);
  }
  ctx.restore();
}


export function puddingKeyColors(key: KeySpec) {
  const milk = key.uWidth >= 1.5 || key.accent === 'mod';
  return { top: milk ? '#FAF8F3' : '#FAF0CC', side: milk ? '#D9D3CA' : '#DEC58B', ink: '#BA6C34' };
}

export function paintPuddingLegend(ctx: CanvasRenderingContext2D, key: KeySpec, width: number, height: number, rotated: boolean): void {
  ctx.save();
  if (rotated) ctx.rotate(Math.PI);
  const ink = puddingKeyColors(key).ink;
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const label = modifierLabels[key.label] ?? key.label;
  if (key.id === 'space') {
    const h = height * .69;
    const x = -width * .33;
    ctx.lineWidth = .65;
    ctx.beginPath();
    ctx.moveTo(x - h * .65, .1);
    ctx.lineTo(x, -h * .49);
    ctx.lineTo(x + h * .65, .1);
    ctx.lineTo(x + h * .46, .1);
    ctx.lineTo(x + h * .46, h * .38);
    ctx.lineTo(x - h * .46, h * .38);
    ctx.lineTo(x - h * .46, .1);
    ctx.closePath();
    ctx.fillStyle = '#ffe4ab';
    ctx.fill();
    ctx.stroke();
    drawBudingMinimalLogo(ctx, width * .28, -.1, h * 1.08, ink);
    drawMiniPawVector(ctx, -width * .16, .5, h * .18, '#DA8B48');
    drawMiniPawVector(ctx, width * .12, -.9, h * .18, '#DA8B48');
    ctx.fillStyle = ink;
    ctx.font = `650 ${height * .41}px system-ui, sans-serif`;
    ctx.fillText('Buding', 0, 0, width * .20);
  } else if (key.id === 'esc') {
    drawBudingMinimalLogo(ctx, 0, -.4, Math.min(width * .91, height * .94), ink);
  } else {
    ctx.font = `700 ${height * (label.length > 2 ? .42 : .59)}px system-ui, sans-serif`;
    ctx.fillText(label, key.id === 'enter' ? -width * .11 : 0, -.2, width * .82);
    if (key.id === 'enter') drawMiniPawVector(ctx, width * .31, 0, height * .17, '#DA8B48');
  }
  ctx.restore();
}
