export function nyDate(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function weekday(ymd: string): number {
  const [year, month, day] = ymd.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function nextWeekday(ymd: string): string {
  let date = addCalendarDays(ymd, 1);
  while (weekday(date) === 0 || weekday(date) === 6) date = addCalendarDays(date, 1);
  return date;
}

export function previousWeekday(ymd: string): string {
  let date = addCalendarDays(ymd, -1);
  while (weekday(date) === 0 || weekday(date) === 6) date = addCalendarDays(date, -1);
  return date;
}

export function addCalendarDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day));
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}
