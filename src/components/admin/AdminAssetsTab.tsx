import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  b64Encode,
  concatBytes,
  hexEncode,
  randomUuid,
  utf8Encode,
  zeroBytes,
  type CampfirePortableClient,
  type Channel,
} from "@campfire/sdk/browser";
import {
  JUKEBOX_SIG_DOMAIN,
  ROOM_PACK_SIG_DOMAIN,
  SCENE_ID_RE,
  buildJukeboxSigPayload,
  buildRoomPackSigPayload,
  canonicalJsonCompact,
  formatAdminError,
  formatBytes,
  parseSafeJsonObject,
  slugifySceneId,
  validateAssetUpload,
} from "./adminHelpers";
import {
  AdminBanner,
  AdminEmptyState,
  AdminSection,
  actionGroupStyle,
  inlineListStyle,
  tableRowStyle,
  type PendingConfirm,
} from "./adminShared";

interface CustomRoomRow {
  id: string;
  scene_id: string;
  display_name: string;
  renderer: string;
  source: string;
  theme_tag: string;
  has_blob: boolean;
  ciphertext_byte_size: number;
}

interface JukeboxTrackRow {
  id: string;
  channel_id: string | null;
  duration_ms: number;
  has_blob: boolean;
  ciphertext_byte_size: number;
  epoch: number;
}

interface AdminAssetsTabProps {
  client: CampfirePortableClient;
  channels: Channel[];
  onConfirm: (cfg: PendingConfirm) => void;
  onToast?: (msg: string) => void;
}

export function AdminAssetsTab({ client, channels, onConfirm, onToast }: AdminAssetsTabProps) {
  const [rooms, setRooms] = useState<CustomRoomRow[]>([]);
  const [tracks, setTracks] = useState<JukeboxTrackRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [roomBusy, setRoomBusy] = useState(false);
  const [trackBusy, setTrackBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const roomFileInputRef = useRef<HTMLInputElement | null>(null);
  const trackFileInputRef = useRef<HTMLInputElement | null>(null);

  // One-step encrypted custom world form
  const [roomName, setRoomName] = useState("");
  const [roomSceneId, setRoomSceneId] = useState("");
  const [roomSceneTouched, setRoomSceneTouched] = useState(false);
  const [roomRenderer, setRoomRenderer] = useState<"3d" | "2d">("3d");
  const [roomThemeTag, setRoomThemeTag] = useState("custom");
  const [roomMoodPreset, setRoomMoodPreset] = useState("");
  const [roomMaxOccupants, setRoomMaxOccupants] = useState(16);
  const [roomKeyChannelId, setRoomKeyChannelId] = useState("");
  const [roomEncryptFile, setRoomEncryptFile] = useState<File | null>(null);

  // One-step encrypted jukebox track form
  const [trackTitle, setTrackTitle] = useState("");
  const [trackChannelId, setTrackChannelId] = useState("");
  const [trackKeyChannelId, setTrackKeyChannelId] = useState("");
  const [trackDurationSec, setTrackDurationSec] = useState(180);
  const [trackEncryptFile, setTrackEncryptFile] = useState<File | null>(null);

  // Room metadata JSON + blob upload (advanced fallback)
  const [roomMetaJson, setRoomMetaJson] = useState("");
  const [roomUploadSceneId, setRoomUploadSceneId] = useState("");
  const [roomBlobFile, setRoomBlobFile] = useState<File | null>(null);

  // Jukebox metadata JSON + blob upload (advanced fallback)
  const [trackChannelFilter, setTrackChannelFilter] = useState("");
  const [trackMetaJson, setTrackMetaJson] = useState("");
  const [trackUploadId, setTrackUploadId] = useState("");
  const [trackBlobFile, setTrackBlobFile] = useState<File | null>(null);

  // Only allow non-DM server channels with a cached CEK for wrapping server-wide assets.
  const keyedChannels = useMemo(
    () =>
      channels
        .filter((ch) => ch.type !== "dm" && ch.type !== "group_dm")
        .map((ch) => {
          const cek = client.getLatestChannelCek(ch.id);
          return cek ? { ch, ...cek } : null;
        })
        .filter((x): x is { ch: Channel; epoch: number; cek: Uint8Array } => Boolean(x)),
    [channels, client],
  );

  const probeAudioDurationSec = async (file: File): Promise<number | null> => {
    if (typeof document === "undefined" || typeof URL === "undefined") return null;
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const audio = document.createElement("audio");
      audio.preload = "metadata";
      let done = false;
      let timer: number | null = null;
      const finish = (val: number | null) => {
        if (done) return;
        done = true;
        if (timer !== null) window.clearTimeout(timer);
        audio.onloadedmetadata = null;
        audio.onerror = null;
        audio.src = "";
        URL.revokeObjectURL(url);
        resolve(val);
      };
      timer = window.setTimeout(() => finish(null), 5000);
      audio.onloadedmetadata = () => {
        const d = audio.duration;
        if (Number.isFinite(d) && d >= 1) finish(Math.min(1800, Math.max(1, Math.round(d))));
        else finish(null);
      };
      audio.onerror = () => finish(null);
      audio.src = url;
    });
  };

  const handleOneStepRoomUpload = async (e: Event) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!client.sigKeypair) {
      setError("Device signing key is unavailable.");
      return;
    }
    const sceneId = (roomSceneId.trim() || slugifySceneId(roomName)).toLowerCase();
    if (!SCENE_ID_RE.test(sceneId)) {
      setError("Scene ID must be 1–64 lowercase letters, numbers, or underscores.");
      return;
    }
    if (!roomName.trim() || !roomEncryptFile) {
      setError("Enter a display name and choose a custom world file.");
      return;
    }
    const sizeCheck = validateAssetUpload("room", roomEncryptFile.size);
    if (!sizeCheck.ok) {
      setError(sizeCheck.error ?? "Invalid world file.");
      return;
    }
    const chosenRoomCid = roomKeyChannelId || keyedChannels[0]?.ch.id || "";
    const keyInfo = keyedChannels.find((k) => k.ch.id === chosenRoomCid);
    if (!keyInfo) {
      setError("Select a server channel with a loaded encryption key (open a server channel first).");
      return;
    }
    setRoomBusy(true);
    const fek = await client.crypto.randomBytes(32);
    try {
      const rawBytes = new Uint8Array(await roomEncryptFile.arrayBuffer());
      const blobNonce = await client.crypto.randomBytes(12);
      const wrapNonce = await client.crypto.randomBytes(12);
      const ct = await client.crypto.aeadEncrypt(
        fek,
        blobNonce,
        rawBytes,
        utf8Encode(`campfire-room-blob-v1|${sceneId}`),
      );
      const uploadedBlob = concatBytes(blobNonce, ct);
      const sceneSha384 = hexEncode(await client.crypto.sha384(uploadedBlob));
      const wrappedFek = await client.crypto.aeadEncrypt(
        keyInfo.cek,
        wrapNonce,
        fek,
        utf8Encode(`campfire-room-fek-v1|${sceneId}|${keyInfo.epoch}`),
      );
      const manifest = { scene_id: sceneId };
      const manifestSha = hexEncode(await client.crypto.sha384(utf8Encode(canonicalJsonCompact(manifest))));
      const wrappedFekSha = hexEncode(await client.crypto.sha384(wrappedFek));
      const nonceSha = hexEncode(await client.crypto.sha384(wrapNonce));
      const payloadStr = buildRoomPackSigPayload({
        sceneId,
        source: "server_e2ee",
        renderer: roomRenderer,
        sceneSha384Hex: sceneSha384,
        manifestSha384Hex: manifestSha,
        wrappedFekSha384Hex: wrappedFekSha,
        nonceSha384Hex: nonceSha,
      });
      const sig = await client.crypto.hybridSign(
        client.sigKeypair.privateKey,
        utf8Encode(ROOM_PACK_SIG_DOMAIN),
        utf8Encode(payloadStr),
      );
      await client.createCustomRoom({
        scene_id: sceneId,
        source: "server_e2ee",
        renderer: roomRenderer,
        display_name: roomName.trim(),
        theme_tag: roomThemeTag.trim() || "custom",
        mood_preset: roomMoodPreset.trim() || null,
        max_occupants: Math.min(16, Math.max(2, roomMaxOccupants)),
        manifest,
        scene_sha384: sceneSha384,
        epoch: keyInfo.epoch,
        wrapped_fek_b64: b64Encode(wrappedFek),
        nonce_b64: b64Encode(wrapNonce),
        sender_device_id: client.deviceId,
        sender_sig_b64: b64Encode(sig),
      });
      await client.uploadCustomRoomBlob(sceneId, uploadedBlob);
      setRoomName("");
      setRoomSceneId("");
      setRoomSceneTouched(false);
      setRoomEncryptFile(null);
      if (roomFileInputRef.current) roomFileInputRef.current.value = "";
      const msg = `Encrypted, PQ-signed, and uploaded custom world "${sceneId}".`;
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      zeroBytes(fek);
      setRoomBusy(false);
    }
  };

  const handleOneStepTrackUpload = async (e: Event) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!client.sigKeypair) {
      setError("Device signing key is unavailable.");
      return;
    }
    if (!trackTitle.trim() || !trackEncryptFile) {
      setError("Enter a track title and choose an audio file.");
      return;
    }
    const sizeCheck = validateAssetUpload("jukebox", trackEncryptFile.size);
    if (!sizeCheck.ok) {
      setError(sizeCheck.error ?? "Invalid audio file.");
      return;
    }
    const scopedChannelId = trackChannelId.trim() || null;
    const chosenTrackKeyCid = scopedChannelId || trackKeyChannelId || keyedChannels[0]?.ch.id || "";
    const keyInfo = keyedChannels.find((k) => k.ch.id === chosenTrackKeyCid);
    if (!keyInfo) {
      setError("Select a server channel with a loaded encryption key (open a server channel first).");
      return;
    }
    const durationMs = Math.min(1_800_000, Math.max(1000, Math.round(trackDurationSec * 1000)));
    setTrackBusy(true);
    const fek = await client.crypto.randomBytes(32);
    try {
      const trackId = randomUuid();
      const rawBytes = new Uint8Array(await trackEncryptFile.arrayBuffer());
      const blobNonce = await client.crypto.randomBytes(12);
      const titleNonce = await client.crypto.randomBytes(12);
      const wrapNonce = await client.crypto.randomBytes(12);
      const ct = await client.crypto.aeadEncrypt(
        fek,
        blobNonce,
        rawBytes,
        utf8Encode(`campfire-jukebox-blob-v1|${trackId}`),
      );
      const uploadedBlob = concatBytes(blobNonce, ct);
      const blobSha384 = hexEncode(await client.crypto.sha384(uploadedBlob));
      const titleCt = await client.crypto.aeadEncrypt(
        fek,
        titleNonce,
        utf8Encode(trackTitle.trim().slice(0, 200)),
        utf8Encode(`campfire-jukebox-title-v1|${trackId}`),
      );
      const wrappedFek = await client.crypto.aeadEncrypt(
        keyInfo.cek,
        wrapNonce,
        fek,
        utf8Encode(`campfire-jukebox-fek-v1|${trackId}|${keyInfo.epoch}`),
      );
      const payloadStr = buildJukeboxSigPayload({
        trackId,
        channelId: scopedChannelId,
        epoch: keyInfo.epoch,
        durationMs,
        blobSha384Hex: blobSha384,
        titleCtSha384Hex: hexEncode(await client.crypto.sha384(titleCt)),
        titleNonceSha384Hex: hexEncode(await client.crypto.sha384(titleNonce)),
        wrappedFekSha384Hex: hexEncode(await client.crypto.sha384(wrappedFek)),
        nonceSha384Hex: hexEncode(await client.crypto.sha384(wrapNonce)),
      });
      const sig = await client.crypto.hybridSign(
        client.sigKeypair.privateKey,
        utf8Encode(JUKEBOX_SIG_DOMAIN),
        utf8Encode(payloadStr),
      );
      await client.createJukeboxTrack({
        id: trackId,
        channel_id: scopedChannelId,
        title_ciphertext_b64: b64Encode(titleCt),
        title_nonce_b64: b64Encode(titleNonce),
        duration_ms: durationMs,
        epoch: keyInfo.epoch,
        wrapped_fek_b64: b64Encode(wrappedFek),
        nonce_b64: b64Encode(wrapNonce),
        blob_sha384: blobSha384,
        sender_device_id: client.deviceId,
        sender_sig_b64: b64Encode(sig),
      });
      await client.uploadJukeboxTrackBlob(trackId, uploadedBlob);
      setTrackTitle("");
      setTrackEncryptFile(null);
      if (trackFileInputRef.current) trackFileInputRef.current.value = "";
      const msg = `Encrypted, PQ-signed, and uploaded jukebox track (${trackId.slice(0, 8)}…).`;
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      zeroBytes(fek);
      setTrackBusy(false);
    }
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [roomRes, trackRes] = await Promise.allSettled([
        client.listCustomRooms(),
        client.listJukeboxTracks(trackChannelFilter || null),
      ]);
      const errs: string[] = [];
      if (roomRes.status === "fulfilled") {
        setRooms(Array.isArray(roomRes.value) ? (roomRes.value as CustomRoomRow[]) : []);
      } else {
        errs.push(`Custom worlds: ${formatAdminError(roomRes.reason)}`);
      }
      if (trackRes.status === "fulfilled") {
        setTracks(Array.isArray(trackRes.value) ? (trackRes.value as JukeboxTrackRow[]) : []);
      } else {
        errs.push(`Jukebox tracks: ${formatAdminError(trackRes.reason)}`);
      }
      if (errs.length > 0) {
        setError(errs.join(" · "));
      }
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client, trackChannelFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateRoom = async (e: Event) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const check = parseSafeJsonObject(roomMetaJson, 512 * 1024, "Room metadata");
    if (!check.ok || !check.value) {
      setError(check.error ?? "Room metadata is not valid JSON.");
      return;
    }
    const payload = check.value;
    setBusy(true);
    try {
      const created = await client.createCustomRoom(payload);
      setRoomMetaJson("");
      if (typeof created.scene_id === "string") setRoomUploadSceneId(created.scene_id);
      const msg = "Custom world entry created. Upload its encrypted blob next (max 32 MiB).";
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadRoomBlob = async (e: Event) => {
    e.preventDefault();
    if (!roomUploadSceneId.trim() || !roomBlobFile) return;
    const check = validateAssetUpload("room", roomBlobFile.size);
    if (!check.ok) {
      setError(check.error ?? "Room blob is invalid.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const bytes = new Uint8Array(await roomBlobFile.arrayBuffer());
      await client.uploadCustomRoomBlob(roomUploadSceneId.trim(), bytes);
      setRoomBlobFile(null);
      const msg = `Uploaded world blob for "${roomUploadSceneId.trim()}".`;
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRoom = (room: CustomRoomRow) => {
    onConfirm({
      title: `Delete custom world "${room.display_name}"?`,
      body: `This removes ${room.scene_id} and its stored file from the server.`,
      confirmLabel: "Delete world",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteCustomRoom(room.scene_id);
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleCreateTrack = async (e: Event) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const check = parseSafeJsonObject(trackMetaJson, 512 * 1024, "Track metadata");
    if (!check.ok || !check.value) {
      setError(check.error ?? "Track metadata is not valid JSON.");
      return;
    }
    const payload = check.value;
    setBusy(true);
    try {
      const created = await client.createJukeboxTrack(payload);
      setTrackMetaJson("");
      if (typeof created.id === "string") setTrackUploadId(created.id);
      const msg = "Jukebox track entry created. Upload its encrypted audio blob next (max 15 MiB).";
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadTrackBlob = async (e: Event) => {
    e.preventDefault();
    if (!trackUploadId.trim() || !trackBlobFile) return;
    const check = validateAssetUpload("jukebox", trackBlobFile.size);
    if (!check.ok) {
      setError(check.error ?? "Audio blob is invalid.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const bytes = new Uint8Array(await trackBlobFile.arrayBuffer());
      await client.uploadJukeboxTrackBlob(trackUploadId.trim(), bytes);
      setTrackBlobFile(null);
      const msg = `Uploaded audio blob for track ${trackUploadId.trim().slice(0, 8)}….`;
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTrack = (track: JukeboxTrackRow) => {
    onConfirm({
      title: "Delete jukebox track?",
      body: `Removes track ${track.id.slice(0, 8)}… and its encrypted audio blob.`,
      confirmLabel: "Delete track",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteJukeboxTrack(track.id);
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <div style={inlineListStyle}>
      <AdminBanner
        kind="info"
        message="Upload-only management: custom worlds and jukebox tracks are stored encrypted here for playback inside the Campfire 3D (Godot) client."
      />
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminBanner kind="success" message={notice} onDismiss={() => setNotice(null)} />}

      <AdminSection
        title="Custom Worlds (max 32 MiB)"
        subtitle="Register signed room metadata and upload the encrypted world bundle."
        action={
          <button type="button" className="btn sm" onClick={() => void loadAll()} disabled={loading}>
            Refresh
          </button>
        }
      >
        <form onSubmit={(e) => void handleOneStepRoomUpload(e)} style={inlineListStyle}>
          <div className="settings-grid">
            <label className="field">
              <span className="field-label">Display Name</span>
              <input
                type="text"
                className="input"
                placeholder="Cozy Cabin"
                value={roomName}
                onInput={(e) => {
                  const v = (e.target as HTMLInputElement).value;
                  setRoomName(v);
                  if (!roomSceneTouched) setRoomSceneId(slugifySceneId(v));
                }}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Scene ID (1–64: a–z, 0–9, _)</span>
              <input
                type="text"
                className="input"
                placeholder="cozy_cabin_v1"
                value={roomSceneId}
                onInput={(e) => {
                  setRoomSceneTouched(true);
                  setRoomSceneId((e.target as HTMLInputElement).value.toLowerCase());
                }}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Key Scope Channel</span>
              <select
                className="select"
                value={roomKeyChannelId || keyedChannels[0]?.ch.id || ""}
                onChange={(e) => setRoomKeyChannelId((e.target as HTMLSelectElement).value)}
              >
                {keyedChannels.length === 0 ? (
                  <option value="">No loaded server channel key</option>
                ) : (
                  keyedChannels.map(({ ch, epoch }) => (
                    <option key={ch.id} value={ch.id}>
                      #{ch.name} (epoch {epoch})
                    </option>
                  ))
                )}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Renderer</span>
              <select
                className="select"
                value={roomRenderer}
                onChange={(e) => setRoomRenderer((e.target as HTMLSelectElement).value as "3d" | "2d")}
              >
                <option value="3d">3D Campfire</option>
                <option value="2d">2D Map</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Theme Tag</span>
              <input
                type="text"
                className="input"
                value={roomThemeTag}
                onInput={(e) => setRoomThemeTag((e.target as HTMLInputElement).value)}
              />
            </label>
            <label className="field">
              <span className="field-label">Max Occupants (2–16)</span>
              <input
                type="number"
                className="input"
                min={2}
                max={16}
                value={roomMaxOccupants}
                onInput={(e) => setRoomMaxOccupants(Number((e.target as HTMLInputElement).value))}
              />
            </label>
            <label className="field">
              <span className="field-label">Mood Preset (optional)</span>
              <input
                type="text"
                className="input"
                placeholder="dusk"
                value={roomMoodPreset}
                onInput={(e) => setRoomMoodPreset((e.target as HTMLInputElement).value)}
              />
            </label>
          </div>
          {keyedChannels.length === 0 && (
            <div className="muted" style={{ fontSize: "0.8em" }}>
              Open a server channel first so its encryption key is cached for wrapping assets.
            </div>
          )}
          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            <input
              ref={roomFileInputRef}
              type="file"
              accept=".cfroom,.glb,.json,application/octet-stream"
              aria-label="Choose world pack file to encrypt and upload"
              onChange={(e) => {
                const input = e.target as HTMLInputElement;
                setRoomEncryptFile(input.files?.[0] ?? null);
              }}
            />
            <button
              type="submit"
              className="btn primary sm"
              disabled={roomBusy || keyedChannels.length === 0 || !roomName.trim() || !roomEncryptFile}
            >
              {roomBusy ? "Encrypting…" : "Encrypt, Sign & Upload World"}
            </button>
          </div>
        </form>

        <details style={{ marginTop: "6px" }}>
          <summary className="muted" style={{ cursor: "pointer", fontSize: "0.8em" }}>
            Advanced: raw JSON metadata
          </summary>
          <div style={{ ...inlineListStyle, marginTop: "8px" }}>
            <form onSubmit={handleCreateRoom} style={inlineListStyle}>
              <div className="field">
                <label className="field-label" htmlFor="room-meta-json">
                  Signed room metadata JSON
                </label>
                <textarea
                  id="room-meta-json"
                  rows={3}
                  value={roomMetaJson}
                  onInput={(e) => setRoomMetaJson((e.target as HTMLTextAreaElement).value)}
                  placeholder='{"scene_id":"cozy_cabin_v1","source":"server_e2ee","renderer":"3d","display_name":"Cozy Cabin","theme_tag":"forest","max_occupants":16,"scene_sha384":"<96-hex>","epoch":1}'
                  style={{ fontFamily: "var(--font-mono)", fontSize: "0.82em" }}
                />
              </div>
              <div style={actionGroupStyle}>
                <button type="submit" className="btn primary sm" disabled={busy || !roomMetaJson.trim()}>
                  Register room metadata
                </button>
              </div>
            </form>

            <form onSubmit={handleUploadRoomBlob} style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
              <input
                type="text"
                placeholder="Scene ID"
                aria-label="Scene ID for world blob upload"
                value={roomUploadSceneId}
                onInput={(e) => setRoomUploadSceneId((e.target as HTMLInputElement).value)}
                style={{
                  padding: "6px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-surface)",
                  border: "1px solid var(--cf-border)",
                  minWidth: "170px",
                }}
              />
              <input
                type="file"
                aria-label="Choose custom world blob file"
                onChange={(e) => {
                  const input = e.target as HTMLInputElement;
                  const file = input.files?.[0] ?? null;
                  input.value = "";
                  setRoomBlobFile(file);
                }}
              />
              <button
                type="submit"
                className="btn primary sm"
                disabled={busy || !roomUploadSceneId.trim() || !roomBlobFile}
              >
                Upload world blob
              </button>
            </form>
          </div>
        </details>

        {rooms.length === 0 ? (
          <AdminEmptyState text="No custom worlds uploaded yet." />
        ) : (
          <div style={inlineListStyle}>
            {rooms.map((rm) => (
              <div key={rm.id} style={tableRowStyle}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <strong>{rm.display_name}</strong>
                    <span className="trust-pill archived">{rm.renderer}</span>
                    <span className={`trust-pill ${rm.has_blob ? "verified" : "warning"}`}>
                      {rm.has_blob ? formatBytes(rm.ciphertext_byte_size) : "No blob yet"}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: "0.79em" }}>
                    <code>{rm.scene_id}</code> · {rm.theme_tag}
                  </div>
                </div>
                <button type="button" className="btn danger sm" disabled={busy} onClick={() => handleDeleteRoom(rm)}>
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </AdminSection>

      <AdminSection
        title="Jukebox Audio Tracks (max 15 MiB)"
        subtitle="Register encrypted track metadata and upload the encrypted audio file."
      >
        <div className="field" style={{ maxWidth: "260px" }}>
          <label className="field-label" htmlFor="jb-ch-filter">
            Filter by channel
          </label>
          <select
            id="jb-ch-filter"
            value={trackChannelFilter}
            onChange={(e) => setTrackChannelFilter((e.target as HTMLSelectElement).value)}
          >
            <option value="">All channels</option>
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                #{ch.name}
              </option>
            ))}
          </select>
        </div>

        <form onSubmit={(e) => void handleOneStepTrackUpload(e)} style={inlineListStyle}>
          <div className="settings-grid">
            <label className="field">
              <span className="field-label">Track Title (encrypted client-side)</span>
              <input
                type="text"
                className="input"
                placeholder="Fireside Guitar"
                value={trackTitle}
                onInput={(e) => setTrackTitle((e.target as HTMLInputElement).value)}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Scope Channel</span>
              <select
                className="select"
                value={trackChannelId}
                onChange={(e) => setTrackChannelId((e.target as HTMLSelectElement).value)}
              >
                <option value="">Server-wide</option>
                {channels
                  .filter((ch) => ch.type !== "dm" && ch.type !== "group_dm")
                  .map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      #{ch.name}
                    </option>
                  ))}
              </select>
            </label>
            {!trackChannelId && (
              <label className="field">
                <span className="field-label">Key Scope Channel</span>
                <select
                  className="select"
                  value={trackKeyChannelId || keyedChannels[0]?.ch.id || ""}
                  onChange={(e) => setTrackKeyChannelId((e.target as HTMLSelectElement).value)}
                >
                  {keyedChannels.length === 0 ? (
                    <option value="">No loaded server channel key</option>
                  ) : (
                    keyedChannels.map(({ ch, epoch }) => (
                      <option key={ch.id} value={ch.id}>
                        #{ch.name} (epoch {epoch})
                      </option>
                    ))
                  )}
                </select>
              </label>
            )}
            <label className="field">
              <span className="field-label">Duration (seconds, 1–1800)</span>
              <input
                type="number"
                className="input"
                min={1}
                max={1800}
                value={trackDurationSec}
                onInput={(e) => setTrackDurationSec(Number((e.target as HTMLInputElement).value))}
              />
            </label>
          </div>
          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            <input
              ref={trackFileInputRef}
              type="file"
              accept=".ogg,.opus,.mp3,.wav,audio/*"
              aria-label="Choose audio file to encrypt and upload"
              onChange={(e) => {
                const input = e.target as HTMLInputElement;
                const file = input.files?.[0] ?? null;
                setTrackEncryptFile(file);
                if (file) {
                  void probeAudioDurationSec(file).then((sec) => {
                    if (sec !== null) setTrackDurationSec(sec);
                  });
                }
              }}
            />
            <button
              type="submit"
              className="btn primary sm"
              disabled={trackBusy || keyedChannels.length === 0 || !trackTitle.trim() || !trackEncryptFile}
            >
              {trackBusy ? "Encrypting…" : "Encrypt, Sign & Upload Track"}
            </button>
          </div>
        </form>

        <details style={{ marginTop: "6px" }}>
          <summary className="muted" style={{ cursor: "pointer", fontSize: "0.8em" }}>
            Advanced: raw JSON metadata
          </summary>
          <div style={{ ...inlineListStyle, marginTop: "8px" }}>
            <form onSubmit={handleCreateTrack} style={inlineListStyle}>
              <div className="field">
                <label className="field-label" htmlFor="jb-meta-json">
                  Signed track metadata JSON
                </label>
                <textarea
                  id="jb-meta-json"
                  rows={3}
                  value={trackMetaJson}
                  onInput={(e) => setTrackMetaJson((e.target as HTMLTextAreaElement).value)}
                  placeholder='{"id":"<uuid>","title_ciphertext_b64":"...","title_nonce_b64":"...","duration_ms":180000,"epoch":1,"wrapped_fek_b64":"...","nonce_b64":"...","blob_sha384":"<96-hex>","sender_device_id":"<uuid>","sender_sig_b64":"..."}'
                  style={{ fontFamily: "var(--font-mono)", fontSize: "0.82em" }}
                />
              </div>
              <div style={actionGroupStyle}>
                <button type="submit" className="btn primary sm" disabled={busy || !trackMetaJson.trim()}>
                  Register track metadata
                </button>
              </div>
            </form>

            <form onSubmit={handleUploadTrackBlob} style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
              <input
                type="text"
                placeholder="Track UUID"
                aria-label="Track ID for audio blob upload"
                value={trackUploadId}
                onInput={(e) => setTrackUploadId((e.target as HTMLInputElement).value)}
                style={{
                  padding: "6px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-surface)",
                  border: "1px solid var(--cf-border)",
                  minWidth: "200px",
                }}
              />
              <input
                type="file"
                aria-label="Choose jukebox audio blob file"
                onChange={(e) => {
                  const input = e.target as HTMLInputElement;
                  const file = input.files?.[0] ?? null;
                  input.value = "";
                  setTrackBlobFile(file);
                }}
              />
              <button
                type="submit"
                className="btn primary sm"
                disabled={busy || !trackUploadId.trim() || !trackBlobFile}
              >
                Upload audio blob
              </button>
            </form>
          </div>
        </details>

        {tracks.length === 0 ? (
          <AdminEmptyState text="No jukebox tracks uploaded yet." />
        ) : (
          <div style={inlineListStyle}>
            {tracks.map((tr) => {
              const chObj = tr.channel_id ? channels.find((c) => c.id === tr.channel_id) : undefined;
              const scopeLabel = chObj ? `#${chObj.name}` : tr.channel_id ? `Channel ${tr.channel_id.slice(0, 8)}…` : "Server-wide";
              const titleText = (tr as unknown as { title?: string }).title;
              return (
                <div key={tr.id} style={tableRowStyle}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      {titleText ? <strong>{titleText}</strong> : <code>{tr.id.slice(0, 8)}…</code>}
                      <span className="muted" style={{ fontSize: "0.8em" }}>{scopeLabel}</span>
                      <span className={`trust-pill ${tr.has_blob ? "verified" : "warning"}`}>
                        {tr.has_blob ? formatBytes(tr.ciphertext_byte_size) : "No blob yet"}
                      </span>
                    </div>
                    <div className="muted" style={{ fontSize: "0.79em" }}>
                      {Math.round(tr.duration_ms / 1000)}s · Epoch {tr.epoch}
                    </div>
                  </div>
                  <button type="button" className="btn danger sm" disabled={busy} onClick={() => handleDeleteTrack(tr)}>
                    Delete
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </AdminSection>
    </div>
  );
}
