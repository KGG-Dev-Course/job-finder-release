// Microsoft Graph mail (https://learn.microsoft.com/graph/api/resources/mail-api-overview): Outlook.com,
// Hotmail, Live and Microsoft 365 accounts. The new emails of an account (every folder, Junk too: codes
// land there), and sending one (a draft with its attachment, then sent: its id and conversation are
// known, so replies are linked). Ids are asked as immutable, so they stay the same when an email moves.
import { MailError, sendCall, CALL_TIMEOUT_MS, SEND_TIMEOUT_MS } from "./gmail.js";

const API = "https://graph.microsoft.com/v1.0/me";
const MAX_BODY = 300_000;
const PREFER = 'IdType="ImmutableId", outlook.body-content-type="html"';

async function call(token, path, init = {}) {
  let res;
  try {
    // `path` under /me, or a whole URL (the @odata.nextLink of a page).
    res = await fetch(/^https:\/\//.test(path) ? path : `${API}${path}`, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS), ...init, headers: { Authorization: `Bearer ${token}`, Prefer: PREFER, ...(init.headers || {}) } });
  } catch (e) {
    throw new MailError(`Cannot reach Outlook (${e.message}).`, { retry: true });
  }
  if (res.status === 202 || res.status === 204) return {};
  if (res.ok) return res.json();
  const j = await res.json().catch(() => ({}));
  const msg = j.error?.message || `HTTP ${res.status}`;
  if (res.status === 401) throw new MailError(`Outlook: ${msg}`, { expired: true, status: 401 });
  throw new MailError(`Outlook: ${msg}`, { retry: res.status === 429 || res.status >= 500, status: res.status });
}

const addr = (r) => r?.emailAddress?.address || "";
const named = (r) => (r?.emailAddress ? (r.emailAddress.name ? `${r.emailAddress.name} <${addr(r)}>` : addr(r)) : "");

/** Pages of emails looked through in one read (bodies included, so pages are small). */
const MAX_PAGES = 40;

/**
 * The emails received since `since` (ms), OLDEST first, not in `seen` and not sent by `account`: at
 * most `max`. Oldest first, so the reading position (the newest email read) never jumps over emails
 * not read yet: after a time offline, every email of the gap is read, `max` at a time. Pages are
 * followed past the emails already read. Returns { messages, skipped: [], more }.
 */
export async function fetchNew(token, since, seen, max = 20, account = "") {
  const filter = `receivedDateTime ge ${new Date(since).toISOString()}`;
  const select = "id,conversationId,receivedDateTime,from,toRecipients,subject,bodyPreview,body,isDraft";
  const me = String(account).toLowerCase();
  const found = [];
  let more = false;
  let url = `/messages?$filter=${encodeURIComponent(filter)}&$orderby=receivedDateTime%20asc&$top=25&$select=${select}`;
  for (let i = 0; url && i < MAX_PAGES; i++) {
    const r = await call(token, url);
    for (const m of r.value || []) {
      if (m.isDraft || seen.has(m.id) || addr(m.from).toLowerCase() === me) continue;
      if (found.length >= max) {
        more = true;
        break;
      }
      found.push(m);
    }
    if (more) break;
    url = r["@odata.nextLink"] || "";
    if (url && i === MAX_PAGES - 1) more = true;
  }
  const messages = found.map((m) => {
    const html = m.body?.contentType === "html";
    return {
      id: m.id,
      threadId: m.conversationId || "",
      at: Date.parse(m.receivedDateTime) || Date.now(),
      from: named(m.from),
      fromName: m.from?.emailAddress?.name || "",
      to: (m.toRecipients || []).map(addr).filter(Boolean).join(", "),
      subject: m.subject || "",
      snippet: m.bodyPreview || "",
      html: html ? String(m.body.content || "").slice(0, MAX_BODY) : "",
      text: html ? "" : String(m.body?.content || "").slice(0, MAX_BODY),
      folder: "",
    };
  });
  return { messages, skipped: [], more };
}

/** A reply draft to email `id` (its conversation and reply headers), or null when it is gone. */
async function replyDraft(token, id) {
  try {
    return await call(token, `/messages/${encodeURIComponent(id)}/createReply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  } catch (e) {
    if (e.status === 404 || e.status === 400) return null;
    throw e;
  }
}

/**
 * Send { to, subject, body, file?, replyTo?: { providerId } } (from the signed-in account). replyTo: the
 * received email it answers: sent as a reply in its conversation. Returns { providerId, threadId }.
 */
export async function send(token, { to, subject, body, file, replyTo }) {
  const fields = {
    subject: String(subject || "").replace(/[\r\n]+/g, " "),
    body: { contentType: "Text", content: String(body || "") },
    // "a@x.com, Jane Doe <j@y.com>": the address of each (a name alone is not split into words).
    toRecipients: String(to || "")
      .split(/[,;]+/)
      .map((p) => (/<([^<>\s]+@[^<>\s]+)>/.exec(p)?.[1] || p).trim())
      .flatMap((p) => (/\s/.test(p) ? p.split(/\s+/).filter((w) => w.includes("@")) : [p]))
      .filter(Boolean)
      .map((address) => ({ emailAddress: { address } })),
  };
  const attachments = file?.base64 ? [{ "@odata.type": "#microsoft.graph.fileAttachment", name: file.name || "resume", contentType: file.type || "application/octet-stream", contentBytes: file.base64 }] : [];
  const reply = replyTo?.providerId ? await replyDraft(token, replyTo.providerId) : null;
  let draft;
  if (reply?.id) {
    // The reply draft: our recipients, subject and text (Job Finder quotes the email it answers).
    draft = await call(token, `/messages/${encodeURIComponent(reply.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields) });
    for (const a of attachments) {
      await call(token, `/messages/${encodeURIComponent(reply.id)}/attachments`, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS), method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(a) });
    }
    draft = { ...reply, ...draft };
  } else {
    draft = await call(token, "/messages", {
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS), // the attachment goes up with it
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...fields, attachments }),
    });
  }
  await sendCall(call, token, `/messages/${encodeURIComponent(draft.id)}/send`, { method: "POST" });
  return { providerId: draft.id, threadId: draft.conversationId || "" };
}
