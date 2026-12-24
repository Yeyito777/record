// How many units the clip of DC_DEMO_CLIP has, where each ends, and all of them.
import { writeFileSync } from "node:fs";
import { clip } from "../lib-stream";
const { units } = clip(...(process.env.DC_DEMO_CLIP!.split(",").map((v, i) => i ? Number(v) : v) as never as Parameters<typeof clip>));
const head = Buffer.alloc(4 + units.length * 4); head.writeUInt32LE(units.length); let end = 0;
units.forEach((u, i) => head.writeUInt32LE(end += u.data.length, 4 + i * 4));
writeFileSync(process.argv[2]!, Buffer.concat([head, ...units.map((u) => u.data)]));
