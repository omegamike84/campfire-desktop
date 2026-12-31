import { useEffect, useRef, useState } from "preact/hooks";
import type { AccountRuntimeState } from "../services/accountManager";
import type { HotkeyStatus } from "../services/hotkeyService";
import type { MediaDeviceListDto } from "../services/mediaTransport";
import type { CustomThemeEntry } from "../themes";
import type { DesktopPreferences, RemoteActivity, UiMode } from "../types";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";
import { ConfirmModal } from "./ConfirmModal";
import { IconClose } from "./Icons";
import { AboutTab } from "./settings/AboutTab";
import { ActivityTab, type ActivityAccountSummary } from "./settings/ActivityTab";
import { AppearanceTab } from "./settings/AppearanceTab";
import { KeeperTab } from "./settings/KeeperTab";
import { NotificationsTab } from "./settings/NotificationsTab";
import { ProfileTab } from "./settings/ProfileTab";
import { SecurityTab } from "./settings/SecurityTab";
import { VoiceTab } from "./settings/VoiceTab";
import { SETTINGS_TABS, type SettingsTabId } from "./settings/settingsHelpers";

export interface SettingsAccountSummary extends ActivityAccountSummary {}

export interface SettingsModalProps {
  prefs: DesktopPreferences;
  customThemes: Record<string, CustomThemeEntry>;
  accounts?: Array<SettingsAccountSummary | AccountRuntimeState>;
  activeAccount?: AccountRuntimeState | null;
  devices?: MediaDeviceListDto;
  hotkeyStatus?: HotkeyStatus;
  currentSteamActivity?: RemoteActivity | null;
  initialTab?: SettingsTabId;
  onRefreshDevices?: () => void;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
  onSwitchUiMode?: (mode: UiMode) => void;
  onSaveCustomTheme: (entry: CustomThemeEntry) => void;
  onDeleteCustomTheme?: (id: string) => void;
  onLockKeystore: () => void;
  onAccountRefresh?: (accountKey?: string) => void | Promise<void>;
  onAccountDeleted?: (accountKey: string) => void | Promise<void>;
  onSignOutDevice?: (accountKey: string) => void | Promise<void>;
  onReconnectAccount?: (accountKey: string) => void;
  onAvatarChanged?: (accountKey: string, userId: string) => void;
  onOpenFingerprint?: (accountKey?: string) => void;
  onShowToast?: (message: string, kind?: "info" | "success" | "warning" | "danger") => void;
  onClose: () => void;
}

function isRuntimeAccount(
  entry: SettingsAccountSummary | AccountRuntimeState,
): entry is AccountRuntimeState {
  return "client" in entry && "payload" in entry;
}

export function SettingsModal({
  prefs,
  customThemes,
  accounts = [],
  activeAccount = null,
  devices = { audioInputs: [], audioOutputs: [], videoInputs: [] },
  hotkeyStatus,
  currentSteamActivity,
  initialTab = "profile",
  onRefreshDevices,
  onUpdatePrefs,
  onSwitchUiMode,
  onSaveCustomTheme,
  onDeleteCustomTheme,
  onLockKeystore,
  onAccountRefresh,
  onAccountDeleted,
  onSignOutDevice,
  onReconnectAccount,
  onAvatarChanged,
  onOpenFingerprint,
  onShowToast,
  onClose,
}: SettingsModalProps) {
  const [confirmLock, setConfirmLock] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEscapeKey(onClose, !confirmLock);
  useModalFocusTrap(cardRef, !confirmLock);

  const runtimeAccounts: AccountRuntimeState[] = [];
  const summaryAccounts: SettingsAccountSummary[] = [];

  for (const entry of accounts) {
    if (isRuntimeAccount(entry)) {
      runtimeAccounts.push(entry);
      summaryAccounts.push({
        accountKey: entry.accountKey,
        serverName: entry.payload.server_name,
        serverUrl: entry.payload.server_url,
      });
    } else {
      summaryAccounts.push(entry);
    }
  }
  if (activeAccount && !runtimeAccounts.some((a) => a.accountKey === activeAccount.accountKey)) {
    runtimeAccounts.unshift(activeAccount);
  }
  if (activeAccount && !summaryAccounts.some((a) => a.accountKey === activeAccount.accountKey)) {
    summaryAccounts.unshift({
      accountKey: activeAccount.accountKey,
      serverName: activeAccount.payload.server_name,
      serverUrl: activeAccount.payload.server_url,
    });
  }

  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [selectedAccountKey, setSelectedAccountKey] = useState<string>(
    activeAccount?.accountKey ?? runtimeAccounts[0]?.accountKey ?? "",
  );

  const runtimeAccountKeyList = runtimeAccounts.map((a) => a.accountKey).join("\u001f");
  useEffect(() => {
    const valid = runtimeAccounts.some((a) => a.accountKey === selectedAccountKey);
    if (!valid) {
      setSelectedAccountKey(activeAccount?.accountKey ?? runtimeAccounts[0]?.accountKey ?? "");
    }
  }, [activeAccount?.accountKey, runtimeAccountKeyList, selectedAccountKey]);

  const handleTabKeyDown = (e: KeyboardEvent, idx: number) => {
    let nextIdx = idx;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      nextIdx = (idx + 1) % SETTINGS_TABS.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = SETTINGS_TABS.length - 1;
    } else {
      return;
    }
    e.preventDefault();
    const nextTab = SETTINGS_TABS[nextIdx];
    setActiveTab(nextTab.id);
    const btn = document.getElementById(`settings-tab-${nextTab.id}`);
    btn?.focus();
  };

  const activeTabDef = SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[0];

  return (
    <>
      <div
        className="modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div ref={cardRef} className="modal-card wide">
        <div className="modal-header">
          <span className="modal-title">Settings — {activeTabDef.label}</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>

        <div className="modal-body settings-layout">
          <nav className="settings-nav" role="tablist" aria-label="Settings sections" aria-orientation="vertical">
            {SETTINGS_TABS.map((tab, idx) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`settings-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`settings-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  className={`settings-tab${selected ? " active" : ""}`}
                  title={tab.description}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e as unknown as KeyboardEvent, idx)}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <div
            id={`settings-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            className="settings-content"
          >
            {activeTab === "profile" && (
              <ProfileTab
                accounts={runtimeAccounts}
                selectedAccountKey={selectedAccountKey}
                onSelectAccountKey={setSelectedAccountKey}
                onAccountRefresh={onAccountRefresh}
                onAccountDeleted={onAccountDeleted}
                onSignOutDevice={onSignOutDevice}
                onReconnectAccount={onReconnectAccount}
                onAvatarChanged={onAvatarChanged}
                onShowToast={onShowToast}
                onCloseModal={onClose}
              />
            )}
            {activeTab === "appearance" && (
              <AppearanceTab
                prefs={prefs}
                customThemes={customThemes}
                onUpdatePrefs={onUpdatePrefs}
                onSwitchUiMode={onSwitchUiMode}
                onSaveCustomTheme={onSaveCustomTheme}
                onDeleteCustomTheme={onDeleteCustomTheme}
              />
            )}
            {activeTab === "voice" && (
              <VoiceTab
                prefs={prefs}
                devices={devices}
                hotkeyStatus={hotkeyStatus}
                onRefreshDevices={onRefreshDevices}
                onUpdatePrefs={onUpdatePrefs}
              />
            )}
            {activeTab === "security" && (
              <SecurityTab
                prefs={prefs}
                onUpdatePrefs={onUpdatePrefs}
                accounts={runtimeAccounts}
                selectedAccountKey={selectedAccountKey}
                onSelectAccountKey={setSelectedAccountKey}
                onLockKeystore={onLockKeystore}
                onOpenFingerprint={onOpenFingerprint}
                onShowToast={onShowToast}
              />
            )}
            {activeTab === "notifications" && (
              <NotificationsTab
                prefs={prefs}
                accounts={runtimeAccounts}
                selectedAccountKey={selectedAccountKey}
                onSelectAccountKey={setSelectedAccountKey}
                onUpdatePrefs={onUpdatePrefs}
                onShowToast={onShowToast}
              />
            )}
            {activeTab === "keeper" && (
              <KeeperTab
                accounts={runtimeAccounts}
                selectedAccountKey={selectedAccountKey}
                onSelectAccountKey={setSelectedAccountKey}
                onShowToast={onShowToast}
              />
            )}
            {activeTab === "activity" && (
              <ActivityTab
                prefs={prefs}
                accounts={summaryAccounts}
                currentSteamActivity={currentSteamActivity}
                onUpdatePrefs={onUpdatePrefs}
              />
            )}
            {activeTab === "about" && (
              <AboutTab prefs={prefs} onUpdatePrefs={onUpdatePrefs} />
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={() => setConfirmLock(true)}>
            Lock Keystore…
          </button>
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
    {confirmLock && (
      <ConfirmModal
        title="Lock Encrypted Keystore?"
        body="Disconnects active voice/video calls, closes pop-out windows, and clears unlocked keys and messages from memory until you unlock again."
        confirmLabel="Lock Keystore"
        danger
        onConfirm={() => {
          setConfirmLock(false);
          onLockKeystore();
        }}
        onCancel={() => setConfirmLock(false)}
      />
    )}
    </>
  );
}
