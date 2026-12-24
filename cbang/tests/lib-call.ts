// The calls of the fake Discord in discord/serve.ts: what the gateway says about them, a voice
// server for the one the client is in, and people there who talk.
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { SILENCE, VoiceServer, type Person } from "./lib-voice";
import { Shown, Stream, clip } from "./lib-stream";

/** What people say, as packets of 20 ms: made by ../tools/sounds.ts. */
const file = readFileSync(new URL("./voices.bin", import.meta.url));
const VOICES = Array.from({ length: file.readUInt32LE(0) }, (_, i) => {
  const out: Buffer[] = [];
  for (let at = file.readUInt32LE(4 + i * 8); at < file.readUInt32LE(8 + i * 8);) { const n = file.readUInt16LE(at); out.push(file.subarray(at + 2, at + 2 + n)); at += 2 + n; }
  return out;
});

type Call = { guild: string | null; channel: string; server: VoiceServer; number: number };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class Calls {
  call: Call | null = null;
  /** Packets of ours that somebody could decrypt; requests to be in a call; people rung. */
  heard = 0; asked = 0; rung: string[] = []; stopped: string[] = [];
  /** The others only repeat what we said, this many ms later. */
  echo = Number(process.env.DC_DEMO_ECHO ?? 0);
  private number = 0; private work: Promise<unknown> = Promise.resolve();
  private mute = { self_mute: false, self_deaf: false };

  /** `who`: those in a voice channel; `told`: the client gets this from the gateway. */
  constructor(readonly me: string, private readonly told: (type: string, data: unknown) => void, private readonly who: (channel: string) => string[]) { setInterval(() => this.talk(), 20); }

  private state(guild: string | null, channel: string | null, user: string, session: string, more: object = {}): void {
    this.told("VOICE_STATE_UPDATE", { ...(guild ? { guild_id: guild } : {}), channel_id: channel, user_id: user, session_id: session, mute: false, deaf: false, self_mute: false, self_deaf: false, self_video: false, ...more });
  }
  private then(what: () => Promise<unknown>): void { this.work = this.work.then(what).catch((e) => console.error("call:", e)); }

  /** A new login is in no call. */
  login(): void { if (this.call) this.end(4014); }

  /** Op 4 of the gateway. */
  request(d: any): void {
    this.asked++;
    if (d.flags !== 3 || (d.channel_id && !d.guild_id && !Array.isArray(d.preferred_regions))) { console.error("a wrong request for a call:", JSON.stringify(d)); return; }
    this.mute = { self_mute: d.self_mute, self_deaf: d.self_deaf };
    const was = this.call;
    if (was && was.channel === d.channel_id) { this.state(was.guild, was.channel, this.me, was.server.session, this.mute); return; }
    if (was) this.end(4014);
    if (!d.channel_id) { if (was) this.state(was.guild, null, this.me, was.server.session); return; }
    void this.begin(d.guild_id, d.channel_id, `voice-session-${++this.number}`);
  }
  private async begin(guild: string | null, channel: string, session: string): Promise<void> {
    const server = new VoiceServer(this.me, channel);
    server.session = session; server.token = randomBytes(8).toString("hex");
    server.heard = (opus, person) => { if (person || !server.version) this.said(server, opus); };
    const call = this.call = { guild, channel, server, number: this.number };
    await server.listen();
    const there = guild ? this.who(channel) : this.inside;
    this.then(async () => {
      await server.change([], there.map((id) => server.person(id)), "away");
      const pack = server.next((op) => op === 26); const selected = server.next((op) => op === 1);
      this.state(guild, channel, this.me, session, this.mute);
      this.told("VOICE_SERVER_UPDATE", { ...(guild ? { guild_id: guild } : { guild_id: null, channel_id: channel }), token: server.token, endpoint: `demo-${call.number}.discord.media:2083/${channel}` });
      await selected; await pack;
      if (there.length > 0) await server.change([], [], "comes");
    });
  }
  private end(code: number): void { const c = this.call; this.stream?.stop(); this.stream = null; this.shown?.stop(); this.shown = null; this.call = null; c?.server.ws?.close(code, "Disconnected."); setTimeout(() => c?.server.udp.close(), 500); }

  // -- private calls: who is in the one the demo has
  inside: string[] = []; private place = "";
  update(channel: string, ringing: string[], type = "CALL_UPDATE"): void {
    this.told(type, { channel_id: channel, message_id: "1", region: "toronto", ringing, ...(type === "CALL_CREATE" ? { voice_states: this.inside.map((id) => ({ user_id: id, session_id: `s${id}`, channel_id: channel, self_mute: false, self_deaf: false, mute: false, deaf: false, self_video: false })) } : {}) });
  }
  /** Somebody calls us. */
  rings(channel: string, by: string): void { this.inside = [by]; this.place = channel; this.update(channel, [this.me], "CALL_CREATE"); }
  over(channel: string): void { this.inside = []; if (this.call?.channel === channel) this.end(4022); this.told("CALL_DELETE", { channel_id: channel }); }
  /** We ring them: the first answers after a while. */
  ring(channel: string, whom: string[]): void {
    this.rung = whom; this.update(channel, whom, "CALL_CREATE");
    setTimeout(() => { if (this.call?.channel === channel && whom[0]) { this.update(channel, []); this.comes(whom[0]); } }, Number(process.env.DC_DEMO_ANSWER_MS ?? 2500));
  }

  // -- in the call that we are in
  comes(id: string): void {
    const c = this.call; if (!c) return;
    if (!c.guild && !this.inside.includes(id)) this.inside.push(id);
    this.state(c.guild, c.channel, id, `s${id}`);
    this.then(async () => { const first = c.server.epoch === 0n; await c.server.change([], [c.server.person(id)], first ? "comes" : "stays"); });
  }
  goes(id: string): void {
    const c = this.call; if (!c) return;
    this.inside = this.inside.filter((x) => x !== id);
    this.state(c.guild, null, id, `s${id}`);
    this.then(async () => { const p = c.server.people.find((x) => x.id === id); if (p) await c.server.change([p], [], "stays"); });
  }
  /** The call goes on on another server. */
  moves(): void { const c = this.call; if (!c) return; const { session } = c.server; this.inside = c.server.people.map((p) => p.id); this.number++; void this.begin(c.guild, c.channel, session); setTimeout(() => { c.server.ws?.close(4014, "Moved."); c.server.udp.close(); }, 50); }
  /** The server forgets us, but we are still in the call. */
  forgets(): void { const c = this.call; if (!c) return; this.call = null; c.server.ws?.close(4006, "Session is no longer valid."); }
  /** The line breaks; it can go on with the same server. */
  breaks(): void { this.call?.server.ws?.terminate(); }
  /** Whoever runs the server takes us out. */
  kick(): void { const c = this.call; if (!c) return; this.end(4014); this.state(c.guild, null, this.me, c.server.session); }
  /** Somebody mutes themselves. */
  hushes(id: string, on: boolean): void { const c = this.call; if (c) this.state(c.guild, c.channel, id, `s${id}`, { self_mute: on }); }

  // -- streams
  stream: Stream | null = null; private streams = 0;
  /** What they show; read only when somebody watches. */
  shape: Parameters<typeof clip> = (process.env.DC_DEMO_CLIP?.split(",").map((v, i) => i ? Number(v) : v) ?? []) as never;
  /** Somebody begins to show their screen, or ends it. */
  shows(id: string, on: boolean): void {
    const c = this.call; if (!c) return;
    this.state(c.guild, c.channel, id, `s${id}`, { self_stream: on });
    if (!on && this.stream?.owner.id === id) this.unwatch("stream_ended", id);
  }
  /** Ops 20 and 19 of the gateway: we want to watch, and do not any more. */
  watch(op: number, name: string): void {
    const [owner, channel] = name.split(":").reverse();
    if (owner === this.me) { if (op === 19) this.unshow("user_requested"); return; }
    if (op === 19) { this.unwatch("user_requested", owner!); return; }
    const c = this.call; if (!c || c.channel !== channel) { this.told("STREAM_DELETE", { stream_key: name, reason: "stream_not_found" }); return; }
    this.stream?.stop();
    const id = String(700000000000000000n + BigInt(++this.streams)); const s = this.stream = new Stream(this.me, id, owner!, clip(...this.shape)); const token = randomBytes(8).toString("hex");
    s.sound = this.reads(VOICES[2]!);
    this.told("STREAM_CREATE", { stream_key: name, rtc_server_id: id, rtc_channel_id: channel, region: "toronto", viewer_ids: [this.me], paused: false });
    s.start(c.server.session, token, () => this.told("STREAM_SERVER_UPDATE", { stream_key: name, guild_id: null, token, endpoint: `demo-s${this.streams}.discord.media:2083` })).catch((e) => console.error("stream:", e));
    this.streamed = name;
  }
  private streamed = "";
  private unwatch(reason: string, owner: string, unavailable = false): void {
    if (!this.stream || this.stream.owner.id !== owner) return;
    this.stream.stop(); this.stream = null; this.told("STREAM_DELETE", { stream_key: this.streamed, reason, unavailable });
  }
  pauses(on: boolean): void { if (this.stream) { this.stream.paused = on; this.told("STREAM_UPDATE", { stream_key: this.streamed, region: "toronto", viewer_ids: [this.me], paused: on }); } }
  /** The stream's server is lost: it is to be asked for again. */
  loses(): void { this.stream?.stop(4006); this.stream = null; }
  private reads(words: Buffer[]): () => Buffer | null { let at = 0; return () => { const one = at < words.length ? words[at]! : SILENCE; at = (at + 1) % (words.length + 30); return one; }; }

  // -- our own stream
  shown: Shown | null = null; private shows_ = 0; private shownAs = ""; pings = 0;
  /** Ops 18, 21 and 22 of the gateway: we show our screen; somebody watches it. */
  show(op: number, d: any): void {
    if (op === 21) { this.pings++; return; }
    if (op === 22) { if (this.shown) this.shown.paused = d.paused; return; }
    const c = this.call; if (!c || c.channel !== d.channel_id || (c.guild ?? null) !== (d.guild_id ?? null) || d.type !== (c.guild ? "guild" : "call")) { console.error("a wrong request to stream:", JSON.stringify(d)); return; }
    this.shown?.stop(4006);
    const id = String(710000000000000000n + BigInt(++this.shows_)); const token = randomBytes(8).toString("hex"); const name = this.shownAs = `${c.guild ? `guild:${c.guild}` : "call"}:${c.channel}:${this.me}`;
    const s = this.shown = new Shown(this.me, id, c.server.people[0]?.id ?? "1", this.shown);
    this.state(c.guild, c.channel, this.me, c.server.session, { ...this.mute, self_stream: true });
    this.told("STREAM_CREATE", { stream_key: name, rtc_server_id: id, rtc_channel_id: c.channel, region: "toronto", viewer_ids: [], paused: true });
    s.start(c.server.session, token, () => this.told("STREAM_SERVER_UPDATE", { stream_key: name, guild_id: null, token, endpoint: `demo-o${this.shows_}.discord.media:2083` })).catch((e) => console.error("our stream:", e));
  }
  unshow(reason: string, unavailable = false): void {
    if (!this.shown) return;
    const c = this.call; this.shown.stop(4014); if (!unavailable) this.shown = null;
    if (c && !unavailable) this.state(c.guild, c.channel, this.me, c.server.session, { ...this.mute, self_stream: false });
    const tell = () => this.told("STREAM_DELETE", { stream_key: this.shownAs, reason, unavailable });
    if (reason === "unauthorized") setTimeout(tell, 100); else tell();        // the line often ends before the reason is known
  }

  socket(host: string): VoiceServer | null { return this.shown && host.startsWith(`demo-o${this.shows_}.`) ? this.shown.server : this.stream && host.startsWith(`demo-s${this.streams}.`) ? this.stream.server : this.call && host.startsWith(`demo-${this.call.number}.`) ? this.call.server : null; }

  // -- talking
  private turns = 0; private memory: Array<{ at: number; opus: Buffer }> = [];
  private said(server: VoiceServer, opus: Buffer): void {
    this.heard++;
    if (this.echo && server === this.call?.server) this.memory.push({ at: Date.now() + this.echo, opus: Buffer.from(opus) });
  }
  private talk(): void {
    const s = this.call?.server; this.turns++;
    if (!s || !s.back || (!s.inside && s.version)) return;
    const say = (p: Person, opus: Buffer) => { if (!s.version || p.dave.ready) s.send(s.wrap(p, opus)); };
    if (this.echo) { const p = s.people[0]; while (p && this.memory[0] && this.memory[0].at <= Date.now()) say(p, this.memory.shift()!.opus); return; }
    s.people.slice(0, 3).forEach((p, i) => {
      const words = VOICES[i % VOICES.length]!; const all = 300 + words.length + i * 170;
      const at = (this.turns + i * 211) % all;                 // each in their own time
      if (at < words.length) say(p, words[at]!); else if (at < words.length + 5) say(p, SILENCE);
    });
  }
}
