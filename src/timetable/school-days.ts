import { parseIsoDate } from './date-time.js';
import type { SchoolDayAdjustments, Weekday } from './types.js';

export type SessionPlacement = { date: string; rescheduledFrom?: string } | { cancelled: string };

export interface SchoolDayResolver {
  /** Where the classes of a teaching day end up, given the date they would normally fall on. */
  place(week: number, weekday: Weekday, naturalDate: string): SessionPlacement;
  /** Which teaching day's classes run on a date, given the teaching day the date normally is. */
  slotOn(date: string, week: number, weekday: Weekday): { week: number; weekday: Weekday } | null;
}

const slotKey = (week: number, weekday: number): string => `${week}:${weekday}`;

function requireDate(value: string, name: string): void {
  if (!parseIsoDate(value)) throw new RangeError(`${name} must be a valid YYYY-MM-DD date.`);
}

export function createSchoolDayResolver(adjustments: SchoolDayAdjustments = {}): SchoolDayResolver {
  const off = new Map<string, string>();
  for (const day of adjustments.daysOff ?? []) {
    requireDate(day.date, 'daysOff.date');
    off.set(day.date, day.reason);
  }
  const targets = new Map<string, { week: number; weekday: Weekday; reason: string }>();
  const moved = new Map<string, string>();
  for (const day of adjustments.makeUpDays ?? []) {
    requireDate(day.date, 'makeUpDays.date');
    if (!Number.isSafeInteger(day.week) || day.week < 1) {
      throw new RangeError('makeUpDays.week must be a positive safe integer.');
    }
    if (!Number.isSafeInteger(day.weekday) || day.weekday < 1 || day.weekday > 7) {
      throw new RangeError('makeUpDays.weekday must be an integer from 1 through 7.');
    }
    targets.set(day.date, { week: day.week, weekday: day.weekday, reason: day.reason });
    moved.set(slotKey(day.week, day.weekday), day.date);
  }

  return {
    place(week, weekday, naturalDate) {
      const target = moved.get(slotKey(week, weekday));
      const date = target ?? naturalDate;
      const reason = off.get(date);
      if (reason !== undefined) return { cancelled: reason };
      if (target !== undefined)
        return target === naturalDate ? { date } : { date, rescheduledFrom: naturalDate };
      const displaced = targets.get(naturalDate);
      return displaced ? { cancelled: displaced.reason } : { date };
    },
    slotOn(date, week, weekday) {
      if (off.has(date)) return null;
      const target = targets.get(date);
      if (target) return { week: target.week, weekday: target.weekday };
      return moved.has(slotKey(week, weekday)) ? null : { week, weekday };
    },
  };
}
