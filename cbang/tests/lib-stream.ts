// A stream that somebody shows in a call: a voice server of its own (lib-voice.ts) on which they send
// the pictures of a clip, again and again, over a network that can lose and delay packets.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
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
