// JobDiva: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { keyBy } from "./keys.js";

/**
 * JobDiva's Quick Apply dialog (a Bootstrap modal, id "quickApplyModal"), for lib/page.js's scoped
 * scan. Not its "How would you like to apply?" chooser (id "applyOptionsModal").
 */
export const JOBDIVA_APPLY_ROOT = {
  selectors: ["#quickApplyModal.show .modal-content", "#quickApplyModal .modal-content"],
  text: "",
};

export default {
  id: "jobdiva",
  name: "JobDiva",
  home: "https://www.jobdiva.com/",
  // A staffing company's candidate portal: www1.jobdiva.com/portal/?a=<company>#/jobs/<job id>
  // (also www2…, and jobdiva.co.uk). The job is in the address's # part.
  match: (url) => /^https:\/\/[a-z0-9-]+\.jobdiva\.(com|co\.uk)\/portal\/[^#]*#\/jobs\/\d+/i.test(url || ""),
  // Job ids are JobDiva's own (one numbering for every company's portal).
  jobKey: keyBy("jobdiva", /^https?:\/\/[a-z0-9-]+\.jobdiva\.(?:com|co\.uk)\/portal\/[^#]*#\/jobs\/(\d+)/i),
  jobHint: "Open a JobDiva job page, e.g. https://www1.jobdiva.com/portal/?a=…#/jobs/33670322.",
  formHint:
    "Scrape questions clicks Apply Now, then Quick Apply (No Account), and reads the Quick Apply dialog (no sign-in): its fields, or each part of its \"Requirements to apply\" list (Basic Info, Profession/Specialty, Resume…).",
  readJob: readJobDivaJob,
  // The form is in the Quick Apply dialog: read and filled with the generic reader and filler,
  // inside the dialog only. Its page may also hold Cloudflare / reCAPTCHA iframes: not waited for.
  // The dialog is either one form, or (jobs with a profession, e.g. healthcare) a "Requirements
  // to apply" list whose parts each open their own small form with Back / Save: `sections`.
  questions: "steps",
  formRoot: JOBDIVA_APPLY_ROOT,
  openForm: openJobDivaQuickApply,
  sections: jobDivaSection,
  mainFrame: true,
  write: [],
  fill: null,
  applyHint: "Check every field of the Quick Apply dialog (each part of its Requirements list shows a green check once saved, and the agreement box), then click Submit Application there yourself.",
};

// ======================= JobDiva =======================

/**
 * JobDiva job page, <host>.jobdiva.com/portal/?a=<company>#/jobs/<id> (runs in the page). The
 * portal is a React app whose job API needs the page's own tokens, so the job is read from the
 * rendered page: the title (.jd-job-title), its reference number, the summary lines (location,
 * pay, type, dates…) and the description under "Job Description". Waits up to ~8 s for the job
 * to render. Self-contained.
 */
export async function readJobDivaJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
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

  /** The description: the block after the "Job Description" heading, in the same row. */
  const findDesc = () => {
    const head = document.querySelector(".jd-desc-title");
    const row = head?.closest(".row");
    if (!row) return "";
    const body = row.querySelector(".notranslate") || [...row.children].filter((c) => !c.contains(head)).pop();
    const t = textOf(body);
    return t.length > 40 ? t : "";
  };

  let jobDesc = "";
  for (let i = 0; i < 16 && !(jobDesc = findDesc()); i++) await sleep(500);

  const jobTitle = line(document.querySelector(".jd-job-title")?.innerText);
  const refNo = line(document.querySelector(".jd-job-refno")?.innerText).replace(/^#\s*/, "");
  // Location, pay, job type, start / end dates, experience… (one per item).
  const summary = [...document.querySelectorAll(".jd-hc-subtitle, .jd-details-section, .jd-hc-data")]
    .flatMap((el) => {
      const items = [...el.querySelectorAll(":scope > span, :scope > div")].map((s) => line(s.innerText));
      return items.length ? items : [line(el.innerText)];
    })
    .filter((t) => t && t.length < 200);
  // The staffing company: the tab's title when the portal set one (else it is "Candidate Portal").
  const tabTitle = line(document.title);
  const company = tabTitle && !/candidate portal|jobdiva/i.test(tabTitle) && tabTitle !== jobTitle ? tabTitle : "";

  const id = location.hash.match(/^#\/jobs\/(\d+)/)?.[1] || "";
  const url = id ? `${location.href.split("#")[0]}#/jobs/${id}` : location.href;
  const details = [
    ["Company", company],
    ["Job reference", refNo],
    ["Job", [...new Set(summary)].join(" · ")],
    ["Apply", "Quick Apply on JobDiva"],
  ]
    .filter(([, v]) => v && String(v).trim())
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");

  let source = "job page";
  if (!jobDesc) {
    // The page changed? Your selection, else the page's main text.
    const selection = String(window.getSelection() || "").trim();
    jobDesc = clean(selection || shownText(document.getElementById("root")) || "");
    source = selection ? "your selection" : "page text (job description not found)";
  }
  // JobDiva's "Quick security check" page has no job: grabbing its text would score and bid on nothing.
  const check = source.startsWith("page text") && /quick security check|confirm you(?:'|’)?re human/i.test(jobDesc);
  if (check) jobDesc = "";
  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : check ? "JobDiva is showing a security check (confirm you're human). Complete it on the tab, wait for the job to load, then Grab again." : "Cannot find the job on this tab. Open the job page (wait for it to load) and Grab again.",
    url,
    jobTitle,
    company,
    jobDesc: jobDesc.slice(0, 30000),
    details,
    extra: { source },
  };
}

/**
 * Open JobDiva's Quick Apply dialog when it isn't open yet (runs in the page): clicks Apply Now,
 * then "Quick Apply (No Account)" in the "How would you like to apply?" dialog (signed in, Apply
 * Now opens Quick Apply itself). Waits for the form's fields to load. `root`: JOBDIVA_APPLY_ROOT.
 * Returns { ok, error?, opened }. Self-contained.
 */
export async function openJobDivaQuickApply(root) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Bootstrap hides the dialog on any Escape key: one sent by a script while a dropdown in it is
  // read or filled must not close it (your own Escape still does).
  if (!window.__jfQuickApplyEsc) {
    window.__jfQuickApplyEsc = true;
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && !e.isTrusted && e.target?.closest?.("#quickApplyModal")) e.stopImmediatePropagation();
      },
      true
    );
  }
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const dialog = () => {
    for (const sel of root?.selectors || []) for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    return null;
  };
  const FIELDS = 'input:not([type="hidden"]), select, textarea';
  /**
   * The dialog is open and its form has loaded (it shows a spinner first): its fields, or its
   * "Requirements to apply" list (Basic Info, Profession/Specialty, Resume…: no fields until one
   * of them is opened).
   */
  const ready = () => {
    const d = dialog();
    if (!d) return false;
    if ([...d.querySelectorAll(".job-app-field-main")].some(visible)) return true;
    return [...d.querySelectorAll(FIELDS)].some((f) => visible(f) || visible(f.parentElement));
  };
  /** Wait for the form; true when it is there. */
  const waitReady = async (ms) => {
    for (let t = 0; t < ms; t += 250) {
      if (ready()) {
        await sleep(400); // the rest of its fields render a moment later
        return true;
      }
      await sleep(250);
    }
    return false;
  };
  const label = (b) => line(`${b.innerText || ""} ${b.getAttribute("aria-label") || ""}`);
  const buttons = (scope = document) => [...scope.querySelectorAll("button, a, [role='button']")].filter(visible);

  // Its confirmation ("You've applied! Good luck!" / "Thank you!") in place of the form.
  const appliedShown = () => /you('|’)ve applied|^\s*thank you!?\s*$/im.test(String(dialog()?.innerText || ""));
  if (dialog()) {
    if (appliedShown()) return { ok: false, error: "The Quick Apply dialog shows that you already applied to this job." };
    if (await waitReady(8000)) return { ok: true, opened: false };
    return { ok: false, error: "The Quick Apply dialog is open but its form hasn't loaded. Wait for it, then Scrape questions again." };
  }

  /** "How would you like to apply?": click Quick Apply (No Account). */
  const pickQuick = () => {
    const chooser =
      document.querySelector("#applyOptionsModal.show") ||
      [...document.querySelectorAll(".modal.show")].find((m) => /how would you like to apply/i.test(m.innerText || ""));
    if (!chooser || !visible(chooser)) return false;
    const quick = buttons(chooser).find((b) => /quick apply/i.test(label(b)));
    if (!quick) return false;
    quick.click();
    return true;
  };

  if (!pickQuick()) {
    const apply = buttons().find((b) => /^apply now$/i.test(line(b.innerText)) && !b.closest(".modal"));
    if (!apply) {
      if (buttons().some((b) => /^applied!?$/i.test(line(b.innerText)))) return { ok: false, error: "You already applied to this job on JobDiva." };
      return { ok: false, error: "No Apply Now button on this tab. Open the JobDiva job page (wait for it to load), then Scrape questions again." };
    }
    apply.click();
    // Either the chooser shows (Quick Apply is clicked in it), or Quick Apply opens by itself.
    let picked = false;
    for (let t = 0; t < 6000 && !picked && !dialog(); t += 250) {
      await sleep(250);
      picked = pickQuick();
    }
    if (!picked && !dialog()) return { ok: false, opened: true, error: "Clicked Apply Now, but no Quick Apply (No Account) option showed. Click it yourself, then Scrape questions again." };
  }
  if (await waitReady(10000)) return { ok: true, opened: true };
  return { ok: false, opened: true, error: "Opened Quick Apply, but its form didn't load. Wait for it, then Scrape questions again." };
}

/**
 * JobDiva's Quick Apply as a "Requirements to apply" list (runs in the page, the site's `sections`).
 * Jobs with a profession (healthcare and the like) show "My Application" with one row per part:
 * Basic Info, Profession/Specialty, each license / certification the job asks for, Resume,
 * Learning about you (its screening questions). Clicking a row swaps the dialog's content for that
 * part's form, with Back and Save at the bottom (Save stays disabled until the part's required
 * fields are answered); Save marks the row done (green check, "Edit") and shows the list again.
 * Submit Application is enabled once every row is done. Other jobs show one form: no rows.
 *
 *   "list"         { ok, items: [{ name, done, locked, credential }] }: the rows ([] for one form).
 *                  locked: signed in, the part comes from your account (not clickable).
 *                  credential: a license / certification (needs images of it: not filled here).
 *   "open" <name>  opens that row's form and waits for its fields.
 *   "save"         clicks Save and waits for the list; { ok: false, error } when Save is disabled.
 *   "back"         back to the list without saving.
 * `root`: JOBDIVA_APPLY_ROOT. Self-contained.
 */
export async function jobDivaSection(root, action, name = "") {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Bootstrap hides the dialog on any Escape key: one sent by a script while a dropdown in it is
  // read or filled must not close it (your own Escape still does).
  if (!window.__jfQuickApplyEsc) {
    window.__jfQuickApplyEsc = true;
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && !e.isTrusted && e.target?.closest?.("#quickApplyModal")) e.stopImmediatePropagation();
      },
      true
    );
  }
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const dialog = () => {
    for (const sel of root?.selectors || []) for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    return null;
  };
  const rows = () =>
    [...(dialog()?.querySelectorAll(".job-app-field-main") || [])].filter(visible).map((el) => {
      const title = line(el.querySelector(".job-app-field-sub-1")?.innerText || el.innerText.split("\n")[0]);
      return {
        el,
        name: title,
        done: el.classList.contains("no-radius"),
        locked: el.classList.contains("cursor-pointer"),
        // Rows with the paperclip need files: the resume, or images of a license / certification.
        credential: !!el.querySelector(".requirement-field-svg") && !/\b(resume|cv)\b/i.test(title),
      };
    });
  /** The buttons under the part's form (Back / Save, or Cancel / Submit Application on the list). */
  const footer = () => [...(dialog()?.querySelectorAll(".job-app-btns button") || [])].filter(visible);
  const button = (re) => footer().find((b) => re.test(line(b.innerText)));
  const FIELDS = 'input:not([type="hidden"]), select, textarea';
  const hasFields = () => [...(dialog()?.querySelectorAll(FIELDS) || [])].some((f) => visible(f) || visible(f.parentElement));
  const until = async (test, ms) => {
    for (let t = 0; t < ms; t += 150) {
      if (test()) return true;
      await sleep(150);
    }
    return test();
  };
  /** The part's error messages (Save stays disabled while there are any). */
  const errors = () => {
    const d = dialog();
    if (!d) return [];
    const els = [...d.querySelectorAll(".jd-formfeed-error, .jd-feedback.jd-text-red, .error-tag, .jd-text-red:not(span)")].filter(visible);
    return [...new Set(els.map((e) => line(e.innerText)).filter((t) => t && t !== "*" && t.length < 200))].slice(0, 4);
  };
  /** Back to the list (from a part's form): true when the list shows. */
  const toList = async () => {
    if (rows().length) return true;
    const back = button(/^back$/i);
    if (!back) return false;
    back.click();
    return until(() => rows().length > 0, 5000);
  };

  if (!dialog()) return { ok: false, error: "The Quick Apply dialog is not open. Click Scrape questions again (it opens it)." };

  if (action === "list") {
    await toList();
    return { ok: true, items: rows().map(({ el, ...r }) => r) };
  }

  if (action === "back") {
    if (await toList()) return { ok: true };
    return { ok: false, error: "Could not go back to the Requirements list of the Quick Apply dialog." };
  }

  if (action === "open") {
    if (!(await toList())) return { ok: false, error: "The Quick Apply dialog doesn't show its Requirements list." };
    const want = line(name).toLowerCase();
    const row = rows().find((r) => r.name.toLowerCase() === want);
    if (!row) return { ok: false, error: `No “${name}” in the Quick Apply dialog's Requirements list.` };
    if (row.locked) return { ok: false, error: `“${name}” comes from your JobDiva account (signed in): nothing to fill.` };
    row.el.scrollIntoView({ block: "center" });
    row.el.click();
    // The list gives way to the part's form (its Save button), whose fields may load a moment later
    // (Profession/Specialty shows a spinner until its lists have loaded).
    if (!(await until(() => !rows().length && !!button(/^(save|next)$/i), 6000))) {
      return { ok: false, error: `Clicked “${name}” in the Quick Apply dialog, but its form didn't open.` };
    }
    await until(hasFields, 6000);
    await sleep(400);
    return { ok: true };
  }

  if (action === "save") {
    if (rows().length) return { ok: true }; // already on the list
    const save = button(/^(save|next)$/i);
    if (!save) return { ok: false, error: "no Save button" };
    if (save.disabled) {
      const why = errors();
      return { ok: false, error: `Save is disabled (${why.length ? why.join("; ") : "a required answer is missing"})` };
    }
    save.scrollIntoView({ block: "center" });
    save.click();
    if (await until(() => rows().length > 0, 6000)) return { ok: true };
    const why = errors();
    return { ok: false, error: `clicked Save, but the form stayed open${why.length ? ` (${why.join("; ")})` : ""}` };
  }

  return { ok: false, error: `Unknown action: ${action}` };
}
