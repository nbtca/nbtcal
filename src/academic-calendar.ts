import type { CalendarEvent } from './types.js';
import type { SchoolDayAdjustments, Weekday } from './timetable/types.js';

const DAY_MS = 86400000;

function institutionalTitle(e: CalendarEvent): string | null {
  if (!e.title) return null;
  const rawTitle = e.title.trim();
  if (rawTitle.includes('\r') || rawTitle.includes('\n')) return null;
  if (!rawTitle.startsWith('[')) return rawTitle || null;
  const prefixEnd = rawTitle.indexOf(']');
  if (prefixEnd < 2) return null;
  const title = rawTitle.slice(prefixEnd + 1).trim();
  return title || null;
}

type Semester = '1' | '2';

const SEMESTER_BY_START_TITLE = new Map<string, Semester>([
  ['秋季学期开始上课', '1'],
  ['春季学期开始上课', '2'],
]);

const BREAK_TITLES = new Set(['寒假', '暑假', '暑期']);
const EXAM_WEEK_TITLE = '期末考试周';
const MIN_BREAK_DAYS = 3;

function civilDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

export function isAcademicBreakEvent(e: CalendarEvent): boolean {
  const title = institutionalTitle(e);
  if (!title || !BREAK_TITLES.has(title) || !e.isAllDay || !e.end) return false;
  return civilDay(e.end) - civilDay(e.start) >= MIN_BREAK_DAYS;
}

function semesterForEvent(e: CalendarEvent): Semester | null {
  const title = institutionalTitle(e);
  return title ? (SEMESTER_BY_START_TITLE.get(title) ?? null) : null;
}

function isSemesterStartEvent(e: CalendarEvent): boolean {
  return semesterForEvent(e) !== null;
}

function isExamWeekEvent(e: CalendarEvent): boolean {
  return institutionalTitle(e) === EXAM_WEEK_TITLE;
}

export function findBreakEvents(events: readonly CalendarEvent[]): CalendarEvent[] {
  return events.filter(isAcademicBreakEvent).sort((a, b) => a.start.getTime() - b.start.getTime());
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function currentWeekNumber(weekOne: Date, now: Date): number {
  const days = civilDay(now) - civilDay(weekOne);
  return Math.floor(days / 7) + 1;
}

export interface AcademicWindow {
  status: 'inTerm';
  academicYear: string;
  semester: '1' | '2';
  weekOneMonday: string;
  currentWeek: number;
  /** The next known exam week, break, or semester start. */
  nextBreakStart?: string;
  nextBreakTitle?: string;
}

export interface OnBreak {
  status: 'onBreak';
  breakTitle: string;
}

export function currentAcademicWindow(
  events: readonly CalendarEvent[],
  now: Date,
): AcademicWindow | OnBreak | null {
  const breaks = findBreakEvents(events);
  const activeBreak = breaks.find((event) => {
    const end = event.end;
    return end !== null && event.start.getTime() <= now.getTime() && end.getTime() > now.getTime();
  });
  const activeBreakTitle = activeBreak ? institutionalTitle(activeBreak) : null;
  if (activeBreakTitle) return { status: 'onBreak', breakTitle: activeBreakTitle };

  const starts = events
    .filter(isSemesterStartEvent)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const past = starts.filter((e) => e.start.getTime() <= now.getTime());
  const current = past.at(-1);
  if (!current) return null;
  const completedBreak = breaks.find((event) => {
    const end = event.end;
    return (
      end !== null &&
      event.start.getTime() > current.start.getTime() &&
      end.getTime() <= now.getTime()
    );
  });
  if (completedBreak) return null;

  const semester = semesterForEvent(current);
  if (!semester) return null;
  const startYear = current.start.getFullYear();
  const academicYear =
    semester === '1' ? `${startYear}-${startYear + 1}` : `${startYear - 1}-${startYear}`;
  const weekOneMonday = toIsoDate(current.start);
  const currentWeek = currentWeekNumber(current.start, now);

  const future = [...events]
    .filter(
      (e) =>
        e.start.getTime() > now.getTime() &&
        (isExamWeekEvent(e) || isAcademicBreakEvent(e) || isSemesterStartEvent(e)),
    )
    .sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  const futureTitle = future ? institutionalTitle(future) : null;

  return {
    status: 'inTerm',
    academicYear,
    semester,
    weekOneMonday,
    currentWeek,
    ...(future && futureTitle
      ? { nextBreakStart: toIsoDate(future.start), nextBreakTitle: futureTitle }
      : {}),
  };
}

export function inferWeekOneMonday(events: readonly CalendarEvent[], now: Date): string | null {
  const window = currentAcademicWindow(events, now);
  if (window?.status === 'inTerm') return window.weekOneMonday;

  const upcoming = events
    .filter((e) => isSemesterStartEvent(e) && e.start.getTime() > now.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  return upcoming ? toIsoDate(upcoming.start) : null;
}

const DAY_OFF_TITLE = /(?:放假|停课)$/u;
const MAKE_UP_TITLE =
  /^上第([一二三四五六七八九十\d]{1,3})周[（(]周([一二三四五六日天])[)）]的课$/u;
const WEEKDAY_NAMES: Readonly<Record<string, Weekday>> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
};
const DIGITS = '一二三四五六七八九';

/** Reads 七, 十六, 二十 or 12 as a teaching week number. */
export function teachingWeekNumber(text: string): number | null {
  if (/^\d{1,2}$/.test(text)) return Number(text);
  const digit = (value: string): number | null =>
    value.length === 1 && DIGITS.includes(value) ? DIGITS.indexOf(value) + 1 : null;
  const [tens = '', ones, extra] = text.split('十');
  if (extra !== undefined) return null;
  if (ones === undefined) return digit(tens);
  const high = tens === '' ? 1 : digit(tens);
  const low = ones === '' ? 0 : digit(ones);
  return high === null || low === null ? null : high * 10 + low;
}

/**
 * Days off and make-up days from all-day school calendar entries, ready for timetable scheduling. Days
 * off are entries titled like 国庆节放假, whose end date is exclusive; make-up days are entries titled
 * like 上第七周(周五)的课.
 */
export function schoolDayAdjustments(events: readonly CalendarEvent[]): SchoolDayAdjustments {
  const daysOff = new Map<string, string>();
  const makeUpDays = new Map<string, { week: number; weekday: Weekday; reason: string }>();
  for (const event of events) {
    const title = institutionalTitle(event);
    if (!title || !event.isAllDay) continue;
    const makeUp = MAKE_UP_TITLE.exec(title);
    if (makeUp) {
      const week = teachingWeekNumber(makeUp[1] ?? '');
      const weekday = WEEKDAY_NAMES[makeUp[2] ?? ''];
      if (week !== null && week >= 1 && weekday !== undefined) {
        makeUpDays.set(toIsoDate(event.start), { week, weekday, reason: title });
      }
      continue;
    }
    if (!DAY_OFF_TITLE.test(title)) continue;
    const last = event.end ? civilDay(event.end) : civilDay(event.start) + 1;
    for (let day = civilDay(event.start); day < last; day += 1) {
      const date = new Date(day * DAY_MS);
      daysOff.set(
        `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`,
        title,
      );
    }
  }
  const byDate = (a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date);
  return {
    daysOff: [...daysOff].map(([date, reason]) => ({ date, reason })).sort(byDate),
    makeUpDays: [...makeUpDays].map(([date, day]) => ({ date, ...day })).sort(byDate),
  };
}
