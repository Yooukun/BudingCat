use semver::Version;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const RELEASES_URL: &str = "https://github.com/Yooukun/BudingCat/releases";
const API_PATH: &str = "/repos/Yooukun/BudingCat/releases/latest";
const MAX_RESPONSE: usize = 2 * 1024 * 1024;
const UNAVAILABLE: &str = "release_unavailable";
static CACHED: Mutex<Option<UpdateInfo>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub asset_size: Option<u64>,
    pub notes_summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: &'static str,
    pub message: String,
    pub info: Option<UpdateInfo>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<Asset>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    size: u64,
}

fn release_page_allowed(url: &str) -> bool {
    url == RELEASES_URL
        || url
            .strip_prefix(&format!("{RELEASES_URL}/tag/"))
            .is_some_and(|tag| {
                !tag.is_empty()
                    && tag != "."
                    && tag != ".."
                    && tag.bytes().all(|c| c.is_ascii_alphanumeric() || b"-._+".contains(&c))
            })
}

fn read_release(raw: &[u8], current: &str, platform: &str) -> Option<UpdateInfo> {
    let release: Release = serde_json::from_slice(raw).ok()?;
    let latest = Version::parse(release.tag_name.strip_prefix('v').unwrap_or(&release.tag_name)).ok()?;
    let installed = Version::parse(current).ok()?;
    let has_update = !release.draft && !release.prerelease && latest.pre.is_empty()
        && latest.cmp_precedence(&installed).is_gt();
    let release_url = if release_page_allowed(&release.html_url) {
        release.html_url
    } else {
        RELEASES_URL.to_owned()
    };
    let expected = match platform {
        "macos-arm64" => format!("BudingCat-{latest}-macOS-arm64.zip"),
        "windows-x64" => format!("BudingCat_{latest}_x64-setup.exe"),
        _ => String::new(),
    };
    let asset = release.assets.into_iter().find(|asset| {
        asset.size > 0 && asset.name == expected
            && asset.browser_download_url == format!("{RELEASES_URL}/download/{}/{}", release.tag_name, asset.name)
    });
    let (asset_name, download_url, asset_size) = asset.map_or((None, None, None), |asset| {
        (Some(asset.name), Some(asset.browser_download_url), Some(asset.size))
    });
    let notes_summary = release.body.unwrap_or_default().lines()
        .map(str::trim).filter(|line| !line.is_empty()).take(3)
        .map(|line| line.chars().take(160).collect::<String>()).collect::<Vec<_>>().join("\n");
    Some(UpdateInfo {
        current_version: current.to_owned(),
        latest_version: latest.to_string(),
        has_update,
        release_url,
        asset_name,
        download_url,
        asset_size,
        notes_summary,
    })
}

pub fn cached_update_info() -> Option<UpdateInfo> {
    CACHED.lock().unwrap().clone()
}

pub fn check_latest_update(app: &AppHandle) -> Result<UpdateInfo, String> {
    let platform = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "macos-arm64"
    } else if cfg!(all(windows, target_arch = "x86_64")) {
        "windows-x64"
    } else {
        ""
    };
    let info = fetch_release()
        .and_then(|raw| read_release(&raw, CURRENT_VERSION, platform))
        .ok_or_else(|| UNAVAILABLE.to_owned())?;
    let changed = {
        let mut cache = CACHED.lock().unwrap();
        let changed = cache.as_ref().is_some_and(|previous| previous.has_update) != info.has_update
            || (info.has_update && cache.as_ref().is_none_or(|previous| previous.latest_version != info.latest_version));
        *cache = Some(info.clone());
        changed
    };
    if changed {
        crate::tray::refresh_tray_menu(app);
        let _ = app.emit("budingcat-update-available", &info);
    }
    Ok(info)
}

pub fn schedule_startup_check(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        let _ = check_latest_update(&app);
    });
}

#[cfg(target_os = "macos")]
fn fetch_release() -> Option<Vec<u8>> {
    let output = std::process::Command::new("/usr/bin/curl")
        .args(["--disable", "--silent", "--fail", "--max-time", "8", "--connect-timeout", "3",
            "--max-filesize", &MAX_RESPONSE.to_string(), "--user-agent", &format!("BudingCat/{CURRENT_VERSION}"),
            "--header", "Accept: application/vnd.github+json", &format!("https://api.github.com{API_PATH}")])
        .output().ok()?;
    (output.status.success() && output.stdout.len() <= MAX_RESPONSE).then_some(output.stdout)
}

#[cfg(windows)]
fn fetch_release() -> Option<Vec<u8>> {
    use std::{ffi::c_void, ptr::{null, null_mut}, time::{Duration, Instant}};
    use windows_sys::Win32::Networking::WinHttp::*;
    struct Handle(*mut c_void);
    impl Handle {
        fn new(ptr: *mut c_void) -> Option<Self> { (!ptr.is_null()).then_some(Self(ptr)) }
    }
    impl Drop for Handle {
        fn drop(&mut self) { unsafe { WinHttpCloseHandle(self.0); } }
    }
    let wide = |value: &str| value.encode_utf16().chain(std::iter::once(0)).collect::<Vec<_>>();
    let deadline = Instant::now() + Duration::from_secs(8);
    unsafe {
        let session = Handle::new(WinHttpOpen(wide(&format!("BudingCat/{CURRENT_VERSION}")).as_ptr(),
            WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, null(), null(), 0))?;
        if WinHttpSetTimeouts(session.0, 1600, 2000, 1600, 2000) == 0 { return None; }
        let connection = Handle::new(WinHttpConnect(session.0, wide("api.github.com").as_ptr(), 443, 0))?;
        let request = Handle::new(WinHttpOpenRequest(connection.0, wide("GET").as_ptr(),
            wide(API_PATH).as_ptr(), null(), null(), null(), WINHTTP_FLAG_SECURE))?;
        let redirect_policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        if WinHttpSetOption(request.0, WINHTTP_OPTION_REDIRECT_POLICY, (&redirect_policy as *const u32).cast(),
            std::mem::size_of::<u32>() as u32) == 0 { return None; }
        let headers = wide("Accept: application/vnd.github+json\r\n");
        if WinHttpSendRequest(request.0, headers.as_ptr(), (headers.len() - 1) as u32, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(request.0, null_mut()) == 0 { return None; }
        let mut status = 0u32;
        let mut status_len = std::mem::size_of::<u32>() as u32;
        if WinHttpQueryHeaders(request.0, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, null(),
            (&mut status as *mut u32).cast(), &mut status_len, null_mut()) == 0 || status != 200 { return None; }
        let mut body = Vec::new();
        let mut chunk = [0u8; 8192];
        while Instant::now() < deadline {
            let mut read = 0;
            if WinHttpReadData(request.0, chunk.as_mut_ptr().cast(), chunk.len() as u32, &mut read) == 0 { return None; }
            if read == 0 { return Some(body); }
            if body.len() + read as usize > MAX_RESPONSE { return None; }
            body.extend_from_slice(&chunk[..read as usize]);
        }
        None
    }
}

pub fn open_url_in_browser(url: &str) {
    if release_page_allowed(url) {
        open_in_browser(url);
    }
}

pub fn open_obs_in_browser(port: u16) {
    open_in_browser(&crate::obs::obs_url(port));
}

fn open_in_browser(url: &str) {
    #[cfg(windows)]
    {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op: Vec<u16> = "open\0".encode_utf16().collect();
        let target: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            ShellExecuteW(null_mut(), op.as_ptr(), target.as_ptr(), null(), null(), SW_SHOWNORMAL);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/open").arg(url).spawn();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_newer_stable_releases_are_advertised() {
        for (tag, expected) in [
            ("v0.2.1", true), ("v0.2.0", false), ("v0.1.9", false), ("v0.3.0-beta.1", false),
            ("v0.2.0+build.2", false), ("0.10.0", true),
        ] {
            let raw = serde_json::json!({"tag_name": tag, "html_url": RELEASES_URL});
            assert_eq!(read_release(raw.to_string().as_bytes(), "0.2.0", "").unwrap().has_update, expected, "{tag}");
        }
        assert!(read_release(b"{\"message\":\"Not Found\"}", "0.2.0", "").is_none());
        assert!(read_release(br#"{"tag_name":"v0.02.1","html_url":""}"#, "0.2.0", "").is_none());
    }

    #[test]
    fn selects_exact_platform_assets_and_bounds_untrusted_release_metadata() {
        let url = format!("{RELEASES_URL}/download/v0.2.1");
        let raw = serde_json::json!({
            "tag_name": "v0.2.1", "html_url": "https://github.com.evil/BudingCat", "body": "First\n\nSecond\nThird\nFourth",
            "assets": [
                {"name":"BudingCat-0.2.1-macOS-arm64.zip", "browser_download_url":"https://other.example/zip", "size":9},
                {"name":"BudingCat-0.2.1-macOS-arm64.zip", "browser_download_url":format!("{url}/BudingCat-0.2.1-macOS-arm64.zip"), "size":17},
                {"name":"BudingCat_0.2.1_x64-setup.exe", "browser_download_url":format!("{url}/BudingCat_0.2.1_x64-setup.exe"), "size":11}
            ]
        }).to_string();
        let mac = read_release(raw.as_bytes(), "0.2.0", "macos-arm64").unwrap();
        let win = read_release(raw.as_bytes(), "0.2.0", "windows-x64").unwrap();
        assert_eq!(mac.asset_size, Some(17));
        assert_eq!(win.asset_name.as_deref(), Some("BudingCat_0.2.1_x64-setup.exe"));
        assert_eq!(mac.release_url, RELEASES_URL);
        assert_eq!(mac.notes_summary, "First\nSecond\nThird");
        assert!(release_page_allowed(&format!("{RELEASES_URL}/tag/v0.2.1")));
        assert!(!release_page_allowed(&format!("{RELEASES_URL}/tag/../settings")));
    }
}
