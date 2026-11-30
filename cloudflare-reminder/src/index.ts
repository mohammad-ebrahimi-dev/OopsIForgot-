import type { Env, EventRow } from './types';
import { authRoute, session } from './auth';
import { validateEvent } from './validation';
import { toJalali, occurrence } from './calendar';
import { scheduleReminders, processQueue, EmailProvider, DeliveryError, alertAdmin } from './reminders';
import { schedulePublic, processPublic } from './public-occasions';
import { previewMotherResend, sendMotherResend } from './mother-resend';
const json = (data: unknown, status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function api(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.headers.get('Origin') !== env.APP_ORIGIN) return json({error:'درخواست نامعتبر است.'},403);
  const sub = await session(request,env); if (!sub) return json({error:'ابتدا وارد شوید.'},401);
  const user = await env.DB.prepare('SELECT id FROM users WHERE google_sub=?').bind(sub).first<{id:number}>(); if (!user) return json({error:'ابتدا وارد شوید.'},401);
  if (url.pathname === '/api/session') return json({authenticated:true});
  if (url.pathname === '/api/admin/mother-resend') {
    if (request.method==='GET') return json(await previewMotherResend(env));
    if (request.method==='POST') {
      let body:unknown;try { body=await request.json(); } catch { return json({error:'درخواست نامعتبر است.'},400); }
      const result=await sendMotherResend(env,body);return json(result,result.status);
    }
    return json({error:'یافت نشد.'},404);
  }
  if (url.pathname === '/api/email/test' && request.method === 'POST') {
    try {
      await new EmailProvider(env.EMAIL_API_TOKEN || '').send({
        from: env.EMAIL_FROM || '', to: env.EMAIL_TO || '',
        subject: 'آزمایش ارسال ایمیل', text: 'این یک ایمیل آزمایشی از برنامهٔ آخ یادم رفت است.',
        key: `test-email-${crypto.randomUUID()}`
      });
      return json({ok:true, message:'درخواست ایمیل آزمایشی توسط سرویس ارسال پذیرفته شد.'});
    } catch (error) {
      if (error instanceof DeliveryError && error.kind === 'configuration') return json({error:'تنظیمات سرویس ایمیل را بررسی کنید.'},503);
      if (error instanceof DeliveryError && error.kind === 'temporary') return json({error:'سرویس ایمیل موقتاً در دسترس نیست. دوباره تلاش کنید.'},503);
      return json({error:'ارسال ایمیل آزمایشی انجام نشد.'},502);
    }
  }
  if (url.pathname === '/api/people' && request.method === 'GET') return json((await env.DB.prepare('SELECT id,name FROM people WHERE user_id=? ORDER BY name').bind(user.id).all()).results);
  if (url.pathname === '/api/people' && request.method === 'POST') { const x = await request.json() as {name?:unknown}; if (typeof x.name !== 'string' || !x.name.trim() || x.name.trim().length > 120) return json({error:'نام معتبر وارد کنید.'},400); await env.DB.prepare('INSERT INTO people(user_id,name) VALUES(?,?)').bind(user.id,x.name.trim()).run(); return json({ok:true},201); }
  if (url.pathname === '/api/events' && request.method === 'GET') { const rows = (await env.DB.prepare('SELECT * FROM events WHERE user_id=? ORDER BY event_date').bind(user.id).all<EventRow>()).results; return json(rows.map(x => ({...x,jalali:toJalali(x.event_date)}))); }
  const match = url.pathname.match(/^\/api\/events\/(\d+)$/), id = match ? Number(match[1]) : null;
  if (id && request.method === 'DELETE') { const r = await env.DB.prepare('DELETE FROM events WHERE id=? AND user_id=?').bind(id,user.id).run(); return r.meta.changes ? new Response(null,{status:204}) : json({error:'یافت نشد.'},404); }
  if ((url.pathname === '/api/events' && request.method === 'POST') || (id && request.method === 'PUT')) {
    let x; try { x = validateEvent(await request.json()); } catch (e) { return json({error:e instanceof Error ? e.message : 'اطلاعات معتبر نیست.'},400); }
    if (x.personId && !await env.DB.prepare('SELECT id FROM people WHERE id=? AND user_id=?').bind(x.personId,user.id).first()) return json({error:'شخص انتخاب‌شده وجود ندارد.'},400);
    if (id) {
      const old = await env.DB.prepare('SELECT * FROM events WHERE id=? AND user_id=?').bind(id,user.id).first<EventRow>();
      if (!old) return json({error:'یافت نشد.'},404);
      const statements = [env.DB.prepare('UPDATE events SET title=?,event_date=?,description=?,category=?,person_id=?,annual=?,reminders_enabled=? WHERE id=? AND user_id=?').bind(x.title,x.date,x.description,x.category,x.personId,x.annual?1:0,x.remindersEnabled?1:0,id,user.id)];
      if (old.event_date !== x.date || Boolean(old.annual) !== x.annual || Boolean(old.reminders_enabled) !== x.remindersEnabled) {
        const pending = (await env.DB.prepare("SELECT id,occurrence_date,occurrence_year FROM reminder_deliveries_v2 WHERE event_id=? AND status IN ('pending','processing','failed','blocked')").bind(id).all<{id:number;occurrence_date:string;occurrence_year:number}>()).results;
        for (const row of pending) if (!x.remindersEnabled || occurrence(x.date,x.annual,row.occurrence_year) !== row.occurrence_date)
          statements.push(env.DB.prepare("UPDATE reminder_deliveries_v2 SET status=CASE WHEN status='processing' THEN 'uncertain' ELSE 'cancelled' END, last_error='event_changed', lease_token=NULL, lease_until=NULL WHERE id=? AND event_id=? AND status IN ('pending','processing','failed','blocked')").bind(row.id,id));
      }
      const results = await env.DB.batch(statements); if (results[0].meta.changes) await scheduleReminders(env,new Date(),id); return results[0].meta.changes ? json({ok:true}) : json({error:'یافت نشد.'},404);
    }
    const created = await env.DB.prepare('INSERT INTO events(user_id,title,event_date,description,category,person_id,annual,reminders_enabled) SELECT ?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM events WHERE user_id=?)<5').bind(user.id,x.title,x.date,x.description,x.category,x.personId,x.annual?1:0,x.remindersEnabled?1:0,user.id).run(); if (!created.meta.changes) return json({error:'?????? ? ?????? ????????? ??? ????.'},409); await scheduleReminders(env,new Date(),Number(created.meta.last_row_id)); return json({ok:true},201);
  }
  return json({error:'یافت نشد.'},404);
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> { try { const p = new URL(request.url).pathname; if (p.startsWith('/auth/')) { if (request.method === 'POST' && request.headers.get('Origin') !== env.APP_ORIGIN) return new Response(null,{status:403}); return await authRoute(request,env); } if (p.startsWith('/api/')) return await api(request,env); return await env.ASSETS.fetch(request); } catch { console.error('request_failed'); return json({error:'خطایی رخ داد. دوباره تلاش کنید.'},500); } },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const task = controller.cron === '35 20 * * *' ? scheduleReminders(env) : controller.cron === '*/5 * * * *' ? processQueue(env) : controller.cron === '30 5 * * *' || controller.cron === '2-59/5 * * * *' ? (async () => { await schedulePublic(env); await processPublic(env,10); })() : null;
    if (task) ctx.waitUntil(task.catch(async () => { await alertAdmin(env, 'cron_failure', '????? ????????? ?? ?????? ?? ?? ???? ????????? ????? ??.'); }));
  }
};
