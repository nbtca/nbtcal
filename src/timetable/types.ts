export interface TransportResponse {
  readonly status: number;
  readonly url?: string;
  text(): Promise<string>;
}

export type AuthenticatedTransport = (url: URL, init: RequestInit) => Promise<TransportResponse>;

export interface AcademicTermRef {
  /** Opaque JWXT academic-year code (`xnm`). */
  academicYear: string;
  /** Opaque JWXT semester code (`xqm`). */
  semester: string;
}

export interface AcademicTerm extends AcademicTermRef {
  academicYearLabel: string;
  semesterLabel: string;
  current: boolean;
}

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Course facts the timetable response carries beside each class; every field may be missing upstream. */
export interface CourseDetails {
  courseCode: string | null;
  credits: number | null;
  totalHours: number | null;
  /** Hours by kind as the campus labels them, such as 讲课学时 or 上机学时. */
  hours: readonly { label: string; hours: number }[];
  /** 考试 or 考查. */
  assessment: string | null;
  /** Course nature, such as 专业 or 通识. */
  nature: string | null;
  category: string | null;
  /** Teaching language, such as 中文教学 or 双语教学. */
  teachingMode: string | null;
  /** Students enrolled in the teaching class. */
  enrollment: number | null;
  /** The teachers' titles as one campus string, such as 讲师（高校）. */
  teacherTitle: string | null;
  retake: boolean;
}

export interface TimetableMeeting {
  /** Teaching-class identifier. It must never be derived from a student id. */
  sourceId: string | null;
  courseName: string;
  teacherNames: readonly string[];
  location: string | null;
  weekday: Weekday;
  startPeriod: number;
  endPeriod: number;
  weeks: readonly number[];
  kind: 'regular' | 'practice' | 'other';
  details?: CourseDetails;
}

export interface TimetablePeriod {
  period: number;
  label: string | null;
  start: string;
  end: string;
}

export interface TimetableCalendarDay {
  week: number;
  weekday: Weekday;
  date: string;
}

export interface TimetableUntimedCourse {
  sourceId: string | null;
  courseName: string;
  teacherNames: readonly string[];
  campus: string | null;
  location: string | null;
  weeks: readonly number[];
  kind: 'practice' | 'other';
  details?: CourseDetails;
}

export type TimetableUnresolvedSourceField =
  'kcmc' | 'xqj' | 'zcd' | 'jcs' | 'cdmc' | 'qsjsz' | 'xksj' | 'sjkcgs' | 'qtkcgs';

/**
 * An identity-free, allowlisted view of a row that cannot safely become a
 * calendar event. Upstream field names are retained where their semantics
 * have not been verified; the original response object is never exposed.
 */
export interface TimetableUnresolvedItem {
  kind: 'practice' | 'other';
  itemIndex: number;
  sourceFields: Readonly<Partial<Record<TimetableUnresolvedSourceField, string>>>;
}

export type TimetableWarningCode =
  | 'INVALID_MEETING'
  | 'UNRESOLVED_PRACTICE'
  | 'INVALID_PERIOD'
  | 'CALENDAR_DATES_UNAVAILABLE'
  | 'PERIODS_UNAVAILABLE';

export interface TimetableWarning {
  code: TimetableWarningCode;
  itemIndex?: number;
  field?: string;
}

export interface Timetable {
  term: AcademicTermRef;
  meetings: readonly TimetableMeeting[];
  untimedCourses?: readonly TimetableUntimedCourse[];
  unresolvedItems: readonly TimetableUnresolvedItem[];
  periods: readonly TimetablePeriod[];
  calendarDays: readonly TimetableCalendarDay[];
  warnings: readonly TimetableWarning[];
  fetchedAt: Date;
}

export type TimetableErrorCode =
  | 'SESSION_EXPIRED'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'INVALID_TERM_CATALOG'
  | 'INVALID_TIMETABLE'
  | 'TERM_MISMATCH'
  | 'MISSING_CALENDAR_DATES'
  | 'MISSING_PERIOD_TIME';

export class TimetableError extends Error {
  readonly code: TimetableErrorCode;
  readonly status?: number;

  constructor(code: TimetableErrorCode, message: string, options: { status?: number } = {}) {
    super(message);
    this.name = 'TimetableError';
    this.code = code;
    if (options.status !== undefined) this.status = options.status;
  }
}

export interface TimetableRequestOptions {
  signal?: AbortSignal;
}

export interface NbtTimetableClient {
  listTerms(options?: TimetableRequestOptions): Promise<AcademicTerm[]>;
  fetchTerm(term: AcademicTermRef, options?: TimetableRequestOptions): Promise<Timetable>;
  /** Fetches sequentially to avoid unnecessary load on the campus system. */
  fetchTerms(
    terms: readonly AcademicTermRef[],
    options?: TimetableRequestOptions,
  ): Promise<Timetable[]>;
}

export interface CreateNbtTimetableClientOptions {
  /** JWXT origin (direct or WebVPN), never an authentication URL. */
  baseUrl: string | URL;
  now?: () => Date;
}

export interface IcsPeriodTime {
  start: string;
  end: string;
}

export interface SchoolDayOff {
  /** Campus date, YYYY-MM-DD. */
  date: string;
  /** Why there are no classes, such as 国庆节放假. */
  reason: string;
}

export interface SchoolMakeUpDay {
  /** Campus date, YYYY-MM-DD, that runs another teaching day's classes. */
  date: string;
  week: number;
  weekday: Weekday;
  /** The calendar entry, such as 上第七周(周五)的课. */
  reason: string;
}

/** Days off and make-up days from the school calendar, which move or cancel weekly classes. */
export interface SchoolDayAdjustments {
  daysOff?: readonly SchoolDayOff[];
  makeUpDays?: readonly SchoolMakeUpDay[];
}

export interface TimetableToIcsOptions {
  /** Used only when the response does not include an authoritative date map. */
  weekOneMonday?: string;
  /** Leaves out classes on days off and moves classes onto make-up days. */
  schoolDays?: SchoolDayAdjustments;
  /** Overrides or supplements the period table returned by JWXT. */
  periodTimes?: Readonly<Record<number, IcsPeriodTime>>;
  generatedAt?: Date;
  calendarName?: string;
  uidDomain?: string;
}
