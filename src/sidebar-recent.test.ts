import { afterEach, describe, expect, test } from "bun:test";

import { extractReadyDirectMessages } from "./appgateway";
import { DIRECT_MESSAGES_GUILD_ID, DIRECT_MESSAGES_GUILD_NAME, type DiscordChannel } from "./discord";
import { applyReadyDirectMessages, handleGatewayChannelCreateOrUpdate, toggleSelectedPrivateConversationPin } from "./session";
import {
  activateSelectedEntry,
  applySidebarChannelLayoutForGuild,
  buildSidebarEntries,
  moveSidebarSelectionToNextAnyNotification,
  openSidebarSearchBar,
  parseRecentChats,
  setSidebarCachedChannels,
  sidebarChannelLayoutForGuild,
  sidebarVisibility,
  handleSidebarSearchBarKey,
} from "./sidebar";
import { captureTuiStartingState } from "./startingstate";
import { createInitialState, type AppState } from "./state";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const effects = { scheduleRender: () => {} };
const DISCORD_EPOCH = 1_420_070_400_000;
const snowflake = (ms: number): string => String(BigInt(ms - DISCORD_EPOCH) << 22n);
const DAY = 86_400_000;
const NOW = Date.now();

function dm(index: number, lastMessageId: string | null = snowflake(NOW - (index + 1) * DAY)): DiscordChannel {
  return {
    id: String(1000 + index), guildId: DIRECT_MESSAGES_GUILD_ID, parentId: null, name: `Friend ${index}`,
    topic: null, position: index, type: 1, nsfw: false, lastMessageId,
  };
}

/** DM n was last active n+1 days ago. */
function dmState(count: number): AppState {
  const state = createInitialState("token-1", "/tmp/record-config.json");
  state.auth.user = { id: "self", username: "self", globalName: "Self", discriminator: "0", avatar: null, bot: false, email: null, verified: null };
  state.sidebar.open = true;
  state.sidebar.guilds = [
    { id: DIRECT_MESSAGES_GUILD_ID, name: DIRECT_MESSAGES_GUILD_NAME, icon: null },
    { id: "server", name: "Server", icon: null },
  ];
  state.sidebar.expandedGuildId = DIRECT_MESSAGES_GUILD_ID;
  setSidebarCachedChannels(state.sidebar, DIRECT_MESSAGES_GUILD_ID, Array.from({ length: count }, (_, index) => dm(index)));
  return state;
}

function rows(state: AppState, counts: ReadonlyMap<string, number> = new Map()) {
  return buildSidebarEntries(state.sidebar, state.channelList.channels, 0, new Set(), "⋯", counts, new Map(), sidebarVisibility(state));
}
const chats = (state: AppState): string[] => rows(state).filter((row) => row.kind === "channel").map((row) => row.id);
const select = (state: AppState, id: string): void => { state.sidebar.selectedItem = { type: "channel", id, guildId: DIRECT_MESSAGES_GUILD_ID }; };
const ids = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, index) => String(1000 + from + index));

describe("unpinning", () => {
  test("an old chat lands right below the pinned ones, and later messages pass it", () => {
    const state = dmState(60);
    select(state, "1050");
    toggleSelectedPrivateConversationPin(state, effects);
    expect(chats(state)).toEqual(["1050", ...ids(0, 10)]);
    toggleSelectedPrivateConversationPin(state, effects);
    expect(chats(state)).toEqual(["1050", ...ids(0, 9)]);
    expect(rows(state)[state.sidebar.selectedIndex]?.id).toBe("1050");

    setSidebarCachedChannels(state.sidebar, DIRECT_MESSAGES_GUILD_ID, Array.from({ length: 60 }, (_, index) => (
      dm(index, index === 3 ? snowflake(NOW + DAY) : undefined)
    )));
    expect(chats(state).slice(0, 3)).toEqual(["1003", "1050", "1000"]);
  });

  test("the place survives a restart, and pinning again forgets it", () => {
    const state = dmState(60);
    select(state, "1050");
    toggleSelectedPrivateConversationPin(state, effects);
    toggleSelectedPrivateConversationPin(state, effects);
    const saved = JSON.parse(JSON.stringify(sidebarChannelLayoutForGuild(state.sidebar, DIRECT_MESSAGES_GUILD_ID)));
    const restarted = dmState(60);
    applySidebarChannelLayoutForGuild(restarted.sidebar, DIRECT_MESSAGES_GUILD_ID, saved);
    expect(chats(restarted)[0]).toBe("1050");
    select(restarted, "1050");
    toggleSelectedPrivateConversationPin(restarted, effects);
    expect(sidebarChannelLayoutForGuild(restarted.sidebar, DIRECT_MESSAGES_GUILD_ID)["1050"]).not.toHaveProperty("recentAt");
  });
});

describe("messages missed by the live connection", () => {
  test("a new session's READY moves the DMs that were active meanwhile", () => {
    const state = dmState(20);
    applyReadyDirectMessages(state, effects, Array.from({ length: 20 }, (_, index) => ({
      id: String(1000 + index), lastMessageId: index === 15 ? snowflake(NOW) : dm(index).lastMessageId!,
    })), true);
    expect(chats(state).slice(0, 2)).toEqual(["1015", "1000"]);
  });

  test("DMs opened or closed elsewhere meanwhile are fetched once; the first READY fetches nothing", async () => {
    const state = dmState(3);
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return new Response(JSON.stringify([
        { id: "1000", type: 1, last_message_id: snowflake(NOW - DAY), recipients: [{ id: "u0", username: "zero" }] },
        { id: "2000", type: 1, last_message_id: snowflake(NOW), recipients: [{ id: "u1", username: "new" }] },
      ]), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const ready = [{ id: "1000", lastMessageId: null }, { id: "2000", lastMessageId: snowflake(NOW) }];
    applyReadyDirectMessages(state, effects, ready, false);
    await Bun.sleep(5);
    expect(requests).toBe(0);
    applyReadyDirectMessages(state, effects, ready, true);
    await Bun.sleep(20);
    expect(requests).toBe(1);
    expect(chats(state)).toEqual(["2000", "1000"]);
  });

  test("a channel update without a last message, or an older list, never drops a DM", () => {
    const state = dmState(20);
    handleGatewayChannelCreateOrUpdate(state, effects, { ...dm(0, null), name: "Renamed" });
    expect(chats(state)[0]).toBe("1000");
    setSidebarCachedChannels(state.sidebar, DIRECT_MESSAGES_GUILD_ID, Array.from({ length: 20 }, (_, index) => dm(index, index === 0 ? null : undefined)));
    expect(chats(state)[0]).toBe("1000");
  });

  test("READY without a private channel list changes nothing", () => {
    expect(extractReadyDirectMessages({})).toBeNull();
    expect(extractReadyDirectMessages({ private_channels: [{ id: "1", last_message_id: "9" }, { id: "2" }, null] })).toEqual([
      { id: "1", lastMessageId: "9" }, { id: "2", lastMessageId: null },
    ]);
  });
});

describe("older chats", () => {
  test("ten recent chats, then one row; servers follow right after", () => {
    const state = dmState(288);
    const listed = rows(state);
    expect(chats(state)).toEqual(ids(0, 10));
    expect(listed.slice(-2).map((row) => [row.kind, row.label])).toEqual([["more", "278 older"], ["guild", "Server"]]);
  });

  test("the row opens and closes in place", () => {
    const state = dmState(30);
    state.sidebar.selectedItem = { type: "more", id: DIRECT_MESSAGES_GUILD_ID };
    const at = (rows(state), state.sidebar.selectedIndex);
    activateSelectedEntry(state.sidebar, [], sidebarVisibility(state));
    expect(chats(state)).toEqual(ids(0, 30));
    expect(state.sidebar.selectedIndex).toBe(at);
    expect(rows(state)[at]?.label).toBe("20 older");
    activateSelectedEntry(state.sidebar, [], sidebarVisibility(state));
    expect(chats(state)).toEqual(ids(0, 10));
    expect(state.sidebar.selectedIndex).toBe(at);
  });

  test("the open chat stays listed however old; a list barely over the limit still works", () => {
    const state = dmState(30);
    state.timeline.channelId = "1025";
    expect(chats(state)).toEqual([...ids(0, 10), "1025"]);
    expect(rows(dmState(10)).some((row) => row.kind === "more")).toBe(false);
  });

  test("unread older chats show on the row, and the unread jump reaches it; muted ones do not", () => {
    const state = dmState(30);
    const muted = state.sidebar.cachedChannelsByGuildId[DIRECT_MESSAGES_GUILD_ID]!;
    muted[21] = { ...muted[21]!, muted: true };
    const counts = new Map([["1020", 2], ["1021", 5]]);
    expect(rows(state, counts).find((row) => row.kind === "more")?.notificationCount).toBe(2);
    moveSidebarSelectionToNextAnyNotification(state.sidebar, [], counts, new Map(), sidebarVisibility(state));
    expect(state.sidebar.selectedItem).toEqual({ type: "more", id: DIRECT_MESSAGES_GUILD_ID });
  });

  test("search finds older chats", () => {
    const state = dmState(30);
    openSidebarSearchBar(state.sidebar, [], "forward", sidebarVisibility(state));
    for (const char of "Friend 27") handleSidebarSearchBarKey(state.sidebar, [], { type: "char", char } as never, sidebarVisibility(state));
    expect(chats(state)).toEqual(["1027"]);
  });

  test("the cursor on the row is saved as its root, which older versions can read", () => {
    const state = dmState(30);
    state.sidebar.selectedItem = { type: "more", id: DIRECT_MESSAGES_GUILD_ID };
    const saved = captureTuiStartingState(state);
    expect(saved.sidebar.open && saved.sidebar.selectedItem).toEqual({ type: "guild", id: DIRECT_MESSAGES_GUILD_ID });
  });

  test("the setting", () => {
    expect([parseRecentChats("all"), parseRecentChats("25"), parseRecentChats(5)]).toEqual([null, 25, 5]);
    expect([parseRecentChats("0"), parseRecentChats("x"), parseRecentChats(undefined), parseRecentChats(-1)]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
