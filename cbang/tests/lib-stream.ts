// Streams. Stream is one that somebody shows in a call: a voice server of its own (lib-voice.ts) on which they send
// the pictures of a clip, again and again, over a network that can lose and delay packets. Shown is the other way round: our own, which somebody watches.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { davey, u16, u32, u8 } from "./lib-dave";
import { VoiceServer, type Person } from "./lib-voice";

export type Clip = { rate: number; units: Array<{ data: Buffer; key: boolean }> };

/** Its units with 00 00 00 01 before each. */
export function nals(b: Buffer): Buffer[] {
  const at: Array<[number, number]> = [];
  for (let i = b.indexOf("\0\0\x01", 0, "latin1"); i >= 0; i = b.indexOf("\0\0\x01", i + 3, "latin1")) at.push([i > 0 && b[i - 1] === 0 ? i - 1 : i, i + 3]);
  return at.map(([, from], i) => b.subarray(from, at[i + 1]?.[0] ?? b.length));
}
const START = Buffer.from([0, 0, 0, 1]);
export const joined = (list: Buffer[]) => Buffer.concat(list.flatMap((n) => [START, n]));

/** A made-up screen, with a key picture every two seconds; made once and kept. */
export function clip(size = "1280x720", rate = 30, kbits = 4000, seconds = 8): Clip {
  const kept = `${process.env.XDG_CACHE_HOME ?? `${process.env.HOME}/.cache`}/dc-clips`; const file = `${kept}/${size}-${rate}-${kbits}-${seconds}.h264`;
  if (!existsSync(file)) {
    mkdirSync(kept, { recursive: true });
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`, "-c:v", "libx264", "-profile:v", "baseline", "-pix_fmt", "yuv420p", "-bf", "0", "-g", String(rate * 2), "-threads", "2",
      "-b:v", `${kbits}k`, "-maxrate", `${kbits}k`, "-bufsize", `${kbits}k`, "-x264-params", "slices=1:repeat-headers=1:scenecut=0:aud=0", "-f", "h264", `${file}.${process.pid}`]);
    renameSync(`${file}.${process.pid}`, file);
  }
  const units: Clip["units"] = []; let some: Buffer[] = [];
  for (const n of nals(readFileSync(file))) { const kind = n[0]! & 31; if (kind === 6) continue; some.push(n); if (kind === 1 || kind === 5) { units.push({ data: joined(some), key: kind === 5 }); some = []; } }
  return { rate, units };
}

/** One unit of the clip as Discord's own client cuts it: small parts together, large ones in pieces. */
export function cut(frame: Buffer, most = 1100): Buffer[] {
  const out: Buffer[] = []; let small: Buffer[] = [];
  const flush = () => { if (small.length === 1) out.push(small[0]!); else if (small.length > 1) out.push(Buffer.concat([u8(24 | (small[0]![0]! & 0x60)), ...small.flatMap((n) => [u16(n.length), n])])); small = []; };
  for (const n of nals(frame)) {
    if (n.length + small.reduce((sum, x) => sum + x.length + 2, 3) <= most) { small.push(n); continue; }
    flush();
    if (n.length <= most) { small.push(n); continue; }
    for (let at = 1; at < n.length; at += most - 2) out.push(Buffer.concat([u8((n[0]! & 0xe0) | 28), u8((at === 1 ? 0x80 : 0) | (at + most - 2 >= n.length ? 0x40 : 0) | (n[0]! & 31)), n.subarray(at, at + most - 2)]));
  }
  flush();
  return out;
}

export class Stream {
  readonly server: VoiceServer; readonly owner: Person;
  readonly film: number; private readonly again: number;
  /** In percent: packets that are lost, and that come later than those after them. */
  loses = 0; swaps = 0; paused = false;
  /** What was asked of us; pictures sent. */
  keys = 0; repeats = 0; reports = 0; pictures = 0; lost = 0; wrong: string[] = [];
  private seq = 65400; private seq2 = 100; private at = 0; private place = 0; private begun = 0; private wantKey = true; private ready = false; private readonly base = 0xfffff000;
  private readonly kept = new Map<number, { body: Buffer; stamp: number; end: boolean }>();
  private queue: Buffer[] = []; private late: Buffer[] = [];
  private timers: Array<ReturnType<typeof setInterval>> = [];
  /** 20 ms of sound, if there is any. */
  sound: () => Buffer | null = () => null;

  constructor(readonly me: string, readonly id: string, owner: string, readonly clip: Clip) {
    this.server = new VoiceServer(me, String(BigInt(id) - 1n));
    this.owner = this.server.person(owner); this.film = this.owner.ssrc + 5000; this.again = this.film + 1;
    this.server.reported = (b) => this.report(b);
  }

  async start(session: string, token: string, told: () => void): Promise<void> {
    const s = this.server;
    s.session = session; s.token = token;
    await s.listen();
    await s.change([], [this.owner], "away");
    const pack = s.next((op) => op === 26); const selected = s.next((op) => op === 1); const empty = s.next((op) => op === 12); const wants = s.next((op) => op === 15);
    told();
    await selected;
    const none = await empty; if (none.video_ssrc !== 0 || none.audio_ssrc !== s.ssrc || none.streams.length !== 0) this.wrong.push("op 12: " + JSON.stringify(none));
    s.say(12, { user_id: this.owner.id, audio_ssrc: this.owner.ssrc, video_ssrc: this.film, rtx_ssrc: this.again, streams: [
      { type: "screen", rid: "50", ssrc: this.film + 7, rtx_ssrc: this.film + 8, active: false, quality: 50, max_bitrate: 1e6, max_framerate: 15, max_resolution: { type: "fixed", width: 640, height: 360 } },
      { type: "screen", rid: "100", ssrc: this.film, rtx_ssrc: this.again, active: true, quality: 100, max_bitrate: 1e7, max_framerate: 60, max_resolution: { type: "source", width: 0, height: 0 } }] });
    const want = await wants; if (want[String(this.film)] !== 100 || want.pixelCounts?.[String(this.film)] !== 1920 * 1080) this.wrong.push("op 15: " + JSON.stringify(want));
    await pack; await s.change([], [], "comes");
    this.ready = true; this.begun = performance.now();
    this.timers = [setInterval(() => this.step(), 5), setInterval(() => this.flush(), 1)];
    let next = performance.now();
    this.timers.push(setInterval(() => { while (performance.now() >= next) { next += 20; const opus = this.sound(); if (opus && s.back) s.send(s.wrap(this.owner, opus)); } }, 5));
  }
  /** What was lost until now cannot be sent again. */
  forget(): void { this.kept.clear(); }
  stop(code = 4014): void { for (const t of this.timers) clearInterval(t); this.server.ws?.close(code, "Disconnected."); setTimeout(() => this.server.udp.close(), 300); }

  /** When a picture of the clip is to be seen, as a stamp; it is also how the test knows which one it is. */
  private step(): void {
    if (!this.ready || this.paused || !this.server.back) return;
    const due = Math.floor((performance.now() - this.begun) * this.clip.rate / 1000);
    if (due - this.at > this.clip.rate) { this.place = (this.place + due - 1 - this.at) % this.clip.units.length; this.at = due - 1; this.wantKey = true; }           // this computer was busy
    while (this.at < due) {
      const { units } = this.clip;
      if (this.wantKey) { while (!units[this.place]!.key) this.place = (this.place + 1) % units.length; this.wantKey = false; }
      const { data } = units[this.place]!; this.place = (this.place + 1) % units.length;
      const stamp = (this.base + Math.round(this.at * 90000 / this.clip.rate)) >>> 0;
      this.at++; this.pictures++;
      const frame: Buffer = this.server.version ? this.owner.dave.encrypt(davey.MediaType.VIDEO, davey.Codec.H264, data) : data;
      const parts = cut(frame);
      parts.forEach((body, k) => {
        this.seq = (this.seq + 1) & 0xffff;
        const one = { body, stamp, end: k === parts.length - 1 };
        this.kept.set(this.seq, one); this.kept.delete((this.seq - 3000) & 0xffff);
        this.queue.push(this.packet(103, this.seq, one, this.film, body));
      });
    }
  }
  private packet(kind: number, seq: number, one: { stamp: number; end: boolean }, ssrc: number, body: Buffer): Buffer {
    const head = Buffer.concat([u8(0x90), u8((one.end ? 128 : 0) | kind), u16(seq), u32(one.stamp), u32(ssrc), u16(0xbede), u16(1)]);
    return this.server.packed(head, Buffer.concat([Buffer.from([0x51, 0, 0, 0]), body]));
  }
  /** Some packets at a time, as they come over a line. */
  private flush(): void {
    for (let i = 0; i < 40 && this.queue.length > 0; i++) {
      const one = this.queue.shift()!;
      if (Math.random() * 100 < this.loses) { this.lost++; continue; }
      if (Math.random() * 100 < this.swaps) { this.late.push(one); continue; }
      this.server.send(one);
    }
    if (this.late.length > 0 && Math.random() < 0.3) this.server.send(this.late.shift()!);
  }
  private report(all: Buffer): void {
    for (let at = 0; at + 8 <= all.length;) {
      const size = (all.readUInt16BE(at + 2) + 1) * 4; const b = all.subarray(at, at + size); at += size;
      if (b.length !== size || b.readUInt32BE(4) !== this.server.ssrc) { this.wrong.push("a report: " + all.toString("hex")); return; }
      if (b[1] === 201) this.reports++;
      else if (b[1] === 206 && b[0] === 0x81 && b.readUInt32BE(8) === this.film) { this.keys++; this.wantKey = true; }
      else if (b[1] === 205 && b[0] === 0x81 && b.readUInt32BE(8) === this.film) {
        for (let i = 12; i < size; i += 4) { const first = b.readUInt16BE(i); const more = b.readUInt16BE(i + 2); this.repeat(first); for (let j = 0; j < 16; j++) if (more & (1 << j)) this.repeat((first + j + 1) & 0xffff); }
      } else this.wrong.push("a report: " + b.toString("hex"));
    }
  }
  private repeat(seq: number): void {
    const one = this.kept.get(seq); if (!one) return;
    this.repeats++; this.seq2 = (this.seq2 + 1) & 0xffff;
    this.queue.unshift(this.packet(104, this.seq2, one, this.again, Buffer.concat([u16(seq), one.body])));
  }
}

/** Our own stream: a voice server that takes it apart as somebody who watches would, with everything looked at. */
export class Shown {
  readonly server: VoiceServer; private readonly viewer: Person; private readonly film: number; private readonly again: number;
  /** In percent: packets that are lost on the way to us. */
  loses = 0; paused = true;
  private pictures = 0; keys = 0; repeats = 0; lost = 0; sounds = 0; silences = 0; jumps = 0; reports = 0; wrong: string[]; waited: number[] = [];
  /** ms: how evenly large pictures come; how far pictures and sound are behind their clocks. */
  private spreads: number[] = []; private behind: { film: number[]; sound: number[] } = { film: [], sound: [] };
  private all: Buffer[] = []; private readonly parts = new Map<number, { body: Buffer; stamp: number; end: boolean; at: number }>();
  private next = -1; private newest = -1; private order = -1; private begun = false; private lastStamp = -1; private lastSound = -1; private asked = 0; private count = 0; private full = 0;
  /** Packets that did not come: when it was noticed, or asked for them last, and how often. */
  private readonly missing = new Map<number, { at: number; asked: number }>(); private timer: ReturnType<typeof setInterval> | null = null;

  constructor(readonly me: string, id: string, viewer: string, before: Shown | null) {
    this.server = new VoiceServer(me, String(BigInt(id) - 1n)); this.wrong = before?.wrong ?? [];
    this.viewer = this.server.person(viewer); this.film = 0xfffffff0 - Number(BigInt(id) % 1000n) * 4; this.again = this.film + 2;
    this.server.allotted = [{ type: "video", rid: "50", quality: 50, ssrc: 77, rtx_ssrc: 78, active: false }, { type: "video", rid: "100", quality: 100, ssrc: this.film, rtx_ssrc: this.again, active: false }];
    this.server.filmed = (head, body) => this.part(head, body); this.server.reported = (b) => this.clock(b);
    this.server.events = (what) => { if (what === "badPacket" || what === "deaf") this.bad(what); };
    this.server.heard = (opus, _p, _seq, stamp) => {
      if (opus.length === 3 && opus[0] === 0xf8) { this.silences++; return; }
      if (!(opus[0]! & 4)) this.bad("sound that is not stereo");
      if (this.lastSound >= 0) { const by = (stamp - this.lastSound) | 0; if (by < 960) this.bad(`sound ${by} on`); if (by !== 960) this.jumps++; }
      this.lastSound = stamp; this.sounds++;
      if (process.env.DC_SHOWN) appendFileSync(`${process.env.DC_SHOWN}.opus`, Buffer.concat([u32(stamp), u16(opus.length), opus]));
    };
  }
  private bad(what: string): void { if (this.wrong.length < 50) this.wrong.push(what); }

  async start(session: string, token: string, told: () => void): Promise<void> {
    const s = this.server; s.session = session; s.token = token;
    await s.listen(); await s.change([], [this.viewer], "away");
    const pack = s.next((op) => op === 26); const selected = s.next((op) => op === 1); const shows = s.next((op) => op === 12); const speaks = s.next((op) => op === 5);
    told();
    const { codecs } = await selected; const mine = s.began?.streams?.[0];
    if (!s.began.video || mine?.type !== "screen" || mine.rid !== "100" || mine.quality !== 100) this.bad("op 0: " + JSON.stringify(s.began));
    if (codecs.length !== 2 || codecs.some((c: any) => !c.encode) || codecs[1].payload_type !== 103 || codecs[1].rtx_payload_type !== 104) this.bad("op 1: " + JSON.stringify(codecs));
    const d = await shows; const one = d.streams[0];
    if (d.audio_ssrc !== s.ssrc || d.video_ssrc !== this.film || d.rtx_ssrc !== this.again || d.streams.length !== 1 || one.ssrc !== this.film || one.rtx_ssrc !== this.again || one.type !== "screen" || !one.active) this.bad("op 12: " + JSON.stringify(d));
    if ((await speaks).speaking !== 2) this.bad("op 5");
    await pack; await s.change([], [], "comes");
    this.timer = setInterval(() => this.step(), 10);
  }
  /** `early`: pictures came before we had the key that they are encrypted with, as can be when we have just come. */
  private over = false; private early = false;
  stop(code = 4014): void { if (this.over) return; this.over = true; if (this.timer) clearInterval(this.timer); this.server.ws?.close(code, "Disconnected."); setTimeout(() => this.server.udp.close(), 300); }

  private part(head: Buffer, body: Buffer): void {
    const kind = head[1]! & 127; const ssrc = head.readUInt32BE(8); const again = kind === 104;
    if (head[0] !== 0x90 || head.readUInt16BE(12) !== 0xbede || head.readUInt16BE(14) !== 4 || (kind !== 103 && !again) || ssrc !== (again ? this.again : this.film)) { this.bad("a head: " + head.toString("hex")); return; }
    const order = body.readUInt16BE(1); if (body[0] !== 0x51 || body[3] !== 0x62 || body[7] !== 0x70 || body[8] !== 1 || body.toString("latin1", 10, 13) !== "100" || body[9] !== (again ? 0xc2 : 0xb2)) this.bad("extensions: " + body.toString("hex", 0, 16));
    if (this.order >= 0 && order !== ((this.order + 1) & 0xffff)) { const by = (order - this.order) & 0xffff; if (by > 100) this.bad(`packet ${by} on`); }          // UDP may lose some on a busy computer
    this.order = order; body = body.subarray(16);
    if (body.length > 1102) this.bad(`a part of ${body.length}`);
    if (Math.random() * 100 < this.loses) { this.lost++; return; }
    let seq = head.readUInt16BE(2); if (again) { this.repeats++; seq = body.readUInt16BE(0); body = body.subarray(2); }
    if (this.newest < 0) { this.newest = seq; this.next = seq; }
    seq = this.newest + (((seq - this.newest) << 16) >> 16);
    if (seq < this.next || this.parts.has(seq)) { if (again) this.missing.delete(seq); return; }
    for (let i = this.newest + 1; i < seq; i++) this.missing.set(i, { at: 0, asked: 0 });
    this.newest = Math.max(seq, this.newest); this.missing.delete(seq);
    this.parts.set(seq, { body: Buffer.from(body), stamp: head.readUInt32BE(4), end: head[1]! > 127, at: performance.now() });
    this.take();
  }
  /** Whole pictures, in order. */
  private take(): void {
    for (;;) {
      let end = this.next; while (this.parts.has(end) && !this.parts.get(end)!.end) end++;
      if (!this.parts.has(end)) return;
      const list = []; for (let i = this.next; i <= end; i++) { list.push(this.parts.get(i)!); this.parts.delete(i); }
      this.next = end + 1;
      if (list.some((p) => p.stamp !== list[0]!.stamp)) { this.bad("a picture of two times"); continue; }
      if (list.length > 20) this.spreads.push(list[list.length - 1]!.at - list[0]!.at);
      const out: Buffer[] = []; let open: Buffer[] | null = null;
      for (const { body } of list) {
        const kind = body[0]! & 31;
        if (kind === 24) { for (let at = 1; at < body.length;) { const n = body.readUInt16BE(at); out.push(body.subarray(at + 2, at + 2 + n)); at += 2 + n; } }
        else if (kind === 28) { if (body[1]! & 0x80) open = [u8((body[0]! & 0xe0) | (body[1]! & 31))]; if (!open) { this.bad("a piece without its beginning"); continue; } open.push(body.subarray(2)); if (body[1]! & 0x40) { out.push(Buffer.concat(open)); open = null; } }
        else out.push(body);
      }
      let whole = joined(out);
      if (this.server.version) { try { whole = Buffer.from(this.viewer.dave.decrypt(this.me, davey.MediaType.VIDEO, whole)); } catch (e) { if (!this.begun) this.early = true; else this.bad(`picture ${this.pictures} cannot be decrypted: ${e}`); continue; } }
      const kinds = nals(whole).map((n) => n[0]! & 31); const key = kinds.includes(5);
      if (!this.begun && !key) { if (!this.early) this.bad("it begins without a key picture"); else if (!this.asked) this.ask(false); continue; }
      if (key && (kinds[0] !== 7 || kinds[1] !== 8)) this.bad("a key picture without its settings: " + kinds);
      this.begun = true; this.pictures++; this.all.push(whole);
      if (process.env.DC_SHOWN) appendFileSync(`${process.env.DC_SHOWN}.h264`, whole);
      if (key) { this.keys++; if (this.asked) { this.waited.push(Date.now() - this.asked); this.asked = 0; } }
      const { stamp } = list[0]!; if (this.lastStamp >= 0 && ((stamp - this.lastStamp) | 0) <= 0) this.bad("time goes back"); this.lastStamp = stamp;
    }
  }
  private step(): void {
    const now = performance.now(); const ask: number[] = [];
    for (const [seq, m] of this.missing) if (now - m.at > 60) { ask.push(seq); m.at = now; m.asked++; }
    while (ask.length > 0) {
      const first = ask.shift()!; let more = 0; while (ask.length > 0 && ask[0]! - first <= 16) more |= 1 << (ask.shift()! - first - 1);
      this.send(Buffer.concat([u8(0x81), u8(205), u16(3), u32(1), u32(this.film), u16(first & 0xffff), u16(more)]));
    }
  }
  private send(b: Buffer): void { this.server.send(this.server.packed(b.subarray(0, 8), b.subarray(8))); }
  /** Somebody wants a key picture: PLI, or FIR. */
  ask(full: boolean): void { this.asked = Date.now(); this.send(full ? Buffer.concat([u8(0x84), u8(206), u16(4), u32(1), u32(0), u32(this.film), u8(++this.full), Buffer.alloc(3)]) : Buffer.concat([u8(0x81), u8(206), u16(2), u32(1), u32(this.film)])); }

  /** What it says of its clocks: they must be of now, and pictures and sound close behind. */
  private clock(b: Buffer): void {
    const ssrc = b.readUInt32BE(4); const film = ssrc === this.film;
    if (b[0] !== 0x80 || b[1] !== 200 || b.length !== 28 || (!film && ssrc !== this.server.ssrc)) { this.bad("a report: " + b.toString("hex")); return; }
    this.reports++;
    const off = (b.readUInt32BE(8) - 2208988800) * 1000 + b.readUInt32BE(12) / 4294967.296 - Date.now(); if (Math.abs(off) > 2000) this.bad(`its clock is ${off} ms off`);
    const stamp = b.readUInt32BE(16); const last = film ? this.lastStamp : this.lastSound; if (last < 0) return;
    this.behind[film ? "film" : "sound"].push(((stamp - last) | 0) / (film ? 90 : 48));
  }
  /** Everything that came, decoded: how many pictures that gives, or what is wrong with them. */
  private async decoded(): Promise<string> {
    const many = this.all.length; const run = spawn("ffmpeg", ["-v", "error", "-xerror", "-f", "h264", "-i", "-", "-fps_mode", "passthrough", "-f", "framemd5", "-"]); let stdout = "", stderr = "";
    run.stdout.on("data", (b) => { stdout += b; }); run.stderr.on("data", (b) => { stderr += b; }); run.stdin.on("error", () => {}); run.stdin.end(Buffer.concat(this.all)); await new Promise((done) => run.on("close", done));
    const lines = stdout.split("\n").filter((l) => l && !l.startsWith("#")); this.count = lines.length;
    if (stderr.trim()) this.bad("ffmpeg: " + stderr.trim().split("\n")[0]); if (lines.length !== many) this.bad(`${many} pictures, ${lines.length} decoded`);
    return `pictures ${many}, decoded ${this.count}, different ${new Set(lines.map((l) => l.split(",").pop())).size}`;
  }
  /** `decode`: with what ffmpeg makes of all pictures until now. */
  async tell(decode: boolean): Promise<string> {
    const mid = (l: number[]) => l.length ? Math.round([...l].sort((a, b) => a - b)[l.length >> 1]!) : -1;
    const decoded = decode ? await this.decoded() : `pictures ${this.pictures}`;
    return `keys ${this.keys}, lost ${this.lost}, repeats ${this.repeats}, sounds ${this.sounds}, jumps ${this.jumps}, silences ${this.silences}, reports ${this.reports}, ${decoded}, spread ${mid(this.spreads)}, keywait ${Math.max(-1, ...this.waited)}, filmbehind ${mid(this.behind.film)}, soundbehind ${mid(this.behind.sound)}, missing ${[...this.missing.values()].filter((m) => m.asked > 4).length}, bytes ${this.all.reduce((n, b) => n + b.length, 0)}, wrong ${this.wrong.length} ${this.wrong[0] ?? ""}`;
  }
}
