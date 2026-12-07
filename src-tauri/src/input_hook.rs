use serde::Serialize;
#[cfg(windows)]
use std::sync::atomic::AtomicI32;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InputEvent {
    KeyDown {
        vk: u32,
        scan: u32,
        repeat: bool,
    },
    KeyUp {
        vk: u32,
        scan: u32,
    },
    #[cfg(target_os = "macos")]
    Trackpad {
        points: Vec<crate::trackpad::PadPoint>,
    },
    MouseDown {
        button: String,
        #[cfg(target_os = "macos")]
        #[serde(skip_serializing_if = "Option::is_none")]
        point: Option<crate::trackpad::PadPoint>,
    },
    MouseUp {
        button: String,
    },
    MouseWheel {
        delta: i16,
    },
    MouseMove {
        x: i32,
        y: i32,
        nx: f64,
        ny: f64,
    },
    PrivacyTyping,
}

#[allow(dead_code)]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u8)]
enum KeySource {
    Primary = 0, // Windows WH_KEYBOARD_LL or macOS CGEventTap
    Hid = 1,     // macOS IOHIDManager (Karabiner VirtualHIDKeyboard / external BT keyboards)
    AppKit = 2,  // macOS NSEvent global monitor (Accessibility-backed passive fallback, #63)
}

enum RawHookMsg {
    KeyDown {
        vk: u32,
        scan: u32,
        source: KeySource,
    },
    KeyUp {
        vk: u32,
        scan: u32,
        source: KeySource,
    },
    MouseDown(&'static str),
    MouseUp(&'static str),
    MouseWheel(i16),
    MouseMove {
        x: i32,
        y: i32,
    },
    #[cfg(windows)]
    PauseHotkeyStatus(&'static str),
    #[cfg(windows)]
    TogglePauseHotkey,
}

static HOOK_TX: OnceLock<mpsc::SyncSender<RawHookMsg>> = OnceLock::new();
static KEY_EVENTS_RECEIVED: AtomicU64 = AtomicU64::new(0);
static ALT_HELD: AtomicBool = AtomicBool::new(false);
static CTRL_HELD: AtomicBool = AtomicBool::new(false);
static HOOKS_PAUSED: AtomicBool = AtomicBool::new(false);
static PASSWORD_PRIVACY_ACTIVE: AtomicBool = AtomicBool::new(false);
static EXPRESSION_HOTKEYS_ENABLED: AtomicBool = AtomicBool::new(true);
static PAUSE_HOTKEY_SPEC: OnceLock<std::sync::Mutex<String>> = OnceLock::new();
/// 0 = disabled, 1 = active/registered, 2 = conflict/unavailable
static PAUSE_HOTKEY_STATE: AtomicU32 = AtomicU32::new(0);
#[cfg(windows)]
const PAUSE_HOTKEY_UNSET: u32 = u32::MAX;
/// Lock-free packed Windows pause hotkey (`0` = disabled, `PAUSE_HOTKEY_UNSET` = fall back to
/// default spec; otherwise bit 30 = enabled, bits 16/17/18 = ctrl/alt/shift, bits 0..16 = vk)
/// so the `WH_KEYBOARD_LL` thread NEVER blocks on a mutex when applying hotkeys.
#[cfg(windows)]
static WIN_PAUSE_HOTKEY_PACKED: AtomicU32 = AtomicU32::new(PAUSE_HOTKEY_UNSET);
#[cfg(windows)]
static PASSIVE_RAW_INPUT_REQUESTED: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static RAW_MOUSE_READY: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static WIN_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
#[cfg(windows)]
static WIN_DISPLAY_SLEEPING: AtomicBool = AtomicBool::new(false);

/// Tracks independent Windows display/session sleep signals (lock screen, monitor power off,
/// and system suspend) so BudingCat freezes Canvas rendering to 0 FPS and trims WebView2
/// working set whenever the screen is off or locked, and wakes cleanly on unlock/resume.
#[cfg(any(windows, test))]
#[derive(Debug, Default, Copy, Clone, PartialEq, Eq)]
struct WindowsDisplaySleepTracker {
    session_locked: bool,
    system_suspended: bool,
    monitor_off: bool,
}

#[cfg(any(windows, test))]
impl WindowsDisplaySleepTracker {
    const fn new() -> Self {
        Self {
            session_locked: false,
            system_suspended: false,
            monitor_off: false,
        }
    }

    #[inline]
    fn is_sleeping(&self) -> bool {
        self.session_locked || self.system_suspended || self.monitor_off
    }

    fn apply_transition(&mut self, update: impl FnOnce(&mut Self)) -> Option<bool> {
        let before = self.is_sleeping();
        update(self);
        let after = self.is_sleeping();
        if after != before {
            Some(after)
        } else {
            None
        }
    }

    fn on_session_lock(&mut self) -> Option<bool> {
        self.apply_transition(|s| s.session_locked = true)
    }

    fn on_session_unlock(&mut self) -> Option<bool> {
        self.apply_transition(|s| {
            s.session_locked = false;
            s.monitor_off = false;
        })
    }

    fn on_system_suspend(&mut self) -> Option<bool> {
        self.apply_transition(|s| s.system_suspended = true)
    }

    fn on_system_resume(&mut self) -> Option<bool> {
        self.apply_transition(|s| {
            s.system_suspended = false;
            s.monitor_off = false;
        })
    }

    fn on_monitor_power(&mut self, off: bool) -> Option<bool> {
        self.apply_transition(|s| s.monitor_off = off)
    }
}

#[cfg(windows)]
static WIN_DISPLAY_SLEEP_TRACKER: std::sync::Mutex<WindowsDisplaySleepTracker> =
    std::sync::Mutex::new(WindowsDisplaySleepTracker::new());

#[cfg(windows)]
#[inline]
pub(crate) fn is_windows_display_sleeping() -> bool {
    WIN_DISPLAY_SLEEPING.load(Ordering::Acquire)
}

#[cfg(windows)]
fn notify_windows_display_sleep_transition(next: Option<bool>) {
    let Some(sleeping) = next else {
        return;
    };
    WIN_DISPLAY_SLEEPING.store(sleeping, Ordering::Release);
    if let Some(app) = WIN_APP_HANDLE.get() {
        let _ = app.emit_to("main", "budingcat-display-sleep", sleeping);
        if sleeping {
            let app_c = app.clone();
            let _ = std::thread::Builder::new()
                .name("budingcat-win-sleep-trim".to_string())
                .spawn(move || {
                    crate::trim_os_idle_memory(&app_c, true);
                });
        }
    }
}

#[cfg(windows)]
#[inline]
fn post_windows_thread_msg(tid_slot: &AtomicU32, msg: u32, wparam: usize, lparam: isize) {
    let tid = tid_slot.load(Ordering::SeqCst);
    if tid != 0 {
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::PostThreadMessageW(
                tid, msg, wparam, lparam,
            );
        }
    }
}

#[cfg(windows)]
#[inline]
fn win_tick_count_u32() -> u32 {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    unsafe { GetTickCount() }
}

/// Returns a non-zero 32-bit `GetTickCount()` stamp (mapping the 1-in-49.7-day `0` tick to `1`)
/// so `0` unambiguously means "no hook event received yet" in `LAST_KB_HOOK_TICK` / `LAST_MS_HOOK_TICK`.
#[cfg(windows)]
#[inline]
fn win_nonzero_tick32() -> u32 {
    let t = win_tick_count_u32();
    if t == 0 { 1 } else { t }
}

#[cfg(windows)]
fn pack_win_pause_hotkey(spec: &str) -> u32 {
    if spec.is_empty() {
        return 0;
    }
    let Some((ctrl, alt, shift, vk)) = crate::config::parse_pause_hotkey_vk(spec) else {
        return 0;
    };
    let mut packed = (vk & 0xFFFF) | (1 << 30);
    if ctrl {
        packed |= 1 << 16;
    }
    if alt {
        packed |= 1 << 17;
    }
    if shift {
        packed |= 1 << 18;
    }
    packed
}

#[cfg(windows)]
fn unpack_win_pause_hotkey(packed: u32) -> Option<(bool, bool, bool, u32)> {
    let effective = if packed == PAUSE_HOTKEY_UNSET {
        let def = crate::config::default_pause_hotkey();
        pack_win_pause_hotkey(&def)
    } else {
        packed
    };
    if (effective & (1 << 30)) == 0 {
        return None;
    }
    let vk = effective & 0xFFFF;
    if vk == 0 {
        return None;
    }
    let ctrl = (effective & (1 << 16)) != 0;
    let alt = (effective & (1 << 17)) != 0;
    let shift = (effective & (1 << 18)) != 0;
    Some((ctrl, alt, shift, vk))
}

/// Switches Windows global mouse capture between normal `WH_MOUSE_LL` and zero-blocking passive
/// Raw Input (`RIDEV_INPUTSINK`, Usage `0x02` Mouse ONLY) when heavy CAD/GPU/game apps are
/// foreground so Windows `RawInputThread` is never blocked synchronously on 1000-8000Hz mouse moves.
/// `WH_KEYBOARD_LL` stays active at all times (when unpaused) because keyboard rates are tiny and
/// background Raw Input (`0x06`) drops `keybd_event`/`SendInput`/IME/macro/AutoCAD-plugin input
/// and is commonly blocked by Windows 11/security keyboard guards (#185).
pub fn set_passive_raw_input_mode(enabled: bool) {
    #[cfg(windows)]
    {
        let prev = PASSIVE_RAW_INPUT_REQUESTED.swap(enabled, Ordering::SeqCst);
        if prev != enabled {
            post_windows_thread_msg(
                &WIN_RAW_TID,
                WM_BUDINGCAT_SET_PASSIVE_RAW_INPUT,
                enabled as usize,
                0,
            );
            post_windows_thread_msg(
                &WIN_HOOK_TID,
                WM_BUDINGCAT_SET_PASSIVE_RAW_INPUT,
                enabled as usize,
                0,
            );
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
    }
}

/// Returns the latest 32-bit `GetTickCount()` timestamp recorded by `WH_KEYBOARD_LL` on Windows
/// (`0` if no keyboard hook event has been observed yet). Zero-cost atomic read (#185).
#[cfg(windows)]
pub fn last_windows_kb_hook_tick() -> u32 {
    LAST_KB_HOOK_TICK.load(Ordering::Relaxed)
}

/// Requests an atomic `WH_KEYBOARD_LL` re-registration on Windows so BudingCat moves back to the
/// head of the LIFO low-level keyboard hook chain when a heavy CAD app (e.g. AutoCAD 2020 + ARX
/// plugins started *after* BudingCat) installs a swallowing hook ahead of ours (#185).
#[cfg(windows)]
pub fn request_windows_kb_rehook() {
    if HOOKS_PAUSED.load(Ordering::SeqCst) {
        return;
    }
    post_windows_thread_msg(&WIN_HOOK_TID, WM_BUDINGCAT_REHOOK_KB, 0, 0);
}

#[cfg(target_os = "macos")]
pub fn trackpad_suspended() -> bool {
    HOOKS_PAUSED.load(Ordering::Relaxed) || PASSWORD_PRIVACY_ACTIVE.load(Ordering::Relaxed)
}

pub fn password_privacy_active() -> bool {
    PASSWORD_PRIVACY_ACTIVE.load(Ordering::SeqCst)
}

pub fn set_password_privacy_active(active: bool) {
    PASSWORD_PRIVACY_ACTIVE.store(active, Ordering::SeqCst);
}

pub fn set_expression_hotkeys_enabled(enabled: bool) {
    EXPRESSION_HOTKEYS_ENABLED.store(enabled, Ordering::Relaxed);
}

fn pause_hotkey_store() -> &'static std::sync::Mutex<String> {
    PAUSE_HOTKEY_SPEC.get_or_init(|| std::sync::Mutex::new(crate::config::default_pause_hotkey()))
}

pub fn pause_hotkey_status() -> &'static str {
    match PAUSE_HOTKEY_STATE.load(Ordering::SeqCst) {
        1 => "active",
        2 => "conflict",
        _ => "disabled",
    }
}

pub fn set_pause_hotkey(spec: &str) {
    let normalized = crate::config::normalize_pause_hotkey(spec);
    if let Ok(mut guard) = pause_hotkey_store().lock() {
        *guard = normalized.clone();
    }
    #[cfg(windows)]
    {
        WIN_PAUSE_HOTKEY_PACKED.store(pack_win_pause_hotkey(&normalized), Ordering::SeqCst);
        let tid = WIN_HOOK_TID.load(Ordering::SeqCst);
        if tid != 0 {
            post_windows_thread_msg(&WIN_HOOK_TID, WM_BUDINGCAT_SET_PAUSE_HOTKEY, 0, 0);
        } else if normalized.is_empty() {
            PAUSE_HOTKEY_STATE.store(0, Ordering::SeqCst);
        }
    }
    #[cfg(not(windows))]
    {
        let state = if crate::config::parse_pause_hotkey_vk(&normalized).is_some() {
            1
        } else {
            0
        };
        PAUSE_HOTKEY_STATE.store(state, Ordering::SeqCst);
    }
}
#[cfg(windows)]
static WIN_HOOK_TID: AtomicU32 = AtomicU32::new(0);
#[cfg(windows)]
static WIN_RAW_TID: AtomicU32 = AtomicU32::new(0);
#[cfg(windows)]
static LAST_KB_HOOK_TICK: AtomicU32 = AtomicU32::new(0);
#[cfg(windows)]
static LAST_MS_HOOK_TICK: AtomicU32 = AtomicU32::new(0);
#[cfg(windows)]
static KB_HOOK_INSTALLED_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(windows)]
static LAST_HOOK_MOUSE_MS: AtomicU32 = AtomicU32::new(0);
#[cfg(windows)]
static LAST_HOOK_MOUSE_X: AtomicI32 = AtomicI32::new(i32::MIN);
#[cfg(windows)]
static LAST_HOOK_MOUSE_Y: AtomicI32 = AtomicI32::new(i32::MIN);
#[cfg(windows)]
static LAST_LEFT_CLICK_X: AtomicI32 = AtomicI32::new(i32::MIN);
#[cfg(windows)]
static LAST_LEFT_CLICK_Y: AtomicI32 = AtomicI32::new(i32::MIN);
#[cfg(windows)]
static LAST_LEFT_CLICK_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(windows)]
static WIN_HOOK_LEFT_DOWN: AtomicBool = AtomicBool::new(false);
static PEN_EPOCH: OnceLock<Instant> = OnceLock::new();
static PEN_LAST_SEEN_MS: AtomicU64 = AtomicU64::new(0);
static MOUSE_LAST_SEEN_MS: AtomicU64 = AtomicU64::new(0);
static FOCUS_TRIGGER_INPUT_MS: AtomicU64 = AtomicU64::new(0);
static GLOBAL_MOUSE_EMIT_MS: AtomicU64 = AtomicU64::new(0);

#[inline]
fn monotonic_ms() -> u64 {
    let base = PEN_EPOCH.get_or_init(Instant::now);
    (base.elapsed().as_millis() as u64).saturating_add(1)
}

#[inline]
pub(crate) fn record_focus_trigger_input() {
    FOCUS_TRIGGER_INPUT_MS.store(monotonic_ms(), Ordering::Relaxed);
}

/// Returns `true` when any keyboard key press or mouse button click happened within `window_ms`.
/// Lets the background privacy watcher back off cross-process UIA queries while the user is only
/// moving the cursor/reading, yet react instantly the moment they click or press Tab/type.
pub fn has_recent_key_or_click(window_ms: u64) -> bool {
    let ts = FOCUS_TRIGGER_INPUT_MS.load(Ordering::Relaxed);
    if ts == 0 {
        return false;
    }
    monotonic_ms().saturating_sub(ts) <= window_ms
}

/// Returns `true` when the global input hook has emitted a `MouseMove` event within `window_ms`.
/// Used by `start_hit_test_loop` to avoid redundant off-pet `budingcat-cursor` WebView IPC while
/// `budingcat-input` (`MouseMove`) is already driving screen-mode eye gaze (#161).
pub fn has_recent_global_mouse_emit(window_ms: u64) -> bool {
    let ts = GLOBAL_MOUSE_EMIT_MS.load(Ordering::Relaxed);
    if ts == 0 {
        return false;
    }
    monotonic_ms().saturating_sub(ts) <= window_ms
}

#[cfg(windows)]
pub(crate) fn record_windows_left_click_pos() {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut pt = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut pt) } != 0 {
        LAST_LEFT_CLICK_X.store(pt.x, Ordering::Relaxed);
        LAST_LEFT_CLICK_Y.store(pt.y, Ordering::Relaxed);
        LAST_LEFT_CLICK_MS.store(monotonic_ms(), Ordering::Release);
    }
}

#[cfg(windows)]
pub fn clear_windows_left_click_pos() {
    LAST_LEFT_CLICK_MS.store(0, Ordering::Release);
}

/// Returns the screen coordinates `(x, y)` and age in ms of the last un-invalidated Windows
/// left-click (cleared automatically on Tab / Enter / Escape / Win / scroll wheel / non-left
/// click / foreground switch) so the privacy watcher can rescue Chromium cross-origin iframe
/// (OOPIF) early clicks when `GetFocusedElement()` lags on the outer Document (#163).
#[cfg(windows)]
pub fn last_windows_left_click_pos(max_idle_ms: u64, max_active_typing_ms: u64) -> Option<(i32, i32, u64)> {
    let ts = LAST_LEFT_CLICK_MS.load(Ordering::Acquire);
    if ts == 0 {
        return None;
    }
    let age_ms = monotonic_ms().saturating_sub(ts);
    let allowed = age_ms <= max_idle_ms
        || (age_ms <= max_active_typing_ms && has_recent_key_or_click(3500));
    if !allowed {
        return None;
    }
    let x = LAST_LEFT_CLICK_X.load(Ordering::Relaxed);
    let y = LAST_LEFT_CLICK_Y.load(Ordering::Relaxed);
    if x == i32::MIN || y == i32::MIN {
        return None;
    }
    Some((x, y, age_ms))
}

/// Official Microsoft Windows Ink / Pen signature carried in `MSLLHOOKSTRUCT.dwExtraInfo`:
/// `(extra_info & 0xFFFFFF00) == 0xFF515700` marks pen/touch synthesis; bit `0x80` marks touch,
/// while bit `0x80 == 0` marks a stylus / drawing-tablet pen!
#[inline]
pub fn is_windows_pen_extra_info(extra_info: usize) -> bool {
    const MI_WP_SIGNATURE: usize = 0xFF51_5700;
    const SIGNATURE_MASK: usize = 0xFFFF_FF00;
    const TOUCH_MASK: usize = 0x0000_0080;
    (extra_info & SIGNATURE_MASK) == MI_WP_SIGNATURE && (extra_info & TOUCH_MASK) == 0
}

#[inline]
pub(crate) fn record_pen_input() {
    PEN_LAST_SEEN_MS.store(monotonic_ms(), Ordering::Relaxed);
}

#[inline]
pub(crate) fn record_regular_mouse_input() {
    MOUSE_LAST_SEEN_MS.store(monotonic_ms(), Ordering::Relaxed);
}

/// Returns `true` when live stylus/pen input was observed recently and the user has not
/// switched back to a regular mouse for >= 900 ms afterwards.
pub fn is_live_pen_active() -> bool {
    let pen = PEN_LAST_SEEN_MS.load(Ordering::Relaxed);
    if pen == 0 {
        return false;
    }
    let now = monotonic_ms();
    if now.saturating_sub(pen) > 6_000 {
        return false;
    }
    let mouse = MOUSE_LAST_SEEN_MS.load(Ordering::Relaxed);
    if mouse > pen.saturating_add(900) {
        return false;
    }
    true
}

#[cfg(windows)]
const WM_BUDINGCAT_PAUSE_TOGGLE: u32 = 0x8007; // WM_APP + 7
#[cfg(windows)]
const WM_BUDINGCAT_SET_PAUSE_HOTKEY: u32 = 0x8008; // WM_APP + 8
#[cfg(windows)]
const WM_BUDINGCAT_SET_PASSIVE_RAW_INPUT: u32 = 0x8009; // WM_APP + 9
#[cfg(windows)]
const WM_BUDINGCAT_REHOOK_KB: u32 = 0x800A; // WM_APP + 10 (wParam=1 also refreshes WH_MOUSE_LL on power/session resume)
#[cfg(windows)]
const HOTKEY_ID_PAUSE_GUARD: i32 = 0x4B50; // 'KP'

/// Queries Windows logical primary mouse button state via `GetAsyncKeyState`, properly
/// honoring left-handed swapped mouse buttons (`SM_SWAPBUTTON`).
#[cfg(windows)]
pub fn win_async_primary_button_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};
    unsafe {
        let primary_vk = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
            VK_RBUTTON as i32
        } else {
            VK_LBUTTON as i32
        };
        (GetAsyncKeyState(primary_vk) as u16 & 0x8000) != 0
    }
}

/// Returns the latest logical left-button state observed by `WH_MOUSE_LL` (already post-swap,
/// and also catches precision touchpad tap-drag / virtual mouse drivers).
#[cfg(windows)]
pub fn win_hook_left_button_down() -> bool {
    WIN_HOOK_LEFT_DOWN.load(Ordering::Acquire)
}

fn is_alt_vk(vk: u32) -> bool {
    matches!(vk, 0x12 | 0xA4 | 0xA5)
}

fn is_ctrl_vk(vk: u32) -> bool {
    matches!(vk, 0x11 | 0xA2 | 0xA3)
}

fn resolve_expression_hotkey(vk: u32) -> Option<&'static str> {
    match vk {
        0x31 | 0x61 => Some("happy"), // 1 / Num1
        0x32 | 0x62 => Some("angry"), // 2 / Num2
        0x33 | 0x63 => Some("boop"),  // 3 / Num3
        0x34 | 0x64 => Some("chin"),  // 4 / Num4
        0x35 | 0x65 => Some("dizzy"), // 5 / Num5
        0x36 | 0x66 => Some("sleep"), // 6 / Num6
        0x30 | 0x60 => Some("wake"),  // 0 / Num0
        _ => None,
    }
}

fn modifiers_match_expression_hotkey(logical_pressed: &[bool; 512], alt_flag: bool) -> bool {
    let alt = alt_flag || logical_pressed[0x12] || logical_pressed[0xA4] || logical_pressed[0xA5];
    let shift = logical_pressed[0x10] || logical_pressed[0xA0] || logical_pressed[0xA1];
    let ctrl = logical_pressed[0x11] || logical_pressed[0xA2] || logical_pressed[0xA3];
    alt && shift && !ctrl
}

/// Cross-platform modifier & trigger tracker used on macOS so the user's custom
/// global Pause/Resume hotkey works both to pause AND to resume while `HOOKS_PAUSED` is active
/// (without forwarding any keystrokes while paused or during password privacy mode).
#[cfg(any(not(windows), test))]
#[derive(Default)]
struct PauseHotkeyMatcher {
    ctrl_mask: u8,
    alt_mask: u8,
    shift_mask: u8,
    meta_mask: u8,
    active_trigger_vk: Option<u32>,
}

#[cfg(any(not(windows), test))]
impl PauseHotkeyMatcher {
    fn new() -> Self {
        Self::default()
    }

    fn update_modifier(&mut self, vk: u32, down: bool) -> bool {
        let apply = |mask: &mut u8, bit: u8| {
            if down {
                *mask |= bit;
            } else {
                *mask &= !bit;
            }
        };
        match vk {
            0x11 => apply(&mut self.ctrl_mask, 1),
            0xA2 => apply(&mut self.ctrl_mask, 2),
            0xA3 => apply(&mut self.ctrl_mask, 4),
            0x12 => apply(&mut self.alt_mask, 1),
            0xA4 => apply(&mut self.alt_mask, 2),
            0xA5 => apply(&mut self.alt_mask, 4),
            0x10 => apply(&mut self.shift_mask, 1),
            0xA0 => apply(&mut self.shift_mask, 2),
            0xA1 => apply(&mut self.shift_mask, 4),
            0x5B => apply(&mut self.meta_mask, 1),
            0x5C => apply(&mut self.meta_mask, 2),
            _ => return false,
        }
        true
    }

    fn on_key_down(&mut self, vk: u32, spec: &str, treat_meta_as_ctrl: bool) -> bool {
        if self.update_modifier(vk, true) {
            return false;
        }
        let Some((req_ctrl, req_alt, req_shift, req_vk)) = crate::config::parse_pause_hotkey_vk(spec)
        else {
            return false;
        };
        if vk != req_vk {
            return false;
        }
        let ctrl = self.ctrl_mask != 0;
        let alt = self.alt_mask != 0;
        let shift = self.shift_mask != 0;
        let meta = self.meta_mask != 0;
        let effective_ctrl = ctrl || (treat_meta_as_ctrl && meta);
        let extra_meta = !treat_meta_as_ctrl && meta;
        if effective_ctrl == req_ctrl && alt == req_alt && shift == req_shift && !extra_meta {
            if self.active_trigger_vk == Some(vk) {
                return false;
            }
            self.active_trigger_vk = Some(vk);
            return true;
        }
        false
    }

    fn on_key_up(&mut self, vk: u32) {
        let _ = self.update_modifier(vk, false);
        if self.active_trigger_vk == Some(vk) {
            self.active_trigger_vk = None;
        }
    }
}

pub fn is_alt_pressed() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_MENU};
        let async_down = unsafe { (GetAsyncKeyState(VK_MENU as i32) as u16 & 0x8000) != 0 };
        if async_down {
            return true;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if macos_hook::is_alt_pressed() {
            return true;
        }
    }
    ALT_HELD.load(Ordering::Relaxed)
}

pub fn is_ctrl_pressed() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL};
        let async_down = unsafe { (GetAsyncKeyState(VK_CONTROL as i32) as u16 & 0x8000) != 0 };
        if async_down {
            return true;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if macos_hook::is_ctrl_pressed() {
            return true;
        }
    }
    CTRL_HELD.load(Ordering::Relaxed)
}

pub fn set_hooks_paused(paused: bool) {
    HOOKS_PAUSED.store(paused, Ordering::SeqCst);
    if paused {
        ALT_HELD.store(false, Ordering::Relaxed);
        CTRL_HELD.store(false, Ordering::Relaxed);
        #[cfg(windows)]
        WIN_HOOK_LEFT_DOWN.store(false, Ordering::Release);
    }
    #[cfg(windows)]
    {
        post_windows_thread_msg(&WIN_HOOK_TID, WM_BUDINGCAT_PAUSE_TOGGLE, paused as usize, 0);
        post_windows_thread_msg(&WIN_RAW_TID, WM_BUDINGCAT_PAUSE_TOGGLE, paused as usize, 0);
    }
}

/// Deduplicates held key repeats AND cross-source duplicates when macOS CGEventTap
/// and IOHIDManager both report the same physical or Karabiner-synthesized keystroke.
struct KeyDeduplicator {
    logical_pressed: [bool; 512],
    last_down: [Option<(Instant, KeySource)>; 512],
}

impl KeyDeduplicator {
    fn new() -> Self {
        Self {
            logical_pressed: [false; 512],
            last_down: [None; 512],
        }
    }

    /// Returns `Some(repeat)` if a `KeyDown` should be emitted, or `None` if suppressed
    /// as a cross-source duplicate.
    fn on_key_down(&mut self, vk: u32, source: KeySource, now: Instant) -> Option<bool> {
        let idx = vk as usize;
        if idx >= 512 {
            return Some(false);
        }
        if self.logical_pressed[idx] {
            if let Some((_, prev_src)) = self.last_down[idx] {
                if prev_src != source {
                    // Shadow event from the parallel capture channel while key is already held.
                    return None;
                }
            }
            return Some(true);
        }
        // Guard against micro-tap race: channel A delivered Down+Up, then channel B delivers
        // the same keystroke's Down a few ms later.
        if let Some((prev_at, prev_src)) = self.last_down[idx] {
            if prev_src != source && now.duration_since(prev_at) < Duration::from_millis(40) {
                return None;
            }
        }
        self.logical_pressed[idx] = true;
        self.last_down[idx] = Some((now, source));
        Some(false)
    }

    /// Returns `true` if a `KeyUp` should be emitted.
    fn on_key_up(&mut self, vk: u32, _source: KeySource) -> bool {
        let idx = vk as usize;
        if idx >= 512 {
            return true;
        }
        if !self.logical_pressed[idx] {
            return false;
        }
        self.logical_pressed[idx] = false;
        true
    }
}

/// Maps USB HID Usage ID (Usage Page 0x07: Keyboard/Keypad) to Windows VK codes
/// used by the BudingCat frontend keyboard layout.
#[allow(dead_code)]
pub fn hid_usage_to_vk(usage: u32) -> Option<u32> {
    let vk = match usage {
        // Letters A..Z (0x04..=0x1D)
        0x04..=0x1D => 0x41 + (usage - 0x04),
        // Digits 1..9 (0x1E..=0x26), 0 (0x27)
        0x1E..=0x26 => 0x31 + (usage - 0x1E),
        0x27 => 0x30,
        // Control & editing
        0x28 => 0x0D, // Return / Enter
        0x29 => 0x1B, // Escape
        0x2A => 0x08, // Backspace (Delete)
        0x2B => 0x09, // Tab
        0x2C => 0x20, // Space
        // Punctuation
        0x2D => 0xBD, // -
        0x2E => 0xBB, // =
        0x2F => 0xDB, // [
        0x30 => 0xDD, // ]
        0x31 | 0x32 => 0xDC, // \ and Non-US #
        0x33 => 0xBA, // ;
        0x34 => 0xDE, // '
        0x35 => 0xC0, // `
        0x36 => 0xBC, // ,
        0x37 => 0xBE, // .
        0x38 => 0xBF, // /
        0x39 => 0x14, // CapsLock
        // Function keys F1..F12 (0x3A..=0x45)
        0x3A..=0x45 => 0x70 + (usage - 0x3A),
        // Navigation
        0x49 => 0x2D, // Insert
        0x4A => 0x24, // Home
        0x4B => 0x21, // PageUp
        0x4C => 0x2E, // Forward Delete
        0x4D => 0x23, // End
        0x4E => 0x22, // PageDown
        0x4F => 0x27, // Right
        0x50 => 0x25, // Left
        0x51 => 0x28, // Down
        0x52 => 0x26, // Up
        // Numpad
        0x53 => 0x90,  // NumLock / Clear
        0x54 => 0x6F,  // Numpad /
        0x55 => 0x6A,  // Numpad *
        0x56 => 0x6D,  // Numpad -
        0x57 => 0x6B,  // Numpad +
        0x58 => 0x10D, // Numpad Enter
        0x59..=0x61 => 0x61 + (usage - 0x59), // Numpad 1..9
        0x62 => 0x60,  // Numpad 0
        0x63 => 0x6E,  // Numpad .
        // Modifiers
        0xE0 => 0xA2, // Left Control
        0xE1 => 0xA0, // Left Shift
        0xE2 => 0xA4, // Left Option / Alt
        0xE3 => 0x5B, // Left Command / GUI
        0xE4 => 0xA3, // Right Control
        0xE5 => 0xA1, // Right Shift
        0xE6 => 0xA5, // Right Option / Alt
        0xE7 => 0x5C, // Right Command / GUI
        _ => return None,
    };
    Some(vk)
}

pub fn start_global_hooks(app: AppHandle) {
    let (tx, rx) = mpsc::sync_channel::<RawHookMsg>(512);
    let _ = HOOK_TX.set(tx);
    #[cfg(windows)]
    let _ = WIN_APP_HANDLE.set(app.clone());
    #[cfg(target_os = "macos")]
    let app_for_mac = app.clone();

    // Dispatcher thread: deduplicates held key repeats & multi-channel macOS events,
    // throttles mouse moves to ~60Hz, reconciles lost KeyUp/MouseUp events (Fixes #3 & #4),
    // handles offloaded Windows hotkey status/toggle events, and runs the zero-false-positive
    // Windows WH_KEYBOARD_LL health watchdog.
    std::thread::spawn(move || {
        let mut dedup = KeyDeduplicator::new();
        let mut suppressed_hotkey_vks = [false; 256];
        let mut last_emotion_hotkey_at = Instant::now() - Duration::from_secs(1);
        #[cfg(not(windows))]
        let mut pause_matcher = PauseHotkeyMatcher::new();
        let mut last_pause_hotkey_at = Instant::now() - Duration::from_secs(1);
        let mut was_paused = false;
        let mut last_mouse_emit = Instant::now() - Duration::from_secs(1);
        let mut last_mouse_xy: Option<(i32, i32)> = None;
        let mut pending_mouse_xy: Option<(i32, i32)> = None;
        let mut mouse_down = [false; 3]; // 0: left, 1: right, 2: middle
        let mut last_reconcile = Instant::now();
        let mut treat_ui_dirty = false;
        let mut treat_disk_dirty = false;
        let mut last_treat_ui = Instant::now();
        let mut last_treat_save = Instant::now();
        #[cfg(target_os = "macos")]
        let mut mac_was_secure = false;
        #[cfg(target_os = "macos")]
        let mut mac_last_wake_gen = 0u64;
        #[cfg(windows)]
        let mut last_kb_watchdog = Instant::now();
        #[cfg(windows)]
        let mut kb_watchdog = WinKbHookWatchdog::new();
        #[cfg(windows)]
        let mut fg_elev_cache = WinFgElevationCache::default();

        let btn_index = |btn: &str| -> Option<usize> {
            match btn {
                "left" => Some(0),
                "right" => Some(1),
                "middle" => Some(2),
                _ => None,
            }
        };

        let emit_input = |app: &AppHandle, ev: InputEvent| {
            if matches!(ev, InputEvent::MouseMove { .. }) {
                GLOBAL_MOUSE_EMIT_MS.store(monotonic_ms(), Ordering::Relaxed);
            }
            crate::obs::broadcast_input(&ev);
            // Target `"main"` (and `"live"` only when Live Capture is open) instead of broadcasting
            // to hidden auxiliary WebViews like `"menu"`, cutting macOS WKWebView IPC churn (#161).
            if crate::is_live_window_open() {
                let _ = app.emit_to("main", "budingcat-input", ev.clone());
                let _ = app.emit_to("live", "budingcat-input", ev);
            } else {
                let _ = app.emit_to("main", "budingcat-input", ev);
            }
        };

        let release_all_held =
            |app: &AppHandle, dedup: &mut KeyDeduplicator, mouse_down: &mut [bool; 3]| {
                for (i, name) in [(0usize, "left"), (1, "right"), (2, "middle")] {
                    if mouse_down[i] {
                        mouse_down[i] = false;
                        emit_input(
                            app,
                            InputEvent::MouseUp {
                                button: name.to_string(),
                            },
                        );
                    }
                }
                for vk in 0..dedup.logical_pressed.len() {
                    if dedup.logical_pressed[vk] {
                        dedup.logical_pressed[vk] = false;
                        emit_input(
                            app,
                            InputEvent::KeyUp {
                                vk: vk as u32,
                                scan: 0,
                            },
                        );
                    }
                }
                ALT_HELD.store(false, Ordering::Relaxed);
                CTRL_HELD.store(false, Ordering::Relaxed);
            };

        #[cfg(windows)]
        let reconcile_windows_held_state =
            |app: &AppHandle, dedup: &mut KeyDeduplicator, mouse_down: &mut [bool; 3]| {
                use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
                    GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
                };
                use windows_sys::Win32::UI::WindowsAndMessaging::{
                    GetSystemMetrics, SM_SWAPBUTTON,
                };

                let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) != 0 };
                let (left_vk, right_vk) = if swapped {
                    (VK_RBUTTON as i32, VK_LBUTTON as i32)
                } else {
                    (VK_LBUTTON as i32, VK_RBUTTON as i32)
                };
                let checks = [
                    (0usize, left_vk, "left"),
                    (1usize, right_vk, "right"),
                    (2usize, VK_MBUTTON as i32, "middle"),
                ];
                for (idx, os_vk, name) in checks {
                    if mouse_down[idx] {
                        let physically_down =
                            unsafe { (GetAsyncKeyState(os_vk) as u16 & 0x8000) != 0 };
                        if !physically_down {
                            mouse_down[idx] = false;
                            if idx == 0 {
                                WIN_HOOK_LEFT_DOWN.store(false, Ordering::Release);
                            }
                            emit_input(
                                app,
                                InputEvent::MouseUp {
                                    button: name.to_string(),
                                },
                            );
                        }
                    }
                }

                for vk in 1..dedup.logical_pressed.len() {
                    if !dedup.logical_pressed[vk] {
                        continue;
                    }
                    let os_vk = if vk == 0x10D {
                        0x0D // Numpad Enter maps to VK_RETURN in GetAsyncKeyState
                    } else if vk < 256 {
                        vk as i32
                    } else {
                        continue;
                    };
                    let physically_down =
                        unsafe { (GetAsyncKeyState(os_vk) as u16 & 0x8000) != 0 };
                    if !physically_down {
                        dedup.logical_pressed[vk] = false;
                        if is_alt_vk(vk as u32)
                            && !(dedup.logical_pressed[0x12]
                                || dedup.logical_pressed[0xA4]
                                || dedup.logical_pressed[0xA5])
                        {
                            ALT_HELD.store(false, Ordering::Relaxed);
                        }
                        if is_ctrl_vk(vk as u32)
                            && !(dedup.logical_pressed[0x11]
                                || dedup.logical_pressed[0xA2]
                                || dedup.logical_pressed[0xA3])
                        {
                            CTRL_HELD.store(false, Ordering::Relaxed);
                        }
                        emit_input(
                            app,
                            InputEvent::KeyUp {
                                vk: vk as u32,
                                scan: 0,
                            },
                        );
                    }
                }
            };

        loop {
            let mouse_min_gap = if crate::game_detect::is_heavy_gpu_app_active() {
                if cfg!(target_os = "macos") {
                    Duration::from_millis(66)
                } else {
                    Duration::from_millis(50)
                }
            } else if cfg!(target_os = "macos") {
                // Spring-smoothed eye gaze & desk mouse motion look identical at 20 Hz while
                // cutting macOS WKWebView evaluateJavaScript IPC churn by ~35% (#161).
                Duration::from_millis(50)
            } else {
                Duration::from_millis(33)
            };
            let wait_timeout = if pending_mouse_xy.is_some() {
                mouse_min_gap
                    .saturating_sub(last_mouse_emit.elapsed())
                    .max(Duration::from_millis(4))
            } else {
                Duration::from_millis(450)
            };
            let wait_timeout = if treat_ui_dirty { wait_timeout.min(Duration::from_millis(180)) } else { wait_timeout };
            let msg = match rx.recv_timeout(wait_timeout) {
                Ok(m) => Some(m),
                Err(mpsc::RecvTimeoutError::Timeout) => None,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };

            if treat_ui_dirty && last_treat_ui.elapsed() >= Duration::from_millis(180) {
                let state = app.state::<crate::AppState>();
                if state.menu_open.load(Ordering::Relaxed) {
                    let ledger = state.settings.lock().unwrap().treats.clone();
                    let _ = app.emit_to("menu", "budingcat-treat-progress", ledger);
                }
                last_treat_ui = Instant::now();
                treat_ui_dirty = false;
            }
            if treat_disk_dirty && last_treat_save.elapsed() >= Duration::from_secs(1) {
                let state = app.state::<crate::AppState>();
                treat_disk_dirty = crate::config::try_save_settings(&state.settings.lock().unwrap()).is_err();
                last_treat_save = Instant::now();
            }

            #[cfg(not(windows))]
            if let Some(ref m) = msg {
                match *m {
                    RawHookMsg::KeyDown { vk, .. } => {
                        let spec = pause_hotkey_store()
                            .lock()
                            .map(|g| g.clone())
                            .unwrap_or_default();
                        if pause_matcher.on_key_down(vk, &spec, cfg!(target_os = "macos")) {
                            if (vk as usize) < suppressed_hotkey_vks.len() {
                                suppressed_hotkey_vks[vk as usize] = true;
                            }
                            let now = Instant::now();
                            if now.duration_since(last_pause_hotkey_at) >= Duration::from_millis(240)
                            {
                                last_pause_hotkey_at = now;
                                let app_toggle = app.clone();
                                std::thread::spawn(move || {
                                    let _ = crate::tray::toggle_pause_guard(&app_toggle);
                                });
                            }
                            continue;
                        }
                    }
                    RawHookMsg::KeyUp { vk, .. } => {
                        pause_matcher.on_key_up(vk);
                    }
                    _ => {}
                }
            }

            #[cfg(windows)]
            let msg = match msg {
                Some(RawHookMsg::PauseHotkeyStatus(status)) => {
                    let _ = app.emit("budingcat-pause-hotkey-status", status);
                    None
                }
                Some(RawHookMsg::TogglePauseHotkey) => {
                    let now = Instant::now();
                    if now.duration_since(last_pause_hotkey_at) >= Duration::from_millis(240) {
                        last_pause_hotkey_at = now;
                        let app_toggle = app.clone();
                        std::thread::spawn(move || {
                            let _ = crate::tray::toggle_pause_guard(&app_toggle);
                        });
                    }
                    None
                }
                other => other,
            };

            if HOOKS_PAUSED.load(Ordering::Relaxed) {
                if !was_paused {
                    suppressed_hotkey_vks.fill(false);
                    was_paused = true;
                }
                pending_mouse_xy = None;
                #[cfg(windows)]
                kb_watchdog.on_paused();
                release_all_held(&app, &mut dedup, &mut mouse_down);
                continue;
            }
            was_paused = false;

            if let Some(msg) = msg {
                match msg {
                    RawHookMsg::KeyDown { vk, scan, source } => {
                        record_focus_trigger_input();
                        #[cfg(windows)]
                        if matches!(vk, 0x09 | 0x0D | 0x1B | 0x5B | 0x5C) {
                            clear_windows_left_click_pos();
                        }
                        if is_alt_vk(vk) {
                            ALT_HELD.store(true, Ordering::Relaxed);
                        }
                        if is_ctrl_vk(vk) {
                            CTRL_HELD.store(true, Ordering::Relaxed);
                        }
                        if PASSWORD_PRIVACY_ACTIVE.load(Ordering::Relaxed) {
                            // Zero password keystrokes leave Rust — only emit a content-less privacy pulse!
                            if let Some(repeat) = dedup.on_key_down(vk, source, Instant::now()) {
                                if !repeat {
                                    emit_input(&app, InputEvent::PrivacyTyping);
                                }
                            }
                            continue;
                        }
                        let now = Instant::now();
                        if let Some(repeat) = dedup.on_key_down(vk, source, now) {
                            if EXPRESSION_HOTKEYS_ENABLED.load(Ordering::Relaxed)
                                && modifiers_match_expression_hotkey(
                                    &dedup.logical_pressed,
                                    ALT_HELD.load(Ordering::Relaxed),
                                )
                            {
                                if let Some(emotion) = resolve_expression_hotkey(vk) {
                                    if (vk as usize) < suppressed_hotkey_vks.len() {
                                        suppressed_hotkey_vks[vk as usize] = true;
                                    }
                                    if !repeat
                                        && now.duration_since(last_emotion_hotkey_at)
                                            >= Duration::from_millis(160)
                                    {
                                        last_emotion_hotkey_at = now;
                                        let payload = serde_json::json!({
                                            "kind": "emotion",
                                            "emotion": emotion,
                                            "source": "hotkey",
                                        });
                                        crate::obs::broadcast_pet_interaction(&payload);
                                        let _ = app.emit("budingcat-pet-interaction", payload);
                                    }
                                    continue;
                                }
                            }
                            if !repeat {
                                KEY_EVENTS_RECEIVED.fetch_add(1, Ordering::Relaxed);
                            }
                            if crate::treat_rewards::counts_as_typing(vk, repeat, password_privacy_active(), &dedup.logical_pressed) {
                                let state = app.state::<crate::AppState>();
                                let mut settings = state.settings.lock().unwrap();
                                let rewards = settings.treats.add_chars(1, crate::treat_rewards::random_flavor);
                                treat_ui_dirty = true;
                                treat_disk_dirty = true;
                                if !rewards.is_empty() {
                                    treat_disk_dirty = crate::config::try_save_settings(&settings).is_err();
                                    last_treat_save = now;
                                    let toast = settings.treat_toast_enabled;
                                    drop(settings);
                                    if toast {
                                        for flavor in rewards {
                                            let _ = app.emit_to("main", "budingcat-treat-reward", flavor);
                                        }
                                    }
                                }
                            }
                            emit_input(&app, InputEvent::KeyDown { vk, scan, repeat });
                        }
                    }
                    RawHookMsg::KeyUp { vk, scan, source } => {
                        let idx = vk as usize;
                        if PASSWORD_PRIVACY_ACTIVE.load(Ordering::Relaxed) {
                            if idx < suppressed_hotkey_vks.len() {
                                suppressed_hotkey_vks[idx] = false;
                            }
                            let _ = dedup.on_key_up(vk, source);
                            if is_alt_vk(vk)
                                && !(dedup.logical_pressed[0x12]
                                    || dedup.logical_pressed[0xA4]
                                    || dedup.logical_pressed[0xA5])
                            {
                                ALT_HELD.store(false, Ordering::Relaxed);
                            }
                            if is_ctrl_vk(vk)
                                && !(dedup.logical_pressed[0x11]
                                    || dedup.logical_pressed[0xA2]
                                    || dedup.logical_pressed[0xA3])
                            {
                                CTRL_HELD.store(false, Ordering::Relaxed);
                            }
                            continue;
                        }
                        if idx < suppressed_hotkey_vks.len() && suppressed_hotkey_vks[idx] {
                            suppressed_hotkey_vks[idx] = false;
                            let _ = dedup.on_key_up(vk, source);
                            continue;
                        }
                        let emitted = dedup.on_key_up(vk, source);
                        if is_alt_vk(vk)
                            && !(dedup.logical_pressed[0x12]
                                || dedup.logical_pressed[0xA4]
                                || dedup.logical_pressed[0xA5])
                        {
                            ALT_HELD.store(false, Ordering::Relaxed);
                        }
                        if is_ctrl_vk(vk)
                            && !(dedup.logical_pressed[0x11]
                                || dedup.logical_pressed[0xA2]
                                || dedup.logical_pressed[0xA3])
                        {
                            CTRL_HELD.store(false, Ordering::Relaxed);
                        }
                        if emitted {
                            emit_input(&app, InputEvent::KeyUp { vk, scan });
                        }
                    }
                    RawHookMsg::MouseDown(btn) => {
                        record_focus_trigger_input();
                        #[cfg(windows)]
                        if btn == "left" {
                            record_windows_left_click_pos();
                        } else {
                            clear_windows_left_click_pos();
                        }
                        if let Some(i) = btn_index(btn) {
                            mouse_down[i] = true;
                        }
                        emit_input(
                            &app,
                            InputEvent::MouseDown {
                                #[cfg(target_os = "macos")]
                                point: crate::trackpad::click_point(),
                                button: btn.to_string(),
                            },
                        );
                    }
                    RawHookMsg::MouseUp(btn) => {
                        if let Some(i) = btn_index(btn) {
                            mouse_down[i] = false;
                        }
                        emit_input(
                            &app,
                            InputEvent::MouseUp {
                                button: btn.to_string(),
                            },
                        );
                    }
                    RawHookMsg::MouseWheel(delta) => {
                        #[cfg(windows)]
                        clear_windows_left_click_pos();
                        emit_input(&app, InputEvent::MouseWheel { delta });
                    }
                    RawHookMsg::MouseMove { x, y } => {
                        // Drop synthetic 0px repeats and 1px optical sensor desk vibration so sleeping cats are never falsely woken!
                        if let Some((lx, ly)) = last_mouse_xy {
                            if (x - lx).abs() <= 1 && (y - ly).abs() <= 1 {
                                pending_mouse_xy = None;
                                continue;
                            }
                        }
                        let now = Instant::now();
                        // Cat eye-tracking & mouse springs smoothly interpolate 30Hz (20Hz in PC games
                        // and heavy DirectX CAD/3D viewport apps), cutting 1000Hz-8000Hz IPC storms.
                        if now.duration_since(last_mouse_emit) >= mouse_min_gap {
                            last_mouse_emit = now;
                            last_mouse_xy = Some((x, y));
                            pending_mouse_xy = None;
                            let (nx, ny) = normalize_screen_point(x, y);
                            emit_input(&app, InputEvent::MouseMove { x, y, nx, ny });
                        } else {
                            // Keep the latest resting point for trailing-edge flush once `mouse_min_gap` elapses.
                            pending_mouse_xy = Some((x, y));
                        }
                    }
                    #[cfg(windows)]
                    RawHookMsg::PauseHotkeyStatus(_) | RawHookMsg::TogglePauseHotkey => {}
                }
            }

            if let Some((px, py)) = pending_mouse_xy {
                let now = Instant::now();
                if now.duration_since(last_mouse_emit) >= mouse_min_gap {
                    pending_mouse_xy = None;
                    let moved = last_mouse_xy
                        .map(|(lx, ly)| (px - lx).abs() > 1 || (py - ly).abs() > 1)
                        .unwrap_or(true);
                    if moved {
                        last_mouse_emit = now;
                        last_mouse_xy = Some((px, py));
                        let (nx, ny) = normalize_screen_point(px, py);
                        emit_input(&app, InputEvent::MouseMove { x: px, y: py, nx, ny });
                    }
                }
            }

            #[cfg(windows)]
            {
                let now = Instant::now();
                if now.duration_since(last_reconcile) >= Duration::from_millis(450) {
                    last_reconcile = now;
                    reconcile_windows_held_state(&app, &mut dedup, &mut mouse_down);
                }
                if now.duration_since(last_kb_watchdog) >= Duration::from_millis(900) {
                    last_kb_watchdog = now;
                    if check_windows_kb_hook_watchdog(
                        &mut kb_watchdog,
                        &mut fg_elev_cache,
                        &dedup.logical_pressed,
                    ) {
                        post_windows_thread_msg(&WIN_HOOK_TID, WM_BUDINGCAT_REHOOK_KB, 0, 0);
                    }
                }
            }
            #[cfg(target_os = "macos")]
            {
                let secure_now = macos_hook::is_secure_event_input_enabled()
                    || crate::macos_window::is_display_sleeping();
                let wake_now = macos_hook::wake_gen();
                if (secure_now && !mac_was_secure) || wake_now != mac_last_wake_gen {
                    release_all_held(&app, &mut dedup, &mut mouse_down);
                }
                mac_was_secure = secure_now;
                mac_last_wake_gen = wake_now;

                let now = Instant::now();
                if now.duration_since(last_reconcile) >= Duration::from_millis(450) {
                    last_reconcile = now;
                    for (idx, name) in [(0usize, "left"), (1, "right"), (2, "middle")] {
                        if mouse_down[idx] && !macos_hook::is_mouse_button_down(idx) {
                            mouse_down[idx] = false;
                            emit_input(
                                &app,
                                InputEvent::MouseUp {
                                    button: name.to_string(),
                                },
                            );
                        }
                    }
                }
            }
            #[cfg(all(not(windows), not(target_os = "macos")))]
            let _ = &mut last_reconcile;
        }
    });

    #[cfg(windows)]
    std::thread::spawn(|| {
        run_windows_hook_loop();
    });

    #[cfg(windows)]
    std::thread::spawn(|| {
        run_windows_raw_mouse_and_lifecycle_loop();
    });

    #[cfg(target_os = "macos")]
    macos_hook::start_input_listeners(app_for_mac);

}

#[cfg(windows)]
fn normalize_screen_point(x: i32, y: i32) -> (f64, f64) {
    use std::cell::Cell;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };

    thread_local! {
        static CACHE: Cell<(Instant, f64, f64, f64, f64)> =
            Cell::new((Instant::now() - Duration::from_secs(10), 0.0, 0.0, 1920.0, 1080.0));
    }

    let (vx, vy, vw, vh) = CACHE.with(|c| {
        let (ts, vx, vy, vw, vh) = c.get();
        if ts.elapsed() >= Duration::from_secs(2) {
            let (nvx, nvy, nvw, nvh) = unsafe {
                (
                    GetSystemMetrics(SM_XVIRTUALSCREEN) as f64,
                    GetSystemMetrics(SM_YVIRTUALSCREEN) as f64,
                    GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1) as f64,
                    GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1) as f64,
                )
            };
            c.set((Instant::now(), nvx, nvy, nvw, nvh));
            (nvx, nvy, nvw, nvh)
        } else {
            (vx, vy, vw, vh)
        }
    });

    let nx = ((x as f64 - vx) / vw).clamp(0.0, 1.0);
    let ny = ((y as f64 - vy) / vh).clamp(0.0, 1.0);
    (nx, ny)
}

#[cfg(target_os = "macos")]
fn normalize_screen_point(x: i32, y: i32) -> (f64, f64) {
    use std::cell::Cell;

    thread_local! {
        static CACHE: Cell<(Instant, f64, f64)> =
            Cell::new((Instant::now() - Duration::from_secs(10), 1440.0, 900.0));
    }

    let (w, h) = CACHE.with(|c| {
        let (ts, cw, ch) = c.get();
        if ts.elapsed() >= Duration::from_secs(2) {
            let (nw, nh) = macos_hook::main_display_size();
            c.set((Instant::now(), nw, nh));
            (nw, nh)
        } else {
            (cw, ch)
        }
    });
    let nx = (x as f64 / w.max(1.0)).clamp(0.0, 1.0);
    let ny = (y as f64 / h.max(1.0)).clamp(0.0, 1.0);
    (nx, ny)
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn normalize_screen_point(_x: i32, _y: i32) -> (f64, f64) {
    (0.5, 0.5)
}

#[cfg(any(windows, test))]
#[allow(dead_code)]
const RAW_RI_KEY_BREAK: u16 = 0x0001;
#[cfg(any(windows, test))]
#[allow(dead_code)]
const RAW_RI_KEY_E0: u16 = 0x0002;
#[cfg(any(windows, test))]
#[allow(dead_code)]
const RAW_RI_KEY_E1: u16 = 0x0004;

/// Pure Windows capture-mode planner (#152, #185):
/// - When `paused`, all hooks and passive Raw Input are torn down.
/// - When unpaused, `WH_KEYBOARD_LL` (`use_kb_hook`) ALWAYS stays active — even in heavy CAD/GPU
///   apps like AutoCAD — so physical keys, `keybd_event`/`SendInput`, IME synthesis, and CAD
///   command-line plugins are captured identically to Notepad without touching Raw Input `0x06`.
/// - High-polling-rate mouse capture (`WH_MOUSE_LL`) switches to passive Raw Input (`RIDEV_INPUTSINK`
///   Usage `0x02` Mouse ONLY) when `want_passive_mouse && raw_mouse_ready`.
#[cfg(any(windows, test))]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(crate) struct WindowsCapturePlan {
    pub(crate) use_kb_hook: bool,
    pub(crate) use_ms_hook: bool,
    pub(crate) use_raw_mouse: bool,
}

#[cfg(any(windows, test))]
pub(crate) fn plan_windows_capture_mode(
    paused: bool,
    want_passive_mouse: bool,
    raw_mouse_ready: bool,
) -> WindowsCapturePlan {
    if paused {
        return WindowsCapturePlan {
            use_kb_hook: false,
            use_ms_hook: false,
            use_raw_mouse: false,
        };
    }
    let use_raw_mouse = want_passive_mouse && raw_mouse_ready;
    WindowsCapturePlan {
        use_kb_hook: true,
        use_ms_hook: !use_raw_mouse,
        use_raw_mouse,
    }
}

/// Returns `true` if `vk` is a standard keyboard VK suitable for Signal 1 (`GetAsyncKeyState`)
/// detection of a silently dropped `WH_KEYBOARD_LL` hook.
/// Excludes mouse buttons (`0x01..=0x06`), generic unsided modifier aliases (`0x10..=0x12`,
/// since `WH_KEYBOARD_LL` emits sided `0xA0..=0xA5`), lock/toggle keys (`0x14`/`0x90`/`0x91`),
/// and IME synthetic VKs (`0xE5`/`0xE7`).
#[cfg(any(windows, test))]
pub(crate) fn is_watchdog_checkable_vk(vk: usize) -> bool {
    if !(0x08..=0xFE).contains(&vk) {
        return false;
    }
    !matches!(vk, 0x10 | 0x11 | 0x12 | 0x14 | 0x90 | 0x91 | 0xE5 | 0xE7)
}

/// Returns `true` if `vk` is already tracked as logically pressed in `KeyDeduplicator`,
/// accounting for Numpad Enter (`0x10D`) sharing `VK_RETURN` (`0x0D`) in `GetAsyncKeyState`.
#[cfg(any(windows, test))]
pub(crate) fn is_vk_tracked_pressed(logical_pressed: &[bool; 512], vk: usize) -> bool {
    if vk >= logical_pressed.len() {
        return false;
    }
    if logical_pressed[vk] {
        return true;
    }
    vk == 0x0D && logical_pressed[0x10D]
}

#[cfg(any(windows, test))]
#[derive(Copy, Clone, Debug)]
pub(crate) struct WinKbHookWatchdogInput {
    pub(crate) paused: bool,
    pub(crate) hook_installed_age_ms: u64,
    pub(crate) has_foreground_window: bool,
    pub(crate) fg_is_elevated_or_protected: bool,
    pub(crate) now_mono_ms: u64,
    pub(crate) now_tick32: u32,
    pub(crate) last_kb_tick32: u32,
    pub(crate) last_ms_tick32: u32,
    pub(crate) last_pen_mono_ms: u64,
    pub(crate) lii_tick32: u32,
    pub(crate) cursor_pos: (i32, i32),
    pub(crate) live_unseen_key_down: bool,
}

/// Pure, zero-false-positive runtime state machine detecting when Windows silently unhooks or
/// stalls `WH_KEYBOARD_LL` (e.g. after `LowLevelHooksTimeout`, sleep/wake, or desktop switch).
///
/// Two strictly-guarded signals:
/// - Signal 1 (`live_unseen_key_down`): a real keyboard VK is held down in OS state while unseen
///   by our hook and `WH_KEYBOARD_LL` has been silent for >= 1s -> immediate recovery.
/// - Signal 2 (`GetLastInputInfo` quiet-mouse proof): OS input timestamp advances twice spaced
///   >= 500ms apart within a 10s window while the cursor did not move and mouse/pen/kb hooks
///   are all silent (> 250ms older than `lii_tick32`, pen > 1.5s old).
///
/// Never fires while paused, within 3s of hook install, on Lock/UAC (null foreground), or when
/// the foreground window is elevated / UIPI-protected / anti-cheat / PPL. Exponential backoff
/// (`15s -> 30s -> 60s -> 120s` cap) prevents churn and resets immediately on any real keystroke.
#[cfg(any(windows, test))]
#[derive(Debug, Default)]
pub(crate) struct WinKbHookWatchdog {
    rehook_attempts: u32,
    last_rehook_mono_ms: Option<u64>,
    last_seen_kb_tick32: u32,
    has_baseline: bool,
    prev_lii_tick32: u32,
    prev_cursor_pos: (i32, i32),
    quiet_strikes: u8,
    first_strike_mono_ms: Option<u64>,
    last_strike_mono_ms: Option<u64>,
}

#[cfg(any(windows, test))]
impl WinKbHookWatchdog {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn reset_strikes(&mut self) {
        self.quiet_strikes = 0;
        self.first_strike_mono_ms = None;
        self.last_strike_mono_ms = None;
    }

    pub(crate) fn on_paused(&mut self) {
        self.reset_strikes();
        self.has_baseline = false;
    }

    pub(crate) fn current_cooldown_ms(&self) -> u64 {
        match self.rehook_attempts {
            0 | 1 => 15_000,
            2 => 30_000,
            3 => 60_000,
            _ => 120_000,
        }
    }

    fn can_fire(&self, now_mono_ms: u64) -> bool {
        match self.last_rehook_mono_ms {
            None => true,
            Some(last) => now_mono_ms.saturating_sub(last) >= self.current_cooldown_ms(),
        }
    }

    /// Wrap-safe check whether `sample` (`0` = never received) is strictly older than
    /// `reference - min_lag_ms` in 32-bit `GetTickCount()` milliseconds.
    #[inline]
    fn tick32_strictly_older_by(reference: u32, sample: u32, min_lag_ms: u32) -> bool {
        if sample == 0 {
            return true;
        }
        let diff = reference.wrapping_sub(sample);
        diff > min_lag_ms && diff < 0x8000_0000
    }

    pub(crate) fn evaluate(&mut self, input: WinKbHookWatchdogInput) -> bool {
        // Any real keystroke arriving via WH_KEYBOARD_LL proves the hook is alive:
        // immediately reset backoff and quiet-mouse strike streaks.
        if input.last_kb_tick32 != 0 && input.last_kb_tick32 != self.last_seen_kb_tick32 {
            self.last_seen_kb_tick32 = input.last_kb_tick32;
            self.rehook_attempts = 0;
            self.reset_strikes();
        }

        let prev_has_baseline = self.has_baseline;
        let prev_lii = self.prev_lii_tick32;
        let prev_cursor = self.prev_cursor_pos;
        self.has_baseline = true;
        self.prev_lii_tick32 = input.lii_tick32;
        self.prev_cursor_pos = input.cursor_pos;

        // Pre-conditions: never trigger while paused, during initial 3s settle window,
        // on Secure Desktop / Lock / UAC (null foreground), or on elevated/UIPI-protected windows.
        if input.paused
            || input.hook_installed_age_ms < 3_000
            || !input.has_foreground_window
            || input.fg_is_elevated_or_protected
        {
            self.reset_strikes();
            return false;
        }

        // Signal 1: Live unseen keyboard VK down while WH_KEYBOARD_LL has been silent >= 1000ms.
        if input.live_unseen_key_down
            && Self::tick32_strictly_older_by(input.now_tick32, input.last_kb_tick32, 999)
        {
            if self.can_fire(input.now_mono_ms) {
                self.rehook_attempts = self.rehook_attempts.saturating_add(1);
                self.last_rehook_mono_ms = Some(input.now_mono_ms);
                self.reset_strikes();
                return true;
            }
            return false;
        }

        // Signal 2: GetLastInputInfo quiet-mouse proof.
        // Expire any stale strike streak outside the 10s correlation window.
        if let Some(first) = self.first_strike_mono_ms {
            if input.now_mono_ms.saturating_sub(first) > 10_000 {
                self.reset_strikes();
            }
        }

        if prev_has_baseline && input.lii_tick32 != prev_lii {
            let lii_recent = input.now_tick32.wrapping_sub(input.lii_tick32) <= 1_500;
            let cursor_still = input.cursor_pos == prev_cursor;
            let mouse_quiet =
                Self::tick32_strictly_older_by(input.lii_tick32, input.last_ms_tick32, 250);
            let kb_quiet =
                Self::tick32_strictly_older_by(input.lii_tick32, input.last_kb_tick32, 250);
            let pen_quiet = input.last_pen_mono_ms == 0
                || input.now_mono_ms.saturating_sub(input.last_pen_mono_ms) > 1_500;

            if lii_recent && cursor_still && mouse_quiet && kb_quiet && pen_quiet {
                if self.quiet_strikes == 0 {
                    self.quiet_strikes = 1;
                    self.first_strike_mono_ms = Some(input.now_mono_ms);
                    self.last_strike_mono_ms = Some(input.now_mono_ms);
                } else if let Some(last) = self.last_strike_mono_ms {
                    if input.now_mono_ms.saturating_sub(last) >= 500 {
                        self.quiet_strikes = self.quiet_strikes.saturating_add(1);
                        self.last_strike_mono_ms = Some(input.now_mono_ms);
                    }
                }
            }
        }

        if self.quiet_strikes >= 2 && self.can_fire(input.now_mono_ms) {
            self.rehook_attempts = self.rehook_attempts.saturating_add(1);
            self.last_rehook_mono_ms = Some(input.now_mono_ms);
            self.reset_strikes();
            return true;
        }

        false
    }
}

/// Cached UIPI / elevation probe for the active Windows foreground window so the ~900ms
/// `WH_KEYBOARD_LL` watchdog never opens process handles unless the foreground `(HWND, PID)`
/// actually changes. Any access denial (PPL / SYSTEM / anti-cheat / High-IL from Medium-IL)
/// conservatively returns `true` so UIPI-blocked windows never cause false-positive re-hooks.
#[cfg(windows)]
#[derive(Default)]
struct WinFgElevationCache {
    last_hwnd: usize,
    last_pid: u32,
    last_protected: bool,
}

#[cfg(windows)]
impl WinFgElevationCache {
    fn query(&mut self) -> (bool, bool) {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };

        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_null() {
                self.last_hwnd = 0;
                self.last_pid = 0;
                self.last_protected = false;
                return (false, false);
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut pid);
            if pid == 0 {
                return (false, true);
            }
            let hwnd_key = fg as usize;
            if hwnd_key == self.last_hwnd && pid == self.last_pid {
                return (true, self.last_protected);
            }

            let protected = {
                let hproc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if hproc.is_null() {
                    // Access denied (PPL / SYSTEM / kernel anti-cheat) -> protected.
                    true
                } else {
                    let mut token: HANDLE = std::ptr::null_mut();
                    let res = if OpenProcessToken(hproc, TOKEN_QUERY, &mut token) == 0
                        || token.is_null()
                    {
                        // Access denied (typically High-IL Admin from Medium-IL) -> protected.
                        true
                    } else {
                        let mut elev = TOKEN_ELEVATION { TokenIsElevated: 0 };
                        let mut ret_len: u32 = 0;
                        let ok = GetTokenInformation(
                            token,
                            TokenElevation,
                            (&mut elev as *mut TOKEN_ELEVATION).cast(),
                            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                            &mut ret_len,
                        );
                        let _ = CloseHandle(token);
                        if ok == 0 {
                            true
                        } else {
                            elev.TokenIsElevated != 0
                        }
                    };
                    let _ = CloseHandle(hproc);
                    res
                }
            };

            self.last_hwnd = hwnd_key;
            self.last_pid = pid;
            self.last_protected = protected;
            (true, protected)
        }
    }
}

#[cfg(windows)]
fn has_windows_live_unseen_key_down(
    logical_pressed: &[bool; 512],
    now_tick32: u32,
    last_kb_tick32: u32,
) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    if !WinKbHookWatchdog::tick32_strictly_older_by(now_tick32, last_kb_tick32, 999) {
        return false;
    }
    for vk in 0x08usize..=0xFEusize {
        if !is_watchdog_checkable_vk(vk) || is_vk_tracked_pressed(logical_pressed, vk) {
            continue;
        }
        let down = unsafe { (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 };
        if down {
            return true;
        }
    }
    false
}

#[cfg(windows)]
fn check_windows_kb_hook_watchdog(
    watchdog: &mut WinKbHookWatchdog,
    fg_cache: &mut WinFgElevationCache,
    logical_pressed: &[bool; 512],
) -> bool {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let paused = HOOKS_PAUSED.load(Ordering::SeqCst);
    let now_mono_ms = monotonic_ms();
    let installed_ms = KB_HOOK_INSTALLED_MS.load(Ordering::Relaxed);
    let hook_installed_age_ms = if installed_ms == 0 {
        0
    } else {
        now_mono_ms.saturating_sub(installed_ms)
    };
    let (has_foreground_window, fg_is_elevated_or_protected) = fg_cache.query();

    let mut lii = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    if unsafe { GetLastInputInfo(&mut lii) } == 0 {
        return false;
    }
    let mut pt = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut pt) } == 0 {
        return false;
    }

    // Read GetTickCount() AFTER GetLastInputInfo() so now_tick32 >= lii.dwTime in wrapping time.
    let now_tick32 = win_tick_count_u32();
    let last_kb_tick32 = LAST_KB_HOOK_TICK.load(Ordering::Relaxed);
    let last_ms_tick32 = LAST_MS_HOOK_TICK.load(Ordering::Relaxed);
    let last_pen_mono_ms = PEN_LAST_SEEN_MS.load(Ordering::Relaxed);

    let live_unseen_key_down = if !paused
        && hook_installed_age_ms >= 3_000
        && has_foreground_window
        && !fg_is_elevated_or_protected
    {
        has_windows_live_unseen_key_down(logical_pressed, now_tick32, last_kb_tick32)
    } else {
        false
    };

    watchdog.evaluate(WinKbHookWatchdogInput {
        paused,
        hook_installed_age_ms,
        has_foreground_window,
        fg_is_elevated_or_protected,
        now_mono_ms,
        now_tick32,
        last_kb_tick32,
        last_ms_tick32,
        last_pen_mono_ms,
        lii_tick32: lii.dwTime,
        cursor_pos: (pt.x, pt.y),
        live_unseen_key_down,
    })
}

/// Translates a Win32 `RAWKEYBOARD` event into `(mapped_vk, scan, is_down)` matching
/// `WH_KEYBOARD_LL`'s extended-key and left/right modifier conventions.
#[cfg(any(windows, test))]
#[allow(dead_code)]
pub(crate) fn map_raw_keyboard_event(
    vkey: u16,
    make_code: u16,
    flags: u16,
    map_vsc_to_vk_ex: impl Fn(u32) -> u32,
) -> Option<(u32, u32, bool)> {
    // Ignore fake-shift / overrun sentinel (0xFF) and unassigned zero VKey.
    if vkey == 0 || vkey == 0xFF {
        return None;
    }
    let is_down = (flags & RAW_RI_KEY_BREAK) == 0;
    let is_e0 = (flags & RAW_RI_KEY_E0) != 0;
    let is_e1 = (flags & RAW_RI_KEY_E1) != 0;

    // Pause/Break sends an E1 lead packet with make_code 0x1D (vkey 0x13 or 0x11)
    // followed by a 0xFF packet; map directly to VK_PAUSE (0x13) so Ctrl never sticks.
    if is_e1 && make_code == 0x1D && (vkey == 0x11 || vkey == 0x13) {
        return Some((0x13, make_code as u32, is_down));
    }

    let mapped_vk = match vkey {
        0x0D if is_e0 => 0x10d, // Numpad Enter (matches keyboard_hook_proc)
        0x10 => {
            let resolved = map_vsc_to_vk_ex(make_code as u32);
            if resolved == 0xA0 || resolved == 0xA1 {
                resolved
            } else if make_code == 0x36 {
                0xA1
            } else {
                0xA0
            }
        }
        0x11 => {
            if is_e0 {
                0xA3 // VK_RCONTROL
            } else {
                0xA2 // VK_LCONTROL
            }
        }
        0x12 => {
            if is_e0 {
                0xA5 // VK_RMENU
            } else {
                0xA4 // VK_LMENU
            }
        }
        _ => vkey as u32,
    };

    Some((mapped_vk, make_code as u32, is_down))
}

/// `GUID_CONSOLE_DISPLAY_STATE` (`{6FE69556-704A-47A0-8F24-C28D936FDA47}`, Win8/10/11)
/// in little-endian Win32 GUID layout: `Data[0] == 0` when display is off, `1` on, `2` dim.
#[cfg(any(windows, test))]
const GUID_CONSOLE_DISPLAY_STATE: [u8; 16] = [
    0x56, 0x95, 0xE6, 0x6F, 0x4A, 0x70, 0xA0, 0x47, 0x8F, 0x24, 0xC2, 0x8D, 0x93, 0x6F, 0xDA, 0x47,
];

/// `GUID_MONITOR_POWER_ON` (`{02731015-4510-4526-99E6-E5A17EBD1AEA}`, Vista / Win7 SP1 / Win8)
/// in little-endian Win32 GUID layout: `Data[0] == 0` when monitor is off, `1` when on.
#[cfg(any(windows, test))]
const GUID_MONITOR_POWER_ON: [u8; 16] = [
    0x15, 0x10, 0x73, 0x02, 0x10, 0x45, 0x26, 0x45, 0x99, 0xE6, 0xE5, 0xA1, 0x7E, 0xBD, 0x1A, 0xEA,
];

#[cfg(any(windows, test))]
#[inline]
fn is_display_power_setting_guid(guid: &[u8; 16]) -> bool {
    *guid == GUID_CONSOLE_DISPLAY_STATE || *guid == GUID_MONITOR_POWER_ON
}

#[cfg(windows)]
mod win_raw_input {
    use super::{
        is_display_power_setting_guid, is_windows_pen_extra_info,
        notify_windows_display_sleep_transition, post_windows_thread_msg, record_pen_input,
        record_regular_mouse_input, win_nonzero_tick32, win_tick_count_u32, RawHookMsg,
        HOOKS_PAUSED, HOOK_TX, LAST_HOOK_MOUSE_MS, LAST_HOOK_MOUSE_X, LAST_HOOK_MOUSE_Y,
        LAST_MS_HOOK_TICK, WIN_DISPLAY_SLEEP_TRACKER, WIN_HOOK_LEFT_DOWN, WIN_HOOK_TID,
        WM_BUDINGCAT_REHOOK_KB,
    };
    use std::cell::Cell;
    use std::ffi::c_void;
    use std::sync::atomic::Ordering;
    use windows_sys::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::{
        GetModuleHandleW, GetProcAddress, LoadLibraryW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, GetCursorPos, GetSystemMetrics, KillTimer, SetTimer,
        PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMECRITICAL, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND,
        PBT_POWERSETTINGCHANGE, RI_MOUSE_LEFT_BUTTON_DOWN, RI_MOUSE_LEFT_BUTTON_UP,
        RI_MOUSE_MIDDLE_BUTTON_DOWN, RI_MOUSE_MIDDLE_BUTTON_UP, RI_MOUSE_RIGHT_BUTTON_DOWN,
        RI_MOUSE_RIGHT_BUTTON_UP, RI_MOUSE_WHEEL, SM_SWAPBUTTON, WM_INPUT, WM_POWERBROADCAST,
        WM_TIMER, WM_WTSSESSION_CHANGE, WTS_CONSOLE_CONNECT, WTS_CONSOLE_DISCONNECT,
        WTS_REMOTE_CONNECT, WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
    };

    #[repr(C)]
    struct PowerBroadcastSetting {
        power_setting: [u8; 16],
        data_length: u32,
        data: [u8; 1],
    }

    pub(super) const TIMER_ID_LIFECYCLE_REHOOK: usize = 0x4B52; // 'KR'
    const LIFECYCLE_REHOOK_DEBOUNCE_MS: u32 = 800;

    const RID_INPUT: u32 = 0x1000_0003;
    const RIM_TYPEMOUSE: u32 = 0;
    #[allow(dead_code)]
    const RIM_TYPEKEYBOARD: u32 = 1;
    pub(super) const RIDEV_REMOVE: u32 = 0x0000_0001;
    pub(super) const RIDEV_INPUTSINK: u32 = 0x0000_0100;
    const MOUSE_MOVE_ABSOLUTE: u16 = 0x0001;

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct RawInputDevice {
        pub us_usage_page: u16,
        pub us_usage: u16,
        pub dw_flags: u32,
        pub hwnd_target: HWND,
    }

    #[allow(dead_code)]
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct RawInputHeader {
        pub dw_type: u32,
        pub dw_size: u32,
        pub h_device: HANDLE,
        pub w_param: WPARAM,
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct RawMouseButtons {
        pub us_button_flags: u16,
        pub us_button_data: u16,
    }

    #[allow(dead_code)]
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) union RawMouseUnion {
        pub ul_buttons: u32,
        pub buttons: RawMouseButtons,
    }

    #[allow(dead_code)]
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct RawMouse {
        pub us_flags: u16,
        pub anon: RawMouseUnion,
        pub ul_raw_buttons: u32,
        pub l_last_x: i32,
        pub l_last_y: i32,
        pub ul_extra_information: u32,
    }

    #[allow(dead_code)]
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct RawKeyboard {
        pub make_code: u16,
        pub flags: u16,
        pub reserved: u16,
        pub vkey: u16,
        pub message: u32,
        pub extra_information: u32,
    }

    #[allow(dead_code)]
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) union RawInputData {
        pub mouse: RawMouse,
        pub keyboard: RawKeyboard,
        pub _pad: [u8; 40],
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct RawInput {
        pub header: RawInputHeader,
        pub data: RawInputData,
    }

    type RegisterRawInputDevicesFn =
        unsafe extern "system" fn(*const RawInputDevice, u32, u32) -> i32;
    type GetRawInputDataFn =
        unsafe extern "system" fn(isize, u32, *mut c_void, *mut u32, u32) -> u32;

    #[derive(Copy, Clone)]
    pub(super) struct User32RawInputApi {
        register: RegisterRawInputDevicesFn,
        get_data: GetRawInputDataFn,
    }

    thread_local! {
        static RAW_INPUT_API: Cell<Option<User32RawInputApi>> = const { Cell::new(None) };
    }

    pub(super) fn set_thread_api(api: Option<User32RawInputApi>) {
        RAW_INPUT_API.with(|c| c.set(api));
    }

    pub(super) fn load_user32_raw_input_api() -> Option<User32RawInputApi> {
        const USER32_DLL: [u16; 11] = [
            b'u' as u16, b's' as u16, b'e' as u16, b'r' as u16, b'3' as u16, b'2' as u16,
            b'.' as u16, b'd' as u16, b'l' as u16, b'l' as u16, 0,
        ];
        unsafe {
            let mut hmod = GetModuleHandleW(USER32_DLL.as_ptr());
            if hmod.is_null() {
                hmod = LoadLibraryW(USER32_DLL.as_ptr());
            }
            if hmod.is_null() {
                return None;
            }
            let reg = GetProcAddress(hmod, b"RegisterRawInputDevices\0".as_ptr())?;
            let get = GetProcAddress(hmod, b"GetRawInputData\0".as_ptr())?;
            Some(User32RawInputApi {
                register: std::mem::transmute(reg as *const c_void),
                get_data: std::mem::transmute(get as *const c_void),
            })
        }
    }

    /// Returns the passive Raw Input registration array: Mouse (`0x01/0x02`) ONLY.
    /// Deliberately excludes Keyboard (`0x01/0x06`) so `WH_KEYBOARD_LL` remains the sole keyboard
    /// capture path and `tao`'s main-thread keyboard Raw Input registration is never clobbered (#185).
    pub(super) fn passive_mouse_register_devices(hwnd: HWND) -> [RawInputDevice; 1] {
        [RawInputDevice {
            us_usage_page: 0x01, // Generic Desktop
            us_usage: 0x02,      // Mouse ONLY
            dw_flags: RIDEV_INPUTSINK,
            hwnd_target: hwnd,
        }]
    }

    pub(super) fn passive_mouse_remove_devices() -> [RawInputDevice; 1] {
        [RawInputDevice {
            us_usage_page: 0x01,
            us_usage: 0x02,
            dw_flags: RIDEV_REMOVE,
            hwnd_target: std::ptr::null_mut(),
        }]
    }

    pub(super) unsafe fn register_passive_devices(
        api: &User32RawInputApi,
        hwnd: HWND,
    ) -> bool {
        let devs = passive_mouse_register_devices(hwnd);
        (api.register)(
            devs.as_ptr(),
            devs.len() as u32,
            std::mem::size_of::<RawInputDevice>() as u32,
        ) != 0
    }

    pub(super) unsafe fn unregister_passive_devices(api: &User32RawInputApi) {
        let devs = passive_mouse_remove_devices();
        let _ = (api.register)(
            devs.as_ptr(),
            devs.len() as u32,
            std::mem::size_of::<RawInputDevice>() as u32,
        );
    }

    pub(super) unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_INPUT {
            if !HOOKS_PAUSED.load(Ordering::Relaxed) {
                if let Some(api) = RAW_INPUT_API.with(|c| c.get()) {
                    let mut raw: RawInput = std::mem::zeroed();
                    let mut size = std::mem::size_of::<RawInput>() as u32;
                    let hdr_size = std::mem::size_of::<RawInputHeader>() as u32;
                    let copied = (api.get_data)(
                        lparam,
                        RID_INPUT,
                        &mut raw as *mut RawInput as *mut c_void,
                        &mut size,
                        hdr_size,
                    );
                    if copied != u32::MAX && (copied as usize) >= hdr_size as usize {
                        match raw.header.dw_type {
                            RIM_TYPEMOUSE => {
                                if (copied as usize)
                                    >= std::mem::size_of::<RawInputHeader>()
                                        + std::mem::size_of::<RawMouse>()
                                {
                                    // Record mouse heartbeat BEFORE any button filter or 32ms
                                    // move throttle so Signal 2 watchdog never mistakes mouse
                                    // activity for silent keyboard input.
                                    LAST_MS_HOOK_TICK.store(win_nonzero_tick32(), Ordering::Relaxed);
                                    if let Some(tx) = HOOK_TX.get() {
                                        let mouse = raw.data.mouse;
                                        let extra_info = mouse.ul_extra_information as usize;
                                        let is_pen =
                                            extra_info != 0 && is_windows_pen_extra_info(extra_info);

                                        let btn_flags = mouse.anon.buttons.us_button_flags as u32;
                                        if btn_flags != 0 {
                                            let has_lr = (btn_flags
                                                & (RI_MOUSE_LEFT_BUTTON_DOWN
                                                    | RI_MOUSE_LEFT_BUTTON_UP
                                                    | RI_MOUSE_RIGHT_BUTTON_DOWN
                                                    | RI_MOUSE_RIGHT_BUTTON_UP))
                                                != 0;
                                            let swapped =
                                                has_lr && GetSystemMetrics(SM_SWAPBUTTON) != 0;

                                            if is_pen {
                                                record_pen_input();
                                            } else if (btn_flags
                                                & (RI_MOUSE_LEFT_BUTTON_DOWN
                                                    | RI_MOUSE_RIGHT_BUTTON_DOWN
                                                    | RI_MOUSE_MIDDLE_BUTTON_DOWN
                                                    | RI_MOUSE_WHEEL))
                                                != 0
                                            {
                                                record_regular_mouse_input();
                                            }

                                            if (btn_flags & RI_MOUSE_LEFT_BUTTON_DOWN) != 0 {
                                                if swapped {
                                                    let _ = tx.try_send(RawHookMsg::MouseDown("right"));
                                                } else {
                                                    WIN_HOOK_LEFT_DOWN.store(true, Ordering::Release);
                                                    let _ = tx.try_send(RawHookMsg::MouseDown("left"));
                                                }
                                            }
                                            if (btn_flags & RI_MOUSE_LEFT_BUTTON_UP) != 0 {
                                                if swapped {
                                                    let _ = tx.try_send(RawHookMsg::MouseUp("right"));
                                                } else {
                                                    WIN_HOOK_LEFT_DOWN.store(false, Ordering::Release);
                                                    let _ = tx.try_send(RawHookMsg::MouseUp("left"));
                                                }
                                            }
                                            if (btn_flags & RI_MOUSE_RIGHT_BUTTON_DOWN) != 0 {
                                                if swapped {
                                                    WIN_HOOK_LEFT_DOWN.store(true, Ordering::Release);
                                                    let _ = tx.try_send(RawHookMsg::MouseDown("left"));
                                                } else {
                                                    let _ = tx.try_send(RawHookMsg::MouseDown("right"));
                                                }
                                            }
                                            if (btn_flags & RI_MOUSE_RIGHT_BUTTON_UP) != 0 {
                                                if swapped {
                                                    WIN_HOOK_LEFT_DOWN.store(false, Ordering::Release);
                                                    let _ = tx.try_send(RawHookMsg::MouseUp("left"));
                                                } else {
                                                    let _ = tx.try_send(RawHookMsg::MouseUp("right"));
                                                }
                                            }
                                            if (btn_flags & RI_MOUSE_MIDDLE_BUTTON_DOWN) != 0 {
                                                let _ = tx.try_send(RawHookMsg::MouseDown("middle"));
                                            }
                                            if (btn_flags & RI_MOUSE_MIDDLE_BUTTON_UP) != 0 {
                                                let _ = tx.try_send(RawHookMsg::MouseUp("middle"));
                                            }
                                            if (btn_flags & RI_MOUSE_WHEEL) != 0 {
                                                let delta = mouse.anon.buttons.us_button_data as i16;
                                                let _ = tx.try_send(RawHookMsg::MouseWheel(delta));
                                            }
                                        }

                                        if mouse.l_last_x != 0
                                            || mouse.l_last_y != 0
                                            || (mouse.us_flags & MOUSE_MOVE_ABSOLUTE) != 0
                                        {
                                            // Zero-syscall GetTickCount() pre-throttle (>= 32ms) so
                                            // 1000Hz-8000Hz CAD/gaming mice only query GetCursorPos ~30Hz.
                                            let now_ms = win_tick_count_u32();
                                            let prev_ms = LAST_HOOK_MOUSE_MS.load(Ordering::Relaxed);
                                            let lx = LAST_HOOK_MOUSE_X.load(Ordering::Relaxed);
                                            if lx == i32::MIN || now_ms.wrapping_sub(prev_ms) >= 32 {
                                                LAST_HOOK_MOUSE_MS.store(now_ms, Ordering::Relaxed);
                                                let mut pt = POINT { x: 0, y: 0 };
                                                if GetCursorPos(&mut pt) != 0 {
                                                    let ly = LAST_HOOK_MOUSE_Y.load(Ordering::Relaxed);
                                                    if lx == i32::MIN
                                                        || (pt.x as i64 - lx as i64).abs() > 1
                                                        || (pt.y as i64 - ly as i64).abs() > 1
                                                    {
                                                        LAST_HOOK_MOUSE_X
                                                            .store(pt.x, Ordering::Relaxed);
                                                        LAST_HOOK_MOUSE_Y
                                                            .store(pt.y, Ordering::Relaxed);
                                                        if is_pen {
                                                            record_pen_input();
                                                        } else {
                                                            record_regular_mouse_input();
                                                        }
                                                        let _ = tx.try_send(RawHookMsg::MouseMove {
                                                            x: pt.x,
                                                            y: pt.y,
                                                        });
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        } else if msg == WM_POWERBROADCAST {
            let event = wparam as u32;
            if event == PBT_APMSUSPEND {
                if let Ok(mut guard) = WIN_DISPLAY_SLEEP_TRACKER.lock() {
                    let next = guard.on_system_suspend();
                    drop(guard);
                    notify_windows_display_sleep_transition(next);
                }
            } else if matches!(
                event,
                PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND | PBT_APMRESUMECRITICAL
            ) {
                if let Ok(mut guard) = WIN_DISPLAY_SLEEP_TRACKER.lock() {
                    let next = guard.on_system_resume();
                    drop(guard);
                    notify_windows_display_sleep_transition(next);
                }
                let _ = SetTimer(
                    hwnd,
                    TIMER_ID_LIFECYCLE_REHOOK,
                    LIFECYCLE_REHOOK_DEBOUNCE_MS,
                    None,
                );
            } else if event == PBT_POWERSETTINGCHANGE && lparam != 0 {
                let pbs = &*(lparam as *const PowerBroadcastSetting);
                if is_display_power_setting_guid(&pbs.power_setting) && pbs.data_length >= 1 {
                    let monitor_off = pbs.data[0] == 0;
                    if let Ok(mut guard) = WIN_DISPLAY_SLEEP_TRACKER.lock() {
                        let next = guard.on_monitor_power(monitor_off);
                        drop(guard);
                        notify_windows_display_sleep_transition(next);
                    }
                }
            }
        } else if msg == WM_WTSSESSION_CHANGE {
            let event = wparam as u32;
            if matches!(
                event,
                WTS_SESSION_LOCK | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT
            ) {
                if let Ok(mut guard) = WIN_DISPLAY_SLEEP_TRACKER.lock() {
                    let next = guard.on_session_lock();
                    drop(guard);
                    notify_windows_display_sleep_transition(next);
                }
            } else if matches!(
                event,
                WTS_SESSION_UNLOCK | WTS_CONSOLE_CONNECT | WTS_REMOTE_CONNECT
            ) {
                if let Ok(mut guard) = WIN_DISPLAY_SLEEP_TRACKER.lock() {
                    let next = guard.on_session_unlock();
                    drop(guard);
                    notify_windows_display_sleep_transition(next);
                }
                let _ = SetTimer(
                    hwnd,
                    TIMER_ID_LIFECYCLE_REHOOK,
                    LIFECYCLE_REHOOK_DEBOUNCE_MS,
                    None,
                );
            }
        } else if msg == WM_TIMER && wparam == TIMER_ID_LIFECYCLE_REHOOK {
            let _ = KillTimer(hwnd, TIMER_ID_LIFECYCLE_REHOOK);
            if !HOOKS_PAUSED.load(Ordering::SeqCst) {
                // wParam = 1 signals power/session resume so WIN_HOOK_TID refreshes both
                // WH_KEYBOARD_LL and (when active) WH_MOUSE_LL cleanly.
                post_windows_thread_msg(&WIN_HOOK_TID, WM_BUDINGCAT_REHOOK_KB, 1, 0);
            }
            return 0;
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

#[cfg(windows)]
unsafe fn boost_hook_thread_scheduling() {
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, ThreadPowerThrottling,
        THREAD_POWER_THROTTLING_CURRENT_VERSION, THREAD_POWER_THROTTLING_EXECUTION_SPEED,
        THREAD_POWER_THROTTLING_STATE, THREAD_PRIORITY_HIGHEST,
    };

    let cur = GetCurrentThread();
    let _ = SetThreadPriority(cur, THREAD_PRIORITY_HIGHEST);

    // Dynamically resolve SetThreadInformation from kernel32.dll (Win8+/Win11 EcoQoS opt-out)
    // so Windows 7 SP1 compatibility is preserved without static Win8+ imports.
    const KERNEL32_DLL: [u16; 13] = [
        b'k' as u16, b'e' as u16, b'r' as u16, b'n' as u16, b'e' as u16, b'l' as u16, b'3' as u16,
        b'2' as u16, b'.' as u16, b'd' as u16, b'l' as u16, b'l' as u16, 0,
    ];
    let h_k32 = GetModuleHandleW(KERNEL32_DLL.as_ptr());
    if !h_k32.is_null() {
        if let Some(proc) = GetProcAddress(h_k32, b"SetThreadInformation\0".as_ptr()) {
            type SetThreadInfoFn =
                unsafe extern "system" fn(HANDLE, i32, *const core::ffi::c_void, u32) -> i32;
            let set_thread_info: SetThreadInfoFn =
                std::mem::transmute(proc as *const core::ffi::c_void);
            let state = THREAD_POWER_THROTTLING_STATE {
                Version: THREAD_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask: THREAD_POWER_THROTTLING_EXECUTION_SPEED,
                StateMask: 0, // Disable EcoQoS execution-speed throttling on the input thread
            };
            let _ = set_thread_info(
                cur,
                ThreadPowerThrottling,
                &state as *const THREAD_POWER_THROTTLING_STATE as *const core::ffi::c_void,
                std::mem::size_of::<THREAD_POWER_THROTTLING_STATE>() as u32,
            );
        }
    }
}

#[cfg(windows)]
unsafe extern "system" fn keyboard_hook_proc(code: i32, wparam: usize, lparam: isize) -> isize {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, KBDLLHOOKSTRUCT, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    if code >= 0 {
        let kb = &*(lparam as *const KBDLLHOOKSTRUCT);
        let msg = wparam as u32;
        if matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN | WM_KEYUP | WM_SYSKEYUP) {
            LAST_KB_HOOK_TICK.store(win_nonzero_tick32(), Ordering::Relaxed);
        }
        // Distinguish Numpad Enter (VK_RETURN with LLKHF_EXTENDED=0x01) from main Enter for 108-key layouts
        let mapped_vk = if kb.vkCode == 0x0d && (kb.flags & 0x01) != 0 {
            0x10d
        } else {
            kb.vkCode
        };
        if let Some(tx) = HOOK_TX.get() {
            match msg {
                WM_KEYDOWN | WM_SYSKEYDOWN => {
                    let _ = tx.try_send(RawHookMsg::KeyDown {
                        vk: mapped_vk,
                        scan: kb.scanCode,
                        source: KeySource::Primary,
                    });
                }
                WM_KEYUP | WM_SYSKEYUP => {
                    let _ = tx.try_send(RawHookMsg::KeyUp {
                        vk: mapped_vk,
                        scan: kb.scanCode,
                        source: KeySource::Primary,
                    });
                }
                _ => {}
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

#[cfg(windows)]
unsafe extern "system" fn mouse_hook_proc(code: i32, wparam: usize, lparam: isize) -> isize {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, MSLLHOOKSTRUCT, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN,
        WM_MBUTTONUP, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP,
    };

    if code >= 0 {
        // Record mouse heartbeat BEFORE the 24ms move throttle and button filter so Signal 2
        // watchdog never mistakes mouse moves/side buttons/horizontal wheel for silent keyboard input.
        LAST_MS_HOOK_TICK.store(win_nonzero_tick32(), Ordering::Relaxed);
        let ms = &*(lparam as *const MSLLHOOKSTRUCT);
        let msg = wparam as u32;
        let is_pen = ms.dwExtraInfo != 0 && is_windows_pen_extra_info(ms.dwExtraInfo);
        if let Some(tx) = HOOK_TX.get() {
            match msg {
                WM_MOUSEMOVE => {
                    // Ultra-fast in-hook pre-filter (zero syscalls!) so 1000Hz-8000Hz gaming mice
                    // never flood the Rust channel or stall WH_MOUSE_LL!
                    let px = ms.pt.x;
                    let py = ms.pt.y;
                    let lx = LAST_HOOK_MOUSE_X.load(Ordering::Relaxed);
                    let ly = LAST_HOOK_MOUSE_Y.load(Ordering::Relaxed);
                    let now_ms = ms.time;
                    let prev_ms = LAST_HOOK_MOUSE_MS.load(Ordering::Relaxed);
                    if ((px as i64 - lx as i64).abs() > 1 || (py as i64 - ly as i64).abs() > 1)
                        && (lx == i32::MIN || now_ms.wrapping_sub(prev_ms) >= 24)
                    {
                        LAST_HOOK_MOUSE_X.store(px, Ordering::Relaxed);
                        LAST_HOOK_MOUSE_Y.store(py, Ordering::Relaxed);
                        LAST_HOOK_MOUSE_MS.store(now_ms, Ordering::Relaxed);
                        if is_pen {
                            record_pen_input();
                        } else {
                            record_regular_mouse_input();
                        }
                        let _ = tx.try_send(RawHookMsg::MouseMove { x: px, y: py });
                    }
                }
                WM_LBUTTONDOWN => {
                    if is_pen {
                        record_pen_input();
                    } else {
                        record_regular_mouse_input();
                    }
                    WIN_HOOK_LEFT_DOWN.store(true, Ordering::Release);
                    let _ = tx.try_send(RawHookMsg::MouseDown("left"));
                }
                WM_LBUTTONUP => {
                    if is_pen {
                        record_pen_input();
                    }
                    WIN_HOOK_LEFT_DOWN.store(false, Ordering::Release);
                    let _ = tx.try_send(RawHookMsg::MouseUp("left"));
                }
                WM_RBUTTONDOWN => {
                    if is_pen {
                        record_pen_input();
                    } else {
                        record_regular_mouse_input();
                    }
                    let _ = tx.try_send(RawHookMsg::MouseDown("right"));
                }
                WM_RBUTTONUP => {
                    if is_pen {
                        record_pen_input();
                    }
                    let _ = tx.try_send(RawHookMsg::MouseUp("right"));
                }
                WM_MBUTTONDOWN => {
                    if is_pen {
                        record_pen_input();
                    } else {
                        record_regular_mouse_input();
                    }
                    let _ = tx.try_send(RawHookMsg::MouseDown("middle"));
                }
                WM_MBUTTONUP => {
                    if is_pen {
                        record_pen_input();
                    }
                    let _ = tx.try_send(RawHookMsg::MouseUp("middle"));
                }
                WM_MOUSEWHEEL => {
                    if is_pen {
                        record_pen_input();
                    } else {
                        record_regular_mouse_input();
                    }
                    let delta = ((ms.mouseData >> 16) & 0xffff) as i16;
                    let _ = tx.try_send(RawHookMsg::MouseWheel(delta));
                }
                _ => {}
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

/// Pure, non-blocking Windows low-level hook thread (`WH_KEYBOARD_LL`, non-passive `WH_MOUSE_LL`,
/// `WM_HOTKEY`, and `WM_BUDINGCAT_REHOOK_KB`). Deliberately runs NO `WM_INPUT` window, NO `app.emit()`,
/// NO mutex locks, and NO `std::thread::spawn()` so it can never stall for `LowLevelHooksTimeout`.
#[cfg(windows)]
fn run_windows_hook_loop() {
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, PeekMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
        HHOOK, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_HOTKEY,
    };

    unsafe {
        boost_hook_thread_scheduling();

        // Ensure the thread message queue exists before publishing WIN_HOOK_TID.
        let mut init_msg: MSG = std::mem::zeroed();
        PeekMessageW(&mut init_msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
        WIN_HOOK_TID.store(GetCurrentThreadId(), Ordering::SeqCst);

        let notify_hotkey_status = |status: &'static str| {
            if let Some(tx) = HOOK_TX.get() {
                let _ = tx.try_send(RawHookMsg::PauseHotkeyStatus(status));
            }
        };

        let mut hotkey_registered = false;
        let apply_pause_hotkey = |registered: &mut bool| {
            if *registered {
                let _ = UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID_PAUSE_GUARD);
                *registered = false;
            }
            let packed = WIN_PAUSE_HOTKEY_PACKED.load(Ordering::SeqCst);
            if let Some((ctrl, alt, shift, vk)) = unpack_win_pause_hotkey(packed) {
                let mut mods = MOD_NOREPEAT;
                if ctrl {
                    mods |= MOD_CONTROL;
                }
                if alt {
                    mods |= MOD_ALT;
                }
                if shift {
                    mods |= MOD_SHIFT;
                }
                if RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID_PAUSE_GUARD, mods, vk) != 0 {
                    *registered = true;
                    PAUSE_HOTKEY_STATE.store(1, Ordering::SeqCst);
                    notify_hotkey_status("active");
                } else {
                    PAUSE_HOTKEY_STATE.store(2, Ordering::SeqCst);
                    notify_hotkey_status("conflict");
                }
            } else {
                PAUSE_HOTKEY_STATE.store(0, Ordering::SeqCst);
                notify_hotkey_status("disabled");
            }
        };
        apply_pause_hotkey(&mut hotkey_registered);

        let hmod = GetModuleHandleW(std::ptr::null());
        let mut kb_hook: HHOOK = std::ptr::null_mut();
        let mut ms_hook: HHOOK = std::ptr::null_mut();

        let reconcile_capture_mode = |kb_hook: &mut HHOOK, ms_hook: &mut HHOOK| {
            let paused = HOOKS_PAUSED.load(Ordering::SeqCst);
            let want_passive = PASSIVE_RAW_INPUT_REQUESTED.load(Ordering::SeqCst);
            let raw_ready = RAW_MOUSE_READY.load(Ordering::SeqCst);
            let plan = plan_windows_capture_mode(paused, want_passive, raw_ready);

            if plan.use_kb_hook {
                if kb_hook.is_null() {
                    *kb_hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook_proc), hmod, 0);
                    if !kb_hook.is_null() {
                        KB_HOOK_INSTALLED_MS.store(monotonic_ms(), Ordering::Relaxed);
                    }
                }
            } else if !kb_hook.is_null() {
                UnhookWindowsHookEx(*kb_hook);
                *kb_hook = std::ptr::null_mut();
                KB_HOOK_INSTALLED_MS.store(0, Ordering::Relaxed);
            }

            if plan.use_ms_hook {
                if ms_hook.is_null() {
                    *ms_hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook_proc), hmod, 0);
                }
            } else if !ms_hook.is_null() {
                UnhookWindowsHookEx(*ms_hook);
                *ms_hook = std::ptr::null_mut();
            }
        };

        // Honor HOOKS_PAUSED, PASSIVE_RAW_INPUT_REQUESTED, and RAW_MOUSE_READY right from startup.
        reconcile_capture_mode(&mut kb_hook, &mut ms_hook);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            if !msg.hwnd.is_null() {
                DispatchMessageW(&msg);
                continue;
            }
            if msg.message == WM_BUDINGCAT_PAUSE_TOGGLE
                || msg.message == WM_BUDINGCAT_SET_PASSIVE_RAW_INPUT
            {
                reconcile_capture_mode(&mut kb_hook, &mut ms_hook);
            } else if msg.message == WM_BUDINGCAT_REHOOK_KB {
                if !HOOKS_PAUSED.load(Ordering::SeqCst) {
                    let want_passive = PASSIVE_RAW_INPUT_REQUESTED.load(Ordering::SeqCst);
                    let raw_ready = RAW_MOUSE_READY.load(Ordering::SeqCst);
                    let plan = plan_windows_capture_mode(false, want_passive, raw_ready);

                    if plan.use_kb_hook {
                        // Install the fresh WH_KEYBOARD_LL at the head of Windows' LIFO hook chain
                        // BEFORE removing the old handle so zero keystrokes are lost in flight and
                        // a transient failure never leaves us unhooked (#185).
                        let fresh_kb =
                            SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook_proc), hmod, 0);
                        if !fresh_kb.is_null() {
                            if !kb_hook.is_null() {
                                UnhookWindowsHookEx(kb_hook);
                            }
                            kb_hook = fresh_kb;
                            KB_HOOK_INSTALLED_MS.store(monotonic_ms(), Ordering::Relaxed);
                        }
                    }

                    // On OS power/session resume (wParam == 1), also refresh WH_MOUSE_LL if active.
                    if msg.wParam == 1 && plan.use_ms_hook {
                        if !ms_hook.is_null() {
                            UnhookWindowsHookEx(ms_hook);
                        }
                        ms_hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook_proc), hmod, 0);
                    }
                }
            } else if msg.message == WM_BUDINGCAT_SET_PAUSE_HOTKEY {
                apply_pause_hotkey(&mut hotkey_registered);
            } else if msg.message == WM_HOTKEY && msg.wParam == HOTKEY_ID_PAUSE_GUARD as usize {
                if let Some(tx) = HOOK_TX.get() {
                    let _ = tx.try_send(RawHookMsg::TogglePauseHotkey);
                }
            }
        }

        WIN_HOOK_TID.store(0, Ordering::SeqCst);
        if hotkey_registered {
            let _ = UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID_PAUSE_GUARD);
        }
        if !kb_hook.is_null() {
            UnhookWindowsHookEx(kb_hook);
        }
        if !ms_hook.is_null() {
            UnhookWindowsHookEx(ms_hook);
        }
    }
}

/// Dedicated Windows thread (`WIN_RAW_TID`) hosting a zero-size, never-shown top-level hidden
/// `WS_POPUP` window (`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`, parent `NULL` so it receives
/// `WM_POWERBROADCAST`) that handles BOTH:
/// 1. High-rate 1000-8000Hz passive Raw Input Mouse (`WM_INPUT` / `RIDEV_INPUTSINK`) completely
///    isolated from the `WH_KEYBOARD_LL` thread;
/// 2. Proactive OS sleep/wake (`WM_POWERBROADCAST`) and session unlock/console/RDP reconnect
///    (`WM_WTSSESSION_CHANGE`, dynamically resolved from `wtsapi32.dll` for Win7 SP1 compat)
///    debounced re-hook notifications to `WIN_HOOK_TID`.
#[cfg(windows)]
fn run_windows_raw_mouse_and_lifecycle_loop() {
    use windows_sys::Win32::Foundation::{BOOL, FreeLibrary, HMODULE, HWND};
    use windows_sys::Win32::System::LibraryLoader::{
        GetModuleHandleW, GetProcAddress, LoadLibraryW,
    };
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer, PeekMessageW,
        RegisterClassExW, UnregisterClassW, MSG, PM_NOREMOVE, WNDCLASSEXW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_POPUP,
    };

    type WtsRegisterSessionNotificationFn = unsafe extern "system" fn(HWND, u32) -> BOOL;
    type WtsUnRegisterSessionNotificationFn = unsafe extern "system" fn(HWND) -> BOOL;
    type RegisterPowerSettingNotificationFn =
        unsafe extern "system" fn(HWND, *const [u8; 16], u32) -> *mut std::ffi::c_void;
    type UnregisterPowerSettingNotificationFn =
        unsafe extern "system" fn(*mut std::ffi::c_void) -> BOOL;
    const NOTIFY_FOR_THIS_SESSION: u32 = 0;
    const DEVICE_NOTIFY_WINDOW_HANDLE: u32 = 0;
    const WTSAPI32_DLL: [u16; 13] = [
        b'w' as u16, b't' as u16, b's' as u16, b'a' as u16, b'p' as u16, b'i' as u16, b'3' as u16,
        b'2' as u16, b'.' as u16, b'd' as u16, b'l' as u16, b'l' as u16, 0,
    ];
    const USER32_DLL: [u16; 11] = [
        b'u' as u16, b's' as u16, b'e' as u16, b'r' as u16, b'3' as u16, b'2' as u16, b'.' as u16,
        b'd' as u16, b'l' as u16, b'l' as u16, 0,
    ];

    unsafe {
        // Ensure the thread message queue exists before publishing WIN_RAW_TID.
        let mut init_msg: MSG = std::mem::zeroed();
        PeekMessageW(&mut init_msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
        WIN_RAW_TID.store(GetCurrentThreadId(), Ordering::SeqCst);

        let hmod = GetModuleHandleW(std::ptr::null());
        let raw_api = win_raw_input::load_user32_raw_input_api();
        win_raw_input::set_thread_api(raw_api);

        let raw_class_name: Vec<u16> = "BudingCatRawInputMsgWin\0".encode_utf16().collect();
        let mut raw_class_registered = false;
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(win_raw_input::wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hmod,
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: raw_class_name.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        };
        if RegisterClassExW(&wc) != 0 {
            raw_class_registered = true;
        }
        // Top-level hidden window (parent = NULL, NOT HWND_MESSAGE) so broadcast WM_POWERBROADCAST
        // and WTS session notifications are delivered alongside passive Raw Input RIDEV_INPUTSINK.
        let lifecycle_hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            raw_class_name.as_ptr(),
            std::ptr::null(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            hmod,
            std::ptr::null(),
        );

        let mut h_wts: HMODULE = std::ptr::null_mut();
        let mut wts_unregister: Option<WtsUnRegisterSessionNotificationFn> = None;
        let mut wts_registered = false;
        let mut power_notify_handle: *mut std::ffi::c_void = std::ptr::null_mut();
        let mut power_unregister: Option<UnregisterPowerSettingNotificationFn> = None;
        if !lifecycle_hwnd.is_null() {
            h_wts = LoadLibraryW(WTSAPI32_DLL.as_ptr());
            if !h_wts.is_null() {
                if let (Some(reg_proc), Some(unreg_proc)) = (
                    GetProcAddress(h_wts, b"WTSRegisterSessionNotification\0".as_ptr()),
                    GetProcAddress(h_wts, b"WTSUnRegisterSessionNotification\0".as_ptr()),
                ) {
                    let register_fn: WtsRegisterSessionNotificationFn =
                        std::mem::transmute(reg_proc as *const std::ffi::c_void);
                    let unregister_fn: WtsUnRegisterSessionNotificationFn =
                        std::mem::transmute(unreg_proc as *const std::ffi::c_void);
                    if register_fn(lifecycle_hwnd, NOTIFY_FOR_THIS_SESSION) != 0 {
                        wts_registered = true;
                        wts_unregister = Some(unregister_fn);
                    }
                }
            }
            let h_user32 = GetModuleHandleW(USER32_DLL.as_ptr());
            if !h_user32.is_null() {
                if let (Some(reg_pow), Some(unreg_pow)) = (
                    GetProcAddress(h_user32, b"RegisterPowerSettingNotification\0".as_ptr()),
                    GetProcAddress(h_user32, b"UnregisterPowerSettingNotification\0".as_ptr()),
                ) {
                    let reg_fn: RegisterPowerSettingNotificationFn =
                        std::mem::transmute(reg_pow as *const std::ffi::c_void);
                    let unreg_fn: UnregisterPowerSettingNotificationFn =
                        std::mem::transmute(unreg_pow as *const std::ffi::c_void);
                    // Win7 SP1/Vista uses GUID_MONITOR_POWER_ON; Win8/10/11 uses
                    // GUID_CONSOLE_DISPLAY_STATE (falling back to GUID_MONITOR_POWER_ON if null).
                    let primary_guid = if crate::win_needs_win7_ulw() {
                        &GUID_MONITOR_POWER_ON
                    } else {
                        &GUID_CONSOLE_DISPLAY_STATE
                    };
                    let mut h_reg = reg_fn(
                        lifecycle_hwnd,
                        primary_guid,
                        DEVICE_NOTIFY_WINDOW_HANDLE,
                    );
                    if h_reg.is_null() && primary_guid == &GUID_CONSOLE_DISPLAY_STATE {
                        h_reg = reg_fn(
                            lifecycle_hwnd,
                            &GUID_MONITOR_POWER_ON,
                            DEVICE_NOTIFY_WINDOW_HANDLE,
                        );
                    }
                    if !h_reg.is_null() {
                        power_notify_handle = h_reg;
                        power_unregister = Some(unreg_fn);
                    }
                }
            }
        }

        let mut raw_input_active = false;
        let reconcile_raw_mouse = |raw_input_active: &mut bool| {
            let paused = HOOKS_PAUSED.load(Ordering::SeqCst);
            let want_passive = PASSIVE_RAW_INPUT_REQUESTED.load(Ordering::SeqCst);
            let want_raw = !paused && want_passive;

            if want_raw {
                if !*raw_input_active && !lifecycle_hwnd.is_null() {
                    if let Some(ref api) = raw_api {
                        if win_raw_input::register_passive_devices(api, lifecycle_hwnd) {
                            *raw_input_active = true;
                            RAW_MOUSE_READY.store(true, Ordering::SeqCst);
                            // Poke WIN_HOOK_TID so WH_MOUSE_LL unhooks ONLY after passive Raw
                            // Input mouse is confirmed active.
                            post_windows_thread_msg(
                                &WIN_HOOK_TID,
                                WM_BUDINGCAT_SET_PASSIVE_RAW_INPUT,
                                1,
                                0,
                            );
                        } else {
                            RAW_MOUSE_READY.store(false, Ordering::SeqCst);
                        }
                    }
                }
            } else {
                let was_active = *raw_input_active;
                if was_active {
                    if let Some(ref api) = raw_api {
                        win_raw_input::unregister_passive_devices(api);
                    }
                    *raw_input_active = false;
                }
                let was_ready = RAW_MOUSE_READY.swap(false, Ordering::SeqCst);
                if was_active || was_ready {
                    // Poke WIN_HOOK_TID so WH_MOUSE_LL re-engages immediately if unpaused.
                    post_windows_thread_msg(&WIN_HOOK_TID, WM_BUDINGCAT_SET_PASSIVE_RAW_INPUT, 0, 0);
                }
            }
        };

        // Honor initial startup state (e.g. if AutoCAD was already foreground at launch).
        reconcile_raw_mouse(&mut raw_input_active);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            if !msg.hwnd.is_null() {
                DispatchMessageW(&msg);
                continue;
            }
            if msg.message == WM_BUDINGCAT_PAUSE_TOGGLE
                || msg.message == WM_BUDINGCAT_SET_PASSIVE_RAW_INPUT
            {
                reconcile_raw_mouse(&mut raw_input_active);
            }
        }

        WIN_RAW_TID.store(0, Ordering::SeqCst);
        if raw_input_active {
            if let Some(ref api) = raw_api {
                win_raw_input::unregister_passive_devices(api);
            }
        }
        RAW_MOUSE_READY.store(false, Ordering::SeqCst);
        if !lifecycle_hwnd.is_null() {
            let _ = KillTimer(lifecycle_hwnd, win_raw_input::TIMER_ID_LIFECYCLE_REHOOK);
            if !power_notify_handle.is_null() {
                if let Some(unreg_pow) = power_unregister {
                    let _ = unreg_pow(power_notify_handle);
                }
            }
            if wts_registered {
                if let Some(unreg) = wts_unregister {
                    let _ = unreg(lifecycle_hwnd);
                }
            }
            let _ = DestroyWindow(lifecycle_hwnd);
        }
        if !h_wts.is_null() {
            let _ = FreeLibrary(h_wts);
        }
        if raw_class_registered {
            let _ = UnregisterClassW(raw_class_name.as_ptr(), hmod);
        }
        win_raw_input::set_thread_api(None);
    }
}

/// Parses `codesign -d -r- <app>` output into a canonical macOS TCC signing identity fingerprint:
/// - Ad-hoc builds: `cdhash:<sorted-hashes>` (changes on every build)
/// - Stable self-signed leaf certificate builds (`scripts/macos-codesign.sh`): `cert:<sha1>`
/// - Apple Developer ID / CA-signed builds: `dr:<normalized-designated-requirement>`
///
/// Tracking all three forms lets startup detect identity transitions (especially upgrading from
/// legacy ad-hoc builds <= v5.1.2 to the fixed certificate builds >= v5.1.3) and auto-purge
/// stale macOS TCC "ghost toggles" once without ever disturbing working or unchanged certs.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_macos_signing_identity(codesign_output: &str) -> Option<String> {
    let req_line = codesign_output
        .lines()
        .find_map(|line| {
            let trimmed = line.trim();
            trimmed
                .split_once("designated =>")
                .map(|(_, rhs)| rhs.trim())
        })
        .unwrap_or(codesign_output.trim());

    if req_line.is_empty() {
        return None;
    }

    let lower = req_line.to_ascii_lowercase();

    // 1. Fixed self-signed certificate leaf hash (e.g. `certificate leaf = H"fca9bb6e..."`)
    if let Some(leaf_idx) = lower.find("certificate leaf") {
        let after_leaf = lower[leaf_idx + "certificate leaf".len()..].trim_start();
        if let Some(after_eq) = after_leaf.strip_prefix('=') {
            let after_eq = after_eq.trim_start();
            if let Some(after_h) = after_eq.strip_prefix("h\"") {
                if let Some(end) = after_h.find('"') {
                    let hex = after_h[..end].trim();
                    if hex.len() >= 16 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
                        return Some(format!("cert:{}", hex));
                    }
                }
            }
        }
    }

    // 2. Apple Developer ID / CA-signed designated requirement
    if lower.contains("anchor apple") || lower.contains("certificate ") {
        let normalized = req_line
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !normalized.is_empty() {
            return Some(format!("dr:{}", normalized));
        }
        return None;
    }

    // 3. Ad-hoc signature pinned to per-binary cdhash(es)
    let mut hashes: Vec<String> = Vec::new();
    let mut rest = req_line;
    while let Some(idx) = rest.find("cdhash H\"") {
        let after = &rest[idx + "cdhash H\"".len()..];
        let Some(end) = after.find('"') else {
            break;
        };
        let hex = after[..end].trim().to_ascii_lowercase();
        if hex.len() >= 16 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
            hashes.push(hex);
        }
        rest = &after[end + 1..];
    }

    if hashes.is_empty() {
        return None;
    }
    hashes.sort();
    hashes.dedup();
    Some(format!("cdhash:{}", hashes.join("|")))
}

/// Decides whether startup should run `tccutil reset` once to purge broken macOS "ghost toggles"
/// left behind after a code-signing identity change (ad-hoc rebuild OR ad-hoc -> certificate migration).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn should_auto_reset_stale_macos_tcc(
    current_sig: Option<&str>,
    prev_recorded_sig: Option<&str>,
    has_existing_settings: bool,
    ax_trusted: bool,
    listen_trusted: bool,
) -> bool {
    let Some(curr) = current_sig.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    // Never disturb already-working permissions
    if ax_trusted && listen_trusted {
        return false;
    }
    match prev_recorded_sig.map(str::trim).filter(|s| !s.is_empty()) {
        // Already checked/reset once for this exact signing identity — never loop!
        Some(prev) if prev == curr => false,
        // Upgraded across different signing identities (e.g. ad-hoc -> fixed cert) -> stale ghost entry!
        Some(_) => true,
        // Upgraded from an older version (<= v5.1.0 / v5.1.3 cert without marker) that already saved settings.json
        None => has_existing_settings,
    }
}

/// Returns ONLY the macOS TCC services that are currently untrusted when an identity transition
/// requires purging stale ghost toggles, ensuring an already-working grant is never wiped.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn stale_macos_tcc_services_to_reset(
    current_sig: Option<&str>,
    prev_recorded_sig: Option<&str>,
    has_existing_settings: bool,
    ax_trusted: bool,
    listen_trusted: bool,
) -> Vec<&'static str> {
    if !should_auto_reset_stale_macos_tcc(
        current_sig,
        prev_recorded_sig,
        has_existing_settings,
        ax_trusted,
        listen_trusted,
    ) {
        return Vec::new();
    }
    let mut services = Vec::with_capacity(2);
    if !ax_trusted {
        services.push("Accessibility");
    }
    if !listen_trusted {
        services.push("ListenEvent");
    }
    services
}

/// Extracts `kCGSSessionSecureInputPID = <pid>` from `ioreg -l -w 0` output when another macOS
/// app has enabled Secure Keyboard Input (which silently blocks global keyboard capture).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_macos_secure_input_pid(ioreg_output: &str) -> Option<u32> {
    for line in ioreg_output.lines() {
        let Some((_, rhs)) = line.split_once("kCGSSessionSecureInputPID") else {
            continue;
        };
        let digits: String = rhs
            .chars()
            .skip_while(|c| !c.is_ascii_digit())
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if let Ok(pid) = digits.parse::<u32>() {
            if pid > 0 {
                return Some(pid);
            }
        }
    }
    None
}

/// Apple IOKit `kIOReturnExclusiveAccess` (`iokit_common_err(0x2c5)` = `0xe00002c5`).
/// Returned by `IOHIDManagerOpen` when another process (such as Karabiner-Elements) holds an
/// exclusive seize on one matched physical keyboard while non-seized devices still opened cleanly.
#[cfg(any(target_os = "macos", test))]
pub(crate) const MACOS_IO_RETURN_EXCLUSIVE_ACCESS: i32 = 0xe000_02c5_u32 as i32;

/// Outcome of calling `IOHIDManagerOpen(mgr, kIOHIDOptionsTypeNone)` on macOS (#212).
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HidManagerOpenDisposition {
    /// All matched devices opened cleanly (`kIOReturnSuccess`).
    Opened,
    /// At least one physical device is exclusively seized by another driver (e.g. Karabiner-Elements),
    /// while Apple's `IOHIDManager` still marked the manager open for all non-seized devices
    /// (such as Karabiner's VirtualHIDKeyboard and built-in keyboards). Keep the manager alive
    /// instead of tearing it down and retrying in a loop.
    PartialExclusiveAccess,
    /// Manager failed to open; caller must still call `IOHIDManagerClose` to release any partially
    /// opened `IOHIDLibUserClient` handles and back off before retrying.
    Failed,
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn classify_hid_manager_open_result(ret: i32) -> HidManagerOpenDisposition {
    match ret {
        0 => HidManagerOpenDisposition::Opened,
        MACOS_IO_RETURN_EXCLUSIVE_ACCESS => HidManagerOpenDisposition::PartialExclusiveAccess,
        _ => HidManagerOpenDisposition::Failed,
    }
}

/// Capped exponential backoff (seconds) after consecutive macOS `IOHIDManagerOpen` failures or
/// immediate run-loop exits so BudingCat never hammers `IOServiceOpen` every 2s (#212).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn hid_open_retry_backoff_secs(consecutive_failures: u32) -> u64 {
    match consecutive_failures {
        0 | 1 => 2,
        2 => 4,
        3 => 8,
        4 => 16,
        5 => 30,
        _ => 60,
    }
}

/// Explicit opt-out (`BUDINGCAT_MACOS_DISABLE_HID=1|true|yes|on`) to disable the macOS `IOHIDManager`
/// keyboard channel while keeping `CGEventTap` + `AppKit NSEvent` system keyboard/mouse tracking (#212).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn is_macos_hid_keyboard_disabled_env(val: Option<&str>) -> bool {
    val.map(|raw| {
        matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
    .unwrap_or(false)
}

#[cfg(target_os = "macos")]
pub mod macos_hook {
    use super::{
        classify_hid_manager_open_result, hid_open_retry_backoff_secs, hid_usage_to_vk,
        is_macos_hid_keyboard_disabled_env, parse_macos_secure_input_pid,
        parse_macos_signing_identity, stale_macos_tcc_services_to_reset,
        HidManagerOpenDisposition, KeySource, RawHookMsg, HOOK_TX, KEY_EVENTS_RECEIVED,
    };
    use crate::mac_keycodes::{keyboard_action_vk, macos_keycode_to_vk, modifier_down};
    use crate::mac_modifier_mapping::{is_remappable_modifier, ModifierPresses};
    use block2::{Block, RcBlock};
    use objc2_app_kit::{
        NSEvent, NSEventMask, NSEventType, NSWorkspace, NSWorkspaceDidWakeNotification,
        NSWorkspaceScreensDidWakeNotification, NSWorkspaceSessionDidBecomeActiveNotification,
    };
    use objc2_foundation::NSNotification;
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU64, Ordering};
    use std::sync::{Once, OnceLock};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    use tauri::AppHandle;

    type CGEventTapProxy = *mut c_void;
    type CGEventRef = *mut c_void;
    type CFMachPortRef = *mut c_void;
    type CFRunLoopSourceRef = *mut c_void;
    type CFRunLoopTimerRef = *mut c_void;
    type CFRunLoopRef = *mut c_void;
    type CFStringRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFBooleanRef = *const c_void;
    type CGEventType = u32;
    type CGEventMask = u64;
    type CGDirectDisplayID = u32;

    type IOHIDManagerRef = *mut c_void;
    type IOHIDDeviceRef = *mut c_void;
    type IOHIDValueRef = *mut c_void;
    type IOHIDElementRef = *mut c_void;
    type IOReturn = i32;
    type IOOptionBits = u32;

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
    const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
    const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
    const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
    const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
    const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
    const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
    const K_CG_EVENT_KEY_DOWN: u32 = 10;
    const K_CG_EVENT_KEY_UP: u32 = 11;
    const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
    const K_CG_EVENT_SCROLL_WHEEL: u32 = 22;
    const K_CG_EVENT_OTHER_MOUSE_DOWN: u32 = 25;
    const K_CG_EVENT_OTHER_MOUSE_UP: u32 = 26;
    const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFFFFFE;
    const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFFFFFF;
    const K_CF_RUN_LOOP_RUN_FINISHED: i32 = 1;

    const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
    const K_CG_SCROLL_WHEEL_EVENT_DELTA_AXIS_1: u32 = 11;

    const K_CG_HID_EVENT_TAP: u32 = 0;
    const K_CG_SESSION_EVENT_TAP: u32 = 1;
    const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
    const K_CG_EVENT_TAP_OPTION_DEFAULT: u32 = 0;
    const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x08000100;
    const K_CF_NUMBER_SINT32_TYPE: isize = 3;

    const K_IO_HID_OPTIONS_TYPE_NONE: IOOptionBits = 0;
    const K_HID_PAGE_GENERIC_DESKTOP: i32 = 0x01;
    const K_HID_USAGE_GD_KEYBOARD: i32 = 0x06;
    const K_HID_USAGE_GD_KEYPAD: i32 = 0x07;
    const K_HID_PAGE_KEYBOARD_OR_KEYPAD: u32 = 0x07;

    // CGEventFlags modifier masks
    const FLAG_CONTROL: u64 = 0x00040000;
    const FLAG_OPTION: u64 = 0x00080000;

    type CGEventTapCallBack = extern "C" fn(
        proxy: CGEventTapProxy,
        event_type: CGEventType,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef;

    type CFRunLoopTimerCallBack = extern "C" fn(timer: CFRunLoopTimerRef, info: *mut c_void);

    type IOHIDValueCallback = extern "C" fn(
        context: *mut c_void,
        result: IOReturn,
        sender: *mut c_void,
        value: IOHIDValueRef,
    );

    type IOHIDDeviceCallback = extern "C" fn(
        context: *mut c_void,
        result: IOReturn,
        sender: *mut c_void,
        device: IOHIDDeviceRef,
    );

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn IsSecureEventInputEnabled() -> u8;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightListenEventAccess() -> bool;
        fn CGRequestListenEventAccess() -> bool;
        fn CGEventSourceFlagsState(state_id: i32) -> u64;
        fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
        fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events_of_interest: CGEventMask,
            callback: CGEventTapCallBack,
            user_info: *mut c_void,
        ) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGEventTapIsEnabled(tap: CFMachPortRef) -> bool;
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
        fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
        fn CGEventGetFlags(event: CGEventRef) -> u64;
        fn CGMainDisplayID() -> CGDirectDisplayID;
        fn CGDisplayBounds(display: CGDirectDisplayID) -> CGRect;
        fn CGEventCreate(source: *const c_void) -> CGEventRef;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFRunLoopCommonModes: CFStringRef;
        static kCFRunLoopDefaultMode: CFStringRef;
        static kCFBooleanTrue: CFBooleanRef;
        static kCFTypeDictionaryKeyCallBacks: u8;
        static kCFTypeDictionaryValueCallBacks: u8;
        static kCFTypeArrayCallBacks: u8;

        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_representation: u8,
        ) -> CFStringRef;
        fn CFNumberCreate(
            allocator: CFAllocatorRef,
            the_type: isize,
            value_ptr: *const c_void,
        ) -> *const c_void;
        fn CFArrayCreate(
            allocator: CFAllocatorRef,
            values: *const *const c_void,
            num_values: isize,
            call_backs: *const c_void,
        ) -> CFArrayRef;
        fn CFDictionaryCreate(
            allocator: CFAllocatorRef,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFDictionaryRef;
        fn CFMachPortCreateRunLoopSource(
            allocator: CFAllocatorRef,
            port: CFMachPortRef,
            order: isize,
        ) -> CFRunLoopSourceRef;
        fn CFMachPortInvalidate(port: CFMachPortRef);
        fn CFRunLoopGetCurrent() -> CFRunLoopRef;
        fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
        fn CFRunLoopRemoveSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
        fn CFRunLoopRun();
        fn CFRunLoopRunInMode(mode: CFStringRef, seconds: f64, return_after_source: u8) -> i32;
        fn CFRunLoopStop(rl: CFRunLoopRef);
        fn CFRunLoopPerformBlock(rl: CFRunLoopRef, mode: CFStringRef, block: &Block<dyn Fn()>);
        fn CFRunLoopWakeUp(rl: CFRunLoopRef);
        fn CFAbsoluteTimeGetCurrent() -> f64;
        fn CFRunLoopTimerCreate(
            allocator: CFAllocatorRef,
            fire_date: f64,
            interval: f64,
            flags: usize,
            order: isize,
            callout: CFRunLoopTimerCallBack,
            context: *mut c_void,
        ) -> CFRunLoopTimerRef;
        fn CFRunLoopAddTimer(rl: CFRunLoopRef, timer: CFRunLoopTimerRef, mode: CFStringRef);
        fn CFRunLoopTimerInvalidate(timer: CFRunLoopTimerRef);
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOHIDManagerCreate(allocator: CFAllocatorRef, options: IOOptionBits) -> IOHIDManagerRef;
        fn IOHIDManagerSetDeviceMatchingMultiple(manager: IOHIDManagerRef, multiple: CFArrayRef);
        fn IOHIDManagerRegisterInputValueCallback(
            manager: IOHIDManagerRef,
            callback: Option<IOHIDValueCallback>,
            context: *mut c_void,
        );
        fn IOHIDManagerRegisterDeviceMatchingCallback(
            manager: IOHIDManagerRef,
            callback: Option<IOHIDDeviceCallback>,
            context: *mut c_void,
        );
        fn IOHIDManagerRegisterDeviceRemovalCallback(
            manager: IOHIDManagerRef,
            callback: Option<IOHIDDeviceCallback>,
            context: *mut c_void,
        );
        fn IOHIDManagerScheduleWithRunLoop(
            manager: IOHIDManagerRef,
            run_loop: CFRunLoopRef,
            run_loop_mode: CFStringRef,
        );
        fn IOHIDManagerUnscheduleFromRunLoop(
            manager: IOHIDManagerRef,
            run_loop: CFRunLoopRef,
            run_loop_mode: CFStringRef,
        );
        fn IOHIDManagerOpen(manager: IOHIDManagerRef, options: IOOptionBits) -> IOReturn;
        fn IOHIDManagerClose(manager: IOHIDManagerRef, options: IOOptionBits) -> IOReturn;
        fn IOHIDValueGetElement(value: IOHIDValueRef) -> IOHIDElementRef;
        fn IOHIDValueGetLength(value: IOHIDValueRef) -> isize;
        fn IOHIDValueGetIntegerValue(value: IOHIDValueRef) -> isize;
        fn IOHIDElementGetUsagePage(element: IOHIDElementRef) -> u32;
        fn IOHIDElementGetUsage(element: IOHIDElementRef) -> u32;
        fn IOHIDElementGetDevice(element: IOHIDElementRef) -> IOHIDDeviceRef;
        fn IOHIDDeviceGetService(device: IOHIDDeviceRef) -> u32;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
    }

    static MAC_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static HOOK_RUN_LOOP: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static TAP_PORT: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static TAP_ACTIVE: AtomicBool = AtomicBool::new(false);
    static TAP_HAS_KEYBOARD: AtomicBool = AtomicBool::new(false);
    static HID_ACTIVE: AtomicBool = AtomicBool::new(false);
    static APPKIT_MONITOR_ACTIVE: AtomicBool = AtomicBool::new(false);
    static TAP_KEY_EVENTS: AtomicU64 = AtomicU64::new(0);
    static HID_KEY_EVENTS: AtomicU64 = AtomicU64::new(0);
    static APPKIT_KEY_EVENTS: AtomicU64 = AtomicU64::new(0);
    static HID_DEVICE_COUNT: AtomicU64 = AtomicU64::new(0);
    static SNAPSHOT_AX: AtomicBool = AtomicBool::new(false);
    static SNAPSHOT_LISTEN: AtomicBool = AtomicBool::new(false);
    static RECONNECT_REQUESTED: AtomicBool = AtomicBool::new(false);
    static HID_RECONNECT_REQUESTED: AtomicBool = AtomicBool::new(false);
    static LAST_TICK_WALL_MS: AtomicU64 = AtomicU64::new(0);
    static MAC_WAKE_GEN: AtomicU64 = AtomicU64::new(0);
    static LAST_SEEN_TAP_KEYS: AtomicU64 = AtomicU64::new(0);
    static LAST_SEEN_HID_KEYS: AtomicU64 = AtomicU64::new(0);
    static LAST_SEEN_APPKIT_KEYS: AtomicU64 = AtomicU64::new(0);
    static LAST_STALL_RECONNECT_MS: AtomicU64 = AtomicU64::new(0);

    pub(super) fn wake_gen() -> u64 {
        MAC_WAKE_GEN.load(Ordering::Acquire)
    }

    pub(super) fn is_secure_event_input_enabled() -> bool {
        unsafe { IsSecureEventInputEnabled() != 0 }
    }

    /// Channel 3 (#63): Passive AppKit `NSEvent` global keyboard monitor backed purely by
    /// Accessibility (`AXIsProcessTrusted`), rescuing keyboard capture on macOS 15/26 when
    /// `ListenEvent` TCC lags behind or external Bluetooth keyboards bypass `IOHIDManager`.
    fn ensure_appkit_keyboard_monitor() {
        if !unsafe { AXIsProcessTrusted() } {
            return;
        }
        if APPKIT_MONITOR_ACTIVE.swap(true, Ordering::AcqRel) {
            return;
        }
        let Some(app) = MAC_APP_HANDLE.get() else {
            APPKIT_MONITOR_ACTIVE.store(false, Ordering::Release);
            return;
        };
        let queued = app.run_on_main_thread(|| {
            let mask = NSEventMask::KeyDown | NSEventMask::KeyUp | NSEventMask::FlagsChanged;
            let handler = RcBlock::new(|ev: NonNull<NSEvent>| {
                let ev_ref = unsafe { ev.as_ref() };
                let kc = ev_ref.keyCode();
                let Some(vk) = macos_keycode_to_vk(kc) else {
                    return;
                };
                let Some(tx) = HOOK_TX.get() else {
                    return;
                };
                match ev_ref.r#type() {
                    NSEventType::KeyDown => {
                        APPKIT_KEY_EVENTS.fetch_add(1, Ordering::Relaxed);
                        let _ = tx.try_send(RawHookMsg::KeyDown {
                            vk,
                            scan: kc as u32,
                            source: KeySource::AppKit,
                        });
                    }
                    NSEventType::KeyUp => {
                        let _ = tx.try_send(RawHookMsg::KeyUp {
                            vk,
                            scan: kc as u32,
                            source: KeySource::AppKit,
                        });
                    }
                    NSEventType::FlagsChanged => {
                        let flags = ev_ref.modifierFlags().0 as u64;
                        let Some(is_down) = modifier_down(kc, flags) else {
                            return;
                        };
                        if is_down {
                            APPKIT_KEY_EVENTS.fetch_add(1, Ordering::Relaxed);
                            let _ = tx.try_send(RawHookMsg::KeyDown {
                                vk,
                                scan: kc as u32,
                                source: KeySource::AppKit,
                            });
                        } else {
                            let _ = tx.try_send(RawHookMsg::KeyUp {
                                vk,
                                scan: kc as u32,
                                source: KeySource::AppKit,
                            });
                        }
                    }
                    _ => {}
                }
            });
            if let Some(monitor) =
                NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &handler)
            {
                std::mem::forget(monitor);
            } else {
                APPKIT_MONITOR_ACTIVE.store(false, Ordering::Release);
            }
        });
        if queued.is_err() {
            APPKIT_MONITOR_ACTIVE.store(false, Ordering::Release);
        }
    }

    pub(super) fn start_input_listeners(app: AppHandle) {
        let _ = MAC_APP_HANDLE.set(app);
        install_wake_observers();
        ensure_appkit_keyboard_monitor();
        spawn_input_workers(run_event_tap_loop, run_hid_loop);
    }

    fn spawn_input_workers(
        event_tap: impl FnOnce() + Send + 'static,
        hid: impl FnOnce() + Send + 'static,
    ) -> (JoinHandle<()>, JoinHandle<()>) {
        // IOHIDManagerOpen/Close can block in a device driver. Keep that work off
        // the run loop that delivers CGEventTap keyboard and mouse events.
        (thread::spawn(event_tap), thread::spawn(hid))
    }

    fn install_wake_observers() {
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        let observer = RcBlock::new(|_: NonNull<NSNotification>| request_reconnect());
        // NSWorkspace retains these capture-free callbacks for the lifetime of the app.
        unsafe {
            for name in [
                NSWorkspaceDidWakeNotification,
                NSWorkspaceScreensDidWakeNotification,
                NSWorkspaceSessionDidBecomeActiveNotification,
            ] {
                center.addObserverForName_object_queue_usingBlock(
                    Some(name),
                    None,
                    None,
                    &observer,
                );
            }
        }
    }

    fn request_reconnect() {
        MAC_WAKE_GEN.fetch_add(1, Ordering::Release);
        HID_RECONNECT_REQUESTED.store(true, Ordering::Release);
        if RECONNECT_REQUESTED.swap(true, Ordering::AcqRel) {
            return;
        }
        let rl = HOOK_RUN_LOOP.load(Ordering::Acquire);
        if !rl.is_null() {
            let stop = RcBlock::new(|| unsafe {
                if RECONNECT_REQUESTED.swap(false, Ordering::AcqRel) {
                    CFRunLoopStop(CFRunLoopGetCurrent());
                }
            });
            // The worker owns this run loop for the lifetime of the app. Schedule cleanup
            // on that same thread and wake it even when the watchdog has not fired.
            unsafe {
                CFRunLoopPerformBlock(rl, kCFRunLoopDefaultMode, &stop);
                CFRunLoopWakeUp(rl);
            }
        }
    }

    #[derive(Debug, Clone)]
    pub struct MacInputStatus {
        pub accessibility: bool,
        pub input_monitoring: bool,
        pub tap_active: bool,
        pub tap_has_keyboard: bool,
        pub hid_active: bool,
        pub hid_device_count: u64,
        pub appkit_active: bool,
        pub secure_input_enabled: bool,
        pub tap_key_events: u64,
        pub hid_key_events: u64,
        pub appkit_key_events: u64,
        pub key_events_received: u64,
    }

    fn wall_clock_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn detect_secure_input_owner() -> Option<String> {
        let out = std::process::Command::new("/usr/sbin/ioreg")
            .args(["-l", "-w", "0"])
            .output()
            .ok()?;
        let pid = parse_macos_secure_input_pid(&String::from_utf8_lossy(&out.stdout))?;
        let proc_name = std::process::Command::new("/bin/ps")
            .args(["-p", &pid.to_string(), "-o", "comm="])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty());
        Some(match proc_name {
            Some(name) => format!("{} (PID {})", name, pid),
            None => format!("PID {}", pid),
        })
    }

    pub fn get_macos_input_status() -> MacInputStatus {
        MacInputStatus {
            accessibility: unsafe { AXIsProcessTrusted() },
            input_monitoring: unsafe { CGPreflightListenEventAccess() },
            tap_active: TAP_ACTIVE.load(Ordering::Acquire),
            tap_has_keyboard: TAP_HAS_KEYBOARD.load(Ordering::Acquire),
            hid_active: HID_ACTIVE.load(Ordering::Acquire),
            hid_device_count: HID_DEVICE_COUNT.load(Ordering::Acquire),
            appkit_active: APPKIT_MONITOR_ACTIVE.load(Ordering::Acquire),
            secure_input_enabled: unsafe { IsSecureEventInputEnabled() != 0 },
            tap_key_events: TAP_KEY_EVENTS.load(Ordering::Relaxed),
            hid_key_events: HID_KEY_EVENTS.load(Ordering::Relaxed),
            appkit_key_events: APPKIT_KEY_EVENTS.load(Ordering::Relaxed),
            key_events_received: KEY_EVENTS_RECEIVED.load(Ordering::Relaxed),
        }
    }

    pub fn trigger_macos_reconnect() {
        unsafe {
            if !CGPreflightListenEventAccess() {
                let _ = CGRequestListenEventAccess();
            }
        }
        ensure_appkit_keyboard_monitor();
        request_reconnect();
    }

    pub fn open_macos_privacy_pane(pane: &str) {
        let url = match pane {
            "input_monitoring" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"
            }
            _ => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        };
        let _ = std::process::Command::new("open").arg(url).spawn();
    }

    pub fn show_macos_diagnostics_dialog() {
        std::thread::spawn(|| {
            let st = get_macos_input_status();
            let ax_txt = if st.accessibility {
                "已授权"
            } else {
                "未生效"
            };
            let listen_txt = if st.input_monitoring {
                "已授权"
            } else {
                "未生效"
            };
            let tap_txt = if st.tap_active && st.tap_has_keyboard {
                format!("运行中（已收 {} 次按键）", st.tap_key_events)
            } else if st.tap_active {
                "仅鼠标（缺少键盘权限）".to_string()
            } else {
                "未运行".to_string()
            };
            let hid_txt = if st.hid_active {
                format!(
                    "运行中（已识别 {} 台键盘，已收 {} 次按键）",
                    st.hid_device_count, st.hid_key_events
                )
            } else {
                "未运行（需输入监控权限）".to_string()
            };
            let appkit_txt = if st.appkit_active {
                format!("运行中（已收 {} 次按键）", st.appkit_key_events)
            } else {
                "未运行（需辅助功能权限）".to_string()
            };
            let secure_txt = if st.secure_input_enabled {
                match detect_secure_input_owner() {
                    Some(owner) => format!("已锁定（被 {} 占用）", owner),
                    None => "已锁定（其他应用开启了安全键盘输入）".to_string(),
                }
            } else {
                "未锁定（正常）".to_string()
            };
            let tip = if !st.accessibility || !st.input_monitoring {
                "若系统设置里开关亮着但这里显示「未生效」，说明更新版本后系统权限缓存过期：请在布丁菜单的「系统」页选择「重置旧权限并重新授权」，或在系统设置中移除旧的 BudingCat 条目并重新添加当前应用。授权后退出并重新打开布丁。"
            } else if st.secure_input_enabled {
                "检测到系统当前处于「安全键盘输入」锁定状态，macOS 会临时拦截所有全局键盘监听（常见于终端菜单开启了「安全键盘输入」、密码管理器或网银控件）。关闭对应应用或取消勾选后即可立即恢复。"
            } else if st.key_events_received == 0 {
                "权限均已生效！请先随便敲几下键盘测试；若刚刚才打开权限或使用外置蓝牙键盘/Karabiner 仍无响应，请先完全退出 BudingCat（托盘「退出」）再重新打开，以刷新 macOS 15/26 进程级输入监控令牌。"
            } else {
                "键盘监听工作正常！"
            };

            let msg = format!(
                "辅助功能权限：{}\n输入监控权限：{}\nCGEventTap 通道：{}\nIOHIDManager 通道：{}\nAppKit 备用通道：{}\n安全键盘输入状态：{}\n累计全局按键：{} 次\n\n{}",
                ax_txt,
                listen_txt,
                tap_txt,
                hid_txt,
                appkit_txt,
                secure_txt,
                st.key_events_received,
                tip
            );
            let escaped = msg
                .replace('\\', "\\\\")
                .replace('"', "\\\"")
                .replace('\n', "\\n");
            let script = format!(
                "display dialog \"{}\" with title \"BudingCat 键盘监听诊断\" buttons {{\"确定\"}} default button \"确定\"",
                escaped
            );
            let _ = std::process::Command::new("osascript")
                .args(["-e", &script])
                .spawn();
        });
    }

    pub fn main_display_size() -> (f64, f64) {
        unsafe {
            let bounds = CGDisplayBounds(CGMainDisplayID());
            (bounds.size.width.max(1.0), bounds.size.height.max(1.0))
        }
    }

    pub fn cursor_pos_points() -> Option<(f64, f64)> {
        objc2::rc::autoreleasepool(|_| unsafe {
            let ev = CGEventCreate(std::ptr::null());
            if ev.is_null() {
                return None;
            }
            let pt = CGEventGetLocation(ev);
            CFRelease(ev as *const c_void);
            Some((pt.x, pt.y))
        })
    }

    const MACOS_BUNDLE_ID: &str = "com.budingcat.desktop";

    fn current_macos_app_bundle() -> Option<std::path::PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let mut cur = exe.as_path();
        while let Some(parent) = cur.parent() {
            if parent.extension().and_then(|s| s.to_str()) == Some("app") {
                return Some(parent.to_path_buf());
            }
            cur = parent;
        }
        None
    }

    fn read_current_signing_identity() -> Option<String> {
        let bundle = current_macos_app_bundle()?;
        let out = std::process::Command::new("/usr/bin/codesign")
            .args(["-d", "-r-", bundle.to_str()?])
            .output()
            .ok()?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        parse_macos_signing_identity(&combined)
    }

    fn run_tccutil_reset_services(services: &[&str]) {
        if services.is_empty() {
            return;
        }
        for service in services {
            let _ = std::process::Command::new("/usr/bin/tccutil")
                .args(["reset", service, MACOS_BUNDLE_ID])
                .status();
        }
        std::thread::sleep(Duration::from_millis(200));
    }

    fn run_tccutil_reset_all() {
        run_tccutil_reset_services(&["Accessibility", "ListenEvent"]);
    }

    /// Automatically purges stale broken TCC "ghost toggles" once after a signing identity change
    /// (covers ad-hoc rebuilds AND migrating from legacy ad-hoc <= v5.1.2 to fixed certificate >= v5.1.3).
    /// Only resets the specific service(s) that are currently untrusted so working grants are never wiped.
    fn cleanup_stale_tcc_on_signature_change() {
        let curr_sig = read_current_signing_identity();
        let Some(ref sig_str) = curr_sig else {
            return;
        };

        // Keep legacy filename `macos-adhoc-sig.txt` for seamless upgrade detection from <= v5.1.2
        let marker_path = crate::config::app_data_dir().join("macos-adhoc-sig.txt");
        let prev_sig = std::fs::read_to_string(&marker_path).ok();
        let has_existing_settings = crate::config::config_path().is_file();
        let (ax_trusted, listen_trusted) =
            unsafe { (AXIsProcessTrusted(), CGPreflightListenEventAccess()) };

        let to_reset = stale_macos_tcc_services_to_reset(
            Some(sig_str.as_str()),
            prev_sig.as_deref(),
            has_existing_settings,
            ax_trusted,
            listen_trusted,
        );
        if !to_reset.is_empty() {
            run_tccutil_reset_services(&to_reset);
        }

        if prev_sig.as_deref().map(str::trim) != Some(sig_str.as_str()) {
            if let Some(parent) = marker_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(&marker_path, sig_str);
        }
    }

    /// Manual 1-click tray escape hatch: purges stale TCC entries and triggers fresh OS prompts.
    pub fn reset_and_request_macos_permissions() {
        std::thread::spawn(|| {
            run_tccutil_reset_all();
            request_permissions_once();
            open_macos_privacy_pane("accessibility");
            request_reconnect();
        });
    }

    fn initialize_input_permissions() {
        static INITIALIZED: Once = Once::new();
        INITIALIZED.call_once(|| {
            // Use existing grants. The tray still offers explicit permission repair.
            if unsafe { AXIsProcessTrusted() && CGPreflightListenEventAccess() } {
                cleanup_stale_tcc_on_signature_change();
            }
        });
    }

    fn request_permissions_once() {
        unsafe {
            if !AXIsProcessTrusted() {
                let keys = [kAXTrustedCheckOptionPrompt as *const c_void];
                let vals = [kCFBooleanTrue as *const c_void];
                let opts = CFDictionaryCreate(
                    std::ptr::null(),
                    keys.as_ptr(),
                    vals.as_ptr(),
                    1,
                    std::ptr::null(),
                    std::ptr::null(),
                );
                let _ = AXIsProcessTrustedWithOptions(opts);
                if !opts.is_null() {
                    CFRelease(opts as *const c_void);
                }
            }
            if !CGPreflightListenEventAccess() {
                let _ = CGRequestListenEventAccess();
            }
        }
    }

    extern "C" fn tap_callback(
        _proxy: CGEventTapProxy,
        event_type: CGEventType,
        event: CGEventRef,
        _user_info: *mut c_void,
    ) -> CGEventRef {
        if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
            || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
        {
            let tap = TAP_PORT.load(Ordering::Acquire);
            if !tap.is_null() {
                unsafe { CGEventTapEnable(tap, true) };
            }
            return event;
        }

        if let Some(tx) = HOOK_TX.get() {
            unsafe {
                match event_type {
                    K_CG_EVENT_KEY_DOWN => {
                        let kc =
                            CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE) as u16;
                        if let Some(vk) = macos_keycode_to_vk(kc) {
                            TAP_KEY_EVENTS.fetch_add(1, Ordering::Relaxed);
                            let _ = tx.try_send(RawHookMsg::KeyDown {
                                vk,
                                scan: kc as u32,
                                source: KeySource::Primary,
                            });
                        }
                    }
                    K_CG_EVENT_KEY_UP => {
                        let kc =
                            CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE) as u16;
                        if let Some(vk) = macos_keycode_to_vk(kc) {
                            let _ = tx.try_send(RawHookMsg::KeyUp {
                                vk,
                                scan: kc as u32,
                                source: KeySource::Primary,
                            });
                        }
                    }
                    K_CG_EVENT_FLAGS_CHANGED => {
                        let kc =
                            CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE) as u16;
                        let flags = CGEventGetFlags(event);
                        let Some(is_down) = modifier_down(kc, flags) else {
                            return event;
                        };
                        if let Some(vk) = macos_keycode_to_vk(kc) {
                            if is_down {
                                TAP_KEY_EVENTS.fetch_add(1, Ordering::Relaxed);
                                let _ = tx.try_send(RawHookMsg::KeyDown {
                                    vk,
                                    scan: kc as u32,
                                    source: KeySource::Primary,
                                });
                            } else {
                                let _ = tx.try_send(RawHookMsg::KeyUp {
                                    vk,
                                    scan: kc as u32,
                                    source: KeySource::Primary,
                                });
                            }
                        }
                    }
                    K_CG_EVENT_MOUSE_MOVED
                    | K_CG_EVENT_LEFT_MOUSE_DRAGGED
                    | K_CG_EVENT_RIGHT_MOUSE_DRAGGED => {
                        // kCGMouseEventSubtype (3): 1 = TabletPoint, 2 = TabletProximity
                        let subtype = CGEventGetIntegerValueField(event, 3);
                        if subtype == 1 || subtype == 2 {
                            crate::input_hook::record_pen_input();
                        } else {
                            crate::input_hook::record_regular_mouse_input();
                        }
                        let pt = CGEventGetLocation(event);
                        let _ = tx.try_send(RawHookMsg::MouseMove {
                            x: pt.x.round() as i32,
                            y: pt.y.round() as i32,
                        });
                    }
                    K_CG_EVENT_LEFT_MOUSE_DOWN => {
                        let subtype = CGEventGetIntegerValueField(event, 3);
                        if subtype == 1 || subtype == 2 {
                            crate::input_hook::record_pen_input();
                        } else {
                            crate::input_hook::record_regular_mouse_input();
                        }
                        let _ = tx.try_send(RawHookMsg::MouseDown("left"));
                    }
                    K_CG_EVENT_LEFT_MOUSE_UP => {
                        let _ = tx.try_send(RawHookMsg::MouseUp("left"));
                    }
                    K_CG_EVENT_RIGHT_MOUSE_DOWN => {
                        let _ = tx.try_send(RawHookMsg::MouseDown("right"));
                    }
                    K_CG_EVENT_RIGHT_MOUSE_UP => {
                        let _ = tx.try_send(RawHookMsg::MouseUp("right"));
                    }
                    K_CG_EVENT_OTHER_MOUSE_DOWN => {
                        let _ = tx.try_send(RawHookMsg::MouseDown("middle"));
                    }
                    K_CG_EVENT_OTHER_MOUSE_UP => {
                        let _ = tx.try_send(RawHookMsg::MouseUp("middle"));
                    }
                    K_CG_EVENT_SCROLL_WHEEL => {
                        let delta = CGEventGetIntegerValueField(
                            event,
                            K_CG_SCROLL_WHEEL_EVENT_DELTA_AXIS_1,
                        ) as i16;
                        let _ = tx.try_send(RawHookMsg::MouseWheel(delta));
                    }
                    _ => {}
                }
            }
        }
        event
    }

    extern "C" fn hid_device_matched_callback(
        _context: *mut c_void,
        _result: IOReturn,
        _sender: *mut c_void,
        _device: IOHIDDeviceRef,
    ) {
        HID_DEVICE_COUNT.fetch_add(1, Ordering::AcqRel);
    }

    extern "C" {
        fn budingcat_mapped_modifier_usage(service: u32, usage: u32) -> u32;
    }

    thread_local! {
        static MODIFIER_PRESSES: RefCell<ModifierPresses> = RefCell::default();
    }

    extern "C" fn hid_device_removed_callback(
        _context: *mut c_void,
        _result: IOReturn,
        _sender: *mut c_void,
        device: IOHIDDeviceRef,
    ) {
        if !device.is_null() {
            let service = unsafe { IOHIDDeviceGetService(device) };
            MODIFIER_PRESSES.with(|keys| keys.borrow_mut().remove_device(service));
        }
        let _ = HID_DEVICE_COUNT.fetch_update(Ordering::AcqRel, Ordering::Acquire, |cur| {
            Some(cur.saturating_sub(1))
        });
    }

    extern "C" fn hid_input_callback(
        _context: *mut c_void,
        _result: IOReturn,
        _sender: *mut c_void,
        value: IOHIDValueRef,
    ) {
        if value.is_null() {
            return;
        }
        unsafe {
            // Apple IOKit requirement: never call IOHIDValueGetIntegerValue on multi-byte NKRO /
            // vendor HID reports (> sizeof(CFIndex)), which external Bluetooth MK keyboards emit!
            let len = IOHIDValueGetLength(value);
            if len <= 0 || len > 8 {
                return;
            }
            let elem = IOHIDValueGetElement(value);
            if elem.is_null() {
                return;
            }
            let page = IOHIDElementGetUsagePage(elem);
            let usage = IOHIDElementGetUsage(elem);
            let pressed = IOHIDValueGetIntegerValue(value) != 0;
            let mapped = if page == K_HID_PAGE_KEYBOARD_OR_KEYPAD {
                let logical_usage = if is_remappable_modifier(usage) {
                    let device = IOHIDElementGetDevice(elem);
                    if device.is_null() {
                        usage
                    } else {
                        let service = IOHIDDeviceGetService(device);
                        if service == 0 {
                            usage
                        } else {
                            MODIFIER_PRESSES.with(|keys| {
                                keys.borrow_mut().resolve(service, usage, pressed, || {
                                    budingcat_mapped_modifier_usage(service, usage)
                                })
                            })
                        }
                    }
                } else {
                    usage
                };
                hid_usage_to_vk(logical_usage)
            } else {
                keyboard_action_vk(page, usage)
            };
            let Some(vk) = mapped else {
                return;
            };
            if let Some(tx) = HOOK_TX.get() {
                if pressed {
                    HID_KEY_EVENTS.fetch_add(1, Ordering::Relaxed);
                    let _ = tx.try_send(RawHookMsg::KeyDown {
                        vk,
                        scan: usage,
                        source: KeySource::Hid,
                    });
                } else {
                    let _ = tx.try_send(RawHookMsg::KeyUp {
                        vk,
                        scan: usage,
                        source: KeySource::Hid,
                    });
                }
            }
        }
    }

    unsafe fn cf_string_from_str(s: &str) -> CFStringRef {
        CFStringCreateWithBytes(
            std::ptr::null(),
            s.as_ptr(),
            s.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
            0,
        )
    }

    unsafe fn make_hid_matching_dict(
        page_key: &str,
        usage_key: &str,
        usage_page: i32,
        usage: i32,
    ) -> CFDictionaryRef {
        let k_page = cf_string_from_str(page_key);
        let k_usage = cf_string_from_str(usage_key);
        let v_page = CFNumberCreate(
            std::ptr::null(),
            K_CF_NUMBER_SINT32_TYPE,
            &usage_page as *const i32 as *const c_void,
        );
        let v_usage = CFNumberCreate(
            std::ptr::null(),
            K_CF_NUMBER_SINT32_TYPE,
            &usage as *const i32 as *const c_void,
        );
        let keys = [k_page as *const c_void, k_usage as *const c_void];
        let vals = [v_page, v_usage];
        let dict = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            vals.as_ptr(),
            2,
            &kCFTypeDictionaryKeyCallBacks as *const u8 as *const c_void,
            &kCFTypeDictionaryValueCallBacks as *const u8 as *const c_void,
        );
        if !k_page.is_null() {
            CFRelease(k_page);
        }
        if !k_usage.is_null() {
            CFRelease(k_usage);
        }
        if !v_page.is_null() {
            CFRelease(v_page);
        }
        if !v_usage.is_null() {
            CFRelease(v_usage);
        }
        dict
    }

    /// Creates a non-exclusive read-only IOHIDManager subscribed to all Keyboard & Keypad
    /// devices — matching BOTH DeviceUsage* and PrimaryUsage* so composite USB/Bluetooth
    /// mechanical keyboards (#63) and Karabiner VirtualHIDKeyboard all attach cleanly.
    unsafe fn start_hid_keyboard_listener(rl: CFRunLoopRef) -> IOHIDManagerRef {
        let mgr = IOHIDManagerCreate(std::ptr::null(), K_IO_HID_OPTIONS_TYPE_NONE);
        if mgr.is_null() {
            return std::ptr::null_mut();
        }
        let d_kb = make_hid_matching_dict(
            "DeviceUsagePage",
            "DeviceUsage",
            K_HID_PAGE_GENERIC_DESKTOP,
            K_HID_USAGE_GD_KEYBOARD,
        );
        let d_kp = make_hid_matching_dict(
            "DeviceUsagePage",
            "DeviceUsage",
            K_HID_PAGE_GENERIC_DESKTOP,
            K_HID_USAGE_GD_KEYPAD,
        );
        let p_kb = make_hid_matching_dict(
            "PrimaryUsagePage",
            "PrimaryUsage",
            K_HID_PAGE_GENERIC_DESKTOP,
            K_HID_USAGE_GD_KEYBOARD,
        );
        let p_kp = make_hid_matching_dict(
            "PrimaryUsagePage",
            "PrimaryUsage",
            K_HID_PAGE_GENERIC_DESKTOP,
            K_HID_USAGE_GD_KEYPAD,
        );
        if !d_kb.is_null() && !d_kp.is_null() && !p_kb.is_null() && !p_kp.is_null() {
            let dicts = [
                d_kb as *const c_void,
                d_kp as *const c_void,
                p_kb as *const c_void,
                p_kp as *const c_void,
            ];
            let arr = CFArrayCreate(
                std::ptr::null(),
                dicts.as_ptr(),
                dicts.len() as isize,
                &kCFTypeArrayCallBacks as *const u8 as *const c_void,
            );
            if !arr.is_null() {
                IOHIDManagerSetDeviceMatchingMultiple(mgr, arr);
                CFRelease(arr);
            }
        }
        for d in [d_kb, d_kp, p_kb, p_kp] {
            if !d.is_null() {
                CFRelease(d);
            }
        }

        HID_DEVICE_COUNT.store(0, Ordering::Release);
        IOHIDManagerRegisterDeviceMatchingCallback(
            mgr,
            Some(hid_device_matched_callback),
            std::ptr::null_mut(),
        );
        IOHIDManagerRegisterDeviceRemovalCallback(
            mgr,
            Some(hid_device_removed_callback),
            std::ptr::null_mut(),
        );
        IOHIDManagerRegisterInputValueCallback(mgr, Some(hid_input_callback), std::ptr::null_mut());
        IOHIDManagerScheduleWithRunLoop(mgr, rl, kCFRunLoopCommonModes);

        let ret = IOHIDManagerOpen(mgr, K_IO_HID_OPTIONS_TYPE_NONE);
        match classify_hid_manager_open_result(ret) {
            HidManagerOpenDisposition::Opened => mgr,
            HidManagerOpenDisposition::PartialExclusiveAccess => {
                // Another driver (e.g. Karabiner-Elements) holds an exclusive seize on one
                // physical keyboard. Apple's IOHIDManager still keeps all non-seized keyboards
                // open; do NOT tear down and hammer IOServiceOpen in a retry loop (#212).
                eprintln!(
                    "[budingcat] macOS IOHIDManager opened with partial exclusive access (0x{:x}); keeping non-seized keyboards active",
                    ret as u32
                );
                mgr
            }
            HidManagerOpenDisposition::Failed => {
                // Always close the manager even on non-zero return: IOHIDManagerOpen can partially
                // open some matched HID interfaces before failing on another, and skipping
                // IOHIDManagerClose leaks IOHIDLibUserClient handles (#212).
                IOHIDManagerRegisterDeviceMatchingCallback(mgr, None, std::ptr::null_mut());
                IOHIDManagerRegisterDeviceRemovalCallback(mgr, None, std::ptr::null_mut());
                IOHIDManagerRegisterInputValueCallback(mgr, None, std::ptr::null_mut());
                IOHIDManagerUnscheduleFromRunLoop(mgr, rl, kCFRunLoopCommonModes);
                let _ = IOHIDManagerClose(mgr, K_IO_HID_OPTIONS_TYPE_NONE);
                CFRelease(mgr as *const c_void);
                std::ptr::null_mut()
            }
        }
    }

    fn sleep_hid_backoff_interruptible(secs: u64) {
        let deadline = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < deadline {
            if HID_RECONNECT_REQUESTED.load(Ordering::Acquire) {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
    }

    fn run_hid_loop() {
        initialize_input_permissions();
        if is_macos_hid_keyboard_disabled_env(std::env::var("BUDINGCAT_MACOS_DISABLE_HID").ok().as_deref()) {
            eprintln!(
                "[budingcat] macOS IOHIDManager keyboard channel disabled via BUDINGCAT_MACOS_DISABLE_HID; using CGEventTap + AppKit"
            );
            return;
        }
        // A single worker owns the HID manager, even if opening a device is slow.
        // Other notifications can request a reconnect without spawning more workers.
        unsafe {
            let rl = CFRunLoopGetCurrent();
            let mut consec_failures: u32 = 0;
            loop {
                HID_RECONNECT_REQUESTED.store(false, Ordering::Release);
                if !CGPreflightListenEventAccess() {
                    consec_failures = 0;
                    thread::sleep(Duration::from_secs(2));
                    continue;
                }

                let mgr = start_hid_keyboard_listener(rl);
                if mgr.is_null() {
                    consec_failures = consec_failures.saturating_add(1);
                    let wait_secs = hid_open_retry_backoff_secs(consec_failures);
                    sleep_hid_backoff_interruptible(wait_secs);
                    continue;
                }
                let started_at = Instant::now();
                let mut explicit_reconnect = false;
                HID_ACTIVE.store(true, Ordering::Release);
                while CGPreflightListenEventAccess() {
                    if HID_RECONNECT_REQUESTED.swap(false, Ordering::AcqRel) {
                        explicit_reconnect = true;
                        break;
                    }
                    if CFRunLoopRunInMode(kCFRunLoopDefaultMode, 2.0, 0)
                        == K_CF_RUN_LOOP_RUN_FINISHED
                    {
                        break;
                    }
                }
                HID_ACTIVE.store(false, Ordering::Release);
                HID_DEVICE_COUNT.store(0, Ordering::Release);
                MODIFIER_PRESSES.with(|keys| *keys.borrow_mut() = ModifierPresses::default());
                IOHIDManagerRegisterDeviceMatchingCallback(mgr, None, std::ptr::null_mut());
                IOHIDManagerRegisterDeviceRemovalCallback(mgr, None, std::ptr::null_mut());
                IOHIDManagerRegisterInputValueCallback(mgr, None, std::ptr::null_mut());
                IOHIDManagerUnscheduleFromRunLoop(mgr, rl, kCFRunLoopCommonModes);
                let _ = IOHIDManagerClose(mgr, K_IO_HID_OPTIONS_TYPE_NONE);
                CFRelease(mgr);

                if explicit_reconnect || started_at.elapsed() >= Duration::from_secs(5) {
                    consec_failures = 0;
                    thread::sleep(Duration::from_millis(500));
                } else {
                    consec_failures = consec_failures.saturating_add(1);
                    let wait_secs = hid_open_retry_backoff_secs(consec_failures);
                    sleep_hid_backoff_interruptible(wait_secs);
                }
            }
        }
    }

    /// Periodic self-healing watchdog running on the exact same CFRunLoop thread.
    /// Automatically tears down & rebuilds listeners when:
    /// 1. The user grants Input Monitoring or Accessibility after launch (no restart needed!)
    /// 2. A long gap suggests sleep, as a fallback for missed workspace notifications
    /// 3. The CGEventTap gets disabled and cannot be re-enabled in place
    /// 4. The user clicks "重新连接键盘监听" in the menu bar
    extern "C" fn health_timer_callback(_timer: CFRunLoopTimerRef, _info: *mut c_void) {
        unsafe {
            let now_ms = wall_clock_ms();
            let prev_ms = LAST_TICK_WALL_MS.swap(now_ms, Ordering::AcqRel);
            let woke_from_sleep = prev_ms > 0 && now_ms.saturating_sub(prev_ms) > 12_000;
            if woke_from_sleep {
                MAC_WAKE_GEN.fetch_add(1, Ordering::Release);
                HID_RECONNECT_REQUESTED.store(true, Ordering::Release);
            }

            let ax_now = AXIsProcessTrusted();
            let listen_now = CGPreflightListenEventAccess();
            let ax_upgraded = !SNAPSHOT_AX.load(Ordering::Acquire) && ax_now;
            let listen_upgraded = !SNAPSHOT_LISTEN.load(Ordering::Acquire) && listen_now;
            let reconnect_requested = RECONNECT_REQUESTED.swap(false, Ordering::AcqRel);

            let tap = TAP_PORT.load(Ordering::Acquire);
            let mut tap_dead = false;
            if !tap.is_null() {
                if !CGEventTapIsEnabled(tap) {
                    CGEventTapEnable(tap, true);
                    if !CGEventTapIsEnabled(tap) {
                        tap_dead = true;
                    }
                }
            } else if ax_now || listen_now {
                tap_dead = true;
            }

            // Cross-channel silent stall watchdog (mirrors Windows Signal-1/2 concept):
            // if HID or AppKit delivers live keystrokes while CGEventTap reports enabled yet
            // stays completely silent (and SecureEventInput is NOT active), rebuild the tap.
            let cur_tap_keys = TAP_KEY_EVENTS.load(Ordering::Relaxed);
            let cur_hid_keys = HID_KEY_EVENTS.load(Ordering::Relaxed);
            let cur_appkit_keys = APPKIT_KEY_EVENTS.load(Ordering::Relaxed);
            let prev_tap_keys = LAST_SEEN_TAP_KEYS.swap(cur_tap_keys, Ordering::Relaxed);
            let prev_hid_keys = LAST_SEEN_HID_KEYS.swap(cur_hid_keys, Ordering::Relaxed);
            let prev_appkit_keys = LAST_SEEN_APPKIT_KEYS.swap(cur_appkit_keys, Ordering::Relaxed);
            let tap_delta = cur_tap_keys.saturating_sub(prev_tap_keys);
            let other_delta = cur_hid_keys
                .saturating_sub(prev_hid_keys)
                .saturating_add(cur_appkit_keys.saturating_sub(prev_appkit_keys));
            if !tap_dead
                && !tap.is_null()
                && TAP_HAS_KEYBOARD.load(Ordering::Acquire)
                && IsSecureEventInputEnabled() == 0
                && tap_delta == 0
                && other_delta >= 3
            {
                let last_stall = LAST_STALL_RECONNECT_MS.load(Ordering::Relaxed);
                if now_ms.saturating_sub(last_stall) >= 30_000 {
                    LAST_STALL_RECONNECT_MS.store(now_ms, Ordering::Relaxed);
                    tap_dead = true;
                }
            }

            TAP_ACTIVE.store(!tap.is_null() && !tap_dead, Ordering::Release);

            if ax_now && !APPKIT_MONITOR_ACTIVE.load(Ordering::Acquire) {
                ensure_appkit_keyboard_monitor();
            }
            if ax_upgraded || listen_upgraded {
                HID_RECONNECT_REQUESTED.store(true, Ordering::Release);
            }
            if reconnect_requested || ax_upgraded || listen_upgraded || woke_from_sleep || tap_dead {
                CFRunLoopStop(CFRunLoopGetCurrent());
            }
        }
    }

    // kCGEventSourceStateCombinedSessionState = 0; works without Accessibility / Input Monitoring
    // permissions so macOS users can always hold Option or drag the pet reliably.
    const K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE: i32 = 0;
    const K_CG_ANY_INPUT_EVENT_TYPE: u32 = u32::MAX;
    const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
    const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;
    const K_CG_MOUSE_BUTTON_CENTER: u32 = 2;

    /// Zero-allocation CoreGraphics idle time since the last keyboard/mouse/scroll/trackpad event
    /// across the combined session (works without Accessibility or Input Monitoring permissions).
    pub fn seconds_since_last_input() -> f64 {
        let secs = unsafe {
            CGEventSourceSecondsSinceLastEventType(
                K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE,
                K_CG_ANY_INPUT_EVENT_TYPE,
            )
        };
        if secs.is_finite() && secs >= 0.0 {
            secs
        } else {
            0.0
        }
    }

    pub fn is_alt_pressed() -> bool {
        let flags = unsafe { CGEventSourceFlagsState(K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE) };
        (flags & FLAG_OPTION) != 0
    }

    pub fn is_ctrl_pressed() -> bool {
        let flags = unsafe { CGEventSourceFlagsState(K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE) };
        (flags & FLAG_CONTROL) != 0
    }

    pub fn is_left_mouse_down() -> bool {
        unsafe {
            CGEventSourceButtonState(
                K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE,
                K_CG_MOUSE_BUTTON_LEFT,
            )
        }
    }

    pub fn is_middle_mouse_down() -> bool {
        unsafe {
            CGEventSourceButtonState(
                K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE,
                K_CG_MOUSE_BUTTON_CENTER,
            )
        }
    }

    pub(super) fn is_mouse_button_down(idx: usize) -> bool {
        let btn = match idx {
            0 => K_CG_MOUSE_BUTTON_LEFT,
            1 => K_CG_MOUSE_BUTTON_RIGHT,
            2 => K_CG_MOUSE_BUTTON_CENTER,
            _ => return false,
        };
        unsafe { CGEventSourceButtonState(K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE, btn) }
    }

    fn run_event_tap_loop() {
        let rl = unsafe { CFRunLoopGetCurrent() };
        HOOK_RUN_LOOP.store(rl, Ordering::Release);
        initialize_input_permissions();

        let mouse_mask: CGEventMask = (1u64 << K_CG_EVENT_LEFT_MOUSE_DOWN)
            | (1u64 << K_CG_EVENT_LEFT_MOUSE_UP)
            | (1u64 << K_CG_EVENT_RIGHT_MOUSE_DOWN)
            | (1u64 << K_CG_EVENT_RIGHT_MOUSE_UP)
            | (1u64 << K_CG_EVENT_MOUSE_MOVED)
            | (1u64 << K_CG_EVENT_LEFT_MOUSE_DRAGGED)
            | (1u64 << K_CG_EVENT_RIGHT_MOUSE_DRAGGED)
            | (1u64 << K_CG_EVENT_SCROLL_WHEEL)
            | (1u64 << K_CG_EVENT_OTHER_MOUSE_DOWN)
            | (1u64 << K_CG_EVENT_OTHER_MOUSE_UP);

        let full_mask: CGEventMask = mouse_mask
            | (1u64 << K_CG_EVENT_KEY_DOWN)
            | (1u64 << K_CG_EVENT_KEY_UP)
            | (1u64 << K_CG_EVENT_FLAGS_CHANGED);

        loop {
            unsafe {
                let ax_ok = AXIsProcessTrusted();
                let listen_ok = CGPreflightListenEventAccess();
                if !ax_ok && !listen_ok {
                    TAP_PORT.store(std::ptr::null_mut(), Ordering::Release);
                    TAP_HAS_KEYBOARD.store(false, Ordering::Release);
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }

                SNAPSHOT_AX.store(ax_ok, Ordering::Release);
                SNAPSHOT_LISTEN.store(listen_ok, Ordering::Release);
                LAST_TICK_WALL_MS.store(wall_clock_ms(), Ordering::Release);
                if ax_ok {
                    ensure_appkit_keyboard_monitor();
                }

                // Channel 1 (#63): CGEventTap (mouse + keyboard).
                // On macOS 15/26, a LISTEN_ONLY tap can succeed for mouse events while silently
                // dropping keyboard events when ListenEvent TCC lags behind Accessibility or on
                // external Bluetooth keyboards. When Accessibility is granted, prefer an
                // Accessibility-backed HID-level pass-through tap (our callback only does an O(1)
                // non-blocking channel send), then fall back to Session / ListenOnly / mouse-only.
                let mut tap_has_kb = true;
                let mut tap: CFMachPortRef = std::ptr::null_mut();
                let attempts: &[(u32, u32)] = if ax_ok {
                    &[
                        (K_CG_HID_EVENT_TAP, K_CG_EVENT_TAP_OPTION_DEFAULT),
                        (K_CG_SESSION_EVENT_TAP, K_CG_EVENT_TAP_OPTION_DEFAULT),
                        (K_CG_HID_EVENT_TAP, K_CG_EVENT_TAP_OPTION_LISTEN_ONLY),
                        (K_CG_SESSION_EVENT_TAP, K_CG_EVENT_TAP_OPTION_LISTEN_ONLY),
                    ]
                } else {
                    &[
                        (K_CG_HID_EVENT_TAP, K_CG_EVENT_TAP_OPTION_LISTEN_ONLY),
                        (K_CG_SESSION_EVENT_TAP, K_CG_EVENT_TAP_OPTION_LISTEN_ONLY),
                        (K_CG_SESSION_EVENT_TAP, K_CG_EVENT_TAP_OPTION_DEFAULT),
                    ]
                };
                for &(loc, opt) in attempts {
                    tap = CGEventTapCreate(
                        loc,
                        K_CG_HEAD_INSERT_EVENT_TAP,
                        opt,
                        full_mask,
                        tap_callback,
                        std::ptr::null_mut(),
                    );
                    if !tap.is_null() {
                        break;
                    }
                }
                if tap.is_null() {
                    tap_has_kb = false;
                    tap = CGEventTapCreate(
                        K_CG_SESSION_EVENT_TAP,
                        K_CG_HEAD_INSERT_EVENT_TAP,
                        K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                        mouse_mask,
                        tap_callback,
                        std::ptr::null_mut(),
                    );
                }

                let mut tap_src: CFRunLoopSourceRef = std::ptr::null_mut();
                if !tap.is_null() {
                    tap_src = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
                    if !tap_src.is_null() {
                        TAP_PORT.store(tap, Ordering::Release);
                        TAP_HAS_KEYBOARD.store(tap_has_kb, Ordering::Release);
                        CFRunLoopAddSource(rl, tap_src, kCFRunLoopCommonModes);
                        CGEventTapEnable(tap, true);
                        TAP_ACTIVE.store(CGEventTapIsEnabled(tap), Ordering::Release);
                    } else {
                        CFMachPortInvalidate(tap);
                        CFRelease(tap as *const c_void);
                        tap = std::ptr::null_mut();
                        TAP_PORT.store(std::ptr::null_mut(), Ordering::Release);
                        TAP_HAS_KEYBOARD.store(false, Ordering::Release);
                    }
                } else {
                    TAP_PORT.store(std::ptr::null_mut(), Ordering::Release);
                    TAP_HAS_KEYBOARD.store(false, Ordering::Release);
                }

                if tap.is_null() {
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }

                // 2-second watchdog timer on the same RunLoop for zero-restart permission upgrades & sleep recovery
                let timer = CFRunLoopTimerCreate(
                    std::ptr::null(),
                    CFAbsoluteTimeGetCurrent() + 2.0,
                    2.0,
                    0,
                    0,
                    health_timer_callback,
                    std::ptr::null_mut(),
                );
                if !timer.is_null() {
                    CFRunLoopAddTimer(rl, timer, kCFRunLoopCommonModes);
                }

                CFRunLoopRun();

                // Clean teardown before re-initializing
                if !timer.is_null() {
                    CFRunLoopTimerInvalidate(timer);
                    CFRelease(timer as *const c_void);
                }
                if !tap.is_null() {
                    TAP_ACTIVE.store(false, Ordering::Release);
                    TAP_PORT.store(std::ptr::null_mut(), Ordering::Release);
                    TAP_HAS_KEYBOARD.store(false, Ordering::Release);
                    if !tap_src.is_null() {
                        CFRunLoopRemoveSource(rl, tap_src, kCFRunLoopCommonModes);
                        CFRelease(tap_src as *const c_void);
                    }
                    CFMachPortInvalidate(tap);
                    CFRelease(tap as *const c_void);
                }
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    #[cfg(test)]
    mod wake_tests {
        use super::*;
        use std::sync::mpsc;

        extern "C" fn keep_run_loop_open(_: CFRunLoopTimerRef, _: *mut c_void) {}

        #[test]
        fn workspace_resume_reconnects_event_tap_while_hid_open_is_blocked() {
            install_wake_observers();
            let center = NSWorkspace::sharedWorkspace().notificationCenter();
            for name in unsafe {
                [
                    NSWorkspaceDidWakeNotification,
                    NSWorkspaceScreensDidWakeNotification,
                    NSWorkspaceSessionDidBecomeActiveNotification,
                ]
            } {
                unsafe { center.postNotificationName_object(name, None) };
                assert!(RECONNECT_REQUESTED.swap(false, Ordering::AcqRel), "{name}");
                assert!(HID_RECONNECT_REQUESTED.swap(false, Ordering::AcqRel), "{name}");
            }

            let (tap_ready, wait_for_tap) = mpsc::channel();
            let (tap_result, wait_for_result) = mpsc::channel();
            let (hid_opening, wait_for_hid) = mpsc::channel();
            let (unblock_hid, wait_to_unblock) = mpsc::channel();
            let (tap, hid) = spawn_input_workers(
                move || unsafe {
                    let rl = CFRunLoopGetCurrent();
                    let timer = CFRunLoopTimerCreate(
                        std::ptr::null(),
                        CFAbsoluteTimeGetCurrent() + 10.0,
                        0.0,
                        0,
                        0,
                        keep_run_loop_open,
                        std::ptr::null_mut(),
                    );
                    assert!(!timer.is_null());
                    CFRunLoopAddTimer(rl, timer, kCFRunLoopDefaultMode);
                    HOOK_RUN_LOOP.store(rl, Ordering::Release);
                    tap_ready.send(()).unwrap();
                    let result = CFRunLoopRunInMode(kCFRunLoopDefaultMode, 3.0, 0);
                    HOOK_RUN_LOOP.store(std::ptr::null_mut(), Ordering::Release);
                    CFRunLoopTimerInvalidate(timer);
                    CFRelease(timer);
                    tap_result.send(result).unwrap();
                },
                move || {
                    hid_opening.send(()).unwrap();
                    let _ = wait_to_unblock.recv();
                },
            );
            wait_for_hid.recv_timeout(Duration::from_secs(3)).unwrap();
            wait_for_tap.recv_timeout(Duration::from_secs(3)).unwrap();
            unsafe { center.postNotificationName_object(NSWorkspaceDidWakeNotification, None) };
            let result = wait_for_result.recv_timeout(Duration::from_secs(2));
            unblock_hid.send(()).unwrap();
            tap.join().unwrap();
            hid.join().unwrap();
            const K_CF_RUN_LOOP_RUN_STOPPED: i32 = 2;
            assert_eq!(result.unwrap(), K_CF_RUN_LOOP_RUN_STOPPED);
            assert!(HID_RECONNECT_REQUESTED.swap(false, Ordering::AcqRel));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hid_usage_maps_letters_digits_modifiers_and_numpad() {
        assert_eq!(hid_usage_to_vk(0x04), Some(0x41)); // A
        assert_eq!(hid_usage_to_vk(0x1D), Some(0x5A)); // Z
        assert_eq!(hid_usage_to_vk(0x1E), Some(0x31)); // 1
        assert_eq!(hid_usage_to_vk(0x27), Some(0x30)); // 0
        assert_eq!(hid_usage_to_vk(0x28), Some(0x0D)); // Enter
        assert_eq!(hid_usage_to_vk(0x29), Some(0x1B)); // Esc
        assert_eq!(hid_usage_to_vk(0x2C), Some(0x20)); // Space
        assert_eq!(hid_usage_to_vk(0x58), Some(0x10D)); // Numpad Enter
        assert_eq!(hid_usage_to_vk(0xE0), Some(0xA2)); // LCtrl
        assert_eq!(hid_usage_to_vk(0xE3), Some(0x5B)); // LCommand
        assert_eq!(hid_usage_to_vk(0xE7), Some(0x5C)); // RCommand
        assert_eq!(hid_usage_to_vk(0x00), None);
        assert_eq!(hid_usage_to_vk(0x01), None);
    }

    #[test]
    fn remapped_hid_modifiers_match_logical_events_without_collapsing_a_chord() {
        use crate::mac_keycodes::macos_keycode_to_vk;
        use crate::mac_modifier_mapping::ModifierPresses;

        let mut presses = ModifierPresses::default();
        let mut dedup = KeyDeduplicator::new();
        let now = Instant::now();
        // Left Option -> left Command, left Command -> left Option, Caps -> Esc.
        let mappings = [(0xe2, 0xe3, 0x37), (0xe3, 0xe2, 0x3a), (0x39, 0x29, 0x35)];
        for (physical, destination, mac_keycode) in mappings {
            let resolved = presses.resolve(1, physical, true, || destination);
            let vk = hid_usage_to_vk(resolved).unwrap();
            assert_eq!(Some(vk), macos_keycode_to_vk(mac_keycode));
            assert_eq!(dedup.on_key_down(vk, KeySource::Hid, now), Some(false));
            assert_eq!(dedup.on_key_down(vk, KeySource::Primary, now), None);
        }
        // Command and Option really held together still light both keycaps.
        assert!(dedup.logical_pressed[0x5b] && dedup.logical_pressed[0xa4]);
        for (physical, _, _) in mappings {
            let resolved = presses.resolve(1, physical, false, || unreachable!());
            let vk = hid_usage_to_vk(resolved).unwrap();
            assert!(dedup.on_key_up(vk, KeySource::Hid));
            assert!(!dedup.on_key_up(vk, KeySource::Primary));
        }
    }

    #[test]
    fn macos_hid_open_disposition_keeps_manager_alive_on_exclusive_access_and_backs_off_failures() {
        assert_eq!(
            classify_hid_manager_open_result(0),
            HidManagerOpenDisposition::Opened
        );
        // kIOReturnExclusiveAccess (0xe00002c5 / -536870203) from Karabiner-seized keyboards (#212)
        assert_eq!(MACOS_IO_RETURN_EXCLUSIVE_ACCESS, -536_870_203);
        assert_eq!(
            classify_hid_manager_open_result(MACOS_IO_RETURN_EXCLUSIVE_ACCESS),
            HidManagerOpenDisposition::PartialExclusiveAccess
        );
        // kIOReturnNotPermitted (0xe00002e2) and generic errors still fail cleanly
        assert_eq!(
            classify_hid_manager_open_result(0xe000_02e2_u32 as i32),
            HidManagerOpenDisposition::Failed
        );
        assert_eq!(
            classify_hid_manager_open_result(-1),
            HidManagerOpenDisposition::Failed
        );

        assert_eq!(hid_open_retry_backoff_secs(1), 2);
        assert_eq!(hid_open_retry_backoff_secs(2), 4);
        assert_eq!(hid_open_retry_backoff_secs(3), 8);
        assert_eq!(hid_open_retry_backoff_secs(4), 16);
        assert_eq!(hid_open_retry_backoff_secs(5), 30);
        assert_eq!(hid_open_retry_backoff_secs(10), 60);

        assert!(!is_macos_hid_keyboard_disabled_env(None));
        assert!(!is_macos_hid_keyboard_disabled_env(Some("")));
        assert!(!is_macos_hid_keyboard_disabled_env(Some("0")));
        assert!(!is_macos_hid_keyboard_disabled_env(Some("false")));
        assert!(is_macos_hid_keyboard_disabled_env(Some("1")));
        assert!(is_macos_hid_keyboard_disabled_env(Some(" true ")));
        assert!(is_macos_hid_keyboard_disabled_env(Some("ON")));
    }

    #[test]
    fn dedup_suppresses_parallel_hid_and_cgtap_events_without_blocking_fast_repress() {
        let mut dedup = KeyDeduplicator::new();
        let t0 = Instant::now();

        // Key pressed: HID arrives first, CGEventTap arrives 2ms later -> only 1 non-repeat KeyDown
        assert_eq!(dedup.on_key_down(0x41, KeySource::Hid, t0), Some(false));
        assert_eq!(
            dedup.on_key_down(0x41, KeySource::Primary, t0 + Duration::from_millis(2)),
            None
        );

        // Held key repeat from the active source still reports repeat=true
        assert_eq!(
            dedup.on_key_down(0x41, KeySource::Hid, t0 + Duration::from_millis(350)),
            Some(true)
        );

        // Key released: HID Up emits once, trailing CGEventTap Up is suppressed
        assert!(dedup.on_key_up(0x41, KeySource::Hid));
        assert!(!dedup.on_key_up(0x41, KeySource::Primary));

        // Micro-tap race: HID Down+Up in 5ms, delayed CGEventTap Down arrives at +10ms -> suppressed
        let t1 = t0 + Duration::from_millis(500);
        assert_eq!(dedup.on_key_down(0x42, KeySource::Hid, t1), Some(false));
        assert!(dedup.on_key_up(0x42, KeySource::Hid));
        assert_eq!(
            dedup.on_key_down(0x42, KeySource::Primary, t1 + Duration::from_millis(10)),
            None
        );

        // Same-source rapid double-tap (even 20ms apart) is NEVER blocked
        let t2 = t1 + Duration::from_millis(200);
        assert_eq!(dedup.on_key_down(0x43, KeySource::Hid, t2), Some(false));
        assert!(dedup.on_key_up(0x43, KeySource::Hid));
        assert_eq!(
            dedup.on_key_down(0x43, KeySource::Hid, t2 + Duration::from_millis(20)),
            Some(false)
        );

        // 3-channel deduplication (#63): Primary + Hid + AppKit all fire for one physical keypress
        let t3 = t2 + Duration::from_millis(200);
        assert_eq!(dedup.on_key_down(0x44, KeySource::AppKit, t3), Some(false));
        assert_eq!(
            dedup.on_key_down(0x44, KeySource::Primary, t3 + Duration::from_millis(2)),
            None
        );
        assert_eq!(
            dedup.on_key_down(0x44, KeySource::Hid, t3 + Duration::from_millis(4)),
            None
        );
        assert!(dedup.on_key_up(0x44, KeySource::AppKit));
        assert!(!dedup.on_key_up(0x44, KeySource::Primary));
        assert!(!dedup.on_key_up(0x44, KeySource::Hid));
    }

    #[test]
    fn parses_macos_secure_input_pid_from_ioreg_output() {
        let sample = r#"
          | "IOConsoleUsers" = ({"kCGSSessionUserNameKey"="alice","kCGSSessionSecureInputPID"=4821,"kCGSSessionOnConsoleKey"=Yes})
        "#;
        assert_eq!(parse_macos_secure_input_pid(sample), Some(4821));
        assert_eq!(parse_macos_secure_input_pid("no secure input here"), None);
        assert_eq!(parse_macos_secure_input_pid("kCGSSessionSecureInputPID = 0"), None);
    }

    #[test]
    fn parses_macos_signing_identities_across_adhoc_self_signed_and_dev_id() {
        let universal_adhoc = "Executable=/Applications/BudingCat.app/Contents/MacOS/BudingCat\n\
            designated => cdhash H\"c5869ec4f5a71deee3cb204dc12605e18d490ce6\" or cdhash H\"263fe7dab4d157a259f8eded6c69135e7c1658ac\"";
        assert_eq!(
            parse_macos_signing_identity(universal_adhoc).as_deref(),
            Some("cdhash:263fe7dab4d157a259f8eded6c69135e7c1658ac|c5869ec4f5a71deee3cb204dc12605e18d490ce6")
        );

        let self_signed = "Executable=/Applications/BudingCat.app/Contents/MacOS/BudingCat\n\
            designated => identifier \"com.budingcat.pet\" and certificate leaf = H\"fca9bb6eaaea21c57d42d91e14540d7f576682a3\"";
        assert_eq!(
            parse_macos_signing_identity(self_signed).as_deref(),
            Some("cert:fca9bb6eaaea21c57d42d91e14540d7f576682a3")
        );

        let dev_id = "Executable=/Applications/BudingCat.app/Contents/MacOS/BudingCat\n\
            designated => identifier \"com.budingcat.pet\" and anchor apple generic and certificate leaf[subject.OU] = \"ABCDE12345\"";
        assert_eq!(
            parse_macos_signing_identity(dev_id).as_deref(),
            Some("dr:identifier \"com.budingcat.pet\" and anchor apple generic and certificate leaf[subject.OU] = \"ABCDE12345\"")
        );

        assert_eq!(parse_macos_signing_identity("code object is not signed at all"), None);
    }

    #[test]
    fn stale_macos_tcc_auto_reset_handles_adhoc_to_cert_and_preserves_working_grants() {
        let adhoc_old = "cdhash:1111111111111111";
        let adhoc_new = "cdhash:2222222222222222";
        let fixed_cert = "cert:fca9bb6eaaea21c57d42d91e14540d7f576682a3";

        // Unknown / unsigned -> NEVER reset
        assert!(stale_macos_tcc_services_to_reset(None, Some(adhoc_old), true, false, false).is_empty());
        // Both permissions already working -> NEVER reset
        assert!(stale_macos_tcc_services_to_reset(Some(fixed_cert), Some(adhoc_old), true, true, true).is_empty());
        // Same cert upgrade (e.g. v5.1.4 -> v5.2.0) -> NEVER reset even if user declined
        assert!(stale_macos_tcc_services_to_reset(Some(fixed_cert), Some(fixed_cert), true, false, false).is_empty());
        // Ad-hoc -> fixed cert migration with both ghost-toggled -> resets BOTH once
        assert_eq!(
            stale_macos_tcc_services_to_reset(Some(fixed_cert), Some(adhoc_old), true, false, false),
            vec!["Accessibility", "ListenEvent"]
        );
        // Partial working grant (e.g. v5.1.3 user already re-granted Accessibility, not ListenEvent)
        // -> resets ONLY ListenEvent and NEVER wipes working Accessibility!
        assert_eq!(
            stale_macos_tcc_services_to_reset(Some(fixed_cert), None, true, true, false),
            vec!["ListenEvent"]
        );
        // Ad-hoc rebuild with only ListenEvent working -> resets ONLY Accessibility
        assert_eq!(
            stale_macos_tcc_services_to_reset(Some(adhoc_new), Some(adhoc_old), true, false, true),
            vec!["Accessibility"]
        );
        // Brand-new fresh install (no settings.json, no marker) -> no stale entries to reset
        assert!(stale_macos_tcc_services_to_reset(Some(fixed_cert), None, false, false, false).is_empty());
    }

    #[test]
    fn resolves_expression_hotkeys_and_guards_modifier_combinations() {
        assert_eq!(resolve_expression_hotkey(0x31), Some("happy"));
        assert_eq!(resolve_expression_hotkey(0x61), Some("happy"));
        assert_eq!(resolve_expression_hotkey(0x32), Some("angry"));
        assert_eq!(resolve_expression_hotkey(0x33), Some("boop"));
        assert_eq!(resolve_expression_hotkey(0x34), Some("chin"));
        assert_eq!(resolve_expression_hotkey(0x35), Some("dizzy"));
        assert_eq!(resolve_expression_hotkey(0x36), Some("sleep"));
        assert_eq!(resolve_expression_hotkey(0x30), Some("wake"));
        assert_eq!(resolve_expression_hotkey(0x41), None);

        let mut pressed = [false; 512];
        assert!(!modifiers_match_expression_hotkey(&pressed, false));
        pressed[0xA4] = true; // Left Alt only
        assert!(!modifiers_match_expression_hotkey(&pressed, true));
        pressed[0xA0] = true; // Left Alt + Left Shift
        assert!(modifiers_match_expression_hotkey(&pressed, true));
        pressed[0xA2] = true; // Ctrl+Alt+Shift should NOT hijack unrelated shortcuts
        assert!(!modifiers_match_expression_hotkey(&pressed, true));
    }

    #[test]
    fn pause_hotkey_matcher_handles_modifier_combos_repeats_and_isolation() {
        let mut m = PauseHotkeyMatcher::new();
        // macOS default Alt+Shift+P: Option + Shift + P triggers once until released
        assert!(!m.on_key_down(0xA4, "Alt+Shift+P", true));
        assert!(!m.on_key_down(0xA0, "Alt+Shift+P", true));
        assert!(m.on_key_down(0x50, "Alt+Shift+P", true));
        assert!(!m.on_key_down(0x50, "Alt+Shift+P", true)); // held repeat suppressed
        m.on_key_up(0x50);
        // Cmd+Option+Shift+P must NOT hijack Option+Shift+P
        assert!(!m.on_key_down(0x5B, "Alt+Shift+P", true));
        assert!(!m.on_key_down(0x50, "Alt+Shift+P", true));
        m.on_key_up(0x50);
        m.on_key_up(0x5B);
        m.on_key_up(0xA0);
        m.on_key_up(0xA4);

        // macOS Cmd+Shift+K matches normalized Ctrl+Shift+K
        assert!(!m.on_key_down(0x5B, "Ctrl+Shift+K", true));
        assert!(!m.on_key_down(0xA0, "Ctrl+Shift+K", true));
        assert!(m.on_key_down(0x4B, "Ctrl+Shift+K", true));
        m.on_key_up(0x4B);
        m.on_key_up(0xA0);
        m.on_key_up(0x5B);

        // Linux standalone F9 works bare, rejected when Super is held
        assert!(m.on_key_down(0x78, "F9", false));
        m.on_key_up(0x78);
        assert!(!m.on_key_down(0x5B, "F9", false));
        assert!(!m.on_key_down(0x78, "F9", false));
        m.on_key_up(0x78);
        m.on_key_up(0x5B);

        // Disabled hotkey never triggers
        assert!(!m.on_key_down(0x78, "", false));
    }

    #[test]
    fn map_raw_keyboard_event_handles_modifiers_numpad_enter_pause_and_sentinel() {
        let mock_map_vsc = |sc: u32| match sc {
            0x2A => 0xA0, // VK_LSHIFT
            0x36 => 0xA1, // VK_RSHIFT
            _ => 0,
        };

        // Regular key make / break
        assert_eq!(
            map_raw_keyboard_event(0x41, 0x1E, 0, mock_map_vsc),
            Some((0x41, 0x1E, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x41, 0x1E, RAW_RI_KEY_BREAK, mock_map_vsc),
            Some((0x41, 0x1E, false))
        );

        // Main Enter vs Extended Numpad Enter
        assert_eq!(
            map_raw_keyboard_event(0x0D, 0x1C, 0, mock_map_vsc),
            Some((0x0D, 0x1C, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x0D, 0x1C, RAW_RI_KEY_E0, mock_map_vsc),
            Some((0x10d, 0x1C, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x0D, 0x1C, RAW_RI_KEY_E0 | RAW_RI_KEY_BREAK, mock_map_vsc),
            Some((0x10d, 0x1C, false))
        );

        // Left / Right Shift via MAPVK_VSC_TO_VK_EX + fallback to VK_LSHIFT (0xA0)
        assert_eq!(
            map_raw_keyboard_event(0x10, 0x2A, 0, mock_map_vsc),
            Some((0xA0, 0x2A, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x10, 0x36, RAW_RI_KEY_BREAK, mock_map_vsc),
            Some((0xA1, 0x36, false))
        );
        assert_eq!(
            map_raw_keyboard_event(0x10, 0x99, 0, mock_map_vsc),
            Some((0xA0, 0x99, true))
        );
        // Even if MapVirtualKeyW returns 0 for 0x36, scan-code fallback still identifies RSHIFT
        assert_eq!(
            map_raw_keyboard_event(0x10, 0x36, 0, |_| 0),
            Some((0xA1, 0x36, true))
        );

        // Left / Right Ctrl
        assert_eq!(
            map_raw_keyboard_event(0x11, 0x1D, 0, mock_map_vsc),
            Some((0xA2, 0x1D, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x11, 0x1D, RAW_RI_KEY_E0, mock_map_vsc),
            Some((0xA3, 0x1D, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x11, 0x1D, RAW_RI_KEY_E0 | RAW_RI_KEY_BREAK, mock_map_vsc),
            Some((0xA3, 0x1D, false))
        );

        // Left / Right Alt (VK_MENU)
        assert_eq!(
            map_raw_keyboard_event(0x12, 0x38, 0, mock_map_vsc),
            Some((0xA4, 0x38, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x12, 0x38, RAW_RI_KEY_E0, mock_map_vsc),
            Some((0xA5, 0x38, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x12, 0x38, RAW_RI_KEY_E0 | RAW_RI_KEY_BREAK, mock_map_vsc),
            Some((0xA5, 0x38, false))
        );

        // Pause E1 sequence (make_code 0x1D with vkey 0x11 or 0x13) -> VK_PAUSE (0x13), never sticks Ctrl
        assert_eq!(
            map_raw_keyboard_event(0x11, 0x1D, RAW_RI_KEY_E1, mock_map_vsc),
            Some((0x13, 0x1D, true))
        );
        assert_eq!(
            map_raw_keyboard_event(0x13, 0x1D, RAW_RI_KEY_E1 | RAW_RI_KEY_BREAK, mock_map_vsc),
            Some((0x13, 0x1D, false))
        );

        // 0xFF fake-shift / overrun sentinel & unassigned 0x00 ignored
        assert_eq!(map_raw_keyboard_event(0xFF, 0x45, 0, mock_map_vsc), None);
        assert_eq!(
            map_raw_keyboard_event(0xFF, 0x2A, RAW_RI_KEY_BREAK, mock_map_vsc),
            None
        );
        assert_eq!(map_raw_keyboard_event(0x00, 0x00, 0, mock_map_vsc), None);
    }

    #[cfg(windows)]
    #[test]
    fn windows_raw_input_abi_layouts_match_win32_spec() {
        use std::mem::size_of;
        assert_eq!(size_of::<win_raw_input::RawMouse>(), 24);
        assert_eq!(size_of::<win_raw_input::RawKeyboard>(), 16);
        if cfg!(target_pointer_width = "64") {
            assert_eq!(size_of::<win_raw_input::RawInputHeader>(), 24);
            assert_eq!(size_of::<win_raw_input::RawInputDevice>(), 16);
            assert_eq!(size_of::<win_raw_input::RawInput>(), 64);
        } else {
            assert_eq!(size_of::<win_raw_input::RawInputHeader>(), 16);
            assert_eq!(size_of::<win_raw_input::RawInputDevice>(), 12);
            assert_eq!(size_of::<win_raw_input::RawInput>(), 56);
        }
    }

    #[test]
    fn windows_capture_plan_keeps_keyboard_hook_active_during_cad_passive_mouse_mode() {
        // Normal desktop app (e.g. Notepad): both WH_KEYBOARD_LL and WH_MOUSE_LL active.
        assert_eq!(
            plan_windows_capture_mode(false, false, false),
            WindowsCapturePlan {
                use_kb_hook: true,
                use_ms_hook: true,
                use_raw_mouse: false,
            }
        );
        // Heavy CAD/GPU app (e.g. AutoCAD acad.exe, #152 & #185): mouse moves to passive Raw Input,
        // while WH_KEYBOARD_LL MUST remain active so real keys, keybd_event/SendInput, IMEs, and
        // CAD command-line plugins never drop.
        assert_eq!(
            plan_windows_capture_mode(false, true, true),
            WindowsCapturePlan {
                use_kb_hook: true,
                use_ms_hook: false,
                use_raw_mouse: true,
            }
        );
        // If passive Raw Input registration fails: gracefully fall back to both LL hooks.
        assert_eq!(
            plan_windows_capture_mode(false, true, false),
            WindowsCapturePlan {
                use_kb_hook: true,
                use_ms_hook: true,
                use_raw_mouse: false,
            }
        );
        // Paused (Anti-Cheat Safe Mode): tear down everything cleanly.
        assert_eq!(
            plan_windows_capture_mode(true, true, true),
            WindowsCapturePlan {
                use_kb_hook: false,
                use_ms_hook: false,
                use_raw_mouse: false,
            }
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_passive_raw_input_targets_mouse_only_never_keyboard() {
        let fake_hwnd = 0x1234usize as windows_sys::Win32::Foundation::HWND;
        let reg = win_raw_input::passive_mouse_register_devices(fake_hwnd);
        assert_eq!(reg.len(), 1);
        assert_eq!(reg[0].us_usage_page, 0x01);
        assert_eq!(reg[0].us_usage, 0x02, "passive Raw Input must register Mouse (0x02) ONLY");
        assert_eq!(reg[0].dw_flags, win_raw_input::RIDEV_INPUTSINK);
        assert_eq!(reg[0].hwnd_target, fake_hwnd);

        let rem = win_raw_input::passive_mouse_remove_devices();
        assert_eq!(rem.len(), 1);
        assert_eq!(rem[0].us_usage_page, 0x01);
        assert_eq!(rem[0].us_usage, 0x02, "passive Raw Input removal must touch Mouse (0x02) ONLY");
        assert_eq!(rem[0].dw_flags, win_raw_input::RIDEV_REMOVE);
        assert!(rem[0].hwnd_target.is_null());
    }

    fn base_watchdog_input(now_ms: u64) -> WinKbHookWatchdogInput {
        WinKbHookWatchdogInput {
            paused: false,
            hook_installed_age_ms: 10_000,
            has_foreground_window: true,
            fg_is_elevated_or_protected: false,
            now_mono_ms: now_ms,
            now_tick32: now_ms as u32,
            last_kb_tick32: 1_000,
            last_ms_tick32: 1_000,
            last_pen_mono_ms: 0,
            lii_tick32: 1_000,
            cursor_pos: (500, 400),
            live_unseen_key_down: false,
        }
    }

    #[test]
    fn win_kb_watchdog_healthy_keyboard_ticks_reset_strikes_and_backoff() {
        let mut wd = WinKbHookWatchdog::new();

        // Baseline sample at t = 10_000
        let mut inp = base_watchdog_input(10_000);
        assert!(!wd.evaluate(inp));

        // First quiet-mouse LII strike at t = 11_000 (not enough alone)
        inp.now_mono_ms = 11_000;
        inp.now_tick32 = 11_000;
        inp.lii_tick32 = 10_900;
        assert!(!wd.evaluate(inp));

        // Healthy real keyboard tick arrives at t = 11_800 -> resets strikes cleanly!
        inp.now_mono_ms = 11_800;
        inp.now_tick32 = 11_800;
        inp.last_kb_tick32 = 11_750;
        inp.lii_tick32 = 11_750;
        assert!(!wd.evaluate(inp));

        // A single quiet-mouse LII advance at t = 13_000 is now only strike 1 (NOT strike 2!)
        inp.now_mono_ms = 13_000;
        inp.now_tick32 = 13_000;
        inp.lii_tick32 = 12_900;
        assert!(!wd.evaluate(inp));

        // Second quiet-mouse advance at t = 13_900 now completes 2 fresh strikes -> triggers!
        inp.now_mono_ms = 13_900;
        inp.now_tick32 = 13_900;
        inp.lii_tick32 = 13_800;
        assert!(wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 15_000);

        // Next healthy real keyboard tick resets backoff back to 0 (15s schedule)
        inp.now_mono_ms = 15_000;
        inp.now_tick32 = 15_000;
        inp.last_kb_tick32 = 14_950;
        inp.lii_tick32 = 14_950;
        assert!(!wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 15_000);
    }

    #[test]
    fn win_kb_watchdog_never_false_triggers_on_paused_startup_null_fg_or_elevated_fg() {
        let mut wd = WinKbHookWatchdog::new();

        // Even with Signal 1 live_unseen_key_down=true, every guard must suppress rehooks:
        // 1) Paused
        let mut inp = base_watchdog_input(10_000);
        inp.paused = true;
        inp.live_unseen_key_down = true;
        assert!(!wd.evaluate(inp));

        // 2) Hook installed < 3s ago
        inp.paused = false;
        inp.hook_installed_age_ms = 2_999;
        assert!(!wd.evaluate(inp));

        // 3) Null foreground window (Lock screen / UAC / Secure Desktop)
        inp.hook_installed_age_ms = 5_000;
        inp.has_foreground_window = false;
        assert!(!wd.evaluate(inp));

        // 4) Elevated / UIPI-protected / anti-cheat / PPL foreground window
        inp.has_foreground_window = true;
        inp.fg_is_elevated_or_protected = true;
        assert!(!wd.evaluate(inp));

        // Transitioning out of an elevated window after typing there must NOT treat the
        // elevated window's LII jumps as quiet-mouse strikes in a normal window!
        inp.live_unseen_key_down = false;
        inp.now_mono_ms = 11_000;
        inp.now_tick32 = 11_000;
        inp.lii_tick32 = 10_950;
        assert!(!wd.evaluate(inp)); // still elevated, baseline updates to 10_950

        inp.fg_is_elevated_or_protected = false;
        inp.now_mono_ms = 12_000;
        inp.now_tick32 = 12_000;
        inp.lii_tick32 = 10_950; // unchanged since leaving elevated window
        assert!(!wd.evaluate(inp));

        // Explicit pause transition clears strikes and baseline so resuming starts clean
        inp.now_mono_ms = 13_000;
        inp.now_tick32 = 13_000;
        inp.lii_tick32 = 12_950; // quiet strike 1
        assert!(!wd.evaluate(inp));
        wd.on_paused();
        inp.now_mono_ms = 14_000;
        inp.now_tick32 = 14_000;
        inp.lii_tick32 = 13_950; // first post-resume sample is only a baseline, NOT strike 2!
        assert!(!wd.evaluate(inp));
    }

    #[test]
    fn win_kb_watchdog_signal1_triggers_immediately_and_filters_special_vks() {
        // Verify VK filter & Numpad Enter alias tracking
        assert!(!is_watchdog_checkable_vk(0x01)); // VK_LBUTTON excluded
        assert!(!is_watchdog_checkable_vk(0x06)); // VK_XBUTTON2 excluded
        assert!(!is_watchdog_checkable_vk(0x10)); // generic VK_SHIFT excluded (sided 0xA0/0xA1 checked)
        assert!(!is_watchdog_checkable_vk(0x11)); // generic VK_CONTROL excluded
        assert!(!is_watchdog_checkable_vk(0x12)); // generic VK_MENU excluded
        assert!(!is_watchdog_checkable_vk(0x14)); // CapsLock excluded
        assert!(!is_watchdog_checkable_vk(0x90)); // NumLock excluded
        assert!(!is_watchdog_checkable_vk(0x91)); // ScrollLock excluded
        assert!(!is_watchdog_checkable_vk(0xE5)); // VK_PROCESSKEY excluded
        assert!(!is_watchdog_checkable_vk(0xE7)); // VK_PACKET excluded
        assert!(is_watchdog_checkable_vk(0x08)); // Backspace
        assert!(is_watchdog_checkable_vk(0x0D)); // Enter
        assert!(is_watchdog_checkable_vk(0x20)); // Space
        assert!(is_watchdog_checkable_vk(0x41)); // A
        assert!(is_watchdog_checkable_vk(0xA0)); // LShift

        let mut pressed = [false; 512];
        assert!(!is_vk_tracked_pressed(&pressed, 0x0D));
        pressed[0x10D] = true; // Numpad Enter tracked at 0x10D
        assert!(is_vk_tracked_pressed(&pressed, 0x0D));

        // Signal 1 requires WH_KEYBOARD_LL silent >= 1000ms
        let mut wd = WinKbHookWatchdog::new();
        let mut inp = base_watchdog_input(10_000);
        inp.last_kb_tick32 = 9_001; // 999ms ago -> NOT silent enough
        inp.live_unseen_key_down = true;
        assert!(!wd.evaluate(inp));

        // At exactly 1000ms silent -> immediate trigger!
        inp.now_mono_ms = 10_001;
        inp.now_tick32 = 10_001;
        assert!(wd.evaluate(inp));
    }

    #[test]
    fn win_kb_watchdog_signal2_requires_two_spaced_quiet_mouse_lii_advances() {
        let mut wd = WinKbHookWatchdog::new();

        // Baseline at t = 10_000
        let mut inp = base_watchdog_input(10_000);
        assert!(!wd.evaluate(inp));

        // Mouse-active advance (last_ms_tick32 within 250ms of lii) -> ignored
        inp.now_mono_ms = 11_000;
        inp.now_tick32 = 11_000;
        inp.lii_tick32 = 10_950;
        inp.last_ms_tick32 = 10_800; // lag = 150ms <= 250ms
        assert!(!wd.evaluate(inp));

        // Cursor-moved advance -> ignored
        inp.now_mono_ms = 12_000;
        inp.now_tick32 = 12_000;
        inp.lii_tick32 = 11_950;
        inp.last_ms_tick32 = 1_000;
        inp.cursor_pos = (520, 410);
        assert!(!wd.evaluate(inp));

        // Pen-active advance (pen seen <= 1500ms ago) -> ignored
        inp.now_mono_ms = 13_000;
        inp.now_tick32 = 13_000;
        inp.lii_tick32 = 12_950;
        inp.last_pen_mono_ms = 12_000; // 1000ms ago <= 1500ms
        assert!(!wd.evaluate(inp));

        // Stale LII (> 1500ms older than now_tick32) -> ignored
        inp.now_mono_ms = 16_000;
        inp.now_tick32 = 16_000;
        inp.lii_tick32 = 14_400; // 1600ms old > 1500ms
        inp.last_pen_mono_ms = 0;
        assert!(!wd.evaluate(inp));

        // First genuine quiet-mouse LII advance at t = 17_000 -> strike 1 (does NOT trigger yet)
        inp.now_mono_ms = 17_000;
        inp.now_tick32 = 17_000;
        inp.lii_tick32 = 16_950;
        assert!(!wd.evaluate(inp));

        // Second advance only 400ms later (< 500ms spacing) -> does NOT trigger
        inp.now_mono_ms = 17_400;
        inp.now_tick32 = 17_400;
        inp.lii_tick32 = 17_350;
        assert!(!wd.evaluate(inp));

        // Wait past the 10s correlation window -> old strike 1 expires, so t = 28_000 is fresh strike 1
        inp.now_mono_ms = 28_000;
        inp.now_tick32 = 28_000;
        inp.lii_tick32 = 27_950;
        assert!(!wd.evaluate(inp));

        // Second spaced advance 900ms after fresh strike 1 (>= 500ms within 10s) -> triggers!
        inp.now_mono_ms = 28_900;
        inp.now_tick32 = 28_900;
        inp.lii_tick32 = 28_850;
        assert!(wd.evaluate(inp));

        // Verify 32-bit GetTickCount() wraparound across u32::MAX -> 0 works cleanly
        let mut wd_wrap = WinKbHookWatchdog::new();
        let mut wrap_inp = base_watchdog_input(50_000);
        wrap_inp.last_kb_tick32 = u32::MAX - 5_000;
        wrap_inp.last_ms_tick32 = u32::MAX - 5_000;
        wrap_inp.now_tick32 = u32::MAX - 100;
        wrap_inp.lii_tick32 = u32::MAX - 200;
        assert!(!wd_wrap.evaluate(wrap_inp)); // baseline

        wrap_inp.now_mono_ms = 51_000;
        wrap_inp.now_tick32 = 900; // wrapped past u32::MAX!
        wrap_inp.lii_tick32 = 800;
        assert!(!wd_wrap.evaluate(wrap_inp)); // strike 1

        wrap_inp.now_mono_ms = 51_900;
        wrap_inp.now_tick32 = 1_800;
        wrap_inp.lii_tick32 = 1_700;
        assert!(wd_wrap.evaluate(wrap_inp)); // strike 2 -> triggers across rollover!
    }

    #[test]
    fn win_kb_watchdog_exponential_cooldown_backs_off_and_resets_after_real_kb_tick() {
        let mut wd = WinKbHookWatchdog::new();
        let mut inp = base_watchdog_input(10_000);
        inp.live_unseen_key_down = true;

        // Attempt 1 fires immediately at t = 10_000 -> cooldown becomes 15s
        assert!(wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 15_000);

        // Blocked at +14_999ms, fires Attempt 2 at +15_000ms (t = 25_000) -> cooldown becomes 30s
        inp.now_mono_ms = 24_999;
        inp.now_tick32 = 24_999;
        assert!(!wd.evaluate(inp));
        inp.now_mono_ms = 25_000;
        inp.now_tick32 = 25_000;
        assert!(wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 30_000);

        // Blocked at +29_999ms, fires Attempt 3 at +30_000ms (t = 55_000) -> cooldown becomes 60s
        inp.now_mono_ms = 54_999;
        inp.now_tick32 = 54_999;
        assert!(!wd.evaluate(inp));
        inp.now_mono_ms = 55_000;
        inp.now_tick32 = 55_000;
        assert!(wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 60_000);

        // Blocked at +59_999ms, fires Attempt 4 at +60_000ms (t = 115_000) -> cooldown caps at 120s
        inp.now_mono_ms = 114_999;
        inp.now_tick32 = 114_999;
        assert!(!wd.evaluate(inp));
        inp.now_mono_ms = 115_000;
        inp.now_tick32 = 115_000;
        assert!(wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 120_000);

        // Blocked at +119_999ms, fires Attempt 5 at +120_000ms (t = 235_000) -> stays capped at 120s
        inp.now_mono_ms = 234_999;
        inp.now_tick32 = 234_999;
        assert!(!wd.evaluate(inp));
        inp.now_mono_ms = 235_000;
        inp.now_tick32 = 235_000;
        assert!(wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 120_000);

        // Real keyboard hook tick arrives at t = 240_000 -> resets backoff back to 15s!
        inp.live_unseen_key_down = false;
        inp.now_mono_ms = 240_000;
        inp.now_tick32 = 240_000;
        inp.last_kb_tick32 = 240_000;
        inp.lii_tick32 = 240_000;
        assert!(!wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 15_000);

        // If hook dies again at t = 250_000 (15s after t = 235_000), it fires immediately under 15s
        // cooldown instead of waiting 120s!
        inp.live_unseen_key_down = true;
        inp.now_mono_ms = 250_000;
        inp.now_tick32 = 250_000;
        assert!(wd.evaluate(inp));
        assert_eq!(wd.current_cooldown_ms(), 15_000);
    }

    #[test]
    fn ctrl_and_alt_vk_classifiers_cover_generic_left_and_right_keys() {
        assert!(is_ctrl_vk(0x11));
        assert!(is_ctrl_vk(0xA2));
        assert!(is_ctrl_vk(0xA3));
        assert!(!is_ctrl_vk(0x12));
        assert!(!is_ctrl_vk(0x41));

        assert!(is_alt_vk(0x12));
        assert!(is_alt_vk(0xA4));
        assert!(is_alt_vk(0xA5));
        assert!(!is_alt_vk(0x11));
    }

    #[test]
    fn windows_display_sleep_tracker_handles_lock_monitor_off_and_suspend_transitions() {
        let mut tr = WindowsDisplaySleepTracker::new();
        assert!(!tr.is_sleeping());

        // Lock screen triggers sleep once; monitor turning off while locked does not double-fire
        assert_eq!(tr.on_session_lock(), Some(true));
        assert!(tr.is_sleeping());
        assert_eq!(tr.on_monitor_power(true), None);
        assert!(tr.is_sleeping());

        // Monitor wakes on lock screen (still locked -> stay sleeping)
        assert_eq!(tr.on_monitor_power(false), None);
        assert!(tr.is_sleeping());

        // User unlocks -> wakes cleanly
        assert_eq!(tr.on_session_unlock(), Some(false));
        assert!(!tr.is_sleeping());

        // Idle monitor timeout off -> sleeps; monitor back on -> wakes
        assert_eq!(tr.on_monitor_power(true), Some(true));
        assert_eq!(tr.on_monitor_power(false), Some(false));

        // System suspend + resume cycle
        assert_eq!(tr.on_system_suspend(), Some(true));
        assert_eq!(tr.on_system_resume(), Some(false));
        assert!(!tr.is_sleeping());
    }

    #[test]
    fn windows_display_power_guid_accepts_win7_and_win10_guids() {
        assert!(is_display_power_setting_guid(&GUID_CONSOLE_DISPLAY_STATE));
        assert!(is_display_power_setting_guid(&GUID_MONITOR_POWER_ON));
        assert!(!is_display_power_setting_guid(&[0u8; 16]));
    }

}
