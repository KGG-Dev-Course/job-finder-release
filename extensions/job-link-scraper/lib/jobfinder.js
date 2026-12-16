// Job Finder's control of this scraper (Job Finder → Devices). The background worker keeps a long
// poll open to Job Finder, POST /api/scraper/sync { status, results, wait }:
//   status   what Job Finder shows of this scraper (lib/control.js status): settings, each site's run
//   results  the answers to the commands of the calls before: [{ id, ok, message | error }]
//   wait     how long Job Finder may hold the call open for a new command (ms; 0: answer now)
// It answers { commands: [{ id, cmd, args }] }, run here one at a time:
//   start { site, max? }             start a scrape (the site's job list opened in a tab in front)
//   stop { site }                    stop it, also one waiting for the connection
//   resume { site }                  go on after the connection was lost
//   settings { max? }                the panel's settings (max also changes a running scrape's limit)
//   open { site }                    the site's job list in a tab in front
//   clearOther { site }              remove the saved links of other job sites
// Each answer also has { urls: { [site]: address } }: where this device's scrapes start (Job Finder's
// Job sites or Devices page; none for a site: its own page). Kept in storage "startUrls" (lib/sites.js).
// And { schedule }: this device's schedule (Devices page), kept in storage "schedule" and run by
// lib/scheduler.js; the status sent has what it does ({ schedule }, scheduler.js scheduleStatus).
// The status is sent again as soon as it changes (a run's counts, its state, the settings).
import { api, checkApp } from "./api.js";
import * as control from "./control.js";
import { SITES } from "./sites.js";
import { toMax } from "./settings.js";
import { scheduleStatus } from "./scheduler.js";

const WAIT_MS = 20000; // the long poll: under the 30 s after which Chrome may stop an idle worker
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = []; // command results not sent yet
let looping = false;
let pushTimer = 0;
let chain = Promise.resolve(); // commands run one after the other

function needSite(id) {
  const site = control.siteById(id);
  if (!site) throw new Error(`Unknown job site ${id}.`);
  return site;
}

/** Keep the start addresses Job Finder sent, when they changed (checked where used: startUrlFrom). */
async function saveStartUrls(urls) {
  if (!urls || typeof urls !== "object") return; // an older Job Finder: keep what there is
  const { startUrls } = await chrome.storage.local.get("startUrls");
  if (JSON.stringify(startUrls || {}) !== JSON.stringify(urls)) await chrome.storage.local.set({ startUrls: urls });
}

/** Keep the schedule Job Finder sent, when it changed (an older Job Finder sends none: keep what there is). */
async function saveSchedule(schedule) {
  if (schedule === undefined) return;
  const { schedule: now } = await chrome.storage.local.get("schedule");
  if (JSON.stringify(now ?? null) !== JSON.stringify(schedule ?? null)) await chrome.storage.local.set({ schedule: schedule ?? null });
}

async function saveSettings({ max }) {
  const set = {};
  if (max != null && max !== "") set.settings = { max: toMax(max) };
  if (Object.keys(set).length) await chrome.storage.local.set(set);
  return set;
}

const COMMANDS = {
  async start({ site: id, max }) {
    const site = needSite(id);
    await saveSettings({ max });
    const app = await checkApp();
    if (!app.ok) throw new Error(app.error);
    await control.checkAlive(site.id);
    if (control.isActive(await control.getRun(site.id))) throw new Error(`A ${site.name} scrape is already running.`);
    const tab = await control.openListTab(site, null, { fresh: true });
    const { settings } = await chrome.storage.local.get("settings");
    await control.startRun(site, tab.id, { max: toMax(settings?.max) });
    return `${site.name}: scrape started.`;
  },
  async stop({ site: id }) {
    const site = needSite(id);
    return (await control.stopRun(site.id)) ? `${site.name}: stopped.` : `${site.name}: it was not running.`;
  },
  resume: ({ site: id }) => control.resumeRun(needSite(id).id),
  async settings(args) {
    const set = await saveSettings(args);
    if (set.settings) for (const s of SITES) await control.setRunLimit(s.id, set.settings.max);
    return "Settings saved.";
  },
  async open({ site: id }) {
    const site = needSite(id);
    await control.openListTab(site);
    return `${site.name}: its job list is in front.`;
  },
  async clearOther({ site: id }) {
    const site = needSite(id);
    const n = await control.clearOther(site.id);
    return `${site.name}: ${n} saved ${n === 1 ? "link" : "links"} of other job sites removed.`;
  },
};

function runCommand(c) {
  chain = chain.then(async () => {
    try {
      const fn = Object.hasOwn(COMMANDS, c?.cmd) ? COMMANDS[c.cmd] : null;
      if (!fn) throw new Error(`Unknown command ${c?.cmd}. Update Job Link Scraper.`);
      results.push({ id: c.id, ok: true, message: (await fn(c.args || {})) || "" });
    } catch (e) {
      results.push({ id: c.id, ok: false, error: e.message || String(e) });
    }
    pushSoon(0);
  });
}

/** One call: the status and results out, the commands in. */
async function syncOnce(wait) {
  const sent = results.splice(0);
  let r;
  try {
    const status = { ...(await control.status()), schedule: await scheduleStatus() };
    r = await api("/api/scraper/sync", { method: "POST", timeout: wait + 15000, json: { status, results: sent, wait } });
  } catch (e) {
    results.unshift(...sent); // sent with the next call
    throw e;
  }
  await saveStartUrls(r?.urls).catch(() => {});
  await saveSchedule(r?.schedule).catch(() => {});
  for (const c of r?.commands || []) runCommand(c);
  return r;
}

/** Send the status now (soon: changes that come together go in one call). */
export function pushSoon(ms = 600) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncOnce(0).catch(() => {}), ms);
}

/** Keep the long poll going (does nothing when it already is). */
export async function startSync() {
  if (looping) return;
  looping = true;
  let fails = 0;
  try {
    while (true) {
      try {
        await syncOnce(WAIT_MS);
        fails = 0;
      } catch {
        // Job Finder not running, not reachable, or the extension is too old for it: try again
        // later, sooner at first. Short sleeps with an extension call in between keep the worker.
        fails++;
        const until = Date.now() + Math.min(30000, 2000 * fails);
        while (Date.now() < until) {
          await sleep(5000);
          await chrome.storage.local.get("apiBase");
        }
      }
    }
  } finally {
    looping = false;
  }
}
