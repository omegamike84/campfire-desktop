#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod tray;
mod windows;

pub(crate) use campfire_tauri_core::require_main_window;
use campfire_tauri_core::{
    audio, autostart, fs_stream, hotkeys, install_pq_tls_provider, media, native_audio, net, pqc,
    proxy, steam, store, updater, webview_guard,
};
use autostart::{AutostartConfig, AutostartState};
use fs_stream::{ApprovedFilePathsState, P2pStreamState};
use hotkeys::HotkeyState;
use net::NetState;
use pqc::KeyHandleRegistry;
use proxy::ProxyState;
use std::sync::atomic::Ordering;
use store::{StoreConfig, StoreState};
use tauri::{DragDropEvent, Emitter, Manager, WindowEvent};
use tray::TrayState;

#[tauri::command]
fn get_process_rss_kb(window: tauri::WebviewWindow) -> Result<u64, String> {
    crate::require_main_window(&window)?;
    #[cfg(target_os = "linux")]
    {
        if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
            for line in status.lines() {
                if let Some(rest) = line.strip_prefix("VmRSS:") {
                    if let Some(num) = rest.split_whitespace().next() {
                        if let Ok(kb) = num.parse::<u64>() {
                            return Ok(kb);
                        }
                    }
                }
            }
        }
    }
    Ok(0)
}

#[tauri::command]
fn report_smoke_check(window: tauri::WebviewWindow, app: tauri::AppHandle, json_report: String) -> Result<(), String> {
    crate::require_main_window(&window)?;
    if std::env::var("CAMPFIRE_DESKTOP_SMOKE_CHECK").as_deref() == Ok("1") {
        println!("CAMPFIRE_DESKTOP_SMOKE_REPORT={json_report}");
        app.exit(0);
    }
    Ok(())
}

fn main() {
    // Prefer post-quantum hybrid TLS 1.3 (X25519MLKEM768) via aws-lc-rs.
    install_pq_tls_provider();
    tauri::Builder::default()
        .on_permission_request(|webview, kind| webview_guard::handle_permission_request(&webview, kind))
        .plugin(tauri_plugin_notification::init())
        .manage(NetState::default())
        .manage(ProxyState::default())
        .manage(StoreState::default())
        .manage(KeyHandleRegistry::default())
        .manage(ApprovedFilePathsState::default())
        .manage(P2pStreamState::default())
        .manage(AutostartState::new(AutostartConfig::desktop()))
        .manage(HotkeyState::default())
        .manage(media::NativeMediaState::default())
        .manage(native_audio::NativeAudioEngineState::default())
        .manage(audio::AudioOutputRouterState::default())
        .manage(TrayState::default())
        .manage(windows::WindowLayoutState::default())
        .manage(campfire_tauri_core::store::PopoutScopeState::default())
        .setup(|app| {
            let hint_path = app
                .path()
                .app_data_dir()
                .ok()
                .map(|d| d.join("window_layout.json"));
            let persisted = hint_path
                .as_deref()
                .and_then(windows::load_window_layout);
            let args: Vec<String> = std::env::args().collect();
            let (startup_mode, cli_override) =
                windows::parse_startup_ui_mode(&args, persisted.as_ref().map(|p| p.ui_mode));
            let layout = persisted.unwrap_or_default();
            let (init_bounds, (min_w, min_h)) =
                windows::initial_bounds_for_mode(&layout, startup_mode);
            let layout_state = app.state::<windows::WindowLayoutState>();
            layout_state.init_from_startup(hint_path, layout, startup_mode, cli_override);

            if let Some(main_cfg) = app.config().app.windows.first() {
                let mut cfg = main_cfg.clone();
                cfg.width = init_bounds.width;
                cfg.height = init_bounds.height;
                cfg.min_width = Some(min_w);
                cfg.min_height = Some(min_h);
                if startup_mode == windows::UiMode::Pager {
                    cfg.url = tauri::WebviewUrl::App("index.html?uiMode=pager".into());
                }
                let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &cfg)?
                    .inner_size(init_bounds.width, init_bounds.height)
                    .min_inner_size(min_w, min_h);
                if let (Some(x), Some(y)) = (init_bounds.x, init_bounds.y) {
                    builder = builder.position(x, y);
                }
                webview_guard::apply_webview_guards(builder).build()?;
            }
            let store_state = app.state::<StoreState>();
            if let Err(err) = store::init_store_for_app_with_config(
                app.handle(),
                &store_state,
                StoreConfig::desktop(),
            ) {
                eprintln!("Campfire Desktop store init error: {err}");
            }
            let tray_state = app.state::<TrayState>();
            tray::init_tray(app.handle(), &tray_state, startup_mode);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                if matches!(event, WindowEvent::Destroyed) {
                    let scope_state = window
                        .app_handle()
                        .state::<campfire_tauri_core::store::PopoutScopeState>();
                    scope_state.unregister(window.label());
                    let _ = window.app_handle().emit_to(
                        "main",
                        "popout-window-closed",
                        window.label().to_string(),
                    );
                }
                return;
            }
            if let WindowEvent::DragDrop(ev) = event {
                match ev {
                    DragDropEvent::Enter { .. } => {
                        let _ = window.app_handle().emit_to("main", "desktop-drag-state", true);
                    }
                    DragDropEvent::Leave => {
                        let _ = window.app_handle().emit_to("main", "desktop-drag-state", false);
                    }
                    DragDropEvent::Drop { paths, .. } => {
                        let _ = window.app_handle().emit_to("main", "desktop-drag-state", false);
                        let approved = window.app_handle().state::<ApprovedFilePathsState>();
                        let mut picked = Vec::new();
                        for path in paths {
                            if let Ok(dto) =
                                approved.register_read_path(path.clone(), Some(256 * 1024 * 1024))
                            {
                                picked.push(dto);
                            }
                        }
                        if !picked.is_empty() {
                            let _ = window
                                .app_handle()
                                .emit_to("main", "desktop-files-dropped", picked);
                        }
                    }
                    _ => {}
                }
                return;
            }
            if matches!(event, WindowEvent::Destroyed) {
                window
                    .app_handle()
                    .state::<windows::WindowLayoutState>()
                    .persist_now();
                window.app_handle().state::<ProxyState>().stop_all();
                window
                    .app_handle()
                    .state::<native_audio::NativeAudioEngineState>()
                    .stop_all();
                window
                    .app_handle()
                    .state::<media::NativeMediaState>()
                    .stop_all();
                window
                    .app_handle()
                    .state::<audio::AudioOutputRouterState>()
                    .stop();
                window.app_handle().state::<P2pStreamState>().clear_all();
                window
                    .app_handle()
                    .state::<ApprovedFilePathsState>()
                    .clear_all();
                window.app_handle().state::<KeyHandleRegistry>().clear_all();
            } else if let WindowEvent::CloseRequested { api, .. } = event {
                window
                    .app_handle()
                    .state::<windows::WindowLayoutState>()
                    .persist_now();
                let tray_state = window.app_handle().state::<TrayState>();
                if tray_state.available.load(Ordering::Relaxed)
                    && tray_state.close_to_tray.load(Ordering::Relaxed)
                {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit_to("main", "main-window-visibility", false);
                } else {
                    window.app_handle().state::<ProxyState>().stop_all();
                    window
                        .app_handle()
                        .state::<native_audio::NativeAudioEngineState>()
                        .stop_all();
                    window
                        .app_handle()
                        .state::<media::NativeMediaState>()
                        .stop_all();
                    window
                        .app_handle()
                        .state::<audio::AudioOutputRouterState>()
                        .stop();
                }
            } else if matches!(event, WindowEvent::Focused(true)) {
                let _ = window.app_handle().emit_to("main", "main-window-visibility", true);
            } else if matches!(event, WindowEvent::Moved(_)) {
                if let Some(win) = window.app_handle().get_webview_window("main") {
                    if !win.is_minimized().unwrap_or(false) && !win.is_maximized().unwrap_or(false) {
                        window
                            .app_handle()
                            .state::<windows::WindowLayoutState>()
                            .record_bounds_for_current_mode(windows::read_logical_bounds(&win));
                    }
                }
            } else if matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(false)) {
                if matches!(event, WindowEvent::Resized(_)) {
                    if let Some(win) = window.app_handle().get_webview_window("main") {
                        if !win.is_minimized().unwrap_or(false) && !win.is_maximized().unwrap_or(false) {
                            window
                                .app_handle()
                                .state::<windows::WindowLayoutState>()
                                .record_bounds_for_current_mode(windows::read_logical_bounds(&win));
                        }
                    }
                }
                let tray_state = window.app_handle().state::<TrayState>();
                if tray_state.available.load(Ordering::Relaxed)
                    && tray_state.minimize_to_tray.load(Ordering::Relaxed)
                    && window.is_minimized().unwrap_or(false)
                {
                    let _ = window.hide();
                    let _ = window.app_handle().emit_to("main", "main-window-visibility", false);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_process_rss_kb,
            report_smoke_check,
            // Pure-Rust PQ Crypto
            pqc::pqc_random_bytes,
            pqc::pqc_sha256,
            pqc::pqc_sha384,
            pqc::pqc_aead_encrypt,
            pqc::pqc_aead_decrypt,
            pqc::pqc_sig_keygen_handle,
            pqc::pqc_sig_public_from_private,
            pqc::pqc_kem_keygen_handle,
            pqc::pqc_random_cek_handle,
            pqc::pqc_key_handle_release,
            pqc::pqc_key_handle_clear_all,
            pqc::pqc_kem_public_from_private,
            pqc::pqc_kem_encapsulate,
            pqc::pqc_kem_decapsulate,
            pqc::pqc_mlkem_keygen_handle,
            pqc::pqc_mlkem_encapsulate,
            pqc::pqc_mlkem_decapsulate,
            pqc::pqc_x25519_keygen_handle,
            pqc::pqc_x25519_dh,
            pqc::pqc_spqr_dh_ratchet,
            pqc::pqc_spqr_pq_encap_step,
            pqc::pqc_spqr_pq_decap_step,
            pqc::pqc_spqr_chain_step,
            pqc::pqc_pqxdh_derive_sk_handle,
            pqc::pqc_hkdf_sha384,
            pqc::pqc_hybrid_sign,
            pqc::pqc_hybrid_verify,
            pqc::pqc_derive_password_keys,
            pqc::pqc_derive_recovery_keys,
            pqc::pqc_sign_device_self_sig,
            pqc::pqc_verify_device_self_sig,
            pqc::pqc_wrap_cek_envelope,
            pqc::pqc_unwrap_cek_envelope_handle,
            pqc::pqc_encrypt_message,
            pqc::pqc_decrypt_message,
            pqc::pqc_sign_message,
            pqc::pqc_verify_message_signature,
            pqc::pqc_batch_verify_messages,
            pqc::pqc_batch_decrypt_messages,
            pqc::pqc_verify_migration_cert,
            pqc::pqc_derive_mek,
            pqc::pqc_encrypt_attachment_blob,
            pqc::pqc_decrypt_attachment_blob,
            pqc::pqc_encrypt_p2p_signal,
            pqc::pqc_decrypt_p2p_signal,
            pqc::pqc_wrap_vault,
            pqc::pqc_unwrap_vault_sealed,
            pqc::pqc_encrypt_device_label,
            pqc::pqc_decrypt_device_label,
            pqc::pqc_encode_p2p_chunk,
            pqc::pqc_decode_p2p_chunk,
            // Capability-Gated File-Path Streaming & Zero-RAM P2P Transfers
            fs_stream::fs_pick_file_for_upload,
            fs_stream::fs_pick_save_path,
            fs_stream::fs_read_approved_image_bytes,
            fs_stream::fs_hash_approved_file_sha384,
            fs_stream::fs_read_approved_chunk,
            fs_stream::fs_release_approved_token,
            fs_stream::p2p_recv_open,
            fs_stream::p2p_recv_write_chunk,
            fs_stream::p2p_recv_finalize_to_save,
            fs_stream::p2p_recv_abort,
            // PQ-TLS HTTP, Streaming Attachments & WS Bridge
            net::net_register_origin,
            net::net_set_server_ca_pem,
            net::net_http_request,
            net::net_encrypt_and_upload_attachment,
            net::net_encrypt_and_upload_attachment_from_path,
            net::net_download_and_decrypt_attachment,
            net::net_download_and_decrypt_attachment_to_path,
            net::net_ws_connect,
            net::net_ws_send,
            net::net_ws_close,
            // Encrypted Keystore & Local SQLite Cache
            store::store_status,
            store::store_setup_passphrase,
            store::store_unlock_passphrase,
            store::store_switch_to_passphrase,
            store::store_switch_to_os_keyring,
            store::store_lock,
            store::store_upsert_account,
            store::store_upsert_dm_ratchet,
            store::store_delete_dm_ratchet,
            store::store_upsert_channel_cek,
            store::store_upsert_treekem_state,
            store::store_delete_treekem_state,
            store::store_list_accounts_sealed,
            store::store_delete_account,
            store::store_get_pin,
            store::store_set_pin,
            store::store_delete_pin,
            store::store_list_pins,
            store::store_upsert_meta_contact,
            store::store_list_meta_contacts,
            store::store_delete_meta_contact,
            store::store_get_preference,
            store::store_set_preference,
            store::store_upsert_messages,
            store::store_list_messages,
            store::store_delete_cached_message,
            store::store_prune_channels,
            store::store_search_messages,
            // System Tray
            tray::tray_is_available,
            tray::tray_set_behavior,
            tray::tray_set_unread_badge,
            tray::tray_show_main,
            tray::tray_hide_main,
            tray::is_screen_locked,
            // Pop-Out Windows & Main Layout
            windows::open_popout_window,
            windows::popout_request_sync,
            windows::popout_send_message,
            windows::popout_edit_message,
            windows::popout_delete_message,
            windows::popout_load_older,
            windows::popout_request_attachment_preview,
            windows::popout_save_attachment,
            windows::popout_pick_and_send_file,
            windows::popout_trigger_action,
            windows::popout_emit_sync,
            windows::popout_emit_stream_sync,
            windows::windows_close_all_popouts,
            windows::get_startup_ui_mode,
            windows::set_main_window_layout_mode,
            // LAN LiveKit WSS Loopback Proxy
            proxy::proxy_start_wss,
            proxy::proxy_stop_wss,
            // Native Linux Audio Output Detection & Routing
            audio::media_list_output_devices,
            audio::media_apply_output_device,
            // Native Media Bridge (app audio loopback & capture sources; native LiveKit FFI deferred to Phase 27)
            media::media_native_capabilities,
            media::media_list_audio_apps,
            media::media_start_app_audio_capture,
            media::media_start_app_audio_capture_channel,
            media::media_stop_app_audio_capture,
            media::media_list_capture_sources,
            // Native Rust Audio Engine (LiveKit + SFrame v1, direct PTT gate, DSP/mixer)
            native_audio::media_native_audio_status,
            native_audio::media_native_audio_configure_ptt,
            native_audio::media_native_audio_set_participant_gain,
            native_audio::media_native_audio_list_devices,
            native_audio::media_native_audio_connect,
            native_audio::media_native_audio_disconnect,
            native_audio::media_native_audio_update_sframe_key,
            native_audio::media_native_audio_set_mic,
            native_audio::media_native_audio_set_deafened,
            native_audio::media_native_audio_set_processing,
            native_audio::media_native_audio_set_input_device,
            native_audio::media_native_audio_set_output_device,
            native_audio::media_native_video_attach_channel,
            native_audio::media_native_video_start,
            native_audio::media_native_video_push_frame,
            native_audio::media_native_video_stop,
            native_audio::media_native_video_set_subscription,
            native_audio::media_native_video_sync_visible_cameras,
            native_audio::media_native_screen_audio_start,
            native_audio::media_native_screen_audio_stop,
            native_audio::media_native_list_desktop_sources,
            native_audio::media_native_screen_capture_start,
            native_audio::media_native_screen_capture_stop,
            // Cross-Platform Launch at Startup
            autostart::autostart_is_enabled,
            autostart::autostart_set_enabled,
            // Cross-Platform Global Hotkeys (PTT / Mute)
            hotkeys::hotkeys_get_status,
            hotkeys::hotkeys_configure,
            hotkeys::hotkeys_stop,
            // Opt-In Local Steam Game Activity Detection
            steam::steam_detect_activity,
            // PQ-Signed Desktop Auto-Updater
            updater::updater_check_update,
            updater::updater_download_and_verify_release,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Campfire Desktop");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_configs_use_desktop_namespace() {
        let store_cfg = StoreConfig::desktop();
        let auto_cfg = AutostartConfig::desktop();
        assert!(
            format!("{store_cfg:?}").to_lowercase().contains("desktop")
                || format!("{auto_cfg:?}").to_lowercase().contains("desktop"),
            "Expected desktop namespace in StoreConfig/AutostartConfig"
        );
    }

    #[test]
    fn sanitize_popout_id_accepts_safe_chars() {
        let safe = windows::sanitize_popout_id("acc_1-chan42");
        assert_eq!(safe, "acc_1-chan42");
        assert_eq!(windows::sanitize_popout_id("../evil?x=1"), "evilx1");
        assert!(windows::sanitize_popout_id("///").is_empty());
    }

    #[test]
    fn sanitize_popout_title_strips_controls_and_bounds() {
        assert_eq!(
            windows::sanitize_popout_title("  #general\u{0007}\u{202E}\n\tchat  "),
            "#general chat"
        );
        assert_eq!(windows::sanitize_popout_title("\u{0000}\u{0007}   "), "Chat");
        let long = "a".repeat(200);
        assert_eq!(windows::sanitize_popout_title(&long).chars().count(), 80);
    }

    #[test]
    fn popout_scope_state_registers_and_removes() {
        let st = campfire_tauri_core::store::PopoutScopeState::default();
        assert!(st.get("popout-1").is_none());
        st.register("popout-1".into(), "acc1".into(), "ch1".into());
        assert_eq!(st.get("popout-1"), Some(("acc1".into(), "ch1".into())));
        assert!(st.authorize("popout-1", "acc1", "ch1"));
        assert!(!st.authorize("popout-1", "acc1", "ch2"));
        st.unregister("popout-1");
        assert!(st.get("popout-1").is_none());
    }

    #[test]
    fn popout_stream_dimensions_and_kind_normalization() {
        assert_eq!(windows::normalize_popout_kind("stream"), "stream");
        assert_eq!(windows::normalize_popout_kind("dm"), "dm");
        assert_eq!(windows::normalize_popout_kind("group_dm"), "group_dm");
        assert_eq!(windows::normalize_popout_kind("bogus"), "channel");
        assert_eq!(windows::popout_dimensions_for_kind("stream"), (960.0, 580.0, 480.0, 320.0));
        assert_eq!(windows::popout_dimensions_for_kind("dm"), (520.0, 560.0, 340.0, 360.0));
    }

    #[test]
    fn popout_stream_frame_validation_caps_and_checks_mime() {
        assert!(windows::validate_stream_frame_data_url("data:image/jpeg;base64,/9j/4AAQ").is_ok());
        assert!(windows::validate_stream_frame_data_url("data:image/png;base64,iVBORw0").is_ok());
        assert!(windows::validate_stream_frame_data_url("data:image/svg+xml;base64,PHN2Zz4=").is_err());
        assert!(windows::validate_stream_frame_data_url("https://evil.example/x.jpg").is_err());
        let huge = format!("data:image/jpeg;base64,{}", "A".repeat(windows::MAX_STREAM_FRAME_BYTES));
        assert!(windows::validate_stream_frame_data_url(&huge).is_err());
    }

    #[test]
    fn popout_scope_entry_routes_stream_and_chat_separately() {
        let st = campfire_tauri_core::store::PopoutScopeState::default();
        st.register_entry(
            "popout-chat".into(),
            campfire_tauri_core::store::PopoutScopeEntry {
                account_key: "acc1".into(),
                channel_id: "ch1".into(),
                kind: "channel".into(),
                streamer_identity: None,
            },
        );
        st.register_entry(
            "popout-stream".into(),
            campfire_tauri_core::store::PopoutScopeEntry {
                account_key: "acc1".into(),
                channel_id: "ch1".into(),
                kind: "stream".into(),
                streamer_identity: Some("alice".into()),
            },
        );
        assert_eq!(
            st.labels_for_scope("acc1", "ch1", Some("stream"), Some("alice")),
            vec!["popout-stream".to_string()]
        );
        assert!(st
            .labels_for_scope("acc1", "ch1", Some("stream"), Some("bob"))
            .is_empty());
        assert_eq!(st.get_entry("popout-stream").unwrap().kind, "stream");
    }

    #[test]
    fn xdg_session_id_validation_is_strict() {
        assert!(tray::is_valid_xdg_session_id("c2"));
        assert!(tray::is_valid_xdg_session_id("42"));
        assert!(!tray::is_valid_xdg_session_id(""));
        assert!(!tray::is_valid_xdg_session_id("-p"));
        assert!(!tray::is_valid_xdg_session_id("c2;id"));
        assert!(!tray::is_valid_xdg_session_id("c2 foo"));
        assert!(!tray::is_valid_xdg_session_id(&"a".repeat(65)));
    }
}
