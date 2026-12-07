import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false } });
after(() => server.close());
const { DeskSkinRegistry, DESK_DEVICES, macbookIsSilver, deskSkinRegistry, normalizeDeskSkins, selectedPointer } =
  await server.ssrLoadModule('/src/deskSkins.ts');
const { acceptTreatProgress, treatMenuState, TREAT_GOAL } = await server.ssrLoadModule('/src/treatRewards.ts');
const { computeAgentBubbleAnchor } = await server.ssrLoadModule('/src/agentCompanion.ts');
const { AGENT_ICON_PATHS, agentIcon, emotionIcon } = await server.ssrLoadModule('/src/uiIcons.ts');
const { normalizeUiStyle } = await server.ssrLoadModule('/src/appTheme.ts');
const { manifestFaceCrop, legacyFaceCrop } = await server.ssrLoadModule('/src/menuPortrait.ts');

test('desk skin options are restricted to the device and keyboard layout with v1 preference compatibility', () => {
  const registry = new DeskSkinRegistry();
  for (const device of DESK_DEVICES) assert.ok(registry.options(device).length >= 2);
  for (const layout of ['65', '98', '108']) assert.deepEqual(registry.options('keyboard', layout).map(p => p.id), ['camp', 'cream-pudding', 'classic']);
  assert.deepEqual(registry.options('keyboard', 'macbook').map(p => p.id), ['mac-silver', 'mac-black']);
  assert.equal(normalizeDeskSkins().gamepad, 'xbe');
  assert.equal(normalizeDeskSkins({ gamepad: 'dualsense-edge' }).gamepad, 'dualsense-edge');
  assert.equal(normalizeDeskSkins({ keyboard: 'cream-pudding' }).keyboard, 'cream-pudding');
  assert.equal(normalizeDeskSkins({ mouse: 'sakura-pink' }).mouse, 'sakura-pink');
  assert.equal(macbookIsSilver(undefined, true), true);
  assert.equal(macbookIsSilver({ macbook: 'mac-black' }, true), false);
  assert.equal(selectedPointer({ trackpadEnabled: true }), 'trackpad');
  assert.equal(selectedPointer({ pointerDevice: 'tablet' }), 'tablet');
});

test('external declarative desk manifests resolve through compatible built-in renderers and reject invalid entries', () => {
  const valid = { schemaVersion: 1, device: 'trackpad', id: 'my-pack', name: 'My Pad', base: 'graphite' };
  deskSkinRegistry.setExternal([valid, { ...valid, id: 'wrong-base', base: 'mac-silver' },
    { ...valid, id: 'glass' }, { ...valid, id: '../unsafe' }, { ...valid, id: 'v2', schemaVersion: 2 }]);
  assert.deepEqual(deskSkinRegistry.options('trackpad').map(p => p.id), ['glass', 'graphite', 'my-pack']);
  assert.equal(normalizeDeskSkins({ trackpad: 'my-pack' }).trackpad, 'graphite');
  assert.equal(normalizeDeskSkins({ trackpad: 'wrong-base' }).trackpad, 'glass');
  deskSkinRegistry.setExternal([]);
});

test('the raised gamepad keeps both stick targets and the tail shoulder target on the shared controller anchor', async () => {
  const { BudingCatEngine } = await server.ssrLoadModule('/src/catEngine.ts');
  const { xbe, dualSense } = await server.ssrLoadModule('/src/budingAccessories.ts');
  const { GAMEPAD_BTN } = await server.ssrLoadModule('/src/gamepadTypes.ts');
  const classic = { left: { x: -37, y: -5 }, right: { x: 19, y: 13 } };
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8);
  for (const kbCenterY of [353, 355, 356]) {
    for (const [gamepad, controls] of [['xbe', xbe], ['dualsense-edge', dualSense], ['classic', classic]]) {
      const engine = Object.assign(Object.create(BudingCatEngine.prototype), {
        catCenterX: 196, kbCenterY, deskHopY: 4, gpBounce: 0.35,
        deskSkins: { gamepad }, gpTarget: { buttons: GAMEPAD_BTN.LB },
        gpSmLx: 0.62, gpSmLy: -0.2, gpSmRx: -0.45, gpSmRy: 0.28,
        gpSmLt: 0, gpSmRt: 0,
      });
      const anchor = engine.getGamepad2DAnchor();
      close(anchor.cy, kbCenterY + 3 - 16 + 4 * 0.45 + 0.35 * 0.048 * 4.5);
      const { left, right, tail, tailKey } = engine.computeGamepad2DLimbs();
      close(right.x, anchor.cx - (controls.left.x + engine.gpSmLx * 6.8) * anchor.scaleX);
      close(right.y, anchor.cy - (controls.left.y - engine.gpSmLy * 6.8) * anchor.scaleY);
      close(left.x, anchor.cx - (controls.right.x + engine.gpSmRx * 6.8) * anchor.scaleX);
      close(left.y, anchor.cy - (controls.right.y - engine.gpSmRy * 6.8) * anchor.scaleY);
      assert.equal(tailKey, 'LB');
      close(tail.x, anchor.cx + 38 * anchor.scaleX);
      close(tail.y, anchor.cy + 34.5 * anchor.scaleY);
      assert.ok(tail.y > Math.max(left.y, right.y), 'the tail lands in front of the paws on the shoulder button');
    }
  }
});

test('treat settings render a starter inventory, a 500-character reward, remainder and consumed inventory', () => {
  assert.equal(TREAT_GOAL, 500);
  assert.equal(treatMenuState({}).inventory.chicken, 1);
  const before = { typingCharProgress: 499, typingCharTotal: 499, treatInventory: {} };
  assert.equal(treatMenuState(before).left, 1);
  assert.equal(treatMenuState(before).canFeed, false);
  assert.equal(acceptTreatProgress(before, { kind: 'privacyTyping' }), before);
  const awarded = { ...before, typingCharProgress: 2, typingCharTotal: 502, treatInventory: { salmon: 1 } };
  assert.equal(treatMenuState(awarded).left, 498);
  assert.equal(treatMenuState(awarded, 'salmon').canFeed, true);
  assert.equal(treatMenuState(awarded, 'chicken').canFeed, false);
  const fed = treatMenuState({ ...awarded, treatInventory: { salmon: 0 }, treatFedTotal: 1 });
  assert.equal(fed.fed, 1);
  assert.equal(fed.canFeed, false);
  const afterFeed = { ...awarded, treatInventory: {}, treatFedTotal: 1 };
  assert.equal(acceptTreatProgress(afterFeed, awarded), afterFeed);
});

test('all work state, treat, and six cat face icons are SVG and both bubble styles support dark mode', async () => {
  assert.deepEqual(Object.keys(AGENT_ICON_PATHS), ['working', 'thinking', 'waiting', 'done', 'error', 'info', 'reward']);
  for (const tone of Object.keys(AGENT_ICON_PATHS)) {
    const markup = agentIcon(tone);
    assert.match(markup, /^<svg .*width="14" height="14"/);
    assert.doesNotMatch(markup, /\p{Extended_Pictographic}/u);
  }
  const faces = ['happy', 'angry', 'boop', 'chin', 'dizzy', 'sleep'].map(emotionIcon);
  assert.equal(new Set(faces).size, 6);
  for (const face of faces) assert.match(face, /<svg .*stroke-width="1.45"/);
  assert.equal(normalizeUiStyle(undefined), 'storybook');
  assert.equal(normalizeUiStyle('native'), 'native');
  const tokens = await readFile(new URL('../src/uiTokens.css', import.meta.url), 'utf8');
  assert.match(tokens, /\[data-bubble-style="storybook"\]\[data-theme="dark"\]/);
  assert.match(tokens, /\[data-bubble-style="native"\]\[data-theme="dark"\]/);
});

test('216 shared desktop and OBS bubble anchor cases keep their gap above the head', () => {
  let cases = 0;
  for (const catBreed of ['buding', 'danjuan', 'danzai']) for (const keyboardLayout of ['65', '98', '108', 'macbook'])
    for (const peekEdge of ['none', 'left', 'right']) for (const headphonesOn of [false, true])
      for (const stageHeight of [170, 400, 640]) {
        const headTop = Math.round(stageHeight * (headphonesOn ? .13 : .20));
        const expectedTop = peekEdge === 'none' ? headTop : Math.round(stageHeight * (catBreed === 'buding' ? .23 : .275));
        const anchor = computeAgentBubbleAnchor({ catBreed, keyboardLayout, peekEdge, headphonesOn, stageHeight,
          illustratedHeadTopPx: headTop });
        const bottomOfBubble = stageHeight - anchor.desiredBottomPx;
        assert.ok(expectedTop - bottomOfBubble >= 4 && expectedTop - bottomOfBubble <= 7);
        assert.equal(anchor.builtInHeadroomPx, bottomOfBubble - 6);
        cases++;
      }
  assert.equal(cases, 216);
});

test('house portraits frame ears and both eyes from skin geometry instead of full-body preview coordinates', async () => {
  for (const id of ['buding', 'danjuan', 'danzai']) {
    const manifest = JSON.parse(await readFile(new URL(`../src/assets/skins/${id}/manifest.json`, import.meta.url), 'utf8'));
    for (const crop of [manifestFaceCrop(manifest, true), manifestFaceCrop(manifest)]) {
      assert.ok(crop.y < manifest.head.earTopY);
      for (const { ellipse: [x, y, rx, ry] } of manifest.eyes) {
        assert.ok(crop.x < x - rx && x + rx < crop.x + crop.width);
        assert.ok(crop.y < y - ry && y + ry < crop.y + crop.height);
      }
      assert.ok(crop.y + crop.height < manifest.canvas.footY);
    }
  }
  const legacy = legacyFaceCrop({ anchors: { leftEye: { x: .33, y: .35 }, rightEye: { x: .61, y: .39 } } });
  assert.ok(legacy.y < .35 * 512 && legacy.y + legacy.height < .65 * 512);
  assert.ok(legacy.x < .33 * 512 && legacy.x + legacy.width > .61 * 512);
});
