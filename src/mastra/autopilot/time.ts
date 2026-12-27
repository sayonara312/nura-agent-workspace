/** Vietnam has no DST, so wall-clock time is a fixed UTC+7 shift. */
export const AUTOPILOT_TIME_ZONE = "Asia/Ho_Chi_Minh";
const OFFSET_MS = 7 * 3_600_000;
export const DAY_MS = 86_400_000;

/** Whole days since the epoch on the Vietnamese calendar. */
export function localDay(at: Date | string): number {
  return Math.floor((new Date(at).getTime() + OFFSET_MS) / DAY_MS);
}

export function fromLocal(day: number, hour: number, minute = 0): Date {
  return new Date(day * DAY_MS + (hour * 60 + minute) * 60_000 - OFFSET_MS);
}

/** Wall-clock parts; `weekday` follows cron (0 = Sunday). */
export function localParts(at: Date | string) {
  const wall = new Date(new Date(at).getTime() + OFFSET_MS);
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    date: wall.getUTCDate(),
    weekday: wall.getUTCDay(),
    hour: wall.getUTCHours(),
    minute: wall.getUTCMinutes(),
  };
}

/** Local day number for a calendar date, or null when the date does not exist. */
export function dayFromDate(year: number, month: number, date: number): number | null {
  const utc = new Date(Date.UTC(year, month - 1, date));
  if (utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date) return null;
  return utc.getTime() / DAY_MS;
}
