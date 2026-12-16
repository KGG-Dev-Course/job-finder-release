// The sites the panel can scrape. To add one: add an entry here, its script in content/ (it
// registers itself with JLS.register) and its address in manifest.json host_permissions.
// pageScript, when there is one, runs in the page's own world (to catch what its code does).
// linkButton: the text of the button that opens a job's real page (clicked to read it; without one,
// its address is opened).
export const SITES = [
  {
    id: "jobright",
    name: "Jobright",
    startUrl: "https://jobright.ai/jobs/recommend",
    pageName: "Jobright recommended jobs page",
    script: "content/jobright.js",
    hosts: ["jobright.ai", "www.jobright.ai"],
    // /jobs/info/<id> is the detail of a job opened over the list
    pagePath: /^\/jobs\/(recommend|info\/)/,
    markAction: "Already Applied",
    // The button of the job's detail that opens its real page (its address has ?jr_id=<job id>).
    linkButton: "Original Job Post",
  },
  {
    id: "toptal",
    name: "Toptal",
    startUrl: "https://www.toptal.com/resume/portal/job-search",
    pageName: "Toptal job search page",
    script: "content/toptal.js",
    pageScript: "content/toptal-page.js",
    hosts: ["www.toptal.com", "toptal.com"],
    pagePath: /^\/resume\/portal\/job-search/,
    markAction: "hidden with thumbs down",
  },
];

const parse = (url) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

/** The site a tab address belongs to, or undefined. */
export const siteOf = (url) => {
  const u = parse(url);
  return u ? SITES.find((s) => s.hosts.includes(u.hostname)) : undefined;
};

/** True when the address is a page of the site that can be scraped. */
export const isListPage = (site, url) => {
  const u = parse(url);
  return !!u && site.hosts.includes(u.hostname) && site.pagePath.test(u.pathname);
};

/**
 * The address a scrape of the site starts at: the one Job Finder set for this device (kept in
 * storage "startUrls" by lib/jobfinder.js), when it is the site's job list, else its own startUrl.
 * `startUrls`: what is in storage, when it was read already.
 */
export const startUrlFrom = (site, startUrls) => {
  const u = startUrls?.[site.id];
  return typeof u === "string" && isListPage(site, u) ? u : site.startUrl;
};

export async function startUrlOf(site) {
  const { startUrls } = await chrome.storage.local.get("startUrls");
  return startUrlFrom(site, startUrls);
}

/** Two addresses of the same page (the part after # aside, and a trailing /). */
export const samePage = (a, b) => {
  const key = (url) => {
    const u = parse(url);
    return u ? `${u.host}${u.pathname.replace(/\/$/, "")}${u.search}` : String(url);
  };
  return key(a) === key(b);
};
