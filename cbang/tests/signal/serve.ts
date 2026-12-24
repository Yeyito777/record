// Everybody whom the client under test (main.cbang) writes with, and WhatsApp's server: all of it is baileys and
// libsignal, as the dc of ../../../src has them. What is sent is delayed, lost, repeated and changed at random, and
// the client is killed in between: with "!" it forgets all that it had not saved with "K".
import { createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { proto } from "@whiskeysockets/baileys";
import { dirname, join } from "node:path";
const lib = join(dirname(Bun.resolveSync("@whiskeysockets/baileys", import.meta.dir)));
const { makeLibSignalRepository } = await import(join(lib, "Signal/libsignal.js"));
const { addTransactionCapability, initAuthCreds } = await import(join(lib, "Utils/auth-utils.js"));
const { Curve, generateSignalPubKey, aesDecryptGCM, aesEncryptGCM } = await import(join(lib, "Utils/crypto.js"));
const { verifySignature } = await import(join(dirname(Bun.resolveSync("libsignal", import.meta.dir)), "src/curve.js"));
const { default: Cipher } = await import(join(dirname(Bun.resolveSync("libsignal", import.meta.dir)), "src/session_cipher.js"));
const { writeRandomPadMax16, unpadRandomMax16, BufferJSON } = await import(join(lib, "Utils/generics.js"));
const chat = await import(join(lib, "Utils/chat-utils.js"));
const media = await import(join(lib, "Utils/messages-media.js"));
const { LT_HASH_ANTI_TAMPERING } = await import(join(lib, "Utils/lt-hash.js"));
const { expandAppStateKeys } = await import(Bun.resolveSync("whatsapp-rust-bridge", lib));

for (const each of ["info", "warn", "debug", "log"] as const) console[each] = () => {};       // libsignal tells its keys
const say = (s: string) => process.stderr.write(s + "\n");
console.error = () => {};

let seed = Number(process.env.SIGNAL_SEED ?? 1);
const ROUNDS = Number(process.env.SIGNAL_ROUNDS ?? 1500);
const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
let good = 0, bad = 0;
const check = (ok: boolean, what: string) => { if (ok) good++; else { bad++; if (bad < 30) process.stdout.write(`WRONG: ${what}\n`), say(`WRONG: ${what}`); } };
const same = (a: Uint8Array | undefined, b: Uint8Array) => !!a && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// The client.
type Answer = { error?: string; parts: Buffer[] };
const wait: Array<(a: Answer) => void> = [];
let client: any; let held: Buffer[] = []; let nheld = 0; let unsent = Buffer.alloc(0);
const push = () => { if (unsent.length) { const n = client.write(unsent); unsent = unsent.subarray(n); } };
const int = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
function ask(kind: string, ...parts: Array<Uint8Array | string | number>): Promise<Answer> {
  const all = parts.flatMap((p) => { const b = typeof p === "number" ? int(p) : Buffer.from(p as any); return [int(b.length), b]; });
  const n = all.reduce((sum, b) => sum + b.length, 0);
  unsent = Buffer.concat([unsent, int(n), Buffer.from(kind), ...all]);
  push();
  return new Promise((done) => wait.push(done));
}
function came(data: Buffer) {
  held.push(Buffer.from(data)); nheld += data.length;
  while (nheld >= 5) {
    if (held[0]!.length < 5) held = [Buffer.concat(held)];
    const n = held[0]!.readInt32LE(0);
    if (nheld < n + 5) return;
    const all = held.length > 1 ? Buffer.concat(held) : held[0]!;
    const parts: Buffer[] = [];
    for (let at = 5; at < n + 5;) { const m = all.readInt32LE(at); parts.push(Buffer.from(all.subarray(at + 4, at + 4 + m))); at += 4 + m; }
    const failed = all[4] === 1;
    held = [all.subarray(n + 5)]; nheld -= n + 5;
    wait.shift()!(failed ? { error: parts[0]!.toString(), parts: parts.slice(1) } : { parts });
  }
}
const well = async (kind: string, ...parts: Array<Uint8Array | string | number>) => {
  const a = await ask(kind, ...parts);
  if (a.error) { check(false, `"${kind}" failed: ${a.error}`); throw new Error(`"${kind}" failed: ${a.error}`); }
  return a.parts;
};

// Another device, which is all baileys. One mistake of its is mended: it writes the keys of group messages that were
// passed over in a way it cannot read again, and so never understands those when they come.
const kept = (b: Uint8Array) => Buffer.from(JSON.stringify(JSON.parse(Buffer.from(b).toString(), (_, v) => v?.type === "Buffer" && Array.isArray(v.data) ? Buffer.from(v.data) : v), BufferJSON.replacer));
const quiet: any = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
class Device {
  creds = initAuthCreds(); store: Record<string, any> = {}; repo: any; next = 1;
  constructor(public jid: string) {
    const raw = {
      get: async (type: string, ids: string[]) => Object.fromEntries(ids.map((id) => [id, this.store[`${type}/${id}`]]).filter(([, v]) => v != null)),
      set: async (data: any) => { for (const type in data) for (const id in data[type]) { if (data[type][id] == null) delete this.store[`${type}/${id}`]; else this.store[`${type}/${id}`] = type === "sender-key" ? kept(data[type][id]) : data[type][id]; } },
    };
    this.repo = makeLibSignalRepository({ creds: this.creds, keys: addTransactionCapability(raw as any, quiet, { maxCommitRetries: 1, delayBetweenTriesMs: 1 }) }, quiet, undefined);
  }
  bundle(withKey: boolean): Array<Uint8Array | string | number> {
    const id = this.next++; const pair = Curve.generateKeyPair();
    if (withKey) this.store[`pre-key/${id}`] = pair;
    const s = this.creds.signedPreKey;
    return [this.creds.registrationId, this.creds.signedIdentityKey.public, s.keyId, s.keyPair.public, s.signature, withKey ? id : 0, withKey ? pair.public : Buffer.alloc(32)];
  }
}

// And one of libsignal's: a session that a message is tried with in vain is changed by that. Here it is tried with a copy.
Cipher.prototype.decryptWithSessions = async function (data: Buffer, sessions: any[]) {
  for (const session of sessions) {
    const copy = session.constructor.deserialize(session.serialize());
    try { const plaintext = await this.doDecryptWhisperMessage(data, copy); delete session.pendingPreKey; Object.assign(session, copy); session.indexInfo.used = Date.now(); return { session, plaintext }; } catch {}
  }
  throw new Error("no session for this message");
};

const words = () => randomBytes([0, 1, 15, 16, 17, 100, 1000, 30000][random(8)]!);
const bent = (b: Buffer) => { const c = Buffer.from(b); c[random(c.length)]! ^= 1 << random(8); return c; };
const ME = "100:7@s.whatsapp.net", ME_LID = "900:7@lid";
let mine: Buffer[]; let spare: number[] = [];

async function ourBundle(withKey: boolean) {
  if (!spare.length) {
    const [first, next] = (await well("P", 40)).map((b) => b.readInt32LE(0));
    for (let i = first!; i < next!; i++) spare.push(i);
    await well("u"); await well("K");
  }
  const id = withKey ? spare.shift()! : 0;
  const key = withKey ? (await well("k", id))[0]! : undefined;
  return {
    registrationId: mine[0]!.readInt32LE(0), identityKey: generateSignalPubKey(mine[1]!),
    signedPreKey: { keyId: mine[2]!.readInt32LE(0), publicKey: generateSignalPubKey(mine[3]!), signature: mine[4]! },
    ...(key ? { preKey: { keyId: id, publicKey: generateSignalPubKey(key) } } : {}),
  };
}

// Two people write to each other: whatever becomes of the messages, each that arrives is understood, once.
async function sessions() {
  mine = await well("I");
  check(verifySignature(Buffer.from(generateSignalPubKey(mine[1]!)), Buffer.from(generateSignalPubKey(mine[3]!)), mine[4]!), "our signed prekey");
  const text = randomBytes(77);
  check(verifySignature(Buffer.from(generateSignalPubKey(mine[1]!)), text, (await well("S", text))[0]!), "a signature of ours");
  type Sent = { type: string; body: Buffer; text: Buffer; late: number };
  const people = Array.from({ length: 5 }, (_, i) => ({
    dev: new Device(`20${i}:${i}@s.whatsapp.net`), names: [i === 0 ? "200@s.whatsapp.net" : `20${i}:${i}@s.whatsapp.net`],
    lid: i === 0 ? "800@lid" : `80${i}:${i}@lid`, mapped: false, toUs: [] as Sent[], toThem: [] as Sent[], done: [] as Sent[],
  }));
  let killed = 0, repeats = 0, begun = 0, changed = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const who = people[random(people.length)]!;
    const name = who.mapped && random(2) ? who.lid : who.names[0]!;
    const what = random(100);
    if (what < 30) {                                                    // we write
      const has = (await well("H", name))[0]!.readInt32LE(0) === 1;
      if (!has || random(25) === 0) { await well("B", name, ...who.dev.bundle(random(4) !== 0)); begun++; }
      if (random(8) === 0) {                                            // killed before it was saved: it has not been sent either
        await well("K"); await well("E", name, words()); await well("!"); killed++;
      }
      const t = words(); const [first, body] = await well("E", name, t);
      await well("K");
      if (random(12) !== 0) who.toThem.push({ type: first!.readInt32LE(0) ? "pkmsg" : "msg", body: body!, text: t, late: 0 });
    } else if (what < 60) {                                             // they write
      if (!(await who.dev.repo.validateSession(ME)).exists || random(25) === 0) {
        await who.dev.repo.injectE2ESession({ jid: ME, session: await ourBundle(random(4) !== 0) }); begun++;
      }
      const t = words(); const m = await who.dev.repo.encryptMessage({ jid: ME, data: writeRandomPadMax16(t) });
      if (random(12) !== 0) who.toUs.push({ type: m.type, body: Buffer.from(m.ciphertext), text: t, late: 0 });
    } else if (what < 80 && who.toUs.length) {
      const i = who.toUs.some((m) => m.late > 2) ? 0 : random(Math.min(3, who.toUs.length));
      const m = who.toUs.splice(i, 1)[0]!; who.toUs.forEach((o, j) => { if (j < i) o.late++; });
      if (random(8) === 0) {
        const wrong = await ask("D", name, m.type === "pkmsg" ? 1 : 0, bent(m.body)); changed++;
        // what stands around the message may be changed (a registration id), but not the message
        check(!!wrong.error || same(wrong.parts[0], m.text), "a changed message was taken");
        if (!wrong.error) { await well("K"); who.done.push(m); continue; }
      }
      if (random(8) === 0) { await well("K"); const [t] = await well("D", name, m.type === "pkmsg" ? 1 : 0, m.body); check(same(t, m.text), "their message, before we were killed"); await well("!"); killed++; }
      const [t] = await well("D", name, m.type === "pkmsg" ? 1 : 0, m.body);
      check(same(t, m.text), "their message");
      await well("K");
      if (random(20) === 0) { await well("!"); killed++; }
      who.done.push(m); if (who.done.length > 3) who.done.shift();
    } else if (what < 95 && who.toThem.length) {
      const i = who.toThem.some((m) => m.late > 2) ? 0 : random(Math.min(3, who.toThem.length));
      const m = who.toThem.splice(i, 1)[0]!; who.toThem.forEach((o, j) => { if (j < i) o.late++; });
      const t = await who.dev.repo.decryptMessage({ jid: ME, type: m.type, ciphertext: m.body }).catch((e: Error) => { check(false, `they did not understand us in round ${round}: ${e.message}`); });
      if (t) check(same(unpadRandomMax16(t), m.text), "our message");
    } else if (who.done.length && (who.mapped || round < ROUNDS / 3 || random(2))) {     // the server sends one again
      const m = who.done[random(who.done.length)]!;
      const again = await ask("D", name, m.type === "pkmsg" ? 1 : 0, m.body); repeats++;
      check(again.error === "Repeated", `a repeated message: ${again.error ?? "was taken"}`);
    } else if (!who.mapped && round >= ROUNDS / 3) {
      // a session by the other name, before we know that they are the same
      if (random(2)) { await well("B", who.lid, ...who.dev.bundle(true)); const t = words(); const [, body] = await well("E", who.lid, t); who.toThem.push({ type: "pkmsg", body: body!, text: t, late: 0 }); }
      check((await well("M", who.lid, who.names[0]!))[0]!.readInt32LE(0) === 1, "a name that is news");
      check((await well("M", who.names[0]!, who.lid))[0]!.readInt32LE(0) === 0, "a name that is none");
      const [lid, phone] = await well("L", who.names[0]!); const [lid2, phone2] = await well("L", who.lid);
      check(lid!.toString() === who.lid && lid2!.toString() === who.lid && phone!.toString() === who.names[0]! && phone2!.toString() === who.names[0]!, "one name from the other");
      who.mapped = true;
      await well("K");
    }
  }
  check(people.every((p) => p.mapped), "everybody has two names by now");
  // somebody with a new telephone: another identity, and the sessions with the old one are gone
  const who = people[0]!; const old = who.done[0];
  who.dev = new Device(who.dev.jid);
  await who.dev.repo.injectE2ESession({ jid: ME, session: await ourBundle(true) });
  const m = await who.dev.repo.encryptMessage({ jid: ME, data: writeRandomPadMax16(text) });
  check(same((await well("D", who.lid, 1, m.ciphertext))[0], text), "after a change of identity");
  if (old && old.type === "msg") check((await ask("D", who.lid, 0, old.body)).error === "BadMac", "nothing of the old identity is left");
  await well("X", who.lid);
  check((await well("H", who.lid))[0]!.readInt32LE(0) === 0 && (await well("H", who.names[0]!))[0]!.readInt32LE(0) === 0, "a dropped session is gone by both names");
  // a prekey is for one session only
  const once = await ourBundle(true); const [x, y] = [new Device("301@s.whatsapp.net"), new Device("302@s.whatsapp.net")];
  for (const d of [x, y]) await d.repo.injectE2ESession({ jid: ME, session: once });
  const both = await Promise.all([x, y].map((d) => d.repo.encryptMessage({ jid: ME, data: writeRandomPadMax16(text) })));
  await well("D", x.jid, 1, both[0].ciphertext);
  check((await ask("D", y.jid, 1, both[1].ciphertext)).error === "NoPrekey", "a prekey used twice");
  const forged = who.dev.bundle(true); forged[4] = bent(Buffer.from(forged[4] as Uint8Array));
  check((await ask("B", "303@s.whatsapp.net", ...forged)).error === "BadSignature", "keys that are not theirs");
  const other = new Device("304@s.whatsapp.net");
  await well("B", other.jid, ...other.bundle(true));
  // 1999 lost ones are bridged, 2100 are not
  const far: Buffer[] = [];
  for (let i = 0; i < 4200; i++) { const e = await x.repo.encryptMessage({ jid: ME, data: writeRandomPadMax16(Buffer.from(`${i}`)) }); if ([1990, 5, 1991, 4100].includes(i)) far[i] = Buffer.from(e.ciphertext); }
  for (const i of [1990, 5, 1991]) check((await well("D", x.jid, 1, far[i]!))[0]!.toString() === `${i}`, `message ${i}, after many lost ones`);
  check((await ask("D", x.jid, 1, far[4100]!)).error === "TooFar", "too many lost ones");
  // the same in one turn after the other: what was lost of the last five can still come
  const lost: Array<{ type: string; body: Buffer }> = [];
  for (let turn = 0; turn < 6; turn++) {
    const [first, body] = await well("E", other.jid, text);
    await other.repo.decryptMessage({ jid: ME, type: first!.readInt32LE(0) ? "pkmsg" : "msg", ciphertext: body! });
    for (let i = 0; i <= 1500; i++) {
      const e = await other.repo.encryptMessage({ jid: ME, data: writeRandomPadMax16(Buffer.from(`${turn} ${i}`)) });
      if (i === 700) lost.push({ type: e.type, body: Buffer.from(e.ciphertext) });
      if (i === 1500) check((await well("D", other.jid, 0, e.ciphertext))[0]!.toString() === `${turn} 1500`, `turn ${turn}, after many lost ones`);
    }
  }
  for (const [turn, e] of lost.entries()) {
    const t = await ask("D", other.jid, 0, e.body);
    check(turn === 0 ? !!t.error : t.parts[0]?.toString() === `${turn} 700`, `one lost in turn ${turn}: ${t.error}`);
  }
  say(`sessions: ${begun} begun, ${killed} times killed, ${repeats} repeated, ${changed} changed`);
}

async function groups() {
  type Sent = { from: Device | null; body: Buffer; text: Buffer; left: Set<Device | null>; invite: Buffer };
  for (const [group, me] of [["12036300000001@g.us", ME], ["4917000-1500000@g.us", ME_LID]] as const) {
    const people = Array.from({ length: 4 }, (_, i) => new Device(me === ME ? `40${i}:${i}@s.whatsapp.net` : `70${i}:${i}@lid`));
    const knows = new Map<Device | null, Set<string>>([[null, new Set()], ...people.map((p) => [p, new Set<string>()] as const)]);
    let sent: Sent[] = []; const done: Sent[] = [];
    for (let round = 0; round < ROUNDS / 3; round++) {
      const what = random(100);
      if (what < 15) {
        if (random(6) === 0) { await well("K"); await well("e", group, me, words()); await well("!"); }
        const invite = (await well("i", group, me))[0]!; const t = words();
        const body = (await well("e", group, me, t))[0]!;
        await well("K");
        sent.push({ from: null, body, text: t, left: new Set(people), invite });
      } else if (what < 35) {
        const p = people[random(people.length)]!;
        if (random(15) === 0) for (const k in p.store) if (k.startsWith("sender-key/") && k.includes(`::${p.jid.split(/[:@]/)[0]}`)) delete p.store[k];     // a new key
        const t = words(); const m = await p.repo.encryptGroupMessage({ group, meId: p.jid, data: writeRandomPadMax16(t) });
        sent.push({ from: p, body: Buffer.from(m.ciphertext), text: t, left: new Set([null]), invite: Buffer.from(m.senderKeyDistributionMessage) });
      } else if (sent.length) {
        const m = sent[random(Math.min(5, sent.length))]!; const to = [...m.left][random(m.left.size)]!;
        m.left.delete(to); if (!m.left.size) sent = sent.filter((o) => o !== m);
        if (random(15) === 0) continue;                                 // lost
        const from = m.from ? m.from.jid : me;
        const id = from + proto.Message.SenderKeyDistributionMessage?.name + proto.SenderKeyDistributionMessage.decode(m.invite.subarray(1)).id;
        if (to) {
          if (!knows.get(to)!.has(id) || random(10) === 0) await to.repo.processSenderKeyDistributionMessage({ item: { groupId: group, axolotlSenderKeyDistributionMessage: m.invite }, authorJid: from });
          knows.get(to)!.add(id);
          const t = await to.repo.decryptGroupMessage({ group, authorJid: from, msg: m.body }).catch((e: Error) => { check(/old counter/.test(e.message), `they did not understand us: ${e.message}`); });
          if (t) check(same(unpadRandomMax16(t), m.text), "our message to a group");
        } else {
          if (!knows.get(null)!.has(id)) check((await ask("d", group, from, m.body)).error === "NoSession", "a message whose key we have not got");
          const fresh = !knows.get(null)!.has(id);
          if (fresh || random(5) === 0) await well("l", group, from, m.invite);
          knows.get(null)!.add(id);
          if (random(8) === 0) { const e = await ask("d", group, from, bent(m.body)); check(!!e.error, "a changed message to a group was taken"); }
          if (random(8) === 0) { await well("K"); await ask("d", group, from, m.body); await well("!"); }
          const a = await ask("d", group, from, m.body);
          // what was before the invitation we know is not for us
          if (a.error) check(a.error === "Repeated" && !fresh, `a message to a group: ${a.error}`);
          else { check(same(a.parts[0], m.text), "a message to a group"); done.push(m); if (done.length > 4) done.shift(); }
          await well("K");
        }
      } else if (done.length) {
        const m = done[random(done.length)]!;
        check((await ask("d", group, m.from!.jid, m.body)).error === "Repeated", "a repeated message to a group");
      }
    }
    // somebody else's signature
    const [a, b] = people as [Device, Device];
    const m = await a.repo.encryptGroupMessage({ group, meId: a.jid, data: writeRandomPadMax16(Buffer.from("x")) });
    await well("l", group, a.jid, m.senderKeyDistributionMessage);
    const sig = Curve.sign(b.creds.signedIdentityKey.private, m.ciphertext.subarray(0, -64));
    check((await ask("d", group, a.jid, Buffer.concat([m.ciphertext.subarray(0, -64), sig]))).error === "BadSignature", "signed by another");
    // the key came by their phone number, the message by their LID
    await well("M", "555:2@lid", "666:2@s.whatsapp.net");
    const c = new Device("666:2@s.whatsapp.net"); const g = `${random(1e9)}@g.us`;
    const n = await c.repo.encryptGroupMessage({ group: g, meId: c.jid, data: writeRandomPadMax16(Buffer.from("two names")) });
    await well("l", g, "666:2@s.whatsapp.net", n.senderKeyDistributionMessage);
    check((await well("d", g, "555:2@lid", n.ciphertext))[0]!.toString() === "two names", "a sender with two names");
  }
}

// The server's side of app state: patches of many changes, snapshots, and what is wrong with them.
async function appState() {
  const keys = new Map<string, any>(); const ids: Buffer[] = [];
  const addKey = async () => {
    const id = randomBytes(6); const data = proto.Message.AppStateSyncKeyData.create({ keyData: randomBytes(32), fingerprint: { rawId: 5, currentIndex: 1, deviceIndexes: [0, 1] }, timestamp: Date.now() });
    keys.set(id.toString("base64"), data); ids.push(id);
    return { id, bytes: proto.Message.AppStateSyncKeyData.encode(data).finish() };
  };
  const share = async (k: { id: Buffer; bytes: Uint8Array }) => { await well("a", k.id, k.bytes); await well("K"); };
  await share(await addKey());
  const getKey = async (id: string) => keys.get(id);
  const { SET, REMOVE } = proto.SyncdMutation.SyncdOperation;
  const hmac = (kind: string, key: Uint8Array, ...parts: Uint8Array[]) => { const h = createHmac(kind, key); for (const p of parts) h.update(p); return h.digest(); };
  const be8 = (v: number) => { const b = Buffer.alloc(8); b.writeUInt32BE(v, 4); return b; };
  const { aesEncrypt } = await import(join(lib, "Utils/crypto.js"));
  for (const name of ["regular_low", "critical_unblock_low"]) {
    let hash = Buffer.alloc(128); let version = 0; const table = new Map<string, { value: Buffer; record: any; action: any }>();
    const warned: string[] = []; const logger = { ...quiet, warn: (_: any, s: string) => warned.push(s) };
    let theirs = chat.newLTHashState();                                 // baileys keeps the same table, to see that this one is right
    const change = (index: string, set: boolean) => {
      const id = ids[random(ids.length)]!; const k = expandAppStateKeys(keys.get(id.toString("base64")).keyData);
      const at = Buffer.from(index); const action = { timestamp: 1000 + random(1e6), contactAction: { fullName: `Name ${random(1e6)}`, firstName: "N".repeat(random(40)) } };
      const plain = proto.SyncActionData.encode({ index: at, value: action, padding: new Uint8Array(0), version: 2 } as any).finish();
      const sealed = aesEncrypt(plain, k.valueEncryptionKey);
      const mac = hmac("sha512", k.valueMacKey, Buffer.from([set ? 1 : 2]), id, sealed, be8(id.length + 1)).subarray(0, 32);
      const place = hmac("sha256", k.indexKey, at);
      return { index, set, action, mac, place, record: { index: { blob: place }, value: { blob: Buffer.concat([sealed, mac]) }, keyId: { id } } };
    };
    const apply = (list: ReturnType<typeof change>[]) => {
      for (const c of list) {
        const key = c.place.toString("hex"); const was = table.get(key);
        hash = Buffer.from(LT_HASH_ANTI_TAMPERING.subtractThenAdd(hash, was ? [was.value] : [], c.set ? [c.mac] : []));
        if (c.set) table.set(key, { value: c.mac, record: c.record, action: c }); else table.delete(key);
      }
    };
    const signed = (list: ReturnType<typeof change>[], outside: boolean) => {
      version++; apply(list);
      const id = ids[ids.length - 1]!; const k = expandAppStateKeys(keys.get(id.toString("base64")).keyData);
      const snapshotMac = hmac("sha256", k.snapshotMacKey, hash, be8(version), Buffer.from(name));
      const patchMac = hmac("sha256", k.patchMacKey, snapshotMac, ...list.map((c) => c.mac), be8(version), Buffer.from(name));
      const mutations = list.map((c) => ({ operation: c.set ? SET : REMOVE, record: c.record }));
      const inside = outside ? mutations.slice(0, 1) : mutations;
      return { patch: { ...(random(2) ? { version: { version } } : {}), mutations: inside, ...(outside ? { externalMutations: { mediaKey: randomBytes(32), directPath: "/x" } } : {}), snapshotMac, patchMac, keyId: { id } }, rest: outside ? mutations.slice(1) : [] };
    };
    const snapshot = () => {
      const id = ids[ids.length - 1]!; const k = expandAppStateKeys(keys.get(id.toString("base64")).keyData);
      return { version: { version }, records: [...table.values()].map((t) => t.record), mac: hmac("sha256", k.snapshotMacKey, hash, be8(version), Buffer.from(name)), keyId: { id } };
    };
    const told = (parts: Buffer[]) => { const out: Array<{ removed: boolean; index: string; action: any }> = []; for (let i = 1; i < parts.length; i += 3) out.push({ removed: parts[i]!.readInt32LE(0) === 1, index: parts[i + 1]!.toString(), action: proto.SyncActionValue.decode(parts[i + 2]!) }); return out; };
    const agrees = (parts: Buffer[], list: ReturnType<typeof change>[], what: string) => {
      const t = told(parts);
      check(parts[0]!.readInt32LE(0) === 0, `${what}: the sum`);
      check(t.length === list.length && t.every((c, i) => c.removed === !list[i]!.set && c.index === list[i]!.index && c.action.contactAction?.fullName === list[i]!.action.contactAction.fullName && Number(c.action.timestamp) === list[i]!.action.timestamp), `${what}: the changes`);
    };
    const index = () => JSON.stringify(["contact", `${1000 + random(400)}@s.whatsapp.net`]);
    const some = (n: number) => { const seen = new Set<string>(); const list = []; for (let i = 0; i < n; i++) { const at = index(); if (seen.has(at)) continue; seen.add(at); const id = [...table.values()].find((t) => t.action.index === at); list.push(change(at, !id || random(3) !== 0)); if (id && !list.at(-1)!.set) { list.pop(); const c = change(at, false); const place = id.action.place; c.place = place; c.record = { ...c.record, index: { blob: place }, keyId: id.record.keyId }; } } return list; };
    // a snapshot to begin with; one removed by a key other than it was set with is nothing we make
    const first = ids.splice(0, ids.length - 1); ids.length = 1; void first;
    version = 5; const begin = Array.from({ length: name === "regular_low" ? 3000 : 40 }, (_, i) => change(JSON.stringify(["contact", `${1000 + i}@s.whatsapp.net`]), true)); apply(begin);
    let snap = snapshot(); let bytes = proto.SyncdSnapshot.encode(snap as any).finish();
    const read = await chat.decodeSyncdSnapshot(name, proto.SyncdSnapshot.decode(bytes), getKey, undefined, true, logger); theirs = read.state;
    check(warned.length === 0 && Object.keys(read.mutationMap).length === begin.length, "baileys reads our snapshot");
    agrees(await well("s", name, bytes), begin, "a snapshot"); await well("K");
    for (let round = 0; round < 40; round++) {
      if (random(12) === 0) await well("!");
      check((await well("v", name))[0]!.readInt32LE(0) === version, "the version");
      const list = some(1 + random(random(5) === 0 ? 300 : 5)); const outside = list.length > 5 && random(2) === 0;
      const made = signed(list, outside); const raw = proto.SyncdPatch.encode(made.patch as any).finish();
      const p = proto.SyncdPatch.decode(raw); p.mutations = [...p.mutations, ...(made.rest as any)]; p.externalMutations = null; p.version = { version } as any;
      theirs = (await chat.decodePatches(name, [p], theirs, getKey, {}, undefined, logger, true)).state;
      check(warned.length === 0, `baileys reads our patch: ${warned.splice(0).join()}`);
      const file = proto.SyncdMutations.encode({ mutations: made.rest } as any).finish();
      if (random(6) === 0) {                                            // killed before it was saved
        await well("K"); await well("p", name, raw, version, file); await well("!");
        check((await well("v", name))[0]!.readInt32LE(0) === version - 1, "nothing of a patch that was not saved");
      }
      agrees(await well("p", name, raw, version, file), list, "a patch");
      await well("K");
      if (round % 4 === 3) {                                            // one of ours
        const at = JSON.stringify(["archive", `${random(50)}@s.whatsapp.net`]); const set = random(4) !== 0;
        const value = proto.SyncActionValue.encode({ timestamp: 5, archiveChatAction: { archived: true } } as any).finish();
        const [ours] = await well("x", name, set ? 1 : 0, at, value, 3);
        const q = proto.SyncdPatch.decode(ours!); q.version = { version: version + 1 } as any;
        check(same(proto.SyncdPatch.encode(proto.SyncdPatch.decode(ours!)).finish(), ours!), "our patch as baileys writes it");
        const back = await chat.decodePatches(name, [q], theirs, getKey, {}, undefined, logger, true);
        const m: any = Object.values(back.mutationMap)[0];
        check(warned.length === 0 && JSON.stringify(m?.index) === at && m.syncAction.value.archiveChatAction.archived === true && m.syncAction.version === 3, `baileys reads a patch of ours: ${warned.splice(0).join()}`);
        if (random(3) !== 0) {
          await well("f"); await well("K"); theirs = back.state; version++; hash = Buffer.from(theirs.hash);
          const record: any = proto.SyncdPatch.decode(ours!).mutations[0]!.record; const key = Buffer.from(record.index.blob).toString("hex");
          if (set) table.set(key, { value: Buffer.from(record.value.blob).subarray(-32), record, action: { index: at, place: Buffer.from(record.index.blob) } }); else table.delete(key);
        }                                                               // else the server has not taken it, and all is as before
      }
      check(hash.equals(theirs.hash) && Object.keys(theirs.indexValueMap).length === table.size, "the test's own table");
    }
    // a key we have not got, by its id
    const late = await addKey(); const list = [change(JSON.stringify(["contact", "late"]), true)];
    list[0]!.record.keyId.id === late.id || list.splice(0, 1, ...Array.from({ length: 1 }, () => { const keep = ids.splice(0, ids.length - 1); const c = change(JSON.stringify(["contact", "late"]), true); ids.unshift(...keep); return c; }));
    const made = signed(list, false); const raw = proto.SyncdPatch.encode(made.patch as any).finish();
    const none = await ask("p", name, raw, version, "");
    check(none.error === "NoSyncKey" && same(none.parts[0], late.id), "a key that has not been shared yet");
    await share(late);
    const wrong = { ...made.patch, patchMac: bent(made.patch.patchMac) };
    check((await ask("p", name, proto.SyncdPatch.encode(wrong as any).finish(), version, "")).error === "BadMac", "a patch that is not genuine");
    // a snapshot sets all right again; one with a changed record says so, and gives the others
    bytes = proto.SyncdSnapshot.encode(snapshot() as any).finish();
    check((await well("s", name, bytes))[0]!.readInt32LE(0) === 0, "a snapshot sets it right"); await well("K");
    const cut = snapshot(); const r = cut.records[3]!; cut.records[3] = { ...r, value: { blob: bent(Buffer.from(r.value.blob)) } };
    const doubt = await well("s", name, proto.SyncdSnapshot.encode(cut as any).finish());
    check(doubt[0]!.readInt32LE(0) === 1 && (doubt.length - 1) / 3 === table.size - 1, "a snapshot with a changed record");
    ids.splice(0, ids.length - 1);
  }
}

async function files() {
  const kinds: Record<string, string> = { image: "Image", video: "Video", audio: "Audio", document: "Document", sticker: "Image", "thumbnail-link": "Link Thumbnail", "md-msg-hist": "History", "md-app-state": "App State" };
  const web = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => new Response(at.get(new URL(r.url).pathname)) }); const at = new Map<string, Buffer>();
  const sizes = [0, 1, 15, 16, 17, 31, 32, 33, 1000, 65536, 100001, 5_300_007];
  await Promise.all([]);
  for (const [i, size] of sizes.entries()) {
    const [type, kind] = Object.entries(kinds)[i % Object.keys(kinds).length]!; const clear = randomBytes(size);
    const pieces = (b: Buffer) => { const out: Buffer[] = []; for (let p = 0; p < b.length;) { const n = size > 200000 ? 262144 - random(100) : 1 + random(size < 2000 ? 40 : 30000); out.push(b.subarray(p, p + n)); p += n; } return out; };
    const e = await media.encryptedStream(clear, type); const sealed = readFileSync(e.encFilePath); unlinkSync(e.encFilePath);
    for (const wrong of [false, true]) {
      const body = wrong ? bent(sealed) : sealed; const got: Buffer[] = [];
      await well("m", kind, e.mediaKey);
      for (const p of pieces(body)) got.push((await well("r", p))[0]!);
      const end = await ask("R");
      if (wrong) { check(end.error === "BadMac", `a changed file of ${size} bytes: ${end.error}`); continue; }
      check(!end.error && same(Buffer.concat([...got, end.parts[0]!]), clear) && end.parts[3]!.readInt32LE(0) === size, `a file of ${size} bytes`);
    }
    const [key] = await well("m", kind, ""); const out: Buffer[] = [];
    for (const p of pieces(clear)) out.push((await well("w", p))[0]!);
    const [last, sum, sealedSum, long] = await well("W"); const made = Buffer.concat([...out, last!]);
    at.set(`/${i}`, made);
    const keys = await media.getMediaKeys(key, type);
    const back = await media.toBuffer(await media.downloadEncryptedContent(`http://127.0.0.1:${web.port}/${i}`, keys));
    const mac = createHmac("sha256", keys.macKey).update(keys.iv).update(made.subarray(0, -10)).digest().subarray(0, 10);
    check(same(back, clear) && same(made.subarray(-10), mac), `a file of ours of ${size} bytes`);
    check(same(sum, createHash("sha256").update(clear).digest()) && same(sealedSum!, createHash("sha256").update(made).digest()) && long!.readInt32LE(0) === size, `what is said of it`);
  }
  web.stop(true);
  // a file that is gone
  const key = randomBytes(32); const id = "3EB0ABCDEF";
  const [p, iv] = await well("q", key, id); const own = Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), "WhatsApp Media Retry Notification", 32));
  check(proto.ServerErrorReceipt.decode(aesDecryptGCM(p, own, iv, Buffer.from(id))).stanzaId === id, "asking for a file again");
  const answer = Buffer.from(proto.MediaRetryNotification.encode({ stanzaId: id, directPath: "/new", result: 1 } as any).finish()); const nonce = randomBytes(12);
  const sealed = aesEncryptGCM(answer, own, nonce, Buffer.from(id));
  check(same((await well("Q", key, id, sealed, nonce))[0], answer), "the answer"); check((await ask("Q", key, id, bent(sealed), nonce)).error === "BadTag", "a changed answer");
}

const server = Bun.listen({
  hostname: "127.0.0.1", port: 0,
  socket: {
    async open(socket) {
      client = socket;
      const parts: Record<string, () => Promise<void>> = { sessions, groups, appState, files };
      for (const name of (process.env.SIGNAL_PARTS ?? "sessions groups appState files").split(" ")) {
        const began = Date.now();
        try { await parts[name]!(); } catch (e) { check(false, `${name} stopped: ${(e as Error).stack}`); }
        say(`${name}: ${Date.now() - began} ms`);
      }
      void ask("Z", good, bad);
    },
    data(_, data) { came(data); }, drain() { push(); }, close() { process.exit(0); },
  },
});
const port = Buffer.alloc(4); port.writeInt32LE(server.port);
writeFileSync(process.argv[2] + "/port.bin", port);
writeFileSync(process.argv[2] + "/ready", "");
