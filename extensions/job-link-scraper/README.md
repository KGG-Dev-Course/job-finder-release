# Job Link Scraper — Chrome extension

A side panel that goes through job sites one job at a time, reads each job's **original post**, and
lets **Job Finder** ([`../desktop-app`](../desktop-app)) decide whether it goes into **Project links**
(to bid on with Site Bidder). The match score is always worked out by Job Finder, with the same rules
as everywhere else in it, so there is one scoring logic to maintain.

Sites: **Jobright** (<https://jobright.ai/jobs/recommend>) and **Toptal**
(<https://www.toptal.com/resume/portal/job-search>).

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** → this folder (`link-scraper`).
3. Pin **Job Link Scraper**; its icon opens the side panel.

Job Finder must be running and connected (**App connection**), with a resume chosen for Job Link
Scraper on this device (Job Finder → Devices). **Start scraping** stays off until then, and a scrape
stops as soon as Job Finder can't be reached.

## How a job is handled

Each job is finished before the next one is taken:

1. **Open the job** on the site and save its original link (Jobright: **Original Job Post**, without
   the `jr_id` Jobright adds; Toptal: the address **Apply on Company Site** opens, else the link next
   to the company's name).
2. **Open the real job page** in front, as you would: on Jobright, **Original Job Post** is clicked
   in the job's detail and the tab it opens is used (if Chrome opens no tab, the same address is
   opened); on Toptal, the saved address is opened. It is read with Site Bidder's reader for that site
   (Greenhouse, Ashby, Lever, Rippling, Gem, Work at a Startup, TalentGlade, JobDiva, Dice, Workable (Jobs by Workable and apply.workable.com),
   Workday, ADP Workforce Now, ADP MyJobs, SmartRecruiters, Careers Page, LinkedIn), then closed, and the job site's tab is shown again.
   - **External Greenhouse** (a company's own careers page with `?gh_jid=<job id>`): the job's own
     Greenhouse form (`https://boards.greenhouse.io/embed/job_app?token=<job id>`) is opened and read
     instead of the company's page (which shows Greenhouse's form inside a frame).
   - **No content** (not found, closed, sign-in wall, no description, did not load): nothing is
     sent; the job is only marked.
   - **Another site** (no reader): not opened or sent; the link is kept under **Other job sites**
     for **Download CSV**.
3. **Send it to Job Finder as a draft** (`POST /api/links/draft`). If Job Finder already has the job
   (in Project links, or bid on), it says so and nothing more is done.
4. **Ask Job Finder for the score** (`POST /api/links/score`): its job match rules against this
   device's resume and Applicant profile.
5. **Decide**: the job is kept when its score is at least Job Finder's **Minimum match to bid**
   (Resumes → Job match conditions, sent back with the score; none set: every job is kept), else deleted. The decision is sent with `POST /api/links/decide`: a kept job
   becomes a **New** project link (with its score shown); a deleted one is gone.
   **One job per company**: when the list already has a New job of the same company (e.g. two Workday
   roles of R1 RCM), only the higher score stays. A higher scored job replaces the one there (which is
   deleted); one scored the same or lower is deleted instead (counted under **Low score**).
6. **Mark it** so it leaves the list (Jobright: **Already Applied** in its ⋯ menu, after its detail is
   closed; Toptal: thumbs-down **Hide**, done before its page is read). Every job is marked, including
   jobs without a link or without content.
7. **Next job** (scrolling, or Toptal's **Next** page).

The scrape ends when there are no more jobs, **Jobs to add to Job Finder** were added (0 = no limit),
**Stop** is pressed, or after 3 problems in a row. **Stop** ends everything at once: the job page
being read is closed and a draft not decided yet is deleted. Drafts are never shown in Job Finder;
one left behind anyway is deleted there after a day.

The panel counts: **Links** (found), **Added**, **Low score** (deleted), **No content**, **In Job
Finder** (already there or bid on), **Other sites**, **No link** and **Problems**.

## Connection lost, Resume, and control from Job Finder

- When the internet or Job Finder can't be reached, the scrape doesn't end: it waits where it is
  ("Connection lost") with **Resume** and **Stop**. Once you are connected again, press Resume: the
  same job is tried again and the scrape goes on with its counts. If its tab was closed or loaded
  again meanwhile, Resume starts it again in the job site's tab, keeping the counts and limit.
- Job Finder → **Devices** shows Job Link Scraper on every device: connected or not, each job site's
  scrape (state, counts, last problems), and controls: Start (with the
  jobs to add), Stop, Resume, Edit settings (a running scrape takes the new limit), Open the job
  site, and Clear the saved links of other job sites. The background worker keeps a long poll to
  Job Finder for this (`lib/jobfinder.js`), with Chrome open, even when the panel is closed.
- **Start address**: Job Finder sets the address each site's scrape starts at (a search with its
  filters): for every device on its Job sites page (Scrape sites), or for one device on its Devices
  page. It comes with every sync and is kept in
  storage (`startUrls`); without one, the site's own page (`startUrl` in `lib/sites.js`). A scrape
  started from Job Finder takes an open job list tab to that address first; **Open** and the
  panel's open button use it too. A scrape started in the panel uses the tab it is in.

## Schedule

Job Finder → **Devices** → the device → **Job Link Scraper** tab → **Set a schedule…** sets when this device scrapes by itself.
It is saved in Job Finder, comes with every sync (so it can be set while the device is offline),
is kept in storage (`schedule`), and is run by the background worker (`lib/scheduler.js`) in
Job Finder's timezone (the schedule's `tz`, whatever this computer's clock is on), with the panel
closed too. The panel's **Schedule** card shows it, what runs
now and the next window.

- **Windows**: every day or chosen weekdays, a start and an end time (an end before the start is
  the next day, e.g. 22:00–02:00). Windows may not overlap.
- **Work** of a window, done in order: a job site and its jobs to add (0 = no limit, until the end
  time). Jobs are kept by Job Finder's Minimum match to bid, as in runs started by hand.
- At the start time it checks that Job Finder is connected and ready (else it waits for it, until
  the end time) and that no scrape started by hand is running (else it waits for it to end). Then
  each job site's list is opened in a tab in front, at its start address, and scraped.
- A work that has added all its jobs, or found no more, makes room for the next one. When all the
  work is done, **or the end time is over even though not all the jobs were added** (the running
  scrape is stopped), the window ends: the job site tabs it used are **closed** (or their windows
  minimized, or left: option), and it doesn't run again that day.
- Options: bring the scrape's tab back to the front when it is hidden (Chrome pauses hidden tabs);
  resume by itself when the connection comes back. A scrape whose tab was closed or loaded again
  is resumed (3 times at most); one that fails gives way to the next work.
- **Stop** on a scheduled scrape (panel or Job Finder) skips the rest of that window; the next one
  runs as usual. Chrome must be open on the device; a window it missed is started late if more
  than 2 minutes of it are left.

## Good to know

- **Already Applied** adds the job to the *Applied* list of your Jobright account. Set *Jobs to add
  to Job Finder* to 1 to try a run.
- Keep the Jobright / Toptal tab visible: Chrome stops drawing hidden tabs (another tab in front, or
  a window fully covered or minimized), so the scrape pauses until it is visible again. For other
  work meanwhile, drag the tab to its own window and leave part of it showing. The panel can be closed.
  The real job pages open in front of it for a few seconds each, then it is shown again by itself.
- A job is saved in the extension as soon as its link is found, so a link is never lost, and its
  outcome is saved after it is handled: a job seen again (marking failed the first time) is only
  marked, not sent again.

## Files

```
manifest.json           Manifest V3
background.js           Each job: read its page, draft -> score -> keep / delete in Job Finder
sidepanel.*             The panel: start/stop, settings, progress, other sites' links (CSV)
lib/api.js              Client for Job Finder (same as site-extension, extension key "links")
lib/page.js             Opens a job's real page in front (button click or address) and reads it
lib/jobsites/           Copy of Site Bidder's sites and page readers (site-extension/lib/sites/)
lib/sites.js            The sites the panel scrapes (Jobright, Toptal)
lib/settings.js         Job limit, as it is used
lib/schedule.js         Job Finder's schedule for this device, and the time math of its windows
lib/scheduler.js        Runs the schedule: starts, watches, ends each window's work, hides its tabs
content/common.js       In the site's tab: run state, saving, waiting, pausing, stopping, handing jobs over
content/jobright.js     Jobright: list, detail, Already Applied
content/toptal.js       Toptal: list, pages, Apply on Company Site, Hide
content/toptal-page.js  Toptal, in the page's own world: catches the address Apply opens
styles.css, theme.js    Shared look (copies of site-extension's)
```

`lib/jobsites/`, `styles.css` and `theme.js` are copies of Site Bidder's (`../site-extension/lib/sites/`,
`styles.css`, `theme.js`): never edit them here. After changing those, run
`node scripts/sync-shared.mjs` from the repository root (`--check` only reports differences), and add a
new job site's address to `host_permissions`.

To add a site to scrape: an entry in `lib/sites.js`, its script in `content/`
(`JLS.register(id, run)`) and its address in `host_permissions` of `manifest.json`. A script that must
run in the page's own world (to catch what the page's code does) is the site's `pageScript`.

## Job Finder API used

| Request | Body | Answer |
| --- | --- | --- |
| `GET /api/health` | – | `{ device, resume }` (ready when a resume is chosen) |
| `POST /api/links/draft` | `{ source, item: { url, page, title, company, location, posted }, jobDesc }` | `{ result: "draft", id }`, or `bid` / `duplicate` / `invalid` (no draft) |
| `POST /api/links/score` | `{ id }` | `{ score, minScore, match }` or `{ score: null, minScore, error }` (minScore: Job Finder's Minimum match to bid, null: none) |
| `POST /api/links/decide` | `{ id, keep, source }` | `{ result: "added" \| "deleted" \| "gone" }` |
| `POST /api/scraper/sync` | `{ status, results, wait }` (long poll; `status.schedule`: what the schedule does) | `{ commands: [{ id, cmd, args }], urls: { [site]: start address }, schedule }` — start, stop, resume, settings, open, clearOther |
