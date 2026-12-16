// No browser dialogs while Auto-bid runs: registered by lib/nodialogs.js in every page and frame
// (MAIN world, at document_start, before the page's own scripts). A native alert / confirm /
// prompt / "Leave site?" dialog freezes the page until someone answers it, so Auto-bid could not
// read the page, click Next or Submit, or move to the next link. Here:
//   alert()          returns at once
//   confirm()        returns true (OK: "Are you sure you want to submit?" goes on)
//   prompt()         returns null (Cancel: nothing to type in)
//   print()          does nothing
//   beforeunload     no "Leave site? Changes you made may not be saved" dialog
// What each dialog said is kept in <html data-jf-dialogs> (JSON, the last 5), so Submit can read a
// confirmation or an error the site showed in an alert (lib/flow.js, submitInPage "state").
(() => {
  if (window.__jfNoDialogs) return;
  window.__jfNoDialogs = true;

  const note = (type, message) => {
    try {
      const root = document.documentElement;
      if (!root) return;
      const list = JSON.parse(root.dataset.jfDialogs || "[]");
      list.push({ type, message: String(message ?? "").slice(0, 300), at: Date.now() });
      root.dataset.jfDialogs = JSON.stringify(list.slice(-5));
    } catch {
      /* never break the page */
    }
    try {
      console.info(`[Site Bidder] ${type}() answered by Auto-bid:`, message);
    } catch {
      /* console replaced by the page */
    }
  };

  const replace = (name, fn) => {
    try {
      Object.defineProperty(window, name, { value: fn, writable: true, configurable: true });
    } catch {
      try {
        window[name] = fn;
      } catch {
        /* not replaceable here */
      }
    }
  };
  replace("alert", function alert(message) {
    note("alert", message);
  });
  replace("confirm", function confirm(message) {
    note("confirm", message);
    return true;
  });
  replace("prompt", function prompt(message) {
    note("prompt", message);
    return null;
  });
  replace("print", function print() {});

  // "Leave site?": the dialog shows when a beforeunload listener calls preventDefault() or sets
  // returnValue. This listener is the window's first one (document_start), so stopping the event
  // here keeps every later listener, and the onbeforeunload handler, from running.
  window.addEventListener("beforeunload", (e) => e.stopImmediatePropagation(), true);
  try {
    Object.defineProperty(window, "onbeforeunload", { get: () => null, set: () => {}, configurable: true });
  } catch {
    /* the capture listener above still stops it */
  }
})();
