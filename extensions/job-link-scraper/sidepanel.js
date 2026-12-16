// The panel: starts and stops the scrape in the site's tab and shows how it goes. The work is done
// by the scripts in content/ and the background worker, so it goes on when the panel is closed.
// Each job is handled one at a time: scraped, marked, then its page read, sent to Job Finder,
// scored there and kept or deleted before the next is taken.
// Job Finder can start, stop and resume it too (Job Finder → Devices, lib/jobfinder.js): the panel
// shows those runs the same way.
import { SITES, siteOf, isListPage, startUrlOf } from "./lib/sites.js";
import { api, checkApp, getConnection, setConnection, allowAppOrigin, DEFAULT_APP_BASE } from "./lib/api.js";
import { toMax } from "./lib/settings.js";
import * as control from "./lib/control.js";
import { normalize, daysText, clock, when, nextWindow, zoneText } from "./lib/schedule.js";

const $ = (id) => document.getElementById(id);

let site = SITES[0];
let tab = null; // the active tab of this window
let run = null; // the last run of the site (content/common.js keeps it up to date)
let jobs = [];
let app = { ok: false, error: "Checking the connection to Job Finder…" }; // lib/api.js checkApp

const active = () => control.isActive(run);
const jobsKey = () => control.jobsKey(site.id);
const runKey = () => control.runKey(site.id);

/* ---------- tab ---------- */

async function refreshTab() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  renderTab();
}

// The address is only readable on the sites of manifest.json host_permissions.
const onPage = () => !!tab?.url && isListPage(site, tab.url);

function renderTab() {
  const here = onPage();
  $("start").disabled = !here || !app.ok;
  const hint = !app.ok ? `Not connected to Job Finder: ${app.error}` : here ? "" : `Open the ${site.pageName} in this tab to start.`;
  $("tabHint").hidden = !hint || active();
  $("tabHint").textContent = hint;
}

chrome.tabs.onActivated.addListener(refreshTab);
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === tab?.id) refreshTab();
  // The scrape ends when its page is loaded again.
  if (id === run?.tabId && change.status === "complete") checkAlive();
});
chrome.tabs.onRemoved.addListener((id) => id === run?.tabId && checkAlive());

/* ---------- run ---------- */

/** A run that says it is active but whose page is gone (closed, reloaded) was interrupted. */
const checkAlive = () => (run?.site ? control.checkAlive(run.site) : Promise.resolve());

function showError(message) {
  run = { site: site.id, state: "error", message, counts: {}, problems: [] };
  renderRun();
}

const options = () => ({ max: toMax($("max").value) });

$("start").addEventListener("click", async () => {
  $("start").disabled = true;
  try {
    await refreshTab();
    if (!onPage()) return;
    await refreshApp();
    if (!app.ok) return; // the hint says why
    await control.checkAlive(site.id);
    if (control.isActive(await control.getRun(site.id))) return; // its state is shown
    await control.startRun(site, tab.id, options());
  } catch (e) {
    showError(`Could not start: ${e.message} Reload the page and try again.`);
  } finally {
    renderTab();
  }
});

$("stop").addEventListener("click", async () => {
  $("stop").disabled = true;
  await control.stopRun(run?.site || site.id);
});

// Held (the connection was lost): it goes on where it was. Ended resumably: it starts again in
// the site's tab with its counts.
$("resume").addEventListener("click", async () => {
  $("resume").disabled = true;
  try {
    if (run?.state !== "held") {
      await refreshApp();
      if (!app.ok) return;
    }
    await control.resumeRun(run?.site || site.id);
  } catch (e) {
    showError(`Could not resume: ${e.message}`);
  } finally {
    $("resume").disabled = false;
  }
});

const PILL = {
  running: ["busy", "Scraping"],
  paused: ["bad", "Paused"],
  held: ["bad", "Connection lost"],
  error: ["bad", "Error"],
  done: ["ok", "Done"],
};
const MESSAGE_CLASS = { error: "error", paused: "warn", held: "warn", done: "ok" };

function renderRun() {
  const on = active();
  const held = run?.state === "held";
  $("start").hidden = on;
  $("stop").hidden = !on;
  if (!on) $("stop").disabled = false;
  // Held: Resume and Stop. Ended after the connection was lost (or its page reloaded): Resume or a new Start.
  $("resume").hidden = !(held || (!on && run?.resumable));
  $("resume").className = `big full ${held ? "primary" : ""}`;
  $("start").textContent = !on && run?.resumable ? "Start a new scrape" : "Start scraping";
  // The limit can be changed while it runs (it applies to the next job).
  $("site").disabled = on;

  const [pill, label] = PILL[run?.state] || ["", "Ready"];
  $("pill").className = `pill ${pill}`;
  $("pillText").textContent = label;

  $("run").hidden = !run;
  if (run) {
    $("runMessage").textContent =
      run.state === "paused" ? `Paused: bring the ${site.name} tab to the front to continue.` : run.message;
    $("runMessage").className = `run-message ${MESSAGE_CLASS[run.state] || ""}`;
    $("runSched").hidden = !run.sched;
    $("runSched").textContent = run.sched ? "Started by the schedule." : "";
    const c = run.counts || {};
    $("cScraped").textContent = c.scraped ?? 0;
    $("cAdded").textContent = `${c.added ?? 0}${run.limit ? `/${run.limit}` : ""}`;
    for (const [id, key] of [["cLow", "low"], ["cEmpty", "empty"], ["cKnown", "known"], ["cOther", "other"], ["cNoLink", "noLink"], ["cFailed", "failed"]])
      $(id).textContent = c[key] ?? 0;
    $("problemsBox").hidden = !run.problems?.length;
    $("problems").replaceChildren(
      ...(run.problems || []).map((p) => {
        const li = document.createElement("li");
        li.append(p.text, " ", anchor(p.url, "Open"));
        return li;
      })
    );
  }
  renderOther();
  renderTab();
}

function anchor(href, label) {
  const a = document.createElement("a");
  // The links come from the site: only web addresses open.
  if (/^https?:/i.test(href)) a.href = href;
  a.target = "_blank";
  a.rel = "noreferrer";
  a.textContent = label;
  return a;
}

/* ---------- other job sites: kept for the CSV ---------- */

/** Links of job sites it can't read, and of job sites Job Finder doesn't let it add from here. */
const otherJobs = () => control.otherJobs(jobs);

function renderOther() {
  const n = new Set(otherJobs().map((j) => j.link)).size;
  $("otherCount").textContent = n;
  $("csv").disabled = !n;
  $("clear").disabled = !n || active();
}

function download(name, type, content) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const stamp = () => {
  const d = new Date();
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

// A cell that starts like a formula would be run by a spreadsheet.
const cell = (v) => `"${String(v ?? "").replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;

$("csv").addEventListener("click", () => {
  const rows = [["Title", "Company", "Location", "Link", "Job page", "Posted", "Scraped at"]];
  const seen = new Set(); // two jobs can have the same post: each link once
  for (const j of otherJobs()) {
    if (seen.has(j.link)) continue;
    seen.add(j.link);
    rows.push([j.title, j.company, j.location, j.link, j.page, j.posted, new Date(j.at).toISOString()]);
  }
  const csv = rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  download(`${site.id}-other-links-${stamp()}.csv`, "text/csv", "﻿" + csv); // BOM: Excel reads it as UTF-8
});

$("clear").addEventListener("click", () => {
  const n = otherJobs().length;
  $("confirmText").textContent = `${n} saved ${n === 1 ? "link" : "links"} of other job sites (${site.name}) will be removed from this extension.`;
  $("confirm").showModal();
});
$("confirmNo").addEventListener("click", () => $("confirm").close());
$("confirmYes").addEventListener("click", async () => {
  $("confirm").close();
  if (active()) return;
  await control.clearOther(site.id).catch((e) => showError(e.message));
});

/* ---------- limit ---------- */

$("max").addEventListener("change", () => {
  $("max").value = options().max; // the limit as it is used (a whole number)
  chrome.storage.local.set({ settings: options() });
  if (active()) control.setRunLimit(run.site, options().max);
});

/* ---------- schedule (set in Job Finder → Devices; run by lib/scheduler.js) ---------- */

async function renderSchedule() {
  const { schedule, schedRun: st, schedLast: last } = await chrome.storage.local.get(["schedule", "schedRun", "schedLast"]);
  const sched = normalize(schedule);
  const name = (id) => SITES.find((s) => s.id === id)?.name || id;
  $("schedBadge").textContent = sched.enabled ? (st ? "Running" : "On") : "Off";
  $("schedBadge").className = `badge ${sched.enabled ? "" : "subtle"}`;
  $("schedSlots").replaceChildren(
    ...sched.slots.map((slot) => {
      const li = document.createElement("li");
      const works = slot.works.map((w) => `${name(w.site)} (${w.max ? `${w.max} jobs` : "no limit"})`).join(" → ");
      li.textContent = `${daysText(slot.days)} ${slot.start}–${slot.end}${slot.end <= slot.start ? " (next day)" : ""}: ${works}`;
      if (st?.slotId === slot.id) li.className = "now";
      return li;
    })
  );
  $("schedNow").hidden = !st;
  if (st) {
    $("schedNow").textContent = `Now, until ${clock(st.endAt, sched.tz)}: ${st.message || "…"}`;
    $("schedNow").className = `run-message ${/^Waiting/.test(st.message || "") ? "warn" : ""}`;
  }
  const nx = nextWindow(sched, Date.now());
  const parts = [];
  if (!sched.slots.length) parts.push("No schedule. Set one in Job Finder → Devices → this device → Job Link Scraper tab.");
  else if (!sched.enabled) parts.push("Turned off in Job Finder.");
  else if (nx && !st) parts.push(`Next: ${when(nx.startAt, Date.now(), sched.tz)}–${clock(nx.endAt, sched.tz)}.`);
  if (last) parts.push(`Last: ${last.message}`);
  if (sched.slots.length) parts.push(`Times are ${sched.tz ? `Job Finder's${zoneText(sched.tz)}` : "this computer's clock"}. Change it in Job Finder → Devices.`);
  $("schedInfo").textContent = parts.join(" ");
}

/* ---------- Job Finder connection ---------- */

/** Checks Job Finder again: the resume at the top, Start only while it is there. */
/** The job sites whose links it may add from this device (Job Finder → Job sites and Devices). */
function renderJobSites() {
  const box = $("jobSitesHint");
  const s = app.ok ? app.jobSites : null;
  box.hidden = !s;
  if (!s) return;
  box.className = `hint ${s.allowed.length ? "" : "warn-text"}`;
  box.textContent = s.allowed.length
    ? `Adds links of: ${s.allowed.map((x) => x.name).join(", ")}${s.blocked.length ? ". Links of other job sites are kept for the CSV (Job Finder → Devices)." : "."}`
    : "No job site is allowed for Job Link Scraper on this device: its links are kept for the CSV. Allow job sites in Job Finder → Devices.";
}

async function refreshApp() {
  app = await checkApp();
  const bar = $("resumeBar");
  bar.textContent = app.ok ? `Resume: ${app.resume.name}` : `Not connected to Job Finder: ${app.error}`;
  bar.className = `resume-bar ${app.ok ? "" : "warn"}`;
  bar.hidden = false;
  if (!app.ok) $("connection").open = true;
  renderJobSites();
  renderTab();
  return app;
}
setInterval(() => document.visibilityState === "visible" && refreshApp(), 30000);

async function fillConnection() {
  const c = await getConnection();
  $("appBase").value = c.base;
  $("accessKey").value = c.accessKey;
  $("deviceName").value = c.deviceName;
}

function showConn(text, kind = "") {
  $("connResult").textContent = text;
  $("connResult").className = `status-line ${kind}`;
  $("connResult").hidden = !text;
}

$("connect").addEventListener("click", async () => {
  const base = $("appBase").value.trim() || DEFAULT_APP_BASE;
  const url = /^https?:\/\//i.test(base) ? base : `http://${base}`;
  $("connect").disabled = true;
  try {
    if (!(await allowAppOrigin(url))) return showConn(`Permission to reach ${url} was not granted. Click Connect again and choose Allow.`, "error");
    await setConnection({ base: url, accessKey: $("accessKey").value, deviceName: $("deviceName").value });
    await fillConnection();
    showConn("Connecting…");
    const { device } = await api("/api/health", { timeout: 10000 });
    const r = await refreshApp();
    if (!r.ok) return showConn(`Not ready: ${r.error}`, "error");
    showConn(`Connected to Job Finder${device?.name ? ` as "${device.name}"` : ""}, for the resume ${r.resume.name}.`, "ok");
  } catch (e) {
    showConn(`Not connected: ${e.message}`, "error");
    refreshApp();
  } finally {
    $("connect").disabled = false;
  }
});

/* ---------- site, settings ---------- */

async function loadSite() {
  const data = await chrome.storage.local.get([jobsKey(), runKey()]);
  jobs = data[jobsKey()] || [];
  run = data[runKey()] || null;
  $("site").value = site.id;
  $("markHint").textContent = `One job at a time: its original link is saved, its real page opened in front and read, and the job sent to Job Finder, scored there, and kept or deleted by Job Finder's minimum match. The job is marked (${site.markAction}) before the next one.`;
  renderRun();
  await checkAlive();
}

$("site").addEventListener("change", () => {
  site = SITES.find((s) => s.id === $("site").value);
  chrome.storage.local.set({ site: site.id });
  loadSite();
});
// The start address Job Finder set for this device, else the site's own.
$("openSite").addEventListener("click", async () => chrome.tabs.create({ url: await startUrlOf(site) }));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[runKey()]) {
    run = changes[runKey()].newValue || null;
    renderRun();
  }
  if (changes[jobsKey()]) {
    jobs = changes[jobsKey()].newValue || [];
    renderOther();
  }
  // Set from Job Finder.
  if (changes.settings && document.activeElement !== $("max")) $("max").value = toMax(changes.settings.newValue?.max);
  if (changes.schedule || changes.schedRun || changes.schedLast) renderSchedule();
  // The scrape stopped because Job Finder could not be reached: show it at the top too.
  if (changes[runKey()]?.newValue?.state === "error") refreshApp();
});

(async () => {
  for (const s of SITES) $("site").append(new Option(s.name, s.id));
  const { settings, site: saved } = await chrome.storage.local.get(["settings", "site"]);
  if (settings) $("max").value = settings.max ?? 0;
  fillConnection().then(refreshApp);
  renderSchedule();
  setInterval(() => document.visibilityState === "visible" && renderSchedule(), 60000); // "Next" moves on
  await refreshTab();
  site = siteOf(tab?.url) || SITES.find((s) => s.id === saved) || SITES[0];
  await loadSite();
})();
