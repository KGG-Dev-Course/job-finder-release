// Human-like input for Fill. Every filler (lib/page.js, the site fillers in lib/sites/) puts
// values on the page the way a person does: click the field, then type the answer one character
// at a time, or pick the option, or choose a date in the calendar.
//
// Why: when you click Fill, the side panel has the keyboard focus, not the page. The page then
// gets no focus events, and some fields ignore a value that arrives without them. So:
//   withHumanInput(tabId, fn)  runs Fill with the DevTools protocol's focus emulation on: the page
//                              acts focused (focus/blur events, the caret, :focus) while you are
//                              in the panel. Chrome shows "Site Bidder started debugging this
//                              browser" while it runs.
//   installHuman(tabId, ...)   adds globalThis.__jfHuman to the page's frames (in the world the
//                              filler runs in): click, type, clear, pick, date, settle.

//
// Settings → "Bid like a human" turns it on or off (setHumanInput). Off: Fill sets the values
// directly, as it did before (no debugger, no __jfHuman in the page).
//
// Real mouse (not used by Fill yet; for specific clicks that need it): installRealMouse(tabId)
// adds globalThis.__jfReal to the page. `await __jfReal.click(el)` moves the real system cursor
// and clicks with it through the Mouse server (lib/mouse.js, mouse-server/mouse_server.py), and
// resolves false when it can't (server not running, element covered or tiny, a <select> or file
// input, which would open Chrome's own popups), so the caller then clicks its usual way.
// `await __jfReal.clickAt(x, y)` / `__jfReal.clickArea(rect)` do the same for a point / area
// (CSS px in that frame's viewport) instead of an element.
// realMouseBridge is added to the same frames in the ISOLATED world (it can message the
// extension; the MAIN world can't). removeRealMouse(tabId) takes __jfReal away again.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let humanOn = true;
/** Settings → "Bid like a human". */
export function setHumanInput(on) {
  humanOn = !!on;
}
export const humanInput = () => humanOn;

// ---------- focus emulation (extension side) ----------

let active = null; // { tabId, sessions: Set } while a Fill runs

function onEvent(source, method, params) {
  if (!active || source.tabId !== active.tabId || method !== "Target.attachedToTarget") return;
  // Frames from other sites (embedded application forms) are their own targets: focused too.
  const t = { tabId: active.tabId, sessionId: params.sessionId };
  chrome.debugger.sendCommand(t, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  chrome.debugger.sendCommand(t, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  if (params.waitingForDebugger) chrome.debugger.sendCommand(t, "Runtime.runIfWaitingForDebugger").catch(() => {});
}

/**
 * Run `fn()` with the tab acting focused. Keeps the debugger when it was already attached
 * (Remote view); without the debugger (Chrome refused it), `fn` still runs.
 */
export async function withHumanInput(tabId, fn) {
  if (!humanOn) return fn();
  const t = { tabId };
  let ours = false;
  let on = false;
  try {
    await chrome.debugger.attach(t, "1.3");
    ours = true;
  } catch (e) {
    on = /already attached/i.test(e?.message || ""); // Remote view has it: use it, leave it
  }
  if (ours || on) {
    active = { tabId };
    if (!chrome.debugger.onEvent.hasListener(onEvent)) chrome.debugger.onEvent.addListener(onEvent);
    await chrome.debugger.sendCommand(t, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    await chrome.debugger.sendCommand(t, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  }
  try {
    return await fn();
  } finally {
    active = null;
    if (ours) {
      await chrome.debugger.detach(t).catch(() => {});
      noteDebuggerDetached();
    }
  }
}

/**
 * When our debugger last left a tab. Chrome keeps its "started debugging this browser" banner up
 * for a few seconds after that (BANNER_CLOSE_DELAY), then closes it.
 */
let detachedAt = 0;
const BANNER_CLOSE_DELAY = 5000;
export function noteDebuggerDetached() {
  detachedAt = Date.now();
}

/**
 * Wait until Chrome's "Site Bidder started debugging this browser" banner is gone from the tab and
 * the page has stopped resizing for it (the banner takes height from the page while it shows, so a
 * point read before it closes lands somewhere else after). Used before Submit, right after Fill.
 * Chrome closes the banner only some seconds after the debugger leaves: until then the page's
 * height holds still with the banner up, so a steady height alone does not mean it is gone. It is
 * gone once the page grows back (the banner's height returned to it). Gives up after `max` ms (the
 * Remote view keeps the debugger, and its banner, for good).
 */
export async function afterDebugBanner(tabId, max = 15000) {
  const start = Date.now();
  const left = () => max - (Date.now() - start);
  const attached = async () => (await chrome.debugger.getTargets().catch(() => [])).some((t) => t.tabId === tabId && t.attached);
  // 1. The debugger is off the tab.
  let wasOn = false;
  while (left() > 0) {
    if (!(await attached())) break;
    wasOn = true;
    await sleep(150);
  }
  if (wasOn) {
    if (left() <= 0) return; // still attached (Remote view): its banner stays
    noteDebuggerDetached(); // left just now (not by us): its banner closes some seconds later
  }
  const height = async () => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, injectImmediately: true, func: () => innerHeight }).catch(() => []);
    return r?.result ?? null;
  };
  // 2. The banner has closed: the page grows back by its height. Only waited for while the banner
  // can still be up (the debugger left less than BANNER_CLOSE_DELAY ago, plus some slack).
  const until = detachedAt ? detachedAt + BANNER_CLOSE_DELAY + 2500 : 0;
  const base = await height();
  if (base != null) {
    while (Date.now() < until && left() > 0) {
      await sleep(150);
      const h = await height();
      if (h != null && h > base) break;
      if (await attached()) return; // the debugger came back (Remote view, another Fill)
    }
  }
  // 3. The page has stopped resizing for it: the same height for a few reads in a row.
  let last = await height();
  let same = 0;
  while (same < 3 && left() > 0) {
    await sleep(150);
    const h = await height();
    same = h != null && h === last ? same + 1 : 0;
    last = h;
  }
}

/**
 * Add globalThis.__jfHuman to these frames (all when null) in `world` ("ISOLATED" or "MAIN").
 * With "Bid like a human" off, it is removed instead (an earlier Fill may have added it), so the
 * fillers set values directly.
 */
export async function installHuman(tabId, frameIds = null, world = "ISOLATED") {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  const func = humanOn ? humanInPage : removeHumanInPage;
  await chrome.scripting.executeScript({ target, world, func }).catch(() => {});
}

/**
 * Real mouse: add globalThis.__jfReal to these frames (all when null) in `world` ("ISOLATED" or
 * "MAIN"), and its bridge in the ISOLATED world. Code then run in those frames can call
 * `await globalThis.__jfReal.click(el)` (true: the real cursor clicked it).
 */
export async function installRealMouse(tabId, frameIds = null, world = "ISOLATED") {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  await chrome.scripting.executeScript({ target, world: "ISOLATED", func: realMouseBridge }).catch(() => {});
  await chrome.scripting.executeScript({ target, world, func: realClickInPage }).catch(() => {});
}

/** Real mouse: take globalThis.__jfReal away from these frames (all when null) in `world`. */
export async function removeRealMouse(tabId, frameIds = null, world = "ISOLATED") {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  await chrome.scripting.executeScript({ target, world, func: removeRealInPage }).catch(() => {});
}

/** Runs in the page: takes globalThis.__jfHuman away. */
function removeHumanInPage() {
  delete globalThis.__jfHuman;
}

// ---------- in the page ----------

/**
 * Runs in the page's ISOLATED world (self-contained): the real-mouse bridge. Answers the
 * "jf-real-click" event that click() sends on an element: acks at once ("jf-real-ack"), then
 * clicks the element with the real cursor and reports "jf-real-done" ({ id, ok }).
 */
export function realMouseBridge() {
  // The bridge answers events the page itself could send too: it only clicks for a while after
  // Site Bidder installs it (each install, before Site Bidder clicks, arms it again). This world
  // is the extension's: the page can't change the time.
  globalThis.__jfRealArmedUntil = Date.now() + 120_000;
  if (globalThis.__jfRealBridge) return;
  globalThis.__jfRealBridge = true;
  const armed = () => Date.now() < (globalThis.__jfRealArmedUntil || 0);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);

  // The last trusted mousemove: where this frame's viewport really is on the screen.
  let sample = null;
  const where = () => `${window.screenX},${window.screenY},${window.outerWidth},${window.outerHeight},${window.devicePixelRatio}`;
  addEventListener("mousemove", (e) => {
    if (e.isTrusted) sample = { sx: e.screenX, sy: e.screenY, cx: e.clientX, cy: e.clientY, at: where() };
  }, true);
  const fresh = () => (sample && sample.at === where() ? sample : null); // the window moved: stale

  function geometry() {
    const base = { dpr: devicePixelRatio, screenX, screenY, outerWidth, outerHeight };
    // The frame's place in the top viewport (same-site frames only; else unknown).
    let frameX = 0;
    let frameY = 0;
    let w = window;
    try {
      while (w !== w.top) {
        const fe = w.frameElement;
        if (!fe) throw new Error("cross-site frame");
        const r = fe.getBoundingClientRect();
        frameX += r.left + fe.clientLeft;
        frameY += r.top + fe.clientTop;
        w = w.parent;
      }
      return { ...base, frameX, frameY, topInnerWidth: w.innerWidth, topInnerHeight: w.innerHeight };
    } catch {
      return { ...base, frameX: null, frameY: null, topInnerWidth: null, topInnerHeight: null };
    }
  }

  /** A point in `el` that a click would really land on (nothing over it there), or null. */
  function pointIn(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 3 || r.height < 3) return null;
    const root = typeof el.getRootNode?.().elementFromPoint === "function" ? el.getRootNode() : document;
    const hits = (x, y) => {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
      const hit = root.elementFromPoint(x, y);
      if (!hit) return false;
      if (hit === el || el.contains(hit)) return true;
      const label = hit.closest?.("label");
      return !!label && (label.contains(el) || label.control === el);
    };
    for (let i = 0; i < 4; i++) {
      // Somewhere near the middle first, then the exact middle.
      const k = i < 3 ? 1 / 4 : 0;
      const cx = r.left + r.width / 2 + rand(-r.width * k, r.width * k);
      const cy = r.top + r.height / 2 + rand(-r.height * k, r.height * k);
      if (hits(cx, cy)) return { cx, cy, dx: cx - r.left, dy: cy - r.top };
    }
    return null;
  }

  const ask = (op, p) =>
    chrome.runtime.sendMessage({ type: "jf-mouse-click", op, point: { cx: p.cx, cy: p.cy }, geo: geometry(), sample: fresh() }).catch(() => null);

  async function realClick(el) {
    if (!el?.isConnected) return false;
    if (el.matches?.("select, option, input[type=file]")) return false; // they open Chrome's own popups
    // Out of view (or partly): scroll it to the middle first, like a person would.
    const v = el.getBoundingClientRect();
    if (v.top < 0 || v.left < 0 || v.bottom > innerHeight || v.right > innerWidth) {
      el.scrollIntoView({ block: "center", inline: "nearest" });
      await sleep(rand(150, 300));
    }
    const p = pointIn(el);
    if (!p) return false;
    // 1. Move there: an estimate until the browser has seen the cursor in this frame.
    const moved = await ask("move", p);
    if (!moved?.success) return false;
    await sleep(rand(40, 90));
    // 2. Click the same spot of the element, measured again (now from the real cursor, and the
    //    element may have moved with hover effects).
    const r = el.getBoundingClientRect();
    const same = { cx: r.left + p.dx, cy: r.top + p.dy };
    const q = same.cx < r.right && same.cy < r.bottom ? same : pointIn(el);
    if (!q) return false;
    const done = await ask("click", q);
    return !!done?.success;
  }

  addEventListener("jf-real-click", (e) => {
    if (!armed()) return; // no ack: the caller clicks the ordinary way
    const el = e.composedPath()[0];
    const id = String(e.detail || "");
    e.stopImmediatePropagation();
    document.dispatchEvent(new CustomEvent("jf-real-ack", { detail: id }));
    realClick(el).catch(() => false).then((ok) =>
      document.dispatchEvent(new CustomEvent("jf-real-done", { detail: JSON.stringify({ id, ok }) })));
  }, true);

  /** Click the point (x, y) (CSS px in this frame's viewport) with the real cursor. */
  async function realClickAt(x, y) {
    if (!(x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)) return false; // not on screen
    const p = { cx: x, cy: y };
    // 1. Move there (an estimate until the browser has seen the cursor in this frame).
    const moved = await ask("move", p);
    if (!moved?.success) return false;
    await sleep(rand(40, 90));
    // 2. Click: measured again from the real cursor, so it lands exactly on the point.
    const done = await ask("click", p);
    return !!done?.success;
  }

  addEventListener("jf-real-click-at", (e) => {
    if (!armed()) return;
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    e.stopImmediatePropagation();
    document.dispatchEvent(new CustomEvent("jf-real-ack", { detail: d.id }));
    realClickAt(Number(d.x), Number(d.y)).catch(() => false).then((ok) =>
      document.dispatchEvent(new CustomEvent("jf-real-done", { detail: JSON.stringify({ id: d.id, ok }) })));
  }, true);
}

/**
 * Runs in the page's ISOLATED world, after installRealMouse (self-contained). A test of the
 * real mouse: adds a button over the page, clicks it with the
 * real cursor the same way Fill does, and tells whether the page got a real (trusted) click.
 * Returns { ok, x, y, error }.
 */
export async function realMouseTestInPage() {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = "Site Bidder: real mouse test";
  b.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:50%;top:40%;transform:translate(-50%,-50%);" +
    "padding:14px 22px;font:600 15px system-ui,sans-serif;color:#fff;background:#2563eb;border-radius:10px;" +
    "box-shadow:0 6px 24px rgba(0,0,0,.3);cursor:pointer";
  let got = null;
  b.addEventListener("click", (e) => (got = { trusted: e.isTrusted, x: e.clientX, y: e.clientY }));
  document.documentElement.appendChild(b);
  try {
    // Exactly what every filler does: real click, else the old way (not here: it is a test).
    if (!globalThis.__jfReal) return { ok: false, error: "the real mouse is not set up in this page" };
    const sent = await globalThis.__jfReal.click(b);
    await new Promise((r) => setTimeout(r, 150));
    if (got?.trusted) return { ok: true, x: got.x, y: got.y };
    return { ok: false, error: sent ? "the cursor clicked, but not on the test button (the position is off)" : "the Mouse server refused or could not click (see its window)" };
  } finally {
    setTimeout(() => b.remove(), 600);
  }
}

/**
 * Runs in the page (self-contained), in the filler's world: defines globalThis.__jfReal, the
 * one way every filler clicks with the real mouse:
 *   await __jfReal.click(el)  → true: the real cursor clicked `el`; false: it could not (no
 *                               bridge, server not running, `el` hidden, covered or a <select>),
 *                               so the caller clicks the way it did before.
 *   await __jfReal.clickAt(x, y) → moves the real cursor to the point (x, y) and clicks it.
 *                               x, y: CSS px in THIS frame's viewport (getBoundingClientRect
 *                               coordinates). true: clicked; false: could not (point off screen,
 *                               no bridge, server not running).
 *   await __jfReal.clickArea(area) → clicks a random point near the middle of `area`
 *                               ({ x | left, y | top, width, height }, same px as clickAt), e.g.
 *                               el.getBoundingClientRect() or flow.js's rectOf(el).
 * Only there after installRealMouse.
 */
export function realClickInPage() {
  if (globalThis.__jfReal?.v === 2) return;
  let seq = 0;
  function click(el) {
    return request(el, "jf-real-click", (id) => id);
  }
  function clickAt(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return Promise.resolve(false);
    return request(document, "jf-real-click-at", (id) => JSON.stringify({ id, x, y }));
  }
  function clickArea(area) {
    if (!area) return Promise.resolve(false);
    const left = area.x ?? area.left;
    const top = area.y ?? area.top;
    const w = area.width ?? 0;
    const h = area.height ?? 0;
    // Somewhere in the middle half, like a person aiming at it.
    const x = left + w / 2 + (Math.random() - 0.5) * (w / 2);
    const y = top + h / 2 + (Math.random() - 0.5) * (h / 2);
    return clickAt(x, y);
  }
  // Sends `type` on `target` to the bridge (detail from detailOf(id)) and waits for its answer.
  function request(target, type, detailOf) {
    return new Promise((resolve) => {
      if (!target?.isConnected) return resolve(false);
      const id = `${Date.now().toString(36)}-${++seq}`;
      let acked = false;
      let timer = 0;
      const onAck = (e) => { if (e.detail === id) acked = true; };
      const finish = (ok) => {
        clearTimeout(timer);
        document.removeEventListener("jf-real-done", onDone);
        resolve(ok);
      };
      const onDone = (e) => {
        let d;
        try { d = JSON.parse(e.detail); } catch { return; }
        if (d?.id === id) finish(!!d.ok);
      };
      document.addEventListener("jf-real-ack", onAck);
      document.addEventListener("jf-real-done", onDone);
      // Events reach the listeners of every world synchronously: no ack = no bridge here.
      target.dispatchEvent(new CustomEvent(type, { detail: detailOf(id), bubbles: true, composed: true }));
      document.removeEventListener("jf-real-ack", onAck);
      if (!acked) return finish(false);
      timer = setTimeout(() => finish(false), 20_000);
    });
  }
  globalThis.__jfReal = { v: 2, click, clickAt, clickArea };
}

/** Runs in the page: takes globalThis.__jfReal away (removeRealMouse). */
function removeRealInPage() {
  delete globalThis.__jfReal;
}

/** Runs in the page (self-contained): defines globalThis.__jfHuman. */
export function humanInPage() {
  if (globalThis.__jfHuman?.v === 2) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const protoOf = (el) =>
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  /** The value setter React/Vue/Angular track (so they notice the change). */
  const setNative = (el, v) => Object.getOwnPropertyDescriptor(protoOf(el), "value").set.call(el, v);
  const KEYCODES = { Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ArrowDown: 40, ArrowUp: 38, Delete: 46, " ": 32 };
  const codeOf = (ch) => (/^[a-z]$/i.test(ch) ? `Key${ch.toUpperCase()}` : /^\d$/.test(ch) ? `Digit${ch}` : ch === " " ? "Space" : ch.length === 1 ? "" : ch);
  const keyCodeOf = (ch) => KEYCODES[ch] || (ch.length === 1 ? ch.toUpperCase().charCodeAt(0) : 0);
  const keyEvent = (el, type, key) =>
    el.dispatchEvent(new KeyboardEvent(type, { key, code: codeOf(key), keyCode: keyCodeOf(key), which: keyCodeOf(key), charCode: type === "keypress" ? key.charCodeAt(0) : 0, bubbles: true, cancelable: true, composed: true, view: window }));

  const isFocused = (el) => {
    const root = el.getRootNode?.() || document;
    return (root.activeElement || document.activeElement) === el;
  };

  /**
   * Focus the element with its focus events. A page without the window's focus (the side panel
   * has it, and focus emulation is off) moves the focus silently: then the events are sent here,
   * so fields that wait for them (calendars, masks, "touched" validation) still react.
   */
  function focusOn(t) {
    if (isFocused(t)) return;
    let got = false;
    const mark = () => (got = true);
    t.addEventListener("focus", mark, true);
    try { t.focus({ preventScroll: true }); } catch { /* not focusable */ }
    t.removeEventListener("focus", mark, true);
    if (!got && isFocused(t)) {
      t.dispatchEvent(new FocusEvent("focus", { bubbles: false, composed: true }));
      t.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    }
  }

  /** Move the pointer to the element and click it: hover, press, focus, release, click. */
  async function click(el, { focus = true } = {}) {
    if (!el?.isConnected) return;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    await sleep(rand(60, 140));
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2 + rand(-r.width / 6, r.width / 6);
    const y = r.top + r.height / 2 + rand(-r.height / 6, r.height / 6);
    const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x + window.screenX, screenY: y + window.screenY, button: 0 };
    const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    const ptr = { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true };
    el.dispatchEvent(new P("pointerover", ptr));
    el.dispatchEvent(new MouseEvent("mouseover", at));
    el.dispatchEvent(new P("pointermove", ptr));
    el.dispatchEvent(new MouseEvent("mousemove", at));
    await sleep(rand(30, 80));
    el.dispatchEvent(new P("pointerdown", { ...ptr, buttons: 1 }));
    const down = el.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1, detail: 1 }));
    // A real press focuses what it lands on (the page may cancel that, like a real browser).
    if (focus && down) {
      const target = el.matches?.("input, textarea, select, button, [tabindex], [contenteditable], a[href]") ? el : el.closest?.("input, textarea, select, button, [tabindex], [contenteditable]") || el;
      focusOn(target);
    }
    await sleep(rand(40, 110));
    el.dispatchEvent(new P("pointerup", ptr));
    el.dispatchEvent(new MouseEvent("mouseup", { ...at, detail: 1 }));
    el.click(); // activation (checkboxes, radios, links, buttons) like a real click
    await sleep(rand(60, 140));
  }

  /** Select what the field holds (the caret at the end when `collapse`). */
  const selectAll = (el) => {
    try { el.select?.(); } catch { /* not selectable */ }
    if (el.isContentEditable) document.getSelection().selectAllChildren(el);
  };

  /** Make sure the field has the focus: click it when it hasn't. */
  async function focusField(el) {
    if (isFocused(el)) return;
    await click(el);
    if (!isFocused(el)) {
      focusOn(el);
      await sleep(30);
    }
  }

  /**
   * The page moved the focus while we type (Rippling's résumé reading focuses the Name box):
   * execCommand edits the focused field, so take the focus back first, caret at the end.
   */
  function keepFocus(el) {
    if (isFocused(el)) return;
    focusOn(el);
    if (!el.isContentEditable) {
      try { el.setSelectionRange(el.value.length, el.value.length); } catch { /* no caret */ }
    }
  }

  /** Empty the field like select-all + Backspace. */
  async function clear(el) {
    await focusField(el);
    const has = el.isContentEditable ? !!el.textContent : !!el.value;
    if (!has) return;
    keepFocus(el);
    selectAll(el);
    keyEvent(el, "keydown", "Backspace");
    let done = false;
    try { done = document.execCommand("delete", false); } catch { /* not editable */ }
    if (el.isContentEditable ? el.textContent : el.value) {
      if (el.isContentEditable) el.textContent = "";
      else setNative(el, "");
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
      done = true;
    }
    keyEvent(el, "keyup", "Backspace");
    if (done) await sleep(rand(30, 70));
  }

  /** One character typed: keydown, keypress, beforeinput, the character inserted (input), keyup. */
  function typeChar(el, ch) {
    keepFocus(el);
    keyEvent(el, "keydown", ch);
    keyEvent(el, "keypress", ch);
    const ok = el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType: "insertText", data: ch }));
    if (ok) {
      const before = el.isContentEditable ? el.textContent : el.value;
      let inserted = false;
      try { inserted = document.execCommand("insertText", false, ch); } catch { /* not supported */ }
      const after = el.isContentEditable ? el.textContent : el.value;
      if (!inserted || after === before) {
        // Fields execCommand can't type into (number, email in some pages…): add it ourselves.
        if (el.isContentEditable) el.textContent = before + ch;
        else {
          if (el.maxLength > 0 && before.length >= el.maxLength) return keyEvent(el, "keyup", ch);
          let start = null, end = null;
          try { start = el.selectionStart; end = el.selectionEnd; } catch { /* no caret on this type */ }
          const v = start == null ? before + ch : before.slice(0, start) + ch + before.slice(end);
          setNative(el, v);
          try { if (start != null) el.setSelectionRange(start + 1, start + 1); } catch { /* no caret */ }
        }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: ch }));
      }
    }
    keyEvent(el, "keyup", ch);
  }

  /**
   * Click the field and type `text` one character at a time (what is there is replaced).
   * `blur`: leave the field afterwards (change, then blur), as when you go to the next one.
   */
  async function type(el, text, { blur = true, replace = true } = {}) {
    const v = String(text ?? "");
    await focusField(el);
    if (replace) await clear(el);
    if (!el.isContentEditable) {
      try { el.setSelectionRange(el.value.length, el.value.length); } catch { /* no caret */ }
    }
    // Short answers at a person's pace; long text (cover letters) faster, still key by key.
    const long = v.length > 120;
    for (let i = 0; i < v.length; i++) {
      const ch = v[i];
      if (ch === "\n") {
        keepFocus(el);
        keyEvent(el, "keydown", "Enter");
        let ok = false;
        try { ok = document.execCommand(el.isContentEditable ? "insertParagraph" : "insertLineBreak", false); } catch { /* no */ }
        if (!ok && el instanceof HTMLTextAreaElement) {
          setNative(el, el.value + "\n");
          el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }));
        }
        keyEvent(el, "keyup", "Enter");
      } else typeChar(el, ch);
      if (!long) await sleep(rand(25, 70));
      else if (i % 4 === 3) await sleep(rand(4, 12));
    }
    // A field that reformats or rejects key-by-key input (masks, React state that fell behind):
    // make sure it ends with the whole answer.
    if (!el.isContentEditable && el.value !== v && el.type !== "number" && !(el.maxLength > 0 && v.length > el.maxLength)) {
      const digits = (s) => s.replace(/\D/g, "");
      const masked = digits(el.value) && digits(el.value) === digits(v); // e.g. (555) 123-4567
      if (!masked) {
        setNative(el, v);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: v }));
      }
    }
    // Leaving the field commits it (change). The caller leaving it later: committed now.
    if (blur) await leave(el, { changed: !el.isContentEditable });
    else if (!el.isContentEditable) fire(el, "change");
  }

  /**
   * Leave the field (as when you click the next one): blur, focusout and, for an edited field,
   * change. What the browser doesn't send (the page has no focus) is sent here, once.
   */
  async function leave(el, { changed = false } = {}) {
    await sleep(rand(40, 100));
    const seen = new Set();
    const mark = (e) => seen.add(e.type);
    for (const t of ["blur", "change"]) el.addEventListener(t, mark, true);
    el.blur();
    for (const t of ["blur", "change"]) el.removeEventListener(t, mark, true);
    if (changed && !seen.has("change")) fire(el, "change");
    if (!seen.has("blur")) {
      el.dispatchEvent(new FocusEvent("blur", { bubbles: false, composed: true }));
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    }
  }

  /** A native <select>: click it, choose the option (by value), leave it. */
  async function pick(sel, value) {
    await focusField(sel);
    const before = sel.value;
    setNative(sel, value);
    for (const o of sel.options) if (o.value === value) o.selected = true;
    if (sel.value !== before || value === before) {
      fire(sel, "input");
      fire(sel, "change");
    }
    await leave(sel);
  }

  // ----- dates -----
  const pad = (n) => String(n).padStart(2, "0");
  /** A Date from "2026-12-15", "12/15/2026", "Dec 15, 2026"…; null when unclear. */
  const parseDate = (s) => {
    const t = String(s || "").trim();
    const now = new Date();
    const low = t.toLowerCase();
    if (/\btomorrow\b/.test(low)) return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (/\b(immediate(ly)?|asap|now|today|right away)\b|as soon as possible/.test(low)) return now;
    const words = { a: 1, one: 1, two: 2, three: 3, four: 4, six: 6 };
    const rel = low.match(/\b(\d{1,2}|a|one|two|three|four|six)[\s-]*(day|week|month)s?\b/);
    if (rel) {
      const n = words[rel[1]] || Number(rel[1]);
      return new Date(now.getFullYear(), now.getMonth() + (rel[2] === "month" ? n : 0), now.getDate() + (rel[2] === "day" ? n : rel[2] === "week" ? n * 7 : 0));
    }
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) return +m[1] > 12 ? new Date(+m[3], +m[2] - 1, +m[1]) : new Date(+m[3], +m[1] - 1, +m[2]);
    if (!/\d{4}/.test(t)) return null;
    const d = new Date(t.replace(/(\d)(st|nd|rd|th)\b/g, "$1"));
    return Number.isNaN(d.getTime()) ? null : d;
  };
  /** Any date that works: tomorrow (an earliest start date, usually). */
  const anyDate = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d;
  };
  /** The date written the way the field shows it (its placeholder), MM/DD/YYYY when it doesn't say. */
  const formatFor = (el, d) => {
    const hint = `${el.placeholder || ""} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("data-format") || el.getAttribute("data-date-format") || ""}`.toLowerCase();
    if (/y{4}[-/.]m{1,2}[-/.]d{1,2}/.test(hint)) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (/d{1,2}[-/.]m{1,2}[-/.]y{2,4}/.test(hint)) return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    if (/m{1,2}[-/.]y{2,4}/.test(hint) && !/d/.test(hint)) return `${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
  };
  const DAY_SEL = '[role="gridcell"], td[data-date], td[data-day], button[data-day], [class*="day"]:not([class*="name"]):not([class*="header"]), .flatpickr-day, .react-datepicker__day, .rdp-day, .MuiPickersDay-root, .ui-datepicker-calendar td a';
  const NOT_THIS_MONTH = /outside|other-month|prevMonth|nextMonth|disabled|-old|-new\b/i;
  /** A calendar that opened for the field: the day cell for `d` (this month's), else null. */
  const calendarDay = (d) => {
    const want = String(d.getDate());
    const cells = [...document.querySelectorAll(DAY_SEL)].filter((c) => visible(c) && c.innerText.trim() === want);
    const label = (c) => `${c.getAttribute("aria-label") || ""} ${c.getAttribute("data-date") || ""} ${c.getAttribute("title") || ""}`;
    const exact = cells.find((c) => {
      const l = label(c);
      return l.includes(String(d.getFullYear())) && (l.includes(d.toLocaleString("en-US", { month: "long" })) || l.includes(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`));
    });
    if (exact) return exact;
    return cells.find((c) => !NOT_THIS_MONTH.test(`${c.className} ${c.parentElement?.className || ""}`) && c.getAttribute("aria-disabled") !== "true" && !c.disabled) || null;
  };
  /** Is this text box a date (a date picker's input)? */
  const isDateBox = (el) =>
    el.type === "date" ||
    /\b(mm|dd)[/.-](dd|mm)[/.-]yy|yyyy[/.-]mm|\bdate\b|calendar/i.test(`${el.placeholder || ""} ${el.getAttribute("aria-label") || ""} ${el.name || ""} ${el.id || ""} ${el.className || ""} ${el.getAttribute("aria-haspopup") || ""}`);

  /** Is the answer itself a written date ("12/15/2026", "2026-12-15", "Dec 15, 2026")? Phrases like "right away" are not. */
  const MONTHS = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+\d{4}\b/i;
  const writtenDate = (value) => {
    const t = String(value || "").trim();
    return /^\d{4}-\d{1,2}-\d{1,2}$/.test(t) || /^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(t) || (t.length <= 40 && MONTHS.test(t));
  };

  /**
   * Does this date-looking text box take a date picked from a calendar? Decided by the field
   * first: a date format shown, a calendar it opens, a date-picker widget, or a read-only box (the
   * calendar fills it). A plain text box ("What date are you available to start?") is typed the
   * answer as written ("I can begin right away."), unless the answer is itself a written date.
   */
  const datePicker = (el, value) =>
    /\b(mm|dd)[/.-](dd|mm)[/.-]yy|yyyy[/.-]mm/i.test(`${el.placeholder || ""} ${el.getAttribute("aria-label") || ""}`) ||
    /dialog|grid/i.test(el.getAttribute("aria-haspopup") || "") ||
    /datepicker|date-picker|flatpickr|calendar|react-date|mui.*date|pika/i.test(`${el.className || ""} ${el.parentElement?.className || ""} ${el.parentElement?.parentElement?.className || ""}`) ||
    (el.readOnly && !el.disabled) ||
    writtenDate(value);

  /**
   * A date field: <input type="date"> gets the date picked; a date picker's text box is clicked,
   * the date typed in its format, and the day clicked when its calendar opened. `value` is the
   * answer; when it isn't a date, tomorrow is chosen.
   */
  async function date(el, value) {
    const d = parseDate(value) || anyDate();
    if (el.type === "date" || el.type === "datetime-local" || el.type === "month") {
      await focusField(el);
      const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      setNative(el, el.type === "month" ? iso.slice(0, 7) : el.type === "datetime-local" ? `${iso}T09:00` : iso);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
      fire(el, "change");
      await leave(el);
      return null;
    }
    await type(el, formatFor(el, d), { blur: false });
    await sleep(250);
    const cell = calendarDay(d);
    if (cell) {
      await click(cell, { focus: false });
      await sleep(200);
    }
    await leave(el);
    return null;
  }

  /** Wait until the page has reacted (options loaded, a field appeared). */
  const settle = (ms = 150) => sleep(ms);

  globalThis.__jfHuman = { v: 2, click, type, typeChar, clear, pick, date, isDateBox, datePicker, leave, settle };
}
