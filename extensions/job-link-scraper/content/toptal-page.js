// Toptal: runs in the page's own world (not the extension's), injected with content/toptal.js.
//
// "Apply on Company Site" is a button: the page's code opens the job's post in a new tab. While
// content/toptal.js has armed it (the event "jls:arm"), the address it opens is caught instead,
// and sent back with the event "jls:apply-url" (no tab is opened, the page isn't left). Unarmed,
// the page works as always, so your own clicks open the post.
(() => {
  if (window.__jlsToptalHook) return; // already in this page
  window.__jlsToptalHook = true;

  const ARMED_MS = 8000;
  let armedUntil = 0;
  const armed = () => Date.now() < armedUntil;

  function report(url) {
    let href;
    try {
      href = new URL(String(url), location.href).href;
    } catch {
      return false;
    }
    if (!/^https?:/i.test(href)) return false;
    armedUntil = 0;
    document.dispatchEvent(new CustomEvent("jls:apply-url", { detail: href }));
    return true;
  }

  document.addEventListener("jls:arm", () => (armedUntil = Date.now() + ARMED_MS));
  document.addEventListener("jls:disarm", () => (armedUntil = 0));

  /** Stands in for the tab: the page may open an empty one and give it the address after. */
  function fakeWindow() {
    const loc = { assign: report, replace: report, reload() {}, toString: () => "about:blank" };
    Object.defineProperty(loc, "href", { get: () => "about:blank", set: report });
    const w = { closed: false, opener: null, close() {}, focus() {}, blur() {}, postMessage() {}, document: { write() {}, close() {} } };
    Object.defineProperty(w, "location", { get: () => loc, set: report });
    return w;
  }

  const open = window.open;
  window.open = function (url, ...rest) {
    if (!armed()) return open.call(this, url, ...rest);
    if (url && String(url) !== "about:blank") report(url);
    return fakeWindow();
  };

  // A link made and clicked by the code, or one in the page.
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (armed() && this.href && report(this.href)) return;
    return click.call(this);
  };
  document.addEventListener(
    "click",
    (e) => {
      const a = armed() && e.target instanceof Element && e.target.closest("a[href]");
      if (a && report(a.href)) e.preventDefault();
    },
    true
  );

  // Or this tab sent to the post.
  window.navigation?.addEventListener("navigate", (e) => {
    if (!armed() || !e.cancelable) return;
    const to = new URL(e.destination.url);
    if (to.origin !== location.origin && report(to.href)) e.preventDefault();
  });
})();
