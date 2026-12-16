// Mail Box's work, in the background worker:
//
//   loop     checks in with Job Finder (POST /api/mail/sync) again and again: reports the accounts signed
//            in here, gets the emails to send and the accounts to watch. With nothing to do, Job Finder
//            holds the request up to 20 s (a long poll), so work starts within a second of being queued.
//            Every `intervalSec` it reads every account; while a code is awaited it reads the watched
//            ones every few seconds. When Job Finder can't be reached the loop stops and the alarm
//            (every 30 s, background.js) starts it again.
//   read     the new emails of an account (since the newest one read, minus an overlap) go to Job Finder
//            (POST /api/mail/messages), which finds the codes and links. They are read oldest first and
//            the account's cursor only moves once Job Finder has them, so nothing is lost while the
//            network, the computer or Job Finder is away: the whole gap is read when it is back.
//   send     an email Job Finder hands out is sent from its account, and the result reported
//            (POST /api/mail/outbox/result). A sent email is remembered here, so when the report gets
//            lost and Job Finder hands it out again it is reported, not sent twice.
//
// The worker stays awake while the loop runs (each round calls chrome.storage, which keeps it alive).
import { api, AppError } from "./api.js";
import * as auth from "./auth.js";
import * as gmail from "./gmail.js";
import * as outlook from "./outlook.js";
import * as st from "./store.js";

const CLIENTS = { gmail, outlook };
const LONG_POLL_MS = 20_000;
const WATCH_MS = 2_000;
// Each read starts this long before the newest email read: an email whose date is a little older than
// when it arrived (delayed delivery, Gmail's dates) is still read. `seen` keeps it from being read twice.
const OVERLAP_MS = 30 * 60_000;
const SEEN_MAX = 2000;
/** Emails read and handed over at a time, and rounds in one read (then the loop goes round and reads on). */
const PER_ROUND = 20;
const ROUNDS = 5;

let running = false;
let forceRead = false;
let current = null; // AbortController of the long poll in progress
let lastRead = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Read everything now (Check now, an account just connected): ends the long poll that is waiting. */
export function kick() {
  forceRead = true;
  current?.abort();
  loop("kick");
}

async function setAccount(address, patch) {
  await st.update("accounts", (all) => {
    if (all[address]) all[address] = { ...all[address], ...patch };
    return all;
  });
}

/** What this computer reports to Job Finder: [{ address, provider, ok, error, lastCheck }]. */
async function report() {
  const all = await st.get("accounts", {});
  return Object.entries(all).map(([address, a]) => ({ address, provider: a.provider, ok: !!a.ok, error: a.error || "", lastCheck: a.lastCheck || null, connectedAt: a.connectedAt || null, rereadId: a.rereadId || "" }));
}

/** A token for the account; a token that stopped working is renewed once. */
async function withToken(address, provider, fn) {
  let token = await auth.accessToken(address, provider);
  try {
    return await fn(token);
  } catch (e) {
    if (!e.expired) throw e;
    token = await auth.accessToken(address, provider, { renew: true });
    return fn(token);
  }
}

async function notify(title, message) {
  if (!(await st.settings()).notify) return;
  chrome.notifications?.create({ type: "basic", iconUrl: "icons/icon128.png", title: String(title).slice(0, 100), message: String(message).slice(0, 200), priority: 2 }, () => void chrome.runtime.lastError);
}

/**
 * Read the new emails of one account and hand them to Job Finder, oldest first, PER_ROUND at a time.
 * It reads from the newest email read before (a little before it): however long this computer, the
 * network or Job Finder was away, the emails of that gap are all read (only a new connection starts at
 * `backfillHours` ago). The position moves after each batch Job Finder took, so what was handed over
 * is never read again and what wasn't is read next time. Returns { n, more } — more: emails are left
 * (a long gap): the loop reads again at once.
 */
export async function readAccount(address) {
  let n = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const r = await readRound(address);
    n += r.n;
    if (!r.more) return { n, more: false };
  }
  return { n, more: true };
}

async function readRound(address) {
  const a = (await st.get("accounts", {}))[address];
  if (!a) return { n: 0, more: false };
  // Rate limited or the service failing: wait (longer each time) instead of asking every few seconds.
  if ((a.retryAt || 0) > Date.now()) return { n: 0, more: false };
  // "Read again since…" while this round runs moves the position back: this round stops, without
  // writing its own position over it.
  const epoch = a.epoch || 0;
  const moved = async () => ((await st.get("accounts", {}))[address]?.epoch || 0) !== epoch;
  const s = await st.settings();
  const seen = new Set(a.seen || []);
  const since = a.cursor ? a.cursor - OVERLAP_MS : Date.now() - s.backfillHours * 3600_000;
  let got;
  try {
    got = await withToken(address, a.provider, (t) => CLIENTS[a.provider].fetchNew(t, since, seen, PER_ROUND, address));
  } catch (e) {
    if (e instanceof auth.AuthError || e.expired) {
      if (a.ok || a.error !== e.message) await st.log("error", `${address}: ${e.message}`, address);
      await setAccount(address, { ok: false, error: e.message });
    } else if (e.retry) {
      const fails = (a.fails || 0) + 1;
      const wait = Math.min(30_000 * 2 ** (fails - 1), 15 * 60_000);
      await setAccount(address, { error: `${e.message} Trying again in ${Math.round(wait / 1000)} s.`, retryAt: Date.now() + wait, fails });
    } else {
      await setAccount(address, { error: e.message });
    }
    return { n: 0, more: false };
  }
  const list = got.messages;
  for (const id of got.skipped || []) seen.add(id);
  // Oldest first, a few at a time: at most 5 emails and ~1 MB of bodies per request (Job Finder takes 2 MB).
  list.sort((x, y) => x.at - y.at);
  const batches = [];
  for (const m of list) {
    const size = (m.html?.length || 0) + (m.text?.length || 0) + 2000;
    const last = batches.at(-1);
    if (last && last.items.length < 5 && last.size + size <= 1_000_000) {
      last.items.push(m);
      last.size += size;
    } else batches.push({ items: [m], size });
  }
  let cursor = a.cursor || 0;
  // Gmail: a stretch of a long gap held nothing new: go on from its end (OVERLAP_MS is taken off when reading).
  if (got.skipTo && !list.length) cursor = Math.max(cursor, got.skipTo + OVERLAP_MS);
  const gap = a.cursor && list.length && list[0].at < Date.now() - 3600_000 ? list[0].at : 0;
  if (gap && got.more) await st.log("info", `Reading the emails missed since ${new Date(gap).toLocaleString()}…`, address);
  for (const { items: batch } of batches) {
    const r = await api("/api/mail/messages", { method: "POST", json: { account: address, provider: a.provider, messages: batch }, timeout: 30_000 });
    for (const m of batch) {
      seen.add(m.id);
      cursor = Math.max(cursor, m.at);
    }
    // Job Finder has them: the position moves now (if it goes away before the next batch, only that one is read again).
    if (await moved()) return { n: 0, more: true };
    await setAccount(address, { cursor, seen: [...seen].slice(-SEEN_MAX) });
    const items = r.items || [];
    if (items.length) {
      await st.update("recent", (old) => [...items.reverse(), ...old].slice(0, 40), []);
      for (const m of items.filter((x) => x.codes?.length || x.links?.length)) {
        const what = m.codes?.length ? `Code ${m.codes[0]}` : "Verify link";
        await st.log("code", `${what} from ${m.fromName || m.fromAddr}: ${m.subject}`, address);
        await notify(`${what} — ${address}`, `${m.fromName || m.fromAddr}: ${m.subject}`);
      }
    }
  }
  if (await moved()) return { n: list.length, more: true };
  await setAccount(address, { ok: true, error: "", retryAt: 0, fails: 0, lastCheck: Date.now(), cursor: Math.max(cursor, a.cursor || 0), seen: [...seen].slice(-SEEN_MAX) });
  return { n: list.length, more: !!got.more };
}

/** Read again goes back at most this far. */
export const REREAD_MAX_DAYS = 365;

/**
 * Read an account's emails again from `since` (ms): its position goes back there and everything since
 * is read again, oldest first (a gap an older Mail Box skipped, emails deleted in Job Finder). Emails
 * Job Finder has already are not added twice. `id`: Job Finder's request (applied once). Returns { since }.
 */
export async function rereadSince(address, since, id = "") {
  const a = (await st.get("accounts", {}))[address];
  if (!a) throw new Error(`${address} is not connected on this computer.`);
  const t = Number(since);
  if (!(t > 0) || t >= Date.now()) throw new Error("Choose a day in the past.");
  if (t < Date.now() - REREAD_MAX_DAYS * 86400_000) throw new Error(`At most ${REREAD_MAX_DAYS} days back.`);
  // OVERLAP_MS is taken off the position when reading: add it, so the read starts at `since`.
  await setAccount(address, { cursor: t + OVERLAP_MS, seen: [], epoch: (a.epoch || 0) + 1, ...(id ? { rereadId: id } : {}) });
  await st.log("info", `Reading again every email since ${new Date(t).toLocaleString()}${id ? " (asked in Job Finder)" : ""}.`, address);
  kick();
  return { since: t };
}

/** Send one email Job Finder handed out, and report it. */
async function sendTask(t) {
  const done = (await st.get("sent", {}))[t.id];
  const tell = (json) => api("/api/mail/outbox/result", { method: "POST", json: { id: t.id, ...json }, timeout: 30_000 });
  const mark = (rec) => st.update("sent", (all) => Object.fromEntries([...Object.entries(all).filter(([k]) => k !== String(t.id)), ...(rec ? [[t.id, rec]] : [])].slice(-300)));
  // Mail Box was stopped in the middle of sending it: it may have gone out. Never send it twice.
  if (done?.sending) {
    await tell({ ok: false, retry: false, error: "Mail Box was stopped while sending this email: it may have been sent. Check the Sent folder before sending it again." });
    await mark(null);
    return;
  }
  // Sent before, but Job Finder didn't hear about it: tell it now.
  if (done) return tell({ ok: true, ...done });
  const a = (await st.get("accounts", {}))[t.account];
  if (!a?.ok) return tell({ ok: false, retry: true, error: `${t.account} is not signed in on this computer.` });
  let rec;
  try {
    await mark({ sending: true, at: Date.now() });
    const r = await withToken(t.account, a.provider, (token) =>
      CLIENTS[a.provider].send(token, { from: t.account, fromName: t.fromName, to: t.to, subject: t.subject, body: t.body, file: t.file, replyTo: t.replyTo || null })
    );
    rec = { ...r, at: Date.now() };
    await mark(rec);
  } catch (e) {
    // Not sent (or maybe sent: then not retried, and the message says to check Sent).
    if (!e.maybeSent) await mark(null).catch(() => {});
    await st.log("error", `Not sent to ${t.to}: ${e.message}`, t.account);
    if (e instanceof auth.AuthError) await setAccount(t.account, { ok: false, error: e.message });
    await tell({ ok: false, retry: !!e.retry, error: e.message }).catch(() => {});
    if (e.maybeSent) await mark(null).catch(() => {});
    return;
  }
  // Sent. A failed report must not turn it into "not sent": Job Finder hands it out again and the
  // "sent" record above answers it then.
  await st.log("out", `Sent “${t.subject}” to ${t.to}${t.file ? ` with ${t.file.name}` : ""}`, t.account);
  await notify(`Sent from ${t.account}`, `To ${t.to}: ${t.subject}`);
  await tell({ ok: true, ...rec }).catch((e) => st.log("info", `Sent, but Job Finder wasn't told yet (${e.message}): it will be next time.`, t.account));
}

/** The loop (one at a time). `why`: what started it (for the console). */
export async function loop(why = "") {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const s = await st.settings();
      if (s.paused) {
        await st.set("conn", { ok: false, error: "Paused (Settings).", code: "paused", at: Date.now() });
        break;
      }
      const watch = await st.get("watch", []);
      const nextRead = lastRead + s.intervalSec * 1000 - Date.now();
      const due = forceRead || nextRead <= 0;
      // Wait for work at most until the next read is due.
      const wait = due || watch.length ? 0 : Math.min(LONG_POLL_MS, Math.max(0, nextRead));
      current = new AbortController();
      let r;
      try {
        r = await api("/api/mail/sync", {
          method: "POST",
          json: { accounts: await report(), wait, redirects: auth.redirects(), extensionId: chrome.runtime.id },
          timeout: LONG_POLL_MS + 10_000,
          signal: current.signal,
        });
      } catch (e) {
        if (e.code === "aborted") continue; // kick(): go round at once
        await st.set("conn", { ok: false, error: e.message, code: e.code || "", at: Date.now() });
        break;
      } finally {
        current = null;
      }
      await st.set("conn", { ok: true, error: "", code: "", at: Date.now() });
      await st.set("known", r.accounts || []);
      await st.set("oauth", r.oauth || { google: "", microsoft: "" });
      await st.set("watch", r.watch || []);
      // Accounts another computer connected first: not read or sent here (the panel says so).
      await st.set("conflicts", r.conflicts || []);
      const held = new Set((r.conflicts || []).map((c) => c.address));
      for (const t of r.outbox || []) await sendTask(t).catch((e) => st.log("error", `Email #${t.id}: ${e.message}`, t.account));
      // "Read again since…" asked in Job Finder (each request once; the next check-in says it is done).
      for (const q of r.reread || []) {
        const a = (await st.get("accounts", {}))[q.address];
        if (a && !held.has(q.address) && a.rereadId !== q.id) await rereadSince(q.address, q.since, q.id).catch((e) => st.log("error", `Read again: ${e.message}`, q.address));
      }
      const mine = await st.get("accounts", {});
      if (due) {
        forceRead = false;
        lastRead = Date.now();
        for (const address of Object.keys(mine)) {
          if (held.has(address)) continue;
          const done = await readAccount(address).catch((e) => readError(address, e));
          // A long gap is read in parts: the next part right after the next check-in (sends go first).
          if (done?.more) forceRead = true;
        }
      } else if (r.watch?.length) {
        for (const address of new Set(r.watch.map((w) => w.address))) {
          if (!mine[address] || held.has(address)) continue;
          const done = await readAccount(address).catch((e) => readError(address, e));
          if (done?.more) forceRead = true;
        }
        await sleep(WATCH_MS);
      }
    }
  } catch (e) {
    console.error("Mail Box loop:", e);
  } finally {
    running = false;
    current = null;
  }
}

async function readError(address, e) {
  // Job Finder closed while reading: the emails are read again next time.
  if (e instanceof AppError) await st.set("conn", { ok: false, error: e.message, code: e.code || "", at: Date.now() });
  else await setAccount(address, { error: e.message });
}

// ---------------------------------------------------------------- from the side panel

/**
 * Connect: sign in (a window), then read its mail. An account is used by one Mail Box: when Job Finder
 * says another computer has it, nothing is signed in and the panel shows why.
 */
export async function connect(address, provider) {
  const check = await api("/api/mail/connect-check", { method: "POST", json: { address }, timeout: 10_000 });
  if (!check.free) throw Object.assign(new Error(check.message), { code: "taken" });
  const r = await auth.connect(address, provider);
  await st.update("accounts", (all) => ({
    ...all,
    [r.address]: { ...(all[r.address] || {}), provider: r.provider, connectedAt: all[r.address]?.connectedAt || Date.now(), ok: true, error: "" },
  }));
  await st.log("info", `Connected ${r.address} (${auth.PROVIDERS[r.provider]}).`, r.address);
  kick();
  return r;
}

export async function disconnect(address) {
  await auth.disconnect(address);
  await st.update("accounts", (all) => {
    delete all[address];
    return all;
  });
  await st.log("info", `Disconnected ${address}.`, address);
  kick();
  return { address };
}

/** Send a test email to the account itself: is sending working? */
export async function sendTest(address) {
  const a = (await st.get("accounts", {}))[address];
  if (!a) throw new Error(`${address} is not connected here.`);
  const r = await withToken(address, a.provider, (token) =>
    CLIENTS[a.provider].send(token, {
      from: address,
      to: address,
      subject: "Mail Box test",
      body: `This is a test email from Mail Box (Job Finder) on this computer, sent ${new Date().toLocaleString()}.\n\nReading and sending work for ${address}.`,
    })
  );
  await st.log("out", "Sent a test email to itself.", address);
  return r;
}
