// A fake Instagram: the world of ../../src/demo/instagram.ts behind the addresses, headers and answers
// of instagram.com. It holds dc to what the client before it says: whatever differs is a complaint.
import { buildDemoInstagramData, DemoInstagramCdn, demoInstagramCdnUrl } from "../../src/demo/instagram";
import { INSTAGRAM_DOCS } from "../../src/instagram/docids";
import { contentSummary, type IgContent, type IgMessage, type IgThread, type IgUser } from "../../src/instagram/model";

const AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";
const PAGE = 20, LISTED = 5;
const json = (body: unknown, init: ResponseInit = {}) => new Response("for (;;);" + JSON.stringify(body), { ...init, headers: { "content-type": "application/x-javascript", ...(init.headers ?? {}) } });
const text = (body: string, summary?: string) => ({ text_body: body, content: { __typename: "SlideMessageText", text_body: body } });

function picture(item: { id: string; preview: string | null; url: string | null; width: number; height: number }) {
  return { attachment_fbid: item.id, preview_cdn_url: item.preview, attachment_cdn_url: item.url, preview_width: item.width, preview_height: item.height };
}

/** What Instagram sends for a message's content. */
function content(c: IgContent, message: IgMessage): Record<string, unknown> {
  switch (c.kind) {
    case "text": return text(c.text);
    case "heart": return { content_type: "LIKE_HEART", ...text("❤") };
    case "system": return { content: { __typename: "SlideMessageAdminText", text_fragments: [{ plaintext: c.text }], is_reaction_action_log: c.reactionLog === true } };
    case "call": {
      const what = c.call.video ? "video chat" : "audio call";
      const line = c.call.outcome === "missed" ? `Missed ${what}` : `${what[0]!.toUpperCase()}${what.slice(1)} ${c.call.outcome}${c.call.duration ? ` · ${c.call.duration}` : ""}`;
      return { content_type: c.call.video ? "VIDEO_CALL_EVENT" : "AUDIO_CALL_EVENT", content: { __typename: "SlideMessageAdminText", text_fragments: [{ plaintext: line }] } };
    }
    case "media": {
      if (c.items.length > 1) return { content: { __typename: "SlideMessageMultiMediaContent", ordered_photo_video_attachments: c.items.map((item) => ({ __typename: item.video ? "SlideVideo" : "SlideImage", ...picture(item) })) } };
      return c.items[0]!.video ? { content: { __typename: "SlideMessageVideosContent", videos: c.items.map(picture) } } : { content: { __typename: "SlideMessageImageContent", attachments: c.items.map(picture) } };
    }
    case "voice": return { content: { __typename: "SlideMessageAudiosContent", audio_attachments: [{ attachment_cdn_url: c.url, playable_duration_ms: c.durationSecs * 1000 }] } };
    case "animated": return { content: { __typename: "SlideMessageAnimatedMediaContent", animated_media: [{ attachment_mp4_url: c.mp4, attachment_webp_url: c.still, preview_width: c.width, preview_height: c.height, is_sticker: c.sticker }] } };
    case "sticker": return { content: { __typename: "SlideMessageStickerContent", preview_url: c.url, alt_text: c.alt, preview_width: c.width ?? null, preview_height: c.height ?? null } };
    case "disappearing": return { content: { __typename: c.video ? "SlideMessageRavenVideoContent" : "SlideMessageRavenImageContent" } };
    case "music": return { content: { __typename: "SlideMessageMusicStickerXMAContent", title: c.title, display_artist: c.artist, preview_url: c.artwork, web_30s_preview_download_url: c.audio } };
    case "unavailable": return { tombstone_reason: "UNSENT", content: null };
    case "share": {
      const s = c.share;
      const target = s.kind === "story" ? `https://www.instagram.com/stories/${s.username}/${s.storyId ?? "1"}?reel_id=1` : s.kind === "link" ? `https://l.instagram.com/?u=${encodeURIComponent(s.url!)}&e=AT0` : `${s.url}?igsh=demo`;
      const type = s.expired ? "SlideMessageExpiredPlaceholderXMA" : s.kind === "story" || s.kind === "reel" ? "SlideMessagePortraitXMA" : "SlideMessageStandardXMA";
      const image = s.preview ? { url: s.preview, width: s.previewWidth || null, height: s.previewHeight || null } : null;
      return { content_type: s.kind === "story" ? `STORY_${(s.storyContext ?? "share").toUpperCase()}` : "XMA_SHARE",
        content: { __typename: "SlideMessageXMAContent", xma_text_body: s.text || null, xma: { __typename: type, target_url: target, title_text: s.title, caption_body_text: s.caption, header_title_text: s.author, preview_image: image } } };
    }
    default: return { content: { __typename: "SlideMessageText" }, igd_snippet: message.snippet };
  }
}

function node(m: IgMessage, all: IgMessage[]): Record<string, unknown> {
  const quoted = m.replyTo && all.find((o) => o.id === m.replyTo!.id);
  return {
    __typename: "SlideMessage", message_id: m.id, sender_fbid: m.senderFbid, sender: { id: m.senderFbid, name: m.senderName }, timestamp_ms: String(m.timestampMs), offline_threading_id: m.offlineThreadingId ?? null,
    igd_is_forwarded: m.forwarded ?? false, slide_edit_history: m.edited ? [{}] : [], reactions: m.reactions.map((r) => ({ reaction: r.emoji, sender_fbid: r.senderFbid })),
    replied_to_message: quoted ? { message_id: quoted.id, sender_fbid: quoted.senderFbid, sender: { name: quoted.senderName }, ...content(quoted.content, quoted) } : null, ...content(m.content, m),
  };
}

/** What the inbox says of a message: the kind of it, and Instagram's own line. */
function listed(m: IgMessage, viewer: string, all: IgMessage[]): Record<string, unknown> {
  const full = { ...node({ ...m, reactions: [] }, all), replied_to_message: null } as any;
  const c = m.content;
  if (c.kind === "system" && /reacted|liked/.test(c.text)) {
    const line = c.text.replace(/^\S+ /, "");
    return { ...full, content: { __typename: "SlideMessageText" }, igd_snippet: line[0]!.toUpperCase() + line.slice(1) };
  }
  if (["text", "heart", "call", "system"].includes(c.kind)) return full;
  const line = contentSummary(c);
  return { ...full, content: { __typename: "SlideMessageText" }, igd_snippet: m.senderFbid === viewer ? `You: ${line}` : line };
}

export class FakeInstagram {
  readonly data; readonly cdn; readonly port = { fast: false };
  complaints: string[] = []; asked: string[] = [];            // asked: the names of what was asked for, in order
  lost = "";                                                  // the last question that got no answer although it was done
  sent = 0; dtsg = "NAcDemo:17:1700000000"; lsd = "AVqDemoLsd"; csrf = "demo";
  next: Array<(name: string) => Response | Promise<Response> | undefined> = [];      // what the next requests get instead
  ids: Record<string, string> = {};                           // doc ids that are not what they were
  strays: IgUser[] = [{ id: "5550099", fbid: "100000000000099", username: "rosa.neu", name: "Rosa Neu" }];

  constructor(anchor = Date.now(), private latency = 60, cdn: { minDelayMs?: number; maxDelayMs?: number } = {}) {
    this.data = buildDemoInstagramData(anchor);
    this.cdn = new DemoInstagramCdn(cdn);
  }

  cookies() { return `sessionid=demo-session-not-real; csrftoken=${this.csrf}; ds_user_id=${this.data.viewer.id}`; }
  find(id: string) { return this.data.threads.find((t) => t.id === id); }
  says(id: string, words: string) {
    const t = this.find(id)!; const at = Date.now();
    t.messages.push({ id: `mid.$demosaid${at}`, senderFbid: t.users[0]!.fbid, senderName: t.users[0]!.name, timestampMs: at, reactions: [], content: { kind: "text", text: words } });
    t.lastActivityMs = at;
  }
  private wrong(what: string) { this.complaints.push(what); console.error("instagram:", what); }

  private user(u: IgUser) { return { id: u.id, pk: u.id, interop_messaging_user_fbid: u.fbid, username: u.username, full_name: u.name, is_verified: false, profile_pic_url: u.picUrl ?? null }; }
  private thread(t: IgThread, edges: unknown[], more: boolean, cursor: string | null, whole: boolean) {
    const v = this.data.viewer;
    return { as_ig_direct_thread: {
      __typename: "XFBIGDirectViewerThread", id: t.id, thread_fbid: t.id, thread_id: t.legacyId, thread_title: t.rawTitle || null, is_group: t.isGroup, thread_subtype: t.isGroup ? "IG_DIRECT_GROUP" : "IG_DIRECT_ONE_TO_ONE",
      viewer: { id: v.id, interop_messaging_user_fbid: v.fbid, ...(whole ? { username: v.username, full_name: v.name } : {}) }, users: t.users.map((u) => this.user(u)),
      last_activity_timestamp_ms: String(t.lastActivityMs), marked_as_unread: t.markedUnread, is_muted: t.muted, input_mode: t.canSend ? 0 : 1, messaging_folder_tag: whole ? null : t.folder.toUpperCase(),
      slide_read_receipts: Object.entries(t.receipts).map(([participant_fbid, at]) => ({ participant_fbid, watermark_timestamp_ms: String(at) })),
      nicknames: Object.entries(t.nicknames).map(([igid, nickname]) => ({ igid, nickname })),
      slide_messages: { edges: edges.map((n) => ({ node: n })), page_info: { has_next_page: more, end_cursor: cursor } },
    } };
  }
  private list(folder: string) {
    const threads = this.data.threads.filter((t) => t.folder === folder).sort((a, b) => b.lastActivityMs - a.lastActivityMs);
    return threads.map((t) => ({ node: this.thread(t, t.messages.slice(-LISTED).reverse().map((m) => listed(m, t.viewerFbid, t.messages)), false, null, false) }));
  }

  private run(name: string, v: any): unknown {
    const D = INSTAGRAM_DOCS;
    if (name === D.inbox.name) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v.device_id_for_iris_subscription)) this.wrong("no device id");
      const all = this.list("inbox");
      return { id: "17850000000000001", iris_inactive_subscription_uq_seq_id: "705483", threads_by_folder: { edges: all.slice(0, 3), page_info: { has_next_page: all.length > 3, end_cursor: "inbox:3" } } };
    }
    if (name === D.inboxPage.name) {
      if (v.id !== "17850000000000001" || v.count !== 15 || v.folder !== "INBOX") this.wrong("inbox page");
      const from = Number(v.cursor.slice(6)); const all = this.list("inbox");
      return { id: v.id, threads_by_folder: { edges: all.slice(from, from + 15), page_info: { has_next_page: all.length > from + 15, end_cursor: `inbox:${from + 15}` } } };
    }
    if (name === D.requests.name) return { threads_by_folder: { edges: this.list("pending"), page_info: { has_next_page: false, end_cursor: null } } };
    const t = this.find(v.thread_fbid ?? v.id ?? v.ig_thread_igid ?? v.input?.thread_id ?? "") ?? this.data.threads.find((o) => o.legacyId === v.metadata?.ig_thread_igid);
    if (name === D.thread.name) {
      if (!t) return {};
      if (v.min_uq_seq_id !== "705483") this.wrong("sequence id");
      const from = Math.max(0, t.messages.length - PAGE);
      return this.thread(t, t.messages.slice(from).reverse().map((m) => node(m, t.messages)), from > 0, `older:${from}`, true);
    }
    if (name === D.olderMessages.name) {
      if (!t || v.first !== 20) return {};
      const end = Number(v.after.slice(6)); const from = Math.max(0, end - PAGE);
      return this.thread(t, t.messages.slice(from, end).reverse().map((m) => node(m, t.messages)), from > 0, `older:${from}`, true);
    }
    if (name === D.search.name) {
      const wanted = v.data.query.toLowerCase();
      if (v.data.search_surface !== "web_top_search" || v.hasQuery !== true) this.wrong("search");
      return { users: [...this.data.people, ...this.strays].filter((u) => u.username.includes(wanted) || u.name.toLowerCase().includes(wanted)).map((u) => ({ user: this.user(u) })) };
    }
    if (name === D.sendText.name) {
      const words = v.text.sensitive_string_value; const at = Date.now(); const id = `mid.$demosent${++this.sent}`;
      if (!/^\d{15,19}$/.test(v.offline_threading_id)) this.wrong("no offline threading id");
      let to = t;
      if (!to) {
        const u = [...this.data.people, ...this.strays].find((o) => o.id === v.recipient_igids?.[0]);
        if (!u) return null;
        to = { ...structuredClone(this.data.threads[2]!), id: `3401200000000${u.id}`, legacyId: `340282366841710300${u.id.padStart(21, "0")}`, rawTitle: "", users: [u], messages: [], receipts: {}, folder: "inbox" };
        this.data.threads.push(to);
      }
      const quoted = to.messages.find((m) => m.id === v.reply_to_message_id);
      if (v.reply_to_message_id && !quoted) this.wrong("answers nothing");
      to.messages.push({ id, senderFbid: this.data.viewer.fbid, senderName: this.data.viewer.name, timestampMs: at, content: { kind: "text", text: words }, reactions: [], offlineThreadingId: v.offline_threading_id,
        ...(quoted ? { replyTo: { id: quoted.id, senderFbid: quoted.senderFbid, senderName: quoted.senderName, summary: contentSummary(quoted.content) } } : {}) });
      to.lastActivityMs = at; to.receipts[this.data.viewer.fbid] = at;
      return { message_id: id, timestamp_ms: String(at) };
    }
    if (name === D.react.name) {
      const m = t?.messages.find((o) => o.id === v.input.message_id); const us = this.data.viewer.fbid;
      if (!m) return null;
      m.reactions = m.reactions.filter((r) => r.senderFbid !== us);
      if (v.input.reaction_status === "created") m.reactions.push({ emoji: v.input.emoji, senderFbid: us });
      return { success: true };
    }
    if (name === D.markRead.name) {
      const m = t?.messages.find((o) => o.id === v.data.message_id);
      if (!t || !m) return null;
      t.receipts[this.data.viewer.fbid] = m.timestampMs; t.markedUnread = false;
      return { watermark_timestamp_ms: String(m.timestampMs) };
    }
    if (name === D.acceptRequest.name) { if (!t) return null; t.folder = "inbox"; return { success: true }; }
    return undefined;
  }

  /** The answer to a request to instagram.com or its picture servers; null for any other host. */
  async answer(request: Request): Promise<Response | null> {
    const host = request.headers.get("host") ?? ""; const url = new URL(request.url); const h = (name: string) => request.headers.get(name);
    if (host === "static.cdninstagram.com") {
      if (h("cookie")) this.wrong("cookies for the scripts");
      this.asked.push("script");
      return new Response(`x();__d("${INSTAGRAM_DOCS.thread.name}_instagramRelayOperation",[],(function(t,n,r,o,a,i){a.exports="${this.ids[INSTAGRAM_DOCS.thread.name] ?? "1"}"}),null);`);
    }
    if (host.endsWith(".cdninstagram.com")) {
      if (h("cookie") || h("user-agent") !== "Bun/1.4.4") this.wrong(`a picture: ${h("user-agent")}`);
      if (url.pathname.includes("/t51.2885-19/") && !["image/*", "*/*"].includes(h("accept") ?? "")) this.wrong("accept");
      return this.cdn.fetch(new URL(`https://${host}${url.pathname}${url.search}`), null);
    }
    if (host !== "www.instagram.com") return null;
    if (h("user-agent") !== AGENT) this.wrong("user agent");
    const jar = Object.fromEntries((h("cookie") ?? "").split("; ").map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]));
    if (jar.sessionid !== "demo-session-not-real") { this.asked.push("stranger"); return new Response("", { status: 302, headers: { location: "https://www.instagram.com/accounts/login/" } }); }
    if (jar.csrftoken !== this.csrf || jar.ds_user_id !== this.data.viewer.id) this.wrong("cookies");
    await Bun.sleep(this.latency);
    if (url.pathname === "/") {
      this.asked.push(h("accept") === "text/html" ? "scripts" : "page");
      if (h("accept") !== "text/html,application/xhtml+xml" && h("accept") !== "text/html") this.wrong("accept");
      const early = this.next.shift()?.("page"); if (early) return early;
      return new Response(`<html>${"<p>x</p>".repeat(20000)}<script>["DTSGInitialData",[],{"token":"${this.dtsg}"},258],["LSD",[],{"token":"${this.lsd}"},323]</script><script src="https:\\/\\/static.cdninstagram.com\\/rsrc.php\\/v4\\/y1\\/demo.js?_nc_x=1"></script></html>`, { headers: { "content-type": "text/html" } });
    }
    if (h("x-ig-app-id") !== "936619743392459" || h("x-asbd-id") !== "359341" || h("x-csrftoken") !== this.csrf || h("accept") !== "*/*" || h("origin") !== "https://www.instagram.com") this.wrong("headers");
    if (url.pathname.startsWith("/api/v1/media/")) {
      this.asked.push("reel");
      if (h("x-requested-with") !== "XMLHttpRequest" || !h("x-ig-www-claim") || !/\/reel\/[^/]+\/$/.test(h("referer") ?? "")) this.wrong("reel headers");
      const id = url.pathname.split("/")[4]!;
      const early = this.next.shift()?.("reel"); if (early) return early;
      return new Response(JSON.stringify({ status: "ok", items: [{ video_versions: [{ url: demoInstagramCdnUrl(id, { width: 720, height: 1280 }, "mp4", "o1/v/t16") }], user: { username: "natgeo" } }] }), { headers: { "content-type": "application/json" } });
    }
    const raw = await request.text(); const body = new URLSearchParams(raw); const name = body.get("fb_api_req_friendly_name") ?? ""; const doc = Object.values(INSTAGRAM_DOCS).find((d) => d.name === name);
    this.asked.push(name);
    if (!doc) { this.wrong(`no such operation: ${name}`); return json({ errors: [{ message: "?" }] }); }
    if (url.pathname !== (doc.route === "api" ? "/api/graphql" : "/graphql/query") || request.method !== "POST") this.wrong(`route of ${name}`);
    if ([...body.keys()].join() !== "av,__d,__user,__a,__comet_req,fb_dtsg,lsd,fb_api_caller_class,fb_api_req_friendly_name,server_timestamps,variables,doc_id") this.wrong("the order of the fields");
    if (raw !== body.toString()) this.wrong("how the fields are written");
    if (h("x-fb-friendly-name") !== name || h("x-root-field-name") !== doc.root || h("x-fb-lsd") !== body.get("lsd") || !h("referer")?.startsWith("https://www.instagram.com/")) this.wrong(`headers of ${name}`);
    if (body.get("av") !== this.data.viewer.id) this.wrong("av");
    const early = await this.next.shift()?.(name);
    if (early) { if (this.lost === name) { this.lost = ""; this.run(name, JSON.parse(body.get("variables")!)); } return early; }
    if (body.get("fb_dtsg") !== this.dtsg || body.get("lsd") !== this.lsd) return json({ error: 1357004, errorSummary: "Sorry, something went wrong" });
    if (body.get("doc_id") !== (this.ids[name] ?? doc.docId)) return json({ errors: [{ message: "The GraphQL document with ID was not found" }] });
    const data = this.run(name, JSON.parse(body.get("variables")!));
    const headers = new Headers({ "content-type": "application/x-javascript" });
    headers.append("set-cookie", "rur=\"EAG\\054demo\"; Domain=.instagram.com; Path=/; Secure"); headers.append("set-cookie", "wd=\"\"; Max-Age=0; Path=/");
    const all = JSON.stringify({ data: { [doc.root]: data, ...(name === INSTAGRAM_DOCS.requests.name ? { spamMailbox: { threads_by_folder: { edges: [] } } } : {}) }, extensions: { is_final: true } });
    return new Response(`for (;;);${all}${name === INSTAGRAM_DOCS.thread.name ? "\n{\"label\":\"later\"}" : ""}`, { headers });
  }
}
