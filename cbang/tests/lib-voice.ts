// A voice server of Discord's with other people in it, for tests and for the demo. It speaks as
// the real one does: a WebSocket (wss://...discord.media/?v=8) and packets over UDP, and it lets
// people come and go, with the group they agree on their secrets in (../changeable/discord/dave.cbang).
// The others are `davey`; only one client can be connected. (lib-room.ts puts several of these together, one for each client.)
import { createSocket, type RemoteInfo } from "node:dgram";
import { randomBytes } from "node:crypto";
import { adding, davey, removing, sender, u16, u32, u8, vec } from "./lib-dave";

// ---- the cipher between a client and the server: XChaCha20-Poly1305

const turn = (v: number, n: number) => (v << n) | (v >>> (32 - n));
function rounds(s: Uint32Array): Uint32Array {
  const x = new Uint32Array(s);
  const q = (a: number, b: number, c: number, d: number) => {
    x[a]! += x[b]!; x[d] = turn(x[d]! ^ x[a]!, 16); x[c]! += x[d]!; x[b] = turn(x[b]! ^ x[c]!, 12);
    x[a]! += x[b]!; x[d] = turn(x[d]! ^ x[a]!, 8); x[c]! += x[d]!; x[b] = turn(x[b]! ^ x[c]!, 7);
  };
  for (let i = 0; i < 10; i++) { q(0, 4, 8, 12); q(1, 5, 9, 13); q(2, 6, 10, 14); q(3, 7, 11, 15); q(0, 5, 10, 15); q(1, 6, 11, 12); q(2, 7, 8, 13); q(3, 4, 9, 14); }
  return x;
}
const words = (b: Buffer) => { const w = new Uint32Array(b.length / 4); for (let i = 0; i < w.length; i++) w[i] = b.readUInt32LE(i * 4); return w; };
const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
function chacha(key: Uint32Array, nonce: number[], count: number, data: Buffer): Buffer {
  const out = Buffer.from(data);
  for (let at = 0; at < out.length; at += 64) {
    const s = new Uint32Array([...SIGMA, ...key, count++, ...nonce]); const x = rounds(s); const pad = Buffer.alloc(64);
    for (let i = 0; i < 16; i++) pad.writeUInt32LE((x[i]! + s[i]!) >>> 0, i * 4);
    for (let i = 0; i < 64 && at + i < out.length; i++) out[at + i]! ^= pad[i]!;
  }
  return out;
}
/** Poly1305, in 13 bits at a time: the products of ten of them still fit a double exactly. */
function poly(key: Buffer, data: Buffer): Buffer {
  const split = (b: Buffer, at: number, n: number, out: Float64Array) => {
    let bits = 0, some = 0, j = 0; out.fill(0);
    for (let i = 0; i < 17; i++) { some |= (i < n ? b[at + i]! : i === n ? 1 : 0) << bits; bits += 8; while (bits >= 13) { out[j++] = some & 8191; some >>>= 13; bits -= 13; } }
    out[j] = some;
  };
  const clamped = Buffer.from(key.subarray(0, 16)); for (const i of [3, 7, 11, 15]) clamped[i]! &= 15; for (const i of [4, 8, 12]) clamped[i]! &= 252;
  const r = new Float64Array(11), m = new Float64Array(11), h = new Float64Array(10), sum = new Float64Array(10);
  split(clamped, 0, 16, r); r[9]! -= 2048;                       // the 1 that split puts after them, which is only for what is hashed
  for (let at = 0; at < data.length; at += 16) {
    split(data, at, Math.min(16, data.length - at), m);
    for (let i = 0; i < 10; i++) h[i]! += m[i]!;
    let over = 0;
    for (let i = 0; i < 10; i++) {
      let v = over; for (let j = 0; j < 10; j++) v += h[j]! * (j <= i ? r[i - j]! : 5 * r[i + 10 - j]!);
      over = Math.floor(v / 8192); sum[i] = v - over * 8192;
    }
    sum[0]! += over * 5; over = Math.floor(sum[0]! / 8192); sum[0]! -= over * 8192; sum[1]! += over;
    h.set(sum);
  }
  let whole = 0n; for (let i = 9; i >= 0; i--) whole = whole * 8192n + BigInt(h[i]!);
  let pad = 0n; for (let i = 31; i >= 16; i--) pad = (pad << 8n) | BigInt(key[i]!);
  let t = (whole % ((1n << 130n) - 5n) + pad) & ((1n << 128n) - 1n); const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) { out[i] = Number(t & 255n); t >>= 8n; }
  return out;
}
function cipher(key: Buffer, count: Buffer) {
  const x = rounds(new Uint32Array([...SIGMA, ...words(key), count.readUInt32LE(0), 0, 0, 0]));
  const sub = new Uint32Array([...x.subarray(0, 4), ...x.subarray(12, 16)]);
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((16 - (b.length % 16)) % 16)]);
  const tag = (extra: Buffer, text: Buffer) => { const sizes = Buffer.alloc(16); sizes.writeUInt32LE(extra.length, 0); sizes.writeUInt32LE(text.length, 8); return poly(chacha(sub, [0, 0, 0], 0, Buffer.alloc(32)), Buffer.concat([pad(extra), pad(text), sizes])); };
  return {
    seal: (extra: Buffer, text: Buffer) => { const c = chacha(sub, [0, 0, 0], 1, text); return Buffer.concat([c, tag(extra, c)]); },
    /** `trusted`: the tag is not looked at, which takes most of the time. */
    open: (extra: Buffer, text: Buffer, trusted = false) => { const c = text.subarray(0, -16); return trusted || tag(extra, c).equals(text.subarray(-16)) ? chacha(sub, [0, 0, 0], 1, c) : null; },
  };
}

/** Where a commit that is followed by a welcome ends. */
export function commitSize(b: Buffer): number {
  let at = 4;
  const skip = () => { const kind = b[at]! >> 6; const n = kind === 0 ? b[at]! & 63 : kind === 1 ? b.readUInt16BE(at) & 0x3fff : b.readUInt32BE(at) & 0x3fffffff; at += [1, 2, 4][kind]! + n; };
  skip(); at += 13; skip(); at += 1; skip();                       // group, epoch and sender, extra, what it is, proposals
  if (b[at++] === 1) {                                              // the path: a leaf, then the parents above it
    skip(); skip(); at += 2; skip(); for (let i = 0; i < 5; i++) skip();
    const source = b[at++]!; if (source === 1) at += 16; else if (source === 3) skip();
    skip(); skip(); skip();
  }
  skip(); skip(); skip();                                           // signature, confirmation, membership
  return at;
}

// ---- the server

export type Person = { id: string; ssrc: number; dave: any; pack: Buffer; seq: number; stamp: number; count: number };
export const SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);

export class VoiceServer {
  readonly udp = createSocket("udp4");
  port = 0;
  version = 1;
  epoch = 0n;
  people: Person[] = [];
  /** The client. `inside`: it is in the group and can understand the others. */
  ws: any = null; ssrc = 0; key = Buffer.alloc(32); back: RemoteInfo | null = null; inside = false; leaf = 0; pack = Buffer.alloc(0);
  session = ""; token = ""; beatMs = Number(process.env.DC_TEST_BEAT_MS ?? 1000); deaf = false; refuse = false;
  /** Every message since the last connection that was not a resumption, to send again what was missed. */
  private sent: Array<{ seq: number; data: string | Buffer }> = []; private seq = 0; private count = 0; private transition = 1; nextSsrc = 1000; private turned = 0;
  private waiting: Array<{ match: (op: number, d: any) => boolean; done: (d: any) => void }> = [];
  heard: (opus: Buffer, person: Person | null, seq: number, stamp: number) => void = () => {};
  events: (what: string, detail?: any) => void = () => {};
  /** A report of the client's on what arrived (RTCP). */
  reported: (b: Buffer) => void = () => {};
  speaking = 0;
  /** Who else is there, if not only `people`; what the client says; and its packets, which are then only passed on: the readable head and the rest. */
  others: () => Array<{ id: string; ssrc: number }> = () => this.people;
  said: (op: number, d: any) => void = () => {};
  passed: ((head: Buffer, body: Buffer) => void) | null = null;
  /** Where it may send pictures of its own, what it began with, and a packet with a part of one: head and body. */
  allotted: any[] = []; began: any = null; private films = 0; filmed: ((head: Buffer, body: Buffer) => void) | null = null;
  random: (n: number) => number = (n) => Math.floor(Math.random() * n);

  constructor(readonly me: string, readonly channel: string) {
    this.udp.on("message", (packet, from) => this.packet(packet, from));
    this.udp.on("error", (e: Error & { code?: string }) => { if (e.code !== "ECONNREFUSED") throw e; });       // somebody has hung up
  }
  async listen(): Promise<void> { await new Promise<void>((done) => this.udp.bind(0, "127.0.0.1", done)); this.udp.setRecvBufferSize(4 << 20); this.port = this.udp.address().port; }

  // -- the WebSocket

  open(ws: any): void { this.ws = ws; ws.send(JSON.stringify({ op: 8, d: { v: 8, heartbeat_interval: this.beatMs } })); }
  close(ws: any): void { if (this.ws === ws) this.ws = null; }
  say(op: number, d: unknown): void { const data = JSON.stringify({ op, d, seq: ++this.seq }); this.sent.push({ seq: this.seq, data }); this.ws?.send(data); }
  bytes(op: number, ...parts: Buffer[]): void { const data = Buffer.concat([u16(++this.seq), u8(op), ...parts]); this.sent.push({ seq: this.seq, data }); this.ws?.send(data); }
  next(match: (op: number, d: any) => boolean): Promise<any> {
    const from = new Error("the client did not answer within 25 s");
    return new Promise((done, fail) => { const late = setTimeout(() => fail(from), 25000); this.waiting.push({ match, done: (d) => { clearTimeout(late); done(d); } }); });
  }
  private arrived(op: number, d: any): void { const at = this.waiting.findIndex((w) => w.match(op, d)); if (at >= 0) this.waiting.splice(at, 1)[0]!.done(d); }

  message(ws: any, data: string | Buffer): void {
    if (typeof data !== "string") { const b = Buffer.from(data); this.binary(b[0]!, b.subarray(1)); this.arrived(b[0]!, b.subarray(1)); return; }
    const { op, d } = JSON.parse(data);
    if (op === 3) { if (!this.deaf) ws.send(JSON.stringify({ op: 6, d: { t: d.t } })); }
    else if (op === 0) this.identify(ws, d);
    else if (op === 7) {
      if (this.refuse || d.session_id !== this.session || d.token !== this.token) { this.refuse = false; ws.close(4006, "Session is no longer valid."); return; }
      for (const m of this.sent) if (m.seq > d.seq_ack) ws.send(m.data);
      ws.send(JSON.stringify({ op: 9, d: null }));
      this.events("resumed");
    } else if (op === 1) {
      if (d.data.mode !== "aead_xchacha20_poly1305_rtpsize" || d.data.port !== this.back?.port || d.data.address !== "127.0.0.1") throw new Error("a wrong selection: " + data);
      this.key = randomBytes(32);
      this.say(4, { audio_codec: "opus", mode: d.data.mode, secret_key: [...this.key], media_session_id: "m", dave_protocol_version: this.version });
      this.say(11, { user_ids: [this.me, ...this.others().map((p) => p.id)] });
      for (const p of this.others()) this.say(5, { speaking: 0, delay: 0, ssrc: p.ssrc, user_id: p.id });
      if (this.version) this.bytes(25, sender);
      this.events("selected");
    } else if (op === 5) { if (d.ssrc !== this.ssrc) throw new Error("another's ssrc"); this.speaking = d.speaking; }
    this.arrived(op, d); this.said(op, d);
  }
  private binary(op: number, b: Buffer): void { if (op === 26) this.pack = Buffer.from(b); }
  private identify(ws: any, d: any): void {
    if (d.session_id !== this.session || d.token !== this.token || d.user_id !== this.me || d.max_dave_protocol_version !== 1) { ws.close(4004, "Authentication failed."); return; }
    this.began = d; this.sent = []; this.seq = 0; this.ssrc = 500 + (this.nextSsrc++); this.back = null; this.inside = false;
    this.say(2, { ssrc: this.ssrc, ip: "127.0.0.1", port: this.port, modes: ["aead_aes256_gcm_rtpsize", "aead_xchacha20_poly1305_rtpsize"], streams: this.allotted });
  }

  // -- packets

  private packet(b: Buffer, from: RemoteInfo): void {
    if (b.length === 74 && b.readUInt16BE(0) === 1) {
      const answer = Buffer.alloc(74); answer.writeUInt16BE(2, 0); answer.writeUInt16BE(70, 2); b.copy(answer, 4, 4, 8);
      answer.write(from.address, 8); answer.writeUInt16BE(from.port, 72); this.back = from; this.udp.send(answer, from.port, from.address); return;
    }
    if (b.length === 8) { this.events("kept"); return; }
    if (!this.back || from.port !== this.back.port) return;
    if (this.passed) {
      const head = b[1]! >= 200 && b[1]! <= 207 ? 8 : b[0]! & 16 ? 16 : 12; const body = cipher(this.key, b.subarray(-4)).open(b.subarray(0, head), b.subarray(head, -4), this.films++ % 8 !== 0);
      if (body) this.passed(Buffer.from(b.subarray(0, head)), body); else this.events("badPacket"); return;
    }
    if (b[1]! >= 200 && b[1]! <= 207) { const text = cipher(this.key, b.subarray(-4)).open(b.subarray(0, 8), b.subarray(8, -4)); if (text) this.reported(Buffer.concat([b.subarray(0, 8), text])); else this.events("badPacket"); return; }
    if (this.filmed && (b[1]! & 127) !== 120) { const body = cipher(this.key, b.subarray(-4)).open(b.subarray(0, 16), b.subarray(16, -4), this.films++ % 8 !== 0); if (body) this.filmed(b.subarray(0, 16), body); else this.events("badPacket"); return; }
    const body = cipher(this.key, b.subarray(-4)).open(b.subarray(0, 12), b.subarray(12, -4));
    if (!body || b.readUInt32BE(8) !== this.ssrc || b[1] !== 120) { this.events("badPacket"); return; }
    const seq = b.readUInt16BE(2); const stamp = b.readUInt32BE(4);
    if (!this.version && body.subarray(-2).equals(Buffer.from([0xfa, 0xfa])) && Date.now() - this.turned < 200) return;     // sent before it heard of the change
    if (body.equals(SILENCE) || !this.version) { this.heard(body, null, seq, stamp); return; }
    for (const p of this.people) {
      if (!p.dave.ready) continue;
      try { this.heard(p.dave.decrypt(this.me, davey.MediaType.AUDIO, body), p, seq, stamp); } catch (e) { this.events("deaf", { person: p, error: String(e) }); }
    }
  }
  /** One frame of Opus from `p`; `trim` adds what a packet may have besides: extensions and padding. */
  wrap(p: Person, opus: Buffer, trim = 0): Buffer {
    let body = this.version && !opus.equals(SILENCE) ? Buffer.from(p.dave.encryptOpus(opus)) : Buffer.from(opus);
    p.seq = (p.seq + 1) & 0xffff; p.stamp = (p.stamp + 960) >>> 0;
    let head = Buffer.concat([u8(0x80), u8(120), u16(p.seq), u32(p.stamp), u32(p.ssrc)]);
    if (trim & 1) { head[0]! |= 16; head = Buffer.concat([head, u16(0xbede), u16(2)]); body = Buffer.concat([randomBytes(8), body]); }
    if (trim & 2) { head[0]! |= 32; body = Buffer.concat([body, Buffer.from([0, 0, 0, 4])]); }
    if ((trim & 4) && this.version) body = Buffer.concat([body, Buffer.from([7, 7, 7])]);
    return this.packed(head, body);
  }
  packed(head: Buffer, body: Buffer): Buffer {
    const count = Buffer.alloc(4); count.writeUInt32LE(this.count++);
    return Buffer.concat([head, cipher(this.key, count).seal(head, body), count]);
  }
  send(packet: Buffer): void { if (this.back) this.udp.send(packet, this.back.port, this.back.address); }

  // -- who is there

  person(id: string): Person {
    const p: Person = { id, ssrc: this.nextSsrc++, dave: new davey.DAVESession(1, id, this.channel), pack: Buffer.alloc(0), seq: 65000, stamp: 0xffff0000, count: 0 };
    p.dave.setExternalSender(sender); p.pack = p.dave.getSerializedKeyPackage();
    return p;
  }

  /** People leave and come, and all who stay agree on new secrets. `bend` changes the commit or welcome
   *  that the client gets. Gives whether the client said that it could not follow. */
  async change(goes: Person[], comes: Person[], me: "stays" | "comes" | "away", bend?: (b: Buffer) => Buffer): Promise<boolean> {
    if (me !== "away") { for (const p of comes) { this.say(11, { user_ids: [p.id] }); this.say(5, { speaking: 0, delay: 0, ssrc: p.ssrc, user_id: p.id }); } for (const p of goes) this.say(13, { user_id: p.id }); }
    const stay = this.people.filter((p) => !goes.includes(p));
    if (!this.version) { this.people = [...stay, ...comes]; return false; }
    const first = stay.length === 0 && me !== "stays";
    const members = first ? [] : stay;
    const props: Array<{ message: Buffer; of?: Person | "me" }> = this.epoch === 0n ? [] : goes.map((p) => removing(this.epoch, p.dave.ownLeafIndex, this.channel));
    for (const p of comes) props.push({ ...adding(this.epoch, p.pack, this.channel), of: p });
    if (me === "comes") props.push({ ...adding(this.epoch, this.pack, this.channel), of: "me" });
    this.people = [...stay, ...comes];
    if (props.length === 0 || (first && props.length < 2)) return false;
    const made: Array<{ by: Person | "me"; commit: Buffer; welcome: Buffer }> = [];
    if (me === "stays" || (first && me === "comes")) {
      const answer = this.next((op) => op === 28);
      this.bytes(27, u8(0), vec(...props.filter((x) => x.of !== "me").map((x) => x.message)));
      const b: Buffer = await answer; const n = commitSize(b);
      made.push({ by: "me", commit: Buffer.from(b.subarray(0, n)), welcome: Buffer.from(b.subarray(n)) });
    }
    for (const p of first ? comes : members) {
      const r = p.dave.processProposals(0, vec(...props.filter((x) => x.of !== p).map((x) => x.message)));
      made.push({ by: p, commit: r.commit, welcome: r.welcome ?? Buffer.alloc(0) });
    }
    const won = made[this.random(made.length)]!;
    const id = first ? 0 : this.transition++;
    const joins = me === "comes" && won.by !== "me"; let lost = false;
    if (me !== "away") {
      const ready = id ? this.next((op, d) => { if (op === 31) lost = true; return (op === 23 || op === 31) && d.transition_id === id; }) : null;
      this.bytes(joins ? 30 : 29, u16(id), (bend ?? ((b) => b))(joins ? won.welcome : won.commit));
      if (ready) await ready;
    }
    for (const p of first ? (won.by === "me" ? [] : [won.by as Person]) : members) p.dave.processCommit(won.commit);
    for (const p of comes) if (p !== won.by) p.dave.processWelcome(won.welcome);
    this.epoch += 1n;
    if (me !== "away") { if (id) this.say(22, { transition_id: id }); else if (this.ws) await this.taken(); }
    if (me === "comes") this.leaf = this.places();
    this.inside = me !== "away" && !lost;
    return lost;
  }
  /** Until the client has worked through all that was said to it. */
  taken(): Promise<void> { this.say(3, null); const now = this.seq; return this.next((op, d) => op === 3 && d.seq_ack >= now); }
  /** Our client's leaf: the one that nobody else has. */
  private places(): number { const taken = new Set(this.people.map((p) => p.dave.ownLeafIndex)); let i = 0; while (taken.has(i)) i++; return i; }
  /** Takes the client out of the group, as it left or lost its way. */
  async drop(): Promise<void> {
    this.inside = false;
    if (!this.version || this.people.length === 0 || this.epoch === 0n) return;
    const list = vec(removing(this.epoch, this.leaf, this.channel).message);
    const made = this.people.map((p) => ({ p, r: p.dave.processProposals(0, list) }));
    for (const p of this.people) p.dave.processCommit(made[0]!.r.commit);
    this.epoch += 1n;
  }
  /** Everyone begins anew, encrypted or not. */
  async turnTo(version: number): Promise<void> {
    const id = this.transition++;
    if (version === 0) {
      const ready = this.next((op, d) => op === 23 && d.transition_id === id);
      this.say(21, { transition_id: id, protocol_version: 0 });
      await ready;
      this.version = 0; this.turned = Date.now();
      this.say(22, { transition_id: id });
      this.epoch = 0n;
      return;
    }
    const pack = this.next((op) => op === 26);
    this.bytes(25, sender);
    this.say(24, { epoch: 1, protocol_version: 1, transition_id: id });
    await pack;
    const all = this.people;
    for (const p of all) { p.dave = new davey.DAVESession(1, p.id, this.channel); p.dave.setExternalSender(sender); p.pack = p.dave.getSerializedKeyPackage(); }
    this.people = []; this.epoch = 0n; this.version = 1;
    await this.change([], all, "comes");
  }
}
