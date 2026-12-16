// GitHub REST API client (fetch only) and the token lookup.
import { spawnSync } from "node:child_process";
import https from "node:https";
import dns from "node:dns";

// Public DNS, for a download whose host this computer's DNS answers wrongly (some networks send
// GitHub's file storage, *.blob.core.windows.net, to an address that never answers).
const publicDns = new dns.promises.Resolver();
publicDns.setServers(["8.8.8.8", "1.1.1.1"]);
function publicLookup(host, opts, cb) {
  if (typeof opts === "function") (cb = opts), (opts = {});
  publicDns.resolve4(host).then(
    (ips) => (opts.all ? cb(null, ips.map((address) => ({ address, family: 4 }))) : cb(null, ips[0], 4)),
    (err) => cb(err)
  );
}

/** GET url into a Buffer over HTTPS, its host looked up with public DNS (TLS still checks the certificate). */
function getWithPublicDns(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup: publicLookup, headers: { "user-agent": "job-finder-release" } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} from ${new URL(url).host}`));
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });
    req.setTimeout(120_000, () => req.destroy(new Error("download stalled for 2 minutes")));
    req.on("error", reject);
  });
}

/** "https://github.com/owner/repo.git" or "git@github.com:owner/repo.git" → "owner/repo". */
export function parseRepo(url) {
  const m = /github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(url || "").trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * A GitHub token, from (in order) GITHUB_TOKEN / GH_TOKEN, the GitHub CLI, or the credential Git
 * already uses for github.com (Git Credential Manager). Returns { token, from } or null.
 */
export function findToken() {
  for (const name of ["GITHUB_TOKEN", "GH_TOKEN"]) {
    if (process.env[name]) return { token: process.env[name].trim(), from: name };
  }
  const gh = spawnSync("gh", ["auth", "token"], { encoding: "utf8" });
  if (gh.status === 0 && gh.stdout.trim()) return { token: gh.stdout.trim(), from: "GitHub CLI" };
  const git = spawnSync("git", ["credential", "fill"], {
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const m = /^password=(.+)$/m.exec(git.stdout || "");
  if (git.status === 0 && m) return { token: m[1].trim(), from: "Git credential manager" };
  return null;
}

export class GitHub {
  constructor(token) {
    this.token = token;
  }

  /**
   * One API call. `path` is "/repos/…" or a full URL. A Buffer body is sent as is (uploads).
   * Options: allow404 (return null), raw (return the body as a Buffer).
   */
  async req(method, path, body, { allow404 = false, raw = false, headers = {} } = {}) {
    const url = path.startsWith("http") ? path : `https://api.github.com${path}`;
    const isBuffer = Buffer.isBuffer(body);
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "job-finder-release",
        ...(body != null && !isBuffer ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body == null ? undefined : isBuffer ? body : JSON.stringify(body),
    });
    if (res.status === 404 && allow404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`GitHub ${method} ${url} → HTTP ${res.status}: ${text.slice(0, 400)}`);
      err.status = res.status;
      throw err;
    }
    if (raw) return Buffer.from(await res.arrayBuffer());
    if (res.status === 204) return null;
    const type = res.headers.get("content-type") || "";
    return type.includes("json") ? res.json() : res.text();
  }

  /**
   * A file the API redirects to (an Actions artifact): the redirect is read here, the token is not
   * sent on to the file's host, and when that host can't be reached it is tried again with public DNS.
   */
  async download(path) {
    const url = path.startsWith("http") ? path : `https://api.github.com${path}`;
    const res = await fetch(url, {
      redirect: "manual",
      headers: { authorization: `Bearer ${this.token}`, accept: "application/vnd.github+json", "user-agent": "job-finder-release" },
    });
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) {
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      throw new Error(`GitHub GET ${url} → HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 400)}`);
    }
    try {
      const file = await fetch(location);
      if (!file.ok) throw new Error(`HTTP ${file.status} from ${new URL(location).host}`);
      return Buffer.from(await file.arrayBuffer());
    } catch (err) {
      if (!err.cause) throw err; // an HTTP error: the host was reached
      console.log(`  ${new URL(location).host} can't be reached (${err.cause.code || err.cause.message}): trying with public DNS…`);
      return getWithPublicDns(location);
    }
  }
}
