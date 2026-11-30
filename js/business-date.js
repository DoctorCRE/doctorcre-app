export const BUSINESS_TIME_ZONE = 'America/Chicago';
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year:'numeric', month:'2-digit', day:'2-digit' });

const zoneName = (date, timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
  .formatToParts(date).find(part => part.type === 'timeZoneName')?.value;

/** A clock time. Both partners work in Central, so only a time shown in another zone names its zone. */
export const meetingTime = (value, timeZone, { date = false } = {}) => {
  const instant = new Date(value);
  return new Intl.DateTimeFormat('en-US', {
    timeZone, ...(date ? { month: 'short', day: 'numeric' } : {}), hour: 'numeric', minute: '2-digit', hour12: true,
    ...(zoneName(instant, timeZone) === zoneName(instant, BUSINESS_TIME_ZONE) ? {} : { timeZoneName: 'short' }),
  }).format(instant);
};

export function businessDay(now = new Date()) {
  const parts = Object.fromEntries(dayFormat.formatToParts(now).map(({type,value}) => [type,value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function overnightCutoff(now = new Date()) {
  const previous = new Date(`${businessDay(now)}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const target = new Date(`${previous.toISOString().slice(0,10)}T17:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' }).formatToParts(target);
  const values = Object.fromEntries(parts.map(({type,value}) => [type,value]));
  const wall = Date.parse(`${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}Z`);
  return new Date(target.valueOf() + target.valueOf() - wall).toISOString();
}

const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const months = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const utcDay = day => new Date(`${day}T00:00:00Z`);
const dateOnly = date => date.toISOString().slice(0, 10);
const weekIndex = day => (utcDay(day).getUTCDay() + 6) % 7;
const nameIndex = (names, value) => names.findIndex(name => value === name || value === name.slice(0, 3));

function daysAfter(day, count) {
  const date = utcDay(day);
  date.setUTCDate(date.getUTCDate() + count);
  return dateOnly(date);
}

export function businessDateChoices(now = new Date()) {
  const today = businessDay(now);
  const end = utcDay(today);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return [
    { label: 'Today', day: today },
    { label: 'Tomorrow', day: daysAfter(today, 1) },
    { label: 'Next Monday', day: daysAfter(today, 7 - weekIndex(today)) },
    { label: 'In 2 weeks', day: daysAfter(today, 14) },
    { label: 'End of month', day: dateOnly(end) },
  ];
}

function validDay(day) {
  const date = utcDay(day);
  return !day.startsWith('0000-') && Number.isFinite(date.getTime()) && dateOnly(date) === day;
}

function namedDay(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

export function parseBusinessDate(text, now = new Date()) {
  const value = text.trim().toLowerCase();
  if (!value) return { status: 'empty' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return validDay(value) ? { status: 'ready', day: value } : { status: 'invalid' };
  }

  const today = businessDay(now);
  const weekday = nameIndex(weekdays, value);
  if (weekday >= 0) {
    const remaining = weekday - weekIndex(today);
    return remaining > 0
      ? { status: 'ready', day: daysAfter(today, remaining) }
      : { status: 'ambiguous', needs: 'date' };
  }

  const name = /^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(value);
  if (name) {
    const [, monthName, number, year] = name;
    const month = nameIndex(months, monthName) + 1;
    const day = namedDay(year ?? today.slice(0, 4), month, number);
    if (!validDay(day)) {
      return !year && validDay(namedDay('2000', month, number))
        ? { status: 'ambiguous', needs: 'year' }
        : { status: 'invalid' };
    }
    return !year && day < today ? { status: 'ambiguous', needs: 'year' } : { status: 'ready', day };
  }

  const numeric = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2}|\d{4}))?$/.exec(value);
  if (numeric) {
    const [, first, second] = numeric;
    if (validDay(namedDay('2000', Number(first), second)) || validDay(namedDay('2000', Number(second), first))) {
      return { status: 'ambiguous', needs: 'date' };
    }
  }
  return { status: 'invalid' };
}
