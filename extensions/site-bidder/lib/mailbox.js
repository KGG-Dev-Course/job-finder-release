// Mail Box from Site Bidder. Site Bidder never talks to Mail Box itself: Job Finder is in between.
//
//   Send with Mail Box   the Email card's email goes to Job Finder's outbox (POST /api/mail/send); a Mail
//                        Box that has the account of this device's resume connected sends it; the panel
//                        follows it (POST /api/mail/outbox/status) until it is sent or failed.
//   Get code from email  Job Finder waits for the email a site sends with a verification code (or a
//                        verify link) to that account (POST /api/mail/code/request, then …/wait, a long
//                        poll); Mail Box reads the account every few seconds meanwhile. The code is then
//                        filled on the page (fillCode), into one box or into a row of one-character boxes.
import { api } from "./api.js";

/** A form field that asks for a code emailed to you. */
export const CODE_FIELD = /\b(verification|verify|security|confirmation|one[- ]?time|access|login|sign[- ]?in|email(ed)?|otp)\b.{0,20}\bcode\b|\benter (the |your )?(\d+[- ](digit|character) )?code\b|\bcode\b.{0,40}\b(sent|emailed)\b|\bpasscode\b|\botp\b/i;

/** True when one of the scraped fields asks for an emailed code. */
export const asksForCode = (labels) => labels.some((t) => CODE_FIELD.test(String(t || "")));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The account of this device's resume, and whether a Mail Box has it connected: { account, ready, devices, message }. */
export const status = () => api("/api/mail/status");

/** Queue the email. json: { to, subject, body, attach, format, jobUrl, site, siteName, jobTitle, company }. */
export const send = (json) => api("/api/mail/send", { method: "POST", json });

const FINAL = new Set(["sent", "failed", "cancelled"]);

/**
 * Follow a queued email until it is sent, failed or cancelled (or `ms` passes). `onUpdate(task)` on
 * every change. Resolves with its last state.
 */
export async function followSend(id, { onUpdate = () => {}, ms = 180_000, stopped = () => false } = {}) {
  const until = Date.now() + ms;
  let last = "";
  for (;;) {
    const t = await api("/api/mail/outbox/status", { method: "POST", json: { id }, timeout: 15_000 });
    const key = `${t.status}|${t.wait || ""}`;
    if (key !== last) {
      last = key;
      onUpdate(t);
    }
    if (FINAL.has(t.status) || Date.now() > until || stopped()) return t;
    await sleep(t.status === "sending" ? 1500 : 2500);
  }
}

/**
 * Wait for the verification code: { jobUrl, site, siteName, jobTitle, company, since }. `onUpdate(r)`
 * with the request as it goes ({ status: waiting | found | expired | cancelled, account, ready,
 * message, code, link, from, subject }). Resolves with the last state. stop(): cancel(id).
 */
export async function waitForCode(job, { onUpdate = () => {}, stopped = () => false } = {}) {
  let r = await api("/api/mail/code/request", { method: "POST", json: job, timeout: 15_000 });
  const first = r;
  onUpdate(r);
  while (r.status === "waiting" && !stopped()) {
    const t0 = Date.now();
    r = { ...first, ...(await api("/api/mail/code/wait", { method: "POST", json: { id: first.id, timeout: 20_000 }, timeout: 35_000 })) };
    onUpdate(r);
    // Job Finder normally holds the request until something changes: one that answers at once
    // (an older app) must not turn this into a request storm.
    if (r.status === "waiting" && Date.now() - t0 < 1000) await new Promise((res) => setTimeout(res, 1000));
  }
  return r;
}

export const cancel = (id) => api("/api/mail/code/cancel", { method: "POST", json: { id }, timeout: 10_000 }).catch(() => {});

/**
 * How many code forms the tab shows now (every frame): Greenhouse's "Security code" boxes (shown
 * on the form after Submit: "A verification code was sent to …"), a box marked
 * autocomplete="one-time-code", or a visible box whose label asks for an emailed code. 0 when none
 * (or the tab can't be read).
 */
export async function codeAsked(tabId) {
  const res = await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, func: codeAskedInPage, args: [CODE_FIELD.source] })
    .catch(() => []);
  return res.reduce((n, x) => n + (Number(x?.result) || 0), 0);
}

/** Runs in the page (self-contained): the count of code forms shown in this frame. */
function codeAskedInPage(source) {
  const re = new RegExp(source, "i");
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none";
  };
  const forms = new Set();
  // Greenhouse: <fieldset id="email-verification"> with a row of #security-input-N boxes.
  for (const e of document.querySelectorAll('#email-verification, .email-verification, input[id^="security-input-"]')) {
    if (visible(e)) forms.add(e.closest("#email-verification, .email-verification, fieldset, form") || e);
  }
  for (const e of document.querySelectorAll("input")) {
    if (e.disabled || !visible(e) || !/^(text|tel|number|password|)$/i.test(e.getAttribute("type") || "")) continue;
    const label = [
      e.getAttribute("autocomplete") === "one-time-code" ? "verification code" : "",
      ...[...(e.labels || [])].map((l) => l.textContent),
      e.getAttribute("aria-label"),
      e.placeholder,
      e.closest("fieldset")?.querySelector("legend")?.textContent,
    ].filter(Boolean).join(" ");
    if (re.test(label)) forms.add(e.closest("fieldset, form") || e);
  }
  return forms.size;
}

/**
 * Put `code` into the page's code field, in every frame of the tab. Returns { ok, how, where } of
 * the frame that took it, or { ok: false }.
 */
export async function fillCode(tabId, code) {
  const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: fillCodeInPage, args: [String(code)] });
  const done = results.map((x) => x.result).filter(Boolean);
  return done.find((x) => x.ok) || done.find((x) => x.found) || { ok: false };
}

/**
 * Runs in the page (self-contained). A row of one-character boxes (4 or more) gets one character
 * each, as typed (some pages move to the next box by themselves); else the box that is for a code
 * (autocomplete="one-time-code", or its label / name says code) gets the whole code. Events as typing.
 */
function fillCodeInPage(code) {
  const KEY = /(verif|security|confirm|one[- ]?time|otp|passcode|pass code|\bpin\b|\bcode\b|token|2fa|mfa)/i;
  const NOT = /(e-?mail|name|phone|mobile|address|street|city|zip|postal|search|linkedin|github|url|website|salary|promo|coupon|referral|discount|country)/i;
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(e);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  };
  const own = (e) => [e.name, e.id, e.placeholder, e.getAttribute("aria-label"), e.getAttribute("autocomplete"), e.getAttribute("data-testid")].filter(Boolean).join(" ");
  const around = (e) => {
    const parts = [];
    if (e.labels) for (const l of e.labels) parts.push(l.textContent);
    for (const id of (e.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)) parts.push(document.getElementById(id)?.textContent || "");
    let p = e.parentElement;
    for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
      const t = (p.innerText || "").trim();
      if (t) {
        parts.push(t.slice(0, 400));
        break;
      }
    }
    return parts.join(" ");
  };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const typeChar = (e, ch) => {
    e.focus();
    e.dispatchEvent(new KeyboardEvent("keydown", { key: ch, bubbles: true, cancelable: true }));
    e.dispatchEvent(new KeyboardEvent("keypress", { key: ch, bubbles: true, cancelable: true }));
    setter.call(e, ch);
    e.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
    e.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const inputs = [...document.querySelectorAll("input")].filter(
    (e) => !e.disabled && !e.readOnly && /^(text|tel|number|password|search|)$/i.test(e.getAttribute("type") || "") && visible(e)
  );

  // A row of one-character boxes.
  const singles = inputs.filter((e) => e.maxLength === 1 || e.maxLength === 2 || (e.getBoundingClientRect().width < 64 && KEY.test(own(e) + around(e))));
  if (singles.length >= 4) {
    let box = singles[0].parentElement;
    for (let i = 0; i < 5 && box && singles.filter((s) => box.contains(s)).length < 4; i++) box = box.parentElement;
    const group = box ? singles.filter((s) => box.contains(s)) : [];
    if (group.length >= 4) {
      for (let i = 0; i < group.length && i < code.length; i++) typeChar(group[i], code[i]);
      const typed = () => group.map((e) => e.value).join("").replace(/\s/g, "");
      if (typed() === code) return { ok: true, found: true, how: `${group.length} boxes`, where: around(group[0]).slice(0, 80) };
      // Some take the whole code as a paste in the first box.
      for (const e of group) setter.call(e, "");
      const dt = new DataTransfer();
      dt.setData("text/plain", code);
      group[0].focus();
      group[0].dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      return { ok: typed() === code, found: true, how: "pasted into the boxes", where: around(group[0]).slice(0, 80) };
    }
  }

  // One box for the code.
  const score = (e) => {
    let s = 0;
    const mine = own(e);
    if (/one-time-code/i.test(e.getAttribute("autocomplete") || "")) s += 10;
    if (KEY.test(mine)) s += 5;
    else if (KEY.test(around(e))) s += 3;
    if (NOT.test(mine) || NOT.test(e.type)) s -= 6;
    if (e.maxLength > 0 && e.maxLength >= code.length && e.maxLength <= 12) s += 2;
    if (!e.value) s += 1;
    return s;
  };
  const best = inputs.map((e) => [score(e), e]).filter(([s]) => s >= 4).sort((a, b) => b[0] - a[0])[0];
  if (!best) return { ok: false, found: false };
  const e = best[1];
  e.focus();
  e.select?.();
  setter.call(e, code);
  e.dispatchEvent(new InputEvent("input", { bubbles: true, data: code, inputType: "insertFromPaste" }));
  e.dispatchEvent(new Event("change", { bubbles: true }));
  const ok = e.value.replace(/[\s-]/g, "") === code;
  return { ok, found: true, how: "1 box", where: (own(e) || around(e)).slice(0, 80) };
}
