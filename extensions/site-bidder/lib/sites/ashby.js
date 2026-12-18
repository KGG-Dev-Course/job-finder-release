// Ashby: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { UUID, keyBy } from "./keys.js";

export default {
  id: "ashby",
  name: "Ashby",
  home: "https://jobs.ashbyhq.com/",
  // jobs.ashbyhq.com/<company>/<job id> (Overview tab) and .../<job id>/application (Application tab).
  match: (url) => new RegExp(`^https://jobs\\.ashbyhq\\.com/[^/?#]+/${UUID}(/application)?/?([?#]|$)`, "i").test(url || ""),
  jobKey: keyBy("ashby", new RegExp(`^https?://jobs\\.ashbyhq\\.com/[^/?#]+/(${UUID})`, "i")),
  jobHint:
    "Open an Ashby job page (its Overview or Application tab), e.g. https://jobs.ashbyhq.com/phantom/f4fcc35e-bdc0-498b-a5f0-ac553d146531.",
  formHint: "Open the job on the tab (its Overview or Application tab): the form is read from Ashby's own data.",
  readJob: readAshbyJob,
  questions: "page",
  answersReveal: true,
  write: [],
  fill: fillAshbyApply,
  applyHint: "Check every field of the Ashby form (and the voluntary questions at the end), then click Submit Application there.",
};

// ======================= Ashby =======================

/**
 * Ashby job page, Overview or Application tab (runs in the page). The page is a React app: the
 * job is in window.__appData.posting, and the application form (and the voluntary EEO survey)
 * comes from Ashby's own GraphQL API (the same request the Application tab makes), so Grab works
 * from either tab. When the API answers nothing, the form is read from the Application tab's
 * fields and the job text from the page itself.
 */
export async function readAshbyJob({ probe = null } = {}) {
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
  /** "FullTime" -> "Full time". */
  const words = (s) => clean(String(s || "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()).replace(/^./, (c) => c.toUpperCase());

  const m = location.pathname.match(/^\/([^/]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const board = m ? decodeURIComponent(m[1]) : "";
  const jobId = m ? m[2].toLowerCase() : "";
  const url = board && jobId ? `https://jobs.ashbyhq.com/${encodeURIComponent(board)}/${jobId}` : location.href.split(/[?#]/)[0];

  let appData = null;
  try {
    appData = window.__appData;
  } catch {
    /* none */
  }
  // __appData is from the first page load: only use it when it is this job (in-app navigation).
  const appPost = appData?.posting && String(appData.posting.id || "").toLowerCase() === jobId ? appData.posting : null;
  const org = appData?.organization || {};

  // The job and its forms from Ashby's API.
  let api = null;
  const F = "sections { title fieldEntries { ... on FormFieldEntry { id field isRequired descriptionHtml isHidden } } }";
  const query =
    "query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { " +
    "id title departmentName locationName secondaryLocationNames workplaceType employmentType descriptionHtml compensationTierSummary scrapeableCompensationSalarySummary applicationDeadline " +
    `applicationForm { id sourceFormDefinitionId ${F} } surveyForms { id ${F} } } }`;
  if (board && jobId) {
    try {
      const res = await fetch("/api/non-user-graphql?op=ApiJobPosting", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ operationName: "ApiJobPosting", variables: { organizationHostedJobsPageName: board, jobPostingId: jobId }, query }),
      });
      if (res.ok) api = (await res.json())?.data?.jobPosting || null;
    } catch {
      /* the API changed or failed: page data and the page itself below */
    }
    // Questions shown on a condition (the sponsorship Yes / No once the Location is in the U.S.):
    // Ashby's server adds them to the form once the answers are set. With `probe` ({ path: answer }),
    // the answers are set on a form of its own (no cookies: not the one on the page; never
    // submitted), and the form it then returns is the one read below.
    const form0 = api?.applicationForm;
    if (probe && form0?.id && form0.sourceFormDefinitionId) {
      try {
        const gql = async (op, q, variables) => {
          const r = await fetch(`/api/non-user-graphql?op=${op}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "omit",
            body: JSON.stringify({ operationName: op, variables, query: q }),
          });
          return r.ok ? (await r.json())?.data : null;
        };
        const SET =
          "mutation ApiSetFormValue($organizationHostedJobsPageName: String!, $formRenderIdentifier: String!, $path: String!, $value: JSON, $formDefinitionIdentifier: String!) { " +
          "setFormValue(organizationHostedJobsPageName: $organizationHostedJobsPageName, formRenderIdentifier: $formRenderIdentifier, path: $path, value: $value, formDefinitionIdentifier: $formDefinitionIdentifier) { id sourceFormDefinitionId " +
          F +
          " } }";
        const GEO =
          "query ApiAutocompleteGeoLocation($text: String!, $locationTypes: [GeoLocationType!]) { result: autocompleteGeoLocation(text: $text, locationTypes: $locationTypes) { suggestions { name geoLocationPath { name type providerLocationId } } } }";
        // A form of its own (the page's may hold your answers already).
        const own = (await gql("ApiJobPosting", query, { organizationHostedJobsPageName: board, jobPostingId: jobId }))?.jobPosting?.applicationForm;
        let render = own?.id ? own : null;
        const yes = (v) => (/^(y|yes|true)\b/i.test(v) ? true : /^(n|no|false)\b/i.test(v) ? false : null);
        const pick = (f, v) => (Array.isArray(f.selectableValues) ? f.selectableValues : []).find((o) => clean(o.label ?? o.value).toLowerCase() === clean(v).toLowerCase())?.value;
        // Set each answer the form's conditions may look at; every set returns the form as it is now.
        // A question it adds is set too when it has an answer (on a later Scrape).
        const entries = (r) => (r?.sections || []).flatMap((s) => s.fieldEntries || []);
        const setPaths = new Set();
        for (let round = 0; render && round < 3; round++) {
          const before = entries(render).length;
          for (const e of entries(render)) {
            const f = e?.field;
            const answer = f && clean(probe[f.path]);
            if (!answer || e.isHidden || setPaths.has(f.path)) continue;
            setPaths.add(f.path);
            let value;
            if (f.type === "Location") {
              const s = (await gql("ApiAutocompleteGeoLocation", GEO, { text: answer.slice(0, 80), locationTypes: f.locationTypes || ["Country", "Region", "City"] }))?.result?.suggestions?.[0];
              const last = s?.geoLocationPath?.at(-1);
              if (last) value = { text: s.name, providerLocationId: last.providerLocationId };
            } else if (f.type === "Boolean") value = yes(answer);
            else if (f.type === "ValueSelect") value = pick(f, answer);
            else if (f.type === "MultiValueSelect") value = answer.split(/\s*\|\s*/).map((a) => pick(f, a)).filter((x) => x != null);
            if (value == null || (Array.isArray(value) && !value.length)) continue;
            const next = (await gql("ApiSetFormValue", SET, {
              organizationHostedJobsPageName: board,
              formRenderIdentifier: render.id,
              path: f.path,
              value,
              formDefinitionIdentifier: render.sourceFormDefinitionId,
            }))?.setFormValue;
            if (next?.sections) render = next;
          }
          if (entries(render).length === before) break;
        }
        if (render?.sections) api.applicationForm = render;
      } catch {
        /* the form as first read */
      }
    }
  }
  const post = { ...(appPost || {}) };
  for (const [k, v] of Object.entries(api || {})) if (v != null) post[k] = v;

  const company = clean(
    (org.name && (!board || String(org.hostedJobsPageSlug || "").toLowerCase() === board.toLowerCase()) && org.name) ||
      (document.title.match(/@\s*(.+)$/) || [])[1] ||
      board
  );

  // ---- the application form: [{ id, label, kind, type, required, options, multiple }] ----
  // Url: link questions such as "LinkedIn Profile", "GitHub", "Portfolio".
  const KIND = { String: "text", Email: "text", Phone: "text", Number: "text", Date: "text", Location: "text", SocialLink: "text", Url: "text", LongText: "textarea", ValueSelect: "select", MultiValueSelect: "multi", Boolean: "select" };
  const TYPE = { Email: "email", Phone: "tel", Number: "number", Date: "date", Url: "url", SocialLink: "url" };
  const isCover = (label) => /cover\s*letter/i.test(label || "");
  // The text-message consent radios Ashby shows under a Phone field (Yes / No): one group named
  // "communicationConsent", or one per channel ("smsConsent", "whatsAppConsent").
  const SMS_CONSENT = 'input[type="radio"][name$="Consent"]';
  const form = [];
  let resumeUpload = null;
  const skipped = [];
  const sections = [
    ...(post.applicationForm?.sections || []),
    ...(Array.isArray(post.surveyForms) ? post.surveyForms : []).flatMap((f) => f?.sections || []),
  ];
  for (const sec of sections) {
    for (const e of Array.isArray(sec?.fieldEntries) ? sec.fieldEntries : []) {
      const f = e?.field;
      if (!f?.path || e.isHidden || f.isDeactivated) continue;
      // An untitled field (Base Operations' Location has no title): named by its type, so it is
      // answered as one (else its id is the label, and AI writes an essay for a location).
      const label = clean(f.title || f.humanReadablePath) || { Location: "Location", Email: "Email", Phone: "Phone", Url: "Website", SocialLink: "Website", Date: "Date" }[f.type] || f.path;
      if (f.path === "_systemfield_resume") {
        resumeUpload = { required: !!e.isRequired };
        continue;
      }
      // A cover letter question is left empty (as on Greenhouse).
      if (isCover(label) && /^(String|LongText|File)$/.test(f.type)) continue;
      const kind = KIND[f.type];
      if (!kind) {
        skipped.push(label);
        continue;
      }
      form.push({
        id: f.path,
        label,
        kind,
        type: TYPE[f.type] || "",
        required: !!e.isRequired,
        options: f.type === "Boolean" ? ["Yes", "No"] : (Array.isArray(f.selectableValues) ? f.selectableValues : []).map((v) => clean(v?.label ?? v?.value)).filter(Boolean),
        multiple: f.type === "MultiValueSelect",
        style: "",
        description: htmlToText(e.descriptionHtml).slice(0, 300),
      });
    }
  }

  // The Application tab's fields when it is open. With no form from the API: all of them. Else
  // those the API leaves out: questions the page shows only on a condition (LangChain's "Will you
  // now, or in the future, require sponsorship…?" Yes / No, once the Location is in the U.S.),
  // each placed after the field above it on the page.
  const fromApi = sections.length > 0;
  const above = [];
  for (const box of document.querySelectorAll(".ashby-application-form-container [data-field-path]")) {
    const id = box.getAttribute("data-field-path");
    const before = [...above];
    above.push(id);
    if (fromApi && (form.some((q) => q.id === id) || /^_systemfield_/.test(id))) continue;
    const title = box.querySelector(".ashby-application-form-question-title");
    const label = clean(title?.textContent) || id;
    // Ashby marks a required question by its title's class ("_required_…": the asterisk is CSS).
    const required = !!box.querySelector("[required]") || /\*\s*$/.test(label) || /(^|\s)_required_/.test(title?.className || "");
    const file = box.querySelector('input[type="file"]');
    if (id === "_systemfield_resume" || (file && /resume|\bcv\b/i.test(label))) {
      resumeUpload ||= { required };
      continue;
    }
    if (isCover(label)) continue;
    if (file) continue;
    // The Phone box also holds the text-message consent radios: not the field's own options.
    const RADIO = `input[type="radio"]:not(${SMS_CONSENT})`;
    const optionLabels = (sel) => [...box.querySelectorAll(sel)].map((i) => clean(i.labels?.[0]?.textContent || i.closest("label")?.textContent)).filter(Boolean);
    let q = null;
    if (box.querySelector("button[data-option]")) q = { kind: "select", options: ["Yes", "No"] };
    else if (box.querySelector(RADIO)) q = { kind: "select", options: optionLabels(RADIO) };
    else if (box.querySelector('input[type="checkbox"]')) q = { kind: "multi", options: optionLabels('input[type="checkbox"]'), multiple: true };
    else if (box.querySelector("textarea")) q = { kind: "textarea" };
    else if (box.querySelector("input")) {
      const t = box.querySelector("input").type;
      q = { kind: "text", type: t === "email" ? "email" : t === "tel" ? "tel" : t === "url" ? "url" : "" };
    }
    if (!q) continue;
    const entry = { id, label, type: "", required, options: [], multiple: false, style: "", description: "", ...q };
    // After the nearest field above it that is in the form (else at the end).
    const at = fromApi ? Math.max(-1, ...before.map((b) => form.findIndex((x) => x.id === b))) : -1;
    if (at >= 0) form.splice(at + 1, 0, entry);
    else form.push(entry);
  }

  // The Phone field's text-message consent (on the Application tab only; not in the API's form):
  // a Yes / No question per radio group, right after the phone. Its id is "<phone path>__sms_consent"
  // (the single "communicationConsent" group) or "<phone path>__<group name>" ("__smsConsent",
  // "__whatsAppConsent").
  for (const radio of document.querySelectorAll(`.ashby-application-form-container [data-field-path] ${SMS_CONSENT}[value="given"]`)) {
    const path = radio.closest("[data-field-path]").getAttribute("data-field-path");
    const id = radio.name === "communicationConsent" ? `${path}__sms_consent` : `${path}__${radio.name}`;
    if (form.some((q) => q.id === id)) continue;
    // After the phone and the consent questions already added for it.
    let at = form.findIndex((q) => q.id === path);
    if (at >= 0) while (form[at + 1]?.id.startsWith(`${path}__`)) at++;
    const desc = radio.closest("[data-field-path]").querySelector(".ashby-application-form-texting-consent-description");
    const company = clean(desc?.textContent.match(/\bfrom (.+?) regarding/i)?.[1]);
    // The channel's own name above its radios ("SMS", "WhatsApp").
    const channel = clean(radio.closest("li")?.querySelector("p")?.textContent);
    const what = channel && radio.name !== "communicationConsent" ? `${channel} message` : "text message";
    form.splice(at >= 0 ? at + 1 : form.length, 0, {
      id,
      label: `Do you agree to receive ${what} updates${company ? ` from ${company}` : ""} about your application?`,
      kind: "select",
      type: "",
      required: false,
      options: ["Yes", "No"],
      multiple: false,
      style: "",
      description: `${channel && radio.name !== "communicationConsent" ? channel : "Text message"} consent under the Phone Number field`,
    });
  }

  // Standard contact / file questions say nothing about the job; the others do.
  const questions = form
    .filter((q) => !/^_systemfield_|__(sms_consent|\w+Consent)$/.test(q.id) && !/^(phone|phone number|linkedin|linkedin profile|website|github|portfolio)$/i.test(q.label))
    .map((q) => `${q.label}${q.required ? " (required)" : ""}`);
  const locations = [post.locationName, ...(Array.isArray(post.secondaryLocationNames) ? post.secondaryLocationNames : []).map((l) => (typeof l === "string" ? l : l?.locationName || l?.name))]
    .map(clean)
    .filter(Boolean);
  const details = [
    ["Company", company],
    ["Department", post.departmentName],
    ["Job location", locations.join(" | ")],
    ["Workplace", post.workplaceType && words(post.workplaceType)],
    ["Employment", post.employmentType && words(post.employmentType)],
    ["Compensation", post.compensationTierSummary || post.scrapeableCompensationSalarySummary],
    ["Application deadline", post.applicationDeadline && String(post.applicationDeadline).slice(0, 10)],
    ["Application questions", questions.join(" | ")],
  ]
    .filter(([, v]) => v != null && String(v).trim())
    .map(([k, v]) => `${k}: ${clean(v)}`)
    .join("\n");

  let jobDesc = htmlToText(post.descriptionHtml);
  let source = api || appPost ? "page data" : "";
  let jobTitle = clean(post.title);
  if (!jobDesc) {
    // No job data (the site changed?): the selection, else the page's text.
    const selection = String(window.getSelection() || "").trim();
    const main = document.querySelector(".ashby-job-posting-left-pane")?.parentElement || document.querySelector("main") || document.body;
    jobDesc = clean(selection || shownText(main) || "").slice(0, 30000);
    source = selection ? "your selection" : "page text (job data not found)";
    jobTitle ||= clean(document.querySelector(".ashby-job-posting-heading, h1")?.textContent || document.title.split("@")[0]);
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
    extra: { source, skipped },
  };
}

/**
 * Fill an Ashby application form (runs in the page). Opens the Application tab when the
 * Overview tab is showing. Never submits.
 *   values:  unused (Ashby has no AI-written text: a cover letter question is left empty).
 *   form:    { answers: [{ id, label, kind, multiple, value }], resume: { name, type, base64 } | null }
 *            Each answer goes into the field whose data-field-path is its id: text boxes, Yes/No
 *            buttons, radio and checkbox lists, and the type-ahead dropdowns (Location and long
 *            option lists: typed, then the matching option is clicked). The resume is attached
 *            to the Resume upload when it is still empty.
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], opened, openedText, attached }.
 */
export async function fillAshbyApply(values, labels, form = {}) {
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
  const flash = (el) => {
    const box = el.closest("[data-field-path]") || el;
    const old = box.style.outline;
    box.style.outline = "2px solid #16a34a";
    setTimeout(() => (box.style.outline = old), 1500);
  };
  const FIELDS = ".ashby-application-form-container [data-field-path]";
  const SMS_CONSENT = 'input[type="radio"][name$="Consent"]';
  const boxOf = (id) => document.querySelector(`[data-field-path="${CSS.escape(id)}"]`);
  const titleOf = (box) => clean(box?.querySelector(".ashby-application-form-question-title")?.textContent);
  const hasFile = (box) => /\.(pdf|docx?|odt|rtf|txt|md)\b/i.test(box?.innerText || "");
  /** Attach a file to the upload input in `box`; waits for Ashby's upload to finish. */
  const attach = async (box, file) => {
    const input = box.querySelector('input[type="file"]');
    if (!input) throw new Error("no upload on the page");
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    fire(input, "input");
    fire(input, "change");
    for (let i = 0; i < 50 && !hasFile(box); i++) await sleep(200);
  };

  const report = { ok: true, filled: [], failed: [], opened: false, openedText: "", attached: "" };

  // ---- the Application tab ----
  if (!document.querySelector(FIELDS)) {
    const tab =
      document.querySelector(".ashby-job-posting-right-pane-application-tab") ||
      [...document.querySelectorAll('a, button, [role="tab"]')].find((b) => visible(b) && /^\s*(application|apply for this job)\s*$/i.test(b.textContent || ""));
    if (!tab) return { ok: false, error: "No Ashby application form on this page. Open the job's Application tab, then Fill again." };
    await humanClick(tab);
    report.opened = true;
    report.openedText = "opened the Application tab";
    for (let i = 0; i < 60 && !document.querySelector(FIELDS); i++) await sleep(150);
    if (!document.querySelector(FIELDS)) return { ...report, ok: false, error: "Opened the Application tab, but the form did not show up. Wait for it to load, then Fill again." };
    await sleep(300);
  }

  // ---- Resume upload (first, so nothing it may change overwrites the answers below) ----
  if (form.resume?.base64) {
    const box = boxOf("_systemfield_resume");
    if (box && !hasFile(box)) {
      try {
        const bytes = Uint8Array.from(atob(form.resume.base64), (c) => c.charCodeAt(0));
        await attach(box, new File([bytes], form.resume.name, { type: form.resume.type }));
        report.attached = form.resume.name;
      } catch (e) {
        report.failed.push(`Resume: ${e.message}`);
      }
    }
  }

  // ---- type-ahead dropdown: type the answer, click the matching option ----
  const pickBest = (opts, want, loose) => {
    const w = low(want);
    const text = (o) => low(o.textContent);
    const exact = opts.find((o) => text(o) === w) || opts.find((o) => text(o).startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(text(o))) || opts.find((o) => text(o).includes(w));
    if (exact || !loose || !opts.length) return exact || null;
    // Locations: "Austin, TX, USA" vs "Austin, Texas, United States": same city, same last part; else the first result.
    const [first, ...rest] = w.split(/\s*,\s*/);
    return opts.find((o) => text(o).startsWith(first) && (!rest.length || text(o).includes(rest[rest.length - 1]))) || opts[0];
  };
  const optionsFor = (input) => {
    const list = document.getElementById(input.getAttribute("aria-controls") || "");
    return list ? [...list.querySelectorAll('[role="option"]')].filter(visible) : [];
  };
  /**
   * The places that hold a location, from Ashby's place search: "Bartlett" -> ["Illinois", "United
   * States"]. For a Location field that lists only countries and states (LucidLink's "City, Country
   * of residence"), where the city itself is never an option. [] when the search fails.
   */
  const widerPlaces = async (want) => {
    try {
      const base = /(^|\.)ashbyhq\.com$/.test(location.hostname) ? "" : "https://jobs.ashbyhq.com";
      const r = await fetch(`${base}/api/non-user-graphql?op=ApiAutocompleteGeoLocation`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "omit",
        body: JSON.stringify({
          operationName: "ApiAutocompleteGeoLocation",
          variables: { text: String(want).slice(0, 80) },
          query: "query ApiAutocompleteGeoLocation($text: String!, $locationTypes: [GeoLocationType!]) { result: autocompleteGeoLocation(text: $text, locationTypes: $locationTypes) { suggestions { name } } }",
        }),
      });
      const name = r.ok ? (await r.json())?.data?.result?.suggestions?.[0]?.name : "";
      return String(name || "").split(/\s*,\s*/).slice(1).filter(Boolean);
    } catch {
      return [];
    }
  };
  const choose = async (input, want, loose) => {
    if (low(input.value) === low(want)) return null; // already chosen
    // Type the answer (for a location, then just the city): the list filters to it.
    const tries = [...new Set([String(want).slice(0, 60), ...(loose ? [String(want).split(",")[0].trim()] : [])])];
    const first = tries.length;
    let opt = null;
    let wider = !loose;
    for (let k = 0; k < tries.length; k++) {
      const typed = tries[k];
      input.focus();
      await setValue(input, "");
      await setValue(input, typed);
      for (let i = 0; i < 30 && !opt; i++) {
        await sleep(150);
        // Results fetched as you type (Location): wait a little before settling on a loose match.
        // The state / country tried after the city: that place's own option.
        opt = k >= first ? pickBest(optionsFor(input), typed, i > 8) : pickBest(optionsFor(input), want, loose && (i > 8 || typed !== tries[0]));
      }
      if (opt) break;
      // No option for the city: the list may hold only states and countries; then its state, its country.
      if (k === tries.length - 1 && !wider) {
        wider = true;
        for (const p of await widerPlaces(want)) if (!tries.some((t) => low(t) === low(p))) tries.push(p);
      }
    }
    if (!opt) {
      await setValue(input, "");
      input.blur();
      return `no option matches "${want}"`;
    }
    click(opt);
    await sleep(200);
    input.blur();
    return null;
  };

  /**
   * A phone number the way Ashby asks for it ("1-415-555-1234"): a US / Canada number (10 digits,
   * or 11 starting with 1) as 1-XXX-XXX-XXXX; any other number as its digit groups joined by
   * dashes ("+44 7911 123456" -> "44-7911-123456"). Extensions ("x123") are dropped.
   */
  const phoneFormat = (s) => {
    const num = String(s).replace(/\s*(ext\.?|x|#)\s*\d+\s*$/i, "");
    const d = num.replace(/\D/g, "");
    const us = d.length === 10 && !/^\s*\+/.test(num) ? `1${d}` : d.length === 11 && d[0] === "1" ? d : "";
    if (us) return `1-${us.slice(1, 4)}-${us.slice(4, 7)}-${us.slice(7)}`;
    return num.match(/\d+/g)?.join("-") || String(s).trim();
  };
  const optionLabel = (i) => clean(i.labels?.[0]?.textContent || i.closest("label")?.textContent || i.value);
  const matchInput = (inputs, want) =>
    inputs.find((i) => low(optionLabel(i)) === low(want)) || inputs.find((i) => low(optionLabel(i)).startsWith(low(want))) || inputs.find((i) => ((p) => !!p && low(want).startsWith(p) && !/^[\p{L}\p{N}]/u.test(low(want).slice(p.length)))(low(optionLabel(i))));

  for (const a of Array.isArray(form.answers) ? form.answers : []) {
    const value = String(a.value ?? "").trim();
    if (!value) continue;
    const label = a.label || a.id;
    let reason = null;
    try {
      // The Phone field's text-message consent ("<phone path>__sms_consent", "<phone path>__smsConsent",
      // "<phone path>__whatsAppConsent"): its Yes / No radios.
      const consent = a.id.match(/__(sms_consent|\w+Consent)$/);
      const boxId = consent ? a.id.slice(0, -consent[0].length) : a.id;
      let box = boxOf(boxId);
      // A question the page adds once an answer above is set (the sponsorship Yes / No after the
      // Location): wait for it a little.
      for (let i = 0; i < 25 && !box; i++) {
        await sleep(200);
        box = boxOf(boxId);
      }
      const wants = a.kind === "multi" ? value.split(/\s*\|\s*/).filter(Boolean) : [value];
      if (consent) {
        const want = /^(y|yes|true|agree|i agree|given)\b/i.test(value) ? "given" : /^(n|no|false|not)\b/i.test(value) ? "notGiven" : "";
        const group = consent[1] === "sms_consent" ? SMS_CONSENT : `input[type="radio"][name="${CSS.escape(consent[1])}"]`;
        const r = want && box?.querySelector(`${group}[value="${want}"]`);
        if (!box) reason = "field not found on the page";
        else if (!r) reason = `answer "${value}" is not Yes or No`;
        else {
          if (!r.checked) await humanClick(r);
          flash(r);
        }
        if (reason) report.failed.push(`${label}: ${reason}`);
        else report.filled.push(label);
        continue;
      }
      // The Phone box also holds those consent radios: they are not the phone's options.
      const radios = box ? [...box.querySelectorAll(`input[type="radio"]:not(${SMS_CONSENT})`)] : [];
      const checks = box ? [...box.querySelectorAll('input[type="checkbox"]')].filter((c) => !c.closest(".ashby-application-form-input-yesno")) : [];
      const combo = box?.querySelector('input[role="combobox"]');
      const text = box?.querySelector("textarea, input:not([type=file]):not([type=checkbox]):not([type=radio]):not([role=combobox])");
      if (!box) reason = "field not found on the page";
      else if (box.querySelector("button[data-option]")) {
        const want = /^(y|yes|true)\b/i.test(value) ? "yes" : /^(n|no|false)\b/i.test(value) ? "no" : "";
        const b = want && box.querySelector(`button[data-option="${want}"]`);
        if (!b) reason = `answer "${value}" is not Yes or No`;
        else {
          if (b.getAttribute("aria-pressed") !== "true") await humanClick(b);
          flash(b);
        }
      } else if (radios.length) {
        const r = matchInput(radios, value);
        if (!r) reason = `no option matches "${value}"`;
        else {
          if (!r.checked) await humanClick(r);
          flash(r);
        }
      } else if (checks.length) {
        for (const w of wants) {
          const c = matchInput(checks, w);
          if (!c) reason = `no option matches "${w}"`;
          else if (!c.checked) await humanClick(c);
        }
        if (!reason) flash(checks[0]);
      } else if (combo) {
        const loose = a.id === "_systemfield_location" || /location|\bcity\b|where .*(based|located|live)/i.test(label);
        for (const w of wants) if ((reason = await choose(combo, w, loose))) break;
        if (!reason) flash(combo);
      } else if (text) {
        const v = text.type === "tel" ? phoneFormat(value) : value;
        if (text.value !== v) {
          text.focus();
          await setValue(text, text.maxLength > 0 ? v.slice(0, text.maxLength) : v);
          text.blur();
          fire(text, "blur");
        }
        flash(text);
      } else reason = "unsupported field";
    } catch (e) {
      reason = e.message;
    }
    if (reason) report.failed.push(`${label}: ${reason}`);
    else report.filled.push(label);
  }

  // Required questions still empty that had no answer: often ones the page shows only after an
  // answer above (the sponsorship Yes / No once the Location is in the U.S.).
  await sleep(300);
  const answered = new Set((Array.isArray(form.answers) ? form.answers : []).map((a) => String(a.id).replace(/__(sms_consent|\w+Consent)$/, "")));
  for (const box of document.querySelectorAll(FIELDS)) {
    const id = box.getAttribute("data-field-path");
    const title = box.querySelector(".ashby-application-form-question-title");
    if (answered.has(id) || !visible(box) || !/(^|\s)_required_/.test(title?.className || "") || box.querySelector('input[type="file"]')) continue;
    const empty = box.querySelector("button[data-option]")
      ? !box.querySelector('button[data-option][aria-pressed="true"]')
      : box.querySelector('input[type="checkbox"], input[type="radio"]')
        ? !box.querySelector("input:checked")
        : ![...box.querySelectorAll("textarea, input")].some((i) => clean(i.value));
    if (empty) report.failed.push(`${titleOf(box) || id}: not answered (it may have appeared after filling): click Scrape questions again, then Fill`);
  }

  if (!report.filled.length && !report.attached) {
    return { ...report, ok: false, error: report.failed.length ? `Nothing was filled: ${report.failed.join("; ")}` : "Nothing to fill: get the form answers first." };
  }
  return report;
}
