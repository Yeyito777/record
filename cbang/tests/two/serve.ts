// Two accounts in one world, each with a dc of its own: what the gateway tells them, a voice server that only passes on
// what they say (../lib-room.ts), and what is to happen (at the end). ./test runs the first dc, this the second.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { DEMO_TOKEN } from "../../../src/demo/env";
import { DemoDiscordServer, type FakeGatewaySocket } from "../../../src/demo/server";
import { packed } from "../lib-gateway";
import { Room, type Member } from "../lib-room";
import type { VoiceServer } from "../lib-voice";

const [dir, base, cbang] = process.argv.slice(2) as [string, string, string]; const cwd = `${base}/other`;
const anchorMs = Date.now(); const beatMs = 5000;
const json = (body: unknown, status = 200) => Response.json(body, { status });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const file = readFileSync(new URL("../voices.bin", import.meta.url)); const words: Buffer[] = [];         // what the guest says
for (let at = file.readUInt32LE(4); at < file.readUInt32LE(8);) { const n = file.readUInt16LE(at); words.push(file.subarray(at + 2, at + 2 + n)); at += 2 + n; }

// ---- the world

class Account {
  readonly server = new DemoDiscordServer({ latencyMs: 5, olderPageDelayMs: 5, anchorMs }); readonly world = this.server.world as any;
  id = ""; line: (FakeGatewaySocket & { ws: any }) | null = null; session = ""; member: Member | null = null; says: any = null; mute = {};
  constructor(readonly name: string, readonly token: string) {}
  told(type: string, data: unknown): void { this.server.dispatch(type, data); }
}
const a = new Account("A", DEMO_TOKEN), b = new Account("B", `${DEMO_TOKEN}.b`); const both = [a, b];
const guild = a.world.guilds.find((g: any) => g.memberIds.length > 5 && g.channels.some((c: any) => c.type === 2)); const place = guild.channels.find((c: any) => c.type === 2);
const folk = guild.memberIds.filter((id: string) => id !== a.world.self.id && !a.world.users.get(id).bot);
a.id = a.world.self.id; b.id = folk[0]; const third = folk[1]!;
b.world.self = b.world.users.get(b.id); b.world.directMessages = b.world.directMessages.filter((c: any) => !c.recipients?.some((r: any) => r.id === b.id));
for (const { world } of both) for (const g of world.guilds) g.voiceStates = g.voiceStates.filter((v: any) => v.channelId !== place.id && v.userId !== b.id);

const all = (type: string, data: unknown) => { for (const x of both) x.told(type, data); };
const state = (user: string, session: string, channel: string | null, more: object = {}) => all("VOICE_STATE_UPDATE", { guild_id: guild.id, channel_id: channel, user_id: user, session_id: session, mute: false, deaf: false, self_mute: false, self_deaf: false, self_video: false, ...more });

const call = new Room(place.id); const hosts = new Map<string, VoiceServer>(); let lines = 0;
type Show = { key: string; owner: Account; room: Room; paused: boolean; watch: Map<Account, Member> }; let show: Show | null = null; const wrong: string[] = [];
let made = 700000000000000000n;

async function enter(x: Account, room: Room, told: (token: string, endpoint: string) => void): Promise<Member> {
  const host = `demo-${++lines}.discord.media`;
  const coming = room.enter(x.id, x.session, (token) => { hosts.set(host, room.members.findLast((m) => m.id === x.id)!.leg!); told(token, `${host}:443/${place.id}`); });
  return coming;
}
function mine(x: Account, room: Room): Member | null { return room.members.find((m) => m.id === x.id) ?? null; }

/** Op 4: into the channel, out of it, or muted. */
function request(x: Account, d: any): void {
  if (d.channel_id === place.id && mine(x, call)) { x.mute = { self_mute: d.self_mute, self_deaf: d.self_deaf }; state(x.id, x.session, place.id, { ...x.mute, self_stream: show?.owner === x }); return; }
  if (d.channel_id === null) { const was = mine(x, call); if (!was) return; for (const w of show ? [show] : []) if (w.owner === x) end("stream_ended"); else unwatch(x); call.leave(was); state(x.id, x.session, null); return; }
  if (d.channel_id !== place.id) { wrong.push("another channel: " + JSON.stringify(d)); return; }
  x.session = `voice-${x.name}-${++lines}`; state(x.id, x.session, place.id, { self_mute: d.self_mute, self_deaf: d.self_deaf });
  void enter(x, call, (token, endpoint) => x.told("VOICE_SERVER_UPDATE", { guild_id: guild.id, token, endpoint }));
}
function begin(x: Account, d: any): void {
  if (!mine(x, call) || show || d.channel_id !== place.id || d.guild_id !== guild.id || d.type !== "guild") { wrong.push(`${x.name} may not stream: ${JSON.stringify(d)}`); return; }
  const id = String(++made); const one = show = { key: `guild:${guild.id}:${place.id}:${x.id}`, owner: x, room: new Room(String(BigInt(id) - 1n), x.id), paused: false, watch: new Map() } as Show & { id?: string }; one.id = id;
  x.told("STREAM_CREATE", { stream_key: one.key, rtc_server_id: id, rtc_channel_id: place.id, region: "toronto", viewer_ids: [], paused: false });
  state(x.id, x.session, place.id, { ...x.mute, self_stream: true });
  void enter(x, one.room, (token, endpoint) => x.told("STREAM_SERVER_UPDATE", { stream_key: one.key, guild_id: null, token, endpoint }));
}
const viewers = (one: Show) => { for (const x of [one.owner, ...one.watch.keys()]) x.told("STREAM_UPDATE", { stream_key: one.key, region: "toronto", viewer_ids: [...one.watch.keys()].map((y) => y.id), paused: one.paused }); };
function watch(x: Account, key: string): void {
  const one = show as (Show & { id: string }) | null; if (!one || one.key !== key || one.owner === x || !mine(x, call)) { x.told("STREAM_DELETE", { stream_key: key, reason: "stream_not_found" }); return; }
  unwatch(x);
  x.told("STREAM_CREATE", { stream_key: key, rtc_server_id: one.id, rtc_channel_id: place.id, region: "toronto", viewer_ids: [x.id], paused: one.paused });
  void enter(x, one.room, (token, endpoint) => x.told("STREAM_SERVER_UPDATE", { stream_key: key, guild_id: null, token, endpoint }));
  one.watch.set(x, mine(x, one.room)!); viewers(one);
}
function unwatch(x: Account): void { const m = show?.watch.get(x); if (!m) return; show!.watch.delete(x); show!.room.leave(m); viewers(show!); }
function end(reason: string): void {
  const one = show!; show = null; one.room.close(); ended.push(one.room);
  for (const x of [one.owner, ...one.watch.keys()]) x.told("STREAM_DELETE", { stream_key: one.key, reason: x === one.owner ? "user_requested" : reason });
  if (mine(one.owner, call)) state(one.owner.id, one.owner.session, place.id, { ...one.owner.mute, self_stream: false });
}
const ended: Room[] = [];

class Line extends EventTarget {
  identified = false; readyState = 1;
  private send: (payload: unknown) => void;
  constructor(readonly ws: any) { super(); this.send = packed(ws); }
  deliver(payload: any): void { if (this.readyState === 1) this.send(payload); }
  serverClose(code: number, reason: string): void { this.ws.close(code, reason); }
  close(): void { this.ws.close(); }
}
const web = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 60, tls: { key: Bun.file(`${base}/data/key.pem`), cert: Bun.file(`${base}/data/cert.pem`) },
  async fetch(request, bun) {
    const url = new URL(request.url); const path = url.pathname; const host = request.headers.get("host") ?? "";
    if (request.headers.get("upgrade")) {
      const voice = hosts.get(host.split(":")[0]!); if (host.includes("discord.media") && (!voice || path !== `/${place.id}`)) return new Response("", { status: 404 });
      return bun.upgrade(request, { data: { voice, line: null, who: null } }) ? undefined : new Response("", { status: 400 });
    }
    if (path === "/api/v9/gateway") return json({ url: "wss://gateway.discord.gg" });
    const token = request.headers.get("authorization"); const x = both.find((y) => y.token === token) ?? null;
    if (host === "discord.com" && !x) return json({ message: "401: Unauthorized" }, 401);
    const body = request.method === "GET" ? undefined : await request.text();
    if (path === "/api/v9/test/says") { x!.says = JSON.parse(body!); return new Response(null, { status: 204 }); }
    return (x ?? a).server.fetch(`https://${host}${path}${url.search}`, { method: request.method, body, headers: { "content-type": request.headers.get("content-type") ?? "", authorization: DEMO_TOKEN } });
  },
  websocket: {
    open(ws: any) {
      if (ws.data.voice) { ws.data.voice.open(ws); return; }
      ws.data.line = new Line(ws); ws.data.line.deliver({ op: 10, d: { heartbeat_interval: beatMs } });
    },
    message(ws: any, text: any) {
      if (ws.data.voice) { try { ws.data.voice.message(ws, text); } catch (e) { wrong.push("voice: " + e); console.error(e); ws.close(4001); } return; }
      const payload = JSON.parse(String(text)); const { op, d } = payload;
      if (op === 2 || op === 6) { const x = both.find((y) => y.token === d.token); if (!x) { ws.close(4004); return; } ws.data.who = x; x.line = ws.data.line; x.server.attach(x.line!); d.token = DEMO_TOKEN; }
      if (op === 40) { ws.data.line.deliver({ op: 11 }); return; }
      const x: Account = ws.data.who; if (!x) return;
      if (op === 4) request(x, d); else if (op === 18) begin(x, d); else if (op === 20) watch(x, d.stream_key);
      else if (op === 19) { if (show?.key === d.stream_key) { if (show!.owner === x) end("stream_ended"); else { unwatch(x); x.told("STREAM_DELETE", { stream_key: d.stream_key, reason: "user_requested" }); } } }
      else if (op === 22) { if (show?.owner === x) { show!.paused = d.paused; viewers(show!); } }
      else if (op !== 21 && op !== 13) x.server.handleClientPayload(ws.data.line, payload);
    },
    close(ws: any) { if (ws.data.voice) { ws.data.voice.close(ws); return; } ws.data.line.readyState = 3; ws.data.who?.server.detach(ws.data.line); },
  },
});

// ---- what happens

let ticked = performance.now(), stood = 0; setInterval(() => { const now = performance.now(); if (now - ticked > 50) stood += now - ticked; ticked = now; }, 5);        // how long we did nothing

let good = 0, bad = 0; const begun = Date.now(); const at = () => ((Date.now() - begun) / 1000).toFixed(1).padStart(5);
const tell = async (x: Account, what: string) => { const was = x.says?.order ?? 0; x.told("TEST_DO", { what: what.slice(0, 480) }); await until(`${x.name} does ${what}`, () => x.says.order > was); };
const look = () => { const pick = (x: Account) => x.says && Object.fromEntries(Object.entries(x.says).filter(([k, v]) => v !== 0 && v !== "" && !k.startsWith("secret"))); return JSON.stringify({ a: pick(a), b: pick(b), call: call.members.map((m) => [m.id === a.id ? "A" : m.id === b.id ? "B" : "third", m.inside]), stream: show?.room.members.map((m) => m.inside) }); };
async function until(what: string, holds: () => unknown, seconds = 25): Promise<void> {
  const late = Date.now() + seconds * 1000; while (!holds()) { if (Date.now() > late) throw new Error(`${what}: not within ${seconds} s. ${look()}`); await sleep(20); }
}
const log = (text: string) => { text += ` (refused ${a.says?.refused} ${b.says?.refused}, missed ${a.says?.missed} ${b.says?.missed}, dry ${a.says?.dry} ${b.says?.dry}, held up ${[a, b].map((x) => x.says?.stood)} ${Math.round(stood)} ms)`; console.error(at(), text); return tell(a, `print ${at()} ${text}`); };
async function check(right: unknown, what: string): Promise<void> { if (right) { good++; await tell(a, "right "); } else { bad++; console.error("WRONG:", what, look()); await tell(a, `wrong ${what}`); } }
/** For how many ms this computer had no time for one of us since then: nobody can hear or see anything new in that time. */
const held = () => stood + a.says.stood + b.says.stood;
/** Both begin to count anew, and to keep what they watch if `film`. */
const afresh = async (film = false) => { const what = film ? "reset" : "count"; stood = 0; await Promise.all([tell(a, what), tell(b, what)]); };
const agree = (x: string, y: string) => x !== "" && x === y;
const joined = () => a.says.phone === 3 && b.says.phone === 3 && a.says.epoch === b.says.epoch && agree(a.says.secret, b.says.secret);

/** What `x` watched since it last began anew, as ffmpeg sees it. */
async function decoded(x: Account): Promise<void> {
  const { series } = x.says; await tell(x, "cut"); const data = x === a ? `${base}/data` : `${cwd}/data`; const many = x.says.cut;
  const names = readdirSync(data).filter((n) => n.startsWith(`film-${series}-`) && !n.endsWith(".tmp")).sort(); const film = Buffer.concat(names.map((n) => readFileSync(`${data}/${n}`)));
  const run = spawn("ffmpeg", ["-v", "error", "-xerror", "-f", "h264", "-i", "-", "-fps_mode", "passthrough", "-f", "framemd5", "-"]); let out = "", err = "";
  run.stdout.on("data", (d) => { out += d; }); run.stderr.on("data", (d) => { err += d; }); run.stdin.on("error", () => {}); run.stdin.end(film); await new Promise((done) => run.on("close", done));
  const lines = out.split("\n").filter((l) => l && !l.startsWith("#")); const seen = new Set(lines.map((l) => l.split(",").pop())).size;
  await log(`${x.name} watched ${many} pictures, ${film.length >> 10} KB; ffmpeg makes ${lines.length} of them, ${seen} different`);
  await check(many > 60 && lines.length === many && seen > many * 0.9 && !err.trim(), `ffmpeg: ${lines.length} of ${many}, ${seen} different ${err.slice(0, 200)}`);
}
async function shows(from: Account, to: Account): Promise<void> {
  await tell(from, "/stream"); await until("the stream begins", () => from.says.show === 3 && from.says.shown);
  await until("the other hears of it", () => to.says.streaming === 1);
  await afresh(true); await tell(to, "/watch");
  await until("pictures come", () => to.says.pictures > 60 && to.says.tone > 50);
  const s = show!.room; await check(agree(from.says.secret2, to.says.secret1) && to.says.width === 640 && to.says.gaps === 1, `${to.name} watches ${from.name}: ${look()}`);
  await log(`${to.name} watches ${from.name}: ${to.says.pictures} pictures, epoch ${s.epoch}, the longest wait ${to.says.longest} ms`);
}
async function play(): Promise<void> {
  await until("both are there", () => a.says && b.says, 60);
  await log("both are there"); await tell(a, "join"); await until("A is in", () => a.says.phone === 3); await tell(b, "join");
  await until("both agree", joined); await afresh();
  await until("they hear each other", () => a.says.b > 100 && b.says.a > 100);
  await check(joined() && a.says.a === 0 && b.says.b === 0, "the call"); await log(`the call: epoch ${call.epoch}, A hears B in ${a.says.b} of ${a.says.all} pieces, ${a.says.bholes} holes; B hears A in ${b.says.a} of ${b.says.all}, ${b.says.aholes} holes`);

  await shows(a, b);
  const stream = show!.room;
  await afresh(); let turn = 0; const guests: Array<[Room, Member]> = [];
  const talk = setInterval(() => { for (const [room, m] of guests) if (room === call) room.speak(m, words[turn++ % words.length]!); }, 20);
  await until("B counts", () => b.says.pictures > 5); const epochs = [call.epoch, stream.epoch];
  state(third, "third", place.id); guests.push([call, call.guest(third)], [stream, stream.guest(third)]);
  await Promise.all([call.settled(), stream.settled()]); await until("a third is in both", () => joined() && BigInt(a.says.epoch) === call.epoch && agree(a.says.secret2, b.says.secret1) && BigInt(b.says.epoch1) === stream.epoch);
  await check(guests.every(([room, m]) => room.authenticator(m) === (room === call ? a.says.secret : a.says.secret2)), "the third has other secrets");
  await until("the third hears them", () => (call.opened.get(a.id) ?? 0) > 50 && (call.opened.get(b.id) ?? 0) > 50 && (stream.opened.get(a.id) ?? 0) > 50 && a.says.guest > 20 && b.says.guest > 20);
  await check(a.says.there === 2 && b.says.there === 2, "who is there"); const with3 = b.says.pictures;
  for (const [room, m] of guests) room.leave(m); state(third, "third", null);
  await Promise.all([call.settled(), stream.settled()]); await until("the third is gone", () => joined() && BigInt(a.says.epoch) === call.epoch && agree(a.says.secret2, b.says.secret1) && BigInt(b.says.epoch1) === stream.epoch && b.says.pictures > with3 + 45);
  clearInterval(talk);
  await check(call.epoch === epochs[0]! + 2n && stream.epoch === epochs[1]! + 2n && b.says.longest < 1000 + held() && (b.says.gaps === 0 || held() > 500), `the stream goes on while a third comes and goes: ${look()}`);
  await log(`a third came and went: epochs ${call.epoch} and ${stream.epoch}, the longest wait ${b.says.longest} ms, ${b.says.gaps} gaps`);
  await decoded(b).catch((e) => check(false, String(e)));

  await afresh(); const was = b.says.repaired; call.loses = stream.loses = 5; await sleep(5000);
  await until("pictures come over a bad line", () => b.says.pictures > 60); call.loses = stream.loses = 0;
  await check(b.says.repaired - was > 20 && b.says.longest < 1000 + held() && b.says.aholes < b.says.a * 0.1 + held() / 10 && b.says.a > 100, `5% are lost: ${look()}`);
  await log(`5% lost for 5 s (${stream.lost + call.lost} packets): ${b.says.pictures} pictures, ${b.says.repaired - was} packets repaired, ${b.says.gaps} gaps, the longest wait ${b.says.longest} ms; ${b.says.aholes} holes in ${b.says.a} pieces of A's voice`);

  await tell(b, "/hangup"); await until("B is out", () => b.says.phone === 0 && b.says.stream === 0 && a.says.there === 0); await call.settled(); await stream.settled();
  await check(a.says.show === 3 && a.says.phone === 3 && stream.members.length === 1, "A goes on alone"); await sleep(500);
  await tell(b, "join"); await until("B is back", joined); await afresh(true); await until("they hear each other again", () => a.says.b > 50 && b.says.a > 50 && b.says.streaming === 1);
  await tell(b, "/watch"); await until("B watches again", () => b.says.pictures > 60 && b.says.tone > 50);
  await check(agree(a.says.secret2, b.says.secret1) && b.says.gaps === 1, `back: ${look()}`); await log(`B left and came back: epoch ${call.epoch}, ${b.says.pictures} pictures`);
  await decoded(b);

  await tell(a, "/stream"); await until("A's stream is over", () => a.says.show === 0 && b.says.stream === 0 && b.says.streaming === 0);
  await shows(b, a); await decoded(a); await tell(b, "/stream"); await until("B's stream is over", () => b.says.show === 0 && a.says.stream === 0);
  const errors = [...wrong, ...call.wrong, ...ended.flatMap((r) => r.wrong)]; const { won } = call;
  await check(errors.length === 0, `the server saw ${errors.length} errors: ${errors[0]}`);
  await check(new Set(won).size >= 2 && a.says.undone + b.says.undone === 0 && a.says.bad + b.says.bad === 0, `${look()} commits of ${won.length}`);
  await check(a.says.refused + b.says.refused < 40, `sound that nobody could decrypt: ${a.says.refused}, ${b.says.refused}`);
  await log(`in all: commits of ${won.map((id) => id === a.id ? "A" : id === b.id ? "B" : "the third").join(", ")}; tries ${[a, b].map((x) => [x.says.calltries, x.says.streamtries, x.says.showtries]).join(" / ")}`);
}

for (const x of both) {
  const assets = x === a ? dir : `${cwd}/changeable/assets`;
  writeFileSync(`${assets}/token.txt`, x.token); writeFileSync(`${assets}/truth.txt`, `port ${web.port}\nself ${x.id}\nrole ${x === a ? 0 : 1}\nplace ${place.id}\nthird ${third}\n`);
}
await Bun.$`mkdir -p ${cwd}/data && cp ${dir}/roots.bin ${cwd}/changeable/assets/`.quiet().nothrow();
const { DISPLAY, WAYLAND_DISPLAY, ...env } = process.env;
const other = spawn(cbang, [cwd, "--headless", "--allow", "files,pty,microphone", "--fps", "1000"], { env: { ...env, DC_SHOW: "made-up", DC_DATA: `${cwd}/data`, CBANG_NO_BACKGROUND_BUILD: "1" }, stdio: ["ignore", "pipe", "pipe"] });
for (const s of [other.stdout, other.stderr]) s.on("data", (d) => process.stderr.write(`B: ${d}`));
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(s, () => { other.kill(); process.exit(0); });
process.on("exit", () => other.kill());
writeFileSync(`${dir}/ready`, "1");
play().catch(async (e) => { console.error(e); if (a.says) await tell(a, `wrong ${e.message}`).catch(() => {}); }).finally(() => { for (const x of both) x.told("TEST_DO", { what: "end" }); });
