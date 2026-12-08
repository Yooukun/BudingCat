import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => server.close());
const { raster, alphaBounds, removeBackground, cleanIslands, defringe, inpaintPatches, paintDisk } =
  await server.ssrLoadModule('/src/workshop/raster.ts');
const { guessManifest, guessMasks, splitLayers, safeSkinId } = await server.ssrLoadModule('/src/workshop/rig.ts');
const { buildSkinArchive, readSkinArchive } = await server.ssrLoadModule('/src/workshop/archive.ts');
const { parseBudingManifest, budingAssetPaths } = await server.ssrLoadModule('/src/budingSkin.ts');
const { defaultViewport, zoomViewport, panViewport, viewportPoint, worldPoint, onArtboard, wheelNavigation, workshopShortcut } =
  await server.ssrLoadModule('/src/workshop/viewport.ts');
const { DocumentHistory, assembly, replaceLayer, decodeLayerPng, beginMaskStroke,
  finishAnchorMove, setLidColor, clipboardImage } = await server.ssrLoadModule('/src/workshop/document.ts');

const { MASK_COLORS, tailHandles } = await server.ssrLoadModule('/src/workshop/editor.ts');

test('three and five tail controls move smoothly, preserving widths and valid row order', async () => {
  const { builtinSkin } = await server.ssrLoadModule('/src/budingSkinSource.ts');
  const labels = ['尾尖', '上弯', '尾中', '下弯', '尾根'];
  for (const id of ['buding', 'danjuan', 'danzai']) {
    const original = builtinSkin(id).manifest;
    for (const precise of [false, true]) {
      const count = precise ? 5 : 3;
      for (let index = 0; index < count; index++) {
        const manifest = structuredClone(original), tail = manifest.tail;
        const handles = tailHandles(tail, precise), p = handles[index].position;
        assert.deepEqual(handles.map(handle => handle.label), precise ? labels : [labels[0], labels[2], labels[4]]);
        assert.equal(handles[0].hint, '尾尖：放在尾巴最末端，决定伸尾拍键的落点。');
        handles[index].move({ x: p.x + 12, y: p.y + 9 });
        const edited = tailHandles(tail, precise);
        assert.deepEqual(edited[index].position, { x: p.x + 12, y: p.y + 9 });
        const before = original.tail.joints;
        const controlIndex = i => Math.round((before.length - 1) * i / (count - 1));
        const moved = tail.joints.map((row, i) => {
          assert.ok(Math.abs(row[2] - row[1] - (before[i][2] - before[i][1])) < 1e-8);
          const dx = row[1] - before[i][1];
          assert.ok(dx >= 0 && dx <= 12, 'no reverse displacement');
          if (precise && (i < controlIndex(index - 1) || i > controlIndex(index + 1))) assert.equal(dx, 0);
          return dx;
        });
        const center = controlIndex(index);
        assert.ok(moved.slice(1).every((dx, i) => i < center ? dx >= moved[i] : dx <= moved[i]));
        assert.equal(parseBudingManifest(manifest).tail.joints.length, before.length);
        handles[index].move({ x: -900, y: 900 });
        assert.equal(parseBudingManifest(manifest).tail.joints.length, before.length);
      }
    }
  }
});

test('assembly preserves edited tail centers for both loose artwork and structured imports', () => {
  const image = raster(420, 440);
  for (let y = 110; y < 318; y++) for (let x = 123; x < 287; x++) put(image, x, y, [134, 88, 50, 255]);
  for (let y = 160; y < 309; y++) for (let x = 300; x < (y < 190 ? 390 : 328); x++) put(image, x, y, [244, 232, 206, 255]);
  const draft = guessManifest(image, 'calico', '三花猫').manifest, masks = guessMasks(image, draft);
  const before = { source: image, draft, masks, fallback: { paws: false, tail: false }, extras: {} };
  for (const imported of [false, true]) {
    const doc = imported ? { ...before, ...assembly(before), structured: true } : before;
    const next = { ...doc, draft: structuredClone(doc.manifest ?? doc.draft) };
    const handle = tailHandles(next.draft.tail)[1];
    handle.move({ x: handle.position.x + 18, y: handle.position.y - 12 });
    finishAnchorMove(next, doc, true);
    assert.equal(next.masks, doc.masks);
    const { tail } = parseBudingManifest(assembly(next).manifest);
    assert.equal(tail.joints.length, next.draft.tail.joints.length);
    assert.deepEqual(tail.root, next.draft.tail.root);
    assert.equal(tail.shaftEndY, next.draft.tail.shaftEndY);
    for (const [i, [y, l, r]] of tail.joints.entries()) {
      const [oldY, oldL, oldR] = next.draft.tail.joints[i];
      assert.equal(y, oldY);
      assert.ok(Math.abs(l + r - oldL - oldR) < 1e-8);
    }
    if (!imported) {
      assert.ok(tail.joints[1][2] - tail.joints[1][1] < 38, 'transverse tip width uses shaft thickness');
    }
  }
});

function put(image, x, y, color) {
  image.data.set(color, (y * image.width + x) * 4);
}
function alpha(image, x, y) {
  return image.data[(y * image.width + x) * 4 + 3];
}

test('edge and multiple wand samples remove connected background and preserve an enclosed matching patch', () => {
  const image = raster(30, 20);
  for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) {
    put(image, x, y, x < 15 ? [237, 228, 213, 255] : [193, 209, 224, 255]);
  }
  for (let y = 5; y < 16; y++) for (let x = 9; x < 21; x++) put(image, x, y, [119, 79, 48, 255]);
  put(image, 13, 9, [237, 228, 213, 255]);
  const automatic = removeBackground(image, 10);
  const manual = removeBackground(image, 10, [{ x: 1, y: 8 }, { x: 29, y: 8 }]);
  for (const result of [automatic, manual]) {
    assert.equal(alpha(result, 0, 0), 0);
    assert.equal(alpha(result, 29, 7), 0);
    assert.equal(alpha(result, 13, 9), 255);
    assert.equal(alpha(result, 10, 10), 255);
  }
  assert.equal(alpha(image, 0, 0), 255);
});

test('connected-component cleanup removes small marks and defringe corrects RGB while preserving edge alpha', () => {
  const image = raster(22, 22);
  for (let y = 7; y <= 17; y++) for (let x = 7; x <= 17; x++) put(image, x, y, [88, 56, 45, 255]);
  put(image, 1, 1, [1, 1, 1, 255]);
  put(image, 6, 9, [247, 241, 235, 110]);
  const result = defringe(cleanIslands(image));
  assert.equal(alpha(result, 1, 1), 0);
  assert.equal(alpha(result, 6, 9), 110);
  assert.ok(result.data[(9 * result.width + 6) * 4] < 180);
  assert.equal(alpha(result, 11, 11), 255);
});

test('patch inpainting replaces marked texture using neighboring intact pixels', () => {
  const image = raster(55, 48);
  for (let y = 0; y < 48; y++) for (let x = 0; x < 55; x++) put(image, x, y, [88 + (x % 3) * 12, 56, 34, 255]);
  const mask = new Uint8Array(55 * 48);
  for (let y = 20; y <= 25; y++) for (let x = 23; x <= 27; x++) {
    mask[y * 55 + x] = 255;
    put(image, x, y, [255, 0, 0, 255]);
  }
  const result = inpaintPatches(image, mask);
  assert.ok(result.data[(24 * 55 + 25) * 4] < 130);
  assert.equal(alpha(result, 25, 24), 255);
  assert.equal(image.data[(24 * 55 + 25) * 4], 255);
});

test('guided decomposition produces four nonempty v2 layers and a valid normalized manifest', async (t) => {
  const image = raster(420, 440);
  for (let y = 75; y <= 308; y++) {
    const half = y < 161 ? 53 : Math.min(64, 43 + (y - 160) * .24);
    for (let x = 196 - Math.floor(half); x <= 196 + Math.floor(half); x++) {
      put(image, x, y, [(x + y) % 8 + 156, 122, 93, 255]);
    }
    if (y > 134 && y < 274) for (let x = 273; x < 295; x++) put(image, x, y, [109, 82, 69, 255]);
    if (y >= 274) for (let x = 250; x < 291; x++) put(image, x, y, [109, 82, 69, 255]);
  }
  const { manifest, hasTail } = guessManifest(image, '  MY Cat / 霜 ', '霜');
  assert.equal(hasTail, true);
  assert.equal(manifest.id, 'my-cat');
  assert.equal(safeSkinId('----'), 'custom-cat');
  assert.equal(safeSkinId('CON'), 'cat-con');
  const { layers, rest, manifest: compiled } = splitLayers(image, manifest, guessMasks(image, manifest), { paws: false, tail: false });
  assert.deepEqual(Object.keys(layers).sort(), ['leftArm', 'rightArm', 'tail', 'torso']);
  for (const layer of Object.values(layers)) assert.ok(alphaBounds(layer));
  assert.ok(alphaBounds(rest.leftRest) && alphaBounds(rest.rightRest));
  assert.equal(parseBudingManifest(compiled).canvas.footY, 308);
  assert.ok(compiled.tail.joints.every((joint, index, all) => index === 0 || joint[0] > all[index - 1][0]));
  assert.match(compiled.eyes[0].lidColor, /^#[a-f0-9]{6}$/);
  assert.equal(alpha(layers.torso, 280, 181), 0);
  const missingMasks = Object.fromEntries(['leftArm', 'rightArm', 'tail'].map(key => [key, new Uint8Array(420 * 440)]));
  const stylized = splitLayers(image, manifest, missingMasks, { paws: true, tail: true });
  assert.ok(alphaBounds(stylized.layers.leftArm) && alphaBounds(stylized.layers.rightArm) && alphaBounds(stylized.layers.tail));
  assert.deepEqual(stylized.layers.torso.data, image.data);

  const { BudingTail } = await server.ssrLoadModule('/src/budingTail.ts');
  const { BudingRigRenderer } = await server.ssrLoadModule('/src/budingRigRenderer.ts');
  const { actorSpace } = await server.ssrLoadModule('/src/budingSkinSource.ts');
  const drawn = t.mock.method(BudingRigRenderer, 'draw', () => {});
  for (const skin of [compiled, stylized.manifest]) {
    const { position, scale, x, y } = actorSpace(skin);
    const tail = new BudingTail({ width: 420, height: 440 }, {
      ...skin.tail, root: position(skin.tail.root), shaftEndY: skin.tail.shaftEndY * scale + y,
      joints: skin.tail.joints.map(([row, l, r]) => [row * scale + y, l * scale + x, r * scale + x]),
    }, 1);
    const target = { x: 100, y: 350 };
    const reach = { amount: 1, target };
    tail.draw({}, 0, reach, 'root');
    tail.draw({}, 0, reach, 'front');
    const [root, front] = drawn.mock.calls.slice(-2).map(call => call.arguments[2]);
    assert.ok(root.length > 0 && front.length > root.length);
    assert.deepEqual(root.slice(-2), front.slice(0, 2));
    assert.deepEqual(tail.points(0, reach).at(-1), target);
    assert.ok(front.flatMap(face => face.target).every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
  }
});

test('standard ZIP frontend roundtrip shares the v2 parser and rejects corrupt or unexpected entries', async () => {
  const base = new URL('../src/assets/skins/danjuan/', import.meta.url);
  const manifest = parseBudingManifest(JSON.parse(await readFile(new URL('manifest.json', base), 'utf8')));
  const files = Object.fromEntries(await Promise.all(budingAssetPaths(manifest).map(async path =>
    [path, Uint8Array.from(await readFile(new URL(path, base)))])));
  const bytes = buildSkinArchive({ manifest, files });
  assert.deepEqual(Array.from(bytes.slice(0, 4)), [0x50, 0x4b, 3, 4]);
  const reopened = await readSkinArchive(bytes);
  assert.deepEqual(reopened.manifest, manifest);
  assert.deepEqual(Object.keys(reopened.files), Object.keys(files));
  for (const [path, contents] of Object.entries(files)) assert.deepEqual(reopened.files[path], contents);
  const corrupt = bytes.slice();
  corrupt[43] ^= 1;
  await assert.rejects(readSkinArchive(corrupt), /校验失败/);
  assert.throws(() => buildSkinArchive({ manifest, files: { ...files, 'unexpected.png': Uint8Array.of(1) } }));
});

test('cursor-anchored zoom and panning share fractional CSS-to-artboard coordinates with the pixel brush', () => {
  const rect = { left: 28.3, top: 74.4, width: 318.2, height: 302.8 };
  const point = { x: 137, y: 190 };
  const offset = { x: 34.29, y: -12.17 };
  const toClient = ({ x, y }) => ({ x: rect.left + x * rect.width / 420, y: rect.top + y * rect.height / 440 });
  const toBoard = p => viewportPoint(toClient(p), rect);
  const near = (a, b) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-9);
  const initial = defaultViewport();
  near(worldPoint(initial, toBoard(point)), point);
  const zoomed = zoomViewport(initial, 19, toBoard(point));
  assert.equal(zoomed.scale, 4);
  near(worldPoint(zoomed, toBoard(point)), point);
  const dragged = { x: point.x + offset.x, y: point.y + offset.y };
  const panned = panViewport(zoomed, toBoard(point), toBoard(dragged));
  near(worldPoint(panned, toBoard(dragged)), point);
  near(worldPoint(panned, toBoard({ x: dragged.x + 4, y: dragged.y - 8 })), { x: point.x + 1, y: point.y - 2 });
  const hits = [];
  const pixel = worldPoint(panned, toBoard(dragged));
  paintDisk(420, 440, pixel, 1, .2, (_index, weight, x, y) => { if (weight > .01) hits.push([x, y]); });
  assert.deepEqual(hits, [[137, 190]]);
  const zoomedOut = zoomViewport(panned, .3, toBoard(dragged));
  assert.equal(zoomedOut.scale, 1);
  near(worldPoint(zoomedOut, toBoard(dragged)), point);
  assert.equal(onArtboard(worldPoint(zoomedOut, { x: -100, y: -100 })), false);
  near(worldPoint(defaultViewport(), toBoard(point)), point);
});

test('single PNG layer replacement preserves alignment and roundtrips through history without stale paw overlays', async () => {
  const base = new URL('../src/assets/skins/danjuan/', import.meta.url);
  const draft = JSON.parse(await readFile(new URL('manifest.json', base), 'utf8'));
  const rectangle = (w, h, red) => {
    const layer = raster(w, h);
    put(layer, 1, 1, [red, 50, 60, 255]);
    return layer;
  };
  const layers = { torso: rectangle(420, 440, 92), leftArm: rectangle(64, 160, 103),
    rightArm: rectangle(64, 160, 97), tail: rectangle(420, 440, 23) };
  const doc = { draft, source: layers.torso, layers, extras: { leftRest: layers.torso, rightRest: layers.torso }, structured: true,
    repaired: rectangle(420, 440, 84) };
  const history = new DocumentHistory();
  for (const [key, old] of Object.entries(layers)) {
    const nextLayer = rectangle(old.width, old.height, 128);
    history.capture(doc);
    const next = replaceLayer(doc, key, nextLayer, old);
    assert.equal(assembly(next).layers[key], nextLayer);
    assert.deepEqual(assembly(next).manifest, draft);
    assert.equal(assembly(next).extras.leftRest === undefined, key === 'leftArm');
    assert.equal(assembly(next).extras.rightRest === undefined, key === 'rightArm');
    const undone = history.undo(next);
    assert.equal(assembly(undone).layers[key], key === 'torso' ? doc.repaired : old);
    assert.equal(assembly(undone).extras.leftRest, layers.torso);
    assert.equal(assembly(history.redo(undone)).layers[key], nextLayer);
  }
  assert.throws(() => replaceLayer(doc, 'leftArm', layers.torso, layers.leftArm), /64 × 160/);
  assert.throws(() => replaceLayer(doc, 'leftArm', raster(64, 160), layers.leftArm), /全透明/);
  await assert.rejects(decodeLayerPng(new Blob(['webp']), layers.leftArm), /有效的 PNG/);
  const png = await readFile(new URL('../src-tauri/icons/32x32.png', import.meta.url));
  await assert.rejects(decodeLayerPng(new Blob([png]), layers.leftArm), /32 × 32/);
});

test('auto arm masks tighten the outer edge while preserving inner coverage and the distal paw', () => {
  const image = raster(420, 440);
  for (let y = 170; y <= 300; y++) for (let x = 120; x <= 272; x++) put(image, x, y, [90, 50, 30, 255]);
  const { manifest } = guessManifest(image, 'test', 'Test');
  for (const [side, x] of [['left', 155], ['right', 237]]) {
    const arm = manifest.arms[side];
    arm.shoulder = { x, y: 180 }; arm.rest = { x, y: 280 };
    arm.profile = [{ y: 0, radius: 20 }, { y: 1, radius: 20 }];
  }
  const masks = guessMasks(image, manifest);
  for (const [key, x, sign] of [['leftArm', 155, -1], ['rightArm', 237, 1]]) {
    const mask = masks[key];
    assert.equal(mask[220 * 420 + x + sign * 17], 0);
    assert.ok(mask[220 * 420 + x - sign * 17] > 200);
    assert.equal(mask[220 * 420 + x], 255);
    assert.equal(mask[280 * 420 + x + sign * 17], mask[280 * 420 + x - sign * 17]);
  }
});

test('manual and automatic masks survive anchor drags, undo and redo', () => {
  const image = raster(420, 440);
  for (let y = 120; y < 315; y++) for (let x = 118; x < 296; x++) put(image, x, y, [124, 78, 50, 255]);
  const { manifest } = guessManifest(image, 'mask-test', 'Mask test');
  const before = { source: image, draft: manifest, masks: guessMasks(image, manifest),
    split: false, structured: false, fallback: { paws: false, tail: false } };
  const manual = beginMaskStroke(before, 'leftArm');
  const spot = 214 * 420 + 121;
  manual.masks.leftArm[spot] = 173;
  assert.notEqual(before.masks.leftArm[spot], 173);
  for (const doc of [manual, { ...before, split: true }]) {
    const history = new DocumentHistory();
    const moved = { ...doc, draft: structuredClone(doc.draft) };
    moved.draft.eyes[0].x += 2;
    moved.draft.arms.left.shoulder.y += 9;
    moved.draft.tail.root.x += 4;
    finishAnchorMove(moved, doc);
    assert.equal(moved.masks, doc.masks);
    assert.equal(moved.masks.leftArm[spot], doc.masks.leftArm[spot]);
    history.capture(doc);
    assert.deepEqual([history.undoCount, history.redoCount], [1, 0]);
    const undone = history.undo(moved);
    assert.deepEqual([history.undoCount, history.redoCount], [0, 1]);
    assert.equal(history.redo(undone), moved);
    assert.deepEqual([history.undoCount, history.redoCount], [1, 0]);
  }
  const untouched = { ...before };
  finishAnchorMove(untouched, before);
  assert.notEqual(untouched.masks, before.masks);
});

test('left and right lid picks change independently, with three high-contrast mask colors', () => {
  const doc = { draft: { eyes: [{ lidColor: '#89654d' }, { lidColor: '#754c36' }] } };
  const originalRight = doc.draft.eyes[1].lidColor;
  setLidColor(doc, 0, '#abcdef');
  assert.equal(doc.draft.eyes[0].lidColor, '#abcdef');
  assert.equal(doc.draft.eyes[1].lidColor, originalRight);
  setLidColor(doc, 1, '#734f36');
  assert.equal(doc.draft.eyes[0].lidColor, '#abcdef');
  assert.equal(doc.draft.eyes[1].lidColor, '#734f36');
  assert.deepEqual(MASK_COLORS, { leftArm: '#FF2D95', rightArm: '#00D4FF', tail: '#A855F7' });
});

test('navigation interprets smooth pan, discrete wheel and pinch, with Mac and Windows shortcuts', () => {
  const wheel = { deltaX: 4, deltaY: -18, deltaMode: 0, ctrlKey: false, metaKey: false };
  assert.deepEqual(wheelNavigation(wheel, 440), { dx: -4, dy: 18 });
  assert.ok(wheelNavigation({ ...wheel, ctrlKey: true }, 440).zoom > 1);
  assert.ok(wheelNavigation({ ...wheel, metaKey: true }, 440).zoom > 1);
  assert.ok(wheelNavigation({ ...wheel, deltaX: 0, deltaY: 100 }, 440).zoom < 1);
  assert.ok(wheelNavigation({ ...wheel, deltaMode: 1, deltaX: 0, deltaY: 3 }, 440).zoom < 1);
  const shortcut = (key, mods = {}) => workshopShortcut({ key, ...mods });
  assert.equal(shortcut(' ', { code: 'Space' }), 'hand-temporary');
  assert.equal(shortcut('h'), 'hand-tool');
  assert.equal(shortcut('0', { metaKey: true }), 'zoom-reset');
  assert.equal(shortcut('z', { ctrlKey: true }), 'undo');
  assert.equal(shortcut('Z', { metaKey: true, shiftKey: true }), 'redo');
  assert.equal(shortcut('y', { ctrlKey: true }), 'redo');
  assert.equal(shortcut('['), 'brush-smaller');
  assert.equal(shortcut(']'), 'brush-larger');
  assert.equal(shortcut('h', { metaKey: true }), undefined);
});

test('clipboard import prefers a supported image and skips plain text and other types', () => {
  const png = { name: 'screenshot.png', type: 'image/png' };
  const text = { kind: 'string', type: 'text/plain', getAsFile: () => assert.fail('plain text should not be read') };
  const image = { kind: 'file', type: png.type, getAsFile: () => png };
  assert.equal(clipboardImage({ items: [text, image], files: [] }), png);
  assert.equal(clipboardImage({ items: [text], files: [png] }), png);
  assert.equal(clipboardImage({ items: [text], files: [{ name: 'vector.svg', type: 'image/svg+xml' }] }), undefined);
  assert.equal(clipboardImage(null), undefined);
});

test('trial stage allows a 75% minimum while the editor remains at 100%', () => {
  const initial = defaultViewport();
  const point = { x: 60, y: 71 };
  assert.equal(zoomViewport(initial, .5, point), initial);
  const trial = zoomViewport(initial, .5, point, .75);
  assert.equal(trial.scale, .75);
  assert.deepEqual(worldPoint(trial, point), worldPoint(initial, point));
  assert.equal(zoomViewport(trial, 5, point, .75).scale, 4);
});
