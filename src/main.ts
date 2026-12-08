import type { CollarColorId } from './catNameTag';
import { deskSkinRegistry, macbookIsSilver, normalizeDeskSkins, type DeskSkins, type PointerDevice } from './deskSkins';
import './pet.css';
import './agentBubble.css';
import { normalizeUiStyle, setAppTheme, type AppThemeMode, type UiStyle } from './appTheme';
import type { PadPoint } from './trackpad';
import { syncDeskOptions } from './deskOptions';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  DEFAULT_TAIL_KEY_IDS,
  type KeyboardOrientation,
  type TailKeyMode,
} from './tailKeyTypes';
import type { BudingCatEngine, PeekEdge } from './catEngine';
import { catAudio } from './audio';
import {
  AgentCompanionController,
  computeAgentBubbleAnchor,
  fitBudingAgentBubbles,
  setBubbleStyle,
  type AgentCompanionEvent,
} from './agentCompanion';
import { applyPetInteraction, type PetInteractionEvent } from './petInteraction';
import { DEFAULT_BUILTIN_CATS, type CatSkinConfig } from './catSkins';
import { isPaintedCat } from './budingSkinSource';
import {
  buildNameTagConfigForCat,
  isNameTagMaterial,
  resolveCatNameTagEntry,
  sanitizeTagName,
  type CatNameTagEntry,
  type CatNameTagMap,
} from './catNameTag';
import {
  getKeyboardLayout,
  isKeyboardLayoutId,
  normalizeKeyboardLayout,
  resolveKeyByVk,
  type KeyboardLayoutDef,
  type KeyboardLayoutId,
  type KeySpec,
} from './keyboardLayout';
import { TREAT_FLAVORS, type TreatFlavor, type TreatStatusSnapshot } from './treatTypes';
import {
  applyDomTranslations,
  isMacPlatform,
  isWindowsPlatform,
  localizeBreedName,
  normalizeLanguageSetting,
  onLocaleLoaded,
  setActiveLocale,
  setActiveLocaleAsync,
  t,
} from './i18n';

type HeadphoneMode = 'auto' | 'on' | 'off';

interface AppSettings {
  x: number | null;
  y: number | null;
  scale: number;
  opacity?: number;
  alwaysOnTop: boolean;
  yieldOnFullscreen?: boolean;
  clickThroughLocked: boolean;
  showKeyBubbles: boolean;
  soundEnabled: boolean;
  idlePurrEnabled?: boolean;
  typingSoundEnabled?: boolean;
  soundVolume?: number;
  soundMuted?: boolean;
  expressionHotkeys?: boolean;
  pauseHotkey?: string;
  autostart: boolean;
  autostartAdmin?: boolean;
  catBreed: string;
  mcpEnabled: boolean;
  mcpPort: number;
  keyboardLayout: KeyboardLayoutId;
  trackpadEnabled?: boolean;
  pointerDevice?: PointerDevice | '';
  whiteKeyboard?: boolean;
  deskSkins?: DeskSkins;
  keyboardOrientation: KeyboardOrientation;
  privacyPasswordGuard: boolean;
  tailKeyMode: TailKeyMode;
  tailKeyIds: string[];
  obsEnabled?: boolean;
  obsPort?: number;
  obsHidePet?: boolean;
  obsEyeAnchor?: string;
  liveCaptureEnabled?: boolean;
  liveChromaColor?: 'blue' | 'green' | 'magenta';
  liveHidePet?: boolean;
  collarColor?: CollarColorId;
  catNameTags?: CatNameTagMap;
  headphoneMode?: HeadphoneMode;
  tabletMode?: 'auto' | 'mouse' | 'tablet';
  gamepadMode?: 'auto' | 'off' | 'on';
  eyeGazeMode?: 'screen' | 'window';
  hoverFadeMode?: 'off' | 'ctrl' | 'locked';
  uiTheme?: AppThemeMode;
  agentBubbleTheme?: AppThemeMode | 'ui';
  agentBubbleStyle?: UiStyle;
  agentBubbleFollowsUi?: boolean;
  uiStyle?: UiStyle;
  handoverEnabled?: boolean;
  fpsCap?: number;
  language?: string;
  treatFlavor?: TreatFlavor;
  treatFedCount?: number;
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

interface WindowCursorInfo {
  relX: number;
  relY: number;
  insideWindow: boolean;
  overCat: boolean;
  altOverride?: boolean;
  hoverFade?: boolean;
}

interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  assetName: string | null;
  downloadUrl: string | null;
  assetSize: number | null;
  notesSummary: string;
}

interface UpdateProgressEvent {
  stage: string;
  message: string;
  info: UpdateInfo | null;
}

const DISMISSED_UPDATE_STORAGE_KEY = 'budingcat_dismissed_update_version';

function loadDismissedVersion(): string | null {
  try {
    const saved = window.localStorage.getItem(DISMISSED_UPDATE_STORAGE_KEY);
    return saved && saved.trim() ? saved.trim() : null;
  } catch {
    return null;
  }
}

function saveDismissedVersion(version: string): void {
  try {
    window.localStorage.setItem(DISMISSED_UPDATE_STORAGE_KEY, version);
  } catch {
    // Ignore storage quota/sandbox errors
  }
}

let appVersion = '5.1.5';
let latestUpdateInfo: UpdateInfo | null = null;
let updateBusy = false;
let dismissedVersion: string | null = loadDismissedVersion();
let currentToastKind: 'update' | 'admin' | 'transient' | null = null;
let toastAutoHideTimer: number | null = null;
const ADMIN_HINT_DISMISSED_KEY = 'budingcat_admin_game_hint_dismissed';
let adminHintShownThisSession = false;
let sliderDragging = false;
let opacitySliderDragging = false;
let volumeSliderDragging = false;
let altOverride = false;
const HOVER_FADE_TARGET_OPACITY = 0.14;
const HOVER_FADE_RESTORE_DELAY_MS = 160;
let hoverFadeBackendActive = false;
let hoverFadeVisualActive = false;
let hoverFadeRestoreTimer: number | null = null;
let previewOpacityOverride: number | null = null;
let opacityPreviewDragTimer: number | null = null;
let displaySleeping = false;
let lastKnownLockState: boolean | null = null;
let syncWin7OverlayFn: ((focusMenu?: boolean) => void) | null = null;
let tailPickerOpen = false;
let tailPickerLoading = false;
let tailPickerSaving = false;
let tailPickerSelection = new Set<string>();
let tailPickerStatusOverride: string | null = null;
let resolvedBackendLocale: string | null = null;
const ARROW_KEY_IDS = new Set(['up', 'down', 'left', 'right']);

let settings: AppSettings = {
  x: null,
  y: null,
  scale: 1,
  opacity: 1,
  alwaysOnTop: true,
  yieldOnFullscreen: false,
  clickThroughLocked: false,
  showKeyBubbles: true,
  soundEnabled: true,
  idlePurrEnabled: false,
  typingSoundEnabled: false,
  soundVolume: 1,
  soundMuted: false,
  expressionHotkeys: true,
  pauseHotkey: 'Alt+Shift+P',
  autostart: false,
  autostartAdmin: false,
  catBreed: 'buding',
  mcpEnabled: true,
  mcpPort: 27431,
  keyboardLayout: isMacPlatform() ? 'macbook' : '65',
  trackpadEnabled: false,
  whiteKeyboard: false,
  keyboardOrientation: 'cat',
  privacyPasswordGuard: true,
  tailKeyMode: 'smart',
  tailKeyIds: [...DEFAULT_TAIL_KEY_IDS],
  obsEyeAnchor: 'center',
  liveCaptureEnabled: false,
  liveChromaColor: 'blue',
  collarColor: 'none',
  catNameTags: {},
  headphoneMode: 'off',
  tabletMode: 'auto',
  gamepadMode: 'auto',
  eyeGazeMode: 'screen',
  hoverFadeMode: 'off',
  fpsCap: 0,
  language: 'auto',
  treatFlavor: 'tuna',
  treatFedCount: 0,
};

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];

const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement;
let settingsPatchSeq = 0;
let menuEl: HTMLDivElement | null = null;
let breedPillsEl: HTMLDivElement | null = null;
let scaleSliderEl: HTMLInputElement | null = null;
let scaleValueEl: HTMLButtonElement | null = null;
let opacitySliderEl: HTMLInputElement | null = null;
let opacityValueEl: HTMLButtonElement | null = null;
let volumeSliderEl: HTMLInputElement | null = null;
let volumeValueEl: HTMLButtonElement | null = null;
let btnVolumeMuteEl: HTMLButtonElement | null = null;
const updateToastEl = document.getElementById('update-toast') as HTMLDivElement;
const updateToastTextEl = document.getElementById('update-toast-text') as HTMLSpanElement;
const btnToastInstallEl = document.getElementById('btn-toast-install') as HTMLButtonElement;
const btnToastUnlockEl = document.getElementById('btn-toast-unlock') as HTMLButtonElement;
const btnToastAdminEl = document.getElementById('btn-toast-admin') as HTMLButtonElement | null;
const btnToastOpenEl = document.getElementById('btn-toast-open') as HTMLButtonElement;
const btnToastCloseEl = document.getElementById('btn-toast-close') as HTMLButtonElement;
const tailPickerBarEl = document.getElementById('tail-picker-bar') as HTMLDivElement;
const tailPickerTitleEl = document.getElementById('tail-picker-title') as HTMLSpanElement;
const tailPresetButtons = tailPickerBarEl.querySelectorAll<HTMLButtonElement>('.tail-picker-presets [data-tailpreset]');
const btnTailDoneEl = document.getElementById('btn-tail-done') as HTMLButtonElement;
const btnTailCancelEl = document.getElementById('btn-tail-cancel') as HTMLButtonElement;
let tailModeBadgeEl: HTMLSpanElement | null = null;
let tailKeysCountEl: HTMLSpanElement | null = null;
let nameTagSwitch: HTMLInputElement | null = null;
let nameTagInputEl: HTMLInputElement | null = null;
let nameTagClearBtnEl: HTMLButtonElement | null = null;
let nameTagMatRowEl: HTMLDivElement | null = null;
let inlineMenuListenersBound = false;
let bindInlineMenuSliderListeners: (() => void) | null = null;
let bindInlineMenuActionListeners: (() => void) | null = null;
let inlineMenuMountPromise: Promise<HTMLDivElement | null> | null = null;

async function ensureInlineContextMenuMounted(): Promise<HTMLDivElement | null> {
  if (menuEl) return menuEl;
  if (inlineMenuMountPromise) return inlineMenuMountPromise;
  inlineMenuMountPromise = (async () => {
    const tpl = document.getElementById('context-menu-tpl') as HTMLTemplateElement | null;
    if (!tpl) return null;
    await import('./style.css');
    document.body.appendChild(tpl.content.cloneNode(true));
    menuEl = document.getElementById('context-menu') as HTMLDivElement | null;
    breedPillsEl = document.getElementById('breed-pills') as HTMLDivElement | null;
    scaleSliderEl = document.getElementById('scale-slider') as HTMLInputElement | null;
    scaleValueEl = document.getElementById('scale-value') as HTMLButtonElement | null;
    opacitySliderEl = document.getElementById('opacity-slider') as HTMLInputElement | null;
    opacityValueEl = document.getElementById('opacity-value') as HTMLButtonElement | null;
    volumeSliderEl = document.getElementById('volume-slider') as HTMLInputElement | null;
    volumeValueEl = document.getElementById('volume-value') as HTMLButtonElement | null;
    btnVolumeMuteEl = document.getElementById('btn-volume-mute') as HTMLButtonElement | null;
    tailModeBadgeEl = document.getElementById('tail-mode-badge') as HTMLSpanElement | null;
    tailKeysCountEl = document.getElementById('tail-keys-count') as HTMLSpanElement | null;
    nameTagSwitch = document.querySelector<HTMLInputElement>('#nametag-enabled');
    nameTagInputEl = document.getElementById('nametag-input') as HTMLInputElement | null;
    nameTagClearBtnEl = document.getElementById('nametag-clear-btn') as HTMLButtonElement | null;
    nameTagMatRowEl = document.getElementById('nametag-mat-row') as HTMLDivElement | null;
    if (!isWindowsPlatform()) {
      const shortcutBtn = document.getElementById('btn-desktop-shortcut');
      if (shortcutBtn) shortcutBtn.style.display = 'none';
    }
    if (menuEl && !inlineMenuListenersBound) {
      inlineMenuListenersBound = true;
      bindInlineMenuSliderListeners?.();
      bindInlineMenuActionListeners?.();
    }
    syncMenuUI();
    return menuEl;
  })();
  return inlineMenuMountPromise;
}
let nameTagComposing = false;
let nameTagDebounceTimer: number | null = null;
let lastSyncedTagBreed = '';
const petStageEl = document.getElementById('pet-stage') as HTMLDivElement | null;
const agentBubbleEl = document.getElementById('agent-bubble') as HTMLDivElement | null;
const treatHudPillEl = document.getElementById('treat-hud-pill') as HTMLDivElement | null;
const treatHudDotEl = document.getElementById('treat-hud-dot') as HTMLSpanElement | null;
const treatHudTextEl = document.getElementById('treat-hud-text') as HTMLSpanElement | null;
const treatHudBarFillEl = document.getElementById('treat-hud-bar-fill') as HTMLSpanElement | null;
let engine: BudingCatEngine | null = null;
let loading2dPromise: Promise<BudingCatEngine | null> | null = null;
let currentPeekEdge: PeekEdge = 'none';
let currentPeekPreviewEdge: PeekEdge = 'none';
let win7AfterRenderHook: (() => void) | null = null;
const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

function setAllPeekEdge(edge: PeekEdge): void {
  currentPeekEdge = edge;
  engine?.setPeekEdge(edge);
}

function setAllPeekPreview(edge: PeekEdge): void {
  currentPeekPreviewEdge = edge;
  engine?.setPeekPreview(edge);
}

let lastPetSyncAt = 0;
let lastDragVelSyncAt = 0;
function syncPetInteractionToLive(ev: PetInteractionEvent): void {
  const now = performance.now();
  if (ev.kind === 'pet') {
    if (now - lastPetSyncAt < 140) return;
    lastPetSyncAt = now;
  } else if (ev.kind === 'drag' && (typeof ev.vx === 'number' || typeof ev.vy === 'number')) {
    if (now - lastDragVelSyncAt < 45) return;
    lastDragVelSyncAt = now;
  }
  void invoke('broadcast_pet_interaction', { payload: ev, excludeMain: true }).catch(() => {});
}

let treatModeActive = false;
let treatActiveFlavor: TreatFlavor = 'tuna';
let treatPointerDown = false;
let lastTreatClientX = 0;
let lastTreatClientY = 0;
let lastTreatDomMoveAt = 0;
let suppressTreatEndSync = false;

function normalizeTreatFlavor(raw: string | undefined): TreatFlavor {
  if (raw === 'chicken' || raw === 'salmon' || raw === 'bonito' || raw === 'lobster') return raw;
  return 'chicken';
}

function getActiveTreatEngine(): BudingCatEngine | null {
  return engine;
}

function renderTreatHud(st: TreatStatusSnapshot): void {
  if (!treatHudPillEl) return;
  if (!st.active) {
    if (!treatHudPillEl.classList.contains('hidden')) {
      treatHudPillEl.classList.add('hidden');
      syncWin7OverlayFn?.(false);
      scheduleAgentBubbleLayout();
    }
    return;
  }

  const spec = TREAT_FLAVORS[st.flavor] ?? TREAT_FLAVORS.tuna;
  const pct = Math.round(Math.max(0, Math.min(1, st.amount)) * 100);
  if (treatHudDotEl) {
    treatHudDotEl.style.background = spec.tubePrimary;
  }
  if (treatHudBarFillEl) {
    treatHudBarFillEl.style.width = `${pct}%`;
    treatHudBarFillEl.style.background = `linear-gradient(90deg, ${spec.tubePrimary}, ${spec.pureeColor})`;
  }
  if (treatHudTextEl) {
    if (st.phase === 'licking') {
      treatHudTextEl.textContent = t('toast.treat_hint_licking', { pct });
    } else if (st.phase === 'impatient') {
      treatHudTextEl.textContent = t('toast.treat_hint_impatient');
    } else if (st.phase === 'afterglow') {
      treatHudTextEl.textContent = t('toast.treat_hint_afterglow');
    } else {
      treatHudTextEl.textContent = t('toast.treat_hint_track');
    }
  }
  const phaseChanged = treatHudPillEl.dataset.phase !== st.phase;
  treatHudPillEl.dataset.phase = st.phase;
  const wasHidden = treatHudPillEl.classList.contains('hidden');
  treatHudPillEl.classList.remove('hidden');
  if (wasHidden || phaseChanged) scheduleAgentBubbleLayout();
  if (wasHidden) {
    requestAnimationFrame(() => syncWin7OverlayFn?.(false));
  }
}

function cleanupTreatModeDesktop(stopEngine: boolean): void {
  const wasActive = treatModeActive;
  treatModeActive = false;
  treatPointerDown = false;
  canvas.classList.remove('treat-mode');
  if (stopEngine) {
    suppressTreatEndSync = true;
    engine?.stopTreatMode();
    suppressTreatEndSync = false;
  }
  if (treatHudPillEl && !treatHudPillEl.classList.contains('hidden')) {
    treatHudPillEl.classList.add('hidden');
  }
  if (wasActive) scheduleAgentBubbleLayout();
  if (wasActive || stopEngine) {
    void invoke('set_treat_active', { active: false }).catch(() => {});
  }
  syncWin7OverlayFn?.(false);
}

function handleTreatEngineUpdate(st: TreatStatusSnapshot): void {
  treatActiveFlavor = st.flavor;
  if (!st.active) {
    if (suppressTreatEndSync) return;
    if (treatModeActive) {
      cleanupTreatModeDesktop(false);
    } else {
      renderTreatHud(st);
    }
    return;
  }
  renderTreatHud(st);
}

function startTreatModeDesktop(flavor?: string): void {
  if (privacyActive) {
    void invoke('set_treat_active', { active: false }).catch(() => {});
    return;
  }
  closeContextMenu();
  if (tailPickerOpen) closeTailPicker();
  if (currentPeekEdge !== 'none' || (engine?.getPeekEdge() ?? 'none') !== 'none') {
    setAllPeekEdge('none');
    scheduleAgentBubbleLayout();
    void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
  }

  const resolved = normalizeTreatFlavor(flavor ?? settings.treatFlavor);
  treatActiveFlavor = resolved;
  treatModeActive = true;
  treatPointerDown = false;
  lastTreatDomMoveAt = 0;
  canvas.classList.add('treat-mode');
  void invoke('set_treat_active', { active: true }).catch(() => {});

  suppressTreatEndSync = true;
  engine?.startTreatMode(resolved);
  suppressTreatEndSync = false;
  const activeTreatEngine = getActiveTreatEngine();
  if (activeTreatEngine) {
    renderTreatHud(activeTreatEngine.getTreatStatus());
  }
}

let isWin7Ulw = false;
let lastPadPoints: readonly PadPoint[] = [];
let padUnavailable = false;
let privacyActive = false;
let gameActive = false;
let gpuEcoActive = false;
let tabletActive = false;
let gamepadActive = false;

const MIN_BUBBLE_STAGE_W_LOG = 280;

type BubbleHeadroomInsets = {
  top: number;
  left: number;
  right: number;
  epoch?: number;
  stale?: boolean;
};
type BubbleHeadroomRequest = { top: number; horiz: number };

let appliedBubbleHeadroomLog = 0;
let appliedBubbleLeftLog = 0;
let appliedBubbleRightLog = 0;
let bubbleHeadroomEpoch = 0;
let dragInFlight = false;
let nativeDragActive = false;
let bubbleHeadroomRetried = false;
let lastBubbleReqTop = 0;
let lastBubbleReqHoriz = 0;
let bubbleHeadroomInFlight = false;
let bubbleHeadroomQueuedReq: BubbleHeadroomRequest | null = null;
let bubbleHeadroomShrinkTimer: number | null = null;
let bubbleLayoutRafId: number | null = null;

function clearTransientStageLocks(): void {
  document.documentElement.style.removeProperty('--pet-stage-h');
  document.documentElement.style.removeProperty('--bubble-stage-w');
}

function forgetBubbleHeadroomRequest(): void {
  lastBubbleReqTop = -1;
  lastBubbleReqHoriz = -1;
  bubbleHeadroomQueuedReq = null;
}

function refreshBubbleHeadroomAfterDrag(): void {
  forgetBubbleHeadroomRequest();
  bubbleHeadroomRetried = false;
  if (!dragInFlight && !nativeDragActive) scheduleAgentBubbleLayout();
}

function retryBubbleHeadroomRequest(): void {
  forgetBubbleHeadroomRequest();
  clearTransientStageLocks();
  if (appliedBubbleLeftLog <= 0 && appliedBubbleRightLog <= 0) {
    document.documentElement.style.removeProperty('--bubble-pad-left');
    document.documentElement.style.removeProperty('--bubble-pad-right');
  }
  // Retry a transient failure without spinning every frame on persistent IPC errors.
  if (!dragInFlight && !nativeDragActive && !bubbleHeadroomRetried) {
    bubbleHeadroomRetried = true;
    scheduleAgentBubbleLayout();
  }
}

function resetBubbleHeadroomCss(nextEpoch?: number): void {
  if (typeof nextEpoch === 'number' && Number.isFinite(nextEpoch) && nextEpoch > bubbleHeadroomEpoch) {
    bubbleHeadroomEpoch = nextEpoch;
  }
  appliedBubbleHeadroomLog = 0;
  appliedBubbleLeftLog = 0;
  appliedBubbleRightLog = 0;
  forgetBubbleHeadroomRequest();
  bubbleHeadroomRetried = false;
  if (bubbleHeadroomShrinkTimer !== null) {
    window.clearTimeout(bubbleHeadroomShrinkTimer);
    bubbleHeadroomShrinkTimer = null;
  }
  document.documentElement.style.setProperty('--bubble-headroom', '0px');
  document.documentElement.style.removeProperty('--bubble-pad-left');
  document.documentElement.style.removeProperty('--bubble-pad-right');
  clearTransientStageLocks();
}

let lastNativeHeadKey: string | undefined;
function syncNativeHeadBounds() {
  // Quantize the animated head to avoid an IPC call for every subtle sway.
  const bounds = engine?.paintedHeadBounds()?.map(value => Math.round(value * 256) / 256) ?? null;
  const key = bounds?.join(',') ?? '';
  if (key === lastNativeHeadKey) return;
  lastNativeHeadKey = key;
  void invoke('set_pet_head_bounds', { bounds }).catch(() => {
    if (key === lastNativeHeadKey) lastNativeHeadKey = undefined;
  });
}

function getPetStageHeight(): number {
  const insetDerived = Math.max(1, Math.round(window.innerHeight - appliedBubbleHeadroomLog));
  const raw = petStageEl?.clientHeight ? Math.min(petStageEl.clientHeight, window.innerHeight) : insetDerived;
  return Math.max(1, raw);
}

function getPetStageWidth(): number {
  const insetDerived = Math.max(
    1,
    Math.round(window.innerWidth - appliedBubbleLeftLog - appliedBubbleRightLog),
  );
  const raw = petStageEl?.clientWidth ? Math.min(petStageEl.clientWidth, window.innerWidth) : insetDerived;
  return Math.max(1, raw);
}

let handoverWidth = 0;
let handoverGeometryTimer: number | undefined;

function applyAgentBubbleStackPosition(): {
  neededHeadroomLog: number;
  neededHorizLog: number;
  visible: boolean;
} {
  const stageW = getPetStageWidth();
  let treatWidth = 0;
  let treatHeight = 0;
  if (treatHudPillEl && !treatHudPillEl.classList.contains('hidden')) {
    // Request the natural single-line width even if a long translation has
    // to wrap while the native window is settling or at a screen edge.
    treatHudPillEl.dataset.measure = '';
    const intrinsic = treatHudPillEl.getBoundingClientRect();
    const intrinsicWidth = Math.ceil(intrinsic.width);
    delete treatHudPillEl.dataset.measure;
    setBubbleStyle(treatHudPillEl, '--treat-hud-copy-width', `${intrinsicWidth - 44}px`);

    const capsule = treatHudPillEl.getBoundingClientRect();
    setBubbleStyle(treatHudPillEl, '--treat-hud-half-width', `${Math.ceil(capsule.width) / 2}px`);
    const viewportStageW = Math.max(1, window.innerWidth - appliedBubbleLeftLog - appliedBubbleRightLog);
    treatWidth = Math.max(0, intrinsicWidth + 16 - Math.min(stageW, viewportStageW));
    const widthStillExpanding = intrinsicWidth > window.innerWidth - 8 &&
      treatWidth > appliedBubbleLeftLog + appliedBubbleRightLog &&
      treatWidth !== lastBubbleReqHoriz;
    treatHeight = Math.ceil(widthStillExpanding ? intrinsic.height : capsule.height) + 6;
  }
  if (!agentBubbleEl) return { neededHeadroomLog: 0, neededHorizLog: Math.max(treatWidth, handoverWidth), visible: false };
  const peek = currentPeekEdge;
  if (agentBubbleEl.dataset.peek !== peek) agentBubbleEl.dataset.peek = peek;

  const stageH = getPetStageHeight();
  const headphonesOn = shouldWearHeadphonesNow();
  const anchor = computeAgentBubbleAnchor({
    stageHeight: stageH,
    peekEdge: peek,
    keyboardLayout: settings.keyboardLayout,
    headphonesOn,
    catBreed: settings.catBreed,
    illustratedHeadTopPx: engine?.getIllustratedHeadTopPx(headphonesOn),
  });

  const visible =
    !agentBubbleEl.classList.contains('hidden') && agentCompanion.getActiveSessionCount() > 0;
  const buding = isPaintedCat(settings.catBreed) || engine?.getIllustratedHeadTopPx(false) !== undefined;
  // A native window may overhang the work area while part of the pet is
  // still visible. Fit against the visible screen as well as the WebView.
  const workAreaTop = (window.screen as Screen & { availTop?: number }).availTop;
  const obscuredTop = typeof workAreaTop === 'number' && Number.isFinite(workAreaTop)
    ? Math.max(0, workAreaTop - window.screenY) : 0;
  const stackH = buding
    ? fitBudingAgentBubbles(agentBubbleEl, anchor, window.innerHeight, obscuredTop)
    : visible ? agentBubbleEl.offsetHeight : 0;
  const topMargin = 6;
  const neededHeadroomLog = Math.max(0, Math.ceil(
    (visible ? stackH : 0) + treatHeight - anchor.builtInHeadroomPx,
  ));
  const neededHorizLog =
    visible
      ? Math.max(0, Math.ceil(MIN_BUBBLE_STAGE_W_LOG - stageW))
      : 0;

  // Clamp bottom against the actual window height so even when parked at the top bezel of the
  // monitor (where native headroom expansion clamps to work_area.top), the top pill never clips.
  const effectiveWinH = Math.max(stageH, window.innerHeight, stageH + appliedBubbleHeadroomLog);
  const maxSafeBottom = Math.max(0, Math.floor(effectiveWinH - stackH - topMargin));
  const finalBottom = visible
    ? Math.min(anchor.desiredBottomPx, maxSafeBottom)
    : anchor.desiredBottomPx;
  if (!buding) {
    setBubbleStyle(agentBubbleEl, '--agent-bubble-bottom', `${finalBottom}px`);
  }

  return { neededHeadroomLog, neededHorizLog: Math.max(neededHorizLog, handoverWidth, treatWidth), visible };
}

function flushBubbleHeadroomRequest(req: BubbleHeadroomRequest): void {
  if (!isTauriRuntime || dragInFlight || nativeDragActive) return;
  const targetTop = Math.max(0, Math.round(req.top));
  const targetHoriz = Math.max(0, Math.round(req.horiz));
  const curTop = Math.round(appliedBubbleHeadroomLog);
  const curHoriz = Math.round(appliedBubbleLeftLog + appliedBubbleRightLog);
  if (
    !bubbleHeadroomInFlight &&
    ((targetTop === curTop && targetHoriz === curHoriz) ||
      (targetTop === lastBubbleReqTop && targetHoriz === lastBubbleReqHoriz))
  ) {
    return;
  }
  if (bubbleHeadroomInFlight) {
    bubbleHeadroomQueuedReq = { top: targetTop, horiz: targetHoriz };
    return;
  }

  // Temporarily lock `#pet-stage` dimensions ONLY for the in-flight frame while native expansion
  // or collapse runs, then release immediately once resolved so `.pet-stage` stays driven by
  // reactive `calc(100vw - left - right)` / `calc(100vh - top)` and never flickers (#177).
  if (targetTop > 0 && appliedBubbleHeadroomLog <= 0) {
    const baseStageH = Math.max(1, Math.round(window.innerHeight));
    document.documentElement.style.setProperty('--pet-stage-h', `${baseStageH}px`);
  } else if (targetTop === 0 && appliedBubbleHeadroomLog > 0) {
    const baseStageH = Math.max(1, Math.round(getPetStageHeight()));
    document.documentElement.style.setProperty('--pet-stage-h', `${baseStageH}px`);
  }
  const hasHorizApplied = appliedBubbleLeftLog > 0 || appliedBubbleRightLog > 0;
  if (targetHoriz > 0 && !hasHorizApplied) {
    const baseStageW = Math.max(1, Math.round(window.innerWidth));
    document.documentElement.style.setProperty('--bubble-stage-w', `${baseStageW}px`);
    document.documentElement.style.setProperty(
      '--bubble-pad-left',
      `calc((100vw - ${baseStageW}px) * 0.5)`,
    );
  } else if (targetHoriz === 0 && hasHorizApplied) {
    const baseStageW = Math.max(1, Math.round(getPetStageWidth()));
    document.documentElement.style.setProperty('--bubble-stage-w', `${baseStageW}px`);
    if (appliedBubbleLeftLog <= 0.5) {
      document.documentElement.style.setProperty('--bubble-pad-left', '0px');
    } else if (appliedBubbleRightLog <= 0.5) {
      document.documentElement.style.setProperty(
        '--bubble-pad-left',
        `calc(100vw - ${baseStageW}px)`,
      );
    } else {
      document.documentElement.style.setProperty(
        '--bubble-pad-left',
        `calc((100vw - ${baseStageW}px) * 0.5)`,
      );
    }
  }

  const reqEpoch = bubbleHeadroomEpoch;
  lastBubbleReqTop = targetTop;
  lastBubbleReqHoriz = targetHoriz;
  bubbleHeadroomInFlight = true;
  void invoke<BubbleHeadroomInsets | number>('set_agent_bubble_headroom', {
    requestedLog: targetTop,
    requestedHorizLog: targetHoriz,
    expectedEpoch: reqEpoch,
  })
    .then((raw) => {
      if (reqEpoch !== bubbleHeadroomEpoch) {
        retryBubbleHeadroomRequest();
        return;
      }
      if (typeof raw !== 'number' && raw?.stale) {
        if (typeof raw.epoch === 'number' && raw.epoch > bubbleHeadroomEpoch) {
          bubbleHeadroomEpoch = raw.epoch;
        }
        retryBubbleHeadroomRequest();
        return;
      }
      bubbleHeadroomRetried = false;
      const parsed: BubbleHeadroomInsets =
        typeof raw === 'number'
          ? { top: Number.isFinite(raw) && raw > 0 ? raw : 0, left: 0, right: 0 }
          : {
              top: Number.isFinite(raw?.top) && raw.top > 0 ? raw.top : 0,
              left: Number.isFinite(raw?.left) && raw.left > 0 ? raw.left : 0,
              right: Number.isFinite(raw?.right) && raw.right > 0 ? raw.right : 0,
              epoch: raw?.epoch,
            };
      if (typeof parsed.epoch === 'number' && parsed.epoch > bubbleHeadroomEpoch) {
        bubbleHeadroomEpoch = parsed.epoch;
      }
      const prevHoriz = appliedBubbleLeftLog + appliedBubbleRightLog;
      appliedBubbleHeadroomLog = parsed.top;
      appliedBubbleLeftLog = parsed.left;
      appliedBubbleRightLog = parsed.right;

      document.documentElement.style.setProperty('--bubble-headroom', `${parsed.top}px`);
      if (parsed.left > 0 || parsed.right > 0) {
        document.documentElement.style.setProperty('--bubble-pad-left', `${parsed.left}px`);
        document.documentElement.style.setProperty('--bubble-pad-right', `${parsed.right}px`);
      } else {
        document.documentElement.style.removeProperty('--bubble-pad-left');
        document.documentElement.style.removeProperty('--bubble-pad-right');
      }
      // Always release temporary px locks so `.pet-stage` tracks real viewport dimensions
      // via `calc(100vw - left - right)` / `calc(100vh - top)`.
      clearTransientStageLocks();
      engine?.resize();
      if (handoverWidth > 0 && targetHoriz >= handoverWidth) {
        engine?.acknowledgeHandoverGeometry();
      }
      applyAgentBubbleStackPosition();
      if (Math.abs(parsed.left + parsed.right - prevHoriz) > 0.5) {
        scheduleAgentBubbleLayout();
      }
    })
    .catch(retryBubbleHeadroomRequest)
    .finally(() => {
      bubbleHeadroomInFlight = false;
      const queued = bubbleHeadroomQueuedReq;
      bubbleHeadroomQueuedReq = null;
      if (
        queued !== null &&
        reqEpoch === bubbleHeadroomEpoch &&
        (queued.top !== Math.round(appliedBubbleHeadroomLog) ||
          queued.horiz !== Math.round(appliedBubbleLeftLog + appliedBubbleRightLog))
      ) {
        flushBubbleHeadroomRequest(queued);
      }
    });
}

function syncAgentBubbleLayout(): void {
  const { neededHeadroomLog, neededHorizLog } = applyAgentBubbleStackPosition();
  if (dragInFlight || nativeDragActive) return;
  const currentTop = Math.round(appliedBubbleHeadroomLog);
  const currentHoriz = Math.round(appliedBubbleLeftLog + appliedBubbleRightLog);
  // One axis may have reached the OS cap while the other still needs to
  // shrink. A previously requested extension must not pin that other axis.
  const needsGrow =
    (neededHeadroomLog > currentTop && neededHeadroomLog !== lastBubbleReqTop) ||
    (neededHorizLog > currentHoriz && neededHorizLog !== lastBubbleReqHoriz);
  const needsShrink = neededHeadroomLog < currentTop || neededHorizLog < currentHoriz;

  if (needsGrow) {
    if (bubbleHeadroomShrinkTimer !== null) {
      window.clearTimeout(bubbleHeadroomShrinkTimer);
      bubbleHeadroomShrinkTimer = null;
    }
    flushBubbleHeadroomRequest({
      top: Math.max(neededHeadroomLog, currentTop),
      horiz: Math.max(neededHorizLog, currentHoriz),
    });
  } else if (needsShrink) {
    // Delay shrinking past the 180ms `.leaving` fade-out so rapid session churn never bounces.
    if (bubbleHeadroomShrinkTimer !== null) {
      window.clearTimeout(bubbleHeadroomShrinkTimer);
    }
    bubbleHeadroomShrinkTimer = window.setTimeout(() => {
      bubbleHeadroomShrinkTimer = null;
      const latest = applyAgentBubbleStackPosition();
      const curT = Math.round(appliedBubbleHeadroomLog);
      const curH = Math.round(appliedBubbleLeftLog + appliedBubbleRightLog);
      if (latest.neededHeadroomLog !== curT || latest.neededHorizLog !== curH) {
        flushBubbleHeadroomRequest({
          top: latest.neededHeadroomLog,
          horiz: latest.neededHorizLog,
        });
      }
    }, 260);
  } else if (bubbleHeadroomShrinkTimer !== null) {
    window.clearTimeout(bubbleHeadroomShrinkTimer);
    bubbleHeadroomShrinkTimer = null;
  }
}

function scheduleAgentBubbleLayout(immediate = false): void {
  if (immediate) {
    if (bubbleLayoutRafId !== null) {
      cancelAnimationFrame(bubbleLayoutRafId);
      bubbleLayoutRafId = null;
    }
    syncAgentBubbleLayout();
    return;
  }
  if (bubbleLayoutRafId !== null) return;
  bubbleLayoutRafId = requestAnimationFrame(() => {
    bubbleLayoutRafId = null;
    syncAgentBubbleLayout();
  });
}

const agentCompanion = new AgentCompanionController({
  bubbleEl: agentBubbleEl,
  getTarget: () => (engine),
  allowSound: () =>
    settings.soundEnabled !== false &&
    !settings.soundMuted &&
    normalizeVolume(settings.soundVolume) > 0.001,
  isTypingBlocked: () => Boolean(treatModeActive),
  onLayoutChange: () => scheduleAgentBubbleLayout(),
});

window.addEventListener('resize', () => {
  // Self-heal if native window shrank underneath stale bubble insets or transient px locks.
  if (
    !bubbleHeadroomInFlight &&
    ((appliedBubbleHeadroomLog > 0 && window.innerHeight <= appliedBubbleHeadroomLog + 32) ||
      (appliedBubbleLeftLog + appliedBubbleRightLog > 0 &&
        window.innerWidth <= appliedBubbleLeftLog + appliedBubbleRightLog + 32))
  ) {
    resetBubbleHeadroomCss();
  }
  engine?.resize();
  scheduleAgentBubbleLayout();
});
if (petStageEl && typeof ResizeObserver !== 'undefined') {
  const stageResizeObserver = new ResizeObserver(() => {
    engine?.resize();
  });
  stageResizeObserver.observe(petStageEl);
}

function shouldWearHeadphonesNow(): boolean {
  const hm: HeadphoneMode =
    settings.headphoneMode === 'auto' || settings.headphoneMode === 'on'
      ? settings.headphoneMode
      : 'off';
  if (hm === 'on') return true;
  if (hm === 'off') return false;
  return gameActive || gamepadActive;
}

function shouldUseTabletNow(): boolean {
  if (settings.pointerDevice && settings.pointerDevice !== 'tablet') return false;
  const tm =
    settings.tabletMode === 'mouse' || settings.tabletMode === 'tablet'
      ? settings.tabletMode
      : 'auto';
  if (tm === 'tablet') return true;
  if (tm === 'mouse') return false;
  return tabletActive;
}

function shouldUseGamepadNow(): boolean {
  const gm =
    settings.gamepadMode === 'off' || settings.gamepadMode === 'on'
      ? settings.gamepadMode
      : 'auto';
  if (gm === 'on') return true;
  if (gm === 'off') return false;
  return gamepadActive;
}

function syncEngine2DState(): void {
  if (!engine) return;
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const nextCatId = activeCat?.id || 'buding';
  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  const tailMode: TailKeyMode =
    settings.tailKeyMode === 'custom' ||
    settings.tailKeyMode === 'edge' ||
    settings.tailKeyMode === 'off'
      ? settings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : [...DEFAULT_TAIL_KEY_IDS];
  engine.setTailKeyConfig(tailMode, tailIds);
  const collarColor: CollarColorId =
    settings.collarColor === 'red' ||
    settings.collarColor === 'blue' ||
    settings.collarColor === 'pink' ||
    settings.collarColor === 'green'
      ? settings.collarColor
      : 'none';
  const eyeGazeMode: 'screen' | 'window' = settings.eyeGazeMode === 'window' ? 'window' : 'screen';
  const fpsCapNum = settings.fpsCap === 30 ? 30 : settings.fpsCap === 60 ? 60 : 0;

  engine.syncPrivacyLabel();
  engine.showKeyBubbles = settings.showKeyBubbles;
  void engine.setCatAppearance(nextCatId, activeCat, settings.handoverEnabled !== false).then(syncNativeHeadBounds);
  engine.setHeadphones(shouldWearHeadphonesNow());
  engine.setNameTag(
    buildNameTagConfigForCat({
      catId: activeCat?.id ?? settings.catBreed,
      customCatName: activeCat?.name,
      builtin: activeCat?.builtin !== false,
      collarColor,
      catNameTags: settings.catNameTags,
    }),
  );
  engine.setTabletActive(shouldUseTabletNow());
  engine.setGamepadActive(shouldUseGamepadNow());
  engine.setGameActive(gameActive || gpuEcoActive);
  if (!settings.trackpadEnabled) lastPadPoints = [];
  engine.setTrackpad(settings.trackpadEnabled === true);
  engine.onTrackpad(lastPadPoints);
  engine.setDeskSkins(normalizeDeskSkins(settings.deskSkins));
  engine.setKeyboardConfig(kbLayout, kbOrient, macbookIsSilver(settings.deskSkins, settings.whiteKeyboard));
  engine.setPrivacyMode(privacyActive);
  engine.setEyeGazeMode(eyeGazeMode);
  engine.setFpsCap(fpsCapNum);
  engine.setPeekEdge(currentPeekEdge);
  engine.setPeekPreview(currentPeekPreviewEdge);
  engine.setDisplaySleeping(displaySleeping);
  if (!sliderDragging) {
    engine.setRenderScale(settings.scale);
  }
  if (tailPickerOpen) {
    engine.setTailPickerActive(true, tailPickerSelection);
  }
  engine.resize();
}

function ensureEngine2D(): Promise<BudingCatEngine | null> {
  if (engine) return Promise.resolve(engine);
  if (loading2dPromise) return loading2dPromise;
  loading2dPromise = import('./catEngine')
    .then(({ BudingCatEngine }) => {
      if (engine) return engine;
      const created = new BudingCatEngine(canvas, { handoverApron: isTauriRuntime && !win7AfterRenderHook });
      created.onDeepSleep = () => {
        void invoke('trim_idle_memory').catch(() => {});
      };
      if (isTauriRuntime && !win7AfterRenderHook) {
        created.onHandoverChange = (active, travel) => {
          window.clearTimeout(handoverGeometryTimer);
          handoverWidth = active ? Math.min(220, Math.ceil(travel * 2)) : 0;
          void invoke('set_handover_active', { active }).catch(() => {});
          if (active) {
            if (appliedBubbleLeftLog + appliedBubbleRightLog >= handoverWidth) {
              created.acknowledgeHandoverGeometry();
            } else {
              handoverGeometryTimer = window.setTimeout(() => created.acknowledgeHandoverGeometry(), 250);
            }
          }
          scheduleAgentBubbleLayout(true);
        };
      }
      created.onInteractionSync = syncPetInteractionToLive;
      created.onTreatUpdate = handleTreatEngineUpdate;
      if (win7AfterRenderHook) {
        created.onAfterRender = win7AfterRenderHook;
      }
      engine = created;
      syncEngine2DState();
      return created;
    })
    .catch((err) => {
      console.error('Failed to lazy-load 2D engine:', err);
      return null;
    })
    .finally(() => {
      loading2dPromise = null;
    });
  return loading2dPromise;
}

function activateRenderEngine(): void {
  const start = (loaded: BudingCatEngine | null): void => {
    if (!loaded || loaded !== engine) return;
    canvas.classList.remove('hidden');
    syncEngine2DState();
    loaded.start();
    scheduleAgentBubbleLayout();
    if (treatModeActive) {
      suppressTreatEndSync = true;
      loaded.startTreatMode(treatActiveFlavor);
      suppressTreatEndSync = false;
      renderTreatHud(loaded.getTreatStatus());
    }
    if (tailPickerOpen) syncTailPickerSelection();
  };
  if (engine) start(engine);
  else void ensureEngine2D().then(start);
}

function formatBreedPillLabel(cat: CatSkinConfig): string {
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  if (cat.emoji) {
    return displayName.startsWith(cat.emoji) ? displayName : `${cat.emoji} ${displayName}`;
  }
  return `🐱 ${displayName}`;
}

function formatHeaderCatName(cat: CatSkinConfig): string {
  const emoji = cat.emoji || '🐱';
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  const bareName =
    cat.emoji && displayName.startsWith(cat.emoji)
      ? displayName.slice(cat.emoji.length).trimStart()
      : displayName;
  return `${emoji} BudingCat · ${bareName}`;
}

function renderBreedPills(): void {
  if (!breedPillsEl) return;
  breedPillsEl.innerHTML = '';
  for (const cat of catList) {
    const btn = document.createElement('button');
    btn.className = 'breed-pill';
    btn.dataset.breed = cat.id;
    const label = formatBreedPillLabel(cat);
    btn.textContent = label;
    btn.title = label;
    const accent = cat.accentColor || ('#c8f538');
    btn.style.setProperty('--pill-accent', accent);
    btn.classList.toggle('active', cat.id === settings.catBreed);
    breedPillsEl.appendChild(btn);
  }
}

function updateScaleSliderVisual(scaleVal: number): void {
  const pctNum = Math.round(Math.max(20, Math.min(150, scaleVal * 100)));
  if (scaleSliderEl) {
    scaleSliderEl.value = String(pctNum);
    const fillPct = ((pctNum - 20) / (150 - 20)) * 100;
    scaleSliderEl.style.setProperty('--pct', `${fillPct.toFixed(1)}%`);
  }
  if (scaleValueEl) {
    scaleValueEl.textContent = `${pctNum}%`;
  }
}

function normalizeOpacity(opacityVal: number | undefined): number {
  if (typeof opacityVal !== 'number' || !Number.isFinite(opacityVal)) return 1;
  const normalized = opacityVal >= 10 && opacityVal <= 100 ? opacityVal / 100 : opacityVal;
  return Math.max(0.2, Math.min(1, normalized));
}

function updateOpacitySliderVisual(opacityVal: number | undefined): void {
  const pctNum = Math.round(normalizeOpacity(opacityVal) * 100);
  if (opacitySliderEl) {
    opacitySliderEl.value = String(pctNum);
    const fillPct = ((pctNum - 20) / (100 - 20)) * 100;
    opacitySliderEl.style.setProperty('--pct', `${fillPct.toFixed(1)}%`);
  }
  if (opacityValueEl) {
    opacityValueEl.textContent = `${pctNum}%`;
  }
}

function normalizeVolume(volumeVal: number | undefined): number {
  if (typeof volumeVal !== 'number' || !Number.isFinite(volumeVal)) return 1;
  const normalized = volumeVal >= 10 && volumeVal <= 100 ? volumeVal / 100 : volumeVal;
  return Math.max(0, Math.min(1, normalized));
}

function updateVolumeSliderVisual(volumeVal: number | undefined, mutedFlag: boolean | undefined): void {
  const norm = normalizeVolume(volumeVal);
  const pctNum = Math.round(norm * 100);
  const effectivelyMuted = Boolean(mutedFlag) || pctNum === 0;
  if (volumeSliderEl) {
    volumeSliderEl.value = String(pctNum);
    volumeSliderEl.style.setProperty('--pct', `${pctNum}%`);
    volumeSliderEl.classList.toggle('is-muted', effectivelyMuted);
  }
  if (volumeValueEl) {
    volumeValueEl.textContent = effectivelyMuted ? t('menu.muted_short') : `${pctNum}%`;
    volumeValueEl.classList.toggle('is-muted', effectivelyMuted);
  }
  if (btnVolumeMuteEl) {
    btnVolumeMuteEl.classList.toggle('is-muted', effectivelyMuted);
    btnVolumeMuteEl.setAttribute('aria-pressed', effectivelyMuted ? 'true' : 'false');
  }
}

function isHoverFadeSuppressedLocally(): boolean {
  const draggingNow =
    canvas.classList.contains('pet-dragging');
  return (
    privacyActive ||
    treatModeActive ||
    tailPickerOpen ||
    opacitySliderDragging ||
    draggingNow ||
    (settings.hoverFadeMode !== 'ctrl' && settings.hoverFadeMode !== 'locked')
  );
}

function clearHoverFadeRestoreTimer(): void {
  if (hoverFadeRestoreTimer !== null) {
    window.clearTimeout(hoverFadeRestoreTimer);
    hoverFadeRestoreTimer = null;
  }
}

function setOpacityDraggingClass(dragging: boolean): void {
  canvas.classList.toggle('opacity-dragging', dragging);
}

function applyPetOpacity(opacityVal: number | undefined): void {
  const clamped = normalizeOpacity(opacityVal);
  const faded = hoverFadeVisualActive && !isHoverFadeSuppressedLocally();
  const effective = faded ? Math.min(clamped, HOVER_FADE_TARGET_OPACITY) : clamped;
  // On Win7/8 ULW mode, transparency is composited natively via UpdateLayeredWindow
  // SourceConstantAlpha, so keep the offscreen 2D canvas opaque to preserve alpha precision.
  const cssOpacity = isWin7Ulw ? '1' : effective.toFixed(3);
  canvas.style.opacity = cssOpacity;
  if (agentBubbleEl) {
    agentBubbleEl.style.opacity = faded ? HOVER_FADE_TARGET_OPACITY.toFixed(3) : '';
  }
}

function setHoverFadeState(nextActive: boolean, immediateRestore = false): void {
  hoverFadeBackendActive = nextActive;
  const effectiveNext = nextActive && !isHoverFadeSuppressedLocally();
  if (effectiveNext) {
    clearHoverFadeRestoreTimer();
    if (!hoverFadeVisualActive) {
      hoverFadeVisualActive = true;
      applyPetOpacity(previewOpacityOverride ?? settings.opacity);
    }
    return;
  }
  if (!hoverFadeVisualActive) {
    clearHoverFadeRestoreTimer();
    return;
  }
  if (immediateRestore) {
    clearHoverFadeRestoreTimer();
    hoverFadeVisualActive = false;
    applyPetOpacity(previewOpacityOverride ?? settings.opacity);
    return;
  }
  if (hoverFadeRestoreTimer === null) {
    hoverFadeRestoreTimer = window.setTimeout(() => {
      hoverFadeRestoreTimer = null;
      if (!hoverFadeBackendActive || isHoverFadeSuppressedLocally()) {
        hoverFadeVisualActive = false;
        applyPetOpacity(previewOpacityOverride ?? settings.opacity);
      }
    }, HOVER_FADE_RESTORE_DELAY_MS);
  }
}

let adminStatus: { supported: boolean; elevated: boolean } = { supported: false, elevated: false };

function syncMenuUI(): void {
  setAppTheme(document.documentElement, settings.uiTheme);
  setAppTheme(agentBubbleEl, settings.agentBubbleTheme === 'ui' ? settings.uiTheme : settings.agentBubbleTheme);
  document.documentElement.dataset.uiStyle = normalizeUiStyle(settings.uiStyle);
  if (agentBubbleEl) agentBubbleEl.dataset.bubbleStyle = normalizeUiStyle(settings.agentBubbleFollowsUi ? settings.uiStyle : settings.agentBubbleStyle);
  setActiveLocale(settings.language, resolvedBackendLocale);
  applyDomTranslations();
  engine?.syncPrivacyLabel();

  if (settings.hoverFadeMode !== 'ctrl' && settings.hoverFadeMode !== 'locked') {
    setHoverFadeState(false, true);
  }
  if (!opacitySliderDragging) {
    applyPetOpacity(settings.opacity);
  }

  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  const tailMode: TailKeyMode =
    settings.tailKeyMode === 'custom' ||
    settings.tailKeyMode === 'edge' ||
    settings.tailKeyMode === 'off'
      ? settings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : [...DEFAULT_TAIL_KEY_IDS];
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const collarColor: CollarColorId =
    settings.collarColor === 'red' ||
    settings.collarColor === 'blue' ||
    settings.collarColor === 'pink' ||
    settings.collarColor === 'green'
      ? settings.collarColor
      : 'none';
  const eyeGazeMode: 'screen' | 'window' = settings.eyeGazeMode === 'window' ? 'window' : 'screen';

  if (menuEl) {
    const btnRestartAdmin = document.getElementById('btn-restart-admin') as HTMLButtonElement | null;
    const adminRestartLabel = document.getElementById('admin-restart-label');
    const adminText = t(adminStatus.elevated ? 'menu.admin_ready' : 'menu.admin_restart');
    if (btnRestartAdmin) {
      btnRestartAdmin.classList.toggle('hidden', !adminStatus.supported);
      btnRestartAdmin.disabled = adminStatus.elevated;
    }
    if (adminRestartLabel) {
      adminRestartLabel.textContent = adminText;
    }

    const setCheck = (id: string, on: boolean) => {
      const el = document.getElementById(id);
      if (el) el.textContent = on ? '✓' : '';
    };
    setCheck('chk-privacy', settings.privacyPasswordGuard !== false);
    setCheck('chk-bubbles', settings.showKeyBubbles);
    setCheck('chk-lock', settings.clickThroughLocked);
    setCheck('chk-sound', settings.soundEnabled);
    setCheck('chk-idle-purr', Boolean(settings.idlePurrEnabled));
    setCheck('chk-typing-sound', Boolean(settings.typingSoundEnabled));
    setCheck('chk-mute', Boolean(settings.soundMuted) || normalizeVolume(settings.soundVolume) <= 0.001);
    setCheck('chk-top', settings.alwaysOnTop);
    setCheck('chk-yield-fullscreen', Boolean(settings.yieldOnFullscreen));
    setCheck('chk-autostart', settings.autostart);
    setCheck('chk-autostart-admin', Boolean(settings.autostart && settings.autostartAdmin));
    const btnAutostartAdmin = document.getElementById('btn-autostart-admin') as HTMLButtonElement | null;
    if (btnAutostartAdmin) {
      btnAutostartAdmin.classList.toggle('hidden', !adminStatus.supported);
    }
    setCheck('chk-mcp', settings.mcpEnabled);

    if (!sliderDragging) {
      updateScaleSliderVisual(settings.scale);
    }
    if (!opacitySliderDragging) {
      updateOpacitySliderVisual(settings.opacity);
    }
    if (!volumeSliderDragging) {
      updateVolumeSliderVisual(settings.soundVolume, settings.soundMuted);
    }

    syncDeskOptions(settings, isMacPlatform() || isWindowsPlatform(), padUnavailable);
    menuEl.querySelectorAll<HTMLButtonElement>('[data-kblayout]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.kblayout === kbLayout);
    });
    menuEl.querySelectorAll<HTMLButtonElement>('[data-kborient]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.kborient === kbOrient);
    });
    menuEl.querySelectorAll<HTMLButtonElement>('[data-tailmode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tailmode === tailMode);
    });
    const fpsCapStr = settings.fpsCap === 30 ? '30' : settings.fpsCap === 60 ? '60' : '0';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-fpscap]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.fpscap === fpsCapStr);
    });
    const langSetting = normalizeLanguageSetting(settings.language);
    menuEl.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === langSetting);
    });
    if (tailModeBadgeEl) {
      tailModeBadgeEl.textContent = t(`menu.tail_badge_${tailMode}`);
    }
    if (tailKeysCountEl) {
      tailKeysCountEl.textContent = t('menu.tail_keys_count', { count: tailIds.length });
    }
    renderBreedPills();

    menuEl.querySelectorAll<HTMLButtonElement>('[data-collar]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.collar === collarColor);
    });
    const curBreedId = (settings.catBreed || 'buding').trim();
    const activeTagEntry: CatNameTagEntry = resolveCatNameTagEntry(
      curBreedId,
      settings.catNameTags,
      activeCat?.name,
      activeCat?.builtin !== false,
    );
    const breedSwitched = lastSyncedTagBreed !== curBreedId;
    lastSyncedTagBreed = curBreedId;
    if (nameTagSwitch) nameTagSwitch.checked = !activeTagEntry.hidden;
    if (nameTagInputEl?.parentElement) nameTagInputEl.parentElement.hidden = !!activeTagEntry.hidden;
    if (
      nameTagInputEl &&
      (breedSwitched || (!nameTagComposing && document.activeElement !== nameTagInputEl))
    ) {
      nameTagInputEl.value = activeTagEntry.name;
    }
    if (nameTagClearBtnEl) {
      const displayedVal = nameTagInputEl ? nameTagInputEl.value.trim() : activeTagEntry.name;
      nameTagClearBtnEl.classList.toggle('hidden', displayedVal.length === 0);
    }
    if (nameTagMatRowEl) {
      nameTagMatRowEl.classList.toggle(
        'hidden',
        !!activeTagEntry.hidden || activeTagEntry.name.length === 0 || collarColor === 'none',
      );
    }
    menuEl.querySelectorAll<HTMLButtonElement>('[data-tagmat]').forEach((btn) => {
      const isActive = btn.dataset.tagmat === activeTagEntry.material;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
    });

    const headphoneMode: HeadphoneMode =
      settings.headphoneMode === 'auto' || settings.headphoneMode === 'on'
        ? settings.headphoneMode
        : 'off';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-headphonemode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.headphonemode === headphoneMode);
    });

    const tabletMode =
      settings.tabletMode === 'mouse' || settings.tabletMode === 'tablet'
        ? settings.tabletMode
        : 'auto';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-tabletmode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tabletmode === tabletMode);
    });

    const gamepadMode =
      settings.gamepadMode === 'off' || settings.gamepadMode === 'on'
        ? settings.gamepadMode
        : 'auto';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-gamepadmode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gamepadmode === gamepadMode);
    });

    menuEl.querySelectorAll<HTMLButtonElement>('[data-eyegazemode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.eyegazemode === eyeGazeMode);
    });
    const hoverFadeMode: 'off' | 'ctrl' | 'locked' =
      settings.hoverFadeMode === 'ctrl' || settings.hoverFadeMode === 'locked'
        ? settings.hoverFadeMode
        : 'off';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-hoverfade]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.hoverfade === hoverFadeMode);
    });

    const headerEl = document.getElementById('menu-header');
    if (headerEl && activeCat) {
      headerEl.textContent = formatHeaderCatName(activeCat);
      headerEl.style.color = '#efb487';
    }

    const updateLabelEl = document.getElementById('update-btn-label');
    if (updateLabelEl) {
      updateLabelEl.textContent = t('menu.check_update', { ver: appVersion }).replace(/\s*v[\d.]+$/i, '');
    }
  }

  const fpsCapNum = settings.fpsCap === 30 ? 30 : settings.fpsCap === 60 ? 60 : 0;
  if (engine) {
    engine.showKeyBubbles = settings.showKeyBubbles;
  }
  const nextCatId = activeCat?.id || 'buding';
  void engine?.setCatAppearance(nextCatId, activeCat, settings.handoverEnabled !== false).then(syncNativeHeadBounds);
  agentBubbleEl?.classList.toggle('buding-bubbles', isPaintedCat(nextCatId) || Boolean(activeCat?.skinPack || activeCat?.image));

  engine?.setHeadphones(shouldWearHeadphonesNow());
  engine?.setNameTag(
    buildNameTagConfigForCat({
      catId: activeCat?.id ?? settings.catBreed,
      customCatName: activeCat?.name,
      builtin: activeCat?.builtin !== false,
      collarColor,
      catNameTags: settings.catNameTags,
    }),
  );
  engine?.setTabletActive(shouldUseTabletNow());
  engine?.setGamepadActive(shouldUseGamepadNow());
  if (!settings.trackpadEnabled) lastPadPoints = [];
  engine?.setTrackpad(settings.trackpadEnabled === true);
  engine?.onTrackpad(lastPadPoints);
  engine?.setDeskSkins(normalizeDeskSkins(settings.deskSkins));
  engine?.setKeyboardConfig(kbLayout, kbOrient, macbookIsSilver(settings.deskSkins, settings.whiteKeyboard));
  engine?.setEyeGazeMode(eyeGazeMode);
  engine?.setFpsCap(fpsCapNum);
  if (!sliderDragging) {
    engine?.setRenderScale(settings.scale);
  }
  catAudio.setMasterVolume(normalizeVolume(settings.soundVolume));
  catAudio.setMuted(Boolean(settings.soundMuted));
  catAudio.setEnabled(settings.soundEnabled);
  catAudio.setIdlePurrEnabled(Boolean(settings.idlePurrEnabled));
  catAudio.setTypingSoundEnabled(Boolean(settings.typingSoundEnabled));
  activateRenderEngine();
  if (tailPickerOpen) syncTailPickerSelection();
  scheduleAgentBubbleLayout();
}

function syncWindowInteractiveState(): void {
  const open = Boolean(menuEl && !menuEl.classList.contains('hidden'));
  void invoke('set_menu_open', { open });
}

function syncTailPickerBounds(): void {
  if (!tailPickerOpen) {
    void invoke('set_tail_picker_bounds', { bounds: null });
    return;
  }

  const stageRect = petStageEl?.getBoundingClientRect();
  const baseLeft = stageRect && stageRect.width >= 4 ? stageRect.left : 0;
  const baseTop = stageRect && stageRect.height >= 4 ? stageRect.top : 0;
  const baseW = stageRect && stageRect.width >= 4 ? stageRect.width : window.innerWidth;
  const baseH = stageRect && stageRect.height >= 4 ? stageRect.height : window.innerHeight;
  const normalized = (rect: DOMRect) => [
    (rect.left - baseLeft) / baseW,
    (rect.top - baseTop) / baseH,
    (rect.right - baseLeft) / baseW,
    (rect.bottom - baseTop) / baseH,
  ];
  if (!engine) return;
  void invoke('set_tail_picker_bounds', {
    bounds: {
      toolbar: normalized(tailPickerBarEl.getBoundingClientRect()),
      keyboard: normalized(engine.getKeyboardClientBounds()),
      closeButton: normalized(btnTailCancelEl.getBoundingClientRect()),
    },
  });
}

function syncTailPickerSelection(): void {
  const layout = getKeyboardLayout(settings.keyboardLayout);
  const visibleCount = layout.keys.filter(({ id }) => tailPickerSelection.has(id)).length;
  tailPickerTitleEl.textContent =
    tailPickerStatusOverride ?? t('toast.tail_picker_hint', { count: visibleCount });
  for (const button of tailPresetButtons) {
    const presetKeys = getTailPresetKeys(button.dataset.tailpreset ?? '', layout);
    button.setAttribute('aria-pressed', String(isTailPresetSelected(presetKeys)));
  }
  engine?.setTailPickerActive(true, tailPickerSelection);
  syncTailPickerBounds();
}

function closeContextMenu(): void {
  if (menuEl && !menuEl.classList.contains('hidden')) {
    menuEl.classList.add('hidden');
    syncWindowInteractiveState();
    syncWin7OverlayFn?.(false);
  }
  void invoke('close_context_menu');
}

function openContextMenu(clientX: number, clientY: number): void {
  if (treatModeActive) {
    cleanupTreatModeDesktop(true);
  }
  // Always pop the dedicated non-overlapping side menu window beside the cat so it NEVER blocks the pet!
  if (menuEl && !menuEl.classList.contains('hidden')) {
    menuEl.classList.add('hidden');
    syncWindowInteractiveState();
    syncWin7OverlayFn?.(false);
  }
  void invoke('open_context_menu').catch(() => {
    // Defensive fallback to inline menu if side-window creation ever fails on an unsupported WM
    void ensureInlineContextMenuMounted().then((el) => {
      if (!el) return;
      el.classList.remove('hidden');
      const mw = el.offsetWidth || 236;
      const mh = el.offsetHeight || 360;
      const left = Math.max(8, Math.min(window.innerWidth - mw - 8, clientX));
      const top = Math.max(8, Math.min(window.innerHeight - mh - 8, clientY));
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      syncWindowInteractiveState();
      syncWin7OverlayFn?.(true);
    });
  });
}

async function openTailPicker(): Promise<void> {
  if (tailPickerOpen || tailPickerLoading) return;
  if (treatModeActive) {
    cleanupTreatModeDesktop(true);
  }
  tailPickerLoading = true;
  try {
    settings = await invoke<AppSettings>('get_settings');
    tailPickerSelection = new Set(settings.tailKeyIds ?? DEFAULT_TAIL_KEY_IDS);
    tailPickerStatusOverride = null;
    tailPickerOpen = true;
    closeContextMenu();
    tailPickerBarEl.classList.remove('hidden');
    await ensureEngine2D();
    syncMenuUI();
    requestAnimationFrame(() => syncWin7OverlayFn?.(true));
  } catch (error) {
    console.error('加载自定义尾巴按键失败', error);
  } finally {
    tailPickerLoading = false;
  }
}

function closeTailPicker(): void {
  if (!tailPickerOpen || tailPickerSaving) return;
  tailPickerOpen = false;
  tailPickerStatusOverride = null;
  tailPickerSelection.clear();
  tailPickerBarEl.classList.add('hidden');
  canvas.classList.remove('tail-key-hover');
  engine?.setTailPickerActive(false);
  syncTailPickerBounds();
  activateRenderEngine();
  syncWin7OverlayFn?.(false);
}

function toggleTailKeyId(specId: string): void {
  if (tailPickerSaving) return;
  if (!tailPickerSelection.delete(specId)) tailPickerSelection.add(specId);
  tailPickerStatusOverride = null;
  syncTailPickerSelection();
}

function getTailPresetKeys(presetKey: string, { keys, totalUnits, totalRows }: KeyboardLayoutDef): KeySpec[] {
  return keys.filter((key) => {
    switch (presetKey) {
      case 'office':
        return key.id === 'enter' || key.id === 'space';
      case 'rightFn':
        return ARROW_KEY_IDS.has(key.id) || key.id === 'numlk' || key.id.startsWith('np_');
      case 'edgeMods': {
        const top = key.rowY ?? key.row;
        const bottom = top + (key.rowSpan ?? 1);
        return key.uStart === 0 || key.uStart + key.uWidth >= totalUnits - 0.001 ||
          top === 0 || bottom >= totalRows - 0.001;
      }
      default:
        return false;
    }
  });
}

function isTailPresetSelected(keys: KeySpec[]): boolean {
  return keys.length > 0 && keys.every(({ id }) => tailPickerSelection.has(id));
}

function applyTailPreset(presetKey: string): void {
  if (tailPickerSaving) return;
  if (presetKey === 'clear') {
    tailPickerSelection.clear();
  } else {
    const presetKeys = getTailPresetKeys(presetKey, getKeyboardLayout(settings.keyboardLayout));
    if (isTailPresetSelected(presetKeys)) {
      for (const { id } of presetKeys) tailPickerSelection.delete(id);
    } else {
      for (const { id } of presetKeys) tailPickerSelection.add(id);
    }
  }
  tailPickerStatusOverride = null;
  syncTailPickerSelection();
}

async function confirmTailPicker(): Promise<void> {
  if (!tailPickerOpen || tailPickerSaving) return;
  tailPickerSaving = true;
  btnTailDoneEl.disabled = true;
  btnTailCancelEl.disabled = true;
  try {
    settings = await invoke<AppSettings>('save_tail_picker_selection', {
      keyIds: [...tailPickerSelection],
    });
  } catch (error) {
    console.error('保存自定义尾巴按键失败', error);
    tailPickerStatusOverride = '保存失败，请重试';
    syncTailPickerSelection();
    return;
  } finally {
    tailPickerSaving = false;
    btnTailDoneEl.disabled = false;
    btnTailCancelEl.disabled = false;
  }
  closeTailPicker();
  syncMenuUI();
}

async function applySettingsPatch(patch: Partial<AppSettings>): Promise<void> {
  const seq = ++settingsPatchSeq;
  settings = { ...settings, ...patch };
  syncMenuUI();
  const updated = await invoke<AppSettings>('update_settings', { patch: settings });
  if (seq !== settingsPatchSeq) return;
  settings = updated;
  syncMenuUI();
}

async function copyMcpConfig(): Promise<void> {
  const hint = document.getElementById('mcp-copy-hint');
  try {
    const jsonText = await invoke<string>('get_mcp_config');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(jsonText);
    } else {
      const ta = document.createElement('textarea');
      ta.value = jsonText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.mcp_hint');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy MCP config:', err);
  }
}

async function copyAgentHooksConfig(): Promise<void> {
  const hint = document.getElementById('hooks-copy-hint');
  try {
    const jsonText = await invoke<string>('get_agent_hooks_config');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(jsonText);
    } else {
      const ta = document.createElement('textarea');
      ta.value = jsonText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.hooks_hint');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy Agent hooks config:', err);
  }
}

async function createDesktopShortcut(): Promise<void> {
  const hint = document.getElementById('shortcut-hint');
  try {
    await invoke<string>('create_desktop_shortcut');
    if (hint) {
      hint.textContent = t('menu.created_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = 'BudingCat';
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to create desktop shortcut:', err);
  }
}

function setUpdateHint(text: string, mode: 'default' | 'ready' | 'error' = 'default'): void {
  const hint = document.getElementById('update-hint');
  if (!hint) return;
  hint.textContent = text;
  hint.classList.remove('update-ready', 'update-error');
  if (mode === 'ready') hint.classList.add('update-ready');
  else if (mode === 'error') hint.classList.add('update-error');
}

function formatAvailableUpdateText(info: UpdateInfo): string {
  const ver = info.latestVersion;
  return window.innerWidth < 250 ? `⬆ v${ver}` : `✨ ${t('toast.available', { ver })}`;
}

function formatLockedToastText(_startup = false): string {
  if (window.innerWidth < 260) {
    return '🔒';
  }
  return isMacPlatform() ? `🔒 ${t('toast.locked_macos')}` : `🔒 ${t('toast.locked_windows')}`;
}

function formatAdminGameToastText(): string {
  if (window.innerWidth < 260) {
    return '🛡️';
  }
  return `🛡️ ${t('toast.game_admin_hint')}`;
}

function isAdminHintDismissed(): boolean {
  try {
    return window.localStorage.getItem(ADMIN_HINT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveAdminHintDismissed(): void {
  try {
    window.localStorage.setItem(ADMIN_HINT_DISMISSED_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

function showPendingUpdateToast(): boolean {
  if (
    updateBusy ||
    !latestUpdateInfo?.hasUpdate ||
    dismissedVersion === latestUpdateInfo.latestVersion
  ) {
    return false;
  }
  showUpdateToast(formatAvailableUpdateText(latestUpdateInfo), {
    showOpen: true,
    kind: 'update',
  });
  return true;
}

function hideUpdateToast(restorePendingUpdate = false): void {
  if (toastAutoHideTimer !== null) {
    window.clearTimeout(toastAutoHideTimer);
    toastAutoHideTimer = null;
  }
  const prevKind = currentToastKind;
  currentToastKind = null;
  if (
    restorePendingUpdate &&
    (prevKind === 'transient' || prevKind === 'admin') &&
    showPendingUpdateToast()
  ) {
    return;
  }
  if (!updateToastEl.classList.contains('hidden')) {
    updateToastEl.classList.add('hidden');
    void invoke('set_update_banner_open', { open: false });
    syncWin7OverlayFn?.(false);
  }
}

function showUpdateToast(
  text: string,
  options: {
    showInstall?: boolean;
    showUnlock?: boolean;
    showAdmin?: boolean;
    adminLabel?: string;
    showOpen?: boolean;
    autoHideMs?: number;
    busy?: boolean;
    kind?: 'update' | 'admin' | 'transient';
  } = {},
): void {
  if (toastAutoHideTimer !== null) {
    window.clearTimeout(toastAutoHideTimer);
    toastAutoHideTimer = null;
  }
  currentToastKind = options.kind ?? 'transient';
  updateToastTextEl.textContent = text;
  btnToastInstallEl.classList.toggle('hidden', !options.showInstall);
  btnToastInstallEl.disabled = Boolean(options.busy);
  btnToastUnlockEl.classList.toggle('hidden', !options.showUnlock);
  if (btnToastAdminEl) {
    btnToastAdminEl.textContent = options.adminLabel ?? t('toast.btn_admin');
    btnToastAdminEl.classList.toggle('hidden', !options.showAdmin);
  }
  btnToastOpenEl.classList.toggle('hidden', !options.showOpen);
  updateToastEl.classList.remove('hidden');
  void invoke('set_update_banner_open', { open: true });
  requestAnimationFrame(() => syncWin7OverlayFn?.(false));

  if (options.autoHideMs && options.autoHideMs > 0) {
    toastAutoHideTimer = window.setTimeout(() => {
      hideUpdateToast(true);
    }, options.autoHideMs);
  }
}

function handleUpdateProgressEvent(ev: UpdateProgressEvent, fromManual = false): void {
  if (ev.info) {
    latestUpdateInfo = ev.info;
    appVersion = ev.info.currentVersion || appVersion;
  }

  switch (ev.stage) {
    case 'checking':
      updateBusy = true;
      setUpdateHint(t('menu.checking_short'));
      showUpdateToast(t('toast.checking'), { busy: true, kind: 'transient' });
      break;
    case 'available':
      updateBusy = false;
      if (latestUpdateInfo?.hasUpdate) {
        const ver = latestUpdateInfo.latestVersion;
        setUpdateHint(`⬆ v${ver}`, 'ready');
        if (fromManual || dismissedVersion !== ver) {
          showUpdateToast([formatAvailableUpdateText(latestUpdateInfo), latestUpdateInfo.notesSummary]
            .filter(Boolean).join(' · '), {
            showOpen: true,
            kind: 'update',
          });
        }
      }
      break;
    case 'up_to_date':
      updateBusy = false;
      setUpdateHint(`✓ v${appVersion}`);
      showUpdateToast(`✓ ${t('toast.up_to_date', { ver: appVersion })}`, { autoHideMs: 2600, kind: 'transient' });
      break;
    case 'unavailable':
      updateBusy = false;
      setUpdateHint(t('menu.check_update', { ver: appVersion }));
      showUpdateToast(t('toast.release_unavailable'), { autoHideMs: 4200, kind: 'transient' });
      break;
  }
}

async function triggerManualUpdateCheck(): Promise<void> {
  if (updateBusy) return;
  if (latestUpdateInfo?.hasUpdate) {
    await invoke('open_release_page', { url: latestUpdateInfo.releaseUrl });
    return;
  }
  updateBusy = true;
  setUpdateHint(t('menu.checking_short'));
  closeContextMenu();
  showUpdateToast(t('toast.checking'), { busy: true });
  try {
    const info = await invoke<UpdateInfo>('check_for_update');
    handleUpdateProgressEvent(
      {
        stage: info.hasUpdate ? 'available' : 'up_to_date',
        message: info.hasUpdate
          ? t('toast.available', { ver: info.latestVersion })
          : t('toast.up_to_date', { ver: info.currentVersion }),
        info,
      },
      true,
    );
  } catch {
    handleUpdateProgressEvent({ stage: 'unavailable', message: '', info: null }, true);
  }
}

async function bootstrap(): Promise<void> {
  try {
    const [loadedSettings, loadedCats, loadedVer, resolvedLoc, loadedAdmin] = await Promise.all([
      invoke<AppSettings>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<string>('get_app_version'),
      invoke<string>('get_resolved_locale').catch(() => ''),
      invoke<{ supported: boolean; elevated: boolean }>('get_admin_status').catch(() => ({
        supported: false,
        elevated: false,
      })),
    ]);
    deskSkinRegistry.setExternal(await invoke<unknown[]>('get_desk_skin_manifests').catch(() => []));
    settings = loadedSettings;
    adminStatus = loadedAdmin;
    lastKnownLockState = settings.clickThroughLocked;
    if (Array.isArray(loadedCats) && loadedCats.length > 0) {
      catList = loadedCats;
    }
    if (loadedVer) {
      appVersion = loadedVer;
      setUpdateHint(`v${appVersion}`);
    }
    if (resolvedLoc) {
      resolvedBackendLocale = resolvedLoc;
    }
    await setActiveLocaleAsync(settings.language, resolvedBackendLocale);
    onLocaleLoaded(() => {
      syncMenuUI();
    });
    syncMenuUI();
  } catch (err) {
    console.error('Failed to load settings or cats:', err);
    await setActiveLocaleAsync(settings.language, resolvedBackendLocale);
    onLocaleLoaded(() => {
      syncMenuUI();
    });
    syncMenuUI();
  }

  await listen<UpdateProgressEvent>('budingcat-update-status', (ev) => {
    handleUpdateProgressEvent(ev.payload, false);
  });

  await listen<UpdateInfo>('budingcat-update-available', ({ payload }) => {
    latestUpdateInfo = payload;
    setUpdateHint(payload.hasUpdate ? t('toast.available', { ver: payload.latestVersion })
      : t('menu.check_update', { ver: appVersion }), payload.hasUpdate ? 'ready' : 'default');
  });

  btnToastUnlockEl.addEventListener('click', (e) => {
    e.stopPropagation();
    hideUpdateToast(false);
    void applySettingsPatch({ clickThroughLocked: false });
  });

  btnToastAdminEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    hideUpdateToast(false);
    void invoke('restart_as_admin');
  });

  btnToastOpenEl.addEventListener('click', (e) => {
    e.stopPropagation();
    const url = latestUpdateInfo?.releaseUrl;
    if (url) void invoke('open_release_page', { url });
  });

  btnToastCloseEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentToastKind === 'update' && latestUpdateInfo?.hasUpdate) {
      dismissedVersion = latestUpdateInfo.latestVersion;
      saveDismissedVersion(latestUpdateInfo.latestVersion);
      hideUpdateToast(false);
    } else if (currentToastKind === 'admin') {
      saveAdminHintDismissed();
      hideUpdateToast(true);
    } else {
      hideUpdateToast(true);
    }
  });

  window.addEventListener('resize', () => {
    if (
      !updateToastEl.classList.contains('hidden') &&
      currentToastKind === 'update' &&
      latestUpdateInfo?.hasUpdate &&
      !updateBusy
    ) {
      updateToastTextEl.textContent = formatAvailableUpdateText(latestUpdateInfo);
    }
  });

  if (isMacPlatform()) {
    await listen<boolean>('budingcat-trackpad-unavailable', (ev) => {
      padUnavailable = ev.payload;
      syncMenuUI();
    });
    padUnavailable = await invoke<boolean>('trackpad_unavailable').catch(() => false);
    syncMenuUI();
  }

  bindInlineMenuSliderListeners = () => {
  if (scaleSliderEl) {
    const slider = scaleSliderEl;
    slider.addEventListener('pointerdown', () => {
      sliderDragging = true;
    });
    slider.addEventListener('input', () => {
      sliderDragging = true;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(slider.value) / 100));
      updateScaleSliderVisual(nextScale);
      engine?.setRenderScale(nextScale);
    });
    const commitSliderScale = () => {
      sliderDragging = false;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(slider.value) / 100));
      void applySettingsPatch({ scale: nextScale });
    };
    slider.addEventListener('change', commitSliderScale);
    slider.addEventListener('pointerup', () => {
      sliderDragging = false;
    });
  }

  if (scaleValueEl) {
    scaleValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      sliderDragging = false;
      updateScaleSliderVisual(1.0);
      void applySettingsPatch({ scale: 1.0 });
    });
  }

  if (opacitySliderEl) {
    const slider = opacitySliderEl;
    slider.addEventListener('pointerdown', () => {
      opacitySliderDragging = true;
      setOpacityDraggingClass(true);
      setHoverFadeState(false, true);
    });
    slider.addEventListener('input', () => {
      opacitySliderDragging = true;
      setOpacityDraggingClass(true);
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(slider.value) / 100));
      previewOpacityOverride = nextOpacity;
      updateOpacitySliderVisual(nextOpacity);
      applyPetOpacity(nextOpacity);
      void invoke('preview_opacity', { opacity: nextOpacity }).catch(() => {});
    });
    const commitSliderOpacity = () => {
      opacitySliderDragging = false;
      previewOpacityOverride = null;
      setOpacityDraggingClass(false);
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(slider.value) / 100));
      void applySettingsPatch({ opacity: nextOpacity });
    };
    slider.addEventListener('change', commitSliderOpacity);
    slider.addEventListener('pointerup', () => {
      opacitySliderDragging = false;
      setOpacityDraggingClass(false);
    });
  }

  if (opacityValueEl) {
    opacityValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      opacitySliderDragging = false;
      previewOpacityOverride = null;
      setOpacityDraggingClass(false);
      updateOpacitySliderVisual(1.0);
      applyPetOpacity(1.0);
      void invoke('preview_opacity', { opacity: 1.0 }).catch(() => {});
      void applySettingsPatch({ opacity: 1.0 });
    });
  }

  if (volumeSliderEl) {
    const slider = volumeSliderEl;
    slider.addEventListener('pointerdown', () => {
      volumeSliderDragging = true;
    });
    slider.addEventListener('input', () => {
      volumeSliderDragging = true;
      const nextVol = Math.max(0, Math.min(1, Number(slider.value) / 100));
      const nextMuted = nextVol <= 0.001;
      updateVolumeSliderVisual(nextVol, nextMuted);
      catAudio.setMasterVolume(nextVol);
      catAudio.setMuted(nextMuted);
    });
    const commitSliderVolume = () => {
      volumeSliderDragging = false;
      const nextVol = Math.max(0, Math.min(1, Number(slider.value) / 100));
      const nextMuted = nextVol <= 0.001;
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: nextMuted });
    };
    slider.addEventListener('change', commitSliderVolume);
    slider.addEventListener('pointerup', () => {
      volumeSliderDragging = false;
    });
  }

  if (volumeValueEl) {
    volumeValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      volumeSliderDragging = false;
      const curVol = normalizeVolume(settings.soundVolume);
      const currentlyMuted = Boolean(settings.soundMuted) || curVol <= 0.001;
      const nextVol = currentlyMuted ? (curVol <= 0.001 ? 1.0 : curVol) : 1.0;
      updateVolumeSliderVisual(nextVol, false);
      catAudio.setMasterVolume(nextVol);
      catAudio.setMuted(false);
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: false });
    });
  }
  };

  await listen<AppSettings>('budingcat-settings', (ev) => {
    if (previewOpacityOverride === null && lastKnownLockState === ev.payload.clickThroughLocked &&
        JSON.stringify(settings) === JSON.stringify(ev.payload)) return;
    const prevLock = lastKnownLockState;
    previewOpacityOverride = null;
    settings = ev.payload;
    lastKnownLockState = settings.clickThroughLocked;
    syncMenuUI();
    if (prevLock !== null && prevLock !== settings.clickThroughLocked) {
      if (settings.clickThroughLocked) {
        showUpdateToast(formatLockedToastText(false), {
          showUnlock: true,
          autoHideMs: 4200,
          kind: 'transient',
        });
      } else {
        showUpdateToast(
          window.innerWidth < 260 ? '🔓' : `🔓 ${t('toast.unlocked')}`,
          { autoHideMs: 2200, kind: 'transient' },
        );
      }
    }
  });

  await listen<CatSkinConfig[]>('budingcats', (ev) => {
    if (Array.isArray(ev.payload) && ev.payload.length > 0) {
      catList = ev.payload;
      syncMenuUI();
    }
  });


  await listen<string>('budingcat-treat-reward', ({ payload }) => {
    const flavor = normalizeTreatFlavor(payload);
    agentCompanion.showTreatReward(t('menu.treat_reward', { flavor: t(`menu.treat_flavor_${flavor}`) }));
  });

  await listen<{ action?: string; flavor?: string }>('budingcat-treat-feed', (ev) => {
    if (ev.payload?.action === 'stop') {
      cleanupTreatModeDesktop(true);
    } else {
      setHoverFadeState(false, true);
      startTreatModeDesktop(ev.payload?.flavor);
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (!treatModeActive) return;
    lastTreatDomMoveAt = performance.now();
    lastTreatClientX = e.clientX;
    lastTreatClientY = e.clientY;
    getActiveTreatEngine()?.setTreatPointer(e.clientX, e.clientY, treatPointerDown);
  });

  window.addEventListener('mouseup', (e) => {
    if (!treatModeActive || e.button !== 0 || !treatPointerDown) return;
    treatPointerDown = false;
    getActiveTreatEngine()?.setTreatPointer(e.clientX, e.clientY, false);
  });

  await listen<number>('budingcat-scale-preview', (ev) => {
    if (typeof ev.payload === 'number' && Number.isFinite(ev.payload)) {
      engine?.setRenderScale(Math.max(0.2, Math.min(1.5, ev.payload)));
    }
  });

  await listen<number>('budingcat-opacity-preview', (ev) => {
    if (typeof ev.payload === 'number' && Number.isFinite(ev.payload)) {
      previewOpacityOverride = ev.payload;
      setHoverFadeState(false, true);
      setOpacityDraggingClass(true);
      if (opacityPreviewDragTimer !== null) {
        window.clearTimeout(opacityPreviewDragTimer);
      }
      opacityPreviewDragTimer = window.setTimeout(() => {
        opacityPreviewDragTimer = null;
        if (!opacitySliderDragging) {
          setOpacityDraggingClass(false);
        }
      }, 220);
      applyPetOpacity(ev.payload);
    }
  });

  await listen<{ volume?: number; muted?: boolean }>('budingcat-volume-preview', (ev) => {
    if (!ev.payload) return;
    if (typeof ev.payload.volume === 'number' && Number.isFinite(ev.payload.volume)) {
      catAudio.setMasterVolume(normalizeVolume(ev.payload.volume));
    }
    if (typeof ev.payload.muted === 'boolean') {
      catAudio.setMuted(ev.payload.muted);
    }
  });

  btnTailDoneEl.addEventListener('click', (e) => {
    e.stopPropagation();
    void confirmTailPicker();
  });

  btnTailCancelEl.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTailPicker();
  });

  window.addEventListener('resize', () => {
    if (tailPickerOpen) syncTailPickerBounds();
  });
  tailPickerBarEl.addEventListener('animationend', () => {
    if (!tailPickerOpen) return;
    syncTailPickerBounds();
    syncWin7OverlayFn?.(false);
  });

  tailPickerBarEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-tailpreset]');
    if (!btn) return;
    e.stopPropagation();
    const preset = btn.dataset.tailpreset;
    if (preset) applyTailPreset(preset);
  });

  let lastDragGlobalX: number | null = null;
  let lastDragGlobalY: number | null = null;
  let cancelPendingTapVsDrag: (() => void) | null = null;
  let completePendingTapOnGlobalMouseUp: (() => void) | null = null;
  let lastCatTapAt = 0;
  let lastAgentMouseInputAt = 0;
  let lastGlobalMouseMoveAt = 0;
  let lastPointerClientX = -1;
  let lastPointerClientY = -1;
  let lastKbKeyHover = false;
  let activeVirtualKeyVk: number | null = null;
  let virtualKeyAutoReleaseTimer: number | null = null;
  let lastVirtualKeyDownAt = 0;
  let suppressGlobalLeftMouseUp = false;

  const syncKeyboardHoverCursor = (overKey: boolean) => {
    if (overKey === lastKbKeyHover) return;
    lastKbKeyHover = overKey;
    canvas.classList.toggle('kb-key-hover', overKey);
  };

  const hitTestClickableKey = (
    clientX: number,
    clientY: number,
    altKey = false,
  ): KeySpec | null => {
    if (
      privacyActive ||
      treatModeActive ||
      tailPickerOpen ||
      nativeDragActive ||
      dragInFlight ||
      shouldUseGamepadNow()
    ) {
      return null;
    }
    if (settings.clickThroughLocked && !altOverride && !altKey) return null;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || clientX < 0 || clientY < 0) {
      return null;
    }
    const hit =
      engine?.hitTestKeyAtClientPoint(clientX, clientY) ?? null;
    return hit && hit.vkCodes.length > 0 ? hit : null;
  };

  const computeKeySoundPan = (vk: number): number => {
    const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
    const spec = resolveKeyByVk(vk, kbLayout);
    if (!spec) return 0;
    const layout = getKeyboardLayout(kbLayout);
    const centerU = spec.uStart + spec.uWidth * 0.5;
    const normX = Math.max(0, Math.min(1, centerU / layout.totalUnits));
    return (normX * 2 - 1) * 0.35;
  };

  const releaseVirtualKey = (silent = false) => {
    if (virtualKeyAutoReleaseTimer !== null) {
      window.clearTimeout(virtualKeyAutoReleaseTimer);
      virtualKeyAutoReleaseTimer = null;
    }
    const vk = activeVirtualKeyVk;
    if (vk === null) return;
    activeVirtualKeyVk = null;
    if (!silent && settings.typingSoundEnabled) {
      catAudio.playKeyUp(vk, computeKeySoundPan(vk));
    }
    engine?.onKeyUp(vk);
  };

  const pressVirtualKey = (spec: KeySpec, autoReleaseMs?: number) => {
    const vk = spec.vkCodes[0];
    if (typeof vk !== 'number') return;
    releaseVirtualKey(true);
    activeVirtualKeyVk = vk;
    lastVirtualKeyDownAt = performance.now();
    agentCompanion.notifyRealUserInput();
    if (settings.typingSoundEnabled) {
      catAudio.playKeyDown(vk, computeKeySoundPan(vk));
    }
    engine?.onKeyDown(vk, false, true);
    if (typeof autoReleaseMs === 'number' && autoReleaseMs > 0) {
      virtualKeyAutoReleaseTimer = window.setTimeout(() => {
        virtualKeyAutoReleaseTimer = null;
        releaseVirtualKey(false);
      }, autoReleaseMs);
    }
  };

  const fireCatTap = (clientX: number, clientY: number) => {
    if (engine?.finishHandover()) return;
    const now = performance.now();
    if (now - lastCatTapAt < 140) return;
    lastCatTapAt = now;
    const hitTag =
      engine?.hitTestNameTagAtClientPoint(clientX, clientY) ?? false;
    if (hitTag) {
      engine?.callCatByName();
      if (!privacyActive) {
        syncPetInteractionToLive({ kind: 'callName' });
      }
      return;
    }
    const zone =
      engine?.onCatTapAtClientPoint(clientX, clientY) ?? null;
    if (zone && !privacyActive) {
      syncPetInteractionToLive({ kind: 'tap', zone });
    }
  };

  await listen<InputEvent>('budingcat-input', (ev) => {
    const p = ev.payload;
    switch (p.kind) {
      case 'keyDown': {
        agentCompanion.notifyRealUserInput();
        if (treatModeActive && p.vk === 27) {
          cleanupTreatModeDesktop(true);
          break;
        }
        if (tailPickerOpen) {
          if (!p.repeat) {
            const spec = resolveKeyByVk(p.vk, settings.keyboardLayout);
            if (spec) {
              toggleTailKeyId(spec.id);
            }
          }
          break;
        }
        if (!p.repeat && settings.typingSoundEnabled) {
          catAudio.playKeyDown(p.vk, computeKeySoundPan(p.vk));
        }
        engine?.onKeyDown(p.vk, p.repeat);
        break;
      }
      case 'keyUp':
        if (!tailPickerOpen && settings.typingSoundEnabled) {
          catAudio.playKeyUp(p.vk, computeKeySoundPan(p.vk));
        }
        engine?.onKeyUp(p.vk);
        break;
      case 'trackpad':
        lastPadPoints = p.points;
        engine?.onTrackpad(p.points);
        break;
      case 'mouseMove': {
        const moveNow = performance.now();
        lastGlobalMouseMoveAt = moveNow;
        if (moveNow - lastAgentMouseInputAt >= 180) {
          lastAgentMouseInputAt = moveNow;
          agentCompanion.notifyRealUserInput();
        }
        if (canvas.classList.contains('pet-dragging')) {
          const hasPx = Number.isFinite(p.x) && Number.isFinite(p.y);
          const curX = hasPx ? p.x : p.nx;
          const curY = hasPx ? p.y : p.ny;
          const prevX = lastDragGlobalX;
          const prevY = lastDragGlobalY;
          lastDragGlobalX = curX;
          lastDragGlobalY = curY;
          if (prevX !== null && prevY !== null) {
            const vx = hasPx ? (curX - prevX) / 28 : (curX - prevX) * 68;
            const vy = hasPx ? (curY - prevY) / 28 : (curY - prevY) * 40;
            engine?.updateDragVelocity(vx, vy);
            if (!privacyActive) {
              syncPetInteractionToLive({ kind: 'drag', active: true, vx, vy });
            }
          }
        }
        engine?.onGlobalMouseMove(p.nx, p.ny);
        break;
      }
      case 'mouseDown':
        agentCompanion.notifyRealUserInput();
        if (
          p.button === 'left' &&
          hitTestClickableKey(lastPointerClientX, lastPointerClientY, altOverride) !== null
        ) {
          // Clicking BudingCat's own desktop keyboard triggers pure visual/audio key animation
          // without hijacking the cat's left paw onto the desk mouse or double-playing mouse click SFX.
          suppressGlobalLeftMouseUp = true;
          break;
        }
        if (settings.typingSoundEnabled) {
          catAudio.playMouseDown(p.button);
        }
        engine?.onMouseDown(p.button, p.point);
        break;
      case 'mouseUp':
        if (p.button === 'left') {
          if (treatModeActive && treatPointerDown) {
            treatPointerDown = false;
            getActiveTreatEngine()?.setTreatPointer(lastTreatClientX, lastTreatClientY, false);
          }
          // IMPORTANT: Do NOT cancel pending tap here! The global OS hook delivers `mouseUp`
          // BEFORE WebView2/WKWebView dispatches DOM `mouseup`, so cancelling killed every tap.
          // Instead, disarm the drag hold timer and complete the tap if DOM `mouseup` is dropped.
          completePendingTapOnGlobalMouseUp?.();
          if (activeVirtualKeyVk !== null && virtualKeyAutoReleaseTimer === null) {
            releaseVirtualKey(false);
          }
          if (suppressGlobalLeftMouseUp) {
            suppressGlobalLeftMouseUp = false;
            break;
          }
        }
        if (settings.typingSoundEnabled) {
          catAudio.playMouseUp(p.button);
        }
        engine?.onMouseUp(p.button);
        break;
      case 'mouseWheel':
        agentCompanion.notifyRealUserInput();
        engine?.onMouseWheel(p.delta);
        break;
      case 'privacyTyping':
        engine?.onPrivacyTyping();
        break;
    }
  });

  await listen<number | null>('budingcat-bubble-headroom-reset', (ev) => {
    const nextEpoch = typeof ev.payload === 'number' && Number.isFinite(ev.payload) ? ev.payload : undefined;
    resetBubbleHeadroomCss(nextEpoch);
    engine?.resize();
    scheduleAgentBubbleLayout();
  });

  await listen<boolean>('budingcat-privacy', (ev) => {
    privacyActive = Boolean(ev.payload);
    if (privacyActive) {
      setHoverFadeState(false, true);
      releaseVirtualKey(true);
      syncKeyboardHoverCursor(false);
      if (treatModeActive) {
        cleanupTreatModeDesktop(true);
      }
    }
    engine?.setPrivacyMode(privacyActive);
    agentCompanion.setPrivacyMode(privacyActive);
  });

  const cleanupTransientPetOverlays = () => {
    setHoverFadeState(false, true);
    releaseVirtualKey(true);
    syncKeyboardHoverCursor(false);
    if (treatModeActive) {
      cleanupTreatModeDesktop(true);
    }
    if (tailPickerOpen) {
      closeTailPicker();
    }
    if (menuEl && !menuEl.classList.contains('hidden')) {
      closeContextMenu();
    }
  };

  await listen<boolean>('budingcat-pet-visibility', (ev) => {
    if (!Boolean(ev.payload)) {
      cleanupTransientPetOverlays();
    }
  });

  await listen<boolean>('budingcat-pause-guard', (ev) => {
    if (Boolean(ev.payload)) {
      cleanupTransientPetOverlays();
    }
  });

  await listen<boolean>('budingcat-display-sleep', (ev) => {
    const sleeping = Boolean(ev.payload);
    if (displaySleeping === sleeping) return;
    displaySleeping = sleeping;
    engine?.setDisplaySleeping(sleeping);
    if (!sleeping) {
      catAudio.onSystemResume();
    }
  });

  await listen<AgentCompanionEvent>('budingcat-agent-event', (ev) => {
    agentCompanion.handleEvent(ev.payload);
  });

  await listen('budingcat-open-tail-picker', () => {
    closeContextMenu();
    void openTailPicker();
  });

  await listen<PetInteractionEvent>('budingcat-pet-interaction', (ev) => {
    if (!ev.payload || privacyActive) return;
    const target = engine;
    if (target) {
      applyPetInteraction(target, ev.payload);
    }
  });

  await listen<string>('budingcat-peek-edge', (ev) => {
    const raw = ev.payload;
    const edge: PeekEdge = raw === 'left' || raw === 'right' ? raw : 'none';
    setAllPeekEdge(edge);
    scheduleAgentBubbleLayout();
  });

  await listen<string>('budingcat-peek-preview', (ev) => {
    const raw = ev.payload;
    const edge: PeekEdge = raw === 'left' || raw === 'right' ? raw : 'none';
    setAllPeekPreview(edge);
  });

  await listen<{ clientX?: number; clientY?: number }>('budingcat-native-tap', (ev) => {
    if (treatModeActive || tailPickerOpen || nativeDragActive || dragInFlight) return;
    if (settings.clickThroughLocked && !altOverride) return;
    if (engine?.finishHandover()) return;
    const cx = Number(ev.payload?.clientX);
    const cy = Number(ev.payload?.clientY);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    // Wait briefly so any normal DOM mousedown/mouseup runs first; deduplicated cleanly.
    window.setTimeout(() => {
      if (treatModeActive || tailPickerOpen || nativeDragActive || dragInFlight) return;
      if (settings.clickThroughLocked && !altOverride) return;
      if (performance.now() - lastVirtualKeyDownAt < 380) return;
      const keyHit = hitTestClickableKey(cx, cy, altOverride);
      if (keyHit) {
        pressVirtualKey(keyHit, 110);
        return;
      }
      fireCatTap(cx, cy);
    }, 32);
  });

  void getCurrentWindow().onMoved(() => {
    if (agentCompanion.getActiveSessionCount() > 0) scheduleAgentBubbleLayout();
  }).catch(() => {});

  await listen<boolean>('budingcat-native-drag', (ev) => {
    const active = Boolean(ev.payload);
    nativeDragActive = active;
    if (!active) refreshBubbleHeadroomAfterDrag();
    if (active) {
      setHoverFadeState(false, true);
      // macOS unfocused first-click fallback claimed this drag directly in Rust:
      // cancel any armed JS tap detector and enter scruff-lift + velocity sway seamlessly!
      cancelPendingTapVsDrag?.();
      lastDragGlobalX = null;
      lastDragGlobalY = null;
      canvas.classList.add('pet-dragging');
      setAllPeekPreview('none');
      if (currentPeekEdge !== 'none' || (engine?.getPeekEdge() ?? 'none') !== 'none') {
        setAllPeekEdge('none');
        scheduleAgentBubbleLayout();
      }
      engine?.setDragging(true);
      if (!privacyActive) syncPetInteractionToLive({ kind: 'drag', active: true });
    } else if (!dragInFlight) {
      lastDragGlobalX = null;
      lastDragGlobalY = null;
      canvas.classList.remove('pet-dragging');
      engine?.setDragging(false);
      engine?.onMouseUp('left');
      syncPetInteractionToLive({ kind: 'drag', active: false });
    }
  });

  try {
    const [activeGame, activeGpuEco] = await Promise.all([
      invoke<boolean>('get_game_active'),
      invoke<boolean>('get_gpu_eco_active').catch(() => false),
    ]);
    gameActive = Boolean(activeGame);
    gpuEcoActive = Boolean(activeGpuEco) || gameActive;
    const wearNow = shouldWearHeadphonesNow();
    engine?.setGameActive(gameActive || gpuEcoActive);
    engine?.setHeadphones(wearNow);
    scheduleAgentBubbleLayout();
  } catch {
    // non-Tauri or older backend
  }

  try {
    tabletActive = await invoke<boolean>('get_tablet_active');
    const useTablet = shouldUseTabletNow();
    engine?.setTabletActive(useTablet);
  } catch {
    // non-Tauri or older backend
  }

  await listen<{ active?: boolean; source?: string | null }>('budingcat-tablet-active', (ev) => {
    tabletActive = Boolean(ev.payload?.active);
    const useTablet = shouldUseTabletNow();
    engine?.setTabletActive(useTablet);
  });

  try {
    gamepadActive = await invoke<boolean>('get_gamepad_active');
    const useGp = shouldUseGamepadNow();
    engine?.setGamepadActive(useGp);
    const wearNow = shouldWearHeadphonesNow();
    engine?.setHeadphones(wearNow);
    scheduleAgentBubbleLayout();
  } catch {
    // non-Tauri or older backend
  }

  await listen<{
    active?: boolean;
    lx: number;
    ly: number;
    rx: number;
    ry: number;
    lt: number;
    rt: number;
    buttons: number;
  }>('budingcat-gamepad', (ev) => {
    const p = ev.payload;
    if (!p) return;
    const prevActive = gamepadActive;
    gamepadActive = Boolean(p.active);
    if (gamepadActive !== prevActive) {
      const useGp = shouldUseGamepadNow();
      engine?.setGamepadActive(useGp);
      const wearNow = shouldWearHeadphonesNow();
      engine?.setHeadphones(wearNow);
    }
    if (shouldUseGamepadNow()) {
      agentCompanion.notifyRealUserInput();
      engine?.onGamepadState(p);
    }
  });

  await listen<{ active?: boolean; gameName?: string | null; needsAdmin?: boolean; gpuEco?: boolean }>('budingcat-game-active', (ev) => {
    gameActive = Boolean(ev.payload?.active);
    gpuEcoActive = Boolean(ev.payload?.gpuEco) || gameActive;
    const wearNow = shouldWearHeadphonesNow();
    engine?.setGameActive(gameActive || gpuEcoActive);
    engine?.setHeadphones(wearNow);
    scheduleAgentBubbleLayout();

    if (
      isWindowsPlatform() &&
      gameActive &&
      ev.payload?.needsAdmin &&
      !updateBusy &&
      !adminHintShownThisSession &&
      !isAdminHintDismissed()
    ) {
      adminHintShownThisSession = true;
      showUpdateToast(formatAdminGameToastText(), {
        showAdmin: true,
        autoHideMs: 14000,
        kind: 'admin',
      });
    }
  });

  let lastPetHover = false;
  let prevInsideWindow = false;
  let prevOverCat = false;
  let prevAltOverride = false;
  let prevNearLocalGaze = false;
  await listen<WindowCursorInfo>('budingcat-cursor', (ev) => {
    const c = ev.payload;
    const nextAltOverride = Boolean(c.altOverride);
    const nextHoverFade = Boolean(c.hoverFade);
    const altChanged = nextAltOverride !== prevAltOverride;
    altOverride = nextAltOverride;
    setHoverFadeState(nextHoverFade, nextAltOverride);

    let handledInside = false;
    if (c.insideWindow && !nextHoverFade) {
      const target = canvas;
      const rect = target.getBoundingClientRect();
      if (rect.width >= 4 && rect.height >= 4) {
        handledInside = true;
        const cx = rect.left + c.relX * rect.width;
        const cy = rect.top + c.relY * rect.height;
        lastPointerClientX = cx;
        lastPointerClientY = cy;
        if (treatModeActive && performance.now() - lastTreatDomMoveAt > 60) {
          lastTreatClientX = cx;
          lastTreatClientY = cy;
          getActiveTreatEngine()?.setTreatPointer(cx, cy, treatPointerDown);
        }
        syncKeyboardHoverCursor(hitTestClickableKey(cx, cy, altOverride) !== null);
      }
    }
    if (!handledInside && (prevInsideWindow || lastPointerClientX !== -1 || lastPointerClientY !== -1)) {
      lastPointerClientX = -1;
      lastPointerClientY = -1;
      syncKeyboardHoverCursor(false);
    }

    // In default 'screen' eye-gaze mode, `budingcat-input` mouseMove already drives global eye gaze
    // once the cursor is outside the pet's local-gaze blend halo (dist > 0.82). Skip redundant
    // `onWindowCursor` calls & wakeRendering() while drafting/working far away from the pet (#152),
    // unless global `mouseMove` is silent (> 1.5s, e.g. missing XRecord) so eye tracking stays live.
    const nearLocalGaze = Math.hypot(c.relX - 0.5, c.relY - 0.42) <= 0.9;
    const globalMouseSilent = performance.now() - lastGlobalMouseMoveAt > 1500;
    const needsWindowCursor =
      settings.eyeGazeMode === 'window' ||
      globalMouseSilent ||
      c.insideWindow ||
      prevInsideWindow ||
      c.overCat ||
      prevOverCat ||
      nextAltOverride ||
      altChanged ||
      nearLocalGaze ||
      prevNearLocalGaze;
    if (needsWindowCursor) {
      engine?.onWindowCursor(c.relX, c.relY, c.overCat);
      if (c.insideWindow || prevInsideWindow) syncNativeHeadBounds();
    }

    prevInsideWindow = handledInside;
    prevOverCat = Boolean(c.overCat);
    prevAltOverride = nextAltOverride;
    prevNearLocalGaze = nearLocalGaze;

    const interactive = (!settings.clickThroughLocked || altOverride) && !nextHoverFade;
    const petHover = c.overCat && interactive;
    if (petHover !== lastPetHover) {
      lastPetHover = petHover;
      canvas.classList.toggle('pet-hover', petHover);
    }
  });

  const handleCanvasMouseMove = (e: MouseEvent) => {
    lastPointerClientX = e.clientX;
    lastPointerClientY = e.clientY;
    if (tailPickerOpen) {
      const hit = engine?.hitTestKeyAtClientPoint(e.clientX, e.clientY) ?? null;
      engine?.setTailPickerHover(hit ? hit.id : null);
      canvas.classList.toggle('tail-key-hover', Boolean(hit));
      syncKeyboardHoverCursor(false);
      return;
    }
    syncKeyboardHoverCursor(hitTestClickableKey(e.clientX, e.clientY, e.altKey) !== null);
  };

  const handleCanvasMouseLeave = () => {
    lastPointerClientX = -1;
    lastPointerClientY = -1;
    syncKeyboardHoverCursor(false);
    if (tailPickerOpen) {
      engine?.setTailPickerHover(null);
      canvas.classList.remove('tail-key-hover');
    }
  };

  canvas.addEventListener('mousemove', handleCanvasMouseMove);
  canvas.addEventListener('mouseleave', handleCanvasMouseLeave);

  // Left-click: quick tap (< 6px / < 320ms) pokes nose/tail/chin/head; drag >= 6px enters scruffed drag mode!
  const runPetWindowDrag = async () => {
    if (dragInFlight) return;
    releaseVirtualKey(true);
    syncKeyboardHoverCursor(false);
    dragInFlight = true;
    lastDragGlobalX = null;
    lastDragGlobalY = null;
    canvas.classList.add('pet-dragging');
    // Let the native drag handler atomically clear
    // `state.peek_edge` so `pulled_from_edge` suppression has zero IPC race conditions.
    const wasPeeking =
      currentPeekEdge !== 'none' ||
      (engine?.getPeekEdge() ?? 'none') !== 'none';
    setAllPeekPreview('none');
    if (wasPeeking) {
      setAllPeekEdge('none');
      scheduleAgentBubbleLayout();
    }
    engine?.setDragging(true);
    if (!privacyActive) syncPetInteractionToLive({ kind: 'drag', active: true });
    let usedFallbackDrag = false;
    try {
      // Native drag owns the dragging state. Set it here only for the WebView fallback.
      const nativeHandled = await invoke<boolean>('start_pet_drag').catch(() => false);
      if (!nativeHandled) {
        usedFallbackDrag = true;
        if (wasPeeking) {
          void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
        }
        await invoke('set_dragging', { dragging: true }).catch(() => {});
        await getCurrentWindow().startDragging();
      }
    } finally {
      if (usedFallbackDrag) {
        await invoke('set_dragging', { dragging: false }).catch(() => {});
      }
      dragInFlight = false;
      refreshBubbleHeadroomAfterDrag();
      lastDragGlobalX = null;
      lastDragGlobalY = null;
      canvas.classList.remove('pet-dragging');
      engine?.setDragging(false);
      engine?.onMouseUp('left');
      syncPetInteractionToLive({ kind: 'drag', active: false });
      void invoke<string>('sync_peek_edge_after_drag')
        .then((raw) => {
          const edge: PeekEdge = raw === 'left' || raw === 'right' ? raw : 'none';
          setAllPeekEdge(edge);
          refreshBubbleHeadroomAfterDrag();
          return invoke('save_window_pos');
        })
        .catch(() => {
          refreshBubbleHeadroomAfterDrag();
          void invoke('save_window_pos').catch(() => {});
        });
    }
  };
  const handleCanvasMouseDown = async (e: MouseEvent) => {
    if (e.button !== 0) return;
    closeContextMenu();
    if (treatModeActive) {
      e.preventDefault();
      e.stopPropagation();
      treatPointerDown = true;
      lastTreatDomMoveAt = performance.now();
      lastTreatClientX = e.clientX;
      lastTreatClientY = e.clientY;
      getActiveTreatEngine()?.setTreatPointer(e.clientX, e.clientY, true);
      return;
    }
    if (tailPickerOpen) {
      const hit = engine?.hitTestKeyAtClientPoint(e.clientX, e.clientY) ?? null;
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        toggleTailKeyId(hit.id);
        return;
      }
    }
    if (settings.clickThroughLocked && !altOverride && !e.altKey) return;
    if (nativeDragActive || dragInFlight) return;
    if (engine?.finishHandover()) {
      e.preventDefault();
      return;
    }

    const downX = e.clientX;
    const downY = e.clientY;
    const downAt = performance.now();

    // Direct desktop keyboard click: animates keycap depression, paw/tail strike, bubble & typing SFX
    // without injecting any real OS keystroke! Moving >= 6px seamlessly transitions into pet drag.
    const clickedKey = hitTestClickableKey(downX, downY, e.altKey);
    if (clickedKey) {
      e.preventDefault();
      pressVirtualKey(clickedKey);
      const DRAG_THRESHOLD_PX = 6;
      let settled = false;
      const cleanupKeyClick = () => {
        window.removeEventListener('mousemove', onKeyMove);
        window.removeEventListener('mouseup', onKeyUp);
        if (cancelPendingTapVsDrag === onKeyCancel) cancelPendingTapVsDrag = null;
        if (completePendingTapOnGlobalMouseUp === onKeyGlobalUp) {
          completePendingTapOnGlobalMouseUp = null;
        }
      };
      const onKeyMove = (ev: MouseEvent) => {
        if (settled) return;
        if (Math.hypot(ev.clientX - downX, ev.clientY - downY) >= DRAG_THRESHOLD_PX) {
          settled = true;
          cleanupKeyClick();
          releaseVirtualKey(true);
          if (!nativeDragActive) void runPetWindowDrag();
        }
      };
      const onKeyUp = () => {
        if (settled) return;
        settled = true;
        cleanupKeyClick();
        releaseVirtualKey(false);
      };
      const onKeyGlobalUp = () => {
        if (settled) return;
        settled = true;
        cleanupKeyClick();
        releaseVirtualKey(false);
      };
      const onKeyCancel = () => {
        if (settled) return;
        settled = true;
        cleanupKeyClick();
        releaseVirtualKey(true);
      };
      cancelPendingTapVsDrag?.();
      cancelPendingTapVsDrag = onKeyCancel;
      completePendingTapOnGlobalMouseUp = onKeyGlobalUp;
      window.addEventListener('mousemove', onKeyMove);
      window.addEventListener('mouseup', onKeyUp);
      return;
    }

    // On Windows & macOS (native 120Hz start_pet_drag), wait up to 6px movement or 320ms hold
    // to cleanly separate Tap (boop nose/head or poke tail) vs Scruff Drag!
    const DRAG_THRESHOLD_PX = 6;
    const TAP_MAX_MS = 320;
    let settled = false;
    let holdTimer: number | null = null;
    let globalUpFallbackTimer: number | null = null;

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (globalUpFallbackTimer !== null) {
        window.clearTimeout(globalUpFallbackTimer);
        globalUpFallbackTimer = null;
      }
      if (cancelPendingTapVsDrag === onCancel) {
        cancelPendingTapVsDrag = null;
      }
      if (completePendingTapOnGlobalMouseUp === onGlobalUp) {
        completePendingTapOnGlobalMouseUp = null;
      }
    };

    const beginDrag = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (nativeDragActive) return;
      void runPetWindowDrag();
    };

    const onMove = (ev: MouseEvent) => {
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) >= DRAG_THRESHOLD_PX) {
        beginDrag();
      }
    };

    const onUp = (ev: MouseEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (nativeDragActive) return;
      const dt = performance.now() - downAt;
      const dist = Math.hypot(ev.clientX - downX, ev.clientY - downY);
      if (dist < DRAG_THRESHOLD_PX && dt <= TAP_MAX_MS) {
        fireCatTap(downX, downY);
      }
    };

    const onGlobalUp = () => {
      if (settled) return;
      // Left button is already released at OS level: disarm drag hold immediately!
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (globalUpFallbackTimer !== null) return;
      const dt = performance.now() - downAt;
      globalUpFallbackTimer = window.setTimeout(() => {
        globalUpFallbackTimer = null;
        if (settled) return;
        settled = true;
        cleanup();
        if (!nativeDragActive && !dragInFlight && dt <= TAP_MAX_MS) {
          fireCatTap(downX, downY);
        }
      }, 28);
    };

    const onCancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
    };

    cancelPendingTapVsDrag?.();
    cancelPendingTapVsDrag = onCancel;
    completePendingTapOnGlobalMouseUp = onGlobalUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    holdTimer = window.setTimeout(beginDrag, TAP_MAX_MS);
  };
  canvas.addEventListener('mousedown', handleCanvasMouseDown);
  const handleCanvasContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    if (treatModeActive) {
      cleanupTreatModeDesktop(true);
      return;
    }
    if (tailPickerSaving) return;
    if (tailPickerOpen) {
      closeTailPicker();
    }
    if (settings.clickThroughLocked && !altOverride && !e.altKey) return;
    openContextMenu(e.clientX, e.clientY);
  };
  canvas.addEventListener('contextmenu', handleCanvasContextMenu);
  const handleCanvasDblClick = () => {
    if (currentPeekEdge !== 'none' || (engine?.getPeekEdge() ?? 'none') !== 'none') {
      setAllPeekEdge('none');
      scheduleAgentBubbleLayout();
      void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
    }
  };
  canvas.addEventListener('dblclick', handleCanvasDblClick);

  // Cross-platform browser accelerator blocker for macOS WKWebView
  window.addEventListener(
    'keydown',
    (e) => {
      if (tailPickerOpen) return;
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const isReload = e.key === 'F5' || (mod && k === 'r');
      const isBrowserChrome = mod && (k === 'p' || k === 'f' || k === 'g' || k === '+' || k === '-' || k === '=' || k === '0');
      const isHistoryNav = e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight');
      if (isReload || isBrowserChrome || isHistoryNav) {
        e.preventDefault();
      }
    },
    true,
  );

  // Side menu window auto-closes on its own focus loss; do NOT close on main blur (clicking the menu blurs main!)
  window.addEventListener('keydown', (e) => {
    if (tailPickerOpen) {
      // Enter and Space can be selected without activating the focused toolbar button.
      e.preventDefault();
    } else if (
      e.key === 'Escape' &&
      !e.isComposing &&
      !nameTagComposing &&
      document.activeElement !== nameTagInputEl
    ) {
      if (treatModeActive) {
        cleanupTreatModeDesktop(true);
      } else {
        closeContextMenu();
      }
    }
  });

  const commitFallbackNameTagInput = (immediate: boolean) => {
    if (!nameTagInputEl) return;
    if (nameTagClearBtnEl) {
      nameTagClearBtnEl.classList.toggle('hidden', nameTagInputEl.value.trim().length === 0);
    }
    if (nameTagDebounceTimer !== null) {
      window.clearTimeout(nameTagDebounceTimer);
      nameTagDebounceTimer = null;
    }
    const flush = () => {
      nameTagDebounceTimer = null;
      if (!nameTagInputEl) return;
      const curId = (settings.catBreed || 'buding').trim();
      const activeCat = catList.find((c) => c.id === curId) ?? catList[0];
      const curEntry = resolveCatNameTagEntry(
        curId,
        settings.catNameTags,
        activeCat?.name,
        activeCat?.builtin !== false,
      );
      const clean = sanitizeTagName(nameTagInputEl.value);
      if (clean === curEntry.name) {
        return;
      }
      const curCollar =
        settings.collarColor === 'red' ||
        settings.collarColor === 'blue' ||
        settings.collarColor === 'pink' ||
        settings.collarColor === 'green'
          ? settings.collarColor
          : 'none';
      const patch: Partial<AppSettings> = {
        catNameTags: {
          ...(settings.catNameTags ?? {}),
          [curId]: { ...curEntry, name: clean },
        },
      };
      if (clean.length > 0 && curCollar === 'none') {
        patch.collarColor = 'red';
      }
      void applySettingsPatch(patch);
    };
    if (immediate) {
      flush();
    } else {
      nameTagDebounceTimer = window.setTimeout(flush, 90);
    }
  };

  bindInlineMenuActionListeners = () => {
  nameTagSwitch?.addEventListener('change', () => {
    const id = settings.catBreed || 'buding';
    const cat = catList.find((c) => c.id === id);
    const entry = resolveCatNameTagEntry(id, settings.catNameTags, cat?.name, cat?.builtin !== false);
    void applySettingsPatch({
      catNameTags: { ...settings.catNameTags, [id]: { ...entry, hidden: !nameTagSwitch?.checked } },
    });
  });

  if (nameTagInputEl) {
    const input = nameTagInputEl;
    input.addEventListener('compositionstart', () => {
      nameTagComposing = true;
    });
    input.addEventListener('compositionend', () => {
      nameTagComposing = false;
      commitFallbackNameTagInput(true);
    });
    input.addEventListener('input', () => {
      if (nameTagComposing) {
        if (nameTagClearBtnEl) {
          nameTagClearBtnEl.classList.toggle('hidden', input.value.trim().length === 0);
        }
        return;
      }
      commitFallbackNameTagInput(false);
    });
    input.addEventListener('blur', () => {
      if (nameTagComposing) return;
      const clean = sanitizeTagName(input.value);
      input.value = clean;
      commitFallbackNameTagInput(true);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && !nameTagComposing) {
        e.preventDefault();
        const clean = sanitizeTagName(input.value);
        input.value = clean;
        commitFallbackNameTagInput(true);
        input.blur();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (!e.isComposing && !nameTagComposing) {
          input.blur();
        }
      }
    });
  }

  if (nameTagClearBtnEl) {
    nameTagClearBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (nameTagDebounceTimer !== null) {
        window.clearTimeout(nameTagDebounceTimer);
        nameTagDebounceTimer = null;
      }
      nameTagComposing = false;
      if (nameTagInputEl) {
        nameTagInputEl.value = '';
      }
      const curId = (settings.catBreed || 'buding').trim();
      const activeCat = catList.find((c) => c.id === curId) ?? catList[0];
      const curEntry = resolveCatNameTagEntry(
        curId,
        settings.catNameTags,
        activeCat?.name,
        activeCat?.builtin !== false,
      );
      void applySettingsPatch({
        catNameTags: {
          ...(settings.catNameTags ?? {}),
          [curId]: { ...curEntry, name: '' },
        },
      });
    });
  }

  menuEl?.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>(
      '[data-action], [data-scale], [data-breed], [data-collar], [data-tagmat], [data-headphonemode], [data-tabletmode], [data-gamepadmode], [data-eyegazemode], [data-hoverfade], [data-kblayout], [data-kborient], [data-pointer], [data-finish], [data-tailmode], [data-fpscap], [data-lang]',
    );
    if (!target) return;

    const fpsAttr = target.dataset.fpscap;
    if (fpsAttr === '0' || fpsAttr === '30' || fpsAttr === '60') {
      void applySettingsPatch({ fpsCap: fpsAttr === '30' ? 30 : fpsAttr === '60' ? 60 : 0 });
      return;
    }

    const langAttr = target.dataset.lang;
    if (langAttr) {
      void applySettingsPatch({ language: normalizeLanguageSetting(langAttr) });
      return;
    }

    const headphoneAttr = target.dataset.headphonemode;
    if (headphoneAttr === 'auto' || headphoneAttr === 'on' || headphoneAttr === 'off') {
      void applySettingsPatch({ headphoneMode: headphoneAttr });
      return;
    }

    const tabletAttr = target.dataset.tabletmode;
    if (tabletAttr === 'auto' || tabletAttr === 'mouse' || tabletAttr === 'tablet') {
      void applySettingsPatch({ tabletMode: tabletAttr });
      return;
    }

    const gamepadAttr = target.dataset.gamepadmode;
    if (gamepadAttr === 'auto' || gamepadAttr === 'off' || gamepadAttr === 'on') {
      void applySettingsPatch({ gamepadMode: gamepadAttr });
      return;
    }

    const eyeGazeAttr = target.dataset.eyegazemode;
    if (eyeGazeAttr === 'screen' || eyeGazeAttr === 'window') {
      void applySettingsPatch({ eyeGazeMode: eyeGazeAttr });
      return;
    }

    const hoverFadeAttr = target.dataset.hoverfade;
    if (hoverFadeAttr === 'off' || hoverFadeAttr === 'ctrl' || hoverFadeAttr === 'locked') {
      void applySettingsPatch({ hoverFadeMode: hoverFadeAttr });
      return;
    }

    const collarAttr = target.dataset.collar;
    if (
      collarAttr === 'none' ||
      collarAttr === 'red' ||
      collarAttr === 'blue' ||
      collarAttr === 'pink' ||
      collarAttr === 'green'
    ) {
      void applySettingsPatch({ collarColor: collarAttr });
      return;
    }

    const tagMatAttr = target.dataset.tagmat;
    if (isNameTagMaterial(tagMatAttr)) {
      const curId = (settings.catBreed || 'buding').trim();
      const activeCat = catList.find((c) => c.id === curId) ?? catList[0];
      const curEntry = resolveCatNameTagEntry(
        curId,
        settings.catNameTags,
        activeCat?.name,
        activeCat?.builtin !== false,
      );
      void applySettingsPatch({
        catNameTags: {
          ...(settings.catNameTags ?? {}),
          [curId]: { ...curEntry, material: tagMatAttr },
        },
      });
      return;
    }

    const pointer = target.dataset.pointer;
    if (pointer === 'mouse' || pointer === 'trackpad') {
      void applySettingsPatch({ trackpadEnabled: pointer === 'trackpad' });
      return;
    }

    const finish = target.dataset.finish;
    if (finish === 'black' || finish === 'white') {
      void applySettingsPatch({ whiteKeyboard: finish === 'white' });
      return;
    }

    const kbLayoutAttr = target.dataset.kblayout;
    if (isKeyboardLayoutId(kbLayoutAttr)) {
      void applySettingsPatch({ keyboardLayout: kbLayoutAttr });
      closeContextMenu();
      return;
    }

    const kbOrientAttr = target.dataset.kborient;
    if (kbOrientAttr === 'cat' || kbOrientAttr === 'viewer') {
      void applySettingsPatch({ keyboardOrientation: kbOrientAttr });
      closeContextMenu();
      return;
    }

    const tailModeAttr = target.dataset.tailmode;
    if (
      tailModeAttr === 'smart' ||
      tailModeAttr === 'custom' ||
      tailModeAttr === 'edge' ||
      tailModeAttr === 'off'
    ) {
      void applySettingsPatch({ tailKeyMode: tailModeAttr });
      return;
    }

    const breedAttr = target.dataset.breed;
    if (breedAttr) {
      if (nameTagDebounceTimer !== null) {
        window.clearTimeout(nameTagDebounceTimer);
        nameTagDebounceTimer = null;
      }
      nameTagComposing = false;
      void applySettingsPatch({ catBreed: breedAttr });
      closeContextMenu();
      return;
    }

    const scaleAttr = target.dataset.scale;
    if (scaleAttr) {
      void applySettingsPatch({ scale: Number(scaleAttr) });
      closeContextMenu();
      return;
    }

    switch (target.dataset.action) {
      case 'feed-treat':
        closeContextMenu();
        void invoke('start_treat_feed_from_menu', { flavor: null }).catch(() => {});
        break;
      case 'toggle-privacy':
        void applySettingsPatch({ privacyPasswordGuard: !(settings.privacyPasswordGuard !== false) });
        break;
      case 'toggle-bubbles':
        void applySettingsPatch({ showKeyBubbles: !settings.showKeyBubbles });
        break;
      case 'toggle-lock':
        void applySettingsPatch({ clickThroughLocked: !settings.clickThroughLocked });
        closeContextMenu();
        break;
      case 'toggle-sound':
        void applySettingsPatch({ soundEnabled: !settings.soundEnabled });
        break;
      case 'toggle-idle-purr':
        void applySettingsPatch({ idlePurrEnabled: !settings.idlePurrEnabled });
        break;
      case 'toggle-typing-sound':
        void applySettingsPatch({ typingSoundEnabled: !settings.typingSoundEnabled });
        break;
      case 'toggle-mute': {
        const curVol = normalizeVolume(settings.soundVolume);
        const currentlyMuted = Boolean(settings.soundMuted) || curVol <= 0.001;
        if (currentlyMuted) {
          const nextVol = curVol <= 0.001 ? 0.5 : curVol;
          void applySettingsPatch({ soundMuted: false, soundVolume: nextVol });
        } else {
          void applySettingsPatch({ soundMuted: true });
        }
        break;
      }
      case 'toggle-top':
        void applySettingsPatch({ alwaysOnTop: !settings.alwaysOnTop });
        break;
      case 'toggle-yield-fullscreen':
        void applySettingsPatch({ yieldOnFullscreen: !settings.yieldOnFullscreen });
        break;
      case 'toggle-autostart':
        void invoke<AppSettings>('set_autostart_mode', {
          autostart: !settings.autostart,
          autostartAdmin: false,
        })
          .then((saved) => {
            settings = { ...settings, ...saved };
            syncMenuUI();
          })
          .catch(() => {
            syncMenuUI();
          });
        break;
      case 'toggle-autostart-admin':
        if (adminStatus.supported) {
          void invoke<AppSettings>('set_autostart_mode', {
            autostart: true,
            autostartAdmin: !(settings.autostart && settings.autostartAdmin),
          })
            .then((saved) => {
              settings = { ...settings, ...saved };
              syncMenuUI();
            })
            .catch(() => {
              syncMenuUI();
            });
        }
        break;
      case 'toggle-mcp':
        void applySettingsPatch({ mcpEnabled: !settings.mcpEnabled });
        break;
      case 'copy-mcp':
        void copyMcpConfig();
        break;
      case 'copy-hooks':
        void copyAgentHooksConfig();
        break;
      case 'restart-admin':
        if (adminStatus.supported && !adminStatus.elevated) {
          closeContextMenu();
          void invoke('restart_as_admin').catch(() => {});
        }
        break;
      case 'desktop-shortcut':
        void createDesktopShortcut();
        break;
      case 'check-update':
        void triggerManualUpdateCheck();
        break;
      case 'reset-pos':
        void invoke('reset_position');
        closeContextMenu();
        break;
      case 'quit':
        void invoke('quit_app');
        break;
    }
  });
  };

  // On Windows 7/8 (where Microsoft WebView2 does not support DirectComposition alpha),
  // stream the live 2D Canvas RGBA pixels via zero-copy binary IPC to a native Win32
  // UpdateLayeredWindow(ULW_ALPHA) presenter window for true 256-level per-pixel anti-aliased
  // transparency (zero white box, zero jagged edges) on both Aero and Win7 Basic desktops.
  try {
    const useWin7Ulw = await invoke<boolean>('is_win7_ulw_mode');
    if (useWin7Ulw) {
      isWin7Ulw = true;
      applyPetOpacity(settings.opacity);
      activateRenderEngine();
      document.documentElement.classList.add('win7-ulw-mode');
      const petCtx = canvas.getContext('2d');
      let win7Visible = true;
      let frameBusy = false;
      let lastPresentMs = 0;
      let lastFrameKey = '';
      let lastOverlayKey = '';

      const syncWin7Overlay = (focusMenu = false) => {
        const dpr = Math.max(window.devicePixelRatio || 1, 1);
        const physW = Math.max(1, Math.round(window.innerWidth * dpr));
        const physH = Math.max(1, Math.round(window.innerHeight * dpr));
        const rects: number[] = [];

        if (menuEl && !menuEl.classList.contains('hidden')) {
          const r = menuEl.getBoundingClientRect();
          if (r.width > 2 && r.height > 2) {
            rects.push(
              Math.max(0, Math.floor(r.left * dpr)),
              Math.max(0, Math.floor(r.top * dpr)),
              Math.min(physW, Math.ceil(r.right * dpr)),
              Math.min(physH, Math.ceil(r.bottom * dpr)),
              Math.round(12 * dpr),
            );
          }
        }
        if (tailPickerBarEl && !tailPickerBarEl.classList.contains('hidden')) {
          const toolbar = tailPickerBarEl.getBoundingClientRect();
          const closeButton = btnTailCancelEl.getBoundingClientRect();
          const pickerRegions = [
            { rect: toolbar, radius: 13 },
            { rect: closeButton, radius: closeButton.width / 2 },
          ];
          for (const { rect, radius } of pickerRegions) {
            if (rect.width <= 2 || rect.height <= 2) continue;
            rects.push(
              Math.max(0, Math.floor(rect.left * dpr)),
              Math.max(0, Math.floor(rect.top * dpr)),
              Math.min(physW, Math.ceil(rect.right * dpr)),
              Math.min(physH, Math.ceil(rect.bottom * dpr)),
              Math.round(radius * dpr),
            );
          }
        }
        if (updateToastEl && !updateToastEl.classList.contains('hidden')) {
          const r = updateToastEl.getBoundingClientRect();
          if (r.width > 2 && r.height > 2) {
            const top = Math.max(0, Math.floor(r.top * dpr));
            const bot = Math.min(physH, Math.ceil(r.bottom * dpr));
            rects.push(
              Math.max(0, Math.floor(r.left * dpr)),
              top,
              Math.min(physW, Math.ceil(r.right * dpr)),
              bot,
              Math.max(8, Math.round((bot - top) / 2)),
            );
          }
        }
        if (treatHudPillEl && !treatHudPillEl.classList.contains('hidden')) {
          const r = treatHudPillEl.getBoundingClientRect();
          if (r.width > 2 && r.height > 2) {
            const top = Math.max(0, Math.floor(r.top * dpr));
            const bot = Math.min(physH, Math.ceil(r.bottom * dpr));
            rects.push(
              Math.max(0, Math.floor(r.left * dpr)),
              top,
              Math.min(physW, Math.ceil(r.right * dpr)),
              bot,
              Math.max(8, Math.round((bot - top) / 2)),
            );
          }
        }
        const key = rects.join(',');
        if (!focusMenu && key === lastOverlayKey) return;
        lastOverlayKey = key;
        void invoke('win7_sync_overlay', { rects, focusMenu });
      };
      syncWin7OverlayFn = syncWin7Overlay;

      await listen<{ x: number; y: number }>('budingcat-win7-contextmenu', (ev) => {
        openContextMenu(ev.payload.x, ev.payload.y);
      });
      await listen('budingcat-win7-close-menu', () => {
        closeContextMenu();
      });
      await listen<boolean>('budingcat-win7-visibility', (ev) => {
        win7Visible = Boolean(ev.payload);
        if (win7Visible) {
          lastFrameKey = '';
        }
      });

      const presentWin7Frame = () => {
        if (!win7Visible || frameBusy || !petCtx) return;
        const now = performance.now();
        if (now - lastPresentMs < 28) return;
        const w = canvas.width;
        const h = canvas.height;
        if (w < 8 || h < 8) return;

        const imgData = petCtx.getImageData(0, 0, w, h);
        const u32 = new Uint32Array(
          imgData.data.buffer,
          imgData.data.byteOffset,
          imgData.data.byteLength >>> 2,
        );
        let hash = 2166136261 >>> 0;
        hash = Math.imul(hash ^ w, 16777619) >>> 0;
        hash = Math.imul(hash ^ h, 16777619) >>> 0;
        for (let i = 0; i < u32.length; i++) {
          hash = Math.imul(hash ^ u32[i], 16777619) >>> 0;
        }
        const key = `${w}x${h}:${hash}`;
        if (key === lastFrameKey) return;

        lastFrameKey = key;
        lastPresentMs = now;
        frameBusy = true;
        const payload = new Uint8Array(
          imgData.data.buffer,
          imgData.data.byteOffset,
          imgData.data.byteLength,
        );
        void invoke('win7_present_frame', payload, {
          headers: { 'x-w': String(w), 'x-h': String(h) },
        }).finally(() => {
          frameBusy = false;
        });
      };

      win7AfterRenderHook = presentWin7Frame;
      if (engine) {
        engine.onAfterRender = presentWin7Frame;
      }
      // Kick initial presentation immediately & keep overlay bounds in sync if toast/menu resizes
      setTimeout(presentWin7Frame, 30);
      setInterval(() => syncWin7Overlay(false), 200);
    }
  } catch {
    // Non-Win7 or unsupported: keep native transparency untouched
  }

  // Issue #41 safety reminder: when click-through lock was persisted across restarts,
  // briefly show a one-click [解锁] toast so users can never feel trapped (even at 20%-36% scale).
  if (
    settings.clickThroughLocked &&
    !(settings.obsEnabled && settings.obsHidePet) &&
    !(settings.liveCaptureEnabled && settings.liveHidePet)
  ) {
    showUpdateToast(formatLockedToastText(true), {
      showUnlock: true,
      autoHideMs: 5200,
      kind: 'transient',
    });
  }

  // If the background updater already discovered a release before the webview finished loading, show it.
  try {
    const cachedUpd = await invoke<UpdateInfo | null>('get_cached_update_info');
    if (cachedUpd?.hasUpdate) {
      latestUpdateInfo = cachedUpd;
      setUpdateHint(`⬆ v${cachedUpd.latestVersion}`, 'ready');
      if (updateToastEl.classList.contains('hidden')) {
        showPendingUpdateToast();
      }
    }
  } catch {
    // Ignore if command unavailable
  }
}

void bootstrap();
