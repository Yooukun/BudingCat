import { DEFAULT_TAIL_KEY_IDS, type TailKeyMode } from './tailKeyTypes';
import { encodeBase64, SKIN_ARCHIVE_LIMIT } from './workshop/archive';
import { deskSkinRegistry, macbookIsSilver, selectedPointer, type DeskDevice, type DeskSkinSlot, type DeskSkins, type PointerDevice } from './deskSkins';
import { agentIcon, emotionIcon } from './uiIcons';
import { REWARD_FLAVORS, TREAT_GOAL, acceptTreatProgress, treatMenuState, type TreatRewardSettings } from './treatRewards';
import { catPortrait } from './menuPortrait';
import './style.css';
import './menu.css';
import './menuLight.css';
import { normalizeAppThemeMode, normalizeUiStyle, setAppTheme, type AppThemeMode, type UiStyle } from './appTheme';
import { syncDeskOptions } from './deskOptions';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { KeyboardOrientation } from './tailKeyTypes';
import { DEFAULT_BUILTIN_CATS, type CatSkinConfig } from './catSkins';
import {
  isNameTagMaterial,
  resolveCatNameTagEntry,
  sanitizeTagName,
  type CatNameTagEntry,
  type CatNameTagMap,
} from './catNameTag';
import type { TreatFlavor } from './treatTypes';
import { isKeyboardLayoutId, normalizeKeyboardLayout, type KeyboardLayoutId } from './keyboardLayout';
import { normalizeObsEyeAnchor, type ObsEyeAnchor } from './obsEyeAnchor';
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

interface AppSettings extends TreatRewardSettings {
  x: number | null;
  y: number | null;
  displayId?: string | null;
  windowsDisplayId?: string | null;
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
  tailKeyMode: TailKeyMode;
  tailKeyIds: string[];
  privacyPasswordGuard: boolean;
  obsEnabled: boolean;
  obsPort: number;
  obsHidePet: boolean;
  obsEyeAnchor?: ObsEyeAnchor;
  liveCaptureEnabled?: boolean;
  liveChromaColor?: 'blue' | 'green' | 'magenta';
  liveHidePet?: boolean;
  collarColor?: 'none' | 'red' | 'blue' | 'pink' | 'green';
  catNameTags?: CatNameTagMap;
  headphoneMode?: 'auto' | 'on' | 'off';
  tabletMode?: 'auto' | 'mouse' | 'tablet';
  gamepadMode?: 'auto' | 'off' | 'on';
  eyeGazeMode?: 'screen' | 'window';
  hoverFadeMode?: 'off' | 'ctrl' | 'locked';
  uiTheme?: AppThemeMode;
  agentBubbleTheme?: AppThemeMode | 'ui';
  uiStyle?: UiStyle;
  agentBubbleStyle?: UiStyle;
  agentBubbleFollowsUi?: boolean;
  handoverEnabled?: boolean;
  fpsCap?: number;
  language?: string;
  treatFlavor?: TreatFlavor;
  treatFedCount?: number;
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
  stage: 'checking' | 'available' | 'up_to_date' | 'unavailable';
  message: string;
  info?: UpdateInfo | null;
}

interface AdminStatus {
  supported: boolean;
  elevated: boolean;
  macInputDiag?: boolean;
}

interface PetRuntimeStatus {
  visible: boolean;
  pausedGuard: boolean;
}

interface DisplayOption {
  id: string;
  name: string;
  index: number;
  primary: boolean;
}

interface DisplaySelectorState {
  supported: boolean;
  selectedId: string | null;
  displays: DisplayOption[];
}

const MENU_PAGES = ['house', 'desk', 'theme', 'ai', 'system'] as const;
type MenuPage = typeof MENU_PAGES[number];
type InteractSectionId = 'style' | 'keyboard' | 'peripherals' | 'emotions' | 'audio' | 'companion' | 'startup';

const BREED_COLLAPSED_STORAGE_KEY = 'budingcat_breed_collapsed';
const INTERACT_COLLAPSED_STORAGE_KEY = 'budingcat_house_collapsed';

const DEFAULT_INTERACT_COLLAPSED: Record<InteractSectionId, boolean> = {
  style: false,
  keyboard: false,
  peripherals: false,
  emotions: false,
  audio: false,
  companion: false,
  startup: false,
};

function loadBreedCollapsed(): boolean {
  try {
    return window.localStorage.getItem(BREED_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveBreedCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(BREED_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function loadInteractCollapsed(): Record<InteractSectionId, boolean> {
  const out: Record<InteractSectionId, boolean> = { ...DEFAULT_INTERACT_COLLAPSED };
  try {
    const raw = window.localStorage.getItem(INTERACT_COLLAPSED_STORAGE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as Partial<Record<InteractSectionId, unknown>>;
    (Object.keys(out) as InteractSectionId[]).forEach((k) => {
      if (typeof parsed[k] === 'boolean') {
        out[k] = parsed[k] as boolean;
      }
    });
  } catch {
    // ignore storage errors
  }
  return out;
}

function saveInteractCollapsed(state: Record<InteractSectionId, boolean>): void {
  try {
    window.localStorage.setItem(INTERACT_COLLAPSED_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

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
  autostart: true,
  autostartAdmin: false,
  catBreed: 'buding',
  mcpEnabled: true,
  mcpPort: 27431,
  keyboardLayout: isMacPlatform() ? 'macbook' : '65',
  trackpadEnabled: false,
  whiteKeyboard: false,
  keyboardOrientation: 'cat',
  tailKeyMode: 'smart',
  tailKeyIds: [...DEFAULT_TAIL_KEY_IDS],
  privacyPasswordGuard: true,
  obsEnabled: false,
  obsPort: 27432,
  obsHidePet: false,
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
  treatFlavor: 'chicken',
  uiStyle: 'storybook',
  agentBubbleStyle: 'storybook',
  treatFedCount: 0,
};

let inTauriMode = true;

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];
let resolvedBackendLocale: string | null = null;
let sliderDragging = false;
let opacitySliderDragging = false;
let volumeSliderDragging = false;
let currentAppVersion = '0.2.0';
let cachedUpdateInfo: UpdateInfo | null = null;
let updateBusy = false;
let activePage: MenuPage = 'house';
let breedCollapsed = loadBreedCollapsed();
let interactCollapsed: Record<InteractSectionId, boolean> = loadInteractCollapsed();
let settingsPatchSeq = 0;
let padUnavailable = false;
let adminStatus: AdminStatus = { supported: false, elevated: false, macInputDiag: false };
let petRuntimeStatus: PetRuntimeStatus = { visible: true, pausedGuard: false };
let displaySelectorState: DisplaySelectorState = {
  supported: false,
  selectedId: null,
  displays: [],
};
let pauseHotkeyStatus: 'active' | 'conflict' | 'disabled' = 'active';
let recordingPauseHotkey = false;
let nameTagComposing = false;
let nameTagDebounceTimer: number | null = null;
let lastSyncedTagBreed = '';

const menuEl = document.getElementById('context-menu') as HTMLDivElement;
const tabBodyEl = document.getElementById('menu-tab-body') as HTMLDivElement | null;
const breedCardEl = document.getElementById('breed-card') as HTMLElement | null;
const btnBreedCollapseEl = document.getElementById('btn-breed-collapse') as HTMLButtonElement | null;
const breedActivePreviewEl = document.getElementById('breed-active-preview') as HTMLSpanElement | null;
const breedPillsEl = document.getElementById('breed-pills') as HTMLDivElement;
const breedCountEl = document.getElementById('breed-count') as HTMLSpanElement | null;
const scaleSliderEl = document.getElementById('scale-slider') as HTMLInputElement;
const scaleValueEl = document.getElementById('scale-value') as HTMLButtonElement;
const opacitySliderEl = document.getElementById('opacity-slider') as HTMLInputElement | null;
const opacityValueEl = document.getElementById('opacity-value') as HTMLButtonElement | null;
const volumeSliderEl = document.getElementById('volume-slider') as HTMLInputElement | null;
const volumeValueEl = document.getElementById('volume-value') as HTMLButtonElement | null;
const btnVolumeMuteEl = document.getElementById('btn-volume-mute') as HTMLButtonElement | null;
const btnHeaderMuteEl = document.getElementById('btn-header-mute') as HTMLButtonElement | null;
const kbSummaryPillEl = document.getElementById('kb-summary-pill') as HTMLSpanElement | null;
const treatFedBadgeEl = document.getElementById('treat-fed-badge') as HTMLSpanElement | null;
const langSelectEl = document.getElementById('lang-select') as HTMLSelectElement | null;
const petStatusBannerEl = document.getElementById('pet-status-banner') as HTMLDivElement | null;
const petStatusTextEl = document.getElementById('pet-status-text') as HTMLSpanElement | null;
const btnPetStatusRestoreEl = document.getElementById('btn-pet-status-restore') as HTMLButtonElement | null;
const displaySelectRowEl = document.getElementById('display-select-row') as HTMLDivElement | null;
const displaySelectEl = document.getElementById('display-select') as HTMLSelectElement | null;
const btnHeaderAdminEl = document.getElementById('btn-header-admin') as HTMLButtonElement | null;
const btnFooterAdminEl = document.getElementById('btn-footer-admin') as HTMLButtonElement | null;
const footerAdminLabelEl = document.getElementById('footer-admin-label') as HTMLSpanElement | null;
const sysAdminBannerEl = document.getElementById('sys-admin-banner') as HTMLDivElement | null;
const btnRestartAdminEl = document.getElementById('btn-restart-admin') as HTMLButtonElement | null;
const adminRestartLabelEl = document.getElementById('admin-restart-label') as HTMLSpanElement | null;
const swAutostartEl = document.getElementById('sw-autostart') as HTMLButtonElement | null;
const autostartAdminWrapEl = document.getElementById('autostart-admin-wrap') as HTMLDivElement | null;
const swAutostartAdminEl = document.getElementById('sw-autostart-admin') as HTMLButtonElement | null;
const btnMacInputDiagEl = document.getElementById('btn-mac-input-diag') as HTMLButtonElement | null;
const btnResetMacInputPermissionsEl = document.getElementById('btn-mac-reset-input-permissions') as HTMLButtonElement | null;
const macInputDiagLabelEl = document.getElementById('mac-input-diag-label') as HTMLSpanElement | null;
const btnHeaderLockEl = document.getElementById('btn-header-lock') as HTMLButtonElement | null;
const mcpCardBodyEl = document.getElementById('mcp-card-body') as HTMLDivElement | null;
const obsCardBodyEl = document.getElementById('obs-card-body') as HTMLDivElement | null;
const obsPortPillEl = document.getElementById('obs-port-pill') as HTMLSpanElement | null;
const liveCardBodyEl = document.getElementById('live-card-body') as HTMLDivElement | null;
const btnCheckUpdateEl = document.getElementById('btn-check-update') as HTMLButtonElement | null;
const lockKbdEl = document.getElementById('lock-kbd') as HTMLElement | null;
const emotionHotkeysKbdEl = document.getElementById('emotion-hotkeys-kbd') as HTMLElement | null;
const btnPauseHotkeyEl = document.getElementById('btn-pause-hotkey') as HTMLButtonElement | null;
const btnPauseHotkeyDefaultEl = document.querySelector<HTMLButtonElement>('#btn-pause-hotkey-default');
const btnPauseHotkeyClearEl = document.getElementById('btn-pause-hotkey-clear') as HTMLButtonElement | null;
const pauseHotkeyHintEl = document.getElementById('pause-hotkey-hint') as HTMLDivElement | null;
const nameTagSwitch = document.querySelector<HTMLInputElement>('#nametag-enabled');
const nameTagInputEl = document.getElementById('nametag-input') as HTMLInputElement | null;
const nameTagClearBtnEl = document.getElementById('nametag-clear-btn') as HTMLButtonElement | null;
const nameTagMatRowEl = document.getElementById('nametag-mat-row') as HTMLDivElement | null;

const audioCardTitleEl = document.getElementById('audio-card-title') as HTMLSpanElement | null;
const audioSummaryPillEl = document.getElementById('audio-summary-pill') as HTMLSpanElement | null;
const companionCardTitleEl = document.getElementById('companion-card-title') as HTMLSpanElement | null;
const companionSummaryPillEl = document.getElementById('companion-summary-pill') as HTMLSpanElement | null;
const sysDisplayTitleEl = document.getElementById('sys-display-title') as HTMLSpanElement | null;
const sysStartupTitleEl = document.getElementById('sys-startup-title') as HTMLSpanElement | null;
const startupSummaryPillEl = document.getElementById('startup-summary-pill') as HTMLSpanElement | null;

const STANDALONE_HOTKEY_CODES = new Set([
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'Pause', 'ScrollLock',
]);

function normalizeKeyboardEventToPauseHotkey(e: KeyboardEvent): string | null {
  const code = e.code || '';
  if (
    !code ||
    code.startsWith('Control') ||
    code.startsWith('Alt') ||
    code.startsWith('Shift') ||
    code.startsWith('Meta') ||
    code === 'OSLeft' ||
    code === 'OSRight'
  ) {
    return null;
  }

  let keyPart: string | null = null;
  if (/^Key[A-Z]$/.test(code)) {
    keyPart = code.slice(3);
  } else if (/^Digit[0-9]$/.test(code)) {
    keyPart = code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(code)) {
    keyPart = code;
  } else if (
    code === 'Pause' ||
    code === 'ScrollLock' ||
    code === 'Insert' ||
    code === 'Delete' ||
    code === 'Home' ||
    code === 'End' ||
    code === 'PageUp' ||
    code === 'PageDown' ||
    code === 'Space' ||
    code === 'Backquote' ||
    code === 'Minus' ||
    code === 'Equal' ||
    code === 'BracketLeft' ||
    code === 'BracketRight' ||
    code === 'Semicolon' ||
    code === 'Quote' ||
    code === 'Comma' ||
    code === 'Period' ||
    code === 'Slash' ||
    code === 'Backslash'
  ) {
    keyPart = code;
  }
  if (!keyPart) return null;

  const hasCtrl = e.ctrlKey || e.metaKey;
  const hasAlt = e.altKey;
  const hasShift = e.shiftKey;
  if (!STANDALONE_HOTKEY_CODES.has(keyPart) && !hasCtrl && !hasAlt && !hasShift) {
    return null;
  }

  const parts: string[] = [];
  if (hasCtrl) parts.push('Ctrl');
  if (hasAlt) parts.push('Alt');
  if (hasShift) parts.push('Shift');
  parts.push(keyPart);
  return parts.join('+');
}

function renderPauseHotkeyUI(): void {
  const spec = (settings.pauseHotkey ?? '').trim();
  if (btnPauseHotkeyEl) {
    btnPauseHotkeyEl.classList.toggle('is-recording', recordingPauseHotkey);
    btnPauseHotkeyEl.classList.toggle('is-unset', !recordingPauseHotkey && !spec);
    btnPauseHotkeyEl.classList.toggle(
      'is-conflict',
      !recordingPauseHotkey && Boolean(spec) && pauseHotkeyStatus === 'conflict',
    );
    if (recordingPauseHotkey) {
      btnPauseHotkeyEl.textContent = t('menu.pause_hotkey_recording');
    } else if (spec) {
      btnPauseHotkeyEl.textContent = isMacPlatform()
        ? spec.replace(/Ctrl/g, '⌃').replace(/Alt/g, '⌥').replace(/Shift/g, '⇧')
        : spec;
    } else {
      btnPauseHotkeyEl.textContent = t('menu.pause_hotkey_unset');
    }
  }
  if (btnPauseHotkeyClearEl) {
    btnPauseHotkeyClearEl.classList.toggle('hidden', !spec && !recordingPauseHotkey);
    btnPauseHotkeyClearEl.setAttribute('aria-label', t('menu.pause_hotkey_clear'));
  }
  if (pauseHotkeyHintEl) {
    const showConflict = !recordingPauseHotkey && Boolean(spec) && pauseHotkeyStatus === 'conflict';
    pauseHotkeyHintEl.classList.toggle('hidden', !showConflict);
    pauseHotkeyHintEl.textContent = showConflict ? t('menu.pause_hotkey_conflict') : '';
  }
}

function formatBreedPillLabel(cat: CatSkinConfig): string {
  const name = localizeBreedName(cat.id, cat.name, cat.builtin);
  return cat.emoji && name.startsWith(cat.emoji) ? name.slice(cat.emoji.length).trimStart() : name;
}

function isMenuPage(value?: string | null): value is MenuPage {
  return MENU_PAGES.some(page => page === value);
}

function switchPage(page: MenuPage): void {
  activePage = page;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    const isActive = btn.dataset.tab === activePage;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
    btn.tabIndex = isActive ? 0 : -1;
  });
  document.querySelectorAll<HTMLElement>('[data-tab-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.tabPanel !== activePage;
    panel.classList.toggle('hidden', panel.hidden);
  });
  if (tabBodyEl) {
    tabBodyEl.scrollTop = 0;
  }
}

function renderFooterUpdateState(customLabel?: string, ready = false): void {
  const hint = document.getElementById('update-hint');
  const isReady = ready || Boolean(cachedUpdateInfo?.hasUpdate);
  if (btnCheckUpdateEl) {
    btnCheckUpdateEl.classList.toggle('update-ready', isReady);
  }
  if (!hint) return;
  if (customLabel) {
    hint.textContent = customLabel;
  } else if (cachedUpdateInfo?.hasUpdate) {
    hint.textContent = t('toast.available', { ver: cachedUpdateInfo.latestVersion });
  } else {
    hint.textContent = t('menu.check_update', { ver: currentAppVersion });
  }
}

function closeMenu(): void {
  void invoke('close_context_menu');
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
  if (btnHeaderMuteEl) {
    btnHeaderMuteEl.classList.toggle('is-muted', effectivelyMuted);
    btnHeaderMuteEl.setAttribute('aria-pressed', effectivelyMuted ? 'true' : 'false');
  }
}

let menuVisible = true;
let menuRevision = 0;
const menuTimers = new Set<number>();

function menuTimeout(callback: () => void, delay: number): number {
  const id = window.setTimeout(() => { menuTimers.delete(id); if (menuVisible) callback(); }, delay);
  menuTimers.add(id);
  return id;
}

function setText(element: Element, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

let chosenTreat: TreatFlavor | undefined;
let feeding = false;
let mcpListenPort: number | null = null;

function deskSkinSelection(select: HTMLSelectElement) {
  const field = select.dataset.deskSkin;
  const device = (field === 'pointer' ? selectedPointer(settings) : field) as DeskDevice;
  const layout = normalizeKeyboardLayout(settings.keyboardLayout);
  const slot: DeskSkinSlot = device === 'keyboard' && layout === 'macbook' ? 'macbook' : device;
  return { device, layout, slot };
}

function renderDeskSkins(): void {
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-desk-skin]')) {
    const { device, layout, slot } = deskSkinSelection(select);
    const selected = settings.deskSkins?.[slot] ||
      (slot === 'macbook' ? settings.whiteKeyboard ? 'mac-silver' : 'mac-black' : undefined);
    const options = deskSkinRegistry.options(device, layout).map(item => ({
      name: item.nameKey ? t(item.nameKey) : item.name, id: item.id,
    }));
    if (options.length !== select.options.length ||
        options.some(({ id, name }, index) => select.options[index].value !== id || select.options[index].text !== name)) {
      select.replaceChildren(...options.map(({ name, id }) => new Option(name, id)));
    }
    const value = deskSkinRegistry.resolve(device, selected, layout).id;
    if (select.value !== value) select.value = value;
  }
}

function renderMcpConnection(): void {
  const online = settings.mcpEnabled && mcpListenPort === settings.mcpPort;
  document.getElementById('mcp-connection')!.classList.toggle('online', online);
  document.getElementById('mcp-port')!.textContent = String(settings.mcpPort || 27431);
  document.getElementById('mcp-state')!.textContent = t(online ? 'menu.mcp_online' : 'menu.mcp_offline');
}

function showWorkshopStatus(message: string, reveal = false): void {
  const feedback = document.getElementById('menu-feedback')!;
  const button = document.getElementById('btn-reveal-skin')!;
  feedback.hidden = !message;
  document.getElementById('workshop-menu-status')!.textContent = message;
  button.hidden = !reveal;
  document.getElementById('btn-open-update')!.hidden = true;
}

let catalogExportPending = false;
async function manageCustomCat(cat: CatSkinConfig, remove: boolean): Promise<void> {
  if (!remove) {
    if (catalogExportPending) return;
    catalogExportPending = true;
  }
  try {
    if (remove) {
      await invoke('remove_catalog_cat', { id: cat.id });
      [catList, settings] = await Promise.all([invoke<CatSkinConfig[]>('get_cats'), invoke<AppSettings>('get_settings')]);
      syncUI();
      showWorkshopStatus(t('menu.cat_deleted'));
    } else {
      showWorkshopStatus(t('menu.cat_exporting'));
      const name = await invoke<string>('save_catalog_skin', { id: cat.id });
      showWorkshopStatus(t('menu.cat_exported', { name }), true);
    }
  } catch (error) {
    showWorkshopStatus(String(error));
  } finally {
    if (!remove) catalogExportPending = false;
  }
}

function renderTreatInventory(): void {
  const state = treatMenuState(settings, chosenTreat);
  if (chosenTreat && !state.canFeed) chosenTreat = undefined;
  const available = treatMenuState(settings, chosenTreat);
  const inventoryTotal = REWARD_FLAVORS.reduce((sum, flavor) => sum + state.inventory[flavor], 0);
  setText(document.getElementById('hero-treat-total')!, t('menu.house_treat_total', { count: inventoryTotal }));
  const bar = document.getElementById('treat-progress') as HTMLProgressElement;
  if (bar.value !== state.progress) bar.value = state.progress;
  setText(document.getElementById('treat-progress-value')!, `${state.progress} / ${TREAT_GOAL}`);
  if (treatFedBadgeEl) {
    setText(treatFedBadgeEl, t('menu.treat_fed_count', { count: state.fed }));
    if (treatFedBadgeEl.hidden) treatFedBadgeEl.hidden = false;
  }
  const host = document.getElementById('treat-inventory')!;
  if (!host.children.length) {
    for (const flavor of REWARD_FLAVORS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'treat-chip';
      chip.dataset.flavor = flavor;
      chip.innerHTML = `${agentIcon('reward')}<span></span><b></b>`;
      chip.addEventListener('click', () => {
        chosenTreat = chosenTreat === flavor ? undefined : flavor;
        renderTreatInventory();
      });
      host.append(chip);
    }
  }
  for (const chip of host.querySelectorAll<HTMLButtonElement>('[data-flavor]')) {
    const flavor = chip.dataset.flavor as TreatFlavor;
    const disabled = !state.inventory[flavor], pressed = String(chosenTreat === flavor);
    if (chip.disabled !== disabled) chip.disabled = disabled;
    if (chip.getAttribute('aria-pressed') !== pressed) chip.setAttribute('aria-pressed', pressed);
    setText(chip.querySelector('span')!, t(`menu.treat_flavor_${flavor}`));
    setText(chip.querySelector('b')!, String(state.inventory[flavor]));
  }
  const feed = document.getElementById('btn-feed-treat') as HTMLButtonElement;
  const disabled = !available.canFeed || feeding;
  if (feed.disabled !== disabled) feed.disabled = disabled;
  setText(document.getElementById('treat-progress-hint')!,
    available.canFeed ? '' : t('menu.treat_chars_left', { count: state.left }));

}

async function feedTreat(): Promise<void> {
  if (!inTauriMode || feeding || !treatMenuState(settings, chosenTreat).canFeed) return;
  feeding = true;
  renderTreatInventory();
  let failed = false;
  try { await invoke('start_treat_feed_from_menu', { flavor: chosenTreat ?? null }); }
  catch { failed = true; }
  finally {
    feeding = false;
    renderTreatInventory();
    if (failed) document.getElementById('treat-progress-hint')!.textContent = t('menu.treat_unavailable');
  }
}

let renderedGallery: { cats: CatSkinConfig[]; selection: string; labels: string } | undefined;

function renderBreedPills(): void {
  if (!breedPillsEl) return;

  if (breedCountEl) {
    breedCountEl.textContent = String(catList.length);
  }
  if (breedCardEl) {
    breedCardEl.classList.toggle('is-collapsed', breedCollapsed);
  }
  if (btnBreedCollapseEl) {
    btnBreedCollapseEl.setAttribute('aria-expanded', breedCollapsed ? 'false' : 'true');
  }

  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  document.getElementById('basic-character-note')?.toggleAttribute('hidden', !activeCat?.image);
  if (breedActivePreviewEl) {
    breedActivePreviewEl.textContent = activeCat ? formatBreedPillLabel(activeCat) : '';
    breedActivePreviewEl.classList.toggle('hidden', !breedCollapsed || !activeCat);
  }

  const labels = [t('menu.cat_on_duty'), t('menu.cat_export'), t('menu.cat_delete'),
    ...catList.map(formatBreedPillLabel)].join('|');
  if (renderedGallery?.cats === catList && renderedGallery.selection === settings.catBreed &&
      renderedGallery.labels === labels) return;
  renderedGallery = { cats: catList, selection: settings.catBreed, labels };
  breedPillsEl.replaceChildren();

  for (const cat of catList) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'breed-pill';
    btn.dataset.breed = cat.id;
    const label = formatBreedPillLabel(cat);
    btn.title = label;

    const entry = document.createElement('div');
    entry.className = 'cat-grid-entry';
    const frame = document.createElement('span');
    frame.className = 'cat-thumb-frame';
    frame.append(catPortrait(cat));
    btn.append(frame);
    const text = document.createElement('span');
    text.className = 'breed-pill-label';
    text.textContent = label;
    btn.append(text);
    if (cat.id === settings.catBreed) {
      const badge = document.createElement('span');
      badge.className = 'cat-duty';
      badge.textContent = t('menu.cat_on_duty');
      btn.append(badge);
    }

    const isActive = cat.id === settings.catBreed;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
    entry.append(btn);
    if (cat.builtin === false && inTauriMode) {
      const actions = document.createElement('div');
      actions.className = 'cat-card-actions';
      const addAction = (label: string, action: () => void) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = t(label);
        button.addEventListener('click', action);
        actions.append(button);
        return button;
      };
      const normal = () => {
        actions.classList.remove('confirming');
        actions.replaceChildren();
        if (cat.skinPack) addAction('menu.cat_export', () => void manageCustomCat(cat, false));
        addAction('menu.cat_delete', confirm);
      };
      const confirm = () => {
        actions.classList.add('confirming');
        actions.replaceChildren();
        const clear = () => { window.clearTimeout(timer); menuTimers.delete(timer); };
        const restore = () => { clear(); normal(); };
        addAction('menu.cat_delete_ok', () => {
          clear();
          for (const button of actions.querySelectorAll('button')) button.disabled = true;
          void manageCustomCat(cat, true).finally(normal);
        }).focus();
        addAction('menu.cat_delete_cancel', restore);
        const timer = menuTimeout(normal, 4000);
      };
      normal();
      entry.append(actions);
    }
    breedPillsEl.append(entry);
  }

}

let lastHeroCat: CatSkinConfig | undefined;

function renderHero(cat: CatSkinConfig | undefined): void {
  const name = document.getElementById('hero-cat-name')!;
  setText(name, cat ? formatBreedPillLabel(cat) : '');
  if (cat !== lastHeroCat) {
    const avatar = document.getElementById('hero-cat-avatar')!;
    avatar.replaceChildren(...(cat ? [catPortrait(cat)] : []));
    lastHeroCat = cat;
  }
  for (const id of ['hero-cat-prev', 'hero-cat-next']) {
    const button = document.getElementById(id) as HTMLButtonElement;
    button.disabled = catList.length < 2;
  }
}

function selectMenuCat(id: string): void {
  if (id === settings.catBreed) return;
  if (nameTagDebounceTimer !== null) {
    window.clearTimeout(nameTagDebounceTimer);
    nameTagDebounceTimer = null;
  }
  nameTagComposing = false;
  void applySettingsPatch({ catBreed: id });
}

function stepMenuCat(direction: -1 | 1): void {
  if (catList.length < 2) return;
  const current = Math.max(0, catList.findIndex(cat => cat.id === settings.catBreed));
  selectMenuCat(catList[(current + direction + catList.length) % catList.length].id);
}

function syncCustomBilingualLabels(): void {
  if (audioCardTitleEl) audioCardTitleEl.textContent = t('menu.section_audio');
  if (companionCardTitleEl) companionCardTitleEl.textContent = t('menu.section_companion_privacy');
  if (sysDisplayTitleEl) sysDisplayTitleEl.textContent = t('menu.section_display');
  if (sysStartupTitleEl) sysStartupTitleEl.textContent = t('menu.section_startup');
}

function syncInteractCollapseUI(): void {
  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbLabelKey =
    kbLayout === '98'
      ? 'menu.kb_98_short'
      : kbLayout === '108'
        ? 'menu.kb_108_short'
        : kbLayout === 'macbook'
          ? 'menu.kb_macbook'
          : 'menu.kb_65_short';


  const orientKey = settings.keyboardOrientation === 'viewer' ? 'menu.kb_viewer' : 'menu.kb_cat';
  if (kbSummaryPillEl) {
    kbSummaryPillEl.textContent = `${t(kbLabelKey)} · ${t(orientKey)}`;
    kbSummaryPillEl.classList.toggle('hidden', !interactCollapsed.keyboard);
  }

  if (audioSummaryPillEl) {
    const volPct = Math.round(normalizeVolume(settings.soundVolume) * 100);
    audioSummaryPillEl.textContent = settings.soundMuted
      ? `🔇 ${t('menu.muted_short')}`
      : `🔊 ${volPct}%`;
    audioSummaryPillEl.classList.toggle('hidden', !interactCollapsed.audio);
  }

  if (companionSummaryPillEl) {
    companionSummaryPillEl.textContent =
      settings.privacyPasswordGuard !== false
        ? t('menu.summary_privacy_on')
        : t('menu.summary_privacy_off');
    companionSummaryPillEl.classList.toggle('hidden', !interactCollapsed.companion);
  }

  if (startupSummaryPillEl) {
    let label: string;
    if (petRuntimeStatus.pausedGuard) {
      label = t('menu.summary_startup_paused');
    } else if (settings.autostart && settings.autostartAdmin) {
      label = t('menu.summary_startup_admin');
    } else if (settings.autostart) {
      label = t('menu.summary_startup_auto');
    } else {
      label = t('menu.summary_startup_manual');
    }
    startupSummaryPillEl.textContent = label;
    startupSummaryPillEl.classList.toggle('hidden', !interactCollapsed.startup);
  }

  (Object.keys(interactCollapsed) as InteractSectionId[]).forEach((sectionId) => {
    const collapsed = interactCollapsed[sectionId];
    const card = document.querySelector<HTMLElement>(`[data-collapse-card="${sectionId}"]`);
    const btn = document.querySelector<HTMLButtonElement>(`[data-collapse-toggle="${sectionId}"]`);
    if (card) card.classList.toggle('is-collapsed', collapsed);
    if (btn) btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  });
}


function setToggleSwitch(id: string, on: boolean): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle('is-on', on);
  el.setAttribute('aria-checked', on ? 'true' : 'false');
}

function syncPetRuntimeUI(): void {
  setToggleSwitch('sw-pet-visible', petRuntimeStatus.visible && !petRuntimeStatus.pausedGuard);
  const pause = document.getElementById('sw-pause-guard')!;
  pause.setAttribute('aria-pressed', String(petRuntimeStatus.pausedGuard));
  setText(pause, t(petRuntimeStatus.pausedGuard ? 'menu.pause_resume' : 'menu.pause_now'));
  syncInteractCollapseUI();

  if (petStatusBannerEl) {
    const showBanner = petRuntimeStatus.pausedGuard || !petRuntimeStatus.visible;
    petStatusBannerEl.classList.toggle('hidden', !showBanner);
    petStatusBannerEl.classList.toggle('is-paused', petRuntimeStatus.pausedGuard);
    if (petStatusTextEl) {
      const statusText = t(
        petRuntimeStatus.pausedGuard ? 'menu.pet_paused_banner' : 'menu.pet_hidden_banner',
      );
      petStatusTextEl.textContent = statusText;
      petStatusTextEl.title = statusText;
    }
    if (btnPetStatusRestoreEl) {
      btnPetStatusRestoreEl.textContent = t(
        petRuntimeStatus.pausedGuard ? 'menu.resume_pet_btn' : 'menu.show_pet_btn',
      );
    }
  }
}

function syncDisplaySelectTooltip(): void {
  if (!displaySelectEl) return;
  const selectedOpt = displaySelectEl.options[displaySelectEl.selectedIndex];
  displaySelectEl.title = selectedOpt?.textContent ?? '';
}

function syncDisplaySelectorUI(): void {
  if (!displaySelectRowEl || !displaySelectEl) return;
  const shouldShow =
    displaySelectorState.supported &&
    (displaySelectorState.displays.length > 1 || Boolean(displaySelectorState.selectedId));
  displaySelectRowEl.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) {
    displaySelectEl.title = '';
    return;
  }

  const currentVal = displaySelectorState.selectedId ?? '';
  displaySelectEl.innerHTML = '';

  const freeOpt = document.createElement('option');
  freeOpt.value = '';
  freeOpt.textContent = t('menu.display_free');
  displaySelectEl.appendChild(freeOpt);

  for (const d of displaySelectorState.displays) {
    const opt = document.createElement('option');
    opt.value = d.id;
    const role = d.primary ? t('menu.display_primary') : t('menu.display_nth', { n: d.index });
    opt.textContent = d.name ? `${d.name} (${role})` : role;
    displaySelectEl.appendChild(opt);
  }

  displaySelectEl.value = currentVal;
  syncDisplaySelectTooltip();
}

function syncUI(): void {
  if (!menuVisible) return;
  const uiStyle = normalizeUiStyle(settings.uiStyle);
  setAppTheme(document.documentElement, settings.uiTheme);
  document.documentElement.dataset.uiStyle = uiStyle;
  for (const group of document.querySelectorAll<HTMLElement>('[data-style-setting]')) {
    const key = group.dataset.styleSetting as 'uiStyle' | 'agentBubbleStyle';
    for (const button of group.querySelectorAll<HTMLButtonElement>('[data-ui-style-value]')) {
      const active = !(key === 'agentBubbleStyle' && settings.agentBubbleFollowsUi) &&
        button.dataset.uiStyleValue === normalizeUiStyle(settings[key]);
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }
  for (const group of document.querySelectorAll<HTMLElement>('[data-app-theme]')) {
    const key = group.dataset.appTheme as 'uiTheme' | 'agentBubbleTheme';
    const selected = key === 'agentBubbleTheme' && (settings[key] === 'ui' || settings[key] === 'system')
      ? 'ui' : normalizeAppThemeMode(settings[key]);
    for (const button of group.querySelectorAll<HTMLButtonElement>('[data-theme-mode]')) {
      const active = button.dataset.themeMode === selected;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  setActiveLocale(settings.language, resolvedBackendLocale);
  applyDomTranslations();
  const syncBubbleButton = document.querySelector<HTMLButtonElement>('[data-action="sync-bubble-style"]');
  syncBubbleButton?.classList.toggle('active', Boolean(settings.agentBubbleFollowsUi));
  syncBubbleButton?.setAttribute('aria-pressed', String(Boolean(settings.agentBubbleFollowsUi)));
  syncCustomBilingualLabels();
  document.getElementById('ui-style-badge')!.textContent =
    t(uiStyle === 'storybook' ? 'menu.ui_storybook_short' : 'menu.ui_native_short');
  renderDeskSkins();
  renderMcpConnection();

  if (lockKbdEl) {
    lockKbdEl.textContent = isMacPlatform() ? 'Option' : 'Alt';
  }
  const macModPrefix = isMacPlatform() ? '⌥⇧' : 'Alt+Shift+';
  if (emotionHotkeysKbdEl) {
    emotionHotkeysKbdEl.textContent = `${macModPrefix}1~6`;
  }
  document.querySelectorAll<HTMLButtonElement>('[data-emotion]').forEach((btn) => {
    const key = btn.dataset.hotkey;
    if (key) {
      btn.title = `${macModPrefix}${key}`;
    }
  });

  setToggleSwitch('sw-handover', settings.handoverEnabled !== false);
  setToggleSwitch('sw-treat-toast', settings.treatToastEnabled !== false);
  setToggleSwitch('sw-privacy', settings.privacyPasswordGuard !== false);
  setToggleSwitch('sw-bubbles', settings.showKeyBubbles);
  setToggleSwitch('sw-lock', settings.clickThroughLocked);
  setToggleSwitch('sw-sound', settings.soundEnabled);
  setToggleSwitch('sw-idle-purr', Boolean(settings.idlePurrEnabled));
  setToggleSwitch('sw-typing-sound', Boolean(settings.typingSoundEnabled));
  setToggleSwitch('sw-emotion-hotkeys', settings.expressionHotkeys !== false);
  setToggleSwitch('sw-top', settings.alwaysOnTop);
  setToggleSwitch('sw-yield-fullscreen', Boolean(settings.yieldOnFullscreen));
  setToggleSwitch('sw-autostart', settings.autostart);
  setToggleSwitch('sw-autostart-admin', Boolean(settings.autostart && settings.autostartAdmin));
  renderPauseHotkeyUI();
  if (autostartAdminWrapEl) {
    autostartAdminWrapEl.classList.toggle('hidden', !adminStatus.supported);
  }
  syncPetRuntimeUI();
  syncDisplaySelectorUI();
  setToggleSwitch('sw-mcp', settings.mcpEnabled);
  setToggleSwitch('sw-obs', Boolean(settings.obsEnabled));
  setToggleSwitch('sw-obs-hide', Boolean(settings.obsEnabled && settings.obsHidePet));
  setToggleSwitch('sw-live', Boolean(settings.liveCaptureEnabled));
  setToggleSwitch('sw-live-hide', Boolean(settings.liveCaptureEnabled && settings.liveHidePet));

  if (btnHeaderLockEl) {
    btnHeaderLockEl.classList.toggle('is-locked', settings.clickThroughLocked);
    btnHeaderLockEl.setAttribute('aria-pressed', settings.clickThroughLocked ? 'true' : 'false');
  }

  const adminText = t(adminStatus.elevated ? 'menu.admin_ready' : 'menu.admin_restart');
  const macDiagText = t('menu.mac_input_diag');
  const showHeaderShield = adminStatus.supported || Boolean(adminStatus.macInputDiag);
  if (btnHeaderAdminEl) {
    btnHeaderAdminEl.classList.toggle('hidden', !showHeaderShield);
    btnHeaderAdminEl.classList.toggle('is-elevated', adminStatus.supported && adminStatus.elevated);
    btnHeaderAdminEl.disabled = adminStatus.supported && adminStatus.elevated;
    btnHeaderAdminEl.dataset.action = adminStatus.supported ? 'restart-admin' : 'mac-input-diag';
    const headerTip = adminStatus.supported ? adminText : macDiagText;
    btnHeaderAdminEl.title = headerTip;
    btnHeaderAdminEl.setAttribute('aria-label', headerTip);
  }
  if (btnFooterAdminEl) {
    btnFooterAdminEl.classList.toggle('hidden', !adminStatus.supported);
    btnFooterAdminEl.classList.toggle('is-elevated', adminStatus.elevated);
    btnFooterAdminEl.disabled = adminStatus.elevated;
    btnFooterAdminEl.title = adminText;
    btnFooterAdminEl.setAttribute('aria-label', adminText);
  }
  if (footerAdminLabelEl) {
    footerAdminLabelEl.textContent = t(adminStatus.elevated ? 'menu.admin_pill_ready' : 'menu.admin_pill');
  }
  if (sysAdminBannerEl) {
    sysAdminBannerEl.classList.toggle('hidden', !showHeaderShield);
  }
  if (btnRestartAdminEl) {
    btnRestartAdminEl.classList.toggle('hidden', !adminStatus.supported);
    btnRestartAdminEl.classList.toggle('is-elevated', adminStatus.elevated);
    btnRestartAdminEl.disabled = adminStatus.elevated;
    btnRestartAdminEl.title = adminText;
  }
  if (adminRestartLabelEl) {
    adminRestartLabelEl.textContent = adminText;
  }
  if (btnMacInputDiagEl) {
    btnMacInputDiagEl.classList.toggle('hidden', !adminStatus.macInputDiag);
    btnMacInputDiagEl.title = macDiagText;
  }
  btnResetMacInputPermissionsEl?.classList.toggle('hidden', !adminStatus.macInputDiag);
  if (macInputDiagLabelEl) {
    macInputDiagLabelEl.textContent = macDiagText;
  }

  // Conditionally reveal MCP, OBS & Live Capture bodies only when enabled
  if (mcpCardBodyEl) {
    mcpCardBodyEl.querySelector('.mcp-copy-row')?.classList.toggle('hidden', !settings.mcpEnabled);
  }
  if (obsCardBodyEl) {
    obsCardBodyEl.classList.toggle('hidden', !settings.obsEnabled);
  }
  if (obsPortPillEl) {
    obsPortPillEl.textContent = `:${settings.obsPort || 27432}`;
    obsPortPillEl.classList.toggle('hidden', !settings.obsEnabled);
  }
  if (liveCardBodyEl) {
    liveCardBodyEl.classList.toggle('hidden', !settings.liveCaptureEnabled);
  }
  const liveChromaColor =
    settings.liveChromaColor === 'green' || settings.liveChromaColor === 'magenta'
      ? settings.liveChromaColor
      : 'blue';
  document.querySelectorAll<HTMLButtonElement>('[data-livechroma]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.livechroma === liveChromaColor);
  });
  const obsEyeAnchor = normalizeObsEyeAnchor(settings.obsEyeAnchor);
  document.querySelectorAll<HTMLSelectElement>('[data-obs-eye-anchor-select]').forEach((sel) => {
    sel.value = obsEyeAnchor;
  });

  const obsHint = document.getElementById('obs-copy-hint');
  if (obsHint && !obsHint.classList.contains('copied')) {
    obsHint.textContent = t('menu.obs_hint');
  }
  const mcpHint = document.getElementById('mcp-copy-hint');
  if (mcpHint && !mcpHint.classList.contains('copied')) {
    mcpHint.textContent = t('menu.copy_mcp');
  }
  const hooksHint = document.getElementById('hooks-copy-hint');
  if (hooksHint && !hooksHint.classList.contains('copied')) {
    hooksHint.textContent = t('menu.copy_hooks');
  }
  const shortcutHint = document.getElementById('shortcut-hint');
  if (shortcutHint && !shortcutHint.classList.contains('copied')) {
    shortcutHint.textContent = t('menu.desktop_shortcut_short');
  }

  if (!sliderDragging) {
    updateScaleSliderVisual(settings.scale);
  }
  if (!opacitySliderDragging) {
    updateOpacitySliderVisual(settings.opacity);
  }
  if (!volumeSliderDragging) {
    updateVolumeSliderVisual(settings.soundVolume, settings.soundMuted);
  }

  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  syncDeskOptions(settings, isMacPlatform() || isWindowsPlatform(), padUnavailable);
  document.querySelectorAll<HTMLButtonElement>('[data-kblayout]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kblayout === kbLayout);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-kborient]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kborient === kbOrient);
  });
  const tailMode = settings.tailKeyMode ?? 'smart';
  document.querySelectorAll<HTMLButtonElement>('[data-tailmode]').forEach(btn => {
    const active = btn.dataset.tailmode === tailMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const tailPicker = document.getElementById('btn-pick-tail') as HTMLButtonElement;
  tailPicker.hidden = tailMode !== 'custom';
  document.getElementById('tail-keys-count')!.textContent =
    t('menu.tail_keys_count', { count: (settings.tailKeyIds ?? DEFAULT_TAIL_KEY_IDS).length });

  const fpsCap = settings.fpsCap === 30 ? '30' : settings.fpsCap === 60 ? '60' : '0';
  document.querySelectorAll<HTMLButtonElement>('[data-fpscap]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fpscap === fpsCap);
  });

  const langSetting = normalizeLanguageSetting(settings.language);
  if (langSelectEl) {
    langSelectEl.value = langSetting;
  }

  renderTreatInventory();

  syncInteractCollapseUI();

  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  renderBreedPills();
  renderHero(activeCat);
  for (const button of document.querySelectorAll<HTMLButtonElement>('.house-top button[data-i18n-title]:not(#btn-header-admin)')) {
    button.setAttribute('aria-label', button.title);
  }
  const dock = document.querySelector<HTMLElement>('.menu-dock')!;
  dock.setAttribute('aria-label', dock.title);

  const collarColor =
    settings.collarColor === 'red' ||
    settings.collarColor === 'blue' ||
    settings.collarColor === 'pink' ||
    settings.collarColor === 'green'
      ? settings.collarColor
      : 'none';
  document.querySelectorAll<HTMLButtonElement>('[data-collar]').forEach((btn) => {
    const isActive = btn.dataset.collar === collarColor;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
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
  document.getElementById('nametag-shape-row')!.classList.toggle('hidden', nameTagMatRowEl?.classList.contains('hidden') ?? true);
  document.querySelectorAll<HTMLButtonElement>('[data-tagshape]').forEach(btn => {
    const active = btn.dataset.tagshape === activeTagEntry.shape;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tagmat]').forEach((btn) => {
    const isActive = btn.dataset.tagmat === activeTagEntry.material;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
  });

  const headphoneMode =
    settings.headphoneMode === 'auto' || settings.headphoneMode === 'on'
      ? settings.headphoneMode
      : 'off';
  document.querySelectorAll<HTMLButtonElement>('[data-headphonemode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.headphonemode === headphoneMode);
  });

  document.getElementById('tablet-row')?.classList.toggle('hidden', selectedPointer(settings) !== 'tablet');
  const tabletMode =
    settings.tabletMode === 'mouse' || settings.tabletMode === 'tablet'
      ? settings.tabletMode
      : 'auto';
  document.querySelectorAll<HTMLButtonElement>('[data-tabletmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tabletmode === tabletMode);
  });

  const gamepadMode =
    settings.gamepadMode === 'off' || settings.gamepadMode === 'on'
      ? settings.gamepadMode
      : 'auto';
  document.querySelectorAll<HTMLButtonElement>('[data-gamepadmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.gamepadmode === gamepadMode);
  });

  const eyeGazeMode: 'screen' | 'window' = settings.eyeGazeMode === 'window' ? 'window' : 'screen';
  document.querySelectorAll<HTMLButtonElement>('[data-eyegazemode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.eyegazemode === eyeGazeMode);
  });
  const hoverFadeMode: 'off' | 'ctrl' | 'locked' =
    settings.hoverFadeMode === 'ctrl' || settings.hoverFadeMode === 'locked'
      ? settings.hoverFadeMode
      : 'off';
  document.querySelectorAll<HTMLButtonElement>('[data-hoverfade]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.hoverfade === hoverFadeMode);
  });

  const headerEl = document.getElementById('menu-header');
  if (headerEl && activeCat) {
    headerEl.title = formatBreedPillLabel(activeCat);
  }

  if (!updateBusy) {
    renderFooterUpdateState();
  }
}

async function applySettingsPatch(patch: Partial<AppSettings>): Promise<void> {
  const seq = ++settingsPatchSeq;
  settings = { ...settings, ...patch };
  syncUI();
  if (!inTauriMode) return;
  try {
    const updated = await invoke<AppSettings>('update_settings', { patch: settings });
    if (seq !== settingsPatchSeq) return;
    settings = updated;
    syncUI();
  } catch (err) {
    console.error('Failed to update settings:', err);
  }
}

let autostartBusy = false;

async function applyAutostartMode(nextAutostart: boolean, nextAdmin: boolean): Promise<void> {
  if (autostartBusy) return;
  autostartBusy = true;
  if (swAutostartEl) swAutostartEl.disabled = true;
  if (swAutostartAdminEl) swAutostartAdminEl.disabled = true;
  try {
    const updated = await invoke<AppSettings>('set_autostart_mode', {
      autostart: nextAutostart,
      autostartAdmin: nextAutostart && nextAdmin,
    });
    settings = { ...settings, ...updated };
    syncUI();
  } catch (err) {
    // UAC cancelled or OS denied: refresh UI from honest backend state
    console.warn('Autostart mode change aborted:', err);
    syncUI();
  } finally {
    autostartBusy = false;
    if (swAutostartEl) swAutostartEl.disabled = false;
    if (swAutostartAdminEl) swAutostartAdminEl.disabled = false;
  }
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
}

async function copyMcpConfig(): Promise<void> {
  const hint = document.getElementById('mcp-copy-hint');
  try {
    const jsonText = await invoke<string>('get_mcp_config');
    await copyText(jsonText);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      menuTimeout(() => {
        hint.textContent = t('menu.copy_mcp');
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
    await copyText(jsonText);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      menuTimeout(() => {
        hint.textContent = t('menu.copy_hooks');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy Agent hooks config:', err);
  }
}

async function copyObsUrl(): Promise<void> {
  const hint = document.getElementById('obs-copy-hint');
  try {
    if (!settings.obsEnabled) {
      await applySettingsPatch({ obsEnabled: true });
    }
    const url = await invoke<string>('get_obs_url');
    await copyText(url);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      menuTimeout(() => {
        hint.classList.remove('copied');
        hint.textContent = t('menu.obs_hint');
      }, 2000);
    }
  } catch (err) {
    console.error('Failed to copy OBS url:', err);
  }
}

async function createDesktopShortcut(): Promise<void> {
  const hint = document.getElementById('shortcut-hint');
  try {
    await invoke<string>('create_desktop_shortcut');
    if (hint) {
      hint.textContent = t('menu.created_hint');
      hint.classList.add('copied');
      menuTimeout(() => {
        hint.textContent = t('menu.desktop_shortcut_short');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to create shortcut:', err);
    if (hint) {
      hint.textContent = '✕';
      menuTimeout(() => {
        hint.textContent = t('menu.desktop_shortcut_short');
      }, 1800);
    }
  }
}

function showUpdateSummary(info: UpdateInfo): void {
  showWorkshopStatus([t('toast.available', { ver: info.latestVersion }), info.notesSummary]
    .filter(Boolean).join('\n'));
  document.getElementById('btn-open-update')!.hidden = false;
}

async function triggerManualUpdateCheck(): Promise<void> {
  if (updateBusy) return;
  if (cachedUpdateInfo?.hasUpdate) {
    await invoke('open_release_page', { url: cachedUpdateInfo.releaseUrl });
    return;
  }

  updateBusy = true;
  renderFooterUpdateState(t('menu.checking_short'));
  try {
    const info = await invoke<UpdateInfo>('check_for_update');
    cachedUpdateInfo = info;
    if (info.hasUpdate) showUpdateSummary(info);
    else showWorkshopStatus(t('toast.up_to_date', { ver: info.currentVersion }));
  } catch {
    showWorkshopStatus(t('toast.release_unavailable'));
  } finally {
    updateBusy = false;
    renderFooterUpdateState();
  }
}

async function bootstrap(): Promise<void> {
  if (!isWindowsPlatform()) {
    const shortcutBtn = document.getElementById('btn-desktop-shortcut');
    if (shortcutBtn) shortcutBtn.classList.add('hidden');
    const actionRow = document.getElementById('sys-action-row');
    if (actionRow) actionRow.classList.add('single-action');
  }

  let resolveInitReady!: () => void;
  const initReadyPromise = new Promise<void>((resolve) => {
    resolveInitReady = resolve;
  });

  document.querySelector<HTMLElement>('.menu-dock')?.addEventListener('keydown', event => {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const current = MENU_PAGES.indexOf(activePage);
    const next = step ? MENU_PAGES[(current + step + MENU_PAGES.length) % MENU_PAGES.length]
      : event.key === 'Home' ? MENU_PAGES[0] : event.key === 'End' ? MENU_PAGES.at(-1) : undefined;
    if (!next) return;
    event.preventDefault();
    switchPage(next);
    document.getElementById(`dock-${next}`)?.focus();
  });

  // Register menu click delegation immediately so fast clicks right after side-menu
  // recreation (post 25s idle destroy) are queued behind initial IPC load rather than dropped.
  menuEl.addEventListener('click', (e) => {
    const tabBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]');
    if (tabBtn) {
      const next = tabBtn.dataset.tab;
      if (isMenuPage(next)) switchPage(next);
      return;
    }

    const collapseBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-collapse-toggle]');
    if (collapseBtn) {
      const section = collapseBtn.dataset.collapseToggle as InteractSectionId | undefined;
      if (section && section in interactCollapsed) {
        interactCollapsed[section] = !interactCollapsed[section];
        saveInteractCollapsed(interactCollapsed);
        syncInteractCollapseUI();
      }
      return;
    }

    const target = (e.target as HTMLElement).closest<HTMLElement>(
      '[data-action], [data-emotion], [data-treatflavor], [data-breed], [data-collar], [data-tagmat], [data-tagshape], [data-headphonemode], [data-tabletmode], [data-gamepadmode], [data-eyegazemode], [data-hoverfade], [data-kblayout], [data-kborient], [data-tailmode], [data-pointer], [data-finish], [data-fpscap], [data-livechroma]',
    );
    if (!target) return;

    void initReadyPromise.then(() => {

      const emotionAttr = target.dataset.emotion;
      if (emotionAttr) {
        target.classList.add('is-fired');
        menuTimeout(() => target.classList.remove('is-fired'), 180);
        void invoke('trigger_pet_emotion', { emotion: emotionAttr }).catch(() => {});
        return;
      }

      const liveChromaAttr = target.dataset.livechroma;
      if (liveChromaAttr === 'blue' || liveChromaAttr === 'green' || liveChromaAttr === 'magenta') {
        void applySettingsPatch({ liveChromaColor: liveChromaAttr });
        return;
      }

      const fpsAttr = target.dataset.fpscap;
      if (fpsAttr === '0' || fpsAttr === '30' || fpsAttr === '60') {
        void applySettingsPatch({ fpsCap: fpsAttr === '30' ? 30 : fpsAttr === '60' ? 60 : 0 });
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

      const shape = target.dataset.tagshape;
      if (shape === 'cat' || shape === 'fish') {
        const id = settings.catBreed || 'buding';
        const cat = catList.find(entry => entry.id === id);
        const tag = resolveCatNameTagEntry(id, settings.catNameTags, cat?.name, cat?.builtin !== false);
        void applySettingsPatch({ catNameTags: { ...settings.catNameTags, [id]: { ...tag, shape } } });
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
      if (pointer === 'mouse' || pointer === 'trackpad' || pointer === 'tablet') {
        void applySettingsPatch({ pointerDevice: pointer, trackpadEnabled: pointer === 'trackpad' });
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
        return;
      }

      const tailMode = target.dataset.tailmode;
      if (tailMode === 'smart' || tailMode === 'custom' || tailMode === 'edge' || tailMode === 'off') {
        void applySettingsPatch({ tailKeyMode: tailMode });
        return;
      }

      const kbOrientAttr = target.dataset.kborient;
      if (kbOrientAttr === 'cat' || kbOrientAttr === 'viewer') {
        void applySettingsPatch({ keyboardOrientation: kbOrientAttr });
        return;
      }

      const breedAttr = target.dataset.breed;
      if (breedAttr) {
        selectMenuCat(breedAttr);
        return;
      }

      switch (target.dataset.action) {
        case 'toggle-privacy':
          void applySettingsPatch({ privacyPasswordGuard: !(settings.privacyPasswordGuard !== false) });
          break;
        case 'toggle-bubbles':
          void applySettingsPatch({ showKeyBubbles: !settings.showKeyBubbles });
          break;
        case 'toggle-lock':
          void applySettingsPatch({ clickThroughLocked: !settings.clickThroughLocked });
          closeMenu();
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
            void invoke('preview_sound_volume', { volume: nextVol, muted: false }).catch(() => {});
            void applySettingsPatch({ soundMuted: false, soundVolume: nextVol });
          } else {
            void invoke('preview_sound_volume', { volume: curVol, muted: true }).catch(() => {});
            void applySettingsPatch({ soundMuted: true });
          }
          break;
        }
        case 'toggle-expression-hotkeys':
          void applySettingsPatch({ expressionHotkeys: !(settings.expressionHotkeys !== false) });
          break;
        case 'toggle-top':
          void applySettingsPatch({ alwaysOnTop: !settings.alwaysOnTop });
          break;
        case 'restore-pet-status':
          void invoke<PetRuntimeStatus>('set_pet_visible_from_menu', { visible: true })
            .then((next) => {
              petRuntimeStatus = next;
              syncPetRuntimeUI();
            })
            .catch(() => {});
          break;
        case 'toggle-pet-visible': {
          const currentlyVisible = petRuntimeStatus.visible && !petRuntimeStatus.pausedGuard;
          void invoke<PetRuntimeStatus>('set_pet_visible_from_menu', {
            visible: !currentlyVisible,
          })
            .then((next) => {
              petRuntimeStatus = next;
              syncPetRuntimeUI();
            })
            .catch(() => {});
          break;
        }
        case 'toggle-pause-guard':
          void invoke<PetRuntimeStatus>('toggle_pause_guard_from_menu')
            .then((next) => {
              petRuntimeStatus = next;
              syncPetRuntimeUI();
            })
            .catch(() => {});
          break;
        case 'toggle-yield-fullscreen':
          void applySettingsPatch({ yieldOnFullscreen: !settings.yieldOnFullscreen });
          break;
        case 'toggle-autostart':
          void applyAutostartMode(!settings.autostart, false);
          break;
        case 'toggle-autostart-admin':
          if (adminStatus.supported) {
            void applyAutostartMode(true, !(settings.autostart && settings.autostartAdmin));
          }
          break;
        case 'toggle-obs': {
          const nextObs = !settings.obsEnabled;
          void applySettingsPatch({
            obsEnabled: nextObs,
            obsHidePet: nextObs ? settings.obsHidePet : false,
          });
          break;
        }
        case 'copy-obs':
          void copyObsUrl();
          break;
        case 'toggle-obs-hide': {
          const nextHide = !settings.obsHidePet;
          void applySettingsPatch({ obsHidePet: nextHide });
          if (nextHide) {
            closeMenu();
          }
          break;
        }
        case 'toggle-live-capture': {
          const nextLive = !settings.liveCaptureEnabled;
          void applySettingsPatch({
            liveCaptureEnabled: nextLive,
            liveHidePet: nextLive ? Boolean(settings.liveHidePet) : false,
          });
          break;
        }
        case 'toggle-live-hide': {
          const nextHide = !settings.liveHidePet;
          void applySettingsPatch({ liveHidePet: nextHide });
          if (nextHide) {
            closeMenu();
          }
          break;
        }
        case 'toggle-mcp':
          void applySettingsPatch({ mcpEnabled: !settings.mcpEnabled });
          break;
        case 'copy-mcp':
          void copyMcpConfig();
          break;
        case 'copy-hooks':
          void copyAgentHooksConfig();
          break;
        case 'prev-cat':
          stepMenuCat(-1);
          break;
        case 'next-cat':
          stepMenuCat(1);
          break;
        case 'quick-theme':
          void applySettingsPatch({ uiTheme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' });
          break;
        case 'toggle-handover':
          void applySettingsPatch({ handoverEnabled: settings.handoverEnabled === false });
          break;
        case 'toggle-treat-toast':
          void applySettingsPatch({ treatToastEnabled: settings.treatToastEnabled === false });
          break;
        case 'sync-bubble-style':
          void applySettingsPatch({ agentBubbleFollowsUi: true, agentBubbleStyle: normalizeUiStyle(settings.uiStyle) });
          break;
        case 'test-ai-bubble':
          if (inTauriMode) void invoke('test_agent_bubble').catch(console.warn);
          break;
        case 'feed-treat':
          void feedTreat();
          break;
        case 'restart-admin':
          if (adminStatus.supported && !adminStatus.elevated) {
            closeMenu();
            void invoke('restart_as_admin').catch(() => {});
          }
          break;
        case 'mac-reset-input-permissions':
          if (adminStatus.macInputDiag) {
            closeMenu();
            void invoke('reset_macos_input_permissions').catch(console.error);
          }
          break;
        case 'mac-input-diag':
          if (adminStatus.macInputDiag) {
            const output = document.querySelector<HTMLElement>('#mac-input-status');
            void invoke<{
              accessibility: boolean; inputMonitoring: boolean; eventTapKeyboard: boolean;
              hid: boolean; secureInput: boolean; events: number;
            } | null>('diagnose_macos_input').then((result) => {
              if (!output || !result) return;
              const flag = (active: boolean) => active ? '已生效' : '未生效';
              output.textContent = [
                `辅助功能 ${flag(result.accessibility)} · 输入监控 ${flag(result.inputMonitoring)}`,
                `键盘通道 ${flag(result.eventTapKeyboard || result.hid)} · 已收到 ${result.events} 次按键`,
                ...(result.secureInput ? ['系统安全键盘输入正在阻止全局监听。'] : []),
              ].join('\n');
              output.hidden = false;
            }).catch(console.error);
          }
          break;
        case 'desktop-shortcut':
          void createDesktopShortcut();
          break;
        case 'open-tail-picker':
          void invoke('open_tail_picker_from_menu');
          break;
        case 'reset-pos':
          void invoke('reset_position');
          closeMenu();
          break;
        case 'check-update':
          void triggerManualUpdateCheck();
          break;
        case 'open-release':
          if (cachedUpdateInfo?.hasUpdate) void invoke('open_release_page', { url: cachedUpdateInfo.releaseUrl });
          break;
        case 'quit':
          void invoke('quit_app');
          break;
      }
    });
  });

  if (langSelectEl) {
    langSelectEl.addEventListener('change', () => {
      void initReadyPromise.then(() => {
        void applySettingsPatch({ language: normalizeLanguageSetting(langSelectEl.value) });
      });
    });
  }

  document.querySelectorAll<HTMLSelectElement>('[data-obs-eye-anchor-select]').forEach((sel) => {
    sel.addEventListener('change', () => {
      void initReadyPromise.then(() => {
        void applySettingsPatch({ obsEyeAnchor: normalizeObsEyeAnchor(sel.value) });
      });
    });
  });

  if (displaySelectEl) {
    displaySelectEl.addEventListener('change', () => {
      syncDisplaySelectTooltip();
      const nextId = displaySelectEl.value;
      void initReadyPromise.then(() =>
        invoke<DisplaySelectorState>('select_display_from_menu', { displayId: nextId })
          .then((next) => {
            displaySelectorState = next;
            syncDisplaySelectorUI();
          })
          .catch(() => {}),
      );
    });
  }

  const commitNameTagInput = (immediate: boolean) => {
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
      const nextTags: CatNameTagMap = {
        ...(settings.catNameTags ?? {}),
        [curId]: { ...curEntry, name: clean },
      };
      const patch: Partial<AppSettings> = { catNameTags: nextTags };
      if (clean.length > 0 && curCollar === 'none') {
        patch.collarColor = 'red';
      }
      void initReadyPromise.then(() => applySettingsPatch(patch));
    };
    if (immediate) {
      flush();
    } else {
      nameTagDebounceTimer = window.setTimeout(flush, 150);
    }
  };

  nameTagSwitch?.addEventListener('change', () => {
    const hidden = !nameTagSwitch.checked;
    void initReadyPromise.then(() => {
      const id = settings.catBreed || 'buding';
      const cat = catList.find((c) => c.id === id);
      const entry = resolveCatNameTagEntry(id, settings.catNameTags, cat?.name, cat?.builtin !== false);
      return applySettingsPatch({
        catNameTags: { ...settings.catNameTags, [id]: { ...entry, hidden } },
      });
    });
  });

  if (nameTagInputEl) {
    nameTagInputEl.addEventListener('compositionstart', () => {
      nameTagComposing = true;
    });
    nameTagInputEl.addEventListener('compositionend', () => {
      nameTagComposing = false;
      commitNameTagInput(true);
    });
    nameTagInputEl.addEventListener('input', () => {
      if (nameTagComposing) {
        if (nameTagClearBtnEl) {
          nameTagClearBtnEl.classList.toggle('hidden', nameTagInputEl.value.trim().length === 0);
        }
        return;
      }
      commitNameTagInput(false);
    });
    nameTagInputEl.addEventListener('blur', () => {
      if (nameTagComposing) return;
      const clean = sanitizeTagName(nameTagInputEl.value);
      nameTagInputEl.value = clean;
      commitNameTagInput(true);
    });
    nameTagInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && !nameTagComposing) {
        e.preventDefault();
        const clean = sanitizeTagName(nameTagInputEl.value);
        nameTagInputEl.value = clean;
        commitNameTagInput(true);
        nameTagInputEl.blur();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (!e.isComposing && !nameTagComposing) {
          nameTagInputEl.blur();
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
      void initReadyPromise.then(() =>
        applySettingsPatch({
          catNameTags: {
            ...(settings.catNameTags ?? {}),
            [curId]: { ...curEntry, name: '' },
          },
        }),
      );
    });
  }

  let inTauri = true;
  try {
    const [
      loadedSettings,
      loadedCats,
      ver,
      cachedUpd,
      resolvedLoc,
      loadedAdmin,
      loadedRuntime,
      loadedDisplays,
    ] = await Promise.all([
      invoke<AppSettings>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<string>('get_app_version'),
      invoke<UpdateInfo | null>('get_cached_update_info').catch(() => null),
      invoke<string>('get_resolved_locale').catch(() => ''),
      invoke<AdminStatus>('get_admin_status').catch(() => ({ supported: false, elevated: false })),
      invoke<PetRuntimeStatus>('get_pet_runtime_status').catch(() => ({
        visible: true,
        pausedGuard: false,
      })),
      invoke<DisplaySelectorState>('get_display_selector_state').catch(() => ({
        supported: false,
        selectedId: null,
        displays: [],
      })),
    ]);
    settings = loadedSettings;
    deskSkinRegistry.setExternal(await invoke<unknown[]>('get_desk_skin_manifests').catch(() => []));
    mcpListenPort = await invoke<number | null>('get_mcp_listen_port').catch(() => null);
    adminStatus = loadedAdmin;
    petRuntimeStatus = loadedRuntime;
    displaySelectorState = loadedDisplays;
    if (Array.isArray(loadedCats) && loadedCats.length > 0) {
      catList = loadedCats;
    }
    if (ver) {
      currentAppVersion = ver;
    }
    if (cachedUpd) {
      cachedUpdateInfo = cachedUpd;
    }
    if (resolvedLoc) {
      resolvedBackendLocale = resolvedLoc;
    }
  } catch (err) {
    inTauri = false;
    console.warn('Running menu outside Tauri IPC:', err);
    const startupTheme = (window as Window & { __BUDINGCAT_MENU_THEME__?: AppThemeMode }).__BUDINGCAT_MENU_THEME__;
    if (startupTheme) settings.uiTheme = normalizeAppThemeMode(startupTheme);
    const params = new URLSearchParams(window.location.search);
    settings.uiStyle = normalizeUiStyle(params.get('style'));
    const queryTheme = params.get('theme');
    if (queryTheme) settings.uiTheme = normalizeAppThemeMode(queryTheme);
    const qLang = params.get('lang');
    if (qLang) {
      settings.language = qLang;
      setActiveLocale(settings.language, resolvedBackendLocale);
    }
    if (params.get('obs') === '1') settings.obsEnabled = true;
    if (params.get('live') === '1') settings.liveCaptureEnabled = true;
    if (params.get('mcp') === '0') settings.mcpEnabled = false;
    const qBreed = params.get('breed');
    if (qBreed) settings.catBreed = qBreed;
    const qCollar = params.get('collar');
    if (
      qCollar === 'none' ||
      qCollar === 'red' ||
      qCollar === 'blue' ||
      qCollar === 'pink' ||
      qCollar === 'green'
    ) {
      settings.collarColor = qCollar;
    }
    const qNameTag = params.get('nametag');
    const qTagMat = params.get('tagmat');
    if (qNameTag !== null || isNameTagMaterial(qTagMat)) {
      const targetId = (settings.catBreed || 'buding').trim();
      const baseEntry = resolveCatNameTagEntry(targetId, settings.catNameTags);
      const nextName = qNameTag !== null ? sanitizeTagName(qNameTag) : baseEntry.name;
      const nextMat = isNameTagMaterial(qTagMat) ? qTagMat : baseEntry.material;
      settings.catNameTags = {
        ...(settings.catNameTags ?? {}),
        [targetId]: { ...baseEntry, name: nextName, material: nextMat },
      };
      if (nextName && settings.collarColor === 'none') {
        settings.collarColor = 'red';
      }
    }
    const qTab = params.get('tab');
    if (isMenuPage(qTab)) activePage = qTab;
    if (params.get('muted') === '1') settings.soundMuted = true;
    const qVol = params.get('vol');
    if (qVol !== null && Number.isFinite(Number(qVol))) {
      settings.soundVolume = normalizeVolume(Number(qVol));
    }
    if (params.get('collapsed') === '1') breedCollapsed = true;
    if (params.get('startup') === '1') interactCollapsed.startup = false;
    if (params.get('admin') === '1') adminStatus = { supported: true, elevated: false };
    const qFed = params.get('fed');
    if (qFed !== null && Number.isFinite(Number(qFed))) {
      settings.treatFedCount = Math.max(0, Math.floor(Number(qFed)));
    }
    const qFlavor = params.get('flavor');
    if (qFlavor === 'chicken' || qFlavor === 'salmon' || qFlavor === 'lobster') {
      settings.treatFlavor = qFlavor;
    }
    catList = [...DEFAULT_BUILTIN_CATS];
    const customN = Math.max(0, Math.min(24, Number(params.get('custom') || '0') || 0));
    for (let i = 1; i <= customN; i++) {
      catList.push({
        ...DEFAULT_BUILTIN_CATS[0],
        id: `custom-pet-${i}`,
        name: `定制萌宠 ${i}`,
        emoji: i % 2 === 0 ? '🦊' : '🐯',
        furColor: i % 3 === 0 ? '#7ec8e3' : i % 3 === 1 ? '#f4a261' : '#e76f51',
        accentColor: '#c8f538',
        builtin: false,
      });
    }
  }
  inTauriMode = inTauri;
  for (const group of document.querySelectorAll<HTMLElement>('[data-app-theme]')) {
    const key = group.dataset.appTheme as 'uiTheme' | 'agentBubbleTheme';
    for (const button of group.querySelectorAll<HTMLButtonElement>('[data-theme-mode]')) {
      button.addEventListener('click', () => {
        const mode = button.dataset.themeMode;
        void applySettingsPatch({ [key]: key === 'agentBubbleTheme' && mode === 'ui' ? 'ui' : normalizeAppThemeMode(mode) });
      });
    }
  }
  for (const group of document.querySelectorAll<HTMLElement>('[data-style-setting]')) {
    for (const button of group.querySelectorAll<HTMLButtonElement>('[data-ui-style-value]')) {
      button.addEventListener('click', () => {
        const setting = group.dataset.styleSetting as 'uiStyle' | 'agentBubbleStyle';
        const style = normalizeUiStyle(button.dataset.uiStyleValue);
        const patch: Partial<AppSettings> = setting === 'uiStyle'
          ? { uiStyle: style, ...(settings.agentBubbleFollowsUi ? { agentBubbleStyle: style } : {}) }
          : { agentBubbleStyle: style, agentBubbleFollowsUi: false };
        void applySettingsPatch(patch);
      });
    }
  }
  for (const button of document.querySelectorAll<HTMLElement>('[data-emotion]')) {
    const art = button.querySelector('.emotion-art');
    if (art) art.innerHTML = emotionIcon(button.dataset.emotion ?? '');
  }
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-desk-skin]')) {
    select.addEventListener('change', () => {
      const { slot } = deskSkinSelection(select);
      const deskSkins = { ...settings.deskSkins, [slot]: select.value };
      void applySettingsPatch(slot === 'macbook' ? { deskSkins, whiteKeyboard: macbookIsSilver(deskSkins) } : { deskSkins });
    });
  }
  let skinPickerOpen = false;
  const syncImportGuard = () => {
    if (inTauriMode && menuVisible) void invoke('set_character_import_active', { active: skinPickerOpen }).catch(() => {});
  };
  const closeSkinPicker = () => {
    if (!skinPickerOpen) return;
    skinPickerOpen = false;
    syncImportGuard();
  };
  window.addEventListener('focus', () => {
    if (skinPickerOpen) menuTimeout(closeSkinPicker, 250);
  });
  document.getElementById('btn-dismiss-feedback')?.addEventListener('click', () => showWorkshopStatus(''));
  document.getElementById('btn-reveal-skin')?.addEventListener('click', () => {
    void invoke('reveal_catalog_skin').catch(error => showWorkshopStatus(String(error)));
  });
  document.querySelector('#open-workshop')?.addEventListener('click', () => {
    showWorkshopStatus('');
    if (inTauriMode) {
      void invoke('open_workshop_window').catch(error => showWorkshopStatus(String(error)));
    } else {
      window.open('./workshop.html', '_blank', 'noopener');
    }
  });
  const skinFile = document.querySelector<HTMLInputElement>('#budingcat-file')!;
  document.querySelector('#import-budingcat')?.addEventListener('click', () => {
    if (inTauriMode) {
      skinPickerOpen = true;
      syncImportGuard();
      skinFile.click();
    } else {
      window.open('./workshop.html', '_blank', 'noopener');
    }
  });
  skinFile.addEventListener('cancel', closeSkinPicker);
  skinFile.addEventListener('change', async () => {
    closeSkinPicker();
    const file = skinFile.files?.[0];
    skinFile.value = '';
    if (!file) return;
    if (file.size > SKIN_ARCHIVE_LIMIT) {
      showWorkshopStatus(t('workshop.too_large'));
      return;
    }
    showWorkshopStatus(t('workshop.importing'));
    try {
      const archive = encodeBase64(new Uint8Array(await file.arrayBuffer()));
      await invoke('import_budingcat_zip', { archive, activate: true, replace: false });
      [catList, settings] = await Promise.all([
        invoke<CatSkinConfig[]>('get_cats'), invoke<AppSettings>('get_settings'),
      ]);
      syncUI();
      showWorkshopStatus(t('workshop.imported'));
    } catch (error) {
      showWorkshopStatus(String(error));
    }
  });
  const releaseMenu = () => {
    menuVisible = false;
    menuRevision++;
    for (const id of menuTimers) window.clearTimeout(id);
    menuTimers.clear();
    for (const button of document.querySelectorAll('.is-fired')) button.classList.remove('is-fired');
    closeSkinPicker();
    skinFile.value = '';
    breedPillsEl?.replaceChildren();
    document.getElementById('hero-cat-avatar')?.replaceChildren();
    catList = [];
    lastHeroCat = undefined;
    renderedGallery = undefined;
  };
  window.addEventListener('pagehide', releaseMenu, { once: true });
  await setActiveLocaleAsync(settings.language, resolvedBackendLocale);
  onLocaleLoaded(() => {
    syncUI();
    renderFooterUpdateState();
  });
  syncUI();
  renderFooterUpdateState();
  switchPage(activePage);
  resolveInitReady();

  if (btnBreedCollapseEl) {
    btnBreedCollapseEl.addEventListener('click', (e) => {
      e.stopPropagation();
      breedCollapsed = !breedCollapsed;
      saveBreedCollapsed(breedCollapsed);
      renderBreedPills();
    });
  }

  if (inTauri) {
    const [isWin7, hkStatus] = await Promise.all([
      invoke<boolean>('is_win7_ulw_mode').catch(() => false),
      invoke<string>('get_pause_hotkey_status').catch(() => 'active'),
    ]);
    if (hkStatus === 'conflict' || hkStatus === 'disabled' || hkStatus === 'active') {
      pauseHotkeyStatus = hkStatus;
    }
    if (isWin7) {
      document.documentElement.classList.add('win7-ulw-mode');
    }
    syncUI();
    if (isMacPlatform()) {
      await listen<boolean>('budingcat-trackpad-unavailable', (ev) => {
        padUnavailable = ev.payload;
        syncUI();
      });
      padUnavailable = await invoke<boolean>('trackpad_unavailable').catch(() => false);
      syncUI();
    }
  }

  document.getElementById('btn-close-menu')?.addEventListener('click', () => closeMenu());

  if (btnPauseHotkeyEl) {
    btnPauseHotkeyEl.addEventListener('click', (e) => {
      e.stopPropagation();
      recordingPauseHotkey = !recordingPauseHotkey;
      renderPauseHotkeyUI();
    });
  }

  if (btnPauseHotkeyClearEl) {
    btnPauseHotkeyClearEl.addEventListener('click', (e) => {
      e.stopPropagation();
      recordingPauseHotkey = false;
      pauseHotkeyStatus = 'disabled';
      void applySettingsPatch({ pauseHotkey: '' });
      renderPauseHotkeyUI();
    });
  }

  btnPauseHotkeyDefaultEl?.addEventListener('click', () => {
    recordingPauseHotkey = false;
    void initReadyPromise.then(() => applySettingsPatch({ pauseHotkey: 'Alt+Shift+P' }));
    renderPauseHotkeyUI();
  });
  window.addEventListener('blur', () => {
    if (recordingPauseHotkey) {
      recordingPauseHotkey = false;
      renderPauseHotkeyUI();
    }
  });

  window.addEventListener('click', (e) => {
    if (
      recordingPauseHotkey &&
      e.target instanceof Node &&
      !btnPauseHotkeyEl?.contains(e.target) &&
      !btnPauseHotkeyClearEl?.contains(e.target)
    ) {
      recordingPauseHotkey = false;
      renderPauseHotkeyUI();
    }
  });

  // Cross-platform browser accelerator blocker for macOS WKWebView
  window.addEventListener(
    'keydown',
    (e) => {
      if (recordingPauseHotkey) return;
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

  window.addEventListener('keydown', (e) => {
    if (recordingPauseHotkey) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        recordingPauseHotkey = false;
        renderPauseHotkeyUI();
        return;
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        recordingPauseHotkey = false;
        pauseHotkeyStatus = 'disabled';
        void applySettingsPatch({ pauseHotkey: '' });
        renderPauseHotkeyUI();
        return;
      }
      const combo = normalizeKeyboardEventToPauseHotkey(e);
      if (combo) {
        recordingPauseHotkey = false;
        void applySettingsPatch({ pauseHotkey: combo });
        renderPauseHotkeyUI();
      }
      return;
    }
    if (
      e.key === 'Escape' &&
      !e.isComposing &&
      !nameTagComposing &&
      document.activeElement !== nameTagInputEl
    ) {
      closeMenu();
    }
  });

  if (scaleSliderEl) {
    scaleSliderEl.addEventListener('pointerdown', () => {
      sliderDragging = true;
    });
    scaleSliderEl.addEventListener('input', () => {
      sliderDragging = true;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(scaleSliderEl.value) / 100));
      updateScaleSliderVisual(nextScale);
      void invoke('preview_scale', { scale: nextScale }).catch(() => {});
    });
    const commitSliderScale = () => {
      sliderDragging = false;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(scaleSliderEl.value) / 100));
      void applySettingsPatch({ scale: nextScale });
    };
    scaleSliderEl.addEventListener('change', commitSliderScale);
    scaleSliderEl.addEventListener('pointerup', () => {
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
    opacitySliderEl.addEventListener('pointerdown', () => {
      opacitySliderDragging = true;
    });
    opacitySliderEl.addEventListener('input', () => {
      opacitySliderDragging = true;
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(opacitySliderEl.value) / 100));
      updateOpacitySliderVisual(nextOpacity);
      void invoke('preview_opacity', { opacity: nextOpacity }).catch(() => {});
    });
    const commitSliderOpacity = () => {
      opacitySliderDragging = false;
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(opacitySliderEl.value) / 100));
      void applySettingsPatch({ opacity: nextOpacity });
    };
    opacitySliderEl.addEventListener('change', commitSliderOpacity);
    opacitySliderEl.addEventListener('pointerup', () => {
      opacitySliderDragging = false;
    });
  }

  if (opacityValueEl) {
    opacityValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      opacitySliderDragging = false;
      updateOpacitySliderVisual(1.0);
      void invoke('preview_opacity', { opacity: 1.0 }).catch(() => {});
      void applySettingsPatch({ opacity: 1.0 });
    });
  }

  if (volumeSliderEl) {
    volumeSliderEl.addEventListener('pointerdown', () => {
      volumeSliderDragging = true;
    });
    volumeSliderEl.addEventListener('input', () => {
      volumeSliderDragging = true;
      const nextVol = Math.max(0, Math.min(1, Number(volumeSliderEl.value) / 100));
      const nextMuted = nextVol <= 0.001;
      updateVolumeSliderVisual(nextVol, nextMuted);
      void invoke('preview_sound_volume', { volume: nextVol, muted: nextMuted }).catch(() => {});
    });
    const commitSliderVolume = () => {
      volumeSliderDragging = false;
      const nextVol = Math.max(0, Math.min(1, Number(volumeSliderEl.value) / 100));
      const nextMuted = nextVol <= 0.001;
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: nextMuted });
    };
    volumeSliderEl.addEventListener('change', commitSliderVolume);
    volumeSliderEl.addEventListener('pointerup', () => {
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
      void invoke('preview_sound_volume', { volume: nextVol, muted: false }).catch(() => {});
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: false });
    });
  }

  if (!inTauri) return;

  await listen<TreatRewardSettings>('budingcat-treat-progress', ({ payload }) => {
    if (!menuVisible) return;
    settings = acceptTreatProgress(settings, payload);
    renderTreatInventory();
  });

  await listen<AppSettings>('budingcat-settings', (ev) => {
    if (JSON.stringify(settings) === JSON.stringify(ev.payload)) return;
    const prevWinDisplayId = settings.windowsDisplayId ?? null;
    const prevMacDisplayId = settings.displayId ?? null;
    settings = ev.payload;
    const nextWinDisplayId = settings.windowsDisplayId ?? null;
    const nextMacDisplayId = settings.displayId ?? null;
    syncUI();
    if (
      prevWinDisplayId !== nextWinDisplayId ||
      prevMacDisplayId !== nextMacDisplayId
    ) {
      void invoke<DisplaySelectorState>('get_display_selector_state')
        .then((next) => {
          displaySelectorState = next;
          syncDisplaySelectorUI();
        })
        .catch(() => {});
    }
  });

  await listen<boolean>('budingcat-pet-visibility', (ev) => {
    petRuntimeStatus = { ...petRuntimeStatus, visible: Boolean(ev.payload) };
    syncPetRuntimeUI();
  });

  await listen<boolean>('budingcat-pause-guard', (ev) => {
    const paused = Boolean(ev.payload);
    petRuntimeStatus = {
      ...petRuntimeStatus,
      pausedGuard: paused,
      visible: paused ? false : petRuntimeStatus.visible,
    };
    syncPetRuntimeUI();
  });

  await listen<string>('budingcat-pause-hotkey-status', (ev) => {
    const st = ev.payload;
    if (st === 'active' || st === 'conflict' || st === 'disabled') {
      pauseHotkeyStatus = st;
      renderPauseHotkeyUI();
    }
  });

  await listen<CatSkinConfig[]>('budingcats', (ev) => {
    if (!menuVisible) return;
    if (Array.isArray(ev.payload) && ev.payload.length > 0) {
      catList = ev.payload;
      syncUI();
    }
  });

  await listen<UpdateInfo>('budingcat-update-available', ({ payload }) => {
    cachedUpdateInfo = payload;
    if (!updateBusy) renderFooterUpdateState();
  });

  await listen<UpdateProgressEvent>('budingcat-update-status', ({ payload }) => {
    if (payload.info) cachedUpdateInfo = payload.info;
    if (payload.stage === 'available' && payload.info) showUpdateSummary(payload.info);
    else if (payload.stage !== 'checking') showWorkshopStatus(payload.message);
    renderFooterUpdateState();
  });

  await listen('budingcat-menu-hidden', releaseMenu);
  await listen('budingcat-menu-opened', async () => {
    menuVisible = true;
    const revision = ++menuRevision;
    syncImportGuard();
    try {
      const [
        latestSettings,
        latestCats,
        cachedUpd,
        resolvedLoc,
        hkStatus,
        latestRuntime,
        latestDisplays,
      ] = await Promise.all([
        invoke<AppSettings>('get_settings'),
        invoke<CatSkinConfig[]>('get_cats'),
        invoke<UpdateInfo | null>('get_cached_update_info').catch(() => null),
        invoke<string>('get_resolved_locale').catch(() => ''),
        invoke<string>('get_pause_hotkey_status').catch(() => 'active'),
        invoke<PetRuntimeStatus>('get_pet_runtime_status').catch(() => petRuntimeStatus),
        invoke<DisplaySelectorState>('get_display_selector_state').catch(
          () => displaySelectorState,
        ),
      ]);
      const port = await invoke<number | null>('get_mcp_listen_port').catch(() => null);
      if (revision !== menuRevision) return;
      settings = latestSettings;
      mcpListenPort = port;
      petRuntimeStatus = latestRuntime;
      displaySelectorState = latestDisplays;
      recordingPauseHotkey = false;
      nameTagComposing = false;
      if (nameTagDebounceTimer !== null) {
        window.clearTimeout(nameTagDebounceTimer);
        nameTagDebounceTimer = null;
      }
      if (hkStatus === 'active' || hkStatus === 'conflict' || hkStatus === 'disabled') {
        pauseHotkeyStatus = hkStatus;
      }
      if (Array.isArray(latestCats) && latestCats.length > 0) {
        catList = latestCats;
      }
      if (cachedUpd) {
        cachedUpdateInfo = cachedUpd;
      }
      if (resolvedLoc) {
        resolvedBackendLocale = resolvedLoc;
      }
      syncUI();
      renderFooterUpdateState();
      if (tabBodyEl) tabBodyEl.scrollTop = 0;
    } catch {}
  });
}

void bootstrap();
