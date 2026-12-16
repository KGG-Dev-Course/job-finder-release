// Clicking the toolbar icon opens the side panel.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error(err));

// Remote view: the connection to Job Finder and the remotely controlled tab (lib/remote.js).
// Its listeners are added here, at the top level, so Chrome can wake this worker for them.
import { initRemote } from "./lib/remote.js";

initRemote();

// Real mouse: the connection to the Mouse server (mouse-server/mouse_server.py), lib/mouse.js.
import { initMouse } from "./lib/mouse.js";

initMouse();

// Cloudflare checks on every site: a red box around the checkbox and a random point in it logged
// in the page's console (lib/cfwatch.js, cloudflare-watch.js).
import { initCloudflareWatch } from "./lib/cfwatch.js";

initCloudflareWatch();

// Auto-bid at the times Job Finder sets for this device (Devices → Site Bidder → Schedule): told to
// the side panel, which runs it (lib/scheduler.js).
import { initScheduler } from "./lib/scheduler.js";

initScheduler();
