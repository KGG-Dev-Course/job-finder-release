// Work at a Startup: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { keyBy } from "./keys.js";

export default {
  id: "waas",
  name: "Work at a Startup",
  home: "https://www.workatastartup.com/",
  match: (url) => /^https:\/\/(www\.)?workatastartup\.com\/(jobs|companies\/[^/]+\/jobs)\/\d+/i.test(url || ""),
  // /jobs/<id> and /companies/<company>/jobs/<id>.
  jobKey: keyBy("waas/jobs", /^https?:\/\/(?:www\.)?workatastartup\.com\/(?:companies\/[^/?#]+\/)?jobs\/(\d+)/i),
  jobHint: "Open a job page on Work at a Startup, e.g. https://www.workatastartup.com/jobs/123709.",
  readJob: readWaasJob,
  // No form: the Apply dialog has one box, written by AI.
  questions: "none",
  write: [
    {
      id: "message",
      label: "Your message",
      rows: 12,
      maxChars: 1500,
      instructions:
        "The \"Your message\" box of the Apply dialog on Y Combinator's Work at a Startup. It goes straight to the startup's founders, who read it next to the candidate's profile and resume." +
        " Start with \"Hi <first name>,\" when the details list one or two founders (\"Hi <A> and <B>,\" for two), else \"Hi <Company> team,\"." +
        " First sentence: why this company / product specifically (from the company description), and the role." +
        " Then 2-3 short, concrete proofs from the resume that match what the role needs most: technologies, things built, scale, measurable results." +
        " Mention location / time zone or work authorization only when the job's location or visa line makes it relevant and the profile has it." +
        " End with one line inviting a short call. Sign off with the candidate's first name only (the founders see the full profile)." +
        " 90-160 words, 2-4 short paragraphs. Founder-to-builder tone: direct, plain, no corporate filler.",
    },
  ],
  fill: fillWaasApply,
  applyHint: "Check the message in the Apply dialog, then send it there.",
};

// ======================= Work at a Startup =======================

/**
 * Work at a Startup job page (runs in the page). The page is built from JSON the server puts
 * in the HTML (Inertia `data-page`, kept in history.state while you browse the site), so the
 * job is read from that JSON: the same fields on every job page. When it is missing, the job
 * text is read from the page itself.
 */
export function readWaasJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();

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

  const jobId = (location.pathname.match(/\/jobs\/(\d+)/) || [])[1] || "";

  // Every JSON copy of the page we can find: the current Inertia page first (it follows
  // in-site navigation), then the data-page attributes and JSON script tags of the HTML.
  const pages = [];
  const add = (v) => {
    if (!v) return;
    if (typeof v === "string") {
      try {
        v = JSON.parse(v);
      } catch {
        return;
      }
    }
    if (v && typeof v === "object") pages.push(v);
  };
  try {
    add(history.state?.page);
    add(history.state);
  } catch {
    /* no state */
  }
  for (const el of document.querySelectorAll("[data-page]")) add(el.getAttribute("data-page"));
  for (const el of document.querySelectorAll('script[type="application/json"]')) add(el.textContent);

  /** The first object (breadth-first) holding a job with a description. */
  const findJob = (root) => {
    const queue = [root];
    for (let i = 0; i < queue.length && i < 5000; i++) {
      const o = queue[i];
      if (!o || typeof o !== "object") continue;
      const job = o.job;
      if (job && typeof job === "object" && (job.descriptionHtml || job.description) && job.title) return o;
      for (const v of Object.values(o)) if (v && typeof v === "object") queue.push(v);
    }
    return null;
  };
  const found = pages.map(findJob).filter(Boolean);
  const props = found.find((p) => !jobId || String(p.job.id) === jobId) || null;

  if (props) {
    const job = props.job;
    const co = props.company || job.company || {};
    const founders = (Array.isArray(co.founders) ? co.founders : []).map((f) => clean(f?.name)).filter(Boolean);
    const skills = (Array.isArray(job.skills) ? job.skills : []).map((s) => clean(typeof s === "string" ? s : s?.name)).filter(Boolean);
    const questions = (Array.isArray(props.customQuestions) ? props.customQuestions : [])
      .map((q) => clean(typeof q === "string" ? q : q?.question || q?.label || q?.text || q?.body))
      .filter(Boolean);
    const salary = [job.salaryRange, job.equityRange && `${job.equityRange} equity`].filter(Boolean).join(" + ");
    const details = [
      ["Company", [co.name, co.batch && `(YC ${co.batch})`].filter(Boolean).join(" ")],
      ["Company one-liner", co.description],
      ["Company website", co.url],
      ["Team size", co.teamSize],
      ["Industry", (co.industries || []).join(", ") || co.industry],
      ["Company HQ", co.location],
      ["Founders", founders.join(", ")],
      ["Job location", job.location],
      ["Job type", [job.jobType, job.roleType].filter(Boolean).join(", ")],
      ["Salary", salary],
      ["Visa", job.sponsorsVisa],
      ["Experience", job.minExperience],
      ["Skills", skills.join(", ")],
      ["Tech stack", co.techDescriptionHtml && htmlToText(co.techDescriptionHtml).replace(/\n+/g, ", ")],
      ["About the company", co.hiringDescriptionHtml && htmlToText(co.hiringDescriptionHtml).slice(0, 1200)],
      ["Application questions", questions.join(" | ")],
    ]
      .filter(([, v]) => v != null && String(v).trim())
      .map(([k, v]) => `${k}: ${clean(v)}`)
      .join("\n");
    let jobDesc = htmlToText(job.descriptionHtml || job.description);
    if (job.interviewProcessHtml) jobDesc += `\n\nInterview process:\n${htmlToText(job.interviewProcessHtml)}`;
    return {
      ok: !!jobDesc,
      error: jobDesc ? "" : "This job has no description.",
      url: jobId ? `${location.origin}/jobs/${jobId}` : location.href.split("#")[0],
      jobTitle: clean(job.title),
      company: clean(co.name),
      jobDesc,
      details,
      extra: { founders, source: "page data" },
    };
  }

  // No page data (the site changed?): the selection, else the main content's text.
  const selection = String(window.getSelection() || "").trim();
  const main = document.querySelector("main") || document.body;
  const text = clean(selection || shownText(main) || "");
  const title = clean(document.querySelector("h1")?.textContent || document.title.split("|")[0]);
  return {
    ok: !!text,
    error: text ? "" : "Cannot find the job on this page.",
    url: location.href.split("#")[0],
    jobTitle: title.replace(/\s+at\s+.*$/i, ""),
    company: clean((document.title.match(/\bat\s+(.+?)\s*\|/) || [])[1]),
    jobDesc: text.slice(0, 30000),
    details: "",
    extra: { founders: [], source: selection ? "your selection" : "page text (job data not found)" },
  };
}

/**
 * Put the message into the Apply dialog of a Work at a Startup job (runs in the page). Opens
 * the dialog by clicking Apply when it is not open yet. Never sends it.
 * `values`: { message }.
 */
export async function fillWaasApply(values) {
  // Like a person (lib/human.js, installed before Fill): click the field, type key by key,
  // pick the option, choose the day in a calendar. Without it, the value is set directly.
  const human = globalThis.__jfHuman;
  const humanClick = (el) => (human ? human.click(el) : el.click());
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const labelOf = (ta) =>
    [ta.getAttribute("aria-label"), ta.placeholder, ta.name, ...[...(ta.labels || [])].map((l) => l.textContent)]
      .filter(Boolean)
      .join(" ");
  const DIALOG = '[role="dialog"], [aria-modal="true"], dialog[open], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]';

  /** The message box: a textarea in an open dialog, else one labelled "message". */
  const findBox = () => {
    const boxes = [...document.querySelectorAll("textarea")].filter((t) => visible(t) && !t.disabled && !t.readOnly);
    return (
      boxes.find((t) => t.closest(DIALOG) && /message|note|founder|why/i.test(labelOf(t))) ||
      boxes.find((t) => t.closest(DIALOG)) ||
      boxes.find((t) => /your message|message/i.test(labelOf(t))) ||
      null
    );
  };

  let box = findBox();
  let opened = false;
  if (!box) {
    const apply = [...document.querySelectorAll('button, a, [role="button"]')].find(
      (b) => visible(b) && /^\s*apply(\s+now|\s+to\b.*)?\s*$/i.test(b.textContent || b.getAttribute("aria-label") || "")
    );
    if (!apply) return { ok: false, error: "No Apply button on this page. Sign in to Work at a Startup, or click Apply yourself, then Fill again." };
    await humanClick(apply);
    opened = true;
    for (let i = 0; i < 40 && !box; i++) {
      await sleep(150);
      box = findBox();
    }
    if (!box) {
      return {
        ok: false,
        opened,
        error: "Clicked Apply, but no message box appeared. If you are not signed in, sign in first; otherwise open the Apply dialog and click Fill again.",
      };
    }
  }

  // Set the value the way typing does, so the page's React form sees it.
  const text = String(values?.message || "");
  if (human) {
    await human.type(box, text);
    return { ok: true, opened, filled: ["Your message"] };
  }
  box.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  setter.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.dispatchEvent(new Event("change", { bubbles: true }));
  box.scrollIntoView({ block: "center", behavior: "smooth" });
  return { ok: true, opened, filled: ["Your message"] };
}
