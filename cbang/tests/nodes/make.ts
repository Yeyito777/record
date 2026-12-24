// Writes DIR/cases.bin: nodes at random as baileys writes them, and what is in them as baileys reads them.
// Kinds: 0 to be read and written again the same, 1 to be read only.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { encodeBinaryNode } from "@whiskeysockets/baileys/lib/WABinary/encode.js";
import { decodeBinaryNode } from "@whiskeysockets/baileys/lib/WABinary/decode.js";
import { DOUBLE_BYTE_TOKENS, SINGLE_BYTE_TOKENS } from "@whiskeysockets/baileys/lib/WABinary/constants.js";

let seed = Number(process.env.SEED ?? 9);
const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;
const words = [...SINGLE_BYTE_TOKENS.slice(1), ...DOUBLE_BYTE_TOKENS.flat()];
const digits = (n: number) => Array.from({ length: n }, () => random(10)).join("");
const hex = (n: number) => Array.from({ length: n }, () => "0123456789ABCDEF"[random(16)]).join("");
const text = (): string => pick([
  () => pick(words), () => pick(words), () => digits(1 + random(30)), () => hex(1 + random(40)), () => `${digits(5)}.${digits(5)}-${random(99)}`,
  () => digits(127), () => digits(128), () => "3EB0" + hex(18), () => "", () => "some words", () => "日本 👍 ñ", () => "x".repeat(random(700)),
  () => `${digits(11)}@s.whatsapp.net`, () => `${digits(15)}@lid`, () => `${digits(18)}@g.us`, () => `${digits(11)}:${1 + random(250)}@s.whatsapp.net`,
  () => `${digits(15)}:${1 + random(250)}@lid`, () => `${digits(9)}:9@hosted`, () => `${digits(9)}:99@hosted.lid`, () => "@s.whatsapp.net", () => "status@broadcast",
])();
const bytes = () => Buffer.from(Array.from({ length: pick([0, 1, 32, 255, 256, 3000]) }, () => random(256)));

function node(deep: number): any {
  const attrs: Record<string, string> = {};
  for (let i = random(6); i > 0; i--) attrs[random(4) ? pick(words) : `name${random(99)}`] = text();
  const made: any = { tag: random(4) ? pick(words) : `tag-${random(99)}`, attrs };
  const kind = random(deep > 4 ? 3 : 6);
  if (kind === 1) made.content = bytes();
  else if (kind === 2) made.content = text();
  else if (kind > 2) made.content = Array.from({ length: random(60) === 0 ? 300 : random(5) }, () => node(deep + 1));
  return made;
}

const line = (b: Uint8Array | string) => `${Buffer.from(b as any).toString("hex")}\n`;
function tell(n: any): string {
  let s = `<${line(n.tag)}`;
  for (const [k, v] of Object.entries(n.attrs)) s += `=${line(k)}${line(v as string)}`;
  if (Array.isArray(n.content)) for (const c of n.content) s += tell(c);
  else if (n.content !== undefined) s += `:${line(n.content)}`;
  return s + ">\n";
}

const out: Buffer[] = [];
const number = (v: number) => { const n = Buffer.alloc(4); n.writeInt32LE(v); out.push(n); };
async function one(kind: number, b: Buffer): Promise<void> {
  const said = Buffer.from(tell(await decodeBinaryNode(b)));
  if (b.length > 100000 || said.length > 400000) return;
  number(kind); number(b.length); out.push(b); number(said.length); out.push(said);
}
for (let i = 0; i < 400; i++) {
  const b = encodeBinaryNode(node(i % 5)); await one(0, b);
  if (i % 4 === 0) await one(1, Buffer.concat([Buffer.from([2]), deflateSync(b.subarray(1))]));
}
// what baileys reads but never writes: <iq from=...> with addresses of Facebook's and others'
const packed = (s: string) => [255, (s.length + 1) >> 1 | (s.length & 1) << 7, ...(s + (s.length & 1 ? "?" : "")).match(/../g)!.map((p) => Number(p[0]) << 4 | (p[1] === "?" ? 15 : Number(p[1])))];
const token = (w: string) => SINGLE_BYTE_TOKENS.indexOf(w);
for (const from of [
  [246, ...packed("123456"), 0, 7, 252, 9, ...Buffer.from("messenger")], [245, ...packed("55512"), 1, 2, 0, 3, 252, 7, ...Buffer.from("interop")],
  [245, ...packed("55512"), 0, 2, 0, 3, 252, 5, ...Buffer.from("other")], [247, 0, 0, ...packed("4917")], [247, 5, 3, ...packed("4917")],
]) await one(1, Buffer.from([0, 248, 3, token("iq"), token("from"), ...from]));
number(-1);
writeFileSync(`${process.argv[2]}/cases.bin`, Buffer.concat(out));
