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
  const textOf = (root) => {
    const out = [];
    const walk = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          out.push(n.nodeValue.replace(/\s+/g, " "));
          continue;
        }
        if (n.nodeType !== 1 || n.matches("button, svg, script, style, template, h3")) continue;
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
