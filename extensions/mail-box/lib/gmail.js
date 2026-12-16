// Gmail API (https://developers.google.com/gmail/api): the new emails of an account (Inbox with its
// tabs, and Spam: codes land there too), one email with its text / HTML body, and sending one.
import { buildRaw, fromB64url } from "./mime.js";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_BODY = 300_000;

/** An error from the mail service. `expired`: the token is no longer valid (renew it, then retry). */
export class MailError extends Error {
  constructor(message, { expired = false, retry = false, status = 0 } = {}) {
    super(message);
    this.expired = expired;
    this.retry = retry;
    this.status = status; // HTTP status (0: no answer)
  }
}

/** How long one request may take (a send with an attachment gets longer). */
export const CALL_TIMEOUT_MS = 60_000;
export const SEND_TIMEOUT_MS = 120_000;

/**
 * The last request of a send failed with no answer or a server error: the service may have sent
 * the email anyway. Not retried (that could send it twice); the user is told to check Sent.
 */
export async function sendCall(call, ...args) {
  try {
    return await call(...args);
  } catch (e) {
    if (e instanceof MailError && e.retry && e.status !== 429) {
      e.retry = false;
      e.maybeSent = true;
      e.message += " It may have been sent: check the Sent folder before sending it again.";
    }
    throw e;
  }
}

async function call(token, path, init = {}) {
  let res;
  try {
    res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS), ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  } catch (e) {
    throw new MailError(`Cannot reach Gmail (${e.message}).`, { retry: true });
  }
  if (res.ok) return res.json();
  const j = await res.json().catch(() => ({}));
  const msg = j.error?.message || `HTTP ${res.status}`;
  if (res.status === 401) throw new MailError(`Gmail: ${msg}`, { expired: true, status: 401 });
  // Gmail's per-user rate limit comes as 403 rateLimitExceeded / userRateLimitExceeded.
  const limited = res.status === 429 || (res.status === 403 && /rate ?limit/i.test(JSON.stringify(j.error?.errors || j.error?.status || msg)));
  throw new MailError(`Gmail: ${msg}`, { retry: limited || res.status >= 500, status: limited ? 429 : res.status });
}

const header = (headers, name) => (headers || []).find((h) => h.name.toLowerCase() === name)?.value || "";

/** The text and HTML bodies of a message (its parts, nested). Large parts are fetched as attachments. */
async function bodies(token, id, payload) {
  const out = { text: "", html: "" };
  const walk = async (p, depth = 0) => {
    if (!p || depth > 8) return;
    if (p.parts?.length) {
      for (const c of p.parts) await walk(c, depth + 1);
      return;
    }
    const type = String(p.mimeType || "").toLowerCase();
    if ((type !== "text/plain" && type !== "text/html") || p.filename) return;
    if (type === "text/plain" ? out.text : out.html) return;
    let data = p.body?.data;
    if (!data && p.body?.attachmentId) data = (await call(token, `/messages/${id}/attachments/${p.body.attachmentId}`)).data;
    if (!data) return;
    const charset = /charset="?([\w.:-]+)/i.exec(header(p.headers, "content-type"))?.[1] || "utf-8";
    const s = fromB64url(data, charset).slice(0, MAX_BODY);
    if (type === "text/plain") out.text = s;
    else out.html = s;
  };
  await walk(payload);
  return out;
}

const decode = (s) => String(s || "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** At most this many ids are listed in one query (500 a page). */
const MAX_LISTED = 2_000;

/** The ids matching `q`, newest first: { ids, truncated } (truncated: more than MAX_LISTED). */
async function listIds(token, q) {
  const ids = [];
  let page = "";
  do {
    const r = await call(token, `/messages?maxResults=500&includeSpamTrash=true&q=${encodeURIComponent(q)}${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
    for (const m of r.messages || []) ids.push(m.id);
    page = r.nextPageToken || "";
  } while (page && ids.length < MAX_LISTED);
  return { ids, truncated: !!page };
}

/**
 * The emails received since `since` (ms) that are not in `seen`, OLDEST first: at most `max`, read in
 * full. Sent mail, drafts, chats and the trash are left out. Oldest first, so the reading position
 * (the newest email read) never jumps over emails not read yet: after a time offline, every email of
 * the gap is read, `max` at a time. Returns { messages, skipped (ids not to read again), more }.
 */
export async function fetchNew(token, since, seen, max = 20) {
  const start = Math.floor(since / 1000);
  const q = `after:${start} -in:sent -in:drafts -in:chats -in:trash`;
  // Every id since then (Gmail lists newest first, without dates): then the oldest unread ones.
  let { ids: listed, truncated } = await listIds(token, q);
  let windowEnd = 0;
  if (truncated) {
    // More than can be listed: the oldest of the newest would skip the gap's start for good.
    // List a window from `since` instead, made shorter while it is too full, longer while empty.
    const now = Math.floor(Date.now() / 1000);
    let span = 86_400;
    windowEnd = 0;
    for (let i = 0; i < 24; i++) {
      const w = await listIds(token, `${q} before:${start + span}`);
      if (w.truncated && span > 600) span = Math.floor(span / 2);
      else if (!w.ids.length && start + span < now) span *= 2;
      else {
        listed = w.ids;
        windowEnd = (start + span) * 1000;
        break;
      }
    }
  }
  const unread = listed.reverse().filter((id) => !seen.has(id));
  const ids = unread.slice(0, max);
  const out = [];
  const skipped = [];
  for (const id of ids) {
    const m = await call(token, `/messages/${id}?format=full`);
    const h = m.payload?.headers || [];
    const labels = m.labelIds || [];
    if (labels.includes("SENT") && !labels.includes("INBOX")) {
      skipped.push(id);
      continue;
    }
    const b = await bodies(token, id, m.payload);
    out.push({
      id: m.id,
      threadId: m.threadId,
      at: Number(m.internalDate) || Date.now(),
      from: header(h, "from"),
      to: header(h, "to"),
      subject: header(h, "subject"),
      snippet: decode(m.snippet),
      text: b.text,
      html: b.html,
      folder: labels.includes("SPAM") ? "Spam" : labels.includes("INBOX") ? "Inbox" : "",
    });
  }
  // Gmail's order is by date only roughly: the reader sorts them, and goes on while there are more.
  // A window with nothing new: the reader moves on to its end (else it would list it again and again).
  return { messages: out, skipped, more: unread.length > max || truncated, ...(windowEnd && !unread.length ? { skipTo: windowEnd } : {}) };
}

/**
 * The headers a reply to email `id` needs: { threadId, inReplyTo, references }, or null when it is no
 * longer there (deleted): the email then goes as a new one.
 */
async function replyHeaders(token, id) {
  try {
    const m = await call(token, `/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`);
    const h = m.payload?.headers || [];
    const messageId = header(h, "message-id");
    return { threadId: m.threadId, inReplyTo: messageId, references: [header(h, "references"), messageId].filter(Boolean).join(" ") };
  } catch (e) {
    if (e.status === 404 || e.status === 400) return null;
    throw e;
  }
}

/**
 * Send { from, fromName, to, subject, body, file?, replyTo?: { providerId } }. replyTo: the received
 * email it answers (same account): it goes in that email's thread, as a reply. Returns { providerId, threadId }.
 */
export async function send(token, msg) {
  const reply = msg.replyTo?.providerId ? await replyHeaders(token, msg.replyTo.providerId) : null;
  const r = await sendCall(call, token, "/messages/send", {
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ raw: buildRaw({ ...msg, inReplyTo: reply?.inReplyTo, references: reply?.references }), ...(reply?.threadId ? { threadId: reply.threadId } : {}) }),
  });
  return { providerId: r.id, threadId: r.threadId };
}
