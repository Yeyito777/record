// The fake WhatsApp for ./demo and tests of the screen: the chats of the current client's demo (src/demo/whatsapp.ts),
// on a phone that sends their newest messages at linking and older ones when it is asked. Usage: DIR PID (which it ends with).
// POST /test/scan with what the QR code says is the phone scanning it; /test/cut, /test/replace and /test/unlink
// end the connection as WhatsApp would; /test/incoming has somebody write.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { buildDemoWhatsAppData, demoJpeg } from "../../src/demo/whatsapp";
import { hexColor, renderPicture } from "../../src/demo/png";
import { Account } from "./lib-whatsapp-lists";
import { PhoneOf, WhatsApp, child, type Line, type Node } from "./lib-whatsapp";
import { Post, type Person } from "./lib-whatsapp-mail";

const [dir, pid] = [process.argv[2]!, Number(process.argv[3])];
const phone = new PhoneOf(); phone.name = "Demo User";
const account = new Account(phone); const post = new Post(phone, account);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const DAY = 86400_000; const NOW = Date.now();

// ---- what the phone has ----

const data = buildDemoWhatsAppData(NOW);
const people = new Map<string, Person>(data.contacts.map((c, i) => [c.id, post.person(c.id.split("@")[0]!, `1100000000010${i}`, c.name!)]));
const RAFA = data.contacts[4]!.id, LUCAS = data.contacts[2]!.id, BIA = data.contacts[3]!.id, MAE = data.contacts[1]!.id;
const says = (chat: string, from: string, at: number, text: string) => ({ id: `3EB0MORE${at.toString(16)}`, key: { id: `3EB0MORE${at.toString(16)}`, chatId: chat, fromMe: from === "" }, senderId: from, timestampMs: at, content: { kind: "text", text } });
data.messagesByChatId.set(RAFA, [says(RAFA, "", NOW - 3 * DAY, "are you coming on Saturday?"), says(RAFA, RAFA, NOW - 3 * DAY + 90_000, "yes! I bring the grill")] as any);
data.messagesByChatId.set(LUCAS, [says(LUCAS, LUCAS, NOW - 40 * DAY, "here is my new number")] as any);
data.messagesByChatId.set(BIA, [says(BIA, BIA, NOW - 90 * DAY, "found your umbrella ☂")] as any);

const pictures = new Map<string, any>();                    // by size: one for all messages that show it
async function picture(width: number, height: number) {
  const key = `${width}x${height}`;
  if (!pictures.has(key)) {
    const by = Math.max(1, Math.max(width, height) / 800); const color = pictures.size * 0x2a3f71 & 0x7f7f7f;
    const jpeg = await demoJpeg(renderPicture(Math.round(width / by), Math.round(height / by), hexColor(color + 0x101030), hexColor(color + 0x707070), pictures.size));
    pictures.set(key, { ...await account.seal(jpeg, "image"), mimetype: "image/jpeg", width, height });
  }
  return pictures.get(key);
}
async function web(m: any) {
  const c = m.content; const group = m.key.chatId.endsWith("@g.us");
  const message = c.kind === "text" ? { conversation: c.text } : c.mediaKind === "image" ? { imageMessage: { ...await picture(c.width ?? 800, c.height ?? 600), ...(c.caption ? { caption: c.caption } : {}) } } : { conversation: "[GIF]" };
  return { message: { key: { remoteJid: m.key.chatId, fromMe: !!m.key.fromMe, id: m.id }, ...(group && !m.key.fromMe ? { participant: m.senderId, pushName: people.get(m.senderId)!.name } : {}), messageTimestamp: Math.floor(m.timestampMs / 1000), message } };
}
const page = async (chat: string, end: number, many: number) => ({ id: chat, messages: await Promise.all(data.messagesByChatId.get(chat)!.slice(Math.max(0, end - many), end).reverse().map(web)) });

for (const chat of data.chats) if (chat.kind === "group") account.groups.set(chat.id, { subject: chat.name!, members: [phone.jid.replace(/:\d+/, ""), ...new Set((data.messagesByChatId.get(chat.id) as any[]).filter((m) => !m.fromMe && m.senderId).map((m) => m.senderId))] });
const lastly = (async () => {
  for (const [jid, p] of people) await account.set({ contact: { fullName: p.name, lidJid: p.jid(true) } }, jid);
  await account.set({ pin: true }, MAE); await account.set({ mute: -1 }, data.chats[0]!.id); await account.set({ archive: true, lastMessages: [] }, BIA);
  let i = 0; for (const jid of [...people.keys(), ...account.groups.keys()]) if (jid !== RAFA) account.pictures.set(jid, await demoJpeg(renderPicture(96, 96, hexColor(0x203050 + 0x251709 * i), hexColor(0x90a0c0 - 0x0f1b07 * i++), i)));
})();

// ---- what it sends ----

const tell = (bytes: Uint8Array) => post.write(post.me.devices[0]!, post.me.jid(false), { protocolMessage: proto.Message.ProtocolMessage.decode(bytes) }, {});
async function begin() {
  await lastly;
  while (!post.keys || !post.line) await wait(50);
  await tell(account.share());
  const conversations = await Promise.all([...data.messagesByChatId.keys()].map(async (id) => ({ ...await page(id, data.messagesByChatId.get(id)!.length, 40), unreadCount: data.chats.find((c) => c.id === id)?.unreadCount ?? 0, ...(id.endsWith("@g.us") ? { name: account.groups.get(id)!.subject } : { lidJid: people.get(id)!.jid(true) }) })));
  await tell(await account.history({ syncType: 0, conversations } as any));
}
// The questions for older ones.
async function questions() {
  for (;; await wait(50)) for (const each of post.came.splice(0)) for (const m of each.by.values()) {
    const q = m.deviceSentMessage?.message?.protocolMessage?.peerDataOperationRequestMessage?.historySyncOnDemandRequest; if (!q) continue;
    const list = data.messagesByChatId.get(q.chatJid!) ?? []; const at = list.findIndex((x) => x.id === q.oldestMsgId);
    await wait(400); await tell(await account.history({ syncType: 6, conversations: [at < 0 ? { id: q.chatJid, messages: [] } : await page(q.chatJid!, at, q.onDemandMsgCount!)] } as any, { request: each.id }));
    break;
  }
}
void questions();

// ---- the server ----

let line: Line | null = null;
const answer = post.answer.bind(post);
post.answer = async (node: Node) => {
  if (!child(node, "remove-companion-device")) return answer(node);
  line!.send({ tag: "stream:error", attrs: { code: "401" }, content: [{ tag: "conflict", attrs: { type: "device_removed" } }] }); line!.end(); return "silence";
};
const wa = new WhatsApp({ key: readFileSync(`${dir}/../../data/key.pem`), cert: readFileSync(`${dir}/../../data/cert.pem`) }, async (each) => {
  line = each;
  if (!each.payload.devicePairingData) return post.serve(each);
  await phone.link(each, Number(process.env.DC_LINK_MS ?? 300)); post.keys = null; post.oneTime = []; post.waiting.clear();
  void begin().catch((e) => wa.wrong(`the phone: ${e.stack}`));
});
let said = 0;
wa.other = async (path, body, head) => {
  if (path.startsWith("/v/") || path.startsWith("/mms/")) return post.media(path, body, head);
  if (path === "/test/scan") phone.code = body.toString();
  else if (path === "/test/cut") line?.cut();
  else if (path === "/test/replace") { line?.send({ tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "replaced" } }] }); line?.end(); }
  else if (path === "/test/unlink") { line?.send({ tag: "failure", attrs: { reason: "401" } }); line?.end(); }
  else if (path === "/test/incoming") { const p = people.get([RAFA, LUCAS, MAE][said % 3]!)!; await post.write(p.devices[0]!, p.jid(false), { conversation: ["are you there?", "look at this", "call me when you can ❤️"][said++ % 3] }); }
  return wa.wrongs.splice(0).join("\n");
};
await wa.listen();
writeFileSync(`${dir}/whatsapp-root.bin`, wa.root);
writeFileSync(`${dir}/whatsapp.tmp`, `port ${wa.port}\nkey ${Buffer.from(wa.root).toString("base64")}\n`); renameSync(`${dir}/whatsapp.tmp`, `${dir}/whatsapp.txt`);
setInterval(() => { try { process.kill(pid, 0); } catch { process.exit(); } }, 500);
