// "Other" job site: any job page that isn't one of the known sites (Resume Tailor's way). The
// panel (sidepanel.js) shows it with the same steps and UI as every site; only these differ:
//   - Grab job reads the tab's selection or text (no site reader) and the app keeps it as its job.
//   - Scrape questions reads every form field of the tab (all frames, with options); the app
//     answers them from your profile and saved answers first, AI only for the rest.
//   - Fill fills one step (page) of the form at a time with those answers: the app plans what
//     goes into which field, and fields that show up after others are answered are filled too.
// The page work is lib/page.js (readPageForJob), run in the tab.
import { api, fillResumeFile } from "./api.js";
import { readPageForJob } from "./page.js";
import { installHuman } from "./human.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run readPageForJob(mode, data) in every frame (or `frameIds`). Main frame first. */
async function inPage(tabId, mode, data = {}, frameIds = null) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  // Fill clicks and types like a person (lib/human.js), in the same world as readPageForJob.
  if (mode === "fill") await installHuman(tabId, frameIds);
  const frames = await chrome.scripting.executeScript({ target, func: readPageForJob, args: [mode, data] });
  return frames.sort((a, b) => (a.frameId === 0 ? -1 : b.frameId === 0 ? 1 : 0));
}

/**
 * The job of the tab: your selection, else the page text; the app keeps it as its current job.
 * Returns the site readers' shape: { ok, error, url, jobTitle, company, jobDesc, details, message, extra }.
 */
export async function readJob(tabId) {
  const [main] = await inPage(tabId, "read", {}, [0]);
  if (!main?.result) throw new Error("Cannot read this page.");
  const { url, selection, text } = main.result;
  const r = await api("/api/job/grab", { method: "POST", json: { url, selection, text } });
  const jobDesc = r.job?.jobDesc || "";
  return {
    ok: !r.error && !!jobDesc,
    error: r.error ? r.message : jobDesc ? "" : "The page has no readable text.",
    url: r.job?.jobUrl || url,
    jobTitle: "",
    company: "",
    jobDesc,
    details: "",
    message: r.message || "",
    extra: { source: selection ? "your selection" : "page text" },
  };
}

/**
 * Every form field of the tab (all frames), with options. `reset` reads the page from scratch.
 * `root` (see page.js): read only the fields inside that element, e.g. LinkedIn's Easy Apply dialog.
 * `mainFrame`: read only the page itself, without waiting for its iframes to load.
 */
export async function scanFields(tabId, reset, { root = null, mainFrame = false } = {}) {
  const frames = await inPage(tabId, "scan", { reset, withOptions: true, ...(root ? { root } : {}) }, mainFrame ? [0] : null).catch(() => []);
  return frames.flatMap((f) => (f.result || []).map((x) => ({ ...x, frameId: f.frameId })));
}

/** The panel's key for a field: unique across frames. */
const keyOf = (frameId, id) => `${frameId}:${id}`;

/**
 * Scrape questions: read every field of this step and have the app answer them. Returns
 * { fields (as read, for Fill), form, answers (the panel's shape), message, error, tokenLine }.
 */
export async function grabQuestions(tabId, ai, { root = null, mainFrame = false, noFields = "" } = {}) {
  let fields = await scanFields(tabId, true, { root, mainFrame });
  // A step that just opened (ADP's Questions after Next: its Yes / No components render a moment
  // later) may show no field yet: read again a few times before saying it has none.
  for (let i = 0; !fields.length && i < 3; i++) {
    await sleep(1500);
    fields = await scanFields(tabId, true, { root, mainFrame });
  }
  if (!fields.length) throw new Error(noFields || "No form fields on this page. Open the application form first, then Scrape questions.");
  return answerFields(fields, ai);
}

/**
 * Have the app answer fields already read with scanFields (e.g. every part of a form that shows
 * one part at a time). Returns grabQuestions' shape.
 */
export async function answerFields(fields, ai) {
  const r = await api("/api/form/grab", { method: "POST", json: { fields, ai } });
  const form = [];
  const answers = {};
  for (const x of r.items || []) {
    const id = keyOf(x.frameId, x.id);
    const choice = x.options?.length;
    form.push({
      id,
      label: x.question,
      kind: choice && !x.multiple ? "select" : choice ? "multi" : /textarea/i.test(x.type || "") ? "textarea" : "text",
      type: x.type || "",
      required: !!x.required,
      options: x.options || [],
      multiple: !!x.multiple,
    });
    if (x.answer) answers[id] = { value: x.answer, source: x.source };
  }
  return { fields, form, answers, message: r.message || "", error: !!r.error, tokenLine: r.ai?.tokenLine || "" };
}

/** An answer changed in the panel: saved in the app, so Fill (and later steps) use it. */
export const saveAnswer = (question, answer) => api("/api/answers/set", { method: "POST", json: { question, answer } });

/**
 * Fill this step with the answers grabbed (the form is not read again): the app plans the
 * fields, the page applies the plan. Then fields that show up only once others are answered
 * (e.g. race after "Hispanic/Latino? No") are read and filled too.
 * Returns { rep, fields } (fields: the grabbed ones plus those found while filling).
 */
export async function fillStep(tabId, grabbed, ai, { root = null, mainFrame = false, aiFirst = false } = {}) {
  const rep = { filled: [], attached: "", failed: [], emptyRequired: [], noValue: [], unanswered: [], aiCount: 0, aiError: "", tokenLine: "", trace: [] };
  const answered = [];
  let resumeDone = false;
  let fields = [...grabbed];
  // For Job Finder → Logs: each field's plan (the value and where it came from) and what the page did.
  const cut = (v) => (typeof v === "string" && v.length > 300 ? `${v.slice(0, 300)}…` : v);
  const traced = (a, result, reason = "") => {
    const { frameId, label, kind, value, ...more } = a;
    rep.trace.push({ label, kind, result, ...(reason ? { reason } : {}), value: cut(Array.isArray(value) ? value.join(" | ") : value), ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, cut(v)])) });
  };

  /** Plan these fields and apply the plan on the page. */
  const fillFields = async (list, withAi) => {
    const plan = await api("/api/fill/plan", { method: "POST", json: { fields: list, answered, resumeDone, ai: withAi } });
    rep.failed.push(...plan.failed.map((x) => `${x.label} (${x.reason})`));
    rep.noValue.push(...plan.noValue);
    for (const x of plan.failed) rep.trace.push({ label: x.label, result: "not planned", reason: x.reason });
    for (const x of plan.noValue) rep.trace.push({ label: String(x), result: "no answer in the profile" });
    for (const x of plan.unanswered || []) rep.trace.push({ label: String(x?.label ?? x), result: "unanswered" });
    rep.unanswered.push(...(plan.unanswered || []));
    rep.aiCount += plan.ai?.count || 0;
    if (plan.ai?.error) rep.aiError = plan.ai.error;
    if (plan.ai?.tokenLine) rep.tokenLine = plan.ai.tokenLine;
    // The resume is built and sent only when the form has an upload for it, and only to that frame.
    let resume = null;
    if (plan.resume && !resumeDone) {
      const file = await fillResumeFile().catch((e) => (rep.failed.push(`Resume upload (${e.message})`), null));
      if (file) resume = { ...plan.resume, file };
    }
    const byFrame = new Map();
    const slot = (fid) => byFrame.get(fid) || byFrame.set(fid, { actions: [], consent: [], resume: null, ...(root ? { root } : {}) }).get(fid);
    for (const a of plan.actions) slot(a.frameId).actions.push(a);
    for (const c of plan.consent) slot(c.frameId).consent.push(c);
    if (resume) slot(resume.frameId).resume = resume;

    for (const [frameId, work] of byFrame) {
      const [res] = await inPage(tabId, "fill", work, [frameId]).catch((e) => [{ result: { done: [], failed: work.actions.map((a) => ({ id: a.id, reason: e.message })), consentDone: [], attached: null } }]);
      const r = res?.result;
      if (!r) continue;
      const byId = new Map(work.actions.map((a) => [a.id, a]));
      for (const id of r.done) {
        const a = byId.get(id);
        rep.filled.push(a.label);
        if (a.question) answered.push(a.question);
        if (a) traced(a, "filled");
      }
      for (const x of r.failed) {
        rep.failed.push(`${byId.get(x.id)?.label || "Field"} (${x.reason})`);
        traced(byId.get(x.id) || { label: "Field", id: x.id }, "failed", x.reason);
      }
      // Planned but neither done nor failed (the page lost the field).
      for (const a of work.actions) if (!r.done.includes(a.id) && !r.failed.some((x) => x.id === a.id)) traced(a, "no result from the page");
      for (const id of r.consentDone) rep.filled.push(work.consent.find((c) => c.id === id)?.label || "Agreed");
      if (r.attached) {
        rep.attached = r.attached;
        resumeDone = true;
      }
    }
  };

  // The grabbed fields: AI already answered them at Scrape time (answers saved), so no AI here.
  // `aiFirst`: they weren't (e.g. a dropdown whose options showed up only now).
  await fillFields(fields, aiFirst && ai);
  // Not when the page changed since Scrape: that needs a new Scrape (the report says so).
  const stale = rep.failed.some((x) => x.includes("grab again"));
  for (let round = 0; round < 3 && !stale; round++) {
    await sleep(500);
    // Fields that showed up since. A field the page drew again (Workday re-renders its boxes once
    // one is answered) asks a question already filled: left alone when it has an answer, so it is
    // not filled twice (a search list would get a second item).
    // (Its numbered entry counts: Work Experience 2's Job Title is another question than 1's.)
    const askedKey = (f) => `${f.kind}|${f.group || ""}|${String(f.text || "").trim().toLowerCase()}`;
    const asked = new Set(fields.map(askedKey));
    const fresh = (await scanFields(tabId, false, { root, mainFrame })).filter((f) => f.empty || !asked.has(askedKey(f)));
    if (!fresh.length) break;
    fields = [...fields, ...fresh];
    await fillFields(fresh, ai);
  }
  // A field the page drew again as another kind (ADP's State: a text box, then a list) failed in
  // its old form: not a failure once its new form was filled under the same label.
  const REDRAWN = " (the page drew this field again as another kind of field)";
  const filledNow = new Set(rep.filled.map((l) => String(l).trim().toLowerCase()));
  rep.failed = rep.failed.filter((x) => !(x.endsWith(REDRAWN) && filledNow.has(x.slice(0, -REDRAWN.length).trim().toLowerCase())));
  rep.emptyRequired = await emptyRequired(tabId, mainFrame);
  return { rep, fields };
}

/** Labels of the required fields still empty on the page (the main frame only when `mainFrame`). */
export async function emptyRequired(tabId, mainFrame = false) {
  const checks = await inPage(tabId, "check", {}, mainFrame ? [0] : null).catch(() => []);
  return checks.flatMap((f) => f.result || []);
}
