// The schedule Job Finder sets for Site Bidder's Auto-bid on this device (Job Finder → Devices →
// Site Bidder → Schedule), kept in storage "bidSchedule" (lib/scheduler.js), and the time math of
// its windows. Times are in the schedule's timezone (tz). Same time math as link-scraper/lib/schedule.js.
//
// {
//   enabled,                    false: nothing is started by the schedule
//   hide: "minimize" | "none"   what is done with the side panel's window when a window is over
//   focus,                      the side panel's window brought back when it is minimized
//   resume,                     Auto-bid started again (3 times at most) after Job Finder was lost
//   rev,                        when it was saved in Job Finder (shown there: "on the device yet")
//   tz,                         the timezone its times are in (Job Finder's, where it was saved); "": this computer's clock
//   slots: [{ id, days: [0-6, 0 = Sunday], start: "HH:MM", end: "HH:MM",
//             works: [{ site, max }] }]   Auto-bid runs, in order, within the window:
//             site: the project links' job site ("" = all), max: null (all) | 1-500 links (the
//             minimum match is Job Finder's Job match conditions)
// }
// A window whose end is not after its start ends the next day (22:00–02:00).

export const HIDE = ["minimize", "none"];
export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** A window with less than this left is not started (nothing useful could be done). */
export const MIN_LEFT_MS = 2 * 60_000;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const int = (v, lo, hi) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
};

/** The schedule as it is used (anything malformed left out). Never throws. */
export function normalize(s) {
  const src = s && typeof s === "object" ? s : {};
  const slots = (Array.isArray(src.slots) ? src.slots : [])
    .map((x) => ({
      id: String(x?.id || ""),
      days: [...new Set((Array.isArray(x?.days) ? x.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
      start: String(x?.start || ""),
      end: String(x?.end || ""),
      works: (Array.isArray(x?.works) ? x.works : [])
        .filter((w) => w && typeof w === "object")
        .map((w) => ({
          site: String(w.site ?? "").slice(0, 80),
          max: w.max == null || w.max === "" ? null : int(w.max, 1, 500),
        })),
    }))
    .filter((x) => x.id && x.days.length && TIME.test(x.start) && TIME.test(x.end) && x.start !== x.end && x.works.length);
  return {
    enabled: !!src.enabled && slots.length > 0,
    hide: HIDE.includes(src.hide) ? src.hide : "minimize",
    focus: src.focus !== false,
    resume: src.resume !== false,
    rev: Number(src.rev) || 0,
    tz: validZone(src.tz),
    slots,
  };
}

const minutes = (hhmm) => {
  const [, h, m] = TIME.exec(hhmm);
  return Number(h) * 60 + Number(m);
};

/** `tz` when this browser knows that timezone, else "" (this computer's clock). */
export function validZone(tz) {
  if (!tz || typeof tz !== "string") return "";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "";
  }
}

const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formats = new Map();
function format(tz) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", weekday: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    formats.set(tz, f);
  }
  return f;
}

/** The date and time of `t` in `tz` ("" = this computer's clock): { y, mo (0-11), d, h, mi, wd (0 = Sunday) }. */
function cal(t, tz) {
  if (!tz) {
    const x = new Date(t);
    return { y: x.getFullYear(), mo: x.getMonth(), d: x.getDate(), h: x.getHours(), mi: x.getMinutes(), wd: x.getDay() };
  }
  const p = Object.fromEntries(format(tz).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month) - 1, d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), wd: WEEKDAY[p.weekday] };
}

/** The moment it is `mins` past midnight of y-mo-d in `tz` (a day past the month's end is the next month's). */
function at(y, mo, d, mins, tz) {
  if (!tz) return new Date(y, mo, d, Math.floor(mins / 60), mins % 60).getTime();
  const want = Date.UTC(y, mo, d, 0, mins);
  // How far ahead of UTC that timezone is at `t`.
  const ahead = (t) => {
    const c = cal(t, tz);
    return Date.UTC(c.y, c.mo, c.d, c.h, c.mi) - Math.floor(t / 60_000) * 60_000;
  };
  const guess = want - ahead(want);
  return want - ahead(guess); // right also across a daylight saving change
}

/** Midnight (in `tz`) of the day `offset` days from the day of `t`. */
const dayAt = (t, offset = 0, tz = "") => {
  const c = cal(t, tz);
  return at(c.y, c.mo, c.d + offset, 0, tz);
};

const dayKey = (day, tz = "") => {
  const c = cal(day, tz);
  return `${c.y}-${String(c.mo + 1).padStart(2, "0")}-${String(c.d).padStart(2, "0")}`;
};

/**
 * The window of a slot that starts on `day` (midnight in `tz`): { key, slotId, day, startAt, endAt },
 * or null when the slot doesn't run that weekday. `tz`: the schedule's timezone ("" = this computer's clock).
 */
export function windowOf(slot, day, tz = "") {
  const c = cal(day, tz);
  if (!slot.days.includes(c.wd)) return null;
  const s = minutes(slot.start);
  const e = minutes(slot.end);
  return { key: `${slot.id}@${dayKey(day, tz)}`, slotId: slot.id, day, startAt: at(c.y, c.mo, c.d, s, tz), endAt: at(c.y, c.mo, c.d + (e > s ? 0 : 1), e, tz) };
}

/** The window to run now (the earliest started one not done yet, with time left), or null. */
export function activeWindow(sched, now, done = {}) {
  if (!sched.enabled) return null;
  let best = null;
  for (const slot of sched.slots) {
    // Yesterday's: a window over midnight.
    for (const offset of [-1, 0]) {
      const w = windowOf(slot, dayAt(now, offset, sched.tz), sched.tz);
      if (!w || done[w.key] || w.startAt > now || w.endAt - now < MIN_LEFT_MS) continue;
      if (!best || w.startAt < best.startAt) best = w;
    }
  }
  return best;
}

/** The next window that starts after `now` (within a week), or null. */
export function nextWindow(sched, now) {
  if (!sched.enabled) return null;
  let best = null;
  for (const slot of sched.slots) {
    for (let offset = 0; offset <= 7; offset++) {
      const w = windowOf(slot, dayAt(now, offset, sched.tz), sched.tz);
      if (!w || w.startAt <= now) continue;
      if (!best || w.startAt < best.startAt) best = w;
      break;
    }
  }
  return best;
}

/** "Every day", "Mon–Fri", "Weekends", "Mon, Wed, Fri". */
export function daysText(days) {
  const key = days.join("");
  if (key === "0123456") return "Every day";
  if (key === "12345") return "Mon–Fri";
  if (key === "06") return "Weekends";
  return days.map((d) => DAY_NAMES[d]).join(", ");
}

/** "14:05" in `tz` ("" = this computer's clock). */
export const clock = (t, tz = "") =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false, ...(tz ? { timeZone: tz } : {}) });

/** "Tue 09:00" (today: "09:00"), in `tz`. */
export function when(t, now = Date.now(), tz = "") {
  const sameDay = dayAt(t, 0, tz) === dayAt(now, 0, tz);
  return sameDay ? clock(t, tz) : `${DAY_NAMES[cal(t, tz).wd]} ${clock(t, tz)}`;
}

/** " (Asia/Shanghai time)" for a schedule set in a timezone, "" for one on this computer's clock. */
export const zoneText = (tz) => (tz ? ` (${tz} time)` : "");
