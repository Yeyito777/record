// The story of tests/mail: what people write to us, once to dc and once to the current client, step by step. After
// each step both have to have said the same to WhatsApp, and to show the same. What is meant to differ is said where it does.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { Dc, Now, lineOf, wait, type Shown, type Side } from "../lib-whatsapp-sides";
import { Device, Person } from "../lib-whatsapp-mail";

const dir = process.argv[2]!;
for (const each of ["info", "warn", "debug", "log", "error"] as const) console[each] = () => {};       // libsignal tells its keys
const tls = { key: readFileSync(`${dir}/../../data/key.pem`), cert: readFileSync(`${dir}/../../data/cert.pem`) };
const T = Math.floor(Date.now() / 1000) - 5000;
let rights = 0; const wrongs: string[] = []; const say = (s: string) => process.stderr.write(`${s}\n`);
const right = (ok: unknown, what: string) => { if (ok) rights++; else { wrongs.push(what); say(`WRONG ${what}`); } };

type World = { mika: Person; rosa: Person; ben: Person; at: number };
const worlds = new Map<Side, World>();
const GROUP = "120363000000000001@g.us", LIDS = "120363000000000002@g.us", MIKA = "4917600000001@s.whatsapp.net", ROSA = "4917600000002@s.whatsapp.net", BEN = "4917600000003@s.whatsapp.net";
function world(side: Side) {
  const mika = side.post.person("4917600000001", "11000000000001", "Mika", [0, 3]), rosa = side.post.person("4917600000002", "11000000000002", "Rosa"), ben = side.post.person("4917600000003", "11000000000003", "Ben \u{1F600}", [0, 1, 2]);
  side.it.groups.set(GROUP, { subject: "Climbing", members: [side.phone.jid.replace(/:\d+/, ""), mika.jid(false), rosa.jid(false), ben.jid(false)] });
  side.it.groups.set(LIDS, { subject: "Chess", lid: true, ephemeral: 86400, members: [side.phone.lid.replace(/:\d+/, ""), mika.jid(true), rosa.jid(true), ben.jid(true)] });
  worlds.set(side, { mika, rosa, ben, at: T });
}

type Step = { name: string; does: (side: Side, w: World & { next: () => number }) => Promise<void>; ms?: number; shown?: (m: Shown[]) => Shown[] };      // shown: what is meant to be shown otherwise, from there on
const steps: Step[] = [
  { name: "words", does: async ({ post }, { mika, rosa, next }) => {
    await post.write(mika.devices[0]!, MIKA, { conversation: "hello" }, { id: "A1", at: next() });
    await post.write(mika.devices[1]!, MIKA, { conversation: "from the laptop" }, { id: "A2", at: next() });
    await post.write(rosa.devices[0]!, ROSA, { extendedTextMessage: { text: "by her other name\nand a line" } }, { id: "A3", at: next(), lid: true });
    await post.write(post.me.devices[0]!, MIKA, { conversation: "I wrote that on the phone" }, { id: "A4", at: next() });
    await post.write(post.me.devices[1]!, rosa.jid(true), { conversation: "and that on a tablet" }, { id: "A5", at: next(), lid: true });
    await post.write(mika.devices[0]!, MIKA, { conversation: "by my other name too" }, { id: "A6", at: next(), lid: true });
  } },
  { name: "groups", does: async ({ post }, { mika, rosa, ben, next }) => {
    await post.write(mika.devices[0]!, GROUP, { conversation: "to all" }, { id: "B1", at: next() });
    await post.write(mika.devices[0]!, GROUP, { conversation: "and again" }, { id: "B2", at: next() });
    await post.write(ben.devices[2]!, LIDS, { conversation: "by the other names" }, { id: "B3", at: next(), lid: true });
    await post.write(rosa.devices[0]!, LIDS, { extendedTextMessage: { text: "me too", contextInfo: { expiration: 86400 } } }, { id: "B4", at: next(), lid: true });
    await post.write(post.me.devices[0]!, GROUP, { conversation: "from my phone" }, { id: "B5", at: next() });
    await post.write(mika.devices[0]!, "status@broadcast", { conversation: "my day" }, { id: "B6", at: next() });
  } },
  { name: "answers", does: async ({ post, phone }, { mika, rosa, ben, next }) => {
    const [m, r, b] = [mika.devices[0]!, rosa.devices[0]!, ben.devices[0]!]; const reply = (text: string, stanzaId: string, participant: string, quotedMessage: any, more: any = {}) => ({ extendedTextMessage: { text, contextInfo: { stanzaId, participant, quotedMessage, ...more } } });
    await post.write(m, MIKA, reply("an answer", "A4", phone.jid.replace(/:7/, ""), { conversation: "I wrote that on the phone" }), { id: "C1", at: next() });
    await post.write(r, GROUP, reply("to @4917600000003 and @4915112345678", "B1", MIKA, { conversation: "to all" }, { mentionedJid: [BEN, "4915112345678@s.whatsapp.net"] }), { id: "C2", at: next() });
    await post.write(b, LIDS, reply("to nothing we have", "ZZ", rosa.jid(true), { imageMessage: { caption: "a picture's words" } }), { id: "C3", at: next(), lid: true });
    await post.write(b, LIDS, reply("nor that", "ZZ1", rosa.jid(true), { imageMessage: {} }), { id: "C4", at: next(), lid: true });
  }, shown: (all) => all.map((m) => m.wa === "C2" ? { ...m, text: `to @Ben \u{1F600} and @${us}` } : m.wa === "C3" ? { ...m, reply: "Rosa: a picture's words" } : m.wa === "C4" ? { ...m, reply: "Rosa: (quoted message)" } : m) },
  { name: "reactions", does: async ({ post, phone }, { mika, rosa, ben, next }) => {
    const [m, r, b] = [mika.devices[0]!, rosa.devices[0]!, ben.devices[0]!]; const to = (text: string, key: any) => ({ reactionMessage: { key, text, senderTimestampMs: 1790000000000 } }); const me = phone.jid.replace(/:7/, "");
    await post.write(m, MIKA, to("\u{1F44D}", { remoteJid: me, fromMe: false, id: "A4" }), { id: "D1", at: next() });
    await post.write(m, MIKA, to("\u2764\uFE0F", { remoteJid: me, fromMe: true, id: "A1" }), { id: "D2", at: next() });
    await post.write(m, MIKA, to("\u{1F602}", { remoteJid: me, fromMe: true, id: "A1" }), { id: "D3", at: next() });
    await post.write(post.me.devices[0]!, MIKA, to("\u{1F602}", { remoteJid: MIKA, fromMe: false, id: "A1" }), { id: "D4", at: next() });
    for (const [i, [d, e]] of ([[r, "\u{1F525}"], [b, "\u{1F525}"], [m, "\u{1F44E}"], [m, ""]] as const).entries()) await post.write(d, GROUP, to(e, { remoteJid: GROUP, fromMe: false, id: "B1", participant: MIKA }), { id: `D5${i}`, at: next() });
    await post.write(r, GROUP, to("\u{1F525}", { remoteJid: GROUP, fromMe: false, id: "nothing we have", participant: MIKA }), { id: "D6", at: next() });
  } },
  { name: "changes", does: async ({ post }, { mika, ben, next }) => {
    const [m, b] = [mika.devices[0]!, ben.devices[2]!]; const edit = (id: string, editedMessage: any, fromMe = true) => ({ editedMessage: { message: { protocolMessage: { key: { remoteJid: MIKA, fromMe, id }, type: 14, editedMessage, timestampMs: (T + 500) * 1000 } } } });
    await post.write(m, MIKA, edit("A1", { conversation: "hello, changed" }), { id: "E1", at: next(), edit: "1" });
    await post.write(b, LIDS, edit("B3", { extendedTextMessage: { text: "changed in a group" } }), { id: "E2", at: next(), lid: true, edit: "1" });
    await post.write(m, MIKA, { protocolMessage: { type: 3, ephemeralExpiration: 604800, ephemeralSettingTimestamp: 1 } }, { id: "E3", at: next() });
  } },
  // The current client does not take back what others take back.
  { name: "taken back", does: async ({ post }, { mika, rosa, ben, next }) => {
    const back = (id: string, participant?: string) => ({ protocolMessage: { key: { remoteJid: MIKA, fromMe: !participant, id, ...(participant ? { participant } : {}) }, type: 0 } });
    await post.write(mika.devices[1]!, MIKA, { conversation: "that was wrong" }, { id: "F1", at: next() });
    await post.write(mika.devices[1]!, MIKA, back("F1"), { id: "F2", at: next(), edit: "7" });
    await post.write(rosa.devices[0]!, GROUP, back("B1"), { id: "F3", at: next(), edit: "7" });                 // somebody else's
    await post.write(ben.devices[0]!, GROUP, { conversation: "against the rules" }, { id: "F4", at: next() });
    await post.write(mika.devices[0]!, GROUP, back("F4", BEN), { id: "F5", at: next(), edit: "8" });             // by an admin
  }, shown: (all) => all.filter((m) => m.wa !== "F1" && m.wa !== "F4") },
  { name: "we write", does: async (side) => {
    side.post.lids = false;
    await side.send(MIKA, "hello from here"); await side.send(ROSA, "and to you, \u{1F600}\nin two lines"); await side.send(GROUP, "to all of you"); await side.send(GROUP, "once more"); await side.send(LIDS, "by the other names");
    await side.send(MIKA, "that I mean", "A2"); await side.send(MIKA, "and what I wrote", "A4"); await side.send(GROUP, "no", "B1"); await side.send(LIDS, "yes", "B3");
    await side.send(GROUP, "{4917600000003@s.whatsapp.net} and {4917600000001@s.whatsapp.net}, come"); await side.send(LIDS, "{4917600000002@s.whatsapp.net} too");
  }, shown: (all) => all.map((m) => m.wa.startsWith("3EB0") ? { ...m, text: m.text.replace("@4917600000003", "@Ben \u{1F600}").replace("@4917600000001", "@Mika").replace("@11000000000002", "@Rosa") } : m) },
  { name: "we react", does: async (side) => {
    await side.react(MIKA, "A1", "\u{1F525}"); await side.react(MIKA, "A1", "\u{1F389}"); await side.react(MIKA, "A1", ""); await side.react(GROUP, "B1", "\u{1F44D}"); await side.react(LIDS, "B3", "\u{1F44D}"); await side.react(GROUP, "-9", "\u{1F44D}"); await side.react(MIKA, "-11", "\u{1F44D}");
  } },
  { name: "we change", does: async (side) => {
    await side.edit(MIKA, "-11", "hello, better"); await side.edit(GROUP, "-9", "to all of you, better"); await side.edit(LIDS, "-7", "better names");
    await side.revoke(MIKA, "-6"); await side.revoke(GROUP, "-4"); await side.revoke(LIDS, "B4"); await side.leave();
  }, shown: (all) => all.filter((m) => m.wa !== "B4" && !(m.wa.startsWith("3EB0") && ["that I mean", "no"].includes(m.text))) },
  { name: "asked again", ms: 600, does: async (side, { mika, rosa, ben }) => {
    const { post } = side; const [m, m3, r, b, b1, b2] = [...mika.devices, ...rosa.devices, ...ben.devices] as any;
    await side.send(MIKA, "one"); await side.send(ROSA, "two"); await side.send(GROUP, "three"); await side.send(LIDS, "four"); await side.send(MIKA, "five");
    const [one, two, three, four, five] = side.mine.slice(-5) as [string, string, string, string, string];
    await post.unread(m3, MIKA, one); await post.unread(m3, MIKA, one, { count: 2, keys: true }); await post.unread(m, MIKA, one); await post.unread(r, ROSA, two, { keys: true });
    await post.unread(post.me.devices[1]!, MIKA, one); await post.unread(post.me.devices[0]!, ROSA, two);
    await post.unread(b2, GROUP, three); await post.unread(b2, GROUP, three, { count: 2, keys: true }); await post.unread(b, GROUP, three, { keys: true }); await post.unread(b1, LIDS, four, { lid: true, keys: true }); await post.unread(b1, GROUP, "3EB0NOTOURS");
    for (let i = 1; i < 7; i++) await post.unread(m3, MIKA, five, { count: i, keys: i % 2 === 0 });
    await side.send(GROUP, "after that"); await side.send(LIDS, "after that"); await side.send(MIKA, "after that"); await side.leave();
  } },
  { name: "files", does: async ({ post }, { mika, rosa, next }) => {
    const m = mika.devices[0]!; const file = { mediaKey: Buffer.alloc(32, 7), directPath: "/v/t62/file?x=1", url: "https://mmg.whatsapp.net/v/t62/file?x=1", fileEncSha256: Buffer.alloc(32, 1), fileSha256: Buffer.alloc(32, 2) };
    const all: any[] = [
      { imageMessage: { ...file, mimetype: "image/jpeg", caption: "a view", fileLength: 123456, width: 1200, height: 900, jpegThumbnail: Buffer.alloc(900, 3) } }, { imageMessage: { ...file, mimetype: "image/png" } },
      { videoMessage: { ...file, mimetype: "video/mp4", seconds: 65, width: 720, height: 1280, fileLength: 5000000 } }, { videoMessage: { ...file, mimetype: "video/mp4", gifPlayback: true, seconds: 3, caption: "a joke" } }, { ptvMessage: { ...file, mimetype: "video/mp4", seconds: 9 } },
      { audioMessage: { ...file, mimetype: "audio/ogg; codecs=opus", seconds: 12, ptt: true, waveform: Buffer.alloc(64, 50) } }, { audioMessage: { ...file, mimetype: "audio/mpeg", seconds: 200 } },
      { documentMessage: { ...file, mimetype: "application/pdf", fileName: "a bill.pdf", fileLength: 99, title: "a bill" } }, { documentWithCaptionMessage: { message: { documentMessage: { ...file, mimetype: "text/plain", fileName: "x.txt", caption: "look here" } } } },
      { stickerMessage: { ...file, mimetype: "image/webp", width: 512, height: 512, isAnimated: true } }, { ephemeralMessage: { message: { imageMessage: { ...file, mimetype: "image/jpeg", caption: "for a day", contextInfo: { expiration: 86400 } } } } },
      { viewOnceMessageV2: { message: { imageMessage: { ...file, mimetype: "image/jpeg", viewOnce: true, caption: "once" } } } }, { imageMessage: { mimetype: "image/jpeg", caption: "without a key" } },
      { associatedChildMessage: { message: { imageMessage: { ...file, mimetype: "image/jpeg", caption: "of an album" } } } }, { albumMessage: { expectedImageCount: 2 } },
    ];
    for (const [i, each] of all.entries()) await post.write(m, MIKA, each, { id: `G${i}`, at: next() });
    await post.write(rosa.devices[0]!, ROSA, { extendedTextMessage: { text: "about it", contextInfo: { stanzaId: "nothing", participant: ROSA, quotedMessage: { videoMessage: { caption: "" } } } } }, { id: "Gx", at: next() });
  }, shown: (all) => all.map((m) => m.wa === "Gx" ? { ...m, reply: "Rosa: (quoted message)" } : m) },
  { name: "other kinds", does: async ({ post }, { ben, next }) => {
    const b = ben.devices[0]!; const Call = { voice: 0, scheduled: 1, chat: 2 };
    const all: any[] = [
      { contactMessage: { displayName: "Ana", vcard: "BEGIN:VCARD" } }, { contactMessage: {} }, { contactsArrayMessage: { displayName: "2 people", contacts: [{ displayName: "Ana" }, { displayName: "Bo" }] } },
      { locationMessage: { degreesLatitude: 52.520008, degreesLongitude: -13.404954, name: "A tower", address: "Panoramastr. 1\nBerlin", url: "https://x.example" } }, { locationMessage: { degreesLatitude: -0.5, degreesLongitude: 100 } }, { liveLocationMessage: { degreesLatitude: 0.0000125, degreesLongitude: 3.25, caption: "on my way" } },
      { buttonsMessage: { contentText: "choose", footerText: " below " } }, { buttonsResponseMessage: { selectedDisplayText: "Yes", selectedButtonId: "y" } }, { interactiveMessage: { header: { title: "T", subtitle: "S" }, body: { text: "B" }, footer: { text: "F" } } }, { interactiveMessage: {} },
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((callOutcome) => ({ callLogMesssage: { isVideo: callOutcome % 2 === 1, callOutcome, durationSecs: callOutcome === 0 ? 3725 : 65 } })), { callLogMesssage: { isVideo: false, callOutcome: 0, durationSecs: 59, callType: Call.chat } }, { callLogMesssage: { callOutcome: 0 } },
      { templateMessage: { hydratedTemplate: { hydratedTitleText: "Order", hydratedContentText: "is on its way", hydratedFooterText: "bye", hydratedButtons: [{ index: 1, urlButton: { displayText: "See", url: "https://o.example" } }, { index: 2, callButton: { displayText: "Call", phoneNumber: "+1" } }, { index: 3, quickReplyButton: { displayText: "Stop", id: "s" } }, { index: 4, urlButton: { url: "https://p.example" } }] } } },
      { templateMessage: { hydratedTemplate: { hydratedContentText: "with a picture", imageMessage: { mimetype: "image/jpeg", mediaKey: Buffer.alloc(32, 1), directPath: "/v/x" } } } }, { templateMessage: { interactiveMessageTemplate: { body: { text: "inside" } } } }, { templateMessage: {} }, { templateButtonReplyMessage: { selectedDisplayText: "Stop", selectedId: "s" } },
      { listMessage: { title: "List", description: "of things", footerText: "f", buttonText: "Open" } }, { listResponseMessage: { title: "One", description: "the first" } }, { groupInviteMessage: { groupName: "Chess", groupJid: LIDS, inviteCode: "x", caption: "come" } },
      { eventMessage: { name: "Party", description: "bring cake", location: { name: "Home" }, joinLink: "https://call.example" } }, { eventMessage: { name: "Party", isCanceled: true } },
      ...["pollCreationMessage", "pollCreationMessageV2", "pollCreationMessageV3"].map((k) => ({ [k]: { name: "Where?", options: [{ optionName: "Here" }, { optionName: "" }, { optionName: "There" }] } })),
      { conversation: "" }, { conversation: "a\u0000b\u001b[31mred\u0007 \t tab\r\nline\u202e x" }, { conversation: `long ${"\u00e4".repeat(30000)}` }, { ephemeralMessage: { message: { viewOnceMessage: { message: { conversation: "deep" } } } } },
    ];
    for (const [i, each] of all.entries()) await post.write(b, BEN, each, { id: `H${i}`, at: next() });
  } },
  // Whatever field a message has, also those nobody here knows.
  { name: "every kind", does: async ({ post }, { ben, next }) => {
    const never = new Set(["constructor", "toJSON", "conversation", "protocolMessage", "deviceSentMessage", "senderKeyDistributionMessage", "fastRatchetKeySenderKeyDistributionMessage", "editedMessage", "encReactionMessage", "pollUpdateMessage", "lottieStickerMessage"]);
    for (const [i, field] of Object.keys(proto.Message.prototype).filter((k) => !never.has(k)).entries()) await post.write(ben.devices[1]!, BEN, { [field]: {} }, { id: `I${i}.${field}`, at: next() });
  } },
  { name: "gone wrong", does: async ({ post }, { mika, rosa, ben, next }) => {
    const [r, b] = [rosa.devices[0]!, ben.devices[1]!];
    await post.write(r, ROSA, { conversation: "spoiled once" }, { id: "J1", at: next(), spoil: true }); await post.again(r, await post.retried("J1"));
    await post.write(r, ROSA, { conversation: "spoiled twice" }, { id: "J2", at: T + 1000, spoil: true });
    await post.retried("J2"); await post.write(r, ROSA, { conversation: "spoiled twice" }, { id: "J2", at: T + 1000, spoil: true, enc: { count: "1" } }); await post.again(r, await post.retried("J2", 2));
    await post.write(b, GROUP, { conversation: "without its key" }, { id: "J3", at: next(), keyless: true }); await post.again(b, await post.retried("J3"));
    const twice = await post.stanza(r, ROSA, { conversation: "said twice" }, { id: "J4", at: next() }); post.send(twice); await wait(100); post.send(twice);
    const first = await post.stanza(r, ROSA, { conversation: "came second" }, { id: "J5", at: next() }); await post.write(r, ROSA, { conversation: "came first" }, { id: "J6", at: next() }); post.send(first);
    const empty = (id: string, content: any[]) => post.send({ tag: "message", attrs: { from: MIKA, id, type: "text", t: `${T - 1}`, notify: "Mika" }, content });
    empty("J7", [{ tag: "unavailable", attrs: { type: "view_once" } }]); empty("J8", [{ tag: "unavailable", attrs: { type: "view_once_unavailable_fanout" } }]); empty("J9", [{ tag: "unavailable", attrs: { type: "bot_unavailable_fanout" } }]);
    post.send({ tag: "message", attrs: { from: MIKA, id: "J10", type: "text", t: `${next()}` }, content: [{ tag: "enc", attrs: { type: "msmsg", v: "2" }, content: Buffer.from("x") }] });
    await post.write(mika.devices[0]!, MIKA, { pinInChatMessage: { type: 1 } }, { id: "J11", at: next(), spoil: true, hide: true }); await post.again(mika.devices[0]!, await post.retried("J11"));
    await post.write(mika.devices[1]!, "status@broadcast", { conversation: "yesterday" }, { id: "J12", at: T - 90000, spoil: true, keyless: true });
  }, shown: (all) => [...all, ...["J7", "J8"].map((wa) => ({ chat: MIKA, wa, state: 0, at: T - 1,  author: "Mika", text: "[View once message]", edited: 0, reply: "", files: "", reactions: "" }))] },
  { name: "our phone is asked", ms: 9000, does: async ({ post, name }, { rosa, next }) => {
    const r = rosa.devices[0]!, phone = post.me.devices[0]!, at = next(), later = next(), before = post.came.length;
    await post.write(r, ROSA, { conversation: "only the phone has it" }, { id: "K1", at, spoil: true });
    await post.retried("K1");
    for (let i = 0; i < 700 && post.came.length === before; i++) await wait(10);
    const asked = post.came[before]; if (!asked) { right(false, `(${name}) the phone was not asked`); return; }
    const webMessageInfoBytes = proto.WebMessageInfo.encode({ key: { remoteJid: ROSA, fromMe: false, id: "K1" }, messageTimestamp: at, message: { conversation: "only the phone has it" }, pushName: "Rosa" }).finish();
    await post.write(phone, post.me.jid(false), { protocolMessage: { type: 17, peerDataOperationRequestResponseMessage: { stanzaId: asked.id, peerDataOperationRequestType: 4, peerDataOperationResult: [{ placeholderMessageResendResponse: { webMessageInfoBytes } }] } } }, { id: "K2", at: later, attrs: { category: "peer" } });
  } },
  { name: "given up", ms: 600, does: async ({ post }, { rosa, next }) => {
    const r = rosa.devices[0]!; const at = next();
    await post.write(r, ROSA, { conversation: "never" }, { id: "K3", at, spoil: true });
    for (let i = 1; i < 7; i++) { if (i < 6) await post.retried("K3", i); post.send(await post.stanza(r, ROSA, { conversation: "never" }, { id: "K3", at, spoil: true })); }
    for (let i = 0; i < 1000 && !post.came.some((c) => [...c.by.values()].some((m) => JSON.stringify(m).includes('"id":"K3"'))); i++) await wait(10);        // the phone is asked after some seconds
  }, shown: (all) => [...all, { chat: ROSA, wa: "K3", state: 0, at: all.find((m) => m.wa === "K1")!.at + 2, author: "Rosa", text: "[Waiting for this message]", edited: 0, reply: "", files: "", reactions: "" }] },
  { name: "away for a while", ms: 1500, does: async (side, { mika, rosa, next }) => {
    const { post } = side; const line = post.line!; const m = mika.devices[0]!; line.cut(); while (post.line) await wait(5);
    for (let i = 0; i < 130; i++) await post.write(i % 3 ? m : rosa.devices[0]!, i % 3 === 0 ? ROSA : i % 3 === 1 ? MIKA : GROUP, { conversation: `while you were away ${i}` }, { id: `L${i}`, at: next() });
    await post.write(m, MIKA, { protocolMessage: { key: { remoteJid: MIKA, fromMe: true, id: "L1" }, type: 0 } }, { id: "M1", at: next(), edit: "7" });
    while (!post.line) await wait(5);
  }, shown: (all) => all.filter((m) => m.wa !== "L1") },
  { name: "news", does: async ({ post, phone }, { mika, ben, rosa, next }) => {
    const me = phone.jid.replace(/:7/, ""); const line = post.line!; const t = `${next()}`; const note = (type: string, from: string, content: any[], more = {}) => line.send({ tag: "notification", attrs: { id: `N${type}${from.length}${content[0]?.tag}`, type, from, t, ...more }, content });
    for (const [i, type] of ["", "read", "played", "inactive"].entries()) line.send({ tag: "receipt", attrs: { id: `O${i}`, from: MIKA, t, ...(type ? { type } : {}) } });
    line.send({ tag: "receipt", attrs: { id: "O7", from: GROUP, participant: BEN, t, type: "read" }, content: [{ tag: "list", attrs: {}, content: [{ tag: "item", attrs: { id: "O8" } }] }] });
    line.send({ tag: "chatstate", attrs: { from: MIKA }, content: [{ tag: "composing", attrs: {} }] }); line.send({ tag: "presence", attrs: { from: MIKA, type: "unavailable" } });
    line.send({ tag: "call", attrs: { from: MIKA, id: "O5", t }, content: [{ tag: "offer", attrs: { "call-id": "c", "call-creator": MIKA } }] });
    const more = new Device("4917600000001:9@s.whatsapp.net"); more.person = mika; mika.devices.push(more);
    note("devices", MIKA, [{ tag: "add", attrs: { device_hash: "2:x" }, content: [{ tag: "device", attrs: { jid: more.jid, "key-index": "9" } }, { tag: "key-index-list", attrs: { ts: t }, content: Buffer.from("x") }] }]);
    note("devices", me, [{ tag: "remove", attrs: { device_hash: "2:x" }, content: [{ tag: "device", attrs: { jid: me.replace("@", ":4@") } }] }]);
    note("privacy_token", BEN, [{ tag: "tokens", attrs: {}, content: [{ tag: "token", attrs: { type: "trusted_contact", t }, content: Buffer.from("a token") }] }], { sender_lid: ben.jid(true) });
    note("encrypt", ROSA, [{ tag: "identity", attrs: {} }]);
    note("picture", BEN, [{ tag: "set", attrs: { id: "1", jid: BEN } }]);
    void rosa;
  } },
  { name: "our name", ms: 1500, does: async ({ post }, { mika, next }) => {
    await post.write(post.me.devices[0]!, MIKA, { conversation: "I have a name" }, { id: "P1", at: next(), attrs: { notify: "Yo @ home" } }); await wait(200);
    post.line!.cut(); while (post.line) await wait(5); while (!post.line) await wait(5); await wait(300);
    await post.write(mika.devices[0]!, MIKA, { conversation: "you are here" }, { id: "P2", at: next() });
  } },
  { name: "read", does: async (side) => {
    if (side instanceof Dc) { for (const jid of [MIKA, GROUP, LIDS]) { await side.do("open", jid); await wait(700); } await side.do("leave"); }
    else if (side instanceof Now) for (const jid of [MIKA, GROUP, LIDS]) await side.read(jid, unread.get(jid)!, ["F1", "F4", "L1"]);
  } },
];

const dc = new Dc(tls), now = new Now(tls);
await dc.listen(); await now.listen(); world(dc); world(now); now.start();

// What was wrong before is not told again.
const told = new Set<string>(); const unread = new Map<string, number>();        // as dc has it, before it is read
function compare(step: string, what: string, a: string[], b: string[]) {
  const left = [...b]; const tell = (s: string) => { if (!told.has(s)) { told.add(s); right(false, `${step}, ${what}: ${s}`); } };
  for (const line of a) { const i = left.indexOf(line); if (i >= 0) { left.splice(i, 1); rights++; } else tell(`the current client has ${line}`); }
  for (const line of left) tell(`dc has ${line}`);
}
// A thousand people in a group: no tick may take long, and the second message goes to them all without keys.
async function crowd() {
  const chat = "120363000000001000@g.us", { post, it } = dc, all = Person.crowd(new Device("4917700000000@s.whatsapp.net"), 1000); post.people.push(...all); post.lids = false; post.me.devices.splice(1);        // the other one was taken away above
  it.groups.set(chat, { subject: "All of them", members: [dc.phone.jid.replace(/:\d+/, ""), ...all.map((p) => p.jid(false)), post.people[1]!.jid(false)] });
  await post.write(post.people[1]!.devices[0]!, chat, { conversation: "so many" }, { id: "CROWD" }); await dc.quiet(300); await dc.open(chat);
  for (const [text, many] of [["hello all", 1000], ["and again", 0]] as const) {
    await dc.do("slowest"); const n = post.came.length, at = Date.now(); await dc.do("send", chat, "", text); while (post.came.length === n && Date.now() - at < 15000) await wait(10);
    const c = post.came[n]; right((c?.crowd ?? 0) === many && [...c?.by.values() ?? []].some((m) => JSON.stringify(m).includes(text)), `${text}: ${c?.crowd} got a key`);
    const took = Number(await dc.do("slowest")); say(`crowd, ${text}: ${Date.now() - at} ms, the longest tick ${took} us`); right(took < 50_000, `${text}: a tick took ${took} us`);
  }
}
let us = "Me"; const meant: Array<(all: Shown[]) => Shown[]> = [];
if (process.env.MAIL_SAY) setInterval(() => { for (const side of [dc, now]) { for (; side.printed < side.post.said.length; side.printed++) say(`  ${side.name === "dc" ? "dc " : "now"} ${side.words(side.post.said[side.printed]!).slice(0, 600)}`); } }, 20);
const story = (async () => {
  while ([dc, now].some((side) => !side.post.line || !side.post.oneTime.length)) await wait(20);
  await Promise.all([dc, now].map((side) => side.quiet(600)));
  for (const step of steps) {
    if (process.env.MAIL_STEP && !new RegExp(`^(${process.env.MAIL_STEP})$`).test(step.name)) continue;
    const at = Date.now();
    const said = await Promise.all([dc, now].map(async (side) => { const w = worlds.get(side)!; await step.does(side, { ...w, next: () => ++w.at }); return side.quiet(step.ms); }));
    compare(step.name, "said", said[1]!, said[0]!);
    const [ours, theirs] = await Promise.all([dc.shows(), now.shows()]);
    for (const line of await dc.dump()) if (line.chat) unread.set(line.chat, line.unread);
    if (step.name === "our name") us = "Yo @ home";
    if (step.shown) meant.push(step.shown);
    compare(step.name, "shown", meant.reduce((all, f) => f(all), theirs).map(lineOf), ours.map(lineOf));
    say(`${step.name}: ${Date.now() - at} ms`);
  }
  if (!process.env.MAIL_STEP || process.env.MAIL_STEP === "crowd") await crowd();
})().catch((e) => right(false, `it stopped: ${e.stack}`));

writeFileSync(`${dir}/whatsapp-root.bin`, dc.wa.root); writeFileSync(`${dir}/whatsapp.txt`, `port ${dc.wa.port}\n`);
writeFileSync(`${dir}/ready.new`, ""); renameSync(`${dir}/ready.new`, `${dir}/ready`);
await Promise.race([story, wait(100_000).then(() => right(false, "it takes too long"))]);
for (const side of [dc, now]) wrongs.push(...side.wa.wrongs, ...side.post.wrongs.map((w) => `(${side.name}) ${w}`));
void dc.do("end", [...wrongs.slice(0, 40).map((w) => `WRONG ${w.slice(0, 1500)}`), `mail: ${rights} right, ${wrongs.length} wrong`].join("\n"));
