// The fake WhatsApp for ./demo and tests of the screen. Usage: DIR PID (which it ends with). It takes any account.
// POST /test/scan with what the QR code says is the phone scanning it; /test/cut, /test/replace and /test/unlink
// end the connection as WhatsApp would.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { PhoneOf, WhatsApp, child, type Line, type Node } from "./lib-whatsapp";

const [dir, pid] = [process.argv[2]!, Number(process.argv[3])];
const phone = new PhoneOf(); let code = ""; let line: Line | null = null; let uploaded = false;
const now = () => String(Math.floor(Date.now() / 1000));

async function link(each: Line) {
  const refs = Array.from({ length: 6 }, (_, i) => ({ tag: "ref", attrs: {}, content: Buffer.from(`2@${Buffer.from(crypto.getRandomValues(new Uint8Array(90))).toString("base64")}${i}`) }));
  each.send({ tag: "iq", attrs: { from: "@s.whatsapp.net", type: "set", id: "123-1", xmlns: "md" }, content: [{ tag: "pair-device", attrs: {}, content: refs }] });
  code = "";
  while (!code && !each.closed) await new Promise((done) => setTimeout(done, 30));
  if (each.closed) return;
  each.send(phone.scan(code, each));
  phone.check(await each.hear((n) => !!child(n, "pair-device-sign"), "pair-device-sign"), each);
  await new Promise((done) => setTimeout(done, Number(process.env.DC_LINK_MS ?? 300)));
  each.send({ tag: "stream:error", attrs: { code: "515" } }); each.end();
}
async function serve(each: Line) {
  each.send({ tag: "success", attrs: { t: now(), lid: phone.lid } });
  for (;;) {
    const node = await each.hear(() => true, "anything", 1e9).catch(() => null);
    if (!node) return;
    if (node.tag !== "iq") continue;
    if (child(node, "remove-companion-device")) { each.send({ tag: "stream:error", attrs: { code: "401" }, content: [{ tag: "conflict", attrs: { type: "device_removed" } }] }); each.end(); return; }
    each.answer(node, answer(node));
  }
}
function answer(node: Node): Node[] {
  if (child(node, "count")) return [{ tag: "count", attrs: { value: uploaded ? "100" : "0" } }];
  if (child(node, "list") && node.attrs.xmlns === "encrypt") uploaded = true;
  if (child(node, "digest")) return [{ tag: "digest", attrs: {}, content: [] }];
  return [];
}

const wa = new WhatsApp({ key: readFileSync(`${dir}/../../data/key.pem`), cert: readFileSync(`${dir}/../../data/cert.pem`) }, async (each) => { line = each; await (each.payload.devicePairingData ? link(each) : serve(each)); });
wa.other = (path, body) => {
  if (path === "/test/scan") code = body.toString();
  else if (path === "/test/cut") line?.cut();
  else if (path === "/test/replace") { line?.send({ tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "replaced" } }] }); line?.end(); }
  else if (path === "/test/unlink") { line?.send({ tag: "failure", attrs: { reason: "401" } }); line?.end(); }
  return wa.wrongs.splice(0).join("\n");
};
await wa.listen();
writeFileSync(`${dir}/whatsapp-root.bin`, wa.root);
writeFileSync(`${dir}/whatsapp.tmp`, `port ${wa.port}\nkey ${Buffer.from(wa.root).toString("base64")}\n`); renameSync(`${dir}/whatsapp.tmp`, `${dir}/whatsapp.txt`);
setInterval(() => { try { process.kill(pid, 0); } catch { process.exit(); } }, 500);
