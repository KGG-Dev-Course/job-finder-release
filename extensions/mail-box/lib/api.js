// Thin client for the Job Finder desktop app (../desktop-app); the same as Site Bidder's (extension key "mail"). The app holds the settings,
// secrets and resume; the extension keeps only the connection: the app address, the access
// key (needed when the app runs on another computer) and an optional name for this device.
// Every request says which extension and device it comes from, so the app can show this
// device and turn the extension off for it.

export const DEFAULT_APP_BASE = "http://127.0.0.1:8787";
export const EXTENSION = "mail";

/** "1.2.3.4:8787" -> "http://1.2.3.4:8787" (no trailing slash). */
const clean = (url) => {
  const u = String(url || "").trim().replace(/\/+$/, "");
  return u && !/^https?:\/\//i.test(u) ? `http://${u}` : u;
};

export async function getAppBase() {
  const { apiBase } = await chrome.storage.local.get("apiBase");
  return clean(apiBase) || DEFAULT_APP_BASE;
}

/** { base, accessKey, deviceName } */
export async function getConnection() {
  const { accessKey, deviceName } = await chrome.storage.local.get(["accessKey", "deviceName"]);
  return { base: await getAppBase(), accessKey: accessKey || "", deviceName: deviceName || "" };
}

export async function setConnection({ base, accessKey, deviceName }) {
  await chrome.storage.local.set({
    apiBase: clean(base),
    accessKey: String(accessKey || "").trim(),
    deviceName: String(deviceName || "").trim().slice(0, 60),
  });
}

/** True for an app on this computer (no access key or extra permission needed). */
export const isLocalBase = (base) => /^https?:\/\/(127\.\d+\.\d+\.\d+|localhost)(:\d+)?$/i.test(clean(base));

/**
 * An app on another computer needs permission to reach its address. Call it first in a
 * click handler (the request needs the user gesture). Resolves true when allowed.
 */
export async function allowAppOrigin(base) {
  if (isLocalBase(base)) return true;
  let origin;
  try {
    origin = new URL(clean(base)).origin;
  } catch {
    return false;
  }
  return chrome.permissions.request({ origins: [`${origin}/*`] }).catch(() => false);
}

export async function installId() {
  let { installId: id } = await chrome.storage.local.get("installId");
  if (!id) {
    id = crypto.randomUUID();
    await chrome.storage.local.set({ installId: id });
  }
  return id;
}

/** Error from the app; `code` is "device_disabled" or "access_key" when it applies. */
export class AppError extends Error {
  constructor(message, code = "") {
    super(message);
    this.code = code;
  }
}

// A call that got no answer (the connection failed or dropped, or a router / tunnel such as
// Cloudflare said the app can't be reached right now) is tried again after these pauses, but only
// when doing it twice can't do anything twice: GETs, and the calls that pass `retry: true` (they
// only read). A timeout isn't tried again (it waited already), nor is an answer from the app.
const RETRY_MS = [500, 1500];
const GATEWAY = new Set([502, 503, 504, 520, 521, 522, 523, 524, 530]);
const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms + Math.random() * ms * 0.5);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(new AppError("Stopped.", "aborted"))), { once: true });
  });

/**
 * Call the app. `json` is sent as a JSON body. Throws AppError(message from the app).
 * `retry`: try again when there was no answer (default: GETs only; see RETRY_MS).
 */
export async function api(path, { method = "GET", json, timeout = 0, signal = null, retry = method === "GET" } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiOnce(path, { method, json, timeout, signal });
    } catch (e) {
      if (!retry || !e?.retryable || attempt >= RETRY_MS.length || signal?.aborted) throw e;
      console.warn(`Job Finder: ${method} ${path} failed (${e.message}); trying again.`);
      await pause(RETRY_MS[attempt], signal);
    }
  }
}

async function apiOnce(path, { method, json, timeout, signal }) {
  const { base: root, accessKey, deviceName } = await getConnection();
  const init = {
    method,
    headers: {
      "X-JF-Install": await installId(),
      "X-JF-Extension": EXTENSION,
      "X-JF-Version": chrome.runtime.getManifest().version,
    },
  };
  if (deviceName) init.headers["X-JF-Device-Name"] = encodeURIComponent(deviceName);
  if (accessKey) init.headers["X-JF-Key"] = accessKey;
  if (json !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(json);
  }
  // `timeout` (ms): give up instead of waiting for an address that never answers.
  if (timeout || signal) init.signal = AbortSignal.any([timeout && AbortSignal.timeout(timeout), signal].filter(Boolean));
  let res;
  try {
    res = await fetch(`${root}${path}`, init);
  } catch (e) {
    if (e?.name === "AbortError") throw new AppError("Stopped.", "aborted");
    if (e?.name === "TimeoutError")
      throw new AppError(
        `No answer from ${root} after ${Math.round(timeout / 1000)} s. Check the address, that Job Finder is running with Network access on, ` +
          "and that port 8787 is allowed by the firewall (and forwarded by the router when connecting over the internet)."
      );
    throw Object.assign(
      new AppError(
        isLocalBase(root)
          ? `Cannot reach the Job Finder app at ${root}. Start the desktop app (npm start in desktop-app).`
          : `Cannot reach the Job Finder app at ${root}. Check that it is running with Network access on, and click Connect in App connection.`
      ),
      { retryable: true }
    );
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new AppError(data.error || `App error ${res.status}`, data.code || ""), { retryable: GATEWAY.has(res.status) && !data.error });
  }
  try {
    return await res.json();
  } catch (e) {
    if (e?.name === "AbortError") throw new AppError("Stopped.", "aborted");
    // The connection dropped while the answer came in.
    throw Object.assign(new AppError(`The answer from Job Finder was cut off (${e.message}).`), { retryable: e?.name !== "TimeoutError" });
  }
}
