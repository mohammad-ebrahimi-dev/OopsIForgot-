import { addDays, tehranDate } from './calendar';
import { DeliveryError, EmailProvider, nextRetryMs, type DeliveryProvider } from './reminders';
import type { Env } from './types';
import { occasionColor, renderEmail } from './email-template';

const occasions = {
  mother: 'زن و مادر', daughter: 'دختر', international_women: 'جهانی زن', international_girl: 'جهانی دختر'
} as const;
type Occasion = keyof typeof occasions;

// Match Gregorian dates against the ICU Umm al-Qura calendar, without assuming
// that a lunar year coincides with a Gregorian year.
const hijri = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {timeZone:'UTC',year:'numeric',month:'numeric',day:'numeric'});
function publicDueAt(date:string):string {
  const [year,month,day]=date.split('-').map(Number), local=Date.UTC(year,month-1,day,9);
  const formatter=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  let utc=local;
  for (let i=0;i<3;i++) {
    const parts=formatter.formatToParts(new Date(utc)), part=(type:string)=>Number(parts.find(p=>p.type===type)?.value);
    const observed=Date.UTC(part('year'),part('month')-1,part('day'),part('hour'),part('minute'));
    utc+=local-observed;
  }
  return new Date(utc).toISOString();
}
export function publicOccasions(date: string): {occasion:Occasion; year:number}[] {
  const [year,month,day] = date.split('-').map(Number);
  const parts = hijri.formatToParts(new Date(`${date}T12:00:00Z`));
  const part = (type:string) => Number(parts.find(p=>p.type===type)?.value);
  const result: {occasion:Occasion; year:number}[] = [];
  if (month===3 && day===8) result.push({occasion:'international_women',year});
  if (month===10 && day===11) result.push({occasion:'international_girl',year});
  if (part('month')===6 && part('day')===20) result.push({occasion:'mother',year:part('year')});
  if (part('month')===11 && part('day')===1) result.push({occasion:'daughter',year:part('year')});
  return result;
}

export async function schedulePublic(env:Env, now = new Date()) {
  const today=tehranDate(now);
  for (let age=0; age<=7; age++) {
  const sendDate=addDays(today,-age);
  for (const offset of [0,1]) {
    const occurrenceDate=addDays(sendDate,offset);
    for (const item of publicOccasions(occurrenceDate)) {
      const due=publicDueAt(sendDate);
      await env.DB.prepare("INSERT OR IGNORE INTO public_deliveries(user_id,occasion,occurrence_year,occurrence_date,days_before,due_at,next_attempt_at,idempotency_key,recipient) SELECT id,?,?,?,?,?,?, 'public-' || id || '-' || ? || '-' || ? || '-' || ?,email FROM users WHERE is_active=1 AND email IS NOT NULL AND length(trim(email))>0 AND datetime(created_at)<=datetime(?)")
        .bind(item.occasion,item.year,occurrenceDate,offset,due,due,item.occasion,item.year,offset,due).run();
    }
  }
  }
}

export function publicMessage(occasion:Occasion, offset:number) {
  const name=occasions[occasion];
  return offset===1 ? {
    subject:`راستی، فردا روز ${name}ه 🌸`,
    text:`راستی! 🌸\n\nفردا روز ${name}ه!\n\nاگه کسی رو داری که دوست داری این روز رو بهش تبریک بگی، از الان به فکرش باش که یادت نره ❤️\n\n— آخ یادم رفت!`
  } : {
    subject:`یادت نره! امروز روز ${name}ه ❤️`,
    text:`هی! یادت نره 😄\n\nامروز روز ${name}ه!\n\nاگه هنوز به کسی تبریک نگفتی، الان وقتشه. یه پیام یا یه تماس کوچیک می‌تونه کلی خوشحالش کنه ❤️\n\n— آخ یادم رفت!`
  };
}

type PublicRow = {id:number;occasion:Occasion;days_before:number;recipient:string;idempotency_key:string};
export async function processPublic(env:Env, limit:number, now?:Date, provider:DeliveryProvider = new EmailProvider(env.EMAIL_API_TOKEN || ''), queue:'normal'|'mother_resend'='normal') {
  if (limit<=0) return;
  const clock=()=>now ?? new Date(), stamp=clock().toISOString();
  const table=queue==='mother_resend'?'mother_resend_deliveries':'public_deliveries', lockTable=queue==='mother_resend'?'mother_resend_lock':'public_queue_lock';
  const lock=crypto.randomUUID();
  const acquired=await env.DB.prepare(`INSERT INTO ${lockTable}(id,token,lease_until) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until WHERE ${lockTable}.lease_until<=? RETURNING token`).bind(lock,new Date(clock().getTime()+7*60000).toISOString(),stamp).first();
  if (!acquired) return;
  try {
  const filter=queue==='mother_resend'?" AND d.occasion='mother' AND d.occurrence_year=1448 AND d.occurrence_date='2026-11-30' AND d.days_before=0 AND EXISTS (SELECT 1 FROM public_deliveries original WHERE original.user_id=d.user_id AND original.occasion='mother' AND original.occurrence_year=1448 AND original.occurrence_date='2026-11-30' AND original.days_before=0 AND original.status='sent' AND original.recipient=d.recipient)":'';
  const rows=await env.DB.prepare(`SELECT d.* FROM ${table} d JOIN users u ON u.id=d.user_id WHERE u.is_active=1${filter} AND ((d.status='pending' AND d.next_attempt_at<=?) OR (d.status='processing' AND d.lease_until<=?)) ORDER BY d.next_attempt_at,d.id LIMIT ?`).bind(stamp,stamp,limit).all<PublicRow>();
  for (const row of rows.results) {
    const at=clock(), current=at.toISOString(), token=crypto.randomUUID();
    const message=publicMessage(row.occasion,row.days_before);
    const plain=message.text.replace(/\s*🌸/gu,''), subject=message.subject.replace(/\s*🌸/gu,'');
    const html=renderEmail({title:`روز ${occasions[row.occasion]}`,text:plain.replace(/\n\n— آخ یادم رفت!$/,''),color:occasionColor(`public-${row.occasion}`)});
    const claim=await env.DB.prepare(`UPDATE ${table} SET status='processing',lease_token=?,lease_until=?,payload_html=CASE WHEN first_attempt_at IS NULL THEN ? ELSE payload_html END,first_attempt_at=COALESCE(first_attempt_at,?) WHERE id=? AND ((status='pending' AND next_attempt_at<=?) OR (status='processing' AND lease_until<=?)) RETURNING attempts,first_attempt_at,payload_html`).bind(token,new Date(at.getTime()+300000).toISOString(),html,current,row.id,current,current).first<{attempts:number;first_attempt_at:string;payload_html:string|null}>();
    if (!claim) continue;
    if (at.getTime()-Date.parse(claim.first_attempt_at)>=23*3600000) {
      await env.DB.prepare(`UPDATE ${table} SET status='uncertain',last_error='idempotency_window_expired',lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?`).bind(row.id,token).run();
      continue;
    }
    let failure:DeliveryError|null=null;
    try { await provider.send({to:row.recipient,from:env.EMAIL_FROM || '',subject:claim.payload_html ? subject : message.subject,text:claim.payload_html ? plain : message.text,...(claim.payload_html ? {html:claim.payload_html} : {}),key:row.idempotency_key}); }
    catch (e) { failure=e instanceof DeliveryError ? e : new DeliveryError('temporary','provider_error'); }
    const attempt=claim.attempts+(failure?.code==='http_429'?0:1), completed=clock();
    const status=!failure?'sent':failure.kind==='configuration'?'blocked':failure.kind==='permanent'||attempt>=6?'failed':'pending';
    await env.DB.prepare(`UPDATE ${table} SET status=?,attempts=?,next_attempt_at=?,last_error=?,sent_at=?,lease_token=NULL,lease_until=NULL WHERE id=? AND status='processing' AND lease_token=?`).bind(status,attempt,new Date(completed.getTime()+Math.max(nextRetryMs(attempt),failure?.retryAfterMs ?? 0)).toISOString(),failure?.code ?? null,failure?null:completed.toISOString(),row.id,token).run();
    if (!now) await new Promise(resolve=>setTimeout(resolve,1100));
  }
  } finally { await env.DB.prepare(`DELETE FROM ${lockTable} WHERE id=1 AND token=?`).bind(lock).run(); }
}
