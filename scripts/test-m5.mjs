import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => server.close());

const { hasVisibleKeyPress, IDLE_FRAME_MS, StaticFrameGate, pixelBucket, releaseCanvas, runtimeTextureScale, runtimeTextureSize } =
  await server.ssrLoadModule('/src/renderPerformance.ts');
const { DocumentHistory } = await server.ssrLoadModule('/src/workshop/document.ts');
const { setBubbleStyle } = await server.ssrLoadModule('/src/agentCompanion.ts');

test('settled frames skip identical pixels while action and explicit invalidation always draw', () => {
  const gate = new StaticFrameGate();
  const scene = (bob, gaze) => [pixelBucket(bob, 1.5), pixelBucket(gaze * 8, 1.5)].join(':');
  assert.equal(gate.shouldDraw(scene(.10, 0)), true);
  assert.equal(gate.shouldDraw(scene(.12, 0)), false);
  assert.equal(gate.shouldDraw(scene(.12, .03)), true);
  assert.equal(gate.shouldDraw(), true);
  assert.equal(gate.shouldDraw(), true);
  assert.equal(gate.shouldDraw(scene(.12, .03)), true);
  gate.reset();
  assert.equal(gate.shouldDraw(scene(.12, .03)), true);
  assert.ok(1000 / IDLE_FRAME_MS >= 18 && 1000 / IDLE_FRAME_MS <= 24);
});

test('preallocated key animation entries only dirty the desk while visibly pressed', () => {
  const keys = new Map([['a', { pressed: false, pressAmount: 0 }], ['l', { pressed: false, pressAmount: .009 }]]);
  assert.equal(hasVisibleKeyPress(keys.values()), false);
  keys.get('l').pressAmount = .08;
  assert.equal(hasVisibleKeyPress(keys.values()), true);
  keys.get('l').pressAmount = 0;
  keys.get('a').pressed = true;
  assert.equal(hasVisibleKeyPress(keys.values()), true);
});

test('runtime raster density uses backing pixels, stable scale buckets, and bounded dimensions', () => {
  assert.equal(runtimeTextureScale(.53), .75);
  assert.equal(runtimeTextureScale(.54), .75);
  assert.equal(runtimeTextureScale(1.1), 1.25);
  assert.equal(runtimeTextureScale(1.5), 2);
  assert.deepEqual(runtimeTextureSize(420, 440, .75), [315, 330]);
  assert.deepEqual(runtimeTextureSize(420, 440, 2), [840, 880]);
  assert.deepEqual(runtimeTextureSize(4000, 2000, 4), [2048, 1024]);
  assert.deepEqual(runtimeTextureSize(1, 3, .25), [1, 1]);
});

test('discarding the workshop clears its backing store and releases both history directions', () => {
  const canvas = { width: 420, height: 440 };
  releaseCanvas(canvas);
  releaseCanvas();
  assert.deepEqual(canvas, { width: 0, height: 0 });
  const history = new DocumentHistory();
  history.capture({ snapshot: 'first' });
  history.capture({ snapshot: 'second' });
  history.undo({ snapshot: 'third' });
  assert.equal(history.undoable, true);
  assert.equal(history.redoable, true);
  history.clear();
  assert.equal(history.undoable, false);
  assert.equal(history.redoable, false);
});

test('unchanged bubble coordinates do not dirty inline style', () => {
  const values = new Map();
  let writes = 0;
  const element = { style: {
    getPropertyValue: key => values.get(key),
    setProperty: (key, value) => { values.set(key, value); writes++; },
  } };
  setBubbleStyle(element, '--agent-bubble-bottom', '100px');
  setBubbleStyle(element, '--agent-bubble-bottom', '100px');
  setBubbleStyle(element, '--agent-bubble-bottom', '104px');
  assert.equal(writes, 2);
});
