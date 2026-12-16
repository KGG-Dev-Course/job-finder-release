// Mail Box's background worker: the toolbar icon opens the side panel; the engine (lib/engine.js)
// checks in with Job Finder, reads the connected accounts and sends their emails. An alarm every 30 s
// starts it again after Chrome stopped the worker or Job Finder was closed. The side panel asks it to
// connect, disconnect, test, read now or read again since a day (messages below): everything that writes the accounts is done
// here, one thing at a time.
import * as engine from "./lib/engine.js";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e));

chrome.alarms.get("mailbox").then((a) => a || chrome.alarms.create("mailbox", { periodInMinutes: 0.5 }));
chrome.alarms.onAlarm.addListener((a) => a.name === "mailbox" && engine.loop("alarm"));
chrome.runtime.onStartup.addListener(() => engine.loop("startup"));
chrome.runtime.onInstalled.addListener(() => engine.loop("installed"));

const HANDLERS = {
  connect: (m) => engine.connect(m.address, m.provider),
  disconnect: (m) => engine.disconnect(m.address),
  test: (m) => engine.sendTest(m.address),
  reread: (m) => engine.rereadSince(m.address, m.since),
  check: async () => (engine.kick(), {}),
};

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const fn = sender.id === chrome.runtime.id && HANDLERS[m?.t];
  if (!fn) return false;
  Promise.resolve()
    .then(() => fn(m))
    .then((data) => reply({ ok: true, data }), (e) => reply({ ok: false, error: e.message || String(e), code: e.code || "" }));
  return true; // answered later
});

engine.loop("start");
