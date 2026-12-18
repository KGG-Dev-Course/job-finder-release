// Runs inside the job page (injected with chrome.scripting.executeScript), so it must be
// self-contained: no imports, no outside variables.

/**
 * Runs inside the page (in every frame). The page only reads and clicks; deciding what goes
 * into which field is done by the Job Finder app (desktop-app/src/core/fillplan.js).
 *
 *   mode "read":  { url, selection, text } — the job text only (form fields are not read).
 *   mode "scan":  the application form's fields, described for the app's fill plan:
 *                 [{ id, kind, text, hint, type, autocomplete, multiple, options?, required, empty, label? }].
 *                 Selects, radios, checkboxes, toggle buttons and custom dropdowns come with
 *                 their options (dropdowns are opened briefly to read them, as in the LinkedIn
 *                 extension). The fields stay in the frame; a later scan returns only new ones
 *                 (fields that appear after others are answered). `data.reset` starts over.
 *   mode "fill":  data = { actions, consent, resume } from the plan: fills those fields.
 *                 Returns { done: [id], failed: [{ id, reason }], consentDone: [id], attached }.
 *   mode "check": labels of required fields that are still empty.
 */
export async function readPageForJob(mode = "read", data = {}) {
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  // Grab job: the job text only. Form fields are read by "scan" (Grab questions / Fill).
  if (mode === "read") {
    return {
      url: location.href,
      selection: String(window.getSelection() || "").trim(),
      text: window === window.top ? (document.body?.innerText || "").trim() : "",
    };
  }
  const fillMode = true;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Fill mode also needs the personal-detail inputs (email, phone, links, numbers) and file uploads.
  const TEXT_SEL =
    'textarea, [contenteditable="true"], [contenteditable=""], input[type="text"], input:not([type])' +
    (fillMode ? ', input[type="email"], input[type="tel"], input[type="url"], input[type="number"], input[type="date"], input[type="file"]' : "");
  const CHOICE_SEL = 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]';
  // Older react-select (v3, e.g. JobDiva's Profession / Specialties) has no ARIA role: only its
  // typing box, id "react-select-<n>-input" (its options are "react-select-<n>-option-<m>").
  const REACT_SELECT_INPUT = 'input[id^="react-select-"][id$="-input"]';
  const COMBO_SEL = `[role="combobox"], [aria-haspopup="listbox"], ${REACT_SELECT_INPUT}`;
  // Toggle buttons used as options, e.g. Ashby's Yes / No: <button aria-pressed="false">Yes</button>.
  const TOGGLE_SEL = 'button[aria-pressed]';
  const ANY_SEL = `${TEXT_SEL}, ${CHOICE_SEL}, ${COMBO_SEL}, select, ${TOGGLE_SEL}`;
  // Option elements of custom dropdowns (ARIA listbox, or react-select's "<id>-option-<n>").
  const OPTION_SEL = '[role="option"], [id*="-option-"]';
  // Dropdown buttons without any ARIA (found by `collect`, see plainDropdown): form fields too.
  const extraFields = new Set();
  // Web components that aren't one field to read through their shadow root (see collect).
  const DEEP_SKIP = /^(SDF-(ICON|BUTTON|ICON-BUTTON|RADIO-BUTTON|RADIO-GROUP|CHECKBOX|FOCUS-PANE|TOOLTIP|LINK|ALERT|SPINNER|BADGE)|WFN-ICON)$/i;
  const hasOtherField = (node, members) =>
    [...node.querySelectorAll(ANY_SEL), ...[...extraFields].filter((x) => node.contains(x))].some(
      (f) => !members.some((m) => m === f || m.contains(f) || f.contains(m))
    );
  // Lines that are UI noise around a field, not part of the question.
  const NOISE = /^(\*|required|optional|\(optional\)|\d+\s*\/\s*\d+.*|\d+\s+characters?.*|.*characters? (left|remaining).*)$/i;
  const PLACEHOLDER_OPTION = /^(|-+|select.*|choose.*|please select.*|--.*--)$/i;

  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  // Custom radio/checkbox UIs often hide the real input but show its label.
  const choiceVisible = (el) => visible(el) || visible(el.labels?.[0]) || visible(el.parentElement) || (!!el.__jfHost && visible(el.__jfHost));

  /**
   * Close a dropdown menu that is still open. Escape does it, but inside a dialog it closes the
   * dialog too (Bootstrap modals hide on any Escape: JobDiva's Quick Apply vanished while its
   * Profession list was read). There, click the dialog's header instead (menus close when
   * something else is clicked); never the modal's outer box, which is its backdrop.
   */
  const closeMenu = (el) => {
    const dlg = el.closest('.modal-content, [role="dialog"], [aria-modal="true"], dialog, .modal');
    if (!dlg) {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true }));
      return;
    }
    const box = dlg.matches(".modal") ? dlg.querySelector(".modal-content") || dlg.firstElementChild : dlg;
    const spot = box?.querySelector('.modal-header, .modal-header-hc, [class*="header" i], h1, h2, h3') || box;
    el.blur?.();
    if (!spot) return;
    for (const type of ["mousedown", "mouseup", "click"]) spot.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  };

  /**
   * Where the fields are read: the whole page, or with `data.root` = { selectors: [css], text?:
   * regex source } only the first visible element matching one of the selectors (else a visible
   * dialog whose text matches `text`), e.g. LinkedIn's Easy Apply dialog. It may sit in an open
   * shadow root. Scan reads nothing when it isn't there; fill falls back to the page.
   */
  const findScope = (spec) => {
    const places = [document];
    for (const el of document.querySelectorAll("body *")) if (el.shadowRoot) places.push(el.shadowRoot);
    for (const sel of spec.selectors || []) {
      for (const p of places) for (const el of p.querySelectorAll(sel)) if (visible(el)) return el;
    }
    if (spec.text) {
      const re = new RegExp(spec.text, "i");
      for (const p of places) {
        for (const el of p.querySelectorAll('[role="dialog"], dialog[open]')) {
          if (visible(el) && re.test(String(el.innerText || "").slice(0, 600))) return el;
        }
      }
    }
    return null;
  };
  const scoped = data.root ? findScope(data.root) : null;
  const scope = scoped || document;
  // The shadow root holding the scope (when it is in one): option lists and labels live there too.
  const host = scoped && scoped.getRootNode() !== document ? scoped.getRootNode() : null;
  /**
   * Form controls drawn inside a web component's open shadow root (ADP's <wfn-dropdown-list
   * id="PersonalAddress_state"> holds its State list there): the components read so far. Their
   * shadow roots (nested ones too, looked up each time: a list may render its own when opened) are
   * searched for options and ids as well.
   */
  const deepHosts = globalThis.__jfFill?.deepHosts || new Set();
  const shadowRootsIn = (node) => {
    const out = [];
    const walk = (root) => {
      out.push(root);
      for (const x of root.querySelectorAll("*")) if (x.shadowRoot) walk(x.shadowRoot);
    };
    if (node?.shadowRoot) walk(node.shadowRoot);
    return out;
  };
  const deepRoots = () => [...deepHosts].filter((h) => h.isConnected).flatMap(shadowRootsIn);
  const $$ = (sel) => [...document.querySelectorAll(sel), ...(host ? host.querySelectorAll(sel) : []), ...deepRoots().flatMap((r) => [...r.querySelectorAll(sel)])];
  const byId = (id) => document.getElementById(id) || host?.getElementById(id) || deepRoots().map((r) => r.getElementById(id)).find(Boolean) || null;

  const textOf = (node, exclude = new Set()) =>
    clean(
      String(node.innerText || "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !NOISE.test(l) && !exclude.has(l.toLowerCase()))
        .join(" ")
    );
  const byIds = (ids) =>
    textOf({ innerText: ids.split(/\s+/).map((id) => byId(id)?.innerText || "").join("\n") });

  /** Nearest ancestor text that belongs only to these fields (no other form fields inside). */
  const ancestorText = (members, exclude) => {
    let node = members[0].parentElement;
    while (node && !members.every((m) => node.contains(m))) node = node.parentElement;
    for (let i = 0; node && i < 6; i++, node = node.parentElement) {
      // Other form fields (not the members themselves, nor parts/wrappers of them).
      if (hasOtherField(node, members)) break;
      let t = textOf(node, exclude);
      // Inline option labels end up on the question's line: strip them off the end.
      if (exclude && exclude.size) {
        const opts = [...exclude].filter(Boolean).sort((a, b) => b.length - a.length);
        for (let stripped = true; stripped && t; ) {
          stripped = false;
          for (const o of opts) {
            if (t.toLowerCase().endsWith(o) && t.length > o.length) {
              t = t.slice(0, -o.length).trim();
              stripped = true;
            }
          }
        }
      }
      if (t) return t.length <= 500 ? t : "";
    }
    return "";
  };

  /**
   * Text just before the fields: the nearest earlier sibling with text, of the fields'
   * container or one of its parents, e.g. a question <label> placed above a box that also
   * holds an optional "Add note" input (Gusto). Stops at any other form field.
   */
  const precedingText = (members) => {
    let node = members.length === 1 ? members[0] : members[0].parentElement;
    while (node && !members.every((m) => node.contains(m))) node = node.parentElement;
    for (let i = 0; node && i < 4; i++, node = node.parentElement) {
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.matches(ANY_SEL) || hasOtherField(sib, [])) return ""; // another field's area
        if (!visible(sib)) continue;
        const t = textOf(sib);
        if (t) return t.length <= 500 ? t : "";
      }
    }
    return "";
  };

  const labelFor = (el) => {
    const ids = el.getAttribute("aria-labelledby");
    if (ids) {
      const t = byIds(ids);
      if (t) return t;
    }
    if (el.labels && el.labels.length) {
      const t = textOf({ innerText: [...el.labels].map((l) => l.innerText).join("\n") });
      if (t) return t;
    }
    // An aria-label that only says the field's value (Workday's dropdowns: " Select One Required",
    // " No Required") isn't the question: its fieldset's legend is.
    const aria = clean(el.getAttribute("aria-label"));
    const own = clean(el.innerText || el.value).toLowerCase();
    const valueOnly = !!aria && (aria.toLowerCase().replace(/\s*\brequired$/, "").trim() === own || PLACEHOLDER_OPTION.test(aria.replace(/\s*\brequired$/i, "").trim()));
    if (valueOnly) {
      const fs = el.closest("fieldset");
      const legend = fs?.querySelector("legend");
      // (The input Workday keeps next to the button, in the same box, is part of it.)
      const others = [...fs.querySelectorAll(ANY_SEL)].filter((x) => x !== el && x.type !== "hidden" && !el.parentElement.contains(x) && visible(x));
      if (legend && !others.length && textOf(legend)) return textOf(legend);
    } else if (aria) return aria;
    // A react-select box (no ARIA): the label next to the whole box, not its chosen value inside it.
    const rsBox = el.matches(REACT_SELECT_INPUT) && !el.matches('[role="combobox"]') ? el.closest('[class*="-container"]') : null;
    if (rsBox) {
      const t = precedingText([rsBox]) || ancestorText([rsBox], new Set(String(rsBox.innerText).split("\n").map((l) => l.trim().toLowerCase())));
      if (t) return t;
    }
    // A field's own text (an editor's content, a dropdown button's "Please select") isn't the question.
    const exclude = el.isContentEditable || el.tagName === "BUTTON" ? new Set(String(el.innerText).split("\n").map((l) => l.trim().toLowerCase())) : undefined;
    if (el.tagName === "SELECT") {
      return ancestorText([el], new Set([...el.options].map((o) => clean(o.text).toLowerCase()))) || "";
    }
    return ancestorText([el], exclude) || precedingText([el]) || clean(el.getAttribute("placeholder"));
  };

  const optionLabel = (el) => {
    // A web component's radio (ADP's wfn-radio-button): the component's own text, read with it.
    if (el.__jfOption) return el.__jfOption;
    if (el.labels && el.labels.length) {
      const t = clean([...el.labels].map((l) => l.innerText).join(" "));
      if (t) return t;
    }
    const aria = clean(el.getAttribute("aria-label")) || (el.getAttribute("aria-labelledby") && byIds(el.getAttribute("aria-labelledby")));
    if (aria) return aria;
    // Web components (e.g. ADP's <sdf-radio-button label="…">) keep their text in an attribute or shadow DOM.
    const attr = clean(el.getAttribute("label"));
    if (attr && el.tagName.includes("-")) return attr;
    if (el.getAttribute("role")) return clean(el.innerText) || attr || clean(el.shadowRoot?.textContent);
    const next = el.nextSibling && clean(el.nextSibling.textContent);
    return next || clean(el.parentElement?.innerText) || clean(el.value);
  };

  const groupQuestion = (members, options) => {
    const exclude = new Set(options.map((o) => o.toLowerCase()));
    const fs = members[0].closest("fieldset");
    if (fs && members.every((m) => fs.contains(m))) {
      const legend = fs.querySelector("legend");
      if (legend && textOf(legend)) return textOf(legend);
    }
    const group = members[0].closest('[role="radiogroup"], [role="group"]');
    if (group && members.every((m) => group.contains(m))) {
      if (group.getAttribute("aria-labelledby")) {
        const t = byIds(group.getAttribute("aria-labelledby"));
        if (t) return t;
      }
      if (group.getAttribute("aria-label")) return clean(group.getAttribute("aria-label"));
    }
    // Workday's field box: its question is the legend / label that isn't an option's.
    const box = members[0].closest('[data-automation-id^="formField-"]');
    if (box && members.every((m) => box.contains(m))) {
      const own = [...box.querySelectorAll("legend, label")].find((l) => textOf(l) && !exclude.has(textOf(l).toLowerCase()) && !members.some((m) => [...(m.labels || [])].includes(l)));
      if (own) return textOf(own);
    }
    return ancestorText(members, exclude) || precedingText(members);
  };

  /** Spam traps (as in the LinkedIn extension): fields moved off screen or marked "leave blank". */
  const trap = (el) => {
    // Page coordinates (not the viewport's): a field scrolled out of view is still a real field.
    const r = el.getBoundingClientRect();
    const left = r.left + scrollX, right = r.right + scrollX, bottom = r.bottom + scrollY;
    if (r.width && (right < 0 || bottom < -1000 || left > Math.max(document.documentElement.scrollWidth, innerWidth, 2000))) return true;
    if (el.tagName === "INPUT" && el.tabIndex === -1 && el.getAttribute("autocomplete") === "off" && el.type !== "file") return true;
    const box = el.closest("label, p, div");
    const meta = `${el.name || ""} ${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`.toLowerCase();
    if (/honeypot|\bhp\b|_hp\b|hp_|bot-?field|ak_hp/.test(meta)) return true;
    // Workday: "Enter website. This input is for robots only, do not enter if you're human."
    if (el.getAttribute("data-automation-id") === "beecatcher") return true;
    return /leave (this )?(field )?(blank|empty)|do not fill|don'?t fill|for robots only|do not enter if you('|’)?re (a )?human/i.test(String(box?.innerText || "").slice(0, 300));
  };

  const skip = (el) => {
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return true;
    if (el.closest('nav, header, footer, [role="search"], [role="navigation"]')) return true;
    if (el.matches('[role="searchbox"]') || el.closest('[role="listbox"]')) return true; // parts of a custom dropdown
    const hint = `${el.name || ""} ${el.id || ""} ${el.getAttribute("autocomplete") || ""}`.toLowerCase();
    if (/search|captcha|coupon|promo|newsletter|remember/.test(hint)) return true;
    return trap(el);
  };

  // Members of the same radio/checkbox group: same name, or same group container.
  const groupMembers = (el) => {
    const sameKind = (m) => m.type === el.type || m.getAttribute("role") === el.getAttribute("role");
    if (el.name) {
      const form = el.form || el.getRootNode();
      const byName = [...form.querySelectorAll(`input[type="${el.type}"]`)].filter((m) => m.name === el.name);
      if (byName.length > 1 || el.type !== "checkbox") return byName;
      // Checkboxes often get one name each (Gravity Forms: input_13.1, input_13.2…):
      // use the fieldset/group around them if it holds nothing but these checkboxes.
    }
    // The group around it, else Workday's field box (its Self Identify "Please check one of the
    // boxes below:": Yes / No / I do not want to answer, each checkbox in a box of its own).
    const containers = [el.closest('[role="radiogroup"], [role="group"], fieldset'), el.closest('[data-automation-id^="formField-"]')];
    for (const container of containers) {
      if (!container) continue;
      const members = [...container.querySelectorAll(CHOICE_SEL)].filter(sameKind);
      const others = [...container.querySelectorAll(ANY_SEL)].filter((f) => !members.some((m) => m === f || m.contains(f) || f.contains(m)));
      if (!others.length && (members.length > 1 || container === containers[containers.length - 1])) return members;
    }
    return [el];
  };

  // Single "I agree to the privacy policy / terms" checkboxes (not newsletters or marketing).
  const CONSENT = /\b(agree|agreeing|consent|acknowledge|certify|accept|terms|privacy|policy)\b/i;
  const NOT_CONSENT = /newsletter|marketing|promotion|news|product updates|subscribe|sms|text messages?|offers/i;

  const readOptions = (nodes) =>
    [...new Set(nodes.map((o) => clean(o.innerText || o.textContent)))].filter(
      (t) => t && !/^(no options|no results|loading)/i.test(t)
    );

  /** Options of a custom dropdown; opens it briefly if they aren't in the page yet. */
  const comboOptions = async (el) => {
    const fromIds = () => {
      const ids = `${el.getAttribute("aria-controls") || ""} ${el.getAttribute("aria-owns") || ""}`.trim();
      const nodes = [];
      for (const id of ids ? ids.split(/\s+/) : []) {
        const n = byId(id);
        if (n) nodes.push(...n.querySelectorAll(OPTION_SEL));
      }
      return readOptions(nodes);
    };
    let opts = fromIds();
    if (opts.length) return opts;

    // Only those on screen: a web component may keep its options hidden in its shadow root until
    // opened (ADP's <sdf-select-simple>), and those are the ones to read.
    const before = new Set($$(OPTION_SEL).filter(visible));
    const fresh = () => {
      const viaIds = fromIds();
      if (viaIds.length) return viaIds;
      // Only visible ones: other widgets add hidden option lists of their own meanwhile,
      // e.g. the phone field's country-code list (intl-tel-input) on Greenhouse.
      return readOptions($$(OPTION_SEL).filter((o) => !before.has(o) && visible(o)));
    };
    const key = (k, code) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, keyCode: code, which: code, bubbles: true, cancelable: true }));
    const click = () => {
      for (const type of ["mousedown", "mouseup", "click"]) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      }
    };
    const stillOpen = () =>
      el.getAttribute("aria-expanded") === "true" ||
      $$(OPTION_SEL).some((o) => !before.has(o) && visible(o));
    const wasExpanded = el.getAttribute("aria-expanded") === "true";
    // An empty type-to-search box says so ("No options"): no point waiting for it.
    const noOptions = () =>
      $$('[class*="no-options"], [class*="noOptions"]').some(visible);
    const expanded = () => el.getAttribute("aria-expanded") === "true";
    const waiting = () => expanded() && !noOptions(); // open, options still to come
    /**
     * Options after opening. Some menus open empty ("Loading…") and fill in later, e.g.
     * Greenhouse's demographic questions (race/ethnicity…): while the menu is open, keep
     * waiting (up to `max` ms) until options show up and stop changing.
     */
    // `min`: keep looking that long even while nothing shows (Workday's "Select One" lists render
    // their options a moment after the click, with no aria-expanded to say it is open).
    const settle = async (first, max, min = 0) => {
      await sleep(first);
      // A list showing only its placeholder ("Select One") has not loaded its options yet.
      const real = () => fresh().filter((t) => !PLACEHOLDER_OPTION.test(t));
      let last = real();
      for (let t = first; t < max && (last.length || waiting() || t < min); t += 100) {
        await sleep(100);
        const now = real();
        if (last.length && now.length === last.length) return now;
        last = now;
      }
      return last;
    };
    let openedBy = null;
    try {
      el.focus();
      key("ArrowDown", 40); // react-select, Downshift, MUI…
      opts = await settle(200, 3000);
      if (opts.length || expanded()) openedBy = "key";
      if (!opts.length && !expanded()) {
        // Others (Workday, Headless UI…) open on click.
        click();
        opts = await settle(300, 3000, 1500);
        if (opts.length || expanded()) openedBy = "click";
      }
    } finally {
      // Close only what we opened, as gently as possible: Escape is the last resort
      // because it can also close a surrounding modal (e.g. an "Apply" dialog): not in one.
      if (openedBy && !wasExpanded) {
        if (openedBy === "click") {
          click(); // toggle closed
          await sleep(150);
        }
        el.blur(); // most comboboxes close on blur
        await sleep(150);
        if (stillOpen()) closeMenu(el);
      } else {
        el.blur();
      }
      await sleep(50);
    }
    return opts;
  };

  const questions = [];
  // Scan / fill / check share the fields found so far (kept in this frame between calls).
  const fresh = data.reset || !globalThis.__jfFill;
  const state = fresh ? { fields: [], done: new Set(), deepHosts } : globalThis.__jfFill;
  if (fresh) deepHosts.clear();
  state.deepHosts = deepHosts;
  globalThis.__jfFill = state;
  const fields = state.fields; // what to fill for each question
  const add = (q, field) => {
    questions.push(q);
    fields.push({ ...field, text: q.text });
  };
  // name/id/autocomplete of a field, e.g. "first_name given-name" — what forms use for name, email…
  const attrHint = (el) =>
    `${el.getAttribute("name") || ""} ${el.id || ""} ${el.getAttribute("autocomplete") || ""}`
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_\-\[\].]+/g, " ")
      .toLowerCase()
      .trim();
  const done = state.done;
  /** 2+ sibling toggle buttons with short labels: one choice question (Yes / No…). */
  const toggleGroup = (box) => {
    if (!box || box.closest('[role="toolbar"]')) return null; // rich-text editor buttons (B, I…)
    const buttons = [...box.children].filter((c) => c.matches(TOGGLE_SEL) && visible(c));
    if (buttons.length < 2 || buttons.some((b) => !clean(b.innerText) || clean(b.innerText).length > 60)) return null;
    return buttons;
  };

  /**
   * A dropdown button with no ARIA at all (Gem: <button type="button">Please select <i><svg/></i></button>,
   * whose menu is a separate role="listbox"): short text, ending in its single arrow icon, not an action.
   * Only kept if opening it shows options (see collect).
   */
  const ACTION_TEXT = /^(upload|attach|remove|delete|submit|apply|next|back|previous|continue|add|edit|cancel|save|clear|close|browse|sign|log ?in|view|show|hide|learn|read|download|share|copy|enter|use|autofill|import|start|open)\b/i;
  const plainDropdown = (b) => {
    if (b.type !== "button" || b.matches(`${TOGGLE_SEL}, ${COMBO_SEL}, [role]`)) return false;
    const t = clean(b.innerText);
    if (!t || t.length > 60 || ACTION_TEXT.test(t) || b.querySelectorAll("svg").length !== 1) return false;
    let last = b;
    while (last.lastElementChild) last = last.lastElementChild;
    return !!last.closest("svg");
  };

  const PROMPT_BOX = '[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]';
  const isPrompt = (el) => el.tagName === "INPUT" && el.type !== "hidden" && (el.getAttribute("data-uxi-widget-type") === "selectinput" || el.getAttribute("data-automation-id") === "searchBox" || !!el.closest(PROMPT_BOX));
  /** The items chosen in a search list (Workday shows each as a chip). */
  const promptChips = (el) =>
    [...((el.closest(PROMPT_BOX) || el.parentElement)?.querySelectorAll('[data-automation-id="selectedItem"]') || [])].filter(visible);

  /**
   * The numbered entry a field belongs to, e.g. "Work Experience 2" / "Education 1" (Workday's
   * My Experience panels: a role=group labelled by its heading). "" when none.
   */
  const entryOf = (el) => {
    for (let g = el?.closest?.('[role="group"][aria-labelledby]'); g; g = g.parentElement?.closest('[role="group"][aria-labelledby]')) {
      const t = byIds(g.getAttribute("aria-labelledby"));
      if (t && /\s\d{1,2}$/.test(t) && t.length <= 60) return t;
    }
    return "";
  };
  // A date typed in parts (Workday: MM / DD / YYYY spin buttons in one box).
  const DATE_PART = { dateSectionMonth: "month", dateSectionDay: "day", dateSectionYear: "year" };
  const datePartOf = (el) => {
    const id = String(el.getAttribute("data-automation-id") || el.id || "");
    for (const [k, v] of Object.entries(DATE_PART)) if (id.includes(k)) return v;
    if (el.getAttribute("role") !== "spinbutton") return "";
    const l = clean(el.getAttribute("aria-label")).toLowerCase();
    return /month/.test(l) ? "month" : /day/.test(l) ? "day" : /year/.test(l) ? "year" : "";
  };
  /** The date box around a part (its other parts with it) and the date's question. */
  const dateBoxOf = (el) => {
    const own = el.closest('[data-automation-id="dateInputWrapper"]');
    if (own) return own;
    // No wrapper: the nearest box holding other parts too, inside the field (a year alone stays alone).
    const field = el.closest('[data-automation-id^="formField-"], fieldset');
    let box = el.parentElement;
    for (let i = 0; box && i < 3 && box !== field && [...box.querySelectorAll("input")].filter(datePartOf).length < 2; i++) box = box.parentElement;
    return box && [...box.querySelectorAll("input")].filter(datePartOf).length <= 3 ? box : el.parentElement;
  };
  const dateLabel = (box, el) => {
    const field = box.closest('[data-automation-id^="formField-"]') || box.closest("fieldset");
    const own = field && [...field.querySelectorAll("legend, label")].find((l) => !l.closest('[data-automation-id="dateInputWrapper"]') && clean(l.innerText));
    if (own) return textOf(own);
    const g = box.closest('[role="group"][aria-labelledby]');
    const t = g && !entryOf(box).startsWith(byIds(g.getAttribute("aria-labelledby"))) ? byIds(g.getAttribute("aria-labelledby")) : "";
    return t || precedingText([box]) || labelFor(el);
  };

  /** Read the form fields not seen before into `questions` / `fields`. */
  async function collect(pass = 0) {
  // A field the page drew again while this pass ran (ADP redraws its address boxes, Address Line 1
  // and State, while its Country list is opened to read): read once more for the new ones.
  let redrawn = false;
  for (const b of scope.querySelectorAll('button[type="button"]')) {
    if (!skip(b) && visible(b) && plainDropdown(b)) extraFields.add(b);
  }
  for (const el of scope.querySelectorAll(ANY_SEL)) {
    if (!el.isConnected) {
      redrawn = true;
      continue;
    }
    // Workday's search list (its "How Did You Hear About Us?", "Country Phone Code", skills): a
    // search box over a list of categories, each opening a sub-list of radio items. Read without
    // options (they are picked by searching and by clicking through the list, see fillPrompt). Its
    // box may be named "search": checked before skip().
    if (!done.has(el) && isPrompt(el)) {
      if (el.disabled || !choiceVisible(el)) continue;
      done.add(el);
      (el.closest(PROMPT_BOX) || el.parentElement).querySelectorAll(ANY_SEL).forEach((x) => done.add(x));
      const text = labelFor(el);
      // Takes several items (Workday's "Type to Add Skills"): each answer part is searched and added.
      const multiple = /\bskills?\b/i.test(text) || !!el.closest('[aria-multiselectable="true"]');
      if (text) add({ text, options: [], multiple }, { kind: "combo", el, multiple, options: [], prompt: true, hint: attrHint(el) });
      continue;
    }
    if (done.has(el) || skip(el)) continue;

    if (el.matches(TOGGLE_SEL)) {
      done.add(el);
      const members = toggleGroup(el.parentElement);
      if (!members) continue;
      // The group's hidden helper inputs (Ashby keeps a checkbox next to the buttons) belong to it.
      el.parentElement.querySelectorAll(ANY_SEL).forEach((x) => done.add(x));
      const options = members.map((b) => clean(b.innerText));
      const text = groupQuestion(members, options);
      if (text) add({ text, options, multiple: false }, { kind: "toggle", members, hint: attrHint(members[0]) });
      continue;
    }
    // A hidden checkbox/radio sitting before its toggle buttons is part of that group.
    if (el.matches(CHOICE_SEL) && toggleGroup(el.parentElement)) continue;

    if (fillMode && el.matches('input[type="file"]')) {
      // An upload of another step of the form (TalentGlade keeps every step in the page): not this one's.
      if (el.closest("[data-panel][hidden]")) continue;
      done.add(el);
      // Upload inputs are usually hidden behind an "Attach" button: no visibility check.
      let text = labelFor(el) || clean(el.getAttribute("aria-label"));
      // A drop zone's own words ("Drag and drop a file or browse your device") aren't the
      // question: the label above the drop zone is (JobDiva: "Upload Your Resume").
      if (/^(drag|drop|browse|choose|select|click|upload)\b.{0,60}\b(files?|device|computer|here)\b/i.test(text) && !/resume|\bcv\b|cover/i.test(text)) {
        text = precedingText([el]) || text;
      }
      fields.push({ kind: "file", el, text, hint: attrHint(el) });
      continue;
    }

    if (el.matches(COMBO_SEL) && !el.matches(CHOICE_SEL) && el.tagName !== "SELECT") {
      if (!choiceVisible(el)) continue; // not "done": it may appear later
      done.add(el);
      el.querySelectorAll(ANY_SEL).forEach((inner) => done.add(inner)); // e.g. input inside a combobox div
      const text = labelFor(el);
      if (!text) continue;
      const multiple = !!el.closest('[aria-multiselectable="true"], [class*="is-multi"], [class*="--multi"]');
      // Read its options (opens it briefly when they aren't in the page yet). None: a
      // type-to-search box (location, school…), filled by typing the answer.
      const options = data.withOptions === false ? [] : (await comboOptions(el)).slice(0, 300);
      add({ text, options, multiple }, { kind: "combo", el, multiple, options, hint: attrHint(el.querySelector("input") || el) });
      continue;
    }

    if (el.matches(CHOICE_SEL)) {
      const members = groupMembers(el).filter((m) => !skip(m) && choiceVisible(m));
      members.forEach((m) => done.add(m));
      if (!members.length) continue;
      const multiple = el.type === "checkbox" || el.getAttribute("role") === "checkbox";
      const options = [...new Set(members.map(optionLabel).filter(Boolean))];
      if (multiple && options.length === 1) {
        // A lone checkbox ("I agree…", "Are you willing to relocate?") — a yes/no question if it asks something.
        // In a numbered entry ("I currently work here" in Work Experience 2): a yes/no question too.
        if (options[0].includes("?") || entryOf(members[0])) {
          add({ text: options[0], options: ["Yes", "No"] }, { kind: "lone", el: members[0], hint: attrHint(members[0]) });
        } else if (fillMode) {
          // "I agree to the privacy policy": checked when filling, but only if the form requires it.
          const legend = groupQuestion(members, options);
          const all = `${legend} ${options[0]}`;
          if (CONSENT.test(all) && !NOT_CONSENT.test(all)) {
            fields.push({ kind: "consent", el: members[0], text: legend || options[0], label: options[0], hint: attrHint(members[0]) });
          }
        }
        continue;
      }
      const text = groupQuestion(members, options);
      if (text && options.length) add({ text, options, multiple }, { kind: "choice", members, multiple, hint: attrHint(members[0]) });
      continue;
    }

    if (el.tagName === "SELECT") {
      if (!visible(el) && !visible(el.parentElement)) continue;
      done.add(el);
      const options = [...el.options]
        .filter((o) => !o.disabled && !(o.value === "" && PLACEHOLDER_OPTION.test(clean(o.text))) && !PLACEHOLDER_OPTION.test(clean(o.text)))
        .map((o) => clean(o.text));
      // Long dropdowns (countries, states…) are profile fields, not screening questions.
      if (!options.length || (options.length > 15 && !fillMode)) continue;
      const text = labelFor(el);
      if (text || (fillMode && attrHint(el))) add({ text, options, multiple: el.multiple }, { kind: "select", el, hint: attrHint(el) });
      continue;
    }

    // A date in parts (month / day / year boxes): one field.
    if (el.tagName === "INPUT" && datePartOf(el)) {
      const box = dateBoxOf(el);
      const inputs = [...box.querySelectorAll("input")].filter(datePartOf);
      inputs.forEach((x) => done.add(x));
      if (!inputs.some(visible)) continue;
      const parts = inputs.map((x) => ({ el: x, part: datePartOf(x) }));
      const text = dateLabel(box, el);
      if (text) add({ text }, { kind: "text", el: inputs[0], dateParts: parts, hint: attrHint(el) });
      continue;
    }

    // Free-text field
    if (!visible(el) || el.readOnly) continue;
    if (el.isContentEditable && el.parentElement?.isContentEditable) continue; // nested editable
    done.add(el);
    const text = labelFor(el);
    if (fillMode) {
      // Every field counts when filling: first name, email, phone… are the point.
      if (text || attrHint(el)) add({ text }, { kind: "text", el, hint: attrHint(el) });
      continue;
    }
    if (!text) continue;
    // Single-line inputs are usually name/email/phone: keep only real questions.
    if (el.tagName === "INPUT" && !(text.includes("?") || text.length >= 25)) continue;
    add({ text }, { kind: "text", el });
  }

  // Dropdown buttons without ARIA (Gem's screening and demographic questions).
  for (const el of extraFields) {
    if (done.has(el)) continue;
    done.add(el);
    const text = labelFor(el);
    if (!text) continue;
    // Not a dropdown after all if opening it shows no options.
    const options = data.withOptions === false ? [] : (await comboOptions(el)).slice(0, 300);
    if (!options.length) continue;
    add({ text, options, multiple: false }, { kind: "combo", el, multiple: false, options, hint: attrHint(el) });
  }

  // Web components that draw their control in a shadow root (ADP's <wfn-dropdown-list
  // id="PersonalAddress_state" aria-labelledby="…">, empty in the page itself): the control inside,
  // asked with the component's own label. Buttons, icons, radios and checkboxes are read elsewhere.
  for (const h of scope.querySelectorAll("*")) {
    if (!h.shadowRoot || !h.tagName.includes("-") || done.has(h) || DEEP_SKIP.test(h.tagName) || h.matches(ANY_SEL) || h.querySelector(ANY_SEL)) continue;
    if (skip(h)) continue;
    const roots = shadowRootsIn(h);
    // ADP's <wfn-radio-button value="Yes">Yes</wfn-radio-button> beside its "No" (each draws its
    // radio in its own shadow root, with no role on the component): one Yes / No question, e.g. the
    // required "Did any of our employees inform you about this position?". The radios are its options.
    if (/RADIO-BUTTON$/.test(h.tagName) || roots.some((r) => r.querySelector('input[type="radio"]'))) {
      const box = h.parentElement;
      const hosts = box ? [...box.children].filter((x) => x.tagName === h.tagName && visible(x)) : [];
      hosts.forEach((x) => done.add(x));
      if (hosts.length < 2) continue;
      const members = hosts.map((x) => {
        const m = shadowRootsIn(x).flatMap((r) => [...r.querySelectorAll('input[type="radio"]')])[0] || x;
        m.__jfOption = clean(x.textContent) || clean(x.getAttribute("value"));
        m.__jfHost = x;
        done.add(m);
        return m;
      });
      const options = members.map((m) => m.__jfOption).filter(Boolean);
      const q = box.closest('.qMainDiv, .additional-question, fieldset, [role="group"], [role="radiogroup"]');
      const qLabel = q?.querySelector(".qLabel, legend, label");
      const text = clean(qLabel?.innerText) || precedingText([box]);
      const req = /\brequired\b/i.test(`${qLabel?.className || ""} ${q?.className || ""}`) || h.getAttribute("required") === "true";
      if (text && options.length === members.length) add({ text, options, multiple: false }, { kind: "choice", members, multiple: false, req, hint: attrHint(h) });
      continue;
    }
    const find = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]).find((x) => !x.disabled && !done.has(x));
    // ADP's <sdf-select-simple> ("Select currency type"): a <div role="button" aria-expanded> that
    // opens a role="listbox" beside it.
    const trigger = () => (roots.some((r) => r.querySelector('[role="listbox"]')) ? find('[role="button"][aria-expanded]') : null);
    const inner = find("select") || find(`${COMBO_SEL}, button[aria-haspopup]`) || trigger() || find('input[type="text"], input:not([type]), textarea');
    if (!inner || !(visible(h) || visible(inner))) continue;
    done.add(h);
    for (const r of roots) r.querySelectorAll(ANY_SEL).forEach((x) => done.add(x));
    const forLabel = h.id ? document.querySelector(`label[for="${CSS.escape(h.id)}"]`) : null;
    const text = (forLabel && textOf(forLabel)) || labelFor(h);
    if (!text) continue;
    deepHosts.add(h);
    const hint = attrHint(h);
    if (inner.tagName === "SELECT") {
      const options = selectOptions(inner).filter((o) => !(o.value === "" && PLACEHOLDER_OPTION.test(clean(o.text)))).map((o) => clean(o.text));
      if (options.length) add({ text, options, multiple: inner.multiple }, { kind: "select", el: inner, host: h, hint });
    } else if (inner.matches(`${COMBO_SEL}, button[aria-haspopup], [role="button"][aria-expanded]`)) {
      const options = data.withOptions === false ? [] : (await comboOptions(inner)).slice(0, 300);
      add({ text, options, multiple: false }, { kind: "combo", el: inner, host: h, multiple: false, options, hint });
    } else if (!inner.readOnly) {
      add({ text }, { kind: "text", el: inner, host: h, hint });
    }
  }
  if (redrawn && pass < 2) {
    await sleep(300);
    await collect(pass + 1);
  }
  }


  // ----- scan / fill / check -----

  const isChecked = (el) =>
    el.__jfHost && (el.__jfHost.checked === true || el.__jfHost.hasAttribute("checked") || el.__jfHost.getAttribute("aria-checked") === "true") ? true
      : el.matches("input") ? el.checked : el.matches(TOGGLE_SEL) ? el.getAttribute("aria-pressed") === "true" : el.getAttribute("aria-checked") === "true";
  const isEmpty = (f) => {
    if (f.kind === "text" && f.dateParts) return f.dateParts.some((p) => !String(p.el.value || "").trim());
    if (f.kind === "text") return !(f.el.isContentEditable ? f.el.innerText : f.el.value).trim();
    if (f.kind === "select") return !f.el.value;
    if (f.kind === "choice" || f.kind === "toggle") return !f.members.some(isChecked);
    // Workday empties its upload box after each upload and lists the file below it (file-upload-item).
    if (f.kind === "file") return !f.el.files?.length && !f.el.closest('[data-automation-id="attachments-FileUpload"]')?.querySelector('[data-automation-id="file-upload-item"]');
    if (f.kind === "consent") return !isChecked(f.el);
    if (f.kind === "combo") {
      if (f.prompt) return !promptChips(f.el).length;
      // A web component's dropdown (ADP's <wfn-dropdown-list> State): the component holds the
      // value, and shows the chosen option somewhere in its shadow root, not in its typing box.
      if (f.host && hostHasValue(f)) return false;
      // A dropdown button still showing its placeholder ("Select One", "Please select").
      if (f.el.tagName === "BUTTON" || f.el.getAttribute("role") === "button") return PLACEHOLDER_OPTION.test(clean(f.el.innerText));
      // A dropdown that is a (read-only) text box showing its choice (HubSpot's "Platform Interest"):
      // empty while the box is. Not react-select's typing box, empty beside its chosen value.
      if (f.el.tagName === "INPUT" && !String(f.el.value || "").trim()) {
        const CHOSEN = '[class*="single-value" i], [class*="singleValue"], [class*="multi-value" i], [class*="multiValue"], [class*="selection__rendered"]';
        let box = f.el.parentElement;
        for (let i = 0; box && i < 3 && !box.querySelector(CHOSEN); i++) box = box.parentElement;
        return !(box && [...box.querySelectorAll(CHOSEN)].some((n) => visible(n) && clean(n.innerText) && !PLACEHOLDER_OPTION.test(clean(n.innerText))));
      }
    }
    return false;
  };
  /** A web component's dropdown has a value: its `value` property, or the option Fill picked shows in it. */
  function hostHasValue(f) {
    const h = f.host;
    if (!h?.isConnected) return false;
    let v;
    try {
      v = h.value;
    } catch {
      v = undefined;
    }
    if (typeof v === "string" ? v.trim() && !PLACEHOLDER_OPTION.test(clean(v)) : Array.isArray(v) ? v.length > 0 : v != null && typeof v === "object") return true;
    if (!f.picked) return false;
    // What it shows, not its (closed or open) option list.
    let shownText = "";
    for (const r of shadowRootsIn(h)) {
      const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const p = n.parentElement;
        if (p && !p.closest(`${OPTION_SEL}, [role="listbox"]`) && visible(p)) shownText += ` ${n.nodeValue}`;
      }
    }
    const input = f.el?.tagName === "INPUT" ? clean(f.el.value) : "";
    // (Not the norm() below: this runs in mode "check" too, which returns before it is set.)
    const n = (x) => String(x || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return n(`${shownText} ${input}`).includes(n(f.picked));
  }
  const isRequired = (f) => {
    if (f.req) return true; // said by the question's own markup (ADP's "qLabel required")
    const el = f.el || f.members?.[0];
    if (el?.required || el?.getAttribute("aria-required") === "true") return true;
    // A web component's control (ADP's <wfn-dropdown-list required="true">): the component says it.
    if (f.host && /^(true|required|)$/i.test(String(f.host.getAttribute("required") ?? "x"))) return true;
    // Workday: its dropdown's aria-label ends in "Required"; its question has <abbr title="required">.
    if (/\brequired$/i.test(clean(el?.getAttribute?.("aria-label")))) return true;
    if (el?.closest?.("fieldset")?.querySelector('legend abbr[title="required" i]')) return true;
    // "Label*" or "*By checking this box…"
    if (/\*\s*$/.test(String(f.text || "")) || /^\s*\*/.test(String(f.label || ""))) return true;
    // Form builders that mark the field wrapper (Gravity Forms, Formidable…).
    // Forminator: <div class="forminator-field required"> (Real Soft's SMS-consent box).
    return !!el?.closest('[aria-required="true"], .gfield_contains_required, .frm_required_field, .required-field, .forminator-field.required');
  };
  const selectOptions = (el) => [...el.options].filter((o) => !o.disabled && !PLACEHOLDER_OPTION.test(clean(o.text)));
  const optionsOf = (f) =>
    f.kind === "select" ? selectOptions(f.el).map((o) => clean(o.text))
      : f.kind === "choice" ? f.members.map(optionLabel)
      : f.kind === "toggle" ? f.members.map((b) => clean(b.innerText))
      : f.kind === "combo" && f.options?.length ? f.options
      : undefined;

  if (mode === "scan") {
    // Scoped to a dialog that isn't open (or not in this frame): nothing to read here.
    if (data.root && !scoped) return [];
    const start = fields.length;
    await collect();
    return fields.slice(start).map((f, i) => {
      const el = f.el || f.members?.[0];
      return {
        id: start + i,
        kind: f.kind,
        text: f.text || "",
        hint: f.hint || "",
        type: f.dateParts ? `date-${f.dateParts.map((p) => p.part).join("-")}` : el?.type || "",
        group: entryOf(el),
        autocomplete: el?.getAttribute?.("autocomplete") || "",
        multiple: !!f.multiple || (f.kind === "select" && !!f.el.multiple),
        options: optionsOf(f),
        required: isRequired(f),
        empty: isEmpty(f),
        label: f.label || "",
      };
    });
  }

  const short = (s) => {
    const t = clean(s);
    return t.length > 80 ? t.slice(0, 77) + "…" : t;
  };
  // Fields the page has hidden since (Workday's To date once "I currently work here" is ticked) or removed aren't asked any more.
  const shown = (f) => {
    const el = f.el || f.members?.[0];
    if (!el?.isConnected) return false;
    if (f.kind === "file") return true;
    return f.members ? f.members.some(choiceVisible) : choiceVisible(el) || (!!f.host && visible(f.host));
  };
  if (mode === "check") return fields.filter((f) => isRequired(f) && isEmpty(f) && shown(f)).map((f) => short(f.text || f.hint) || "(unlabelled field)");

  // ----- fill: apply the app's plan -----

  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  // Human-like input (lib/human.js, installed before Fill): click the field, type key by key.
  const H = globalThis.__jfHuman;
  /** Put a value in a field like a person: click it, type it (a <select>: pick the option). */
  async function setValue(el, value, { blur = true } = {}) {
    if (H) return el instanceof HTMLSelectElement ? H.pick(el, value) : H.type(el, value, { blur });
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    fire(el, "input");
    fire(el, "change");
    if (blur) {
      el.blur();
      fire(el, "blur");
    }
  }
  /** A real-looking click (some widgets listen to pointer/mouse down, others to click). */
  const press = async (el) => {
    if (H) return H.click(el);
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const E = type.startsWith("pointer") && typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      el.dispatchEvent(new E(type, { bubbles: true, cancelable: true, view: window }));
    }
    el.click();
  };
  const keyDown = (el, k, code) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, keyCode: code, which: code, bubbles: true, cancelable: true }));
  /** Enter as a whole key press: down, press, up. Workday's search boxes search on its keyup, not keydown. */
  const pressEnter = (el) => {
    for (const type of ["keydown", "keypress", "keyup"]) {
      el.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, charCode: type === "keypress" ? 13 : 0, bubbles: true, cancelable: true, composed: true, view: window }));
    }
  };
  const flash = (el) => {
    const target = el.matches?.("input[type=radio], input[type=checkbox], input[type=file]") ? el.labels?.[0] || el.parentElement : el;
    if (!target?.style) return;
    const old = target.style.outline;
    target.style.outline = "2px solid #2ecc71";
    setTimeout(() => (target.style.outline = old), 2500);
  };

  // Custom dropdowns only show their options once opened, so their option is matched here.
  const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const ALIASES = { usa: "united states", us: "united states", "u s a": "united states", "united states of america": "united states", uk: "united kingdom", y: "yes", n: "no" };
  // Phone device type: "Mobile" answers "Cell Phone" (Workday), and the other way.
  const PHONE_TYPES = {
    cell: "mobile", "cell phone": "mobile", cellphone: "mobile", cellular: "mobile", "cellular phone": "mobile",
    "mobile phone": "mobile", "mobile number": "mobile", "cell number": "mobile",
    // "Personal Cell Phone" (next to "Work Cell Phone") is the "Mobile" answer; a work cell is not.
    "personal cell phone": "mobile", "personal cell": "mobile", "personal cellphone": "mobile", "personal mobile": "mobile",
    "personal mobile phone": "mobile", "mobile personal": "mobile", "cell personal": "mobile", "cell phone personal": "mobile",
    "mobile phone personal": "mobile", "home cell": "mobile", "home cell phone": "mobile", "home mobile": "mobile",
    "land line": "landline", "landline phone": "landline",
  };
  const normOpt = (s) => ALIASES[norm(s)] || PHONE_TYPES[norm(s)] || norm(s);
  const optionScore = (label, answer) => {
    const x = normOpt(label), y = normOpt(answer);
    if (!x || !y) return 0;
    if (x === y) return 3;
    if (y.startsWith(x + " ") || x.startsWith(y + " ")) return 2;
    const [a, b] = x.length <= y.length ? [x, y] : [y, x];
    const words = new Set(b.split(" "));
    return a.length >= 3 && a.split(" ").every((w) => words.has(w)) ? 1 : 0;
  };
  const bestNode = (nodes, answer) => {
    let best = null, top = 0;
    for (const n of nodes) {
      const sc = optionScore(n.innerText || n.textContent, answer);
      if (sc > top) [best, top] = [n, sc];
    }
    return best;
  };

  // Places ("Bartlett, IL, USA" vs "Bartlett, Illinois, United States"): compared part by part,
  // with US state / Canadian province codes and country names written out.
  const REGIONS = {
    al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut",
    de: "delaware", dc: "district of columbia", fl: "florida", ga: "georgia", hi: "hawaii", id: "idaho", il: "illinois",
    in: "indiana", ia: "iowa", ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland",
    ma: "massachusetts", mi: "michigan", mn: "minnesota", ms: "mississippi", mo: "missouri", mt: "montana",
    ne: "nebraska", nv: "nevada", nh: "new hampshire", nj: "new jersey", nm: "new mexico", ny: "new york",
    nc: "north carolina", nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon", pa: "pennsylvania",
    ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah",
    vt: "vermont", va: "virginia", wa: "washington", wv: "west virginia", wi: "wisconsin", wy: "wyoming",
    pr: "puerto rico", ab: "alberta", bc: "british columbia", mb: "manitoba", nb: "new brunswick",
    nl: "newfoundland and labrador", ns: "nova scotia", on: "ontario", pe: "prince edward island", qc: "quebec", sk: "saskatchewan",
  };
  const COUNTRIES = { ...ALIASES, "u s": "united states", america: "united states", "great britain": "united kingdom", gb: "united kingdom", england: "united kingdom", uae: "united arab emirates" };
  /** "Bartlett, IL, USA" -> ["bartlett", "illinois", "united states"]. */
  const placeParts = (s) =>
    String(s || "").split(",").map((p, i) => {
      const n = norm(p);
      return COUNTRIES[n] || (i > 0 && REGIONS[n]) || n;
    }).filter(Boolean);
  const COUNTRY_NAMES = new Set(Object.values(COUNTRIES));
  /**
   * The option for a place answer: same city, and the same state / region when the answer has
   * one (a country may be left out of the option). Among those, the one sharing most parts.
   */
  const bestPlace = (nodes, answer) => {
    const want = placeParts(answer);
    if (want.length < 2) return null;
    const [city, ...rest] = want;
    const required = rest.filter((p) => !COUNTRY_NAMES.has(p));
    let best = null, top = -1;
    for (const n of nodes) {
      const have = placeParts(n.innerText || n.textContent);
      if (have[0] !== city) continue;
      const joined = ` ${have.join(" ")} `;
      if (!required.every((p) => have.includes(p) || joined.includes(` ${p} `))) continue;
      const sc = rest.filter((p) => have.includes(p)).length * 10 - have.length; // fewer extra parts wins ties
      if (sc > top) [best, top] = [n, sc];
    }
    return best;
  };

  /** Pick one value in a custom dropdown (typing into typeaheads). Returns null or why it failed. */
  // Same steps as the LinkedIn extension's contact form: open (click, else ArrowDown), pick
  // the option (typing first for type-to-search boxes), close what is still open.
  async function fillCombo(f, w) {
    const el = f.el;
    const input = (el.matches("input:not([readonly])") && el) || el.querySelector("input:not([readonly])");
    // Only those on screen: a web component may keep its options hidden in its shadow root until
    // opened (ADP's <sdf-select-simple>), and those are the ones to read.
    const before = new Set($$(OPTION_SEL).filter(visible));
    const expanded = () => el.getAttribute("aria-expanded") === "true";
    const listed = () => {
      const ids = `${el.getAttribute("aria-controls") || ""} ${el.getAttribute("aria-owns") || ""}`.trim();
      const fromIds = (ids ? ids.split(/\s+/) : []).flatMap((id) => {
        const n = byId(id);
        return n ? (n.matches(OPTION_SEL) ? [n] : [...n.querySelectorAll(OPTION_SEL)]) : [];
      });
      return fromIds.length ? fromIds : $$(OPTION_SEL).filter((o) => !before.has(o) && visible(o));
    };
    // Open: aria-expanded, or (dropdown buttons without ARIA) its options are on screen.
    const isOpen = () => expanded() || listed().some(visible);
    const close = async () => {
      if (isOpen()) {
        await press(el);
        await sleep(150);
      }
      if (isOpen()) closeMenu(el);
      el.blur();
      await sleep(100);
    };
    el.scrollIntoView({ block: "center" });
    await press(el);
    await sleep(300);
    if (!expanded() && !listed().some(visible)) {
      el.focus();
      keyDown(el, "ArrowDown", 40);
      await sleep(300);
    }
    // Options that render a moment later (Workday's Prefix, State…): wait for them before picking.
    // (Not type-to-search boxes: theirs show once typed into.)
    for (let t = 0; !input && t < 2000 && !listed().some(visible); t += 150) await sleep(150);
    const pick = () => bestNode(listed(), w) || bestPlace(listed(), w);
    let opt = pick();
    // Type-to-search: the box itself, or the search box the dropdown opened.
    const typeIn = input || $$('[role="searchbox"], input[type="search"]').find(visible);
    if (!opt && typeIn) {
      // "Bartlett, IL, USA" may find nothing as typed: then "Bartlett, Illinois", "Bartlett, IL",
      // and the city alone. An option must still have the answer's state, so a search for
      // "Bartlett" never picks Bartlett, Tennessee for Bartlett, Illinois.
      const raw = w.split(",").map((s) => s.trim()).filter(Boolean);
      const parts = placeParts(w);
      const cap = (s) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
      const queries = [w];
      if (raw.length > 1) {
        const region = parts.slice(1).find((p) => !COUNTRY_NAMES.has(p));
        if (region) queries.push(`${raw[0]}, ${cap(region)}`, `${raw[0]}, ${raw[1]}`);
        queries.push(raw[0]);
      }
      for (const q of [...new Set(queries)]) {
        await setValue(typeIn, q, { blur: false });
        await sleep(800);
        if ((opt = pick())) break;
      }
      // A one-part answer ("Bartlett"): the option starting with it.
      if (!opt && raw.length === 1) {
        const key = norm(raw[0]);
        opt = listed().find((o) => norm(o.innerText || o.textContent).startsWith(key)) || null;
      }
    }
    if (!opt) {
      await close();
      return `no option matches "${w}"`;
    }
    const optText = clean(opt.innerText || opt.textContent);
    opt.scrollIntoView({ block: "nearest" });
    await press(opt);
    await sleep(250);
    if (isOpen()) await close();
    if (f.host) {
      // A web component's list (ADP's State): checked that it took the option; else picked once more
      // (opened again, the option clicked), then with the keys (its search box, ArrowDown, Enter).
      f.picked = optText;
      await sleep(250);
      if (isEmpty(f)) {
        await press(el);
        await sleep(400);
        const again = listed().find((o) => clean(o.innerText || o.textContent) === optText) || pick();
        if (again) {
          await press(again);
          await sleep(300);
        }
        if (isOpen()) await close();
      }
      if (isEmpty(f) && typeIn) {
        typeIn.focus();
        await setValue(typeIn, optText, { blur: false });
        await sleep(600);
        keyDown(typeIn, "ArrowDown", 40);
        await sleep(150);
        keyDown(typeIn, "Enter", 13);
        await sleep(300);
        if (isOpen()) await close();
      }
      // (Said only of a required one: the check after Fill would list it anyway.)
      if (isRequired(f) && isEmpty(f)) return `picked "${optText}", but the list still shows no choice`;
    }
    return null;
  }

  /**
   * Rippling's open date calendar ([data-calendar-id="datepicker-date-panel"]): click the day
   * `want` ({ year, month, day }), its cells labelled "December 3, 2026". Moves to the date's
   * month with the next / previous buttons when another month shows. true when picked; a reason
   * when the day can't be picked (disabled: outside the dates the form allows); null when no
   * calendar is open.
   */
  async function pickCalendarDay(want) {
    const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    const name = MONTH_NAMES[Number(want.month) - 1];
    const day = String(Number(want.day));
    if (!name || !Number(want.day)) return null;
    const panel = () => [...document.querySelectorAll('[data-calendar-id="datepicker-date-panel"]')].find(visible);
    const label = new RegExp(`\\b${name}\\b\\W+0?${day}\\b\\W+${want.year}\\b|\\b0?${day}\\b\\W+${name}\\b\\W+${want.year}\\b`, "i");
    const cellIn = (p) => [...p.querySelectorAll('[role="gridcell"][aria-label]')].find((c) => label.test(c.getAttribute("aria-label")));
    if (!panel()) {
      await sleep(250); // the calendar opens a moment after the click
      if (!panel()) return null;
    }
    // The month shown: its cells' labels ("November 30, 2026"…); move toward the wanted month.
    const target = Number(want.year) * 12 + Number(want.month) - 1;
    for (let i = 0; i < 24 && panel() && !cellIn(panel()); i++) {
      const p = panel();
      const shown = [...p.querySelectorAll('[role="gridcell"][aria-label]')]
        .map((c) => c.getAttribute("aria-label").toLowerCase())
        .map((l) => {
          const mi = MONTH_NAMES.findIndex((n) => l.includes(n));
          const y = (l.match(/\b(19|20)\d{2}\b/) || [])[0];
          return mi >= 0 && y ? Number(y) * 12 + mi : null;
        })
        .filter((x) => x != null);
      if (!shown.length) break;
      // The month most cells belong to (leading / trailing days of other months aside).
      const counts = new Map();
      for (const s of shown) counts.set(s, (counts.get(s) || 0) + 1);
      const now = [...counts].sort((a, b) => b[1] - a[1])[0][0];
      const forward = target > now;
      const btn = [...p.querySelectorAll('button, [role="button"]')].find((b) =>
        visible(b) && (forward ? /\bnext\b/i : /\bprev(ious)?\b/i).test(`${b.getAttribute("aria-label") || ""} ${b.getAttribute("data-testid") || ""} ${b.title || ""}`),
      );
      if (!btn) break;
      if (H) await H.click(btn, { focus: false });
      else btn.click();
      await sleep(200);
    }
    const p = panel();
    const cell = p && cellIn(p);
    if (!cell) return p ? `the calendar has no day ${want.month}/${want.day}/${want.year}` : null;
    if (cell.getAttribute("aria-disabled") === "true" || cell.getAttribute("data-disabled") === "true") {
      return `the calendar doesn't allow ${want.month}/${want.day}/${want.year} (outside the dates the form allows)`;
    }
    const hit = cell.firstElementChild || cell;
    if (H) await H.click(hit, { focus: false });
    else hit.click();
    await sleep(250);
    return true;
  }

  // ---- Workday controls: its search lists (fillPrompt) and its MM / YYYY date boxes (fillDateParts).
  // The scan's Workday checks (isPrompt, chips, entry numbers, beecatcher…) stay where they are read. ----

  /**
   * Pick `w` in Workday's search list (isPrompt), like a person: click its box, which opens a list
   * of categories ("Job Board", "Social Media", "Website", "Other"…); click the one that matches the
   * answer (for "How did you hear about us?" also the kind of source it is: LinkedIn -> Social Media
   * or Job Board…), else "Other"; its sub-list of radio items shows: click the one that matches,
   * else "Other" again. A category that has neither: back to the list, "Other", then "Other".
   * When the list doesn't open, the answer is searched (typed, Enter) and the matching item clicked.
   * Returns null when chosen, or why not.
   */
  async function fillPrompt(f, w) {
    const input = f.el;
    const box = input.closest(PROMPT_BOX) || input.parentElement;
    const labelOf = (n) => clean(n.getAttribute?.("data-automation-label") || n.innerText || n.textContent);
    const has = () => promptChips(input).some((c) => optionScore(labelOf(c).replace(/\s*press delete.*$/i, ""), w) >= 1);
    if (has()) return null; // already chosen (Workday puts United States of America (+1) in by itself)
    // One answer only (How did you hear, Country Phone Code): an item chosen already stays, and no
    // second one is added. The list takes several (multiselect), so a second Fill would add another.
    if (!f.multiple && promptChips(input).length) return null;
    const chips0 = promptChips(input).length;
    // A one-answer list got an item since we started: Workday chooses a search's only match by
    // itself ("Job Boards" -> "Another online job board"), worded otherwise than the answer.
    const gotChip = () => !f.multiple && promptChips(input).length > chips0;
    const boxText0 = clean(box.innerText);
    const ITEM = '[data-automation-id="promptOption"], [data-automation-id="promptLeafNode"], [role="option"]';
    // The row a search-only list (School or University, Skills) shows before a search, or when a
    // search finds nothing: not an item to pick.
    const PLACEHOLDER = /^(no (items|results|matches|options)( found)?|nothing found)\.?$/i;
    /**
     * The open list's items on screen (the outermost of nested ones). Not the chosen items: this
     * box's or another search list's (Country Phone Code's "United States of America (+1)" is a
     * role="option" with a promptOption too), nor anything in another field's box.
     */
    const items = () => {
      // The open list's own box when Workday shows one (activeListContainer): only its items.
      const pop = $$('[data-automation-id="activeListContainer"]').filter((p) => visible(p) && (!p.closest(PROMPT_BOX) || p.closest(PROMPT_BOX).contains(input))).pop();
      const all = (pop ? [...pop.querySelectorAll(ITEM)] : $$(ITEM)).filter(
        (n) =>
          visible(n) &&
          !n.closest('[data-automation-id="selectedItemList"], [data-automation-id="selectedItem"]') &&
          !box.contains(n) &&
          !(n.closest(PROMPT_BOX) && !n.closest(PROMPT_BOX).contains(input)) &&
          labelOf(n) &&
          !PLACEHOLDER.test(labelOf(n))
      );
      return all.filter((n) => !all.some((o) => o !== n && o.contains(n)));
    };
    /** The list is open but empty: it shows only "No Items." (a search-only list before a search). */
    const emptyShown = () =>
      $$(`[data-automation-id="activeListContainer"], ${ITEM}`).some(
        (n) => visible(n) && !box.contains(n) && !(n.closest(PROMPT_BOX) && !n.closest(PROMPT_BOX).contains(input)) && PLACEHOLDER.test(labelOf(n)),
      );
    /** The list's header says the search found nothing ("No matches found"). */
    const noMatches = () => $$('[data-automation-id="promptTitle"]').some((t) => visible(t) && /^no (matches|results|items)\b/i.test(clean(t.innerText)));
    /** The list is still loading its options (a spinner, "Loading…", aria-busy). */
    const loading = () =>
      $$('[data-automation-id*="loading" i], [data-automation-id*="spinner" i], [aria-busy="true"], [role="progressbar"]').some((x) => visible(x) && !x.closest("header, nav")) ||
      items().some((n) => /^(loading|searching)\b/i.test(labelOf(n)));
    /**
     * Wait for the list's options to load: items on screen (new ones, after `old`), not loading,
     * and the same for a moment (Workday fills the list in after the click). Returns them.
     * `before`: the list's labels when a search was started ("a|b|c"): until it shows something
     * else, it is not the search's answer yet.
     */
    const waitItems = async (ms, old = null, before = null) => {
      let last = "";
      let same = 0;
      let empty = 0;
      for (let t = 0; t < ms; t += 150) {
        if (before != null && (has() || gotChip())) return []; // the search's one item, chosen by Workday itself
        const now = items();
        // Opened, loaded, nothing in it ("No Items.") for ~0.5 s: no need to wait on.
        empty = !now.length && !loading() && emptyShown() ? empty + 1 : 0;
        if (empty >= 3) return [];
        const sig = now.map(labelOf).join("|");
        const ready = now.length && !loading() && (!old || now.some((n) => !old.has(labelOf(n)))) && (before == null || sig !== before);
        same = ready && sig === last ? same + 1 : 0;
        if (same >= 3) return now; // unchanged for ~0.5 s
        last = sig;
        await sleep(150);
      }
      return items().filter((n) => !/^(loading|searching)\b/i.test(labelOf(n)));
    };
    const hearAbout = /hear|source|refer|find out|learn about/i.test(f.text);
    // The answer's kind of source -> the category it is in.
    const RELATED = [
      [/linked ?in|facebook|twitter|instagram|tiktok|youtube|social/i, /social/i],
      // "Recruiting Boards", "Career Boards", "Employment Websites" are job boards too.
      [/indeed|glassdoor|dice|ziprecruiter|monster|careerbuilder|built ?in|wellfound|job ?(board|site|posting|search)/i, /job ?(board|site|posting)|online job|\bboards?\b|employment (site|website)/i],
      [/website|career (site|page)|careers|google|search engine|online|internet|web/i, /website|career|online|internet|web|search/i],
      [/friend|referr|employee|colleague|word of mouth/i, /referr|employee|friend|word of mouth/i],
      [/recruit|agency|headhunt|staffing/i, /recruit|agency|staffing/i],
      [/fair|event|conference|university|campus|school|college/i, /fair|event|conference|campus|university|college/i],
    ];
    const OTHER = /^other\b/i;
    // "Job Boards" = "Job Board", "Websites" = "Website".
    const single = (s) => String(s).replace(/\b(\p{L}{3,}?)(ies)\b/gu, "$1y").replace(/\b(\p{L}{3,}?[^s])s\b/gu, "$1");
    const matchIn = (list) => {
      let best = null;
      let top = 0;
      for (const n of list) {
        const sc = Math.max(optionScore(labelOf(n), w), optionScore(single(labelOf(n)), single(w)));
        if (sc > top) [best, top] = [n, sc];
      }
      return top >= 1 ? best : null;
    };
    const relatedIn = (list) => {
      if (!hearAbout) return null;
      for (const [answer, category] of RELATED) {
        if (!answer.test(w)) continue;
        const n = list.find((x) => category.test(labelOf(x)) && !OTHER.test(labelOf(x)));
        if (n) return n;
      }
      // Last: an item sharing a word with the answer ("Job Boards" -> "Recruiting Boards").
      const words = (s) => single(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length >= 4 && !/^(about|from|with|other|your|this|that)$/.test(x));
      const mine = new Set(words(w));
      return list.find((x) => !OTHER.test(labelOf(x)) && words(labelOf(x)).some((t) => mine.has(t))) || null;
    };
    const otherIn = (list) => list.find((x) => OTHER.test(labelOf(x))) || null;
    /**
     * In the sub-list of a category the answer chose ("Job Boards" -> Indeed, LinkedIn…), with no
     * match and no Other in it: an item of that category's kind, else the first. Any item under
     * the answer's own category says what the answer says.
     */
    const kindIn = (list, parent) => {
      if (!hearAbout || !list.length) return null;
      for (const [answer, category] of RELATED) {
        if (!category.test(parent)) continue;
        const n = list.find((x) => answer.test(labelOf(x)) && !OTHER.test(labelOf(x)));
        if (n) return n;
      }
      return list[0];
    };
    /**
     * The item is chosen: a chip in the box, Workday's data-automation-checked="Checked" (or a
     * checked radio), or the box shows it. Not aria-selected: Workday sets that on the item merely
     * highlighted (the first one, as soon as the list opens).
     */
    const picked = (n) => {
      if (promptChips(input).length > chips0 || has()) return true;
      if (n.matches?.('[data-automation-checked="Checked"], [data-uxi-multiselectlistitem-isselected="true"]') || n.querySelector?.('[data-automation-checked="Checked"], [data-uxi-multiselectlistitem-isselected="true"]')) return true;
      const radio = n.querySelector?.('input[type="radio"], input[type="checkbox"]');
      if (radio?.checked) return true;
      if (n.querySelector?.('[role="radio"][aria-checked="true"], [role="checkbox"][aria-checked="true"]')) return true;
      const now = clean(box.innerText);
      return now !== boxText0 && now.toLowerCase().includes(labelOf(n).toLowerCase());
    };
    /**
     * Click an item where Workday listens: its promptLeafNode (the row's inner box, whose onClick
     * selects it), or the radio in it; a click on the outer role="option" row does nothing.
     */
    const clickItem = async (n) => {
      const leaf = n.matches('[data-automation-id="promptLeafNode"]') ? n : n.querySelector('[data-automation-id="promptLeafNode"]');
      const radio = (leaf || n).querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
      const target = radio && visible(radio) ? radio : leaf || n.querySelector('[data-automation-id="promptOption"]') || n;
      target.scrollIntoView({ block: "nearest" });
      await press(target);
      await sleep(700);
    };
    const clearButton = () => [...box.closest('[data-automation-id="multiSelectContainer"]')?.querySelectorAll('[data-automation-id="clearSearchButton"]') || []].find(visible) || null;
    /** Empty the search box. Workday's × (clearSearchButton) also opens the list. */
    const clearSearch = async () => {
      const x = clearButton();
      if (x) {
        await press(x);
        await sleep(300);
        return true;
      }
      if (input.value) {
        await setValue(input, "", { blur: false });
        await sleep(200);
      }
      return false;
    };
    const closeList = async () => {
      if (items().length) closeMenu(input);
      // Never leave search text in the box: Workday searches it on blur, and while it is there a
      // click on the box doesn't open the list.
      if (input.value || clearButton()) await clearSearch();
      if (items().length) closeMenu(input);
      input.blur();
      await sleep(300);
    };
    /**
     * Open the list. Workday's box opens it on a click only while it holds no search: so first the
     * search is cleared (its × opens the list), then the box clicked, then (empty box) Enter, which
     * opens it too, then the list icon.
     */
    const openList = async () => {
      let list = items();
      if (list.length) return waitItems(8000); // open already: let it finish loading
      if (input.value || clearButton()) {
        if (await clearSearch()) list = await waitItems(8000);
      }
      const tries = [
        () => press(input),
        async () => {
          if (input.value) await setValue(input, "", { blur: false });
          input.focus();
          pressEnter(input);
        },
        async () => {
          const icon = box.closest('[data-automation-id="multiSelectContainer"]')?.querySelector('[data-automation-id="promptIcon"], [data-automation-id="promptSearchButton"]');
          if (icon) await press(icon);
        },
      ];
      for (const t of tries) {
        if (list.length || emptyShown()) break; // open, with nothing to pick: search instead
        await t();
        list = await waitItems(8000);
      }
      return list;
    };
    /**
     * Click through the list (up to 4 levels). "match": the matching item, else (first level) its
     * kind of source, else Other; "any": as "match", else the first item; "other": Other at every level. Returns "chosen", "stuck" (a
     * sub-list with no match and no Other) or "none" (nothing to click).
     */
    const walk = async (list, mode) => {
      let parent = ""; // the category clicked to reach this level
      for (let level = 0; level < 4 && list.length; level++) {
        const n =
          mode === "other"
            ? otherIn(list)
            : matchIn(list) || relatedIn(list) || otherIn(list) || (level ? kindIn(list, parent) : mode === "any" ? list[0] : null);
        if (!n) return level ? "stuck" : "none";
        parent = labelOf(n);
        const seen = new Set(list.map(labelOf));
        const shown = new Set(list);
        await clickItem(n);
        if (picked(n)) return "chosen";
        const next = await waitItems(6000, seen); // its sub-list, once loaded
        // Its items: the ones not shown before (by element: "Other" may be in both lists).
        const fresh = next.filter((x) => !shown.has(x));
        if (!fresh.length) return picked(n) || !items().length ? "chosen" : "none";
        list = fresh;
      }
      return "none";
    };

    input.scrollIntoView({ block: "center" });
    // 1. Click the box and pick in its list.
    let list = await openList();
    const opened = list.length > 0 || emptyShown();
    let shown = "";
    if (list.length) {
      const seenItems = list.map(labelOf);
      let r = await walk(list, "match");
      if (r !== "chosen" && hearAbout) {
        // That category had neither the answer nor Other: from the top, Other, then Other.
        await closeList();
        list = await openList();
        r = list.length ? await walk(list, "other") : "none";
      }
      await closeList();
      if (r === "chosen") return null;
      // What the list showed, so the report says what was there to pick from.
      shown = seenItems.slice(0, 10).map((t) => `“${t}”`).join(", ") + (seenItems.length > 10 ? "…" : "");
      // How did you hear: the list shows only the rows on screen (Sentara's ends at "I am a Current
      // Sentara Health employee…": its "Job Board" / "Website" rows are further down), so it is
      // searched below (the answer, then "Job Board", "Online"… "Other").
    }
    // 2. Search (type the answer, Enter) and click the matching item: the list didn't open, opened
    // empty (School or University and Skills show "No Items." until searched), or had no match in
    // its first page.
    // Typing clicks the box first, which opens the whole list again (Field of Study: Accounting,
    // Actuarial Science…): the search's answer is the list once it differs from that one.
    /** Search `term` and click the matching item. Returns { r: "chosen" | …, list, searched }. */
    const search = async (term, any) => {
      await setValue(input, term, { blur: false });
      const before = items().map(labelOf).join("|");
      pressEnter(input);
      let found = await waitItems(8000, null, before);
      // A search that finds one item: Workday chooses it by itself and closes the list.
      if (has() || gotChip()) {
        await closeList();
        return { r: "chosen", list: [], searched: true };
      }
      // A search that finds nothing: Workday says "No matches found" above the whole list again.
      const none = noMatches();
      if (none) found = [];
      // `any`: a search for a kind of source (How did you hear): any item it finds will do.
      const hit = matchIn(found) || (hearAbout ? relatedIn(found) || otherIn(found) || (any ? found[0] : null) : null);
      const r = hit ? await walk([hit], any ? "any" : "match") : "none";
      const searched = opened || none || emptyShown(); // read before the list is closed
      await closeList();
      return { r: r === "chosen" || gotChip() ? "chosen" : r, list: found, searched };
    };
    const s = await search(w, false);
    if (s.r === "chosen") return null;
    // How did you hear: a box that has no item for the answer's words (or whose list didn't open on
    // a freshly loaded step): search the usual kinds of source, then Other.
    if (hearAbout) {
      for (const term of ["Job Board", "Online", "Indeed", "LinkedIn", "Website", "Internet", "Other"]) {
        if (optionScore(term, w) >= 1) continue; // searched already
        if ((await search(term, true)).r === "chosen") return null;
      }
    }
    list = s.list;
    const found = list.slice(0, 10).map((n) => `“${labelOf(n)}”`).join(", ") + (list.length > 10 ? "…" : "");
    if (list.length) return `no item matches "${w}"; searching it found ${found}`;
    if (shown) return `no item matches "${w}"; the list showed ${shown}, and searching it found nothing`;
    return s.searched ? `searching "${w}" found nothing` : "its list did not open";
  }

  /**
   * A date typed in parts (Workday's MM / YYYY boxes). `value`: "03/2021", "2021-03-15", "2021",
   * "Mar 2021"… Each box gets its part, typed like a person. Null when done, else why not.
   */
  async function fillDateParts(f, value) {
    const v = String(value || "").trim();
    const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let y = "", m = "", d = "";
    let x;
    if ((x = v.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/))) [, y, m, d = ""] = x;
    else if ((x = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [, m, d, y] = x;
    else if ((x = v.match(/^(\d{1,2})[\/.-](\d{4})$/))) [, m, y] = x;
    else {
      y = (v.match(/\b(19|20)\d{2}\b/) || [""])[0];
      const mi = MONTHS.findIndex((n) => new RegExp(`(^|[^a-z])${n}`, "i").test(v));
      if (mi >= 0) m = String(mi + 1);
    }
    if (!y) return `"${v}" is not a date`;
    const want = { year: y, month: m ? m.padStart(2, "0") : "01", day: d ? d.padStart(2, "0") : "01" };
    // Rippling's date box (MM / DD / YYYY): typed in one go like a person, "12032026", from its
    // first box; each full box moves the focus to the next one by itself.
    const ripplingBox = f.dateParts[0].el.closest('[data-title="Date"]');
    if (ripplingBox && H?.typeChar) {
      const els = f.dateParts.map((p) => p.el);
      if (els.some((e) => !e.isConnected)) return "the field is gone (the form changed): grab again";
      els[0].scrollIntoView({ block: "nearest" });
      await H.click(els[0]);
      await sleep(150);
      for (const p of f.dateParts) {
        for (const ch of want[p.part]) {
          // Where the page put the focus (the next box once one is full); this part's box otherwise.
          const active = els.find((e) => e === document.activeElement || e.getRootNode()?.activeElement === e);
          H.typeChar(active && els.indexOf(active) >= els.indexOf(p.el) ? active : p.el, ch);
          await sleep(70 + Math.random() * 60);
        }
        await sleep(80); // the page moves the focus a moment later (setTimeout)
      }
    } else
    for (const p of f.dateParts) {
      if (!p.el.isConnected) return "the field is gone (the form changed): grab again";
      p.el.scrollIntoView({ block: "nearest" });
      const now = String(p.el.value || "").replace(/^0+/, "");
      if (now && now === want[p.part].replace(/^0+/, "")) continue;
      if (H) {
        await H.click(p.el);
        await H.type(p.el, want[p.part], { blur: false });
      } else await setValue(p.el, want[p.part], { blur: false });
      await sleep(150);
    }
    const last = f.dateParts.at(-1).el;
    // Rippling opens a calendar when its date box is clicked: Escape closes it (and the box then
    // shows what the form kept: the boxes empty again when it refused the date).
    const box = last.closest('[data-title="Date"]');
    if (box) {
      // Its calendar is open (clicking the box opens it): pick the day there too, as a person
      // would; the form keeps a picked day even when the typed parts didn't take.
      const picked = await pickCalendarDay(want);
      if (typeof picked === "string") {
        keyDown(last, "Escape", 27);
        return picked;
      }
      // Picking closes the calendar; else Escape does.
      if ([...document.querySelectorAll('[data-calendar-id="datepicker-date-panel"]')].some(visible)) {
        keyDown(last, "Escape", 27);
        await sleep(250);
      }
    }
    last.blur();
    fire(last, "blur");
    flash(f.dateParts[0].el.parentElement || f.dateParts[0].el);
    await sleep(200);
    const off = f.dateParts.filter((p) => String(p.el.value || "").replace(/^0+/, "") !== want[p.part].replace(/^0+/, ""));
    if (!off.length) return null;
    if (f.dateParts.every((p) => !String(p.el.value || "").trim())) return `the form refused the date ${v} (outside the dates it allows?)`;
    return `the date shows ${f.dateParts.map((p) => p.el.value || "?").join("/")}, not ${v}`;
  }

  /** Apply one planned action. Returns null on success, or why it failed. */
  async function apply(f, a) {
    const el = f.el;
    const choose = new Set(a.choose || []);
    if (f.kind === "text" && f.dateParts) return fillDateParts(f, a.value);
    if (f.kind === "text") {
      el.scrollIntoView({ block: "nearest" });
      if (H && (el.type === "date" || el.type === "datetime-local" || el.type === "month" || (H.isDateBox(el) && H.datePicker(el, a.value)))) {
        // A calendar: the date picked (any sensible date when the answer isn't one).
        await H.date(el, a.value);
      } else if (H && el.isContentEditable) {
        await H.type(el, a.value);
      } else if (el.isContentEditable) {
        // Rich-text editors listen to editing commands, not to innerText changes.
        el.focus();
        document.getSelection().selectAllChildren(el);
        if (!document.execCommand("insertText", false, a.value)) el.innerText = a.value;
        fire(el, "input");
        el.blur();
        fire(el, "blur");
      } else {
        let v = String(a.value);
        if (el.type === "number") v = (v.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+(\.\d+)?/) || [""])[0];
        // A phone box that starts with its country's dial code ("+1": HubSpot's phone field): kept in
        // front of a number without one, else the box reads "312…" as "+31 2…" (the Netherlands).
        const dial = el.type === "tel" && String(el.value || "").trim().match(/^\+\d{1,4}$/);
        if (dial && /^[\d(]/.test(v.trim())) v = `${dial[0]} ${v.trim()}`;
        if (el.maxLength > 0 && v.length > el.maxLength) v = v.slice(0, el.maxLength);
        await setValue(el, v);
        // A box with its own format (Cognizant's Contact Number: pattern="[0-9]{10,16}") that the
        // browser says the value doesn't match: a phone number as it asks (digits only, then with
        // the country's code, then "+1…"). Anything else is left as typed (its check says so).
        if (el.validity?.patternMismatch && /^\+?[\d\s().-]{7,}$/.test(v.trim())) {
          const digits = v.replace(/\D/g, "");
          for (const w of [digits, digits.length === 10 ? `1${digits}` : "", `+${digits.length === 10 ? "1" : ""}${digits}`]) {
            if (!w || (el.maxLength > 0 && w.length > el.maxLength)) continue;
            await setValue(el, w);
            if (!el.validity.patternMismatch) break;
          }
        }
      }
      flash(el);
      return null;
    }
    if (f.kind === "select") {
      const picks = selectOptions(el).filter((o) => choose.has(clean(o.text)));
      if (!picks.length) return `no option matches "${a.value}"`;
      if (el.multiple) {
        if (H) await H.click(el);
        for (const o of el.options) o.selected = picks.includes(o);
        fire(el, "input");
        fire(el, "change");
      } else await setValue(el, picks[0].value);
      flash(el);
      return null;
    }
    if (f.kind === "toggle") {
      const pick = f.members.find((b) => choose.has(clean(b.innerText)));
      if (!pick) return `no option matches "${a.value}"`;
      if (!isChecked(pick)) await press(pick);
      flash(pick);
      return null;
    }
    if (f.kind === "lone") {
      if (isChecked(el) !== !!a.check) await press(el);
      flash(el);
      return null;
    }
    if (f.kind === "choice") {
      const picks = f.members.filter((m) => choose.has(optionLabel(m)));
      if (!picks.length) return `no option matches "${a.value}"`;
      // Wait (up to `ms`) for the box to show `on`: some widgets update their state a moment later.
      const settles = async (m, on, ms = 1000) => {
        for (let t = 0; t < ms && isChecked(m) !== on; t += 100) await sleep(100);
        return isChecked(m) === on;
      };
      /**
       * The box shows `on` and still does a moment later. Workday's Self Identify: a box ticked
       * right after a text field lost the focus (Name, Date) turns itself off again ~0.6–1 s later,
       * when the page's update for that field lands with the step as it was before the click.
       */
      const holds = async (m, on) => (await settles(m, on)) && (await sleep(1200), isChecked(m) === on);
      const missed = [];
      for (const m of f.members) {
        const want = picks.includes(m);
        // Radios: only click the chosen one. Checkboxes: match the answer exactly.
        if (want ? !isChecked(m) : f.multiple && isChecked(m)) {
          // Click until it holds: the box, then its label (a click on the box itself didn't take
          // on Workday's disability list), then the box again. Never while it already shows the
          // answer: a second click would undo the first.
          const label = m.labels?.[0];
          // A web component's radio: its own input, then the component itself.
          for (const target of [m, label || m.__jfHost || m, m.__jfHost || m]) {
            if (isChecked(m) !== want) await press(target);
            if (await holds(m, want)) break;
          }
          if (isChecked(m) !== want) missed.push(optionLabel(m));
        }
        if (want) flash(m);
      }
      if (missed.length) return `the page did not take the click on ${missed.map((x) => `"${x}"`).join(", ")}`;
      return null;
    }
    if (f.kind === "combo") {
      let reason = null;
      for (const cand of [a.value, ...(a.alternatives || [])]) {
        reason = null;
        const values = f.multiple ? String(cand).split(/\s*[,|;]\s*|\n+/).map((s) => s.trim()).filter(Boolean) : [String(cand).trim()];
        if (f.prompt && f.multiple && values.length > 1) {
          // A list of several (Skills): add each item Workday knows; one it lacks doesn't fail the rest.
          const missed = [];
          for (const w of values) if (await fillPrompt(f, w)) missed.push(w);
          reason = missed.length < values.length ? null : `none of ${values.map((w) => `"${w}"`).join(", ")} was found in its list`;
        } else for (const w of values) if ((reason = await (f.prompt ? fillPrompt(f, w) : fillCombo(f, w)))) break;
        if (!reason) break;
      }
      el.blur();
      if (!reason) flash(el);
      return reason;
    }
    return "unsupported field";
  }

  const report = { done: [], failed: [], consentDone: [], attached: null };
  if (data.resume) {
    const f = fields[data.resume.id];
    try {
      const file = data.resume.file;
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], file.name, { type: file.type }));
      f.el.files = dt.files;
      fire(f.el, "input");
      fire(f.el, "change");
      flash(f.el);
      report.attached = file.name;
    } catch (e) {
      report.failed.push({ id: data.resume.id, reason: `resume upload: ${e.message}` });
    }
  }
  for (const c of data.consent || []) {
    const f = fields[c.id];
    if (!f) continue;
    if (!isChecked(f.el)) await press(f.el);
    flash(f.el);
    report.consentDone.push(c.id);
  }
  for (const a of data.actions || []) {
    const f = fields[a.id];
    let reason;
    try {
      // Fill uses the fields Grab questions found: if the page was reloaded or changed since, grab again.
      let el = f && (f.el || f.members?.[0]);
      // The page drew the field again (same id): ADP swaps its State box for a list once its
      // Country is set. The same kind of box: filled there. Another kind (a text box turned into a
      // list): left to the read after Fill (lib/other.js fillStep), which finds it as a new field.
      let redrawn = false;
      if (f?.el && !el.isConnected && !f.host) {
        // By its id, else its name, else what its label (same text as before) now points at.
        const byLabel = () => {
          const want = clean(f.text).toLowerCase();
          const l = want && [...scope.querySelectorAll("label")].find((x) => visible(x) && textOf(x).toLowerCase() === want);
          if (!l) return null;
          return (l.htmlFor && byId(l.htmlFor)) || (l.id && scope.querySelector(`[aria-labelledby~="${CSS.escape(l.id)}"]`)) || null;
        };
        const now = (el.id && byId(el.id)) || (el.name && scope.querySelector(`[name="${CSS.escape(el.name)}"]`)) || byLabel();
        if (now && now !== el && now.tagName === el.tagName && now.type === el.type && (visible(now) || visible(now.parentElement))) f.el = el = now;
        else redrawn = !!now;
      }
      reason = !f ? "the page changed since Grab questions: grab again"
        : redrawn ? "the page drew this field again as another kind of field"
        : !el?.isConnected ? "the field is gone (the form changed): grab again"
        : await apply(f, a);
    } catch (e) {
      reason = e.message;
    }
    if (reason) report.failed.push({ id: a.id, reason });
    else report.done.push(a.id);
  }
  return report;
}
