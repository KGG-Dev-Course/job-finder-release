// Reading a scraped job's own page. Only links of the job sites Site Bidder can read (lib/jobsites/:
// Greenhouse, Ashby, Lever, …) are read. The real page is opened in front, as a person would: by
// clicking the job site's button (Jobright: Original Job Post) when there is one, else by opening its
// address. It is read with that site's own reader, closed, and the job site's tab is shown again.
// (A tab left in the background is not drawn by Chrome, and many job pages then show no job.)
// Links of other sites are not read (kept for the CSV).
import { siteForUrl } from "./jobsites/index.js";

const LOAD_MS = 30000; // the job page's load
const READ_TRIES = 6; // the page's data can come after its load (single-page apps)
const READ_GAP_MS = 1500;
const READ_MS = 25000; // one read of the page (the readers wait ~8 s at most for the job to render)
const PAGE_MS = 100000; // the job page as a whole: opened, loaded, read

/** The job site whose reader reads this link (one Site Bidder knows), else null. */
export const readerOf = (link) => (link ? siteForUrl(link) || null : null);

/** True for a link of a job site this extension can't read: kept for the CSV only. */
export const isOtherLink = (link) => !!link && !readerOf(link);

const OPEN_MS = 8000; // the tab a click opens

let pageTab = null; // the job page being read now

/** Close the job page being read (Stop). */
export function closePage() {
  if (pageTab) chrome.tabs.remove(pageTab).catch(() => {});
}

/**
 * Open the job's page and read it. `from`: the job site's tab (shown again afterwards); `click`: a
 * function that clicks the job's link button in it (true when it found one). Resolves with
 * { jobDesc, title, company } (jobDesc: the text Job Finder scores, as Site Bidder's Grab job builds
 * it), or { empty: why } when the page has no job to read (not found, closed, behind a sign-in, no
 * description, did not load). Never rejects.
 */
export async function readJob(job, { from = null, click = null } = {}) {
  const site = readerOf(job.link);
  if (!site) return { empty: "not a job site this extension reads" };
  let r;
  try {
    // A company's page for a job of another site (External Greenhouse: ?gh_jid=): read on the job's own form there.
    const form = site.formUrl?.(job.link) || "";
    r = await withTimeout(readPage(site, form || job.link, from, form ? null : click), PAGE_MS, `the job page did not answer in ${PAGE_MS / 1000} s`);
  } catch (e) {
    return { empty: e.message || String(e) };
  }
  if (!r?.ok || !String(r.jobDesc || "").trim()) return { empty: r?.error || "no job description on the page" };
  const title = r.jobTitle || job.title || "";
  const company = r.company || job.company || "";
  const jobDesc = [title && `Job title: ${title}`, company && `Company: ${company}`, r.details, r.jobDesc].filter(Boolean).join("\n\n");
  return { jobDesc, title, company };
}

/** `promise`, or an Error(message) after `ms`: a page that never answers can't hold the scrape. */
function withTimeout(promise, ms, message) {
  let timer = 0;
  const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The page has no job to read. Thrown to stop the reads. */
class PageGone extends Error {}

/**
 * The job's page in a tab in front: the one the click opens, else one opened at `url` (a click that
 * opens nothing: no button, or Chrome blocked the new tab).
 */
async function openPage(url, from, click) {
  const opener = from == null ? null : await chrome.tabs.get(from).catch(() => null);
  if (opener && click) {
    let onCreated = null;
    const created = new Promise((resolve) => {
      onCreated = (t) => t.openerTabId === opener.id && resolve(t);
      chrome.tabs.onCreated.addListener(onCreated);
      setTimeout(() => resolve(null), OPEN_MS);
    });
    try {
      const tab = (await click().catch(() => false)) ? await created : null;
      if (tab) {
        await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        return tab;
      }
    } finally {
      chrome.tabs.onCreated.removeListener(onCreated);
    }
  }
  return chrome.tabs.create({ url, active: true, ...(opener ? { windowId: opener.windowId, openerTabId: opener.id, index: opener.index + 1 } : {}) });
}

/** Open the job's page, read it with its site's reader, close it and show the job site's tab again. */
async function readPage(site, url, from, click) {
  const tab = await openPage(url, from, click);
  pageTab = tab.id;
  try {
    await loaded(tab.id);
    await checkGone(tab.id);
    let r = null;
    let notFound = null; // read, but the reader says "not found": used when nothing better comes
    for (let i = 0; i < READ_TRIES; i++) {
      r = await inMain(tab.id, site.readJob).catch((e) => {
        if (UNREADABLE.test(e.message || "")) throw new PageGone(`the job page could not be opened (${e.message})`);
        return { ok: false, error: e.message || String(e) };
      });
      if (r?.ok && String(r.jobDesc || "").trim()) {
        if (!/not found/i.test(r.extra?.source || "")) return r;
        notFound = r;
      }
      // The page can change into a "not found" one after its scripts run (single-page apps).
      await checkGone(tab.id);
      await sleep(READ_GAP_MS);
    }
    return notFound || r;
  } finally {
    if (pageTab === tab.id) pageTab = null;
    await chrome.tabs.remove(tab.id).catch(() => {});
    if (from != null) await chrome.tabs.update(from, { active: true }).catch(() => {});
  }
}

/** executeScript errors of a tab that has no page to read (no point trying again). */
const UNREADABLE = /error page|cannot access|cannot be scripted|no tab with id|tab was closed|frame .* (was )?removed/i;

/** Sign-in walls the job sites send a signed-out visitor to. */
const SIGN_IN = /\/(login|signin|sign-in|sign_in|authwall|checkpoint|uas\/login|auth\/)|[?&](session_redirect|redirect_uri)=/i;

/** Throws PageGone when the tab shows no job: a sign-in page, a 404 or a closed / removed job. */
async function checkGone(tabId) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) throw new PageGone("the job page was closed before it could be read");
  if (t.url) {
    const u = new URL(t.url);
    if (SIGN_IN.test(u.pathname + u.search)) throw new PageGone(`the job page needs a sign-in (${u.hostname}${u.pathname})`);
  }
  const reason = await inMain(tabId, pageGone).catch((e) => {
    if (UNREADABLE.test(e.message || "")) throw new PageGone(`the job page could not be opened (${e.message})`);
    return "";
  });
  if (reason) throw new PageGone(`no job on the page: ${reason}`);
}

/** Runs in the page (self-contained): why it shows no job ("" when it may show one). */
function pageGone() {
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const heads = [document.title, ...[...document.querySelectorAll("h1, h2")].slice(0, 6).map((h) => h.innerText)].map(line).join(" | ");
  if (/\b404\b|page not found|page (you|you're|you are) looking for|not found|doesn.t exist|does not exist|no longer (available|exists)/i.test(heads))
    return `"${heads.slice(0, 120)}"`;
  const body = line(document.body?.innerText).slice(0, 5000);
  const m = body.match(
    /no longer accepting applications|(this |the )?(job|position|posting|role|opening)( posting)? (is|has been|was) (no longer (available|active|open|exists?)|closed|removed|filled|expired|deleted|taken down)|(job|page|posting) (you('re| are| were)|you) (looking for|trying to (view|reach)) (is|was|has|could|can|doesn|does|no longer)[^.]{0,40}|we couldn.t find (this|that|the) (job|page|posting)|job not found|this job has expired|position has been filled|page not found/i
  );
  return m ? `"${m[0]}"` : "";
}

/** Waits for the tab to load (at most LOAD_MS: then it is read as it is). */
async function loaded(tabId) {
  const end = Date.now() + LOAD_MS;
  while (Date.now() < end) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new PageGone("the job page was closed before it loaded");
    if (t.status === "complete") return;
    await sleep(400);
  }
}

/** Run `func` in the tab's main frame, in the page's own world (the readers use the page's data). */
async function inMain(tabId, func) {
  // Right away (the tab is loaded or given up on by now): by default Chrome waits for the page to
  // be idle, and a page that never gets there (not found, endless redirects) would wait forever.
  const call = chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, injectImmediately: true });
  const [frame] = await withTimeout(call, READ_MS, `the job page did not answer in ${READ_MS / 1000} s`);
  return frame?.result;
}
