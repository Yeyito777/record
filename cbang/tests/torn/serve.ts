// WhatsApp that refuses, says nothing or goes away in the middle; and dc that is killed again and again, whatever it is
// doing. Nothing may be lost, nothing said or shown twice, and what may not have gone out has to say so.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Dc, wait } from "../lib-whatsapp-sides";
import type { Node } from "../lib-whatsapp";

const dir = process.argv[2]!, home = resolve(dir, "../.."), tls = { key: readFileSync(`${dir}/../../data/key.pem`), cert: readFileSync(`${dir}/../../data/cert.pem`) };
const GROUP = "120363000000000001@g.us", MIKA = "4917600000001@s.whatsapp.net", ROSA = "4917600000002@s.whatsapp.net";
let rights = 0; const wrongs: string[] = [];
const right = (ok: unknown, what: string) => { if (ok) rights++; else { wrongs.push(what); console.error(`WRONG ${what}`); } };
const T = Math.floor(Date.now() / 1000) - 5000; let at = T;
function world(side: Dc) {
  const mika = side.post.person("4917600000001", "11000000000001", "Mika", [0, 3]), rosa = side.post.person("4917600000002", "11000000000002", "Rosa");
  side.it.groups.set(GROUP, { subject: "Climbing", members: [side.phone.jid.replace(/:\d+/, ""), mika.jid(false), rosa.jid(false)] }); side.post.lids = false;
  return { mika, rosa };
}
const until = async (what: string, is: () => unknown, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await is()) { rights++; return true; } await wait(20); } right(false, what); return false; };
const FINE = 0, UNSURE = 2, FAILED = 3; const SENT = 0, SHOWN_FAILED = 2, SHOWN_UNSURE = 4;

// ---- one connection, and all that can go wrong with a message ----

const dc = new Dc(tls), here = world(dc);
type Kept = { text: string; state: number; wa: string; reactions: string }; type Seen = { text: string; state: number; why: string };
async function look(side: Dc) {
  const all = await side.dump(); const kept: Kept[] = all.filter((l: any) => l.chat).map((l: any) => ({ text: l.m.content, state: l.state, wa: l.wa, reactions: (l.m.reactions ?? []).map((r: any) => r.emoji.name).join("") }));
  const seen: Seen[] = all.filter((l: any) => l.nonce).map((l: any) => ({ text: l.m.content, state: l.shown, why: l.why })); const last = all.at(-1);
  return { kept, seen, odd: last?.odd as number, what: last?.what, notice: last?.notice as string, of: (t: string) => kept.filter((k) => k.text === t), on: (t: string) => seen.filter((k) => k.text === t) };
}
// One line of it on the screen and in the chat, in these states.
async function stands(what: string, text: string, state: number, shown: number, why = "") {
  let l = await look(dc); const ok = () => l.of(text).length === 1 && l.of(text)[0]!.state === state && l.on(text).length === 1 && l.on(text)[0]!.state === shown && l.on(text)[0]!.why.includes(why);
  for (const end = Date.now() + 3000; Date.now() < end && !ok();) { await wait(50); l = await look(dc); }
  right(ok(), `${what}: ${JSON.stringify([l.of(text), l.on(text)])}, and not ${state} and ${shown} "${why}"`);
}
const bad = (code: string) => (node: Node) => node.tag === "message" ? { tag: "ack", attrs: { class: "message", id: node.attrs.id!, from: node.attrs.to!, error: code } } as Node : null;
const read = (text: string) => dc.post.came.filter((c) => [...c.by.values()].some((m: any) => (m.conversation ?? m.extendedTextMessage?.text) === text)).length;
const back = async () => { await until("it connects again", () => dc.post.line, 9000); await wait(300); };
async function troubles() {
  const { post } = dc; const none = () => null;
  while (!post.line || !post.oneTime.length) await wait(20);
  await dc.quiet(500);
  await post.write(here.mika.devices[0]!, MIKA, { conversation: "hello" }, { id: "A1", at: ++at }); await post.write(here.rosa.devices[0]!, GROUP, { conversation: "all" }, { id: "A2", at: ++at }); await dc.quiet();
  await dc.send(MIKA, "fine"); await stands("one that is taken", "fine", FINE, SENT);

  post.refuse = bad("479"); await dc.open(MIKA); await dc.do("send", MIKA, "", "refused"); await stands("one that is refused", "refused", FAILED, SHOWN_FAILED, "479");
  post.refuse = bad("463"); const tokens = post.said.filter((n) => JSON.stringify(n).includes("trusted_contact")).length; await dc.do("send", MIKA, "", "without a token"); await stands("one that is refused for a token", "without a token", FAILED, SHOWN_FAILED, "463");
  await until("our token is given to them then", () => post.said.filter((n) => JSON.stringify(n).includes("trusted_contact")).length > tokens);
  post.refuse = none; await dc.do("drop"); let l = await look(dc); right(!l.of("without a token").length && !l.on("without a token").length && l.of("refused").length === 1, "a refused one is thrown away");

  post.refuse = bad("500"); await dc.edit(MIKA, dc.mine.at(-1)!, "finer"); await wait(200); await dc.react(MIKA, "A1", "\u{1F44D}"); await wait(200); await dc.revoke(MIKA, dc.mine.at(-1)!); await wait(200); post.refuse = none;
  l = await look(dc); right(l.of("fine").length === 1 && l.on("fine").length === 1 && !l.of("finer").length, `an edit and a deletion that are refused: ${JSON.stringify([l.kept, l.seen])}`); right(l.of("hello")[0]?.reactions === "", "a reaction that is refused");
  right(l.notice.includes("500"), `it is said that they were refused: ${l.notice}`);

  await dc.do("patience", "1000"); post.refuse = () => "silence"; await dc.do("send", MIKA, "", "no word of it"); await stands("one that is not confirmed", "no word of it", UNSURE, SHOWN_UNSURE, "Check your phone");
  post.refuse = none; const id = post.came.at(-1)!.id; post.line!.send({ tag: "receipt", attrs: { from: MIKA, id, t: `${T}` } }); await stands("one that is confirmed late, by a receipt", "no word of it", FINE, SENT);

  post.refuse = () => "silence"; await dc.do("send", MIKA, "", "cut after it"); await until("it goes out", () => read("cut after it")); post.line!.cut(); while (post.line) await wait(5);
  post.refuse = none; await stands("one whose connection is cut before the ack", "cut after it", UNSURE, SHOWN_UNSURE, "connection was lost");
  right((await dc.do("send", MIKA, "", "while it is away")).includes("reconnecting; your draft was not sent"), "nothing is sent without a connection"); await back(); right(read("cut after it") === 1, "it is not sent again by itself");
  await post.write(post.me.devices[0]!, MIKA, { conversation: "cut after it" }, { id: post.came.findLast((c) => read("cut after it") && c.to === MIKA)!.id, at: ++at }); await stands("one that comes back from our phone", "cut after it", FINE, SENT);

  const answer = post.answer.bind(post); let asked = 0; post.answer = async (node) => node.attrs.xmlns === "w:g2" ? (asked++, "silence") : answer(node);
  await dc.do("patience", "20000"); await dc.open(GROUP); await dc.do("send", GROUP, "", "cut before it"); await until("the group is asked for", () => asked); post.line!.cut(); while (post.line) await wait(5); post.answer = answer; await back();
  await stands("one whose connection is cut before it went out", "cut before it", FINE, SENT); right(read("cut before it") === 1, "it is sent once then");
  await dc.do("patience", "600"); post.answer = async (node) => node.attrs.xmlns === "w:g2" ? "silence" : answer(node); await dc.do("send", GROUP, "", "never out"); await wait(100); dc.wa.deaf = true; post.line!.cut();
  await stands("one that could not go out", "never out", FAILED, SHOWN_FAILED, "Connection Closed"); post.answer = answer; dc.wa.deaf = false; await back(); right(read("never out") === 0, "what has failed does not go out later");
  l = await look(dc); right(l.odd === 0, `${l.odd} mistakes in it, the last ${l.what}`);
}

// ---- killed ----

const other = new Dc(tls), there = world(other), copy = `${home}-killed`; let run: ChildProcess | null = null;
rmSync(copy, { recursive: true, force: true }); mkdirSync(copy); for (const part of ["binary", "changeable"]) cpSync(`${home}/${part}`, `${copy}/${part}`, { recursive: true }); mkdirSync(`${copy}/data`);
const env = { ...process.env, DC_SHOW: "made-up", DC_ZONE: execFileSync("tools/zone").toString().trim(), DC_CLOCK: execFileSync("tools/clock").toString().trim(), DC_DATA: `${copy}/data`, CBANG_NO_BACKGROUND_BUILD: "1" } as any; delete env.DISPLAY; delete env.WAYLAND_DISPLAY;
function start() { other.reborn(); run = spawn("tools/cbang", [copy, "--headless", "--allow", "files", "--fps", "1000"], { env, stdio: ["ignore", "ignore", process.env.TORN_SAY ? "inherit" : "ignore"] }); }
const kill = () => new Promise<void>((done) => { run!.once("exit", () => done()); run!.kill("SIGKILL"); });
process.on("exit", () => run?.kill("SIGKILL"));
async function killed() {
  const { post } = other; start(); while (!post.line || !post.oneTime.length) await wait(20);
  await other.quiet(500);
  const all = [there.mika.devices[0]!, there.mika.devices[1]!, there.rosa.devices[0]!], wrote: string[] = [], tried: string[] = [], done = new Map<string, number>(), kills: number[] = []; let lives = 1, stop = false;
  await post.write(all[0]!, MIKA, { conversation: "first" }, { id: "S", at: ++at }); await other.quiet();
  const theirs = (async () => { for (let i = 0; !stop; i++) { const d = all[i % 3]!; const text = `in ${i}`; wrote.push(text); await post.write(d, i % 4 === 0 ? GROUP : d === all[2] ? ROSA : MIKA, { conversation: text }, { id: `W${i}`, at: ++at }); await wait(Math.random() * 30); } })();
  const ours = (async () => { for (let i = 0; !stop; i++) {
    const life = lives, text = `out ${i}`; await Promise.race([other.do("open", i % 3 ? MIKA : GROUP), wait(400)]); if (stop) return; tried.push(text);
    const no = await Promise.race([other.do("send", i % 3 ? MIKA : GROUP, "", text), wait(400).then(() => "nothing")]); if (no === "" && life === lives) done.set(text, Date.now()); await wait(Math.random() * 60);
  } })();
  for (const end = Date.now() + Number(process.env.TORN_MS ?? 20000); Date.now() < end;) { const was = post.line; await wait(200 + Math.random() * 900); if (Math.random() < 0.8 && was) await wait(Math.random() * 400); await kill(); post.line = null; kills.push(Date.now()); lives++; start(); for (const e = Date.now() + 6000; !post.line && Date.now() < e;) await wait(5); }
  stop = true; await theirs; await ours; await other.quiet(600, 9000); await wait(300);
  const l = await look(other); const count = (list: string[]) => { const m = new Map<string, number>(); for (const t of list) m.set(t, (m.get(t) ?? 0) + 1); return m; };
  const kept = count(l.kept.map((k) => k.text)); const mine = new Map<string, Set<string>>(); for (const c of post.came) for (const m of c.by.values()) { const t = (m as any).conversation ?? (m as any).extendedTextMessage?.text; if (t) { if (!mine.has(t)) mine.set(t, new Set()); mine.get(t)!.add(c.id); } }
  const lost = wrote.filter((t) => !kept.get(t)), twice = [...kept].filter(([, n]) => n > 1).map(([t]) => t);
  right(!lost.length, `lost of ${wrote.length}: ${lost.slice(0, 9)}`); right(!twice.length, `there twice: ${twice.slice(0, 9)}`); right(!l.kept.some((k) => k.text.startsWith("[")), "all of them could be read");
  right(![...post.receipts].some((r) => r.attrs.type === "retry"), `it asked for ${post.receipts.filter((r) => r.attrs.type === "retry").length} again`);
  const sentTwice = [...mine].filter(([, ids]) => ids.size > 1).map(([t]) => t), out = post.came.map((c) => c.id); right(!sentTwice.length && new Set(out).size === out.length, `sent twice: ${sentTwice.slice(0, 9)}`);
  const silent = [...mine.keys()].filter((t) => t.startsWith("out") && !kept.get(t)); right(!silent.length, `they have it and we do not: ${silent.slice(0, 9)}`);
  // What is written reaches the disk a moment later, and goes out only then: that much may be as if it had never been written.
  const vanished = [...done].filter(([t]) => !kept.get(t)).map(([t, when]) => [t, kills.find((k) => k > when)! - when] as const); right(!vanished.some(([, ms]) => !(ms < 1000)), `they were on the screen and are gone: ${vanished.slice(0, 9).map(([t, ms]) => `${t} ${ms} ms before`)}`);
  const claimed = l.kept.filter((k) => k.text.startsWith("out") && k.state === FINE && !mine.has(k.text)).map((k) => k.text); right(!claimed.length, `said to be sent, and nobody has them: ${claimed.slice(0, 9)}`);
  const waits = l.kept.filter((k) => k.state === 1).length; right(!waits, `${waits} still wait`);
  right(l.odd === 0, `${l.odd} mistakes in the one that is killed, the last ${l.what}`); rights += wrote.length + mine.size;
  console.error(`killed ${lives - 1} times; ${wrote.length} came, ${tried.length} written, ${mine.size} went out, ${l.kept.filter((k) => k.state === UNSURE).length} unsure; ${vanished.length} were killed with it, the longest ${Math.max(0, ...vanished.map(([, ms]) => ms))} ms after they were written`); await kill();
}

await dc.listen(); await other.listen();
for (const [side, to] of [[dc, dir], [other, `${copy}/changeable/assets`]] as const) { writeFileSync(`${to}/whatsapp-root.bin`, side.wa.root); writeFileSync(`${to}/whatsapp.txt`, `port ${side.wa.port}\n`); }
writeFileSync(`${dir}/ready.new`, ""); renameSync(`${dir}/ready.new`, `${dir}/ready`);
const stopped = (e: any) => right(false, `it stopped: ${e.stack}`);
await Promise.race([Promise.all([troubles().catch(stopped), killed().catch(stopped)]), wait(90_000).then(() => right(false, "it takes too long"))]);
for (const side of [dc, other]) wrongs.push(...side.wa.wrongs.filter((w) => !/connection/.test(w)), ...side.post.wrongs);
void dc.do("end", [...wrongs.slice(0, 40).map((w) => `WRONG ${w.slice(0, 1500)}`), `torn: ${rights} right, ${wrongs.length} wrong`].join("\n"));
