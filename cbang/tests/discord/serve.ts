// The demo's fake Discord behind a real TLS port, and a few ways to make it misbehave:
// POST /api/v9/test/NAME from the client does what `tricks` says.
import { writeFileSync } from "node:fs";
import { DEMO_TOKEN } from "../../../src/demo/env";
import { imageVariant, snowflake } from "../../../src/demo/data";
import { DemoDiscordServer, type FakeGatewaySocket } from "../../../src/demo/server";
import { Calls } from "../lib-call";
import { packed } from "../lib-gateway";
import { FakeInstagram } from "../lib-instagram";

const dir = process.argv[2]!;
const beatMs = Number(process.env.DC_TEST_BEAT_MS ?? 1000);
const server = new DemoDiscordServer({ latencyMs: 5, olderPageDelayMs: 5, anchorMs: Date.now() });
const world = server.world as any;
const instagram = new FakeInstagram(Date.now(), 60, process.env.DC_TEST_FAST ? { minDelayMs: 0, maxDelayMs: 30 } : {});
let deaf = false;               // heartbeats go unanswered
let refuse: Array<() => Response> = [];   // what the next requests for messages get
let connections = 0;
let missed = false;
const aways: boolean[] = [];    // what we were told of somebody being there, each time it changed
let line: (FakeGatewaySocket & { ws: any }) | null = null;

let firm = false;               // the next change of a mute is refused
let invites = 0, asked = 0;
const late = `/external/late-${Date.now()}`;       // dc keeps what it has had
const unjoined: string[] = world.guilds.flatMap((guild: any) => guild.threads.filter((each: any) => !each.member).map((each: any) => each.id));

const dm = world.directMessages[3];
const other = [...world.users.values()].find((user: any) => user.id === (dm.recipients?.[0]?.id));
const third: any = [...world.users.values()].find((user: any) => user.id !== other.id && user.id !== world.self.id && !world.guilds.some((guild: any) => guild.voiceStates.some((v: any) => v.userId === user.id)));
let counter = 0;
// voice messages: allowed as on most servers, but not in the first channel of the second one
const VOICE = 1n << 46n;
for (const guild of world.guilds) for (const role of guild.roles) role.permissions = (BigInt(role.permissions) | VOICE).toString();
const hushed = world.guilds[1].channels.find((channel: any) => channel.type === 0);
hushed.permission_overwrites = [...hushed.permission_overwrites, { id: world.guilds[1].id, type: 0, allow: "0", deny: VOICE.toString() }];
const elsewhere = 1438019511155691520n;        // a thread nobody told dc about; the one after it does not exist
let named = 0;
let asking = "";                // the message with the poll
const message = (channel: any, content: string) => ({
  id: snowflake(Date.now(), 7000 + counter++), channel_id: channel.id, type: 0, content, timestamp: new Date().toISOString(),
  author: { id: other.id, username: other.username, global_name: other.globalName, avatar: other.avatar },
  mentions: [], attachments: [], embeds: [],
});
const size = (n: number) => { const { width, height } = imageVariant(n); return { width, height }; };
const json = (body: unknown, status = 200) => Response.json(body, { status });
// the account's settings as the protobuf they are: field 11 has the presence, the custom status, and things of no concern to us
let settings = Buffer.from("0a0208055a390a080a066f6e6c696e6512220a116f66666c696e652064656d6f206d6f64651a04f09f8cb4210100000000000000", "hex");
settings = Buffer.concat([settings.subarray(0, 4), Buffer.from([0x5a, settings.length - 6 + 4]), settings.subarray(6), Buffer.from("1a020801", "hex")]);
// the slash commands of two apps; one of them is only for channels we are not in
const apps = { applications: [{ id: "900000000000000001", name: "Tune Box" }, { id: "900000000000000002", name: "Night Owl" }], application_commands: [
  { id: "900000000000000011", application_id: "900000000000000001", version: "7", type: 1, name: "play", description: "Play a song", options: [
    { type: 3, name: "song", description: "What to play", required: true, max_length: 40 }, { type: 4, name: "volume", description: "How loud", min_value: 1, max_value: 10 },
    { type: 5, name: "loop", description: "Again and again" }, { type: 6, name: "for", description: "Whose song" }, { type: 11, name: "cover", description: "Its picture", file_types: ["image"] }] },
  { id: "900000000000000012", application_id: "900000000000000001", version: "7", type: 1, name: "queue", description: "What comes next", options: [
    { type: 1, name: "show", description: "Show it" }, { type: 2, name: "sort", description: "Order it", options: [{ type: 1, name: "by", description: "By what", options: [
      { type: 3, name: "what", description: "Name or length", required: true, choices: [{ name: "Name", value: "name" }, { name: "Length", value: "length" }] }] }] }] },
  { id: "900000000000000013", application_id: "900000000000000001", version: "7", type: 1, name: "find", description: "Find a song", options: [{ type: 3, name: "title", description: "Its title", autocomplete: true }] },
  { id: "900000000000000014", application_id: "900000000000000002", version: "1", type: 1, name: "hoot", description: "Hoot", nsfw: true },
] };
const interact = (payload: any, files?: FormData) => {
  const { data } = payload;
  if (data.version !== data.application_command.version || !payload.session_id || !payload.nonce) return json({ message: "Invalid Form Body", code: 50035 }, 400);
  const typed = (options: any[]): string => options.map((o) => o.options ? `${o.name} ${typed(o.options)}` : o.type < 3 ? o.name : `${o.name}=${JSON.stringify(o.value)}`).join(" ");
  for (const { id, filename } of data.attachments) if ((files?.get(`files[${id}]`) as File | null)?.name !== filename) return json({ message: "A file is missing", code: 50035 }, 400);
  if (payload.type === 4) {
    const word = data.options.find((o: any) => o.focused).value;
    server.dispatch("APPLICATION_COMMAND_AUTOCOMPLETE_RESPONSE", { nonce: payload.nonce, choices: [{ name: `${word} in the rain`, value: `${word}-1` }, { name: `${word} at night`, value: `${word}-2` }] });
  } else if (typed(data.options).includes("nothing")) return json({ message: "This app did not answer", code: 10062 }, 404);
  else server.dispatch("MESSAGE_CREATE", message({ id: payload.channel_id }, `${data.name} ${typed(data.options)}`));
};
// What is wrong with a voice message, as Discord sees it and as RFC 3533 and 7845 say.
const spoken = async (payload: any, form: FormData): Promise<string> => {
  const [about, ...others] = payload.attachments ?? [];
  if (!about || others.length > 0 || payload.content) return "Voice messages are one file and nothing else";
  if (atob(about.waveform ?? "").length !== 256) return "A waveform has 256 bytes";
  const file = form.get("files[0]") as File;
  const bytes = Buffer.from(await file.arrayBuffer());
  let at = 0, pages = 0, samples = 0n;
  while (at < bytes.length) {
    if (bytes.toString("latin1", at, at + 4) !== "OggS" || bytes.readUInt32LE(at + 18) !== pages) return `No page ${pages}`;
    const sizes = bytes.subarray(at + 27, at + 27 + bytes[at + 26]!);
    const end = at + 27 + sizes.length + sizes.reduce((a, b) => a + b, 0);
    const page = Buffer.from(bytes.subarray(at, end));
    const sum = page.readUInt32LE(22);
    page.writeUInt32LE(0, 22);
    let crc = 0;
    for (const byte of page) { crc = (crc ^ (byte << 24)) >>> 0; for (let k = 0; k < 8; k++) crc = (crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1) >>> 0; }
    if (crc !== sum) return `The checksum of page ${pages}`;
    samples = page.readBigUInt64LE(6);
    if ((page[5] === 2) !== (pages === 0) || (page[5] === 4) !== (end === bytes.length)) return `The kind of page ${pages}`;
    at = end; pages++;
  }
  if (Math.abs(about.duration_secs - Number(samples - 312n) / 48000) > 0.001) return `It takes ${Number(samples - 312n) / 48000} s, not ${about.duration_secs}`;
  return file.name === "voice-message.ogg" && file.type === "audio/ogg" ? "" : "Its name or kind";
};
const calls: Calls = new Calls(world.self.id, (type, data) => server.dispatch(type, data), (channel) => world.guilds.flatMap((guild: any) => guild.voiceStates).filter((v: any) => v.channelId === channel).map((v: any) => v.userId));
let held_back: Promise<void> | undefined, let_go = () => {};         // the commands of a server's apps
const MAYA = "340120000000000001";
const refusal = (code: number) => () => new Response("for (;;);" + JSON.stringify({ data: {}, errors: [{ code, message: "no" }] }));
const tricks: Record<string, () => Response | Promise<Response> | void> = {
  "nothing": () => {},
  "ig-says": () => instagram.says(MAYA, "a fresh word"),
  "ig-verdict": () => instagram.says(MAYA, `complaints ${instagram.complaints.length}`),
  "ig-tokens": () => { instagram.dtsg = "NAcOther:17:1700000001"; instagram.lsd = "AVqOther"; },
  "ig-numbers": () => { instagram.ids.IGDThreadDetailQuery = "39768212509458799"; },
  "ig-down": () => { instagram.next.push(() => new Response("", { status: 503 })); },
  "ig-stranger": () => { instagram.next.push(() => new Response("", { status: 302, headers: { location: "https://www.instagram.com/accounts/login/?next=/" } })); },
  "ig-refuses": () => { instagram.next.push(refusal(1675004)); },
  "ig-loses": () => { instagram.next.push((name) => { instagram.lost = name; return new Response("", { status: 502 }); }); },
  "ig-reacts": () => { const t = instagram.find(MAYA)!; t.messages.at(-1)!.reactions = [{ emoji: "🔥", senderFbid: t.users[0]!.fbid }]; },
  "ig-unsends": () => { const t = instagram.find(MAYA)!; t.messages = t.messages.filter((m) => m.content.kind !== "text" || m.content.text !== "a fresh word"); },
  rings: () => calls.rings(dm.id, other.id),          // somebody calls us, gives up, comes, goes, ...
  over: () => calls.over(dm.id),
  comes: () => calls.comes(third.id),
  goes: () => calls.goes(third.id),
  moves: () => calls.moves(),
  forgets: () => calls.forgets(),
  breaks: () => calls.breaks(),
  kick: () => calls.kick(),
  shows: () => calls.shows(calls.call!.server.people[0]!.id, true),       // somebody in the call shows their screen, and ends it
  shuts: () => calls.shows(calls.call!.server.people[0]!.id, false),
  pauses: () => calls.pauses(true),
  goeson: () => calls.pauses(false),
  loses: () => calls.loses(),
  leaky: () => { calls.stream!.loses = 5; calls.stream!.swaps = 5; },
  gone: () => { calls.stream!.loses = 100; },
  tight: () => { if (calls.stream!.loses === 100) calls.stream!.forget(); calls.stream!.loses = 0; calls.stream!.swaps = 0; },
  showed: () => { const s = calls.stream; return json({ message: s ? `pictures ${s.pictures}, keys ${s.keys}, repeats ${s.repeats}, reports ${s.reports}, lost ${s.lost}, wrong ${s.wrong.length} ${s.wrong[0] ?? ""}` : "no stream" }, 400); },
  sees: async () => json({ message: await calls.shown?.tell(false) ?? "no stream" }, 400),
  decodes: async () => json({ message: await calls.shown?.tell(true) ?? "no stream" }, 400),       // what arrives of our own stream
  thin: () => { calls.shown!.loses = 8; },
  thick: () => { calls.shown!.loses = 0; },
  wantskey: () => calls.shown!.ask(false),
  wantsfull: () => calls.shown!.ask(true),
  forgetsus: () => { calls.shown!.stop(4006); },
  movesus: () => calls.unshow("stream_ended", true),
  refusesus: () => calls.unshow("unauthorized"),
  heard: () => json({ message: `heard ${calls.heard}, asked ${calls.asked}, rung ${calls.rung.length}, stopped ${calls.stopped.length}` }, 400),
  settings: () => json({ hex: settings.toString("hex") }),
  incoming: () => { const m = message(dm, "are you there?"); world.histories; server.dispatch("MESSAGE_CREATE", m); dm.last_message_id = m.id; },
  typing: () => server.dispatch("TYPING_START", { channel_id: dm.id, user_id: other.id, timestamp: Math.floor(Date.now() / 1000) }),
  cut: () => { missed = true; line?.ws.terminate(); },
  again: () => line?.deliver({ op: 7 }),
  garbled: () => { line?.ws.send(Buffer.from([7, 7, 0, 0, 255, 255])); },
  invalid: () => line?.deliver({ op: 9, d: false as any }),
  silent: () => { deaf = true; },
  slow: () => { refuse = [() => json({ message: "You are being rate limited.", retry_after: 0.3, global: false }, 429)]; },
  system: () => { refuse = [() => json({ message: "Invalid Form Body", code: 50035, errors: { message_reference: { _errors: [{ code: "REPLIES_CANNOT_REPLY_TO_SYSTEM_MESSAGE", message: "Cannot reply to a system message" }] } } }, 400)]; },
  forbid: () => { refuse = [() => json({ message: "Missing Access", code: 50001 }, 403)]; },
  broken: () => { refuse = [1, 2].map(() => () => new Response("<html>bad gateway</html>", { status: 502 })); },
  logout: () => line?.serverClose(4004, "Authentication failed."),
  away: () => json({ message: "away" + aways.map((each) => each ? " yes" : " no").join("") }, 400),
  acks: () => json({ message: `acks ${server.requests.filter((r) => r.endsWith("/ack")).length}, lines ${connections}` }, 400),
  holds: () => { held_back = new Promise((done) => { let_go = done; }); },
  lets: () => { let_go(); },
  nomute: () => { firm = true; },
  shapes: () => {                              // one message of each kind the histories lack
    const base = (content: string, more: object) => ({ ...message(dm, content), ...more });
    const call = base("", { type: 3 }) as any;
    call.call = { participants: [other.id, world.self.id], ended_timestamp: new Date(Date.parse(call.timestamp) + 65_500).toISOString() };
    for (const each of [
      base("", { type: 0, message_reference: { type: 1, message_id: history[0].id, channel_id: long.channel.id }, message_snapshots: [{ message: { content: "seen elsewhere", attachments: [], embeds: [] } }] }),
      base("a thread about it", { type: 18, message_reference: { type: 0, channel_id: wide.channel.id } }),
      base("", { type: 6, message_reference: { type: 0, message_id: history[0].id, channel_id: long.channel.id } }),
      call,
      base("to one that is gone", { type: 19, message_reference: { type: 0, message_id: "1", channel_id: dm.id }, referenced_message: null }),
      base("", {}),
      base("| what | n |\n|:--|--:|\n| one | 1 |\n| twelve | 12 |\n\nand **words** with <@" + world.self.id + ">", { mentions: [{ id: world.self.id, username: world.self.username, global_name: world.self.globalName }] }),
      base("```ts\nconst x = 1; // yes\n```", {}),
      base("", { sticker_items: [{ id: "123456", name: "hop", format_type: 3 }], attachments: [{ id: "77", filename: "notes.txt", size: 2048, url: "https://cdn.discordapp.com/attachments/1/77/notes.txt", content_type: "text/plain" }] }),
      base("the last of them", { reactions: [{ count: 2, me: false, emoji: { id: null, name: "🐋" } }, { count: 1, me: true, emoji: { id: null, name: "👍" } }] }),
    ]) { server.dispatch("MESSAGE_CREATE", each); dm.last_message_id = each.id; }
  },
  album: () => {                               // two pictures of one post
    const embeds = ["b%C3%A4r%20one", "%FFtwo"].map((name, i) => ({ type: "rich", url: "https://example.com/post", image: { url: `https://example.com/${name}.png`, proxy_url: `https://images-ext-1.discordapp.net/external/demo-${i}/a`, ...size(i) } }));
    server.dispatch("MESSAGE_CREATE", { ...message(dm, "two at once"), embeds });
  },
  lost: () => {                                // pictures that are not there; one of them comes later
    const attachments = [{ id: "78", filename: "lost.png", size: 2048, url: "https://cdn.discordapp.com/gone/lost.png", content_type: "image/png", width: 640, height: 480 }];
    server.dispatch("MESSAGE_CREATE", { ...message(dm, "nothing to see"), attachments, embeds: [{ type: "rich", image: { url: "https://example.com/late.png", proxy_url: `https://images-ext-1.discordapp.net${late}`, width: 640, height: 480 } }] });
  },
  markup: () => {                              // what Discord's markup can do, as people and bots write it
    const now = Math.floor(Date.now() / 1000);
    const room = world.guilds[0].channels.find((channel: any) => channel.type === 0);
    const say = (content: string, more: any = {}) => { const m = { ...message(dm, content), ...more }; server.dispatch("MESSAGE_CREATE", m); return m; };
    say("https://x.com/amara/status/1", { embeds: [{ type: "rich", url: "https://x.com/amara/status/1", author: { name: "Amara \\(@amara\\_s\\)" }, color: 0x1da0f2,
      description: "big trouble for posting this\\. had GPT 6\\.3 write \\*all\\* of it \\- see [\\#terminal](https://x.com/hashtag/terminal), **twice**", footer: { text: "X" } }] });
    say(`# Release day\n## What changed\n~~struck~~, __underlined__, _slanted_ and **bold ~~both~~**, but not snake_case_name or 2 * 3 * 4\n-# small print, <t:${now - 7200}:R>, <t:1618953630:D>\nsee <#${room.id}>, ask <@&1>, try </play now:900000000000000011> or [the guide](https://example.com/guide)`);
    say("> the first line of what somebody said, which is long enough that it has to be wrapped at least once here, and that is all of it\n> and a second\nno, really");
    say("the killer is ||the butler, says https://example.com/who||, and ||Zelda|| helped", { embeds: [{ type: "link", url: "https://example.com/who", title: "The butler did it" }] });
    const picture = say("look away", { attachments: [{ id: "79", filename: "SPOILER_end.png", size: 2048, url: "https://images-ext-1.discordapp.net/external/demo-3/end", content_type: "image/png", width: 640, height: 160 }] });
    say("did you see?", { type: 19, message_reference: { type: 0, message_id: picture.id, channel_id: dm.id }, referenced_message: { ...picture, content: "**who** did it: ||the butler|| \\*gasp\\*", attachments: [] } });
  },
  happens: () => {                             // things that happen in a server
    const say = (type: number, content: string, more: any = {}) => { const m = { ...message(dm, content), type, ...more }; server.dispatch("MESSAGE_CREATE", m); return m; };
    const joined = say(7, "", { reactions: [{ count: 3, me: false, emoji: { id: null, name: "👋" } }] });
    say(8, "3"); say(9, ""); say(6, "", { message_reference: { type: 0, message_id: joined.id, channel_id: dm.id } }); say(18, "where to meet", { message_reference: { type: 0, channel_id: wide.channel.id } });
    say(46, "", { embeds: [{ type: "poll_result", fields: [{ name: "poll_question_text", value: "Where shall we go?" }, { name: "victor_answer_text", value: "Lisbon" }, { name: "victor_answer_votes", value: "3" }, { name: "total_votes", value: "4" }] }] });
    say(77, ""); say(20, "", { flags: 128 });
    say(19, "welcome!", { message_reference: { type: 0, message_id: joined.id, channel_id: dm.id }, referenced_message: joined });
  },
  parts: () => {                               // what is no text: a poll, a voice message, an invitation, and an app's message put together of parts
    const say = (content: string, more: any = {}) => { const m = { ...message(dm, content), ...more }; server.dispatch("MESSAGE_CREATE", m); return m; };
    const about = (m: any, content: string) => say(content, { type: 19, message_reference: { type: 0, message_id: m.id, channel_id: dm.id }, referenced_message: m });
    const poll = say("", { poll: { question: { text: "Where shall we go?" }, layout_type: 1, allow_multiselect: false, expiry: new Date(Date.now() + 5 * 3600_000 + 60_000).toISOString(),
      answers: [{ answer_id: 1, poll_media: { text: "Lisbon", emoji: { id: null, name: "🌞" } } }, { answer_id: 2, poll_media: { text: "Oslo" } }], results: { is_finalized: false, answer_counts: [{ id: 1, count: 3, me_voted: true }, { id: 2, count: 1, me_voted: false }] } } });
    const voice = say("", { flags: 8192, attachments: [{ id: "81", filename: "voice-message.ogg", size: 9000, url: "https://cdn.discordapp.com/attachments/1/81/voice-message.ogg", content_type: "audio/ogg", duration_secs: 72.4, waveform: "AA==" }] });
    const invited = say("", { activity: { type: 1, party_id: "p1" }, application: { id: "5", name: "Chess" } });
    const image = (n: number) => ({ url: `https://example.com/${n}.png`, proxy_url: `https://images-ext-1.discordapp.net/external/demo-${n}/a`, ...size(n), content_type: "image/png" });
    const parts = say("", { flags: 32768, components: [{ type: 17, accent_color: 0xe04f5f, components: [
      { type: 10, content: "## Order 52\nships **today**, see [the list](https://example.com/list)" }, { type: 14, divider: true }, { type: 12, items: [{ media: image(1) }, { media: image(2) }] },
      { type: 13, file: { url: "https://cdn.discordapp.com/attachments/1/82/bill.pdf" }, name: "bill.pdf", size: 2048 },
      { type: 1, components: [{ type: 2, style: 5, label: "Track", url: "https://example.com/track" }, { type: 2, style: 4, label: "Cancel", custom_id: "a", emoji: { id: null, name: "✖" } }] },
      { type: 1, components: [{ type: 3, custom_id: "b", placeholder: "Reason", options: [] }] }] },
      { type: 17, spoiler: true, components: [{ type: 10, content: "it is a kettle" }] }] });
    asking = poll.id;
    about(poll, "Lisbon!"); about(voice, "louder"); about(invited, "in a minute"); about(parts, "finally");
  },
  votes: () => {                               // in the poll of `parts`, and in a new one
    const vote = (id: string, user: string, answer: number, taken = false) => server.dispatch(taken ? "MESSAGE_POLL_VOTE_REMOVE" : "MESSAGE_POLL_VOTE_ADD", { user_id: user, channel_id: dm.id, message_id: id, answer_id: answer });
    vote(asking, world.self.id, 1, true); vote(asking, other.id, 2); vote(asking, world.self.id, 2); vote(asking, world.self.id, 2);
    const poll = { question: { text: "Tea?" }, answers: [{ answer_id: 1, poll_media: { text: "Yes" } }, { answer_id: 2, poll_media: { text: "No" } }], expiry: null };
    const m = { ...message(dm, "before"), poll };
    server.dispatch("MESSAGE_CREATE", m); vote(m.id, other.id, 1); vote(m.id, third.id, 2); vote(m.id, third.id, 2, true);
    server.dispatch("MESSAGE_UPDATE", { ...m, content: "now decide" });
  },
  several: () => {                             // pictures of all shapes, one of them not of the shape that is said
    const attachments = [1, 8, 2].map((n) => ({ id: String(90 + n), filename: `${n}.png`, size: 2048, url: `https://images-ext-1.discordapp.net/external/demo-${n}/b`, content_type: "image/png", ...(n === 2 ? { width: 640, height: 640 } : size(n)) }));
    server.dispatch("MESSAGE_CREATE", { ...message(dm, "all of them"), attachments });
  },
  names: () => { const m = message(dm, `see <#${elsewhere}> and <#${elsewhere + 1n}>, or <#${elsewhere}>`); server.dispatch("MESSAGE_CREATE", m); },
  leave: () => { server.dispatch("GUILD_DELETE", { id: world.guilds[1].id }); },
};

// Whoever runs a server mutes, deafens or disconnects somebody.
function held(user: string, change: any): void {
  for (const guild of world.guilds) for (const v of guild.voiceStates) if (v.userId === user) {
    server.dispatch("VOICE_STATE_UPDATE", { guild_id: guild.id, user_id: user, session_id: "held", channel_id: "channel_id" in change ? change.channel_id : v.channelId, mute: !!change.mute, deaf: !!change.deaf, self_mute: v.selfMute, self_deaf: v.selfDeaf });
  }
}

class Line extends EventTarget {
  identified = false;
  readyState = 1;
  private send: (payload: unknown) => void;
  constructor(readonly ws: any) { super(); this.send = packed(ws); }
  deliver(payload: any): void {
    if (payload.t === "GUILD_MEMBER_LIST_UPDATE" && !this.lists(payload.d)) return;
    if (this.readyState === 1) this.send(payload);
  }
  // Member lists have the names Discord gives them, and none is sent a second time.
  private listed = new Set<string>();
  private lists(d: any): boolean {
    const guild = world.guilds.find((g: any) => g.id === d.guild_id)!;
    const open = [...guild.channels, ...guild.threads].find((c: any) => c.id === (server as any).openChannelId) as any;
    const channel = open?.parent_id && guild.threads.includes(open) ? guild.channels.find((c: any) => c.id === open.parent_id) as any : open;
    const rules = (channel?.permission_overwrites ?? []) as Array<{ id: string; allow?: string; deny?: string }>;
    const sees = (bits?: string) => (BigInt(bits ?? 0) & 1024n) !== 0n;
    const ours = rules.find((r) => r.id === guild.id);
    const everyone = guild.roles.find((r: any) => r.id === guild.id) as any;
    const all = sees(ours?.allow) || (!sees(ours?.deny) && sees(everyone?.permissions ?? "1024"));
    const words = rules.filter((r) => sees(r.allow) || sees(r.deny)).map((r) => (sees(r.allow) ? "allow:" : "deny:") + r.id).sort().join(",");
    d.id = all ? "everyone" : String(Bun.hash.murmur32v3(words, 0));
    const key = d.guild_id + d.id + JSON.stringify(d.ops[0]?.range);
    if (this.listed.has(key)) return false;
    this.listed.add(key);
    return true;
  }
  serverClose(code: number, reason: string): void { this.ws.close(code, reason); }
  close(): void { this.ws.close(); }
}

const web = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 60,               // seconds; making a GIF can take a while
  tls: { key: Bun.file(`${dir}/../../data/key.pem`), cert: Bun.file(`${dir}/../../data/cert.pem`) },
  async fetch(request, bun) {
    const url = new URL(request.url);
    const path = url.pathname;
    const host = request.headers.get("host") ?? "";
    if (host === "latency.discord.media") return json([{ region: "toronto", ips: ["127.0.0.1"] }, { region: "newark", ips: ["127.0.0.1"] }]);
    if (/^demo-\d+\./.test(host) && !/^\/\d+$/.test(path)) return new Response("", { status: 404 });         // a call's address has the channel in it
    if (host === "gateway.discord.gg" && url.search !== "?v=9&encoding=json&compress=zlib-stream") return new Response("", { status: 400 });
    if (request.headers.get("upgrade")) return bun.upgrade(request, { data: { voice: /^demo-/.test(host) ? calls.socket(host) : undefined } }) ? undefined : new Response("", { status: 400 });
    const [, called, how] = /\/channels\/(\d+)\/call\/(ring|stop-ringing)$/.exec(path) ?? [];
    if (called) { const { recipients } = JSON.parse(await request.text()); if (how === "ring") calls.ring(called, recipients); else { calls.stopped = recipients; calls.update(called, []); } return new Response(null, { status: 204 }); }
    if (path === late) return asked++ < 2 ? new Response("", { status: 404 }) : server.fetch(`https://${host}/external/demo-2/a`);          // first for the small one, then for the whole
    const other_place = await instagram.answer(request);
    if (other_place) return other_place;
    if (path === "/api/v9/gateway") return json({ url: "wss://gateway.discord.gg" });
    if (request.headers.get("host") === "discord.com" && request.headers.get("authorization") !== DEMO_TOKEN) return json({ message: "401: Unauthorized" }, 401);
    if (request.headers.get("host") === "discord.com" && request.headers.get("x-discord-timezone") !== Intl.DateTimeFormat().resolvedOptions().timeZone) return json({ message: "The wrong time zone" }, 400);
    if (path.startsWith("/api/v9/test/")) return tricks[path.slice(13)]!() ?? new Response(null, { status: 204 });
    if (request.method === "PATCH" && /\/messages\/\d+$/.test(path) && refuse.length > 0) return refuse.shift()!();
    if (path.startsWith("/api/v9/invites/")) {
      const joins = request.method === "POST";
      const about = Buffer.from(request.headers.get("x-context-properties") ?? "", "base64").toString();
      if (joins && !(about.includes('"location_channel_type":0') && (await request.json()).session_id && request.headers.get("referer")!.endsWith(path.slice(15)))) return json({ captcha_key: ["captcha-required"] }, 400);
      return json({ code: path.slice(16), guild: { id: "4242", name: "Kiln Club" }, channel: { id: "4243", type: 0, name: "general" } });
    }
    if (/\/messages$/.test(path) && refuse.length > 0) return refuse.shift()!();
    const [, thread, entered] = /\/channels\/(\d+)\/(thread-members\/@me|messages)$/.exec(path) ?? [];
    if (request.method === "POST" && unjoined.includes(thread!)) {        // nobody writes in a thread before they are in it
      if (entered === "messages") return json({ message: "Not in this thread" }, 403);
      unjoined.splice(unjoined.indexOf(thread!), 1);
      return new Response(null, { status: 204 });
    }
    const form = request.headers.get("content-type")?.startsWith("multipart/form-data");
    const body = request.method === "GET" || (request.method === "DELETE" && !request.headers.has("content-type")) ? undefined : form ? await request.formData() : await request.text();
    if (entered === "messages" && request.method === "POST" && body instanceof FormData) {
      const payload = JSON.parse(String(body.get("payload_json")));
      if (payload.flags === 8192) {
        const wrong = await spoken(payload, body);
        if (wrong) return json({ message: wrong, code: 50035 }, 400);
        const answer = await server.fetch(`https://discord.com${path}`, { method: "POST", body, headers: { authorization: DEMO_TOKEN } });
        const sent = (server as any).history(thread).at(-1);        // the news of it goes out in a moment
        sent.flags = 8192;
        Object.assign(sent.attachments[0], { duration_secs: payload.attachments[0].duration_secs, waveform: payload.attachments[0].waveform });
        return json({ ...(await answer.json()), flags: sent.flags, attachments: sent.attachments });
      }
    }
    if (/\/invites$/.test(path)) return invites++ === 0 ? json({ message: "Missing Permissions", code: 50013 }, 403) : json({ code: "sides" });
    if (firm && path.endsWith("/settings")) { firm = false; return json({ message: "Missing Access", code: 50001 }, 403); }
    const [, member] = /\/guilds\/\d+\/members\/(\d+)$/.exec(path) ?? [];
    if (member && request.method === "PATCH") held(member, JSON.parse(body as string));
    const [, which] = /\/v9\/channels\/(\d+)$/.exec(path) ?? [];
    if (request.method === "GET" && which === String(elsewhere)) return json({ id: which, type: 11, name: `kiln notes ${++named}`, guild_id: world.guilds[0].id, parent_id: world.guilds[0].channels.find((channel: any) => channel.type === 0).id });
    if (request.method === "GET" && which === String(elsewhere + 1n)) return json({ message: "Unknown Channel", code: 10003 }, 404);
    const [, doomed] = /\/v9\/channels\/(\d+)$/.exec(path) ?? [];
    if (doomed && request.method === "DELETE") { server.dispatch("CHANNEL_DELETE", { id: doomed }); return json({ id: doomed }); }
    if (body === "" && request.headers.has("content-type")) return json({ message: "The request body contains invalid JSON.", code: 50109 }, 400);
    if (path === "/api/v9/users/@me/settings-proto/1") {
      if (request.method === "PATCH") settings = Buffer.concat([settings.subarray(0, 4), Buffer.from(JSON.parse(body as string).settings, "base64")]);     // what is not named stays
      return json({ settings: settings.toString("base64") });
    }
    if (path.endsWith("/application-command-index")) { await held_back; return json(apps); }
    if (path === "/api/v9/interactions") return interact(JSON.parse(String(body instanceof FormData ? body.get("payload_json") : body)), body instanceof FormData ? body : undefined) ?? new Response(null, { status: 204 });
    return server.fetch(`https://${request.headers.get("host")}${path}${url.search}`, { method: request.method, body, headers: { "content-type": request.headers.get("content-type") ?? "", authorization: request.headers.get("authorization") ?? "" } });
  },
  websocket: {
    open(ws: any) {
      if (ws.data.voice !== undefined) { if (ws.data.voice) ws.data.voice.open(ws); else ws.close(4006, "Session is no longer valid."); return; }
      connections++;
      deaf = false;
      line = ws.data.line = new Line(ws) as any;
      server.attach(line!);
      line!.deliver({ op: 10, d: { heartbeat_interval: beatMs } });
    },
    message(ws: any, text: any) {
      if (ws.data.voice) { try { ws.data.voice.message(ws, text); } catch (e) { console.error("voice:", e); ws.close(4001); } return; }
      const payload = JSON.parse(String(text));
      if (payload.op === 2) calls.login();
      if (payload.op === 3 && payload.d.afk !== aways.at(-1)) aways.push(payload.d.afk);
      if (payload.op === 4) { calls.request(payload.d); return; }
      if (payload.op === 18 || payload.op === 21 || payload.op === 22) { calls.show(payload.op, payload.d); return; }
      if (payload.op === 19 || payload.op === 20) { calls.watch(payload.op, payload.d.stream_key); return; }
      if (payload.op === 13) { if (calls.inside.length > 0 && payload.d.channel_id === dm.id) calls.update(dm.id, [], "CALL_CREATE"); return; }
      if (payload.op === 40) { if (!deaf) ws.data.line.deliver({ op: 11 }); return; }
      if (payload.op === 6 && missed) { missed = false; ws.data.line.identified = true; const m = message(dm, "sent while you were away"); server.dispatch("MESSAGE_CREATE", m); dm.last_message_id = m.id; }
      server.handleClientPayload(ws.data.line, payload);
    },
    close(ws: any) { if (ws.data.voice !== undefined) { ws.data.voice?.close(ws); return; } ws.data.line.readyState = 3; server.detach(ws.data.line); },
  },
});

// what the client should find
const channels = world.guilds.flatMap((guild: any) => [...guild.channels, ...guild.threads]);
const long = [...channels].map((channel: any) => ({ channel, n: (server as any).history(channel.id)?.length ?? 0 })).filter((c) => c.n > 120).sort((a, b) => a.n - b.n)[0]!;
const history = (server as any).history(long.channel.id);
const wide = channels.map((channel: any) => ({ channel, messages: (server as any).history(channel.id) ?? [] })).filter((c) => c.messages.length > 220 && c.messages.length < 700).sort((a, b) => a.messages.length - b.messages.length)[0]!;
(server as any).pins.set(long.channel.id, [history.at(-1).id, history[0].id]);
// messages of other days; each says how its head should give the time, or that it has none
const quiet = world.directMessages.at(-1);
const at = (days: number, hour: number, minute: number) => { const d = new Date(); d.setDate(d.getDate() - days); d.setHours(hour, minute, 7, 0); return d; };
const said = (d: Date) => { const two = (n: number) => String(n).padStart(2, "0"); return `${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()}${d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const old = (server as any).history(quiet.id);
old.splice(0, old.length, ...([[400, 14, 50, true], [2, 23, 58, true], [1, 0, 1, true], [1, 0, 3, false], [1, 6, 36, true]] as const).map(([days, hour, minute, head]) => { const d = at(days, hour, minute); return { ...message(quiet, head ? said(d) : "joined"), id: snowflake(d.getTime(), 1), timestamp: d.toISOString() }; }));
writeFileSync(`${dir}/truth.txt`, Object.entries({
  port: web.port,
  servers: world.guilds.length,
  channels: channels.length + world.directMessages.length,
  directs: world.directMessages.length,
  roles: world.guilds.reduce((n: number, guild: any) => n + guild.roles.length, 0),
  muted: world.guilds.filter((guild: any) => guild.muted).length,
  mentions: [...world.mentionCounts.values()].reduce((a: number, b: number) => a + b, 0) + world.unreadDirectMessages.size,
  unread: world.unreadDirectMessages.size,
  voices: world.guilds.reduce((n: number, guild: any) => n + guild.voiceStates.length, 0),
  self: world.self.id,
  long: long.channel.id,
  count: long.n,
  last: history.at(-1).id,
  first: history[0].id,
  wide: wide.channel.id,
  middle: wide.messages[80].id,
  direct: dm.id,
  quiet: quiet.id,
  elsewhere,
  text: world.guilds[0].channels.find((channel: any) => channel.type === 0).id,
  someone: other.id,
  hushed: hushed.id,
  left: world.guilds[1].id,
  thread: unjoined[0], thread2: unjoined[1],
}).map(([name, value]) => `${name} ${value}\n`).join(""));
// addresses of pictures, one in a line: a large attachment and its size, a server's icon, an emoji's id,
// then of three GIFs: the still, its width and height, and where it moves; and of a video: its address, width and height
const pictures = channels.flatMap((channel: any) => (server as any).history(channel.id) ?? []).flatMap((m: any) => m.attachments ?? []).filter((a: any) => a.content_type === "image/png" && a.width > 700);
const iconed = world.guilds.find((guild: any) => guild.icon);
const gifs = channels.filter((channel: any) => channel.name === "gifs").flatMap((channel: any) => (server as any).history(channel.id));
const moves = "https://cdn.discordapp.com/attachments/1/4244/moves.webp";                // a WebP
const films = [
  ...gifs.flatMap((m: any) => m.embeds ?? []).filter((e: any) => e.type === "gifv").slice(0, 1).map((e: any) => [e.thumbnail.proxy_url, e.thumbnail.width, e.thumbnail.height, e.video.proxy_url]),
  ...gifs.flatMap((m: any) => m.attachments ?? []).filter((a: any) => /gif$/.test(a.filename)).slice(0, 1).map((a: any) => [a.url, a.width, a.height, a.url]),
  [moves, 160, 120, moves],
  ...channels.flatMap((channel: any) => (server as any).history(channel.id) ?? []).flatMap((m: any) => m.attachments ?? []).filter((a: any) => a.content_type === "video/mp4").slice(0, 1).map((a: any) => [a.url, a.width, a.height]),
].flat();
// by ImageMagick, which dc needs for these too: not every ffmpeg can write them
const strip = Bun.spawnSync(["sh", "-c", "ffmpeg -v error -f lavfi -i testsrc=s=160x120:r=12:d=1 -f gif pipe:1 | magick gif:- webp:-"]).stdout;
(server as any).uploads.set("4244", { bytes: Buffer.from(strip), contentType: "image/webp" });

writeFileSync(`${dir}/pictures.txt`, [pictures[0].url, pictures[0].width, pictures[0].height, `https://cdn.discordapp.com/icons/${iconed.id}/${iconed.icon}.png?size=64`, [...world.emojisById.keys()][0], ...films].join("\n") + "\n");
writeFileSync(`${dir}/token.txt`, DEMO_TOKEN);
writeFileSync(`${dir}/ready`, "1");
