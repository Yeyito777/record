// The same story twice: once with the current client (src/whatsapp/backend.ts and baileys), once with dc.
// What each says has to be the same, word for word. dc is told by GET /test/told what was wrong.
import { readFileSync, writeFileSync } from "node:fs";
import { Agent } from "node:https";
import makeWASocket, { initAuthCreds, type WASocket } from "@whiskeysockets/baileys";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { generateLoginNode, generateRegistrationNode } from "@whiskeysockets/baileys/lib/Utils/validate-connection.js";
import { RecordWhatsAppBackend } from "../../../src/whatsapp/backend";
import { PhoneOf, WhatsApp, child, verify, type Line, type Node } from "../lib-whatsapp";

const dir = process.argv[2]!;
const tls = { key: readFileSync(`${dir}/../../data/key.pem`), cert: readFileSync(`${dir}/../../data/cert.pem`) };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const EVERY = 2000;             // between pings, instead of 30 s
const JID = "4915112345678:7@s.whatsapp.net";

class Story {
  wa: WhatsApp; said: string[][] = []; codes: string[] = []; phone = new PhoneOf(); ended = 0; name: string; times: number[] = []; noises: string[] = []; rights = 0;
  constructor(name: string) { this.name = name; this.wa = new WhatsApp(tls, (line, number) => this.tell(line, number)); }
  right(ok: boolean, what: string) { if (ok) this.rights++; else this.wa.wrong(what); }

  async tell(line: Line, number: number): Promise<void> {
    this.times[number] = Date.now(); this.noises[number] = Buffer.from(line.noise).toString("hex");
    this.wa.packs = number % 2 === 0;           // the next one's messages come deflated, or not
    try { await (this as any)[`part${number}`](line); } finally { this.said[number] = this.words(line); this.ended = number; }
  }
  config(browser = ["Mac OS", "Chrome", "14.4.1"]) { return { version: [2, 3000, this.wa.revision], browser, countryCode: "US", syncFullHistory: true } as any; }
  registration(line: Line) {
    const d = line.payload.devicePairingData!;
    const want = generateRegistrationNode({ registrationId: Buffer.from(d.eRegid!).readUInt32BE(0), signedIdentityKey: { public: d.eIdent! }, signedPreKey: { keyId: 1, keyPair: { public: d.eSkeyVal! }, signature: d.eSkeySig! } } as any, this.config());
    this.right(Buffer.from(proto.ClientPayload.encode(want).finish()).equals(line.raw), "what is said when linking");
    this.right(verify(d.eIdent!, Buffer.concat([Buffer.from([5]), d.eSkeyVal!]), d.eSkeySig!), "the signed prekey");
  }
  login(line: Line) { this.right(Buffer.from(proto.ClientPayload.encode(generateLoginNode(JID, this.config())).finish()).equals(line.raw), "what is said when joining"); this.right(this.noises[1] === undefined || Buffer.from(line.noise).toString("hex") === this.noises[1], "the same key again"); }

  // The iq with prekeys: how many
  async keys(line: Line, many: number) {
    const iq = await line.ask("encrypt", "set", "list"); const keys = child(iq, "list")!.content as Node[];
    const ids = keys.map((k) => Buffer.from(child(k, "id")!.content).readUIntBE(0, 3));
    this.right(keys.length === many && ids.every((id, i) => i === 0 || id === ids[i - 1]! + 1) && new Set(keys.map((k) => Buffer.from(child(k, "value")!.content).toString("hex"))).size === many, `${keys.length} prekeys instead of ${many}`);
    return iq;
  }

  async part1(line: Line) {
    this.registration(line); this.right(line.routing === null, "routing");
    const refs = ["2@one/+=", "2@two", "2@three"].map((ref) => ({ tag: "ref", attrs: {}, content: Buffer.from(ref) }));
    line.send({ tag: "iq", attrs: { from: "@s.whatsapp.net", type: "set", id: "123-1", xmlns: "md" }, content: [{ tag: "pair-device", attrs: {}, content: refs }] });
    await line.hear((n) => n.attrs.id === "123-1" && n.attrs.type === "result", "the answer to pair-device");
    while (this.codes.length === 0) await wait(20);
    line.send(this.phone.scan(this.codes.at(-1)!, line));
    this.phone.check(await line.hear((n) => !!child(n, "pair-device-sign"), "pair-device-sign"), line); this.rights += 2;
    await line.hear((n) => !!child(n, "unified_session"), "unified_session");
    line.send({ tag: "stream:error", attrs: { code: "515" } }); line.end();
  }
  success(line: Line, lid = true) { line.send({ tag: "success", attrs: { t: String(Math.floor(Date.now() / 1000) + 100), ...(lid ? { lid: this.phone.lid } : {}), location: "frc" } }); }
  count(line: Line, node: Node, count: number) { line.answer(node, [{ tag: "count", attrs: { value: String(count) } }]); }
  async active(line: Line, digest = true) {
    line.answer(await line.ask("passive", "set", "active"));
    const node = await line.ask("encrypt", "get", "digest"); line.answer(node, digest ? [{ tag: "digest", attrs: {}, content: [] }] : []);
  }
  async unified(line: Line) {
    const id = Number(child(await line.hear((n) => !!child(n, "unified_session"), "unified_session"), "unified_session")!.attrs.id);
    const want = (Date.now() + 100_000 + 3 * 86400_000) % (7 * 86400_000);
    this.right(Math.abs(id - want) < 3000, "the time of unified_session");
  }
  async part2(line: Line) {
    this.right(this.times[2]! - this.times[1]! < 4000, "after 515 at once"); this.login(line);
    this.success(line); this.count(line, await line.ask("encrypt", "get", "count"), 0);
    line.answer(await this.keys(line, 812)); await this.active(line); await this.unified(line);
    line.send({ tag: "ib", attrs: { from: "@s.whatsapp.net" }, content: [{ tag: "edge_routing", attrs: {}, content: [{ tag: "routing_info", attrs: {}, content: Buffer.from("08050812", "hex") }] }] });
    line.send({ tag: "ib", attrs: { from: "@s.whatsapp.net" }, content: [{ tag: "offline_preview", attrs: { count: "120", receipt: "120", message: "0" } }] });
    const more = () => line.hear((n) => !!child(n, "offline_batch"), "offline_batch"); await more();
    const receipt = (i: number) => line.send({ tag: "receipt", attrs: { from: "4917000000000@s.whatsapp.net", id: `3EB0${i}`, t: "1790000000", offline: String(i) } });
    for (let i = 0; i < 100; i++) receipt(i);
    const at = Date.now(); await more(); this.right(Math.abs(Date.now() - at - 2500) < 700, "2.5 s after the last");
    for (let i = 100; i < 120; i++) receipt(i);
    line.send({ tag: "ib", attrs: { from: "@s.whatsapp.net" }, content: [{ tag: "offline", attrs: { count: "120" } }] });
    line.send({ tag: "status", attrs: { id: "77", from: "status@broadcast", participant: "4917000000000@s.whatsapp.net", type: "text", t: "1790000000" } });
    await line.hear((n) => n.tag === "ack" && n.attrs.class === "status", "the ack of a status");
    line.send({ tag: "notification", attrs: { from: "@s.whatsapp.net", id: "55", type: "encrypt", t: "1790000000" }, content: [{ tag: "count", attrs: { value: "2" } }] });
    line.answer(await this.keys(line, 5));
    line.answer(await line.ask("w:p", "get", "ping"));
    await wait(300); line.cut();
  }
  async part3(line: Line) {
    const after = this.times[3]! - this.times[2]!; this.login(line); void after;
    this.right(line.routing?.toString("hex") === "08050812", "routing");
    this.success(line); this.count(line, await line.ask("encrypt", "get", "count"), 3);
    const first = await this.keys(line, 5); const at = Date.now();
    line.send({ tag: "iq", attrs: { from: "@s.whatsapp.net", type: "error", id: first.attrs.id! }, content: [{ tag: "error", attrs: { code: "503", text: "internal" } }] });
    const again = await this.keys(line, 5); this.right(Math.abs(Date.now() - at - 1000) < 500, "again after a second"); line.answer(again);
    await this.active(line, false); line.answer(await this.keys(line, 5)); await this.unified(line);
    if (this.name === "dc") await this.long(line);
    line.send({ tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "replaced" } }] }); line.end();
  }
  // Much at once, both ways: x-back wants the same back.
  async long(line: Line) {
    for (const n of [10, 65000, 65530, 70000, 1500000, 3000000]) {
      const content = Buffer.alloc(n, n); content.writeUInt32LE(n * 7, 3);
      for (let i = 0; i < 3; i++) line.send({ tag: "x-back", attrs: { id: `${n}.${i}` }, content });
      for (let i = 0; i < 3; i++) { const node = await line.hear((each) => each.tag === "x-here", `${n} bytes`); this.right(node.attrs.id === `${n}.${i}` && content.equals(node.content), `${n} bytes there and back`); }
    }
    line.send({ tag: "x-bad", attrs: { id: "1" } });                    // whoever takes it fails at that; it goes on
    line.send({ tag: "x-ask", attrs: { id: "2" } });
    const asked = await line.hear((each) => each.attrs.xmlns === "x", "a question"); line.answer(asked, [{ tag: "x-answer", attrs: { value: "42" } }]);
    await line.hear((each) => each.tag === "x-got" && each.attrs.value === "42" && each.attrs.about === "9", "that the answer came");
  }
  async part4(line: Line) { this.login(line); this.right(line.routing !== null, "routing still"); line.send({ tag: "failure", attrs: { reason: "405", location: "frc" } }); line.end(); }
  async part5(line: Line) {
    this.login(line); this.right(line.routing === null, "routing given up after 405");
    this.success(line, false); this.count(line, await line.ask("encrypt", "get", "count"), 50); await this.active(line); await this.unified(line);
    await line.hear((n) => !!child(n, "remove-companion-device"), "logging out"); await line.over();
  }
  async part6(line: Line) { this.registration(line); this.right(!this.noises.slice(1, 6).includes(this.noises[6]!), "new keys"); line.send({ tag: "failure", attrs: { reason: "401" } }); line.end(); }

  // What one connection said, without what differs each time. baileys' first questions and what it answers to
  // messages, receipts and notifications are no part of this.
  words(line: Line) {
    let opened = false; const sizes = new Set(["registration", "identity", "id", "value", "signature", "device-identity"]);
    const word = (node: Node): string => {
      const attrs = Object.entries(node.attrs).map(([k, v]) => ` ${k}=${node.tag === "unified_session" ? "T" : k === "id" ? v.replace(/^\d+\.\d+-(\d+)$/, opened ? "#" : "#$1") : v}`).join("");
      const inner = Array.isArray(node.content) ? node.content.map(word).join("") : node.content === undefined ? "" : sizes.has(node.tag) ? `[${node.content.length}]` : Buffer.from(node.content).toString("hex");
      return `<${node.tag}${attrs}>${inner}`;
    };
    const out: string[] = []; const pings = new Set<string>();
    for (const node of line.all) {
      const w = word(node);
      if (child(node, "unified_session") && !line.payload.devicePairingData) opened = true;
      if (node.tag === "presence" || node.tag.startsWith("x-") || node.attrs.xmlns === "x" || (node.tag === "ack" && node.attrs.class !== "status") || ["w", "abt", "blocklist", "privacy"].includes(node.attrs.xmlns!)) { if (this.name !== "dc") process.stderr.write(`${this.ended + 1} left out: ${w.slice(0, 200)}\n`); continue; }
      if (child(node, "ping")) pings.add(w.replace(/#\d*/, "#")); else out.push(w);      // these come by the clock
    }
    return this.ended === 1 ? [...out, ...pings] : out;
  }
}

const dc = new Story("dc"); const now = new Story("the current client");
await dc.wa.listen(); await now.wa.listen();

// ---- the current client ----
const agent = new Agent({ rejectUnauthorized: false });
function client(creds: any, keys: Map<string, any>) {
  return new RecordWhatsAppBackend({
    authLoader: async () => ({ state: { creds, keys: {
      get: async (type: string, ids: string[]) => Object.fromEntries(ids.map((id) => [id, keys.get(`${type}.${id}`)]).filter(([, v]) => v)),
      set: async (data: any) => { for (const type of Object.keys(data)) for (const [id, v] of Object.entries(data[type])) if (v) keys.set(`${type}.${id}`, v); else keys.delete(`${type}.${id}`); },
    } as any }, saveCreds: async () => {} }),
    versionFetcher: async () => { now.wa.versions++; return [2, 3000, now.wa.revision]; },
    socketFactory: (config) => makeWASocket({ ...config, waWebSocketUrl: `wss://127.0.0.1:${now.wa.port}/ws/chat`, agent, keepAliveIntervalMs: EVERY }) as WASocket,
    callbacks: { onQr: ({ qr }: any) => { now.codes.push(qr); } },
  });
}
const settle = async (story: Story, part: number) => { while (story.ended < part) await wait(20); };
const reference = (async () => {
  const creds = initAuthCreds(); const keys = new Map<string, any>();
  const one = client(creds, keys); one.startLogin(); await settle(now, 3); await wait(200);
  now.right(one.state.status === "connection-replaced", `replaced: ${one.state.status}`);
  const two = client(creds, keys); two.startLogin(); while (!two.isConnected) await wait(20);
  await two.getSocket().logout(); await settle(now, 5); await two.shutdown();
  const three = client(initAuthCreds(), new Map()); three.startLogin(); await settle(now, 6); await wait(200);
  now.right(three.state.status === "logged-out", `logged out: ${three.state.status}`);
})().catch((e) => now.wa.wrong(`it stopped: ${e.stack}`));

// ---- dc ----
dc.wa.other = async (path, body) => {
  if (path === "/test/scan") { dc.codes.push(body.toString()); return ""; }
  if (path === "/test/bad") { dc.wa.badChain = true; return ""; }
  if (path !== "/test/told") return "";
  await Promise.race([reference, wait(30000).then(() => now.wa.wrong("it takes too long"))]);
  for (let part = 1; part <= 6; part++) {
    const [a, b] = [now.said[part] ?? [], dc.said[part] ?? []];
    for (let i = 0; i < Math.max(a.length, b.length); i++) dc.right(a[i] === b[i], `connection ${part}, ${i}: not ${(a[i] ?? "nothing").slice(0, 300)}\n    but ${(b[i] ?? "nothing").slice(0, 300)}`);
    dc.right(a.length > 0 || part === 4 || part === 6, `connection ${part}: the current client said nothing`);
  }
  dc.right(dc.wa.versions - 1 === now.wa.versions, `the version was asked for ${dc.wa.versions - 1} times, not ${now.wa.versions}`);
  dc.right(dc.wa.lines[0]!.head[0] === now.wa.lines[0]!.head[0], `the WebSocket's head: ${dc.wa.lines[0]!.head[0]} not ${now.wa.lines[0]!.head[0]}`);
  const page = await sw(); dc.right(dc.wa.heads[0] === page.replace(/br, /, ""), `the head for sw.js: ${dc.wa.heads[0]} not ${page}`);
  process.stderr.write(`${dc.said.map((s, i) => `${i}\n${s.map((x) => `  ${x.slice(0, 400)}\n`).join("")}`).join("")}`);
  return [...now.wa.wrongs.map((w) => `(${now.name}) ${w}`), ...dc.wa.wrongs].map((w) => `WRONG ${w}`).concat(`right ${dc.rights}`).join("\n");
};
async function sw() {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  await (await fetch(`https://127.0.0.1:${now.wa.port}/sw.js`, { method: "GET", headers: { "sec-fetch-site": "none", "user-agent": ua } })).text(); now.wa.versions--;
  return now.wa.heads.at(-1)!;
}
writeFileSync(`${dir}/truth.txt`, `port ${dc.wa.port}\n`); writeFileSync(`${dir}/root.bin`, dc.wa.root); writeFileSync(`${dir}/ready`, "");
