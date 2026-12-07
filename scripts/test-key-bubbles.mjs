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
  assert.equal(anim.pressAmount, 0);
});
