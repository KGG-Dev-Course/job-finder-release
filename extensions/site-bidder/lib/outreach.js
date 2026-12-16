// Auto-bid on a site with `outreach` (LinkedIn, see lib/sites/): no email in the job description,
// so the company is reached through the contact form of its own website. This module finds it:
//   companyPageOf(job)            the company's LinkedIn page, from the job's details
//   companyWebsite(page)          opens the LinkedIn company page in a new tab: clicks the company's
//                                 name on the job page (else opens its address), again a few seconds
//                                 later when LinkedIn shows its sign-in wall; reads its Website
//   findContactPage(tabId, site)  opens the website on the tab and goes to its contact page, one
//                                 with a form to write in (a message box)
//   findCompanyContact(page)      both: the website in its own tab (the LinkedIn tab closed), left
//                                 on the contact page (Auto-bid, and Scrape questions on LinkedIn)
// The panel (sidepanel.js) then fills that form the generic way (Scrape questions, Fill, Submit).
// Every function in "page" below runs in the tab (chrome.scripting) and is self-contained.

import { trustedClick } from "./flow.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The company's LinkedIn page of a grabbed job ("Company LinkedIn page: …" in its details), or "". */
export function companyPageOf(j) {
  const m = String(j?.details || "").match(/^Company LinkedIn page:\s*(https:\/\/\S+)/im);
  if (!m) return "";
  // Jobs grabbed before had the bare /company/<slug>/ (LinkedIn's sign-in wall when signed out):
  // the public job page's link, with its "trk".
  const bare = m[1].match(/^https:\/\/[^/]*linkedin\.com\/company\/([^/?#]+)\/?$/);
  return bare ? `https://www.linkedin.com/company/${bare[1]}?trk=public_jobs_topcard-org-name` : m[1];
}

/**
 * Open `url` on the tab and wait until it has loaded, then `settle` ms for its scripts.
 * False when the tab was closed, it took longer than `timeout`, or `stop()` said so.
 */
export async function openOn(tabId, url, { timeout = 30000, settle = 2500, stop = () => false } = {}) {
  const before = await chrome.tabs.get(tabId).catch(() => null);
  if (!before) return false;
  await chrome.tabs.update(tabId, { url }).catch(() => {});
  return waitLoaded(tabId, { timeout, settle, stop, from: before.url });
}

/** Wait until the tab has loaded (after it left `from`, when given). See openOn. */
export async function waitLoaded(tabId, { timeout = 30000, settle = 2500, stop = () => false, from = null } = {}) {
  let started = from == null;
  for (let t = 0; t < timeout && !stop(); t += 300) {
    await sleep(300);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    // The update may not have started yet: still the old page, "complete".
    started ||= tab.status === "loading" || tab.url !== from || t >= 2000;
    if (started && tab.status === "complete") {
      for (let s = 0; s < settle && !stop(); s += 250) await sleep(250);
      return !stop();
    }
  }
  return false;
}

async function inTab(tabId, func, args = [], allFrames = false) {
  const frames = await chrome.scripting.executeScript({ target: allFrames ? { tabId, allFrames: true } : { tabId }, func, args }).catch(() => []);
  return frames.map((f) => f.result);
}

/** LinkedIn's sign-in wall (/authwall, /login, /signup…), where it may send a signed-out visitor. */
export const isAuthwall = (url) => /^https:\/\/([a-z]{2,3}\.|www\.)?linkedin\.com\/(authwall|login|signup|signin|uas\/|checkpoint|join|reg\/)/i.test(url || "");

// Tabs Chrome replaced with another (old id -> new id): chrome.tabs.onReplaced.
const replaced = new Map();
chrome.tabs.onReplaced?.addListener((added, removed) => replaced.set(removed, added));

/**
 * The tab now showing what tab `id` (gone) was opened for: the one Chrome replaced it with, else a
 * tab not there before (`before`: tab ids) on the same LinkedIn page (`url`, its address without
 * the query). null when none.
 */
async function movedTab(id, url, before) {
  for (let n = replaced.get(id), i = 0; n != null && i < 5; n = replaced.get(n), i++) {
    if (await chrome.tabs.get(n).catch(() => null)) return n;
  }
  const path = (u) => String(u || "").replace(/[?#].*$/, "").replace(/\/$/, "").replace(/^https:\/\/[a-z]{2,3}\./i, "https://www.").toLowerCase();
  const want = path(url);
  const tabs = await chrome.tabs.query({}).catch(() => []);
  const t = tabs.find((t) => !before.has(t.id) && [t.url, t.pendingUrl].some((u) => path(u) === want || isAuthwall(u)));
  return t?.id ?? null;
}

/**
 * Click the company's name (its link to `url`, the company's LinkedIn page) on the job's tab
 * `jobTabId`, as a person would: a real click (DevTools protocol) with Cmd / Ctrl, so the page opens
 * in a new tab and the job's tab stays (signed in, LinkedIn's link opens in the same tab). Returns
 * the new tab, made active, or null when there was nothing to click or no tab opened (the job's
 * tab is put back on the job if the click took it away).
 */
async function clickCompanyLink(jobTabId, url, { stop = () => false } = {}) {
  const slug = url.match(/linkedin\.com\/company\/([^/?#]+)/i)?.[1];
  const job = jobTabId != null ? await chrome.tabs.get(jobTabId).catch(() => null) : null;
  if (!slug || !job || !/^https:\/\/([a-z]{2,3}\.|www\.)?linkedin\.com\/jobs\//i.test(job.url || "") || stop()) return null;
  const locate = async () => (await inTab(jobTabId, companyLinkInPage, [slug]))[0] || null;
  const first = await locate();
  if (!first?.point) return null;
  const want = (u) => (String(u || "").match(/linkedin\.com\/company\/([^/?#]+)/i)?.[1] || "").toLowerCase() === slug.toLowerCase();
  let opened = null;
  const onCreated = (t) => {
    if (opened == null && (t.openerTabId === jobTabId || want(t.pendingUrl) || want(t.url))) opened = t.id;
  };
  chrome.tabs.onCreated.addListener(onCreated);
  try {
    const mac = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || "");
    if (!(await trustedClick(jobTabId, async () => (await locate())?.point, { modifiers: mac ? 4 : 2 }))) return null;
    for (let t = 0; t < 6000 && opened == null && !stop(); t += 250) await sleep(250);
  } finally {
    chrome.tabs.onCreated.removeListener(onCreated);
  }
  // The click opened the company page on the job's tab itself: back to the job.
  const now = await chrome.tabs.get(jobTabId).catch(() => null);
  if (now && want(now.pendingUrl || now.url)) await chrome.tabs.goBack(jobTabId).catch(() => {});
  if (opened == null) return null;
  await chrome.tabs.update(opened, { active: true }).catch(() => {});
  return chrome.tabs.get(opened).catch(() => null);
}

/**
 * A new tab beside the job's tab `openerTabId` (in its window: Site Bidder's own window, the
 * schedule's, is not one tabs open in), for chrome.tabs.create.
 */
async function nextTo(openerTabId) {
  if (openerTabId == null) return {};
  const t = await chrome.tabs.get(openerTabId).catch(() => null);
  return t ? { openerTabId, windowId: t.windowId } : {};
}

/**
 * Open a LinkedIn page in a new tab: by clicking its link on the job's tab (`jobTabId`, see
 * clickCompanyLink) when there is one, else by its address. LinkedIn may show its sign-in /
 * sign-up page (/authwall…) instead: that tab is closed and the page opened again a few seconds
 * later, up to `retries` times. Returns { tabId } once the page itself is there, else
 * { tabId: null, blocked?, error }.
 */
async function openLinkedIn(url, { stop = () => false, openerTabId = null, jobTabId = null, retries = 3, onProgress = () => {} } = {}) {
  let blocked = false;
  let gone = false;
  for (let i = 0; i <= retries && !stop(); i++) {
    if (i) {
      // A few seconds (3-6 s) before trying again.
      const ms = 3000 + Math.round(Math.random() * 3000);
      const why = gone ? "The company's LinkedIn page tab closed before it loaded" : "LinkedIn showed its sign-in page instead of the company page";
      onProgress(`${why}: trying again in ${Math.round(ms / 1000)} s (${i}/${retries})…`);
      for (let t = 0; t < ms && !stop(); t += 250) await sleep(250);
      if (stop()) break;
    }
    const before = new Set((await chrome.tabs.query({}).catch(() => [])).map((t) => t.id));
    const tab =
      (await clickCompanyLink(jobTabId, url, { stop }).catch(() => null)) ||
      (await chrome.tabs.create({ url, active: true, ...(await nextTo(openerTabId)) }));
    let id = tab.id;
    let loaded = await waitLoaded(id, { stop });
    // Chrome may swap the tab for another one (a new tab id: prerendering, or the page moved to
    // another tab / window): the page is followed there.
    if (!(await chrome.tabs.get(id).catch(() => null)) && !stop()) {
      const moved = await movedTab(id, url, before);
      if (moved != null) {
        id = moved;
        loaded = await waitLoaded(id, { stop, settle: 1500 });
      }
    }
    const now = (await chrome.tabs.get(id).catch(() => null))?.url || "";
    if (loaded && now && !isAuthwall(now)) return { tabId: id };
    await chrome.tabs.remove(id).catch(() => {});
    if (!now) {
      if (stop()) break;
      // Gone without a trace: opened again like the sign-in wall, a few seconds later.
      gone = true;
      continue;
    }
    gone = false;
    blocked = isAuthwall(now);
    if (!blocked && !stop()) return { tabId: null, error: "The company's LinkedIn page did not load." };
  }
  if (stop()) return { tabId: null, blocked, error: "Stopped." };
  // Either way not the company's fault: `blocked`, so the job is tried again later, not skipped.
  return gone
    ? { tabId: null, blocked: true, error: `The company's LinkedIn page tab kept closing before it loaded (tried ${retries + 1} times).` }
    : { tabId: null, blocked: true, error: `LinkedIn kept showing its sign-in page instead of the company page (tried ${retries + 1} times).` };
}

/**
 * The company's own website from its LinkedIn company page: opens `page` in a new tab (then its
 * About page, where a signed-in LinkedIn shows the Website), past LinkedIn's sign-in wall (see
 * openLinkedIn). Returns { url, tabId } ("" when none; tabId: the tab left open on the LinkedIn
 * page, for the website next, or null), with `blocked` when the sign-in wall never went away.
 */
export async function companyWebsite(page, { stop = () => false, openerTabId = null, onProgress = () => {} } = {}) {
  const pages = [page, `${page.replace(/[?#].*$/, "").replace(/\/$/, "")}/about/`];
  let tabId = null;
  for (const p of pages) {
    if (tabId != null) await chrome.tabs.remove(tabId).catch(() => {});
    // The company page: its name on the job's tab is clicked. Its About page: opened by address.
    const o = await openLinkedIn(p, { stop, openerTabId, jobTabId: p === page ? openerTabId : null, onProgress });
    tabId = o.tabId;
    if (tabId == null) return { url: "", tabId: null, blocked: !!o.blocked, error: o.error };
    const [r] = await inTab(tabId, websiteInPage);
    if (r?.url) return { url: r.url, tabId };
  }
  return { url: "", tabId, error: "No website on the company's LinkedIn page." };
}

/**
 * The company's contact page, from its LinkedIn company page `page`: its Website (companyWebsite),
 * opened in a new tab (the company's LinkedIn tab is closed then), then the website's contact page
 * on that tab (findContactPage). Returns { ok, url, tabId, site, error, blocked, noSite }:
 * ok: the tab `tabId` is on the contact page `url`; else no tab is left open, `blocked`: LinkedIn
 * kept showing its sign-in page, `noSite`: no website on the company's LinkedIn page.
 */
export async function findCompanyContact(page, { stop = () => false, openerTabId = null, onProgress = () => {} } = {}) {
  const w = await companyWebsite(page, { stop, openerTabId, onProgress });
  if (!w.url) {
    if (w.tabId != null) await chrome.tabs.remove(w.tabId).catch(() => {});
    return { ok: false, blocked: !!w.blocked, noSite: !w.blocked && !stop(), error: w.error };
  }
  onProgress(`The company's website is ${w.url}. Looking for its contact page…`);
  const tab = await chrome.tabs.create({ url: "about:blank", active: true, ...(await nextTo(openerTabId)) });
  await chrome.tabs.remove(w.tabId).catch(() => {});
  const c = await findContactPage(tab.id, w.url, { stop, onProgress });
  if (!c.ok) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    return { ok: false, site: w.url, error: c.error };
  }
  return { ok: true, url: c.url, tabId: tab.id, site: w.url };
}

/**
 * The website's contact page with a form to write in: on the home page, its "Contact us" links
 * (best first), else /contact and /contact-us. Leaves the tab on it. Returns { ok, url, error }.
 * `onProgress(text)` is told each page tried.
 */
export async function findContactPage(tabId, site, { stop = () => false, onProgress = () => {} } = {}) {
  let home;
  try {
    home = new URL(site);
  } catch {
    return { ok: false, error: `“${site}” is not a web address.` };
  }
  if (!(await openOn(tabId, home.href, { stop }))) return { ok: false, error: `${home.host} did not load.` };
  const tried = new Set();
  const tryPage = async (url) => {
    const key = url.replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();
    if (tried.has(key) || stop()) return false;
    tried.add(key);
    onProgress(`Looking for a contact form on ${url}…`);
    const now = (await chrome.tabs.get(tabId).catch(() => null))?.url || "";
    if (now.replace(/#.*$/, "") !== url.replace(/#.*$/, "") && !(await openOn(tabId, url, { stop }))) return false;
    return hasContactForm(tabId);
  };
  // The page the home page may have redirected to (www., a locale): its links are read there.
  const [links] = await inTab(tabId, contactLinksInPage);
  for (const url of (links || []).slice(0, 4)) if (await tryPage(url)) return { ok: true, url: (await chrome.tabs.get(tabId)).url };
  const base = (await chrome.tabs.get(tabId).catch(() => null))?.url || home.href;
  for (const path of ["/contact-us", "/contact", "/contact-us/", "/contact/"]) {
    const url = new URL(path, base).href;
    if (await tryPage(url)) return { ok: true, url: (await chrome.tabs.get(tabId)).url };
  }
  return { ok: false, error: stop() ? "Stopped." : `No contact form found on ${home.host}.` };
}

/**
 * Tick the contact form's agreement boxes ("I agree to the privacy policy", "I consent to the
 * processing of my data", "I accept the terms"), in every frame of the tab, required or not: many
 * contact forms don't mark them required but refuse to send (or keep Send disabled) until they are
 * ticked. Newsletter / marketing boxes are left alone unless the form requires them.
 * Returns the labels of the boxes ticked.
 */
export async function agreeInForm(tabId) {
  const frames = await Promise.race([inTab(tabId, agreeInPage, [], true), sleep(8000).then(() => [])]);
  return frames.flatMap((r) => (Array.isArray(r) ? r : []));
}

/** The tab (any of its frames: HubSpot and other embedded forms) has a form to write a message in. */
async function hasContactForm(tabId) {
  const found = await inTab(tabId, contactFormInPage, [], true);
  return found.some(Boolean);
}

// ---------- page ----------

/**
 * LinkedIn job page (runs in the page): the company's name linking to its LinkedIn page
 * (/company/<slug>), in the job's top card, scrolled into view. Closes LinkedIn's sign-in dialog
 * first (it covers the page). Returns { point: { x, y }, text } (CSS px in the viewport, where a
 * click lands on the link), or null.
 */
export async function companyLinkInPage(slug) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const closeSignIn = () => {
    let closed = false;
    for (const b of document.querySelectorAll(".contextual-sign-in-modal__modal-dismiss, .sign-in-modal__dismiss, .modal__dismiss, [role='dialog'] button[aria-label='Dismiss']")) {
      if (visible(b)) {
        b.click();
        closed = true;
      }
    }
    return closed;
  };
  const want = String(slug || "").toLowerCase();
  const slugOf = (a) => (a.href.match(/linkedin\.com\/company\/([^/?#]+)/i)?.[1] || "").toLowerCase();
  // The top card's company name first (signed out, then signed in), then its logo, then any link to it.
  const SELS = [
    ".topcard__org-name-link",
    ".job-details-jobs-unified-top-card__company-name a",
    ".jobs-unified-top-card__company-name a",
    ".top-card-layout__card a[href*='/company/']",
    ".job-details-jobs-unified-top-card__container--two-pane a[href*='/company/']",
    ".jobs-unified-top-card a[href*='/company/']",
    "main a[href*='/company/']",
  ];
  const find = () => {
    const links = SELS.flatMap((sel) => [...document.querySelectorAll(sel)]).filter((a) => a.href && slugOf(a) === want && visible(a));
    return links.find((a) => line(a.innerText)) || links[0] || null;
  };
  for (let i = 0; i < 3; i++) {
    if (closeSignIn()) await sleep(400);
    const a = find();
    if (!a) {
      await sleep(500);
      continue;
    }
    a.scrollIntoView({ block: "center" });
    await sleep(300);
    // A point on the link with nothing over it (the sign-in dialog may come back).
    const r = (a.getClientRects()[0] || a.getBoundingClientRect());
    const x = Math.round(r.left + Math.min(r.width / 2, 40));
    const y = Math.round(r.top + r.height / 2);
    const at = document.elementFromPoint(x, y);
    if (at && (a === at || a.contains(at))) return { point: { x, y }, text: line(a.innerText) || slug };
    await sleep(400);
  }
  return null;
}

/**
 * LinkedIn company page (runs in the page): the company's Website, waiting up to ~8 s for it.
 * Closes LinkedIn's sign-in dialog first. LinkedIn wraps it in its redirect
 * (linkedin.com/redir/redirect?url=…): the real address is returned. { url } ("" when none).
 */
export async function websiteInPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const closeSignIn = () => {
    for (const b of document.querySelectorAll(".contextual-sign-in-modal__modal-dismiss, .sign-in-modal__dismiss, .modal__dismiss, [role='dialog'] button[aria-label='Dismiss']")) if (visible(b)) b.click();
  };
  /** The address behind a link: LinkedIn's redirect undone; "" for LinkedIn's own pages. */
  const real = (href) => {
    try {
      let u = new URL(href, location.href);
      if (/(^|\.)linkedin\.com$/i.test(u.hostname)) {
        const to = u.searchParams.get("url");
        if (!to) return "";
        u = new URL(to);
      }
      return /^https?:$/.test(u.protocol) && !/(^|\.)(linkedin\.com|lnkd\.in)$/i.test(u.hostname) ? u.href : "";
    } catch {
      return "";
    }
  };
  const asUrl = (text) => {
    const t = line(text);
    if (!/^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t)) return "";
    return real(/^https?:/i.test(t) ? t : `https://${t}`);
  };
  const find = () => {
    // Signed out: <div data-test-id="about-us__website"> … <a href="…redirect?url=…">https://…</a>.
    const links = [
      ...document.querySelectorAll('[data-test-id="about-us__website"] a[href], a[data-tracking-control-name="about_website"]'),
      // Signed in (About): <dt><h3>Website</h3></dt><dd><a href="https://…">.
      ...[...document.querySelectorAll("dt")].filter((dt) => /^website$/i.test(line(dt.innerText))).flatMap((dt) => {
        let dd = dt.nextElementSibling;
        while (dd && dd.tagName !== "DD") dd = dd.nextElementSibling;
        return dd ? [...dd.querySelectorAll("a[href]")] : [];
      }),
      // Signed in (top card): "Visit website".
      ...[...document.querySelectorAll("a[href]")].filter((a) => /^visit website\b/i.test(line(a.innerText || a.getAttribute("aria-label")))),
    ];
    for (const a of links) {
      const u = real(a.href) || asUrl(a.innerText);
      if (u) return u;
    }
    return "";
  };
  for (let i = 0; i < 16; i++) {
    closeSignIn();
    const url = find();
    if (url) return { url };
    await sleep(500);
  }
  return { url: "" };
}

/**
 * A website's page (runs in the page): its links to a contact page on the same site, best first
 * ("Contact us", "Contact", "Get in touch", a /contact address). Absolute URLs, at most 6.
 */
export function contactLinksInPage() {
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const root = (h) => h.toLowerCase().replace(/^www\./, "").split(".").slice(-2).join(".");
  const here = root(location.hostname);
  const best = new Map();
  for (const a of document.querySelectorAll("a[href]")) {
    let u;
    try {
      u = new URL(a.getAttribute("href"), location.href);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || root(u.hostname) !== here) continue;
    const text = line(a.innerText || a.getAttribute("aria-label") || a.title).toLowerCase();
    const path = decodeURIComponent(u.pathname).toLowerCase();
    let score = 0;
    if (/^contact( us)?$/.test(text)) score = 10;
    else if (text.length <= 40 && /\bcontact\b/.test(text) && !/sales|support|press|media|investor/.test(text)) score = 8;
    else if (text.length <= 40 && /get in touch|talk to us|reach (out|us)|let'?s talk|work with us/.test(text)) score = 7;
    else if (/(^|\/)contact(-?us)?(\/|$|\.html?)/.test(path)) score = 6;
    else if (text.length <= 40 && /\bcontact\b/.test(text)) score = 4;
    else if (/contact/.test(path)) score = 3;
    if (!score) continue;
    // "Contact sales" pages and support portals come after the general contact page.
    if (/support|help-?center|careers?|jobs/.test(path)) score -= 2;
    u.hash = "";
    const key = u.href;
    best.set(key, Math.max(best.get(key) || 0, score));
  }
  return [...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([href]) => href);
}

/**
 * A page or frame (runs in it): ticks the unticked agreement checkboxes of its forms (see
 * agreeInForm). Native boxes, also hidden ones drawn by a styled label, and ARIA ones
 * (role="checkbox"). Returns the labels ticked.
 */
export async function agreeInPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const shown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const CONSENT = /\b(agree|agreeing|agreement|consent|acknowledge|certify|accept|accepting|terms|privacy|policy|gdpr|data protection|processing of my|i have read|i('ve| have) read|i understand|confirm)\b/i;
  const NOT_CONSENT = /newsletter|marketing|promotion|promotional|product updates|subscribe|sms|text messages?|offers|news and/i;
  const isChecked = (el) => (el.matches("input") ? el.checked : el.getAttribute("aria-checked") === "true");
  const labelOf = (el) => {
    const parts = [];
    for (const l of el.labels || []) parts.push(l.innerText);
    for (const id of (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)) parts.push(document.getElementById(id)?.innerText);
    parts.push(el.getAttribute("aria-label"), el.closest("label")?.innerText);
    let t = line(parts.filter(Boolean).join(" "));
    // No label: the text next to it (its wrapper, Contact Form 7's .wpcf7-list-item, a form row).
    for (let p = el.parentElement, i = 0; !t && p && i < 3; p = p.parentElement, i++) {
      const s = line(p.innerText);
      if (s && s.length <= 250) t = s;
    }
    return t.slice(0, 200);
  };
  const required = (el) =>
    el.required || el.getAttribute("aria-required") === "true" || !!el.closest(".wpcf7-acceptance, .wpcf7-validates-as-required, .gfield_contains_required, .wpforms-field-required, .hs-form-required, .hs-fieldtype-booleancheckbox.hs_legal_consent, .legal-consent-container, .forminator-field.required, .elementor-field-required");
  // One box in its group (a lone box), not a list of choices.
  const lone = (el) => {
    if (!el.matches("input")) return true;
    if (!el.name) return true;
    const scope = el.form || document;
    return [...scope.querySelectorAll('input[type="checkbox"]')].filter((m) => m.name === el.name).length === 1;
  };
  const ticked = [];
  const boxes = [...document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')];
  for (const el of boxes) {
    if (el.disabled || el.getAttribute("aria-disabled") === "true" || isChecked(el)) continue;
    // In a form (or next to one: forms drawn without <form>) and seen on the page, itself or its label.
    const label = el.labels?.[0] || el.closest("label");
    if (!shown(el) && !shown(label) && !shown(el.parentElement)) continue;
    if (!lone(el)) continue;
    const text = labelOf(el);
    const hint = `${el.name || ""} ${el.id || ""}`;
    const consent = CONSENT.test(text) || /consent|agree|accept|terms|privacy|gdpr|acceptance/i.test(hint);
    if (!consent && !required(el)) continue;
    if (NOT_CONSENT.test(text) && !required(el)) continue;
    // A real click (the site's own scripts see it); a hidden input is clicked through its label.
    const target = shown(el) ? el : label && shown(label) ? label : el;
    target.scrollIntoView?.({ block: "center" });
    target.click();
    await sleep(150);
    if (!isChecked(el) && target !== el) {
      el.click();
      await sleep(100);
    }
    if (!isChecked(el) && el.matches("input")) {
      // Still not: set it and tell the page.
      el.checked = true;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (isChecked(el)) ticked.push(text || hint.trim() || "Agreement box");
  }
  return ticked;
}

/**
 * A page or frame (runs in it): it has a contact form, i.e. a visible message box (textarea), or an
 * email box with two more text boxes (name, company…). Waits up to ~6 s for forms drawn by scripts.
 * A search or newsletter box alone doesn't count. The page is scrolled down meanwhile: sections that
 * fade in as they are scrolled to (Elementor's "elementor-invisible", hidden until then: Intepros)
 * and lazy-loaded form frames show only then. Back at the top when done.
 */
export async function contactFormInPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && !el.disabled && !el.readOnly;
  };
  const scroller = document.scrollingElement || document.documentElement;
  let y = 0;
  const scrollOn = () => {
    if (window !== window.top) return; // a form's own frame: the page around it scrolls
    y = Math.min(y + Math.round(innerHeight * 0.8), Math.max(0, scroller.scrollHeight - innerHeight));
    window.scrollTo(0, y);
  };
  const has = () => {
    const boxes = [...document.querySelectorAll("textarea")].filter(visible);
    if (boxes.length) return true;
    const inputs = [...document.querySelectorAll("input")].filter((i) => /^(text|email|tel|)$/i.test(i.type || "") && visible(i) && !/search/i.test(`${i.name} ${i.id} ${i.placeholder}`));
    return inputs.some((i) => /email/i.test(`${i.type} ${i.name} ${i.id} ${i.placeholder} ${i.autocomplete}`)) && inputs.length >= 3;
  };
  try {
    for (let i = 0; i < 12; i++) {
      if (has()) return true;
      if (i >= 2) scrollOn(); // the first second for the page as it opened
      await sleep(500);
    }
    // Scrolled to the end: what came into view last may still be fading in.
    await sleep(600);
    return has();
  } finally {
    if (window === window.top && y) window.scrollTo(0, 0);
  }
}
