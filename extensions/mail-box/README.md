# Mail Box — Chrome extension

Reads and sends the email of your resumes' accounts for **Job Finder** ([`../desktop-app`](../desktop-app)).
Each resume in Job Finder has one email account (Gmail or Outlook + its address, on the Resumes page);
Mail Box signs in to those accounts and works for the other two extensions through Job Finder:

- **Verification codes.** Some sites email a code (or a "verify your email" link) when you apply, e.g.
  Greenhouse's 8-character *security code* after Submit. In Site Bidder's Apply step, **Get code from
  email** waits for that email in the account of the device's resume. Mail Box reads the account every
  few seconds while Site Bidder waits, Job Finder finds the code, and Site Bidder fills it into the
  page's code box (one box, or a row of one-character boxes). Scrape questions starts the wait by itself
  when the step has a code field.
- **Sending.** Site Bidder's Email step writes the email to the hiring team. **Send with Mail Box** puts
  it in Job Finder's outbox. The Mail Box that has the sender's account connected sends it from that
  account, with the resume attached, and Site Bidder shows when it is sent.
- **Sending from a discussion.** **Send email** on a bid's Discussion in Job Finder (Add a message, or
  Write a reply with AI) puts the email in the outbox as a *reply* to the last email received about the
  bid: Gmail sends it in that email's thread (`threadId`, `In-Reply-To`, `References`), Outlook as a
  reply draft of it (`createReply`); the subject is "Re:" its subject and the email is quoted below.
  If that email is gone from the mailbox, it goes as a new email. Once sent, it joins the discussion.
- **Replies.** Every email Mail Box reads is kept in Job Finder (**Mail** page) with the codes and links
  found in it. A reply in the thread of an email sent for a bid, or one from the bid's recipient, is
  linked to the bid; so is one that names the company of a bid (in its subject, its sender or its
  domain; the job title decides when you bid on several jobs there; job alerts never count).
  **Add to discussion** puts it in the bid's Discussion. What the email says sets the bid's status
  ([`mailstatus.js`](../desktop-app/src/core/mailstatus.js)):
  - a **rejection** ("we have decided not to move forward", "the position has been filled") marks
    the bid **Rejected** (from Applied, Replied or Interview);
  - an **interview invitation** (send your availability, book a call, a written / technical interview,
    an assessment to take) goes into the bid's Discussion and marks it **Interview** (from Applied or
    Replied).

  A sentence with a condition ("*if* you are not selected…", "we *will* reach out to schedule…") never
  counts, and a thank-you-for-applying email is never an invitation. **Check replies** on the Mail page
  does the same for the emails kept before (it shows what it will change first).

```
 Site Bidder ──"send this" / "wait for a code"──▶ Job Finder ──work (long poll)──▶ Mail Box ──▶ Gmail / Outlook
 Site Bidder ◀──────"sent" / the code──────────── Job Finder ◀──new emails, "sent"── Mail Box
```

Site Bidder and Mail Box never talk to each other directly, so they can be on different computers.
Connect an account in Mail Box on one computer (e.g. the one that is always on), and every device's
Site Bidder can send from it and get its codes.

### One account, one Mail Box

Each email account is used by exactly one Mail Box: the first computer that connected it.

- On another computer, **Connect** shows an alert ("already connected in Mail Box on PC-A") and
  doesn't open the sign-in window. The panel shows *Connected on PC-A* for that account.
- An account connected on two computers (before this rule) is only read and sent by the first one.
  The other says *not used here* (Job Finder → Mail shows it as **Not used**) until you disconnect it
  there.
- A computer that is gone: **Release** next to it in Job Finder → Mail → Accounts, then connect the
  account on another computer.

### Sending limits (set in Job Finder)

So no account looks like a spammer, Job Finder hands out the emails of an account within its limits:
**30 emails a day** and **at least 3 minutes apart** by default, one at a time. Change the defaults with
**Sending limits…** on Job Finder → Mail, or give one account its own (**Limits…** next to it; e.g.
fewer for a new account). Emails over the limit stay in the outbox and go by themselves when they
may (the next day for the daily limit). The Outbox says why each one waits and when it goes, and
Site Bidder says so before and after you send. *Send test* in Mail Box doesn't count.

## Install

1. Start Job Finder (`cd desktop-app && npm start`).
2. `chrome://extensions` → **Developer mode** → **Load unpacked** → this `mail-extension` folder.
   The manifest has a fixed `key`, so the extension ID is `jmpnjhghokfoajggmaedjaidbopemagi` on every
   computer (the OAuth redirect URIs below stay the same everywhere).
3. Pin **Mail Box**; its icon opens the side panel. For Job Finder on another computer, fill in **App
   connection** (address, access key, device name) as in Site Bidder.

## Set up sign-in (once)

Mail Box uses the Gmail API and Microsoft Graph. Each needs an app ID (an OAuth client), free to
make. Set it in **Job Finder → Mail → Setup**, which has the step-by-step guide; every Mail Box gets it
from there. You only need the one for the accounts you use.

| | Google (Gmail) | Microsoft (Outlook.com, Hotmail, Live, Microsoft 365) |
|---|---|---|
| Where | console.cloud.google.com: enable the **Gmail API**; OAuth consent screen (External, testing is fine, add your Gmail addresses as **test users**); Credentials → OAuth client ID, type **Web application** | entra.microsoft.com → App registrations → New: *any organizational directory and personal Microsoft accounts*; platform **Single-page application** |
| Redirect URI | `https://jmpnjhghokfoajggmaedjaidbopemagi.chromiumapp.org/google` | `https://jmpnjhghokfoajggmaedjaidbopemagi.chromiumapp.org/microsoft` |
| Scopes | `gmail.readonly`, `gmail.send` | delegated `Mail.ReadWrite`, `Mail.Send`, `User.Read`, `offline_access` |

Then click **Connect** next to each account in the panel and sign in with that account. If you sign in
with a different account, Mail Box refuses it.

- Gmail tokens last an hour and are renewed without a window while Chrome is still signed in to that
  Google account. An account that can't be renewed says **Signed out — Reconnect**.
- Outlook uses a refresh token (renewed by itself for a day at a time), then works the same way.
- Tokens stay in this browser (`chrome.storage.local`). Job Finder only gets the emails' text.

## The panel

- **Accounts**: your resumes' accounts (from Job Finder) and whether each is connected on this computer:
  **Connect**, **Reconnect**, **Send test** (an email to itself), **Read again…**, **Disconnect**.
- **Read again…**: every email of the account is read again from a day you choose (at most a year back),
  e.g. emails an older Mail Box skipped after a time offline. Job Finder adds only the ones it doesn't have,
  and those go through the reply rules (rejection, interview). Also on Job Finder → Mail → Accounts: the
  Mail Box that has the account does it at its next check-in (the row says it waits until then).
- **Latest emails**: the newest emails read, with their codes (click to copy) and verify links.
- **Activity**: emails sent, codes found, sign-in problems.
- **Settings**: how often every account is read (30 s – 5 min; a watched account is read every 4 s
  while a code is awaited), how far back a new connection reads (6 h – 1 week), notifications, Pause.

## How it works

- The background worker ([`lib/engine.js`](lib/engine.js)) checks in with Job Finder again and again
  (`POST /api/mail/sync`). It reports the accounts signed in here and gets back the emails to send and
  the accounts to watch. With nothing to do, Job Finder holds the request for up to 20 s (a long poll),
  so a queued email or a code request is picked up within a second. An alarm every 30 s restarts the
  loop after Chrome stopped the worker or Job Finder was closed.
- **Reading**: Gmail: Inbox (with its tabs) and Spam, not Sent / Drafts / Trash. Outlook: every folder
  (Junk too) except mail you sent. New emails go to Job Finder (`POST /api/mail/messages`) in small
  batches, **oldest first**, from the newest email read before (30 min before it, to catch late ones).
  An account's position only moves forward once Job Finder has the emails, batch by batch, so nothing
  is lost while the network, the computer or Job Finder is away: when it is back, every email of the
  gap is read, however long it was (20 at a time, one part after another until it is caught up). Only
  a new connection starts at *how far back a new connection reads* (Settings).
- **Sending**: an email Job Finder hands out is sent from its account and reported back
  (`POST /api/mail/outbox/result`). Sent emails are remembered here, so if the report gets lost and Job
  Finder hands the email out again, it is reported instead of being sent twice. A temporary failure is
  tried again after 30 s (3 tries at most); a failed email can be sent again from Job Finder → Mail →
  Outbox.
- Code detection is in Job Finder ([`../desktop-app/src/core/mailcodes.js`](../desktop-app/src/core/mailcodes.js)):
  a 4–10 character code next to "code", "verification", "security code"… (or on its own line under
  such a line, or in the subject), never promo codes, years, phone numbers or ids. A code request takes
  the newest verification email that is about the job (the site's domain or the company's name), or
  one that came in after the request.

## Files

```
manifest.json    MV3 (side panel, identity, alarms, notifications; Gmail / Graph / Job Finder hosts), fixed key
background.js    starts the engine; the panel's requests (connect, disconnect, test, check now)
lib/engine.js    the loop: check in, read accounts, send the outbox
lib/auth.js      OAuth sign-in: Google (token flow), Microsoft (code + PKCE, refresh token)
lib/gmail.js     Gmail API: new emails with their bodies, send
lib/outlook.js   Microsoft Graph: new emails, send (draft + send, immutable ids)
lib/mime.js      the raw email Gmail sends (UTF-8, attachment), base64url
lib/store.js     what is kept in chrome.storage.local
lib/api.js       client for Job Finder (extension key "mail")
sidepanel.*      the panel
styles.css, theme.js   shared look (copies of Site Bidder's: scripts/sync-shared.mjs)
```
