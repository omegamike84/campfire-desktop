//! Independent pop-out chat/call windows anchored to the main session core.

use campfire_tauri_core::store::PopoutScopeState;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, WebviewUrl, WebviewWindowBuilder};

const MAX_POPOUT_TITLE_LEN: usize = 80;
const MAX_POPOUT_KEY_LEN: usize = 256;
const MAX_POPOUT_MSG_LEN: usize = 32_768;

#[derive(Default)]
pub struct WindowLayoutState {
    pub last_full_size: Mutex<Option<(f64, f64)>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutReadyPayload {
    account_key: String,
    channel_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutSendPayload {
    account_key: String,
    channel_id: String,
    text: String,
}

pub(crate) fn sanitize_popout_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect()
}

pub(crate) fn sanitize_popout_title(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter_map(|c| {
            if matches!(c, '\n' | '\r' | '\t') {
                Some(' ')
            } else if c.is_control()
                || matches!(
                    c,
                    '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}'
                )
            {
                None
            } else {
                Some(c)
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let bounded: String = collapsed.chars().take(MAX_POPOUT_TITLE_LEN).collect();
    if bounded.is_empty() {
        "Chat".to_string()
    } else {
        bounded
    }
}

#[tauri::command]
pub fn set_main_window_layout_mode(
    window: tauri::WebviewWindow,
    state: State<'_, WindowLayoutState>,
    compact: bool,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let current = window
        .inner_size()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
        .unwrap_or((1280.0, 800.0));

    if compact {
        if current.0 > 780.0 {
            if let Ok(mut saved) = state.last_full_size.lock() {
                *saved = Some(current);
            }
        }
        let target_h = current.1.clamp(540.0, 900.0);
        let _ = window.set_min_size(Some(LogicalSize::new(720.0, 540.0)));
        let _ = window.set_size(LogicalSize::new(760.0, target_h));
    } else {
        let saved = state.last_full_size.lock().ok().and_then(|g| *g);
        let _ = window.set_min_size(Some(LogicalSize::new(720.0, 540.0)));
        let (target_w, target_h) = match saved {
            Some((w, h)) => (w.max(960.0), h.max(640.0)),
            None if current.0 < 960.0 => (1280.0, current.1.max(800.0)),
            None => (current.0.max(960.0), current.1.max(640.0)),
        };
        if current.0 < 960.0 || saved.is_some() {
            let _ = window.set_size(LogicalSize::new(target_w, target_h));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn open_popout_window(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    popout_id: String,
    title: String,
    account_key: String,
    channel_id: String,
    kind: String,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    let safe_id = sanitize_popout_id(&popout_id);
    if safe_id.is_empty() {
        return Err("Invalid pop-out id".into());
    }
    if account_key.trim().is_empty()
        || channel_id.trim().is_empty()
        || account_key.len() > MAX_POPOUT_KEY_LEN
        || channel_id.len() > MAX_POPOUT_KEY_LEN
    {
        return Err("Invalid pop-out conversation scope".into());
    }
    let safe_title = sanitize_popout_title(&title);
    let label = format!("popout-{safe_id}");
    if let Some(existing) = app.get_webview_window(&label) {
        scope_state.register(label, account_key, channel_id);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    scope_state.register(label.clone(), account_key.clone(), channel_id.clone());
    let encoded_ak =
        url::form_urlencoded::byte_serialize(account_key.as_bytes()).collect::<String>();
    let encoded_ch =
        url::form_urlencoded::byte_serialize(channel_id.as_bytes()).collect::<String>();
    let encoded_kind = url::form_urlencoded::byte_serialize(kind.as_bytes()).collect::<String>();
    let encoded_title =
        url::form_urlencoded::byte_serialize(safe_title.as_bytes()).collect::<String>();
    let route = format!(
        "index.html?popout=1&accountKey={encoded_ak}&channelId={encoded_ch}&kind={encoded_kind}&title={encoded_title}"
    );
    if let Err(err) = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(route.into()))
        .title(&safe_title)
        .inner_size(520.0, 560.0)
        .min_inner_size(340.0, 360.0)
        .build()
    {
        scope_state.unregister(&label);
        return Err(format!("Failed creating pop-out window: {err}"));
    }
    Ok(())
}

#[tauri::command]
pub fn popout_request_sync(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
) -> Result<(), String> {
    let (account_key, channel_id) = scope_state
        .get(window.label())
        .ok_or_else(|| "Unregistered pop-out window".to_string())?;
    app.emit_to(
        "main",
        "popout-ready-verified",
        VerifiedPopoutReadyPayload {
            account_key,
            channel_id,
        },
    )
    .map_err(|e| format!("Failed emitting pop-out sync request: {e}"))
}

#[tauri::command]
pub fn popout_send_message(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    text: String,
) -> Result<(), String> {
    let (account_key, channel_id) = scope_state
        .get(window.label())
        .ok_or_else(|| "Unregistered pop-out window".to_string())?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Message cannot be empty".into());
    }
    if trimmed.len() > MAX_POPOUT_MSG_LEN {
        return Err("Message exceeds maximum length".into());
    }
    app.emit_to(
        "main",
        "popout-send-verified",
        VerifiedPopoutSendPayload {
            account_key,
            channel_id,
            text: trimmed.to_string(),
        },
    )
    .map_err(|e| format!("Failed sending pop-out message: {e}"))
}
