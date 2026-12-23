// Writes DIR/edits.txt: texts, keys pressed in them, and what ../../../src/editor.ts made of them. One in a line:
//   width, mode, cursor, text, keys, then mode, cursor and text after it, with tabs between. Cursors are in bytes,
//   \x01 is a line break, \x02 and a letter a key that types nothing.
import { writeFileSync } from "node:fs";
import { copyToClipboard, setTextClipboardSystemForTest } from "../../../src/editor-clipboard";
import { createEditorState, handleEditorKey } from "../../../src/editor";

setTextClipboardSystemForTest({ which: () => null });
let seed = Number(process.env.SEED ?? 7);
const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;

const texts = [
  "", "a", "hello world", "  two  spaces ", "foo.bar(baz, \"a b\") + x_1;", "one\ntwo\nthree", "one\n\n  two words\n\nend\n", "\n", "\n\n",
  "if (a[1] && {b: 'c'}) <tag>x</tag>", "日本語 テキスト abc", "👩‍👩‍👧 c\na😭b ❤️ d", "é e\u0301 ñ", "    indented\n        more\nnone",
  "a long line of words that goes on over more than one row of the prompt\nshort\nanother long line of words here", "it's `code` and ``more``", "Ünïcode Ärger straat",
  "((nested) (parens (deep)))", "\"open quote", "x,y,,z", "日本日本日本日本日本日本日本", "abcdefghijkl", "abcdefghijkl\nabcdefghijklm\n",
];
const names: Record<string, string> = { e: "escape", s: "shift-enter", b: "backspace", d: "delete", l: "left", r: "right", u: "up", n: "down", h: "home", z: "end", t: "tab", L: "ctrl-l", R: "ctrl-r" };
const motions = [..."hjklwbeWBE0^$"];
const typed = [..."ab .(\"é日"];
function keys(): string[] {
  const out: string[] = [];
  const add = (...k: string[]) => out.push(...k);
  for (let i = 1 + random(7); i > 0; i--) {
    if (random(4) === 0) add(pick([..."23"]));
    switch (random(16)) {
      case 0: case 1: add(pick(motions)); break;
      case 2: case 3: add(pick([..."dcy"]), pick(motions)); break;
      case 4: { const o = pick([..."dcy"]); add(o, o); break; }
      case 5: add(pick([..."dcy"]), pick([..."ia"]), pick([..."wW\"'`()[]{}<>bB"])); break;
      case 6: add(...(random(2) ? [pick([..."dcy"])] : []), pick([..."fFtT"]), pick([..."aeo (日"])); break;
      case 7: add(pick([..."xXDC~pPuuoO;,"])); break;
      case 8: add(pick([..."xXDC~pPuu"])); break;
      case 9: add(pick([..."iaIAoO"]), ...Array.from({ length: random(4) }, () => pick(typed)), ...(random(3) ? ["\x02e"] : [])); break;
      case 10: add("\x02" + pick([..."esbdlrunhztLR"])); break;
      case 11: add(pick([..."vV"]), ...Array.from({ length: random(3) }, () => pick(motions)), pick([..."ydxc~<>oDvV"])); break;
      case 12: add("v", pick([..."ia"]), pick([..."wW\"()<{"]), pick([..."ydc"])); break;
      case 13: add("r", pick(typed)); break;
      case 14: { const o = pick([..."<>"]); add(o, o); break; }
      case 15: add(pick(["\x02R", "u", "p", "P", "yy", "dd", ".", "q", "g", "Z"])); break;
    }
  }
  return out.flatMap((k) => k.length === 2 && k[0] !== "\x02" ? [...k] : [k]);
}
const bytes = (text: string) => Buffer.byteLength(text);
const flat = (text: string) => text.replaceAll("\n", "\x01");
const modes = ["insert", "normal", "visual", "visual-line"] as const;

const lines: string[] = [];
while (lines.length < Number(process.env.CASES ?? 8000)) {
  const text = pick(texts);
  const mode = pick(["insert", "normal", "normal"] as const);
  const editor = createEditorState(text, mode);
  const width = pick([12, 7, 1000]);
  editor.wrapWidth = width;
  editor.cursor = mode === "insert" ? editor.buffer.length : 0;
  const from = bytes(text.slice(0, editor.cursor));
  const pressed = mode === "insert" && random(3) ? ["\x02e", ...keys()] : keys();
  let sent = false;                 // or something that is no use to compare
  copyToClipboard("cl ip");
  for (const k of pressed) {
    const key = k[0] === "\x02" ? { type: names[k[1]!] } : { type: "char", char: k };
    const last = editor.buffer.length;
    // from an empty last line `e` goes back to the end of the line before it, which is no motion one wants
    if ((k === "e" || k === "E") && editor.mode !== "insert" && editor.cursor >= last && editor.buffer.endsWith("\n")) { sent = true; break; }
    if (editor.buffer === "" && editor.mode !== "insert" && /^[dxXD~]$/.test(k)) { sent = true; break; }       // nothing to take away counts as a change there
    const did = handleEditorKey(editor, key as any);
    // it can stop inside of an emoji, where text in bytes has no place
    if (did === "submit" || did === "quit" || /[\udc00-\udfff]/.test(editor.buffer[editor.cursor] ?? "")) { sent = true; break; }
  }
  if (sent || /[\t\x01\x02]/.test(editor.buffer)) continue;
  lines.push([width, modes.indexOf(mode), from, flat(text), pressed.join(""), modes.indexOf(editor.mode), bytes(editor.buffer.slice(0, editor.cursor)), flat(editor.buffer)].join("\t"));
}
writeFileSync(`${process.argv[2]}/edits.txt`, lines.join("\n") + "\n");
