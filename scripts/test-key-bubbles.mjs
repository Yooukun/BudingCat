import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const { formatBubbleForVk, resolveKeyByVk } = await vite.ssrLoadModule('/src/keyboardLayout.ts');

function bubble(vk, layout) {
  return formatBubbleForVk(vk, resolveKeyByVk(vk, layout), layout);
}

test('65-key Esc and backtick share a cap but have different bubbles', () => {
  const esc = resolveKeyByVk(0x1b, '65');
  assert.equal(resolveKeyByVk(0xc0, '65'), esc);
  assert.equal(bubble(0xc0, '65'), '`');
  assert.equal(bubble(0x1b, '65'), 'Esc');
  assert.equal(esc.vkCodes[0], 0x1b);
  assert.equal(bubble(esc.vkCodes[0], '65'), 'Esc');
});

test('65-key function and navigation aliases show the actual key', () => {
  for (let i = 0; i < 12; i++) {
    const primary = [...'1234567890-='][i];
    const vk = 0x70 + i;
    assert.equal(bubble(vk, '65'), `F${i + 1}`);
    assert.equal(bubble(resolveKeyByVk(vk, '65').vkCodes[0], '65'), primary);
  }
  for (const [vk, label, primaryLabel] of [
    [0x2e, 'Del', '⌫'], [0x2d, 'Ins', '\\'], [0x24, 'Home', '\\'],
    [0x23, 'End', '←'], [0x21, 'PgUp', '↑'], [0x22, 'PgDn', '↓'],
  ]) {
    assert.equal(bubble(vk, '65'), label);
    assert.equal(bubble(resolveKeyByVk(vk, '65').vkCodes[0], '65'), primaryLabel);
  }
});

test('numpad character equivalents and non-compact layouts retain their labels', () => {
  assert.equal(resolveKeyByVk(0x6b, '65'), resolveKeyByVk(0xbb, '65'));
  assert.equal(bubble(0x6b, '65'), '+');
  assert.equal(bubble(0xbb, '65'), '=');
  const rightCtrl = resolveKeyByVk(0xa3, '65');
  assert.equal(bubble(0xa3, '65'), rightCtrl.id === 'ralt' ? 'Ctrl' : '⌃');
  for (const [vk, expected] of [[0x61, '1'], [0x6d, '-'], [0x6e, '.'], [0x6f, '/'], [0x10d, '↵']]) {
    assert.equal(bubble(vk, '65'), expected);
  }
  for (const layout of ['macbook', '98', '108']) {
    assert.notEqual(resolveKeyByVk(0xc0, layout), resolveKeyByVk(0x1b, layout));
    assert.equal(bubble(0xc0, layout), '`');
  }
  assert.equal(bubble(0x140, 'macbook'), 'F1');
  assert.equal(bubble(0x24, '98'), 'Num7');
});

test('2D paw input preserves the alias label and clears a shared cap on the final release', async () => {
  const { BudingCatEngine } = await vite.ssrLoadModule('/src/catEngine.ts');
  const noop = () => {};
  const bubbles = [];
  const point = { x: 32, y: 40 };
  const engine = Object.assign(Object.create(BudingCatEngine.prototype), {
    keyboardLayout: '65',
    keyboardOrientation: 'viewer',
    showKeyBubbles: true,
    wakeCat: noop,
    wakeAction: noop,
    keyAnims: new Map([['esc', { pressed: false, pressAmount: 0, lastHitAt: -Infinity }]]),
    heldKeys: new Map(),
    recentKeyTimes: [],
    leftPaw: { side: 'left', mode: 'idle' },
    rightPaw: { side: 'right', mode: 'idle' },
    catTail: { active: false, reach: 0, heldVks: new Set(), patAt: -Infinity },
    catTailHeldAt: new Map(),
    squashSpring: { kick: noop },
    headTiltSpring: { kick: noop },
    getKeyWorldCenter: () => point,
    spinePoint: () => point,
    getLiveShoulder: () => point,
    getLiveCurledPawPos: () => point,
    clampToKeyboardSurface: (target) => target,
    nameTag2d: { onTypingImpulse: noop },
    spawnBubble: (label) => bubbles.push(label),
  });
  engine.onKeyDown(0xc0, false);
  engine.onKeyDown(0x1b, false);
  engine.onKeyDown(resolveKeyByVk(0x1b, '65').vkCodes[0], false, true);
  assert.deepEqual(bubbles, ['`', 'Esc', 'Esc']);
  const anim = engine.keyAnims.get('esc');
  assert.equal(anim.pressAmount, 1);
  engine.onKeyUp(0x1b);
  assert.equal(anim.pressAmount, 1);
  engine.onKeyUp(0xc0);
  assert.equal(anim.pressed, false);
  assert.ok(anim.pressAmount > 0 && anim.pressAmount <= .32, 'only the short, low-intensity release glow remains');
});

test('explicit states win over pointer activity in both illustrated and fallback poses', async () => {
  const { BudingActor } = await vite.ssrLoadModule('/src/budingActor.ts');
  const base = {};
  const happy = {};
  const angry = {};
  const pose = Object.assign(Object.create(BudingActor.prototype), {
    torso: base, extras: new Map([['happy', happy], ['angry', angry]]), status: 'working',
  });
  const left = { x: 100, y: 120, idle: 0, pressed: 0, mode: 'mouse' };
  const busy = { pointer: 'left', limbs: { left, right: left } };
  const draw = motion => pose.sample(100, { x: 0, y: 0 }, false, false, false, false, { ...busy, ...motion });
  assert.equal(draw({ expression: 'happy' }).image, happy);
  assert.equal(draw({ expression: 'angry' }).image, angry);
  pose.extras.clear();
  pose.restingLimbs = () => busy.limbs;
  assert.equal(draw({ expression: 'happy' }).petSmile, 1);
  assert.equal(draw({ expression: 'angry' }).pose, 'angry');
  assert.equal(draw({ expression: 'chin' }).petSmile, .96);
  assert.equal(draw({ expression: 'sleep', sleepDepth: .2 }).blink, 1);
  assert.ok(draw({ expression: 'boop', boop: { converge: .9, shake: 0, sneeze: 0 } }).converge > .8);
  assert.ok(draw({ expression: 'dizzy', dizzy: { amount: .9, phase: 1, wobble: 0 } }).spiral);
});

test('actor head and nose follow the manifest seat and desk tilt', async () => {
  const { BudingActor } = await vite.ssrLoadModule('/src/budingActor.ts');
  const { ACTOR_SPACE } = await vite.ssrLoadModule('/src/budingSkin.ts');
  const { centerX: x, footY: y } = ACTOR_SPACE;
  const cat = Object.assign(Object.create(BudingActor.prototype), {
    head: { center: { x, y: 133 }, earTopY: 74, headWidth: 108 },
    eyes: [{ ellipse: [x - 24, 137] }, { ellipse: [x + 24, 137] }],
  });
  const still = cat.headHitZones({ x, y }, 0);
  assert.ok(Math.abs(74 - still.head.y) < still.head.ry);
  assert.ok(still.head.y < still.nose.y && still.nose.y < still.chin.y);
  const translated = cat.headHitZones({ x: x + 12, y: y + 8 }, 0);
  assert.equal(translated.head.x, still.head.x + 12);
  assert.equal(translated.head.y, still.head.y + 8);
  assert.ok(cat.headHitZones({ x, y }, -.08).head.x < still.head.x);
  cat.head = { center: { x, y: 100 }, earTopY: 74, headWidth: 86 };
  cat.eyes = [{ ellipse: [x - 20, 133] }, { ellipse: [x + 20, 133] }];
  const narrow = cat.headHitZones({ x, y }, 0).head;
  for (const side of [-1, 1]) {
    assert.ok(Math.hypot((x + side * 38 - narrow.x) / narrow.rx, (75 - narrow.y) / narrow.ry) < 1);
  }
});
