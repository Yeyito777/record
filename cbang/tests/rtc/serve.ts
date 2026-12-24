// A call whose people come and go at random while all of them speak, over a network that loses,
// repeats and swaps packets and is cut now and then. Everything the client hears, and everything
// the others hear of it, must be what was said, and nothing that arrived may be missing.
import { writeFileSync } from "node:fs";
import { VoiceServer, type Person } from "../lib-voice";
import { CHANNEL, u64 } from "../lib-dave";

const dir = process.argv[2]!;
const ROUNDS = Number(process.env.RTC_ROUNDS ?? 24);
let seed = Number(process.env.RTC_SEED ?? 1);
const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
const say = (...s: unknown[]) => console.error(...s);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const ME = "111222333444555666";
const server = new VoiceServer(ME, CHANNEL);
server.random = random;
await server.listen();
let right = 0; let wrong = 0;
const check = (ok: boolean, what: string) => { if (ok) right++; else { wrong++; say("WRONG:", what); } };

// what is said: who and which number it is, and bytes that follow from these
const words = (who: number, count: number) => {
  const b = Buffer.alloc(6 + (count * 13) % 200); b[0] = 84; b[1] = who; b.writeUInt32BE(count, 2);
  for (let i = 6; i < b.length; i++) b[i] = (count * 31 + i * 7 + who) & 255;
  return b;
};
const sound = (b: Buffer) => b.length >= 6 && b.equals(words(b[1]!, b.readUInt32BE(2)));

let next = 1000n;
const fresh = () => server.person(String(900000000000000000n + next++));
const short = (p: Person) => Number(BigInt(p.id) % 200n);
let expected = new Map<string, string>();   // what the client must hear, and from whom
let steady = false;                         // nothing is changing
let cuts = 0; let doubled = 0; let foreign = 0; let kept = 0; let echoes = 0; let deaf = 0;
const answered = new Set<string>();

// -- the client under test, which tells us what it hears
let client: any; let held = Buffer.alloc(0);
const tell = (kind: string, ...data: Buffer[]) => { const all = Buffer.concat(data); const head = Buffer.alloc(5); head.writeUInt32LE(all.length); head.write(kind, 4); client.write(Buffer.concat([head, all])); client.flush(); };
let ended: ((code: number) => void) | null = null;
const link = Bun.listen({
  hostname: "127.0.0.1", port: 0,
  socket: {
    open(s) { client = s; void run().catch((e) => { say(e); tell("X", Buffer.from([0, 0, 0, 0, 1, 0, 0, 0])); }); },
    data(_s, d) {
      held = Buffer.concat([held, d]);
      while (held.length >= 5 && held.length >= 5 + held.readUInt32LE(0)) {
        const n = held.readUInt32LE(0); const kind = held.toString("latin1", 4, 5); const b = Buffer.from(held.subarray(5, 5 + n)); held = held.subarray(5 + n);
        if (kind === "E") { const code = b.readInt32LE(0); if (ended) ended(code); else check(false, `the client gave up, code ${code}`); ended = null; continue; }
        const who = String(b.readBigUInt64LE(0)); const text = b.subarray(8);
        if (!sound(text)) { check(false, `heard what nobody said: ${text.subarray(0, 12).toString("hex")} from ${who}`); continue; }
        const name = `${text[1]}/${text.readUInt32BE(2)}`;
        const from = expected.get(name);
        if (from === undefined) { doubled++; continue; }
        if (from !== who) check(false, `took ${from} for ${who}`);
        expected.delete(name); echoes++;
      }
    },
  },
});
server.heard = (opus, person) => { if (sound(opus) && opus[1] === 255) { answered.add(`${person?.id ?? "all"}`); } else check(false, `we were heard saying ${opus.subarray(0, 12).toString("hex")}`); };
server.events = (what) => { if (what === "kept") kept++; else if (what === "deaf") { if (steady) deaf++; } else if (what === "badPacket") check(false, "a packet that cannot be decrypted"); };

const web = Bun.serve({
  port: 0, hostname: "127.0.0.1",
  tls: { key: Bun.file(`${dir}/../../data/key.pem`), cert: Bun.file(`${dir}/../../data/cert.pem`) },
  fetch(request, bun) { return new URL(request.url).search === "?v=8" && bun.upgrade(request, { data: {} }) ? undefined : new Response("", { status: 400 }); },
  websocket: { open: (ws: any) => server.open(ws), message: (ws: any, data: any) => { try { server.message(ws, data); } catch (e) { check(false, String(e)); } }, close: (ws: any) => server.close(ws) },
});

// -- everyone speaks, each 50 times a second at least
let late: Buffer | null = null;
setInterval(() => {
  if (!server.inside && server.version) return;
  if (!server.back) return;
  for (const p of server.people.slice(0, 12)) {
    if (server.version && !p.dave.ready) continue;
    const text = words(short(p), ++p.count);
    const packet = server.wrap(p, text, random(8));
    const fate = random(100);
    if (fate < 3) continue;                                                     // lost
    if (steady) expected.set(`${short(p)}/${p.count}`, p.id);
    if (fate < 6 && !late) { late = packet; continue; }                         // overtaken
    server.send(packet);
    if (fate < 9) server.send(packet);                                          // twice
    if (fate === 10) { const bad = Buffer.from(packet); bad[random(bad.length)]! ^= 4; server.send(bad); }
    if (fate === 11) server.send(Buffer.from(Array.from({ length: 1 + random(80) }, () => random(256))));
  }
  if (late && random(3) === 0) { server.send(late); late = null; }
}, 10);

const open = async () => {
  server.session = `session ${random(1e6)}`; server.token = `token ${random(1e6)}`;
  const pack = server.version ? server.next((op) => op === 26) : null;
  const selected = server.next((op) => op === 1);
  tell("O", u64(BigInt(ME)), u64(BigInt(CHANNEL)), u64(BigInt(CHANNEL)), Buffer.from(`${server.session}\0${server.token}\0voice-1.discord.media:2083\0`));
  await selected; if (pack) await pack;
};
/** A while in which nothing changes: all must hear all. */
const listen = async (what: string) => {
  await sleep(40);
  answered.clear(); expected = new Map(); deaf = 0; steady = true;
  await sleep(250);
  steady = false;
  const wanted = server.version ? server.people.map((p) => p.id) : server.people.length ? ["all"] : [];
  const unheard = () => wanted.filter((id) => !answered.has(id)).length;
  for (let i = 0; i < 200 && (expected.size > 0 || unheard() > 0); i++) { if (late) { server.send(late); late = null; } await sleep(20); }      // the computer may be busy
  check(expected.size === 0, `${what}: ${expected.size} frames did not arrive, such as ${[...expected.keys()].slice(0, 5)}`);
  check(unheard() === 0, `${what}: ${unheard()} of ${wanted.length} did not hear us`);
  check(deaf === 0, `${what}: ${deaf} times someone could not make out what we said`);
};
const bent = (b: Buffer) => { const c = Buffer.from(b); c[c.length - 20]! ^= 1; return c; };

async function run() {
  await server.change([], [fresh(), fresh(), fresh()], "away");
  await open();
  await server.change([], [], "comes");
  await listen("the beginning");
  for (let round = 0; round < ROUNDS; round++) {
    const what = process.env.RTC_ONLY ?? ["change", "change", "change", "cut", "bend", "again", "plain", "forgotten", "thrown out", "alone"][round < 10 ? round : random(10)]!;
    const comes = Array.from({ length: random(4) }, fresh);
    const goes = server.people.filter(() => random(100) < 25).slice(0, server.people.length - 1 + Math.min(1, comes.length));
    if (what === "change") await server.change(goes, comes, "stays");
    else if (what === "cut") {
      // cut, with news waiting for when it is back; but not a fourth time without a heartbeat between: then it rightly gives up
      if (++cuts > 2) { for (let i = 0; i < 2; i++) await server.next((op) => op === 3); cuts = 1; }          // the second says that it has the answer to the first
      const back = server.next((op) => op === 7); server.ws.terminate(); server.ws = null;
      const all = server.change(goes, comes, "stays");
      await back; await all;
    } else if (what === "bend") {
      if (comes.length === 0) comes.push(fresh());
      const pack = server.next((op) => op === 26);
      check(await server.change([], comes, "stays", bent), "a changed commit was taken");
      await pack;
      await server.drop(); await server.change([], [], "comes");
    } else if (what === "again") { await server.drop(); await open(); await server.change(goes, comes, "comes"); }
    else if (what === "plain") { await server.turnTo(0); await listen("not encrypted"); await server.change(goes, comes, "stays"); await sleep(50); await server.turnTo(1); }
    else if (what === "forgotten") {
      const done = new Promise<number>((r) => { ended = r; }); server.refuse = true; server.ws.terminate(); server.ws = null;
      check(await done === 4006, "the end of a session that the server forgot");
      await server.drop(); await open(); await server.change([], comes, "comes");
    } else if (what === "thrown out") {
      const done = new Promise<number>((r) => { ended = r; }); server.ws.close(4014, "Disconnected.");
      check(await done === 4014, "being thrown out");
      await server.drop(); await open(); await server.change([], comes, "comes");
    } else if (what === "alone") {
      // the others leave, and later someone comes
      await server.change(server.people, [], "stays"); await sleep(20);
      const pack = server.next((op) => op === 26);
      server.epoch = 0n; server.say(24, { epoch: 1, protocol_version: 1, transition_id: 0 }); server.say(21, { transition_id: 0, protocol_version: 1 });
      await pack; await server.change([], [fresh(), fresh()], "comes");
    }
    await listen(what);
    say(`${what}: ${server.people.length} others, ${echoes} frames heard so far`);
  }
  const out = Buffer.alloc(8); check(kept > 0 || ROUNDS < 10, "no packets that keep the way open"); check(echoes > 1000, "too little was heard");
  out.writeUInt32LE(right, 0); out.writeUInt32LE(wrong, 4);
  say(`${doubled} came when nothing was expected`);
  tell("X", out);
}

const port = Buffer.alloc(8); port.writeUInt32LE(link.port); port.writeUInt32LE(web.port!, 4);
writeFileSync(`${dir}/port.bin`, port);
writeFileSync(`${dir}/ready`, "");
