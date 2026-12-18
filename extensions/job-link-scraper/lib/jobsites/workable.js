// Workable: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages. Two kinds of job pages, the same application form
// (form[data-ui="application-form"], its fields from /api/v1/jobs/<id>/form):
//   Jobs by Workable          jobs.workable.com/view/<job id>/<title slug> (Apply now opens a dialog)
//   a company's Workable page apply.workable.com/<company>/j/<shortcode>/ (its form: …/apply/)

/** A company's Workable job: { account, code } of apply.workable.com/<account>/j/<shortcode>[/apply], else null. */
const APPLY_RE = /^https:\/\/apply\.workable\.com\/(?:([a-z0-9][a-z0-9_-]*)\/)?j\/([A-Za-z0-9]{6,})(?:\/apply)?\/?(?:[?#]|$)/i;

export default {
  id: "workable",
  name: "Workable",
  home: "https://jobs.workable.com/",
  // Jobs by Workable: jobs.workable.com/view/<job id>/<title slug>. The id is base62
  // ("tDXhJ1x8GTQiDsxLfGKmtG"), so its case matters. The application is a dialog on that page.
  // A company's Workable page: apply.workable.com/<company>/j/<shortcode>/ and its form …/apply/
  // (also apply.workable.com/j/<shortcode>, which Workable sends on to the company's).
  match: (url) => /^https:\/\/jobs\.workable\.com\/view\/[A-Za-z0-9]{10,}(\/[^?#]*)?\/?([?#]|$)/.test(url || "") || APPLY_RE.test(url || ""),
  jobKey: (url) => {
    const m = String(url || "").match(/^https?:\/\/jobs\.workable\.com\/view\/([A-Za-z0-9]{10,})/);
    if (m) return `workable/view/${m[1]}`;
    // Shortcodes are upper case ("68671D8816"): one key with or without the company, page or form.
    const a = String(url || "").match(APPLY_RE);
    return a ? `workable/${a[2].toUpperCase()}` : "";
  },
  jobHint: "Open a Workable job: on Jobs by Workable (https://jobs.workable.com/view/tDXhJ1x8GTQiDsxLfGKmtG/…) or a company's Workable page (https://apply.workable.com/aretum/j/68671D8816/).",
  formHint: "Open the job's page on the tab: the form is read from Workable's own data. Fill opens the application (Apply now, or the company page's Apply for this job) and waits for its form to load.",
  readJob: readWorkableJob,
  questions: "page",
  // Nothing for AI to write: the form is the application (a cover letter field is one of its questions).
  write: [],
  fill: fillWorkableApply,
  applyHint: "Check every field of the Workable form (the Phone's country, Education and Experience are yours to add), then click Submit application there.",
};

// ======================= Workable =======================

/**
 * Jobs by Workable job page (jobs.workable.com/view/<id>/…, runs in the page). The page is a React
 * app: the job comes from the data the server puts in the page (window.jobBoard.initialState,
 * "api/v1/jobs/<id>"), else from Workable's API (/api/v1/jobs/<id>); the application form from
 * /api/v1/jobs/<id>/form, the same request the Apply now dialog makes, so Grab works without
 * opening it. Its fields: [{ id, label, required, type: text | email | phone | paragraph | number |
 * date | boolean | dropdown | multiple (options [{ name, value }], singleOption) | file | group }].
 * When there is no job data, the job text is read from the page.
 */
export async function readWorkableJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();

  /** HTML of the description -> plain text with headings, paragraphs and "• " list items. */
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
    const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
    const out = [];
    const walk = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          if (!inkHidden(n.parentElement)) out.push(n.nodeValue.replace(/\s+/g, " "));
          continue;
        }
        if (n.nodeType !== 1 || hiddenEl(n)) continue;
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
    walk(doc.body);
    return clean(out.join("").replace(/•\s*\n+\s*/g, "• "));
  };
  /** "on_site" / "FullTime" -> "On site" / "Full time". */
  const words = (s) => clean(String(s || "").replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()).replace(/^./, (c) => c.toUpperCase());
  const getJson = async (path) => {
    try {
      const res = await fetch(path, { credentials: "include", headers: { accept: "application/json" } });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };

  // Jobs by Workable: /view/<id>/…; a company's Workable page: /<company>/j/<shortcode>[/apply].
  const own = location.pathname.match(/^\/(?:([a-z0-9][a-z0-9_-]*)\/)?j\/([A-Za-z0-9]{6,})(?:\/|$)/i);
  const account = own?.[1] || "";
  const id = (location.pathname.match(/^\/view\/([A-Za-z0-9]{10,})/) || [])[1] || own?.[2] || "";

  // ---- the job: the page's data, else the API ----
  let post = null;
  if (own) {
    // apply.workable.com's API: the job (/api/v2/accounts/<company>/jobs/<shortcode>) and the
    // company's name (/api/v1/accounts/<company>), in the shape of Jobs by Workable's job.
    const [j, acc] = account ? await Promise.all([getJson(`/api/v2/accounts/${account}/jobs/${id}`), getJson(`/api/v1/accounts/${account}`)]) : [null, null];
    if (j?.title) {
      const TYPES = { full: "Full time", part: "Part time", contract: "Contract", temporary: "Temporary", internship: "Internship" };
      post = {
        title: j.title,
        description: j.description,
        requirementsSection: j.requirements,
        benefitsSection: j.benefits,
        location: { city: j.location?.city, subregion: j.location?.region, countryName: j.location?.country },
        locations: (Array.isArray(j.locations) ? j.locations : []).filter((l) => !l?.hidden).map((l) => [l?.city, l?.region, l?.country].filter(Boolean).join(", ")),
        department: Array.isArray(j.department) ? j.department.join(", ") : j.department,
        employmentType: TYPES[j.type] || j.type,
        workplace: j.workplace || (j.remote ? "remote" : ""),
        created: j.published,
        company: { title: acc?.name || "" },
        url: `${location.origin}/${account}/j/${id}/`,
      };
    }
  } else {
    try {
      const st = window.jobBoard?.initialState?.[`api/v1/jobs/${id}`];
      if (st?.data?.title) post = st.data;
    } catch {
      /* none */
    }
    if (!post && id) {
      const j = await getJson(`/api/v1/jobs/${id}`);
      post = j?.title ? j : j?.data?.title ? j.data : null;
    }
  }
  // The page's title: "<job> | <company>" (Jobs by Workable), "<job> - <company>" (a company's page).
  const company = clean(post?.company?.title || (document.title.split("|")[1] || (own ? document.title.replace(/\s+-\s+application$/i, "").split(" - ").slice(1).join(" - ") : "")));

  // ---- the application form: [{ id, label, kind, type, required, options, multiple }] ----
  const sections = id ? await getJson(`/api/v1/jobs/${id}/form?includeAccountMetadata=true`) : null;
  const KIND = { text: "text", email: "text", phone: "text", number: "text", date: "text", paragraph: "textarea", boolean: "select", dropdown: "select" };
  const TYPE = { email: "email", phone: "tel", number: "number", date: "date" };
  const form = [];
  let resumeUpload = null;
  let referencesUpload = null;
  // "Please attach cover letter." (Jenzabar): a cover letter file, written for the job by Fill when required.
  let coverLetterUpload = null;
  const COVER_LETTER = /\bcover ?letter\b|\bmotivation(al)? letter\b/i;
  const REFERENCES = /\breferen(ce|ces)\b|\breferees?\b/i;
  const skipped = [];
  for (const sec of Array.isArray(sections) ? sections : []) {
    for (const f of Array.isArray(sec?.fields) ? sec.fields : []) {
      if (!f?.id) continue;
      let label = clean(f.label) || f.id;
      // Resume (and a company's own "Upload Resume" question): Fill attaches the resume there.
      // "Please upload a file containing 2–3 professional references": Fill attaches a references
      // file there when it is required.
      if (f.type === "file") {
        if (f.id === "resume" || /resume|\bcv\b|curriculum/i.test(label)) resumeUpload = { required: !!(resumeUpload?.required || f.required) };
        else if (REFERENCES.test(label)) referencesUpload = { required: !!(referencesUpload?.required || f.required) };
        else if (COVER_LETTER.test(label)) coverLetterUpload = { required: !!(coverLetterUpload?.required || f.required) };
        else skipped.push(label);
        continue;
      }
      // Education / Experience (entries added with "+ Add"): left to you. The cover letter (a
      // "paragraph" field) is asked like any other long-text question.
      if (f.type === "group") {
        skipped.push(label);
        continue;
      }
      const kind = f.type === "multiple" ? (f.singleOption ? "select" : "multi") : KIND[f.type];
      if (!kind) {
        skipped.push(label);
        continue;
      }
      let options = f.type === "boolean" ? ["Yes", "No"] : (Array.isArray(f.options) ? f.options : []).map((o) => clean(o?.value ?? o?.name)).filter(Boolean);
      let qid = f.id;
      let description = clean(f.helper).slice(0, 300);
      // The data-processing consent box at the end (no label: only Yes is allowed).
      if (f.id === "gdpr") {
        label = `I agree that ${company || "the company"} processes my personal data for this application (privacy notice)`;
        options = ["Yes"];
        description = clean(f.url);
      }
      // "Address": city, region and country (typed, then the suggestion picked). Asked as the
      // location: the profile's address is a street address.
      if (f.id === "address") {
        qid = "location";
        label = "Location";
        description ||= "City, region and country";
      }
      form.push({
        id: qid,
        label,
        kind,
        type: TYPE[f.type] || "",
        required: !!f.required,
        options,
        multiple: kind === "multi",
        style: "",
        description,
      });
    }
  }

  // No form from the API: read the Apply now dialog when it is open.
  const root = document.querySelector('form[data-ui="application-form"]');
  if (!Array.isArray(sections) && root) {
    const labelOf = (el) =>
      clean(
        (el.getAttribute("aria-labelledby") || "")
          .split(/\s+/)
          .map((x) => document.getElementById(x)?.textContent || "")
          .join(" ")
      ).replace(/\s*\(optional\)\s*$/i, "");
    for (const g of root.querySelectorAll('fieldset[data-ui], [role="radiogroup"][data-ui], [role="group"][data-ui]')) {
      const gid = g.getAttribute("data-ui");
      if (!gid || form.some((q) => q.id === gid)) continue;
      // The option's text: its aria-labelledby's last id (a checkbox's own text is an SVG fallback).
      const opts = [...g.querySelectorAll('[role="radio"], [role="checkbox"]')]
        .map((o) => {
          const ids = (o.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
          return clean((ids.length > 1 && document.getElementById(ids[ids.length - 1])?.textContent) || o.closest("label")?.textContent || o.textContent);
        })
        .filter(Boolean);
      const multi = !!g.querySelector('[role="checkbox"], input[type="checkbox"]');
      form.push({ id: gid, label: labelOf(g) || gid, kind: multi ? "multi" : "select", type: "", required: !!g.querySelector('[aria-required="true"], [required]'), options: opts, multiple: multi, style: "", description: "" });
    }
    for (const el of root.querySelectorAll("input[name], textarea[name]")) {
      if (el.type === "hidden" || el.type === "radio" || el.type === "checkbox" || el.getAttribute("aria-hidden") === "true" || el.closest("fieldset[data-ui]")) continue;
      const qid = el.name === "address" ? "location" : el.name;
      if (form.some((q) => q.id === qid)) continue;
      const t = el.type;
      form.push({
        id: qid,
        label: el.name === "address" ? "Location" : labelOf(el) || el.name,
        kind: el.tagName === "TEXTAREA" ? "textarea" : "text",
        type: t === "email" ? "email" : t === "tel" ? "tel" : t === "number" ? "number" : "",
        required: el.required || el.getAttribute("aria-required") === "true",
        options: [],
        multiple: false,
        style: "",
        description: "",
      });
    }
    const file = root.querySelector('input[type="file"][data-ui="resume"], input[type="file"]');
    if (file) resumeUpload = { required: !!file.required };
    const refs = [...root.querySelectorAll('input[type="file"]')].find((el) => el !== file && REFERENCES.test(labelOf(el)));
    if (refs) referencesUpload = { required: !!refs.required };
  }

  // Standard contact / profile questions say nothing about the job; the others do.
  const questions = form
    .filter((q) => !/^(firstname|lastname|email|phone|location|headline|summary|gdpr)$/.test(q.id))
    .map((q) => `${q.label}${q.required ? " (required)" : ""}`);
  const loc = post?.location || {};
  const place = [loc.city, loc.subregion, loc.countryName].map(clean).filter(Boolean).join(", ");
  const others = (Array.isArray(post?.locations) ? post.locations : []).map(clean).filter((l) => l && !/^telecommute$/i.test(l) && !place.includes(l));
  const money = (n) => (typeof n === "number" ? n.toLocaleString("en-US") : clean(n));
  const salary =
    post && (post.salaryFrom || post.salaryTo)
      ? [[post.salaryFrom, post.salaryTo].filter(Boolean).map(money).join(" - "), post.salaryCurrencyIsoCode, post.salaryFrequency && `per ${post.salaryFrequency}`].filter(Boolean).join(" ")
      : "";
  const details = [
    ["Company", company],
    ["Department", post?.department],
    ["Job location", [place, ...others].join(" | ")],
    ["Workplace", post?.workplace && words(post.workplace)],
    ["Employment", post?.employmentType],
    ["Salary", salary],
    ["Posted", String(post?.created || "").slice(0, 10)],
    ["Application questions", questions.join(" | ")],
  ]
    .filter(([, v]) => v != null && String(v).trim())
    .map(([k, v]) => `${k}: ${clean(v)}`)
    .join("\n");

  // The description, its Requirements and Benefits (as the page shows them).
  let jobDesc = post
    ? [
        htmlToText(post.description),
        post.requirementsSection && `Requirements\n\n${htmlToText(post.requirementsSection)}`,
        post.benefitsSection && `Benefits\n\n${htmlToText(post.benefitsSection)}`,
      ]
        .filter((s) => s && s.trim())
        .join("\n\n")
    : "";
  let source = post ? "page data" : "";
  let jobTitle = clean(post?.title);
  if (!jobDesc) {
    // No job data (the site changed?): the selection, else the page's text.
    const selection = String(window.getSelection() || "").trim();
    const main = document.querySelector("main") || document.body;
    jobDesc = clean(selection || shownText(main) || "").slice(0, 30000);
    source = selection ? "your selection" : "page text (job data not found)";
    jobTitle ||= clean(document.querySelector("h1")?.textContent || document.title.split("|")[0]);
  }
  const url = post?.url || (id ? location.href.split(/[?#]/)[0].replace(/\/apply\/?$/, "/") : location.href.split("#")[0]);
  // A job taken down ("This job is not available anymore | Jobs by Workable"): nothing to apply to.
  if (!form.length && /not available any ?more|no longer (available|accepting)|job (has been |is )?closed/i.test(`${document.title}\n${(document.querySelector("main") || document.body)?.innerText?.slice(0, 2000) || ""}`)) {
    return { ok: false, error: "This Workable job is not available any more: skip it.", url, jobTitle, company, jobDesc: "" };
  }
  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : "Cannot find the job on this page.",
    url,
    jobTitle,
    company,
    jobDesc,
    details,
    form,
    resumeUpload,
    coverLetterUpload,
    referencesUpload,
    extra: { source, skipped },
  };
}

/**
 * Fill a Jobs by Workable application (runs in the page). Clicks Apply now when its dialog is not
 * open and waits for the dialog to load its form. Never submits.
 *   values:  unused (the cover letter, when the form has one, comes in form.answers like any
 *            other long-text answer).
 *   form:    { answers: [{ id, label, kind, multiple, value }], resume: { name, type, base64 } | null }
 *            Each answer goes into the field named by its id: text boxes (the Phone in its
 *            country's format, "Location" into Address), Yes / No and option lists (role="radio" /
 *            "checkbox"), dropdowns (the matching option is clicked) and dates. The resume is
 *            attached to the Resume upload when it is still empty.
 *            references: { name, type, base64 } | null (sent only when the form requires a
 *            professional references upload): attached there when it is still empty.
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], opened, openedText, attached, attachedReferences }.
 */
export async function fillWorkableApply(values, labels, form = {}) {
  // Like a person (lib/human.js, installed before Fill): click the field, type key by key,
  // pick the option, choose the day in a calendar. Without it, the value is set directly.
  const human = globalThis.__jfHuman;
  const humanClick = (el) => (human ? human.click(el) : el.click());
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const low = (s) => clean(s).toLowerCase();
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  /** Set a value the way typing does, so the page's React form sees it. */
  const setValue = async (el, v) => {
    if (human) {
      if (el instanceof HTMLSelectElement) return human.pick(el, v);
      if (v === "") return human.clear(el);
      if (human.isDateBox(el) && human.datePicker(el, v)) return human.date(el, v);
      return human.type(el, v, { blur: false });
    }
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    fire(el, "input");
    fire(el, "change");
  };
  const click = (el) => {
    for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  };
  /** The field's box (label, input and hints): Workable's "styles__field--…" wrapper. */
  const boxOf = (el) => el.closest('[class*="styles__field--"]') || el.closest("fieldset, label") || el.parentElement || el;
  const flash = (el) => {
    const box = boxOf(el);
    const old = box.style.outline;
    box.style.outline = "2px solid #16a34a";
    setTimeout(() => (box.style.outline = old), 1500);
  };
  const ROOT = 'form[data-ui="application-form"]';
  const report = { ok: true, filled: [], failed: [], opened: false, openedText: "", attached: "", attachedReferences: "", attachedCoverLetter: "" };

  // ---- the Apply now dialog, and its form (it is loaded after the dialog opens) ----
  const ready = () => {
    const f = document.querySelector(ROOT);
    return f && f.querySelector('input[name="email"], input[name="firstname"], textarea, input[type="file"]') ? f : null;
  };
  if (!ready()) {
    if (!document.querySelector(ROOT)) {
      // Jobs by Workable's Apply now (a dialog); a company's page: Apply for this job (…/apply/).
      const apply =
        document.querySelector('[data-ui="overview-apply-now"]') ||
        document.querySelector('[data-ui="sticky-apply-now"]') ||
        document.querySelector('a[data-ui="apply-button"]') ||
        document.querySelector('[data-ui="application-form-tab"]') ||
        [...document.querySelectorAll("button, a")].find((b) => visible(b) && /^\s*apply( now)?\s*$/i.test(b.textContent || ""));
      if (!apply) {
        if ([...document.querySelectorAll("button, a, span")].some((b) => /^\s*applied\b/i.test(b.textContent || ""))) return { ok: false, error: "You already applied to this job on Workable." };
        return { ok: false, error: "No Apply button on this tab. Open the Workable job page (wait for it to load), then Fill again." };
      }
      await humanClick(apply);
      report.opened = true;
      report.openedText = "opened the application (Apply now)";
    }
    for (let t = 0; t < 30000 && !ready(); t += 250) await sleep(250);
    if (!ready()) return { ...report, ok: false, error: "The application dialog is still loading its form. Wait for the form on the tab, then Fill again." };
    await sleep(500);
  }
  const root = ready();

  // The options' ids (the radio / checkbox values) from Workable's form data: { field id: { option text: name } }.
  const optionIds = {};
  try {
    const id = (location.pathname.match(/^\/view\/([A-Za-z0-9]{10,})/) || location.pathname.match(/^\/(?:[a-z0-9][a-z0-9_-]*\/)?j\/([A-Za-z0-9]{6,})(?:\/|$)/i) || [])[1];
    const res = id ? await fetch(`/api/v1/jobs/${id}/form`, { credentials: "include", headers: { accept: "application/json" } }) : null;
    const secs = res?.ok ? await res.json() : [];
    for (const sec of Array.isArray(secs) ? secs : []) {
      for (const f of Array.isArray(sec?.fields) ? sec.fields : []) {
        if (Array.isArray(f?.options)) optionIds[f.id] = Object.fromEntries(f.options.map((o) => [low(o?.value), String(o?.name ?? "")]));
      }
    }
  } catch {
    /* matched by their text below */
  }

  // ---- Resume upload (first, so nothing it may change overwrites the answers below) ----
  const hasFile = (box) => /\.(pdf|docx?|odt|rtf|txt)\b/i.test(box?.innerText || "");
  if (form.resume?.base64) {
    const input = root.querySelector('input[type="file"][data-ui="resume"]') || root.querySelector('input[type="file"][required]') || root.querySelector('input[type="file"]');
    const box = input && boxOf(input);
    if (!input) report.failed.push("Resume: no upload in the form");
    else if (!hasFile(box)) {
      try {
        const bytes = Uint8Array.from(atob(form.resume.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.resume.name, { type: form.resume.type }));
        input.files = dt.files;
        fire(input, "input");
        fire(input, "change");
        for (let i = 0; i < 50 && !hasFile(boxOf(input)); i++) await sleep(200);
        report.attached = form.resume.name;
      } catch (e) {
        report.failed.push(`Resume: ${e.message}`);
      }
    }
  }

  // ---- Professional references upload (only sent when the form requires one) ----
  // "Please upload a file containing 2–3 professional references": the file input labelled so
  // (its aria-labelledby names the question's label).
  if (form.references?.base64) {
    const labelText = (el) => (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((x) => document.getElementById(x)?.textContent || "").join(" ");
    const input = [...root.querySelectorAll('input[type="file"]')].find((el) => el.getAttribute("data-ui") !== "resume" && /\breferen(ce|ces)\b|\breferees?\b/i.test(labelText(el) || boxOf(el).innerText || ""));
    const box = input && boxOf(input);
    if (!input) report.failed.push("References: no upload in the form");
    else if (!hasFile(box)) {
      try {
        const bytes = Uint8Array.from(atob(form.references.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.references.name, { type: form.references.type }));
        input.files = dt.files;
        fire(input, "input");
        fire(input, "change");
        for (let i = 0; i < 50 && !hasFile(boxOf(input)); i++) await sleep(200);
        if (hasFile(boxOf(input))) report.attachedReferences = form.references.name;
        else report.failed.push("References: the upload didn't finish: attach it on the page");
      } catch (e) {
        report.failed.push(`References: ${e.message}`);
      }
    }
  }

  // ---- Upload questions by their label: the field's whole box (Workable's class names change:
  // "styles__field--…" or "styles--3IYUq"), the one holding the label its aria-labelledby names ----
  const uploadLabel = (el) => clean((el.getAttribute("aria-labelledby") || "").split(/\s+/).map((x) => (/_label$/.test(x) ? document.getElementById(x)?.textContent || "" : "")).join(" "));
  const uploadBox = (el) => {
    const lab = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((x) => document.getElementById(x)).find(Boolean);
    let n = el.parentElement;
    for (let i = 0; n && i < 8 && lab && !n.contains(lab); i++) n = n.parentElement;
    return lab && n?.contains(lab) ? n : boxOf(el);
  };
  const uploaded = (el) => !!el.files?.length || hasFile(uploadBox(el));

  // ---- Cover letter upload ("Please attach cover letter.": only sent when the form requires one) ----
  if (form.coverLetter?.base64) {
    const input = [...root.querySelectorAll('input[type="file"]')].find((el) => el.getAttribute("data-ui") !== "resume" && /\bcover ?letter\b|\bmotivation(al)? letter\b/i.test(uploadLabel(el)));
    if (!input) report.failed.push("Cover letter: no upload in the form");
    else if (!uploaded(input)) {
      try {
        const bytes = Uint8Array.from(atob(form.coverLetter.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.coverLetter.name, { type: form.coverLetter.type }));
        input.files = dt.files;
        fire(input, "input");
        fire(input, "change");
        for (let i = 0; i < 50 && !hasFile(uploadBox(input)); i++) await sleep(200);
        if (uploaded(input)) report.attachedCoverLetter = form.coverLetter.name;
        else report.failed.push("Cover letter: the upload didn't finish: attach it on the page");
      } catch (e) {
        report.failed.push(`Cover letter: ${e.message}`);
      }
    }
  }

  // ---- the parts of one field ----
  const named = (id) => root.querySelector(`input[name="${CSS.escape(id)}"]:not([type="radio"]):not([type="checkbox"]):not([aria-hidden="true"]), textarea[name="${CSS.escape(id)}"], select[name="${CSS.escape(id)}"]`);
  const groupOf = (id) => root.querySelector(`[data-ui="${CSS.escape(id)}"]`);
  /**
   * The option's own text. Workable's checkbox is a div[role="checkbox"] (its text is only the
   * SVG's "SVGs not supported…" fallback) beside the option's span in the label: the text comes
   * from its aria-labelledby (the question's label, then the option's), else the label.
   */
  const optionText = (o) => {
    const ids = (o.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
    const own = ids.length > 1 ? clean(document.getElementById(ids[ids.length - 1])?.textContent) : "";
    if (own) return own;
    const box = o.closest("label") || o;
    const copy = box.cloneNode(true);
    copy.querySelectorAll("svg, desc").forEach((n) => n.remove());
    return clean(copy.textContent || o.getAttribute("aria-label") || o.querySelector?.("input")?.value);
  };
  const isOn = (o) => o.getAttribute("aria-checked") === "true" || !!o.querySelector("input:checked") || (o instanceof HTMLInputElement && o.checked);
  /**
   * Where to click an option: its label. Workable's radio is a div[role="radio"] around a label
   * holding the hidden input; a click on the div itself is outside the label and checks nothing.
   */
  const clickTarget = (o) => o.querySelector?.("label") || o.closest("label") || o;
  /** The option for `want`: Yes / No (true / false), the option's id, else its text. */
  const pickOption = (opts, want, id) => {
    const w = low(want);
    const yes = /^(y|yes|true|agree|i agree|accept)\b/i.test(want);
    const no = /^(n|no|false)\b/i.test(want);
    const inputOf = (o) => (o instanceof HTMLInputElement ? o : o.querySelector?.("input"));
    const valueOf = (o) => String(inputOf(o)?.value ?? o.value ?? "");
    // Workable's checkboxes carry the option's id as the input's name (their value is "on").
    const nameOf = (o) => String(inputOf(o)?.name ?? "");
    const name = optionIds[id]?.[w];
    return (
      (name && opts.find((o) => valueOf(o) === name || nameOf(o) === name)) ||
      ((yes || no) && opts.find((o) => valueOf(o) === (yes ? "true" : "false"))) ||
      opts.find((o) => low(optionText(o)) === w) ||
      opts.find((o) => low(optionText(o)).startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(low(optionText(o)))) ||
      opts.find((o) => low(optionText(o)).includes(w)) ||
      null
    );
  };
  /**
   * "How did you hear about us?" and the like: any option will do, so when none matches the
   * answer, a likely one (a job board, Workable, LinkedIn…), else "Other", else the first is picked.
   */
  const SOURCE_Q = /hear about|how did you (hear|find|learn|come across)|where did you (hear|find|see|learn)|source of (your )?application|referral source|how were you referred/i;
  const sourceOption = (opts) => {
    const real = opts.filter((o) => optionText(o) && !/^(select|choose|please select|-+)\b/i.test(optionText(o)));
    for (const re of [/workable/i, /job ?board|job ?site|job ?search|online job/i, /linked ?in/i, /indeed/i, /company (web)?site|careers? (page|site)|website/i, /internet|online|web search|google/i, /^other\b/i]) {
      const o = real.find((x) => re.test(optionText(x)));
      if (o) return o;
    }
    return real[0] || null;
  };
  /**
   * A dropdown: open it, type the answer when it takes typing (or into the search box its list
   * shows), click the matching option. Workable's selects are a read-only input[role="combobox"]
   * whose list shows every option: nothing is typed there, the option is looked up in the list.
   * anyOk: pick a likely option (sourceOption) when none matches the answer.
   */
  const choose = async (ctl, want, loose, anyOk = false) => {
    const isInput = ctl instanceof HTMLInputElement;
    const typing = isInput && !ctl.readOnly && ctl.getAttribute("readonly") == null;
    if (isInput && low(ctl.value) === low(want)) return null;
    const listOf = () => {
      const own = document.getElementById(ctl.getAttribute("aria-controls") || ctl.getAttribute("aria-owns") || "");
      const lists = own ? [own] : [...document.querySelectorAll('[role="listbox"]')].filter(visible);
      return lists.flatMap((l) => [...l.querySelectorAll('[role="option"]')]).filter(visible);
    };
    await humanClick(ctl);
    // A read-only box whose list did not open on the click: open it with the keyboard.
    if (!typing) {
      for (let i = 0; i < 6 && !listOf().length; i++) await sleep(100);
      if (!listOf().length) {
        ctl.focus?.();
        for (const key of ["ArrowDown", "Enter"]) {
          if (listOf().length) break;
          ctl.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
          await sleep(200);
        }
      }
    }
    if (typing) {
      await setValue(ctl, "");
      await setValue(ctl, String(want).slice(0, 60));
    } else {
      // A search box inside the opened list (not the read-only box itself): type the answer there.
      const own = document.getElementById(ctl.getAttribute("aria-controls") || ctl.getAttribute("aria-owns") || "");
      const pop = own?.closest('[class*="dropdown"], [class*="menu"], [class*="popover"], [role="dialog"]') || own?.parentElement;
      const search = pop && [...pop.querySelectorAll('input[type="search"], input[type="text"], input:not([type])')].find((x) => x !== ctl && visible(x) && !x.readOnly);
      if (search) {
        await setValue(search, String(want).slice(0, 60));
        // Nothing listed for the answer: clear the search so every option shows again.
        await sleep(400);
        if (!pickOption(listOf(), want, "") && anyOk) {
          await setValue(search, "");
          await sleep(300);
        }
      }
    }
    let opt = null;
    for (let i = 0; i < 30 && !opt; i++) {
      await sleep(150);
      const opts = listOf();
      opt = pickOption(opts, want, "");
      // Places looked up as you type (Address): the first suggestion once they have loaded.
      if (!opt && loose && i > 8 && opts.length) opt = opts[0];
      // Any option will do ("How did you hear about us?"): a likely one once the list has loaded.
      if (!opt && anyOk && i > 4 && opts.length) opt = sourceOption(opts);
    }
    if (!opt) {
      if (typing && !loose) await setValue(ctl, "");
      // Close the list.
      ctl.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
      if (isInput) ctl.blur();
      return loose ? null : `no option matches "${want}"`;
    }
    opt.scrollIntoView?.({ block: "nearest" });
    click(opt);
    await sleep(250);
    if (isInput) ctl.blur();
    return null;
  };

  /**
   * The Phone (intl-tel-input: the country's dial code is shown beside the box): "+44 7911 123456"
   * picks United Kingdom (+44) and types "7911123456"; a number without "+" is typed for the
   * country already shown (a leading 1 dropped for +1).
   */
  const setPhone = async (input, value) => {
    const raw = String(value).replace(/\s*(ext\.?|x|#)\s*\d+\s*$/i, "").trim();
    let digits = raw.replace(/\D/g, "");
    const wrap = input.closest(".iti");
    const btn = wrap?.querySelector(".iti__selected-country, .iti__selected-flag");
    const list = document.getElementById(btn?.getAttribute("aria-controls") || "") || wrap;
    const items = list ? [...list.querySelectorAll("[data-dial-code]")] : [];
    const current = clean(wrap?.querySelector(".iti__selected-dial-code")?.textContent).replace(/\D/g, "") || (btn?.getAttribute("aria-label")?.match(/\(\+(\d+)\)/) || [])[1] || "";
    if (/^\+/.test(raw) && items.length) {
      let code = "";
      for (const li of items) {
        const c = li.getAttribute("data-dial-code");
        if (digits.startsWith(c) && c.length > code.length) code = c;
      }
      if (code && code !== current && btn) {
        await humanClick(btn);
        await sleep(250);
        const li = items.find((l) => l.getAttribute("data-dial-code") === code && (code !== "1" || l.getAttribute("data-iso2") === "us")) || items.find((l) => l.getAttribute("data-dial-code") === code);
        li.scrollIntoView?.({ block: "nearest" });
        click(li);
        await sleep(250);
      }
      if (code) digits = digits.slice(code.length);
    } else if (current === "1" && digits.length === 11 && digits[0] === "1") digits = digits.slice(1);
    if (input.value.replace(/\D/g, "") === digits) return;
    input.focus();
    await setValue(input, digits || raw);
    input.blur();
    fire(input, "blur");
  };

  for (const a of Array.isArray(form.answers) ? form.answers : []) {
    const label = a.label || a.id;
    // No answer to "How did you hear about us?": still picked (Workable, else a likely option).
    const value = String(a.value ?? "").trim() || (SOURCE_Q.test(label) ? "Workable" : "");
    if (!value) continue;
    let reason = null;
    try {
      // "Location" is the form's Address box.
      const id = a.id === "location" && !named("location") ? "address" : a.id;
      const group = groupOf(id);
      const el = named(id);
      const wants = a.kind === "multi" ? value.split(/\s*\|\s*/).filter(Boolean) : [value];
      const scope = group && group.tagName !== "INPUT" && group.tagName !== "TEXTAREA" ? group : null;
      const opts = scope ? [...scope.querySelectorAll('[role="radio"], [role="checkbox"]')] : [];
      const boxes = scope && !opts.length ? [...scope.querySelectorAll('input[type="radio"], input[type="checkbox"]')] : [];
      const combo = scope?.querySelector('input[role="combobox"], [role="combobox"], [aria-haspopup="listbox"]') || (group?.matches?.('[role="combobox"], [aria-haspopup="listbox"]') ? group : null);
      const select = scope?.querySelector("select") || (el instanceof HTMLSelectElement ? el : null);
      // A lone checkbox (the data-processing consent): ticked for Yes.
      const lone = !opts.length && !boxes.length && root.querySelector(`input[type="checkbox"][name="${CSS.escape(id)}"]`);
      if (el && (el.type === "tel" || id === "phone")) {
        await setPhone(el, value);
        flash(el);
      } else if (el && id === "address") {
        // Typed, then the place suggestion picked when one shows (it fills city / country).
        if (low(el.value) !== low(value)) {
          el.focus();
          await setValue(el, value.slice(0, 200));
          if (el.getAttribute("aria-controls") || el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete")) await choose(el, value, true);
          el.blur();
          fire(el, "blur");
        }
        flash(el);
      } else if (opts.length || boxes.length) {
        const list = opts.length ? opts : boxes;
        if (list.length === 1 && /^(y|yes|true|agree|i agree|accept)\b/i.test(value)) {
          if (!isOn(list[0])) await humanClick(clickTarget(list[0]));
        } else {
          const missed = [];
          for (const w of wants) {
            const o = pickOption(list, w, id);
            if (!o) missed.push(w);
            else if (!isOn(o)) {
              await humanClick(clickTarget(o));
              await sleep(150);
              // Still off (the click missed the input): click the hidden input itself.
              if (!isOn(o)) {
                const inp = o instanceof HTMLInputElement ? o : o.querySelector("input");
                if (inp) inp.click();
              }
            }
          }
          if (missed.length) reason = `no option matches "${missed.join('", "')}"`;
        }
        if (!reason) flash(list[0]);
      } else if (lone) {
        const yes = /^(y|yes|true|agree|i agree|accept)\b/i.test(value);
        if (yes !== lone.checked) await humanClick(lone.closest("label") || lone);
        flash(lone);
      } else if (select) {
        const o = [...select.options].find((x) => low(x.text) === low(value)) || [...select.options].find((x) => low(x.text).includes(low(value)));
        if (!o) reason = `no option matches "${value}"`;
        else if (select.value !== o.value) await setValue(select, o.text);
        if (!reason) flash(select);
      } else if (combo && (combo !== el || /combobox|listbox/.test(`${el.getAttribute("role")} ${el.getAttribute("aria-haspopup")}`))) {
        // "How did you hear about us?": any option will do when the answer is not one of them.
        const anyOk = a.kind !== "multi" && SOURCE_Q.test(label);
        for (const w of wants) if ((reason = await choose(combo, w, false, anyOk))) break;
        if (!reason) flash(combo);
      } else if (el) {
        if (el.value !== value) {
          el.focus();
          const v = el.type === "number" ? (value.replace(/[^\d.]/g, "").match(/\d+(\.\d+)?/) || [""])[0] || value : value;
          await setValue(el, el.maxLength > 0 ? v.slice(0, el.maxLength) : v);
          el.blur();
          fire(el, "blur");
        }
        flash(el);
      } else reason = "field not found in the form";
    } catch (e) {
      reason = e.message;
    }
    if (reason) report.failed.push(`${label}: ${reason}`);
    else report.filled.push(label);
  }

  // A required upload still empty (RevStar's "Photo"; a document Fill has no file for): the browser
  // won't send the form ("Please select a file."), so it is said here, before any Submit.
  for (const input of root.querySelectorAll('input[type="file"][required]')) {
    if (uploaded(input)) continue;
    const name = uploadLabel(input) || clean(uploadBox(input).innerText).split(/\n/)[0].slice(0, 80) || "A file upload";
    if (!report.failed.some((x) => x.startsWith(`${name}:`))) report.failed.push(`${name}: a required upload Fill has no file for: attach it on the page`);
  }

  if (!report.filled.length && !report.attached) {
    return { ...report, ok: false, error: report.failed.length ? `Nothing was filled: ${report.failed.join("; ")}` : "Nothing to fill: get the form answers first." };
  }
  return report;
}
