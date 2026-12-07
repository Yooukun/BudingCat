import type { BudingPoint } from './budingTexture';

export const HANDOVER_DURATION = 2800;
export const HANDOVER_TRAVEL = 180;

const unit = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => {
  const v = unit(n);
  return v * v * (3 - 2 * v);
};
const phase = (t: number, from: number, to: number) => ease((t - from) / (to - from));
const hop = (t: number, from: number, to: number, height: number) =>
  -Math.sin(Math.PI * unit((t - from) / (to - from))) * height;

export interface HandoverPose {
  x: number;
  y: number;
  scale: 1;
  opacity: number;
  settlePaws: number;
  tilt: number;
  gaze: BudingPoint;
  tap: number;
  surprise: number;
  sway: number;
  rebound: number;
}

export interface HandoverFrame {
  resident: HandoverPose;
  guest: HandoverPose;
  contacted: boolean;
  finished: boolean;
}

export function sampleHandover(elapsedMs: number, side: -1 | 1 = 1): HandoverFrame {
  const t = Math.max(0, elapsedMs);
  const approach = phase(t, 0, 820);
  const stepToSeat = phase(t, 1590, 2590);
  const depart = phase(t, 1420, 2390);
  const contact = phase(t, 810, 1110) - phase(t, 1190, 1510);
  const surprise = phase(t, 1110, 1190) - phase(t, 1250, 1510);
  const settle = t >= 2490 && t < HANDOVER_DURATION ? Math.sin((t - 2490) / 310 * 2 * Math.PI) * (1 - phase(t, 2490, HANDOVER_DURATION)) : 0;
  return {
    resident: {
      x: -side * HANDOVER_TRAVEL * depart,
      y: -7 * surprise + hop(t, 1410, 1780, 14) + hop(t, 1790, 2290, 11),
      scale: 1, opacity: 1 - phase(t, 2000, 2390), settlePaws: 0,
      tilt: side * (.07 * surprise - .055 * Math.sin(depart * Math.PI)),
      gaze: { x: side * phase(t, 100, 640), y: -.24 * surprise },
      tap: 0, surprise, rebound: -surprise + hop(t, 1740, 1820, -1), sway: side * (surprise * 8 + Math.sin(depart * 9) * 7),
    },
    guest: {
      x: side * (HANDOVER_TRAVEL - 44 * approach) * (1 - stepToSeat),
      y: hop(t, 15, 410, 13) + hop(t, 420, 840, 8) +
        hop(t, 1640, 2010, 13) + hop(t, 2050, 2530, 8) + settle * 2.5,
      scale: 1, opacity: phase(t, 30, 310), settlePaws: phase(t, 2400, HANDOVER_DURATION),
      tilt: -side * (.052 * contact + .055 * Math.sin(approach * Math.PI) + settle * .035),
      gaze: { x: -side * .66 * (1 - stepToSeat), y: .12 * contact },
      tap: contact, surprise: 0, rebound: settle + hop(t, 389, 465, -1), sway: side * Math.sin(t / 170) * 7 * (1 - phase(t, 2440, HANDOVER_DURATION)),
    },
    contacted: t >= 1110,
    finished: t >= HANDOVER_DURATION,
  };
}

export class BudingHandover {
  private startMs: number | undefined;
  private sounded = false;

  constructor(readonly side: -1 | 1 = 1) {}

  tick(now: number, onContact: () => void): HandoverFrame {
    this.startMs ??= now;
    const frame = sampleHandover(now - this.startMs, this.side);
    if (frame.contacted && !frame.finished && !this.sounded) {
      this.sounded = true;
      onContact();
    }
    return frame;
  }
}
