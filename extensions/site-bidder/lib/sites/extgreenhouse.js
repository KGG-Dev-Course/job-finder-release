// External Greenhouse: a company's own careers page for a Greenhouse job (…?gh_jid=<job id>, e.g.
// https://www.samsara.com/company/careers/roles/8387609?gh_jid=8387609). The page shows Greenhouse's
// form inside an iframe of another site, so the job is read and applied for on Greenhouse's own
// form: https://boards.greenhouse.io/embed/job_app?token=<job id> (Greenhouse sends it on to the
// company's board, job-boards.greenhouse.io/embed/job_app?for=<company>&token=<job id>). There it
// is Greenhouse's page: Greenhouse's reader and filler (lib/sites/greenhouse.js) do the rest.
// Its entry of SITES (see lib/sites/index.js for what each field means).

import greenhouse, { readGreenhouseJob, fillGreenhouseApply } from "./greenhouse.js";

/** The Greenhouse job id of a company's page for it (?gh_jid=<id>, not on greenhouse.io), else "". */
export function ghJid(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    return "";
  }
  if (!/^https?:$/.test(u.protocol) || /(^|\.)greenhouse\.io$/i.test(u.hostname)) return "";
  const id = u.searchParams.get("gh_jid") || "";
  return /^\d{5,}$/.test(id) ? id : "";
}

/** Greenhouse's own application form of a company page's job ("" when it is not one). */
export const ghFormUrl = (url) => {
  const id = ghJid(url);
  return id ? `https://boards.greenhouse.io/embed/job_app?token=${id}` : "";
};

export default {
  ...greenhouse,
  id: "extgreenhouse",
  name: "External Greenhouse",
  // Any company's site: no home of its own.
  home: "",
  match: (url) => !!ghJid(url),
  // The same key as the job on Greenhouse (its job page and form): one job, wherever it was opened.
  jobKey: (url) => (ghJid(url) ? `greenhouse/jobs/${ghJid(url)}` : ""),
  formUrl: ghFormUrl,
  formMatch: greenhouse.match,
  jobHint:
    "Open a company's careers page for a Greenhouse job: its address has ?gh_jid=<job id>, e.g. https://www.samsara.com/company/careers/roles/8387609?gh_jid=8387609.",
  formHint: "Grab job opens the job's Greenhouse application form on the tab: the questions are read from its data there.",
  readJob: readGreenhouseJob,
  openForm: openGreenhouseForm,
  fill: fillGreenhouseApply,
};

/**
 * Scrape questions on the company's page (runs in the page): go to the job's Greenhouse form (its
 * questions are read there). Already on Greenhouse: nothing to open.
 */
function openGreenhouseForm() {
  if (/(^|\.)greenhouse\.io$/i.test(location.hostname)) return { ok: true, opened: false };
  const id = new URLSearchParams(location.search).get("gh_jid") || "";
  if (!/^\d{5,}$/.test(id)) return { ok: false, error: "No Greenhouse job id (gh_jid) in this page's address." };
  location.href = `https://boards.greenhouse.io/embed/job_app?token=${id}`;
  return { ok: true, navigated: true, opened: true, openedText: "opened the job's Greenhouse application form" };
}
