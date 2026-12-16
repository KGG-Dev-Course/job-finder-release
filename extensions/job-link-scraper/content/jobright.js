// Jobright (https://jobright.ai/jobs/recommend).
//
// The list is virtual: only the cards around the visible part are in the page, and more jobs
// load when its end is reached. Clicking a card opens the job's detail over the list (the
// address becomes /jobs/info/<id>, without a page load). There, "Original Job Post" is a link
// to the job's own post with ?jr_id=<id> added. Closing the detail shows the list again, and
// the card's ⋯ menu has "Already Applied": the card then fades out and leaves the list.
//
// The class names end in a hash that changes with Jobright's releases (index_origin__e6tHu),
// so they are matched by their readable part only.
(() => {
  const { register, click, text, connected, Stopped } = globalThis.JLS;

  const CARD = ".job-card-flag-classname[id]";
  const MAX_FAILURES = 3; // in a row
  const JOB_GAP_MS = 500; // a short settle of the list before the next job

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const listRoot = () => $("[data-newuser-touring-list]") || $('[class*="jobs-list-scrollable"]');
  const scroller = () => document.getElementById("jobs-page-main-content") || document.scrollingElement;
  const isFading = (card) => /job-card-fading-out/.test(card.className);

  /** The cards in the page, in the order of the list. */
  function cards() {
    const root = listRoot();
    if (!root) return [];
    const index = (c) => Number(c.closest("[data-index]")?.dataset.index ?? 0);
    return $$(CARD, root).sort((a, b) => index(a) - index(b));
  }
  const cardOf = (id) => cards().find((c) => c.id === id);

  function readCard(card) {
    return {
      id: card.id,
      title: text($('[class*="index_job-title"]', card)),
      company: text($('[class*="index_company-name"]', card)),
      location: text($('[class*="primary-location"]', card)),
      posted: text($('[class*="publish-time"]', card)),
      page: `https://jobright.ai/jobs/info/${card.id}`,
    };
  }

  /* ---------- detail ---------- */

  const closeButton = () => $('button[id*="job-detail-close-button"]');
  const detailOpen = () => !!closeButton() || location.pathname.startsWith("/jobs/info/");
  const jrId = (href) => /[?&]jr_id=([^&#]*)/.exec(href)?.[1];

  /** The address without the jr_id parameter Jobright adds (nothing else is changed). */
  const cleanLink = (href) => href.replace(/([?&])jr_id=[^&#]*(&)?/, (_, sep, more) => (more ? sep : ""));

  /** The "Original Job Post" link of this job (never the one of a job shown before it). */
  function originalLink(id) {
    const a = $$("a[href]").find((el) => jrId(el.href) === id && /^original job post$/i.test(text(el)));
    return a ? cleanLink(a.href) : "";
  }

  /** True when the detail shows this job (its link may still be missing: not all jobs have one). */
  const detailShows = (id) =>
    location.pathname === `/jobs/info/${id}` && !!$(`[data-time-filter-job="${id}"]`);

  /** Close a dialog Jobright opens after Original Job Post was clicked (e.g. "Did you apply?"). */
  async function dismissDialogs(run) {
    const open = () => $$(".ant-modal-wrap").filter((w) => w.offsetParent !== null || getComputedStyle(w).display !== "none");
    for (let i = 0; i < 3 && open().length; i++) {
      const close = $(".ant-modal-close", open()[0]);
      if (!close) return;
      click(close);
      await run.waitFor(() => !open().length, 2000);
    }
  }

  async function closeDetail(run) {
    if (!detailOpen()) return;
    const closed = (ms) => run.waitFor(() => !detailOpen(), ms);
    const button = closeButton();
    if (button) {
      click(button);
      if (await closed(5000)) return;
    }
    history.back();
    if (!(await closed(5000))) throw new Error("Could not close the job's detail. Close it and press Start again.");
  }

  /** Open the job and read its link ("" when it has none). Throws when the detail doesn't open. */
  async function scrape(run, card) {
    const { id } = card;
    const anchor = $(`a[href*="/jobs/info/${id}"]`, card);
    if (!anchor) throw new Error("its card has no link to the job");
    click(anchor);
    const seen = await run.waitFor(() => originalLink(id) || (detailShows(id) && "open"), 15000);
    if (!seen) throw new Error("its detail did not open");
    if (seen !== "open") return seen;
    // The detail is there without the link: give it time to arrive.
    return (await run.waitFor(() => originalLink(id), 5000)) || "";
  }

  /* ---------- Already Applied ---------- */

  const openMenus = () =>
    $$(".ant-dropdown").filter((d) => !d.classList.contains("ant-dropdown-hidden") && !/-leave\b/.test(d.className));

  const appliedItem = (menu) =>
    $$('li[role="menuitem"]', menu).find((li) => /^already applied$/i.test(text(li)));

  /** Mark the job with its card's menu. Throws when the card doesn't leave the list. */
  async function markApplied(run, id) {
    const card = await run.waitFor(() => cardOf(id), 5000);
    if (!card) throw new Error("its card is no longer in the list");
    card.scrollIntoView({ block: "center" });
    await run.sleep(200);

    // The menus are drawn at the end of the page, so one can't be matched to its card: no other
    // may be open (it would mark another job), and only one that opens now counts.
    if (openMenus().length) {
      click(document.body);
      await run.waitFor(() => !openMenus().length, 2000);
    }
    const triggers = [
      $('[class*="job-more-button"] .ant-dropdown-trigger, [class*="job-more-button"] svg', card),
      $('button[id*="not-interest-button"]', card), // its menu has Already Applied too
    ].filter(Boolean);
    let item = null;
    for (const trigger of triggers) {
      const before = new Set(openMenus());
      click(trigger);
      item = await run.waitFor(() => {
        const opened = openMenus().filter((m) => !before.has(m) && appliedItem(m));
        return opened.length === 1 ? appliedItem(opened[0]) : null;
      }, 3000);
      if (item) break;
    }
    if (!item) throw new Error("its menu with Already Applied did not open");
    click(item);

    if (!(await run.waitFor(() => !card.isConnected || isFading(card), 10000)))
      throw new Error("Already Applied had no effect");
    if (await run.waitFor(() => !card.isConnected, 2000)) return;
    // Jobright removes the card at the end of its fade-out; that event can get lost.
    card.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true, propertyName: "opacity" }));
    await run.waitFor(() => !card.isConnected, 2000);
  }

  /* ---------- the list ---------- */

  /** The next card to handle, scrolling (which loads more jobs) until there is one. */
  async function nextCard(run, handled) {
    const find = () => cards().find((c) => !handled.has(c.id) && !isFading(c));
    for (let tries = 0; tries < 3; ) {
      const card = find();
      if (card) return card;
      const box = scroller();
      const top = box.scrollTop;
      box.scrollTop = top + Math.max(300, box.clientHeight * 0.8);
      await run.sleep(400);
      if (find() || box.scrollTop > top + 1) continue; // not at the end yet
      if ($('[class*="no-more-content"], [class*="empty-list-hint"]')) return null;
      await run.say("Loading more jobs…");
      box.scrollTop = Math.max(0, box.scrollTop - 400);
      await run.sleep(300);
      const height = box.scrollHeight;
      box.scrollTop = height;
      if (!(await run.waitFor(() => find() || scroller().scrollHeight > height + 100, 8000))) tries++;
    }
    return null;
  }

  register("jobright", async (run) => {
    await closeDetail(run);
    if (!(await run.waitFor(() => cards().length, 10000)))
      throw new Error("No jobs in this page. Open the Jobright recommended jobs page, signed in, and press Start again.");
    scroller().scrollTop = 0;
    await run.sleep(500);

    const known = new Map((await run.jobs()).map((j) => [j.id, j]));
    const handled = new Set();
    let failures = 0;

    while (true) {
      const card = await nextCard(run, handled);
      if (!card) return "Done: no more jobs in the list.";
      const seen = readCard(card);
      const before = known.get(seen.id);
      handled.add(seen.id);

      const name = seen.company ? `${seen.title} (${seen.company})` : seen.title || seen.id;
      try {
        // Scraped before (still in the list): only its mark (and maybe its handling) is missing.
        let job = before;
        let done = !!job?.outcome;
        if (!job) {
          await run.say(`Opening ${name}`);
          card.scrollIntoView({ block: "center" });
          await run.sleep(200);
          job = { ...seen, link: await scrape(run, card), marked: false };
          // Saved before it is marked: a marked job doesn't come back.
          await run.saveJob(job);
          known.set(job.id, job);
          await run.count(job.link ? "scraped" : "noLink");
          // While its detail is open: Original Job Post is clicked, its real page read in front, then
          // the job is sent to Job Finder, scored, kept or deleted.
          await run.process(job, name);
          done = true;
          known.set(job.id, { ...job, outcome: true });
          await dismissDialogs(run);
          await closeDetail(run);
        }
        // Every scraped job is marked, so it leaves the list.
        await run.say(`Marking ${name}`);
        await markApplied(run, job.id);
        await run.saveJob({ id: job.id, marked: true });
        await run.count("marked");
        // A job of a run before that was not handled (its real page is opened by its address).
        if (!done) await run.process(job, name);
        failures = 0;
      } catch (e) {
        if (e instanceof Stopped || !connected()) throw e;
        // The internet went away: after Resume, this job again (not a problem of the job).
        if (await run.networkLost()) {
          handled.delete(seen.id);
          await dismissDialogs(run);
          await closeDetail(run);
          continue;
        }
        failures++;
        await run.problem(`${name}: ${e.message}`, seen.page);
        if (failures >= MAX_FAILURES)
          throw new Error(`Stopped after ${MAX_FAILURES} problems in a row (the last one: ${e.message}). Reload the page and press Start again.`);
        await dismissDialogs(run);
        await closeDetail(run);
      }
      // The last job is marked by now.
      if (run.full()) return run.doneMessage();
      await run.sleep(JOB_GAP_MS);
    }
  });
})();
