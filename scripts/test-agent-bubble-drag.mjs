import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const { fitBudingAgentBubbles } = await vite.ssrLoadModule('/src/agentCompanion.ts');

test('a partial apron shows only whole bubble rows, while native still requests all rows', t => {
  const styles = new Map();
  const rows = [24, 26].map(offsetHeight => ({
    offsetHeight, clipped: null,
    toggleAttribute(name, active) {
      assert.equal(name, 'data-bubble-clipped');
      this.clipped = active;
    },
  }));
  globalThis.getComputedStyle = () => ({ rowGap: '3px' });
  t.after(() => { delete globalThis.getComputedStyle; });
  const element = { children: rows, style: {
    getPropertyValue: name => styles.get(name),
    setProperty: (name, value) => styles.set(name, value),
  } };
  for (const [free, height, clipped] of [[23, '0px', [true, true]], [51, '24px', [false, true]], [53, '53px', [false, false]]]) {
    assert.equal(fitBudingAgentBubbles(element, { desiredBottomPx: 100 }, 106 + free), 53);
    assert.equal(styles.get('--agent-bubble-max-height'), height);
    assert.equal(styles.get('--agent-bubble-bottom'), '100px');
    assert.deepEqual(rows.map(row => row.clipped), clipped);
  }
  // Windows can move the window itself above the working area. A row can
  // fit in the WebView and still cross the top edge of the visible screen.
  for (const [obscured, height, clipped] of [[45, '0px', [true, true]], [25, '24px', [false, true]], [0, '53px', [false, false]]]) {
    assert.equal(fitBudingAgentBubbles(element, { desiredBottomPx: 100 }, 159, obscured), 53);
    assert.equal(styles.get('--agent-bubble-max-height'), height);
    assert.deepEqual(rows.map(row => row.clipped), clipped);
  }
});

const main = await readFile(new URL('../src/main.ts', import.meta.url), 'utf8');
const headroom = main.slice(main.indexOf('const MIN_BUBBLE_STAGE_W_LOG'), main.indexOf('const agentCompanion ='));
const source = ts.transpileModule(headroom + `
globalThis.headroom = {
  layout: scheduleAgentBubbleLayout,
  reset: resetBubbleHeadroomCss,
  begin(native) { if (native) nativeDragActive = true; else dragInFlight = true; },
  release(native) {
    if (native) nativeDragActive = false; else dragInFlight = false;
    refreshBubbleHeadroomAfterDrag();
  },
  last: () => [lastBubbleReqTop, lastBubbleReqHoriz],
};
`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function nativeHarness() {
  let frame;
  const calls = [];
  const style = { setProperty() {}, removeProperty() {} };
  const context = {
    isTauriRuntime: true, window: { innerWidth: 240, innerHeight: 370, screenY: 0, screen: { availTop: 0 }, clearTimeout() {} },
    document: { documentElement: { style } },
    petStageEl: { clientWidth: 240, clientHeight: 370 }, treatHudPillEl: null,
    agentBubbleEl: { dataset: {}, classList: { contains: () => false } },
    currentPeekEdge: 'none', shouldWearHeadphonesNow: () => false, settings: {}, engine: null,
    computeAgentBubbleAnchor: () => ({ builtInHeadroomPx: 35, desiredBottomPx: 300 }),
    agentCompanion: { getActiveSessionCount: () => 2 }, isPaintedCat: () => true,
    fitBudingAgentBubbles: () => 70,
    invoke: (command, args) => {
      assert.equal(command, 'set_agent_bubble_headroom');
      return new Promise((resolve, reject) => calls.push({ args, resolve, reject }));
    },
    requestAnimationFrame: cb => { frame = cb; return 1; },
    cancelAnimationFrame: () => { frame = undefined; },
  };
  runInNewContext(source, context);
  return {
    ...context.headroom, calls,
    frame: () => { const next = frame; frame = undefined; next?.(); },
    pending: () => Boolean(frame),
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const full = { top: 35, left: 20, right: 20, epoch: 0 };

test('a stale in-flight result during drag invalidates both axes and reopens the stack after release', async () => {
  const h = nativeHarness();
  h.layout(true);
  assert.equal(h.calls.length, 1);
  h.begin(true);
  h.calls[0].resolve({ stale: true, top: 0, epoch: 1 });
  await settle();
  assert.equal(String(h.last()), '-1,-1');
  assert.equal(h.pending(), false);
  h.layout(true);
  assert.equal(h.calls.length, 1);
  h.release(true);
  h.frame();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].args.expectedEpoch, 1);
  assert.equal(h.calls[1].args.requestedLog, 35);
  assert.equal(h.calls[1].args.requestedHorizLog, 40);
});

test('moving away from the work-area edge retries the same clamped dimensions', async () => {
  const h = nativeHarness();
  h.layout(true);
  h.calls[0].resolve({ top: 20, left: 7, right: 10, epoch: 0 });
  await settle();
  h.frame();
  assert.equal(h.calls.length, 1);
  assert.equal(String(h.last()), '35,40');
  h.begin(false);
  h.layout(true);
  assert.equal(h.calls.length, 1);
  h.release(false);
  h.frame();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].args.requestedLog, 35);
  assert.equal(h.calls[1].args.requestedHorizLog, 40);
  h.calls[1].resolve(full);
  await settle();
  h.frame();
  assert.equal(h.calls.length, 2);
});

test('a reset supersedes the previous result and a rejected IPC retries once', async () => {
  const h = nativeHarness();
  h.layout(true);
  h.reset(2);
  h.calls[0].resolve(full);
  await settle();
  assert.equal(String(h.last()), '-1,-1');
  h.frame();
  assert.equal(h.calls[1].args.expectedEpoch, 2);
  h.calls[1].resolve({ ...full, epoch: 2 });
  await settle();

  const broken = nativeHarness();
  broken.layout(true);
  broken.calls[0].reject(new Error('resize interrupted'));
  await settle();
  assert.equal(String(broken.last()), '-1,-1');
  broken.frame();
  broken.calls[1].reject(new Error('resize interrupted'));
  await settle();
  assert.equal(broken.pending(), false);
});
