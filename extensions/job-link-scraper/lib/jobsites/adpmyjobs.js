// ADP MyJobs: a company's career site on myjobs.adp.com (not ADP Workforce Now, lib/sites/adp.js).
// Its entry of SITES (see lib/sites/index.js for what each field means) and the code that runs in
// its pages. Job pages: myjobs.adp.com/<company>/cx/job-details?reqId=<id>. Grab job reads the job;
// applying is yours: Apply takes you to ADP's sign-in (your email or phone, then a code ADP sends;
// a profile is made when ADP doesn't know you), and after it the application's steps are read and
// filled the generic way (Scrape questions, Fill this step), as on Other.

const JOB_RE = /^https:\/\/myjobs\.adp\.com\/([a-z0-9][a-z0-9_-]*)\/cx\/job-details\?(?:[^#]*&)?reqId=(\d{6,})/i;

export default {
  id: "adpmyjobs",
  name: "ADP MyJobs",
  home: "https://myjobs.adp.com/",
  match: (url) => JOB_RE.test(url || ""),
  // Requisition ids are per company: adpmyjobs/<company>/<reqId>.
  jobKey: (url) => {
    const m = String(url || "").match(JOB_RE);
    return m ? `adpmyjobs/${m[1].toLowerCase()}/${m[2]}` : "";
  },
  // Its sign-in and application are other pages of the company's career site.
  formMatch: (url) => /^https:\/\/myjobs\.adp\.com\/[a-z0-9][a-z0-9_-]*\//i.test(url || ""),
  jobHint: "Open a job on a company's ADP career site, e.g. https://myjobs.adp.com/inspiracareers/cx/job-details?reqId=5001207586406.",
  formHint: "Click Apply on the job page and sign in to ADP yourself (your email or phone, then the code ADP sends). Then, on each step of the application, Scrape questions and Fill this step.",
  readJob: readAdpMyJobsJob,
  grabNote: () => "To apply: click Apply and sign in to ADP yourself (ADP sends a code), then Scrape questions and Fill on each step.",
  // After you sign in, each step of the application is read and filled by the generic reader.
  questions: "steps",
  // Scrape on the job page itself (After Grab, Auto-bid): the application isn't open yet.
  noFields: "The ADP application isn't open on this tab: click Apply on the job page and sign in to ADP yourself (your email or phone, then the code ADP sends), then Scrape questions on each step.",
  mainFrame: true,
  write: [],
  fill: null,
  applyHint: "Check this step, fill the rest by hand, then click Next on ADP and Scrape questions again; on the last step submit it there, then click Applied.",
};

/**
 * ADP MyJobs job page (runs in the page; self-contained). The page is an app that draws the job
 * after loading (#cx-job-details-page): its title section (title, "#<requisition>", location) and
 * its sections (cx-job-details-section, each an h3 heading and its text). Short sections ("Work
 * Location Type: Home Based", "Pay Range") go in the details; the rest is the description. The
 * company: the job's own Company section, else the career site's owner from its public settings
 * (/public/staffing/v1/career-site/<company>: clientName, a request the page itself makes).
 */
export async function readAdpMyJobsJob() {
  const clean = (s) => String(s ?? "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = (s) => clean(s).replace(/\s+/g, " ");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Text of an element with paragraphs and "• " list items (as the other readers). */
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
        if (n.nodeType !== 1 || n.matches("button, svg, script, style, template, h3") || hiddenEl(n)) continue;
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
    walk(root);
    return clean(out.join("").replace(/•\s*\n+\s*/g, "• "));
  };

  // The job is drawn a moment after the page loads.
  const ready = () => document.querySelector("#cx-job-details-page .title-section") && document.querySelector("#cx-job-details-page cx-job-details-section");
  for (let i = 0; i < 60 && !ready(); i++) await sleep(250);
  const root = document.querySelector("#cx-job-details-page");
  if (!root) {
    const err = /something went wrong/i.test(document.body?.innerText || "") ? "ADP's page says something went wrong: reload it, then Grab job again." : "No ADP job on this page (still loading?): wait for it, then Grab job again.";
    return { ok: false, error: err, url: location.href.split("#")[0] };
  }

  const ts = root.querySelector(".title-section");
  const leaves = [...(ts?.querySelectorAll("*") || [])].filter((e) => !e.children.length).map((e) => line(e.textContent)).filter(Boolean);
  const jobTitle = line(ts?.querySelector(".text-4xl, h1, h2")?.textContent) || leaves[0] || line(document.title);
  const requisition = (leaves.find((t) => /^#\S+$/.test(t)) || "").slice(1);
  const place = line(root.querySelector("#cx-detail-single-loc")?.textContent) || line(ts?.querySelector('[class*="location"]')?.innerText);

  const short = [];
  const long = [];
  for (const sec of root.querySelectorAll("cx-job-details-section")) {
    const head = line(sec.querySelector("h3")?.textContent).replace(/\s*:$/, "");
    const body = textOf(sec);
    if (!body) continue;
    if (head && body.length <= 120 && !body.includes("\n")) short.push([head, body]);
    else long.push(head ? `${head}\n\n${body}` : body);
  }

  // The job's own "Company" section names the employer (the career site may be its parent's:
  // carrierenterprise's site belongs to Watsco Inc.); else the career site's owner.
  const own = short.findIndex(([h]) => /^company( name)?$/i.test(h));
  let company = own >= 0 ? short.splice(own, 1)[0][1] : "";
  const site = location.pathname.split("/")[1] || "";
  if (!company) try {
    const res = site ? await fetch(`/public/staffing/v1/career-site/${encodeURIComponent(site)}`, { headers: { accept: "application/json" } }) : null;
    const cs = res?.ok ? await res.json() : null;
    company = line(cs?.clientName || cs?.name);
  } catch {
    /* the link's company is used */
  }

  const details = [["Company", company], ["Job location", place], ["Requisition", requisition], ...short]
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  const jobDesc = long.join("\n\n");
  return {
    ok: !!jobDesc,
    error: jobDesc ? "" : "This job has no description.",
    url: location.href.split("#")[0],
    jobTitle,
    company,
    jobDesc,
    details,
    extra: { source: "job page" },
  };
}
