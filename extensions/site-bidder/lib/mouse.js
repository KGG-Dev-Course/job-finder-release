// Real mouse (background service worker). With Settings → "Connect to the Mouse server" on, Site
// Bidder keeps one WebSocket open (used by realMouse, and by a page's __jfReal.click after
// installRealMouse in lib/human.js)
// to the Mouse server (mouse-server/mouse_server.py, a small Python app on this computer,
// ws://127.0.0.1:8765). Those clicks are done by moving the REAL system cursor
// along a human-like path and clicking, instead of events sent inside the page. Fill itself
// doesn't use it (it clicks inside the page).
//
// Who does what:
//   page (any world)      __jfReal.click(el) (lib/human.js) asks the bridge to click `el`;
//                         false when it couldn't, so the caller clicks its own way.
//   page (ISOLATED world) the bridge (realMouseBridge, lib/human.js) checks `el` can be clicked
//                         (visible, nothing over it), picks a point in it and asks this worker.
//   this worker           turns the point into screen pixels and sends it to the Mouse server.
//
// Page → screen pixels: the browser's own trusted mousemove events tell exactly where the page's
// viewport is on the screen (event.screenX - event.clientX). Before the first one there is only
// an estimate from the window's size, so a click is done in two steps: "move" to the estimate
// (the page then sees the real cursor and the bridge measures again), then "click" at the
// corrected point.
//
// The Mouse server refuses any point that is not over Chrome ("process": "chrome.exe"), so a
// wrong estimate never clicks into another program. Page zoom is taken into account; very
// different display scaling between monitors is not.

export const MOUSE_URL = "ws://127.0.0.1:8765";
const REQUEST_TIMEOUT_MS = 15_000;
const PING_MS = 20_000;
const ALARM = "jf-mouse";
const IS_MAC = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || "");

let ws = null;
let enabled = false;
let state = "off"; // off | connecting | connected | error
let lastError = "";
let screen = null; // { left, top, width, height } from the server's pong
let retryTimer = 0;
let pingTimer = 0;
let backoff = 0;
let seq = 0;
const pending = new Map(); // id -> { resolve, timer }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const mouseState = () => ({ enabled, state, error: lastError, screen, url: MOUSE_URL });

function setState(s, error = "") {
  state = s;
  lastError = error;
  chrome.runtime.sendMessage({ type: "jf-mouse-changed", ...mouseState() }).catch(() => {});
}

// ---------- connection ----------

function connect() {
  if (!enabled || (ws && ws.readyState <= WebSocket.OPEN)) return;
  clearTimeout(retryTimer);
  setState("connecting", lastError);
  let sock;
  try {
    sock = new WebSocket(MOUSE_URL);
  } catch (e) {
    return retry(e.message);
  }
  ws = sock;
  sock.onopen = async () => {
    backoff = 0;
    const pong = await send({ type: "ping" });
    screen = pong?.screen || null;
    setState("connected");
    clearInterval(pingTimer);
    // Keeps the connection (and so this worker) alive; notices a dead server.
    pingTimer = setInterval(() => send({ type: "ping" }), PING_MS);
  };
  sock.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    p.resolve(m);
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    clearInterval(pingTimer);
    for (const [, p] of pending) { clearTimeout(p.timer); p.resolve({ success: false, error: "disconnected" }); }
    pending.clear();
    if (enabled) retry("The Mouse Server is not running on this computer. Install it (Mouse-Server-Setup.exe) or start it from the Start menu.");
    else setState("off");
  };
  sock.onerror = () => {}; // onclose follows
}

function retry(error) {
  setState("error", error);
  clearTimeout(retryTimer);
  backoff = Math.min(backoff ? backoff * 2 : 1000, 10_000);
  retryTimer = setTimeout(connect, backoff + Math.random() * 300);
}

function disconnect() {
  clearTimeout(retryTimer);
  clearInterval(pingTimer);
  const s = ws;
  ws = null;
  s?.close();
  for (const [, p] of pending) { clearTimeout(p.timer); p.resolve({ success: false, error: "disabled" }); }
  pending.clear();
  setState("off");
}

/** Wait (up to `ms`) for the connection; connects first when needed. */
async function ready(ms = 2500) {
  if (!enabled) return false; // Settings → "Connect to the Mouse server" is off
  connect();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ws?.readyState === WebSocket.OPEN) return true;
    await sleep(50);
  }
  return ws?.readyState === WebSocket.OPEN;
}

/** Send one command and wait for its reply ({ success, error, ... }). */
function send(msg) {
  return new Promise((resolve) => {
    if (ws?.readyState !== WebSocket.OPEN) return resolve({ success: false, error: "not_connected" });
    const id = `sb_${Date.now().toString(36)}_${++seq}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ success: false, error: "timeout" });
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, timer });
    ws.send(JSON.stringify({ ...msg, id }));
  });
}

// ---------- public API (for code in the service worker) ----------

/**
 * Move the real cursor to screen pixel (x, y) and click there (op "click"), or only move
 * (op "move"). Resolves to the server's reply: { success, error? }.
 */
export async function realMouse(op, x, y) {
  if (!(await ready())) return { success: false, error: enabled ? "not_connected" : "disabled" };
  return send({ type: op === "move" ? "move" : "click", x: Math.round(x), y: Math.round(y), process: "chrome.exe" });
}

/**
 * The bridge's page point → physical screen pixels.
 * point: { cx, cy } CSS px in the frame's viewport.
 * geo:   { dpr, screenX, screenY, outerWidth, outerHeight, frameX, frameY, topInnerWidth,
 *          topInnerHeight } (frameX/Y: the frame's place in the top viewport, null when unknown)
 * sample: { sx, sy, cx, cy } of the last trusted mousemove in this frame, or null.
 */
function toScreen(point, geo, sample, zoom) {
  // Windows: display scaling, DIP → physical pixels. macOS: Chrome and the Mouse server both
  // use points (a Retina screen's 2x is not applied), so nothing to scale.
  const scale = IS_MAC ? 1 : geo.dpr / zoom;
  let offX;
  let offY;
  if (sample) {
    // Exact: where the browser itself saw the cursor.
    offX = sample.sx - sample.cx * zoom;
    offY = sample.sy - sample.cy * zoom;
  } else if (geo.frameX != null && geo.topInnerWidth != null) {
    // Estimate: window position + frame borders + the toolbar above the page. A side panel
    // takes width too, so the side border is guessed (≤ 8 px on Windows).
    const dx = geo.outerWidth - geo.topInnerWidth * zoom;
    const border = Math.max(0, Math.min(dx / 2, 8));
    const toolbar = geo.outerHeight - geo.topInnerHeight * zoom - border;
    offX = geo.screenX + border + geo.frameX * zoom;
    offY = geo.screenY + toolbar + geo.frameY * zoom;
  } else {
    return null; // a cross-site frame the cursor has not been over yet
  }
  return { x: Math.round((offX + point.cx * zoom) * scale), y: Math.round((offY + point.cy * zoom) * scale) };
}

/**
 * Where frame `frameId` (now at `url`) is in the top viewport, found from the frames that hold
 * it: { frameX, frameY, topInnerWidth, topInnerHeight } (CSS px), or null.
 */
async function frameOffset(tabId, frameId, url, depth = 0) {
  if (depth > 5 || !url) return null;
  const found = await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, world: "ISOLATED", func: findFrameInPage, args: [url] })
    .catch(() => []);
  const top = found.find((r) => r.frameId === 0)?.result;
  const hit = found.find((r) => r.frameId !== frameId && r.result?.rect);
  if (!top || !hit) return null;
  const { x, y } = hit.result.rect;
  if (hit.frameId === 0) return { frameX: x, frameY: y, topInnerWidth: top.innerWidth, topInnerHeight: top.innerHeight };
  const up = await frameOffset(tabId, hit.frameId, hit.result.href, depth + 1);
  return up && { ...up, frameX: up.frameX + x, frameY: up.frameY + y };
}

/** Runs in each frame (self-contained): the content box of the <iframe> showing `url`, if here. */
function findFrameInPage(url) {
  const shadowOf = (el) => {
    try { return chrome.dom?.openOrClosedShadowRoot?.(el) || el.shadowRoot || null; } catch { return el.shadowRoot || null; }
  };
  const frames = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.tagName === "IFRAME" || el.tagName === "FRAME") frames.push(el);
      const sr = shadowOf(el);
      if (sr) walk(sr);
    }
  };
  walk(document);
  const parse = (u) => { try { return new URL(u, location.href); } catch { return null; } };
  const want = parse(url);
  const base = { href: location.href, innerWidth, innerHeight };
  if (!want) return base;
  const srcOf = (f) => parse(f.getAttribute("src") || "");
  const page = (u) => u && u.origin + u.pathname;
  const f =
    frames.find((f) => srcOf(f)?.href === want.href) ||
    frames.find((f) => page(srcOf(f)) === page(want)) ||
    (() => {
      const same = frames.filter((f) => srcOf(f)?.origin === want.origin);
      return same.length === 1 ? same[0] : null; // the frame navigated: only when it is the only one
    })();
  if (!f) return base;
  const r = f.getBoundingClientRect();
  const st = getComputedStyle(f);
  return {
    ...base,
    rect: { x: r.left + f.clientLeft + (parseFloat(st.paddingLeft) || 0), y: r.top + f.clientTop + (parseFloat(st.paddingTop) || 0) },
  };
}

// ---------- wiring ----------

export function initMouse() {
  chrome.storage.local.remove("realMouse"); // the old Settings → "Use the real mouse" (removed)
  // Settings → "Connect to the Mouse server" (storage "mouseConnect"): connect / disconnect.
  chrome.storage.local.get("mouseConnect").then(({ mouseConnect }) => {
    enabled = !!mouseConnect;
    if (enabled) connect();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !("mouseConnect" in changes)) return;
    enabled = !!changes.mouseConnect.newValue;
    if (enabled) { backoff = 0; connect(); } else disconnect();
  });
  // Chrome may stop this worker while the server is down: the alarm starts it (and connect) again.
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((a) => a.name === ALARM && enabled && connect());

  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg?.type === "jf-mouse-state") {
      respond(mouseState());
      return false;
    }
    if (msg?.type === "jf-mouse-reconnect") {
      // Connect now (a test, or the user just started the server) instead of waiting for the retry.
      backoff = 0;
      ready().then(() => respond(mouseState()));
      return true;
    }
    if (msg?.type === "jf-mouse-click") {
      // From the bridge in a page frame.
      const tabId = sender.tab?.id;
      if (tabId == null) return false;
      (async () => {
        const zoom = await chrome.tabs.getZoom(tabId).catch(() => 1);
        let at = toScreen(msg.point, msg.geo, msg.sample, zoom || 1);
        if (!at && sender.frameId) {
          // A cross-site frame (e.g. Cloudflare's) the cursor hasn't been over yet: ask its
          // parent frames where it is.
          const off = await frameOffset(tabId, sender.frameId, sender.url);
          if (off) at = toScreen(msg.point, { ...msg.geo, ...off }, null, zoom || 1);
        }
        if (!at) return { success: false, error: "no_geometry" };
        return { ...(await realMouse(msg.op, at.x, at.y)), at };
      })().then(respond, (e) => respond({ success: false, error: e.message }));
      return true;
    }
    return false;
  });
}
