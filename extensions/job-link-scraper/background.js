// Clicking the toolbar icon opens the side panel. Each scraped job is handled here, so a scrape goes
// on with the panel closed too.
//
// The page's script (content/common.js) hands over one job at a time with "jls:process" and waits
// for the answer before it takes the next job. For a job with a link of a site Site Bidder reads:
//   1. its real page is opened in front (the site's button clicked, e.g. Jobright's Original Job
//      Post) and read; no content: nothing is sent (the job is only marked),
//   2. it is sent to Job Finder as a draft project link       POST /api/links/draft
//   3. Job Finder scores it (its own rules, this device's resume) POST /api/links/score
//   4. it is kept when the score is at least Job Finder's Minimum match to bid (Job match
//      conditions; sent back with the score), else deleted
//                                                             POST /api/links/decide
// The match score is worked out by Job Finder only, so it is the same as everywhere else in it.
// "jls:stop" ends that work at once (the job page is closed, a draft made meanwhile deleted).
// When the internet or Job Finder can't be reached it answers { offline } or { appDown }: the
// scrape then waits for Resume (content/common.js).
//
// It also keeps the connection Job Finder controls this scraper through (lib/jobfinder.js), runs
// Job Finder's schedule for this device (lib/scheduler.js), and marks a run whose tab was closed or
// loaded again as interrupted (lib/control.js checkAlive).
import { api, checkApp, isAppDown, blockedSite } from "./lib/api.js";
import { readJob, readerOf, closePage } from "./lib/page.js";
import { SITES } from "./lib/sites.js";
import { checkAlive, runKey } from "./lib/control.js";
import { startSync, pushSoon } from "./lib/jobfinder.js";
import { tick as scheduleTick, tickSoon as scheduleSoon } from "./lib/scheduler.js";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => console.error(err));

// Storage of versions before 2.0 (scores and sends kept in the extension), and the panel's own
// minimum score of versions before 2.8 (Job Finder's Job match conditions have it now).
chrome.runtime.onInstalled.addListener(async () => {
  const old = Object.keys(await chrome.storage.local.get(null)).filter((k) => /^(score|scoring|sent|send):/.test(k) || k === "minScore");
  if (old.length) await chrome.storage.local.remove(old);
});

let stoppedAt = 0; // Stop: the work asked for before it ends

/** Stop now: the job page being read is closed, nothing more is sent. */
async function stop() {
  stoppedAt = Date.now();
  closePage();
  return { stopped: true };
}

class Stopped extends Error {}

/** True when the job's site answers: false means the internet is gone (not a page without content). */
async function reachable(url) {
  if (!navigator.onLine) return false;
  try {
    await fetch(url, { method: "HEAD", mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(8000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * One scraped job (none: only Job Finder is checked). Resolves with
 *   { offline: true }      the internet is gone: the scrape waits for Resume, then tries this job again
 *   { appDown }            Job Finder can't be reached (or isn't ready): the same
 *   { stopped: true }      Stop was pressed meanwhile
 *   { error }              this job could not be handled (a problem; the scrape goes on)
 *   { result, score?, scoreError?, reason? } where result is
 *     "other"      not a job site this extension reads: kept for the CSV
 *     "blocked"    a job site turned off in Job Finder, or not allowed on this device (site,
 *                  reason): not read or sent, kept for the CSV
 *     "empty"      its page has no content (reason): nothing sent
 *     "bid" | "duplicate" | "invalid"   Job Finder doesn't take it (already bid on, already in the list)
 *     "added"      kept: a new project link (replaced: how many lower scored jobs of its company it replaced)
 *     "low"        its score is below the minimum: deleted
 *     "weaker"     the same company has a job in the list scored as high or higher (best): deleted
 */
/**
 * Run `fn` with the service worker kept awake: scoring can take a minute, and a worker that only
 * waits for a fetch is stopped by Chrome after 30 s idle (the job would be lost half done).
 */
async function keepAlive(fn) {
  const timer = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20_000);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

async function processJob(site, job, from) {
  const asked = Date.now();
  const check = () => {
    if (stoppedAt >= asked) throw new Stopped();
  };
  let draftId = 0;
  try {
    const app = await checkApp();
    check();
    if (!app.ok) return navigator.onLine ? { appDown: app.error } : { offline: true };
    if (!job?.link) return {};
    const no = blockedSite(app.jobSites, job.link);
    if (no) return { result: "blocked", site: no.name, reason: no.reason };
    if (!readerOf(job.link)) return { result: "other" };

    const click = site.linkButton && from != null ? () => clickLinkButton(from, site.linkButton, job.id) : null;
    const page = await readJob(job, { from, click });
    check();
    if (page.empty) return (await reachable(job.link)) ? { result: "empty", reason: page.empty } : { offline: true };

    const source = site.name;
    const item = { url: job.link, page: job.page, title: page.title, company: page.company, location: job.location, posted: job.posted };
    const draft = await api("/api/links/draft", { method: "POST", timeout: 30000, json: { source, item, jobDesc: page.jobDesc } });
    if (draft.result === "blocked") return { result: "blocked", site: draft.site, reason: draft.reason };
    if (draft.result !== "draft") return { result: draft.result };
    draftId = draft.id;
    check();

    const scored = await api("/api/links/score", { method: "POST", timeout: 60000, json: { id: draftId } });
    check();
    // Job Finder's Minimum match to bid (null: none, every job is kept); a job it could not score
    // is kept only when there is no minimum.
    const min = typeof scored.minScore === "number" ? scored.minScore : null;
    const keep = min == null || (scored.score != null && scored.score >= min);
    const id = draftId;
    // Keeping it may reach Job Finder even when its answer doesn't: never delete it then (a draft
    // left behind is deleted by Job Finder after a day).
    if (keep) draftId = 0;
    const decided = await api("/api/links/decide", { method: "POST", timeout: 30000, json: { id, keep, source } });
    draftId = 0;
    const out = { score: scored.score, scoreError: scored.error || "" };
    // One job per company: Job Finder keeps the higher scored one.
    if (decided?.result === "weaker") return { ...out, result: "weaker", best: decided.best?.score ?? null };
    return { ...out, result: keep ? "added" : "low", replaced: decided?.replaced || 0 };
  } catch (e) {
    // Nothing is left half done: a draft not decided on is deleted.
    if (draftId) api("/api/links/decide", { method: "POST", timeout: 10000, json: { id: draftId, keep: false } }).catch(() => {});
    if (e instanceof Stopped) return { stopped: true };
    const message = e.message || String(e);
    if (!navigator.onLine) return { offline: true };
    return isAppDown(e) ? { appDown: message } : { error: message };
  }
}

/** Click the job's link button in the job site's tab (the one whose address names the job). True when found. */
async function clickLinkButton(tabId, label, jobId) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [label, String(jobId || "")],
    func: (label, jobId) => {
      const text = (el) => (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      const a = [...document.querySelectorAll("a[href]")].find((el) => text(el) === label.toLowerCase() && (!jobId || el.href.includes(jobId)));
      if (!a) return false;
      a.click();
      return true;
    },
  });
  return !!frame?.result;
}

const ACTIONS = {
  "jls:stop": () => stop(),
  "jls:process": (site, msg, sender) => keepAlive(() => processJob(site, msg.job, sender.tab?.id ?? null)),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const action = ACTIONS[msg?.type];
  const site = action && SITES.find((s) => s.id === msg.site);
  if (!site) return false;
  action(site, msg, sender)
    .then(reply)
    .catch((e) => reply({ error: e.message || String(e) }));
  return true;
});

/* ---------- Job Finder's control, interrupted runs ---------- */

// The status goes to Job Finder as soon as a run or the settings change.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const keys = Object.keys(changes);
  if (keys.some((k) => /^(run|jobs):|^(settings|startUrls|schedule|schedRun|schedLast)$/.test(k))) pushSoon();
  // The schedule looks again when it changed, or a run did (a scheduled scrape ended, was held…).
  if (keys.some((k) => /^run:|^schedule$/.test(k))) scheduleSoon();
});

/** A run whose tab was closed or loaded again ended there (it can be resumed). */
async function checkRunsOf(tabId) {
  const runs = await chrome.storage.local.get(SITES.map((s) => runKey(s.id)));
  for (const s of SITES) if (runs[runKey(s.id)]?.tabId === tabId) await checkAlive(s.id);
}
chrome.tabs.onRemoved.addListener((id) => {
  checkRunsOf(id).catch(() => {});
  pushSoon();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === "complete") checkRunsOf(id).catch(() => {});
  if (change.url || change.status === "complete") pushSoon();
});

// Chrome stops an idle worker: the alarm wakes it up again to keep Job Finder's connection, and
// to look at the schedule (which also sets "jls:schedule-at" for the exact next start or end).
chrome.alarms.create("jls:sync", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "jls:sync") startSync();
  if (a.name === "jls:sync" || a.name === "jls:schedule-at") scheduleTick();
});
chrome.runtime.onStartup.addListener(() => startSync());
startSync();
scheduleTick();
