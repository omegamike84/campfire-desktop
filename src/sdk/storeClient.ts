import { invoke } from "@tauri-apps/api/core";
import type { PinStorage } from "@campfire/sdk/browser";
import type {
  CachedMessage,
  DesktopPreferences,
  KeystoreStatus,
  MetaContact,
  PersistedAccountPayload,
  SearchHit,
} from "../types";
import { DEFAULT_PREFERENCES } from "../types.ts";
import { makeAccountKey, normalizeServerUrl } from "./url.ts";
export { makeAccountKey, normalizeServerUrl };

export async function storeStatus(): Promise<KeystoreStatus> {
  return invoke<KeystoreStatus>("store_status");
}

export async function storeSetupPassphrase(passphrase: string): Promise<KeystoreStatus> {
  return invoke<KeystoreStatus>("store_setup_passphrase", { passphrase });
}

export async function storeUnlockPassphrase(passphrase: string): Promise<KeystoreStatus> {
  return invoke<KeystoreStatus>("store_unlock_passphrase", { passphrase });
}

export async function storeSwitchToPassphrase(passphrase: string): Promise<KeystoreStatus> {
  return invoke<KeystoreStatus>("store_switch_to_passphrase", { passphrase });
}

export async function storeSwitchToOsKeyring(): Promise<KeystoreStatus> {
  return invoke<KeystoreStatus>("store_switch_to_os_keyring");
}

export async function storeLock(): Promise<KeystoreStatus> {
  await flushPendingUpserts().catch(() => {});
  return invoke<KeystoreStatus>("store_lock");
}

export interface StoredAccountRow {
  accountKey: string;
  serverUrl: string;
  username: string;
  enabled: boolean;
  updatedAt: number;
  payload: PersistedAccountPayload;
}

export async function storeUpsertAccount(
  accountKey: string,
  serverUrl: string,
  username: string,
  enabled: boolean,
  payload: PersistedAccountPayload,
  preserveGranular = false,
): Promise<void> {
  await invoke("store_upsert_account", {
    accountKey,
    serverUrl,
    username,
    enabled,
    payloadJson: JSON.stringify(payload),
    preserveGranular,
  });
}

export async function storeUpsertDmRatchet(
  accountKey: string,
  dmId: string,
  state: Record<string, any>,
): Promise<void> {
  await invoke("store_upsert_dm_ratchet", {
    accountKey,
    dmId,
    stateJson: JSON.stringify(state),
  });
}

export async function storeDeleteDmRatchet(accountKey: string, dmId: string): Promise<void> {
  await invoke("store_delete_dm_ratchet", { accountKey, dmId });
}

export async function storeUpsertChannelCek(
  accountKey: string,
  channelId: string,
  epoch: number,
  cekB64: string,
): Promise<void> {
  await invoke("store_upsert_channel_cek", {
    accountKey,
    channelId,
    epoch,
    cekB64,
  });
}

export async function storeUpsertTreekemState(
  accountKey: string,
  channelId: string,
  state: Record<string, any>,
): Promise<void> {
  await invoke("store_upsert_treekem_state", {
    accountKey,
    channelId,
    stateJson: JSON.stringify(state),
  });
}

export async function storeDeleteTreekemState(
  accountKey: string,
  channelId: string,
): Promise<void> {
  await invoke("store_delete_treekem_state", { accountKey, channelId });
}

export async function storeListAccounts(): Promise<StoredAccountRow[]> {
  const rows: Array<{
    account_key: string;
    server_url: string;
    username: string;
    enabled: boolean;
    updated_at: number;
    payload_json: string;
  }> = await invoke("store_list_accounts_sealed");
  return rows.map((r) => ({
    accountKey: r.account_key,
    serverUrl: r.server_url,
    username: r.username,
    enabled: r.enabled,
    updatedAt: r.updated_at,
    payload: JSON.parse(r.payload_json) as PersistedAccountPayload,
  }));
}

export async function storePruneChannels(
  accountKey: string,
  activeChannelIds: string[],
): Promise<number> {
  if (activeChannelIds.length === 0) return 0;
  return invoke<number>("store_prune_channels", { accountKey, activeChannelIds });
}

export async function storeDeleteAccount(accountKey: string): Promise<void> {
  await invoke("store_delete_account", { accountKey });
}

export async function storeListMetaContacts(): Promise<MetaContact[]> {
  const rows = await invoke<Array<{ id: string; payload_json: string }>>("store_list_meta_contacts");
  return rows.map((r) => JSON.parse(r.payload_json) as MetaContact);
}

export async function storeUpsertMetaContact(contact: MetaContact): Promise<void> {
  await invoke("store_upsert_meta_contact", {
    id: contact.id,
    payloadJson: JSON.stringify(contact),
  });
}

export async function storeDeleteMetaContact(id: string): Promise<void> {
  await invoke("store_delete_meta_contact", { id });
}

export async function storeLoadPreferences(): Promise<DesktopPreferences> {
  const raw = await invoke<string | null>("store_get_preference", { prefKey: "desktop_prefs_v1" });
  if (!raw) return { ...DEFAULT_PREFERENCES };
  try {
    const parsed = JSON.parse(raw) as Partial<DesktopPreferences>;
    const needsScaleUpgrade = !parsed.ui_scale_v2;
    const needsNativeAudioDefault = !parsed.native_audio_default_v1;
    const upgradedScale =
      needsScaleUpgrade &&
      (parsed.ui_scale === undefined || Math.abs(parsed.ui_scale - 1.0) < 0.001)
        ? DEFAULT_PREFERENCES.ui_scale
        : (parsed.ui_scale ?? DEFAULT_PREFERENCES.ui_scale);
    const upgradedNativeAudio = needsNativeAudioDefault
      ? DEFAULT_PREFERENCES.prefer_native_audio
      : parsed.prefer_native_audio;
    const merged: DesktopPreferences = {
      ...DEFAULT_PREFERENCES,
      ...parsed,
      ui_scale: upgradedScale,
      ui_scale_v2: true,
      prefer_native_audio: upgradedNativeAudio,
      native_audio_default_v1: true,
      ui_mode: parsed.ui_mode === "pager" ? "pager" : "desktop",
      pager_double_click_action:
        parsed.pager_double_click_action === "expand_desktop" ? "expand_desktop" : "pop_out",
    };
    if (needsScaleUpgrade || needsNativeAudioDefault) {
      void storeSavePreferences(merged).catch(() => {});
    }
    return merged;
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export async function storeSavePreferences(prefs: DesktopPreferences): Promise<void> {
  await invoke("store_set_preference", {
    prefKey: "desktop_prefs_v1",
    valueJson: JSON.stringify(prefs),
  });
}

export const UPSERT_DEBOUNCE_MS = 150;
export const MAX_DEBOUNCE_WAIT_MS = 1000;
const DEFAULT_MAX_PER_CONV = 500;

interface PendingEntry {
  message: CachedMessage;
  convKey: string;
}

const pendingUpserts = new Map<string, PendingEntry>();
const pendingMaxPerConv = new Map<string, number>();
const deletedWhileFlushing = new Map<string, number>();
let upsertTimer: ReturnType<typeof setTimeout> | null = null;
let firstPendingAt: number | null = null;
let inFlightFlush: Promise<void> | null = null;

function convKeyOf(accountKey: string, channelId: string): string {
  return `${accountKey}:${channelId}`;
}

function upsertKey(m: CachedMessage): string {
  return `${m.account_key}:${m.channel_id}:${m.message_id}`;
}

function clearUpsertTimer(): void {
  if (upsertTimer !== null) {
    clearTimeout(upsertTimer);
    upsertTimer = null;
  }
}

function requeueEntries(entries: Array<[string, PendingEntry, number]>): void {
  for (const [key, entry, maxPerConv] of entries) {
    if (deletedWhileFlushing.has(key)) continue;
    if (!pendingUpserts.has(key)) {
      pendingUpserts.set(key, entry);
    }
    if (!pendingMaxPerConv.has(entry.convKey)) {
      pendingMaxPerConv.set(entry.convKey, maxPerConv);
    }
  }
}

export async function flushPendingUpserts(): Promise<void> {
  clearUpsertTimer();
  while (pendingUpserts.size > 0 || inFlightFlush) {
    if (inFlightFlush) {
      await inFlightFlush;
      continue;
    }

    const snapshot: Array<[string, PendingEntry, number]> = [];
    for (const [key, entry] of pendingUpserts.entries()) {
      const cap = pendingMaxPerConv.get(entry.convKey) ?? DEFAULT_MAX_PER_CONV;
      snapshot.push([key, entry, cap]);
    }
    pendingUpserts.clear();
    pendingMaxPerConv.clear();
    firstPendingAt = null;

    const grouped = new Map<number, Array<[string, PendingEntry, number]>>();
    for (const item of snapshot) {
      const cap = item[2];
      let bucket = grouped.get(cap);
      if (!bucket) {
        bucket = [];
        grouped.set(cap, bucket);
      }
      bucket.push(item);
    }
    const groups = Array.from(grouped.entries());

    const run = (async () => {
      for (let i = 0; i < groups.length; i += 1) {
        const [maxPerConv, items] = groups[i];
        const batch = items.map(([, entry]) => entry.message);
        try {
          await invoke<void>("store_upsert_messages", { messages: batch, maxPerConv });
        } catch (err) {
          for (let j = i; j < groups.length; j += 1) {
            requeueEntries(groups[j][1]);
          }
          if (pendingUpserts.size > 0 && upsertTimer === null) {
            upsertTimer = setTimeout(() => {
              upsertTimer = null;
              void flushPendingUpserts().catch(() => {});
            }, UPSERT_DEBOUNCE_MS);
          }
          throw err;
        }
      }
    })().finally(() => {
      if (inFlightFlush === run) inFlightFlush = null;
    });

    inFlightFlush = run;
    await run;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    void flushPendingUpserts();
  });
}

export async function storeUpsertMessages(messages: CachedMessage[], maxPerConv = 500): Promise<void> {
  if (messages.length === 0) return;
  const now = Date.now();
  if (firstPendingAt === null) {
    firstPendingAt = now;
  }
  for (const m of messages) {
    const ck = convKeyOf(m.account_key, m.channel_id);
    pendingUpserts.set(upsertKey(m), { message: m, convKey: ck });
    pendingMaxPerConv.set(ck, maxPerConv);
  }
  clearUpsertTimer();
  const elapsed = now - firstPendingAt;
  const delay = Math.max(0, Math.min(UPSERT_DEBOUNCE_MS, MAX_DEBOUNCE_WAIT_MS - elapsed));
  if (delay === 0) {
    void flushPendingUpserts().catch(() => {});
    return;
  }
  upsertTimer = setTimeout(() => {
    upsertTimer = null;
    void flushPendingUpserts().catch(() => {});
  }, delay);
}

export async function storeListMessages(
  accountKey: string,
  channelId: string,
  limit = 500,
): Promise<CachedMessage[]> {
  await flushPendingUpserts().catch(() => {});
  return invoke<CachedMessage[]>("store_list_messages", { accountKey, channelId, limit });
}

export async function storeDeleteCachedMessage(
  accountKey: string,
  channelId: string,
  messageId: string,
): Promise<void> {
  const key = `${accountKey}:${channelId}:${messageId}`;
  pendingUpserts.delete(key);
  deletedWhileFlushing.set(key, (deletedWhileFlushing.get(key) ?? 0) + 1);
  try {
    const activeFlush = inFlightFlush;
    if (activeFlush) {
      await activeFlush.catch(() => {});
    }
    await invoke("store_delete_cached_message", { accountKey, channelId, messageId });
  } finally {
    const count = (deletedWhileFlushing.get(key) ?? 1) - 1;
    if (count <= 0) {
      deletedWhileFlushing.delete(key);
    } else {
      deletedWhileFlushing.set(key, count);
    }
  }
}

export async function storeSearchMessages(
  query: string,
  limit = 50,
  options?: { accountKey?: string; channelId?: string; maxScan?: number },
): Promise<SearchHit[]> {
  await flushPendingUpserts().catch(() => {});
  return invoke<SearchHit[]>("store_search_messages", {
    query,
    limit,
    accountKey: options?.accountKey ?? null,
    channelId: options?.channelId ?? null,
    maxScan: options?.maxScan ?? null,
  });
}

export class TauriPinStorage implements PinStorage {
  private lastSaved = new Map<string, string>();
  private loaded = false;

  async load(): Promise<Record<string, string>> {
    const all = await invoke<Record<string, string>>("store_list_pins");
    this.lastSaved.clear();
    for (const [k, v] of Object.entries(all)) {
      this.lastSaved.set(k, v);
    }
    this.loaded = true;
    return all;
  }

  async save(pins: Record<string, string>): Promise<void> {
    const ops: Promise<void>[] = [];
    for (const [k, v] of Object.entries(pins)) {
      if (this.lastSaved.get(k) !== v) {
        ops.push(
          invoke<void>("store_set_pin", { pinKey: k, fingerprint: v }).then(() => {
            this.lastSaved.set(k, v);
          }),
        );
      }
    }
    for (const oldKey of [...this.lastSaved.keys()]) {
      if (!(oldKey in pins)) {
        ops.push(
          invoke<void>("store_delete_pin", { pinKey: oldKey }).then(() => {
            this.lastSaved.delete(oldKey);
          }),
        );
      }
    }
    await Promise.all(ops);
  }

  createOriginScopedPinStorage(rawOrigin: string): PinStorage {
    const origin = normalizeServerUrl(rawOrigin).replace(/\/+$/, "").toLowerCase();
    const devicePrefix = `device:${origin}:`;
    const isScopedDeviceKey = (k: string): boolean =>
      k.startsWith("device:") && !k.startsWith("device:http://") && !k.startsWith("device:https://");
    const toGlobal = (k: string): string =>
      isScopedDeviceKey(k) ? `${devicePrefix}${k.slice("device:".length).toLowerCase()}` : k;

    return {
      load: async (): Promise<Record<string, string>> => {
        if (!this.loaded) {
          await this.load();
        }
        const scoped: Record<string, string> = {};
        for (const [k, v] of this.lastSaved.entries()) {
          if (k.startsWith(devicePrefix)) {
            scoped[`device:${k.slice(devicePrefix.length)}`] = v;
          } else if (!k.startsWith("device:")) {
            scoped[k] = v;
          }
        }
        return scoped;
      },
      save: async (pins: Record<string, string>): Promise<void> => {
        if (!this.loaded) {
          await this.load();
        }
        const nextGlobal = new Map<string, string>();
        for (const [k, v] of Object.entries(pins)) {
          nextGlobal.set(toGlobal(k), v);
        }
        const ops: Promise<void>[] = [];
        for (const [gk, v] of nextGlobal.entries()) {
          if (this.lastSaved.get(gk) !== v) {
            ops.push(
              invoke<void>("store_set_pin", { pinKey: gk, fingerprint: v }).then(() => {
                this.lastSaved.set(gk, v);
              }),
            );
          }
        }
        for (const oldKey of [...this.lastSaved.keys()]) {
          if (oldKey.startsWith(devicePrefix) && !nextGlobal.has(oldKey)) {
            ops.push(
              invoke<void>("store_delete_pin", { pinKey: oldKey }).then(() => {
                this.lastSaved.delete(oldKey);
              }),
            );
          }
        }
        await Promise.all(ops);
      },
    };
  }
}
