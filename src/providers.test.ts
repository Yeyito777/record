import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INSTAGRAM_GUILD_ID, WHATSAPP_GUILD_ID, isProviderOn, turnedOffRootIds } from "./chatproviders";
import { availableCommands, getCommandArgs, tryCommand } from "./commands";
import { configPath } from "./config";
import { DIRECT_MESSAGES_GUILD_ID } from "./discord";
import { handleGatewayChannelCreateOrUpdate, setProviderOn } from "./session";
import { withoutTurnedOffRoots, type TuiStartingState } from "./startingstate";
import { createInitialState, type AppState } from "./state";
import { WhatsAppController } from "./whatsapp/controller";

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

const effects = { scheduleRender: () => {} };
const roots = (state: AppState): string[] => state.sidebar.guilds.map((guild) => guild.id);
const discordOnly = (): AppState => createInitialState("token", "/tmp/record-config.json", {}, {
  sidebar: { hiddenRootIds: turnedOffRootIds({ whatsapp: false, instagram: false }) },
});

describe("turning WhatsApp and Instagram off", () => {
  test("only an explicit false turns a service off", () => {
    expect(turnedOffRootIds(undefined)).toEqual([]);
    expect(turnedOffRootIds({ whatsapp: true, instagram: "no" })).toEqual([]);
    expect(turnedOffRootIds({ whatsapp: false, instagram: false })).toEqual([WHATSAPP_GUILD_ID, INSTAGRAM_GUILD_ID]);
  });

  test("their sidebar roots never come back while off, and return when on", () => {
    const state = discordOnly();
    const dm = { id: "1", guildId: DIRECT_MESSAGES_GUILD_ID, parentId: null, name: "A", topic: null, position: 0, type: 1, nsfw: false, lastMessageId: "5" };
    handleGatewayChannelCreateOrUpdate(state, effects, dm);
    expect(roots(state)).toEqual([DIRECT_MESSAGES_GUILD_ID]);
    setProviderOn(state, "whatsapp", true);
    expect(roots(state)).toEqual([DIRECT_MESSAGES_GUILD_ID, WHATSAPP_GUILD_ID]);
    setProviderOn(state, "whatsapp", false);
    expect(roots(state)).toEqual([DIRECT_MESSAGES_GUILD_ID]);
  });

  test("a controller built while off starts no worker and reads no chats", async () => {
    const directory = mkdtempSync(join(tmpdir(), "record-off-"));
    directories.push(directory);
    const state = discordOnly();
    let started = 0;
    let loads = 0;
    const backend = {
      isConnected: false, startLogin: async () => { started += 1; }, shutdown: async () => {}, logout: async () => {},
      onConnectionState: () => () => {}, onAccount: () => () => {}, onLoginResult: () => () => {},
    };
    const controller = new WhatsAppController(state, () => {}, {
      enabled: false, authDirectory: join(directory, "auth"),
      backendFactory: () => new Proxy(backend, { get: (target, key) => key in target ? target[key as keyof typeof target] : () => () => {} }) as never,
      loadCache: (async () => { loads += 1; return null; }) as never,
    });
    controller.restoreSavedSession();
    await Bun.sleep(5);
    expect([started, loads]).toEqual([0, 0]);
    expect(roots(state)).not.toContain(WHATSAPP_GUILD_ID);
    await controller.shutdown();
  });

  test("the commands save the setting and leave the service's own commands out", () => {
    const state = createInitialState("token", "/tmp/record-config.json");
    expect(tryCommand("/instagram off", state)).toEqual({ type: "switch_provider", provider: "instagram", on: false });
    expect(JSON.parse(readFileSync(configPath(), "utf8")).providers.instagram).toBe(false);
    setProviderOn(state, "instagram", false);
    expect(isProviderOn(state, "instagram")).toBe(false);
    expect(tryCommand("/instagram off", state)).toEqual({ type: "handled" });
    expect(tryCommand("/login instagram browser", state)).toEqual({ type: "handled" });
    expect(tryCommand("/login whatsapp", state)).toEqual({ type: "login_whatsapp" });
    expect(availableCommands(state).map((command) => command.name)).not.toContain("/dm");
    expect(getCommandArgs(state)["/login"]!.map((item) => item.name)).toEqual(["whatsapp", "discord"]);
    expect(tryCommand("/instagram maybe", state)).toEqual({ type: "handled" });
    expect(tryCommand("/instagram on", state)).toEqual({ type: "switch_provider", provider: "instagram", on: true });
  });

  test("a saved start inside a turned-off service falls back to nothing open", () => {
    const saved: TuiStartingState = {
      version: 1, accountId: "me", focusedChannel: { guildId: WHATSAPP_GUILD_ID, channelId: "wa:x" },
      sidebar: {
        open: true, currentFolderId: null, focusedGuildId: WHATSAPP_GUILD_ID, expandedGuildId: WHATSAPP_GUILD_ID, collapsedCategoryIds: [],
        selectedItem: { type: "channel", id: "wa:x", guildId: WHATSAPP_GUILD_ID }, scrollOffset: 0,
      },
    };
    const hidden = new Set([WHATSAPP_GUILD_ID]);
    expect(withoutTurnedOffRoots(saved, hidden)).toEqual({
      ...saved, focusedChannel: null,
      sidebar: { ...saved.sidebar, focusedGuildId: null, expandedGuildId: null, selectedItem: null } as TuiStartingState["sidebar"],
    });
    expect(withoutTurnedOffRoots(saved, new Set())).toBe(saved);
  });
});
