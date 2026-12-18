// Rippling: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { UUID, keyBy } from "./keys.js";

export default {
  id: "rippling",
  name: "Rippling",
  home: "https://ats.rippling.com/",
  // ats.rippling.com/<board>/jobs/<job id> (job page) and .../<job id>/apply (application form),
  // with or without a locale (/en-GB/<board>/jobs/...).
  match: (url) => new RegExp(`^https://ats(\\.[a-z0-9-]+)?\\.rippling\\.com/([^/?#]+/)+jobs/${UUID}(/apply)?/?([?#]|$)`, "i").test(url || ""),
  jobKey: keyBy("rippling", new RegExp(`^https?://ats(?:\\.[a-z0-9-]+)?\\.rippling\\.com/(?:[^?#]*/)?jobs/(${UUID})`, "i")),
  jobHint:
    "Open a Rippling job page (or its application form), e.g. https://ats.rippling.com/domaine-careers/jobs/3ee466b1-609b-4943-9185-6d5e5f4f284b.",
  formHint: "Open the job on the tab (its job page or its application form).",
  readJob: readRipplingJob,
  questions: "page",
  write: [],
  fill: fillRipplingApply,
  applyHint: "Check every field of the Rippling form (Location, the phone's country code), then click Apply there.",
};

// ======================= Rippling =======================

/**
 * Rippling job page or application form (runs in the page). Both are Next.js pages whose data
 * (__NEXT_DATA__ props.pageProps.apiData.jobPost) holds the job: title, company, the
 * description HTML, locations, department, pay, and the application's questions. The job page's
 * copy lists only some of the contact questions, so the application form's page (/apply) is
 * fetched for its full list; __NEXT_DATA__ also stays from the first page load while you browse,
 * so it is used only when it is this job. On the application form, questions the data doesn't
 * list (e.g. the text message consent) are read from the form itself. When there is no data, the
 * job text is read from the page.
 */
export async function readRipplingJob() {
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

  const m = location.pathname.match(/^(.*?\/([^/]+))\/jobs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const base = m ? m[1] : ""; // "/<board>" or "/<locale>/<board>"
  const board = m ? decodeURIComponent(m[2]) : "";
  const jobId = m ? m[3].toLowerCase() : "";
  const isJob = (p) => p && typeof p === "object" && String(p.uuid || "").toLowerCase() === jobId;
  const apiOf = (data) => data?.props?.pageProps?.apiData;
  const postOf = (data) => apiOf(data)?.jobPost;

  // The application form page's data (all its questions), else this page's own data.
  let post = null;
  let api = null;
  if (jobId) {
    try {
      const res = await fetch(`${base}/jobs/${jobId}/apply`, { credentials: "include" });
      if (res.ok) {
        const doc = new DOMParser().parseFromString(await res.text(), "text/html");
        const data = JSON.parse(doc.getElementById("__NEXT_DATA__")?.textContent || "null");
        if (isJob(postOf(data))) [post, api] = [postOf(data), apiOf(data)];
      }
    } catch {
      /* the page changed or failed: this page's data below */
    }
  }
  if (!post) {
    const candidates = [];
    try {
      candidates.push(window.__NEXT_DATA__);
    } catch {
      /* none */
    }
    try {
      candidates.push(JSON.parse(document.getElementById("__NEXT_DATA__")?.textContent || "null"));
    } catch {
      /* none */
    }
    const data = candidates.find((d) => isJob(postOf(d)));
    if (data) [post, api] = [postOf(data), apiOf(data)];
  }
  const url = board && jobId ? `${location.origin}${base}/jobs/${jobId}` : location.href.split(/[?#]/)[0];

  // ---- the application form: [{ id, label, kind, type, required, options, multiple }] ----
  // Contact questions (basicQuestions) are keyed by their oid ("first_name"), the custom ones by
  // "customQuestions.<form id>.<question key>": the data-testid of each field on the form.
  const form = [];
  let resumeUpload = null;
  let coverLetterUpload = null;
  const skipped = [];
  const app = post?.activeJobApplication || {};
  const BASIC = { SHORT_ANSWER: "text", LONG_ANSWER: "textarea", PHONE_NUMBER: "text", EMAIL: "text", URL: "text", NUMBER: "text", DATE: "text" };
  for (const q of Array.isArray(app.basicQuestions) ? app.basicQuestions : []) {
    const id = String(q?.oid || "");
    if (!id) continue;
    const label = clean(q.title) || id;
    if (id === "resume") {
      resumeUpload = { required: !!q.required };
      continue;
    }
    // The cover letter upload: Fill attaches one (written by AI) only when it is required.
    if (id === "cover_letter") {
      coverLetterUpload = { required: !!q.required };
      continue;
    }
    if (q.fieldType === "FILE") continue;
    if (q.fieldType === "PRONOUN") {
      // The page builds a dropdown "<oid>_strategy" with fixed choices ("Just use my name" shows
      // as "Just use <first name>"); "Enter my pronouns" opens a text box, so it is not offered.
      form.push({
        id: `${id}_strategy`,
        label,
        kind: "select",
        type: "",
        required: !!q.required,
        options: ["She/her/hers", "He/him/his", "They/them/theirs", "She/her/hers, they/them/theirs", "He/him/his, they/them/theirs", "Just use my name"],
        multiple: false,
        style: "",
        description: "How interviewers should refer to you",
      });
      continue;
    }
    const kind = BASIC[q.fieldType];
    if (!kind) {
      skipped.push(label);
      continue;
    }
    form.push({
      id,
      label,
      kind,
      type: id === "email" || q.fieldType === "EMAIL" ? "email" : q.fieldType === "PHONE_NUMBER" ? "tel" : q.fieldType === "NUMBER" ? "number" : q.fieldType === "DATE" ? "date" : "",
      required: !!q.required,
      options: [],
      multiple: false,
      style: "",
      description: "",
    });
  }
  for (const set of Array.isArray(app.additionalQuestions) ? app.additionalQuestions : []) {
    const formId = String(set?.id || "");
    for (const q of Array.isArray(set?.form?.questions) ? set.form.questions : []) {
      if (!q?.uniqueKey || !formId) continue;
      const label = clean(q.title) || q.uniqueKey;
      const type = String(q.questionType || "").toUpperCase();
      const options = [...(Array.isArray(q.strChoices) ? q.strChoices : []), ...(Array.isArray(q.intChoices) ? q.intChoices : [])].map(clean).filter(Boolean);
      // Choice questions: checkboxes (MULTI_SELECT_CHECKBOX…), else a dropdown (KNOCKOUT, SINGLE_SELECT…).
      // isMultiSelectEnabled is set on single dropdowns too: the question type says how it shows.
      const multi = /MULTI/.test(type);
      let kind = "";
      if (/FILE|UPLOAD|VIDEO|SIGNATURE/.test(type)) kind = "";
      else if (options.length) kind = multi ? "multi" : "select";
      else if (/LONG|PARAGRAPH/.test(type)) kind = "textarea";
      else if (/SHORT|NUMBER|DATE|URL|EMAIL|PHONE/.test(type) || !type) kind = "text";
      else if (String(q.dataType).toLowerCase() === "text") kind = "textarea";
      if (!kind) {
        skipped.push(label);
        continue;
      }
      form.push({
        id: `customQuestions.${formId}.${q.uniqueKey}`,
        label,
        kind,
        type: /NUMBER/.test(type) ? "number" : /DATE/.test(type) ? "date" : "",
        required: !!q.isRequired,
        options,
        multiple: kind === "multi",
        style: "",
        description: htmlToText(q.description).slice(0, 300),
      });
    }
  }

  // "U.S. Equal Opportunity Employment Information" (jobPost.eeocQuestionnaireEnabledForJobPost):
  // the page builds these dropdowns itself, so the data has no questions for them; their names
  // ("eeoc.gender"…) and options are fixed. Disability (Form CC-305) only when apiData.showCc305Form.
  // All are voluntary; the answers come from your profile.
  const onForm = !!document.querySelector('main form [data-testid="first_name"], main form [data-testid^="customQuestions."]');
  const eeoShown = (id) => onForm && !!document.querySelector(`main form [data-testid="${id}"], main form [name="${id}"]`);
  const DECLINE = "Choose not to disclose";
  const EEO = [
    ["eeoc.gender", "Gender", ["Male", "Female", "Non-binary", DECLINE]],
    ["eeoc.race", "Please identify your race", ["American Indian or Alaskan Native", "Asian", "Black or African American", "Middle Eastern or North African", "White", "Native Hawaiian or other Pacific Islander", "Two or more races", DECLINE]],
    ["eeoc.hispanicOrLatino", "Are you Hispanic/Latino?", ["Yes", "No", DECLINE]],
    ["eeoc.veteranStatus", "Veteran Status", ["I am not a protected veteran", "I identify as one or more of the classifications of a protected veteran", DECLINE]],
    ["eeoc.disabilityStatus", "Disability Status", ["Yes, I have a disability (or previously had a disability)", "No, I don't have a disability", "I don't wish to answer"]],
  ];
  const eeoOn = !!(post?.eeocQuestionnaireEnabledForJobPost || EEO.some(([id]) => eeoShown(id)));
  for (const [id, label, options] of eeoOn ? EEO : []) {
    if (id === "eeoc.disabilityStatus" && !api?.showCc305Form && !eeoShown(id)) continue;
    if (form.some((q) => q.id === id)) continue;
    form.push({ id, label, kind: "select", type: "", required: false, options, multiple: false, style: "", description: "" });
  }

  // The text message consent: a required Yes / No the page always adds at the end of the form
  // (radio "sms_opt_in", not in the data), so it is listed on the job page too. Without an
  // answer the form can't be submitted.
  const smsCompany = clean(post?.companyName || post?.board?.companyName || board);
  if (post && !form.some((q) => q.id === "sms_opt_in")) {
    form.push({
      id: "sms_opt_in",
      label: `Do you agree to receive text message (SMS) updates${smsCompany ? ` from ${smsCompany}` : ""} about your application?`,
      kind: "select",
      type: "",
      required: true,
      options: ["Yes - I consent to receiving text messages", "No - I do not consent to receiving text messages"],
      multiple: false,
      style: "",
      description: `Check Yes or No to indicate your agreement to receive text message updates${smsCompany ? ` from ${smsCompany}` : ""} regarding your job application. Frequency may vary. Message and data rates may apply. Reply HELP for assistance. Reply STOP to opt out of future messaging.`,
    });
  }

  // On the application form: questions the data doesn't list (radio groups and checkbox lists,
  // e.g. the text message consent or a voluntary survey), labelled by the text shown above them.
  if (onForm) {
    const titleOf = (field) => {
      const own = clean(field.querySelector('[id$="-label"]')?.textContent).replace(/\*$/, "").trim();
      if (own) return own;
      // A question's text is the paragraph(s) just before its field.
      let prev = field.previousElementSibling;
      while (prev && !clean(prev.textContent)) prev = prev.previousElementSibling;
      return clean(prev?.textContent);
    };
    for (const group of document.querySelectorAll('main form [role="radiogroup"][data-testid], main form [role="group"][data-testid]')) {
      const id = group.getAttribute("data-testid");
      if (!id || form.some((q) => q.id === id)) continue;
      const field = group.closest('[data-testid="field"]') || group;
      const radio = group.getAttribute("role") === "radiogroup";
      const options = [...group.querySelectorAll(radio ? '[role="radio"]' : '[role="checkbox"]')].map((o) => clean(o.textContent)).filter(Boolean);
      if (!options.length) continue;
      const label = id === "sms_opt_in" ? "Do you agree to receive text message (SMS) updates about your application?" : titleOf(field) || id;
      form.push({
        id,
        label,
        kind: radio ? "select" : "multi",
        type: "",
        required: group.getAttribute("aria-required") === "true",
        options,
        multiple: !radio,
        style: "",
        description: "",
      });
    }
  }

  // Custom questions say something about the job; contact ones don't.
  const questions = form.filter((q) => /^customQuestions\./.test(q.id)).map((q) => `${q.label}${q.required ? " (required)" : ""}`);
  const pay = (Array.isArray(post?.payRangeDetails) ? post.payRangeDetails : [])
    .map((p) =>
      typeof p === "string"
        ? p
        : [p?.title || p?.name, [p?.rangeStart ?? p?.min, p?.rangeEnd ?? p?.max].filter((x) => x != null && x !== "").join(" - "), p?.currency, p?.frequency || p?.interval]
            .filter(Boolean)
            .join(" ")
    )
    .filter(Boolean);
  const company = clean(post?.companyName || post?.board?.companyName || post?.board?.title || board);
  const details = post
    ? [
        ["Company", company],
        ["Department", post.department?.name],
        ["Job location", (Array.isArray(post.workLocations) ? post.workLocations : []).map((l) => (typeof l === "string" ? l : l?.name || l?.label)).filter(Boolean).join(" | ")],
        ["Employment", post.employmentType?.id || post.employmentType?.label],
        ["Pay", pay.join(" | ")],
        ["Posted", String(post.createdOn || "").slice(0, 10)],
        ["Application questions", questions.join(" | ")],
      ]
        .filter(([, v]) => v != null && String(v).trim())
        .map(([k, v]) => `${k}: ${clean(v)}`)
        .join("\n")
    : "";

  // The description comes in parts: the role, about the company (and sometimes more).
  const desc = post?.description;
  let jobDesc =
    desc && typeof desc === "object"
      ? [desc.role, desc.company, ...Object.entries(desc).filter(([k]) => k !== "role" && k !== "company").map(([, v]) => v)]
          .filter((v) => typeof v === "string")
          .map(htmlToText)
          .filter(Boolean)
          .join("\n\n")
      : htmlToText(desc);
  let source = post ? "page data" : "";
  let jobTitle = clean(post?.name);
  if (!jobDesc) {
    // No job data (the site changed?): the selection, else the page's text.
    const selection = String(window.getSelection() || "").trim();
    const main = document.querySelector("main") || document.body;
    jobDesc = clean(selection || shownText(main) || "").slice(0, 30000);
    source = selection ? "your selection" : "page text (job data not found)";
    jobTitle ||= clean(document.querySelector("h1, h2")?.textContent).replace(/^Application:\s*/i, "");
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
    extra: { source, skipped },
  };
}

/**
 * Fill a Rippling application form (runs in the page). On the job page it clicks Apply now
 * (the form opens in the same page). Never submits.
 *   values:  unused (Rippling has no AI-written text fields).
 *   form:    { answers: [{ id, label, kind, multiple, value }], resume: { name, type, base64 } | null,
 *              coverLetter: { name, type, base64 } | null }
 *            The cover letter (sent only when the form requires one) goes into the Cover letter
 *            upload when it is still empty.
 *            Each answer goes into the field whose data-testid is its id: text boxes, dropdowns
 *            (opened, then the matching option is clicked), checkbox and radio lists, and the
 *            Location search (typed, then the closest suggestion is clicked). The phone's country
 *            code is set from the phone number's "+<code>". The resume is attached to the Résumé
 *            upload when it is still empty (first: Rippling reads it to fill in the form).
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], opened, openedText, attached, attachedCoverLetter? }.
 */
export async function fillRipplingApply(values, labels, form = {}) {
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
    const box = el.closest('[data-testid="field"]') || el;
    const old = box.style.outline;
    box.style.outline = "2px solid #16a34a";
    setTimeout(() => (box.style.outline = old), 1500);
  };
  const FORM = 'main form [data-testid="first_name"], main form [data-testid^="customQuestions."], main form [data-testid="resume"]';
  const byKey = (id) => document.querySelector(`main form [data-testid="${CSS.escape(id)}"]`);
  /**
   * The field of an answer: its data-testid, else (the self-identification dropdowns, "eeoc.gender"…,
   * which the page builds itself) the element named so, else the field whose title is the label.
   */
  const CONTROL = '[role="combobox"], [role="radio"], [role="checkbox"], textarea, input:not([type=hidden])';
  /** The element itself when it is (or holds) a control, else its field (a hidden value input: Pronouns' "pronouns_strategy"). */
  const boxOf = (el) => {
    if (!el) return null;
    if (el.matches(CONTROL) || el.querySelector(CONTROL)) return el;
    let up = el.parentElement;
    while (up && up.matches("main form *") && !up.querySelector(CONTROL)) up = up.parentElement;
    return el.closest('[data-testid="field"]') || (up?.matches("main form *") ? up : null);
  };
  const fieldOf = (a) => {
    const own = boxOf(byKey(a.id));
    if (own) return own;
    const named = document.querySelector(`main form [name="${CSS.escape(a.id)}"]`);
    if (named) return named.closest('[data-testid="field"]') || boxOf(named) || named.parentElement;
    const want = low(a.label).replace(/\*$/, "").trim();
    if (!want) return null;
    for (const field of document.querySelectorAll('main form [data-testid="field"]')) {
      const title = low(field.querySelector('[id$="-label"], label')?.textContent).replace(/\*$/, "").trim();
      if (title === want) return field;
    }
    return null;
  };

  /**
   * Rippling's résumé reading is done when the form's fields (and the focus) have stayed the same
   * for a while after it changed them, and nothing on the form shows it is busy. When it changes
   * nothing within 8 s (a résumé it can't read), go on. Never longer than 30 s.
   */
  const waitForResumeReading = async () => {
    const snapshot = () => {
      const f = document.querySelector("main form");
      if (!f) return "";
      const vals = [...f.querySelectorAll("input:not([type=file i]), textarea, [role=combobox]")]
        .map((el) => (el.matches("input, textarea") ? el.value : el.textContent));
      return `${vals.join("\u0001")}\u0002${document.activeElement?.name || document.activeElement?.id || ""}`;
    };
    const busy = () =>
      !!document.querySelector('main form [aria-busy="true"], main form [role="progressbar"], main [data-testid*="spinner" i], main [data-testid*="loading" i]') ||
      /\b(parsing|autofilling|reading your r[eé]sum[eé]|analy[sz]ing)\b/i.test(document.querySelector("main form")?.innerText || "");
    const start = Date.now();
    let last = snapshot();
    let changed = false;
    let stableSince = Date.now();
    while (Date.now() - start < 30000) {
      await sleep(250);
      const now = snapshot();
      if (now !== last) {
        last = now;
        changed = true;
        stableSince = Date.now();
        continue;
      }
      if (busy()) {
        stableSince = Date.now();
        continue;
      }
      const quiet = Date.now() - stableSince;
      if (changed ? quiet >= 2000 : Date.now() - start >= 8000) break;
    }
    // Rippling leaves the focus in the field it filled last: let go of it before ours.
    document.activeElement?.blur?.();
    await sleep(300);
  };

  const report = { ok: true, filled: [], failed: [], opened: false, openedText: "", attached: "", attachedCoverLetter: "" };

  // ---- the application form (Apply now on the job page opens it in the same page) ----
  if (!document.querySelector(FORM)) {
    const apply = [...document.querySelectorAll('button, a, [role="button"]')].find((b) => visible(b) && /^\s*apply(\s+now)?\s*$/i.test(b.textContent || ""));
    if (!apply) return { ok: false, error: "No Rippling application form on this page. Click Apply now, then Fill again." };
    await humanClick(apply);
    report.opened = true;
    report.openedText = "opened the application form";
    for (let i = 0; i < 60 && !document.querySelector(FORM); i++) await sleep(150);
    if (!document.querySelector(FORM)) return { ...report, ok: false, error: "Clicked Apply now, but the form did not show up. Wait for it to load, then Fill again." };
    await sleep(400);
  }

  // ---- Résumé upload (first: Rippling reads it and fills in some fields; the answers below win) ----
  if (form.resume?.base64) {
    const input = document.querySelector('main form [data-testid="input-resume"], main form [data-testid="resume"] input[type="file" i]');
    // "Total 1 file selected" (the upload re-renders: look it up each time).
    const hasFile = () => /total\s+[1-9]\d*\s+files?\s+selected/i.test(document.querySelector('main form [data-testid="resume"]')?.closest('[data-testid="field"]')?.innerText || "");
    if (!input) report.failed.push("Résumé: no upload on the page");
    else if (!hasFile()) {
      try {
        const bytes = Uint8Array.from(atob(form.resume.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.resume.name, { type: form.resume.type }));
        input.files = dt.files;
        fire(input, "input");
        fire(input, "change");
        report.attached = form.resume.name;
        // Wait for the upload, then for the résumé reading: it fills name, email… a few seconds
        // later and moves the focus while doing so. Typing before it ends mixes our keys into
        // its fields, so wait until the form has stopped changing.
        for (let i = 0; i < 40 && !hasFile(); i++) await sleep(200);
        await waitForResumeReading();
      } catch (e) {
        report.failed.push(`Résumé: ${e.message}`);
      }
    }
  }

  // ---- Cover letter upload (only sent when the form requires one; after the résumé reading) ----
  if (form.coverLetter?.base64) {
    const input = document.querySelector('main form [data-testid="input-cover_letter"], main form [data-testid="cover_letter"] input[type="file" i]');
    const hasFile = () => /total\s+[1-9]\d*\s+files?\s+selected/i.test(document.querySelector('main form [data-testid="cover_letter"]')?.closest('[data-testid="field"]')?.innerText || "");
    if (!input) report.failed.push("Cover letter: no upload on the page");
    else if (!hasFile()) {
      try {
        const bytes = Uint8Array.from(atob(form.coverLetter.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.coverLetter.name, { type: form.coverLetter.type }));
        input.files = dt.files;
        fire(input, "input");
        fire(input, "change");
        for (let i = 0; i < 40 && !hasFile(); i++) await sleep(200);
        if (hasFile()) report.attachedCoverLetter = form.coverLetter.name;
        else report.failed.push("Cover letter: the upload didn't finish: attach it on the page");
      } catch (e) {
        report.failed.push(`Cover letter: ${e.message}`);
      }
    }
  }

  // ---- dropdowns: open the list (a search box: type first), click the matching option ----
  const listOf = (el) => document.getElementById(el.getAttribute("aria-controls") || "") || document.getElementById(`${el.id}-list`);
  const optionsOf = (el) => {
    const list = listOf(el);
    return list ? [...list.querySelectorAll('[role="option"]')].filter((o) => o.getAttribute("aria-disabled") !== "true") : [];
  };
  /**
   * A search box's list has caught up with what was typed (Pronouns, the phone code): it says so
   * (data-search-query, data-search-state="settled"). Before that its options are replaced as it
   * filters, and a click on a replaced option does nothing.
   */
  const listSettled = (el, typed) => {
    const list = listOf(el);
    if (!list || !el.matches("input")) return true;
    const q = list.getAttribute("data-search-query");
    const state = list.getAttribute("data-search-state");
    return (q == null || clean(q) === clean(typed)) && (state == null || state === "settled");
  };
  const pickBest = (opts, want, loose) => {
    const w = low(want);
    const text = (o) => low(o.textContent);
    const exact =
      opts.find((o) => text(o) === w || low(o.getAttribute("data-value")) === w) ||
      opts.find((o) => text(o).startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(text(o))) ||
      opts.find((o) => text(o).includes(w));
    if (exact || !loose || !opts.length) return exact || null;
    // Locations: "Austin, Texas, United States" vs "Austin, TX, USA": same city; else the first suggestion.
    const city = w.split(/\s*,\s*/)[0];
    return opts.find((o) => text(o).startsWith(city)) || opts[0];
  };
  const shown = (el) => low(el.matches("input") ? el.value : el.textContent);
  /** A dropdown (div role=combobox) or a search box (input role=combobox, or Location's input). */
  const choose = async (el, want, { loose = false, typed = [] } = {}) => {
    if (shown(el) === low(want)) return null; // already chosen
    const tries = el.matches("input") ? [...new Set([String(want).slice(0, 60), ...typed])] : [""];
    let opt = null;
    for (const t of tries) {
      el.focus();
      await humanClick(el);
      if (el.matches("input")) {
        await setValue(el, "");
        await setValue(el, t);
      }
      for (let i = 0; i < 30 && !opt; i++) {
        await sleep(150);
        if (i < 20 && !listSettled(el, t)) continue;
        // Suggestions fetched as you type (Location): wait a little before settling on a loose match.
        opt = pickBest(optionsOf(el), want, loose && (i > 10 || t !== tries[0]));
      }
      if (opt) break;
    }
    if (!opt) {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      el.blur();
      return `no option matches "${want}"`;
    }
    // The option still on the page (the list may have re-rendered since): clicked, then checked.
    const label = clean(opt.textContent);
    for (let n = 0; n < 3; n++) {
      if (!opt.isConnected) opt = optionsOf(el).find((o) => clean(o.textContent) === label) || null;
      if (!opt) break;
      await humanClick(opt);
      await sleep(250);
      const open = el.getAttribute("aria-expanded") === "true";
      if (!open && (!el.matches("input") || clean(el.value))) return null;
      await sleep(200);
    }
    if (el.getAttribute("aria-expanded") === "true") {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      el.blur();
    }
    return `"${label}" could not be picked`;
  };
  // A native radio / checkbox's text is its label's.
  const optionText = (o) => clean(o.matches("input") ? o.labels?.[0]?.textContent || o.closest("label")?.textContent || o.value : o.textContent);
  const matchOption = (opts, want) =>
    opts.find((o) => low(optionText(o)) === low(want) || low(o.getAttribute("data-value")) === low(want)) ||
    opts.find((o) => low(optionText(o)).startsWith(low(want))) ||
    opts.find((o) => ((p) => !!p && low(want).startsWith(p) && !/^[\p{L}\p{N}]/u.test(low(want).slice(p.length)))(low(optionText(o)))) ||
    opts.find((o) => low(optionText(o)).includes(low(want)));
  const checked = (o) => o.getAttribute("aria-checked") === "true";

  // ---- dates: Rippling's date box, three boxes MM / DD / YYYY (input[data-input=month|day|year]) ----
  // Clicking it opens a calendar. Typed like a person: "12032026" from the month box, each full
  // box moving the focus to the next one by itself; then the day is clicked in the calendar too.
  // The form keeps only a valid date it allows (a start date in the past stays empty).
  const dateBoxIn = (box) => box.querySelector('[data-title="Date"]') || (box.querySelector('input[data-input="month"], input[data-input="day"]') ? box : null);
  const dateParts = (dateBox) =>
    [...dateBox.querySelectorAll("input[data-input]")].filter((i) => /^(month|day|year)$/.test(i.dataset.input));
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const pad2 = (n) => String(n).padStart(2, "0");
  /** { y, m, d } from "2026-12-03", "12/03/2026", "Dec 3, 2026", "2 weeks", "Immediately", "tomorrow"…; null when unclear. */
  const parseDate = (s) => {
    const t = low(s);
    const now = new Date();
    const of = (d) => ({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });
    let x;
    if ((x = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/))) return { y: +x[1], m: +x[2], d: +x[3] };
    if ((x = t.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/))) return +x[1] > 12 ? { y: +x[3], m: +x[2], d: +x[1] } : { y: +x[3], m: +x[1], d: +x[2] };
    if (/\btomorrow\b/.test(t)) return of(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    if (/\b(immediate(ly)?|asap|now|today|right away)\b|as soon as possible/.test(t)) return of(now);
    const words = { a: 1, one: 1, two: 2, three: 3, four: 4, six: 6 };
    if ((x = t.match(/\b(\d{1,2}|a|one|two|three|four|six)[\s-]*(day|week|month)s?\b/))) {
      const n = words[x[1]] || +x[1];
      return of(new Date(now.getFullYear(), now.getMonth() + (x[2] === "month" ? n : 0), now.getDate() + (x[2] === "day" ? n : x[2] === "week" ? n * 7 : 0)));
    }
    if (!/\b\d{4}\b/.test(t)) return null;
    const d = new Date(t.replace(/(\d)(st|nd|rd|th)\b/g, "$1"));
    return Number.isNaN(d.getTime()) ? null : of(d);
  };
  const calendar = () => [...document.querySelectorAll('[data-calendar-id="datepicker-date-panel"]')].find(visible);
  /** The open calendar's cell for the date (labelled "December 3, 2026" / "Dec 3, 2026"). */
  const dayCell = (p, w) => {
    const mon = MONTHS[w.m - 1].slice(0, 3);
    const re = new RegExp(`\\b${mon}[a-z]*\\.?\\s+0?${w.d}\\b\\W+${w.y}\\b|\\b0?${w.d}\\s+${mon}[a-z]*\\.?\\W+${w.y}\\b`, "i");
    return [...p.querySelectorAll('[role="gridcell"][aria-label]')].find((c) => re.test(c.getAttribute("aria-label")));
  };
  const escape = (el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
  /** Fill a date box; null when done, else why not. */
  const fillDate = async (dateBox, value) => {
    const w = parseDate(value);
    if (!w || !(w.m >= 1 && w.m <= 12) || !(w.d >= 1 && w.d <= 31)) return `"${value}" is not a date`;
    const want = { month: pad2(w.m), day: pad2(w.d), year: String(w.y) };
    const shows = () => {
      const parts = dateParts(dateBox);
      return parts.length > 0 && parts.every((i) => String(i.value).replace(/^0+/, "") === want[i.dataset.input].replace(/^0+/, ""));
    };
    if (shows()) return null;
    dateBox.scrollIntoView({ block: "center" });
    // Empty and not focused, it may show a placeholder button instead of its boxes: a click opens them.
    if (!dateParts(dateBox).length) {
      await humanClick(dateBox);
      for (let i = 0; i < 10 && !dateParts(dateBox).length; i++) await sleep(100);
    }
    const parts = dateParts(dateBox);
    if (!parts.length) return "the date boxes did not show up";
    await humanClick(parts[0]);
    await sleep(200);
    const isActive = (el) => el === document.activeElement;
    for (const p of parts) {
      const digits = want[p.dataset.input];
      if (human?.typeChar) {
        // Key by key where the focus is (the page moves it to the next box when one is full).
        for (const ch of digits) {
          const now = dateParts(dateBox);
          const at = now.find(isActive);
          const mine = now.find((i) => i.dataset.input === p.dataset.input) || p;
          human.typeChar(at && now.indexOf(at) >= now.indexOf(mine) ? at : mine, ch);
          await sleep(80 + Math.random() * 60);
        }
        await sleep(120); // its focus move runs a moment later
      } else {
        const el = dateParts(dateBox).find((i) => i.dataset.input === p.dataset.input) || p;
        el.focus();
        await setValue(el, digits);
        await sleep(150);
      }
    }
    await sleep(200);
    // The calendar opened by the click: pick the day there too (the form keeps a picked day).
    const cal = calendar();
    if (cal) {
      const cell = dayCell(cal, w);
      if (cell && (cell.getAttribute("aria-disabled") === "true" || cell.getAttribute("data-disabled") === "true")) {
        escape(document.activeElement || dateBox);
        return `the calendar doesn't allow ${want.month}/${want.day}/${want.year} (outside the dates the form allows)`;
      }
      if (cell) {
        await humanClick(cell.firstElementChild || cell);
        await sleep(300);
      }
      if (calendar()) {
        escape(document.activeElement || dateBox);
        await sleep(250);
      }
    }
    document.activeElement?.blur?.();
    await sleep(250);
    if (shows()) return null;
    const now = dateParts(dateBox);
    if (now.length && now.every((i) => !String(i.value).trim())) return `the form refused ${want.month}/${want.day}/${want.year} (outside the dates it allows?)`;
    return `the date shows ${now.map((i) => i.value || "?").join("/")}, not ${want.month}/${want.day}/${want.year}`;
  };

  for (const a of Array.isArray(form.answers) ? form.answers : []) {
    let value = String(a.value ?? "").trim();
    if (!value) continue;
    const label = a.label || a.id;
    let reason = null;
    try {
      const box = fieldOf(a);
      // Pronouns' "Just use my name" shows as "Just use <first name>".
      if (/_strategy$/.test(a.id) && /^just use\b/i.test(value)) value = "Just use";
      const wants = a.kind === "multi" ? value.split(/\s*\|\s*/).filter(Boolean) : [value];
      const RADIO = '[role="radio"], input[type="radio" i]';
      const CHECK = '[role="checkbox"], input[type="checkbox" i]';
      if (!box) reason = "field not found on the page";
      else if (box.querySelector(`${RADIO}, ${CHECK}`)) {
        // Radio and checkbox lists ("Yes" picks "Yes - I consent…"): ARIA ones, else native inputs.
        const radio = !!box.querySelector(RADIO);
        const opts = [...box.querySelectorAll(radio ? RADIO : CHECK)].filter((o) => !(o.matches("input") && o.closest('[role="radio"], [role="checkbox"]')));
        const isOn = (o) => (o.matches("input") ? o.checked : checked(o));
        for (const w of radio ? wants.slice(0, 1) : wants) {
          const o = matchOption(opts, w);
          if (!o) reason = `no option matches "${w}"`;
          else if (!isOn(o)) await humanClick(o.matches("input") ? o.labels?.[0] || o : o);
        }
        if (!reason) flash(box);
      } else if (a.id === "location") {
        // Type the place (then just the city) and click the closest suggestion.
        const input = box.querySelector("input:not([type=hidden])");
        if (!input) reason = "field not found on the page";
        else if (!(reason = await choose(input, value, { loose: true, typed: [value.split(",")[0].trim()] }))) flash(input);
      } else if (dateBoxIn(box)) {
        // A date ("Earliest available start date"): its MM / DD / YYYY boxes, not one text box.
        if (!(reason = await fillDate(dateBoxIn(box), value))) flash(dateBoxIn(box));
      } else {
        const combo = box.matches('[role="combobox"]') ? box : box.querySelector('[role="combobox"]');
        const text = box.querySelector("textarea, input:not([type=hidden]):not([type=file i]):not([role=combobox])");
        if (combo) {
          for (const w of wants) if ((reason = await choose(combo, w))) break;
          if (!reason) flash(combo);
        } else if (text) {
          if (a.id === "phone_number") {
            // "+44 20 …": the "+44" goes to the country code dropdown ("+44 GB"), the rest to the number.
            const m = value.match(/^\s*\+\s*(\d[\d\s.-]{0,6})/);
            const digits = m ? m[1].replace(/\D/g, "") : "";
            const codeBox = byKey("phone_number-code")?.querySelector('[role="combobox"]');
            if (digits && codeBox) {
              let done = "";
              // The longest code the number starts with (+1, +44, +353…).
              for (const c of [digits.slice(0, 3), digits.slice(0, 2), digits.slice(0, 1)].filter((c, i, all) => c && all.indexOf(c) === i)) {
                if (low(codeBox.value).startsWith(`+${c} `) || !(await choose(codeBox, `+${c} `, { typed: [`+${c}`] }))) {
                  done = c;
                  break;
                }
              }
              if (done) {
                value = value.replace(new RegExp(`^\\s*\\+\\s*${done.split("").join("[\\s.-]*")}[\\s.()-]*`), "");
                if (done !== "1") report.filled.push(`Phone country code (+${done})`);
              } else report.failed.push(`Phone country code: no code matches "+${digits}"; pick it on the page`);
            }
          }
          if (text.value !== value) {
            text.focus();
            await setValue(text, text.maxLength > 0 ? value.slice(0, text.maxLength) : value);
            text.blur();
            fire(text, "blur");
          }
          flash(text);
        } else reason = "unsupported field";
      }
    } catch (e) {
      reason = e.message;
    }
    if (reason) report.failed.push(`${label}: ${reason}`);
    else report.filled.push(label);
  }

  if (!report.filled.length && !report.attached) {
    return { ...report, ok: false, error: report.failed.length ? `Nothing was filled: ${report.failed.join("; ")}` : "Nothing to fill: get the form answers first." };
  }
  return report;
}
