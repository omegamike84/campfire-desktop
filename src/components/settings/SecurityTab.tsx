import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  ARGON2_MEMORY_KIB,
  ARGON2_PARALLELISM,
  ARGON2_SALT_LEN,
  ARGON2_TIME_COST,
  VAULT_AAD_PASSWORD,
  VAULT_AAD_RECOVERY,
  b64Decode,
  b64Encode,
  hexEncode,
  utf8Encode,
  validateMnemonic24,
  type ContactCard,
  type ReachabilityTier,
} from "@campfire/sdk/browser";
import {
  storeStatus,
  storeSwitchToOsKeyring,
  storeSwitchToPassphrase,
} from "../../sdk/storeClient";
import type { AccountRuntimeState } from "../../services/accountManager";
import type { DesktopPreferences, KeystoreStatus } from "../../types";
import { formatSafetyCode } from "../FingerprintModal";
import { qrToSvgPath } from "../../utils/qrSvg";
import {
  REACHABILITY_OPTIONS,
  copyTextToClipboard,
  deriveAuthSecret,
  deriveDiscoverabilityLabel,
  downloadTextFile,
  formatBackupCodesText,
  formatShortTimestamp,
  friendlySettingsError,
  validateRecoveryWords,
} from "./settingsHelpers";

interface SecurityTabProps {
  prefs: DesktopPreferences;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
  accounts: AccountRuntimeState[];
  selectedAccountKey: string;
  onSelectAccountKey: (key: string) => void;
  onLockKeystore: () => void;
  onOpenFingerprint?: (accountKey?: string) => void;
  onShowToast?: (message: string, kind?: "info" | "success" | "warning" | "danger") => void;
}

interface DeviceRow {
  device_id: string;
  device_label_ciphertext: string;
  fingerprint_sha384: string;
  created_at: string;
  revoked_at?: string | null;
  is_current: boolean;
}

interface MfaState {
  mfa_enabled: boolean;
  backup_codes_remaining: number;
  mfa_enrollment_required: boolean;
  email_configured: boolean;
}

export function SecurityTab({
  prefs,
  onUpdatePrefs,
  accounts,
  selectedAccountKey,
  onSelectAccountKey,
  onLockKeystore,
  onOpenFingerprint,
  onShowToast,
}: SecurityTabProps) {
  const account = accounts.find((a) => a.accountKey === selectedAccountKey) ?? accounts[0] ?? null;

  const [banner, setBanner] = useState<{ kind: "success" | "danger"; text: string } | null>(null);

  // Keystore state (works even without an account)
  const [ks, setKs] = useState<KeystoreStatus | null>(null);
  const [ksPass, setKsPass] = useState("");
  const [ksPassConfirm, setKsPassConfirm] = useState("");
  const [ksBusy, setKsBusy] = useState(false);

  // MFA state
  const [mfa, setMfa] = useState<MfaState | null>(null);
  const [enrollData, setEnrollData] = useState<{
    secret_b32: string;
    otpauth_uri: string;
    pending_enrollment_token: string;
  } | null>(null);
  const [enrollCode, setEnrollCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [regenCode, setRegenCode] = useState("");
  const [regenArmed, setRegenArmed] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [disableArmed, setDisableArmed] = useState(false);
  const [mfaBusy, setMfaBusy] = useState(false);

  const enrollQr = useMemo(() => {
    if (!enrollData?.otpauth_uri) return null;
    try {
      return { ok: true as const, svg: qrToSvgPath(enrollData.otpauth_uri, 4) };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : "Could not generate QR code for this setup URI.",
      };
    }
  }, [enrollData?.otpauth_uri]);

  // Devices state
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [deviceConfirm, setDeviceConfirm] = useState<{ id: string; action: "revoke" | "delete" } | null>(null);

  // Safety Fingerprint
  const [myFingerprint, setMyFingerprint] = useState<string | null>(null);

  // Recovery Reset state
  const [recOpen, setRecOpen] = useState(false);
  const [recWords, setRecWords] = useState("");
  const [recSalt, setRecSalt] = useState("");
  const [recNewPass, setRecNewPass] = useState("");
  const [recNewPassConfirm, setRecNewPassConfirm] = useState("");
  const [recCode, setRecCode] = useState("");
  const [recBusy, setRecBusy] = useState(false);

  // Reachability & contact cards
  const [reachability, setReachability] = useState<ReachabilityTier>("friends_only");
  const [quarantineUnpeered, setQuarantineUnpeered] = useState(true);
  const [reachBusy, setReachBusy] = useState(false);
  const [cards, setCards] = useState<ContactCard[]>([]);
  const [cardLabel, setCardLabel] = useState("");
  const [cardMaxUses, setCardMaxUses] = useState(5);
  const [cardHours, setCardHours] = useState(168);
  const [cardBusy, setCardBusy] = useState(false);
  const [confirmDeleteCardId, setConfirmDeleteCardId] = useState<string | null>(null);
  const [freshCardUri, setFreshCardUri] = useState<string | null>(null);

  // AI Memory Controls
  const [aiBots, setAiBots] = useState<Array<{ id: string; display_name: string; username: string }>>([]);
  const [aiBotsLoadFailed, setAiBotsLoadFailed] = useState(false);
  const [aiBotCustomMode, setAiBotCustomMode] = useState(false);
  const [showLegacyRecSalt, setShowLegacyRecSalt] = useState(false);
  const recSaltInputRef = useRef<HTMLInputElement | null>(null);
  const customBotInputRef = useRef<HTMLInputElement | null>(null);
  const [aiBotId, setAiBotId] = useState("");
  const [aiMemoryResult, setAiMemoryResult] = useState<Record<string, any> | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiForgetArmed, setAiForgetArmed] = useState(false);

  const loadGenRef = useRef(0);
  const activeKeyRef = useRef<string | null>(account?.accountKey ?? null);
  activeKeyRef.current = account?.accountKey ?? null;

  const report = (text: string, kind: "success" | "danger" = "success") => {
    setBanner({ kind, text });
    onShowToast?.(text, kind);
  };

  const clearRecoveryForm = () => {
    setRecWords("");
    setRecSalt("");
    setRecNewPass("");
    setRecNewPassConfirm("");
    setRecCode("");
  };

  useEffect(() => {
    let cancelled = false;
    void storeStatus()
      .then((st) => {
        if (!cancelled) setKs(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshAccountSecurity = async (acc: AccountRuntimeState) => {
    const gen = ++loadGenRef.current;
    const expectedKey = acc.accountKey;
    setDevicesLoading(true);
    try {
      const [mfaRes, devRes, cardsRes, meRes, usersRes] = await Promise.allSettled([
        acc.client.getMfaStatus(),
        acc.client.listMyDevices(),
        acc.client.listContactCards(),
        acc.client.getMe(),
        acc.client.listUsers({ paginated: false }),
      ]);
      if (loadGenRef.current !== gen || activeKeyRef.current !== expectedKey) return;
      if (mfaRes.status === "fulfilled") setMfa(mfaRes.value);
      if (devRes.status === "fulfilled") setDevices(devRes.value);
      if (cardsRes.status === "fulfilled") setCards(cardsRes.value);
      if (usersRes.status === "fulfilled" && Array.isArray(usersRes.value)) {
        const bots = usersRes.value
          .filter((u: any) => u && Boolean(u.is_bot))
          .map((u: any) => ({
            id: String(u.id),
            display_name: String(u.display_name ?? u.username ?? "Bot"),
            username: String(u.username ?? ""),
          }));
        setAiBots(bots);
        setAiBotsLoadFailed(false);
        if (bots.length === 0) setAiBotCustomMode(true);
      } else if (usersRes.status === "rejected") {
        setAiBotsLoadFailed(true);
        setAiBotCustomMode(true);
      }
      if (meRes.status === "fulfilled") {
        const tier = meRes.value.inbound_reachability;
        if (
          tier === "friends_only" ||
          tier === "peered_servers" ||
          tier === "constellation_servers" ||
          tier === "message_requests" ||
          tier === "contact_card_only"
        ) {
          setReachability(tier);
        }
        const qVal = (meRes.value as { quarantine_unpeered_requests?: boolean })
          .quarantine_unpeered_requests;
        if (typeof qVal === "boolean") {
          setQuarantineUnpeered(qVal);
        }
      }
      if (acc.client.sigKeypair) {
        const fp = await acc.client.crypto
          .sigFingerprintSha384(acc.client.sigKeypair.publicKey)
          .catch(() => null);
        if (loadGenRef.current !== gen || activeKeyRef.current !== expectedKey) return;
        setMyFingerprint(fp ? hexEncode(fp) : null);
      }
    } finally {
      if (loadGenRef.current === gen && activeKeyRef.current === expectedKey) {
        setDevicesLoading(false);
      }
    }
  };

  useEffect(() => {
    loadGenRef.current += 1;
    setBanner(null);
    setEnrollData(null);
    setBackupCodes(null);
    setRegenArmed(false);
    setRegenCode("");
    setDisableArmed(false);
    setDisablePassword("");
    setDisableCode("");
    setDeviceConfirm(null);
    setConfirmDeleteCardId(null);
    setFreshCardUri(null);
    setAiMemoryResult(null);
    setAiForgetArmed(false);
    setRecOpen(false);
    clearRecoveryForm();
    if (!account) {
      setMfa(null);
      setDevices([]);
      setCards([]);
      setMyFingerprint(null);
      setDevicesLoading(false);
      return;
    }
    void refreshAccountSecurity(account);
    return () => {
      loadGenRef.current += 1;
    };
  }, [account?.accountKey]);

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyTextToClipboard(text);
    report(ok ? `${label} copied to clipboard.` : `Could not copy ${label}.`, ok ? "success" : "danger");
  };

  // --- Keystore Mode Switch ---
  const handleSwitchToPassphrase = async (e: Event) => {
    e.preventDefault();
    if (ksPass.length < 8) {
      report("Master passphrase must be at least 8 characters.", "danger");
      return;
    }
    if (ksPass !== ksPassConfirm) {
      report("Passphrases do not match.", "danger");
      return;
    }
    setKsBusy(true);
    try {
      const next = await storeSwitchToPassphrase(ksPass);
      setKs(next);
      setKsPass("");
      setKsPassConfirm("");
      report("Switched keystore unlock to local Master Passphrase.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not switch keystore unlock mode."), "danger");
    } finally {
      setKsBusy(false);
    }
  };

  const handleSwitchToOsKeyring = async () => {
    setKsBusy(true);
    try {
      const next = await storeSwitchToOsKeyring();
      setKs(next);
      report("Switched keystore unlock to your OS Keyring.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not switch to OS Keyring."), "danger");
    } finally {
      setKsBusy(false);
    }
  };

  // --- MFA ---
  const handleEnrollMfa = async () => {
    if (!account) return;
    setMfaBusy(true);
    setBackupCodes(null);
    try {
      const res = await account.client.enrollMfa();
      setEnrollData(res);
      setEnrollCode("");
    } catch (err) {
      report(friendlySettingsError(err, "Could not start two-step sign-in setup."), "danger");
    } finally {
      setMfaBusy(false);
    }
  };

  const handleConfirmMfa = async (e: Event) => {
    e.preventDefault();
    if (!account || !enrollData) return;
    const code = enrollCode.trim();
    if (!/^\d{6}$/.test(code)) {
      report("Enter the 6-digit code from your authenticator app.", "danger");
      return;
    }
    setMfaBusy(true);
    try {
      const res = await account.client.confirmMfa(enrollData.pending_enrollment_token, code);
      setBackupCodes(res.backup_codes);
      setEnrollData(null);
      setEnrollCode("");
      const st = await account.client.getMfaStatus();
      setMfa(st);
      report("Two-step sign-in enabled. Save your backup codes now!");
    } catch (err) {
      report(friendlySettingsError(err, "Could not verify your authenticator code."), "danger");
    } finally {
      setMfaBusy(false);
    }
  };

  const handleRegenBackupCodes = async (e: Event) => {
    e.preventDefault();
    if (!account) return;
    const code = regenCode.trim();
    if (!/^\d{6}$/.test(code)) {
      report("Enter your current 6-digit authenticator code.", "danger");
      return;
    }
    setMfaBusy(true);
    try {
      const res = await account.client.regenerateMfaBackupCodes(code);
      setBackupCodes(res.backup_codes);
      setRegenCode("");
      setRegenArmed(false);
      const st = await account.client.getMfaStatus();
      setMfa(st);
      report("Backup codes regenerated. Previous codes no longer work.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not regenerate backup codes."), "danger");
    } finally {
      setMfaBusy(false);
    }
  };

  const handleDisableMfa = async (e: Event) => {
    e.preventDefault();
    if (!account) return;
    if (mfa?.mfa_enrollment_required) {
      report("This server requires two-step sign-in, so it cannot be turned off.", "danger");
      return;
    }
    if (!disablePassword || !disableCode.trim()) {
      report("Enter your account password and a current two-step or backup code.", "danger");
      return;
    }
    setMfaBusy(true);
    try {
      const authSecretB64 = await deriveAuthSecret(account.client, account.payload.username, disablePassword);
      const code = disableCode.trim();
      await account.client.disableMfa({
        auth_secret_b64: authSecretB64,
        totp_code: /^\d{6}$/.test(code) ? code : undefined,
        backup_code: !/^\d{6}$/.test(code) ? code : undefined,
      });
      setDisablePassword("");
      setDisableCode("");
      setDisableArmed(false);
      setBackupCodes(null);
      const st = await account.client.getMfaStatus();
      setMfa(st);
      report("Two-step sign-in disabled.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not disable two-step sign-in."), "danger");
    } finally {
      setMfaBusy(false);
    }
  };

  // --- Devices ---
  const handleDeviceAction = async (deviceId: string, action: "revoke" | "delete") => {
    if (!account) return;
    try {
      if (action === "revoke") {
        await account.client.revokeDevice(deviceId);
        report("Device access revoked.");
      } else {
        await account.client.deleteDevice(deviceId);
        report("Device removed.");
      }
      setDeviceConfirm(null);
      const updated = await account.client.listMyDevices();
      if (activeKeyRef.current === account.accountKey) setDevices(updated);
    } catch (err) {
      report(friendlySettingsError(err, "Could not update that device."), "danger");
    }
  };

  // --- Recovery Reset ---
  const handleRecoveryReset = async (e: Event) => {
    e.preventDefault();
    if (!account) return;
    if (!account.client.sigKeypair) {
      report("Device signing key is unavailable.", "danger");
      return;
    }
    const wordCheck = validateRecoveryWords(recWords);
    if (!wordCheck.ok) {
      report(wordCheck.error ?? "Invalid recovery phrase.", "danger");
      return;
    }
    const validChecksum = await validateMnemonic24(wordCheck.normalized);
    if (!validChecksum) {
      report("Recovery phrase checksum did not match. Double-check every word and order.", "danger");
      return;
    }
    if (recNewPass.length < 10) {
      report("New password must be at least 10 characters.", "danger");
      return;
    }
    if (recNewPass !== recNewPassConfirm) {
      report("New passwords do not match.", "danger");
      return;
    }

    setRecBusy(true);
    try {
      let saltB64 = recSalt.trim();
      let recKdf: Record<string, unknown> = {};
      if (!saltB64) {
        try {
          const rp = await account.client.recoveryParams(account.payload.username);
          if (rp.recovery_salt) saltB64 = rp.recovery_salt.trim();
          recKdf = rp.kdf_params_json ?? {};
        } catch (rpErr) {
          const anyErr = rpErr as { status?: number; statusCode?: number; message?: string };
          const code = anyErr?.status ?? anyErr?.statusCode;
          const is404 = code === 404 || code === 405 || /\b(404|405)\b/.test(String(anyErr?.message ?? rpErr));
          if (!is404) throw rpErr;
          const lc = (await account.client.loginChallenge(account.payload.username)) as {
            recovery_salt?: string;
            kdf_params_json?: Record<string, unknown>;
          };
          if (lc.recovery_salt) saltB64 = lc.recovery_salt.trim();
          recKdf = lc.kdf_params_json ?? {};
        }
      }
      if (!saltB64) {
        setShowLegacyRecSalt(true);
        window.setTimeout(() => recSaltInputRef.current?.focus(), 0);
        report("This legacy server does not provide recovery parameters. Paste the Recovery Salt from your saved recovery kit below.", "danger");
        return;
      }
      const saltBytes = b64Decode(saltB64);
      const initMem = Number(recKdf.memory_kib ?? ARGON2_MEMORY_KIB);
      const initTime = Number(recKdf.time_cost ?? ARGON2_TIME_COST);
      const initPar = Number(recKdf.parallelism ?? ARGON2_PARALLELISM);
      const recKeys = await account.client.crypto.deriveRecoveryKeys(
        utf8Encode(wordCheck.normalized),
        saltBytes,
        { memoryKib: initMem, timeCost: initTime, parallelism: initPar },
      );
      let unwrapKeys: typeof recKeys | null = null;
      let newPwKeys: Awaited<ReturnType<typeof account.client.crypto.derivePasswordKeys>> | null = null;
      let vaultPlain: Uint8Array | null = null;
      try {
        const code = recCode.trim();
        const ch = await account.client.recoveryChallenge({
          username: account.payload.username,
          recovery_auth_secret_b64: b64Encode(recKeys.recoveryAuthSecret),
          totp_code: code && /^\d{6}$/.test(code) ? code : undefined,
          backup_code: code && !/^\d{6}$/.test(code) ? code : undefined,
        });

        // Only re-run Argon2id if the server returned different KDF parameters.
        const kdf = ch.kdf_params_json ?? {};
        const memoryKib = Number(kdf.memory_kib ?? ARGON2_MEMORY_KIB);
        const timeCost = Number(kdf.time_cost ?? ARGON2_TIME_COST);
        const parallelism = Number(kdf.parallelism ?? ARGON2_PARALLELISM);
        unwrapKeys =
          memoryKib === initMem && timeCost === initTime && parallelism === initPar
            ? recKeys
            : await account.client.crypto.deriveRecoveryKeys(
                utf8Encode(wordCheck.normalized),
                saltBytes,
                { memoryKib, timeCost, parallelism },
              );
        vaultPlain = await account.client.crypto.unwrapVault(
          unwrapKeys.recoveryVaultKey,
          b64Decode(ch.recovery_wrapped_vault),
          VAULT_AAD_RECOVERY,
        );

        const newAuthSalt = await account.client.crypto.randomBytes(ARGON2_SALT_LEN);
        const newKdf = {
          alg: "argon2id",
          memory_kib: ARGON2_MEMORY_KIB,
          parallelism: ARGON2_PARALLELISM,
          time_cost: ARGON2_TIME_COST,
        };
        newPwKeys = await account.client.crypto.derivePasswordKeys(
          utf8Encode(recNewPass),
          newAuthSalt,
          {
            memoryKib: newKdf.memory_kib,
            timeCost: newKdf.time_cost,
            parallelism: newKdf.parallelism,
          },
        );
        const newWrappedVault = await account.client.crypto.wrapVault(
          newPwKeys.vaultKey,
          vaultPlain,
          VAULT_AAD_PASSWORD,
        );
        const newAuthSaltB64 = b64Encode(newAuthSalt);
        const newAuthSecretB64 = b64Encode(newPwKeys.authSecret);
        const vaultSha384Hex = hexEncode(await account.client.crypto.sha384(newWrappedVault));
        const canonicalKdfJson = JSON.stringify({
          memory_kib: newKdf.memory_kib,
          parallelism: newKdf.parallelism,
          time_cost: newKdf.time_cost,
        });
        const resetMsg = utf8Encode(
          `${ch.challenge_id}|${ch.challenge_nonce_b64}|${newAuthSaltB64}|${newAuthSecretB64}|${vaultSha384Hex}|${canonicalKdfJson}`,
        );
        const sig = await account.client.crypto.hybridSign(
          account.client.sigKeypair.privateKey,
          utf8Encode("campfire-recovery-reset-v2|"),
          resetMsg,
        );
        await account.client.recoveryComplete({
          challenge_id: ch.challenge_id,
          device_id: account.payload.device_id,
          new_auth_salt_b64: newAuthSaltB64,
          new_auth_secret_b64: newAuthSecretB64,
          new_password_wrapped_vault: b64Encode(newWrappedVault),
          kdf_params_json: newKdf,
          signature_b64: b64Encode(sig),
        });
      } finally {
        await account.client.crypto.releaseKeyHandle?.(recKeys.recoveryVaultKey);
        if (unwrapKeys && unwrapKeys !== recKeys) {
          await account.client.crypto.releaseKeyHandle?.(unwrapKeys.recoveryVaultKey);
          unwrapKeys.recoveryVaultKey.fill(0);
          unwrapKeys.recoveryAuthSecret.fill(0);
        }
        recKeys.recoveryVaultKey.fill(0);
        recKeys.recoveryAuthSecret.fill(0);
        if (newPwKeys) {
          await account.client.crypto.releaseKeyHandle?.(newPwKeys.vaultKey);
          newPwKeys.vaultKey.fill(0);
          newPwKeys.authSecret.fill(0);
        }
        vaultPlain?.fill(0);
      }
      clearRecoveryForm();
      setRecOpen(false);
      report("Password updated and key backup re-encrypted. All devices (including this one) must sign back in.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not reset password using that recovery kit."), "danger");
    } finally {
      setRecBusy(false);
    }
  };

  // --- Reachability & Contact Cards ---
  const handleReachabilityChange = async (tier: ReachabilityTier, nextQuarantine?: boolean) => {
    if (!account) return;
    setReachBusy(true);
    const qFlag = nextQuarantine !== undefined ? nextQuarantine : quarantineUnpeered;
    try {
      await account.client.setReachability(tier, { quarantineUnpeeredRequests: qFlag });
      setReachability(tier);
      setQuarantineUnpeered(qFlag);
      report("Direct message reachability updated.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not update reachability settings."), "danger");
    } finally {
      setReachBusy(false);
    }
  };

  const handleCreateCard = async (e: Event) => {
    e.preventDefault();
    if (!account) return;
    setCardBusy(true);
    setFreshCardUri(null);
    try {
      const card = await account.client.createContactCard({
        label: cardLabel.trim(),
        maxUses: Math.max(1, Math.min(100, cardMaxUses)),
        expiresInHours: cardHours > 0 ? cardHours : null,
      });
      setCardLabel("");
      setCards((prev) => [card, ...prev]);
      if (card.contact_uri) {
        setFreshCardUri(card.contact_uri);
      }
      report("Contact card link created.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not create a contact card link."), "danger");
    } finally {
      setCardBusy(false);
    }
  };

  const handleDeleteCard = async (cardId: string) => {
    if (!account) return;
    try {
      await account.client.deleteContactCard(cardId);
      setCards((prev) => prev.filter((c) => c.id !== cardId));
      setConfirmDeleteCardId(null);
      report("Contact card deleted.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not delete that contact card."), "danger");
    }
  };

  // --- AI Memory Controls ---
  const handleLookupAiMemories = async () => {
    if (!account || !aiBotId.trim()) {
      report("Enter an AI agent user ID first.", "danger");
      return;
    }
    setAiBusy(true);
    setAiForgetArmed(false);
    try {
      const res = await account.client.listMyAiMemories(aiBotId.trim(), false);
      setAiMemoryResult(res);
      report("AI memory request loaded.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not load AI memory records."), "danger");
    } finally {
      setAiBusy(false);
    }
  };

  const handleForgetAiMemories = async () => {
    if (!account || !aiBotId.trim()) return;
    setAiBusy(true);
    try {
      const res = await account.client.forgetMyAiMemories(aiBotId.trim());
      setAiMemoryResult(res);
      setAiForgetArmed(false);
      report("Purge request sent to this AI agent.");
    } catch (err) {
      report(friendlySettingsError(err, "Could not send purge request."), "danger");
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="stack" style={{ gap: "14px" }}>
      {accounts.length > 1 && (
        <label className="field">
          <span className="field-label">Account</span>
          <select
            className="select"
            aria-label="Select account for security settings"
            value={account?.accountKey ?? ""}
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

      {banner && (
        <div
          className={banner.kind === "danger" ? "alert alert-danger" : "trust-pill verified"}
          role={banner.kind === "danger" ? "alert" : "status"}
        >
          {banner.text}
        </div>
      )}

      {/* Keystore Lock Mode */}
      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Local Keystore Unlock</span>
          <span className="trust-pill verified">
            {ks?.mode === "os_keyring" ? "OS Keyring" : "Master Passphrase"}
          </span>
        </div>
        <div className="muted" style={{ fontSize: "0.78em" }}>
          Protects your saved device keys and cached messages on this computer.
        </div>
        <div className="pill-row">
          {ks?.mode === "master_passphrase" && ks.keyring_available && (
            <button
              type="button"
              className="btn sm"
              disabled={ksBusy}
              onClick={() => void handleSwitchToOsKeyring()}
            >
              Switch to OS Keyring
            </button>
          )}
          <button type="button" className="btn sm danger" onClick={onLockKeystore}>
            Lock Keystore Now
          </button>
        </div>
        <label className="field">
          <span className="field-label">Auto-lock keystore after hidden in tray</span>
          <select
            className="select"
            aria-label="Auto-lock keystore after minutes hidden in tray"
            value={String(prefs.auto_lock_tray_minutes ?? 0)}
            onChange={(e) =>
              onUpdatePrefs({
                auto_lock_tray_minutes: Number((e.target as HTMLSelectElement).value) || 0,
              })
            }
          >
            <option value="0">Off</option>
            <option value="5">5 minutes</option>
            <option value="15">15 minutes</option>
            <option value="30">30 minutes</option>
            <option value="60">60 minutes</option>
          </select>
        </label>
        {ks?.mode === "os_keyring" && (
          <form className="stack" style={{ gap: "6px" }} onSubmit={(e) => void handleSwitchToPassphrase(e)}>
            <span className="field-label">Switch to a Local Master Passphrase</span>
            <div className="settings-grid">
              <input
                type="password"
                className="input"
                aria-label="New master passphrase"
                placeholder="New passphrase (8+ chars)"
                value={ksPass}
                onInput={(e) => setKsPass((e.target as HTMLInputElement).value)}
              />
              <input
                type="password"
                className="input"
                aria-label="Confirm master passphrase"
                placeholder="Confirm passphrase"
                value={ksPassConfirm}
                onInput={(e) => setKsPassConfirm((e.target as HTMLInputElement).value)}
              />
            </div>
            <div>
              <button type="submit" className="btn sm" disabled={ksBusy || !ksPass}>
                Switch to Master Passphrase
              </button>
            </div>
          </form>
        )}
      </div>

      {!account ? (
        <div className="settings-section">
          <span className="settings-section-title">Account Security</span>
          <p className="muted" style={{ margin: 0 }}>
            Sign in to a server to manage two-step sign-in, active devices, recovery, reachability, and AI memory controls.
          </p>
        </div>
      ) : (
        <>
          {/* TOTP MFA */}
          <div className="settings-section">
            <div className="row-between">
              <span className="settings-section-title">Two-Step Sign-In (Authenticator App)</span>
              <span className={`trust-pill ${mfa?.mfa_enabled ? "verified" : "archived"}`}>
                {mfa?.mfa_enabled
                  ? `Enabled (${mfa.backup_codes_remaining} backup left)`
                  : mfa?.mfa_enrollment_required
                    ? "Required by server"
                    : "Off"}
              </span>
            </div>

            {!mfa?.mfa_enabled && !enrollData && (
              <div>
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={mfaBusy}
                  onClick={() => void handleEnrollMfa()}
                >
                  Set Up Two-Step Sign-In
                </button>
              </div>
            )}

            {enrollData && (
              <form className="stack" style={{ gap: "8px" }} onSubmit={(e) => void handleConfirmMfa(e)}>
                <div className="muted" style={{ fontSize: "0.78em" }}>
                  Scan this QR code or add the key/link to your authenticator app, then enter the 6-digit code it displays.
                </div>
                {enrollQr?.ok ? (
                  <div className="qr-code-frame">
                    <svg
                      className="qr-code-svg"
                      role="img"
                      aria-label="Authenticator QR code"
                      viewBox={`0 0 ${enrollQr.svg.viewBoxSize} ${enrollQr.svg.viewBoxSize}`}
                    >
                      <path d={enrollQr.svg.pathData} />
                    </svg>
                  </div>
                ) : enrollQr ? (
                  <div className="muted" style={{ fontSize: "0.78em" }}>
                    QR code unavailable ({enrollQr.error}). Use the manual setup secret below instead.
                  </div>
                ) : null}
                <div className="field">
                  <span className="field-label">Manual Setup Secret</span>
                  <div className="row-start" style={{ gap: "6px" }}>
                    <code className="fingerprint-grid" style={{ flex: 1 }}>
                      {enrollData.secret_b32}
                    </code>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void handleCopy(enrollData.secret_b32, "Setup secret")}
                    >
                      Copy
                    </button>
                  </div>
                </div>
                <div className="field">
                  <span className="field-label">Authenticator Link (otpauth://)</span>
                  <div className="row-start" style={{ gap: "6px" }}>
                    <input
                      type="text"
                      className="input"
                      aria-label="Authenticator setup link (otpauth URI)"
                      readOnly
                      value={enrollData.otpauth_uri}
                      style={{ flex: 1 }}
                    />
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void handleCopy(enrollData.otpauth_uri, "Authenticator link")}
                    >
                      Copy URI
                    </button>
                  </div>
                </div>
                <div className="row-start" style={{ gap: "8px" }}>
                  <input
                    type="text"
                    className="input"
                    aria-label="6-digit authenticator code"
                    placeholder="123456"
                    maxLength={6}
                    value={enrollCode}
                    onInput={(e) => setEnrollCode((e.target as HTMLInputElement).value)}
                  />
                  <button type="submit" className="btn sm primary" disabled={mfaBusy}>
                    Verify &amp; Enable
                  </button>
                  <button type="button" className="btn sm" onClick={() => setEnrollData(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {backupCodes && (
              <div className="stack" style={{ gap: "8px" }}>
                <span className="field-label">Single-Use Backup Codes (Save these now)</span>
                <div className="backup-codes-grid">
                  {backupCodes.map((code) => (
                    <code key={code} className="backup-code-item">
                      {code}
                    </code>
                  ))}
                </div>
                <div className="pill-row">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() =>
                      void handleCopy(
                        formatBackupCodesText(backupCodes, {
                          username: account.payload.username,
                          serverName: account.payload.server_name,
                        }),
                        "Backup codes",
                      )
                    }
                  >
                    Copy Codes
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() =>
                      downloadTextFile(
                        `campfire-backup-codes-${account.payload.username}.txt`,
                        formatBackupCodesText(backupCodes, {
                          username: account.payload.username,
                          serverName: account.payload.server_name,
                        }),
                      )
                    }
                  >
                    Download .txt
                  </button>
                </div>
              </div>
            )}

            {mfa?.mfa_enabled && (
              <div className="stack" style={{ gap: "8px" }}>
                <div className="pill-row">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setRegenArmed((v) => !v);
                      setDisableArmed(false);
                    }}
                  >
                    Regenerate Backup Codes
                  </button>
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={Boolean(mfa.mfa_enrollment_required)}
                    title={
                      mfa.mfa_enrollment_required
                        ? "This server requires two-step sign-in"
                        : undefined
                    }
                    onClick={() => {
                      setDisableArmed((v) => !v);
                      setRegenArmed(false);
                    }}
                  >
                    Disable Two-Step Sign-In
                  </button>
                </div>

                {mfa.mfa_enrollment_required && (
                  <div className="alert alert-warning" role="status">
                    This server requires two-step sign-in for your account, so it cannot be turned off.
                  </div>
                )}

                {regenArmed && (
                  <form className="row-start" style={{ gap: "8px" }} onSubmit={(e) => void handleRegenBackupCodes(e)}>
                    <input
                      type="text"
                      className="input"
                      aria-label="6-digit authenticator code to regenerate backup codes"
                      placeholder="6-digit code"
                      maxLength={6}
                      value={regenCode}
                      onInput={(e) => setRegenCode((e.target as HTMLInputElement).value)}
                    />
                    <button type="submit" className="btn sm primary" disabled={mfaBusy}>
                      Confirm Regenerate
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setRegenArmed(false);
                        setRegenCode("");
                      }}
                    >
                      Cancel
                    </button>
                  </form>
                )}

                {disableArmed && !mfa.mfa_enrollment_required && (
                  <form className="stack" style={{ gap: "6px" }} onSubmit={(e) => void handleDisableMfa(e)}>
                    <div className="alert alert-warning" role="alert">
                      Turning off two-step sign-in removes your backup codes and reverts your account to password-only sign-in, which makes it easier for someone who learns your password to access your account.
                    </div>
                    <div className="settings-grid">
                      <input
                        type="password"
                        className="input"
                        aria-label="Account password to disable two-step sign-in"
                        placeholder="Account password"
                        value={disablePassword}
                        onInput={(e) => setDisablePassword((e.target as HTMLInputElement).value)}
                      />
                      <input
                        type="text"
                        className="input"
                        aria-label="6-digit authenticator or backup code to disable two-step sign-in"
                        placeholder="6-digit or backup code"
                        value={disableCode}
                        onInput={(e) => setDisableCode((e.target as HTMLInputElement).value)}
                      />
                    </div>
                    <div className="pill-row">
                      <button type="submit" className="btn sm danger" disabled={mfaBusy}>
                        Confirm Disable
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          setDisableArmed(false);
                          setDisablePassword("");
                          setDisableCode("");
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Active Devices */}
          <div className="settings-section">
            <div className="row-between">
              <span className="settings-section-title">Active Devices</span>
              <button
                type="button"
                className="btn sm"
                disabled={devicesLoading}
                onClick={() => void refreshAccountSecurity(account)}
              >
                {devicesLoading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
            {devices.length === 0 ? (
              <div className="muted" style={{ fontSize: "0.82em" }}>
                No devices returned yet.
              </div>
            ) : (
              <div className="stack" style={{ gap: "6px" }}>
                {devices.map((dev, idx) => {
                  const shortId = dev.device_id.slice(0, 8);
                  const cachedLabel = account.payload.device_labels_cache?.[dev.device_id.toLowerCase()];
                  const deviceTitle = cachedLabel
                    ? cachedLabel
                    : dev.is_current
                      ? "This Computer (Campfire Desktop)"
                      : `Linked Device ${idx + 1}`;
                  const isConfirming = deviceConfirm?.id === dev.device_id;
                  return (
                    <div key={dev.device_id} className="row-between device-row">
                      <div className="stack" style={{ gap: "2px" }}>
                        <div className="row-start" style={{ gap: "6px" }}>
                          <strong>{deviceTitle}</strong>
                          {dev.is_current && <span className="trust-pill verified">This device</span>}
                          {dev.revoked_at && <span className="trust-pill danger">Revoked</span>}
                        </div>
                        <span className="muted" style={{ fontSize: "0.75em" }}>
                          ID {shortId} · Added {formatShortTimestamp(dev.created_at)} · Key {dev.fingerprint_sha384.slice(0, 12)}…
                        </span>
                      </div>
                      {!dev.is_current && (
                        <div className="pill-row">
                          {isConfirming ? (
                            <>
                              <button
                                type="button"
                                className="btn sm danger"
                                onClick={() =>
                                  void handleDeviceAction(dev.device_id, deviceConfirm.action)
                                }
                              >
                                Confirm {deviceConfirm.action === "revoke" ? "Revoke" : "Delete"}
                              </button>
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => setDeviceConfirm(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              {!dev.revoked_at && (
                                <button
                                  type="button"
                                  className="btn sm"
                                  onClick={() =>
                                    setDeviceConfirm({ id: dev.device_id, action: "revoke" })
                                  }
                                >
                                  Revoke
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn sm danger"
                                onClick={() =>
                                  setDeviceConfirm({ id: dev.device_id, action: "delete" })
                                }
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Safety Fingerprint & Recovery Reset */}
          <div className="settings-section">
            <span className="settings-section-title">Safety Fingerprint &amp; Account Recovery</span>
            {myFingerprint && (
              <div className="field">
                <span className="field-label">This Device&apos;s Signing Fingerprint (SHA-384)</span>
                <div className="fingerprint-grid">{formatSafetyCode(myFingerprint.slice(0, 48))}</div>
              </div>
            )}
            <div className="pill-row">
              {onOpenFingerprint && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => onOpenFingerprint(account.accountKey)}
                >
                  Open Server Fingerprint &amp; Re-Pin
                </button>
              )}
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  setRecOpen((v) => {
                    if (v) clearRecoveryForm();
                    return !v;
                  })
                }
              >
                {recOpen ? "Hide Recovery Reset" : "Reset Password with 24-Word Recovery Key"}
              </button>
            </div>

            {recOpen && (
              <form className="stack" style={{ gap: "8px" }} onSubmit={(e) => void handleRecoveryReset(e)}>
                <div className="muted" style={{ fontSize: "0.78em" }}>
                  Updates your encrypted key backup on the server with a new password using only your 24-word recovery phrase. This will sign out all devices (including this one).
                </div>
                <label className="field">
                  <span className="field-label">
                    24-Word Recovery Phrase ({recWords.trim() ? recWords.trim().split(/\s+/).length : 0} / 24 words)
                  </span>
                  <textarea
                    className="textarea"
                    rows={3}
                    placeholder="word1 word2 word3 ... word24"
                    value={recWords}
                    onInput={(e) => setRecWords((e.target as HTMLTextAreaElement).value)}
                  />
                </label>
                <div className="settings-grid">
                  <label className="field">
                    <span className="field-label">Two-Step or Backup Code (if enabled)</span>
                    <input
                      type="text"
                      className="input"
                      placeholder="Optional"
                      value={recCode}
                      onInput={(e) => setRecCode((e.target as HTMLInputElement).value)}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">New Password</span>
                    <input
                      type="password"
                      className="input"
                      value={recNewPass}
                      onInput={(e) => setRecNewPass((e.target as HTMLInputElement).value)}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Confirm New Password</span>
                    <input
                      type="password"
                      className="input"
                      value={recNewPassConfirm}
                      onInput={(e) => setRecNewPassConfirm((e.target as HTMLInputElement).value)}
                    />
                  </label>
                </div>
                <details
                  className="field"
                  open={showLegacyRecSalt}
                  onToggle={(e) => setShowLegacyRecSalt((e.currentTarget as HTMLDetailsElement).open)}
                >
                  <summary className="muted" style={{ cursor: "pointer", fontSize: "0.78em" }}>
                    Advanced: manual recovery salt (legacy servers)
                  </summary>
                  <input
                    ref={recSaltInputRef}
                    type="text"
                    className="input"
                    placeholder="Only needed for older servers without /recovery/params"
                    value={recSalt}
                    onInput={(e) => setRecSalt((e.target as HTMLInputElement).value)}
                  />
                </details>
                <div className="pill-row">
                  <button type="submit" className="btn sm primary" disabled={recBusy}>
                    {recBusy ? "Updating…" : "Reset Password & Update Key Backup"}
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={recBusy}
                    onClick={() => {
                      clearRecoveryForm();
                      setRecOpen(false);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Inbound Reachability & PQ Contact Cards */}
          <div className="settings-section">
            <span className="settings-section-title">Who Can Message You &amp; Contact Cards</span>
            <label className="field">
              <span className="field-label">Inbound Direct Message Policy</span>
              <select
                className="select"
                aria-label="Inbound direct message reachability"
                disabled={reachBusy}
                value={reachability}
                onChange={(e) =>
                  void handleReachabilityChange((e.target as HTMLSelectElement).value as ReachabilityTier)
                }
              >
                {REACHABILITY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <span className="muted" style={{ fontSize: "0.75em" }}>
                {REACHABILITY_OPTIONS.find((o) => o.value === reachability)?.description}
              </span>
              <span className="muted" style={{ fontSize: "0.73em" }}>
                {deriveDiscoverabilityLabel(reachability)}
              </span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.84em" }}>
              <input
                type="checkbox"
                checked={quarantineUnpeered}
                disabled={reachBusy}
                onChange={(e) =>
                  void handleReachabilityChange(
                    reachability,
                    (e.target as HTMLInputElement).checked,
                  )
                }
              />
              Quarantine cold requests from unpeered servers (suppresses notifications &amp; avatar fetches)
            </label>

            <form className="settings-grid" onSubmit={(e) => void handleCreateCard(e)}>
              <label className="field">
                <span className="field-label">New Contact Card Label</span>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g. Conference friends"
                  value={cardLabel}
                  onInput={(e) => setCardLabel((e.target as HTMLInputElement).value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Max Uses</span>
                <input
                  type="number"
                  className="input"
                  min={1}
                  max={100}
                  value={cardMaxUses}
                  onInput={(e) => setCardMaxUses(Number((e.target as HTMLInputElement).value))}
                />
              </label>
              <label className="field">
                <span className="field-label">Expires (hours)</span>
                <input
                  type="number"
                  className="input"
                  min={1}
                  max={8760}
                  value={cardHours}
                  onInput={(e) => setCardHours(Number((e.target as HTMLInputElement).value))}
                />
              </label>
              <div className="field" style={{ justifyContent: "flex-end" }}>
                <button type="submit" className="btn sm primary" disabled={cardBusy}>
                  {cardBusy ? "Creating…" : "Create Contact Card"}
                </button>
              </div>
            </form>

            {freshCardUri && (
              <div className="row-start" style={{ gap: "6px" }}>
                <input
                  type="text"
                  className="input"
                  aria-label="Newly created contact card link"
                  readOnly
                  value={freshCardUri}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => void handleCopy(freshCardUri, "Contact card link")}
                >
                  Copy Link
                </button>
              </div>
            )}

            {cards.length > 0 && (
              <div className="stack" style={{ gap: "6px" }}>
                {cards.map((card) => (
                  <div key={card.id} className="row-between device-row">
                    <div className="stack" style={{ gap: "2px" }}>
                      <strong>{card.label || "Untitled card"}</strong>
                      <span className="muted" style={{ fontSize: "0.75em" }}>
                        Used {card.uses_count}/{card.max_uses} · Expires{" "}
                        {card.expires_at ? formatShortTimestamp(card.expires_at) : "never"}
                      </span>
                    </div>
                    <div className="pill-row">
                      {card.contact_uri && (
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => void handleCopy(card.contact_uri!, "Contact card link")}
                        >
                          Copy
                        </button>
                      )}
                      {confirmDeleteCardId === card.id ? (
                        <>
                          <button
                            type="button"
                            className="btn sm danger"
                            onClick={() => void handleDeleteCard(card.id)}
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => setConfirmDeleteCardId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn sm danger"
                          onClick={() => setConfirmDeleteCardId(card.id)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* AI Memory Controls */}
          <div className="settings-section">
            <span className="settings-section-title">AI Agent Memory Controls</span>
            <div className="muted" style={{ fontSize: "0.78em" }}>
              Request to view or delete any notes an AI bot on this server has saved about you.
            </div>
            {aiBotsLoadFailed && (
              <div className="muted" style={{ fontSize: "0.76em" }}>
                Could not load bot directory from server — enter the bot&apos;s user ID manually below.
              </div>
            )}
            <div className="row-start" style={{ gap: "8px", flexWrap: "wrap" }}>
              {aiBots.length > 0 && !aiBotCustomMode ? (
                <select
                  className="select"
                  style={{ flex: 1 }}
                  aria-label="Select AI bot"
                  value={aiBotId}
                  onChange={(e) => {
                    const val = (e.target as HTMLSelectElement).value;
                    if (val === "__custom__") {
                      setAiBotCustomMode(true);
                      setAiBotId("");
                      window.setTimeout(() => customBotInputRef.current?.focus(), 0);
                    } else {
                      setAiBotId(val);
                    }
                  }}
                >
                  <option value="">Choose an AI bot…</option>
                  {aiBots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.display_name} (@{b.username})
                    </option>
                  ))}
                  <option value="__custom__">Custom bot ID…</option>
                </select>
              ) : (
                <input
                  ref={customBotInputRef}
                  type="text"
                  className="input"
                  aria-label="AI agent ID"
                  placeholder="AI agent user ID (UUID)"
                  style={{ flex: 1 }}
                  value={aiBotId}
                  onInput={(e) => setAiBotId((e.target as HTMLInputElement).value)}
                />
              )}
              {aiBots.length > 0 && aiBotCustomMode && (
                <button type="button" className="btn sm" onClick={() => setAiBotCustomMode(false)}>
                  Pick from list
                </button>
              )}
              <button
                type="button"
                className="btn sm"
                disabled={aiBusy || !aiBotId.trim()}
                onClick={() => void handleLookupAiMemories()}
              >
                View My Memories
              </button>
              {!aiForgetArmed ? (
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={aiBusy || !aiBotId.trim()}
                  onClick={() => setAiForgetArmed(true)}
                >
                  Forget Me
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={aiBusy}
                    onClick={() => void handleForgetAiMemories()}
                  >
                    Confirm Forget
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => setAiForgetArmed(false)}
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
            {aiMemoryResult && (
              <div className="stack" style={{ gap: "4px", fontSize: "0.8em" }}>
                <div>
                  Request <strong>{String(aiMemoryResult.action ?? "view")}</strong> — status:{" "}
                  <strong>{String(aiMemoryResult.status ?? "pending")}</strong>
                </div>
                {aiMemoryResult.response_json && (
                  <pre className="fingerprint-grid" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                    {JSON.stringify(aiMemoryResult.response_json, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
