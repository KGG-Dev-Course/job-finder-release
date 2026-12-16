// Signing in to the email accounts (OAuth 2.0 in a Chrome sign-in window, chrome.identity):
//
//   Gmail    Google's token flow for a "Web application" client: an access token for an hour. When it
//            runs out it is renewed without a window (prompt=none) while Chrome is still signed in to
//            that Google account; else the account says "Sign in again".
//   Outlook  Microsoft's code flow with PKCE for a "Single-page application" client: an access token
//            and a refresh token (renewed by itself for a day at a time; then like Gmail, without a
//            window while signed in to Microsoft in Chrome).
//
// The client ids come from Job Finder (Mail → Setup), the same on every computer; the redirect URIs
// are this extension's (https://<extension id>.chromiumapp.org/google and …/microsoft): the manifest's
// fixed key gives every computer the same extension id. Tokens stay in this browser.
import * as st from "./store.js";

const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send", "openid", "email"];
const MS_SCOPES = ["offline_access", "openid", "email", "profile", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send"];
const MS = "https://login.microsoftonline.com/common/oauth2/v2.0";

export const PROVIDERS = { gmail: "Gmail", outlook: "Outlook" };

/** The redirect URIs to register: { google, microsoft }. */
export const redirects = () => ({ google: chrome.identity.getRedirectURL("google"), microsoft: chrome.identity.getRedirectURL("microsoft") });

/** A sign-in problem. code: "signin" (sign in again: Connect), "setup" (no client id), "cancelled", "wrong_account", "error". */
export class AuthError extends Error {
  constructor(message, code = "signin") {
    super(message);
    this.code = code;
  }
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== "")).toString();

/** The sign-in window (interactive) or a hidden one (not). Resolves with the URL it ended on. */
async function webAuth(url, interactive) {
  try {
    return await chrome.identity.launchWebAuthFlow(
      interactive ? { url, interactive: true } : { url, interactive: false, abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 15_000 }
    );
  } catch (e) {
    if (interactive) throw new AuthError(`Sign-in was not finished (${e.message || e}).`, "cancelled");
    throw new AuthError("Signed out: click Reconnect.", "signin");
  }
}

/** The answer's parameters: in the fragment (token flow) or the query (code flow). */
function answer(url) {
  const u = new URL(url);
  return new URLSearchParams(u.hash.length > 1 ? u.hash.slice(1) : u.search);
}

async function oauthIds() {
  return st.get("oauth", { google: "", microsoft: "" });
}

// ---------------------------------------------------------------- Google

async function googleToken(address, interactive) {
  const { google: clientId } = await oauthIds();
  if (!clientId) throw new AuthError("Gmail sign-in is not set up: set the Google OAuth client ID in Job Finder → Mail → Setup.", "setup");
  const state = random(16);
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${qs({
    client_id: clientId,
    redirect_uri: redirects().google,
    response_type: "token",
    scope: GOOGLE_SCOPES.join(" "),
    login_hint: address,
    include_granted_scopes: "true",
    state,
    prompt: interactive ? "consent select_account" : "none",
  })}`;
  const a = answer(await webAuth(url, interactive));
  const err = a.get("error");
  if (err) {
    if (/interaction_required|login_required|consent_required|account_selection_required/.test(err)) throw new AuthError("Signed out of Google in this Chrome: click Reconnect.", "signin");
    if (err === "access_denied") throw new AuthError("You did not allow Mail Box (or the address is not a test user of the Google app: add it in Google Cloud → Audience → Test users).", "cancelled");
    throw new AuthError(`Google sign-in failed: ${a.get("error_description") || err}${err === "redirect_uri_mismatch" ? ` — add ${redirects().google} to the client's Authorized redirect URIs` : ""}.`, "error");
  }
  if (a.get("state") !== state) throw new AuthError("Google sign-in answered for another request: try again.", "error");
  const granted = String(a.get("scope") || "");
  if (!granted.includes("gmail.readonly") || !granted.includes("gmail.send")) {
    throw new AuthError("Allow both “Read your email” and “Send email on your behalf” (tick both boxes on Google's page).", "cancelled");
  }
  return { access: a.get("access_token"), expires: Date.now() + (Number(a.get("expires_in")) || 3600) * 1000 - 60_000 };
}

// ---------------------------------------------------------------- Microsoft

async function msTokenCall(clientId, form) {
  let res;
  try {
    res = await fetch(`${MS}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, scope: MS_SCOPES.join(" "), ...form }),
    });
  } catch (e) {
    throw new AuthError(`Cannot reach Microsoft sign-in (${e.message}).`, "error");
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(j.error_description || j.error || `HTTP ${res.status}`).split(/\r?\n/)[0];
    throw new AuthError(`Microsoft sign-in: ${msg}`, j.error === "invalid_grant" || j.error === "interaction_required" ? "signin" : "error");
  }
  return { access: j.access_token, refresh: j.refresh_token || "", expires: Date.now() + (Number(j.expires_in) || 3600) * 1000 - 60_000 };
}

async function msAuthorize(address, interactive) {
  const { microsoft: clientId } = await oauthIds();
  if (!clientId) throw new AuthError("Outlook sign-in is not set up: set the Microsoft application (client) ID in Job Finder → Mail → Setup.", "setup");
  const verifier = random(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const state = random(16);
  const redirect = redirects().microsoft;
  const url = `${MS}/authorize?${qs({
    client_id: clientId,
    response_type: "code",
    response_mode: "query",
    redirect_uri: redirect,
    scope: MS_SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    login_hint: address,
    prompt: interactive ? "select_account" : "none",
  })}`;
  const a = answer(await webAuth(url, interactive));
  const err = a.get("error");
  if (err) {
    const desc = String(a.get("error_description") || err).split(/\r?\n/)[0];
    if (/interaction_required|login_required|consent_required/.test(err)) throw new AuthError("Signed out of Microsoft in this Chrome: click Reconnect.", "signin");
    if (err === "access_denied") throw new AuthError("You did not allow Mail Box.", "cancelled");
    throw new AuthError(`Microsoft sign-in failed: ${desc}`, "error");
  }
  if (a.get("state") !== state) throw new AuthError("Microsoft sign-in answered for another request: try again.", "error");
  return msTokenCall(clientId, { grant_type: "authorization_code", code: a.get("code"), redirect_uri: redirect, code_verifier: verifier });
}

// ---------------------------------------------------------------- tokens

const memory = new Map(); // address -> token (also in storage)

async function saveToken(address, t) {
  memory.set(address, t);
  await st.update("tokens", (all) => ({ ...all, [address]: t }));
}

/** Who the token belongs to: the account's address (lower case). */
async function whoIs(provider, access) {
  if (provider === "gmail") {
    const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${access}` } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new AuthError(`Gmail: ${j.error?.message || `HTTP ${r.status}`}${r.status === 403 ? " (is the Gmail API enabled in the Google Cloud project?)" : ""}`, "error");
    return [String(j.emailAddress || "").toLowerCase()];
  }
  // The default properties only: personal accounts don't have every directory property.
  const r = await fetch("https://graph.microsoft.com/v1.0/me", { headers: { Authorization: `Bearer ${access}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new AuthError(`Outlook: ${j.error?.message || `HTTP ${r.status}`}`, "error");
  return [j.mail, j.userPrincipalName].filter(Boolean).map((x) => String(x).toLowerCase());
}

/**
 * Sign in to `address` in a sign-in window (the click on Connect). Checks that the account signed in
 * is that address. Returns { address, provider }.
 */
export async function connect(address, provider) {
  address = String(address || "").trim().toLowerCase();
  if (!PROVIDERS[provider]) throw new AuthError("Gmail or Outlook?", "error");
  const t = provider === "gmail" ? await googleToken(address, true) : await msAuthorize(address, true);
  const who = await whoIs(provider, t.access);
  if (!who.includes(address)) {
    throw new AuthError(`You signed in as ${who[0] || "another account"}, not ${address}. Click Connect again and pick ${address}.`, "wrong_account");
  }
  await saveToken(address, t);
  return { address, provider };
}

/** Forget the account's tokens on this computer. */
export async function disconnect(address) {
  memory.delete(address);
  await st.update("tokens", (all) => {
    delete all[address];
    return all;
  });
}

/** A valid access token for `address` (renewed without a window when it can). Throws AuthError. */
export async function accessToken(address, provider, { renew = false } = {}) {
  let t = memory.get(address) || (await st.get("tokens", {}))[address];
  if (t && !renew && t.access && t.expires > Date.now()) return t.access;
  if (provider === "outlook" && t?.refresh) {
    const { microsoft: clientId } = await oauthIds();
    try {
      const n = await msTokenCall(clientId, { grant_type: "refresh_token", refresh_token: t.refresh });
      await saveToken(address, { ...n, refresh: n.refresh || t.refresh });
      return n.access;
    } catch (e) {
      if (e.code === "error") throw e; // a network problem: keep the refresh token for next time
    }
  }
  const n = provider === "gmail" ? await googleToken(address, false) : await msAuthorize(address, false);
  await saveToken(address, n);
  return n.access;
}
