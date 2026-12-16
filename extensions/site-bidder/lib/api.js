// Thin client for the Job Finder desktop app (../desktop-app). The app holds the settings,
// secrets and resume; the extension keeps only the connection: the app address, the access
// key (needed when the app runs on another computer) and an optional name for this device.
// Every request says which extension and device it comes from, so the app can show this
// device and turn the extension off for it.

export const DEFAULT_APP_BASE = "http://127.0.0.1:8787";
export const EXTENSION = "sites";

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
const pause = (ms) => new Promise((r) => setTimeout(r, ms + Math.random() * ms * 0.5));

/**
 * Call the app. `json` is sent as a JSON body. Throws AppError(message from the app).
 * `retry`: try again when there was no answer (default: GETs only; see RETRY_MS).
 */
export async function api(path, { method = "GET", json, timeout = 0, retry = method === "GET" } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiOnce(path, { method, json, timeout });
    } catch (e) {
      if (!retry || !e?.retryable || attempt >= RETRY_MS.length) throw e;
      console.warn(`Job Finder: ${method} ${path} failed (${e.message}); trying again.`);
      await pause(RETRY_MS[attempt]);
    }
  }
}

async function apiOnce(path, { method, json, timeout }) {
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
  // `timeout` (ms): give up instead of waiting for an address that never answers. Calls that set
  // none still end some time: a connection that died silently must not hang Auto-bid for good
  // (10 minutes: more than generating a resume takes, two OpenAI calls of at most 4 minutes).
  timeout ||= 600_000;
  init.signal = AbortSignal.timeout(timeout);
  let res;
  try {
    res = await fetch(`${root}${path}`, init);
  } catch (e) {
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
    // The connection dropped while the answer came in.
    throw Object.assign(new AppError(`The answer from Job Finder was cut off (${e.message}).`), { retryable: e?.name !== "TimeoutError" });
  }
}

/** Settings → "Attach my resume as": "pdf" (the default) or "docx". */
export async function resumeFormat() {
  const { resumeFormat: f } = await chrome.storage.local.get("resumeFormat");
  return f === "docx" ? "docx" : "pdf";
}

export async function setResumeFormat(f) {
  await chrome.storage.local.set({ resumeFormat: f === "docx" ? "docx" : "pdf" });
}

/** PDF: try it, else the DOCX (when the app can't make a PDF). DOCX: only that. */
async function inFormat(format, pdf, docx) {
  if ((format || (await resumeFormat())) === "docx") return docx();
  try {
    return await pdf();
  } catch (e) {
    console.warn("Resume PDF failed, attaching the DOCX:", e?.message);
    return docx();
  }
}

/**
 * The resume to attach to a bid, in the format chosen in Settings (PDF by default): the tailored
 * one when generated for `jobUrl`, else yours. { name, type, base64, tailored }.
 */
export function resumeFile(jobUrl, format) {
  return inFormat(
    format,
    () => api("/api/site/resume", { method: "POST", json: { jobUrl, format: "pdf" }, retry: true }),
    () => api("/api/site/resume", { method: "POST", json: { jobUrl }, retry: true })
  );
}

/**
 * A cover letter for a form whose Cover letter upload is required (Rippling): written by AI in the
 * app for `job` ({ site, siteName, jobDesc, jobUrl, jobTitle, company, details }), in the format
 * chosen in Settings (the app falls back to DOCX when it can't print a PDF). { name, type, base64, text, tailored }.
 */
export async function coverLetterFile(job, format) {
  return api("/api/site/cover-letter", { method: "POST", json: { ...job, format: format || (await resumeFormat()) } });
}

/**
 * A references file for a form whose professional references upload is required (Workable): made
 * in the app ("available upon request" with your contact details; no references are made up), in
 * the format chosen in Settings. { name, type, base64 }.
 */
export async function referencesFile(format) {
  return api("/api/site/references", { method: "POST", json: { format: format || (await resumeFormat()) }, retry: true });
}

/** The same for a step-by-step form (the app's current job). */
export function fillResumeFile(format) {
  return inFormat(
    format,
    () => api("/api/fill/resume", { method: "POST", json: { format: "pdf" }, retry: true }),
    () => api("/api/fill/resume")
  );
}
