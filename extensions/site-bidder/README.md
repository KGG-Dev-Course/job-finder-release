# Site Bidder — Chrome extension

A side panel for applying on job sites that have their own application form. **Grab job from
tab** detects the current tab's job site and switches the panel to that site's fields (any page
that isn't on a known site is read as **Other**; on a known site's page that isn't a job, it asks
first). Each site keeps its own job and text, so switching sites loses nothing: on a tab of
another site's job, the panel offers to switch to it.

Sites so far:

- **Work at a Startup** (<https://www.workatastartup.com/>): writes **Your message** to the founders.
- **Greenhouse** (<https://job-boards.greenhouse.io/>): fills the whole **Apply for this job**
  form (no cover letter: it is left empty). Works on a job page
  (`https://job-boards.greenhouse.io/extend/jobs/6265688004`) and on the embedded application
  form (`https://job-boards.greenhouse.io/embed/job_app?for=extend&token=6265688004`); both
  count as the same job; the Job URL is the address of the tab you grabbed.
  - **Grab job** reads the job (title, company, description, location, pay) from the page's
    own data; **Scrape questions** reads the form's fields from it. They show up under **Form fields** in the *Greenhouse
    application* section and are answered like Resume Tailor's **Grab questions**: first from
    Job Finder (your Applicant profile: name, email, phone, LinkedIn, website, work
    authorization, sponsorship, state…; your profile questions; and the application answers
    when Resume Tailor's job is this same job), then AI answers the rest from the job, your
    resume and your profile (when your OpenAI key is set). Dropdown answers are always one of
    the form's options. Contact details and EEO answers are never guessed: set them in your
    profile. Answers already in the panel are kept, so scraping again doesn't ask AI again
    (unless the resume was generated again since).
  - **Voluntary Self-Identification** (Gender, Are you Hispanic/Latino?, Please identify your
    race, Veteran Status, Disability…) is read too and answered from your profile only. The page
    asks race in two steps: *Please identify your race* shows up only when Hispanic/Latino is
    **No**, so Fill on page picks Hispanic/Latino first and then the race (and skips the race
    when the answer is Yes). With no ethnicity in your profile, your race answers it ("Asian" →
    No); veteran status Yes / No picks the matching long option.
  - A company's own **demographic survey** (e.g. *Reddit U.S. Equal Employment Information*:
    gender identity, transgender experience, sexual orientation, disability, veteran, "select up
    to 2 ethnicities") is read too when the job has one, and answered from your profile only
    (set *Person of transgender experience?* and *Sexual orientation* there). Multi-select
    questions take several answers; the ethnicities list is answered with your race, plus
    Hispanic or Latino(x) when that is your ethnicity, never more than the question allows.
  - The Phone's **Country** dropdown shows as *Country (dial code)*. It is answered from your
    phone number's dial code (`+1 …`, or a 10-digit number → United States +1; your profile's
    country picks among countries sharing a code, e.g. Canada). Fill on page also sets it from
    the phone number when it is still empty.
  - **Candidate Location** (`location` in the job's data) is the page's city search box
    (`#candidate-location`): Fill types your location (then just the city) and picks the closest
    suggestion. A field the data names differently from the page is also found by its label.
  - An **optional** question that the data lists but the page doesn't show is left out (*Not on the
    page* in the Fill report). It is not a problem, so *Submit and mark applied* still submits. A
    required one that can't be found is a problem, except *Candidate Location* (the page leaves
    its box out when the browser can't place you, and Greenhouse submits without it).
  - **Consent checkboxes** at the end (e.g. *By checking this box, I consent to … processing my
    responses to the demographic data surveys above*) are read as Yes-only questions and ticked.
  - Some jobs ask for an emailed **security code** after you click Submit (8 boxes under *A
    verification code was sent to …*). After Fill on page, the panel watches the tab for that
    form; when it shows, **Get code from email** starts by itself and fills the code. With
    *Submit and mark applied* (or Auto-bid), the Submit is then clicked again and the bid is marked
    applied once Greenhouse confirms it.
  - **Answer with AI** answers again every field you didn't type. Edit any answer in the panel: what you type is kept.
  - **Fill on page** fills every answered field (text boxes, dropdowns, checkboxes), attaches
    your resume to **Resume/CV** (the tailored one when Resume Tailor generated it for this
    job; untick *Attach my resume* to skip it) first, and waits until Greenhouse has uploaded it
    (its upload box shows the file name, with no progress bar) before it fills the rest, up to 90 s.
    An upload that fails or doesn't finish in time is listed under *Could not fill*, so *Submit and
    mark applied* (and Auto-bid) don't submit the form without it. It lists what it could not fill and the required fields that have no
    answer. It never submits: check the form (and the voluntary questions at the end), then
    click **Submit application** yourself.
  - **Education**: Greenhouse fills the school, degree and discipline itself (from your MyGreenhouse
    profile); Fill on page fills the start / end date year (and month, when the form asks it) that are
    still empty from your resume's school of the same name (else the one in the same place), also
    when Greenhouse's autofill comes a few seconds after Fill.
  - The bid is kept as a draft by itself; once you submitted the application, click **Applied**
    (under Fill on page) to log it.
  - A company's own careers page that shows a Greenhouse form inside its page (`?gh_jid=` in its
    address) is **External Greenhouse**, below.
- **External Greenhouse**: a company's own careers page for a Greenhouse job, on any domain, known
  by `?gh_jid=<job id>` in its address (e.g.
  `https://www.samsara.com/company/careers/roles/8387609?gh_jid=8387609`). The page shows
  Greenhouse's form inside a frame of its own site, so **Grab job** takes the tab to the job's own
  Greenhouse form (`https://boards.greenhouse.io/embed/job_app?token=8387609`, which Greenhouse
  sends on to `job-boards.greenhouse.io/embed/job_app?for=samsara&token=8387609`) and reads the job
  there. From then on it works as on Greenhouse (Scrape questions, Fill on page, Submit, Applied).
  - The Job URL stays the company's page you grabbed; it counts as the same job as on Greenhouse
    (`greenhouse/jobs/<id>`), so a job bid on either way is not bid on twice.
  - Scrape questions on the company's page (e.g. opened again later) opens the Greenhouse form first.
  - It is its own job site in Job Finder (*External Greenhouse* on the Job sites and Devices pages):
    it can be turned off, or not allowed on a device, apart from Greenhouse.
- **Ashby** (<https://jobs.ashbyhq.com/>): fills the whole application form (no cover letter: a
  cover letter question is left empty, as on Greenhouse). A job page has two tabs, **Overview**
  (`https://jobs.ashbyhq.com/phantom/f4fcc35e-bdc0-498b-a5f0-ac553d146531`) and **Application**
  (`…/application`); both count as the same job, logged under its Overview URL.
  - **Grab job** works on either tab: it reads the job (title, company, description, location,
    workplace, employment type, compensation) from the page's data; **Scrape questions** reads the
    application form's fields (including the voluntary EEO survey) from Ashby's own API, the same request the
    Application tab makes. They are answered under **Form fields** just like Greenhouse's.
    Yes/No questions show as a Yes / No dropdown in the panel.
  - **Fill on page** opens the Application tab when the Overview is showing, attaches your
    resume to **Resume** (first, before the other fields), then fills text boxes, Yes/No
    buttons, radio and checkbox lists, and the type-ahead dropdowns (it types the answer and
    clicks the matching option). For **Location** it types your location (then just the city)
    and picks the closest suggestion: check it. It never submits: check the form,
    then click **Submit Application** yourself.
  - Company career sites that embed an Ashby form in their own page are not matched: open the
    job on jobs.ashbyhq.com instead.
- **Rippling** (<https://ats.rippling.com/>): fills the whole application form. A **Cover letter**
  upload is filled only when the form marks it required: AI writes a letter for the job (from the
  tailored resume when generated, else yours) and Fill attaches it as a PDF (or DOCX, per the resume
  format setting; needs your OpenAI key). An optional one is left empty. Works on the job page
  (`https://ats.rippling.com/domaine-careers/jobs/3ee466b1-609b-4943-9185-6d5e5f4f284b`) and on
  its application form (`…/apply`); both count as the same job, logged under the job page URL.
  - **Grab job** works on either page: it reads the job (title, company, description,
    department, locations, employment type, pay); **Scrape questions** reads the form's questions (contact details,
    Location, LinkedIn, Pronouns, and the job's own screening questions) from the page's data.
    The required text message consent (Yes / No at the end of the form) is always listed, from
    either page, so the form can be submitted. On the application form it also lists other
    questions shown only there. They are answered under **Form fields** just like Greenhouse's.
  - **U.S. Equal Opportunity Employment Information** (Gender, Please identify your race, Are
    you Hispanic/Latino?, Veteran Status, and Disability Status when the job shows Form CC-305)
    is listed whenever the job has it. The page builds these dropdowns itself, so they are not in
    its data. They are answered from your profile only.
  - **Fill on page** clicks **Apply now** when the job page is showing, attaches your resume to
    **Résumé** first (Rippling reads it and fills in some fields; your answers then replace
    them), then fills text boxes, dropdowns, checkbox and radio lists. For **Location** it types
    your location (then just the city) and picks the closest suggestion: check it. A phone
    number starting with `+<code>` sets the phone's country code dropdown (it is +1 US by
    default). It never submits: check the form, then click **Apply** yourself.

- **LinkedIn** (<https://www.linkedin.com/jobs/>): Easy Apply, one step of its dialog at a time,
  plus an email to the hiring team. Works on a job page
  (`https://www.linkedin.com/jobs/view/4492898733?jr_id=…`, also `…/apply`) and on a search or
  collection page showing a job (`?currentJobId=<id>`); all count as the same job, logged under
  `https://www.linkedin.com/jobs/view/<id>/`. Sign in to LinkedIn.
  - **Grab job** first closes LinkedIn's *Sign in / Join now* dialog (its X) when it covers the
    job, then takes only the job description (*About the job*, after opening *See more*).
    Title, company, location, workplace / employment type, pay, posted, applicants, the hiring
    team (*Meet the hiring team*: names, titles, profiles) and whether the job has Easy Apply go to
    **Job details**. A job without Easy Apply says so: its Apply opens the company's site — open it
    and Scrape questions there (or Grab job, when it is a Greenhouse, Ashby or Rippling job).
  - **Scrape questions** clicks **Easy Apply** when its dialog isn't open (and *Continue applying*
    on LinkedIn's safety reminder), then reads the fields of the dialog's current step only (not
    the page's search or messaging boxes), with Other's reader: answered from your Applicant
    profile and saved answers first, AI for the rest. It makes this job Job Finder's current job
    (as Other's Grab does); an unsaved tailored resume of another job is dropped, after asking.
  - **Fill this step** fills them (and fields that show up once others are answered) and attaches
    your resume on the Resume step (the tailored one when generated). Then click **Next** in the
    dialog and Scrape the next step. It never submits: on **Review**, click **Submit application**
    yourself.
  - The **Email** card (on every site, see step 4 below) greets the hiring team by name when the
    job page lists it.
  - The *After Grab* boxes (Generate the resume, Scrape the questions, Fill on page, Submit and
    mark applied) are disabled on LinkedIn; the buttons still work.
  - **Auto-bid** reaches the company instead of applying on LinkedIn (`lib/outreach.js`):
    - an email address in the job description: Generate resume, Generate subject & email, Send
      with Mail Box to that address, then Applied;
    - none: the company's LinkedIn page (from the job's top card) gives its **Website**; on the
      website, its contact page (a *Contact us* link, else `/contact-us`, `/contact`) with a form
      to write in. Found: Generate resume, Scrape questions, the message box gets an email written
      for the job, Fill, Submit, then Applied (the bid's notes say where it was sent). No website
      or no contact form: the link is **skipped** (marked skipped in Job Finder, its draft deleted).
    - The resume is generated only once an address or a contact form is found.
    - Before Submit, the contact form's agreement boxes (*I agree to the privacy policy*, *I
      consent to the processing of my data*, *I accept the terms*…) are ticked, required or not:
      many forms don't mark them required but won't send until they are. Newsletter / marketing
      boxes are left unticked unless the form requires them.
- **TalentGlade** (<https://talentglade.com/>): company job boards at
  `https://<company>.talentglade.com/apply/<job id>`
  (e.g. `https://craftbridge-digital.talentglade.com/apply/10add1a62b2d4966999f2c9a9d0e4f3e`). The
  job and its application form are on the same page; tracking parameters (`?igbTracker=…`) are
  ignored, and the job is logged under `…/apply/<job id>`. No sign-in.
  - **Grab job** reads the job from the company's careers data, the same request the page makes
    (`/__careers?company_slug=<company>&type=job&job_id=<job id>`): title, company, the full
    description (with Requirements and Benefits when the job has them), and location, workplace,
    employment type, seniority, pay, posted and expiry dates in **Job details**. When that data
    can't be read, it falls back to your selection, else the page text.
  - The form has several steps (*Step 1 of N*), so **Scrape questions** and **Fill this step**
    work one step at a time with Other's reader and filler: answered from your Applicant profile
    and saved answers first, AI for the rest; your resume is attached to the CV upload. Click
    **Continue** on the page, then Scrape the next step. It never submits: on the last step, click
    **Submit application** yourself (the page has a Cloudflare check before it sends).
  - Only the page itself is read (`mainFrame`), not its iframes: from *The details* on, the Cloudflare
    check is one, and Scrape would wait for it to load.
  - **Pay** is answered from your profile's *Desired salary / rate*: an amount picks *Enter an
    amount*, and Fill puts the (lowest) amount, its currency and *Per* in the fields that show up
    (`$120,000 - $140,000` → 120000, USD, Year); "Negotiable" or "Flexible" picks *I'm flexible*.
  - Company sites on their own domain (not `*.talentglade.com`) are not matched: use Other there.
- **Gem** (<https://jobs.gem.com/>): job pages at `https://jobs.gem.com/<board>/<job post id>`
  (e.g. `https://jobs.gem.com/nimble/am9icG9zdDqXorwwHKSdC3im6gRfW3n6`). The job and its
  application form are on the same page (the form is below the description). No sign-in.
  - **Grab job** reads the job from Gem's public API, the same request the page makes
    (`/api/public/graphql`, *ExternalJobPosting*): title, company, the full description (with
    compensation), and department, locations, workplace, employment type, requisition ID and
    posted date in **Job details**. **Scrape questions** reads the form from the same data: the
    standard fields (First name, Last name, Email, LinkedIn URL, Phone number, Location, Company,
    Job title, whichever the job asks), the job's own questions (text, dropdown, radio, checkbox
    and rating questions) and the **Voluntary Self-Identification** (Gender, Race, and Veteran /
    Disability status when the job asks them), answered from your profile only. A company's
    demographic survey is read too. They are answered under **Form fields** just like Greenhouse's.
    A cover letter upload is left empty.
  - **Fill on page** attaches your resume to **Resume** first and waits while Gem reads it
    (*Parsing resume…*: it may fill some fields from it), then fills every answered field by its
    label: text boxes, dropdowns (it opens the menu and clicks the matching option), radio and
    checkbox lists. It never submits: check the form, then click **Apply and save** or **Apply
    without saving** yourself.
  - Company career sites that embed a Gem job board in their own page are not matched: open the
    job on jobs.gem.com instead.
- **Lever** (<https://jobs.lever.co/>): fills the whole application form (no cover letter: the
  *Additional information* box is left empty). Works on the job page
  (`https://jobs.lever.co/cwsc/d93ee2d9-3e4a-400b-8b3f-b22df2a672ab`) and on its application form
  (`…/apply`, tracking parameters such as `?jr_id=…` ignored); both count as the same job, logged
  under the job page URL. Also the EU boards (`jobs.eu.lever.co`). No sign-in.
  - **Grab job** works on either page: it reads the job from Lever's public postings API
    (`api.lever.co/v0/postings/<company>/<job id>`): title, the full description (with its lists,
    e.g. *Key Tasks & Responsibilities*, the pay notes and the closing text), and team,
    department, locations, workplace, employment type, pay and posted date in **Job details**. The
    company is the page title's first part. When the API can't be read, it falls back to the job
    page's text.
  - **Scrape questions** reads the form from the application page (on the job page it fetches
    `…/apply` itself): Full name, Email, Phone, Current location, Current company, the links
    (LinkedIn, GitHub, Other website…), the company's own question cards (text, dropdown,
    multiple choice, checkboxes) and the **U.S. Equal Employment Opportunity** questions (Gender,
    Race, Veteran status, Disability status), answered from your profile only. They are answered
    under **Form fields** just like Greenhouse's.
  - **Fill on page** opens the application form when the job page is showing (and waits for
    it to load, then fills it), attaches your resume to **Resume/CV** first and waits while Lever reads
    it (*Analyzing resume…*: it fills some contact fields from it; your answers then replace
    them), then fills text boxes, dropdowns, radio and checkbox lists. For **Current location**
    it types your location (then just the city) and picks the closest suggestion: check it. With
    a disability status answered, it signs the disability form with today's date (the *Name* is
    your full name). It never submits: check the form, then click **Submit application** yourself
    (Lever shows an hCaptcha check).
  - **Submit and mark applied** clicks **Submit application** with a real mouse click (through
    Chrome's debugger, so Chrome shows its "started debugging" bar for a moment), not a script
    click, so hCaptcha is less likely to ask for a puzzle. When it does, solve it on the page. If
    no puzzle shows, hCaptcha's layer would still cover the page (the button seems frozen, and
    right-click / Save as don't work). So after 90 s the check is closed (`hcaptcha.reset()`),
    the page works again, and the status line asks you to click **Submit application** yourself.
  - Company career sites that embed a Lever form in their own page are not matched: open the job
    on jobs.lever.co instead.
- **JobDiva** (<https://www.jobdiva.com/>): staffing companies' candidate portals, job pages at
  `https://www1.jobdiva.com/portal/?a=<company>#/jobs/<job id>` (e.g.
  `https://www1.jobdiva.com/portal/?a=e7jdnwhu3qw0ifioo8v4l32x50i7os09dbb44lrfuvz71ece5doonz99wp8t7e32#/jobs/33670322`;
  also `jobdiva.co.uk`). The job is logged under `…#/jobs/<job id>` (JobDiva's job ids are the same
  for every company). No sign-in.
  - **Grab job** reads the job from the page: title, the description under *Job Description*, and
    the reference number and summary (location, pay, type, dates) in **Job details**. The company
    is the tab's title when the portal sets one.
  - **Scrape questions** clicks **Apply Now**, then **Quick Apply (No Account)** in the *How would
    you like to apply?* dialog (when Quick Apply isn't open yet), waits for its form to load and
    reads the fields of the **Quick Apply** dialog only, with Other's reader: answered from your
    Applicant profile and saved answers first, AI for the rest.
  - The Quick Apply dialog comes in two layouts, both handled:
    - **One form**: name, email, phone, resume and the screening questions all in the dialog.
    - **My Application** (jobs with a profession, e.g. healthcare): a *Requirements to apply* list
      (**Basic Info**, **Profession/Specialty**, **Resume**, **Learning about you**, and any
      license / certification the job asks for). Each row opens its own small form with **Back** /
      **Save**. Scrape questions opens each row in turn and reads its fields, so every question
      is answered at once. Fill opens each row, fills it, then clicks its **Save** (the row gets
      its green check). Specialties are filled after the Profession, once their options load.
      Licenses and certifications need images of your credential: they are not filled, and Fill
      lists them for you to upload on the page.
  - **Fill this step** fills them and attaches your resume to its upload. It never submits: check
    the dialog (and the agreement box), then click **Submit Application** there yourself (or let
    After Grab's *Submit the application* do it).
- **Dice** (<https://www.dice.com/>): job pages at `https://www.dice.com/job-detail/<job id>` (e.g.
  `https://www.dice.com/job-detail/5c9a6e1e-44bc-4a94-9915-222924884e41`). The job is logged under
  `dice/<job id>` (its Apply page, `/job-applications/<job id>/wizard`, is the same job). Sign in
  to Dice to apply.
  - **Grab job** reads the job from the page's JobPosting data: title, company, description,
    location, pay and dates; the header's chips (Contract W2, On-site, the pay), the skills, the
    Position Id and the Apply button's state from the page (it says when you already applied, or
    when Apply opens the company's site).
  - No resume to generate: Dice applies with the resume on your Dice profile. Generate resume
    doesn't run after Grab (whatever *After Grab* says), and **Applied** is there as soon as the job is
    grabbed: it logs the bid with this device's resume (the tailored one only when you clicked
    Generate resume yourself).
  - **Submit and mark applied** (the only *After Grab* box that runs on Dice; Auto-bid too): after
    Grab job reads the job, it clicks **Apply Now** on the job page, then **Next** on each step of
    Dice's application (*Resume & Cover Letter*: your Dice profile's resume), then **Submit** on
    *Review your application*. Nothing is generated, scraped or filled. Once Dice shows its
    confirmation (`/job-applications/<job id>/wizard/success`, *Your application is on its way*),
    the bid is saved as **Applied**. It stops without saving when a step doesn't go on (a question
    to answer, an error: the status line says which), when Dice asks you to sign in, when you
    already applied or Apply opens the company's site, or when the confirmation doesn't come.
  - **Scrape questions** (for a job that asks questions) opens the job's **Apply** on the tab (the
    application page, `/job-applications/<job id>/wizard`), waits for it to load and reads the
    fields of its current step (the page's main part, not the header's search), with Other's
    reader: answered from your Applicant profile and saved answers first, AI for the rest. It runs
    after Grab when *After Grab → Scrape the questions* is ticked.
  - **Fill this step** fills them (and attaches your resume where the step has an upload). It never
    submits: click **Next** on Dice, **Scrape questions** again for the next step, and on the last
    step click **Submit** yourself, then **Applied**.
  - When Apply opens the company's site, Scrape says so: open it, then Scrape questions on that
    tab (read the generic way, for this Dice job).
- **Workable** (<https://jobs.workable.com/>): Jobs by Workable job pages at
  `https://jobs.workable.com/view/<job id>/<title>` (e.g.
  `https://jobs.workable.com/view/tDXhJ1x8GTQiDsxLfGKmtG/remote-senior-animator…-at-keywords-studios`).
  The job is logged under `workable/view/<job id>` (the id's case matters). No sign-in.
  Also a company's own Workable page, `https://apply.workable.com/<company>/j/<shortcode>/` (e.g.
  `https://apply.workable.com/aretum/j/68671D8816/`) and its form `…/apply/` (also
  `https://apply.workable.com/j/<shortcode>`, which Workable sends on to the company's), logged
  under `workable/<shortcode>`: the job from Workable's API (`/api/v2/accounts/<company>/jobs/<shortcode>`,
  the company's name from `/api/v1/accounts/<company>`), the same form, and Fill clicks **Apply for
  this job** to open it.
  - **Grab job** reads the job from the page's data (else Workable's API, `/api/v1/jobs/<job id>`):
    title, company, the description with its *Requirements* and *Benefits*, and department,
    location, workplace, employment type, salary and posted date in **Job details**.
  - **Scrape questions** reads the whole application form from Workable's own data
    (`/api/v1/jobs/<job id>/form`, the request the **Apply now** dialog makes), so the dialog
    doesn't need to be open: First / Last name, Email, Phone, Address (asked as **Location**:
    city, region and country), Headline / Summary when asked, and the company's questions (text,
    Yes / No, dropdowns, multiple choice, numbers, dates, the data-processing consent, and the
    cover letter when the form has one). Education and Experience entries (**+ Add**) and other
    file uploads (Photo…) are left to you.
  - **Fill on page** clicks **Apply now** when the dialog isn't open and waits (up to 30 s) while it
    loads its form, attaches your resume to **Resume** first, then fills the fields. The Phone is
    typed for its country: a number starting with `+` picks that country's dial code first. It
    never submits: check the dialog (the Phone's country, the Address suggestion), then click
    **Submit application** there yourself.
- **Workday** (<https://www.myworkdayjobs.com/>): a company's Workday careers site, job pages at
  `https://<company>.wd<n>.myworkdayjobs.com/<site>/job/<location>/<title>_<requisition id>` (e.g.
  `https://walmart.wd504.myworkdayjobs.com/WalmartExternal/job/Bentonville-AR/Senior-Software-Engineer_R-2709435-1`;
  a locale such as `/en-US/` is fine), or on Workday's shared host
  `https://wd<n>.myworkdaysite.com/recruiting/<company>/<site>/job/…` (the company in the path). Its application (`…/apply`, `…/apply/applyManually`) is the
  same job; the job is logged under `workday/<company>/<requisition id>`.
  - **Grab job** reads the job from Workday's own data, the same request the page makes
    (`/wday/cxs/<company>/<site>/job/…`): title, company, the description, and locations, time type,
    posted date and requisition ID in **Job details**. Without it, the page's JobPosting data, else
    the page text.
  - **Scrape questions** opens the application by itself: it clicks **Apply**, then **Apply
    Manually** in *Start Your Application* (Workday draws that dialog only on a tab you can see:
    when it doesn't show in 10 s, or the click doesn't take, it opens the Apply Manually page,
    …/apply/applyManually, itself; Apply is clicked once per job page), and on **Create Account** types the email of this
    device's resume (else your Applicant profile's email), the Workday password (Job Finder → **Settings → Job site accounts**,
    asked from the app each time, `GET /api/accounts/workday`; not set: it stops and says so) in *Password* and *Verify New Password*,
    ticks the privacy consent when the form has one and clicks **Create Account** (it waits up to
    30 s after Apply Manually for …/apply/applyManually to load its form, then a second for it to settle, and types again what the page wiped). When Workday says it already has an
    account for that email (its error, not the page's "Already have an account?" line), it clicks
    **Sign In** and signs in with the same password. A company that shows **Sign In** first: it
    clicks its **Create Account** link first (and again when Sign In says there is no account).
    Once an account is created, found to exist, or signed in to, the company's Workday site
    remembers it (`localStorage`, so every tab and later bid there too): it signs in from then on and
    never creates the account again. The
    robots-only box on that form is never touched. With *Bid like a human* on, it types and clicks
    like a person; with the Mouse server connected, Create Account / Sign In are clicked with the real
    mouse.
  - Some companies email a link to verify a new account first (Workday goes to **Sign In** with
    *An email has been sent to you. Please verify your account.*: the account exists, so it is never
    created again). The panel then waits for that email, asking Job Finder for an email with a
    link (`want: "link"`, so a code email from another site doesn't count; the verify / activate link
    before the email's Sign In link), opens its link in a background tab, reloads the job's tab and
    signs in. When the link didn't verify the account (Workday's *Invalid Token*: used or replaced
    already), signing in says *Verify your account before you sign in or request a verification
    email*: the opener clicks Workday's request for a new email, and the panel waits once more for a
    newer email than the first.
  - Then it reads the fields of the application's current step (**My Information**, **My
    Experience**, **Application Questions**, **Voluntary Disclosures**, **Self Identify**), with
    Other's reader: answered from your Applicant profile and saved answers first, AI for the rest.
    Workday's dropdowns (*Select One*, e.g. Prefix, State, Phone Device Type) are opened to read
    their options (they show a moment after the click), and Fill picks one of them. City, State and
    Address Line 1 come from your address (`759 Falmore Dr, Bartlett, TN 38135` → 759 Falmore Dr,
    Bartlett, Tennessee) when the profile has no city / state; Prefix from your gender (Mr. / Ms.).
  - **Search lists** (*How Did You Hear About Us?*, *Country Phone Code*): Fill clicks the box to
    open its list, clicks the category that matches the answer (for How did you hear, also its kind:
    LinkedIn → Social Media, Indeed → Job Board, a friend → Referral…), else **Other**, then in its
    sub-list the radio item that matches, else **Other** again. A category with neither: back to the
    list, Other, then Other. When the list doesn't open, it types the answer, presses Enter and
    clicks the matching item. An item already chosen (Workday puts United States of America (+1) in
    by itself) is kept.
  - **Address Line 2** (Suite/Apt), **Middle Name** and **Phone Extension** are left empty (on
    every site). A required Address Line 2 or Middle Name gets **N/A** (or what its description
    says to write when you have none).
  - **My Experience**: before reading it, Scrape clicks **Add** (then *Add Another*) in **Work
    Experience**, **Education** and **Languages** until each has an entry per job, school and
    language of your resume (Job Finder's `/api/fill/history`: the tailored resume when generated,
    else the resume's facts; English when it lists no language). Entries already there are kept.
    Each entry's fields are answered from its own job / school ("Work Experience 2: Job Title"):
    Job Title, Company, Location, *I currently work here* (To is left empty then), From / To (Workday's
    MM / YYYY boxes, typed like a person), Role Description (the tailored resume's summary and
    bullets); School, Degree (its level: Bachelor's Degree…), Field of Study, From / To years (GPA is
    left empty); Language, *I am fluent* (English), its proficiency levels. An answer you edit in
    the panel for an entry's question is used for that entry. The resume is attached there too.
  - **Fill this step** fills the step. A second Fill doesn't attach the resume again (Workday lists
    the uploaded file under its upload box).
  - With **Submit and mark applied** ticked (or Auto-bid): when nothing required is left empty, Fill
    clicks **Save and Continue**, then scrapes and fills the next step the same way (My Experience,
    Application Questions, Voluntary Disclosures, Self Identify), and on **Review** clicks
    **Submit**, waits for Workday's *Congratulations* ("Your application has successfully been
    submitted.") and marks the bid **Applied**. It stops on a step where Workday shows errors,
    where a required field has no answer, or where Scrape needs you (the status says which): fix
    it on the page, click Save and Continue there, then **Scrape questions** again.
  - Unticked: Fill fills one step only. Click Save and Continue on Workday, Scrape questions again
    for the next step, and on Review click Submit yourself, then **Applied**.
- **ADP** (<https://workforcenow.adp.com/>): a company's ADP Workforce Now career center, job pages
  at `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=<company id>&jobId=<id>`
  (e.g. `…?cid=4c9a1f1d-ff7a-41e9-9b4a-aecb5ca84ec4&jobId=9201705353602_62`) and their application
  (`…/mascsr/applicant/mdf/recruitment/postLogin.html?cid=…&requisitionId=<id>`). A job has two ids
  (its own, `9201705353602_62`, and the company's short one, `594893`); links use either, and both
  count as one job once the job was read. ADP's other career sites (`myjobs.adp.com`) are not this
  site: they are read as Other.
  - **Grab job** reads the job from ADP's own data (the request the page makes): title,
    description, locations, worker type, posted date, requisition ID. ADP doesn't show the company's
    name: Company comes from the link (Job Finder's queue), else type it.
  - **Scrape questions** clicks **Apply** and signs in to ADP for this company: it types your
    Applicant profile's first and last name, the email of this device's resume (else your
    profile's) and your phone (a U.S. number) into *Tell us about yourself*, clicks **Continue**
    (ADP runs an invisible reCAPTCHA there; when it shows a puzzle, solve it and Scrape again),
    picks the email under *Where would you like to receive a verification code?* and clicks
    **Send**. Then **Get code from email** waits for ADP's code (Mail Box), puts it in and clicks
    **Verify**. Then it reads the application's current step: Personal Information, Resume,
    Questions, Voluntary Self-ID, Review Your Application, Self-Attest & Submit (one step at a
    time, the generic reader and filler, inside the step). ADP remembers your details per email:
    a second company's application may come filled in already.
  - With **Submit and mark applied** ticked, Fill goes on by itself: **Next**, the next step,
    and so on; on Self-Attest & Submit it ticks *Yes, I agree to sign electronically.*, clicks
    **Submit**, waits for ADP's confirmation and marks the bid **Applied**. It stops where ADP
    shows errors or a required field has no answer: fix it on the page, click Next there, then
    **Scrape questions** again. Unticked: Fill fills one step only.
- **SmartRecruiters** (<https://jobs.smartrecruiters.com/>): job pages at
  `https://jobs.smartrecruiters.com/<company>/<posting id>-<title>` (e.g.
  `https://jobs.smartrecruiters.com/JobsForHumanity/744000164065984-us-virtual-customer-service-associate-healthcare-`)
  and their application, which **I'm interested** opens
  (`https://jobs.smartrecruiters.com/oneclick-ui/company/<company>/publication/<uuid>`, then `…/screening` for
  its *Preliminary questions*). The job is logged under `smartrecruiters/<posting id>`. The application
  names the job by another id (the publication UUID): Grab job and Scrape questions read both, and the panel
  remembers which is which (this browser's storage), so the application's tab counts as the same job.
  No sign-in.
  - **Grab job** reads the job page: title, company, the description (*Company Description*, *Job
    Description*, *Qualifications*, *Additional Information*), and location, workplace, employment type,
    the page's other details (pay…), posted date, reference and the application's questions in **Job
    details**. On the application, it reads the job page for you (else SmartRecruiters' postings API).
  - **Scrape questions** clicks **I'm interested** on the job page (the application opens on the tab) and
    reads the application's own data (`window.__OC_CONTEXT__`, which the page carries): First / Last name,
    Email, **Country** and **City** (the page's location: always asked, since after Easy Apply its
    *Country/Region* and *City* are required whatever the job says; *Country/Region* is asked as
    "Country" so your profile's country answers it, not your state), Phone number (required when the
    job says so), LinkedIn, Website, the company's
    **Preliminary questions** (dropdowns with their options, multi-selects, Yes / No and other radio
    questions, checkboxes, text, numbers such as a salary), and the consent box (the company's privacy
    notice, or SmartRecruiters' "Please be informed…" box when the company has none). They are answered
    under **Form fields** just like Greenhouse's. *Confirm your email* is not a question: Fill types the
    Email answer in it. Facebook and X are left empty.
  - The **EEO questions** (*Gender, Race and Ethnicity*, *Do you have (or have a history/record of having)
    a disability?*, *Are you a protected veteran?*) are answered from your profile only, like every
    site's: the *Gender, Race and Ethnicity* block is two questions, **Gender** and **Race/Ethnicity**. The
    page's "(definitions)" links are left out of the questions.
  - A question the page shows only for some answers of another (*If yes, please provide details.*) says
    so under it and is not required: when it isn't on the page, Fill skips it.
  - **Message to the Hiring Team** (*Let the company know about your interest working there*): after the
    questions, AI writes it from the job, your resume (the tailored one when generated) and your
    Applicant profile (it shows in the panel; edit it freely), and Fill types it into that box. A message
    already in the panel is kept when you Scrape again: clear it to have it written again. Without an
    OpenAI key the questions are still scraped and the message is left empty.
  - The application is built of web components whose boxes are inside their shadow DOM: SmartRecruiters'
    reader and filler look inside them (the generic reader can't).
  - **Fill on page** (on the job page it opens the application first) attaches your resume to **Easy
    Apply** first: SmartRecruiters reads it and fills in name, email, Confirm your email, location (then
    as Country/Region + City), phone, **Experience** and **Education** entries, and lists the file under
    **Resume** (it waits for that, up to 90 s; when Easy Apply doesn't take it, the resume goes into
    Resume's own upload). Then your answers replace what it filled: names, Email and Confirm your email
    (the same), the location (after Easy Apply: the **Country/Region** dropdown, then the **City** box;
    else the place search: it types the city and picks the closest suggestion), the phone (its country
    from the number's `+<code>`, else your Country answer, else United States for a 10-digit number:
    Easy Apply may set another, e.g. Costa Rica for a US number, which the page then refuses), the
    links. Experience and Education are left as Easy Apply read them (Fill says when a required one has
    no entry: add it on the page). Then it clicks **Next** and answers the **Preliminary questions**:
    each dropdown is opened and the matching option clicked (several for a multi-select), the matching
    radio button / checkbox clicked (radio groups have no question id on the page: they are found by
    their question's text), text and number boxes typed, the consent box ticked. When a required field of the first page could not be filled, Next is
    not clicked: fix it on the page, click Next, then Fill again (on the Preliminary questions it fills
    only them). It never submits: check the answers, then click **Submit** there.
  - **Submit and mark applied** (and Auto-bid) clicks **Submit** on the Preliminary questions (the
    button is inside a web component, so SmartRecruiters has its own Submit) and waits up to 60 s for
    SmartRecruiters' confirmation, then marks the bid **Applied**. Errors on the form stop it.
  - SmartRecruiters checks browsers with DataDome: when it asks you to prove you're human, do it on the
    tab, then Scrape questions (or Fill) again.
- **ADP MyJobs** (<https://myjobs.adp.com/>, ADP's company career sites; not ADP Workforce Now):
  job pages at `https://myjobs.adp.com/<company>/cx/job-details?reqId=<id>` (e.g.
  `https://myjobs.adp.com/inspiracareers/cx/job-details?reqId=5001207586406`), logged under
  `adpmyjobs/<company>/<reqId>`.
  - **Grab job** reads the job from the page once it has drawn it: title, location, requisition
    number, the short sections (Work Location Type, Pay Range, Status…) in **Job details** and the
    rest as the description. The company is the job's own *Company* section, else the career site's
    owner (from the site's public settings).
  - **Applying is yours to start**: **Apply** takes you to ADP's sign-in (your email or phone, then a
    code ADP sends; ADP makes a profile when it doesn't know you). Site Bidder doesn't sign in here.
    Once you are on the application, **Scrape questions** and **Fill this step** work one step at a
    time with the generic reader and filler (as on Other); submit on ADP, then click **Applied**.
- **Careers Page** (<https://careers-page.com/>, Manatal's career pages): job pages at
  `https://careers-page.com/<company>/job/<job id>` (e.g.
  `https://careers-page.com/grit-empowerment/job/93VV9RWY`, also with `www.`) and their application
  form, which **Apply for Position** opens (`…/apply`). Both count as the same job, logged under
  `careerspage/<company>/<job id>` (job ids are per company, and their case matters). No sign-in.
  - **Grab job** works on either page (on the form it reads the job page for you): title, company, the
    description (with *Package Details* when the company shows them), and location, pay / employment
    type when shown, posted date, the last day to apply, the company's own questions, the form's
    Experience / Education sections and the attachments it asks for in **Job details**.
  - **Scrape questions** reads the form from Manatal's own data (the form page's app, else Manatal's
    form API; on the job page it reads the form page for the job's number): Full Name, Email, Phone,
    Cover Letter, the candidate fields a company may add (gender, years of experience, notice period,
    nationality, languages, industries, current / expected salary, links…) and the company's own
    questions (text, number, date, Yes / No box, dropdown, multiple choice, checkboxes, multi-select).
    They are answered under **Form fields** just like Greenhouse's; a Cover Letter box is written by
    AI as a cover letter.
  - **Fill on page** (on the job page it opens the form first) attaches your resume to **Resume**,
    types the answers (a number box gets the number only: "$150,000 a year" → 150000; a date is
    set in its date picker as YYYY-MM-DD), picks dropdown and list options, ticks radio buttons and checkboxes, and
    ticks the **terms and conditions & privacy policy** box when the company requires it. A salary's
    currency and period are set from the answer's words (USD and yearly unless it says otherwise, e.g.
    "45/hour", "EUR"). **Experience** and **Education** sections (when the form has them and they are
    empty) get one entry per job (title, employer, dates, location, description; up to 8) and per
    school (school, degree, field, dates; up to 4) of your resume: the tailored one when generated
    (Job Finder's `/api/fill/history`). A school whose degree isn't on the page's list (High School
    diploma, Associate's, Bachelor's, Master's Degree, Doctorate), such as a certificate, is left out.
    Other attachments are yours to add (Grab job says when a form asks for one). It never submits:
    check the form, then click **Apply** there.
  - **Submit and mark applied** (and Auto-bid) clicks **Apply** and waits for the page's *Thank you
    for your application!* (the page uploads the files first), then marks the bid **Applied**. The
    page's own checks (*This field is required.* under a field, an error from the site) stop it and
    are shown in the status line.
  - Manatal's firewall may ask the browser to prove itself first: the form page then shows its check
    instead of the form. Let it pass (or reload the page), then Scrape questions (or Fill) again.
- **Other (Resume Tailor)**: any other job page, in the same view and steps as the sites above.
  - **Grab job from tab** takes your selection (select the job text for a cleaner description),
    else the whole page; Job Finder keeps it as this device's current job (on Job Finder's
    Current jobs page, under this device: what you do in one shows in the other).
  - **Scrape questions** reads every field of the form on the tab (all frames, with the options of
    selects, radios and checkboxes); the app answers them from your profile and saved answers
    first, AI only for the rest. **Fill this step** fills them (and fields that show up once
    others are answered) and attaches the resume. A form of several pages: Scrape and Fill each
    page. Answers you change are saved in the app (**Saved answers**) and used by later steps.
  - **Grab job** uses **Other** when the tab is not on one of the sites above (or its domain); on
    Other, a tab that is a known site's job offers to switch to that site.

**Your resume on this device**: Job Finder can keep several resumes; on its **Devices** page you
choose the one this device's Site Bidder uses (until you do, Job Finder refuses its requests). Step 2 shows it
(*Using resume: … · Gmail / Outlook*). Everything here uses that resume: the tailored resume, the
Applicant profile that answers forms (each resume has its own; **+ Profile** saves into it), the
resume upload, the email (its sender and the Gmail or Outlook account drafts open in) and the bid
saved. When the resume is changed in Job Finder, the panel follows it.

Every site, Other included, has the same view and the same steps (**Job → Resume → Apply →
Email**, then **Applied**), and its bid is kept the same way: as a draft after each step, then as the bid. Only how a site reads its job page, reads
its questions and fills them in differs (see [Adding a job site](#adding-a-job-site)):

1. **Grab job from tab**: on a job page of a site (detected from the tab, e.g.
   `https://www.workatastartup.com/jobs/123709`), the site's own reader takes only the job:
   title, company, the job description, and details such as the founders, location, salary and
   visa. No AI: every job page of a site has the same structure. Work at a Startup builds its
   pages from JSON in the page, so the reader takes the job from that JSON (it falls back to
   your selection, or the page text, if the JSON is ever missing).
   - *Generate the resume and scrape the questions* (one setting for every site,
     Other included) runs steps 2 and 3 right after Grab. It stops when you decline a dialog
     (e.g. *Already bid*).
2. **Generate resume**: a **tailored resume** for the job exactly like Resume Tailor's Generate,
   with the job match (score, summary, missing skills; also on Job Finder's Current jobs page).
   Your earlier bids are checked first, and the jobs other devices are bidding on right now: you
   are asked before bidding twice. Job Finder keeps one generated resume at a time per device
   (shared with Resume Tailor on this device; other devices have their own): if it holds an unsaved one for
   another job, you are asked before it is replaced. Skip it and your own resume is used.
3. **Apply**: **Scrape questions**, then **Fill on page** (**Fill this step** on a form of
   several steps):
   - Scrape questions reads the application's questions the site's way and lists them under
     **Form fields**, answered from your Applicant profile first, AI for the rest:
     - Greenhouse (and External Greenhouse, on its Greenhouse form), Ashby, Rippling, Workable, SmartRecruiters, Careers Page: the whole form, from the page's data.
     - LinkedIn, Workday, ADP, Other: the fields of one step of the form (LinkedIn opens Easy Apply first;
       Workday clicks Apply and creates your account or signs in first; ADP clicks Apply and signs in
       with a code it emails you);
       Scrape and Fill each step. Answers you change are saved in the app (**Saved answers**).
   - Work at a Startup has no form: AI writes **Your message** from the job, your resume (the
     tailored one when generated) and your Applicant profile: it greets the founder by first
     name, says why this company, and gives 2–3 concrete matches. Edit it freely. Fill on page
     clicks **Apply** when the dialog is not open yet and fills **Your message**.
   - **Verification code** (every site): some sites email a code (or a verify link) when you
     submit, e.g. Greenhouse's 8-character security code. **Get code from email** waits for it (up to
     10 minutes) in the email account of this device's resume, read by the **Mail Box** extension
     ([`../mail-extension`](../mail-extension), on this or any computer), then fills it into the page's
     code box: one box, or a row of one-character boxes (untick *Fill when it arrives* to click **Fill
     code** yourself; **Copy** / **Open link** too). Scrape questions starts the wait by itself when
     the step has a code field. Emails from just before Fill on count, the newest one about the job
     (its site's domain or the company's name) first.
   - Fill puts the answers into the site's form and attaches the resume where the form asks
     for it, as a PDF or DOCX (Settings → *Attach my resume as*, PDF by default; the tailored one when generated; untick *Attach my resume* to skip it;
     PDF falls back to the DOCX when Job Finder can't make one). It lists
     what it could not fill. It never submits: check the form and send it yourself.
4. **Email** (optional): **Grab job** reads the email addresses in the job description and puts
   the likeliest one (jobs@, careers@, hr@… first) in **Send to**; the others show under it,
   click one to send to it instead. No address in the posting: type the recruiter's. Pasting a
   job description does the same. The sender is the email of this device's resume (its email
   account in Job Finder → Resumes, else its Applicant profile's; shown under **Send to**). Then **Generate subject & email**: AI writes them from the
   job, your resume (the tailored one when generated) and your profile. Edit them freely.
   **Fill email** puts the recipient, the subject, the email and your resume (PDF or DOCX, as
   chosen in Settings; the tailored one when generated; untick *Attach my resume* to skip it) into the email form
   on the tab: Gmail's or Outlook's compose window, or a site's contact form. No form on the tab:
   it offers to open a draft in the resume's email account (Gmail, or Outlook: outlook.live.com for
   outlook.com / hotmail / live addresses, Outlook on the web for Microsoft 365) and fills that. It never sends: check it and send it yourself.
   **Send with Mail Box** sends it instead, after asking: Job Finder queues it and the Mail Box
   extension that has the resume's account connected sends it from that account, with your resume
   attached when ticked. The panel shows *Sent*, or why not (Job Finder → Mail → Outbox can send a
   failed one again). The draft (and then the bid) is linked to the email sent, so the replies show
   with the bid in Job Finder → Mail.

### The bid: a draft after each step, then Applied

There is no Save step. After each step (**Grab job**, **Generate resume**, **Scrape questions** /
**Fill on page**, **Generate subject & email**, and a moment after you edit an answer, the text or
the email) the bid is kept in Job Finder as a **Draft** (Bids page, status *Draft*): the job, the
tailored resume, the form's questions and answers, the site's text and the email. The bar under
**Fill on page** says what the draft has.

- **Grab job** checks Job Finder first. A **draft** on the job (this device's resume, from any
  device): the panel goes on from it — the job as you edited it, the tailored resume (Job Finder's
  current job becomes it, so Fill uploads it), the answers, the text and the email — and **nothing
  is generated again** (no AI tokens). *After Grab* then skips Generate resume, and Scrape questions
  keeps the draft's answers (AI only for questions still empty) and its text. So a closed tab, a
  refreshed page or a reloaded panel loses nothing: open the job and Grab job again.
- A job **bid on already** (Applied or any later status): Grab job says so and asks before bidding
  again (Generate resume and the site's text then don't ask once more).
- **Applied** (once you submitted the application on the site; *Submit and mark applied* clicks it
  after a confirmed submit) makes the draft the bid, the same for every site: status *Applied*,
  dated now, with the site, the job, the text sent (*Your message*), the answers Fill put on the form
  (every step of it; kept with the bid as its questions and answers, shown in the bid and its
  discussion), the email (recipient, subject, text and the sender address) and the resume
  used (Job Finder records which of your resumes) — the tailored one (kept as data in the app; open
  it as DOCX / PDF from the Bids page any time) or, without one, your resume. No file is written.
  The panel is then cleared for the next job. Applied is safe to click again after a network error:
  the app logs one bid per grabbed job (the panel sends the attempt's id, which its draft has too),
  and says when another device bid on the same job today.
- **Delete draft** deletes the draft (its tailored resume too) and clears the job; **Remove** (after
  Applied) deletes the bid. Only this device's bids.
- Drafts are not counted as bids: not in the Overview, the device counts, the *bid before* check, or
  as a project link's bid, until Applied.

Grab, scrape, fill and Applied show up in Job Finder → History under *Site Bidder* (drafts don't).

When something fails, the panel shows a short line and sends the whole message to Job Finder → **Logs**, with what it did before, the fill report and a trace of every field (the value planned, where it came from, what the page did), the error's stack, the scanned fields, and a snapshot of the page (`lib/snapshot.js`: its error messages, open dialogs and lists, the cleaned HTML around each failed field and the form's HTML). Open the entry there and click **Copy for Claude** to paste the report into a chat, or **Save as file…** for the report with the whole form's HTML. If Job Finder can't be reached, the panel shows the whole message instead.

## Project links (from Job Finder)

The **Project links** card shows when Job Finder has job links to bid on (its Project links page:
sent by [`../link-scraper`](../link-scraper) or added there).

- **Open next** opens the next link in a new tab and switches to its job site (Other when it has none);
  then Grab job, and so on as usual. Pick a site in the list to get only its links, or a link under
  **Pick from the list**. Links another device opened in the last 6 hours are left out, except those its Auto-bid left without a bid (a draft, a page that did not load): it gives those back.
- **Applied** marks the link as bid, also when you applied on another site from it (the company's own
  form, in the link's tab or one opened from it); a draft doesn't. With **Open the next link after
  Applied** the next one opens by itself.
- **Skip, open next**: not this one. **Not this job**: the job you bid on now is not the link's; the
  link stays in the list.
- **Auto-bid the links** goes through the list (of the site picked above) by itself, after asking once:
  for each link it opens a new tab, waits for the page to load, then runs **Grab job** with every
  *After Grab* step, whatever the boxes say: Generate resume, Scrape questions, Fill on page, Submit.
  Job Finder's *Minimum match to bid* (Resumes → Job match conditions) still counts: a job scoring less stays a draft. When the site confirms the submit, **Applied** logs
  the bid (the link becomes *bid*) and the tab is closed. Otherwise the job stays a **draft** (kept
  after each step, as always; finish it later from Job Finder), its tab is closed too (with the
  company's contact page opened for it), and the next link opens. That covers errors on the
  form, a missing required answer, a code to enter, a Cloudflare check not passed, a form of several
  steps (it has no Submit on its first step), a match below the minimum and a page that isn't a job.
  - Every dialog is answered **Cancel** while it runs: a job bid on already, a posting that is
    not a real job, a tab that is another job. The log line says which question stopped it.
  - The pages' own browser dialogs can't stop it either (`no-dialogs.js`, `lib/nodialogs.js`):
    while it runs, an *alert* is closed at once, a *confirm* is answered OK, a *prompt* Cancel, and
    no *Leave site?* dialog shows. What an alert said counts for Submit (a "Message sent" alert
    confirms the submit). Pages loaded after it ends show their dialogs again.
  - **Wait** is the pause between two links (5 s when empty). **Max** stops after that many links
    (empty: all of them). Each link is tried once per run, so drafts don't come round again. Run it
    again later to retry them: Grab goes on from each draft without generating again.
  - **Stop** ends the run after the step running now, and never submits after it. The log lists
    every link tried: *Applied* (bid #), *Draft* (draft # and why) or *Not bid*.
  - Keep the side panel open, and leave that window's tabs alone while it runs: each step works on
    the active tab. Job Finder's Site Bidder control actions are refused until it stops (except Stop auto-bid).

## Auto-bid schedule

Job Finder → **Devices** → the device → **Site Bidder** tab → **Set a schedule…** sets when this
computer auto-bids by itself: every day or chosen weekdays, from a start to an end time (an end
before the start is the next day). Each window's work is done in order: Auto-bid of one job site's
project links (or all of them), with its most links (empty: all); jobs below Job Finder's Minimum match to bid stay drafts.

- The background worker ([`lib/scheduler.js`](lib/scheduler.js)) gets the schedule from Job Finder
  about every 30 s (`POST /api/bidder/schedule`, which also tells Job Finder what it does), keeps it,
  and runs it in Job Finder's timezone (the schedule's `tz`, whatever this computer's clock is on).
  Remote control doesn't need to be on.
- Auto-bid runs in the side panel. At the start time it checks that Job Finder is reachable and
  ready, with no Auto-bid or action started by hand running (else it waits, until the end time). Then
  the panel's Project links card takes the work's job site and Auto-bid starts without its question;
  every question is answered Cancel, as always in Auto-bid.
- **The side panel may be closed** (1.26+). Chrome opens a side panel only when you click
  (`chrome.sidePanel.open` needs a user gesture), so with no panel open the schedule opens the
  panel's page as a **Site Bidder window of its own** (`sidepanel.html?window=<id>`). It bids in the
  browser window you used last, as that window's side panel would. Like a side panel, it stands to
  the right of that window, which is made narrower (pages are not covered, and the real mouse never
  clicks on it). It closes by itself when the schedule's window ends, and the browser window gets its
  size back. Closing it (or that browser window) by hand skips the rest of the schedule's window. A
  side panel opened meanwhile in that window leaves the schedule and Job Finder to it.
- Keep that window (or the side panel's) uncovered and not minimized while it runs: Chrome slows
  down pages that aren't shown.
- An Auto-bid that ends (no more links, or its most links) makes room for the next work. One stopped
  because Job Finder was lost starts again once it is back (option, 3 times a window).
- When all the work is done, or at the end time (Auto-bid then stops after the step running now:
  nothing is submitted after it), its own Site Bidder window is closed, the browser window is minimized (option) and the window is
  done for the day. As in Auto-bid, every link's tab is closed when it moves on, drafts' too.
- **Stop** on a scheduled Auto-bid (here or in Job Finder) skips the rest of that window.
- The Auto-bid area of the panel shows the schedule, what it does now and the next window.

## How Fill types (like a person)

With **Settings → Bid like a human** on (the default), Fill works field by field the way you
would ([`lib/human.js`](lib/human.js)), on every site:

- it **clicks** the field (pointer moves over it, presses, focuses, releases),
- then **types** the answer one character at a time (key down, the character, key up), or
  **picks** the option of a dropdown, or clicks the checkbox / radio,
- on a **calendar** it chooses the date: a date box gets the answer's date, a date picker's text
  box gets the date typed in the format it shows (MM/DD/YYYY when it doesn't say) and the day
  clicked in the calendar that opens. When the answer isn't a date ("after my notice period"),
  it chooses one two weeks from today (a weekday); "Immediately" is today, "2 weeks" two weeks out.
  Whether a box is a calendar is decided by the field (`type="date"`, a date format shown, a
  calendar it opens, a date-picker widget, read-only); a plain text box whose question mentions a
  date ("What date are you available to start?") is typed the answer as written,
- then leaves the field (blur), so the page validates it.

When you click Fill, the side panel has the keyboard focus, not the page, so the page would get
no focus events and some fields ignored their value. While Fill runs, the page is made to act
focused (DevTools focus emulation): Chrome shows "Site Bidder started debugging this browser"
for that moment. If Chrome refuses it, the focus events are sent by the page script instead.
Long text (a cover letter) is typed faster than short answers, still key by key.

With **Bid like a human** off, Fill puts the values in directly, as before (faster, no
"started debugging" bar). **Settings** (bottom of the panel) also has the dark / light mode switch.

## Remote view (control from Job Finder)

Job Finder's **Devices → Remote view** shows this computer's Chrome tab live in a window on the
Job Finder computer and controls it (mouse, keyboard, open URL, tabs). Its **Site Bidder
control** (on each device's card in Devices) shows what this panel is doing and runs its buttons.
Turn it on here once: **App connection → Allow remote control from Job Finder** (after
Connect). The line under it says whether it is connected. The background worker
([`lib/remote.js`](lib/remote.js)) then keeps a WebSocket to Job Finder open by itself, also with
the side panel closed and after Chrome restarts, and reconnects after network drops.

- While Job Finder watches, Chrome shows "Site Bidder started debugging this browser" (the
  `debugger` permission: Chrome asks for it when you install or update to 1.2). Cancel on that
  bar stops the view.
- **Site Bidder control** (Job Finder → Devices, 1.18+): this panel sends its state over the same
  connection — the job site, the job and its steps (grabbed, resume, written / answered, filled,
  draft / applied, match score, status line), the project link and Auto-bid with its log — and
  Job Finder runs its buttons here: Detect site, Grab job, Generate resume, Write / Answer, Fill
  on page, Mark applied, Write email, Next / Skip link, Start / Stop auto-bid, and Open URL (a new
  tab in front). Their questions are asked in Job Finder. It also shows and changes this panel's
  settings ([`lib/bidsettings.js`](lib/bidsettings.js), saved even with the panel closed; an open
  panel shows the change at once): **auto** — the After Grab steps (their minimum match is Job Finder's
  *Minimum match to bid*, Resumes → Job match conditions), the next
  link after Applied, Auto-bid's wait and max — and **manual** — AI answers, attaching the resume
  and its format, Bid like a human, the email's attachment, filling emailed codes. "Attach my
  resume" on the form is now remembered too. Leave this panel open (in the window
  used last when there are several), and click **Grab job** here once so it may read pages.
- Chrome stops drawing tabs of a covered window or a locked screen; see the desktop app README
  for the Chrome flags that keep it drawing.

## Install

1. Start the desktop app: `cd desktop-app && npm install && npm start`.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose
   this `site-extension` folder.
3. Pin the extension and click its icon to open the side panel.
4. Sign in to Work at a Startup and LinkedIn in Chrome (their Apply dialogs need it). Greenhouse, External Greenhouse, Ashby, Rippling, TalentGlade, Gem, Lever, JobDiva, Workable, SmartRecruiters and Careers Page need no sign-in; Dice needs it to apply. Workday: Scrape questions creates the account (or signs in) on each company's Workday itself. ADP: Scrape questions signs in with your name, email and phone and the code ADP emails (Mail Box needed).

The panel connects to `http://127.0.0.1:8787`. To use another address, open **App
connection** at the bottom of the panel. Needs Chrome 116 or later. There is no build step.

## Adding a job site

Everything about a site is in its own file, `lib/sites/<id>.js` (its entry of `SITES` is the default export; [`lib/sites/index.js`](lib/sites/index.js) lists them). The
entry only says how each step is done on the site's pages; [`lib/flow.js`](lib/flow.js) runs the
steps the same way for every site, and the panel, the Email card, the draft and Applied need no changes.

| Key | What it is |
| --- | --- |
| `id`, `name`, `home` | key, name in the panel, home page (its domain is the site's) |
| `match(url)` | true for the site's job pages (and its form's pages) |
| `jobKey(url)` | optional: the job's key (`""` when the URL is not one of its jobs), so its job page, form and tabs count as one job |
| `jobHint`, `formHint`, `applyHint` | shown when the tab is not a job page; where the form is (step 3's first line); what to do after filling |
| `readJob()` | **Grab job**: runs in the job page (MAIN world, must be self-contained); returns `{ ok, error, url, jobTitle, company, jobDesc, details, extra }`. `null`: the generic reader (Other) |
| `grabNote(r)` | optional: a note on the grabbed job for the status line |
| `questions` | **Scrape questions**: `"page"` — `readJob()` also returns the form's questions (`form`, `resumeUpload`), answered by the app (`/api/site/answers`); `"steps"` — the generic reader reads one step of the form at a time, only inside `formRoot` (`{ selectors, text }`) when set; `"none"` — no form questions |
| `openForm(root, account)` | optional (MAIN world): opens the application before its questions are read (LinkedIn's Easy Apply). One action per call with `{ ok, again: true }` (Workday): called again until the form is open |
| `account` | optional `{ password }`: the site makes you sign up (Workday); `openForm` gets `{ email, password }` (the resume's email). `{ contact: true }`: it signs you in with your details (ADP); `openForm` gets `{ email, firstName, lastName, phone }` and may return `{ verifyCode: true }` (the panel puts the emailed code in and calls it again) |
| `submitForm(root, mode)` | optional (MAIN world): the site's own Submit when the generic one can't reach its button (SmartRecruiters: inside shadow DOM). `"submit"` clicks it and waits for the confirmation (`{ ok, clicked, already?, error? }`); `"state"`: `{ ok }` when the confirmation shows |
| `learn(r)` | optional (runs in the panel): gets `readJob()`'s result; a site whose job page and form have different ids (SmartRecruiters) remembers they are one job, for `jobKey` |
| `history` | optional (`"page"`): the form takes the resume's jobs and schools as entries (Careers Page's Experience and Education); `fill` also gets `form.history` (`{ work, education }`, from Job Finder's `/api/fill/history`) |
| `steps(root, action, want)` | optional (`"steps"`, MAIN world): a form of several pages with Save and Continue (Workday). `"state"`, `"add"` (entries per section before Scrape), `"next"`; after a Fill with nothing required left empty the panel goes on to the next step until Review |
| `write` | `[{ id, label, rows, maxChars, instructions }]`: text AI writes for the site (`[]` for none); `instructions` tell the model how it should read |
| `fill(values, labels, form)` | **Fill** (`"page"`, `"none"`): runs in the job page (MAIN world); puts the `write` text and the form answers (and the resume) into the site's form (never submits); returns `{ ok, error, filled, failed, opened, attached }`. `"steps"` sites use the generic filler |

## Files

```
manifest.json   MV3 manifest (side panel; host access to 127.0.0.1/localhost only; debugger for Remote view and Fill's focus, tabs)
background.js   opens the side panel when you click the toolbar icon; starts Remote view
lib/remote.js   Remote view: WebSocket to Job Finder, tab streaming (screencast) and input
sidepanel.*     the panel: one view and the same steps for every site (job, resume, apply, email, log the bid)
lib/flow.js     the steps (grab, scrape, fill, the answers kept for the bid), done the same way for every site
lib/sites/      the job sites, one file each: how each reads its job, reads its questions and fills them (and the Other entry)
lib/other.js    the generic reader / filler: grab any page, scrape and fill a form one step at a time (with the app)
lib/page.js     Other's generic page reader / form filler, run in the tab
lib/human.js    human-like input for Fill: click, type key by key, pick, choose a date; the page kept focused
lib/api.js      client for the Job Finder desktop app (extension key "sites")
lib/mailbox.js  Mail Box through Job Finder: send the email, wait for a verification code, fill it on the page
styles.css, theme.js   look and dark/light mode (the source of the copies in link-scraper and mail-extension;
                       after changing them or lib/sites/, run scripts/sync-shared.mjs)
```
