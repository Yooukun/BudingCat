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
    liveTailCurvePts: [],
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

test('each painted tail keeps the hip strip joined to the foreground sweep through the entire reach', async (t) => {
  const { BudingTail } = await vite.ssrLoadModule('/src/budingTail.ts');
  const { BudingRigRenderer } = await vite.ssrLoadModule('/src/budingRigRenderer.ts');
  const { builtinSkin } = await vite.ssrLoadModule('/src/budingSkinSource.ts');
  const render = t.mock.method(BudingRigRenderer, 'draw', () => {});
  const leftEnter = { x: 100, y: 347 };
  const rightEnter = { x: 322, y: 347 };
  const space = { x: 203, y: 321 };
  const turn = ([a,b,c]) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const crosses = (a,b,c,d) => turn([a,b,c]) * turn([a,b,d]) < -1e-6 && turn([c,d,a]) * turn([c,d,b]) < -1e-6;
  let previousTip;
  for (const id of ['buding', 'danjuan', 'danzai']) {
    const art = builtinSkin(id).manifest.tail;
    const tail = new BudingTail({ width: 420, height: 440 }, art, 1);
    const restTip = tail.points(0).at(-1);
    assert.notDeepEqual(restTip, previousTip);
    previousTip = restTip;
    for (const destination of [leftEnter, rightEnter, space]) {
      for (const amount of [0.001, 0.01, 0.15, 0.25, 0.45, 0.60, 0.75, 0.9, 1]) {
        const reach = { target: destination, destination, amount };
        tail.draw({}, 0, reach, 'whole');
        tail.draw({}, 0, reach, 'root');
        tail.draw({}, 0, reach, 'front');
        const [whole, root, front] = render.mock.calls.slice(-3).map(call => call.arguments[2]);
        assert.ok(root.length >= 4 && (amount < .25 || root.length < whole.length / 3), id);
        assert.deepEqual(root.slice(-2), front.slice(0, 2), 'the two layers share a strip at the hip');
        assert.deepEqual([...root, ...front.slice(2)], whole, 'no slice is cropped during a short press');
        const [a,b] = whole[0].target;
        if (amount >= .25) {
          assert.ok(tail.points(0, reach)[0].x < art.root.x - 12, `${id}: buried hip`);
          assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 18, `${id}: full-width hip`);
        }
        assert.ok(whole.every(face => turn(face.target) * turn(face.source) > 0), `${id}: triangle winding at ${amount}`);
        const strips = whole.filter((_, i) => i % 2 === 0);
        const last = whole.at(-1).target;
        const contour = [...strips.map(face => face.target[0]), last[2], last[1], ...strips.map(face => face.target[1]).reverse()];
        for (let i = 0; i < contour.length - 3; i++) {
          for (let j = i + 2; j < contour.length - (i === 0 ? 1 : 0); j++) {
            assert.ok(!crosses(contour[i], contour[i + 1], contour[j], contour[(j + 1) % contour.length]), `${id}: outline crosses at ${amount}`);
          }
        }
        if (amount === 1) {
          const tip = tail.points(0, reach).at(-1);
          assert.ok(Math.hypot(tip.x - destination.x, tip.y - destination.y) < 1e-6, id);
        }
      }
    }
    const across = tail.points(0, { target: leftEnter, amount: 1 }).filter(point => point.x > 130 && point.x < 220);
    assert.ok(across.length > 3 && across.every(point => point.y > 316), id);

    // A skin with a wider painted hip should hide the base all the way to its real outline.
    const hipEdge = Math.floor(art.root.x + 7);
    const torso = { width: 420, height: 440, getContext: () => ({ getImageData: (_x, _y, width, height) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x <= hipEdge; x++) data[4 * (y * width + x) + 3] = 255;
      return { data };
    } }) };
    const attached = new BudingTail({ width: 420, height: 440 }, art, 1, torso);
    attached.draw({}, 0, { target: leftEnter, amount: 1 }, 'front');
    const [left, right] = render.mock.calls.at(-1).arguments[2][0].target;
    assert.ok(Math.min(left.x, right.x) > hipEdge, `${id}: the front layer begins outside the painted hip`);
  }
});

test('a resting tail preserves the raw artwork and the reach begins at its painted tip', async (t) => {
  const { BudingTail } = await vite.ssrLoadModule('/src/budingTail.ts');
  const { BudingRigRenderer } = await vite.ssrLoadModule('/src/budingRigRenderer.ts');
  const { builtinSkin } = await vite.ssrLoadModule('/src/budingSkinSource.ts');
  const render = t.mock.method(BudingRigRenderer, 'draw', () => {});
  for (const id of ['buding', 'danjuan', 'danzai']) {
    const art = builtinSkin(id).manifest.tail;
    const image = { width: 840, height: 880 };
    const original = t.mock.fn();
    const ctx = { drawImage: original, globalAlpha: .8 };
    const tail = new BudingTail(image, art, 2);
    const target = { x: 100, y: 347 };
    tail.draw(ctx, 0);
    tail.draw(ctx, 0, { amount: 0, target }, 'root');
    tail.draw(ctx, 0, { amount: 0, target }, 'front');
    assert.deepEqual(original.mock.calls.map(call => call.arguments), [[image, 0, 0, 420, 440], [image, 0, 0, 420, 440]]);
    assert.deepEqual(tail.points(0), art.joints.map(([y, l, r]) => ({ x: (l + r) / 2, y })).reverse());
    const sway = 4;
    tail.draw(ctx, sway);
    const strips = render.mock.calls.at(-1).arguments[2];
    assert.equal(strips.length, 2 * (art.joints.length + 1));
    for (const [i, [y]] of art.joints.entries()) {
      const { source, target: shifted } = strips[(i + 1) * 2];
      const distance = ((art.joints.at(-1)[0] - y) / (art.joints.at(-1)[0] - art.joints[0][0])) ** 1.65 * sway;
      assert.ok(Math.abs(shifted[0].x - source[0].x / 2 - distance) < 1e-8);
      assert.ok(Math.abs(shifted[1].x - shifted[0].x - (source[1].x - source[0].x) / 2) < 1e-8);
    }
    const rest = tail.points(sway).at(-1);
    const inMotion = tail.points(sway, { amount: .0001, target }).at(-1);
    assert.ok(Math.hypot(rest.x - inMotion.x, rest.y - inMotion.y) < .02);
  }
});

test('explicit anger and the third tail poke share one yowl without overlap', async (t) => {
  const { BudingCatEngine } = await vite.ssrLoadModule('/src/catEngine.ts');
  const { catAudio } = await vite.ssrLoadModule('/src/audio.ts');
  const sound = t.mock.method(catAudio, 'playTailFlick', (_escalated, started) => started?.());
  const playCalls = () => sound.mock.calls.map(call => call.arguments[0]);
  let now = 2000;
  t.mock.method(performance, 'now', () => now);
  const noop = () => {};
  const spring = { x: 0, kick: noop };
  const engine = Object.assign(Object.create(BudingCatEngine.prototype), {
    lastAngryYowlAt: -Infinity, tailYowlStartAt: -Infinity, expression: null,
    wakeCat: noop, wakeAction: noop, resetPetStrokes: noop,
    beginExpression(name, time, duration) { this.expression = { name, until: time + duration }; },
    tailPokeTimes: [], liveTailCurvePts: [], fxParticles: [],
    squashSpring: spring, tailRecoilSpring: spring, crossSpring: spring, earPerkSpring: spring,
  });
  engine.triggerCrossDemo();
  engine.triggerCrossDemo();
  for (let i = 0; i < 3; i++) engine.triggerTailPokeDemo();
  assert.deepEqual(playCalls(), [true, false, false]);

  now += 1000;
  engine.expression = null;
  engine.triggerCrossDemo(false);
  assert.deepEqual(playCalls(), [true, false, false], 'automatic AI pose should stay silent');
  for (let i = 0; i < 3; i++) engine.triggerTailPokeDemo();
  assert.deepEqual(playCalls(), [true, false, false, false, false, true]);
  now += 1000;
  engine.privacyMode = true;
  engine.triggerCrossDemo();
  assert.equal(sound.mock.callCount(), 6);
});

test('a transverse curl cannot turn into a wide fan during Enter reach or a thump', async (t) => {
  const { BudingTail } = await vite.ssrLoadModule('/src/budingTail.ts');
  const { tailAlphaRun } = await vite.ssrLoadModule('/src/tailProfile.ts');
  const { builtinSkin } = await vite.ssrLoadModule('/src/budingSkinSource.ts');
  const { BudingRigRenderer } = await vite.ssrLoadModule('/src/budingRigRenderer.ts');
  const render = t.mock.method(BudingRigRenderer, 'draw', () => {});
  const image = { width: 420, height: 440, data: new Uint8ClampedArray(420 * 440 * 4) };
  image.getContext = () => ({ getImageData: () => image });
  for (let y = 116; y <= 285; y++) {
    const curl = y < 149;
    for (let x = curl ? 262 : 312; x < 344; x++) image.data[(y * 420 + x) * 4 + 3] = 255;
    if (curl) for (let x = 360; x < 380; x++) image.data[(y * 420 + x) * 4 + 3] = 255;
  }
  assert.deepEqual(tailAlphaRun(image, 320, 120), [262, 344]);
  assert.equal(tailAlphaRun(image, 356, 120), undefined);
  const art = { ...builtinSkin('buding').manifest.tail, root: { x: 328, y: 285 }, shaftEndY: 240,
    joints: Array.from({ length: 25 }, (_, i) => {
      const y = 116 + i * 7;
      return y < 149 ? [y, 280, 376] : [y, 312, 344];
    }) };
  const tail = new BudingTail(image, art, 1);
  for (const reach of [{ target: { x: 98, y: 354 }, amount: 1 },
    { target: { x: 365, y: 330 }, amount: 1, cue: 'thump' }]) {
    tail.draw({}, 0, reach);
    const faces = render.mock.calls.at(-1).arguments[2];
    const strips = faces.filter((_, i) => i % 2 === 0).slice(-8);
    const widths = strips.map(({ target: [a, b] }) => Math.hypot(a.x - b.x, a.y - b.y));
    assert.ok(Math.max(...widths) <= 41, 'tip stays close to the 32px shaft');
    assert.ok(widths.at(-1) < widths[0], 'tip tapers into a cap');
    for (const { source: [a, b] } of strips) {
      assert.ok(Math.min(a.x, b.x) >= 262 && Math.max(a.x, b.x) <= 344, 'UV does not bridge to the separate paint');
    }
  }
});
