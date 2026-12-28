//! Independent pop-out chat/call windows anchored to the main session core.

use campfire_tauri_core::store::{PopoutScopeEntry, PopoutScopeState};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, WebviewUrl, WebviewWindowBuilder};

const MAX_POPOUT_TITLE_LEN: usize = 80;
const MAX_POPOUT_KEY_LEN: usize = 256;
const MAX_POPOUT_MSG_LEN: usize = 32_768;
const MAX_POPOUT_SYNC_BYTES: usize = 1024 * 1024;
pub(crate) const MAX_STREAM_FRAME_BYTES: usize = 512 * 1024;

#[derive(Default)]
pub struct WindowLayoutState {
    pub last_full_size: Mutex<Option<(f64, f64)>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutReadyPayload {
    account_key: String,
    channel_id: String,
    kind: String,
    streamer_identity: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutSendPayload {
    account_key: String,
    channel_id: String,
    text: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamSyncPayload {
    account_key: String,
    channel_id: String,
    streamer_identity: Option<String>,
    streamer_name: Option<String>,
    active: bool,
    frame_data_url: Option<String>,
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

pub(crate) fn popout_dimensions_for_kind(kind: &str) -> (f64, f64, f64, f64) {
    if kind == "stream" {
        (960.0, 580.0, 480.0, 320.0)
    } else {
        (520.0, 560.0, 340.0, 360.0)
    }
}

pub(crate) fn normalize_popout_kind(kind: &str) -> &'static str {
    match kind.trim() {
        "stream" => "stream",
        "dm" => "dm",
        "group_dm" => "group_dm",
        _ => "channel",
    }
}

pub(crate) fn validate_stream_frame_data_url(url: &str) -> Result<(), String> {
    if url.len() > MAX_STREAM_FRAME_BYTES {
        return Err("Stream frame exceeds maximum allowed size".into());
    }
    if !url.starts_with("data:image/jpeg;base64,")
        && !url.starts_with("data:image/png;base64,")
        && !url.starts_with("data:image/webp;base64,")
    {
        return Err("Unsupported stream frame format".into());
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
    streamer_identity: Option<String>,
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
    let clean_streamer = streamer_identity
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(ref s) = clean_streamer {
        if s.len() > MAX_POPOUT_KEY_LEN {
            return Err("Invalid streamer identity".into());
        }
    }
    let norm_kind = normalize_popout_kind(&kind);
    let safe_title = sanitize_popout_title(&title);
    let display_title = if norm_kind == "stream" && safe_title == "Chat" {
        "Stream".to_string()
    } else {
        safe_title
    };
    let entry = PopoutScopeEntry {
        account_key: account_key.clone(),
        channel_id: channel_id.clone(),
        kind: norm_kind.to_string(),
        streamer_identity: if norm_kind == "stream" {
            clean_streamer.clone()
        } else {
            None
        },
    };
    let label = format!("popout-{safe_id}");
    if let Some(existing) = app.get_webview_window(&label) {
        scope_state.register_entry(label, entry);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    scope_state.register_entry(label.clone(), entry);
    let encoded_ak =
        url::form_urlencoded::byte_serialize(account_key.as_bytes()).collect::<String>();
    let encoded_ch =
        url::form_urlencoded::byte_serialize(channel_id.as_bytes()).collect::<String>();
    let encoded_kind = url::form_urlencoded::byte_serialize(norm_kind.as_bytes()).collect::<String>();
    let encoded_title =
        url::form_urlencoded::byte_serialize(display_title.as_bytes()).collect::<String>();
    let mut route = format!(
        "index.html?popout=1&accountKey={encoded_ak}&channelId={encoded_ch}&kind={encoded_kind}&title={encoded_title}"
    );
    if norm_kind == "stream" {
        if let Some(ref sid) = clean_streamer {
            let encoded_sid =
                url::form_urlencoded::byte_serialize(sid.as_bytes()).collect::<String>();
            route.push_str("&streamerIdentity=");
            route.push_str(&encoded_sid);
        }
    }
    let (init_w, init_h, min_w, min_h) = popout_dimensions_for_kind(norm_kind);
    if let Err(err) = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(route.into()))
        .title(&display_title)
        .inner_size(init_w, init_h)
        .min_inner_size(min_w, min_h)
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
    let entry = scope_state
        .get_entry(window.label())
        .ok_or_else(|| "Unregistered pop-out window".to_string())?;
    app.emit_to(
        "main",
        "popout-ready-verified",
        VerifiedPopoutReadyPayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            kind: entry.kind,
            streamer_identity: entry.streamer_identity,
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
    let entry = scope_state
        .get_entry(window.label())
        .ok_or_else(|| "Unregistered pop-out window".to_string())?;
    if entry.kind == "stream" {
        return Err("Stream pop-out is read-only".into());
    }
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
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            text: trimmed.to_string(),
        },
    )
    .map_err(|e| format!("Failed sending pop-out message: {e}"))
}

#[tauri::command]
pub fn popout_emit_sync(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    account_key: String,
    channel_id: String,
    payload: serde_json::Value,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    if account_key.trim().is_empty()
        || channel_id.trim().is_empty()
        || account_key.len() > MAX_POPOUT_KEY_LEN
        || channel_id.len() > MAX_POPOUT_KEY_LEN
    {
        return Err("Invalid pop-out conversation scope".into());
    }
    let serialized_len = serde_json::to_vec(&payload)
        .map(|v| v.len())
        .map_err(|e| format!("Invalid sync payload: {e}"))?;
    if serialized_len > MAX_POPOUT_SYNC_BYTES {
        return Err("Pop-out sync payload exceeds maximum size".into());
    }
    let labels = scope_state.labels_for_scope(&account_key, &channel_id, None, None);
    for label in labels {
        if scope_state
            .get_entry(&label)
            .map_or(false, |e| e.kind != "stream")
        {
            let _ = app.emit_to(&label, "popout-sync", &payload);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn popout_emit_stream_sync(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    account_key: String,
    channel_id: String,
    streamer_identity: Option<String>,
    streamer_name: Option<String>,
    active: bool,
    frame_data_url: Option<String>,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    if account_key.trim().is_empty()
        || channel_id.trim().is_empty()
        || account_key.len() > MAX_POPOUT_KEY_LEN
        || channel_id.len() > MAX_POPOUT_KEY_LEN
    {
        return Err("Invalid stream pop-out scope".into());
    }
    if let Some(ref url) = frame_data_url {
        validate_stream_frame_data_url(url)?;
    }
    let clean_streamer = streamer_identity
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let clean_name = streamer_name.map(|s| sanitize_popout_title(&s));
    let labels = scope_state.labels_for_scope(
        &account_key,
        &channel_id,
        Some("stream"),
        clean_streamer.as_deref(),
    );
    let payload = StreamSyncPayload {
        account_key,
        channel_id,
        streamer_identity: clean_streamer,
        streamer_name: clean_name,
        active,
        frame_data_url,
    };
    for label in labels {
        let _ = app.emit_to(&label, "popout-stream-sync", &payload);
    }
    Ok(())
}

#[tauri::command]
pub fn windows_close_all_popouts(
    app: AppHandle,
    window: tauri::WebviewWindow,
    scope: State<'_, PopoutScopeState>,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    let mut labels = scope.all_labels();
    for label in app.webview_windows().keys() {
        if label.starts_with("popout-") && !labels.contains(label) {
            labels.push(label.clone());
        }
    }
    for label in labels {
        if !label.starts_with("popout-") {
            continue;
        }
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.close();
        }
    }
    scope.clear();
    Ok(())
}
