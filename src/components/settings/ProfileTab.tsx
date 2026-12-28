import { useEffect, useRef, useState } from "preact/hooks";
import type { AccountRuntimeState } from "../../services/accountManager";
import { isAllowedImageMagic, isSafeImageHeader } from "../../services/fileTransfer";
import { formatByteSize } from "../../utils/filename";
import { ConfirmModal } from "../ConfirmModal";
import {
  MAX_AVATAR_BYTES,
  computeSquareCropRect,
  deriveAuthSecret,
  friendlySettingsError,
  validateAvatarFile,
} from "./settingsHelpers";

interface ProfileTabProps {
  accounts: AccountRuntimeState[];
  selectedAccountKey: string;
  onSelectAccountKey: (key: string) => void;
  onAccountRefresh?: (accountKey?: string) => void | Promise<void>;
  onAccountDeleted?: (accountKey: string) => void | Promise<void>;
  onSignOutDevice?: (accountKey: string) => void | Promise<void>;
  onReconnectAccount?: (accountKey: string) => void;
  onAvatarChanged?: (accountKey: string, userId: string) => void;
  onShowToast?: (message: string, kind?: "info" | "success" | "warning" | "danger") => void;
  onCloseModal: () => void;
}

const CROP_OUTPUT_SIZE = 256;

export function ProfileTab({
  accounts,
  selectedAccountKey,
  onSelectAccountKey,
  onAccountRefresh,
  onAccountDeleted,
  onSignOutDevice,
  onReconnectAccount,
  onAvatarChanged,
  onShowToast,
  onCloseModal,
}: ProfileTabProps) {
  const account = accounts.find((a) => a.accountKey === selectedAccountKey) ?? accounts[0] ?? null;

  const [emailConfigured, setEmailConfigured] = useState<boolean | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Avatar cropper state
  const [cropBitmap, setCropBitmap] = useState<ImageBitmap | null>(null);
  const [cropFileName, setCropFileName] = useState<string>("");
  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [confirmDeleteAvatar, setConfirmDeleteAvatar] = useState(false);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const activeKeyRef = useRef<string | null>(account?.accountKey ?? null);
  const decodeGenRef = useRef(0);
  activeKeyRef.current = account?.accountKey ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      decodeGenRef.current += 1;
    };
  }, []);

  // Email form state
  const [emailInput, setEmailInput] = useState("");
  const [emailPassword, setEmailPassword] = useState("");
  const [emailTotp, setEmailTotp] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [confirmRemoveEmail, setConfirmRemoveEmail] = useState(false);

  // Delete / Sign-out state
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteTotp, setDeleteTotp] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  useEffect(() => {
    decodeGenRef.current += 1;
    setCropBitmap((prev) => {
      prev?.close();
      return null;
    });
    setCropFileName("");
    setStatusError(null);
    setStatusMsg(null);
    setAvatarError(null);
    setConfirmDeleteAvatar(false);
    setConfirmRemoveEmail(false);
    setDeleteArmed(false);
    setDeleteConfirmName("");
    setDeletePassword("");
    setDeleteTotp("");
    if (!account) {
      setEmailConfigured(null);
      return;
    }
    let cancelled = false;
    void account.client
      .getMfaStatus()
      .then((res) => {
        if (!cancelled) setEmailConfigured(Boolean(res.email_configured));
      })
      .catch(() => {
        if (!cancelled) setEmailConfigured(null);
      });
    return () => {
      cancelled = true;
    };
  }, [account?.accountKey]);

  useEffect(() => {
    return () => {
      cropBitmap?.close();
    };
  }, [cropBitmap]);

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !cropBitmap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { sx, sy, sSize } = computeSquareCropRect(
      cropBitmap.width,
      cropBitmap.height,
      zoom,
      panX,
      panY,
    );
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(cropBitmap, sx, sy, sSize, sSize, 0, 0, canvas.width, canvas.height);
  }, [cropBitmap, zoom, panX, panY]);

  const notify = (msg: string, kind: "info" | "success" | "warning" | "danger" = "info") => {
    setStatusMsg(kind === "danger" ? null : msg);
    setStatusError(kind === "danger" ? msg : null);
    onShowToast?.(msg, kind);
  };

  const handleSelectAvatarFile = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setAvatarError(null);
    const check = validateAvatarFile({ size: file.size, type: file.type, name: file.name });
    if (!check.ok) {
      setAvatarError(check.error ?? "Invalid image file.");
      return;
    }
    const gen = ++decodeGenRef.current;
    const expectedKey = activeKeyRef.current;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!mountedRef.current || decodeGenRef.current !== gen || activeKeyRef.current !== expectedKey) {
        return;
      }
      const mime = isAllowedImageMagic(bytes);
      if (!mime) {
        setAvatarError("This file is not a valid PNG, WebP, or JPEG image.");
        return;
      }
      if (!isSafeImageHeader(bytes)) {
        setAvatarError("Image dimensions are too large or its header is invalid.");
        return;
      }
      const bmp = await createImageBitmap(new Blob([bytes.slice()], { type: mime }));
      if (!mountedRef.current || decodeGenRef.current !== gen || activeKeyRef.current !== expectedKey) {
        bmp.close();
        return;
      }
      if (bmp.width > 8192 || bmp.height > 8192 || bmp.width * bmp.height > 32_000_000) {
        bmp.close();
        setAvatarError("Image dimensions exceed safety limits.");
        return;
      }
      setCropBitmap((prev) => {
        prev?.close();
        return bmp;
      });
      setCropFileName(file.name);
      setZoom(1);
      setPanX(0);
      setPanY(0);
    } catch (err) {
      if (mountedRef.current && decodeGenRef.current === gen && activeKeyRef.current === expectedKey) {
        setAvatarError(friendlySettingsError(err, "Could not read that image."));
      }
    }
  };

  const handleUploadAvatar = async () => {
    if (!account || !cropBitmap) return;
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      const outCanvas = document.createElement("canvas");
      outCanvas.width = CROP_OUTPUT_SIZE;
      outCanvas.height = CROP_OUTPUT_SIZE;
      const ctx = outCanvas.getContext("2d");
      if (!ctx) throw new Error("Canvas rendering is unavailable.");
      const { sx, sy, sSize } = computeSquareCropRect(
        cropBitmap.width,
        cropBitmap.height,
        zoom,
        panX,
        panY,
      );
      ctx.drawImage(cropBitmap, sx, sy, sSize, sSize, 0, 0, CROP_OUTPUT_SIZE, CROP_OUTPUT_SIZE);

      // Re-encoding via canvas strips EXIF/GPS metadata. Prefer WebP if PNG exceeds 512 KiB.
      let blob = await new Promise<Blob | null>((resolve) =>
        outCanvas.toBlob(resolve, "image/png"),
      );
      if (!blob || blob.size > MAX_AVATAR_BYTES) {
        blob = await new Promise<Blob | null>((resolve) =>
          outCanvas.toBlob(resolve, "image/webp", 0.9),
        );
      }
      if (!blob) throw new Error("Failed to encode avatar image.");
      if (blob.size > MAX_AVATAR_BYTES) {
        blob = await new Promise<Blob | null>((resolve) =>
          outCanvas.toBlob(resolve, "image/webp", 0.72),
        );
      }
      if (!blob || blob.size > MAX_AVATAR_BYTES) {
        throw new Error(`Avatar must stay under ${formatByteSize(MAX_AVATAR_BYTES)} after cropping.`);
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await account.client.uploadAvatar(bytes);
      if (!mountedRef.current || activeKeyRef.current !== account.accountKey) return;
      cropBitmap.close();
      setCropBitmap(null);
      setCropFileName("");
      onAvatarChanged?.(account.accountKey, account.payload.user_id);
      await onAccountRefresh?.(account.accountKey);
      if (mountedRef.current && activeKeyRef.current === account.accountKey) {
        notify(`Avatar updated (${formatByteSize(bytes.byteLength)}, metadata stripped).`, "success");
      }
    } catch (err) {
      if (mountedRef.current && activeKeyRef.current === account.accountKey) {
        setAvatarError(friendlySettingsError(err, "Could not upload your avatar."));
      }
    } finally {
      if (mountedRef.current) setAvatarBusy(false);
    }
  };

  const handleDeleteAvatar = async () => {
    if (!account) return;
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      await account.client.deleteAvatar();
      setConfirmDeleteAvatar(false);
      onAvatarChanged?.(account.accountKey, account.payload.user_id);
      await onAccountRefresh?.(account.accountKey);
      notify("Avatar removed.", "success");
    } catch (err) {
      setAvatarError(friendlySettingsError(err, "Could not remove your avatar."));
    } finally {
      if (mountedRef.current) setAvatarBusy(false);
    }
  };

  const handleSetEmail = async (e: Event) => {
    e.preventDefault();
    if (!account) return;
    if (!emailInput.trim() || !emailPassword) {
      notify("Enter both an email address and your account password.", "danger");
      return;
    }
    setEmailBusy(true);
    setStatusError(null);
    setStatusMsg(null);
    try {
      const authSecretB64 = await deriveAuthSecret(account.client, account.payload.username, emailPassword);
      const code = emailTotp.trim();
      const res = await account.client.setAccountEmail({
        email: emailInput.trim(),
        auth_secret_b64: authSecretB64,
        totp_code: code && /^\d{6}$/.test(code) ? code : undefined,
        backup_code: code && !/^\d{6}$/.test(code) ? code : undefined,
      });
      setEmailConfigured(Boolean(res.email_configured));
      setEmailInput("");
      setEmailPassword("");
      setEmailTotp("");
      notify("Recovery email saved.", "success");
    } catch (err) {
      notify(friendlySettingsError(err, "Could not save recovery email."), "danger");
    } finally {
      if (mountedRef.current) setEmailBusy(false);
    }
  };

  const handleRemoveEmail = async () => {
    if (!account) return;
    if (!emailPassword) {
      notify("Enter your account password to remove the saved email.", "danger");
      return;
    }
    setEmailBusy(true);
    setStatusError(null);
    setStatusMsg(null);
    try {
      const authSecretB64 = await deriveAuthSecret(account.client, account.payload.username, emailPassword);
      const code = emailTotp.trim();
      await account.client.deleteAccountEmail({
        auth_secret_b64: authSecretB64,
        totp_code: code && /^\d{6}$/.test(code) ? code : undefined,
        backup_code: code && !/^\d{6}$/.test(code) ? code : undefined,
      });
      setEmailConfigured(false);
      setConfirmRemoveEmail(false);
      setEmailPassword("");
      setEmailTotp("");
      notify("Recovery email removed.", "success");
    } catch (err) {
      notify(friendlySettingsError(err, "Could not remove recovery email."), "danger");
    } finally {
      if (mountedRef.current) setEmailBusy(false);
    }
  };

  const handleDeleteAccount = async (e: Event) => {
    e.preventDefault();
    if (!account) return;
    if (deleteConfirmName.trim().toLowerCase() !== account.payload.username.toLowerCase()) {
      notify(`Type your exact username "${account.payload.username}" to confirm deletion.`, "danger");
      return;
    }
    if (!deletePassword) {
      notify("Enter your account password to delete this account.", "danger");
      return;
    }
    setDeleteBusy(true);
    setStatusError(null);
    try {
      const authSecretB64 = await deriveAuthSecret(account.client, account.payload.username, deletePassword);
      const code = deleteTotp.trim();
      await account.client.deleteAccount({
        auth_secret_b64: authSecretB64,
        confirm_username: deleteConfirmName.trim().toLowerCase(),
        totp_code: code || undefined,
      });
      const deletedKey = account.accountKey;
      const deletedUsername = account.payload.username;
      onShowToast?.(`Account "${deletedUsername}" deleted from server.`, "success");
      if (onAccountDeleted) {
        await onAccountDeleted(deletedKey);
      } else {
        await onAccountRefresh?.(deletedKey);
      }
      onCloseModal();
    } catch (err) {
      if (mountedRef.current) {
        notify(friendlySettingsError(err, "Could not delete this account."), "danger");
      }
    } finally {
      if (mountedRef.current) setDeleteBusy(false);
    }
  };

  if (!account) {
    return (
      <div className="settings-section">
        <span className="settings-section-title">No Signed-In Account</span>
        <p className="muted" style={{ margin: 0 }}>
          Connect to a Campfire server first to manage your profile, avatar, email, and account settings.
        </p>
      </div>
    );
  }

  return (
    <div className="stack" style={{ gap: "14px" }}>
      {accounts.length > 1 && (
        <label className="field">
          <span className="field-label">Account</span>
          <select
            className="select"
            aria-label="Select account to manage"
            value={account.accountKey}
            onChange={(e) => onSelectAccountKey((e.target as HTMLSelectElement).value)}
          >
            {accounts.map((acc) => (
              <option key={acc.accountKey} value={acc.accountKey}>
                {acc.payload.display_name} (@{acc.payload.username}) — {acc.payload.server_name}
              </option>
            ))}
          </select>
        </label>
      )}

      {statusError && (
        <div className="alert alert-danger" role="alert">
          {statusError}
        </div>
      )}
      {statusMsg && (
        <div className="trust-pill verified" role="status">
          {statusMsg}
        </div>
      )}

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Identity Summary</span>
          <span className={`trust-pill ${account.connection === "connected" ? "verified" : "archived"}`}>
            {account.connection === "connected" ? "Connected" : account.connection}
          </span>
        </div>
        <div className="settings-grid">
          <div className="field">
            <span className="field-label">Display Name</span>
            <div>{account.payload.display_name}</div>
          </div>
          <div className="field">
            <span className="field-label">Username</span>
            <div>@{account.payload.username}</div>
          </div>
          <div className="field">
            <span className="field-label">Server</span>
            <div>{account.payload.server_name}</div>
          </div>
          <div className="field">
            <span className="field-label">Server Address</span>
            <div className="muted" style={{ wordBreak: "break-all" }}>
              {account.payload.server_url}
            </div>
          </div>
        </div>
        <div className="pill-row">
          {account.connection === "auth_required" && onReconnectAccount && (
            <button
              type="button"
              className="btn sm primary"
              onClick={() => onReconnectAccount(account.accountKey)}
            >
              Authenticate / Reconnect
            </button>
          )}
          {onSignOutDevice && (
            <button
              type="button"
              className="btn sm"
              onClick={() => setConfirmSignOut(true)}
            >
              Sign Out of This Device
            </button>
          )}
        </div>
      </div>

      {confirmSignOut && onSignOutDevice && (
        <ConfirmModal
          title="Sign Out of This Device?"
          body={`Removes @${account.payload.username} on ${account.payload.server_name} from this computer without deleting your server account. You can sign back in anytime.`}
          confirmLabel="Sign Out"
          danger
          onConfirm={() => {
            const key = account.accountKey;
            setConfirmSignOut(false);
            void onSignOutDevice(key);
            onCloseModal();
          }}
          onCancel={() => setConfirmSignOut(false)}
        />
      )}

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Avatar (Square Crop, Metadata Stripped)</span>
          <span className="muted" style={{ fontSize: "0.78em" }}>
            PNG / WebP · max {formatByteSize(MAX_AVATAR_BYTES)}
          </span>
        </div>

        {avatarError && (
          <div className="alert alert-danger" role="alert">
            {avatarError}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          aria-label="Choose avatar image file"
          accept="image/png,image/webp,image/jpeg"
          style={{ display: "none" }}
          onChange={(e) => void handleSelectAvatarFile(e)}
        />

        <div className="pill-row">
          <button
            type="button"
            className="btn sm primary"
            disabled={avatarBusy}
            onClick={() => fileInputRef.current?.click()}
          >
            Choose Image…
          </button>
          {!confirmDeleteAvatar ? (
            <button
              type="button"
              className="btn sm"
              disabled={avatarBusy}
              onClick={() => setConfirmDeleteAvatar(true)}
            >
              Remove Avatar
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn sm danger"
                disabled={avatarBusy}
                onClick={() => void handleDeleteAvatar()}
              >
                Confirm Remove
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={avatarBusy}
                onClick={() => setConfirmDeleteAvatar(false)}
              >
                Cancel
              </button>
            </>
          )}
        </div>

        {cropBitmap && (
          <div className="avatar-crop-panel">
            <canvas
              ref={previewCanvasRef}
              width={160}
              height={160}
              className="avatar-crop-preview"
              aria-label="Square avatar crop preview"
            />
            <div className="stack" style={{ gap: "8px", flex: 1 }}>
              <div className="muted" style={{ fontSize: "0.78em" }}>
                Cropping: <strong>{cropFileName}</strong> ({cropBitmap.width}×{cropBitmap.height})
              </div>
              <label className="field">
                <span className="field-label">Zoom ({zoom.toFixed(2)}×)</span>
                <input
                  type="range"
                  min={1}
                  max={4}
                  step={0.05}
                  value={zoom}
                  onInput={(e) => setZoom(Number((e.target as HTMLInputElement).value))}
                />
              </label>
              <label className="field">
                <span className="field-label">Horizontal Position</span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={panX}
                  onInput={(e) => setPanX(Number((e.target as HTMLInputElement).value))}
                />
              </label>
              <label className="field">
                <span className="field-label">Vertical Position</span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={panY}
                  onInput={(e) => setPanY(Number((e.target as HTMLInputElement).value))}
                />
              </label>
              <div className="pill-row">
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={avatarBusy}
                  onClick={() => void handleUploadAvatar()}
                >
                  {avatarBusy ? "Uploading…" : "Save Cropped Avatar"}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={avatarBusy}
                  onClick={() => {
                    cropBitmap.close();
                    setCropBitmap(null);
                    setCropFileName("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <form className="settings-section" onSubmit={(e) => void handleSetEmail(e)}>
        <div className="row-between">
          <span className="settings-section-title">Optional Recovery Email</span>
          {emailConfigured !== null && (
            <span className={`trust-pill ${emailConfigured ? "verified" : "archived"}`}>
              {emailConfigured ? "Email set" : "Not set"}
            </span>
          )}
        </div>
        <div className="muted" style={{ fontSize: "0.78em" }}>
          Used only for optional password-reset links if this server enables email delivery. Requires your password to change.
        </div>
        <div className="settings-grid">
          <label className="field">
            <span className="field-label">Email Address</span>
            <input
              type="text"
              className="input"
              placeholder="you@example.com"
              value={emailInput}
              onInput={(e) => setEmailInput((e.target as HTMLInputElement).value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Current Password</span>
            <input
              type="password"
              className="input"
              value={emailPassword}
              onInput={(e) => setEmailPassword((e.target as HTMLInputElement).value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Two-Step or Backup Code (if enabled)</span>
            <input
              type="text"
              className="input"
              placeholder="Optional 6-digit code"
              value={emailTotp}
              onInput={(e) => setEmailTotp((e.target as HTMLInputElement).value)}
            />
          </label>
        </div>
        <div className="pill-row">
          <button type="submit" className="btn sm primary" disabled={emailBusy}>
            {emailBusy ? "Saving…" : "Save Email"}
          </button>
          {emailConfigured && !confirmRemoveEmail && (
            <button
              type="button"
              className="btn sm danger"
              disabled={emailBusy}
              onClick={() => setConfirmRemoveEmail(true)}
            >
              Remove Email
            </button>
          )}
          {confirmRemoveEmail && (
            <>
              <button
                type="button"
                className="btn sm danger"
                disabled={emailBusy}
                onClick={() => void handleRemoveEmail()}
              >
                Confirm Remove Email
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={emailBusy}
                onClick={() => setConfirmRemoveEmail(false)}
              >
                Cancel
              </button>
            </>
          )}
        </div>
      </form>

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Delete Account</span>
          <span className="trust-pill danger">Permanent</span>
        </div>
        <div className="muted" style={{ fontSize: "0.78em" }}>
          Permanently deletes your account, registered device keys, and server memberships on <strong>{account.payload.server_name}</strong>, and removes this account from this computer. Already-delivered encrypted messages in shared channels remain visible to members who hold the channel key (shown without your profile). This cannot be undone.
        </div>
        {!deleteArmed ? (
          <div>
            <button
              type="button"
              className="btn sm danger"
              onClick={() => setDeleteArmed(true)}
            >
              Delete Account…
            </button>
          </div>
        ) : (
          <form className="stack" style={{ gap: "8px" }} onSubmit={(e) => void handleDeleteAccount(e)}>
            <div className="settings-grid">
              <label className="field">
                <span className="field-label">
                  Type "{account.payload.username}" to confirm
                </span>
                <input
                  type="text"
                  className="input"
                  value={deleteConfirmName}
                  onInput={(e) => setDeleteConfirmName((e.target as HTMLInputElement).value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Account Password</span>
                <input
                  type="password"
                  className="input"
                  value={deletePassword}
                  onInput={(e) => setDeletePassword((e.target as HTMLInputElement).value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Two-Step Code (if enabled)</span>
                <input
                  type="text"
                  className="input"
                  placeholder="Optional 6-digit code"
                  value={deleteTotp}
                  onInput={(e) => setDeleteTotp((e.target as HTMLInputElement).value)}
                />
              </label>
            </div>
            <div className="pill-row">
              <button
                type="submit"
                className="btn sm danger"
                disabled={
                  deleteBusy ||
                  deleteConfirmName.trim().toLowerCase() !== account.payload.username.toLowerCase() ||
                  !deletePassword
                }
              >
                {deleteBusy ? "Deleting…" : "Permanently Delete Account"}
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={deleteBusy}
                onClick={() => {
                  setDeleteArmed(false);
                  setDeleteConfirmName("");
                  setDeletePassword("");
                  setDeleteTotp("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
