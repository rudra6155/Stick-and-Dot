/** Time-zone helpers for market close times (no external dependency). */

const pad = (n: number) => String(n).padStart(2, '0');

/** Minutes the zone is ahead of UTC at instant `d`. */
function tzOffsetMinutes(d: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - d.getTime()) / 60000);
}

/** The UTC instant of a wall-clock time in a zone, e.g. 16:00 in New York. */
export function zonedTime(ymd: string, hh: number, mm: number, tz: string): Date {
  const guess = new Date(`${ymd}T${pad(hh)}:${pad(mm)}:00Z`);
  const first = new Date(guess.getTime() - tzOffsetMinutes(guess, tz) * 60000);
  // Second pass corrects the rare case where the guess sits across a DST change.
  return new Date(guess.getTime() - tzOffsetMinutes(first, tz) * 60000);
}

/** Calendar date (YYYY-MM-DD) of an instant in a zone. */
export function ymdIn(d: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday, for a calendar date. */
export function weekday(ymd: string): number {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay();
}

/** The date itself if it is Monday-Friday, otherwise the Friday before. */
export function weekdayOnOrBefore(ymd: string): string {
  const w = weekday(ymd);
  if (w === 6) return addDays(ymd, -1);
  if (w === 0) return addDays(ymd, -2);
  return ymd;
}

/** Last weekday of the month that `ymd` falls in. */
export function lastWeekdayOfMonth(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return weekdayOnOrBefore(last);
}

/** Last weekday of the calendar quarter that `ymd` falls in. */
export function lastWeekdayOfQuarter(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number);
  const qEndMonth = Math.ceil(m / 3) * 3;
  const last = new Date(Date.UTC(y, qEndMonth, 0)).toISOString().slice(0, 10);
  return weekdayOnOrBefore(last);
}

export function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86400000);
}

/** "Dec 31, 2026" style label for a calendar date, independent of the server zone. */
export function formatYmd(ymd: string): string {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
