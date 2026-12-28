//! System tray integration with graceful Linux fallback (`R-TRAY-LINUX`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

const TRAY_ID: &str = "campfire-desktop-tray";
const SCREEN_LOCK_CACHE_TTL: Duration = Duration::from_secs(2);
static SCREEN_LOCK_CACHE: Mutex<Option<(Instant, &'static str)>> = Mutex::new(None);

pub struct TrayState {
    pub available: AtomicBool,
    pub close_to_tray: AtomicBool,
    pub minimize_to_tray: AtomicBool,
}

impl Default for TrayState {
    fn default() -> Self {
        Self {
            available: AtomicBool::new(false),
            close_to_tray: AtomicBool::new(true),
            minimize_to_tray: AtomicBool::new(true),
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn init_tray(app: &AppHandle, state: &TrayState) {
    let build = (|| -> Result<(), Box<dyn std::error::Error>> {
        let show = MenuItem::with_id(app, "show", "Show Campfire Desktop", true, None::<&str>)?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let p_online =
            MenuItem::with_id(app, "presence_online", "Status: Online", true, None::<&str>)?;
        let p_idle = MenuItem::with_id(app, "presence_idle", "Status: Idle", true, None::<&str>)?;
        let p_dnd =
            MenuItem::with_id(app, "presence_dnd", "Status: Do Not Disturb", true, None::<&str>)?;
        let sep2 = PredefinedMenuItem::separator(app)?;
        let quit = MenuItem::with_id(app, "quit", "Quit Campfire Desktop", true, None::<&str>)?;

        let menu =
            Menu::with_items(app, &[&show, &sep1, &p_online, &p_idle, &p_dnd, &sep2, &quit])?;
        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .menu(&menu)
            .tooltip("Campfire Desktop")
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "show" => show_main_window(app),
                "presence_online" => {
                    let _ = app.emit_to("main", "tray-presence", "online");
                }
                "presence_idle" => {
                    let _ = app.emit_to("main", "tray-presence", "idle");
                }
                "presence_dnd" => {
                    let _ = app.emit_to("main", "tray-presence", "dnd");
                }
                "quit" => {
                    app.exit(0);
                }
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main_window(tray.app_handle());
                }
            });

        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
        let _tray = builder.build(app)?;
        Ok(())
    })();

    match build {
        Ok(()) => {
            state.available.store(true, Ordering::Relaxed);
        }
        Err(err) => {
            eprintln!("System tray unavailable (falling back to taskbar minimize): {err}");
            state.available.store(false, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn tray_is_available(state: State<'_, TrayState>) -> bool {
    state.available.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn tray_set_behavior(
    window: tauri::WebviewWindow,
    state: State<'_, TrayState>,
    minimize_to_tray: bool,
    close_to_tray: bool,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    state
        .minimize_to_tray
        .store(minimize_to_tray, Ordering::Relaxed);
    state.close_to_tray.store(close_to_tray, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn tray_set_unread_badge(
    window: tauri::WebviewWindow,
    app: AppHandle,
    count: u32,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tip = if count > 0 {
            format!("Campfire Desktop ({count} unread)")
        } else {
            "Campfire Desktop".to_string()
        };
        let _ = tray.set_tooltip(Some(&tip));
    }
    Ok(())
}

#[tauri::command]
pub fn tray_show_main(window: tauri::WebviewWindow, app: AppHandle) -> Result<(), String> {
    crate::require_main_window(&window)?;
    show_main_window(&app);
    Ok(())
}

#[tauri::command]
pub fn tray_hide_main(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, TrayState>,
) -> Result<bool, String> {
    crate::require_main_window(&window)?;
    if state.available.load(Ordering::Relaxed) {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.hide();
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn is_valid_xdg_session_id(raw: &str) -> bool {
    let s = raw.trim();
    !s.is_empty()
        && s.len() <= 64
        && !s.starts_with('-')
        && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

#[cfg(target_os = "linux")]
fn query_loginctl_locked_hint(session_id: &str) -> Option<bool> {
    if !is_valid_xdg_session_id(session_id) {
        return None;
    }
    let output = std::process::Command::new("loginctl")
        .args(["show-session", session_id.trim(), "-p", "LockedHint", "--value"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let txt = String::from_utf8_lossy(&output.stdout).trim().to_ascii_lowercase();
    match txt.as_str() {
        "yes" => Some(true),
        "no" => Some(false),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn fallback_user_session_locked() -> &'static str {
    let username = std::env::var("USER")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::process::Command::new("id")
                .args(["-un"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|s| !s.is_empty())
        });
    let Some(user) = username else {
        return "unknown";
    };
    let Ok(output) = std::process::Command::new("loginctl")
        .args(["list-sessions", "--no-legend"])
        .output()
    else {
        return "unknown";
    };
    if !output.status.success() {
        return "unknown";
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut saw_verified = false;
    for line in stdout.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 3 {
            continue;
        }
        let sid = cols[0];
        let row_user = cols[2];
        if row_user != user || !is_valid_xdg_session_id(sid) {
            continue;
        }
        if let Some(locked) = query_loginctl_locked_hint(sid) {
            if locked {
                return "locked";
            }
            saw_verified = true;
        }
    }
    if saw_verified {
        "unlocked"
    } else {
        "unknown"
    }
}

fn probe_screen_locked_uncached() -> &'static str {
    #[cfg(target_os = "linux")]
    {
        if let Ok(session_id) = std::env::var("XDG_SESSION_ID") {
            let trimmed = session_id.trim();
            if is_valid_xdg_session_id(trimmed) {
                if let Some(locked) = query_loginctl_locked_hint(trimmed) {
                    return if locked { "locked" } else { "unlocked" };
                }
            }
        }
        return fallback_user_session_locked();
    }
    #[cfg(not(target_os = "linux"))]
    {
        "unknown"
    }
}

#[tauri::command]
pub async fn is_screen_locked() -> String {
    if let Ok(guard) = SCREEN_LOCK_CACHE.lock() {
        if let Some((at, val)) = *guard {
            if at.elapsed() < SCREEN_LOCK_CACHE_TTL {
                return val.to_string();
            }
        }
    }
    let state = tokio::task::spawn_blocking(probe_screen_locked_uncached)
        .await
        .unwrap_or("unknown");
    if let Ok(mut guard) = SCREEN_LOCK_CACHE.lock() {
        *guard = Some((Instant::now(), state));
    }
    state.to_string()
}
