/**
 * record — Discord terminal client bootstrap.
 */

// Must stay the first import: demo mode redirects config paths and the network.
import "./demo/bootstrap";
import { join } from "node:path";
import { submitCurrentBuffer, validateAndMaybeSave, type AppEffects } from "./actions";
import { AsyncWorkQueue } from "./asyncwork";
import { visiblePanels } from "./panels";
import { startPerfTrace, tracePerfFrame, tracePerfInput } from "./perftrace";
import { installTerminalOutput, terminalInteractiveBacklog, terminalOutputBacklog, whenInteractiveOutputWritten, whenTerminalOutputBelow, writeTerminalBulk, writeTerminalBulkTransfer } from "./terminaloutput";
import { killTrackedChildProcesses, trackedChildProcessCount } from "./childprocesses";
import { flushDataCacheSync } from "./datacache";
import { customEmojiImages, replaceCustomEmojiTokens } from "./customemoji";
import { configDir, configPath, loadConfig, loadSavedLogins, saveConfig, type ImageDisplayMode } from "./config";
import { DEFAULT_LOCAL_GAIN_DB, DEFAULT_NOISE_SUPPRESSION_MODE, REMOTE_USER_VOLUME_STEP_PERCENT, normalizeGainDb, normalizeParticipantVolumes, parseNoiseSuppressionMode, type NoiseSuppressionMode, type ParticipantVolumes } from "./volume";
import { acceptAutocomplete, cycleAutocomplete, dismissAutocomplete, handleAutocompleteArrow, tryPathComplete, updateAutocomplete } from "./autocomplete";
import { LOADING_FRAMES } from "./loading";
import {
  displayCursor,
  getInputLines,
  handleEditorKey,
  promptRowLimit,
  PROMPT_PREFIX_WIDTH,
  replaceEditorText,
  resetEditor,
} from "./editor";
import {
  ensureHistoryCursorVisible,
  enterHistoryShiftJkUp,
  handleHistoryVimKey,
  jumpHistoryCursorToMessage,
  jumpHistoryCursorToReplyTarget,
  placeHistoryCursorAtVisibleBottom,
  replyTargetAtHistoryCursor,
  scrollHistoryPageWithCursor,
  scrollHistoryViewportSticky,
  scrollHistoryWithCursor,
} from "./historycursor";
import { handleHistorySelectionQuoteKey } from "./historyselection";
import { findTimelineChannel, setActiveChannelEntry, setChannelList } from "./channels";
import { imageExtension, readClipboardImages, type ClipboardImageAttachment } from "./imageclipboard";
import { inlineImageHasShape, inlineImageId, inlineImagePreviewPixelBounds, inlineImageShape, inlineImageSourcesForMessage, inlineImagesDrawable, isImageAttachment, nextInlineImageId, inlineImageSourcesNearView, inlineImageViewAnchor, inlineImageViewDistance, inlineImageViewMovedRows, inlineImageViewOffset, prepareInlineImage, prepareInlineImageBytes, shouldLoadInlineImage, type InlineChatImageLoading, type InlineChatImageReady, type InlineImagePrepareOptions, type InlineImagePrepareReport, type InlineImageViewAnchor } from "./inlineimage";
import { InlineImageCache, inlineImageCacheKey, InlinePreviewDiskCache } from "./inlineimagecache";
import { discordAttachmentProxyRequest, proxiedAttachment } from "./discordmedia";
import { GifPlayer } from "./gifplayer";
import { installTtyStats, KeyLatencyProbe, writeMedia } from "./ttystats";
import { mediaStreamPlan, probeMedia, runMediaStream } from "./mediastream";
import { formatPlayback, ViewerVideo } from "./videoviewer";
import { encodeVideoStream, videoEncoders, VideoStreamDiskCache, type VideoStream } from "./videostream";
import { ansiColorToRgb } from "./terminalcolors";
import { handleImageModalKey, handleVideoModalKey, imageModalPixelBounds, openImageModalState, upgradeImageModal, type ImageModalState } from "./imagemodal";
import { copyToClipboard } from "./editor-clipboard";
import { attachmentAtHistoryCursor, embedVideoAtHistoryCursor, forwardedOriginAtHistoryCursor, inlineImageBodyAttachmentAtHistoryCursor, openableTargetAtHistoryCursor, threadChannelAtHistoryCursor } from "./historyopenable";
import type { EmbedVideoTarget } from "./embeds";
import { parseInput, PasteBuffer, type KeyEvent, type MouseEvent } from "./input";
import { handleMouseEvent } from "./mouse";
import { TerminalClipboardClient, TerminalControlBuffer } from "./terminalclipboard";
import { TerminalGraphicsClient } from "./terminalgraphics";
import { resolveAction, shiftJkRoute, resolveNavigationAction } from "./keybinds";
import {
  jumpMemberListSelectionToEdge,
  jumpMemberListSelectionToVisibleEdge,
  jumpMemberListSelectionToVisibleMiddle,
  MEMBER_LIST_WIDTH,
  memberListViewportRows,
  moveMemberListSelection,
  moveMemberListSelectionShiftJk,
  scrollMemberListSelection,
  scrollMemberListSelectionLine,
} from "./memberlist";
import { formatByteSize } from "./messageparts";
import { channelNotificationCounts, guildNotificationCounts, nextChannelNotification } from "./notifications";
import { cancelPromptReaction, handlePromptPrefixBackspace } from "./promptbackspace";
import { clearPrompt, restoreReactionDraft } from "./promptstate";
import { beginReactionComposer } from "./reactionprompt";
import { configuredQuickReaction, DEFAULT_QUICK_REACTION, handleQuickReactionKey, resetQuickReaction } from "./quickreactions";
import { SYNCHRONIZED_UPDATES_QUERY, invalidateFrame, parseSynchronizedUpdatesReport } from "./frame";
import { render, setInlineImageUploads } from "./render";
import {
  ackCurrentChannelIfAtBottom,
  adjustSelectedVoiceMemberVolume,
  adjustVoiceMemberVolume,
  bootstrapReadOnlyClient,
  canDeleteGuildChannel,
  canWatchVoiceMemberStream,
  currentAppGatewaySessionId,
  disconnectAppGateway,
  ensureCurrentServerCommands,
  disconnectMemberListGateway,
  deleteMessage,
  focusThreadChannel,
  loadChannelMessageLocation,
  loadChannelMessages,
  loadChannelMessagesAround,
  loadGuildChannels,
  loadLatestChannelMessages,
  loadNewerChannelMessages,
  loadOlderChannelMessages,
  moveSelectedGuildOrder,
  persistSidebarFolderExpansion,
  persistSidebarFolders,
  removeSessionChannel,
  removeSessionGuild,
  restoreCachedSessionPreview,
  sendCurrentChannelVoiceMessage,
  setTrackedVoiceMemberServerDeafened,
  setTrackedVoiceMemberServerMuted,
  startCurrentVoiceCall,
  syncCurrentServerCommandAutocomplete,
  syncMemberListForCurrentChannel,
  isWatchingVoiceMemberStream,
  toggleVoiceMemberMute,
  toggleSelectedGuildMute,
  toggleSelectedPrivateConversationPin,
  voiceMemberModerationContext,
  voiceMemberVolume,
  watchCurrentStream,
  setProviderOn,
} from "./session";
import { renderStatusLine } from "./statusline";
import {
  activateSelectedEntry,
  getSelectedSidebarEntry,
  jumpSidebarSelectionToEdge,
  jumpSidebarSelectionToVisibleEdge,
  handleSidebarPromptKey,
  handleSidebarSearchBarKey,
  jumpSidebarSelectionToVisibleMiddle,
  jumpToSidebarSearchMatch,
  enterSidebarFolder,
  leaveSidebarFolder,
  moveSidebarSelection,
  moveSidebarSelectionOut,
  openSidebarCommandBar,
  openSidebarCreateFolderPrompt,
  openSidebarMoveItemsPrompt,
  openSidebarRenameFolderPrompt,
  openSidebarSearchBar,
  revealSidebarChannel,
  scrollSidebarSelection,
  scrollSidebarSelectionLine,
  setSidebarGuilds,
  sidebarChannelsForGuild,
  toggleSidebarVisualSelection,
  unwrapSelectedSidebarFolder,
  moveSidebarSelectionToNextAnyNotification,
  moveSidebarSelectionToNextCategory,
  moveSidebarSelectionToNextDirectMessage,
  moveSidebarSelectionToNextGuild,
  moveSidebarSelectionToPrevAnyNotification,
  moveSidebarSelectionToPrevCategory,
  moveSidebarSelectionToPrevDirectMessage,
  moveSidebarSelectionToPrevGuild,
  moveSidebarSelectionShiftJk,
  SIDEBAR_WIDTH,
  sidebarViewportRows,
  type SidebarPreferences,
  parseRecentChats,
  sidebarVisibility,
  type SidebarVisibilityOptions,
} from "./sidebar";
import { createChannelActionModal, createServerActionModal, createVoiceMemberActionModal, handleServerActionModalKey, type ServerAction } from "./serveractions";
import {
  createInitialState,
  cycleFocus,
  focusHistory,
  focusPrompt,
  focusSidebar,
  setNotice,
} from "./state";
import {
  disableBracketedPaste,
  disableClipboardPasteEvents,
  disableKittyKeyboard,
  disableMouse,
  enterAlt,
  enableBracketedPaste,
  enableClipboardPasteEvents,
  enableKittyKeyboard,
  enableMouse,
  hideCursor,
  leaveAlt,
  resetCursorColor,
  queryClipboardPasteEvents,
  setStGraphicsCells,
  setCursorColor,
  showCursor,
} from "./terminal";
import { disposeInlineTerminalImages, handleInlineTerminalImageResponse, parseTerminalCellSize, queryTerminalCellSize, terminalImageNotFoundId } from "./terminalimage";
import { SidebarIconUnavailableError, sidebarIconTerminalOwner, sidebarIcons } from "./sidebaricons";
import { dmAuthorColor, theme } from "./theme";
import { clearTimeline, clearTimelineInlineImageStates, removeTimelineInlineImageStates, setTimelineGifsPlay, hasActiveTimelineCall, invalidateTimelineLayout, hasLoadingInlineTimelineImage, moveTimelineScroll, removeTimelineInlineImageState, renderTimelineLines, setTimelineInlineImageState, setTimelineImageAutoShow, setTimelineImageDetails, setTimelineRenderContext, setTimelineTerminalCellSize, shouldLoadNewerMessages, shouldLoadOlderMessages, startLoadingNewerMessages, startLoadingOlderMessages } from "./timeline";
import { acceptDiscordInvite, banGuildMember, createGuildInvite, deleteChannel, DiscordCaptchaRequiredError, disconnectGuildMemberFromVoice, discordInviteCodeFromUrl, DIRECT_MESSAGES_GUILD_ID, DIRECT_MESSAGES_GUILD_NAME, isForumChannel, isGuildVoiceChannel, isThreadChannel, kickGuildMember, leaveGuild, setGuildMemberServerDeafen, setGuildMemberServerMute, summarizeDiscordMessageReplyPreview, type DiscordInviteJoinResult, type DiscordMessage, type DiscordMessageAttachment } from "./discord";
import { isFixedTopLevelGuildId, isWhatsAppChannelId, whatsappGuild, WHATSAPP_GUILD_ID, isProviderOn, turnedOffRootIds, type ChatProvider } from "./chatproviders";
import { debugLog } from "./debuglog";
import { formatTypingUsers, getTypingUsers, pruneTypingState } from "./typing";
import { normalizeToken } from "./token";
import {
  downloadAttachment,
  downloadableOpenableUrlFilename,
  downloadOpenableUrl,
  openTargetDetached,
  shouldDownloadTargetBeforeOpen,
  type AttachmentDownloadOptions,
  type AttachmentDownloadProgress,
} from "./openable";
import { createVoiceMessageController } from "./voice-message-controller";
import { WhatsAppController } from "./whatsapp/controller";
import { InstagramController } from "./instagram/controller";
import { isTimelineNearBottom } from "./timeline";
import { INSTAGRAM_GUILD_ID, instagramGuild, isInstagramChannelId, isExternalChannelId } from "./chatproviders";
import { handleLoginModalKey } from "./whatsapp/loginmodal";
import { applyTuiStartingState, captureTuiStartingState, loadTuiStartingState, saveTuiStartingState, withoutTurnedOffRoots } from "./startingstate";
import { StartingStateRestorer } from "./startuprestore";
import {
  SMOOTH_SCROLL_OFF,
  SMOOTH_SCROLL_ON,
  SMOOTH_SCROLL_QUERY,
  IMAGE_CLIP_QUERY,
  parseImageClipReport,
  SmoothScroller,
  markRelayout,
  markScrollIntent,
  parseSmoothScrollReport,
  setSmoothScroller,
  smoothScrollerFor,
} from "./smoothscroll";

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("record needs an interactive TTY.");
  process.exit(1);
}

let initialToken: string | null = null;
let initialShowHiddenChannels = false;
let initialSidebarPreferences: SidebarPreferences = {};
let initialImageDisplayMode: ImageDisplayMode = "show";
let initialImageDetails = false;
let initialNoiseSuppression: NoiseSuppressionMode = DEFAULT_NOISE_SUPPRESSION_MODE;
let initialMicGainDb = DEFAULT_LOCAL_GAIN_DB;
let initialParticipantVolumes: ParticipantVolumes = {};
let initialSavedLogins: Record<string, string> = {};
let initialQuickReactionEmoji = DEFAULT_QUICK_REACTION;
let initialScrollRegions = true;
const startupWarnings: string[] = [];

try {
  const config = loadConfig();
  initialToken = config.token ? normalizeToken(config.token) : null;
  initialShowHiddenChannels = config.channels?.showHidden === true;
  initialSidebarPreferences = {
    folderView: config.sidebar?.folders === "navigate" ? "navigate" : "tree",
    arrows: config.sidebar?.arrows === "show" ? "show" : "hide",
    recentChats: parseRecentChats(config.sidebar?.recentChats),
    hiddenRootIds: turnedOffRootIds(config.providers),
  };
  initialImageDisplayMode = config.images?.mode === "hide" ? "hide" : "show";
  initialImageDetails = config.images?.details === true;
  initialNoiseSuppression = parseNoiseSuppressionMode(config.audio?.noiseSuppression) ?? DEFAULT_NOISE_SUPPRESSION_MODE;
  initialMicGainDb = normalizeGainDb(config.audio?.micGainDb ?? DEFAULT_LOCAL_GAIN_DB);
  initialParticipantVolumes = normalizeParticipantVolumes(config.audio?.participantVolumes);
  initialQuickReactionEmoji = configuredQuickReaction(config.quickReactionEmoji);
  initialScrollRegions = config.scrollRegions !== false;
} catch (error) {
  const err = error as NodeJS.ErrnoException;
  if (err.code !== "ENOENT") {
    startupWarnings.push(`Could not load config: ${err.message}`);
  }
}

try {
  initialSavedLogins = loadSavedLogins();
} catch (error) {
  const err = error as NodeJS.ErrnoException;
  if (err.code !== "ENOENT") {
    startupWarnings.push(`Could not load saved logins: ${err.message}`);
  }
}

const savedStartingState = withoutTurnedOffRoots(loadTuiStartingState(), new Set(initialSidebarPreferences.hiddenRootIds));
const state = createInitialState(initialToken, configPath(), initialSavedLogins, { showHiddenChannels: initialShowHiddenChannels, sidebar: initialSidebarPreferences, imageDisplayMode: initialImageDisplayMode, imageDetails: initialImageDetails, noiseSuppression: initialNoiseSuppression, micGainDb: initialMicGainDb, participantVolumes: initialParticipantVolumes, quickReactionEmoji: initialQuickReactionEmoji, scrollRegions: initialScrollRegions });
setSidebarGuilds(state.sidebar, [
  { id: DIRECT_MESSAGES_GUILD_ID, name: DIRECT_MESSAGES_GUILD_NAME, icon: null },
  whatsappGuild(),
  instagramGuild(),
]);
if (startupWarnings.length > 0) {
  setNotice(state, startupWarnings.join("\n"), "warning");
}

const LOADING_INTERVAL_MS = 80;
/** Image downloads at once per provider: WhatsApp media goes through its worker, CDNs take a few. */
const INLINE_IMAGE_FETCH_CONCURRENCY = { whatsapp: 3, instagram: 4, discord: 4 } as const;
/** Image conversions at once (ffmpeg, CPU-bound). */
const INLINE_IMAGE_CONVERT_CONCURRENCY = 2;
const OPEN_NOTICE_MS = 1200;
const COPIED_INVITE_NOTICE_MS = 1800;

let running = true;
let terminalReady = false;
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let loadingTimer: ReturnType<typeof setInterval> | null = null;
let terminalGraphicsCells = false;
let terminalClipboardClient: TerminalClipboardClient | null = null;
let terminalControlBuffer: TerminalControlBuffer | null = null;
let terminalGraphicsClient: TerminalGraphicsClient | null = null;
/** RECORD_PERF_PROBE=1: key-to-terminal latency in the debug log (ttystats.ts). */
const keyLatencyProbe = process.env.RECORD_PERF_PROBE === "1"
  ? new KeyLatencyProbe((data) => { if (terminalReady) process.stdout.write(data); }, (event, fields) => debugLog(event, fields))
  : null;
let nextInlineImageRequestId = 0;
// Both serve the image nearest the view first, judged when a slot frees.
const inlineImageFetchQueues = {
  whatsapp: new AsyncWorkQueue(INLINE_IMAGE_FETCH_CONCURRENCY.whatsapp),
  instagram: new AsyncWorkQueue(INLINE_IMAGE_FETCH_CONCURRENCY.instagram),
  discord: new AsyncWorkQueue(INLINE_IMAGE_FETCH_CONCURRENCY.discord),
};
/** Loads waiting for a download slot, by attachment id; dropped when the view leaves them far behind. */
const queuedInlineImageFetches = new Map<string, { channelId: string | null; messageId: string; requestId: number }>();
const inlineImageConvertQueue = new AsyncWorkQueue(INLINE_IMAGE_CONVERT_CONCURRENCY);
// Viewer work has its own bounded lane, ahead of background thumbnail queues.
const inlineImageModalLoadQueue = new AsyncWorkQueue(1);
const inlineImageCache = new InlineImageCache();
let inlinePreviewDiskCacheInstance: InlinePreviewDiskCache | null = null;
/** GIFs playing in place where the terminal plays st video (gifplayer.ts). */
let gifPlayer: GifPlayer | null = null;
/** Animated pictures shown so far: what each animates, and in which chat. */
const animatedSources = new Map<string, { attachment: DiscordMessageAttachment; channelId: string | null }>();
let gifStreamCacheInstance: VideoStreamDiskCache | null = null;
/** GIF encodes at once (ffmpeg, CPU-bound; remuxes are quick). */
const gifEncodeQueue = new AsyncWorkQueue(1);
/** Created on first use: the config directory is known by then (demo mode included). */
function inlinePreviewDiskCache(): InlinePreviewDiskCache {
  return inlinePreviewDiskCacheInstance ??= new InlinePreviewDiskCache(join(configDir(), "image-cache", "previews"));
}

function gifStreamCache(): VideoStreamDiskCache {
  return gifStreamCacheInstance ??= new VideoStreamDiskCache(join(configDir(), "image-cache", "videos"));
}

/** The chat's background as #rrggbb (what a transparent GIF is laid on), black when unknown. */
function chatBackgroundHex(): string {
  const rgb = ansiColorToRgb(theme.appBg ?? "", 48);
  return rgb ? `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}` : "#000000";
}

function urlIdentity(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
}

/**
 * A GIF's stream at its still's size: from disk, or downloaded and encoded
 * (an H.264 mp4 is only remuxed).
 */
async function loadGifStream(attachment: DiscordMessageAttachment, channelId: string | null, width: number, height: number): Promise<VideoStream | null> {
  const animation = attachment.animation;
  if (!animation) return null;
  const source: DiscordMessageAttachment = animation === "self" ? attachment : {
    id: `${attachment.id}:animation`,
    cacheKey: `animation:${urlIdentity(animation.url)}`,
    filename: animation.filename,
    contentType: animation.contentType,
    size: 0,
    url: animation.url,
  };
  const identity = animation === "self" ? `${attachment.cacheKey ?? attachment.id}:${urlIdentity(attachment.url)}` : `animation:${urlIdentity(animation.url)}`;
  const background = chatBackgroundHex();
  const key = gifStreamCache().key(identity, width, height, background);
  const started = performance.now();
  const cached = await gifStreamCache().get(key);
  if (cached) {
    debugLog("video.load", { source: "disk", ms: Math.round(performance.now() - started), packets: cached.packets.length });
    return cached;
  }
  const downloaded = isWhatsAppChannelId(channelId)
    ? await whatsAppController.downloadAttachment(source)
    : isInstagramChannelId(channelId)
      ? await instagramController.downloadAttachment(source)
      : await downloadAttachment(source);
  if (!downloaded.ok || !downloaded.path) {
    debugLog("video.load", { source: "failed", error: downloaded.error ?? "download failed" });
    return null;
  }
  const fetchMs = Math.round(performance.now() - started);
  const path = downloaded.path;
  const encoders = await videoEncoders();
  const encodeStart = performance.now();
  const stream = await gifEncodeQueue.enqueue(() => encodeVideoStream(path, { maxWidth: width, maxHeight: height, encoders, background }));
  if (stream) void gifStreamCache().set(key, stream);
  debugLog("video.load", {
    source: downloaded.cached ? "disk-original" : "network",
    fetchMs,
    encodeMs: Math.round(performance.now() - encodeStart),
    remuxed: stream?.remuxed ?? null,
    packets: stream?.packets.length ?? 0,
    bytes: stream ? stream.packets.reduce((sum, packet) => sum + packet.data.length, 0) : 0,
    width: stream?.width ?? 0,
    height: stream?.height ?? 0,
  });
  return stream;
}

/** Offer the GIFs the frame just drawn to the player (after the frame: its commands follow the frame). */
function updateInlineVideos(): void {
  // The viewer closed some other way (a channel switch, a reset): its video and sound stop too.
  if (viewerVideo && state.imageModal !== viewerVideo.modal) closeVideoViewer();
  if (!gifPlayer?.isSupported()) return;
  const candidates = [];
  for (const { attachmentId, rows } of state.inlineVideoView) {
    const image = state.timeline.inlineImages[attachmentId];
    const origin = animatedSources.get(attachmentId);
    if (image?.phase !== "ready" || !origin) continue;
    candidates.push({
      key: attachmentId,
      visibility: rows,
      width: image.pixelWidth,
      height: image.pixelHeight,
      load: () => loadGifStream(origin.attachment, origin.channelId, image.pixelWidth, image.pixelHeight),
    });
  }
  gifPlayer.update(candidates);
}

function syncTerminalGraphicsCells(): void {
  const modal = state.whatsapp.loginModal;
  const enabled = Boolean(modal?.phase === "qr" && modal.qr);
  if (enabled === terminalGraphicsCells) return;
  terminalGraphicsCells = enabled;
  if (terminalReady && process.env.TERM?.startsWith("st")) {
    process.stdout.write(setStGraphicsCells(enabled));
  }
}

function stopLoadingAnimation(): void {
  if (!loadingTimer) return;
  clearInterval(loadingTimer);
  loadingTimer = null;
}

function hasActiveLoadingIndicator(): boolean {
  return state.notice.loading
    || state.auth.status === "loading"
    || state.sidebar.loading
    || Boolean(state.sidebar.loadingGuildId)
    || Object.values(state.sidebar.providerStatusByGuildId).some(status => status.loading)
    || state.memberList.loading
    || state.channelList.loading
    || state.timeline.loading
    || state.timeline.loadingOlder
    || state.timeline.loadingNewer
    || hasLoadingInlineTimelineImage(state.timeline)
    || Boolean(state.whatsapp.loginModal && state.whatsapp.loginModal.phase !== "qr" && state.whatsapp.loginModal.phase !== "error")
    || hasActiveTimelineCall(state.timeline)
    || Boolean(state.voiceCall)
    || typingIndicatorVisible();
}

/**
 * Typing dots animate in the open chat's typing row and beside sidebar rows.
 * Typing in other chats with the sidebar closed draws nothing, so it must not
 * keep the 80 ms frame timer running (expired entries are pruned on render).
 */
function typingIndicatorVisible(): boolean {
  const byChannelId = state.typing.byChannelId;
  if (Object.keys(byChannelId).length === 0) return false;
  if (visiblePanels(state).sidebar) return true;
  const channelId = state.timeline.channelId ?? state.channelList.activeChannelId;
  return Boolean(channelId && byChannelId[channelId]?.length);
}

function syncLoadingAnimation(): void {
  if (!hasActiveLoadingIndicator()) {
    state.loadingFrameIndex = 0;
    stopLoadingAnimation();
    return;
  }

  if (loadingTimer) return;
  loadingTimer = setInterval(() => {
    if (!hasActiveLoadingIndicator()) {
      state.loadingFrameIndex = 0;
      stopLoadingAnimation();
      return;
    }

    state.loadingFrameIndex = (state.loadingFrameIndex + 1) % LOADING_FRAMES.length;
    pruneTypingState(state.typing);
    scheduleRender();
  }, LOADING_INTERVAL_MS);
}

/**
 * Frames are at least this far apart (120 Hz, the Mac's ProMotion rate).
 * A change after a quiet spell draws at once instead of after a fixed 16 ms
 * delay, which every key used to wait for; bursts still coalesce.
 */
const MIN_FRAME_INTERVAL_MS = 8;
let lastFrameAt = -Infinity;

function scheduleRender(): void {
  syncTerminalGraphicsCells();
  syncLoadingAnimation();
  if (renderTimer) return;
  // Always a timer, even with no wait: changes made in the same turn (several
  // input events, a batch of gateway messages) land in one frame.
  const wait = Math.max(0, lastFrameAt + MIN_FRAME_INTERVAL_MS - performance.now());
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderFrame();
  }, wait);
}

/**
 * Frames wait while the terminal is this far behind (an image or video still
 * going through): the next frame then draws the latest state once, instead of
 * a queue of stale frames the terminal would have to parse first.
 */
const FRAME_BACKLOG_LIMIT_BYTES = 64 * 1024;
let frameWaitingForTerminal = false;

/**
 * A frame is held at most this long: GIF packets keep the terminal busy
 * continuously, and the screen must still follow keys while they play.
 */
const FRAME_BACKLOG_MAX_WAIT_MS = 100;
let frameHeldSince: number | null = null;

function renderFrame(): void {
  const now = performance.now();
  if (terminalInteractiveBacklog() > FRAME_BACKLOG_LIMIT_BYTES
    && (frameHeldSince === null || now - frameHeldSince < FRAME_BACKLOG_MAX_WAIT_MS)) {
    frameHeldSince ??= now;
    if (frameWaitingForTerminal) return;
    frameWaitingForTerminal = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancel = (): void => {};
    const release = (): void => {
      if (!frameWaitingForTerminal) return;
      frameWaitingForTerminal = false;
      if (timer) clearTimeout(timer);
      cancel();
      if (running) renderFrame();
    };
    timer = setTimeout(release, FRAME_BACKLOG_MAX_WAIT_MS - (now - frameHeldSince) + 1);
    // The writer thread runs concurrently: this may release at once.
    cancel = whenTerminalOutputBelow(FRAME_BACKLOG_LIMIT_BYTES, release);
    return;
  }
  frameHeldSince = null;
  const started = performance.now();
  lastFrameAt = started;
  // Pictures that load by themselves near the view hold their box from their first frame.
  setTimelineImageAutoShow(state.timeline,
    state.imageDisplayMode === "show" && inlineImagesDrawable(terminalGraphicsClient?.isSupported()),
    state.inlineImageHiddenAttachmentIds);
  render(state);
  keyLatencyProbe?.frameWritten();
  // A picture in view that was let go came back from memory or disk at once
  // (a jump landed on it): draw it in this frame rather than its empty box.
  const rerendered = autoShowVisibleInlineImages();
  if (rerendered) render(state);
  updateInlineVideos();
  scheduleSmoothScrollFrame();
  const ms = performance.now() - started;
  if (ms >= SLOW_RENDER_MS) {
    debugLog("render.slow", { ms: Math.round(ms), lines: state.historyLines.length, images: Object.keys(state.timeline.inlineImages).length, rerendered });
  }
  tracePerfFrame(ms, { lines: state.historyLines.length, rerendered }, whenInteractiveOutputWritten);
}

/** Frames slower than this go to the debug log (a frame budget is 16 ms). */
const SLOW_RENDER_MS = 50;

function renderImmediately(): void {
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
  renderFrame();
}

/** RECORD_SMOOTH_SCROLL=off: never ask for st's mode 2032 (testing). */
const smoothScrollAllowed = process.env.RECORD_SMOOTH_SCROLL !== "off";
/** RECORD_IMAGE_CLIP=off: ignore st's image clip regions (testing the crop path). */
const imageClipAllowed = process.env.RECORD_IMAGE_CLIP !== "off";
/** st reported image clip regions (DECRQM ? 2033); applies to the scroller once it exists. */
let imageClipSupported = false;
let smoothScrollTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * While a smooth scroll moves, lay out each row it is about to cross: st
 * draws every frame of the glide itself, so Record wakes only when the next
 * row is due (no polling) and sends one small region-scroll frame per row.
 */
function scheduleSmoothScrollFrame(): void {
  const smooth = smoothScrollerFor(state);
  // Every frame may have changed the glide (a new input): plan the wake anew.
  if (smoothScrollTimer) {
    clearTimeout(smoothScrollTimer);
    smoothScrollTimer = null;
  }
  if (!smooth) return;
  const due = smooth.frameDueIn();
  if (due === null) return;
  // A glide is going: its frames come before GIF bytes.
  gifPlayer?.noteInteraction();
  if (due <= 0) {
    renderImmediately();
    return;
  }
  smoothScrollTimer = setTimeout(() => {
    smoothScrollTimer = null;
    if (!running || smoothScrollerFor(state) !== smooth) return;
    if (smooth.needsLayout()) {
      renderImmediately();
      return;
    }
    scheduleSmoothScrollFrame();
  }, due);
}

let voiceMessageController: ReturnType<typeof createVoiceMessageController> | null = null;

function clearNoticeLater(text: string, delayMs: number): void {
  setTimeout(() => {
    if (!running || state.notice.text !== text) return;
    setNotice(state, "", "muted");
    scheduleRender();
  }, delayMs);
}

function showTransientNotice(text: string, delayMs = OPEN_NOTICE_MS): void {
  setNotice(state, text, "muted", { loading: true, chat: false });
  scheduleRender();
  clearNoticeLater(text, delayMs);
}

function formatAttachmentDownloadProgress(progress: AttachmentDownloadProgress): string {
  const received = formatByteSize(progress.receivedBytes) || "0 B";
  if (progress.totalBytes !== null && progress.totalBytes > 0) {
    const percent = Math.max(0, Math.min(100, Math.floor((progress.receivedBytes / progress.totalBytes) * 100)));
    return `${percent}% (${received} / ${formatByteSize(progress.totalBytes)})`;
  }
  return received;
}

function showAttachmentDownloadProgress(filename: string, progress: AttachmentDownloadProgress): void {
  setNotice(state, `Downloading ${filename}… ${formatAttachmentDownloadProgress(progress)}`, "muted", { loading: true, chat: false });
  scheduleRender();
}

function currentInlineImageRequest(requestId: number): InlineChatImageLoading | null {
  return Object.values(state.timeline.inlineImages)
    .find((image): image is InlineChatImageLoading => image.phase === "loading" && image.requestId === requestId)
    ?? null;
}

function availableInlineImageId(attachmentId: string, preferred: number): number {
  const used = new Map(
    Object.values(state.timeline.inlineImages)
      .filter((image): image is InlineChatImageReady => image.phase === "ready")
      .map((image) => [image.imageId, image.attachmentId]),
  );
  let candidate = preferred;
  while (used.has(candidate) && used.get(candidate) !== attachmentId) {
    candidate = nextInlineImageId(candidate);
  }
  return candidate;
}

function setInlineImageError(attachment: InlineChatImageLoading, error: string): void {
  setTimelineInlineImageState(state.timeline, {
    phase: "error",
    attachmentId: attachment.attachmentId,
    filename: attachment.filename,
    sourceUrl: attachment.sourceUrl,
    requestId: attachment.requestId,
    error,
  });
  scheduleRender();
}

/**
 * How much an image load is wanted now: rows between its message and the
 * drawn view (0 in view). Loads asked for by hand (no message) come first.
 */
function inlineImageLoadPriority(messageId: string | undefined): number {
  if (!messageId) return -1;
  const layout = state.chatMouseLayout;
  if (!layout) return 0;
  return inlineImageViewDistance(state.historyMessageBounds, messageId, layout.firstLine, layout.bodyRows);
}

/** Pictures loaded ahead of the view in the direction it moves (or two screens, if more), and behind it. */
const INLINE_IMAGE_AHEAD_PICTURES = 12;
const INLINE_IMAGE_AHEAD_SCREENS = 2;
const INLINE_IMAGE_BEHIND_PICTURES = 4;
/** How far the lookahead looks for pictures at most, in screens. */
const INLINE_IMAGE_LOOKAHEAD_MAX_SCREENS = 12;
/** Rows above and below the view the last lookahead reached; loads past them by a screen are dropped. */
let inlineImageReach = { above: Infinity, below: Infinity };

/**
 * A queued load the view has left behind: more than a screen past the
 * farthest picture the lookahead now takes on its side (asked for again if
 * the view comes back).
 */
function inlineImageLoadOutOfReach(messageId: string): boolean {
  const layout = state.chatMouseLayout;
  if (!layout) return false;
  const offset = inlineImageViewOffset(state.historyMessageBounds, messageId, layout.firstLine, layout.bodyRows);
  const margin = Math.max(1, layout.bodyRows);
  return offset < 0 ? -offset > inlineImageReach.above + margin : offset > inlineImageReach.below + margin;
}

/** A GIF's still: remember what it animates; the player plays it in place. */
function animatedReady(attachment: DiscordMessageAttachment, channelId: string | null): { animated?: true } {
  if (!attachment.animation) return {};
  animatedSources.set(attachment.id, { attachment, channelId });
  return { animated: true };
}

/** Start loading a picture; true when it is ready at once (from memory, or from disk for one in view). */
function startInlineAttachmentImage(attachment: DiscordMessageAttachment, messageId?: string): boolean {
  const existing = state.timeline.inlineImages[attachment.id];
  if (existing && existing.sourceUrl === attachment.url && existing.phase !== "waiting") return false;
  if (existing) removeTimelineInlineImageState(state.timeline, attachment.id);

  state.inlineImageHiddenAttachmentIds.delete(attachment.id);
  const requestId = ++nextInlineImageRequestId;
  const channelId = state.timeline.channelId;
  const previewBounds = inlineImagePreviewPixelBounds(
    state.timeline.terminalCellWidthPixels,
    state.timeline.terminalCellHeightPixels,
  );
  const cacheKey = inlineImageCacheKey(attachment, previewBounds);
  const provider = isWhatsAppChannelId(channelId) ? "whatsapp" : isInstagramChannelId(channelId) ? "instagram" : "discord";
  const requestedAt = performance.now();
  // Loaded by itself near the view (not asked for by hand): may be let go far from it.
  if (messageId) inlineImageOrigins.set(attachment.id, { channelId, messageId, attachment, cacheKey, previewBounds });
  else inlineImageOrigins.delete(attachment.id);
  let cached = inlineImageCache.get(cacheKey);
  let source = "memory";
  // One in view that was let go comes back in this frame, not after a frame of its empty box.
  if (!cached && messageId && inlineImageLoadPriority(messageId) === 0 && inlinePreviewDiskCache().has(attachment, previewBounds)) {
    cached = inlinePreviewDiskCache().getSync(attachment, previewBounds) ?? undefined;
    if (cached) {
      source = "preview-disk";
      inlineImageCache.set(cacheKey, cached);
    }
  }
  if (cached) {
    debugLog("image.load", { provider, source, ms: 0, previewBytes: cached.pngBase64.length, width: cached.pixelWidth, height: cached.pixelHeight });
    setTimelineInlineImageState(state.timeline, {
      phase: "ready",
      attachmentId: attachment.id,
      filename: attachment.filename,
      sourceUrl: attachment.url,
      requestId,
      imageId: availableInlineImageId(attachment.id, inlineImageId(attachment)),
      ...cached,
      ...animatedReady(attachment, channelId),
    });
    scheduleRender();
    return true;
  }
  setTimelineInlineImageState(state.timeline, {
    phase: "loading",
    attachmentId: attachment.id,
    filename: attachment.filename,
    sourceUrl: attachment.url,
    requestId,
  });
  scheduleRender();

  // A successful send removes temporary upload entries before a busy queue
  // necessarily starts this job. Retain the bytes with the queued request.
  const local = state.localAttachmentImages[attachment.id];
  const priority = () => inlineImageLoadPriority(messageId);
  const current = () => (running && state.timeline.channelId === channelId ? currentInlineImageRequest(requestId) : null);
  /** Still asked for, and still near enough to be worth the work now. */
  const wanted = (): boolean => {
    const request = current();
    if (!request) return false;
    if (messageId && inlineImageLoadOutOfReach(messageId)) {
      removeTimelineInlineImageState(state.timeline, request.attachmentId);
      debugLog("image.dropped", { provider, count: 1 });
      scheduleRender();
      return false;
    }
    return true;
  };
  const timing: Record<string, unknown> = { provider };
  const report: InlineImagePrepareReport = {};
  void (async () => {
    try {
      // Another occurrence may have prepared this source while this one waited.
      let prepared = inlineImageCache.get(cacheKey);
      if (!prepared && !local) {
        // Converted in an earlier session, or before the memory cache let it go.
        const diskStart = performance.now();
        prepared = await inlinePreviewDiskCache().get(attachment, previewBounds) ?? undefined;
        if (prepared) {
          timing.source = "preview-disk";
          timing.fetchMs = Math.round(performance.now() - diskStart);
        }
      }
      if (prepared) {
        timing.source ??= "memory";
      } else if (local) {
        timing.source = "local";
      } else {
        // Discord: a copy scaled to the preview from its media proxy, asked
        // for as the web client does; the original if that fails in any way.
        const proxy = provider === "discord"
          ? discordAttachmentProxyRequest(attachment, previewBounds.maxPixelWidth, previewBounds.maxPixelHeight)
          : null;
        const sources = proxy ? [proxiedAttachment(attachment, proxy), attachment] : [attachment];
        for (const [index, source] of sources.entries()) {
          const fallback = index < sources.length - 1 ? sources[index + 1] : undefined;
          if (messageId) queuedInlineImageFetches.set(attachment.id, { channelId, messageId, requestId });
          const downloaded = await inlineImageFetchQueues[provider].enqueue(async () => {
            if (queuedInlineImageFetches.get(attachment.id)?.requestId === requestId) queuedInlineImageFetches.delete(attachment.id);
            if (!wanted()) return null;
            timing.queueMs ??= Math.round(performance.now() - requestedAt);
            const fetchStart = performance.now();
            const result = isWhatsAppChannelId(channelId)
              ? await whatsAppController.downloadAttachment(source)
              : isInstagramChannelId(channelId)
                ? await instagramController.downloadAttachment(source)
                : await downloadAttachment(source);
            timing.fetchMs = Math.round(performance.now() - fetchStart) + (typeof timing.fetchMs === "number" ? timing.fetchMs : 0);
            timing.source = result.cached ? "disk" : "network";
            return result;
          }, priority);
          if (!downloaded) return;
          if (!downloaded.ok || !downloaded.path) {
            if (fallback) {
              timing.proxyFallback = downloaded.error ?? "download failed";
              continue;
            }
            const request = current();
            if (!request) return;
            if (downloaded.retryWhenConnected) {
              setTimelineInlineImageState(state.timeline, { ...request, phase: "waiting" });
              scheduleRender();
              return;
            }
            setInlineImageError(request, downloaded.error ?? "unknown download error");
            return;
          }
          const path = downloaded.path;
          try {
            prepared = await inlineImageConvertQueue.enqueue(async () => {
              if (!current()) return undefined;
              const convertStart = performance.now();
              const result = await prepareInlineImage(path, previewBounds, report);
              timing.convertMs = Math.round(performance.now() - convertStart);
              return result;
            }, priority);
          } catch (error) {
            if (!fallback) throw error;
            timing.proxyFallback = error instanceof Error ? error.message : String(error);
            continue;
          }
          if (prepared && source !== attachment) timing.proxied = `${proxy!.width}x${proxy!.height}`;
          break;
        }
        if (prepared) void inlinePreviewDiskCache().set(attachment, previewBounds, prepared);
      }
      if (!prepared && local) {
        prepared = await inlineImageConvertQueue.enqueue(async () => {
          if (!current()) return undefined;
          const convertStart = performance.now();
          const result = await prepareInlineImageBytes(Buffer.from(local.base64, "base64"), previewBounds, report);
          timing.convertMs = Math.round(performance.now() - convertStart);
          return result;
        }, priority);
      }
      if (!prepared) return;
      if (report.sourceBytes !== undefined) timing.sourceBytes = report.sourceBytes;
      if (report.converted !== undefined) timing.converted = report.converted;

      // Finish warming the cache even if the user left while this job ran.
      // Only the current request may publish UI state below.
      inlineImageCache.set(cacheKey, prepared);
      const request = current();
      if (!request) return;
      setTimelineInlineImageState(state.timeline, {
        phase: "ready",
        attachmentId: request.attachmentId,
        filename: request.filename,
        sourceUrl: request.sourceUrl,
        requestId,
        imageId: availableInlineImageId(
          request.attachmentId,
          inlineImageId({ id: request.attachmentId, url: request.sourceUrl }),
        ),
        ...prepared,
        ...animatedReady(attachment, channelId),
      });
      debugLog("image.load", {
        ...timing,
        previewBytes: prepared.pngBase64.length,
        width: prepared.pixelWidth,
        height: prepared.pixelHeight,
        totalMs: Math.round(performance.now() - requestedAt),
      });
      scheduleRender();
    } catch (error) {
      const request = current();
      if (!request) return;
      const message = error instanceof Error ? error.message : String(error);
      debugLog("inline_image.prepare_failed", { attachmentId: request.attachmentId, filename: request.filename, error: message });
      setInlineImageError(request, message);
    }
  })();
  return false;
}

function toggleInlineAttachmentImage(attachment: DiscordMessageAttachment): boolean {
  // Without Kitty graphics the caller opens it with the configured opener.
  if (!isImageAttachment(attachment) || !inlineImagesDrawable(terminalGraphicsClient?.isSupported())) return false;

  const existing = state.timeline.inlineImages[attachment.id];
  if (existing?.phase === "ready" || existing?.phase === "loading" || existing?.phase === "waiting") {
    removeTimelineInlineImageState(state.timeline, attachment.id);
    if (state.imageDisplayMode === "show") state.inlineImageHiddenAttachmentIds.add(attachment.id);
    scheduleRender();
    return true;
  }

  if (existing) removeTimelineInlineImageState(state.timeline, attachment.id);
  state.inlineImageHiddenAttachmentIds.delete(attachment.id);
  startInlineAttachmentImage(attachment);
  return true;
}

/** The drawn pictures of the message holding `attachmentId`, in order (an album). */
function viewerAlbum(attachmentId: string): DiscordMessageAttachment[] {
  const message = state.timeline.messages.find((entry) => inlineImageSourcesForMessage(entry).some((source) => source.id === attachmentId));
  if (!message) return [];
  return inlineImageSourcesForMessage(message).filter((source) => isImageAttachment(source)
    && state.timeline.inlineImages[source.id]?.phase === "ready" && state.timeline.inlineImages[source.id]?.sourceUrl === source.url);
}

/** h / l in the viewer: the previous or next picture of the same message. */
function stepInlineImageModal(by: 1 | -1): void {
  const current = state.imageModal?.attachmentId;
  if (!current) return;
  const album = viewerAlbum(current);
  const index = album.findIndex((source) => source.id === current);
  const next = index >= 0 ? album[index + by] : undefined;
  if (next) openInlineImageModal(next);
}

function openInlineImageModal(attachment: DiscordMessageAttachment): boolean {
  if (!isImageAttachment(attachment)) return false;
  const existing = state.timeline.inlineImages[attachment.id];
  if (existing?.phase !== "ready") return false;
  const requestId = ++nextInlineImageRequestId;
  const channelId = state.timeline.channelId;
  const sourceUrl = attachment.url;
  // Reuse resident preview pixels immediately, at the final viewer size, without
  // waiting behind background thumbnail downloads/conversions.
  const album = viewerAlbum(attachment.id);
  const modal = {
    ...openImageModalState(attachment, existing),
    attachmentId: attachment.id,
    ...(album.length > 1 ? { album: { index: album.findIndex((source) => source.id === attachment.id), count: album.length } } : {}),
  };
  state.imageModal = modal;
  scheduleRender();
  const isCurrent = () => running && state.imageModal === modal
    && state.timeline.channelId === channelId
    && state.timeline.inlineImages[attachment.id]?.sourceUrl === sourceUrl;
  // Full colour at the most pixels the viewer can show on this screen, not the source's.
  const viewerBounds = {
    preserveSourceResolution: true,
    ...imageModalPixelBounds(state.rows, state.cols, state.timeline.terminalCellWidthPixels, state.timeline.terminalCellHeightPixels),
  };
  void upgradeImageModal(modal, () => inlineImageModalLoadQueue.enqueue(async () => {
    if (!isCurrent()) return existing;
    const local = state.localAttachmentImages[attachment.id];
    let prepared: Awaited<ReturnType<typeof prepareInlineImage>>;
    const report: InlineImagePrepareReport = {};
    const fetchStart = performance.now();
    let fetchMs = 0;
    let viewerProxy: string | undefined;
    if (local) {
      prepared = await prepareInlineImageBytes(Buffer.from(local.base64, "base64"), viewerBounds, report);
    } else if (isWhatsAppChannelId(channelId) || isInstagramChannelId(channelId)) {
      const downloaded = isWhatsAppChannelId(channelId)
        ? await whatsAppController.downloadAttachment(attachment)
        : await instagramController.downloadAttachment(attachment);
      if (!downloaded.ok || !downloaded.path) throw new Error(downloaded.error ?? "unknown download error");
      fetchMs = performance.now() - fetchStart;
      prepared = await prepareInlineImage(downloaded.path, viewerBounds, report);
    } else {
      // Discord: the media proxy's copy at the viewer's size, as the web
      // client's viewer asks for it; the original if that fails.
      const proxy = discordAttachmentProxyRequest(attachment, viewerBounds.maxPixelWidth, viewerBounds.maxPixelHeight);
      let fromProxy: Awaited<ReturnType<typeof prepareInlineImage>> | null = null;
      if (proxy) {
        try {
          const downloaded = await downloadAttachment(proxiedAttachment(attachment, proxy));
          if (downloaded.ok && downloaded.path) {
            fetchMs = performance.now() - fetchStart;
            fromProxy = await prepareInlineImage(downloaded.path, viewerBounds, report);
          }
        } catch {
          fromProxy = null;
        }
      }
      if (fromProxy) {
        prepared = fromProxy;
      } else {
        const downloaded = await downloadAttachment(attachment);
        if (!downloaded.ok || !downloaded.path) throw new Error(downloaded.error ?? "unknown download error");
        fetchMs = performance.now() - fetchStart;
        prepared = await prepareInlineImage(downloaded.path, viewerBounds, report);
      }
      if (proxy) viewerProxy = fromProxy ? `${proxy.width}x${proxy.height}` : "fallback";
    }
    debugLog("image.viewer", {
      fetchMs: Math.round(fetchMs),
      convertMs: Math.round(performance.now() - fetchStart - fetchMs),
      converted: report.converted,
      sourceBytes: report.sourceBytes,
      previewBytes: prepared.pngBase64.length,
      width: prepared.pixelWidth,
      height: prepared.pixelHeight,
      ...(viewerProxy ? { proxied: viewerProxy } : {}),
    });

    const modalAttachmentId = `modal:${attachment.id}`;
    return {
      phase: "ready",
      attachmentId: modalAttachmentId,
      filename: attachment.filename,
      sourceUrl,
      requestId,
      imageId: availableInlineImageId(
        modalAttachmentId,
        inlineImageId({ id: modalAttachmentId, url: sourceUrl }),
      ),
      ...prepared,
    };
  }), isCurrent).catch((error) => {
    debugLog("inline_image.modal_failed", {
      attachmentId: attachment.id,
      filename: attachment.filename,
      error: error instanceof Error ? error.message : String(error),
    });
  }).finally(() => { if (isCurrent()) scheduleRender(); });
  return true;
}

/** Queued downloads the view has left behind go before they take a slot, so a long fling queues no backlog. */
function dropInlineImageLoadsOutOfReach(channelId: string | null): void {
  let dropped = 0;
  for (const [attachmentId, queued] of queuedInlineImageFetches) {
    if (queued.channelId !== channelId) {
      queuedInlineImageFetches.delete(attachmentId);
      continue;
    }
    if (!inlineImageLoadOutOfReach(queued.messageId)) continue;
    queuedInlineImageFetches.delete(attachmentId);
    const existing = state.timeline.inlineImages[attachmentId];
    if (existing?.phase === "loading" && existing.requestId === queued.requestId) {
      removeTimelineInlineImageState(state.timeline, attachmentId);
      dropped += 1;
    }
  }
  if (dropped > 0) {
    debugLog("image.dropped", { count: dropped });
    scheduleRender();
  }
}

/** Pictures that came into view this chat visit, and since when the unready ones wait there. */
const inlineImageSight = {
  channelId: null as string | null,
  seen: new Set<string>(),
  /** Since when, and whether it had been seen ready before (it was let go, or failed to come back in time). */
  waiting: new Map<string, { since: number; again: boolean }>(),
};

/**
 * Debug log: how long each picture sat in view before it was drawn
 * ("image.seen", waitMs 0 when it was ready on arrival), the stutter that
 * loading ahead of the view is for. A picture seen before that shows its
 * empty box again (it was let go and did not come back in time) is logged
 * again with `again`.
 */
function noteInlineImagesInView(visible: readonly DiscordMessageAttachment[]): void {
  if (state.imageDisplayMode !== "show") return;
  const channelId = state.timeline.channelId;
  if (inlineImageSight.channelId !== channelId) {
    inlineImageSight.channelId = channelId;
    inlineImageSight.seen.clear();
    inlineImageSight.waiting.clear();
  }
  const provider = isWhatsAppChannelId(channelId) ? "whatsapp" : isInstagramChannelId(channelId) ? "instagram" : "discord";
  const now = performance.now();
  const inView = new Set<string>();
  for (const attachment of visible) {
    if (state.inlineImageHiddenAttachmentIds.has(attachment.id)) continue;
    inView.add(attachment.id);
    const ready = state.timeline.inlineImages[attachment.id]?.phase === "ready";
    if (inlineImageSight.seen.has(attachment.id)) {
      if (!ready && !inlineImageSight.waiting.has(attachment.id)) inlineImageSight.waiting.set(attachment.id, { since: now, again: true });
      continue;
    }
    inlineImageSight.seen.add(attachment.id);
    if (ready) debugLog("image.seen", { provider, waitMs: 0 });
    else inlineImageSight.waiting.set(attachment.id, { since: now, again: false });
  }
  for (const [id, { since, again }] of inlineImageSight.waiting) {
    const phase = state.timeline.inlineImages[id]?.phase;
    if (phase === "ready" || phase === "error" || !inView.has(id)) {
      inlineImageSight.waiting.delete(id);
      debugLog("image.seen", {
        provider,
        waitMs: Math.round(now - since),
        ...(again ? { again: true } : {}),
        ...(phase === "ready" ? {} : phase === "error" ? { failed: true } : { left: true }),
      });
    }
  }
}

/** Where each picture that loaded by itself came from, so one far from the view can be let go. */
const inlineImageOrigins = new Map<string, {
  channelId: string | null;
  messageId: string;
  attachment: DiscordMessageAttachment;
  cacheKey: string;
  previewBounds: InlineImagePrepareOptions;
}>();
/** Loaded pictures within this many screens of the view (or of the lookahead's reach) stay in memory. */
const INLINE_IMAGE_KEEP_SCREENS = 2;
/** At most one release (one re-layout) per this long, so a fling lets pictures go in batches. */
const INLINE_IMAGE_RELEASE_INTERVAL_MS = 500;
let lastInlineImageReleaseAt = 0;

/**
 * Let go of loaded pictures far from the view: past two screens and past the
 * lookahead on their side, by another half screen so the edge does not churn.
 * Only those that come back as they were: a box of the same size (their shape
 * was known) and a preview in memory or on disk, a millisecond or two away,
 * which the lookahead asks for again well before they are in view.
 */
function releaseFarInlineImages(channelId: string | null): void {
  const layout = state.chatMouseLayout;
  const now = performance.now();
  if (!layout || now - lastInlineImageReleaseAt < INLINE_IMAGE_RELEASE_INTERVAL_MS) return;
  lastInlineImageReleaseAt = now;
  const screen = Math.max(1, layout.bodyRows);
  const keepAbove = Math.max(INLINE_IMAGE_KEEP_SCREENS * screen, inlineImageReach.above) + Math.ceil(screen / 2);
  const keepBelow = Math.max(INLINE_IMAGE_KEEP_SCREENS * screen, inlineImageReach.below) + Math.ceil(screen / 2);
  const release: string[] = [];
  let keptBytes = 0;
  for (const image of Object.values(state.timeline.inlineImages)) {
    if (image.phase !== "ready") continue;
    const origin = inlineImageOrigins.get(image.attachmentId);
    const offset = origin?.channelId === channelId
      ? inlineImageViewOffset(state.historyMessageBounds, origin.messageId, layout.firstLine, layout.bodyRows)
      : 0;
    const far = Number.isFinite(offset) && (offset < 0 ? -offset > keepAbove : offset > keepBelow);
    const shape = origin ? inlineImageShape(origin.attachment) : null;
    if (!origin || !far || !shape || !inlineImageHasShape(shape, image) || image.sourceUrl !== origin.attachment.url
      || state.localAttachmentImages[image.attachmentId]
      || !(inlineImageCache.has(origin.cacheKey) || inlinePreviewDiskCache().has(origin.attachment, origin.previewBounds))) {
      keptBytes += image.pngBase64.length;
      continue;
    }
    release.push(image.attachmentId);
  }
  if (release.length === 0) return;
  removeTimelineInlineImageStates(state.timeline, release);
  debugLog("image.released", { count: release.length, keptBytes });
}

/** Which way the chat view last moved through the content (up, toward older, on opening a chat). */
const inlineImageTravel = {
  channelId: null as string | null,
  anchor: null as InlineImageViewAnchor | null,
  direction: "up" as "up" | "down",
};

/** Load what is in and near view; true when a picture in view became ready at once (draw it again now). */
function autoShowVisibleInlineImages(): boolean {
  if (!running) return false;
  // The rows actually drawn (smooth scrolling lays them out ahead of the
  // logical offset; following the bottom has no numeric offset).
  const layout = state.chatMouseLayout;
  const viewStart = layout?.firstLine ?? state.timeline.scrollOffset;
  const viewRows = layout?.bodyRows ?? timelinePageSize();
  const bounds = state.historyMessageBounds;
  const channelId = state.timeline.channelId;
  if (inlineImageTravel.channelId !== channelId) {
    inlineImageTravel.channelId = channelId;
    inlineImageTravel.direction = "up";
    inlineImageOrigins.clear();
  } else if (inlineImageTravel.anchor) {
    const moved = inlineImageViewMovedRows(bounds, inlineImageTravel.anchor, viewStart);
    if (moved) inlineImageTravel.direction = moved < 0 ? "up" : "down";
  }
  inlineImageTravel.anchor = inlineImageViewAnchor(bounds, viewStart);
  // In view first, then ahead in the direction of travel and a few behind, nearest first.
  const screen = Math.max(1, viewRows);
  const near = inlineImageSourcesNearView(state.timeline.messages, bounds, viewStart, viewRows, {
    direction: inlineImageTravel.direction,
    aheadPictures: INLINE_IMAGE_AHEAD_PICTURES,
    aheadRows: INLINE_IMAGE_AHEAD_SCREENS * screen,
    behindPictures: INLINE_IMAGE_BEHIND_PICTURES,
    maxRows: INLINE_IMAGE_LOOKAHEAD_MAX_SCREENS * screen,
  });
  inlineImageReach = near.reach;
  dropInlineImageLoadsOutOfReach(channelId);
  releaseFarInlineImages(channelId);
  const attachments = [...near.visible, ...near.nearby];
  const visibleIds = new Set(near.visible.map((attachment) => attachment.id));
  let readyInView = false;
  let started = 0;
  for (const attachment of attachments) {
    if (state.inlineImageHiddenAttachmentIds.has(attachment.id)) continue;
    const existing = state.timeline.inlineImages[attachment.id];
    if (!shouldLoadInlineImage(existing, attachment.url, state.imageDisplayMode === "show",
      !isWhatsAppChannelId(state.timeline.channelId) || whatsAppController.isConnected,
      inlineImagesDrawable(terminalGraphicsClient?.isSupported()))) continue;
    if (startInlineAttachmentImage(attachment, near.messageIds.get(attachment.id)) && visibleIds.has(attachment.id)) readyInView = true;
    started += 1;
  }
  noteInlineImagesInView(near.visible);
  if (started > 0) debugLog("image.prefetch", { started, inView: near.visible.length, ahead: near.nearby.length });
  return readyInView;
}

function downloadAndOpenTarget(target: string): void {
  const filename = downloadableOpenableUrlFilename(target);
  setNotice(state, `Downloading ${filename}…`, "muted", { loading: true, chat: false });
  scheduleRender();

  void (async () => {
    const downloaded = await downloadOpenableUrl(target, {
      onProgress: (progress) => {
        if (!running) return;
        showAttachmentDownloadProgress(filename, progress);
      },
    });
    if (!running) return;
    if (!downloaded.ok || !downloaded.path) {
      setNotice(state, `Could not open ${filename}: ${downloaded.error ?? "unknown error"}`, "warning");
      scheduleRender();
      return;
    }

    const openNotice = downloaded.cached
      ? `Opening cached ${filename}…`
      : `Opening ${filename}…`;
    if (!openTargetDetached(downloaded.path)) {
      setNotice(state, `Could not open ${filename}: No opener configured for ${downloaded.path}.`, "warning");
      scheduleRender();
    } else {
      showTransientNotice(openNotice);
    }
  })();
}

function inviteJoinLabel(result: DiscordInviteJoinResult): string {
  if (result.guildName) return `“${result.guildName}”`;
  if (result.guildId) return `server ${result.guildId}`;
  return `invite ${result.code}`;
}

function showInviteNotice(text: string, tone: "muted" | "warning" = "muted", loading = false): void {
  setNotice(state, text, tone, { loading, statusLine: true, chat: false });
  scheduleRender();
}

function openInviteInBrowserForCaptcha(target: string, code: string): void {
  debugLog("invite.join.captcha_open_browser", { code });
  if (openTargetDetached(target)) {
    showInviteNotice(`Captcha required for invite ${code}; opening in browser…`, "warning");
  } else {
    showInviteNotice(`Captcha required for invite ${code}, but no browser opener is configured.`, "warning");
  }
}

function joinDiscordInviteTarget(target: string, code: string): void {
  const token = state.auth.savedToken;
  if (!token) {
    showInviteNotice("Login first with /login <token|username> to join Discord invites.", "warning");
    return;
  }

  const sessionId = currentAppGatewaySessionId(token);
  debugLog("invite.join.start", { code, hasSessionId: Boolean(sessionId) });
  showInviteNotice(`Joining Discord invite ${code}…`, "muted", true);
  void (async () => {
    try {
      const result = await acceptDiscordInvite(token, target, { sessionId });
      if (!running) return;
      debugLog("invite.join.success", {
        code: result.code,
        guildId: result.guildId,
        channelId: result.channelId,
      });
      showInviteNotice(`Joined ${inviteJoinLabel(result)}. Refreshing servers…`, "muted", true);
      bootstrapSession(token);
    } catch (error) {
      if (!running) return;
      const message = error instanceof Error ? error.message : String(error);
      debugLog("invite.join.error", { code, error: message });
      if (error instanceof DiscordCaptchaRequiredError) {
        openInviteInBrowserForCaptcha(target, code);
        return;
      }
      showInviteNotice(`Could not join Discord invite ${code}: ${message}`, "warning");
    }
  })();
}

function applyThemeCursor(): void {
  if (theme.cursorColor) process.stdout.write(setCursorColor(theme.cursorColor));
}

function bootstrapSession(token: string): void {
  void (async () => {
    // bootstrapReadOnlyClient applies account caches synchronously before its
    // first REST await. Restore and revalidate the visible channel in parallel
    // with the slower top-level guild/DM hydration.
    const bootstrap = bootstrapReadOnlyClient(state, token, { scheduleRender });
    await restorePendingStartingState(token, { deferUnavailableGuild: true });
    await bootstrap;
    // A cold cache has no guild metadata to validate the target against. Retry
    // once the authoritative guild list has arrived.
    await restorePendingStartingState(token);
  })().catch((error) => {
    debugLog("starting_state.restore_failed", { error: error instanceof Error ? error.message : String(error) });
  });
}

function isPromptTyping(): boolean {
  return state.panelFocus === "chat" && state.chatFocus === "prompt" && state.editor.mode === "insert";
}

function syncPromptAutocomplete(): void {
  if (isPromptTyping()) {
    updateAutocomplete(state);
    if (state.editor.buffer.trimStart().startsWith("/")) {
      ensureCurrentServerCommands(state, { scheduleRender });
      syncCurrentServerCommandAutocomplete(state, { scheduleRender });
    }
  } else {
    state.autocomplete = null;
    state.serverCommands.autocomplete = null;
  }
}

function focusPromptInsert(append = false): void {
  focusPrompt(state, append);
  syncPromptAutocomplete();
  scheduleRender();
}

function tokenOrWarn(): string | null {
  const token = state.auth.savedToken;
  if (!token) {
    setNotice(state, "Login first with /login <token|username>.", "warning");
    scheduleRender();
    return null;
  }
  return token;
}

function timelineContentWidth(): number {
  const panels = visiblePanels(state);
  const sidebarW = panels.sidebar ? SIDEBAR_WIDTH : 0;
  const memberListW = panels.memberList ? MEMBER_LIST_WIDTH : 0;
  const mainW = Math.max(1, state.cols - sidebarW - memberListW);
  return Math.max(1, mainW - 2);
}

function timelinePageSize(): number {
  const panels = visiblePanels(state);
  const sidebarW = panels.sidebar ? SIDEBAR_WIDTH : 0;
  const memberListW = panels.memberList ? MEMBER_LIST_WIDTH : 0;
  const mainW = Math.max(1, state.cols - sidebarW - memberListW);
  const statusHeight = renderStatusLine(state, mainW).height;
  const bottomStatusRows = statusHeight > 0 ? statusHeight + 1 : 0;
  const imageIndicatorRows = state.pendingImages.length > 0 ? 1 : 0;
  const maxInputWidth = Math.max(1, mainW - PROMPT_PREFIX_WIDTH);
  const input = getInputLines(
    state.editor.buffer,
    displayCursor(state.editor),
    maxInputWidth,
    promptRowLimit(state.rows - 3 - bottomStatusRows - imageIndicatorRows),
    state.editor.scroll,
  );
  const inputRowCount = Math.max(1, input.lines.length);
  const promptSeparatorRow = Math.max(3, state.rows - inputRowCount - bottomStatusRows - imageIndicatorRows);
  const activeTypingUsers = getTypingUsers(
    state.typing,
    state.channelList.activeChannelId ?? state.timeline.channelId,
    state.auth.user?.id ?? null,
  );
  const typingRowCount = formatTypingUsers(activeTypingUsers) ? 1 : 0;
  return Math.max(1, promptSeparatorRow - 3 - typingRowCount);
}

function maybeLoadOlderHistory(): void {
  if (isInstagramChannelId(state.timeline.channelId)) {
    if (shouldLoadOlderMessages(state.timeline)) instagramController.loadOlder();
    return;
  }
  const token = state.auth.savedToken;
  const channelId = state.timeline.channelId;
  if (isWhatsAppChannelId(channelId)) {
    if (shouldLoadOlderMessages(state.timeline)) whatsAppController.loadOlderHistory();
    return;
  }
  if (!token || !channelId || !shouldLoadOlderMessages(state.timeline)) return;

  startLoadingOlderMessages(state.timeline);
  scheduleRender();
  void loadOlderChannelMessages(state, token, channelId, timelineContentWidth(), { scheduleRender });
}

function maybeLoadNewerHistory(): void {
  if (isExternalChannelId(state.timeline.channelId)) return;
  const token = state.auth.savedToken;
  const channelId = state.timeline.channelId;
  if (!token || !channelId || !shouldLoadNewerMessages(state.timeline)) return;

  startLoadingNewerMessages(state.timeline);
  scheduleRender();
  void loadNewerChannelMessages(state, token, channelId, { scheduleRender });
}

function scrollTimeline(delta: number): void {
  const before = state.timeline.scrollOffset;
  moveTimelineScroll(state.timeline, delta);
  if (state.timeline.scrollOffset !== before) markScrollIntent(state);
  if (delta <= 0) {
    maybeLoadOlderHistory();
  } else {
    maybeLoadNewerHistory();
  }
  if (isInstagramChannelId(state.timeline.channelId)) {
    if (isTimelineNearBottom(state.timeline.scrollOffset, state.timeline.maxScroll)) instagramController.markActiveRead();
  }
  else ackCurrentChannelIfAtBottom(state);
  scheduleRender();
}

function sidebarVisibilityOptions(): SidebarVisibilityOptions {
  return sidebarVisibility(state);
}

function restorePendingStartingState(
  token: string | null,
  options: { deferUnavailableGuild?: boolean } = {},
): Promise<void> {
  return startingStateRestorer.restore(token, options);
}

/** Rows Ctrl+U/D/B/F page by: the focused list's own height, else the timeline's. */
function focusedPanelPageSize(): number {
  if (state.panelFocus === "sidebar" && state.sidebar.open) return Math.max(1, sidebarViewportRows(state.rows, state.sidebar));
  if (state.panelFocus === "memberlist" && state.memberList.open) return Math.max(1, memberListViewportRows(state.rows));
  return timelinePageSize();
}

function scrollFocusedPanel(delta: number, visibleRows: number, mode: "cursor" | "page" = "cursor"): void {
  if (state.panelFocus === "sidebar" && state.sidebar.open) {
    scrollSidebarSelection(state.sidebar, state.channelList.channels, delta < 0 ? 1 : -1, Math.abs(delta), state.rows, mode, sidebarVisibilityOptions());
    scheduleRender();
    return;
  }

  if (state.panelFocus === "memberlist" && state.memberList.open) {
    scrollMemberListSelection(state.memberList, delta < 0 ? 1 : -1, Math.abs(delta), state.rows, mode);
    scheduleRender();
    return;
  }

  if (state.chatFocus === "history") {
    const dir = delta < 0 ? 1 : -1;
    if (mode === "page") {
      scrollHistoryPageWithCursor(state, dir, Math.abs(delta), visibleRows);
    } else {
      scrollHistoryWithCursor(state, dir, Math.abs(delta), visibleRows);
    }
    if (delta <= 0) maybeLoadOlderHistory();
    if (delta > 0) maybeLoadNewerHistory();
    scheduleRender();
    return;
  }

  scrollTimeline(delta);
}

function scrollFocusedPanelLine(delta: number): void {
  if (state.panelFocus === "sidebar" && state.sidebar.open) {
    scrollSidebarSelectionLine(state.sidebar, state.channelList.channels, delta < 0 ? 1 : -1, state.rows, sidebarVisibilityOptions());
    scheduleRender();
    return;
  }

  if (state.panelFocus === "memberlist" && state.memberList.open) {
    scrollMemberListSelectionLine(state.memberList, delta < 0 ? 1 : -1, state.rows);
    scheduleRender();
    return;
  }

  if (state.chatFocus === "history") {
    scrollHistoryViewportSticky(state, delta < 0 ? 1 : -1, timelinePageSize());
    if (delta <= 0) maybeLoadOlderHistory();
    if (delta > 0) maybeLoadNewerHistory();
    scheduleRender();
    return;
  }

  scrollTimeline(delta);
}

function jumpToNotification(direction: -1 | 1): void {
  if (!state.sidebar.open) state.sidebar.open = true;
  focusSidebar(state);
  const channelCounts = channelNotificationCounts(state.notifications);
  const guildCounts = guildNotificationCounts(state.notifications, state.channelList.channels);
  if (direction < 0) {
    moveSidebarSelectionToPrevAnyNotification(state.sidebar, state.channelList.channels, channelCounts, guildCounts, sidebarVisibilityOptions());
  } else {
    moveSidebarSelectionToNextAnyNotification(state.sidebar, state.channelList.channels, channelCounts, guildCounts, sidebarVisibilityOptions());
  }
  scheduleRender();
}

function editorHasPendingInput(): boolean {
  return Boolean(
    state.editor.pendingOperator
    || state.editor.pendingOperatorKey
    || state.editor.pendingTextObjectModifier
    || state.editor.pendingKeys
    || state.editor.count !== null
    || state.editor.pendingFind
    || state.editor.pendingReplace,
  );
}

function switchToNextNotification(direction: 1 | -1 = 1): void {
  const focusedGuildId = state.panelFocus === "sidebar" && state.sidebar.open
    ? getSelectedSidebarEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions()).guildId
    : state.sidebar.activeGuildId;
  const target = nextChannelNotification(
    state.notifications,
    state.channelList.activeChannelId,
    focusedGuildId || state.sidebar.activeGuildId,
    direction,
  );
  if (!target) {
    scheduleRender();
    return;
  }

  const knownChannel = sidebarChannelsForGuild(
    state.sidebar,
    state.channelList.channels,
    target.guildId ?? "",
  ).find((channel) => channel.id === target.channelId)
    ?? Object.values(state.sidebar.cachedChannelsByGuildId)
      .flat()
      .find((channel) => channel.id === target.channelId)
    ?? null;
  const guildId = target.guildId ?? knownChannel?.guildId ?? null;
  if (!guildId) {
    scheduleRender();
    return;
  }

  if (guildId === INSTAGRAM_GUILD_ID) {
    revealSidebarChannel(state.sidebar, state.channelList.channels, guildId, target.channelId, sidebarVisibilityOptions());
    instagramController.openChannel(target.channelId);
    return;
  }
  if (guildId === WHATSAPP_GUILD_ID) {
    revealSidebarChannel(state.sidebar, state.channelList.channels, guildId, target.channelId, sidebarVisibilityOptions());
    whatsAppController.openChannel(target.channelId);
    return;
  }

  const token = tokenOrWarn();
  if (!token) return;

  void (async () => {
    let channels = sidebarChannelsForGuild(state.sidebar, state.channelList.channels, guildId);
    if (!channels.some((channel) => channel.id === target.channelId)) {
      await loadGuildChannels(state, token, guildId, effects, { openFirstChannel: false });
      channels = sidebarChannelsForGuild(state.sidebar, state.channelList.channels, guildId);
    }

    if (!channels.some((channel) => channel.id === target.channelId)) {
      scheduleRender();
      return;
    }

    setChannelList(state.channelList, guildId, channels);
    revealSidebarChannel(state.sidebar, state.channelList.channels, guildId, target.channelId, sidebarVisibilityOptions());
    await loadChannelMessages(state, token, target.channelId, effects);
  })();
}

function toggleSidebar(): void {
  state.sidebar.open = !state.sidebar.open;

  if (state.sidebar.open) {
    focusSidebar(state);
  } else {
    state.panelFocus = "chat";
  }

  syncPromptAutocomplete();
  scheduleRender();
}

/** Ctrl+O: show or hide the name rows above inline images; a sticky preference. */
function toggleImageDetails(): void {
  // A re-layout (handleKey marked it): the view keeps its anchor and snaps.
  const show = !state.timeline.showImageDetails;
  setTimelineImageDetails(state.timeline, show);
  try {
    saveConfig({ images: { details: show } });
  } catch (error) {
    debugLog("images.details_save_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  scheduleRender();
}

function toggleMemberList(): void {
  state.memberList.open = !state.memberList.open;
  if (state.memberList.open) {
    syncMemberListForCurrentChannel(state, { scheduleRender });
  } else {
    if (state.panelFocus === "memberlist") {
      state.panelFocus = state.sidebar.open ? "sidebar" : "chat";
    }
  }
  scheduleRender();
}

function selectedHistoryMessage(): DiscordMessage | null {
  const row = state.historyCursor.row;
  const bound = state.historyMessageBounds.find((entry) => row >= entry.start && row < entry.end);
  if (!bound) return null;
  return state.timeline.messages.find((message) => message.id === bound.messageId) ?? null;
}

function exitPinnedMessages(): boolean {
  if (state.timeline.view !== "pinned") return false;
  const token = state.auth.savedToken;
  const channelId = state.timeline.channelId;
  if (token && channelId) {
    void loadChannelMessages(state, token, channelId, { scheduleRender });
  } else {
    scheduleRender();
  }
  return true;
}

function returnToPinnedMessageInChannelHistory(): boolean {
  if (state.timeline.view !== "pinned") return false;

  const message = selectedHistoryMessage();
  if (!message) {
    scheduleRender();
    return true;
  }

  const token = state.auth.savedToken;
  const channelId = state.timeline.channelId;
  if (!token || !channelId) {
    scheduleRender();
    return true;
  }

  if (state.notice.loading && state.notice.text === "Fetching pins...") {
    setNotice(state, "", "muted", { statusLine: false, chat: false });
  }

  void (async () => {
    const loaded = await loadChannelMessagesAround(state, token, channelId, message.id, effects);
    if (!running) return;
    if (loaded) {
      refreshHistorySnapshot();
      jumpHistoryCursorToMessage(state, message.id, timelinePageSize());
    }
    scheduleRender();
  })();
  return true;
}

function refreshHistorySnapshot(): void {
  const guildId = state.channelList.activeChannel?.guildId ?? null;
  const viewerId = guildId === INSTAGRAM_GUILD_ID ? state.instagram.account?.id
    : guildId === WHATSAPP_GUILD_ID ? state.whatsapp.account?.id : state.auth.user?.id;
  setTimelineRenderContext(
    state.timeline,
    viewerId ?? null,
    isFixedTopLevelGuildId(guildId),
    state.guildRolesByGuildId,
    state.memberRoleIdsByGuildId,
    state.memberRoleCacheVersion,
    state.channelList.activeChannel?.guildId ?? null,
  );

  const timelineNotice = state.timeline.messages.length === 0 && state.timeline.channelId === null
    ? state.notice
    : { ...state.notice, chat: false };
  const timeline = renderTimelineLines(state.timeline, timelineContentWidth(), timelinePageSize(), timelineNotice, state.loadingFrameIndex);
  state.historyLineAnchors = timeline.lineAnchors;
  state.historyLines = timeline.allLines;
  state.historyLineBackgrounds = timeline.lineBackgrounds;
  state.historyWrapContinuation = timeline.wrapContinuation;
  state.historyMessageBounds = timeline.messageBounds;
}

function jumpToReplyTargetAtHistoryCursor(): boolean {
  const target = replyTargetAtHistoryCursor(state);
  if (!target) return false;

  if (target.channelId !== state.timeline.channelId) {
    scheduleRender();
    return true;
  }

  if (jumpHistoryCursorToReplyTarget(state, timelinePageSize())) {
    scheduleRender();
    return true;
  }

  // WhatsApp history currently lives in the provider's local sync buffer. A
  // missing quoted message must never fall through to Discord's REST loader.
  if (isExternalChannelId(state.timeline.channelId)) {
    setNotice(state, "That quoted message is not in the loaded history.", "muted", { statusLine: false, chat: true });
    scheduleRender();
    return true;
  }

  const token = state.auth.savedToken;
  const channelId = state.timeline.channelId;
  if (!token || !channelId) {
    scheduleRender();
    return true;
  }

  void (async () => {
    const loaded = await loadChannelMessagesAround(state, token, channelId, target.messageId, effects);
    if (!running) return;
    if (loaded) {
      refreshHistorySnapshot();
      jumpHistoryCursorToMessage(state, target.messageId, timelinePageSize());
    }
    scheduleRender();
  })();
  return true;
}

function jumpToForwardedOriginAtHistoryCursor(): boolean {
  const target = forwardedOriginAtHistoryCursor(state);
  if (!target) return false;

  const token = tokenOrWarn();
  if (!token) return true;

  void (async () => {
    const loaded = await loadChannelMessageLocation(state, token, target, effects);
    if (!running) return;
    if (loaded) {
      refreshHistorySnapshot();
      jumpHistoryCursorToMessage(state, target.messageId, timelinePageSize());
    }
    scheduleRender();
  })();
  return true;
}

function focusThreadAtHistoryCursor(): boolean {
  const target = threadChannelAtHistoryCursor(state);
  if (!target) return false;

  const token = tokenOrWarn();
  if (!token) return true;
  void focusThreadChannel(state, token, target.channelId, effects, target.guildId);
  return true;
}

function jumpToChannelBottom(): void {
  const token = state.auth.savedToken;
  const channelId = state.timeline.channelId;

  state.historyCursorPendingVisibleBottom = true;
  markScrollIntent(state);
  state.timeline.scrollOffset = Number.MAX_SAFE_INTEGER;

  if (!state.timeline.hasNewer || !token || !channelId) {
    placeHistoryCursorAtVisibleBottom(state, timelinePageSize());
    ensureHistoryCursorVisible(state, timelinePageSize());
    scheduleRender();
    return;
  }

  void (async () => {
    const loaded = await loadLatestChannelMessages(state, token, channelId, effects);
    if (!running) return;
    if (loaded) {
      refreshHistorySnapshot();
      placeHistoryCursorAtVisibleBottom(state, timelinePageSize());
      ensureHistoryCursorVisible(state, timelinePageSize());
    }
    scheduleRender();
  })();
  scheduleRender();
}

function summarizeReplyMessage(message: DiscordMessage): string {
  if (message.call || message.type === 3) return "☎ Call";
  return summarizeDiscordMessageReplyPreview(message).slice(0, 160);
}

function attachClipboardImage(image: ClipboardImageAttachment): void {
  if (isInstagramChannelId(state.channelList.activeChannelId ?? state.timeline.channelId)) {
    setNotice(state, "Instagram uploads are not supported.", "warning");
    scheduleRender();
    return;
  }
  const index = state.pendingImages.length + 1;
  // A copied file keeps its own name; pasted image data gets a numbered one.
  const filename = image.filename ?? `image-${index}.${imageExtension(image.mediaType)}`;
  state.pendingImages.push({ ...image, filename });
  setNotice(state, "", "muted");
  focusPrompt(state);
  scheduleRender();
}

function pasteImageFromClipboard(): void {
  const images = readClipboardImages((message) => {
    setNotice(state, message, "warning");
    scheduleRender();
  });
  for (const image of images) attachClipboardImage(image);
}

function showClipboardImageError(message: string): void {
  setNotice(state, message, "warning");
  scheduleRender();
}

function handlePromptBackspacePrefixAction(): boolean {
  const action = handlePromptPrefixBackspace(state);
  if (!action) return false;
  setNotice(state, "", "muted");
  scheduleRender();
  return true;
}

function cancelCurrentAction(): void {
  if (state.reactionComposer) {
    if (!restoreReactionDraft(state)) clearPrompt(state);
    scheduleRender();
    return;
  }
  if (state.reactionTarget && /^\/(?:un)?react(?:\s|$)/.test(state.editor.buffer)) {
    state.reactionComposer = false;
    state.reactionTarget = null;
    resetEditor(state.editor, "", "insert");
    state.autocomplete = null;
    scheduleRender();
    return;
  }
  if (clearPendingMessageDelete()) {
    scheduleRender();
    return;
  }

  if (state.pendingImages.length > 0) {
    state.pendingImages = [];
    scheduleRender();
    return;
  }

  if (state.replyTarget) {
    state.replyTarget = null;
    scheduleRender();
    return;
  }

  if (state.editTarget) {
    state.editTarget = null;
    scheduleRender();
    return;
  }

  if (state.autocomplete) {
    dismissAutocomplete(state);
    scheduleRender();
    return;
  }

  scheduleRender();
}

function replyGuildIdForMessage(message: DiscordMessage): string | null {
  const guildId = message.guildId ?? state.channelList.activeChannel?.guildId ?? null;
  return guildId === DIRECT_MESSAGES_GUILD_ID ? null : guildId;
}

function replyAuthorColor(message: DiscordMessage): string {
  const guildId = state.channelList.activeChannel?.guildId;
  if (!isFixedTopLevelGuildId(guildId)) return "";
  const viewerId = guildId === INSTAGRAM_GUILD_ID ? state.instagram.account?.id
    : guildId === WHATSAPP_GUILD_ID ? state.whatsapp.account?.id : state.auth.user?.id;
  return message.author.id === viewerId ? theme.accent : dmAuthorColor(message.author.id);
}

function selectedMessageCanBeEdited(message: DiscordMessage | null): message is DiscordMessage {
  if (!message) return false;
  if (isExternalChannelId(message.channelId)) return false;
  if (!state.auth.user || message.author.id !== state.auth.user.id) return false;
  if (message.localStatus === "pending" || message.id.startsWith("local:")) return false;
  return true;
}

function clearPendingMessageDelete(): boolean {
  if (!state.messageDeletePending) return false;
  state.messageDeletePending = null;
  return true;
}

function selectedMessageMatchesPendingDelete(message: DiscordMessage): boolean {
  return state.messageDeletePending?.channelId === message.channelId
    && state.messageDeletePending.messageId === message.id;
}

function deleteSelectedHistoryMessage(): void {
  if (state.panelFocus !== "chat" || state.chatFocus !== "history") {
    scheduleRender();
    return;
  }

  const message = selectedHistoryMessage();
  if (!message) {
    scheduleRender();
    return;
  }
  if (isInstagramChannelId(message.channelId) && message.localStatus && message.localStatus !== "pending") {
    // A failed/unconfirmed send is only local: discard it (never resent automatically).
    state.messageDeletePending = null;
    instagramController.discardLocalMessage(message.id);
    scheduleRender();
    return;
  }
  if (isExternalChannelId(message.channelId)) {
    state.messageDeletePending = null;
    setNotice(state, "Deleting external messages is not supported yet.", "warning", { statusLine: false, chat: true });
    scheduleRender();
    return;
  }

  if (!selectedMessageMatchesPendingDelete(message)) {
    state.messageDeletePending = { channelId: message.channelId, messageId: message.id };
    scheduleRender();
    return;
  }

  deleteMessage(state, state.auth.savedToken, message, effects);
}

function startEditSelectedHistoryMessage(): void {
  const message = selectedHistoryMessage();
  if (!selectedMessageCanBeEdited(message)) return;
  restoreReactionDraft(state);
  state.reactionComposer = false;

  state.editTarget = {
    messageId: message.id,
    channelId: message.channelId,
    authorDisplayName: message.author.displayName,
    authorColor: replyAuthorColor(message),
    summary: summarizeReplyMessage(message),
    originalContent: message.content,
    timestamp: message.timestamp,
  };
  state.replyTarget = null;
  state.messageDeletePending = null;
  state.pendingImages = [];
  setNotice(state, "", "muted");
  // The replaced draft stays one `u` away.
  replaceEditorText(state.editor, replaceCustomEmojiTokens(message.content));
  focusPrompt(state);
  syncPromptAutocomplete();
  scheduleRender();
}

function startReplyToSelectedHistoryMessage(mention = true): void {
  if (state.panelFocus !== "chat" || state.chatFocus !== "history") {
    setNotice(state, "Focus history and select a message to reply.", "muted");
    scheduleRender();
    return;
  }

  const message = selectedHistoryMessage();
  if (!message) {
    setNotice(state, "Select a message to reply.", "muted");
    scheduleRender();
    return;
  }
  if (message.localStatus === "pending" || message.id.startsWith("local:")) {
    setNotice(state, "Wait until the message is sent before replying to it.", "warning");
    scheduleRender();
    return;
  }

  if (state.reactionComposer) {
    if (!restoreReactionDraft(state)) clearPrompt(state);
  }
  state.replyTarget = {
    messageId: message.id,
    channelId: message.channelId,
    guildId: replyGuildIdForMessage(message),
    authorId: message.author.id,
    authorDisplayName: message.author.displayName,
    authorColor: replyAuthorColor(message),
    summary: summarizeReplyMessage(message),
    mentionRoleIds: message.mentionRoleIds,
    mentionUsers: message.mentionUsers,
    timestamp: message.timestamp,
    mention: mention && message.author.id !== state.auth.user?.id,
  };
  state.messageDeletePending = null;
  setNotice(state, "", "muted");
  focusPrompt(state);
  syncPromptAutocomplete();
  scheduleRender();
}

function enterHistoryFromPromptShiftK(): void {
  // A prompt visual selection ends; the history starts in normal mode.
  state.editor.mode = "normal";
  focusHistory(state);
  enterHistoryShiftJkUp(state, timelinePageSize());
  state.historyCursorPendingVisibleBottom = false;
  state.historyVisualAnchor = { ...state.historyCursor };
  maybeLoadOlderHistory();
  syncPromptAutocomplete();
  scheduleRender();
}

function toggleHistoryFocus(): void {
  if (state.panelFocus === "chat" && state.chatFocus === "history") {
    focusPrompt(state);
    state.historyCursorPendingVisibleBottom = false;
  } else {
    focusHistory(state);
    placeHistoryCursorAtVisibleBottom(state, timelinePageSize());
    ensureHistoryCursorVisible(state, timelinePageSize());
    state.historyCursorPendingVisibleBottom = true;
  }

  syncPromptAutocomplete();
  scheduleRender();
}

function cyclePanelFocus(direction: 1 | -1): void {
  cycleFocus(state, direction);
  syncPromptAutocomplete();
  scheduleRender();
}

function handleGlobalAction(key: KeyEvent): boolean {
  const context = state.panelFocus === "sidebar" || state.panelFocus === "memberlist" || state.chatFocus === "history"
    ? "navigation"
    : "prompt";
  const action = resolveAction(key, context);
  const normalNotificationShortcut = (action === "notification_next" || action === "notification_prev")
    && key.type === "char" && (key.char === "t" || key.char === "T");
  if (normalNotificationShortcut && (
    state.editor.mode !== "normal"
    || editorHasPendingInput()
    || state.navigationPendingKeys.length > 0
    || (state.panelFocus === "sidebar" && state.sidebar.visualAnchor !== null)
  )) {
    return false;
  }
  if (action && action !== "cancel_action" && !action.startsWith("nav_") && action !== "focus_prompt") {
    state.navigationPendingKeys = "";
    clearPendingMessageDelete();
  }

  switch (action) {
    case "cancel_action":
      cancelCurrentAction();
      return true;
    case "quit":
      cleanup();
      return true;
    case "sidebar_toggle":
      toggleSidebar();
      return true;
    case "focus_cycle_next":
      cyclePanelFocus(1);
      return true;
    case "focus_cycle_prev":
      cyclePanelFocus(-1);
      return true;
    case "focus_history":
      toggleHistoryFocus();
      return true;
    case "member_list_toggle":
      toggleMemberList();
      return true;
    case "scroll_line_up":
      scrollFocusedPanelLine(-1);
      return true;
    case "scroll_line_down":
      scrollFocusedPanelLine(1);
      return true;
    case "scroll_half_up": {
      const amount = Math.floor(focusedPanelPageSize() / 2);
      scrollFocusedPanel(-amount, timelinePageSize());
      return true;
    }
    case "scroll_half_down": {
      const amount = Math.floor(focusedPanelPageSize() / 2);
      scrollFocusedPanel(amount, timelinePageSize());
      return true;
    }
    case "scroll_page_up":
      scrollFocusedPanel(-focusedPanelPageSize(), timelinePageSize(), "page");
      return true;
    case "scroll_page_down":
      scrollFocusedPanel(focusedPanelPageSize(), timelinePageSize(), "page");
      return true;
    case "notification_prev":
      if (normalNotificationShortcut) switchToNextNotification(-1);
      else jumpToNotification(-1);
      return true;
    case "notification_next":
      if (normalNotificationShortcut) switchToNextNotification(1);
      else jumpToNotification(1);
      return true;
    case "paste_image":
      pasteImageFromClipboard();
      return true;
    case "toggle_image_details":
      toggleImageDetails();
      return true;
    case "reply_toggle":
      startReplyToSelectedHistoryMessage();
      return true;
    case "sidebar_next":
    case "sidebar_prev": {
      const route = shiftJkRoute(action, {
        panelFocus: state.panelFocus,
        chatFocus: state.chatFocus,
        insertMode: state.editor.mode === "insert",
        promptPending: editorHasPendingInput(),
      });
      if (route === "pass") return false;
      if (route === "ignore") return true;
      if (route === "enter_history") {
        enterHistoryFromPromptShiftK();
        return true;
      }
      const dir = action === "sidebar_next" ? 1 : -1;
      if (route === "memberlist") {
        moveMemberListSelectionShiftJk(state.memberList, dir, state.rows);
        scheduleRender();
        return true;
      }
      if (!state.sidebar.open) state.sidebar.open = true;
      focusSidebar(state);
      moveSidebarSelectionShiftJk(state.sidebar, state.channelList.channels, dir, state.rows, sidebarVisibilityOptions());
      syncPromptAutocomplete();
      scheduleRender();
      return true;
    }
    default:
      return false;
  }
}

function ensureSidebarEntryGuildLoaded(guildId: string): void {
  if (state.channelList.guildId === guildId && state.channelList.channels.length > 0) return;
  const channels = sidebarChannelsForGuild(state.sidebar, state.channelList.channels, guildId);
  if (channels.length > 0) setChannelList(state.channelList, guildId, channels);
}

function openSelectedServerActionModal(): boolean {
  const selected = getSelectedSidebarEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
  if (selected.guildId === INSTAGRAM_GUILD_ID && selected.kind !== "channel") return false;
  if (selected.kind !== "guild" && selected.kind !== "category" && selected.kind !== "channel" && selected.kind !== "voice-member") return false;
  if (selected.guildId === WHATSAPP_GUILD_ID && selected.kind !== "channel") return false;
  state.navigationPendingKeys = "";
  state.sidebar.visualAnchor = null;
  state.sidebar.pendingDeleteItem = null;
  if (selected.kind === "guild") {
    if (isFixedTopLevelGuildId(selected.guildId)) return false;
    const guild = state.sidebar.guilds.find((candidate) => candidate.id === selected.guildId);
    if (!guild) return false;
    state.sidebar.serverActionModal = createServerActionModal(guild.id, guild.name, Boolean(guild.muted));
  } else if (selected.kind === "voice-member") {
    if (!selected.channelId || !selected.userId) return false;
    const moderation = voiceMemberModerationContext(
      state,
      selected.guildId,
      selected.channelId,
      selected.userId,
    );
    state.sidebar.serverActionModal = createVoiceMemberActionModal({
      guildId: selected.guildId,
      channelId: selected.channelId,
      userId: selected.userId,
      displayName: selected.label,
      muted: selected.self ? Boolean(selected.selfMuted) : Boolean(selected.localMuted),
      volumePercent: selected.self ? null : voiceMemberVolume(state, selected.userId),
      streaming: canWatchVoiceMemberStream(state, selected.channelId, selected.userId),
      watching: isWatchingVoiceMemberStream(selected.channelId, selected.userId),
      ...moderation,
    });
  } else {
    const channel = sidebarChannelsForGuild(state.sidebar, state.channelList.channels, selected.guildId)
      .find((candidate) => candidate.id === selected.id);
    if (!channel) return false;
    state.sidebar.serverActionModal = createChannelActionModal(
      selected.kind,
      selected.guildId,
      selected.id,
      selected.label,
      Boolean(channel.muted),
      {
        canDelete: selected.kind === "channel" && canDeleteGuildChannel(state, selected.guildId, selected.id),
        isThread: isThreadChannel(channel),
      },
    );
  }
  scheduleRender();
  return true;
}

function toggleSelectedMute(): void {
  const selected = getSelectedSidebarEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
  if (selected.guildId === INSTAGRAM_GUILD_ID) {
    if (selected.kind !== "channel" || !instagramController.toggleChatMute(selected.id)) {
      setNotice(state, "Select an Instagram chat to mute or unmute it locally.", "muted", { statusLine: true, chat: false });
      scheduleRender();
    }
    return;
  }
  if (selected.guildId === WHATSAPP_GUILD_ID) {
    if (selected.kind !== "channel" || !whatsAppController.toggleChatMute(selected.id)) {
      setNotice(state, "Select a WhatsApp chat to mute or unmute it.", "muted", { statusLine: true, chat: false });
      scheduleRender();
    }
    return;
  }
  toggleSelectedGuildMute(state, { scheduleRender });
}

function serverActionErrorMessage(error: unknown, fallback: string): string {
  const detail = error instanceof Error ? error.message.trim() : "";
  // HTTP failures are also logged with status and Discord code by discord.ts.
  debugLog("server_action.failed", { action: fallback, error: detail || String(error) });
  return detail ? `${fallback}: ${detail}` : fallback;
}

function runServerModalAction(action: ServerAction): void {
  const modal = state.sidebar.serverActionModal;
  if (!modal || modal.busy) return;
  if (modal.guildId === INSTAGRAM_GUILD_ID) {
    state.sidebar.serverActionModal = null;
    if (action === "toggle_mute" && modal.targetKind === "channel") instagramController.toggleChatMute(modal.targetId);
    scheduleRender();
    return;
  }

  if (action === "toggle_mute" && modal.targetKind === "voice_member") {
    state.sidebar.serverActionModal = null;
    toggleVoiceMemberMute(state, { scheduleRender }, modal.targetId);
    return;
  }

  if (action === "toggle_mute" && modal.guildId === WHATSAPP_GUILD_ID) {
    state.sidebar.serverActionModal = null;
    whatsAppController.toggleChatMute(modal.targetId);
    return;
  }

  if (action === "watch_stream" && modal.targetKind === "voice_member") {
    state.sidebar.serverActionModal = null;
    const streamKey = modal.guildId === DIRECT_MESSAGES_GUILD_ID
      ? `call:${modal.channelId}:${modal.targetId}`
      : `guild:${modal.guildId}:${modal.channelId}:${modal.targetId}`;
    watchCurrentStream(state, { scheduleRender }, streamKey);
    return;
  }

  const token = tokenOrWarn();
  if (!token) return;
  modal.busy = true;
  modal.error = null;
  scheduleRender();

  if (action === "copy_invite") {
    const cachedChannels = sidebarChannelsForGuild(state.sidebar, state.channelList.channels, modal.guildId);
    // A context menu that sits unchanged during the network request feels like
    // the Enter press was missed. Dismiss it immediately and move progress to
    // the status line until the URL is actually on the clipboard.
    state.sidebar.serverActionModal = null;
    setNotice(state, "Copying invite...", "muted", { loading: true, statusLine: true, chat: false });
    scheduleRender();
    void createGuildInvite(token, modal.guildId, cachedChannels).then((inviteUrl) => {
      copyToClipboard(inviteUrl);
      const notice = "Copied server url to clipboard!";
      setNotice(state, notice, "success", { statusLine: true, chat: false });
      clearNoticeLater(notice, COPIED_INVITE_NOTICE_MS);
      scheduleRender();
    }).catch((error) => {
      modal.busy = false;
      modal.error = serverActionErrorMessage(error, "Could not copy invite");
      setNotice(state, "", "muted", { statusLine: true, chat: false });
      if (!state.sidebar.serverActionModal && state.sidebar.guilds.some((guild) => guild.id === modal.guildId)) {
        state.sidebar.serverActionModal = modal;
      }
      scheduleRender();
    });
    return;
  }

  if (action === "toggle_mute") {
    state.sidebar.serverActionModal = null;
    toggleSelectedGuildMute(state, { scheduleRender });
    return;
  }

  const failModalAction = (error: unknown, fallback: string): void => {
    if (state.sidebar.serverActionModal !== modal) return;
    modal.busy = false;
    modal.error = serverActionErrorMessage(error, fallback);
    scheduleRender();
  };

  const finishModalAction = (): void => {
    if (state.sidebar.serverActionModal === modal) state.sidebar.serverActionModal = null;
    scheduleRender();
  };

  if (action === "delete_channel" && (modal.targetKind === "channel" || modal.targetKind === "thread")) {
    void deleteChannel(token, modal.targetId).then(() => {
      if (state.sidebar.serverActionModal === modal) state.sidebar.serverActionModal = null;
      removeSessionChannel(state, { scheduleRender }, modal.targetId, modal.guildId);
      scheduleRender();
    }).catch((error) => failModalAction(
      error,
      modal.targetKind === "thread" ? "Could Not Delete Thread" : "Could Not Delete Channel",
    ));
    return;
  }

  if (modal.targetKind === "voice_member" && modal.channelId) {
    if (action === "toggle_server_mute") {
      const muted = !modal.serverMuted;
      void setGuildMemberServerMute(token, modal.guildId, modal.targetId, muted).then(() => {
        setTrackedVoiceMemberServerMuted(state, modal.channelId!, modal.targetId, muted);
        finishModalAction();
      }).catch((error) => failModalAction(error, `Could Not ${muted ? "Server Mute" : "Server Unmute"}`));
      return;
    }

    if (action === "toggle_server_deafen") {
      const deafened = !modal.serverDeafened;
      void setGuildMemberServerDeafen(token, modal.guildId, modal.targetId, deafened).then(() => {
        setTrackedVoiceMemberServerDeafened(state, modal.channelId!, modal.targetId, deafened);
        finishModalAction();
      }).catch((error) => failModalAction(error, `Could Not Server ${deafened ? "Deafen" : "Undeafen"}`));
      return;
    }

    if (action === "kick_from_vc") {
      void disconnectGuildMemberFromVoice(token, modal.guildId, modal.targetId).then(() => {
        finishModalAction();
      }).catch((error) => failModalAction(error, "Could Not Kick From VC"));
      return;
    }

    if (action === "kick_from_server") {
      void kickGuildMember(token, modal.guildId, modal.targetId).then(() => {
        finishModalAction();
      }).catch((error) => failModalAction(error, "Could Not Kick From Server"));
      return;
    }

    if (action === "ban_from_server") {
      void banGuildMember(token, modal.guildId, modal.targetId).then(() => {
        finishModalAction();
      }).catch((error) => failModalAction(error, "Could Not Ban From Server"));
      return;
    }
  }

  void leaveGuild(token, modal.guildId).then(() => {
    if (state.sidebar.serverActionModal === modal) state.sidebar.serverActionModal = null;
    removeSessionGuild(state, modal.guildId);
    scheduleRender();
  }).catch((error) => {
    if (state.sidebar.serverActionModal !== modal) return;
    modal.busy = false;
    modal.error = serverActionErrorMessage(error, "Could not leave server");
    scheduleRender();
  });
}

function handleServerModalKey(key: KeyEvent): void {
  const modal = state.sidebar.serverActionModal;
  if (!modal) return;
  state.navigationPendingKeys = "";
  const result = handleServerActionModalKey(modal, key);
  if (result.type === "close") state.sidebar.serverActionModal = null;
  if (result.type === "adjust_volume" && modal.targetKind === "voice_member") {
    modal.volumePercent = adjustVoiceMemberVolume(state, { scheduleRender }, modal.targetId, result.deltaPercent);
  }
  if (result.type === "action") runServerModalAction(result.action);
  scheduleRender();
}

/** Activate the current sidebar row through the same path for Enter and clicks. */
function activateSidebarSelection(): void {
  const selectedBefore = getSelectedSidebarEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
  if (selectedBefore.guildId === INSTAGRAM_GUILD_ID) {
    if (selectedBefore.kind === "channel") instagramController.openChannel(selectedBefore.id);
    else {
      activateSelectedEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      if (state.sidebar.expandedGuildId === INSTAGRAM_GUILD_ID) instagramController.openRoot();
      scheduleRender();
    }
    return;
  }
  if (selectedBefore.kind === "folder" || selectedBefore.kind === "up" || selectedBefore.kind === "more") {
    activateSelectedEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
    scheduleRender();
    return;
  }

  if (selectedBefore.kind === "guild" && selectedBefore.guildId === WHATSAPP_GUILD_ID) {
    const entry = activateSelectedEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions()) ?? selectedBefore;
    if (state.sidebar.expandedGuildId === entry.guildId) whatsAppController.openRoot();
    else scheduleRender();
    return;
  }

  if (selectedBefore.kind === "channel" && selectedBefore.guildId === WHATSAPP_GUILD_ID) {
    whatsAppController.openChannel(selectedBefore.id);
    return;
  }

  const token = tokenOrWarn();
  if (!token) return;

  const entry = activateSelectedEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions()) ?? selectedBefore;

  if (entry.kind === "guild") {
    if (state.sidebar.expandedGuildId === entry.guildId) {
      void loadGuildChannels(state, token, entry.guildId, { scheduleRender }, { openFirstChannel: false });
    } else {
      scheduleRender();
    }
    return;
  }

  if (entry.kind === "channel") {
    ensureSidebarEntryGuildLoaded(entry.guildId);
    const channel = state.channelList.channels.find((candidate) => candidate.id === entry.id)
      ?? state.sidebar.cachedChannelsByGuildId[entry.guildId]?.find((candidate) => candidate.id === entry.id)
      ?? null;
    if (channel && isGuildVoiceChannel(channel)) {
      startCurrentVoiceCall(state, { scheduleRender }, { voiceChannel: channel });
      return;
    }
    if (isForumChannel(channel)) {
      scheduleRender();
      return;
    }
    void loadChannelMessages(state, token, entry.id, { scheduleRender });
    return;
  }

  scheduleRender();
}

function handleSidebarFocused(key: KeyEvent): boolean {
  if (state.sidebar.prompt) {
    state.navigationPendingKeys = "";
    handleSidebarPromptKey(state.sidebar, key, state.channelList.channels, sidebarVisibilityOptions());
    persistSidebarFolders(state);
    scheduleRender();
    return true;
  }

  if (state.sidebar.search?.barOpen) {
    state.navigationPendingKeys = "";
    handleSidebarSearchBarKey(state.sidebar, state.channelList.channels, key, sidebarVisibilityOptions());
    scheduleRender();
    return true;
  }

  if (key.type === "escape") {
    if (state.editor.mode === "normal") exitPinnedMessages();
    state.navigationPendingKeys = "";
    state.sidebar.visualAnchor = null;
    state.sidebar.pendingDeleteItem = null;
    scheduleRender();
    return true;
  }

  if (key.type === "char" && key.char === ";") {
    openSelectedServerActionModal();
    return true;
  }

  if (key.type === "backspace") {
    state.navigationPendingKeys = "";
    leaveSidebarFolder(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
    scheduleRender();
    return true;
  }

  const navigation = resolveNavigationAction(key, state.navigationPendingKeys);
  state.navigationPendingKeys = navigation.pendingKeys;
  if (!navigation.action && navigation.handled) return true;

  switch (navigation.action) {
    case "focus_prompt":
      focusPromptInsert(key.type === "char" && key.char === "a");
      return true;
    case "nav_up":
      moveSidebarSelection(state.sidebar, state.channelList.channels, -1, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_down":
      moveSidebarSelection(state.sidebar, state.channelList.channels, 1, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_top":
      jumpSidebarSelectionToEdge(state.sidebar, state.channelList.channels, state.rows, "top", sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_bottom":
      jumpSidebarSelectionToEdge(state.sidebar, state.channelList.channels, state.rows, "bottom", sidebarVisibilityOptions());
      scheduleRender();
      return true;
    default:
      break;
  }

  if (key.type === "char" && key.char) {
    if (key.char === "/" || key.char === "?") {
      openSidebarSearchBar(state.sidebar, state.channelList.channels, key.char === "/" ? "forward" : "backward", sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === ":") {
      openSidebarCommandBar(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "n" && state.sidebar.search?.query) {
      jumpToSidebarSearchMatch(state.sidebar, state.channelList.channels, state.sidebar.search.direction, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "v" || key.char === "V") {
      toggleSidebarVisualSelection(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "f") {
      openSidebarCreateFolderPrompt(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "F") {
      openSidebarMoveItemsPrompt(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "<") {
      if (moveSidebarSelectionOut(state.sidebar, state.channelList.channels, sidebarVisibilityOptions())) persistSidebarFolders(state);
      scheduleRender();
      return true;
    }
    if (key.char === "h") {
      leaveSidebarFolder(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "l") {
      const before = getSelectedSidebarEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      if (before.kind === "folder") enterSidebarFolder(state.sidebar, before.id, state.channelList.channels, sidebarVisibilityOptions());
      else if (before.kind === "up") activateSelectedEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "r") {
      openSidebarRenameFolderPrompt(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    }
    if (key.char === "x") {
      if (unwrapSelectedSidebarFolder(state.sidebar, state.channelList.channels, sidebarVisibilityOptions())) persistSidebarFolders(state);
      scheduleRender();
      return true;
    }
    if (key.char === "N" && state.sidebar.search?.query) {
      jumpToSidebarSearchMatch(
        state.sidebar,
        state.channelList.channels,
        state.sidebar.search.direction === "forward" ? "backward" : "forward",
        sidebarVisibilityOptions(),
      );
      scheduleRender();
      return true;
    }
  }

  const action = navigation.action;
  if (!action) return false;

  switch (action) {
    case "nav_prev_server":
      moveSidebarSelectionToPrevGuild(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_next_server":
      moveSidebarSelectionToNextGuild(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_prev_category":
      if (state.sidebar.expandedGuildId === DIRECT_MESSAGES_GUILD_ID) {
        moveSidebarSelectionToPrevDirectMessage(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      } else {
        moveSidebarSelectionToPrevCategory(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      }
      scheduleRender();
      return true;
    case "nav_next_category":
      if (state.sidebar.expandedGuildId === DIRECT_MESSAGES_GUILD_ID) {
        moveSidebarSelectionToNextDirectMessage(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      } else {
        moveSidebarSelectionToNextCategory(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      }
      scheduleRender();
      return true;
    case "nav_toggle_guild_mute":
      toggleSelectedMute();
      return true;
    case "nav_voice_volume_up":
      adjustSelectedVoiceMemberVolume(state, { scheduleRender }, REMOTE_USER_VOLUME_STEP_PERCENT);
      return true;
    case "nav_voice_volume_down":
      adjustSelectedVoiceMemberVolume(state, { scheduleRender }, -REMOTE_USER_VOLUME_STEP_PERCENT);
      return true;
    case "nav_move_guild_up":
      moveSelectedGuildOrder(state, { scheduleRender }, "up");
      return true;
    case "nav_move_guild_down":
      moveSelectedGuildOrder(state, { scheduleRender }, "down");
      return true;
    case "nav_move_to_top":
      moveSelectedGuildOrder(state, { scheduleRender }, "top");
      return true;
    case "nav_toggle_conversation_pin":
      toggleSelectedPrivateConversationPin(state, { scheduleRender });
      return true;
    case "nav_visible_top":
      jumpSidebarSelectionToVisibleEdge(state.sidebar, state.channelList.channels, state.rows, "top", sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_visible_middle":
      jumpSidebarSelectionToVisibleMiddle(state.sidebar, state.channelList.channels, state.rows, sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_visible_bottom":
      jumpSidebarSelectionToVisibleEdge(state.sidebar, state.channelList.channels, state.rows, "bottom", sidebarVisibilityOptions());
      scheduleRender();
      return true;
    case "nav_open_text": {
      const selected = getSelectedSidebarEntry(state.sidebar, state.channelList.channels, sidebarVisibilityOptions());
      if (selected.kind !== "channel") {
        scheduleRender();
        return true;
      }

      ensureSidebarEntryGuildLoaded(selected.guildId);
      const channel = state.channelList.channels.find((candidate) => candidate.id === selected.id)
        ?? state.sidebar.cachedChannelsByGuildId[selected.guildId]?.find((candidate) => candidate.id === selected.id)
        ?? null;
      if (!channel) {
        scheduleRender();
        return true;
      }

      if (selected.guildId === INSTAGRAM_GUILD_ID) {
        instagramController.openChannel(channel.id);
        return true;
      }
      if (selected.guildId === WHATSAPP_GUILD_ID) {
        whatsAppController.openChannel(channel.id);
        return true;
      }

      if (isForumChannel(channel)) {
        // Forums are thread containers rather than message timelines. Their
        // active posts are selectable directly beneath this row.
        scheduleRender();
        return true;
      }

      const token = tokenOrWarn();
      if (!token) return true;

      void loadChannelMessages(state, token, channel.id, { scheduleRender });
      return true;
    }
    case "nav_select": {
      activateSidebarSelection();
      return true;
    }
    default:
      return false;
  }
}

/** The video playing in the viewer (st video), and how to stop its ffmpeg. */
let viewerVideo: { video: ViewerVideo; modal: ImageModalState; stop: () => void } | null = null;
/** Larger videos open with the configured opener: the viewer holds a video's packets in memory. */
const VIEWER_VIDEO_MAX_BYTES = 300 * 1024 * 1024;
const VIDEO_FILE_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi)$/i;

function isVideoAttachment(attachment: DiscordMessageAttachment): boolean {
  if (attachment.animation) return false;
  return attachment.contentType?.toLowerCase().startsWith("video/") || VIDEO_FILE_RE.test(attachment.filename);
}

/** A video plays in the viewer where the terminal plays st video; anything else opens with the configured opener. */
function openVideoOrFile(attachment: DiscordMessageAttachment): void {
  if (gifPlayer?.isSupported() && isVideoAttachment(attachment) && attachment.size <= VIEWER_VIDEO_MAX_BYTES) openVideoViewer(attachment);
  else downloadAndOpenAttachment(attachment);
}

/** The footer, short enough for a narrow (portrait) viewer. */
function videoStatusShort(video: ViewerVideo): string {
  const time = `${formatPlayback(video.positionUs)}${video.durationUs > 0 ? `/${formatPlayback(video.durationUs)}` : ""}`;
  switch (video.state) {
    case "error": return "Could not play · Esc";
    case "paused": return `❚❚ ${time} · Space`;
    case "ended": return `${time} · Space again`;
    case "buffering": return video.showing ? `⋯ ${time}` : "Loading…";
    default: return `▶ ${time} · Space · h/l`;
  }
}

function videoStatusText(video: ViewerVideo): string {
  const time = `${formatPlayback(video.positionUs)}${video.durationUs > 0 ? ` / ${formatPlayback(video.durationUs)}` : ""}`;
  switch (video.state) {
    case "error": return `Could not play the video: ${video.error} · Esc to close`;
    case "paused": return `❚❚ ${time} · Space: play · h / l: seek · Esc to close`;
    case "ended": return `${time} · Space: play again · Esc to close`;
    case "buffering": return video.showing ? `⋯ ${time} · Space: pause · h / l: seek · Esc to close` : "Loading video… · Esc to close";
    default: return `▶ ${time} · Space: pause · h / l: seek · Esc to close`;
  }
}

function closeVideoViewer(): void {
  const current = viewerVideo;
  if (!current) return;
  viewerVideo = null;
  current.stop();
  const close = current.video.close();
  if (close && terminalReady) process.stdout.write(close);
  if (state.imageModal === current.modal) state.imageModal = null;
}

/**
 * Play a video attachment in the viewer with its sound: download it, then
 * ffmpeg streams it to st as it reads it (copied when st decodes it as it
 * is). Anything that goes wrong before it plays opens it with the
 * configured opener instead.
 */
function openVideoViewer(attachment: DiscordMessageAttachment): void {
  closeVideoViewer();
  const width = attachment.width ?? 1280;
  const height = attachment.height ?? 720;
  const modal: ImageModalState = {
    filename: attachment.filename,
    image: {
      phase: "ready", attachmentId: `video:${attachment.id}`, filename: attachment.filename, sourceUrl: attachment.url,
      requestId: 0, imageId: 0, pngBase64: "", pixelWidth: width, pixelHeight: height,
    },
    frame: { pixelWidth: width, pixelHeight: height, enlarge: true },
    video: { status: "Downloading video… · Esc to close" },
  };
  state.imageModal = modal;
  scheduleRender();
  const channelId = state.timeline.channelId;
  const current = () => running && state.imageModal === modal;
  const fallBack = (path: string | null, reason: string) => {
    debugLog("video.viewer_fallback", { reason });
    if (state.imageModal === modal) state.imageModal = null;
    if (path) {
      if (openTargetDetached(path)) showTransientNotice(`Opening ${attachment.filename}…`);
      else setNotice(state, `Could not open ${attachment.filename}: No opener configured for ${path}.`, "warning");
    } else {
      setNotice(state, `Could not open ${attachment.filename}: ${reason}`, "warning");
    }
    scheduleRender();
  };
  void (async () => {
    const progress: AttachmentDownloadOptions = {
      onProgress: (progress) => {
        if (!current() || !progress.totalBytes) return;
        modal.video = { status: `Downloading video… ${Math.floor((progress.receivedBytes / progress.totalBytes) * 100)}% · Esc to close` };
        scheduleRender();
      },
    };
    const downloaded = isWhatsAppChannelId(channelId)
      ? await whatsAppController.downloadAttachment(attachment)
      : isInstagramChannelId(channelId)
        ? await instagramController.downloadAttachment(attachment, progress)
        : await downloadAttachment(attachment, progress);
    if (!current()) return;
    if (!downloaded.ok || !downloaded.path) {
      fallBack(null, downloaded.error ?? "download failed");
      return;
    }
    const path = downloaded.path;
    const info = await probeMedia(path);
    if (!current()) return;
    const bounds = imageModalPixelBounds(state.rows, state.cols, state.timeline.terminalCellWidthPixels, state.timeline.terminalCellHeightPixels);
    const plan = info && bounds ? mediaStreamPlan(path, info, bounds.maxPixelWidth, bounds.maxPixelHeight) : null;
    if (!info || !plan) {
      fallBack(path, "no video stream");
      return;
    }
    const video = new ViewerVideo({
      // The viewer's packets and commands go in order on the bulk lane too: frames (its footer, keys) first.
      write: (data) => { if (terminalReady) writeMedia(data, writeTerminalBulk); },
      backlog: terminalOutputBacklog,
      onChange: () => {
        if (viewerVideo?.video !== video) return;
        modal.video = { status: videoStatusText(video), short: videoStatusShort(video) };
        scheduleRender();
      },
    }, info.durationUs);
    modal.image = { ...modal.image, imageId: video.id, pixelWidth: plan.width, pixelHeight: plan.height };
    modal.frame = { pixelWidth: plan.width, pixelHeight: plan.height, enlarge: true };
    modal.video = { status: videoStatusText(video), short: videoStatusShort(video) };
    const run = runMediaStream(plan, (packets) => video.addPackets(packets), (error) => {
      video.finish(error);
      if (error) debugLog("video.viewer_stream", { error });
    });
    viewerVideo = { video, modal, stop: run.stop };
    video.open(plan.width, plan.height, plan.audio);
    debugLog("video.viewer", {
      width: plan.width, height: plan.height, copiedVideo: plan.copiedVideo, copiedAudio: plan.copiedAudio,
      audio: plan.audio ? `${plan.audio.rate}x${plan.audio.channels}` : null, durationMs: Math.round(info.durationUs / 1000),
    });
    scheduleRender();
  })();
}

function downloadAndOpenAttachment(attachment: DiscordMessageAttachment): void {
  setNotice(state, `Downloading ${attachment.filename}…`, "muted", { loading: true, chat: false });
  scheduleRender();
  void (async () => {
    const progress: AttachmentDownloadOptions = {
      onProgress: (progress) => {
        if (!running) return;
        showAttachmentDownloadProgress(attachment.filename, progress);
      },
    };
    const downloaded = isWhatsAppChannelId(state.timeline.channelId)
      ? await whatsAppController.downloadAttachment(attachment)
      : isInstagramChannelId(state.timeline.channelId)
        // Shared reels resolve to their one video here, never Instagram's reel feed.
        ? await instagramController.downloadAttachment(attachment, progress)
        : await downloadAttachment(attachment, progress);
    if (!running) return;
    if (!downloaded.ok || !downloaded.path) {
      setNotice(state, `Could not open ${attachment.filename}: ${downloaded.error ?? "unknown error"}`, "warning");
      scheduleRender();
      return;
    }
    const openNotice = downloaded.cached
      ? `Opening cached ${attachment.filename}…`
      : `Opening ${attachment.filename}…`;
    if (!openTargetDetached(downloaded.path)) {
      setNotice(state, `Could not open ${attachment.filename}: No opener configured for ${downloaded.path}.`, "warning");
      scheduleRender();
    } else {
      showTransientNotice(openNotice);
    }
  })();
}

/**
 * Open a link or configured path from history with the configured openers.
 * A Discord invite joins only from the keyboard (`joinInvites`); a click
 * just says how, so a stray click never joins a server.
 */
function openHistoryLink(target: string, joinInvites: boolean): void {
  const inviteCode = discordInviteCodeFromUrl(target);
  if (inviteCode) {
    if (joinInvites) joinDiscordInviteTarget(target, inviteCode);
    else showTransientNotice(`Press Enter on the invite to join ${inviteCode}.`);
    return;
  }
  if (shouldDownloadTargetBeforeOpen(target)) {
    downloadAndOpenTarget(target);
    return;
  }
  if (!openTargetDetached(target)) {
    setNotice(state, `No opener configured for ${target}.`, "warning");
    scheduleRender();
  } else {
    showTransientNotice(`Opening ${target}…`);
  }
}

/** A video embed plays like a video attachment (a media file) or opens its page (YouTube, Tenor). */
function openEmbedVideo(target: EmbedVideoTarget): void {
  if (target.kind === "file") openVideoOrFile(target.attachment);
  else openHistoryLink(target.url, false);
}

/** A click in history: open the image, attachment or link under the cursor. Returns whether one was there. */
function openHistoryTargetAtCursor(): boolean {
  const video = embedVideoAtHistoryCursor(state);
  if (video) {
    openEmbedVideo(video);
    return true;
  }
  const imageBodyAttachment = inlineImageBodyAttachmentAtHistoryCursor(state);
  if (imageBodyAttachment) {
    openInlineImageModal(imageBodyAttachment);
    return true;
  }
  const attachment = attachmentAtHistoryCursor(state);
  if (attachment) {
    if (!toggleInlineAttachmentImage(attachment)) openVideoOrFile(attachment);
    return true;
  }
  const target = openableTargetAtHistoryCursor(state);
  if (!target) return false;
  openHistoryLink(target, false);
  return true;
}

function handleHistoryFocused(key: KeyEvent): boolean {
  if (state.editor.mode === "normal" && !editorHasPendingInput() && key.type === "char" && key.char === ":") {
    const message = selectedHistoryMessage();
    if (!message || message.localStatus || message.id.startsWith("local:")) {
      setNotice(state, "Select a sent message to react to.", "warning");
    } else {
      beginReactionComposer(state, message);
      syncPromptAutocomplete();
    }
    scheduleRender();
    return true;
  }

  if (key.type === "escape" && state.timeline.view === "pinned") {
    focusHistory(state);
    exitPinnedMessages();
    return true;
  }

  if (state.editor.mode === "normal" && key.type === "char" && key.char === "d") {
    deleteSelectedHistoryMessage();
    return true;
  }

  const clearedPendingDelete = clearPendingMessageDelete();

  if (handleHistorySelectionQuoteKey(state, key)) {
    syncPromptAutocomplete();
    scheduleRender();
    return true;
  }

  if (state.editor.mode === "normal" && key.type === "char" && (key.char === "r" || key.char === "R")) {
    startReplyToSelectedHistoryMessage(key.char === "r");
    return true;
  }

  if (state.editor.mode === "normal" && key.type === "char" && key.char === "e" && selectedMessageCanBeEdited(selectedHistoryMessage())) {
    startEditSelectedHistoryMessage();
    return true;
  }

  if (state.editor.mode === "normal" && key.type === "char" && key.char === "G") {
    jumpToChannelBottom();
    return true;
  }

  if (handleHistoryVimKey(state, key, timelinePageSize())) {
    if (state.chatFocus === "history") {
      maybeLoadOlderHistory();
      maybeLoadNewerHistory();
    }
    scheduleRender();
    return true;
  }

  const action = resolveAction(key, "navigation");
  if (!action) {
    if (clearedPendingDelete) {
      scheduleRender();
      return true;
    }
    return false;
  }

  switch (action) {
    case "focus_prompt":
      focusPromptInsert(key.type === "char" && key.char === "a");
      return true;
    case "nav_up":
      scrollHistoryWithCursor(state, 1, 1, timelinePageSize());
      maybeLoadOlderHistory();
      scheduleRender();
      return true;
    case "nav_down":
      scrollHistoryWithCursor(state, -1, 1, timelinePageSize());
      maybeLoadNewerHistory();
      scheduleRender();
      return true;
    case "nav_select": {
      const video = embedVideoAtHistoryCursor(state);
      if (video) {
        openEmbedVideo(video);
        return true;
      }
      const imageBodyAttachment = inlineImageBodyAttachmentAtHistoryCursor(state);
      if (imageBodyAttachment && openInlineImageModal(imageBodyAttachment)) return true;

      const attachment = attachmentAtHistoryCursor(state);
      if (attachment && toggleInlineAttachmentImage(attachment)) return true;

      if (returnToPinnedMessageInChannelHistory()) return true;
      if (focusThreadAtHistoryCursor()) return true;
      if (jumpToReplyTargetAtHistoryCursor()) return true;
      if (jumpToForwardedOriginAtHistoryCursor()) return true;

      if (attachment) {
        openVideoOrFile(attachment);
        return true;
      }

      const target = openableTargetAtHistoryCursor(state);
      if (target) openHistoryLink(target, true);
      return true;
    }
    default:
      return false;
  }
}

function handleMemberListFocused(key: KeyEvent): boolean {
  const navigation = resolveNavigationAction(key, state.navigationPendingKeys);
  state.navigationPendingKeys = navigation.pendingKeys;
  const action = navigation.action;
  if (!action) return navigation.handled;

  switch (action) {
    case "focus_prompt":
      focusPromptInsert(key.type === "char" && key.char === "a");
      return true;
    case "nav_up":
      state.memberList.selectedIndex = Math.max(0, state.memberList.selectedIndex - 1);
      scheduleRender();
      return true;
    case "nav_down":
      state.memberList.selectedIndex = Math.min(
        Math.max(0, state.memberList.members.length - 1),
        state.memberList.selectedIndex + 1,
      );
      scheduleRender();
      return true;
    case "nav_top":
      jumpMemberListSelectionToEdge(state.memberList, state.rows, "top");
      scheduleRender();
      return true;
    case "nav_bottom":
      jumpMemberListSelectionToEdge(state.memberList, state.rows, "bottom");
      scheduleRender();
      return true;
    case "nav_visible_top":
      jumpMemberListSelectionToVisibleEdge(state.memberList, state.rows, "top");
      scheduleRender();
      return true;
    case "nav_visible_middle":
      jumpMemberListSelectionToVisibleMiddle(state.memberList, state.rows);
      scheduleRender();
      return true;
    case "nav_visible_bottom":
      jumpMemberListSelectionToVisibleEdge(state.memberList, state.rows, "bottom");
      scheduleRender();
      return true;
    default:
      return false;
  }
}

function handlePromptFocused(key: KeyEvent): void {
  if (key.type === "backspace" && handlePromptBackspacePrefixAction()) return;

  // Tab cycles autocomplete or completes a path; otherwise the editor inserts
  // a four-space soft tab in insert mode.
  if (key.type === "tab") {
    if (state.autocomplete) {
      cycleAutocomplete(state, 1);
      scheduleRender();
      return;
    }
    if (tryPathComplete(state)) {
      scheduleRender();
      return;
    }
  }

  if (key.type === "backtab") {
    if (state.autocomplete) {
      cycleAutocomplete(state, -1);
    }
    scheduleRender();
    return;
  }

  if (handleAutocompleteArrow(state, key)) {
    scheduleRender();
    return;
  }

  if (key.type === "escape" && state.autocomplete) {
    acceptAutocomplete(state);
  }

  const previousBuffer = state.editor.buffer;
  const previousCursor = state.editor.cursor;
  const previousMode = state.editor.mode;
  const editorKey = key.type === "paste" && key.text
    ? { ...key, text: replaceCustomEmojiTokens(key.text) }
    : key;
  const action = handleEditorKey(state.editor, editorKey);

  if (action === "submit") {
    submitCurrentBuffer(state, effects);
    return;
  }

  if (action === "quit") {
    cleanup();
    return;
  }

  if (action === "scroll_top") {
    markScrollIntent(state);
    state.timeline.scrollOffset = 0;
    maybeLoadOlderHistory();
    scheduleRender();
    return;
  }

  if (action === "scroll_bottom") {
    markScrollIntent(state);
    state.timeline.scrollOffset = state.timeline.maxScroll;
    if (isInstagramChannelId(state.timeline.channelId)) instagramController.markActiveRead();
    else ackCurrentChannelIfAtBottom(state);
    scheduleRender();
    return;
  }

  if (
    previousBuffer !== state.editor.buffer
    || previousCursor !== state.editor.cursor
    || previousMode !== state.editor.mode
  ) {
    syncPromptAutocomplete();
  }

  scheduleRender();
}

function handleKey(key: KeyEvent): void {
  if (key.type === "ctrl-c") {
    cleanup();
    return;
  }

  if (key.event === "release") return;
  // Whatever this key re-lays out (a send, a toggle) snaps; scroll keys mark
  // their own intent, which still glides.
  markRelayout(state);
  if (handleQuickReactionKey(state, key, effects)) return;

  if (state.imageModal?.video) {
    const result = handleVideoModalKey(key);
    const video = viewerVideo?.modal === state.imageModal ? viewerVideo.video : null;
    if (result.type === "close") {
      if (video) closeVideoViewer();
      else state.imageModal = null;
    } else if (result.type === "pause") video?.togglePause();
    else if (result.type === "seek") video?.seekBy(result.bySeconds * 1_000_000);
    scheduleRender();
    return;
  }

  if (state.imageModal) {
    const result = handleImageModalKey(key);
    if (result.type === "close") state.imageModal = null;
    else if (result.type === "step") stepInlineImageModal(result.by);
    scheduleRender();
    return;
  }

  if (state.whatsapp.loginModal) {
    const result = handleLoginModalKey(state.whatsapp.loginModal, key);
    if (result.type === "cancel") whatsAppController.cancelLogin();
    else scheduleRender();
    return;
  }

  if (voiceMessageController?.handleKey(key)) return;

  if (state.sidebar.serverActionModal) {
    handleServerModalKey(key);
    return;
  }

  if (state.panelFocus === "chat" && key.type === "escape" && state.editor.mode === "normal"
    && cancelPromptReaction(state)) {
    scheduleRender();
    return;
  }

  if (state.panelFocus === "sidebar" && state.sidebar.open && state.sidebar.prompt) {
    handleSidebarFocused(key);
    return;
  }

  if (state.panelFocus === "sidebar" && state.sidebar.open && state.sidebar.search?.barOpen) {
    handleSidebarFocused(key);
    return;
  }

  if (state.panelFocus === "sidebar" && state.sidebar.open && key.type === "escape") {
    handleSidebarFocused(key);
    return;
  }

  if (handleGlobalAction(key)) return;

  if (state.panelFocus === "sidebar" && state.sidebar.open) {
    handleSidebarFocused(key);
    return;
  }

  if (state.panelFocus === "memberlist" && state.memberList.open) {
    handleMemberListFocused(key);
    return;
  }

  if (state.chatFocus === "history") {
    handleHistoryFocused(key);
    return;
  }

  handlePromptFocused(key);
}

function handleMouse(event: MouseEvent): void {
  if (event.action !== "motion") markRelayout(state);
  resetQuickReaction(state);
  if (state.imageModal || voiceMessageController?.isRecording() || state.voiceMessagePrompt) return;

  const previousFocus = state.panelFocus;
  const previousIndex = state.sidebar.selectedIndex;
  const previousScrollOffset = state.sidebar.scrollOffset;
  const previousLinkHover = state.historyLinkHover;
  const result = handleMouseEvent(event, state);
  if (state.panelFocus !== previousFocus) syncPromptAutocomplete();
  if (state.historyLinkHover !== previousLinkHover) scheduleRender();

  if (result.type === "activate_sidebar") {
    activateSidebarSelection();
    return;
  }

  if (result.type === "scroll_chat") {
    scrollTimeline(result.delta);
    return;
  }

  if (result.type === "focus_prompt") {
    if (state.panelFocus !== "chat" || state.chatFocus !== "prompt" || state.editor.mode !== "insert") {
      focusPromptInsert(false);
    }
    return;
  }

  if (result.type === "history_press") {
    if (state.chatFocus !== "history" || state.panelFocus !== "chat") focusHistory(state);
    const position = { ...state.historyCursor, row: result.row, col: result.col };
    state.historyCursor = position;
    state.historyVisualAnchor = { ...position };
    state.editor.mode = "visual";
    syncPromptAutocomplete();
    scheduleRender();
    return;
  }

  if (result.type === "history_drag") {
    if (state.chatFocus === "history" && state.editor.mode === "visual") {
      state.historyCursor = { ...state.historyCursor, row: result.row, col: result.col };
      ensureHistoryCursorVisible(state, timelinePageSize());
      scheduleRender();
    }
    return;
  }

  if (result.type === "history_click") {
    // A click (no drag) is no selection: back to normal mode on the clicked character.
    state.editor.mode = "normal";
    state.historyCursor = { ...state.historyCursor, row: result.row, col: result.col };
    openHistoryTargetAtCursor();
    scheduleRender();
    return;
  }

  if (result.type === "history_release") {
    if (state.chatFocus === "history" && state.editor.mode === "visual") {
      if (result.position) state.historyCursor = { ...state.historyCursor, ...result.position };
      // A press and release on the same character without a drag selects nothing.
      if (state.historyCursor.row === state.historyVisualAnchor.row
        && state.historyCursor.col === state.historyVisualAnchor.col) state.editor.mode = "normal";
      // Otherwise the selection stays, for y (or Esc), like keyboard visual mode.
    }
    scheduleRender();
    return;
  }

  // All non-motion events can affect the viewport. Avoid redraws for the high
  // volume stream of no-op motion reports generated by all-motion tracking.
  if (event.action !== "motion"
      || state.panelFocus !== previousFocus
      || state.sidebar.selectedIndex !== previousIndex
      || state.sidebar.scrollOffset !== previousScrollOffset) {
    scheduleRender();
  }
}

function setupTerminal(): void {
  process.stdout.write(
    enterAlt
      + hideCursor
      + queryTerminalCellSize()
      // Region scrolls beside the side panels need synchronized updates
      // (mode 2026) confirmed; app-driven smooth scrolling (st mode 2032)
      // needs region scrolls. RECORD_SMOOTH_SCROLL=off skips the latter
      // (testing the plain region scrolls in st).
      + (state.scrollRegions ? SYNCHRONIZED_UPDATES_QUERY : "")
      + (state.scrollRegions && smoothScrollAllowed ? SMOOTH_SCROLL_QUERY + IMAGE_CLIP_QUERY : "")
      + enableBracketedPaste
      + queryClipboardPasteEvents
      + enableClipboardPasteEvents
      + enableKittyKeyboard
      + enableMouse
      + (theme.cursorColor ? setCursorColor(theme.cursorColor) : ""),
  );
  process.stdin.setRawMode(true);
  process.stdin.resume();
  terminalReady = true;
}

function restoreTerminal(): void {
  if (!terminalReady) return;
  terminalReady = false;
  // Once the terminal window is closed (SIGHUP) the tty is gone and these
  // throw EIO; that must not abort the rest of shutdown.
  bestEffort("terminal.raw_mode", () => process.stdin.setRawMode(false));
  bestEffort("terminal.videos", () => {
    viewerVideo?.stop();
    const close = (viewerVideo?.video.close() ?? "") + (gifPlayer?.dispose() ?? "");
    if (close) process.stdout.write(close);
  });
  bestEffort("terminal.images", () => disposeInlineTerminalImages(state));
  bestEffort("terminal.sidebar_icons", () => disposeInlineTerminalImages(sidebarIconTerminalOwner));
  bestEffort("terminal.restore", () => process.stdout.write(
    (smoothScrollerFor(state) ? SMOOTH_SCROLL_OFF : "")
      + (terminalGraphicsClient?.isSupported() ? customEmojiImages.cleanupSequence() : "")
      + (terminalGraphicsCells ? setStGraphicsCells(false) : "")
      + disableMouse
      + disableKittyKeyboard
      + disableClipboardPasteEvents
      + disableBracketedPaste
      + showCursor
      + resetCursorColor
      + leaveAlt,
  ));
  terminalGraphicsCells = false;
}

/** Run one shutdown step; a failing step is logged and the next one still runs. */
function bestEffort(step: string, run: () => unknown): void {
  try {
    run();
  } catch (error) {
    debugLog("shutdown.step_failed", { step, error: error instanceof Error ? error.message : String(error) });
  }
}

function settleShutdown(step: string, run: () => Promise<unknown>): Promise<unknown> {
  try {
    return run().catch((error) => {
      debugLog("shutdown.step_failed", { step, error: error instanceof Error ? error.message : String(error) });
    });
  } catch (error) {
    debugLog("shutdown.step_failed", { step, error: error instanceof Error ? error.message : String(error) });
    return Promise.resolve();
  }
}

function cleanup(reason: string = "quit"): void {
  if (!running) return;
  running = false;
  debugLog("shutdown.start", { reason });
  bestEffort("starting_state", persistStartingStateOnce);
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
  if (smoothScrollTimer) {
    clearTimeout(smoothScrollTimer);
    smoothScrollTimer = null;
  }
  bestEffort("loading_animation", stopLoadingAnimation);
  bestEffort("voice_message", () => voiceMessageController?.cleanup());
  bestEffort("terminal.control_buffer", () => terminalControlBuffer?.dispose());
  terminalControlBuffer = null;
  bestEffort("terminal.clipboard", () => terminalClipboardClient?.dispose());
  terminalClipboardClient = null;
  bestEffort("terminal.graphics", () => terminalGraphicsClient?.dispose());
  bestEffort("member_list_gateway", disconnectMemberListGateway);
  bestEffort("app_gateway", disconnectAppGateway);
  bestEffort("data_cache", flushDataCacheSync);
  restoreTerminal();
  // Allow WhatsApp's bounded send drain and final durable cache flush to finish.
  const forceExit = setTimeout(() => process.exit(0), 5_000);
  void Promise.allSettled([
    settleShutdown("whatsapp", () => whatsAppController.shutdown()),
    settleShutdown("instagram", () => instagramController.shutdown()),
  ]).finally(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
}

/** /whatsapp and /instagram on|off: connect or disconnect, keeping the saved login. */
let providerSwitches: Promise<void> = Promise.resolve();

function switchProvider(provider: ChatProvider, on: boolean): void {
  setProviderOn(state, provider, on);
  scheduleRender();
  // One at a time: turning back on waits until the old connection is closed.
  providerSwitches = providerSwitches.then(async () => {
    if (isProviderOn(state, provider) !== on || !running) return;
    if (provider === "whatsapp") {
      if (!on) return await whatsAppController.turnOff();
      whatsAppController = new WhatsAppController(state, scheduleRender);
      whatsAppController.restoreSavedSession();
    } else if (on) void instagramController.autoConnect();
    else await instagramController.turnOff();
  }).catch((error) => {
    debugLog("provider.switch_failed", { provider, on, error: error instanceof Error ? error.message : String(error) });
  }).finally(scheduleRender);
}

function loginWhatsApp(): void {
  whatsAppController.login();
}

function logoutWhatsApp(): void {
  whatsAppController.logout();
}

const effects: AppEffects = {
  scheduleRender,
  quit: () => cleanup("quit"),
  applyThemeCursor,
  bootstrapSession,
  loginWhatsApp,
  switchProvider,
  loginInstagram: (login) => { void instagramController.login(login); },
  logoutInstagram: () => { void instagramController.logout(); },
  sendInstagramMessage: (content) => instagramController.sendMessage(content),
  refreshInstagram: () => { void instagramController.refresh(); },
  logoutWhatsApp,
  sendWhatsAppMessage: (content) => whatsAppController.sendMessage(content),
  reactWhatsAppMessage: (message, emoji) => whatsAppController.reactToMessage(message, emoji),
  reactInstagramMessage: (message, emoji, remove) => instagramController.reactToMessage(message, emoji, remove),
  acceptInstagramRequest: () => { void instagramController.acceptActiveRequest(); },
  startInstagramDirectMessage: (username) => { void instagramController.startDirectMessage(username); },
};

voiceMessageController = createVoiceMessageController(state, scheduleRender, {
  sendVoiceMessage: (clip) => sendCurrentChannelVoiceMessage(state, state.auth.savedToken, clip, effects),
});

let whatsAppController = new WhatsAppController(state, scheduleRender, { enabled: isProviderOn(state, "whatsapp") });
const instagramController = new InstagramController(state, scheduleRender);
const startingStateRestorer = new StartingStateRestorer({
  state,
  scheduleRender,
  instagram: instagramController,
  whatsapp: { restoreCachedChannel: (channelId) => whatsAppController.restoreCachedChannel(channelId) },
  loadGuildChannels,
  loadChannelMessages,
}, savedStartingState);
if (savedStartingState) applyTuiStartingState(state, savedStartingState);
if (initialToken) restoreCachedSessionPreview(state, savedStartingState);
if (savedStartingState?.focusedChannel?.guildId === WHATSAPP_GUILD_ID) {
  void restorePendingStartingState(null).catch((error) => {
    debugLog("starting_state.restore_failed", { error: error instanceof Error ? error.message : String(error) });
  });
}

async function main(): Promise<void> {
  // The trace counts what Record hands the (non-blocking) writer.
  if (installTerminalOutput()) {
    // Picture data goes behind frames; each is placed once the terminal has it.
    setInlineImageUploads({ send: (data, written) => writeTerminalBulkTransfer(data, written), arrived: () => scheduleRender() });
  }
  startPerfTrace();
  setupTerminal();

  const pasteBuffer = new PasteBuffer(processInput);
  terminalClipboardClient = new TerminalClipboardClient({
    write: (sequence) => process.stdout.write(sequence),
    onImage: attachClipboardImage,
    onText: (text) => handleKey({ type: "paste", text }),
    onError: (message) => debugLog("terminal.clipboard.error", { message }),
    onImageError: showClipboardImageError,
  });
  customEmojiImages.configure({
    onUpdate: () => {
      if (!running) return;
      scheduleRender();
    },
  });
  sidebarIcons.configure({
    onUpdate: () => {
      if (!running) return;
      scheduleRender();
    },
    // WhatsApp chat pictures need one profile-picture query per shown chat.
    resolvers: {
      whatsapp: (source) => {
        // Still connecting: ask again shortly, without pausing every chat's picture.
        if (!whatsAppController.isConnected) throw new SidebarIconUnavailableError();
        return whatsAppController.profilePictureUrl(source.ref ?? "");
      },
    },
  });
  // Bytes written to the terminal and how long writes block (debug log, tty.stats).
  installTtyStats((event, fields) => debugLog(event, fields), terminalOutputBacklog);
  gifPlayer = new GifPlayer({
    // GIF bytes yield to frames: keys and scrolling go ahead of queued packets.
    // Safe to reorder: a GIF is placed only after st has shown its frames, and
    // its placement is removed in a frame before it is closed.
    write: (data) => { if (terminalReady) writeMedia(data, writeTerminalBulk); },
    backlog: terminalOutputBacklog,
    onChange: () => scheduleRender(),
    onSupportChanged: (supported) => {
      debugLog("video.support", { supported });
      if (setTimelineGifsPlay(state.timeline, supported)) scheduleRender();
    },
    log: (event, fields) => debugLog(event, fields),
  });
  state.inlineVideoImageFor = (attachmentId) => gifPlayer?.videoImageId(attachmentId) ?? null;
  terminalGraphicsClient = new TerminalGraphicsClient({
    write: (sequence) => process.stdout.write(sequence),
    onSupportChanged: (supported) => {
      // GIFs play only where pictures show; then ask whether st video is there
      // (RECORD_VIDEO=0 keeps every GIF a still).
      if (supported && process.env.RECORD_VIDEO !== "0") gifPlayer?.detect();
      else {
        gifPlayer?.setSupported(false);
        setTimelineGifsPlay(state.timeline, false);
      }
      customEmojiImages.setEnabled(supported);
      // Without graphics an emoji is its :name:, which lays out wider.
      if (customEmojiImages.setNamesWithoutGraphics(!supported)) invalidateTimelineLayout(state.timeline);
      sidebarIcons.setEnabled(supported);
      if (!supported) {
        // Nothing can draw them: back to their name rows.
        clearTimelineInlineImageStates(state.timeline);
        state.imageModal = null;
      }
      invalidateFrame(state);
      scheduleRender();
    },
  });
  terminalControlBuffer = new TerminalControlBuffer(
    (data) => {
      const ready = pasteBuffer.feed(Buffer.from(data));
      if (ready !== null) processInput(ready);
    },
    (sequence) => {
      const synchronized = parseSynchronizedUpdatesReport(sequence);
      if (synchronized !== null) {
        if (synchronized && state.scrollRegions && !state.synchronizedUpdates) {
          state.synchronizedUpdates = true;
          invalidateFrame(state);
          scheduleRender();
        }
        return;
      }
      const imageClip = parseImageClipReport(sequence);
      if (imageClip !== null) {
        imageClipSupported = imageClip && imageClipAllowed;
        smoothScrollerFor(state)?.useImageClip(imageClipSupported);
        scheduleRender();
        return;
      }
      const smoothSupported = parseSmoothScrollReport(sequence);
      if (smoothSupported !== null) {
        if (smoothSupported && state.scrollRegions && smoothScrollAllowed && !smoothScrollerFor(state)) {
          process.stdout.write(SMOOTH_SCROLL_ON);
          const smooth = new SmoothScroller();
          smooth.useImageClip(imageClipSupported);
          setSmoothScroller(state, smooth);
          invalidateFrame(state);
          renderImmediately();
        }
        return;
      }
      const cellSize = parseTerminalCellSize(sequence);
      if (cellSize) {
        if (setTimelineTerminalCellSize(state.timeline, cellSize.width, cellSize.height)) scheduleRender();
        return;
      }
      if (keyLatencyProbe?.answered(sequence)) return;
      // Video replies (status, capability) and DA1, before the image handlers.
      if (viewerVideo?.video.handleControlSequence(sequence)) return;
      if (gifPlayer?.handleControlSequence(sequence)) return;
      // Inline-image eviction replies are a narrow subset of Kitty graphics
      // controls. Route them before the custom-emoji capability client, which
      // intentionally consumes every remaining Kitty graphics response.
      const rejectedImageId = terminalImageNotFoundId(sequence);
      if (rejectedImageId !== null && sidebarIcons.noteTerminalRejection(rejectedImageId)) {
        handleInlineTerminalImageResponse(sidebarIconTerminalOwner, sequence);
        scheduleRender();
        return;
      }
      if (handleInlineTerminalImageResponse(state, sequence)) {
        // The terminal dropped image data (memory pressure): it is sent again.
        debugLog("image.evicted", { imageId: rejectedImageId });
        scheduleRender();
        return;
      }
      if (terminalGraphicsClient?.handleControlSequence(sequence)) return;
      terminalClipboardClient?.handleControlSequence(sequence);
    },
  );
  process.stdin.on("data", (data: Buffer) => terminalControlBuffer?.feed(data));
  // Closing the terminal window makes the tty read fail with EIO (often before
  // SIGHUP arrives). Unhandled, that error crashed Record past its shutdown.
  process.stdin.on("error", (error) => {
    debugLog("terminal.stdin_error", { error: error.message });
    cleanup("terminal_closed");
  });
  process.stdin.on("end", () => cleanup("terminal_closed"));
  process.stdout.on("error", (error) => {
    debugLog("terminal.stdout_error", { error: error.message });
    cleanup("terminal_closed");
  });
  terminalGraphicsClient.detect(process.env);

  process.stdout.on("resize", () => {
    state.cols = process.stdout.columns || 80;
    state.rows = process.stdout.rows || 24;
    invalidateFrame(state);
    // st drops the glide's offset, rectangles and kept lines on resize.
    smoothScrollerFor(state)?.terminalReset();
    markRelayout(state);
    if (terminalReady) process.stdout.write(queryTerminalCellSize());
    scheduleRender();
  });

  if (initialToken) {
    // Enter the authenticating state before the first frame so startup never
    // briefly renders the logged-out instructions for a saved login.
    void validateAndMaybeSave(state, initialToken, false, "Validating saved token…", effects);
  }

  renderFrame();

  if (isProviderOn(state, "whatsapp")) whatsAppController.restoreSavedSession();
  if (isProviderOn(state, "instagram")) void instagramController.autoConnect().then(() => restorePendingStartingState(state.auth.savedToken));
}

function processInput(input: string): void {
  if (!running) return;

  const events = parseInput(input);
  // Latency is timed from presses, clicks and wheel steps only: a key release
  // (kitty reports them) or a mouse move draws nothing, and timing from one
  // would run until some later frame.
  if (events.some((event) => event.type === "mouse" ? event.action === "press" : event.event !== "release")) tracePerfInput();
  // Presses, clicks and wheel steps (a key's release draws nothing).
  if (events.some((event) => event.type === "mouse" ? event.action !== "motion" || event.button !== 3 : event.event !== "release")) keyLatencyProbe?.keyPressed();
  // Keys, clicks and the wheel come first: GIF bytes wait until the user is still.
  if (events.some((event) => event.type !== "mouse" || event.action !== "motion" || event.button !== 3)) gifPlayer?.noteInteraction();
  // Until the saved starting state is fully restored, whatever this input
  // changes (sidebar toggled or moved, another chat opened) is kept by it.
  startingStateRestorer.userInput(() => {
    for (const event of events) {
      if (event.type === "mouse") handleMouse(event);
      else handleKey(event);
      if (!running) break;
    }
  });
  // Folders expand from keys, clicks and jumps alike; save the set once per batch.
  bestEffort("sidebar_folder_expansion", () => persistSidebarFolderExpansion(state));
}

let startingStatePersisted = false;

function persistStartingStateOnce(): void {
  if (startingStatePersisted) return;
  try {
    saveTuiStartingState(captureTuiStartingState(state, startingStateRestorer.pendingState?.accountId ?? null));
    startingStatePersisted = true;
  } catch (error) {
    debugLog("starting_state.save_failed", { error: error instanceof Error ? error.message : String(error) });
  }
}

// Every way out ends here, including a second signal during the shutdown
// drain and crashes: never leave the terminal raw or helper processes running.
process.on("exit", (code) => {
  debugLog("shutdown.exit", { code, childrenRunning: trackedChildProcessCount() });
  bestEffort("starting_state", persistStartingStateOnce);
  bestEffort("sidebar_folder_expansion", () => persistSidebarFolderExpansion(state));
  restoreTerminal();
  bestEffort("data_cache", flushDataCacheSync);
  killTrackedChildProcesses("SIGTERM");
});
process.on("SIGINT", () => cleanup("SIGINT"));
process.on("SIGTERM", () => cleanup("SIGTERM"));
process.on("SIGHUP", () => cleanup("SIGHUP"));
process.on("uncaughtException", (error) => {
  debugLog("process.uncaught_exception", { error: error instanceof Error ? error.stack ?? error.message : String(error) });
  running = false;
  restoreTerminal();
  bestEffort("fatal.report", () => console.error(`Fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`));
  process.exit(1);
});
// A background task that forgot a .catch must not take the whole client down.
process.on("unhandledRejection", (reason) => {
  debugLog("process.unhandled_rejection", { error: reason instanceof Error ? reason.stack ?? reason.message : String(reason) });
});

main().catch(async (error) => {
  disconnectMemberListGateway();
  disconnectAppGateway();
  await whatsAppController.shutdown().catch(() => {});
  await instagramController.shutdown().catch(() => {});
  flushDataCacheSync();
  restoreTerminal();
  console.error(`Fatal: ${(error as Error).message}`);
  process.exit(1);
});
