// SmartRecruiters: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { UUID } from "./keys.js";

// ---- SmartRecruiters: one job, two ids ----
// The job page is jobs.smartrecruiters.com/<company>/<posting id>-<title>; its application
// (…/oneclick-ui/company/<company>/publication/<uuid>) names the job by another id. Grab job and
// Scrape questions read both (readSmartRecruitersJob's extra), and the panel keeps which UUID is
// which posting (localStorage, the newest 500), so the form's tab counts as the job page's job.
const SR_IDS_KEY = "jf.smartrecruiters.publications";
const SR_JOB_RE = /^https?:\/\/jobs\.smartrecruiters\.com\/(?!oneclick-ui\/)[^/?#]+\/(\d{6,})(?=[-/?#]|$)/i;
const SR_FORM_RE = new RegExp(`^https?://jobs\\.smartrecruiters\\.com/oneclick-ui/company/[^/?#]+/publication/(${UUID})(?=[/?#]|$)`, "i");
const srIds = (() => {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(SR_IDS_KEY) || "{}") || {};
  } catch {
    return {};
  }
})();
/** smartrecruiters/<posting id> for the job page and (once known) its application. */
function smartRecruitersKey(url) {
  const job = String(url || "").match(SR_JOB_RE);
  if (job) return `smartrecruiters/${job[1]}`;
  const pub = String(url || "").match(SR_FORM_RE);
  if (!pub) return "";
  const uuid = pub[1].toLowerCase();
  return srIds[uuid] ? `smartrecruiters/${srIds[uuid]}` : `smartrecruiters/publication/${uuid}`;
}
/**
 * Remember the publication UUID of a posting (readSmartRecruitersJob's extra). The job page's link
 * decides: a company can post one job several times (ServiceNow: job page 744000160983550, while its
 * application says 744000160984939), all opening the same application. Read on the application
 * itself, the posting it names is kept only when its job page's link isn't known yet.
 */
function learnSmartRecruiters(r) {
  const uuid = String(r?.extra?.publicationId || "").toLowerCase();
  const id = String(r?.extra?.postingId || "");
  if (!new RegExp(`^${UUID}$`).test(uuid) || !/^\d{6,}$/.test(id) || srIds[uuid] === id) return;
  if (srIds[uuid] && !r.extra.fromJobPage) return;
  delete srIds[uuid];
  srIds[uuid] = id;
  const keys = Object.keys(srIds);
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete srIds[k];
  try {
    globalThis.localStorage?.setItem(SR_IDS_KEY, JSON.stringify(srIds));
  } catch {
    // kept for this session only
  }
}

export default {
  id: "smartrecruiters",
  name: "SmartRecruiters",
  home: "https://jobs.smartrecruiters.com/",
  // jobs.smartrecruiters.com/<company>/<posting id>-<title> (job page) and its application,
  // …/oneclick-ui/company/<company>/publication/<uuid> (and …/screening, its Preliminary questions).
  match: (url) => SR_JOB_RE.test(url || "") || SR_FORM_RE.test(url || ""),
  jobKey: smartRecruitersKey,
  learn: learnSmartRecruiters,
  jobHint:
    "Open a SmartRecruiters job page, e.g. https://jobs.smartrecruiters.com/JobsForHumanity/744000164065984-us-virtual-customer-service-associate-healthcare- (or its application).",
  formHint:
    "Scrape questions clicks I'm interested on the job page and reads the application's questions from SmartRecruiters' own data. Fill attaches your resume to Easy Apply (it fills in your details from it), puts your answers in, clicks Next and answers the Preliminary questions.",
  readJob: readSmartRecruitersJob,
  questions: "page",
  // Scrape opens the application (I'm interested) and reads it there.
  openForm: openSmartRecruitersApply,
  // The first page's "Message to the Hiring Team" box: written by AI after the questions, typed by Fill.
  write: [
    {
      id: "message",
      label: "Message to the Hiring Team",
      rows: 10,
      maxChars: 1500,
      instructions:
        "The \"Message to the Hiring Team\" box of a SmartRecruiters application (its prompt: \"Let the company know about your interest working there\"). The recruiter reads it next to the resume." +
        " Start with \"Hello <Company> team,\" (the company from the job details; when the job is posted by a recruiting agency for a client named in the description, greet the agency and name the client's role)." +
        " First: why this role and company interest the candidate, tied to something specific in the job description." +
        " Then 2-3 short, concrete matches from the resume for what the role needs most: skills, things done, measurable results." +
        " Mention location, availability or work authorization only when the job asks for it and the profile has it." +
        " End with one line saying the candidate would welcome a conversation. Sign off with the candidate's full name." +
        " 90-160 words, 2-3 short paragraphs. Warm, plain and professional; no clichés, no repeating the resume line by line.",
    },
  ],
  fill: fillSmartRecruitersApply,
  // The resume's jobs (their dates), for the Experience entries Easy Apply leaves open.
  history: true,
  // Its Submit button is inside a web component's shadow root: clicked by the site's own submit.
  submitForm: submitSmartRecruiters,
  mainFrame: true,
  applyHint:
    "Check the Preliminary questions (and the first page: Back; Experience and Education come from your resume), then click Submit there.",
};

// ======================= SmartRecruiters =======================

/**
 * SmartRecruiters job page (jobs.smartrecruiters.com/<company>/<posting id>-<title>) or its
 * application (jobs.smartrecruiters.com/oneclick-ui/company/<company>/publication/<uuid>, and its
 * /screening page), runs in the page. The application is an Angular app whose server puts its whole
 * setup in the page as `window.__OC_CONTEXT__`: the job, which standard fields it requires
 * (location, phone, experience…), the company's screening questions ("Preliminary questions", with
 * their options) and the privacy consent. On the job page that context is read from the "I'm
 * interested" page (fetched, same site); on the application, the description from the job page.
 * Standard fields are keyed by their form control (firstName, email, location…), screening
 * questions as sr.<question id> (sr.<question id>.<field> for a question of several fields), the
 * consent boxes as consent.<n>. extra: { postingId, publicationId }: the two ids of one job (see the
 * site's `learn`).
 */
export async function readSmartRecruitersJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = (s) => clean(s).replace(/\s+/g, " ");
  /** HTML (a string or an element) -> plain text with headings, paragraphs and "• " list items. */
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

  const htmlToText = (html) => {
    const root = typeof html === "string" || html == null ? new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html").body : html;
    const out = [];
    const walk = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          if (!inkHidden(n.parentElement)) out.push(n.nodeValue.replace(/\s+/g, " "));
          continue;
        }
        if (n.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName) || hiddenEl(n)) continue;
        const tag = n.tagName;
        if (tag === "BR") out.push("\n");
        else if (tag === "LI") {
          out.push("\n• ");
          walk(n);
          out.push("\n");
        } else if (/^(P|DIV|H[1-6]|UL|OL|BLOCKQUOTE|PRE|TABLE|TR|SECTION)$/.test(tag)) {
          out.push("\n\n");
          walk(n);
          out.push("\n\n");
        } else walk(n);
      }
    };
    walk(root);
    return clean(out.join("").replace(/•\s*\n+\s*/g, "• "));
  };
  /** The JSON object written after `marker` in a script ("window.__OC_CONTEXT__ = {…}"). */
  const jsonAfter = (text, marker) => {
    const s = String(text || "");
    const at = s.indexOf(marker);
    const start = at < 0 ? -1 : s.indexOf("{", at + marker.length);
    if (start < 0) return null;
    let depth = 0;
    let str = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (str) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') str = false;
      } else if (c === '"') str = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
    return null;
  };
  const MARKER = "window.__OC_CONTEXT__ =";
  const PUB_RE = /\/oneclick-ui\/company\/([^/?#]+)\/publication\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
  const errors = [];

  let slug = "";
  let postingId = "";
  let publicationId = "";
  let ctx = null;
  let jobDoc = null;
  let jobUrl = "";
  const onForm = PUB_RE.test(location.pathname);
  if (onForm) {
    const m = location.pathname.match(PUB_RE);
    slug = decodeURIComponent(m[1]);
    publicationId = m[2].toLowerCase();
    ctx = window.__OC_CONTEXT__ && typeof window.__OC_CONTEXT__ === "object" ? window.__OC_CONTEXT__ : null;
    if (!ctx) for (const sc of document.scripts) if ((ctx = jsonAfter(sc.textContent, MARKER))) break;
  } else {
    const m = location.pathname.match(/^\/([^/]+)\/(\d{6,})/);
    slug = m ? decodeURIComponent(m[1]) : "";
    postingId = m ? m[2] : "";
    jobDoc = document;
    jobUrl = location.href.split(/[?#]/)[0];
  }

  // The application's setup: on the job page, from its "I'm interested" page.
  const applyUrl = onForm
    ? location.href
    : document.querySelector('a#st-apply[href*="/oneclick-ui/"], a.js-oneclick[href*="/oneclick-ui/"], a[href*="/oneclick-ui/company/"]')?.href || "";
  if (!onForm && applyUrl) {
    const m = applyUrl.match(PUB_RE);
    if (m) publicationId = m[2].toLowerCase();
    try {
      const res = await fetch(applyUrl, { credentials: "include" });
      ctx = jsonAfter(await res.text(), MARKER);
      if (!ctx) errors.push(`no application data on its form page (HTTP ${res.status})`);
    } catch (e) {
      errors.push(`form page: ${e?.message || e}`);
    }
  }
  if (!ctx && slug && publicationId) {
    // The request the application makes for the same setup.
    try {
      const res = await fetch(`/oneclick-ui/api/company/${encodeURIComponent(slug)}/publication/${publicationId}/config`, { credentials: "include", headers: { accept: "application/json" } });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (data && typeof data === "object" && (data.screeningConfiguration || data.features)) ctx = data;
    } catch {
      // not there
    }
  }
  postingId ||= String(ctx?.publicationExternalId || "");
  publicationId ||= String(ctx?.publicationUuid || ctx?.publicationId || "").toLowerCase();

  // On the application: the job page, for the description.
  if (!jobDoc && slug && postingId) {
    try {
      const res = await fetch(`${location.origin}/${encodeURIComponent(slug)}/${postingId}`, { credentials: "include" });
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      if (doc.querySelector('[itemprop="title"], .job-sections, #st-jobDescription')) {
        jobDoc = doc;
        jobUrl = doc.querySelector('meta[property="og:url"]')?.getAttribute("content") || "";
      }
    } catch (e) {
      errors.push(`job page: ${e?.message || e}`);
    }
  }
  jobUrl ||= slug && postingId ? `${location.origin}/${encodeURIComponent(slug)}/${postingId}` : location.href.split(/[?#]/)[0];

  // ---- the job ----
  const meta = (doc, sel) => line(doc?.querySelector(sel)?.getAttribute("content") || "");
  let jobTitle = line(jobDoc?.querySelector('[itemprop="title"]')?.textContent) || meta(jobDoc, 'meta[property="og:title"]') || line(ctx?.job?.title);
  const company =
    meta(jobDoc, '[itemprop="hiringOrganization"] meta[itemprop="name"]') ||
    meta(jobDoc, 'meta[property="og:site_name"]') ||
    line(ctx?.company?.name) ||
    line(String(jobDoc?.querySelector(".header-logo img")?.alt || "").replace(/\s*logo$/i, "")) ||
    slug;
  const sections = jobDoc
    ? [...jobDoc.querySelectorAll(".job-sections section.job-section, #st-companyDescription, #st-jobDescription, #st-qualifications, #st-additionalInformation")]
        .filter((s, i, all) => all.indexOf(s) === i && s.querySelector(".wysiwyg"))
        .map((s) => [line(s.querySelector("h2, h3, .title")?.textContent), htmlToText(s.querySelector(".wysiwyg"))].filter(Boolean).join("\n"))
        .filter(Boolean)
    : [];
  let jobDesc = sections.join("\n\n");
  let source = jobDesc ? "SmartRecruiters job page" : "";
  if (!jobDesc && slug && postingId) {
    // SmartRecruiters' public postings API.
    try {
      const res = await fetch(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings/${postingId}`, { headers: { accept: "application/json" } });
      const post = res.ok ? await res.json().catch(() => null) : null;
      const sec = post?.jobAd?.sections || {};
      jobDesc = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"]
        .map((k) => sec[k] && [line(sec[k].title), htmlToText(sec[k].text)].filter(Boolean).join("\n"))
        .filter(Boolean)
        .join("\n\n");
      if (jobDesc) source = "SmartRecruiters job data";
      jobTitle ||= line(post?.name);
    } catch (e) {
      errors.push(`postings API: ${e?.message || e}`);
    }
  }
  if (!jobDesc && !onForm) {
    const selection = String(window.getSelection() || "").trim();
    jobDesc = clean(selection || shownText(document.querySelector("main")) || shownText(document.body) || "").slice(0, 30000);
    source = selection ? "your selection" : "page text";
  }

  // ---- the application's questions ----
  const F = ctx?.features || {};
  const form = [];
  const add = (q) => form.push({ type: "", required: false, options: [], multiple: false, style: "", description: "", ...q });
  if (ctx) {
    add({ id: "firstName", label: "First name", kind: "text", required: true });
    add({ id: "lastName", label: "Last name", kind: "text", required: true });
    // "Confirm your email" gets the same answer (Fill).
    add({ id: "email", label: "Email", kind: "text", type: "email", required: true });
    // Location: a place search, or (after Easy Apply reads the resume) its Country/Region dropdown and
    // City box, both required then, whatever the job's locationRequired says. Asked as "Country" (a
    // "Country/Region" label reads as a state) and "City".
    // Depending on the country, the manual block asks for a City or a Postal code (NBCUniversal: Country/Region
    // and Postal code, no City): both are asked, Fill uses the one the page shows.
    add({ id: "country", label: "Country", kind: "text", required: true, description: "Country/Region on the page" });
    add({ id: "city", label: "City", kind: "text", required: true });
    add({ id: "zip", label: "Postal code", kind: "text", required: true, description: "Your ZIP / postal code (some applications ask for it next to Country/Region instead of City)" });
    add({ id: "phone", label: "Phone number", kind: "text", type: "tel", required: !!F.phoneNumberRequired });
    if (!F.disableOnTheWebApplyFormSection) {
      add({ id: "linkedIn", label: "LinkedIn", kind: "text" });
      add({ id: "website", label: "Website", kind: "text" });
    }
  }
  const skipped = [];
  const INFO = /^(info|information|label|paragraph|header|text_block)$/i;
  // Labels are Markdown-ish: "Are you a protected veteran? [(definitions)](https://…)". The link is
  // the page's "(definitions)" link, not part of the question.
  const plain = (s) =>
    line(htmlToText(String(s || "").replace(/\s*\[\(?definitions?\)?\]\([^)]*\)/gi, "").replace(/\[([^\]]*)\]\((https?:)?[^)\s]*\)/g, "$1")))
      .replace(/\*\*|__/g, "")
      .replace(/\s*\*$/, "");
  const all = Array.isArray(ctx?.screeningConfiguration?.questions) ? ctx.screeningConfiguration.questions : [];
  // Questions shown only for some answers of another one ("If yes, please provide details."): not
  // required while hidden, so they don't hold Fill or Submit.
  const shownWhen = new Map();
  for (const c of Array.isArray(ctx?.screeningConfiguration?.conditionalConfigurations) ? ctx.screeningConfiguration.conditionalConfigurations : []) {
    const parent = all.find((p) => p.id === c.questionId);
    const pf = (parent?.questionsFields || []).find((f) => f.name === c.fieldName) || parent?.questionsFields?.[0];
    const pv = Array.isArray(pf?.questionsFieldValues) ? pf.questionsFieldValues : [];
    const answers = (c.fieldValues || []).map((v) => line(pv.find((x) => x.fieldValue === v || x.id === v)?.label)).filter(Boolean);
    for (const id of c.conditionalQuestionIds || []) shownWhen.set(id, `Asked only when "${plain(parent?.label).slice(0, 120)}" is ${answers.map((a) => `"${a}"`).join(" or ") || "answered a certain way"}`);
  }
  for (const q of all) {
    const qLabel = plain(q.label) || line(q.name) || q.id;
    const fields = (Array.isArray(q.questionsFields) ? q.questionsFields : []).filter((f) => !INFO.test(f.type || ""));
    if (!fields.length) {
      if (!INFO.test(q.type || "")) skipped.push(qLabel);
      continue;
    }
    const when = shownWhen.get(q.id) || "";
    // The EEO block (type "eeo", "Gender, Race and Ethnicity"): each field is its own question
    // ("Gender", "Race/Ethnicity"), answered from your profile.
    const eeo = /^eeo$/i.test(q.type || "") || (q.diversity && fields.length > 1);
    fields.forEach((f, i) => {
      const id = fields.length > 1 ? `sr.${q.id}.${f.name || f.id || i}` : `sr.${q.id}`;
      const own = plain(f.label);
      const label = fields.length > 1 && own && !/^value$/i.test(own) ? (eeo ? own : `${qLabel}: ${own}`) : qLabel;
      const raw = Array.isArray(f.questionsFieldValues) ? f.questionsFieldValues : Array.isArray(f.values) ? f.values : [];
      const values = raw.map((v) => line(v.label)).filter(Boolean);
      const required = !!q.required && f.required !== false && !when;
      const note = [eeo ? qLabel : "", when].filter(Boolean).join(". ");
      const t = String(f.type || q.type || "").toLowerCase();
      if (/file|upload|attachment/.test(t)) skipped.push(label);
      else if (values.length) {
        const multiple = !!f.multipleChoice || (/checkbox|multi/.test(t) && values.length > 1);
        add({ id, label, kind: multiple ? "multi" : "select", options: values, multiple, required, description: [multiple ? "Choose one or more" : "", note].filter(Boolean).join(". ") });
      } else if (/checkbox|boolean/.test(t)) add({ id, label, kind: "select", options: ["Yes", "No"], required, description: ["A checkbox: ticked for Yes", note].filter(Boolean).join(". ") });
      else if (/textarea|multiline|long/.test(t)) add({ id, label, kind: "textarea", required, description: note });
      else add({ id, label, kind: "text", type: /email/.test(t) ? "email" : /phone/.test(t) ? "tel" : "", required, description: note });
    });
  }
  // The privacy consent boxes (on the last page, above Submit): Yes-only, ticked by Fill.
  const consents = Array.isArray(ctx?.consent?.consentScopeConfigs) ? ctx.consent.consentScopeConfigs : [];
  // checkboxRequired: false still shows a required box on the page (Casebook PBC, Privia Health:
  // Submit then says "Value is required"): asked too; Fill ticks the box it finds by its label.
  consents.forEach((c, i) => {
    add({ id: `consent.${i}`, label: line(htmlToText(c.label)) || "Privacy notice consent", kind: "select", options: ["Yes"], required: c.required !== false, description: "A consent checkbox: ticked for Yes" });
  });
  // A company without a privacy notice: one required box acknowledging SmartRecruiters' notice instead
  // (oc-no-policy-decision, id "noPolicy").
  if (!consents.length && ctx?.consent?.noPolicyDescription) {
    add({ id: "consent.0", label: line(htmlToText(ctx.consent.noPolicyDescription)).slice(0, 300), kind: "select", options: ["Yes"], required: true, description: "A consent checkbox: ticked for Yes" });
  }

  // ---- details ----
  const locEl = jobDoc?.querySelector("spl-job-location");
  const place = line(locEl?.getAttribute("formattedaddress")) || line(ctx?.job?.location);
  const workplace = line(locEl?.getAttribute("workplacetype") || (ctx?.job?.locationRemote ? "remote" : ""));
  const employment = line(jobDoc?.querySelector('[itemprop="employmentType"]')?.textContent);
  const others = jobDoc ? [...jobDoc.querySelectorAll(".job-details > li")].map((li) => line(li.textContent)).filter((t) => t && t !== place && t !== employment) : [];
  const questions = form.filter((q) => /^sr\./.test(q.id)).map((q) => `${q.label}${q.required ? " (required)" : ""}`);
  const details = [
    ["Company", company],
    ["Job location", place],
    ["Workplace", workplace ? workplace[0].toUpperCase() + workplace.slice(1) : ""],
    ["Employment", employment],
    ["Details", others.join(" | ")],
    ["Posted", meta(jobDoc, 'meta[itemprop="datePosted"]').slice(0, 10)],
    ["Reference", line(ctx?.job?.refNumber)],
    ["Application questions", questions.join(" | ")],
  ]
    .filter(([, v]) => v != null && String(v).trim())
    .map(([k, v]) => `${k}: ${line(v)}`)
    .join("\n");

  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : `Cannot find the job on this page${errors.length ? ` (${errors.join("; ")})` : ""}.`,
    url: jobUrl,
    jobTitle,
    company,
    jobDesc,
    details,
    form,
    // The resume goes into Easy Apply, which also fills in the contact, experience and education fields.
    resumeUpload: ctx ? { required: F.resumeRequired !== false } : null,
    // fromJobPage: postingId is the job page's own (its address), publicationId its link's.
    extra: { source, skipped, postingId, publicationId, applyUrl, fromJobPage: !onForm, formError: ctx ? "" : errors.join("; ") || "no application data found" },
  };
}

/**
 * Scrape questions' opener (runs in the page): on the job page it clicks "I'm interested" (the
 * application opens on the tab; lib/flow.js calls this again there), so the questions are read from
 * the application's own data. On the application it waits (up to 30 s) for the form to show: a
 * bot check (SmartRecruiters uses DataDome) or a slow load keeps it from showing.
 */
export async function openSmartRecruitersApply() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!/\/oneclick-ui\/company\/[^/?#]+\/publication\/[0-9a-f-]{36}/i.test(location.pathname)) {
    const a = document.querySelector('a#st-apply[href*="/oneclick-ui/"], a.js-oneclick[href*="/oneclick-ui/"], a[href*="/oneclick-ui/company/"]');
    if (!a?.href) return { ok: false, error: "No “I'm interested” button on this page: open the SmartRecruiters job page (or its application), then Scrape questions again." };
    // A moment later, so this answer reaches the panel before the page unloads.
    setTimeout(() => location.assign(a.href), 50);
    return { ok: true, opened: true, navigated: a.href, openedText: "opened the application (I'm interested)" };
  }
  const has = (r) => !!r.querySelector("oc-oneclick-form, oc-screening-questions") || [...r.querySelectorAll("*")].some((el) => el.shadowRoot && has(el.shadowRoot));
  for (let t = 0; t < 30000; t += 300) {
    if (window.__OC_CONTEXT__ && has(document)) return { ok: true, opened: false };
    await sleep(300);
  }
  if (window.__OC_CONTEXT__) return { ok: true, opened: false };
  return { ok: false, error: "The SmartRecruiters application didn't show on the tab (a check to pass, or still loading): finish it on the page, then Scrape questions again." };
}

/**
 * Fill a SmartRecruiters application (runs in the page). On the job page it opens the application
 * ("I'm interested"); lib/flow.js runs it again there. The form is made of web components (spl-*)
 * whose inputs sit in shadow roots, so every lookup goes through them.
 *   First page: the resume goes into Easy Apply first (SmartRecruiters reads it and fills in name,
 *   email, location, phone, experience and education, and lists it under Resume); then the answers
 *   replace what it filled (Confirm your email gets the Email answer), the consent is ticked when it
 *   is on this page, and Next opens the Preliminary questions (when the job has them).
 *   Preliminary questions: dropdowns (opened, the matching option clicked; several for a
 *   multi-select), text boxes, checkboxes, then the consent. Never submits.
 *   form:  { answers: [{ id, label, kind, multiple, required, value }], resume: { name, type, base64 } | null }
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], skipped, opened, openedText, attached }.
 */
export async function fillSmartRecruitersApply(values, labels, form = {}) {
  const human = globalThis.__jfHuman;
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const low = (s) => clean(s).toLowerCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const PUB_RE = /\/oneclick-ui\/company\/[^/?#]+\/publication\/[0-9a-f-]{36}/i;

  // On the job page: open the application; lib/flow.js runs this again once it has loaded.
  if (!PUB_RE.test(location.pathname)) {
    const a = document.querySelector('a#st-apply[href*="/oneclick-ui/"], a.js-oneclick[href*="/oneclick-ui/"], a[href*="/oneclick-ui/company/"]');
    if (!a?.href) return { ok: false, error: "No “I'm interested” button on this page: open the SmartRecruiters job page (or its application), then Fill again." };
    setTimeout(() => location.assign(a.href), 50);
    return { ok: true, navigated: a.href, opened: true, openedText: "opened the application (I'm interested)" };
  }

  // ---- the page, through its shadow roots ----
  const deepAll = (sel, root = document) => {
    const out = [];
    const walk = (r) => {
      out.push(...r.querySelectorAll(sel));
      for (const el of r.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(root);
    return out;
  };
  /** Matches inside a component: its shadow root and its own children. */
  const deepIn = (host, sel) => (host ? [...(host.shadowRoot ? deepAll(sel, host.shadowRoot) : []), ...deepAll(sel, host)] : []);
  /** The first match on the page (shadow roots too), a visible one first. */
  const find = (sel) => {
    const light = [...document.querySelectorAll(sel)];
    const all = light.length ? light : deepAll(sel);
    return all.find(shown) || all[0] || null;
  };
  const waitFor = async (fn, ms, step = 250) => {
    for (let t = 0; t <= ms; t += step) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  };
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  const setNative = (el, v) => Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set.call(el, v);
  const click = async (el) => {
    if (human) return human.click(el);
    el.scrollIntoView({ block: "center", inline: "nearest" });
    el.click();
    await sleep(120);
  };
  const typeInto = async (el, v, { blur = true } = {}) => {
    if (human) return v === "" ? human.clear(el) : human.type(el, v, { blur });
    el.focus();
    setNative(el, v);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: v }));
    fire(el, "change");
    if (blur) {
      el.blur();
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    }
  };
  const flash = (el) => {
    if (!el?.style) return;
    const old = el.style.outline;
    el.style.outline = "2px solid #16a34a";
    setTimeout(() => (el.style.outline = old), 1500);
  };
  /** The text box of a component (spl-input, spl-textarea, an autocomplete's search box). */
  const fieldOf = (host) => deepIn(host, "input, textarea").find((i) => !/^(file|hidden|checkbox|radio)$/i.test(i.type || "")) || null;
  /** The real <button> of an oc-button / spl-button. */
  const buttonOf = (sel) => {
    const host = find(sel);
    return host ? deepIn(host, "button").find(shown) || host : null;
  };
  const busy = () => deepAll('[role="progressbar"], spl-spinner, spl-progress-bar, spl-loader').some(shown);
  /** A slot's text is what is assigned to it, not its own: error messages are slotted. */
  const textOf = (el) => {
    let t = "";
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) t += c.nodeValue;
        else if (c.nodeType === 1 && !/^(STYLE|SCRIPT|TEMPLATE)$/.test(c.tagName)) {
          if (c.tagName === "SLOT") {
            const assigned = c.assignedNodes({ flatten: true });
            if (assigned.length) for (const a of assigned) t += ` ${a.textContent} `;
            else walk(c);
          } else walk(c.shadowRoot || c);
        }
      }
    };
    walk(el);
    return clean(t);
  };
  const pageErrors = () =>
    [...new Set([...deepAll(".c-spl-form-field-error, [slot='error-msg'], [data-test='validation-summary'] li, [role='alert']")].filter(shown).map(textOf).filter((t) => t && t.length < 300))].slice(0, 6);

  // ---- dropdowns (spl-autocomplete, spl-multiselect-autocomplete, spl-select) ----
  const optionsOf = (host) => deepIn(host, '[role="option"]').filter((o) => shown(o) && o.getAttribute("aria-disabled") !== "true");
  /** An option's text: its spl-*-option's label, else the text it shows (its box holds only slots). */
  const optText = (o) => {
    let n = o;
    let text = textOf(o) || clean(o.getAttribute("aria-label"));
    for (let i = 0; i < 4 && n; i++) {
      const lab = n.getAttribute?.("label");
      if (lab) return clean(lab);
      const h = n.getRootNode?.().host;
      if (!h || /^SPL-(AUTOCOMPLETE|MULTISELECT-AUTOCOMPLETE|SELECT|DROPDOWN|PHONE-FIELD)$/.test(h.tagName)) break;
      n = h;
      text ||= textOf(n);
    }
    return text;
  };
  const selected = (o) => {
    for (let n = o, i = 0; n && i < 4; i++, n = n.getRootNode?.().host) {
      if (n.getAttribute?.("aria-selected") === "true" || n.hasAttribute?.("selected")) return true;
    }
    return false;
  };
  const best = (opts, want) => {
    const w = low(want);
    const t = opts.map((o) => [o, low(optText(o))]).filter(([, x]) => x);
    const hit =
      t.find(([, x]) => x === w) ||
      t.find(([, x]) => x.startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(x)) ||
      t.find(([, x]) => x.includes(w) || (x.length > 2 && w.includes(x)));
    return hit ? hit[0] : null;
  };
  const closeList = (el) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, composed: true, cancelable: true }));
  };
  /** Open the dropdown (typing `query` into its search box when given): its visible options. */
  const openList = async (host, query) => {
    const el = fieldOf(host) || deepIn(host, '[role="combobox"], button').find(shown);
    if (!el) return null;
    await click(el);
    if (query != null && el.tagName === "INPUT") await typeInto(el, query, { blur: false });
    let opts = [];
    await waitFor(() => (opts = optionsOf(host)).length > 0, query ? 8000 : 3000);
    return { el, opts };
  };
  /**
   * Choose `want` in the dropdown: first from its list as it opens (these lists show every option
   * on focus), else after typing it (the list then shows the matches). `fuzzy`: else the first
   * suggestion (place search). A multi-select's option already chosen is left as it is.
   */
  const pickOption = async (host, want, { fuzzy = false, query, multi = false } = {}) => {
    for (const q of query != null ? [query] : [null, want]) {
      const o = await openList(host, q);
      if (!o) return "field not found on the page";
      const opt = best(o.opts, want) || (fuzzy ? o.opts[0] : null);
      if (opt) {
        if (multi && selected(opt)) closeList(o.el);
        else {
          opt.scrollIntoView({ block: "nearest" });
          await click(opt);
        }
        await sleep(300);
        return null;
      }
      if (!o.opts.length && q != null && o.el.tagName === "INPUT" && !fuzzy) {
        // No option to see after typing it: the list's keys (first match, Enter); counted only when
        // the dropdown took a value.
        const before = host.getAttribute("value") || "";
        for (const k of ["ArrowDown", "Enter"]) {
          o.el.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, keyCode: k === "Enter" ? 13 : 40, which: k === "Enter" ? 13 : 40, bubbles: true, composed: true, cancelable: true }));
          await sleep(200);
        }
        await sleep(300);
        const after = host.getAttribute("value") || "";
        if (multi ? tagged(host, want) : (after && after !== before) || (host.value && typeof host.value === "object")) return null;
      }
      closeList(o.el);
      await sleep(200);
    }
    return `no option matches "${want}"`;
  };
  /** The values chosen in a multi-select (its tags). */
  const tagged = (host, w) => deepIn(host, "spl-tag, [class*='c-spl-tag'], [role='listitem'], [role='option'][aria-selected='true']").some((t) => low(t.getAttribute?.("label") || textOf(t)) === low(w));
  const pickMany = async (host, wants) => {
    const bad = [];
    for (const w of wants) {
      if (tagged(host, w)) continue;
      const r = await pickOption(host, w, { multi: true });
      if (r) bad.push(r);
    }
    const el = fieldOf(host);
    if (el) {
      closeList(el);
      if (human) await human.leave(el);
      else el.blur();
    }
    return bad.length ? bad.join("; ") : null;
  };

  // ---- radio and checkbox lists ----
  // An option is an <spl-radio label="Yes" role="radio"> / <spl-checkbox> (its own input sits in its
  // shadow root), or a plain input / [role] element.
  const CHOICE = 'spl-radio, spl-checkbox, [role="radio"], [role="checkbox"], input[type="radio"], input[type="checkbox"]';
  const choicesIn = (host) => {
    const all = [...new Set(deepIn(host, CHOICE))];
    // Not an option component's own inner input: the component is the option.
    return all.filter((el) => !all.includes(el.getRootNode?.().host));
  };
  /** Where to click an option: its own input when it has one, else itself. */
  const choiceTarget = (el) => (/^SPL-/.test(el.tagName) && deepIn(el, 'input[type="radio"], input[type="checkbox"]').find(shown)) || el;
  const choiceText = (inp) => {
    if (inp.getAttribute?.("label")) return clean(inp.getAttribute("label"));
    const lab = inp.labels?.[0] ? textOf(inp.labels[0]) : "";
    if (lab) return lab;
    if (/^SPL-/.test(inp.tagName)) {
      const own = textOf(inp);
      if (own) return own;
    }
    for (let n = inp, i = 0; n && i < 3; i++) {
      const h = n.getRootNode?.().host;
      if (!h) break;
      if (h.getAttribute("label")) return clean(h.getAttribute("label"));
      const t = textOf(h);
      if (t) return t;
      n = h;
    }
    return clean(inp.value || inp.getAttribute("aria-label"));
  };
  const isChecked = (inp) => {
    if (inp.checked || inp.getAttribute("aria-checked") === "true" || inp.hasAttribute?.("checked")) return true;
    const own = /^SPL-/.test(inp.tagName) ? deepIn(inp, 'input[type="radio"], input[type="checkbox"]')[0] : null;
    return !!own?.checked;
  };

  // ---- wait for the application to show ----
  const firstPage = () => find("oc-oneclick-form");
  const screening = () => find("oc-screening-questions");
  if (!(await waitFor(() => firstPage() || screening(), 30000))) {
    return { ok: false, error: "The SmartRecruiters application didn't load (no form on the page). Wait for it on the tab, then Fill again." };
  }
  await waitFor(() => !busy(), 10000);
  await sleep(400);

  const ctx = window.__OC_CONTEXT__ && typeof window.__OC_CONTEXT__ === "object" ? window.__OC_CONTEXT__ : {};
  const answers = (Array.isArray(form.answers) ? form.answers : []).filter((a) => String(a.value ?? "").trim());
  const ans = new Map(answers.map((a) => [a.id, { ...a, value: String(a.value).trim() }]));
  const report = { ok: true, filled: [], failed: [], skipped: [], removed: [], opened: false, openedText: "", attached: "" };
  // A required field that could not be filled keeps Fill from going on to the next page.
  let blocked = false;
  const result = (label, reason, required = true) => {
    if (!reason) return report.filled.push(label);
    report.failed.push(`${label}: ${reason}`);
    blocked ||= required;
  };

  /** The privacy consent boxes on the page shown (consent.<n> is the n-th). */
  const fillConsents = async () => {
    // data-test="consent-box" is on the spl-checkbox, or on its oc-checkbox wrapper (the "no privacy
    // policy" box, id noPolicy).
    const boxes = deepAll('[data-test="consent-box"]').map((el) => (el.tagName === "SPL-CHECKBOX" ? el : deepIn(el, "spl-checkbox")[0] || el));
    const list = [...new Set(boxes.length ? boxes : deepIn(find("oc-consent"), "spl-checkbox"))];
    const consentAnswers = answers.filter((x) => /^consent\.\d+$/.test(x.id));
    const used = new Set();
    for (const a of consentAnswers) {
      // The box with this label (a consent may show no box: then the n-th box is another one's), else the n-th.
      const want0 = low(a.label);
      const byLabel = want0 && list.find((b) => !used.has(b) && low(textOf(b)) === want0);
      const nth = list[Number(a.id.split(".")[1])];
      const box = byLabel || (nth && !used.has(nth) && !list.some((b) => b !== nth && low(textOf(b)) === want0) ? nth : null);
      if (!box) continue; // on the other page
      used.add(box);
      const input = deepIn(box, 'input[type="checkbox"]')[0];
      const want = /^(y|yes|true|1|checked|agree|i agree|i consent|accept)/i.test(a.value);
      if (!input) result(a.label, "checkbox not found");
      else {
        if (isChecked(input) !== want) await click(input);
        flash(box);
        result(a.label, null);
      }
    }
  };

  /**
   * Experience / Education entries Easy Apply read from the resume but left open in their edit form
   * (a required date missing; its reader also makes entries of the resume's section headings, e.g.
   * a company "Cloud & Automation" with no job title): while one is open, Next does nothing. A job
   * of the resume (same company or title) gets its dates from the resume (form.history) and is
   * saved; one that still can't be saved is cancelled (Easy Apply had only added it), and listed
   * under Removed. The resume itself is attached either way.
   */
  const settleOpenEntries = async () => {
    const H = form.history && typeof form.history === "object" ? form.history : {};
    const jobs = (Array.isArray(H.work) ? H.work : []).filter((w) => clean(w?.title) || clean(w?.company));
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const pad2 = (n) => String(n).padStart(2, "0");
    const openForms = () => deepAll("oc-experience-edit-form, oc-education-edit-form").filter((f) => shown(f) || deepIn(f, "*").some(shown));
    const valueIn = (box, test) => {
      const host = deepIn(box, `[data-test="${test}"]`)[0];
      return host ? clean(host.getAttribute("value") || fieldOf(host)?.value || "") : "";
    };
    const btnIn = (box, test) => {
      const host = deepIn(box, `[data-test="${test}"]`)[0];
      return host ? deepIn(host, "button").find(shown) || host : null;
    };
    // A month-year field (spl-date-field type="month-year"): typed in the first format it takes
    // (its wrapper loses ng-invalid, or the field shows a value).
    const setMonthYear = async (host, d) => {
      const input = host && fieldOf(host);
      if (!input || !d?.year) return false;
      const m = Number(d.month) || 1;
      const ok = () => !host.closest("oc-datepicker")?.classList.contains("ng-invalid") || !!clean(host.getAttribute("value"));
      for (const v of [`${pad2(m)}/${d.year}`, `${MONTHS[m - 1]} ${d.year}`, `${d.year}-${pad2(m)}`]) {
        await typeInto(input, v);
        await sleep(300);
        if (ok()) return true;
      }
      return false;
    };
    const gone = async (box) => !!(await waitFor(() => !box.isConnected || !openForms().includes(box), 3000));
    for (const box of openForms().slice(0, 8)) {
      if (!box.isConnected) continue;
      const exp = box.tagName === "OC-EXPERIENCE-EDIT-FORM";
      const kind = exp ? "Experience" : "Education";
      const title = exp ? valueIn(box, "job-title-autocomplete") : "";
      const company = exp ? valueIn(box, "company-autocomplete") : "";
      const name = [title, company].filter(Boolean).join(" at ") || "an entry with no title";
      let dated = false;
      if (exp && title) {
        const same = (a, b) => !!a && !!b && (low(a) === low(b) || low(a).includes(low(b)) || low(b).includes(low(a)));
        const w = jobs.find((x) => same(x.company, company) && (!title || !x.title || same(x.title, title))) || jobs.find((x) => same(x.company, company)) || jobs.find((x) => same(x.title, title));
        if (w?.from?.year) {
          const from = deepIn(box, '[data-test="experience-date-from"] spl-date-field, spl-date-field[id^="exp-from"]')[0];
          const to = deepIn(box, '[data-test="experience-date-to"] spl-date-field, spl-date-field[id^="exp-to"]')[0];
          dated = await setMonthYear(from, w.from);
          if (dated && w.current) {
            const cur = deepIn(box, '[data-test="experience-current"] input[type="checkbox"], [data-test="experience-current"] spl-checkbox')[0];
            if (cur && !isChecked(cur)) await click(choiceTarget(cur));
          } else if (dated && w.to?.year) dated = await setMonthYear(to, w.to);
        }
      }
      // Save (it stays open while something required is missing).
      const save = btnIn(box, exp ? "experience-save" : "education-save");
      if (save && (dated || (exp ? title && company : true))) {
        await click(save);
        if (await gone(box)) {
          report.filled.push(`${kind}: ${name}${dated ? " (dates from your resume)" : ""}`);
          continue;
        }
      }
      const cancel = btnIn(box, exp ? "experience-cancel" : "education-cancel");
      if (cancel) {
        await click(cancel);
        if (await gone(box)) {
          report.removed.push(`${kind}: ${name} (Easy Apply read it from the resume without ${title ? "its dates" : "a job title"})`);
          continue;
        }
      }
      result(kind, `${name} is open on the page with a required field missing: fill it and Save (or Cancel it), click Next, then Fill again`);
    }
  };

  // ======== First page: Easy Apply, personal information, experience, education, resume ========
  if (firstPage() && !screening()) {
    const resumeBox = find("oc-resume-upload");
    const resumeListed = () => !!resumeBox && deepIn(resumeBox, ".c-spl-file-list, [class*='file-list']").some((ul) => /\S\.[a-z0-9]{2,5}\b/i.test(textOf(ul)));
    if (form.resume?.base64) {
      if (!resumeListed()) {
        const put = (input) => {
          const bytes = Uint8Array.from(atob(form.resume.base64), (c) => c.charCodeAt(0));
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], form.resume.name, { type: form.resume.type }));
          input.files = dt.files;
          fire(input, "input");
          fire(input, "change");
        };
        const easy = find("oc-apply-with-resume") || find("oc-easy-apply");
        const easyInput = deepIn(easy, 'input[type="file"]')[0];
        const resumeInput = () => deepIn(resumeBox, 'input[type="file"]')[0];
        try {
          if (easyInput) {
            // Easy Apply reads it, fills in the form from it and lists it under Resume.
            put(easyInput);
            await waitFor(() => resumeListed() && !busy(), 90000, 400);
            if (resumeListed()) {
              // Its values arrive with the file: let them settle before ours replace them.
              await waitFor(() => fieldOf(find('oc-input[formcontrolname="firstName"]'))?.value, 8000);
              await sleep(1500);
            }
          }
          if (!resumeListed() && resumeInput()) {
            put(resumeInput());
            await waitFor(() => resumeListed() && !busy(), 30000, 400);
          }
          if (resumeListed()) report.attached = form.resume.name;
          else result("Resume", "the upload didn't finish (no file under Resume): attach it on the page");
        } catch (e) {
          result("Resume", e.message);
        }
      }
    }

    const control = (name) => find(`oc-input[formcontrolname="${name}"]`) || find(`[formcontrolname="${name}"]`);
    const setText = async (host, v) => {
      const el = host && fieldOf(host);
      if (!el) return "field not found on the page";
      const want = el.maxLength > 0 ? v.slice(0, el.maxLength) : v;
      if (el.value !== want) await typeInto(el, want);
      flash(host);
      return null;
    };
    for (const id of ["firstName", "lastName", "email", "linkedIn", "website"]) {
      const a = ans.get(id);
      if (!a) continue;
      // An optional box this company's form doesn't have (AECOM: no Website): not on the page, not a failure.
      if (!a.required && !(control(id) && fieldOf(control(id)))) report.skipped.push(a.label);
      else result(a.label, await setText(control(id), a.value), !!a.required);
    }
    // Confirm your email: the same as Email.
    const confirm = control("emailConfirmation");
    const email = ans.get("email")?.value || fieldOf(control("email"))?.value || "";
    if (confirm && email) result("Confirm your email", await setText(confirm, email));

    // Message to the Hiring Team ("Let the company know about your interest working there"): the
    // site's text written by AI (values.message), when the job has the box.
    const message = String(values?.message || "").trim();
    const msgBox = find('oc-textarea[formcontrolname="message"]') || find('[data-test="hiring-manager-message-text"]');
    if (message && msgBox) result(labels?.message || "Message to the Hiring Team", await setText(msgBox, message), false);

    // Location: after Easy Apply, a Country/Region dropdown and a City box; else a place search.
    // ("location": a draft scraped before Country and City were asked.)
    const cityA = ans.get("city");
    const countryA = ans.get("country");
    const locA = ans.get("location");
    const zipA = ans.get("zip");
    const city = cityA?.value || (locA ? locA.value.split(",")[0].trim() : "");
    const country = countryA?.value || "";
    const zip = zipA?.value || "";
    // The names countries go by in the page's list.
    const COUNTRY_ALIAS = { usa: "United States", us: "United States", "u.s.": "United States", "u.s.a.": "United States", "united states of america": "United States", america: "United States", uk: "United Kingdom", "u.k.": "United Kingdom", "great britain": "United Kingdom", england: "United Kingdom", uae: "United Arab Emirates" };
    const countryNames = (c) => [...new Set([COUNTRY_ALIAS[low(c)] || c, c])];
    const manualCity = () => find('[data-test="manual-location-city"]') || find('spl-input[formcontrolname="city"]');
    const manualZip = () => find('[data-test="manual-location-zip-code"]') || find('spl-input[formcontrolname="zip"]');
    if (city || country || zip) {
      const manualCountry = find('[data-test="manual-location-country"]');
      if (manualCity() || manualZip() || manualCountry) {
        if (country) {
          let reason = manualCountry ? `no option matches "${country}"` : "field not found on the page";
          const names = manualCountry ? countryNames(country) : [];
          // Already chosen (Easy Apply sets it from the resume): left as it is.
          const shownNow = low(fieldOf(manualCountry)?.value);
          if (shownNow && names.some((n) => low(n) === shownNow)) reason = null;
          else {
            for (const name of names) {
              if (!(await pickOption(manualCountry, name))) {
                reason = null;
                break;
              }
            }
          }
          if (!reason) flash(manualCountry);
          result(countryA?.label || "Country", reason);
          // The country decides which box follows it (City or Postal code): let it change.
          await sleep(400);
        }
        // Only the boxes the page shows: a form with a Postal code has no City box, and the other way round.
        const cityBox = manualCity();
        const zipBox = manualZip();
        const cityLabel = cityA?.label || locA?.label || "City";
        if (cityBox) {
          if (city) result(cityLabel, await setText(cityBox, city));
        } else if (zipBox) {
          if (city) report.skipped.push(cityLabel);
        } else if (city) result(cityLabel, "field not found on the page");
        if (zipBox) result(zipA?.label || "Postal code", zip ? await setText(zipBox, zip) : fieldOf(zipBox)?.value ? null : "no answer: enter it on the page");
        else if (zip) report.skipped.push(zipA?.label || "Postal code");
      } else {
        // The place search: type the city, pick its suggestion (in the country when there are several).
        const ac = find('[data-test="location-autocomplete"]') || deepIn(find("oc-location-autocomplete"), "spl-autocomplete")[0];
        // A postal-code search (NBCUniversal's "Postal code / zip code": "60103" -> "60103, Bartlett, IL,
        // USA") is searched by the ZIP: a city typed there gives no (or a wrong) suggestion. Any other
        // search: the city, then the ZIP when the city finds nothing.
        const byZip = /postal|zip/i.test(`${ac?.getAttribute("label") || ""} ${ac?.getAttribute("description") || ""}`);
        const tries = [];
        if (ac && zip && byZip) tries.push({ query: zip, want: city ? `${zip}, ${city}` : zip, fuzzy: false }, { query: zip, want: zip, fuzzy: false });
        if (ac && city && !byZip) for (const query of new Set([city, [city, country].filter(Boolean).join(", ")])) tries.push({ query, want: country ? `${city}, ${country}` : city, fuzzy: true });
        if (ac && zip && !byZip) tries.push({ query: zip, want: city ? `${zip}, ${city}` : zip, fuzzy: false });
        let reason = city || zip ? (ac ? "no suggestion found: pick it on the page" : "field not found on the page") : "no city to search for";
        for (const t of tries) {
          if (!(await pickOption(ac, t.want, { query: t.query, fuzzy: t.fuzzy }))) {
            reason = null;
            flash(ac);
            break;
          }
        }
        if (byZip && zip) {
          result(zipA?.label || "Postal code", reason);
          if (city) report.skipped.push(cityA?.label || locA?.label || "City");
        } else {
          result(cityA?.label || locA?.label || "City", reason);
          if (zip) report.skipped.push(zipA?.label || "Postal code");
        }
        if (country && countryA) result(countryA.label, reason);
      }
    }

    // Phone number: the country code dropdown, then the number.
    const phone = ans.get("phone");
    if (phone) {
      const host = find("oc-phone-number spl-phone-field") || find("spl-phone-field");
      const input = deepIn(host, 'input[type="tel"]')[0] || fieldOf(host);
      let reason = null;
      if (!input) reason = "field not found on the page";
      else {
        const raw = phone.value.replace(/[^\d+]/g, "");
        let national = raw.replace(/\+/g, "");
        const sel = deepIn(host, "spl-select")[0];
        const opts = sel ? deepIn(sel, "spl-select-option") : [];
        // An option's light DOM: "<country> +<code>" (its flag is in its shadow root).
        const optLine = (o) => clean(o.textContent) || textOf(o);
        const codeOf = (o) => (optLine(o).match(/\+\s*(\d{1,4})\s*$/) || [])[1] || "";
        const nameOf = (o) => low(o.getAttribute("label") || o.querySelector('[class*="container-country"]')?.textContent || optLine(o).replace(/\+\s*\d+\s*$/, ""));
        let current = "";
        try {
          current = JSON.parse(host.getAttribute("value") || "{}").country || "";
        } catch {
          current = sel?.getAttribute("value") || "";
        }
        const curOpt = opts.find((o) => o.getAttribute("value") === current) || null;
        // Which country: the number's +<code>; else the Country answer's; else +1 (United States) for a
        // 10-digit number. Easy Apply may have set another one (Costa Rica for a US number).
        const byName = country ? countryNames(country).map((n) => opts.find((o) => nameOf(o) === low(n))).find(Boolean) : null;
        let want = null;
        if (raw.startsWith("+")) {
          let code = "";
          for (const n of [3, 2, 1]) if (!code && opts.some((o) => codeOf(o) === national.slice(0, n))) code = national.slice(0, n);
          if (code) {
            national = national.slice(code.length);
            want = (byName && codeOf(byName) === code ? byName : null) || (code === "1" ? opts.find((o) => o.getAttribute("value") === "US") : null) || opts.find((o) => codeOf(o) === code);
          }
        } else if (national.length === 11 && national.startsWith("1")) {
          national = national.slice(1);
          want = (byName && codeOf(byName) === "1" ? byName : null) || opts.find((o) => o.getAttribute("value") === "US");
        } else if (byName) want = byName;
        else if (national.length === 10) want = opts.find((o) => o.getAttribute("value") === "US");
        const code = want ? codeOf(want) : "";
        if (want && want !== curOpt) {
          const trigger = deepIn(sel, 'button[role="combobox"], [role="combobox"]')[0];
          if (want && trigger) {
            await click(trigger);
            const item = await waitFor(() => deepIn(want, '[role="option"]').find(shown) || (shown(want) ? want : null), 3000);
            if (item) {
              item.scrollIntoView({ block: "nearest" });
              await click(item);
              await sleep(300);
            } else {
              closeList(trigger);
              reason = `pick the country code +${code} on the page`;
            }
          }
        }
        if (input.value.replace(/\D/g, "") !== national) await typeInto(input, national);
        flash(host);
      }
      result(phone.label, reason, !!phone.required);
    }

    // Experience / Education: entries come from the resume (Easy Apply); the page requires them when it says so.
    const feats = ctx.features || {};
    if (feats.experienceRequired && !deepAll("oc-experience-entry").length) result("Experience", "no entry (Easy Apply didn't read one from the resume): add one on the page (Experience → Add)");
    if (feats.educationRequired && !deepAll("oc-education-entry").length) result("Education", "no entry (Easy Apply didn't read one from the resume): add one on the page (Education → Add)");

    await fillConsents();
    await settleOpenEntries();

    // Next: the Preliminary questions (a job without them has Submit here instead).
    const next = buttonOf('[data-test="footer-next"]');
    if (next && !blocked) {
      await sleep(400);
      await click(next);
      if (await waitFor(screening, 20000)) {
        report.opened = true;
        report.openedText = "clicked Next to the Preliminary questions";
        await waitFor(() => !busy(), 8000);
        await sleep(600);
      } else {
        const errs = pageErrors();
        report.failed.push(`Next: ${errs.length ? `SmartRecruiters shows: ${errs.join("; ")}` : "the Preliminary questions didn't open"}. Fix it on the page, click Next, then Fill again`);
      }
    } else if (next) {
      report.failed.push("Next: not clicked (fix the fields above on the page, click Next, then Fill again for the Preliminary questions)");
    }
  }

  // ======== Preliminary questions (screening) ========
  const page2 = screening();
  if (page2) {
    // Each question is in a div[data-test="question-container"] with its label text. Text, dropdown and
    // number questions have id "question_<id>"; radio groups don't (id "spl-form-element_<n>"): those
    // are found by their label (the question's, from SmartRecruiters' data).
    const QUESTION = "spl-radio-group, spl-checkbox-group, spl-multiselect-autocomplete, spl-autocomplete, spl-select, spl-checkbox, spl-textarea, spl-number-field, spl-input, spl-datepicker, spl-date-picker, textarea, input";
    const norm = (s) => low(s).replace(/[*:?.\s]+$/g, "").replace(/\s+/g, " ");
    // The questions load after the page (sr-screening-questions-form, Casebook PBC's): wait for them,
    // else every one is "not on the page".
    if (answers.some((x) => /^sr\./.test(x.id))) {
      await waitFor(() => document.querySelector('[data-test="question-container"]') || deepAll('[data-test="question-container"], [id^="question_"]', page2).length, 10000);
    }
    const containers = [...document.querySelectorAll('[data-test="question-container"]')];
    const boxes = containers.length ? containers : deepAll('[data-test="question-container"]', page2);
    const labelOf = (box) => norm(textOf(box.querySelector('[slot="label-content"]') || deepIn(box, '[slot="label-content"], label, legend')[0] || box));
    const byLabel = (label) => {
      const want = norm(label);
      if (!want) return null;
      const box = boxes.find((b) => labelOf(b) === want) || boxes.find((b) => labelOf(b).startsWith(want.slice(0, 120)));
      return box ? box.querySelector(QUESTION) || deepIn(box, QUESTION)[0] || box : null;
    };
    for (const a of answers.filter((x) => /^sr\./.test(x.id))) {
      const [, qid, field] = a.id.match(/^sr\.([^.]+)(?:\.(.+))?$/) || [];
      const hosts = deepAll(`[id^="question_${CSS.escape(qid)}"]`, page2).filter((h) => h.tagName.includes("-"));
      const host = (field && hosts.find((h) => h.id.toLowerCase().includes(String(field).toLowerCase()))) || hosts[0] || (!field && byLabel(a.label)) || null;
      const value = ans.get(a.id).value;
      if (!host) {
        // A question shown only for some answers of another one.
        if (a.required) result(a.label, "field not found on the page");
        else report.skipped.push(a.label);
        continue;
      }
      let reason = null;
      try {
        const tag = host.tagName;
        const wants = a.kind === "multi" ? value.split(/\s*\|\s*/).filter(Boolean) : [value];
        if (/MULTISELECT/.test(tag)) reason = await pickMany(host, wants);
        else if (/AUTOCOMPLETE|SELECT/.test(tag)) reason = await pickOption(host, value);
        else if (/RADIO|CHECKBOX/.test(tag) || choicesIn(host).length) {
          const items = choicesIn(host);
          const isBox = (el) => /checkbox/i.test(el.tagName === "SPL-CHECKBOX" ? "checkbox" : el.type || el.getAttribute("role") || "");
          if (!items.length) reason = "no options found on the page";
          else if (items.length === 1 && isBox(items[0])) {
            // One box asked as Yes / No: ticked for Yes.
            const want = /^(y|yes|true|1|checked|agree)/i.test(value);
            if (isChecked(items[0]) !== want) await click(choiceTarget(items[0]));
          } else {
            const texts = items.map((i) => [i, low(choiceText(i))]).filter(([, t]) => t);
            for (const w of wants) {
              const lw = low(w);
              const hit = texts.find(([, t]) => t === lw) || texts.find(([, t]) => t.startsWith(lw) || ((p) => !!p && lw.startsWith(p) && !/^[\p{L}\p{N}]/u.test(lw.slice(p.length)))(t));
              if (!hit) reason = `no option matches "${w}"`;
              else if (!isChecked(hit[0])) {
                await click(choiceTarget(hit[0]));
                await sleep(150);
                // A component that ignored the click on its inner input: click the component.
                if (!isChecked(hit[0]) && choiceTarget(hit[0]) !== hit[0]) await click(hit[0]);
              }
            }
          }
        } else {
          const el = fieldOf(host);
          if (!el) reason = "field not found on the page";
          else {
            const want = el.maxLength > 0 ? value.slice(0, el.maxLength) : value;
            if (el.value !== want) await typeInto(el, want);
          }
        }
        if (!reason) flash(host);
      } catch (e) {
        reason = e.message;
      }
      result(a.label, reason);
    }
    await fillConsents();
  }

  if (!report.filled.length && !report.attached) {
    return { ...report, ok: false, error: report.failed.length ? `Nothing was filled: ${report.failed.join("; ")}` : "Nothing to fill: get the form answers first." };
  }
  return report;
}

/**
 * Submit a SmartRecruiters application (runs in the page): clicks Submit on its last page (the
 * Preliminary questions, or the first page of a job without them), then waits for SmartRecruiters'
 * confirmation. Its button is inside a web component's shadow root, out of reach of the generic Submit.
 * mode "submit" -> { ok, clicked, already?, error? }; "state" -> { ok } (the confirmation shows).
 */
export async function submitSmartRecruiters(root, mode = "submit") {
  const human = globalThis.__jfHuman;
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const deepAll = (sel, r0 = document) => {
    const out = [];
    const walk = (r) => {
      out.push(...r.querySelectorAll(sel));
      for (const el of r.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(r0);
    return out;
  };
  const deepIn = (host, sel) => (host ? [...(host.shadowRoot ? deepAll(sel, host.shadowRoot) : []), ...deepAll(sel, host)] : []);
  /** The first match on the page (shadow roots too), a visible one first. */
  const find = (sel) => {
    const light = [...document.querySelectorAll(sel)];
    const all = light.length ? light : deepAll(sel);
    return all.find(shown) || all[0] || null;
  };
  const textOf = (el) => {
    let t = "";
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) t += c.nodeValue;
        else if (c.nodeType === 1 && !/^(STYLE|SCRIPT|TEMPLATE)$/.test(c.tagName)) {
          if (c.tagName === "SLOT") {
            const assigned = c.assignedNodes({ flatten: true });
            if (assigned.length) for (const a of assigned) t += ` ${a.textContent} `;
            else walk(c);
          } else walk(c.shadowRoot || c);
        }
      }
    };
    walk(el);
    return clean(t);
  };
  const busy = () => deepAll('[role="progressbar"], spl-spinner, spl-progress-bar, spl-loader').some(shown);
  const pageErrors = () =>
    [...new Set([...deepAll(".c-spl-form-field-error, [slot='error-msg'], [data-test='validation-summary'] li, [role='alert']")].filter(shown).map(textOf).filter((t) => t && t.length < 300))].slice(0, 6);
  const confirmed = () => {
    if (/\/(confirmation|success|thank-?you|finish|applied)(\/|$)/i.test(location.pathname)) return true;
    // Still the form (its first page has an "oc-prefill-success-banner" too): not sent.
    if (deepAll("oc-oneclick-form, oc-screening-questions").length) return false;
    const text = String(document.body?.innerText || "");
    if (/thank(s| you)( so much)? for (applying|your application|your interest|submitting)|application (has been |was )?(successfully )?(submitted|sent|received|completed)|(we('ve| have)|we) received your application|you('ve| have) (already |successfully )+applied|your application (is on its way|was sent|has been sent)/i.test(text)) return true;
    return [...document.querySelectorAll("*")].some((e) => /^OC-[A-Z-]*(CONFIRM|SUCCESS|THANK|APPLIED)/.test(e.tagName));
  };
  if (mode === "state") return { ok: confirmed() };
  if (confirmed()) return { ok: true, already: true, clicked: "Submit (it was sent already)" };

  let host = find('[data-test="footer-submit"]');
  if (!host) host = [...deepAll("oc-button, spl-button")].find((b) => shown(b) && /^submit\b/i.test(textOf(b))) || null;
  if (!host) {
    if (find('[data-test="footer-next"]')) return { ok: false, error: "the application isn't on its last page yet: Fill goes on to the Preliminary questions (click Fill on page again), then Submit." };
    return { ok: false, error: "No Submit button on this page: open the job's application on the tab." };
  }
  const btn = deepIn(host, "button").find(shown) || host;
  if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return { ok: false, error: "its Submit button is disabled: check the form." };
  const before = pageErrors().length;
  if (human) await human.click(btn);
  else {
    btn.scrollIntoView({ block: "center" });
    btn.click();
  }
  for (let t = 0; t < 60000; t += 500) {
    await sleep(500);
    if (confirmed()) return { ok: true, clicked: "Submit" };
    const errs = pageErrors();
    if (t >= 2500 && !busy() && errs.length > before) return { ok: false, clicked: "Submit", error: `SmartRecruiters shows: ${errs.join("; ")}.` };
  }
  const errs = pageErrors();
  return {
    ok: false,
    clicked: "Submit",
    error: errs.length ? `SmartRecruiters shows: ${errs.join("; ")}.` : "SmartRecruiters didn't confirm the application in time. Check the page; once it is sent, click Applied yourself.",
  };
}
