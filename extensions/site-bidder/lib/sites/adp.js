// ADP Workforce Now: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

// ---- ADP Workforce Now: one job, two ids ----
// The job page is workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=<company
// uuid>&jobId=<id>, its application …/mascsr/applicant/mdf/recruitment/postLogin.html?cid=…&jobId=…
// &requisitionId=<id>. A job has its own id (9201705353602_62, the application's requisitionId) and
// the company's short one (594893); links use either. Grab job and Scrape questions read both
// (readAdpJob's extra), and the panel keeps which short id is which job (localStorage, the newest
// 500), so both count as one job.
const ADP_IDS_KEY = "jf.adp.jobIds";
const ADP_PAGE_RE = /^https?:\/\/workforcenow\.adp\.com\/mascsr\/(default|applicant)\/mdf\/recruitment\/(recruitment|postLogin)\.html\?/i;
const adpIds = (() => {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(ADP_IDS_KEY) || "{}") || {};
  } catch {
    return {};
  }
})();
/** The cid and the job's id of an ADP Workforce Now address, or null. */
function adpParams(url) {
  if (!ADP_PAGE_RE.test(String(url || ""))) return null;
  let p;
  try {
    p = new URL(url).searchParams;
  } catch {
    return null;
  }
  const cid = String(p.get("cid") || "").toLowerCase();
  const id = String(p.get("requisitionId") || p.get("jobId") || "");
  return /^[0-9a-f-]{20,}$/.test(cid) && /^[A-Za-z0-9_-]{3,}$/.test(id) ? { cid, id } : null;
}
/** adp/<cid>/<job's own id> for the job page and its application (a short id once its job is known). */
function adpKey(url) {
  const p = adpParams(url);
  if (!p) return "";
  const id = adpIds[`${p.cid}/${p.id}`] || p.id;
  return `adp/${p.cid}/${id.toLowerCase()}`;
}
/** Remember the job's own id of its short one (readAdpJob's extra). */
function learnAdp(r) {
  const p = adpParams(r?.url);
  const item = String(r?.extra?.itemId || "");
  const ext = String(r?.extra?.externalId || "");
  if (!p || !/^[A-Za-z0-9_-]{3,}$/.test(item) || !/^[A-Za-z0-9_-]{3,}$/.test(ext) || item === ext) return;
  const k = `${p.cid}/${ext}`;
  if (adpIds[k] === item) return;
  delete adpIds[k];
  adpIds[k] = item;
  const keys = Object.keys(adpIds);
  for (const x of keys.slice(0, Math.max(0, keys.length - 500))) delete adpIds[x];
  try {
    globalThis.localStorage?.setItem(ADP_IDS_KEY, JSON.stringify(adpIds));
  } catch {
    // kept for this session only
  }
}

/**
 * ADP Workforce Now's application (…/postLogin.html), for lib/page.js's scoped scan: the wizard's
 * current step (not its header or footer).
 */
export const ADP_APPLY_ROOT = {
  selectors: [".mdf-custom-wizard-steps"],
  text: "",
};

export default {
  id: "adp",
  name: "ADP",
  home: "https://workforcenow.adp.com/",
  // A company's ADP Workforce Now career center: workforcenow.adp.com/mascsr/default/mdf/recruitment/
  // recruitment.html?cid=<company uuid>&jobId=<id> (job page) and its application,
  // …/mascsr/applicant/mdf/recruitment/postLogin.html?cid=…&requisitionId=<id>. (ADP's other
  // career sites, myjobs.adp.com, are ADP MyJobs: lib/sites/adpmyjobs.js.)
  match: (url) => !!adpParams(url),
  jobKey: adpKey,
  learn: learnAdp,
  jobHint:
    "Open an ADP Workforce Now job page, e.g. https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=4c9a1f1d-ff7a-41e9-9b4a-aecb5ca84ec4&jobId=9201705353602_62.",
  formHint:
    "Scrape questions clicks Apply, signs in to ADP for this company (your profile's name, email and phone; ADP emails a code, which Get code from email puts in), then reads the application's current step (Personal Information, Resume, Questions, Voluntary Self-ID, Review Your Application, Self-Attest & Submit).",
  readJob: readAdpJob,
  grabNote: () => "ADP doesn't show the company's name: check Company.",
  // The application is a wizard (Next at the bottom): Scrape and Fill go one step at a time with
  // the generic reader and filler, inside its current step.
  questions: "steps",
  formRoot: ADP_APPLY_ROOT,
  openForm: openAdpApply,
  // openForm gets { email, firstName, lastName, phone } (your Applicant profile) for ADP's sign-in;
  // it returns { verifyCode: true } when ADP emailed the code (the panel gets it, then calls again).
  account: { contact: true },
  steps: adpStep,
  mainFrame: true,
  write: [],
  fill: null,
  applyHint:
    "With Submit and mark applied ticked, Fill goes on by itself: Next, the next step, and on Self-Attest & Submit the e-signature box and Submit, then Applied. Else (or when it stops on a step) fix the step on the page, click Next there, then Scrape questions again; on Self-Attest & Submit tick the box and click Submit yourself.",
};

// ======================= ADP Workforce Now =======================

/**
 * ADP Workforce Now job page (runs in the page; also on its application): workforcenow.adp.com/
 * mascsr/default/mdf/recruitment/recruitment.html?cid=<company uuid>&jobId=<id>, the application
 * …/mascsr/applicant/mdf/recruitment/postLogin.html?cid=…&requisitionId=<id>. The career center is
 * an app that reads the job from ADP's public API (the same request the page makes):
 * …/careercenter/public/events/staffing/v1/job-requisitions/<id>?cid=… — title, the description
 * (HTML), locations, worker category, posted date, requisition id. The id may be the job's own
 * (9201705353602_62) or the company's short one (594893): the API takes both and gives both
 * (extra.itemId, extra.externalId, kept by the site's `learn`). ADP doesn't say the company's name
 * on the page: company is "" (the link's company is used). Without the API, the rendered page.
 * Self-contained.
 */
export async function readAdpJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = (s) => clean(s).replace(/\s+/g, " ");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SKIP = 'button, svg, script, style, template, [aria-hidden="true"]';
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
        } else if (tag === "TD" || tag === "TH") {
          out.push(" ");
          walk(n);
          out.push(" ");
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
  // Parsed in a document of its own (inert: no images load, no onerror runs on ADP's page).
  const htmlText = (html) => textOf(new DOMParser().parseFromString(String(html || ""), "text/html").body);

  const params = new URLSearchParams(location.search);
  const cid = params.get("cid") || "";
  const id = params.get("requisitionId") || params.get("jobId") || "";
  const jobPage = cid && id ? `${location.origin}/mascsr/default/mdf/recruitment/recruitment.html?cid=${encodeURIComponent(cid)}&jobId=${encodeURIComponent(id)}` : location.href;

  let api = null;
  if (cid && id) {
    const lang = params.get("lang") || "en_US";
    const url = `/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions/${encodeURIComponent(id)}?cid=${encodeURIComponent(cid)}&lang=${encodeURIComponent(lang)}&locale=${encodeURIComponent(lang)}`;
    api = await fetch(url, { credentials: "include", headers: { Accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }

  let jobTitle = "";
  let jobDesc = "";
  const facts = [];
  let source = "ADP's job data";
  let extra = {};
  if (api?.requisitionTitle) {
    jobTitle = line(api.requisitionTitle);
    jobDesc = htmlText(api.requisitionDescription);
    const strings = Object.fromEntries((api.customFieldGroup?.stringFields || []).map((f) => [f.nameCode?.codeValue, f.stringValue]));
    const locations = (api.requisitionLocations || [])
      .map((l) => {
        const a = l.address || {};
        return line(l.nameCode?.shortName) || [a.cityName, a.countrySubdivisionLevel1?.codeValue, a.countryCode].filter(Boolean).join(", ");
      })
      .filter(Boolean);
    facts.push(["Location", [...new Set(locations)].join(" · ")]);
    facts.push(["Type", line(api.workLevelCode?.shortName)]);
    const posted = String(api.postDate || "").slice(0, 10);
    facts.push(["Posted", /^\d{4}-\d\d-\d\d$/.test(posted) ? posted : ""]);
    facts.push(["Requisition ID", line(api.clientRequisitionID)]);
    extra = { itemId: String(api.itemID || ""), externalId: String(strings.ExternalJobID || "") };
  } else {
    // The rendered page (its app may still be loading).
    for (let i = 0; i < 16 && !document.querySelector(".job-description-title"); i++) await sleep(500);
    jobTitle = line(document.querySelector(".job-description-title")?.innerText);
    jobDesc = textOf(document.querySelector(".job-description-data .fr-view, .job-description-data"));
    facts.push(["Location", line(document.querySelector(".job-description-location")?.innerText)]);
    facts.push(["Type", line(document.querySelector(".job-description-worker-catergory, .job-description-worker-category")?.innerText)]);
    facts.push(["Requisition ID", line(document.querySelector(".job-description-requisition")?.innerText).replace(/^requisition id:\s*/i, "")]);
    source = "job page";
  }
  facts.push(["Apply", "ADP Workforce Now application (sign in with a code ADP emails you)"]);
  const details = facts
    .filter(([, v]) => v && String(v).trim())
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");

  if (!jobDesc) {
    const selection = String(window.getSelection() || "").trim();
    jobDesc = clean(selection || shownText(document.body) || "");
    source = selection ? "your selection" : "page text (job description not found)";
  }
  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : "Cannot find the job on this tab. Open the ADP job page (wait for it to load) and Grab again.",
    url: jobPage,
    jobTitle,
    company: "",
    jobDesc: jobDesc.slice(0, 30000),
    details,
    extra: { source, ...extra },
  };
}

/**
 * Open ADP Workforce Now's application and sign in to it (runs in the page; the site's openForm).
 * One action per call: it returns { ok, again: true, did } after an action, and lib/flow.js calls it
 * again (after the page loads, when the action took the tab to another page), until the
 * application's first step shows its fields: { ok, opened }.
 *   job page            clicks Apply.
 *   privacy notice      "Certain jurisdictions require notice…" (some companies show it after Apply):
 *                       clicks Consent & Continue.
 *   Tell us about       types your first and last name, email and mobile number (`account`: from
 *   yourself            your Applicant profile), clicks Continue (it runs an invisible reCAPTCHA; a
 *                       puzzle is yours to solve).
 *   Get your            "Where would you like to receive a verification code?": picks the email,
 *   verification code   clicks Send.
 *   Enter the           { ok: false, verifyCode: true } while the box is empty: the panel gets the
 *   Verification Code   code from the email (Mail Box), puts it in, and calls again: clicks Verify.
 *   Complete Your       an application started before (this job was bid on earlier): after sign-in
 *   Application         ADP shows it instead of the wizard: clicks Complete Your Application.
 *   the application     Personal Information, Resume, Questions, Voluntary Self-ID, Review Your
 *                       Application, Self-Attest & Submit: waits for the step's fields.
 * `account`: { email, firstName, lastName, phone }. Uses the page's __jfHuman (lib/human.js) when
 * installed. Self-contained. Returns { ok, error?, again?, did?, opened?, verifyCode? }.
 */
export async function openAdpApply(root, account) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const H = globalThis.__jfHuman;
  const until = async (test, ms, step = 250) => {
    for (let t = 0; t < ms; t += step) {
      const v = test();
      if (v) return v;
      await sleep(step);
    }
    return test();
  };
  const click = async (el) => {
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    await sleep(150);
    if (H) return H.click(el);
    const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      el.dispatchEvent(new (t.startsWith("pointer") ? P : MouseEvent)(t, { bubbles: true, cancelable: true, view: window, button: 0 }));
    }
    el.click();
  };
  const setNative = (el, v) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
  const type = async (el, v) => {
    if (!el || v == null || el.value === v) return;
    if (H) return H.type(el, v);
    el.focus();
    setNative(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.blur();
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  };
  const byId = (id) => {
    const el = document.getElementById(id);
    return visible(el) ? el : null;
  };
  const pageText = () => String(document.body?.innerText || "");
  const errors = () =>
    [
      ...new Set(
        [...document.querySelectorAll('[role="alert"], .vdl-validation-error, .mdf-validated-field-error, .error-message')]
          .filter(visible)
          .map((el) => line(el.innerText))
          .filter((t) => t && t.length < 300 && !/check your other folders|^if you don.t see/i.test(t))
      ),
    ].slice(0, 3);

  // The application (Personal Information… Self-Attest & Submit): its step has rendered its fields.
  const FIELDS = 'input:not([type="hidden"]), select, textarea, [role="combobox"], sdf-radio-button, sdf-checkbox';
  const wizard = () => [...document.querySelectorAll(".mdf-custom-wizard-steps")].find(visible) || null;
  const stepReady = () => {
    const w = wizard();
    return !!w && [...w.querySelectorAll(FIELDS)].some((f) => visible(f) || visible(f.parentElement));
  };
  const codeBox = () => byId("oneTimePassWord");
  // "Where would you like to receive a verification code?": a radio per phone / email.
  const emailChoice = () => byId("emailIdentifierId");
  const phoneChoice = () => byId("phoneIdentifierId");
  const guestForm = () => byId("guestEmail");
  const applyButton = () =>
    byId("recruitment_jobDescription_apply") ||
    [...document.querySelectorAll("button.job-description-apply-item, button, sdf-button")].find((b) => visible(b) && /^apply$/i.test(line(b.innerText || b.getAttribute("label")))) ||
    null;
  const buttonIn = (scope, re) =>
    [...scope.querySelectorAll("button, sdf-button, [role='button']")].find(
      (b) => visible(b) && re.test(line(b.innerText || b.getAttribute("aria-label") || b.getAttribute("label"))) && !b.disabled && b.getAttribute("aria-disabled") !== "true"
    ) || null;
  // The privacy notice some companies show after Apply: Consent & Continue / Decline & Close.
  const privacyDialog = () =>
    byId("jdv_privacy_dailog") ||
    [...document.querySelectorAll("sdf-focus-pane, [role='dialog']")].find((d) => visible(d) && buttonIn(d, /^consent\s*(&|and)\s*continue$/i)) ||
    null;
  const appliedAlready = () => /you have already applied|you('|’)ve already applied|already applied (to|for) this (job|position)/i.test(pageText());
  const challenge = () =>
    [...document.querySelectorAll('iframe[src*="recaptcha"][src*="bframe"], iframe[title*="challenge" i]')].some((f) => visible(f) && f.getBoundingClientRect().height > 100);

  if (appliedAlready()) return { ok: false, error: "ADP says you already applied to this job." };

  // The application's page loads its steps a moment after the page itself. A step may have no
  // fields (Review Your Application): the wizard showing is enough, after a moment for its fields.
  const inWizard = () => !!wizard() || [...document.querySelectorAll(".mdf-segmented-wizard-header-item")].some(visible);
  // An application started before (a bid on this job earlier): after sign-in ADP shows it with
  // "Complete Your Application" instead of the wizard.
  const completeButton = () =>
    [...document.querySelectorAll("button, sdf-button, [role='button'], a")].find(
      (b) =>
        visible(b) &&
        !b.disabled &&
        b.getAttribute("aria-disabled") !== "true" &&
        /^(complete|continue|resume|finish) (your |my |the )?application$/i.test(line(b.innerText || b.getAttribute("label") || b.getAttribute("aria-label")))
    ) || null;
  if (/\/postLogin\.html/i.test(location.pathname) && !inWizard()) await until(() => inWizard() || completeButton(), 20000);
  if (inWizard()) {
    await until(stepReady, 3000);
    await sleep(600); // the rest of its fields render
    return { ok: true, opened: true };
  }
  const complete = completeButton();
  if (complete) {
    const label = line(complete.innerText || complete.getAttribute("label")) || "Complete Your Application";
    await click(complete);
    await until(() => inWizard() && stepReady(), 20000);
    if (!inWizard()) return { ok: false, error: `Clicked ${label}, but ADP's application steps didn't show: check the page, then Scrape questions again.` };
    return { ok: true, again: true, did: `clicked ${label}` };
  }

  // Enter the Verification Code: the code is yours (from the email), then Verify.
  const box = codeBox();
  if (box) {
    const code = String(box.value || "").replace(/\s/g, "");
    if (code.length < 4) return { ok: false, verifyCode: true, error: `ADP emailed a verification code${account?.email ? ` to ${account.email}` : ""}.` };
    const dialog = box.closest("sdf-focus-pane, [role='dialog'], .vdl-mdf-modal-content") || document;
    const verify = buttonIn(dialog, /^verify$/i) || buttonIn(document, /^verify$/i);
    if (!verify) return { ok: false, error: "The code is in, but the Verify button is not there (or disabled): click Verify yourself, then Scrape questions again." };
    await click(verify);
    const r = await until(() => (stepReady() || /\/postLogin\.html/i.test(location.pathname) ? "in" : errors().length && codeBox() ? "error" : ""), 20000);
    if (r === "error") return { ok: false, error: `ADP didn't take the code: ${errors().join("; ")}. Get code again (a newer email), or type it yourself and click Verify.` };
    return { ok: true, again: true, did: "verified the emailed code" };
  }

  // Get your verification code: by email (Mail Box reads it), never by text message.
  const byEmail = emailChoice();
  if (byEmail || phoneChoice()) {
    if (!byEmail) return { ok: false, error: "ADP offers to send the verification code by text message only: sign in on the page yourself, then Scrape questions again." };
    const radio = byEmail.querySelector("sdf-radio-button") || byEmail;
    const inner = radio.shadowRoot?.querySelector("input, [role='radio']") || radio;
    await click(inner);
    await sleep(300);
    const dialog = byEmail.closest("sdf-focus-pane, [role='dialog']") || document;
    const send = byId("recruitment_login_guestLogin") || buttonIn(dialog, /^send$/i);
    if (!send) return { ok: false, error: "Picked the email for ADP's verification code, but found no Send button: click it yourself, then Scrape questions again." };
    await click(send);
    await until(() => codeBox() || errors().length, 15000);
    if (!codeBox()) return { ok: false, error: errors().length ? `ADP didn't send the code: ${errors().join("; ")}` : "Clicked Send, but ADP's code box didn't show: check the page." };
    return { ok: true, again: true, did: "asked ADP to email a verification code" };
  }

  // The privacy notice (over the job page): Consent & Continue.
  const privacy = privacyDialog();
  if (privacy) {
    const consent = buttonIn(privacy, /^consent\s*(&|and)\s*continue$/i) || buttonIn(document, /^consent\s*(&|and)\s*continue$/i);
    if (!consent) return { ok: false, error: "ADP shows its privacy notice, but found no Consent & Continue button: click it yourself, then Scrape questions again." };
    await click(consent);
    await until(() => !privacyDialog() && (guestForm() || codeBox() || emailChoice() || stepReady() || /\/postLogin\.html/i.test(location.pathname)), 15000);
    if (privacyDialog()) return { ok: false, error: "Clicked Consent & Continue, but ADP's privacy notice is still open: check the page." };
    return { ok: true, again: true, did: "clicked Consent & Continue on ADP's privacy notice" };
  }

  // Tell us about yourself: your name, email and mobile number, then Continue.
  if (guestForm()) {
    if (!account?.email) return { ok: false, error: "No email to sign in to ADP with: set the email of this device's resume in Job Finder (Resumes), or your Applicant profile's email." };
    if (!account.firstName || !account.lastName) return { ok: false, error: "ADP asks for your first and last name: set them in your Applicant profile in Job Finder." };
    await type(byId("guestFirstName"), account.firstName);
    await type(byId("guestLastName"), account.lastName);
    await type(guestForm(), account.email);
    const phone = byId("login_view_phone");
    const digits = String(account.phone || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    // Optional; a U.S. number only (the box's country is the United States, "+1" already in it).
    if (phone && digits.length === 10 && String(phone.value || "").replace(/\D/g, "").length <= 1) await type(phone, `+1${digits}`);
    await sleep(300);
    const go = byId("recruitment_login_recaptcha") || buttonIn(document, /^continue$/i);
    if (!go) return { ok: false, error: "Filled in your details on ADP, but found no Continue button: click it yourself, then Scrape questions again." };
    await click(go);
    const r = await until(() => (emailChoice() || phoneChoice() || codeBox() ? "next" : challenge() ? "captcha" : errors().length ? "error" : ""), 20000);
    if (r === "captcha") return { ok: false, error: "ADP shows a reCAPTCHA puzzle: solve it on the page, then Scrape questions again." };
    if (r === "error") return { ok: false, error: `ADP didn't take your details: ${errors().join("; ")}` };
    if (!r) return { ok: false, error: "Clicked Continue, but ADP didn't offer to send a verification code: check the page, then Scrape questions again." };
    return { ok: true, again: true, did: "filled in your name, email and phone for ADP" };
  }

  // The job page: Apply.
  const apply = applyButton();
  if (apply) {
    await click(apply);
    await until(() => privacyDialog() || guestForm() || codeBox() || emailChoice() || stepReady() || /\/postLogin\.html/i.test(location.pathname), 15000);
    return { ok: true, again: true, opened: true, did: "clicked Apply" };
  }
  return { ok: false, error: "No Apply button on this tab. Open the ADP job page (wait for it to load), then Scrape questions again." };
}

/**
 * ADP Workforce Now's application, a wizard of several steps (runs in the page; the site's
 * `steps`): Personal Information, Resume, Questions, Voluntary Self-ID, Review Your Application,
 * Self-Attest & Submit, each with Next (#ja_sv_cw_next_footer_btn) at the bottom. The last one has
 * "Yes, I agree to sign electronically." and Submit (#submitApplication): that step is `review`.
 *   "state"   { ok, step, index, total, review, empty, next, sections: {}, errors }
 *   "next"    clicks Next: { ok, clicked, step, index, total, review, empty } once the next step
 *             shows. `empty`: a step with nothing to fill and no Submit (Review Your Application:
 *             only Next), which the panel goes past with Next.
 *   "submit"  on the last step: ticks the e-signature box when it isn't, types `opts.name` (your
 *             profile's full name) in the "Please type your full name." box that ticking it shows,
 *             checks no other required checkbox is left unticked, clicks Submit and waits for ADP's
 *             confirmation: { ok, clicked, already? }.
 * Self-contained.
 */
export async function adpStep(root, action = "state", _want = null, opts = null) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const H = globalThis.__jfHuman;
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
        [...document.querySelectorAll('.mdf-custom-wizard-steps [role="alert"], .vdl-validation-error, .mdf-validated-field-error, .error-message, .mdf-snackbar [role="alert"]')]
          .filter(visible)
          .map((el) => line(el.innerText))
          .filter((t) => t && t.length < 300)
      ),
    ].slice(0, 4);
  // The header's steps (one header for wide screens, one for narrow: the visible one).
  const progress = () => {
    const items = [...document.querySelectorAll(".mdf-segmented-wizard-header-item")].filter(visible);
    const i = items.findIndex((el) => el.classList.contains("mdf-segmented-wizard-header-current-item") || el.getAttribute("aria-current") === "true");
    return { step: i >= 0 ? line(items[i].innerText) : "", index: i >= 0 ? i + 1 : 0, total: items.length };
  };
  const footer = (id, re) =>
    [document.getElementById(id), ...document.querySelectorAll(".mdf-custom-wizard-footer button")].find((b) => b && visible(b) && (!re || re.test(line(b.innerText)))) || null;
  const nextButton = () => footer("ja_sv_cw_next_footer_btn", /^next\b/i);
  const submitButton = () => footer("submitApplication", /^submit\b/i);
  // A step with no field to fill (Review Your Application: what was entered, with Edit links).
  const FIELDS = 'input:not([type="hidden"]), select, textarea, [role="combobox"], sdf-radio-button, sdf-checkbox';
  const stepEmpty = () => {
    const w = [...document.querySelectorAll(".mdf-custom-wizard-steps")].find(visible);
    return !!w && !submitButton() && ![...w.querySelectorAll(FIELDS)].some((f) => visible(f) || visible(f.parentElement));
  };
  const state = () => {
    const p = progress();
    const nb = nextButton();
    const sb = submitButton();
    return { ok: !!p.step, ...p, review: !!sb, empty: stepEmpty(), next: nb ? line(nb.innerText) : sb ? line(sb.innerText) : "", sections: {}, errors: errors() };
  };
  // A field typed into keeps its value once it loses focus: leave it before a footer button.
  const leaveField = () => {
    const a = document.activeElement;
    if (a && a !== document.body && typeof a.blur === "function") {
      a.dispatchEvent(new Event("change", { bubbles: true }));
      a.blur();
    }
  };

  if (action === "state") return state();

  if (action === "submit") {
    const SENT = /thank you for (applying|your (application|interest))|application (has been|was) (successfully )?(submitted|received)|successfully submitted|you have successfully applied|you('|’)ve applied|you have already applied|we('ve| have)? received your application/i;
    const sent = () => SENT.test(String(document.body?.innerText || "")) && !submitButton();
    if (sent()) return { ok: true, clicked: "", already: true };
    const b = submitButton();
    if (!b) return { ok: false, error: `Not on Self-Attest & Submit yet (on ${progress().step || "no step"}): fill the steps first.` };
    // "Yes, I agree to sign electronically."
    // Its own label (or aria-label) first; the text around it only when short (a big container's
    // text would match another checkbox, e.g. a marketing opt-in) and about signing.
    const agree = [...document.querySelectorAll('.mdf-custom-wizard-steps input[type="checkbox"]')].find((x) => {
      const own = line(x.labels?.[0]?.innerText || x.getAttribute("aria-label") || "");
      if (own) return /sign electronically|self[- ]?attest|i agree|i certify/i.test(own);
      const near = line(x.closest("label, div")?.innerText || "");
      return near.length < 300 && /sign electronically|self[- ]?attest/i.test(near);
    });
    if (agree && !agree.checked) {
      await click(agree.labels?.[0] || agree);
      await sleep(300);
      if (!agree.checked) return { ok: false, error: "Couldn't tick “Yes, I agree to sign electronically.”: tick it, then click Submit yourself." };
    }
    // Ticking it shows "Please type your full name." (the e-signature): your profile's name.
    const SIGN = /full name|type your name|your signature|e-?signature|sign(ed)? name/i;
    const signBox = () =>
      [...document.querySelectorAll('.mdf-custom-wizard-steps input:not([type]), .mdf-custom-wizard-steps input[type="text"]')].find((x) => {
        if (!visible(x) || x.disabled || x.readOnly) return false;
        const own = line([x.labels?.[0]?.innerText, x.getAttribute("aria-label"), x.placeholder].filter(Boolean).join(" "));
        if (own) return SIGN.test(own);
        const near = line(x.closest("label, div")?.parentElement?.innerText || "");
        return near.length < 300 && SIGN.test(near);
      }) || null;
    let box = null;
    for (let t = 0; t < 3000 && !(box = signBox()); t += 250) await sleep(250);
    if (box && !line(box.value)) {
      const name = line(opts?.name);
      if (!name) return { ok: false, error: "ADP asks you to type your full name to sign: add your first and last name to your profile, or type it, then click Submit yourself." };
      box.scrollIntoView({ block: "center" });
      await sleep(150);
      if (H) await H.type(box, name);
      else {
        box.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, name);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        box.dispatchEvent(new Event("change", { bubbles: true }));
        box.blur();
        box.dispatchEvent(new Event("blur", { bubbles: true }));
      }
      await sleep(300);
      if (line(box.value) !== name) return { ok: false, error: `Couldn't type your name (${name}) in “Please type your full name.”: type it, then click Submit yourself.` };
    }
    // Any other required checkbox on this step (a company may add its own attestation): yours to
    // read and tick, never ticked here.
    const unticked = [...document.querySelectorAll('.mdf-custom-wizard-steps input[type="checkbox"]')]
      .filter((x) => x !== agree && !x.checked && (x.required || x.getAttribute("aria-required") === "true"))
      .map((x) => line(x.labels?.[0]?.innerText || x.getAttribute("aria-label") || x.closest("label, div")?.innerText || "a checkbox").slice(0, 120));
    if (unticked.length) return { ok: false, error: `Required on Self-Attest & Submit, not ticked: ${unticked.join("; ")}. Read it, tick it, then click Submit yourself.` };
    if (b.disabled || b.getAttribute("aria-disabled") === "true") return { ok: false, error: "Submit is disabled on Self-Attest & Submit." };
    leaveField();
    const label = line(b.innerText) || "Submit";
    await click(b);
    for (let t = 0; t < 40000; t += 250) {
      await sleep(250);
      if (sent()) return { ok: true, clicked: label };
      if (t >= 4000 && errors().length && submitButton()) break;
    }
    const errs = errors();
    return { ok: false, clicked: label, error: errs.length ? `ADP did not submit: ${errs.join("; ")}.` : "ADP didn't show its confirmation in time: check the page." };
  }

  if (action === "next") {
    const before = progress();
    if (submitButton()) return { ok: false, error: "This is the Self-Attest & Submit step: check it, then click Submit there." };
    let b = nextButton();
    if (!b) return { ok: false, error: `No Next button on ${before.step || "this step"}.` };
    leaveField();
    await sleep(300);
    const off = () => {
      const x = nextButton();
      return !x || x.disabled || x.getAttribute("aria-disabled") === "true";
    };
    // Resume: ADP sends the attached file to its server, and Next stays disabled until it is
    // there (Fill attaches it a moment before this click): wait for that.
    const resumeStep = /resume/i.test(before.step);
    const waitEnabled = async (ms) => {
      for (let t = 0; t < ms && off(); t += 250) await sleep(250);
      return !off();
    };
    if (off() && !(await waitEnabled(resumeStep ? 20000 : 3000)) && resumeStep) {
      // Still disabled: its uploader may not take a file set on its input (no upload started).
      // Drop the same file on its drop zone, as a drag and drop would.
      const input = [...document.querySelectorAll('.mdf-custom-wizard-steps input[type="file"]')].find((x) => x.files?.length);
      if (input) {
        let zone = input.parentElement;
        while (zone && zone !== document.body && !/drag and drop|drop files?/i.test(line(zone.innerText))) zone = zone.parentElement;
        if (zone && zone !== document.body) {
          const dt = new DataTransfer();
          for (const f of input.files) dt.items.add(f);
          for (const type of ["dragenter", "dragover", "drop"]) zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
          await waitEnabled(20000);
        }
      }
    }
    if (off()) {
      return { ok: false, error: `Next is disabled on ${before.step || "this step"}${resumeStep ? " (attach your resume first)" : ""}.` };
    }
    b = nextButton() || b; // ADP may draw its footer again once the upload is in
    const label = line(b.innerText) || "Next";
    let clicks = 1;
    await click(b);
    for (let t = 0; t < 25000; t += 250) {
      await sleep(250);
      const now = progress();
      if (now.step && (now.step !== before.step || now.index !== before.index)) {
        await sleep(800); // its fields render
        // Empty only when it stays so (a slow step draws its fields a moment later).
        let empty = stepEmpty();
        for (let w = 0; empty && w < 3000; w += 250) {
          await sleep(250);
          empty = stepEmpty();
        }
        const at = progress();
        return { ok: true, clicked: label, step: at.step || now.step, index: at.index || now.index, total: at.total || now.total, review: !!submitButton(), empty };
      }
      if (t >= 3000 && errors().length) break;
      // A click while a field was still saving its value does nothing: once more, late enough that
      // a slow save isn't taken for that (a second click on the next step would skip it), and only
      // when the step is still the same right now.
      const again = nextButton();
      if (t >= 6000 && clicks === 1 && again && !again.disabled && again.getAttribute("aria-disabled") !== "true") {
        const still = progress();
        if (still.step !== before.step || still.index !== before.index) continue;
        clicks++;
        await click(again);
      }
    }
    const errs = errors();
    return {
      ok: false,
      clicked: label,
      error: errs.length ? `ADP stayed on ${before.step || "this step"} after ${label}: ${errs.join("; ")}` : `Clicked ${label}, but ADP stayed on ${before.step || "this step"}. Check the step on the page.`,
    };
  }
  return { ok: false, error: `Unknown action ${action}.` };
}
