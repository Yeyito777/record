// Writes DIR/cases.bin: messages at random, as protobufjs of baileys writes them, and what is in each:
// one line for each field, "path number kind value", which the client must find and then write the same again.
import { writeFileSync } from "node:fs";
import protobuf from "protobufjs";

let seed = Number(process.env.SEED ?? 5);
const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
// WAProto.proto itself, so that its numbers and kinds are what is tried
const root = protobuf.loadSync(new URL("../../../../../node_modules/@whiskeysockets/baileys/WAProto/WAProto.proto", import.meta.url).pathname);
const out: Buffer[] = [];
const part = (b: Uint8Array) => { const n = Buffer.alloc(4); n.writeInt32LE(b.length); out.push(n, Buffer.from(b)); };
const text = () => ["", "a", "words of some length", "日本語 👍", "x".repeat(random(400))][random(5)]!;

function fill(type: protobuf.Type, deep: number): Record<string, unknown> {
  const made: Record<string, unknown> = {};
  for (const f of type.fieldsArray) {
    f.resolve();
    if (random(deep === 0 ? 3 : 6) !== 0 || f.map) continue;
    const one = (): unknown => {
      if (f.resolvedType instanceof protobuf.Type) return deep < 4 ? fill(f.resolvedType, deep + 1) : {};
      if (f.resolvedType instanceof protobuf.Enum) return Object.values(f.resolvedType.values)[0];
      switch (f.type) {
        case "string": return text();
        case "bytes": return Buffer.from(Array.from({ length: random(200) }, () => random(256)));
        case "bool": return random(2) === 1;
        case "double": case "float": return (random(2000) - 1000) / 8;
        case "uint64": case "int64": return protobuf.util.Long ? protobuf.util.Long.fromBits(random(8000000), random(8000000), f.type === "uint64") : random(8000000);
        case "int32": case "sfixed32": return random(2) ? -random(8000000) : random(8000000);
        case "sfixed64": return random(8000000);
        default: return random(8000000);
      }
    };
    made[f.name] = f.repeated ? Array.from({ length: random(4) }, one) : one();
  }
  return made;
}

// What is in it, by protobufjs' own reader and its definitions.
function tell(type: protobuf.Type, bytes: Uint8Array): string {
  const r = protobuf.Reader.create(bytes); let s = "";
  while (r.pos < r.len) {
    const tag = r.uint32(), id = tag >>> 3, kind = tag & 7, f = type.fieldsById[id]!;
    f.resolve();
    if (kind === 0) s += `${id} ${r.int64().toString()}\n`;
    else if (kind === 1) { const at = r.pos; r.skip(8); s += `${id} ${Buffer.from(bytes).readBigInt64LE(at)}\n`; }
    else if (kind === 5) { const at = r.pos; r.skip(4); s += `${id} ${Buffer.from(bytes).readInt32LE(at)}\n`; }
    else { const b = r.bytes(); s += f.resolvedType instanceof protobuf.Type ? `${id} {\n${tell(f.resolvedType, b)}}\n` : `${id} ${Buffer.from(b).toString("hex")}\n`; }
  }
  return s;
}

const names = ["Message", "WebMessageInfo", "HistorySync", "Conversation", "ClientPayload", "DeviceProps", "SyncActionValue", "SyncdPatch", "ADVSignedDeviceIdentity", "HandshakeMessage", "SenderKeyRecordStructure"];
let cases = 0;
for (let i = 0; i < 300; i++) {
  const type = root.lookupType(names[i % names.length]!);
  const bytes = type.encode(type.fromObject(fill(type, 0))).finish();
  if (bytes.length === 0 || bytes.length > 60000) continue;
  part(bytes); part(Buffer.from(tell(type, bytes))); cases++;
}
const end = Buffer.alloc(4); end.writeInt32LE(-1); out.push(end);
writeFileSync(`${process.argv[2]}/cases.bin`, Buffer.concat(out));
if (cases < 200) throw new Error("too few cases");
