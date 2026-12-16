// Runs inside the job site's tab (injected by the panel when you press Start). Shared by every
// site: the run's state, saving the links, waiting, pausing and stopping. The site's own
// script calls JLS.register(id, run).
//
// The links are saved in chrome.storage.local as they are found ("jobs:<site>"), and so is the
// state of the run ("run:<site>"); the panel only shows them, so it can be closed meanwhile.
(() => {
  if (globalThis.JLS) return; // already in this page

  class Stopped extends Error {}

  const PROCESS_MS = 240000; // the longest a job's reading, scoring and keeping is waited for
  const OFFLINE_TEXT = "No internet connection: the scrape waits here. Press Resume once you are connected again, or Stop.";

  /** True when the job site answers (the internet is there); a tab that is offline doesn't try. */
  async function reachable() {
    if (!navigator.onLine) return false;
    try {
      await fetch(location.origin, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(8000) });
      return true;
    } catch {
      return false;
    }
  }

  /** What the background worker did with a job (background.js processJob): its counter and words. */
  const RESULTS = {
    added: ["added", (r) => `added to Job Finder (match ${r.score ?? "–"})${r.replaced ? `, replacing ${r.replaced} lower scored job${r.replaced > 1 ? "s" : ""} of the same company` : ""}`],
    low: ["low", (r) => `match ${r.score ?? "–"}, below the minimum: deleted from Job Finder`],
    weaker: ["low", (r) => `match ${r.score ?? "–"}, not above the same company's job in Job Finder (match ${r.best ?? "–"}): deleted`],
    empty: ["empty", (r) => `no content on its job page (${r.reason}); not sent`],
    other: ["other", () => "not a job site this extension reads; kept for the CSV"],
    blocked: ["other", (r) => `${r.site || "its job site"} ${r.reason === "off" ? "is turned off in Job Finder" : "is not allowed for Job Link Scraper on this device"}; kept for the CSV`],
    bid: ["known", () => "already bid on in Job Finder"],
    duplicate: ["known", () => "already in Job Finder's Project links"],
    invalid: ["failed", () => "Job Finder says its link is not a web address"],
  };

  const sites = {};
  let current = null; // the run in progress

  const jobsKey = (site) => `jobs:${site}`;
  const runKey = (site) => `run:${site}`;

  /** False once the extension was reloaded or removed: this script must then stop. */
  const connected = () => !!chrome.runtime?.id;

  function createRun(site, tabId, options) {
    // Resume: a run that ended resumably (its page was loaded again while it waited for the
    // connection…) goes on with its counts and problems.
    const before = options.resume?.site === site ? options.resume : null;
    const state = {
      site,
      tabId,
      state: "running", // running | paused | held | done | stopped | error
      message: before ? "Resuming…" : "Starting…",
      // The run is done after this many links added to Job Finder (0: no limit).
      limit: options.max || 0,
      // The schedule window that started it (lib/scheduler.js), kept when it is resumed.
      sched: options.sched || before?.sched || null,
      counts: { scraped: 0, added: 0, low: 0, empty: 0, known: 0, other: 0, noLink: 0, marked: 0, failed: 0, ...(before?.counts || {}) },
      problems: Array.isArray(before?.problems) ? before.problems.slice(-50) : [],
      startedAt: Date.now(),
    };
    let stopRequested = false;
    let stopMessage = ""; // why it was stopped (the schedule's end), else "Stopped."
    let resumeRequested = false;

    const save = () => (connected() ? chrome.storage.local.set({ [runKey(site)]: state }) : undefined);
    const check = () => {
      if (stopRequested || !connected()) throw new Stopped(stopMessage);
    };

    /**
     * The connection was lost (`why`: "offline" — the internet, "app" — Job Finder): the run waits
     * where it is until Resume (in the panel or Job Finder) or Stop. Throws Stopped on Stop.
     */
    async function hold(message, why) {
      state.state = "held";
      state.held = why;
      state.message = message;
      resumeRequested = false;
      await save();
      while (!resumeRequested) {
        await new Promise((r) => setTimeout(r, 400));
        check();
      }
      resumeRequested = false;
      state.state = "running";
      delete state.held;
      state.message = "Resuming…";
      await save();
    }

    /** Throws when the run was stopped; waits while offline or the tab is hidden. Returns the ms paused. */
    async function gate() {
      check();
      let held = 0;
      if (!navigator.onLine) {
        const from = Date.now();
        await hold(OFFLINE_TEXT, "offline");
        held = Date.now() - from;
      }
      if (!document.hidden) return held;
      // Chrome slows hidden tabs down and doesn't draw them, so the page stops responding.
      const from = Date.now();
      state.state = "paused";
      await save();
      while (document.hidden) {
        await new Promise((r) => setTimeout(r, 500));
        check();
      }
      state.state = "running";
      await save();
      return held + Date.now() - from;
    }

    async function sleep(ms) {
      let end = Date.now() + ms;
      while (true) {
        end += await gate();
        const left = end - Date.now();
        if (left <= 0) return;
        await new Promise((r) => setTimeout(r, Math.min(left, 150)));
      }
    }

    /** The first truthy value of test(), or null after `ms` (time paused doesn't count). */
    async function waitFor(test, ms) {
      let end = Date.now() + ms;
      while (true) {
        end += await gate();
        const value = test();
        if (value) return value;
        if (Date.now() >= end) return null;
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    return {
      state,
      options,
      save,
      sleep,
      waitFor,
      stop(message = "") {
        stopMessage = String(message || "");
        stopRequested = true;
      },
      resume() {
        resumeRequested = true;
      },
      setLimit(max) {
        state.limit = Math.max(0, Math.ceil(Number(max) || 0));
        return save();
      },
      /**
       * After a failure: when the internet is gone, wait for Resume (true: try again), else false (a
       * real problem). Throws Stopped on Stop.
       */
      async networkLost() {
        if (await reachable()) return false;
        await hold(OFFLINE_TEXT, "offline");
        return true;
      },
      /** True once the run has as many jobs added to Job Finder as it was asked for. */
      full: () => state.limit > 0 && state.counts.added >= state.limit,
      /** "Done: …" for a run that reached its limit. */
      doneMessage() {
        const n = state.limit;
        return `Done: ${n} ${n === 1 ? "job" : "jobs"} added to Job Finder.`;
      },
      async say(message) {
        state.message = message;
        await save();
      },
      async count(name) {
        state.counts[name]++;
        await save();
      },
      /** A job that could not be handled; shown in the panel (the last 50). */
      async problem(text, url) {
        state.counts.failed++;
        state.problems = [...state.problems, { text, url }].slice(-50);
        await save();
      },
      async jobs() {
        return (await chrome.storage.local.get(jobsKey(site)))[jobsKey(site)] || [];
      },
      /**
       * Hand a saved job to the background worker and wait until it is done with it: its page read
       * (no content: nothing sent), sent to Job Finder as a draft, scored by Job Finder, then kept
       * or deleted by the minimum score. Only then the scrape takes the next job; Stop still works
       * meanwhile. The outcome is saved with the job, so it is not done twice. When Job Finder or the
       * internet can't be reached, the run is held (it waits for Resume or Stop) and the same job is
       * tried again. Throws an Error when the job could not be handled.
       */
      async process(job, name) {
        while (true) {
          const r = await this.processOnce(job, name);
          // The connection was lost: wait for Resume, then the same job again.
          if (r?.offline || (r?.error && !(await reachable()))) {
            await hold(OFFLINE_TEXT, "offline");
            continue;
          }
          if (r?.appDown) {
            await hold(`Job Finder connection lost: ${r.appDown} The scrape waits here: press Resume once it is back, or Stop.`, "app");
            continue;
          }
          if (r?.error) throw new Error(r.error);
          const known = RESULTS[r?.result];
          if (!job || !known) return r;
          const [counter, words] = known;
          await this.saveJob({ id: job.id, outcome: { result: r.result, score: r.score ?? null } });
          if (counter === "failed") return this.problem(`${name}: ${words(r)}.`, job.page || job.link);
          await this.count(counter);
          await this.say(`${name}: ${words(r)}${r.scoreError ? ` (${r.scoreError})` : ""}.`);
          return r;
        }
      },
      /** One try of process(): the worker's answer ({ appDown }, { offline }, { error }, { result… }). */
      async processOnce(job, name) {
        await gate();
        await this.say(job?.link ? `Reading the job page of ${name}…` : "Checking Job Finder…");
        let stopWatch = 0;
        const from = Date.now();
        const stopped = new Promise((resolve, reject) => {
          stopWatch = setInterval(() => {
            if (stopRequested || !connected()) reject(new Stopped(stopMessage));
            // The worker gives up on a job page after 100 s (lib/page.js): never wait for ever.
            else if (Date.now() - from > PROCESS_MS) resolve({ error: "no answer from the extension in time" });
          }, 300);
        });
        let r;
        try {
          r = await Promise.race([chrome.runtime.sendMessage({ type: "jls:process", site, job }), stopped]);
        } catch (e) {
          if (e instanceof Stopped || !connected()) throw new Stopped(stopMessage);
          r = { error: e?.message || String(e) };
        } finally {
          clearInterval(stopWatch);
        }
        if (stopRequested || r?.stopped) throw new Stopped(stopMessage);
        return r;
      },
      /** Add a job, or update the one with the same id. */
      async saveJob(job) {
        const jobs = await this.jobs();
        const i = jobs.findIndex((j) => j.id === job.id);
        if (i >= 0) jobs[i] = { ...jobs[i], ...job };
        else jobs.push({ at: Date.now(), ...job });
        await chrome.storage.local.set({ [jobsKey(site)]: jobs });
      },
    };
  }

  async function start({ site, tabId, options }) {
    const run = (current = createRun(site, tabId, options));
    const { state } = run;
    try {
      await run.save();
      await run.process(null, ""); // Job Finder must be there before anything is done
      // A failure because the internet went away: wait for Resume, then go on with the list.
      while (true) {
        try {
          state.message = await sites[site](run);
          break;
        } catch (e) {
          if (e instanceof Stopped || !connected() || !(await run.networkLost())) throw e;
        }
      }
      state.state = "done";
    } catch (e) {
      if (e instanceof Stopped) {
        state.state = "stopped";
        state.message = e.message || "Stopped.";
      } else {
        console.error("[Job Link Scraper]", e);
        state.state = "error";
        state.message = e?.message || String(e);
      }
    }
    current = null;
    delete state.held;
    state.endedAt = Date.now();
    // Nothing goes on after the scrape: a job page still being scored is closed.
    if (state.state !== "done" && connected()) chrome.runtime.sendMessage({ type: "jls:stop", site }).catch(() => {});
    try {
      await run.save();
    } catch {
      /* the extension was reloaded */
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === "jls:ping") reply({ running: current?.state.site || null });
    else if (msg?.type === "jls:stop") {
      current?.stop(msg.message);
      reply({ ok: true });
    } else if (msg?.type === "jls:resume") {
      current?.resume();
      reply({ ok: !!current });
    } else if (msg?.type === "jls:settings") {
      if (current && msg.max != null) current.setLimit(msg.max);
      reply({ ok: !!current });
    } else if (msg?.type === "jls:start") {
      if (current) reply({ error: "A scrape is already running in this tab." });
      else if (!sites[msg.site]) reply({ error: `No script for ${msg.site}.` });
      else {
        start(msg);
        reply({ ok: true });
      }
    }
  });

  /** A real click's event sequence (SVG icons have no .click()). */
  function click(el) {
    const init = { bubbles: true, cancelable: true, composed: true, button: 0 };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...init, buttons: 1 }));
    el.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
    el.dispatchEvent(new PointerEvent("pointerup", init));
    el.dispatchEvent(new MouseEvent("mouseup", init));
    el.dispatchEvent(new MouseEvent("click", init));
  }

  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

  globalThis.JLS = {
    click,
    text,
    connected,
    Stopped,
    register(id, run) {
      sites[id] = run;
    },
  };
})();
