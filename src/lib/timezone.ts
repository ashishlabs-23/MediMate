/**
 * timezone — Centralized pure-JS IANA timezone helpers for consistent
 * patient-local date, weekday, timestamp, and display formatting.
 */

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

function resolveSafeTimezone(timeZone?: string): string {
  const candidate = timeZone && timeZone.trim() ? timeZone.trim() : DEFAULT_TIMEZONE;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export function datePartsInTimezone(
  date: Date,
  timeZone = DEFAULT_TIMEZONE
): { year: number; month: number; day: number } {
  const tz = resolveSafeTimezone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return {
    year: Number(parts.find((part) => part.type === 'year')?.value),
    month: Number(parts.find((part) => part.type === 'month')?.value),
    day: Number(parts.find((part) => part.type === 'day')?.value),
  };
}

export function todayInTimezone(timeZone = DEFAULT_TIMEZONE, now = new Date()): string {
  const parts = datePartsInTimezone(now, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function weekdayInTimezone(dateString: string, timeZone = DEFAULT_TIMEZONE): number {
  const tz = resolveSafeTimezone(timeZone);
  const [year, month, day] = dateString.split('-').map(Number);
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
}

function timezoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second)
  );
  return asUtc - date.getTime();
}

export function zonedDateTimeToDate(
  dateString: string,
  timeString: string,
  timeZone = DEFAULT_TIMEZONE
): Date {
  const tz = resolveSafeTimezone(timeZone);
  const initialUtc = new Date(`${dateString}T${timeString}:00.000Z`);
  return new Date(initialUtc.getTime() - timezoneOffsetMs(initialUtc, tz));
}

export function formatTimeHHmmInTimezone(
  ts: { toMillis: () => number } | Date,
  timeZone = DEFAULT_TIMEZONE
): string {
  const tz = resolveSafeTimezone(timeZone);
  const dateObj =
    typeof (ts as { toMillis?: () => number }).toMillis === 'function'
      ? new Date((ts as { toMillis: () => number }).toMillis())
      : (ts as Date);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(dateObj);
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hh}:${mm}`;
}

export function formatTimestampInTimezone(
  ts: { toDate: () => Date } | Date,
  timeZone = DEFAULT_TIMEZONE
): string {
  const tz = resolveSafeTimezone(timeZone);
  const d =
    typeof (ts as { toDate?: () => Date }).toDate === 'function'
      ? (ts as { toDate: () => Date }).toDate()
      : (ts as Date);
  return d.toLocaleTimeString([], {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
  });
}
