//! Independent pop-out chat/call windows anchored to the main session core.

pub(crate) use campfire_tauri_core::popout::{
    normalize_popout_kind, popout_dimensions_for_kind, sanitize_popout_id, sanitize_popout_title,
    validate_popout_scope, validate_stream_frame_data_url, MAX_POPOUT_KEY_LEN, MAX_POPOUT_MSG_LEN,
    MAX_POPOUT_SYNC_BYTES, MAX_STREAM_FRAME_BYTES,
};
use campfire_tauri_core::store::{PopoutScopeEntry, PopoutScopeState};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, WebviewUrl, WebviewWindowBuilder};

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
    streamer_identity: Option<String>,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    let safe_id = sanitize_popout_id(&popout_id);
    if safe_id.is_empty() {
        return Err("Invalid pop-out id".into());
    }
    validate_popout_scope(&account_key, &channel_id)?;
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
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(route.into()))
        .title(&display_title)
        .inner_size(init_w, init_h)
        .min_inner_size(min_w, min_h);
    if let Err(err) = campfire_tauri_core::webview_guard::apply_webview_guards(builder).build() {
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
    validate_popout_scope(&account_key, &channel_id)?;
    let serialized = serde_json::to_string(&payload)
        .map_err(|e| format!("Invalid sync payload: {e}"))?;
    if serialized.len() > MAX_POPOUT_SYNC_BYTES {
        return Err("Pop-out sync payload exceeds maximum size".into());
    }
    let raw_payload = serde_json::value::RawValue::from_string(serialized)
        .map_err(|e| format!("Invalid sync payload: {e}"))?;
    let labels = scope_state.labels_for_scope(&account_key, &channel_id, None, None);
    for label in labels {
        if scope_state
            .get_entry(&label)
            .map_or(false, |e| e.kind != "stream")
        {
            let _ = app.emit_to(&label, "popout-sync", &raw_payload);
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
