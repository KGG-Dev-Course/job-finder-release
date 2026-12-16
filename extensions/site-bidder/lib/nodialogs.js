// While Auto-bid runs, the pages it opens can't stop it with a browser dialog (alert, confirm,
// prompt, "Leave site?"): no-dialogs.js is registered in every page and frame (MAIN world,
// document_start) and answers them by itself. See that file.
//   muteDialogs()     on: pages loaded from now on get it; tabs already open get it at once
//   unmuteDialogs()   off: pages loaded from now on show their dialogs again (the panel calls it
//                     when Auto-bid ends, and when it opens, in case it was closed mid-run)
// Needs the <all_urls> permission (Auto-bid asks for it before it starts); without it, nothing.

const ID = "jf-no-dialogs";
const FILE = "no-dialogs.js";

const registered = async () => (await chrome.scripting.getRegisteredContentScripts({ ids: [ID] }).catch(() => [])).length > 0;

/** Dialogs answered by themselves from now on, in new pages and in the tabs open now. */
export async function muteDialogs(windowId = null) {
  try {
    if (!(await chrome.permissions.contains({ origins: ["<all_urls>"] }))) return false;
    if (!(await registered())) {
      await chrome.scripting.registerContentScripts([
        { id: ID, js: [FILE], matches: ["<all_urls>"], allFrames: true, matchOriginAsFallback: true, runAt: "document_start", world: "MAIN", persistAcrossSessions: false },
      ]);
    }
    // Tabs open already in Auto-bid's window (the link's tab may be loading now); the user's other
    // windows are left alone (their confirm() must not be answered OK for them). A tab showing a
    // dialog right now can't run scripts until it is answered: not waited for.
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"], ...(windowId != null ? { windowId } : {}) });
    await Promise.all(
      tabs.map((t) =>
        Promise.race([
          chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, world: "MAIN", injectImmediately: true, files: [FILE] }).catch(() => {}),
          new Promise((r) => setTimeout(r, 1500)),
        ])
      )
    );
    return true;
  } catch (e) {
    console.warn("[Site Bidder] Dialogs not muted:", e.message);
    return false;
  }
}

/** Pages loaded from now on show their dialogs again (pages open now keep theirs answered). */
export async function unmuteDialogs() {
  try {
    if (await registered()) await chrome.scripting.unregisterContentScripts({ ids: [ID] });
  } catch (e) {
    console.warn("[Site Bidder] Dialogs not unmuted:", e.message);
  }
}
