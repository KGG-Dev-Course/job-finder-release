// Site Bidder side panel. Grab job detects the tab's job site; the panel switches to that site's
// job. Every site (Other too) has the same view, the same steps and saves its bid the same way:
//   1. Job: Grab job reads the job from the tab with the site's own reader (no AI). With "After
//      Grab" on, steps 2 and 3 (Scrape) run by themselves after it.
//   2. Resume: the tailored resume and the job match (like Resume Tailor's Generate, in the app);
//      it checks your earlier bids first. The answers, the text and the email then come from it.
//   3. Apply: Scrape questions reads the application's questions the site's way and answers them
//      (your Applicant profile first, AI for the rest), and AI writes the site's own text (Work at
//      a Startup's "Your message"). Fill puts them into the site's form and attaches the resume.
//      It never submits.
//   4. Email: AI writes a subject and an email to the hiring team (optional).
// After each step the bid is kept in Job Finder as a Draft (Bids page): the job, the text written,
// the answers, the email and the tailored resume. Grab job on a job with a draft goes on from it
// (nothing is generated again); on a job bid on already, it asks first. Applied (in step 3, once
// you submitted on the site) makes the draft the bid: status Applied, with the resume used.
// What differs per site (how it reads the job, reads the questions and fills them) is in
// lib/sites/; lib/flow.js runs those steps the same way for every site.
// Each site keeps its own job (switching sites keeps it), in chrome.storage.local.
import { api, resumeFile, resumeFormat, setResumeFormat, getConnection, setConnection, allowAppOrigin } from "./lib/api.js";
import { readSettings, SETTING_KEYS } from "./lib/bidsettings.js";
import { fillEmail } from "./lib/email.js";
import { SITES, OTHER_ID, siteById, siteForUrl, sameJobUrl } from "./lib/sites/index.js";
import * as flow from "./lib/flow.js";
import * as other from "./lib/other.js";
import * as mailbox from "./lib/mailbox.js";
import * as outreach from "./lib/outreach.js";
import { muteDialogs, unmuteDialogs } from "./lib/nodialogs.js";
import { takeSnapshot } from "./lib/snapshot.js";
import { installRealMouse, realMouseTestInPage } from "./lib/human.js";
import { normalize as normalizeSchedule, nextWindow, daysText, clock, when } from "./lib/schedule.js";

// The schedule opens this page as a window of its own when no side panel is open (lib/scheduler.js,
// the "runner"): ?window=<id> is then the browser window it bids in, in place of its own window.
const RUNNER_FOR = Number(new URLSearchParams(location.search).get("window")) || null;
// The browser window whose tabs this panel works on (the side panel's own: set once Chrome says it).
let myWindowId = RUNNER_FOR;
/** Its window's tabs, for chrome.tabs.query. */
const inMyWindow = () => (myWindowId != null ? { windowId: myWindowId } : { currentWindow: true });
/** A new tab in its window, for chrome.tabs.create. */
const toMyWindow = () => (myWindowId != null ? { windowId: myWindowId } : {});

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text != null ? { textContent: text } : {});

// Last status from the app (GET /api/status), or null when it can't be reached.
let app = null;

/**
 * The job site of an address when Site Bidder may not use it on this device ({ name, reason:
 * "off" | "device" }), else null. Job Finder says which (app.jobSites.blocked: job sites turned off
 * on its Job sites page, or not allowed for Site Bidder here on its Devices page); it refuses them too.
 */
function blockedSite(url) {
  const blocked = app?.jobSites?.blocked;
  if (!Array.isArray(blocked) || !blocked.length) return null;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  // By its domain, else by the site whose job page it is (External Greenhouse: any company's site).
  const id = siteForUrl(url)?.id;
  return blocked.find((b) => (b.domains || []).some((d) => host === d || host.endsWith(`.${d}`))) || (id && blocked.find((b) => b.id === id)) || null;
}

/** Why Site Bidder doesn't work on a blocked job site. */
const blockedText = (b) =>
  b.reason === "off"
    ? `${b.name} is turned off in Job Finder (Job sites): Site Bidder doesn't bid on it.`
    : `${b.name} is not allowed for Site Bidder on this device: allow it in Job Finder → Devices.`;

/** The names of the job sites Site Bidder may not use here. */
const blockedNames = () => new Set((app?.jobSites?.blocked || []).map((b) => b.name));
// { site: id, jobs: { [siteId]: Job } } — Job, the same for every site:
//   the job:     jobDesc, jobUrl, jobTitle, company, details, duplicates
//   the text:    values: { writeFieldId: text }, writtenAt (the site's `write` fields)
//   questions:   form: [question], answers: { questionId: { value, source } }, resumeUpload,
//                fields (a "steps" site: the step's fields as read, for Fill), tabId
//   fill:        filledAt, report, sent: { question: { answer, source, kind, required, … } } (every form / step filled so far)
//   email:       { from, to, subject, body, generatedAt } (the Email card)
//   the bid:     bidId (once Applied), tailoredSaved, saveKey (this attempt's id: Applied sent twice
//                logs one bid; the draft has it too); statusText, statusKind (the status line)
//   the draft:   draftId (its bid in Job Finder, status Draft), draftAt, draftTailored, draftError
//   linkId       the project link this job was opened from (Job Finder's Project links), or null
// link: the project link being bid on ({ id, url, title, company, site, status, bidId, tabId }), or null;
// linkSite: the Project links card's site filter ("" = all).
let state = { site: OTHER_ID, jobs: {}, link: null, linkSite: "" };

const site = () => siteById(state.site);
const job = () => (state.jobs[state.site] ||= emptyJob());
// found: the addresses in the job description (Grab fills Send to with the first).
const emptyEmail = () => ({ from: "", to: "", subject: "", body: "", generatedAt: "", found: [], mailId: null, mailStatus: "", mailError: "", mailFrom: "", mailTo: "", sentAt: "" });
const emptyJob = () => ({ jobDesc: "", jobUrl: "", jobTitle: "", company: "", details: "", values: {}, writtenAt: "", duplicates: [], working: [], bidId: null, saveKey: crypto.randomUUID(), statusText: "", statusKind: "", form: [], resumeUpload: null, coverLetterUpload: null, referencesUpload: null, answers: {}, filledAt: "", report: "", fields: [], tabId: null, offSite: false, sent: {}, email: emptyEmail(), linkId: null, code: null, codeStatus: "", match: null, matchError: "", draftId: null, draftAt: "", draftTailored: false, draftError: "" });
/** The Email card has an email to keep with the bid. */
const hasEmail = (j) => !!String(j.email?.body || "").trim();
/** Logged: saved as a bid in Job Finder (Applied). */
const isLogged = (j) => !!j.bidId;
/** The site whose job `j` is (null: not a job of the panel any more, e.g. cleared after Applied). */
const siteOfJob = (j) => {
  const id = Object.keys(state.jobs).find((k) => state.jobs[k] === j);
  return id ? siteById(id) : null;
};
/** "#12 · 2026-11-21 · Greenhouse · Laptop · Applied" for an earlier bid on the job. */
const dupLine = (d) => [`#${d.id}`, d.date, d.site, d.device, d.status].filter(Boolean).join(" · ");
/** "Laptop (since 10:42, at resume)" for another device bidding on the job now. */
const workLine = (w) => `${w.device}${w.since ? ` (since ${new Date(w.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, at ${w.step || "job"})` : ""}`;
/** The "Already bid" dialog text: earlier bids on the job, and other devices bidding on it now. */
function dupText(r) {
  const parts = [];
  if (r.duplicates?.length) parts.push(`You bid on this job before:\n\n${r.duplicates.map((m) => `• ${dupLine(m)}`).join("\n")}`);
  if (r.working?.length) parts.push(`Another device is bidding on this job right now:\n\n${r.working.map((w) => `• ${workLine(w)}`).join("\n")}`);
  return parts.join("\n\n");
}
/** "#12 · 2026-11-21 · Product Engineer · Applied" for a bid on another role of the same company. */
const roleLine = (d) => [`#${d.id}`, d.date, d.jobTitle || d.jobUrl, d.device, d.status].filter(Boolean).join(" · ");
/** Resume Tailor's generated resume (in the app) is for this job. */
const tailoredHere = (j) => !!(app?.result && j.jobUrl && sameJobUrl(app.result.jobUrl, j.jobUrl));
/** Text written for the chosen site's fields (older text of fields a site dropped doesn't count). */
const hasText = (j) => site().write.some((f) => String(j.values?.[f.id] || "").trim());
const answerOf = (j, id) => String(j.answers?.[id]?.value || "").trim();
const hasAnswers = (j) => (j.form || []).some((q) => answerOf(j, q.id));
/** Anything Fill can put on the page (a "steps" site: the scraped step). */
const canFill = (j) => (site().questions === "steps" ? !!(j.fields || []).length : hasText(j) || hasAnswers(j));

// ---------- small UI helpers ----------

// ---------- failures: the whole message to Job Finder → Logs, a short line here ----------

/** What the panel is doing (scrape, fill, submit…): the log says which action failed. */
let doing = "";
/** The last status lines (every kind), so a log shows what led to the failure. */
const trail = [];
let lastLogged = { text: "", at: 0 };
/** The last Fill's report (with each field's plan and result), for a failure after it (Save and Continue, Submit). */
let lastFill = null;
/** The most characters a log's details may take (Job Finder takes 2 MB a request). */
const LOG_MAX = 1_700_000;
const LOGS_NOTE = " Details: Job Finder → Logs.";

const FAILURE_WORDS = /\b(not|no|failed|fail|error|can't|cannot|couldn't|didn't|doesn't|won't|missing|required|stopped|blocked|unable|wrong|denied|refused|closed|gone|timed? ?out)\b/i;
/**
 * A failure message shortened for the panel: as it is when short, else its first sentence that
 * says what went wrong (else its first sentence), cut at about 170 characters.
 */
function briefOf(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (t.length <= 170) return t;
  const sentences = t.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((s) => s.trim()).filter(Boolean) || [t];
  let s = sentences.find((x) => FAILURE_WORDS.test(x)) || sentences[0];
  if (s.length > 170) s = `${s.slice(0, 165).replace(/\s+\S*$/, "")}…`;
  return s;
}

/** Field labels of fill problems: "Education 1: School or University* (no item matches …)" -> "Education 1: School or University". */
// A bare name ("School or University", from Required, no answer) also named with its entry
// ("Education 1: School or University", from Not filled) counts once.
const problemNames = (list) => {
  const names = [...new Set((list || []).map((x) => String(x).replace(/\s*\(.*$/s, "").replace(/\*+\s*$/, "").trim()).filter(Boolean))];
  return names.filter((n) => !names.some((o) => o !== n && o.endsWith(`: ${n}`)));
};

/** Auto-bid is running (`pilot` is set up further down the file). */
const autoBidOn = () => {
  try {
    return !!pilot.on;
  } catch {
    return false;
  }
};

/** The fields as the page scan described them (kind, label, options, hints, required…), for a log. */
function scannedForLog(fields) {
  const cut = (v) => (typeof v === "string" && v.length > 300 ? `${v.slice(0, 300)}…` : v);
  const option = (o) => cut(o && typeof o === "object" ? String(o.label ?? o.text ?? JSON.stringify(o)) : String(o));
  return (fields || []).slice(0, 200).map((f) => {
    const out = {};
    for (const [k, v] of Object.entries(f)) {
      if (k === "options" && Array.isArray(v)) out.options = v.slice(0, 40).map(option);
      else if (v != null && v !== "" && typeof v !== "object" && typeof v !== "function") out[k] = cut(v);
    }
    return out;
  });
}

/** The site's settings that steer scraping and filling, for a log. */
const siteForLog = (s) => ({ id: s.id, name: s.name, questions: s.questions || "", formRoot: s.formRoot || null, steps: !!s.steps, sections: !!s.sections, mainFrame: !!s.mainFrame, offSite: !!job().offSite });

/** The form's questions and answers, kept small, for a log. */
function formForLog(j) {
  return (j.form || []).slice(0, 150).map((q) => ({
    label: String(q.label || "").slice(0, 200),
    kind: q.kind || q.type || "",
    required: !!q.required,
    ...(q.options?.length ? { options: q.options.slice(0, 25).map((o) => String(o?.label ?? o).slice(0, 80)) } : {}),
    answer: answerOf(j, q.id).slice(0, 300),
  }));
}

/**
 * Send a failure to Job Finder's Logs: the whole message, the short line shown, what the panel did
 * before, the job and the page, and `extra` ({ fill, error, step }). Resolves true when kept.
 */
async function logFailure(text, summary, extra = {}) {
  const now = Date.now();
  if (text === lastLogged.text && now - lastLogged.at < 10_000) return true; // the same failure again
  lastLogged = { text, at: now };
  const s = site();
  const j = job();
  let pageUrl = "";
  try {
    pageUrl = j.tabId != null ? (await chrome.tabs.get(j.tabId)).url : (await activeTab())?.url || "";
  } catch {
    pageUrl = (await activeTab().catch(() => null))?.url || "";
  }
  const err = extra.error;
  const fill = extra.fill || (lastFill && lastFill.site === s.id && now - lastFill.at < 15 * 60_000 ? lastFill.report : null);
  // What the page shows now: its errors, the HTML around each failed field and the form's HTML.
  let page = null;
  let tabId = j.tabId;
  if (tabId == null) tabId = (await activeTab().catch(() => null))?.id;
  if (tabId != null && !["email", "code", "resume", "answers"].includes(doing)) {
    const labels = fill ? problemNames([...(fill.failed || []), ...(fill.emptyRequired || [])]) : [];
    page = await takeSnapshot(tabId, { root: (j.offSite ? null : s.formRoot) || null, labels });
  }
  const details = {
    version: chrome.runtime.getManifest().version,
    browser: (navigator.userAgent.match(/Chrome\/[\d.]+/) || [""])[0],
    step: extra.step || "",
    panel: { autoSubmit: !!$("autoSubmit")?.checked, ai: !!$("useAi")?.checked, human: !!$("humanInput")?.checked, attachResume: !!$("attachResume")?.checked, autoBid: autoBidOn() },
    trail: trail.filter((x) => x.site === s.id).slice(-25, -1).map(({ at, kind, text: t }) => ({ at, kind, text: t })),
    site: siteForLog(s),
    ...(fill ? { fill: { ...fill, ...(extra.fill ? {} : { from: "the last Fill before this failure" }) } } : {}),
    ...(err ? { error: { message: String(err.message || err), stack: String(err.stack || "").slice(0, 4000) } } : {}),
    ...(j.form?.length ? { fields: formForLog(j) } : {}),
    ...(j.fields?.length ? { scanned: scannedForLog(j.fields) } : {}),
    ...(page ? { page } : {}),
  };
  // Too big for one request: the form's HTML goes first (the failed fields' HTML stays), then the scan.
  const size = () => JSON.stringify(details).length;
  if (size() > LOG_MAX) for (const f of details.page?.frames || []) f.formHtml = `${String(f.formHtml).slice(0, 20000)}\n<!-- … cut: the log was too big -->`;
  if (size() > LOG_MAX) delete details.scanned;
  if (size() > LOG_MAX && details.page) for (const f of details.page.frames || []) delete f.formHtml;
  try {
    await api("/api/logs", {
      method: "POST",
      timeout: 15000,
      json: { site: s.name, action: doing, company: j.company || "", jobTitle: j.jobTitle || "", jobUrl: j.jobUrl || "", pageUrl, summary, message: text, details },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * kind: "" | "ok" | "warn" | "error". Each site keeps its own last status. An error is sent whole
 * to Job Finder → Logs and shown here short: `opts.brief` (else briefOf). `opts`: { brief, error,
 * fill, step } (error: the exception, for its stack; fill: Fill's report; step: the form's step).
 */
function setStatus(text, kind = "", opts = {}) {
  trail.push({ at: new Date().toLocaleTimeString(), kind, text: String(text), site: state.site });
  if (trail.length > 60) trail.splice(0, trail.length - 60);
  let shown = text;
  if (kind === "error" && text) {
    const brief = (opts.brief || briefOf(text)).trim();
    const cut = brief !== String(text).trim();
    shown = cut ? `${brief}${LOGS_NOTE}` : brief;
    logFailure(String(text), brief, opts).then((kept) => {
      // Job Finder didn't take it: the whole message here (when the line is still this one).
      if (!kept && cut && job().statusText === shown) {
        Object.assign(job(), { statusText: text, statusFull: text });
        showStatus();
        persist();
      }
    });
  }
  const full = String(text || "");
  text = shown;
  // statusFull: the whole message (History's Submit row), statusText: the line shown.
  Object.assign(job(), { statusText: text, statusFull: full, statusKind: kind });
  showStatus();
  persist();
  if (remoteRun) {
    remoteNote = { text, kind };
    chrome.runtime.sendMessage({ type: "jf-remote-status", text, kind }).catch(() => {});
  }
}
function showStatus() {
  const { statusText, statusKind } = job();
  const s = $("status");
  s.textContent = statusText;
  s.hidden = !statusText;
  s.className = `status-line ${statusKind}`;
}

async function copyText(btn, text, ms = 2000) {
  if (btn.dataset.copyLabel === undefined) btn.dataset.copyLabel = btn.innerHTML;
  clearTimeout(Number(btn.dataset.copyTimer));
  let label = "Copied";
  if (!String(text || "")) label = "Nothing to copy";
  else {
    try {
      await navigator.clipboard.writeText(String(text));
    } catch {
      label = "Copy failed";
    }
  }
  btn.textContent = label;
  btn.classList.toggle("copied", label === "Copied");
  btn.dataset.copyTimer = String(setTimeout(() => {
    btn.innerHTML = btn.dataset.copyLabel;
    delete btn.dataset.copyLabel;
    btn.classList.remove("copied");
  }, ms));
}

function busy(btn, on, text) {
  if (on) {
    // Called again while busy (a new step's text): keep the label to restore.
    if (!btn.classList.contains("busy")) btn.dataset.html = btn.innerHTML;
    btn.textContent = text;
    btn.classList.add("busy");
    btn.disabled = true;
  } else {
    if (btn.dataset.html) btn.innerHTML = btn.dataset.html;
    btn.classList.remove("busy");
    btn.disabled = false;
  }
}

// One run at a time per action: a second click (or a Job Finder request) while it runs is
// ignored. Its button is disabled from the click on (through its dialogs, before busy() runs),
// and render() keeps it disabled until the action ends.
const running = new Set(); // ids of the buttons whose action is running

/** Wrap an action started from the button `btnId`: runs once at a time. */
function exclusive(btnId, fn) {
  return async (...args) => {
    if (running.has(btnId)) return null;
    running.add(btnId);
    pushBidder();
    const btn = $(btnId);
    if (btn) btn.disabled = true;
    try {
      return await fn(...args);
    } finally {
      running.delete(btnId);
      if (btn) btn.disabled = false;
      render(); // the button's own rule (e.g. Fill needs answers) again
    }
  };
}

/** Enable a button by its rule, unless its action is running. */
function enable(id, on) {
  $(id).disabled = !on || running.has(id);
}

/** Modal dialog (alert/confirm are unreliable in side panels). Resolves true on OK.
 * During an action started from Job Finder (Devices → Site Bidder control) it is asked there instead. */
async function showDialog(title, body, { confirm = false, okText = "OK" } = {}) {
  // Auto-bid runs unattended: every question is answered Cancel (the job stays a draft), and kept
  // as the reason for its line in the Auto-bid log.
  if (pilot.on) {
    pilot.asked = `${title}: ${String(body || "").split("\n").find((x) => x.trim()) || ""}`.trim();
    return false;
  }
  if (remoteRun) {
    remoteAsked = String(body || "").split("\n")[0];
    const r = await chrome.runtime.sendMessage({ type: "jf-remote-ask", title, body, confirm, okText }).catch(() => null);
    if (r && !r.offline) return !!r.ok;
  }
  const dlg = $("dialog");
  $("dialogTitle").textContent = title;
  $("dialogBody").textContent = body;
  $("dialogCancel").hidden = !confirm;
  $("dialogOk").textContent = okText;
  dlg.returnValue = "";
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true });
    dlg.showModal();
  });
}

/** True once the first status check has finished (no "not connected" alert before it). */
let checkedApp = false;

/** "“Your message”": the chosen site's own text (what Scrape questions writes with AI). */
const fieldNames = (s = site()) => s.write.map((f) => `“${f.label}”`).join(" & ");

/**
 * "Work at a Startup, Greenhouse, …": the sites with their own readers (not those it may not use
 * here), in the order of Job Finder's Job sites page (app.jobSites.allowed); else this extension's.
 */
const knownSites = () => {
  const no = blockedNames();
  const own = SITES.filter((s) => !s.other && !no.has(s.name)).map((s) => s.name);
  const order = (app?.jobSites?.allowed || []).map((x) => x.name);
  const rank = (n) => (order.includes(n) ? order.indexOf(n) : order.length);
  return own.sort((a, b) => rank(a) - rank(b)).join(", ") || "none allowed on this device";
};

const words = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).length;

// ---------- render ----------

/** The current site's job: the same cards for every site, with its own text fields. */
function renderSite() {
  const s = site();
  if (app) loadProfile();
  showGrabHint();
  $("applyTitle").textContent = s.other ? "Apply" : `Apply on ${s.name}`;
  // After Grab boxes: disabled on a site where they never run (Dice); their ticks are kept.
  const autoTitles = {
    autoResume: "After Grab job, Generate resume runs by itself",
    autoScrape: "After Grab job, Scrape questions runs by itself",
    autoFill: "After Grab job, once Scrape questions has answered them, Fill on page runs by itself (needs Scrape the questions)",
    autoSubmit: "Once Fill on page (after Grab job, or its button) has filled the form with no problems and Chrome’s “debugging this browser” banner is gone, its Submit button is clicked on every site. When the site confirms it, the bid is marked Applied; errors on the form stop before that",
  };
  // A site that applies with what it has (Dice: `quickApply`): Submit and mark applied still runs.
  if (s.quickApply) {
    autoTitles.autoSubmit = `After Grab job, clicks Apply Now on the ${s.name} job page, Next on each step of ${s.name}'s application (your ${s.name} profile's resume) and Submit, without generating a resume or scraping. When ${s.name} confirms it, the bid is marked Applied; a step with questions or errors stops before that`;
  }
  for (const [id, text] of Object.entries(autoTitles)) {
    const box = $(id);
    const off = !!s.noAutoRun && !(id === "autoSubmit" && s.quickApply);
    box.disabled = off;
    box.closest("label").title = off ? `Doesn't run by itself on ${s.name}: click the button when you need it` : text;
  }
  // A form of several steps is filled one step at a time; its answers are saved in the app.
  const steps = flow.answersInApp(s);
  const fillLabel = $("fill").querySelector("span");
  if (fillLabel) fillLabel.textContent = flow.fillLabel(s);
  $("answerForm").hidden = s.questions !== "page";
  $("useAiRow").hidden = !flow.readsForm(s);
  $("useAiLabel").textContent = steps ? "Use AI for questions your profile and saved answers don't cover" : "Use AI for questions your profile doesn't cover";
  $("copyRow").hidden = !s.write.length;
  renderHow(s);
  $("applyHint").textContent = "";

  // One textarea per text field of this site.
  $("fieldList").replaceChildren(
    ...s.write.map((f) => {
      const box = el("div", "field app-field");
      const head = el("div", "label-row");
      const label = Object.assign(el("label", "", f.label), { htmlFor: `f_${f.id}` });
      const count = el("span", "hint");
      count.id = `c_${f.id}`;
      const copy = Object.assign(el("button", "link copy-link", "Copy"), { type: "button", title: `Copy ${f.label}` });
      copy.addEventListener("click", () => copyText(copy, $(`f_${f.id}`).value.trim()));
      head.append(label, count, copy);
      const ta = Object.assign(el("textarea"), { id: `f_${f.id}`, rows: f.rows || 6, spellcheck: true, placeholder: `Click Scrape questions to write ${f.label} from this job and your resume…` });
      if (f.maxChars) ta.maxLength = f.maxChars;
      ta.addEventListener("input", () => {
        job().values[f.id] = ta.value;
        updateCounts();
        renderSave();
        persist();
        draftSoon();
      });
      box.append(head, ta);
      return box;
    })
  );

  const j = job();
  for (const k of ["jobTitle", "company", "jobDesc", "details", "jobUrl"]) $(k).value = j[k] || "";
  for (const f of s.write) $(`f_${f.id}`).value = j.values?.[f.id] || "";
  renderEmail();
  renderForm();
  showStatus();
  checkTab();
  render();
}

// Where an answer comes from: [chip, chip class, tooltip].
const SOURCES = {
  profile: ["Profile", "profile", "From your Applicant profile (of this device's resume: change it in Job Finder → Resumes)"],
  saved: ["Profile", "default", "From a question in the Applicant profile of this device's resume (Job Finder → Resumes)"],
  typed: ["Edited", "edited", "Your answer"],
  ai: ["AI", "ai", "Written by AI just now"],
  // The app's form answers ("steps" sites):
  default: ["Profile", "default", "From a question in the Applicant profile of this device's resume (Job Finder → Resumes)"],
  answer: ["Saved", "answer", "An answer saved earlier (by AI or by you)"],
  edited: ["Edited", "edited", "Your answer, saved"],
  consent: ["Consent", "consent", "Required agreement box: it is checked"],
  resume: ["Upload", "resume", "The resume is attached here"],
  "profile-missing": ["Missing", "profile-missing", "Not in your Applicant profile: type an answer, or add it in Settings"],
  none: ["No answer", "none", "Type or pick an answer, or fill it by hand on the page"],
};
/** "steps" sites: answers shown as text, not edited here (the profile, the agreement box, the upload). */
const READ_ONLY = new Set(["profile", "consent", "resume"]);

/** Step 3's how-to, the same steps for every site: one item per step, each [bold, text] parts. */
function howSteps(s) {
  const steps = s.questions === "steps";
  const fill = flow.fillLabel(s);
  const reads = !flow.readsForm(s)
    ? ""
    : steps
      ? "reads every field of this step and its options, and answers them from your profile and saved answers"
      : "reads the application form's questions and their options, and answers them from your profile";
  const writes = s.write.length ? `AI writes ${fieldNames(s)} from the job, your resume (the tailored one when generated) and your Applicant profile` : reads ? "AI writes only the rest" : "";
  return [
    ...(s.formHint ? [[["", s.formHint]]] : []),
    [["Scrape questions", `: ${[reads, writes].filter(Boolean).join(". ")}.`]],
    [["", "Check or change the answers, then "], [fill, steps ? " (it attaches your resume where the form asks for it), go to the next step and repeat." : ": it opens the application when needed, fills it and attaches your resume where the form asks for it."]],
    [["", `${s.applyHint} Then `], ["Applied", s.quickSave ? " to log the bid with your default resume (the tailored one only when you generated it)." : " to log the bid (with the email, when written). Until then it is kept as a draft after each step."]],
  ];
}

function renderHow(s) {
  $("howList").replaceChildren(
    ...howSteps(s).map((parts) => {
      const li = el("li");
      for (const [b, t] of parts) {
        if (b) li.append(el("b", "", b));
        li.append(t);
      }
      return li;
    })
  );
}

/** "Form fields": the application form's questions (read by Scrape questions), the same list for every site. */
function renderForm() {
  const s = site();
  const j = job();
  const form = Array.isArray(j.form) ? j.form : [];
  $("formBox").hidden = !flow.readsForm(s) || !form.length;
  // "steps" sites attach the resume on the step that has the upload (the app decides).
  $("attachRow").hidden = !(s.questions === "page" && j.resumeUpload);
  const rep = $("fillReport");
  rep.hidden = !j.report;
  // A new report starts folded; the same one keeps the fold you left it in.
  if (rep.dataset.html !== (j.report || "")) {
    rep.dataset.html = j.report || "";
    rep.open = false;
    const body = $("fillReportBody");
    body.innerHTML = j.report || "";
    const sum = body.querySelector(".sum");
    $("fillReportSum").textContent = sum?.textContent || "Fill report";
    sum?.remove();
    // Something left to do: the summary says so while folded.
    $("fillReport").classList.toggle("has-problems", !!body.querySelector(".bad"));
  }
  if (!flow.readsForm(s)) return $("formList").replaceChildren();
  $("formHint").textContent = "Edits are kept here and used by Fill. + Profile keeps an answer in your Applicant profile.";
  $("formList").replaceChildren(...form.map((q) => formRow(j, q)));
}

/** One question: its label, its options (multi), the answer box and where the answer comes from. */
function formRow(j, q) {
  const li = el("li");
  const head = el("div", "q");
  const text = el("span", "qt", q.edited || q.label);
  if (q.edited) {
    text.classList.add("edited");
    text.title = `Edited. On the form: ${q.label}`;
  }
  head.append(text);
  if (q.required) head.append(el("span", "req", " *"));
  // Edit the question / answer it again with AI (not the upload or the agreement box).
  const fixed = ["resume", "consent"].includes(j.answers?.[q.id]?.source);
  if (!fixed) {
    const tools = el("span", "qtools");
    const edit = Object.assign(el("button", "ghost qbtn", "✎"), { type: "button", title: "Edit the question (AI answers it as you write it)" });
    const again = Object.assign(el("button", "ghost qbtn", "↻ AI"), { type: "button", title: "Answer this question again with AI" });
    if (asking.has(q.id)) busy(again, true, "…");
    edit.addEventListener("click", () => editQuestion(j, q, li, head));
    again.addEventListener("click", () => onAnswerAgain(j, q, again));
    tools.append(edit, again);
    head.append(tools);
  }
  li.append(head);
  if (q.kind === "multi" && q.options?.length) li.append(el("div", "opts", q.options.slice(0, 40).join(" · ") + (q.options.length > 40 ? " …" : "")));

  const v = answerOf(j, q.id);
  // "steps" sites: the answers are the app's (saved there and used by Fill and later steps).
  const isOther = flow.answersInApp(site());
  let input;
  if (isOther && READ_ONLY.has(j.answers?.[q.id]?.source)) {
    input = el("span", "txt", v);
  } else if (q.kind === "select" && pickable(q.options).length) {
    input = el("select", "ans");
    input.append(Object.assign(el("option", "", "— no answer —"), { value: "" }), ...pickable(q.options).map((o) => Object.assign(el("option", "", o), { value: o })));
    // An answer that isn't one of the options (typed earlier) stays visible.
    if (v && !q.options.includes(v)) input.append(Object.assign(el("option", "", v), { value: v }));
  } else if (q.kind === "textarea" || v.length > 60) {
    input = Object.assign(el("textarea", "ans"), { rows: Math.min(6, Math.max(2, Math.ceil(v.length / 45))) });
  } else {
    input = Object.assign(el("input", "ans"), { type: "text" });
    input.placeholder = q.kind === "multi" && q.options?.length ? `e.g. ${q.options.slice(0, 2).join(" | ")}` : "Type an answer…";
  }
  input.value = v;

  const row = el("div", "a");
  const src = el("span", "src");
  const keep = Object.assign(el("button", "ghost keep", "+ Profile"), { type: "button", title: "Keep this answer in your Applicant profile" });
  keep.addEventListener("click", () => onRemember(j, q, keep));
  const show = () => {
    const a = j.answers?.[q.id];
    const [name, cls, title] = String(a?.value || "").trim() ? SOURCES[a.source] || SOURCES.typed : SOURCES.none;
    src.textContent = name;
    src.className = `src ${cls}`;
    src.title = title;
    li.className = String(a?.value || "").trim() ? "" : "empty";
    // Answers that aren't in the profile yet can be kept there (no AI next time).
    keep.hidden = !(String(a?.value || "").trim() && ["ai", "typed", "answer", "edited"].includes(a.source));
  };
  input.addEventListener(input.tagName === "SELECT" ? "change" : "input", () => {
    const val = input.value;
    j.answers = { ...j.answers, [q.id]: { value: val, source: val.trim() ? (isOther ? "edited" : "typed") : "" } };
    show();
    updateCounts();
    enable("fill", canFill(job()));
    persist();
    draftSoon(j);
  });
  // "steps" sites: Fill takes the answers from the app, so an edit is saved there (and used by later steps).
  if (isOther && input.tagName !== "SPAN") {
    input.addEventListener("change", () =>
      other.saveAnswer(q.label, input.value.trim()).then(() => refresh()).catch((e) => setStatus(`Answer not saved: ${e.message}`, "error"))
    );
  }
  show();
  row.append(input, src, keep);
  li.append(row);
  return li;
}

/** Questions being answered again with AI (their ↻ button stays busy across renders). */
const asking = new Set();

/**
 * Edit a question's text in place: AI answers the question as written here (the form's own
 * label is kept for Fill). Enter or "Answer" saves and answers it again; Esc cancels; an empty
 * box (or the form's text) goes back to the form's question.
 */
function editQuestion(j, q, li, head) {
  const box = Object.assign(el("textarea", "ans qedit"), { rows: Math.min(5, Math.max(2, Math.ceil((q.edited || q.label).length / 45))), value: q.edited || q.label });
  const save = (go) => {
    const v = box.value.replace(/\s+/g, " ").trim();
    if (!v || v === q.label) delete q.edited;
    else q.edited = v;
    persist();
    renderForm();
    if (go) onAnswerAgain(j, q, null);
  };
  const ok = Object.assign(el("button", "qbtn", "Answer"), { type: "button", title: "Save the question and answer it again with AI (Enter)" });
  const keep = Object.assign(el("button", "ghost qbtn", "Save"), { type: "button", title: "Save the question only" });
  const reset = Object.assign(el("button", "ghost qbtn", "Original"), { type: "button", title: `Back to the form's question: ${q.label}`, hidden: !q.edited });
  const cancel = Object.assign(el("button", "ghost qbtn", "Cancel"), { type: "button" });
  ok.addEventListener("click", () => save(true));
  keep.addEventListener("click", () => save(false));
  reset.addEventListener("click", () => ((box.value = q.label), save(false)));
  cancel.addEventListener("click", () => renderForm());
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      save(true);
    } else if (e.key === "Escape") renderForm();
  });
  const bar = el("div", "qedit-bar");
  bar.append(ok, keep, reset, cancel);
  const wrap = el("div", "qedit-wrap");
  wrap.append(box, bar);
  head.replaceWith(wrap);
  box.focus();
  box.select();
}

/** Answer one question again with AI, as edited (the "↻ AI" button). `btn`: the button to show busy. */
async function onAnswerAgain(j, q, btn) {
  const title = "Answer with AI";
  if (asking.has(q.id)) return;
  if (!app?.openaiKeySet) return showDialog(title, "Please set your OpenAI API key in Job Finder Settings.");
  if (!(await ensureOnline(title))) return;
  if (job() === j) readJobInputs();
  const s = site();
  const steps = flow.answersInApp(s);
  const question = q.edited || q.label;
  const short = question.length > 60 ? `${question.slice(0, 57)}…` : question;
  asking.add(q.id);
  if (btn) busy(btn, true, "…");
  else renderForm();
  setStatus(`Answering "${short}" with AI…`);
  try {
    const r = await api("/api/question/answer", {
      method: "POST",
      json: {
        question,
        label: q.label,
        kind: q.kind,
        type: q.type,
        required: !!q.required,
        options: q.options || [],
        multiple: !!q.multiple,
        steps,
        site: s.id,
        siteName: s.name,
        jobDesc: j.jobDesc,
        jobUrl: j.jobUrl,
        jobTitle: j.jobTitle,
        company: j.company,
        details: j.details,
      },
    });
    if (!r.value) return setStatus(`AI had no answer for "${short}". Edit the question (✎) and try again, or type the answer.`, "error");
    j.answers = { ...j.answers, [q.id]: { value: r.value, source: "ai" } };
    persist();
    draftSoon(j);
    setStatus(`Answered "${short}" with AI.${r.tokenLine ? ` ${r.tokenLine}` : ""}`, "ok");
    if (steps) refresh();
  } catch (e) {
    setStatus(`Not answered: ${e.message}`, "error");
  } finally {
    asking.delete(q.id);
    // The panel may show another site's job by now.
    if (job() === j) {
      renderForm();
      render();
    }
  }
}

/** Keep an answer in the Applicant profile (as Other's + Profile). */
async function onRemember(j, q, btn) {
  btn.disabled = true;
  try {
    const answer = answerOf(j, q.id);
    const r = await api("/api/profile/remember", { method: "POST", json: { question: q.label, answer } });
    j.answers = { ...j.answers, [q.id]: { value: answer, source: flow.answersInApp(site()) ? "default" : "saved" } };
    persist();
    renderForm();
    setStatus(r.created ? `Added "${r.question}" to your Applicant profile.` : `Added the answer to "${r.question}" in your Applicant profile.`, "ok");
    loadProfile();
  } catch (e) {
    btn.disabled = false;
    setStatus(`Not saved to the profile: ${e.message}`, "error");
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Fill on page's report (as Other's): what was filled, what could not be, required fields left empty. */
function fillReportHtml({ filled, attached, failed, emptyRequired, opened, hint, skipped = [], removed = [], unanswered = [], noValue = [], aiCount = 0, aiError = "", tokenLine = "" }) {
  const group = (title, items, cls) =>
    items.length ? `<div class="group"><div class="group-title">${esc(title)}</div><ul>${[...new Set(items)].map((x) => `<li class="${cls}">${esc(x)}</li>`).join("")}</ul></div>` : "";
  return (
    `<div class="sum">${esc(`Filled ${filled.length} field(s)${attached ? ` · attached ${attached}` : ""}${opened ? ` · ${opened}` : ""}${aiCount ? ` · ${aiCount} answered with AI` : ""}`)}</div>` +
    (aiError ? `<div class="group"><div class="bad">${esc(aiError)}</div></div>` : "") +
    group("Could not fill", failed, "bad") +
    group("Required, no answer", emptyRequired, "bad") +
    group("No answer", unanswered, "warn") +
    group("Not on the page (optional, left out)", skipped, "warn") +
    group("Removed (not in the site's list)", removed, "warn") +
    group("No value in your Applicant profile", noValue, "warn") +
    group("Filled", filled, "") +
    (tokenLine ? `<p class="hint">${esc(tokenLine)}</p>` : "") +
    `<p class="hint">${esc(hint)} Nothing was submitted.</p>`
  );
}


function updateCounts() {
  const j = job();
  const n = $("jobDesc").value.trim().length;
  $("descCount").textContent = n ? `${n.toLocaleString()} characters` : "";
  renderJobSummary(j);
  const form = j.form || [];
  const need = form.filter((q) => q.required && !answerOf(j, q.id)).length;
  $("formCount").textContent = form.length ? `${form.filter((q) => answerOf(j, q.id)).length}/${form.length} answered${need ? ` · ${need} required empty` : ""}` : "";
  for (const f of site().write) {
    const v = j.values?.[f.id] || "";
    $(`c_${f.id}`).textContent = v.trim() ? `${words(v)} words${f.maxChars ? ` · ${v.length}/${f.maxChars}` : ""}` : "";
  }
}

/** The grabbed job in one line (title · company, then host and size); the rest is under Job details. */
function renderJobSummary(j = job()) {
  const has = !!(j.jobDesc.trim() || j.jobUrl || j.jobTitle || j.company);
  $("jobSummary").hidden = !has;
  if (has) {
    $("jobSummaryTitle").textContent = [j.jobTitle || "Untitled job", j.company && `at ${j.company}`].filter(Boolean).join(" ");
    let host = "";
    try {
      host = j.jobUrl ? new URL(j.jobUrl).host.replace(/^www\./, "") : "";
    } catch {
      host = j.jobUrl;
    }
    const n = j.jobDesc.trim().length;
    $("jobSummaryMeta").textContent = [site().name, host || "No job URL", n ? `${n.toLocaleString()} characters` : "No description"].join(" · ");
  }
  const missing = [!j.jobDesc.trim() && "description", !j.jobUrl && "URL"].filter(Boolean);
  $("detailsCount").textContent = has && missing.length ? `· no ${missing.join(" or ")}` : "";
}

/** Grab job's hint: the sites it detects (the job sites Site Bidder may use here, from Job Finder). */
const showGrabHint = () => ($("grabHint").textContent = `Open the job's page, then Grab job: it detects the site (${knownSites()}). ${siteById(OTHER_ID).jobHint}`);

function render() {
  const off = !!(app?.device && app.device.enabled === false);
  showGrabHint();
  // Connected: nothing shows. Not connected: the alert.
  $("appStatus").hidden = !checkedApp || !!app;
  $("offBanner").hidden = !off;
  if (off) $("offBanner").textContent = `Site Bidder is turned off for this device (${app.device.name}) in Job Finder. Turn it on there under Devices.`;
  $("deviceLabel").textContent = app?.device ? `· ${app.device.name}` : "";

  const j = job();
  $("jobCard").classList.toggle("done", !!j.jobDesc.trim());
  $("resumeCard").classList.toggle("done", tailoredHere(j));
  $("applyCard").classList.toggle("done", !!j.filledAt || hasText(j) || hasAnswers(j));
  $("writtenBadge").hidden = !j.writtenAt;
  if (j.writtenAt) $("writtenBadge").textContent = new Date(j.writtenAt).toLocaleTimeString();
  const dups = j.duplicates || [];
  const working = j.working || [];
  $("dupBox").hidden = !dups.length && !working.length;
  $("dupBox").textContent = [
    dups.length && `You bid on this job before: ${dups.map(dupLine).join("  |  ")}`,
    working.length && `Also being bid from: ${working.map(workLine).join(", ")}`,
  ].filter(Boolean).join(" — ");
  enable("fill", canFill(j));
  // As Other's Fill this step: shows once Scrape questions has something to fill.
  $("fill").hidden = !((j.form || []).length || hasText(j));
  enable("answerForm", (j.form || []).length);
  renderSavedAnswers();
  updateCounts();
  renderSave();
  renderResume();
  // Job match: checked on Grab job (else the generated resume's).
  renderMatch(j.match || j.matchError ? j : tailoredHere(j) ? app.result : null);
  renderLinks();
  renderCode(j);
  pushBidder();
}

/** "steps" sites: the steps scraped so far and the answers saved in the app (Fill uses them). */
function renderSavedAnswers() {
  // Other's job is the app's; another site's once the app's job is this one (Scrape makes it so).
  const s = site();
  const on = flow.answersInApp(s) && (!!s.other || (!!job().jobUrl && sameJobUrl(app?.jobUrl, job().jobUrl)));
  const steps = on ? app?.steps || 0 : 0;
  $("stepBadge").hidden = !steps;
  $("stepBadge").textContent = `${steps} step${steps === 1 ? "" : "s"} scraped`;
  const answers = on ? app?.answers || "" : "";
  $("answersBox").hidden = !answers;
  $("answersCount").textContent = String((answers.match(/^Q\d+:/gm) || []).length || "");
  if (document.activeElement !== $("answers") && $("answers").value !== answers) $("answers").value = answers;
}

let answersTimer = null;
/** A dropdown's options without its "Select One" line (a list read before it loaded has only that). */
const pickable = (options) => (options || []).filter((o) => !/^\s*(select( one| an option)?|choose( one| an option)?|please (select|choose)( one)?|--.*|-+)\s*\.*$/i.test(String(o)));
/** Saved answers edited in the panel (Other): saved in the app after a short pause. */
function saveAnswersSoon() {
  clearTimeout(answersTimer);
  $("answersSaved").textContent = "Saving…";
  answersTimer = setTimeout(async () => {
    try {
      await api("/api/answers", { method: "POST", json: { answers: $("answers").value } });
      $("answersSaved").textContent = "Saved";
    } catch (e) {
      $("answersSaved").textContent = "";
      setStatus(`Answers not saved: ${e.message}`, "error");
    }
  }, 600);
}

// ---------- applicant profile (shown read-only; edited in the app) ----------

/** Your Applicant profile's email (the Email card's default sender). */
let profileEmail = "";
/** Your Applicant profile's name and phone: { firstName, lastName, phone } (ADP's sign-in). */
let profileContact = {};

async function loadProfile() {
  try {
    const { items } = await api("/api/profile");
    // The Email card's sender defaults to your profile's email.
    profileEmail = items.find((x) => x.key === "email" || /^e-?mail$/i.test(x.label || ""))?.values?.[0] || "";
    const value = (key) => String(items.find((x) => x.key === key)?.values?.[0] || "").trim();
    profileContact = { firstName: value("firstName"), lastName: value("lastName"), phone: value("phone") };
    renderEmail();
    $("profileCount").textContent = String(items.length || "");
    $("profileList").replaceChildren(
      ...items.flatMap((x) => {
        const dd = el("dd");
        dd.append(...x.values.map((v) => Object.assign(el("span", x.fromResume ? "v resume" : "v", v), { title: x.fromResume ? "From your resume" : v })));
        return [el("dt", "", x.label), dd];
      })
    );
    if (!items.length) $("profileList").replaceChildren(el("dd", "hint", "Nothing set yet. Open the app to add your answers."));
  } catch {
    /* the status line already says when the app can't be reached */
  }
}

/**
 * Step 3's bid bar: the draft Job Finder keeps of this bid (after each step), and Applied, which
 * makes it the bid once you submitted the application on the site.
 */
function renderSave() {
  const j = job();
  const show = (text, kind, { save = false, remove = false } = {}) => {
    $("saveText").textContent = text;
    $("saveIcon").className = `dot ${kind}`;
    $("saveBid").hidden = !save;
    $("removeBid").hidden = !remove;
    $("removeBid").textContent = isLogged(j) ? "Remove" : "Delete draft";
    $("removeBid").title = isLogged(j) ? "Delete this bid from Job Finder" : "Delete this draft from Job Finder and clear the job";
  };
  const logged = isLogged(j);
  $("bidBar").classList.toggle("done", logged);
  if (logged) return show(`Applied: bid #${j.bidId}${j.tailoredSaved ? " with the tailored resume" : ""}. See it on Job Finder's Bids page.`, "ok", { remove: true });
  if (!app) return show("Connect to Job Finder: it keeps this bid as a draft after each step.", "warn");
  if (!j.jobUrl) return show("Grab the job: each step is then kept as a draft of this bid in Job Finder, and Applied logs the bid.", "warn");
  const s = site();
  const sent = Object.keys(j.sent || {}).length;
  const answered = (j.form || []).filter((q) => answerOf(j, q.id)).length;
  const what = [
    tailoredHere(j) || j.draftTailored ? "tailored resume" : "your resume",
    hasText(j) && "the text",
    sent ? `${sent} answer${sent === 1 ? "" : "s"} filled` : answered ? `${answered} answer${answered === 1 ? "" : "s"}` : "",
    hasEmail(j) && "the email",
  ].filter(Boolean).join(", ");
  const at = j.draftAt ? ` at ${new Date(j.draftAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  const kept = j.draftError
    ? `Draft not kept: ${j.draftError}`
    : j.draftId
      ? `Draft #${j.draftId} kept${at} (${what}).`
      : `Not kept as a draft yet (${what}).`;
  const where = s.other ? "the site" : s.name;
  // Applied with the site's own resume (Dice): Applied right after Grab, with your default resume.
  const ask = s.quickSave
    ? `Applied on ${where}? Click Applied.`
    : !hasText(j) && !j.filledAt && !tailoredHere(j) && !hasEmail(j)
      ? `After Fill, submit the application on ${where}, then click Applied.`
      : `Submitted the application on ${where}? Click Applied.`;
  show(`${kept} ${ask}`, j.draftError ? "bad" : j.draftId ? "ok" : "warn", { save: true, remove: !!j.draftId });
}

/** Step 2: the tailored resume of this job (generated in the app, like Resume Tailor's). */
function renderResume() {
  const j = job();
  const box = $("resumeInfo");
  // The resume this device uses (Job Finder → Devices), and the email account it applies with.
  const using = app?.resume;
  $("resumeUsing").hidden = !app;
  $("resumeUsing").textContent = using
    ? `Using resume: ${using.name} · ${using.emailProvider === "outlook" ? "Outlook" : "Gmail"}${using.email ? ` (${using.email})` : ""}`
    : "No resume for Site Bidder on this device: choose it in Job Finder → Devices.";
  const label = $("genResume").querySelector("span");
  if (label) label.textContent = tailoredHere(j) ? "Generate again" : "Generate resume";
  enable("genResume", !app?.generating && !!j.jobDesc);
  const r = tailoredHere(j) ? app.result : null;
  $("resultBox").hidden = !r;
  if (r) {
    // As Resume Tailor's result: red when something failed, amber until saved, green once saved.
    $("resultIcon").className = `dot ${r.statusError ? "bad" : r.saved ? "ok" : "warn"}`;
    $("resultText").textContent = r.status || "Generated.";
    const res = r.resume || {};
    const chips = [];
    if (res.name || res.jobTitle) chips.push([[res.name, res.jobTitle && `for ${res.jobTitle}`, res.company && `@ ${res.company}`].filter(Boolean).join(" "), res.headline || "", false]);
    if (r.bidId) chips.push([`Bid #${r.bidId}`, "Saved in Job Finder (Bids page)", true]);
    else if (j.draftId && j.draftTailored) chips.push([`In draft #${j.draftId}`, "Kept with the bid's draft in Job Finder (Grab job goes on from it without generating again); Applied logs the bid with it", true]);
    else chips.push(["Not in the draft yet", "Kept in the bid's draft after this step; Applied logs the bid with it", false]);
    if (r.generatedAt) chips.push([new Date(r.generatedAt).toLocaleTimeString(), "Generated at", false]);
    $("resultChips").replaceChildren(...chips.map(([t, title, ok]) => Object.assign(el("span", `chip ${ok ? "ok" : ""}`, t), { title })));
  }
  if (r) box.textContent = "Scrape questions answers from this resume, Fill uploads it, the draft keeps it and Applied logs the bid with it.";
  else if (app?.generating) box.textContent = "Job Finder is generating a resume…";
  else box.textContent = "Checks your earlier bids for this job, and writes a tailored resume (Grab job already scored the job against your resume and Applicant profile). Without it, your own resume is used.";
}

/**
 * Save a resume file from the app ({ name, type, base64 }) to the Downloads folder, to upload it
 * by hand where Fill can't attach it. `path`/`json`: the app request that returns it.
 */
async function downloadResume(btn, path, json) {
  busy(btn, true, "Downloading…");
  try {
    const file = await api(path, json ? { method: "POST", json } : {});
    const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: file.type || "application/octet-stream" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: file.name || "resume.docx" });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setStatus(`Saved ${file.name}${file.tailored ? " (tailored resume)" : " (your resume: none generated for this job)"} to your Downloads folder. On the form, click its upload button and pick it there.`, "ok");
  } catch (e) {
    setStatus(`Download failed: ${e.message}`, "error");
  } finally {
    busy(btn, false);
  }
}

/** Drop the generated resume (and the bid saved with it): your own resume is used again. */
async function onRemoveGenerated() {
  if (!(await ensureOnline("Remove"))) return;
  const j = job();
  const r = app.result;
  if (!r || !tailoredHere(j)) return;
  const msg = r.bidId
    ? `Delete bid #${r.bidId} from Job Finder?\n\nEverything of this job is removed: the bid, the generated resume, the job, the text and the answers.`
    : "Remove the generated resume? The job and its answers are kept; your own resume is used again.";
  if (!(await showDialog("Remove generated", msg, { confirm: true, okText: "Remove" }))) return;
  const btn = $("removeGenerated");
  busy(btn, true, "Removing…");
  try {
    const x = await api("/api/bids/remove", { method: "POST", json: {} });
    if (x.removedBid) {
      // A saved bid deleted: the whole job goes (as Delete in step 3), and this job's own bid too.
      if (j.bidId && j.bidId !== x.bidId) await api("/api/site/remove", { method: "POST", json: { bidId: j.bidId, siteName: site().name, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company } });
      resetJob();
      setStatus(`Removed bid #${x.bidId}${j.bidId && j.bidId !== x.bidId ? ` and bid #${j.bidId}` : ""}, the generated resume and the job.`, "ok");
    } else {
      j.resumeChanged = true;
      setStatus("Removed the generated resume. Your own resume is used.", "ok");
    }
  } catch (e) {
    setStatus(`Remove failed: ${e.message}`, "error");
  } finally {
    busy(btn, false);
    persist();
    await refresh();
  }
}

/** The job match (as Resume Tailor shows it): score, summary, ✔/✖ points. `r`: { match, matchError }. */
function renderMatch(r) {
  const m = r?.match;
  $("matchBox").hidden = !m && !r?.matchError;
  if (m) {
    const score = $("matchScore");
    score.textContent = String(m.score);
    score.className = `score-badge ${m.score >= 75 ? "ok" : m.score >= 50 ? "warn" : "bad"}`;
    score.title = "Job match score (0-100)";
    $("matchSummary").textContent = m.summary || "";
    const items = [
      [m.is_remote, (m.is_remote ? "Remote. " : "Not remote. ") + (m.remote_note || "")],
      [m.skill_match_pct >= 80, `Skills ${m.skill_match_pct ?? "?"}%` + (m.missing_skills?.length ? ` — missing: ${m.missing_skills.join(", ")}` : "")],
      ...(m.requirement_conflicts?.length ? m.requirement_conflicts.map((c) => [false, c]) : [[true, "No conflicts with your Applicant profile."]]),
      [!m.daily_meeting, m.daily_meeting ? `Daily meetings${m.daily_meeting_note ? `: ${m.daily_meeting_note}` : ""}` : "No daily meetings mentioned."],
    ];
    $("matchList").replaceChildren(...items.map(([ok, t]) => el("li", ok ? "ok" : "bad", String(t).trim())));
  } else if (r?.matchError) {
    $("matchScore").textContent = "?";
    $("matchScore").className = "score-badge bad";
    $("matchSummary").textContent = `Job match failed: ${r.matchError}`;
    $("matchList").replaceChildren();
  }
}

/**
 * Offer to switch to another site's job: the active tab is that site's job page, or a page of the
 * site of the job kept under Other.
 */
async function checkTab() {
  const hint = $("tabHint");
  let url = "";
  try {
    const [tab] = await chrome.tabs.query({ active: true, ...inMyWindow() });
    url = tab?.url || "";
  } catch {
    /* no tab access */
  }
  const kept = state.jobs[OTHER_ID]?.jobUrl;
  const other = siteForUrl(url) || (kept && /^https?:/i.test(url) && rootHost(url) === rootHost(kept) ? siteById(OTHER_ID) : null);
  clearTimeout(hintTimer);
  hint.className = "tab-hint";
  const no = /^https?:/i.test(url) ? blockedSite(url) : null;
  if (no) {
    hint.className = "tab-hint bad";
    hint.replaceChildren(blockedText(no));
    hint.hidden = false;
    return;
  }
  // The current site's job on its form of another site (External Greenhouse's job on Greenhouse).
  hint.hidden = !other || other.id === state.site || !!site().formMatch?.(url);
  if (hint.hidden) return;
  hint.replaceChildren(other.other ? "You have a job of this tab's site. " : `This tab is a ${other.name} job. `);
  const b = Object.assign(el("button", "link", `Switch to ${other.name}`), { type: "button" });
  b.addEventListener("click", () => switchSite(other.id));
  hint.append(b);
}

/**
 * The site of a URL: its job page, else any page on the site's domain (e.g. a job list), else
 * Other (any other page: Resume Tailor).
 */
function siteOfTab(url) {
  const bySite = siteForUrl(url);
  if (bySite) return { site: bySite, jobPage: true };
  const other = { site: siteById(OTHER_ID), jobPage: false, other: true };
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return other;
  }
  const domain = (h) => h.split(".").slice(-2).join(".");
  const s = SITES.find((x) => x.home && domain(new URL(x.home).hostname) === domain(host));
  return s ? { site: s, jobPage: false } : other;
}

let hintTimer = null;
/** A short message in the tab hint line, then back to the usual tab check. */
function flashHint(text, kind = "") {
  if (remoteRun) remoteNote = { text: String(text), kind: kind === "bad" ? "error" : kind };
  const hint = $("tabHint");
  clearTimeout(hintTimer);
  hint.replaceChildren(text);
  hint.className = `tab-hint ${kind}`;
  hint.hidden = false;
  hintTimer = setTimeout(() => {
    hint.className = "tab-hint";
    checkTab();
  }, 5000);
}

/** Site Bidder control's Detect site: switch to the job site of the current tab, without grabbing. */
async function onDetect() {
  // Reading the tab's address needs page access (asked once; this click allows the prompt).
  if (!(await chrome.permissions.contains({ origins: ["<all_urls>"] })) && !(await pageAccess())) return;
  let url = "";
  try {
    url = (await activeTab()).url || "";
  } catch {
    /* no tab */
  }
  const found = siteOfTab(url);
  const was = state.site;
  switchSite(found.site.id);
  const picked = was === found.site.id ? `Already on ${found.site.name}.` : `Picked ${found.site.name}.`;
  let text;
  if (found.other) {
    text = `${picked} This tab is not on ${knownSites()}: use Other (Grab job, Generate resume, then Scrape questions on each step of the form).`;
  } else text = found.jobPage ? `${picked} This tab is a ${found.site.name} job: Grab job.` : `${picked} Open one of its job pages, then Grab job.`;
  flashHint(text, "ok");
  return { text, site: found.site.name, jobPage: !!found.jobPage, other: !!found.other };
}

// ---------- state (per site, survives closing the panel and Chrome) ----------

let persistTimer = null;
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => chrome.storage.local.set({ siteBidder: state }), 250);
}

async function restore() {
  const { siteBidder: s } = await chrome.storage.local.get("siteBidder");
  if (s && typeof s === "object") {
    state = { site: siteById(s.site).id, jobs: s.jobs && typeof s.jobs === "object" ? s.jobs : {}, link: s.link?.id ? s.link : null, linkSite: String(s.linkSite || "") };
    for (const k of Object.keys(state.jobs)) state.jobs[k] = { ...emptyJob(), ...state.jobs[k] };
  }
}

function switchSite(id) {
  state.site = siteById(id).id;
  persist();
  renderSite();
}

/** The job as shown (inputs may have been edited). */
function readJobInputs() {
  const j = job();
  for (const k of ["jobTitle", "company", "jobDesc", "details", "jobUrl"]) j[k] = $(k).value.trim();
  return j;
}

// ---------- app connection ----------

/** At the top: the resume Site Bidder works for on this device (Job Finder → Devices). */
function showResumeBar(r) {
  const bar = $("resumeBar");
  bar.textContent = r
    ? `Resume: ${r.name}${r.email ? ` · ${r.email}` : ""}`
    : "No resume for Site Bidder on this device: choose it in Job Finder → Devices.";
  bar.className = `resume-bar ${r ? "" : "warn"}`;
  bar.hidden = false;
}

/** Reload the app status. Returns the error message if the app is unreachable. */
async function refresh({ timeout = 0 } = {}) {
  try {
    const prev = app?.resume;
    app = await api("/api/status", { timeout });
    checkedApp = true;
    // Another resume (or its email account) for this device in Job Finder: its profile and sender too.
    const r = app.resume;
    if (prev && (prev.id !== r?.id || prev.email !== r?.email || prev.emailProvider !== r?.emailProvider)) loadProfile();
    showResumeBar(r);
    render();
    refreshLinks();
    return null;
  } catch (e) {
    app = null;
    checkedApp = true;
    $("resumeBar").hidden = true; // not connected: the banner says so
    render();
    $("connection").open = true;
    return e.message;
  }
}

/** Make sure the app is reachable before an action; shows a dialog if not. */
async function ensureOnline(title) {
  const error = await refresh();
  if (error) {
    setStatus(error, "error");
    await showDialog(title, error);
    return false;
  }
  if (app.device && app.device.enabled === false) {
    await showDialog(title, $("offBanner").textContent);
    return false;
  }
  return true;
}

/** History row in Job Finder; never fails the action. */
const logAction = (path, j, details) =>
  api(path, { method: "POST", json: { siteName: site().name, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, details } }).catch(() => {});

// ---------- 1. grab ----------

/** Read/write access to pages. Call first in a click handler (needs the user gesture). */
async function pageAccess() {
  try {
    // Already given: no prompt (also needed for Job Finder's actions, which have no click here).
    if (await chrome.permissions.contains({ origins: ["<all_urls>"] })) return true;
    if (remoteRun) {
      setStatus("Site Bidder may not read pages on this computer yet: click Grab job here once and choose Allow.", "error");
      return false;
    }
    if (await chrome.permissions.request({ origins: ["<all_urls>"] })) return true;
    setStatus("Permission to read the page was not granted.", "error");
  } catch (e) {
    setStatus(e.message, "error");
  }
  return false;
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, ...inMyWindow() });
  if (!tab?.id) throw new Error("No active tab found.");
  return tab;
}

/** The registrable part of a URL's host ("www.linkedin.com" → "linkedin.com"); "" when none. */
function rootHost(url) {
  try {
    return new URL(url).hostname.split(".").slice(-2).join(".").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * A step-by-step site's job applied for on another site (a LinkedIn job whose Apply opens the
 * company's site): its form is read and filled the generic way (as Other's), on the whole page
 * (no Easy Apply dialog to open or look in). The job stays the site's.
 */
const offSite = (s) => ({ ...s, formRoot: null, mainFrame: false, openForm: null, sections: null, applyHint: siteById(OTHER_ID).applyHint });

/**
 * Grab job: the tab's job site (Other when it has none). On a known site's domain but not on one
 * of its job pages, asks before reading the page as Other. Null: nothing to grab (says why).
 */
async function grabSite(tab) {
  // A tab still opening its page (a job link opened in a new tab: ADP's job list) has no url yet,
  // only its pendingUrl: wait for it (up to ~10 s) instead of calling it "not a job page".
  for (let i = 0; i < 20 && !/^(https?|file):/i.test(tab.url || "") && (/^(https?|file):/i.test(tab.pendingUrl || "") || tab.status === "loading"); i++) {
    await new Promise((r) => setTimeout(r, 500));
    const now = await chrome.tabs.get(tab.id).catch(() => null);
    if (!now) break;
    Object.assign(tab, { url: now.url, pendingUrl: now.pendingUrl, status: now.status, title: now.title });
  }
  if (!/^(https?|file):/i.test(tab.url || "")) {
    setStatus("This tab is not a job page. Open the job's page, then Grab job.", "error");
    return null;
  }
  const no = blockedSite(tab.url);
  if (no) {
    setStatus(`Not grabbed: ${blockedText(no)}`, "error");
    return null;
  }
  const { site: s, jobPage, other } = siteOfTab(tab.url);
  if (jobPage || other) return s;
  const anyway = await showDialog("Grab job", `This tab is not a ${s.name} job page.\n\n${s.jobHint}\n\nGrab this page anyway, as any other job page?`, { confirm: true, okText: "Grab anyway" });
  return anyway ? siteById(OTHER_ID) : null;
}

/**
 * Scrape / Fill: the active tab, if it is a job page of the job's site (else offers to switch site /
 * explains). A step-by-step site's job may be applied for on another site: the tab is returned with
 * `offSite: true` when it is not on the site nor on a known site.
 */
async function siteTab(title) {
  const tab = await activeTab();
  const s = site();
  // Other: any page (the tab hint offers to switch when it is a known site's job).
  // A site's form of another site (External Greenhouse: the job's Greenhouse form) is its job page too.
  if (s.other || s.match(tab.url) || s.formMatch?.(tab.url)) return tab;
  const other = siteForUrl(tab.url);
  if (!other && s.questions === "steps" && /^https?:/i.test(tab.url || "") && rootHost(tab.url) !== rootHost(s.home)) {
    return Object.assign(tab, { offSite: true });
  }
  if (other) {
    if (await showDialog(title, `This tab is a ${other.name} job, but the panel is on your ${s.name} job.`, { confirm: true, okText: `Switch to ${other.name}` })) {
      switchSite(other.id);
      return tab;
    }
    return null;
  }
  const elsewhere = s.questions === "steps" ? `\n\nApplying on the company's site? Open its application form on this tab, then ${title} again.` : "";
  await showDialog(title, `This tab is not a ${s.name} job page.\n\n${s.jobHint}${elsewhere}\n\nApplying for this tab's job? Grab job first.`);
  return null;
}

/** "After Grab": Generate resume and/or Scrape questions run by themselves after Grab job. */
/**
 * The lowest job match score (0-100) at which the After Grab steps and Auto-bid go on, or null
 * (they always do): Job Finder's "Minimum match to bid" (Job match conditions), which the grabbed
 * job's match carries as min_score.
 */
function autoMinScore() {
  const min = job()?.match?.min_score;
  return typeof min === "number" ? Math.min(100, Math.max(0, min)) : null;
}
/** Whether the grabbed job's match lets the boxes run (no minimum set, or the score reaches it). */
function scoreAllows() {
  const min = autoMinScore();
  if (min == null) return true;
  const score = job()?.match?.score;
  return typeof score === "number" && score >= min;
}
// Auto-bid (Project links) runs every step, as if all four boxes were ticked; the score still counts.
const autoResume = () => !site().noAutoRun && (pilot.on || $("autoResume").checked) && scoreAllows();
const autoScrape = () => !site().noAutoRun && (pilot.on || $("autoScrape").checked) && scoreAllows();
// Fill runs only after Scrape questions ran (and got the answers) in the same After Grab.
const autoFill = () => autoScrape() && (pilot.on || $("autoFill").checked);
// Submit runs only after a Fill with no problems in the same After Grab.
const autoSubmit = () => autoFill() && (pilot.on || $("autoSubmit").checked);
// A site that applies with what it has (Dice): Submit and mark applied alone, no Scrape or Fill.
const autoQuickApply = () => !!site().quickApply && (pilot.on || $("autoSubmit").checked) && scoreAllows();

/** " Generate resume / Scrape questions did not run: …" when the score kept the ticked boxes from running. */
function scoreSkipNote() {
  const s = site();
  const ticked = s.noAutoRun
    ? !!s.quickApply && (pilot.on || $("autoSubmit").checked)
    : pilot.on || $("autoResume").checked || $("autoScrape").checked || $("autoFill").checked || $("autoSubmit").checked;
  if (scoreAllows() || !ticked) return "";
  const score = job()?.match?.score;
  return typeof score === "number"
    ? ` Match ${score} is below ${autoMinScore()}: the After Grab steps did not run.`
    : " No match score: the After Grab steps did not run.";
}

/**
 * Grab job, then the After Grab steps. Returns how far it got (read by Auto-bid):
 * { grabbed, applied, bidId }.
 */
async function onGrab() {
  doing = "grab";
  const grabbed = await grabJob();
  if (!grabbed) return { grabbed: false };
  if (pilotStop()) return { grabbed: true };
  // Auto-bid on LinkedIn: the company is reached by email, else through its website's contact form.
  if (pilot.on && site().outreach) return { grabbed: true, ...(await outreachBid()) };
  // Applied with the site's own resume (Dice): no resume is generated after Grab, and Applied is
  // there now; Scrape questions (it opens the site's Apply) runs when After Grab says so.
  if (site().quickSave) {
    // Submit and mark applied (Dice): Apply Now, Next, Submit on the site, then Applied.
    if (autoQuickApply()) return { grabbed: true, ...(await quickApplyThenSave()) };
    return { grabbed: true, ...(autoScrape() ? await scrapeThenFill({ auto: true }) : {}) };
  }
  // As clicking Generate resume, then Scrape questions (it stops when you decline a dialog). A job
  // taken from its draft has its tailored resume already: it is not generated again (Scrape keeps
  // the draft's answers and asks AI only for the empty ones).
  let p = null;
  if (autoResume() && !tailoredHere(job())) {
    p = await act.resume({ auto: true });
    if (p?.declined || pilotStop()) return { grabbed: true };
  }
  if (!autoScrape()) return { grabbed: true };
  return { grabbed: true, ...(await scrapeThenFill({ auto: true, after: p?.used === "tailored" ? resumeLine(p) : "" })) };
}

/**
 * After Grab: Scrape questions, then Fill on page when ticked and the scrape got its results, then
 * Submit when ticked and Fill had no problems, then Applied when the site confirmed the submit.
 * Returns { applied, bidId } ({} when it stopped before Applied: the job stays a draft).
 */
async function scrapeThenFill(opts) {
  const r = await act.scrape(opts);
  if (!r?.ok || !autoFill() || pilotStop()) return {};
  const f = await act.fill();
  // Auto-bid stopped: never submit after Stop.
  if (!f?.ok || !autoSubmit() || pilotStop()) return {};
  // Saved only when the site confirmed the application; else it stops for you to check.
  const sub = await act.submit(f);
  if (!sub?.ok) return {};
  const saved = await act.save();
  return saved?.ok ? { applied: true, bidId: saved.bidId } : {};
}

// ---------- Auto-bid on a site with `outreach` (LinkedIn): reach the company ----------

/**
 * Auto-bid on a LinkedIn job (after Grab job): instead of applying on LinkedIn, the company is
 * reached directly.
 *   - The job description has an email address: Generate resume, Generate email, Send with Mail
 *     Box to that address, then Applied.
 *   - It has none: the company's LinkedIn page gives its website, the website its contact page.
 *     Found: Generate resume, Scrape questions and Fill there (the message box gets an email written
 *     for the job), Submit, then Applied. No website or no contact form: the link is skipped.
 * The resume is generated only once there is someone to send it to. Job Finder's Minimum match to bid
 * counts. Returns { applied, bidId, via } | { skipped, why } | {} (stopped short: the job
 * stays a draft, its tabs open).
 */
async function outreachBid() {
  const s = site();
  const j = job();
  if (!scoreAllows()) {
    const score = j.match?.score;
    setStatus(`${typeof score === "number" ? `Match ${score} is below ${autoMinScore()}` : "No match score"}: the company was not contacted.`, "error");
    return {};
  }
  const e = (j.email ||= emptyEmail());
  // A job taken from its draft has the addresses of its first Grab.
  const found = e.found?.length ? e.found : emailsIn([j.jobDesc, j.details].filter(Boolean).join("\n"));
  const to = String(e.to || "").trim() || found[0] || "";
  const jobTab = await activeTab().catch(() => null);
  return to ? emailBid(j, to) : contactBid(s, j, jobTab);
}

/** Outreach: the tailored resume (unless the job has it already). False: declined or stopped. */
async function outreachResume(j) {
  if (tailoredHere(j)) return true;
  const p = await act.resume({ auto: true });
  // Not generated (no OpenAI key…): the email goes with your resume.
  return !!p && !p.declined && !pilotStop();
}

/** Outreach by email: resume, subject and email, sent with Mail Box, then Applied. */
async function emailBid(j, to) {
  if (!String(j.email.to || "").trim()) {
    j.email.to = to;
    persist();
    renderEmail();
  }
  setStatus(`Email address in the job: ${to}. Generating the resume…`);
  if (!(await outreachResume(j))) return {};
  setStatus(`Writing the subject and the email to ${to}…`);
  const g = await act.email({ auto: true });
  if (!g?.ok || pilotStop()) return {};
  const m = await act.sendMail({ auto: true });
  if (!m?.ok) return {};
  // Sent: it is logged even after Stop.
  j.outreach = `Emailed ${to}`;
  const saved = await act.save();
  return saved?.ok ? { applied: true, bidId: saved.bidId, via: `emailed ${to}` } : {};
}

/**
 * Outreach through the company's website: its LinkedIn page's Website, then the contact page (in a
 * new tab, left open when the form could not be sent), then resume, Scrape, message, Fill, Submit.
 */
async function contactBid(s, j, jobTab) {
  doing = "contact";
  const lead = "No email in the job description:";
  const page = outreach.companyPageOf(j);
  if (!page) return skipOutreach(j, null, `${lead} no company LinkedIn page on the job either.`);
  setStatus(`${lead} opening the company's LinkedIn page for its website…`);
  // LinkedIn's sign-in wall: opened again a few seconds later (3 times). The website opens in its own
  // tab and the company's LinkedIn tab closes.
  const c = await outreach.findCompanyContact(page, { stop: () => pilot.stopping, openerTabId: jobTab?.id ?? null, onProgress: (t) => setStatus(`${lead} ${t}`) });
  if (pilotStop()) {
    if (c.ok) Object.assign(j, { contactTabId: c.tabId, contactUrl: c.url });
    return {};
  }
  // Still the sign-in wall: not the company's fault, so not skipped (the job stays a draft, the link in the list).
  if (c.blocked) {
    setStatus(`${lead} ${c.error} Not contacted: try this job again later.`, "error");
    return {};
  }
  if (!c.ok) return skipOutreach(j, null, `${lead} ${c.error}`);
  const tab = { id: c.tabId };
  // Closed with the job's tab once Applied (onSave).
  Object.assign(j, { contactTabId: c.tabId, contactUrl: c.url });
  j.outreach = `Contact form ${c.url}`;
  persist();
  setStatus(`Contact form found on ${c.url}. Generating the resume…`);
  if (!(await outreachResume(j))) return {};
  setStatus(`Contact form on ${c.url}: writing the message…`);
  const msg = await outreachMessage(s, j);
  if (pilotStop()) return {};
  // Scrape and Fill work on the active tab.
  await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
  // Scrape: goes on when it read the form's fields, even if AI missed one (its status says which).
  await act.scrape({ auto: true, after: `Contact form on ${c.url}:` });
  if (!job().fields?.length || pilotStop()) return {};
  await putMessage(job(), msg);
  // Fill, then Submit once something is in the form: a contact form's optional box not filled is no
  // reason to stop; the site checks the form itself, and only its confirmation counts (Applied).
  const f = await act.fill();
  if (pilotStop()) return {};
  if (!f?.tabId || !f.filled) {
    if (f?.tabId) setStatus(`Contact form on ${c.url}: nothing could be filled in, so it was not sent. Fill it yourself, send it, then click Applied.`, "error");
    return {};
  }
  // Its "I agree to the privacy policy / terms" boxes: ticked, required or not (many contact forms
  // don't mark them required but won't send, or keep Send disabled, until they are).
  const agreed = await outreach.agreeInForm(f.tabId).catch(() => []);
  if (pilotStop()) return {};
  const agreedText = agreed.length ? `, ticked ${agreed.map((t) => `“${t.slice(0, 60)}”`).join(", ")}` : "";
  setStatus(`Contact form on ${c.url}: filled ${f.filled} field(s)${f.emptyRequired ? ` (${f.emptyRequired} required left empty)` : ""}${agreedText}. Clicking its Submit / Send button…`);
  const sub = await act.submit(f);
  if (!sub?.ok) return {};
  // Sent and confirmed by the site: Applied (it closes the job's tab and the contact page's).
  const saved = await act.save();
  if (!saved?.ok) return {};
  return { applied: true, bidId: saved.bidId, via: `contact form ${c.url}` };
}

/**
 * The message for a contact form: an email to the company written for the job (as Generate email:
 * the job, the tailored resume, your profile). Not put on the Email card (it has no address to go
 * to). Returns { subject, body }, or null (no OpenAI key, or it failed: AI answers the box at Scrape).
 */
async function outreachMessage(s, j) {
  if (!app?.openaiKeySet) return null;
  try {
    const r = await api("/api/site/email", {
      method: "POST",
      json: { site: s.id, siteName: s.name, jobDesc: j.jobDesc, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, details: j.details, from: profileEmail, to: "" },
    });
    return String(r.body || "").trim() ? { subject: String(r.subject || "").trim(), body: String(r.body).trim() } : null;
  } catch (e) {
    console.warn("Contact message not written:", e.message);
    return null;
  }
}

/**
 * The contact form's message box (every textarea, or a text box called Message / Comments) gets the
 * message, its Subject box the subject: saved as this job's answers in Job Finder, so Fill uses them.
 * Returns how many boxes got them.
 */
async function putMessage(j, msg) {
  if (!msg) return 0;
  let n = 0;
  for (const q of j.form || []) {
    const label = String(q.label || "").trim();
    const value =
      q.kind === "text" && /\bsubject\b/i.test(label) ? msg.subject
      : q.kind === "textarea" || (q.kind === "text" && /^(your )?(message|comments?|inquiry|enquiry)\b/i.test(label)) ? msg.body
      : "";
    if (!value || !label) continue;
    try {
      await other.saveAnswer(label, value);
    } catch (e) {
      console.warn("Message answer not saved:", e.message);
      continue;
    }
    j.answers = { ...(j.answers || {}), [q.id]: { value, source: "edited" } };
    n++;
  }
  if (n) {
    persist();
    renderForm();
  }
  return n;
}

/**
 * Outreach found no one to contact: the project is skipped. Its tab (`tabId`) closes, the project
 * link is marked skipped in Job Finder (not opened again) and the job's draft is deleted.
 */
async function skipOutreach(j, tabId, why) {
  if (tabId != null) chrome.tabs.remove(tabId).catch(() => {});
  if (j.linkId) await api("/api/links/status", { method: "POST", json: { id: j.linkId, status: "skipped" } }).catch((e) => console.warn("Link not marked skipped:", e.message));
  if (j.draftId) {
    await api("/api/site/remove", { method: "POST", json: { bidId: j.draftId, siteName: site().name, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company } }).catch((e) =>
      console.warn("Draft not deleted:", e.message)
    );
  }
  resetJob();
  await clearAppJob();
  setStatus(`Skipped: ${why}`, "error");
  return { skipped: true, why };
}

/**
 * After Grab on a site that applies with what it has (Dice): its quick apply (Apply Now, Next,
 * Submit), then Applied once the site confirmed it. Returns { applied, bidId } ({} when it stopped).
 */
async function quickApplyThenSave() {
  if (pilotStop()) return {};
  const sub = await act.quickApply();
  if (!sub?.ok || pilotStop()) return {};
  const saved = await act.save();
  return saved?.ok ? { applied: true, bidId: saved.bidId } : {};
}

/**
 * Submit and mark applied on a `quickApply` site (Dice): on the grabbed job's tab, applies with what
 * the site has (flow.quickApply). Returns { ok: true } only when the site confirmed it.
 */
async function onQuickApply() {
  doing = "apply";
  const s = site();
  const j = readJobInputs();
  const lead = j.jobTitle ? `${j.jobTitle}: ` : "";
  try {
    const tab = await activeTab();
    if (!tab || !s.match(tab.url) || (s.jobKey && s.jobKey(tab.url) !== s.jobKey(j.jobUrl))) {
      setStatus(`${lead}Not applied: this tab is not the grabbed ${s.name} job. Open it, then Grab job again.`, "error");
      return { ok: false };
    }
    setStatus(`${lead}Applying on ${s.name} (your ${s.name} profile's resume)…`);
    const r = await flow.quickApply(s, tab.id, { onProgress: (text) => setStatus(`${lead}${text}`) });
    if (!r.ok) {
      setStatus(`${lead}${r.clicked.length ? `Clicked ${r.clicked.map((c) => `“${c}”`).join(", ")} on ${s.name}, but ` : "Not applied: "}${r.error} Not marked applied.`, "error");
      return { ok: false };
    }
    j.submittedAt = new Date().toISOString();
    persist();
    setStatus(`Submitted on ${s.name} (clicked ${r.clicked.map((c) => `“${c}”`).join(", ")}). Marking the bid applied…`, "ok");
    return { ok: true };
  } catch (e) {
    setStatus(`${lead}Apply on ${s.name} failed: ${e.message} Not saved.`, "error", { error: e });
    return { ok: false };
  }
}

/** "Next: …" after Grab job: the steps that won't run by themselves. */
function nextSteps() {
  const s = site();
  if (s.quickSave && autoQuickApply()) return ` Next: applying on ${s.name} (Apply Now, Next, Submit), then Applied.`;
  if (s.quickSave) return ` Next: ${autoScrape() ? "" : "Scrape questions (it opens the Apply) if the job asks any, "}apply on ${s.name}, then Applied (your default resume).`;
  const left = [!autoResume() && "Generate resume", !autoScrape() && "Scrape questions", !autoFill() && flow.fillLabel(s)].filter(Boolean);
  return left.length ? ` Next: ${left.join(", then ")}.` : "";
}

/**
 * Forget Job Finder's current job: its description, generated resume and answers (saved bids
 * stay). Returns "" when done (or not connected), else why it was not.
 */
async function clearAppJob() {
  if (!app) return "";
  try {
    await api("/api/session/clear", { method: "POST", json: {} });
    return "";
  } catch (e) {
    return e.message;
  } finally {
    await refresh();
  }
}

/** This site's job starts over: nothing of the last job (text, answers, bid, email) is left. */
function resetJob() {
  if (codeWait?.job === state.jobs[state.site]) onStopCode();
  state.jobs[state.site] = emptyJob();
  persist();
  renderSite();
}

/**
 * The job match of a grabbed job (rules in the app, no AI: your resume and Applicant profile),
 * kept on the job and shown in step 1. Returns " Match N/100." for the status line, "" when it
 * could not be checked (app not reachable, no resume…; the reason shows in the match box).
 */
async function checkMatch(j) {
  j.match = null;
  j.matchError = "";
  if (!j.jobDesc.trim() || !app?.resume) return "";
  try {
    const jobDesc = [j.jobTitle && `Job title: ${j.jobTitle}`, j.company && `Company: ${j.company}`, j.details, j.jobDesc].filter(Boolean).join("\n\n");
    // The company also counts for Job Finder's "Bids per company" limit.
    const x = await api("/api/job/match", { method: "POST", json: { jobDesc, title: j.jobTitle, company: j.company || "" } });
    j.match = x.match || null;
    j.matchError = x.match ? "" : x.error || "";
  } catch (e) {
    j.matchError = e.message;
  }
  render();
  return j.match ? ` Match ${j.match.score}/100.` : "";
}

/**
 * Grab job: what Job Finder has on the job just read. A draft: the panel goes on from it (its job as
 * edited, tailored resume, answers, text, email), and Job Finder's current job becomes it, so
 * nothing is generated again. Bids on it already (Applied or later): asks before bidding again. Workday:
 * bids on another role of the same company: asks too ("Same company").
 * Returns { restored: { draftId, tailored, device, updatedAt } } | { cancelled, duplicates?, sameCompany? } | { error } | {}.
 */
async function draftOfJob(s, tab, r) {
  if (!app || !r.url) return {};
  let f;
  try {
    f = await api("/api/site/draft/find", { method: "POST", json: { jobUrl: r.url, jobTitle: r.jobTitle || "", company: r.company || "" } });
  } catch (e) {
    console.warn("Draft check failed:", e.message); // an older Job Finder: no drafts
    return {};
  }
  if (f.draft) {
    let x;
    try {
      x = await api("/api/site/draft/restore", { method: "POST", json: { id: f.draft.id } });
    } catch (e) {
      // Not grabbed as a new job: that would write over the draft's work.
      return { error: `Draft #${f.draft.id} of this job could not be used: ${e.message} Grab job again.` };
    }
    const d = x.panel && typeof x.panel === "object" ? x.panel : {};
    state.jobs[s.id] = {
      ...emptyJob(),
      ...d,
      // The page as read now, for what the draft has not.
      jobDesc: d.jobDesc || r.jobDesc,
      jobUrl: d.jobUrl || r.url,
      jobTitle: d.jobTitle || r.jobTitle,
      company: d.company || r.company,
      details: d.details || r.details,
      email: { ...emptyEmail(), ...(d.email || {}) },
      saveKey: d.saveKey || crypto.randomUUID(),
      linkId: d.linkId || (await linkOfTab(tab, r.url)),
      // This tab now (Fill checks the step's tab); no status, code or bid of before.
      tabId: null,
      jobTabId: tab.id,
      contactTabId: null,
      bidId: null,
      code: null,
      codeStatus: "",
      statusText: "",
      statusKind: "",
      duplicates: f.duplicates || [],
      working: [],
      draftId: x.draftId,
      draftAt: x.updatedAt ? new Date(String(x.updatedAt).replace(" ", "T")).toISOString() : "",
      draftTailored: !!x.tailored,
      draftError: "",
    };
    await refresh();
    return { restored: x };
  }
  if (f.duplicates?.length) {
    const go = await showDialog("Already bid", `${dupText({ duplicates: f.duplicates })}\n\nThis job is in Job Finder already (not as a draft). Bid on it again?`, { confirm: true, okText: "Bid again" });
    if (!go) return { cancelled: true, duplicates: f.duplicates };
    // You chose to bid again: Generate resume and the site's text don't ask once more.
    Object.assign(state.jobs[s.id], { duplicates: f.duplicates, forced: true });
  }
  if (f.sameCompany?.length) {
    const who = r.company ? ` at ${r.company}` : "";
    const go = await showDialog(
      "Same company",
      `You bid on another role${who} on its Workday already:\n\n${f.sameCompany.map((m) => `• ${roleLine(m)}`).join("\n")}\n\nBid on this role too?`,
      { confirm: true, okText: "Bid anyway" }
    );
    if (!go) return { cancelled: true, sameCompany: f.sameCompany };
  }
  return {};
}

/** "Next: …" after Grab job took the job from its draft: the steps left that won't run by themselves. */
function restoredNext(s, j) {
  if (s.quickSave && autoQuickApply()) return ` Next: applying on ${s.name} (Apply Now, Next, Submit), then Applied.`;
  if (s.quickSave) return ` Next: apply on ${s.name}, then Applied.`;
  const left = [
    !tailoredHere(j) && !autoResume() && "Generate resume (or go on with your resume)",
    !autoScrape() && (canFill(j) ? `${flow.fillLabel(s)} (the draft's answers; Scrape questions first if the form changed)` : "Scrape questions"),
  ].filter(Boolean);
  return left.length ? ` Next: ${left.join(", then ")}, then Applied once submitted.` : "";
}

/** "tailored resume, 5 answers, the text, the email" of a job taken from its draft. */
const draftParts = (j) => {
  const answered = (j.form || []).filter((q) => answerOf(j, q.id)).length;
  return [j.draftTailored && "tailored resume", answered && `${answered} answer${answered === 1 ? "" : "s"}`, hasText(j) && "the text", hasEmail(j) && "the email"].filter(Boolean).join(", ");
};

/** Step 1: the job description of the tab (its site's own reader). Returns true when grabbed. */
async function grabJob() {
  doing = "grab";
  const btn = $("grabJob");
  if (!(await pageAccess())) return false;
  busy(btn, true, "Reading…");
  try {
    const tab = await activeTab();
    const s = await grabSite(tab);
    if (!s) return false;
    // An edit still waiting to go into its draft goes now (the job is cleared below).
    if (draftPending) await saveDraft(draftPending);
    // The site you were on keeps its job.
    if (s.id !== state.site) switchSite(s.id);
    // The generic reader (Other): the app cleans and keeps the page's text.
    if (!s.readJob && !(await ensureOnline("Grab job"))) return false;
    // Every Grab starts clean: the panel's job and Job Finder's current job (generated resume,
    // answers) are cleared first, so no title, company or resume of an earlier bid is saved with
    // this one. (Other's reader sets the app's job, so this comes before reading.)
    resetJob();
    const notCleared = await clearAppJob();
    const r = await flow.readJob(s, tab.id);
    if (!r.ok) {
      setStatus(r.error || "Cannot find the job on this page.", "error");
      return false;
    }

    // Only the job is read here: the form's questions come with Scrape questions.
    state.jobs[s.id] = {
      ...emptyJob(),
      jobDesc: r.jobDesc,
      jobUrl: r.url,
      jobTitle: r.jobTitle,
      company: r.company,
      details: r.details,
      linkId: await linkOfTab(tab, r.url),
      // The job page's tab: Applied closes it (and the company's contact page opened for the job).
      jobTabId: tab.id,
    };
    // Job Finder has this job already: go on from its draft, or ask before bidding again.
    const known = await draftOfJob(s, tab, r);
    if (known.cancelled) {
      resetJob();
      const notCleared = await clearAppJob();
      const why = known.sameCompany
        ? `you bid on another role of this company already (${known.sameCompany.map(roleLine).join("; ")})`
        : `you bid on this job already (${known.duplicates.map(dupLine).join("; ")})`;
      setStatus(`Not grabbed: ${why}.${notCleared ? ` Job Finder's last job was not cleared: ${notCleared}` : ""}`, "error");
      return false;
    }
    if (known.error) {
      resetJob();
      setStatus(known.error, "error");
      return false;
    }
    if (known.restored) {
      const j = state.jobs[s.id];
      renderSite();
      const score = j.match || j.matchError ? (j.match ? ` Match ${j.match.score}/100.` : "") : await checkMatch(j);
      const what = [j.jobTitle, j.company && `at ${j.company}`].filter(Boolean).join(" ") || "the job";
      const x = known.restored;
      const from = x.device && x.device !== app?.device?.name ? ` (from ${x.device})` : "";
      const parts = draftParts(j);
      setStatus(`Went on from draft #${x.draftId}${from} of ${what}: ${parts || "the job"}, nothing generated again.${score}${scoreSkipNote()}${restoredNext(s, j)}`, "ok");
      logAction("/api/site/grab", j, `${s.name}: draft #${x.draftId} (${parts || "the job"})`);
      return true;
    }
    // The job's email addresses: Send to gets the first (unless you typed one for this job).
    const found = takeEmails(state.jobs[s.id]);
    renderSite();
    const score = await checkMatch(state.jobs[s.id]);
    const what = [r.jobTitle, r.company && `at ${r.company}`].filter(Boolean).join(" ");
    const mail = found.length ? ` Email: ${found[0]}${found.length > 1 ? ` (+${found.length - 1} more)` : ""}.` : "";
    // The site's own note on the job (LinkedIn: no Easy Apply, or applied already).
    const note = s.grabNote?.(r) || "";
    setStatus(
      `Grabbed ${what || "the job"} (from the ${r.extra?.source || "page"}).${score}${note ? ` ${note}` : ""}${mail}${
        r.jobTitle && r.company ? "" : ` No ${[!r.jobTitle && "job title", !r.company && "company"].filter(Boolean).join(" or ")} found: type it in before Applied.`
      }${notCleared ? ` Job Finder's last job was not cleared: ${notCleared}` : ""}${scoreSkipNote()}${nextSteps()}`,
      notCleared ? "error" : ["page data", "your selection", "job page"].includes(r.extra?.source) ? "ok" : ""
    );
    logAction("/api/site/grab", job(), `${s.name}: ${r.extra?.source || "page"}`);
    // Step 1 done: the bid's draft starts.
    await saveDraft(state.jobs[s.id]);
    return true;
  } catch (e) {
    setStatus(`Cannot read this page: ${e.message}`, "error", { error: e });
    return false;
  } finally {
    busy(btn, false);
    persist();
  }
}

// ---------- 2. resume ----------

/**
 * The tailored resume for this job, generated like Resume Tailor's Generate (in the app: the job
 * match, shown on Job Finder's Current jobs page, under this device). The site's text and the form's answers then
 * come from it, Fill uploads it, the draft keeps it and Applied logs the bid with it. Checks your earlier bids first
 * and asks before bidding twice.
 * Returns { used: "tailored" | "default", fresh, forced, declined, duplicate, score, error }.
 */
async function ensureResume(s, j, { title } = {}) {
  if (!app?.openaiKeySet) return { used: "default", error: "Set your OpenAI API key in Job Finder Settings to generate a tailored resume (your resume is used)." };
  if (!app.resume) return { used: "default", error: "Choose the resume Site Bidder uses on this device in Job Finder → Devices to generate a tailored resume." };
  if (app.generating) return { used: "default", error: "This device is already generating a resume. Wait for it, then try again." };
  // The app keeps one generated resume per device (this one's): don't drop an unsaved one of another job.
  const other = app.result && !tailoredHere(j) && !app.result.saved ? app.result : null;
  if (other) {
    const what = [other.resume?.jobTitle, other.resume?.company && `at ${other.resume.company}`].filter(Boolean).join(" ") || other.jobUrl || "another job";
    const ok = await showDialog(title, `Job Finder has an unsaved tailored resume for ${what}.\n\nGenerate this job's resume instead? (That one is dropped; save its bid first if you need it.)`, { confirm: true, okText: "Generate" });
    if (!ok) return { used: "default", declined: true };
  }
  const jobDesc = [j.jobTitle && `Job title: ${j.jobTitle}`, j.company && `Company: ${j.company}`, j.details, j.jobDesc].filter(Boolean).join("\n\n");
  let allowDecoy = false;
  // You chose to bid again already (Grab job asked): no second "Already bid".
  let r = await api("/api/generate", { method: "POST", json: { jobDesc, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, ...(j.forced ? { force: true } : {}) } });
  if (r.decoy) {
    // A test posting (not a real job), or hidden instructions for AI applicants: ask first (default: skip).
    const d = r.decoy;
    const head = d.decoy
      ? "This posting looks like a TEST, not a real job: it is not meant for human applicants."
      : "This posting hides instructions for AI applicants (it checks for automated applications).";
    const quotes = (d.quotes || []).map((q) => `• "${q}"`).join("\n");
    const ok = await showDialog("Not a real job?", `${head}\n\n${quotes}\n\nCancel skips this job. Generate the tailored resume anyway?`, { confirm: true, okText: "Generate anyway" });
    if (!ok) return { used: "default", declined: true, decoy: true, error: `Skipped: ${r.status}` };
    allowDecoy = true;
    setStatus("Generating the tailored resume…");
    r = await api("/api/generate", { method: "POST", json: { jobDesc, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, allowDecoy } });
  }
  let forced = false;
  if (r.duplicate) {
    j.duplicates = r.duplicates || [];
    j.working = r.working || [];
    render();
    if (!(await showDialog("Already bid", `${dupText(r)}\n\nGenerate the tailored resume anyway?`, { confirm: true, okText: "Generate anyway" }))) {
      return { used: "default", declined: true, duplicate: true };
    }
    forced = true;
    setStatus("Generating the tailored resume…");
    r = await api("/api/generate", { method: "POST", json: { jobDesc, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, force: true, allowDecoy } });
  }
  await refresh();
  return { used: "tailored", fresh: true, forced, score: r.score, error: r.statusError ? r.status : "" };
}

/** "Tailored resume generated (match 82/100)." for the status line. */
const resumeLine = (p) =>
  p.used === "tailored"
    ? `Tailored resume generated${p.score != null ? ` (match ${p.score}/100)` : ""}.`
    : p.error || (p.declined ? "Not generated: your resume is used." : "");

/** Step 2: Generate resume. Returns ensureResume's result (null when it didn't start). */
async function onGenerateResume({ auto = false } = {}) {
  doing = "resume";
  const s = site();
  const j = readJobInputs();
  const title = "Generate resume";
  if (!j.jobDesc) {
    await showDialog(title, "Grab the job first, or paste the job description.");
    return null;
  }
  if (!(await ensureOnline(title))) return null;
  const btn = $("genResume");
  busy(btn, true, "Generating…");
  setStatus("Writing a tailored resume and checking the job match…");
  try {
    const p = await ensureResume(s, j, { title });
    if (p.used === "tailored") {
      // Answers scraped before were written from the old resume: Scrape answers them again.
      j.resumeChanged = true;
      if (p.forced) j.forced = true;
      // Step 2 done: the draft keeps the tailored resume.
      await saveDraft(j);
    }
    setStatus(
      p.used === "tailored" && !p.error ? `${resumeLine(p)}${auto ? " Scraping the questions…" : " Next: Scrape questions."}` : resumeLine(p) || "Not generated: your resume is used.",
      p.error ? "error" : p.used === "tailored" ? "ok" : ""
    );
    return p;
  } catch (e) {
    setStatus(`Resume not generated: ${e.message}`, "error", { error: e });
    return { used: "default", error: e.message };
  } finally {
    busy(btn, false);
    persist();
    render();
  }
}

// ---------- 3. apply: scrape questions + fill ----------
// The same steps for every site; lib/flow.js does each the site's way (lib/sites/).

/**
 * "steps" sites (LinkedIn's Easy Apply): make this job Job Finder's current job (as Other's Grab
 * does), so the step-by-step answers (and AI) are written for it. Job Finder keeps one job with
 * its generated resume: an unsaved tailored resume of another job is dropped, after asking.
 * Returns false when declined. Other's job is the app's already (its Grab sets it).
 */
async function useAsAppJob(s, j, title) {
  if (s.other || (app?.jobUrl && sameJobUrl(app.jobUrl, j.jobUrl))) return true;
  const r = app?.result;
  if (r && !(r.jobUrl && sameJobUrl(r.jobUrl, j.jobUrl))) {
    const what = [r.resume?.jobTitle, r.resume?.company && `at ${r.resume.company}`].filter(Boolean).join(" ") || r.jobUrl || "another job";
    if (!r.saved && !(await showDialog(title, `Job Finder has an unsaved tailored resume for ${what}.\n\nUse this ${s.name} job instead? (That resume is dropped; save its bid first if you need it.)`, { confirm: true, okText: "Use this job" }))) return false;
    await api("/api/session/clear", { method: "POST", json: {} });
  }
  const text = [j.jobTitle && `Job title: ${j.jobTitle}`, j.company && `Company: ${j.company}`, j.details, j.jobDesc].filter(Boolean).join("\n\n");
  await api("/api/job/grab", { method: "POST", json: { url: j.jobUrl, selection: text, text } });
  await refresh();
  return true;
}

/** The tab for Scrape / Fill: the site's job page, on the job grabbed (asks when it is another). */
async function applyTab(s, j, title, verb) {
  const tab = await siteTab(title);
  if (!tab) return null;
  // Other (and a job applied for on the company's site): the form may be on any page.
  if (!s.other && !tab.offSite && j.jobUrl && !sameJobUrl(tab.url, j.jobUrl)) {
    const go = await showDialog(title, `This tab is another job than the one grabbed:\n\nTab: ${tab.url}\nGrabbed: ${j.jobUrl}\n\n${verb} it anyway?`, { confirm: true, okText: `${verb} anyway` });
    if (!go) return null;
  }
  return tab;
}

/** Answer with AI ("page" sites): every field you didn't type again, profile first, AI for the rest. */
async function onAnswerForm() {
  doing = "answers";
  const s = site();
  const j = readJobInputs();
  if (!(j.form || []).length) return showDialog("Answer with AI", "Click Scrape questions first: the application form's fields show up here.");
  if (!(await ensureOnline("Answer with AI"))) return;
  const btn = $("answerForm");
  busy(btn, true, "Answering…");
  setStatus("Answering the form's fields…");
  try {
    const r = await flow.answer(s, j, { ai: true });
    // An answer typed meanwhile wins.
    j.answers = flow.mergeAnswers(j.answers, r.answers);
    persist();
    renderForm();
    await saveDraft(j);
    setStatus(`${r.message}${r.ai?.tokenLine ? ` ${r.ai.tokenLine}` : ""}`.trim(), r.ai?.error ? "error" : "ok");
  } catch (e) {
    setStatus(`Answers failed: ${e.message}`, "error", { error: e });
  } finally {
    busy(btn, false);
    render();
  }
}

/**
 * Step 3: Scrape questions, the same for every site: opens the application when the site needs it,
 * reads its questions the site's way and answers them (your profile first, AI for the rest), then
 * AI writes the site's own text (Work at a Startup's "Your message"). All from the tailored resume
 * when it was generated.
 */
async function onScrape({ auto = false, after = "" } = {}) {
  doing = "scrape";
  const s = site();
  const title = "Scrape questions";
  const form = flow.readsForm(s);
  if (form && !(await pageAccess())) return;
  if (!(await ensureOnline(title))) return;
  const j = readJobInputs();
  // A "page" site's reader also takes the job from its form page; Other's job is the app's.
  if (!j.jobDesc && s.questions !== "page" && !s.other) return showDialog(title, "Grab the job first, or paste the job description: the answers are written for it.");
  if (!app.resume) return showDialog(title, "Please choose the resume Site Bidder uses on this device in Job Finder → Devices.");
  // A site whose only job is the text needs the key; one with a form (SmartRecruiters' message) scrapes without it.
  if (s.write.length && !form && !app.openaiKeySet) return showDialog(title, "Please set your OpenAI API key in Job Finder Settings.");
  if (!form && !auto && hasText(j) && !(await showDialog(title, `Write ${fieldNames(s)} again? Your current text is replaced.`, { confirm: true, okText: "Write new" }))) return;

  const btn = $("scrape");
  const lead = after ? `${after} ` : "";
  busy(btn, true, form ? "Reading form…" : "Writing…");
  setStatus(`${lead}${form ? "Reading the application form…" : "Writing…"}`);
  try {
    const parts = [];
    let bad = false;
    if (form) {
      // LinkedIn (`outreach`): on a LinkedIn tab (the job page), the company's contact page is found
      // first and scraped; on another tab (the contact page), that tab is scraped.
      if (s.outreach && rootHost((await activeTab()).url) === rootHost(s.home)) {
        busy(btn, true, "Finding…");
        if (!(await contactForScrape(j, lead))) return;
        busy(btn, true, "Reading form…");
        setStatus(`${lead}Contact form found on ${j.contactUrl}. Reading the form…`);
      }
      const tab = await applyTab(s, j, title, "Scrape");
      if (!tab) return;
      // On the company's site: its form, read the generic way, for this job.
      const fs = tab.offSite ? offSite(s) : s;
      // The app answers a step-by-step form for its current job: make it this one.
      if (s.questions === "steps" && !(await useAsAppJob(s, j, title))) return setStatus(`${lead}Not scraped: Job Finder keeps its other job.`, "error");
      if (fs.openForm) {
        busy(btn, true, "Opening…");
        if (fs.account) setStatus(`${lead}Opening the application on ${s.name} (Apply, then ${fs.account.contact ? "sign in with a code it emails you" : "your account"})…`);
        const o = await openSiteForm(fs, tab.id, j, lead);
        if (!o.ok) return setStatus(`${lead}${o.error || "Cannot open the application on this tab."}`, "error");
        if (fs.account && o.openedText) parts.push(`${s.name}: ${o.openedText}.`);
      }
      const ai = !!app.openaiKeySet && $("useAi").checked;
      busy(btn, true, "Answering…");
      setStatus(`${lead}Reading the questions and answering them from your profile${ai ? ", then AI for the rest" : ""}…`);
      // A new resume: answer again every field you didn't type; else only the empty ones.
      const g = await flow.scrape(fs, tab.id, { job: j, ai, keepAll: !j.resumeChanged });
      // An answer typed meanwhile wins ("page" sites keep the answers in the panel), for questions still on the form.
      const ids = new Set(g.form.map((q) => q.id));
      const typedNow = Object.fromEntries(Object.entries(j.answers || {}).filter(([id]) => ids.has(id)));
      const answers = flow.answersInApp(s) ? g.answers : flow.mergeAnswers(typedNow, g.answers);
      // Questions you edited keep your text while the form still asks them.
      const edits = new Map((j.form || []).filter((q) => q.edited).map((q) => [`${q.id}\n${q.label}`, q.edited]));
      for (const q of g.form) if (edits.has(`${q.id}\n${q.label}`)) q.edited = edits.get(`${q.id}\n${q.label}`);
      Object.assign(j, { form: g.form, answers, fields: g.fields, resumeUpload: g.resumeUpload, coverLetterUpload: g.coverLetterUpload || null, referencesUpload: g.referencesUpload || null, tabId: tab.id, offSite: !!tab.offSite, report: "" });
      // LinkedIn: the company's page scraped (also one you opened yourself) closes with the job once Applied.
      if (s.outreach && tab.offSite) Object.assign(j, { contactTabId: tab.id, contactUrl: tab.url, outreach: j.outreach || `Contact form ${tab.url}` });
      if (!j.jobDesc && g.job?.jobDesc) Object.assign(j, g.job);
      j.resumeChanged = false;
      persist();
      // "steps": the app counted the step and saved the answers: show them.
      if (flow.answersInApp(s)) await refresh();
      renderSite();
      const noKey = $("useAi").checked && !ai ? " Set your OpenAI API key in Job Finder Settings to answer the rest with AI." : "";
      parts.push(`${g.message}${g.tokenLine ? ` ${g.tokenLine}` : ""}${noKey}`);
      bad ||= g.error;
    }
    // After Grab on a job taken from its draft: its text is kept (no AI); click Scrape to write it again.
    // A site with a form keeps its text too (clear it to have it written again), without asking.
    if (s.write.length && hasText(j) && (auto || form)) parts.push(`${fieldNames(s)} kept${auto ? " from the draft" : " (clear it to have it written again)"}.`);
    else if (s.write.length && !app.openaiKeySet) parts.push(`${fieldNames(s)} not written: set your OpenAI API key in Job Finder Settings.`);
    else if (s.write.length) {
      const w = await writeFields(s, j);
      if (w) parts.push(w);
      else if (!form) return;
    }
    // Step 3's answers: kept in the draft.
    await saveDraft(j);
    setStatus(`${lead}${parts.join(" ")} Next: check the answers, then ${flow.fillLabel(s)}.`, bad ? "error" : "ok");
    // Read by After Grab's Fill on page: the questions were scraped and answered.
    return { ok: !bad && (!form || !!j.form?.length) };
  } catch (e) {
    setStatus(`${lead}${e.message}`, "error", { error: e });
    if (!auto) await showDialog(title, e.message);
  } finally {
    busy(btn, false);
    persist();
    render();
  }
}

/**
 * Scrape questions on a LinkedIn tab: the company's contact page, from the job's company LinkedIn
 * page (its Website, then the contact page), opened in a new tab left in front (the company's
 * LinkedIn tab is closed). A contact page found for this job before, still open, is used again.
 * Returns true when the contact page is the active tab; else false (the status says why).
 */
async function contactForScrape(j, lead = "") {
  const kept = j.contactTabId != null ? await chrome.tabs.get(j.contactTabId).catch(() => null) : null;
  if (kept && j.contactUrl && rootHost(kept.url) === rootHost(j.contactUrl)) {
    await chrome.tabs.update(kept.id, { active: true });
    return true;
  }
  const page = outreach.companyPageOf(j);
  if (!page) {
    setStatus(`${lead}No company LinkedIn page in the job's details (Grab job on the job page first). Or open the company's contact page yourself and Scrape questions there.`, "error");
    return false;
  }
  const jobTab = await activeTab();
  setStatus(`${lead}Finding the company's contact page: opening its LinkedIn page for its website…`);
  const c = await outreach.findCompanyContact(page, { openerTabId: jobTab.id, onProgress: (t) => setStatus(`${lead}${t}`) });
  if (!c.ok) {
    setStatus(`${lead}${c.error}${c.blocked ? " Try again in a minute, or" : ""} Open the company's contact page yourself, then Scrape questions there.`, "error");
    return false;
  }
  Object.assign(j, { contactTabId: c.tabId, contactUrl: c.url, outreach: `Contact form ${c.url}` });
  if (j.jobTabId == null && jobTab.url && sameJobUrl(jobTab.url, j.jobUrl)) j.jobTabId = jobTab.id;
  persist();
  await chrome.tabs.update(c.tabId, { active: true }).catch(() => {});
  return true;
}

/**
 * Open the site's application on the tab (flow.openForm). A site that makes you sign up (Workday:
 * its `account`) gets the account to create or sign in with: the email of this device's resume
 * (else your Applicant profile's) and the site's password. When the site emails a link to verify the
 * new account, waits for it (Get code from email, through Mail Box), opens it in a background tab,
 * reloads the job's tab and opens the application again (it signs in then). Returns openForm's result.
 */
async function openSiteForm(s, tabId, j, lead = "") {
  const human = $("humanInput").checked;
  if (!s.account) return flow.openForm(s, tabId, { human });
  const email = String(app?.resume?.email || profileEmail || "").trim();
  // ADP signs in with your name, email and phone (and a code it emails), Workday with a password.
  if (s.account.contact && !profileContact.firstName) await loadProfile();
  // A site with a password (Workday): Job Finder's (Settings → Job site accounts), asked each time,
  // so a change there counts at once and the password is never kept in the extension.
  let password = "";
  if (email && s.account.password) {
    let r;
    try {
      r = await api(`/api/accounts/${s.id}`);
    } catch (e) {
      const old = /^No route\b/.test(e.message); // a Job Finder older than this setting
      return { ok: false, error: old ? `Update Job Finder: this version has no ${s.name} password setting (Settings → Job site accounts).` : `Could not get the ${s.name} password from Job Finder: ${e.message}` };
    }
    if (!r?.password) return { ok: false, error: r?.error || `Set the ${s.name} password in Job Finder → Settings → Job site accounts.` };
    password = r.password;
  }
  const account = email ? (s.account.contact ? { email, ...profileContact } : { email, password }) : null;
  let o = await flow.openForm(s, tabId, { account, human });
  if (!o.ok && o.verifyCode) return codeThenOpen(s, tabId, j, o, { account, human, lead });
  if (o.ok || !o.verifyEmail) return o;

  // The site emailed a link to verify the new account (Workday): wait for that email (a link, not
  // a code), open its link on the job's own tab (its page is the site's sign-in page: sign in
  // there; the same tab, so Fill, Submit and Auto-bid keep using it), then back to the job when
  // signing in didn't take it there. The account exists from now on (`exists`): never Create
  // Account again. A link that didn't verify it (used or replaced already: Workday's "Invalid
  // Token") gets one more go: the opener asked the site for a new email (Workday's "request a
  // verification email"), and only a newer email counts.
  const jobPage = (await chrome.tabs.get(tabId).catch(() => null))?.url || j.jobUrl;
  const loaded = async () => {
    await sleep(800);
    for (let t = 0; t < 25000; t += 500) {
      if ((await chrome.tabs.get(tabId).catch(() => null))?.status === "complete") break;
      await sleep(500);
    }
  };
  j.code = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    setStatus(`${lead}${o.error} Waiting for the email with the verify link (Get code from email)…`, "warn");
    await codeFor(j, tabId, { want: "link", newer: attempt > 0 });
    if (pilotStop()) return { ok: false, error: "Stopped." };
    const link = j.code?.link;
    if (!link) return { ok: false, error: `${o.error} No verify link came by email: open it from your inbox, then Scrape questions again.` };
    if (!(await chrome.tabs.update(tabId, { url: link, active: true }).catch(() => null))) return { ok: false, error: "The tab was closed." };
    await loaded();
    if (pilotStop()) return { ok: false, error: "Stopped." };
    setStatus(`${lead}Opened the verify link from ${j.code.from || "the email"} on this tab. Signing in on ${s.name}…`);
    const known = account && { ...account, exists: true };
    o = await flow.openForm(s, tabId, { account: known, human });
    // Signed in, but the page went to the site's home (no job there): the job's page again, where
    // the opener now finds you signed in.
    const where = (await chrome.tabs.get(tabId).catch(() => null))?.url || "";
    if (!o.ok && !o.verifyEmail && jobPage && where !== jobPage) {
      setStatus(`${lead}Back to the job's page on ${s.name}…`);
      await chrome.tabs.update(tabId, { url: jobPage }).catch(() => {});
      await loaded();
      const back = await flow.openForm(s, tabId, { account: known, human });
      o = { ...back, openedText: [o.openedText, back.openedText].filter(Boolean).join(", ") };
    }
    if (o.ok) return { ...o, openedText: ["verified the account by email", o.openedText].filter(Boolean).join(", ") };
    if (!o.verifyEmail) return o;
  }
  return { ok: false, error: `${o.error} The verify links from email didn't verify the account: open the newest one from your inbox, then Scrape questions again.` };
}

/**
 * The site's sign-in emailed a code to type in (openForm's { verifyCode: true }: ADP). Waits for it
 * (Get code from email, through Mail Box), puts it into the page's code box and opens the form again
 * (the opener clicks Verify, then waits for the application). Returns openForm's result.
 */
async function codeThenOpen(s, tabId, j, o, { account, human, lead = "" }) {
  const signedIn = o.openedText || "";
  setStatus(`${lead}${o.error} Waiting for the email (Get code from email)…`, "warn");
  j.code = null;
  await codeFor(j, tabId);
  if (pilotStop()) return { ok: false, error: "Stopped." };
  const code = j.code?.code;
  if (!code) return { ok: false, error: `${o.error} No code came by email: type it on the page, click Verify, then Scrape questions again.` };
  const f = await mailbox.fillCode(tabId, code);
  if (!f.ok) return { ok: false, error: `The code ${code} came, but it could not be put into ${s.name}'s code box: type it, click Verify, then Scrape questions again.` };
  setStatus(`${lead}Filled the code ${code} from ${j.code.from || "the email"}. Verifying on ${s.name}…`);
  await sleep(500);
  const again = await flow.openForm(s, tabId, { account, human });
  const text = [signedIn, `verified the code ${code} from the email`, again.openedText].filter(Boolean).join(", ");
  return again.ok ? { ...again, opened: true, openedText: text } : { ...again, error: again.verifyCode ? `${s.name} didn't take the code ${code}: Get code again (a newer email), or type it and click Verify, then Scrape questions again.` : again.error };
}

/**
 * After Grab's Submit: clicks the Submit button of the form Fill just filled (on its tab) and waits
 * for the site's answer. Returns { ok: true } only when the site confirmed it (After Grab then
 * Saves the bid); errors on the form, a code to enter or no answer stop here, for you to check.
 * The outcome (its status line: why it was not sent) goes to History too.
 */
async function onSubmit(opts = {}) {
  const r = await submitNow(opts);
  const j = job();
  const s = opts.site || site();
  api("/api/site/submit", {
    method: "POST",
    json: { siteName: s.name, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, ok: !!r?.ok, details: `${s.name}: ${String(j.statusFull || j.statusText || (r?.ok ? "Submitted." : "Not submitted.")).slice(0, 1500)}` },
  }).catch(() => {});
  return r;
}

async function submitNow({ tabId, site: s, status = "" } = {}) {
  doing = "submit";
  const lead = status ? `${status} ` : "";
  setStatus(`${lead}Submitting…`);
  try {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return setStatus(`${lead}Not submitted: the tab was closed.`, "error");
    const onProgress = (text) => setStatus(`${lead}${text}`, "warn");
    // Your full name, for a site's e-signature box on its last step (ADP's Self-Attest & Submit).
    if (s.steps && !profileContact.firstName) await loadProfile();
    const signName = [profileContact.firstName, profileContact.lastName].filter(Boolean).join(" ");
    let r = await flow.submit(s, tabId, { onProgress, signName });
    if (!r.clicked) return setStatus(`${lead}Not submitted: ${r.error}`, "error");
    // The site asks for the code it emailed (Greenhouse's "Security code" after Submit): wait for the
    // email (Get code from email), put the code in, then submit again.
    if (!r.ok && r.result === "code") {
      const j = readJobInputs();
      setStatus(`${lead}${s.name} asks for the code it emailed: waiting for the email (Get code from email)…`, "warn");
      await codeFor(j, tabId);
      if (pilotStop()) return { ok: false };
      if (!j.code?.code) {
        setStatus(`Clicked “${r.clicked}” on ${s.name}, which asks for an emailed code, but ${j.code?.link ? "the email has a verify link, no code" : "no code came"}. Enter it, submit, then click Applied yourself.`, "error");
        return { ok: false };
      }
      const f = await mailbox.fillCode(tabId, j.code.code);
      if (!f.ok) {
        setStatus(`The code ${j.code.code} came, but it could not be put into the code box. Enter it, submit, then click Applied yourself.`, "error");
        return { ok: false };
      }
      setStatus(`${lead}Filled the code ${j.code.code}. Submitting again…`);
      await sleep(800);
      r = await flow.submit(s, tabId, { onProgress, signName });
      if (!r.clicked) {
        setStatus(`Filled the code ${j.code.code}, but ${r.error} Not marked applied: submit, then click Applied yourself.`, "error");
        return { ok: false };
      }
    }
    if (!r.ok) {
      setStatus(`Clicked “${r.clicked}” on ${s.name}, but ${r.error} Not marked applied: fix it on the page, then click Applied yourself.`, "error");
      return { ok: false };
    }
    const j = readJobInputs();
    j.submittedAt = new Date().toISOString();
    // The tab the site confirmed the submit on: Applied closes it, wherever the site left it
    // (Workday's Candidate Home is not always …/jobTasks/completed/application).
    j.sentTabId = tabId;
    persist();
    setStatus(`Submitted on ${s.name} (clicked “${r.clicked}”). Marking the bid applied…`, "ok");
    return { ok: true };
  } catch (e) {
    setStatus(`${lead}Submit failed: ${e.message} Not saved.`, "error", { error: e });
  }
}

/** AI writes the site's own text (Work at a Startup's "Your message"). Returns the app's message, or "" when not written. */
async function writeFields(s, j) {
  const body = {
    site: s.id,
    siteName: s.name,
    jobDesc: j.jobDesc,
    jobUrl: j.jobUrl,
    jobTitle: j.jobTitle,
    company: j.company,
    details: j.details,
    fields: s.write.map(({ id, label, instructions, maxChars }) => ({ id, label, instructions, maxChars })),
    // You already chose to bid again when generating the resume.
    ...(j.forced ? { force: true } : {}),
  };
  let r = await api("/api/site/message", { method: "POST", json: body });
  if (r.duplicate) {
    j.duplicates = r.duplicates || [];
    j.working = r.working || [];
    render();
    if (!(await showDialog("Already bid", `${dupText(r)}\n\nWrite the message anyway?`, { confirm: true, okText: "Write anyway" }))) {
      setStatus(r.duplicates?.length ? "Not written: you bid on this job before." : "Not written: another device is bidding on this job.", "error");
      return "";
    }
    j.forced = true;
    setStatus("Writing…");
    r = await api("/api/site/message", { method: "POST", json: { ...body, force: true } });
  }
  // The site the text was written for (the panel may have switched meanwhile).
  const target = (state.jobs[s.id] ||= emptyJob());
  Object.assign(target, {
    values: { ...r.fields },
    writtenAt: new Date().toISOString(),
    duplicates: r.duplicates || [],
    working: r.working || [],
    jobTitle: target.jobTitle || r.jobTitle || "",
    company: target.company || r.company || "",
  });
  if (state.site === s.id) renderSite();
  return r.message || "Written.";
}

/**
 * Step 3: Fill, the same for every site: puts the text and the answers into the site's form (the
 * site's filler, or the generic one a step at a time) and attaches the resume. Never submits.
 * The answers filled are kept for the bid.
 */
async function onFill({ chain = 0, lead = "" } = {}) {
  doing = "fill";
  const j = readJobInputs();
  // Scraped on the company's site: filled there the same (generic) way.
  const s = j.offSite && site().questions === "steps" ? offSite(site()) : site();
  const title = flow.fillLabel(s);
  if (!canFill(j)) return setStatus(`Click Scrape questions first: ${title} puts its answers into the form.`, "error");
  if (!(await pageAccess())) return;
  if (!(await ensureOnline(title))) return;
  const btn = $("fill");
  busy(btn, true, "Filling…");
  let go = null; // a form of several pages: on to its next step after this one (see nextFormStep)
  try {
    let tab;
    if (s.questions === "steps") {
      // The step's fields were read on that tab.
      tab = await activeTab();
      if (j.tabId != null && tab.id !== j.tabId) return setStatus("The questions were scraped on another tab. Go back to it, or click Scrape questions here.", "error");
      setStatus(`${lead}Filling this step with the scraped answers…`);
    } else {
      tab = await applyTab(s, j, title, "Fill");
      if (!tab) return;
    }
    const rep = await flow.fill(s, tab.id, { job: j, ai: !!app.openaiKeySet && $("useAi").checked, attach: $("attachResume").checked, human: $("humanInput").checked });
    if (rep.fields) j.fields = rep.fields;
    // Kept with the bid: every form (or step) filled so far.
    j.sent = { ...(j.sent || {}), ...flow.sentAnswers(j) };
    j.filledAt = new Date().toISOString();
    const steps = s.questions === "steps";
    // With "Submit and mark applied" on: Save and Continue by itself (Workday) when nothing required
    // is left empty (Workday checks the rest), up to the last step, where Submit follows.
    const onward = steps && !!s.steps && submitTicked() && !rep.emptyRequired.length && pageHas(rep) && chain < 10 && !pilotStop();
    const next = onward ? "" : steps ? `${s.applyHint} Submitted it? Click Applied.` : `${s.applyHint} Then click Applied.`;
    j.report = fillReportHtml({ ...rep, hint: next });
    const problems = rep.failed.length + rep.emptyRequired.length;
    // Kept for a log of this Fill, or of a failure after it (Save and Continue, Submit).
    const fillLog = {
      step: lead.replace(/:\s*$/, ""),
      filled: rep.filled,
      failed: rep.failed,
      emptyRequired: rep.emptyRequired,
      skipped: rep.skipped || [],
      removed: rep.removed || [],
      noValue: rep.noValue || [],
      unanswered: rep.unanswered || [],
      attached: rep.attached || "",
      aiCount: rep.aiCount || 0,
      aiError: rep.aiError || "",
      trace: rep.trace || [],
    };
    lastFill = { site: s.id, at: Date.now(), report: fillLog };
    const what = rep.filled.length > 6 || steps ? `${rep.filled.length} field(s)` : rep.filled.map((x) => `“${x}”`).join(", ") || "nothing";
    const filledLine = [
      `${lead}Filled ${what}${rep.attached ? ` and attached ${rep.attached}` : ""}${rep.opened ? ` (${rep.opened})` : ""}.`,
      rep.removed?.length ? `Removed: ${rep.removed.join("; ")}.` : "",
      rep.failed.length ? `Not filled: ${rep.failed.join("; ")}.` : "",
    ].filter(Boolean).join(" ");
    setStatus(
      [
        `${lead}Filled ${what}${rep.attached ? ` and attached ${rep.attached}` : ""}${rep.opened ? ` (${rep.opened})` : ""}.`,
        rep.removed?.length ? `Removed: ${rep.removed.join("; ")}.` : "",
        rep.failed.length ? `Not filled: ${rep.failed.join("; ")}.` : "",
        rep.emptyRequired.length ? `Required, no answer: ${rep.emptyRequired.join("; ")}.` : "",
        rep.skipped?.length ? `Not on the page (optional): ${rep.skipped.join("; ")}.` : "",
        next,
      ].filter(Boolean).join(" "),
      // A step that only takes the resume (ADP's Resume, Workday's My Experience after its resume
      // read): attaching it is the whole step.
      problems || (!rep.filled.length && !rep.attached) ? "error" : "ok",
      {
        brief: fillBrief(lead, rep, steps),
        step: lead.replace(/:\s*$/, ""),
        fill: fillLog,
      }
    );
    renderForm();
    // What was filled: kept in the draft.
    await saveDraft(j);
    $("bidBar").scrollIntoView({ behavior: "smooth", block: "nearest" });
    logAction("/api/site/fill", j, `${s.name}: ${rep.filled.join(", ")}${rep.attached ? `, resume ${rep.attached}` : ""}${rep.failed.length ? ` — not filled: ${rep.failed.join("; ")}` : ""}`);
    // The app counts the steps of a step-by-step form.
    if (steps) api("/api/fill/report", { method: "POST", json: { url: tab.url, filled: rep.filled.length, problems, attached: rep.attached || "" } }).catch(() => {});
    // A code form showing up later (after Submit) starts Get code from email.
    watchForCode(tab.id, j);
    if (onward) go = { s, tabId: tab.id, filledLine };
    // Read by After Grab's Submit: filled with no problems, on this tab.
    else return { ok: !problems && (rep.filled.length > 0 || !!rep.attached), filled: rep.filled.length, emptyRequired: rep.emptyRequired.length, tabId: tab.id, site: s, status: job().statusText || "" };
  } catch (e) {
    setStatus(`${lead}Fill failed: ${e.message}`, "error", { error: e });
  } finally {
    busy(btn, false);
    persist();
    await refresh();
  }
  return go ? nextFormStep(go, chain) : undefined;
}

/**
 * Fill's short line for the panel: "My Experience: filled 17; 3 not filled: School or University,
 * Type to Add Skills. Fix them on the page, then Save and Continue."
 */
function fillBrief(lead, rep, steps) {
  if (!rep.filled.length && !rep.failed.length && !rep.emptyRequired.length) return rep.attached ? `${lead}Attached ${rep.attached}.` : `${lead}Nothing was filled.`;
  const names = problemNames([...rep.failed, ...rep.emptyRequired]);
  const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3} more` : "");
  return `${lead}Filled ${rep.filled.length}; ${names.length} not filled${names.length ? `: ${shown}` : ""}. Fix ${names.length === 1 ? "it" : "them"} on the page${steps ? ", then Save and Continue" : ""}.`;
}

/** "Submit and mark applied" is ticked (or Auto-bid runs): a form of several pages goes on by itself. */
const submitTicked = () => pilot.on || $("autoSubmit").checked;

/** Fill had something to put on the page (a step of only optional fields may have nothing to fill). */
const pageHas = (rep) => rep.filled.length > 0 || !rep.failed.length;

/**
 * A form of several pages (a site's `steps`: Workday), after a Fill with nothing required left
 * empty: Save and Continue, then Scrape questions and Fill on the next step, and so on, until
 * Review (never submits: After Grab's Submit does when it is ticked, else you). Stops with the
 * site's errors when it stays on a step, or when Scrape or Fill has something for you to check.
 * Returns Fill's result for the last step (After Grab reads it).
 */
async function nextFormStep({ s, tabId, filledLine }, chain) {
  const st = await flow.stepState(s, tabId);
  if (st?.review) return reviewReached(s, tabId, `${filledLine} `);
  setStatus(`${filledLine} Clicking ${st?.next || "Save and Continue"}…`);
  let n = await flow.nextStep(s, tabId, { human: $("humanInput").checked });
  // A step with nothing to fill and no Submit (ADP's Review Your Application): Next again.
  for (let k = 0; n?.ok && n.empty && !n.review && k < 3 && !pilotStop(); k++) {
    setStatus(`${filledLine} Now on ${n.step}: nothing to fill there. Clicking Next…`);
    n = await flow.nextStep(s, tabId, { human: $("humanInput").checked });
  }
  if (!n?.ok) {
    setStatus(`${filledLine} ${n?.error || "Could not go to the next step."} Fix it on the page, click ${n?.clicked || "Save and Continue"}, then Scrape questions again.`, "error", {
      brief: `Stopped before the next step: ${briefOf(n?.error || "it didn't open.")}`,
    });
    return { ok: false, tabId, site: s };
  }
  const lead = `Saved; now on ${n.step}${n.total ? ` (step ${n.index} of ${n.total})` : ""}.`;
  if (n.review) return reviewReached(s, tabId, `${lead} `);
  if (pilotStop()) {
    setStatus(`${lead} Stopped: Scrape questions and Fill this step when you are ready.`, "warn");
    return { ok: false, tabId, site: s };
  }
  const sc = await onScrape({ auto: true, after: lead });
  if (!sc?.ok) return { ok: false, tabId, site: s }; // its status says what to check
  return onFill({ chain: chain + 1, lead: `${n.step}: ` });
}

/**
 * Review: nothing to fill. Returns Fill's ok result with `review`, so Submit goes on (After Grab's,
 * or fillThenSubmit after a Fill click).
 */
function reviewReached(s, tabId, lead) {
  setStatus(`${lead}On the Review step of the ${s.name} application: submitting…`, "ok");
  return { ok: true, review: true, tabId, site: s, status: `${lead}On Review.` };
}

/**
 * The Fill button, on every site: Fill; then, with "Submit and mark applied" on and the form filled
 * with no problems (or a form of several pages on its last step: Workday's Review), Submit, then
 * Applied once the site confirmed it (as After Grab does). Submit waits for Chrome's "Site Bidder
 * started debugging this browser" banner from Fill to go away first (flow.submit). After Grab runs
 * Submit itself (scrapeThenFill).
 */
async function fillThenSubmit() {
  const f = await act.fill();
  if (!(f?.ok || f?.review) || !f.tabId || !submitTicked() || pilotStop()) return f;
  const sub = await act.submit(f);
  if (!sub?.ok) return f;
  await act.save();
  return f;
}

// ---------- 4. email to the hiring team (every site) ----------
// AI writes the subject and the email (in the app, from the job, the resume and the profile);
// the panel keeps them with the job (and the bid's draft), opens a draft in Gmail or the mail app, and Applied logs
// them with the bid (sender, recipient, subject, email). The sender is your Applicant profile's
// email; the recipient is filled from the job description when it has an address.

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;

/**
 * The email addresses in a job's text, most likely "apply here" first (jobs@, careers@, hr@…).
 * Image names such as logo@2x.png and example addresses are left out.
 */
function emailsIn(text) {
  const seen = new Map();
  for (const m of String(text || "").matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi)) {
    const a = m[0].replace(/^[._-]+|[._-]+$/g, "");
    const k = a.toLowerCase();
    if (/\.(png|jpe?g|gif|svg|webp)$/i.test(k) || /@(example|domain|email)\.(com|org)$/i.test(k) || seen.has(k)) continue;
    seen.set(k, a);
  }
  const rank = (a) => (/^(jobs?|careers?|apply|applications?|recruit\w*|talent|hiring|hr|people)[@._-]/i.test(a) ? 0 : /^(no-?reply|support|privacy|legal|info)@/i.test(a) ? 2 : 1);
  return [...seen.values()].sort((a, b) => rank(a) - rank(b));
}

/** Grab: the job's addresses on the Email card; the first one goes to Send to when it is empty. */
function takeEmails(j) {
  const e = (j.email ||= emptyEmail());
  e.found = emailsIn([j.jobDesc, j.details].filter(Boolean).join("\n"));
  if (!String(e.to || "").trim() && e.found.length) e.to = e.found[0];
  return e.found;
}

function renderEmail() {
  const j = job();
  const e = (j.email ||= emptyEmail());
  // Not while typing in it (the value is the same anyway).
  const put = (id, v) => document.activeElement !== $(id) && ($(id).value = v || "");
  put("emailTo", e.to);
  // The addresses found in the job: click one to send to it.
  const found = e.found || [];
  const to = String(e.to || "").trim().toLowerCase();
  $("emailFound").hidden = !found.length;
  $("emailFound").replaceChildren(
    ...(found.length ? [el("span", "found-label", found.length === 1 ? "Found in the job:" : `Found in the job (${found.length}):`)] : []),
    ...found.map((a) => {
      const b = Object.assign(el("button", `chip${a.toLowerCase() === to ? " ok" : ""}`, a), { type: "button", title: a.toLowerCase() === to ? "Sending to this address" : `Send to ${a}` });
      b.addEventListener("click", () => {
        $("emailTo").value = a;
        readEmailInputs();
        renderEmail();
        renderSave();
        persist();
      });
      return b;
    })
  );
  $("emailToHint").textContent = found.length ? "Filled from the job description: check it, or type another address." : "No address in the job description: type the recruiter's address.";
  const mail = mailApp();
  const resumeName = app?.resume?.name ? ` (resume ${app.resume.name})` : "";
  $("emailSender").textContent = profileEmail
    ? `Sent from ${profileEmail}${resumeName}: it signs the email and picks the ${mail.name} account.`
    : `Sender: set the email account of this device's resume in Job Finder (Resume page): it signs the email and picks the ${mail.name} account.`;
  put("emailSubject", e.subject);
  put("emailBody", e.body);
  const body = String(e.body || "").trim();
  $("emailCount").textContent = body ? `${words(body)} words` : "";
  $("emailBadge").hidden = !e.generatedAt;
  if (e.generatedAt) $("emailBadge").textContent = new Date(e.generatedAt).toLocaleTimeString();
  $("emailCard").classList.toggle("done", !!body);
  const label = $("genEmail").querySelector("span");
  if (label) label.textContent = body ? "Generate again" : "Generate subject & email";
  if (!running.has("fillEmail")) $("fillEmail").disabled = !body;
  renderMailState(e);
}

/** The email as shown (inputs may have been edited), kept on the job. Returns a trimmed copy. */
function readEmailInputs() {
  const e = (job().email ||= emptyEmail());
  // The sender is your profile's email.
  Object.assign(e, { from: profileEmail, to: $("emailTo").value, subject: $("emailSubject").value, body: $("emailBody").value });
  return { from: String(e.from || "").trim(), to: e.to.trim(), subject: e.subject.trim(), body: e.body.trim() };
}

/** A bad address in the Send to box, as a message ("" when fine). */
function emailProblem(e) {
  const bad = e.to.split(/[,;\s]+/).filter(Boolean).find((x) => !EMAIL_RE.test(x));
  return bad ? `Send to: "${bad}" is not an email address.` : "";
}

/**
 * Generate subject & email. `auto` (Auto-bid): an email written already (a draft's) is kept, not
 * written again. Returns { ok } (ok: the Email card has the email), or undefined when it didn't start.
 */
async function onGenerateEmail({ auto = false } = {}) {
  doing = "email";
  const s = site();
  const title = "Generate email";
  const j = readJobInputs();
  if (!j.jobDesc) return showDialog(title, "Grab the job first, or paste the job description.");
  const e = readEmailInputs();
  const problem = emailProblem(e);
  if (problem) return showDialog(title, problem);
  if (!(await ensureOnline(title))) return;
  if (!app.openaiKeySet) return showDialog(title, "Please set your OpenAI API key in Job Finder Settings.");
  if (auto && e.body && e.subject) return { ok: true, kept: true };
  if (e.body && !auto && !(await showDialog(title, "Write the subject and the email again? Your current text is replaced.", { confirm: true, okText: "Write new" }))) return;
  const btn = $("genEmail");
  busy(btn, true, "Writing…");
  setStatus("Writing the subject and the email…");
  try {
    const r = await api("/api/site/email", {
      method: "POST",
      json: { site: s.id, siteName: s.name, jobDesc: j.jobDesc, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, details: j.details, from: e.from, to: e.to },
    });
    // The site it was written for (the panel may have switched meanwhile).
    const target = (state.jobs[s.id] ||= emptyJob());
    target.email = { ...emptyEmail(), ...target.email, from: e.from, to: e.to || r.to || "", subject: r.subject || "", body: r.body || "", generatedAt: new Date().toISOString() };
    if (state.site === s.id) renderEmail();
    // Step 4 done: the draft keeps the email.
    await saveDraft(target);
    const after = isLogged(target) ? " The bid is saved already: this email is not in it." : auto ? "" : " Fill email puts it into your email form; send it, then Applied logs it with the bid.";
    setStatus(`${r.message || "Email written."}${after}`, "ok");
    return { ok: !!String(target.email.body).trim() && !!String(target.email.subject).trim() };
  } catch (err) {
    setStatus(`Email not written: ${err.message}`, "error");
    return { ok: false };
  } finally {
    busy(btn, false);
    persist();
    renderEmail();
    renderSave();
  }
}

/** Settings → "Attach my resume as": shown in the attach tickboxes. */
function showResumeFormat(f) {
  $("resumeFormat").value = f;
  for (const x of document.querySelectorAll(".resume-fmt")) x.textContent = f.toUpperCase();
}

/**
 * Where drafts open: the email account of this device's resume in Job Finder (Gmail or Outlook).
 * Outlook: outlook.com / hotmail / live addresses are personal accounts, any other is Microsoft 365.
 */
function mailApp() {
  if (app?.resume?.emailProvider !== "outlook") return { name: "Gmail", draftUrl: gmailDraftUrl };
  return { name: "Outlook", draftUrl: outlookDraftUrl };
}

/** An Outlook (web) draft with the recipient, subject and email. */
function outlookDraftUrl(e) {
  const personal = !e.from || /@(outlook|hotmail|live|msn|passport)\.[a-z.]+$/i.test(e.from);
  const base = personal ? "https://outlook.live.com/mail/0/deeplink/compose" : "https://outlook.office.com/mail/deeplink/compose";
  const to = e.to.split(/[,;\s]+/).filter(Boolean);
  const q = [["to", to.join(",")], ["subject", e.subject], ["body", e.body]];
  return `${base}?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

/** A Gmail draft with the recipient, subject and email, in the sender's account. */
function gmailDraftUrl(e) {
  const to = e.to.split(/[,;\s]+/).filter(Boolean);
  const q = [["view", "cm"], ["fs", "1"], ["to", to.join(",")], ["su", e.subject], ["body", e.body], ...(e.from ? [["authuser", e.from]] : [])];
  return `https://mail.google.com/mail/?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

/** Fill the email form on the tab once it is there (a Gmail draft takes a few seconds to open). */
async function fillEmailWhenReady(tabId, e, file, tries = 30) {
  let rep = { noForm: true };
  for (let i = 0; i < tries && rep.noForm; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) break; // closed
    if (tab.status !== "complete") continue;
    rep = await fillEmail(tabId, e, file).catch(() => ({ noForm: true }));
  }
  return rep;
}

/**
 * Fill email: the recipient, the subject, the email and your resume (PDF or DOCX, per Settings; the tailored one when
 * generated for this job) into the email form on this tab — Gmail's or Outlook's compose window,
 * or a site's contact form. No form on the tab: a draft is opened and filled in the email account of
 * this device's resume (Gmail or Outlook). Never sends.
 */
async function onFillEmail() {
  doing = "email";
  const title = "Fill email";
  const e = readEmailInputs();
  if (!e.body) return setStatus("Generate the email first (or type it).", "error");
  const problem = emailProblem(e);
  if (problem) return showDialog(title, problem);
  if (!(await pageAccess())) return;
  const attach = $("emailAttach").checked;
  if (attach && !(await ensureOnline(title))) return;
  const btn = $("fillEmail");
  busy(btn, true, "Filling…");
  try {
    let file = null;
    let fileError = "";
    if (attach) {
      const fmt = $("resumeFormat").value;
      setStatus(`Getting your resume as ${fmt.toUpperCase()}…`);
      file = await resumeFile(readJobInputs().jobUrl, fmt).catch((err) => ((fileError = err.message), null));
    }
    setStatus("Filling the email…");
    let tab = await activeTab();
    // A page scripts can't run on (chrome://, the Web Store) has no form either.
    let rep = await fillEmail(tab.id, e, file).catch(() => ({ noForm: true }));
    if (rep.noForm) {
      const mail = mailApp();
      const ok = await showDialog(title, `No email form on this tab.\n\nOpen a ${mail.name} draft${e.from ? ` (as ${e.from})` : ""} and fill it there${file ? `, with ${file.name} attached` : ""}?`, { confirm: true, okText: `Open ${mail.name}` });
      if (!ok) return setStatus(`Not filled: open the email form (e.g. ${mail.name}'s Compose), then click Fill email.`, "error");
      tab = await chrome.tabs.create({ url: mail.draftUrl(e), ...toMyWindow() });
      busy(btn, true, `Waiting for ${mail.name}…`);
      setStatus(`Opening the ${mail.name} draft…`);
      rep = await fillEmailWhenReady(tab.id, e, file);
      if (rep.noForm) {
        return setStatus(`The ${mail.name} draft did not open in time (signed in to ${mail.name}?). It has the recipient, the subject and the email${file ? ": attach the resume there by hand (Download PDF)" : ""}.`, "error");
      }
    }
    const filled = rep.filled?.length ? `Filled ${rep.filled.join(", ")}` : "The recipient, subject and email were there already";
    const attached = rep.attached ? ` and attached ${rep.attached}${file?.tailored ? " (tailored resume)" : ""}` : "";
    const failed = [...(rep.failed || []), ...(fileError ? [`Resume: ${fileError}`] : [])];
    setStatus(
      [`${filled}${attached}.`, failed.length ? `Not filled: ${failed.join("; ")}.` : "", "Check it (and the attachment), send it yourself, then Applied logs it with the bid."].filter(Boolean).join(" "),
      failed.length ? "error" : "ok"
    );
  } catch (err) {
    setStatus(`Fill email failed: ${err.message}`, "error");
  } finally {
    busy(btn, false);
  }
}

// ---------- Mail Box: send the email, get the verification code ----------
// Through Job Finder (lib/mailbox.js): the Mail Box extension, on this or another computer, reads and
// sends the email account of this device's resume.

let mailInfo = null; // GET /api/mail/status: { account, ready, devices, message }, or { error, message }

async function refreshMailStatus() {
  try {
    mailInfo = await mailbox.status();
  } catch (e) {
    mailInfo = { ready: false, account: "", devices: [], message: e.message, error: true };
  }
  renderMailReady();
}

function renderMailReady() {
  const m = mailInfo;
  $("mailReady").textContent = !m ? "" : m.ready ? `Mail Box ready on ${m.devices.join(", ")}` : m.account ? "Mail Box: account not connected" : "";
  $("mailReady").title = m?.message || "";
  $("mailReady").classList.toggle("bad", !!m && !m.ready);
  $("codeAccount").textContent = m?.account ? `· ${m.account}` : "";
  $("codeAccount").title = m?.message || "";
}

const MAIL_TEXT = { queued: "Queued in Job Finder: waiting for Mail Box…", sending: "Mail Box is sending it…", sent: "Sent", failed: "Not sent", cancelled: "Cancelled in Job Finder" };

function renderMailState(e = job().email) {
  const st = e?.mailStatus || "";
  $("mailState").hidden = !st;
  const label = $("sendMail").querySelector("span");
  if (label && !running.has("sendMail")) label.textContent = st === "sent" ? "Send again" : "Send with Mail Box";
  if (!running.has("sendMail")) $("sendMail").disabled = !String(e?.body || "").trim();
  if (!st) return;
  const when = e.sentAt ? ` at ${new Date(e.sentAt).toLocaleTimeString()}` : "";
  $("mailState").textContent =
    st === "sent"
      ? `✓ Sent${when} from ${e.mailFrom || e.from} to ${e.mailTo || e.to}. Applied logs it with the bid; replies show in Job Finder → Mail.`
      : `${MAIL_TEXT[st] || st}${e.mailError ? `: ${e.mailError}` : ""}`;
  $("mailState").className = `hint mail-state ${st === "sent" ? "ok" : st === "failed" || st === "cancelled" ? "bad" : ""}`;
}

/** Follow an email in Job Finder's outbox and keep its state on job `target`. */
async function followMail(target, id, ms) {
  const t = await mailbox.followSend(id, {
    ms,
    onUpdate: (t) => {
      Object.assign(target.email, { mailStatus: t.status, mailError: t.status === "sent" ? "" : t.wait || t.error || "", sentAt: t.sentAt ? new Date(t.sentAt).toISOString() : "" });
      persist();
      if (job() === target) renderMailState();
    },
  });
  return t;
}

/**
 * Send with Mail Box: the Email card's email goes to Job Finder's outbox; the Mail Box that has the
 * account of this device's resume connected sends it (with the resume when ticked). Asks first,
 * unless `auto` (Auto-bid: an email sent already isn't sent again, one still in the outbox isn't
 * queued again). Returns { ok, status } (ok: sent), or undefined when it didn't start.
 */
async function onSendMail({ auto = false } = {}) {
  doing = "email";
  const title = "Send with Mail Box";
  const s = site();
  const j = readJobInputs();
  const e = readEmailInputs();
  if (!e.body) return setStatus("Generate the email first (or type it).", "error");
  if (!e.subject) return showDialog(title, "Write the subject first.");
  if (!e.to) return showDialog(title, "Who is it to? Enter the recipient's address in Send to.");
  const problem = emailProblem(e);
  if (problem) return showDialog(title, problem);
  if (!(await ensureOnline(title))) return;
  await refreshMailStatus();
  if (mailInfo.error) return showDialog(title, mailInfo.message);
  const em = j.email;
  if (auto && em.mailStatus === "sent") return { ok: true, status: "sent" };
  if (auto && (em.mailStatus === "queued" || em.mailStatus === "sending")) {
    setStatus("This email is still waiting in Job Finder's outbox (Job Finder → Mail): not queued again.", "error");
    return { ok: false, status: em.mailStatus };
  }
  if (em.mailStatus === "sent" && !(await showDialog(title, `This email was sent already${em.sentAt ? ` (${new Date(em.sentAt).toLocaleString()})` : ""}. Send it again?`, { confirm: true, okText: "Send again" }))) return;
  if ((em.mailStatus === "queued" || em.mailStatus === "sending") && !(await showDialog(title, "This email is still waiting in Job Finder's outbox. Queue it once more?", { confirm: true, okText: "Queue again" }))) return;
  const attach = $("emailAttach").checked;
  const fmt = $("resumeFormat").value.toUpperCase();
  const lines = [`From: ${mailInfo.account}`, `To: ${e.to}`, `Subject: ${e.subject}`, attach ? `Attached: your resume (${fmt}${tailoredHere(j) ? ", the tailored one" : ""})` : "No attachment"];
  const warn = !mailInfo.ready
    ? `\n\n${mailInfo.message}\nIt waits in Job Finder's outbox and is sent as soon as a Mail Box with this account checks in.`
    : mailInfo.hold
      ? `\n\nSending limits (Job Finder → Mail): ${mailInfo.hold} Until then it waits in the outbox.`
      : mailInfo.usage?.daily
        ? `\n\nSent from this account today: ${mailInfo.usage.sentToday} of ${mailInfo.usage.daily}.`
        : "";
  if (!auto && !(await showDialog(title, `Send this email now?\n\n${lines.join("\n")}${warn}`, { confirm: true, okText: mailInfo.ready ? "Send" : "Queue it" }))) return;
  const btn = $("sendMail");
  busy(btn, true, "Queuing…");
  try {
    const r = await mailbox.send({ to: e.to, subject: e.subject, body: e.body, attach, format: $("resumeFormat").value, jobUrl: j.jobUrl, site: s.id, siteName: s.other ? "Other" : s.name, jobTitle: j.jobTitle, company: j.company });
    Object.assign(j.email, { mailId: r.id, mailStatus: r.status, mailError: "", mailFrom: r.account, mailTo: e.to, sentAt: "" });
    persist();
    // The draft keeps the email (its replies then belong to the bid).
    saveDraft(j);
    renderMailState();
    setStatus(r.message, r.ready ? "" : "error");
    busy(btn, true, "Sending…");
    // Held back by the sending limits: no need to watch it for long (Job Finder → Mail shows it).
    const t = await followMail(j, r.id, r.ready && !r.wait ? 120_000 : 10_000);
    if (t.status === "sent") setStatus(`Sent from ${t.account} to ${t.to}${t.sender ? ` (Mail Box on ${t.sender})` : ""}${r.attached ? ` with ${r.attached}` : ""}. Applied logs it with the bid.`, "ok");
    else if (t.status === "failed") setStatus(`Not sent: ${t.error} (Job Finder → Mail → Outbox can send it again).`, "error");
    else if (t.status === "cancelled") setStatus("Cancelled in Job Finder.", "error");
    else if (t.wait) setStatus(`Queued in Job Finder's outbox. ${t.wait} You can go on: it is sent by itself.`, "");
    else setStatus(`Still ${t.status} in Job Finder's outbox: it is sent once a Mail Box with ${t.account} connected checks in (Job Finder → Mail).`, "error");
    return { ok: t.status === "sent", status: t.status };
  } catch (err) {
    setStatus(`Not sent: ${err.message}`, "error");
    return { ok: false, status: "failed" };
  } finally {
    busy(btn, false);
    persist();
    renderMailState();
    renderSave();
  }
}

let codeWait = null; // the code being waited for: { id, stop, job, tabId, done }

function renderCode(j = job()) {
  const c = j.code;
  const waiting = !!codeWait && codeWait.job === j;
  $("getCode").hidden = waiting;
  $("stopCode").hidden = !waiting;
  $("codeBox").classList.toggle("waiting", waiting);
  $("codeResult").hidden = !c;
  if (c) {
    $("codeValue").textContent = c.code || "a verify link";
    $("codeValue").classList.toggle("is-link", !c.code);
    $("fillCode").hidden = !c.code;
    $("copyCode").hidden = !c.code;
    $("openCodeLink").hidden = !c.link;
    $("openCodeLink").title = c.link || "";
  }
  $("codeStatus").textContent = j.codeStatus || "";
}

/**
 * Get code from email: Job Finder waits (up to 10 minutes) for the email the site sends to the
 * account of this device's resume; Mail Box reads it every few seconds meanwhile. The code is then
 * filled on the page when "Fill when it arrives" is ticked. `auto`: started by itself (Scrape found
 * a code field, or the code form showed after Submit). `tabId`: the tab the code goes into (else
 * the active one).
 */
async function onGetCode({ auto = false, newer = false, tabId = null, want = "" } = {}) {
  doing = "code";
  const s = site();
  const j = readJobInputs();
  if (!auto && !(await ensureOnline("Get code"))) return;
  if (auto && !app) return;
  if (codeWait) {
    codeWait.stop = true;
    if (codeWait.id) mailbox.cancel(codeWait.id);
  }
  const run = { id: "", stop: false, job: j, tabId };
  codeWait = run;
  // "Wrong code": that email (and the ones before) never again, only a newer one.
  const wrong = newer && j.code ? j.code : null;
  j.codeWrong = wrong ? [...(j.codeWrong || []), wrong.messageId].filter(Boolean).slice(-10) : j.codeWrong || [];
  j.code = null;
  // Emails from just before this job's Fill on (the code comes after you submit), else the last 3
  // minutes; after a wrong code, only newer ones.
  const filled = Date.parse(j.filledAt || "");
  let since = Number.isFinite(filled) ? Math.max(Date.now() - 20 * 60_000, filled - 60_000) : Date.now() - 3 * 60_000;
  if (wrong?.receivedAt) since = Math.max(since, wrong.receivedAt + 1);
  const say = (t) => {
    j.codeStatus = t;
    if (job() === j) renderCode(j);
  };
  say(want === "link" ? `${wrong ? "Waiting for a newer email with" : "Waiting for the email with"} the verify link…` : auto ? "This step asks for an emailed code: waiting for the email…" : wrong ? `Waiting for a newer email than the one with ${wrong.code || "the link"}…` : "Waiting for the email…");
  try {
    const r = await mailbox.waitForCode(
      { jobUrl: j.jobUrl, site: s.id, siteName: s.other ? "Other" : s.name, jobTitle: j.jobTitle, company: j.company, since, exclude: j.codeWrong, want },
      {
        stopped: () => run.stop,
        onUpdate: (x) => {
          run.id = x.id;
          if (x.status !== "waiting") return;
          const left = Math.max(1, Math.round((x.expiresAt - Date.now()) / 60_000));
          say(`Waiting for the ${want === "link" ? "verify link" : "code"} email to ${x.account} (${left} min left)…${x.ready ? "" : ` ${x.message}`}`);
        },
      }
    );
    if (run.stop) return;
    if (r.status === "found") {
      j.code = { code: r.code, link: r.link, from: r.from, subject: r.subject, receivedAt: r.receivedAt, messageId: r.messageId };
      const when = new Date(r.receivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      say(`${r.code ? "Code" : "Verify link"} from ${r.from} at ${when}: “${r.subject}”.${r.aboutJob ? "" : " Not sure it is for this job: check it."}`);
      persist();
      if (r.code && $("autoFillCode").checked) await onFillCode(run.tabId);
      else if (r.code) setStatus(`Code ${r.code} arrived: click Fill code.`, "ok");
      else if (want !== "link") setStatus("The email has a verify link, no code: click Open link.", "ok");
    } else if (r.status === "expired") {
      say(`No email with a ${want === "link" ? "verify link" : "code"} came in 10 minutes. Check the account in Job Finder → Mail (is Mail Box connected?), then Get code again.`);
    } else if (r.status === "cancelled") {
      say("Stopped.");
    }
  } catch (e) {
    say(`Not found: ${e.message}`);
  } finally {
    if (codeWait === run) codeWait = null;
    persist();
    if (job() === j) renderCode(j);
  }
}

function onStopCode() {
  if (!codeWait) return;
  const run = codeWait;
  run.stop = true;
  codeWait = null;
  if (run.id) mailbox.cancel(run.id);
  run.job.codeStatus = "Stopped.";
  persist();
  renderCode();
}

/**
 * Fill code: the code into the code box on the tab (`tabId`, else the active one): one box, or a
 * row of one-character boxes. Returns the result of mailbox.fillCode.
 */
async function onFillCode(tabId = null) {
  doing = "code";
  const c = job().code;
  if (!c?.code) return;
  if (!(await pageAccess())) return;
  try {
    const tab = tabId != null ? { id: tabId } : await activeTab();
    const r = await mailbox.fillCode(tab.id, c.code);
    if (r.ok) setStatus(`Filled the code ${c.code} (${r.how}). Check it, then submit on the page.`, "ok");
    else if (r.found) setStatus(`Found the code box, but it didn't take ${c.code}: click Copy and paste it there.`, "error");
    else setStatus(`No code box on this tab: open the page that asks for the code, then Fill code (or Copy it).`, "error");
    return r;
  } catch (e) {
    setStatus(`Fill code failed: ${e.message}`, "error");
    return { ok: false };
  }
}

/**
 * The code for job `j`: the wait already running for it (started by the watcher or Scrape), else a
 * new one (auto) for `tabId`. Resolves when it ends (j.code is set when the email came).
 * `want`: "link" (only an email with a verify link: Workday) or "code"; `newer`: only an email newer
 * than j.code's (that one didn't work). Either starts a new wait.
 */
function codeFor(j, tabId, { want = "", newer = false } = {}) {
  if (codeWait?.job === j && !want && !newer) {
    if (codeWait.tabId == null) codeWait.tabId = tabId;
    return codeWait.done || Promise.resolve();
  }
  const done = onGetCode({ auto: true, tabId, want, newer });
  if (codeWait?.job === j) codeWait.done = done;
  return done;
}

let codeWatch = null; // the tab watched for a code form after Fill: { stop }

/**
 * After Fill: watch the tab (up to 30 minutes) for a code form showing up later, e.g. Greenhouse's
 * "Security code" boxes, which some jobs show once Submit is clicked (by you or by After Grab's
 * Submit). Then Get code from email starts by itself, for that tab. Code forms already on the page
 * when the watch starts don't count (Scrape handles those).
 */
async function watchForCode(tabId, j) {
  if (codeWatch) codeWatch.stop = true;
  const w = { stop: false };
  codeWatch = w;
  const until = Date.now() + 30 * 60_000;
  const before = await mailbox.codeAsked(tabId);
  while (!w.stop && Date.now() < until) {
    await sleep(2000);
    if (w.stop || j.code || !(await chrome.tabs.get(tabId).catch(() => null))) break;
    if ((await mailbox.codeAsked(tabId)) > before) {
      // Only for the job the panel shows (Get code works on the current job).
      if (!app || job() !== j) break;
      codeFor(j, tabId);
      break;
    }
  }
  if (codeWatch === w) codeWatch = null;
}

/** After Scrape questions: a step that asks for an emailed code starts waiting for it. */
function waitForCodeIfAsked() {
  const j = job();
  if (codeWait || j.code) return;
  const labels = [...(j.fields || []).map((f) => `${f.text || ""} ${f.hint || ""}`), ...(j.form || []).map((q) => q.label)];
  if (mailbox.asksForCode(labels)) onGetCode({ auto: true });
}

// ---------- the bid: its draft (after each step) and Applied, the same for every site ----------

/** The site's text as sent ("Your message:\n…"), the bid's message. */
const notesFor = (j, s = site()) =>
  [...s.write.map((f) => [f.label, String(j.values?.[f.id] || "").trim()]), ["Contacted", String(j.outreach || "").trim()]]
    .filter(([, v]) => v)
    .map(([label, v]) => `${label}:\n${v}`)
    .join("\n\n");

/**
 * The bid, the same structure for every site: the job, the text written (notes), the answers
 * Fill put on the form ([{ question, answer }]) and the email; the app adds the resume used.
 */
function bidOf(s, j) {
  // The Email card as shown for the job on the panel, else as kept (a draft saved after switching site).
  const email = () => {
    if (j === job()) return readEmailInputs();
    const e = j.email || emptyEmail();
    return { from: String(e.from || "").trim(), to: String(e.to || "").trim(), subject: String(e.subject || "").trim(), body: String(e.body || "").trim() };
  };
  return {
    site: s.id,
    siteName: s.other ? "Other" : s.name,
    jobUrl: j.jobUrl,
    jobDesc: j.jobDesc,
    details: j.details,
    jobTitle: j.jobTitle,
    company: j.company,
    notes: notesFor(j, s),
    // This bid attempt: the app logs one bid for it even when Applied reaches it twice; its draft has it too.
    saveKey: j.saveKey || (j.saveKey = crypto.randomUUID()),
    ...(j.linkId ? { linkId: j.linkId } : {}),
    // Each with where it came from (profile, profile questions, AI, typed): shown with the bid.
    answers: flow.answersForBid(j.sent),
    ...(hasEmail(j) ? { email: { ...email(), ...(j.email?.mailStatus === "sent" && j.email.mailId ? { mailId: j.email.mailId } : {}) } } : {}),
    ...(j.draftId ? { draftId: j.draftId } : {}),
  };
}

/** The panel's job as kept in its draft: without what belongs to this panel now (tab, status, code, bid). */
function draftPanel(j) {
  const { tabId, jobTabId, contactTabId, sentTabId, code, codeStatus, codeWrong, statusText, statusKind, duplicates, working, bidId, tailoredSaved, draftError, ...keep } = j;
  return keep;
}

let draftTimer = null;
let draftPending = null;
/**
 * Keep the job's work as its draft in Job Finder (after each step, and a moment after an edit), so
 * a closed tab or panel loses nothing: Grab job on the job goes on from it. Never fails the step:
 * a problem shows in the bid bar. Not after Applied (the job is cleared then).
 */
async function saveDraft(j = job()) {
  if (draftPending === j) {
    clearTimeout(draftTimer);
    draftPending = null;
  }
  const s = siteOfJob(j);
  if (!s || !app || !j.jobUrl || isLogged(j)) return;
  try {
    const r = await api("/api/site/draft", { method: "POST", json: { ...bidOf(s, j), panel: draftPanel(j) } });
    if (!siteOfJob(j) || isLogged(j)) return; // applied or cleared meanwhile
    if (r.applied) Object.assign(j, { draftId: null, draftError: `${r.status} Grab job again to see it.` });
    else Object.assign(j, { draftId: r.draftId, draftAt: new Date().toISOString(), draftTailored: !!r.tailored, draftError: "" });
  } catch (e) {
    j.draftError = e.message;
  }
  persist();
  if (job() === j) renderSave();
}

/** An edit (answer, text, email, job field): the draft is kept a moment later. */
function draftSoon(j = job()) {
  if (!j.jobUrl || isLogged(j)) return;
  if (draftPending && draftPending !== j) saveDraft(draftPending);
  clearTimeout(draftTimer);
  draftPending = j;
  draftTimer = setTimeout(() => {
    draftPending = null;
    saveDraft(j);
  }, 2500);
}

/**
 * Applied: you submitted the application on the site. The draft becomes the bid (status Applied).
 * `closeTab` (you clicked Applied): once saved, the job's tab you were on is closed.
 */
async function onSave({ closeTab = false } = {}) {
  doing = "save";
  const title = "Applied";
  if (!(await ensureOnline(title))) return;
  const s = site();
  const j = readJobInputs();
  if (!j.jobUrl) return showDialog(title, "Please enter the job URL first.");
  if (isLogged(j)) return;
  // A draft save waiting for an edit goes now: Applied takes the job as it is.
  if (draftPending === j) {
    clearTimeout(draftTimer);
    draftPending = null;
  }
  let openNext = false;
  let saved = null;
  // The tab to close after the save: the job's page you are on (taken now, before you switch tabs),
  // never the panel's own pages or Job Finder.
  const closing = closeTab ? await jobTabToClose(j) : null;
  // The job page's tab and the company's contact page opened for it (LinkedIn): closed once Applied.
  const jobTabs = await tabsOfJob(s, j);
  busy($("saveBid"), true, "Saving…");
  try {
    const r = await api("/api/site/save", { method: "POST", json: bidOf(s, j) });
    j.bidId = r.bidId;
    j.tailoredSaved = !!r.tailored;
    saved = { ok: true, bidId: r.bidId };
    // Auto-bid opens the next link itself.
    openNext = !!j.linkId && state.link?.id === j.linkId && $("autoNext").checked && !remoteRun && !pilot.on;
    // Saved: everything starts clean, as with Grab job (the panel's job and Job Finder's current
    // job: generated resume, answers), so nothing of this bid is carried into the next one.
    resetJob();
    const notCleared = await clearAppJob();
    setStatus(
      `${r.status || `Saved as bid #${r.bidId}.`} Cleared for the next job.${notCleared ? ` Job Finder's job was not cleared: ${notCleared}` : ""}`,
      notCleared ? "error" : "ok"
    );
  } catch (e) {
    setStatus(`Applied failed: ${e.message}`, "error", { error: e });
    await showDialog(title, e.message);
  } finally {
    busy($("saveBid"), false);
    persist();
    render();
  }
  if (openNext) await act.nextLink();
  if (saved && closing != null) await chrome.tabs.remove(closing).catch(() => {});
  if (saved) for (const id of jobTabs) if (id !== closing) await chrome.tabs.remove(id).catch(() => {});
  return saved;
}

/**
 * The tabs opened for job `j` that Applied closes: the job page's (still on this job) and the
 * company's contact page (still on the company's site). Ids of tabs since closed or used for
 * something else are left out.
 */
async function tabsOfJob(s, j) {
  const out = [];
  const jobTab = j.jobTabId != null ? await chrome.tabs.get(j.jobTabId).catch(() => null) : null;
  // Also the page Submit left it on (Workday's Candidate Home: …/jobTasks/completed/application).
  const sentPage = (url) => !!s.sentUrl?.test(url || "") && rootHost(url) === rootHost(j.jobUrl);
  if (jobTab && (sameJobUrl(jobTab.url, j.jobUrl) || (s.jobKey && s.jobKey(jobTab.url) && s.jobKey(jobTab.url) === s.jobKey(j.jobUrl)) || sentPage(jobTab.url))) out.push(jobTab.id);
  // The tab the application was filled and submitted on, left on that page.
  const applyTab = j.tabId != null && j.tabId !== j.jobTabId ? await chrome.tabs.get(j.tabId).catch(() => null) : null;
  if (applyTab && sentPage(applyTab.url)) out.push(applyTab.id);
  // The tab Submit was confirmed on (submitNow), still on the job's site, whatever page it is on.
  const sentTab = j.sentTabId != null && !out.includes(j.sentTabId) ? await chrome.tabs.get(j.sentTabId).catch(() => null) : null;
  if (sentTab && rootHost(sentTab.url) === rootHost(j.jobUrl)) out.push(sentTab.id);
  const contact = j.contactTabId != null ? await chrome.tabs.get(j.contactTabId).catch(() => null) : null;
  if (contact && j.contactUrl && rootHost(contact.url) === rootHost(j.contactUrl)) out.push(contact.id);
  return out;
}

/** The job's tab for Applied to close: the active tab when it is a web page (not Job Finder), else the scraped tab. */
async function jobTabToClose(j) {
  const web = (t) => t?.id != null && /^https?:/i.test(t.url || "") && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(t.url);
  const [active] = await chrome.tabs.query({ active: true, ...inMyWindow() }).catch(() => []);
  if (web(active)) return active.id;
  const scraped = j.tabId != null ? await chrome.tabs.get(j.tabId).catch(() => null) : null;
  return web(scraped) ? scraped.id : null;
}

/** Delete the job's bid (Remove) or its draft (Delete draft) from Job Finder, and clear the job. */
async function onRemove() {
  const j = job();
  const id = j.bidId || j.draftId;
  if (!id) return;
  const draft = !isLogged(j);
  const title = draft ? "Delete draft" : "Remove";
  if (!(await ensureOnline(title))) return;
  const what = draft ? `draft #${id}` : `bid #${id}`;
  if (!(await showDialog(title, `Delete ${what} from Job Finder?\n\nEverything of this job is removed: the ${draft ? "draft" : "bid"}, its resume, the job, the text, the answers and the email (here and in Job Finder).`, { confirm: true, okText: draft ? "Delete" : "Remove" }))) return;
  if (draftPending === j) {
    clearTimeout(draftTimer);
    draftPending = null;
  }
  busy($("removeBid"), true, "Removing…");
  try {
    const r = await api("/api/site/remove", {
      method: "POST",
      json: { bidId: id, siteName: site().name, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company },
    });
    // Job Finder's current job goes too when it is this job (its generated resume, answers).
    const notCleared = tailoredHere(j) || (app?.jobUrl && sameJobUrl(app.jobUrl, j.jobUrl)) ? await clearAppJob() : "";
    resetJob();
    setStatus(
      `${r.found ? `Removed ${draft ? "draft" : "bid"} #${r.bidId}` : `${draft ? "Draft" : "Bid"} #${r.bidId} was already gone`} and cleared the job.${notCleared ? ` Job Finder's job was not cleared: ${notCleared}` : ""}`,
      notCleared ? "error" : "ok"
    );
    refresh();
  } catch (e) {
    setStatus(`Remove failed: ${e.message}`, "error");
  } finally {
    busy($("removeBid"), false);
    persist();
    render();
  }
}

// ---------- project links (Job Finder's Project links page) ----------

let queue = null; // POST /api/links/queue: { total, sites, items, current }, or null

/** Load the links to bid on, and how the link being bid on is now. Never fails. */
async function refreshLinks() {
  const id = state.link?.id;
  try {
    queue = app ? await api("/api/links/queue", { method: "POST", json: { site: state.linkSite, current: id || null } }) : null;
  } catch {
    queue = null; // not connected, turned off, or an older Job Finder
  }
  if (queue && id && state.link?.id === id) {
    // Bid on, skipped or deleted meanwhile (here or in Job Finder).
    state.link = queue.current ? { ...state.link, ...queue.current } : null;
    persist();
  }
  renderLinks();
}

const linkLine = (l) => [l.company, l.site, l.source && `from ${l.source}`].filter(Boolean).join(" · ");

function renderLinks() {
  const l = state.link;
  // Shown while Auto-bid runs, also once the list is empty (its log says how it went).
  $("linksCard").hidden = !pilot.on && !pilot.log.length && (!queue || (!queue.total && !l));
  renderPilot();
  if ($("linksCard").hidden || !queue) return;
  $("linksCount").textContent = `${queue.total} to bid`;

  // The job sites first (also with no links), then the other sites the links are on. Job sites:
  // Job Finder's (its Job sites page: Site Bidder's options and added sites, in its order), else
  // (an older Job Finder) this extension's site options.
  const sel = $("linksSite");
  const count = new Map(queue.sites.map((s) => [s.name, s.n]));
  const defined = Array.isArray(queue.defined)
    ? queue.defined.map(String)
    : SITES.filter((s) => s.id !== OTHER_ID).map((s) => s.name).sort((a, b) => a.localeCompare(b));
  const others = queue.sites.map((s) => s.name).filter((n) => !defined.includes(n));
  if (state.linkSite && !defined.includes(state.linkSite) && !others.includes(state.linkSite)) others.push(state.linkSite);
  others.sort((a, b) => a.localeCompare(b));
  const option = (value, text) => Object.assign(el("option", "", text), { value });
  const group = (label, names) => {
    const g = Object.assign(el("optgroup"), { label });
    g.append(...names.map((n) => option(n, `${n} (${count.get(n) || 0})`)));
    return g;
  };
  const siteKey = [queue.total, ...[...defined, ...others].map((n) => `${n}:${count.get(n) || 0}`)].join();
  // Not while its list is open (it would close), unless what it lists changed.
  if (document.activeElement !== sel || sel.dataset.key !== siteKey) {
    sel.dataset.key = siteKey;
    sel.replaceChildren(option("", `All sites (${queue.total})`), group("Job sites", defined), ...(others.length ? [group("Other sites", others)] : []));
    sel.value = state.linkSite;
  }
  // While Auto-bid runs, it alone opens the links.
  enable("nextLink", !pilot.on && queue.items.some((x) => x.id !== l?.id));
  sel.disabled = pilot.on;

  $("linkNow").hidden = !l;
  if (l) {
    $("linkNowTitle").textContent = l.title || l.url;
    const what = l.bidId ? `Bid #${l.bidId}` : { skipped: "Skipped", bid: "Marked as bid" }[l.status] || (job().linkId === l.id ? "Bidding on it" : "Open: Grab job on its tab");
    $("linkNowMeta").textContent = [`#${l.id}`, what, linkLine(l)].filter(Boolean).join(" · ");
    $("skipLink").hidden = l.status !== "new" || !!l.bidId;
    enable("skipLink", !pilot.on);
    $("dropLink").disabled = pilot.on;
  }

  const items = queue.items.filter((x) => x.id !== l?.id);
  $("linksBox").hidden = !items.length;
  $("linksListCount").textContent = String(items.length);
  // Drawn when it changes, so it doesn't jump while you scroll it.
  const key = items.map((x) => `${x.id}${x.openedAt ? "o" : ""}`).join();
  if ($("linksList").dataset.key === key) return;
  $("linksList").dataset.key = key;
  $("linksList").replaceChildren(
    ...items.map((x) => {
      const b = Object.assign(el("button"), { type: "button", title: x.url });
      b.append(el("div", "t", x.title || x.url), el("div", "hint", [linkLine(x), x.openedAt && "opened before"].filter(Boolean).join(" · ")));
      b.addEventListener("click", () => act.nextLink(x.id));
      const li = el("li");
      li.append(b);
      return li;
    })
  );
}

/** Show a link's page in a new tab and switch to its job site. Returns the tab. */
async function showLinkTab(l) {
  if (!/^https?:\/\//i.test(l.url)) throw new Error("The link is not a web address.");
  const tab = await chrome.tabs.create({ url: l.url, ...toMyWindow() });
  state.link = { ...l, tabId: tab.id };
  switchSite((siteForUrl(l.url) || siteById(OTHER_ID)).id);
  return tab;
}

/** Open a project link to bid on: the one with this id, else the next one. */
async function onNextLink(id = null) {
  if (!(await ensureOnline("Project links"))) return;
  try {
    const json = Number.isInteger(id) ? { id } : { site: state.linkSite, after: state.link?.id || null };
    const { link } = await api("/api/links/open", { method: "POST", json });
    if (!link) return flashHint("No more project links to bid on.");
    await showLinkTab(link);
    flashHint(`Opened project link #${link.id}. When its page is there: Grab job.`, "ok");
  } catch (e) {
    flashHint(`Project links: ${e.message}`, "bad");
  }
  await refreshLinks();
}

async function onSkipLink() {
  const l = state.link;
  if (!l || !(await ensureOnline("Project links"))) return;
  try {
    await api("/api/links/status", { method: "POST", json: { id: l.id, status: "skipped" } });
    state.link = null;
    persist();
  } catch (e) {
    flashHint(`Project links: ${e.message}`, "bad");
    return;
  }
  await act.nextLink();
}

/**
 * The project link a grabbed job belongs to (its id), or null: the same job, or a page in the link's
 * tab or in one opened from it (the company's own application form).
 */
async function linkOfTab(tab, url) {
  const l = state.link;
  if (!l || l.bidId) return null;
  if (sameJobUrl(l.url, url)) return l.id;
  // Another job of the same job site, e.g. one of LinkedIn's "similar jobs".
  if (siteForUrl(l.url) && rootHost(l.url) === rootHost(url)) return null;
  let t = tab;
  for (let i = 0; t && i < 6; i++) {
    if (t.id === l.tabId) return l.id;
    t = t.openerTabId ? await chrome.tabs.get(t.openerTabId).catch(() => null) : null;
  }
  return null;
}

/** Not this job: the job is not the link's, which stays in the list. */
function onDropLink() {
  const id = state.link?.id;
  for (const j of Object.values(state.jobs)) if (j.linkId === id && !isLogged(j)) j.linkId = null;
  state.link = null;
  persist();
  refreshLinks();
}

// ---------- Auto-bid: every project link in turn, by itself ----------
// Opens the next link (of the site chosen in the card), waits for its page, then runs Grab job with
// every After Grab step (Generate resume, Scrape questions, Fill on page, Submit; Job Finder's Minimum
// match to bid still counts). Submitted and confirmed by the site: Applied logs the bid (the link
// becomes "bid") and its tab is closed. Anything else stops that job where it is: it stays a draft
// in Job Finder (kept after each step, as always) with its tab open, and the next link opens. Every
// dialog is answered Cancel. A link is tried once per run, so drafts don't come round again.

const pilot = { on: false, stopping: false, tried: new Set(), asked: "", state: "", stateKind: "", log: [], counts: { applied: 0, draft: 0, skipped: 0, failed: 0 } };
// A run started by Job Finder's schedule (lib/scheduler.js): pilot.sched is its window,
// pilot.stopBySched why the schedule stopped it.
/** Auto-bid was asked to stop: the step running now is the last one (nothing is submitted after it). */
const pilotStop = () => pilot.on && pilot.stopping;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Sleep that ends early on Stop. */
async function pilotSleep(ms) {
  for (let t = 0; t < ms && !pilot.stopping; t += 250) await sleep(Math.min(250, ms - t));
}
const numInput = (id, min, max) => {
  const v = $(id).value.trim();
  const n = Number(v);
  return v === "" || !Number.isFinite(n) ? null : Math.min(max, Math.max(min, Math.round(n)));
};
/** Seconds between two links (5 when empty). */
const pilotWait = () => numInput("pilotWait", 0, 600) ?? 5;
/** Most links in one run (null: all). */
const pilotMax = () => numInput("pilotMax", 1, 500);

function pilotSay(text, kind = "") {
  Object.assign(pilot, { state: text, stateKind: kind });
  renderPilot();
}

/** One line in the Auto-bid log: kind "ok" (applied) | "draft" | "skip" (no one to contact) | "bad" (not grabbed). */
function pilotLog(kind, link, text) {
  pilot.counts[{ ok: "applied", draft: "draft", skip: "skipped" }[kind] || "failed"]++;
  pilot.log.unshift({ kind, label: { ok: "Applied", draft: "Draft", skip: "Skipped", bad: "Not bid" }[kind], title: link.title || link.url, id: link.id, text });
  pilot.log.length = Math.min(pilot.log.length, 100);
  renderPilot();
}

function renderPilot() {
  $("pilotStart").hidden = pilot.on;
  $("pilotStop").hidden = !pilot.on;
  $("pilotStop").disabled = pilot.stopping;
  $("pilotStop").textContent = pilot.stopping ? "Stopping…" : "Stop";
  enable("pilotStart", !!app && !!queue?.total);
  $("pilotWait").disabled = pilot.on;
  $("pilotMax").disabled = pilot.on;
  const { applied, draft, skipped, failed } = pilot.counts;
  const tally = pilot.log.length ? ` (${[`${applied} applied`, `${draft} draft${draft === 1 ? "" : "s"}`, skipped && `${skipped} skipped`, failed && `${failed} not bid`].filter(Boolean).join(", ")})` : "";
  pushBidder();
  const p = $("pilotState");
  p.hidden = !pilot.state;
  p.textContent = `${pilot.state}${tally}`;
  p.className = `hint pilot-state ${pilot.stateKind}`;
  const log = $("pilotLog");
  log.hidden = !pilot.log.length;
  const key = pilot.log.map((x) => `${x.id}${x.kind}`).join();
  if (log.dataset.key === key) return;
  log.dataset.key = key;
  log.replaceChildren(
    ...pilot.log.map((x) => {
      const li = el("li", x.kind);
      li.append(el("b", "", x.label), `#${x.id} ${x.title}`, x.text ? el("div", "hint", x.text) : "");
      return li;
    })
  );
}

/** Wait until the tab has loaded, then a moment for its scripts to draw the job. False: closed or too slow. */
async function waitForTab(tabId, { timeout = 45000, settle = 3000 } = {}) {
  for (let t = 0; t < timeout && !pilot.stopping; t += 500) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === "complete") {
      await pilotSleep(settle);
      return true;
    }
    await sleep(500);
  }
  return false;
}

/** In-page: whether the page is an error page (404, "Page not found", job removed). Runs in the tab. */
function notFoundInPage() {
  const NOT_FOUND = /\b404\b|page (?:was )?not found|page (?:does not|doesn't|cannot be found|can't be found|could not be found)|not be found|no longer (?:available|exists|accepting)|job (?:is )?(?:not found|unavailable|expired|closed|removed|has been removed)|this job (?:has expired|is no longer)|posting (?:has been removed|is closed|has expired)|position (?:has been filled|is no longer)/i;
  const title = document.title || "";
  if (NOT_FOUND.test(title) && /\b404\b|not found|no longer|expired|removed|unavailable/i.test(title)) return title.trim().slice(0, 120);
  // The main headings, and a short page: an error page says it up front, a job page has much more text.
  const heads = [...document.querySelectorAll("h1, h2, [role=heading]")].slice(0, 6).map((h) => (h.innerText || "").trim()).filter(Boolean);
  const hit = heads.find((h) => h.length < 160 && NOT_FOUND.test(h));
  if (hit) return hit.slice(0, 120);
  const text = (document.body?.innerText || "").trim();
  if (text.length < 1500) {
    const m = text.match(NOT_FOUND);
    if (m) return (text.split("\n").find((l) => NOT_FOUND.test(l)) || m[0]).trim().slice(0, 120);
  }
  return "";
}

/** The tab's page is a 404 / "Page not found" / job removed page: what it says, else "". */
async function pageNotFound(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: notFoundInPage });
    return String(res?.result || "");
  } catch {
    return ""; // can't read it: Grab job says what's wrong
  }
}

/** Auto-bid: the link's job page is gone or can't be grabbed: marked skipped in Job Finder (not opened again). */
async function pilotSkipLink(link, why) {
  await api("/api/links/status", { method: "POST", json: { id: link.id, status: "skipped" } }).catch((e) => console.warn("Link not marked skipped:", e.message));
  if (state.link?.id === link.id) state.link = null;
  resetJob();
  await clearAppJob();
  persist();
  pilotLog("skip", link, why);
}

/**
 * Auto-bid: the link was opened but not bid on (a draft, a page that didn't load): Job Finder gives
 * it back, so other devices may bid on it now instead of hours later. Never fails.
 */
async function pilotReleaseLink(link) {
  await api("/api/links/release", { method: "POST", json: { id: link.id } }).catch((e) => console.warn("Link not released:", e.message));
}

/** Bid on the link open in `tab`: Grab job and every After Grab step. Returns onGrab's { grabbed, applied, bidId }. */
async function pilotBid(tab) {
  pilot.asked = "";
  const front = () => chrome.tabs.update(tab.id, { active: true }).catch(() => {});
  await front();
  let out = await act.grab();
  // Not grabbed and nothing was asked: the page may still be drawing the job. Once more, a bit later.
  if (!out?.grabbed && !pilot.asked && !pilot.stopping && (await chrome.tabs.get(tab.id).catch(() => null))) {
    await pilotSleep(6000);
    if (!pilot.stopping) {
      await front();
      out = await act.grab();
    }
  }
  return out || { grabbed: false };
}

/**
 * Start Auto-bid. `opts` (from the schedule, lib/scheduler.js): { key, site, max } — no
 * question is asked; resolves { error } or { noLinks, message } when it doesn't start.
 */
// True from the moment a start begins (its checks and the Start dialog) until its run ends: a
// scheduled start and a click can't both pass "not running" and run two loops.
let pilotStarting = false;

async function onPilotStart(opts = null) {
  if (pilot.on || pilotStarting) return opts ? { error: "Auto-bid is already running or starting." } : undefined;
  pilotStarting = true;
  try {
    return await pilotStartRun(opts);
  } finally {
    pilotStarting = false;
  }
}

async function pilotStartRun(opts) {
  const title = "Auto-bid the links";
  if (pilot.on) return opts ? { error: "Auto-bid is already running." } : undefined;
  let max;
  if (opts) {
    if (!(await chrome.permissions.contains({ origins: ["<all_urls>"] }).catch(() => false)))
      return { error: "Site Bidder may not read pages on this computer yet: click Grab job in its side panel once and choose Allow." };
    const err = await refresh();
    if (err) return { error: err };
    if (app.device?.enabled === false) return { error: "Site Bidder is turned off for this device in Job Finder." };
    if (!app.resume) return { error: "Site Bidder has no resume on this device: choose it in Job Finder → Devices." };
    // Its job site is the Project links card's (shown here as it runs).
    state.linkSite = String(opts.site || "").slice(0, 80);
    persist();
    await refreshLinks();
    const n = state.linkSite ? queue?.items?.length || 0 : queue?.total || 0;
    if (!n) return { noLinks: true, message: `no project links to bid on${state.linkSite ? ` on ${state.linkSite}` : ""}` };
    max = opts.max ?? null;
  } else {
    // The page access prompt needs this click.
    if (!(await pageAccess())) return;
    if (!(await ensureOnline(title))) return;
    if (!app.resume) return showDialog(title, "Please choose the resume Site Bidder uses on this device in Job Finder → Devices.");
    await refreshLinks();
    const n = state.linkSite ? queue?.items?.length || 0 : queue?.total || 0;
    if (!n) return showDialog(title, `No project links to bid on${state.linkSite ? ` on ${state.linkSite}` : ""}.`);
    max = pilotMax();
    const notes = [
      !app.openaiKeySet && "Your OpenAI API key is not set in Job Finder: no tailored resume, and AI answers nothing (only your profile does).",
      "Jobs below Job Finder's Minimum match to bid (Job match conditions) are not bid on; they stay drafts.",
      !$("attachResume").checked && "“Attach my resume” is off: the resume is not uploaded.",
    ].filter(Boolean);
    const ok = await showDialog(
      title,
      `Bid on ${max && max < n ? `${max} of the ` : ""}${n} project link${n === 1 ? "" : "s"}${state.linkSite ? ` on ${state.linkSite}` : ""}, one after another, by itself?\n\n` +
        "For each link: Grab job, Generate resume, Scrape questions, Fill on page, then Submit: the application is SENT when the form was filled with no problems, and marked Applied once the site confirms it.\n\n" +
        "LinkedIn jobs reach the company instead: an email to the address in the job description is SENT with Mail Box; without one, the contact form of the company's website (from its LinkedIn page) is filled and SENT. The resume is generated only then; no address and no contact form: the link is skipped.\n\n" +
        "A job that can't be submitted stays a draft (finish it yourself later from Job Finder); its tab is closed and the next link opens. Every question is answered Cancel (already bid, not a real job…).\n\n" +
        `${notes.length ? `${notes.join("\n")}\n\n` : ""}Keep this panel open and don't use this window's tabs while it runs.`,
      { confirm: true, okText: "Start" }
    );
    if (!ok) return;
  }

  Object.assign(pilot, {
    on: true, stopping: false, tried: new Set(), asked: "", log: [], counts: { applied: 0, draft: 0, skipped: 0, failed: 0 },
    sched: opts?.key || null, stopBySched: "",
  });
  $("linksBox").open = false;
  const wait = pilotWait();
  let done = 0;
  let end = "";
  let endKind = "ok";
  render();
  try {
    // The pages it opens can't stop it with a browser dialog (alert, confirm, "Leave site?"): they
    // are answered by themselves until it ends (lib/nodialogs.js).
    await muteDialogs(myWindowId);
    while (!pilot.stopping) {
      if (max && done >= max) {
        end = `Done: ${done} link${done === 1 ? "" : "s"} (the most you set).`;
        break;
      }
      if (await refresh()) {
        [end, endKind] = ["Stopped: Job Finder can't be reached.", "error"];
        break;
      }
      if (app.device?.enabled === false) {
        [end, endKind] = ["Stopped: Site Bidder is turned off for this device in Job Finder.", "error"];
        break;
      }
      let link;
      try {
        ({ link } = await api("/api/links/open", { method: "POST", json: { site: state.linkSite, after: state.link?.id || null, exclude: [...pilot.tried] } }));
      } catch (e) {
        [end, endKind] = [`Stopped: ${e.message}`, "error"];
        break;
      }
      // An older Job Finder ignores `exclude`: a link tried in this run means the list went round.
      if (!link || pilot.tried.has(link.id)) {
        end = `Done: no more project links${state.linkSite ? ` on ${state.linkSite}` : ""}.`;
        break;
      }
      pilot.tried.add(link.id);
      done++;
      const what = link.title || link.url;
      pilotSay(`Link ${done}${max ? `/${max}` : ""}: opening #${link.id} ${what}…`);
      let tab;
      try {
        tab = await showLinkTab(link);
      } catch (e) {
        pilotLog("bad", link, e.message);
        await pilotReleaseLink(link);
        continue;
      }
      persist();
      refreshLinks();
      if (!(await waitForTab(tab.id))) {
        await pilotReleaseLink(link);
        if (pilot.stopping) break;
        pilotLog("bad", link, "The page did not load (or its tab was closed).");
        chrome.tabs.remove(tab.id).catch(() => {});
        continue;
      }
      // A 404 / "Page not found" / removed job: nothing to grab, so skipped and on to the next link.
      const gone = await pageNotFound(tab.id);
      if (gone) {
        chrome.tabs.remove(tab.id).catch(() => {});
        await pilotSkipLink(link, `Page not found (“${gone}”).`);
        await refreshLinks();
        continue;
      }
      pilotSay(`Link ${done}${max ? `/${max}` : ""}: bidding on #${link.id} ${what}…`);
      // Grab job failing in any way (an error included) skips this link; it never stops the run.
      let out;
      try {
        out = await pilotBid(tab);
      } catch (e) {
        out = { grabbed: false, error: e.message };
      }
      // Why it stopped short: the question answered Cancel, else the job's status line.
      const why = pilot.asked ? `Cancelled “${pilot.asked}”` : out.error || job().statusText;
      // Tabs opened for a job not bid (draft / not grabbed): its page and the company's contact page.
      const leftOpen = out.applied || out.skipped || !out.grabbed ? [] : await tabsOfJob(site(), job()).catch(() => []);
      if (!out.grabbed && !pilot.stopping) {
        // Grab job did not work on the page: the link is skipped and the next one opens.
        chrome.tabs.remove(tab.id).catch(() => {});
        await pilotSkipLink(link, `Grab job did not work: ${why || "no job found on the page."}`);
        await refreshLinks();
        if (!pilot.stopping && wait) {
          pilotSay(`Waiting ${wait} s before the next link…`);
          await pilotSleep(wait * 1000);
        }
        continue;
      }
      if (out.applied) {
        pilotLog("ok", link, `Bid #${out.bidId}${out.via ? ` (${out.via})` : ""}.`);
      } else if (out.skipped) {
        // LinkedIn: no email in the job and no contact form on the company's website.
        pilotLog("skip", link, out.why);
      } else if (out.grabbed) {
        const j = job();
        pilotLog("draft", link, [j.draftId && `Draft #${j.draftId}.`, why].filter(Boolean).join(" "));
      } else pilotLog("bad", link, why || "Not grabbed.");
      // Not bid on here (a draft, or stopped before it): other devices may take it now.
      if (!out.applied && !out.skipped) await pilotReleaseLink(link);
      // Moving on to the next link: its tab is closed, bid or not (a draft is finished from Job Finder).
      for (const id of new Set([tab.id, ...leftOpen])) chrome.tabs.remove(id).catch(() => {});
      await refreshLinks();
      if (!pilot.stopping && wait) {
        pilotSay(`Waiting ${wait} s before the next link…`);
        await pilotSleep(wait * 1000);
      }
    }
    if (pilot.stopping) end = pilot.stopBySched || "Stopped.";
  } catch (e) {
    [end, endKind] = [`Stopped: ${e.message}`, "error"];
  } finally {
    await unmuteDialogs();
    // How it ended, for the schedule (lib/scheduler.js), saved before it shows as ended.
    await chrome.storage.local
      .set({ pilotLast: { sched: pilot.sched, at: Date.now(), end: end || "Stopped.", kind: endKind, done, byHand: pilot.stopping && !pilot.stopBySched } })
      .catch(() => {});
    Object.assign(pilot, { on: false, stopping: false, sched: null, stopBySched: "" });
    pilotSay(end || "Stopped.", endKind);
    render();
    refreshLinks();
  }
}

function onPilotStop() {
  if (!pilot.on) return;
  pilot.stopping = true;
  pilotSay("Stopping after the step running now (nothing is submitted after it)…");
}

// ---------- Site Bidder control (Job Finder → Devices) ----------
// With "Allow remote control" on, the background worker (lib/remote.js) keeps Site Bidder
// connected to Job Finder. Its Devices page runs this panel's actions here (runRemote); their
// dialogs are answered there.

let remoteRun = false;
let remoteNote = null; // the last status line of the remote action
let remoteAsked = ""; // the last dialog it showed (when it stopped there)
// Every action, run once at a time (see exclusive): from its button, After Grab and Job Finder.
const act = {
  detect: exclusive("detectSite", onDetect), // Job Finder only: no button here
  grab: exclusive("grabJob", onGrab),
  // A step that asks for an emailed code starts waiting for it (Mail Box).
  scrape: exclusive("scrape", async (...a) => {
    const r = await onScrape(...a);
    waitForCodeIfAsked();
    return r;
  }),
  fill: exclusive("fill", onFill),
  submit: exclusive("submitApp", onSubmit),
  quickApply: exclusive("submitApp", onQuickApply),
  answer: exclusive("answerForm", onAnswerForm),
  resume: exclusive("genResume", onGenerateResume),
  removeGenerated: exclusive("removeGenerated", onRemoveGenerated),
  download: exclusive("downloadResume", () => downloadResume($("downloadResume"), "/api/site/resume", { jobUrl: readJobInputs().jobUrl })),
  downloadPdf: exclusive("downloadResumePdf", () => downloadResume($("downloadResumePdf"), "/api/site/resume", { jobUrl: readJobInputs().jobUrl, format: "pdf" })),
  save: exclusive("saveBid", onSave),
  remove: exclusive("removeBid", onRemove),
  email: exclusive("genEmail", onGenerateEmail),
  fillEmail: exclusive("fillEmail", onFillEmail),
  sendMail: exclusive("sendMail", onSendMail),
  fillCode: exclusive("fillCode", onFillCode),
  nextLink: exclusive("nextLink", onNextLink),
  skipLink: exclusive("skipLink", onSkipLink),
};
const REMOTE_ACTIONS = {
  grab: () => act.grab(),
  write: () => act.scrape(),
  resume: () => act.resume(),
  fill: () => fillThenSubmit(),
  save: () => act.save(),
  email: () => act.email(),
  nextLink: () => act.nextLink(),
  skipLink: () => act.skipLink(),
  pilotStart: startPilotRemote,
};

/** Auto-bid from Job Finder: answers once it runs (or didn't start), not when the whole run ends. */
const LINK_ACTIONS = new Set(["nextLink", "skipLink", "pilotStart"]);

async function startPilotRemote() {
  let ended = false;
  const run = onPilotStart().finally(() => (ended = true));
  run.catch(() => {});
  while (!ended && !pilot.on) await sleep(200);
  if (pilot.on) remoteNote = { text: "Auto-bid started.", kind: "ok" };
}

async function runRemote(action, args = {}) {
  // Stop works while Auto-bid runs (it is the only thing that does).
  if (action === "pilotStop") {
    if (!pilot.on) return { status: "Auto-bid is not running.", kind: "" };
    onPilotStop();
    return { status: "Auto-bid stops after the step running now.", kind: "ok" };
  }
  if (pilot.on) return { error: "Site Bidder is auto-bidding the project links on that computer: stop it first." };
  // The Project links card's job site (Next link and Auto-bid take only its links): as its picker.
  if (action === "linkSite") {
    state.linkSite = String(args.site || "").slice(0, 80);
    persist();
    await refreshLinks();
    pushBidder();
    return { status: state.linkSite ? `Project links: ${state.linkSite} only.` : "Project links: all sites.", kind: "ok" };
  }
  if (remoteRun || running.size) return { error: "Site Bidder is already running an action on that computer." };
  remoteRun = true;
  remoteNote = null;
  remoteAsked = "";
  pushBidder();
  try {
    // Detect works the same in every mode; it reports in the tab hint, not the status line.
    if (action === "detect") {
      const r = await act.detect();
      if (r) return { status: r.text, kind: "ok", site: r.site, jobPage: r.jobPage };
      return { status: remoteNote?.text || "Could not detect the site.", kind: remoteNote?.kind || "error" };
    }
    const fn = REMOTE_ACTIONS[action];
    if (!fn) return { error: `Unknown action ${action}.` };
    await fn();
    // What it did: its status line; else the question it stopped at.
    if (remoteNote?.text) return { status: LINK_ACTIONS.has(action) ? remoteNote.text : `${site().name}: ${remoteNote.text}`, kind: remoteNote.kind || "ok" };
    if (remoteAsked) return { status: `${site().name}: stopped — ${remoteAsked}`, kind: "error" };
    return { status: `${site().name}: done.`, kind: "ok" };
  } catch (e) {
    return { error: e.message || String(e) };
  } finally {
    remoteRun = false;
    pushBidder();
  }
}

// The side panel's own window (a runner's is in its address, myWindowId at the top).
const myWindowKnown = () => {
  pushBidder();
  showRunner().catch(() => {});
};
if (RUNNER_FOR != null) setTimeout(myWindowKnown, 0);
else
  chrome.windows.getCurrent()
    .then((w) => {
      myWindowId = w.id;
      myWindowKnown();
    })
    .catch(() => {});

// ---------- The schedule's own Site Bidder window (lib/scheduler.js, the "runner") ----------
// While the runner bids in this side panel's window, it does what the schedule and Job Finder ask
// there: this panel leaves them to it (both would do them).

let runnerHere = false;

async function showRunner() {
  const { bidRunner } = await chrome.storage.local.get("bidRunner");
  runnerHere = RUNNER_FOR == null && myWindowId != null && bidRunner?.target === myWindowId;
  const p = $("runnerBar");
  p.textContent = RUNNER_FOR != null
    ? "Opened by Job Finder's schedule to run Auto-bid in the browser window on its left (no side panel was open). It closes by itself when the schedule's window ends; closing it skips the rest of that window."
    : runnerHere
      ? "The schedule's Auto-bid runs in its own Site Bidder window, next to this one: Job Finder and the schedule use that one until it closes."
      : "";
  p.hidden = !p.textContent;
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "bidRunner" in changes) showRunner().catch(() => {});
});
if (RUNNER_FOR != null) document.title = "Site Bidder: schedule";

// ---------- Job Finder → Devices → Site Bidder control ----------

/** The settings boxes as saved (they were changed from Job Finder or another panel). */
async function showSettings() {
  const { auto, manual } = await readSettings();
  const num = (v) => (v == null ? "" : String(v));
  // Not the box you are typing in.
  const put = (id, v) => document.activeElement !== $(id) && ($(id).value = v);
  put("pilotWait", num(auto.pilotWait));
  put("pilotMax", num(auto.pilotMax));
  for (const k of ["autoResume", "autoScrape", "autoFill", "autoSubmit", "autoNext"]) $(k).checked = auto[k];
  for (const k of ["useAi", "attachResume", "humanInput", "emailAttach", "autoFillCode"]) $(k).checked = manual[k];
  showResumeFormat(manual.resumeFormat);
  render();
}
// What Job Finder shows of this panel: its job site, the job and its steps, the project link,
// Auto-bid. Sent to the background worker (lib/remote.js) over a port whenever it changes; it
// passes it on to Job Finder over the Remote view connection. The port closing (this panel
// closed) tells it the panel is gone.

let bidderPort = null;
let bidderTimer = 0;
let bidderSent = "";

function bidderStatus() {
  const j = job();
  const match = j.match?.score ?? (tailoredHere(j) ? app?.result?.match?.score : null) ?? null;
  const l = state.link;
  return {
    windowId: myWindowId,
    app: !!app,
    device: app?.device?.name || "",
    enabled: app?.device?.enabled !== false,
    resume: !!app?.resume,
    site: { id: state.site, name: site().name },
    job: {
      title: j.jobTitle || "",
      company: j.company || "",
      url: j.jobUrl || "",
      grabbed: !!j.jobDesc.trim(),
      match,
      resume: tailoredHere(j),
      written: hasText(j) || hasAnswers(j),
      questions: (j.form || []).length,
      filled: !!j.filledAt,
      bidId: j.bidId || null,
      draftId: j.draftId || null,
      status: j.statusText || "",
      kind: j.statusKind || "",
    },
    busy: running.size > 0 || remoteRun,
    link: l ? { id: l.id, title: l.title || "", url: l.url || "", status: l.status || "", bidId: l.bidId || null } : null,
    // The job sites the Project links card's filter offers (Job Finder shows the same picker).
    links: queue
      ? {
          total: queue.total || 0,
          site: state.linkSite || "",
          sites: (queue.sites || []).map((s) => ({ name: s.name, n: s.n })),
          defined: Array.isArray(queue.defined) ? queue.defined.map(String) : null,
        }
      : null,
    pilot: {
      on: pilot.on,
      stopping: pilot.stopping,
      state: pilot.state,
      kind: pilot.stateKind,
      counts: pilot.counts,
      log: pilot.log.slice(0, 5).map((x) => ({ kind: x.kind, label: x.label, id: x.id, title: x.title, text: x.text })),
    },
  };
}

function connectBidder() {
  try {
    bidderPort = chrome.runtime.connect({ name: "jf-bidder" });
  } catch {
    bidderPort = null;
    return;
  }
  bidderSent = "";
  // The worker was stopped (Chrome restarts idle ones): connect again and resend.
  bidderPort.onDisconnect.addListener(() => {
    bidderPort = null;
    setTimeout(() => {
      connectBidder();
      pushBidder();
    }, 1000);
  });
}

/** Send the status soon (changes that come together go once), when it changed. */
function pushBidder() {
  if (bidderTimer) return;
  bidderTimer = setTimeout(() => {
    bidderTimer = 0;
    if (!bidderPort) connectBidder();
    let st;
    try {
      st = JSON.stringify(bidderStatus());
    } catch {
      return; // not set up yet
    }
    if (st === bidderSent || !bidderPort) return;
    try {
      bidderPort.postMessage({ type: "status", status: JSON.parse(st) });
      bidderSent = st;
    } catch {
      bidderPort = null;
    }
  }, 300);
}

// ---------- Job Finder's schedule (lib/scheduler.js): start / stop Auto-bid, its state ----------

async function schedStart({ key, work, max }) {
  if (pilot.on) return { error: "Auto-bid is already running." };
  if (remoteRun || running.size) return { error: "Site Bidder is running an action in its side panel." };
  let result = null;
  let ended = false;
  onPilotStart({ key, site: work?.site || "", max: max ?? null })
    .then((r) => (result = r))
    .catch((e) => (result = { error: e.message || String(e) }))
    .finally(() => (ended = true));
  while (!ended && !pilot.on) await sleep(200);
  if (pilot.on) return { ok: true };
  return result?.noLinks || result?.error ? result : { error: "Auto-bid did not start." };
}

function onSchedMessage(msg, respond) {
  if (msg.action === "status") {
    respond({ on: pilot.on, stopping: pilot.stopping, sched: pilot.sched || null, busy: running.size > 0 || remoteRun || (pilotStarting && !pilot.on), windowId: myWindowId });
    return false;
  }
  if (msg.action === "start") {
    schedStart(msg).then(respond);
    return true;
  }
  if (msg.action === "stop") {
    if (pilot.on && pilot.sched === msg.key) {
      pilot.stopBySched = String(msg.message || "Stopped by the schedule.");
      onPilotStop();
    }
    respond({ ok: true });
  }
  return false;
}

/** The schedule set in Job Finder for Auto-bid here, what it does now and next (read-only). */
async function renderSchedule() {
  const { bidSchedule, bidSchedRun: st, bidSchedLast: last } = await chrome.storage.local.get(["bidSchedule", "bidSchedRun", "bidSchedLast"]);
  const sched = normalizeSchedule(bidSchedule);
  const p = $("pilotSched");
  if (!sched.slots.length) {
    p.hidden = true;
    return;
  }
  const lines = sched.slots.map((x) => `${daysText(x.days)} ${x.start}–${x.end}: ${x.works.map((w) => w.site || "all sites").join(" → ")}`);
  const nx = nextWindow(sched, Date.now());
  const tz = sched.tz;
  const now = st ? `Now, until ${clock(st.endAt, tz)}: ${st.message}` : sched.enabled && nx ? `Next: ${when(nx.startAt, Date.now(), tz)}–${clock(nx.endAt, tz)}.` : "";
  p.textContent = [`Schedule from Job Finder (${sched.enabled ? "on" : "off"}${tz ? `, ${tz} time` : ""}): ${lines.join("; ")}.`, now, last && !st ? `Last: ${last.message}` : ""].filter(Boolean).join(" ");
  p.className = `hint pilot-sched ${st && /^Waiting/.test(st.message || "") ? "warn" : ""}`;
  p.hidden = false;
  // A window can start while the card is hidden (no links shown yet).
  if (st) $("linksCard").hidden = false;
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ["bidSchedule", "bidSchedRun", "bidSchedLast"].some((k) => k in changes)) renderSchedule().catch(() => {});
});
setInterval(() => document.visibilityState === "visible" && renderSchedule().catch(() => {}), 60_000);
renderSchedule().catch(() => {});

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.type === "jf-sched") {
    // Only the panel of the window the schedule uses answers (the runner, when it bids in this one).
    if (runnerHere || myWindowId == null || (msg.windowId != null && msg.windowId !== myWindowId)) return false;
    return onSchedMessage(msg, respond);
  }
  if (msg?.type === "jf-remote-panel") {
    // Only the panel in the remote tab's window answers (the runner, when it bids in this one).
    if (runnerHere || (msg.windowId != null && myWindowId != null && msg.windowId !== myWindowId)) return false;
    runRemote(msg.action, { site: msg.site }).then(respond);
    return true;
  }
  if (msg?.type === "jf-remote-changed") showRemoteState(msg);
  if (msg?.type === "jf-mouse-changed") showMouseState(msg);
  return false;
});

// ---------- Settings → "Connect to the Mouse server" (lib/mouse.js, mouse-server/) ----------

function showMouseState(m) {
  const p = $("mouseState");
  $("mouseTools").hidden = !$("mouseConnect").checked;
  if (!$("mouseConnect").checked || !m || m.state === "off") {
    p.hidden = true;
    return;
  }
  const scr = m.screen ? ` (screen ${m.screen.width}×${m.screen.height})` : "";
  const text = {
    connected: `Connected to the Mouse server${scr}.`,
    connecting: "Connecting to the Mouse server…",
    error: `Not connected: ${m.error || "the Mouse server can't be reached"} Retrying by itself.`,
  }[m.state];
  p.textContent = text || "";
  p.className = `hint remote-state ${m.state === "connected" ? "ok" : m.state === "error" ? "error" : ""}`;
  p.hidden = !text;
}

async function initMouseConnect() {
  const { mouseConnect } = await chrome.storage.local.get("mouseConnect");
  $("mouseConnect").checked = !!mouseConnect;
  $("mouseConnect").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ mouseConnect: e.target.checked });
    showMouseState(e.target.checked ? { state: "connecting" } : null);
  });
  $("testMouse").addEventListener("click", testRealMouse);
  showMouseState(await chrome.runtime.sendMessage({ type: "jf-mouse-state" }).catch(() => null));
}

/** Test: put a test button on this tab and click it with the real mouse (lib/human.js). */
async function testRealMouse() {
  const btn = $("testMouse");
  const p = $("mouseState");
  const say = (text, kind) => {
    p.textContent = text;
    p.className = `hint remote-state ${kind}`;
    p.hidden = false;
  };
  btn.disabled = true;
  try {
    const m = await chrome.runtime.sendMessage({ type: "jf-mouse-reconnect" }).catch(() => null);
    if (m?.state !== "connected") return say("The Mouse Server isn't running on this computer: install it (Mouse-Server-Setup.exe) or start it from the Start menu, then try again.", "error");
    const [tab] = await chrome.tabs.query({ active: true, ...inMyWindow() });
    let res;
    try {
      await installRealMouse(tab.id, [0]);
      [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, world: "ISOLATED", func: realMouseTestInPage });
    } catch (e) {
      return say(`Can't test on this tab (${e.message}). Open a normal web page and try again.`, "error");
    }
    const r = res?.result;
    if (r?.ok) say(`Real click works: the page got a real (trusted) click at ${Math.round(r.x)}, ${Math.round(r.y)}.`, "ok");
    else say(`The real click missed: ${r?.error || "no answer"}. Keep Chrome in front and the page at 100% zoom, then try again.`, "error");
  } finally {
    btn.disabled = false;
  }
}

function showRemoteState(r) {
  const p = $("remoteState");
  if (!$("remoteAllowed").checked || !r || r.state === "off") {
    p.hidden = true;
    return;
  }
  const text = {
    connected: r.watching ? "Job Finder is viewing this computer now." : "Ready: Job Finder can open Remote view for this computer.",
    connecting: "Connecting to Job Finder…",
    error: `Not connected for remote control: ${r.error || "Job Finder can't be reached"}. Retrying by itself.`,
  }[r.state];
  p.textContent = text || "";
  p.className = `hint remote-state ${r.state === "connected" ? "ok" : r.state === "error" ? "error" : ""}`;
  p.hidden = !text;
}

async function initRemoteToggle() {
  const { remoteAllowed } = await chrome.storage.local.get("remoteAllowed");
  $("remoteAllowed").checked = !!remoteAllowed;
  $("remoteAllowed").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ remoteAllowed: e.target.checked });
    showRemoteState(e.target.checked ? { state: "connecting" } : null);
  });
  showRemoteState(await chrome.runtime.sendMessage({ type: "jf-remote-state" }).catch(() => null));
}

// ---------- connection / start ----------

async function fillConnection() {
  const c = await getConnection();
  $("appBase").value = c.base;
  $("accessKey").value = c.accessKey;
  $("deviceName").value = c.deviceName;
}

async function connect() {
  const btn = $("saveBase");
  const box = $("connResult");
  const show = (text, kind) => {
    box.textContent = text;
    box.className = `status-line ${kind}`;
    box.hidden = !text;
    setStatus(text, kind);
  };
  if (btn.disabled) return;
  const base = $("appBase").value.trim();
  if (!base) return show("Enter the Job Finder app address, e.g. http://192.168.1.20:8787.", "error");
  try {
    busy(btn, true, "Asking permission…");
    show("", "");
    const withScheme = /^https?:\/\//i.test(base) ? base : `http://${base}`;
    if (!(await allowAppOrigin(withScheme))) return show(`Permission to reach ${withScheme} was not granted. Click Connect again and choose Allow.`, "error");
    busy(btn, true, "Connecting…");
    await setConnection({ base: withScheme, accessKey: $("accessKey").value, deviceName: $("deviceName").value });
    await fillConnection();
    show(`Connecting to ${$("appBase").value}…`, "");
    const error = await refresh({ timeout: 10000 });
    if (error) return show(`Not connected: ${error}`, "error");
    const off = app.device && app.device.enabled === false;
    show(
      off ? "Connected, but the extension is turned off for this device. Turn it on in Job Finder → Devices."
        : `Connected to Job Finder${app.device?.name ? ` as "${app.device.name}"` : ""}.`,
      off ? "error" : "ok"
    );
    loadProfile();
  } catch (e) {
    show(`Not connected: ${e.message}`, "error");
  } finally {
    busy(btn, false);
  }
}

function wire() {
  $("grabJob").addEventListener("click", () => act.grab());
  $("nextLink").addEventListener("click", () => act.nextLink());
  $("skipLink").addEventListener("click", () => act.skipLink());
  $("dropLink").addEventListener("click", onDropLink);
  $("openLinkAgain").addEventListener("click", () => state.link && showLinkTab(state.link).catch((e) => flashHint(e.message, "bad")));
  $("linksSite").addEventListener("change", (e) => {
    state.linkSite = e.target.value;
    persist();
    refreshLinks();
  });
  $("autoNext").addEventListener("change", (e) => chrome.storage.local.set({ autoNext: e.target.checked }));
  // Not the handler itself: its click event would be taken for the schedule's `opts` (All sites, no dialog).
  $("pilotStart").addEventListener("click", () => onPilotStart());
  $("pilotStop").addEventListener("click", onPilotStop);
  for (const [id, read] of [["pilotWait", () => numInput("pilotWait", 0, 600)], ["pilotMax", pilotMax]]) {
    $(id).addEventListener("change", (e) => {
      const n = read();
      e.target.value = n == null ? "" : String(n);
      chrome.storage.local.set({ [id]: n });
    });
  }
  $("scrape").addEventListener("click", () => act.scrape());
  $("fill").addEventListener("click", () => fillThenSubmit());
  $("answerForm").addEventListener("click", () => act.answer());
  $("genResume").addEventListener("click", () => act.resume());
  $("removeGenerated").addEventListener("click", () => act.removeGenerated());
  $("downloadResume").addEventListener("click", () => act.download());
  $("downloadResumePdf").addEventListener("click", () => act.downloadPdf());
  $("profileBox").addEventListener("toggle", () => $("profileBox").open && loadProfile());
  $("useAi").addEventListener("change", (e) => chrome.storage.local.set({ useAi: e.target.checked }));
  // Settings → "Bid like a human" (lib/human.js): on by default.
  $("humanInput").addEventListener("change", (e) => chrome.storage.local.set({ humanInput: e.target.checked }));
  $("answers").addEventListener("input", saveAnswersSoon);
  $("copyAnswers").addEventListener("click", () => copyText($("copyAnswers"), $("answers").value));
  $("attachResume").addEventListener("change", (e) => {
    chrome.storage.local.set({ attachResume: e.target.checked });
    render();
  });
  $("copyAll").addEventListener("click", () => copyText($("copyAll"), notesFor(job())));
  $("saveBid").addEventListener("click", () => act.save({ closeTab: true }));
  $("removeBid").addEventListener("click", () => act.remove());
  for (const id of ["jobTitle", "company", "jobDesc", "details", "jobUrl"]) {
    $(id).addEventListener("input", () => {
      readJobInputs();
      updateCounts();
      $("jobCard").classList.toggle("done", !!job().jobDesc);
      // A pasted job description: its addresses show on the Email card too.
      if (id === "jobDesc" || id === "details") {
        takeEmails(job());
        renderEmail();
      }
      persist();
      draftSoon();
    });
  }
  $("autoResume").addEventListener("change", (e) => chrome.storage.local.set({ autoResume: e.target.checked }));
  $("autoScrape").addEventListener("change", (e) => chrome.storage.local.set({ autoScrape: e.target.checked }));
  $("autoFill").addEventListener("change", (e) => chrome.storage.local.set({ autoFill: e.target.checked }));
  $("autoSubmit").addEventListener("change", (e) => chrome.storage.local.set({ autoSubmit: e.target.checked }));
  $("openConnection").addEventListener("click", () => {
    $("connection").open = true;
    $("connection").scrollIntoView({ behavior: "smooth", block: "start" });
    $("appBase").focus({ preventScroll: true });
  });
  // The Email card: edits are kept with the job.
  for (const id of ["emailTo", "emailSubject", "emailBody"]) {
    $(id).addEventListener("input", () => {
      readEmailInputs();
      if (id !== "emailSubject") renderEmail();
      renderSave();
      persist();
      draftSoon();
    });
  }
  $("genEmail").addEventListener("click", () => act.email());
  $("fillEmail").addEventListener("click", () => act.fillEmail());
  $("sendMail").addEventListener("click", () => act.sendMail());
  $("getCode").addEventListener("click", () => onGetCode());
  $("newerCode").addEventListener("click", () => onGetCode({ newer: true }));
  $("stopCode").addEventListener("click", onStopCode);
  $("fillCode").addEventListener("click", () => act.fillCode());
  $("copyCode").addEventListener("click", () => copyText($("copyCode"), job().code?.code || ""));
  $("openCodeLink").addEventListener("click", () => job().code?.link && chrome.tabs.create({ url: job().code.link, ...toMyWindow() }));
  $("autoFillCode").addEventListener("change", () => chrome.storage.local.set({ autoFillCode: $("autoFillCode").checked }));
  $("resumeFormat").addEventListener("change", async (e) => {
    await setResumeFormat(e.target.value);
    showResumeFormat(e.target.value);
  });
  $("emailAttach").addEventListener("change", (e) => chrome.storage.local.set({ emailAttach: e.target.checked }));
  $("copySubject").addEventListener("click", () => copyText($("copySubject"), $("emailSubject").value.trim()));
  $("copyBody").addEventListener("click", () => copyText($("copyBody"), $("emailBody").value.trim()));
  $("saveBase").addEventListener("click", connect);
  $("appBase").addEventListener("keydown", (e) => e.key === "Enter" && connect());

  chrome.tabs.onActivated.addListener(checkTab);
  chrome.tabs.onUpdated.addListener((_id, info) => info.url && checkTab());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && refresh());
  window.addEventListener("focus", refresh);
  setInterval(() => document.visibilityState === "visible" && refresh(), 15000);
}

// Steps fold down to their head (Email starts folded); the button bottom-right goes back to the top.
function setCollapsed(card, collapsed) {
  card.classList.toggle("collapsed", collapsed);
  card.querySelector("[data-collapse]")?.setAttribute("aria-expanded", String(!collapsed));
}
function wireLayout() {
  for (const card of document.querySelectorAll(".card.collapsible")) {
    const toggle = () => setCollapsed(card, !card.classList.contains("collapsed"));
    const head = card.querySelector(".card-head");
    head.querySelector("[data-collapse]").addEventListener("click", toggle);
    head.querySelectorAll(".step, h2").forEach((t) => t.addEventListener("click", toggle));
    setCollapsed(card, card.classList.contains("collapsed"));
  }
  const top = $("toTop");
  const onScroll = () => { top.hidden = window.scrollY < 200; };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  top.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
}

// Help icons: a "?" shows its step's hint on hover (or focus); a click keeps it open until you
// click elsewhere, press Esc or click the icon again. data-help: the ids of the hidden hint
// elements to show (read when shown, so they're always current); data-tip: a fixed text.
const HELP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 18h2v-2h-2zm1-16a10 10 0 1 0 0 20 10 10 0 0 0 0-20m0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16m0-14a4 4 0 0 0-4 4h2a2 2 0 1 1 4 0c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5a4 4 0 0 0-4-4"/></svg>';

function wireHelp() {
  const tip = $("helpTip");
  let owner = null; // the icon the tip is showing for
  let pinned = false;

  function content(btn) {
    if (btn.dataset.tip) return [document.createTextNode(btn.dataset.tip)];
    return btn.dataset.help.split(/\s+/).flatMap((id) => {
      const src = $(id);
      if (!src || !src.textContent.trim()) return [];
      const copy = src.cloneNode(true);
      copy.removeAttribute("id");
      copy.removeAttribute("hidden");
      return [copy];
    });
  }

  function place(btn) {
    const r = btn.getBoundingClientRect();
    const gap = 6;
    const width = Math.min(320, window.innerWidth - 24);
    tip.style.width = `${width}px`;
    tip.style.left = `${Math.max(12, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 12))}px`;
    const below = r.bottom + gap;
    const h = tip.offsetHeight;
    tip.style.top = `${below + h > window.innerHeight - 8 && r.top - gap - h > 8 ? r.top - gap - h : below}px`;
  }

  function show(btn, pin = false) {
    const parts = content(btn);
    if (!parts.length) return;
    if (owner && owner !== btn) owner.classList.remove("open");
    owner = btn;
    pinned = pin;
    btn.classList.add("open");
    btn.setAttribute("aria-expanded", String(pin));
    tip.replaceChildren(...parts);
    tip.hidden = false;
    place(btn);
  }

  function hide() {
    if (owner) {
      owner.classList.remove("open");
      owner.setAttribute("aria-expanded", "false");
    }
    owner = null;
    pinned = false;
    tip.hidden = true;
  }

  for (const btn of document.querySelectorAll(".help-btn")) {
    btn.innerHTML = HELP_ICON;
    btn.title = "";
    btn.setAttribute("aria-expanded", "false");
    btn.addEventListener("mouseenter", () => !pinned && show(btn));
    btn.addEventListener("mouseleave", () => !pinned && owner === btn && hide());
    btn.addEventListener("focus", () => !pinned && show(btn));
    btn.addEventListener("blur", () => !pinned && owner === btn && hide());
    btn.addEventListener("click", (e) => {
      // Inside a <summary> or a step's head: don't fold it.
      e.preventDefault();
      e.stopPropagation();
      if (pinned && owner === btn) hide();
      else show(btn, true);
    });
  }
  document.addEventListener("click", (e) => pinned && !tip.contains(e.target) && hide());
  document.addEventListener("keydown", (e) => e.key === "Escape" && owner && hide());
  window.addEventListener("scroll", () => owner && (pinned ? place(owner) : hide()), { passive: true });
  window.addEventListener("resize", () => owner && place(owner));
}

async function init() {
  // Closed while Auto-bid ran: pages show their browser dialogs again.
  unmuteDialogs();
  wireLayout();
  wireHelp();
  wire();
  await fillConnection();
  initRemoteToggle();
  initMouseConnect();
  await restore();
  // One setting for every site.
  // autoRun: the old single "Generate the resume and scrape the questions" box, both on or off.
  const { autoRun, autoResume: r, autoScrape: q, useAi, autoNext, humanInput, emailAttach, autoFillCode, autoFill: f, autoSubmit: sub, pilotWait: pw, pilotMax: pm } = await chrome.storage.local.get(["autoRun", "autoResume", "autoScrape", "autoFill", "autoSubmit", "useAi", "autoNext", "humanInput", "emailAttach", "autoFillCode", "pilotWait", "pilotMax"]);
  $("pilotWait").value = typeof pw === "number" ? String(pw) : "";
  $("pilotMax").value = typeof pm === "number" ? String(pm) : "";
  $("emailAttach").checked = emailAttach !== false;
  $("autoFillCode").checked = autoFillCode !== false;
  showResumeFormat(await resumeFormat());
  $("autoNext").checked = !!autoNext;
  $("humanInput").checked = humanInput !== false;
  $("autoResume").checked = r ?? !!autoRun;
  $("autoScrape").checked = q ?? !!autoRun;
  $("autoFill").checked = !!f;
  $("autoSubmit").checked = !!sub;
  $("useAi").checked = useAi !== false;
  $("attachResume").checked = (await chrome.storage.local.get("attachResume")).attachResume !== false;
  // Changed in Job Finder (Devices → Site Bidder control) or in another window's panel: shown here.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && SETTING_KEYS.some((k) => k in changes)) showSettings().catch(() => {});
  });
  renderSite();
  const error = await refresh();
  if (error) setStatus(error, "error");
  // Mail Box (through Job Finder): is the resume's account connected? An email left waiting in the
  // outbox when the panel was closed is followed again. A code that was being waited for is not.
  if (!error) {
    refreshMailStatus();
    setInterval(refreshMailStatus, 60_000);
    for (const j of Object.values(state.jobs)) {
      if (j.codeStatus && /^Waiting|asks for an emailed code/.test(j.codeStatus)) j.codeStatus = "";
      if (j.email?.mailId && (j.email.mailStatus === "queued" || j.email.mailStatus === "sending")) followMail(j, j.email.mailId, 120_000).catch(() => {});
    }
    renderCode();
  }
}

init();
