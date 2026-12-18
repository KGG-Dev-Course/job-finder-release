// Careers Page (Manatal): its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

// ---- Careers Page (Manatal's career pages) ----
// careers-page.com/<company>/job/<job id> (job page) and …/apply (its form). Job ids are per company
// (the same id under another company is not found) and their case matters (a lower-case id is not found).
const CP_JOB_RE = /^https?:\/\/(?:www\.)?careers-page\.com\/([a-z0-9][a-z0-9_-]*)\/job\/([A-Za-z0-9]{4,})(?:\/apply)?\/?(?=[?#]|$)/i;
/** careerspage/<company>/<job id> for the job page and its form. */
function careersPageKey(url) {
  const m = String(url || "").match(CP_JOB_RE);
  return m ? `careerspage/${m[1].toLowerCase()}/${m[2]}` : "";
}

export default {
  id: "careerspage",
  name: "Careers Page",
  home: "https://careers-page.com/",
  // Manatal's career pages: careers-page.com/<company>/job/<job id> (job page, its "Apply for
  // Position" button) and …/apply (the application form), also with www.
  match: (url) => /^https:\/\/(www\.)?careers-page\.com\/[a-z0-9][a-z0-9_-]*\/job\/[A-Za-z0-9]{4,}(\/apply)?\/?([?#]|$)/i.test(url || ""),
  jobKey: careersPageKey,
  jobHint: "Open a Careers Page job page (or its application form), e.g. https://careers-page.com/grit-empowerment/job/93VV9RWY.",
  formHint: "Open the job on the tab (its job page or its /apply form): the form is read from Manatal's own data. Fill opens the form (Apply for Position) when the tab is on the job page.",
  readJob: readCareersPageJob,
  grabNote: (r) => (r.extra?.attachments?.length ? `This form also asks for ${r.extra.attachments.join(", ")}: attach it on the page yourself.` : ""),
  questions: "page",
  // Nothing for AI to write apart from the form: a Cover Letter box is one of its questions.
  write: [],
  fill: fillCareersPageApply,
  // Fill gets the resume's jobs and schools (Job Finder's /api/fill/history) for the form's
  // Experience and Education sections.
  history: true,
  // Its Apply button checks the form in the page's own app: read there (errors, "Thank you…").
  submitForm: submitCareersPage,
  mainFrame: true,
  applyHint: "Check every field of the form (Experience and Education come from your resume, the terms box is ticked), then click Apply there.",
};

// ======================= Careers Page (Manatal) =======================

/**
 * Careers Page job page, careers-page.com/<company>/job/<job id>, or its application form (…/apply)
 * (runs in the page). These are Manatal's career pages. The job is read from the job page: its
 * JobPosting data (ld+json) and its description block; on the form, the job page is fetched (same
 * site). The form is a Vue app built from Manatal's API (/api/v1.0/jobs/<number>/application-form/,
 * the number is in the form page's script): read from the app when the form is on the tab, else from
 * that API (on the job page, the form page is fetched for the number). Questions are keyed
 * "cp.<field id>" (the page's boxes are #field<id>, name="<id>"). The resume is the resumeUpload;
 * Experience and Education sections are filled from the resume's entries (the site's `history`);
 * other attachments are left to you (extra.attachments).
 */
export async function readCareersPageJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ﻿]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = (s) => clean(s).replace(/\s+/g, " ");

  /** HTML -> plain text with headings, paragraphs and "• " list items. */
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
        if (n.nodeType !== 1 || /^(SCRIPT|STYLE)$/.test(n.tagName) || hiddenEl(n)) continue;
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
  const words = (s) => line(String(s || "").replace(/[-_]+/g, " ").toLowerCase()).replace(/\b\w/g, (c) => c.toUpperCase());

  const m = location.pathname.match(/^\/([^/?#]+)\/job\/([A-Za-z0-9]+)/);
  const slug = m ? decodeURIComponent(m[1]) : "";
  const jobPath = m ? `/${m[1]}/job/${m[2]}` : "";
  const url = jobPath ? `${location.origin}${jobPath}` : location.href.split(/[?#]/)[0];
  const onForm = /\/apply\/?$/i.test(location.pathname);

  const getText = async (path) => {
    const res = await fetch(path, { credentials: "include" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  };
  const getJson = async (path) => {
    const res = await fetch(path, { credentials: "include", headers: { accept: "application/json" } });
    // Manatal's AWS firewall may ask the browser to prove itself first (the form page shows it).
    if (res.headers.get("x-amzn-waf-action") === "challenge") throw new Error("the site asks for a browser check: reload the page, then try again");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  // ---- the job page: this one, or fetched from the form ----
  let jobDoc = onForm ? null : document;
  let fetchError = "";
  if (!jobDoc && jobPath) {
    try {
      jobDoc = new DOMParser().parseFromString(await getText(jobPath), "text/html");
    } catch (e) {
      fetchError = String(e?.message || e);
    }
  }
  const page = jobDoc || document; // the form page has the banner (title, location) too
  let ld = null;
  for (const s of jobDoc ? jobDoc.querySelectorAll('script[type="application/ld+json"]') : []) {
    try {
      const j = JSON.parse(s.textContent);
      ld = (Array.isArray(j) ? j : [j]).find((x) => x?.["@type"] === "JobPosting") || null;
      if (ld) break;
    } catch {
      // not JSON
    }
  }

  // "Business Development Specialist - Grit Empowerment | Career Page"
  const titleParts = String(page.title || document.title || "").replace(/\s*\|\s*Career Page\s*$/i, "").split(" - ");
  const brand = page.querySelector(".navbar-brand");
  const company =
    line(ld?.hiringOrganization?.name) || line(brand?.textContent) || line(brand?.querySelector("img")?.alt) || (titleParts.length > 1 ? line(titleParts.at(-1)) : "") || words(slug);
  let jobTitle = line(ld?.title) || line(page.querySelector(".banner h1")?.textContent) || line(titleParts.length > 1 ? titleParts.slice(0, -1).join(" - ") : titleParts[0]);

  // The banner's facts under the title (location, and pay / type when the company shows them), by icon.
  const facts = {};
  for (const sp of page.querySelectorAll(".banner span")) {
    if (sp.closest("a, button")) continue;
    const t = line(sp.textContent);
    if (!t) continue;
    const icon = String(sp.querySelector("i")?.className || "");
    const k = /map-marker|location/.test(icon) ? "Job location" : /money|dollar|coins|wallet|salary/.test(icon) ? "Pay" : /briefcase|clock/.test(icon) ? "Employment" : /building|sitemap|users/.test(icon) ? "Department" : "Also";
    facts[k] = facts[k] ? `${facts[k]} | ${t}` : t;
  }
  const places = (Array.isArray(ld?.jobLocation) ? ld.jobLocation : ld?.jobLocation ? [ld.jobLocation] : [])
    .map((p) => [p?.address?.addressLocality, p?.address?.addressRegion, p?.address?.addressCountry].map(line).filter(Boolean).join(", "))
    .filter(Boolean);
  const sal = ld?.baseSalary;
  const sv = sal?.value && typeof sal.value === "object" ? sal.value : { value: sal?.value };
  const amount = (x) => (x == null || x === "" ? "" : Number.isFinite(Number(x)) ? Number(x).toLocaleString("en-US") : line(x));
  const payLd = sal ? `${[amount(sv.minValue), amount(sv.maxValue)].filter(Boolean).join(" – ") || amount(sv.value)} ${line(sal.currency)} ${sv.unitText ? `(${words(sv.unitText)})` : ""}`.trim() : "";
  const types = (Array.isArray(ld?.employmentType) ? ld.employmentType : [ld?.employmentType]).filter((x) => x && !/^other$/i.test(x)).map(words);
  const day = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s || "")) ? String(s).slice(0, 10) : "");

  // ---- the description: the job page's block (with Package Details when shown), else the job data ----
  let jobDesc = "";
  let source = "";
  const block = jobDoc?.querySelector(".redactor-styles")?.parentElement;
  if (block) {
    const copy = block.cloneNode(true);
    const head = copy.querySelector("h4");
    if (head && /^about the job\b/i.test(line(head.textContent))) head.remove();
    jobDesc = htmlToText(copy.innerHTML);
    source = "Careers Page job page";
  }
  if (!jobDesc && ld?.description) {
    jobDesc = htmlToText(ld.description);
    source = "Careers Page job data";
  }
  if (!jobDesc) {
    // No job page: the selection, else this page's text.
    const selection = String(window.getSelection() || "").trim();
    jobDesc = clean(selection || shownText(document.querySelector("main")) || shownText(document.body) || "").slice(0, 30000);
    source = selection ? "your selection" : `page text (job page not read${fetchError ? `: ${fetchError}` : ""})`;
  }

  // ---- the application form ----
  const vm = document.getElementById("app")?.__vue__ || null;
  let fields = onForm && Array.isArray(vm?.formFields) && vm.formFields.length ? vm.formFields : null;
  let formError = "";
  let termsRequired = vm ? !!vm.isTCPPRequired : false;
  if (!fields && jobPath) {
    try {
      const html = onForm ? document.documentElement.innerHTML : await getText(`${jobPath}/apply`);
      const num = html.match(/\bselectedJobId\s*=\s*["'](\d+)["']/)?.[1];
      if (!vm) termsRequired = (html.match(/\bisTCPPRequired\s*=\s*["'](\w+)["']/)?.[1] || "False") !== "False";
      if (!num) throw new Error("no form on the application page");
      const r = await getJson(`/api/v1.0/jobs/${num}/application-form/`);
      fields = Array.isArray(r) ? r : null;
      if (!fields) throw new Error("the form's data was not a list");
    } catch (e) {
      formError = String(e?.message || e);
    }
  }
  // Option lists the form loads from Manatal (the app's when it has them).
  const listOf = async (name) => {
    if (Array.isArray(vm?.[name]) && vm[name].length) return vm[name];
    const path = name === "industries" ? `/api/v1.0/clients/${encodeURIComponent(slug)}/industries/` : `/api/v1.0/${name}/`;
    try {
      const r = await getJson(path);
      return Array.isArray(r) ? r : [];
    } catch {
      return [];
    }
  };
  // The page's own lists (its gettext texts) for these fields.
  const GENDER = ["Male", "Female", "Other"];
  const NOTICE = ["Immediately", ...[10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120].map((n) => `${n} days`), "120+ days"];
  const YEARS = ["No experience", ...Array.from({ length: 20 }, (_, i) => `${i + 1}+ year`)];

  const form = [];
  let resumeUpload = null;
  const attachments = [];
  const entries = [];
  const skipped = [];
  const add = (q) => form.push({ type: "", required: false, options: [], multiple: false, style: "", description: "", ...q });
  // In the order the page's template decides how a field shows (application-form's Vue template).
  for (const f of fields || []) {
    if (!f || f.id == null) continue;
    const id = `cp.${f.id}`;
    const fslug = String(f.client_field_slug || "");
    const label = line(f.label) || words(fslug) || `Question ${f.id}`;
    const required = !!f.is_required;
    const cand = f.field_type === "candidate_field";
    const ft = String(f.client_field_field_type || "");
    const rt = String(f.response_type || "");
    const choices = (Array.isArray(f.client_field_answer_choices) ? f.client_field_answer_choices : []).map(line).filter(Boolean);
    const base = { id, label, required };
    if (f.field_type === "resume") resumeUpload = { required };
    else if (f.field_type === "attachment") attachments.push(`${label}${required ? " (required)" : ""}`);
    else if (f.field_type === "educations" || f.field_type === "experiences") entries.push({ kind: f.field_type, label, required });
    else if (f.field_type === "social_media") add({ ...base, kind: "text", type: "url" });
    else if (cand && /^(current|expected)_salary$/.test(fslug))
      add({ ...base, kind: "text", type: "number", description: "The amount only (a number); Fill sets its currency and period from the answer (USD and yearly unless it says otherwise)" });
    else if (cand && fslug === "gender") add({ ...base, kind: "select", options: GENDER });
    else if (cand && fslug === "current_notice_period") add({ ...base, kind: "select", options: NOTICE });
    else if (cand && fslug === "years_of_experience") add({ ...base, kind: "select", options: YEARS });
    else if (cand && ["nationalities", "languages", "industries"].includes(fslug)) {
      const list = await listOf(fslug);
      const options = list.map((x) => line(fslug === "nationalities" ? `${x?.demonym} (${x?.common_name})` : x?.name)).filter(Boolean);
      add({ ...base, kind: "multi", multiple: true, options, description: "Choose one or more" });
    } else if (cand && ft === "dropdown") add({ ...base, kind: "select", options: choices });
    else if (cand && (ft === "multiple_select_dropdown" || ft === "checkbox")) add({ ...base, kind: "multi", multiple: true, options: choices, description: "Choose one or more" });
    else if (cand && ft === "multiple_choice") add({ ...base, kind: "select", options: choices });
    else if (rt === "char") add({ ...base, kind: "text", type: fslug === "email" ? "email" : fslug === "phone_number" ? "tel" : "" });
    else if (rt === "integer") add({ ...base, kind: "text", type: "number", description: "A number" });
    else if (rt === "boolean") add({ ...base, kind: "select", options: ["Yes", "No"], description: "A checkbox: ticked for Yes" });
    else if (rt === "longtext") add({ ...base, kind: "textarea" });
    else if (rt === "datetime") add({ ...base, kind: "text", type: "date", description: "A date (YYYY-MM-DD)" });
    else skipped.push(label);
  }

  // The company's own questions (not the candidate fields every form has), for the details.
  const questions = (fields || []).filter((f) => f?.field_type === "other" && f.label).map((f) => `${line(f.label)}${f.is_required ? " (required)" : ""}`);
  const details = [
    ["Company", company],
    ["Job location", facts["Job location"] || places.join(" | ")],
    ["Department", facts.Department],
    ["Employment", facts.Employment || types.join(", ")],
    ["Pay", facts.Pay || payLd],
    ["Also", facts.Also],
    ["Posted", day(ld?.datePosted)],
    ["Open until", day(ld?.validThrough)],
    ["Application questions", questions.join(" | ")],
    ["Application sections", entries.map((e) => `${e.label}${e.required ? " (required)" : ""}`).join(" | ")],
    ["Attachments asked", attachments.join(" | ")],
  ]
    .filter(([, v]) => v != null && String(v).trim())
    .map(([k, v]) => `${k}: ${line(v)}`)
    .join("\n");
  jobTitle ||= line(document.querySelector("h1")?.textContent);

  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : `Cannot find the job on this page${fetchError ? ` (${fetchError})` : ""}.`,
    url,
    jobTitle,
    company,
    jobDesc,
    details,
    form,
    resumeUpload,
    extra: { source, skipped, formError, entries, attachments, termsRequired },
  };
}

/**
 * Fill a Careers Page application form (runs in the page, on …/apply; on the job page it opens the
 * form instead, as its Apply for Position button does). The form is Manatal's Vue app; on Apply it
 * reads the boxes themselves (#field<id>, the radio / checkbox groups named <id>), so each answer is
 * put in its box like a person would. The resume goes into the Resume upload; the Experience and
 * Education sections get the resume's entries (form.history) when they have none; the terms box is
 * ticked. Never submits.
 *   form:  { answers: [{ id, label, kind, multiple, value }], resume: { name, type, base64 } | null,
 *            history: { work, education } | null }
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], opened, openedText, attached }.
 */
export async function fillCareersPageApply(values, labels, form = {}) {
  // Like a person (lib/human.js, installed before Fill): click the field, type key by key, pick the option.
  const human = globalThis.__jfHuman;
  const humanClick = (el) => (human ? human.click(el) : el.click());
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const low = (s) => clean(s).toLowerCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const pad = (n) => String(n).padStart(2, "0");
  const setValue = async (el, v) => {
    if (human) {
      if (v === "") return human.clear(el);
      return human.type(el, v, { blur: false });
    }
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    fire(el, "input");
    fire(el, "change");
  };
  const pick = async (sel, value) => {
    if (human) return human.pick(sel, value);
    sel.value = value;
    fire(sel, "input");
    fire(sel, "change");
  };
  const flash = (el) => {
    if (!el) return;
    const old = el.style.outline;
    el.style.outline = "2px solid #16a34a";
    setTimeout(() => (el.style.outline = old), 1500);
  };
  const best = (items, want, text) => {
    const w = low(want);
    if (!w) return null;
    return items.find((o) => text(o) === w) || items.find((o) => text(o).startsWith(w) || (text(o) && ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(text(o)))) || items.find((o) => text(o).includes(w)) || null;
  };

  // On the job page: go to the form; lib/flow.js runs this again once that page has loaded.
  if (!/\/apply\/?$/i.test(location.pathname)) {
    const m = location.pathname.match(/^\/[^/?#]+\/job\/[A-Za-z0-9]+/);
    if (!m) return { ok: false, error: "No Careers Page job on this tab. Open the job's page or its /apply form, then Fill again." };
    const href = `${location.origin}${m[0]}/apply`;
    location.assign(href);
    return { ok: true, navigated: href, opened: true, openedText: "opened the application form (Apply for Position)" };
  }

  // The form is built by the page's app from Manatal's API: wait for it.
  let vm = null;
  for (let t = 0; t < 20000; t += 250) {
    vm = document.getElementById("app")?.__vue__ || null;
    if (vm?.formFields?.length && !vm.showLoading && document.querySelector("#app form")) break;
    await sleep(250);
  }
  if (!vm?.formFields?.length) {
    return { ok: false, error: vm?.showWAFIframe ? "The page shows a browser check: pass it there, then Fill again." : "The application form didn't load: reload the page, then Fill again." };
  }
  if (vm.isApplied) return { ok: false, error: "This application was sent already (the page says Thank you)." };
  await sleep(200);
  const fieldOf = (fid) => vm.formFields.find((f) => String(f.id) === String(fid)) || null;
  const boxOf = (fid) => document.getElementById(`field${fid}`);
  const report = { ok: true, filled: [], failed: [], opened: false, openedText: "", attached: "" };

  // ---- Resume upload ----
  const resumeField = vm.formFields.find((f) => f.field_type === "resume");
  if (form.resume?.base64 && resumeField) {
    const input = boxOf(resumeField.id);
    if (!input) report.failed.push(`${resumeField.label || "Resume"}: no upload on the page`);
    else if (!input.files?.length) {
      try {
        const bytes = Uint8Array.from(atob(form.resume.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.resume.name, { type: form.resume.type }));
        input.files = dt.files;
        fire(input, "change");
        await sleep(300);
        if (vm.resumeError) report.failed.push(`${resumeField.label || "Resume"}: ${clean(vm.resumeErrorMessage) || "the page refused the file"}`);
        else report.attached = form.resume.name;
      } catch (e) {
        report.failed.push(`${resumeField.label || "Resume"}: ${e.message}`);
      }
    }
  }

  /** "$120,000 a year" -> "120000"; "95k" -> "95000"; "" when there is no number. */
  const numberOf = (v) => {
    const mm = String(v).replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(k)?(?![a-z])/i);
    if (!mm) return "";
    const n = parseFloat(mm[1]) * (mm[2] ? 1000 : 1);
    return String(Math.round(n * 100) / 100);
  };
  /** A date as the page keeps it (YYYY-MM-DD), or "". */
  const ymd = (v) => {
    const t = clean(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  /** A salary's currency and period selects (#current_currency / #current_frequency…) from the answer's words. */
  const salaryExtras = async (kind, value, amount) => {
    const cur = document.getElementById(`${kind}_currency`);
    const per = document.getElementById(`${kind}_frequency`);
    const list = Array.isArray(vm.currencies) ? vm.currencies : [];
    const codes = new Set(list.map((c) => String(c.code || "").toUpperCase()));
    const code =
      // A code as written ("USD"), not any three letters of a word ("all" is not Albanian lek).
      (String(value).match(/\b[A-Z]{3}\b/g) || []).find((c) => codes.has(c)) ||
      (/€/.test(value) ? "EUR" : /£/.test(value) ? "GBP" : /₹/.test(value) ? "INR" : /¥/.test(value) ? "JPY" : "USD");
    const c = list.find((x) => String(x.code || "").toUpperCase() === code);
    if (cur && c) await pick(cur, String(c.id));
    const n = Number(amount) || 0;
    const t = low(value);
    const period = /\b(hour|hr|hourly)\b|\/\s*h(ou)?r\b/.test(t) ? "hour" : /\b(day|daily)\b/.test(t) ? "day" : /\b(week|weekly)\b/.test(t) ? "week" : /\b(month|monthly|mo)\b/.test(t) ? "month" : /\b(year|yearly|annual(ly)?|yr|p\.?a\.?)\b/.test(t) ? "year" : n && n < 500 ? "hour" : "year";
    if (per && [...per.options].some((o) => o.value === period)) await pick(per, period);
    return `${c ? c.code : "currency not set"}, ${period}ly`.replace("dayly", "daily");
  };

  for (const a of Array.isArray(form.answers) ? form.answers : []) {
    const value = String(a.value ?? "").trim();
    if (!value) continue;
    const label = a.label || a.id;
    const fid = String(a.id || "").replace(/^cp\./, "");
    let reason = null;
    let note = "";
    try {
      const f = fieldOf(fid);
      const el = boxOf(fid);
      const ft = String(f?.client_field_field_type || "");
      const cand = f?.field_type === "candidate_field";
      const wants = a.kind === "multi" || a.multiple ? value.split(/\s*\|\s*/).filter(Boolean) : [value];
      if (!f) reason = "field not on the form";
      else if (cand && (ft === "multiple_choice" || ft === "checkbox")) {
        // Radio buttons / checkboxes named by the field's id, each valued by its answer's text.
        const boxes = [...document.querySelectorAll(`#app input[name="${CSS.escape(fid)}"]`)];
        const text = (i) => low(i.value);
        for (const w of ft === "checkbox" ? wants : [value]) {
          const b = best(boxes, w, text);
          if (!b) reason = `no option matches "${w}"`;
          else if (!b.checked) await humanClick(b);
        }
        if (!reason) flash(boxes[0]?.closest("ul"));
        if (!reason && wants.some((w) => /^other$/i.test(w))) note = " (Other ticked: type what it is in its box on the page)";
      } else if (!el) reason = "field not found on the page";
      else if (el.tagName === "SELECT" && el.multiple) {
        // A Select2 list (nationalities, languages, industries, multi-select): its options may load later.
        for (let i = 0; i < 20 && !el.options.length; i++) await sleep(250);
        const opts = [...el.options];
        const picks = [];
        for (const w of wants) {
          const o = best(opts, w, (x) => low(x.textContent));
          if (o) picks.push(o);
          else reason = `no option matches "${w}"`;
        }
        if (picks.length) {
          for (const o of picks) o.selected = true;
          if (window.jQuery) window.jQuery(el).trigger("change");
          else fire(el, "change");
          flash(el.nextElementSibling || el);
          // Some of them: the ones found are picked, the rest said.
          if (reason) {
            note = ` (${reason})`;
            reason = null;
          }
        }
      } else if (el.tagName === "SELECT") {
        const opts = [...el.options].filter((o) => o.value !== "");
        const o = best(opts, value, (x) => low(x.textContent));
        if (!o) reason = `no option matches "${value}"`;
        else {
          await pick(el, o.value);
          flash(el);
        }
      } else if (el.type === "checkbox") {
        // A Yes / No question shown as one box: ticked for Yes.
        const want = /^(y|yes|true|agree|i agree)\b/i.test(value);
        if (el.checked !== want) await humanClick(el);
        flash(el);
      } else if (el.classList.contains("datetimefield")) {
        const d = ymd(value);
        if (!d) reason = `not a date: "${value}"`;
        else {
          if (el._flatpickr) el._flatpickr.setDate(d, true);
          else await setValue(el, d);
          flash(el);
        }
      } else {
        const v = el.type === "number" ? numberOf(value) : value;
        if (!v) reason = `not a number: "${value}"`;
        else {
          if (el.value !== v) {
            el.focus();
            await setValue(el, el.maxLength > 0 ? v.slice(0, el.maxLength) : v);
            el.blur();
          }
          flash(el);
          const sal = cand && String(f.client_field_slug || "").match(/^(current|expected)_salary$/);
          if (sal) note = ` (${await salaryExtras(sal[1], value, v)})`;
        }
      }
    } catch (e) {
      reason = e.message;
    }
    if (reason) report.failed.push(`${label}: ${reason}`);
    else report.filled.push(`${label}${note}`);
  }

  // ---- Experience and Education: the resume's entries, when the section has none yet ----
  const H = form.history && typeof form.history === "object" ? form.history : {};
  const dayOf = (d) => (d?.year ? `${d.year}-${pad(d.month || 1)}-01` : "");
  const work = vm.formFields.find((f) => f.field_type === "experiences");
  if (work && Array.isArray(vm.experiences)) {
    const name = work.label || "Experience";
    if (vm.experiences.length) report.filled.push(`${name}: kept the ${vm.experiences.length} entr${vm.experiences.length === 1 ? "y" : "ies"} on the form`);
    else {
      let n = 0;
      for (const w of (Array.isArray(H.work) ? H.work : []).slice(0, 8)) {
        if (!clean(w?.title) || !clean(w?.company)) continue;
        const start = dayOf(w.from);
        const end = w.current ? "" : dayOf(w.to);
        vm.experiences.push({
          title: clean(w.title).slice(0, 255),
          employer: clean(w.company).slice(0, 255),
          title_error: false,
          employer_error: false,
          salary_error: false,
          salary: "",
          currency_code: "",
          frequency: "",
          start_at: start,
          end_at: end,
          started_at: start,
          ended_at: end,
          is_current_employer: !!w.current,
          location: clean(w.location),
          description: String(w.description || "").trim(),
          status: 1,
        });
        n++;
      }
      if (n) {
        vm.sortExperience?.();
        report.filled.push(`${name}: ${n} entr${n === 1 ? "y" : "ies"} from your resume`);
      } else if (work.is_required) report.failed.push(`${name}: no job with a title and company in your resume: add one on the page (Add Experience)`);
    }
  }
  const school = vm.formFields.find((f) => f.field_type === "educations");
  if (school && Array.isArray(vm.educations)) {
    const name = school.label || "Education";
    const types = Array.isArray(vm.degreetypes) ? vm.degreetypes : [];
    const typeOf = (re) => types.find((x) => re.test(low(x))) || "";
    // The page's list: High School diploma, Associate's / Bachelor's / Master's Degree, Docterate.
    const degreeOf = (d) => {
      const t = low(d);
      if (/\b(ph\.?\s?d|doctor|doctorate|d\.?phil)\b/.test(t)) return typeOf(/doct|docter/);
      if (/\b(master|m\.?\s?s\.?c?|m\.?\s?a|mba|m\.?\s?eng|m\.?\s?tech|ms|msc|meng|mtech)\b/.test(t)) return typeOf(/master/);
      if (/\b(bachelor|b\.?\s?s\.?c?|b\.?\s?a|b\.?\s?eng|b\.?\s?tech|b\.?\s?e|bs|bsc|beng|btech|undergraduate)\b/.test(t)) return typeOf(/bachelor/);
      if (/\bassociate/.test(t)) return typeOf(/associate/);
      if (/high school|secondary|\bged\b|diploma/.test(t)) return typeOf(/high school/);
      return "";
    };
    if (vm.educations.length) report.filled.push(`${name}: kept the ${vm.educations.length} entr${vm.educations.length === 1 ? "y" : "ies"} on the form`);
    else {
      let n = 0;
      const unknown = [];
      for (const e of (Array.isArray(H.education) ? H.education : []).slice(0, 4)) {
        if (!clean(e?.school)) continue;
        const degree = degreeOf(e.degree);
        if (!degree) {
          unknown.push(clean(e.degree) || clean(e.school));
          continue;
        }
        const start = dayOf(e.from);
        const end = start ? dayOf(e.to) : "";
        vm.educations.push({
          school: clean(e.school).slice(0, 255),
          school_error: false,
          degree_name: degree,
          degree_name_error: false,
          specialization: clean(e.field),
          start_at: start,
          end_at: end,
          started_at: start,
          ended_at: end,
          final_grade: "",
          score_type: "",
          location: "",
          description: "",
          status: 1,
        });
        n++;
      }
      // A school whose degree isn't on the page's list (a certificate…) is left out: only a problem
      // when the section is required and nothing could be added.
      const left = unknown.length ? ` (left out, no degree of the page's list: ${unknown.join(", ")})` : "";
      if (n) {
        vm.sortEducations?.();
        report.filled.push(`${name}: ${n} entr${n === 1 ? "y" : "ies"} from your resume${left}`);
      } else if (school.is_required) report.failed.push(`${name}: no school in your resume with a degree of the page's list${left}: add one on the page (Add Education)`);
    }
  }

  // ---- Attachments Fill doesn't add ----
  for (const f of vm.formFields.filter((x) => x.field_type === "attachment" && x.is_required)) {
    if (!boxOf(f.id)?.files?.length) report.failed.push(`${f.label || "Attachment"}: attach it on the page`);
  }

  // ---- The terms and privacy policy box (required by the company) ----
  if (vm.isTCPPRequired && !vm.terms_and_condition) {
    const box = document.querySelector('#app input[name="terms_and_condition"]');
    if (box && !box.checked) await humanClick(box);
    if (!vm.terms_and_condition) vm.terms_and_condition = true;
    if (box && !box.checked) box.checked = true;
    flash(box?.parentElement);
    report.filled.push("Agreed: terms and conditions & privacy policy");
  }

  if (!report.filled.length && !report.attached) {
    return { ...report, ok: false, error: report.failed.length ? `Nothing was filled: ${report.failed.join("; ")}` : "Nothing to fill: get the form answers first." };
  }
  return report;
}

/**
 * Submit a Careers Page application (runs in the page): clicks Apply, then waits for the page's app
 * to show its "Thank you for your application!" (it checks the form first, uploads the files, then
 * sends it). The page's own checks show as small red notes under the fields, which the generic Submit
 * doesn't know.
 * mode "submit" -> { ok, clicked, already?, error? }; "state" -> { ok } (the confirmation shows).
 */
export async function submitCareersPage(root, mode = "submit") {
  const human = globalThis.__jfHuman;
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const vm = document.getElementById("app")?.__vue__ || null;
  const confirmed = () =>
    !!vm?.isApplied || /thank you for your application|application was successfully submitted/i.test(document.getElementById("app")?.innerText || "");
  if (mode === "state") return { ok: confirmed() };
  if (!vm) return { ok: false, error: "No Careers Page application form on this tab: open the job's /apply page." };
  if (confirmed()) return { ok: true, already: true, clicked: "Apply (it was sent already)" };

  /** The page's notes under the fields ("Full Name: This field is required."). */
  const pageErrors = () =>
    [
      ...new Set(
        [...document.querySelectorAll("#app small.text-danger")]
          .filter(shown)
          .map((el) => {
            const t = clean(el.textContent);
            if (!t) return "";
            if (el.closest(".form-group") === null && document.querySelector('#app input[name="terms_and_condition"]')?.closest("div")?.contains(el)) return `Terms and conditions: ${t}`;
            const lab = clean(el.closest(".form-group")?.querySelector("label")?.textContent).replace(/\s*:?\s*\*?\s*$/, "");
            return lab && !t.includes(lab) ? `${lab}: ${t}` : t;
          })
          .filter(Boolean),
      ),
    ].slice(0, 6);
  const shows = (errs) => `The form shows: ${errs.map((e) => e.replace(/\.$/, "")).join("; ")}.`;

  const btn = document.getElementById("submit-id-submit") || [...document.querySelectorAll('#app button[type="submit"]')].find(shown) || null;
  if (!btn) return { ok: false, error: "No Apply button on this page: open the job's application form." };
  for (let t = 0; t < 30000 && vm.formSubmitLoading; t += 500) await sleep(500);
  // An error of an earlier Apply stays until the page sets another: not this one's.
  vm.submittionError = "";
  if (human) await human.click(btn);
  else {
    btn.scrollIntoView({ block: "center" });
    btn.click();
  }
  for (let t = 0; t < 90000; t += 500) {
    await sleep(500);
    if (confirmed()) return { ok: true, clicked: "Apply" };
    if (vm.formSubmitLoading) continue; // uploading the files, then sending
    if (clean(vm.submittionError)) return { ok: false, clicked: "Apply", error: `Careers Page says: ${clean(vm.submittionError)}` };
    const errs = pageErrors();
    if (t >= 1000 && errs.length) return { ok: false, clicked: "Apply", error: shows(errs) };
    if (t >= 5000) break; // not checking, not sending, no note: the click didn't take
  }
  if (confirmed()) return { ok: true, clicked: "Apply" };
  const errs = pageErrors();
  return {
    ok: false,
    clicked: "Apply",
    error: errs.length ? shows(errs) : "Careers Page didn't confirm the application. Check the page; once it is sent, click Applied yourself.",
  };
}
