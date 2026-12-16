// Starting, stopping and resuming a scrape in a job site's tab, and the status Job Finder shows of
// it. Used by the panel (sidepanel.js) and by the background worker when Job Finder asks
// (lib/jobfinder.js), so the scrape can be run from either one.
//
// A run's state ("run:<site>", kept by content/common.js):
//   running   scraping
//   paused    its tab is hidden (Chrome slows hidden tabs down): it goes on once the tab is in front
//   held      the connection was lost (Job Finder or the internet): it waits where it is for Resume or Stop
//   done | stopped | error    ended; `resumable` when it can go on with its counts (Resume)
import { SITES, isListPage, startUrlFrom, startUrlOf, samePage } from "./sites.js";
import { toMax } from "./settings.js";
import { isOtherLink } from "./page.js";

export const isActive = (r) => r?.state === "running" || r?.state === "paused" || r?.state === "held";
export const runKey = (id) => `run:${id}`;
export const jobsKey = (id) => `jobs:${id}`;
export const siteById = (id) => SITES.find((s) => s.id === id);

const send = (tabId, msg) => (tabId == null ? Promise.resolve(null) : chrome.tabs.sendMessage(tabId, msg).catch(() => null));

export async function getRun(id) {
  return (await chrome.storage.local.get(runKey(id)))[runKey(id)] || null;
}

/** Ends the background work too: the job page being scored is closed, nothing more is sent. */
export const stopBackground = (id) => chrome.runtime.sendMessage({ type: "jls:stop", site: id }).catch(() => null);

/**
 * A run that says it is active but whose page is gone (closed, reloaded) was interrupted: it is
 * marked stopped, and Resume can go on with its counts.
 */
export async function checkAlive(id) {
  const run = await getRun(id);
  if (!isActive(run)) return;
  const reply = await send(run.tabId, { type: "jls:ping" });
  if (reply?.running === id) return;
  // Read again: it may have ended by itself meanwhile.
  const now = await getRun(id);
  if (!isActive(now) || now.startedAt !== run.startedAt) return;
  await stopBackground(id);
  await chrome.storage.local.set({
    [runKey(id)]: {
      ...now,
      state: "stopped",
      resumable: true,
      endedAt: Date.now(),
      message: "Interrupted: the page was closed or loaded again. Press Resume to go on, or Start for a new run.",
    },
  });
}

/** The tab of the site's job list: `prefer` when it still shows it, else any. */
export async function findListTab(site, prefer = null) {
  if (prefer != null) {
    const t = await chrome.tabs.get(prefer).catch(() => null);
    if (t && isListPage(site, t.url)) return t;
  }
  const tabs = await chrome.tabs.query({}).catch(() => []);
  return tabs.find((t) => isListPage(site, t.url)) || null;
}

/** Bring a tab to the front of its window, and the window to the front (a hidden tab pauses the scrape). */
export async function focusTab(tabId) {
  const t = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (!t) return false;
  const w = await chrome.windows.get(t.windowId).catch(() => null);
  await chrome.windows.update(t.windowId, w?.state === "minimized" ? { state: "normal", focused: true } : { focused: true }).catch(() => {});
  return true;
}

/**
 * Wait until a tab has loaded (at most `ms`). `navigating`: it is about to load a new address (call
 * this before chrome.tabs.update): only a load that finishes from now on counts.
 */
function loaded(tabId, ms = 30000, navigating = false) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve(v);
    };
    const onUpdated = (id, change) => id === tabId && change.status === "complete" && finish(true);
    const timer = setTimeout(() => finish(false), ms);
    chrome.tabs.onUpdated.addListener(onUpdated);
    if (!navigating) chrome.tabs.get(tabId).then((t) => t.status === "complete" && finish(true), () => finish(false));
  });
}

/**
 * The site's job list in a tab in front: the open one, else a new one at the start address (the
 * one Job Finder set for this device, else the site's own). Resolves with the tab. `fresh` (a new
 * scrape): an open job list at another address than the start address set in Job Finder is taken
 * there first, so the scrape goes through that search.
 */
export async function openListTab(site, prefer = null, { fresh = false } = {}) {
  const url = await startUrlOf(site);
  let tab = await findListTab(site, prefer);
  if (tab && fresh && url !== site.startUrl && !samePage(tab.url, url)) {
    const done = loaded(tab.id, 30000, true);
    await chrome.tabs.update(tab.id, { url });
    await done;
    tab = await chrome.tabs.get(tab.id).catch(() => null);
    if (!tab) throw new Error(`The ${site.name} tab was closed.`);
    if (!isListPage(site, tab.url)) throw new Error(`${site.name} opened ${tab.url || "another page"}, not the ${site.pageName}: sign in to ${site.name} in that tab and try again.`);
  }
  if (!tab) {
    tab = await chrome.tabs.create({ url, active: true });
    await loaded(tab.id);
    tab = await chrome.tabs.get(tab.id).catch(() => null);
    if (!tab) throw new Error(`The ${site.name} tab was closed.`);
    if (!isListPage(site, tab.url)) throw new Error(`${site.name} opened ${tab.url || "another page"}, not the ${site.pageName}: sign in to ${site.name} in that tab and try again.`);
  }
  await focusTab(tab.id);
  return tab;
}

/**
 * Start a scrape in `tabId` (it must show the site's job list). `max`: jobs to add (0: no limit);
 * `resume`: the run to go on with (its counts and limit are kept). `sched`: the schedule window
 * that started it (lib/scheduler.js). Throws when it can't start.
 */
export async function startRun(site, tabId, { max = 0, resume = null, sched = null } = {}) {
  await checkAlive(site.id);
  if (isActive(await getRun(site.id))) throw new Error(`A ${site.name} scrape is already running.`);
  if (site.pageScript) await chrome.scripting.executeScript({ target: { tabId }, files: [site.pageScript], world: "MAIN" });
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content/common.js", site.script] });
  const reply = await chrome.tabs.sendMessage(tabId, { type: "jls:start", site: site.id, tabId, options: { max: toMax(max), resume, sched } });
  if (reply?.error) throw new Error(reply.error);
}

/** Stop the site's scrape (also one waiting for the connection). `message`: why, shown with the run. */
export async function stopRun(id, message = "") {
  const run = await getRun(id);
  await stopBackground(id);
  if (!isActive(run)) return false;
  if (!(await send(run.tabId, { type: "jls:stop", message }))) await checkAlive(id);
  return true;
}

/**
 * Resume the site's scrape: one waiting for the connection goes on where it was; a paused one (its
 * tab hidden) gets its tab in front; one that ended resumably starts again with its counts.
 * Returns what was done, for a status line.
 */
export async function resumeRun(id) {
  const site = siteById(id);
  if (!site) throw new Error(`Unknown job site ${id}.`);
  await checkAlive(id);
  const run = await getRun(id);
  if (run?.state === "held") {
    // In front: a hidden tab would pause it again (and Chrome slows its timers down).
    if (await send(run.tabId, { type: "jls:resume" })) {
      await focusTab(run.tabId);
      return `${site.name}: resumed.`;
    }
    await checkAlive(id);
  } else if (run?.state === "paused" || run?.state === "running") {
    await focusTab(run.tabId);
    return `${site.name}: its tab is in front, so the scrape goes on.`;
  }
  const now = await getRun(id);
  if (!now?.resumable) throw new Error(`There is no ${site.name} scrape to resume: start a new one.`);
  const tab = await openListTab(site, now.tabId);
  await startRun(site, tab.id, { max: now.limit || 0, resume: now });
  return `${site.name}: started again, going on with its counts.`;
}

/** Change the limit of a running scrape (jobs to add; 0: no limit). */
export async function setRunLimit(id, max) {
  const run = await getRun(id);
  if (isActive(run)) await send(run.tabId, { type: "jls:settings", max: toMax(max) });
}

/** The saved links of other job sites (kept for the CSV). */
export const otherJobs = (jobs) => (jobs || []).filter((j) => j.link && (isOtherLink(j.link) || j.outcome?.result === "blocked"));

export async function clearOther(id) {
  if (isActive(await getRun(id))) throw new Error("Stop the scrape first.");
  const key = jobsKey(id);
  const now = (await chrome.storage.local.get(key))[key] || [];
  const keep = now.filter((j) => !otherJobs([j]).length);
  await chrome.storage.local.set({ [key]: keep });
  return now.length - keep.length;
}

/** What Job Finder shows of this scraper: settings, and each site's last run. */
export async function status() {
  const keys = SITES.flatMap((s) => [runKey(s.id), jobsKey(s.id)]);
  const data = await chrome.storage.local.get([...keys, "settings", "startUrls"]);
  const tabs = await chrome.tabs.query({}).catch(() => []);
  return {
    online: navigator.onLine,
    version: chrome.runtime.getManifest().version,
    settings: { max: toMax(data.settings?.max) },
    sites: SITES.map((s) => {
      const r = data[runKey(s.id)];
      return {
        id: s.id,
        name: s.name,
        pageName: s.pageName,
        startUrl: startUrlFrom(s, data.startUrls),
        tabOpen: tabs.some((t) => isListPage(s, t.url)),
        other: new Set(otherJobs(data[jobsKey(s.id)]).map((j) => j.link)).size,
        run: r
          ? {
              state: r.state,
              message: r.message || "",
              counts: r.counts || {},
              limit: r.limit || 0,
              startedAt: r.startedAt || null,
              endedAt: r.endedAt || null,
              resumable: !!r.resumable,
              held: r.held || "",
              problems: (r.problems || []).slice(-5),
              scheduled: !!r.sched,
            }
          : null,
      };
    }),
  };
}
