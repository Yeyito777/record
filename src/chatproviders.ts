import { DIRECT_MESSAGES_GUILD_ID, type DiscordChannel, type DiscordGuild } from "./discord";

/** Synthetic top-level sidebar root owned by the WhatsApp provider. */
export const WHATSAPP_GUILD_ID = "@me::whatsapp";
export const WHATSAPP_GUILD_NAME = "WhatsApp";
export const WHATSAPP_CHANNEL_ID_PREFIX = "wa:";
export const INSTAGRAM_GUILD_ID = "@me::instagram";
export function instagramGuild(): DiscordGuild {
  return { id: INSTAGRAM_GUILD_ID, name: "Instagram", icon: null };
}
/** `ig:<thread fbid>`, or `ig:u<user pk>` for a "/dm" chat that doesn't exist on Instagram yet. */
export function instagramChannelId(threadId: string): string {
  if (!/^u?\d+$/.test(threadId)) throw new Error("Invalid Instagram thread ID");
  return `ig:${threadId}`;
}
export function isInstagramChannelId(channelId: string | null | undefined): boolean {
  return Boolean(channelId && /^ig:u?\d+$/.test(channelId));
}
export function instagramThreadIdFromChannelId(channelId: string): string | null {
  return isInstagramChannelId(channelId) ? channelId.slice(3) : null;
}
export function isInstagramChannel(channel: Pick<DiscordChannel, "id" | "guildId"> | null | undefined): boolean {
  return channel?.guildId === INSTAGRAM_GUILD_ID || isInstagramChannelId(channel?.id);
}
export function isExternalChannelId(channelId: string | null | undefined): boolean {
  return isWhatsAppChannelId(channelId) || isInstagramChannelId(channelId);
}
export function isExternalChannel(channel: Pick<DiscordChannel, "id" | "guildId"> | null | undefined): boolean {
  return isWhatsAppChannel(channel) || isInstagramChannel(channel);
}

export function whatsappSidebarLayoutScope(accountId: string, phoneId?: string | null): string {
  const jid = phoneId || accountId;
  const at = jid.lastIndexOf("@");
  const stableJid = at > 0
    ? `${jid.slice(0, at).split(":")[0]}${jid.slice(at)}`
    : jid.split(":")[0] || jid;
  return `whatsapp:${stableJid}`;
}

export function whatsappGuild(): DiscordGuild {
  return { id: WHATSAPP_GUILD_ID, name: WHATSAPP_GUILD_NAME, icon: null };
}

export function isFixedTopLevelGuildId(guildId: string | null | undefined): boolean {
  return guildId === DIRECT_MESSAGES_GUILD_ID || guildId === WHATSAPP_GUILD_ID || guildId === INSTAGRAM_GUILD_ID;
}

export function isWhatsAppChannelId(channelId: string | null | undefined): boolean {
  return Boolean(channelId?.startsWith(WHATSAPP_CHANNEL_ID_PREFIX));
}

export function isWhatsAppChannel(channel: Pick<DiscordChannel, "id" | "guildId"> | null | undefined): boolean {
  return channel?.guildId === WHATSAPP_GUILD_ID || isWhatsAppChannelId(channel?.id);
}

export function whatsappChannelId(jid: string): string {
  return `${WHATSAPP_CHANNEL_ID_PREFIX}${Buffer.from(jid, "utf8").toString("base64url")}`;
}

export function whatsappJidFromChannelId(channelId: string): string | null {
  if (!isWhatsAppChannelId(channelId)) return null;
  try {
    const jid = Buffer.from(channelId.slice(WHATSAPP_CHANNEL_ID_PREFIX.length), "base64url").toString("utf8");
    return jid.includes("@") ? jid : null;
  } catch {
    return null;
  }
}

/** Chat services besides Discord, each of which can be turned off. */
export type ChatProvider = "whatsapp" | "instagram";

export const CHAT_PROVIDER_NAMES: Record<ChatProvider, string> = { whatsapp: "WhatsApp", instagram: "Instagram" };

const CHAT_PROVIDER_ROOTS: Record<ChatProvider, string> = { whatsapp: WHATSAPP_GUILD_ID, instagram: INSTAGRAM_GUILD_ID };

/** The sidebar roots of the services the settings turn off. */
export function turnedOffRootIds(providers: { whatsapp?: unknown; instagram?: unknown } | null | undefined): string[] {
  return (Object.keys(CHAT_PROVIDER_ROOTS) as ChatProvider[])
    .filter((provider) => providers?.[provider] === false)
    .map((provider) => CHAT_PROVIDER_ROOTS[provider]);
}

export function isProviderOn(state: { sidebar: { hiddenRootIds: ReadonlySet<string> } }, provider: ChatProvider): boolean {
  return !state.sidebar.hiddenRootIds.has(CHAT_PROVIDER_ROOTS[provider]);
}

export function hiddenRootIdsWith(hiddenRootIds: ReadonlySet<string>, provider: ChatProvider, on: boolean): Set<string> {
  const next = new Set(hiddenRootIds);
  if (on) next.delete(CHAT_PROVIDER_ROOTS[provider]);
  else next.add(CHAT_PROVIDER_ROOTS[provider]);
  return next;
}
