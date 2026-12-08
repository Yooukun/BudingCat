import { applyDomTranslations, setActiveLocaleAsync } from '../i18n';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { normalizeUiStyle, setAppTheme, type AppThemeMode, type UiStyle } from '../appTheme';
import { parseBudingManifest } from '../budingSkin';
import { buildSkinArchive, decodeBase64, encodeBase64, type SkinArchive } from './archive';
import {
  assembly, beginMaskStroke, clipboardImage, decodeLayerPng, DocumentHistory, duplicateManifest, encodeDocument, extraFromFile, finishAnchorMove, native, openDocument,
  releaseWorkshopUrls, replaceLayer, reposition, saveArchive, saveLayerPng, setLidColor, type WorkshopDocument,
} from './document';
import { WorkshopEditor, type ViewMode } from './editor';
import { WorkshopPreview, type Pose } from './preview';
import { alphaBounds, cleanIslands, clamp, copyRaster, defringe, getColor, hexColor, paintDisk, removeBackground, type PixelPoint, type Raster } from './raster';
import { guessMasks, safeSkinId, sampleFur, type Part, type RasterLayers } from './rig';
import { MAX_ZOOM, MIN_ZOOM, clampToArtboard, defaultViewport, onArtboard, panViewport, wheelNavigation, workshopShortcut, zoomViewport } from './viewport';
import { LAYER_NAMES, tailHint, toolHints, workshopMarkup, type Tool } from './view';
import './workshop.css';

const select = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => select<HTMLInputElement>(id);
const button = (id: string) => select<HTMLButtonElement>(id);
const number = (id: string) => Number(input(id).value);
const root = select('workshop');
root.innerHTML = workshopMarkup();
const html = document.documentElement;
const history = new DocumentHistory();
const canvas = select<HTMLCanvasElement>('edit-canvas');
const surface = select('editor-surface');
const guideKey = 'budingcat-workshop-guide-read';
const editor = new WorkshopEditor(canvas);
const previewCanvas = select<HTMLCanvasElement>('preview-canvas');
const previewSurface = select('preview-surface');
const preview = new WorkshopPreview(previewCanvas);
let previewViewport = defaultViewport();
const PREVIEW_MIN_ZOOM = .75;
const healthRows = ['四个必填图层均有内容', '锚点在画布内，尾骨顺序有效', '左右眼皮毛色均为纯色', '已生成预览图', '单层 3 MiB、ZIP 6 MiB 内'];
let doc: WorkshopDocument | null = null;
let layers: RasterLayers | undefined;
let layersFor: WorkshopDocument | undefined;
let step = 1;
let tool: Tool = 'magic';
let view: ViewMode = 'source';
let part: Part = 'leftArm';
let coreLayer: keyof RasterLayers = 'torso';
let pose: Pose = 'idle';
let cursor: PixelPoint | undefined;
let donor: PixelPoint | undefined;
let revision = 0;
let previewTimer = 0;
let queued = false;
let opened = 0;
let busy = false;
let sliderStart: { id: string; document: WorkshopDocument } | undefined;
let archive: { document: WorkshopDocument; skin: SkinArchive; bytes: Uint8Array } | undefined;
let edit: { pointerId: number; last?: PixelPoint; origin: PixelPoint; move?: (p: PixelPoint) => void; hint?: string;
  before: WorkshopDocument; cloneSource?: Raster; tail?: boolean } | undefined;
let pan: { pointerId: number; last: PixelPoint; temporary: boolean } | undefined;
let spaceHeld = false;
let selectedEye: 0 | 1 = 0;
let blinkFor: WorkshopDocument | null = null;
let lastHint: string | undefined;
let disposed = false;
let unlistenDrag: (() => void) | undefined;
let unlistenSettings: (() => void) | undefined;

function status(message: string, error = false) {
  select('status').textContent = message;
  select('status').classList.toggle('error', error);
}

function storePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* The browser can deny storage. */ }
}
function preference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function toolHint(hint?: string) {
  const showTail = step === 2 && (tool === 'anchor' || part === 'tail');
  const base = doc && step <= 2 ? toolHints[tool] : '';
  const next = hint ?? edit?.hint ?? (showTail && base ? base + ' ' + tailHint(input('precise-tail').checked) : base);
  if (lastHint !== next) select('tool-tip').textContent = lastHint = next;
}

function showGuide(show: boolean, remember = false) {
  select('workshop-guide').hidden = !show;
  button('help-toggle').setAttribute('aria-expanded', String(show));
  if (remember) storePreference(guideKey, '1');
}

function draw() {
  const useBrush = cursor && !spaceHeld && !pan && ['erase', 'restore', 'addMask', 'eraseMask', 'stamp', 'blend'].includes(tool);
  editor.draw(doc, layers, view, part, coreLayer, {
    showAnchors: input('show-anchors').checked && step !== 1,
    preciseTail: input('precise-tail').checked,
    dimSource: input('dim-source').checked, live: !!edit && !edit.move,
    brush: useBrush ? { at: cursor!, radius: number('brush-size') / 2 } : undefined,
    sample: tool === 'stamp' ? donor : undefined,
  });
}

function lidColorAt(point: PixelPoint): string | undefined {
  if (!doc || !onArtboard(point)) return;
  const { x, y } = point;
  const index = (Math.min(Math.round(y), doc.source.height - 1) * doc.source.width +
    Math.min(Math.round(x), doc.source.width - 1)) * 4;
  if (doc.source.data[index + 3] < 32) return;
  return hexColor(getColor(doc.source, x, y));
}

function showLidSample(event?: PointerEvent) {
  const ring = select('lid-sampler');
  const color = event && tool === 'lid' && !spaceHeld && !pan ? lidColorAt(editor.coordinates(event)) : undefined;
  ring.hidden = !color;
  if (!color || !event) return;
  const rect = surface.getBoundingClientRect();
  ring.style.left = `${clamp(event.clientX - rect.left + 14, 4, rect.width - 91)}px`;
  ring.style.top = `${clamp(event.clientY - rect.top - 54, 4, rect.height - 49)}px`;
  ring.style.setProperty('--sample-color', color);
  ring.querySelector('span')!.textContent = color.toUpperCase();
}

function confirmLids(apply: (draft: WorkshopDocument) => void, message: string) {
  if (!doc || busy || edit) return;
  mutateDraft(apply);
  blinkFor = doc;
  status(message);
}


function refreshViewport() {
  select<HTMLOutputElement>('zoom-value').value = `${Math.round(editor.scale * 100)}%`;
  button('zoom-out').disabled = !doc || editor.scale <= MIN_ZOOM;
  button('zoom-in').disabled = !doc || editor.scale >= MAX_ZOOM;
  button('zoom-reset').disabled = !doc || editor.atDefaultView;
  canvas.classList.toggle('is-pan-ready', spaceHeld || tool === 'hand');
  canvas.classList.toggle('is-lid-picker', tool === 'lid' && !spaceHeld);
  canvas.classList.toggle('is-panning', !!pan);
}

function refresh() {
  document.querySelectorAll<HTMLButtonElement>('[data-step]').forEach(el => {
    if (Number(el.dataset.step) === step) el.setAttribute('aria-current', 'step');
    else el.removeAttribute('aria-current');
  });
  for (const attr of ['tool', 'view', 'pose'] as const) {
    const current = { tool, view, pose }[attr];
    document.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`).forEach(el => {
      el.setAttribute('aria-pressed', String(el.dataset[attr] === current));
      if (attr === 'tool' || attr === 'view') el.disabled = !doc;
      if (attr === 'pose' && el.dataset.pose === 'handover') el.disabled = !doc;
    });
  }
  document.querySelectorAll<HTMLElement>('[data-tools]').forEach(el => { el.hidden = Number(el.dataset.tools) !== step; });
  button('undo').disabled = !history.undoable || busy;
  select('undo-label').textContent = `撤销 (${history.undoCount})`;
  button('redo').disabled = !history.redoable || busy;
  select('redo-label').textContent = `重做 (${history.redoCount})`;
  select('editor-empty').hidden = !!doc;
  select('brush-controls').hidden = step > 2;
  select('health').hidden = step !== 4;
  select('source-label').textContent = doc?.filename ?? '可拖入 PNG、JPG、WebP 或 .budingcat';
  toolHint();
  input('precise-tail').disabled = !doc || step === 1 || view === 'part' || !input('show-anchors').checked;
  select('dim-source-label').hidden = view !== 'masks';
  button('always-on-top').disabled = !native;
  button('next-step').hidden = step === 4;
  button('next-step').disabled = !doc;
  button('next-step').textContent = step === 3 ? '导出体检' : '下一步';
  button('export-skin').disabled = !archive || busy;
  button('activate-skin').disabled = !archive || busy || !native;
  const currentLayer = doc && layersFor === doc ? layers?.[coreLayer] : undefined;
  const corePicker = select<HTMLSelectElement>('core-layer');
  corePicker.value = coreLayer;
  corePicker.disabled = !doc || busy;
  button('export-layer').disabled = !currentLayer || busy;
  button('replace-layer').disabled = !currentLayer || busy;
  button('replace-layer').title = currentLayer ? `保持 ${currentLayer.width} × ${currentLayer.height} px 画布尺寸` : '';
  refreshViewport();
  select('native-note').hidden = native;
  for (const id of ['auto-split', 'auto-background', 'clean-islands', 'defringe']) button(id).disabled = !doc;
  let anchorsPass = false;
  if (doc && step === 4) {
    try { parseBudingManifest(doc.draft); anchorsPass = true; } catch { /* Shown as pending or failed below. */ }
  }
  const passes = [
    step === 4 && Boolean(layers && Object.values(layers).every(layer => Boolean(alphaBounds(layer)))),
    anchorsPass,
    Boolean(doc && doc.draft.eyes.every(eye => /^#[a-f0-9]{6}$/i.test(eye.lidColor))),
    Boolean(archive && archive.skin.manifest.preview && archive.skin.files[archive.skin.manifest.preview]),
    Boolean(archive),
  ];
  const list = select('health-checks');
  list.replaceChildren(...healthRows.map((message, index) => {
    const item = document.createElement('li');
    item.textContent = message;
    item.dataset.pass = String(passes[index]);
    return item;
  }));
  root.querySelectorAll<HTMLButtonElement>('[data-pick-lid], [data-sample-lids]').forEach(el => {
    el.disabled = !doc || busy;
    if (el.dataset.pickLid !== undefined) {
      el.setAttribute('aria-pressed', String(tool === 'lid' && Number(el.dataset.pickLid) === selectedEye));
    }
  });
  root.querySelectorAll<HTMLInputElement>('[data-lid-color]').forEach(el => {
    el.disabled = !doc || busy;
    if (doc) el.value = doc.draft.eyes[Number(el.dataset.lidColor)].lidColor;
  });
  root.querySelectorAll<HTMLOutputElement>('[data-lid-hex]').forEach(el => {
    if (doc) el.value = doc.draft.eyes[Number(el.dataset.lidHex)].lidColor.toUpperCase();
  });
  if (!doc) return;
  input('generic-paws').checked = doc.fallback.paws;
  input('generic-tail').checked = doc.fallback.tail;
  if (document.activeElement !== input('skin-name')) input('skin-name').value = doc.draft.name;
  if (document.activeElement !== input('skin-id')) input('skin-id').value = doc.draft.id;
  document.querySelectorAll<HTMLButtonElement>('[data-remove-extra]').forEach(el => { el.disabled = !doc?.extras[el.dataset.removeExtra!]; });
  document.querySelectorAll<HTMLInputElement>('input[data-extra]').forEach(el => {
    el.dataset.loaded = String(Boolean(doc?.extras[el.dataset.extra!]));
    el.title = doc?.extras[el.dataset.extra!] ? '已加载透明增强层' : '上传透明增强层';
  });
}

function updateRanges() {
  if (!doc) return;
  const settings = {
    'fit-scale': doc.placement.scale * 100, 'fit-x': doc.placement.x, 'fit-y': doc.placement.y,
    'shoulder-blend': doc.draft.arms.shoulderBlend, 'arm-width': doc.draft.arms.left.width * 100,
    'lean-bias': doc.draft.arms.leanBias, 'wide-lean': doc.draft.arms.wideLeanBias, 'phones-y': doc.draft.head.headphonesY,
  };
  for (const [id, value] of Object.entries(settings)) {
    input(id).value = String(Math.round(value));
    setOutput(input(id));
  }
}
function setOutput(el: HTMLInputElement) {
  const output = document.querySelector<HTMLOutputElement>(`output[for="${el.id}"]`);
  if (output) output.value = el.value;
}

async function prepare(document: WorkshopDocument, ticket: number) {
  try {
    const parts = assembly(document);
    if (doc !== document || ticket !== revision) return;
    layers = parts.layers;
    layersFor = document;
    refresh(); draw();
    const skin = await encodeDocument(document, parts);
    const bytes = buildSkinArchive(skin);
    if (doc !== document || ticket !== revision) return;
    archive = { document, skin, bytes };
    select('preview-status').textContent = `${skin.manifest.name} · ${Math.ceil(bytes.byteLength / 1024)} KiB`;
    refresh();
    await preview.update(skin);
    if (doc === document && ticket === revision && blinkFor === document) {
      blinkFor = null;
      preview.blink();
    }
  } catch (error) {
    if (ticket !== revision) return;
    archive = undefined;
    select('preview-status').textContent = '请检查图层和锚点';
    status(String(error), true);
    refresh();
  }
}
function schedule() {
  const ticket = ++revision;
  const current = doc;
  clearTimeout(previewTimer);
  archive = undefined;
  refresh();
  if (!current) return;
  previewTimer = window.setTimeout(() => void prepare(current, ticket), 145);
}

function navigate(value: number) {
  step = clamp(value, 1, 4);
  showLidSample();
  if (step === 1) { tool = 'magic'; view = 'source'; }
  if (step === 2) { tool = 'anchor'; view = 'masks'; }
  if (step === 3) view = 'source';
  if (step === 4 && !doc) status('先导入一张猫咪图片或已有的皮肤包。');
  refresh(); draw();
}
function setDocument(value: WorkshopDocument | null, capture = true) {
  if (capture) history.capture(doc);
  doc = value; layers = value?.layers;
  blinkFor = null;
  donor = undefined;
  updateRanges(); refresh(); draw(); schedule();
}
async function open(file: File, pasted = false) {
  if (!/\.(png|jpe?g|webp|budingcat)$/i.test(file.name) && !/^image\/(png|jpeg|webp)$/i.test(file.type)) {
    status('请选择 PNG、JPG、WebP 或 .budingcat 文件。', true);
    return;
  }
  if (edit || pan || disposed) return;
  const incoming = ++opened;
  busy = true;
  status('正在读取并对齐图片…');
  refresh();
  try {
    const next = await openDocument(file, number('tolerance'));
    if (opened !== incoming) return;
    editor.resetView();
    setDocument(next);
    navigate(next.structured ? 2 : 1);
    showGuide(false);
    status(pasted ? '已从剪贴板粘贴图片。' : next.structured ? '已打开分层皮肤包，可继续校准。' : '已对齐。可清理背景，或继续自动初拆。');
  } catch (error) {
    if (incoming === opened) status(String(error), true);
  } finally {
    if (incoming === opened) { busy = false; refresh(); }
  }
}

function replaceSource(source: WorkshopDocument['source'], message?: string) {
  if (!doc) return;
  if (!alphaBounds(source)) { status('这一步会清空角色，请降低容差或缩小画笔。', true); return; }
  const next = { ...doc, source, input: undefined, structured: false, repaired: undefined };
  setDocument(next);
  if (message) status(message);
}

function mutateDraft(edit: (next: WorkshopDocument) => void) {
  if (!doc) return;
  const next = { ...doc, draft: duplicateManifest(doc.draft) };
  edit(next);
  setDocument(next);
}

function chooseTool(value: Tool) {
  tool = value;
  cursor = undefined;
  showLidSample();
  if (tool === 'stamp' || tool === 'blend') view = 'torso';
  if (tool === 'addMask' || tool === 'eraseMask') view = 'masks';
  if (tool === 'magic' || tool === 'erase' || tool === 'restore' || tool === 'lid') view = 'source';
  if (tool === 'anchor' && view === 'part') view = 'masks';
  refresh(); draw();
}

interface WorkshopUiPreferences { uiStyle?: UiStyle; uiTheme?: AppThemeMode }

function updateModeButton() {
  const dark = html.dataset.theme === 'dark';
  button('ui-mode').textContent = dark ? '日间模式' : '夜间模式';
  button('ui-mode').setAttribute('aria-pressed', String(dark));
}

function setMode(value: string, persist = true) {
  delete html.dataset.uiMode;
  setAppTheme(html, value);
  updateModeButton();
  if (persist) saveUiPreference({ uiTheme: value === 'dark' ? 'dark' : 'light' });
}

function setStyle(value: string, persist = true) {
  const style = normalizeUiStyle(value);
  html.dataset.uiStyle = style;
  select<HTMLSelectElement>('ui-style').value = style;
  if (persist) saveUiPreference({ uiStyle: style });
}

function saveUiPreference(preference: WorkshopUiPreferences) {
  if (native) {
    void invoke('set_workshop_ui_preferences', { uiStyle: preference.uiStyle, uiTheme: preference.uiTheme })
      .catch(error => status(String(error), true));
  } else {
    if (preference.uiStyle) storePreference('budingcat-workshop-style', preference.uiStyle);
    if (preference.uiTheme) storePreference('budingcat-workshop-mode', preference.uiTheme);
  }
}

function syncUiPreferences(preference: WorkshopUiPreferences) {
  setStyle(preference.uiStyle ?? 'storybook', false);
  setMode(preference.uiTheme ?? 'light', false);
}

function brush(at: PixelPoint) {
  if (!doc || !edit) return;
  const radius = number('brush-size') / 2, feather = number('brush-feather') / 100;
  const image = doc.source, old = edit.before;
  if (tool === 'stamp' || tool === 'blend') {
    const target = doc.repaired;
    const source = edit.cloneSource;
    if (!target || !source || (tool === 'stamp' && !donor)) return;
    const start = edit.origin;
    const delta = donor ? { x: donor.x - start.x, y: donor.y - start.y } : { x: 0, y: 0 };
    paintDisk(image.width, image.height, at, radius, Math.max(.35, feather), (i, weight, x, y) => {
      const offset = i * 4;
      if (!target.data[offset + 3]) return;
      const color = tool === 'stamp' ? getColor(source, x + delta.x, y + delta.y) : sampleFur(source, { x, y }, 3);
      const mix = tool === 'stamp' ? weight * .8 : weight * .45;
      for (let c = 0; c < 3; c++) target.data[offset + c] += (color[c] - target.data[offset + c]) * mix;
    });
    return;
  }
  paintDisk(image.width, image.height, at, radius, feather, (i, weight) => {
    if (tool === 'addMask' || tool === 'eraseMask') {
      const target = doc!.masks[part];
      const goal = tool === 'addMask' ? 255 : 0;
      target[i] += (goal - target[i]) * weight;
    } else if (tool === 'erase') {
      image.data[i * 4 + 3] *= 1 - weight;
    } else if (tool === 'restore') {
      for (let c = 0; c < 4; c++) {
        const index = i * 4 + c;
        image.data[index] += (doc!.original.data[index] - image.data[index]) * weight;
      }
    }
  });
}

function startStroke(event: PointerEvent) {
  if (!doc || busy || edit || pan) return;
  if (event.button === 1 || (event.button === 0 && (spaceHeld || tool === 'hand'))) {
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    pan = { pointerId: event.pointerId, last: editor.viewportCoordinates(event), temporary: event.button === 0 && tool !== 'hand' };
    showLidSample();
    cursor = undefined;
    refreshViewport(); draw();
    return;
  }
  if (event.button !== 0 || view === 'part') return;
  canvas.focus({ preventScroll: true });
  const at = editor.coordinates(event);
  if (!onArtboard(at)) return;
  if (tool === 'magic') {
    replaceSource(removeBackground(doc.source, number('tolerance'), [at]), '已清理选中的相连背景。');
    return;
  }
  if (tool === 'lid') {
    const color = lidColorAt(at);
    if (!color) { status('请在不透明的猫毛上取色。', true); return; }
    confirmLids(next => setLidColor(next, selectedEye, color),
      `已取样${selectedEye === 0 ? '左眼' : '右眼'}眼皮，右侧将眨眼确认。`);
    return;
  }
  if (tool === 'stamp' && event.altKey) {
    donor = at; draw(); status('已取样。松开 Alt / Option 后涂抹需要修补的区域。');
    return;
  }
  if (tool === 'stamp' && !donor) { status('请按住 Alt / Option，在胸腹邻近完整毛纹处点击取样。'); return; }
  const before = doc;
  const maskBrush = tool === 'addMask' || tool === 'eraseMask';
  const next = maskBrush ? beginMaskStroke(doc, part) : { ...doc };
  let move: ((p: PixelPoint) => void) | undefined;
  let hint: string | undefined;
  let tail: boolean | undefined;
  let cloneSource: Raster | undefined;
  if (tool === 'anchor') {
    if (!input('show-anchors').checked) return;
    next.draft = duplicateManifest(doc.draft);
    const handle = editor.pickHandle(next.draft, at, input('precise-tail').checked);
    if (!handle) return;
    hint = handle.hint;
    tail = handle.tail;
    const offset = { x: handle.position.x - at.x, y: handle.position.y - at.y };
    move = p => handle.move(clampToArtboard({ x: p.x + offset.x, y: p.y + offset.y }));
  } else if (tool === 'stamp' || tool === 'blend') {
    cloneSource = doc.repaired ?? doc.layerReplacements?.torso ?? (layersFor === doc ? layers?.torso : undefined) ?? assembly(doc).layers.torso;
    next.repaired = copyRaster(cloneSource);
    view = 'torso';
  } else if (maskBrush) {
    view = 'masks';
  } else {
    next.source = copyRaster(doc.source);
    next.input = undefined;
    next.structured = false;
    next.repaired = undefined;
  }
  clearTimeout(previewTimer);
  revision++;
  doc = next;
  edit = { pointerId: event.pointerId, last: at, origin: at, before, move, hint, cloneSource, tail };
  toolHint();
  canvas.setPointerCapture(event.pointerId);
  if (!move) brush(at);
  draw();
}

function changeStroke(event: PointerEvent) {
  if (pan) {
    if (pan.pointerId !== event.pointerId) return;
    const to = editor.viewportCoordinates(event);
    editor.pan(pan.last, to);
    pan.last = to;
    queueDraw();
    return;
  }
  if (edit && edit.pointerId !== event.pointerId) return;
  const at = editor.coordinates(event);
  cursor = onArtboard(at) ? at : undefined;
  showLidSample(event);
  const handle = !edit && doc && cursor && tool === 'anchor' && view !== 'part' && !spaceHeld && input('show-anchors').checked
    ? editor.pickHandle(doc.draft, cursor, input('precise-tail').checked) : undefined;
  toolHint(handle?.hint);
  if (edit) {
    if (edit.move) {
      edit.move(at);
      if (edit.tail) previewTailDirty = true;
    }
    else if (cursor) {
      const last = edit.last ?? at;
      const distance = Math.hypot(last.x - at.x, last.y - at.y);
      const steps = Math.max(1, Math.ceil(distance / Math.max(.5, number('brush-size') * .16)));
      for (let i = 1; i <= steps; i++) brush({
        x: last.x + (at.x - last.x) * i / steps, y: last.y + (at.y - last.y) * i / steps,
      });
    }
    edit.last = cursor;
  }
  queueDraw();
}

let previewTailDirty = false;

function queueDraw() {
  if (!queued) {
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (previewTailDirty && doc) preview.adjustTail(doc.draft.id, doc.draft.tail);
      previewTailDirty = false;
      draw();
    });
  }
}

function finishStroke(event: PointerEvent) {
  if (pan?.pointerId === event.pointerId) {
    pan = undefined;
    refreshViewport(); draw();
    return;
  }
  if (edit?.pointerId !== event.pointerId) return;
  const before = edit.before;
  const moved = Boolean(edit.move);
  const tailMoved = edit.tail;
  edit = undefined;
  if (!doc) return;
  if (!alphaBounds(doc.source)) {
    setDocument(before, false);
    status('这笔清空了角色，已保留笔画前的图像。', true);
    return;
  }
  if (moved) finishAnchorMove(doc, before, tailMoved);
  history.capture(before);
  refresh(); draw(); schedule();
}

function changeViewport(factor?: number, pivot?: PixelPoint) {
  if (!doc || edit || pan) return;
  if (factor === undefined) editor.resetView();
  else editor.zoomBy(factor, pivot);
  cursor = undefined;
  showLidSample();
  refreshViewport(); draw();
}

async function exportLayer() {
  if (!doc || layersFor !== doc || !layers || busy || edit) return;
  try { status(`已导出 ${await saveLayerPng(doc.draft.id, coreLayer, layers[coreLayer])}`); }
  catch (error) { status(String(error), true); }
}

async function importLayer(file: File) {
  if (!doc || layersFor !== doc || !layers || busy || edit) return;
  const current = doc, key = coreLayer, expected = layers[key];
  try {
    const image = await decodeLayerPng(file, expected);
    if (doc !== current) return;
    const next = replaceLayer(current, key, image, expected);
    setDocument(next);
    if (coreLayer === key) { view = 'part'; refresh(); draw(); }
    status(`已替换${LAYER_NAMES[key]}，保留 ${image.width} × ${image.height} px 对齐。`);
  } catch (error) { if (doc === current) status(String(error), true); }
}

async function deliver(install: boolean) {
  if (!archive || !doc || archive.document !== doc || busy) return;
  const ready = archive;
  busy = true; refresh();
  try {
    if (install) {
      const result = await invoke<{ name: string }>('import_budingcat_zip', {
        archive: encodeBase64(ready.bytes), activate: true, replace: input('replace-existing').checked,
      });
      status(`「${result.name}」已入库并切换到桌面。`);
    } else {
      status(`已导出 ${await saveArchive(ready.skin, ready.bytes)}`);
    }
  } catch (error) {
    status(String(error), true);
  } finally {
    busy = false; refresh();
  }
}

const actions: Record<string, () => void> = {
  'zoom-in': () => changeViewport(Math.SQRT2),
  'zoom-out': () => changeViewport(Math.SQRT1_2),
  'zoom-reset': () => changeViewport(),
  'export-layer': () => void exportLayer(),
  'replace-layer': () => input('layer-file').click(),
  undo: () => { if (history.undoable && !busy && !edit) { setDocument(history.undo(doc), false); status('已撤销。'); } },
  redo: () => { if (history.redoable && !busy && !edit) { setDocument(history.redo(doc), false); status('已重做。'); } },
  'pick-file': () => input('source-file').click(),
  'editor-empty': () => input('source-file').click(),
  'help-toggle': () => showGuide(select('workshop-guide').hidden, !select('workshop-guide').hidden),
  'guide-close': () => showGuide(false, true),
  'always-on-top': () => {
    const top = button('always-on-top'), enabled = top.getAttribute('aria-pressed') !== 'true';
    top.disabled = true;
    void invoke('set_workshop_always_on_top', { enabled })
      .then(() => top.setAttribute('aria-pressed', String(enabled)))
      .catch(error => status(String(error), true)).finally(() => { top.disabled = false; });
  },
  'hand-tool': () => { if (doc) chooseTool('hand'); },
  'brush-smaller': () => changeBrush(-1),
  'brush-larger': () => changeBrush(1),
  'next-step': () => navigate(step + 1),
  'ui-mode': () => setMode(html.dataset.theme === 'dark' ? 'light' : 'dark'),
  'auto-split': () => {
    if (!doc) return;
    try {
      const masks = guessMasks(doc.source, doc.draft);
      if (doc.fallback.tail && !doc.masks.tail.some(Boolean)) masks.tail.fill(0);
      setDocument({ ...doc, masks, structured: false, split: true, repaired: undefined });
      view = 'masks'; chooseTool('anchor');
      status('已初拆前臂与尾巴，并用邻近毛纹补齐胸腹。');
    } catch (error) { status(String(error), true); }
  },
  'auto-background': () => { if (doc) replaceSource(removeBackground(doc.source, number('tolerance')), '已按画布边缘颜色去底。'); },
  'clean-islands': () => { if (doc) replaceSource(cleanIslands(doc.source), '已清除主体外的小孤岛。'); },
  defringe: () => { if (doc) replaceSource(defringe(doc.source), '已净化半透明边缘颜色。'); },
  'sample-lids': () => {
    confirmLids(next => {
      for (const eye of next.draft.eyes) eye.lidColor = hexColor(sampleFur(next.source, { x: eye.ellipse[0], y: eye.ellipse[1] - eye.ellipse[3] - 4 }));
    }, '已从两眼附近各采一处纯毛色，右侧将眨眼确认。');
  },
  'export-skin': () => void deliver(false),
  'activate-skin': () => void deliver(true),
};

root.addEventListener('click', event => {
  const target = (event.target as HTMLElement).closest('button');
  if (!target) return;
  if (target.dataset.step || target.dataset.jump) navigate(Number(target.dataset.step ?? target.dataset.jump));
  else if (target.dataset.tool) chooseTool(target.dataset.tool as Tool);
  else if (target.dataset.view) { view = target.dataset.view as ViewMode; showLidSample(); refresh(); draw(); }
  else if (target.hasAttribute('data-sample-lids')) actions['sample-lids']();
  else if (target.dataset.pickLid !== undefined) {
    selectedEye = target.dataset.pickLid === '0' ? 0 : 1;
    chooseTool('lid');
    status(`正在吸取${selectedEye === 0 ? '左眼' : '右眼'}眼皮毛色。`);
  } else if (target.dataset.previewZoom) {
    const pivot = { x: previewSurface.clientWidth / 2, y: previewSurface.clientHeight / 2 };
    const command = target.dataset.previewZoom;
    if (command === 'reset') previewViewport = defaultViewport();
    else {
      const scale = command === 'actual' ? 1 : previewViewport.scale * (command === 'in' ? 1.2 : 1 / 1.2);
      previewViewport = zoomViewport(previewViewport, scale, pivot, PREVIEW_MIN_ZOOM);
    }
    drawPreviewViewport();
  }
  else if (target.dataset.pose) {
    pose = target.dataset.pose as Pose; void preview.play(pose); refresh();
  } else if (target.dataset.removeExtra) {
    const key = target.dataset.removeExtra;
    mutateDraft(next => { next.extras = { ...next.extras }; delete next.extras[key]; });
  } else actions[target.id]?.();
});

const sliders: Record<string, (next: WorkshopDocument, value: number) => void> = {
  'shoulder-blend': (next, value) => { next.draft.arms.shoulderBlend = value; },
  'arm-width': (next, value) => { next.draft.arms.left.width = next.draft.arms.right.width = value / 100; },
  'lean-bias': (next, value) => { next.draft.arms.leanBias = value; },
  'wide-lean': (next, value) => { next.draft.arms.wideLeanBias = value; },
  'phones-y': (next, value) => { next.draft.head.headphonesY = value; },
};
root.addEventListener('input', event => {
  const item = event.target as HTMLInputElement;
  if (item.type !== 'range') return;
  if (item.id.startsWith('brush-')) { setOutput(item); queueDraw(); return; }
  setOutput(item);
  const slider = sliders[item.id];
  if (!slider || !doc) return;
  sliderStart ??= { id: item.id, document: doc };
  doc = { ...doc, draft: duplicateManifest(doc.draft) };
  slider(doc, Number(item.value));
  draw();
  schedule();
});
root.addEventListener('change', async event => {
  const item = event.target as HTMLInputElement;
  if (item.id === 'source-file') {
    const file = item.files?.[0]; item.value = ''; if (file) await open(file);
    return;
  }
  if (item.id === 'ui-style') { setStyle(item.value); return; }
  if (item.id === 'core-layer') { coreLayer = item.value as keyof RasterLayers; view = 'part'; refresh(); draw(); return; }
  if (item.id === 'part') { part = item.value as Part; if (view === 'part') coreLayer = part; refresh(); draw(); return; }
  if (item.id === 'layer-file') {
    const file = item.files?.[0]; item.value = ''; if (file) await importLayer(file);
    return;
  }
  if (item.id === 'show-anchors' || item.id === 'precise-tail' || item.id === 'dim-source') { refresh(); draw(); return; }
  if (item.dataset.lidColor !== undefined) {
    const eye = item.dataset.lidColor === '0' ? 0 : 1;
    confirmLids(next => setLidColor(next, eye, item.value), '已更新眼皮颜色，右侧将眨眼确认。');
    return;
  }
  if (!doc) return;
  if (item.id.startsWith('fit-')) {
    try {
      setDocument(reposition(doc, { scale: number('fit-scale') / 100, x: number('fit-x'), y: number('fit-y') }));
      status('已重新对齐图像，可继续校准。');
    } catch (error) { status(String(error), true); updateRanges(); }
  } else if (item.id === 'generic-paws' || item.id === 'generic-tail') {
    setDocument({ ...doc, structured: false, fallback: {
      ...doc.fallback, [item.id === 'generic-paws' ? 'paws' : 'tail']: item.checked,
    } });
  } else if (item.id === 'skin-id' || item.id === 'skin-name') {
    mutateDraft(next => {
      if (item.id === 'skin-id') next.draft.id = safeSkinId(item.value);
      else next.draft.name = [...item.value.trim()].slice(0, 40).join('') || '我的猫';
      item.value = item.id === 'skin-id' ? next.draft.id : next.draft.name;
    });
  } else if (sliders[item.id]) {
    if (sliderStart?.id === item.id) {
      history.capture(sliderStart.document);
      sliderStart = undefined;
      refresh();
    } else {
      mutateDraft(next => sliders[item.id](next, Number(item.value)));
    }
  } else if (item.dataset.extra && item.files?.[0]) {
    const key = item.dataset.extra, file = item.files[0], current = doc;
    item.value = '';
    try {
      const image = await extraFromFile(file);
      if (doc === current) setDocument({ ...current, extras: { ...current.extras, [key]: image } });
    } catch (error) { status(String(error), true); }
  }
});

function dropHint(show: boolean) {
  surface.classList.toggle('is-drop-target', show);
  select('drop-hint').hidden = !show;
}

root.addEventListener('dragover', event => {
  if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); dropHint(true); }
});
root.addEventListener('dragleave', event => {
  if (!(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) dropHint(false);
});
root.addEventListener('drop', event => {
  const file = event.dataTransfer?.files[0];
  dropHint(false);
  if (file) { event.preventDefault(); void open(file); }
});
function isTextField(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable ||
    !!target.closest('textarea, input:not([type]), input[type="text"], input[type="search"], input[type="number"], input[type="email"], input[type="url"], input[type="tel"], input[type="password"]'));
}
window.addEventListener('paste', event => {
  if (isTextField(event.target) || isTextField(document.activeElement)) return;
  const file = clipboardImage(event.clipboardData);
  if (file) { event.preventDefault(); void open(file, true); }
});
async function listenForNativeDrops() {
  try {
    const stop = await getCurrentWebview().onDragDropEvent(({ payload }) => {
      dropHint(payload.type === 'enter' || payload.type === 'over');
      if (payload.type !== 'drop' || !payload.paths.length || edit || pan) return;
      const dropAt = opened;
      void invoke<{ name: string; bytes: string; mime: string }>('read_workshop_drop')
        .then(({ name, bytes, mime }) => {
          if (opened === dropAt && !disposed) return open(new File([Uint8Array.from(decodeBase64(bytes))], name, { type: mime }));
        })
        .catch(error => { if (opened === dropAt && !disposed) status(String(error), true); });
    });
    if (disposed) stop();
    else unlistenDrag = stop;
  } catch (error) { if (!disposed) status(`未能启用系统拖放：${error}`, true); }
}

function drawPreviewViewport() {
  const { scale, offset } = previewViewport;
  previewCanvas.style.transform = `translate(${offset.x}px, ${offset.y}px) scale(${scale})`;
  select('preview-scale').textContent = `${Math.round(scale * 100)}%`;
}
function previewPoint(event: Pick<MouseEvent, 'clientX' | 'clientY'>): PixelPoint {
  const rect = previewSurface.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function zoomPreview(factor: number, at: PixelPoint) {
  previewViewport = zoomViewport(previewViewport, previewViewport.scale * factor, at, PREVIEW_MIN_ZOOM);
  drawPreviewViewport();
}
const previewPointers = new Map<number, PixelPoint>();
previewSurface.addEventListener('pointerdown', event => {
  if (event.button !== 0 || previewPointers.size >= 2) return;
  previewPointers.set(event.pointerId, previewPoint(event));
  previewSurface.setPointerCapture(event.pointerId);
  previewSurface.classList.add('grabbing');
});
previewSurface.addEventListener('pointermove', event => {
  const from = previewPointers.get(event.pointerId);
  if (!from) return;
  const to = previewPoint(event);
  if (previewPointers.size === 2) {
    const other = [...previewPointers.entries()].find(([id]) => id !== event.pointerId)![1];
    const previousDistance = Math.hypot(from.x - other.x, from.y - other.y);
    const nextDistance = Math.hypot(to.x - other.x, to.y - other.y);
    const start = { x: (from.x + other.x) / 2, y: (from.y + other.y) / 2 };
    const end = { x: (to.x + other.x) / 2, y: (to.y + other.y) / 2 };
    if (previousDistance > 0) previewViewport = zoomViewport(
      previewViewport, previewViewport.scale * nextDistance / previousDistance, start, PREVIEW_MIN_ZOOM,
    );
    previewViewport = panViewport(previewViewport, start, end);
  } else {
    previewViewport = panViewport(previewViewport, from, to);
  }
  previewPointers.set(event.pointerId, to);
  drawPreviewViewport();
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  previewSurface.addEventListener(type, event => {
    previewPointers.delete(event.pointerId);
    if (!previewPointers.size) previewSurface.classList.remove('grabbing');
  });
}
let previewPinch: number | undefined;
previewSurface.addEventListener('wheel', event => {
  event.preventDefault();
  if (previewPinch !== undefined) return;
  const nav = wheelNavigation(event, previewSurface.clientHeight);
  if (nav.zoom !== undefined) zoomPreview(nav.zoom, previewPoint(event));
  else {
    previewViewport = panViewport(previewViewport, { x: 0, y: 0 }, { x: nav.dx, y: nav.dy });
    drawPreviewViewport();
  }
}, { passive: false });
previewSurface.addEventListener('gesturestart', event => { event.preventDefault(); previewPinch = 1; });
previewSurface.addEventListener('gesturechange', event => {
  event.preventDefault();
  const gesture = event as MouseEvent & { scale: number };
  if (previewPinch !== undefined && gesture.scale > 0) {
    zoomPreview(gesture.scale / previewPinch, previewPoint(gesture));
    previewPinch = gesture.scale;
  }
});
previewSurface.addEventListener('gestureend', () => { previewPinch = undefined; });
previewSurface.addEventListener('keydown', event => {
  if (!event.metaKey && !event.ctrlKey || event.key !== '0') return;
  event.preventDefault();
  event.stopPropagation();
  previewViewport = defaultViewport();
  drawPreviewViewport();
});

canvas.addEventListener('pointerdown', startStroke);
canvas.addEventListener('pointermove', changeStroke);
canvas.addEventListener('pointerup', finishStroke);
canvas.addEventListener('pointercancel', finishStroke);
canvas.addEventListener('lostpointercapture', finishStroke);
canvas.addEventListener('pointerleave', () => {
  cursor = undefined; showLidSample(); toolHint();
  if (!edit) draw();
});
surface.addEventListener('wheel', event => {
  if (!doc) return;
  event.preventDefault();
  if (edit || pan || pinchScale !== undefined) return;
  const nav = wheelNavigation(event, surface.clientHeight);
  if ('zoom' in nav) changeViewport(nav.zoom, editor.viewportCoordinates(event));
  else {
    const rect = canvas.getBoundingClientRect();
    const from = editor.viewportCoordinates(event);
    const to = editor.viewportCoordinates({ clientX: event.clientX + nav.dx, clientY: event.clientY + nav.dy });
    if (rect.width && rect.height) editor.pan(from, to);
    cursor = undefined;
    showLidSample();
    refreshViewport(); queueDraw();
  }
}, { passive: false });
// WKWebView exposes the trackpad pinch as a native gesture event.
let pinchScale: number | undefined;
surface.addEventListener('gesturestart', event => {
  if (!doc) return;
  event.preventDefault();
  pinchScale = 1;
});
surface.addEventListener('gesturechange', event => {
  if (!doc) return;
  const gesture = event as MouseEvent & { scale: number };
  event.preventDefault();
  if (pinchScale !== undefined && gesture.scale > 0) {
    changeViewport(gesture.scale / pinchScale, editor.viewportCoordinates(gesture));
    pinchScale = gesture.scale;
  }
});
surface.addEventListener('gestureend', () => { pinchScale = undefined; });
canvas.addEventListener('auxclick', event => { if (event.button === 1) event.preventDefault(); });
function changeBrush(delta: number) {
  const field = input('brush-size');
  field.value = String(clamp(Number(field.value) + delta, Number(field.min), Number(field.max)));
  setOutput(field);
  draw();
}
function releaseSpace() {
  spaceHeld = false;
  if (pan?.temporary) {
    const id = pan.pointerId;
    pan = undefined;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  refreshViewport(); draw();
}
window.addEventListener('keyup', event => { if (event.code === 'Space' && spaceHeld) releaseSpace(); });
window.addEventListener('blur', releaseSpace);
window.addEventListener('keydown', event => {
  if (isTextField(event.target) || event.isComposing) return;
  const command = workshopShortcut(event);
  if (!command || (!doc && command !== 'undo' && command !== 'redo')) return;
  if (command === 'hand-temporary') {
    event.preventDefault();
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches('button, input, select')) active.blur();
    spaceHeld = true;
    showLidSample();
    refreshViewport(); draw();
    return;
  }
  event.preventDefault();
  if (!edit || command === 'brush-smaller' || command === 'brush-larger') actions[command]?.();
});
window.addEventListener('pagehide', () => {
  revision++; opened++; disposed = true;
  unlistenDrag?.(); unlistenSettings?.();
  clearTimeout(previewTimer);
  preview.dispose();
  editor.dispose();
  releaseWorkshopUrls();
  history.clear();
  doc = null;
  layers = layersFor = archive = sliderStart = edit = pan = undefined;
  for (const picker of root.querySelectorAll<HTMLInputElement>('input[type="file"]')) picker.value = '';
}, { once: true });

setStyle(preference('budingcat-workshop-style') ?? 'storybook', false);
setMode(preference('budingcat-workshop-mode') ?? 'light', false);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => updateModeButton());
if (native) {
  void invoke<WorkshopUiPreferences & { language?: string }>('get_settings').then(async settings => {
    syncUiPreferences(settings);
    await setActiveLocaleAsync(settings.language);
    applyDomTranslations();
  }).catch(() => {});
  void listen<WorkshopUiPreferences>('budingcat-settings', ({ payload }) => syncUiPreferences(payload))
    .then(stop => { if (disposed) stop(); else unlistenSettings = stop; });
  void listenForNativeDrops();
}
showGuide(!preference(guideKey));
refresh(); draw();
