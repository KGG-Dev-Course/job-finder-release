// Lever: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { UUID, keyBy } from "./keys.js";

export default {
  id: "lever",
  name: "Lever",
  home: "https://jobs.lever.co/",
  // jobs.lever.co/<company>/<job id> (job page) and .../<job id>/apply (application form), also
  // the EU boards (jobs.eu.lever.co).
  match: (url) => new RegExp(`^https://jobs(\\.eu)?\\.lever\\.co/[^/?#]+/${UUID}(/apply)?/?([?#]|$)`, "i").test(url || ""),
  jobKey: keyBy("lever", new RegExp(`^https?://jobs(?:\\.eu)?\\.lever\\.co/[^/?#]+/(${UUID})`, "i")),
  jobHint: "Open a Lever job page (or its application form), e.g. https://jobs.lever.co/cwsc/d93ee2d9-3e4a-400b-8b3f-b22df2a672ab.",
  formHint: "Open the job on the tab (its job page or its /apply form): the form is read from the application page.",
  readJob: readLeverJob,
  questions: "page",
  write: [],
  fill: fillLeverApply,
  // Submit application runs hCaptcha: clicked with a real mouse click (see trustedSubmit).
  trustedSubmit: true,
  // The form is in the page itself: Submit doesn't wait on hCaptcha's frames, which may never
  // finish loading (they held Submit at "Submitting…").
  mainFrame: true,
  applyHint: "Check every field of the Lever form (Current location, the voluntary questions at the end), then click Submit application there.",
};

// ======================= Lever =======================

/**
 * Lever job page, jobs.lever.co/<company>/<job id>, or its application form (.../apply) (runs in
 * the page). The job is read from Lever's public postings API (api.lever.co/v0/postings, which
 * lets jobs.lever.co read it); the page's own text is the fallback. The form is server-rendered
 * HTML: read from the page when it is the form, else from the /apply page (fetched, same site).
 * Questions are keyed by their input's name (name, email, cards[<card>][field0], eeo[gender]…).
 */
export async function readLeverJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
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
  const words = (s) => line(String(s || "").replace(/[-_]+/g, " ").toLowerCase()).replace(/^./, (c) => c.toUpperCase());

  const m = location.pathname.match(/^\/([^/]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const slug = m ? decodeURIComponent(m[1]) : "";
  const id = m ? m[2].toLowerCase() : "";
  const eu = /\.eu\.lever\.co$/i.test(location.hostname);
  const url = slug && id ? `${location.origin}/${encodeURIComponent(slug)}/${id}` : location.href.split(/[?#]/)[0];

  // ---- the job, from the postings API ----
  let post = null;
  let fetchError = "";
  if (slug && id) {
    try {
      const res = await fetch(`https://api${eu ? ".eu" : ""}.lever.co/v0/postings/${encodeURIComponent(slug)}/${id}`, { headers: { accept: "application/json" } });
      post = res.ok ? await res.json().catch(() => null) : null;
      if (!post?.text) {
        post = null;
        fetchError = `HTTP ${res.status}`;
      }
    } catch (e) {
      fetchError = String(e?.message || e);
    }
  }
  // "Computer World Services - .NET Developer III": the company is the title's first part.
  const titleParts = String(document.title || "").split(" - ");
  const company = line(titleParts.length > 1 ? titleParts[0] : "") || line(document.querySelector(".main-header-logo img")?.alt || "").replace(/\s*logo$/i, "") || words(slug);

  // ---- the application form ----
  let formEl = document.getElementById("application-form");
  let formError = "";
  if (!formEl && slug && id) {
    try {
      const res = await fetch(`/${encodeURIComponent(slug)}/${id}/apply`, { credentials: "include" });
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      formEl = doc.getElementById("application-form");
      if (!formEl) formError = `no form on the application page (HTTP ${res.status})`;
    } catch (e) {
      formError = String(e?.message || e);
    }
  }
  const form = [];
  let resumeUpload = null;
  const skipped = [];
  const seen = new Set();
  const LABELS = { "eeo[disabilitySignature]": "Your name (disability form signature)" };
  for (const q of formEl ? formEl.querySelectorAll(".application-question") : []) {
    if (q.parentElement?.closest(".application-question")) continue;
    const labelEl = q.querySelector(".application-label .text") || q.querySelector(".application-label");
    const label = line([...(labelEl?.childNodes || [])].filter((n) => !(n.nodeType === 1 && /required|eeo-more-info/.test(n.className || ""))).map((n) => n.textContent).join(" ")).replace(/\s*✱\s*$/, "");
    const controls = [...q.querySelectorAll("input, select, textarea")].filter((c) => c.name && c.type !== "hidden");
    if (!controls.length) continue;
    const first = controls[0];
    const name = first.name;
    if (seen.has(name)) continue;
    seen.add(name);
    const required = !!q.querySelector(".required") || controls.some((c) => c.required);
    if (first.type === "file") {
      if (name === "resume") resumeUpload = { required };
      else skipped.push(label || name);
      continue;
    }
    // "Additional information" (a cover letter or anything else) is left empty, as on Greenhouse.
    if (name === "comments") continue;
    // Its date is filled with today's by Fill, when the disability status is answered.
    if (name === "eeo[disabilitySignatureDate]") continue;
    const base = { id: name, label: LABELS[name] || label || name, type: "", required, options: [], multiple: false, style: "", description: "" };
    // A lone checkbox with no question text (the consent box at the end, consent[marketing]: "Yes,
    // Veeva Systems can contact me about future job opportunities for up to 2 years"): its own text
    // (without the Privacy policy link) is the question, answered Yes (ticked) or No.
    const lone = first.type === "checkbox" && !label && controls.length === 1;
    if (lone) {
      const box = first.closest("label")?.cloneNode(true);
      box?.querySelectorAll("a, input").forEach((n) => n.remove());
      form.push({ ...base, label: line(box?.textContent) || name, kind: "select", options: ["Yes", "No"], description: "A checkbox: ticked for Yes" });
    } else if (first.tagName === "SELECT") {
      form.push({ ...base, kind: "select", options: [...first.options].filter((o) => o.value).map((o) => line(o.textContent)).filter(Boolean) });
    } else if (first.type === "radio" || first.type === "checkbox") {
      const group = controls.filter((c) => c.name === name);
      const options = group.map((c) => line(c.closest("label")?.textContent || c.value)).filter(Boolean);
      form.push({ ...base, kind: first.type === "radio" ? "select" : "multi", options, multiple: first.type === "checkbox" });
    } else if (first.tagName === "TEXTAREA") form.push({ ...base, kind: "textarea" });
    else form.push({ ...base, kind: "text", type: first.type === "email" ? "email" : name === "phone" || first.type === "tel" ? "tel" : "" });
  }

  const questions = form.filter((q) => /^cards\[/.test(q.id)).map((q) => `${q.label}${q.required ? " (required)" : ""}`);
  const cat = post?.categories || {};
  const posted = Number(post?.createdAt) ? new Date(post.createdAt).toISOString().slice(0, 10) : "";
  const sr = post?.salaryRange;
  const pay = sr && (sr.min || sr.max) ? `${[sr.min, sr.max].filter((x) => x != null).map((x) => Number(x).toLocaleString("en-US")).join(" – ")} ${sr.currency || ""} ${sr.interval ? `(${words(sr.interval)})` : ""}` : "";
  const pageCat = (c) => line(document.querySelector(`.posting-categories .${c}`)?.textContent || "").replace(/\/$/, "");
  const details = [
    ["Company", company],
    ["Team", cat.team || pageCat("department")],
    ["Department", cat.department],
    ["Job location", (Array.isArray(cat.allLocations) && cat.allLocations.length ? cat.allLocations.join(" | ") : cat.location) || pageCat("location")],
    ["Workplace", post?.workplaceType ? words(post.workplaceType) : pageCat("workplaceTypes")],
    ["Employment", cat.commitment || pageCat("commitment")],
    ["Pay", pay.trim()],
    ["Country", post?.country],
    ["Posted", posted],
    ["Application questions", questions.join(" | ")],
  ]
    .filter(([, v]) => v != null && String(v).trim())
    .map(([k, v]) => `${k}: ${line(v)}`)
    .join("\n");

  // The description, its lists (Responsibilities, Requirements…), pay notes and closing text.
  let jobDesc = post
    ? [
        htmlToText(post.description),
        ...(Array.isArray(post.lists) ? post.lists : []).map((l) => [line(l?.text), htmlToText(`<ul>${l?.content || ""}</ul>`)].filter(Boolean).join("\n")),
        htmlToText(post.salaryDescription),
        htmlToText(post.additional),
      ]
        .filter(Boolean)
        .join("\n\n")
    : "";
  let source = post ? "Lever job data" : "";
  let jobTitle = line(post?.text);
  if (!jobDesc) {
    // No job data: the job page's sections, else the selection, else the page's text.
    const selection = String(window.getSelection() || "").trim();
    const sections = [...document.querySelectorAll(".posting-page .section.page-centered")].filter((s) => !s.closest("#application-form") && !s.classList.contains("posting-header"));
    const text = sections.map((s) => clean(shownText(s))).filter(Boolean).join("\n\n");
    jobDesc = clean(selection || text || shownText(document.querySelector(".content")) || shownText(document.body) || "").slice(0, 30000);
    source = selection ? "your selection" : `page text (job data not found${fetchError ? `: ${fetchError}` : ""})`;
    jobTitle ||= line(document.querySelector(".posting-headline h2")?.textContent || (titleParts.length > 1 ? titleParts.slice(1).join(" - ") : document.title));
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
    extra: { source, skipped, formError },
  };
}

/**
 * Fill a Lever application form (runs in the page, on .../apply; on the job page it opens the
 * form instead). Each answer goes into the inputs named by its id. The resume is attached first
 * (Lever reads it and fills in contact fields it finds; the answers then replace them). Current
 * location is a type-ahead: the answer is typed and the closest suggestion clicked. Never submits.
 *   form:  { answers: [{ id, label, kind, multiple, value }], resume: { name, type, base64 } | null }
 * Returns { ok, error?, filled: [label], failed: ["label: reason"], opened, openedText, attached }.
 */
export async function fillLeverApply(values, labels, form = {}) {
  // Like a person (lib/human.js, installed before Fill): click the field, type key by key,
  // pick the option, choose the day in a calendar. Without it, the value is set directly.
  const human = globalThis.__jfHuman;
  const humanClick = (el) => (human ? human.click(el) : el.click());
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const low = (s) => clean(s).toLowerCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== "none";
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
  const best = (items, want, text) => {
    const w = low(want);
    return items.find((o) => text(o) === w) || items.find((o) => text(o).startsWith(w) || ((p) => !!p && w.startsWith(p) && !/^[\p{L}\p{N}]/u.test(w.slice(p.length)))(text(o))) || items.find((o) => text(o).includes(w)) || null;
  };

  // On the job page: go to the form; lib/flow.js runs this again once that page has loaded.
  const onForm = /\/apply\/?$/i.test(location.pathname);
  if (!onForm && !document.getElementById("application-form")) {
    const m = location.pathname.match(/^\/[^/]+\/[0-9a-f-]{36}/i);
    if (m) {
      const href = `${location.origin}${m[0]}/apply`;
      location.assign(href);
      return { ok: true, navigated: href, opened: true, openedText: "opened the application form (Apply for this job)" };
    }
  }
  // The form is server-rendered, but give a slow page a moment to show it.
  let root = document.getElementById("application-form");
  for (let t = 0; !root && t < 10000; t += 250) {
    await sleep(250);
    root = document.getElementById("application-form");
  }
  if (!root) return { ok: false, error: "No Lever application form on this page. Open the job's /apply page, then Fill again." };
  // Not the hidden inputs: a checkbox's label may hold a hidden one of the same name first (the
  // consent box: <input type="hidden" name="consent[marketing]" value="0">), its unticked value.
  const named = (name) => [...root.querySelectorAll(`[name="${CSS.escape(name)}"]`)].filter((el) => el.type !== "hidden");
  const report = { ok: true, filled: [], failed: [], opened: false, openedText: "", attached: "" };

  // ---- Resume upload (first: Lever reads it and may fill in fields from it) ----
  if (form.resume?.base64) {
    const input = root.querySelector('input[type="file"][name="resume"]');
    const box = input?.closest(".application-question");
    const hasFile = () => !!clean(box?.querySelector(".filename")?.textContent) || (input?.files?.length || 0) > 0;
    if (!input) report.failed.push("Resume/CV: no upload on the page");
    else if (!hasFile()) {
      try {
        const bytes = Uint8Array.from(atob(form.resume.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], form.resume.name, { type: form.resume.type }));
        input.files = dt.files;
        fire(input, "change");
        // "Analyzing resume...": wait for it, so it doesn't overwrite the answers below.
        const working = box.querySelector(".resume-upload-working");
        for (let i = 0; i < 10 && !shown(working); i++) await sleep(100);
        for (let i = 0; i < 150 && shown(working); i++) await sleep(200);
        await sleep(300);
        report.attached = form.resume.name;
      } catch (e) {
        report.failed.push(`Resume/CV: ${e.message}`);
      }
    }
  }

  /** Current location: type it, wait for Lever's suggestions, pick the closest. */
  const fillLocation = async (input, value) => {
    const want = low(value);
    const city = low(value.split(",")[0]);
    for (const text of [...new Set([value, value.split(",")[0].trim()])]) {
      input.focus();
      await setValue(input, text);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: text.slice(-1) || "a", bubbles: true }));
      let opts = [];
      for (let i = 0; i < 40; i++) {
        await sleep(150);
        opts = [...document.querySelectorAll(".dropdown-location")];
        if (opts.length || shown(document.querySelector(".dropdown-no-results"))) break;
      }
      if (!opts.length) continue;
      const t = (o) => low(o.textContent);
      const opt = opts.find((o) => t(o) === want) || opts.find((o) => t(o).startsWith(want)) || opts.find((o) => t(o).startsWith(city)) || opts[0];
      opt.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      await sleep(100);
      return null;
    }
    return "no suggestion found: pick it on the page";
  };

  let disability = false;
  for (const a of Array.isArray(form.answers) ? form.answers : []) {
    const value = String(a.value ?? "").trim();
    if (!value) continue;
    const label = a.label || a.id;
    let reason = null;
    try {
      const els = named(a.id);
      const el = els[0];
      const wants = a.kind === "multi" ? value.split(/\s*\|\s*/).filter(Boolean) : [value];
      const optText = (i) => low(i.closest("label")?.textContent || i.value);
      if (!el) reason = "field not found on the page";
      else if (el.tagName === "SELECT") {
        const opts = [...el.options].filter((o) => o.value);
        const o = best(opts, value, (x) => low(x.textContent));
        if (!o) reason = `no option matches "${value}"`;
        else {
          if (human) await human.pick(el, o.value);
          else {
            el.value = o.value;
            fire(el, "input");
            fire(el, "change");
          }
          flash(el);
        }
      } else if (el.type === "radio") {
        const r = best(els, value, optText);
        if (!r) reason = `no option matches "${value}"`;
        else {
          if (!r.checked) await humanClick(r);
          flash(r.closest("ul") || r);
        }
      } else if (el.type === "checkbox" && els.length === 1 && /^(y|yes|true|n|no|false)\b/i.test(value)) {
        // A lone checkbox asked as Yes / No (the consent box): ticked for Yes, left unticked for No.
        const want = /^(y|yes|true)\b/i.test(value);
        if (el.checked !== want) await humanClick(el);
        flash(el.closest("li") || el);
      } else if (el.type === "checkbox") {
        for (const w of wants) {
          const c = best(els, w, optText);
          if (!c) reason = `no option matches "${w}"`;
          else if (!c.checked) await humanClick(c);
        }
        if (!reason) flash(el.closest("ul") || el);
      } else if (el.classList.contains("location-input")) {
        reason = await fillLocation(el, value);
        if (!reason) flash(el);
      } else {
        if (el.value !== value) {
          el.focus();
          await setValue(el, el.maxLength > 0 ? value.slice(0, el.maxLength) : value);
          el.blur();
        }
        flash(el);
      }
      if (!reason && a.id === "eeo[disability]") disability = true;
    } catch (e) {
      reason = e.message;
    }
    if (reason) report.failed.push(`${label}: ${reason}`);
    else report.filled.push(label);
  }

  // The disability form's signature date (MM/DD/YYYY), needed once its status is answered.
  const date = named("eeo[disabilitySignatureDate]")[0];
  if (disability && date && !date.value) {
    const d = new Date();
    await setValue(date, `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`);
    flash(date);
    report.filled.push("Disability form date");
  }

  if (!report.filled.length && !report.attached) {
    return { ...report, ok: false, error: report.failed.length ? `Nothing was filled: ${report.failed.join("; ")}` : "Nothing to fill: get the form answers first." };
  }
  return report;
}
