import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { CachedMessage, MediaState } from "../types";
import { sanitizeSingleLineText } from "../utils/chatFormat";

export function convKey(accountKey: string, channelId: string): string {
  return `${accountKey}::${channelId}`;
}

export function emitPopoutSync(accountKey: string, channelId: string, messages: CachedMessage[]): void {
  const tail = messages.slice(-120);
  void invoke("popout_emit_sync", {
    accountKey,
    channelId,
    payload: { accountKey, channelId, messages: tail },
  }).catch(() => {});
}

export function emitStreamPopoutSync(payload: {
  accountKey: string;
  channelId: string;
  streamerIdentity?: string | null;
  streamerName?: string | null;
  active: boolean;
  frameDataUrl?: string | null;
}): void {
  void invoke("popout_emit_stream_sync", {
    accountKey: payload.accountKey,
    channelId: payload.channelId,
    streamerIdentity: payload.streamerIdentity ?? null,
    streamerName: payload.streamerName ? sanitizeSingleLineText(payload.streamerName) : null,
    active: payload.active,
    frameDataUrl: payload.frameDataUrl ?? null,
  }).catch(() => {});
}

export function usePopoutController(
  messagesByConv: Map<string, CachedMessage[]>,
  mediaState: MediaState,
) {
  const messagesByConvRef = useRef<Map<string, CachedMessage[]>>(messagesByConv);
  const mediaStateRef = useRef<MediaState>(mediaState);
  const pendingPopoutSyncRef = useRef<Set<string>>(new Set());
  const activeStreamPopoutsRef = useRef<
    Map<string, { accountKey: string; channelId: string; identity: string; name: string; label?: string }>
  >(new Map());
  const [streamPopoutIdentities, setStreamPopoutIdentities] = useState<string[]>([]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    let unlistenClosed: (() => void) | undefined;
    let bc: BroadcastChannel | null = null;
    const dropByMatch = (matchFn: (e: { accountKey: string; channelId: string; identity: string; label?: string }) => boolean) => {
      const tracked = activeStreamPopoutsRef.current;
      let changed = false;
      for (const [k, entry] of [...tracked.entries()]) {
        if (matchFn(entry)) {
          tracked.delete(k);
          changed = true;
        }
      }
      if (changed) {
        setStreamPopoutIdentities([...tracked.values()].map((e) => e.identity));
      }
    };
    if ("__TAURI_INTERNALS__" in window) {
      void import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen<string>("popout-window-closed", (ev) => {
            const label = String(ev.payload ?? "");
            if (label) dropByMatch((e) => e.label === label);
          }),
        )
        .then((fn) => {
          if (cancelled) fn();
          else unlistenClosed = fn;
        })
        .catch(() => {});
    }
    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel("campfire-desktop-stream-popout-v1");
      bc.onmessage = (ev: MessageEvent<{ type?: string; accountKey?: string; channelId?: string; streamerIdentity?: string }>) => {
        const msg = ev.data;
        if (msg?.type === "stream_popout_closed" && msg.accountKey && msg.channelId && msg.streamerIdentity) {
          dropByMatch(
            (e) =>
              e.accountKey === msg.accountKey &&
              e.channelId === msg.channelId &&
              e.identity === msg.streamerIdentity,
          );
        }
      };
    }
    return () => {
      cancelled = true;
      unlistenClosed?.();
      bc?.close();
    };
  }, []);

  const queuePopoutSync = useCallback((accountKey: string, channelId: string) => {
    pendingPopoutSyncRef.current.add(convKey(accountKey, channelId));
  }, []);

  useEffect(() => {
    messagesByConvRef.current = messagesByConv;
    if (pendingPopoutSyncRef.current.size === 0) return;
    const keys = [...pendingPopoutSyncRef.current];
    pendingPopoutSyncRef.current.clear();
    for (const k of keys) {
      const sep = k.indexOf("::");
      if (sep <= 0) continue;
      emitPopoutSync(k.slice(0, sep), k.slice(sep + 2), messagesByConv.get(k) ?? []);
    }
  }, [messagesByConv]);

  useEffect(() => {
    const prev = mediaStateRef.current;
    mediaStateRef.current = mediaState;
    const tracked = activeStreamPopoutsRef.current;
    if (tracked.size > 0) {
      for (const [key, entry] of [...tracked.entries()]) {
        const sameRoom =
          mediaState.status === "connected" &&
          mediaState.accountKey === entry.accountKey &&
          mediaState.channelId === entry.channelId;
        const tile = sameRoom
          ? mediaState.participants.find((p) => p.identity === entry.identity)
          : undefined;
        const stillSharing = Boolean(sameRoom && tile?.screenSharing);
        if (!stillSharing) {
          emitStreamPopoutSync({
            accountKey: entry.accountKey,
            channelId: entry.channelId,
            streamerIdentity: entry.identity,
            streamerName: entry.name,
            active: false,
          });
          tracked.delete(key);
          setStreamPopoutIdentities([...tracked.values()].map((e) => e.identity));
        }
      }
    }
    if (prev.status === "connected" && mediaState.status !== "connected" && prev.accountKey && prev.channelId) {
      emitStreamPopoutSync({
        accountKey: prev.accountKey,
        channelId: prev.channelId,
        active: false,
      });
    }
  }, [mediaState]);

  return {
    messagesByConvRef,
    mediaStateRef,
    activeStreamPopoutsRef,
    streamPopoutIdentities,
    setStreamPopoutIdentities,
    queuePopoutSync,
  };
}
