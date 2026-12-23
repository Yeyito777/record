import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { INSTAGRAM_GUILD_ID, WHATSAPP_GUILD_ID, whatsappChannelId } from "../chatproviders";
import { createInitialState } from "../state";
import { inlineImageSourcesForMessage } from "../inlineimage";
import { WhatsAppController, type WhatsAppBackendHandle, type WhatsAppControllerOptions } from "./controller";
import { renderStatusLine } from "../statusline";
import { renderTimelineLines } from "../timeline";
import { render } from "../render";
import { loadWhatsAppCache, type WhatsAppCacheSnapshot } from "./cache";
import { MAX_WHATSAPP_MESSAGES_PER_CHAT } from "./integration";
import { WHATSAPP_MUTE_FOREVER_END_MS } from "./mute";
import type {
  WhatsAppBackendEventListener,
  WhatsAppBackendEventMap,
  WhatsAppBackendEventName,
  WhatsAppConnectionState,
  WhatsAppLoginResult,
  WhatsAppMessage,
} from "./types";

class FakeBackend implements WhatsAppBackendHandle {
  state: WhatsAppConnectionState = { status: "idle" };
  isConnected = false;
  cancelled = false;
  shutdownCalled = false;
  started = 0;
  sentTexts: string[] = [];
  sentImageBatches: Array<{ caption: string; count: number }> = [];
  sentExpirations: Array<number | undefined> = [];
  historyRequests: Array<{ count: number; oldestId: string; oldestTimestampMs: number }> = [];
  mediaDownloads: Array<{
    messageId: string;
    recoveryAnchor?: import("./types").WhatsAppMediaRecoveryAnchor;
  }> = [];
  mediaDownloadBytes: Uint8Array | null = null;
  readMessageIds: string[] = [];
  muteRequests: Array<{ chatId: string; muted: boolean }> = [];
  muteError: Error | null = null;
  private resolveLogin: ((result: WhatsAppLoginResult) => void) | null = null;
  private readonly listeners = new Map<WhatsAppBackendEventName, Set<(event: unknown) => void>>();

  startLogin(): Promise<WhatsAppLoginResult> {
    this.started += 1;
    return new Promise((resolve) => { this.resolveLogin = resolve; });
  }

  cancelLogin(): boolean {
    this.cancelled = true;
    this.resolveLogin?.({ status: "cancelled" });
    return true;
  }

  async shutdown(): Promise<void> {
    this.shutdownCalled = true;
  }

  async logout(): Promise<void> {
    this.shutdownCalled = true;
    this.isConnected = false;
  }

  async sendText(
    chatId: string,
    text: string,
    _quoted?: import("./types").WhatsAppMessage,
    ephemeralExpirationSeconds?: number,
    _messageId?: string,
  ): Promise<WhatsAppMessage> {
    this.sentTexts.push(text);
    this.sentExpirations.push(ephemeralExpirationSeconds);
    return {
      key: { id: "sent-1", chatId, fromMe: true },
      id: "sent-1",
      chatId,
      senderId: "self@s.whatsapp.net",
      fromMe: true,
      timestampMs: 123_000,
      content: { kind: "text" as const, text },
    };
  }

  async sendImages(
    chatId: string,
    images: import("./worker-protocol").WhatsAppImageUpload[],
    caption: string,
    _quoted?: WhatsAppMessage,
    _ephemeralExpirationSeconds?: number,
    _messageIds?: string[],
  ): Promise<WhatsAppMessage[]> {
    this.sentImageBatches.push({ caption, count: images.length });
    return images.map((image, index) => ({
      key: { id: `sent-image-${index + 1}`, chatId, fromMe: true },
      id: `sent-image-${index + 1}`,
      chatId,
      senderId: "self@s.whatsapp.net",
      fromMe: true,
      timestampMs: 123_000 + index,
      content: {
        kind: "media" as const,
        mediaKind: "image" as const,
        mimeType: image.mediaType,
        ...(index === 0 && caption ? { caption } : {}),
      },
    }));
  }

  async markRead(keys: import("./types").WhatsAppMessageKey[]): Promise<void> {
    this.readMessageIds.push(...keys.map((key) => key.id));
  }

  async sendReaction(key: import("./types").WhatsAppMessageKey, emoji: string): Promise<import("./types").WhatsAppReactionEvent> {
    return { target: key, reaction: { senderId: "self@s.whatsapp.net", fromMe: true, emoji } };
  }

  async fetchHistory(
    count: number,
    oldestKey: import("./types").WhatsAppMessageKey,
    oldestTimestampMs: number,
  ): Promise<string> {
    this.historyRequests.push({ count, oldestId: oldestKey.id, oldestTimestampMs });
    return `history-${this.historyRequests.length}`;
  }

  async downloadMedia(
    message: import("./types").WhatsAppMessage,
    destinationPath: string,
    recoveryAnchor?: import("./types").WhatsAppMediaRecoveryAnchor,
  ): Promise<import("./worker-protocol").WhatsAppDownloadMediaResult> {
    this.mediaDownloads.push({ messageId: message.id, recoveryAnchor });
    if (this.mediaDownloadBytes) {
      mkdirSync(dirname(destinationPath), { recursive: true });
      writeFileSync(destinationPath, this.mediaDownloadBytes);
    }
    return { path: destinationPath, sizeBytes: this.mediaDownloadBytes?.byteLength ?? 0 };
  }

  pictureRequests: string[] = [];

  async profilePictureUrl(jid: string): Promise<string | null> {
    this.pictureRequests.push(jid);
    return `https://pps.whatsapp.net/${jid}.jpg`;
  }

  async setChatMuted(chatId: string, muted: boolean): Promise<import("./worker-protocol").WhatsAppSetChatMutedResult> {
    this.muteRequests.push({ chatId, muted });
    if (this.muteError) throw this.muteError;
    return { mutedUntilMs: muted ? WHATSAPP_MUTE_FOREVER_END_MS : null };
  }

  on<K extends WhatsAppBackendEventName>(event: K, listener: WhatsAppBackendEventListener<K>): () => void {
    let listeners = this.listeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(event, listeners);
    }
    listeners.add(listener as (event: unknown) => void);
    return () => listeners?.delete(listener as (event: unknown) => void);
  }

  emit<K extends WhatsAppBackendEventName>(event: K, payload: WhatsAppBackendEventMap[K]): void {
    if (event === "state") {
      this.state = payload as WhatsAppConnectionState;
      this.isConnected = this.state.status === "connected";
    }
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }
}

class DelayedShutdownBackend extends FakeBackend {
  private finishShutdown: (() => void) | null = null;

  override async shutdown(): Promise<void> {
    this.shutdownCalled = true;
    await new Promise<void>((resolve) => { this.finishShutdown = resolve; });
  }

  releaseShutdown(): void {
    this.finishShutdown?.();
  }
}

function fixture(options: Pick<WhatsAppControllerOptions, "historyPageDelayMs" | "historyRequestTimeoutMs" | "recentHistoryIntervalMs" | "sendShutdownTimeoutMs" | "loadCache" | "newerFooterGraceMs" | "resyncAfterOfflineMs" | "chatIsBehind"> = {}) {
  const state = createInitialState(null, "/tmp/config.json");
  const backend = new FakeBackend();
  let renders = 0;
  const authDirectory = join(mkdtempSync(join(tmpdir(), "record-wa-controller-")), "auth");
  const controller = new WhatsAppController(state, () => { renders += 1; }, {
    backendFactory: () => backend,
    authDirectory,
    successModalDelayMs: 0,
    historyPageDelayMs: options.historyPageDelayMs ?? 0,
    historyRequestTimeoutMs: options.historyRequestTimeoutMs ?? 1_000,
    recentHistoryIntervalMs: options.recentHistoryIntervalMs,
    sendShutdownTimeoutMs: options.sendShutdownTimeoutMs ?? 50,
    loadCache: options.loadCache,
    newerFooterGraceMs: options.newerFooterGraceMs,
    resyncAfterOfflineMs: options.resyncAfterOfflineMs,
    chatIsBehind: options.chatIsBehind,
  });
  return { state, backend, controller, authDirectory, renders: () => renders };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function raceMessage(id: string, chatId: string, timestampMs = 10, fromMe = false): WhatsAppMessage {
  return {
    id, chatId, key: { id, chatId, fromMe }, fromMe, timestampMs,
    senderId: fromMe ? "self@s.whatsapp.net" : chatId,
    content: { kind: "text", text: id },
  };
}

function historyPage(messages: WhatsAppMessage[], requestId?: string): WhatsAppBackendEventMap["history"] {
  return { chats: [], contacts: [], messages, skippedMessages: 0, syncKind: "on-demand", requestId };
}

function raceFixture(jid = "race@s.whatsapp.net") {
  const result = fixture();
  const { backend, controller } = result;
  backend.emit("state", {
    status: "connected", resumed: true, connectedAtMs: 1,
    account: { id: "self@s.whatsapp.net" },
  });
  backend.emit("history", historyPage([raceMessage("original", jid, 100)]));
  controller.openChannel(whatsappChannelId(jid));
  return { ...result, jid };
}

const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test("profile pictures are asked for only while connected", async () => {
  const { backend, controller } = fixture();
  await expect(controller.profilePictureUrl("15551234567@s.whatsapp.net")).rejects.toThrow("not connected");
  expect(backend.pictureRequests).toEqual([]);
  backend.isConnected = true;
  expect(await controller.profilePictureUrl("15551234567@s.whatsapp.net")).toBe("https://pps.whatsapp.net/15551234567@s.whatsapp.net.jpg");
  expect(backend.pictureRequests).toEqual(["15551234567@s.whatsapp.net"]);
});

test("send → immediate quit → reopen retains an acknowledgement arriving during shutdown", async () => {
  const { backend, controller, jid, authDirectory } = raceFixture();
  const send = deferred<WhatsAppMessage>();
  backend.sendText = () => send.promise;
  controller.sendMessage("I'm in bader");
  const closing = controller.shutdown();
  send.resolve({ ...raceMessage("delivered", jid, Date.now(), true),
    content: { kind: "text", text: "I'm in bader" } });
  await closing;

  const cached = await loadWhatsAppCache(join(dirname(authDirectory), "cache.json"));
  expect(cached?.messagesByChatId[jid]?.some(message => message.id === "delivered")).toBe(true);
  const restored = createInitialState(null, "/tmp/config.json");
  const reopened = new WhatsAppController(restored, () => {}, { authDirectory, backendFactory: () => new FakeBackend() });
  try {
    expect(await reopened.restoreCachedChannel(whatsappChannelId(jid))).toBe(true);
    expect(restored.timeline.messages.filter(message => message.content === "I'm in bader")).toHaveLength(1);
    expect(restored.timeline.messages.at(-1)?.localStatus).toBeUndefined();
    expect(readdirSync(join(dirname(authDirectory), "outbox"))).toEqual([]);
  } finally {
    await reopened.shutdown();
    rmSync(dirname(authDirectory), { recursive: true, force: true });
  }
});

test("a send that outlives shutdown stays visible on restart and an exact echo confirms it once", async () => {
  const { state, backend, controller, jid, authDirectory } = raceFixture();
  const send = deferred<WhatsAppMessage>();
  let wireId = "";
  backend.sendText = (_jid, _text, _quoted, _expiration, id) => { wireId = id!; return send.promise; };
  controller.sendMessage("I'm in bader");
  expect(state.timeline.messages.at(-1)?.localStatus).toBe("pending");
  await controller.shutdown();

  const restored = createInitialState(null, "/tmp/config.json");
  const newBackend = new FakeBackend();
  const reopened = new WhatsAppController(restored, () => {}, { authDirectory, backendFactory: () => newBackend });
  try {
    expect(await reopened.restoreCachedChannel(whatsappChannelId(jid))).toBe(true);
    expect(restored.timeline.messages.at(-1)).toMatchObject({ content: "I'm in bader", localStatus: "unconfirmed" });
    expect(newBackend.sentTexts).toEqual([]); // Never automatically resend a possibly delivered message.
    const echo = { ...raceMessage(wireId, jid, Date.now(), true), content: { kind: "text" as const, text: "I'm in bader" } };
    newBackend.emit("messages", { kind: "upsert", upsertType: "append", messages: [echo], skippedMessages: 0 });
    newBackend.emit("history", historyPage([echo]));
    expect(restored.timeline.messages.filter(message => message.content === "I'm in bader")).toHaveLength(1);
    expect(restored.timeline.messages.at(-1)?.localStatus).toBeUndefined();
  } finally {
    await reopened.shutdown();
    rmSync(dirname(authDirectory), { recursive: true, force: true });
  }
});

test.each(["pending", "confirmed"] as const)("force-exiting with a %s send before the cache flush still recovers it", async (status) => {
  const directory = mkdtempSync(join(tmpdir(), "record-wa-forced-exit-"));
  const authDirectory = join(directory, "auth");
  const child = spawnSync(process.execPath, ["-e", `
    import { WhatsAppController } from "./src/whatsapp/controller.ts";
    import { createInitialState } from "./src/state.ts";
    import { whatsappChannelId } from "./src/chatproviders.ts";
    const state = createInitialState(null, "/tmp/config.json");
    const backend = {
      state: { status: "connected" }, isConnected: true,
      on: () => () => {}, fetchHistory: async () => "history", markRead: async () => {},
      sendText: (chatId, text, _quote, _expiration, id) => ${status === "pending"
        ? "new Promise(() => {})"
        : `Promise.resolve({ id, chatId, key: { id, chatId, fromMe: true }, fromMe: true,
          timestampMs: Date.now(), content: { kind: "text", text } })`},
    };
    const controller = new WhatsAppController(state, () => {}, {
      authDirectory: ${JSON.stringify(authDirectory)}, backendFactory: () => backend, cacheSaveDelayMs: 60000,
    });
    state.whatsapp.account = { id: "self:4@s.whatsapp.net" };
    state.whatsapp.chatsById["person@s.whatsapp.net"] = { id: "person@s.whatsapp.net", kind: "direct" };
    controller.openChannel(whatsappChannelId("person@s.whatsapp.net"));
    controller.sendMessage("I'm in bader");
    for (let i = 0; i < 8; i++) await Promise.resolve();
    process.exit(0);
  `], { cwd: join(import.meta.dir, "../.."), encoding: "utf8" });
  expect(child.status).toBe(0);
  expect(child.stderr).toBe("");
  expect(await loadWhatsAppCache(join(directory, "cache.json"))).toBeNull();
  const restored = createInitialState(null, "/tmp/config.json");
  const backend = new FakeBackend();
  const reopened = new WhatsAppController(restored, () => {}, { authDirectory, backendFactory: () => backend });
  try {
    await reopened.restoreCachedChannel(whatsappChannelId("person@s.whatsapp.net"));
    backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1,
      account: { id: "self:5@s.whatsapp.net" } });
    expect(restored.sidebar.cachedChannelsByGuildId[WHATSAPP_GUILD_ID]?.some(channel =>
      channel.id === whatsappChannelId("person@s.whatsapp.net"))).toBe(true);
    expect(reopened.openChannel(whatsappChannelId("person@s.whatsapp.net"))).toBe(true);
    expect(restored.timeline.messages[0]?.content).toBe("I'm in bader");
    expect(restored.timeline.messages[0]?.localStatus).toBe(status === "pending" ? "unconfirmed" : undefined);
    expect(backend.sentTexts).toEqual([]);
  } finally {
    await reopened.shutdown();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("restart retains only unconfirmed images after a partially delivered image batch", async () => {
  const { state, backend, controller, authDirectory, jid } = raceFixture();
  let ids: string[] = [];
  backend.sendImages = (_jid, _images, _caption, _quote, _expiry, messageIds) => {
    ids = messageIds!;
    return new Promise(() => {});
  };
  state.pendingImages = [
    { mediaType: "image/png", base64: "b25l", sizeBytes: 3 },
    { mediaType: "image/png", base64: "dHdv", sizeBytes: 3 },
  ];
  controller.sendMessage("caption");
  backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0,
    messages: [{ ...raceMessage(ids[0]!, jid, Date.now(), true),
      content: { kind: "media", mediaKind: "image", caption: "caption" } }] });
  await controller.shutdown();
  const restored = createInitialState(null, "/tmp/config.json");
  const newBackend = new FakeBackend();
  const reopened = new WhatsAppController(restored, () => {}, { authDirectory, backendFactory: () => newBackend });
  try {
    await reopened.restoreCachedChannel(whatsappChannelId(jid));
    const local = restored.timeline.messages.find(message => message.localStatus)!;
    expect(local.localStatus).toBe("unconfirmed");
    expect(local.content).toBe("");
    expect(local.attachments).toHaveLength(1);
    expect(restored.localAttachmentImages[local.attachments[0]!.id]?.base64).toBe("dHdv");
    newBackend.emit("history", historyPage([{ ...raceMessage(ids[1]!, jid, Date.now(), true),
      content: { kind: "media", mediaKind: "image" } }]));
    expect(restored.timeline.messages.some(message => message.localStatus)).toBe(false);
    expect(newBackend.sentImageBatches).toEqual([]);
  } finally {
    await reopened.shutdown();
    rmSync(dirname(authDirectory), { recursive: true, force: true });
  }
});

test("a failed write-ahead save leaves the draft intact and never contacts WhatsApp", async () => {
  const { state, backend, controller, authDirectory } = raceFixture();
  const outbox = join(dirname(authDirectory), "outbox");
  const target = mkdtempSync(join(tmpdir(), "record-wa-unsafe-outbox-"));
  symlinkSync(target, outbox);
  state.editor.buffer = "I'm in bader";
  try {
    controller.sendMessage(state.editor.buffer);
    await settle();
    expect(backend.sentTexts).toEqual([]);
    expect(state.editor.buffer).toBe("I'm in bader");
    expect(state.timeline.messages.some(message => message.localStatus)).toBe(false);
  } finally {
    await controller.shutdown();
    rmSync(dirname(authDirectory), { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

describe("WhatsApp recent-history reconciliation", () => {
  // Footer mechanics with evidence that the chat is behind; detecting that
  // evidence is covered by "WhatsApp newer-messages footer" below.
  const behindFixture = (options: Parameters<typeof fixture>[0] = {}) =>
    fixture({ newerFooterGraceMs: 0, chatIsBehind: () => true, ...options });
  const jid = "repair@s.whatsapp.net";
  const connected: WhatsAppConnectionState = {
    status: "connected", resumed: true, connectedAtMs: 1,
    account: { id: "self@s.whatsapp.net" },
  };
  const fullHistory = () => Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT },
    (_, index) => raceMessage(`cached-${index}`, jid, (index + 1) * 1_000));
  const expectRecentLoading = (state: ReturnType<typeof createInitialState>) => {
    expect(state.timeline.loading).toBe(false);
    expect(state.timeline.loadingOlder).toBe(false);
    expect(state.timeline.loadingNewer).toBe(true);
    expect(renderTimelineLines({ ...state.timeline }, 80, 10, state.notice).allLines.at(-1))
      .toContain("Loading newer messages");
  };
  const expectSilentRecheck = (state: ReturnType<typeof createInitialState>) => {
    expect(state.timeline.loading).toBe(false);
    expect(state.timeline.loadingOlder).toBe(false);
    expect(state.timeline.loadingNewer).toBe(false);
    expect(renderTimelineLines({ ...state.timeline }, 80, 10, state.notice).allLines.join(""))
      .not.toContain("Loading");
  };

  test("a restarted client reconciles a hydrated full cache without receiving startup history", async () => {
    const { state, backend, controller } = behindFixture({
      loadCache: async () => ({
        version: 1, savedAtMs: 1, account: { id: "self@s.whatsapp.net" },
        chats: [{ id: jid, kind: "direct", name: "Repair" }], contacts: [],
        messagesByChatId: { [jid]: fullHistory() },
      }),
    });
    try {
      expect(await controller.restoreCachedChannel(whatsappChannelId(jid))).toBe(true);
      expect(backend.historyRequests).toHaveLength(0);
      backend.emit("state", connected);
      await settle();
      expectRecentLoading(state);
      expect(backend.historyRequests[0]).toEqual({
        count: 50, oldestId: "cached-299", oldestTimestampMs: 300_000,
      });
      backend.emit("history", historyPage([raceMessage("missing-before-restart", jid, 299_500)], "history-1"));
      expect(state.timeline.messages.some(message => message.id === "missing-before-restart")).toBe(true);
      expect(state.timeline.loadingNewer).toBe(false);
    } finally {
      await controller.shutdown();
    }
  });

  test("a full cache shows recent loading on focus and reconnect without paging older", async () => {
    const { state, backend, controller } = behindFixture();
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      expectRecentLoading(state);
      expect(backend.historyRequests).toEqual([{
        count: 50, oldestId: "cached-299", oldestTimestampMs: 300_000,
      }]);
      controller.openChannel(whatsappChannelId(jid));
      expect(backend.historyRequests).toHaveLength(1);
      state.timeline.hasOlder = true;
      state.timeline.scrollOffset = 7;
      backend.emit("history", historyPage([
        raceMessage("missed", jid, 299_500),
        raceMessage("cached-299", jid, 300_000),
      ], "history-1"));
      await settle();
      expect(state.whatsapp.messagesByChatId[jid]).toHaveLength(MAX_WHATSAPP_MESSAGES_PER_CHAT);
      expect(state.timeline.messages.filter(message => message.id === "missed")).toHaveLength(1);
      expect(state.timeline.messages.filter(message => message.id === "cached-299")).toHaveLength(1);
      expect(state.timeline.scrollOffset).toBe(7);
      expect(state.timeline.hasOlder).toBe(true);
      expect(state.timeline.loadingOlder).toBe(false);
      expect(state.timeline.loadingNewer).toBe(false);
      expect(backend.historyRequests).toHaveLength(1);

      backend.emit("state", { status: "reconnecting", attempt: 1, delayMs: 1, disconnect: { code: 428, name: null } });
      expect(state.timeline.loadingNewer).toBe(false);
      backend.emit("state", connected);
      expectRecentLoading(state);
      expect(state.timeline.scrollOffset).toBe(7);
      expect(backend.historyRequests).toHaveLength(2);
      expect(backend.historyRequests[1]?.oldestId).toBe("cached-299");
    } finally {
      await controller.shutdown();
    }
  });

  for (const focus of ["prompt", "history"] as const) {
    test(`foreground resyncs animate at the bottom and preserve scrolled-up views with ${focus} focus`, async () => {
      const { state, backend, controller } = behindFixture();
      const write = spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        state.cols = 100;
        state.rows = 24;
        state.chatFocus = focus;
        backend.emit("state", connected);
        backend.emit("history", historyPage(fullHistory()));
        controller.openChannel(whatsappChannelId(jid));
        await settle();
        backend.emit("history", historyPage([], "history-1"));
        render(state);
        expect(state.timeline.scrollOffset).toBe(state.timeline.maxScroll);
        const lines = [...state.historyLines];
        const offsetBeforeRecheck = state.timeline.scrollOffset;

        backend.emit("state", { status: "reconnecting", attempt: 1, delayMs: 1, disconnect: { code: 428, name: null } });
        backend.emit("state", connected);
        expect(state.timeline.scrollOffset).toBe(Number.MAX_SAFE_INTEGER);
        expectRecentLoading(state);
        render(state);
        expect(state.timeline.scrollOffset).toBe(state.timeline.maxScroll);
        expect(state.timeline.scrollOffset).toBe(offsetBeforeRecheck + 1);
        expect(state.historyLines.slice(0, -1)).toEqual(lines);
        expect(state.historyLines.at(-1)).toContain("⠋ Loading newer messages");
        state.loadingFrameIndex = 1;
        render(state);
        expect(state.historyLines.at(-1)).toContain("⠙ Loading newer messages");
        await settle();
        backend.emit("history", historyPage([raceMessage("repaired", jid, 299_500)], "history-2"));
        render(state);
        expect(state.timeline.scrollOffset).toBe(state.timeline.maxScroll);
        expect(state.historyLines.join("")).not.toContain("Loading newer messages");

        // Starting and ending further no-op resyncs must leave a reader alone.
        state.timeline.scrollOffset = state.timeline.maxScroll - 1;
        render(state);
        const offset = state.timeline.scrollOffset;
        const visibleAnchor = state.historyLineAnchors[offset];
        for (const requestId of ["history-3", "history-4"]) {
          backend.emit("state", { status: "reconnecting", attempt: 1, delayMs: 1, disconnect: { code: 428, name: null } });
          backend.emit("state", connected);
          expectRecentLoading(state);
          render(state);
          expect(state.timeline.scrollOffset).toBe(offset);
          expect(state.historyLineAnchors[state.timeline.scrollOffset]).toBe(visibleAnchor);
          await settle();
          backend.emit("history", historyPage([], requestId));
          render(state);
          expect(state.timeline.scrollOffset).toBe(offset);
          expect(state.historyLineAnchors[state.timeline.scrollOffset]).toBe(visibleAnchor);
        }
      } finally {
        write.mockRestore();
        await controller.shutdown();
      }
    });
  }

  test("a failed foreground resync clears its footer without changing older-pagination state", async () => {
    const { state, backend, controller, renders } = behindFixture();
    const request = deferred<string>();
    backend.fetchHistory = () => request.promise;
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      state.timeline.hasOlder = true;
      expectRecentLoading(state);
      const beforeFailure = renders();
      request.reject(new Error("offline"));
      await settle();
      expect(state.timeline.loadingNewer).toBe(false);
      expect(state.timeline.loadingOlder).toBe(false);
      expect(state.timeline.hasOlder).toBe(true);
      expect(renders()).toBeGreaterThan(beforeFailure);
    } finally {
      await controller.shutdown();
    }
  });

  test("pending resync footers belong to the active chat when switching between cached chats", async () => {
    const { state, backend, controller } = behindFixture();
    const otherJid = "other@s.whatsapp.net";
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage([
        ...fullHistory(),
        ...fullHistory().map(message => ({
          ...message, chatId: otherJid, key: { ...message.key, chatId: otherJid },
        })),
      ]));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      expectRecentLoading(state);
      controller.openChannel(whatsappChannelId(otherJid));
      await settle();
      expectRecentLoading(state);
      backend.emit("history", historyPage([], "history-1"));
      expectRecentLoading(state);
      backend.emit("history", historyPage([], "history-2"));
      expect(state.timeline.loadingNewer).toBe(false);
      controller.openChannel(whatsappChannelId(jid));
      expectRecentLoading(state);
      await controller.shutdown();
      expect(state.timeline.loadingNewer).toBe(false);
    } finally {
      await controller.shutdown();
    }
  });

  test("periodically repairs the active chat silently, deduplicates requests and stops on shutdown", async () => {
    const { state, backend, controller } = behindFixture({ recentHistoryIntervalMs: 10 });
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      state.timeline.hasOlder = true;
      // Unrelated provider events must not clear the foreground sync spinner.
      backend.emit("chats", { kind: "update", chats: [{ id: jid, kind: "direct", name: "Repair" }] });
      expect(state.timeline.loadingOlder).toBe(false);
      expectRecentLoading(state);
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(backend.historyRequests).toHaveLength(1);
      backend.emit("history", historyPage([], "history-1"));
      expect(state.timeline.loadingNewer).toBe(false);
      backend.emit("messages", {
        kind: "upsert", upsertType: "notify", skippedMessages: 0,
        messages: [raceMessage("new-live-anchor", jid, 301_000)],
      });
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(backend.historyRequests).toHaveLength(2);
      expect(backend.historyRequests[1]?.oldestId).toBe("new-live-anchor");
      expectSilentRecheck(state);
      backend.emit("history", historyPage([raceMessage("repaired", jid, 300_500)], "history-2"));
      expect(state.timeline.loadingNewer).toBe(false);
      expect(state.timeline.messages.some(message => message.id === "repaired")).toBe(true);
      expect(state.timeline.hasOlder).toBe(true);
      state.timeline.channelId = "discord-channel";
      state.channelList.activeChannelId = "discord-channel";
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(backend.historyRequests).toHaveLength(2);
      backend.emit("state", { status: "reconnecting", attempt: 1, delayMs: 1, disconnect: { code: 428, name: null } });
      state.timeline.channelId = whatsappChannelId(jid);
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(backend.historyRequests).toHaveLength(2);
    } finally {
      await controller.shutdown();
    }
    const requests = backend.historyRequests.length;
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(backend.historyRequests).toHaveLength(requests);
  });

  for (const focus of ["prompt", "history"] as const) {
    test(`opening a chat exposes an existing periodic check without duplicating it (${focus} focus)`, async () => {
      const { state, backend, controller } = behindFixture({ recentHistoryIntervalMs: 10 });
      const write = spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        state.cols = 100;
        state.rows = 24;
        state.chatFocus = focus;
        backend.emit("state", connected);
        backend.emit("history", historyPage(fullHistory()));
        controller.openChannel(whatsappChannelId(jid));
        await settle();
        backend.emit("history", historyPage([], "history-1"));
        render(state);
        const lines = [...state.historyLines];
        const offset = state.timeline.scrollOffset;

        await new Promise(resolve => setTimeout(resolve, 25));
        expect(backend.historyRequests).toHaveLength(2);
        backend.emit("chats", { kind: "update", chats: [{ id: jid, kind: "direct" }] });
        expectSilentRecheck(state);
        render(state);
        expect(state.historyLines).toEqual(lines);
        expect(state.timeline.scrollOffset).toBe(offset);

        controller.openChannel(whatsappChannelId(jid));
        expect(backend.historyRequests).toHaveLength(2);
        expectRecentLoading(state);
        render(state);
        expect(state.historyLines.at(-1)).toContain("Loading newer messages");
        expect(state.timeline.scrollOffset).toBe(state.timeline.maxScroll);

        backend.emit("history", historyPage([], "history-2"));
        expectSilentRecheck(state);
        render(state);
        expect(state.historyLines).toEqual(lines);
        expect(state.timeline.scrollOffset).toBe(offset);
      } finally {
        write.mockRestore();
        await controller.shutdown();
      }
    });
  }

  test("recent loading survives timeline refreshes and clears on disconnect", async () => {
    const { state, backend, controller } = behindFixture();
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      expectRecentLoading(state);
      backend.emit("history", historyPage([raceMessage("unrelated-page", jid, 299_500)], "another-request"));
      expectRecentLoading(state);
      backend.emit("messages", {
        kind: "upsert", upsertType: "notify", skippedMessages: 0,
        messages: [raceMessage("live-message", jid, 301_000)],
      });
      expectRecentLoading(state);
      await controller.sendMessage("sent during sync");
      expectRecentLoading(state);
      backend.emit("state", { status: "reconnecting", attempt: 1, delayMs: 1, disconnect: { code: 428, name: null } });
      expectSilentRecheck(state);
      expect(state.timeline.messages.some(message => message.content === "sent during sync")).toBe(true);
    } finally {
      await controller.shutdown();
    }
  });

  test("recent-sync timeouts can retry and do not alter older-pagination state", async () => {
    const { state, backend, controller, renders } = behindFixture({ historyRequestTimeoutMs: 5 });
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      state.timeline.hasOlder = true;
      await settle();
      expectRecentLoading(state);
      const beforeTimeout = renders();
      await new Promise(resolve => setTimeout(resolve, 15));
      expect(state.timeline.hasOlder).toBe(true);
      expect(state.timeline.loadingOlder).toBe(false);
      expect(state.timeline.loadingNewer).toBe(false);
      expect(renders()).toBeGreaterThan(beforeTimeout);
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      backend.emit("history", historyPage([], "history-1"));
      controller.openChannel(whatsappChannelId(jid));
      expect(backend.historyRequests).toHaveLength(2);
      backend.emit("history", historyPage([], "history-2"));
      controller.openChannel(whatsappChannelId(jid));
      expect(backend.historyRequests).toHaveLength(3);
    } finally {
      await controller.shutdown();
    }
  });

  test("correlates early recent pages and resolves old LID keys through the canonical chat", async () => {
    const { state, backend, controller } = behindFixture();
    const calls: import("./types").WhatsAppMessageKey[] = [];
    backend.fetchHistory = async (_count, key) => {
      calls.push(key);
      backend.emit("history", historyPage([raceMessage("repaired", jid, 299_500)], `early-${calls.length}`));
      return `early-${calls.length}`;
    };
    try {
      backend.emit("state", connected);
      backend.emit("lid-mapping", { lid: "repair@lid", phoneId: jid });
      backend.emit("history", historyPage(fullHistory().map(message => ({
        ...message, key: { ...message.key, chatId: "repair@lid" },
      }))));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      expect(calls[0]).toMatchObject({ id: "cached-299", chatId: "repair@lid", alternateChatId: jid });
      expect(state.timeline.messages.some(message => message.id === "repaired")).toBe(true);
      expect(state.timeline.loadingOlder).toBe(false);
      expect(state.timeline.loadingNewer).toBe(false);
      controller.openChannel(whatsappChannelId(jid));
      expect(calls).toHaveLength(2);
    } finally {
      await controller.shutdown();
    }
  });

  for (const terminalPage of ["empty", "duplicate"] as const) {
    for (const early of [false, true]) {
      test(`completed sparse history shows recent loading on reopen/reconnect (${terminalPage}, early=${early})`, async () => {
        const { state, backend, controller } = behindFixture();
        const request = deferred<string>();
        const otherJid = "unsynced@s.whatsapp.net";
        const originalFetch = backend.fetchHistory.bind(backend);
        if (early) backend.fetchHistory = () => request.promise;
        try {
          backend.emit("state", connected);
          backend.emit("history", historyPage([
            raceMessage("oldest", jid, 100),
            raceMessage("latest", jid, 200),
            raceMessage("other", otherJid, 300),
          ]));
          controller.openChannel(whatsappChannelId(jid));
          expect(state.timeline.loadingOlder).toBe(true);
          expect(renderTimelineLines(state.timeline, 80, 10, state.notice).allLines.join(""))
            .toContain("Loading older messages");
          await settle();
          const requestId = early ? "early-terminal" : "history-1";
          backend.emit("history", historyPage(
            terminalPage === "empty" ? [] : [raceMessage("oldest", jid, 100)], requestId,
          ));
          if (early) {
            expect(state.timeline.loadingOlder).toBe(true);
            backend.fetchHistory = originalFetch;
            request.resolve(requestId);
            await settle();
          }
          expectSilentRecheck(state);
          expect(state.timeline.hasOlder).toBe(false);
          // Finished backfill rechecks the newest end at once, silently.
          expect(backend.historyRequests.at(-1)?.oldestId).toBe("latest");
          await settle();
          backend.emit("history", historyPage([], `history-${backend.historyRequests.length}`));
          expectSilentRecheck(state);
          const beforeExplicitPage = backend.historyRequests.length;
          controller.loadOlderHistory();
          expect(backend.historyRequests).toHaveLength(beforeExplicitPage);

          // Other chats still show a loader for their own unfinished backfill.
          controller.openChannel(whatsappChannelId(otherJid));
          expect(state.timeline.loadingOlder).toBe(true);
          controller.openChannel(whatsappChannelId(jid));
          expectRecentLoading(state);
          expect(backend.historyRequests.at(-1)?.oldestId).toBe("latest");
          await settle();

          // Repeated no-op rechecks never restart the exhausted oldest anchor.
          for (let i = 0; i < 2; i++) {
            backend.emit("state", { status: "reconnecting", attempt: 1, delayMs: 1, disconnect: { code: 428, name: null } });
            backend.emit("state", connected);
            expectRecentLoading(state);
            expect(backend.historyRequests.at(-1)?.oldestId).toBe("latest");
            await settle();
            backend.emit("history", historyPage([], `history-${backend.historyRequests.length}`));
            expectSilentRecheck(state);
          }
          // Recovery is still enabled after history is complete.
          controller.openChannel(whatsappChannelId(jid));
          await settle();
          backend.emit("history", historyPage(
            [raceMessage("repaired", jid, 150)], `history-${backend.historyRequests.length}`,
          ));
          expect(state.timeline.messages.some(message => message.id === "repaired")).toBe(true);
          expectSilentRecheck(state);
        } finally {
          await controller.shutdown();
        }
      });
    }
  }

  test("remembers a terminal page received while another chat is open, including LID migration", async () => {
    const { state, backend, controller } = behindFixture();
    const lid = "completed@lid";
    const otherJid = "pending@s.whatsapp.net";
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage([
        raceMessage("completed", lid, 100), raceMessage("pending", otherJid, 200),
      ]));
      controller.openChannel(whatsappChannelId(lid));
      await settle();
      controller.openChannel(whatsappChannelId(otherJid));
      await settle();
      backend.emit("history", historyPage([], "history-1"));
      expect(state.timeline.loadingOlder).toBe(true);
      backend.emit("lid-mapping", { lid, phoneId: jid });
      controller.openChannel(whatsappChannelId(jid));
      expectRecentLoading(state);
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("completed");
      await settle();
      controller.openChannel(whatsappChannelId(otherJid));
      expect(state.timeline.loadingOlder).toBe(true);
      backend.emit("history", historyPage([], "history-2"));
      expectSilentRecheck(state);
    } finally {
      await controller.shutdown();
    }
  });

  test("a changed gap anchor re-enables genuine older-history loading", async () => {
    const { state, backend, controller } = behindFixture();
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage([raceMessage("old", jid, 100)]));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      backend.emit("history", historyPage([], "history-1"));
      expectSilentRecheck(state);
      // The finished backfill's recheck of the newest end is still in flight.
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("old");
      backend.emit("messages", {
        kind: "upsert", upsertType: "notify", skippedMessages: 0,
        messages: [raceMessage("new-gap", jid, 10 * 24 * 60 * 60 * 1_000)],
      });
      controller.openChannel(whatsappChannelId(jid));
      // Older paging waits for that recheck instead of being dropped.
      expect(state.timeline.loadingOlder).toBe(true);
      await settle();
      backend.emit("history", historyPage([], "history-2"));
      expect(state.timeline.loadingOlder).toBe(true);
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("new-gap");
      await settle();
      backend.emit("history", historyPage([
        raceMessage("gap-fill", jid, 9 * 24 * 60 * 60 * 1_000),
      ], "history-3"));
      expect(state.timeline.messages.some(message => message.id === "gap-fill")).toBe(true);
      expect(state.timeline.loadingOlder).toBe(true); // next page remains queued
    } finally {
      await controller.shutdown();
    }
  });

  test("a short gap above the newest messages is repaired as soon as backfill finishes", async () => {
    // Messages missed while unlinked: too recent a gap to page backward into.
    const { state, backend, controller } = behindFixture();
    const day = 24 * 60 * 60 * 1_000;
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage([
        raceMessage("first", jid, day),
        raceMessage("before-gap", jid, 2 * day),
        raceMessage("after-gap", jid, 8 * day),
      ]));
      controller.openChannel(whatsappChannelId(jid));
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("first");
      await settle();
      backend.emit("history", historyPage([], "history-1"));
      expect(backend.historyRequests.at(-1)).toEqual({ count: 50, oldestId: "after-gap", oldestTimestampMs: 8 * day });
      await settle();
      backend.emit("history", historyPage([
        raceMessage("before-gap", jid, 2 * day),
        raceMessage("missed", jid, 5 * day),
      ], "history-2"));
      expect(state.timeline.messages.map(message => message.id)).toEqual(["first", "before-gap", "missed", "after-gap"]);
      expect(backend.historyRequests).toHaveLength(2);
      expectSilentRecheck(state);
    } finally {
      await controller.shutdown();
    }
  });

  test("a hole longer than one page is repaired page by page, even after moving to another chat", async () => {
    const { state, backend, controller } = behindFixture();
    const otherJid = "elsewhere@s.whatsapp.net";
    const known = Array.from({ length: 40 }, (_, index) => raceMessage(`known-${index}`, jid, 100 + index));
    const missed = Array.from({ length: 120 }, (_, index) => raceMessage(`missed-${index}`, jid, 1_000 + index));
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage([...known, raceMessage("newest", jid, 10_000), raceMessage("elsewhere", otherJid, 50)]));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      backend.emit("history", historyPage([], "history-1"));
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("newest");
      controller.openChannel(whatsappChannelId(otherJid));
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("elsewhere");
      await settle();
      backend.emit("history", historyPage(missed.slice(70), "history-2"));
      expect(backend.historyRequests.at(-1)).toEqual({ count: 50, oldestId: "missed-70", oldestTimestampMs: 1_070 });
      await settle();
      backend.emit("history", historyPage(missed.slice(20, 70), "history-4"));
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("missed-20");
      await settle();
      // A full page that reaches known messages closes the hole.
      backend.emit("history", historyPage([...known.slice(10), ...missed.slice(0, 20)], "history-5"));
      expect(backend.historyRequests).toHaveLength(5);
      expect(state.whatsapp.messagesByChatId[jid]).toHaveLength(known.length + missed.length + 1);
      controller.openChannel(whatsappChannelId(jid));
      expect(state.timeline.messages.map(message => message.id))
        .toEqual([...known, ...missed, raceMessage("newest", jid, 10_000)].map(message => message.id));
    } finally {
      await controller.shutdown();
    }
  });

  test("hole repair stops after one cache's worth of pages", async () => {
    const { backend, controller } = behindFixture();
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      for (let page = 1; page <= 10; page++) {
        await settle();
        if (backend.historyRequests.length < page) break;
        backend.emit("history", historyPage(Array.from({ length: 50 }, (_, index) =>
          raceMessage(`hole-${page}-${index}`, jid, 100 - page + index / 100)), `history-${page}`));
      }
      expect(backend.historyRequests).toHaveLength(Math.ceil(MAX_WHATSAPP_MESSAGES_PER_CHAT / 50));
    } finally {
      await controller.shutdown();
    }
  });

  test("failed backfill is not remembered as completed history", async () => {
    const { state, backend, controller } = behindFixture();
    const request = deferred<string>();
    const originalFetch = backend.fetchHistory.bind(backend);
    backend.fetchHistory = () => request.promise;
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage([raceMessage("oldest", jid, 100)]));
      controller.openChannel(whatsappChannelId(jid));
      expect(state.timeline.loadingOlder).toBe(true);
      request.reject(new Error("offline"));
      await settle();
      expectSilentRecheck(state);
      backend.fetchHistory = originalFetch;
      controller.openChannel(whatsappChannelId(jid));
      expect(state.timeline.loadingOlder).toBe(true);
      expect(backend.historyRequests.at(-1)?.oldestId).toBe("oldest");
    } finally {
      await controller.shutdown();
    }
  });
});

describe("WhatsApp loading races", () => {
  for (const confirmation of ["rpc", "echo", "alias-echo", "history"] as const) {
    test(`same-second sends stay in submission order with reversed ${confirmation} confirmations`, async () => {
      const { state, backend, controller, jid } = raceFixture("15551234567@s.whatsapp.net");
      const clock = spyOn(Date, "now").mockReturnValue(10_500);
      const sends: Array<{ message: WhatsAppMessage; result: ReturnType<typeof deferred<WhatsAppMessage>> }> = [];
      backend.sendText = (chatId, text, _quoted, _expiration, id) => {
        const result = deferred<WhatsAppMessage>();
        sends.push({ message: { ...raceMessage(id!, chatId, 10_000, true),
          content: { kind: "text", text } }, result });
        return result.promise;
      };
      const order = () => state.timeline.messages.filter(message => message.id !== "original").map(message => message.content);
      try {
        controller.sendMessage("first");
        controller.sendMessage("second");
        for (const send of [...sends].reverse()) {
          if (confirmation === "rpc") send.result.resolve(send.message);
          else if (confirmation === "echo" || confirmation === "alias-echo") backend.emit("messages", {
            kind: "upsert", upsertType: "notify", skippedMessages: 0,
            messages: [confirmation === "alias-echo" ? {
              ...send.message, chatId: "order@lid",
              key: { ...send.message.key, chatId: "order@lid", alternateChatId: jid },
            } : send.message],
          });
          else backend.emit("history", historyPage([send.message]));
          await settle();
          expect(order()).toEqual(["first", "second"]);
        }
        for (const send of sends) send.result.resolve(send.message);
        await settle();
        backend.emit("history", historyPage(sends.map(send => send.message).reverse()));
        expect(order()).toEqual(["first", "second"]);
        // Rebuilding from cache, without the outgoing/visible maps, must agree.
        controller.openChannel(whatsappChannelId("other@s.whatsapp.net"));
        controller.openChannel(whatsappChannelId(jid));
        expect(order()).toEqual(["first", "second"]);
      } finally {
        clock.mockRestore();
        await controller.shutdown();
      }
    });
  }

  test("same-second image batches preserve attachment order through partial echoes and reversed RPC results", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const clock = spyOn(Date, "now").mockReturnValue(10_500);
    const sent = deferred<WhatsAppMessage[]>();
    let ids: string[] = [];
    backend.sendImages = (_jid, _images, _caption, _quoted, _expiration, messageIds) => {
      ids = messageIds!;
      return sent.promise;
    };
    state.pendingImages = [
      { base64: "aW1hZ2U=", mediaType: "image/png", sizeBytes: 5 },
      { base64: "b3RoZXI=", mediaType: "image/png", sizeBytes: 5 },
    ];
    try {
      controller.sendMessage("caption");
      const images = ids.map(id => ({
        ...raceMessage(id, jid, 10_000, true),
        content: { kind: "media" as const, mediaKind: "image" as const },
      }));
      backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0, messages: [images[1]!] });
      expect(state.timeline.messages.slice(1).map(message => message.localStatus ?? message.id)).toEqual(["pending", ids[1]!]);
      backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0, messages: [images[0]!] });
      expect(state.timeline.messages.slice(1).map(message => message.id)).toEqual(ids);
      sent.resolve([...images].reverse());
      await settle();
      expect(state.timeline.messages.slice(1).map(message => message.id)).toEqual(ids);
      expect(state.whatsapp.messagesByChatId[jid]!.slice(1).map(message => message.id)).toEqual(ids);
    } finally {
      clock.mockRestore();
      await controller.shutdown();
    }
  });

  test("history reactions update evicted visible messages without defeating live removals", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const target = raceMessage("original", jid, 100).key;
    const reaction = { senderId: "friend", fromMe: false, emoji: "👍" };
    try {
      backend.emit("history", historyPage(Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT },
        (_, index) => raceMessage(`new-${index}`, jid, 200 + index))));
      backend.emit("history", { ...historyPage([]), reactions: [{ target, reaction }] });
      expect(state.timeline.messages.find(message => message.id === "original")?.reactions?.[0]?.emoji.name).toBe("👍");
      backend.emit("history", { ...historyPage([]), reactions: [{ target, reaction: { ...reaction, emoji: "❤️" } }] });
      expect(state.timeline.messages.find(message => message.id === "original")?.reactions?.[0]?.emoji.name).toBe("❤️");
      backend.emit("reactions", [{ target, reaction: { ...reaction, emoji: "" } }]);
      backend.emit("history", { ...historyPage([]), reactions: [{ target, reaction }] });
      expect(state.timeline.messages.find(message => message.id === "original")?.reactions).toEqual([]);
    } finally { await controller.shutdown(); }
  });
  test("a late alias reaction cannot resurrect a newer canonical removal", async () => {
    const phone = "15551234567@s.whatsapp.net";
    const lid = "alias@lid";
    const { state, backend, controller } = raceFixture(phone);
    const reaction = { senderId: "friend", fromMe: false, emoji: "👍" };
    const target = raceMessage("original", phone, 100).key;
    try {
      backend.emit("reactions", [{ target, reaction }]);
      backend.emit("reactions", [{ target: { ...target, chatId: lid }, reaction: { ...reaction, emoji: "❤️" } }]);
      backend.emit("lid-mapping", { lid, phoneId: phone });
      expect(state.timeline.messages[0]?.reactions?.[0]?.emoji.name).toBe("❤️");
      backend.emit("reactions", [{ target, reaction: { ...reaction, emoji: "" } }]);
      backend.emit("history", historyPage([raceMessage("original", phone, 100)]));
      expect(state.timeline.messages[0]?.reactions).toEqual([]);
    } finally { await controller.shutdown(); }
  });
  test("identity migration preserves evicted visible message channel IDs", async () => {
    const lid = "retained@lid";
    const phone = "15551234567@s.whatsapp.net";
    const { state, backend, controller } = raceFixture(lid);
    try {
      backend.emit("history", historyPage(Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT },
        (_, index) => raceMessage(`new-${index}`, lid, 200 + index))));
      backend.emit("lid-mapping", { lid, phoneId: phone });
      expect(state.timeline.messages.find(message => message.id === "original")?.channelId).toBe(whatsappChannelId(phone));
      expect(state.timeline.messages.every(message => message.channelId === state.timeline.channelId)).toBe(true);
    } finally { await controller.shutdown(); }
  });
  test("keeps acknowledged sends visible even when history immediately evicts them from cache", async () => {
    for (const missingTimestamp of [false, true]) {
      const { state, backend, controller, jid } = raceFixture();
      const sent = deferred<WhatsAppMessage>();
      backend.sendText = () => sent.promise;
      try {
        controller.sendMessage("my sent message");
        const local = state.timeline.messages.find(message => message.localStatus)!;
        backend.emit("history", historyPage(Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT },
          (_, index) => raceMessage(`future-${index}`, jid, local.timestamp + 1000 + index))));
        sent.resolve({
          ...raceMessage("confirmed", jid, 150, true),
          timestampMs: missingTimestamp ? null : 150,
          content: { kind: "text", text: "my sent message" },
        });
        await settle();
        expect(state.whatsapp.messagesByChatId[jid]!.some(message => message.id === "confirmed")).toBe(false);
        expect(state.timeline.messages.filter(message => message.content === "my sent message")).toHaveLength(1);
        const confirmed = state.timeline.messages.find(message => message.id === "confirmed")!;
        expect(confirmed.localStatus).toBeUndefined();
        expect(confirmed.timestamp).toBe(missingTimestamp ? local.timestamp : 150);
        backend.emit("history", historyPage([]));
        expect(state.timeline.messages.find(message => message.id === "confirmed")?.content).toBe("my sent message");
      } finally { await controller.shutdown(); }
    }
  });

  test("stale replay cannot overwrite an evicted visible edit or move its viewport", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      backend.emit("history", historyPage(Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT },
        (_, index) => raceMessage(`new-${index}`, jid, 200 + index))));
      backend.emit("messages", { kind: "update", skippedMessages: 0,
        messages: [{ ...raceMessage("original", jid, 100), content: { kind: "text", text: "edited" } }] });
      state.timeline.maxScroll = 100;
      state.timeline.scrollOffset = 20;
      backend.emit("messages", { kind: "upsert", upsertType: "append", skippedMessages: 0,
        messages: [raceMessage("original", jid, 100), raceMessage("even-older", jid, 50)] });
      expect(state.timeline.messages.find(message => message.id === "original")?.content).toBe("edited");
      expect(state.timeline.scrollOffset).toBe(20);
      expect(state.timeline.maxScroll).toBe(100);
      backend.emit("history", historyPage([raceMessage("original", jid, 100)]));
      expect(state.timeline.messages.find(message => message.id === "original")?.content).toBe("edited");
      expect(state.timeline.scrollOffset).toBe(20);
    } finally { await controller.shutdown(); }
  });

  test("new notifications do not pull a reader to the bottom or mark unread text read", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      const reads = backend.readMessageIds.length;
      state.timeline.maxScroll = 100;
      state.timeline.scrollOffset = 20;
      backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0,
        messages: [raceMessage("new-notification", jid, 300)] });
      expect(state.timeline.scrollOffset).toBe(20);
      expect(state.timeline.maxScroll).toBe(100);
      expect(backend.readMessageIds).toHaveLength(reads);
      state.timeline.scrollOffset = 100;
      backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0,
        messages: [raceMessage("next-notification", jid, 400)] });
      expect(state.timeline.scrollOffset).toBe(Number.MAX_SAFE_INTEGER);
      expect(backend.readMessageIds).toContain("next-notification");
    } finally { await controller.shutdown(); }
  });

  test("timestamp-less messages keep a stable time across refreshes", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      backend.emit("messages", { kind: "upsert", upsertType: "append", skippedMessages: 0,
        messages: [{ ...raceMessage("no-time", jid), timestampMs: null }] });
      const timestamp = state.timeline.messages.find(message => message.id === "no-time")!.timestamp;
      await new Promise(resolve => setTimeout(resolve, 5));
      backend.emit("history", historyPage([raceMessage("later", jid, timestamp + 1)]));
      expect(state.timeline.messages.find(message => message.id === "no-time")!.timestamp).toBe(timestamp);
      expect(state.timeline.messages.at(-1)!.id).toBe("later");
    } finally { await controller.shutdown(); }
  });

  test("routine cache hydration does not create a statusline block", async () => {
    const cache = deferred<WhatsAppCacheSnapshot | null>();
    const { state, controller } = fixture({ loadCache: () => cache.promise });
    try {
      controller.openRoot();
      expect(state.sidebar.providerStatusByGuildId[WHATSAPP_GUILD_ID]).toBeUndefined();
      expect(renderStatusLine(state, 160).lines.join("")).not.toContain("Loading WhatsApp cache");
    } finally {
      cache.resolve(null);
      await settle();
      await controller.shutdown();
    }
  });

  test("history loading stays in the timeline, not the statusline, during queued pages and pending sends", async () => {
    const { state, backend, controller } = fixture({ historyPageDelayMs: 60_000 });
    const jid = "loading@g.us";
    const sent = deferred<WhatsAppMessage>();
    backend.sendText = () => sent.promise;
    backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1 });
    backend.emit("history", historyPage([raceMessage("recent", jid, 100)]));
    controller.openChannel(whatsappChannelId(jid));
    try {
      await settle();
      backend.emit("history", historyPage([raceMessage("older", jid, 50)], "history-1"));
      expect(state.timeline.loadingOlder).toBe(true);
      controller.sendMessage("still sending");
      expect(state.notice.text).toBe("");
      expect(renderStatusLine(state, 80).lines.join("")).not.toContain("Loading WhatsApp");
      expect(renderTimelineLines(state.timeline, 80, 40, state.notice).lines.join("")).toContain("Loading older messages");
      controller.loadOlderHistory();
      expect(backend.historyRequests).toHaveLength(1); // queued request is deduplicated
      await controller.shutdown();
      expect(state.timeline.loadingOlder).toBe(false);
      expect(renderStatusLine(state, 80).lines.join("")).not.toContain("Loading WhatsApp");
      sent.resolve(raceMessage("after-shutdown", jid, 200, true));
      await settle();
      expect(state.timeline.messages.some(message => message.id === "after-shutdown")).toBe(false);
    } finally { await controller.shutdown(); }
  });

  test("opening an empty chat begins paging when its first history anchor arrives", async () => {
    const { state, backend, controller } = fixture();
    const jid = "empty@g.us";
    backend.emit("state", { status: "connecting", source: "saved-session", attempt: 0 });
    backend.emit("chats", { kind: "upsert", chats: [{ id: jid, kind: "group" }] });
    controller.openChannel(whatsappChannelId(jid));
    try {
      expect(state.timeline.loading).toBe(true);
      expect(renderStatusLine(state, 80).lines.join("")).toContain("Connecting WhatsApp");
      expect(renderStatusLine(state, 160).lines.join("").match(/WhatsApp/g)).toHaveLength(1);
      backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1 });
      expect(backend.historyRequests).toHaveLength(0);
      backend.emit("history", { ...historyPage([raceMessage("anchor", jid, 100)]), syncKind: "recent" });
      expect(backend.historyRequests).toHaveLength(1);
      expect(state.timeline.loading).toBe(false);
      expect(state.timeline.loadingOlder).toBe(true);
      await settle();
      backend.emit("history", historyPage([], "history-1"));
      expect(state.timeline.loadingOlder).toBe(false);
      expect(state.timeline.hasOlder).toBe(false);
      backend.emit("history", { ...historyPage([raceMessage("other-chat", "other@g.us")]), syncKind: "recent" });
      expect(state.timeline.hasOlder).toBe(false);
    } finally { await controller.shutdown(); }
  });

  test("delayed cache hydration cannot overwrite live messages, account, or unread state", async () => {
    const cache = deferred<WhatsAppCacheSnapshot | null>();
    const { state, backend, controller } = fixture({ loadCache: () => cache.promise });
    const jid = "cache@g.us";
    backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1, account: { id: "self", name: "Live" } });
    backend.emit("history", historyPage([raceMessage("original", jid, 100)]));
    controller.openChannel(whatsappChannelId(jid));
    backend.emit("messages", { kind: "update", skippedMessages: 0,
      messages: [{ ...raceMessage("original", jid, 100), content: { kind: "text", text: "live edit" } }] });
    try {
      cache.resolve({ version: 1, savedAtMs: 1, account: { id: "self", name: "Old" }, contacts: [],
        chats: [{ id: jid, kind: "group", unreadCount: 10 }],
        messagesByChatId: { [jid]: [raceMessage("original", jid, 100), raceMessage("cached-older", jid, 50)] } });
      await controller.restoreCachedChannel(whatsappChannelId(jid));
      expect(state.whatsapp.account!.name).toBe("Live");
      expect(state.whatsapp.chatsById[jid]!.unreadCount).toBe(0);
      expect(state.whatsapp.messagesByChatId[jid]!.find(message => message.id === "original")!.content).toEqual({ kind: "text", text: "live edit" });
      expect(state.timeline.messages.find(message => message.id === "original")!.content).toBe("live edit");
      expect(state.timeline.messages.some(message => message.id === "cached-older")).toBe(true);
    } finally { await controller.shutdown(); }
  });

  test("overlapping failed reactions do not resurrect either optimistic value", async () => {
    for (const newestFirst of [false, true]) {
      const { state, backend, controller } = raceFixture();
      try {
        const older = deferred<import("./types").WhatsAppReactionEvent>();
        const newer = deferred<import("./types").WhatsAppReactionEvent>();
        backend.sendReaction = () => older.promise;
        const first = controller.reactToMessage(state.timeline.messages[0]!, "👍");
        backend.sendReaction = () => newer.promise;
        const second = controller.reactToMessage(state.timeline.messages[0]!, "❤️");
        const ordered = newestFirst ? [[newer, second], [older, first]] as const
          : [[older, first], [newer, second]] as const;
        for (const [pending, send] of ordered) {
          pending.reject(new Error("failed"));
          await expect(send).rejects.toThrow("failed");
        }
        expect(state.timeline.messages[0]!.reactions).toEqual([]);
      } finally { await controller.shutdown(); }
    }
  });

  for (const local of [false, true]) {
    test(`WhatsApp reactions follow the bottom but not scrolled-up history (local=${local})`, async () => {
      const { state, backend, controller, jid } = raceFixture();
      try {
        backend.emit("history", historyPage([raceMessage("later", jid, 200)]));
        state.chatFocus = "history";
        const draw = () => renderTimelineLines(state.timeline, 40, 1, state.notice);
        draw();
        state.timeline.scrollOffset = state.timeline.maxScroll;
        const oldMax = state.timeline.maxScroll;
        expect(oldMax).toBeGreaterThan(1);
        const target = state.whatsapp.messagesByChatId[jid]!.find(m => m.id === "original")!.key;
        const react = async (emoji: string) => {
          if (local) {
            await controller.reactToMessage(state.timeline.messages.find(m => m.id === "original")!, emoji);
          } else {
            backend.emit("reactions", [{ target, reaction: { senderId: jid, fromMe: false, emoji } }]);
          }
        };
        await react("👍");
        draw();
        expect(state.timeline.maxScroll).toBe(oldMax + 1);
        expect(state.timeline.scrollOffset).toBe(oldMax + 1);
        await react("");
        draw();
        expect(state.timeline.scrollOffset).toBe(oldMax);
        state.timeline.scrollOffset = oldMax - 1;
        await react("👍");
        draw();
        expect(state.timeline.scrollOffset).toBe(oldMax - 1);
      } finally { await controller.shutdown(); }
    });
  }

  test("renders optimistic reactions and removals before the send resolves", async () => {
    const { state, backend, controller, jid, renders } = raceFixture();
    try {
      const message = state.timeline.messages[0]!;
      const target = state.whatsapp.messagesByChatId[jid]![0]!.key;
      let pending = deferred<import("./types").WhatsAppReactionEvent>();
      backend.sendReaction = () => pending.promise;
      const before = renders();
      const send = controller.reactToMessage(message, "👍");
      expect(renders()).toBeGreaterThan(before);
      expect(state.timeline.messages[0]!.reactions).toMatchObject([
        { count: 1, me: true, emoji: { name: "👍" } },
      ]);
      const echo = { target, reaction: { senderId: "self@lid", fromMe: true, emoji: "👍" } };
      backend.emit("reactions", [echo]);
      expect(state.timeline.messages[0]!.reactions![0]!.count).toBe(1);
      pending.resolve(echo);
      await send;
      expect(state.timeline.messages[0]!.reactions![0]!.count).toBe(1);
      pending = deferred<import("./types").WhatsAppReactionEvent>();
      const remove = controller.reactToMessage(message, "");
      expect(state.timeline.messages[0]!.reactions).toEqual([]);
      pending.resolve({ ...echo, reaction: { ...echo.reaction, emoji: "" } });
      await remove;
      expect(state.timeline.messages[0]!.reactions).toEqual([]);
    } finally { await controller.shutdown(); }
  });

  test("failed optimistic replacement and removal restore only self, including cached reactions", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      const original = state.whatsapp.messagesByChatId[jid]![0]!;
      // This prior reaction came from history, not the live reaction ledger.
      backend.emit("history", historyPage([{ ...original, reactions: [
        { senderId: "self@lid", fromMe: true, emoji: "❤️" },
      ] }]));
      for (const emoji of ["👍", ""]) {
        const pending = deferred<import("./types").WhatsAppReactionEvent>();
        backend.sendReaction = () => pending.promise;
        const send = controller.reactToMessage(state.timeline.messages[0]!, emoji);
        expect(state.timeline.messages[0]!.reactions?.some((reaction) =>
          reaction.me && reaction.emoji.name === "❤️")).toBe(false);
        backend.emit("reactions", [{
          target: original.key,
          reaction: { senderId: "other@s.whatsapp.net", fromMe: false, emoji: "🎉" },
        }]);
        pending.reject(new Error("send failed"));
        await expect(send).rejects.toThrow("send failed");
        expect(state.timeline.messages[0]!.reactions).toEqual(expect.arrayContaining([
          expect.objectContaining({ count: 1, me: true, emoji: expect.objectContaining({ name: "❤️" }) }),
          expect.objectContaining({ count: 1, me: false, emoji: expect.objectContaining({ name: "🎉" }) }),
        ]));
        backend.emit("history", historyPage([{ ...original, reactions: [] }]));
        expect(state.timeline.messages[0]!.reactions).toHaveLength(2);
      }
    } finally { await controller.shutdown(); }
  });

  test("late failed sends cannot undo a self gateway event or a newer local send", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      const message = state.timeline.messages[0]!;
      const target = state.whatsapp.messagesByChatId[jid]![0]!.key;
      const pending = deferred<import("./types").WhatsAppReactionEvent>();
      backend.sendReaction = () => pending.promise;
      const send = controller.reactToMessage(message, "👍");
      backend.emit("reactions", [{
        target, reaction: { senderId: "self@lid", fromMe: true, emoji: "❤️" },
      }]);
      pending.reject(new Error("late failure"));
      await expect(send).rejects.toThrow("late failure");
      expect(state.timeline.messages[0]!.reactions![0]!.emoji.name).toBe("❤️");

      const older = deferred<import("./types").WhatsAppReactionEvent>();
      const newer = deferred<import("./types").WhatsAppReactionEvent>();
      backend.sendReaction = () => older.promise;
      const first = controller.reactToMessage(message, "👍");
      backend.sendReaction = () => newer.promise;
      const second = controller.reactToMessage(message, "🎉");
      older.reject(new Error("superseded"));
      await expect(first).rejects.toThrow("superseded");
      expect(state.timeline.messages[0]!.reactions![0]!.emoji.name).toBe("🎉");
      newer.resolve({ target, reaction: { senderId: "self@lid", fromMe: true, emoji: "🎉" } });
      await second;
      expect(state.timeline.messages[0]!.reactions![0]!.count).toBe(1);
    } finally { await controller.shutdown(); }
  });

  test("sends original group keys, deduplicates self echoes, and preserves removal over history", async () => {
    const { state, backend, controller, jid } = raceFixture("group@g.us");
    try {
      const original = state.whatsapp.messagesByChatId[jid]![0]!;
      original.key.participantId = "sender:2@s.whatsapp.net";
      const message = state.timeline.messages[0]!;
      const keys: import("./types").WhatsAppMessageKey[] = [];
      backend.sendReaction = async (key, emoji) => {
        keys.push(key);
        return { target: key, reaction: { senderId: "self:1@s.whatsapp.net", fromMe: true, emoji } };
      };
      await controller.reactToMessage(message, "👍");
      expect(keys).toEqual([original.key]);
      expect(state.timeline.messages[0]!.reactions).toMatchObject([{ count: 1, me: true, emoji: { name: "👍" } }]);
      backend.emit("reactions", [{ target: original.key, reaction: { senderId: "self@lid", fromMe: true, emoji: "👍" } }]);
      expect(state.timeline.messages[0]!.reactions![0]!.count).toBe(1);
      await controller.reactToMessage(message, "");
      backend.emit("history", historyPage([{ ...original, reactions: [
        { senderId: "self@lid", fromMe: true, emoji: "👍" },
      ] }]));
      expect(state.timeline.messages[0]!.reactions).toEqual([]);
    } finally { await controller.shutdown(); }
  });

  test("reaction failures and invalid targets do not mutate state; gateway beats late response", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      const message = state.timeline.messages[0]!;
      let calls = 0;
      backend.sendReaction = async () => { calls++; throw new Error("send failed"); };
      await expect(controller.reactToMessage({ ...message, localStatus: "pending" }, "👍")).rejects.toThrow();
      await expect(controller.reactToMessage({ ...message, id: "missing" }, "👍")).rejects.toThrow();
      await expect(controller.reactToMessage({ ...message, channelId: "discord" }, "👍")).rejects.toThrow();
      expect(calls).toBe(0);
      await expect(controller.reactToMessage(message, "👍")).rejects.toThrow("send failed");
      expect(state.timeline.messages[0]!.reactions).toEqual([]);
      const pending = deferred<import("./types").WhatsAppReactionEvent>();
      backend.sendReaction = () => pending.promise;
      const send = controller.reactToMessage(message, "👍");
      const event = { target: { id: message.id, chatId: jid }, reaction: { senderId: "self@lid", fromMe: true, emoji: "❤️" } };
      backend.emit("reactions", [event]);
      pending.resolve({ ...event, reaction: { ...event.reaction, emoji: "👍" } });
      await send;
      expect(state.timeline.messages[0]!.reactions![0]!.emoji.name).toBe("❤️");
      backend.isConnected = false;
      await expect(controller.reactToMessage(message, "")).rejects.toThrow("not connected");
    } finally { await controller.shutdown(); }
  });

  test.each(["image", "sticker"] as const)("defers restored-chat %s until connected and still serves offline cached files", async (mediaKind) => {
    const previousXdg = process.env.XDG_CONFIG_HOME;
    const directory = mkdtempSync(join(tmpdir(), "record-wa-startup-image-"));
    process.env.XDG_CONFIG_HOME = directory;
    const { state, backend, controller, renders } = fixture();
    const jid = "startup@g.us";
    try {
      backend.emit("history", historyPage([{
        ...raceMessage("startup-image", jid),
        content: { kind: "media", mediaKind, sizeBytes: 4 },
      }]));
      controller.openChannel(whatsappChannelId(jid));
      const attachment = inlineImageSourcesForMessage(state.timeline.messages[0]!)[0]!;
      expect(await controller.downloadAttachment(attachment)).toMatchObject({ ok: false, retryWhenConnected: true });
      expect(backend.mediaDownloads).toHaveLength(0);

      const before = renders();
      backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1 });
      expect(renders()).toBeGreaterThan(before); // Drives waiting-preview retry.
      backend.mediaDownloadBytes = new Uint8Array([1, 2, 3, 4]);
      expect(await controller.downloadAttachment(attachment)).toMatchObject({ ok: true, cached: false });
      expect(backend.mediaDownloads).toHaveLength(1);

      backend.emit("state", { status: "connecting", source: "saved-session", attempt: 0 });
      expect(await controller.downloadAttachment(attachment)).toMatchObject({ ok: true, cached: true });
      expect(backend.mediaDownloads).toHaveLength(1);
    } finally {
      await controller.shutdown();
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("retries connection-interrupted downloads but preserves genuine media failures", async () => {
    const previousXdg = process.env.XDG_CONFIG_HOME;
    const directory = mkdtempSync(join(tmpdir(), "record-wa-reconnect-image-"));
    process.env.XDG_CONFIG_HOME = directory;
    const { state, backend, controller, jid } = raceFixture();
    try {
      backend.emit("history", historyPage([{
        ...raceMessage("reconnect-image", jid, 200),
        content: { kind: "media", mediaKind: "image", mimeType: "image/jpeg", sizeBytes: 4 },
      }]));
      const attachment = state.timeline.messages.at(-1)!.attachments[0]!;
      const download = deferred<import("./worker-protocol").WhatsAppDownloadMediaResult>();
      backend.downloadMedia = () => download.promise;
      const result = controller.downloadAttachment(attachment);
      backend.emit("state", { status: "connecting", source: "saved-session", attempt: 1 });
      backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 2 });
      download.reject(new Error("connection closed"));
      expect(await result).toMatchObject({ ok: false, retryWhenConnected: true });

      backend.downloadMedia = async () => { throw new Error("invalid media"); };
      expect(await controller.downloadAttachment(attachment)).toEqual({ ok: false, error: "invalid media" });
    } finally {
      await controller.shutdown();
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("does not accept sends during asynchronous logout", async () => {
    const { state, backend, controller } = raceFixture();
    const logout = deferred<void>();
    backend.logout = () => logout.promise;
    controller.logout();
    state.editor.buffer = "keep this draft";
    expect(controller.sendMessage("keep this draft")).toBe(true);
    expect(backend.sentTexts).toEqual([]);
    expect(state.editor.buffer).toBe("keep this draft");
    expect(state.timeline.messages.some((m) => m.localStatus)).toBe(false);
    logout.resolve();
    await settle();
    await controller.shutdown();
  });

  test("updates an evicted message that is still visible", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      backend.emit("messages", {
        kind: "upsert", upsertType: "append", skippedMessages: 0,
        messages: Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT },
          (_, index) => raceMessage(`new-${index}`, jid, 200 + index)),
      });
      expect(state.whatsapp.messagesByChatId[jid]?.some((m) => m.id === "original")).toBe(false);
      backend.emit("messages", {
        kind: "update", skippedMessages: 0,
        messages: [{ ...raceMessage("original", jid, 100), content: { kind: "text", text: "edited while evicted" } }],
      });
      expect(state.timeline.messages.find((m) => m.id === "original")?.content).toBe("edited while evicted");
    } finally { await controller.shutdown(); }
  });

  test("exact echoes acknowledge identical overlapping sends before their RPC responses", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const first = deferred<WhatsAppMessage>();
    const second = deferred<WhatsAppMessage>();
    const ids: string[] = [];
    backend.sendText = (_jid, _text, _quoted, _expiration, id) => {
      ids.push(id!);
      return ids.length === 1 ? first.promise : second.promise;
    };
    controller.sendMessage("same");
    controller.sendMessage("same");
    try {
      expect(ids[0]).not.toBe(ids[1]);
      const echo = { ...raceMessage(ids[1]!, jid, 200, true), content: { kind: "text" as const, text: "same" } };
      backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0, messages: [echo] });
      backend.emit("history", historyPage([echo]));
      expect(state.timeline.messages.filter((m) => m.localStatus === "pending")).toHaveLength(1);
      expect(state.timeline.messages.filter((m) => m.id === ids[1])).toHaveLength(1);
      second.reject(new Error("lost RPC response"));
      await settle();
      expect(state.timeline.messages.some((m) => m.localStatus === "failed")).toBe(false);
      first.resolve({ ...raceMessage(ids[0]!, jid, 210, true), content: { kind: "text", text: "same" } });
      await settle();
      expect(state.timeline.messages.filter((m) => m.content === "same")).toHaveLength(2);
      expect(state.timeline.messages.some((m) => m.localStatus)).toBe(false);
    } finally { await controller.shutdown(); }
  });

  test("partial image delivery only leaves unsent images pending or failed", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const send = deferred<WhatsAppMessage[]>();
    let ids: string[] = [];
    backend.sendImages = (_jid, _images, _caption, _quoted, _expiration, messageIds) => {
      ids = messageIds!;
      return send.promise;
    };
    state.pendingImages = [
      { base64: "aW1hZ2U=", mediaType: "image/png", sizeBytes: 5 },
      { base64: "b3RoZXI=", mediaType: "image/png", sizeBytes: 5 },
    ];
    controller.sendMessage("caption");
    try {
      const echo = { ...raceMessage(ids[0]!, jid, 200, true), content: { kind: "media" as const, mediaKind: "image" as const, caption: "caption" } };
      backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0, messages: [echo] });
      backend.emit("history", historyPage([]));
      const pending = state.timeline.messages.find((m) => m.localStatus);
      expect(pending?.attachments).toHaveLength(1);
      expect(pending?.content).toBe("");
      send.reject(new Error("second image failed"));
      await settle();
      expect(state.pendingImages.map((image) => image.base64)).toEqual(["b3RoZXI="]);
      expect(state.editor.buffer).toBe("");
      expect(state.timeline.messages.find((m) => m.localStatus === "failed")?.attachments).toHaveLength(1);
    } finally { await controller.shutdown(); }
  });

  test("learns history reactions on cached messages without resurrecting live removals", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const target = { id: "original", chatId: jid };
    try {
      backend.emit("reactions", [{ target, reaction: { senderId: "removed", fromMe: false, emoji: "" } }]);
      backend.emit("history", {
        ...historyPage([]),
        reactions: [
          { target, reaction: { senderId: "removed", fromMe: false, emoji: "👎" } },
          { target, reaction: { senderId: "new-person", fromMe: false, emoji: "👍" } },
        ],
      });
      expect(state.timeline.messages[0]?.reactions?.map((r) => r.emoji.name)).toEqual(["👍"]);
    } finally { await controller.shutdown(); }
  });

  test("retains reactions arriving before their history message", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      backend.emit("reactions", [{
        target: { id: "older", chatId: jid },
        reaction: { senderId: jid, fromMe: false, emoji: "👍" },
      }]);
      backend.emit("history", historyPage([raceMessage("older", jid, 10)]));
      expect(state.timeline.messages[0]?.reactions?.[0]?.emoji.name).toBe("👍");
    } finally { await controller.shutdown(); }
  });

  test("retains pending sends through history, reactions, live updates and navigation", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const send = deferred<WhatsAppMessage>();
    backend.sendText = () => send.promise;
    controller.sendMessage("outgoing");
    const localId = state.timeline.messages.at(-1)!.id;
    try {
      backend.emit("history", historyPage([raceMessage("older", jid)]));
      expect(state.timeline.messages.find((m) => m.id === localId)?.localStatus).toBe("pending");
      backend.emit("reactions", [{
        target: { id: "original", chatId: jid },
        reaction: { senderId: jid, fromMe: false, emoji: "👍" },
      }]);
      expect(state.timeline.messages.some((m) => m.id === localId)).toBe(true);
      backend.emit("messages", {
        kind: "upsert", upsertType: "notify", skippedMessages: 0,
        messages: [raceMessage("live", jid, 200)],
      });
      backend.emit("chats", { kind: "upsert", chats: [{ id: "other@g.us", kind: "group" }] });
      controller.openChannel(whatsappChannelId("other@g.us"));
      controller.openChannel(whatsappChannelId(jid));
      expect(state.timeline.messages.some((m) => m.id === localId)).toBe(true);
      const sent = raceMessage("sent", jid, 300, true);
      backend.emit("messages", { kind: "upsert", upsertType: "notify", skippedMessages: 0, messages: [sent] });
      backend.emit("history", historyPage([sent]));
      send.resolve(sent);
      await settle();
      expect(state.timeline.messages.map((m) => m.id)).toEqual(["older", "original", "live", "sent"]);
      expect(state.timeline.messages.some((m) => m.localStatus)).toBe(false);
    } finally { await controller.shutdown(); }
  });

  test("keeps failed sends visible without clobbering newer text, reply or images", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const send = deferred<WhatsAppMessage>();
    backend.sendText = () => send.promise;
    controller.sendMessage("failed text");
    const image = { base64: "bmV3", mediaType: "image/png" as const, sizeBytes: 3 };
    state.editor.buffer = "new draft";
    state.editor.cursor = 9;
    state.pendingImages = [image];
    const reply = { channelId: whatsappChannelId(jid), guildId: WHATSAPP_GUILD_ID, messageId: "original", authorId: jid, authorDisplayName: "Person", authorColor: "", mention: false, timestamp: 100, summary: "original" };
    state.replyTarget = reply;
    try {
      backend.emit("history", historyPage([raceMessage("older", jid)]));
      send.reject(new Error("offline"));
      await settle();
      expect(state.editor.buffer).toBe("new draft");
      expect(state.pendingImages).toEqual([image]);
      expect(state.replyTarget).toBe(reply);
      backend.emit("history", historyPage([]));
      expect(state.timeline.messages.find((m) => m.content === "failed text")).toMatchObject({ localStatus: "failed", localError: "offline" });
    } finally { await controller.shutdown(); }
  });

  test("does not restore failed text into another chat and retains it when returning", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const send = deferred<WhatsAppMessage>();
    backend.sendText = () => send.promise;
    controller.sendMessage("original draft");
    backend.emit("chats", { kind: "upsert", chats: [{ id: "other@g.us", kind: "group" }] });
    controller.openChannel(whatsappChannelId("other@g.us"));
    try {
      send.reject(new Error("offline"));
      await settle();
      expect(state.editor.buffer).toBe("");
      expect(state.timeline.messages).toEqual([]);
      controller.openChannel(whatsappChannelId(jid));
      expect(state.timeline.messages.at(-1)).toMatchObject({ content: "original draft", localStatus: "failed" });
    } finally { await controller.shutdown(); }
  });

  test("retains pending image bytes during backfill and replaces them after success", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const send = deferred<WhatsAppMessage[]>();
    backend.sendImages = () => send.promise;
    state.pendingImages = [{ base64: "aW1hZ2U=", mediaType: "image/png", sizeBytes: 5 }];
    controller.sendMessage("caption");
    const attachmentId = state.timeline.messages.at(-1)!.attachments[0]!.id;
    try {
      backend.emit("history", historyPage([raceMessage("older", jid)]));
      expect(state.timeline.messages.at(-1)!.attachments[0]!.id).toBe(attachmentId);
      expect(state.localAttachmentImages[attachmentId]?.base64).toBe("aW1hZ2U=");
      send.resolve([{ ...raceMessage("image", jid, 200, true), content: { kind: "media", mediaKind: "image", caption: "caption" } }]);
      await settle();
      expect(state.timeline.messages.at(-1)?.id).toBe("image");
      expect(state.localAttachmentImages[attachmentId]).toBeUndefined();
    } finally { await controller.shutdown(); }
  });

  test("ignores a send completing after logout", async () => {
    const { state, backend, controller, jid } = raceFixture();
    const send = deferred<WhatsAppMessage>();
    backend.sendText = () => send.promise;
    controller.sendMessage("old session");
    controller.logout();
    send.resolve(raceMessage("stale", jid, 200, true));
    await settle();
    expect(state.whatsapp.messagesByChatId[jid]?.some((m) => m.id === "stale") ?? false).toBe(false);
    await controller.shutdown();
  });

  test("correlates a history page arriving before the fetch response and continues paging", async () => {
    const { state, backend, controller } = fixture();
    const jid = "early@g.us";
    const ack = deferred<string>();
    let requests = 0;
    backend.fetchHistory = () => { requests++; return ack.promise; };
    backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1 });
    backend.emit("history", historyPage([raceMessage("recent", jid, 100)]));
    controller.openChannel(whatsappChannelId(jid));
    try {
      backend.emit("history", historyPage([raceMessage("older", jid, 50)], "early-request"));
      expect(state.timeline.loadingOlder).toBe(true);
      ack.resolve("early-request");
      await settle();
      expect(state.timeline.loadingOlder).toBe(true); // Next page is queued, not finished.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(requests).toBe(2);
    } finally { await controller.shutdown(); }
  });

  test("an empty early page ends loading, while unrelated history does not", async () => {
    const { state, backend, controller } = fixture();
    const jid = "empty@g.us";
    const ack = deferred<string>();
    backend.fetchHistory = () => ack.promise;
    backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1 });
    backend.emit("history", historyPage([raceMessage("recent", jid, 100)]));
    controller.openChannel(whatsappChannelId(jid));
    try {
      backend.emit("history", { ...historyPage([raceMessage("older", jid, 50)]), syncKind: "recent" });
      expect(state.timeline.loadingOlder).toBe(true);
      backend.emit("history", historyPage([], "empty-page"));
      ack.resolve("empty-page");
      await settle();
      expect(state.timeline.loadingOlder).toBe(false);
      expect(state.timeline.hasOlder).toBe(false);
    } finally { await controller.shutdown(); }
  });

  test("preserves sends and history requests when a LID becomes a phone JID", async () => {
    const lid = "opaque@lid";
    const phone = "15551234567@s.whatsapp.net";
    const { state, backend, controller } = raceFixture(lid);
    const send = deferred<WhatsAppMessage>();
    backend.sendText = () => send.promise;
    controller.sendMessage("migrating");
    await settle();
    try {
      backend.emit("lid-mapping", { lid, phoneId: phone });
      expect(state.timeline.channelId).toBe(whatsappChannelId(phone));
      expect(state.timeline.messages.at(-1)?.localStatus).toBe("pending");
      expect(state.timeline.loadingOlder).toBe(true);
      backend.emit("history", historyPage([], "history-1"));
      expect(state.timeline.loadingOlder).toBe(false);
      send.resolve(raceMessage("sent", lid, 200, true));
      await settle();
      expect(state.timeline.messages.map((m) => m.id)).toEqual(["original", "sent"]);
      expect(state.timeline.messages.every((m) => m.channelId === whatsappChannelId(phone))).toBe(true);
    } finally { await controller.shutdown(); }
  });

  test("backfill does not revert live edits or reactions", async () => {
    const { state, backend, controller, jid } = raceFixture();
    try {
      const edited = { ...raceMessage("original", jid, 100), editedTimestampMs: 200, content: { kind: "text" as const, text: "edited live" } };
      backend.emit("messages", { kind: "update", skippedMessages: 0, messages: [edited] });
      backend.emit("reactions", [{
        target: { id: "original", chatId: jid },
        reaction: { senderId: jid, fromMe: false, emoji: "👍" },
      }]);
      backend.emit("history", historyPage([{ ...raceMessage("original", jid, 100), reactions: [] }]));
      expect(state.timeline.messages[0]?.content).toBe("edited live");
      expect(state.timeline.messages[0]?.reactions?.[0]?.emoji.name).toBe("👍");
    } finally { await controller.shutdown(); }
  });
});

describe("WhatsApp controller", () => {
  test("drives the QR modal from backend events and cancels without Discord auth", async () => {
    const { state, backend, controller, renders } = fixture();

    controller.login();
    const deadline = Date.now() + 1000;
    while (!backend.started && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1));
    expect(backend.started).toBe(1);
    expect(state.whatsapp.loginModal?.phase).toBe("starting");

    backend.emit("state", { status: "awaiting-qr", attempt: 0 });
    backend.emit("qr", { qr: "sensitive-qr", issuedAtMs: 1 });
    expect(state.whatsapp.loginModal).toMatchObject({ phase: "qr", qr: "sensitive-qr" });

    controller.cancelLogin();
    expect(backend.cancelled).toBe(true);
    expect(state.whatsapp.loginModal).toBeNull();
    expect(renders()).toBeGreaterThan(0);
  });

  test("keeps WhatsApp as a top-level root and maps synchronized chats", () => {
    const { state, backend, controller } = fixture();
    state.sidebar.focusedGuildId = INSTAGRAM_GUILD_ID;
    state.sidebar.expandedGuildId = INSTAGRAM_GUILD_ID;
    backend.emit("history", {
      chats: [{ id: "15551234567@s.whatsapp.net", kind: "direct", name: "Mom", lastMessageAtMs: 10 }],
      contacts: [],
      messages: [{
        key: { id: "message-1", chatId: "15551234567@s.whatsapp.net" },
        id: "message-1",
        chatId: "15551234567@s.whatsapp.net",
        senderId: "15551234567@s.whatsapp.net",
        senderName: "Mom",
        fromMe: false,
        timestampMs: 10,
        content: { kind: "text", text: "hello" },
      }],
      skippedMessages: 0,
      syncKind: "full",
    });

    expect(state.sidebar.guilds.some((guild) => guild.id === WHATSAPP_GUILD_ID)).toBe(true);
    expect(state.sidebar.guilds.some((guild) => guild.id === INSTAGRAM_GUILD_ID)).toBe(true);
    expect(state.sidebar.focusedGuildId).toBe(INSTAGRAM_GUILD_ID);
    expect(state.sidebar.expandedGuildId).toBe(INSTAGRAM_GUILD_ID);
    controller.openRoot();
    expect(state.channelList.guildId).toBe(WHATSAPP_GUILD_ID);
    expect(state.channelList.channels.map((channel) => channel.name)).toEqual(["Mom"]);

    expect(controller.openChannel(whatsappChannelId("15551234567@s.whatsapp.net"))).toBe(true);
    expect(state.timeline.messages.map((message) => message.content)).toEqual(["hello"]);
  });

  test("sends text optimistically through WhatsApp without a Discord token", async () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    backend.emit("state", {
      status: "connected",
      resumed: false,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net", name: "Me" },
    });
    backend.emit("chats", {
      kind: "upsert",
      chats: [{
        id: jid,
        kind: "direct",
        name: "Mom",
        ephemeralExpirationSeconds: 86_400,
      }],
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));

    expect(controller.sendMessage("hello")).toBe(true);
    expect(state.timeline.messages.at(-1)?.localStatus).toBe("pending");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(backend.sentTexts).toEqual(["hello"]);
    expect(backend.sentExpirations).toEqual([86_400]);
    expect(state.timeline.messages.at(-1)).toMatchObject({ id: "sent-1", content: "hello" });
  });

  test("keeps the draft and shows status-line feedback while reconnecting", () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    backend.emit("chats", { kind: "upsert", chats: [{ id: jid, kind: "direct", name: "Mom" }] });
    backend.emit("state", {
      status: "reconnecting",
      attempt: 3,
      delayMs: 1_000,
      disconnect: { code: 428, name: "connectionClosed" },
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));
    state.editor.buffer = "please send this";
    state.editor.cursor = state.editor.buffer.length;

    expect(controller.sendMessage(state.editor.buffer)).toBe(true);

    expect(state.editor.buffer).toBe("please send this");
    expect(state.timeline.messages).toHaveLength(0);
    expect(state.notice).toMatchObject({
      text: "WhatsApp is reconnecting (attempt 3); your draft was not sent.",
      tone: "warning",
      statusLine: true,
      chat: false,
    });
  });

  test("shows background WhatsApp connection state in the status line", () => {
    const { state, backend } = fixture();
    backend.emit("state", {
      status: "reconnecting",
      attempt: 2,
      delayMs: 4_200,
      disconnect: { code: 428, name: "connectionClosed" },
    });
    expect(state.notice).toMatchObject({
      text: "WhatsApp reconnecting in 5s…",
      loading: true,
      statusLine: true,
      chat: false,
    });

    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    expect(state.notice.text).toBe("");

    backend.emit("state", { status: "failed", error: new Error("stream closed") });
    expect(state.notice).toMatchObject({
      text: "WhatsApp connection failed: stream closed",
      tone: "error",
      statusLine: true,
      chat: false,
    });
  });

  test.each(["failed", "logged-out", "connection-replaced"] as const)(
    "keeps WhatsApp %s status in a block until recovery",
    async (status) => {
      const { state, backend, controller } = fixture({ loadCache: async () => null });
      try {
        await settle();
        backend.emit("state", status === "failed"
          ? { status, error: new Error("stream closed") }
          : { status, disconnect: { code: 401, name: "loggedOut" } });
        controller.openRoot();
        state.notice.text = "";
        const text = state.sidebar.providerStatusByGuildId[WHATSAPP_GUILD_ID]?.text;
        expect(text).toContain("WhatsApp");
        expect(renderStatusLine(state, 160).lines.join("")).toContain(text!);
        expect(state.timeline.loading).toBe(false);
        backend.emit("state", { status: "connected", resumed: true, connectedAtMs: 1 });
        expect(state.sidebar.providerStatusByGuildId[WHATSAPP_GUILD_ID]).toBeUndefined();
        expect(renderStatusLine(state, 160).lines.join("")).not.toContain(text!);
      } finally { await controller.shutdown(); }
    },
  );

  test("mutes and unmutes a WhatsApp chat optimistically", async () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    const channelId = whatsappChannelId(jid);
    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    backend.emit("chats", { kind: "upsert", chats: [{ id: jid, kind: "direct", name: "Mom" }] });
    state.notifications.byChannelId[channelId] = 3;
    state.notifications.channelGuildIds[channelId] = WHATSAPP_GUILD_ID;

    expect(controller.toggleChatMute(channelId)).toBe(true);
    expect(state.whatsapp.chatsById[jid]?.mutedUntilMs).toBe(WHATSAPP_MUTE_FOREVER_END_MS);
    expect(state.notifications.byChannelId[channelId]).toBeUndefined();
    expect(state.sidebar.cachedChannelsByGuildId[WHATSAPP_GUILD_ID]?.[0]?.muted).toBe(true);
    await Promise.resolve();
    expect(backend.muteRequests).toEqual([{ chatId: jid, muted: true }]);

    expect(controller.toggleChatMute(channelId)).toBe(true);
    expect(state.whatsapp.chatsById[jid]?.mutedUntilMs).toBeNull();
    await Promise.resolve();
    expect(backend.muteRequests).toEqual([
      { chatId: jid, muted: true },
      { chatId: jid, muted: false },
    ]);
  });

  test("rolls back a failed WhatsApp mute and reports it in the status line", async () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    const channelId = whatsappChannelId(jid);
    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    backend.emit("chats", { kind: "upsert", chats: [{ id: jid, kind: "direct", name: "Mom" }] });
    backend.muteError = new Error("app-state rejected");

    expect(controller.toggleChatMute(channelId)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(state.whatsapp.chatsById[jid]?.mutedUntilMs).toBeUndefined();
    expect(state.sidebar.cachedChannelsByGuildId[WHATSAPP_GUILD_ID]?.[0]?.muted).toBe(false);
    expect(state.notice).toMatchObject({
      text: "Failed to mute Mom: app-state rejected",
      tone: "error",
      statusLine: true,
      chat: false,
    });
  });

  test("sends pasted WhatsApp images with text and optimistic attachments", async () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    backend.emit("state", {
      status: "connected",
      resumed: false,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net", name: "Me" },
    });
    backend.emit("chats", { kind: "upsert", chats: [{ id: jid, kind: "direct", name: "Mom" }] });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));
    state.pendingImages = [
      { mediaType: "image/png", base64: Buffer.from("one").toString("base64"), sizeBytes: 3, filename: "one.png" },
      { mediaType: "image/png", base64: Buffer.from("two").toString("base64"), sizeBytes: 3, filename: "two.png" },
    ];

    expect(controller.sendMessage("it's finished......")).toBe(true);
    expect(state.pendingImages).toEqual([]);
    expect(state.timeline.messages.at(-1)).toMatchObject({
      content: "it's finished......",
      localStatus: "pending",
      attachments: [
        { filename: "one.png", contentType: "image/png", size: 3 },
        { filename: "two.png", contentType: "image/png", size: 3 },
      ],
    });
    // The inline loader runs while the send is pending. These temporary IDs
    // cannot be downloaded from WhatsApp; preview bytes must already be local.
    const localAttachments = state.timeline.messages.at(-1)!.attachments;
    for (const [index, attachment] of localAttachments.entries()) {
      expect(state.localAttachmentImages[attachment.id]).toEqual({
        mediaType: "image/png",
        base64: Buffer.from(index === 0 ? "one" : "two").toString("base64"),
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const attachment of localAttachments) {
      expect(state.localAttachmentImages[attachment.id]).toBeUndefined();
    }

    expect(backend.sentImageBatches).toEqual([{ caption: "it's finished......", count: 2 }]);
    expect(state.timeline.messages.slice(-2).map((message) => [message.id, message.content])).toEqual([
      ["sent-image-1", "it's finished......"],
      ["sent-image-2", ""],
    ]);
  });

  test("downloads a legacy cached attachment using a newer history anchor", async () => {
    const previousXdg = process.env.XDG_CONFIG_HOME;
    const xdg = mkdtempSync(join(tmpdir(), "record-wa-legacy-media-"));
    process.env.XDG_CONFIG_HOME = xdg;
    try {
      const { state, backend, controller } = fixture();
      const jid = "15551234567@s.whatsapp.net";
      backend.mediaDownloadBytes = new Uint8Array([1, 2, 3, 4]);
      backend.emit("state", {
        status: "connected",
        resumed: true,
        connectedAtMs: 1,
        account: { id: "self@s.whatsapp.net" },
      });
      backend.emit("history", {
        chats: [{ id: jid, kind: "direct", name: "Mom" }],
        contacts: [],
        messages: [{
          key: { id: "legacy-image", chatId: jid, fromMe: false },
          id: "legacy-image",
          chatId: jid,
          senderId: jid,
          fromMe: false,
          timestampMs: 10,
          content: {
            kind: "media",
            mediaKind: "image",
            mimeType: "image/jpeg",
            sizeBytes: 4,
          },
        }, {
          key: { id: "newer-message", chatId: jid, fromMe: true },
          id: "newer-message",
          chatId: jid,
          senderId: "self@s.whatsapp.net",
          fromMe: true,
          timestampMs: 20,
          content: { kind: "text", text: "newer" },
        }],
        skippedMessages: 0,
        syncKind: "recent",
      });
      controller.openRoot();
      controller.openChannel(whatsappChannelId(jid));
      const attachment = state.timeline.messages[0]?.attachments[0];
      expect(attachment).toBeDefined();

      expect(await controller.downloadAttachment(attachment!)).toMatchObject({
        ok: true,
        cached: false,
      });
      expect(backend.mediaDownloads).toEqual([{
        messageId: "legacy-image",
        recoveryAnchor: {
          key: { id: "newer-message", chatId: jid, fromMe: true },
          timestampMs: 20,
        },
      }]);
    } finally {
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
      rmSync(xdg, { recursive: true, force: true });
    }
  });

  test("downloads visible media after its provider-cache entry is evicted or the chat changes", async () => {
    const previousXdg = process.env.XDG_CONFIG_HOME;
    const xdg = mkdtempSync(join(tmpdir(), "record-wa-retained-media-"));
    process.env.XDG_CONFIG_HOME = xdg;
    try {
      for (const scenario of ["evicted", "chat-changed"] as const) {
        const { state, backend, controller } = fixture();
        const jid = "15551234567@s.whatsapp.net";
        const imageId = `retained-image-${scenario}`;
        backend.mediaDownloadBytes = new Uint8Array([1, 2, 3, 4]);
        backend.emit("state", {
          status: "connected", resumed: true, connectedAtMs: 1,
          account: { id: "self@s.whatsapp.net" },
        });
        backend.emit("history", {
          chats: [{ id: jid, kind: "direct" }], contacts: [], skippedMessages: 0, syncKind: "recent",
          messages: [{
            key: { id: imageId, chatId: jid }, id: imageId, chatId: jid,
            senderId: jid, fromMe: false, timestampMs: 10,
            content: { kind: "media", mediaKind: "image", mimeType: "image/jpeg", sizeBytes: 4 },
          }],
        });
        controller.openRoot();
        controller.openChannel(whatsappChannelId(jid));
        const attachment = state.timeline.messages[0]!.attachments[0]!;

        if (scenario === "evicted") {
          backend.emit("messages", {
            kind: "upsert", upsertType: "append", skippedMessages: 0,
            messages: Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT }, (_, i) => ({
              key: { id: `newer-${i}`, chatId: jid }, id: `newer-${i}`, chatId: jid,
              senderId: jid, fromMe: false, timestampMs: 20 + i,
              content: { kind: "text" as const, text: "newer" },
            })),
          });
          expect(state.whatsapp.messagesByChatId[jid]?.some((entry) => entry.id === imageId)).toBe(false);
          expect(state.timeline.messages.some((entry) => entry.id === imageId)).toBe(true);
        } else {
          state.timeline.channelId = "discord-channel";
        }

        expect(await controller.downloadAttachment(attachment)).toMatchObject({ ok: true, cached: false });
        expect(backend.mediaDownloads[0]?.messageId).toBe(imageId);
        if (scenario === "evicted") {
          expect(backend.mediaDownloads[0]?.recoveryAnchor?.key.id).toBe("newer-0");
        }
        await controller.shutdown();
      }
    } finally {
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
      rmSync(xdg, { recursive: true, force: true });
    }
  });

  test("keeps a live unread notification when the cached chat count was zero", () => {
    const { state, backend } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    backend.emit("chats", { kind: "upsert", chats: [{ id: jid, kind: "direct", name: "Mom", unreadCount: 0 }] });
    backend.emit("chats", { kind: "update", chats: [{ id: jid, kind: "direct", unreadCount: 1 }] });
    backend.emit("messages", {
      kind: "upsert",
      upsertType: "notify",
      skippedMessages: 0,
      messages: [{
        key: { id: "incoming-1", chatId: jid },
        id: "incoming-1",
        chatId: jid,
        senderId: jid,
        fromMe: false,
        timestampMs: 10,
        content: { kind: "text", text: "ping" },
      }],
    });

    expect(state.notifications.byChannelId[whatsappChannelId(jid)]).toBe(1);
    expect(state.whatsapp.chatsById[jid]?.unreadCount).toBe(1);
  });

  test("keeps an open chat read across stale unread-count updates and new messages", () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    backend.emit("history", {
      chats: [{ id: jid, kind: "direct", name: "Mom", unreadCount: 2 }],
      contacts: [],
      messages: [{
        key: { id: "existing", chatId: jid, fromMe: false },
        id: "existing",
        chatId: jid,
        senderId: jid,
        fromMe: false,
        timestampMs: 10,
        content: { kind: "text", text: "existing" },
      }],
      skippedMessages: 0,
      syncKind: "recent",
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));
    expect(state.whatsapp.chatsById[jid]?.unreadCount).toBe(0);
    expect(state.notifications.byChannelId[whatsappChannelId(jid)]).toBeUndefined();

    backend.emit("chats", { kind: "update", chats: [{ id: jid, kind: "direct", unreadCount: 2 }] });
    expect(state.whatsapp.chatsById[jid]?.unreadCount).toBe(0);
    expect(state.notifications.byChannelId[whatsappChannelId(jid)]).toBeUndefined();

    backend.emit("messages", {
      kind: "upsert",
      upsertType: "notify",
      skippedMessages: 0,
      messages: [{
        key: { id: "new", chatId: jid, fromMe: false },
        id: "new",
        chatId: jid,
        senderId: jid,
        fromMe: false,
        timestampMs: 20,
        content: { kind: "text", text: "new" },
      }],
    });
    expect(state.notifications.byChannelId[whatsappChannelId(jid)]).toBeUndefined();
    expect(backend.readMessageIds).toContain("new");
  });

  test("updates a recovered existing message without jumping to the bottom or re-reading it", () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    backend.emit("history", {
      chats: [{ id: jid, kind: "direct", name: "Mom" }],
      contacts: [],
      messages: [{
        key: { id: "legacy-media", chatId: jid, fromMe: false },
        id: "legacy-media",
        chatId: jid,
        senderId: jid,
        fromMe: false,
        timestampMs: 10,
        content: { kind: "media", mediaKind: "image", mimeType: "image/jpeg" },
      }],
      skippedMessages: 0,
      syncKind: "recent",
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));
    state.timeline.scrollOffset = 7;
    const readCount = backend.readMessageIds.length;

    backend.emit("messages", {
      kind: "upsert",
      upsertType: "notify",
      skippedMessages: 0,
      messages: [{
        key: { id: "legacy-media", chatId: jid, fromMe: false },
        id: "legacy-media",
        chatId: jid,
        senderId: jid,
        fromMe: false,
        timestampMs: 10,
        content: {
          kind: "media",
          mediaKind: "image",
          mimeType: "image/jpeg",
          download: { mediaKeyBase64: "AQIDBA==", directPath: "/v/legacy.enc" },
        },
      }],
    });

    expect(state.timeline.scrollOffset).toBe(7);
    expect(backend.readMessageIds).toHaveLength(readCount);
    expect(state.whatsapp.messagesByChatId[jid]?.[0]?.content).toMatchObject({
      download: { directPath: "/v/legacy.enc" },
    });
  });

  test("requests and displays older WhatsApp history when opening a sparse chat", async () => {
    const { state, backend, controller } = fixture();
    const jid = "group@g.us";
    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    backend.emit("history", {
      chats: [{ id: jid, kind: "group", name: "Family" }],
      contacts: [],
      messages: [{
        key: { id: "preview", chatId: jid, fromMe: true },
        id: "preview",
        chatId: jid,
        senderId: "self@s.whatsapp.net",
        fromMe: true,
        timestampMs: 1,
        content: { kind: "text", text: "old preview" },
      }, {
        key: { id: "recent", chatId: jid, fromMe: false, participantId: "person@s.whatsapp.net" },
        id: "recent",
        chatId: jid,
        senderId: "person@s.whatsapp.net",
        fromMe: false,
        timestampMs: 10 * 24 * 60 * 60 * 1_000,
        content: { kind: "text", text: "recent" },
      }],
      skippedMessages: 0,
      syncKind: "recent",
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));
    await Promise.resolve();
    expect(backend.historyRequests).toEqual([{
      count: 50,
      oldestId: "recent",
      oldestTimestampMs: 10 * 24 * 60 * 60 * 1_000,
    }]);

    backend.emit("history", {
      chats: [],
      contacts: [],
      messages: [{
        key: { id: "older", chatId: jid, fromMe: false, participantId: "person@s.whatsapp.net" },
        id: "older",
        chatId: jid,
        senderId: "person@s.whatsapp.net",
        fromMe: false,
        timestampMs: 9 * 24 * 60 * 60 * 1_000,
        content: { kind: "text", text: "older" },
      }],
      skippedMessages: 0,
      syncKind: "on-demand",
      requestId: "history-1",
    });
    expect(state.timeline.messages.map((message) => message.id)).toEqual(["preview", "older", "recent"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(backend.historyRequests.at(-1)).toEqual({
      count: 50,
      oldestId: "older",
      oldestTimestampMs: 9 * 24 * 60 * 60 * 1_000,
    });
  });

  test("keeps conversation order stable when focusing triggers stale on-demand metadata", async () => {
    const { state, backend, controller } = fixture();
    const focusedJid = "focused@s.whatsapp.net";
    const otherJid = "other@s.whatsapp.net";
    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    backend.emit("history", {
      chats: [
        { id: focusedJid, kind: "direct", name: "Focused", lastMessageAtMs: 300 },
        { id: otherJid, kind: "direct", name: "Other", lastMessageAtMs: 200 },
      ],
      contacts: [],
      messages: [
        {
          key: { id: "focused-recent", chatId: focusedJid, fromMe: false },
          id: "focused-recent",
          chatId: focusedJid,
          senderId: focusedJid,
          fromMe: false,
          timestampMs: 300,
          content: { kind: "text", text: "recent" },
        },
        {
          key: { id: "other-recent", chatId: otherJid, fromMe: false },
          id: "other-recent",
          chatId: otherJid,
          senderId: otherJid,
          fromMe: false,
          timestampMs: 200,
          content: { kind: "text", text: "other" },
        },
      ],
      skippedMessages: 0,
      syncKind: "recent",
    });
    controller.openRoot();
    expect(state.channelList.channels.map((channel) => channel.name)).toEqual(["Focused", "Other"]);
    controller.openChannel(whatsappChannelId(focusedJid));
    await Promise.resolve();

    backend.emit("history", {
      chats: [{ id: focusedJid, kind: "direct", lastMessageAtMs: 100 }],
      contacts: [],
      messages: [{
        key: { id: "focused-old", chatId: focusedJid, fromMe: false },
        id: "focused-old",
        chatId: focusedJid,
        senderId: focusedJid,
        fromMe: false,
        timestampMs: 100,
        content: { kind: "text", text: "old" },
      }],
      skippedMessages: 0,
      syncKind: "on-demand",
      requestId: "history-1",
    });

    expect(state.whatsapp.chatsById[focusedJid]?.lastMessageAtMs).toBe(300);
    expect(state.channelList.channels.map((channel) => channel.name)).toEqual(["Focused", "Other"]);
  });

  test("does not let a late timed-out history page complete its retry", async () => {
    const { backend, controller } = fixture({ historyRequestTimeoutMs: 5 });
    const jid = "group@g.us";
    backend.emit("state", {
      status: "connected",
      resumed: true,
      connectedAtMs: 1,
      account: { id: "self@s.whatsapp.net" },
    });
    backend.emit("history", {
      chats: [{ id: jid, kind: "group", name: "Family" }],
      contacts: [],
      messages: [{
        key: { id: "recent", chatId: jid, fromMe: false, participantId: "person@s.whatsapp.net" },
        id: "recent",
        chatId: jid,
        senderId: "person@s.whatsapp.net",
        fromMe: false,
        timestampMs: 30_000,
        content: { kind: "text", text: "recent" },
      }],
      skippedMessages: 0,
      syncKind: "recent",
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));
    await Promise.resolve();
    expect(backend.historyRequests).toHaveLength(1);

    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.openChannel(whatsappChannelId(jid));
    await Promise.resolve();
    expect(backend.historyRequests).toHaveLength(2);

    backend.emit("history", {
      chats: [],
      contacts: [],
      messages: [{
        key: { id: "late", chatId: jid, fromMe: false, participantId: "person@s.whatsapp.net" },
        id: "late",
        chatId: jid,
        senderId: "person@s.whatsapp.net",
        fromMe: false,
        timestampMs: 20_000,
        content: { kind: "text", text: "late first page" },
      }],
      skippedMessages: 0,
      syncKind: "on-demand",
      requestId: "history-1",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(backend.historyRequests).toHaveLength(2);

    backend.emit("history", {
      chats: [],
      contacts: [],
      messages: [{
        key: { id: "retry", chatId: jid, fromMe: false, participantId: "person@s.whatsapp.net" },
        id: "retry",
        chatId: jid,
        senderId: "person@s.whatsapp.net",
        fromMe: false,
        timestampMs: 10_000,
        content: { kind: "text", text: "retry page" },
      }],
      skippedMessages: 0,
      syncKind: "on-demand",
      requestId: "history-2",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(backend.historyRequests).toHaveLength(3);
  });

  test("routes a new LID message into the existing phone-JID chat", () => {
    const { state, backend, controller } = fixture();
    const phoneId = "15551234567@s.whatsapp.net";
    const lid = "opaque-person@lid";
    backend.emit("chats", {
      kind: "upsert",
      chats: [{ id: phoneId, kind: "direct", name: "Mom", lastMessageAtMs: 1 }],
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(phoneId));

    backend.emit("chats", {
      kind: "update",
      chats: [{ id: lid, kind: "direct", unreadCount: 1 }],
    });
    expect(state.notifications.byChannelId[whatsappChannelId(lid)]).toBe(1);
    state.sidebar.channelPlacementsByGuildId[WHATSAPP_GUILD_ID] = {
      [whatsappChannelId(lid)]: { pinned: true, sortOrder: 0 },
    };
    state.sidebar.selectedItem = { type: "channel", id: whatsappChannelId(lid), guildId: WHATSAPP_GUILD_ID };

    backend.emit("messages", {
      kind: "upsert",
      upsertType: "notify",
      skippedMessages: 0,
      messages: [{
        key: { id: "incoming-lid", chatId: lid, alternateChatId: phoneId },
        id: "incoming-lid",
        chatId: lid,
        senderId: lid,
        senderName: "Mom",
        fromMe: false,
        timestampMs: 20,
        content: { kind: "text", text: "hello" },
      }],
    });

    expect(state.whatsapp.chatsById[lid]).toBeUndefined();
    expect(state.whatsapp.messagesByChatId[phoneId]?.at(-1)?.id).toBe("incoming-lid");
    expect(state.channelList.channels.filter((channel) => channel.name === "Mom")).toHaveLength(1);
    expect(state.timeline.channelId).toBe(whatsappChannelId(phoneId));
    expect(state.timeline.messages.at(-1)?.id).toBe("incoming-lid");
    expect(state.notifications.byChannelId[whatsappChannelId(phoneId)]).toBeUndefined();
    expect(state.notifications.byChannelId[whatsappChannelId(lid)]).toBeUndefined();
    expect(state.sidebar.channelPlacementsByGuildId[WHATSAPP_GUILD_ID]).toEqual({
      [whatsappChannelId(phoneId)]: { pinned: true, sortOrder: 0 },
    });
    expect(state.sidebar.selectedItem).toEqual({
      type: "channel",
      id: whatsappChannelId(phoneId),
      guildId: WHATSAPP_GUILD_ID,
    });
  });

  test("adds a new LID unread delta to the existing phone-JID unread total", () => {
    const { state, backend } = fixture();
    const phoneId = "15551234567@s.whatsapp.net";
    const lid = "opaque-person@lid";
    backend.emit("chats", {
      kind: "upsert",
      chats: [{ id: phoneId, kind: "direct", name: "Mom", unreadCount: 5 }],
    });
    backend.emit("chats", {
      kind: "update",
      chats: [{ id: lid, kind: "direct", unreadCount: 1 }],
    });
    backend.emit("messages", {
      kind: "upsert",
      upsertType: "notify",
      skippedMessages: 0,
      messages: [{
        key: { id: "incoming-lid", chatId: lid, alternateChatId: phoneId },
        id: "incoming-lid",
        chatId: lid,
        senderId: lid,
        senderName: "Mom",
        fromMe: false,
        timestampMs: 20,
        content: { kind: "text", text: "hello" },
      }],
    });

    expect(state.whatsapp.chatsById[lid]).toBeUndefined();
    expect(state.whatsapp.chatsById[phoneId]?.unreadCount).toBe(6);
    expect(state.notifications.byChannelId[whatsappChannelId(phoneId)]).toBe(6);
    expect(state.notifications.byChannelId[whatsappChannelId(lid)]).toBeUndefined();
  });

  test("applies edits in place without adding unread notifications", () => {
    const { state, backend, controller } = fixture();
    const jid = "15551234567@s.whatsapp.net";
    backend.emit("history", {
      chats: [{ id: jid, kind: "direct", name: "Mom" }],
      contacts: [],
      messages: [{
        key: { id: "original", chatId: jid },
        id: "original",
        chatId: jid,
        senderId: jid,
        senderName: "Mom",
        fromMe: false,
        timestampMs: 10,
        content: { kind: "text", text: "before" },
      }],
      skippedMessages: 0,
      syncKind: "full",
    });
    controller.openRoot();
    controller.openChannel(whatsappChannelId(jid));
    state.timeline.scrollOffset = 4;

    backend.emit("messages", {
      kind: "update",
      skippedMessages: 0,
      messages: [{
        key: { id: "original", chatId: jid },
        id: "original",
        chatId: jid,
        senderId: jid,
        fromMe: false,
        timestampMs: null,
        editedTimestampMs: 20,
        content: { kind: "text", text: "after" },
      }],
    });

    expect(state.timeline.messages).toHaveLength(1);
    expect(state.timeline.messages[0]).toMatchObject({
      id: "original",
      content: "after",
      timestamp: 10,
      editedTimestamp: 20,
    });
    expect(state.timeline.scrollOffset).toBe(4);
    expect(state.notifications.byChannelId[whatsappChannelId(jid)]).toBeUndefined();
  });

  test("waits for a terminal backend to stop before deleting auth and starting its replacement", async () => {
    const state = createInitialState(null, "/tmp/config.json");
    const previous = new DelayedShutdownBackend();
    previous.state = { status: "logged-out", disconnect: { code: 401, name: "loggedOut" } };
    const replacement = new FakeBackend();
    const backends = [previous, replacement];
    const authDirectory = join(mkdtempSync(join(tmpdir(), "record-wa-controller-reset-")), "auth");
    const controller = new WhatsAppController(state, () => {}, {
      backendFactory: () => backends.shift() ?? replacement,
      authDirectory,
    });

    controller.login();
    expect(previous.shutdownCalled).toBe(true);
    expect(previous.started).toBe(0);
    expect(replacement.started).toBe(0);

    previous.releaseShutdown();
    // Auth cleanup uses async filesystem work and may take more than one turn.
    const deadline = Date.now() + 1_000;
    while (replacement.started === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(replacement.started).toBe(1);
  });

  test("restores cached WhatsApp chats after a process restart with no new history sync", async () => {
    const root = mkdtempSync(join(tmpdir(), "record-wa-controller-cache-"));
    const authDirectory = join(root, "auth");
    const cacheFile = join(root, "cache.json");
    const firstState = createInitialState(null, "/tmp/config.json");
    const firstBackend = new FakeBackend();
    const first = new WhatsAppController(firstState, () => {}, {
      backendFactory: () => firstBackend,
      authDirectory,
      cacheFile,
      cacheSaveDelayMs: 0,
    });
    firstBackend.emit("history", {
      chats: [{ id: "15551234567@s.whatsapp.net", kind: "direct", name: "Cached person" }],
      contacts: [{ id: "15551234567@s.whatsapp.net", name: "Cached person" }],
      messages: [{
        key: { id: "cached-message", chatId: "15551234567@s.whatsapp.net" },
        id: "cached-message",
        chatId: "15551234567@s.whatsapp.net",
        fromMe: false,
        timestampMs: 10,
        content: { kind: "text", text: "cached hello" },
      }],
      skippedMessages: 0,
      syncKind: "full",
    });
    await first.shutdown();

    const restartedState = createInitialState(null, "/tmp/config.json");
    const restarted = new WhatsAppController(restartedState, () => {}, {
      backendFactory: () => new FakeBackend(),
      authDirectory,
      cacheFile,
    });
    const restoredChannelId = whatsappChannelId("15551234567@s.whatsapp.net");

    expect(await restarted.restoreCachedChannel(restoredChannelId)).toBe(true);
    expect(restartedState.whatsapp.chatsById["15551234567@s.whatsapp.net"]?.name).toBe("Cached person");
    expect(restartedState.whatsapp.messagesByChatId["15551234567@s.whatsapp.net"]?.[0]?.content)
      .toEqual({ kind: "text", text: "cached hello" });
    expect(restartedState.timeline.channelId).toBe(restoredChannelId);
    expect(restartedState.timeline.messages[0]?.content).toBe("cached hello");
    await restarted.shutdown();
  });
});

describe("WhatsApp newer-messages footer", () => {
  const jid = "footer@s.whatsapp.net";
  const connected: WhatsAppConnectionState = {
    status: "connected", resumed: true, connectedAtMs: 1,
    account: { id: "self@s.whatsapp.net" },
  };
  const fullHistory = () => Array.from({ length: MAX_WHATSAPP_MESSAGES_PER_CHAT },
    (_, index) => raceMessage(`cached-${index}`, jid, (index + 1) * 1_000));
  const footer = (state: ReturnType<typeof createInitialState>) =>
    renderTimelineLines({ ...state.timeline }, 80, 10, state.notice).allLines.join("\n").includes("Loading newer messages");
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("focusing an up-to-date chat rechecks silently: no footer, even after the grace period", async () => {
    const { state, backend, controller } = fixture({ newerFooterGraceMs: 20 });
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      expect(backend.historyRequests).toHaveLength(1);
      await sleep(60);
      expect(state.timeline.loadingNewer).toBe(false);
      expect(footer(state)).toBe(false);
      // A missed message the check finds just appears.
      backend.emit("history", historyPage([raceMessage("missed", jid, 299_500)], "history-1"));
      expect(state.timeline.messages.some((message) => message.id === "missed")).toBe(true);
      expect(footer(state)).toBe(false);
    } finally {
      await controller.shutdown();
    }
  });

  test("the chat list saying the last message is newer shows the footer after the grace period, until it lands", async () => {
    const { state, backend, controller, renders } = fixture({ newerFooterGraceMs: 30 });
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      backend.emit("chats", { kind: "update", chats: [{ id: jid, kind: "direct", lastMessageAtMs: 900_000 }] });
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      expect(footer(state)).toBe(false);
      const rendersBefore = renders();
      await sleep(70);
      expect(renders()).toBeGreaterThan(rendersBefore);
      expect(state.timeline.loadingNewer).toBe(true);
      expect(footer(state)).toBe(true);
      // The newer message arrives live before the recheck answers: hide now.
      backend.emit("messages", { kind: "upsert", upsertType: "notify", messages: [raceMessage("newest", jid, 900_000)], skippedMessages: 0 });
      expect(state.timeline.loadingNewer).toBe(false);
      expect(footer(state)).toBe(false);
    } finally {
      await controller.shutdown();
    }
  });

  test("a quick answer never flashes the footer, even with evidence", async () => {
    const { state, backend, controller } = fixture({ newerFooterGraceMs: 40 });
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      backend.emit("chats", { kind: "update", chats: [{ id: jid, kind: "direct", lastMessageAtMs: 900_000 }] });
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      backend.emit("history", historyPage([raceMessage("newest", jid, 900_000)], "history-1"));
      await sleep(80);
      expect(state.timeline.loadingNewer).toBe(false);
      expect(footer(state)).toBe(false);
    } finally {
      await controller.shutdown();
    }
  });

  test("a reconnect after a long offline spell shows the footer once per chat; a short blip does not", async () => {
    const { state, backend, controller } = fixture({ newerFooterGraceMs: 0, resyncAfterOfflineMs: 40, historyRequestTimeoutMs: 5_000 });
    const reconnecting: WhatsAppConnectionState = { status: "reconnecting", attempt: 1, delayMs: 1, disconnect: { code: 428, name: null } };
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage(fullHistory()));
      controller.openChannel(whatsappChannelId(jid));
      await settle();
      backend.emit("history", historyPage([], "history-1"));
      expect(footer(state)).toBe(false);

      backend.emit("state", reconnecting);
      backend.emit("state", connected);
      await settle();
      expect(footer(state)).toBe(false);
      backend.emit("history", historyPage([], "history-2"));

      backend.emit("state", reconnecting);
      await sleep(60);
      backend.emit("state", connected);
      await settle();
      expect(footer(state)).toBe(true);
      backend.emit("history", historyPage([], "history-3"));
      expect(footer(state)).toBe(false);
    } finally {
      await controller.shutdown();
    }
  });

  test("falls back from a timed-out fromMe recent anchor and repairs corrupted timestamps on history sync", async () => {
    const { state, backend, controller } = fixture({ historyRequestTimeoutMs: 5 });
    const base = fullHistory();
    const corrupted: WhatsAppMessage = {
      key: { id: "corrupted-sent", chatId: jid, fromMe: true },
      id: "corrupted-sent",
      chatId: jid,
      senderId: "me@s.whatsapp.net",
      fromMe: true,
      timestampMs: 900_000,
      content: { kind: "text", text: "sent earlier, receipt drifted" },
    };
    const latestIncoming = base[base.length - 1]!;
    try {
      backend.emit("state", connected);
      backend.emit("history", historyPage([...base.slice(1), corrupted]));
      controller.openChannel(whatsappChannelId(jid));
      await settle();

      // First recent check anchors on the newest message (the corrupted fromMe one) and times out.
      expect(backend.historyRequests).toHaveLength(1);
      expect(backend.historyRequests[0]?.oldestId).toBe("corrupted-sent");
      await sleep(15);
      await settle();

      // Timeout on a fromMe anchor automatically falls back once to the newest incoming message.
      expect(backend.historyRequests).toHaveLength(2);
      expect(backend.historyRequests[1]?.oldestId).toBe(latestIncoming.key.id);

      // Phone responds with the authoritative earlier timestamp for the corrupted message.
      backend.emit("history", historyPage([{ ...corrupted, timestampMs: 100_500 }], "history-2"));
      expect(state.timeline.messages[state.timeline.messages.length - 1]?.id).toBe(latestIncoming.id);
      expect(state.whatsapp.chatsById[jid]?.lastMessageAtMs).toBe(latestIncoming.timestampMs ?? undefined);
    } finally {
      await controller.shutdown();
    }
  });
});

test("turning WhatsApp off closes it and clears its chats; turning it on again brings them back from disk", async () => {
  const { state, backend, controller, jid, authDirectory } = raceFixture();
  expect(state.timeline.channelId).toBe(whatsappChannelId(jid));
  state.notifications.byChannelId[whatsappChannelId(jid)] = 3;
  state.notifications.channelGuildIds[whatsappChannelId(jid)] = WHATSAPP_GUILD_ID;
  await controller.turnOff();
  expect(backend.shutdownCalled).toBe(true);
  expect(state.timeline.channelId).toBeNull();
  expect(state.channelList.guildId).toBeNull();
  expect(state.sidebar.cachedChannelsByGuildId[WHATSAPP_GUILD_ID]).toEqual([]);
  expect(state.notifications.byChannelId[whatsappChannelId(jid)] ?? 0).toBe(0);
  expect(state.whatsapp.account).toBeNull();

  const reopened = new WhatsAppController(state, () => {}, { authDirectory, backendFactory: () => new FakeBackend() });
  try {
    expect(await reopened.restoreCachedChannel(whatsappChannelId(jid))).toBe(true);
  } finally { await reopened.shutdown(); }
});
