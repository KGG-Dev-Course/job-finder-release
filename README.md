# Job Finder

[![Latest release](https://img.shields.io/github/v/release/KGG-Dev-Course/job-finder-release?label=release)](https://github.com/KGG-Dev-Course/job-finder-release/releases/latest)

Job Finder finds jobs, applies to them and keeps track of every application. It comes in two parts:

- **The Job Finder app** for Windows or Mac. It holds your resumes, applications, emails and
  settings, and writes tailored resumes and form answers with AI (your own OpenAI key).
- **Three Chrome extensions** that work in the browser for the app:

| Extension | What it does |
|---|---|
| **Site Bidder** | Applies on job sites (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, LinkedIn, Dice, ADP and more): reads the job, fills the form, attaches the resume and saves the application in Job Finder. |
| **Job Link Scraper** | Goes through job lists (Jobright, Toptal), reads each job post and sends it to Job Finder, which scores it and keeps the good ones. |
| **Mail Box** | Reads and sends email for each resume's Gmail or Outlook account: verification codes, application emails, and replies linked to their applications. |

![Job Finder's Overview page: bid count, response rate, interviews, offers and the bid pipeline (demo data)](docs/overview.png)

## Download

<!-- release:downloads -->
**Latest release: [v2.0.3-ext.1](https://github.com/KGG-Dev-Course/job-finder-release/releases/tag/v2.0.3-ext.1)** — 2026-12-18

| Download | For | Version |
|---|---|---|
| [Job-Finder-Setup-2.0.3.exe](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Job-Finder-Setup-2.0.3.exe) | Windows 10 / 11 — installer (recommended) | 2.0.3 |
| [Job-Finder-2.0.3-portable.exe](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Job-Finder-2.0.3-portable.exe) | Windows 10 / 11 — portable, no install | 2.0.3 |
| [Job-Finder-2.0.3-mac-arm64.dmg](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Job-Finder-2.0.3-mac-arm64.dmg) | Mac with Apple chip (M1, M2, M3, M4…) | 2.0.3 |
| [Job-Finder-2.0.3-mac-x64.dmg](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Job-Finder-2.0.3-mac-x64.dmg) | Mac with Intel chip | 2.0.3 |
| [Mouse-Server-Setup-1.0.0.exe](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Mouse-Server-Setup-1.0.0.exe) | Windows — optional, real mouse clicks for Site Bidder | 1.0.0 |
| [Site-Bidder-1.26.2.zip](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Site-Bidder-1.26.2.zip) | Chrome extension — Site Bidder | 1.26.2 |
| [Job-Link-Scraper-2.8.2.zip](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Job-Link-Scraper-2.8.2.zip) | Chrome extension — Job Link Scraper | 2.8.2 |
| [Mail-Box-1.1.0.zip](https://github.com/KGG-Dev-Course/job-finder-release/releases/download/v2.0.3-ext.1/Mail-Box-1.1.0.zip) | Chrome extension — Mail Box | 1.1.0 |
<!-- /release:downloads -->

Older versions are on the [Releases](../../releases) page.

## 1. Install the app

### Windows

1. Download **Job-Finder-Setup-…exe** and run it.
2. If Windows shows *"Windows protected your PC"* (the app isn't signed), click **More info** →
   **Run anyway**.
3. Choose where to install it and finish. Job Finder starts, with an icon in the system tray.

Can't install programs on this PC? Use **Job-Finder-…-portable.exe** instead: it runs from
wherever you save it.

### Mac

1. Check your Mac's chip: Apple menu  → **About This Mac**.
   *Chip: Apple M…* → download **…-mac-arm64.dmg**. *Processor: Intel* → download **…-mac-x64.dmg**.
2. Open the `.dmg` and drag **Job Finder** into **Applications**.
3. The first time, macOS blocks the app because it isn't from an identified developer. Open
   **System Settings → Privacy & Security**, scroll down and click **Open Anyway** (or Control-click
   the app in Applications → **Open** → **Open**).
   If macOS says the app *"is damaged"*, run this in Terminal, then open it again:
   ```
   xattr -cr "/Applications/Job Finder.app"
   ```

The app comes with its own database, so there is nothing else to install. Closing the window keeps
Job Finder running in the tray / menu bar, because the extensions need it. To stop it, use **Quit**
in the tray menu.

## 2. Install the Chrome extensions

1. Download the three extension `.zip` files and unzip each one into a folder you will keep, for
   example `Documents\Job Finder extensions`. Chrome runs each extension from its folder, so don't
   delete or move the folders afterwards.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `site-bidder` folder. Do the same for
   `job-link-scraper` and `mail-box`.
4. Click the puzzle-piece icon in Chrome's toolbar and pin all three. Clicking an extension's icon
   opens its side panel.

Chrome 116 or newer is needed.

> Using Git? Clone this repository instead and load the folders in [`extensions/`](extensions);
> `git pull` then gets every update.

## 3. First setup

1. Open each extension's side panel once, so the extensions register with the app. On the same
   computer they find Job Finder by themselves at `http://127.0.0.1:8787`.
2. In Job Finder, open **Resumes** and add your resume.
3. Open **Settings** and enter your OpenAI API key. It is used to tailor resumes and answer
   application questions.
4. Open **Devices** and choose a resume for each extension on this computer.
5. To apply on Workday: in **Settings → Job site accounts**, click **Generate** (or type your own
   password) and **Save**. Site Bidder creates a Workday account for each company with your resume's
   email and this password.

## Using several computers

Run Job Finder on **one** computer. Install only the extensions on the others.

1. On the Job Finder computer: **Settings → Network access** → turn it on. Note the app address
   (e.g. `http://192.168.1.20:8787`) and the **access key**.
2. On each other computer, in each extension's side panel: open **App connection**, enter the
   address, the access key and a name for this computer, then click **Connect**.
3. In Job Finder, open **Devices** and choose a resume for each extension on that computer.

For a computer in another place (or behind a VPN): in Job Finder, under **Settings → Network
access → Internet tunnel**, click **Start**. Then use the `https://….trycloudflare.com` address it
shows instead of the local one. The tunnel address changes every time the tunnel starts.

## Mouse server (optional, Windows)

Mouse server lets Site Bidder click with the real mouse. Install it on the computer where Chrome
runs Site Bidder:

1. Run **Mouse-Server-Setup-…exe** (no admin rights needed). It starts right away, and from then
   on with Windows. Its tray icon is blue when Site Bidder is connected.
2. In Site Bidder: **Settings** → turn on **Connect to the Mouse server**.

## Updating

- **Back up first**: in Job Finder, use **Settings → Backup / restore** to save a `.jfbackup` file.
- **App**: download the new installer and run it. Your data is kept.
- **Extensions**: delete the old files inside each extension's folder and unzip the new version
  into the **same folder**. Then click ↻ **Reload** on each extension in `chrome://extensions`.
  If you keep the same folder, Chrome keeps the extension's settings.

## Troubleshooting

| Problem | What to do |
|---|---|
| An extension says it can't reach Job Finder | Check that Job Finder is running (tray icon). On another computer: check that Network access is on, and that the address and access key in **App connection** are correct. Firewalls must allow port 8787. |
| An extension says this device has no resume | In Job Finder, open **Devices** and choose a resume for that extension on that computer. |
| Mac: "Job Finder can't be opened" | See step 3 under [Mac](#mac). |
| Windows: "Windows protected your PC" | Click **More info** → **Run anyway**. |

## Privacy

Your data stays on the computer that runs Job Finder, in its own database. The extensions store
only the app's address, the access key and a device name. When you use the AI features, job
descriptions, your resume and form questions are sent to OpenAI with your key. A `.jfbackup` file
contains every setting, including your OpenAI key, so store it somewhere safe.

## License

[MIT](LICENSE) © 2026 KGG-Dev-Course.

The Job Finder installers include third-party software under its own license:
[MySQL](https://www.mysql.com/) (GPL 2.0) and [cloudflared](https://github.com/cloudflare/cloudflared)
(Apache 2.0). Their license files are installed with the app.
