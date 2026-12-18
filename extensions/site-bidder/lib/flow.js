// The steps every job site has in the panel, each done the site's own way (see lib/sites/).
// Every step returns the same shape for every site, so the panel has one code path:
//   readJob(s, tabId)          Grab job: the site's reader, or the generic one (Other).
//   openForm(s, tabId)         Opens the application when the site needs it (LinkedIn's Easy Apply).
//   scrape(s, tabId, opts)     Scrape questions: the site's questions and their answers.
//   answer(s, job, opts)       Answers the questions again ("page" sites: Answer with AI).
//   fill(s, tabId, opts)       Fill: puts the text and the answers into the site's form.
//   sentAnswers(job)           The questions and answers Fill put on the page (kept with the bid).
// The text AI writes (a site's `write` fields) and the email are written by the panel the same way
// for every site.
import { api, resumeFile, coverLetterFile, referencesFile, resumeFormat } from "./api.js";
import * as generic from "./other.js";
import { withHumanInput, installHuman, installRealMouse, setHumanInput, afterDebugBanner, noteDebuggerDetached } from "./human.js";

/** Run `func(...args)` in the tab's main frame, in the page's own world (its React data is there). */
async function inMain(tabId, func, args = []) {
  const [frame] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args });
  return frame?.result;
}

/** The fill label in the panel: a form of several steps is filled one step at a time. */
export const fillLabel = (s) => (s.questions === "steps" ? "Fill this step" : "Fill on page");

/** The answers live in the app (its Saved answers), not only in the panel. */
export const answersInApp = (s) => s.questions === "steps";

/** Has questions to scrape from the tab (else Scrape only writes the site's text). */
export const readsForm = (s) => s.questions === "page" || s.questions === "steps";

// ---------- Grab job ----------

/** { ok, error, url, jobTitle, company, jobDesc, details, extra } for every site. */
export async function readJob(s, tabId) {
  // A company's page for a job of another site (External Greenhouse: ?gh_jid=): the tab goes to the
  // job's own form first (`formUrl`), and the job is read there. Its address stays the page grabbed
  // (the link you opened): it has the same job key as the form.
  const from = s.formUrl ? (await chrome.tabs.get(tabId)).url : "";
  const to = from ? s.formUrl(from) : "";
  if (to) {
    await chrome.tabs.update(tabId, { url: to });
    await waitForPage(tabId, from, `The job's ${s.name} form didn't load (${to}). Open it on the tab, then Grab job again.`);
  }
  const r = s.readJob ? await inMain(tabId, s.readJob) : await generic.readJob(tabId);
  if (!r) throw new Error("Cannot read this page.");
  if (to) r.url = from;
  s.learn?.(r);
  return r;
}

// ---------- Scrape questions ----------

/**
 * { ok, error, opened, openedText }: opens the application form when the site has an opener. An
 * opener that leaves the page for the application (Dice's Apply: `navigated` in its result) is run
 * again once the tab has loaded the new page, to wait for the form there. An opener of one action
 * per call (Workday: Apply, Apply Manually, Create Account / Sign In: `again` in its result) is run
 * until it reports the form open. `account`: { email, password } for a site that makes you sign up
 * (its `account`), { email, firstName, lastName, phone } for one that signs you in with them (ADP);
 * `human`: Settings → "Bid like a human" (it types and clicks like a person).
 * May return { ok: false, verifyEmail: true }: the site emailed a link to verify the account; or
 * { ok: false, verifyCode: true }: it emailed a code to type in (ADP).
 */
export async function openForm(s, tabId, { account = null, human } = {}) {
  if (!s.openForm) return { ok: true, opened: false };
  if (s.account) {
    if (human !== undefined) setHumanInput(human !== false);
    return withHumanInput(tabId, () => openInRounds(s, tabId, account));
  }
  const from = (await chrome.tabs.get(tabId)).url;
  const r = await inMain(tabId, s.openForm, [s.formRoot || null]);
  if (!r?.ok || !("navigated" in r)) return r || { ok: false, error: "Cannot open the application on this tab." };
  // Wait for the new page: its address changed and it has loaded (a click that stays on the page:
  // a few seconds, then it is read where it is).
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  let moved = false;
  for (let t = 0; t < 25000; t += 250) {
    await sleep(250);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return { ok: false, error: "The tab was closed." };
    moved ||= tab.url !== from;
    if (moved && tab.status === "complete") break;
    if (!moved && !r.navigated && t >= 3000) break;
  }
  if (r.navigated && !moved) return { ok: false, opened: true, error: "Clicked Apply, but the application didn't open. Open it on the tab, then Scrape questions again." };
  // Opened on the same page (a dialog): read there, without clicking Apply again.
  if (!moved) return { ok: true, opened: true };
  const again = await inMain(tabId, s.openForm, [s.formRoot || null]).catch((e) => ({ ok: false, error: e.message }));
  return { ...(again || { ok: false, error: "Cannot open the application on this tab." }), opened: true };
}

/**
 * Run an opener of one action per call until the form is open (see openForm): after each action it
 * waits while the tab loads (a click that took it to another page), then calls it again, with the
 * page's human input (and the real mouse, when connected) installed each time. 16 rounds at most.
 */
/** "acme.wd5.myworkdayjobs.com" → "myworkdayjobs.com" ("" for no http(s) address). */
function baseDomain(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return "";
    return u.hostname.toLowerCase().split(".").slice(-2).join(".");
  } catch {
    return "";
  }
}

async function openInRounds(s, tabId, account) {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const did = [];
  let opened = false;
  const done = (r) => ({ ...r, opened: opened || !!r.opened, openedText: [...did, r.did].filter(Boolean).join(", ") });
  let blank = 0; // rounds in a row that came back with no answer and no page change
  let startDomain = null;
  for (let round = 0; round < 16; round++) {
    const before = await chrome.tabs.get(tabId).catch(() => null);
    if (!before) return done({ ok: false, error: "The tab was closed." });
    await installHuman(tabId, [0], "MAIN");
    await installRealMouse(tabId, [0], "MAIN");
    // The page unloaded before its answer came back (Chrome rejects the call, or answers with no
    // result): the click took it to another page (Workday's Apply / Apply Manually), so go on.
    const moved = async () => {
      const now = await chrome.tabs.get(tabId).catch(() => null);
      return !!now && (now.url !== before.url || now.status !== "complete");
    };
    // The account (email, password) only goes to the site the application started on (same
    // domain, e.g. *.myworkdayjobs.com): a redirect elsewhere (SSO, another site) gets none.
    const domain = baseDomain(before.url || before.pendingUrl);
    startDomain ??= domain;
    const mine = !!domain && domain === startDomain;
    let r = await inMain(tabId, s.openForm, [s.formRoot || null, mine ? account : null]).catch(async (e) => ((await moved()) ? { ok: true, again: true, did: "" } : { ok: false, error: e.message }));
    if (!r) {
      if (await moved()) r = { ok: true, again: true, did: "" };
      else if (blank++ < 1) r = { ok: true, again: true, did: "" }; // the page was busy: look once more
      else return done({ ok: false, error: `Cannot open ${s.name}'s application on this tab (the page didn't answer). Reload the job page, then Scrape questions again.` });
    } else blank = 0;
    if (!r.ok || !r.again) return done(r);
    opened ||= !!r.opened;
    if (r.did) did.push(r.did);
    // Let the tab settle: a new page loading (up to 25 s), else a moment for the app to render.
    await sleep(600);
    for (let t = 0; t < 25000; t += 250) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return done({ ok: false, error: "The tab was closed." });
      if (tab.status === "complete") break;
      await sleep(250);
    }
  }
  return done({ ok: false, error: `Could not open ${s.name}'s application (it kept asking for another step): open it on the tab, then Scrape questions again.` });
}

// ---------- Quick apply (a site's `quickApply`: Dice) ----------

/**
 * Apply with what the site already has (Dice: your Dice profile's resume), nothing scraped or
 * filled: opens the application from the job page (Apply Now), clicks Next on each step until the
 * last one, clicks Submit, then waits for the site's confirmation page. Stops (never guesses) when a
 * step doesn't go on (a question to answer, an error), when the site asks you to sign in, or when
 * nothing happens in time. `onProgress(text)`: what it is doing now.
 * Returns { ok, submitted, clicked: [button texts], error? } (ok only when the site confirmed it).
 */
export async function quickApply(s, tabId, { timeout = 90000, stepWait = 12000, onProgress = () => {} } = {}) {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const root = s.formRoot || null;
  const clicked = [];
  let submitted = false;
  const fail = (error) => ({ ok: false, submitted, clicked, error });
  const state = () => inMain(tabId, s.quickApply, [root, "state"]).catch(() => null); // null while the page changes
  const run = (action) => inMain(tabId, s.quickApply, [root, action]).catch((e) => ({ ok: false, error: e.message }));
  const tabGone = async () => !(await chrome.tabs.get(tabId).catch(() => null));

  const end = Date.now() + timeout;
  let appliedAt = 0; // when Apply Now was clicked
  // The step last clicked on, and when: a step that stays the same after Next didn't go on.
  let lastKey = "";
  let lastAt = 0;
  let retriedKey = ""; // the step clicked a second time (the first click may come before the page is ready)
  let loginAt = 0; // since when the tab is on the sign-in page
  let otherAt = 0; // since when it is on another page
  for (let first = true; Date.now() < end; first = false) {
    if (!first) await sleep(500);
    if (await tabGone()) return fail("The tab was closed.");
    const st = await state();
    if (!st) continue; // between pages
    // The job page: Apply Now once; then it is taking the tab to the application.
    if (st.page === "job") {
      if (appliedAt) {
        if (Date.now() - appliedAt > 20000) return fail(`Clicked ${clicked.at(-1)}, but ${s.name}'s application didn't open. Apply on the page, then click Applied yourself.`);
        continue;
      }
      if (st.applied) return fail(`You already applied to this job on ${s.name} (${st.applied}).`);
      if (st.external) return fail(`This job's Apply opens the company's site (${st.external}): apply there, then click Applied.`);
      if (!st.apply) continue; // still loading
      onProgress("Clicking Apply Now…");
      const a = await run("apply");
      if (!a?.ok) return fail(a?.error || "Cannot click Apply Now.");
      clicked.push(a.clicked);
      appliedAt = Date.now();
      continue;
    }
    if (st.page === "success") return { ok: true, submitted: true, clicked };
    // Apply goes through the sign-in page, which sends a signed-in visitor straight on: only staying
    // there means signed out.
    if (st.page === "login") {
      loginAt ||= Date.now();
      if (Date.now() - loginAt < 8000) continue;
      return fail(`${s.name} asks you to sign in: sign in on this tab, then Grab job again.`);
    }
    loginAt = 0;
    // Another page (a redirect on the way): only staying there means it left the application.
    if (st.page !== "wizard") {
      otherAt ||= Date.now();
      if (Date.now() - otherAt < 8000) continue;
      return fail(`The tab left ${s.name}'s application (${(await chrome.tabs.get(tabId)).url}).`);
    }
    otherAt = 0;

    const key = `${st.step}|${st.next}|${st.submit}`;
    if (lastKey && key === lastKey) {
      // Clicked on this step and still on it: give it time (Submit is sending), then report.
      if (Date.now() - lastAt < (submitted ? stepWait * 2.5 : stepWait)) continue;
      if (st.errors.length) return fail(`${s.name} stopped on ${st.step || "a step"}: ${st.errors.join("; ")}. Finish it on the page, then click Applied yourself.`);
      if (!submitted && retriedKey !== key) {
        retriedKey = key;
        lastKey = "";
        continue;
      }
      // Submit didn't take (Dice's Review: a React Aria button that a script click may not press):
      // once more with a real click, the mouse server's cursor or the DevTools protocol. The page
      // is still on the same step with Submit enabled, so nothing was sent.
      if (submitted && retriedKey !== key && st.submit && st.submit !== "disabled") {
        retriedKey = key;
        onProgress(`${st.step || "Last step"}: Submit didn't go through, clicking ${st.submit} again…`);
        await afterDebugBanner(tabId);
        const at = await run("locate-submit");
        const real = at?.point && ((await realCursorClick(tabId, at.point).catch(() => false)) || (await trustedClick(tabId, async () => (await run("locate-submit"))?.point).catch(() => false)));
        if (!real) await run("submit");
        lastAt = Date.now();
        continue;
      }
      return fail(`${s.name}'s application did not go on from ${st.step || "this step"}${submitted ? " after Submit" : ""}. Check it on the page, then click Applied yourself.`);
    }
    if (st.submit === "disabled" || st.next === "disabled" || (!st.submit && !st.next)) continue; // loading or busy
    const action = st.submit ? "submit" : "next";
    if (action === "submit" && submitted) continue; // sent: waiting for the confirmation
    onProgress(action === "submit" ? `${st.step || "Last step"}: clicking ${st.submit}…` : `${st.step || "Application"}: clicking ${st.next}…`);
    // As on every site: Submit only once Chrome's "debugging this browser" banner has gone.
    if (action === "submit") await afterDebugBanner(tabId);
    const c = await run(action);
    if (!c?.ok) return fail(c?.error || `Cannot click ${action === "submit" ? "Submit" : "Next"}.`);
    clicked.push(c.clicked);
    if (action === "submit") submitted = true;
    lastKey = key;
    lastAt = Date.now();
  }
  return fail(
    submitted
      ? `Clicked Submit, but ${s.name} didn't show its confirmation in time. Check the page; once it is sent, click Applied yourself.`
      : `${s.name}'s application didn't reach its Submit in time. Finish it on the page, then click Applied yourself.`
  );
}

/** No questions (the site only has its text): what scrape returns. */
const NO_QUESTIONS = { form: [], answers: {}, fields: [], resumeUpload: null, coverLetterUpload: null, referencesUpload: null, job: null, message: "", error: false, tokenLine: "" };

/**
 * Read the application's questions from the tab and answer them. `job`: the panel's job (its
 * answers of questions still on the form are kept; with `keepAll` every one, else only the typed).
 * Returns { form, answers, fields, resumeUpload, coverLetterUpload, referencesUpload, job, message, error, tokenLine }
 * (coverLetterUpload / referencesUpload: { required } when the form has a Cover letter /
 * professional references upload, else null):
 *   form     [{ id, label, kind, type, required, options, multiple }]
 *   answers  { [id]: { value, source } }
 *   fields   "steps": the fields as read (Fill needs them); [] otherwise
 *   job      "page": the job as the reader read it (for a job not grabbed yet)
 * Throws when the tab has no form.
 */
export async function scrape(s, tabId, { job, ai, keepAll = true }) {
  if (s.questions === "steps") {
    const opts = {
      root: s.formRoot || null,
      mainFrame: !!s.mainFrame,
      noFields: s.noFields || (s.formRoot ? "No fields on this step of the dialog (e.g. Review): check it, then Submit there, or click Next and Scrape again." : ""),
    };
    const parts = s.sections ? await sectionList(s, tabId) : [];
    // Workday's My Experience: an entry per job, school and language first (their Add buttons).
    const added = s.steps ? await addEntries(s, tabId) : "";
    const g = parts.length ? await scrapeSections(s, tabId, parts, ai, opts) : await generic.grabQuestions(tabId, ai, opts);
    return { ...NO_QUESTIONS, ...g, message: [added && `${added[0].toUpperCase()}${added.slice(1)}.`, g.message].filter(Boolean).join(" ") };
  }
  if (s.questions !== "page") return NO_QUESTIONS;

  const r = await inMain(tabId, s.readJob);
  if (r) s.learn?.(r);
  const form = Array.isArray(r?.form) ? r.form : [];
  if (!form.length) throw new Error(r?.ok === false && r.error ? r.error : "No application form on this tab. Open the job's application form, then Scrape questions again.");
  // Answers of questions still on the form are kept.
  const ids = new Set(form.map((q) => q.id));
  const kept = Object.fromEntries(Object.entries(job.answers || {}).filter(([id]) => ids.has(id)));
  let a = await answer(s, { ...job, form, answers: kept }, { ai, keepAll }).catch((e) => ({
    answers: kept,
    message: `Form answers failed: ${e.message}`,
    ai: { error: e.message },
  }));
  // Questions the form adds once some answers are given (Ashby's sponsorship Yes / No once the
  // Location is in the U.S.): read the form again with the answers, and answer the new ones.
  // Again with those answers too: a question added can add another (a follow-up to its Yes).
  for (let round = 0; s.answersReveal && !a.ai?.error && round < 3; round++) {
    const probe = Object.fromEntries(Object.entries(a.answers || {}).map(([id, v]) => [id, String(v?.value || "").trim()]).filter(([, v]) => v));
    const r2 = Object.keys(probe).length ? await inMain(tabId, s.readJob, [{ probe }]).catch(() => null) : null;
    const more = (Array.isArray(r2?.form) ? r2.form : []).filter((q) => !ids.has(q.id));
    if (!more.length) break;
    // In the order the form has them.
    const all = r2.form.filter((q) => ids.has(q.id) || more.includes(q));
    form.splice(0, form.length, ...all, ...form.filter((q) => !all.some((x) => x.id === q.id)));
    more.forEach((q) => ids.add(q.id));
    const a2 = await answer(s, { ...job, form, answers: a.answers }, { ai, keepAll: true }).catch((e) => ({ answers: a.answers, message: `Form answers failed: ${e.message}`, ai: { error: e.message } }));
    a = { ...a2, message: [a.message, a2.message].filter(Boolean).join(" ") };
  }
  return {
    ...NO_QUESTIONS,
    form,
    answers: a.answers,
    resumeUpload: r.resumeUpload || null,
    coverLetterUpload: r.coverLetterUpload || null,
    referencesUpload: r.referencesUpload || null,
    job: r.ok ? { jobDesc: r.jobDesc, jobUrl: r.url, jobTitle: r.jobTitle, company: r.company, details: r.details } : null,
    message: `Found ${form.length} field(s). ${a.message || ""}`.trim(),
    error: !!a.ai?.error,
    tokenLine: a.ai?.tokenLine || "",
  };
}

// ---------- Forms of several pages (a site's `steps`: Workday's Save and Continue) ----------

/**
 * The step's sections that take entries one at a time (Workday's My Experience: Work Experience,
 * Education, Languages) get one per job, school and language of the resume (Job Finder's
 * /api/fill/history), by clicking their Add buttons; entries already there are kept. Returns what
 * it did ("added 2 Work Experience, 1 Education") or "".
 */
async function addEntries(s, tabId) {
  const root = s.formRoot || null;
  const st = await inMain(tabId, s.steps, [root, "state"]).catch(() => null);
  if (!st?.ok || !Object.keys(st.sections || {}).length) return "";
  const h = await api("/api/fill/history").catch(() => null);
  const c = h?.counts || {};
  const want = { work: c["Work Experience"] || 0, education: c.Education || 0, languages: c.Languages || 0 };
  if (!Object.entries(want).some(([k, n]) => k in st.sections && n > st.sections[k])) return "";
  await installHuman(tabId, [0], "MAIN");
  const r = await inMain(tabId, s.steps, [root, "add", want]).catch(() => null);
  return r?.did || "";
}

/** The step shown: { ok, step, index, total, review, next, sections, errors } (ok false when none). */
export const stepState = (s, tabId) => inMain(tabId, s.steps, [s.formRoot || null, "state"]).catch((e) => ({ ok: false, error: e.message }));

/**
 * Save and Continue to the next step (never Submit): { ok, clicked, step, review } once the next
 * step shows, else { ok: false, error } (Workday's own errors when it stayed on the step).
 */
export async function nextStep(s, tabId, { human } = {}) {
  if (!s.steps) return { ok: false, error: `${s.name} has no next step to go to.` };
  if (human !== undefined) setHumanInput(human !== false);
  await installHuman(tabId, [0], "MAIN");
  return withHumanInput(tabId, () => inMain(tabId, s.steps, [s.formRoot || null, "next"])).catch((e) => ({ ok: false, error: e.message }));
}

// ---------- Forms shown one part at a time (a site's `sections`, e.g. JobDiva's Requirements list) ----------

/** The parts of the form ([] when it is all on one screen). Throws when the form isn't there. */
async function sectionList(s, tabId) {
  const r = await inMain(tabId, s.sections, [s.formRoot || null, "list"]);
  if (!r?.ok) throw new Error(r?.error || "Cannot read the application form on this tab.");
  return r.items || [];
}

/** Run a part's action ("open" <name>, "save", "back") on the page: { ok, error? }. */
const sectionDo = (s, tabId, action, name = "") =>
  inMain(tabId, s.sections, [s.formRoot || null, action, name]).catch((e) => ({ ok: false, error: e.message }));

/** Parts filled the generic way: not the locked ones (from your account) nor licenses / certifications (their images). */
const fillableParts = (parts) => parts.filter((p) => !p.locked && !p.credential);

const credentialNote = (parts) => {
  const c = parts.filter((p) => p.credential && !p.done && !p.locked).map((p) => p.name);
  return c.length ? `${c.join(", ")}: upload images of your credential${c.length > 1 ? "s" : ""} on the page (not filled here).` : "";
};

/**
 * Scrape a form shown one part at a time: opens each part, reads its fields, goes back to the
 * list, then has the app answer them all at once (the list screen's own fields too, e.g. an
 * agreement box). Returns grabQuestions' shape.
 */
async function scrapeSections(s, tabId, parts, ai, opts) {
  const fields = await generic.scanFields(tabId, true, opts);
  const read = [];
  /** Open a part; when the dialog has closed meanwhile, open the dialog again (once) and retry. */
  const openPart = async (p) => {
    let o = await sectionDo(s, tabId, "open", p.name);
    if (!o?.ok && s.openForm && !(await inMain(tabId, s.sections, [s.formRoot || null, "list"]).catch(() => null))?.ok) {
      const again = await inMain(tabId, s.openForm, [s.formRoot || null]).catch((e) => ({ ok: false, error: e.message }));
      if (again?.ok) o = await sectionDo(s, tabId, "open", p.name);
    }
    if (!o?.ok) throw new Error(`Reading “${p.name}”: ${o?.error || "it did not open"}`);
  };
  for (const p of fillableParts(parts)) {
    await openPart(p);
    // Not reset: ids go on from the parts read before, so every field of the form has its own.
    fields.push(...(await generic.scanFields(tabId, false, opts)));
    read.push(p.name);
    // Back to the list (without saving) before the next part.
    const b = await sectionDo(s, tabId, "back");
    if (!b?.ok) throw new Error(`After reading “${p.name}”: ${b?.error || "cannot go back to the form's list."}`);
  }
  const note = credentialNote(parts);
  if (!fields.length) throw new Error(note || opts.noFields || "No form fields in the application.");
  const g = await generic.answerFields(fields, ai);
  const lead = read.length ? `Read ${read.length} part(s) of the form: ${read.join(", ")}.` : "";
  return { ...g, message: [lead, g.message, note].filter(Boolean).join(" ") };
}

/**
 * Fill a form shown one part at a time: opens each part, fills it with the app's answers (read
 * again: the part's fields are new each time it opens), clicks its Save, then fills the list
 * screen's own fields (the agreement box). Never submits. Returns { rep, fields } as fillStep.
 */
async function fillSections(s, tabId, parts, ai, opts) {
  const rep = { filled: [], attached: "", failed: [], emptyRequired: [], noValue: [], unanswered: [], aiCount: 0, aiError: "", tokenLine: "", trace: [] };
  const fields = [];
  const add = (r) => {
    for (const k of ["filled", "failed", "emptyRequired", "noValue", "unanswered", "trace"]) rep[k].push(...(r[k] || []));
    rep.aiCount += r.aiCount || 0;
    rep.attached ||= r.attached || "";
    rep.aiError ||= r.aiError || "";
    if (r.tokenLine) rep.tokenLine = r.tokenLine;
  };
  for (const p of fillableParts(parts)) {
    const o = await sectionDo(s, tabId, "open", p.name);
    if (!o?.ok) {
      rep.failed.push(`${p.name} (${o?.error || "did not open"})`);
      rep.trace.push({ label: p.name, result: "section did not open", reason: o?.error || "" });
      continue;
    }
    const now = await generic.scanFields(tabId, true, opts);
    // Dropdowns with no options yet get theirs once another is answered (JobDiva's Specialties,
    // after the Profession): filled after the others, read again then.
    const later = now.filter((f) => f.kind === "combo" && !(f.options || []).length);
    const first = await generic.fillStep(tabId, now.filter((f) => !later.includes(f)), ai, opts);
    add(first.rep);
    fields.push(...first.fields);
    if (later.length) {
      const again = (await generic.scanFields(tabId, true, opts)).filter((f) => later.some((l) => l.text === f.text));
      if (again.length) {
        const second = await generic.fillStep(tabId, again, ai, { ...opts, aiFirst: true });
        add({ ...second.rep, emptyRequired: [] }); // the first round checked the part already
        fields.push(...second.fields);
      }
    }
    const sv = await sectionDo(s, tabId, "save");
    if (!sv?.ok) {
      rep.failed.push(`${p.name}: ${sv?.error || "not saved"}`);
      await sectionDo(s, tabId, "back");
    }
  }
  // The list screen's own fields (the agreement box), when it has any.
  const main = await generic.scanFields(tabId, true, opts);
  if (main.length) {
    const r = await generic.fillStep(tabId, main, ai, opts);
    add(r.rep);
    fields.push(...r.fields);
  }
  const note = credentialNote(parts);
  if (note) rep.failed.push(note);
  rep.emptyRequired = [...new Set(rep.emptyRequired)];
  return { rep, fields };
}

/** The job and its questions as the app wants them; answers typed in the panel are kept (with `keepAll`, every answer). */
function answersBody(s, j, keepAll) {
  const typed = {};
  const keep = {};
  for (const q of j.form || []) {
    const a = j.answers?.[q.id];
    const v = String(a?.value || "").trim();
    if (!v) continue;
    if (a.source === "typed") typed[q.id] = v;
    else if (keepAll) keep[q.id] = { value: v, source: a.source };
  }
  return {
    site: s.id,
    siteName: s.name,
    jobDesc: j.jobDesc,
    jobUrl: j.jobUrl,
    jobTitle: j.jobTitle,
    company: j.company,
    details: j.details,
    // The description is the text under the question ("United States of America, Canada" under
    // "Are you located in one of the following countries?").
    questions: (j.form || []).map(({ id, label, kind, type, required, options, multiple, description }) => ({ id, label, kind, type, required, options, multiple, description })),
    values: typed,
    keep,
  };
}

/**
 * Answer a "page" site's questions: the Applicant profile (and its questions), with `ai` AI for
 * the rest. Returns { answers (merged into j.answers), message, ai, missing }.
 */
export async function answer(s, j, { ai, keepAll = false }) {
  const r = await api(ai ? "/api/site/answers" : "/api/site/answers/profile", { method: "POST", json: answersBody(s, j, keepAll) });
  return { ...r, answers: mergeAnswers(j.answers, r.answers) };
}

/** The app's answers over `current`; an answer typed in the panel wins, and an empty one keeps the old. */
export function mergeAnswers(current, fromApp) {
  const next = { ...(current || {}) };
  for (const [id, a] of Object.entries(fromApp || {})) {
    if (next[id]?.source === "typed" && String(next[id].value || "").trim()) continue;
    if (a?.value) next[id] = a;
  }
  return next;
}

// ---------- Fill ----------

const answerOf = (j, id) => String(j.answers?.[id]?.value || "").trim();

/** Wait (up to 25 s) until the tab has left `from` and finished loading the new page. */
async function waitForPage(tabId, from, error = "The application form didn't load. Wait for it on the tab, then Fill again.") {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  for (let t = 0; t < 25000; t += 250) {
    await sleep(250);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error("The tab was closed.");
    if (tab.url !== from && tab.status === "complete") return;
  }
  throw new Error(error);
}

/**
 * Fill the site's form with the job's text and answers (never submits). `attach`: attach the
 * resume where the form has an upload for it. Returns the same report for every site:
 * { filled, attached, failed, emptyRequired, opened, unanswered, noValue, aiCount, aiError,
 *   tokenLine, tailored, fields } (fields: "steps" — the step's fields, with those found while filling).
 * Throws when the page has no form to fill.
 */
export function fill(s, tabId, opts) {
  // opts.human (Settings → "Bid like a human"), on unless false: like a person, each field is
  // clicked, then typed into key by key (or its option picked, or a day chosen in its calendar),
  // with the page acting focused while the panel has the focus. Off: values are set directly.
  setHumanInput(opts.human !== false);
  return withHumanInput(tabId, () => fillNow(s, tabId, opts));
}

/**
 * The cover letters written this session, by job URL and format: Fill again on the same job attaches
 * the same letter (no new AI call). The newest few only.
 */
const coverLetters = new Map();
async function coverLetterFor(s, j) {
  const key = `${j.jobUrl}\n${await resumeFormat()}`;
  if (!coverLetters.has(key)) {
    const job = { site: s.id, siteName: s.name, jobDesc: j.jobDesc, jobUrl: j.jobUrl, jobTitle: j.jobTitle, company: j.company, details: j.details };
    const p = coverLetterFile(job);
    coverLetters.set(key, p);
    p.catch(() => coverLetters.delete(key)); // a failure is tried again on the next Fill
    while (coverLetters.size > 5) coverLetters.delete(coverLetters.keys().next().value);
  }
  return coverLetters.get(key);
}

/**
 * An Education entry whose school isn't in the site's list (Workday's School or University: the
 * search found nothing, or nothing that matches) is removed (its Delete), so the step can go on
 * without it. `rep` (fillStep's) then leaves that entry out and says so in `removed`.
 */
async function dropUnknownSchools(s, tabId, rep, opts) {
  const SCHOOL = /^(Education \d+): School or University\*?\s*\((searching .* found nothing|no item matches .*)\)$/is;
  const bad = new Map();
  for (const x of rep.failed) {
    const m = String(x).match(SCHOOL);
    if (m) bad.set(m[1], m[2]);
  }
  if (!bad.size) return;
  await installHuman(tabId, [0], "MAIN");
  const r = await inMain(tabId, s.steps, [s.formRoot || null, "remove", [...bad.keys()]]).catch((e) => ({ ok: false, removed: [], failed: [e.message] }));
  const gone = new Set(r?.removed || []);
  if (!gone.size) return;
  const of = (label) => [...gone].some((g) => String(label || "").toLowerCase().startsWith(`${g.toLowerCase()}:`));
  rep.failed = rep.failed.filter((x) => !of(x));
  rep.filled = rep.filled.filter((x) => !of(x));
  rep.trace = rep.trace.filter((t) => !of(t.label));
  rep.removed = [...gone].map((g) => `${g} (its school is not in the list: ${bad.get(g)})`);
  for (const g of gone) rep.trace.push({ label: g, result: "removed", reason: `school not in the list: ${bad.get(g)}` });
  for (const x of r.failed || []) rep.failed.push(`Removing ${x}`);
  rep.emptyRequired = await generic.emptyRequired(tabId, opts.mainFrame);
}

async function fillNow(s, tabId, { job: j, ai, attach }) {
  const base = { filled: [], attached: "", failed: [], skipped: [], removed: [], emptyRequired: [], opened: "", unanswered: [], noValue: [], aiCount: 0, aiError: "", tokenLine: "", tailored: false, fields: null, trace: [] };
  if (s.questions === "steps") {
    const opts = { root: s.formRoot || null, mainFrame: !!s.mainFrame };
    const parts = s.sections ? await sectionList(s, tabId) : [];
    const { rep, fields } = parts.length ? await fillSections(s, tabId, parts, ai, opts) : await generic.fillStep(tabId, j.fields || [], ai, opts);
    if (s.steps && !parts.length) await dropUnknownSchools(s, tabId, rep, opts);
    return { ...base, ...rep, fields };
  }

  const failed = [];
  const answers = (j.form || []).map((q) => ({ id: q.id, label: q.label, kind: q.kind, multiple: !!q.multiple, required: !!q.required, value: answerOf(j, q.id) })).filter((a) => a.value);
  let resume = null;
  if (j.resumeUpload && attach) {
    resume = await resumeFile(j.jobUrl).catch((e) => (failed.push(`Resume/CV: ${e.message}`), null));
  }
  // A cover letter only when the form requires one (an optional upload is left empty): written by AI
  // for this job once, then the same file on every Fill of it.
  let coverLetter = null;
  if (j.coverLetterUpload?.required && attach) {
    coverLetter = await coverLetterFor(s, j).catch((e) => (failed.push(`Cover letter: ${e.message}`), null));
  }
  // A professional references file only when the form requires one (Workable): "available upon
  // request" with your contact details, made by the app (no references are made up).
  let references = null;
  if (j.referencesUpload?.required && attach) {
    references = await referencesFile().catch((e) => (failed.push(`References: ${e.message}`), null));
  }
  // A form that takes the resume's jobs and schools as entries (Careers Page's Experience and
  // Education): Job Finder's /api/fill/history (an older Job Finder has no `entries`: left empty).
  const history = s.history ? (await api("/api/fill/history").catch(() => null))?.entries || null : null;
  const labels = Object.fromEntries(s.write.map((f) => [f.id, f.label]));
  const from = (await chrome.tabs.get(tabId)).url;
  await installHuman(tabId, [0], "MAIN");
  let r = await inMain(tabId, s.fill, [j.values || {}, labels, { answers, resume, coverLetter, references, history }]).catch(async (e) => {
    // The page may unload before its result comes back: it left for the form.
    const now = await chrome.tabs.get(tabId).catch(() => null);
    if (now && now.url !== from) return { ok: true, navigated: now.url, opened: true, openedText: "opened the application form" };
    throw e;
  });
  // A filler that leaves the page for the form (Lever's job page -> /apply: `navigated` in its
  // result) is run again once the tab has loaded the new page.
  if (r?.ok && r.navigated) {
    const first = r;
    await waitForPage(tabId, from);
    await installHuman(tabId, [0], "MAIN");
    r = await inMain(tabId, s.fill, [j.values || {}, labels, { answers, resume, coverLetter, references, history }]).catch((e) => ({ ok: false, error: e.message }));
    if (r?.ok && !r.opened) r = { ...r, opened: first.opened, openedText: first.openedText };
  }
  if (!r?.ok) throw new Error([r?.error || "Could not fill the form on this page.", ...failed].join(" "));
  const tailored = !!resume?.tailored;
  // For Job Finder → Logs: the answers given to the site's filler, and what it reported for each.
  const said = (label, list) => (list || []).find((x) => String(x).toLowerCase().startsWith(String(label).toLowerCase())) || "";
  const trace = answers.map((a) => {
    const bad = said(a.label, r.failed);
    return { label: a.label, kind: a.kind, required: a.required, value: String(a.value).slice(0, 300), result: bad ? "failed" : said(a.label, r.filled) ? "filled" : said(a.label, r.skipped) ? "not on the page" : "no result", ...(bad ? { reason: bad } : {}) };
  });
  return {
    ...base,
    trace,
    filled: r.filled || [],
    attached: [r.attached && `${r.attached}${tailored ? " (tailored resume)" : ""}`, r.attachedCoverLetter && `${r.attachedCoverLetter} (cover letter)`, r.attachedReferences && `${r.attachedReferences} (references)`].filter(Boolean).join(" and "),
    failed: [...failed, ...(r.failed || [])],
    // Optional questions the page doesn't show: not a problem (Submit still runs).
    skipped: r.skipped || [],
    // Entries the filler took off the form (SmartRecruiters' half-read Experience entries).
    removed: r.removed || [],
    emptyRequired: (j.form || []).filter((q) => q.required && !answerOf(j, q.id)).map((q) => q.label),
    opened: r.opened ? r.openedText || "opened the Apply dialog" : "",
    tailored,
  };
}

/**
 * The questions and answers of this form (or step) as Fill put them on the page:
 * { label: { answer, source, kind, type, required, multiple, options? } }. source: where the answer came
 * from (profile, saved = your profile questions, ai, typed), shown with the bid in Job Finder.
 * The upload and the agreement boxes are left out (the bid has the resume already).
 */
export function sentAnswers(j) {
  const out = {};
  for (const q of j.form || []) {
    const a = j.answers?.[q.id];
    const v = String(a?.value || "").trim();
    if (!v || ["resume", "consent"].includes(a.source)) continue;
    out[q.label] = {
      answer: v,
      source: String(a.source || ""),
      kind: String(q.kind || ""),
      type: String(q.type || ""),
      required: !!q.required,
      multiple: !!q.multiple,
      ...(Array.isArray(q.options) && q.options.length ? { options: q.options.map((o) => String(o?.label ?? o)) } : {}),
    };
  }
  return out;
}

/** A bid's answers for Job Finder from j.sent (older drafts kept { label: answer } text). */
export const answersForBid = (sent) =>
  Object.entries(sent || {}).map(([question, a]) => (a && typeof a === "object" ? { question, ...a } : { question, answer: String(a ?? "") }));

// ---------- Submit ----------

/**
 * Submit: clicks the form's Submit button (After Grab's "Submit the application", after a Fill
 * with no problems), then waits for the page's answer. Inside `formRoot` when the site has one;
 * in the main frame only with `mainFrame`, else the frame (e.g. an embedded Greenhouse form) whose
 * button fits best. A step of a step-by-step form without a Submit button (Next, Review) is not
 * clicked. Returns { ok, error, clicked, result }: result "success" (a new confirmation such as
 * "Thank you for applying" or the form gone with no errors), "invalid" (new error messages),
 * "code" (the site asks for an emailed code), "blocked" (the site flagged it as spam / a bot), "cloudflare" (a Cloudflare check showed and was not
 * passed within `cloudflareWait`) or "unknown" (no answer in time). `onProgress(text)` is told when
 * a Cloudflare check shows up; its checkbox is boxed in red and logged by cloudflare-watch.js.
 */
export async function submit(s, tabId, { timeout = 30000, cloudflareWait = 180000, hcaptchaWait = 90000, onProgress, signName = "" } = {}) {
  // Fill has just let go of the debugger: Submit is clicked once Chrome's "Site Bidder started
  // debugging this browser" banner has gone and the page has stopped moving for it. Every site's
  // Submit goes through here (steps, submitForm and the generic click below), so all of them wait.
  await afterDebugBanner(tabId);
  // A form of several pages (Workday): its own Submit on the last step, confirmed by the site.
  if (s.steps) {
    if (onProgress) onProgress(`Clicking Submit on ${s.name}'s Review…`);
    await installHuman(tabId, [0], "MAIN");
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const from = (await chrome.tabs.get(tabId).catch(() => null))?.url;
    const sentAt = (url) => !!s.sentUrl?.test(url || "");
    // The page's Submit (it waits up to 40 s for the confirmation in the page). A full page load
    // after Submit (Workday's Candidate Home) can leave that call without an answer for good, so the
    // tab's address is watched beside it, with a time limit.
    let r = await withHumanInput(tabId, () => {
      let settled = false;
      // signName: your full name, for an e-signature box on the last step (ADP's "Please type your full name.").
      const clickRun = inMain(tabId, s.steps, [s.formRoot || null, "submit", null, { name: signName }])
        .catch((e) => ({ ok: false, gone: true, error: e.message }))
        .finally(() => (settled = true));
      const watch = (async () => {
        for (let t = 0; t < 50000 && !settled; t += 500) {
          await sleep(500);
          if (settled) return null;
          const tab = await chrome.tabs.get(tabId).catch(() => null);
          if (!tab) return { ok: false, clicked: "Submit", closed: true, error: "the tab was closed." };
          if (sentAt(tab.url)) return { ok: false, gone: true };
        }
        return settled ? null : { ok: false, gone: true };
      })();
      return Promise.race([clickRun, watch.then((w) => w || clickRun)]);
    }).catch((e) => ({ ok: false, gone: true, error: e.message }));
    if (r?.closed) return { ok: false, clicked: "Submit", error: r.error };
    // Submit took the tab to another page before the answer came back (Workday's Candidate Home):
    // read it there ("submit" with "check" only reads: "already" when that page shows it was sent).
    // A page that unloads can also make executeScript resolve with no result instead of throwing.
    if (!r) r = { ok: false, gone: true };
    if (!r.ok && sentAt((await chrome.tabs.get(tabId).catch(() => null))?.url)) r = { ok: false, gone: true };
    if (r?.gone) {
      for (let t = 0; t < 20000; t += 500) {
        await sleep(500);
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (!tab) return { ok: false, clicked: "Submit", error: "the tab was closed." };
        if (tab.status === "complete" && (tab.url !== from || t >= 3000)) break;
      }
      // The page's app renders: read it a few times (a slow Candidate Home shows its list late).
      let again = null;
      for (let i = 0; i < 6 && !(again?.ok && again.already); i++) {
        await sleep(i ? 2000 : 1500);
        again = await Promise.race([inMain(tabId, s.steps, [s.formRoot || null, "submit", "check"]).catch(() => null), sleep(8000).then(() => null)]);
      }
      const url = (await chrome.tabs.get(tabId).catch(() => null))?.url;
      r = (again?.ok && again.already) || sentAt(url)
        ? { ok: true, clicked: "Submit" }
        : { ok: false, clicked: "Submit", error: `${s.name} left the application after Submit but didn't show it was sent. Check the page; once it is sent, click Applied yourself.` };
    }
    if (r?.ok && r.already) return { ok: true, clicked: "Submit (it was sent already)", result: "confirmed" };
    return r?.ok ? { ok: true, clicked: r.clicked, result: "confirmed" } : { ok: false, clicked: r?.clicked || "", error: r?.error || "Could not submit." };
  }
  // The site's own Submit (SmartRecruiters: its button is in a web component's shadow DOM).
  if (s.submitForm) {
    if (onProgress) onProgress(`Clicking Submit on ${s.name}…`);
    await installHuman(tabId, [0], "MAIN");
    const from = (await chrome.tabs.get(tabId).catch(() => null))?.url;
    let r = await withHumanInput(tabId, () => inMain(tabId, s.submitForm, [s.formRoot || null, "submit"])).catch((e) => ({ ok: false, gone: true, error: e.message }));
    // The click took the tab to another page before the answer came back: read the confirmation there.
    if (!r) r = { ok: false, gone: true };
    if (r?.gone) {
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      for (let t = 0; t < 20000; t += 500) {
        await sleep(500);
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (!tab) return { ok: false, clicked: "Submit", error: "the tab was closed." };
        if (tab.status === "complete" && (tab.url !== from || t >= 3000)) break;
      }
      const st = await inMain(tabId, s.submitForm, [s.formRoot || null, "state"]).catch(() => null);
      r = st?.ok ? { ok: true, clicked: "Submit" } : { ok: false, clicked: "Submit", error: `${s.name} didn't show its confirmation. Check the page; once it is sent, click Applied yourself.` };
    }
    return r?.ok ? { ok: true, clicked: r.clicked || "Submit", result: "confirmed" } : { ok: false, clicked: r?.clicked || "", error: r?.error || "Could not submit." };
  }
  // s.mainFrame (Lever, TalentGlade, JobDiva): the form is in the page itself, so every read of
  // Submit (the button, then the page's answer) is of the page only. Their CAPTCHA / Cloudflare
  // frames may never finish loading; reading them held Submit at "Submitting…" (Lever's hCaptcha).
  const only = !!s.mainFrame;
  const target = only ? { tabId, frameIds: [0] } : { tabId, allFrames: true };
  const root = s.formRoot || null;
  const found = await readFrames({ target, func: submitInPage, args: [root, false] }).catch(() => []);
  const best = found
    .map((f) => ({ frameId: f.frameId, ...(f.result || {}) }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score || (a.frameId === 0 ? -1 : 1))[0];
  if (!best) return { ok: false, error: "No Submit button on this page (or it is disabled): check the form and submit it yourself." };
  // Nothing read (the page did not answer in time): counted as a page with nothing on it yet.
  const blank = { success: 0, code: 0, errors: 0, errorText: [], submit: 1, submitAny: 1, busy: 0, blocked: 0, notes: [], cloudflare: 0, hcaptcha: 0, invalid: 0, invalidText: [] };
  let before = (await pageState(tabId, root, only)) || blank;
  // An hCaptcha layer left from an earlier Submit (Lever) covers the whole page even with no puzzle
  // in it, so the click would not reach the button. Take it down first.
  if (before?.hcaptcha > 0) {
    await releaseHcaptcha(tabId, only);
    await new Promise((res) => setTimeout(res, 400));
    before = (await pageState(tabId, root, only)) || before;
  }
  const scriptClick = async () => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [best.frameId] }, func: submitInPage, args: [root, true] }).catch((e) => [{ result: { error: e.message } }]);
    return r?.result || {};
  };
  // A real (trusted) click on the button (s.trustedSubmit, main frame only): the real system cursor
  // through the Mouse server when it is connected (no debugger, so no banner), else the DevTools
  // protocol. Else, or when neither can, a script click.
  const locate = async () => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: submitInPage, args: [root, "locate"] }).catch(() => []);
    return r?.result || null;
  };
  const clickNow = async () => {
    if (!s.trustedSubmit || best.frameId !== 0) return scriptClick();
    const at = await locate();
    if (!at?.point) return scriptClick();
    if (await realCursorClick(tabId, at.point)) return { clicked: at.text };
    // The debugger brings the banner back (the page moves): the button is found again under it.
    if (await trustedClick(tabId, async () => (await locate())?.point)) return { clicked: at.text };
    return scriptClick();
  };
  const r = await clickNow();
  if (!r.clicked) return { ok: false, error: r.error || "Could not click the Submit button." };
  const clicked = r.clicked;
  const fromUrl = (await chrome.tabs.get(tabId).catch(() => null))?.url || "";

  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  let last = null;
  let end = timeout;
  let cfSeen = false;
  let hcSeen = false;
  // The site still busy with the form (Ashby: "We're updating your application (e.g. uploading
  // files), please try again when they're finished."): it ignored the click. Wait until it is done
  // (the message goes away), then click Submit again.
  let busySeen = false;
  let reclicks = 0;
  // `t`: real time since the click, so the waits keep their length when the page answers slowly.
  const started = Date.now();
  for (let t = 0; t < end; t = Date.now() - started) {
    await sleep(700);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return { ok: false, clicked, result: "unknown", error: "The tab was closed before the site answered." };
    if (tab.status !== "complete") continue;
    const now = await pageState(tabId, root, only);
    if (!now) continue;
    last = now;
    if (now.success > before.success) return { ok: true, clicked, result: "success" };
    // A Cloudflare check (Turnstile / "Verify you are human") showed after the click: cloudflare-watch.js
    // boxes it in red for you to tick by hand; the wait is longer meanwhile.
    if (now.cloudflare > 0) {
      if (!cfSeen) {
        cfSeen = true;
        end = Math.max(end, t + cloudflareWait);
        onProgress?.("Cloudflare check on the page: tick it yourself (boxed in red; a point in it is logged in the page's DevTools console). Waiting…");
      }
      continue;
    }
    // An hCaptcha puzzle (Lever): the form is posted only once it is solved. Solve it on the page;
    // the wait is longer meanwhile. hCaptcha's layer covers the whole page while it is up, even
    // when no puzzle draws in it: the page then takes no clicks. At the end of the wait it is
    // taken down (hcaptcha.reset), so the page works again.
    if (now.hcaptcha > 0) {
      if (!hcSeen) {
        hcSeen = true;
        end = Math.max(end, t + hcaptchaWait);
        onProgress?.(`hCaptcha check on the page: solve the puzzle yourself, the form is sent once it passes. If no puzzle shows, the page is released in ${Math.round(hcaptchaWait / 1000)} s. Waiting…`);
      }
      continue;
    }
    if (now.busy > 0) {
      if (!busySeen) {
        busySeen = true;
        end = Math.max(end, t + 90000);
        onProgress?.(`${s.name || "The site"} is still uploading (e.g. the resume): waiting for it to finish, then Submit again…`);
      }
      continue;
    }
    if (busySeen) {
      busySeen = false;
      if (reclicks >= 3) return { ok: false, clicked, result: "unknown", error: "the site kept saying it is still uploading (e.g. the resume). Wait for it, then submit yourself." };
      reclicks++;
      await sleep(1000);
      await afterDebugBanner(tabId); // the first click's debugger (trustedClick) may have brought it back
      before = (await pageState(tabId, root, only)) || before;
      const again = await clickNow();
      if (!again.clicked) return { ok: false, clicked, result: "unknown", error: `the site was still uploading, and then ${again.error || "the Submit button could not be clicked again"}.` };
      onProgress?.(`Upload finished: clicked “${again.clicked}” again. Waiting for ${s.name || "the site"}…`);
      end = Math.max(end, t + timeout);
      continue;
    }
    if (now.blocked > before.blocked) return { ok: false, clicked, result: "blocked", error: `the site refused the submission as automated: “${now.blockedText}”. Submit it yourself on the page.` };
    if (now.code > before.code) return { ok: false, clicked, result: "code", error: "The site asks for a code (sent by email): enter it, submit, then Save yourself." };
    // The browser refused to send the form (required fields): only its own tooltip shows.
    if (now.invalid > 0) return { ok: false, clicked, result: "invalid", error: `The browser did not send the form: ${now.invalidText.slice(0, 3).join("; ")}.` };
    // Validation shows quickly; give a slow site a moment before calling it failed.
    if (now.errors > before.errors && t >= 1400) return { ok: false, clicked, result: "invalid", error: `The form shows errors: ${now.errorText.slice(0, 3).join("; ") || "check the page"}.` };
    // The form went away (or the page moved on) with no errors: wait for a confirmation a bit, then accept.
    // A button merely disabled while the site works (Ashby's loading state) is not "gone".
    const gone = before.submit > 0 && now.submitAny === 0 && now.errors === 0;
    const moved = tab.url !== fromUrl && now.errors === 0 && now.submitAny === 0;
    if ((gone || moved) && t >= 4200) return { ok: true, clicked, result: "success" };
  }
  if (last?.hcaptcha) {
    await releaseHcaptcha(tabId, only);
    return { ok: false, clicked, result: "unknown", error: "the hCaptcha check was not passed in time (no puzzle, or not solved). It was closed so the page works again: click Submit application there yourself." };
  }
  if (last?.cloudflare) return { ok: false, clicked, result: "cloudflare", error: "the Cloudflare check on the page was not passed in time (boxed in red; a point in it is logged in the page's DevTools console)." };
  const notes = [...new Set(last?.notes || [])].filter((t) => !last.errorText.includes(t));
  const why = last?.errors
    ? `the form shows errors: ${last.errorText.slice(0, 3).join("; ")}`
    : [
        `no confirmation from the site after ${Math.round(end / 1000)} s`,
        last?.submit ? `its “${last.submitText}” button is still there` : "",
        notes.length ? `the page says: “${notes.slice(0, 2).join("”; “")}”` : "",
      ].filter(Boolean).join("; ");
  return { ok: false, clicked, result: "unknown", error: `Could not confirm the application was sent (${why}). Check the page.` };
}

/**
 * A click with the real system cursor at `point` ({ x, y }: CSS px in the main frame's viewport),
 * through the Mouse server (lib/mouse.js). False when it can't (not connected, or it missed).
 */
async function realCursorClick(tabId, { x, y }) {
  await installRealMouse(tabId, [0], "ISOLATED");
  const [r] = await chrome.scripting
    .executeScript({ target: { tabId, frameIds: [0] }, func: (px, py) => globalThis.__jfReal?.clickAt(px, py) ?? false, args: [x, y] })
    .catch(() => []);
  return r?.result === true;
}

/**
 * A real (trusted) mouse click through the DevTools protocol: move, press, release, at the point
 * `locate()` gives ({ x, y }: CSS px in the main frame's viewport). It is asked for once the
 * debugger is on and its banner has settled, so the point is where the button is under it. Uses
 * the debugger when it is attached already (Remote view) and leaves it so; else attaches for the
 * click only. Returns false when it can't. `modifiers`: the DevTools protocol's bits (2 Ctrl,
 * 4 Cmd), e.g. to open a link in a new tab (LinkedIn outreach, lib/outreach.js).
 */
export async function trustedClick(tabId, locate, { modifiers = 0 } = {}) {
  const t = { tabId };
  let ours = false;
  try {
    await chrome.debugger.attach(t, "1.3");
    ours = true;
  } catch (e) {
    if (!/already attached/i.test(e?.message || "")) return false;
  }
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  let x = 0;
  let y = 0;
  const mouse = (type, extra = {}) => chrome.debugger.sendCommand(t, "Input.dispatchMouseEvent", { type, x, y, modifiers, ...extra });
  try {
    // The banner opening pushes the page down: let it, then find the button.
    await sleep(500);
    const at = await locate();
    if (!at) return false;
    ({ x, y } = at);
    await mouse("mouseMoved");
    await sleep(60 + Math.random() * 80);
    await mouse("mousePressed", { button: "left", buttons: 1, clickCount: 1 });
    await sleep(50 + Math.random() * 60);
    await mouse("mouseReleased", { button: "left", buttons: 0, clickCount: 1 });
    return true;
  } catch {
    return false;
  } finally {
    if (ours) {
      await chrome.debugger.detach(t).catch(() => {});
      noteDebuggerDetached();
    }
  }
}

/**
 * Take hCaptcha's layer down (Lever): hcaptcha.reset() in every frame that has hCaptcha, then any
 * of its full-page frames still showing is hidden, so the page takes clicks again. hCaptcha
 * shows it again on the next Submit.
 */
async function releaseHcaptcha(tabId, mainOnly = false) {
  await readFrames({
    target: mainOnly ? { tabId, frameIds: [0] } : { tabId, allFrames: true },
    world: "MAIN",
    func: () => {
      try { window.hcaptcha?.reset?.(); } catch { /* no widget here */ }
      for (const f of document.querySelectorAll('iframe[src*="hcaptcha"]')) {
        const st = getComputedStyle(f);
        if (st.position === "fixed" && st.visibility !== "hidden" && f.getBoundingClientRect().width >= innerWidth * 0.5) f.style.visibility = "hidden";
      }
    },
  }).catch(() => {});
}

/**
 * executeScript for Submit's reads of the page. By default Chrome waits until every targeted frame
 * has finished loading; a frame that never does (a CAPTCHA or Cloudflare frame) then holds Submit
 * at "Submitting…" for good. So: injected at once (injectImmediately), and given up after `ms`.
 */
function readFrames(opts, ms = 10000) {
  let timer = 0;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("the page did not answer in time")), ms)));
  return Promise.race([chrome.scripting.executeScript({ injectImmediately: true, ...opts }), late]).finally(() => clearTimeout(timer));
}

/**
 * Sum over the tab's frames: { success, code, errors, errorText, submit } (counts of what each frame
 * shows). `mainOnly` (s.mainFrame): the page itself only.
 */
async function pageState(tabId, root, mainOnly = false) {
  const res = await readFrames({ target: mainOnly ? { tabId, frameIds: [0] } : { tabId, allFrames: true }, func: submitInPage, args: [root, "state"] }).catch(() => null);
  if (!res) return null;
  const out = { success: 0, code: 0, errors: 0, errorText: [], submit: 0, submitAny: 0, busy: 0, submitText: "", blocked: 0, blockedText: "", notes: [], cloudflare: 0, hcaptcha: 0, invalid: 0, invalidText: [] };
  for (const f of res) {
    const v = f.result;
    if (!v || typeof v.success !== "number") continue;
    out.cloudflare += v.cloudflare || 0;
    out.hcaptcha += v.hcaptcha || 0;
    out.invalid += v.invalid || 0;
    out.invalidText.push(...(v.invalidText || []));
    out.blocked += v.blocked || 0;
    out.busy += v.busy || 0;
    out.submitAny += v.submitAny ?? v.submit;
    out.blockedText ||= v.blockedText || "";
    out.submitText ||= v.submitText || "";
    out.notes.push(...(v.notes || []));
    out.success += v.success;
    out.code += v.code;
    out.errors += v.errors;
    out.errorText.push(...v.errorText);
    out.submit += v.submit;
  }
  return out;
}

/**
 * Runs in the page (self-contained: injected alone). mode false: the best Submit button
 * ({ score, text }); true: clicks it ({ clicked }); "state": what the page shows now, read by
 * Submit before and after the click ({ success, code, errors, errorText, submit }).
 */
async function submitInPage(root, mode) {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  // "locate": as a click, but the button's centre is returned for a real mouse click instead.
  const click = mode === true || mode === "locate";
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  let scope = document;
  if (root) {
    const re = root.text ? new RegExp(root.text, "i") : null;
    const roots = (root.selectors || []).flatMap((sel) => [...document.querySelectorAll(sel)]).filter(visible);
    scope = roots.find((el) => !re || re.test(el.innerText || "")) || roots[0] || null;
    // "state": a dialog closed after Submit is read too (no Submit button left).
    if (!scope && mode !== "state") return { score: 0, error: "The application dialog is not open." };
  }
  const textOf = (el) => String(el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  const score = (el) => {
    const t = textOf(el);
    // Gem's two submit buttons: "Apply and save" (keeps a Gem profile) and "Apply without saving".
    if (/^apply without saving$/i.test(t)) return 4 + (el.type === "submit" ? 1 : 0) + (el.closest("form") ? 1 : 0);
    if (/^apply and save$/i.test(t)) return 3;
    if (!t || t.length > 40 || /\b(cancel|back|previous|save|draft|search|subscribe|sign ?in|log ?in|newsletter)\b/i.test(t)) return 0;
    let n = 0;
    if (/^submit (my |your )?application$|^send (my )?application$|^submit & apply$/i.test(t)) n = 10;
    else if (/^submit$/i.test(t)) n = 8;
    else if (/\bsubmit\b/i.test(t)) n = 6;
    else if (/^(apply|apply now|complete application|finish application)$/i.test(t) && (el.type === "submit" || el.closest("form"))) n = 3;
    // A contact form's button (LinkedIn outreach: the company's Contact us page): "Send", "Send message"…
    else if (/^send( (us )?(a |an |your |the )?(message|inquiry|enquiry|request|form|email|note))?( now)?$/i.test(t) && (el.type === "submit" || el.closest("form"))) n = 5;
    else if (/^(contact us|get in touch|send inquiry|send enquiry|request (a )?(call|quote|demo|info(rmation)?))$/i.test(t) && (el.type === "submit" || el.closest("form"))) n = 3;
    // Any other wording ("Contact Sales", "Start the conversation", "Request a briefing"): the submit
    // button of the form that was filled in (a message written in its text box; with several forms
    // on the page, the one with the most filled fields). Never a step's Next, nor a button that
    // goes elsewhere (WhatsApp, a calendar, a download).
    else if (el.type === "submit" && el.form && !/\b(next|continue|review|proceed|reset|clear|whats ?app|telegram|call|calendar|schedule|book|meeting|download|sample|demo)\b/i.test(t)) {
      const filled = [...el.form.querySelectorAll("textarea, input, select")].filter((x) => visible(x) && !/^(hidden|submit|button|checkbox|radio|file)$/i.test(x.type) && String(x.value || "").trim());
      if (filled.some((x) => x.tagName === "TEXTAREA")) return 1 + Math.min(filled.length, 9) / 10;
    }
    if (!n) return 0;
    if (el.type === "submit") n += 1;
    if (el.closest("form")) n += 1;
    return n;
  };
  const all = [...(scope ? scope.querySelectorAll('button, input[type="submit"], [role="button"]') : [])]
    .filter(visible)
    .map((el) => ({ el, n: score(el) }))
    .filter((x) => x.n > 0);
  const els = all.filter(({ el }) => !el.disabled && el.getAttribute("aria-disabled") !== "true").sort((a, b) => b.n - a.n);
  const best = els[0];
  if (mode === "state") {
    // Browser dialogs answered by no-dialogs.js (Auto-bid) since the click: what they said counts as
    // the page's text ("Thank you, your message has been sent." in an alert).
    let dialogText = [];
    try {
      dialogText = JSON.parse(document.documentElement.dataset.jfDialogs || "[]").map((d) => String(d.message || "").replace(/\s+/g, " ").trim()).filter(Boolean);
    } catch { /* none */ }
    const text = [String(document.body?.innerText || ""), ...dialogText].join("\n");
    const count = (re) => (text.match(re) || []).length;
    const success =
      count(/thank(s| you) for (applying|your application|submitting|your interest)|application (has been |was )?(successfully )?(submitted|received|sent|complete)|(we('ve| have)|we) received your application|successfully (submitted|applied)|your application (was|has been|is) (successfully )?(submitted|sent|received|on its way)|you('ve| have) (successfully )?applied/gi) +
      // A contact form's confirmation (LinkedIn outreach): "Thank you for contacting us", "Your message has been sent".
      count(/thank(s| you)( so much)? for (contacting|reaching out|getting in touch|your (message|inquiry|enquiry|submission|request|note|email))|(your )?(message|inquiry|enquiry|submission|request|form|details|information) (has been |was |is |have been )?(successfully )?(sent|received|submitted)|(sent|submitted) successfully|message sent|we('ve| have) (received|got) your (message|inquiry|enquiry|request|submission|details|information)|we('|’)?ll (get back to you|be in touch)|we will (get back to you|be in touch)/gi) +
      // Ashby swaps the form for its confirmation box. Contact forms' own confirmation boxes, whatever
      // the site wrote in them: Fluent Forms, Contact Form 7, WPForms, Gravity Forms, HubSpot,
      // Elementor, Ninja Forms, Webflow, Formidable, Forminator, Jet Form Builder.
      [...document.querySelectorAll('.ashby-application-form-success-container, [class*="success-container" i], .ff-message-success, form.wpcf7-form.sent .wpcf7-response-output, .wpforms-confirmation-container, .wpforms-confirmation-container-full, .gform_confirmation_message, .submitted-message, .elementor-message-success, .nf-response-msg, .w-form-done, .frm_message, .forminator-response-message.forminator-success, .jet-form-builder-message--success')]
        .filter((el) => visible(el) && String(el.innerText || "").trim()).length;
    const code = count(/(security|verification|confirmation) code|enter the code|code (was |has been )?sent to/gi);
    // The site refused the submission as automated (Ashby: "flagged as possible spam").
    const blockedText = (text.match(/[^\n]*(flagged as (possible |potential )?spam|suspected (spam|bot)|unusual activity|recaptcha (verification )?failed|problem verifying this submission with captcha)[^\n]*/i) || [])[0]?.trim().slice(0, 200) || "";
    // The site ignored Submit because it is still saving the form (Ashby's toast while the resume uploads).
    const busy = count(/(updating|uploading|saving) your (application|form|forms)[^\n]{0,60}try again when (they('re| are)|it('s| is)) (finished|done)/gi);
    const errEls = [...document.querySelectorAll('[aria-invalid="true"], [role="alert"], .error, .errors, .field-error, .error-message, .invalid-feedback, .helper-text--error, [class*="error-message"], [class*="errorMessage"], [class*="field-error"], [data-test*="error"], .artdeco-inline-feedback--error, .ashby-application-form-field-entry-error, [class*="_error_"], .ashby-application-form-failure-container, .ashby-application-form-blocked-application-container')]
      .filter((el) => visible(el) && (el.getAttribute("aria-invalid") === "true" || String(el.innerText || "").trim()));
    const errorText = [...new Set(errEls.map((el) => String(el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean))];
    // Ashby's summary above its Submit button ("Your form needs corrections", "Missing entry for required field: …").
    for (const m of text.match(/^.*(your form needs corrections|missing entry for (a )?required field|please (fill|complete) (in |out )?(all |the )?required).*$/gim) || []) {
      const t = m.replace(/\s+/g, " ").trim().slice(0, 160);
      if (t && !errorText.includes(t)) errorText.push(t);
    }
    // What the page says near the form now (alerts, live regions), for the report when nothing else fits.
    const notes = [...new Set([...document.querySelectorAll('[role="alert"], [role="status"], [aria-live]:not([aria-live="off"])')]
      .filter(visible).map((el) => String(el.innerText || "").replace(/\s+/g, " ").trim()).filter((t) => t && t.length < 200)), ...dialogText.map((t) => t.slice(0, 200))].slice(0, 3);
    // An hCaptcha puzzle showing (Lever's Submit runs hCaptcha first and posts the form only once
    // it passes): its challenge frame is visible. The small "Widget containing checkbox" frame is
    // not it, but hCaptcha's newer layout shows the puzzle in a frame of that title made visible
    // over the whole page (position: fixed, full size; hidden while no puzzle shows).
    const hcaptcha = [...document.querySelectorAll('iframe[src*="hcaptcha"], .h-captcha iframe, iframe[title*="hcaptcha" i]')].filter((f) => {
      if (!visible(f)) return false;
      const title = f.title || "";
      if (/challenge/i.test(title) && !/widget containing checkbox/i.test(title)) return true;
      const r = f.getBoundingClientRect();
      return getComputedStyle(f).position === "fixed" && r.width >= innerWidth * 0.5 && r.height >= innerHeight * 0.5;
    }).length;
    // The browser refused the submit itself (a required field left empty: its own tooltip, nothing
    // in the page): what its "invalid" events reported since the click.
    const invalidText = JSON.parse(document.documentElement.dataset.jfInvalid || "[]");
    return { success, code, errors: Math.max(errEls.length, errorText.length), errorText, submit: best ? 1 : 0, submitAny: all.length ? 1 : 0, busy, submitText: best ? textOf(best.el) : "", blocked: blockedText ? 1 : 0, blockedText, notes, cloudflare: await cloudflareCheck(), hcaptcha, invalid: invalidText.length, invalidText };
  }
  if (!best) return { score: 0 };
  if (!click) return { score: best.n, text: textOf(best.el) };
  // Native form validation (Lever: its button runs hCaptcha, then clicks a hidden submit button)
  // shows only the browser's tooltip: note each field it refuses ("invalid" events), read by "state".
  delete document.documentElement.dataset.jfInvalid;
  delete document.documentElement.dataset.jfDialogs;
  if (!window.__jfInvalidWatch) {
    window.__jfInvalidWatch = true;
    document.addEventListener(
      "invalid",
      (e) => {
        const el = e.target;
        const box = el.closest?.(".application-question, li, fieldset, .field, [class*='question' i]");
        const label = String(el.labels?.[0]?.innerText || box?.querySelector(".application-label, label, legend")?.innerText || el.getAttribute?.("aria-label") || el.name || "a field")
          .replace(/[✱*]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
        const list = JSON.parse(document.documentElement.dataset.jfInvalid || "[]");
        const t = `${label}: ${el.validationMessage || "required"}`;
        if (!list.includes(t)) document.documentElement.dataset.jfInvalid = JSON.stringify([...list, t].slice(0, 8));
      },
      true
    );
  }
  best.el.scrollIntoView({ block: "center" });
  if (mode === "locate") {
    // Only a point where the click really lands on the button (nothing over it), else none.
    await sleep(150);
    const r = best.el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(x, y);
    const onIt = hit && (hit === best.el || best.el.contains(hit));
    return { text: textOf(best.el), point: onIt && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? { x, y } : null };
  }
  best.el.click();
  return { clicked: textOf(best.el) };

  /**
   * Cloudflare checks (Turnstile widget or the "Verify you are human" page) still waiting in this
   * frame: their count, so Submit waits while you tick them. The red box and the console log of
   * the checkbox are drawn by cloudflare-watch.js (every site). Closed shadow roots (where
   * Turnstile puts its iframe and checkbox) are read with chrome.dom.openOrClosedShadowRoot.
   */
  async function cloudflareCheck() {
    const shadowOf = (el) => {
      try { return chrome.dom?.openOrClosedShadowRoot?.(el) || el.shadowRoot || null; } catch { return el.shadowRoot || null; }
    };
    // querySelectorAll through every shadow root under `rootNode`.
    const deepAll = (sel, rootNode = document) => {
      const out = [...rootNode.querySelectorAll(sel)];
      for (const el of rootNode.querySelectorAll("*")) {
        const sr = shadowOf(el);
        if (sr) out.push(...deepAll(sel, sr));
      }
      return out;
    };
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

    // Inside Cloudflare's own iframe (challenges.cloudflare.com): an unticked checkbox showing.
    if (/(^|\.)challenges\.cloudflare\.com$/i.test(location.hostname)) {
      const box = deepAll('input[type="checkbox"], [role="checkbox"]').find(shown);
      return box && !box.checked && box.getAttribute("aria-checked") !== "true" ? 1 : 0;
    }

    // In the site's page: Turnstile widgets whose response is still empty.
    let pending = 0;
    const widgets = new Set([
      ...deepAll('.cf-turnstile, [data-sitekey][class*="turnstile" i], #turnstile-wrapper, [id^="cf-chl-widget"]'),
      ...deepAll('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]').map((i) => i.parentElement).filter(Boolean),
      ...deepAll('iframe[src*="challenges.cloudflare.com"]').map((f) => f.closest(".cf-turnstile") || f.parentElement || f),
    ]);
    for (const w of widgets) {
      const resp = w.querySelector?.('[name="cf-turnstile-response"]') || deepAll('[name="cf-turnstile-response"]', w)[0];
      if (resp && String(resp.value || "").trim()) continue; // passed already
      const frame = deepAll('iframe[src*="challenges.cloudflare.com"]', w).find(shown) || (w.tagName === "IFRAME" ? w : null);
      if (!frame && !shown(w)) continue; // not rendered (invisible / managed mode with nothing to tick)
      pending++;
    }

    // Full-page interstitial ("Just a moment…", "Verify you are human").
    if (!pending && window === window.top) {
      const title = String(document.title || "");
      const body = String(document.body?.innerText || "").slice(0, 4000);
      const stage = document.querySelector("#challenge-stage, #challenge-form, #cf-challenge-running, .cf-browser-verification, #challenge-body-text");
      if (stage || (/just a moment|attention required/i.test(title) && /cloudflare/i.test(body)) || /verify you are human by completing the action below/i.test(body)) pending++;
    }
    return pending;
  }
}
