import { DEFAULT_TAIL_KEY_IDS, type TailKeyMode } from './tailKeyTypes';
import type { CollarColorId } from './catNameTag';
import type { GamepadInputState } from './gamepadTypes';
import './theme.css';
import './agentBubble.css';
import { normalizeUiStyle, setAppTheme, type AppThemeMode, type UiStyle } from './appTheme';
import { isPaintedCat } from './budingSkinSource';
import { deskSkinRegistry, macbookIsSilver, normalizeDeskSkins, type DeskSkins, type PointerDevice } from './deskSkins';
import type { PadPoint } from './trackpad';
import {
  BudingCatEngine,
  type KeyboardOrientation,
} from './catEngine';
import { catAudio } from './audio';
import {
  AgentCompanionController,
  computeAgentBubbleAnchor,
  fitBudingAgentBubbles,
  type AgentCompanionEvent,
} from './agentCompanion';
import { applyPetInteraction, type PetInteractionEvent } from './petInteraction';
import { DEFAULT_BUILTIN_CATS, type CatSkinConfig } from './catSkins';
import {
  buildNameTagConfigForCat,
  isNameTagMaterial,
  sanitizeTagName,
  type CatNameTagMap,
  type NameTagMaterial,
} from './catNameTag';
import { isKeyboardLayoutId, normalizeKeyboardLayout, type KeyboardLayoutId } from './keyboardLayout';
import { onLocaleLoaded, setActiveLocale } from './i18n';
import {
  DEFAULT_OBS_EYE_ANCHOR,
  mapScreenCursorToAnchoredRel,
  normalizeObsEyeAnchor,
  obsEyeAnchorCoords,
  parseObsEyeAnchor,
  type ObsEyeAnchor,
} from './obsEyeAnchor';

type ObsHeadphoneMode = 'auto' | 'on' | 'off';
type LiveChromaColor = 'blue' | 'green' | 'magenta';

const CHROMA_HEX_MAP: Record<LiveChromaColor, string> = {
  blue: '#0047ff',
  green: '#00b140',
  magenta: '#ff00ff',
};

function parseChromaColor(raw: string | null | undefined): LiveChromaColor | null {
  const norm = raw?.trim().toLowerCase();
  if (norm === 'blue' || norm === 'green' || norm === 'magenta') {
    return norm;
  }
  return null;
}

interface ObsAppSettings {
  scale?: number;
  showKeyBubbles?: boolean;
  catBreed?: string;
  agentBubbleTheme?: AppThemeMode | 'ui';
  agentBubbleStyle?: UiStyle;
  agentBubbleFollowsUi?: boolean;
  uiStyle?: UiStyle;
  uiTheme?: AppThemeMode;
  handoverEnabled?: boolean;
  keyboardLayout?: KeyboardLayoutId;
  trackpadEnabled?: boolean;
  pointerDevice?: PointerDevice | '';
  whiteKeyboard?: boolean;
  deskSkins?: DeskSkins;
  keyboardOrientation?: KeyboardOrientation;
  tailKeyMode?: TailKeyMode;
  tailKeyIds?: string[];
  collarColor?: CollarColorId;
  catNameTags?: CatNameTagMap;
  headphoneMode?: ObsHeadphoneMode;
  tabletMode?: 'auto' | 'mouse' | 'tablet';
  gamepadMode?: 'auto' | 'off' | 'on';
  obsEyeAnchor?: ObsEyeAnchor;
  liveChromaColor?: LiveChromaColor;
  language?: string;
}

type InputEvent =
  | { kind: 'keyDown'; vk: number; scan: number; repeat: boolean }
  | { kind: 'keyUp'; vk: number; scan: number }
  | { kind: 'trackpad'; points: PadPoint[] }
  | { kind: 'mouseDown'; button: string; point?: PadPoint }
  | { kind: 'mouseUp'; button: string }
  | { kind: 'mouseWheel'; delta: number }
  | { kind: 'mouseMove'; x: number; y: number; nx: number; ny: number }
  | { kind: 'privacyTyping' };

interface ObsStateSnapshot {
  settings?: ObsAppSettings;
  resolvedLocale?: string;
  deskSkinManifests?: unknown[];
  cats?: CatSkinConfig[];
  privacy?: boolean;
  gameActive?: boolean;
  tabletActive?: boolean;
  gamepadActive?: boolean;
}

const canvas = document.getElementById('obs-canvas') as HTMLCanvasElement;
const liveToolbarEl = document.getElementById('live-toolbar') as HTMLDivElement | null;
const liveCloseBtnEl = document.getElementById('live-close-btn') as HTMLButtonElement | null;
const liveSwatchButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('#live-toolbar [data-chroma]'),
);
const agentBubbleEl = document.getElementById('agent-bubble') as HTMLDivElement | null;
const engine = new BudingCatEngine(canvas);

let lastPadPoints: readonly PadPoint[] = [];
let privacyActive = false;
let gameActive = false;
let gpuEcoActive = false;
let tabletActive = false;
let gamepadActive = false;

function syncObsAgentBubbleLayout(): void {
  if (!agentBubbleEl) return;
  setAppTheme(agentBubbleEl, currentSettings.agentBubbleTheme === 'ui' ? currentSettings.uiTheme : currentSettings.agentBubbleTheme);
  agentBubbleEl.dataset.bubbleStyle = normalizeUiStyle(currentSettings.agentBubbleFollowsUi ? currentSettings.uiStyle : currentSettings.agentBubbleStyle);
  const peek = engine.getPeekEdge();
  agentBubbleEl.dataset.peek = peek;
  const stageH = Math.max(1, window.innerHeight);
  const breedId = overrideBreed || currentSettings.catBreed || 'buding';
  const activeCat =
    catList.find((c) => c.id === breedId) ??
    catList[0];
  const headphonesOn = computeObsHeadphonesOn();
  const anchor = computeAgentBubbleAnchor({
    stageHeight: stageH,
    peekEdge: peek,
    keyboardLayout: overrideLayout || normalizeKeyboardLayout(currentSettings.keyboardLayout),
    headphonesOn,
    catBreed: breedId,
    illustratedHeadTopPx: engine.getIllustratedHeadTopPx(headphonesOn),
  });
  const buding = isPaintedCat(breedId) || Boolean(activeCat?.skinPack || activeCat?.image);
  agentBubbleEl.classList.toggle('buding-bubbles', buding);
  if (buding) {
    fitBudingAgentBubbles(agentBubbleEl, anchor, stageH);
    return;
  }
  const visible =
    !agentBubbleEl.classList.contains('hidden') && obsAgentCompanion.getActiveSessionCount() > 0;
  const stackH = visible ? agentBubbleEl.offsetHeight : 0;
  const maxSafeBottom = Math.max(0, Math.floor(stageH - stackH - 6));
  const finalBottom = visible
    ? Math.min(anchor.desiredBottomPx, maxSafeBottom)
    : anchor.desiredBottomPx;
  agentBubbleEl.style.setProperty('--agent-bubble-bottom', `${finalBottom}px`);
}

const obsAgentCompanion = new AgentCompanionController({
  bubbleEl: agentBubbleEl,
  getTarget: () => (engine),
  allowSound: () => false,
  onLayoutChange: () => requestAnimationFrame(syncObsAgentBubbleLayout),
});
window.addEventListener('resize', () => requestAnimationFrame(syncObsAgentBubbleLayout));
engine.onHandoverChange = () => requestAnimationFrame(syncObsAgentBubbleLayout);
canvas.addEventListener('pointerdown', () => engine.finishHandover());

// Mute audio inside OBS Browser Source and Live Companion Capture Window so sounds never double-play on stream
catAudio.setEnabled(false);
catAudio.setTypingSoundEnabled(false);

// Optional query overrides for streamers (e.g. /obs?collar=red&scale=1.15&bubbles=0&breed=buding&layout=108&orient=viewer&bg=blue&anchor=bottom-left)
const params = new URLSearchParams(window.location.search);
const isLiveMode = params.get('live') === '1' || params.get('live') === 'true';
const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const overrideEyeAnchor: ObsEyeAnchor | null =
  parseObsEyeAnchor(params.get('anchor')) ??
  parseObsEyeAnchor(params.get('pos')) ??
  parseObsEyeAnchor(params.get('eyeAnchor'));
const overrideBg = parseChromaColor(params.get('bg'));
const overrideBreed = params.get('breed')?.trim() || null;
const overrideCollarRaw = params.get('collar')?.trim().toLowerCase() || null;
const overrideCollar: CollarColorId | null =
  overrideCollarRaw === 'none' ||
  overrideCollarRaw === 'red' ||
  overrideCollarRaw === 'blue' ||
  overrideCollarRaw === 'pink' ||
  overrideCollarRaw === 'green'
    ? overrideCollarRaw
    : null;
const overrideNameTagRaw = params.get('nametag');
const overrideNameTag: string | null =
  overrideNameTagRaw !== null ? sanitizeTagName(overrideNameTagRaw) : null;
const overrideLang: string | null = params.get('lang')?.trim() || null;
const overrideTagMatRaw = params.get('tagmat')?.trim().toLowerCase() || null;
const overrideTagMat: NameTagMaterial | null = isNameTagMaterial(overrideTagMatRaw)
  ? overrideTagMatRaw
  : null;
const overrideHeadphoneRaw = params.get('headphones')?.trim().toLowerCase() || null;
const overrideHeadphones: ObsHeadphoneMode | null =
  overrideHeadphoneRaw === 'auto' || overrideHeadphoneRaw === 'on' || overrideHeadphoneRaw === 'off'
    ? overrideHeadphoneRaw
    : null;
const overrideTabletRaw = params.get('tablet')?.trim().toLowerCase() || null;
const overrideTablet: 'auto' | 'mouse' | 'tablet' | null =
  overrideTabletRaw === 'auto' || overrideTabletRaw === 'mouse' || overrideTabletRaw === 'tablet'
    ? overrideTabletRaw
    : null;
const overrideGamepadRaw = params.get('gamepad')?.trim().toLowerCase() || null;
const overrideGamepad: 'auto' | 'off' | 'on' | null =
  overrideGamepadRaw === 'auto' || overrideGamepadRaw === 'off' || overrideGamepadRaw === 'on'
    ? overrideGamepadRaw
    : null;
const overrideLayoutRaw = params.get('layout');
const overrideLayout: KeyboardLayoutId | null = isKeyboardLayoutId(overrideLayoutRaw)
  ? overrideLayoutRaw
  : null;
const overrideOrient = params.get('orient') === 'viewer' ? 'viewer' : params.get('orient') === 'cat' ? 'cat' : null;
const overrideBubbles = params.has('bubbles') ? params.get('bubbles') !== '0' && params.get('bubbles') !== 'false' : null;
const rawScaleParam = params.get('scale');
const overrideScale =
  rawScaleParam !== null && Number.isFinite(Number(rawScaleParam))
    ? Math.max(0.2, Math.min(2.0, Number(rawScaleParam)))
    : null;

let activeChromaColor: LiveChromaColor = overrideBg ?? 'blue';
let hasLocalChromaOverride = overrideBg !== null;
let fullSettings: Record<string, unknown> | null = null;
let settingsPatchSeq = 0;

let tauriInvokeFn: (<T>(cmd: string, args?: Record<string, unknown>) => Promise<T>) | null = null;
let tauriCloseFallbackFn: (() => Promise<void>) | null = null;
let resolveTauriInit!: () => void;
const tauriInitPromise = new Promise<void>((resolve) => {
  resolveTauriInit = resolve;
});

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];
let resolvedObsLocale: string | null = null;
let currentSettings: ObsAppSettings = {
  scale: 1,
  showKeyBubbles: true,
  catBreed: 'buding',
  keyboardLayout: '65',
  keyboardOrientation: 'cat',
  collarColor: 'none',
  catNameTags: {},
  headphoneMode: 'off',
  tabletMode: 'auto',
  obsEyeAnchor: DEFAULT_OBS_EYE_ANCHOR,
  liveChromaColor: 'blue',
  language: 'auto',
};

let lastObsMouseNX: number | null = null;
let lastObsMouseNY: number | null = null;

function resolveActiveObsEyeAnchor(): ObsEyeAnchor {
  return overrideEyeAnchor ?? normalizeObsEyeAnchor(currentSettings.obsEyeAnchor);
}

function getActiveChromaHex(): string | null {
  if (isLiveMode) {
    return CHROMA_HEX_MAP[activeChromaColor];
  }
  if (overrideBg) {
    return CHROMA_HEX_MAP[overrideBg];
  }
  return null;
}

function syncChromaAppearance(): void {
  const chromaHex = getActiveChromaHex();
  const pageBg = chromaHex ?? 'transparent';
  document.documentElement.style.background = pageBg;
  document.body.style.background = pageBg;

  engine.setChromaKeyBg(chromaHex);

  if (isLiveMode) {
    for (const btn of liveSwatchButtons) {
      const isActive = btn.dataset.chroma === activeChromaColor;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }
}

async function persistLiveChromaColor(nextColor: LiveChromaColor): Promise<void> {
  if (!isLiveMode || !isTauriRuntime) return;
  const seq = ++settingsPatchSeq;
  await tauriInitPromise;
  if (!tauriInvokeFn) return;
  try {
    let base = fullSettings;
    if (!base) {
      base = await tauriInvokeFn<Record<string, unknown>>('get_settings');
      fullSettings = { ...base };
    }
    const patchPayload = { ...base, liveChromaColor: nextColor };
    const updated = await tauriInvokeFn<ObsAppSettings & Record<string, unknown>>('update_settings', {
      patch: patchPayload,
    });
    if (seq !== settingsPatchSeq) return;
    if (updated && typeof updated === 'object') {
      fullSettings = { ...updated };
      currentSettings = { ...currentSettings, ...updated };
      const persistedColor = parseChromaColor(updated.liveChromaColor);
      if (persistedColor) {
        activeChromaColor = persistedColor;
      }
      applyState();
    }
  } catch (err) {
    console.warn('[BudingCat Live] Failed to persist chroma color:', err);
  }
}

function setupLiveModeUI(): void {
  if (!isLiveMode) return;
  document.title = 'BudingCat Live';
  document.body.classList.add('live-mode');
  liveToolbarEl?.classList.remove('hidden');

  window.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
  });

  for (const btn of liveSwatchButtons) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const nextColor = parseChromaColor(btn.dataset.chroma);
      if (!nextColor) return;
      activeChromaColor = nextColor;
      hasLocalChromaOverride = true;
      currentSettings = { ...currentSettings, liveChromaColor: nextColor };
      syncChromaAppearance();
      btn.blur();
      if (isTauriRuntime) {
        void persistLiveChromaColor(nextColor);
      }
    });
  }

  liveCloseBtnEl?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    liveCloseBtnEl.blur();
    if (isTauriRuntime) {
      const doClose = () => {
        if (tauriInvokeFn) {
          void tauriInvokeFn('close_live_capture_window').catch(() => {
            void tauriCloseFallbackFn?.().catch(() => {});
          });
        } else {
          void tauriCloseFallbackFn?.().catch(() => {});
        }
      };
      if (tauriInvokeFn) {
        doClose();
      } else {
        void tauriInitPromise.then(doClose);
      }
    } else {
      window.close();
    }
  });
}

function computeObsHeadphonesOn(): boolean {
  const hm: ObsHeadphoneMode =
    overrideHeadphones ||
    (currentSettings.headphoneMode === 'auto' || currentSettings.headphoneMode === 'on'
      ? currentSettings.headphoneMode
      : 'off');
  if (hm === 'on') return true;
  if (hm === 'off') return false;
  return gameActive || gamepadActive;
}

function computeObsTabletOn(): boolean {
  if (!overrideTablet && currentSettings.pointerDevice && currentSettings.pointerDevice !== 'tablet') return false;
  const tm =
    overrideTablet ||
    (currentSettings.tabletMode === 'mouse' || currentSettings.tabletMode === 'tablet'
      ? currentSettings.tabletMode
      : 'auto');
  if (tm === 'tablet') return true;
  if (tm === 'mouse') return false;
  return tabletActive;
}

function computeObsGamepadOn(): boolean {
  const gm =
    overrideGamepad ||
    (currentSettings.gamepadMode === 'off' || currentSettings.gamepadMode === 'on'
      ? currentSettings.gamepadMode
      : 'auto');
  if (gm === 'on') return true;
  if (gm === 'off') return false;
  return gamepadActive;
}

function applyState(): void {
  setAppTheme(document.documentElement, currentSettings.uiTheme);
  document.documentElement.dataset.uiStyle = normalizeUiStyle(currentSettings.uiStyle);
  const breedId = overrideBreed || currentSettings.catBreed || 'buding';
  const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
  const layout: KeyboardLayoutId =
    overrideLayout || normalizeKeyboardLayout(currentSettings.keyboardLayout);
  const orient: KeyboardOrientation =
    overrideOrient || (currentSettings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat');
  const showBubbles =
    overrideBubbles !== null ? overrideBubbles : currentSettings.showKeyBubbles !== false;
  const collar: CollarColorId =
    overrideCollar ||
    (currentSettings.collarColor === 'red' ||
    currentSettings.collarColor === 'blue' ||
    currentSettings.collarColor === 'pink' ||
    currentSettings.collarColor === 'green'
      ? currentSettings.collarColor
      : 'none');
  const resolvedTagCollar: CollarColorId =
    overrideNameTag && overrideCollar === null && collar === 'none' ? 'red' : collar;
  const tagLocale =
    overrideLang ||
    (currentSettings.language && currentSettings.language !== 'auto'
      ? currentSettings.language
      : resolvedObsLocale);
  setActiveLocale(overrideLang || currentSettings.language, resolvedObsLocale);
  engine.syncPrivacyLabel();
  const nameTagCfg = buildNameTagConfigForCat({
    catId: activeCat?.id ?? breedId,
    customCatName: activeCat?.name,
    builtin: activeCat?.builtin !== false,
    collarColor: resolvedTagCollar,
    catNameTags: currentSettings.catNameTags,
    overrideName: overrideNameTag,
    overrideMaterial: overrideTagMat,
    locale: tagLocale,
  });

  syncChromaAppearance();
  engine.showKeyBubbles = showBubbles;
  engine.setCatAppearance(activeCat?.id ?? 'buding', activeCat, currentSettings.handoverEnabled !== false);

  engine.setHeadphones(computeObsHeadphonesOn());
  engine.setNameTag(nameTagCfg);
  engine.setTabletActive(computeObsTabletOn());
  engine.setGamepadActive(computeObsGamepadOn());
  if (!currentSettings.trackpadEnabled) lastPadPoints = [];
  engine.setTrackpad(currentSettings.trackpadEnabled === true);
  engine.onTrackpad(lastPadPoints);
  engine.setDeskSkins(normalizeDeskSkins(currentSettings.deskSkins));
  engine.setKeyboardConfig(layout, orient, macbookIsSilver(currentSettings.deskSkins, currentSettings.whiteKeyboard));
  engine.setTailKeyConfig(currentSettings.tailKeyMode ?? 'smart', currentSettings.tailKeyIds ?? DEFAULT_TAIL_KEY_IDS);
  engine.setRenderScale(overrideScale ?? 1.0);
  engine.setGameActive(gameActive || gpuEcoActive);
  const anchorCoords = obsEyeAnchorCoords(resolveActiveObsEyeAnchor());
  engine.setEyeGazeMode('screen');
  engine.setScreenGazeAnchor(anchorCoords);
  if (lastObsMouseNX !== null && lastObsMouseNY !== null) {
    const anchoredRel = mapScreenCursorToAnchoredRel(lastObsMouseNX, lastObsMouseNY, anchorCoords);
    engine.onWindowCursor(anchoredRel.relX, anchoredRel.relY, false);
  }
  requestAnimationFrame(syncObsAgentBubbleLayout);
}

function handleInput(p: InputEvent): void {
  switch (p.kind) {
    case 'keyDown':
      obsAgentCompanion.notifyRealUserInput();
      engine.onKeyDown(p.vk, p.repeat);
      break;
    case 'keyUp':
      engine.onKeyUp(p.vk);
      break;
    case 'mouseMove': {
      lastObsMouseNX = p.nx;
      lastObsMouseNY = p.ny;
      const anchoredRel = mapScreenCursorToAnchoredRel(
        p.nx,
        p.ny,
        obsEyeAnchorCoords(resolveActiveObsEyeAnchor()),
      );
      engine.onGlobalMouseMove(p.nx, p.ny);
      engine.onWindowCursor(anchoredRel.relX, anchoredRel.relY, false);
      break;
    }
    case 'trackpad':
      lastPadPoints = p.points;
      engine.onTrackpad(p.points);
      break;
    case 'mouseDown':
      engine.onMouseDown(p.button, p.point);
      break;
    case 'mouseUp':
      engine.onMouseUp(p.button);
      break;
    case 'mouseWheel':
      engine.onMouseWheel(p.delta);
      break;
    case 'privacyTyping':
      engine.onPrivacyTyping();
      break;
  }
}

async function connectTauriLive(): Promise<void> {
  try {
    const [{ invoke }, { listen }, { getCurrentWindow }] = await Promise.all([
      import('@tauri-apps/api/core'),
      import('@tauri-apps/api/event'),
      import('@tauri-apps/api/window'),
    ]);

    const currentWin = getCurrentWindow();
    tauriInvokeFn = invoke;
    tauriCloseFallbackFn = () => currentWin.close();

    window.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest('button, .live-swatch, #live-close-btn')) return;
      ev.preventDefault();
      void currentWin.startDragging().catch(() => {});
    });

    const [
      loadedSettings,
      loadedCats,
      loadedGameActive,
      loadedTabletActive,
      loadedGamepadActive,
      loadedResolvedLocale,
    ] = await Promise.all([
      invoke<ObsAppSettings & Record<string, unknown>>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<boolean>('get_game_active').catch(() => false),
      invoke<boolean>('get_tablet_active').catch(() => false),
      invoke<boolean>('get_gamepad_active').catch(() => false),
      invoke<string>('get_resolved_locale').catch(() => null),
    ]);

    deskSkinRegistry.setExternal(await invoke<unknown[]>('get_desk_skin_manifests').catch(() => []));
    if (typeof loadedResolvedLocale === 'string' && loadedResolvedLocale.trim()) {
      resolvedObsLocale = loadedResolvedLocale.trim();
    }

    if (loadedSettings && typeof loadedSettings === 'object') {
      fullSettings = { ...loadedSettings };
      currentSettings = { ...currentSettings, ...loadedSettings };
      if (settingsPatchSeq === 0 && !overrideBg) {
        const savedColor = parseChromaColor(loadedSettings.liveChromaColor);
        if (savedColor) {
          activeChromaColor = savedColor;
        }
      }
    }
    if (Array.isArray(loadedCats) && loadedCats.length > 0) {
      catList = loadedCats;
    }
    gameActive = Boolean(loadedGameActive);
    tabletActive = Boolean(loadedTabletActive);
    gamepadActive = Boolean(loadedGamepadActive);
    resolveTauriInit();
    applyState();

    await Promise.all([
      listen<InputEvent>('budingcat-input', (ev) => {
        if (ev.payload) handleInput(ev.payload);
      }),
      listen<ObsAppSettings & Record<string, unknown>>('budingcat-settings', (ev) => {
        if (!ev.payload || typeof ev.payload !== 'object') return;
        fullSettings = { ...ev.payload };
        currentSettings = { ...currentSettings, ...ev.payload };
        if (!overrideBg) {
          const nextColor = parseChromaColor(ev.payload.liveChromaColor);
          if (nextColor) {
            activeChromaColor = nextColor;
          }
        }
        applyState();
      }),
      listen<CatSkinConfig[]>('budingcats', (ev) => {
        if (Array.isArray(ev.payload) && ev.payload.length > 0) {
          catList = ev.payload;
          applyState();
        }
      }),
      listen<boolean>('budingcat-privacy', (ev) => {
        privacyActive = Boolean(ev.payload);
        engine.setPrivacyMode(privacyActive);
        obsAgentCompanion.setPrivacyMode(privacyActive);
      }),
      listen<boolean | { active?: boolean; gpuEco?: boolean }>('budingcat-game-active', (ev) => {
        const parsed = ev.payload;
        gameActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
        gpuEcoActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.gpuEco) || gameActive;
        applyState();
      }),
      listen<boolean | { active?: boolean }>('budingcat-tablet-active', (ev) => {
        const parsed = ev.payload;
        tabletActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
        applyState();
      }),
      listen<GamepadInputState>('budingcat-gamepad', (ev) => {
        const p = ev.payload;
        if (!p) return;
        const prev = gamepadActive;
        gamepadActive = Boolean(p.active);
        if (gamepadActive !== prev) applyState();
        const breedId = overrideBreed || currentSettings.catBreed || 'buding';
        const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
        if (computeObsGamepadOn()) {
          engine.onGamepadState(p);
        }
      }),
      listen<AgentCompanionEvent>('budingcat-agent-event', (ev) => {
        if (ev.payload) obsAgentCompanion.handleEvent(ev.payload);
      }),
      listen<PetInteractionEvent>('budingcat-pet-interaction', (ev) => {
        if (!ev.payload || privacyActive) return;
        applyPetInteraction(
          engine,
          ev.payload,
        );
      }),
    ]);
  } catch (err) {
    resolveTauriInit();
    console.warn('[BudingCat Live] Failed to attach Tauri IPC:', err);
  }
}

function connectStream(): void {
  if (typeof EventSource === 'undefined') return;
  const obsToken =
    document
      .querySelector<HTMLMetaElement>('meta[name="budingcat-obs-token"]')
      ?.content?.trim() ?? '';
  const eventsUrl = obsToken
    ? `/obs/events?token=${encodeURIComponent(obsToken)}`
    : '/obs/events';
  let es: EventSource;
  try {
    es = new EventSource(eventsUrl);
  } catch {
    return;
  }

  let reloadScheduled = false;
  es.addEventListener('error', () => {
    // In standalone browser preview (?live=1 without OBS HTTP backend), close quietly on fatal error
    if (isLiveMode && es.readyState === EventSource.CLOSED) {
      es.close();
      return;
    }
    // When BudingCat restarts the OBS server with a fresh per-session token, EventSource transitions
    // to CLOSED on HTTP 403. Gently reload once so OBS Browser Source fetches the new token automatically.
    if (!isLiveMode && es.readyState === EventSource.CLOSED && !reloadScheduled) {
      reloadScheduled = true;
      const now = Date.now();
      let lastReload = 0;
      try {
        lastReload = Number(sessionStorage.getItem('budingcat_obs_token_reload') || '0');
      } catch {}
      const delayMs = now - lastReload < 5000 ? 5000 : 1500;
      window.setTimeout(() => {
        try {
          sessionStorage.setItem('budingcat_obs_token_reload', String(Date.now()));
        } catch {}
        window.location.reload();
      }, delayMs);
    }
  });

  es.addEventListener('state', (ev) => {
    try {
      const snap = JSON.parse((ev as MessageEvent).data) as ObsStateSnapshot;
      if (snap.deskSkinManifests) deskSkinRegistry.setExternal(snap.deskSkinManifests);
      if (Array.isArray(snap.cats) && snap.cats.length > 0) {
        catList = snap.cats;
      }
      if (typeof snap.resolvedLocale === 'string' && snap.resolvedLocale.trim()) {
        resolvedObsLocale = snap.resolvedLocale.trim();
      }
      if (snap.settings) {
        currentSettings = { ...currentSettings, ...snap.settings };
        if (isLiveMode && !hasLocalChromaOverride) {
          const savedColor = parseChromaColor(snap.settings.liveChromaColor);
          if (savedColor) activeChromaColor = savedColor;
        }
      }
      if (typeof snap.privacy === 'boolean') {
        privacyActive = snap.privacy;
      }
      if (typeof snap.gameActive === 'boolean') {
        gameActive = snap.gameActive;
      }
      if (typeof snap.tabletActive === 'boolean') {
        tabletActive = snap.tabletActive;
      }
      if (typeof snap.gamepadActive === 'boolean') {
        gamepadActive = snap.gamepadActive;
      }
      applyState();
      if (typeof snap.privacy === 'boolean') {
        engine.setPrivacyMode(privacyActive);
        obsAgentCompanion.setPrivacyMode(privacyActive);
      }
    } catch {}
  });

  es.addEventListener('settings', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as ObsAppSettings;
      currentSettings = { ...currentSettings, ...next };
      if (isLiveMode && !hasLocalChromaOverride) {
        const savedColor = parseChromaColor(next.liveChromaColor);
        if (savedColor) activeChromaColor = savedColor;
      }
      applyState();
    } catch {}
  });

  es.addEventListener('cats', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as CatSkinConfig[];
      if (Array.isArray(next) && next.length > 0) {
        catList = next;
        applyState();
      }
    } catch {}
  });

  es.addEventListener('privacy', (ev) => {
    try {
      const active = JSON.parse((ev as MessageEvent).data) === true;
      privacyActive = active;
      engine.setPrivacyMode(active);
      obsAgentCompanion.setPrivacyMode(active);
    } catch {}
  });

  es.addEventListener('agentEvent', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as AgentCompanionEvent;
      obsAgentCompanion.handleEvent(payload);
    } catch {}
  });

  es.addEventListener('petInteraction', (ev) => {
    try {
      if (privacyActive) return;
      const payload = JSON.parse((ev as MessageEvent).data) as PetInteractionEvent;
      applyPetInteraction(
        engine,
        payload,
      );
    } catch {}
  });

  es.addEventListener('gameActive', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as boolean | { active?: boolean; gpuEco?: boolean };
      gameActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
      gpuEcoActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.gpuEco) || gameActive;
      applyState();
    } catch {}
  });

  es.addEventListener('tabletActive', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as boolean | { active?: boolean };
      tabletActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
      applyState();
    } catch {}
  });

  es.addEventListener('gamepad', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as GamepadInputState;
      const prev = gamepadActive;
      gamepadActive = Boolean(parsed?.active);
      if (gamepadActive !== prev) applyState();
      const breedId = overrideBreed || currentSettings.catBreed || 'buding';
      const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
      if (computeObsGamepadOn()) {
        engine.onGamepadState(parsed);
      }
    } catch {}
  });

  es.addEventListener('input', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as InputEvent;
      handleInput(payload);
    } catch {}
  });
}

onLocaleLoaded(() => {
  engine.syncPrivacyLabel();
});

setupLiveModeUI();
applyState();
engine.start();

if (isLiveMode && isTauriRuntime) {
  void connectTauriLive();
} else {
  resolveTauriInit();
  connectStream();
}
