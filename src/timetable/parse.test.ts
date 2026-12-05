import { describe, expect, it } from 'vitest';
import {
  parseAvailableTerms,
  parsePeriodPayload,
  parseTimetablePayload,
  parseWeekExpression,
} from './parse.js';
import { TimetableError } from './types.js';

describe('parseAvailableTerms', () => {
  it('returns every year/semester combination and marks the selected pair', () => {
    const html = `
      <select id="xnm">
        <option value="2025">2025-2026</option>
        <option value="2026" selected="selected">2026-2027</option>
      </select>
      <select name="xqm">
        <option value="3" selected>第一学期</option>
        <option value="12">第二学期</option>
        <option value="16">短学期</option>
      </select>`;
    const terms = parseAvailableTerms(html);
    expect(terms).toHaveLength(6);
    expect(terms.find((term) => term.current)).toEqual({
      academicYear: '2026',
      semester: '3',
      academicYearLabel: '2026-2027',
      semesterLabel: '第一学期',
      current: true,
    });
  });

  it('fails closed when the catalog is absent', () => {
    expect(() => parseAvailableTerms('<html>login</html>')).toThrow(TimetableError);
  });

  it('does not throw on an invalid numeric HTML entity', () => {
    const terms = parseAvailableTerms(`
      <select id="xnm"><option value="2026" selected>&#x110000;</option></select>
      <select id="xqm"><option value="3" selected>第一学期</option></select>
    `);
    expect(terms[0]?.academicYearLabel).toBe('&#x110000;');
  });

  it('extracts option text when an attribute contains a closing bracket', () => {
    const terms = parseAvailableTerms(`
      <select id="xnm"><option value="2026" selected><span title=">">2026-2027</span></option></select>
      <select id="xqm"><option value="3" selected>第一学期</option></select>
    `);
    expect(terms[0]?.academicYearLabel).toBe('2026-2027');
  });
});

describe('parseWeekExpression', () => {
  it.each([
    ['1-10周', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]],
    ['1-15周(单)', [1, 3, 5, 7, 9, 11, 13, 15]],
    ['2-16周(双)', [2, 4, 6, 8, 10, 12, 14, 16]],
    ['1，3，5-6周', [1, 3, 5, 6]],
    ['16周', [16]],
    ['1-8周，10-16周(双)', [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16]],
  ])('parses %s', (expression, expected) => {
    expect(parseWeekExpression(expression)).toEqual(expected);
  });
});

describe('parseTimetablePayload', () => {
  it('reads hour splits in linear time and skips malformed parts', () => {
    const timetable = parseTimetablePayload(
      {
        xsxx: { XNM: '2026', XQM: '3' },
        kbList: [
          {
            kcmc: '课程',
            xqj: '1',
            zcd: '1周',
            jcs: '1-2',
            kcxszc: `讲课学时 :16,${' '.repeat(50_000)}9,上机学时：x,：8`,
          },
        ],
      },
      { academicYear: '2026', semester: '3' },
    );
    expect(timetable.meetings[0]?.details?.hours).toEqual([{ label: '讲课学时', hours: 16 }]);
  });

  it('reads course details beside each class and leaves out what is missing', () => {
    const timetable = parseTimetablePayload(
      {
        xsxx: { XNM: '2026', XQM: '3' },
        kbList: [
          {
            kcmc: '财务分析',
            xqj: '1',
            zcd: '1-16周',
            jcs: '1-2',
            kch: '20134268',
            xf: '3.0',
            zxs: '48',
            kcxszc: '讲课学时:16,上机学时:32',
            khfsmc: '考试',
            kcxz: '专业',
            kclb: '专业特色课',
            jxms: '双语教学',
            xkrs: '87',
            zcmc: '讲师（高校）',
            cxbj: '1',
          },
          { kcmc: '体育', xqj: '2', zcd: '1-16周', jcs: '3-4' },
        ],
        sjkList: [{ kcmc: '体能测试', qsjsz: '第16周', xf: '0.5', khfsmc: '考查' }],
      },
      { academicYear: '2026', semester: '3' },
    );
    expect(timetable.meetings[0]?.details).toEqual({
      courseCode: '20134268',
      credits: 3,
      totalHours: 48,
      hours: [
        { label: '讲课学时', hours: 16 },
        { label: '上机学时', hours: 32 },
      ],
      assessment: '考试',
      nature: '专业',
      category: '专业特色课',
      teachingMode: '双语教学',
      enrollment: 87,
      teacherTitle: '讲师（高校）',
      retake: true,
    });
    expect(timetable.meetings[1]).not.toHaveProperty('details');
    expect(timetable.untimedCourses?.[0]?.details).not.toHaveProperty('enrollment');
    expect(timetable.untimedCourses?.[0]?.details).toMatchObject({
      credits: 0.5,
      assessment: '考查',
      retake: false,
    });
  });

  it('normalizes meetings, periods, and authoritative calendar dates', () => {
    const timetable = parseTimetablePayload(
      {
        xsxx: { XNM: '2026', XQM: '3' },
        kbList: [
          {
            jxb_id: 'class-a',
            kcmc: '离散数学',
            xm: '教师甲、教师乙',
            cdmc: '教学楼 A-101',
            xqj: '2',
            zcd: '1-15周(单)',
            jcs: '3-5',
          },
        ],
        sjkList: [{ kcmc: '实践课程', qsjsz: '1-2周' }],
        rqazcList: [{ zc: '1', xqj: '2', rq: '2026-09-08' }],
        xqbzxxszList: [
          { jcdm: '3', jcmc: '第三节', qssj: '09:50', jssj: '10:35' },
          { jcdm: '5', jcmc: '第五节', qssj: '11:30', jssj: '12:15' },
        ],
      },
      { academicYear: '2026', semester: '3' },
      new Date('2026-08-01T00:00:00Z'),
    );

    expect(timetable.meetings).toEqual([
      expect.objectContaining({
        sourceId: 'class-a',
        weekday: 2,
        startPeriod: 3,
        endPeriod: 5,
        weeks: [1, 3, 5, 7, 9, 11, 13, 15],
      }),
    ]);
    expect(timetable.periods.map((period) => period.period)).toEqual([3, 5]);
    expect(timetable.calendarDays).toEqual([
      {
        week: 1,
        weekday: 2,
        date: '2026-09-08',
      },
    ]);
    expect(timetable.untimedCourses).toEqual([
      {
        sourceId: null,
        courseName: '实践课程',
        teacherNames: [],
        campus: null,
        location: null,
        weeks: [1, 2],
        kind: 'practice',
      },
    ]);
    expect(timetable.unresolvedItems).toEqual([]);
    expect(timetable.warnings).not.toContainEqual(
      expect.objectContaining({ code: 'UNRESOLVED_PRACTICE' }),
    );
    expect(timetable.warnings).not.toContainEqual(
      expect.objectContaining({ code: 'CALENDAR_DATES_UNAVAILABLE' }),
    );
  });

  it('rejects a response for a different term without exposing response data', () => {
    expect(() =>
      parseTimetablePayload(
        {
          xsxx: { XNM: '2025', XQM: '12' },
          kbList: [],
          sjkList: [],
        },
        { academicYear: '2026', semester: '3' },
      ),
    ).toThrow(expect.objectContaining({ code: 'TERM_MISMATCH' }));
  });

  it('fails closed when the response does not confirm its term', () => {
    expect(() =>
      parseTimetablePayload(
        { kbList: [], sjkList: [] },
        {
          academicYear: '2026',
          semester: '3',
        },
      ),
    ).toThrow(expect.objectContaining({ code: 'TERM_MISMATCH' }));
  });

  it('rejects non-timetable JSON', () => {
    expect(() => parseTimetablePayload('{}', { academicYear: '2026', semester: '3' })).toThrow(
      expect.objectContaining({ code: 'INVALID_TIMETABLE' }),
    );
  });

  it('rejects an invalid fetch timestamp', () => {
    expect(() =>
      parseTimetablePayload(
        {
          xsxx: { XNM: '2026', XQM: '3' },
          kbList: [],
          sjkList: [],
        },
        { academicYear: '2026', semester: '3' },
        new Date('invalid'),
      ),
    ).toThrow(TypeError);
  });

  it('does not accept a weekday with trailing characters', () => {
    const timetable = parseTimetablePayload(
      {
        xsxx: { XNM: '2026', XQM: '3' },
        kbList: [{ kcmc: '课程', xqj: '1x', zcd: '1周', jcs: '1-2' }],
        sjkList: [],
      },
      { academicYear: '2026', semester: '3' },
    );
    expect(timetable.meetings).toEqual([]);
    expect(timetable.warnings).toContainEqual({
      code: 'INVALID_MEETING',
      itemIndex: 0,
      field: 'weekday',
    });
  });

  it('rejects conflicting dates for the same teaching day', () => {
    const timetable = parseTimetablePayload(
      {
        xsxx: { XNM: '2026', XQM: '3' },
        kbList: [],
        sjkList: [],
        rqazcList: [
          { zc: '1', xqj: '1', rq: '2026-09-07' },
          { zc: '1', xqj: '1', rq: '2026-09-14' },
        ],
      },
      { academicYear: '2026', semester: '3' },
    );

    expect(timetable.calendarDays).toEqual([]);
    expect(timetable.warnings).toContainEqual({ code: 'CALENDAR_DATES_UNAVAILABLE' });
  });

  it('normalizes an untimed practice course from its composite field', () => {
    const timetable = parseTimetablePayload(
      {
        xsxx: { XNM: '2026', XQM: '3' },
        kbList: [],
        sjkList: [{ sjkcgs: '大学生体能测试Ⅰ◇体育老师(共1周)/16周' }],
      },
      { academicYear: '2026', semester: '3' },
    );

    expect(timetable.untimedCourses).toEqual([
      {
        sourceId: null,
        courseName: '大学生体能测试Ⅰ',
        teacherNames: ['体育老师'],
        campus: null,
        location: null,
        weeks: [16],
        kind: 'practice',
      },
    ]);
    expect(timetable.unresolvedItems).toEqual([]);
  });
});

describe('parsePeriodPayload', () => {
  it('parses the direct-array period API shape', () => {
    expect(
      parsePeriodPayload(
        JSON.stringify([
          { jcdm: '1', jcmc: '第一节', qssj: '08:00:00', jssj: '08:45:00' },
          { jcdm: '2', jcmc: '第二节', qssj: '08:50', jssj: '09:35' },
        ]),
      ),
    ).toEqual([
      { period: 1, label: '第一节', start: '08:00', end: '08:45' },
      { period: 2, label: '第二节', start: '08:50', end: '09:35' },
    ]);
  });
});
