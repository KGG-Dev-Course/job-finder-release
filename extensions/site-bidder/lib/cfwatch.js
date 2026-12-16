// Registers cloudflare-watch.js in every page and frame of every site, while Site Bidder may read
// all sites (the optional <all_urls> permission, asked for by "Grab job"). On a Cloudflare check it
// draws a red box around the checkbox and logs a random point inside it (see that file).

const ID = "jf-cloudflare-watch";
const FILE = "cloudflare-watch.js";

async function sync() {
  try {
    const granted = await chrome.permissions.contains({ origins: ["<all_urls>"] });
    const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [ID] })).length > 0;
    if (granted && !registered) {
      await chrome.scripting.registerContentScripts([
        { id: ID, js: [FILE], matches: ["<all_urls>"], allFrames: true, runAt: "document_idle", persistAcrossSessions: true },
      ]);
      // Tabs already open get it now too, not only after their next load.
      const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
      await Promise.all(tabs.map((t) =>
        chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: [FILE] }).catch(() => {})));
    } else if (!granted && registered) {
      await chrome.scripting.unregisterContentScripts({ ids: [ID] });
    }
  } catch (e) {
    console.warn("[Site Bidder] Cloudflare watch:", e.message);
  }
}

export function initCloudflareWatch() {
  chrome.runtime.onInstalled.addListener(sync);
  chrome.runtime.onStartup.addListener(sync);
  chrome.permissions.onAdded.addListener(sync);
  chrome.permissions.onRemoved.addListener(sync);
  sync();
}
