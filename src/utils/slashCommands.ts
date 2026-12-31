import type { PresenceStatus } from "@campfire/sdk/browser";
import type { SlashCommandItem } from "../types";
import { PRESET_ORDER, SYSTEM_PRESET } from "../themes.ts";

export function parseChannelCommandsPayload(raw: unknown): SlashCommandItem[] {
  const out: SlashCommandItem[] = [];
  const seen = new Set<string>();
  const pushItem = (item: unknown, fallbackBotName?: string) => {
    if (!item || typeof item !== "object") return;
    const obj = item as Record<string, unknown>;
    const name = String(obj.name ?? obj.command ?? "").replace(/^\/+/, "").trim();
    if (!name) return;
    const botName = obj.bot_name ? String(obj.bot_name) : fallbackBotName;
    const key = `${name.toLowerCase()}::${(botName ?? "").toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      name,
      description: String(obj.description ?? ""),
      usage: obj.usage ? String(obj.usage) : undefined,
      botName: botName || undefined,
    });
  };

  if (Array.isArray(raw)) {
    for (const item of raw) pushItem(item);
    return out;
  }

  if (raw && typeof raw === "object") {
    const rec = raw as { bots?: unknown[]; commands?: unknown[] };
    if (Array.isArray(rec.bots)) {
      for (const bot of rec.bots) {
        if (!bot || typeof bot !== "object") continue;
        const botObj = bot as Record<string, unknown>;
        const botName =
          String(botObj.display_name ?? botObj.username ?? botObj.handle ?? "").trim() || undefined;
        if (Array.isArray(botObj.commands)) {
          for (const cmd of botObj.commands) {
            pushItem(cmd, botName);
          }
        }
      }
    }
    if (Array.isArray(rec.commands)) {
      for (const item of rec.commands) pushItem(item);
    }
  }

  return out;
}

export const BUILTIN_SLASH_COMMANDS: SlashCommandItem[] = [
  { name: "help", description: "List available built-in and bot slash commands", usage: "/help" },
  { name: "me", description: "Send an action message in italics", usage: "/me <action>" },
  { name: "shrug", description: "Append ¯\\_(ツ)_/¯ to your message", usage: "/shrug [message]" },
  { name: "tableflip", description: "Append (╯°□°）╯︵ ┻━┻ to your message", usage: "/tableflip [message]" },
  { name: "unflip", description: "Append ┬─┬ ノ( ゜-゜ノ) to your message", usage: "/unflip [message]" },
  { name: "poll", description: "Open poll creator or create inline poll", usage: "/poll Question | Option 1 | Option 2" },
  { name: "verify", description: "Open safety fingerprint verification", usage: "/verify" },
  { name: "status", description: "Set your presence status (online, idle, dnd)", usage: "/status <status>" },
  { name: "theme", description: "Switch theme preset or open Appearance settings", usage: "/theme [preset]" },
  { name: "settings", description: "Open Settings modal", usage: "/settings" },
];

const GODOT_ONLY_COMMANDS = new Set(["toy", "cartridge", "scene", "campfire", "tabletop"]);

const VALID_PRESENCE = new Map<string, PresenceStatus>([
  ["online", "online"],
  ["away", "idle"],
  ["idle", "idle"],
  ["dnd", "dnd"],
  ["busy", "dnd"],
]);

export function getBuiltinSlashCommands(kind: "channel" | "dm" | "group_dm"): SlashCommandItem[] {
  if (kind === "channel") return BUILTIN_SLASH_COMMANDS;
  return BUILTIN_SLASH_COMMANDS.filter((c) => c.name !== "poll");
}

export function mergeSlashCommands(
  kind: "channel" | "dm" | "group_dm",
  botCommands: SlashCommandItem[],
): SlashCommandItem[] {
  const out: SlashCommandItem[] = [];
  const seen = new Set<string>();
  for (const cmd of botCommands) {
    const key = `${cmd.name.toLowerCase()}::${(cmd.botName ?? "").toLowerCase()}`;
    if (!cmd.name || seen.has(key)) continue;
    seen.add(key);
    out.push(cmd);
  }
  for (const cmd of getBuiltinSlashCommands(kind)) {
    const key = `${cmd.name.toLowerCase()}::`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cmd);
  }
  return out;
}

export interface ParsedSlashCommand {
  name: string;
  args: string;
}

export function parseSlashCommandInput(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    args: (match[2] ?? "").trim(),
  };
}

export interface SlashCommandContext {
  conversationKind: "channel" | "dm" | "group_dm";
  availableCommands: SlashCommandItem[];
  onSendText: (text: string) => Promise<void>;
  onOpenPollModal?: () => void;
  onCreateQuickPoll?: (question: string, options: string[]) => Promise<void>;
  onOpenFingerprint?: () => void;
  onChangeStatus?: (status: PresenceStatus) => void;
  onChangeTheme?: (preset: string) => void;
  onOpenSettings?: () => void;
  onNotify?: (message: string) => void;
}

/**
 * Execute a built-in client slash command if matched.
 * Returns true if handled locally (including if it called onSendText with transformed text),
 * or false if the raw slash command should be sent encrypted to channel bots.
 */
export async function executeClientSlashCommand(
  input: string,
  ctx: SlashCommandContext,
): Promise<boolean> {
  const parsed = parseSlashCommandInput(input);
  if (!parsed) return false;

  const { name, args } = parsed;
  const notify = ctx.onNotify ?? (() => {});

  // If a bot explicitly registers this command name, let the bot handle it over E2EE.
  const hasBotOverride = ctx.availableCommands.some(
    (c) => Boolean(c.botName) && c.name.toLowerCase() === name,
  );
  if (hasBotOverride) {
    return false;
  }

  switch (name) {
    case "help": {
      const botNames = ctx.availableCommands
        .filter((c) => Boolean(c.botName))
        .map((c) => `/${c.name}`);
      const builtinNames = getBuiltinSlashCommands(ctx.conversationKind).map((c) => `/${c.name}`);
      const parts = [`Built-in: ${builtinNames.join(", ")}`];
      if (botNames.length > 0) parts.push(`Bots: ${botNames.join(", ")}`);
      notify(parts.join(" · "));
      return true;
    }
    case "me": {
      if (!args) {
        notify("Usage: /me <action>");
        return true;
      }
      await ctx.onSendText(`*${args}*`);
      return true;
    }
    case "shrug": {
      const text = args ? `${args} ¯\\_(ツ)_/¯` : "¯\\_(ツ)_/¯";
      await ctx.onSendText(text);
      return true;
    }
    case "tableflip": {
      const text = args ? `${args} (╯°□°）╯︵ ┻━┻` : "(╯°□°）╯︵ ┻━┻";
      await ctx.onSendText(text);
      return true;
    }
    case "unflip": {
      const text = args ? `${args} ┬─┬ ノ( ゜-゜ノ)` : "┬─┬ ノ( ゜-゜ノ)";
      await ctx.onSendText(text);
      return true;
    }
    case "poll": {
      if (ctx.conversationKind !== "channel") {
        notify("Polls are only available in server channels.");
        return true;
      }
      if (!args) {
        ctx.onOpenPollModal?.();
        return true;
      }
      const segments = args.split("|").map((s) => s.trim()).filter(Boolean);
      if (segments.length < 3 || !ctx.onCreateQuickPoll) {
        if (!ctx.onCreateQuickPoll) {
          ctx.onOpenPollModal?.();
        } else {
          notify("Usage: /poll Question | Option 1 | Option 2");
        }
        return true;
      }
      await ctx.onCreateQuickPoll(segments[0], segments.slice(1, 11));
      return true;
    }
    case "verify": {
      if (ctx.onOpenFingerprint) {
        ctx.onOpenFingerprint();
      } else {
        notify("Fingerprint verification is unavailable here.");
      }
      return true;
    }
    case "status": {
      const mapped = VALID_PRESENCE.get(args.toLowerCase());
      if (!mapped) {
        notify("Usage: /status <online|idle|dnd>");
        return true;
      }
      ctx.onChangeStatus?.(mapped);
      notify(`Status set to ${mapped}.`);
      return true;
    }
    case "theme": {
      const target = args.toLowerCase().replaceAll(" ", "_");
      if (!target) {
        ctx.onOpenSettings?.();
        return true;
      }
      const validPresets = new Set<string>([SYSTEM_PRESET, ...PRESET_ORDER]);
      if (!validPresets.has(target)) {
        notify(`Unknown theme "${args}". Try: system, ${PRESET_ORDER.join(", ")}`);
        return true;
      }
      ctx.onChangeTheme?.(target);
      notify(`Theme switched to ${target}.`);
      return true;
    }
    case "settings": {
      ctx.onOpenSettings?.();
      return true;
    }
    default: {
      if (GODOT_ONLY_COMMANDS.has(name)) {
        notify(`/${name} requires the Godot Campfire client for interactive 2D/3D rooms, toys, and cartridges.`);
        return true;
      }
      return false;
    }
  }
}
