/** Vietnamese wording shared by the Telegram companion and spoken answers. */
import { localDay, localParts } from "./time";

export const WEEKDAYS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

export const pad = (n: number) => String(n).padStart(2, "0");
export const money = (value: number) => `${value.toLocaleString("vi-VN")}đ`;

export function when(iso: string, allDay: boolean, now: Date): string {
  const p = localParts(iso);
  const days = localDay(iso) - localDay(now);
  const day = days === 0 ? "hôm nay" : days === 1 ? "mai" : `${WEEKDAYS[p.weekday]} ${pad(p.date)}/${pad(p.month)}`;
  return allDay ? day : `${pad(p.hour)}:${pad(p.minute)} ${day}`;
}
