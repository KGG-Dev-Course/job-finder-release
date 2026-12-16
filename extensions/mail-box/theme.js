// Dark / light mode. Load in <head> (not as a module) so the page never flashes the wrong theme.
// Sets data-theme="dark" | "light" on <html>. Until you pick one with a [data-theme-toggle]
// button it follows the system setting; your pick is remembered (per app).
// Same file in Site Bidder and in Job Finder.
(function () {
  const KEY = "theme";
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: light)");
  const saved = () => {
    try {
      const t = localStorage.getItem(KEY);
      return t === "light" || t === "dark" ? t : null;
    } catch {
      return null;
    }
  };
  const system = () => (media.matches ? "light" : "dark");

  function apply(theme) {
    root.dataset.theme = theme;
    const next = theme === "dark" ? "light" : "dark";
    for (const btn of document.querySelectorAll("[data-theme-toggle]")) {
      btn.title = `Switch to ${next} mode`;
      btn.setAttribute("aria-label", btn.title);
    }
  }

  apply(saved() || system());
  media.addEventListener("change", () => saved() || apply(system()));

  document.addEventListener("DOMContentLoaded", () => {
    apply(root.dataset.theme);
    document.addEventListener("click", (e) => {
      if (!e.target.closest("[data-theme-toggle]")) return;
      const theme = root.dataset.theme === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(KEY, theme);
      } catch {
        /* not remembered, still switches */
      }
      apply(theme);
    });
  });
})();
