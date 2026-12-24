// An account of the fake WhatsApp (lib-whatsapp.ts): what its phone tells a new device of chats and people, and what the
// server keeps for all its devices. Made and read with baileys' own code, so that both sides are not wrong the same way.
//
//     const it = new Account(phone);
//     await it.history({ syncType: 0, conversations: [...] })   a ProtocolMessage that tells of a piece of history
//     it.share()                                                one with the keys of the app state
//     await it.set({ mute: -1 }, jid)                           another device mutes a chat (baileys' ChatModification)
//     it.answer(node)                                           what the server answers to an <iq>; null: not one of these
//     it.file(path)                                             a file of mmg.whatsapp.net or pps.whatsapp.net
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { proto } from "@whiskeysockets/baileys/WAProto/index.js";
import { chatModificationToAppPatch, decodePatches, decodeSyncdSnapshot, encodeSyncdPatch, newLTHashState } from "@whiskeysockets/baileys/lib/Utils/chat-utils.js";
import { encryptedStream } from "@whiskeysockets/baileys/lib/Utils/messages-media.js";
import { expandAppStateKeys } from "whatsapp-rust-bridge";
import { child, type Node, type PhoneOf } from "./lib-whatsapp";

const hmac = (key: Uint8Array, ...parts: Uint8Array[]) => { const h = createHmac("sha256", key); for (const p of parts) h.update(p); return h.digest(); };
const be8 = (n: number) => { const b = Buffer.alloc(8); b.writeUInt32BE(n, 4); return b; };
const quiet: any = { trace() {}, debug() {}, info() {}, warn(_: unknown, what: string) { throw new Error(what); }, error() {} };
export const COLLECTIONS = ["critical_block", "critical_unblock_low", "regular_high", "regular_low", "regular"];

export type Group = { subject: string; members: string[]; ephemeral?: number; lid?: boolean };
class Collection { state: any = newLTHashState(); patches: any[] = []; records = new Map<string, any>(); }

export class Account {
  phone: PhoneOf; files = new Map<string, Buffer>(); got: string[] = []; wrongs: string[] = [];
  keys = new Map<string, Buffer>(); key = "";                                       // of the app state; the one in use, in base64
  parts = new Map(COLLECTIONS.map((name) => [name, new Collection()]));
  groups = new Map<string, Group>(); pictures = new Map<string, Buffer | number>();    // a number: the error that is answered
  props: Record<string, string> = {}; receipts = "all"; patchesAtOnce = 2; refuse = 0; silent = false;    // refuse: so many patches of the client; silent: no answer about the app state
  changed: (action: any, index: string[]) => void = () => {};                       // the client has changed something
  constructor(phone: PhoneOf) { this.phone = phone; this.rekey(); }

  rekey() { this.key = randomBytes(6).toString("base64"); this.keys.set(this.key, randomBytes(32)); }
  private getKey = async (id: string) => this.keys.has(id) ? { keyData: this.keys.get(id)! } as any : null;
  file(path: string) { this.got.push(path); return this.files.get(path); }

  private async seal(clear: Uint8Array, kind: string) {
    const e = await encryptedStream(Buffer.from(clear) as any, kind as any); const sealed = readFileSync(e.encFilePath); unlinkSync(e.encFilePath);
    const directPath = `/v/t62.${this.files.size}/${randomBytes(6).toString("hex")}?ccb=11-4&oh=01_x&oe=66`;
    this.files.set(directPath, sealed);
    return { mediaKey: e.mediaKey, directPath, fileSha256: e.fileSha256, fileEncSha256: e.fileEncSha256, fileLength: e.fileLength };
  }

  // ---- the phone ----

  async history(piece: proto.IHistorySync, { inline = false, request = "" } = {}) {
    const packed = deflateSync(proto.HistorySync.encode(piece as any).finish());
    const file = inline ? { initialHistBootstrapInlinePayload: packed } : await this.seal(packed, "md-msg-hist");
    return proto.Message.ProtocolMessage.encode({ type: 5, historySyncNotification: { ...file, syncType: piece.syncType as any, chunkOrder: 1, progress: 50, ...(request ? { peerDataRequestSessionId: request } : {}) } } as any).finish();
  }
  share(only?: string) {
    const keys = [...this.keys].filter(([id]) => !only || id === only).map(([id, keyData]) => ({ keyId: { keyId: Buffer.from(id, "base64") }, keyData: { keyData, fingerprint: { rawId: 1, currentIndex: 0, deviceIndexes: [0] }, timestamp: Date.now() } }));
    return proto.Message.ProtocolMessage.encode({ type: 6, appStateSyncKeyShare: { keys } } as any).finish();
  }

  // ---- the state all devices share ----

  // With `kept` what the patch says is in a file, as long ones are.
  async change(patch: any, kept = false) {
    const part = this.parts.get(patch.type)!; patch.syncAction.timestamp = Date.now();
    const made = await encodeSyncdPatch(patch, this.key, part.state, this.getKey);
    let p: any = { ...made.patch, version: { version: made.state.version } };
    if (kept) p = { ...p, mutations: [], externalMutations: await this.seal(proto.SyncdMutations.encode({ mutations: made.patch.mutations } as any).finish(), "md-app-state") };
    this.keep(part, made.state, p, made.patch.mutations);
  }
  private keep(part: Collection, state: any, patch: any, mutations: any[]) {
    part.state = state; part.patches[state.version] = proto.SyncdPatch.encode(patch).finish();
    for (const m of mutations) { const at = Buffer.from(m.record.index.blob).toString("base64"); if (m.operation === 1) part.records.delete(at); else part.records.set(at, m.record); }
  }
  async set(what: any, jid: string, kept = false) { await this.change(chatModificationToAppPatch(what, jid), kept); }
  tell(type: string): Node { return { tag: "notification", attrs: { from: "@s.whatsapp.net", type: "server_sync", id: `${++this.told}`, t: `${Math.floor(Date.now() / 1000)}` }, content: [{ tag: "collection", attrs: { name: type, version: `${this.parts.get(type)!.state.version}` } }] }; }
  told = 5000;

  private async snapshot(name: string) {
    const part = this.parts.get(name)!; const id = Buffer.from(this.key, "base64"); const { version, hash } = part.state;
    const m = proto.SyncdSnapshot.encode({ version: { version }, records: [...part.records.values()], keyId: { id }, mac: hmac(expandAppStateKeys(this.keys.get(this.key)!).snapshotMacKey, hash, be8(version), Buffer.from(name)) } as any).finish();
    await decodeSyncdSnapshot(name as any, proto.SyncdSnapshot.decode(m), this.getKey, undefined, true, quiet);
    return proto.ExternalBlobReference.encode(await this.seal(m, "md-app-state") as any).finish();
  }
  private async sync(collection: Node): Promise<Node> {
    const { name, version, return_snapshot } = collection.attrs as any; const part = this.parts.get(name)!; const own = child(collection, "patch");
    if (own) {
      if (+version !== part.state.version) throw new Error(`a patch upon version ${version} of ${name}, which is at ${part.state.version}`);
      if (this.refuse > 1) { this.refuse--; throw 409; }
      if (this.refuse > 0) { this.refuse--; return { tag: "collection", attrs: { name, type: "error" }, content: [{ tag: "error", attrs: { code: "409", text: "conflict" } }] }; }
      const read = (): any => ({ ...proto.SyncdPatch.decode(own.content), version: { version: +version + 1 } }); const patch = read();
      const { state, mutationMap } = await decodePatches(name, [read()], part.state, this.getKey, {} as any, undefined, quiet, true);
      this.keep(part, state, patch, patch.mutations);
      for (const [index, m] of Object.entries(mutationMap) as any) this.changed(m.syncAction.value, JSON.parse(index));
      return { tag: "collection", attrs: { name, version: `${+version + 1}` } };
    }
    const content: Node[] = []; let at = +version;
    if (return_snapshot === "true" && part.state.version > 0) { content.push({ tag: "snapshot", attrs: {}, content: await this.snapshot(name) }); at = part.state.version; }
    const patches: Node[] = [];
    while (at < part.state.version && patches.length < this.patchesAtOnce) { at++; patches.push({ tag: "patch", attrs: {}, content: part.patches[at] }); }
    if (patches.length) content.push({ tag: "patches", attrs: {}, content: patches });
    return { tag: "collection", attrs: { name, version: `${at}`, ...(at < part.state.version ? { has_more_patches: "true" } : {}) }, ...(content.length ? { content } : {}) };
  }

  // ---- the server ----

  group(id: string): Node {
    const g = this.groups.get(id)!;
    return { tag: "group", attrs: { id: id.split("@")[0]!, subject: g.subject, s_t: "1700000000", creation: "1700000000", size: `${g.members.length}`, ...(g.lid ? { addressing_mode: "lid" } : {}) }, content: [
      ...g.members.map((jid, i) => ({ tag: "participant", attrs: { jid, ...(i === 0 ? { type: "superadmin" } : {}) } })), ...(g.ephemeral ? [{ tag: "ephemeral", attrs: { expiration: `${g.ephemeral}` } }] : [])] };
  }
  // The content of the answer, or an error with its number, or silence.
  async answer(node: Node): Promise<Node[] | number | "silence" | null> {
    const { xmlns, type } = node.attrs;
    if (xmlns === "abt") return [{ tag: "props", attrs: { hash: "h4sh" }, content: Object.entries(this.props).map(([config_code, config_value]) => ({ tag: "prop", attrs: { config_code, config_value } })) }];
    if (xmlns === "blocklist") return [{ tag: "list", attrs: {}, content: [] }];
    if (xmlns === "privacy") return [{ tag: "privacy", attrs: {}, content: [{ tag: "category", attrs: { name: "readreceipts", value: this.receipts } }, { tag: "category", attrs: { name: "last", value: "contacts" } }] }];
    if (xmlns === "urn:xmpp:whatsapp:dirty") return [];
    if (xmlns === "w:g2" && type === "get") return child(node, "participating") ? [{ tag: "groups", attrs: {}, content: [...this.groups.keys()].map((id) => this.group(id)) }] : this.groups.has(node.attrs.to!) ? [this.group(node.attrs.to!)] : 404;
    if (xmlns === "w:sync:app:state" && this.silent) return "silence";
    if (xmlns === "w:sync:app:state") {
      try { return [{ tag: "sync", attrs: {}, content: await Promise.all((child(node, "sync")!.content as Node[]).map((each) => this.sync(each))) }]; } catch (e) { if (typeof e === "number") return e; throw e; }
    }
    if (xmlns === "w:profile:picture") {
      const p = this.pictures.get(node.attrs.target!) ?? 404;
      if (typeof p === "number") return p === 0 ? "silence" : p;
      const path = `/v/t61.24694-24/${node.attrs.target!.split("@")[0]}.jpg?stp=dst-jpg_s96x96`; this.files.set(path, p);
      return [{ tag: "picture", attrs: { id: "1700000001", type: "preview", url: `https://pps.whatsapp.net${path}`, direct_path: path } }];
    }
    return null;
  }
}
