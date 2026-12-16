// Runs Job Finder's Auto-bid schedule for this device (lib/schedule.js), in the background worker.
// Auto-bid itself runs in the side panel (sidepanel.js), so the panel must be open there; this
// tells it when to start and stop, over runtime messages { type: "jf-sched", action, windowId }:
//   status                        → { on, stopping, sched, busy, windowId }
//   start { key, work, max }      → { ok } | { noLinks, message } | { error }   (no confirmation asked)
//   stop { key, message }         → { ok }   (it ends after the step running now)
// The panel saves how each Auto-bid run ended in storage "pilotLast" { sched, at, end, kind, done,
// byHand }, read here (the worker may have been stopped meanwhile).
//
//   - About every 30 s: POST /api/bidder/schedule { status } → { schedule } (kept in "bidSchedule").
//   - At the start time: Job Finder must be reachable and ready, the side panel open, and no
//     Auto-bid started by hand running (else it waits, until the end time). Then each work of the
//     window, in order: Auto-bid of one job site's project links, with its minimum match and most links.
//   - An Auto-bid that ends (no more links, or its most links) makes room for the next work.
//     Stopped because Job Finder was lost: started again once it is back (option "resume", 3 times).
//   - All work done, or the end time is over (Auto-bid is stopped after the step running now): the
//     side panel's window is minimized (option "hide") and the window is done for the day.
//   - Stop pressed on a scheduled Auto-bid (panel or Job Finder): the rest of that window is skipped.
//
// Storage: bidSchedRun (the window running now), bidSchedDone ({ [key]: ended at }), bidSchedLast.
import { api } from "./api.js";
import { normalize, activeWindow, nextWindow, windowOf, clock as clockIn, when } from "./schedule.js";

const STARTING_MS = 60_000;
const ENDING_MS = 10 * 60_000; // the longest the step running at the end time is waited for
const RESTARTS = 3;
const KEEP_DONE_MS = 3 * 86_400_000;
const ALARM = "jf-schedule";
const ALARM_AT = "jf-schedule-at";

const get = async (key) => (await chrome.storage.local.get(key))[key];
// The schedule's timezone, for the times in its messages (set each time it is looked at).
let zone = "";
const clock = (t) => clockIn(t, zone);
let chain = Promise.resolve();
let soonTimer = 0;

/** Look at the schedule now (calls never overlap). `sync`: get it from Job Finder first. */
export function tick(sync = false) {
  chain = chain.then(() => run(sync)).catch((e) => console.error("[Site Bidder] schedule", e));
  return chain;
}

function tickSoon(ms = 1000) {
  if (soonTimer) return;
  soonTimer = setTimeout(() => {
    soonTimer = 0;
    tick();
  }, ms);
}

/** Get the schedule from Job Finder and tell it what this one does. */
async function syncJobFinder() {
  try {
    const r = await api("/api/bidder/schedule", { method: "POST", timeout: 15000, json: { status: await scheduleStatus() } });
    if (r && r.schedule !== undefined) {
      const now = await get("bidSchedule");
      if (JSON.stringify(now ?? null) !== JSON.stringify(r.schedule ?? null)) await chrome.storage.local.set({ bidSchedule: r.schedule ?? null });
    }
  } catch {
    // Job Finder not reachable: the schedule kept runs, and waits for it where it needs it.
  }
}

/** Job Finder ready for Auto-bid: reachable, Site Bidder on for this device, a resume chosen. Null: ready, else why not. */
async function notReady() {
  try {
    const { device, resume } = await api("/api/health", { timeout: 10000 });
    if (device && device.enabled === false) return "Site Bidder is turned off for this device in Job Finder → Devices.";
    if (!resume) return "Site Bidder has no resume on this device: choose it in Job Finder → Devices.";
    return null;
  } catch (e) {
    return e.message || String(e);
  }
}

/* ---------- the side panel ---------- */

/** The open Site Bidder side panels' windows: -1 / null for one Chrome doesn't say the window of. */
async function panelWindows() {
  try {
    return (await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })).map((c) => c.windowId);
  } catch {
    return [];
  }
}

/**
 * The side panel to use: `prefer`'s window when its panel is open, else the last used one, else
 * any open one. { windowId, status } or null. Some Chrome versions give a side panel's context no
 * window (-1): then any panel is asked, and it answers with its own window.
 */
async function findPanel(prefer = null) {
  const open = await panelWindows();
  const known = open.filter((w) => Number.isInteger(w) && w >= 0);
  const last = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  // A panel whose window Chrome didn't say (or none listed at all): it may be in any window.
  const unknown = known.length < open.length || !open.length;
  const tries = [...new Set([prefer, last?.id, ...known].filter((w) => w != null && (unknown || known.includes(w))))];
  tries.push(null); // last: whichever panel answers
  for (const windowId of tries) {
    const status = await toPanel(windowId, { action: "status" });
    if (status) return { windowId: status.windowId ?? windowId, status };
  }
  return null;
}

const toPanel = (windowId, msg) => chrome.runtime.sendMessage({ type: "jf-sched", windowId, ...msg }).catch(() => null);

/** Its window in front (Auto-bid works on that window's active tab; a minimized one isn't drawn). */
async function showWindow(windowId) {
  const w = await chrome.windows.get(windowId).catch(() => null);
  if (w?.state === "minimized") await chrome.windows.update(windowId, { state: "normal", focused: true }).catch(() => {});
}

/* ---------- the schedule ---------- */

async function run(sync) {
  if (sync) await syncJobFinder();
  const now = Date.now();
  const sched = normalize(await get("bidSchedule"));
  zone = sched.tz;
  let st = (await get("bidSchedRun")) || null;

  if (st?.phase === "ending") st = await ending(st, sched);
  else if (st) {
    const slot = sched.enabled ? sched.slots.find((s) => s.id === st.slotId) : null;
    const win = slot ? windowOf(slot, st.day, sched.tz) : null;
    if (!win) st = await endWindow(st, sched, "Ended: the schedule was turned off or this window was changed in Job Finder.");
    else if (now >= win.endAt) st = await endWindow(st, sched, `Ended at ${clock(win.endAt)}: its scheduled time is over.`);
    else {
      st.endAt = win.endAt;
      st = await advance(st, slot, sched);
    }
  }
  if (!st) {
    const w = activeWindow(sched, now, await doneWindows(now));
    if (w) {
      const slot = sched.slots.find((s) => s.id === w.slotId);
      st = { ...w, workIndex: 0, phase: "start", windowId: null, runAt: 0, attempts: 0, done: 0, message: "Starting…", notes: [] };
      st = await advance(st, slot, sched);
    }
  }
  if (st) await chrome.storage.local.set({ bidSchedRun: st });
  else await chrome.storage.local.remove("bidSchedRun");
  const at = st ? (st.phase === "ending" ? 0 : st.endAt) : nextWindow(sched, Date.now())?.startAt;
  if (at) await chrome.alarms.create(ALARM_AT, { when: Math.max(Date.now() + 1000, at + 500) });
  else await chrome.alarms.clear(ALARM_AT);
}

async function doneWindows(now) {
  const done = (await get("bidSchedDone")) || {};
  const keep = Object.fromEntries(Object.entries(done).filter(([, at]) => now - at < KEEP_DONE_MS));
  if (Object.keys(keep).length !== Object.keys(done).length) await chrome.storage.local.set({ bidSchedDone: keep });
  return keep;
}

const siteText = (w) => w.site || "all sites";
const workName = (slot, i) => `Auto-bid ${siteText(slot.works[i] || {})} (${i + 1}/${slot.works.length})`;

function next(st, problem = "") {
  if (problem) st.notes = [...st.notes, problem].slice(-5);
  Object.assign(st, { workIndex: st.workIndex + 1, phase: "start", attempts: 0, done: 0, runAt: 0 });
}

async function advance(st, slot, sched) {
  for (let guard = 0; guard < 20; guard++) {
    const work = slot.works[st.workIndex];
    if (!work) {
      const fails = st.notes.length ? ` Problems: ${st.notes.join(" · ")}` : "";
      return endWindow(st, sched, `Done at ${clock(Date.now())}: all its scheduled work is done.${fails}`);
    }
    if (work.max && st.done >= work.max) {
      next(st);
      continue;
    }
    const panel = await findPanel(st.windowId);

    if (st.phase === "start") {
      if (!panel) {
        st.message = (await panelWindows()).length
          ? "Waiting: the Site Bidder side panel is open but doesn't answer: close it and open it again (or reload the extension)."
          : "Waiting: open the Site Bidder side panel on this computer and leave it open (Auto-bid runs in it).";
        return st;
      }
      if (panel.status.on && panel.status.sched !== st.key) {
        st.message = `Waiting: an Auto-bid started by hand is running. ${workName(slot, st.workIndex)} starts when it ends.`;
        return st;
      }
      if (panel.status.busy) {
        st.message = "Waiting: Site Bidder is running an action in its side panel.";
        return st;
      }
      const why = await notReady();
      if (why) {
        st.message = `Waiting for Job Finder: ${why}`;
        return st;
      }
      if (sched.focus) await showWindow(panel.windowId);
      st.runAt = Date.now();
      const r = await toPanel(panel.windowId, { action: "start", key: st.key, work, max: work.max ? work.max - st.done : null });
      if (r?.noLinks) {
        next(st, `${siteText(work)}: ${r.message || "no project links to bid on"}`);
        continue;
      }
      if (!r?.ok) {
        next(st, `${siteText(work)}: could not start (${r?.error || "the side panel did not answer"})`);
        continue;
      }
      Object.assign(st, { phase: "running", windowId: panel.windowId });
      st.message = `${workName(slot, st.workIndex)}: running${work.max ? `, at most ${work.max} links` : ""}, until ${clock(st.endAt)}.`;
      return st;
    }

    // Running: how its Auto-bid goes.
    if (panel?.status.on && panel.status.sched === st.key) {
      if (sched.focus) await showWindow(panel.windowId);
      return st;
    }
    const last = await get("pilotLast");
    if (last?.sched !== st.key || (last.at || 0) < st.runAt) {
      if (panel && Date.now() - st.runAt < STARTING_MS) return st; // not started yet
      // The panel was closed (or reloaded) while it ran: start it again once it is open.
      if (st.attempts >= RESTARTS) {
        next(st, `${siteText(work)}: the side panel was closed while it ran`);
        continue;
      }
      st.attempts++;
      st.phase = "start";
      st.message = "The side panel was closed while Auto-bid ran: it starts again once the panel is open.";
      return st;
    }
    st.done += Number(last.done) || 0;
    if (last.byHand) return endWindow(st, { ...sched, hide: "none" }, `Stopped by hand at ${clock(last.at)}: the rest of this window is skipped.`);
    if (last.kind === "error" && sched.resume && st.attempts < RESTARTS) {
      st.attempts++;
      st.phase = "start";
      st.message = `${last.end} It starts again once Job Finder is back.`;
      continue;
    }
    if (last.kind === "error") next(st, `${siteText(work)}: ${last.end}`);
    else next(st);
  }
  return st;
}

/** The end: a running scheduled Auto-bid is stopped (after its step); the window ends once it has. */
async function endWindow(st, sched, message) {
  const panel = st.phase === "running" ? await findPanel(st.windowId) : null;
  if (panel?.status.on && panel.status.sched === st.key) {
    await toPanel(panel.windowId, { action: "stop", key: st.key, message });
    return { ...st, phase: "ending", endingAt: Date.now(), endMessage: message, hide: sched.hide, message: `${message} Stopping after the step running now…` };
  }
  return finish(st, sched.hide, message);
}

async function ending(st, sched) {
  const panel = await findPanel(st.windowId);
  if (panel?.status.on && panel.status.sched === st.key && Date.now() - st.endingAt < ENDING_MS) return st;
  return finish(st, st.hide ?? sched.hide, st.endMessage);
}

async function finish(st, hide, message) {
  if (hide === "minimize" && st.windowId != null) await chrome.windows.update(st.windowId, { state: "minimized" }).catch(() => {});
  const done = (await get("bidSchedDone")) || {};
  await chrome.storage.local.set({ bidSchedDone: { ...done, [st.key]: Date.now() }, bidSchedLast: { at: Date.now(), message } });
  return null;
}

/** What Job Finder and the side panel show of the schedule on this device. */
export async function scheduleStatus() {
  const { bidSchedule, bidSchedRun: st, bidSchedLast } = await chrome.storage.local.get(["bidSchedule", "bidSchedRun", "bidSchedLast"]);
  const sched = normalize(bidSchedule);
  const now = Date.now();
  const nx = nextWindow(sched, now);
  return {
    enabled: sched.enabled,
    rev: sched.rev,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    zones: true, // runs a schedule in the timezone it was set in (older versions: this computer's clock)
    panel: (await panelWindows()).length > 0,
    current: st
      ? { startAt: st.startAt, endAt: st.endAt, work: st.workIndex + 1, works: sched.slots.find((s) => s.id === st.slotId)?.works.length || 0, site: sched.slots.find((s) => s.id === st.slotId)?.works[st.workIndex]?.site ?? "", message: st.message || "" }
      : null,
    next: nx ? { startAt: nx.startAt, endAt: nx.endAt, text: `${when(nx.startAt, now, sched.tz)}–${clockIn(nx.endAt, sched.tz)}` } : null,
    last: bidSchedLast || null,
  };
}

/** Background worker: the alarms and changes that make it look. */
export function initScheduler() {
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) tick(true);
    else if (a.name === ALARM_AT) tick();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if ("bidSchedule" in changes || "pilotLast" in changes) tickSoon();
    // What it does changed: Job Finder sees it at once.
    if ("bidSchedRun" in changes || "bidSchedLast" in changes) syncSoon();
  });
  chrome.runtime.onStartup.addListener(() => tick(true));
  tick(true);
}

let syncTimer = 0;
function syncSoon() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncJobFinder(), 800);
}
