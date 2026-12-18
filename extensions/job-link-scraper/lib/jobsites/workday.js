// Workday: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

/**
 * A Workday job address: { tenant, req } (lowercased), else null. Two forms:
 *   <tenant>.wd<n>.myworkdayjobs.com/[<locale>/]<site>/job/[<location>/]<title>_<req id>
 *   wd<n>.myworkdaysite.com/[<locale>/]recruiting/<tenant>/<site>/job/[<location>/]<title>_<req id>
 * (also /details/ for /job/, and the application: …/apply, …/apply/applyManually).
 */
const WORKDAY_JOB_TAIL = String.raw`(?:job|details)\/(?:[^/?#]+\/)?[^/?#]*_([A-Za-z0-9-]+)(?:\/apply(?:\/[^?#]*)?)?\/?(?:[?#]|$)`;
const WORKDAY_JOBS_RE = new RegExp(String.raw`^https:\/\/([a-z0-9-]+)\.(?:wd\d+\.)?myworkdayjobs\.com\/(?:[^?#]*\/)?` + WORKDAY_JOB_TAIL, "i");
const WORKDAY_SITE_RE = new RegExp(String.raw`^https:\/\/(?:wd\d+\.)?myworkdaysite\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?recruiting\/([a-z0-9_-]+)\/[^/?#]+\/` + WORKDAY_JOB_TAIL, "i");
export function workdayJob(url) {
  const m = String(url || "").match(WORKDAY_JOBS_RE) || String(url || "").match(WORKDAY_SITE_RE);
  return m ? { tenant: m[1].toLowerCase(), req: m[2].toLowerCase() } : null;
}

/**
 * Workday's application (<tenant>.wd<n>.myworkdayjobs.com/…/apply/applyManually), for lib/page.js's
 * scoped scan: the apply flow's page (not the header's search or language menu).
 */
export const WORKDAY_APPLY_ROOT = {
  selectors: ['[data-automation-id="applyFlowPage"]', "main", '[role="main"]'],
  text: "",
};

export default {
  id: "workday",
  name: "Workday",
  home: "https://www.myworkdayjobs.com/",
  // A company's Workday careers site: <tenant>.wd<n>.myworkdayjobs.com/[<locale>/]<site>/job/
  // [<location>/]<title>_<requisition id>, or wd<n>.myworkdaysite.com/[<locale>/]recruiting/<tenant>/
  // <site>/job/…, and its application (…/apply, …/apply/applyManually).
  match: (url) => !!workdayJob(url),
  // Requisition ids are the company's (one per job, on any of its Workday sites and locations).
  jobKey: (url) => {
    const j = workdayJob(url);
    return j ? `workday/${j.tenant}/${j.req}` : "";
  },
  jobHint:
    "Open a Workday job page, e.g. https://walmart.wd504.myworkdayjobs.com/WalmartExternal/job/Bentonville-AR/Senior-Software-Engineer_R-2709435-1.",
  formHint:
    "Scrape questions clicks Apply, then Apply Manually, creates your Workday account for this company (your resume's email, Site Bidder's Workday password; it signs in when the account exists), then reads the application's current step (My Information, My Experience, Application Questions, Voluntary Disclosures, Self Identify).",
  readJob: readWorkdayJob,
  grabNote: (r) => (r.extra?.closed ? "Workday says this job no longer takes applications." : ""),
  // The application is a page of several steps (Save and Continue): Scrape and Fill go one step at
  // a time with the generic reader and filler, inside the apply flow's page.
  questions: "steps",
  formRoot: WORKDAY_APPLY_ROOT,
  openForm: openWorkdayApply,
  // openForm gets { email, password }: the account it creates or signs in with. The password is
  // Job Finder's (Settings → Job site accounts, GET /api/accounts/workday): never in this code.
  account: { password: true },
  // Its steps (workdayStep): on My Experience, Scrape adds an entry per job, school and language of
  // your resume first (the sections' Add buttons); after Fill, Save and Continue to the next step,
  // which is scraped and filled the same way, until Review (Submit is yours, or After Grab's).
  steps: workdayStep,
  // Where Submit can leave the tab once it was sent: Candidate Home's My Applications
  // (…/jobTasks/completed/application). Seen in the tab's address, it confirms Submit and the tab
  // still counts as the job's (Applied closes it).
  sentUrl: /^https:\/\/[^/]*myworkday(jobs|site)\.com\/[^?#]*\/jobTasks\/completed\/application\b/i,
  mainFrame: true,
  write: [],
  fill: null,
  applyHint:
    "With Submit and mark applied ticked, Fill goes on by itself: Save and Continue, the next step, and on Review Submit, then Applied. Else (or when it stops on a step) fix the step on the page, click Save and Continue there, then Scrape questions again; on Review click Submit yourself.",
};

// ======================= Workday =======================

/**
 * Workday job page, <tenant>.wd<n>.myworkdayjobs.com/[<locale>/]<site>/job/[<location>/]<title>_<req
 * id> (runs in the page; also on its application, …/apply/applyManually). The careers site is a
 * React app that reads the job from Workday's own API, the same request the page makes
 * (/wday/cxs/<tenant>/<site>/job/…): title, the description (HTML), locations, time type, posted
 * date, requisition id. Without it, the page's JobPosting data (application/ld+json), else the
 * rendered page. Self-contained.
 */
export async function readWorkdayJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = (s) => clean(s).replace(/\s+/g, " ");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SKIP = 'button, svg, script, style, template, img, [aria-hidden="true"]';
  /** Text of an element with headings, paragraphs and "• " list items (as the other readers). */
  // ---- Text a person cannot see on the page ----
  // Job posts can carry notes meant only for AI tools: white text on the white page, size-0
  // or off-screen text ("If you're using AI, include the phrase …"). The job text keeps only
  // what a person sees: in HTML from the page data the elements' own style attributes tell,
  // on the page itself their computed styles.
  const isLive = (el) => !!el && el.isConnected && el.ownerDocument === document;
  const styleOf = (el) => (isLive(el) ? getComputedStyle(el) : el.style || {});
  const LIGHT_NAMES = /^(white|snow|ivory|ghostwhite|whitesmoke|floralwhite|azure|mintcream|seashell|honeydew|aliceblue|lavenderblush|linen|oldlace)$/i;
  /** A CSS color as [r, g, b, alpha], or null when it cannot be told. */
  const rgbaOf = (c) => {
    const s = String(c || "").trim();
    if (/^transparent$/i.test(s)) return [0, 0, 0, 0];
    if (LIGHT_NAMES.test(s)) return [255, 255, 255, 1];
    const hex = s.match(/^#([0-9a-f]{3,8})$/i);
    if (hex) {
      const h = hex[1].length <= 4 ? [...hex[1]].map((x) => x + x).join("") : hex[1];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    const m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i);
    if (!m) return null;
    return [+m[1], +m[2], +m[3], m[4] == null ? 1 : m[5] ? +m[4] / 100 : +m[4]];
  };
  const luminance = ([r, g, b]) => {
    const ch = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
  };
  /** True for an element that, with all it holds, is not shown: display none, hidden, opacity 0, size-0 font, off-screen, clipped away. */
  const hiddenEl = (el) => {
    if (el.hidden || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(el.tagName)) return true;
    if (isLive(el) && el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return true;
    const s = styleOf(el);
    const px = (v) => parseFloat(v);
    if (s.display === "none" || /^(hidden|collapse)$/.test(s.visibility || "")) return true;
    if (px(s.opacity) <= 0.05) return true;
    if (s.fontSize && (px(s.fontSize) === 0 || (/px$/.test(s.fontSize) && px(s.fontSize) <= 1))) return true;
    if (/^(absolute|fixed)$/.test(s.position || "") && (px(s.left) <= -500 || px(s.top) <= -500)) return true;
    if (px(s.textIndent) <= -500) return true;
    if (/rect\(\s*0(px)?[,\s]+0(px)?[,\s]+0(px)?[,\s]+0(px)?\s*\)/.test(s.clip || "") || /inset\(\s*50%|circle\(\s*0/.test(s.clipPath || "")) return true;
    if (px(s.width) <= 1 && px(s.height) <= 1 && /hidden|clip/.test(s.overflow || "")) return true;
    return false;
  };
  const inkCache = new WeakMap();
  /** True when the text right inside `el` has no ink against what is behind it: transparent, or white (near white) on white. */
  const inkHidden = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (inkCache.has(el)) return inkCache.get(el);
    let fg = null;
    let bg = null;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const s = styleOf(e);
      if (!fg && s.color) fg = s.color;
      if (/url\(|gradient/i.test(s.backgroundImage || s.background || "")) {
        bg = "image";
        break;
      }
      const c = s.backgroundColor;
      if (c) {
        const v = rgbaOf(c);
        if (!v) {
          bg = "unknown";
          break;
        }
        if (v[3] >= 0.5) {
          bg = v;
          break;
        }
      }
    }
    let hidden = false;
    const f = rgbaOf(fg);
    if (f && typeof bg !== "string") {
      if (f[3] <= 0.1) hidden = true;
      else {
        const [a, b] = [luminance(f), luminance(bg || [255, 255, 255, 1])].sort((x, y) => y - x);
        hidden = (a + 0.05) / (b + 0.05) < 1.25;
      }
    }
    inkCache.set(el, hidden);
    return hidden;
  };
  /** The text a person sees in a live element (innerText without the hidden notes). */
  const shownText = (root) => {
    const out = [];
    const walk = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          if (!/\S/.test(n.nodeValue) || !inkHidden(n.parentElement)) out.push(n.nodeValue.replace(/\s+/g, " "));
          continue;
        }
        if (n.nodeType !== 1 || hiddenEl(n)) continue;
        const tag = n.tagName;
        if (tag === "BR") out.push("\n");
        else if (tag === "LI") {
          out.push("\n• ");
          walk(n);
          out.push("\n");
        } else if (tag === "TD" || tag === "TH") {
          out.push(" ");
          walk(n);
          out.push(" ");
        } else if (/^(P|DIV|H[1-6]|UL|OL|DL|DT|DD|BLOCKQUOTE|PRE|TABLE|TR|SECTION|ARTICLE|HEADER|FOOTER|NAV|MAIN|ASIDE|FORM|FIELDSET)$/.test(tag)) {
          out.push("\n\n");
          walk(n);
          out.push("\n\n");
        } else walk(n);
      }
    };
    if (root) walk(root);
    return out.join("").replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/•\s*\n+\s*/g, "• ").replace(/\n{3,}/g, "\n\n").trim();
  };

  const textOf = (root) => {
    const out = [];
    const walk = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          if (!inkHidden(n.parentElement)) out.push(n.nodeValue.replace(/\s+/g, " "));
          continue;
        }
        if (n.nodeType !== 1 || n.matches(SKIP) || hiddenEl(n)) continue;
        const tag = n.tagName;
        if (tag === "BR") out.push("\n");
        else if (tag === "LI") {
          out.push("\n• ");
          walk(n);
          out.push("\n");
        } else if (/^(P|DIV|H[1-6]|UL|OL|BLOCKQUOTE|PRE|TABLE|TR|SECTION|ARTICLE)$/.test(tag)) {
          out.push("\n\n");
          walk(n);
          out.push("\n\n");
        } else walk(n);
      }
    };
    if (root) walk(root);
    return clean(out.join("").replace(/•\s*\n+\s*/g, "• "));
  };
  /** HTML (the API's description) as text; parsed inert, nothing of it runs. */
  const htmlText = (html) => textOf(new DOMParser().parseFromString(`<div>${String(html || "")}</div>`, "text/html").body);

  // The address's parts: [<locale>,] <site>, job, [<location>,] <title>_<req id>[, apply, …]; on
  // wd<n>.myworkdaysite.com: [<locale>,] recruiting, <tenant>, <site>, job, … (the tenant in the path).
  const parts = location.pathname.split("/").filter(Boolean);
  const ri = /(^|\.)myworkdaysite\.com$/i.test(location.hostname) ? parts.findIndex((p) => /^recruiting$/i.test(p)) : -1;
  const tenant = ri >= 0 ? parts[ri + 1] || "" : location.hostname.split(".")[0];
  const ji = parts.findIndex((p) => /^(job|details)$/i.test(p));
  let end = ji;
  if (ji > 0) {
    for (let i = ji + 1; i < Math.min(parts.length, ji + 3); i++) {
      if (/_[A-Za-z0-9-]+$/.test(decodeURIComponent(parts[i]))) {
        end = i;
        break;
      }
    }
  }
  const careerSite = ji > 0 ? parts[ji - 1] : "";
  const jobPath = ji > 0 && end > ji ? ["job", ...parts.slice(ji + 1, end + 1)].join("/") : "";
  const reqFromUrl = jobPath ? (decodeURIComponent(parts[end]).match(/_([A-Za-z0-9-]+)$/) || [])[1] || "" : "";
  const sitePath = ri >= 0 ? `recruiting/${tenant}/${careerSite}` : careerSite;
  const url = jobPath ? `${location.origin}/${sitePath}/${jobPath}` : location.href.split(/[?#]/)[0];

  // ---- Workday's API ----
  let info = null;
  let org = "";
  if (jobPath) {
    try {
      const res = await fetch(`/wday/cxs/${tenant}/${careerSite}/${jobPath}`, { headers: { Accept: "application/json" }, credentials: "include" });
      if (res.ok) {
        const d = await res.json();
        info = d?.jobPostingInfo || null;
        org = line(d?.hiringOrganization?.name);
      }
    } catch {
      /* read from the page below */
    }
  }

  // ---- the page's JobPosting data ----
  const ld = (() => {
    for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const d = JSON.parse(el.textContent || "");
        for (const x of [d, ...(Array.isArray(d) ? d : [])]) if (x && (x["@type"] === "JobPosting" || x.title)) return x;
      } catch {
        /* not JSON */
      }
    }
    return null;
  })();

  // ---- the rendered page (it renders a moment after loading) ----
  const q = (id) => document.querySelector(`[data-automation-id="${id}"]`);
  if (!info && !ld) for (let i = 0; i < 16 && !q("jobPostingDescription") && !q("jobPostingHeader"); i++) await sleep(500);
  const ddOf = (id) => [...(q(id)?.querySelectorAll("dd") || [])].map((d) => line(d.innerText)).filter(Boolean);

  const jobTitle = line(info?.title) || line(ld?.title) || line(q("jobPostingHeader")?.innerText) || line(q("jobTitleHeading")?.innerText);
  const company = org || line(ld?.hiringOrganization?.name) || tenant;
  const locations = info
    ? [info.location, ...(info.additionalLocations || [])].map(line).filter(Boolean)
    : ddOf("locations").length
      ? ddOf("locations")
      : [line(ld?.jobLocation?.address?.addressLocality), line(ld?.jobLocation?.address?.addressCountry)].filter(Boolean);
  const reqId = line(info?.jobReqId) || line(ld?.identifier?.value) || ddOf("requisitionId")[0] || reqFromUrl;

  let jobDesc = "";
  let source = "";
  if (info?.jobDescription) {
    jobDesc = htmlText(info.jobDescription);
    source = "Workday's job data";
  }
  if (!jobDesc && q("jobPostingDescription")) {
    jobDesc = textOf(q("jobPostingDescription"));
    source = "job page";
  }
  if (!jobDesc && ld?.description) {
    jobDesc = clean(ld.description);
    source = "page data";
  }
  if (!jobDesc) {
    const selection = String(window.getSelection() || "").trim();
    jobDesc = clean(selection || shownText(document.querySelector("main")) || "");
    source = selection ? "your selection" : "page text (job description not found)";
  }

  const closed = info && info.canApply === false;
  const details = [
    ["Company", company],
    ["Location", [...new Set(locations)].join(" · ")],
    ["Remote type", line(info?.remoteType)],
    ["Time type", line(info?.timeType) || ddOf("time")[0] || line(ld?.employmentType).replace(/_/g, " ").toLowerCase()],
    ["Posted", line(info?.startDate) || line(ld?.datePosted) || line(info?.postedOn) || ddOf("postedOn")[0]],
    ["Apply by", line(info?.endDate) || line(ld?.validThrough).slice(0, 10)],
    ["Job requisition ID", reqId],
    ["Apply", closed ? "closed: this job no longer takes applications" : `on ${company}'s Workday (Apply Manually, with a Workday account)`],
  ]
    .filter(([, v]) => v && String(v).trim())
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");

  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : "Cannot find the job on this tab. Open the Workday job page (wait for it to load) and Grab again.",
    url,
    jobTitle,
    company,
    jobDesc: jobDesc.slice(0, 30000),
    details,
    extra: { source, closed: !!closed, reqId },
  };
}

/**
 * Open Workday's application and get past its account step (runs in the page; the site's openForm).
 * One action per call: it returns { ok, again: true, did } after an action, and lib/flow.js calls
 * it again (after the page loads, when the action took the tab to another page), until the
 * application's step shows its fields: { ok, opened }.
 *   job page        clicks Apply (data-automation-id="adventureButton"); "Start Your Application"
 *                   opens: clicks Apply Manually (…/apply/applyManually). When the dialog doesn't
 *                   show (Workday draws it only on a tab you can see) or the click doesn't take,
 *                   it opens Apply Manually's page itself: Apply is clicked once per job page.
 *   Create Account  types the email, the password twice, ticks the privacy consent
 *                   (createAccountCheckbox), clicks Create Account (its click_filter: the visible
 *                   box over the real, hidden button). An account that exists already: Sign In.
 *   Sign In         types the email and the password, clicks Sign In.
 *   a step          My Information, My Experience, Application Questions, Voluntary Disclosures,
 *                   Self Identify: waits for its fields. Review has none: says so.
 * `account`: { email, password }. Uses the page's __jfHuman (lib/human.js: clicks and types like a
 * person) when it is installed, and the real mouse (__jfReal) for the account buttons when the Mouse
 * server is connected. Never touches the robots-only box ("beecatcher"). Self-contained.
 * Returns { ok, error?, again?, did?, opened?, verifyEmail? }.
 */
export async function openWorkdayApply(root, account) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const H = globalThis.__jfHuman;
  const R = globalThis.__jfReal;
  const all = (id, scope = document) => [...scope.querySelectorAll(`[data-automation-id="${id}"]`)];
  const q = (id, scope = document) => all(id, scope).find(visible) || null;
  const until = async (test, ms, step = 200) => {
    for (let t = 0; t < ms; t += step) {
      const v = test();
      if (v) return v;
      await sleep(step);
    }
    return test();
  };
  const isOn = (box) => box.checked || box.getAttribute("aria-checked") === "true";
  const click = async (el, real = false) => {
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    await sleep(150);
    if (real && R && (await R.click(el).catch(() => false))) return;
    if (H) await H.click(el);
    else {
      const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
        el.dispatchEvent(new (t.startsWith("pointer") ? P : MouseEvent)(t, { bubbles: true, cancelable: true, view: window, button: 0 }));
      }
      el.click();
    }
  };
  const setNative = (el, v) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
  const type = async (el, v) => {
    if (!el || el.value === v) return;
    if (H) await H.type(el, v);
    else {
      el.focus();
      setNative(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.blur();
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    }
  };
  const pageText = () => String(document.body?.innerText || "");
  // Workday's live region says "<page> is loaded": not an error.
  const errors = () =>
    [
      ...new Set(
        [...document.querySelectorAll('[data-automation-id="errorMessage"], [data-automation-id*="rrorMessage"], [data-automation-id="inputAlert"], [role="alert"]')]
          .filter(visible)
          .map((el) => line(el.innerText))
          .filter((t) => t && t.length < 300 && !/\bis loaded$|^loading/i.test(t))
      ),
    ].slice(0, 3);
  const activeStep = () => {
    const labels = [...(q("progressBarActiveStep")?.querySelectorAll("label") || [])].map((l) => line(l.innerText)).filter(Boolean);
    return labels.filter((t) => !/^(current )?step \d+ of \d+$/i.test(t)).pop() || "";
  };
  const createForm = () => (q("verifyPassword") || q("createAccountCheckbox") ? q("verifyPassword")?.closest("form") || document : null);
  const signInForm = () => (!q("verifyPassword") && q("password") && q("email") ? q("password").closest("form") || document : null);
  const verifyAsked = () =>
    /\bverify your (email|account)\b|\bverification (email|link)\b|\bsent (you )?an email\b.{0,80}\b(verify|activate|confirm)|\bactivate your account\b|\bconfirm your email\b/i.test(pageText());
  const appliedAlready = () => /you(?:'|’)?ve already applied|you have already applied|already applied (to|for) this job/i.test(pageText());
  const FIELDS = 'input:not([type="hidden"]), select, textarea, button[aria-haspopup="listbox"]';
  const scope = () => {
    for (const sel of root?.selectors || []) for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    return document.body;
  };
  /** The application's step has rendered its fields (not the account form's). */
  const stepFields = () =>
    !createForm() &&
    !signInForm() &&
    [...scope().querySelectorAll(FIELDS)].some((f) => f.getAttribute("data-automation-id") !== "beecatcher" && (visible(f) || visible(f.labels?.[0]) || visible(f.parentElement)));
  /** The account form's button: its click_filter box (what a person clicks), else the button itself. */
  const accountButton = (form, buttonId, re) => {
    const filter = all("click_filter", form).find((f) => visible(f) && re.test(line(f.getAttribute("aria-label") || f.parentElement?.innerText)));
    return filter || q(buttonId, form) || all(buttonId, form)[0] || null;
  };
  /**
   * After an account button: "gone" (the form went away), "error", "verify" (verify your email), or
   * "". `verifyBefore`: the page said "verify" before the click (Workday's note on Sign In after
   * Create Account): only Workday's errors then tell.
   */
  const afterAccount = (formNow, ms, verifyBefore = false) =>
    until(() => (!verifyBefore && verifyAsked() ? "verify" : !formNow() ? "gone" : errors().length ? "error" : ""), ms, 250).then((r) => r || "");
  // This email has an account at this company: Workday said so, or Site Bidder created it (then it
  // is verified by email and signed in to, never created again). `account.exists`: the panel knows.
  // Kept in localStorage (the company's Workday site: every tab, every later bid), not only this
  // tab's sessionStorage: a new tab (the next job, Auto-bid) would else create the account again.
  const existsKey = () => `jf-wd-exists:${String(account?.email || "").toLowerCase()}`;
  const markExists = () => {
    for (const st of [globalThis.localStorage, globalThis.sessionStorage]) {
      try {
        st?.setItem(existsKey(), "1");
      } catch {
        /* storage off */
      }
    }
  };
  const knownExists = () => {
    if (account?.exists) return true;
    for (const st of [globalThis.localStorage, globalThis.sessionStorage]) {
      try {
        if (st?.getItem(existsKey()) === "1") return true;
      } catch {
        /* storage off */
      }
    }
    return false;
  };
  /** Create Account's way to Sign In: Workday's signInLink, else a visible "Sign In" link or button (not the form's submit). */
  const signInLink = () =>
    q("signInLink") ||
    [...document.querySelectorAll('a, button, [role="button"], [role="link"]')].find(
      (b) => visible(b) && /^sign in$/i.test(line(b.innerText || b.getAttribute("aria-label"))) && !/submit/i.test(b.getAttribute("data-automation-id") || "") && b.type !== "submit"
    ) ||
    null;
  /**
   * Sign In drawn as a choice of ways (Sign in with Google / LinkedIn / "Sign in with email"):
   * the email button, which shows the email and password form.
   */
  const emailChoice = () =>
    !createForm() && !signInForm()
      ? q("SignInWithEmailButton") ||
        q("signInWithEmailButton") ||
        [...document.querySelectorAll('button, [role="button"], a')].find((b) => visible(b) && /^(sign in|continue|log in) with email$/i.test(line(b.innerText || b.getAttribute("aria-label")))) ||
        null
      : null;
  const noEmail = { ok: false, error: "No email for the Workday account: set the email of this device's resume in Job Finder (Resumes), or your Applicant profile's email." };

  if (appliedAlready()) return { ok: false, error: "Workday says you already applied to this job." };

  // The application's pages (…/apply/applyManually) load after Apply Manually: wait for what they
  // show (the account form, or a step's fields) before doing anything; never Apply again there.
  const inApply = () => /\/apply(\/|$)/.test(location.pathname);
  const accountStep = () => /create account|sign in/i.test(activeStep());
  const ready = () => createForm() || signInForm() || emailChoice() || (activeStep() && !accountStep() && stepFields());
  // Workday's own Sign In page (…/login?redirect=…/apply/applyManually: NVIDIA, Stryker) draws its
  // ways to sign in (Google / LinkedIn / "Sign in with email") after the page: waited for too.
  const onLogin = () => /\/login\/?$/.test(location.pathname);
  if ((inApply() || accountStep() || onLogin()) && !ready()) await until(ready, 30000, 250);
  // Fields that just rendered: a moment for the page to settle (typing earlier may be wiped).
  if (createForm() || signInForm()) await sleep(1000);

  // ---- Sign In's choice of ways: "Sign in with email" ----
  const byEmail = emailChoice();
  if (byEmail) {
    if (!account?.email) return noEmail;
    await sleep(500);
    await click(byEmail);
    if (!(await until(() => createForm() || signInForm(), 8000, 250))) {
      byEmail.click(); // the click didn't take: the button's own click, once
      await until(() => createForm() || signInForm(), 8000, 250);
    }
    if (createForm() || signInForm()) return { ok: true, again: true, opened: true, did: "chose Sign in with email" };
    return { ok: false, error: "Clicked Sign in with email on Workday, but its email form didn't show. Click it on the page, then Scrape questions again." };
  }

  // ---- an application step ----
  const step = activeStep();
  if (step && !/create account|sign in/i.test(step) && !createForm() && !signInForm()) {
    if (await until(stepFields, 12000, 250)) {
      await sleep(500); // the rest of its fields render a moment later
      return { ok: true, opened: false, step };
    }
    if (/review/i.test(step)) return { ok: false, error: "This is the Review step of the Workday application: check it, then click Submit there." };
    // Workday's own error page in the step ("Something went wrong. Please refresh the page and then try again.").
    if (/something went wrong/i.test(document.body?.innerText || "")) return { ok: false, error: `Workday shows "Something went wrong" on its ${step} step: reload the page (the application stays saved), then Scrape questions again.` };
    return { ok: false, error: `No questions on this step of the Workday application (${step}): check it, then click Save and Continue there and Scrape again.` };
  }

  // ---- Create Account ----
  const cf = createForm();
  if (cf) {
    if (!account?.email) return noEmail;
    // The account exists (created and verified before): Sign In, never Create Account again.
    if (knownExists()) {
      const link = signInLink();
      if (!link) return { ok: false, error: `The Workday account for ${account.email} exists, but there is no Sign In link on the account form: click Sign In on the page, then Scrape questions again.` };
      await click(link);
      await until(signInForm, 6000);
      return { ok: true, again: true, opened: true, did: `the Workday account for ${account.email} exists: signing in` };
    }
    // Typed again when the page drew the form again meanwhile (a value gone).
    for (let i = 0; i < 2; i++) {
      const f = createForm() || cf;
      await type(q("email", f), account.email);
      await type(q("password", f), account.password);
      await type(q("verifyPassword", f), account.password);
      await sleep(400);
      const g = createForm() || cf;
      if (q("email", g)?.value === account.email && q("password", g)?.value && q("verifyPassword", g)?.value) break;
    }
    const box = q("createAccountCheckbox", cf) || all("createAccountCheckbox", cf)[0];
    if (box && !isOn(box)) {
      await click(visible(box) ? box : box.labels?.[0] || box);
      if (!isOn(box) && box.labels?.[0]) await click(box.labels[0]);
    }
    const btn = accountButton(cf, "createAccountSubmitButton", /create account/i);
    if (!btn) return { ok: false, error: "No Create Account button on Workday's account form." };
    await click(btn, true);
    let r = await afterAccount(createForm, 15000);
    if (!r) {
      // The click didn't take: the real (hidden) button, once.
      const real = all("createAccountSubmitButton", cf)[0];
      if (real && real !== btn) {
        real.click();
        r = await afterAccount(createForm, 10000);
      }
    }
    if (r === "verify" || r === "gone") markExists();
    if (r === "verify") return { ok: false, verifyEmail: true, did: "created the Workday account", error: `Workday sent an email to ${account.email} to verify the new account.` };
    if (r === "gone") return { ok: true, again: true, opened: true, did: `created the Workday account (${account.email})` };
    const errs = errors();
    // Only Workday's error says so: the page's own "Already have an account? Sign In" is always there.
    if (errs.some((t) => /already|exists|in use|registered/i.test(t))) {
      markExists();
      const link = signInLink();
      if (!link) return { ok: false, error: `Workday says an account for ${account.email} exists: sign in on the page, then Scrape questions again.` };
      await click(link);
      await until(signInForm, 6000);
      return { ok: true, again: true, opened: true, did: `the Workday account for ${account.email} exists: signing in` };
    }
    if (errs.length) return { ok: false, error: `Workday did not create the account: ${errs.join("; ")}` };
    return { ok: false, error: "Clicked Create Account, but Workday didn't go on. Check the account form on the page (or create the account yourself), then Scrape questions again." };
  }

  // ---- Sign In ----
  const sf = signInForm();
  if (sf) {
    if (!account?.email) return noEmail;
    // Some companies show Sign In first, with a Create Account link: a new account first, unless
    // Workday said this email has one already (then Sign In).
    let exists = knownExists();
    // Create Account takes you here with "An email has been sent to you. Please verify your
    // account.": the account exists (never create it again); signing in tells whether it's verified.
    const verifyBefore = verifyAsked();
    if (verifyBefore) {
      exists = true;
      markExists();
    }
    const createLink = q("createAccountLink") || q("createAccountExpandButton");
    if (createLink && !exists) {
      await click(createLink);
      await until(createForm, 8000);
      if (createForm()) return { ok: true, again: true, opened: true, did: "opened Create Account" };
    }
    await type(q("email", sf), account.email);
    await type(q("password", sf), account.password);
    const btn = accountButton(sf, "signInSubmitButton", /sign in/i);
    if (!btn) return { ok: false, error: "No Sign In button on Workday's sign-in form." };
    await click(btn, true);
    let r = await afterAccount(signInForm, 15000, verifyBefore);
    if (!r) {
      const real = all("signInSubmitButton", sf)[0];
      if (real && real !== btn) {
        real.click();
        r = await afterAccount(signInForm, 10000, verifyBefore);
      }
    }
    if (r === "verify") return { ok: false, verifyEmail: true, error: `Workday asks to verify ${account.email} first (it emailed a link).` };
    if (r === "gone") {
      markExists();
      return { ok: true, again: true, opened: true, did: `signed in to Workday (${account.email})` };
    }
    const errs = errors();
    if (errs.some((t) => /verify|verification|activate/i.test(t))) {
      // "Verify your account before you sign in or request a verification email." Just after Create
      // Account, Workday has sent it; else (that email's link didn't work, or it never came) ask for
      // a new one, so the panel waits for that newer email.
      const resend = verifyBefore
        ? null
        : [...document.querySelectorAll('a, button, [role="button"], [role="link"]')].find(
            (b) => visible(b) && /\b(re-?send|request|send( me)?( a)?( new)?)\b.{0,30}\b(verification|verify|activation)\b|\b(verification|activation) (email|link)\b/i.test(line(b.innerText || b.getAttribute("aria-label")))
          );
      if (resend) {
        await click(resend);
        await sleep(2000);
      }
      return {
        ok: false,
        verifyEmail: true,
        requested: !!resend,
        did: resend ? "asked Workday for a new verification email" : "",
        error: `Workday asks to verify ${account.email} first${resend ? " (asked it to email a new link)" : ""}: ${errs.join("; ")}`,
      };
    }
    // No account for this email at this company (and it wasn't said to exist): create it.
    const link = q("createAccountLink") || q("createAccountExpandButton");
    if (link && !exists && errs.some((t) => /invalid|incorrect|wrong|not (found|recogni[sz]ed)|no account|does not exist/i.test(t))) {
      await click(link);
      await until(createForm, 8000);
      if (createForm()) return { ok: true, again: true, opened: true, did: "no Workday account yet: opened Create Account" };
    }
    return {
      ok: false,
      error: errs.length
        ? `Workday did not sign you in: ${errs.join("; ")}. (An account made with another password: reset it on the page.)`
        : "Clicked Sign In, but Workday didn't go on. Sign in on the page, then Scrape questions again.",
    };
  }

  /**
   * The job's Apply Manually page (…/apply/applyManually, where the dialog's link goes): the link's
   * address, else Apply's (…/apply on this site) + /applyManually; "" when neither is there.
   */
  const manualUrl = () => {
    const link = all("applyManually").find((a) => a.href);
    if (link) return link.href;
    try {
      const u = new URL((q("adventureButton") || all("adventureButton")[0])?.href || "");
      if (u.origin !== location.origin || !/\/apply\/?$/.test(u.pathname)) return "";
      u.pathname = u.pathname.replace(/\/?$/, "/applyManually");
      return u.href;
    } catch {
      return "";
    }
  };
  const goManual = (to, did) => {
    location.assign(to);
    return { ok: true, again: true, opened: true, did };
  };

  // ---- "Start Your Application": Apply Manually ----
  const manual = q("applyManually");
  if (manual) {
    const to = manualUrl();
    await click(manual);
    // It loads …/apply/applyManually (this call ends with the page). Still on the job page after a
    // while: the click didn't take, so go there.
    await until(() => inApply(), 8000, 250);
    if (!inApply() && to) return goManual(to, "opened Apply Manually");
    // Wait there until its form has loaded (the next call fills it).
    await until(() => inApply() && ready(), 25000, 250);
    return { ok: true, again: true, opened: true, did: "clicked Apply Manually" };
  }

  // On the application's page and still nothing to fill: not the job page, so no Apply here.
  if (inApply()) {
    if (await until(() => ready() || q("applyManually"), 15000, 250)) return { ok: true, again: true, did: "" };
    return { ok: false, error: "Workday's application page didn't load its form. Wait for it on the tab (or reload it), then Scrape questions again." };
  }

  // ---- the job page: Continue Application (an application started before, e.g. a bid that
  // stopped part way): it reopens that application at its saved step. Not Apply Manually's page,
  // which would start another one. ----
  const CONTINUE = /^(continue|resume)( (my|your))? application$|^continue applying$/i;
  const continueButton = () =>
    [...document.querySelectorAll('[data-automation-id*="continue" i], a[role="button"], a[href*="/apply"], button')].find(
      (b) => visible(b) && CONTINUE.test(line(b.innerText || b.getAttribute("aria-label"))) && !b.closest("header, nav"),
    ) || null;
  const cont = continueButton();
  if (cont) {
    await click(cont);
    await until(() => createForm() || signInForm() || activeStep() || inApply(), 15000, 250);
    return { ok: true, again: true, opened: true, did: "clicked Continue Application" };
  }

  // ---- the job page: Apply ----
  const apply =
    q("adventureButton") ||
    [...document.querySelectorAll('a[role="button"], button')].find((b) => visible(b) && /^apply( now)?$/i.test(line(b.innerText)) && !b.closest("header, nav"));
  if (apply) {
    // Apply once per job page: clicked a moment ago and no dialog came (Workday draws it only on a
    // tab you can see; a covered or minimized window, or a click that didn't take): Apply Manually's
    // page itself, never Apply again and again.
    const key = `jf-wd-apply:${location.pathname}`;
    let before = 0;
    try {
      before = Number(sessionStorage.getItem(key) || 0);
      sessionStorage.setItem(key, String(Date.now()));
    } catch {
      /* storage off */
    }
    const to = manualUrl();
    if (to && Date.now() - before < 120000) return goManual(to, "opened Apply Manually (Workday's Start Your Application didn't show)");
    await click(apply);
    // "Start Your Application" (Autofill with Resume / Apply Manually / Use My Last Application),
    // or straight to the application.
    const shown = await until(() => q("applyManually") || createForm() || signInForm() || activeStep() || inApply(), 10000);
    if (!shown && to) return goManual(to, "clicked Apply; opened Apply Manually (its dialog didn't show)");
    return { ok: true, again: true, opened: true, did: "clicked Apply" };
  }

  // Still loading (the app renders after the page): the next call looks again.
  const any = await until(() => q("applyManually") || createForm() || signInForm() || emailChoice() || activeStep() || q("adventureButton") || continueButton(), 10000);
  if (any) return { ok: true, again: true, did: "" };
  // The job was taken down: Workday shows "The page you are looking for doesn't exist."
  if (/page you are looking for (doesn.t|does not) exist|job (posting )?(is )?no longer available|position has been filled/i.test(document.body?.innerText || "")) {
    return { ok: false, error: "This Workday job is gone (Workday says the page doesn't exist, or the job is no longer available): skip it." };
  }
  return { ok: false, error: "No Apply or Continue Application button on this tab. Open the Workday job page (wait for it to load), then Scrape questions again." };
}

/**
 * Workday's application steps (runs in the page; the site's `steps`). Self-contained.
 *   "state"  { ok, step, index, total, review, next, sections: { work, education, languages }, errors }:
 *            the step shown (progressBarActiveStep), its Save and Continue (pageFooterNextButton)
 *            and, on My Experience, how many entries each section has.
 *   "add"    `want` = { work, education, languages }: clicks a section's Add / Add Another
 *            (add-button) until it has that many entries (never removes any). { ok, did, sections }.
 *   "remove" `want` = entry names (["Education 2"]): clicks each one's Delete (panel-set-delete-button).
 *            { ok, removed, failed }.
 *   "next"   clicks Save and Continue and waits for the next step: { ok, step, review } or
 *            { ok: false, error } (Workday's errors when it stayed on the step).
 *   "submit" on Review: clicks Submit and waits for Workday's "Congratulations" (or Candidate Home's
 *            My Applications, …/jobTasks/completed/application): { ok, clicked }; want "check": only
 *            reads whether the page shows it was sent ({ ok, already }), never clicks
 *            or { ok: false, clicked?, error }.
 * Uses the page's __jfHuman (lib/human.js) for clicks when installed.
 */
export async function workdayStep(root, action = "state", want = null) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const H = globalThis.__jfHuman;
  const q = (id, scope = document) => [...scope.querySelectorAll(`[data-automation-id="${id}"]`)].find(visible) || null;
  const click = async (el) => {
    el.scrollIntoView({ block: "center" });
    await sleep(150);
    if (H) return H.click(el);
    const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      el.dispatchEvent(new (t.startsWith("pointer") ? P : MouseEvent)(t, { bubbles: true, cancelable: true, view: window, button: 0 }));
    }
    el.click();
  };
  const errors = () =>
    [
      ...new Set(
        [...document.querySelectorAll('[data-automation-id="errorMessage"], [data-automation-id*="rrorMessage"], [data-automation-id="inputAlert"], [data-automation-id="errorBanner"], [role="alert"]')]
          .filter(visible)
          .map((el) => line(el.innerText))
          .filter((t) => t && t.length < 300 && !/\bis loaded$|^loading/i.test(t))
      ),
    ].slice(0, 4);
  const progress = () => {
    const box = q("progressBarActiveStep");
    const labels = [...(box?.querySelectorAll("label") || [])].map((l) => line(l.innerText)).filter(Boolean);
    const m = labels.map((t) => t.match(/step (\d+) of (\d+)/i)).find(Boolean);
    return { step: labels.filter((t) => !/^(current )?step \d+ of \d+$/i.test(t)).pop() || "", index: m ? +m[1] : 0, total: m ? +m[2] : 0 };
  };
  // My Experience's sections: role=group labelled "<name>-section", each with its Add button; the
  // entries in it are role=group panels labelled "<name> <n>-panel".
  const KINDS = { work: /experience|employment|work history/i, education: /education/i, languages: /language/i };
  const sectionOf = (kind) =>
    [...document.querySelectorAll('[role="group"][aria-labelledby$="-section"]')].find((g) => {
      const h = document.getElementById(g.getAttribute("aria-labelledby"));
      return h && KINDS[kind].test(line(h.innerText)) && visible(g);
    }) || null;
  const own = (g, el) => el.closest('[role="group"][aria-labelledby$="-section"]') === g;
  const entries = (g) => [...g.querySelectorAll('[role="group"][aria-labelledby$="-panel"]')].filter((p) => own(g, p)).length;
  const addButton = (g) => [...g.querySelectorAll('[data-automation-id="add-button"]')].filter((b) => visible(b) && !b.disabled && own(g, b)).pop() || null;
  const sections = () => {
    const out = {};
    for (const k of Object.keys(KINDS)) {
      const g = sectionOf(k);
      if (g && addButton(g)) out[k] = entries(g);
    }
    return out;
  };
  const nextButton = () =>
    q("pageFooterNextButton") ||
    [...(q("pageFooter") || document).querySelectorAll("button")].find((b) => visible(b) && /^(save and continue|continue|next)$/i.test(line(b.innerText))) ||
    null;
  const state = () => {
    const p = progress();
    const nb = nextButton();
    return { ok: !!p.step, ...p, review: /^review$/i.test(p.step), next: nb ? line(nb.innerText) : "", sections: sections(), errors: errors() };
  };

  if (action === "state") return state();

  if (action === "add") {
    const did = [];
    for (const [k, n] of Object.entries(want || {})) {
      const g = sectionOf(k);
      if (!g || !KINDS[k]) continue;
      let added = 0;
      for (let guard = 0; entries(g) < n && guard < n + 2; guard++) {
        const b = addButton(g);
        if (!b) break;
        const before = entries(g);
        await click(b);
        for (let t = 0; t < 5000 && entries(g) <= before; t += 150) await sleep(150);
        if (entries(g) <= before) break;
        added++;
        await sleep(400); // its fields render
      }
      if (added) {
        const h = document.getElementById(g.getAttribute("aria-labelledby"));
        did.push(`${added} ${line(h?.innerText) || k}`);
      }
    }
    if (did.length) await sleep(600);
    return { ok: true, did: did.length ? `added ${did.join(", ")}` : "", sections: sections() };
  }

  if (action === "remove") {
    // Entries ("Education 2") whose answer the page doesn't have (a school not in Workday's
    // list): their panel's Delete. The last first, as Workday numbers the ones after again.
    const nameOf = (p) => line(document.getElementById(p.getAttribute("aria-labelledby"))?.innerText || p.getAttribute("aria-labelledby").replace(/-panel$/, "").replace(/-/g, " "));
    const panel = (name) => [...document.querySelectorAll('[role="group"][aria-labelledby$="-panel"]')].find((p) => visible(p) && nameOf(p).toLowerCase() === String(name).toLowerCase()) || null;
    const delButton = (p) =>
      [...p.querySelectorAll('[data-automation-id="panel-set-delete-button"], button')].find(
        (b) => visible(b) && b.closest('[role="group"][aria-labelledby$="-panel"]') === p && (b.getAttribute("data-automation-id") === "panel-set-delete-button" || /^delete\b/i.test(line(b.innerText || b.getAttribute("aria-label"))))
      ) || null;
    const num = (n) => +(String(n).match(/(\d+)\s*$/)?.[1] || 0);
    const removed = [];
    const failed = [];
    for (const name of [...(want || [])].sort((a, b) => num(b) - num(a))) {
      const p = panel(name);
      const b = p && delButton(p);
      if (!b) {
        failed.push(`${name} (${p ? "no Delete button" : "not on the page"})`);
        continue;
      }
      const count = document.querySelectorAll('[role="group"][aria-labelledby$="-panel"]').length;
      await click(b);
      for (let t = 0; t < 5000 && p.isConnected && document.querySelectorAll('[role="group"][aria-labelledby$="-panel"]').length >= count; t += 150) await sleep(150);
      if (p.isConnected && document.querySelectorAll('[role="group"][aria-labelledby$="-panel"]').length >= count) failed.push(`${name} (Delete did not remove it)`);
      else removed.push(name);
      await sleep(400);
    }
    return { ok: !failed.length, removed, failed };
  }

  if (action === "submit") {
    // Review's footer button reads Submit; Workday then shows "Congratulations" ("Your application
    // has successfully been submitted.").
    const SENT = /\bcongratulations\b|successfully been submitted|application (has been|was) (successfully )?submitted|thank(s| you) for applying|you('|’)?ve already applied/i;
    // Some companies (GDIT) skip "Congratulations" and go to Candidate Home, where My Applications
    // lists it: …/jobTasks/completed/application.
    const sent = () =>
      /^congratulations\b/i.test(document.title) ||
      /\/jobTasks\/completed\/application\b/i.test(location.pathname) ||
      SENT.test(String(document.body?.innerText || "")) ||
      (/\bmy applications\b/i.test(String(document.body?.innerText || "")) && /\bdate submitted\b/i.test(String(document.body?.innerText || "")) && !q("progressBarActiveStep"));
    if (sent()) return { ok: true, clicked: "", already: true };
    // Only asks (never clicks): was it sent? (flow.js after Submit took the tab to another page.)
    if (want === "check") return { ok: false, error: "Workday didn't show it was sent." };
    const now = progress();
    if (!/^review$/i.test(now.step)) return { ok: false, error: `Not on Review yet (on ${now.step || "no step"}): fill the steps first.` };
    const b = nextButton() || [...(q("pageFooter") || document).querySelectorAll("button")].find((x) => visible(x) && /^submit$/i.test(line(x.innerText)));
    if (!b || !/submit/i.test(line(b.innerText))) return { ok: false, error: "No Submit button on Review." };
    if (b.disabled || b.getAttribute("aria-disabled") === "true") return { ok: false, error: "Submit is disabled on Review." };
    const label = line(b.innerText);
    await click(b);
    for (let t = 0; t < 40000; t += 250) {
      await sleep(250);
      if (sent()) return { ok: true, clicked: label };
      if (t >= 4000 && errors().length && !q("wd-LoadingPanel")) break;
    }
    const errs = errors();
    return {
      ok: false,
      clicked: label,
      error: errs.length ? `Workday did not submit: ${errs.join("; ")}.` : "Workday didn't show its confirmation in time: check the page.",
    };
  }

  if (action === "next") {
    const before = progress();
    if (/^review$/i.test(before.step)) return { ok: false, error: "This is the Review step: check it, then click Submit there." };
    // Never Submit: on Review the footer's button is Submit, and the step name can be in another
    // language or unreadable. The last step, or a button that says submit / send, is not clicked.
    if (before.total && before.index >= before.total) return { ok: false, error: "This is the last step (Review): check it, then click Submit there." };
    const b = nextButton();
    if (!b) return { ok: false, error: `No Save and Continue button on ${before.step || "this step"}.` };
    if (/submit|absenden|einreichen|soumettre|envoyer|enviar|inviare|invia|indienen|verzenden|wy(s|ś)lij|odeslat|提交|送信|제출/i.test(line(b.innerText)))
      return { ok: false, error: "The button here submits the application: check the page, then click Submit there." };
    if (b.disabled || b.getAttribute("aria-disabled") === "true") return { ok: false, error: `Save and Continue is disabled on ${before.step || "this step"}.` };
    const label = line(b.innerText) || "Save and Continue";
    await click(b);
    // The next step shows (the page doesn't load: its progress bar moves on), or Workday stays and
    // shows what is wrong.
    for (let t = 0; t < 25000; t += 250) {
      await sleep(250);
      const now = progress();
      if (now.step && (now.step !== before.step || now.index !== before.index)) {
        await sleep(800); // its fields render
        return { ok: true, clicked: label, step: now.step, index: now.index, total: now.total, review: /^review$/i.test(now.step) };
      }
      if (t >= 3000 && errors().length && !q("wd-LoadingPanel")) break;
    }
    const errs = errors();
    return {
      ok: false,
      clicked: label,
      error: errs.length
        ? `Workday stayed on ${before.step || "this step"} after ${label}: ${errs.join("; ")}`
        : `Clicked ${label}, but Workday stayed on ${before.step || "this step"}. Check the step on the page.`,
    };
  }
  return { ok: false, error: `Unknown action ${action}.` };
}
