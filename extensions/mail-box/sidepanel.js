// Mail Box side panel: the accounts (your resumes' accounts from Job Finder, and the ones signed in on
// this computer) with Connect / Reconnect / Test / Disconnect, the latest emails with their codes, the
// activity, the setup (redirect URIs) and settings. It only shows what the background worker keeps in
// storage (lib/store.js) and asks the worker to act (background.js): the worker does all the work, also
// with this panel closed.
import { api, getConnection, setConnection, allowAppOrigin } from "./lib/api.js";
import * as st from "./lib/store.js";
import { redirects, PROVIDERS } from "./lib/auth.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text != null ? { textContent: text } : {});

const ago = (t) => {
  if (!t) return "never";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};
const time = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function showDialog(title, body, { confirm = false, okText = "OK" } = {}) {
  const dlg = $("dialog");
  $("dialogTitle").textContent = title;
  // A text, or elements (a form).
  if (typeof body === "string") $("dialogBody").textContent = body;
  else $("dialogBody").replaceChildren(body);
  $("dialogCancel").hidden = !confirm;
  $("dialogOk").textContent = okText;
  dlg.returnValue = "";
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true });
    dlg.showModal();
  });
}

/** Ask the background worker: { t, … } -> data (throws its error). */
async function ask(msg) {
  const r = await chrome.runtime.sendMessage(msg);
  if (!r?.ok) throw Object.assign(new Error(r?.error || "Mail Box did not answer."), { code: r?.code || "" });
  return r.data;
}

async function copy(btn, text) {
  const was = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied";
  } catch {
    btn.textContent = "Copy failed";
  }
  setTimeout(() => (btn.textContent = was), 1200);
}

// ---------------------------------------------------------------- state from storage

let S = {}; // the storage values the panel shows (without the mail.* prefix)
const KEYS = ["accounts", "known", "oauth", "recent", "log", "conn", "watch", "settings", "conflicts"];

async function load() {
  const r = await chrome.storage.local.get(KEYS.map(st.key));
  S = Object.fromEntries(KEYS.map((k) => [k, r[st.key(k)]]));
  render();
}

function render() {
  renderConn();
  renderAccounts();
  renderRecent();
  renderLog();
  renderSetup();
}

function renderConn() {
  const c = S.conn;
  const bad = c && !c.ok && c.code !== "paused";
  $("appStatus").hidden = !bad;
  if (bad) $("appStatusText").textContent = `Not connected to Job Finder: ${c.error} Mail Box tries again every 30 seconds.`;
  const watching = (S.watch || []).length;
  $("syncLine").textContent = !c
    ? "Starting…"
    : c.code === "paused"
      ? "Paused (Settings)."
      : c.ok
        ? watching
          ? `Looking for a code for ${[...new Set(S.watch.map((w) => w.address))].join(", ")}…`
          : `Connected to Job Finder · checked in ${ago(c.at)}`
        : "Not connected to Job Finder.";
}

/** Your resumes' accounts and those signed in here, each once. */
function accountRows() {
  const mine = S.accounts || {};
  const rows = new Map();
  const conflict = new Map((S.conflicts || []).map((c) => [c.address, c]));
  for (const k of S.known || []) rows.set(k.address, { address: k.address, provider: k.provider, resumes: k.resumes || [], here: mine[k.address] || null, heldBy: k.heldBy || null });
  for (const [address, a] of Object.entries(mine)) if (!rows.has(address)) rows.set(address, { address, provider: a.provider, resumes: [], here: a, heldBy: null });
  for (const r of rows.values()) r.conflict = conflict.get(r.address) || null;
  return [...rows.values()];
}

function renderAccounts() {
  const rows = accountRows();
  const connected = rows.filter((r) => r.here && !r.conflict).length;
  $("acctCount").textContent = rows.length ? `${connected}/${rows.length} here` : "";
  if (!rows.length) {
    $("accounts").replaceChildren(el("li", "empty", S.conn?.ok ? "This Mail Box's resume has no email account yet: set it in Job Finder → Resumes (Gmail or Outlook and the address)." : "Connect to Job Finder to see the account of this Mail Box's resume (Job Finder → Devices)."));
    return;
  }
  $("accounts").replaceChildren(...rows.map(accountItem));
}

function accountItem(r) {
  const li = el("li", "acct");
  const top = el("div", "acct-top");
  top.append(el("span", "acct-addr grow", r.address), el("span", `prov ${r.provider}`, PROVIDERS[r.provider] || r.provider));
  li.append(top);
  li.append(el("div", "acct-meta", r.resumes.length ? `Resume${r.resumes.length > 1 ? "s" : ""}: ${r.resumes.join(", ")}` : "No resume uses it (connected here only)"));
  const a = r.here;
  const other = (x) => `${x.device}${x.online ? "" : `, last seen ${ago(x.lastSeen)}`}`;
  const state = r.conflict
    ? ["bad", `Also connected on ${other(r.conflict)}, which connected it first: not used here. Disconnect it here (or there).`]
    : !a && r.heldBy
      ? ["warn", `Connected on ${other(r.heldBy)}.`]
      : !a
    ? ["", "Not connected on this computer."]
    : a.ok
      ? a.error
        ? ["warn", `Connected · ${a.error}`]
        : ["ok", `Connected · read ${ago(a.lastCheck)}`]
      : ["bad", a.error || "Signed out."];
  li.append(el("div", `acct-state ${state[0]}`, state[1]));
  const row = el("div", "btn-row");
  const btn = (text, cls, fn, title = "") => {
    const b = el("button", cls, text);
    b.type = "button";
    if (title) b.title = title;
    b.addEventListener("click", () => fn(b));
    row.append(b);
  };
  if (!a) btn("Connect", r.heldBy ? "secondary" : "primary", (b) => onConnect(r, b), r.heldBy ? `Connected on ${r.heldBy.device}` : `Sign in to ${r.address} (a ${PROVIDERS[r.provider]} sign-in window opens)`);
  else if (r.conflict) btn("Disconnect", "primary", () => onDisconnect(r), "Stop using this account on this computer");
  else {
    if (!a.ok) btn("Reconnect", "primary", (b) => onConnect(r, b), "Sign in again");
    btn("Send test", "secondary", (b) => onTest(r, b), `Send a test email from ${r.address} to itself`);
    btn("Read again…", "secondary", () => onReread(r), "Read every email again from a day you choose (emails missed while offline); Job Finder keeps each email once");
    btn("Disconnect", "ghost", () => onDisconnect(r), "Stop reading and sending this account on this computer");
  }
  li.append(row);
  return li;
}

async function onConnect(r, b) {
  // One email account, one Mail Box: Job Finder says which computer has it (checked again when connecting).
  if (r.heldBy) {
    const seen = r.heldBy.online ? "it is online now" : `last seen ${ago(r.heldBy.lastSeen)}`;
    return showDialog(
      "Already connected",
      `${r.address} is already connected in Mail Box on ${r.heldBy.device} (${seen}).\n\nOne email account is used by one Mail Box: disconnect it there first. If that computer is gone, release the account in Job Finder → Mail → Accounts.`
    );
  }
  const id = r.provider === "gmail" ? S.oauth?.google : S.oauth?.microsoft;
  if (!id) {
    return showDialog(
      "Set up sign-in first",
      `${PROVIDERS[r.provider]} sign-in needs its app id (OAuth client ID), set once in Job Finder → Mail → Setup (the steps are there).\n\nRegister this redirect URI with it:\n${r.provider === "gmail" ? redirects().google : redirects().microsoft}`
    );
  }
  b.disabled = true;
  b.textContent = "Signing in…";
  try {
    await ask({ t: "connect", address: r.address, provider: r.provider });
  } catch (e) {
    await showDialog(e.code === "taken" ? "Already connected" : `Connect ${r.address}`, e.message);
  } finally {
    b.disabled = false;
  }
}

async function onTest(r, b) {
  b.disabled = true;
  b.textContent = "Sending…";
  try {
    await ask({ t: "test", address: r.address });
    b.textContent = "Sent ✓";
  } catch (e) {
    b.textContent = "Send test";
    await showDialog("Test email", `Not sent: ${e.message}`);
  } finally {
    b.disabled = false;
    setTimeout(() => (b.textContent = "Send test"), 2500);
  }
}

/** Read again since a day: the account's emails from then on are read again (Job Finder adds the missing ones). */
async function onReread(r) {
  const day = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const input = el("input");
  input.type = "date";
  input.value = day(Date.now() - 7 * 86400_000);
  input.max = day(Date.now());
  input.min = day(Date.now() - 365 * 86400_000);
  const form = el("div");
  form.append(
    el("div", "", `Read every email of ${r.address} again, from the start of this day:`),
    input,
    el("div", "hint", "For emails missed while this computer, the network or Job Finder was away. Job Finder adds only the ones it doesn't have; a long time is read in parts (20 at a time).")
  );
  if (!(await showDialog("Read again", form, { confirm: true, okText: "Read again" }))) return;
  const since = new Date(`${input.value}T00:00:00`).getTime();
  if (!since) return showDialog("Read again", "Choose a day.");
  await ask({ t: "reread", address: r.address, since }).catch((e) => showDialog("Read again", e.message));
}

async function onDisconnect(r) {
  const ok = await showDialog("Disconnect", `Stop reading and sending ${r.address} on this computer?\n\nIts emails already in Job Finder stay. Connect it again any time.`, { confirm: true, okText: "Disconnect" });
  if (ok) await ask({ t: "disconnect", address: r.address }).catch((e) => showDialog("Disconnect", e.message));
}

function renderRecent() {
  const only = $("onlyCodes").checked;
  const list = (S.recent || []).filter((m) => !only || m.codes?.length || m.links?.length).slice(0, 20);
  if (!list.length) {
    $("recent").replaceChildren(el("li", "empty", only ? "No code yet. Emails with a verification code or link show up here as they come." : "No email read yet."));
    return;
  }
  $("recent").replaceChildren(
    ...list.map((m) => {
      const li = el("li");
      const who = el("div", "who");
      who.append(el("b", "", m.fromName || m.fromAddr || "(unknown sender)"), el("span", "when", `${time(m.at)} · ${m.account}`));
      li.append(who, el("div", "subj", m.subject || "(no subject)"));
      for (const c of (m.codes || []).slice(0, 2)) {
        const b = el("button", "code-chip", c);
        b.type = "button";
        b.title = "Copy the code";
        b.addEventListener("click", () => copy(b, c));
        li.append(b, document.createTextNode(" "));
      }
      // Only web links (the link comes from an email: never javascript:, file: or the like).
      if (m.links?.length && !m.codes?.length && /^https?:\/\//i.test(m.links[0].url || "")) {
        const b = el("button", "link link-btn", `Open “${(m.links[0].text || "verify link").slice(0, 40)}”`);
        b.type = "button";
        b.title = m.links[0].url;
        b.addEventListener("click", () => chrome.tabs.create({ url: m.links[0].url }));
        li.append(b);
      }
      return li;
    })
  );
}

function renderLog() {
  const list = (S.log || []).slice(0, 50);
  $("log").replaceChildren(
    ...(list.length
      ? list.map((x) => {
          const li = el("li");
          li.append(el("span", "when", `${time(x.at)}`), el("span", `grow k-${x.kind}`, x.text));
          return li;
        })
      : [el("li", "empty", "Nothing yet.")])
  );
}

function renderSetup() {
  const r = redirects();
  $("redirectGoogle").textContent = r.google;
  $("redirectMicrosoft").textContent = r.microsoft;
  const o = S.oauth || {};
  const missing = [!o.google && "Google", !o.microsoft && "Microsoft"].filter(Boolean);
  $("setupBadge").textContent = missing.length === 2 ? "not set up" : missing.length ? `${missing[0]} not set` : "";
  $("setupState").textContent = S.conn?.ok
    ? `Google client ID: ${o.google ? "set" : "not set"} · Microsoft client ID: ${o.microsoft ? "set" : "not set"} (in Job Finder).`
    : "Connect to Job Finder to get the client IDs.";
}

// ---------------------------------------------------------------- settings + connection

async function loadSettings() {
  const s = await st.settings();
  $("interval").value = String(s.intervalSec);
  $("backfill").value = String(s.backfillHours);
  $("notify").checked = !!s.notify;
  $("paused").checked = !!s.paused;
}

async function saveSettings() {
  const s = { intervalSec: Number($("interval").value) || 60, backfillHours: Number($("backfill").value) || 24, notify: $("notify").checked, paused: $("paused").checked };
  await st.set("settings", s);
  await ask({ t: "check" }).catch(() => {});
}

async function fillConnection() {
  const c = await getConnection();
  $("appBase").value = c.base;
  $("accessKey").value = c.accessKey;
  $("deviceName").value = c.deviceName;
  $("deviceLabel").textContent = c.deviceName ? `· ${c.deviceName}` : "";
}

async function connectApp() {
  const btn = $("saveBase");
  const box = $("connResult");
  const show = (text, kind) => {
    box.textContent = text;
    box.className = `status-line ${kind}`;
    box.hidden = !text;
  };
  const base = $("appBase").value.trim();
  if (!base) return show("Enter the Job Finder app address, e.g. http://192.168.1.20:8787.", "error");
  btn.disabled = true;
  try {
    const withScheme = /^https?:\/\//i.test(base) ? base : `http://${base}`;
    if (!(await allowAppOrigin(withScheme))) return show(`Permission to reach ${withScheme} was not granted. Click Connect again and choose Allow.`, "error");
    await setConnection({ base: withScheme, accessKey: $("accessKey").value, deviceName: $("deviceName").value });
    await fillConnection();
    const h = await api("/api/health", { timeout: 10_000 });
    const off = h.device && h.device.enabled === false;
    show(off ? "Connected, but Mail Box is turned off for this device. Turn it on in Job Finder → Devices." : `Connected to Job Finder${h.device?.name ? ` as "${h.device.name}"` : ""}.`, off ? "error" : "ok");
    refreshResume();
    await ask({ t: "check" });
  } catch (e) {
    show(`Not connected: ${e.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

function wire() {
  $("checkNow").addEventListener("click", async () => {
    const b = $("checkNow");
    b.disabled = true;
    b.textContent = "Checking…";
    await ask({ t: "check" }).catch((e) => showDialog("Check now", e.message));
    setTimeout(() => {
      b.disabled = false;
      b.textContent = "Check now";
    }, 1500);
  });
  $("onlyCodes").addEventListener("change", renderRecent);
  for (const id of ["interval", "backfill", "notify", "paused"]) $(id).addEventListener("change", saveSettings);
  $("saveBase").addEventListener("click", connectApp);
  for (const b of document.querySelectorAll("[data-copy]")) b.addEventListener("click", () => copy(b, $(b.dataset.copy).textContent));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let any = false;
    for (const k of KEYS) {
      if (changes[st.key(k)]) {
        S[k] = changes[st.key(k)].newValue;
        any = true;
      }
    }
    if (any) render();
  });
  // "3 min ago" stays right.
  setInterval(() => (renderConn(), renderAccounts()), 30_000);
}

/** At the top: the resume Mail Box works for on this device (Job Finder → Devices). */
async function refreshResume() {
  const bar = $("resumeBar");
  try {
    const { resume } = await api("/api/health", { timeout: 10_000 });
    bar.textContent = resume ? `Resume: ${resume.name}` : "No resume for Mail Box on this device: choose it in Job Finder → Devices.";
    bar.className = `resume-bar ${resume ? "" : "warn"}`;
    bar.hidden = false;
  } catch {
    bar.hidden = true; // not connected: the banner says so
  }
}

async function init() {
  wire();
  await fillConnection();
  refreshResume();
  setInterval(() => document.visibilityState === "visible" && refreshResume(), 30_000);
  await loadSettings();
  await load();
  // Wake the worker (it may be asleep) and read now.
  ask({ t: "check" }).catch(() => {});
}

init();
