import { useCallback, useEffect, useState } from "preact/hooks";
import {
  b64Encode,
  concatBytes,
  randomUuid,
  utf8Encode,
  type CampfirePortableClient,
  type Channel,
  type CustomEmoji,
} from "@campfire/sdk/browser";
import { isAllowedImageMagic, isSafeImageHeader } from "../../services/fileTransfer";
import {
  SERVER_ICON_RECOMMENDED_BYTES,
  formatAdminError,
  formatBytes,
  isValidEmojiShortcode,
  normalizeEmojiShortcode,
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

interface AdminSettingsData {
  community_name: string;
  max_upload_bytes: number;
  user_quota_bytes: number;
  max_stream_bitrate_kbps: number;
  max_concurrent_streams: number;
  require_invite: boolean;
  require_mfa_for_staff: boolean;
  default_campfire_scene_id: string;
  ai_agents_enabled: boolean;
  has_server_icon: boolean;
  icon_sha256: string | null;
  smtp_configured: boolean;
}

interface AdminPolicyTabProps {
  client: CampfirePortableClient;
  channels: Channel[];
  onConfirm: (cfg: PendingConfirm) => void;
  onAssetsChanged?: () => void;
  onToast?: (msg: string) => void;
}

const MAX_EMOJI_INPUT_BYTES = 512 * 1024; // 512 KiB pre-decode cap
const MAX_DECODE_DIM = 4096;
const MAX_IMAGE_PIXELS = 16_777_216;

async function stripImageExifToPngBytes(
  file: File,
  maxDim = 256,
  maxInputBytes = 512 * 1024,
): Promise<Uint8Array> {
  if (file.size <= 0 || file.size > maxInputBytes) {
    throw new Error(`Image file must be between 1 byte and ${formatBytes(maxInputBytes)}.`);
  }
  const raw = new Uint8Array(await file.arrayBuffer());
  const detectedMime = isAllowedImageMagic(raw);
  if (!detectedMime) {
    throw new Error("Unsupported image format. Choose a PNG, JPEG, or WebP image.");
  }
  if (!isSafeImageHeader(raw)) {
    throw new Error("Image dimensions exceed safety limits or header is invalid.");
  }
  const bitmap = await createImageBitmap(new Blob([raw.slice()], { type: detectedMime }));
  try {
    if (
      bitmap.width < 1 ||
      bitmap.height < 1 ||
      bitmap.width > MAX_DECODE_DIM ||
      bitmap.height > MAX_DECODE_DIM ||
      bitmap.width * bitmap.height > MAX_IMAGE_PIXELS
    ) {
      throw new Error("Decoded image dimensions exceed safety limits.");
    }
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(16, Math.round(bitmap.width * scale));
    const height = Math.max(16, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Unable to prepare image canvas.");
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png"),
    );
    if (!blob) throw new Error("Failed to encode image as PNG.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

export function AdminPolicyTab({
  client,
  channels,
  onConfirm,
  onAssetsChanged,
  onToast,
}: AdminPolicyTabProps) {
  const [settings, setSettings] = useState<AdminSettingsData | null>(null);
  const [emojis, setEmojis] = useState<CustomEmoji[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Editable policy fields
  const [communityName, setCommunityName] = useState("");
  const [maxUploadMiB, setMaxUploadMiB] = useState("25");
  const [userQuotaGiB, setUserQuotaGiB] = useState("2");
  const [maxBitrate, setMaxBitrate] = useState("4500");
  const [maxStreams, setMaxStreams] = useState("4");
  const [requireInvite, setRequireInvite] = useState(true);
  const [requireMfaStaff, setRequireMfaStaff] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [defaultScene, setDefaultScene] = useState("retro_forest_camp_2d_v1");

  // Emoji upload
  const [emojiShortcode, setEmojiShortcode] = useState("");
  const [emojiFile, setEmojiFile] = useState<File | null>(null);
  const [emojiKeyChannelId, setEmojiKeyChannelId] = useState(channels[0]?.id ?? "");

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, emojisRes] = await Promise.allSettled([
        client.getAdminSettings(),
        client.listCustomEmojis(),
      ]);
      const errs: string[] = [];
      if (settingsRes.status === "fulfilled") {
        const data = settingsRes.value as AdminSettingsData;
        setSettings(data);
        setCommunityName(data.community_name ?? "");
        setMaxUploadMiB(String(Math.round((data.max_upload_bytes ?? 25 * 1024 * 1024) / (1024 * 1024))));
        setUserQuotaGiB(String(Number(((data.user_quota_bytes ?? 2 * 1024 ** 3) / 1024 ** 3).toFixed(2))));
        setMaxBitrate(String(data.max_stream_bitrate_kbps ?? 4500));
        setMaxStreams(String(data.max_concurrent_streams ?? 4));
        setRequireInvite(Boolean(data.require_invite));
        setRequireMfaStaff(Boolean(data.require_mfa_for_staff));
        setAiEnabled(Boolean(data.ai_agents_enabled));
        setDefaultScene(data.default_campfire_scene_id ?? "retro_forest_camp_2d_v1");
      } else {
        errs.push(`Policy settings: ${formatAdminError(settingsRes.reason)}`);
      }
      if (emojisRes.status === "fulfilled") {
        setEmojis(Array.isArray(emojisRes.value) ? emojisRes.value : []);
      } else {
        errs.push(`Custom emojis: ${formatAdminError(emojisRes.reason)}`);
      }
      if (errs.length > 0) {
        setError(errs.join(" · "));
      }
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (channels.length === 0) return;
    if (!emojiKeyChannelId || !channels.some((c) => c.id === emojiKeyChannelId)) {
      setEmojiKeyChannelId(channels[0].id);
    }
  }, [channels, emojiKeyChannelId]);

  const handleSaveSettings = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await client.updateAdminSettings({
        community_name: communityName.trim(),
        max_upload_bytes: Math.max(1024, Math.round((Number(maxUploadMiB) || 25) * 1024 * 1024)),
        user_quota_bytes: Math.max(1024, Math.round((Number(userQuotaGiB) || 2) * 1024 ** 3)),
        max_stream_bitrate_kbps: Math.min(50000, Math.max(250, Math.round(Number(maxBitrate) || 4500))),
        max_concurrent_streams: Math.min(16, Math.max(1, Math.round(Number(maxStreams) || 4))),
        require_invite: requireInvite,
        require_mfa_for_staff: requireMfaStaff,
        ai_agents_enabled: aiEnabled,
        default_campfire_scene_id: defaultScene.trim() || "retro_forest_camp_2d_v1",
      });
      const msg = "Community policy saved.";
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleIconUpload = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const preCheck = validateAssetUpload("icon", file.size);
    if (!preCheck.ok) {
      setError(preCheck.error ?? "Invalid icon file.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      // Validate magic bytes & header dims before decode, then re-encode via canvas to strip EXIF/metadata
      const stripped = await stripImageExifToPngBytes(file, 256, preCheck.maxBytes);
      if (stripped.byteLength > SERVER_ICON_RECOMMENDED_BYTES) {
        setError(
          `Processed PNG icon is ${formatBytes(stripped.byteLength)}, which exceeds the server limit of ${formatBytes(SERVER_ICON_RECOMMENDED_BYTES)}. Try a simpler or smaller image.`,
        );
        return;
      }
      await client.uploadServerIcon(b64Encode(stripped));
      const msg = "Server icon updated (image metadata stripped).";
      setNotice(msg);
      onToast?.(msg);
      onAssetsChanged?.();
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteIcon = () => {
    onConfirm({
      title: "Remove server icon?",
      body: "The server rail will revert to text initials until a new icon is uploaded.",
      confirmLabel: "Remove icon",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteServerIcon();
          setNotice("Server icon removed.");
          onAssetsChanged?.();
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleUploadEmoji = async (e: Event) => {
    e.preventDefault();
    const sc = normalizeEmojiShortcode(emojiShortcode);
    if (!isValidEmojiShortcode(sc)) {
      setError("Shortcode must be 2–32 lowercase letters, numbers, or underscores.");
      return;
    }
    if (!emojiFile) {
      setError("Choose a PNG or WebP image file first.");
      return;
    }
    if (!client.sigKeypair) {
      setError("Device signing key is unavailable. Lock and unlock your account, then try again.");
      return;
    }
    const serverKey = client.getChannelCek("__server_emojis__", 1);
    const chKeyInfo = emojiKeyChannelId ? client.getLatestChannelCek(emojiKeyChannelId) : undefined;
    const emojiKey = serverKey ?? chKeyInfo?.cek;
    const epoch = serverKey ? 1 : (chKeyInfo?.epoch ?? 1);
    if (!emojiKey || emojiKey.byteLength !== 32) {
      setError(
        "No encryption key is cached yet for custom emojis. Open a channel first so its room key loads.",
      );
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (emojiFile.size <= 0 || emojiFile.size > MAX_EMOJI_INPUT_BYTES) {
        setError(
          `Emoji image is too large (${formatBytes(emojiFile.size)}). Maximum allowed input is ${formatBytes(MAX_EMOJI_INPUT_BYTES)}.`,
        );
        return;
      }
      const stripped = await stripImageExifToPngBytes(emojiFile, 128, MAX_EMOJI_INPUT_BYTES);
      if (stripped.byteLength > 200 * 1024) {
        setError("Emoji image is too large after optimization (must fit under 256 KiB encrypted).");
        return;
      }
      const emojiId = randomUuid();
      const fek = await client.crypto.randomBytes(32);
      const blobNonce = await client.crypto.randomBytes(12);
      const fekNonce = await client.crypto.randomBytes(12);
      const fekAad = utf8Encode(
        `campfire-emoji-fek-aad-v1|${emojiId}|${sc}|${client.deviceId}|${epoch}`,
      );
      const blobAad = utf8Encode(`campfire-emoji-blob-aad-v1|${emojiId}|${sc}|${epoch}`);

      const blobCt = await client.crypto.aeadEncrypt(fek, blobNonce, stripped, blobAad);
      const blobBytes = concatBytes(blobNonce, blobCt);
      const wrappedFek = await client.crypto.aeadEncrypt(emojiKey, fekNonce, fek, fekAad);
      const blobSha = await client.crypto.sha384(blobBytes);
      const sigPayload = concatBytes(
        fekAad,
        new Uint8Array([0x7c]),
        fekNonce,
        wrappedFek,
        new Uint8Array([0x7c]),
        blobSha,
      );
      const senderSig = await client.crypto.hybridSign(
        client.sigKeypair.privateKey,
        utf8Encode("campfire-emoji-sig-v1|"),
        sigPayload,
      );

      await client.createCustomEmoji({
        id: emojiId,
        shortcode: sc,
        epoch,
        wrapped_fek_b64: b64Encode(wrappedFek),
        nonce_b64: b64Encode(fekNonce),
        sender_device_id: client.deviceId,
        sender_sig_b64: b64Encode(senderSig),
        blob_b64: b64Encode(blobBytes),
      });
      setEmojiShortcode("");
      setEmojiFile(null);
      const msg = `Added encrypted custom emoji :${sc}:.`;
      setNotice(msg);
      onToast?.(msg);
      onAssetsChanged?.();
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteEmoji = (em: CustomEmoji) => {
    onConfirm({
      title: `Delete emoji :${em.shortcode}:?`,
      body: "Messages already sent will keep showing the shortcode text.",
      confirmLabel: "Delete emoji",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteCustomEmoji(em.id);
          onAssetsChanged?.();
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
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminBanner kind="success" message={notice} onDismiss={() => setNotice(null)} />}

      <AdminSection
        title="Community Policy"
        subtitle={loading ? "Loading settings…" : "General rules, upload limits, and security defaults."}
      >
        <form onSubmit={handleSaveSettings} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="pol-name">
                Community name
              </label>
              <input
                id="pol-name"
                type="text"
                required
                value={communityName}
                onInput={(e) => setCommunityName((e.target as HTMLInputElement).value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="pol-scene">
                Default Campfire scene
              </label>
              <input
                id="pol-scene"
                type="text"
                value={defaultScene}
                onInput={(e) => setDefaultScene((e.target as HTMLInputElement).value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="pol-upload">
                Max single file upload (MiB)
              </label>
              <input
                id="pol-upload"
                type="number"
                min={1}
                max={10240}
                value={maxUploadMiB}
                onInput={(e) => setMaxUploadMiB((e.target as HTMLInputElement).value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="pol-quota">
                Storage quota per user (GiB)
              </label>
              <input
                id="pol-quota"
                type="number"
                min={0.1}
                step={0.1}
                max={1024}
                value={userQuotaGiB}
                onInput={(e) => setUserQuotaGiB((e.target as HTMLInputElement).value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="pol-bitrate">
                Max stream bitrate (kbps)
              </label>
              <input
                id="pol-bitrate"
                type="number"
                min={250}
                max={50000}
                value={maxBitrate}
                onInput={(e) => setMaxBitrate((e.target as HTMLInputElement).value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="pol-streams">
                Max simultaneous streams
              </label>
              <input
                id="pol-streams"
                type="number"
                min={1}
                max={16}
                value={maxStreams}
                onInput={(e) => setMaxStreams((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>
          <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "0.88em" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={requireInvite}
                onChange={(e) => setRequireInvite((e.target as HTMLInputElement).checked)}
              />
              Require invite code to join
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={requireMfaStaff}
                onChange={(e) => setRequireMfaStaff((e.target as HTMLInputElement).checked)}
              />
              Require Two-Step Sign-In for staff
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={aiEnabled}
                onChange={(e) => setAiEnabled((e.target as HTMLInputElement).checked)}
              />
              Enable AI assistants
            </label>
          </div>
          <div style={actionGroupStyle}>
            <button type="submit" className="btn primary sm" disabled={busy}>
              Save policy
            </button>
          </div>
        </form>
      </AdminSection>

      <AdminSection
        title="Server Icon"
        subtitle="Automatically resized and stripped of camera/EXIF metadata before upload (max 512 KiB input; optimized PNG under 256 KiB)."
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Upload server icon"
            disabled={busy}
            onChange={(e) => void handleIconUpload(e)}
          />
          {settings?.has_server_icon && (
            <button type="button" className="btn danger sm" disabled={busy} onClick={handleDeleteIcon}>
              Remove current icon
            </button>
          )}
        </div>
        {settings?.has_server_icon && (
          <span className="muted" style={{ fontSize: "0.79em", fontFamily: "var(--font-mono)" }}>
            Active icon SHA-256: {settings.icon_sha256?.slice(0, 16) ?? "present"}…
          </span>
        )}
      </AdminSection>

      <AdminSection
        title="Encrypted Custom Emojis"
        subtitle="Encrypted on your device and signed with your post-quantum identity key. The server never sees the original image or filename."
      >
        <form onSubmit={handleUploadEmoji} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="em-shortcode">
                Shortcode
              </label>
              <input
                id="em-shortcode"
                type="text"
                value={emojiShortcode}
                onInput={(e) => setEmojiShortcode((e.target as HTMLInputElement).value)}
                placeholder="campfire_glow"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="em-channel-key">
                Key source channel
              </label>
              <select
                id="em-channel-key"
                value={emojiKeyChannelId}
                onChange={(e) => setEmojiKeyChannelId((e.target as HTMLSelectElement).value)}
              >
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    #{ch.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            <input
              type="file"
              accept="image/png,image/webp,image/jpeg"
              aria-label="Choose emoji image"
              onChange={(e) => {
                const input = e.target as HTMLInputElement;
                const file = input.files?.[0] ?? null;
                input.value = "";
                if (file && file.size > MAX_EMOJI_INPUT_BYTES) {
                  setEmojiFile(null);
                  setError(
                    `Emoji image is too large (${formatBytes(file.size)}). Maximum allowed input is ${formatBytes(MAX_EMOJI_INPUT_BYTES)}.`,
                  );
                  return;
                }
                setError(null);
                setEmojiFile(file);
              }}
            />
            <button
              type="submit"
              className="btn primary sm"
              disabled={busy || !emojiShortcode.trim() || !emojiFile}
            >
              Encrypt & upload emoji
            </button>
          </div>
        </form>

        {emojis.length === 0 ? (
          <AdminEmptyState text="No custom emojis uploaded yet." />
        ) : (
          <div style={inlineListStyle}>
            {emojis.map((em) => (
              <div key={em.id} style={tableRowStyle}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <code>:{em.shortcode}:</code>
                  <span className="muted" style={{ fontSize: "0.79em" }}>
                    Epoch {em.epoch}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn danger sm"
                  disabled={busy}
                  onClick={() => handleDeleteEmoji(em)}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </AdminSection>
    </div>
  );
}
