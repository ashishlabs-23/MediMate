import { describe, expect, it } from 'vitest';
import {
  formatTimeHHmmInTimezone,
  todayInTimezone,
  weekdayInTimezone,
  zonedDateTimeToDate,
} from '../../src/lib/timezone';

describe('Stage B: centralized timezone utilities', () => {
  it('converts wall-clock date/time in Asia/Kolkata and America/New_York accurately', () => {
    const istDate = zonedDateTimeToDate('2026-12-01', '08:00', 'Asia/Kolkata');
    expect(formatTimeHHmmInTimezone(istDate, 'Asia/Kolkata')).toBe('08:00');
    expect(istDate.toISOString()).toBe('2026-12-01T02:30:00.000Z');

    const nyDate = zonedDateTimeToDate('2026-12-01', '08:00', 'America/New_York');
    expect(formatTimeHHmmInTimezone(nyDate, 'America/New_York')).toBe('08:00');
    expect(nyDate.toISOString()).toBe('2026-12-01T13:00:00.000Z');
  });

  it('computes weekday and date string safely with invalid timezone fallback', () => {
    expect(weekdayInTimezone('2026-12-01', 'Asia/Kolkata')).toBe(2); // Tuesday
    expect(todayInTimezone('Invalid/Zone', new Date('2026-12-01T10:00:00Z'))).toBe('2026-12-01');
  });
});
