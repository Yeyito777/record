import { existsSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";

import { WHATSAPP_GUILD_ID, instagramGuild, whatsappChannelId, whatsappGuild, whatsappJidFromChannelId, whatsappSidebarLayoutScope } from "../chatproviders";
import { clearChannelList, setActiveChannelEntry, setChannelList } from "../channels";
import { loadCachedSidebarChannelLayout, saveCachedSidebarChannelLayout } from "../datacache";
import { DIRECT_MESSAGES_GUILD_ID, DIRECT_MESSAGES_GUILD_NAME, type DiscordMessage, type DiscordMessageAttachment } from "../discord";
import { cachedAttachmentIsComplete, cachedAttachmentPath, pruneAttachmentCache, refreshCachedAttachment, type AttachmentOpenResult } from "../openable";
import {
  clearChannelNotifications,
  setChannelNotificationCount,
} from "../notifications";
import { applySidebarChannelLayoutForGuild, setSidebarCachedChannels, setSidebarGuilds, sidebarCachedGuilds, sidebarChannelLayoutForGuild } from "../sidebar";
import type { AppState } from "../state";
import { setNotice } from "../state";
import { clearTimeline, appendTimelineMessage, replaceTimelineMessage, setTimelineMessages, isTimelineNearBottom } from "../timeline";
import { clearPrompt } from "../promptstate";
import { debugLog } from "../debuglog";
import {
  beginWhatsAppLoginUi,
  applyWhatsAppReactions,
  canonicalWhatsAppJid,
  compareWhatsAppMessages,
  MAX_WHATSAPP_MESSAGES_PER_CHAT,
  mergeWhatsAppMessage,
  isVisibleWhatsAppMessage,
  registerWhatsAppLidMapping,
  resetWhatsAppUiState,
  upsertWhatsAppChats,
  upsertWhatsAppContacts,
  upsertWhatsAppMessages,
  whatsAppAttachmentMessage,
  updateWhatsAppChats,
  whatsAppChannels,
  whatsAppDisplayName,
  whatsAppMessageToTimeline,
} from "./integration";
import { isWhatsAppChatMuted, WHATSAPP_MUTE_FOREVER_END_MS } from "./mute";
import { setLoginModalPhase } from "./loginmodal";
import { getRecordWhatsAppPaths } from "./paths";
import { sanitizeTerminalLabel } from "./sanitize";
import { createNodeWhatsAppBackendClient } from "./nodeclient";
import {
  loadWhatsAppOutgoingSends, removeWhatsAppOutgoingSend, sameWhatsAppAccount,
  saveWhatsAppOutgoingSend, type WhatsAppOutgoingSend,
} from "./outbox";
import {
  hydrateWhatsAppUiState,
  loadWhatsAppCache,
  removeWhatsAppCache,
  saveWhatsAppCache,
  snapshotWhatsAppUiState,
} from "./cache";
import type {
  WhatsAppBackendEventListener,
  WhatsAppBackendEventMap,
  WhatsAppBackendEventName,
  WhatsAppConnectionState,
  WhatsAppLoginResult,
  WhatsAppMessage,
  WhatsAppMessageKey,
  WhatsAppReactionEvent,
} from "./types";
import type { WhatsAppImageUpload } from "./worker-protocol";

export interface WhatsAppBackendHandle {
  readonly state: WhatsAppConnectionState;
  readonly isConnected: boolean;
  startLogin(): Promise<WhatsAppLoginResult>;
  cancelLogin(): boolean;
  logout(): Promise<void>;
  shutdown(): Promise<void>;
  sendText(
    chatId: string,
    text: string,
    quoted?: import("./types").WhatsAppMessage,
    ephemeralExpirationSeconds?: number,
    messageId?: string,
  ): Promise<import("./types").WhatsAppMessage>;
  sendImages(
    chatId: string,
    images: WhatsAppImageUpload[],
    caption: string,
    quoted?: import("./types").WhatsAppMessage,
    ephemeralExpirationSeconds?: number,
    messageIds?: string[],
  ): Promise<import("./types").WhatsAppMessage[]>;
  markRead(keys: import("./types").WhatsAppMessageKey[]): Promise<void>;
  sendReaction(key: WhatsAppMessageKey, emoji: string): Promise<WhatsAppReactionEvent>;
  fetchHistory(
    count: number,
    oldestKey: import("./types").WhatsAppMessageKey,
    oldestTimestampMs: number,
  ): Promise<string>;
  downloadMedia(
    message: import("./types").WhatsAppMessage,
    destinationPath: string,
    recoveryAnchor?: import("./types").WhatsAppMediaRecoveryAnchor,
  ): Promise<import("./worker-protocol").WhatsAppDownloadMediaResult>;
  setChatMuted(chatId: string, muted: boolean): Promise<import("./worker-protocol").WhatsAppSetChatMutedResult>;
  /** Preview picture URL for a chat, null when it has none (sidebar icons). */
  profilePictureUrl?(jid: string): Promise<string | null>;
  on<K extends WhatsAppBackendEventName>(event: K, listener: WhatsAppBackendEventListener<K>): () => void;
}

/** Offline demo mode installs its fake WhatsApp here; null is the real Node worker. */
let defaultBackendFactory: (() => WhatsAppBackendHandle) | null = null;

export function setDefaultWhatsAppBackendFactory(factory: (() => WhatsAppBackendHandle) | null): void {
  defaultBackendFactory = factory;
}

export interface WhatsAppControllerOptions {
  /** false while WhatsApp is turned off in the settings (default true). */
  enabled?: boolean;
  backendFactory?: () => WhatsAppBackendHandle;
  authDirectory?: string;
  cacheFile?: string;
  cacheSaveDelayMs?: number;
  successModalDelayMs?: number;
  historyPageDelayMs?: number;
  historyRequestTimeoutMs?: number;
  recentHistoryIntervalMs?: number;
  sendShutdownTimeoutMs?: number;
  loadCache?: typeof loadWhatsAppCache;
  newerFooterGraceMs?: number;
  resyncAfterOfflineMs?: number;
  /** Tests of footer mechanics: replace the behind-evidence check. */
  chatIsBehind?: (jid: string) => boolean;
}

const DEFAULT_SUCCESS_MODAL_DELAY_MS = 900;
const DEFAULT_CACHE_SAVE_DELAY_MS = 1_000;
/** Steady traffic keeps re-arming the debounce; still save at least this often. */
const CACHE_SAVE_MAX_WAIT_MS = 10_000;
const DEFAULT_HISTORY_PAGE_DELAY_MS = 250;
const DEFAULT_HISTORY_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_RECENT_HISTORY_INTERVAL_MS = 60_000;
const DEFAULT_SEND_SHUTDOWN_TIMEOUT_MS = 2_000;
const HISTORY_GAP_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1_000;
/** Quick recent-window answers never flash the "Loading newer messages…" footer. */
const DEFAULT_NEWER_FOOTER_GRACE_MS = 400;
/** Offline (sleep, network loss) at least this long may have missed live messages. */
const DEFAULT_RESYNC_AFTER_OFFLINE_MS = 60_000;
/**
 * Chat metadata times are when the phone received the last message; message
 * times are the sender's, in whole seconds. Smaller differences are noise.
 */
const CHAT_BEHIND_TOLERANCE_MS = 10_000;
/** Recent-window pages, including those repairing a hole behind it: one cache's worth. */
const RECENT_REPAIR_MAX_PAGES = Math.ceil(MAX_WHATSAPP_MESSAGES_PER_CHAT / 50);

/** An on-demand page, with what Record knew when it arrived. */
interface HistoryPage {
  messages: readonly WhatsAppMessage[];
  /** Messages the phone sent, including ones Record cannot show. */
  sent: number;
  oldest: WhatsAppMessage | null;
  /** Record lacked the page's oldest message: a hole may remain behind it. */
  oldestIsNew: boolean;
}

interface PendingHistoryRequest {
  recent: boolean;
  silent: boolean;
  /** 0 for the newest recent window, n for the nth page repairing a hole behind it. */
  repairPage: number;
  count: number;
  /** Recent only: backward paging asked for meanwhile starts once this completes. */
  thenOlder: boolean;
  startedAtMs: number;
  anchorId: string;
  requestId: string | null;
  receivedPages: Map<string, HistoryPage>;
  timeout: ReturnType<typeof setTimeout>;
}

type CompletedHistoryRequest =
  | { kind: "older"; chatId: string; anchorAdvanced: boolean }
  | {
    kind: "recent"; chatId: string; silent: boolean; repairPage: number; thenOlder: boolean;
    continueFrom: WhatsAppMessage | null;
  };

function historyRequestKind(pending: Pick<PendingHistoryRequest, "recent" | "repairPage">): string {
  return pending.recent ? (pending.repairPage > 0 ? "repair" : "recent") : "older";
}

interface PendingReactionRequest {
  optimistic: WhatsAppReactionEvent;
  failed: boolean;
  settled: boolean;
  previous?: PendingReactionRequest;
  rollback: WhatsAppReactionEvent;
}

function safeErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error || "Unknown error");
  return sanitizeTerminalLabel(text).slice(0, 240);
}

function ensureWhatsAppRoot(state: AppState): void {
  setSidebarGuilds(state.sidebar, [
    { id: DIRECT_MESSAGES_GUILD_ID, name: DIRECT_MESSAGES_GUILD_NAME, icon: null },
    whatsappGuild(),
    instagramGuild(),
    ...sidebarCachedGuilds(state.sidebar),
  ]);
}

export class WhatsAppController {
  private backend: WhatsAppBackendHandle;
  private readonly backendFactory: () => WhatsAppBackendHandle;
  private readonly authDirectory: string;
  private readonly cacheFile: string;
  private readonly outboxDirectory: string;
  private readonly cacheReady: Promise<void>;
  private readonly loadCache: typeof loadWhatsAppCache;
  private readonly cacheSaveDelayMs: number;
  private readonly successModalDelayMs: number;
  private readonly historyPageDelayMs: number;
  private readonly historyRequestTimeoutMs: number;
  private readonly recentHistoryIntervalMs: number;
  private readonly sendShutdownTimeoutMs: number;
  private recentHistoryTimer: ReturnType<typeof setInterval> | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private successModalTimer: ReturnType<typeof setTimeout> | null = null;
  private loginStartedWithSavedAuth = false;
  private backendResetGeneration = 0;
  private backendResetPromise: Promise<void> | null = null;
  private cacheSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private cacheWrites: Promise<void> = Promise.resolve();
  private readonly newerFooterGraceMs: number;
  private readonly resyncAfterOfflineMs: number;
  private readonly chatIsBehindOverride: ((jid: string) => boolean) | null;
  private newerFooterTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the connection last dropped after being up; null while connected. */
  private disconnectedAtMs: number | null = null;
  /** A reconnect after a long offline spell: chats not rechecked since may be behind. */
  private resyncSuspectSinceMs: number | null = null;
  /** Last completed recent recheck per chat, and the chat's last-message time it confirmed. */
  private readonly recentRecheckByChatId = new Map<string, { atMs: number; lastMessageAtMs: number }>();
  private firstUnsavedChangeAt: number | null = null;
  private cacheEnabled = true;
  private shuttingDown = false;
  private restoreScheduled = false;
  private historyRequestGeneration = 0;
  private readonly pendingHistoryByChatId = new Map<string, PendingHistoryRequest>();
  private readonly queuedHistoryByChatId = new Map<string, ReturnType<typeof setTimeout>>();
  // Remember successful terminal pages across navigation and reconnects. A
  // changed gap/oldest anchor still allows genuinely new backfill work.
  private readonly exhaustedHistoryAnchorByChatId = new Map<string, string>();
  /** Recent-window anchors that timed out (e.g. corrupted timestamp); try an earlier anchor next. */
  private readonly timedOutRecentAnchorsByChatId = new Map<string, Set<string>>();
  private visibleChatId: string | null = null;
  private readonly visibleMessages = new Map<string, WhatsAppMessage>();
  private cacheLoading = true;
  private muteRequestSequence = 0;
  private readonly muteRequestIdByChatId = new Map<string, number>();
  private loadedSidebarLayoutScope: string | null = null;
  // Local sends are not server history. Keep them independently of the visible
  // timeline so backfills, reactions and navigation cannot discard them.
  private readonly localMessages = new Map<string, DiscordMessage>();
  private lastOutgoingOrderMs = 0;
  private readonly outgoing = new Map<string, WhatsAppOutgoingSend>();
  // Completed entries remain durable until the history cache has reached disk.
  private readonly outboxEntries = new Map<string, WhatsAppOutgoingSend>();
  private readonly pendingSends = new Set<Promise<void>>();
  private shutdownPromise: Promise<void> | null = null;
  // Include removals so a late history snapshot cannot resurrect a reaction.
  private readonly liveReactions = new Map<string, WhatsAppReactionEvent>();
  private readonly reactionRequests = new Map<string, PendingReactionRequest>();

  constructor(
    private readonly state: AppState,
    private readonly scheduleRender: () => void,
    options: WhatsAppControllerOptions = {},
  ) {
    this.authDirectory = options.authDirectory ?? getRecordWhatsAppPaths().authDirectory;
    this.cacheFile = options.cacheFile ?? join(dirname(this.authDirectory), "cache.json");
    this.outboxDirectory = join(dirname(this.cacheFile), "outbox");
    this.loadCache = options.loadCache ?? loadWhatsAppCache;
    this.cacheSaveDelayMs = options.cacheSaveDelayMs ?? DEFAULT_CACHE_SAVE_DELAY_MS;
    this.successModalDelayMs = options.successModalDelayMs ?? DEFAULT_SUCCESS_MODAL_DELAY_MS;
    this.historyPageDelayMs = options.historyPageDelayMs ?? DEFAULT_HISTORY_PAGE_DELAY_MS;
    this.historyRequestTimeoutMs = options.historyRequestTimeoutMs ?? DEFAULT_HISTORY_REQUEST_TIMEOUT_MS;
    this.recentHistoryIntervalMs = options.recentHistoryIntervalMs ?? DEFAULT_RECENT_HISTORY_INTERVAL_MS;
    this.sendShutdownTimeoutMs = options.sendShutdownTimeoutMs ?? DEFAULT_SEND_SHUTDOWN_TIMEOUT_MS;
    this.newerFooterGraceMs = options.newerFooterGraceMs ?? DEFAULT_NEWER_FOOTER_GRACE_MS;
    this.resyncAfterOfflineMs = options.resyncAfterOfflineMs ?? DEFAULT_RESYNC_AFTER_OFFLINE_MS;
    this.chatIsBehindOverride = options.chatIsBehind ?? null;
    this.backendFactory = options.backendFactory ?? defaultBackendFactory
      ?? (() => createNodeWhatsAppBackendClient({ authDirectory: this.authDirectory }));
    this.backend = this.backendFactory();
    this.bindBackend();
    if (options.enabled === false) {
      // Turned off: no worker starts, and no chats are read from disk.
      this.cacheEnabled = false;
      this.cacheLoading = false;
      this.cacheReady = Promise.resolve();
      return;
    }
    ensureWhatsAppRoot(this.state);
    this.updateLoadingState();
    this.cacheReady = this.loadCachedState();
  }

  get isConnected(): boolean {
    return this.backend.isConnected;
  }

  /**
   * One normal profile-picture query through the logged-in session. Never
   * queued while disconnected: the sidebar retries later, after backing off.
   */
  async profilePictureUrl(jid: string): Promise<string | null> {
    if (!this.backend.isConnected || this.backendResetPromise || this.shuttingDown || !this.backend.profilePictureUrl) {
      throw new Error("WhatsApp is not connected.");
    }
    return await this.backend.profilePictureUrl(jid);
  }

  get hasStoredAuth(): boolean {
    return existsSync(join(this.authDirectory, "creds.json"));
  }

  restoreSavedSession(): void {
    if (!this.hasStoredAuth || this.backend.isConnected || this.restoreScheduled || this.shuttingDown || !this.cacheEnabled) return;
    this.restoreScheduled = true;
    void this.cacheReady.then(() => {
      this.restoreScheduled = false;
      if (!this.hasStoredAuth || this.backend.isConnected || this.shuttingDown || !this.cacheEnabled) return;
      this.loginStartedWithSavedAuth = true;
      void this.backend.startLogin().catch((error) => this.handleStartFailure(error, false));
    });
  }

  /** Open a persisted chat only after its disk cache has been hydrated. */
  async restoreCachedChannel(channelId: string): Promise<boolean> {
    await this.cacheReady;
    return this.openChannel(channelId);
  }

  login(): void {
    clearPrompt(this.state);
    const mustReset = this.backend.state.status === "logged-out"
      || this.backend.state.status === "connection-replaced"
      || this.backend.state.status === "stopped";

    const requestId = beginWhatsAppLoginUi(this.state.whatsapp);
    this.loginStartedWithSavedAuth = mustReset ? false : this.hasStoredAuth;
    this.scheduleRender();
    const start = () => {
      if (requestId !== this.state.whatsapp.loginRequestId) return;
      void this.backend.startLogin().then((result) => {
        if (requestId !== this.state.whatsapp.loginRequestId) return;
        this.handleLoginResult(result);
      }).catch((error) => {
        if (requestId !== this.state.whatsapp.loginRequestId) return;
        this.handleStartFailure(error, true);
      });
    };
    const backendReady = mustReset ? this.recreateBackend(true) : this.backendResetPromise;
    const ready = backendReady ? Promise.all([this.cacheReady, backendReady]) : this.cacheReady;
    void ready.then(start).catch((error) => this.handleStartFailure(error, true));
  }

  cancelLogin(): void {
    this.state.whatsapp.loginRequestId += 1;
    this.backend.cancelLogin();
    this.state.whatsapp.loginModal = null;
    if (!this.loginStartedWithSavedAuth && !this.backend.isConnected) {
      void this.recreateBackend(true).finally(() => this.scheduleRender());
      return;
    }
    this.scheduleRender();
  }

  logout(): void {
    this.clearLocalMessages();
    this.clearPendingHistoryRequests();
    this.exhaustedHistoryAnchorByChatId.clear();
    this.timedOutRecentAnchorsByChatId.clear();
    this.state.whatsapp.loginRequestId += 1;
    this.state.whatsapp.loginModal = null;
    this.cacheEnabled = false;
    this.updateLoadingState();
    this.clearCacheSaveTimer();
    const resetGeneration = ++this.backendResetGeneration;
    const previous = this.backend;
    this.unbindBackend();
    const disconnect = previous.isConnected ? previous.logout() : previous.shutdown();
    const operation = Promise.allSettled([disconnect, this.cacheWrites]).then(async () => {
      if (resetGeneration !== this.backendResetGeneration) return;
      try {
        rmSync(this.authDirectory, { recursive: true, force: true });
        await removeWhatsAppCache(this.cacheFile);
        rmSync(this.outboxDirectory, { recursive: true, force: true });
        this.outboxEntries.clear();
      } catch (error) {
        setNotice(this.state, `Could not remove WhatsApp login: ${safeErrorMessage(error)}`, "warning", { statusLine: true, chat: false });
      }
      if (resetGeneration !== this.backendResetGeneration) return;
      this.clearLocalMessages();
      resetWhatsAppUiState(this.state.whatsapp);
      this.removeWhatsAppChannels();
      this.backend = this.backendFactory();
      this.bindBackend();
      this.cacheEnabled = true;
      setNotice(this.state, "WhatsApp disconnected.", "success", { statusLine: true, chat: false });
      this.scheduleRender();
    });
    this.backendResetPromise = operation;
    const finished = () => { if (this.backendResetPromise === operation) this.backendResetPromise = null; };
    void operation.then(finished, finished);
  }

  openRoot(): void {
    // Invalidate an in-flight Discord channel-list fetch before taking focus.
    this.state.channelList.requestId += 1;
    ensureWhatsAppRoot(this.state);
    const channels = whatsAppChannels(this.state.whatsapp);
    setSidebarCachedChannels(this.state.sidebar, WHATSAPP_GUILD_ID, channels);
    setChannelList(this.state.channelList, WHATSAPP_GUILD_ID, channels);
    this.state.sidebar.focusedGuildId = WHATSAPP_GUILD_ID;
    this.state.sidebar.loadingGuildId = this.backend.state.status === "connecting"
      || this.backend.state.status === "loading-auth"
      || this.backend.state.status === "reconnecting"
      ? WHATSAPP_GUILD_ID
      : null;
    if (!this.backend.isConnected && channels.length === 0
      && !this.state.sidebar.providerStatusByGuildId[WHATSAPP_GUILD_ID]) {
      setNotice(this.state, "Connect with /login whatsapp to load WhatsApp chats.", "muted", { statusLine: true, chat: false });
    }
    this.scheduleRender();
  }

  openChannel(channelId: string): boolean {
    const decodedJid = whatsappJidFromChannelId(channelId);
    if (!decodedJid) return false;
    const jid = canonicalWhatsAppJid(this.state.whatsapp, decodedJid);
    channelId = whatsappChannelId(jid);
    const channels = whatsAppChannels(this.state.whatsapp);
    const channel = channels.find((candidate) => candidate.id === channelId);
    if (!channel) return false;

    this.state.channelList.requestId += 1;
    this.state.timeline.requestId += 1;
    setSidebarCachedChannels(this.state.sidebar, WHATSAPP_GUILD_ID, channels);
    setChannelList(this.state.channelList, WHATSAPP_GUILD_ID, channels);
    setActiveChannelEntry(this.state.channelList, channel);
    this.state.sidebar.focusedGuildId = WHATSAPP_GUILD_ID;
    this.state.sidebar.activeGuildId = WHATSAPP_GUILD_ID;
    clearChannelNotifications(this.state.notifications, channelId);
    const chat = this.state.whatsapp.chatsById[jid];
    if (chat) {
      chat.unreadCount = 0;
      this.queueCacheSave();
    }
    this.refreshTimeline(channelId, false, false);
    setNotice(this.state, "", "muted");
    this.scheduleRender();

    const unreadKeys = (this.state.whatsapp.messagesByChatId[jid] ?? [])
      .filter((message) => !message.fromMe)
      .slice(-100)
      .map((message) => message.key);
    if (unreadKeys.length > 0 && this.backend.isConnected) {
      void this.backend.markRead(unreadKeys).catch(() => {});
    }
    this.reconcileHistory(jid);
    return true;
  }

  loadOlderHistory(): void {
    const jid = this.activeWhatsAppJid();
    if (jid) this.requestOlderHistory(jid);
  }

  async reactToMessage(message: DiscordMessage, emoji: string): Promise<void> {
    if (!this.backend.isConnected || this.backendResetPromise || this.shuttingDown) {
      throw new Error("WhatsApp is not connected.");
    }
    const decoded = whatsappJidFromChannelId(message.channelId);
    if (!decoded || message.localStatus || typeof emoji !== "string") {
      throw new Error("Invalid WhatsApp reaction target.");
    }
    const jid = canonicalWhatsAppJid(this.state.whatsapp, decoded);
    const target = this.state.whatsapp.messagesByChatId[jid]?.find((candidate) => candidate.id === message.id);
    if (!target || !target.key.id || !target.key.chatId
      || (target.key.chatId.endsWith("@g.us") && !target.key.participantId && !target.key.fromMe)) {
      throw new Error("WhatsApp reaction target is unavailable.");
    }
    const key = JSON.stringify([jid, target.id, "self"]);
    // Snapshot only our reaction: other participants may react while this send
    // is pending. Rollback must not replace their updated reactions.
    const previous = target.reactions?.find((reaction) => reaction.fromMe);
    const optimistic: WhatsAppReactionEvent = {
      target: { ...target.key },
      reaction: {
        senderId: previous?.senderId ?? this.state.whatsapp.account?.id ?? "whatsapp:me",
        fromMe: true,
        emoji,
      },
    };
    const previousRequest = this.reactionRequests.get(key);
    const rollback: WhatsAppReactionEvent = {
      target: optimistic.target,
      reaction: previous ? { ...previous } : { ...optimistic.reaction, emoji: "" },
    };
    const followsPending = previousRequest?.optimistic === this.liveReactions.get(key);
    const request: PendingReactionRequest = {
      optimistic,
      failed: false,
      settled: false,
      previous: followsPending ? previousRequest : undefined,
      // If overlapping sends both fail, skip the failed optimistic predecessor
      // rather than resurrecting a reaction that was never sent.
      rollback,
    };
    this.reactionRequests.set(key, request);
    const generation = this.backendResetGeneration;
    const isCurrent = () => generation === this.backendResetGeneration && !this.shuttingDown
      && this.reactionRequests.get(key) === request
      && this.liveReactions.get(key) === optimistic;
    this.recordReactions([optimistic]);
    try {
      const event = await this.backend.sendReaction({ ...target.key }, emoji);
      if (!isCurrent()) return;
      this.recordReactions([event]);
    } catch (error) {
      request.failed = true;
      // A gateway echo (including a removal) or a newer local request owns the
      // state now; neither a late failure nor a late success may overwrite it.
      if (isCurrent()) {
        let restore = request;
        while (restore.previous?.failed) restore = restore.previous;
        const owner = restore.previous;
        this.recordReactions([owner?.optimistic ?? restore.rollback]);
        if (owner && !owner.settled) {
          this.reactionRequests.set(key, owner);
        }
      }
      throw error;
    } finally {
      request.settled = true;
      if (this.reactionRequests.get(key) === request) this.reactionRequests.delete(key);
    }
  }

  private recordReactions(events: WhatsAppReactionEvent[]): void {
    for (const event of events) {
      const key = JSON.stringify([canonicalWhatsAppJid(this.state.whatsapp, event.target.chatId),
        event.target.id, event.reaction.fromMe ? "self" : event.reaction.senderId]);
      // Map.set alone preserves the original insertion position. Reinsert so
      // aliases learned later replay in arrival order, with newest removals last.
      this.liveReactions.delete(key);
      this.liveReactions.set(key, event);
    }
    const changed = applyWhatsAppReactions(this.state.whatsapp, events);
    const visibleChanged = this.applyVisibleReactions(events);
    if (changed.length === 0 && visibleChanged.length === 0) return;
    const activeJid = this.activeWhatsAppJid();
    if (activeJid && (changed.includes(activeJid) || visibleChanged.includes(activeJid))
      && this.state.timeline.scrollOffset >= this.state.timeline.maxScroll) {
      this.state.timeline.scrollOffset = Number.MAX_SAFE_INTEGER;
    }
    this.queueCacheSave();
    this.refreshActiveTimeline();
    this.scheduleRender();
  }

  sendMessage(content: string): boolean {
    let channelId = this.state.channelList.activeChannelId ?? this.state.timeline.channelId;
    const decodedJid = channelId ? whatsappJidFromChannelId(channelId) : null;
    const jid = decodedJid ? canonicalWhatsAppJid(this.state.whatsapp, decodedJid) : null;
    if (jid) channelId = whatsappChannelId(jid);
    if (!channelId || !jid) return false;
    if (!this.backend.isConnected || !this.cacheEnabled || this.backendResetPromise || this.shuttingDown) {
      const connection = this.backend.state;
      const message = !this.cacheEnabled || this.backendResetPromise || this.shuttingDown
        ? "WhatsApp is disconnecting; your draft was not sent."
        : connection.status === "reconnecting"
        ? `WhatsApp is reconnecting (attempt ${connection.attempt}); your draft was not sent.`
        : connection.status === "connecting" || connection.status === "loading-auth"
          ? "WhatsApp is still connecting; your draft was not sent."
          : "WhatsApp is not connected. Run /login whatsapp; your draft was not sent.";
      setNotice(this.state, message, "warning", { statusLine: true, chat: false });
      this.scheduleRender();
      return true;
    }
    const text = content;
    const generation = this.backendResetGeneration;
    const pendingImages = this.state.pendingImages.slice();
    // Baileys' legacy message ID format. Assign IDs before starting the RPC so
    // echoes can acknowledge exactly one send, including identical text sends.
    const messageIds = Array.from({ length: Math.max(1, pendingImages.length) },
      () => `3EB0${randomBytes(18).toString("hex").toUpperCase()}`);
    const localMessageId = `local:wa:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const replyTarget = this.state.replyTarget?.channelId === channelId ? this.state.replyTarget : null;
    const storedReply = replyTarget
      ? (this.state.whatsapp.messagesByChatId[jid] ?? []).find((message) => message.id === replyTarget.messageId) ?? null
      : null;
    const localMessage = {
      id: localMessageId,
      channelId,
      guildId: WHATSAPP_GUILD_ID,
      type: 0,
      content: text,
      mentionEveryone: false,
      mentionRoleIds: [],
      mentionUserIds: [],
      mentionUsers: [],
      timestamp: Date.now(),
      editedTimestamp: null,
      author: {
        id: this.state.whatsapp.account?.id ?? "whatsapp:me",
        username: this.state.whatsapp.account?.name ?? "Me",
        displayName: this.state.whatsapp.account?.name ?? "Me",
        bot: false,
      },
      reply: replyTarget ? {
        messageId: replyTarget.messageId,
        channelId,
        authorId: replyTarget.authorId,
        authorDisplayName: replyTarget.authorDisplayName,
        timestamp: replyTarget.timestamp,
        summary: replyTarget.summary,
      } : null,
      call: null,
      attachments: pendingImages.map((image, index) => ({
        id: `${localMessageId}:image:${index}`,
        filename: image.filename ?? `image-${index + 1}`,
        contentType: image.mediaType,
        size: image.sizeBytes,
        url: "",
      })),
      stickerNames: [],
      embedsCount: 0,
      localStatus: "pending" as const,
    };

    const receivedAtMs = Math.max(localMessage.timestamp, this.lastOutgoingOrderMs + 1);
    const outgoing: WhatsAppOutgoingSend = {
      accountId: this.state.whatsapp.account?.id ?? "",
      message: localMessage, messageIds, confirmedIds: new Set(), confirmedMessages: [],
      receivedAtMs,
      attachmentImages: Object.fromEntries(localMessage.attachments.map((attachment, index) => [
        attachment.id, { mediaType: pendingImages[index]!.mediaType, base64: pendingImages[index]!.base64 },
      ])),
    };
    // Persist the exact IDs and content BEFORE handing anything to WhatsApp.
    // A closed terminal/forced exit must not erase an already delivered send.
    try {
      saveWhatsAppOutgoingSend(this.outboxDirectory, outgoing);
      this.outboxEntries.set(localMessageId, outgoing);
    } catch (error) {
      setNotice(this.state, `WhatsApp draft was not sent: could not save it safely (${safeErrorMessage(error)}).`,
        "warning", { statusLine: true, chat: false });
      this.scheduleRender();
      return true;
    }

    // Optimistic attachments have no WhatsApp message ID yet. Render the
    // original upload bytes instead of trying to download a temporary ID.
    for (const [index, attachment] of localMessage.attachments.entries()) {
      const image = pendingImages[index]!;
      this.state.localAttachmentImages[attachment.id] = { mediaType: image.mediaType, base64: image.base64 };
    }
    clearPrompt(this.state);
    const clearedEditor = this.state.editor.undo;
    this.state.pendingImages = [];
    this.state.replyTarget = null;
    setNotice(this.state, "", "muted");
    this.localMessages.set(localMessageId, localMessage);
    // Reserve one order value per wire message before any RPC/echo can race.
    // Keep this separate from the displayed timestamp, including same-ms sends.
    this.lastOutgoingOrderMs = receivedAtMs + messageIds.length - 1;
    this.outgoing.set(localMessageId, outgoing);
    appendTimelineMessage(this.state.timeline, localMessage);
    this.state.timeline.scrollOffset = Number.MAX_SAFE_INTEGER;
    this.scheduleRender();

    const ephemeralExpirationSeconds = this.state.whatsapp.chatsById[jid]?.ephemeralExpirationSeconds;
    const send = pendingImages.length > 0
      ? this.backend.sendImages(jid, pendingImages, text, storedReply ?? undefined, ephemeralExpirationSeconds, messageIds)
      : this.backend.sendText(jid, text, storedReply ?? undefined, ephemeralExpirationSeconds, messageIds[0]).then((sent) => [sent]);
    const operation = send.then((sentMessages) => {
      if (generation !== this.backendResetGeneration) return;
      if (sentMessages.length === 0) throw new Error("WhatsApp did not return the sent message.");
      const acknowledged = sentMessages.map((message, index) => ({
        ...message, receivedAtMs: outgoing.receivedAtMs
          + (messageIds.includes(message.id) ? messageIds.indexOf(message.id) : index),
      }));
      outgoing.confirmedMessages = acknowledged;
      outgoing.confirmedIds = new Set(messageIds);
      outgoing.attachmentImages = {};
      this.persistOutgoing(outgoing);
      // Retain the acknowledgement before removing the local bubble, even if
      // its server timestamp puts it outside the newest-300 disk cache.
      this.mergeVisibleMessages(acknowledged, true);
      upsertWhatsAppMessages(this.state.whatsapp, acknowledged, { preferExisting: true });
      this.localMessages.delete(localMessageId);
      this.outgoing.delete(localMessageId);
      for (const attachment of localMessage.attachments) delete this.state.localAttachmentImages[attachment.id];
      this.queueCacheSave();
      this.syncProviderState();
      this.refreshActiveTimeline();
    }).catch((error) => {
      if (generation !== this.backendResetGeneration) return;
      // An exact live echo is a successful send even if the RPC subsequently
      // fails (for example, the worker closes after emitting the echo).
      if (outgoing.confirmedIds.size === messageIds.length) return;
      const message = safeErrorMessage(error);
      const remaining = this.localMessages.get(localMessageId) ?? localMessage;
      this.localMessages.set(localMessageId, { ...remaining, localStatus: "failed", localError: message });
      outgoing.message = { ...outgoing.message, localStatus: "failed", localError: message };
      this.persistOutgoing(outgoing);
      const remainingImages = pendingImages.filter((_, index) => !outgoing.confirmedIds.has(messageIds[index]!));
      const remainingText = outgoing.confirmedIds.has(messageIds[0]!) ? "" : text;
      // Never replace a newer draft or insert an old chat's draft into another
      // conversation. The failed bubble retains the text/images either way.
      if (this.activeWhatsAppJid() === canonicalWhatsAppJid(this.state.whatsapp, jid)
        && this.state.editor.undo === clearedEditor
        && !this.state.editor.buffer && !this.state.pendingImages.length && !this.state.replyTarget) {
        this.state.replyTarget = outgoing.confirmedIds.has(messageIds[0]!) ? null : replyTarget;
        this.state.pendingImages = remainingImages;
        this.state.editor.buffer = remainingText;
        this.state.editor.cursor = remainingText.length;
      }
      this.refreshActiveTimeline();
      setNotice(this.state, `WhatsApp send failed: ${message}`, "warning", { statusLine: true, chat: false });
      this.scheduleRender();
    });
    this.pendingSends.add(operation);
    void operation.finally(() => this.pendingSends.delete(operation));
    return true;
  }

  toggleChatMute(channelId: string): boolean {
    const decodedJid = whatsappJidFromChannelId(channelId);
    const jid = decodedJid ? canonicalWhatsAppJid(this.state.whatsapp, decodedJid) : null;
    const chat = jid ? this.state.whatsapp.chatsById[jid] : undefined;
    if (!jid || !chat) return false;
    if (!this.backend.isConnected) {
      setNotice(this.state, "WhatsApp is not connected; the chat's mute setting was not changed.", "warning", { statusLine: true, chat: false });
      this.scheduleRender();
      return true;
    }

    const previousMutedUntilMs = chat.mutedUntilMs;
    const previousMuted = isWhatsAppChatMuted(previousMutedUntilMs);
    const nextMuted = !previousMuted;
    chat.mutedUntilMs = nextMuted ? WHATSAPP_MUTE_FOREVER_END_MS : null;
    if (nextMuted) clearChannelNotifications(this.state.notifications, whatsappChannelId(jid));
    this.queueCacheSave();
    setNotice(this.state, "", "muted");
    this.syncProviderState(true);
    const requestId = ++this.muteRequestSequence;
    this.muteRequestIdByChatId.set(jid, requestId);

    void this.backend.setChatMuted(jid, nextMuted).then((result) => {
      if (this.muteRequestIdByChatId.get(jid) !== requestId) return;
      this.muteRequestIdByChatId.delete(jid);
      const current = this.state.whatsapp.chatsById[jid];
      if (current) current.mutedUntilMs = result.mutedUntilMs;
      this.queueCacheSave();
      this.syncProviderState(true);
    }).catch((error) => {
      if (this.muteRequestIdByChatId.get(jid) !== requestId) return;
      this.muteRequestIdByChatId.delete(jid);
      const current = this.state.whatsapp.chatsById[jid];
      if (current) current.mutedUntilMs = previousMutedUntilMs;
      this.queueCacheSave();
      setNotice(
        this.state,
        `Failed to ${nextMuted ? "mute" : "unmute"} ${whatsAppDisplayName(this.state.whatsapp, jid)}: ${safeErrorMessage(error)}`,
        "error",
        { statusLine: true, chat: false },
      );
      this.syncProviderState(true);
    });
    return true;
  }

  async downloadAttachment(attachment: DiscordMessageAttachment): Promise<AttachmentOpenResult> {
    const path = cachedAttachmentPath(attachment);
    if (cachedAttachmentIsComplete(path, attachment.size)) {
      refreshCachedAttachment(path);
      return { ok: true, path, cached: true };
    }

    const messageId = attachment.id.startsWith("wa-media:")
      ? attachment.id.slice("wa-media:".length)
      : null;
    const source = whatsAppAttachmentMessage(attachment);
    const jid = source
      ? canonicalWhatsAppJid(this.state.whatsapp, source.chatId)
      : this.activeWhatsAppJid();
    const message = messageId && jid
      ? (this.state.whatsapp.messagesByChatId[jid] ?? []).find((candidate) => candidate.id === messageId) ?? source
      : null;
    if (!jid || !message || message.content.kind !== "media") {
      return { ok: false, error: "WhatsApp media message is unavailable." };
    }
    if (!this.backend.isConnected) {
      return { ok: false, retryWhenConnected: true, error: "WhatsApp must be connected to download this attachment." };
    }

    const backend = this.backend;
    const connection = backend.state;
    try {
      const messages = this.state.whatsapp.messagesByChatId[jid] ?? [];
      const messageIndex = messages.findIndex((candidate) => candidate.id === message.id);
      const newerMessages = messageIndex >= 0
        ? messages.slice(messageIndex + 1)
        : messages.filter((candidate) => message.timestampMs !== null
          && candidate.timestampMs !== null && candidate.timestampMs > message.timestampMs);
      const newerAnchor = newerMessages.find((candidate) => (
        candidate.timestampMs !== null && candidate.timestampMs > 0
        && Boolean(candidate.key.id && candidate.key.chatId)
      ));
      const recoveryAnchor = newerAnchor?.timestampMs
        ? { key: newerAnchor.key, timestampMs: newerAnchor.timestampMs }
        : undefined;
      await backend.downloadMedia(message, path, recoveryAnchor);
      if (!cachedAttachmentIsComplete(path, attachment.size)) {
        rmSync(path, { force: true });
        return { ok: false, error: "WhatsApp returned an incomplete attachment." };
      }
      pruneAttachmentCache(path);
      return { ok: true, path, cached: false };
    } catch (error) {
      rmSync(path, { force: true });
      return {
        ok: false,
        error: safeErrorMessage(error),
        ...(backend !== this.backend || connection !== backend.state || !backend.isConnected
          ? { retryWhenConnected: true } : {}),
      };
    }
  }

  shutdown(): Promise<void> {
    return this.shutdownPromise ??= this.performShutdown();
  }

  /** Close the connection and drop the chats from the screen; the login and the cache stay on disk. */
  async turnOff(): Promise<void> {
    await this.shutdown();
    this.clearLocalMessages();
    resetWhatsAppUiState(this.state.whatsapp);
    this.removeWhatsAppChannels();
    this.scheduleRender();
  }

  private async performShutdown(): Promise<void> {
    this.shuttingDown = true;
    this.clearPendingHistoryRequests();
    this.updateLoadingState();
    this.clearSuccessModalTimer();
    // Keep acknowledgements and live echoes bound while in-flight sends drain.
    // A timed-out send still has its write-ahead record; never resend it blindly.
    if (this.pendingSends.size) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled([...this.pendingSends]),
          new Promise<void>(resolve => { timeout = setTimeout(resolve, this.sendShutdownTimeoutMs); }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }
    try {
      await this.backend.shutdown();
    } finally {
      this.backendResetGeneration += 1;
      this.unbindBackend();
      await this.flushCacheSave();
    }
  }

  private bindBackend(): void {
    this.unsubscribers.push(
      this.backend.on("state", (event) => this.handleConnectionState(event)),
      this.backend.on("qr", ({ qr }) => {
        this.state.whatsapp.receivedQr = true;
        if (this.state.whatsapp.loginModal) {
          this.state.whatsapp.loginModal = setLoginModalPhase(this.state.whatsapp.loginModal, "qr", { qr, message: null });
        }
        this.scheduleRender();
      }),
      this.backend.on("history", (incomingEvent) => {
        const activeBefore = this.activeWhatsAppJid();
        const hadMessages = activeBefore && Boolean(this.state.whatsapp.messagesByChatId[activeBefore]?.length);
        const wasAtBottom = this.state.timeline.scrollOffset === Number.MAX_SAFE_INTEGER
          || this.state.timeline.scrollOffset === this.state.timeline.maxScroll;
        upsertWhatsAppContacts(this.state.whatsapp, incomingEvent.contacts);
        const event = { ...incomingEvent, messages: this.withOutgoingOrder(incomingEvent.messages) };
        const page = event.syncKind === "on-demand" ? this.historyPage(event.messages, event.skippedMessages) : null;
        // On-demand history is a message backfill, not authoritative current
        // chat metadata. Old pages can contain an old last-message timestamp;
        // applying it would make the focused conversation suddenly move down.
        const chats = event.syncKind === "on-demand"
          ? event.chats.map(({ unreadCount: _unreadCount, lastMessageAtMs: _lastMessageAtMs, ...chat }) => chat)
          : event.chats;
        upsertWhatsAppChats(this.state.whatsapp, chats);
        // Phone history sync carries authoritative original send timestamps;
        // let it repair any cached timestamps corrupted by Baileys receipts (#2726).
        upsertWhatsAppMessages(this.state.whatsapp, event.messages, { preferExisting: true, authoritativeTimestamp: true });
        this.mergeVisibleMessages(event.messages, true, this.activeWhatsAppJid(), true);
        applyWhatsAppReactions(this.state.whatsapp, event.reactions ?? []);
        this.applyVisibleReactions(event.reactions ?? []);
        this.reapplyLiveReactions([...event.messages, ...(event.reactions ?? []).map(({ target }) => target)]);
        this.confirmOutgoingMessages(event.messages);
        this.reconcileProviderChannelIds();
        const completedHistoryRequest = page ? this.completeHistoryRequest(event.requestId, page) : null;
        this.continueHistory(completedHistoryRequest);
        this.queueCacheSave();
        const activeJid = this.activeWhatsAppJid();
        if (activeJid) {
          const channelId = whatsappChannelId(activeJid);
          this.refreshTimeline(channelId, true,
            completedHistoryRequest?.kind === "older" && completedHistoryRequest.chatId === activeJid
              ? completedHistoryRequest.anchorAdvanced
                && (this.state.whatsapp.messagesByChatId[activeJid]?.length ?? 0) < MAX_WHATSAPP_MESSAGES_PER_CHAT
              : this.state.timeline.hasOlder);
          // Repairs can add lines too. Follow them only if the reader was
          // already bottom-pinned, even when the request was silent.
          if (hadMessages && wasAtBottom) this.state.timeline.scrollOffset = Number.MAX_SAFE_INTEGER;
          // Opening an empty chat cannot page until the first real anchor
          // arrives. Start then, rather than requiring a second navigation.
          if (!hadMessages && this.state.whatsapp.messagesByChatId[activeJid]?.length) this.requestOlderHistory(activeJid);
        }
        this.syncProviderState(true);
      }),
      this.backend.on("contacts", (event) => {
        upsertWhatsAppContacts(this.state.whatsapp, event.contacts);
        this.queueCacheSave();
        this.syncProviderState();
      }),
      this.backend.on("chats", (event) => {
        if (event.kind === "update") updateWhatsAppChats(this.state.whatsapp, event.chats);
        else upsertWhatsAppChats(this.state.whatsapp, event.chats);
        this.queueCacheSave();
        this.syncProviderState(true);
        // Chat metadata is what can show the open chat is behind.
        this.updateLoadingState();
        this.scheduleRender();
      }),
      this.backend.on("messages", (incomingEvent) => {
        const event = { ...incomingEvent, messages: this.withOutgoingOrder(incomingEvent.messages) };
        const activeBefore = this.activeWhatsAppJid();
        const hadMessages = activeBefore && Boolean(this.state.whatsapp.messagesByChatId[activeBefore]?.length);
        const wasAtBottom = this.state.timeline.scrollOffset === Number.MAX_SAFE_INTEGER
          || this.state.timeline.scrollOffset === this.state.timeline.maxScroll;
        const wasNearBottom = isTimelineNearBottom(this.state.timeline.scrollOffset, this.state.timeline.maxScroll);
        const previouslyKnownIds = new Set(event.messages
          .filter((message) => {
            const chatId = canonicalWhatsAppJid(this.state.whatsapp, message.chatId);
            return (this.state.whatsapp.messagesByChatId[chatId] ?? [])
              .some((candidate) => candidate.id === message.id);
          })
          .map((message) => message.id));
        upsertWhatsAppMessages(this.state.whatsapp, event.messages, { preferExisting: event.kind === "upsert" });
        this.mergeVisibleMessages(event.messages, event.kind === "upsert");
        this.reapplyLiveReactions(event.messages);
        this.confirmOutgoingMessages(event.messages);
        // A message can reveal an LID→phone mapping after the corresponding
        // chats.update already created a temporary LID notification. Reconcile
        // before deciding whether the active chat should be cleared.
        this.reconcileProviderChannelIds();
        this.queueCacheSave();
        for (const message of event.messages) {
          const storedChatId = canonicalWhatsAppJid(this.state.whatsapp, message.chatId);
          const stored = (storedChatId === this.activeWhatsAppJid() ? this.visibleMessages.get(message.id) : undefined)
            ?? (this.state.whatsapp.messagesByChatId[storedChatId] ?? [])
            .find((candidate) => candidate.id === message.id) ?? message;
          const mapped = whatsAppMessageToTimeline(this.state.whatsapp, stored);
          if (this.state.timeline.channelId === mapped.channelId) {
            // A visible message may already be outside the bounded provider
            // cache. Apply its update directly, without content-based echo
            // matching (only our outgoing IDs may acknowledge local sends).
            const previous = this.state.timeline.messages.find((candidate) => candidate.id === mapped.id);
            if (previous && stored.timestampMs === null) mapped.timestamp = previous.timestamp;
            if (previous && !stored.senderId && !stored.senderName) mapped.author = previous.author;
            replaceTimelineMessage(this.state.timeline, mapped.id, mapped);
            const isNewUpsert = event.kind === "upsert" && !previous && !previouslyKnownIds.has(message.id);
            if (isNewUpsert && ((event.upsertType === "notify" && wasNearBottom) || (event.upsertType === "append" && wasAtBottom))) {
              this.state.timeline.scrollOffset = Number.MAX_SAFE_INTEGER;
            }
            if (!message.fromMe && isNewUpsert && event.upsertType === "notify" && wasNearBottom) {
              const chat = this.state.whatsapp.chatsById[storedChatId];
              if (chat) chat.unreadCount = 0;
              clearChannelNotifications(this.state.notifications, mapped.channelId);
              void this.backend.markRead([message.key]).catch(() => {});
            }
          }
        }
        this.refreshActiveTimeline();
        const active = this.activeWhatsAppJid();
        if (active && !hadMessages && this.state.whatsapp.messagesByChatId[active]?.length) this.requestOlderHistory(active);
        this.syncProviderState();
      }),
      this.backend.on("reactions", (events) => {
        this.recordReactions(events);
      }),
      this.backend.on("lid-mapping", ({ lid, phoneId }) => {
        registerWhatsAppLidMapping(this.state.whatsapp, lid, phoneId);
        applyWhatsAppReactions(this.state.whatsapp, [...this.liveReactions.values()]);
        this.queueCacheSave();
        this.syncProviderState();
        this.refreshActiveTimeline();
      }),
      this.backend.on("error", (event) => {
        debugLog("whatsapp.error", {
          phase: event.phase,
          recoverable: event.recoverable,
          error: safeErrorMessage(event.error),
        });
        if (!event.recoverable && this.state.whatsapp.loginModal) {
          this.state.whatsapp.loginModal = setLoginModalPhase(this.state.whatsapp.loginModal, "error", {
            qr: null,
            message: safeErrorMessage(event.error),
          });
          this.scheduleRender();
        }
      }),
    );
  }

  private unbindBackend(): void {
    while (this.unsubscribers.length > 0) this.unsubscribers.pop()?.();
  }

  private handleConnectionState(connection: WhatsAppConnectionState): void {
    debugLog("whatsapp.state", {
      status: connection.status,
      ...(connection.status === "connecting" ? { source: connection.source, attempt: connection.attempt } : {}),
      ...(connection.status === "reconnecting" ? {
        attempt: connection.attempt,
        delayMs: connection.delayMs,
        disconnectCode: connection.disconnect.code,
        disconnectName: connection.disconnect.name,
      } : {}),
      ...(connection.status === "logged-out" || connection.status === "connection-replaced" ? {
        disconnectCode: connection.disconnect.code,
        disconnectName: connection.disconnect.name,
      } : {}),
      ...(connection.status === "failed" ? {
        disconnectCode: connection.disconnect?.code ?? null,
        disconnectName: connection.disconnect?.name ?? null,
        error: safeErrorMessage(connection.error),
      } : {}),
    });
    const wasConnected = this.state.whatsapp.connection.status === "connected";
    if (wasConnected && connection.status !== "connected") this.disconnectedAtMs = Date.now();
    if (connection.status === "connected" && this.disconnectedAtMs !== null) {
      if (Date.now() - this.disconnectedAtMs >= this.resyncAfterOfflineMs) this.resyncSuspectSinceMs = Date.now();
      this.disconnectedAtMs = null;
    }
    this.state.whatsapp.connection = connection;
    if (connection.status !== "connected") this.clearPendingHistoryRequests();
    if (connection.status === "connected") {
      this.state.whatsapp.account = connection.account
        ? {
            ...connection.account,
            ...(connection.account.name ? { name: sanitizeTerminalLabel(connection.account.name) } : {}),
          }
        : null;
      const outboxCount = this.outboxEntries.size;
      this.restoreOutgoingSends();
      if (this.outboxEntries.size !== outboxCount) {
        this.syncProviderState();
        this.refreshActiveTimeline();
      }
      this.applyCachedSidebarChannelLayout();
      this.queueCacheSave();
      if (this.state.sidebar.loadingGuildId === WHATSAPP_GUILD_ID) this.state.sidebar.loadingGuildId = null;
      const jid = this.activeWhatsAppJid();
      if (jid) this.reconcileHistory(jid);
      if (!this.recentHistoryTimer && !this.shuttingDown) {
        this.recentHistoryTimer = setInterval(() => {
          const active = this.activeWhatsAppJid();
          if (active) this.requestOlderHistory(active, { recent: true, silent: true });
        }, this.recentHistoryIntervalMs);
        this.recentHistoryTimer.unref?.();
      }
    }

    const modal = this.state.whatsapp.loginModal;
    if (modal) {
      if (connection.status === "loading-auth") {
        this.state.whatsapp.loginModal = setLoginModalPhase(modal, "starting", { qr: null, message: null });
      } else if (connection.status === "connecting") {
        const phase = this.state.whatsapp.receivedQr ? "linking" : "connecting";
        this.state.whatsapp.loginModal = setLoginModalPhase(modal, phase, { qr: null, message: null });
      } else if (connection.status === "reconnecting") {
        this.state.whatsapp.loginModal = setLoginModalPhase(modal, this.state.whatsapp.receivedQr ? "linking" : "connecting", {
          qr: null,
          message: connection.delayMs > 0 ? `Retrying in ${Math.ceil(connection.delayMs / 1000)} seconds…` : null,
        });
      } else if (connection.status === "connected") {
        this.state.whatsapp.loginModal = setLoginModalPhase(modal, "success", { qr: null, message: null });
        this.clearSuccessModalTimer();
        this.successModalTimer = setTimeout(() => {
          this.successModalTimer = null;
          if (this.state.whatsapp.loginModal?.phase === "success") {
            this.state.whatsapp.loginModal = null;
            this.scheduleRender();
          }
        }, this.successModalDelayMs);
      } else if (connection.status === "logged-out" || connection.status === "connection-replaced") {
        this.state.whatsapp.loginModal = setLoginModalPhase(modal, "error", {
          qr: null,
          message: connection.status === "logged-out"
            ? "WhatsApp logged this linked device out. Run /logout whatsapp, then try again."
            : "This linked-device session was replaced. Run /logout whatsapp, then try again.",
        });
      } else if (connection.status === "failed") {
        this.state.whatsapp.loginModal = setLoginModalPhase(modal, "error", { qr: null, message: safeErrorMessage(connection.error) });
      }
    }

    if (!modal) {
      const connectionNotice = { statusLine: true, chat: false, connectionGuildId: WHATSAPP_GUILD_ID };
      if (connection.status === "loading-auth" || connection.status === "connecting") {
        setNotice(this.state, "WhatsApp connecting…", "muted", { ...connectionNotice, loading: true });
      } else if (connection.status === "reconnecting") {
        const delay = connection.delayMs > 0 ? ` in ${Math.ceil(connection.delayMs / 1_000)}s` : "";
        setNotice(this.state, `WhatsApp reconnecting${delay}…`, "muted", { ...connectionNotice, loading: true });
      } else if (connection.status === "failed") {
        setNotice(this.state, `WhatsApp connection failed: ${safeErrorMessage(connection.error)}`, "error", connectionNotice);
      } else if (connection.status === "logged-out") {
        setNotice(this.state, "WhatsApp logged this linked device out. Run /logout whatsapp, then log in again.", "warning", connectionNotice);
      } else if (connection.status === "connection-replaced") {
        setNotice(this.state, "WhatsApp was opened by another client and this session was replaced.", "warning", connectionNotice);
      } else if (connection.status === "connected"
        && this.state.notice.connectionGuildId === WHATSAPP_GUILD_ID) {
        setNotice(this.state, "", "muted");
      }
    }

    this.updateLoadingState();
    this.scheduleRender();
  }

  private handleLoginResult(result: WhatsAppLoginResult): void {
    if (result.status === "failed" && this.state.whatsapp.loginModal) {
      this.state.whatsapp.loginModal = setLoginModalPhase(this.state.whatsapp.loginModal, "error", {
        qr: null,
        message: safeErrorMessage(result.error),
      });
    }
    this.scheduleRender();
  }

  private handleStartFailure(error: unknown, showModal: boolean): void {
    if (showModal && this.state.whatsapp.loginModal) {
      this.state.whatsapp.loginModal = setLoginModalPhase(this.state.whatsapp.loginModal, "error", {
        qr: null,
        message: safeErrorMessage(error),
      });
    }
    this.scheduleRender();
  }

  private syncProviderState(syncUnreadCounts = false): void {
    ensureWhatsAppRoot(this.state);
    this.applyCachedSidebarChannelLayout();
    this.reconcileProviderChannelIds();
    const channels = whatsAppChannels(this.state.whatsapp);
    setSidebarCachedChannels(this.state.sidebar, WHATSAPP_GUILD_ID, channels);
    if (syncUnreadCounts) {
      const activeJid = this.activeWhatsAppJid();
      const visibleChannels = new Map(channels.map((channel) => [
        whatsappJidFromChannelId(channel.id),
        channel,
      ]));
      for (const chat of Object.values(this.state.whatsapp.chatsById)) {
        if (chat.unreadCount === undefined) continue;
        const channelId = whatsappChannelId(chat.id);
        const visibleChannel = visibleChannels.get(chat.id);
        if (!visibleChannel || visibleChannel.muted) {
          clearChannelNotifications(this.state.notifications, channelId);
          continue;
        }
        if (chat.id === activeJid) {
          chat.unreadCount = 0;
          clearChannelNotifications(this.state.notifications, channelId);
          continue;
        }
        setChannelNotificationCount(
          this.state.notifications,
          channelId,
          WHATSAPP_GUILD_ID,
          chat.unreadCount,
        );
      }
    }
    if (this.state.channelList.guildId === WHATSAPP_GUILD_ID) {
      const activeId = this.state.channelList.activeChannelId;
      setChannelList(this.state.channelList, WHATSAPP_GUILD_ID, channels);
      if (activeId) {
        setActiveChannelEntry(this.state.channelList, channels.find((channel) => channel.id === activeId) ?? null);
      }
    }
    this.scheduleRender();
  }

  private clearLocalMessages(): void {
    for (const message of this.localMessages.values()) {
      for (const attachment of message.attachments) delete this.state.localAttachmentImages[attachment.id];
    }
    this.localMessages.clear();
    this.outgoing.clear();
    this.outboxEntries.clear();
    this.liveReactions.clear();
    this.visibleMessages.clear();
    this.visibleChatId = null;
  }

  private persistOutgoing(send: WhatsAppOutgoingSend): void {
    this.outboxEntries.set(send.message.id, send);
    try {
      saveWhatsAppOutgoingSend(this.outboxDirectory, send);
    } catch (error) {
      // The initial intent remains on disk. A receipt-write failure must never
      // turn a delivered message into a "failed" bubble or cause a duplicate send.
      setNotice(this.state, `Could not save the WhatsApp send acknowledgement: ${safeErrorMessage(error)}`,
        "warning", { statusLine: true, chat: false });
    }
  }

  private restoreOutgoingSends(): void {
    const account = this.state.whatsapp.account;
    if (!account) return;
    try {
      for (const send of loadWhatsAppOutgoingSends(this.outboxDirectory)) {
        if (!sameWhatsAppAccount(account.id, send.accountId) || this.outboxEntries.has(send.message.id)) continue;
        const decoded = whatsappJidFromChannelId(send.message.channelId);
        if (!decoded) continue;
        const jid = canonicalWhatsAppJid(this.state.whatsapp, decoded);
        this.outboxEntries.set(send.message.id, send);
        if (!this.state.whatsapp.chatsById[jid]) {
          upsertWhatsAppChats(this.state.whatsapp, [{ id: jid, kind: jid.endsWith("@g.us") ? "group" : "direct" }]);
        }
        upsertWhatsAppMessages(this.state.whatsapp, send.confirmedMessages, { preferExisting: true });
        this.mergeVisibleMessages(send.confirmedMessages, true);
        this.lastOutgoingOrderMs = Math.max(this.lastOutgoingOrderMs, send.receivedAtMs + send.messageIds.length - 1);
        if (send.confirmedIds.size === send.messageIds.length) continue;
        this.outgoing.set(send.message.id, send);
        const confirmedFirst = send.confirmedIds.has(send.messageIds[0]!);
        const attachments = send.message.attachments.filter((_, index) => !send.confirmedIds.has(send.messageIds[index]!));
        this.localMessages.set(send.message.id, {
          ...send.message,
          content: confirmedFirst ? "" : send.message.content,
          reply: confirmedFirst ? null : send.message.reply,
          attachments,
          localStatus: send.message.localStatus === "failed" ? "failed" : "unconfirmed",
          localError: send.message.localStatus === "failed" ? send.message.localError
            : "Record closed before delivery was confirmed. Check your phone before resending.",
        });
        for (const attachment of attachments) {
          const image = send.attachmentImages[attachment.id];
          if (image) this.state.localAttachmentImages[attachment.id] = image;
        }
      }
      this.confirmOutgoingMessages(Object.values(this.state.whatsapp.messagesByChatId).flat());
      if (this.outboxEntries.size) this.queueCacheSave();
    } catch (error) {
      setNotice(this.state, `Could not recover the WhatsApp outbox: ${safeErrorMessage(error)}`,
        "warning", { statusLine: true, chat: false });
    }
  }

  private reapplyLiveReactions(targets: readonly Pick<WhatsAppMessageKey, "id" | "chatId">[]): void {
    const keys = new Set(targets.map((target) =>
      JSON.stringify([canonicalWhatsAppJid(this.state.whatsapp, target.chatId), target.id])));
    applyWhatsAppReactions(this.state.whatsapp, [...this.liveReactions.values()].filter(({ target }) =>
      keys.has(JSON.stringify([canonicalWhatsAppJid(this.state.whatsapp, target.chatId), target.id]))));
  }

  private withOutgoingOrder(messages: readonly WhatsAppMessage[]): WhatsAppMessage[] {
    return messages.map(message => {
      if (!message.fromMe) return message;
      const outgoing = [...this.outgoing.values()].find(send => send.messageIds.includes(message.id)
        && [message.chatId, message.key.chatId, message.key.alternateChatId].some(jid => jid
          && canonicalWhatsAppJid(this.state.whatsapp, jid)
            === canonicalWhatsAppJid(this.state.whatsapp, whatsappJidFromChannelId(send.message.channelId)!)));
      return outgoing
        ? { ...message, receivedAtMs: outgoing.receivedAtMs + outgoing.messageIds.indexOf(message.id) }
        : message;
    });
  }

  private confirmOutgoingMessages(messages: readonly WhatsAppMessage[]): void {
    for (const [localId, outgoing] of this.outgoing) {
      const jid = canonicalWhatsAppJid(this.state.whatsapp, whatsappJidFromChannelId(outgoing.message.channelId)!);
      let receivedConfirmation = false;
      for (const message of messages) {
        if (message.fromMe && outgoing.messageIds.includes(message.id)
          && canonicalWhatsAppJid(this.state.whatsapp, message.chatId) === jid) {
          receivedConfirmation = true;
          outgoing.confirmedIds.add(message.id);
          const attachment = outgoing.message.attachments[outgoing.messageIds.indexOf(message.id)];
          if (attachment) delete outgoing.attachmentImages[attachment.id];
          const known = outgoing.confirmedMessages.findIndex(candidate => candidate.id === message.id);
          if (known < 0) outgoing.confirmedMessages.push(message);
          else outgoing.confirmedMessages[known] = message;
        }
      }
      if (!outgoing.confirmedIds.size) continue;
      if (receivedConfirmation) this.persistOutgoing(outgoing);
      const { message, messageIds, confirmedIds } = outgoing;
      if (confirmedIds.size === messageIds.length) {
        this.localMessages.delete(localId);
        this.outgoing.delete(localId);
      } else {
        this.localMessages.set(localId, {
          ...this.localMessages.get(localId)!,
          content: confirmedIds.has(messageIds[0]!) ? "" : message.content,
          reply: confirmedIds.has(messageIds[0]!) ? null : message.reply,
          attachments: message.attachments.filter((_, index) => !confirmedIds.has(messageIds[index]!)),
        });
      }
      for (const [index, attachment] of message.attachments.entries()) {
        if (confirmedIds.has(messageIds[index]!)) delete this.state.localAttachmentImages[attachment.id];
      }
    }
  }

  private mergeVisibleMessages(
    messages: readonly WhatsAppMessage[],
    preferExisting: boolean,
    jid = this.activeWhatsAppJid(),
    authoritativeTimestamp = false,
  ): void {
    if (!jid) return;
    if (!this.visibleChatId || canonicalWhatsAppJid(this.state.whatsapp, this.visibleChatId) !== jid) {
      this.visibleMessages.clear();
    } else if (this.visibleChatId !== jid) {
      for (const [id, message] of this.visibleMessages) {
        this.visibleMessages.set(id, {
          ...message, chatId: jid,
          ...(message.replyTo ? { replyTo: {
            ...message.replyTo, chatId: canonicalWhatsAppJid(this.state.whatsapp, message.replyTo.chatId),
          } } : {}),
        });
      }
    }
    this.visibleChatId = jid;
    for (const incoming of messages) {
      if (!isVisibleWhatsAppMessage(incoming)) continue;
      if (canonicalWhatsAppJid(this.state.whatsapp, incoming.chatId) !== jid) continue;
      const message = { ...incoming, chatId: jid };
      this.visibleMessages.set(
        message.id,
        mergeWhatsAppMessage(this.visibleMessages.get(message.id), message, preferExisting, authoritativeTimestamp),
      );
    }
  }

  private applyVisibleReactions(events: WhatsAppReactionEvent[]): string[] {
    const jid = this.activeWhatsAppJid();
    if (!jid || this.visibleChatId !== jid) return [];
    return applyWhatsAppReactions({
      ...this.state.whatsapp, messagesByChatId: { [jid]: [...this.visibleMessages.values()] },
    }, events);
  }

  private refreshTimeline(channelId: string, preserveScroll = true, hasOlder = this.state.timeline.hasOlder): void {
    const sameTimeline = preserveScroll && this.state.timeline.channelId === channelId;
    // The visible history may be larger than the bounded provider cache. Keep
    // those messages (and their attachment source objects) until navigation.
    const jid = whatsappJidFromChannelId(channelId)!;
    this.mergeVisibleMessages(this.state.whatsapp.messagesByChatId[jid] ?? [], true, jid);
    this.mergeVisibleMessages([...this.outboxEntries.values()].flatMap(send => send.confirmedMessages), true, jid);
    // Live reaction removals must also cover messages evicted from disk cache.
    // Use the target chat explicitly: navigation has not updated timeline ID yet.
    applyWhatsAppReactions({ ...this.state.whatsapp, messagesByChatId: { [jid]: [...this.visibleMessages.values()] } },
      [...this.liveReactions.values()]);
    const ordered = [...this.visibleMessages.values()].map(message => ({
      timestampMs: message.timestampMs,
      receivedAtMs: message.receivedAtMs,
      message: whatsAppMessageToTimeline(this.state.whatsapp, message),
    }));
    for (const local of this.localMessages.values()) {
      const jid = whatsappJidFromChannelId(local.channelId)!;
      const canonicalChannelId = whatsappChannelId(canonicalWhatsAppJid(this.state.whatsapp, jid));
      if (canonicalChannelId === channelId) {
        const outgoing = this.outgoing.get(local.id);
        const firstPending = outgoing?.messageIds.findIndex(id => !outgoing.confirmedIds.has(id)) ?? 0;
        ordered.push({
          // Compare pending sends at the same precision as server timestamps,
          // without changing the time shown on their optimistic bubbles.
          timestampMs: Math.floor(local.timestamp / 1000) * 1000,
          receivedAtMs: (outgoing?.receivedAtMs ?? local.timestamp) + Math.max(0, firstPending),
          message: { ...local, channelId },
        });
      }
    }
    const messages = ordered.sort(compareWhatsAppMessages).map(entry => entry.message);
    const systemMessages = this.state.timeline.systemMessages;
    const maxScroll = this.state.timeline.maxScroll;
    setTimelineMessages(this.state.timeline, channelId, messages, { preserveScroll, hasOlder });
    if (sameTimeline) {
      this.state.timeline.systemMessages = systemMessages;
      this.state.timeline.maxScroll = maxScroll;
    }
    this.updateLoadingState();
  }

  private refreshActiveTimeline(): void {
    const jid = this.activeWhatsAppJid();
    if (jid) this.refreshTimeline(whatsappChannelId(jid));
  }

  private continueHistory(completed: CompletedHistoryRequest | null): void {
    if (!completed) return;
    if (completed.kind === "recent") {
      // Runs to the end even if the reader moves on: a reopen rechecks only
      // the newest window, which no longer shows that a hole is behind it.
      if (completed.continueFrom) {
        this.requestOlderHistory(completed.chatId, {
          recent: true, silent: completed.silent, from: completed.continueFrom, repairPage: completed.repairPage + 1,
          thenOlder: completed.thenOlder,
        });
      } else if (completed.thenOlder && this.activeWhatsAppJid() === completed.chatId) {
        this.requestOlderHistory(completed.chatId);
      }
      return;
    }
    if (this.activeWhatsAppJid() !== completed.chatId) return;
    if (!completed.anchorAdvanced
      || (this.state.whatsapp.messagesByChatId[completed.chatId]?.length ?? 0) >= MAX_WHATSAPP_MESSAGES_PER_CHAT) {
      // Backward paging is over, but messages missed while unlinked or offline
      // can sit just above the newest ones. Recheck now, not on the next timer.
      this.requestOlderHistory(completed.chatId, { recent: true, silent: true });
      return;
    }
    if (this.queuedHistoryByChatId.has(completed.chatId)) return;
    const generation = this.historyRequestGeneration;
    const timer = setTimeout(() => {
      const jid = canonicalWhatsAppJid(this.state.whatsapp, completed.chatId);
      if (this.queuedHistoryByChatId.get(jid) !== timer) return;
      this.queuedHistoryByChatId.delete(jid);
      if (generation === this.historyRequestGeneration && this.activeWhatsAppJid() === jid) {
        this.requestOlderHistory(jid);
      }
      this.updateLoadingState();
      this.scheduleRender();
    }, this.historyPageDelayMs);
    this.queuedHistoryByChatId.set(completed.chatId, timer);
    this.updateLoadingState();
  }

  private activeWhatsAppJid(): string | null {
    const channelId = this.state.timeline.channelId ?? this.state.channelList.activeChannelId;
    const jid = channelId ? whatsappJidFromChannelId(channelId) : null;
    return jid ? canonicalWhatsAppJid(this.state.whatsapp, jid) : null;
  }

  private applyCachedSidebarChannelLayout(): void {
    const accountId = this.state.whatsapp.account?.id;
    if (!accountId) return;
    const scope = whatsappSidebarLayoutScope(accountId, this.state.whatsapp.account?.phoneId);
    if (scope === this.loadedSidebarLayoutScope) return;
    this.loadedSidebarLayoutScope = scope;
    const layout = loadCachedSidebarChannelLayout(scope);
    applySidebarChannelLayoutForGuild(this.state.sidebar, WHATSAPP_GUILD_ID, layout?.[WHATSAPP_GUILD_ID]);
  }

  private reconcileHistory(jid: string): void {
    // A full cache is a storage limit, not proof that the recent history has no
    // holes. Completed sparse chats also recheck recent history instead of
    // restarting backward pagination on every open or reconnect.
    const full = (this.state.whatsapp.messagesByChatId[jid]?.length ?? 0) >= MAX_WHATSAPP_MESSAGES_PER_CHAT;
    this.requestOlderHistory(jid, { recent: full || this.hasExhaustedHistory(jid) });
  }

  private hasExhaustedHistory(jid: string): boolean {
    const anchorId = this.exhaustedHistoryAnchorByChatId.get(jid);
    return Boolean(anchorId && anchorId === this.historyAnchor(this.state.whatsapp.messagesByChatId[jid] ?? [])?.key.id);
  }

  private canPageOlder(jid: string): boolean {
    const cached = this.state.whatsapp.messagesByChatId[jid]?.length ?? 0;
    return cached > 0 && cached < MAX_WHATSAPP_MESSAGES_PER_CHAT && !this.hasExhaustedHistory(jid);
  }

  private requestOlderHistory(
    jid: string,
    { recent = false, silent = false, from, repairPage = 0, thenOlder = false }: {
      recent?: boolean;
      silent?: boolean;
      /** Recent only: page back from this message instead of the newest. */
      from?: WhatsAppMessage;
      repairPage?: number;
      thenOlder?: boolean;
    } = {},
  ): void {
    if (!this.backend.isConnected || this.shuttingDown || !this.cacheEnabled) return;
    const existing = this.pendingHistoryByChatId.get(jid);
    if (existing) {
      if (!recent && existing.recent && !existing.thenOlder && this.canPageOlder(jid)) {
        existing.thenOlder = true;
        this.updateLoadingState();
        this.scheduleRender();
      }
      // Opening a chat during a periodic check reuses its request, but makes
      // the outstanding foreground work visible.
      if (!silent && existing.silent) {
        existing.silent = false;
        this.updateLoadingState();
        this.scheduleRender();
      }
      return;
    }
    const messages = this.state.whatsapp.messagesByChatId[jid] ?? [];
    if (messages.length === 0 || (!recent && !this.canPageOlder(jid))) return;
    // Re-fetch the recent window from its newest known message. Using the
    // oldest cached message can only backfill older history, never repair gaps.
    // If the newest anchor already timed out (e.g. a receipt-corrupted fromMe
    // timestamp rejected by the phone), fall back to an earlier untried anchor.
    const oldest = recent
      ? from ?? this.recentHistoryAnchor(jid, messages)
      : this.historyAnchor(messages);
    if (!oldest?.key.id || !oldest.key.chatId || !oldest.timestampMs) return;
    if (this.queuedHistoryByChatId.has(jid)) return;
    const timeout = setTimeout(() => {
      const currentJid = canonicalWhatsAppJid(this.state.whatsapp, jid);
      if (this.pendingHistoryByChatId.get(currentJid) !== pending) return;
      this.pendingHistoryByChatId.delete(currentJid);
      let retryWithIncomingAnchor = false;
      if (recent && !from && repairPage === 0) {
        let timedOut = this.timedOutRecentAnchorsByChatId.get(currentJid);
        if (!timedOut) {
          timedOut = new Set();
          this.timedOutRecentAnchorsByChatId.set(currentJid, timedOut);
        }
        timedOut.add(pending.anchorId);
        if (oldest.fromMe && timedOut.size === 1 && this.activeWhatsAppJid() === currentJid) {
          const fallback = this.recentHistoryAnchor(currentJid, this.state.whatsapp.messagesByChatId[currentJid] ?? []);
          retryWithIncomingAnchor = Boolean(fallback && !fallback.fromMe && fallback.key.id !== pending.anchorId);
        }
      }
      debugLog("whatsapp.history.timeout", { kind: historyRequestKind(pending), ms: Date.now() - pending.startedAtMs });
      if (!recent && this.state.timeline.channelId === whatsappChannelId(currentJid)) {
        this.state.timeline.loadingOlder = false;
        this.state.timeline.hasOlder = false;
      }
      this.updateLoadingState();
      this.scheduleRender();
      if (retryWithIncomingAnchor) {
        this.requestOlderHistory(currentJid, { recent: true, silent });
      }
    }, this.historyRequestTimeoutMs);
    const count = recent ? 50 : Math.min(50, MAX_WHATSAPP_MESSAGES_PER_CHAT - messages.length);
    const pending: PendingHistoryRequest = {
      recent, silent, repairPage, count, thenOlder, startedAtMs: Date.now(), anchorId: oldest.key.id, requestId: null, receivedPages: new Map(), timeout,
    };
    this.pendingHistoryByChatId.set(jid, pending);
    this.updateLoadingState();
    this.scheduleRender();
    debugLog("whatsapp.history.request", { kind: historyRequestKind(pending), count, silent, cached: messages.length });
    const key = { ...oldest.key };
    // Some older cached keys lack the alternate ID even though contacts have
    // already resolved the canonical phone thread.
    if (key.chatId.endsWith("@lid") && jid.endsWith("@s.whatsapp.net")) key.alternateChatId = jid;
    void this.backend.fetchHistory(count, key, oldest.timestampMs).then((requestId) => {
      if (this.pendingHistoryByChatId.get(canonicalWhatsAppJid(this.state.whatsapp, jid)) !== pending) return;
      pending.requestId = requestId;
      const earlyPage = pending.receivedPages.get(requestId);
      if (earlyPage) {
        const completed = this.completeHistoryRequest(requestId, earlyPage);
        this.continueHistory(completed);
        this.refreshActiveTimeline();
        if (completed?.kind === "older" && completed.chatId === this.activeWhatsAppJid() && !completed.anchorAdvanced) {
          this.state.timeline.hasOlder = false;
        }
        this.scheduleRender();
      }
      pending.receivedPages.clear();
    }).catch((error: unknown) => {
      const currentJid = canonicalWhatsAppJid(this.state.whatsapp, jid);
      if (this.pendingHistoryByChatId.get(currentJid) !== pending) return;
      clearTimeout(timeout);
      this.pendingHistoryByChatId.delete(currentJid);
      debugLog("whatsapp.history.failed", { kind: historyRequestKind(pending), error: safeErrorMessage(error) });
      if (!recent && this.state.timeline.channelId === whatsappChannelId(currentJid)) {
        this.state.timeline.loadingOlder = false;
        this.state.timeline.hasOlder = false;
      }
      this.updateLoadingState();
      this.scheduleRender();
    });
  }

  /** Call before the page is stored, while it can still tell what Record lacked. */
  private historyPage(messages: readonly WhatsAppMessage[], skipped: number): HistoryPage {
    const sent = messages.length + skipped;
    let oldest: WhatsAppMessage | null = null;
    for (const message of messages) {
      if (!isVisibleWhatsAppMessage(message) || message.timestampMs == null) continue;
      if (!oldest || message.timestampMs < (oldest.timestampMs ?? 0)) oldest = message;
    }
    if (!oldest) return { messages, sent, oldest, oldestIsNew: false };
    const chatId = canonicalWhatsAppJid(this.state.whatsapp, oldest.chatId);
    const id = oldest.id;
    const known = (this.state.whatsapp.messagesByChatId[chatId] ?? []).some((message) => message.id === id)
      || (this.visibleChatId === chatId && this.visibleMessages.has(id));
    return { messages, sent, oldest, oldestIsNew: !known };
  }

  private completeHistoryRequest(requestId: string | undefined, page: HistoryPage): CompletedHistoryRequest | null {
    const { messages } = page;
    let match: [string, PendingHistoryRequest] | undefined;
    if (requestId) {
      match = [...this.pendingHistoryByChatId].find(([, pending]) => pending.requestId === requestId);
      if (!match) {
        // A history event can precede the fetchHistory RPC response, including
        // an empty terminal page. Only the eventual exact request ID may match.
        for (const pending of this.pendingHistoryByChatId.values()) {
          if (pending.requestId === null) pending.receivedPages.set(requestId, page);
        }
        return null;
      }
    } else if (messages[0]) {
      const chatId = canonicalWhatsAppJid(this.state.whatsapp, messages[0].chatId);
      const pending = this.pendingHistoryByChatId.get(chatId);
      if (pending) match = [chatId, pending];
    }
    if (!match) return null;
    const [chatId, pending] = match;
    clearTimeout(pending.timeout);
    this.pendingHistoryByChatId.delete(chatId);
    if (pending.recent) {
      this.timedOutRecentAnchorsByChatId.delete(chatId);
      this.recentRecheckByChatId.set(chatId, {
        atMs: Date.now(),
        lastMessageAtMs: this.state.whatsapp.chatsById[chatId]?.lastMessageAtMs ?? 0,
      });
    }
    this.updateLoadingState();
    const kind = historyRequestKind(pending);
    const ms = Date.now() - pending.startedAtMs;
    // Recent reconciliation is not backward pagination: it must not change
    // hasOlder or launch an unbounded cascade of older-page requests. It only
    // follows a hole: a full page whose oldest message is new may not reach
    // the messages Record already had (a long stretch missed while unlinked).
    if (pending.recent) {
      const holeBehind = page.oldestIsNew && page.sent >= pending.count;
      const continueFrom = holeBehind && pending.repairPage + 1 < RECENT_REPAIR_MAX_PAGES ? page.oldest : null;
      debugLog("whatsapp.history.page", { kind, ms, messages: messages.length, oldestIsNew: page.oldestIsNew });
      return {
        kind: "recent", chatId, silent: pending.silent, repairPage: pending.repairPage, thenOlder: pending.thenOlder, continueFrom,
      };
    }
    const nextAnchorId = this.historyAnchor(this.state.whatsapp.messagesByChatId[chatId] ?? [])?.key.id;
    const anchorAdvanced = Boolean(messages.length && nextAnchorId && nextAnchorId !== pending.anchorId);
    if (!anchorAdvanced) this.exhaustedHistoryAnchorByChatId.set(chatId, pending.anchorId);
    debugLog("whatsapp.history.page", { kind, ms, messages: messages.length, anchorAdvanced });
    return { kind: "older", chatId, anchorAdvanced };
  }

  /**
   * Picks the newest timestamped message for a recent-window check. If that
   * anchor timed out (e.g. a cached fromMe message whose timestamp drifted),
   * skips to the newest incoming message (or earlier untried anchor) so a
   * single corrupted cluster cannot wedge history sync permanently.
   */
  private recentHistoryAnchor(jid: string, messages: readonly WhatsAppMessage[]): WhatsAppMessage | undefined {
    const timedOut = this.timedOutRecentAnchorsByChatId.get(jid);
    const newest = messages.findLast((message) => message.timestampMs !== null);
    if (!newest || !timedOut?.size || !timedOut.has(newest.key.id)) return newest;
    if (newest.fromMe) {
      const incoming = messages.findLast((message) => message.timestampMs !== null && !message.fromMe && !timedOut.has(message.key.id));
      if (incoming) return incoming;
    }
    const earlier = messages.findLast((message) => message.timestampMs !== null && !timedOut.has(message.key.id));
    if (earlier) return earlier;
    timedOut.clear();
    return newest;
  }

  /**
   * Initial sync often contains one old preview plus a recent cluster. Fetching
   * before the absolute oldest preview cannot fill the large hole in between,
   * so page backward from the newer side of the largest significant gap.
   */
  private historyAnchor(messages: readonly import("./types").WhatsAppMessage[]): import("./types").WhatsAppMessage | null {
    const timestamped = messages.filter((message) => message.timestampMs != null);
    if (timestamped.length === 0) return null;
    let anchorIndex = 0;
    let largestGap = HISTORY_GAP_THRESHOLD_MS;
    for (let index = 1; index < timestamped.length; index++) {
      const gap = (timestamped[index].timestampMs ?? 0) - (timestamped[index - 1].timestampMs ?? 0);
      if (gap > largestGap) {
        largestGap = gap;
        anchorIndex = index;
      }
    }
    return timestamped[anchorIndex] ?? null;
  }

  private clearPendingHistoryRequests(): void {
    this.clearNewerFooterTimer();
    if (this.recentHistoryTimer) clearInterval(this.recentHistoryTimer);
    this.recentHistoryTimer = null;
    this.historyRequestGeneration += 1;
    for (const pending of this.pendingHistoryByChatId.values()) clearTimeout(pending.timeout);
    this.pendingHistoryByChatId.clear();
    for (const timer of this.queuedHistoryByChatId.values()) clearTimeout(timer);
    this.queuedHistoryByChatId.clear();
    if (this.activeWhatsAppJid()) {
      this.state.timeline.loadingOlder = false;
      this.state.timeline.loadingNewer = false;
    }
  }

  private reconcileProviderChannelIds(): void {
    for (const [jid, anchorId] of this.exhaustedHistoryAnchorByChatId) {
      const canonical = canonicalWhatsAppJid(this.state.whatsapp, jid);
      if (canonical === jid) continue;
      this.exhaustedHistoryAnchorByChatId.delete(jid);
      if (!this.exhaustedHistoryAnchorByChatId.has(canonical)) this.exhaustedHistoryAnchorByChatId.set(canonical, anchorId);
    }
    for (const [jid, anchors] of this.timedOutRecentAnchorsByChatId) {
      const canonical = canonicalWhatsAppJid(this.state.whatsapp, jid);
      if (canonical === jid) continue;
      this.timedOutRecentAnchorsByChatId.delete(jid);
      const merged = this.timedOutRecentAnchorsByChatId.get(canonical) ?? new Set<string>();
      for (const anchorId of anchors) merged.add(anchorId);
      this.timedOutRecentAnchorsByChatId.set(canonical, merged);
    }
    for (const [jid, timer] of this.queuedHistoryByChatId) {
      const canonical = canonicalWhatsAppJid(this.state.whatsapp, jid);
      if (canonical === jid) continue;
      this.queuedHistoryByChatId.delete(jid);
      if (this.queuedHistoryByChatId.has(canonical)) clearTimeout(timer);
      else this.queuedHistoryByChatId.set(canonical, timer);
    }
    for (const [jid, pending] of this.pendingHistoryByChatId) {
      const canonical = canonicalWhatsAppJid(this.state.whatsapp, jid);
      if (canonical === jid) continue;
      this.pendingHistoryByChatId.delete(jid);
      if (this.pendingHistoryByChatId.has(canonical)) clearTimeout(pending.timeout);
      else this.pendingHistoryByChatId.set(canonical, pending);
    }
    let migratedSidebarPlacement = false;
    const placements = this.state.sidebar.channelPlacementsByGuildId[WHATSAPP_GUILD_ID] ?? {};
    for (const [oldChannelId, placement] of Object.entries(placements)) {
      const oldJid = whatsappJidFromChannelId(oldChannelId);
      if (!oldJid) continue;
      const canonicalChannelId = whatsappChannelId(canonicalWhatsAppJid(this.state.whatsapp, oldJid));
      if (canonicalChannelId === oldChannelId) continue;
      placements[canonicalChannelId] ??= { ...placement };
      delete placements[oldChannelId];
      migratedSidebarPlacement = true;
    }

    const selectedSidebarItem = this.state.sidebar.selectedItem;
    if (selectedSidebarItem?.type === "channel" && selectedSidebarItem.guildId === WHATSAPP_GUILD_ID) {
      const selectedJid = whatsappJidFromChannelId(selectedSidebarItem.id);
      if (selectedJid) {
        const canonicalChannelId = whatsappChannelId(canonicalWhatsAppJid(this.state.whatsapp, selectedJid));
        if (canonicalChannelId !== selectedSidebarItem.id) {
          this.state.sidebar.selectedItem = { ...selectedSidebarItem, id: canonicalChannelId };
        }
      }
    }

    for (const [oldChannelId, oldCount] of Object.entries(this.state.notifications.byChannelId)) {
      const oldJid = whatsappJidFromChannelId(oldChannelId);
      if (!oldJid) continue;
      const canonicalJid = canonicalWhatsAppJid(this.state.whatsapp, oldJid);
      const canonicalChannelId = whatsappChannelId(canonicalJid);
      if (canonicalChannelId === oldChannelId) continue;
      // Prefer the canonical reduced chat count. It understands whether a
      // temporary LID count was a new delta (and should be added) or merely an
      // alias snapshot (and should be deduplicated).
      const count = this.state.whatsapp.chatsById[canonicalJid]?.unreadCount
        ?? Math.max(oldCount, this.state.notifications.byChannelId[canonicalChannelId] ?? 0);
      delete this.state.notifications.byChannelId[oldChannelId];
      delete this.state.notifications.channelGuildIds[oldChannelId];
      setChannelNotificationCount(
        this.state.notifications,
        canonicalChannelId,
        WHATSAPP_GUILD_ID,
        count,
      );
    }

    const activeChannelId = this.state.channelList.activeChannelId;
    const activeJid = activeChannelId ? whatsappJidFromChannelId(activeChannelId) : null;
    if (activeJid) {
      const canonicalChannelId = whatsappChannelId(canonicalWhatsAppJid(this.state.whatsapp, activeJid));
      if (canonicalChannelId !== activeChannelId) {
        this.state.channelList.activeChannelId = canonicalChannelId;
      }
    }

    const timelineJid = this.state.timeline.channelId
      ? whatsappJidFromChannelId(this.state.timeline.channelId)
      : null;
    if (timelineJid) {
      const canonicalJid = canonicalWhatsAppJid(this.state.whatsapp, timelineJid);
      const canonicalChannelId = whatsappChannelId(canonicalJid);
      if (canonicalChannelId !== this.state.timeline.channelId) {
        this.refreshTimeline(canonicalChannelId, false, false);
      }
    }

    if (this.state.replyTarget) {
      const replyJid = whatsappJidFromChannelId(this.state.replyTarget.channelId);
      if (replyJid) {
        this.state.replyTarget.channelId = whatsappChannelId(canonicalWhatsAppJid(this.state.whatsapp, replyJid));
      }
    }

    if (migratedSidebarPlacement) this.persistSidebarChannelLayout();
  }

  private persistSidebarChannelLayout(): void {
    const account = this.state.whatsapp.account;
    if (!account?.id) return;
    const scope = whatsappSidebarLayoutScope(account.id, account.phoneId);
    try {
      saveCachedSidebarChannelLayout(scope, {
        [WHATSAPP_GUILD_ID]: sidebarChannelLayoutForGuild(this.state.sidebar, WHATSAPP_GUILD_ID),
      });
    } catch {
      // Provider sync must continue even if this local preference cannot be saved.
    }
  }

  private removeWhatsAppChannels(): void {
    setSidebarCachedChannels(this.state.sidebar, WHATSAPP_GUILD_ID, []);
    if (this.state.channelList.guildId === WHATSAPP_GUILD_ID) {
      clearChannelList(this.state.channelList);
      clearTimeline(this.state.timeline);
      this.state.sidebar.activeGuildId = null;
    }
    for (const [channelId, guildId] of Object.entries(this.state.notifications.channelGuildIds)) {
      if (guildId === WHATSAPP_GUILD_ID) {
        clearChannelNotifications(this.state.notifications, channelId);
        delete this.state.notifications.channelGuildIds[channelId];
      }
    }
  }

  private recreateBackend(removeAuth: boolean): Promise<void> {
    const operation = this.performBackendRecreation(removeAuth);
    this.backendResetPromise = operation;
    void operation.then(
      () => { if (this.backendResetPromise === operation) this.backendResetPromise = null; },
      () => { if (this.backendResetPromise === operation) this.backendResetPromise = null; },
    );
    return operation;
  }

  private async performBackendRecreation(removeAuth: boolean): Promise<void> {
    this.clearLocalMessages();
    this.clearPendingHistoryRequests();
    this.exhaustedHistoryAnchorByChatId.clear();
    this.timedOutRecentAnchorsByChatId.clear();
    const generation = ++this.backendResetGeneration;
    const previous = this.backend;
    this.unbindBackend();
    try {
      await previous.shutdown();
    } catch (error) {
      setNotice(this.state, `Could not stop the previous WhatsApp session cleanly: ${safeErrorMessage(error)}`, "warning", { statusLine: true, chat: false });
    }
    if (generation !== this.backendResetGeneration) return;
    if (removeAuth) {
      try {
        rmSync(this.authDirectory, { recursive: true, force: true });
      } catch (error) {
        setNotice(this.state, `Could not reset the WhatsApp login: ${safeErrorMessage(error)}`, "warning", { statusLine: true, chat: false });
      }
    }
    if (generation !== this.backendResetGeneration) return;
    this.backend = this.backendFactory();
    this.bindBackend();
    this.state.whatsapp.connection = { status: "idle" };
  }

  private clearSuccessModalTimer(): void {
    if (!this.successModalTimer) return;
    clearTimeout(this.successModalTimer);
    this.successModalTimer = null;
  }

  private async loadCachedState(): Promise<void> {
    const generation = this.backendResetGeneration;
    try {
      const cached = await this.loadCache(this.cacheFile);
      if (!this.cacheEnabled || this.shuttingDown || generation !== this.backendResetGeneration) return;
      if (cached) {
        hydrateWhatsAppUiState(this.state.whatsapp, cached);
        this.reapplyLiveReactions(Object.values(cached.messagesByChatId).flat());
      }
      this.restoreOutgoingSends();
      this.refreshActiveTimeline();
      this.syncProviderState(true);
    } catch (error) {
      if (this.shuttingDown || !this.cacheEnabled || generation !== this.backendResetGeneration) return;
      setNotice(this.state, `Could not load the WhatsApp chat cache: ${safeErrorMessage(error)}`, "warning", { statusLine: true, chat: false });
      this.scheduleRender();
    } finally {
      this.cacheLoading = false;
      this.updateLoadingState();
      this.scheduleRender();
    }
  }

  private updateLoadingState(): void {
    const status = this.state.whatsapp.connection.status;
    const connecting = status === "loading-auth" || status === "connecting" || status === "reconnecting";
    const text = connecting ? (status === "reconnecting" ? "Reconnecting WhatsApp…" : "Connecting WhatsApp…")
      : this.cacheLoading ? "Loading WhatsApp cache…" : null;
    const warning = status === "failed" ? "WhatsApp offline · /login whatsapp"
      : status === "logged-out" ? "WhatsApp logged out · /logout whatsapp, then /login whatsapp"
      : status === "connection-replaced" ? "WhatsApp session replaced · /logout whatsapp, then /login whatsapp" : null;
    // Cache hydration is routine; keep its loading indicator in the timeline.
    if (warning && !this.shuttingDown && this.cacheEnabled) {
      this.state.sidebar.providerStatusByGuildId[WHATSAPP_GUILD_ID] = { text: warning };
    } else if (connecting && text && !this.shuttingDown && this.cacheEnabled) {
      this.state.sidebar.providerStatusByGuildId[WHATSAPP_GUILD_ID] = { text, loading: true };
    } else delete this.state.sidebar.providerStatusByGuildId[WHATSAPP_GUILD_ID];
    const jid = this.activeWhatsAppJid();
    if (jid) {
      const pending = this.pendingHistoryByChatId.get(jid);
      const loadingNewer = this.showsNewerFooter(jid, pending);
      // Keep the footer visible in either focus mode without pulling a
      // scrolled-up reader down.
      if (loadingNewer !== this.state.timeline.loadingNewer
        && (this.state.timeline.scrollOffset === Number.MAX_SAFE_INTEGER
          || this.state.timeline.scrollOffset === this.state.timeline.maxScroll)) {
        this.state.timeline.scrollOffset = Number.MAX_SAFE_INTEGER;
      }
      this.state.timeline.loadingNewer = loadingNewer;
      this.state.timeline.loadingOlder = Boolean(pending && (!pending.recent || pending.thenOlder))
        || this.queuedHistoryByChatId.has(jid);
      this.state.timeline.loading = !this.state.timeline.messages.length && Boolean(text) && !this.shuttingDown && this.cacheEnabled;
    }
  }

  /**
   * The recent-window recheck runs on every focus and reconnect, and the phone
   * may take its whole timeout to answer. Its footer is shown only with
   * evidence the open chat is behind, after a short grace period, and goes
   * away as soon as that evidence is gone (the newer messages arrived).
   */
  private showsNewerFooter(jid: string, pending: PendingHistoryRequest | undefined): boolean {
    if (!pending?.recent || pending.silent || !this.chatIsBehind(jid)) {
      this.clearNewerFooterTimer();
      return false;
    }
    const waitMs = pending.startedAtMs + this.newerFooterGraceMs - Date.now();
    if (waitMs <= 0) {
      this.clearNewerFooterTimer();
      return true;
    }
    if (!this.newerFooterTimer) {
      this.newerFooterTimer = setTimeout(() => {
        this.newerFooterTimer = null;
        this.updateLoadingState();
        this.scheduleRender();
      }, waitMs);
      this.newerFooterTimer.unref?.();
    }
    return false;
  }

  private clearNewerFooterTimer(): void {
    if (!this.newerFooterTimer) return;
    clearTimeout(this.newerFooterTimer);
    this.newerFooterTimer = null;
  }

  /** Evidence that messages newer than the ones Record has exist for this chat. */
  private chatIsBehind(jid: string): boolean {
    if (this.chatIsBehindOverride) return this.chatIsBehindOverride(jid);
    const recheck = this.recentRecheckByChatId.get(jid);
    // Back from a long offline spell (sleep, network loss) and not rechecked since.
    if (this.resyncSuspectSinceMs !== null && (recheck?.atMs ?? 0) < this.resyncSuspectSinceMs) return true;
    // The chat list says its last message is newer than any Record has, and
    // no completed recheck has already accounted for that time.
    const lastMessageAtMs = this.state.whatsapp.chatsById[jid]?.lastMessageAtMs ?? 0;
    if (lastMessageAtMs <= (recheck?.lastMessageAtMs ?? 0)) return false;
    let newestMs = 0;
    for (const message of this.state.whatsapp.messagesByChatId[jid] ?? []) {
      if ((message.timestampMs ?? 0) > newestMs) newestMs = message.timestampMs ?? 0;
    }
    return lastMessageAtMs > newestMs + CHAT_BEHIND_TOLERANCE_MS;
  }

  /**
   * Each save snapshots and stringifies every cached chat on the UI thread
   * (22 ms at 60 chats x 300 messages, ~90 ms at 300 chats), so saves are
   * debounced by a second, but never postponed past CACHE_SAVE_MAX_WAIT_MS.
   */
  private queueCacheSave(): void {
    if (!this.cacheEnabled) return;
    this.clearCacheSaveTimer();
    const now = Date.now();
    this.firstUnsavedChangeAt ??= now;
    const delay = Math.max(0, Math.min(this.cacheSaveDelayMs, this.firstUnsavedChangeAt + Math.max(this.cacheSaveDelayMs, CACHE_SAVE_MAX_WAIT_MS) - now));
    this.cacheSaveTimer = setTimeout(() => {
      this.cacheSaveTimer = null;
      this.enqueueCacheWrite();
    }, delay);
  }

  private enqueueCacheWrite(): void {
    if (!this.cacheEnabled) return;
    this.firstUnsavedChangeAt = null;
    const snapshot = snapshotWhatsAppUiState(this.state.whatsapp);
    this.cacheWrites = this.cacheWrites.then(
      () => saveWhatsAppCache(this.cacheFile, snapshot),
      () => saveWhatsAppCache(this.cacheFile, snapshot),
    ).then(() => {
      // Only confirmed sends wait for the cache; most saves have none, and
      // indexing every cached message for them cost as much as the save.
      const removable = [...this.outboxEntries].filter(([, send]) =>
        send.confirmedIds.size === send.messageIds.length && send.confirmedMessages.length > 0);
      if (!removable.length) return;
      const key = (message: WhatsAppMessage) => `${canonicalWhatsAppJid(this.state.whatsapp, message.chatId)}\u0000${message.id}`;
      const persistedByChat = new Map<string, Set<string>>();
      const persisted = (message: WhatsAppMessage): boolean => {
        const chatId = canonicalWhatsAppJid(this.state.whatsapp, message.chatId);
        let ids = persistedByChat.get(chatId);
        if (!ids) {
          ids = new Set(Object.entries(snapshot.messagesByChatId)
            .filter(([snapshotChatId]) => canonicalWhatsAppJid(this.state.whatsapp, snapshotChatId) === chatId)
            .flatMap(([, messages]) => messages.map(key)));
          persistedByChat.set(chatId, ids);
        }
        return ids.has(key(message));
      };
      for (const [id, send] of removable) {
        if (!send.confirmedMessages.every(persisted)) continue;
        removeWhatsAppOutgoingSend(this.outboxDirectory, id);
        this.outboxEntries.delete(id);
      }
    }).catch((error) => {
      if (!this.cacheEnabled) return;
      setNotice(this.state, `Could not save the WhatsApp chat cache: ${safeErrorMessage(error)}`, "warning", { statusLine: true, chat: false });
      this.scheduleRender();
    });
  }

  private async flushCacheSave(): Promise<void> {
    if (this.cacheSaveTimer) {
      this.clearCacheSaveTimer();
      this.enqueueCacheWrite();
    }
    await this.cacheWrites;
  }

  private clearCacheSaveTimer(): void {
    if (!this.cacheSaveTimer) return;
    clearTimeout(this.cacheSaveTimer);
    this.cacheSaveTimer = null;
  }
}
