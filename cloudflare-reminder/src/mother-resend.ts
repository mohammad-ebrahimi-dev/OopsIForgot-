import { tehranDate } from './calendar';
import { processPublic } from './public-occasions';
import type { Env } from './types';

const target="d.occasion='mother' AND d.occurrence_year=1448 AND d.occurrence_date='2026-11-30' AND d.days_before=0";
const original=`${target} AND d.status='sent' AND u.is_active=1 AND u.email IS NOT NULL AND length(trim(u.email))>0 AND d.recipient=u.email`;

export async function previewMotherResend(env:Env) {
  const fixed=(await env.DB.prepare(`SELECT d.user_id AS id FROM mother_resend_deliveries d WHERE ${target} ORDER BY d.user_id`).all<{id:number}>()).results;
  const candidates=fixed.length ? fixed : (await env.DB.prepare(`SELECT DISTINCT d.user_id AS id FROM public_deliveries d JOIN users u ON u.id=d.user_id WHERE ${original} ORDER BY d.user_id`).all<{id:number}>()).results;
  const statuses=(await env.DB.prepare(`SELECT d.status,COUNT(*) AS count FROM mother_resend_deliveries d WHERE ${target} GROUP BY d.status ORDER BY d.status`).all<{status:string;count:number}>()).results;
  const next=await env.DB.prepare(`SELECT MIN(CASE WHEN d.status='pending' THEN d.next_attempt_at WHEN d.status='processing' THEN d.lease_until END) AS next_at FROM mother_resend_deliveries d JOIN users u ON u.id=d.user_id WHERE ${target} AND u.is_active=1 AND EXISTS (SELECT 1 FROM public_deliveries o WHERE o.user_id=d.user_id AND o.occasion='mother' AND o.occurrence_year=1448 AND o.occurrence_date='2026-11-30' AND o.days_before=0 AND o.status='sent' AND o.recipient=d.recipient)`).first<{next_at:string|null}>();
  return {fixed:fixed.length>0,count:candidates.length,recipientIds:candidates.map(x=>x.id),statuses,nextAttemptAt:next?.next_at ?? null};
}

export async function sendMotherResend(env:Env, value:unknown, now=new Date()) {
  if (!value || typeof value!=='object') return {status:400,error:'درخواست نامعتبر است.'};
  const data=value as {confirm?:unknown;recipientIds?:unknown};
  if(data.confirm!=='mother-resend-2026-11-30' || !Array.isArray(data.recipientIds) || data.recipientIds.length===0 || data.recipientIds.length>10000 || !data.recipientIds.every(x=>Number.isSafeInteger(x)&&x>0) || new Set(data.recipientIds).size!==data.recipientIds.length) return {status:400,error:'تأیید و شناسه‌های پیش‌نمایش لازم است.'};
  if (!env.EMAIL_API_TOKEN || !env.EMAIL_FROM) return {status:503,error:'تنظیمات ایمیل کامل نیست.'};
  const preview=await previewMotherResend(env), ids=[...data.recipientIds].sort((a,b)=>a-b);
  if (JSON.stringify(ids)!==JSON.stringify(preview.recipientIds)) return {status:409,error:'گیرندگان تغییر کرده‌اند؛ پیش‌نمایش را دوباره بررسی کنید.'};
  if(!preview.fixed) {
    if(tehranDate(now)!=='2026-11-30') return {status:409,error:'شروع ارسال فقط در روز مناسبت مجاز است.'};
    const marks=ids.map(()=>'?').join(','), stamp=now.toISOString();
    await env.DB.prepare(`INSERT OR IGNORE INTO mother_resend_deliveries(user_id,occasion,occurrence_year,occurrence_date,days_before,due_at,next_attempt_at,idempotency_key,recipient) SELECT d.user_id,'mother',1448,'2026-11-30',0,?,?,'public-resend-mother-1448-2026-11-30-on-day-1-' || d.user_id,d.recipient FROM public_deliveries d JOIN users u ON u.id=d.user_id WHERE ${original} AND d.user_id IN (${marks}) AND NOT EXISTS (SELECT 1 FROM mother_resend_deliveries)`).bind(stamp,stamp,...ids).run();
    const after=await previewMotherResend(env);
    if (!after.fixed || JSON.stringify(ids)!==JSON.stringify(after.recipientIds)) return {status:409,error:'گیرندگان تغییر کرده‌اند؛ وضعیت را بررسی کنید.'};
  }
  await processPublic(env,1,undefined,undefined,'mother_resend');
  return {status:200,...await previewMotherResend(env)};
}
