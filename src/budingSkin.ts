import type { BudingPoint } from './budingTexture';

export const ACTOR_SPACE = { width: 420, height: 440, centerX: 196, footY: 308 } as const;
export const BUDING_LAYER_KEYS = ['torso', 'leftArm', 'rightArm', 'tail'] as const;

export interface BudingEye {
  ellipse: readonly [x: number, y: number, rx: number, ry: number];
  travel: readonly [x: number, y: number];
  lidColor: string;
  iris: readonly [string, string];
  tilt?: number;
}

export interface BudingArmSection {
  y: number;
  left: number;
  right: number;
  radius: number;
}

export interface BudingArm {
  shoulder: BudingPoint;
  rest: BudingPoint;
  profile: readonly BudingArmSection[];
  width: number;
  mirror?: boolean;
}

export interface DeskReach {
  leanBias: number;
  wideLeanBias: number;
  leanAngle: number;
  wideMouse?: BudingPoint;
  wideTablet?: BudingPoint;
  tabletYOffset: number;
}

export interface BudingManifest {
  schemaVersion: 2;
  id: string;
  name: string;
  canvas: { width: number; height: number; centerX: number; footY: number };
  head: { center: BudingPoint; earTopY: number; headWidth: number; headphonesY: number };
  eyes: readonly [BudingEye, BudingEye];
  arms: {
    left: BudingArm;
    right: BudingArm;
    shoulderBlend: number;
    deskSpread: readonly [number, number];
    gamepadSpread: number;
    outwardElbowTravel?: number;
    typingSpan?: number;
  } & DeskReach;
  tail: {
    root: BudingPoint;
    /** Increasing source image rows. The final joint connects to the torso. */
    joints: readonly (readonly [y: number, left: number, right: number])[];
    shaftEndY: number;
    frontThreshold: number;
  };
  layers: Record<typeof BUDING_LAYER_KEYS[number], string>;
  extras?: Record<string, string>;
  preview?: string;
  sourceSha256?: string;
}

export interface BudingSkinData {
  manifest: BudingManifest;
  files: Record<string, string>;
}

export const BUDING_EXTRA_KEYS = [
  'happy', 'angry', 'sleep', 'scruff', 'feed', 'groom', 'groomWipe', 'stretch', 'stretchReach',
  'yawn', 'sleepTuck', 'sleepLower', 'sleepSettle', 'leftRest', 'rightRest',
] as const;

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const color = (value: unknown): boolean => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const filePath = (value: unknown, folder: string): value is string => typeof value === 'string' &&
  new RegExp(`^${folder}/[a-z][a-z_0-9-]{0,39}\\.(?:png|webp)$`).test(value);
const point = (value: unknown, min: number, max: number): value is BudingPoint =>
  object(value) && within(value.x, min, max) && within(value.y, min, max);
const numericPair = (value: unknown, min: number, max: number) =>
  Array.isArray(value) && value.length === 2 && value.every(n => within(n, min, max));

/** Validate before resolving assets or initializing a renderer, including when opening a bundled directory. */
export function parseBudingManifest(value: unknown): BudingManifest {
  if (!object(value) || value.schemaVersion !== 2 || typeof value.id !== 'string' ||
    (!/^[a-z\d][a-z\d_-]{0,35}$/.test(value.id) || value.id.endsWith('-')) || typeof value.name !== 'string' ||
    value.name.trim().length === 0 || [...value.name].length > 40) {
    throw new Error('Invalid BudingCat v2 identity');
  }
  const { canvas, head, eyes, arms, tail, layers, extras, preview, sourceSha256 } = value;
  if (!object(canvas) || !within(canvas.width, 64, 2048) || !within(canvas.height, 64, 2048) ||
    !within(canvas.centerX, 0, canvas.width) || !within(canvas.footY, 0, canvas.height)) {
    throw new Error('Invalid canvas reference');
  }
  const extent = Math.max(canvas.width, canvas.height);
  if (!object(head) || !point(head.center, 0, extent) || !within(head.earTopY, 0, canvas.footY) ||
    !within(head.headphonesY, 0, canvas.height) || !within(head.headWidth, 12, canvas.width)) {
    throw new Error('Invalid head reference');
  }
  if (!Array.isArray(eyes) || eyes.length !== 2 || !eyes.every(eye => object(eye) &&
    Array.isArray(eye.ellipse) && eye.ellipse.length === 4 &&
    within(eye.ellipse[0], 0, canvas.width as number) && within(eye.ellipse[1], 0, canvas.height as number) &&
    within(eye.ellipse[2], .5, extent / 4) && within(eye.ellipse[3], .5, extent / 4) &&
    numericPair(eye.travel, 0, extent / 8) && (eye.tilt === undefined || within(eye.tilt, -Math.PI, Math.PI)) &&
    color(eye.lidColor) && Array.isArray(eye.iris) && eye.iris.length === 2 && eye.iris.every(color))) {
    throw new Error('Invalid eye ellipses or paint');
  }
  const validateArm = (arm: unknown) => object(arm) && point(arm.shoulder, 0, extent) &&
    point(arm.rest, 0, extent) && within(arm.width, .2, 3) &&
    (arm.mirror === undefined || typeof arm.mirror === 'boolean') &&
    Array.isArray(arm.profile) && arm.profile.length >= 3 && arm.profile.length <= 32 &&
    arm.profile.every((row: unknown, i: number, rows: unknown[]) => {
      const previous = rows[i - 1];
      return object(row) && within(row.y, 0, 1) && (!object(previous) || row.y > (previous.y as number)) &&
        within(row.left, 0, 1) && within(row.right, row.left + .001, 1) && within(row.radius, 1, extent / 5);
    });
  if (!object(arms) || !validateArm(arms.left) || !validateArm(arms.right) ||
    !within(arms.shoulderBlend, 0, 80) || !numericPair(arms.deskSpread, 0, 80) ||
    !within(arms.gamepadSpread, 0, 80) || !within(arms.leanBias, 0, extent / 3) ||
    !within(arms.wideLeanBias, 0, extent / 3) || !within(arms.leanAngle, 0, .25) ||
    !within(arms.tabletYOffset, -80, 80) ||
    (arms.outwardElbowTravel !== undefined && !within(arms.outwardElbowTravel, -1, 1)) ||
    (arms.typingSpan !== undefined && !within(arms.typingSpan, 32, 512)) ||
    (arms.wideMouse !== undefined && !point(arms.wideMouse, -80, 80)) ||
    (arms.wideTablet !== undefined && !point(arms.wideTablet, -80, 80))) {
    throw new Error('Invalid arm rig');
  }
  if (!object(tail) || !point(tail.root, 0, extent) || !within(tail.frontThreshold, 0, 1) ||
    !within(tail.shaftEndY, 0, canvas.height) || !Array.isArray(tail.joints) ||
    tail.joints.length < 3 || tail.joints.length > 40 ||
    !tail.joints.every((row: unknown, i: number, rows: unknown[][]) => Array.isArray(row) &&
      row.length === 3 && within(row[0], 0, canvas.height as number) &&
      (i === 0 || row[0] > (rows[i - 1][0] as number)) && within(row[1], 0, canvas.width as number) &&
      within(row[2], row[1] + .001, canvas.width as number)) ||
    tail.shaftEndY <= tail.joints[0][0] || tail.shaftEndY >= tail.joints[tail.joints.length - 1][0]) {
    throw new Error('Invalid tail rig');
  }
  if (!object(layers) || Object.keys(layers).length !== BUDING_LAYER_KEYS.length ||
    !BUDING_LAYER_KEYS.every(key => filePath(layers[key], 'layers')) ||
    new Set(Object.values(layers)).size !== BUDING_LAYER_KEYS.length ||
    (extras !== undefined && (!object(extras) || !Object.entries(extras).every(([key, path]) =>
      BUDING_EXTRA_KEYS.some(known => known === key) && filePath(path, 'extras')))) ||
    (preview !== undefined && preview !== 'preview.webp' && preview !== 'preview.png') ||
    (sourceSha256 !== undefined && (typeof sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sourceSha256)))) {
    throw new Error('Invalid BudingCat layer filenames');
  }
  return value as unknown as BudingManifest;
}

export function budingAssetPaths(manifest: BudingManifest): string[] {
  return [...new Set([
    ...Object.values(manifest.layers), ...Object.values(manifest.extras ?? {}),
    ...(manifest.preview ? [manifest.preview] : []),
  ])];
}

export function deskReachOffset(reach: DeskReach, pointerWeight: number, wideWeight: number): BudingPoint {
  return {
    x: -Math.max(reach.leanBias * pointerWeight, reach.wideLeanBias * wideWeight),
    y: -reach.leanAngle * pointerWeight,
  };
}
