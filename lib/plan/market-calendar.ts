import { addCalendarDays, weekday } from './dates';

export type MarketCalendar = 'CME_Equity' | 'NYSE';

const RTH_OPEN = 9 * 60 + 30;
const RTH_CLOSE = 16 * 60;
const HALF_CLOSE = 13 * 60;

/** NYSE full closes. */
const NYSE_CLOSED = new Set([
  '2025-01-01', '2025-01-09', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26', '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

/** NYSE early closes at 13:00 ET. */
const NYSE_HALF = new Set([
  '2025-07-03', '2025-11-28', '2025-12-24',
  '2026-11-27', '2026-12-24',
  '2027-11-26',
]);

/** CME equity-index dates with no cash session. */
const CME_CLOSED = new Set([
  '2025-01-01', '2025-01-09', '2025-04-18', '2025-12-25',
  '2026-01-01', '2026-04-03', '2026-12-25',
  '2027-01-01', '2027-03-26', '2027-12-24',
]);

/**
 * CME equity-index early halts at 13:00 ET.
 * NYSE holidays that are not full CME closures still trade a half day.
 */
const CME_HALF = new Set([
  '2025-01-20', '2025-02-17', '2025-05-26', '2025-06-19', '2025-07-03', '2025-07-04', '2025-09-01', '2025-11-27', '2025-11-28', '2025-12-24',
  '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-11-27', '2026-12-24',
  '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-11-26',
]);

function weekend(date: string) {
  const day = weekday(date);
  return day === 0 || day === 6;
}

export function isSession(calendar: MarketCalendar, date: string) {
  if (weekend(date)) return false;
  if (calendar === 'NYSE') return !NYSE_CLOSED.has(date);
  return !CME_CLOSED.has(date);
}

export function isHalfDay(calendar: MarketCalendar, date: string) {
  if (!isSession(calendar, date)) return false;
  return calendar === 'NYSE' ? NYSE_HALF.has(date) : CME_HALF.has(date);
}

export function sessionCloseMinute(calendar: MarketCalendar, date: string) {
  return isHalfDay(calendar, date) ? HALF_CLOSE : RTH_CLOSE;
}

export function sessionOpenMinute() {
  return RTH_OPEN;
}

export function previousSession(calendar: MarketCalendar, date: string) {
  let cursor = addCalendarDays(date, -1);
  for (let i = 0; i < 15; i++) {
    if (isSession(calendar, cursor)) return cursor;
    cursor = addCalendarDays(cursor, -1);
  }
  return null;
}

export function nextSession(calendar: MarketCalendar, date: string) {
  let cursor = date;
  for (let i = 0; i < 15; i++) {
    if (isSession(calendar, cursor)) return cursor;
    cursor = addCalendarDays(cursor, 1);
  }
  return null;
}

/** Last completed session. A holiday or weekend uses the prior actual session. */
export function lastCompletedSession(calendar: MarketCalendar, date: string, minutes: number) {
  if (isSession(calendar, date) && minutes >= sessionCloseMinute(calendar, date)) return date;
  return previousSession(calendar, date);
}

export function sessionInProgress(calendar: MarketCalendar, date: string, minutes: number) {
  return isSession(calendar, date) && minutes >= RTH_OPEN && minutes < sessionCloseMinute(calendar, date);
}
