use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

fn default_cat_breed() -> String {
    "buding".to_string()
}

fn default_mcp_enabled() -> bool {
    true
}

fn default_privacy_password_guard() -> bool {
    true
}

fn default_expression_hotkeys() -> bool {
    true
}

pub fn default_pause_hotkey() -> String {
    "Alt+Shift+P".to_string()
}

/// Canonicalizes a user-configured global Pause/Resume hotkey string (e.g. `"Ctrl+Alt+P"`,
/// `"Alt+Shift+P"`, `"F9"`, or `""` when disabled). Returns `""` if disabled or invalid.
pub fn normalize_pause_hotkey(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("off")
    {
        return String::new();
    }
    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut has_shift = false;
    let mut key: Option<String> = None;

    for part in trimmed.split('+') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        let lower = token.to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" | "cmd" | "command" | "meta" | "super" => {
                has_ctrl = true;
                continue;
            }
            "alt" | "option" | "opt" => {
                has_alt = true;
                continue;
            }
            "shift" => {
                has_shift = true;
                continue;
            }
            _ => {}
        }
        if key.is_some() {
            return String::new();
        }
        let canonical = canonicalize_hotkey_key(&lower);
        if canonical.is_none() {
            return String::new();
        }
        key = canonical;
    }

    let Some(k) = key else {
        return String::new();
    };
    let is_standalone_safe = matches!(
        k.as_str(),
        "F1" | "F2"
            | "F3"
            | "F4"
            | "F5"
            | "F6"
            | "F7"
            | "F8"
            | "F9"
            | "F10"
            | "F11"
            | "F12"
            | "Pause"
            | "ScrollLock"
    );
    if !is_standalone_safe && !has_ctrl && !has_alt && !has_shift {
        return String::new();
    }

    let mut out: Vec<&str> = Vec::with_capacity(4);
    if has_ctrl {
        out.push("Ctrl");
    }
    if has_alt {
        out.push("Alt");
    }
    if has_shift {
        out.push("Shift");
    }
    out.push(&k);
    out.join("+")
}

fn canonicalize_hotkey_key(lower: &str) -> Option<String> {
    if lower.len() == 1 {
        let ch = lower.chars().next()?;
        if ch.is_ascii_alphabetic() {
            return Some(ch.to_ascii_uppercase().to_string());
        }
        if ch.is_ascii_digit() {
            return Some(ch.to_string());
        }
    }
    if let Some(rest) = lower.strip_prefix("key") {
        if rest.len() == 1 && rest.chars().next()?.is_ascii_alphabetic() {
            return Some(rest.to_ascii_uppercase());
        }
    }
    if let Some(rest) = lower.strip_prefix("digit") {
        if rest.len() == 1 && rest.chars().next()?.is_ascii_digit() {
            return Some(rest.to_string());
        }
    }
    if let Some(rest) = lower.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u8>() {
            if (1..=12).contains(&n) {
                return Some(format!("F{n}"));
            }
        }
    }
    let named = match lower {
        "pause" => "Pause",
        "scrolllock" | "scroll" => "ScrollLock",
        "insert" | "ins" => "Insert",
        "delete" | "del" => "Delete",
        "home" => "Home",
        "end" => "End",
        "pageup" | "pgup" => "PageUp",
        "pagedown" | "pgdn" => "PageDown",
        "space" | "spacebar" => "Space",
        "backquote" | "`" | "~" => "Backquote",
        "minus" | "-" => "Minus",
        "equal" | "=" => "Equal",
        "bracketleft" | "[" => "BracketLeft",
        "bracketright" | "]" => "BracketRight",
        "semicolon" | ";" => "Semicolon",
        "quote" | "'" => "Quote",
        "comma" | "," => "Comma",
        "period" | "." => "Period",
        "slash" | "/" => "Slash",
        "backslash" | "\\" => "Backslash",
        _ => return None,
    };
    Some(named.to_string())
}

/// Parses a normalized hotkey spec into `(ctrl, alt, shift, win_vk)` for OS registration & matching.
pub fn parse_pause_hotkey_vk(raw: &str) -> Option<(bool, bool, bool, u32)> {
    let norm = normalize_pause_hotkey(raw);
    if norm.is_empty() {
        return None;
    }
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut vk: Option<u32> = None;
    for part in norm.split('+') {
        match part {
            "Ctrl" => ctrl = true,
            "Alt" => alt = true,
            "Shift" => shift = true,
            k => {
                vk = hotkey_key_to_win_vk(k);
            }
        }
    }
    Some((ctrl, alt, shift, vk?))
}

fn hotkey_key_to_win_vk(key: &str) -> Option<u32> {
    if key.len() == 1 {
        let b = key.as_bytes()[0];
        if b.is_ascii_uppercase() || b.is_ascii_digit() {
            return Some(u32::from(b));
        }
    }
    if let Some(rest) = key.strip_prefix('F') {
        if let Ok(n) = rest.parse::<u32>() {
            if (1..=12).contains(&n) {
                return Some(0x70 + (n - 1));
            }
        }
    }
    let code = match key {
        "Pause" => 0x13,
        "ScrollLock" => 0x91,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "Home" => 0x24,
        "End" => 0x23,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "Space" => 0x20,
        "Backquote" => 0xC0,
        "Minus" => 0xBD,
        "Equal" => 0xBB,
        "BracketLeft" => 0xDB,
        "BracketRight" => 0xDD,
        "Semicolon" => 0xBA,
        "Quote" => 0xDE,
        "Comma" => 0xBC,
        "Period" => 0xBE,
        "Slash" => 0xBF,
        "Backslash" => 0xDC,
        _ => return None,
    };
    Some(code)
}

fn default_autostart() -> bool {
    false
}

pub(crate) const DEFAULT_MCP_PORT: u16 = 27431;
pub(crate) const DEFAULT_OBS_PORT: u16 = 27432;

pub(crate) fn default_mcp_port() -> u16 {
    DEFAULT_MCP_PORT
}

fn default_obs_enabled() -> bool {
    false
}

fn default_obs_port() -> u16 {
    DEFAULT_OBS_PORT
}

pub(crate) fn normalize_obs_port(port: u16, mcp_port: u16) -> u16 {
    let mcp_port = if mcp_port == 0 { DEFAULT_MCP_PORT } else { mcp_port };
    if port != 0 && port != mcp_port {
        port
    } else if mcp_port == DEFAULT_OBS_PORT {
        DEFAULT_OBS_PORT + 1
    } else {
        DEFAULT_OBS_PORT
    }
}

#[test]
fn obs_never_defaults_to_the_companion_listener() {
    assert_eq!(normalize_obs_port(0, 0), DEFAULT_OBS_PORT);
    assert_eq!(normalize_obs_port(DEFAULT_MCP_PORT, DEFAULT_MCP_PORT), DEFAULT_OBS_PORT);
    assert_eq!(normalize_obs_port(DEFAULT_OBS_PORT, DEFAULT_OBS_PORT), DEFAULT_OBS_PORT + 1);
    assert_eq!(normalize_obs_port(31000, DEFAULT_MCP_PORT), 31000);
}

fn default_obs_hide_pet() -> bool {
    false
}

pub fn default_opacity() -> f64 {
    1.0
}

pub fn normalize_opacity(raw: f64) -> f64 {
    if !raw.is_finite() {
        return default_opacity();
    }
    let normalized = if raw >= 10.0 && raw <= 100.0 {
        raw / 100.0
    } else {
        raw
    };
    normalized.clamp(0.20, 1.0)
}

pub fn default_sound_volume() -> f64 {
    1.0
}

pub fn normalize_sound_volume(raw: f64) -> f64 {
    if !raw.is_finite() {
        return default_sound_volume();
    }
    let normalized = if raw >= 10.0 && raw <= 100.0 {
        raw / 100.0
    } else {
        raw
    };
    normalized.clamp(0.0, 1.0)
}

fn default_live_chroma_color() -> String {
    "blue".to_string()
}

pub fn normalize_live_chroma_color(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "green" => "green".to_string(),
        "magenta" => "magenta".to_string(),
        _ => "blue".to_string(),
    }
}

pub fn default_collar_color() -> String {
    "none".to_string()
}

pub fn normalize_collar_color(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "red" => "red".to_string(),
        "blue" => "blue".to_string(),
        "pink" => "pink".to_string(),
        "green" => "green".to_string(),
        _ => "none".to_string(),
    }
}

pub fn default_cat_tag_name_for_locale(cat_id: &str, locale: &str) -> &'static str {
    let is_zh = locale
        .trim()
        .replace('_', "-")
        .to_ascii_lowercase()
        .split('-')
        .next()
        .is_some_and(|primary| primary == "zh");
    match (cat_id, is_zh) {
        ("buding", true) => "布丁",
        ("danjuan", true) => "蛋卷",
        ("danzai", true) => "蛋仔",
        ("buding", false) => "Buding",
        ("danjuan", false) => "Danjuan",
        ("danzai", false) => "Danzai",
        _ => "",
    }
}

#[allow(dead_code)]
pub fn default_cat_tag_name(cat_id: &str) -> &'static str {
    default_cat_tag_name_for_locale(cat_id, "zh-CN")
}

pub fn normalize_name_tag_text(raw: &str) -> String {
    let collapsed = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    collapsed.chars().take(8).collect()
}

pub fn default_name_tag_material() -> String {
    "silver".to_string()
}

pub fn normalize_name_tag_material(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "gold" => "gold".to_string(),
        "silver" => "silver".to_string(),
        "rose" => "rose".to_string(),
        "cobalt" => "cobalt".to_string(),
        "obsidian" => "obsidian".to_string(),
        "cream" => "cream".to_string(),
        "crimson" => "crimson".to_string(),
        _ => "silver".to_string(),
    }
}

fn default_name_tag_shape() -> String { "cat".into() }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CatNameTagEntry {
    #[serde(default = "default_name_tag_shape")]
    pub shape: String,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_name_tag_material")]
    pub material: String,
}

pub fn normalize_cat_name_tags(
    raw: BTreeMap<String, CatNameTagEntry>,
) -> BTreeMap<String, CatNameTagEntry> {
    let mut out = BTreeMap::new();
    for (k, v) in raw {
        if out.len() >= 128 {
            break;
        }
        let id = k.trim().to_string();
        if id.is_empty() {
            continue;
        }
        out.insert(
            id,
            CatNameTagEntry {
                shape: if v.shape == "fish" { v.shape } else { default_name_tag_shape() },
                hidden: v.hidden,
                name: normalize_name_tag_text(&v.name),
                material: normalize_name_tag_material(&v.material),
            },
        );
    }
    out
}

pub fn default_headphone_mode() -> String {
    "off".to_string()
}

pub fn normalize_headphone_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "auto" => "auto".to_string(),
        "on" => "on".to_string(),
        _ => "off".to_string(),
    }
}

pub fn normalize_pointer_device(raw: &str) -> String {
    match raw {
        "mouse" | "trackpad" | "tablet" => raw.to_string(),
        _ => String::new(),
    }
}

pub fn default_tablet_mode() -> String {
    "auto".to_string()
}

pub fn normalize_tablet_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "mouse" => "mouse".to_string(),
        "tablet" => "tablet".to_string(),
        _ => "auto".to_string(),
    }
}

pub fn default_gamepad_mode() -> String {
    "auto".to_string()
}

pub fn normalize_gamepad_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "off" => "off".to_string(),
        "on" => "on".to_string(),
        _ => "auto".to_string(),
    }
}

pub fn default_eye_gaze_mode() -> String {
    "screen".to_string()
}

pub fn normalize_eye_gaze_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "window" => "window".to_string(),
        _ => "screen".to_string(),
    }
}

pub fn normalize_ui_style(value: &str) -> String {
    if value == "native" { "native" } else { "storybook" }.into()
}

pub fn default_ui_style() -> String { normalize_ui_style("") }
fn default_treat_toast_enabled() -> bool { true }

pub fn default_app_theme() -> String {
    "dark".to_string()
}

pub fn normalize_bubble_theme(raw: &str) -> String {
    if matches!(raw, "ui" | "system") { "ui".into() } else { normalize_app_theme(raw) }
}

pub fn normalize_app_theme(raw: &str) -> String {
    match raw.trim() {
        "light" => "light".to_string(),
        "system" => "system".to_string(),
        _ => default_app_theme(),
    }
}

pub fn default_hover_fade_mode() -> String {
    "off".to_string()
}

pub fn normalize_hover_fade_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ctrl" => "ctrl".to_string(),
        "locked" => "locked".to_string(),
        _ => "off".to_string(),
    }
}

pub fn default_obs_eye_anchor() -> String {
    "center".to_string()
}

pub fn normalize_obs_eye_anchor(raw: &str) -> String {
    let norm: String = raw
        .trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .replace('_', "-");
    match norm.as_str() {
        "bottom-left" | "bottomleft" | "lower-left" | "lowerleft" | "bl" => {
            "bottom-left".to_string()
        }
        "bottom-right" | "bottomright" | "lower-right" | "lowerright" | "br" => {
            "bottom-right".to_string()
        }
        "top-left" | "topleft" | "upper-left" | "upperleft" | "tl" => "top-left".to_string(),
        "top-right" | "topright" | "upper-right" | "upperright" | "tr" => "top-right".to_string(),
        "left" | "mid-left" | "middle-left" | "l" => "left".to_string(),
        "right" | "mid-right" | "middle-right" | "r" => "right".to_string(),
        "top" | "top-center" | "top-middle" | "t" => "top".to_string(),
        "bottom" | "bottom-center" | "bottom-middle" | "b" => "bottom".to_string(),
        _ => "center".to_string(),
    }
}

pub fn default_fps_cap() -> u16 {
    0
}

pub fn normalize_fps_cap(raw: u16) -> u16 {
    match raw {
        30 => 30,
        60 => 60,
        _ => 0,
    }
}

pub fn default_language() -> String {
    "auto".to_string()
}

pub fn default_treat_flavor() -> String {
    "tuna".to_string()
}

pub fn normalize_treat_flavor(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "chicken" => "chicken".to_string(),
        "salmon" => "salmon".to_string(),
        "bonito" => "bonito".to_string(),
        "lobster" => "lobster".to_string(),
        _ => "tuna".to_string(),
    }
}

pub fn normalize_language(raw: &str) -> String {
    crate::i18n::normalize_language_setting(raw)
}

pub fn default_keyboard_layout() -> String {
    if cfg!(feature = "layout-108") {
        "108".to_string()
    } else if cfg!(target_os = "macos") {
        "macbook".to_string()
    } else {
        "65".to_string()
    }
}

pub fn normalize_keyboard_layout(raw: &str) -> String {
    match raw.trim() {
        "108" => "108".to_string(),
        "98" => "98".to_string(),
        "macbook" => "macbook".to_string(),
        _ => "65".to_string(),
    }
}

pub fn default_keyboard_orientation() -> String {
    "cat".to_string()
}

pub fn normalize_keyboard_orientation(raw: &str) -> String {
    if raw.trim() == "viewer" {
        "viewer".to_string()
    } else {
        "cat".to_string()
    }
}

pub fn default_tail_key_mode() -> String {
    "smart".to_string()
}

pub fn normalize_tail_key_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "custom" => "custom".to_string(),
        "edge" => "edge".to_string(),
        "off" => "off".to_string(),
        _ => "smart".to_string(),
    }
}

pub fn default_tail_key_ids() -> Vec<String> {
    vec![
        "enter".to_string(),
        "space".to_string(),
        "bs".to_string(),
        "esc".to_string(),
    ]
}

pub fn normalize_tail_key_ids(raw: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(raw.len().min(120));
    for item in raw {
        let clean: String = item
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .take(24)
            .collect();
        if !clean.is_empty() && !out.contains(&clean) {
            out.push(clean);
            if out.len() >= 120 {
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DeskSkins {
    pub keyboard: String,
    pub macbook: String,
    pub mouse: String,
    pub trackpad: String,
    pub tablet: String,
    pub gamepad: String,
    pub headphones: String,
}

impl Default for DeskSkins {
    fn default() -> Self {
        Self {
            keyboard: "camp".into(),
            macbook: String::new(),
            mouse: "pro-x2".into(),
            trackpad: "glass".into(),
            tablet: "charcoal".into(),
            gamepad: "xbe".into(),
            headphones: "silver".into(),
        }
    }
}

impl DeskSkins {
    pub fn normalize(&mut self, legacy_white: bool) {
        for (value, device, layout, fallback) in [
            (&mut self.keyboard, "keyboard", "65", "camp"),
            (&mut self.macbook, "keyboard", "macbook", if legacy_white { "mac-silver" } else { "mac-black" }),
            (&mut self.mouse, "mouse", "", "pro-x2"),
            (&mut self.trackpad, "trackpad", "", "glass"),
            (&mut self.tablet, "tablet", "", "charcoal"),
            (&mut self.gamepad, "gamepad", "", "xbe"),
            (&mut self.headphones, "headphones", "", "silver"),
        ] {
            if crate::desk_skins::resolve(device, value, layout).is_none() {
                *value = fallback.to_string();
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub x: Option<i32>,
    pub y: Option<i32>,
    #[cfg(any(target_os = "macos", test))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac_origin_x: Option<f64>,
    #[cfg(any(target_os = "macos", test))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac_origin_y: Option<f64>,
    #[cfg(target_os = "macos")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_id: Option<String>,
    #[cfg(windows)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows_display_id: Option<String>,
    pub scale: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    pub always_on_top: bool,
    #[serde(default)]
    pub yield_on_fullscreen: bool,
    pub click_through_locked: bool,
    pub show_key_bubbles: bool,
    pub sound_enabled: bool,
    #[serde(default)]
    pub idle_purr_enabled: bool,
    #[serde(default)]
    pub typing_sound_enabled: bool,
    #[serde(default = "default_sound_volume")]
    pub sound_volume: f64,
    #[serde(default)]
    pub sound_muted: bool,
    #[serde(default = "default_expression_hotkeys")]
    pub expression_hotkeys: bool,
    #[serde(default = "default_pause_hotkey")]
    pub pause_hotkey: String,
    #[serde(default = "default_autostart")]
    pub autostart: bool,
    #[serde(default)]
    pub autostart_admin: bool,
    #[serde(default = "default_cat_breed")]
    pub cat_breed: String,
    #[serde(default = "default_mcp_enabled")]
    pub mcp_enabled: bool,
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    #[serde(default = "default_keyboard_layout")]
    pub keyboard_layout: String,
    #[serde(default)]
    pub trackpad_enabled: bool,
    pub pointer_device: String,
    #[serde(default)]
    pub white_keyboard: bool,
    #[serde(default)]
    pub desk_skins: DeskSkins,
    #[serde(default = "default_keyboard_orientation")]
    pub keyboard_orientation: String,
    #[serde(default = "default_privacy_password_guard")]
    pub privacy_password_guard: bool,
    #[serde(default = "default_tail_key_mode")]
    pub tail_key_mode: String,
    #[serde(default = "default_tail_key_ids")]
    pub tail_key_ids: Vec<String>,
    #[serde(default = "default_obs_enabled")]
    pub obs_enabled: bool,
    #[serde(default = "default_obs_port")]
    pub obs_port: u16,
    #[serde(default = "default_obs_hide_pet")]
    pub obs_hide_pet: bool,
    #[serde(default = "default_obs_eye_anchor")]
    pub obs_eye_anchor: String,
    #[serde(default)]
    pub live_capture_enabled: bool,
    #[serde(default = "default_live_chroma_color")]
    pub live_chroma_color: String,
    #[serde(default)]
    pub live_hide_pet: bool,
    #[serde(default = "default_collar_color")]
    pub collar_color: String,
    #[serde(default)]
    pub cat_name_tags: BTreeMap<String, CatNameTagEntry>,
    #[serde(default = "default_headphone_mode")]
    pub headphone_mode: String,
    #[serde(default = "default_tablet_mode")]
    pub tablet_mode: String,
    #[serde(default = "default_gamepad_mode")]
    pub gamepad_mode: String,
    #[serde(default = "default_eye_gaze_mode")]
    pub eye_gaze_mode: String,
    #[serde(default = "default_hover_fade_mode")]
    pub hover_fade_mode: String,
    #[serde(default = "default_app_theme")]
    pub ui_theme: String,
    #[serde(default = "default_app_theme")]
    pub agent_bubble_theme: String,
    #[serde(default = "default_ui_style")]
    pub ui_style: String,
    #[serde(default = "default_ui_style")]
    pub agent_bubble_style: String,
    pub agent_bubble_follows_ui: bool,
    #[serde(default = "default_treat_toast_enabled")]
    pub treat_toast_enabled: bool,
    #[serde(default = "default_treat_toast_enabled")]
    pub handover_enabled: bool,
    #[serde(flatten)]
    pub treats: crate::treat_rewards::TreatLedger,
    #[serde(default = "default_fps_cap")]
    pub fps_cap: u16,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_treat_flavor")]
    pub treat_flavor: String,
    #[serde(default)]
    pub treat_fed_count: u32,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            #[cfg(any(target_os = "macos", test))]
            mac_origin_x: None,
            #[cfg(any(target_os = "macos", test))]
            mac_origin_y: None,
            #[cfg(target_os = "macos")]
            display_id: None,
            #[cfg(windows)]
            windows_display_id: None,
            scale: 0.59,
            opacity: default_opacity(),
            always_on_top: true,
            yield_on_fullscreen: false,
            click_through_locked: false,
            show_key_bubbles: false,
            sound_enabled: true,
            idle_purr_enabled: false,
            typing_sound_enabled: false,
            sound_volume: default_sound_volume(),
            sound_muted: false,
            expression_hotkeys: default_expression_hotkeys(),
            pause_hotkey: default_pause_hotkey(),
            autostart: default_autostart(),
            autostart_admin: false,
            cat_breed: default_cat_breed(),
            mcp_enabled: default_mcp_enabled(),
            mcp_port: default_mcp_port(),
            keyboard_layout: default_keyboard_layout(),
            trackpad_enabled: true,
            pointer_device: String::new(),
            white_keyboard: false,
            desk_skins: DeskSkins::default(),
            keyboard_orientation: default_keyboard_orientation(),
            privacy_password_guard: default_privacy_password_guard(),
            tail_key_mode: default_tail_key_mode(),
            tail_key_ids: default_tail_key_ids(),
            obs_enabled: default_obs_enabled(),
            obs_port: default_obs_port(),
            obs_hide_pet: default_obs_hide_pet(),
            obs_eye_anchor: default_obs_eye_anchor(),
            live_capture_enabled: false,
            live_chroma_color: default_live_chroma_color(),
            live_hide_pet: false,
            collar_color: default_collar_color(),
            cat_name_tags: BTreeMap::new(),
            headphone_mode: default_headphone_mode(),
            tablet_mode: default_tablet_mode(),
            gamepad_mode: default_gamepad_mode(),
            eye_gaze_mode: default_eye_gaze_mode(),
            hover_fade_mode: default_hover_fade_mode(),
            ui_theme: default_app_theme(),
            agent_bubble_theme: "ui".into(),
            ui_style: default_ui_style(),
            agent_bubble_style: default_ui_style(),
            agent_bubble_follows_ui: false,
            treat_toast_enabled: default_treat_toast_enabled(),
            handover_enabled: true,
            treats: Default::default(),
            fps_cap: default_fps_cap(),
            language: default_language(),
            treat_flavor: default_treat_flavor(),
            treat_fed_count: 0,
        }
    }
}

pub fn app_data_dir() -> PathBuf {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("BUDINGCAT_QA_DATA_DIRECTORY").map(PathBuf::from) {
        if path.is_absolute() {
            return path;
        }
    }
    #[cfg(windows)]
    {
        let base = std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        base.join("budingcat")
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        home.join("Library")
            .join("Application Support")
            .join("budingcat")
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let home = std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        home.join(".config").join("budingcat")
    }
}

pub fn config_path() -> PathBuf {
    app_data_dir().join("settings.json")
}

fn parse_settings(content: &str) -> serde_json::Result<AppSettings> {
    let mut json: serde_json::Value = serde_json::from_str(content)?;
    if let Some(fields) = json.as_object_mut() {
        if let Some(active_cat) = fields.remove("activeCat").filter(|value| value.is_string()) {
            fields.entry("catBreed").or_insert(active_cat);
        }
    }
    let mut settings: AppSettings = serde_json::from_value(json)?;
    settings.cat_breed = crate::cats::normalize_active_cat(&settings.cat_breed);
    Ok(settings)
}

pub fn load_settings() -> AppSettings {
    let path = config_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(mut parsed) = parse_settings(&content) {
            #[cfg(any(target_os = "macos", test))]
            {
                if parsed.mac_origin_x.is_some_and(|v| !v.is_finite()) {
                    parsed.mac_origin_x = None;
                }
                if parsed.mac_origin_y.is_some_and(|v| !v.is_finite()) {
                    parsed.mac_origin_y = None;
                }
            }
            parsed.scale = parsed.scale.clamp(0.20, 1.50);
            parsed.opacity = normalize_opacity(parsed.opacity);
            parsed.sound_volume = normalize_sound_volume(parsed.sound_volume);
            parsed.desk_skins.normalize(parsed.white_keyboard);
            parsed.pointer_device = normalize_pointer_device(&parsed.pointer_device);
            parsed.keyboard_layout = normalize_keyboard_layout(&parsed.keyboard_layout);
            parsed.tail_key_mode = normalize_tail_key_mode(&parsed.tail_key_mode);
            parsed.tail_key_ids = normalize_tail_key_ids(&parsed.tail_key_ids);
            parsed.live_chroma_color = normalize_live_chroma_color(&parsed.live_chroma_color);
            parsed.collar_color = normalize_collar_color(&parsed.collar_color);
            parsed.cat_name_tags = normalize_cat_name_tags(parsed.cat_name_tags);
            parsed.headphone_mode = normalize_headphone_mode(&parsed.headphone_mode);
            parsed.tablet_mode = normalize_tablet_mode(&parsed.tablet_mode);
            parsed.gamepad_mode = normalize_gamepad_mode(&parsed.gamepad_mode);
            parsed.eye_gaze_mode = normalize_eye_gaze_mode(&parsed.eye_gaze_mode);
            parsed.hover_fade_mode = normalize_hover_fade_mode(&parsed.hover_fade_mode);
            parsed.ui_theme = normalize_app_theme(&parsed.ui_theme);
            parsed.agent_bubble_theme = normalize_bubble_theme(&parsed.agent_bubble_theme);
            parsed.ui_style = normalize_ui_style(&parsed.ui_style);
            parsed.agent_bubble_style = if parsed.agent_bubble_follows_ui {
                parsed.ui_style.clone()
            } else {
                normalize_ui_style(&parsed.agent_bubble_style)
            };
            parsed.treats.typing_char_progress %= crate::treat_rewards::GOAL;
            parsed.treats.treat_fed_total = parsed.treats.treat_fed_total.max(parsed.treat_fed_count);
            parsed.obs_port = normalize_obs_port(parsed.obs_port, parsed.mcp_port);
            parsed.obs_eye_anchor = normalize_obs_eye_anchor(&parsed.obs_eye_anchor);
            parsed.fps_cap = normalize_fps_cap(parsed.fps_cap);
            parsed.language = normalize_language(&parsed.language);
            parsed.pause_hotkey = normalize_pause_hotkey(&parsed.pause_hotkey);
            parsed.treat_flavor = normalize_treat_flavor(&parsed.treat_flavor);
            return parsed;
        }
    }
    AppSettings::default()
}

pub fn save_settings(settings: &AppSettings) {
    let _ = try_save_settings(settings);
}

pub fn try_save_settings(settings: &AppSettings) -> std::io::Result<()> {
    static NEXT_WRITE: AtomicUsize = AtomicUsize::new(0);
    let path = config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(std::io::Error::other)?;
    let write_id = NEXT_WRITE.fetch_add(1, Ordering::Relaxed);
    let temporary_path = path.with_extension(format!("json.{}.{write_id}.tmp", std::process::id()));
    let result = fs::write(&temporary_path, json).and_then(|()| fs::rename(&temporary_path, path));
    if result.is_err() {
        let _ = fs::remove_file(temporary_path);
    }
    result
}

#[cfg(windows)]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    let value_name = to_wide("BudingCat");

    unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if status != 0 {
            return Err(format!("RegOpenKeyExW failed with code {}", status));
        }

        let result = if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .to_string();
            let quoted = format!("\"{}\"", exe);
            let data = to_wide(&quoted);
            let byte_len = (data.len() * std::mem::size_of::<u16>()) as u32;
            let st = RegSetValueExW(
                hkey,
                value_name.as_ptr(),
                0,
                REG_SZ,
                data.as_ptr() as *const u8,
                byte_len,
            );
            if st == 0 {
                Ok(())
            } else {
                Err(format!("RegSetValueExW failed with code {}", st))
            }
        } else {
            let _ = RegDeleteValueW(hkey, value_name.as_ptr());
            Ok(())
        };

        RegCloseKey(hkey);
        result
    }
}

#[cfg(target_os = "macos")]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let agents_dir = PathBuf::from(home).join("Library").join("LaunchAgents");
    let plist_path = agents_dir.join("com.budingcat.desktop.plist");

    if enabled {
        fs::create_dir_all(&agents_dir).map_err(|e| e.to_string())?;
        let exe = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.budingcat.desktop</string>
    <key>ProgramArguments</key>
    <array>
        <string>{}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
"#,
            exe
        );
        fs::write(plist_path, plist).map_err(|e| e.to_string())
    } else {
        if plist_path.exists() {
            let _ = fs::remove_file(plist_path);
        }
        Ok(())
    }
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn set_windows_autostart(_enabled: bool) -> Result<(), String> {
    Err("Autostart is available on macOS and Windows".to_string())
}

#[cfg(windows)]
pub fn create_desktop_shortcut() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_str = exe_path.to_string_lossy().replace('\'', "''");
    let work_dir = exe_path
        .parent()
        .map(|p| p.to_string_lossy().replace('\'', "''"))
        .unwrap_or_default();

    let script = format!(
        "$desktop = [Environment]::GetFolderPath('Desktop'); \
         $lnk = Join-Path $desktop 'BudingCat.lnk'; \
         $ws = New-Object -ComObject WScript.Shell; \
         $s = $ws.CreateShortcut($lnk); \
         $s.TargetPath = '{exe}'; \
         $s.WorkingDirectory = '{wd}'; \
         $s.IconLocation = '{exe},0'; \
         $s.Description = 'BudingCat Desktop Companion'; \
         $s.Save(); \
         Write-Output $lnk",
        exe = exe_str,
        wd = work_dir,
    );

    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed to invoke PowerShell: {}", e))?;

    if output.status.success() {
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(path)
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if err.is_empty() {
            "Failed to create desktop shortcut".to_string()
        } else {
            err
        })
    }
}

#[cfg(not(windows))]
pub fn create_desktop_shortcut() -> Result<String, String> {
    Ok("Desktop shortcut is managed via Applications on this OS".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_key_mode_normalizes_safely() {
        assert_eq!(normalize_tail_key_mode("smart"), "smart");
        assert_eq!(normalize_tail_key_mode(" CUSTOM "), "custom");
        assert_eq!(normalize_tail_key_mode("edge"), "edge");
        assert_eq!(normalize_tail_key_mode("OFF"), "off");
        assert_eq!(normalize_tail_key_mode("invalid"), "smart");
    }

    #[test]
    fn tail_key_ids_dedupes_and_sanitizes() {
        let raw = vec![
            "Enter".to_string(),
            " enter ".to_string(),
            "NP_0".to_string(),
            "bad-key!$".to_string(),
            "".to_string(),
        ];
        assert_eq!(
            normalize_tail_key_ids(&raw),
            vec!["enter".to_string(), "np_0".to_string(), "badkey".to_string()]
        );
    }

    #[test]
    fn legacy_settings_json_deserializes_with_tail_defaults() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.tail_key_mode, "smart");
        assert_eq!(parsed.tail_key_ids, default_tail_key_ids());
        assert!(!parsed.typing_sound_enabled);
    }

    #[test]
    fn typing_sound_enabled_round_trips_camel_case() {
        let raw = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "typingSoundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(raw).expect("settings with typingSoundEnabled should parse");
        assert!(parsed.typing_sound_enabled);

        let serialized = serde_json::to_value(&parsed).expect("settings should serialize");
        assert_eq!(serialized.get("typingSoundEnabled").and_then(|v| v.as_bool()), Some(true));

        let round_tripped: AppSettings = serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.typing_sound_enabled);
    }

    #[test]
    fn fps_cap_normalizes_auto_60_and_30_modes() {
        assert_eq!(default_fps_cap(), 0);
        assert_eq!(normalize_fps_cap(0), 0);
        assert_eq!(normalize_fps_cap(60), 60);
        assert_eq!(normalize_fps_cap(30), 30);
        assert_eq!(normalize_fps_cap(120), 0);
        assert_eq!(normalize_fps_cap(45), 0);
    }

    #[test]
    fn live_capture_defaults_normalize_and_round_trip() {
        // Legacy JSON missing liveCapture* fields deserializes with safe defaults
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!(!parsed.live_capture_enabled);
        assert_eq!(parsed.live_chroma_color, "blue");
        assert!(!parsed.live_hide_pet);

        // Normalization accepts blue / green / magenta case-insensitively and defaults to blue
        assert_eq!(normalize_live_chroma_color("blue"), "blue");
        assert_eq!(normalize_live_chroma_color(" GREEN "), "green");
        assert_eq!(normalize_live_chroma_color("MaGeNtA"), "magenta");
        assert_eq!(normalize_live_chroma_color("red"), "blue");
        assert_eq!(normalize_live_chroma_color(""), "blue");

        // CamelCase round-trip
        let mut s = AppSettings::default();
        s.live_capture_enabled = true;
        s.live_chroma_color = normalize_live_chroma_color("MAGENTA");
        s.live_hide_pet = true;

        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("liveCaptureEnabled").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert_eq!(
            serialized.get("liveChromaColor").and_then(|v| v.as_str()),
            Some("magenta")
        );
        assert_eq!(
            serialized.get("liveHidePet").and_then(|v| v.as_bool()),
            Some(true)
        );

        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.live_capture_enabled);
        assert_eq!(round_tripped.live_chroma_color, "magenta");
        assert!(round_tripped.live_hide_pet);
    }

    #[test]
    fn opacity_defaults_normalize_and_round_trip() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!((parsed.opacity - 1.0).abs() < 1e-6);

        assert!((normalize_opacity(0.65) - 0.65).abs() < 1e-6);
        assert!((normalize_opacity(65.0) - 0.65).abs() < 1e-6);
        assert!((normalize_opacity(0.05) - 0.20).abs() < 1e-6);
        assert!((normalize_opacity(1.8) - 1.0).abs() < 1e-6);
        assert!((normalize_opacity(150.0) - 1.0).abs() < 1e-6);
        assert!((normalize_opacity(f64::NAN) - 1.0).abs() < 1e-6);

        let mut s = AppSettings::default();
        s.opacity = normalize_opacity(0.55);
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(serialized.get("opacity").and_then(|v| v.as_f64()), Some(0.55));
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!((round_tripped.opacity - 0.55).abs() < 1e-6);
    }

    #[test]
    fn sound_volume_and_mute_defaults_normalize_and_round_trip() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!((parsed.sound_volume - 1.0).abs() < 1e-6);
        assert!(!parsed.sound_muted);
        assert!(!parsed.idle_purr_enabled);

        assert!((normalize_sound_volume(0.0) - 0.0).abs() < 1e-6);
        assert!((normalize_sound_volume(0.65) - 0.65).abs() < 1e-6);
        assert!((normalize_sound_volume(65.0) - 0.65).abs() < 1e-6);
        assert!((normalize_sound_volume(-0.2) - 0.0).abs() < 1e-6);
        assert!((normalize_sound_volume(1.8) - 1.0).abs() < 1e-6);
        assert!((normalize_sound_volume(150.0) - 1.0).abs() < 1e-6);
        assert!((normalize_sound_volume(f64::NAN) - 1.0).abs() < 1e-6);

        let mut s = AppSettings::default();
        assert!(!s.idle_purr_enabled);
        s.idle_purr_enabled = true;
        s.sound_volume = normalize_sound_volume(0.42);
        s.sound_muted = true;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(serialized.get("idlePurrEnabled").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(serialized.get("soundVolume").and_then(|v| v.as_f64()), Some(0.42));
        assert_eq!(serialized.get("soundMuted").and_then(|v| v.as_bool()), Some(true));
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.idle_purr_enabled);
        assert!((round_tripped.sound_volume - 0.42).abs() < 1e-6);
        assert!(round_tripped.sound_muted);
    }

    #[test]
    fn layout_98_and_yield_on_fullscreen_round_trip() {
        assert_eq!(normalize_keyboard_layout("65"), "65");
        assert_eq!(normalize_keyboard_layout("98"), "98");
        assert_eq!(normalize_keyboard_layout(" 98 "), "98");
        assert_eq!(normalize_keyboard_layout("108"), "108");
        assert_eq!(normalize_keyboard_layout("unknown"), "65");

        let mut s = AppSettings::default();
        assert!(!s.yield_on_fullscreen);
        s.keyboard_layout = normalize_keyboard_layout("98");
        s.yield_on_fullscreen = true;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("keyboardLayout").and_then(|v| v.as_str()),
            Some("98")
        );
        assert_eq!(
            serialized.get("yieldOnFullscreen").and_then(|v| v.as_bool()),
            Some(true)
        );
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert_eq!(round_tripped.keyboard_layout, "98");
        assert!(round_tripped.yield_on_fullscreen);
    }

    #[test]
    fn autostart_admin_defaults_false_and_round_trips() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": true
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!(parsed.autostart);
        assert!(!parsed.autostart_admin);

        let mut s = AppSettings::default();
        assert!(!s.autostart);
        assert!(!s.autostart_admin);
        // Existing user settings.json with explicit autostart=false must stay false across upgrades
        let existing_off = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed_off: AppSettings =
            serde_json::from_str(existing_off).expect("existing off json should parse");
        assert!(!parsed_off.autostart);
        s.autostart = true;
        s.autostart_admin = true;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("autostartAdmin").and_then(|v| v.as_bool()),
            Some(true)
        );
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.autostart);
        assert!(round_tripped.autostart_admin);
    }

    #[test]
    fn m4_style_treat_and_pointer_settings_roundtrip_and_migrate() {
        let mut settings: AppSettings = serde_json::from_value(serde_json::json!({
            "treatFedCount": 3, "whiteKeyboard": true
        })).unwrap();
        assert_eq!(settings.ui_style, "storybook");
        assert_eq!(settings.agent_bubble_style, "storybook");
        assert!(settings.handover_enabled && settings.treat_toast_enabled);
        assert_eq!(settings.treats.treat_inventory.chicken, 1);
        settings.desk_skins.normalize(settings.white_keyboard);
        assert_eq!(settings.desk_skins.macbook, "mac-silver");
        settings.ui_style = normalize_ui_style("native");
        settings.agent_bubble_style = normalize_ui_style("invalid");
        settings.pointer_device = normalize_pointer_device("tablet");
        settings.treats.add_chars(506, || "lobster");
        let value = serde_json::to_value(&settings).unwrap();
        assert_eq!(value["typingCharProgress"], 6);
        assert_eq!(value["typingCharTotal"], 506);
        assert_eq!(value["treatInventory"]["lobster"], 1);
        assert!(value.get("treats").is_none());
        assert_eq!(serde_json::from_value::<AppSettings>(value).unwrap(), settings);
    }

    #[test]
    fn treat_flavor_and_fed_count_defaults_and_round_trip() {
        assert_eq!(normalize_treat_flavor("tuna"), "tuna");
        assert_eq!(normalize_treat_flavor("CHICKEN"), "chicken");
        assert_eq!(normalize_treat_flavor(" salmon "), "salmon");
        assert_eq!(normalize_treat_flavor("bonito"), "bonito");
        assert_eq!(normalize_treat_flavor("lobster"), "lobster");
        assert_eq!(normalize_treat_flavor(" LOBSTER "), "lobster");
        assert_eq!(normalize_treat_flavor("invalid"), "tuna");

        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.treat_flavor, "tuna");
        assert_eq!(parsed.treat_fed_count, 0);

        let mut s = AppSettings::default();
        s.treat_flavor = normalize_treat_flavor("salmon");
        s.treat_fed_count = 7;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("treatFlavor").and_then(|v| v.as_str()),
            Some("salmon")
        );
        assert_eq!(
            serialized.get("treatFedCount").and_then(|v| v.as_u64()),
            Some(7)
        );
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert_eq!(round_tripped.treat_flavor, "salmon");
        assert_eq!(round_tripped.treat_fed_count, 7);
    }

    #[test]
    fn pause_hotkey_normalizes_parses_and_round_trips() {
        assert_eq!(default_pause_hotkey(), "Alt+Shift+P");
        assert_eq!(normalize_pause_hotkey("shift+alt+p"), "Alt+Shift+P");
        assert_eq!(normalize_pause_hotkey("ctrl + alt + KeyH"), "Ctrl+Alt+H");
        assert_eq!(normalize_pause_hotkey("f9"), "F9");
        assert_eq!(normalize_pause_hotkey("a"), "");
        assert_eq!(normalize_pause_hotkey("off"), "");
        assert_eq!(normalize_pause_hotkey(""), "");
        assert_eq!(parse_pause_hotkey_vk("Alt+Shift+P"), Some((false, true, true, 0x50)));
        assert_eq!(parse_pause_hotkey_vk("Ctrl+F9"), Some((true, false, false, 0x78)));
        assert_eq!(parse_pause_hotkey_vk(""), None);

        let mut s = AppSettings::default();
        assert_eq!(s.pause_hotkey, "Alt+Shift+P");
        s.pause_hotkey = normalize_pause_hotkey("ctrl+shift+k");
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["pauseHotkey"].as_str(), Some("Ctrl+Shift+K"));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert_eq!(back.pause_hotkey, "Ctrl+Shift+K");
    }

    #[test]
    fn eye_gaze_mode_defaults_screen_and_round_trips() {
        assert_eq!(default_eye_gaze_mode(), "screen");
        assert_eq!(normalize_eye_gaze_mode("window"), "window");
        assert_eq!(normalize_eye_gaze_mode(" WINDOW "), "window");
        assert_eq!(normalize_eye_gaze_mode("screen"), "screen");
        assert_eq!(normalize_eye_gaze_mode("unknown"), "screen");

        let mut s = AppSettings::default();
        assert_eq!(s.eye_gaze_mode, "screen");
        s.eye_gaze_mode = normalize_eye_gaze_mode("window");
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["eyeGazeMode"].as_str(), Some("window"));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert_eq!(back.eye_gaze_mode, "window");
    }

    #[test]
    fn default_keyboard_layout_uses_macbook_on_macos() {
        let expected = if cfg!(feature = "layout-108") {
            "108"
        } else if cfg!(target_os = "macos") {
            "macbook"
        } else {
            "65"
        };
        assert_eq!(default_keyboard_layout(), expected);
        assert_eq!(AppSettings::default().keyboard_layout, expected);
    }

    #[test]
    fn legacy_settings_keep_supported_values_and_resolve_removed_cats() {
        let ids: Vec<_> = crate::cats::builtin_cats().into_iter().map(|cat| cat.id).collect();
        assert_eq!(ids, ["buding", "danjuan", "danzai"]);

        for id in ["black", "banban", "ragdoll", "orange-tabby", "calico", "tuxedo", "siamese", "dafeiyu"] {
            let value = serde_json::json!({
                "activeCat": id,
                "renderMode": {"old": "3d"},
                "fishing": [1, 2, 3],
                "goldCrown": true,
                "keyboardLayout": "108",
                "soundVolume": 0.42,
                "treatFedCount": 8
            });
            let settings = parse_settings(&value.to_string()).unwrap();
            assert_eq!(settings.cat_breed, "buding");
            assert_eq!(settings.keyboard_layout, "108");
            assert_eq!(settings.sound_volume, 0.42);
            assert_eq!(settings.treat_fed_count, 8);
        }

        let current = parse_settings(r#"{"catBreed":"danjuan","activeCat":"black"}"#).unwrap();
        assert_eq!(current.cat_breed, "danjuan");
        let legacy = parse_settings(r#"{"activeCat":"danzai"}"#).unwrap();
        assert_eq!(legacy.cat_breed, "danzai");
    }

    #[test]
    fn name_tag_normalizes_and_round_trips() {
        assert_eq!(default_collar_color(), "none");
        assert_eq!(default_name_tag_material(), "silver");
        assert_eq!(default_cat_tag_name("buding"), "布丁");
        assert_eq!(default_cat_tag_name_for_locale("danjuan", "en-US"), "Danjuan");
        assert_eq!(default_cat_tag_name_for_locale("danzai", "zh-TW"), "蛋仔");
        assert_eq!(default_cat_tag_name_for_locale("custom-cat", "en-US"), "");
        assert_eq!(normalize_name_tag_text("  小煤球  "), "小煤球");
        assert_eq!(normalize_name_tag_text("  Mi   Bao  "), "Mi Bao");
        assert_eq!(normalize_name_tag_text("一二三四五六七八九十"), "一二三四五六七八");
        assert_eq!(normalize_name_tag_material(" GOLD "), "gold");
        assert_eq!(normalize_name_tag_material("crimson"), "crimson");
        assert_eq!(normalize_name_tag_material("unknown"), "silver");

        let mut s = AppSettings::default();
        assert_eq!(s.collar_color, "none");
        assert!(s.cat_name_tags.is_empty());
        s.cat_name_tags.insert(
            "buding".to_string(),
            CatNameTagEntry {
                shape: "fish".into(),
                hidden: true,
                name: normalize_name_tag_text(" 布丁 "),
                material: normalize_name_tag_material("silver"),
            },
        );
        s.cat_name_tags.insert(
            "danjuan".to_string(),
            CatNameTagEntry {
                shape: "fish".into(),
                hidden: false,
                name: normalize_name_tag_text(" 蛋卷 "),
                material: normalize_name_tag_material("rose"),
            },
        );
        s.cat_name_tags.insert(
            "   ".to_string(),
            CatNameTagEntry {
                shape: "fish".into(),
                hidden: false,
                name: "ignored".to_string(),
                material: "gold".to_string(),
            },
        );
        s.cat_name_tags = normalize_cat_name_tags(s.cat_name_tags);
        assert!(!s.cat_name_tags.contains_key(""));
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["catNameTags"]["buding"]["name"].as_str(), Some("布丁"));
        assert_eq!(saved["catNameTags"]["danjuan"]["material"].as_str(), Some("rose"));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert!(back.cat_name_tags["buding"].hidden);
        assert_eq!(back.cat_name_tags["buding"].shape, "fish");
        let legacy: CatNameTagEntry = serde_json::from_str(r#"{"name":"布丁"}"#).unwrap();
        assert!(!legacy.hidden);
        assert_eq!(legacy.shape, "cat");
        assert_eq!(back.cat_name_tags.get("buding").unwrap().name, "布丁");
        assert_eq!(back.cat_name_tags.get("danjuan").unwrap().material, "rose");
    }

    #[test]
    fn hover_fade_mode_normalizes_and_defaults_to_off() {
        assert_eq!(default_hover_fade_mode(), "off");
        assert_eq!(normalize_hover_fade_mode("ctrl"), "ctrl");
        assert_eq!(normalize_hover_fade_mode(" CTRL "), "ctrl");
        assert_eq!(normalize_hover_fade_mode("locked"), "locked");
        assert_eq!(normalize_hover_fade_mode("LOCKED"), "locked");
        assert_eq!(normalize_hover_fade_mode("off"), "off");
        assert_eq!(normalize_hover_fade_mode("invalid"), "off");
        assert_eq!(normalize_hover_fade_mode(""), "off");

        let s = AppSettings::default();
        assert_eq!(s.hover_fade_mode, "off");
        let mut json_val = serde_json::to_value(&s).unwrap();
        assert_eq!(json_val["hoverFadeMode"].as_str(), Some("off"));
        json_val.as_object_mut().unwrap().remove("hoverFadeMode");
        let legacy: AppSettings = serde_json::from_value(json_val).unwrap();
        assert_eq!(legacy.hover_fade_mode, "off");
    }

    #[test]
    fn obs_eye_anchor_normalizes_aliases_and_defaults_to_center() {
        assert_eq!(default_obs_eye_anchor(), "center");
        assert_eq!(normalize_obs_eye_anchor("bottom-left"), "bottom-left");
        assert_eq!(normalize_obs_eye_anchor(" BL "), "bottom-left");
        assert_eq!(normalize_obs_eye_anchor("bottom_right"), "bottom-right");
        assert_eq!(normalize_obs_eye_anchor("top left"), "top-left");
        assert_eq!(normalize_obs_eye_anchor("TR"), "top-right");
        assert_eq!(normalize_obs_eye_anchor("left"), "left");
        assert_eq!(normalize_obs_eye_anchor("right"), "right");
        assert_eq!(normalize_obs_eye_anchor("top"), "top");
        assert_eq!(normalize_obs_eye_anchor("bottom"), "bottom");
        assert_eq!(normalize_obs_eye_anchor("invalid"), "center");

        let s = AppSettings::default();
        assert_eq!(s.obs_eye_anchor, "center");
        let mut json_val = serde_json::to_value(&s).unwrap();
        assert_eq!(json_val["obsEyeAnchor"].as_str(), Some("center"));
        json_val.as_object_mut().unwrap().remove("obsEyeAnchor");
        let legacy: AppSettings = serde_json::from_value(json_val).unwrap();
        assert_eq!(legacy.obs_eye_anchor, "center");
    }
}
