// The Email card's "Fill email": puts the recipient, the subject, the email and the resume (PDF)
// into an email compose form on the tab — Gmail's or Outlook's compose window, or a site's own
// contact form. Never sends.

/**
 * Fill the compose form on the tab. `mail`: { to, subject, body }; `file`: { name, type, base64 }
 * or null. Returns { ok, noForm, filled: [names], skipped: [names], attached, failed: [reasons] }.
 */
export async function fillEmail(tabId, mail, file) {
  const inPage = async (func, args) => (await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args }))[0]?.result;
  const rep = (await inPage(fillEmailInPage, [mail, file])) || { ok: false, noForm: true, filled: [], skipped: [], attached: "", failed: [] };
  if (rep.toPending?.length) {
    try {
      await typeRecipients(tabId, rep.toPending);
      const left = await inPage(recipientsMissing, [rep.toPending]);
      if (left?.length) rep.failed.unshift(`To: check the recipient (${left.join(", ")} may not be added)`);
      else rep.filled.unshift("To");
    } catch (e) {
      rep.failed.unshift(`To: ${e.message} — add ${rep.toPending.join(", ")} there`);
    } finally {
      await inPage(() => document.querySelector("[data-jf-email-to]")?.removeAttribute("data-jf-email-to"), []).catch(() => {});
    }
  }
  delete rep.toPending;
  return rep;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Type the addresses into the recipient field the page marked (data-jf-email-to) with real key
 * presses (the DevTools protocol), each followed by Enter: Gmail and Outlook make a chip of it.
 * Chrome shows "started debugging this browser" while it runs.
 */
async function typeRecipients(tabId, addrs) {
  const t = { tabId };
  let ours = false;
  try {
    await chrome.debugger.attach(t, "1.3");
    ours = true;
  } catch (e) {
    // Remote view (or Fill) has it already: use it, leave it attached.
    if (!/already attached/i.test(e?.message || "")) throw new Error("Chrome did not allow typing on the page");
  }
  const send = (method, params) => chrome.debugger.sendCommand(t, method, params);
  try {
    // The side panel has the focus: the page acts focused so the keys reach the field.
    await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    const { result } = await send("Runtime.evaluate", {
      expression: `(() => { const el = document.querySelector("[data-jf-email-to]"); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); el.focus(); return true; })()`,
      returnByValue: true,
    });
    if (!result?.value) throw new Error("the recipient field is gone");
    await sleep(150);
    const key = (type, k, code, vk, text) =>
      send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text ? { text, unmodifiedText: text } : {}) });
    for (const a of addrs) {
      await send("Input.insertText", { text: a });
      await sleep(400); // the address suggestions open
      await key("keyDown", "Enter", "Enter", 13, "\r");
      await key("keyUp", "Enter", "Enter", 13);
      await sleep(300);
    }
  } finally {
    if (ours) await chrome.debugger.detach(t).catch(() => {});
  }
}

/** Runs in the page: the addresses not made recipients (chips) yet: still plain typed text. */
function recipientsMissing(addrs) {
  const to = document.querySelector("[data-jf-email-to]");
  if (!to) return [];
  let typed;
  if (to.isContentEditable) {
    // Outlook: the chips are elements inside the field; typed text is a bare text node.
    typed = [...to.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ");
  } else typed = to.value || "";
  typed = typed.toLowerCase();
  return addrs.filter((a) => typed.includes(a.toLowerCase()));
}

/** Runs in the page (self-contained). See fillEmail. */
async function fillEmailInPage(mail, file) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const labelOf = (el) => {
    const byId = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.innerText;
    const wrap = el.closest("label")?.innerText;
    return [el.getAttribute("aria-label"), el.getAttribute("name"), el.getAttribute("placeholder"), el.getAttribute("title"), el.id, byId, wrap]
      .filter(Boolean).join(" ").toLowerCase();
  };
  const editable = (el) => el.isContentEditable;
  const textOf = (el) => (editable(el) ? el.innerText : el.value || "").trim();
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isSearch = (el) => /search/.test(labelOf(el)) || el.type === "search" || !!el.closest("[role=search], form[role=search]");

  const TEXTS = 'input:not([type]), input[type=text], input[type=email], textarea, [contenteditable=""], [contenteditable=true], [contenteditable=plaintext-only]';
  const find = (root, test) => [...root.querySelectorAll(TEXTS)].filter((el) => visible(el) && !el.disabled && !el.readOnly && !isSearch(el)).find(test);

  const isSubject = (el) => el.tagName !== "TEXTAREA" && /\bsubject\b|subjectbox/.test(labelOf(el));
  // `strict`: a page with no subject field (a site's contact form) needs a box named like a message.
  const isBody = (el, strict = false) => {
    if (!(el.tagName === "TEXTAREA" || editable(el))) return false;
    const l = labelOf(el);
    if (/\bsubject\b|recipient/.test(l) || /^(to|cc|bcc)\b/.test(l.trim())) return false;
    return /message|body|content|compose|e-?mail|\bmail\b|comment|editor|cover/.test(l) || (!strict && (el.tagName === "TEXTAREA" || el.getAttribute("role") === "textbox"));
  };
  const isTo = (el) => {
    const l = labelOf(el);
    if (/\b(cc|bcc|from|subject|name|phone|body|message)\b/.test(l)) return false;
    return /^to\b|recipients?/.test(l.trim()) ||(!editable(el) && el.tagName !== "TEXTAREA" && (el.type === "email" || /\be-?mail\b/.test(l)));
  };

  // The compose window: the smallest part of the page that has both the subject and the email box
  // (Gmail can have several compose windows open), else the page.
  let root = document;
  const subject0 = find(document, isSubject);
  const body0 = find(document, (el) => isBody(el, true));
  if (subject0) {
    for (let p = subject0.parentElement; p; p = p.parentElement) {
      if (find(p, isBody)) {
        root = p;
        break;
      }
    }
  } else if (!body0) {
    return { ok: false, noForm: true, filled: [], skipped: [], attached: "", failed: [] };
  }
  const subject = subject0 && find(root, isSubject);
  const body = find(root, (el) => isBody(el) && el !== subject);
  if (!body) return { ok: false, noForm: true, filled: [], skipped: [], attached: "", failed: [] };
  // To: in the compose window, or (a contact form) anywhere before the email box.
  const to = find(root, (el) => isTo(el) && el !== subject && el !== body);

  const report = { ok: true, noForm: false, filled: [], skipped: [], attached: "", failed: [] };
  const flash = (el) => {
    const old = el.style.outline;
    el.style.outline = "2px solid #22c55e";
    setTimeout(() => (el.style.outline = old), 1500);
  };
  const setInput = (el, v) => {
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    fire(el, "input");
    fire(el, "change");
  };
  /** Type into a contenteditable at its start (keeps a signature below it), as the editor expects. */
  const insertEditable = (el, v, { replace = false } = {}) => {
    el.focus();
    const sel = getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    if (!replace) range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    if (!document.execCommand("insertText", false, v)) {
      // Editors that ignore execCommand: plain text with line breaks.
      const div = document.createElement("div");
      div.innerText = v;
      el.prepend(...div.childNodes);
      fire(el, "input");
    }
  };

  // To. Gmail/Outlook turn the address into a chip; one already there (a Gmail draft opened with
  // it) is left alone.
  const addrs = String(mail.to || "").split(/[,;\s]+/).filter(Boolean);
  if (addrs.length && to) {
    try {
      const have = norm(root === document ? textOf(to) : `${root.innerText} ${[...root.querySelectorAll("[email], [data-hovercard-id]")].map((x) => x.getAttribute("email") || x.getAttribute("data-hovercard-id")).join(" ")}`);
      const missing = addrs.filter((a) => !have.includes(a.toLowerCase()) && !norm(textOf(to)).includes(a.toLowerCase()));
      if (!missing.length) report.skipped.push("To");
      else if (editable(to) || to.getAttribute("role") === "combobox" || to.hasAttribute("aria-autocomplete")) {
        // A recipient field that makes chips (Gmail, Outlook) only reacts to real key presses:
        // the extension types it (typeRecipients), after the rest is filled.
        to.setAttribute("data-jf-email-to", "1");
        report.toPending = missing;
      } else {
        // A plain address box (a site's contact form).
        setInput(to, [textOf(to), ...missing].filter(Boolean).join(", "));
        fire(to, "blur");
        flash(to);
        report.filled.push("To");
      }
    } catch (e) {
      report.failed.push(`To: ${e.message}`);
    }
  } else if (addrs.length) report.failed.push("To: no recipient field on this form (add it there)");

  // Subject.
  if (mail.subject && subject) {
    try {
      if (norm(textOf(subject)) === norm(mail.subject)) report.skipped.push("Subject");
      else {
        if (editable(subject)) insertEditable(subject, mail.subject, { replace: true });
        else setInput(subject, mail.subject);
        flash(subject);
        report.filled.push("Subject");
      }
    } catch (e) {
      report.failed.push(`Subject: ${e.message}`);
    }
  } else if (mail.subject && root !== document) report.failed.push("Subject: no subject field");

  // The email: already there (a Gmail draft opened with it) is left alone.
  try {
    const head = norm(mail.body).slice(0, 60);
    if (head && norm(textOf(body)).includes(head)) report.skipped.push("Email");
    else {
      if (editable(body)) insertEditable(body, textOf(body) ? `${mail.body}\n\n` : mail.body);
      else setInput(body, mail.body);
      flash(body);
      report.filled.push("Email");
    }
  } catch (e) {
    report.failed.push(`Email: ${e.message}`);
  }

  // The resume: the form's file input (not an image-only one), else dropped on the email box
  // (Gmail and Outlook attach dropped files).
  if (file?.base64) {
    try {
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
      const f = new File([bytes], file.name || "resume.pdf", { type: file.type || "application/pdf" });
      const dt = () => {
        const d = new DataTransfer();
        d.items.add(f);
        return d;
      };
      const okAccept = (el) => {
        const a = (el.accept || "").toLowerCase();
        return !a || /pdf|application\/|\*\/\*|\.docx?/.test(a) || !/image|video|audio/.test(a);
      };
      const inputs = (r) => [...r.querySelectorAll("input[type=file]")].filter((el) => !el.disabled && okAccept(el));
      const input = inputs(root)[0] || (root !== document && inputs(document).find((el) => !el.closest("[role=search]")));
      if (input) {
        input.files = dt().files;
        fire(input, "input");
        fire(input, "change");
      } else {
        const d = dt();
        for (const type of ["dragenter", "dragover", "drop"]) {
          body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: d }));
          await sleep(60);
        }
      }
      report.attached = f.name;
    } catch (e) {
      report.failed.push(`Resume: ${e.message}`);
    }
  }
  body.focus?.();
  return report;
}
