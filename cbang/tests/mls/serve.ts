// A call whose people come and go at random. Everyone but the client under test is davey. In each
// round the server proposes, everyone answers with a commit, one of them counts, and then all must
// have the same secrets.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { CHANNEL, adding, davey, removing, sender, u8, u32, u64, vec } from "../lib-dave";

const ROUNDS = Number(process.env.MLS_ROUNDS ?? 40);
let seed = Number(process.env.MLS_SEED ?? 1);
const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
const wait: Array<(answer: { kind: string; data: Buffer }) => void> = [];
let held = Buffer.alloc(0);
let client: any;
const send = (kind: string, ...data: Buffer[]) => {
  const all = Buffer.concat(data); const head = Buffer.alloc(5);
  head.writeUInt32LE(all.length); head.write(kind, 4);
  client.write(Buffer.concat([head, all]));
  return new Promise<{ kind: string; data: Buffer }>((done) => wait.push(done));
};

type Person = { id: string; dave: any | null; pack: Buffer };
const ME = "111222333444555666";
let next = 1000n;
const fresh = (): Person => {
  const id = String(900000000000000000n + next++);
  const dave = new davey.DAVESession(1, id, CHANNEL);
  dave.setExternalSender(sender);
  return { id, dave, pack: dave.getSerializedKeyPackage() };
};
const bent = (b: Buffer, from = 0, to = b.length) => { const c = Buffer.from(b); c[from + random(to - from)]! ^= 1 << random(8); return c; };
// A welcome is changed where it concerns us: in what everyone gets, at its end, or in our own part.
const bentWelcome = (b: Buffer, pack: Buffer) => {
  if (random(2) === 0) return bent(b, b.length - 300);
  const ref = createHash("sha256").update(Buffer.concat([vec(Buffer.from("MLS 1.0 KeyPackage Reference")), vec(pack)])).digest();
  const at = b.indexOf(ref);
  return bent(b, at, at + 32 + 66 + 40);
};

async function run() {
  const say = (s: string) => console.error(s);
  let inside: Person[] = [];
  let epoch = 0n;
  const me: Person = { id: ME, dave: null, pack: Buffer.alloc(0) };
  const enter = async () => { me.pack = (await send("B", u64(BigInt(CHANNEL)), u64(BigInt(ME)), sender)).data; };
  await enter();
  let checks = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const big = round === 20;
    const amIn = inside.includes(me);
    let goes = inside.filter((p) => random(100) < (inside.length > 12 ? 45 : 18));
    if (goes.length === inside.length) goes = goes.slice(1);
    if (inside.length === 0) goes = [];
    let comes: Person[] = [];
    for (let i = big ? 45 : random(4); i > 0; i--) comes.push(fresh());
    if (!amIn && (round === 0 || random(3) === 0)) { if (round) await enter(); comes.splice(random(comes.length + 1), 0, me); }
    if (goes.includes(me) && random(2) === 0) { goes = goes.filter((p) => p !== me); }
    if (inside.length === 0 && comes.length < 2) comes.push(fresh(), fresh());
    if (goes.length + comes.length === 0) continue;
    // the leaf of each who goes, as the members see it
    const leaf = (p: Person) => p.dave ? p.dave.ownLeafIndex : Number(myLeaf);
    const props: Array<{ message: Buffer; ref: Buffer; of?: Person }> = [...goes.map((p) => removing(epoch, leaf(p))), ...comes.map((p) => ({ ...adding(epoch, p.pack), of: p }))];
    const extra = adding(epoch, fresh().pack);                      // one that is taken back
    const first = inside.length === 0;
    const voters = first ? comes : inside.filter((p) => !goes.includes(p));
    const made: Array<{ who: Person; commit: Buffer; welcome: Buffer }> = [];
    for (const p of voters) {
      const list = props.filter((x) => x.of !== p);
      const cut = random(list.length);
      const parts = [Buffer.concat([u8(0), vec(...list.slice(0, cut).map((x) => x.message), extra.message)]),
        Buffer.concat([u8(1), vec(vec(extra.ref))]), Buffer.concat([u8(0), vec(...list.slice(cut).map((x) => x.message))])];
      if (cut === 0) parts.splice(0, 2);
      let got: any;
      for (const part of parts) {
        if (p.dave) { const r = p.dave.processProposals(part[0], part.subarray(1)); if (r.commit) got = { commit: r.commit, welcome: r.welcome ?? Buffer.alloc(0) }; }
        else { const a = await send("P", part); if (a.kind === "C") { const n = a.data.readUInt32LE(0); got = { commit: a.data.subarray(4, 4 + n), welcome: a.data.subarray(4 + n) }; } }
      }
      if (got) made.push({ who: p, ...got });
    }
    const mine = made.find((m) => m.who === me);
    const won = mine && random(2) === 0 ? mine : made[random(made.length)]!;
    if (goes.includes(me)) { await send("p", Buffer.concat([u8(0), vec(...props.map((x) => x.message))])); await send("t", won.commit); }
    const stay = first ? [won.who] : voters;
    for (const p of stay) {
      if (p.dave) p.dave.processCommit(won.commit);
      else { for (let i = 0; i < 3; i++) await send("t", bent(won.commit)); await send("T", won.commit); }
    }
    for (const p of comes) {
      if (p === won.who && first) continue;
      if (p.dave) p.dave.processWelcome(won.welcome);
      else { for (let i = 0; i < 3; i++) await send("w", bentWelcome(won.welcome, p.pack)); await send("W", won.welcome); }
    }
    inside = [...inside.filter((p) => !goes.includes(p)), ...comes];
    epoch += 1n;
    const others = inside.filter((p) => p.dave);
    const code = others.length ? others[0]!.dave.getEpochAuthenticator() as Buffer : null;
    for (const p of others) if (!p.dave.getEpochAuthenticator().equals(code)) throw new Error("davey disagrees with davey: the test is wrong");
    if (inside.includes(me)) {
      const a = await send("E", u64(epoch), u8(code ? 1 : 0), code ?? Buffer.alloc(32), u32(inside.length));
      myLeaf = a.data.readUInt32LE(0);
      checks++;
    }
    if (!code) { say("only us left"); }
    say(`round ${round}: ${goes.length} go, ${comes.length} come, ${inside.length} in, ${won.who === me ? "our commit" : "their commit"}`);
  }
  say(`${checks} times inside`);
  await send("X");
}
let myLeaf = 0;

const server = Bun.listen({
  hostname: "127.0.0.1", port: 0,
  socket: {
    open(s) { client = { queue: Buffer.alloc(0), write(b: Buffer) { this.queue = Buffer.concat([this.queue, b]); this.flush(); }, flush() { const n = s.write(this.queue); this.queue = this.queue.subarray(Math.max(0, n)); } };
      void run().catch((e) => { console.error(e); send("!"); }); },
    drain() { client.flush(); },
    data(_s, d) {
      held = Buffer.concat([held, d]);
      while (held.length >= 5 && held.length >= 5 + held.readUInt32LE(0)) {
        const n = held.readUInt32LE(0); const kind = held.toString("latin1", 4, 5);
        const data = Buffer.from(held.subarray(5, 5 + n)); held = held.subarray(5 + n);
        wait.shift()!({ kind, data });
      }
    },
  },
});
const port = Buffer.alloc(4); port.writeUInt32LE(server.port);
writeFileSync(process.argv[2] + "/port.bin", port);
writeFileSync(process.argv[2] + "/ready", "");
