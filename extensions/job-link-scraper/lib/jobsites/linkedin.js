// LinkedIn: its entry of SITES (see lib/sites/index.js for what each field means) and the
// code that runs in its pages.

import { keyBy } from "./keys.js";

/** LinkedIn's Easy Apply dialog (where its form fields are), for lib/page.js's scoped scan. */
export const LINKEDIN_APPLY_ROOT = {
  selectors: [".jobs-easy-apply-modal", '[data-test-modal-id="easy-apply-modal"]', ".jobs-easy-apply-content", '[role="dialog"][aria-labelledby*="jobs-apply-header"]'],
  text: "^\\s*(apply to|easy apply)|\\bapply to\\b",
};

export default {
  id: "linkedin",
  name: "LinkedIn",
  home: "https://www.linkedin.com/jobs/",
  // linkedin.com/jobs/view/<id> (also …/apply, and <title-slug>-<id> as signed out), and search / collection pages showing a job (?currentJobId=<id>).
  match: (url) => /^https:\/\/([a-z]{2,3}\.|www\.)?linkedin\.com\/jobs\/(view\/(?:[^/?#]*-)?\d+(?=[/?#]|$)|(search|collections)[^?#]*\?(.*&)?currentJobId=\d+)/i.test(url || ""),
  jobKey: keyBy("linkedin/jobs", /^https?:\/\/(?:[^/]*\.)?linkedin\.com\/jobs\/(?:view\/(?:[^/?#]*-)?(\d+)(?=[/?#]|$)|[^?#]*\?(?:[^#]*&)?currentJobId=(\d+))/i),
  jobHint: "Open a LinkedIn job, e.g. https://www.linkedin.com/jobs/view/4492898733 (sign in to LinkedIn for Easy Apply).",
  formHint: "Scrape questions on the job page finds the company's contact page (its LinkedIn page's Website, then Contact us), opens it and reads its form. On another tab (a contact page or application form you opened), it reads that tab's form.",
  readJob: readLinkedInJob,
  grabNote: (r) => (r.extra?.applied ? `You already applied (${r.extra.applied}).` : r.extra && !r.extra.easyApply ? "No Easy Apply on this job: its Apply opens the company's site." : ""),
  // Easy Apply is a dialog of several steps (Contact info, Resume, questions, Review): Scrape and
  // Fill go one step at a time with the generic reader and filler, inside the dialog only.
  questions: "steps",
  formRoot: LINKEDIN_APPLY_ROOT,
  openForm: openLinkedInEasyApply,
  write: [],
  fill: null,
  applyHint: "Check this step in the Easy Apply dialog, click Next there, then Scrape questions again. On Review, click Submit application yourself.",
  // The After Grab boxes don't run on LinkedIn (the buttons still work). Auto-bid reaches the
  // company instead (see `outreach` in the header and lib/outreach.js).
  noAutoRun: true,
  outreach: true,
};

// ======================= LinkedIn =======================

/**
 * LinkedIn job page (runs in the page): /jobs/view/<id>, or a search / collection page showing a
 * job (?currentJobId=<id>). Grab takes only the job description ("About the job"); the title,
 * company, location, workplace / employment type, pay, the hiring team and whether it has Easy
 * Apply go to the details. LinkedIn changes its class names often, so every value has several
 * fallbacks. Waits up to ~8 s for the job to render. Self-contained.
 */
export async function readLinkedInJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = (s) => clean(s).replace(/\s+/g, " ");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  // Screen-reader copies ("Matches your job preferences, …"), icons and buttons are not the text.
  const SKIP = '.visually-hidden, .a11y-text, [aria-hidden="true"], button, svg, script, style, template';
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
  const first = (sels, root = document) => {
    for (const sel of sels) {
      for (const el of root.querySelectorAll(sel)) if (line(el.innerText)) return el;
    }
    return null;
  };
  // Signed out, LinkedIn covers the job with its "Sign in / Join now" dialog (it may show a moment
  // after the page): close it with its X (Dismiss). Also the "sign in to see more" dialogs.
  const closeSignIn = () => {
    let closed = false;
    for (const b of document.querySelectorAll(".contextual-sign-in-modal__modal-dismiss, .sign-in-modal__dismiss, .modal__dismiss, [role='dialog'] button[aria-label='Dismiss']")) {
      if (visible(b)) {
        b.click();
        closed = true;
      }
    }
    return closed;
  };
  if (closeSignIn()) await sleep(400);

  const DESC = [
    "#job-details",
    ".jobs-description__content .jobs-box__html-content",
    ".jobs-description-content__text",
    ".jobs-description__content",
    ".show-more-less-html__markup",
    ".description__text",
    '[data-testid="expandable-text-box"]',
  ];
  const ABOUT = /^about the job$/i;
  /** The description: a known container, else the block under the "About the job" heading. */
  const findDesc = () => {
    const el = first(DESC);
    const t = el ? textOf(el).replace(/^about the job\s*/i, "") : "";
    if (t.length > 80) return t;
    for (const h of document.querySelectorAll("h1, h2, h3, h4, span, div")) {
      if (h.children.length > 1 || !ABOUT.test(line(h.innerText))) continue;
      for (let node = h.parentElement, i = 0; node && i < 5; node = node.parentElement, i++) {
        const text = textOf(node).replace(/^about the job\s*/i, "");
        if (text.length > 200) return text;
      }
    }
    return "";
  };
  // The full description, not the first lines: open "See more" (it only expands the text).
  const expand = () => {
    for (const b of document.querySelectorAll('.jobs-description__footer-button, button[aria-label*="see more description" i], .show-more-less-html__button--more, [data-testid="expandable-text-button"]')) {
      if (visible(b) && /more/i.test(`${b.innerText} ${b.getAttribute("aria-label") || ""}`)) b.click();
    }
  };

  let jobDesc = "";
  for (let i = 0; i < 16 && !(jobDesc = findDesc()); i++) {
    closeSignIn();
    await sleep(500);
  }
  if (jobDesc) {
    closeSignIn();
    expand();
    await sleep(300);
    // "See more" may open the sign-in dialog again.
    if (closeSignIn()) await sleep(300);
    jobDesc = findDesc() || jobDesc;
  }

  // Title and company: the top card, else the tab title "Title | Company | LinkedIn".
  const tabParts = document.title.replace(/^\(\d+\)\s*/, "").split(" | ").map((s) => s.trim());
  let jobTitle = line(first([
    ".job-details-jobs-unified-top-card__job-title h1",
    ".job-details-jobs-unified-top-card__job-title",
    ".jobs-unified-top-card__job-title",
    ".top-card-layout__title",
    ".jobs-details h1",
    "main h1",
    "h1",
  ])?.innerText?.split("\n")[0]);
  if (!jobTitle || /^(jobs?|linkedin)$/i.test(jobTitle)) jobTitle = tabParts.length >= 3 ? tabParts[0] : "";
  const companyEl = first([
    ".job-details-jobs-unified-top-card__company-name a",
    ".job-details-jobs-unified-top-card__company-name",
    ".jobs-unified-top-card__company-name a",
    ".jobs-unified-top-card__company-name",
    ".topcard__org-name-link",
    ".top-card-layout__card a[href*='/company/']",
  ]);
  let company = line(companyEl?.innerText?.split("\n")[0]);
  if (!company && tabParts.length >= 3) company = tabParts[1];

  // The company's LinkedIn page.
  const companyLinks = [...document.querySelectorAll("a[href*='/company/']")].filter((a) => /\/company\/[^/?#]+/.test(a.href));
  let link = companyEl?.closest("a") || companyEl?.querySelector("a[href*='/company/']");
  if (!link && company) link = companyLinks.find((a) => line(a.innerText).toLowerCase() === company.toLowerCase());
  const slug = link?.href.match(/^https:\/\/[^/]*linkedin\.com\/company\/([^/?#]+)/)?.[1];
  // With the public job page's "trk": signed out, the bare /company/<slug>/ goes to LinkedIn's sign-in wall.
  const companyPage = slug ? `https://www.linkedin.com/company/${slug}?trk=public_jobs_topcard-org-name` : "";

  // "Seattle, WA · Reposted 1 week ago · Over 100 applicants" (signed in), or the public page's rows.
  const topLine = [".job-details-jobs-unified-top-card__primary-description-container", ".job-details-jobs-unified-top-card__tertiary-description-container", ".jobs-unified-top-card__primary-description", ".topcard__flavor-row"]
    .map((sel) => [...document.querySelectorAll(sel)].map((e) => line(textOf(e))).join(" · "))
    .find(Boolean) || "";
  const bits = topLine.split(/\s*·\s*/).map(line).filter(Boolean);
  const jobPlace = bits.find((b) => !/ago|applicant|clicked|people|promoted|responses|actively/i.test(b)) || "";
  const posted = bits.find((b) => /ago/i.test(b)) || "";
  const applicants = bits.find((b) => /applicant|clicked apply/i.test(b)) || "";
  // Workplace type, employment type, pay: "Remote · Full-time · $150K/yr - $180K/yr".
  const pills = [...new Set([...document.querySelectorAll(".job-details-fit-level-preferences button, .job-details-preferences-and-skills__pill, .job-details-jobs-unified-top-card__job-insight")]
    .map((e) => line(e.matches("button") ? e.innerText.replace(/Matches your job preferences[^\n]*/i, "") : textOf(e)))
    .filter((t) => t && t.length < 120))];
  // The public page: "Seniority level: Mid-Senior level", "Employment type: Full-time"…
  const criteria = [...document.querySelectorAll(".description__job-criteria-item")]
    .map((li) => [line(li.querySelector("h3")?.innerText), line(li.querySelector("span")?.innerText)])
    .filter(([k, v]) => k && v);

  // The hiring team ("Meet the hiring team" / "Contact the job poster"): names, titles, profiles.
  const team = [];
  for (const h of document.querySelectorAll("h2, h3")) {
    if (!/meet the hiring team|contact the job poster|people you can reach out to/i.test(line(h.innerText))) continue;
    const box = h.closest("section, .artdeco-card, .job-details-module, .message-the-recruiter") || h.parentElement?.parentElement;
    for (const a of box?.querySelectorAll("a[href*='/in/']") || []) {
      const profile = a.href.split("?")[0];
      if (team.some((p) => p.profile === profile)) continue;
      const name = line(textOf(a).split("\n")[0]).replace(/\s*·?\s*(1st|2nd|3rd\+?)$/i, "");
      if (!name || /^(message|view|see|show)/i.test(name)) continue;
      const card = a.closest("li, .hirer-card__hirer-information, .base-main-card, .display-flex") || a.parentElement;
      const title = line(
        card?.querySelector(".hirer-card__hirer-job-title, .base-main-card__subtitle, .jobs-poster__headline, .text-body-small")?.innerText ||
          textOf(card).split("\n").map(line).find((t) => t && t !== name && !/^(message|follow|connect|job poster|·|1st|2nd|3rd)/i.test(t) && !/mutual|connection/i.test(t)) ||
          ""
      );
      team.push({ name, title: title === name ? "" : title, profile });
    }
    if (team.length) break;
  }

  // Easy Apply or the company's site (or applied already).
  const applyBtn = [...document.querySelectorAll(".jobs-apply-button, #jobs-apply-button-id, button[aria-label*='apply' i], a[aria-label*='apply' i]")].find(visible);
  const applyText = applyBtn ? line(`${applyBtn.innerText} ${applyBtn.getAttribute("aria-label") || ""}`) : "";
  const easyApply = /easy apply/i.test(applyText);
  const topCard = document.querySelector(".job-details-jobs-unified-top-card__container--two-pane, .jobs-unified-top-card, .jobs-details__main-content, main");
  const applied = (String(topCard?.innerText || "").match(/\b(Applied \d+ \w+ ago|Application submitted[^\n]*)/i) || [])[1] || "";

  const id = location.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)(?=\/|$)/)?.[1] || new URLSearchParams(location.search).get("currentJobId");
  const url = id ? `https://www.linkedin.com/jobs/view/${id}/` : location.href.split("#")[0];
  const details = [
    ["Company", company],
    ["Company LinkedIn page", companyPage],
    ["Job location", jobPlace],
    ["Job type", pills.join(" · ")],
    ...criteria,
    ["Posted", posted],
    ["Applicants", applicants],
    ["Hiring team", team.map((p) => [p.name, p.title].filter(Boolean).join(", ")).join(" | ")],
    ["Hiring team profiles", team.map((p) => p.profile).join(" ")],
    ["Apply", applied ? `already applied (${applied})` : easyApply ? "Easy Apply on LinkedIn" : applyBtn ? "on the company's site" : ""],
  ]
    .filter(([, v]) => v != null && String(v).trim())
    .map(([k, v]) => `${k}: ${line(v)}`)
    .join("\n");

  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : "Cannot find the job description on this tab. Open the job (scroll to it if needed) and Grab again, or paste it.",
    url,
    jobTitle,
    company,
    jobDesc: jobDesc.slice(0, 30000),
    details,
    extra: { source: "job page", easyApply, applied, team, companyPage },
  };
}

/**
 * Open the job's Easy Apply dialog when it isn't open yet (runs in the page). `root`: where the
 * dialog is (LINKEDIN_APPLY_ROOT). Clicks "Continue applying" on LinkedIn's safety reminder.
 * Returns { ok, error?, opened, external? } — external: the job applies on the company's site.
 * Self-contained.
 */
export async function openLinkedInEasyApply(root) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const places = () => {
    const out = [document];
    for (const el of document.querySelectorAll("body *")) if (el.shadowRoot) out.push(el.shadowRoot);
    return out;
  };
  const dialog = () => {
    const ps = places();
    for (const sel of root?.selectors || []) for (const p of ps) for (const el of p.querySelectorAll(sel)) if (visible(el)) return el;
    if (root?.text) {
      const re = new RegExp(root.text, "i");
      for (const p of ps) for (const el of p.querySelectorAll('[role="dialog"], dialog[open]')) if (visible(el) && re.test(String(el.innerText || "").slice(0, 600))) return el;
    }
    return null;
  };
  if (dialog()) return { ok: true, opened: false };

  const label = (b) => line(`${b.innerText || ""} ${b.getAttribute("aria-label") || ""}`);
  const buttons = [...document.querySelectorAll("button, a")].filter(visible);
  const easy = buttons.find(
    (b) =>
      /easy apply/i.test(label(b)) &&
      !/filter|jobs with/i.test(label(b)) &&
      (b.matches(".jobs-apply-button, #jobs-apply-button-id") || /^easy apply$/i.test(line(b.innerText)) || /easy apply to/i.test(b.getAttribute("aria-label") || ""))
  );
  if (!easy) {
    const top = String(document.querySelector(".job-details-jobs-unified-top-card__container--two-pane, .jobs-unified-top-card, main")?.innerText || "");
    if (/\bApplied \d+ \w+ ago|Application submitted/i.test(top)) return { ok: false, error: "You already applied to this job on LinkedIn." };
    const ext = buttons.find((b) => b.matches(".jobs-apply-button, #jobs-apply-button-id") || /^apply$/i.test(line(b.innerText)) || /company website/i.test(b.getAttribute("aria-label") || ""));
    if (ext) {
      return {
        ok: false,
        external: true,
        error: "This job has no Easy Apply: its Apply button opens the company's site. Click Apply there, then Scrape questions on that tab (or Grab job, when it is a Greenhouse, Ashby or Rippling job).",
      };
    }
    return { ok: false, error: "No Easy Apply button on this tab. Sign in to LinkedIn and open the job page, then Scrape questions again." };
  }
  easy.click();
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (dialog()) {
      await sleep(600); // its fields render a moment later
      return { ok: true, opened: true };
    }
    // "Job search safety reminder" before some jobs: Continue applying.
    const go = [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((b) => visible(b) && /continue applying/i.test(label(b)));
    if (go) go.click();
  }
  return { ok: false, opened: true, error: "Clicked Easy Apply, but its dialog didn't open. Open it yourself, then Scrape questions again." };
}
