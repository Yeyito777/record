// The demo's fake Discord behind a real TLS port, and a few ways to make it misbehave:
// POST /api/v9/test/NAME from the client does what `tricks` says.
import { writeFileSync } from "node:fs";
import { DEMO_TOKEN } from "../../../src/demo/env";
import { snowflake } from "../../../src/demo/data";
import { DemoDiscordServer, type FakeGatewaySocket } from "../../../src/demo/server";

const dir = process.argv[2]!;
const beatMs = Number(process.env.DC_TEST_BEAT_MS ?? 1000);
const server = new DemoDiscordServer({ latencyMs: 5, olderPageDelayMs: 5, anchorMs: Date.now() });
const world = server.world as any;
let deaf = false;               // heartbeats go unanswered
let refuse: Array<() => Response> = [];   // what the next requests for messages get
let connections = 0;
let missed = false;
let line: (FakeGatewaySocket & { ws: any }) | null = null;

const dm = world.directMessages[3];
const other = [...world.users.values()].find((user: any) => user.id === (dm.recipients?.[0]?.id));
let counter = 0;
const message = (channel: any, content: string) => ({
  id: snowflake(Date.now(), 7000 + counter++), channel_id: channel.id, type: 0, content, timestamp: new Date().toISOString(),
  author: { id: other.id, username: other.username, global_name: other.globalName, avatar: other.avatar },
  mentions: [], attachments: [], embeds: [],
});
const json = (body: unknown, status = 200) => Response.json(body, { status });
const tricks: Record<string, () => Response | void> = {
  incoming: () => { const m = message(dm, "are you there?"); world.histories; server.dispatch("MESSAGE_CREATE", m); dm.last_message_id = m.id; },
  typing: () => server.dispatch("TYPING_START", { channel_id: dm.id, user_id: other.id, timestamp: Math.floor(Date.now() / 1000) }),
  cut: () => { missed = true; line?.ws.terminate(); },
  again: () => line?.deliver({ op: 7 }),
  invalid: () => line?.deliver({ op: 9, d: false as any }),
  silent: () => { deaf = true; },
  slow: () => { refuse = [() => json({ message: "You are being rate limited.", retry_after: 0.3, global: false }, 429)]; },
  forbid: () => { refuse = [() => json({ message: "Missing Access", code: 50001 }, 403)]; },
  broken: () => { refuse = [1, 2].map(() => () => new Response("<html>bad gateway</html>", { status: 502 })); },
  logout: () => line?.serverClose(4004, "Authentication failed."),
  acks: () => json({ message: `acks ${server.requests.filter((r) => r.endsWith("/ack")).length}, lines ${connections}` }, 400),
  leave: () => { server.dispatch("GUILD_DELETE", { id: world.guilds[1].id }); },
};

class Line extends EventTarget {
  identified = false;
  readyState = 1;
  constructor(readonly ws: any) { super(); }
  deliver(payload: unknown): void { if (this.readyState === 1) this.ws.send(JSON.stringify(payload)); }
  serverClose(code: number, reason: string): void { this.ws.close(code, reason); }
  close(): void { this.ws.close(); }
}

const web = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  tls: { key: Bun.file(`${dir}/../../data/key.pem`), cert: Bun.file(`${dir}/../../data/cert.pem`) },
  async fetch(request, bun) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.headers.get("upgrade")) return bun.upgrade(request, { data: {} }) ? undefined : new Response("", { status: 400 });
    if (path === "/api/v9/gateway") return json({ url: "wss://gateway.discord.gg" });
    if (request.headers.get("host") === "discord.com" && request.headers.get("authorization") !== DEMO_TOKEN) return json({ message: "401: Unauthorized" }, 401);
    if (path.startsWith("/api/v9/test/")) return tricks[path.slice(13)]!() ?? new Response(null, { status: 204 });
    if (/\/messages$/.test(path) && refuse.length > 0) return refuse.shift()!();
    const body = request.method === "GET" || request.method === "DELETE" ? undefined : await request.text();
    if (body === "" && request.headers.has("content-type")) return json({ message: "The request body contains invalid JSON.", code: 50109 }, 400);
    return server.fetch(`https://${request.headers.get("host")}${path}${url.search}`, { method: request.method, body, headers: { "content-type": request.headers.get("content-type") ?? "", authorization: request.headers.get("authorization") ?? "" } });
  },
  websocket: {
    open(ws: any) {
      connections++;
      deaf = false;
      line = ws.data.line = new Line(ws) as any;
      server.attach(line!);
      line!.deliver({ op: 10, d: { heartbeat_interval: beatMs } });
    },
    message(ws: any, text: any) {
      const payload = JSON.parse(String(text));
      if (payload.op === 40) { if (!deaf) ws.data.line.deliver({ op: 11 }); return; }
      if (payload.op === 6 && missed) { missed = false; ws.data.line.identified = true; const m = message(dm, "sent while you were away"); server.dispatch("MESSAGE_CREATE", m); dm.last_message_id = m.id; }
      server.handleClientPayload(ws.data.line, payload);
    },
    close(ws: any) { ws.data.line.readyState = 3; server.detach(ws.data.line); },
  },
});

// what the client should find
const channels = world.guilds.flatMap((guild: any) => [...guild.channels, ...guild.threads]);
const long = [...channels].map((channel: any) => ({ channel, n: (server as any).history(channel.id)?.length ?? 0 })).filter((c) => c.n > 120).sort((a, b) => a.n - b.n)[0]!;
const history = (server as any).history(long.channel.id);
const wide = channels.map((channel: any) => ({ channel, messages: (server as any).history(channel.id) ?? [] })).filter((c) => c.messages.length > 220 && c.messages.length < 700).sort((a, b) => a.messages.length - b.messages.length)[0]!;
(server as any).pins.set(long.channel.id, [history.at(-1).id, history[0].id]);
writeFileSync(`${dir}/truth.txt`, Object.entries({
  port: web.port,
  servers: world.guilds.length,
  channels: channels.length + world.directMessages.length,
  directs: world.directMessages.length,
  roles: world.guilds.reduce((n: number, guild: any) => n + guild.roles.length, 0),
  muted: world.guilds.filter((guild: any) => guild.muted).length,
  mentions: [...world.mentionCounts.values()].reduce((a: number, b: number) => a + b, 0) + world.unreadDirectMessages.size,
  unread: world.unreadDirectMessages.size,
  voices: world.guilds.reduce((n: number, guild: any) => n + guild.voiceStates.length, 0),
  self: world.self.id,
  long: long.channel.id,
  count: long.n,
  last: history.at(-1).id,
  first: history[0].id,
  wide: wide.channel.id,
  middle: wide.messages[80].id,
  direct: dm.id,
  someone: other.id,
  left: world.guilds[1].id,
}).map(([name, value]) => `${name} ${value}\n`).join(""));
// addresses of pictures, one in a line: a large attachment and its size, a server's icon, an emoji's id
const pictures = channels.flatMap((channel: any) => (server as any).history(channel.id) ?? []).flatMap((m: any) => m.attachments ?? []).filter((a: any) => a.content_type === "image/png" && a.width > 700);
const iconed = world.guilds.find((guild: any) => guild.icon);
writeFileSync(`${dir}/pictures.txt`, [pictures[0].url, pictures[0].width, pictures[0].height, `https://cdn.discordapp.com/icons/${iconed.id}/${iconed.icon}.png?size=64`, [...world.emojisById.keys()][0]].join("\n") + "\n");
writeFileSync(`${dir}/token.txt`, DEMO_TOKEN);
writeFileSync(`${dir}/ready`, "1");
