// Pictures, films, voice messages and other files in WhatsApp's chats: ours against those of the current client's library,
// those of others from a server that has them, no longer has them, or has something else.
import { execFileSync } from "node:child_process";
import { createCipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { Dc, Now, wait, type Side } from "../lib-whatsapp-sides";
import { child, type Node } from "../lib-whatsapp";

const dir = process.argv[2]!, data = resolve(dir, "../../data"), tls = { key: readFileSync(`${data}/key.pem`), cert: readFileSync(`${data}/cert.pem`) };
const GROUP = "120363000000000001@g.us", MIKA = "4917600000001@s.whatsapp.net";
let rights = 0; const wrongs: string[] = [];
const right = (ok: unknown, what: string) => { if (ok) rights++; else { wrongs.push(what); console.error(`WRONG ${what}`); } };
const T = Math.floor(Date.now() / 1000) - 5000; let at = T;
const until = async (what: string, is: () => unknown, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await is()) { rights++; return true; } await wait(20); } right(false, what); return false; };
const sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");

rmSync(`${data}/fetched`, { recursive: true, force: true }); rmSync(`${data}/uploads`, { recursive: true, force: true }); mkdirSync(`${data}/uploads`, { recursive: true }); mkdirSync(`${data}/samples`, { recursive: true });
const film = (name: string, ...args: string[]) => { const path = `${data}/samples/${name}`; if (!existsSync(path)) execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-y", "-f", "lavfi", ...args, path]); return path; };
const png = film("a.png", "-i", "testsrc=size=640x360", "-frames:v", "1"), jpg = film("b.jpg", "-i", "testsrc2=size=1500x900", "-frames:v", "1"), mp4 = film("c.mp4", "-i", "testsrc=size=320x240:duration=1", "-pix_fmt", "yuv420p"), ogg = film("d.ogg", "-i", "sine=duration=3.21", "-c:a", "libopus"), mp3 = film("e.mp3", "-i", "sine=duration=2.5");
const big = `${data}/samples/a big one.bin`; writeFileSync(big, randomBytes(3 * 1048576 + 5));

const dc = new Dc(tls), now = new Now(tls); const mikas = new Map<Side, any>(), rosas = new Map<Side, any>();
for (const side of [dc, now]) {
  const mika = side.post.person("4917600000001", "11000000000001", "Mika", [0, 3]), rosa = side.post.person("4917600000002", "11000000000002", "Rosa"); mikas.set(side, mika); rosas.set(side, rosa); side.post.lids = false;
  side.it.groups.set(GROUP, { subject: "Climbing", ephemeral: 86400, members: [side.phone.jid.replace(/:\d+/, ""), mika.jid(false), rosa.jid(false)] });
}
let paste = 0;
const read = (id: string) => until(`${id} is read`, () => dc.post.receipts.some((r) => r.attrs.type === "read" && r.attrs.id === id));
// The same on both sides, and what goes out for it.
async function both(what: string, ours: () => Promise<unknown>, theirs: () => Promise<unknown>, many = 1) {
  const before = [dc, now].map((side) => [side.post.files.length, side.post.ups.length] as const);
  await Promise.all([ours().then(() => until(`${what}: it goes out`, () => dc.post.files.length >= before[0]![0] + many, 9000)).then((ok) => ok || dc.dump().then((l) => right(false, `${what}: ${JSON.stringify(l.filter((x) => x.nonce && x.shown !== 0).map((x) => [x.shown, x.why]))}, ${JSON.stringify(l.at(-1))}`))), theirs()]);
  const [a, b] = await Promise.all([dc.quiet(300), now.quiet(300)]) as [string[], string[]]; const left = [...a];
  for (const line of b) { const i = left.indexOf(line); if (i >= 0) { left.splice(i, 1); rights++; } else right(false, `${what}: the current client has ${line}`); }
  for (const line of left) right(false, `${what}: dc has ${line}`);
  const [files, theirFiles] = [dc, now].map((side, i) => side.post.files.slice(before[i]![0]).map(sum).join(" ")); right(files === theirFiles, `${what}: the files are others`);
  const [ups, theirUps] = [dc, now].map((side, i) => side.post.ups.slice(before[i]![1]).map((u) => u.head).join("\n")); right(ups === theirUps, `${what}: uploaded with\n${ups}\n and not\n${theirUps}`);
}
const pasted = async (path: string, format: string) => { const to = `${data}/uploads/p${++paste}`; writeFileSync(to, readFileSync(path)); await dc.do("paste", "", to, format); };
const image = (path: string, type: string) => ({ data: readFileSync(path), type });
const upload = (path: string) => async () => { right((await dc.do("upload", "", path)).startsWith("Uploading"), `/upload ${path}`); };

async function ours() {
  const { post } = dc; for (const side of [dc, now]) { const m = mikas.get(side).devices[0]; await side.post.write(m, MIKA, { conversation: "hello" }, { id: "A1", at: T + 1 }); await side.post.write(m, GROUP, { conversation: "all" }, { id: "A2", at: T + 2 }); await side.post.write(mikas.get(side).devices[1], GROUP, { conversation: "of you" }, { id: "A3", at: T + 3 }); await side.post.write(rosas.get(side).devices[0], GROUP, { conversation: "hi" }, { id: "A4", at: T + 4 }); } at = T + 4; await Promise.all([dc.quiet(), now.quiet()]);
  // Both look at the chat, and dc asks the phone for what came before.
  await dc.open(MIKA); await read("A1"); const q = now.message(MIKA, "A1"); await now.read(MIKA, 1); await now.backend.getSocket().fetchMessageHistory(50, { remoteJid: MIKA, id: q.id, fromMe: false }, (T + 1) * 1000); await Promise.all([dc.quiet(300), now.quiet(300)]);
  await both("a picture", async () => { await pasted(png, "png"); await dc.do("send", MIKA, "", ""); }, () => now.pictures(MIKA, [image(png, "image/png")]));
  await both("a picture with a text that answers", async () => { await pasted(jpg, "jpg"); await dc.do("send", MIKA, "A1", "look at\nthis"); }, () => now.pictures(MIKA, [image(jpg, "image/jpeg")], "look at\nthis", "A1"));
  await both("a film", upload(mp4), () => now.upload(MIKA, { video: { url: mp4 }, mimetype: "video/mp4" }));
  await both("a large file", upload(big), () => now.upload(MIKA, { document: { url: big }, mimetype: "application/octet-stream", fileName: "a big one.bin" }));
  await both("music", upload(mp3), () => now.upload(MIKA, { audio: { url: mp3 }, mimetype: "audio/mpeg" }));
  const wave = Buffer.from(Array.from({ length: 128 }, (_, i) => i)); const loud = Buffer.from(Array.from({ length: 64 }, (_, i) => Math.floor(i * 2 * 100 / 126)));
  await both("a voice message", () => dc.do("voice", MIKA, ogg, "", wave.toString("base64")), () => now.upload(MIKA, { audio: { url: ogg }, ptt: true, seconds: 3, waveform: loud, mimetype: "audio/ogg; codecs=opus" }));
  await dc.open(GROUP); await read("A4"); await now.read(GROUP, 3); await Promise.all([dc.quiet(300), now.quiet(300)]);
  await both("three pictures in a group", async () => { for (const [p, f] of [[png, "png"], [jpg, "jpg"], [png, "png"]] as const) await pasted(p, f); await dc.do("send", GROUP, "", "three"); }, () => now.pictures(GROUP, [image(png, "image/png"), image(jpg, "image/jpeg"), image(png, "image/png")], "three"), 3);
  dc.post.down = 1; now.post.down = 1; await both("one that the first server refuses", async () => { await pasted(png, "png"); await dc.do("send", GROUP, "", "again"); }, () => now.pictures(GROUP, [image(png, "image/png")], "again"));
  right(readdirSync(`${data}/uploads`).length === 0, `what was pasted is still there: ${readdirSync(`${data}/uploads`)}`);

  // the order in a chat, and one that nobody takes
  const before = post.came.length; await pasted(jpg, "jpg"); await dc.do("send", GROUP, "", "first"); await dc.do("send", GROUP, "", "second"); await until("both go out", () => post.came.length >= before + 2);
  right(post.came.slice(before).map((c) => { const m: any = [...c.by.values()].find((x: any) => !x.deviceSentMessage && (x.imageMessage || x.extendedTextMessage)); return m?.imageMessage?.caption ?? m?.extendedTextMessage?.text; }).join() === "first,second", "a text waits for the picture before it");
  post.down = 2; await pasted(png, "png"); await dc.do("send", GROUP, "", "nowhere"); let l: any[] = [];
  await until("it says that no server has taken it", async () => { l = await dc.dump(); return l.some((x) => x.nonce && x.shown === 2 && x.why.includes("Media upload failed on all hosts")); });
  right(l.filter((x) => x.chat && x.m.content === "nowhere" && x.state === 3).length === 1, "it is kept as failed");
  await dc.do("drop"); await wait(100); l = await dc.dump(); right(!l.some((x) => x.m?.content === "nowhere"), "it can be thrown away");
  await dc.quiet(300);
}

// ---- those of others ----

async function got(chat: string, wa: string, ms = 9000) { const n = await dc.do("get", chat, wa); for (const end = Date.now() + ms; Date.now() < end;) { const s = await dc.do("got", n); if (s) return s; await wait(20); } return "nothing"; }
async function theirs() {
  const { post } = dc, m = mikas.get(dc).devices[0]; await dc.open(MIKA);
  const write = async (id: string, field: string, kind: string, clear: Buffer, more: any = {}) => { const f = await dc.it.seal(clear, kind); await post.write(m, MIKA, { [field]: { ...f, ...more } }, { id, at: ++at }); await until(`${id} is there`, () => !post.waiting.has(id)); return f; };
  const is = async (wa: string, clear: Buffer) => { const s = await got(MIKA, wa); right(s.startsWith("there ") && existsSync(`${data}/${s.slice(6)}`) && sum(readFileSync(`${data}/${s.slice(6)}`)) === sum(clear), `${wa}: ${s}`); };
  const picture = readFileSync(jpg), large = readFileSync(big), sound = readFileSync(ogg);
  await write("B1", "imageMessage", "image", picture, { mimetype: "image/jpeg" }); await write("B2", "documentMessage", "document", large, { mimetype: "x/y", fileName: "large" }); await write("B3", "audioMessage", "audio", sound, { mimetype: "audio/ogg", ptt: true }); await write("B4", "stickerMessage", "sticker", picture, { mimetype: "image/webp" });
  await write("B5", "imageMessage", "image", Buffer.alloc(16, 5), { mimetype: "image/jpeg", url: "https://evil.example/x" });
  await Promise.all([is("B1", picture), is("B2", large), is("B3", sound), is("B4", picture), is("B5", Buffer.alloc(16, 5))]);
  const spoilt = await write("B6", "imageMessage", "image", picture, { mimetype: "image/jpeg" }); dc.it.files.get(spoilt.directPath)![9000] ^= 1; right((await got(MIKA, "B6")).startsWith("no "), "one that is not what was sent");
  const empty = await write("B7", "imageMessage", "image", Buffer.alloc(0), { mimetype: "image/jpeg" }); void empty; right((await got(MIKA, "B7")).includes("empty media file"), "an empty one");

  // gone, and the phone has it, or has not
  const again = async (id: string, answer: (f: any, node: Node) => Node[]) => {
    const f = await write(id, "imageMessage", "image", picture, { mimetype: "image/jpeg" }); const sealed = dc.it.files.get(f.directPath)!; dc.it.files.delete(f.directPath); const n = post.receipts.length; const s = got(MIKA, id);
    await until(`${id}: the phone is asked`, () => post.receipts.slice(n).some((r) => r.attrs.type === "server-error")); const node = post.receipts.slice(n).find((r) => r.attrs.type === "server-error")!;
    right(node.attrs.id === id && node.attrs.to === dc.phone.jid.replace(/:\d+/, "") && JSON.stringify(child(node, "rmr")!.attrs) === JSON.stringify({ jid: MIKA, from_me: "false" }), `${id} is asked for with ${JSON.stringify([node.attrs, child(node, "rmr")])}`);
    dc.it.files.set(`${f.directPath}&new=1`, sealed); post.line!.send({ tag: "notification", attrs: { id, type: "mediaretry", from: MIKA, t: `${T}` }, content: [{ tag: "rmr", attrs: { jid: MIKA, from_me: "false" } }, ...answer(f, node)] });
    return s;
  };
  const sealed = (f: any, id: string, result: number, path: string): Node[] => { const iv = randomBytes(12), key = Buffer.from(hkdfSync("sha256", f.mediaKey, Buffer.alloc(0), "WhatsApp Media Retry Notification", 32)); const c = createCipheriv("aes-256-gcm", key, iv); c.setAAD(Buffer.from(id)); const b = Buffer.concat([c.update(proto.MediaRetryNotification.encode({ stanzaId: id, directPath: path, result }).finish()), c.final(), c.getAuthTag()]); return [{ tag: "encrypt", attrs: {}, content: [{ tag: "enc_p", attrs: {}, content: b }, { tag: "enc_iv", attrs: {}, content: iv }] }]; };
  const s = await again("C1", (f) => sealed(f, "C1", 1, `${f.directPath}&new=1`)); right(s.startsWith("there ") && sum(readFileSync(`${data}/${s.slice(6)}`)) === sum(picture), `the phone has put it there again: ${s}`);
  right((await again("C2", (f) => sealed(f, "C2", 2, ""))).includes("could not recover this expired media"), "the phone no longer has it"); right((await again("C3", () => [{ tag: "error", attrs: { code: "2" } }])).includes("could not recover"), "the phone says no");
  // our own, from where it was uploaded
  const mine = post.came.find((c) => [...c.by.values()].some((x: any) => x.imageMessage?.caption === "look at\nthis"))!; await is(mine.id, picture);
  const last = (await dc.dump()).at(-1); right(last.odd === 0, `${last.odd} mistakes in dc, the last ${last.what}`);
}

await dc.listen(); await now.listen(); now.start();
writeFileSync(`${dir}/whatsapp-root.bin`, dc.wa.root); writeFileSync(`${dir}/whatsapp.txt`, `port ${dc.wa.port}\n`); writeFileSync(`${dir}/ready.new`, ""); renameSync(`${dir}/ready.new`, `${dir}/ready`);
const story = (async () => { while ([dc, now].some((side) => !side.post.line || !side.post.oneTime.length)) await wait(20); await Promise.all([dc.quiet(600), now.quiet(600)]); await ours(); await theirs(); })().catch((e) => right(false, `it stopped: ${e.stack}`));
await Promise.race([story, wait(80_000).then(() => right(false, "it takes too long"))]);
for (const side of [dc, now]) wrongs.push(...side.wa.wrongs, ...side.post.wrongs.map((w) => `(${side.name}) ${w}`));
void dc.do("end", [...wrongs.slice(0, 40).map((w) => `WRONG ${w.slice(0, 1500)}`), `files: ${rights} right, ${wrongs.length} wrong`].join("\n"));
