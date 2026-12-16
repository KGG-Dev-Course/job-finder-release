// Toptal (https://www.toptal.com/resume/portal/job-search).
//
// The jobs are cards in a list on the left, a page at a time (Previous / 1 2 3 … / Next below
// it). Clicking a card shows the job on the right, without changing the address. There,
// "Apply on Company Site" is a button that opens the job's post: content/toptal-page.js catches
// that address instead (no tab is opened). The card's thumbs-down button (Hide, right of the
// bookmark) takes the job out of the list.
//
// A job has no address of its own on Toptal, so a job is known by its post's address (a job
// without one by its title, company and location).
//
// The class names are Tailwind's (they say how it looks, not what it is), so the elements are
// found by their roles, labels and texts.
(() => {
  const { register, click, text, connected, Stopped } = globalThis.JLS;

  const MAX_FAILURES = 3; // in a row
  const JOB_GAP_MS = 500; // a short settle of the list before the next job

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const list = () => $('ul[role="listbox"][aria-label*="job" i]') || $('ul[role="listbox"]');
  /** The cards (the <li> of each job) in the page, in the order of the list. */
  const cards = () => {
    const root = list();
    return root ? $$(":scope > li", root).filter((li) => $('[role="option"]', li)) : [];
  };
  const option = (card) => $('[role="option"]', card);
  const hideButton = (root) => $('button[aria-label^="Hide " i]', root);

  /** Title, company and location of a card: its first line, then "Company<br>Location". */
  function readCard(card) {
    const box = option(card);
    const title = text($("p", box));
    const lines = $$("p", box).find((p) => $("br", p));
    const parts = lines
      ? lines.innerHTML.split(/<br\s*\/?>/i).map((html) => {
          const div = document.createElement("div");
          div.innerHTML = html;
          return text(div);
        })
      : [];
    const [company = "", location = ""] = parts;
    return { title, company, location, posted: "" };
  }
  const keyOf = (j) => [j.title, j.company, j.location].map((s) => s.toLowerCase()).join("|");

  /* ---------- the job shown on the right ---------- */

  const details = () => $('[data-sentry-component="JobDetails"]') || applyButton()?.closest("div:has(h3)") || null;
  const header = () => $('[data-sentry-component="JobDescriptionHeader"]', details() || document);
  const detailTitle = () => text($("p", header() || document.createElement("div")));
  const applyButton = () => $$("button, a").find((b) => /^apply on company site$/i.test(text(b)));
  /** The link next to the company's name, in the job's header. */
  const companyLink = () => $$("a[href]", header() || document.createElement("div")).find((a) => /^https?:/i.test(a.href))?.href || "";
  /** What the job on the right looks like now (to see when another job is shown). */
  const detailSignature = () => (header() ? `${text(header())}|${companyLink()}` : "");

  /** Show this job on the right. Throws when it isn't shown. */
  async function show(run, card, job) {
    const before = detailSignature();
    const box = option(card);
    card.scrollIntoView({ block: "center" });
    await run.sleep(200);
    click(box);
    const shown = () =>
      card.isConnected && option(card)?.getAttribute("aria-selected") === "true" && detailTitle() === job.title;
    if (!(await run.waitFor(shown, 15000))) throw new Error("its details did not show");
    // The same title as the job shown before (it happens): give it time to change.
    if (detailSignature() === before) await run.waitFor(() => detailSignature() !== before, 2000);
    await run.sleep(300);
  }

  /** Close what the page opened over the list (a dialog after Apply, a menu). */
  async function dismiss(run) {
    for (let i = 0; i < 3 && $('[role="dialog"], [role="alertdialog"]'); i++) {
      const target = $('[role="dialog"], [role="alertdialog"]');
      const init = { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true };
      target.dispatchEvent(new KeyboardEvent("keydown", init));
      document.dispatchEvent(new KeyboardEvent("keydown", init));
      await run.waitFor(() => !target.isConnected || target.getAttribute("data-state") === "closed", 1500);
    }
  }

  /** The address "Apply on Company Site" opens ("" when the job has no such button). */
  async function applyLink(run) {
    const button = await run.waitFor(applyButton, 3000);
    if (!button) return "";
    if (button.matches("a[href]") && /^https?:/i.test(button.href)) return button.href;
    let caught = "";
    const listen = (e) => (caught = String(e.detail || ""));
    document.addEventListener("jls:apply-url", listen);
    try {
      document.dispatchEvent(new CustomEvent("jls:arm"));
      click(button);
      await run.waitFor(() => caught, 8000);
    } finally {
      document.dispatchEvent(new CustomEvent("jls:disarm"));
      document.removeEventListener("jls:apply-url", listen);
    }
    await run.sleep(300);
    await dismiss(run);
    if (caught) return caught;
    // Nothing was opened: the link in the job's header is the post too.
    const link = companyLink();
    if (link) return link;
    throw new Error("Apply on Company Site opened no address");
  }

  /* ---------- Hide (thumbs down) ---------- */

  /** Hide the job with its card's thumbs-down button. Throws when it stays in the list. */
  async function hide(run, card) {
    if (!card.isConnected) throw new Error("its card is no longer in the list");
    const button = hideButton(card) || hideButton(details() || document);
    if (!button) throw new Error("it has no Hide button");
    card.scrollIntoView({ block: "center" });
    await run.sleep(200);
    click(button);
    const gone = () => !card.isConnected || !hideButton(card) || button.getAttribute("aria-pressed") === "true";
    if (!(await run.waitFor(gone, 10000))) throw new Error("Hide had no effect");
    await run.sleep(300);
    await dismiss(run);
  }

  /* ---------- the list ---------- */

  // Below the list: Previous, the page numbers ("Page 2 of 666"), Next (made "invisible" on the
  // last page, like Previous on the first).
  const pager = () =>
    $('nav[aria-label*="pages" i]') || $('[data-sentry-component="JobPagination"]') || $('nav:has(button[aria-label^="Page " i])');
  const inPager = (sel) => $$(sel, pager() || document.createElement("div"));
  const usable = (b) => b && !b.disabled && b.getAttribute("aria-disabled") !== "true" && !b.classList.contains("invisible");
  /** The page shown (its number), 0 when there is no pager. */
  const currentPage = () => {
    const b = inPager('[aria-current="page"]')[0];
    return b ? Number(text(b)) || Number(/page (\d+)/i.exec(b.getAttribute("aria-label") || "")?.[1]) || 0 : 0;
  };
  /** How many pages there are ("Page 1 of 666"), 0 when unknown. */
  const pageCount = () =>
    Math.max(0, ...inPager('button[aria-label*=" of " i]').map((b) => Number(/ of (\d+)/i.exec(b.getAttribute("aria-label"))?.[1]) || 0));
  /** Next, else the button of the page after this one. */
  const nextButton = () => {
    const next = inPager("button, a").find((b) => /^next( page)?$/i.test(text(b) || b.getAttribute("aria-label") || ""));
    if (usable(next)) return next;
    const page = currentPage();
    if (!page) return null;
    const after = inPager(`button[aria-label^="Page ${page + 1} of" i]`)[0];
    return usable(after) ? after : null;
  };
  /** The jobs in the list now (to see when another page is shown). */
  const listSignature = () => cards().map((c) => keyOf(readCard(c))).join("\n");

  /** Go to the next page of jobs. False when there is none; throws when it doesn't load. */
  async function nextPage(run, find) {
    // When Hide emptied the list, the pager can take a moment to come back.
    let next = nextButton() || (await run.waitFor(nextButton, cards().length ? 1500 : 6000));
    if (!next) return false;
    const page = currentPage();
    const total = pageCount();
    if (page && total && page >= total) return false;
    const before = listSignature();
    const moved = () => (currentPage() !== page || listSignature() !== before) && find();
    await run.say(`Going to page ${page ? page + 1 : "next"}${total ? ` of ${total}` : ""}…`);
    for (let attempt = 0; attempt < 3; attempt++) {
      next = nextButton() || next;
      if (!next.isConnected) break;
      next.scrollIntoView({ block: "center" });
      await run.sleep(300);
      // The synthetic event sequence first, the element's own click() if the page ignored it.
      if (attempt === 0) click(next);
      else next.click();
      if (await run.waitFor(moved, attempt === 0 ? 8000 : 12000)) {
        // The list starts again at its top.
        const scroller = list()?.closest('[class*="overflow"]');
        if (scroller) scroller.scrollTop = 0;
        else window.scrollTo(0, 0);
        await run.sleep(800);
        return true;
      }
      // The page did change, but its jobs are all ones seen already: try the page after.
      if (currentPage() !== page && !find()) return nextPage(run, find);
    }
    throw new Error(`Page ${page ? page + 1 : "after this one"} of the jobs did not load. Reload the page and press Start again.`);
  }

  /** The next card to handle: on this page (it can fill up again after Hide), else the next page. */
  async function nextCard(run, handled) {
    const find = () => cards().find((c) => !handled.has(c));
    let card = find();
    if (card) return card;
    // Hidden jobs may be replaced by the next ones.
    card = await run.waitFor(find, 2500);
    if (card) return card;
    if (!(await nextPage(run, find))) return null;
    return find() || (await run.waitFor(find, 5000));
  }

  register("toptal", async (run) => {
    await dismiss(run);
    if (!(await run.waitFor(() => cards().length, 15000)))
      throw new Error("No jobs in this page. Open the Toptal job search page, signed in, and press Start again.");

    const known = new Map((await run.jobs()).map((j) => [j.id, j]));
    // The cards seen in this run (a card the page reuses for another job is that job's).
    const seenAs = new WeakMap();
    const handled = { has: (c) => seenAs.get(c) === keyOf(readCard(c)), add: (c) => seenAs.set(c, keyOf(readCard(c))), delete: (c) => seenAs.delete(c) };
    let failures = 0;

    while (true) {
      const card = await nextCard(run, handled);
      if (!card) return "Done: no more jobs in the list.";
      handled.add(card);
      const seen = readCard(card);
      const name = seen.company ? `${seen.title} (${seen.company})` : seen.title || "a job";
      try {
        await run.say(`Opening ${name}`);
        await show(run, card, seen);
        const link = await applyLink(run);
        const id = link ? `link:${link}` : `job:${keyOf(seen)}`;
        // Scraped before (still in the list): only its mark is missing.
        let job = known.get(id);
        if (!job) {
          // No page of its own: Job Finder would take one page for all as the same job.
          job = { id, ...seen, link, page: "", marked: false };
          // Saved before it is hidden: a hidden job doesn't come back.
          await run.saveJob(job);
          known.set(id, job);
          await run.count(link ? "scraped" : "noLink");
        }
        // Every scraped job is hidden, so it leaves the list.
        await run.say(`Hiding ${name}`);
        await hide(run, card);
        await run.saveJob({ id, marked: true });
        known.set(id, { ...job, marked: true });
        await run.count("marked");
        // Its page is read, then it is sent, scored, kept or deleted before the next job is taken
        // (not again for a job a run before already did).
        if (!job.outcome) await run.process(job, name);
        failures = 0;
      } catch (e) {
        if (e instanceof Stopped || !connected()) throw e;
        // The internet went away: after Resume, this job again (not a problem of the job).
        if (await run.networkLost()) {
          handled.delete(card);
          await dismiss(run);
          continue;
        }
        failures++;
        await run.problem(`${name}: ${e.message}`, location.href);
        if (failures >= MAX_FAILURES)
          throw new Error(`Stopped after ${MAX_FAILURES} problems in a row (the last one: ${e.message}). Reload the page and press Start again.`);
        await dismiss(run);
      }
      if (run.full()) return run.doneMessage();
      await run.sleep(JOB_GAP_MS);
    }
  });
})();
