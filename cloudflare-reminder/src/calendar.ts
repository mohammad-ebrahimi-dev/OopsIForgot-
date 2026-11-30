import { toJalaali, toGregorian, jalaaliMonthLength, isValidJalaaliDate } from 'jalaali-js';

export const pad = (n: number) => String(n).padStart(2, '0');
export function fromJalali(y: number, m: number, d: number): string {
  if (!isValidJalaaliDate(y, m, d) || y < 1200 || y > 1600) throw new Error('invalid date');
  const g = toGregorian(y, m, d); return `${g.gy}-${pad(g.gm)}-${pad(g.gd)}`;
}
export function toJalali(date: string) { const [y,m,d] = date.split('-').map(Number); return toJalaali(y,m,d); }
export function addDays(date: string, n: number): string { const [y,m,d] = date.split('-').map(Number); const x = new Date(Date.UTC(y,m-1,d+n)); return x.toISOString().slice(0,10); }
export function occurrence(date: string, annual: boolean, year: number): string | null {
  const j = toJalali(date); if (!annual) return year === j.jy ? date : null;
  if (year < j.jy) return null;
  return fromJalali(year, j.jm, Math.min(j.jd, jalaaliMonthLength(year,j.jm)));
}
export function tehranDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Tehran', year:'numeric', month:'2-digit', day:'2-digit'}).formatToParts(now);
  const get = (k: string) => parts.find(p => p.type === k)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
// Convert 00:05 local time to UTC using the timezone database, including historical offsets.
export function tehranDueAt(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const local = Date.UTC(year, month - 1, day, 0, 5);
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  let utc = local;
  for (let i = 0; i < 3; i++) {
    const parts = formatter.formatToParts(new Date(utc));
    const part = (type: string) => Number(parts.find(p => p.type === type)!.value);
    const observed = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
    const correction = local - observed;
    if (correction === 0) return new Date(utc).toISOString();
    utc += correction;
  }
  // Historical DST transitions can skip 00:05. Use the first valid minute on
  // that local day after the gap rather than losing the whole scheduler run.
  for (let candidate = local - 6 * 3600000; candidate <= local + 6 * 3600000; candidate += 60000) {
    const parts = formatter.formatToParts(new Date(candidate));
    const part = (type: string) => Number(parts.find(p => p.type === type)!.value);
    if (part('year') === year && part('month') === month && part('day') === day && part('hour') * 60 + part('minute') >= 5) return new Date(candidate).toISOString();
  }
  throw new Error('Tehran local time cannot be resolved');
}
