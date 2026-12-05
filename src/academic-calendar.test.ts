import { describe, it, expect } from 'vitest';
import {
  isAcademicBreakEvent,
  findBreakEvents,
  currentAcademicWindow,
  inferWeekOneMonday,
  schoolDayAdjustments,
  teachingWeekNumber,
} from './academic-calendar.js';
import type { CalendarEvent } from './types.js';

function ev(title: string, start: string, end: string, isAllDay = true): CalendarEvent {
  const date = (value: string) => new Date(`${value}T00:00:00`);
  return {
    uid: `${title}-${start}`,
    title,
    start: date(start),
    end: date(end),
    isAllDay,
    location: null,
    description: null,
    recurring: false,
  };
}

const FALL_2026_START = ev('[NBT] 秋季学期开始上课', '2026-09-14', '2026-09-15');
const SPRING_2027_START = ev('[NBT] 春季学期开始上课', '2027-03-01', '2027-03-02');
const SUMMER_2026 = ev('[NBT] 暑期', '2026-07-11', '2026-09-14');
const WINTER_2027 = ev('[NBT] 寒假', '2027-01-20', '2027-02-26');
const EXAM_WEEK_FALL_2026 = ev('[NBT] 期末考试周', '2027-01-13', '2027-01-20');
const NATIONAL_DAY = ev('[NBT] 国庆节放假', '2026-10-01', '2026-10-08'); // 7-day public holiday, must NOT be treated as a term break
const CLUB_EVENT = ev('NWDC', '2026-07-17', '2026-07-18', false);

describe('isAcademicBreakEvent', () => {
  it('accepts the alternate summer-break title', () => {
    expect(isAcademicBreakEvent(SUMMER_2026)).toBe(true);
  });
  it('accepts the winter-break title', () => {
    expect(isAcademicBreakEvent(WINTER_2027)).toBe(true);
  });
  it('rejects a short public holiday with a similar title', () => {
    expect(isAcademicBreakEvent(NATIONAL_DAY)).toBe(false);
  });
  it('rejects a same-titled but non-all-day event', () => {
    expect(isAcademicBreakEvent({ ...SUMMER_2026, isAllDay: false })).toBe(false);
  });
  it('rejects a club event', () => {
    expect(isAcademicBreakEvent(CLUB_EVENT)).toBe(false);
  });
  it('accepts the unprefixed titles of the school feed', () => {
    expect(isAcademicBreakEvent(ev('寒假', '2027-01-20', '2027-02-26'))).toBe(true);
  });
  it('rejects empty and multiline institutional prefixes', () => {
    expect(isAcademicBreakEvent(ev('[] 寒假', '2027-01-20', '2027-02-26'))).toBe(false);
    expect(isAcademicBreakEvent(ev('[NBT\nsource] 寒假', '2027-01-20', '2027-02-26'))).toBe(false);
  });
  it('counts all-day break length by calendar date across daylight saving', () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(isAcademicBreakEvent(ev('[NBT] 寒假', '2026-03-07', '2026-03-10'))).toBe(true);
    } finally {
      if (previousTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimeZone;
    }
  });
});

describe('findBreakEvents', () => {
  it('returns only break events, sorted by start, ignoring public holidays and club events', () => {
    const found = findBreakEvents([WINTER_2027, NATIONAL_DAY, CLUB_EVENT, SUMMER_2026]);
    expect(found).toEqual([SUMMER_2026, WINTER_2027]);
  });
});

describe('currentAcademicWindow', () => {
  it('returns null when the feed has no institutional markers at all', () => {
    expect(currentAcademicWindow([CLUB_EVENT], new Date('2026-10-01'))).toBeNull();
  });

  it('reads the unprefixed semester marker of the school feed', () => {
    const start = ev('秋季学期开始上课', '2026-09-14', '2026-09-15');
    expect(currentAcademicWindow([start], new Date('2026-10-01'))).toMatchObject({
      status: 'inTerm',
      semester: '1',
      currentWeek: 3,
    });
  });

  it('does not treat inherited object property names as semester markers', () => {
    const start = ev('[NBT] toString', '2026-09-14', '2026-09-15');
    expect(currentAcademicWindow([start], new Date('2026-10-01'))).toBeNull();
  });

  it('reports onBreak while inside a summer break', () => {
    const now = new Date('2026-07-15T12:00:00');
    const w = currentAcademicWindow([FALL_2026_START, SUMMER_2026, SPRING_2027_START], now);
    expect(w).toEqual({ status: 'onBreak', breakTitle: '暑期' });
  });

  it('identifies term 1 directly from the semester-start marker, week-one = its exact date', () => {
    const now = new Date('2026-10-01T09:00:00');
    const w = currentAcademicWindow(
      [FALL_2026_START, SUMMER_2026, WINTER_2027, EXAM_WEEK_FALL_2026],
      now,
    );
    expect(w).toEqual({
      status: 'inTerm',
      academicYear: '2026-2027',
      semester: '1',
      weekOneMonday: '2026-09-14',
      currentWeek: 3,
      nextBreakStart: '2027-01-13',
      nextBreakTitle: '期末考试周',
    });
  });

  it('identifies term 2 with the correct academic-year label', () => {
    const now = new Date('2027-03-08T09:00:00');
    const w = currentAcademicWindow([FALL_2026_START, SPRING_2027_START, WINTER_2027], now);
    expect(w).toEqual({
      status: 'inTerm',
      academicYear: '2026-2027',
      semester: '2',
      weekOneMonday: '2027-03-01',
      currentWeek: 2,
    });
  });

  it('a short public holiday mid-term does not get reported as onBreak', () => {
    const now = new Date('2026-10-03T09:00:00');
    const w = currentAcademicWindow([FALL_2026_START, SUMMER_2026, NATIONAL_DAY], now);
    expect(w).toMatchObject({ status: 'inTerm', semester: '1' });
  });

  it('omits nextBreakStart/nextBreakTitle when no future milestone is known yet', () => {
    const now = new Date('2026-10-01T09:00:00');
    const w = currentAcademicWindow([FALL_2026_START, SUMMER_2026], now);
    expect(w).toEqual({
      status: 'inTerm',
      academicYear: '2026-2027',
      semester: '1',
      weekOneMonday: '2026-09-14',
      currentWeek: 3,
    });
  });

  it('advances the academic week across a daylight-saving transition', () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const start = ev('[NBT] 春季学期开始上课', '2026-03-02', '2026-03-03');
      const window = currentAcademicWindow([start], new Date('2026-03-09T00:00:00'));
      expect(window).toMatchObject({ weekOneMonday: '2026-03-02', currentWeek: 2 });
    } finally {
      if (previousTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimeZone;
    }
  });

  it('does not revive the previous term after its following break has ended', () => {
    const spring = ev('[NBT] 春季学期开始上课', '2026-03-02', '2026-03-03');
    const window = currentAcademicWindow([spring, SUMMER_2026], new Date('2026-09-15T09:00:00'));
    expect(window).toBeNull();
  });
});

describe('inferWeekOneMonday', () => {
  it('returns the exact semester-start date while in term', () => {
    const now = new Date('2026-10-01T09:00:00');
    expect(inferWeekOneMonday([FALL_2026_START, SUMMER_2026], now)).toBe('2026-09-14');
  });
  it('returns null with no matching institutional data', () => {
    expect(inferWeekOneMonday([CLUB_EVENT], new Date('2026-10-01'))).toBeNull();
  });
  it("while on break, infers the *upcoming* term's date directly", () => {
    const now = new Date('2026-07-15T12:00:00');
    expect(inferWeekOneMonday([SUMMER_2026, FALL_2026_START], now)).toBe('2026-09-14');
  });
  it('returns null while on break with no known upcoming semester-start marker yet', () => {
    const now = new Date('2026-07-15T12:00:00');
    expect(inferWeekOneMonday([SUMMER_2026], now)).toBeNull();
  });

  it('preserves caller-created local-midnight all-day dates', () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = 'Asia/Singapore';
    try {
      const localStart: CalendarEvent = {
        uid: 'caller-local-midnight',
        title: '[NBT] 秋季学期开始上课',
        start: new Date(2026, 0, 1),
        end: new Date(2026, 0, 2),
        isAllDay: true,
        location: null,
        description: null,
        recurring: false,
      };

      expect(inferWeekOneMonday([localStart], new Date(2025, 11, 31, 12))).toBe('2026-01-01');
      expect(currentAcademicWindow([localStart], new Date(2026, 0, 8, 9))).toMatchObject({
        academicYear: '2026-2027',
        weekOneMonday: '2026-01-01',
      });
    } finally {
      if (previousTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimeZone;
    }
  });

  it('does not infer the previous term after a completed break', () => {
    const spring = ev('[NBT] 春季学期开始上课', '2026-03-02', '2026-03-03');
    expect(inferWeekOneMonday([spring, SUMMER_2026], new Date('2026-09-15T09:00:00'))).toBeNull();
  });
});

describe('schoolDayAdjustments', () => {
  it('expands days off with an exclusive end and reads make-up days', () => {
    const adjustments = schoolDayAdjustments([
      ev('国庆节放假', '2026-10-01', '2026-10-04'),
      ev('[学校] 中秋节放假', '2026-09-25', '2026-09-26'),
      ev('上第七周(周五)的课', '2026-10-10', '2026-10-11'),
      ev('上第十六周（周五）的课', '2027-01-12', '2027-01-13'),
      ev('校运动会', '2026-10-29', '2026-10-31'),
      ev('元旦放假', '2027-01-01', '2027-01-02', false),
    ]);
    expect(adjustments.daysOff).toEqual([
      { date: '2026-09-25', reason: '中秋节放假' },
      { date: '2026-10-01', reason: '国庆节放假' },
      { date: '2026-10-02', reason: '国庆节放假' },
      { date: '2026-10-03', reason: '国庆节放假' },
    ]);
    expect(adjustments.makeUpDays).toEqual([
      { date: '2026-10-10', week: 7, weekday: 5, reason: '上第七周(周五)的课' },
      { date: '2027-01-12', week: 16, weekday: 5, reason: '上第十六周（周五）的课' },
    ]);
  });
});

describe('teachingWeekNumber', () => {
  it.each([
    ['7', 7],
    ['七', 7],
    ['十', 10],
    ['十六', 16],
    ['二十', 20],
    ['二十三', 23],
    ['百', null],
    ['十十', null],
  ])('reads %s', (text, expected) => {
    expect(teachingWeekNumber(text)).toBe(expected);
  });
});
