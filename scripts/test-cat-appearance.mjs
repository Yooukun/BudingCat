import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());

const { ACTOR_SPACE, budingAssetPaths, deskReachOffset, parseBudingManifest } =
  await vite.ssrLoadModule('/src/budingSkin.ts');
const { actorSpace, resolvePackSkin } = await vite.ssrLoadModule('/src/budingSkinSource.ts');
const { DEFAULT_BUILTIN_CATS } = await vite.ssrLoadModule('/src/catSkins.ts');
const official = ['buding', 'danjuan', 'danzai'];

function manifestFor(id) {
  return readFile(new URL(`../src/assets/skins/${id}/manifest.json`, import.meta.url), 'utf8').then(JSON.parse);
}

test('three bundled v2 skins share the catalog order and supply every declared texture', async () => {
  assert.deepEqual(DEFAULT_BUILTIN_CATS.map(cat => cat.id), official);
  for (const id of official) {
    const skin = parseBudingManifest(await manifestFor(id));
    assert.equal(skin.id, id);
    for (const path of budingAssetPaths(skin)) {
      const image = await readFile(new URL(`../src/assets/skins/${id}/${path}`, import.meta.url));
      assert.ok(image.length > 100, `${id}/${path}`);
    }
  }
});

test('v2 parsing rejects bad geometry, path and eye color and allows missing optional enhancements', async () => {
  const original = await manifestFor('buding');
  for (const violate of [
    m => { m.schemaVersion = 1; },
    m => { m.canvas.footY = m.canvas.height + 1; },
    m => { m.eyes[0].lidColor = 'pattern'; },
    m => { m.arms.left.profile[1].y = m.arms.left.profile[0].y; },
    m => { m.tail.shaftEndY = m.tail.joints[0][0]; },
    m => { m.layers.torso = 'layers/../torso.webp'; },
    m => { m.layers.leftArm = m.layers.rightArm; },
  ]) {
    const invalid = structuredClone(original);
    violate(invalid);
    assert.throws(() => parseBudingManifest(invalid));
  }
  delete original.extras;
  delete original.preview;
  assert.equal(budingAssetPaths(parseBudingManifest(original)).length, 4);
});

test('imported catalog packs use the same actor canvas and require all declared textures', async () => {
  const manifest = await manifestFor('danjuan');
  manifest.id = 'custom-cat';
  const files = Object.fromEntries(budingAssetPaths(manifest).map(name => [name, 'test-image']));
  const cat = { id: manifest.id, skinPack: { manifest, files }, builtin: false };
  const source = resolvePackSkin(cat);
  assert.equal(source.manifest.id, cat.id);
  assert.equal(source.url(manifest.layers.torso), 'data:image/webp;base64,test-image');
  delete files[manifest.layers.torso];
  assert.throws(() => resolvePackSkin(cat));

  const otherCanvas = { ...manifest, canvas: { width: 840, height: 880, centerX: 350, footY: 600 } };
  const transform = actorSpace(otherCanvas);
  assert.equal(transform.scale, .5);
  assert.deepEqual(transform.position({ x: 350, y: 600 }), { x: ACTOR_SPACE.centerX, y: ACTOR_SPACE.footY });
});

test('desk reach follows each skin bias toward mouse, trackpad and tablet without stacking x displacement', async () => {
  for (const id of official) {
    const { arms } = await manifestFor(id);
    const idle = deskReachOffset(arms, 0, 0);
    const near = deskReachOffset(arms, .4, 0);
    const far = deskReachOffset(arms, 1, 0);
    const wide = deskReachOffset(arms, 1, 1);
    assert.ok(idle.x === 0 && idle.y === 0);
    assert.ok(near.x < idle.x && far.x < near.x);
    assert.ok(far.y < near.y);
    assert.equal(wide.x, -Math.max(arms.leanBias, arms.wideLeanBias));
  }
});

test('1:1 handover keeps both actor scales fixed in both directions from first hop to settled paws', async () => {
  const { sampleHandover, HANDOVER_DURATION, HANDOVER_TRAVEL } = await vite.ssrLoadModule('/src/budingHandover.ts');
  assert.ok(HANDOVER_DURATION >= 2600 && HANDOVER_DURATION <= 3000);
  for (const side of [-1, 1]) {
    const frames = Array.from({ length: HANDOVER_DURATION + 1 }, (_, t) => sampleHandover(t, side));
    assert.ok(frames.every(f => f.resident.scale === 1 && f.guest.scale === 1));
    assert.equal(frames[0].guest.x, side * HANDOVER_TRAVEL);
    assert.equal(frames[1110].guest.tap, 1);
    assert.ok(frames[1190].resident.surprise > 0);
    assert.ok(frames[1850].resident.x * side < 0);
    assert.ok(frames.at(-1).guest.x === 0);
    assert.equal(frames.at(-1).guest.settlePaws, 1);
    assert.equal(frames.at(-1).resident.opacity, 0);
    assert.equal(frames.at(-1).finished, true);
  }
});

test('handover contact sounds once and skips stale audio when a frame arrives after completion', async () => {
  const { BudingHandover } = await vite.ssrLoadModule('/src/budingHandover.ts');
  let calls = 0;
  const contact = () => { calls++; };
  const motion = new BudingHandover();
  for (const t of [400, 1510, 1511, 1920, 3200]) motion.tick(t, contact);
  assert.equal(calls, 1);
  const skipped = new BudingHandover();
  skipped.tick(400, contact);
  assert.equal(skipped.tick(4000, contact).finished, true);
  assert.equal(calls, 1);
});

test('v2 DIY without sleep art closes both eyes for dozing, explicit nap and deep sleep', async () => {
  const { BudingActor } = await vite.ssrLoadModule('/src/budingActor.ts');
  const actor = Object.assign(Object.create(BudingActor.prototype), {
    torso: {}, extras: new Map(), tapAt: -Infinity,
    reach: { left: { rest: { x: 175, y: 300 } }, right: { rest: { x: 237, y: 300 } } },
  });
  const sample = (asleep, motion) => actor.sample(1900, { x: 0, y: 0 }, asleep, false, false, false, motion);
  assert.equal(sample(false, { doze: { lids: .61, nod: .41 } }).blink, 1);
  assert.equal(sample(false, { sleepDepth: .25 }).blink, 1);
  assert.equal(sample(true, { desk: 'gamepad', deskBusy: true }).blink, 1);
  assert.ok(sample(true, {}).limbs, 'fallback must draw the actor’s eye layer');
  const sleep = {};
  actor.extras.set('sleep', sleep);
  assert.equal(sample(true, {}).image, sleep);
  assert.equal(sample(true, {}).limbs, undefined);
});

test('a head rub starts the shared smile and purr, which fade when the cursor leaves', async t => {
  const { BudingCatEngine } = await vite.ssrLoadModule('/src/catEngine.ts');
  const { BudingActor } = await vite.ssrLoadModule('/src/budingActor.ts');
  const { paintBudingEyes } = await vite.ssrLoadModule('/src/budingEyes.ts');
  const { catAudio } = await vite.ssrLoadModule('/src/audio.ts');
  const purr = t.mock.method(catAudio, 'setPurrIntensity', () => {});
  const pass = (engine, points, overCat = true) => {
    for (const x of points) engine.onWindowCursor(x / 400, .32, overCat);
  };
  const makeEngine = () => {
    const engine = Object.assign(Object.create(BudingCatEngine.prototype), {
      logicalW: 400, logicalH: 400, boopUntil: -Infinity,
      petEnergy: 0, petSmileAmount: 0, headPetting: false, asleep: false,
      wakeAmbient() {}, wakeCat() {}, hitTestCatZoneLogical: () => 'head',
    });
    engine.resetPetStrokes();
    return engine;
  };
  const engine = makeEngine();
  pass(engine, [115, 118, 121, 125, 129, 134]);
  assert.equal(engine.petEnergy, 0, 'a straight pass must stay quiet');
  pass(engine, [131, 127, 124]);
  assert.ok(engine.petEnergy >= .6, 'one full return is enough');
  for (let frame = 0; frame < 10; frame++) engine.updatePetSmile(1 / 60, true);
  engine.updatePurrFeedback(false, false, false);
  const [gain, tone] = purr.mock.calls.at(-1).arguments;
  assert.ok(gain > .8);
  assert.equal(tone, 'normal');

  for (const builtin of [true, false]) {
    const torso = {};
    const happy = {};
    const actor = Object.assign(Object.create(BudingActor.prototype), {
      torso, extras: new Map(builtin ? [['happy', happy]] : []), tapAt: -Infinity,
      reach: { left: { rest: { x: 175, y: 300 } }, right: { rest: { x: 237, y: 300 } } },
    });
    const motion = { petSmile: engine.petSmileAmount, happy: true };
    const sample = (privateMode, pose = motion) => actor.sample(1900, { x: 0, y: 0 }, false, privateMode, false, false, pose);
    const frame = sample(false);
    assert.equal(frame.image, torso);
    assert.ok(frame.limbs && frame.petSmile > .8);
    if (builtin) assert.equal(sample(false, { happy: true }).image, happy);
    assert.equal(sample(true).blink, 1);
    assert.equal(sample(true).petSmile, 0);

    const arcs = [];
    const stops = [];
    const ctx = new Proxy({ globalAlpha: 1,
      quadraticCurveTo: (cx, cy, x) => arcs.push({ cy, x }),
      createRadialGradient: () => ({ addColorStop: (_, color) => stops.push(color) }),
    }, { get: (target, name) => target[name] ?? (() => {}) });
    const { eyes } = parseBudingManifest(await manifestFor(builtin ? 'buding' : 'danzai'));
    paintBudingEyes(ctx, eyes, torso, frame.gaze, frame.blink, frame.converge, frame.spiral, frame.petSmile);
    assert.equal(arcs.filter(({ cy, x }) => x > 0 && cy < 0).length, 2);
    assert.equal(stops.filter(color => color === '#F08578AB').length, 2);
  }

  pass(engine, [122], false);
  for (let frame = 0; frame < 24; frame++) engine.updatePetSmile(1 / 60, true);
  engine.updatePurrFeedback(false, false, false);
  assert.ok(purr.mock.calls.at(-1).arguments[0] > 0);
  assert.ok(purr.mock.calls.at(-1).arguments[0] < gain);
  for (let frame = 0; frame < 90; frame++) engine.updatePetSmile(1 / 60, true);
  engine.updatePurrFeedback(false, false, false);
  assert.equal(purr.mock.calls.at(-1).arguments[0], 0);
  assert.equal(engine.petSmileAmount, 0);
  engine.privacyMode = true;
  pass(engine, [115, 120, 126, 130, 125, 120, 114]);
  assert.equal(engine.petEnergy, 0);
});

test('purr uses a short overlap to join the decoded recording at a continuous loop boundary', async () => {
  const { catAudio } = await vite.ssrLoadModule('/src/audio.ts');
  const createBuffer = (numberOfChannels, length, sampleRate) => {
    const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return { numberOfChannels, length, sampleRate, getChannelData: index => data[index] };
  };
  const decoded = createBuffer(2, 2000, 1000);
  decoded.getChannelData(0).fill(.2).fill(-.1, 1900);
  decoded.getChannelData(1).fill(-.2).fill(.1, 1900);
  const loop = catAudio.constructor.joinPurrLoop({ createBuffer }, decoded);
  assert.equal(loop.length, 1974);
  for (let index = 0; index < decoded.numberOfChannels; index++) {
    const output = loop.getChannelData(index);
    assert.equal(output[0], output.at(-1));
    assert.equal(output[25], decoded.getChannelData(index)[25]);
    assert.equal(output[26], decoded.getChannelData(index)[26]);
  }
});

test('AI status poses keep focus, head tilt, anticipation, joy and anger distinguishable', async () => {
  const { BudingActor } = await vite.ssrLoadModule('/src/budingActor.ts');
  for (const builtin of [true, false]) {
    const torso = {}, angry = {};
    const actor = Object.assign(Object.create(BudingActor.prototype), {
      torso, extras: new Map(builtin ? [['angry', angry], ['happy', {}]] : []),
      tapAt: -Infinity,
      reach: { left: { rest: { x: 175, y: 300 } }, right: { rest: { x: 237, y: 300 } } },
    });
    const sample = (status, time = 1200, privacy = false) => {
      actor.updateStatus(status, false, time);
      return actor.sample(time, { x: 0, y: 0 }, false, privacy, false, false);
    };
    const work = sample('working');
    const thought = sample('thinking');
    const waiting = sample('waiting');
    const done = sample('done');
    const error = sample('error');
    assert.ok(work.gaze.y > 0);
    assert.ok(thought.rotation > .08 && thought.gaze.x < 0);
    assert.ok(waiting.gaze.y < -.9);
    assert.notEqual(waiting.earFlick, sample('waiting', 1300).earFlick);
    assert.equal(done.image, torso);
    assert.ok(done.petSmile > .9 && done.limbs);
    assert.equal(error.pose, 'angry');
    assert.equal(error.image, builtin ? angry : torso);
    assert.equal(sample('done', 1200, true).petSmile, 0);
  }
});
