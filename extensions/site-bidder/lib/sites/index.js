// The job sites Site Bidder knows. Every site has the same view and the same steps in the panel
// (Job → Resume → Apply → Email → Save, see lib/flow.js); a site only says how each step is done
// on its pages: how to read its job page, how to read its application's questions and how to
// fill them in. Grab job detects the tab's site and switches the panel to that site's job.
//
// A site is one entry of SITES:
//   id, name, home   its key, its name in the panel and its home page (its domain is the site's)
//   match(url)       true for the site's job pages (and its application form's pages)
//   jobKey(url)      (optional) the job's key, or "" when the URL is not one of its jobs: the
//                    job page, its form and its tabs share one key, so they count as the same job
//                    (Save logs it once). Other URLs are compared without query and fragment.
//   jobHint          shown when the tab is not one of its job pages
//   formHint         (optional) step 3's first line: where the application form is
//   applyHint        how to finish the application after Fill (it never submits)
//   formUrl(url)     (optional) for a job page that is a company's page for a job of another site
//                    (External Greenhouse: ?gh_jid=<id>): the job's own form there ("" when none).
//                    Grab job takes the tab there and reads the job (its address stays the page
//                    grabbed); the link scraper reads the job there.
//   formMatch(url)   (optional, with formUrl) true for those forms: Scrape questions and Fill work
//                    on them as on the site's own job pages (no offer to switch to that site).
//
//   Grab job
//   readJob          runs in the job page (chrome.scripting, MAIN world; must be self-contained).
//                    Returns { ok, error?, url, jobTitle, company, jobDesc, details, extra }
//                    (extra.source: where the job came from, shown in the status line).
//                    null: the generic reader (lib/other.js: your selection, else the page text).
//   grabNote(r)      (optional) a note on the grabbed job for the status line ("" for none)
//
//   Scrape questions — `questions` says how the application's questions are read:
//     "page"         readJob() also returns them: form: [{ id, label, kind, type, required,
//                    options, multiple }] and resumeUpload. The app answers them (Applicant
//                    profile, its questions, AI for the rest); the answers are kept in the panel.
//     "steps"        the generic reader (lib/page.js) reads the fields of one step of the form at
//                    a time, only inside `formRoot` ({ selectors, text }) when set; the app answers
//                    them and keeps the answers (Saved answers). With `mainFrame`, only the page
//                    itself is read: its iframes (e.g. a Cloudflare check) are not waited for.
//                    `mainFrame` also makes Submit (lib/flow.js) read only the page, for the button
//                    and for the site's answer after the click (any `questions` kind, e.g. Lever).
//     "none"         the site asks no questions: only its `write` text.
//   openForm(root, account)  (optional, MAIN world) opens the application when it isn't open yet,
//                    before the questions are read: { ok, error?, opened, openedText? }. An opener
//                    that does one action per call returns { ok, again: true, did } to be called
//                    again (also after the page it clicked on loads another), up to 12 times.
//   account          (optional) the site makes you sign up to apply (Workday): { password }.
//                    openForm then gets { email, password }: the email of this device's resume
//                    (else your Applicant profile's), to create the account or sign in with.
//                    It may return { ok: false, verifyEmail: true }: the site emailed a link to
//                    verify the new account; the panel waits for it (Mail Box), opens it, and
//                    calls openForm again.
//                    { contact: true } instead (ADP): no account, a sign-in with your name, email
//                    and phone; openForm gets { email, firstName, lastName, phone } (your Applicant
//                    profile). It may return { ok: false, verifyCode: true }: the site emailed a
//                    code; the panel waits for it (Mail Box), puts it into the page's code box,
//                    and calls openForm again (which clicks Verify).
//   sections(root, action, name)  (optional, "steps", MAIN world) a form shown one part at a
//                    time from a list (JobDiva's "Requirements to apply": each part opens its own
//                    small form with Back / Save). action "list" -> { ok, items: [{ name, done,
//                    locked, credential }] } ([] when the form is all on one screen), "open" <name>,
//                    "save", "back" -> { ok, error? }. Scrape reads every part, Fill fills and
//                    saves each one (lib/flow.js), so Submit finds the whole form done.
//   steps(root, action, want)  (optional, "steps", MAIN world) a form of several pages with a
//                    Save and Continue (Workday). "state" -> { ok, step, review, next, sections,
//                    errors }; "add" { work, education, languages } -> adds entries to sections
//                    that ask them one at a time (the resume's jobs, schools, languages), before
//                    Scrape; "next" -> clicks Save and Continue: { ok, step, review, empty? } |
//                    { ok: false, error } (empty: a step with nothing to fill and no Submit, e.g.
//                    ADP's Review Your Application: the panel clicks Next again); "submit" (on the last step) -> { ok, clicked } once the site confirms.
//                    With "Submit and mark applied" on, after a Fill with nothing required left
//                    empty the panel goes to the next step and scrapes and fills it, up to the last
//                    one; there Submit (flow.submit uses "submit") and Applied.
//   sentUrl          (optional, with steps) RegExp of the address Submit can leave the tab on once
//                    it was sent (Workday's …/jobTasks/completed/application): seen there, Submit
//                    counts as confirmed, and Applied closes that tab as the job's.
//   write            [{ id, label, rows, maxChars, instructions }]: text AI writes for the site
//                    (e.g. Work at a Startup's "Your message"); the instructions go to the model
//                    with the job and your resume / profile. [] for none.
//
//   Fill
//   fill             ("page", "none") runs in the job page (MAIN world) with (values, labels, form):
//                    values: the `write` text by id; form: { answers: [{ id, label, kind, multiple,
//                    value }], resume } (resume: the file for resumeUpload). Never submits.
//                    Returns { ok, error?, filled: [label], failed?, opened, openedText?, attached? }
//                    "steps" sites are filled by the generic filler (lib/other.js).
//
//   quickSave        (optional) you apply on the site with what it already has (Dice: the resume on
//                    your Dice profile): nothing to scrape or fill, and Generate resume doesn't run
//                    after Grab job. Save shows as soon as the job is grabbed and logs the bid with
//                    your default resume (the tailored one only when you generate it yourself).
//
//   trustedSubmit    (optional) Submit clicks the form's Submit button with a real (trusted) mouse
//                    click through the DevTools protocol, not a script click (Lever: its button
//                    runs hCaptcha, which challenges a script click with a puzzle that may never
//                    draw). Falls back to a script click when the debugger is refused.
//
//   noAutoRun        (optional) the After Grab boxes (Generate the resume, Scrape the questions)
//                    are disabled on this site and don't run after Grab job, even when ticked; the
//                    buttons still work when clicked.
//
//   outreach         (optional) Auto-bid reaches the company instead of applying on the site
//                    (LinkedIn): an email to the address in the job description (Generate resume,
//                    Generate email, Send with Mail Box), else the contact form of the company's
//                    website (its LinkedIn company page's Website, then its contact page: Generate
//                    resume, Scrape questions, Fill, Submit). Neither: the link is skipped.
//                    The job's details have "Company LinkedIn page: <url>" (lib/outreach.js).
//
//   quickApply(root, action)  (optional, with quickSave, MAIN world) applies on the site with what it
//                    already has, step by step: after Grab job, when "Submit and mark applied" is
//                    ticked, lib/flow.js's quickApply opens the application, clicks Next to its last
//                    step, clicks Submit and waits for the site's confirmation; then the bid is saved
//                    as Applied. action "state" -> { page: "job" | "login" | "wizard" | "success" |
//                    "other", step, next, submit, errors, applied, external, error? }; "apply",
//                    "next", "submit" -> { ok, clicked?, navigated?, error? }.
//
//   submitForm(root, mode)  (optional, MAIN world) the site's own Submit, for a form whose buttons the
//                    generic Submit can't reach (SmartRecruiters: inside web components' shadow DOM).
//                    mode "submit": clicks it and waits for the site's confirmation -> { ok, clicked,
//                    already?, error? }; "state" -> { ok } when the confirmation shows (read again
//                    when the click took the tab to another page).
//
//   answersReveal    (optional, "page") the site's form adds questions once some answers are given
//                    (Ashby: "Will you now, or in the future, require sponsorship…?" once the Location
//                    is in the U.S.). After answering, Scrape calls readJob again with { probe: { id:
//                    answer } }, and answers the questions it then returns that weren't there before.
//
//   learn(r)         (optional, runs in the panel) gets readJob's result (Grab job, Scrape questions):
//                    a site whose job page and form have different ids (SmartRecruiters: the posting
//                    id and the form's publication UUID) remembers that they are one job, for jobKey.
//
//   history          (optional, "page") the form takes the resume's jobs and schools as entries (Careers
//                    Page's Experience and Education): `fill` also gets form.history = { work: [{ title,
//                    company, location, from, to, current, description }], education: [{ school, degree,
//                    field, from, to }] } (from / to: { year, month }), from Job Finder's /api/fill/history.
//
// The bid is saved the same way for every site (the job, the text written, the answers filled,
// the email and the resume used): nothing to add for a new site.
// The last entry, "Other", is not a site: any other job page, with the generic reader and filler.
//
// Each site lives in its own file, lib/sites/<id>.js: its entry (the default export), its URL and
// job-key helpers, and the code that runs in its pages. SITES below lists them in match order.

import waas from "./waas.js";
import greenhouse from "./greenhouse.js";
import extgreenhouse from "./extgreenhouse.js";
import ashby from "./ashby.js";
import rippling from "./rippling.js";
import linkedin from "./linkedin.js";
import talentglade from "./talentglade.js";
import gem from "./gem.js";
import lever from "./lever.js";
import jobdiva from "./jobdiva.js";
import dice from "./dice.js";
import workable from "./workable.js";
import workday from "./workday.js";
import adp from "./adp.js";
import adpmyjobs from "./adpmyjobs.js";
import smartrecruiters from "./smartrecruiters.js";
import careerspage from "./careerspage.js";

export const SITES = [
  waas,
  greenhouse,
  extgreenhouse,
  ashby,
  rippling,
  linkedin,
  talentglade,
  gem,
  lever,
  jobdiva,
  dice,
  workable,
  workday,
  adp,
  adpmyjobs,
  smartrecruiters,
  careerspage,
  {
    // Any other job page (Resume Tailor's way), with the generic page reader and filler of
    // lib/other.js. It matches no URL itself: Grab job uses it when the tab is not on one of the
    // sites above.
    id: "other",
    name: "Other (Resume Tailor)",
    home: "",
    other: true,
    match: () => false,
    jobHint: "Any job page: select the job text first for a cleaner description (else the whole page is used).",
    formHint: "Open the application form on the tab (each page of it is a step).",
    readJob: null,
    questions: "steps",
    write: [],
    fill: null,
    applyHint: "Check this step, fill the rest by hand, then go to the next step and Scrape questions again.",
  },
];

export const OTHER_ID = "other";
export const siteById = (id) => SITES.find((s) => s.id === id) || SITES[0];
export const siteForUrl = (url) => SITES.find((s) => s.match(url)) || null;

/** The job's key: a site's job by its id (see jobKey), else the URL without scheme, www., query and fragment. */
export function jobKey(url) {
  for (const s of SITES) {
    const k = s.jobKey?.(url);
    if (k) return k;
  }
  const s = String(url || "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "").split(/[?#]/)[0].replace(/\/+$/, "");
  const id = s.match(/\/jobs\/(\d+)$/);
  return id ? `${s.split("/")[0]}/jobs/${id[1]}` : s;
}

/** Same job (on any of its pages: job page, application form, tabs). */
export const sameJobUrl = (a, b) => jobKey(a) === jobKey(b);
