// Site Bidder's settings as Job Finder's Site Bidder control sees and changes them (Devices page).
// They are the side panel's own boxes, kept in chrome.storage.local, so the background worker
// reads and writes them even with the panel closed; an open panel follows the change
// (sidepanel.js, storage.onChanged).
//   auto    what runs by itself: the After Grab steps (their minimum match is Job Finder's Job
//           match conditions → Minimum match to bid), opening the next
//           project link after Applied, and Auto-bid's wait between links and most links per run
//   manual  how the buttons work: AI answers, attaching the resume (and its format), typing like
//           a person, the email's attachment, filling an emailed code when it arrives

// [key, type, default, min, max]; a number may be null (empty box: "any" / "all").
export const SETTINGS = {
  auto: [
    ["autoResume", "bool", false],
    ["autoScrape", "bool", false],
    ["autoFill", "bool", false],
    ["autoSubmit", "bool", false],
    ["autoNext", "bool", false],
    ["pilotWait", "num", null, 0, 600],
    ["pilotMax", "num", null, 1, 500],
  ],
  manual: [
    ["useAi", "bool", true],
    ["attachResume", "bool", true],
    ["resumeFormat", "format", "pdf"],
    ["humanInput", "bool", true],
    ["emailAttach", "bool", true],
    ["autoFillCode", "bool", true],
  ],
};
const ALL = [...SETTINGS.auto, ...SETTINGS.manual];
export const SETTING_KEYS = ALL.map(([k]) => k);

function valueOf([, type, def, min, max], v) {
  if (type === "bool") return typeof v === "boolean" ? v : def;
  if (type === "format") return v === "docx" ? "docx" : v === "pdf" ? "pdf" : def;
  if (v === null || v === "" || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
}

/** { auto: { key: value }, manual: { key: value } } as the side panel uses them. */
export async function readSettings() {
  const data = await chrome.storage.local.get([...SETTING_KEYS, "autoRun"]);
  // The old single "Generate the resume and scrape the questions" box counts for both.
  for (const k of ["autoResume", "autoScrape"]) if (typeof data[k] !== "boolean" && typeof data.autoRun === "boolean") data[k] = data.autoRun;
  const group = (list) => Object.fromEntries(list.map((s) => [s[0], valueOf(s, data[s[0]])]));
  return { auto: group(SETTINGS.auto), manual: group(SETTINGS.manual) };
}

/** Save the settings given (a flat { key: value }; unknown keys are ignored). Returns what was saved. */
export async function writeSettings(values) {
  const set = {};
  for (const s of ALL) if (values && Object.hasOwn(values, s[0])) set[s[0]] = valueOf(s, values[s[0]]);
  if (Object.keys(set).length) await chrome.storage.local.set(set);
  return set;
}
