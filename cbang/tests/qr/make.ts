// Writes DIR/codes.bin: texts of all sizes, and the QR codes the current client's package makes of them.
import { writeFileSync } from "node:fs";
import QRCode from "qrcode";
const out: Buffer[] = [];
const number = (v: number) => { const n = Buffer.alloc(4); n.writeInt32LE(v); out.push(n); };
let seed = 5; const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
for (const n of [1, 14, 15, 26, 27, 42, 100, 106, 122, 152, 180, 181, 213, 240, 251, 287, 300, 331, 362, 400, 412, 504, 624, 700, 900, 1000, 1300, 1700, 2000, 2331]) {
  const text = Buffer.from(Array.from({ length: n }, () => random(256)));
  const { modules } = QRCode.create([{ data: text, mode: "byte" }] as any, { errorCorrectionLevel: "M" });
  number(n); out.push(text); number(modules.size); out.push(Buffer.from(modules.data));
}
// how much more room bytes alone take than what the package mixes, for what WhatsApp's codes are like
const key = () => Buffer.from(Array.from({ length: 32 }, () => random(256))).toString("base64");
for (let i = 0; i < 20; i++) {
  const code = `https://wa.me/settings/linked_devices#2@${key()}${key()}${key().slice(0, 20 + i * 2)},${key()},${key()},${key()},1`;
  const [a, b] = [QRCode.create(code, { errorCorrectionLevel: "M" }).modules.size, QRCode.create([{ data: Buffer.from(code), mode: "byte" }] as any, { errorCorrectionLevel: "M" }).modules.size];
  if (a !== b) console.log(`${code.length} letters: ${b} instead of ${a}`);
}
number(-1);
writeFileSync(`${process.argv[2]}/codes.bin`, Buffer.concat(out));
