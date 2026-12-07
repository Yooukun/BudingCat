import type { TreatPhase } from './treatTypes';
import type { BudingLimbs } from './budingRig';
import type { BudingTailReach } from './budingTail';
import type { BudingPoint } from './budingTexture';

export interface BudingMotion {
  expression?: 'happy' | 'angry' | 'boop' | 'chin' | 'dizzy' | 'sleep';
  seat?: BudingPoint;
  deskLean?: number;
  gaze?: BudingPoint;
  blink?: number;
  boop?: { converge: number; shake: number; sneeze: number };
  doze?: { lids: number; nod: number };
  key?: BudingPoint;
  limbs?: BudingLimbs;
  typing?: boolean;
  pointer?: 'left' | 'right' | 'middle';
  desk?: 'gamepad' | 'tablet';
  deskBusy?: boolean;
  treat?: TreatPhase;
  lick?: number;
  idle?: 'groom' | 'stretch' | 'yawn' | 'knead' | 'doze' | 'tail' | 'tilt' | 'ear' | 'slowBlink' | 'look';
  idleProgress?: number;
  yawn?: number;
  stretch?: number;
  sleepDepth?: number;
  chin?: number;
  happy?: boolean;
  petSmile?: number;
  dizzy?: { amount: number; phase: number; wobble: number };
  scruff?: { amount: number; swing: number };
  cross?: { amount: number; lift: number; lash: number };
  tailReaction?: number;
  tailReach?: BudingTailReach;
}
