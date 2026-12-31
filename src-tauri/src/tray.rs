//! System tray integration with graceful Linux fallback (`R-TRAY-LINUX`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

const TRAY_ID: &str = "campfire-desktop-tray";

pub struct TrayState {
    pub available: AtomicBool,
    pub close_to_tray: AtomicBool,
    pub minimize_to_tray: AtomicBool,
    pub toggle_mode_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

impl Default for TrayState {
    fn default() -> Self {
        Self {
            available: AtomicBool::new(false),
            close_to_tray: AtomicBool::new(true),
            minimize_to_tray: AtomicBool::new(true),
            toggle_mode_item: Mutex::new(None),
        }
    }
}

fn toggle_mode_label(mode: crate::windows::UiMode) -> &'static str {
    match mode {
        crate::windows::UiMode::Pager => "Switch to Desktop Mode",
        crate::windows::UiMode::Desktop => "Switch to Pager Mode",
    }
}

pub fn update_tray_ui_mode(state: &TrayState, mode: crate::windows::UiMode) {
    if let Ok(guard) = state.toggle_mode_item.lock() {
        if let Some(ref item) = *guard {
            let _ = item.set_text(toggle_mode_label(mode));
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit_to("main", "main-window-visibility", true);
    }
}

pub fn init_tray(app: &AppHandle, state: &TrayState, initial_mode: crate::windows::UiMode) {
    let build = (|| -> Result<(), Box<dyn std::error::Error>> {
        let show = MenuItem::with_id(app, "show", "Show Campfire Desktop", true, None::<&str>)?;
        let toggle_mode = MenuItem::with_id(
            app,
            "toggle_ui_mode",
            toggle_mode_label(initial_mode),
            true,
            None::<&str>,
        )?;
        if let Ok(mut guard) = state.toggle_mode_item.lock() {
            *guard = Some(toggle_mode.clone());
        }
        let sep1 = PredefinedMenuItem::separator(app)?;
        let p_online =
            MenuItem::with_id(app, "presence_online", "Status: Online", true, None::<&str>)?;
        let p_idle = MenuItem::with_id(app, "presence_idle", "Status: Idle", true, None::<&str>)?;
        let p_dnd =
            MenuItem::with_id(app, "presence_dnd", "Status: Do Not Disturb", true, None::<&str>)?;
        let sep2 = PredefinedMenuItem::separator(app)?;
        let quit = MenuItem::with_id(app, "quit", "Quit Campfire Desktop", true, None::<&str>)?;

        let menu = Menu::with_items(
            app,
            &[
                &show,
                &toggle_mode,
                &sep1,
                &p_online,
                &p_idle,
                &p_dnd,
                &sep2,
                &quit,
            ],
        )?;
        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .menu(&menu)
            .tooltip("Campfire Desktop")
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "show" => show_main_window(app),
                "toggle_ui_mode" => {
                    show_main_window(app);
                    let _ = app.emit_to("main", "ui-mode-toggle-requested", ());
                }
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
            let _ = app.emit_to("main", "main-window-visibility", false);
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
pub(crate) use campfire_tauri_core::screen_lock::is_valid_xdg_session_id;

#[tauri::command]
pub async fn is_screen_locked() -> String {
    campfire_tauri_core::screen_lock::get_screen_lock_state()
        .await
        .to_string()
}
