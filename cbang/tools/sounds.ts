// Makes the sounds that dc plays into one file: tools/sounds.ts OUT IN... (anything ffmpeg reads).
// It has how many there are, and of each where it begins and ends (u32le), then packets of Opus,
// 20 ms of stereo at 48 kHz each, with their length before them (u16le).
//
//     bun tools/sounds.ts changeable/assets/sounds.bin $(for n in mute unmute deafen undeafen call-ringing call-calling
//         user-join user-leave disconnect stream-started stream-ended; do echo ../assets/sounds/discord-$n.mp3; done)
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

function packets(ogg: Buffer): Buffer[] {
  const out: Buffer[] = []; let part: Buffer[] = [];
  for (let at = 0; at < ogg.length;) {
    const n = ogg[at + 26]!; const sizes = ogg.subarray(at + 27, at + 27 + n); at += 27 + n;
    for (const size of sizes) { part.push(ogg.subarray(at, at + size)); at += size; if (size < 255) { out.push(Buffer.concat(part)); part = []; } }
  }
  return out.slice(2);                      // after what it says about itself
}
const [out, ...from] = process.argv.slice(2);
const rate = process.env.RATE ?? "96k"; const channels = process.env.CHANNELS ?? "2";
const all = from.map((name) => {
  const run = spawnSync("ffmpeg", ["-v", "error", "-i", name, "-ac", channels, "-ar", "48000", "-c:a", "libopus", "-b:a", rate, "-frame_duration", "20", "-f", "ogg", "-"], { maxBuffer: 1 << 26 });
  if (run.status !== 0) throw new Error(`${name}: ${run.stderr}`);
  return Buffer.concat(packets(run.stdout).flatMap((p) => { const n = Buffer.alloc(2); n.writeUInt16LE(p.length); return [n, p]; }));
});
const head = Buffer.alloc(4 + 8 * all.length); head.writeUInt32LE(all.length);
let at = head.length;
all.forEach((one, i) => { head.writeUInt32LE(at, 4 + i * 8); at += one.length; head.writeUInt32LE(at, 8 + i * 8); });
writeFileSync(out!, Buffer.concat([head, ...all]));
