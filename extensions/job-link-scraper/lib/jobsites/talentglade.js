// TalentGlade: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { UUID } from "./keys.js";

export default {
  id: "talentglade",
  name: "TalentGlade",
  home: "https://talentglade.com/",
  // <company>.talentglade.com/apply/<job id> (32 hex digits, or a UUID): the job and its form.
  match: (url) => new RegExp(`^https://[a-z0-9-]+\\.talentglade\\.com/apply/([0-9a-f]{32}|${UUID})/?([?#]|$)`, "i").test(url || ""),
  // The id without dashes, so both spellings are the same job.
  jobKey: (url) => {
    const m = String(url || "").match(new RegExp(`^https?://([a-z0-9-]+)\\.talentglade\\.com/apply/([0-9a-f]{32}|${UUID})`, "i"));
    return m ? `talentglade/${m[1].toLowerCase()}/${m[2].replace(/-/g, "").toLowerCase()}` : "";
  },
  jobHint: "Open a TalentGlade job's apply page, e.g. https://craftbridge-digital.talentglade.com/apply/10add1a62b2d4966999f2c9a9d0e4f3e.",
  formHint: "The application form is on the job's apply page (each step of it is a step here).",
  readJob: readTalentGladeJob,
  // The form has several steps (Step 1 of N … Continue): read and filled one step at a time
  // with the generic reader and filler.
  questions: "steps",
  // The form is in the page itself. From "The details" on, the page also has a Cloudflare Turnstile
  // iframe, and reading every frame would wait for as long as that one keeps loading.
  mainFrame: true,
  write: [],
  fill: null,
  applyHint: "Check this step of the TalentGlade form, click Continue there, then Scrape questions again. On the last step, click Submit application yourself.",
};

// ======================= TalentGlade =======================

/**
 * TalentGlade job apply page (runs in the page). The page is an empty React app that loads the
 * job from the company's careers endpoint on the same site:
 *   /__careers?company_slug=<subdomain>&type=job&job_id=<id>
 * (no sign-in, no key), so the job is read from there. When that fails, the job text is read from
 * the page itself.
 */
export async function readTalentGladeJob() {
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

  const slug = location.hostname.split(".")[0].toLowerCase();
  const m = location.pathname.match(/\/apply\/([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const jobId = m ? m[1].replace(/-/g, "").toLowerCase() : "";
  const url = jobId ? `${location.origin}/apply/${jobId}` : location.href.split(/[?#]/)[0];

  let job = null;
  let fetchError = "";
  if (jobId) {
    try {
      const q = new URLSearchParams({ company_slug: slug, type: "job", job_id: jobId });
      const res = await fetch(`/__careers?${q}`, { headers: { Accept: "application/json" } });
      const data = await res.json().catch(() => null);
      if (res.ok && data && (data.title || data.description_html || data.description_plain)) job = data;
      else fetchError = clean(data?.error) || `HTTP ${res.status}`;
    } catch (e) {
      fetchError = String(e?.message || e);
    }
  }

  const company = clean(job?.company?.brand_name || job?.company?.name || slug);
  const label = (s) => clean(String(s || "").replace(/[-_]+/g, " ")).replace(/^./, (c) => c.toUpperCase());
  const money = (n) => (n == null || n === "" ? "" : Number(n).toLocaleString("en-US"));
  const pay =
    job && (job.salary_min != null || job.salary_max != null)
      ? [[money(job.salary_min), money(job.salary_max)].filter(Boolean).join(" - "), job.salary_currency].filter(Boolean).join(" ")
      : "";
  const details = job
    ? [
        ["Company", company],
        ["Company website", job.company?.website_url],
        ["Industry", job.industry_name],
        ["Department", job.department],
        ["Job location", [job.city, job.region, job.country_code].filter(Boolean).join(", ")],
        ["Workplace", label(job.workplace_type)],
        ["Employment", label(job.employment_type)],
        ["Seniority", label(job.seniority_level)],
        ["Pay", pay],
        ["Posted", String(job.published_at || "").slice(0, 10)],
        ["Expires", String(job.expires_at || "").slice(0, 10)],
        ["Apply by email", job.apply_type === "email" ? job.apply_email : ""],
        ["Apply on", job.apply_type && job.apply_type !== "internal_form" && job.apply_url ? job.apply_url : ""],
      ]
        .filter(([, v]) => v != null && String(v).trim())
        .map(([k, v]) => `${k}: ${clean(v)}`)
        .join("\n")
    : "";

  // The description, then its Requirements and Benefits sections when the job has them.
  let jobDesc = job
    ? [
        htmlToText(job.description_html) || clean(job.description_plain),
        job.requirements_html ? `Requirements\n\n${htmlToText(job.requirements_html)}` : "",
        job.benefits_html ? `Benefits\n\n${htmlToText(job.benefits_html)}` : "",
      ]
        .filter((s) => s && s.trim())
        .join("\n\n")
    : "";
  let source = job ? "TalentGlade careers data" : "";
  let jobTitle = clean(job?.title || job?.closed_title);
  if (!jobDesc) {
    // No job data (the site changed?): the selection, else the page's text.
    const selection = String(window.getSelection() || "").trim();
    const main = document.querySelector("main") || document.getElementById("root") || document.body;
    jobDesc = clean(selection || shownText(main) || "").slice(0, 30000);
    source = selection ? "your selection" : `page text (job data not found${fetchError ? `: ${fetchError}` : ""})`;
    jobTitle ||= clean(document.querySelector("h1, h2")?.textContent);
  }
  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : `Cannot find the job on this page${fetchError ? ` (${fetchError})` : ""}.`,
    url,
    jobTitle,
    company,
    jobDesc,
    details,
    extra: { source },
  };
}
