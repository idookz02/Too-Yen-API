/**
 * App-local calendar day (ADR-016 decision 1).
 *
 * The daily-roll quota resets at midnight **Asia/Bangkok**, not UTC — a UTC
 * midnight lands at 07:00 local, which reads as a bug to a Thai user. Bangkok
 * is a fixed +07:00 offset with no DST, so the arithmetic here needs no tz
 * database beyond `Intl` for the date part.
 *
 * `daily_roll.roll_date` is a `date` column in `mode: "string"` — a date-only
 * value must never round-trip through a JS `Date` (a UTC instant), or the
 * ambiguity this module exists to remove comes straight back.
 */
export const APP_TIMEZONE = "Asia/Bangkok";

/** Fixed offset of APP_TIMEZONE, as the suffix a Date constructor accepts. */
const APP_UTC_OFFSET = "+07:00";

/** en-CA formats as YYYY-MM-DD, which is what a postgres `date` wants. */
const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today's calendar date in APP_TIMEZONE, as `YYYY-MM-DD`. */
export function appToday(now: Date = new Date()): string {
  return dateFormatter.format(now);
}

/** The instant the quota refills: the next APP_TIMEZONE midnight after `now`. */
export function nextResetAt(now: Date = new Date()): Date {
  const [y, m, d] = appToday(now).split("-").map(Number);
  // Date.UTC normalises month/day overflow, so "the 32nd" becomes the 1st.
  const tomorrow = new Date(Date.UTC(y!, m! - 1, d! + 1));
  const yyyy = tomorrow.getUTCFullYear();
  const mm = String(tomorrow.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(tomorrow.getUTCDate()).padStart(2, "0");
  return new Date(`${yyyy}-${mm}-${dd}T00:00:00${APP_UTC_OFFSET}`);
}
