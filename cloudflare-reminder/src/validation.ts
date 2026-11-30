import { fromJalali } from './calendar';
export function validateEvent(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('اطلاعات مناسبت معتبر نیست.');
  const x = value as Record<string, unknown>;
  if (typeof x.title !== 'string' || !x.title.trim() || x.title.trim().length > 120 || typeof x.category !== 'string' || x.category.length > 60 || (x.description != null && (typeof x.description !== 'string' || x.description.length > 500)) || (x.personId != null && (!Number.isInteger(x.personId) || Number(x.personId) < 1))) throw new Error('اطلاعات مناسبت معتبر نیست.');
  if (![x.year,x.month,x.day].every(Number.isInteger)) throw new Error('تاریخ شمسی معتبر نیست.');
  let date: string; try { date = fromJalali(x.year as number,x.month as number,x.day as number); } catch { throw new Error('تاریخ شمسی معتبر نیست.'); }
  return { title:x.title.trim(), category:x.category.trim(), description:typeof x.description === 'string' ? x.description.trim() : '', personId:x.personId as number | null, annual:true, remindersEnabled:true, date };
}
