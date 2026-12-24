// Those the client under test writes with, and what WhatsApp's server does with their messages: baileys' and
// libsignal's own code, so that they read what the client writes, and it reads what they write.
//
//     const post = new Post(phone, account);               one account: our phone, and everybody else
//     const mika = post.person("4917600000001", "11000000000001", "Mika", [0, 3]);     with two devices
//     await post.serve(line);                              a connection of the client, until it is over
//     await post.write(mika.devices[0], chat, { conversation: "hello" })       a message; it is kept until the client has acknowledged it
//     post.came                                            what the client has sent, decrypted by all it was for
import { createDecipheriv, createHash, createHmac, hkdfSync } from "node:crypto";
import { createRequire } from "node:module";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { makeLibSignalRepository } from "@whiskeysockets/baileys/lib/Signal/libsignal.js";
import { initAuthCreds } from "@whiskeysockets/baileys/lib/Utils/auth-utils.js";
import { Curve, generateSignalPubKey } from "@whiskeysockets/baileys/lib/Utils/crypto.js";
import { BufferJSON, encodeBigEndian, encodeWAMessage, unpadRandomMax16 } from "@whiskeysockets/baileys/lib/Utils/generics.js";
import { getMessageReportingToken } from "@whiskeysockets/baileys/lib/Utils/reporting-utils.js";
import { child, type Line, type Node, type PhoneOf } from "./lib-whatsapp";
import type { Account } from "./lib-whatsapp-lists";

const Cipher = createRequire(import.meta.url)("libsignal/src/session_cipher.js");
const quiet: any = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };

// Two mistakes are mended. One is baileys': it writes the keys of group messages that were passed over in a way it cannot
// read again, and so never understands those when they come.
const kept = (b: Uint8Array) => Buffer.from(JSON.stringify(JSON.parse(Buffer.from(b).toString(), (_, v) => v?.type === "Buffer" && Array.isArray(v.data) ? Buffer.from(v.data) : v), BufferJSON.replacer));
// The other is libsignal's: a session that a message is tried with in vain is changed by that. Here it is tried with a copy.
Cipher.prototype.decryptWithSessions = async function (data: Buffer, sessions: any[]) {
  for (const session of sessions) {
    const copy = session.constructor.deserialize(session.serialize());
    try { const plaintext = await this.doDecryptWhisperMessage(data, copy); delete session.pendingPreKey; Object.assign(session, copy); session.indexInfo.used = Date.now(); return { session, plaintext }; } catch {}
  }
  throw new Error("no session for this message");
};

export class Device {
  creds = initAuthCreds(); store: Record<string, any> = {}; repo: any; next = 1; jid: string; person!: Person; sent = new Map<string, any>(); handed = new Set<string>();
  // Without baileys' transactions: libsignal has one queue for all there are in a process, and with two sides at once writes get lost.
  constructor(jid: string) {
    this.jid = jid;
    const raw = {
      get: async (type: string, ids: string[]) => Object.fromEntries(ids.map((id) => [id, this.store[`${type}/${id}`]]).filter(([, v]) => v != null)),
      set: async (data: any) => { for (const type in data) for (const id in data[type]) { if (data[type][id] == null) delete this.store[`${type}/${id}`]; else this.store[`${type}/${id}`] = type === "sender-key" ? kept(data[type][id]) : data[type][id]; } },
    };
    this.repo = makeLibSignalRepository({ creds: this.creds, keys: { ...raw, transaction: (does: () => Promise<unknown>) => does(), isInTransaction: () => false } } as any, quiet, undefined);
  }
  get number() { return Number(/:(\d+)@/.exec(this.jid)?.[1] ?? 0); }
  prekey() { const id = this.next++; const pair = Curve.generateKeyPair(); this.store[`pre-key/${id}`] = pair; return { id, pair }; }
  // As the server gives them out.
  bundle(jid: string): Node {
    const { id, pair } = this.prekey(); const s = this.creds.signedPreKey;
    return { tag: "user", attrs: { jid }, content: [
      { tag: "registration", attrs: {}, content: encodeBigEndian(this.creds.registrationId) }, { tag: "type", attrs: {}, content: Buffer.from([5]) }, { tag: "identity", attrs: {}, content: this.creds.signedIdentityKey.public },
      { tag: "skey", attrs: {}, content: [{ tag: "id", attrs: {}, content: encodeBigEndian(s.keyId, 3) }, { tag: "value", attrs: {}, content: s.keyPair.public }, { tag: "signature", attrs: {}, content: s.signature }] },
      { tag: "key", attrs: {}, content: [{ tag: "id", attrs: {}, content: encodeBigEndian(id, 3) }, { tag: "value", attrs: {}, content: pair.public }] }] };
  }
}
export class Person {
  phone: string; lid: string; name: string; devices: Device[];
  constructor(phone: string, lid: string, name: string, numbers: number[]) { this.phone = phone; this.lid = lid; this.name = name; this.devices = numbers.map((n) => { const d = new Device(n ? `${phone}:${n}@s.whatsapp.net` : `${phone}@s.whatsapp.net`); d.person = this; return d; }); }
  // People who only have the keys of `d` to give out, and read nothing: there may be thousands.
  static crowd(d: Device, n: number) { const keys = d.bundle(""); return Array.from({ length: n }, (_, i) => { const p = new Person(`49177${1000000 + i}`, `77${1000000 + i}`, `One of many ${i}`, []); p.devices = [{ jid: p.jid(false), number: 0, person: p, bundle: (jid: string) => ({ ...keys, attrs: { jid } }) } as any]; return p; }); }
  jid(lid: boolean, device = 0) { return `${lid ? this.lid : this.phone}${device ? `:${device}` : ""}@${lid ? "lid" : "s.whatsapp.net"}`; }
}

const num = (node: Node | undefined) => { let n = 0; for (const b of (node?.content ?? []) as Uint8Array) n = n * 256 + b; return n; };
export type Came = { id: string; to: string; node: Node; by: Map<string, proto.IMessage>; wrong: string[]; crowd?: number };
export type How = { id?: string; at?: number; lid?: boolean; mine?: boolean; hide?: boolean; edit?: string; attrs?: Record<string, string>; spoil?: boolean; lost?: boolean; enc?: Record<string, string>; keyless?: boolean };

export class Post {
  phone: PhoneOf; account: Account; me: Person; people: Person[] = []; line: Line | null = null;
  keys: any = null; oneTime: Node[] = [];                               // what the client has given out of its own
  waiting = new Map<string, Node>();                                    // not acknowledged yet, by id
  came: Came[] = []; receipts: Node[] = []; acks: Node[] = []; said: Node[] = []; wrongs: string[] = []; asked: string[] = [];
  refuse: (node: Node) => Node | "silence" | "lost" | null = () => null;         // what a message of the client is answered with instead of its ack; lost: nobody got it
  lids = true;                                                          // whether it says so when asked for devices. baileys begins all those sessions anew then, dc only what it lacks
  count = 0; known = new Set<string>();                                 // ids that are not the client's own
  constructor(phone: PhoneOf, account: Account) {
    this.phone = phone; this.account = account;
    this.me = new Person(phone.jid.split(":")[0]!, phone.lid.split(":")[0]!, "me", [0, 4]); this.people.push(this.me);
    this.lastAck = Date.now();
  }
  lastAck: number;
  person(number: string, lid: string, name: string, devices = [0]) { const p = new Person(number, lid, name, devices); this.people.push(p); return p; }
  whose(jid: string) { const user = jid.split("@")[0]!.split(":")[0]!; return this.people.find((p) => jid.endsWith("lid") ? p.lid === user : p.phone === user); }
  device(jid: string) { const n = Number(/:(\d+)@/.exec(jid)?.[1] ?? 0); return this.whose(jid)?.devices.find((d) => d.number === n); }

  // ---- to the client ----

  // A session with the client, with a one-time key of its unless it has no more.
  async meet(d: Device, bundle?: any) {
    if (!bundle) {
      const one = this.oneTime.shift(); const s = child(this.keys, "skey")!;
      bundle = { registrationId: num(child(this.keys, "registration")), identityKey: generateSignalPubKey(child(this.keys, "identity")!.content), signedPreKey: { keyId: num(child(s, "id")), publicKey: generateSignalPubKey(child(s, "value")!.content), signature: child(s, "signature")!.content },
        ...(one ? { preKey: { keyId: num(child(one, "id")), publicKey: generateSignalPubKey(child(one, "value")!.content) } } : {}) };
    }
    await d.repo.injectE2ESession({ jid: this.phone.jid, session: bundle });
  }
  private async seal(d: Device, message: any, how: How): Promise<Node> {
    if (!(await d.repo.validateSession(this.phone.jid)).exists) await this.meet(d);
    const { type, ciphertext } = await d.repo.encryptMessage({ jid: this.phone.jid, data: encodeWAMessage(message) });
    if (how.spoil) ciphertext[ciphertext.length - 12] ^= 1;
    return { tag: "enc", attrs: { v: "2", type, ...(how.hide ? { "decrypt-fail": "hide" } : {}), ...how.enc }, content: ciphertext };
  }
  // The stanza of a message of theirs; `chat`: a group, or for our own devices whom it is written to. The same again has the same id.
  async stanza(d: Device, chat: string, message: any, how: How = {}): Promise<Node> {
    const id = how.id ?? `3A${(++this.count).toString(16).toUpperCase().padStart(18, "0")}`; const mine = d.person === this.me; const lid = !!how.lid;
    const group = chat.endsWith("@g.us") || chat.endsWith("@broadcast"); const from = d.person.jid(lid, d.number); const other = d.person.jid(!lid, d.number);
    const content: Node[] = [];
    if (group) {
      const { ciphertext, senderKeyDistributionMessage } = await d.repo.encryptGroupMessage({ group: chat, meId: d.jid, data: encodeWAMessage(message) });
      if (how.lost) return { tag: "lost", attrs: {} };
      if (!d.handed.has(chat) || how.keyless) { d.handed.add(chat); if (!how.keyless) content.push(await this.seal(d, { senderKeyDistributionMessage: { groupId: chat, axolotlSenderKeyDistributionMessage: senderKeyDistributionMessage } }, {})); }
      if (how.spoil) ciphertext[ciphertext.length - 12] ^= 1;
      content.push({ tag: "enc", attrs: { v: "2", type: "skmsg", ...(how.hide ? { "decrypt-fail": "hide" } : {}), ...how.enc }, content: ciphertext });
    } else content.push(await this.seal(d, mine && chat !== this.me.jid(false) ? { deviceSentMessage: { destinationJid: chat, message } } : message, how));
    d.sent.set(id, { chat, message, how });
    const names: Record<string, string> = group ? { participant: from, addressing_mode: lid ? "lid" : "pn", [lid ? "participant_pn" : "participant_lid"]: other } : mine ? {} : { [lid ? "sender_pn" : "sender_lid"]: other };
    if (mine && !group) { const to = this.whose(chat); names.recipient = chat; if (to) names[chat.endsWith("lid") ? "peer_recipient_pn" : "peer_recipient_lid"] = to.jid(!chat.endsWith("lid")); }
    return { tag: "message", attrs: { from: group ? chat : from, id, type: "text", t: `${how.at ?? Math.floor(Date.now() / 1000)}`, ...names, ...(mine ? {} : { notify: d.person.name }), ...(how.edit ? { edit: how.edit } : {}), ...how.attrs }, content };
  }
  async write(d: Device, chat: string, message: any, how: How = {}) { const node = await this.stanza(d, chat, message, how); if (node.tag !== "lost") this.send(node); return node.attrs.id!; }
  send(node: Node) { this.known.add(node.attrs.id!); this.waiting.set(node.attrs.id!, node); this.line?.send(node); }
  // What the client asked to have again: with the keys it has sent, if there are any.
  async again(d: Device, receipt: Node) {
    const keys = child(receipt, "keys"); const count = child(receipt, "retry")!.attrs.count!; const was = d.sent.get(receipt.attrs.id!)!; const s = child(keys, "skey"); const one = child(keys, "key");
    if (keys) await this.meet(d, { registrationId: num(child(receipt, "registration")), identityKey: generateSignalPubKey(child(keys, "identity")!.content), signedPreKey: { keyId: num(child(s, "id")), publicKey: generateSignalPubKey(child(s, "value")!.content), signature: child(s, "signature")!.content }, preKey: { keyId: num(child(one, "id")), publicKey: generateSignalPubKey(child(one, "value")!.content) } });
    d.handed.delete(was.chat);
    return this.write(d, was.chat, was.message, { ...was.how, spoil: false, keyless: false, id: receipt.attrs.id, enc: { count } });
  }

  // The nth time that the client asks for it.
  async retried(id: string, nth = 1): Promise<Node> {
    for (const until = Date.now() + 4000; Date.now() < until;) { const all = this.receipts.filter((r) => r.attrs.id === id && r.attrs.type === "retry"); if (all.length >= nth) return all[nth - 1]!; await new Promise((done) => setTimeout(done, 5)); }
    throw new Error(`${id} was not asked for the ${nth}. time`);
  }

  // One of them asks to have a message of the client again. `keys`: as it has begun anew, and has no session any more.
  async unread(d: Device, chat: string, id: string, how: { count?: number; keys?: boolean; lid?: boolean } = {}) {
    const from = d.person.jid(!!how.lid, d.number), count = `${how.count ?? 1}`; const group = chat.endsWith("@g.us"); const content: Node[] = [{ tag: "retry", attrs: { count, id, t: `${Math.floor(Date.now() / 1000)}`, v: "1" } }];
    if (how.keys) { for (const key of Object.keys(d.store)) if (key.startsWith("session/")) delete d.store[key]; const user = d.bundle(d.jid); content.push(child(user, "registration")!, { tag: "keys", attrs: {}, content: (user.content as Node[]).filter((n) => n.tag !== "registration") }); }
    else content.push({ tag: "registration", attrs: {}, content: encodeBigEndian(d.creds.registrationId) });
    this.line!.send({ tag: "receipt", attrs: { from: group ? chat : from, id, type: "retry", t: `${Math.floor(Date.now() / 1000)}`, ...(group ? { participant: from } : d.person === this.me ? { recipient: chat } : {}) }, content });
    await new Promise((done) => setTimeout(done, 150));
  }

  // ---- from the client ----

  private async open(d: Device, enc: Node, chat: string): Promise<proto.IMessage> {
    const from = this.phone.jid; const content = enc.content as Buffer;
    const b = enc.attrs.type === "skmsg" ? await d.repo.decryptGroupMessage({ group: chat, authorJid: from, msg: content }) : await d.repo.decryptMessage({ jid: from, type: enc.attrs.type, ciphertext: content });
    let m; try { m = proto.Message.decode(unpadRandomMax16(b)); } catch (e: any) { throw new Error(`${e.message} in ${Buffer.from(b).toString("hex")}`); }
    const invitation = m.senderKeyDistributionMessage ?? m.deviceSentMessage?.message?.senderKeyDistributionMessage;
    if (invitation) await d.repo.processSenderKeyDistributionMessage({ item: invitation, authorJid: from });
    return m;
  }
  private async message(node: Node) {
    const it: Came = { id: node.attrs.id!, to: node.attrs.to!, node, by: new Map(), wrong: [] }; const all = node.content as Node[]; const whole = all.find((n) => n.tag === "enc");
    const take = async (jid: string, enc: Node) => { const d = this.device(jid); if (!d) { it.wrong.push(`nobody has ${jid}`); return; } if (!d.repo) { it.crowd = (it.crowd ?? 0) + 1; return; } try { it.by.set(jid, { ...it.by.get(jid), ...proto.Message.toObject(await this.open(d, enc, it.to) as any) }); } catch (e: any) { it.wrong.push(`${jid} cannot read ${enc.attrs.type}: ${e.message}`); } };
    for (const to of (child(node, "participants")?.content ?? []) as Node[]) if (to.attrs.jid !== this.phone.lid) await take(to.attrs.jid!, child(to, "enc")!);
    if (whole && whole.attrs.type !== "skmsg") await take(node.attrs.participant ?? it.to, whole);
    else if (whole) for (const jid of this.account.groups.get(it.to)?.members ?? []) for (const d of this.whose(jid)?.devices ?? []) if (d.repo && !node.attrs.participant) await take(this.whose(jid)!.jid(jid.endsWith("lid"), d.number), whole);
    const one = [...it.by.values()].find((x) => !x.deviceSentMessage); const no = one ? this.unseal(one) : ""; if (no) it.wrong.push(no);
    const token = child(child(node, "reporting"), "reporting_token");
    if (token && !await this.reports(it, token.content as Buffer)) it.wrong.push("its report token is wrong");
    this.came.push(it); this.wrongs.push(...it.wrong.map((w) => `message ${it.id} to ${it.to}: ${w}`));
  }

  // baileys sends the key of a group whose members go by their LIDs to its own device too, as it does not notice that it is that.
  private itself(jid: string): Node {
    const s = child(this.keys, "skey")!; const one = this.oneTime.shift()!;
    return { tag: "user", attrs: { jid }, content: [child(this.keys, "registration")!, child(this.keys, "type")!, child(this.keys, "identity")!, s, { ...one, tag: "key" }] };
  }

  // Whether that is the token of the message that somebody else has read. It is made of the padding too, which nobody sees.
  private async reports(it: Came, token: Buffer) {
    const m = [...it.by.values()].find((x) => x.messageContextInfo && !x.deviceSentMessage); if (!m) return false;
    const { senderKeyDistributionMessage: _, ...message } = m; const bytes = Buffer.from(proto.Message.encode(proto.Message.fromObject(message)).finish());
    for (const pad of [5, 8, 9, 16]) { const right: any = await getMessageReportingToken(Buffer.concat([bytes, Buffer.alloc(pad, pad)]), message as any, { id: it.id, fromMe: true, remoteJid: it.to }); if (right && token.equals(right.content[0].content)) return true; }
    return false;
  }

  // ---- files ----

  permits = ["A+permit/of==", "Another one"]; ups: Array<{ head: string; clear: Buffer | null; host: string }> = []; down = 0;   // down: so many uploads are refused
  // What is under this address, or what an upload is answered with.
  media(path: string, body: Buffer, head: string) {
    if (!path.startsWith("/mms/")) return this.account.file(path);
    const url = new URL(`https://x${path}`), sum = createHash("sha256").update(body).digest("base64url"); const host = /host: (.*)/i.exec(head)![1]!;
    if (url.pathname.split("/")[3] !== sum || url.searchParams.get("token") !== sum || url.searchParams.get("auth") !== this.permits[0]) this.wrongs.push(`an upload that is not allowed: ${path}`);
    this.ups.push({ head: head.replaceAll(sum, "SUM").replace(/content-length: \d+/i, (s) => s), clear: null, host });
    if (this.down > 0) { this.down--; this.permits.push(this.permits.shift()!); return JSON.stringify({ error: "no" }); }
    const directPath = `/v/t62.${this.account.files.size}/${sum.slice(0, 12)}?ccb=11-4&oh=01_x&oe=66`; this.account.files.set(directPath, body);
    return JSON.stringify({ url: `https://mmg.whatsapp.net${directPath}&mms3=true`, direct_path: directPath });
  }
  // What a message says of its file, and whether that is what lies there.
  private unseal(m: any): string {
    const field = Object.keys(m).find((k) => m[k]?.mediaKey); if (!field) return ""; const f = m[field]; const kind = { imageMessage: "Image", videoMessage: "Video", audioMessage: "Audio", documentMessage: "Document" }[field]!;
    const sealed = this.account.files.get(f.directPath); if (!sealed) return `nothing is at ${f.directPath}`;
    const keys = Buffer.from(hkdfSync("sha256", f.mediaKey, Buffer.alloc(0), `WhatsApp ${kind} Keys`, 112)), iv = keys.subarray(0, 16), body = sealed.subarray(0, -10);
    if (!createHash("sha256").update(sealed).digest().equals(Buffer.from(f.fileEncSha256))) return "its fileEncSha256 is wrong";
    if (!createHmac("sha256", keys.subarray(48, 80)).update(iv).update(body).digest().subarray(0, 10).equals(sealed.subarray(-10))) return "its MAC is wrong";
    const d = createDecipheriv("aes-256-cbc", keys.subarray(16, 48), iv), clear = Buffer.concat([d.update(body), d.final()]);
    if (!createHash("sha256").update(clear).digest().equals(Buffer.from(f.fileSha256)) || Number(f.fileLength) !== clear.length) return "its fileSha256 or fileLength is wrong";
    if (f.url !== `https://mmg.whatsapp.net${f.directPath}&mms3=true`) return `its url is ${f.url}`;
    this.files.push(clear);
    return "";
  }
  files: Buffer[] = [];                                                 // what has come, clear

  // ---- the server ----

  async answer(node: Node): Promise<Node[] | number | "silence"> {
    const { xmlns, type } = node.attrs;
    if (child(node, "count")) return [{ tag: "count", attrs: { value: `${this.oneTime.length}` } }];
    if (child(node, "digest")) return [{ tag: "digest", attrs: {}, content: [] }];
    if (xmlns === "encrypt" && type === "set") { if (child(node, "identity")) { this.keys = node; this.oneTime.push(...child(node, "list")!.content as Node[]); } return []; }
    if (xmlns === "encrypt") return [{ tag: "list", attrs: {}, content: (child(node, "key")!.content as Node[]).map(({ attrs: { jid } }) => { if (jid === this.phone.lid) return this.itself(jid); const d = this.device(jid!); if (!d) this.wrongs.push(`keys were asked for ${jid}, whom nobody has`); return d ? d.bundle(jid!) : { tag: "user", attrs: { jid: jid! }, content: [{ tag: "error", attrs: { code: "404" } }] }; }) }];
    if (xmlns === "usync") return [{ tag: "usync", attrs: {}, content: [{ tag: "list", attrs: {}, content: (child(child(node, "usync"), "list")!.content as Node[]).map(({ attrs: { jid } }) => {
      const p = this.whose(jid!); if (!p) return { tag: "user", attrs: { jid: jid! } }; const all = p === this.me ? [...p.devices.map((d) => d.number), Number(/:(\d+)@/.exec(this.phone.jid)![1])] : p.devices.map((d) => d.number);
      return { tag: "user", attrs: { jid: jid! }, content: [{ tag: "devices", attrs: {}, content: [{ tag: "device-list", attrs: {}, content: all.map((n) => ({ tag: "device", attrs: { id: `${n}`, ...(n ? { "key-index": `${n}` } : {}) } })) }] }, ...(this.lids ? [{ tag: "lid", attrs: { val: p.jid(true) } }] : [])] };
    }) }] }];
    if (xmlns === "privacy" && type === "set") return [];
    if (xmlns === "w:m") return [{ tag: "media_conn", attrs: { auth: this.permits[0]!, ttl: "300", auth_ttl: "21600", max_buckets: "12" }, content: ["mmg.whatsapp.net", "mms.whatsapp.net"].map((hostname) => ({ tag: "host", attrs: { hostname, maxContentLengthBytes: "104857600" } })) }];
    return await this.account.answer(node) ?? [];
  }
  // One <iq> after the other, as they were asked; the rest as it comes.
  async serve(line: Line) {
    line.send({ tag: "success", attrs: { t: `${Math.floor(Date.now() / 1000)}`, lid: this.phone.lid } });
    const was = [...this.waiting.values()]; this.line = line;
    let active = false;
    for (;;) {
      const node = await line.hear(() => true, "anything", 1e9).catch(() => null);
      if (!node) { if (this.line === line) this.line = null; return; }
      this.said.push(node);
      if (node.tag === "iq") {
        const a = await this.answer(node); if (a === "silence" || node.attrs.type === "result") continue;
        if (typeof a === "number") line.send({ tag: "iq", attrs: { from: node.attrs.to ?? "@s.whatsapp.net", type: "error", id: node.attrs.id! }, content: [{ tag: "error", attrs: { code: `${a}`, text: "no" } }] }); else line.answer(node, a, { from: node.attrs.to ?? "@s.whatsapp.net" });
        if (!active && child(node, "active")) { active = true; for (const each of was) line.send({ ...each, attrs: { ...each.attrs, offline: "0" } }); line.send({ tag: "ib", attrs: { from: "@s.whatsapp.net" }, content: [{ tag: "offline", attrs: { count: `${was.length}` } }] }); }
      } else if (node.tag === "ack") { this.acks.push(node); this.lastAck = Date.now(); this.waiting.delete(node.attrs.id!); }
      else if (node.tag === "receipt") { this.receipts.push(node); if (node.attrs.type !== "retry" && node.attrs.type !== "hist_sync") for (const id of [node.attrs.id!, ...((child(node, "list")?.content ?? []) as Node[]).map((n) => n.attrs.id!)]) this.waiting.delete(id); line.send({ tag: "ack", attrs: { class: "receipt", id: node.attrs.id!, from: node.attrs.to!, ...(node.attrs.type ? { type: node.attrs.type } : {}) } }); }
      else if (node.tag === "message") {
        const no = this.refuse(node);
        if (no === "lost") continue;
        if (no === null || no === "silence") await this.message(node);
        if (no === null) line.send({ tag: "ack", attrs: { class: "message", id: node.attrs.id!, from: node.attrs.to!, t: `${Math.floor(Date.now() / 1000)}` } }); else if (no !== "silence") line.send(no);
      }
    }
  }
}
