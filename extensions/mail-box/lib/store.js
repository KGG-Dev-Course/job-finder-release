// What Mail Box keeps in chrome.storage.local (the background worker writes it; the side panel
// shows it and listens for changes):
//
//   mail.accounts  { [address]: { provider, connectedAt, ok, error, lastCheck, cursor, seen: [ids], epoch, rereadId } }
//                  the accounts signed in on this computer; cursor: the newest email read (ms);
//                  epoch: +1 each "Read again since…" (a read in progress then stops); rereadId: the
//                  last one Job Finder asked for (applied once)
//   mail.tokens    { [address]: { access, expires, refresh? } } — OAuth tokens (never leave this computer)
//   mail.known     [{ address, provider, resumes }] — your resumes' accounts, from Job Finder
//   mail.oauth     { google, microsoft } — the OAuth client ids set in Job Finder → Mail → Setup
//   mail.recent    the latest emails read, with the codes Job Finder found in them (for the panel)
//   mail.log       what happened: emails sent, codes, errors (for the panel)
//   mail.sent      { [outbox id]: { providerId, threadId, at } } — sent, so a retry never sends twice
//   mail.conn      { ok, error, code, at } — the last answer from Job Finder
//   mail.watch     [{ address, since }] — accounts read every few seconds (a code is awaited)
//   mail.conflicts [{ address, device, online, lastSeen }] — accounts connected here that another computer
//                  connected first: not used here
//   mail.settings  { intervalSec, notify, backfillHours, paused }

const P = "mail.";

export async function get(key, fallback = null) {
  const k = P + key;
  const r = await chrome.storage.local.get(k);
  return r[k] ?? fallback;
}

export const set = (key, value) => chrome.storage.local.set({ [P + key]: value });

// One change at a time per key (this worker only; the panel never writes these).
const chains = new Map();
/** Change `key`: fn(current value) returns the new one. */
export function update(key, fn, fallback = {}) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const v = await fn(await get(key, structuredClone(fallback)));
    await set(key, v);
    return v;
  });
  chains.set(key, next);
  return next;
}

export const DEFAULT_SETTINGS = { intervalSec: 60, notify: true, backfillHours: 24, paused: false };

export async function settings() {
  return { ...DEFAULT_SETTINGS, ...(await get("settings", {})) };
}

/** Add a line to the activity log: kind "in" | "out" | "code" | "error" | "info". */
export function log(kind, text, account = "") {
  return update("log", (list) => [{ at: Date.now(), kind, text: String(text).slice(0, 400), account }, ...list].slice(0, 100), []);
}

export const key = (k) => P + k;
