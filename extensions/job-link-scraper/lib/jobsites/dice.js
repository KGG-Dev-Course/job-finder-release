// Dice: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { UUID, keyBy } from "./keys.js";

/**
 * Dice's application (www.dice.com/job-applications/<id>/wizard), for lib/page.js's scoped scan:
 * the page's main part, so the header's job search box is not read as a question.
 */
export const DICE_APPLY_ROOT = {
  selectors: ["main", '[role="main"]', "body"],
  text: "",
};

export default {
  id: "dice",
  name: "Dice",
  home: "https://www.dice.com/jobs",
  // www.dice.com/job-detail/<job id> (job page) and /job-applications/<job id>/wizard (its Apply).
  match: (url) => new RegExp(`^https://(www\\.)?dice\\.com/(job-detail|job-applications)/${UUID}(/[^?#]*)?/?([?#]|$)`, "i").test(url || ""),
  jobKey: keyBy("dice", new RegExp(`^https?://(?:www\\.)?dice\\.com/(?:job-detail|job-applications)/(${UUID})`, "i")),
  jobHint: "Open a Dice job page, e.g. https://www.dice.com/job-detail/5c9a6e1e-44bc-4a94-9915-222924884e41 (sign in to Dice to apply).",
  readJob: readDiceJob,
  grabNote: (r) =>
    r.extra?.applied
      ? `You already applied on Dice (${r.extra.applied}).`
      : r.extra?.external
        ? "This job's Apply opens the company's site: apply there, then Save."
        : "",
  formHint:
    "Scrape questions opens the job's Apply (Dice's application, each page of it is a step; sign in to Dice first) and reads its questions. A job with no questions needs no Scrape: apply on Dice, then Save.",
  // Dice's application is a page of several steps (resume, the employer's questions, review):
  // Scrape and Fill go one step at a time with the generic reader and filler, in its main part.
  // The page also has chat and ad iframes: not waited for.
  questions: "steps",
  formRoot: DICE_APPLY_ROOT,
  openForm: openDiceApply,
  mainFrame: true,
  write: [],
  fill: null,
  // Dice applies with the resume on your Dice profile: Save shows right after Grab (default resume).
  quickSave: true,
  // The After Grab boxes never run here (click Scrape questions yourself when the job asks any),
  // except "Submit and mark applied": Apply Now, Next through the application, Submit, Applied.
  noAutoRun: true,
  quickApply: diceWizard,
  applyHint: "Check this step of Dice's application, click Next there, then Scrape questions again. On the last step, click Submit yourself.",
};

// ======================= Dice =======================

/**
 * Dice job page, www.dice.com/job-detail/<job id> (runs in the page). The page (Next.js) has the
 * job as schema.org JobPosting data (<script type="application/ld+json" id="jobDetailStructuredData">):
 * title, company, the description (HTML), location, pay and dates, read from there. The header's
 * chips (Contract W2, On-site, the pay as shown), the skills, Dice's ids and the Apply button come
 * from the rendered page, which is also the fallback when the data is missing. Waits up to ~8 s
 * for this job's data (Dice changes jobs without reloading the page). Self-contained.
 */
export async function readDiceJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = (s) => clean(s).replace(/\s+/g, " ");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SKIP = 'button, svg, script, style, template, img, [aria-hidden="true"], [inert]';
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
  /** HTML (the data's description) as text; parsed inert, nothing of it runs. */
  const htmlText = (html) => textOf(new DOMParser().parseFromString(`<div>${String(html || "")}</div>`, "text/html").body);

  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const idOf = (s) => (String(s || "").match(UUID_RE)?.[0] || "").toLowerCase();
  const id = idOf(location.pathname);

  /** This job's JobPosting data (not another job's, left from the page before). */
  const findData = () => {
    for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
      let d;
      try {
        d = JSON.parse(el.textContent || "");
      } catch {
        continue;
      }
      for (const x of [d, ...(Array.isArray(d) ? d : []), ...(Array.isArray(d?.["@graph"]) ? d["@graph"] : [])]) {
        if (!x || x["@type"] !== "JobPosting") continue;
        const xid = idOf(x.url) || idOf(x.identifier?.value);
        if (!id || !xid || xid === id) return x;
      }
    }
    return null;
  };
  /** This job's header card is on the page (the rendered job, as a fallback). */
  const header = () => {
    const card = document.querySelector('[data-testid="job-detail-header-card"]');
    const guid = card?.closest("[data-job-guid]")?.getAttribute("data-job-guid");
    return card && (!id || !guid || guid.toLowerCase() === id) ? card : null;
  };

  let data = null;
  for (let i = 0; i < 16 && !(data = findData()) && !header(); i++) await sleep(500);
  const card = header();

  // ---- the rendered page ----
  const jobTitle = line(data?.title) || line(card?.querySelector("h1")?.innerText) || line(document.querySelector("main h1")?.innerText);
  const companyLink = (card || document).querySelector('main a[href*="/company-profile/"], [data-testid="job-detail-header-card"] a[href*="/company-profile/"]');
  const company = line(data?.hiringOrganization?.name) || line(companyLink?.innerText);
  // "Remote in Phoenix, AZ, US · Posted 14 hours ago · Updated 3 hours ago"
  const where = card ? [...card.querySelectorAll("span > span")].map((s) => line(s.innerText).replace(/^[·•|-]\s*/, "")).filter(Boolean) : [];
  // The chips under the title: employment type, workplace (On-site / Remote / Hybrid), pay.
  const chips = card
    ? [...card.querySelectorAll("div")]
        .filter((d) => !d.children.length && line(d.innerText) && line(d.innerText).length < 60 && !d.closest("a, button, h1"))
        .map((d) => line(d.innerText))
        .filter((t) => t !== company && t !== jobTitle && !where.includes(t))
    : [];

  /** The section under a heading ("Skills", "Summary", "Company Info"): its elements until the next heading. */
  const heading = (re, tags = "h2, h3") => [...document.querySelectorAll(`main ${tags.split(",").join(", main ")}`)].find((h) => re.test(line(h.innerText)));
  const skillsHead = heading(/^skills$/i);
  // The skills list is there twice (one for sizing, hidden): the first list, its unique items.
  const skillList = skillsHead?.parentElement?.querySelector("ul");
  const skills = skillList ? [...new Set([...skillList.querySelectorAll("li")].map((li) => line(li.textContent)).filter(Boolean))] : [];

  // Dice Id / Position Id (the recruiter's own reference).
  const legal = document.querySelector('[data-testid="legalInfo-companyName"]')?.closest("ul");
  const legalItems = legal ? [...legal.querySelectorAll("li")].map((li) => line(li.innerText)) : [];
  const positionId = legalItems.find((t) => /^position id:/i.test(t))?.replace(/^position id:\s*/i, "") || "";

  // The Apply button: Apply / Easy Apply (Dice's own form), Applied, or the company's site.
  const apply = document.querySelector('[data-testid="apply-button"], #apply-button');
  const applyText = line(apply?.innerText || apply?.getAttribute("aria-label"));
  let applyHref = "";
  try {
    applyHref = apply?.getAttribute("href") ? new URL(apply.getAttribute("href"), location.href).href : "";
  } catch {
    /* not an address */
  }
  const applied = /\bapplied\b/i.test(applyText) ? applyText : "";
  const external = !!applyHref && !/(^|\.)dice\.com$/i.test(new URL(applyHref).hostname);

  // ---- the description ----
  let jobDesc = "";
  let source = "page data";
  if (data?.description) jobDesc = htmlText(data.description);
  if (!jobDesc) {
    // The rendered Summary: its description block (a CSS-module class "…_jobDescription"), else
    // the block after the heading.
    const sum = heading(/^summary$/i);
    const body = document.querySelector('main [class*="jobDescription"]') || sum?.nextElementSibling?.firstElementChild || sum?.nextElementSibling;
    jobDesc = textOf(body);
    source = "job page";
  }

  // ---- details ----
  const addr = data?.jobLocation?.address || (Array.isArray(data?.jobLocation) ? data.jobLocation[0]?.address : null) || {};
  const place = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(", ");
  const remote = /telecommute/i.test(String(data?.jobLocationType || ""));
  const pay = data?.baseSalary?.minValue != null || data?.baseSalary?.value != null
    ? (() => {
        const b = data.baseSalary;
        const v = b.value && typeof b.value === "object" ? b.value : b;
        const range = [v.minValue, v.maxValue].filter((x) => x != null).join(" - ") || String(v.value ?? "");
        return [b.currency || v.currency, range, v.unitText && `per ${String(v.unitText).toLowerCase()}`].filter(Boolean).join(" ");
      })()
    : "";
  const day = (s) => (s ? String(s).slice(0, 10) : "");
  const details = [
    ["Company", company],
    ["Location", where[0] || [remote && "Remote", place].filter(Boolean).join(" · ")],
    ["Job", [...new Set(chips)].join(" · ")],
    ["Employment type", chips.length ? "" : [].concat(data?.employmentType || []).join(", ")],
    ["Pay", chips.some((c) => /\$|\d+\s*(k|hourly|yearly|per)/i.test(c)) ? "" : pay],
    ["Posted", day(data?.datePosted) || where.find((t) => /^posted/i.test(t))?.replace(/^posted\s*/i, "")],
    ["Apply by", day(data?.validThrough)],
    ["Skills", skills.join(", ")],
    ["Position Id", positionId],
    ["Apply", applied ? `Applied on Dice (${applied})` : external ? `on the company's site (${applyHref})` : "on Dice, with the resume on your Dice profile"],
  ]
    .filter(([, v]) => v && String(v).trim())
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");

  if (!jobDesc) {
    // The page changed? Your selection, else the page's main text.
    const selection = String(window.getSelection() || "").trim();
    jobDesc = clean(selection || shownText(document.querySelector("main")) || "");
    source = selection ? "your selection" : "page text (job description not found)";
  }
  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : "Cannot find the job on this tab. Open the Dice job page (wait for it to load) and Grab again.",
    url: id ? `https://www.dice.com/job-detail/${id}` : location.href.split(/[?#]/)[0],
    jobTitle,
    company,
    jobDesc: jobDesc.slice(0, 30000),
    details,
    extra: { source, applied, external: external ? applyHref : "" },
  };
}

/**
 * Open Dice's application when it isn't open yet (runs in the page). On the job page, Apply is a
 * link to the application page (/job-applications/<id>/wizard): it goes there and returns
 * { navigated: <its address> }, and lib/flow.js runs this again once that page has loaded. On the
 * application page, waits for its fields to show. `root`: DICE_APPLY_ROOT.
 * Returns { ok, error?, opened, navigated? }. Self-contained.
 */
export async function openDiceApply(root) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const scope = () => {
    for (const sel of root?.selectors || []) for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    return document.body;
  };
  const FIELDS = 'input:not([type="hidden"]):not([type="search"]), select, textarea';

  if (/^\/job-applications\//i.test(location.pathname)) {
    // The application page: wait for its step to render (a file input or a radio may be hidden
    // behind its own button, so its label or parent counts as shown).
    for (let t = 0; t < 12000; t += 250) {
      const fields = [...scope().querySelectorAll(FIELDS)].filter((f) => visible(f) || visible(f.labels?.[0]) || visible(f.parentElement));
      if (fields.length) {
        await sleep(400); // the rest of its fields render a moment later
        return { ok: true, opened: false };
      }
      await sleep(250);
    }
    if (/sign\s*in|log\s*in/i.test(line(document.title) + " " + line(scope().innerText).slice(0, 400))) {
      return { ok: false, error: "Dice asks you to sign in: sign in on this tab, then Scrape questions again." };
    }
    return { ok: false, error: "No questions on this step of Dice's application (e.g. Review): check it, then Submit there, or click Next and Scrape again." };
  }

  // The job page: its Apply button (a link to the application, or to the company's site).
  const apply = document.querySelector('[data-testid="apply-button"], #apply-button');
  const text = line(apply?.innerText || apply?.getAttribute("aria-label"));
  if (!apply) return { ok: false, error: "No Apply button on this tab. Open the Dice job page (wait for it to load), then Scrape questions again." };
  if (/\bapplied\b/i.test(text)) return { ok: false, error: `You already applied to this job on Dice (${text}).` };
  let href = "";
  try {
    href = apply.getAttribute("href") ? new URL(apply.getAttribute("href"), location.href).href : "";
  } catch {
    /* not an address */
  }
  if (href && !/(^|\.)dice\.com$/i.test(new URL(href).hostname)) {
    return { ok: false, error: `This job's Apply opens the company's site (${href}): open it there, then Scrape questions on that tab.` };
  }
  if (!href) {
    // A button (no address): click it; the application opens on this tab or in a dialog.
    apply.click();
    return { ok: true, opened: true, navigated: "" };
  }
  location.assign(href);
  return { ok: true, opened: true, navigated: href };
}

/**
 * Dice's application, applied with what Dice has (runs in the page; lib/flow.js's quickApply):
 *   job page    www.dice.com/job-detail/<id>: its Apply Now button ([data-testid="apply-button"]),
 *               a link to /job-applications/<id>/start-apply, which goes on to .../wizard.
 *   wizard      "Step 1 of 2" Resume & Cover Letter (Next, a submit button), then "Step 2 of 2"
 *               Review your application (Back / Submit); a job with questions has a step for them.
 *   success     .../wizard/success: [data-testid="job-application-success-card"] ("Huzzah! Your
 *               application is on its way!").
 *   login       Apply when signed out goes to /dashboard/login?redirectUrl=…
 * `action`: "state" (what the page shows), "apply" (click Apply Now), "next", "submit".
 * Self-contained.
 */
export async function diceWizard(root, action = "state") {
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const scope = () => {
    for (const sel of root?.selectors || []) for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    return document.body;
  };
  const path = location.pathname;
  const disabled = (b) => b.disabled || b.getAttribute("aria-disabled") === "true" || b.hasAttribute("data-disabled");
  const NEXT = /^(next|continue|save (and|&) continue)$/i;
  const SUBMIT = /^submit( (my )?application)?$/i;
  const buttonsIn = (box, re) =>
    [...box.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(
      (b) => visible(b) && !b.closest("header, nav, [data-testid='job-card']") && re.test(line(b.innerText || b.value || b.getAttribute("aria-label")))
    );
  // The application's own part of the page: the "Application progress" meter's box that also holds
  // its buttons (the wizard page's <main> is hidden, and recommended job cards share the page).
  const meter = [...document.querySelectorAll('[role="meter"], [role="progressbar"]')].find((m) => visible(m) && /application|step/i.test(m.getAttribute("aria-label") + " " + m.getAttribute("aria-valuetext")));
  const wizard = (() => {
    for (let el = meter?.parentElement, i = 0; el && el !== document.body && i < 10; el = el.parentElement, i++) {
      if (buttonsIn(el, NEXT).length || buttonsIn(el, SUBMIT).length) return el;
    }
    return scope();
  })();
  /** The visible button of the application whose text is one of `re` (not the header's, not a job card's). */
  const button = (re) => buttonsIn(wizard, re)[0] || null;

  const successCard = document.querySelector('[data-testid="job-application-success-card"]');
  const success = /\/job-applications\/[^/]+\/wizard\/success\/?$/i.test(path) || (visible(successCard) && /application is on its way|application (was |has been )?(submitted|sent)/i.test(line(successCard.innerText)));
  const login = /^\/(dashboard\/)?login\b/i.test(path) || /\/sign-?in\b/i.test(path);

  if (action === "state") {
    if (success) return { page: "success", text: line(successCard?.innerText).slice(0, 160) };
    if (login) return { page: "login" };
    if (/^\/job-detail\//i.test(path)) {
      const apply = document.querySelector('[data-testid="apply-button"], #apply-button');
      const text = line(apply?.innerText || apply?.getAttribute("aria-label"));
      let href = "";
      try {
        href = apply?.getAttribute("href") ? new URL(apply.getAttribute("href"), location.href).href : "";
      } catch {
        /* not an address */
      }
      return {
        page: "job",
        apply: !!apply,
        applied: /\bapplied\b/i.test(text) ? text : "",
        // (Its address is the sign-in page's even when you are signed in: not a sign of being signed out.)
        external: href && !/(^|\.)dice\.com$/i.test(new URL(href).hostname) ? href : "",
      };
    }
    if (/^\/job-applications\//i.test(path)) {
      const s = wizard;
      const step = line(meter?.getAttribute("aria-valuetext")) || (line(s.innerText).match(/step \d+ of \d+/i) || [""])[0];
      const heading = line([...s.querySelectorAll("h2, h3, legend")].find(visible)?.innerText);
      const next = button(NEXT);
      const submit = button(SUBMIT);
      // What the form shows as wrong (a required question left empty).
      const errors = [
        ...new Set(
          [...s.querySelectorAll('[role="alert"], [aria-invalid="true"], [data-invalid], [class*="error" i]:not(svg):not(path)')]
            .filter(visible)
            .map((el) => (el.matches("input, select, textarea, [aria-invalid='true']") ? line(el.labels?.[0]?.innerText || el.getAttribute("aria-label") || el.name) + ": required" : line(el.innerText)))
            .filter((t) => t && t.length < 200)
        ),
      ].slice(0, 4);
      // Still loading (no buttons yet), or busy sending (Dice disables its buttons meanwhile).
      return {
        page: "wizard",
        step: [step, heading].filter(Boolean).join(" · "),
        next: next ? (disabled(next) ? "disabled" : line(next.innerText || next.value)) : "",
        submit: submit ? (disabled(submit) ? "disabled" : line(submit.innerText || submit.value)) : "",
        errors,
      };
    }
    return { page: "other" };
  }

  if (action === "apply") {
    const apply = document.querySelector('[data-testid="apply-button"], #apply-button');
    if (!apply || !visible(apply)) return { ok: false, error: "No Apply Now button on this tab. Open the Dice job page (wait for it to load)." };
    const text = line(apply.innerText || apply.getAttribute("aria-label"));
    if (/\bapplied\b/i.test(text)) return { ok: false, error: `You already applied to this job on Dice (${text}).` };
    apply.scrollIntoView({ block: "center" });
    apply.click(); // a link (Next.js): goes to the application on this tab
    return { ok: true, clicked: text || "Apply Now" };
  }

  // "locate-submit": where Submit is on screen, for a real mouse click (its point, else null).
  const locate = action === "locate-submit";
  const b = button(action === "submit" || locate ? SUBMIT : NEXT);
  if (!b) return { ok: false, error: `No ${action === "next" ? "Next" : "Submit"} button on this step of Dice's application.` };
  if (disabled(b)) return { ok: false, error: `Dice's ${line(b.innerText)} button is disabled on this step.` };
  b.scrollIntoView({ block: "center" });
  if (locate) {
    await new Promise((r) => setTimeout(r, 150));
    const r = b.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(x, y);
    return { ok: true, clicked: line(b.innerText || b.value), point: hit && (hit === b || b.contains(hit)) ? { x, y } : null };
  }
  b.click();
  return { ok: true, clicked: line(b.innerText || b.value) };
}
