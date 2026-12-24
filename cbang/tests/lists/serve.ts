// The phone and the server of tests/lists: a story in steps. Each step sends something, or tells the client to do
// something, and says how its lists are afterwards; what a piece of history means is taken from baileys. The client
// shows its lists (POST /test/look) until they are so.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { processHistoryMessage } from "@whiskeysockets/baileys/lib/Utils/history.js";
import { chatModificationToAppPatch } from "@whiskeysockets/baileys/lib/Utils/chat-utils.js";
import { PhoneOf, WhatsApp, child, type Line, type Node } from "../lib-whatsapp";
import { Account } from "../lib-whatsapp-lists";

const [dir, pid] = [process.argv[2]!, Number(process.argv[3])];
const phone = new PhoneOf(); const it = new Account(phone);
const NOW = Math.floor(Date.now() / 1000); const DAY = 86400;
const wrongs: string[] = []; let rights = 0;
const check = (ok: unknown, what: string) => { if (ok) rights++; else wrongs.push(what); };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

// ---- how it should be ----

type Chat = { ids: Map<string, number>; name: string; unread: number; last: number; archived: boolean; closed: boolean; timer: number; muted: number; pinned: boolean; here: number; place: number };
const chats = new Map<string, Chat>(); const people = new Map<string, { name?: string; notify?: string; verified?: string }>(); const pairs = new Map<string, string>();
let open = "", notice = "", picture = ""; let odd = 0;
const one = (jid: string) => { const [user, server] = jid.split("@"); const bare = `${user!.split(":")[0]}@${server === "c.us" ? "s.whatsapp.net" : server}`; return pairs.get(bare) ?? bare; };
const chat = (jid: string) => { jid = one(jid); if (!chats.has(jid)) chats.set(jid, { ids: new Map(), name: "", unread: 0, last: 0, archived: false, closed: false, timer: -1, muted: 0, pinned: false, here: 0, place: 0 }); return chats.get(jid)!; };
const person = (jid: string) => { jid = one(jid); if (!people.has(jid)) people.set(jid, {}); return people.get(jid)!; };
function pair(lid: string, pn: string) {
  if (pairs.get(lid)) return;
  pairs.set(lid, pn);
  const was = people.get(lid); if (was) { people.delete(lid); people.set(pn, { ...was, ...people.get(pn) }); }
  const from = chats.get(lid); if (!from) return;
  chats.delete(lid);
  if (!chats.has(pn)) { chats.set(pn, from); return; }
  const into = chats.get(pn)!; for (const [id, at] of from.ids) into.ids.set(id, at);
  into.last = Math.max(into.last, from.last); into.unread = Math.max(into.unread, from.unread); into.pinned ||= from.pinned; into.muted ||= from.muted; if (into.timer < 0) into.timer = from.timer;
}
const called = (jid: string) => { const p = people.get(jid); const c = chats.get(jid); const user = jid.split("@")[0]!; return p?.name || p?.notify || p?.verified || c?.name || (jid.endsWith("@s.whatsapp.net") ? `+${user}` : user); };
const listed = (c: Chat) => !c.archived && c.last > 0;
function lists() {
  const all = [...chats].filter(([, c]) => listed(c) || false);
  const key = (c: Chat) => Math.max(c.last, c.here);
  all.sort(([, a], [, b]) => a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : (a.pinned && a.place - b.place) || key(b) - key(a));
  return [...all.map(([jid, c]) => `row ${jid} ${+c.pinned} ${+!!c.muted} ${c.unread} ${called(jid)}`),
    ...[...chats].map(([jid, c]) => `chat ${jid} ${c.unread} ${c.last} ${c.ids.size} ${+c.archived} ${+c.closed} ${c.timer} ${c.muted}`).sort(),
    ...(open ? [`open ${one(open)}`] : []), `notice ${notice}`, ...(picture ? [`picture ${picture}`] : []), `odd ${odd}`, "wait 0"];
}

// ---- what is said ----

let n = 0;
type Said = { id: string; at: number; mine?: boolean; from?: string; to?: string; business?: string };
const said = (at: number, more: Partial<Said> = {}): Said => ({ id: `3EB0${(++n).toString(16).toUpperCase().padStart(12, "0")}`, at, ...more });
const web = (jid: string, m: Said) => ({ message: { key: { remoteJid: jid, fromMe: !!m.mine, id: m.id, ...(m.from ? { participant: m.from } : {}) }, messageTimestamp: m.at,
  ...(m.business ? { messageStubType: 129, messageStubParameters: [m.business] } : { message: { conversation: `words of ${m.id}` } }), ...(m.to ? { userReceipt: [{ userJid: m.to }] } : {}) } });
const all: Array<{ jid: string; m: Said }> = [];                      // what the phone has
const keeps = (jid: string, list: Said[]) => { for (const m of list) if (!m.business && !all.some((x) => x.m === m)) all.push({ jid, m }); };
const has = (jid: string) => all.filter((x) => one(x.jid) === one(jid)).map((x) => x.m).sort((a, b) => a.at - b.at);
const conversation = (id: string, list: Said[], more: proto.IConversation | Record<string, unknown> = {}) => (keeps(id, list), { id, messages: list.map((m) => web(id, m)), ...more }) as any;

let line: Line | null = null;
const tell = (content: Uint8Array) => line!.send({ tag: "x-phone", attrs: {}, content });

// What baileys makes of a piece, put into our lists as dc is to do it.
function understood(piece: any) {
  const bytes = proto.HistorySync.encode(piece).finish(); const old = piece.syncType === 6;
  const all = proto.HistorySync.decode(bytes).conversations; const known = new Set([...chats.keys()]);
  const made = processHistoryMessage(proto.HistorySync.decode(bytes));
  for (const p of made.lidPnMappings) pair(p.lid, p.pn);
  const mine = (jid: string) => /@(s\.whatsapp\.net|lid|g\.us)$/.test(jid);
  for (const c of made.contacts as any[]) {
    if (!mine(c.id)) continue;
    if (c.id.endsWith("@g.us")) { if (c.name && !(old && chat(c.id).name)) chat(c.id).name = c.name; }
    else { if (c.name && !(old && person(c.id).name)) person(c.id).name = c.name; if (c.notify) person(c.id).notify = c.notify; if (c.verifiedName) person(c.id).verified = c.verifiedName; }
  }
  for (const c of made.chats as any[]) {
    if (!mine(c.id)) continue;
    const fresh = !known.has(one(c.id)); const o = chat(c.id);
    for (const { message: m } of all.find((x) => x.id === c.id)!.messages as any[]) if (m.message) { o.ids.set(m.key.id, Number(m.messageTimestamp)); o.last = Math.max(o.last, Number(m.messageTimestamp)); }
    if (old) continue;
    o.last = Math.max(o.last, Number(c.lastMessageRecvTimestamp || c.lastMsgTimestamp || c.conversationTimestamp || 0));
    if (c.unreadCount != null && Object.hasOwn(c, "unreadCount") && (fresh || piece.syncType === 0)) o.unread = c.unreadCount;
    if (Object.hasOwn(c, "readOnly")) o.closed = !!c.readOnly;
    if (Object.hasOwn(c, "ephemeralExpiration")) o.timer = c.ephemeralExpiration;
    if (Object.hasOwn(c, "archived")) o.archived = !!c.archived;
    if (Object.hasOwn(c, "pinned")) o.pinned = c.pinned > 0;
    if (Object.hasOwn(c, "muteEndTime")) o.muted = Number(c.muteEndTime) < 0 ? -1 : Number(c.muteEndTime) > 0 ? 1 : 0;
  }
}
async function piece(p: any, how = {}) { understood(p); tell(await it.history(p, how)); }

// What the phone has of a chat, and how it answers when it is asked for more: with silence for some messages.
const silent = new Set<string>(); const questions: string[] = [];
async function asked(node: Node) {
  const m = proto.Message.ProtocolMessage.decode(node.content); const q = m.peerDataOperationRequestMessage!.historySyncOnDemandRequest!;
  // as baileys' fetchMessageHistory and sendPeerDataOperationMessage make it
  const theirs = proto.Message.ProtocolMessage.encode({ peerDataOperationRequestMessage: { historySyncOnDemandRequest: { chatJid: q.chatJid, oldestMsgFromMe: q.oldestMsgFromMe, oldestMsgId: q.oldestMsgId, oldestMsgTimestampMs: q.oldestMsgTimestampMs, onDemandMsgCount: q.onDemandMsgCount }, peerDataOperationRequestType: 3 }, type: 16 } as any).finish();
  check(Buffer.from(theirs).equals(Buffer.from(node.content)), "the question to the phone");
  const list = has(q.chatJid!); const from = list.find((x) => x.id === q.oldestMsgId!);
  check(from && from.at * 1000 === Number(q.oldestMsgTimestampMs) && !!from.mine === q.oldestMsgFromMe && q.onDemandMsgCount! > 0 && q.onDemandMsgCount! <= 50, "which messages it asks for");
  const at = list.indexOf(from!); questions.push(`${at}`);
  if (silent.has(from!.id)) return;
  await wait(30);
  await piece({ syncType: 6, conversations: [conversation(q.chatJid!, list.slice(Math.max(0, at - q.onDemandMsgCount!), at).reverse())] }, { request: node.attrs.id });
}

const notified: Record<string, { ready: () => boolean }> = {};
function notify(node: Node) { line!.send(node); }
// Whether it was acknowledged, as baileys does it.
const acked = (node: Node) => line!.all.some((a) => a.tag === "ack" && JSON.stringify(Object.entries(a.attrs).sort()) === JSON.stringify(Object.entries({ id: node.attrs.id!, to: node.attrs.from!, class: "notification", ...(node.attrs.participant ? { participant: node.attrs.participant } : {}), type: node.attrs.type! }).sort()));
let numbers = 100; let jons = 0;
const group = (id: string, inner: Node, by = MIA): Node => ({ tag: "notification", attrs: { from: id, type: "w:gp2", id: `${++numbers}`, participant: by, t: `${NOW}` }, content: [inner] });
const asks = (xmlns: string) => line!.all.filter((x) => x.tag === "iq" && x.attrs.xmlns === xmlns);

// ---- the story ----

const [MIA, JON, ANA, BOB, SHOP, NEW] = ["491700000001", "491700000002", "491700000003", "491700000004", "491700000005", "491700000006"].map((x) => `${x}@s.whatsapp.net`) as [string, string, string, string, string, string];
const [ANA_LID, BOB_LID, EVE_LID] = ["88000000000003@lid", "88000000000004@lid", "88000000000009@lid"] as const; const [CLIMB, WORK, TRIP] = ["120363000000000001@g.us", "120363000000000002@g.us", "120363000000000003@g.us"] as const;
const many = (count: number, from: number, step: number, more: (i: number) => Partial<Said> = (i) => ({ mine: i % 3 === 0 })) => Array.from({ length: count }, (_, i) => said(from + i * step, more(i)));

type Step = { what: string; does: () => Promise<string | void>; until?: () => boolean; then?: () => void };
const story: Step[] = [
  { what: "the first piece of history, and all that the devices have told each other", does: async () => {
    it.props = { "9666": "0" };
    await it.set({ contact: { fullName: "Jon Berg", firstName: "Jon" } }, JON); person(JON).name = "Jon Berg";
    await it.set({ contact: { fullName: "Eve", lidJid: undefined } }, BOB_LID); person(BOB_LID).name = "Eve";
    await it.set({ mute: -1 }, CLIMB); await it.set({ mute: Date.now() + 3600_000 }, JON);
    for (const jid of [MIA, WORK]) await it.set({ pin: true }, jid);
    await it.set({ archive: true, lastMessages: [] }, SHOP); await it.set({ pin: false }, WORK);
    tell(it.share());
    const list = many(20, NOW - 2 * DAY, 300);
    await piece({ syncType: 0, conversations: [
      conversation(MIA, list.reverse(), { unreadCount: 2, name: "Mia" }),
      conversation(JON, many(3, NOW - 5 * DAY, 60).reverse(), { unreadCount: 0, ephemeralExpiration: 604800 }),
      conversation(ANA_LID, many(4, NOW - 3 * DAY, 60).reverse(), { displayName: "Ana", pnJid: ANA, unreadCount: 1 }),
      conversation(BOB_LID, [said(NOW - 4 * DAY, { mine: true, to: BOB }), said(NOW - 4 * DAY - 50)], { unreadCount: 0 }),
      conversation(EVE_LID, [said(NOW - 9 * DAY)]),
      conversation(SHOP, [said(NOW - 60), said(NOW - 70, { business: "The Shop" })]),
      conversation(CLIMB, many(10, NOW - DAY, 60, (i) => i % 4 === 0 ? { mine: true } : { from: i % 2 ? ANA_LID : JON }).reverse(), { name: "Climbing", unreadCount: 7, pinned: 0 }),
      conversation(WORK, [], { name: "Work", conversationTimestamp: NOW - 20 * DAY }),
      conversation("status@broadcast", [said(NOW, { from: JON })]), conversation("120363999@newsletter", [said(NOW)]),
      conversation(NEW, []),
    ] });
    chat(CLIMB).muted = -1; chat(JON).muted = 1; chat(MIA).pinned = true; chat(SHOP).archived = true;
  }, then: () => {
    check(asks("w:sync:app:state")[0]!.content[0].content.map((c: Node) => `${c.attrs.name} ${c.attrs.version} ${c.attrs.return_snapshot}`).join() === "critical_block 0 true,critical_unblock_low 0 true,regular_high 0 true,regular_low 0 true,regular 0 true", "what the first question for the app state asks for");
    check(it.got.length === 4 && it.got.every((p) => it.files.has(p)), `the files that were got: ${it.got.length}`);
  } },
  { what: "names, and more of the same chats", does: async () => {
    await piece({ syncType: 4, pushnames: [{ id: EVE_LID, pushname: "eve ✨" }, { id: MIA, pushname: "mimi" }, { id: ANA, pushname: "ana" }] } as any, { inline: true });
    await piece({ syncType: 3, conversations: [conversation(MIA, many(60, NOW - 9 * DAY, 500).reverse(), { unreadCount: 50 }), conversation(ANA, many(5, NOW - 6 * DAY, 60).reverse())] });
    tell(await it.history({ syncType: 2, conversations: [conversation(NEW, [said(NOW)])] } as any));      // the full history is not taken, as now
  } },
  { what: "a LID turns out to be somebody we know", does: async () => {
    await piece({ syncType: 5, conversations: [], phoneNumberToLidMappings: [{ lidJid: EVE_LID, pnJid: NEW }] } as any);
  } },
  ...((): Step[] => { let node: Node; let got = 0; return [{ what: "other devices change chats", does: async () => {
    await it.set({ archive: false, lastMessages: [] }, SHOP); await it.set({ pin: true }, ANA); await it.set({ pin: false }, MIA); await it.set({ markRead: true, lastMessages: [] }, MIA, true); await it.set({ markRead: false, lastMessages: [] }, JON);
    chat(SHOP).archived = false; chat(ANA).pinned = true; chat(MIA).pinned = false; chat(MIA).unread = 0; chat(JON).unread = 1; got = asks("w:sync:app:state").length;
    notify(node = it.tell("regular_low"));
  }, until: () => acked(node), then: () => { check(asks("w:sync:app:state").length === got + 3, "five patches, two at a time"); } }]; })(),
  { what: "muted here", does: async () => { chat(ANA).muted = -1; return `mute ${ANA}`; }, until: () => mutes.length === 1, then: () => {
    const theirs: any = chatModificationToAppPatch({ mute: -1 }, ANA);
    check(JSON.stringify(mutes[0]!.index) === JSON.stringify(theirs.index) && mutes[0]!.action.muteAction.muted === true && Number(mutes[0]!.action.muteAction.muteEndTimestamp) === -1 && Math.abs(Number(mutes[0]!.action.timestamp) - Date.now()) < 5000, "what is told of it");
  } },
  { what: "and on again", does: async () => { chat(ANA).muted = 0; return `unmute ${ANA}`; }, until: () => mutes.length === 2, then: () => { check(mutes[1]!.action.muteAction.muted === false && mutes[1]!.action.muteAction.muteEndTimestamp == null, "what is told of that"); } },
  { what: "muting is refused", does: async () => { it.refuse = 2; notice = "Failed to mute Mia."; return `mute ${MIA}`; }, until: () => it.refuse === 1 },
  { what: "and on again too", does: async () => { it.refuse = 1; notice = "Failed to unmute Jon Berg."; return `unmute ${JON}`; }, until: () => it.refuse === 0 },
  ...((): Step[] => { let node: Node; return [
    { what: "a change under a key that we have not got", does: async () => { it.rekey(); await it.set({ mute: -1 }, MIA); notify(node = it.tell("regular_high")); }, until: () => acked(node) },
    { what: "the key comes", does: async () => { chat(MIA).muted = -1; tell(it.share(it.key)); } }]; })(),
  ...((): Step[] => { let node: Node; return [{ what: "cut off while the lists change, and said again", does: async () => {
    it.silent = true; const was = asks("w:sync:app:state").length; await it.set({ archive: true, lastMessages: [] }, SHOP); chat(SHOP).archived = true; notify(node = it.tell("regular_low"));
    while (asks("w:sync:app:state").length === was) await wait(20);
    check(!acked(node), "acknowledged before it is done"); it.silent = false; const old = line!; old.cut(); while (line === old) await wait(20); await wait(100); notify(node);
  }, until: () => acked(node) }, { what: "and back out of the archive", does: async () => { await it.set({ archive: false, lastMessages: [] }, SHOP); chat(SHOP).archived = false; notify(node = it.tell("regular_low")); }, until: () => acked(node) }]; })(),
  { what: "groups", does: async () => {
    it.groups.set(CLIMB, { subject: "Climbing on Friday", members: [MIA, JON], ephemeral: 86400 }); it.groups.set(WORK, { subject: "Work", members: [MIA] }); it.groups.set(TRIP, { subject: "Nobody has written here", members: [MIA] });
    line!.send({ tag: "ib", attrs: { from: "@s.whatsapp.net" }, content: [{ tag: "dirty", attrs: { type: "groups" } }] });
    chat(CLIMB).name = "Climbing on Friday"; chat(CLIMB).timer = 86400; chat(WORK).timer = 0;
  }, until: () => asks("urn:xmpp:whatsapp:dirty").length === 1 },
  ...((): Step[] => { const all: Node[] = []; const say = (node: Node) => { all.push(node); notify(node); }; const us = one(phone.jid); return [{ what: "groups change", does: async () => {
    say(group(CLIMB, { tag: "subject", attrs: { subject: "Climbing", s_t: `${NOW}` } })); say(group(CLIMB, { tag: "not_ephemeral", attrs: {} })); say(group(WORK, { tag: "ephemeral", attrs: { expiration: "7776000" } }));
    say(group(CLIMB, { tag: "remove", attrs: {}, content: [{ tag: "participant", attrs: { jid: JON } }] })); say(group(WORK, { tag: "remove", attrs: {}, content: [{ tag: "participant", attrs: { jid: us } }] }));
    say(group(TRIP, { tag: "create", attrs: {}, content: [{ ...it.group(TRIP), attrs: { ...it.group(TRIP).attrs, creation: `${NOW - 30}`, subject: "Trip" } }] }));
    say({ tag: "notification", attrs: { from: MIA, type: "x-unknown", id: "77" } });
    chat(CLIMB).name = "Climbing"; chat(CLIMB).timer = 0; chat(WORK).timer = 7776000; chat(WORK).closed = true; chat(TRIP).name = "Trip"; chat(TRIP).last = NOW - 30; chat(TRIP).timer = 0;
  }, until: () => all.every(acked) }, { what: "back in one, by our LID", does: async () => {
    say(group(WORK, { tag: "add", attrs: {}, content: [{ tag: "participant", attrs: { jid: phone.lid.replace(/:\d+/, "") } }] })); chat(WORK).closed = false; chat(WORK).last = NOW;
  }, until: () => all.every(acked) }]; })(),
  { what: "a picture", does: async () => { it.pictures.set(ANA, Buffer.from("not really one")); picture = `o https://pps.whatsapp.net/v/t61.24694-24/${ANA.split("@")[0]}.jpg?stp=dst-jpg_s96x96`; return `picture ${ANA}`; }, then: () => {
    for (const q of asks("w:profile:picture")) check(JSON.stringify([q.attrs, q.content]) === JSON.stringify([{ target: q.attrs.target, to: "@s.whatsapp.net", type: "get", xmlns: "w:profile:picture", id: q.attrs.id }, [{ tag: "picture", attrs: { type: "preview", query: "url" } }]]), "the question for a picture");
    check(asks("w:profile:picture").some((q) => q.attrs.target === ANA), "that it is asked for");
  } },
  { what: "none", does: async () => { picture = "x There is no picture."; return `picture ${JON}`; } },
  { what: "one that was taken away is not asked for", does: async () => { picture = "none"; notify({ tag: "notification", attrs: { from: JON, type: "picture", id: "801", t: `${NOW}` }, content: [{ tag: "delete", attrs: { jid: JON } }] }); await wait(400); jons = asks("w:profile:picture").filter((q) => q.attrs.target === JON).length; return `picture ${JON}`; }, then: () => { check(asks("w:profile:picture").filter((q) => q.attrs.target === JON).length === jons, "asked for a picture that was taken away"); } },
  { what: "somebody writes: it goes to the top", does: async () => { chat(JON).last = NOW + 5; chat(JON).unread++; return `live ${JON} ${NOW + 5} 0`; } },
  { what: "read", does: async () => { chat(JON).unread = 0; return `seen ${JON}`; } },
  { what: "pinned here, last of the pinned ones", does: async () => { chat(CLIMB).pinned = true; chat(ANA).place = 1; chat(CLIMB).place = 2; return `pin ${CLIMB}`; } },
  { what: "unpinned here, an old chat goes to the top of the others, not to the bottom", does: async () => { chat(ANA).pinned = false; chat(ANA).here = NOW + 6; return `pin ${ANA}`; } },
  // it has the newest message of a hundred, those of long ago, and nothing between
  { what: "a chat with a hole in it is opened", does: async () => {
    const list = [...many(40, NOW - 200 * DAY, 900), ...many(100, NOW - 20 * DAY, 4000)]; keeps(BOB, list);
    await piece({ syncType: 3, conversations: [conversation(BOB, [list.at(-1)!, ...list.slice(20, 40).reverse()])] });
    await wait(500); open = BOB; return `patience - 1500 60000\nopen ${BOB}`;
  }, until: () => has(BOB).every((m) => chat(BOB).ids.has(m.id)), then: () => { check(questions[0] === "139", `asked by the newer side of the hole first: ${questions.splice(0)}`); } },
  { what: "nothing is before that", does: async () => { return `older ${BOB}`; } },
  { what: "a chat of which much is only on the phone", does: async () => { const list = many(400, NOW - 300 * DAY, 3600); keeps(MIA, list); await piece({ syncType: 3, conversations: [conversation(MIA, list.slice(300).reverse())] }); open = ""; return "leave"; } },
  { what: "older ones, when wanted", does: async () => `older ${MIA}`, until: () => chat(MIA).ids.size === 80 + 150 },
  { what: "the phone is silent", does: async () => { silent.add(has(MIA).find((m) => chat(MIA).ids.has(m.id))!.id); return `older ${MIA}`; } },
  // several came while we were away, and only the last is known; the phone does not know our own newest one
  { what: "a hole after the newest", does: async () => {
    const news = many(70, NOW - DAY, 60, (i) => i === 69 ? { mine: true } : {}); keeps(BOB, news); silent.add(news[69]!.id); questions.length = 0;
    await piece({ syncType: 3, conversations: [conversation(BOB, [news[69]!, news[68]!])] }); await wait(400); open = BOB; return `open ${BOB}`;
  }, until: () => has(BOB).every((m) => chat(BOB).ids.has(m.id)) },
  { what: "it ends in the middle of the history", does: async () => {
    open = ""; const list = Array.from({ length: 300 }, (_, i) => conversation(`4915${1000000 + i}@s.whatsapp.net`, many(30, NOW - (i + 40) * DAY, 60).reverse(), { name: `Friend ${i}`, unreadCount: i % 3 }));
    await piece({ syncType: 3, conversations: list }); await wait(120); return "leave\nrestart";
  } },
  { what: "logged out", does: async () => { chats.clear(); people.clear(); return "logout"; }, until: () => true },
];
// With LISTS_BIG=CHATS only a lot of history comes, to see with `tools/cbang perf` how long ticks take then.
if (process.env.LISTS_BIG) story.splice(0, story.length, { what: "a lot of history", does: async () => {
  tell(it.share());
  const list = Array.from({ length: Number(process.env.LISTS_BIG) }, (_, i) => conversation(i % 5 ? `4915${1000000 + i * 7919 % 900000}@s.whatsapp.net` : `12036${10000000000 + i}@g.us`, many(100, NOW - (i * 7 % 300) * DAY - 9000 - i, 60, (k) => i % 5 ? { mine: k % 3 === 0 } : { from: `4915${1000000 + k}@s.whatsapp.net` }).reverse(), { name: `Friend ${i}`, unreadCount: i % 3 }));
  for (let i = 0; i < list.length; i += 200) await piece({ syncType: i ? 3 : 0, conversations: list.slice(i, i + 200) });
} });
const mutes: Array<{ action: any; index: string[] }> = []; it.changed = (action, index) => { mutes.push({ action, index }); };

// ---- the server ----

async function serve(each: Line) {
  line = each;
  const send = (tag: string, attrs: Record<string, string>, content?: Node[]) => each.send({ tag, attrs, ...(content ? { content } : {}) });
  send("success", { t: String(Math.floor(Date.now() / 1000)), lid: phone.lid });
  send("ib", { from: "@s.whatsapp.net" }, [{ tag: "offline", attrs: { count: "0" } }]);
  for (;;) {
    const node = await each.hear(() => true, "anything", 1e9).catch(() => null);
    if (!node) return;
    if (node.tag === "x-peer") { void asked(node).catch((e) => wrongs.push(`a question to the phone: ${e.stack}`)); continue; }
    if (node.tag !== "iq" || !node.attrs.id || node.attrs.type === "result") continue;
    if (child(node, "remove-companion-device")) { send("stream:error", { code: "401" }, [{ tag: "conflict", attrs: { type: "device_removed" } }]); each.end(); return; }
    if (child(node, "count")) { each.answer(node, [{ tag: "count", attrs: { value: "100" } }]); continue; }
    if (child(node, "digest")) { each.answer(node, [{ tag: "digest", attrs: {}, content: [] }]); continue; }
    try {
      const a = await it.answer(node);
      if (typeof a === "number") each.send({ tag: "iq", attrs: { from: "@s.whatsapp.net", type: "error", id: node.attrs.id }, content: [{ tag: "error", attrs: { code: `${a}`, text: "no" } }] });
      else if (a !== "silence") each.answer(node, a ?? []);
    } catch (e: any) { wrongs.push(`${node.attrs.xmlns}: ${e.stack}`); each.answer(node, []); }
  }
}

let at = -1; let since = 0; let doing = false; let calm = 0; let failed = 0;
async function look(body: Buffer): Promise<string> {
  if (doing || !line) return "wait";
  const step = story[at];
  if (step) {
    const got = body.toString().split("\n").filter(Boolean); const rows = got.filter((x) => !x.startsWith("chat ")); const shown = [...rows.filter((x) => x.startsWith("row ")), ...got.filter((x) => x.startsWith("chat ")).sort(), ...rows.filter((x) => !x.startsWith("row "))];
    const want = lists(); const same = shown.join("\n") === want.join("\n") && (step.until?.() ?? true);
    if (same) calm++; else calm = 0;                                  // and it stays so
    if (calm < 3 && Date.now() - since < (process.env.LISTS_BIG ? 9000 : 7000)) return "wait";
    check(same, `${step.what}:${want.filter((x) => !shown.includes(x)).slice(0, 6).map((x) => `\n  not there: ${x}`).join("")}${shown.filter((x) => !want.includes(x)).slice(0, 6).map((x) => `\n  but:       ${x}`).join("")}${same || shown.join() !== want.join() ? shown.slice().sort().join() === want.slice().sort().join() ? `\n  another order: ${shown.filter((x) => x.startsWith("row ")).slice(0, 12).join(", ")}` : "" : `\n  ${step.until}`}`);
    try { step.then?.(); } catch (e: any) { wrongs.push(`${step.what}: ${e.message}`); }
    process.stderr.write(`${Date.now() - since} ms  ${step.what}\n${same ? "" : `wanted\n${want.join("\n")}\ngot\n${shown.join("\n")}\nheard\n${line.all.slice(-12).map((x) => `${x.tag} ${JSON.stringify(x.attrs)}`).join("\n")}\n`}`);
    if (!same && ++failed > 0) at = 1e9;                               // what follows would only be wrong because of that
  }
  at++; calm = 0;
  if (!story[at]) { check(it.wrongs.length === 0 && wa.wrongs.length === 0, [...it.wrongs, ...wa.wrongs].join("\n")); return `end${wrongs.map((w) => `WRONG ${w}\n`).join("")}lists: ${rights} right, ${wrongs.length} wrong`; }
  doing = true;
  try { return `${(await story[at]!.does()) ?? ""}\n`; } catch (e: any) { wrongs.push(`${story[at]!.what}: ${e.stack}`); return "\n"; } finally { doing = false; since = Date.now(); }
}

const wa = new WhatsApp({ key: readFileSync(`${dir}/../../data/key.pem`), cert: readFileSync(`${dir}/../../data/cert.pem`) }, async (each) => { await (each.payload.devicePairingData ? phone.link(each) : serve(each)); });
wa.other = (path, body) => path === "/test/scan" ? (phone.code = body.toString(), "") : path === "/test/look" ? look(body) : it.file(path);
await wa.listen();
writeFileSync(`${dir}/whatsapp-root.bin`, wa.root);
writeFileSync(`${dir}/whatsapp.tmp`, `port ${wa.port}\nkey ${Buffer.from(wa.root).toString("base64")}\n`); renameSync(`${dir}/whatsapp.tmp`, `${dir}/whatsapp.txt`);
setInterval(() => { try { process.kill(pid, 0); } catch { process.exit(); } }, 500);
