/**
 * Slash command registry.
 *
 * Structured after the Exocortex TUI command system, but scoped to record.
 */

import { saveConfig, type ImageDisplayMode } from "./config";
import { DISCORD_CUSTOM_STATUS_MAX_LENGTH, DISCORD_PRESENCE_STATUSES, type DiscordCustomEmoji, type DiscordPresenceStatus } from "./discord";
import { clearPrompt } from "./promptstate";
import { CHAT_PROVIDER_NAMES, isProviderOn, type ChatProvider } from "./chatproviders";
import { DEFAULT_RECENT_CHATS, parseRecentChats, setSidebarFolderView, type SidebarFolderView } from "./sidebar";
import type { AppState } from "./state";
import { setNotice } from "./state";
import { THEME_NAMES, setTheme, theme, type ThemeName } from "./theme";
import { clearTimelineInlineImageStates, pushTimelineSystemMessage } from "./timeline";
import { DEFAULT_LOCAL_GAIN_DB, formatGainDbWithUnit, parseGainDb, parseNoiseSuppressionMode, type NoiseSuppressionMode } from "./volume";
import { parseReactionEmoji } from "./reactions";
import { INSTAGRAM_LOGIN_HELP, type InstagramLogin } from "./instagram/auth";

export interface CompletionItem {
  /** Text or inline marker shown in the autocomplete popup. */
  name: string;
  desc: string;
  color?: string;
  /** Text inserted into the prompt when it differs from the popup name. */
  insertText?: string;
  /** Custom emoji rendered lazily only when this completion row is visible. */
  customEmoji?: Pick<DiscordCustomEmoji, "id" | "name" | "animated">;
  /** Other spellings slash search matches. */
  aliases?: string[];
  /** Characters of `name` the typed query matched, accented in the popup. */
  matchRanges?: readonly { start: number; end: number }[];
  /**
   * Destructive or credential-bearing: Enter never expands a shorthand into
   * this command or argument unless it was typed out in full.
   */
  exact?: boolean;
}

export type CommandResult =
  | { type: "handled" }
  | { type: "quit" }
  | { type: "login"; credential: string }
  | { type: "login_whatsapp" }
  | { type: "switch_provider"; provider: ChatProvider; on: boolean }
  | { type: "login_instagram"; login: InstagramLogin }
  | { type: "logout_instagram" }
  | { type: "instagram_accept" }
  | { type: "instagram_dm"; username: string }
  | { type: "logout" }
  | { type: "logout_whatsapp" }
  | { type: "refresh" }
  | { type: "pinned" }
  | { type: "reaction"; emoji: string; remove: boolean }
  | { type: "create_thread"; name: string }
  | { type: "upload"; path: string }
  | { type: "call" }
  | { type: "stream" }
  | { type: "watch"; target: string | null }
  | { type: "hangup" }
  | { type: "mute"; muted: boolean | null }
  | { type: "deafen"; deafened: boolean | null }
  | { type: "mic_volume"; volume: number }
  | { type: "speaker_volume"; volume: number }
  | { type: "noise_suppression"; mode: NoiseSuppressionMode }
  | { type: "status"; status: DiscordPresenceStatus }
  | { type: "status_quote"; text: string | null }
  | { type: "theme_changed" };

export interface SlashCommand {
  name: string;
  description: string;
  args?: CompletionItem[];
  /** Optional dynamic/nested argument completions keyed by command prefix. */
  getArgs?: (state: AppState) => Record<string, CompletionItem[]>;
  handler: (text: string, state: AppState) => CommandResult;
}

function usage(state: AppState, text: string): CommandResult {
  setNotice(state, text, "warning");
  clearPrompt(state);
  return { type: "handled" };
}

const CHANNELS_ARGS: CompletionItem[] = [
  { name: "show-hidden", desc: "toggle inaccessible channel rows" },
];

const SHOW_HIDDEN_ARGS: CompletionItem[] = [
  { name: "on", desc: "Show inaccessible channel rows" },
  { name: "off", desc: "Hide inaccessible channel rows" },
];

const IMAGE_MODE_ARGS: CompletionItem[] = [
  { name: "show", desc: "Expand visible image attachments automatically" },
  { name: "hide", desc: "Keep images collapsed until Enter is pressed" },
];

const FOLDER_VIEW_ARGS: CompletionItem[] = [
  { name: "tree", desc: "Expand folders in place" },
  { name: "navigate", desc: "Open folders as their own list" },
];

const FOLDER_VIEW_DESCRIPTIONS: Record<SidebarFolderView, string> = {
  tree: "folders expand in place",
  navigate: "opening a folder shows only its contents",
};

const ARROW_MODE_ARGS: CompletionItem[] = [
  { name: "show", desc: "Show ▸/▾ arrows on servers, categories and the cursor" },
  { name: "hide", desc: "Hide the arrows and give their columns to the names" },
];

const PROVIDER_ARGS: CompletionItem[] = [
  { name: "on", desc: "Connect and list its chats" },
  { name: "off", desc: "Disconnect and leave it out of the sidebar" },
];

const RECENT_CHATS_ARGS: CompletionItem[] = [
  { name: String(DEFAULT_RECENT_CHATS), desc: "List this many unpinned DMs" },
  { name: "all", desc: "List every DM" },
];

const VOICE_TOGGLE_ARGS: CompletionItem[] = [
  { name: "on", desc: "Turn this voice setting on" },
  { name: "off", desc: "Turn this voice setting off" },
];

const VOLUME_SUBCOMMAND_ARGS: CompletionItem[] = [
  { name: "volume", desc: "Set/show local gain" },
];

const NOISE_SUPPRESSION_ARGS: CompletionItem[] = [
  { name: "off", desc: "Disable local microphone noise suppression" },
  { name: "simple", desc: "Use low-latency RNNoise suppression" },
];

const STATUS_ARGS: CompletionItem[] = [
  { name: "online", desc: "Show as online" },
  { name: "idle", desc: "Show as idle" },
  { name: "dnd", desc: "Show as Do Not Disturb" },
  { name: "invisible", desc: "Show as offline" },
  { name: "quote", desc: "Set/show your custom status quote" },
];

const LOGIN_PROVIDER_ARGS: CompletionItem[] = [
  { name: "whatsapp", desc: "Link WhatsApp with a QR code", exact: true },
  { name: "instagram", desc: "Log in with pasted Instagram cookies (or browser import)", exact: true },
  { name: "discord", desc: "Log in to Discord explicitly", exact: true },
];

const LOGOUT_PROVIDER_ARGS: CompletionItem[] = [
  { name: "whatsapp", desc: "Disconnect the saved WhatsApp account", exact: true },
  { name: "instagram", desc: "Disconnect the saved Instagram account", exact: true },
];

function parseOnOff(value: string | undefined): boolean | null {
  if (value === undefined) return null;
  if (value === "on" || value === "true" || value === "1") return true;
  if (value === "off" || value === "false" || value === "0") return false;
  return null;
}

function parsePresenceStatus(value: string | undefined): DiscordPresenceStatus | null {
  switch (value) {
    case "1":
    case "online":
      return "online";
    case "2":
    case "idle":
      return "idle";
    case "3":
    case "dnd":
    case "disturb":
      return "dnd";
    case "4":
    case "invisible":
    case "offline":
      return "invisible";
    default:
      return null;
  }
}

function handleChannelsCommand(text: string, state: AppState): CommandResult {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2 || parts.length > 3 || parts[1] !== "show-hidden") {
    return usage(state, "Usage: /channels show-hidden [on|off]");
  }

  const parsed = parseOnOff(parts[2]);
  if (parts[2] !== undefined && parsed === null) return usage(state, "Usage: /channels show-hidden [on|off]");

  const next = parsed ?? !state.showHiddenChannels;
  state.showHiddenChannels = next;
  clearPrompt(state);

  try {
    saveConfig({ channels: { showHidden: next } });
    setNotice(state, `Hidden channels ${next ? "shown" : "hidden"}.`, "muted", { statusLine: false });
  } catch (error) {
    setNotice(state, `Hidden channels ${next ? "shown" : "hidden"}, but saving failed: ${(error as Error).message}`, "warning", { statusLine: false });
  }

  return { type: "handled" };
}

/** Show a setting's state or the usage in the timeline, like /images. */
function reportInTimeline(state: AppState, text: string): CommandResult {
  pushTimelineSystemMessage(state.timeline, text);
  setNotice(state, "", "muted", { statusLine: false, chat: false });
  clearPrompt(state);
  return { type: "handled" };
}

function handleFoldersCommand(text: string, state: AppState): CommandResult {
  const usageText = "Usage: /folders tree|navigate";
  const parts = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const requested = parts[1];
  if (parts.length > 2 || (requested !== undefined && requested !== "tree" && requested !== "navigate")) return reportInTimeline(state, usageText);
  if (requested === undefined) {
    const view = state.sidebar.folderView;
    return reportInTimeline(state, `Folders: ${view} (${FOLDER_VIEW_DESCRIPTIONS[view]}).\n\n${usageText}`);
  }
  setSidebarFolderView(state.sidebar, requested);
  try {
    saveConfig({ sidebar: { folders: requested } });
    return reportInTimeline(state, `Folders: ${requested} (${FOLDER_VIEW_DESCRIPTIONS[requested]}).`);
  } catch (error) {
    return reportInTimeline(state, `Folders: ${requested}, but saving failed: ${(error as Error).message}`);
  }
}

function handleArrowsCommand(text: string, state: AppState): CommandResult {
  const usageText = "Usage: /arrows hide|show";
  const parts = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const requested = parts[1];
  if (parts.length > 2 || (requested !== undefined && requested !== "show" && requested !== "hide")) return reportInTimeline(state, usageText);
  if (requested === undefined) return reportInTimeline(state, `Sidebar arrows: ${state.sidebar.arrows}`);
  state.sidebar.arrows = requested;
  try {
    saveConfig({ sidebar: { arrows: requested } });
    return reportInTimeline(state, requested === "show" ? "Sidebar arrows shown." : "Sidebar arrows hidden.");
  } catch (error) {
    return reportInTimeline(state, `Sidebar arrows ${requested === "show" ? "shown" : "hidden"}, but saving failed: ${(error as Error).message}`);
  }
}

/** /whatsapp and /instagram: whether Record uses that service at all (saved). */
function handleProviderCommand(provider: ChatProvider, text: string, state: AppState): CommandResult {
  const name = CHAT_PROVIDER_NAMES[provider];
  const parts = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const on = parts[1] === "on" ? true : parts[1] === "off" ? false : null;
  if (parts.length > 2 || (parts[1] !== undefined && on === null)) return reportInTimeline(state, `Usage: /${provider} on|off`);
  if (on === null) return reportInTimeline(state, `${name}: ${isProviderOn(state, provider) ? "on" : "off"}`);
  let saveError = "";
  try {
    saveConfig({ providers: { [provider]: on } });
  } catch (error) {
    saveError = `, but saving failed: ${(error as Error).message}`;
  }
  reportInTimeline(state, `${name} ${on ? "on" : "off"}${saveError}.`);
  return on === isProviderOn(state, provider) ? { type: "handled" } : { type: "switch_provider", provider, on };
}

function providerIsOff(state: AppState, provider: ChatProvider): CommandResult | null {
  if (isProviderOn(state, provider)) return null;
  clearPrompt(state);
  setNotice(state, `${CHAT_PROVIDER_NAMES[provider]} is off (/${provider} on).`, "warning", { statusLine: true, chat: false });
  return { type: "handled" };
}

function handleRecentChatsCommand(text: string, state: AppState): CommandResult {
  const usageText = "Usage: /dms <count>|all";
  const parts = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length > 2) return reportInTimeline(state, usageText);
  const describe = (count: number | null): string => count === null ? "all" : String(count);
  if (parts[1] === undefined) return reportInTimeline(state, `Recent DMs listed: ${describe(state.sidebar.recentChats)}`);
  const count = parseRecentChats(parts[1]);
  if (count === undefined) return reportInTimeline(state, usageText);
  state.sidebar.recentChats = count;
  state.sidebar.olderChatsShownFor.clear();
  try {
    saveConfig({ sidebar: { recentChats: count ?? "all" } });
    return reportInTimeline(state, `Recent DMs listed: ${describe(count)}`);
  } catch (error) {
    return reportInTimeline(state, `Recent DMs listed: ${describe(count)}, but saving failed: ${(error as Error).message}`);
  }
}

function handleImagesCommand(text: string, state: AppState): CommandResult {
  const parts = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const requested = parts[1] as ImageDisplayMode | undefined;
  if (parts.length > 2 || (requested !== undefined && requested !== "show" && requested !== "hide")) {
    pushTimelineSystemMessage(state.timeline, "Usage: /images hide|show");
    setNotice(state, "", "muted", { statusLine: false, chat: false });
    clearPrompt(state);
    return { type: "handled" };
  }

  if (requested === undefined) {
    pushTimelineSystemMessage(state.timeline, `Images: ${state.imageDisplayMode}`);
    setNotice(state, "", "muted", { statusLine: false, chat: false });
    clearPrompt(state);
    return { type: "handled" };
  }

  state.imageDisplayMode = requested;
  state.inlineImageHiddenAttachmentIds.clear();
  clearTimelineInlineImageStates(state.timeline);
  clearPrompt(state);

  try {
    saveConfig({ images: { mode: requested } });
    pushTimelineSystemMessage(
      state.timeline,
      requested === "show"
        ? "Images will expand automatically."
        : "Images will stay collapsed until opened with Enter.",
    );
    setNotice(state, "", "muted", { statusLine: false, chat: false });
  } catch (error) {
    pushTimelineSystemMessage(state.timeline, `Image mode changed to ${requested}, but saving failed: ${(error as Error).message}`);
    setNotice(state, "", "muted", { statusLine: false, chat: false });
  }
  return { type: "handled" };
}

function handleLocalVolumeCommand(text: string, state: AppState, kind: "mic" | "speaker"): CommandResult {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if ((parts.length !== 2 && parts.length !== 3) || parts[1] !== "volume") {
    return usage(state, `Usage: /${kind} volume [gain]`);
  }

  if (parts.length === 2) {
    const current = kind === "mic" ? state.audio.micVolume : state.audio.speakerVolume;
    const label = kind === "mic" ? "Microphone record gain" : "Speaker playback gain";
    setNotice(state, `${label}: ${formatGainDbWithUnit(current)}`, "muted", { statusLine: true, chat: false });
    clearPrompt(state);
    return { type: "handled" };
  }

  const volume = parts[2]?.toLowerCase() === "reset" ? DEFAULT_LOCAL_GAIN_DB : parseGainDb(parts[2]);
  if (volume === null) return usage(state, `Usage: /${kind} volume [gain]`);
  clearPrompt(state);
  return kind === "mic"
    ? { type: "mic_volume", volume }
    : { type: "speaker_volume", volume };
}

const commands: SlashCommand[] = [
  {
    name: "/help",
    description: "Show available commands",
    handler: (_text, state) => {
      const lines = commands
        .filter((command) => command.name !== "/exit")
        .map((command) => `${command.name}  ${command.description}`);
      setNotice(state, lines.join("\n"), "muted");
      clearPrompt(state);
      return { type: "handled" };
    },
  },
  {
    name: "/quit",
    description: "Exit record",
    handler: () => ({ type: "quit" }),
  },
  {
    name: "/exit",
    description: "Exit record",
    handler: () => ({ type: "quit" }),
  },
  {
    name: "/login",
    description: "Log in to Discord, WhatsApp or Instagram",
    handler: (text, state) => {
      const match = text.match(/^\/login\s+(.+)$/);
      if (!match) return usage(state, "Usage: /login <token|username> | /login whatsapp | /login instagram");
      const credential = match[1].trim();
      if (!credential) return usage(state, "Usage: /login <token|username> | /login whatsapp | /login instagram");
      clearPrompt(state);
      if (credential.toLowerCase() === "whatsapp") return providerIsOff(state, "whatsapp") ?? { type: "login_whatsapp" };
      if (/^instagram(?:\s|$)/i.test(credential)) {
        const off = providerIsOff(state, "instagram");
        if (off) return off;
        const input = credential.slice("instagram".length).trim();
        if (!input) return usage(state, INSTAGRAM_LOGIN_HELP);
        if (/^browser(?:\s|$)/i.test(input)) {
          const parts = input.split(/\s+/);
          if (parts.length > 2 || (parts[1] && !/^\d+$/.test(parts[1]))) {
            return usage(state, "Usage: /login instagram browser [numeric tab ID]");
          }
          return { type: "login_instagram", login: { source: "browser", ...(parts[1] ? { tabId: parts[1] } : {}) } };
        }
        // Preserve the old explicit-tab shortcut, but never import implicitly.
        if (/^\d+$/.test(input)) return { type: "login_instagram", login: { source: "browser", tabId: input } };
        return { type: "login_instagram", login: { source: "cookies", credential: input } };
      }
      const explicitDiscord = credential.match(/^discord\s+(.+)$/i)?.[1]?.trim();
      if (/^discord(?:\s|$)/i.test(credential)) {
        if (!explicitDiscord) return usage(state, "Usage: /login discord <token|username>");
        return { type: "login", credential: explicitDiscord };
      }
      return { type: "login", credential };
    },
  },
  {
    name: "/logout",
    description: "Log out of Discord, WhatsApp or Instagram",
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 2 && parts[1]?.toLowerCase() === "instagram") {
        clearPrompt(state);
        return { type: "logout_instagram" };
      }
      if (parts.length === 2 && parts[1]?.toLowerCase() === "whatsapp") {
        clearPrompt(state);
        return { type: "logout_whatsapp" };
      }
      if (parts.length !== 1) return usage(state, "Usage: /logout [whatsapp|instagram]");
      clearPrompt(state);
      return { type: "logout" };
    },
    args: LOGOUT_PROVIDER_ARGS,
  },
  {
    name: "/dm",
    description: "Start or open an Instagram chat: /dm <username>",
    handler: (text, state) => {
      const username = text.slice("/dm".length).trim().replace(/^@/, "");
      const off = providerIsOff(state, "instagram");
      if (off) return off;
      if (!/^[A-Za-z0-9._]{1,30}$/.test(username)) return usage(state, "Usage: /dm <instagram username>");
      clearPrompt(state);
      return { type: "instagram_dm", username };
    },
  },
  {
    name: "/accept",
    description: "Accept the open Instagram message request",
    handler: (text, state) => {
      const off = providerIsOff(state, "instagram");
      if (off) return off;
      if (text.trim() !== "/accept") return usage(state, "Usage: /accept (in an Instagram message request)");
      clearPrompt(state);
      return { type: "instagram_accept" };
    },
  },
  {
    name: "/refresh",
    description: "Reload servers, channels, and messages",
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length !== 1) return usage(state, "Usage: /refresh");
      clearPrompt(state);
      return { type: "refresh" };
    },
  },
  {
    name: "/react",
    description: "React to the selected message with an emoji",
    handler: (text, state) => {
      const emoji = text.slice("/react".length).trim();
      if (!emoji) return usage(state, "Usage: /react <emoji> (type :name then Tab)");
      return { type: "reaction", emoji, remove: false };
    },
  },
  {
    name: "/quickreact",
    description: "Show/set the double-Space reaction emoji",
    handler: (text, state) => {
      const input = text.slice("/quickreact".length).trim();
      if (!input) {
        setNotice(state, `Double-Space reaction: ${state.quickReactionEmoji}. Change with /quickreact <emoji>.`, "muted");
        clearPrompt(state);
        return { type: "handled" };
      }
      const emoji = parseReactionEmoji(input);
      if (!emoji || emoji.id) return usage(state, "Usage: /quickreact <standard emoji> (e.g. /quickreact :heart:)");
      try {
        saveConfig({ quickReactionEmoji: emoji.name });
        state.quickReactionEmoji = emoji.name;
        clearPrompt(state);
        setNotice(state, `Double-Space reaction set to ${emoji.name}.`, "success");
      } catch (error) {
        setNotice(state, `Could not save quick reaction: ${(error as Error).message}`, "error");
      }
      return { type: "handled" };
    },
  },
  {
    name: "/unreact",
    description: "Remove your emoji reaction from the selected message",
    handler: (text) => ({ type: "reaction", emoji: text.slice("/unreact".length).trim(), remove: true }),
  },
  {
    name: "/pinned",
    description: "Show only pinned messages in the current channel",
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length !== 1) {
        setNotice(state, "Usage: /pinned", "warning", { statusLine: false });
        clearPrompt(state);
        return { type: "handled" };
      }
      clearPrompt(state);
      return { type: "pinned" };
    },
  },
  {
    name: "/thread",
    description: "Create a thread, anchored to the active reply when present",
    handler: (text, state) => {
      const match = text.match(/^\/thread(?:\s+([\s\S]+))?$/);
      const name = match?.[1]?.trim() ?? "";
      const length = Array.from(name).length;
      if (length < 1 || length > 100) {
        setNotice(state, "Usage: /thread <name> (1-100 characters)", "warning", { statusLine: false });
        clearPrompt(state);
        return { type: "handled" };
      }
      clearPrompt(state);
      return { type: "create_thread", name };
    },
  },
  {
    name: "/upload",
    description: "Upload a local file to the current channel",
    handler: (text, state) => {
      const match = text.match(/^\/upload(?:\s+([\s\S]+))?$/);
      const path = match?.[1]?.trim() ?? "";
      if (!path) {
        setNotice(state, "Usage: /upload <file-path>", "warning", { statusLine: false });
        clearPrompt(state);
        return { type: "handled" };
      }
      clearPrompt(state);
      return { type: "upload", path };
    },
  },
  {
    name: "/call",
    description: "Start a voice call in the current DM or selected voice channel",
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length !== 1) return usage(state, "Usage: /call");
      clearPrompt(state);
      return { type: "call" };
    },
  },
  {
    name: "/stream",
    description: "Toggle first-monitor screen sharing in the current call",
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length !== 1) return usage(state, "Usage: /stream");
      clearPrompt(state);
      return { type: "stream" };
    },
  },
  {
    name: "/watch",
    description: "Watch another user's stream in the current call",
    handler: (text, state) => {
      const match = text.match(/^\/watch(?:\s+(\S+))?\s*$/);
      if (!match) return usage(state, "Usage: /watch [user_id|@mention|stream_key]");
      const rawTarget = match[1]?.trim() ?? null;
      const mention = rawTarget?.match(/^<@!?(\d+)>$/);
      clearPrompt(state);
      return { type: "watch", target: mention?.[1] ?? rawTarget };
    },
  },
  {
    name: "/hangup",
    description: "Leave the current voice call",
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length !== 1) return usage(state, "Usage: /hangup");
      clearPrompt(state);
      return { type: "hangup" };
    },
  },
  {
    name: "/mute",
    description: "Toggle or set voice call microphone mute",
    args: VOICE_TOGGLE_ARGS,
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length > 2) return usage(state, "Usage: /mute [on|off]");
      const parsed = parseOnOff(parts[1]);
      if (parts[1] !== undefined && parsed === null) return usage(state, "Usage: /mute [on|off]");
      clearPrompt(state);
      return { type: "mute", muted: parsed };
    },
  },
  {
    name: "/deafen",
    description: "Toggle or set voice call speaker deafen",
    args: VOICE_TOGGLE_ARGS,
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length > 2) return usage(state, "Usage: /deafen [on|off]");
      const parsed = parseOnOff(parts[1]);
      if (parts[1] !== undefined && parsed === null) return usage(state, "Usage: /deafen [on|off]");
      clearPrompt(state);
      return { type: "deafen", deafened: parsed };
    },
  },
  {
    name: "/mic",
    description: "Set/show local microphone gain",
    args: VOLUME_SUBCOMMAND_ARGS,
    getArgs: () => ({
      "/mic": VOLUME_SUBCOMMAND_ARGS,
    }),
    handler: (text, state) => handleLocalVolumeCommand(text, state, "mic"),
  },
  {
    name: "/speaker",
    description: "Set/show local speaker/app gain",
    args: VOLUME_SUBCOMMAND_ARGS,
    getArgs: () => ({
      "/speaker": VOLUME_SUBCOMMAND_ARGS,
    }),
    handler: (text, state) => handleLocalVolumeCommand(text, state, "speaker"),
  },
  {
    name: "/noise-suppression",
    description: "Set/show local microphone noise suppression",
    args: NOISE_SUPPRESSION_ARGS,
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 1) {
        setNotice(state, `Noise suppression: ${state.noiseSuppression}`, "muted", { statusLine: true, chat: false });
        clearPrompt(state);
        return { type: "handled" };
      }
      if (parts.length !== 2) return usage(state, "Usage: /noise-suppression [off|simple]");
      const mode = parseNoiseSuppressionMode(parts[1]);
      if (!mode) return usage(state, "Usage: /noise-suppression [off|simple]");
      clearPrompt(state);
      return { type: "noise_suppression", mode };
    },
  },
  {
    name: "/status",
    description: "Set/show your Discord status",
    args: STATUS_ARGS,
    handler: (text, state) => {
      const trimmed = text.trim();
      const parts = trimmed.split(/\s+/).filter(Boolean);
      if (parts.length === 1) {
        setNotice(state, `Presence: ${state.auth.presenceStatus ?? "unknown"}`, "muted", { statusLine: false });
        clearPrompt(state);
        return { type: "handled" };
      }

      const quoteMatch = trimmed.match(/^\/status\s+quote(?:\s+([\s\S]+))?$/i);
      if (quoteMatch) {
        const quote = quoteMatch[1]?.trim();
        if (!quote) {
          pushTimelineSystemMessage(state.timeline, `Status quote: ${state.auth.customStatus?.text || "none"}`);
          clearPrompt(state);
          return { type: "handled" };
        }
        const normalizedQuote = quote.toLowerCase();
        if (normalizedQuote === "clear") {
          clearPrompt(state);
          return { type: "status_quote", text: null };
        }
        if (Array.from(quote).length > DISCORD_CUSTOM_STATUS_MAX_LENGTH) {
          setNotice(state, `Status quotes can be at most ${DISCORD_CUSTOM_STATUS_MAX_LENGTH} characters.`, "warning", { statusLine: false });
          clearPrompt(state);
          return { type: "handled" };
        }
        clearPrompt(state);
        return { type: "status_quote", text: quote };
      }

      const statusUsage = `Usage: /status [${DISCORD_PRESENCE_STATUSES.join("|")}] | /status quote <text|clear>`;
      if (parts.length !== 2) return usage(state, statusUsage);
      const status = parsePresenceStatus(parts[1]?.toLowerCase());
      if (!status) return usage(state, statusUsage);
      clearPrompt(state);
      return { type: "status", status };
    },
  },
  {
    name: "/channels",
    description: "Configure channel display options",
    args: CHANNELS_ARGS,
    getArgs: () => ({
      "/channels": CHANNELS_ARGS,
      "/channels show-hidden": SHOW_HIDDEN_ARGS,
    }),
    handler: handleChannelsCommand,
  },
  {
    name: "/images",
    description: "Set whether image attachments expand automatically",
    args: IMAGE_MODE_ARGS,
    handler: handleImagesCommand,
  },
  {
    name: "/folders",
    description: "Set how sidebar folders open (saved)",
    args: FOLDER_VIEW_ARGS,
    handler: handleFoldersCommand,
  },
  {
    name: "/dms",
    description: "Set how many recent DMs the sidebar lists (saved)",
    args: RECENT_CHATS_ARGS,
    handler: handleRecentChatsCommand,
  },
  {
    name: "/whatsapp",
    description: "Turn WhatsApp on or off (saved)",
    args: PROVIDER_ARGS,
    handler: (text, state) => handleProviderCommand("whatsapp", text, state),
  },
  {
    name: "/instagram",
    description: "Turn Instagram on or off (saved)",
    args: PROVIDER_ARGS,
    handler: (text, state) => handleProviderCommand("instagram", text, state),
  },
  {
    name: "/arrows",
    description: "Show or hide the sidebar's ▸/▾ arrows (saved)",
    args: ARROW_MODE_ARGS,
    handler: handleArrowsCommand,
  },
  {
    name: "/theme",
    description: "Set/show the active theme",
    args: THEME_NAMES.map((name) => ({ name, desc: `${name} theme` })),
    handler: (text, state) => {
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 1) {
        setNotice(state, `Theme: ${theme.name}`, "muted", { statusLine: true, chat: false });
        clearPrompt(state);
        return { type: "handled" };
      }
      if (parts.length !== 2) return usage(state, `Usage: /theme [${THEME_NAMES.join("|")}]`);
      const name = parts[1] as ThemeName;
      if (!THEME_NAMES.includes(name)) {
        return usage(state, `Unknown theme: ${parts[1]}. Available: ${THEME_NAMES.join(", ")}`);
      }
      const persistError = setTheme(name);
      clearPrompt(state);
      if (persistError) {
        setNotice(state, `Theme set to ${name}, but saving failed: ${persistError}`, "warning");
      } else {
        setNotice(state, `Theme set to ${name}.`, "success");
      }
      return { type: "theme_changed" };
    },
  },
];

export function tryCommand(text: string, state: AppState): CommandResult | null {
  if (!text.startsWith("/")) return null;

  const name = text.split(/\s+/)[0];
  const command = commands.find((candidate) => candidate.name === name);
  if (!command) return null;

  return command.handler(text, state);
}

/** Commands Enter never reaches through a shorthand: they quit, hang up, or touch logins. */
const EXACT_COMMANDS = new Set(["/quit", "/login", "/logout", "/hangup"]);

export const COMMAND_LIST: CompletionItem[] = commands
  .filter((command) => command.name !== "/exit")
  .map((command) => ({
    name: command.name,
    desc: command.description,
    ...(EXACT_COMMANDS.has(command.name) ? { exact: true } : {}),
  }));

/** The commands to complete: those of a turned-off service are left out. */
export function availableCommands(state: AppState): CompletionItem[] {
  return isProviderOn(state, "instagram")
    ? COMMAND_LIST
    : COMMAND_LIST.filter((command) => command.name !== "/dm" && command.name !== "/accept");
}

export function getCommandArgs(state: AppState): Record<string, CompletionItem[]> {
  const providerIsOn = (item: CompletionItem): boolean => (
    (item.name !== "whatsapp" && item.name !== "instagram") || isProviderOn(state, item.name)
  );
  const registry: Record<string, CompletionItem[]> = {};
  for (const command of commands) {
    if (command.name !== "/login" && command.args && command.args.length > 0) {
      registry[command.name] = command.args;
    }
    if (command.getArgs) {
      Object.assign(registry, command.getArgs(state));
    }
  }

  const savedLoginArgs = Object.keys(state.auth.savedLogins)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, desc: "saved login", exact: true }));
  registry["/login"] = [
    ...LOGIN_PROVIDER_ARGS.filter(providerIsOn),
    ...savedLoginArgs.filter((item) => !LOGIN_PROVIDER_ARGS.some((provider) => provider.name === item.name.toLowerCase())),
  ];
  registry["/logout"] = LOGOUT_PROVIDER_ARGS.filter(providerIsOn);

  return registry;
}
