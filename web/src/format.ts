import { formatKes } from '../../shared/money';

/** "KES 1,250". */
export const kes = (n: number): string => `KES ${formatKes(n)}`;

const stamp = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const stampYear = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const clock = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dayLong = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** "28 Nov, 12:05" in Nairobi time. */
export const when = (iso: string): string => stamp.format(new Date(iso));
/** "28 Nov 2026, 12:05" in Nairobi time, for anything a person might keep. */
export const whenYear = (iso: string): string => `${stampYear.format(new Date(iso))} (Nairobi time)`;
/** "12:05" in Nairobi time. */
export const clockOf = (iso: string): string => clock.format(new Date(iso));
/** "Sat, 28 Nov 2026" for a YYYY-MM-DD day. */
export const dayLabel = (day: string): string => dayLong.format(new Date(`${day}T00:00:00Z`));

/** "1:30" from seconds. */
export function mmss(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
