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
  const htmlToText = (html) => {
    const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
    const out = [];
    const walk = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          out.push(n.nodeValue.replace(/\s+/g, " "));
          continue;
        }
        if (n.nodeType !== 1) continue;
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
    jobDesc = clean(selection || main?.innerText || "").slice(0, 30000);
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
