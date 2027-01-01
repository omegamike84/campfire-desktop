import type { PresenceStatus } from "@campfire/sdk/browser";

export type ThemeMode = "system" | "dark" | "light";
export type UnlockMode = "os_keyring" | "master_passphrase";
export type ConnectionState =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "auth_required"
  | "offline";
export type DisplayPresence = PresenceStatus | "offline" | "unknown";
export type RetentionMode = "archive" | "disappearing" | "after_delivery";
export type InspectorTab = "members" | "traces" | "search";
export type InputMode = "voice_activity" | "push_to_talk";
export type AudioProfile = "voice_standard" | "voice_low_latency" | "music_high_fidelity";
export type SteamActivityVisibility = "friends_only" | "server";
export type UiMode = "desktop" | "pager";
export type PagerDoubleClickAction = "pop_out" | "expand_desktop";

export interface AudioProcessingPrefs {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

export interface CustomThemePrefEntry {
  name: string;
  tokens: Record<string, string>;
}

export interface DesktopPreferences {
  theme_preset: string;
  ui_scale: number;
  ui_scale_v2?: boolean;
  minimize_to_tray: boolean;
  close_to_tray: boolean;
  launch_at_startup: boolean;
  start_minimized: boolean;
  history_sync_limit: number;
  collapse_offline_group: boolean;
  show_inspector: boolean;
  notifications_enabled: boolean;
  hide_notification_previews: boolean;
  notify_dm: boolean;
  notify_mention: boolean;
  notify_friend_request: boolean;
  notify_call: boolean;
  sounds_enabled: boolean;
  sound_buddy_online: boolean;
  sound_buddy_offline: boolean;
  sound_message: boolean;
  sound_ring: boolean;
  sound_volume: number;
  mute_sounds_when_dnd: boolean;
  input_device: string;
  output_device: string;
  audio_input: string;
  audio_output: string;
  video_device: string;
  input_mode: InputMode;
  ptt_binding: string;
  mute_binding: string;
  ptt_release_delay_ms: number;
  steam_activity_enabled: boolean;
  steam_activity_visibility: SteamActivityVisibility;
  steam_activity_excluded_servers: string[];
  steam_activity_hidden_app_ids: number[];
  unlock_mode: UnlockMode;
  sync_global_presence: boolean;
  global_presence: PresenceStatus;
  verified_peers?: Record<string, string>;
  custom_themes?: Record<string, CustomThemePrefEntry>;
  audio_processing?: AudioProcessingPrefs;
  auto_check_updates?: boolean;
  auto_lock_tray_minutes?: number;
  prefer_native_audio?: boolean;
  native_audio_default_v1?: boolean;
  audio_profile?: AudioProfile;
  ui_mode: UiMode;
  pager_double_click_action: PagerDoubleClickAction;
}

export const DEFAULT_PREFERENCES: DesktopPreferences = {
  theme_preset: "system",
  ui_scale: 1.15,
  ui_scale_v2: true,
  minimize_to_tray: true,
  close_to_tray: true,
  launch_at_startup: false,
  start_minimized: false,
  history_sync_limit: 50,
  collapse_offline_group: false,
  show_inspector: true,
  notifications_enabled: true,
  hide_notification_previews: false,
  notify_dm: true,
  notify_mention: true,
  notify_friend_request: true,
  notify_call: true,
  sounds_enabled: true,
  sound_buddy_online: true,
  sound_buddy_offline: false,
  sound_message: true,
  sound_ring: true,
  sound_volume: 0.5,
  mute_sounds_when_dnd: true,
  input_device: "Default",
  output_device: "Default",
  audio_input: "Default",
  audio_output: "Default",
  video_device: "Default",
  input_mode: "voice_activity",
  ptt_binding: "",
  mute_binding: "",
  ptt_release_delay_ms: 150,
  steam_activity_enabled: false,
  steam_activity_visibility: "friends_only",
  steam_activity_excluded_servers: [],
  steam_activity_hidden_app_ids: [],
  unlock_mode: "os_keyring",
  sync_global_presence: true,
  global_presence: "online",
  verified_peers: {},
  custom_themes: {},
  audio_processing: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
  auto_check_updates: false,
  auto_lock_tray_minutes: 0,
  prefer_native_audio: true,
  native_audio_default_v1: true,
  audio_profile: "voice_standard",
  ui_mode: "desktop",
  pager_double_click_action: "pop_out",
};

export interface KeystoreStatus {
  initialized: boolean;
  unlocked: boolean;
  mode: UnlockMode;
  keyring_available: boolean;
  auto_unlock_error: string | null;
  account_count: number;
}

export interface PersistedAccountPayload {
  user_id: string;
  username: string;
  display_name: string;
  server_url: string;
  server_name: string;
  home_domain: string;
  device_id: string;
  ik_sig_pub_b64: string;
  ik_sig_priv_b64: string;
  dk_kem_pub_b64: string;
  dk_kem_priv_b64: string;
  access_token?: string;
  refresh_token?: string;
  ca_pem?: string | null;
  max_upload_bytes?: number;
  cek_keyring: Record<string, string>;
  dm_ratchet_states?: Record<string, Record<string, any>>;
  treekem_states?: Record<string, Record<string, any>>;
  prekey_state?: Record<string, any>;
  device_labels_cache?: Record<string, string>;
  presence_override?: PresenceStatus | null;
  server_sig_fingerprint?: string;
  pinned_community_root?: Record<string, any> | null;
}

export interface MetaContactMember {
  accountKey: string;
  peerUserId: string;
  handle: string;
}

export interface MetaContact {
  id: string;
  displayName: string;
  members: MetaContactMember[];
}

export interface CachedMessage {
  account_key: string;
  channel_id: string;
  message_id: string;
  author_id: string;
  author_name: string;
  epoch: number;
  created_at: string;
  edited_at: string | null;
  reply_to_id: string | null;
  message_type: string;
  body_json: string;
  search_text: string;
  verified: boolean;
}

export interface HistoryPageMeta {
  hasMore: boolean;
  nextBeforeId: string | null;
  nextBeforeCreatedAt: string | null;
  skippedCount: number;
  missingEpochs: number[];
  loadingOlder: boolean;
}

export interface SearchHit {
  account_key: string;
  channel_id: string;
  message_id: string;
  author_name: string;
  created_at: string;
  snippet: string;
}

export interface ConversationRef {
  accountKey: string;
  channelId: string;
  kind: "dm" | "group_dm" | "channel";
  title: string;
  serverName: string;
  peerUserId?: string;
  peerHandle?: string;
  metaContactId?: string;
  isFederated?: boolean;
  isArchived?: boolean;
  channelKind?: string;
  bridgeActive?: boolean;
  disappearingSeconds?: number;
}

export interface AttachmentMeta {
  attachment_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  file_key_b64: string;
  nonce_b64: string;
  sha384_hex: string;
  preview_attachment_id?: string | null;
  preview_nonce_b64?: string | null;
  preview_sha384_hex?: string | null;
  pad_v?: number;
  preview_pad_v?: number;
}

export interface ArchivedOriginMeta {
  platform: "discord" | "matrix";
  original_author: string;
  original_timestamp: string;
  original_channel?: string;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  mine: boolean;
  slotIds: string[];
}

export interface PollOptionView {
  id: string;
  position: number;
  label: string;
  votes: number;
  votedByMe: boolean;
}

export interface PollView {
  id: string;
  message_id: string;
  question: string;
  options: PollOptionView[];
  closed: boolean;
  allows_multi_select: boolean;
  totalVotes: number;
}

export interface ChannelTraceView {
  id: string;
  channel_id: string;
  surface_id: string;
  trace_kind: "note" | "image" | "audio" | string;
  author_name: string;
  text: string;
  mime_type?: string;
  blob_url?: string | null;
  verified?: boolean;
  created_at: string;
  expires_at?: string | null;
}

export interface SlashCommandItem {
  name: string;
  description: string;
  usage?: string;
  botName?: string;
}

export interface MessageBodyData {
  body: string;
  attachments?: AttachmentMeta[];
  archived_origin?: ArchivedOriginMeta;
  bridge_origin?: boolean;
  delete_on_delivery?: boolean;
  disappearing_seconds?: number;
  poll?: PollView;
  reactions?: ReactionSummary[];
  p2p_offer?: {
    transfer_id: string;
    filename: string;
    size_bytes: number;
    mime?: string;
  };
}

export interface TrustDisplayState {
  verified: boolean;
  verifyFailed?: boolean;
  bridgeActive?: boolean;
  archived?: boolean;
  contactVerified?: boolean;
}

export interface RemoteActivity {
  app_id: number;
  title: string;
  started_at?: string | null;
}

export interface IncomingCallInfo {
  accountKey: string;
  dmId: string;
  callId: string;
  callerId: string;
  callerHandle: string;
  callerName: string;
  serverName: string;
  callType: "audio" | "video";
  isFederated: boolean;
  isGroup: boolean;
  hostDomain?: string;
  hostApiBaseUrl?: string;
}

export interface ParticipantTile {
  identity: string;
  name: string;
  isLocal: boolean;
  isSpeaking: boolean;
  muted: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
  screenWatched: boolean;
  volume: number;
  localMuted: boolean;
  videoTrack: MediaStreamTrack | null;
  screenTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
  screenAudioTrack?: MediaStreamTrack | null;
}

export interface MediaState {
  status: "idle" | "connecting" | "connected" | "reconnecting" | "error";
  mode: "channel" | "dm_call" | null;
  accountKey: string | null;
  channelId: string | null;
  dmId: string | null;
  callId: string | null;
  title: string;
  e2eeActive: boolean;
  e2eeBlockedReason: string | null;
  error: string | null;
  micEnabled: boolean;
  deafened: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
  screenPreset: "720p30" | "1080p60";
  spotlightIdentity: string | null;
  inputMode: InputMode;
  pttPressed: boolean;
  isFederated: boolean;
  participants: ParticipantTile[];
}

export const INITIAL_MEDIA_STATE: MediaState = {
  status: "idle",
  mode: null,
  accountKey: null,
  channelId: null,
  dmId: null,
  callId: null,
  title: "",
  e2eeActive: false,
  e2eeBlockedReason: null,
  error: null,
  micEnabled: true,
  deafened: false,
  camEnabled: false,
  screenSharing: false,
  screenPreset: "720p30",
  spotlightIdentity: null,
  inputMode: "voice_activity",
  pttPressed: false,
  isFederated: false,
  participants: [],
};
