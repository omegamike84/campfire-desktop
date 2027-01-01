import { useCallback, useEffect, useState } from "preact/hooks";
import type { CampfirePortableClient, Channel } from "@campfire/sdk/browser";
import {
  AI_PROVIDER_OPTIONS,
  canRefreshAiModels,
  formatAdminError,
  formatDateTime,
  resolveAiCompanionBanner,
  type AiCompanionStatusSummary,
} from "./adminHelpers";
import {
  AdminBanner,
  AdminCopyField,
  AdminEmptyState,
  AdminSection,
  actionGroupStyle,
  inlineListStyle,
  tableRowStyle,
  type PendingConfirm,
} from "./adminShared";

interface BotTokenRow {
  id: string;
  token_prefix: string;
  label: string;
  revoked_at: string | null;
  expires_at: string | null;
}

interface BotRow {
  bot: {
    id: string;
    username: string;
    display_name: string;
    handle: string;
    status: string;
  };
  tokens: BotTokenRow[];
  granted_channel_ids: string[];
  bridge?: { network: string; network_label: string } | null;
}

interface AiAgentRow {
  bot_user_id: string;
  username?: string;
  display_name?: string;
  enabled: boolean;
  provider_kind: string;
  provider_type?: string;
  model_name: string;
  endpoint_url?: string | null;
  invocation_mode: string;
  daily_token_cap: number;
  monthly_token_cap: number;
  memory_enabled: boolean;
  granted_channel_ids?: string[];
  companion_connected?: boolean;
  bot?: { id: string; username: string; display_name: string };
}

interface AdminBotsAiTabProps {
  client: CampfirePortableClient;
  channels: Channel[];
  onConfirm: (cfg: PendingConfirm) => void;
  onToast?: (msg: string) => void;
}

const PROVIDER_KIND_LABELS: Record<string, string> = {
  openai_compat: "OpenAI-compatible",
  openai: "OpenAI",
  anthropic: "Anthropic",
  ollama: "Ollama (local)",
  gemini: "Gemini",
  xai: "xAI",
  openrouter: "OpenRouter",
};

const INVOCATION_MODE_LABELS: Record<string, string> = {
  explicit: "Mention or command only",
  passive: "Passive (all granted messages)",
};

function formatProviderKind(kind: string): string {
  return PROVIDER_KIND_LABELS[kind] ?? kind.replace(/_/g, " ");
}

function formatInvocationMode(mode: string): string {
  return INVOCATION_MODE_LABELS[mode] ?? mode.replace(/_/g, " ");
}

export function AdminBotsAiTab({ client, channels, onConfirm, onToast }: AdminBotsAiTabProps) {
  const [bots, setBots] = useState<BotRow[]>([]);
  const [agents, setAgents] = useState<AiAgentRow[]>([]);
  const [companionStatus, setCompanionStatus] = useState<AiCompanionStatusSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [oneTimeToken, setOneTimeToken] = useState<{ label: string; token: string } | null>(null);
  const [handshakeResult, setHandshakeResult] = useState<{
    botId: string;
    ok: boolean;
    latencyMs: number;
    error: string | null;
  } | null>(null);

  // Create bot form
  const [botUsername, setBotUsername] = useState("");
  const [botDisplayName, setBotDisplayName] = useState("");
  const [botBridgeNetwork, setBotBridgeNetwork] = useState("");
  const [botBridgeLabel, setBotBridgeLabel] = useState("");
  const [channelGrantPick, setChannelGrantPick] = useState<Record<string, string>>({});

  // Create AI agent form
  const [aiUsername, setAiUsername] = useState("");
  const [aiDisplayName, setAiDisplayName] = useState("");
  const [aiProviderKind, setAiProviderKind] = useState("openai_compat");
  const [aiModelName, setAiModelName] = useState("");
  const [aiEndpointUrl, setAiEndpointUrl] = useState("");
  const [aiApiKey, setAiApiKey] = useState("");
  const [aiInvocationMode, setAiInvocationMode] = useState("explicit");
  const [aiDailyCap, setAiDailyCap] = useState("50000");
  const [aiAllowLocal, setAiAllowLocal] = useState(false);
  const [aiMemoryEnabled, setAiMemoryEnabled] = useState(true);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [modelsStatus, setModelsStatus] = useState<string | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [botRes, agentRes, statusRes] = await Promise.allSettled([
        client.listBots(),
        client.listAiAgents(),
        client.getAiCompanionStatus(),
      ]);
      const errs: string[] = [];
      let loadedAgents: AiAgentRow[] = [];
      if (botRes.status === "fulfilled") {
        setBots(Array.isArray(botRes.value) ? (botRes.value as BotRow[]) : []);
      } else {
        errs.push(`Bots: ${formatAdminError(botRes.reason)}`);
      }
      if (agentRes.status === "fulfilled") {
        loadedAgents = Array.isArray(agentRes.value) ? (agentRes.value as AiAgentRow[]) : [];
        setAgents(loadedAgents);
      } else {
        errs.push(`AI assistants: ${formatAdminError(agentRes.reason)}`);
      }
      if (statusRes.status === "fulfilled" && statusRes.value && typeof statusRes.value === "object") {
        const s = statusRes.value as Record<string, any>;
        setCompanionStatus({
          ai_agents_enabled: Boolean(s.ai_agents_enabled),
          configured_agent_count: Number(s.configured_agent_count ?? loadedAgents.length),
          connected_companion_count: Number(s.connected_companion_count ?? 0),
          companion_detected: Boolean(s.companion_detected),
        });
      } else {
        try {
          const info = (await client.getInfo(true)) as Record<string, any> | null;
          setCompanionStatus({
            ai_agents_enabled: Boolean(info?.ai_agents_enabled),
            configured_agent_count: loadedAgents.length,
            connected_companion_count: 0,
            companion_detected: false,
          });
        } catch {
          setCompanionStatus(null);
        }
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

  const handleCreateBot = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await client.createBot({
        username: botUsername.trim().toLowerCase(),
        display_name: botDisplayName.trim(),
        bridge_network: botBridgeNetwork || null,
        bridge_label: botBridgeNetwork && botBridgeLabel.trim() ? botBridgeLabel.trim() : null,
      });
      setOneTimeToken({ label: `Token for ${botDisplayName.trim()}`, token: String(res.token ?? "") });
      setBotUsername("");
      setBotDisplayName("");
      setBotBridgeNetwork("");
      setBotBridgeLabel("");
      setNotice("Bot created. Copy its access token now — it is shown only once.");
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBot = (row: BotRow) => {
    onConfirm({
      title: `Delete bot ${row.bot.display_name}?`,
      body: "All tokens and channel access for this bot will be revoked immediately.",
      confirmLabel: "Delete bot",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteBot(row.bot.id);
          setNotice(`Deleted bot ${row.bot.display_name}.`);
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleMintToken = (botId: string, name: string) => {
    onConfirm({
      title: `Mint a new access token for ${name}?`,
      body: "Creates an additional secret token that can authenticate as this bot. Existing active tokens remain valid until revoked.",
      confirmLabel: "Mint token",
      danger: false,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          const res = await client.mintBotToken(botId, { label: "desktop-admin" });
          setOneTimeToken({ label: `New token for ${name}`, token: String(res.token ?? "") });
          setNotice("New bot token minted. Copy it now — it won't be shown again.");
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleRevokeToken = (botId: string, tok: BotTokenRow) => {
    onConfirm({
      title: `Revoke token ${tok.token_prefix}…?`,
      body: "Any bot process using this token will immediately lose access.",
      confirmLabel: "Revoke token",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.revokeBotToken(botId, tok.id);
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleBridgeSave = async (botId: string, network: string) => {
    setBusy(true);
    setError(null);
    try {
      if (!network) {
        await client.deleteBotBridge(botId);
      } else {
        await client.upsertBotBridge(botId, { network });
      }
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGrantChannel = async (botId: string) => {
    const channelId = channelGrantPick[botId] || channels[0]?.id;
    if (!channelId) return;
    setBusy(true);
    setError(null);
    try {
      await client.grantBotChannel(botId, channelId);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeChannel = async (botId: string, channelId: string) => {
    setBusy(true);
    setError(null);
    try {
      await client.revokeBotChannel(botId, channelId);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    setModelsStatus(null);
    setModelsError(null);
    try {
      const res = await client.listAiProviderModels({
        provider_kind: aiProviderKind,
        endpoint_url: aiEndpointUrl.trim() || null,
        allow_local_endpoint: aiAllowLocal,
        api_key: aiApiKey.trim() || null,
      });
      if (!res?.ok) {
        setAvailableModels([]);
        setModelsError(typeof res?.error === "string" && res.error ? res.error : "Failed to load models.");
        return;
      }
      const list = Array.isArray(res.models)
        ? res.models.filter((m): m is string => typeof m === "string" && m.trim().length > 0)
        : [];
      setAvailableModels(list);
      const ms = Math.round(Number(res.latency_ms ?? 0));
      setModelsStatus(
        list.length > 0
          ? `Loaded ${list.length} ${list.length === 1 ? "model" : "models"} (${ms} ms).`
          : `Connected (${ms} ms), but no models were returned. Enter a model name manually.`,
      );
      if (list.length > 0 && !aiModelName.trim()) {
        setAiModelName(list[0]);
      }
    } catch (err) {
      setAvailableModels([]);
      setModelsError(formatAdminError(err));
    } finally {
      setRefreshingModels(false);
    }
  };

  const handleCreateAiAgent = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, any> = {
        username: aiUsername.trim().toLowerCase(),
        display_name: aiDisplayName.trim(),
        provider_kind: aiProviderKind,
        model_name: aiModelName.trim(),
        invocation_mode: aiInvocationMode,
        daily_token_cap: Math.max(1000, Number(aiDailyCap) || 50000),
        allow_local_endpoint: aiAllowLocal,
        memory_enabled: aiMemoryEnabled,
        enabled: true,
      };
      if (aiEndpointUrl.trim()) payload.endpoint_url = aiEndpointUrl.trim();
      if (aiApiKey.trim()) payload.api_key = aiApiKey.trim();
      const res = await client.createAiAgent(payload);
      setOneTimeToken({
        label: `Token for AI agent ${aiDisplayName.trim()}`,
        token: String(res.token ?? ""),
      });
      setAiUsername("");
      setAiDisplayName("");
      setAiModelName("");
      setAiEndpointUrl("");
      setAiApiKey("");
      setAvailableModels([]);
      setModelsStatus(null);
      setModelsError(null);
      setNotice("AI agent created. Make sure AI agents are enabled in Policy & Emojis.");
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAgent = async (agent: AiAgentRow) => {
    setBusy(true);
    setError(null);
    try {
      await client.updateAiAgent(agent.bot_user_id, { enabled: !agent.enabled });
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTestHandshake = async (botId: string) => {
    setBusy(true);
    setError(null);
    setHandshakeResult(null);
    try {
      const res = await client.testAiAgentHandshake(botId);
      setHandshakeResult({
        botId,
        ok: Boolean(res.ok),
        latencyMs: Number(res.latency_ms ?? 0),
        error: typeof res.error === "string" ? res.error : null,
      });
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAgent = (agent: AiAgentRow) => {
    const label = agent.display_name || agent.bot?.display_name || agent.bot_user_id;
    onConfirm({
      title: `Delete AI agent ${label}?`,
      body: "This removes the agent configuration, token, and channel access.",
      confirmLabel: "Delete agent",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteAiAgent(agent.bot_user_id);
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const selectedProvider =
    AI_PROVIDER_OPTIONS.find((p) => p.kind === aiProviderKind) ?? AI_PROVIDER_OPTIONS[0];
  const companionBanner = resolveAiCompanionBanner(companionStatus, agents.length);
  const canRefresh = canRefreshAiModels(aiProviderKind, aiEndpointUrl, aiApiKey);

  return (
    <div style={inlineListStyle}>
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminBanner kind="success" message={notice} onDismiss={() => setNotice(null)} />}

      {oneTimeToken && (
        <AdminSection
          title={oneTimeToken.label}
          subtitle="Copy this secret token now. It is stored hashed and will not be displayed again."
          action={
            <button type="button" className="btn sm" onClick={() => setOneTimeToken(null)}>
              Done
            </button>
          }
        >
          <AdminCopyField label="Bot token" value={oneTimeToken.token} onCopied={onToast} />
        </AdminSection>
      )}

      <AdminSection
        title="Bots & Bridges"
        subtitle="Create scoped bot accounts, manage tokens, grant channel access, and add bridge badges."
        action={
          <button type="button" className="btn sm" onClick={() => void loadAll()} disabled={loading}>
            Refresh
          </button>
        }
      >
        <form onSubmit={handleCreateBot} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="bot-username">
                Bot username
              </label>
              <input
                id="bot-username"
                type="text"
                required
                value={botUsername}
                onInput={(e) => setBotUsername((e.target as HTMLInputElement).value)}
                placeholder="matrix-bridge"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="bot-display">
                Display name
              </label>
              <input
                id="bot-display"
                type="text"
                required
                value={botDisplayName}
                onInput={(e) => setBotDisplayName((e.target as HTMLInputElement).value)}
                placeholder="Matrix Bridge"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="bot-bridge">
                Bridge badge (optional)
              </label>
              <select
                id="bot-bridge"
                value={botBridgeNetwork}
                onChange={(e) => setBotBridgeNetwork((e.target as HTMLSelectElement).value)}
              >
                <option value="">None (regular bot)</option>
                <option value="matrix">Matrix</option>
                <option value="discord">Discord</option>
                <option value="xmpp">XMPP</option>
                <option value="irc">IRC</option>
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="bot-bridge-label">
                Badge label (optional)
              </label>
              <input
                id="bot-bridge-label"
                type="text"
                disabled={!botBridgeNetwork}
                value={botBridgeLabel}
                onInput={(e) => setBotBridgeLabel((e.target as HTMLInputElement).value)}
                placeholder="Matrix"
              />
            </div>
          </div>
          <div style={actionGroupStyle}>
            <button
              type="submit"
              className="btn primary sm"
              disabled={busy || !botUsername.trim() || !botDisplayName.trim()}
            >
              Create bot
            </button>
          </div>
        </form>

        {bots.length === 0 ? (
          <AdminEmptyState text={loading ? "Loading bots…" : "No bots configured yet."} />
        ) : (
          <div style={inlineListStyle}>
            {bots.map((row) => (
              <div
                key={row.bot.id}
                style={{
                  padding: "10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-surface)",
                  border: "1px solid var(--cf-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <strong>{row.bot.display_name}</strong>
                    <span className="muted" style={{ fontSize: "0.8em" }}>
                      @{row.bot.username}
                    </span>
                    {row.bridge && (
                      <span className="trust-pill warning">Bridge: {row.bridge.network_label}</span>
                    )}
                  </div>
                  <div style={actionGroupStyle}>
                    <select
                      aria-label={`Bridge badge for ${row.bot.display_name}`}
                      value={row.bridge?.network ?? ""}
                      onChange={(e) =>
                        void handleBridgeSave(row.bot.id, (e.target as HTMLSelectElement).value)
                      }
                      style={{
                        padding: "3px 6px",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--cf-bg-elevated)",
                        border: "1px solid var(--cf-border)",
                        fontSize: "0.83em",
                      }}
                    >
                      <option value="">No bridge badge</option>
                      <option value="matrix">Matrix</option>
                      <option value="discord">Discord</option>
                      <option value="xmpp">XMPP</option>
                      <option value="irc">IRC</option>
                    </select>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => handleMintToken(row.bot.id, row.bot.display_name)}
                    >
                      Mint token
                    </button>
                    <button
                      type="button"
                      className="btn danger sm"
                      disabled={busy}
                      onClick={() => handleDeleteBot(row)}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                <div style={{ fontSize: "0.82em", display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                  <span className="muted">Tokens:</span>
                  {row.tokens.filter((t) => !t.revoked_at).length === 0 ? (
                    <span className="muted">None active</span>
                  ) : (
                    row.tokens
                      .filter((t) => !t.revoked_at)
                      .map((tok) => (
                        <span
                          key={tok.id}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "4px",
                            padding: "2px 6px",
                            borderRadius: "var(--radius-sm)",
                            background: "var(--cf-bg-elevated)",
                            border: "1px solid var(--cf-border)",
                          }}
                        >
                          <code>{tok.token_prefix}…</code>
                          {tok.expires_at && (
                            <span className="muted">(exp {formatDateTime(tok.expires_at)})</span>
                          )}
                          <button
                            type="button"
                            className="btn danger sm"
                            style={{ padding: "1px 5px", fontSize: "0.78em" }}
                            onClick={() => handleRevokeToken(row.bot.id, tok)}
                          >
                            Revoke
                          </button>
                        </span>
                      ))
                  )}
                </div>

                <div style={{ fontSize: "0.82em", display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                  <span className="muted">Channels:</span>
                  {row.granted_channel_ids.map((cid) => {
                    const chName = channels.find((c) => c.id === cid)?.name ?? cid.slice(0, 8);
                    return (
                      <span
                        key={cid}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "2px 6px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--cf-bg-elevated)",
                          border: "1px solid var(--cf-border)",
                        }}
                      >
                        #{chName}
                        <button
                          type="button"
                          className="btn sm"
                          style={{ padding: "1px 4px", fontSize: "0.78em" }}
                          onClick={() => void handleRevokeChannel(row.bot.id, cid)}
                          aria-label={`Revoke #${chName}`}
                        >
                          Remove
                        </button>
                      </span>
                    );
                  })}
                  {channels.length > 0 && (
                    <div style={{ display: "inline-flex", gap: "4px", alignItems: "center" }}>
                      <select
                        aria-label={`Select channel to grant to ${row.bot.display_name}`}
                        value={channelGrantPick[row.bot.id] ?? channels[0]?.id ?? ""}
                        onChange={(e) =>
                          setChannelGrantPick((prev) => ({
                            ...prev,
                            [row.bot.id]: (e.target as HTMLSelectElement).value,
                          }))
                        }
                        style={{
                          padding: "2px 6px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--cf-bg-elevated)",
                          border: "1px solid var(--cf-border)",
                        }}
                      >
                        {channels.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            #{ch.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn sm"
                        disabled={busy}
                        onClick={() => void handleGrantChannel(row.bot.id)}
                      >
                        Grant
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </AdminSection>

      <AdminSection
        title="AI Assistants"
        subtitle="Opt-in AI bots with explicit per-channel grants and token limits."
      >
        <AdminBanner kind={companionBanner.kind} message={companionBanner.message} />

        <form onSubmit={handleCreateAiAgent} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="ai-username">
                Username
              </label>
              <input
                id="ai-username"
                type="text"
                required
                value={aiUsername}
                onInput={(e) => setAiUsername((e.target as HTMLInputElement).value)}
                placeholder="campfire-helper"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ai-display">
                Display name
              </label>
              <input
                id="ai-display"
                type="text"
                required
                value={aiDisplayName}
                onInput={(e) => setAiDisplayName((e.target as HTMLInputElement).value)}
                placeholder="Helper"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ai-provider">
                Provider
              </label>
              <select
                id="ai-provider"
                value={aiProviderKind}
                onChange={(e) => {
                  setAiProviderKind((e.target as HTMLSelectElement).value);
                  setAvailableModels([]);
                  setModelsStatus(null);
                  setModelsError(null);
                }}
              >
                {AI_PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.kind} value={opt.kind}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ai-model">
                Model name
              </label>
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <input
                  id="ai-model"
                  type="text"
                  required
                  style={{ flex: 1, minWidth: 0 }}
                  value={aiModelName}
                  onInput={(e) => setAiModelName((e.target as HTMLInputElement).value)}
                  placeholder="Select or type model (e.g. llama3.2)"
                />
                <button
                  type="button"
                  className="btn sm"
                  style={{ flexShrink: 0, whiteSpace: "nowrap" }}
                  disabled={refreshingModels || busy || !canRefresh}
                  title={
                    canRefresh
                      ? "Fetch available models from the selected provider"
                      : selectedProvider.requiresEndpoint
                        ? "Enter an endpoint URL first to load available models"
                        : "Enter an API key or custom endpoint URL first to load available models"
                  }
                  onClick={() => void handleRefreshModels()}
                >
                  {refreshingModels ? "Loading…" : "Refresh models"}
                </button>
              </div>
              {availableModels.length > 0 && (
                <select
                  aria-label="Choose available model"
                  value={availableModels.includes(aiModelName) ? aiModelName : ""}
                  onChange={(e) => {
                    const picked = (e.target as HTMLSelectElement).value;
                    if (picked) setAiModelName(picked);
                  }}
                  style={{ marginTop: "6px" }}
                >
                  <option value="">Choose from {availableModels.length} fetched models…</option>
                  {availableModels.map((modelId) => (
                    <option key={modelId} value={modelId}>
                      {modelId}
                    </option>
                  ))}
                </select>
              )}
              {modelsStatus && (
                <div className="muted" style={{ fontSize: "0.78em", marginTop: "4px" }}>
                  {modelsStatus}
                </div>
              )}
              {modelsError && (
                <div style={{ fontSize: "0.78em", marginTop: "4px", color: "var(--cf-danger)" }}>
                  {modelsError}
                </div>
              )}
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ai-endpoint">
                {selectedProvider.requiresEndpoint ? "Endpoint URL" : "Endpoint URL (optional)"}
              </label>
              <input
                id="ai-endpoint"
                type="text"
                value={aiEndpointUrl}
                onInput={(e) => setAiEndpointUrl((e.target as HTMLInputElement).value)}
                placeholder={selectedProvider.endpointPlaceholder}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ai-apikey">
                API key (write-only, optional)
              </label>
              <input
                id="ai-apikey"
                type="password"
                value={aiApiKey}
                onInput={(e) => setAiApiKey((e.target as HTMLInputElement).value)}
                placeholder="Stored encrypted on server"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ai-mode">
                Reply trigger
              </label>
              <select
                id="ai-mode"
                value={aiInvocationMode}
                onChange={(e) => setAiInvocationMode((e.target as HTMLSelectElement).value)}
              >
                <option value="explicit">Only when mentioned or commanded</option>
                <option value="passive">Passive (all messages in granted channels)</option>
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ai-cap">
                Daily token limit
              </label>
              <input
                id="ai-cap"
                type="number"
                min={1000}
                max={10000000}
                value={aiDailyCap}
                onInput={(e) => setAiDailyCap((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>
          <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "0.86em" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={aiAllowLocal}
                onChange={(e) => setAiAllowLocal((e.target as HTMLInputElement).checked)}
              />
              Allow local/LAN endpoint
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={aiMemoryEnabled}
                onChange={(e) => setAiMemoryEnabled((e.target as HTMLInputElement).checked)}
              />
              Enable per-user memory
            </label>
          </div>
          <div style={actionGroupStyle}>
            <button
              type="submit"
              className="btn primary sm"
              disabled={busy || !aiUsername.trim() || !aiDisplayName.trim() || !aiModelName.trim()}
            >
              Create AI assistant
            </button>
          </div>
        </form>

        {handshakeResult && (
          <AdminBanner
            kind={handshakeResult.ok ? "success" : "error"}
            message={
              handshakeResult.ok
                ? `Connection test succeeded in ${Math.round(handshakeResult.latencyMs)} ms.`
                : `Connection test failed: ${handshakeResult.error || "unreachable"}.`
            }
            onDismiss={() => setHandshakeResult(null)}
          />
        )}

        {agents.length === 0 ? (
          <AdminEmptyState text="No AI assistants configured." />
        ) : (
          <div style={inlineListStyle}>
            {agents.map((ag) => {
              const name = ag.display_name || ag.bot?.display_name || ag.username || ag.bot_user_id;
              return (
                <div key={ag.bot_user_id} style={tableRowStyle}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <strong>{name}</strong>
                      <span className={`trust-pill ${ag.enabled ? "verified" : "archived"}`}>
                        {ag.enabled ? "Enabled" : "Paused"}
                      </span>
                      {typeof ag.companion_connected === "boolean" && (
                        <span className={`trust-pill ${ag.companion_connected ? "verified" : "warning"}`}>
                          {ag.companion_connected ? "Sidecar online" : "Sidecar offline"}
                        </span>
                      )}
                      <span className="muted" style={{ fontSize: "0.8em" }}>
                        {formatProviderKind(ag.provider_kind)} · {ag.model_name}
                      </span>
                    </div>
                    <div className="muted" style={{ fontSize: "0.79em" }}>
                      Daily cap {ag.daily_token_cap.toLocaleString()} tokens · Trigger: {formatInvocationMode(ag.invocation_mode)}
                    </div>
                  </div>
                  <div style={actionGroupStyle}>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => void handleTestHandshake(ag.bot_user_id)}
                    >
                      Test connection
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => void handleToggleAgent(ag)}
                    >
                      {ag.enabled ? "Pause" : "Enable"}
                    </button>
                    <button
                      type="button"
                      className="btn danger sm"
                      disabled={busy}
                      onClick={() => handleDeleteAgent(ag)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </AdminSection>
    </div>
  );
}
