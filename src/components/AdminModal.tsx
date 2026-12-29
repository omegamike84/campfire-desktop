import { useMemo, useRef, useState } from "preact/hooks";
import type { CampfirePortableClient, Channel } from "@campfire/sdk/browser";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";
import { ConfirmModal } from "./ConfirmModal";
import { IconClose } from "./Icons";
import {
  formatAdminError,
  getAccessibleAdminTabs,
  isStaffRole,
  type AdminTabId,
} from "./admin/adminHelpers";
import { AdminAssetsTab } from "./admin/AdminAssetsTab";
import { AdminAuditTab } from "./admin/AdminAuditTab";
import { AdminBotsAiTab } from "./admin/AdminBotsAiTab";
import { AdminChannelsTab } from "./admin/AdminChannelsTab";
import { AdminDiscoveryTab } from "./admin/AdminDiscoveryTab";
import { AdminFederationTab } from "./admin/AdminFederationTab";
import { AdminHealthTab } from "./admin/AdminHealthTab";
import { AdminInvitesTab } from "./admin/AdminInvitesTab";
import { AdminMembersTab } from "./admin/AdminMembersTab";
import { AdminPolicyTab } from "./admin/AdminPolicyTab";
import { AdminQuorumTab } from "./admin/AdminQuorumTab";
import { AdminBanner, AdminRoleBadge, type PendingConfirm } from "./admin/adminShared";

export interface AdminModalProps {
  serverName: string;
  role: string;
  onClose: () => void;
  client?: CampfirePortableClient | null;
  channels?: Channel[];
  currentUserId?: string;
  initialTab?: AdminTabId;
  onOpenArchiveImport?: (channelId?: string) => void;
  onChannelsChanged?: () => void;
  onAssetsChanged?: () => void;
  onShowToast?: (message: string) => void;
}

export function AdminModal({
  serverName,
  role,
  onClose,
  client = null,
  channels = [],
  currentUserId,
  initialTab,
  onOpenArchiveImport,
  onChannelsChanged,
  onAssetsChanged,
  onShowToast,
}: AdminModalProps) {
  const staff = isStaffRole(role);
  const accessibleTabs = useMemo(() => getAccessibleAdminTabs(role), [role]);
  const defaultTab =
    initialTab && accessibleTabs.some((t) => t.id === initialTab)
      ? initialTab
      : (accessibleTabs[0]?.id ?? "members");

  const [activeTab, setActiveTab] = useState<AdminTabId>(defaultTab);
  const [confirmState, setConfirmState] = useState<PendingConfirm | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  useEscapeKey(onClose, confirmState === null);
  useModalFocusTrap(cardRef, confirmState === null);

  const currentTabMeta =
    accessibleTabs.find((t) => t.id === activeTab) ?? accessibleTabs[0] ?? null;

  const handleTabKeyDown = (e: KeyboardEvent, index: number) => {
    if (accessibleTabs.length === 0) return;
    let nextIndex = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIndex = (index + 1) % accessibleTabs.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIndex = (index - 1 + accessibleTabs.length) % accessibleTabs.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = accessibleTabs.length - 1;
    }
    if (nextIndex >= 0) {
      e.preventDefault();
      const target = accessibleTabs[nextIndex];
      setActiveTab(target.id);
      const btn = document.getElementById(`admin-tab-${target.id}`);
      btn?.focus();
    }
  };

  const runConfirmed = async () => {
    if (!confirmState) return;
    const action = confirmState.onConfirm;
    setConfirmState(null);
    setConfirmError(null);
    try {
      await action();
    } catch (err) {
      const msg = formatAdminError(err);
      setConfirmError(msg);
      onShowToast?.(msg);
    }
  };

  return (
    <>
      <div
        className="modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={`Server Admin — ${serverName}`}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={cardRef}
          className="modal-card wide"
          style={{ maxWidth: "1040px", width: "min(96vw, 1040px)", maxHeight: "90vh" }}
        >
          <div className="modal-header">
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <span className="modal-title">Server Admin — {serverName}</span>
              <AdminRoleBadge role={role} />
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close admin panel">
              <IconClose />
            </button>
          </div>

          {!staff ? (
            <div className="modal-body">
              <AdminBanner
                kind="error"
                message="You do not have staff permissions on this server. Only Owners, Admins, and Moderators can open the Server Admin panel."
              />
            </div>
          ) : (
            <div
              className="modal-body"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "12px",
                minHeight: 0,
                flex: 1,
                overflowY: "auto",
              }}
            >
              <div
                role="tablist"
                aria-label="Server admin sections"
                style={{
                  display: "flex",
                  flexWrap: "nowrap",
                  overflowX: "auto",
                  flexShrink: 0,
                  gap: "6px",
                  paddingBottom: "10px",
                  borderBottom: "1px solid var(--cf-border)",
                }}
              >
                {accessibleTabs.map((tab, idx) => {
                  const selected = tab.id === currentTabMeta?.id;
                  return (
                    <button
                      key={tab.id}
                      id={`admin-tab-${tab.id}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={`admin-panel-${tab.id}`}
                      tabIndex={selected ? 0 : -1}
                      className={`btn sm ${selected ? "primary" : ""}`}
                      style={{ flexShrink: 0, whiteSpace: "nowrap" }}
                      onClick={() => setActiveTab(tab.id)}
                      onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    >
                      {tab.shortLabel}
                    </button>
                  );
                })}
              </div>

              {confirmError && (
                <AdminBanner
                  kind="error"
                  message={confirmError}
                  onDismiss={() => setConfirmError(null)}
                />
              )}

              {currentTabMeta && (
                <div className="muted" style={{ fontSize: "0.85em", marginTop: "-4px" }}>
                  {currentTabMeta.description}
                </div>
              )}

              {!client ? (
                <AdminBanner
                  kind="warning"
                  message="This server is not connected yet. Reconnect your session to load and edit admin settings."
                />
              ) : (
                currentTabMeta && (
                  <div
                    id={`admin-panel-${currentTabMeta.id}`}
                    role="tabpanel"
                    aria-labelledby={`admin-tab-${currentTabMeta.id}`}
                    style={{ display: "flex", flexDirection: "column", gap: "10px" }}
                  >
                    {currentTabMeta.id === "members" && (
                      <AdminMembersTab
                        client={client}
                        role={role}
                        channels={channels}
                        currentUserId={currentUserId}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "audit" && (
                      <AdminAuditTab
                        client={client}
                        channels={channels}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "invites" && (
                      <AdminInvitesTab
                        client={client}
                        role={role}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "channels" && (
                      <AdminChannelsTab
                        client={client}
                        role={role}
                        channels={channels}
                        onConfirm={setConfirmState}
                        onChannelsChanged={onChannelsChanged}
                        onOpenArchiveImport={onOpenArchiveImport}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "bots" && (
                      <AdminBotsAiTab
                        client={client}
                        channels={channels}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "policy" && (
                      <AdminPolicyTab
                        client={client}
                        channels={channels}
                        onConfirm={setConfirmState}
                        onAssetsChanged={onAssetsChanged}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "health" && <AdminHealthTab client={client} />}
                    {currentTabMeta.id === "federation" && (
                      <AdminFederationTab
                        client={client}
                        channels={channels}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "discovery" && (
                      <AdminDiscoveryTab
                        client={client}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "quorum" && (
                      <AdminQuorumTab
                        client={client}
                        role={role}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                    {currentTabMeta.id === "assets" && (
                      <AdminAssetsTab
                        client={client}
                        channels={channels}
                        onConfirm={setConfirmState}
                        onToast={onShowToast}
                      />
                    )}
                  </div>
                )
              )}
            </div>
          )}

          <div className="modal-footer">
            <button type="button" className="btn primary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>

      {confirmState && (
        <ConfirmModal
          title={confirmState.title}
          body={confirmState.body}
          confirmLabel={confirmState.confirmLabel}
          danger={confirmState.danger}
          onConfirm={() => void runConfirmed()}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </>
  );
}
