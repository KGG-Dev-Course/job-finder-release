// A snapshot of the page when something failed, for Job Finder → Logs: what the page showed (its
// error messages, dialogs, open lists), the HTML around each field that failed, and the form's HTML,
// cleaned (no scripts, styles or icons; only the attributes a scraper looks at; hidden parts left
// out; passwords masked). Read to fix how a site's form is scraped and filled.

/**
 * Runs inside the page (chrome.scripting.executeScript, every frame): self-contained.
 * `root`: the site's formRoot ({ selectors: [css] }), a selector, or null. `labels`: names of the fields that failed.
 * `maxHtml`: the most characters of form HTML from this frame.
 */
export function pageSnapshot(root, labels = [], maxHtml = 150000) {
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    if (!el?.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const KEEP_ATTR = /^(id|name|type|role|for|href|placeholder|value|checked|selected|disabled|readonly|required|multiple|title|alt|tabindex|contenteditable|accept|maxlength|pattern|autocomplete|data-automation-[\w-]+|data-testid|data-test|data-qa|data-uxi-[\w-]+|data-fkit-id|aria-[\w-]+|class)$/i;
  const DROP = "script, style, noscript, link, meta, template, iframe, canvas, video, audio, picture";

  /** A cleaned copy of `el` as HTML: hidden parts out, inputs with their current values, at most `max` characters. */
  const htmlOf = (el, max, depth = 0) => {
    const orig = [el, ...el.querySelectorAll("*")];
    const copy = el.cloneNode(true);
    const twin = [copy, ...copy.querySelectorAll("*")];
    const drop = [];
    // Web components that draw their control in an open shadow root (ADP's <wfn-dropdown-list>,
    // SmartRecruiters' spl-*): what they draw, inside <!--shadow--> … <!--/shadow-->.
    const shadows = [];
    for (let i = 0; i < orig.length; i++) {
      const o = orig[i];
      const c = twin[i];
      if (!c) continue;
      if (i && o.matches(DROP)) {
        drop.push(c);
        continue;
      }
      if (o.tagName === "svg" || o.tagName === "SVG" || o instanceof SVGElement) {
        if (o.tagName.toLowerCase() === "svg") c.replaceChildren();
        continue;
      }
      // Hidden: out (an input stays, it may be the real box behind a custom one).
      if (i && !/^(INPUT|SELECT|TEXTAREA|OPTION)$/.test(o.tagName)) {
        const st = getComputedStyle(o);
        if (st.display === "none" || st.visibility === "hidden") {
          drop.push(c);
          continue;
        }
      }
      for (const a of [...c.attributes]) {
        if (!KEEP_ATTR.test(a.name)) c.removeAttribute(a.name);
        else if (a.name === "class" && a.value.length > 100) c.setAttribute("class", `${a.value.slice(0, 100)}…`);
        else if (a.value.length > 300) c.setAttribute(a.name, `${a.value.slice(0, 300)}…`);
      }
      // What is in the box now (the copy only has the value it was drawn with).
      if (o.tagName === "INPUT" || o.tagName === "TEXTAREA") {
        if (o.type === "password") c.setAttribute("value", o.value ? "***" : "");
        else if (o.type === "checkbox" || o.type === "radio") o.checked ? c.setAttribute("checked", "") : c.removeAttribute("checked");
        else if (o.type !== "file") c.setAttribute("value", String(o.value || "").slice(0, 300));
        if (o.type === "file") c.setAttribute("data-files", [...(o.files || [])].map((f) => f.name).join(", "));
      }
      if (o.tagName === "OPTION" && o.selected) c.setAttribute("selected", "");
      if (o.shadowRoot && depth < 4 && o.tagName.includes("-") && !/ICON|SPINNER|TOOLTIP/i.test(o.tagName)) shadows.push([c, o.shadowRoot]);
    }
    for (const c of drop) c.remove();
    for (const [c, root] of shadows) {
      if (c !== copy && !copy.contains(c)) continue; // dropped (hidden)
      const inner = [...root.children].filter((x) => !x.matches(DROP)).map((x) => htmlOf(x, 6000, depth + 1)).join("");
      if (inner) c.insertAdjacentHTML("afterbegin", `<!--shadow-->${inner}<!--/shadow-->`);
    }
    // Long text: cut.
    const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = n.nodeValue.replace(/\s+/g, " ");
      n.nodeValue = t.length > 300 ? `${t.slice(0, 300)}…` : t;
    }
    const html = copy.outerHTML.replace(/>\s+</g, "><");
    return html.length > max ? `${html.slice(0, max)}\n<!-- … cut at ${max} characters of ${html.length} -->` : html;
  };
  const describe = (el) => {
    if (!el || el === document.body) return "";
    const a = (k) => el.getAttribute?.(k);
    return [
      el.tagName.toLowerCase(),
      el.id && `#${el.id}`,
      a("name") && `[name=${a("name")}]`,
      a("type") && `[type=${a("type")}]`,
      a("role") && `[role=${a("role")}]`,
      a("data-automation-id") && `[data-automation-id=${a("data-automation-id")}]`,
      a("aria-label") && `[aria-label=${clean(a("aria-label")).slice(0, 60)}]`,
    ].filter(Boolean).join("");
  };

  // The site's form ({ selectors: [css] }, as lib/sites give it), else the biggest form on the page.
  const sels = !root ? [] : Array.isArray(root) ? root : Array.isArray(root.selectors) ? root.selectors : [String(root)];
  const roots = sels
    .flatMap((sel) => {
      try {
        return [...document.querySelectorAll(sel)];
      } catch {
        return [];
      }
    })
    .filter(visible);
  const form =
    roots[0] ||
    [...document.querySelectorAll('form, [role="dialog"], [data-automation-id="applyFlowPage"], main, [role="main"]')].filter(visible).sort((a, b) => b.querySelectorAll("input, select, textarea").length - a.querySelectorAll("input, select, textarea").length)[0] ||
    document.body;
  const fieldCount = form ? form.querySelectorAll("input:not([type=hidden]), select, textarea, [role=combobox], [role=listbox], [contenteditable=true]").length : 0;
  const top = window === window.top;
  if (!top && !fieldCount) return null; // a frame with no form: nothing to say

  // The page's error messages (Workday's error banner, fields marked invalid…).
  const ERR = '[role="alert"], [aria-live="assertive"], [data-automation-id*="error" i], [data-automation-id*="Error"], [class*="error" i], [class*="invalid" i], [id*="error" i]';
  const errors = [...new Set([...document.querySelectorAll(ERR)].filter(visible).map((e) => clean(e.innerText)).filter((t) => t && t.length < 600))].slice(0, 40);
  const invalid = [...document.querySelectorAll('[aria-invalid="true"]')].filter(visible).map((e) => describe(e) + (e.value ? ` value=${String(e.value).slice(0, 80)}` : "")).slice(0, 40);
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].filter(visible).map((d) => clean(d.innerText).slice(0, 600)).slice(0, 5);
  const lists = [...document.querySelectorAll('[role="listbox"], [data-automation-id="activeListContainer"], [role="menu"]')]
    .filter(visible)
    .map((l) => ({ at: describe(l), items: [...l.querySelectorAll('[role="option"], [role="menuitem"], [data-automation-id="promptOption"], li')].filter(visible).map((o) => clean(o.innerText)).filter(Boolean).slice(0, 40), text: clean(l.innerText).slice(0, 300) }))
    .slice(0, 5);

  // The HTML around each field that failed: the box its label is in.
  const fieldBox = (el) =>
    el.closest('[data-automation-id^="formField"], fieldset, [role="group"], .field, .form-group, .application-question, [class*="field" i], [class*="question" i]') ||
    el.parentElement?.parentElement?.parentElement ||
    el;
  const failedHtml = [];
  const seen = new Set();
  for (const raw of labels.slice(0, 20)) {
    // "Education 1: School or University" -> look for "School or University" (in Education 1 when there are several).
    const [entry, name] = String(raw).includes(": ") ? [raw.split(": ")[0], raw.split(": ").slice(1).join(": ")] : ["", raw];
    const want = clean(name).replace(/\*+$/, "").toLowerCase();
    if (!want) continue;
    const hits = [...form.querySelectorAll('label, legend, [data-automation-id="formLabel"], [id$="-label"], span, div, p')]
      .filter((n) => n.children.length <= 3 && visible(n) && clean(n.innerText).replace(/\*+$/, "").toLowerCase() === want)
      .map(fieldBox)
      .filter((b) => !seen.has(b));
    // Several (Education 1 and 2): the one inside its entry.
    const inEntry = entry ? hits.filter((b) => clean(b.closest('[role="group"][aria-labelledby]')?.innerText || "").toLowerCase().includes(entry.toLowerCase())) : [];
    const box = (inEntry[0] || hits[0]) ?? null;
    if (!box) {
      failedHtml.push({ label: raw, html: "", note: "no element with this label text was found" });
      continue;
    }
    seen.add(box);
    failedHtml.push({ label: raw, at: describe(box), html: htmlOf(box, 8000) });
  }

  return {
    frame: top ? "top" : location.href,
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    viewport: `${innerWidth}x${innerHeight}`,
    scroll: Math.round(scrollY),
    focused: describe(document.activeElement),
    formAt: describe(form),
    fieldCount,
    errors,
    invalid,
    dialogs,
    lists,
    failedHtml,
    formHtml: form ? htmlOf(form, maxHtml) : "",
  };
}

/**
 * The snapshot of tab `tabId` (every frame with a form): { frames: [...] }, or { error } when the
 * page could not be read. `root`: the site's form selector; `labels`: the fields that failed.
 */
export async function takeSnapshot(tabId, { root = null, labels = [], maxHtml = 150000 } = {}) {
  try {
    const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: pageSnapshot, args: [root, labels, maxHtml] });
    const list = frames.map((f) => f.result && { frameId: f.frameId, ...f.result }).filter(Boolean);
    return { frames: list };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}
