// What the tests of calls need of Discord's voice server, and other people in the call: they use
// `davey`, the library that the dc of ../../src uses, which is found through the main checkout.
import { createSign, generateKeyPairSync, createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";

const git = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: import.meta.dir, encoding: "utf8" }).trim();
const found = [join(import.meta.dir, "../../node_modules/@snazzah/davey"), join(dirname(git), "node_modules/@snazzah/davey")].find((each) => existsSync(each));
export const davey = require(found ?? "@snazzah/davey") as any;

export const CHANNEL = "918273645546372819";
export const u8 = (v: number) => Buffer.from([v & 255]);
export const u16 = (v: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); return b; };
export const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
export const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(v); return b; };
const size = (n: number) => n < 64 ? u8(n) : n < 16384 ? u16(0x4000 | n) : u32((0x80000000 | n) >>> 0);
export const vec = (...parts: Buffer[]) => { const all = Buffer.concat(parts); return Buffer.concat([size(all.length), all]); };

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const raw = keys.publicKey.export({ format: "jwk" });
const point = Buffer.concat([u8(4), Buffer.from(raw.x!, "base64url"), Buffer.from(raw.y!, "base64url")]);
/** The server's ExternalSender, as opcode 25 carries it. */
export const sender = Buffer.concat([vec(point), u16(1), vec(Buffer.from("discord"))]);

function signed(label: string, content: Buffer): Buffer {
  return createSign("sha256").update(Buffer.concat([vec(Buffer.from("MLS 1.0 " + label)), vec(content)])).sign(keys.privateKey);
}

/** One proposal of the server, and what it is referred to by. */
export function proposal(epoch: bigint, body: Buffer, channel = CHANNEL): { message: Buffer; ref: Buffer } {
  const content = Buffer.concat([u16(1), u16(1), vec(u64(BigInt(channel))), u64(epoch), u8(2), u32(0), vec(), u8(2), body]);
  const message = Buffer.concat([content, vec(signed("FramedContentTBS", content))]);
  const ref = createHash("sha256").update(Buffer.concat([vec(Buffer.from("MLS 1.0 Proposal Reference")), vec(message.subarray(2))])).digest();
  return { message, ref };
}
export const adding = (epoch: bigint, keyPackage: Buffer, channel = CHANNEL) => proposal(epoch, Buffer.concat([u16(1), keyPackage]), channel);
export const removing = (epoch: bigint, leaf: number, channel = CHANNEL) => proposal(epoch, Buffer.concat([u16(3), u32(leaf)]), channel);
