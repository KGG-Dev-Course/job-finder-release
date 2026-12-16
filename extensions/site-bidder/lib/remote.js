// Remote view (background service worker). With "Allow remote control from Job Finder" on
// (side panel → App connection), Site Bidder keeps one WebSocket open to the Job Finder app
// (desktop-app/src/core/remote.js). When the app's Remote view window watches this computer,
// this streams a Chrome tab to it and replays its mouse and keyboard, through chrome.debugger
// (the DevTools protocol): Page.startScreencast for the picture, Input.* for the input.
//
// Keeping the connection good:
//  - Pings every 15 s (also keeps this service worker alive); no answer for 40 s = dead route:
//    reconnect at once. Reconnects back off 1, 2, 4, 8 s (max 10 s, with jitter); an alarm every
//    30 s restarts it if Chrome stopped the worker.
//  - Only a few frames ahead of the viewer's acks (1–4, adapted to the line); a full send buffer
//    drops frames instead of queueing them. In Auto quality the JPEG quality and size go down
//    when frames queue up (or are dropped) and up again when the line is clear.
//  - Frames are only as big as the viewer shows them, and stop while its window is minimized.
//  - A dropped connection keeps the debugger attached for a minute, so the picture continues
//    as soon as it is back.
// Chrome draws <select> lists, the file picker and alert/confirm outside the page; these are
// sent to the viewer to answer there.
//
// The same connection carries Job Finder's Site Bidder control (Devices page): the side panel
// sends its status here over a port ("jf-bidder"), passed on as the "bidder" event; the
// "panel" command runs one of its buttons, "openTab" opens a page, "bidder" reads the status,
// "settings" saves its auto / manual settings (lib/bidsettings.js; also with the panel closed).
import { resumeFile, getConnection, installId, EXTENSION } from "./api.js";
import { readSettings, writeSettings, SETTING_KEYS } from "./bidsettings.js";

const PING_MS = 15_000;
const DEAD_MS = 40_000;
// Frames sent ahead of the viewer's acks: grows on a slow-but-clear line (tunnels add delay),
// shrinks as soon as frames start to queue up.
const MIN_WINDOW = 1;
const MAX_WINDOW = 4;
const GRACE_MS = 60_000;
const SEND_BUFFER_MAX = 1_000_000;
const ALARM = "jf-remote";
// Picture levels, best first: JPEG quality and the largest frame size.
const LEVELS = [
  { q: 82, w: 2560, h: 1600 },
  { q: 70, w: 1920, h: 1200 },
  { q: 60, w: 1600, h: 1000 },
  { q: 50, w: 1366, h: 900 },
  { q: 40, w: 1152, h: 760 },
  { q: 32, w: 960, h: 640 },
];
const FIXED = { high: 0, medium: 2, low: 4 };

// ---------- connection ----------

let ws = null;
let welcome = null; // the app accepted us: { device }
let retryTimer = 0;
let pingTimer = 0;
let backoff = 0;
let lastRx = 0;
let rtt = 0;
let state = "off"; // off | connecting | connected | error
let lastError = "";

const now = () => Date.now();

function setState(s, error = lastError) {
  state = s;
  lastError = error || "";
  chrome.runtime.sendMessage({ type: "jf-remote-changed", ...remoteState() }).catch(() => {});
}

export function remoteState() {
  return { state, error: lastError, device: welcome?.device?.name || "", watching: attached ? tabId : null };
}

function wsUrl(base) {
  return `${base.replace(/^http/i, "ws").replace(/\/+$/, "")}/api/remote/ws`;
}

async function allowed() {
  const { remoteAllowed } = await chrome.storage.local.get("remoteAllowed");
  return !!remoteAllowed;
}

let connecting = false;
export async function connect() {
  if (ws || connecting) return;
  connecting = true;
  try {
    clearTimeout(retryTimer);
    retryTimer = 0;
    if (!(await allowed())) return setState("off", "");
    const conn = await getConnection();
    let sock;
    try {
      sock = new WebSocket(wsUrl(conn.base));
    } catch (e) {
      setState("error", `Bad app address: ${e.message}`);
      return scheduleRetry();
    }
    sock.binaryType = "arraybuffer";
    ws = sock;
    setState("connecting", lastError);
    const openTimer = setTimeout(() => sock.readyState !== WebSocket.OPEN && drop(sock, "No answer from Job Finder."), 15_000);
    sock.onopen = async () => {
      clearTimeout(openTimer);
      lastRx = now();
      const id = await installId();
      if (ws !== sock || sock.readyState !== WebSocket.OPEN) return; // closed meanwhile
      sock.send(
        JSON.stringify({
          t: "hello",
          installId: id,
          extension: EXTENSION,
          name: conn.deviceName,
          version: chrome.runtime.getManifest().version,
          key: conn.accessKey,
        })
      );
    };
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      lastRx = now();
      if (typeof e.data !== "string") return;
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      onMessage(m);
    };
    sock.onclose = (e) => {
      clearTimeout(openTimer);
      if (ws !== sock) return;
      const refused = e.code === 4003;
      drop(sock, refused ? e.reason || lastError || "Refused by Job Finder." : welcome ? "Connection lost." : lastError || "Cannot reach Job Finder.", refused);
    };
    sock.onerror = () => {};
  } finally {
    connecting = false;
  }
}

/** Forget the socket and try again (later when Job Finder refused us). */
function drop(sock, error, refused = false) {
  if (ws !== sock) return;
  ws = null;
  const wasIn = !!welcome;
  welcome = null;
  clearInterval(pingTimer);
  pingTimer = 0;
  sock.onopen = sock.onmessage = sock.onclose = null;
  try {
    sock.close();
  } catch {
    /* already closed */
  }
  if (wasIn) onLinkLost();
  setState("error", error);
  if (refused) backoff = Math.max(backoff, 4); // wrong key / turned off: don't hammer the app
  scheduleRetry();
}

function scheduleRetry() {
  if (retryTimer) return;
  const base = Math.min(10_000, 1000 * 2 ** backoff);
  backoff = Math.min(backoff + 1, 4);
  retryTimer = setTimeout(() => {
    retryTimer = 0;
    connect();
  }, base * (0.7 + Math.random() * 0.6));
}

export async function reconnect() {
  backoff = 0;
  if (ws) {
    const s = ws;
    ws = null;
    s.onopen = s.onmessage = s.onclose = null;
    try {
      s.close();
    } catch {
      /* fine */
    }
    if (welcome) onLinkLost();
    welcome = null;
    clearInterval(pingTimer);
  }
  if (!(await allowed())) {
    clearTimeout(retryTimer);
    retryTimer = 0;
    await detach();
    return setState("off", "");
  }
  connect();
}

function sendMsg(m) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(m));
  return true;
}
const emit = (ev, data) => welcome && sendMsg({ t: "ev", ev, data });

function startPing() {
  clearInterval(pingTimer);
  pingTimer = setInterval(() => {
    const sock = ws;
    if (!sock) return;
    if (now() - lastRx > DEAD_MS) return drop(sock, "Connection lost (no answer).");
    sendMsg({ t: "ping", ts: now(), rtt });
  }, PING_MS);
}

function onMessage(m) {
  switch (m.t) {
    case "welcome":
      welcome = m;
      backoff = 0;
      // A new connection may take another route: learn the line again.
      win = 2;
      baseDelay = 0;
      startPing();
      sendMsg({ t: "ping", ts: now(), rtt });
      clearTimeout(graceTimer);
      setState("connected", "");
      emitBidder(true);
      // A quick reconnect kept the debugger (onLinkLost stopped only the stream): show the tab again.
      if (attached && !paused && !streaming) startStream().catch(() => {});
      break;
    case "error":
      lastError = m.error || "Refused by Job Finder.";
      break;
    case "pong":
      if (Number.isFinite(m.ts)) rtt = now() - m.ts;
      break;
    // Only once Job Finder has accepted this device (its "welcome"): nothing drives the tab before.
    case "cmd":
      if (welcome) runCommand(m);
      else sendMsg({ t: "result", id: m.id, ok: false, error: "Not connected yet." });
      break;
    case "in":
      if (welcome) queueInput(m.e);
      break;
    case "ack":
      onAck(m.seq);
      break;
  }
}

// Commands that change which tab is attached run one at a time (two at once each attached a tab,
// and the first stayed attached for good).
const TAB_COMMANDS = new Set(["watch", "unwatch"]);
let tabChain = Promise.resolve();

async function runCommand(m) {
  const fn = Object.hasOwn(COMMANDS, m.cmd) ? COMMANDS[m.cmd] : null;
  try {
    if (!fn) throw new Error(`Unknown command ${m.cmd}. Update Site Bidder on this computer.`);
    const run = () => fn(m.args || {});
    const data = await (TAB_COMMANDS.has(m.cmd) ? (tabChain = tabChain.catch(() => {}).then(run)) : run());
    sendMsg({ t: "result", id: m.id, ok: true, data: data ?? null });
  } catch (e) {
    sendMsg({ t: "result", id: m.id, ok: false, error: e?.message || String(e) });
  }
}

// ---------- the debugger on one tab ----------

let tabId = null;
let attached = false;
let streaming = false;
let paused = false;
let graceTimer = 0;
let level = 2;
let mode = "auto";
let maxW = 1600;
let maxH = 1000;
let seq = 0;
const inflight = new Map(); // seq -> sent at
let waitingAck = null; // CDP frame waiting for room in the window
let win = 2; // frames allowed in flight
let saturated = false; // the window was full this period
let baseDelay = 0; // the line's delay without queueing (lowest seen lately)
let lastFrameAt = 0;
let lastLevelChange = 0;
let goodTicks = 0;
let stats = { frames: 0, bytes: 0, dropped: 0, delays: [] };
let statTimer = 0;
let shown = { w: 0, h: 0 };
let pendingSelect = null; // { objectId }
let pendingChooser = null; // { target, backendNodeId, mode }
let pendingDialog = null; // { target }
let swallowRelease = false;

const target = () => ({ tabId });
const cdp = (method, params = {}, t = target()) => chrome.debugger.sendCommand(t, method, params);

function attachable(url) {
  return !/^(chrome|edge|devtools|chrome-extension|chrome-search|chrome-untrusted|view-source|about:devtools)/i.test(url || "") && !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url || "");
}

// While a page loads, pendingUrl is where it is going (url still the old page).
const tabInfo = (t) => ({ id: t.id, windowId: t.windowId, url: t.pendingUrl || t.url || "", title: t.title || "", status: t.status || "" });

async function pickTab() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: "normal" });
  if (t && attachable(t.url)) return t;
  const all = await chrome.tabs.query({ active: true, windowType: "normal" });
  const ok = all.find((x) => attachable(x.url));
  if (ok) return ok;
  if (t) return t; // a chrome:// page: watch() explains
  const w = await chrome.windows.create({ url: "about:blank", focused: true, state: "maximized" });
  return w.tabs[0];
}

/** Make the tab the one Chrome draws: active in its window, window not minimized. */
async function bringUp(t) {
  if (!t.active) await chrome.tabs.update(t.id, { active: true });
  const w = await chrome.windows.get(t.windowId);
  if (w.state === "minimized") await chrome.windows.update(w.id, { state: "normal", focused: true });
}

async function attachTo(id) {
  // Another tab still attached: let it go first.
  if (tabId != null && tabId !== id) await detach();
  try {
    await chrome.debugger.attach({ tabId: id }, "1.3");
  } catch (e) {
    if (!/already attached/i.test(e.message)) throw new Error(`Chrome would not let Site Bidder show this tab: ${e.message}`);
  }
  tabId = id;
  attached = true;
  pendingSelect = pendingChooser = pendingDialog = null;
  await cdp("Page.enable");
  await Promise.all([
    cdp("DOM.enable").catch(() => {}),
    cdp("Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => {}),
    // The page acts focused (caret, focus styles, some forms) even when the window isn't.
    cdp("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {}),
    // Frames from other sites (embedded forms) too: their file pickers come here.
    cdp("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {}),
  ]);
}

async function detach() {
  clearTimeout(graceTimer);
  await stopStream();
  const id = tabId;
  attached = false;
  tabId = null;
  pendingSelect = pendingChooser = pendingDialog = null;
  if (id != null) await chrome.debugger.detach({ tabId: id }).catch(() => {});
}

function levelFor() {
  return mode === "auto" ? level : FIXED[mode] ?? 2;
}

async function startStream() {
  if (!attached) return;
  const L = LEVELS[levelFor()];
  const w = Math.max(320, Math.min(L.w, maxW || L.w));
  const h = Math.max(240, Math.min(L.h, maxH || L.h));
  inflight.clear();
  waitingAck = null;
  shown = { w, h };
  await cdp("Page.startScreencast", { format: "jpeg", quality: L.q, maxWidth: w, maxHeight: h, everyNthFrame: 1 });
  streaming = true;
  paused = false;
  lastFrameAt = now();
  if (!statTimer) statTimer = setInterval(tick, 2000);
}

async function stopStream() {
  streaming = false;
  clearInterval(statTimer);
  statTimer = 0;
  inflight.clear();
  waitingAck = null;
  if (attached) await cdp("Page.stopScreencast").catch(() => {});
}

async function restartStream() {
  if (!attached || paused) return;
  await cdp("Page.stopScreencast").catch(() => {});
  streaming = false;
  await startStream();
}

function onLinkLost() {
  // Keep the debugger for a minute: a quick reconnect continues without re-attaching.
  if (!attached) return;
  stopStream();
  clearTimeout(graceTimer);
  graceTimer = setTimeout(() => detach(), GRACE_MS);
}

function ackCdp(frame) {
  if (attached) cdp("Page.screencastFrameAck", { sessionId: frame }).catch(() => {});
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const enc = new TextEncoder();
function onFrame({ data, metadata, sessionId }) {
  lastFrameAt = now();
  if (!streaming) return;
  const sock = ws;
  if (!sock || !welcome || sock.readyState !== WebSocket.OPEN) return; // the stream restarts on reconnect
  if (sock.bufferedAmount > SEND_BUFFER_MAX) {
    // The line is behind: skip this picture, ask for the next one a bit later.
    stats.dropped++;
    setTimeout(() => ackCdp(sessionId), 120);
    return;
  }
  const jpeg = b64ToBytes(data);
  const header = enc.encode(JSON.stringify({ seq: ++seq, m: metadata }));
  const out = new Uint8Array(4 + header.length + jpeg.length);
  new DataView(out.buffer).setUint32(0, header.length);
  out.set(header, 4);
  out.set(jpeg, 4 + header.length);
  sock.send(out);
  inflight.set(seq, now());
  stats.frames++;
  stats.bytes += out.length;
  if (inflight.size < win) ackCdp(sessionId);
  else {
    waitingAck = sessionId;
    saturated = true;
  }
}

function onAck(s) {
  const sent = inflight.get(s);
  if (sent) stats.delays.push(now() - sent);
  for (const k of inflight.keys()) if (k <= s) inflight.delete(k);
  if (waitingAck != null && inflight.size < win) {
    const f = waitingAck;
    waitingAck = null;
    ackCdp(f);
  }
}

/** Every 2 s: stats for the viewer, Auto quality, and frames that never got an ack. */
function tick() {
  const t = now();
  for (const [k, sent] of inflight) if (t - sent > 4000) inflight.delete(k);
  if (waitingAck != null && inflight.size < win) {
    const f = waitingAck;
    waitingAck = null;
    ackCdp(f);
  }
  const d = stats.delays;
  const delay = d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : 0;
  const buffered = ws?.bufferedAmount || 0;
  if (d.length) {
    const low = Math.min(...d);
    // Follows the lowest delay; drifts up slowly so a changed route is learned again.
    baseDelay = baseDelay ? Math.min(baseDelay * 1.05 + 5, low) : low;
  }
  const queued = !!(baseDelay && delay > baseDelay * 1.6 + 150);
  const congested = stats.dropped > 0 || buffered > 256_000 || queued;
  if (congested) win = Math.max(MIN_WINDOW, win - 1);
  else if (saturated && stats.frames > 1) win = Math.min(MAX_WINDOW, win + 1);
  saturated = false;
  if (mode === "auto" && streaming && t - lastLevelChange > 4000) {
    if ((stats.dropped > 0 || (baseDelay && delay > baseDelay * 2 + 250) || delay > 2000) && level < LEVELS.length - 1) {
      level++;
      goodTicks = 0;
      lastLevelChange = t;
      restartStream().catch(() => {});
    } else if (stats.frames > 2 && delay && delay < baseDelay * 1.3 + 100 && buffered < 64_000) {
      if (++goodTicks >= 3 && level > 0) {
        level--;
        goodTicks = 0;
        lastLevelChange = t;
        restartStream().catch(() => {});
      }
    } else if (stats.frames) goodTicks = 0;
  }
  const L = LEVELS[levelFor()];
  emit("stats", { fps: Math.round((stats.frames / 2) * 10) / 10, kbps: Math.round(stats.bytes / 2 / 1024), delay, dropped: stats.dropped, q: L.q, mode, w: shown.w, h: shown.h, rtt, win });
  stats = { frames: 0, bytes: 0, dropped: 0, delays: [] };
  if (streaming && t - lastFrameAt > 6000) {
    // No picture for a while: the page may just be still, or Chrome stopped drawing it.
    checkDrawing();
  }
}

let checking = false;
async function checkDrawing() {
  if (checking || tabId == null) return;
  checking = true;
  try {
    const t = await chrome.tabs.get(tabId);
    const w = await chrome.windows.get(t.windowId);
    if (w.state === "minimized" || !t.active) {
      await bringUp(t);
      await restartStream();
    } else {
      // A still page sends nothing: a fresh start sends the current picture once.
      await restartStream();
      setTimeout(() => now() - lastFrameAt > 4000 && emit("noPicture", {}), 4000);
    }
  } catch {
    /* tab gone: onDetach tells the viewer */
  } finally {
    lastFrameAt = now();
    checking = false;
  }
}

// ---------- input ----------

let inputChain = Promise.resolve();
function queueInput(e) {
  if (!e || !attached) return;
  inputChain = inputChain.then(() => handleInput(e)).catch(() => {});
}

async function handleInput(e) {
  if (!attached) return;
  if (e.k === "m") {
    if (e.type === "mousePressed" && e.button === "left" && (e.clickCount || 1) === 1) {
      const sel = await selectAt(e.x, e.y);
      if (sel) {
        swallowRelease = true;
        emit("select", sel);
        return;
      }
    }
    if (e.type === "mouseReleased" && swallowRelease) {
      swallowRelease = false;
      return;
    }
    await cdp("Input.dispatchMouseEvent", {
      type: e.type,
      x: e.x,
      y: e.y,
      button: e.button || "none",
      buttons: e.buttons || 0,
      clickCount: e.clickCount || 0,
      modifiers: e.mods || 0,
    });
  } else if (e.k === "w") {
    await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: e.x, y: e.y, deltaX: e.dx || 0, deltaY: e.dy || 0, modifiers: e.mods || 0 });
  } else if (e.k === "k") {
    const p = {
      type: e.type,
      modifiers: e.mods || 0,
      key: e.key,
      code: e.code,
      windowsVirtualKeyCode: e.keyCode || 0,
      nativeVirtualKeyCode: e.keyCode || 0,
      autoRepeat: !!e.repeat,
      location: e.loc || 0,
      isKeypad: e.loc === 3,
    };
    if (e.text) {
      p.text = e.text;
      p.unmodifiedText = e.text;
    }
    await cdp("Input.dispatchKeyEvent", p);
  } else if (e.k === "t" && e.text) {
    await cdp("Input.insertText", { text: String(e.text) });
  }
}

const SELECT_INFO = `function () {
  const n = this.nodeType === 1 ? this : this.parentElement;
  const s = n && n.closest ? n.closest("select") : null;
  if (!s || s.multiple || s.size > 1 || s.disabled) return null;
  s.focus();
  const r = s.getBoundingClientRect();
  return {
    options: [...s.options].map((o) => ({ text: o.text, disabled: o.disabled, group: o.parentElement && o.parentElement.tagName === "OPTGROUP" ? o.parentElement.label : "" })),
    selectedIndex: s.selectedIndex,
    rect: { x: r.x, y: r.y, w: r.width, h: r.height },
  };
}`;

const SELECT_SET = `function (i) {
  const n = this.nodeType === 1 ? this : this.parentElement;
  const s = n.closest("select");
  const o = s.options[i];
  if (!o) return -1;
  const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  set.call(s, o.value);
  s.selectedIndex = i;
  s.dispatchEvent(new Event("input", { bubbles: true }));
  s.dispatchEvent(new Event("change", { bubbles: true }));
  return s.selectedIndex;
}`;

/** A <select> under the point: its options (the click doesn't go through), else null. */
async function selectAt(x, y) {
  try {
    const hit = await cdp("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y), ignorePointerEventsNone: true });
    if (!hit?.backendNodeId) return null;
    const { object } = await cdp("DOM.resolveNode", { backendNodeId: hit.backendNodeId });
    if (!object?.objectId) return null;
    const r = await cdp("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: SELECT_INFO, returnByValue: true });
    if (!r?.result?.value) {
      cdp("Runtime.releaseObject", { objectId: object.objectId }).catch(() => {});
      return null;
    }
    if (pendingSelect) cdp("Runtime.releaseObject", { objectId: pendingSelect.objectId }).catch(() => {});
    pendingSelect = { objectId: object.objectId };
    return r.result.value;
  } catch {
    return null;
  }
}

const SET_FILES = `function (name, type, b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], name, { type }));
  this.files = dt.files;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return this.files.length;
}`;

const SELECTION = `(() => {
  const a = document.activeElement;
  if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA") && typeof a.selectionStart === "number") return a.value.slice(a.selectionStart, a.selectionEnd);
  return String(getSelection() || "");
})()`;

// ---------- debugger events ----------

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId !== tabId) return;
  const child = source.sessionId ? { tabId, sessionId: source.sessionId } : null;
  switch (method) {
    case "Page.screencastFrame":
      if (!child) onFrame(params);
      break;
    case "Page.fileChooserOpened":
      pendingChooser = { target: child || target(), backendNodeId: params.backendNodeId, mode: params.mode };
      emit("chooser", { mode: params.mode });
      break;
    case "Page.javascriptDialogOpening":
      pendingDialog = { target: child || target() };
      emit("jsdialog", { type: params.type, message: params.message, defaultPrompt: params.defaultPrompt || "", url: params.url });
      break;
    case "Page.javascriptDialogClosed":
      pendingDialog = null;
      emit("jsdialogClosed", {});
      break;
    case "Page.frameNavigated":
    case "Page.loadEventFired":
      // A new page can come with a new renderer, which ends the screencast: start it again
      // when no frame came right after the navigation.
      if (!child && (method === "Page.loadEventFired" || !params.frame?.parentId) && streaming) {
        const at = now();
        setTimeout(() => streaming && lastFrameAt < at + 50 && restartStream().catch(() => {}), 600);
      }
      break;
    case "Target.attachedToTarget": {
      const t = { tabId, sessionId: params.sessionId };
      cdp("Page.enable", {}, t)
        .then(() => cdp("Page.setInterceptFileChooserDialog", { enabled: true }, t))
        .then(() => cdp("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, t))
        .catch(() => {});
      if (params.waitingForDebugger) cdp("Runtime.runIfWaitingForDebugger", {}, t).catch(() => {});
      break;
    }
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId !== tabId) return;
  attached = false;
  streaming = false;
  clearInterval(statTimer);
  statTimer = 0;
  tabId = null;
  emit("detached", { reason });
  setState(state, lastError);
});

// ---------- tabs ----------

let tabsTimer = 0;
function tabsChanged() {
  if (!welcome) return;
  clearTimeout(tabsTimer);
  tabsTimer = setTimeout(async () => emit("tabs", await listTabs()), 400);
}

async function listTabs() {
  const tabs = await chrome.tabs.query({ windowType: "normal" });
  return { tabs: tabs.map(tabInfo), watching: attached ? tabId : null };
}

chrome.tabs.onUpdated.addListener((id, info, t) => {
  if (id === tabId && (info.url || info.title || info.status)) emit("page", tabInfo(t));
  if (info.url || info.title) tabsChanged();
});
chrome.tabs.onRemoved.addListener(tabsChanged);
chrome.tabs.onActivated.addListener(tabsChanged);
chrome.tabs.onCreated.addListener((t) => {
  tabsChanged();
  // A link that opens a new tab (target=_blank, Apply buttons): follow it.
  if (attached && streaming && t.openerTabId === tabId) {
    setTimeout(async () => {
      try {
        const info = await (tabChain = tabChain.catch(() => {}).then(() => COMMANDS.watch({ tabId: t.id })));
        emit("followed", info);
      } catch {
        /* stays on the old tab */
      }
    }, 300);
  }
});

// ---------- commands from Job Finder (Remote view and Site Bidder control) ----------

const pendingAsks = new Map(); // id -> { respond, timer }
let askId = 0;

function setQuality(a) {
  const before = `${mode}|${maxW}|${maxH}`;
  if (a.mode && (a.mode === "auto" || Object.hasOwn(FIXED, a.mode))) mode = a.mode;
  if (Number(a.maxWidth) > 0) maxW = Math.round(Number(a.maxWidth));
  if (Number(a.maxHeight) > 0) maxH = Math.round(Number(a.maxHeight));
  return before !== `${mode}|${maxW}|${maxH}`;
}

function normUrl(u) {
  u = String(u || "").trim();
  if (!u) throw new Error("No URL given.");
  // "jobs.site.com/x" and "localhost:3000/x" have no scheme ("localhost:" is not one).
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u) && !/^about:/i.test(u)) u = `https://${u}`;
  if (!/^(https?:|about:blank)/i.test(u)) throw new Error("Only http(s) addresses can be opened.");
  return u;
}

const COMMANDS = {
  async watch(a) {
    setQuality(a);
    let t = a.tabId ? await chrome.tabs.get(a.tabId).catch(() => null) : null;
    if (!t) t = await pickTab();
    if (!attachable(t.url || t.pendingUrl)) throw new Error(`Chrome doesn't allow showing this tab (${t.url}). Open a web page.`);
    clearTimeout(graceTimer);
    if (attached && tabId !== t.id) await detach();
    await bringUp(t);
    if (!attached) await attachTo(t.id);
    await stopStream();
    await startStream();
    tabsChanged();
    return tabInfo(await chrome.tabs.get(t.id));
  },
  async unwatch() {
    await detach();
    tabsChanged();
    return true;
  },
  async pause() {
    paused = true;
    await stopStream();
    return true;
  },
  async resume() {
    paused = false;
    if (attached) await startStream();
    return true;
  },
  async refresh() {
    if (!attached) throw new Error("Not watching a tab.");
    const t = await chrome.tabs.get(tabId);
    await bringUp(t);
    paused = false;
    await restartStream();
    return true;
  },
  async quality(a) {
    if (setQuality(a) && streaming) await restartStream();
    return { mode, q: LEVELS[levelFor()].q };
  },
  async tabs() {
    return listTabs();
  },
  async open(a) {
    const url = normUrl(a.url);
    if (a.newTab || tabId == null) {
      const win = tabId != null ? (await chrome.tabs.get(tabId).catch(() => null))?.windowId : undefined;
      const t = await chrome.tabs.create({ url, active: true, ...(win ? { windowId: win } : {}) });
      return COMMANDS.watch({ ...a, tabId: t.id });
    }
    await chrome.tabs.update(tabId, { url });
    if (!streaming && !paused) await startStream().catch(() => {});
    return { ...tabInfo(await chrome.tabs.get(tabId)), url };
  },
  /** Close the watched tab and show the one Chrome shows next (Chrome never runs out of tabs). */
  async closeTab() {
    if (tabId == null) throw new Error("Not watching a tab.");
    const closing = tabId;
    const old = await chrome.tabs.get(closing);
    const others = (await chrome.tabs.query({ windowType: "normal" })).filter((t) => t.id !== closing);
    // The last tab of the last window would quit Chrome (and this extension with it).
    if (!others.length) await chrome.tabs.create({ url: "about:blank", windowId: old.windowId, active: false });
    await detach(); // no "detached" event: the viewer gets the next tab from this reply
    await chrome.tabs.remove(closing);
    await new Promise((r) => setTimeout(r, 150));
    // The tab Chrome shows now; when that's one it can't show (New Tab, chrome://…), the most
    // recently used web page tab, in this window first.
    const [active] = await chrome.tabs.query({ active: true, windowId: old.windowId }).catch(() => []);
    let next = active && attachable(active.url) ? active : null;
    if (!next) {
      const all = (await chrome.tabs.query({ windowType: "normal" })).filter((t) => attachable(t.url));
      all.sort((a, b) => (b.windowId === old.windowId) - (a.windowId === old.windowId) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
      next = all[0] || active || null;
    }
    try {
      return { closed: closing, ...(await COMMANDS.watch({ tabId: next?.id ?? null })) };
    } catch (e) {
      tabsChanged();
      return { closed: closing, error: e.message };
    }
  },
  async nav(a) {
    if (tabId == null) throw new Error("Not watching a tab.");
    if (a.action === "back") await chrome.tabs.goBack(tabId).catch(() => {});
    else if (a.action === "forward") await chrome.tabs.goForward(tabId).catch(() => {});
    else if (a.action === "reload") await chrome.tabs.reload(tabId);
    return true;
  },
  async copy() {
    if (!attached) return "";
    const r = await cdp("Runtime.evaluate", { expression: SELECTION, returnByValue: true }).catch(() => null);
    return String(r?.result?.value || "");
  },
  async selectSet(a) {
    const p = pendingSelect;
    pendingSelect = null;
    if (!p) return false;
    try {
      if (a.index == null) return false;
      await cdp("Runtime.callFunctionOn", { objectId: p.objectId, functionDeclaration: SELECT_SET, arguments: [{ value: Number(a.index) }], returnByValue: true });
      return true;
    } finally {
      cdp("Runtime.releaseObject", { objectId: p.objectId }).catch(() => {});
    }
  },
  async file(a) {
    const ch = pendingChooser;
    pendingChooser = null;
    if (!ch) throw new Error("The page is not asking for a file anymore.");
    if (a.source === "cancel") return { name: "" };
    let { name, type, base64 } = a;
    let tailored = false;
    if (a.source === "resume") {
      const url = tabId != null ? (await chrome.tabs.get(tabId)).url : "";
      const r = await resumeFile(url);
      ({ name, type, base64, tailored } = r);
    }
    if (!base64) throw new Error("No file.");
    const { object } = await cdp("DOM.resolveNode", { backendNodeId: ch.backendNodeId }, ch.target);
    await cdp(
      "Runtime.callFunctionOn",
      { objectId: object.objectId, functionDeclaration: SET_FILES, arguments: [{ value: String(name || "file") }, { value: String(type || "application/octet-stream") }, { value: base64 }], returnByValue: true },
      ch.target
    );
    cdp("Runtime.releaseObject", { objectId: object.objectId }, ch.target).catch(() => {});
    return { name, tailored: !!tailored };
  },
  async dialog(a) {
    const d = pendingDialog;
    pendingDialog = null;
    if (!d) return false;
    const p = { accept: !!a.accept };
    if (a.promptText != null) p.promptText = String(a.promptText);
    await cdp("Page.handleJavaScriptDialog", p, d.target).catch(() => {});
    return true;
  },
  /**
   * Run a Site Bidder side panel button. The panel that runs it: the one in the window of the tab
   * Remote view shows, else the one in the window used last, else any open one.
   */
  async panel(a) {
    const t = tabId != null ? await chrome.tabs.get(tabId).catch(() => null) : null;
    const windowId = await panelWindow(t?.windowId ?? null);
    if (windowId == null) throw new Error("The Site Bidder side panel is not open on that computer. Open it there once and leave it open.");
    if (t && t.windowId === windowId) await bringUp(t);
    else await chrome.windows.get(windowId).then((w) => w.state === "minimized" && chrome.windows.update(windowId, { state: "normal" })).catch(() => {});
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: "jf-remote-panel", action: a.action, site: a.site, windowId });
    } catch {
      res = null;
    }
    if (!res) throw new Error("The Site Bidder side panel did not answer on that computer. Open it there once and leave it open.");
    if (res.error) throw new Error(res.error);
    return res;
  },
  /**
   * Open a page in a new tab, in front (Site Bidder control). Remote view, when it watches, moves
   * to it; else no debugger is attached.
   */
  async openTab(a) {
    const url = normUrl(a.url);
    if (attached && streaming) return COMMANDS.open({ url, newTab: true });
    const windowId = await panelWindow(null);
    const t = await chrome.tabs.create({ url, active: true, ...(windowId != null ? { windowId } : {}) });
    const w = await chrome.windows.get(t.windowId).catch(() => null);
    await chrome.windows.update(t.windowId, w?.state === "minimized" ? { state: "normal", focused: true } : { focused: true }).catch(() => {});
    return tabInfo(t);
  },
  /** What Site Bidder control shows (also sent as the "bidder" event when it changes). */
  async bidder() {
    return bidderSnapshot();
  },
  /** Save Site Bidder's settings ({ values: { key: value } }); resolves with all of them. */
  async settings(a) {
    await writeSettings(a.values || {});
    return readSettings();
  },
  /** The viewer's answer to a side panel dialog. */
  async answer(a) {
    const p = pendingAsks.get(a.id);
    if (!p) return false;
    pendingAsks.delete(a.id);
    clearTimeout(p.timer);
    p.respond({ ok: !!a.ok });
    return true;
  },
};

// ---------- the side panel ----------

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.type === "jf-remote-ask") {
    // A side panel dialog during a remote action: asked in the Remote view instead.
    if (!welcome) {
      respond({ ok: false, offline: true });
      return false;
    }
    const id = ++askId;
    const timer = setTimeout(() => {
      pendingAsks.delete(id);
      respond({ ok: false });
    }, 5 * 60_000);
    pendingAsks.set(id, { respond, timer });
    emit("ask", { id, title: msg.title, body: msg.body, confirm: !!msg.confirm, okText: msg.okText || "" });
    return true;
  }
  if (msg?.type === "jf-remote-status") {
    emit("panelStatus", { text: msg.text, kind: msg.kind });
    return false;
  }
  if (msg?.type === "jf-remote-state") {
    respond(remoteState());
    return false;
  }
  if (msg?.type === "jf-remote-reconnect") {
    reconnect().then(() => respond(remoteState()));
    return true;
  }
  return false;
});

// ---------- Site Bidder control (Job Finder → Devices) ----------

const panels = new Map(); // port -> { windowId, status, at }
let bidderTimer = 0;
let bidderSent = "";

async function bidderSnapshot() {
  let best = null;
  for (const p of panels.values()) if (p.status && (!best || p.at > best.at)) best = p;
  return {
    version: chrome.runtime.getManifest().version,
    panels: panels.size,
    watching: attached ? tabId : null,
    status: best?.status || null,
    settings: await readSettings().catch(() => null),
  };
}

/** The "bidder" event to Job Finder, when it changed (`force`: also when not). */
function emitBidder(force = false) {
  clearTimeout(bidderTimer);
  bidderTimer = setTimeout(async () => {
    if (!welcome) return;
    const snap = await bidderSnapshot();
    const json = JSON.stringify(snap);
    if (!force && json === bidderSent) return;
    bidderSent = json;
    emit("bidder", snap);
  }, force ? 0 : 250);
}

/** The window whose side panel runs a command: `prefer`'s if it has one, else the last used one's. */
async function panelWindow(prefer) {
  const open = new Set([...panels.values()].map((p) => p.windowId).filter((w) => w != null));
  try {
    for (const c of await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })) if (c.windowId != null) open.add(c.windowId);
  } catch {
    /* older Chrome: the ports only */
  }
  if (!open.size) return null;
  if (prefer != null && open.has(prefer)) return prefer;
  const last = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  if (last && open.has(last.id)) return last.id;
  let best = null;
  for (const p of panels.values()) if (p.windowId != null && open.has(p.windowId) && (!best || p.at > best.at)) best = p;
  return best?.windowId ?? [...open][0];
}

// Settings changed (here, in a panel, or from Job Finder): Job Finder shows them.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && SETTING_KEYS.some((k) => k in changes)) emitBidder();
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "jf-bidder") return;
  panels.set(port, { windowId: null, status: null, at: 0 });
  port.onMessage.addListener((m) => {
    if (m?.type !== "status") return;
    panels.set(port, { windowId: m.status?.windowId ?? null, status: m.status || null, at: now() });
    emitBidder();
  });
  port.onDisconnect.addListener(() => {
    panels.delete(port);
    emitBidder();
  });
  emitBidder();
});

// ---------- start ----------

export function initRemote() {
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((a) => a.name === ALARM && connect());
  chrome.runtime.onStartup.addListener(connect);
  chrome.runtime.onInstalled.addListener(connect);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (["remoteAllowed", "apiBase", "accessKey", "deviceName"].some((k) => k in changes)) reconnect();
  });
  self.addEventListener?.("online", () => {
    backoff = 0;
    if (!ws) connect();
  });
  connect();
}
