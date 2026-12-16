// Runs Job Finder's Auto-bid schedule for this device (lib/schedule.js), in the background worker.
// Auto-bid itself runs in the side panel (sidepanel.js); this tells it when to start and stop, over
// runtime messages { type: "jf-sched", action, windowId }. With no side panel open, it opens the
// panel's page as a window of its own to run in (the "runner", below: Chrome opens a side panel only
// for a click of the person):
//   status                        → { on, stopping, sched, busy, windowId }
//   start { key, work, max }      → { ok } | { noLinks, message } | { error }   (no confirmation asked)
//   stop { key, message }         → { ok }   (it ends after the step running now)
// The panel saves how each Auto-bid run ended in storage "pilotLast" { sched, at, end, kind, done,
// byHand }, read here (the worker may have been stopped meanwhile).
//
//   - About every 30 s: POST /api/bidder/schedule { status } → { schedule } (kept in "bidSchedule").
//   - At the start time: Job Finder must be reachable and ready, and no Auto-bid started by hand
//     running (else it waits, until the end time); no side panel open: the runner is opened. Then each work of the
//     window, in order: Auto-bid of one job site's project links, with its minimum match and most links.
//   - An Auto-bid that ends (no more links, or its most links) makes room for the next work.
//     Stopped because Job Finder was lost: started again once it is back (option "resume", 3 times).
//   - All work done, or the end time is over (Auto-bid is stopped after the step running now): the
//     runner is closed, the side panel's window is minimized (option "hide") and the window is done
//     for the day.
//   - Stop pressed on a scheduled Auto-bid (panel or Job Finder), or the runner closed by hand: the
//     rest of that window is skipped.
//
// Storage: bidSchedRun (the window running now), bidSchedDone ({ [key]: ended at }), bidSchedLast,
// bidRunner (the runner open now), bidRunnerClosed (the runner was closed by hand).
import { api } from "./api.js";
import { normalize, activeWindow, nextWindow, windowOf, clock as clockIn, when } from "./schedule.js";

const STARTING_MS = 60_000;
const ENDING_MS = 10 * 60_000; // the longest the step running at the end time is waited for
const RESTARTS = 3;
const KEEP_DONE_MS = 3 * 86_400_000;
const ALARM = "jf-schedule";
const ALARM_AT = "jf-schedule-at";
const RUNNER_WIDTH = 420; // about a side panel's
const RUNNER_WAIT_MS = 20_000; // the longest a new runner is waited for to answer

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

/** Its window in front (Auto-bid works on that window's active tab; a minimized one isn't drawn), and its runner. */
async function showWindow(windowId) {
  const r = await get("bidRunner");
  for (const id of [r?.target === windowId ? r.windowId : null, windowId]) {
    if (id == null) continue;
    const w = await chrome.windows.get(id).catch(() => null);
    if (w?.state === "minimized") await chrome.windows.update(id, { state: "normal", focused: id === windowId }).catch(() => {});
  }
}

/** A panel that answers, within RUNNER_WAIT_MS (a runner just opened is still loading). */
async function waitPanel(windowId) {
  const until = Date.now() + RUNNER_WAIT_MS;
  for (;;) {
    const p = await findPanel(windowId);
    if (p || Date.now() > until) return p;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/* ---------- the runner: the side panel's page in a window of its own ---------- */
// Chrome opens a side panel only for a click of the person (chrome.sidePanel.open needs a user
// gesture), so a window that starts with no panel open opens sidepanel.html?window=<id> as a popup
// window: it bids in that browser window's tabs, as that window's side panel would. It is laid out
// like one: the browser window is made narrower and the runner stands on its right (pages are not
// covered, the real mouse never clicks on it). It is closed when the schedule's window ends, and the
// browser window gets its size back. bidRunner: { windowId, target, bounds, closing? }.

/** The runner open now, or null. */
async function runnerAlive() {
  const r = await get("bidRunner");
  if (!r) return null;
  if (await chrome.windows.get(r.windowId).catch(() => null)) return r;
  await chrome.storage.local.remove("bidRunner");
  return null;
}

/** The browser window to bid in: `prefer`, else the last used one, else any, else a new one. */
async function targetWindow(prefer) {
  const ok = (w) => w?.id != null && w.type === "normal";
  let w = prefer != null ? await chrome.windows.get(prefer).catch(() => null) : null;
  if (!ok(w)) w = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  if (!ok(w)) w = (await chrome.windows.getAll({ windowTypes: ["normal"] }).catch(() => []))[0];
  if (!ok(w)) w = await chrome.windows.create({ url: "about:blank", focused: true, state: "maximized" }).catch(() => null);
  return ok(w) ? w : null;
}

/** Open the runner (once): { windowId, target } or null when it can't be. */
async function openRunner(prefer) {
  const had = await runnerAlive();
  if (had) return had;
  let target = await targetWindow(prefer);
  if (!target) return null;
  if (target.state === "minimized") {
    await chrome.windows.update(target.id, { state: "normal", focused: true }).catch(() => {});
    target = (await chrome.windows.get(target.id).catch(() => null)) || target;
  }
  const bounds = { state: target.state, left: target.left, top: target.top, width: target.width, height: target.height };
  // The area it fills now (the screen, when maximized) is shared: the browser window on the left.
  const area = { left: target.left ?? 0, top: target.top ?? 0, width: target.width ?? 1280, height: target.height ?? 800 };
  const width = Math.max(640, area.width - RUNNER_WIDTH);
  await chrome.windows.update(target.id, { state: "normal", left: area.left, top: area.top, width, height: area.height }).catch(() => {});
  const runner = await chrome.windows
    .create({ url: chrome.runtime.getURL(`sidepanel.html?window=${target.id}`), type: "popup", focused: false, left: area.left + width, top: area.top, width: RUNNER_WIDTH, height: area.height })
    .catch(() => null);
  if (!runner?.id) {
    await restoreTarget({ target: target.id, bounds });
    return null;
  }
  const r = { windowId: runner.id, target: target.id, bounds };
  await chrome.storage.local.set({ bidRunner: r });
  return r;
}

/** The browser window the runner bid in gets back the size it had. */
async function restoreTarget(r) {
  const b = r?.bounds;
  if (!b || !(await chrome.windows.get(r.target).catch(() => null))) return;
  const back = b.state === "maximized" || b.state === "fullscreen" ? { state: b.state } : { state: "normal", left: b.left, top: b.top, width: b.width, height: b.height };
  await chrome.windows.update(r.target, back).catch(() => {});
}

/** Close the runner (the schedule's window ended). */
async function closeRunner() {
  const r = await get("bidRunner");
  if (!r) return;
  await chrome.storage.local.set({ bidRunner: { ...r, closing: true } });
  await chrome.windows.remove(r.windowId).catch(() => {});
  await chrome.storage.local.remove("bidRunner");
  await restoreTarget(r);
}

/**
 * A window was closed: the runner by hand (the rest of the schedule's window is skipped), or the
 * browser window it bids in (then the runner is closed too, the same way).
 */
async function onWindowRemoved(id) {
  const r = await get("bidRunner");
  if (!r || r.closing) return;
  if (r.target === id) {
    await chrome.windows.remove(r.windowId).catch(() => {});
    return; // its own onRemoved goes on
  }
  if (r.windowId !== id) return;
  await chrome.storage.local.remove("bidRunner");
  await restoreTarget(r);
  const st = await get("bidSchedRun");
  if (st) await chrome.storage.local.set({ bidRunnerClosed: { key: st.key, at: Date.now() } });
  tickSoon();
}

/* ---------- the schedule ---------- */

async function run(sync) {
  if (sync) await syncJobFinder();
  const now = Date.now();
  const sched = normalize(await get("bidSchedule"));
  zone = sched.tz;
  let st = (await get("bidSchedRun")) || null;

  // Its runner was closed by hand (an Auto-bid in it ended with it): the rest of this window is skipped.
  const closed = await get("bidRunnerClosed");
  if (closed) {
    await chrome.storage.local.remove("bidRunnerClosed");
    if (st && closed.key === st.key) st = await finish(st, "none", `Stopped at ${clock(closed.at)}: its Site Bidder window was closed. The rest of this window is skipped.`);
  }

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
    let panel = await findPanel(st.windowId);

    if (st.phase === "start") {
      if (!panel && (await panelWindows()).length) {
        st.message = "Waiting: the Site Bidder side panel is open but doesn't answer: close it and open it again (or reload the extension).";
        return st;
      }
      if (!panel) {
        // No side panel open: Auto-bid runs in a Site Bidder window of its own, once Job Finder is ready for it.
        const why = await notReady();
        if (why) {
          st.message = `Waiting for Job Finder: ${why}`;
          return st;
        }
        const r = await openRunner(st.windowId);
        panel = r ? await waitPanel(r.target) : null;
        if (!panel) {
          st.message = r
            ? "Waiting: the Site Bidder window opened for the schedule doesn't answer yet (close it to skip this window)."
            : "Waiting: Site Bidder could not open its window (is Chrome open there?). Open its side panel to run Auto-bid in it.";
          return st;
        }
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
  await closeRunner();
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
  const runner = !!(await runnerAlive());
  return {
    enabled: sched.enabled,
    rev: sched.rev,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    zones: true, // runs a schedule in the timezone it was set in (older versions: this computer's clock)
    panel: runner || (await panelWindows()).length > 0,
    runner, // Auto-bid runs in the Site Bidder window the schedule opened
    selfOpen: true, // with no side panel open, it opens that window by itself (Site Bidder 1.26+)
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
    if ("bidSchedRun" in changes || "bidSchedLast" in changes || "bidRunner" in changes) syncSoon();
  });
  // In turn with the looks at the schedule: none of them sees the runner gone but not yet marked closed.
  chrome.windows.onRemoved.addListener((id) => {
    chain = chain.then(() => onWindowRemoved(id)).catch((e) => console.error("[Site Bidder] runner", e));
  });
  chrome.runtime.onStartup.addListener(() => tick(true));
  tick(true);
}

let syncTimer = 0;
function syncSoon() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncJobFinder(), 800);
}
