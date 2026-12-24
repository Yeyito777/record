// A WhatsApp for tests, for Node: TLS, WebSocket (ws), Noise and nodes, with baileys' own code for all but the
// handshake's other side. What a connection is to do is said by the test:
//
//     const wa = new WhatsApp({ key, cert }, async (line) => { ...; await line.success(); ... });
//     await wa.listen(); wa.port; wa.root                 the key that signs its certificates
//
//     line.payload                                        what the client said of itself (ClientPayload, and its bytes)
//     line.send({ tag, attrs, content })                  a node
//     await line.hear((node) => node.tag === "iq")        the next that fits, also of those that came already
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomInt } from "node:crypto";
import { createServer, type Server } from "node:https";
import { createRequire } from "node:module";
import type { Socket } from "node:net";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { Curve } from "@whiskeysockets/baileys/lib/Utils/crypto.js";
import { encodeBinaryNode } from "@whiskeysockets/baileys/lib/WABinary/encode.js";
import { decodeBinaryNode } from "@whiskeysockets/baileys/lib/WABinary/decode.js";

const { WebSocketServer } = createRequire(import.meta.url)("ws");
export type Node = { tag: string; attrs: Record<string, string>; content?: any };
type Pair = { private: Uint8Array; public: Uint8Array };
const EMPTY = Buffer.alloc(0);
export const child = (node: Node | undefined, tag: string): Node | undefined => Array.isArray(node?.content) ? node!.content.find((each: Node) => each.tag === tag) : undefined;

class Noise {
  hash = Buffer.from("Noise_XX_25519_AESGCM_SHA256\0\0\0\0"); salt = this.hash; key = this.hash; count = 0;
  add(b: Uint8Array) { this.hash = createHash("sha256").update(this.hash).update(b).digest(); }
  split(b: Uint8Array) { const two = Buffer.from(hkdfSync("sha256", b, this.salt, EMPTY, 64)); return [two.subarray(0, 32), two.subarray(32)] as const; }
  mix(b: Uint8Array) { const [salt, key] = this.split(b); this.salt = salt as any; this.key = key as any; this.count = 0; }
  seal(b: Uint8Array) { const out = seal(this.key, this.count++, b, this.hash); this.add(out); return out; }
  open(b: Uint8Array) { const out = open(this.key, this.count++, b, this.hash); this.add(b); return out; }
}
const nonce = (n: number) => { const iv = Buffer.alloc(12); iv.writeUInt32BE(n, 8); return iv; };
const seal = (key: Uint8Array, n: number, b: Uint8Array, extra: Uint8Array) => { const c = createCipheriv("aes-256-gcm", key, nonce(n)); c.setAAD(extra); return Buffer.concat([c.update(b), c.final(), c.getAuthTag()]); };
const open = (key: Uint8Array, n: number, b: Uint8Array, extra: Uint8Array) => { const c = createDecipheriv("aes-256-gcm", key, nonce(n)); c.setAAD(extra); c.setAuthTag(b.subarray(-16)); return Buffer.concat([c.update(b.subarray(0, -16)), c.final()]); };

export class Line {
  head: string[] = []; routing: Buffer | null = null; noise!: Uint8Array;
  payload!: proto.IClientPayload; raw!: Buffer;
  all: Node[] = []; closed = false;
  private bytes = EMPTY as Buffer; private step = 0; private shake = new Noise(); private keys: readonly Uint8Array[] = []; private sent = 0; private got = 0;
  private mine: Pair = Curve.generateKeyPair(); private theirs!: Uint8Array;
  private waiting: Array<() => void> = []; private seen = new Set<Node>(); private chain: Promise<void> = Promise.resolve();
  private wa: WhatsApp; private ws: any; private ready!: () => void; readonly joined = new Promise<void>((done) => { this.ready = done; });
  constructor(wa: WhatsApp, ws: any) {
    this.wa = wa; this.ws = ws;
    ws.on("message", (b: Buffer) => { this.bytes = Buffer.concat([this.bytes, b]); this.chain = this.chain.then(() => this.read()).catch((e) => { wa.wrong(`a frame: ${e.message}`); ws.terminate(); }); });
    ws.on("close", () => { this.closed = true; this.wake(); }); ws.on("error", () => {});
  }
  private wake() { for (const each of this.waiting.splice(0)) each(); }

  private async read() {
    if (this.step === 0) {
      if (this.bytes.length < 4) return;
      if (this.bytes[0] === 0x45) {
        const n = this.bytes.readUIntBE(4, 3);
        if (this.bytes.readUInt16BE(2) !== 1) throw new Error("ED");
        this.routing = this.bytes.subarray(7, 7 + n); this.bytes = this.bytes.subarray(7 + n);
      }
      if (!this.bytes.subarray(0, 4).equals(Buffer.from([87, 65, 6, 3]))) throw new Error("no WA 6 3");
      this.shake.add(this.bytes.subarray(0, 4)); this.bytes = this.bytes.subarray(4); this.step = 1;
    }
    while (this.bytes.length >= 3) {
      const n = this.bytes.readUIntBE(0, 3);
      if (this.bytes.length < n + 3) return;
      const frame = this.bytes.subarray(3, n + 3); this.bytes = this.bytes.subarray(n + 3);
      if (this.step === 1) this.hello(proto.HandshakeMessage.decode(frame).clientHello!);
      else if (this.step === 2) this.finish(proto.HandshakeMessage.decode(frame).clientFinish!);
      else { this.all.push(await decodeBinaryNode(open(this.keys[0]!, this.got++, frame, EMPTY)) as Node); this.wake(); }
    }
  }
  private hello(m: proto.HandshakeMessage.IClientHello) {
    const { shake, wa, mine } = this; const static_ = wa.long;
    this.theirs = m.ephemeral!;
    shake.add(this.theirs); shake.add(mine.public); shake.mix(Curve.sharedKey(mine.private, this.theirs));
    const named = shake.seal(static_.public); shake.mix(Curve.sharedKey(static_.private, this.theirs));
    const payload = shake.seal(wa.chain());
    this.frame(proto.HandshakeMessage.encode({ serverHello: { ephemeral: mine.public, static: named, payload } } as any).finish());
    this.step = 2;
  }
  private finish(m: proto.HandshakeMessage.IClientFinish) {
    this.noise = this.shake.open(m.static!);
    this.shake.mix(Curve.sharedKey(this.mine.private, this.noise));
    this.raw = this.shake.open(m.payload!);
    this.payload = proto.ClientPayload.decode(this.raw);
    this.keys = this.shake.split(EMPTY); this.step = 3; this.ready();
  }
  // In pieces that have nothing to do with where frames begin and end.
  private frame(b: Uint8Array) {
    const all = Buffer.alloc(3 + b.length); all.writeUIntBE(b.length, 0, 3); all.set(b, 3);
    const cut = all.length > 9 && randomInt(3) === 0 ? 1 + randomInt(all.length - 1) : all.length;
    this.ws.send(all.subarray(0, cut)); if (cut < all.length) this.ws.send(all.subarray(cut), { fin: true });
  }
  send(node: Node) { if (!this.closed) this.frame(seal(this.keys[1]!, this.sent++, encodeBinaryNode(node as any), EMPTY)); }
  answer(to: Node, content?: Node[], more: Record<string, string> = {}) { this.send({ tag: "iq", attrs: { from: "@s.whatsapp.net", type: "result", id: to.attrs.id!, ...more }, ...(content ? { content } : {}) }); }
  end() { this.ws.close(); }
  cut() { this.ws.terminate(); }

  async hear(fits: (node: Node) => boolean, what = "something", ms = 9000): Promise<Node> {
    const until = Date.now() + ms;
    for (;;) {
      const found = this.all.find((each) => !this.seen.has(each) && fits(each));
      if (found) { this.seen.add(found); return found; }
      if (this.closed || Date.now() > until) throw new Error(`never heard ${what}`);
      await new Promise<void>((done) => { this.waiting.push(done); setTimeout(done, 200); });
    }
  }
  ask(xmlns: string, type: string, inner: string) { return this.hear((n) => n.tag === "iq" && n.attrs.xmlns === xmlns && n.attrs.type === type && (inner === "" || !!child(n, inner)), `${xmlns} ${inner}`); }
  async over() { while (!this.closed) await new Promise((done) => setTimeout(done, 20)); }
}

export class WhatsApp {
  port = 0; readonly server: Server; readonly rootPair: Pair = Curve.generateKeyPair(); readonly between: Pair = Curve.generateKeyPair(); readonly long: Pair = Curve.generateKeyPair();
  lines: Line[] = []; wrongs: string[] = []; versions = 0; heads: string[] = []; revision = 1044000123;
  packs = false; badChain = false; deaf = false;                // for the next connections; deaf: there are none
  other: ((path: string, body: Buffer, head: string) => Promise<string | Buffer | undefined> | string | Buffer | undefined) | null = null;      // nothing: 404
  private raws = new Map<Socket, string>();
  constructor(tls: { key: Buffer; cert: Buffer }, script: (line: Line, number: number) => Promise<void>) {
    this.server = createServer(tls);
    const [plain, packing] = [false, { threshold: 0 }].map((perMessageDeflate) => new WebSocketServer({ noServer: true, perMessageDeflate, maxPayload: 1 << 28 }));
    this.server.on("request", (req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (b) => parts.push(b)); req.on("end", async () => {
        if (req.url === "/sw.js") { this.versions++; this.heads.push(this.head(req)); res.end(`${"// words\n".repeat(20000)}self.x=JSON.parse("{\\"server_revision\\":17,\\"client_revision\\":${this.revision},\\"y\\":1}")`); return; }
        const said = await this.other?.(req.url!, Buffer.concat(parts), this.head(req)); res.statusCode = said === undefined ? 404 : 200; res.end(said ?? "");
      });
    });
    this.server.on("upgrade", (req, socket, rest) => {
      if (req.url !== "/ws/chat") this.wrong(`path ${req.url}`);
      if (this.deaf) { socket.destroy(); return; }
      const head = this.head(req);
      (this.packs ? packing : plain).handleUpgrade(req, socket, rest, (ws: any) => {
        const line = new Line(this, ws); this.lines.push(line); line.head = [head];
        const number = this.lines.length;
        line.joined.then(() => script(line, number)).catch((e) => { this.wrong(`connection ${number}: ${e.message}`); line.cut(); });
      });
    });
  }
  get root() { return this.rootPair.public; }
  private head(req: any) { let s = `${req.method} ${req.url}\n`; for (let i = 0; i < req.rawHeaders.length; i += 2) s += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\n`; return s.replace(/(Key: ).*/, "$1K").replace(/127\.0\.0\.1:\d+/, "web.whatsapp.com"); }
  wrong(what: string) { this.wrongs.push(what); }
  chain() {
    const cert = (details: any, by: Pair) => { const b = proto.CertChain.NoiseCertificate.Details.encode(details).finish(); return { details: b, signature: Curve.sign(by.private, b) }; };
    return proto.CertChain.encode({ leaf: cert({ serial: 5, issuerSerial: 7, key: this.long.public }, this.between), intermediate: cert({ serial: 7, issuerSerial: 0, key: this.between.public }, this.badChain ? this.between : this.rootPair) }).finish();
  }
  listen() { return new Promise<void>((done) => this.server.listen(0, "127.0.0.1", () => { this.port = (this.server.address() as any).port; done(); })); }
}

// The phone: what it answers a scanned QR code with. `identity` is the one of the client's payload.
export class PhoneOf {
  readonly account: Pair = Curve.generateKeyPair(); jid = "4915112345678:7@s.whatsapp.net"; lid = "81234567890123:7@lid"; name = "";
  hmac!: Buffer;
  scan(code: string, line: Line): Node {
    const [ref, noise, identity, adv, kind] = code.replace("https://wa.me/settings/linked_devices#", "").split(",") as [string, string, string, string, string];
    const same = (a: string, b: Uint8Array) => Buffer.from(a, "base64").equals(Buffer.from(b));
    if (!code.startsWith("https://wa.me/") || kind !== "1" || !ref.startsWith("2@") || !same(noise, line.noise) || !same(identity, line.payload.devicePairingData!.eIdent!)) throw new Error("the QR code");
    const details = proto.ADVDeviceIdentity.encode({ rawId: 77, timestamp: 1790000000, keyIndex: 3 }).finish();
    const accountSignature = Curve.sign(this.account.private, Buffer.concat([Buffer.from([6, 0]), details, line.payload.devicePairingData!.eIdent!]));
    const signed = proto.ADVSignedDeviceIdentity.encode({ details, accountSignatureKey: this.account.public, accountSignature }).finish();
    const hmac = hmacOf(Buffer.from(adv, "base64"), signed);
    return { tag: "iq", attrs: { from: "@s.whatsapp.net", type: "set", id: "9988", t: String(Math.floor(Date.now() / 1000)) }, content: [{ tag: "pair-success", attrs: {}, content: [
      { tag: "device-identity", attrs: {}, content: proto.ADVSignedDeviceIdentityHMAC.encode({ details: signed, hmac }).finish() },
      ...(this.name ? [{ tag: "biz", attrs: { name: this.name } }] : []), { tag: "platform", attrs: { name: "android" } }, { tag: "device", attrs: { jid: this.jid, lid: this.lid } }] }] };
  }
  // All of the first connection, by a code that is put in `code` when it was scanned.
  code = "";
  async link(line: Line, ms = 0) {
    const refs = Array.from({ length: 6 }, (_, i) => ({ tag: "ref", attrs: {}, content: Buffer.from(`2@${Buffer.from(crypto.getRandomValues(new Uint8Array(90))).toString("base64")}${i}`) }));
    line.send({ tag: "iq", attrs: { from: "@s.whatsapp.net", type: "set", id: "123-1", xmlns: "md" }, content: [{ tag: "pair-device", attrs: {}, content: refs }] });
    this.code = "";
    while (!this.code && !line.closed) await new Promise((done) => setTimeout(done, 30));
    if (line.closed) return;
    line.send(this.scan(this.code, line));
    this.check(await line.hear((n) => !!child(n, "pair-device-sign"), "pair-device-sign"), line);
    await new Promise((done) => setTimeout(done, ms));
    line.send({ tag: "stream:error", attrs: { code: "515" } }); line.end();
  }
  // What the device sends back.
  check(answer: Node, line: Line) {
    const inner = child(child(answer, "pair-device-sign"), "device-identity")!;
    const m = proto.ADVSignedDeviceIdentity.decode(inner.content);
    if (m.accountSignatureKey?.length || inner.attrs["key-index"] !== "3" || answer.attrs.id !== "9988") throw new Error("pair-device-sign");
    const identity = line.payload.devicePairingData!.eIdent!;
    if (!verify(identity, Buffer.concat([Buffer.from([6, 1]), m.details!, identity, this.account.public]), m.deviceSignature!)) throw new Error("the device's signature");
  }
}
const require_ = createRequire(import.meta.url);
const hmacOf = (key: Buffer, b: Uint8Array) => require_("node:crypto").createHmac("sha256", key).update(b).digest();
// libsignal says so by returning false, which baileys' own Curve.verify does not look at
export const verify = (key: Uint8Array, b: Uint8Array, signature: Uint8Array): boolean => require_("libsignal/src/curve.js").verifySignature(Buffer.concat([Buffer.from([5]), key]), b, signature) === true;
