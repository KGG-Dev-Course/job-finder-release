// The panel's settings, as they are used. Saved in chrome.storage.local: "settings" ({ max }).
// The minimum match score a job needs to be kept is Job Finder's (Job match conditions → Minimum
// match to bid), sent back with each job's score.

/** How many jobs to add to Job Finder before the scrape ends (0: no limit). */
export const toMax = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : 0;
};
