//! Dual-mode main window geometry persistence & independent scoped pop-out chat/stream windows.

use campfire_tauri_core::fs_stream::{
    pick_open_file_async, pick_save_file_async, ApprovedFilePathsState, PickedFileDto,
    MAX_P2P_FILE_BYTES,
};
pub(crate) use campfire_tauri_core::popout::{
    normalize_popout_kind, popout_dimensions_for_kind, sanitize_popout_id, sanitize_popout_title,
    validate_popout_scope, validate_stream_frame_data_url, MAX_POPOUT_KEY_LEN, MAX_POPOUT_MSG_LEN,
    MAX_POPOUT_SYNC_BYTES, MAX_STREAM_FRAME_BYTES,
};
use campfire_tauri_core::store::{PopoutScopeEntry, PopoutScopeState};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl,
    WebviewWindowBuilder,
};

pub const DESKTOP_MIN_SIZE: (f64, f64) = (720.0, 540.0);
pub const DESKTOP_DEFAULT_SIZE: (f64, f64) = (1280.0, 800.0);
pub const PAGER_MIN_SIZE: (f64, f64) = (360.0, 480.0);
pub const PAGER_DEFAULT_SIZE: (f64, f64) = (400.0, 640.0);

const DESKTOP_MAX_SIZE: (f64, f64) = (7680.0, 4320.0);
const PAGER_MAX_SIZE: (f64, f64) = (640.0, 2160.0);
const MAX_ABS_COORD: f64 = 16_384.0;
const MAX_POPOUT_ID_LEN: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum UiMode {
    #[default]
    Desktop,
    Pager,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WindowBounds {
    pub width: f64,
    pub height: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
}

/// Strictly non-PII window mode & geometry persistence (`app_data_dir/window_layout.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct PersistedWindowLayout {
    #[serde(default)]
    pub ui_mode: UiMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_desktop_bounds: Option<WindowBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_pager_bounds: Option<WindowBounds>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StartupUiModeDto {
    pub ui_mode: UiMode,
    pub cli_override: bool,
}

#[derive(Default)]
struct WindowLayoutInner {
    layout: PersistedWindowLayout,
    hint_path: Option<PathBuf>,
    startup_mode: UiMode,
    cli_override: bool,
}

#[derive(Default)]
pub struct WindowLayoutState {
    inner: Mutex<WindowLayoutInner>,
}

impl WindowLayoutState {
    pub fn init_from_startup(
        &self,
        hint_path: Option<PathBuf>,
        mut layout: PersistedWindowLayout,
        startup_mode: UiMode,
        cli_override: bool,
    ) {
        layout.ui_mode = startup_mode;
        if let Ok(mut guard) = self.inner.lock() {
            guard.layout = layout;
            guard.hint_path = hint_path;
            guard.startup_mode = startup_mode;
            guard.cli_override = cli_override;
        }
    }

    pub fn record_bounds_for_current_mode(&self, raw: WindowBounds) {
        if let Ok(mut guard) = self.inner.lock() {
            let mode = guard.layout.ui_mode;
            let sanitized = sanitize_bounds_for_mode(mode, Some(raw));
            match mode {
                UiMode::Desktop => guard.layout.last_desktop_bounds = Some(sanitized),
                UiMode::Pager => guard.layout.last_pager_bounds = Some(sanitized),
            }
        }
    }

    pub fn persist_now(&self) {
        let snapshot = self
            .inner
            .lock()
            .ok()
            .and_then(|g| g.hint_path.clone().map(|p| (p, g.layout.clone())));
        if let Some((path, layout)) = snapshot {
            let _ = save_window_layout(&path, &layout);
        }
    }

    #[allow(dead_code)]
    pub fn current_mode(&self) -> UiMode {
        self.inner
            .lock()
            .map(|g| g.layout.ui_mode)
            .unwrap_or(UiMode::Desktop)
    }

    pub fn startup_info(&self) -> StartupUiModeDto {
        self.inner
            .lock()
            .map(|g| StartupUiModeDto {
                ui_mode: g.startup_mode,
                cli_override: g.cli_override,
            })
            .unwrap_or(StartupUiModeDto {
                ui_mode: UiMode::Desktop,
                cli_override: false,
            })
    }
}

pub fn parse_startup_ui_mode(args: &[String], persisted: Option<UiMode>) -> (UiMode, bool) {
    for arg in args.iter().skip(1) {
        match arg.as_str() {
            "--pager" => return (UiMode::Pager, true),
            "--desktop" => return (UiMode::Desktop, true),
            _ => {}
        }
    }
    (persisted.unwrap_or(UiMode::Desktop), false)
}

pub fn min_size_for_mode(mode: UiMode) -> (f64, f64) {
    match mode {
        UiMode::Desktop => DESKTOP_MIN_SIZE,
        UiMode::Pager => PAGER_MIN_SIZE,
    }
}

fn sanitize_coord(v: Option<f64>) -> Option<f64> {
    v.filter(|c| c.is_finite() && c.abs() <= MAX_ABS_COORD)
}

pub fn sanitize_bounds_for_mode(mode: UiMode, bounds: Option<WindowBounds>) -> WindowBounds {
    let ((min_w, min_h), (def_w, def_h), (max_w, max_h)) = match mode {
        UiMode::Desktop => (DESKTOP_MIN_SIZE, DESKTOP_DEFAULT_SIZE, DESKTOP_MAX_SIZE),
        UiMode::Pager => (PAGER_MIN_SIZE, PAGER_DEFAULT_SIZE, PAGER_MAX_SIZE),
    };
    let Some(b) = bounds else {
        return WindowBounds {
            width: def_w,
            height: def_h,
            x: None,
            y: None,
        };
    };
    let width = if b.width.is_finite() {
        b.width.clamp(min_w, max_w)
    } else {
        def_w
    };
    let height = if b.height.is_finite() {
        b.height.clamp(min_h, max_h)
    } else {
        def_h
    };
    let x = sanitize_coord(b.x);
    let y = sanitize_coord(b.y);
    let (x, y) = if x.is_some() && y.is_some() {
        (x, y)
    } else {
        (None, None)
    };
    WindowBounds {
        width,
        height,
        x,
        y,
    }
}

pub fn initial_bounds_for_mode(
    layout: &PersistedWindowLayout,
    mode: UiMode,
) -> (WindowBounds, (f64, f64)) {
    let raw = match mode {
        UiMode::Desktop => layout.last_desktop_bounds,
        UiMode::Pager => layout.last_pager_bounds,
    };
    (sanitize_bounds_for_mode(mode, raw), min_size_for_mode(mode))
}

pub fn compute_mode_transition(
    layout: &mut PersistedWindowLayout,
    current: WindowBounds,
    target: UiMode,
) -> (WindowBounds, (f64, f64)) {
    let outgoing = layout.ui_mode;
    if outgoing != target {
        let saved = sanitize_bounds_for_mode(outgoing, Some(current));
        match outgoing {
            UiMode::Desktop => layout.last_desktop_bounds = Some(saved),
            UiMode::Pager => layout.last_pager_bounds = Some(saved),
        }
        layout.ui_mode = target;
    }
    initial_bounds_for_mode(layout, target)
}

pub fn load_window_layout(path: &Path) -> Option<PersistedWindowLayout> {
    let raw = fs::read_to_string(path).ok()?;
    if raw.len() > 8 * 1024 {
        return None;
    }
    serde_json::from_str(&raw).ok()
}

pub fn save_window_layout(path: &Path, layout: &PersistedWindowLayout) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating window layout directory: {e}"))?;
    }
    let bytes = serde_json::to_vec_pretty(layout)
        .map_err(|e| format!("Failed serializing window layout: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    let mut opts = fs::OpenOptions::new();
    opts.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts
        .open(&tmp)
        .map_err(|e| format!("Failed creating temp window layout: {e}"))?;
    if let Err(e) = f.write_all(&bytes).and_then(|()| f.sync_all()) {
        drop(f);
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed writing temp window layout: {e}"));
    }
    drop(f);
    fs::rename(&tmp, path).map_err(|e| format!("Failed replacing window layout: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(path) {
            let mut perms = meta.permissions();
            perms.set_mode(0o600);
            let _ = fs::set_permissions(path, perms);
        }
    }
    Ok(())
}

pub fn read_logical_bounds(window: &tauri::WebviewWindow) -> WindowBounds {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let (width, height) = window
        .inner_size()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
        .unwrap_or(DESKTOP_DEFAULT_SIZE);
    let (x, y) = window
        .outer_position()
        .ok()
        .map(|p| (Some(p.x as f64 / scale), Some(p.y as f64 / scale)))
        .unwrap_or((None, None));
    WindowBounds {
        width,
        height,
        x,
        y,
    }
}

pub fn parse_ui_mode_arg(mode: Option<&str>, compact: Option<bool>) -> Result<UiMode, String> {
    if let Some(m) = mode {
        match m.trim().to_ascii_lowercase().as_str() {
            "desktop" => Ok(UiMode::Desktop),
            "pager" => Ok(UiMode::Pager),
            other => Err(format!("Invalid layout mode: {other}")),
        }
    } else if let Some(c) = compact {
        Ok(if c { UiMode::Pager } else { UiMode::Desktop })
    } else {
        Err("Missing layout mode".into())
    }
}

// ---------------------------------------------------------------------------
// Pure Scoped Pop-Out Authorization & Validation Helpers
// ---------------------------------------------------------------------------

pub fn authorize_popout_chat_entry(
    scope: &PopoutScopeState,
    label: &str,
) -> Result<PopoutScopeEntry, String> {
    let entry = scope
        .get_entry(label)
        .ok_or_else(|| "Unregistered pop-out window".to_string())?;
    if entry.kind == "stream" {
        return Err("Stream pop-out is read-only".into());
    }
    Ok(entry)
}

pub fn validate_popout_action(kind: &str, action: &str) -> Result<&'static str, String> {
    match action.trim() {
        "start_audio_call" => {
            if kind == "channel" {
                Err("Audio calls are only available in DMs and Group DMs".into())
            } else {
                Ok("start_audio_call")
            }
        }
        "start_video_call" => Ok("start_video_call"),
        "verify_fingerprint" => Ok("verify_fingerprint"),
        "expand_desktop" => Ok("expand_desktop"),
        other => Err(format!("Unsupported pop-out action: {other}")),
    }
}

pub fn validate_popout_file_mode(kind: &str, mode: &str) -> Result<&'static str, String> {
    match mode.trim() {
        "encrypted" => Ok("encrypted"),
        "p2p" => {
            if kind != "dm" {
                Err("Direct P2P file transfers are only available in 1:1 DMs".into())
            } else {
                Ok("p2p")
            }
        }
        other => Err(format!("Unsupported pop-out file transfer mode: {other}")),
    }
}

pub fn validate_popout_identifier(raw: &str, field: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    if trimmed.len() > MAX_POPOUT_ID_LEN {
        return Err(format!("{field} exceeds maximum length"));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(format!("{field} contains invalid control characters"));
    }
    Ok(trimmed.to_string())
}

// ---------------------------------------------------------------------------
// Verified Event Payloads (Pop-Out -> Main)
// ---------------------------------------------------------------------------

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
    reply_to_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutEditPayload {
    account_key: String,
    channel_id: String,
    message_id: String,
    text: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutDeletePayload {
    account_key: String,
    channel_id: String,
    message_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutScopePayload {
    account_key: String,
    channel_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutPreviewPayload {
    account_key: String,
    channel_id: String,
    attachment_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutSaveAttachmentPayload {
    account_key: String,
    channel_id: String,
    attachment_id: String,
    save_token: String,
    filename: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutFilePickedPayload {
    account_key: String,
    channel_id: String,
    mode: String,
    picked: PickedFileDto,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPopoutActionPayload {
    account_key: String,
    channel_id: String,
    kind: String,
    action: String,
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

// ---------------------------------------------------------------------------
// Tauri Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_startup_ui_mode(
    window: tauri::WebviewWindow,
    state: State<'_, WindowLayoutState>,
) -> Result<StartupUiModeDto, String> {
    crate::require_main_window(&window)?;
    Ok(state.startup_info())
}

#[tauri::command]
pub fn set_main_window_layout_mode(
    window: tauri::WebviewWindow,
    state: State<'_, WindowLayoutState>,
    tray_state: State<'_, crate::tray::TrayState>,
    mode: Option<String>,
    compact: Option<bool>,
) -> Result<(), String> {
    crate::require_main_window(&window)?;
    let target_mode = parse_ui_mode_arg(mode.as_deref(), compact)?;
    let current = read_logical_bounds(&window);
    let (target, (min_w, min_h), persist_info) = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "Window layout lock poisoned".to_string())?;
        let (t, m) = compute_mode_transition(&mut guard.layout, current, target_mode);
        let p = guard.hint_path.clone().map(|path| (path, guard.layout.clone()));
        (t, m, p)
    };
    let _ = window.set_min_size(Some(LogicalSize::new(min_w, min_h)));
    let _ = window.set_size(LogicalSize::new(target.width, target.height));
    if let (Some(x), Some(y)) = (target.x, target.y) {
        let _ = window.set_position(LogicalPosition::new(x, y));
    }
    crate::tray::update_tray_ui_mode(&tray_state, target_mode);
    if let Some((path, layout)) = persist_info {
        let _ = save_window_layout(&path, &layout);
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
    reply_to_id: Option<String>,
) -> Result<(), String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Message cannot be empty".into());
    }
    if trimmed.len() > MAX_POPOUT_MSG_LEN {
        return Err("Message exceeds maximum length".into());
    }
    let clean_reply = match reply_to_id.filter(|s| !s.trim().is_empty()) {
        Some(raw) => Some(validate_popout_identifier(&raw, "reply_to_id")?),
        None => None,
    };
    app.emit_to(
        "main",
        "popout-send-verified",
        VerifiedPopoutSendPayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            text: trimmed.to_string(),
            reply_to_id: clean_reply,
        },
    )
    .map_err(|e| format!("Failed sending pop-out message: {e}"))
}

#[tauri::command]
pub fn popout_edit_message(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    message_id: String,
    text: String,
) -> Result<(), String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    let clean_msg_id = validate_popout_identifier(&message_id, "message_id")?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Message cannot be empty".into());
    }
    if trimmed.len() > MAX_POPOUT_MSG_LEN {
        return Err("Message exceeds maximum length".into());
    }
    app.emit_to(
        "main",
        "popout-edit-verified",
        VerifiedPopoutEditPayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            message_id: clean_msg_id,
            text: trimmed.to_string(),
        },
    )
    .map_err(|e| format!("Failed editing pop-out message: {e}"))
}

#[tauri::command]
pub fn popout_delete_message(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    message_id: String,
) -> Result<(), String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    let clean_msg_id = validate_popout_identifier(&message_id, "message_id")?;
    app.emit_to(
        "main",
        "popout-delete-verified",
        VerifiedPopoutDeletePayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            message_id: clean_msg_id,
        },
    )
    .map_err(|e| format!("Failed deleting pop-out message: {e}"))
}

#[tauri::command]
pub fn popout_load_older(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
) -> Result<(), String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    app.emit_to(
        "main",
        "popout-load-older-verified",
        VerifiedPopoutScopePayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
        },
    )
    .map_err(|e| format!("Failed requesting older history: {e}"))
}

#[tauri::command]
pub fn popout_request_attachment_preview(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    attachment_id: String,
) -> Result<(), String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    let clean_att_id = validate_popout_identifier(&attachment_id, "attachment_id")?;
    app.emit_to(
        "main",
        "popout-preview-request-verified",
        VerifiedPopoutPreviewPayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            attachment_id: clean_att_id,
        },
    )
    .map_err(|e| format!("Failed requesting attachment preview: {e}"))
}

#[tauri::command]
pub async fn popout_save_attachment(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    paths: State<'_, ApprovedFilePathsState>,
    attachment_id: String,
    suggested_filename: String,
) -> Result<bool, String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    let clean_att_id = validate_popout_identifier(&attachment_id, "attachment_id")?;
    let Some(selected) = pick_save_file_async(&window, &suggested_filename).await else {
        return Ok(false);
    };
    let paths_state = paths.inner().clone();
    let dto = tokio::task::spawn_blocking(move || paths_state.register_write_path(selected))
        .await
        .map_err(|e| format!("Save dialog task failed: {e}"))??;
    app.emit_to(
        "main",
        "popout-save-attachment-verified",
        VerifiedPopoutSaveAttachmentPayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            attachment_id: clean_att_id,
            save_token: dto.token,
            filename: dto.filename,
        },
    )
    .map_err(|e| format!("Failed dispatching attachment save: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn popout_pick_and_send_file(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    paths: State<'_, ApprovedFilePathsState>,
    mode: String,
) -> Result<bool, String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    let valid_mode = validate_popout_file_mode(&entry.kind, &mode)?;
    let Some(selected) = pick_open_file_async(&window).await else {
        return Ok(false);
    };
    let paths_state = paths.inner().clone();
    let picked = tokio::task::spawn_blocking(move || {
        paths_state.register_read_path(selected, Some(MAX_P2P_FILE_BYTES))
    })
    .await
    .map_err(|e| format!("File dialog task failed: {e}"))??;
    if let Err(err) = app.emit_to(
        "main",
        "popout-file-picked-verified",
        VerifiedPopoutFilePickedPayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            mode: valid_mode.to_string(),
            picked: picked.clone(),
        },
    ) {
        paths.release(&picked.token);
        return Err(format!("Failed dispatching picked file: {err}"));
    }
    Ok(true)
}

#[tauri::command]
pub fn popout_trigger_action(
    window: tauri::WebviewWindow,
    app: AppHandle,
    scope_state: State<'_, PopoutScopeState>,
    action: String,
) -> Result<(), String> {
    let entry = authorize_popout_chat_entry(&scope_state, window.label())?;
    let valid_action = validate_popout_action(&entry.kind, &action)?;
    app.emit_to(
        "main",
        "popout-action-verified",
        VerifiedPopoutActionPayload {
            account_key: entry.account_key,
            channel_id: entry.channel_id,
            kind: entry.kind,
            action: valid_action.to_string(),
        },
    )
    .map_err(|e| format!("Failed dispatching pop-out action: {e}"))?;
    if valid_action == "expand_desktop" {
        crate::tray::show_main_window(&app);
        let _ = window.close();
    }
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_ui_mode_respects_cli_override_and_persisted_hint() {
        assert_eq!(parse_startup_ui_mode(&["app".into()], None), (UiMode::Desktop, false));
        assert_eq!(
            parse_startup_ui_mode(&["app".into()], Some(UiMode::Pager)),
            (UiMode::Pager, false)
        );
        assert_eq!(
            parse_startup_ui_mode(&["app".into(), "--pager".into()], Some(UiMode::Desktop)),
            (UiMode::Pager, true)
        );
        assert_eq!(
            parse_startup_ui_mode(&["app".into(), "--desktop".into()], Some(UiMode::Pager)),
            (UiMode::Desktop, true)
        );
    }

    #[test]
    fn sanitize_and_mode_transition_persist_independent_bounds() {
        let mut layout = PersistedWindowLayout::default();
        let (b_pager, min_pager) = compute_mode_transition(
            &mut layout,
            WindowBounds {
                width: 1440.0,
                height: 920.0,
                x: Some(120.0),
                y: Some(80.0),
            },
            UiMode::Pager,
        );
        assert_eq!(layout.ui_mode, UiMode::Pager);
        assert_eq!(min_pager, (360.0, 480.0));
        assert_eq!(b_pager.width, 400.0);
        assert_eq!(b_pager.height, 640.0);
        assert_eq!(
            layout.last_desktop_bounds,
            Some(WindowBounds {
                width: 1440.0,
                height: 920.0,
                x: Some(120.0),
                y: Some(80.0),
            })
        );

        let (b_desk, min_desk) = compute_mode_transition(
            &mut layout,
            WindowBounds {
                width: 390.0,
                height: 700.0,
                x: Some(20.0),
                y: Some(40.0),
            },
            UiMode::Desktop,
        );
        assert_eq!(layout.ui_mode, UiMode::Desktop);
        assert_eq!(min_desk, (720.0, 540.0));
        assert_eq!(b_desk.width, 1440.0);
        assert_eq!(b_desk.height, 920.0);
        assert_eq!(b_desk.x, Some(120.0));
        assert_eq!(
            layout.last_pager_bounds,
            Some(WindowBounds {
                width: 390.0,
                height: 700.0,
                x: Some(20.0),
                y: Some(40.0),
            })
        );

        // Non-finite / absurd bounds are clamped cleanly.
        let clamped = sanitize_bounds_for_mode(
            UiMode::Pager,
            Some(WindowBounds {
                width: 120.0,
                height: f64::NAN,
                x: Some(999_999.0),
                y: Some(10.0),
            }),
        );
        assert_eq!(clamped.width, 360.0);
        assert_eq!(clamped.height, 640.0);
        assert_eq!(clamped.x, None);
        assert_eq!(clamped.y, None);
    }

    #[test]
    fn window_layout_persists_roundtrip_without_pii() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("cf-layout-test-{}-{nonce}", std::process::id()));
        let path = dir.join("window_layout.json");
        let layout = PersistedWindowLayout {
            ui_mode: UiMode::Pager,
            last_desktop_bounds: Some(WindowBounds {
                width: 1300.0,
                height: 820.0,
                x: Some(50.0),
                y: Some(60.0),
            }),
            last_pager_bounds: Some(WindowBounds {
                width: 380.0,
                height: 620.0,
                x: Some(10.0),
                y: Some(20.0),
            }),
        };
        save_window_layout(&path, &layout).unwrap();
        let loaded = load_window_layout(&path).unwrap();
        assert_eq!(loaded, layout);
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"ui_mode\": \"pager\""));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_ui_mode_arg_handles_mode_and_legacy_compact() {
        assert_eq!(parse_ui_mode_arg(Some("pager"), None).unwrap(), UiMode::Pager);
        assert_eq!(parse_ui_mode_arg(Some("desktop"), None).unwrap(), UiMode::Desktop);
        assert_eq!(parse_ui_mode_arg(None, Some(true)).unwrap(), UiMode::Pager);
        assert_eq!(parse_ui_mode_arg(None, Some(false)).unwrap(), UiMode::Desktop);
        assert!(parse_ui_mode_arg(Some("bogus"), None).is_err());
        assert!(parse_ui_mode_arg(None, None).is_err());
    }

    #[test]
    fn popout_scope_authorization_and_action_guards_fail_closed() {
        let scope = PopoutScopeState::default();
        assert!(authorize_popout_chat_entry(&scope, "popout-missing").is_err());

        scope.register_entry(
            "popout-stream".into(),
            PopoutScopeEntry {
                account_key: "a1".into(),
                channel_id: "c1".into(),
                kind: "stream".into(),
                streamer_identity: Some("alice".into()),
            },
        );
        assert!(authorize_popout_chat_entry(&scope, "popout-stream").is_err());

        scope.register_entry(
            "popout-dm".into(),
            PopoutScopeEntry {
                account_key: "a1".into(),
                channel_id: "dm1".into(),
                kind: "dm".into(),
                streamer_identity: None,
            },
        );
        let entry = authorize_popout_chat_entry(&scope, "popout-dm").unwrap();
        assert_eq!(entry.channel_id, "dm1");

        assert_eq!(validate_popout_action("dm", "start_audio_call").unwrap(), "start_audio_call");
        assert!(validate_popout_action("channel", "start_audio_call").is_err());
        assert_eq!(validate_popout_action("channel", "expand_desktop").unwrap(), "expand_desktop");
        assert!(validate_popout_action("dm", "delete_account").is_err());

        assert_eq!(validate_popout_file_mode("dm", "p2p").unwrap(), "p2p");
        assert!(validate_popout_file_mode("group_dm", "p2p").is_err());
        assert!(validate_popout_file_mode("channel", "p2p").is_err());
        assert_eq!(validate_popout_file_mode("channel", "encrypted").unwrap(), "encrypted");
        assert!(validate_popout_file_mode("dm", "shell").is_err());

        assert_eq!(validate_popout_identifier("  msg-123  ", "message_id").unwrap(), "msg-123");
        assert!(validate_popout_identifier("", "message_id").is_err());
        assert!(validate_popout_identifier("bad\nid", "message_id").is_err());
        assert!(validate_popout_identifier(&"x".repeat(200), "message_id").is_err());
    }
}
