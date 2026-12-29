import { useCallback, useEffect, useState } from "preact/hooks";
import type { MutableRef } from "preact/hooks";
import { invoke } from "@tauri-apps/api/core";
import {
  clearLegacyAudioProcessingLocalStorage,
  readAudioProcessingPrefs,
} from "../components/settings/settingsHelpers";
import { setActiveAudioProcessingPrefs } from "../services/mediaTransport";
import { storeSavePreferences, storeStatus } from "../sdk/storeClient";
import {
  THEME_SYNC_CHANNEL,
  applyThemeToDocument,
  loadThemeState,
  saveThemeState,
  watchSystemTheme,
  type CustomThemeEntry,
} from "../themes";
import { DEFAULT_PREFERENCES, type DesktopPreferences, type KeystoreStatus } from "../types";

export function useAccountLifecycle(prefsRef: MutableRef<DesktopPreferences>) {
  const [keystore, setKeystore] = useState<KeystoreStatus | null>(null);
  const [prefs, setPrefs] = useState<DesktopPreferences>({ ...DEFAULT_PREFERENCES });
  const [customThemes, setCustomThemes] = useState<Record<string, CustomThemeEntry>>({});

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs, prefsRef]);

  const updatePrefs = useCallback((patch: Partial<DesktopPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      prefsRef.current = next;
      void storeSavePreferences(next).catch(() => {});
      return next;
    });
  }, [prefsRef]);

  // Load initial theme state before unlock screen renders.
  useEffect(() => {
    const saved = loadThemeState();
    setCustomThemes(saved.customThemes);
    setPrefs((p) => ({ ...p, theme_preset: saved.preset, ui_scale: saved.uiScale }));
    applyThemeToDocument(saved.preset, { customThemes: saved.customThemes, uiScale: saved.uiScale });
  }, []);

  // Sync audio DSP preferences independently so toggling DSP doesn't churn the theme BroadcastChannel.
  useEffect(() => {
    setActiveAudioProcessingPrefs(prefs.audio_processing);
  }, [prefs.audio_processing]);

  // Apply theme, broadcast to pop-outs, respond to theme_request, & follow system theme.
  useEffect(() => {
    applyThemeToDocument(prefs.theme_preset, { customThemes, uiScale: prefs.ui_scale });
    saveThemeState({ preset: prefs.theme_preset, uiScale: prefs.ui_scale, customThemes });
    let themeBc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      themeBc = new BroadcastChannel(THEME_SYNC_CHANNEL);
      themeBc.onmessage = (ev: MessageEvent<{ type?: string }>) => {
        if (ev.data?.type === "theme_request") {
          themeBc?.postMessage({
            type: "theme_update",
            preset: prefs.theme_preset,
            uiScale: prefs.ui_scale,
            customThemes,
          });
        }
      };
    }
    const stopSys =
      prefs.theme_preset === "system"
        ? watchSystemTheme((prefersLight) => {
            applyThemeToDocument("system", { customThemes, uiScale: prefs.ui_scale, prefersLight });
          })
        : undefined;
    return () => {
      stopSys?.();
      themeBc?.close();
    };
  }, [prefs.theme_preset, prefs.ui_scale, customThemes]);

  // Check keystore status on boot (fail-closed on error).
  useEffect(() => {
    void storeStatus()
      .then((st) => setKeystore(st))
      .catch((err) => {
        setKeystore({
          initialized: true,
          unlocked: false,
          mode: "os_keyring",
          keyring_available: false,
          auto_unlock_error: err instanceof Error ? err.message : "Failed to access encrypted keystore.",
          account_count: 0,
        });
      });
  }, []);

  // Sync system tray minimize/close behavior with user preferences.
  useEffect(() => {
    if (!keystore?.unlocked) return;
    void invoke("tray_set_behavior", {
      minimizeToTray: prefs.minimize_to_tray,
      closeToTray: prefs.close_to_tray,
    }).catch(() => {});
  }, [keystore?.unlocked, prefs.minimize_to_tray, prefs.close_to_tray]);

  const clearLegacyAudio = useCallback(() => {
    clearLegacyAudioProcessingLocalStorage();
    return readAudioProcessingPrefs();
  }, []);

  return {
    keystore,
    setKeystore,
    prefs,
    setPrefs,
    customThemes,
    setCustomThemes,
    updatePrefs,
    clearLegacyAudio,
  };
}
