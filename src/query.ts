import ICAL from 'ical.js';
import type {
  ParsedCalendar,
  ParsedCalendarComponent,
  ParsedCalendarEvent,
  ParsedCalendarIterator,
  ParsedCalendarTime,
} from './parse.js';
import type {
  CalendarEvent,
  UpcomingOptions,
  PastOptions,
  HeatmapOptions,
  HeatmapBucket,
} from './types.js';

function civilDate(time: ParsedCalendarTime): Date | null {
  if (!time.isDate) return null;
  const { year, month, day } = time;
  if (
    typeof year !== 'number' ||
    typeof month !== 'number' ||
    typeof day !== 'number' ||
    !Number.isSafeInteger(year) ||
    !Number.isSafeInteger(month) ||
    !Number.isSafeInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }

  // new Date(y, m, d) treats years 0..99 as 1900..1999; setFullYear does not.
  const value = new Date(0);
  value.setFullYear(year, month - 1, day);
  value.setHours(0, 0, 0, 0);
  if (value.getFullYear() !== year || value.getMonth() + 1 !== month || value.getDate() !== day) {
    return null;
  }
  return value;
}

function calendarTimeToDate(time: ParsedCalendarTime): Date {
  return civilDate(time) ?? time.toJSDate();
}

function toCalendarEvent(
  event: ParsedCalendarEvent,
  startTime: ParsedCalendarTime,
  endTime: ParsedCalendarTime | null,
  recurring: boolean,
): CalendarEvent {
  return {
    uid: event.uid,
    title: event.summary || null,
    start: calendarTimeToDate(startTime),
    end: endTime ? calendarTimeToDate(endTime) : null,
    isAllDay: startTime.isDate,
    location: event.location || null,
    description: event.description || null,
    recurring,
  };
}

function isCancelled(event: ParsedCalendarEvent): boolean {
  const status = event.component.getFirstPropertyValue('status');
  return typeof status === 'string' && status.toUpperCase() === 'CANCELLED';
}

interface RankedOccurrence {
  occurrence: CalendarEvent;
  recurrenceStart: number;
}

function compareRankedOccurrences(a: RankedOccurrence, b: RankedOccurrence): number {
  return (
    a.occurrence.start.getTime() - b.occurrence.start.getTime() ||
    a.recurrenceStart - b.recurrenceStart
  );
}

function insertRankedOccurrence(
  candidates: RankedOccurrence[],
  candidate: RankedOccurrence,
  limit: number,
): void {
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const current = candidates[middle];
    if (current && compareRankedOccurrences(current, candidate) <= 0) low = middle + 1;
    else high = middle;
  }
  if (low >= limit) return;
  candidates.splice(low, 0, candidate);
  if (candidates.length > limit) candidates.pop();
}

function modifiesFuture(event: ParsedCalendarEvent): boolean {
  const method = (event as ParsedCalendarEvent & { modifiesFuture?: () => boolean }).modifiesFuture;
  return typeof method !== 'function' || method.call(event);
}

interface IcalPropertyLike {
  getFirstValue(): unknown;
}

interface IcalComponentLike extends ParsedCalendarComponent {
  getAllProperties(name: string): readonly IcalPropertyLike[];
}

interface IcalTimeLike extends ParsedCalendarTime {
  readonly hour?: number;
  readonly minute?: number;
  readonly second?: number;
  readonly zone?: IcalTimezoneLike;
  utcOffset?(): number;
}

interface IcalTimezoneLike {
  readonly component?: unknown;
}

interface FixedIntervalRuleLike {
  readonly count?: unknown;
  readonly freq?: unknown;
  readonly interval?: unknown;
  readonly parts?: unknown;
  readonly until?: unknown;
}

interface FixedIntervalDescriptor {
  readonly arithmetic: boolean;
  readonly duration: number;
  readonly lastIndex: number;
  readonly rule: FixedIntervalRuleLike;
  readonly start: number;
  readonly step: number;
  readonly utc: boolean;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUtcDateTime(time: unknown): time is IcalTimeLike {
  if (!isRecord(time)) return false;
  const candidate = time as unknown as IcalTimeLike;
  return (
    !candidate.isDate &&
    typeof candidate.toJSDate === 'function' &&
    candidate.zone === ICAL.Timezone.utcTimezone
  );
}

interface FixedIntervalStep {
  readonly arithmetic: boolean;
  readonly milliseconds: number;
}

const FIXED_INTERVAL_UNITS: Readonly<Record<string, number>> = {
  SECONDLY: 1_000,
  MINUTELY: 60_000,
  HOURLY: 3_600_000,
  DAILY: 86_400_000,
};

function fixedIntervalRuleStep(rule: FixedIntervalRuleLike): FixedIntervalStep | null {
  if (typeof rule.freq !== 'string') return null;
  const unit = FIXED_INTERVAL_UNITS[rule.freq];
  if (unit === undefined) return null;
  if (!Number.isSafeInteger(rule.interval) || (rule.interval as number) < 1) return null;
  if (!isRecord(rule.parts) || Object.keys(rule.parts).length > 0) return null;
  const step = unit * (rule.interval as number);
  return Number.isSafeInteger(step)
    ? { arithmetic: rule.freq !== 'DAILY', milliseconds: step }
    : null;
}

function civilTimestamp(time: IcalTimeLike): number | null {
  const { year, month, day, hour, minute, second } = time;
  if (
    time.isDate ||
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return null;
  }
  const value = new Date(0);
  value.setUTCFullYear(year, month - 1, day);
  value.setUTCHours(hour, minute, second);
  return value.getUTCFullYear() === year &&
    value.getUTCMonth() + 1 === month &&
    value.getUTCDate() === day &&
    value.getUTCHours() === hour &&
    value.getUTCMinutes() === minute &&
    value.getUTCSeconds() === second
    ? value.getTime()
    : null;
}

function fixedIntervalDescriptor(event: ParsedCalendarEvent): FixedIntervalDescriptor | null {
  const utc = isUtcDateTime(event.startDate) && isUtcDateTime(event.endDate);
  const civilStart = utc ? null : civilTimestamp(event.startDate);
  if (!utc && civilStart === null) return null;
  const component = event.component as Partial<IcalComponentLike>;
  if (typeof component.getAllProperties !== 'function') return null;
  const rules = component.getAllProperties('rrule');
  if (
    rules.length !== 1 ||
    component.getAllProperties('rdate').length !== 0 ||
    component.getAllProperties('exdate').length !== 0
  ) {
    return null;
  }

  const ruleProperty = rules[0];
  if (!isRecord(ruleProperty) || typeof ruleProperty.getFirstValue !== 'function') return null;
  const rule = ruleProperty.getFirstValue();
  if (!isRecord(rule)) return null;
  const interval = fixedIntervalRuleStep(rule);
  if (interval === null) return null;
  const step = interval.milliseconds;

  const count = rule.count;
  if (count !== null && (!Number.isSafeInteger(count) || (count as number) < 1)) return null;
  if (civilStart !== null) {
    // ical.js skips nonexistent local times, so COUNT and UNTIL cannot bound civil indices.
    return {
      arithmetic: false,
      duration: 0,
      lastIndex: Number.POSITIVE_INFINITY,
      rule,
      start: civilStart,
      step,
      utc: false,
    };
  }
  const until = rule.until;
  if (until !== null && !isUtcDateTime(until)) return null;
  const start = event.startDate.toJSDate().getTime();
  const eventEnd = event.endDate.toJSDate().getTime();
  const untilTime = until === null ? null : until.toJSDate().getTime();
  const duration = eventEnd - start;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(eventEnd) ||
    !Number.isSafeInteger(duration) ||
    duration < 0 ||
    (untilTime !== null && !Number.isSafeInteger(untilTime))
  ) {
    return null;
  }

  let lastIndex = count === null ? Number.POSITIVE_INFINITY : (count as number) - 1;
  if (untilTime !== null) {
    const untilDelta = untilTime - start;
    if (!Number.isSafeInteger(untilDelta)) return null;
    lastIndex = Math.min(lastIndex, Math.floor(untilDelta / step));
  }
  return { arithmetic: interval.arithmetic, duration, lastIndex, rule, start, step, utc: true };
}

function fixedIntervalRecurrenceIndex(
  descriptor: FixedIntervalDescriptor,
  recurrenceId: ParsedCalendarTime,
): number | null | undefined {
  const utc = isUtcDateTime(recurrenceId);
  if (descriptor.utc ? !utc : recurrenceId.isDate) return null;
  if (utc !== descriptor.utc) return undefined;
  const recurrenceStart = utc ? recurrenceId.toJSDate().getTime() : civilTimestamp(recurrenceId);
  if (recurrenceStart === null) return undefined;
  const delta = recurrenceStart - descriptor.start;
  if (!Number.isSafeInteger(recurrenceStart) || !Number.isSafeInteger(delta)) return null;
  if (delta < 0 || delta % descriptor.step !== 0) return null;
  const index = delta / descriptor.step;
  return Number.isSafeInteger(index) && index <= descriptor.lastIndex ? index : null;
}

function fixedTime(timestamp: number): ParsedCalendarTime {
  return { isDate: false, toJSDate: () => new Date(timestamp) };
}

interface OffsetBounds {
  readonly maximum: number;
  readonly minimum: number;
}

const ICAL_OFFSET_BOUNDS: OffsetBounds = { maximum: 14 * 60 * 60, minimum: -12 * 60 * 60 };
const ICAL_MAXIMUM_RANGE_SHIFT_MS =
  (ICAL_OFFSET_BOUNDS.maximum - ICAL_OFFSET_BOUNDS.minimum) * 2 * 1_000;

function utcOffsetSeconds(value: unknown): number | null {
  if (!isRecord(value)) return null;
  const toSeconds = (value as { toSeconds?: () => unknown }).toSeconds;
  if (typeof toSeconds !== 'function') return null;
  const seconds = toSeconds.call(value);
  return typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : null;
}

function offsetBounds(time: ParsedCalendarTime): OffsetBounds {
  const candidate = time as IcalTimeLike;
  if (candidate.zone === ICAL.Timezone.utcTimezone) {
    return { maximum: 0, minimum: 0 };
  }
  // Floating times convert through host Date rules even though utcOffset() reports zero.
  if (candidate.zone === ICAL.Timezone.localTimezone) return ICAL_OFFSET_BOUNDS;

  const offsets: number[] = [];
  const current = typeof candidate.utcOffset === 'function' ? candidate.utcOffset() : null;
  if (typeof current === 'number' && Number.isFinite(current)) offsets.push(current);
  const component = candidate.zone?.component;
  if (component instanceof ICAL.Component) {
    for (const observance of component.getAllSubcomponents()) {
      for (const name of ['tzoffsetfrom', 'tzoffsetto']) {
        const offset = utcOffsetSeconds(observance.getFirstPropertyValue(name));
        if (offset !== null) offsets.push(offset);
      }
    }
  }
  if (offsets.length === 0) return ICAL_OFFSET_BOUNDS;
  return { maximum: Math.max(...offsets), minimum: Math.min(...offsets) };
}

interface ShiftAllowance {
  readonly backward: number;
  readonly forward: number;
}

function rangeShiftAllowance(
  recurrencePrototype: ParsedCalendarTime,
  exception: ParsedCalendarEvent,
): ShiftAllowance {
  const conservative = {
    backward: ICAL_MAXIMUM_RANGE_SHIFT_MS,
    forward: ICAL_MAXIMUM_RANGE_SHIFT_MS,
  };
  const recurrenceZone = (recurrencePrototype as IcalTimeLike).zone;
  const actualZone = (exception.startDate as IcalTimeLike).zone;
  if (
    recurrenceZone === ICAL.Timezone.localTimezone ||
    actualZone === ICAL.Timezone.localTimezone
  ) {
    return conservative;
  }
  const recurrenceBounds = offsetBounds(recurrencePrototype);
  const actualBounds = offsetBounds(exception.startDate);
  const recurrenceOffset = (exception.recurrenceId as IcalTimeLike).utcOffset?.();
  const actualOffset = (exception.startDate as IcalTimeLike).utcOffset?.();
  if (
    typeof recurrenceOffset !== 'number' ||
    !Number.isFinite(recurrenceOffset) ||
    typeof actualOffset !== 'number' ||
    !Number.isFinite(actualOffset)
  ) {
    return conservative;
  }
  return {
    backward: Math.max(
      0,
      (recurrenceOffset - recurrenceBounds.minimum + actualBounds.maximum - actualOffset) * 1_000,
    ),
    forward: Math.max(
      0,
      (actualOffset - actualBounds.minimum + recurrenceBounds.maximum - recurrenceOffset) * 1_000,
    ),
  };
}

function historySkippingIterator(
  event: ParsedCalendarEvent,
  descriptor: FixedIntervalDescriptor,
  skipBefore: number,
): ParsedCalendarIterator | null {
  const { rule } = descriptor;
  const startDate = event.startDate;
  if (!(rule instanceof ICAL.Recur) || !(startDate instanceof ICAL.Time)) return null;
  // ical.js counts a DST-gap time it drops as a duplicate toward COUNT.
  if (rule.count && !descriptor.utc && startDate.zone !== ICAL.Timezone.localTimezone) return null;
  const until = rule.until ? rule.until.toUnixTime() * 1_000 : Number.POSITIVE_INFINITY;
  const latest = Math.min(skipBefore - 1, until) + offsetBounds(startDate).minimum * 1_000;
  const lastIndex = Math.floor((latest - descriptor.start) / descriptor.step);
  if (!Number.isSafeInteger(lastIndex) || lastIndex < 1) return null;
  const last = startDate.clone().adjust(0, 0, 0, (lastIndex * descriptor.step) / 1_000);
  // ical.js drops local times that a DST gap maps before DTSTART; never resume from one.
  if (last.compare(startDate) < 0) return null;
  const iterator = rule.iterator(startDate);
  iterator.last = last;
  iterator.occurrence_number = lastIndex + 1;
  return {
    next: () => {
      // ical.js types omit the null that ends iteration.
      const next = iterator.next() as InstanceType<typeof ICAL.Time> | null;
      return next?.clone() ?? null;
    },
  };
}

function expandLimitedFixedInterval(
  event: ParsedCalendarEvent,
  start: Date,
  end: Date,
  limit: number,
  exceptions: readonly ParsedCalendarEvent[],
  descriptor: FixedIntervalDescriptor,
): CalendarEvent[] | null {
  const candidates: RankedOccurrence[] = [];
  const replacedIndices = new Set<number>();
  for (const exception of exceptions) {
    const recurrenceIndex = fixedIntervalRecurrenceIndex(descriptor, exception.recurrenceId);
    if (typeof recurrenceIndex !== 'number') return null;
    const recurrenceStart = exception.recurrenceId.toJSDate().getTime();
    replacedIndices.add(recurrenceIndex);
    if (isCancelled(exception)) continue;
    const actualStart = exception.startDate.toJSDate();
    if (actualStart >= start && actualStart < end) {
      insertRankedOccurrence(
        candidates,
        {
          occurrence: toCalendarEvent(exception, exception.startDate, exception.endDate, true),
          recurrenceStart,
        },
        limit,
      );
    }
  }

  const startTime = start.getTime();
  const endTime = end.getTime();
  const startDelta = startTime - descriptor.start;
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime)) return null;
  if (!Number.isSafeInteger(startDelta)) return null;

  let index = Math.max(0, Math.ceil(startDelta / descriptor.step));
  while (index <= descriptor.lastIndex) {
    const recurrenceStart = descriptor.start + index * descriptor.step;
    if (!Number.isSafeInteger(recurrenceStart)) return null;
    if (recurrenceStart >= endTime) break;

    const latestSelectedStart = candidates.at(-1)?.occurrence.start.getTime();
    if (
      candidates.length >= limit &&
      latestSelectedStart !== undefined &&
      recurrenceStart > latestSelectedStart
    ) {
      break;
    }
    if (!replacedIndices.has(index)) {
      const recurrenceEnd = recurrenceStart + descriptor.duration;
      if (!Number.isSafeInteger(recurrenceEnd)) return null;
      insertRankedOccurrence(
        candidates,
        {
          occurrence: toCalendarEvent(
            event,
            fixedTime(recurrenceStart),
            fixedTime(recurrenceEnd),
            true,
          ),
          recurrenceStart,
        },
        limit,
      );
    }
    index += 1;
  }

  return candidates.map(({ occurrence }) => occurrence);
}

function expand(
  event: ParsedCalendarEvent,
  start: Date,
  end: Date,
  limit: number,
): CalendarEvent[] {
  if (limit === 0) return [];
  if (isCancelled(event)) return [];
  if (!event.isRecurring()) {
    const occStart = calendarTimeToDate(event.startDate);
    if (occStart >= start && occStart < end) {
      return [toCalendarEvent(event, event.startDate, event.endDate, false)];
    }
    return [];
  }

  const out: CalendarEvent[] = [];
  const exceptions = Object.values(event.exceptions);
  const finiteLimit = Number.isFinite(limit);
  const descriptor = fixedIntervalDescriptor(event);
  const effectiveExceptions = descriptor
    ? exceptions.filter(
        (exception) =>
          modifiesFuture(exception) ||
          // Cancellations below match by instant, not by the ical.js recurrence key.
          (!descriptor.utc && isCancelled(exception)) ||
          fixedIntervalRecurrenceIndex(descriptor, exception.recurrenceId) !== null,
      )
    : exceptions;
  const hasRangeException = effectiveExceptions.some(modifiesFuture);
  if (finiteLimit && descriptor?.arithmetic && !hasRangeException) {
    const fixedOccurrences = expandLimitedFixedInterval(
      event,
      start,
      end,
      limit,
      effectiveExceptions,
      descriptor,
    );
    if (fixedOccurrences) return fixedOccurrences;
  }
  const cancelledRecurrences = new Set(
    effectiveExceptions
      .filter(isCancelled)
      .map((exception) => calendarTimeToDate(exception.recurrenceId).getTime()),
  );
  let backwardShift = 0;
  let forwardShift = 0;
  for (const exception of effectiveExceptions) {
    if (isCancelled(exception)) continue;
    const anchorShift =
      calendarTimeToDate(exception.recurrenceId).getTime() -
      calendarTimeToDate(exception.startDate).getTime();
    const allowance = modifiesFuture(exception)
      ? rangeShiftAllowance(event.startDate, exception)
      : { backward: 0, forward: 0 };
    backwardShift = Math.max(backwardShift, anchorShift + allowance.backward);
    forwardShift = Math.max(forwardShift, allowance.forward - anchorShift);
  }
  const iterator =
    (descriptor && historySkippingIterator(event, descriptor, start.getTime() - forwardShift)) ??
    event.iterator();
  const recurrenceEnd = end.getTime() + backwardShift;
  const selectionBoundaryReached = (recurrenceStart: number): boolean => {
    if (!finiteLimit || out.length < limit) return false;
    const latestSelectedStart = out.reduce(
      (latest, occurrence) => Math.max(latest, occurrence.start.getTime()),
      Number.NEGATIVE_INFINITY,
    );
    return recurrenceStart - backwardShift >= latestSelectedStart;
  };
  let next: ParsedCalendarTime | null;
  while ((next = iterator.next())) {
    const recurrenceStart = calendarTimeToDate(next).getTime();
    if (recurrenceStart >= recurrenceEnd || selectionBoundaryReached(recurrenceStart)) break;
    if (!cancelledRecurrences.has(recurrenceStart)) {
      const details = event.getOccurrenceDetails(next);
      if (!isCancelled(details.item)) {
        const actualStart = calendarTimeToDate(details.startDate);
        if (actualStart >= start && actualStart < end) {
          out.push(toCalendarEvent(details.item, details.startDate, details.endDate, true));
          if (out.length > limit) {
            out.sort((a, b) => a.start.getTime() - b.start.getTime());
            out.length = limit;
          }
        }
      }
    }
    if (selectionBoundaryReached(recurrenceStart)) break;
  }
  return out;
}

function validateRange(start: Date, end: Date): void {
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
    throw new RangeError('Range boundaries must be valid dates');
  }
  if (end.getTime() < start.getTime()) {
    throw new RangeError('Range end must not precede range start');
  }
}

function collectOccurrences(
  parsed: ParsedCalendar,
  start: Date,
  end: Date,
  limitPerEvent: number,
): CalendarEvent[] {
  validateRange(start, end);
  const events = parsed.vevents.flatMap((e) => expand(e, start, end, limitPerEvent));
  events.sort((a, b) => a.start.getTime() - b.start.getTime());
  return events;
}

export function occurrencesInRange(
  parsed: ParsedCalendar,
  start: Date,
  end: Date,
): CalendarEvent[] {
  return collectOccurrences(parsed, start, end, Number.POSITIVE_INFINITY);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NEXT_HORIZON_DAYS = 365;

export function upcoming(parsed: ParsedCalendar, options: UpcomingOptions = {}): CalendarEvent[] {
  const days = options.days ?? 30;
  const now = new Date();
  const end = new Date(now.getTime() + days * DAY_MS);
  return occurrencesInRange(parsed, now, end);
}

export function past(parsed: ParsedCalendar, options: PastOptions = {}): CalendarEvent[] {
  const days = options.days ?? 30;
  const now = new Date();
  const start = new Date(now.getTime() - days * DAY_MS);
  return occurrencesInRange(parsed, start, now);
}

// next() scans at most one year ahead so an unbounded RRULE stays bounded. It
// may therefore return fewer than `count` occurrences when the following one is
// further out than the horizon — a deliberate cap for the "what's coming up" use.
export function next(parsed: ParsedCalendar, count: number): CalendarEvent[] {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('count must be a non-negative safe integer');
  }
  if (count === 0) return [];
  const now = new Date();
  const horizon = new Date(now.getTime() + NEXT_HORIZON_DAYS * DAY_MS);
  return collectOccurrences(parsed, now, horizon, count).slice(0, count);
}

const HEATMAP_DEFAULT_TIME_ZONE = 'Asia/Shanghai';

// The calendar date (YYYY-MM-DD) of an instant as seen in a given IANA time
// zone. en-CA formats as an ISO-style YYYY-MM-DD string.
const civilDateFormatters = new Map<string, Intl.DateTimeFormat>();

function civilDateKey(date: Date, timeZone: string): string {
  let formatter = civilDateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    civilDateFormatters.set(timeZone, formatter);
  }
  return formatter.format(date);
}

// A UTC-midnight proxy Date for an instant's civil date in the target zone,
// used for time-zone-independent day/week arithmetic (weekday, stepping).
function civilProxy(date: Date, timeZone: string): Date {
  const [year, month, day] = civilDateKey(date, timeZone).split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    throw new RangeError('Unable to resolve a calendar date in the requested time zone');
  }
  return new Date(Date.UTC(year, month - 1, day));
}

// All-day events start at host-local midnight; reading that instant in another
// zone would move the calendar date.
function allDayCivilProxy(date: Date): Date {
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
}

function proxyKey(proxy: Date): string {
  const y = proxy.getUTCFullYear();
  const m = String(proxy.getUTCMonth() + 1).padStart(2, '0');
  const d = String(proxy.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Monday of the week containing the given UTC-midnight proxy.
function weekStartProxy(proxy: Date): Date {
  const out = new Date(proxy);
  const diff = (out.getUTCDay() + 6) % 7; // days since Monday
  out.setUTCDate(out.getUTCDate() - diff);
  return out;
}

export function heatmap(parsed: ParsedCalendar, options: HeatmapOptions): HeatmapBucket[] {
  validateRange(options.start, options.end);
  const bucket = options.bucket ?? 'day';
  const timeZone = options.timeZone ?? HEATMAP_DEFAULT_TIME_ZONE;
  const firstCivilDay = civilProxy(options.start, timeZone);
  const lastCivilDay = civilProxy(options.end, timeZone);

  // Two days of padding covers any UTC offset; the civil-day filter below drops the excess.
  const events = occurrencesInRange(
    parsed,
    new Date(options.start.getTime() - 2 * DAY_MS),
    new Date(options.end.getTime() + 2 * DAY_MS),
  );

  const counts = new Map<string, number>();
  for (const event of events) {
    const eventCivilDay = event.isAllDay
      ? allDayCivilProxy(event.start)
      : civilProxy(event.start, timeZone);
    if (eventCivilDay < firstCivilDay || eventCivilDay > lastCivilDay) continue;
    const key = proxyKey(bucket === 'week' ? weekStartProxy(eventCivilDay) : eventCivilDay);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const cursor = bucket === 'week' ? weekStartProxy(firstCivilDay) : new Date(firstCivilDay);
  const last = bucket === 'week' ? weekStartProxy(lastCivilDay) : lastCivilDay;

  const buckets: HeatmapBucket[] = [];
  while (cursor <= last) {
    const key = proxyKey(cursor);
    buckets.push({ date: key, count: counts.get(key) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + (bucket === 'week' ? 7 : 1));
  }
  return buckets;
}
