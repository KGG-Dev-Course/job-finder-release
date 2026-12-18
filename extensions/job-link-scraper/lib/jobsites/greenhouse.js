// Greenhouse: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { keyBy } from "./keys.js";

export default {
  id: "greenhouse",
  name: "Greenhouse",
  home: "https://job-boards.greenhouse.io/",
  // job-boards.greenhouse.io/<company>/jobs/<id>, the embed form (/embed/job_app?for=<company>&token=<id>),
  // the EU boards and the old boards.greenhouse.io addresses.
  match: (url) =>
    /^https:\/\/(job-boards|boards)(\.eu)?\.greenhouse\.io\/([^/?#]+\/jobs\/\d+|embed\/job_app\?(.*&)?token=\d+)/i.test(url || ""),
  // The same job on its job page and its embedded form (?token=<id>).
  jobKey: keyBy("greenhouse/jobs", /^https?:\/\/(?:[^/]*\.)?greenhouse\.io\/(?:[^?#]*\/jobs\/(\d+)|embed\/job_app\?(?:[^#]*&)?token=(\d+))/i),
  jobHint:
    "Open a Greenhouse job page, e.g. https://job-boards.greenhouse.io/extend/jobs/6265688004 or https://job-boards.greenhouse.io/embed/job_app?for=extend&token=6265688004.",
  formHint: "Open the job on the tab (its job page or its application form): the form is read from the page's data.",
  readJob: readGreenhouseJob,
  questions: "page",
  // Nothing for AI to write: the form fields are the application (no cover letter).
  write: [],
  fill: fillGreenhouseApply,
  // The resume's schools: the Education entries' empty start / end dates are filled from them.
  history: "page",
  applyHint: "Check every field of the Greenhouse form (and the voluntary questions at the end), then click Submit there.",
};

// ======================= Greenhouse =======================

/**
 * Greenhouse job page or embedded application form (runs in the page). Both are Remix pages
 * whose loader data (window.__remixContext) holds the job post: title, company, the
 * description HTML, location, pay ranges and the application questions. When it is missing,
 * the job text is read from the page itself.
 */
export function readGreenhouseJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();

  /** HTML (raw, or entity-escaped as Greenhouse sometimes sends it) -> plain text. */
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
    let src = String(html || "");
    if (/^\s*&lt;/.test(src)) src = new DOMParser().parseFromString(src, "text/html").documentElement.textContent || "";
    const doc = new DOMParser().parseFromString(`<body>${src}</body>`, "text/html");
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

  const params = new URLSearchParams(location.search);
  const board = params.get("for") || (location.pathname.match(/^\/([^/]+)\/jobs\//) || [])[1] || "";

  let ctx = null;
  try {
    ctx = window.__remixContext;
  } catch {
    /* none */
  }
  const loaders = Object.values(ctx?.state?.loaderData || {});
  const data = loaders.find((v) => v && typeof v === "object" && v.jobPost && typeof v.jobPost === "object");
  const post = data?.jobPost;

  if (post && (post.content || post.title)) {
    // Standard contact / file questions say nothing about the job; the others do.
    const STANDARD = /^(first_name|last_name|preferred_name|email|phone|resume|resume_text|cover_letter|cover_letter_text|location)$/;
    const questions = (Array.isArray(post.questions) ? post.questions : [])
      .filter((q) => (q?.fields || []).some((f) => !STANDARD.test(f?.name || "")))
      .map((q) => `${clean(q.label)}${q.required ? " (required)" : ""}`)
      .filter(Boolean);
    const pay = (Array.isArray(post.pay_ranges) ? post.pay_ranges : [])
      .map((p) =>
        typeof p === "string"
          ? p
          : [p?.title, [p?.min, p?.max].filter(Boolean).join(" - "), p?.currency_type, p?.blurb && htmlToText(p.blurb)].filter(Boolean).join(" ")
      )
      .filter(Boolean);
    const company = clean(post.company_name || board);
    const details = [
      ["Company", company],
      ["Job location", post.job_post_location],
      ["Employment", post.employment && post.employment !== "hidden" ? post.employment : ""],
      ["Pay", pay.join(" | ")],
      ["Posted", String(post.published_at || "").slice(0, 10)],
      ["Application deadline", post.application_deadline],
      ["Application questions", questions.join(" | ")],
    ]
      .filter(([, v]) => v != null && String(v).trim())
      .map(([k, v]) => `${k}: ${clean(v)}`)
      .join("\n");
    // The application form's questions (contact details, links, screening questions), for the
    // panel's "Form fields": [{ id, label, kind, type, required, options, multiple }]. The resume
    // upload is handled on its own (Fill attaches the resume); the cover letter is left empty unless
    // the form requires it (then Fill attaches one written for the job: Submit fails without it).
    const KIND = { input_text: "text", textarea: "textarea", multi_value_single_select: "select", multi_value_multi_select: "multi" };
    const form = [];
    let resumeUpload = null;
    let coverLetterUpload = null;
    for (const q of Array.isArray(post.questions) ? post.questions : []) {
      for (const f of Array.isArray(q?.fields) ? q.fields : []) {
        const name = String(f?.name || "");
        if (!name) continue;
        if (name === "resume") resumeUpload = { required: !!q.required };
        if (name === "cover_letter") coverLetterUpload = { required: !!q.required };
        if (/^(resume|resume_text|cover_letter|cover_letter_text)$/.test(name) || !KIND[f.type]) continue;
        const options = (Array.isArray(f.values) ? f.values : []).map((v) => clean(v?.label)).filter(Boolean);
        form.push({
          id: name,
          label: clean(q.label) || name,
          kind: KIND[f.type],
          type: name === "email" ? "email" : name === "phone" ? "tel" : "",
          required: !!q.required,
          options,
          multiple: f.type === "multi_value_multi_select",
          style: q.multi_select_style || "",
          description: htmlToText(q.description).slice(0, 300),
        });
      }
    }
    /** The option labels of a react-select dropdown on the page (from its React component). */
    const selectOptions = (input) => {
      try {
        const key = Object.keys(input).find((k) => k.startsWith("__reactFiber"));
        let f = key && input[key];
        for (let n = 0; f && n < 60; n++, f = f.return) {
          const s = f.stateNode;
          if (s && typeof s.selectOption === "function" && Array.isArray(s.props?.options)) return s.props.options.map((o) => clean(o?.label)).filter(Boolean);
        }
      } catch {
        /* no options: typed on Fill */
      }
      return [];
    };
    const labelFor = (id) => clean(document.getElementById(`${id}-label`)?.textContent).replace(/\*$/, "").trim();

    // The phone's Country dropdown ("United States +1"…) is part of the Phone widget, not one of
    // the questions: its options come from the react-select component itself.
    const country = document.querySelector('.phone-input input#country[role="combobox"]');
    if (country && !form.some((q) => q.id === "country")) {
      const options = selectOptions(country);
      const phoneAt = form.findIndex((q) => q.id === "phone");
      form.splice(phoneAt >= 0 ? phoneAt : form.length, 0, {
        id: "country",
        // Not "phone": the profile would read it as the phone number.
        label: "Country (dial code)",
        kind: options.length ? "select" : "text",
        type: "",
        required: country.getAttribute("aria-required") === "true",
        options,
        multiple: false,
        style: "",
        description: "The country of the phone number",
      });
    }

    // Voluntary Self-Identification (eeoc_sections: Gender, Race, Veteran Status, Disability…).
    // The page asks race in two steps: "Are you Hispanic/Latino?" (hispanic_ethnicity) and, only
    // when that is No, "Please identify your race" (race, without Hispanic or Latino).
    const eeoQ = (id, label, options, required, description = "") =>
      form.some((q) => q.id === id) ? null : form.push({ id, label, kind: "select", type: "", required: !!required, options, multiple: false, style: "", description });
    const hispanic = document.getElementById("hispanic_ethnicity");
    for (const sec of Array.isArray(post.eeoc_sections) ? post.eeoc_sections : []) {
      for (const q of Array.isArray(sec?.questions) ? sec.questions : []) {
        for (const f of Array.isArray(q?.fields) ? q.fields : []) {
          const name = String(f?.name || "");
          if (!name || !KIND[f.type]) continue;
          const options = (Array.isArray(f.values) ? f.values : []).map((v) => clean(v?.label)).filter(Boolean);
          if (name === "race" && hispanic) {
            const yesNo = selectOptions(hispanic);
            eeoQ("hispanic_ethnicity", labelFor("hispanic_ethnicity") || "Are you Hispanic/Latino?", yesNo.length ? yesNo : ["Yes", "No", "Decline To Self Identify"], q.required);
            eeoQ("race", "Please identify your race", options.filter((o) => !/hispanic|latino/i.test(o)), false, "Asked on the page only when Hispanic/Latino is No");
          } else eeoQ(name, labelFor(name) || clean(q.label) || name, options, q.required);
        }
      }
    }
    // A company's own demographic survey (demographic_questions, e.g. "Reddit U.S. Equal Employment
    // Information": gender identity, transgender experience, sexual orientation, disability,
    // veteran, ethnicities). Each question is a react-select dropdown whose id is the question's
    // numeric id ("430"); MULTI_SELECT ones take several answers ("select up to 2 ethnicities").
    const demo = post.demographic_questions;
    for (const q of Array.isArray(demo?.questions) ? demo.questions : []) {
      const id = String(q?.id ?? "");
      const type = String(q?.answer_type?.key || "").toUpperCase();
      if (!id || !/^(SINGLE_SELECT|MULTI_SELECT)$/.test(type)) continue;
      const options = (Array.isArray(q.answer_options) ? q.answer_options : []).map((o) => clean(o?.name)).filter(Boolean);
      if (!options.length) continue;
      const label = clean(q.name) || labelFor(id) || id;
      const max = (label.match(/\bup to (\d+)\b/i) || [])[1];
      if (form.some((x) => x.id === id)) continue;
      form.push({
        id,
        label,
        kind: type === "MULTI_SELECT" ? "multi" : "select",
        type: "",
        required: !!q.required,
        options,
        multiple: type === "MULTI_SELECT",
        style: "",
        description: max ? `Choose up to ${max}` : "",
      });
    }

    // Any other self-identification dropdown on the page that the data doesn't list.
    for (const input of document.querySelectorAll('.eeoc__container input[role="combobox"][id], .demographic--container input[role="combobox"][id]')) {
      const options = selectOptions(input);
      if (!options.length || form.some((q) => q.id === input.id)) continue;
      eeoQ(input.id, labelFor(input.id) || input.id, options, input.getAttribute("aria-required") === "true");
      // A multi-select dropdown (several answers).
      if (input.closest(".select__value-container--is-multi")) Object.assign(form[form.length - 1], { kind: "multi", multiple: true });
    }

    // Lone consent checkboxes the questions don't list (the data-compliance ones, e.g.
    // gdpr_demographic_data_consent_given: "By checking this box, I consent to MongoDB collecting,
    // storing, and processing my responses to the demographic data surveys above."): one checkbox
    // with its own name, asked as a Yes-only question (ticked on Fill).
    const formRoot = document.querySelector("#application-form, form.application--form") || document;
    for (const cb of formRoot.querySelectorAll('input[type="checkbox"][name]')) {
      const name = cb.name.replace(/\[\]$/, "");
      if (!name || form.some((q) => q.id === name)) continue;
      if (formRoot.querySelectorAll(`input[type="checkbox"][name="${CSS.escape(cb.name)}"]`).length > 1) continue;
      const group = cb.closest("fieldset, [role='group']");
      if (group && group.querySelectorAll('input[type="checkbox"]').length > 1) continue;
      const label = clean(cb.labels?.[0]?.textContent || cb.getAttribute("aria-label") || "").replace(/\s*\*$/, "");
      if (!label) continue;
      form.push({
        id: name,
        label,
        kind: "select",
        type: "",
        required: cb.required || cb.getAttribute("aria-required") === "true",
        options: ["Yes"],
        multiple: false,
        style: "",
        description: "A consent checkbox: ticked for Yes",
      });
    }

    const jobDesc = [post.introduction, post.content, post.conclusion].map(htmlToText).filter(Boolean).join("\n\n");
    // The page you opened (job page or embed form), not post.public_url: that is the company's
    // own careers page (e.g. https://www.spins.com/work-at-spins/?gh_jid=…), not this tab.
    const url = location.href.split("#")[0];
    return {
      ok: !!jobDesc,
      error: jobDesc ? "" : "This job has no description.",
      url,
      jobTitle: clean(post.title),
      company,
      jobDesc,
      details,
      form,
      resumeUpload,
      coverLetterUpload,
      extra: { source: "page data" },
    };
  }

  // No page data (the site changed?): the selection, else the main content's text.
  const selection = String(window.getSelection() || "").trim();
  const main = document.querySelector(".job__description, main") || document.body;
  const text = clean(selection || shownText(main) || "");
  const title = clean(document.querySelector(".job__title h1, h1")?.textContent || document.title.replace(/^Job Application for\s+/i, "").split(" at ")[0]);
  return {
    ok: !!text,
    error: text ? "" : "Cannot find the job on this page.",
    url: location.href.split("#")[0],
    jobTitle: title,
    company: clean((document.title.match(/\bat\s+(.+)$/i) || [])[1] || board),
    jobDesc: text.slice(0, 30000),
    details: "",
    extra: { source: selection ? "your selection" : "page text (job data not found)" },
  };
}


/**
 * Fill a Greenhouse application form (runs in the page). Never submits. `values` is unused
 * (Greenhouse has no AI-written text: the cover letter is left empty unless the form requires it).
 *   form:    { answers: [{ id, label, kind, multiple, value }], resume: { name, type, base64 } | null,
 *              coverLetter: { name, type, base64 } | null, history: { education } | null }
 *            Each answer goes into the form field with that id: text boxes, react-select
 *            dropdowns (typed, then the matching option is clicked) and checkbox groups. The
 *            resume (and a required cover letter) is attached to its upload when it is still empty.
 *            Empty Education entries are filled from the resume's schools.
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], opened, openedText, attached, attachedCoverLetter }.
 */
export async function fillGreenhouseApply(values, labels, form = {}) {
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
  const flash = (el) => {
    const box = el.closest(".field-wrapper, .select__container, .input-wrapper, fieldset") || el;
    const old = box.style.outline;
    box.style.outline = "2px solid #16a34a";
    setTimeout(() => (box.style.outline = old), 1500);
  };
  const byId = (id) => document.getElementById(id) || document.querySelector(`[name="${CSS.escape(id)}"], [name="${CSS.escape(id)}[]"]`);

  /**
   * After attaching a file to `input`: wait until Greenhouse shows it uploaded (its upload box shows
   * the file name, or a remove button, and no progress bar / "Uploading…"). The box re-renders, so
   * it is looked up each time. Returns { ok } or { ok: false, error }.
   */
  const waitForUpload = async (input, fileName, timeout = 90000) => {
    const id = input.id || "resume";
    const boxOf = () =>
      document.querySelector(`[aria-labelledby="upload-label-${CSS.escape(id)}"]`) ||
      (input.isConnected ? input.closest('.file-upload, [role="group"], .field-wrapper, fieldset') || input.parentElement : null);
    const base = low(fileName).replace(/\.[a-z0-9]+$/, "");
    const busy = (box) =>
      !!box.querySelector('[role="progressbar"], [aria-busy="true"], .progress, [class*="progress" i], [class*="spinner" i], [class*="loading" i]') ||
      /\buploading\b|\bprocessing\b/i.test(box.innerText || "");
    const shown = (box) => {
      const t = low(box.innerText);
      return (!!base && t.includes(base)) || [...box.querySelectorAll("button, [role=button]")].some((b) => /remove|delete/i.test(`${b.getAttribute("aria-label") || ""} ${b.textContent || ""}`));
    };
    const failed = (box) => {
      const err = [...box.querySelectorAll('[role="alert"], .error, [class*="error" i], .helper-text--error')].map((e) => clean(e.textContent)).find(Boolean);
      return err || (/\b(upload failed|could not upload|too large|exceeds|not supported|invalid file)\b/i.test(box.innerText || "") ? clean(box.innerText).slice(0, 160) : "");
    };
    const start = Date.now();
    await sleep(400);
    while (Date.now() - start < timeout) {
      const box = boxOf();
      if (box) {
        const err = failed(box);
        if (err) return { ok: false, error: `upload failed: ${err}` };
        // Done: the file shows and nothing is busy any more (a moment later, as React settles).
        if (!busy(box) && shown(box)) {
          await sleep(500);
          const again = boxOf();
          if (again && !busy(again) && shown(again)) return { ok: true };
        }
      }
      await sleep(250);
    }
    return { ok: false, error: `the upload did not finish within ${Math.round(timeout / 1000)} s (the file name never showed). Attach it on the page yourself.` };
  };

  const report = { ok: true, filled: [], failed: [], opened: false, openedText: "", attached: "", skipped: [] };
  if (!document.querySelector("#application-form, form.application--form, #first_name, #email")) {
    return { ok: false, error: "No Greenhouse application form on this page. Scroll to \"Apply for this job\" (or open the job's application form), then Fill again." };
  }

  /**
   * Attach `file` ({ name, type, base64 }) to the upload `input` when it is still empty. Greenhouse
   * uploads it right away (a progress bar, then the file name with a remove button): wait until it
   * shows the file, so the answers below (and a Submit after Fill) don't go before the upload ends.
   * Returns the file name when attached, "" when the input had a file already; throws otherwise
   * (a problem in the report, so the form is not submitted without it).
   */
  const attachFile = async (input, file) => {
    if (input.files && input.files.length) return "";
    const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], file.name, { type: file.type }));
    input.files = dt.files;
    fire(input, "input");
    fire(input, "change");
    const up = await waitForUpload(input, file.name);
    if (!up.ok) throw new Error(up.error);
    return file.name;
  };

  // ---- Resume upload ----
  if (form.resume?.base64) {
    const input = document.querySelector('input[type="file"]#resume');
    if (input) {
      try {
        report.attached = await attachFile(input, form.resume);
      } catch (e) {
        report.failed.push(`Resume/CV: ${e.message}`);
      }
    }
  }

  // ---- Cover letter upload: only sent when the form requires one (Submit fails without it) ----
  if (form.coverLetter?.base64) {
    const input = document.querySelector('input[type="file"]#cover_letter');
    if (!input) report.failed.push("Cover Letter: no upload on the page: attach it yourself");
    else {
      try {
        const name = await attachFile(input, form.coverLetter);
        if (name) report.attachedCoverLetter = name;
      } catch (e) {
        report.failed.push(`Cover Letter: ${e.message}`);
      }
    }
  }

  // ---- react-select dropdown: type the answer, click the matching option ----
  const optionsFor = (input) => {
    const listId = input.getAttribute("aria-controls");
    const list = listId && document.getElementById(listId);
    const scope = list || input.closest(".select__container, .select-shell, .select") || document;
    return [...scope.querySelectorAll('[role="option"], .select__option')].filter(visible);
  };
  const shownValue = (input) => {
    const box = input.closest(".select__container, .select-shell, .select") || input.parentElement;
    return [...(box?.querySelectorAll(".select__single-value, .select__multi-value__label") || [])].map((n) => clean(n.textContent));
  };
  const pickBest = (opts, want) => {
    const w = low(want);
    return (
      opts.find((o) => low(o.textContent) === w) ||
      opts.find((o) => low(o.textContent).startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(low(o.textContent))) ||
      opts.find((o) => low(o.textContent).includes(w)) ||
      null
    );
  };
  /** The react-select component behind a dropdown's input (needs the page's MAIN world). */
  const selectOf = (input) => {
    const key = Object.keys(input).find((k) => k.startsWith("__reactFiber"));
    let f = key && input[key];
    for (let n = 0; f && n < 60; n++, f = f.return) {
      const s = f.stateNode;
      if (s && typeof s.selectOption === "function" && s.props) return s;
    }
    return null;
  };
  const choose = async (input, want) => {
    if (shownValue(input).some((v) => low(v) === low(want))) return null; // already chosen
    // 1. Pick the option through react-select itself: synthetic key/mouse events don't open
    // Greenhouse's dropdowns, real typing does, and this does what clicking the option does.
    const sel = selectOf(input);
    if (sel) {
      const flat = (sel.props.options || []).flatMap((o) => (Array.isArray(o?.options) ? o.options : [o]));
      const labelOf = (o) => clean(typeof sel.getOptionLabel === "function" ? sel.getOptionLabel(o) : o?.label);
      const w = low(want);
      const pick =
        flat.find((o) => low(labelOf(o)) === w) ||
        flat.find((o) => low(labelOf(o)).startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(low(labelOf(o)))) ||
        flat.find((o) => low(labelOf(o)).includes(w));
      if (flat.length && !pick) return `no option matches "${want}"`;
      if (pick) {
        sel.selectOption(pick);
        await sleep(120);
        return null;
      }
      // No options yet (loaded as you type): type it below.
    }
    // 2. Type the answer and click the matching option.
    input.focus();
    // Type the start of the answer: the list filters to it.
    await setValue(input, String(want).slice(0, 40));
    let opt = null;
    for (let i = 0; i < 25 && !opt; i++) {
      await sleep(120);
      opt = pickBest(optionsFor(input), want);
    }
    if (!opt) {
      // Nothing for the typed text: open the full list and look there.
      await setValue(input, "");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true, cancelable: true }));
      for (let i = 0; i < 15 && !opt; i++) {
        await sleep(120);
        opt = pickBest(optionsFor(input), want);
      }
    }
    if (!opt) {
      await setValue(input, "");
      input.blur();
      return `no option matches "${want}"`;
    }
    for (const type of ["mousedown", "mouseup", "click"]) opt.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    await sleep(150);
    input.blur();
    return null;
  };

  // ---- checkbox group (a multi-select shown as checkboxes) ----
  const checkboxes = (id, el) => {
    const box = (el && el.closest("fieldset, .field-wrapper, [role='group']")) || document.querySelector(`[aria-labelledby="${CSS.escape(id)}-label"]`);
    return box ? [...box.querySelectorAll('input[type="checkbox"]')] : [];
  };
  const boxLabel = (cb) => clean(cb.labels?.[0]?.textContent || cb.closest("label")?.textContent || cb.getAttribute("aria-label") || cb.value);

  /**
   * A field the data names one way and the page another: Greenhouse's "Candidate Location" is
   * `location` in the data and a city search box `#candidate-location` on the page. Then by its
   * label: the <label> with the question's text, its input.
   */
  const ALIASES = { location: ["candidate-location", "candidate_location", "job_application_location", "auto_complete_input"] };
  const fieldOf = (a) => {
    const direct = byId(a.id);
    if (direct) return direct;
    for (const id of ALIASES[a.id] || []) {
      const el = byId(id);
      if (el) return el;
    }
    const want = low(a.label).replace(/\s*\*$/, "");
    if (!want) return null;
    for (const l of document.querySelectorAll("label")) {
      if (low(l.textContent).replace(/\s*\*$/, "").trim() !== want) continue;
      const el = (l.htmlFor && document.getElementById(l.htmlFor)) || l.querySelector("input, textarea, select") ||
        l.closest(".field-wrapper, .input-wrapper, fieldset")?.querySelector('input:not([type="hidden"]):not([type="file"]), textarea, select');
      if (el) return el;
    }
    // The location box under another label ("Location (City)", "Current location"…).
    if (a.id === "location" || /\blocation\b/.test(want)) {
      const box = document.querySelector('input[id*="location" i][role="combobox"], input[id*="location" i][aria-autocomplete], input[name*="location" i]:not([type="hidden"])');
      if (box) return box;
    }
    return null;
  };
  const isLocation = (a, el) => a.id === "location" || /location/i.test(el?.id || "");
  /**
   * The location search box: type the location (then just the city) and click the suggestion that
   * fits best (else the first). Returns null when picked, else why not.
   */
  const chooseLocation = async (input, want) => {
    const city = clean(String(want).split(",")[0]);
    for (const text of [...new Set([clean(want), city])].filter(Boolean)) {
      input.focus();
      await setValue(input, "");
      await setValue(input, text.slice(0, 60));
      let opts = [];
      for (let i = 0; i < 30 && !opts.length; i++) {
        await sleep(150);
        opts = optionsFor(input);
      }
      if (!opts.length) continue;
      const opt = pickBest(opts, want) || pickBest(opts, city) || opts[0];
      for (const type of ["mousedown", "mouseup", "click"]) opt.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      await sleep(200);
      input.blur();
      return null;
    }
    await setValue(input, "");
    input.blur();
    return `no suggestion for "${want}": pick it on the page`;
  };

  for (const a of Array.isArray(form.answers) ? form.answers : []) {
    const value = String(a.value ?? "").trim();
    if (!value) continue;
    const label = a.label || a.id;
    let reason = null;
    try {
      let el = fieldOf(a);
      // The location box can show a moment later (the page loads its place search first).
      if (!el && a.id === "location") for (let i = 0; i < 20 && !(el = fieldOf(a)); i++) await sleep(150);
      // "Please identify your race" shows up only once "Are you Hispanic/Latino?" is No (filled
      // just before it); otherwise it is not asked.
      const hispanic = document.getElementById("hispanic_ethnicity");
      if (!el && a.id === "race" && hispanic) {
        if (!shownValue(hispanic).some((v) => low(v) === "no")) continue;
        for (let i = 0; i < 20 && !(el = byId(a.id)); i++) await sleep(150);
      }
      // A lone consent checkbox (its wrapper <div> has the question's id, the box its name):
      // ticked for Yes, cleared for No.
      const lone = a.kind !== "multi" && (() => {
        const named = [...document.querySelectorAll(`input[type="checkbox"][name="${CSS.escape(a.id)}"], input[type="checkbox"][name="${CSS.escape(a.id)}[]"]`)];
        if (named.length === 1) return named[0];
        if (el?.matches?.('input[type="checkbox"]')) return el;
        const inside = el && !el.matches?.("input, textarea, select") ? el.querySelectorAll('input[type="checkbox"]') : [];
        return inside.length === 1 ? inside[0] : null;
      })();
      if (lone) {
        const want = /^(yes|true|1|checked|agree|i agree|i consent|accept)/i.test(value);
        if (lone.checked !== want) await humanClick(lone);
        if (lone.checked !== want) {
          // The click didn't take (React): set it the way a click does.
          lone.click();
        }
        if (lone.checked !== want) reason = "the checkbox did not change: tick it on the page";
        else flash(lone);
      } else if (a.kind === "multi") {
        let wants = value.split(/\s*\|\s*/).filter(Boolean);
        // "Please select up to 2 ethnicities…": no more than the question allows.
        const max = Number((String(a.label || "").match(/\bup to (\d+)\b/i) || [])[1]) || 0;
        if (max && wants.length > max) wants = wants.slice(0, max);
        const cbs = checkboxes(a.id, el);
        if (cbs.length) {
          for (const w of wants) {
            const cb = cbs.find((c) => low(boxLabel(c)) === low(w)) || cbs.find((c) => low(boxLabel(c)).startsWith(low(w)));
            if (!cb) reason = `no option matches "${w}"`;
            else if (!cb.checked) await humanClick(cb);
          }
          if (!reason) flash(cbs[0]);
        } else if (el && el.getAttribute("role") === "combobox") {
          for (const w of wants) if ((reason = await choose(el, w))) break;
          if (!reason) flash(el);
        } else reason = "field not found on the page";
      } else if (!el) {
        reason = "field not found on the page";
      } else if (isLocation(a, el) && (el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete"))) {
        reason = await chooseLocation(el, value);
        if (!reason) flash(el);
      } else if (el.getAttribute("role") === "combobox") {
        reason = await choose(el, value);
        if (!reason) flash(el);
      } else if (el.matches("input, textarea")) {
        if (el.value !== value) {
          el.focus();
          await setValue(el, el.maxLength > 0 ? value.slice(0, el.maxLength) : value);
          el.blur();
          fire(el, "blur");
        }
        flash(el);
      } else if (el.tagName === "SELECT") {
        const o = [...el.options].find((x) => low(x.text) === low(value)) || [...el.options].find((x) => low(x.text).startsWith(low(value)));
        if (!o) reason = `no option matches "${value}"`;
        else await setValue(el, o.value);
      } else reason = "unsupported field";
    } catch (e) {
      reason = e.message;
    }
    // An optional question the page doesn't show (the data lists more than the form asks) is not
    // a problem: the form submits without it. Required ones are.
    // The location is listed as required, but the page leaves its box out when it can't place you
    // (no location in the browser), and Greenhouse takes the application without it.
    if (reason === "field not found on the page" && (!a.required || a.id === "location")) report.skipped.push(label);
    else if (reason) report.failed.push(`${label}: ${reason}`);
    else report.filled.push(label);
  }

  // ---- Education: Greenhouse fills it itself (Quick Apply: from the MyGreenhouse profile, once
  // a field is focused; it can come seconds later, after Fill is done). It looks each school up by
  // its exact name: one not in its list stays empty while the degree and discipline are filled.
  // Such entries are removed ("Remove education" shows only while there are two or more), now and
  // for a while after Fill (a watcher in the page), until the person clicks "Add another". Entries it
  // left empty (no MyGreenhouse profile) get School, Degree and Discipline from the resume. ----
  const removedEdu = await (async () => {
    if (!document.querySelector(".education--container")) return 0;
    const picked = (input) => {
      const box = input.closest(".select__container, .select-shell, .select") || input.parentElement;
      return [...(box?.querySelectorAll(".select__single-value, .select__multi-value__label") || [])].map((n) => n.textContent.trim()).join("");
    };
    /** Remove every entry without a school, keeping at least one. */
    const prune = async (click) => {
      let removed = 0;
      for (let guard = 0; guard < 10; guard++) {
        const forms = [...document.querySelectorAll(".education--container .education--form")];
        if (forms.length < 2) break;
        const empty = forms.reverse().find((f) => {
          const school = f.querySelector('input[id^="school--"]');
          return school && !picked(school);
        });
        const btn = empty?.querySelector('button[aria-label="Remove education"], .education--header button');
        if (!btn) break;
        await click(btn);
        removed++;
        await new Promise((r) => setTimeout(r, 250));
      }
      return removed;
    };
    /**
     * The entries' empty start / end date boxes ("Start date year", "End date year", and the month
     * dropdowns when the form shows them), from the resume's schools (form.history.education): the
     * school of the same name, else the one in the same place. Greenhouse's own autofill fills the
     * school, degree and discipline but can leave the dates empty. Returns how many were filled.
     */
    const schools = (Array.isArray(form.history?.education) ? form.history.education : []).filter((e) => clean(e?.school));
    const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const norm = (s) => low(s).replace(/[^a-z0-9]+/g, " ").trim();
    const fillDates = async (typed) => {
      if (!schools.length) return 0;
      let n = 0;
      const forms = [...document.querySelectorAll(".education--container .education--form")];
      for (const [i, f] of forms.entries()) {
        const schoolBox = f.querySelector('input[id^="school--"]');
        const idx = (schoolBox?.id.match(/--(\d+)$/) || [])[1] ?? String(i);
        const name = norm(schoolBox ? picked(schoolBox) : "");
        const e =
          (name && schools.find((s) => norm(s.school) === name)) ||
          (name && schools.find((s) => norm(s.school).includes(name) || name.includes(norm(s.school)))) ||
          schools[i];
        if (!e) continue;
        for (const [side, d] of [["start", e.from], ["end", e.to]]) {
          const year = String(d?.year ?? "").match(/\d{4}/)?.[0];
          const yearBox = f.querySelector(`#${side}-year--${idx}`) || document.getElementById(`${side}-year--${idx}`);
          if (year && yearBox && !clean(yearBox.value)) {
            if (typed) {
              yearBox.focus();
              await setValue(yearBox, year);
              yearBox.blur();
              fire(yearBox, "blur");
            } else {
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(yearBox, year);
              fire(yearBox, "input");
              fire(yearBox, "change");
              fire(yearBox, "blur");
            }
            if (clean(yearBox.value) === year) {
              n++;
              if (typed) flash(yearBox);
            }
          }
          const month = MONTHS[Number(d?.month) - 1];
          const monthBox = f.querySelector(`#${side}-month--${idx}`) || document.getElementById(`${side}-month--${idx}`);
          if (year && month && monthBox?.getAttribute("role") === "combobox" && !picked(monthBox)) {
            if (!(await choose(monthBox, month))) n++;
          }
        }
      }
      return n;
    };
    /**
     * The entries' empty School, Degree and Discipline, from the resume's schools in order (Greenhouse
     * fills them itself only from a MyGreenhouse profile; a required Education section left empty
     * fails Submit). Each is a dropdown (the school list is searched as you type): the option that
     * matches, else the list's "Other". Returns { n, problems } (problems: required ones not filled).
     */
    const edu = (Array.isArray(form.history?.education) ? form.history.education : []).filter((e) => clean(e?.school) || clean(e?.degree));
    const fold = (s) => low(s).replace(/[’‘`]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
    /** A degree's level: "Master’s Degree", "M.S. Computer Science" -> "master". */
    const levelOf = (s) => {
      const d = fold(s).replace(/'/g, "");
      if (/\b(ph ?d|doctor|doctorate|doctoral|d ?phil)\b/.test(d)) return "doctor";
      if (/\b(mba|master of business)\b/.test(d)) return "mba";
      if (/\b(masters?|m ?sc?|m ?a|m ?eng|m ?tech)\b/.test(d)) return "master";
      if (/\b(bachelors?|b ?sc?|b ?a|b ?e|b ?eng|b ?tech|undergraduate)\b/.test(d)) return "bachelor";
      if (/\bassoc/.test(d)) return "associate";
      if (/\b(high school|secondary|ged)\b/.test(d)) return "high school";
      return "";
    };
    /**
     * Pick the first option (of the dropdown's own list, else of the list shown after typing `typed`)
     * that one of `tests` accepts, trying the tests in order. Returns the option's label, or "".
     */
    const pickWhere = async (input, typed, tests) => {
      const sel = selectOf(input);
      const labelOf = (o) => clean(typeof sel?.getOptionLabel === "function" ? sel.getOptionLabel(o) : o?.label);
      const flat = sel ? (sel.props.options || []).flatMap((o) => (Array.isArray(o?.options) ? o.options : [o])) : [];
      for (const t of tests) {
        const o = flat.find((x) => t(labelOf(x)));
        if (o) {
          sel.selectOption(o);
          await sleep(150);
          return labelOf(o);
        }
      }
      // Loaded as you type (the school list): type, wait for the list, click the option.
      input.focus();
      await setValue(input, String(typed).slice(0, 40));
      let opts = [];
      for (let i = 0; i < 30; i++) {
        await sleep(150);
        opts = optionsFor(input);
        if (opts.length) break;
      }
      for (const t of tests) {
        const o = opts.find((x) => t(clean(x.textContent)));
        if (o) {
          for (const type of ["mousedown", "mouseup", "click"]) o.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
          await sleep(150);
          input.blur();
          return clean(o.textContent);
        }
      }
      await setValue(input, "");
      input.blur();
      return "";
    };
    const isOther = (l) => fold(l) === "other";
    const isRequired = (box) => box.getAttribute("aria-required") === "true" || /\*\s*$/.test(clean(document.getElementById(`${box.id}-label`)?.textContent));
    const fillEntries = async () => {
      const out = { n: 0, problems: [] };
      const forms = [...document.querySelectorAll(".education--container .education--form")];
      for (const [i, f] of forms.entries()) {
        const box = (k) => f.querySelector(`input[id^="${k}--"]`);
        const boxes = { school: box("school"), degree: box("degree"), discipline: box("discipline") };
        const required = Object.values(boxes).some((b) => b && isRequired(b));
        const e = edu[i];
        if (!e) {
          if (required && !i && Object.values(boxes).some((b) => b && !picked(b))) out.problems.push("Education: your resume has no school to fill it with: fill it on the page");
          continue;
        }
        const school = clean(e.school);
        const field = clean(e.field);
        const level = levelOf(e.degree);
        const steps = [
          ["School", boxes.school, school, [(l) => fold(l) === fold(school), (l) => fold(school).length >= 8 && (fold(l).startsWith(fold(school)) || fold(school).startsWith(fold(l))), isOther]],
          ["Degree", boxes.degree, level || clean(e.degree), [
            (l) => !!level && levelOf(l) === level && (level !== "doctor" || /ph ?d|philosophy|doctorate/.test(fold(l))),
            (l) => !!level && levelOf(l) === level,
            (l) => level === "mba" && levelOf(l) === "master",
            isOther,
          ]],
          ["Discipline", boxes.discipline, field, [(l) => !!field && fold(l) === fold(field), (l) => !!field && fold(l).startsWith(fold(field)), isOther]],
        ];
        for (const [name, input, typed, tests] of steps) {
          if (!input || picked(input)) continue;
          // "Other" only where an answer is required (an optional box is left empty instead).
          const req = isRequired(input);
          let got = typed ? await pickWhere(input, typed, req ? tests : tests.filter((t) => t !== isOther)) : "";
          if (!got && req) got = await pickWhere(input, "Other", [isOther]);
          if (got) {
            out.n++;
            flash(input);
          } else if (req) out.problems.push(`Education ${name}: no option fits "${typed || "(none in your resume)"}": pick it on the page`);
        }
      }
      return out;
    };

    const removed = await prune(humanClick);
    const entries = await fillEntries().catch((e) => ({ n: 0, problems: [`Education: ${e.message}`] }));
    const dated = await fillDates(true);
    // The watcher: one per page, for 90 s after the last Fill.
    const w = (window.__jfEduWatch ||= { until: 0, observer: null, timer: 0, stopped: false });
    w.until = Date.now() + 90000;
    w.stopped = false;
    w.fillDates = fillDates;
    if (!w.observer) {
      const stop = () => {
        w.observer?.disconnect();
        w.observer = null;
        clearTimeout(w.timer);
      };
      document.addEventListener("click", (e) => {
        if (e.isTrusted && e.target.closest?.(".add-another-button")) { w.stopped = true; stop(); }
      }, true);
      w.observer = new MutationObserver(() => {
        if (w.stopped || Date.now() > w.until) return stop();
        clearTimeout(w.timer);
        // Greenhouse's autofill can come later: prune again, then fill the dates it left empty.
        w.timer = setTimeout(() => prune((b) => b.click()).then(() => w.fillDates?.(false)).catch(() => {}), 500);
      });
      w.observer.observe(document.querySelector("#application-form, form.application--form") || document.body, { childList: true, subtree: true, characterData: true });
    }
    return { removed, dated, entries };
  })();
  if (removedEdu?.removed) report.filled.push(`Education (removed ${removedEdu.removed} without a school)`);
  if (removedEdu?.entries?.n) report.filled.push(`Education (${removedEdu.entries.n} field(s) from your resume)`);
  if (removedEdu?.entries?.problems?.length) report.failed.push(...removedEdu.entries.problems);
  if (removedEdu?.dated) report.filled.push(`Education dates (${removedEdu.dated} from your resume)`);

  // ---- Employment (Coinbase): each entry's empty Company name, Title, Start date and End date (or
  // "Current role") from the resume's jobs in order (form.history.work). Required ones left empty
  // fail Submit ("Company name is required."). Entries are not added: only those on the page. ----
  const employment = await (async () => {
    const out = { n: 0, problems: [] };
    const forms = [...document.querySelectorAll(".employment--container .employment-form")];
    if (!forms.length) return out;
    const jobs = (Array.isArray(form.history?.work) ? form.history.work : []).filter((w) => clean(w?.company) || clean(w?.title));
    const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const picked = (input) => {
      const box = input.closest(".select__container, .select-shell, .select") || input.parentElement;
      return [...(box?.querySelectorAll(".select__single-value") || [])].map((n) => clean(n.textContent)).join("");
    };
    const required = (el) => el.getAttribute("aria-required") === "true" || /\*\s*$/.test(clean(document.getElementById(`${el.id}-label`)?.textContent));
    const typeIn = async (el, v) => {
      el.focus();
      await setValue(el, el.maxLength > 0 ? v.slice(0, el.maxLength) : v);
      el.blur();
      fire(el, "blur");
      if (clean(el.value) === v) {
        out.n++;
        flash(el);
      }
    };
    for (const [i, f] of forms.entries()) {
      const box = (k) => f.querySelector(`input[id^="${k}-"]:not([type="hidden"])`);
      const job = jobs[i];
      const company = box("company-name"), title = box("title");
      if (!job) {
        if (!i && [company, title].some((b) => b && required(b) && !clean(b.value))) out.problems.push("Employment: your resume has no job to fill it with: fill it on the page");
        continue;
      }
      if (company && !clean(company.value) && clean(job.company)) await typeIn(company, clean(job.company));
      if (title && !clean(title.value) && clean(job.title)) await typeIn(title, clean(job.title));
      const current = f.querySelector('input[type="checkbox"][name^="current-role"]');
      if (current && job.current && !current.checked) {
        await humanClick(current);
        if (!current.checked) current.click();
        await sleep(150);
      }
      for (const [side, d] of [["start", job.from], ["end", job.current ? null : job.to]]) {
        const year = String(d?.year ?? "").match(/\d{4}/)?.[0];
        const month = MONTHS[Number(d?.month) - 1];
        const monthBox = box(`${side}-date-month`);
        const yearBox = box(`${side}-date-year`);
        if (month && monthBox?.getAttribute("role") === "combobox" && !monthBox.disabled && !picked(monthBox)) {
          if (!(await choose(monthBox, month))) {
            out.n++;
            flash(monthBox);
          }
        }
        if (year && yearBox && !yearBox.disabled && !clean(yearBox.value)) await typeIn(yearBox, year);
      }
      for (const el of [company, title, box("start-date-month"), box("start-date-year")]) {
        if (!el || !required(el) || el.disabled) continue;
        const empty = el.getAttribute("role") === "combobox" ? !picked(el) : !clean(el.value);
        if (empty) out.problems.push(`Employment ${clean(document.getElementById(`${el.id}-label`)?.textContent).replace(/\*$/, "") || el.id}: not in your resume: fill it on the page`);
      }
    }
    return out;
  })().catch((e) => ({ n: 0, problems: [`Employment: ${e.message}`] }));
  if (employment.n) report.filled.push(`Employment (${employment.n} field(s) from your resume)`);
  if (employment.problems.length) report.failed.push(...employment.problems);

  // ---- the phone's Country dropdown, when still empty: from the phone number's dial code ----
  const country = document.querySelector('.phone-input input#country[role="combobox"]');
  const phone = clean(document.getElementById("phone")?.value);
  if (country && phone && !shownValue(country).length) {
    const sel = selectOf(country);
    const labels = (sel?.props.options || []).map((o) => clean(o?.label)).filter(Boolean);
    const digits = phone.replace(/[^\d+]/g, "");
    // "+44 …" -> 44; no "+": a 10-digit number (or 1 + 10 digits) is North American.
    const code = digits.startsWith("+")
      ? digits.slice(1)
      : /^1?\d{10}$/.test(digits) ? "1" : "";
    // The longest dial code the number starts with; among countries sharing it, the list's first
    // (Greenhouse lists United States first).
    let want = "";
    for (const l of labels) {
      const c = (l.match(/\+(\d+)\s*$/) || [])[1];
      if (c && code.startsWith(c) && c.length > ((want.match(/\+(\d+)\s*$/) || [])[1] || "").length) want = l;
    }
    if (want) {
      const reason = await choose(country, want);
      if (reason) report.failed.push(`Country (dial code): ${reason}`);
      else {
        flash(country);
        report.filled.push(`Country (${want})`);
      }
    } else if (country.getAttribute("aria-required") === "true") report.failed.push("Country (dial code): cannot tell it from the phone number; pick it on the page");
  }

  if (!report.filled.length && !report.attached) {
    return { ...report, ok: false, error: report.failed.length ? `Nothing was filled: ${report.failed.join("; ")}` : "Nothing to fill: get the form answers first." };
  }
  return report;
}
