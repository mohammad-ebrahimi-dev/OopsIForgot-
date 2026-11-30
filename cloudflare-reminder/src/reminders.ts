import { addDays, occurrence, tehranDate, tehranDueAt, toJalali } from './calendar';
import type { Env, EventRow } from './types';
import { occasionColor, renderEmail } from './email-template';

export type FailureKind = 'temporary' | 'permanent' | 'configuration';
export class DeliveryError extends Error { constructor(public kind: FailureKind, public code: string, public retryAfterMs = 0) { super(code); } }
export interface DeliveryProvider { send(message: {to:string; from:string; subject:string; text:string; key:string; html?:string}): Promise<void> }
export class EmailProvider implements DeliveryProvider {
  constructor(private token: string) {}
  async send(m: {to:string; from:string; subject:string; text:string; key:string; html?:string}) {
    if (!this.token || !m.to || !m.from) throw new DeliveryError('configuration','email_not_configured');
    let r: Response;
    try { r = await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(30000),headers:{Authorization:`Bearer ${this.token}`,'Content-Type':'application/json','Idempotency-Key':m.key},body:JSON.stringify({from:m.from,to:[m.to],subject:m.subject,text:m.text,...(m.html ? {html:m.html} : {})})}); }
    catch { throw new DeliveryError('temporary','network_error'); }
    if (r.ok) { const data = await r.json().catch(() => null) as {id?:unknown}|null; if (typeof data?.id === 'string' && data.id) return; throw new DeliveryError('temporary','invalid_provider_response'); }
    if (r.status === 429) throw new DeliveryError('temporary','http_429',Math.max(0,Number(r.headers.get('retry-after')) || 0)*1000);
    if (r.status >= 500) throw new DeliveryError('temporary',`http_${r.status}`);
    if (r.status === 409) {
      const body = await r.json().catch(() => ({})) as {name?:string};
      throw new DeliveryError(body.name === 'concurrent_idempotent_requests' ? 'temporary' : 'permanent', 'provider_conflict');
    }
    if (r.status === 401 || r.status === 403) throw new DeliveryError('configuration',`http_${r.status}`);
    throw new DeliveryError('permanent',`http_${r.status}`);
  }
}

// Claiming a slot is atomic across Worker instances; neither provider errors nor
// database errors in the alert path may interfere with reminder delivery.
export async function alertAdmin(env: Env, kind: 'delivery_failed' | 'email_configuration' | 'cron_failure', description: string, deliveryId?: number, eventId?: number, now = new Date()) {
  const stamp = now.toISOString();
  const key = kind === 'delivery_failed' ? `${kind}:${deliveryId}` : kind;
  console.error(JSON.stringify({type:kind,time:stamp,deliveryId,eventId,description}));
  try {
    const recent = new Date(now.getTime() - 5 * 60000).toISOString();
    const dedup = new Date(now.getTime() - 3600000).toISOString();
    const claim = await env.DB.prepare("INSERT INTO admin_alerts(alert_key,last_alert_at) SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM admin_alerts WHERE last_alert_at>?) ON CONFLICT(alert_key) DO UPDATE SET last_alert_at=excluded.last_alert_at WHERE admin_alerts.last_alert_at<=? RETURNING alert_key").bind(key,stamp,recent,dedup).first<{alert_key:string}>();
    if (!claim) return;
    await new EmailProvider(env.EMAIL_API_TOKEN || '').send({to:env.ADMIN_ALERT_EMAIL || '',from:env.EMAIL_FROM || '',subject:'????? ?????? ???????',text:`????: ${stamp}\n???: ${kind}\n${deliveryId == null ? '' : `????? Delivery: ${deliveryId}\n`}${eventId == null ? '' : `????? ??????: ${eventId}\n`}${description}`,key:`admin-alert-${crypto.randomUUID()}`});
  } catch { console.error(JSON.stringify({type:'admin_alert_failed',time:stamp})); }
}

export const nextRetryMs = (attempts: number) => Math.min(24 * 3600000, 60000 * 2 ** Math.min(Math.max(attempts - 1,0), 10));
const RECOVERY_DAYS = 7;
const MAX_PER_RUN = 10;
const LEASE_MS = 5 * 60000;
const IDEMPOTENCY_WINDOW_MS = 23 * 3600000;

export function messageFor(title: string, description: string | null, date: string, today: string): string {
  void today;
  const j = toJalali(date); const when = `${j.jy}/${String(j.jm).padStart(2,'0')}/${String(j.jd).padStart(2,'0')}`;
  // A retry may cross the occurrence date. An absolute date remains true for the
  // entire idempotency window while keeping the provider payload unchanged.
  return `یادآوری: ${title}\nتاریخ مناسبت: ${when}${description ? '\n'+description : ''}`;
}

// Called daily and after event changes. Overdue items up to seven days are sent;
// older items (within the one-year lookback) are recorded as expired.
export async function scheduleReminders(env: Env, now = new Date(), eventId?: number) {
  const today = tehranDate(now), yearNow = toJalali(today).jy;
  await env.DB.prepare("INSERT OR IGNORE INTO event_keys(event_id,stable_id) SELECT id,lower(hex(randomblob(16))) FROM events WHERE (? IS NULL OR id=?)").bind(eventId ?? null,eventId ?? null).run();
  const events = (await env.DB.prepare('SELECT e.*,k.stable_id FROM events e JOIN event_keys k ON k.event_id=e.id WHERE e.reminders_enabled=1 AND (? IS NULL OR e.id=?)').bind(eventId ?? null,eventId ?? null).all<EventRow & {stable_id:string}>()).results;
  const inserts: D1PreparedStatement[] = [];
  for (const event of events) if (tehranDate(new Date(event.created_at.replace(' ','T')+'Z')) < addDays(today,-365))
    inserts.push(env.DB.prepare("INSERT INTO reminder_recovery_gaps(event_id,before_date,observed_at) VALUES(?,?,?) ON CONFLICT(event_id) DO UPDATE SET before_date=excluded.before_date,observed_at=excluded.observed_at").bind(event.id,addDays(today,-365),now.toISOString()));
  for (const event of events) for (const year of [yearNow-1,yearNow,yearNow+1]) {
    const date = occurrence(event.event_date, Boolean(event.annual), year); if (!date) continue;
    for (const offset of [7,2]) {
      const due = addDays(date,-offset);
      if (due < addDays(today,-365) || due < tehranDate(new Date(event.created_at.replace(' ','T')+'Z'))) continue;
      const key = `occasion-${event.stable_id}-${date}-${offset}-email`;
      const dueAt = tehranDueAt(due);
      inserts.push(env.DB.prepare("INSERT INTO reminder_deliveries_v2(event_id,occurrence_date,occurrence_year,days_before,channel,due_at,next_attempt_at,status,idempotency_key,last_error) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event_id,occurrence_date,days_before,channel) DO UPDATE SET status=CASE WHEN reminder_deliveries_v2.first_attempt_at IS NOT NULL THEN 'uncertain' ELSE excluded.status END,last_error=CASE WHEN reminder_deliveries_v2.first_attempt_at IS NOT NULL THEN 'cancelled_after_attempt' ELSE excluded.last_error END WHERE reminder_deliveries_v2.status='cancelled'").bind(event.id,date,year,offset,'email',dueAt,dueAt,due < addDays(today,-RECOVERY_DAYS) ? 'expired' : 'pending',key,due < addDays(today,-RECOVERY_DAYS) ? 'recovery_window_expired' : null));
    }
  }
  if (inserts.length) await env.DB.batch(inserts);
}

type QueueRow = {id:number;event_id:number;idempotency_key:string;occurrence_date:string;days_before:number;attempts:number;first_attempt_at:string|null;payload_text:string|null;title:string;description:string|null};
export async function processQueue(env: Env, now?: Date, provider: DeliveryProvider = new EmailProvider(env.EMAIL_API_TOKEN || '')) {
  try { await processQueueInternal(env, now, provider); }
  catch (error) { await alertAdmin(env, 'cron_failure', '?????? ?? ?? ???? ????????? ????? ??.', undefined, undefined, now); throw error; }
}
async function processQueueInternal(env: Env, now: Date | undefined, provider: DeliveryProvider) {
  const clock = () => now ?? new Date();
  const initial = clock(), stamp = initial.toISOString();
  const expiry = new Date(initial.getTime()-RECOVERY_DAYS*86400000).toISOString();
  await env.DB.prepare("UPDATE reminder_deliveries_v2 SET status=CASE WHEN first_attempt_at IS NULL THEN 'expired' ELSE 'uncertain' END,last_error='recovery_window_expired',lease_token=NULL,lease_until=NULL WHERE due_at<? AND (status='pending' OR (status='processing' AND lease_until<=?))").bind(expiry,stamp).run();
  const due = await env.DB.prepare("SELECT d.*,e.title,e.description FROM reminder_deliveries_v2 d JOIN events e ON e.id=d.event_id WHERE e.reminders_enabled=1 AND ((d.status='pending' AND d.next_attempt_at<=?) OR (d.status='processing' AND d.lease_until<=?)) ORDER BY d.next_attempt_at,d.id LIMIT ?").bind(stamp,stamp,MAX_PER_RUN).all<QueueRow>();
  for (const d of due.results) {
    const claimedAt = clock(), claimStamp = claimedAt.toISOString();
    const token = crypto.randomUUID();
    const lease = new Date(claimedAt.getTime()+LEASE_MS).toISOString();
    const text = d.payload_text ?? messageFor(d.title,d.description,d.occurrence_date,tehranDate(claimedAt));
    const j=toJalali(d.occurrence_date), date=`${j.jy}/${String(j.jm).padStart(2,'0')}/${String(j.jd).padStart(2,'0')}`;
    const html=renderEmail({title:d.title,date:`تاریخ مناسبت: ${date}`,text:d.description || '',color:occasionColor(`event-${d.event_id}`)});
    const claim = await env.DB.prepare("UPDATE reminder_deliveries_v2 SET status='processing',lease_until=?,lease_token=?,payload_html=CASE WHEN first_attempt_at IS NULL THEN ? ELSE payload_html END,first_attempt_at=COALESCE(first_attempt_at,?),payload_text=COALESCE(payload_text,?) WHERE id=? AND ((status='pending' AND next_attempt_at<=?) OR (status='processing' AND lease_until<=?)) RETURNING first_attempt_at,payload_text,payload_html,attempts").bind(lease,token,html,claimStamp,text,d.id,claimStamp,claimStamp).first<{first_attempt_at:string;payload_text:string;payload_html:string|null;attempts:number}>();
    if (!claim) continue;
    const first = claim.first_attempt_at;
    if (claimedAt.getTime() - Date.parse(first) >= IDEMPOTENCY_WINDOW_MS) {
      await env.DB.prepare("UPDATE reminder_deliveries_v2 SET status='uncertain',lease_until=NULL,lease_token=NULL,last_error='idempotency_window_expired' WHERE id=? AND status='processing' AND lease_token=?").bind(d.id,token).run();
      continue;
    }
    let failure: DeliveryError | null = null;
    try { await provider.send({from:env.EMAIL_FROM || '',to:env.EMAIL_TO || '',subject:'یادآوری مناسبت',text:claim.payload_text,...(claim.payload_html ? {html:claim.payload_html} : {}),key:d.idempotency_key}); }
    catch (e) { failure = e instanceof DeliveryError ? e : new DeliveryError('temporary','provider_error'); }
    const completedAt = clock();
    const attempt = claim.attempts + 1;
    const status = !failure ? 'sent' : failure.kind === 'configuration' ? 'blocked' : failure.kind === 'permanent' || attempt >= 6 ? 'failed' : 'pending';
    const results = await env.DB.batch([
      env.DB.prepare("INSERT INTO reminder_attempts_v2(delivery_id,attempted_at,succeeded,error_code) SELECT id,?,?,? FROM reminder_deliveries_v2 WHERE id=? AND status='processing' AND lease_token=?").bind(claimStamp,failure ? 0 : 1,failure?.code ?? null,d.id,token),
      env.DB.prepare("UPDATE reminder_deliveries_v2 SET status=?,attempts=?,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error=?,sent_at=? WHERE id=? AND status='processing' AND lease_token=?").bind(status,attempt,new Date(completedAt.getTime()+nextRetryMs(attempt)).toISOString(),failure?.code ?? null,failure ? null : completedAt.toISOString(),d.id,token)
    ]);
    if (results[1].meta.changes && failure && (status === 'failed' || status === 'blocked')) {
      await alertAdmin(env, status === 'blocked' ? 'email_configuration' : 'delivery_failed', status === 'blocked' ? '??????? ????? ????? ???? ????? ??????? ??.' : '????? ??????? ?? ?? ????? ??????? ?? ???? ????? ?????? ???.', d.id, d.event_id, completedAt);
    }
  }
  return due.results.length;
}
