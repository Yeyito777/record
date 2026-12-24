// The same account twice: dc uses one, and the current client (src/whatsapp/backend.ts and baileys) the other. What
// happens to both is the same, so what they say to WhatsApp and what they show has to be.
//
//     const dc = new Dc(tls), now = new Now(tls);           each has `post` (lib-whatsapp-mail.ts) and `it` (lib-whatsapp-lists.ts)
//     await dc.listen(); await now.listen(); await now.link();     dc links itself, by what tests/mail/main.cbang does
//     await side.quiet()                                    until it has said all it has to say; what that was, in words
//     await side.shows()                                    what it shows, a line for each message
import { Agent } from "node:https";
import { connect } from "node:tls";
import makeWASocket, { initAuthCreds } from "@whiskeysockets/baileys";
import { RecordWhatsAppBackend } from "../../src/whatsapp/backend";
import { applyWhatsAppReactions, createWhatsAppUiState, registerWhatsAppLidMapping, updateWhatsAppChats, upsertWhatsAppChats, upsertWhatsAppContacts, upsertWhatsAppMessages, whatsAppMessageToTimeline } from "../../src/whatsapp/integration";
import { toWhatsAppMessage } from "../../src/whatsapp/converters";
import { buildWhatsAppSendOptions, resolveWhatsAppEphemeralExpiration, sendWhatsAppImages, sendWhatsAppReaction } from "../../src/whatsapp/sending";
import { sanitizeTerminalText } from "../../src/whatsapp/sanitize";
import { PhoneOf, WhatsApp, child, type Line, type Node } from "./lib-whatsapp";
import { Account } from "./lib-whatsapp-lists";
import { Post } from "./lib-whatsapp-mail";

export const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
export type Shown = { chat: string; wa: string; state: number; at: number; author: string; text: string; edited: number; reply: string; files: string; reactions: string };
// Ours have ids and times that differ from side to side.
export const lineOf = (m: Shown) => `${m.chat} ${m.wa.startsWith("3EB0") ? "# T" : `${m.wa} ${m.at}`} ${m.author}: ${JSON.stringify(m.text)}${m.edited ? ` edited ${m.wa.startsWith("3EB0") ? "T" : m.edited}` : ""}${m.reply ? ` to ${m.reply}` : ""}${m.files ? ` with ${m.files}` : ""}${m.reactions ? ` (${m.reactions})` : ""}`;
const sizes = new Set(["registration", "identity", "value", "signature", "device-identity", "id", "token"]);

export abstract class Side {
  wa: WhatsApp; phone = new PhoneOf(); it = new Account(this.phone); post = new Post(this.phone, this.it); code = ""; heard = 0; printed = 0; abstract name: string; tls: any;
  constructor(tls: { key: Buffer; cert: Buffer }) { this.tls = tls; this.wa = new WhatsApp(tls, (line) => line.payload.devicePairingData ? this.pair(line) : this.post.serve(line)); this.wa.other = (path, body, head) => path.startsWith("/test/") ? this.other(path, body) : this.post.media(path, body, head); }
  listen() { return this.wa.listen(); }
  other(_path: string, _body: Buffer): Promise<string> | string { return ""; }
  private async pair(line: Line) {
    line.send({ tag: "iq", attrs: { from: "@s.whatsapp.net", type: "set", id: "123-1", xmlns: "md" }, content: [{ tag: "pair-device", attrs: {}, content: [{ tag: "ref", attrs: {}, content: Buffer.from("2@one") }] }] });
    while (!this.code) await wait(10);
    line.send(this.phone.scan(this.code, line)); this.phone.check(await line.hear((n) => !!child(n, "pair-device-sign"), "pair-device-sign"), line);
    line.send({ tag: "stream:error", attrs: { code: "515" } }); line.end();
  }
  // Without what differs each time, what baileys sends to itself, and the report token, which is there for one message of four (Post looks at it). What is encrypted is there as those read it whom it was for.
  words(node: Node): string {
    const ids = new Map<string, string>(); const own = (id: string) => /^(3EB0|\d+\.\d+-\d+$)/.test(id) && !this.post.known.has(id) ? "#" : id;
    const came = this.post.came.find((c) => c.node === node); void ids;
    const word = (n: Node): string => {
      const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}=${n.tag === "unified_session" ? "T" : k === "id" || k === "sid" ? own(v) : k === "t" && (node.attrs.type === "read" || !this.post.known.has(node.attrs.id ?? "")) ? "T" : v}`).join("");
      const inner = Array.isArray(n.content) ? n.content.filter((c) => !(c.tag === "to" || c.tag === "user") || c.attrs.jid !== this.phone.lid).filter((c) => c.tag !== "reporting").map(word).join("") : n.content === undefined ? "" : n.tag === "enc" || sizes.has(n.tag) ? `[${n.tag === "enc" ? "" : n.content.length}]` : Buffer.from(n.content).toString("hex").slice(0, 200);
      return `<${n.tag}${attrs}>${inner}`;
    };
    return word(node) + (came ? [...Map.groupBy([...came.by], ([, m]) => plainOf(m))].map(([m, who]) => `\n        ${who.map(([jid]) => jid.split("@")[0]).sort().join(" ")} read ${m}`).join("") : "");
  }
  // Until nothing has been said for a while, and all that was sent has been acknowledged.
  async quiet(ms = 250, most = 6000) {
    const until = Date.now() + most; let n = -1; let since = Date.now();
    while (Date.now() < until && (Date.now() - since < ms || this.post.waiting.size > 0)) { if (this.post.said.length !== n) { n = this.post.said.length; since = Date.now(); } await wait(10); }
    if (this.post.waiting.size) this.wa.wrong(`(${this.name}) never acknowledged: ${[...this.post.waiting.keys()].join(" ")}`);
    const all = this.post.said.slice(this.heard); this.heard = this.post.said.length;
    return all.filter((node) => !child(node, "ping") && !this.words(node).includes('"historySyncOnDemandRequest"')).map((node) => this.words(node)).filter((s, i, all) => !this.spared(s, i, all));      // pings come by the clock, and tests/lists is about what is asked of the phone
  }
  async leave() {}
  // What this one asks without need.
  spared(_s: string, _i: number, _all: string[]) { return false; }
  abstract shows(): Promise<Shown[]>;
  // What the user does, in the chat that is open in dc. {jid} in a text mentions somebody. `wa`: which message, or the nth last of ours: "-1".
  abstract send(chat: string, text: string, reply?: string): Promise<unknown>;
  abstract edit(chat: string, wa: string, text: string): Promise<unknown>;
  abstract revoke(chat: string, wa: string): Promise<unknown>;
  abstract react(chat: string, wa: string, emoji: string): Promise<unknown>;
  mine: string[] = [];                                              // the ids of ours, as they were sent
  id(wa: string) { return wa.startsWith("-") ? this.mine.at(Number(wa))! : wa; }
}
// A message as JSON, without what is random in it.
export function plainOf(m: any) {
  return JSON.stringify(m, (k, v) => ["messageSecret", "mediaKey", "fileEncSha256", "directPath", "url", "mediaKeyTimestamp", "jpegThumbnail", "senderTimestampMs", "timestampMs", "axolotlSenderKeyDistributionMessage"].includes(k) ? "?" : v?.type === "Buffer" ? Buffer.from(v.data).toString("hex").slice(0, 100) : k === "id" && /^3EB0/.test(v) ? "#" : typeof v === "object" && v && "low" in v ? Number(v) : v);
}

const agent = new Agent({ rejectUnauthorized: false });
// Whatever the library asks of a server goes to the fake one, and never to WhatsApp's.
class Home extends Agent { port: () => number; constructor(port: () => number) { super({ keepAlive: true }); this.port = port; } createConnection(o: any) { return connect({ host: "127.0.0.1", port: this.port(), rejectUnauthorized: false, servername: o.servername || o.host }); } }
globalThis.fetch = async (url: any) => { throw new Error(`the library asks for ${url}`); };
export class Now extends Side {
  name = "the current client"; backend!: RecordWhatsAppBackend; state = createWhatsAppUiState(); keys = new Map<string, any>(); creds = initAuthCreds();
  start() {
    const { creds, keys } = this;
    this.backend = new RecordWhatsAppBackend({
      authLoader: async () => ({ state: { creds, keys: {
        get: async (type: string, ids: string[]) => Object.fromEntries(ids.map((id) => [id, keys.get(`${type}.${id}`)]).filter(([, v]) => v)),
        set: async (data: any) => { for (const type of Object.keys(data)) for (const [id, v] of Object.entries(data[type])) if (v) keys.set(`${type}.${id}`, v); else keys.delete(`${type}.${id}`); },
      } as any }, saveCreds: async () => {} }),
      versionFetcher: async () => [2, 3000, this.wa.revision],
      socketFactory: (config) => makeWASocket({ ...config, fetchAgent: new Home(() => this.wa.port) as any, getMessage: async (key: any) => this.sent.get(key.id), waWebSocketUrl: `wss://127.0.0.1:${this.wa.port}/ws/chat`, agent }) as any,
      callbacks: { onQr: ({ qr }: any) => { this.code = qr; } },
    });
    const { state } = this;
    this.backend.on("messages", (e: any) => upsertWhatsAppMessages(state, e.messages, { preferExisting: e.kind === "upsert" }));
    this.backend.on("reactions", (e: any) => { applyWhatsAppReactions(state, e); });
    this.backend.on("contacts", (e: any) => upsertWhatsAppContacts(state, e.contacts));
    this.backend.on("chats", (e: any) => (e.kind === "upsert" ? upsertWhatsAppChats : updateWhatsAppChats)(state, e.chats));
    this.backend.on("lid-mapping", (e: any) => { registerWhatsAppLidMapping(state, e.lid, e.phoneId); });
    this.backend.on("state", (e: any) => { if (e.account) state.account = e.account; });
    this.backend.startLogin();
  }
  // As the current client does when a chat is opened, for so many of the newest that others have written.
  async read(chat: string, many: number, without: string[] = []) {
    if (!many) return;
    const keys = this.state.messagesByChatId[chat]!.filter((m) => !m.fromMe && !without.includes(m.id)).slice(-Math.min(many, 100)).map((m) => m.key);
    await this.backend.getSocket().readMessages(keys.map((k) => ({ remoteJid: k.chatId, id: k.id, participant: k.participantId, fromMe: k.fromMe })));
  }
  // The keys of its own other name, and a group twice for each message.
  spared(s: string, i: number, all: string[]) { return s.endsWith("<key>") || s.includes(" xmlns=w:g2 ") && s === all[i - 1] && !(i > 1 && s === all[i - 2]); }
  message(chat: string, wa: string) { return this.state.messagesByChatId[chat]!.find((m) => m.id === this.id(wa))!; }
  // As src/whatsapp/worker.ts does, and what it does not do as baileys would.
  async send(chat: string, text: string, reply?: string) {
    const socket = this.backend.getSocket(); const lid = this.it.groups.get(chat)?.lid; const mentions: string[] = [];
    text = text.replace(/{(.*?)}/g, (_, jid) => { const as = lid ? this.post.whose(jid)!.jid(true) : jid; mentions.push(as); return `@${as.split("@")[0]}`; });
    const after = await this.expires(chat);
    const quoted = reply ? this.quoted(chat, reply) : undefined;
    const sent = await socket.sendMessage(chat, { text, ...(mentions.length ? { mentions } : {}) }, buildWhatsAppSendOptions(quoted, after));
    await this.remembers(chat);
    this.sent.set(sent!.key.id!, sent!.message); this.mine.push(sent!.key.id!); upsertWhatsAppMessages(this.state, [toWhatsAppMessage(sent!, { selfId: socket.user?.id })!], { preferExisting: true });
  }
  async expires(chat: string) {
    const after = await resolveWhatsAppEphemeralExpiration(this.backend.getSocket(), chat, this.state.chatsById[chat]?.ephemeralExpirationSeconds ?? this.timers.get(chat)); if (after !== undefined) this.timers.set(chat, after);
    return after;
  }
  // It means to remember that they have our token, but writes that where it is lost (into a transaction that is over).
  async remembers(chat: string) {
    if (chat.endsWith("@s.whatsapp.net")) { await wait(20); const name = this.keys.get(`lid-mapping.${chat.split("@")[0]}`), key = `tctoken.${name ? `${name}@lid` : chat}`; this.keys.set(key, { token: Buffer.alloc(0), senderTimestamp: Math.floor(Date.now() / 1000), ...this.keys.get(key) }); }
  }
  // Pictures as it sends them; and what it does not send, as baileys would.
  async pictures(chat: string, all: Array<{ data: Buffer; type: string }>, caption = "", reply?: string) {
    const socket = this.backend.getSocket(); const after = await this.expires(chat);
    for (const sent of await sendWhatsAppImages(socket, chat, all.map(({ data, type }) => ({ mediaType: type as any, base64: data.toString("base64"), sizeBytes: data.length })), caption, reply ? this.quoted(chat, reply) : undefined, after)) { this.sent.set(sent.key.id!, sent.message); this.mine.push(sent.key.id!); upsertWhatsAppMessages(this.state, [toWhatsAppMessage(sent, { selfId: socket.user?.id })!], { preferExisting: true }); }
    await this.remembers(chat);
  }
  async upload(chat: string, content: any) { const sent = await this.backend.getSocket().sendMessage(chat, content, buildWhatsAppSendOptions(undefined, await this.expires(chat))); await this.remembers(chat); this.mine.push(sent!.key.id!); upsertWhatsAppMessages(this.state, [toWhatsAppMessage(sent!, { selfId: this.backend.getSocket().user?.id })!], { preferExisting: true }); }
  quoted(chat: string, reply: string): any {
    const q = this.message(chat, reply);
    return { key: { id: q.key.id, remoteJid: q.key.chatId, fromMe: q.key.fromMe ?? q.fromMe, participant: q.key.participantId }, message: q.content.kind === "text" ? { conversation: q.content.text } : q.content.kind === "media" && q.content.caption ? { extendedTextMessage: { text: q.content.caption } } : { conversation: "" }, messageTimestamp: Math.floor((q.timestampMs ?? 0) / 1000) };
  }
  timers = new Map<string, number>();
  sent = new Map<string, any>();                                    // the current client has no such memory, and so says something again only to the first that asks, and to nobody's second device
  key(chat: string, wa: string) { const m = this.message(chat, wa); return { remoteJid: chat, id: m.key.id, fromMe: m.fromMe, participant: m.fromMe ? undefined : m.key.participantId }; }
  async edit(chat: string, wa: string, text: string) { await this.backend.getSocket().sendMessage(chat, { text, edit: this.key(chat, wa) }); }
  async revoke(chat: string, wa: string) { await this.backend.getSocket().sendMessage(chat, { delete: this.key(chat, wa) }); }
  async react(chat: string, wa: string, emoji: string) { const e = await sendWhatsAppReaction(this.backend.getSocket(), this.message(chat, wa).key, emoji); applyWhatsAppReactions(this.state, [e] as any); }
  async shows() {
    return Object.entries(this.state.messagesByChatId).flatMap(([chat, all]) => all.map((m) => {
      const t: any = whatsAppMessageToTimeline(this.state, m); const files = t.stickers ? "a sticker" : t.attachments.map((a: any) => [a.filename, a.contentType, a.size, a.width, a.height, a.durationSecs, a.animation ? "loops" : ""].join("|")).join(" ");
      return { chat, wa: m.id, state: 0, at: Math.floor(t.timestamp / 1000), author: t.author.username, text: t.content, edited: Math.floor((t.editedTimestamp ?? 0) / 1000), reply: t.reply ? `${t.reply.authorDisplayName}: ${t.reply.summary}` : "", files, reactions: t.reactions.map((r: any) => `${r.emoji.name}${r.count}${r.me ? "!" : ""}`).sort().join(" ") };
    }));
  }
}

export class Dc extends Side {
  name = "dc"; orders: string[] = []; private told: Array<(s: string) => void> = []; asked: Array<(s: string) => void> = []; looks = 0;
  other(path: string, body: Buffer) {
    if (path === "/test/scan") { this.code = body.toString(); return ""; }
    if (path !== "/test/look") return "";
    this.looks++;
    for (const each of this.told.splice(0)) each(body.toString());
    this.told = this.asked.splice(0, 1);
    return this.orders.splice(0, 1).join("");
  }
  // Has it done; what comes back is the test program's own.
  do(verb: string, ...args: string[]) { this.orders.push([verb, ...args].map((s) => s.replace(/\n/g, "\x01")).join("\t")); return new Promise<string>((done) => this.asked.push(done)); }
  async open(chat: string) { if (this.at !== chat) { this.at = chat; await this.do("open", chat); await wait(60); } }
  at = "";
  async leave() { this.at = ""; await this.do("leave"); }
  // What it shows it also gets, and tests/files is about what it does when that has gone.
  spared(s: string) { return s.startsWith("<receipt ") && s.includes(" type=server-error>"); }
  // Another run of it: what the last one was told to do is not for this one.
  reborn() { this.orders = []; this.told = []; this.asked = []; this.at = ""; }
  async send(chat: string, text: string, reply = "") {
    await this.open(chat); const n = this.post.came.length; const no = await this.do("send", chat, reply && this.id(reply), text); if (no) return no;
    for (let i = 0; i < 300 && this.post.came.length === n; i++) await wait(10);
    this.mine.push(this.post.came[n]?.id ?? ""); await wait(30);
  }
  async edit(chat: string, wa: string, text: string) { await this.open(chat); await this.do("edit", chat, this.id(wa), text); }
  async revoke(chat: string, wa: string) { await this.open(chat); await this.do("delete", chat, this.id(wa)); }
  async react(chat: string, wa: string, emoji: string) { await this.open(chat); await this.do("react", chat, this.id(wa), emoji); }
  async dump() { return (await this.do("dump")).split("\n").filter(Boolean).map((s) => { try { return JSON.parse(s.replace(/"id":(\d+)/g, '"id":"$1"')); } catch (e) { this.wa.wrong(`not JSON: ${s.slice(0, 300)}`); return {}; } }); }
  // One of Discord's messages, as a line.
  of(m: any): Omit<Shown, "chat" | "wa" | "state"> {
    const names = new Map((m.mentions ?? []).map((u: any) => [u.id, u.username])); const text = (s: string) => s.replace(/<@(\d+)>/g, (_, id) => `@${names.get(id)}`);
    const files = m.sticker_items ? "a sticker" : (m.attachments ?? []).map((a: any) => [a.filename, a.content_type, a.size, a.width, a.height, a.duration_secs, a.flags & 32 ? "loops" : ""].join("|")).join(" ");
    const r = m.referenced_message;
    return { at: Date.parse(m.timestamp) / 1000, author: m.author.username, text: sanitizeTerminalText(text(m.content), { multiline: true }), edited: m.edited_timestamp ? Date.parse(m.edited_timestamp) / 1000 : 0, reply: r ? `${r.author.username}: ${r.content.replace(/\s+/g, " ").trim().slice(0, 160) || "(attachment)"}` : "", files, reactions: (m.reactions ?? []).map((x: any) => `${x.emoji.name}${x.count}${x.me ? "!" : ""}`).sort().join(" ") };
  }
  async shows() { return (await this.dump()).filter((l) => l.chat).map((l) => ({ chat: l.chat, wa: l.wa, state: l.state, ...this.of(l.m) })); }
}
