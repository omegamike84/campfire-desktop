import { useRef, useState } from "preact/hooks";
import {
  ARGON2_MEMORY_KIB,
  ARGON2_PARALLELISM,
  ARGON2_SALT_LEN,
  ARGON2_TIME_COST,
  VAULT_AAD_PASSWORD,
  VAULT_AAD_RECOVERY,
  b64Decode,
  b64Encode,
  generateMnemonic24,
  hexEncode,
  normalizeServerPinKey,
  pickSpotCheckIndices,
  PortableMfaRequiredError,
  utf8Encode,
  validateMnemonic24,
  type ServerInfo,
} from "@campfire/sdk/browser";
import { registerAllowedOrigin, setServerCaPem } from "../sdk/tauriAdapters";
import { normalizeServerUrl } from "../sdk/storeClient";
import { serializeKeypairPayload, type AccountManager } from "../services/accountManager";
import type { PersistedAccountPayload } from "../types";
import { sanitizeDownloadFilename } from "../utils/filename";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";
import { formatSafetyCode } from "./FingerprintModal";
import { validateRecoveryWords } from "./settings/settingsHelpers";

type AuthMode = "login" | "register" | "claim" | "recover";

interface Props {
  manager: AccountManager;
  canClose: boolean;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { status?: number; statusCode?: number; message?: string };
  const code = anyErr.status ?? anyErr.statusCode;
  if (code === 404 || code === 405) return true;
  const msg = String(anyErr.message ?? err);
  return /\b(404|405)\b/.test(msg);
}

function countWords(raw: string): number {
  const trimmed = raw.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function OnboardingModal({ manager, canClose, onClose, onSuccess }: Props) {
  const [step, setStep] = useState<"server" | "auth" | "backup">("server");
  const [serverInput, setServerInput] = useState("");
  const [caPem, setCaPem] = useState("");
  const [showCaPem, setShowCaPem] = useState(false);
  const [normalizedUrl, setNormalizedUrl] = useState("");
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [tofuStatus, setTofuStatus] = useState<"new" | "matched" | "mismatch">("new");
  const [pinnedFp, setPinnedFp] = useState<string | null>(null);
  const [tofuConfirmed, setTofuConfirmed] = useState(false);
  const [repinStep, setRepinStep] = useState<0 | 1>(0);
  const [repinBusy, setRepinBusy] = useState(false);

  const [mode, setMode] = useState<AuthMode>("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [serverPassword, setServerPassword] = useState("");
  const [claimToken, setClaimToken] = useState("");
  const [deviceLabel, setDeviceLabel] = useState("Campfire Desktop");

  const [mfaNeeded, setMfaNeeded] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaIsBackup, setMfaIsBackup] = useState(false);

  const [mnemonic, setMnemonic] = useState("");
  const [recoverySaltB64, setRecoverySaltB64] = useState("");
  const [spotIndices, setSpotIndices] = useState<number[]>([]);
  const [spotInputs, setSpotInputs] = useState<Record<number, string>>({});
  const [copiedBackup, setCopiedBackup] = useState(false);
  const [backupOrigin, setBackupOrigin] = useState<"register" | "admin_reset">("register");

  // Signed-out recovery / admin reset state
  const [recoverKind, setRecoverKind] = useState<"mnemonic" | "admin_token">("mnemonic");
  const [recoverWords, setRecoverWords] = useState("");
  const [recoverSaltInput, setRecoverSaltInput] = useState("");
  const [showLegacySalt, setShowLegacySalt] = useState(false);
  const [recoverToken, setRecoverToken] = useState("");
  const [recoverNewPass, setRecoverNewPass] = useState("");
  const [recoverConfirmPass, setRecoverConfirmPass] = useState("");
  const [recoverMfaCode, setRecoverMfaCode] = useState("");
  const [recoverSuccess, setRecoverSuccess] = useState<string | null>(null);
  const recoverSaltRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEscapeKey(onClose, canClose);
  useModalFocusTrap(cardRef, true);

  const handleDiscover = async (e: Event) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const norm = normalizeServerUrl(serverInput);
      await registerAllowedOrigin(norm);
      await setServerCaPem(norm, caPem.trim() || null);
      const tmp = manager.createTemporaryClient(norm);
      const info = await tmp.getInfo(false);
      const pinKey = normalizeServerPinKey(norm);
      const existing = await manager.tofuStore.get(pinKey);
      const actualFp = info.server_sig_fingerprint_sha384.trim().toLowerCase();
      setNormalizedUrl(norm);
      setServerInfo(info);
      setPinnedFp(existing ?? null);
      setRepinStep(0);
      if (existing !== undefined) {
        if (existing.toLowerCase() === actualFp) {
          setTofuStatus("matched");
          setTofuConfirmed(true);
        } else {
          setTofuStatus("mismatch");
          setTofuConfirmed(false);
          setError(
            "Security warning: This server's saved security key changed. Connection is blocked until you verify with the server admin or replace the saved key.",
          );
        }
      } else {
        setTofuStatus("new");
        setTofuConfirmed(false);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRepin = async () => {
    if (!serverInfo || tofuStatus !== "mismatch" || repinStep !== 1) return;
    setRepinBusy(true);
    setError(null);
    try {
      const actualFp = serverInfo.server_sig_fingerprint_sha384.trim().toLowerCase();
      await manager.tofuStore.repinKey(normalizeServerPinKey(normalizedUrl), actualFp);
      setPinnedFp(actualFp);
      setTofuStatus("matched");
      setTofuConfirmed(true);
      setRepinStep(0);
    } catch (err) {
      setError(String(err));
    } finally {
      setRepinBusy(false);
    }
  };

  const proceedToAuth = async () => {
    if (!serverInfo || !tofuConfirmed || tofuStatus === "mismatch" || repinBusy) return;
    setError(null);
    try {
      await manager.tofuStore.verifyServerInfo(serverInfo, normalizedUrl);
      setStep("auth");
    } catch (err) {
      setError(String(err));
    }
  };

  const startBackupFlow = async () => {
    if (password.length < 10) {
      setError("Password must be at least 10 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    if (mode === "register") {
      if (!username.trim()) {
        setError("Username is required.");
        return;
      }
      if (serverInfo?.require_invite && !inviteCode.trim()) {
        setError("This server requires an invite code.");
        return;
      }
    } else if (mode === "claim" && !claimToken.trim()) {
      setError("Admin claim token is required.");
      return;
    }
    setError(null);
    const words = await generateMnemonic24();
    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    setMnemonic(words);
    setRecoverySaltB64(b64Encode(saltBytes));
    setSpotIndices(pickSpotCheckIndices(3));
    setSpotInputs({});
    setCopiedBackup(false);
    setStep("backup");
  };

  const handleRecoverSubmit = async (e: Event) => {
    e.preventDefault();
    if (!serverInfo) return;
    setError(null);
    setRecoverSuccess(null);
    if (!username.trim()) {
      setError("Username is required.");
      return;
    }
    if (recoverNewPass.length < 10) {
      setError("New password must be at least 10 characters.");
      return;
    }
    if (recoverNewPass !== recoverConfirmPass) {
      setError("New passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const client = manager.createTemporaryClient(normalizedUrl);
      const normUser = username.trim().toLowerCase();
      const code = recoverMfaCode.trim();
      const totpCode = code && /^\d{6}$/.test(code) ? code : undefined;
      const backupCode = code && !/^\d{6}$/.test(code) ? code : undefined;

      if (recoverKind === "mnemonic") {
        const wordCheck = validateRecoveryWords(recoverWords);
        if (!wordCheck.ok) {
          setError(wordCheck.error ?? "Invalid 24-word recovery phrase.");
          return;
        }
        const validChecksum = await validateMnemonic24(wordCheck.normalized);
        if (!validChecksum) {
          setError("Recovery phrase checksum did not match. Double-check every word and order.");
          return;
        }
        let saltB64 = recoverSaltInput.trim();
        let recKdf: Record<string, unknown> = {};
        if (!saltB64) {
          try {
            const rp = await client.recoveryParams(normUser);
            if (rp.recovery_salt) saltB64 = rp.recovery_salt.trim();
            recKdf = rp.kdf_params_json ?? {};
          } catch (rpErr) {
            // Legacy server fallback: ONLY try loginChallenge on 404/405.
            if (!isNotFoundError(rpErr)) throw rpErr;
            const lc = (await client.loginChallenge(normUser)) as {
              recovery_salt?: string;
              kdf_params_json?: Record<string, unknown>;
            };
            if (lc.recovery_salt) saltB64 = lc.recovery_salt.trim();
            recKdf = lc.kdf_params_json ?? {};
          }
        }
        if (!saltB64) {
          setShowLegacySalt(true);
          window.setTimeout(() => recoverSaltRef.current?.focus(), 0);
          setError("This legacy server does not provide recovery parameters. Enter the Recovery Salt from your backup kit below.");
          return;
        }
        const saltBytes = b64Decode(saltB64);
        const initMem = Number(recKdf.memory_kib ?? ARGON2_MEMORY_KIB);
        const initTime = Number(recKdf.time_cost ?? ARGON2_TIME_COST);
        const initPar = Number(recKdf.parallelism ?? ARGON2_PARALLELISM);
        const recKeys = await client.crypto.deriveRecoveryKeys(
          utf8Encode(wordCheck.normalized),
          saltBytes,
          { memoryKib: initMem, timeCost: initTime, parallelism: initPar },
        );
        let unwrapKeys: typeof recKeys | null = null;
        let newPwKeys: Awaited<ReturnType<typeof client.crypto.derivePasswordKeys>> | null = null;
        try {
          const ch = await client.recoveryChallenge({
            username: normUser,
            recovery_auth_secret_b64: b64Encode(recKeys.recoveryAuthSecret),
            totp_code: totpCode,
            backup_code: backupCode,
          });
          const kdf = ch.kdf_params_json ?? {};
          const chMem = Number(kdf.memory_kib ?? ARGON2_MEMORY_KIB);
          const chTime = Number(kdf.time_cost ?? ARGON2_TIME_COST);
          const chPar = Number(kdf.parallelism ?? ARGON2_PARALLELISM);
          unwrapKeys =
            chMem === initMem && chTime === initTime && chPar === initPar
              ? recKeys
              : await client.crypto.deriveRecoveryKeys(
                  utf8Encode(wordCheck.normalized),
                  saltBytes,
                  { memoryKib: chMem, timeCost: chTime, parallelism: chPar },
                );
          const vaultPlain = await client.crypto.unwrapVault(
            unwrapKeys.recoveryVaultKey,
            b64Decode(ch.recovery_wrapped_vault),
            VAULT_AAD_RECOVERY,
          );
          const newAuthSalt = await client.crypto.randomBytes(ARGON2_SALT_LEN);
          const newKdf = {
            alg: "argon2id",
            memory_kib: ARGON2_MEMORY_KIB,
            parallelism: ARGON2_PARALLELISM,
            time_cost: ARGON2_TIME_COST,
          };
          newPwKeys = await client.crypto.derivePasswordKeys(
            utf8Encode(recoverNewPass),
            newAuthSalt,
            {
              memoryKib: newKdf.memory_kib,
              timeCost: newKdf.time_cost,
              parallelism: newKdf.parallelism,
            },
          );
          const newWrappedVault = await client.crypto.wrapVault(
            newPwKeys.vaultKey,
            vaultPlain,
            VAULT_AAD_PASSWORD,
          );
          const parsedVault = JSON.parse(new TextDecoder().decode(vaultPlain)) as {
            device_id?: string;
            ik_sig_priv_b64?: string;
          };
          if (!parsedVault.device_id || !parsedVault.ik_sig_priv_b64) {
            throw new Error("Recovered key backup is missing device signing credentials.");
          }
          const recoveredIkSigPriv = b64Decode(parsedVault.ik_sig_priv_b64);
          let sig: Uint8Array;
          try {
            const newAuthSaltB64 = b64Encode(newAuthSalt);
            const newAuthSecretB64 = b64Encode(newPwKeys.authSecret);
            const vaultSha384Hex = hexEncode(await client.crypto.sha384(newWrappedVault));
            const canonicalKdfJson = JSON.stringify({
              memory_kib: newKdf.memory_kib,
              parallelism: newKdf.parallelism,
              time_cost: newKdf.time_cost,
            });
            const resetMsg = utf8Encode(
              `${ch.challenge_id}|${ch.challenge_nonce_b64}|${newAuthSaltB64}|${newAuthSecretB64}|${vaultSha384Hex}|${canonicalKdfJson}`,
            );
            sig = await client.crypto.hybridSign(
              recoveredIkSigPriv,
              utf8Encode("campfire-recovery-reset-v2|"),
              resetMsg,
            );
            await client.recoveryComplete({
              challenge_id: ch.challenge_id,
              device_id: parsedVault.device_id,
              new_auth_salt_b64: newAuthSaltB64,
              new_auth_secret_b64: newAuthSecretB64,
              new_password_wrapped_vault: b64Encode(newWrappedVault),
              kdf_params_json: newKdf,
              signature_b64: b64Encode(sig),
            });
          } finally {
            recoveredIkSigPriv.fill(0);
            vaultPlain.fill(0);
          }
        } finally {
          await client.crypto.releaseKeyHandle?.(recKeys.recoveryVaultKey);
          if (unwrapKeys && unwrapKeys !== recKeys) {
            await client.crypto.releaseKeyHandle?.(unwrapKeys.recoveryVaultKey);
            unwrapKeys.recoveryVaultKey.fill(0);
            unwrapKeys.recoveryAuthSecret.fill(0);
          }
          recKeys.recoveryVaultKey.fill(0);
          recKeys.recoveryAuthSecret.fill(0);
          if (newPwKeys) {
            await client.crypto.releaseKeyHandle?.(newPwKeys.vaultKey);
            newPwKeys.vaultKey.fill(0);
            newPwKeys.authSecret.fill(0);
          }
        }
        setPassword(recoverNewPass);
        setRecoverWords("");
        setRecoverSaltInput("");
        setRecoverNewPass("");
        setRecoverConfirmPass("");
        setRecoverMfaCode("");
        setRecoverSuccess("Password reset complete. You can now sign in with your new password.");
        setMode("login");
      } else {
        if (!recoverToken.trim()) {
          setError("Admin reset token is required.");
          return;
        }
        const sigKp = await client.crypto.sigKeygen();
        const kemKp = await client.crypto.kemKeygen();
        const deviceId = crypto.randomUUID();
        const authSalt = await client.crypto.randomBytes(ARGON2_SALT_LEN);
        const kdfParams = {
          alg: "argon2id",
          memory_kib: ARGON2_MEMORY_KIB,
          time_cost: ARGON2_TIME_COST,
          parallelism: ARGON2_PARALLELISM,
        };
        const pwKeys = await client.crypto.derivePasswordKeys(utf8Encode(recoverNewPass), authSalt, {
          memoryKib: kdfParams.memory_kib,
          timeCost: kdfParams.time_cost,
          parallelism: kdfParams.parallelism,
        });
        let recKeys: Awaited<ReturnType<typeof client.crypto.deriveRecoveryKeys>> | null = null;
        const vaultPlain = utf8Encode(
          JSON.stringify({
            v: 1,
            device_id: deviceId,
            ik_sig_priv_b64: b64Encode(sigKp.privateKey),
            dk_kem_priv_b64: b64Encode(kemKp.privateKey),
          }),
        );
        const recSalt = await client.crypto.randomBytes(ARGON2_SALT_LEN);
        const newWords = await generateMnemonic24();
        try {
          const pwVault = await client.crypto.wrapVault(pwKeys.vaultKey, vaultPlain, VAULT_AAD_PASSWORD);
          const labelCt = await client.crypto.encryptDeviceLabel(
            pwKeys.vaultKey,
            deviceId,
            deviceLabel.trim() || "Campfire Desktop",
          );
          const selfSig = await client.crypto.signDeviceSelfSig(
            sigKp.privateKey,
            deviceId,
            sigKp.publicKey,
            kemKp.publicKey,
          );
          recKeys = await client.crypto.deriveRecoveryKeys(utf8Encode(newWords), recSalt, {
            memoryKib: kdfParams.memory_kib,
            timeCost: kdfParams.time_cost,
            parallelism: kdfParams.parallelism,
          });
          const recVault = await client.crypto.wrapVault(
            recKeys.recoveryVaultKey,
            vaultPlain,
            VAULT_AAD_RECOVERY,
          );
          await client.completeAdminReset({
            reset_token: recoverToken.trim(),
            auth_salt: b64Encode(authSalt),
            auth_secret_b64: b64Encode(pwKeys.authSecret),
            recovery_salt: b64Encode(recSalt),
            recovery_auth_secret_b64: b64Encode(recKeys.recoveryAuthSecret),
            device_id: deviceId,
            device_label_ciphertext: b64Encode(labelCt),
            ik_sig_pub: b64Encode(sigKp.publicKey),
            dk_kem_pub: b64Encode(kemKp.publicKey),
            device_self_sig: b64Encode(selfSig),
            key_backup: {
              kdf_params_json: kdfParams,
              password_wrapped_vault: b64Encode(pwVault),
              recovery_wrapped_vault: b64Encode(recVault),
            },
            totp_code: totpCode,
            backup_code: backupCode,
          });
        } finally {
          await client.crypto.releaseKeyHandle?.(pwKeys.vaultKey);
          pwKeys.vaultKey.fill(0);
          pwKeys.authSecret.fill(0);
          if (recKeys) {
            await client.crypto.releaseKeyHandle?.(recKeys.recoveryVaultKey);
            recKeys.recoveryVaultKey.fill(0);
            recKeys.recoveryAuthSecret.fill(0);
          }
          vaultPlain.fill(0);
        }
        const recSaltB64 = b64Encode(recSalt);
        setPassword(recoverNewPass);
        setRecoverToken("");
        setRecoverNewPass("");
        setRecoverConfirmPass("");
        setRecoverMfaCode("");
        setMnemonic(newWords);
        setRecoverySaltB64(recSaltB64);
        setCopiedBackup(false);
        setSpotInputs({});
        const picks = new Set<number>();
        while (picks.size < 3) picks.add(Math.floor(Math.random() * 24));
        setSpotIndices([...picks].sort((a, b) => a - b));
        setBackupOrigin("admin_reset");
        setRecoverSuccess(
          "Admin reset succeeded with fresh encryption keys (older history is unreadable without your previous recovery key). Save your NEW 24-word recovery key below before signing in.",
        );
        setStep("backup");
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: Event) => {
    e.preventDefault();
    setError(null);
    if (mode === "register" || mode === "claim") {
      await startBackupFlow();
      return;
    }
    if (mode === "recover") {
      await handleRecoverSubmit(e);
      return;
    }
    if (!serverInfo) return;
    setBusy(true);
    try {
      const client = manager.createTemporaryClient(normalizedUrl);
      const res = await client.login({
        username: username.trim().toLowerCase(),
        password,
        totpCode: mfaNeeded && !mfaIsBackup ? mfaCode.trim() : null,
        backupCode: mfaNeeded && mfaIsBackup ? mfaCode.trim() : null,
        registerDeviceIfNew: true,
        deviceLabel: deviceLabel.trim() || "Campfire Desktop",
      });
      const userObj = (res.user ?? {}) as Record<string, any>;
      const kp = serializeKeypairPayload(client);
      const payload: PersistedAccountPayload = {
        user_id: String(userObj.id ?? client.userId ?? ""),
        username: String(userObj.username ?? username.trim().toLowerCase()),
        display_name: String(userObj.display_name ?? username.trim()),
        server_url: normalizedUrl,
        server_name: serverInfo.community_name || new URL(normalizedUrl).host,
        home_domain: String(userObj.home_domain ?? serverInfo.home_domain ?? new URL(normalizedUrl).host),
        device_id: client.deviceId,
        ...kp,
        ca_pem: caPem.trim() || null,
        max_upload_bytes: Number((serverInfo as any).max_upload_bytes ?? 25 * 1024 * 1024),
        cek_keyring: client.exportKeyring(),
        device_labels_cache: {
          [client.deviceId.toLowerCase()]: deviceLabel.trim() || "Campfire Desktop",
        },
        server_sig_fingerprint: serverInfo.server_sig_fingerprint_sha384,
      };
      await manager.addAndConnectAccount(payload, client, {
        missingHistoricalKeys: Boolean(res.new_device_registered),
      });
      onSuccess(
        res.new_device_registered
          ? `Signed into ${payload.server_name}. Older message history needs an existing device to share epoch keys.`
          : `Connected to ${payload.server_name} as ${payload.username}.`,
      );
      onClose();
    } catch (err) {
      if (err instanceof PortableMfaRequiredError || String(err).toLowerCase().includes("mfa_required")) {
        setMfaNeeded(true);
        setError("Two-factor authentication required. Enter your 6-digit code or a backup code.");
      } else {
        setError(String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFinalizeBackup = async (e: Event) => {
    e.preventDefault();
    if (!serverInfo) return;
    const words = mnemonic.split(" ");
    for (const idx of spotIndices) {
      if ((spotInputs[idx] ?? "").trim().toLowerCase() !== words[idx]) {
        setError(`Word #${idx + 1} does not match your recovery backup.`);
        return;
      }
    }
    if (backupOrigin === "admin_reset") {
      setError(null);
      setBackupOrigin("register");
      setMnemonic("");
      setRecoverySaltB64("");
      setSpotInputs({});
      setRecoverSuccess("New 24-word recovery key verified. Sign in with your new password.");
      setMode("login");
      setStep("auth");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const client = manager.createTemporaryClient(normalizedUrl);
      const saltBytes = recoverySaltB64 ? b64Decode(recoverySaltB64) : undefined;
      const res =
        mode === "register"
          ? await client.register({
              username: username.trim().toLowerCase(),
              displayName: displayName.trim() || username.trim(),
              password,
              recoveryKey: mnemonic,
              recoverySalt: saltBytes,
              inviteCode: inviteCode.trim() || null,
              serverPassword: serverPassword || null,
              deviceLabel: deviceLabel.trim() || "Campfire Desktop",
            } as Parameters<typeof client.register>[0] & { recoverySalt?: Uint8Array })
          : await client.claimAccount({
              claimToken: claimToken.trim(),
              password,
              recoveryKey: mnemonic,
              recoverySalt: saltBytes,
              deviceLabel: deviceLabel.trim() || "Campfire Desktop",
            } as Parameters<typeof client.claimAccount>[0] & { recoverySalt?: Uint8Array });
      const userObj = (res.user ?? {}) as Record<string, any>;
      const kp = serializeKeypairPayload(client);
      const payload: PersistedAccountPayload = {
        user_id: String(userObj.id ?? client.userId ?? ""),
        username: String(userObj.username ?? username.trim().toLowerCase()),
        display_name: String((userObj.display_name ?? displayName.trim()) || username.trim()),
        server_url: normalizedUrl,
        server_name: serverInfo.community_name || new URL(normalizedUrl).host,
        home_domain: String(userObj.home_domain ?? serverInfo.home_domain ?? new URL(normalizedUrl).host),
        device_id: client.deviceId,
        ...kp,
        ca_pem: caPem.trim() || null,
        max_upload_bytes: Number((serverInfo as any).max_upload_bytes ?? 25 * 1024 * 1024),
        cek_keyring: client.exportKeyring(),
        device_labels_cache: {
          [client.deviceId.toLowerCase()]: deviceLabel.trim() || "Campfire Desktop",
        },
        server_sig_fingerprint: serverInfo.server_sig_fingerprint_sha384,
      };
      await manager.addAndConnectAccount(payload, client);
      onSuccess(`Account ${payload.username} connected to ${payload.server_name}.`);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const downloadBackup = () => {
    const accountLabel = username.trim().toLowerCase() || (mode === "claim" ? "(assigned by claim token)" : "account");
    const content = [
      `Campfire Recovery Backup — ${serverInfo?.community_name ?? normalizedUrl}`,
      `Server: ${normalizedUrl}`,
      `Username: ${accountLabel}`,
      `Created: ${new Date().toISOString()}`,
      "",
      "24-Word BIP-39 Recovery Key (keep offline and private):",
      mnemonic,
      "",
      `Recovery Salt: ${recoverySaltB64}`,
      "",
    ].join("\n");
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = sanitizeDownloadFilename(`campfire-recovery-${username.trim().toLowerCase() || "account"}.txt`);
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const mnemonicWords = mnemonic ? mnemonic.split(" ") : [];

  return (
    <div
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Add Campfire Server and Account"
      onMouseDown={(e) => {
        if (canClose && e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={cardRef} class="panel-card modal-card modal-lg">
        <div class="modal-header">
          <div>
            <h2 class="panel-title">Add Campfire Server & Account</h2>
            <p class="muted small">
              {step === "server" && "Step 1 of 2 — Connect to server & verify identity"}
              {step === "auth" && `Step 2 of 2 — ${serverInfo?.community_name ?? normalizedUrl}`}
              {step === "backup" && "Save & verify your 24-word Recovery Key"}
            </p>
          </div>
          {canClose && (
            <button class="icon-btn" type="button" onClick={onClose} aria-label="Close">
              ×
            </button>
          )}
        </div>

        {error && <div class="alert alert-danger" role="alert">{error}</div>}
        {recoverSuccess && <div class="trust-pill verified" role="status">{recoverSuccess}</div>}

        {step === "server" && (
          <form class="stack" onSubmit={handleDiscover}>
            <label class="field">
              <span>Server URL</span>
              <input
                type="text"
                value={serverInput}
                onInput={(e) => setServerInput((e.target as HTMLInputElement).value)}
                placeholder="https://campfire.example.org"
                autoFocus
                required
              />
            </label>
            <button
              type="button"
              class="link-btn"
              onClick={() => setShowCaPem(!showCaPem)}
            >
              {showCaPem ? "Hide LAN / Self-Signed CA PEM" : "LAN / Self-Signed Server? Attach Custom CA PEM"}
            </button>
            {showCaPem && (
              <label class="field">
                <span>Custom CA Certificate (PEM)</span>
                <textarea
                  rows={4}
                  value={caPem}
                  onInput={(e) => setCaPem((e.target as HTMLTextAreaElement).value)}
                  placeholder="-----BEGIN CERTIFICATE-----"
                />
              </label>
            )}
            <div class="row-end">
              <button class="btn btn-primary" type="submit" disabled={busy}>
                {busy ? "Checking server…" : "Discover Server"}
              </button>
            </div>

            {serverInfo && (
              <div class="tofu-card">
                <div class="tofu-title">{serverInfo.community_name}</div>
                <div class="small muted">
                  Version {serverInfo.server_version} · Encryption: Verified
                  {serverInfo.require_invite ? " · Invite Required" : " · Open Registration"}
                </div>
                {tofuStatus !== "mismatch" && (
                  <div class="fingerprint-box">{formatSafetyCode(serverInfo.server_sig_fingerprint_sha384)}</div>
                )}
                {tofuStatus === "mismatch" && (
                  <div class="stack">
                    <div class="alert alert-danger">
                      <strong>Saved security key does not match.</strong> This can happen after a server reinstall, or if someone is trying to intercept your connection. Do not continue unless the server admin confirmed the new Safety Code below.
                    </div>
                    <div class="small muted">Saved Safety Code (Old)</div>
                    <div class="fingerprint-box">{formatSafetyCode(pinnedFp ?? "")}</div>
                    <div class="small muted">Received Safety Code (New)</div>
                    <div class="fingerprint-box">{formatSafetyCode(serverInfo.server_sig_fingerprint_sha384)}</div>
                    {repinStep === 0 ? (
                      <div class="row-start">
                        <button
                          class="btn"
                          type="button"
                          disabled={repinBusy}
                          onClick={() => setRepinStep(1)}
                        >
                          Forget Old Pin & Trust New Key
                        </button>
                      </div>
                    ) : (
                      <div class="alert alert-warning stack">
                        <div class="small">
                          Are you sure? Replacing the saved key stops warning about this change and trusts the new Safety Code for future connections.
                        </div>
                        <div class="row-start">
                          <button
                            class="btn"
                            type="button"
                            disabled={repinBusy}
                            onClick={() => setRepinStep(0)}
                          >
                            Cancel
                          </button>
                          <button
                            class="btn btn-danger"
                            type="button"
                            disabled={repinBusy}
                            onClick={() => void handleConfirmRepin()}
                          >
                            {repinBusy ? "Updating…" : "Confirm: Replace Saved Key"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {tofuStatus === "matched" && (
                  <div class="small muted">Verified against your saved server key.</div>
                )}
                {tofuStatus === "new" && (
                  <label class="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tofuConfirmed}
                      onChange={(e) => setTofuConfirmed((e.target as HTMLInputElement).checked)}
                    />
                    <span>I trust this server's Safety Code.</span>
                  </label>
                )}
                <div class="row-end">
                  <button
                    class="btn btn-primary"
                    type="button"
                    disabled={!tofuConfirmed || tofuStatus === "mismatch" || repinBusy}
                    onClick={() => void proceedToAuth()}
                  >
                    Continue
                  </button>
                </div>
              </div>
            )}
          </form>
        )}

        {step === "auth" && (
          <form class="stack" onSubmit={handleLogin}>
            <div class="segmented">
              <button type="button" class={mode === "login" ? "seg active" : "seg"} onClick={() => { setMode("login"); setMfaNeeded(false); setError(null); }}>
                Sign In
              </button>
              <button type="button" class={mode === "register" ? "seg active" : "seg"} onClick={() => { setMode("register"); setMfaNeeded(false); setError(null); }}>
                Register New Account
              </button>
              <button type="button" class={mode === "claim" ? "seg active" : "seg"} onClick={() => { setMode("claim"); setMfaNeeded(false); setError(null); }}>
                Claim Account
              </button>
              <button type="button" class={mode === "recover" ? "seg active" : "seg"} onClick={() => { setMode("recover"); setMfaNeeded(false); setError(null); setRecoverSuccess(null); }}>
                Recover / Reset
              </button>
            </div>

            {mode === "claim" ? (
              <label class="field">
                <span>One-Time Admin Claim Token</span>
                <input
                  type="text"
                  value={claimToken}
                  onInput={(e) => setClaimToken((e.target as HTMLInputElement).value)}
                  required
                />
              </label>
            ) : (
              <label class="field">
                <span>Username</span>
                <input
                  type="text"
                  value={username}
                  onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
                  placeholder="alice"
                  required
                />
              </label>
            )}

            {mode === "register" && (
              <>
                <label class="field">
                  <span>Display Name</span>
                  <input
                    type="text"
                    value={displayName}
                    onInput={(e) => setDisplayName((e.target as HTMLInputElement).value)}
                    placeholder="Alice"
                  />
                </label>
                <label class="field">
                  <span>
                    Invite Code {serverInfo?.require_invite ? "(Required)" : "(Optional)"}
                  </span>
                  <input
                    type="text"
                    value={inviteCode}
                    onInput={(e) => setInviteCode((e.target as HTMLInputElement).value)}
                    required={Boolean(serverInfo?.require_invite)}
                    placeholder="CAMP-XXXX-XXXX"
                  />
                </label>
                <label class="field">
                  <span>Server Password (if required by server)</span>
                  <input
                    type="password"
                    value={serverPassword}
                    onInput={(e) => setServerPassword((e.target as HTMLInputElement).value)}
                  />
                </label>
              </>
            )}

            {mode === "recover" ? (
              <>
                <div class="segmented">
                  <button
                    type="button"
                    class={recoverKind === "mnemonic" ? "seg active" : "seg"}
                    onClick={() => { setRecoverKind("mnemonic"); setError(null); }}
                  >
                    24-Word Recovery Key
                  </button>
                  <button
                    type="button"
                    class={recoverKind === "admin_token" ? "seg active" : "seg"}
                    onClick={() => { setRecoverKind("admin_token"); setError(null); }}
                  >
                    Admin Reset Token
                  </button>
                </div>
                {recoverKind === "mnemonic" ? (
                  <>
                    <label class="field">
                      <span>24-Word Recovery Phrase ({countWords(recoverWords)} / 24 words)</span>
                      <textarea
                        rows={3}
                        value={recoverWords}
                        onInput={(e) => setRecoverWords((e.target as HTMLTextAreaElement).value)}
                        placeholder="word1 word2 word3 ... word24"
                        required
                      />
                    </label>
                    <details
                      class="field"
                      open={showLegacySalt}
                      onToggle={(e) => setShowLegacySalt((e.currentTarget as HTMLDetailsElement).open)}
                    >
                      <summary class="muted" style={{ cursor: "pointer", fontSize: "0.82em" }}>
                        Advanced: manual recovery salt (legacy servers)
                      </summary>
                      <input
                        ref={recoverSaltRef}
                        type="text"
                        value={recoverSaltInput}
                        onInput={(e) => setRecoverSaltInput((e.target as HTMLInputElement).value)}
                        placeholder="Only needed for older servers without /recovery/params"
                      />
                    </details>
                  </>
                ) : (
                  <label class="field">
                    <span>One-Time Admin Reset Token</span>
                    <input
                      type="text"
                      value={recoverToken}
                      onInput={(e) => setRecoverToken((e.target as HTMLInputElement).value)}
                      required
                    />
                  </label>
                )}
                <label class="field">
                  <span>New Password (10+ characters)</span>
                  <input
                    type="password"
                    value={recoverNewPass}
                    onInput={(e) => setRecoverNewPass((e.target as HTMLInputElement).value)}
                    required
                  />
                </label>
                <label class="field">
                  <span>Confirm New Password</span>
                  <input
                    type="password"
                    value={recoverConfirmPass}
                    onInput={(e) => setRecoverConfirmPass((e.target as HTMLInputElement).value)}
                    required
                  />
                </label>
                <label class="field">
                  <span>Two-Step or Backup Code (if enabled)</span>
                  <input
                    type="text"
                    value={recoverMfaCode}
                    onInput={(e) => setRecoverMfaCode((e.target as HTMLInputElement).value)}
                    placeholder="Optional"
                  />
                </label>
              </>
            ) : (
              <>
                <label class="field">
                  <span>Password</span>
                  <input
                    type="password"
                    value={password}
                    onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                    required
                  />
                </label>

                {(mode === "register" || mode === "claim") && (
                  <label class="field">
                    <span>Confirm Password</span>
                    <input
                      type="password"
                      value={confirmPassword}
                      onInput={(e) => setConfirmPassword((e.target as HTMLInputElement).value)}
                      required
                    />
                  </label>
                )}
              </>
            )}

            <label class="field">
              <span>Device Label</span>
              <input
                type="text"
                value={deviceLabel}
                onInput={(e) => setDeviceLabel((e.target as HTMLInputElement).value)}
                placeholder="Campfire Desktop"
              />
            </label>

            {mode === "login" && mfaNeeded && (
              <div class="tofu-card">
                <label class="field">
                  <span>{mfaIsBackup ? "Single-Use Backup Code" : "6-Digit Authenticator Code (TOTP)"}</span>
                  <input
                    type="text"
                    value={mfaCode}
                    onInput={(e) => setMfaCode((e.target as HTMLInputElement).value)}
                    placeholder={mfaIsBackup ? "XXXX-XXXX" : "123456"}
                    autoFocus
                    required
                  />
                </label>
                <button
                  type="button"
                  class="link-btn"
                  onClick={() => {
                    setMfaIsBackup(!mfaIsBackup);
                    setMfaCode("");
                  }}
                >
                  {mfaIsBackup ? "Use authenticator code instead" : "Use a single-use backup code"}
                </button>
              </div>
            )}

            <div class="row-between">
              <button class="btn" type="button" onClick={() => setStep("server")}>
                Back
              </button>
              <button class="btn btn-primary" type="submit" disabled={busy}>
                {busy
                  ? "Working…"
                  : mode === "login"
                    ? "Sign In"
                    : mode === "recover"
                      ? "Reset Password"
                      : "Generate Recovery Key"}
              </button>
            </div>
          </form>
        )}

        {step === "backup" && (
          <form class="stack" onSubmit={handleFinalizeBackup}>
            <div class="alert alert-warning">
              Write these 24 words down offline. Campfire is zero-knowledge — losing both your password and recovery key means losing access to encrypted history.
            </div>
            <div class="mnemonic-grid">
              {mnemonicWords.map((w, i) => (
                <div class="mnemonic-word" key={i}>
                  <span class="muted">{i + 1}.</span> {w}
                </div>
              ))}
            </div>
            {recoverySaltB64 && (
              <details class="field">
                <summary class="muted" style={{ cursor: "pointer", fontSize: "0.82em" }}>
                  Optional legacy server salt (also saved in downloadable .txt backup)
                </summary>
                <code class="fingerprint-box">{recoverySaltB64}</code>
              </details>
            )}
            <div class="row-start">
              <button
                class="btn"
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(`${mnemonic}\n\nRecovery Salt: ${recoverySaltB64}`)
                    .then(() => setCopiedBackup(true))
                    .catch(() => setError("Could not copy to clipboard. Use Save Printable Backup (.txt) instead."));
                }}
              >
                {copiedBackup ? "Copied" : "Copy 24 Words & Salt"}
              </button>
              <button class="btn" type="button" onClick={downloadBackup}>
                Save Printable Backup (.txt)
              </button>
            </div>
            <div class="tofu-card">
              <div class="tofu-title">Spot-Check Verification</div>
              <p class="small muted">Confirm these 3 words from your backup before creating your account:</p>
              <div class="spot-grid">
                {spotIndices.map((idx) => (
                  <label class="field" key={idx}>
                    <span>Word #{idx + 1}</span>
                    <input
                      type="text"
                      value={spotInputs[idx] ?? ""}
                      onInput={(e) =>
                        setSpotInputs({
                          ...spotInputs,
                          [idx]: (e.target as HTMLInputElement).value,
                        })
                      }
                      required
                    />
                  </label>
                ))}
              </div>
            </div>
            <div class="row-between">
              {backupOrigin !== "admin_reset" ? (
                <button class="btn" type="button" onClick={() => setStep("auth")}>
                  Back
                </button>
              ) : (
                <span />
              )}
              <button class="btn btn-primary" type="submit" disabled={busy}>
                {busy
                  ? "Registering PQ identity…"
                  : backupOrigin === "admin_reset"
                    ? "Confirm Saved & Continue to Sign In"
                    : "Create & Connect Account"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
