import { useState } from "preact/hooks";
import type { KeystoreStatus } from "../types";
import { IconFlame } from "./Icons";

interface UnlockScreenProps {
  status: KeystoreStatus;
  onSetupPassphrase: (passphrase: string) => Promise<void>;
  onUnlockPassphrase: (passphrase: string) => Promise<void>;
}

export function UnlockScreen({ status, onSetupPassphrase, onUnlockPassphrase }: UnlockScreenProps) {
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isSetup = !status.initialized;

  const submit = async (e: Event) => {
    e.preventDefault();
    setError(null);
    if (!passphrase.trim()) {
      setError("Enter a passphrase");
      return;
    }
    if (isSetup && passphrase !== confirm) {
      setError("Passphrases do not match");
      return;
    }
    setBusy(true);
    try {
      if (isSetup) {
        await onSetupPassphrase(passphrase);
      } else {
        await onUnlockPassphrase(passphrase);
      }
      setPassphrase("");
      setConfirm("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="unlock-screen">
      <form className="unlock-card" onSubmit={submit}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <IconFlame size={26} />
          <div>
            <div style={{ fontWeight: 700, fontSize: "1.15em" }}>Campfire Desktop</div>
            <div className="muted" style={{ fontSize: "0.82em" }}>
              {isSetup ? "Create encrypted keystore passphrase" : "Unlock encrypted local keystore"}
            </div>
          </div>
        </div>
        {status.auto_unlock_error && (
          <div className="trust-pill warning">{status.auto_unlock_error}</div>
        )}
        <label className="field">
          <span className="field-label">Master Passphrase</span>
          <input
            type="password"
            className="input"
            value={passphrase}
            onInput={(e) => setPassphrase((e.target as HTMLInputElement).value)}
            placeholder="Enter passphrase"
            autoFocus
          />
        </label>
        {isSetup && (
          <label className="field">
            <span className="field-label">Confirm Passphrase</span>
            <input
              type="password"
              className="input"
              value={confirm}
              onInput={(e) => setConfirm((e.target as HTMLInputElement).value)}
              placeholder="Confirm passphrase"
            />
          </label>
        )}
        {error && <div className="text-danger" style={{ fontSize: "0.84em" }}>{error}</div>}
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "Working..." : isSetup ? "Initialize Keystore" : "Unlock"}
        </button>
      </form>
    </div>
  );
}
