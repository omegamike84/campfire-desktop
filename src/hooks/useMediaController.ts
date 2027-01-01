import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { MutableRef } from "preact/hooks";
import type { AccountManager } from "../services/accountManager";
import type { LiveKitJsMediaTransport, MediaDeviceListDto } from "../services/mediaTransport";
import type { DesktopPreferences, IncomingCallInfo } from "../types";

export function useMediaController(params: {
  managerRef: MutableRef<AccountManager | null>;
  mediaRef: MutableRef<LiveKitJsMediaTransport | null>;
  prefsRef: MutableRef<DesktopPreferences>;
  incomingCallRef: MutableRef<IncomingCallInfo | null>;
  setIncomingCall: (next: IncomingCallInfo | null) => void;
  setShowMediaStage: (v: boolean) => void;
  setSidebarOpen: (v: boolean) => void;
  unlocked: boolean;
  showToast: (msg: string) => void;
}) {
  const {
    managerRef,
    mediaRef,
    prefsRef,
    incomingCallRef,
    setIncomingCall,
    setShowMediaStage,
    setSidebarOpen,
    unlocked,
    showToast,
  } = params;
  const [mediaDevices, setMediaDevices] = useState<MediaDeviceListDto>({
    audioInputs: [],
    audioOutputs: [],
    videoInputs: [],
  });
  const screenPresetRef = useRef<"720p30" | "1080p60">("720p30");

  const preferredDevicesFromPrefs = useCallback(() => {
    const p = prefsRef.current;
    return {
      input: p.audio_input || p.input_device || "Default",
      output: p.audio_output || p.output_device || "Default",
      video: p.video_device || "Default",
    };
  }, [prefsRef]);

  const refreshMediaDevices = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    void media
      .enumerateDevices()
      .then(setMediaDevices)
      .catch(() => {});
  }, [mediaRef]);

  useEffect(() => {
    if (!unlocked) return;
    const md = navigator?.mediaDevices;
    if (!md || typeof md.addEventListener !== "function") return;
    const onChange = () => refreshMediaDevices();
    md.addEventListener("devicechange", onChange);
    return () => md.removeEventListener("devicechange", onChange);
  }, [unlocked, refreshMediaDevices]);

  useEffect(() => {
    if (!unlocked) return;
    const timer = setTimeout(() => {
      mediaRef.current?.prewarm();
    }, 800);
    return () => clearTimeout(timer);
  }, [unlocked, mediaRef]);

  const handleJoinVideoChannel = useCallback(
    (accountKey: string, channelId: string, title: string) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      const media = mediaRef.current;
      if (!manager || !acc || !media) {
        showToast("Account or media engine is not ready.");
        return;
      }
      setSidebarOpen(false);
      setShowMediaStage(true);
      void media
        .joinVideoChannel(acc, channelId, title, {
          inputMode: prefsRef.current.input_mode,
          preferredDevices: preferredDevicesFromPrefs(),
          preferNativeAudio: Boolean(prefsRef.current.prefer_native_audio),
          audioProfile: prefsRef.current.audio_profile ?? "voice_standard",
          ensureCek: () => manager.ensureChannelCek(accountKey, channelId, { isDm: false }),
        })
        .then(() => {
          setShowMediaStage(true);
          refreshMediaDevices();
        })
        .catch((err) => {
          if (mediaRef.current?.getState().status === "idle") {
            setShowMediaStage(false);
          }
          showToast(err instanceof Error ? err.message : String(err));
        });
    },
    [managerRef, mediaRef, prefsRef, preferredDevicesFromPrefs, refreshMediaDevices, setShowMediaStage, setSidebarOpen, showToast],
  );

  const handleStartDmCall = useCallback(
    (accountKey: string, dmChannelId: string, title: string, callType: "audio" | "video") => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      const media = mediaRef.current;
      if (!manager || !acc || !media) {
        showToast("Account or media engine is not ready.");
        return;
      }
      const dm = acc.dms.find((d) => d.channel_id === dmChannelId || d.dm_id === dmChannelId);
      const dmId = dm?.dm_id ?? dmChannelId;
      const cekChannelId = dm?.channel_id ?? dmChannelId;
      setShowMediaStage(true);
      void media
        .ringDmCall(acc, dmId, title, callType, {
          inputMode: prefsRef.current.input_mode,
          preferredDevices: preferredDevicesFromPrefs(),
          preferNativeAudio: Boolean(prefsRef.current.prefer_native_audio),
          audioProfile: prefsRef.current.audio_profile ?? "voice_standard",
          ensureCek: () => manager.ensureChannelCek(accountKey, cekChannelId, { isDm: true }),
        })
        .then(() => {
          setShowMediaStage(true);
          refreshMediaDevices();
        })
        .catch((err) => {
          if (mediaRef.current?.getState().status === "idle") {
            setShowMediaStage(false);
          }
          showToast(err instanceof Error ? err.message : String(err));
        });
    },
    [managerRef, mediaRef, prefsRef, preferredDevicesFromPrefs, refreshMediaDevices, setShowMediaStage, showToast],
  );

  const handleAcceptIncomingCall = useCallback(
    (asVideo: boolean) => {
      const inc = incomingCallRef.current;
      if (!inc) return;
      const manager = managerRef.current;
      const acc = manager?.getAccount(inc.accountKey);
      const media = mediaRef.current;
      setIncomingCall(null);
      if (!manager || !acc || !media) {
        showToast("Account is not connected.");
        return;
      }
      const dm = acc.dms.find((d) => d.dm_id === inc.dmId || d.channel_id === inc.dmId);
      const cekChannelId = dm?.channel_id ?? inc.dmId;
      setShowMediaStage(true);
      void media
        .acceptDmCall(acc, inc.dmId, inc.callId, inc.callerName, asVideo, {
          inputMode: prefsRef.current.input_mode,
          preferredDevices: preferredDevicesFromPrefs(),
          preferNativeAudio: Boolean(prefsRef.current.prefer_native_audio),
          audioProfile: prefsRef.current.audio_profile ?? "voice_standard",
          ensureCek: () => manager.ensureChannelCek(inc.accountKey, cekChannelId, { isDm: true }),
        })
        .then(() => {
          setShowMediaStage(true);
          refreshMediaDevices();
        })
        .catch((err) => {
          if (mediaRef.current?.getState().status === "idle") {
            setShowMediaStage(false);
          }
          showToast(err instanceof Error ? err.message : String(err));
        });
    },
    [incomingCallRef, managerRef, mediaRef, prefsRef, preferredDevicesFromPrefs, refreshMediaDevices, setIncomingCall, setShowMediaStage, showToast],
  );

  const handleDeclineIncomingCall = useCallback(() => {
    const inc = incomingCallRef.current;
    setIncomingCall(null);
    if (!inc) return;
    const acc = managerRef.current?.getAccount(inc.accountKey);
    if (acc) {
      void mediaRef.current?.declineDmCall(acc, inc.dmId, inc.callId).catch(() => {});
    }
  }, [incomingCallRef, managerRef, mediaRef, setIncomingCall]);

  const handleToggleMediaMic = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    void media
      .setMicEnabled(!media.getState().micEnabled)
      .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
  }, [mediaRef, showToast]);

  const handleToggleMediaCam = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    void media
      .setCamEnabled(!media.getState().camEnabled)
      .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
  }, [mediaRef, showToast]);

  const handleToggleMediaDeafen = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.setDeafened(!media.getState().deafened);
  }, [mediaRef]);

  const handleChangeScreenPreset = useCallback(
    (preset: "720p30" | "1080p60") => {
      screenPresetRef.current = preset;
      const media = mediaRef.current;
      media?.setScreenPreset(preset);
      if (media?.getState().screenSharing) {
        const activeAppAudioTargetId = media.getActiveAppAudioTargetId();
        void media
          .stopScreenShare()
          .then(() =>
            media.startScreenShare({
              preset,
              includeAudio: Boolean(activeAppAudioTargetId),
              appAudioTargetId: activeAppAudioTargetId,
            }),
          )
          .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      }
    },
    [mediaRef, showToast],
  );

  const handleToggleMediaScreenShare = useCallback(
    (appAudioTargetId?: string) => {
      const media = mediaRef.current;
      if (!media) return;
      if (media.getState().screenSharing) {
        void media.stopScreenShare().catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      } else {
        void media
          .startScreenShare({
            preset: screenPresetRef.current,
            includeAudio: Boolean(appAudioTargetId),
            appAudioTargetId,
          })
          .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      }
    },
    [mediaRef, showToast],
  );

  const handleDisconnectMedia = useCallback(() => {
    const cur = mediaRef.current?.getState();
    if (cur?.mode === "channel" && cur.accountKey && cur.channelId) {
      managerRef.current?.removeLocalChannelOccupant(cur.accountKey, cur.channelId);
    }
    void mediaRef.current?.disconnect().catch(() => {});
    setShowMediaStage(false);
  }, [managerRef, mediaRef, setShowMediaStage]);

  return {
    mediaDevices,
    refreshMediaDevices,
    handleJoinVideoChannel,
    handleStartDmCall,
    handleAcceptIncomingCall,
    handleDeclineIncomingCall,
    handleToggleMediaMic,
    handleToggleMediaCam,
    handleToggleMediaDeafen,
    handleChangeScreenPreset,
    handleToggleMediaScreenShare,
    handleDisconnectMedia,
  };
}
