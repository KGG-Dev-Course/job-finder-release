// Runs Job Finder's schedule for this device (lib/schedule.js), in the background worker, so it
// works with the panel closed. Within a window, the window's work is done one after the other:
// each one is a scrape of a job site with its number of jobs to add (the minimum match score is
// Job Finder's Job match conditions).
//
//   - At the start time: Job Finder must be reachable and ready (else it waits for it, until the
//     end time), and no scrape started by hand may be running (else it waits for that to end).
//     The job site's list is opened in a tab in front, at its start address, and scraped.
//   - A scrape that ends (all its jobs added, or no more jobs) goes on with the next work.
//   - Connection lost: it is resumed by itself once Job Finder answers again (option "resume").
//     Its tab hidden: it is brought back to the front (option "focus"). Its tab closed or loaded
//     again: it is resumed, at most 3 times. An error: the next work.
//   - When all the work is done, or at the end time (the scrape still running is stopped): the job
//     site tabs it used are closed or minimized (option "hide"), and the window is done for the day.
//   - Stop pressed on a scheduled scrape (panel or Job Finder): the rest of that window is skipped.
//
// Its state is in storage, as the worker can be stopped by Chrome at any time:
//   schedRun   the window running now: { key, slotId, day, startAt, endAt, workIndex, phase
//              ("start" | "running"), site, runAt, attempts, tabs, message, notes }
//   schedDone  { [window key]: ended at }: windows already run (not run again the same day)
//   schedLast  { at, message }: how the last window ended (Job Finder shows it)
import { checkApp } from "./api.js";
import * as control from "./control.js";
import { SITES, siteOf } from "./sites.js";
import { normalize, activeWindow, nextWindow, windowOf, clock as clockIn, when } from "./schedule.js";

const STARTING_MS = 60_000; // a scrape started that doesn't show up as running by then didn't start
const RESUME_TRIES = 3;
const KEEP_DONE_MS = 3 * 86_400_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (key) => (await chrome.storage.local.get(key))[key];
// The schedule's timezone, for the times in its messages (set each time it is looked at).
let zone = "";
const clock = (t) => clockIn(t, zone);

let chain = Promise.resolve();
let soonTimer = 0;

/** Look at the schedule now (calls never overlap). */
export function tick() {
  chain = chain.then(run).catch((e) => console.error("[Job Link Scraper] schedule", e));
  return chain;
}

/** Look soon: changes that come together (a run saving its counts) make one look. */
export function tickSoon(ms = 1000) {
  if (soonTimer) return;
  soonTimer = setTimeout(() => {
    soonTimer = 0;
    tick();
  }, ms);
}

async function run() {
  const now = Date.now();
  const sched = normalize(await get("schedule"));
  zone = sched.tz;
  let st = (await get("schedRun")) || null;

  if (st) {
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
    // Read after the window above ended: it is done for the day now.
    const w = activeWindow(sched, now, await doneWindows(now));
    if (w) {
      const slot = sched.slots.find((s) => s.id === w.slotId);
      st = { ...w, workIndex: 0, phase: "start", site: "", runAt: 0, attempts: 0, tabs: [], message: "Starting…", notes: [] };
      st = await advance(st, slot, sched);
    }
  }
  if (st) await chrome.storage.local.set({ schedRun: st });
  else await chrome.storage.local.remove("schedRun");
  await armAlarm(st, sched);
}

/** The windows already run, without the old ones. */
async function doneWindows(now) {
  const done = (await get("schedDone")) || {};
  const keep = Object.fromEntries(Object.entries(done).filter(([, at]) => now - at < KEEP_DONE_MS));
  if (Object.keys(keep).length !== Object.keys(done).length) await chrome.storage.local.set({ schedDone: keep });
  return keep;
}

/** Wake up exactly at the next start or end (the 1-minute alarm in background.js is the backstop). */
async function armAlarm(st, sched) {
  const at = st ? st.endAt : nextWindow(sched, Date.now())?.startAt;
  if (at) await chrome.alarms.create("jls:schedule-at", { when: Math.max(Date.now() + 1000, at + 500) });
  else await chrome.alarms.clear("jls:schedule-at");
}

const workName = (slot, i) => {
  const w = slot.works[i];
  const site = control.siteById(w?.site);
  return `${site?.name || w?.site} (${i + 1}/${slot.works.length})`;
};

/** Go on with the window: start its work, watch it, go to the next. Returns the state, or null when the window ended. */
async function advance(st, slot, sched) {
  for (let guard = 0; guard < 20; guard++) {
    const work = slot.works[st.workIndex];
    if (!work) {
      const fails = st.notes.length ? ` Problems: ${st.notes.join(" · ")}` : "";
      return endWindow(st, sched, `Done at ${clock(Date.now())}: all its scheduled work is done.${fails}`);
    }
    const site = control.siteById(work.site);
    if (!site) {
      next(st, `${work.site}: not a job site this version of Job Link Scraper scrapes`);
      continue;
    }

    if (st.phase === "start") {
      // A scrape started by hand goes first: this one would take its tab's place in front.
      for (const s of SITES) {
        await control.checkAlive(s.id);
        const r = await control.getRun(s.id);
        if (control.isActive(r) && r.sched !== st.key) {
          st.message = `Waiting: a ${s.name} scrape started by hand is running. ${workName(slot, st.workIndex)} starts when it ends.`;
          return st;
        }
      }
      const app = await checkApp();
      if (!app.ok) {
        st.message = `Waiting for Job Finder: ${app.error}`;
        return st;
      }
      try {
        st.runAt = Date.now();
        const tab = await control.openListTab(site, null, { fresh: true });
        addTab(st, tab.id);
        await control.startRun(site, tab.id, { max: work.max, sched: st.key });
        st.phase = "running";
        st.site = site.id;
        st.attempts = 0;
        st.message = `${workName(slot, st.workIndex)}: scraping, ${work.max ? `adds up to ${work.max}` : "no limit"}, until ${clock(st.endAt)}.`;
        return st;
      } catch (e) {
        next(st, `${site.name}: could not start (${e.message || e})`);
        continue;
      }
    }

    // Running: how its scrape goes.
    await control.checkAlive(site.id);
    const r = await control.getRun(site.id);
    if (!r || r.sched !== st.key || (r.startedAt || 0) < st.runAt - 5000) {
      if (Date.now() - st.runAt < STARTING_MS) return st; // not saved yet
      next(st, `${site.name}: the scrape didn't start`);
      continue;
    }
    if (r.tabId != null) addTab(st, r.tabId);
    if (r.state === "running") return st;
    if (r.state === "held") {
      if (sched.resume && navigator.onLine && (await checkApp()).ok) await control.resumeRun(site.id).catch(() => {});
      return st;
    }
    if (r.state === "paused") {
      if (sched.focus && r.tabId != null) await control.focusTab(r.tabId);
      return st;
    }
    if (r.state === "done") {
      next(st);
      continue;
    }
    if (r.state === "stopped" && r.resumable && st.attempts < RESUME_TRIES) {
      st.attempts++;
      st.runAt = Date.now();
      try {
        await control.resumeRun(site.id);
        return st;
      } catch (e) {
        next(st, `${site.name}: could not resume (${e.message || e})`);
        continue;
      }
    }
    if (r.state === "stopped" && !r.resumable) {
      // Stop pressed in the panel or in Job Finder: the rest of this window is skipped, nothing hidden.
      return endWindow(st, { ...sched, hide: "none" }, `Stopped by hand at ${clock(r.endedAt || Date.now())}: the rest of this window is skipped.`);
    }
    next(st, `${site.name}: ${r.message || r.state}`);
  }
  return st;
}

function next(st, problem = "") {
  if (problem) st.notes = [...st.notes, problem].slice(-5);
  st.workIndex++;
  st.phase = "start";
  st.site = "";
  st.attempts = 0;
}

function addTab(st, id) {
  if (!st.tabs.includes(id)) st.tabs = [...st.tabs, id];
}

/** End a window: its scrape stopped, its tabs hidden, marked done for the day. Returns null. */
async function endWindow(st, sched, message) {
  if (st.site) {
    const r = await control.getRun(st.site);
    if (r?.sched === st.key && control.isActive(r)) {
      await control.stopRun(st.site, message);
      // Wait for it to have stopped, so its tab isn't closed under it.
      for (let i = 0; i < 40 && control.isActive(await control.getRun(st.site)); i++) await sleep(250);
      const now = await control.getRun(st.site);
      if (control.isActive(now) && now.sched === st.key)
        await chrome.storage.local.set({ [control.runKey(st.site)]: { ...now, state: "stopped", resumable: false, message, endedAt: Date.now() } });
    }
  }
  await hideTabs(st.tabs, sched.hide);
  const done = (await get("schedDone")) || {};
  await chrome.storage.local.set({ schedDone: { ...done, [st.key]: Date.now() }, schedLast: { at: Date.now(), message } });
  return null;
}

/** The job site tabs a window used: closed, or their windows minimized. */
async function hideTabs(ids, mode) {
  if (mode === "none" || !ids?.length) return;
  // Only tabs still on a job site it scrapes (one taken elsewhere meanwhile is left alone).
  const tabs = (await Promise.all(ids.map((id) => chrome.tabs.get(id).catch(() => null)))).filter((t) => t && siteOf(t.url));
  if (!tabs.length) return;
  if (mode === "minimize") {
    for (const w of new Set(tabs.map((t) => t.windowId))) await chrome.windows.update(w, { state: "minimized" }).catch(() => {});
    return;
  }
  // Never Chrome's last tab: that would quit Chrome, and the schedule with it.
  const closing = new Set(tabs.map((t) => t.id));
  const all = await chrome.tabs.query({ windowType: "normal" }).catch(() => []);
  if (all.every((t) => closing.has(t.id))) await chrome.tabs.create({ windowId: tabs[0].windowId, url: "chrome://newtab/", active: false }).catch(() => {});
  await chrome.tabs.remove([...closing]).catch(() => {});
}

/** What Job Finder and the panel show of the schedule on this device. */
export async function scheduleStatus() {
  const { schedule, schedRun: st, schedLast } = await chrome.storage.local.get(["schedule", "schedRun", "schedLast"]);
  const sched = normalize(schedule);
  const now = Date.now();
  const nx = nextWindow(sched, now);
  return {
    enabled: sched.enabled,
    rev: sched.rev,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    zones: true, // runs a schedule in the timezone it was set in (older versions: this computer's clock)
    current: st
      ? { startAt: st.startAt, endAt: st.endAt, work: st.workIndex + 1, works: sched.slots.find((s) => s.id === st.slotId)?.works.length || 0, site: st.site, message: st.message || "" }
      : null,
    next: nx ? { startAt: nx.startAt, endAt: nx.endAt, text: `${when(nx.startAt, now, sched.tz)}–${clockIn(nx.endAt, sched.tz)}` } : null,
    last: schedLast || null,
  };
}
