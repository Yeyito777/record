// A call, or a stream, of several real clients: what each says is passed on to the others, and nobody but they
// (and perhaps a guest, who is `davey`) knows the secrets that they agree on. Each client has a VoiceServer of its own.
import { randomBytes } from "node:crypto";
import { adding, davey, removing, sender, u16, u32, u8, vec } from "./lib-dave";
import { VoiceServer, commitSize } from "./lib-voice";

export type Member = {
  id: string; ssrc: number; pack: Buffer; inside: boolean; left: boolean;
  /** One of these: a client's line, or the guest's own end. */
  leg: VoiceServer | null; dave: any; gone: Promise<null>; leave: () => void;
  /** As what their pictures go, and whether they want those of others. */
  film: any; wants: boolean; seq: number; stamp: number;
};
let rooms = 0;

export class Room {
  members: Member[] = []; epoch = 0n; wrong: string[] = [];
  /** In percent: packets that are lost on the way to somebody. How many went to all, and were lost. */
  loses = 0; passed = 0; lost = 0;
  /** Whose commits counted; how many frames of whom the guest could decrypt. */
  won: string[] = []; opened = new Map<string, number>(); refused = 0;
  private leaves: Array<Member | null> = []; private transition = 1; private number = ++rooms; private legs = 0; private work: Promise<unknown> = Promise.resolve();

  /** `channel`: what the group is for; `owner`: who shows it, if it is a stream. */
  constructor(readonly channel: string, readonly owner: string | null = null) {}

  private member(id: string, leg: VoiceServer | null): Member {
    let leave = () => {}; const gone = new Promise<null>((done) => { leave = () => done(null); });
    const m: Member = { id, ssrc: 0, pack: Buffer.alloc(0), inside: false, left: false, leg, dave: null, gone, leave, film: null, wants: false, seq: 100, stamp: 5000 };
    this.members.push(m); return m;
  }
  private others(m: Member): Member[] { return this.members.filter((x) => x !== m && !x.left && x.ssrc); }
  private all(op: number, d: unknown, but: Member | null = null): void { for (const m of this.members) if (m !== but && !m.left && m.leg?.back) m.leg.say(op, d); }

  /** A client comes; `tell` says to it where we are. */
  async enter(id: string, session: string, tell: (token: string) => void): Promise<Member> {
    const leg = new VoiceServer(id, this.channel); const m = this.member(id, leg); const token = randomBytes(8).toString("hex");
    leg.nextSsrc = this.number * 100000 + ++this.legs * 1000; leg.session = session; leg.token = token;
    const film = 0x70000000 + leg.nextSsrc; if (this.owner === id) leg.allotted = [{ type: "video", rid: "100", quality: 100, ssrc: film, rtx_ssrc: film + 1, active: false }];
    leg.others = () => { m.ssrc = leg.ssrc; return this.others(m); };
    leg.events = (what) => { if (what === "badPacket") this.wrong.push("a packet of " + id); };
    leg.said = (op, d) => this.said(m, op, d); leg.passed = (head, body) => this.pass(m, head, body);
    await leg.listen();
    const pack = leg.next((op) => op === 26), selected = leg.next((op) => op === 1); for (const p of [pack, selected]) p.catch(() => {});
    tell(token);
    if (await Promise.race([Promise.all([pack, selected]), m.gone]) === null) return m;
    m.pack = Buffer.from(await pack);
    this.all(11, { user_ids: [id] }, m); this.all(5, { speaking: 0, delay: 0, ssrc: m.ssrc, user_id: id }, m);
    for (const x of this.others(m)) if (x.film) leg.say(12, { ...x.film, user_id: x.id });
    this.then(() => this.change([], [m]));
    return m;
  }
  guest(id: string): Member {
    const m = this.member(id, null); m.ssrc = this.number * 100000 + 99000 + ++this.legs;
    m.dave = new davey.DAVESession(1, id, this.channel); m.dave.setExternalSender(sender); m.pack = m.dave.getSerializedKeyPackage();
    this.all(11, { user_ids: [id] }); this.all(5, { speaking: 0, delay: 0, ssrc: m.ssrc, user_id: id });
    this.then(() => this.change([], [m])); return m;
  }
  leave(m: Member, code = 4014): void {
    if (m.left) return; m.left = true; m.leave();
    if (m.leg) { const { leg } = m; leg.ws?.close(code, "Disconnected."); setTimeout(() => leg.udp.close(), 300); }
    this.members = this.members.filter((x) => x !== m); this.all(13, { user_id: m.id });
    this.then(() => this.change([m], []));
  }
  close(): void { for (const m of [...this.members]) this.leave(m); }
  private then(what: () => Promise<void>): void { this.work = this.work.then(what).catch((e) => { this.wrong.push(String(e)); }); }
  /** Until all that was begun is done. */
  settled(): Promise<unknown> { return this.work; }

  private said(m: Member, op: number, d: any): void {
    if (op === 5) this.all(5, { speaking: d.speaking, delay: 0, ssrc: m.ssrc, user_id: m.id }, m);
    else if (op === 12 && d.video_ssrc) { if (m.id !== this.owner || d.audio_ssrc !== m.ssrc) this.wrong.push(`op 12 of ${m.id}`); m.film = d; this.all(12, { ...d, user_id: m.id }, m); }
    else if (op === 15) { const film = this.members.find((x) => x.film)?.film.video_ssrc; m.wants = d[String(film)] === 100; if (!m.wants) this.wrong.push("op 15: " + JSON.stringify(d)); }
  }

  /** The group changes: all who are in it, or are to found it, get the proposals and answer with a commit each. One counts. */
  private async change(goes: Member[], comes: Member[]): Promise<void> {
    const stay = this.members.filter((m) => m.inside); const first = stay.length === 0;
    if (first) { this.epoch = 0n; this.leaves = []; comes = this.members.filter((m) => m.pack.length); if (comes.length < 2) return; } else comes = comes.filter((m) => !m.left);
    const props: Array<{ message: Buffer; of: Member | null }> = [];
    if (!first) for (const m of goes) { const at = this.leaves.indexOf(m); if (at >= 0) props.push({ ...removing(this.epoch, at, this.channel), of: null }); }
    for (const m of comes) props.push({ ...adding(this.epoch, m.pack, this.channel), of: m });
    if (props.length === 0) return;
    const made = (await Promise.all((first ? comes : stay).map(async (m) => {
      const list = vec(...props.filter((x) => x.of !== m).map((x) => x.message));
      if (!m.leg) { const r = m.dave.processProposals(0, list); return { by: m, commit: r.commit as Buffer, welcome: (r.welcome ?? Buffer.alloc(0)) as Buffer }; }
      const answer = m.leg.next((op) => op === 28); answer.catch(() => {}); m.leg.bytes(27, u8(0), list);
      const b: Buffer | null = await Promise.race([answer, m.gone]); if (!b) return null;
      const n = commitSize(b); return { by: m, commit: Buffer.from(b.subarray(0, n)), welcome: Buffer.from(b.subarray(n)) };
    }))).filter((x) => x !== null);
    if (made.length === 0) return;
    // each of them wins in turn
    const best = made.sort((a, b) => this.won.filter((x) => x === a.by.id).length - this.won.filter((x) => x === b.by.id).length || Math.random() - 0.5)[0]!;
    this.won.push(best.by.id);
    for (const m of goes) { const at = this.leaves.indexOf(m); if (at >= 0) this.leaves[at] = null; }
    if (first) this.leaves = [best.by];
    for (const m of comes) if (!this.leaves.includes(m)) { const at = this.leaves.indexOf(null); if (at >= 0) this.leaves[at] = m; else this.leaves.push(m); }
    const id = first ? 0 : this.transition++; const now = first ? comes : [...stay, ...comes];
    const joins = (m: Member) => comes.includes(m) && m !== best.by;
    await Promise.all(now.map(async (m) => {
      if (!m.leg) { if (joins(m)) m.dave.processWelcome(best.welcome); else m.dave.processCommit(best.commit); return; }
      let lost = false; const ready = id ? m.leg.next((op, d) => { if (op === 31) lost = true; return (op === 23 || op === 31) && d.transition_id === id; }) : null; ready?.catch(() => {});
      m.leg.bytes(joins(m) ? 30 : 29, u16(id), joins(m) ? best.welcome : best.commit);
      await Promise.race([ready ?? m.leg.taken(), m.gone]);
      if (lost) this.wrong.push(`${m.id} could not follow transition ${id}`);
    }));
    this.epoch += 1n;
    if (id) this.all(22, { transition_id: id });
    for (const m of now) { m.inside = !m.left; if (m.dave && m.dave.ownLeafIndex !== this.leaves.indexOf(m)) this.wrong.push("the guest is at another place"); }
  }

  // -- packets

  private pass(from: Member, head: Buffer, body: Buffer): void {
    const kind = head[1]!; const about = kind >= 200 && kind <= 207; const film = !about && (kind & 127) !== 120;
    if (!about && head.readUInt32BE(8) !== (!film ? from.ssrc : (kind & 127) === 104 ? from.film?.rtx_ssrc : from.film?.video_ssrc)) { this.wrong.push("another's packet: " + head.toString("hex")); return; }
    for (const m of this.members) {
      if (m === from || (film && !m.wants) || (about && this.owner && from.id !== this.owner && m.id !== this.owner)) continue;
      if (!m.leg) { if (!film && !about && m.inside) this.open(m, from, body); continue; }
      if (!m.leg.back) continue;
      this.passed++; if (Math.random() * 100 < this.loses) { this.lost++; continue; }
      m.leg.send(m.leg.packed(head, body));
    }
  }
  private open(m: Member, from: Member, body: Buffer): void {
    if (body.length === 3) return;
    try { m.dave.decrypt(from.id, davey.MediaType.AUDIO, body); this.opened.set(from.id, (this.opened.get(from.id) ?? 0) + 1); } catch { this.refused++; }
  }
  /** 20 ms of what the guest says. */
  speak(m: Member, opus: Buffer): void {
    if (!m.inside || m.left || !m.dave.ready) return;
    m.seq = (m.seq + 1) & 0xffff; m.stamp = (m.stamp + 960) >>> 0; const body = Buffer.from(m.dave.encryptOpus(opus)); const head = Buffer.concat([u8(0x80), u8(120), u16(m.seq), u32(m.stamp), u32(m.ssrc)]);
    for (const x of this.members) if (x.leg?.back) x.leg.send(x.leg.packed(head, body));
  }
  authenticator(m: Member): string { return m.dave.getEpochAuthenticator()?.toString("hex") ?? ""; }
}
