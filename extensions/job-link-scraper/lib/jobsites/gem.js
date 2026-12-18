// Gem: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

export default {
  id: "gem",
  name: "Gem",
  home: "https://jobs.gem.com/",
  // jobs.gem.com/<board>/<job post id>: the job and its application form on one page. The id is
  // base64url ("am9icG9zdDo…" is "jobpost:…"), so its case matters.
  match: (url) => /^https:\/\/jobs\.gem\.com\/[^/?#]+\/[A-Za-z0-9_-]{16,}\/?([?#]|$)/.test(url || ""),
  jobKey: (url) => {
    const m = String(url || "").match(/^https?:\/\/jobs\.gem\.com\/([^/?#]+)\/([A-Za-z0-9_-]{16,})\/?([?#]|$)/);
    return m ? `gem/${m[1].toLowerCase()}/${m[2]}` : "";
  },
  jobHint: "Open a Gem job page, e.g. https://jobs.gem.com/nimble/am9icG9zdDqXorwwHKSdC3im6gRfW3n6.",
  formHint: "The application form is on the job page (below the description): it is read from Gem's own data.",
  readJob: readGemJob,
  grabNote: (r) => (r.extra?.formHidden ? "This job has no application form on Gem: apply the way its description says." : ""),
  questions: "page",
  write: [],
  fill: fillGemApply,
  applyHint: "Check every field of the Gem form (and the voluntary questions at the end), then click Apply there.",
};

// ======================= Gem =======================

/**
 * Gem job page, jobs.gem.com/<board>/<job post id> (runs in the page). The page is a React app
 * that loads the job and its application form from Gem's public GraphQL API on the same site
 * (/api/public/graphql, no sign-in), so both are read from there with the same query the page
 * makes. The voluntary self-identification (Gender, Race, Veteran status, Disability status) has
 * fixed options in Gem's code; it is asked when the job's EEOC settings say so. When the API
 * answers nothing, the job text is read from the page itself.
 */
export async function readGemJob() {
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
  /** "FULL_TIME" -> "Full time". */
  const words = (s) => clean(String(s || "").replace(/[-_]+/g, " ").toLowerCase()).replace(/^./, (c) => c.toUpperCase());

  const m = location.pathname.match(/^\/([^/]+)\/([A-Za-z0-9_-]{16,})\/?$/);
  const board = m ? decodeURIComponent(m[1]) : "";
  const extId = m ? m[2] : "";
  const url = board && extId ? `https://jobs.gem.com/${encodeURIComponent(board)}/${extId}` : location.href.split(/[?#]/)[0];

  let post = null;
  let fq = null;
  let fetchError = "";
  if (board && extId) {
    try {
      const LOC = "locations { id name city isoCountry isRemote }";
      const query =
        "query ExternalJobPosting($boardId: String!, $extId: String!) { " +
        "oatsExternalJobPosting(boardId: $boardId, extId: $extId) { id title descriptionHtml extId firstPublishedTsSec companyUrl isApplicationFormHidden " +
        "applicationFormTemplate { id includeEeoc eeocConfig { includeRaceXGender includeVeteranStatus includeDisabilityStatus } } " +
        `${LOC} job { id locationType employmentType requisitionId teamDisplayName department { id name } ${LOC} } ` +
        "jobPostSectionHtml { introHtml outroHtml } compensationHtml } " +
        "oatsJobPostFieldsAndQuestions(jobBoardVanityPath: $boardId, jobPostExtId: $extId) { fields { fieldType isRequired } " +
        "questions { extId answerType displayType fileType text description isRequired options { extId value } numericRatingRange } " +
        "demographicSurvey { extId surveyType questions { extId answerType displayType text description options { extId value } } } } }";
      const res = await fetch("/api/public/graphql", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "include",
        body: JSON.stringify({ operationName: "ExternalJobPosting", variables: { boardId: board, extId }, query }),
      });
      const data = await res.json().catch(() => null);
      post = data?.data?.oatsExternalJobPosting || null;
      fq = data?.data?.oatsJobPostFieldsAndQuestions || null;
      if (!post) fetchError = clean(data?.errors?.[0]?.message) || `HTTP ${res.status}`;
    } catch (e) {
      fetchError = String(e?.message || e);
    }
  }
  const job = post?.job || {};
  const company = clean(job.teamDisplayName || (board ? board.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : ""));

  // ---- the application form: [{ id, label, kind, type, required, options, multiple }] ----
  // The standard fields, by Gem's field type: their ids name them for the Applicant profile; the
  // labels are the page's own.
  const FIELDS = {
    FIRST_NAME: ["first_name", "First name", "text", ""],
    LAST_NAME: ["last_name", "Last name", "text", ""],
    EMAIL: ["email", "Email", "text", "email"],
    PHONE: ["phone", "Phone number", "text", "tel"],
    LOCATION: ["location", "Location", "text", ""],
    LINKEDIN_URL: ["linkedin", "LinkedIn URL", "text", ""],
    COMPANY: ["current_company", "Company", "text", ""],
    JOB_TITLE: ["current_title", "Job title", "text", ""],
  };
  const KIND = { SHORT_TEXT: "text", LONG_TEXT: "textarea", SINGLE_SELECT: "select", MULTI_SELECT: "multi", NUMERIC_RATING: "select" };
  const form = [];
  let resumeUpload = null;
  const skipped = [];
  for (const f of Array.isArray(fq?.fields) ? fq.fields : []) {
    if (f?.fieldType === "RESUME") resumeUpload = { required: !!f.isRequired };
    else if (f?.fieldType === "COVER_LETTER") continue; // a cover letter is left empty (as on Greenhouse)
    else if (FIELDS[f?.fieldType]) {
      const [id, label, kind, type] = FIELDS[f.fieldType];
      form.push({ id, label, kind, type, required: !!f.isRequired, options: [], multiple: false, style: "", description: "" });
    } else if (f?.fieldType) skipped.push(words(f.fieldType));
  }
  /** A question of the form (or of the company's demographic survey). */
  const addQuestion = (q, prefix, required) => {
    const label = clean(q?.text);
    if (!q?.extId || !label) return;
    const kind = KIND[q.answerType];
    if (!kind) {
      if (q.answerType !== "DISPLAY_ONLY") skipped.push(label);
      return;
    }
    const options =
      q.answerType === "NUMERIC_RATING"
        ? Array.from({ length: Number(q.numericRatingRange) || 5 }, (_, i) => String(i + 1))
        : (Array.isArray(q.options) ? q.options : []).map((o) => clean(o?.value)).filter(Boolean);
    form.push({
      id: `${prefix}${q.extId}`,
      label,
      kind,
      type: "",
      required,
      options,
      multiple: q.answerType === "MULTI_SELECT",
      style: "",
      description: htmlToText(q.description).slice(0, 300),
    });
  };
  for (const q of Array.isArray(fq?.questions) ? fq.questions : []) addQuestion(q, "gem.", !!q?.isRequired);

  // Voluntary Self-Identification: shown on the page when the job's EEOC settings ask for it
  // (the page is checked too when its form is showing).
  const DECLINE = "Decline to self-identify";
  const EEO = [
    ["gender", "Gender", "includeRaceXGender", ["Male", "Female", DECLINE]],
    ["race", "Race", "includeRaceXGender", [
      "Hispanic or Latino",
      "White (Not Hispanic or Latino)",
      "Black or African American (Not Hispanic or Latino)",
      "Native Hawaiian or Other Pacific Islander (Not Hispanic or Latino)",
      "Asian (Not Hispanic or Latino)",
      "American Indian or Alaskan Native (Not Hispanic or Latino)",
      "Two or more races (Not Hispanic or Latino)",
      DECLINE,
    ]],
    ["veteran_status", "Veteran status", "includeVeteranStatus", [
      "I identify as one or more of the classifications of a protected veteran listed above",
      "I am not a protected veteran",
      "I decline to self-identify for protected veteran status",
    ]],
    ["disability_status", "Disability status", "includeDisabilityStatus", [
      "Yes, I have a disability, or have had one in the past",
      "No, I do not have a disability and have not had one in the past",
      "I decline to self-identify for disability status",
    ]],
  ];
  const pageLabels = new Set([...document.querySelectorAll('[class*="bodyImportant"]')].map((e) => clean(e.textContent).replace(/\s*\*$/, "").toLowerCase()));
  const formOnPage = pageLabels.size > 0;
  const eeoc = post?.applicationFormTemplate?.eeocConfig || {};
  for (const [id, label, flag, options] of EEO) {
    if (formOnPage ? pageLabels.has(label.toLowerCase()) : eeoc[flag]) {
      form.push({ id, label, kind: "select", type: "", required: false, options, multiple: false, style: "", description: "" });
    }
  }
  for (const q of Array.isArray(fq?.demographicSurvey?.questions) ? fq.demographicSurvey.questions : []) addQuestion(q, "gem.survey.", false);

  // Standard contact questions say nothing about the job; the others do.
  const questions = form
    .filter((q) => /^gem\.(?!survey\.)/.test(q.id))
    .map((q) => `${q.label}${q.required ? " (required)" : ""}`);
  const locations = (Array.isArray(post?.locations) && post.locations.length ? post.locations : job.locations || [])
    .map((l) => clean(l?.name || [l?.city, l?.isoCountry].filter(Boolean).join(", ")))
    .filter(Boolean);
  const posted = Number(post?.firstPublishedTsSec) ? new Date(post.firstPublishedTsSec * 1000).toISOString().slice(0, 10) : "";
  const details = post
    ? [
        ["Company", company],
        ["Company website", post.companyUrl],
        ["Department", job.department?.name],
        ["Job location", locations.join(" | ")],
        ["Workplace", job.locationType && words(job.locationType)],
        ["Employment", job.employmentType && words(job.employmentType)],
        ["Compensation", htmlToText(post.compensationHtml).replace(/\n+/g, " ")],
        ["Requisition ID", job.requisitionId],
        ["Posted", posted],
        ["Application questions", questions.join(" | ")],
      ]
        .filter(([, v]) => v != null && String(v).trim())
        .map(([k, v]) => `${k}: ${clean(v)}`)
        .join("\n")
    : "";

  // The job post's intro, description, compensation and outro, as the page shows them.
  let jobDesc = post
    ? [post.jobPostSectionHtml?.introHtml, post.descriptionHtml, post.compensationHtml, post.jobPostSectionHtml?.outroHtml]
        .map(htmlToText)
        .filter(Boolean)
        .join("\n\n")
    : "";
  let source = post ? "Gem job data" : "";
  let jobTitle = clean(post?.title);
  if (!jobDesc) {
    // No job data (the site changed?): the selection, else the page's text.
    const selection = String(window.getSelection() || "").trim();
    const main = document.getElementById("content") || document.querySelector("main") || document.body;
    jobDesc = clean(selection || shownText(main) || "").slice(0, 30000);
    source = selection ? "your selection" : `page text (job data not found${fetchError ? `: ${fetchError}` : ""})`;
    jobTitle ||= clean(document.querySelector('meta[property="og:title"]')?.content || document.title);
    // A removed job ("Job not found … this job post may have been removed"): nothing to score or bid on.
    if (!selection && /^\s*job not found\b|this job post may have been removed/i.test(jobDesc)) {
      jobDesc = "";
      fetchError = "the job was removed";
    }
  }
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
    extra: { source, skipped, formHidden: !!post?.isApplicationFormHidden },
  };
}

/**
 * Fill a Gem application form (runs in the page). The form is below the job description; its
 * fields have no ids or names, so each answer goes into the field whose label is the answer's
 * label: text boxes, dropdowns (the button opens a menu, the matching option is clicked), radio
 * and checkbox lists, and rating buttons. The resume is attached first (Gem reads it and may fill
 * in fields from it), then the answers. Never submits.
 *   values:  unused (Gem has no AI-written text: a cover letter is left empty).
 *   form:    { answers: [{ id, label, kind, multiple, value }], resume: { name, type, base64 } | null }
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], opened, openedText, attached }.
 */
export async function fillGemApply(values, labels, form = {}) {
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
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    fire(el, "input");
    fire(el, "change");
  };
  const flash = (el) => {
    const old = el.style.outline;
    el.style.outline = "2px solid #16a34a";
    setTimeout(() => (el.style.outline = old), 1500);
  };

  // ---- the fields: a label (the "bodyImportant" text, " *" when required) and its control ----
  const CONTROLS = 'input, textarea, button, [role="radio"], [role="checkbox"]';
  const labelText = (el) => low([...el.childNodes].filter((n) => n.nodeType === 3 || !/asterisk/i.test(n.className || "")).map((n) => n.textContent).join(" ")).replace(/\s*\*$/, "");
  const labelEls = () => {
    const els = [...document.querySelectorAll('[class*="bodyImportant"]')];
    return els.length ? els : [...document.querySelectorAll("#content span, #content div")].filter((e) => e.children.length <= 1);
  };
  /** The box holding the field labelled `label` (the smallest ancestor of the label with a control). */
  const boxOf = (label) => {
    const want = low(label).replace(/\s*\*$/, "");
    const el = labelEls().find((e) => labelText(e) === want) || labelEls().find((e) => want.length > 20 && labelText(e).startsWith(want.slice(0, 60)));
    for (let box = el?.parentElement; box && box !== document.body; box = box.parentElement) {
      // Up to another field's label: this one has no control of its own.
      if (box.querySelectorAll('[class*="bodyImportant"]').length > 1) return null;
      if (box.querySelector(CONTROLS)) return box;
    }
    return null;
  };
  const hasFile = (box) => /\.(pdf|docx?)\b/i.test(box?.innerText || "");

  const report = { ok: true, filled: [], failed: [], opened: false, openedText: "", attached: "" };
  if (!document.querySelector('input[type="file"], textarea, [class*="bodyImportant"]')) {
    return { ok: false, error: "No Gem application form on this page. Open the job's page on jobs.gem.com (the form is below the description), then Fill again." };
  }

  // ---- Resume upload (first: Gem reads the resume and may fill in fields from it) ----
  if (form.resume?.base64) {
    const box = boxOf("Resume");
    const input = box?.querySelector('input[type="file"]');
    if (!input) report.failed.push("Resume: no upload on the page");
    else if (!hasFile(box)) {
      try {
        const bytes = Uint8Array.from(atob(form.resume.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.resume.name, { type: form.resume.type }));
        input.files = dt.files;
        fire(input, "input");
        fire(input, "change");
        for (let i = 0; i < 25 && !hasFile(box) && !/parsing resume/i.test(box.innerText); i++) await sleep(200);
        // "Parsing resume...": wait for it to finish, so it doesn't overwrite the answers below.
        for (let i = 0; i < 100 && /parsing resume/i.test(box.innerText); i++) await sleep(200);
        await sleep(300);
        report.attached = form.resume.name;
      } catch (e) {
        report.failed.push(`Resume: ${e.message}`);
      }
    }
  }

  // ---- dropdown: open its menu, click the matching option ----
  const MENU_ITEMS = '[role="listbox"] [role="option"], [data-floating-ui-portal] [role="menuitem"], [role="menu"] [role="menuitem"]';
  const best = (items, want, text) => {
    const w = low(want);
    return items.find((o) => text(o) === w) || items.find((o) => text(o).startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(text(o))) || items.find((o) => text(o).includes(w)) || null;
  };
  const choose = async (button, want) => {
    if (low(button.textContent) === low(want)) return null; // already chosen
    await humanClick(button);
    let items = [];
    for (let i = 0; i < 20 && !items.length; i++) {
      await sleep(100);
      items = [...document.querySelectorAll(MENU_ITEMS)].filter(visible);
    }
    if (!items.length) return "its list of options did not open";
    const opt = best(items, want, (o) => low(o.textContent));
    if (!opt) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await humanClick(button); // closes the menu
      await sleep(150);
      return `no option matches "${want}"`;
    }
    await humanClick(opt);
    await sleep(200);
    return null;
  };
  const optionLabel = (i) => low(i.labels?.[0]?.textContent || i.closest("label")?.textContent || i.getAttribute("aria-label") || i.textContent || i.value);

  for (const a of Array.isArray(form.answers) ? form.answers : []) {
    const value = String(a.value ?? "").trim();
    if (!value) continue;
    const label = a.label || a.id;
    let reason = null;
    try {
      const box = boxOf(label);
      const wants = a.kind === "multi" ? value.split(/\s*\|\s*/).filter(Boolean) : [value];
      const radios = box ? [...box.querySelectorAll('input[type="radio"], [role="radio"]')] : [];
      const checks = box ? [...box.querySelectorAll('input[type="checkbox"], [role="checkbox"]')] : [];
      const text = box?.querySelector('textarea, input:not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([type="hidden"])');
      const buttons = box ? [...box.querySelectorAll('button[type="button"]')].filter((b) => !/^(expand|collapse)$/i.test(clean(b.textContent))) : [];
      const rating = buttons.length > 1 && buttons.every((b) => /^\d+$/.test(clean(b.textContent)));
      if (!box) reason = "field not found on the page";
      else if (radios.length) {
        const r = best(radios, value, optionLabel);
        if (!r) reason = `no option matches "${value}"`;
        else {
          if (!(r.checked || r.getAttribute("aria-checked") === "true")) await humanClick(r);
          flash(box);
        }
      } else if (checks.length) {
        for (const w of wants) {
          const c = best(checks, w, optionLabel);
          if (!c) reason = `no option matches "${w}"`;
          else if (!(c.checked || c.getAttribute("aria-checked") === "true")) await humanClick(c);
        }
        if (!reason) flash(box);
      } else if (rating) {
        const b = buttons.find((x) => clean(x.textContent) === String(parseInt(value, 10)));
        if (!b) reason = `no rating "${value}"`;
        else {
          await humanClick(b);
          flash(box);
        }
      } else if (text) {
        if (text.value !== value) {
          text.focus();
          await setValue(text, text.maxLength > 0 ? value.slice(0, text.maxLength) : value);
          text.blur();
          fire(text, "blur");
        }
        flash(text);
      } else if (buttons.length) {
        reason = await choose(buttons[0], wants[0]);
        if (!reason) flash(buttons[0]);
      } else reason = "unsupported field";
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
