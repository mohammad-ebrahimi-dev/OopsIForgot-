import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import app from '../src/index';
import { DeliveryError, EmailProvider, alertAdmin, messageFor, processQueue, scheduleReminders, type DeliveryProvider } from '../src/reminders';
import { addDays, tehranDate, toJalali } from '../src/calendar';
import { publicOccasions, publicMessage, schedulePublic, processPublic } from '../src/public-occasions';
import type { Env } from '../src/types';

class TestD1 {
  db = new DatabaseSync(':memory:');
  constructor() { this.db.exec(readFileSync('migrations/0001_initial.sql','utf8')); this.db.exec(readFileSync('migrations/0002_reminder_engine.sql','utf8')); this.db.exec(readFileSync('migrations/0003_auth_sessions.sql','utf8')); this.db.exec(readFileSync('migrations/0004_annual_reminders.sql','utf8')); this.db.exec(readFileSync('migrations/0005_admin_alerts.sql','utf8')); this.db.exec(readFileSync('migrations/0006_public_occasions.sql','utf8')); this.db.exec(readFileSync('migrations/0007_public_queue_lock.sql','utf8')); this.db.exec(readFileSync('migrations/0008_email_html.sql','utf8')); this.db.exec(readFileSync('migrations/0009_mother_resend.sql','utf8')); }
  prepare(sql:string) { const db=this.db; let args: unknown[]=[]; const statement = {
    bind(...a:unknown[]) { args=a; return statement; },
    async run() { const result=db.prepare(sql).run(...args as never[]); return {meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}}; },
    async all<T>() { return {results:db.prepare(sql).all(...args as never[]) as T[]}; },
    async first<T>() { return (db.prepare(sql).get(...args as never[]) ?? null) as T|null; }
  }; return statement; }
  async batch(statements: ReturnType<TestD1['prepare']>[]) { this.db.exec('BEGIN'); try { const result=[]; for (const s of statements) result.push(await s.run()); this.db.exec('COMMIT'); return result; } catch(e) { this.db.exec('ROLLBACK'); throw e; } }
}
let d:TestD1, env:Env;
const now = new Date('2026-03-14T21:00:00Z');
function event(date='2026-03-22') { d.db.prepare("INSERT INTO events(user_id,title,event_date,annual,reminders_enabled,created_at) VALUES(1,'occasion',?,0,1,'2026-01-01 00:00:00')").run(date); return Number(d.db.prepare('SELECT last_insert_rowid() id').get()!.id); }
function rows(sql:string) { return d.db.prepare(sql).all() as Record<string,unknown>[]; }
const success:DeliveryProvider = {send:async()=>{}};
beforeEach(()=>{ d=new TestD1(); d.db.exec("INSERT INTO users(id,google_sub) VALUES(1,'owner'); INSERT INTO auth_sessions(session_id,user_id,expires_at) VALUES('test-session',1,'9999-01-01T00:00:00.000Z')"); env={DB:d as unknown as D1Database,APP_ORIGIN:'https://example.test',SESSION_SECRET:'s'.repeat(40),GOOGLE_ALLOWED_SUB:'owner',EMAIL_FROM:'test@example.test',EMAIL_TO:'test@example.test'} as Env; });

describe('reminder queue with mocked email',()=>{
  it('keeps text and HTML unchanged across retries, even if the event is edited',async()=>{
    event();await scheduleReminders(env,now);const sent:{text:string;html?:string;key:string}[]=[];
    await processQueue(env,now,{send:async m=>{sent.push(m);throw new DeliveryError('temporary','timeout')}});
    d.db.exec("UPDATE events SET title='changed',description='changed'");
    await processQueue(env,new Date(now.getTime()+60000),{send:async m=>{sent.push(m)}});
    expect(sent).toHaveLength(2);expect(sent[0].html).toContain('occasion');expect(sent[1]).toEqual(sent[0]);
  });
  it('keeps already-attempted legacy deliveries plain text',async()=>{
    event();await scheduleReminders(env,now);
    d.db.exec("UPDATE reminder_deliveries_v2 SET first_attempt_at='2026-03-14T20:40:00.000Z',payload_text='legacy' WHERE days_before=7");
    let sent:{text:string;html?:string}|undefined;await processQueue(env,now,{send:async m=>{sent=m}});
    expect(sent).toMatchObject({text:'legacy'});expect(sent?.html).toBeUndefined();
  });
  it('schedules two Persian-calendar reminders each year without duplicates',async()=>{
    event('2026-03-21'); d.db.exec('UPDATE events SET annual=1');
    await scheduleReminders(env,now); await scheduleReminders(env,now);
    await scheduleReminders(env,new Date('2027-03-15T21:00:00Z'));
    const records=rows("SELECT occurrence_date,days_before,due_at FROM reminder_deliveries_v2 WHERE occurrence_year IN (1405,1406) ORDER BY occurrence_year,days_before DESC");
    expect(records).toEqual([
      {occurrence_date:'2026-03-21',days_before:7,due_at:'2026-03-13T20:35:00.000Z'},
      {occurrence_date:'2026-03-21',days_before:2,due_at:'2026-03-18T20:35:00.000Z'},
      {occurrence_date:'2027-03-21',days_before:7,due_at:'2027-03-13T20:35:00.000Z'},
      {occurrence_date:'2027-03-21',days_before:2,due_at:'2027-03-18T20:35:00.000Z'}
    ]);
  });

  it('processes more than eight across bounded invocations',async()=>{ for(let i=0;i<13;i++) event(); await scheduleReminders(env,now); await processQueue(env,now,success); expect(rows("SELECT id FROM reminder_deliveries_v2 WHERE status='sent'")).toHaveLength(10); await processQueue(env,now,success); expect(rows("SELECT id FROM reminder_deliveries_v2 WHERE status='sent'")).toHaveLength(13); });
  it('retries transient errors with backoff, and blocks configuration errors',async()=>{ event(); await scheduleReminders(env,now); await processQueue(env,now,{send:async()=>{throw new DeliveryError('temporary','timeout')}}); expect(rows('SELECT status,attempts FROM reminder_deliveries_v2 WHERE days_before=7')[0]).toMatchObject({status:'pending',attempts:1}); await processQueue(env,new Date(now.getTime()+60000),success); expect(rows('SELECT status FROM reminder_deliveries_v2 WHERE days_before=7')[0].status).toBe('sent'); });
  it('makes a retry eligible on the next five-minute queue tick',async()=>{event();await scheduleReminders(env,now);await processQueue(env,now,{send:async()=>{throw new DeliveryError('temporary','timeout')}});await processQueue(env,new Date(now.getTime()+5*60000),success);expect(rows('SELECT status FROM reminder_deliveries_v2 WHERE days_before=7')[0].status).toBe('sent');});
  it('marks missing config as blocked and permanent error as failed',async()=>{ event(); event(); await scheduleReminders(env,now); let count=0; await processQueue(env,now,{send:async()=>{throw new DeliveryError(++count===1?'configuration':'permanent','error')}}); expect(rows('SELECT status FROM reminder_deliveries_v2 WHERE days_before=7 ORDER BY id').map(r=>r.status)).toEqual(['blocked','failed']); });
  it('uses separate identities after deleting and recreating an event',async()=>{ const id=event(); await scheduleReminders(env,now); const old=String(rows('SELECT idempotency_key FROM reminder_deliveries_v2')[0].idempotency_key); d.db.prepare('DELETE FROM events WHERE id=?').run(id); event(); await scheduleReminders(env,now); expect(rows('SELECT idempotency_key FROM reminder_deliveries_v2')[0].idempotency_key).not.toBe(old); });
  it('fences old workers after lease expiry',async()=>{ event(); await scheduleReminders(env,now); let release!:()=>void; let started!:()=>void; const entered=new Promise<void>(r=>started=r), hold=new Promise<void>(r=>release=r); const first=processQueue(env,now,{send:async()=>{started();await hold;throw new DeliveryError('temporary','timeout')}}); await entered; await processQueue(env,new Date(now.getTime()+6*60000),success); release(); await first; expect(rows('SELECT status,attempts FROM reminder_deliveries_v2 WHERE days_before=7')[0]).toMatchObject({status:'sent',attempts:1}); expect(rows('SELECT * FROM reminder_attempts_v2')).toHaveLength(1); });
  it('allows only one active claimant for simultaneous workers',async()=>{event();await scheduleReminders(env,now);let sends=0;const provider:DeliveryProvider={send:async()=>{sends++}};await Promise.all([processQueue(env,now,provider),processQueue(env,now,provider)]);expect(sends).toBe(1);expect(rows('SELECT * FROM reminder_attempts_v2')).toHaveLength(1);});
  it('recovers missed reminders and expires old ones',async()=>{ event('2026-03-22'); event('2026-03-01'); await scheduleReminders(env,now); const states=rows('SELECT status FROM reminder_deliveries_v2').map(x=>x.status); expect(states).toContain('pending'); expect(states).toContain('expired'); });
  it('records the unscanned historical interval without claiming an actual missed delivery',async()=>{event('2026-03-22');d.db.exec("UPDATE events SET created_at='2024-01-01 00:00:00'");await scheduleReminders(env,now);expect(rows('SELECT status FROM reminder_recovery_gaps')[0].status).toBe('history_not_scanned');});
  it('marks unattempted queued messages expired after the recovery window',async()=>{event();await scheduleReminders(env,now);await processQueue(env,new Date(now.getTime()+8*86400000),success);expect(rows('SELECT status FROM reminder_deliveries_v2 WHERE days_before=7')[0].status).toBe('expired');});
  it('uses the actual date and makes no misleading relative claim in late messages',()=>{const text=messageFor('event',null,'2026-03-13','2026-03-15');expect(text).toContain('1404/12/22');expect(text).not.toContain('روز دیگر');});
  it('schedules both offsets at 00:05 Tehran and processes only after due time',async()=>{
    event('2026-03-22');
    await scheduleReminders(env,new Date('2026-03-20T20:35:00Z'));
    const records=rows('SELECT days_before,due_at FROM reminder_deliveries_v2 WHERE occurrence_year=1405 ORDER BY days_before');
    expect(records).toEqual([{days_before:2,due_at:'2026-03-19T20:35:00.000Z'},{days_before:7,due_at:'2026-03-14T20:35:00.000Z'}]);
    let sends=0; await processQueue(env,new Date('2026-03-14T20:34:59Z'),{send:async()=>{sends++;}}); expect(sends).toBe(0);
    await processQueue(env,new Date('2026-03-14T20:35:00Z'),{send:async()=>{sends++;}}); expect(sends).toBe(1);
  });
  it('starts each lease at the actual claim time',async()=>{
    event();event();await scheduleReminders(env,now);vi.useFakeTimers();
    try { vi.setSystemTime(now);let sends=0;let secondLease='';
      await processQueue(env,undefined,{send:async()=>{if(++sends===1)vi.setSystemTime(new Date(now.getTime()+4*60000));else secondLease=String(rows("SELECT lease_until FROM reminder_deliveries_v2 WHERE status='processing'")[0].lease_until);}});
      expect(secondLease).toBe(new Date(now.getTime()+9*60000).toISOString());
    } finally {vi.useRealTimers();}
  });
  it('does not retry after idempotency window',async()=>{event();await scheduleReminders(env,now);await processQueue(env,now,{send:async()=>{throw new DeliveryError('temporary','network')}});let called=false;await processQueue(env,new Date(now.getTime()+24*3600000),{send:async()=>{called=true}});expect(called).toBe(false);expect(rows('SELECT status FROM reminder_deliveries_v2 WHERE days_before=7')[0].status).toBe('uncertain');});
});

it('configures the intended daily UTC trigger and five-minute queue trigger',()=>{
  const config=JSON.parse(readFileSync('wrangler.jsonc','utf8')) as {triggers:{crons:string[]}};
  expect(config.triggers.crons).toContain('35 20 * * *');expect(config.triggers.crons).toContain('*/5 * * * *');
});

describe('migration of existing data',()=>{
  it('enables annual reminders without changing dates or history',()=>{ event(); d.db.exec("DROP TRIGGER events_annual_reminders_insert; UPDATE events SET annual=0,reminders_enabled=0"); d.db.exec(readFileSync('migrations/0004_annual_reminders.sql','utf8')); expect(rows('SELECT annual,reminders_enabled,event_date FROM events')[0]).toEqual({annual:1,reminders_enabled:1,event_date:'2026-03-22'}); });
  it('preserves sent rows and attempts and quarantines inflight messages',()=>{
    const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/0001_initial.sql','utf8'));
    db.exec("INSERT INTO users(id,google_sub) VALUES(1,'owner'); INSERT INTO events(id,user_id,title,event_date) VALUES(1,1,'test','2026-03-22'); INSERT INTO reminder_deliveries(id,event_id,occurrence_date,occurrence_year,days_before,channel,due_at,next_attempt_at,idempotency_key,status) VALUES(1,1,'2026-03-22',1405,7,'email','2026-03-15','2026-03-15','old-sent','sent'),(2,1,'2026-03-22',1405,2,'email','2026-03-20','2026-03-20','old-processing','processing'); INSERT INTO reminder_attempts(delivery_id,attempted_at,succeeded) VALUES(1,'2026-03-15',1);");
    db.exec(readFileSync('migrations/0002_reminder_engine.sql','utf8'));
    expect(db.prepare('SELECT status FROM reminder_deliveries_v2 ORDER BY id').all().map(r=>r.status)).toEqual(['sent','uncertain']);expect(db.prepare('SELECT COUNT(*) n FROM reminder_attempts_v2').get()!.n).toBe(1);expect(db.prepare('SELECT COUNT(*) n FROM reminder_deliveries').get()!.n).toBe(2);
  });
  it('classifies provider HTTP responses without real network',async()=>{
    const original=globalThis.fetch;
    try { globalThis.fetch=async()=>new Response('',{status:429}); const msg={to:'t',from:'f',subject:'s',text:'x',key:'k'}; await expect(new EmailProvider('token').send(msg)).rejects.toMatchObject({kind:'temporary'});globalThis.fetch=async()=>new Response('',{status:400});await expect(new EmailProvider('token').send(msg)).rejects.toMatchObject({kind:'permanent'}); }
    finally { globalThis.fetch=original; }
  });
});

async function edit(id:number, date:string, title='changed') {
  const j=toJalali(date), token=await new SignJWT({kind:'session',sub:'owner',sid:'test-session'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.SESSION_SECRET));
  return app.fetch(new Request(`https://example.test/api/events/${id}`,{method:'PUT',headers:{Origin:'https://example.test',Cookie:'session='+token,'Content-Type':'application/json'},body:JSON.stringify({title,category:'',description:'note',personId:null,year:j.jy,month:j.jm,day:j.jd,annual:false,remindersEnabled:true})}),env);
}
describe('event edits',()=>{
  it('preserves attempts when only title changes',async()=>{const id=event();await scheduleReminders(env,now);await processQueue(env,now,{send:async()=>{throw new DeliveryError('temporary','network')}});expect((await edit(id,'2026-03-22')).status).toBe(200);expect(rows('SELECT * FROM reminder_attempts_v2')).toHaveLength(1);expect(rows('SELECT status FROM reminder_deliveries_v2 WHERE days_before=7')[0].status).toBe('pending');});
  it('creates a distinct occurrence after a sent reminder and date change',async()=>{const id=event();await scheduleReminders(env,now);await processQueue(env,now,success);expect((await edit(id,'2026-03-23')).status).toBe(200);await scheduleReminders(env,new Date('2026-03-16T21:00:00Z'));const records=rows('SELECT status,occurrence_date,idempotency_key FROM reminder_deliveries_v2');expect(records.some(r=>r.status==='sent'&&r.occurrence_date==='2026-03-22')).toBe(true);expect(records.some(r=>r.occurrence_date==='2026-03-23')).toBe(true);expect(new Set(records.map(r=>r.idempotency_key)).size).toBe(records.length);});
  it('cancels invalid pending messages without deleting their attempts',async()=>{const id=event();await scheduleReminders(env,now);await processQueue(env,now,{send:async()=>{throw new DeliveryError('temporary','network')}});expect((await edit(id,'2026-03-23')).status).toBe(200);expect(rows('SELECT status FROM reminder_deliveries_v2 WHERE days_before=7')[0].status).toBe('cancelled');expect(rows('SELECT * FROM reminder_attempts_v2')).toHaveLength(1);});
});


describe('release safety',()=>{
  it('revokes a copied session at logout and rejects it afterward',async()=>{
    const token=await new SignJWT({kind:'session',sub:'owner',sid:'test-session'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.SESSION_SECRET));
    const headers={Origin:env.APP_ORIGIN,Cookie:'session='+token};
    expect((await app.fetch(new Request('https://example.test/api/session',{headers}),env)).status).toBe(200);
    expect((await app.fetch(new Request('https://example.test/auth/logout',{method:'POST',headers:{...headers,Origin:'https://evil.test'}}),env)).status).toBe(403);
    expect((await app.fetch(new Request('https://example.test/auth/logout',{method:'POST',headers}),env)).status).toBe(204);
    expect((await app.fetch(new Request('https://example.test/api/session',{headers}),env)).status).toBe(401);
  });
  it('schedules an event created after the daily run without waiting a day',async()=>{
    vi.useFakeTimers(); try {
      vi.setSystemTime(new Date('2026-03-15T10:00:00Z'));
      const id=event('2026-03-22');
      d.db.prepare("UPDATE events SET created_at='2026-03-15 10:00:00' WHERE id=?").run(id);
      await scheduleReminders(env,new Date(),id);
      const scheduled=rows('SELECT days_before,status FROM reminder_deliveries_v2');
      expect(scheduled).toEqual([{days_before:7,status:'pending'},{days_before:2,status:'pending'}]);
    } finally {vi.useRealTimers();}
  });
  it('schedules a newly created event through the API on its due day',async()=>{
    {
      const token=await new SignJWT({kind:'session',sub:'owner',sid:'test-session'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.SESSION_SECRET));
      const j=toJalali(addDays(tehranDate(new Date()),7));
      const response=await app.fetch(new Request('https://example.test/api/events',{method:'POST',headers:{Origin:env.APP_ORIGIN,Cookie:'session='+token,'Content-Type':'application/json'},body:JSON.stringify({title:'test',category:'',description:'',personId:null,year:j.jy,month:j.jm,day:j.jd,annual:false,remindersEnabled:true})}),env);
      expect(response.status).toBe(201); expect(rows('SELECT days_before,status FROM reminder_deliveries_v2')).toEqual([{days_before:7,status:'pending'},{days_before:2,status:'pending'},{days_before:7,status:'pending'},{days_before:2,status:'pending'}]); expect(rows('SELECT annual,reminders_enabled FROM events')[0]).toEqual({annual:1,reminders_enabled:1});
    }
  });
  it('requires a provider message id before marking acceptance',async()=>{
    const original=globalThis.fetch;
    try { globalThis.fetch=async()=>Response.json({});
      await expect(new EmailProvider('token').send({to:'t',from:'f',subject:'s',text:'x',key:'k'})).rejects.toMatchObject({kind:'temporary',code:'invalid_provider_response'});
    } finally {globalThis.fetch=original;}
  });
});


describe('event limit',()=>{
  async function create() {
    const token=await new SignJWT({kind:'session',sub:'owner',sid:'test-session'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.SESSION_SECRET));
    return app.fetch(new Request('https://example.test/api/events',{method:'POST',headers:{Origin:env.APP_ORIGIN,Cookie:'session='+token,'Content-Type':'application/json'},body:JSON.stringify({title:'test',category:'',year:1405,month:1,day:1})}),env);
  }
  it('atomically limits simultaneous requests and releases capacity on deletion',async()=>{
    for(let i=0;i<4;i++) event();
    const results=await Promise.all([create(),create(),create()]);
    expect(results.map(r=>r.status).sort()).toEqual([201,409,409]);
    expect((await results.find(r=>r.status===409)!.json() as {error:string}).error).toContain('?');
    expect(rows('SELECT id FROM events')).toHaveLength(5);
    d.db.exec('DELETE FROM events WHERE id=(SELECT MIN(id) FROM events)');
    expect((await create()).status).toBe(201);
    expect(rows('SELECT id FROM events')).toHaveLength(5);
  });
});

describe('administrator alerts',()=>{
  it('alerts once on final failure, and never on retryable failures',async()=>{
    env.ADMIN_ALERT_EMAIL='admin@example.test';env.EMAIL_API_TOKEN='token';
    const original=globalThis.fetch; let sends=0;
    globalThis.fetch=async(_url,init)=>{sends++; expect(JSON.parse(String(init?.body)).to).toEqual(['admin@example.test']); return Response.json({id:'alert'});};
    try {
      event();await scheduleReminders(env,now);
      await processQueue(env,now,{send:async()=>{throw new DeliveryError('temporary','timeout')}});
      expect(sends).toBe(0);
      d.db.exec("UPDATE reminder_deliveries_v2 SET attempts=5 WHERE days_before=7");
      await processQueue(env,new Date(now.getTime()+60000),{send:async()=>{throw new DeliveryError('temporary','timeout')}});
      expect(sends).toBe(1);
      const delivery=rows('SELECT id,event_id FROM reminder_deliveries_v2 WHERE days_before=7')[0];
      await alertAdmin(env,'delivery_failed','??????',Number(delivery.id),Number(delivery.event_id),new Date(now.getTime()+60000));
      expect(sends).toBe(1);
    } finally {globalThis.fetch=original;}
  });
  it('logs alert failure without recursive sends or disrupting the queue',async()=>{
    env.ADMIN_ALERT_EMAIL='admin@example.test';env.EMAIL_API_TOKEN='token';
    const original=globalThis.fetch;let sends=0;globalThis.fetch=async()=>{sends++;throw new Error('secret should not be logged')};
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try { event();await scheduleReminders(env,now);await processQueue(env,now,{send:async()=>{throw new DeliveryError('configuration','bad')}});
      expect(sends).toBe(1);expect(rows("SELECT status FROM reminder_deliveries_v2 WHERE days_before=7")[0].status).toBe('blocked');
      expect(JSON.stringify(log.mock.calls)).not.toContain('secret should not be logged');
      await alertAdmin(env,'email_configuration','??????',undefined,undefined,now);expect(sends).toBe(1);
    } finally {globalThis.fetch=original;log.mockRestore();}
  });
});

describe('public occasions',()=>{
  it('snapshots a one-time mother on-day resend and retries without changing original queues',async()=>{
    d.db.exec("UPDATE users SET email='one@example.test',created_at='2026-01-01 00:00:00'; INSERT INTO users(google_sub,email,is_active,created_at) VALUES('second','two@example.test',1,'2026-01-01 00:00:00'),('inactive','inactive@example.test',0,'2026-01-01 00:00:00'),('no-email',NULL,1,'2026-01-01 00:00:00')");
    const at=new Date('2026-11-30T09:00:00Z');await schedulePublic(env,at);d.db.exec("UPDATE public_deliveries SET status='sent' WHERE occasion='mother' AND days_before=0");event();await scheduleReminders(env,now);
    const original=rows('SELECT id,status,idempotency_key FROM public_deliveries ORDER BY id');
    const personal=rows('SELECT id,status FROM reminder_deliveries_v2 ORDER BY id');
    expect(rows('SELECT id FROM mother_resend_deliveries')).toHaveLength(0);
    const job="INSERT OR IGNORE INTO mother_resend_jobs(id,created_at) VALUES('mother-1448-2026-11-30-on-day-resend-1','2026-11-30T09:00:00.000Z')";
    d.db.exec(job);d.db.exec("INSERT INTO users(google_sub,email,is_active) VALUES('late','late@example.test',1)");d.db.exec(job);
    expect(rows('SELECT occasion,occurrence_year,occurrence_date,days_before FROM mother_resend_deliveries')).toEqual([
      {occasion:'mother',occurrence_year:1448,occurrence_date:'2026-11-30',days_before:0},
      {occasion:'mother',occurrence_year:1448,occurrence_date:'2026-11-30',days_before:0}
    ]);
    const keys:string[]=[];let calls=0;
    await processPublic(env,10,at,{send:async m=>{keys.push(m.key);if(++calls===1)throw new DeliveryError('temporary','timeout')}},'mother_resend');
    expect(rows('SELECT status FROM mother_resend_deliveries ORDER BY id').map(x=>x.status)).toEqual(['pending','sent']);
    await processPublic(env,10,new Date(at.getTime()+60000),{send:async m=>{keys.push(m.key)}},'mother_resend');
    expect(keys[2]).toBe(keys[0]);expect(keys[0]).not.toBe(keys[1]);
    expect(rows('SELECT status FROM mother_resend_deliveries ORDER BY id').map(x=>x.status)).toEqual(['sent','sent']);
    expect(rows('SELECT id,status,idempotency_key FROM public_deliveries ORDER BY id')).toEqual(original);
    expect(rows('SELECT id,status FROM reminder_deliveries_v2 ORDER BY id')).toEqual(personal);
    await processPublic(env,10,new Date(at.getTime()+120000),{send:async()=>{throw Error('duplicate')}},'mother_resend');
    expect(rows('SELECT status FROM mother_resend_deliveries ORDER BY id').map(x=>x.status)).toEqual(['sent','sent']);
  });
  it('renders public HTML and preserves the exact payload across retries',async()=>{
    d.db.exec("UPDATE users SET email='one@example.test',created_at='2026-01-01 00:00:00'");
    const at=new Date('2026-03-07T05:30:00Z');await schedulePublic(env,at);
    const sent:{text:string;subject:string;html?:string;key:string}[]=[];
    await processPublic(env,10,at,{send:async m=>{sent.push(m);throw new DeliveryError('temporary','timeout')}});
    await processPublic(env,10,new Date(at.getTime()+60000),{send:async m=>{sent.push(m)}});
    expect(sent).toHaveLength(2);expect(sent[1]).toEqual(sent[0]);expect(sent[0].html).toContain('روز جهانی زن');
    expect(sent[0].text).toContain('فردا روز جهانی زنه');expect(sent[0].text).not.toContain('🌸');expect(sent[0].subject).not.toContain('🌸');
  });
  it('keeps previously attempted public deliveries in their original format',async()=>{
    d.db.exec("UPDATE users SET email='one@example.test',created_at='2026-01-01 00:00:00'");
    const at=new Date('2026-03-07T05:30:00Z');await schedulePublic(env,at);
    d.db.exec("UPDATE public_deliveries SET first_attempt_at='2026-03-07T05:29:00.000Z'");
    let sent:{text:string;html?:string}|undefined;await processPublic(env,10,at,{send:async m=>{sent=m}});
    expect(sent?.text).toBe(publicMessage('international_women',1).text);expect(sent?.html).toBeUndefined();
  });
  it('recognizes all four calendar dates and both messages',()=>{
    expect(publicOccasions('2026-11-30')).toContainEqual({occasion:'mother',year:1448});
    expect(publicOccasions('2026-04-18')).toContainEqual({occasion:'daughter',year:1447});
    expect(publicOccasions('2026-03-08')).toContainEqual({occasion:'international_women',year:2026});
    expect(publicOccasions('2026-10-11')).toContainEqual({occasion:'international_girl',year:2026});
    expect(publicOccasions('2026-03-07')).toEqual([]);
    expect(publicMessage('daughter',1).text).toContain('فردا روز دختره');
    expect(publicMessage('daughter',0).text).toContain('امروز روز دختره');
  });
  it('schedules active users once, retries independently, and leaves personal deliveries alone',async()=>{
    d.db.exec("UPDATE users SET email='one@example.test',created_at='2026-01-01 00:00:00'; INSERT INTO users(google_sub,email,is_active,created_at) VALUES('two','two@example.test',1,'2026-01-01 00:00:00'),('inactive','inactive@example.test',0,'2026-01-01 00:00:00'),('no-email',NULL,1,'2026-01-01 00:00:00'),('late','late@example.test',1,'2026-03-09 00:00:00')");
    event(); await scheduleReminders(env,now);
    const personal=rows('SELECT COUNT(*) n FROM reminder_deliveries_v2')[0].n;
    const before=new Date('2026-03-07T05:30:00Z');
    await Promise.all([schedulePublic(env,before),schedulePublic(env,before)]);
    expect(rows('SELECT id FROM public_deliveries')).toHaveLength(2);
    expect(rows('SELECT DISTINCT due_at FROM public_deliveries')).toEqual([{due_at:'2026-03-07T05:30:00.000Z'}]);
    let sent:string[]=[];
    await processPublic(env,10,new Date(before.getTime()-1000),{send:async m=>{sent.push(m.to)}});
    expect(sent).toEqual([]);
    await processQueue(env,before,{send:async m=>{sent.push(m.to)}});
    expect(sent).toEqual([]);
    await processPublic(env,10,before,{send:async m=>{sent.push(m.to);if(m.to==='one@example.test')throw new DeliveryError('temporary','timeout')}});
    expect(sent.sort()).toEqual(['one@example.test','two@example.test']);
    expect(rows("SELECT status FROM public_deliveries ORDER BY user_id").map(x=>x.status)).toEqual(['pending','sent']);
    sent=[];await processPublic(env,10,new Date(before.getTime()+60000),{send:async m=>{sent.push(m.to)}});
    expect(sent).toEqual(['one@example.test']);
    await schedulePublic(env,before);expect(rows('SELECT id FROM public_deliveries')).toHaveLength(2);
    await schedulePublic(env,new Date('2026-03-08T05:30:00Z'));
    expect(rows('SELECT days_before FROM public_deliveries ORDER BY id').map(x=>x.days_before)).toEqual([1,1,0,0]);
    expect(rows('SELECT COUNT(*) n FROM reminder_deliveries_v2')[0].n).toBe(personal);
  });
  it('handles no recipients and simultaneous queue runs without duplicate sends',async()=>{
    const date=new Date('2026-03-07T05:30:00Z');
    await schedulePublic(env,date);expect(rows('SELECT id FROM public_deliveries')).toHaveLength(0);
    d.db.exec("UPDATE users SET email='one@example.test',created_at='2026-01-01 00:00:00'");
    await schedulePublic(env,date);
    let sends=0;const provider:DeliveryProvider={send:async()=>{sends++}};
    await Promise.all([processPublic(env,10,date,provider),processPublic(env,10,date,provider)]);
    expect(sends).toBe(1);
  });
});

describe('authenticated mother resend endpoint',()=>{
  it('previews without writes, requires the owner and explicit confirmation, and sends only to fixed original recipients',async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-30T09:00:00Z'));
    const originalFetch=globalThis.fetch;const sends:{to:string[];key:string}[]=[];
    globalThis.fetch=async (_url,init)=>{const body=JSON.parse(String(init?.body));sends.push({to:body.to,key:new Headers(init?.headers).get('Idempotency-Key')!});return Response.json({id:'sent'});};
    try {
      env.EMAIL_API_TOKEN='test-token';
      d.db.exec("UPDATE users SET email='one@example.test'; INSERT INTO users(id,google_sub,email,is_active) VALUES(2,'new','new@example.test',1),(3,'pending','pending@example.test',1); INSERT INTO public_deliveries(user_id,occasion,occurrence_year,occurrence_date,days_before,due_at,next_attempt_at,idempotency_key,recipient,status) VALUES(1,'mother',1448,'2026-11-30',0,'2026-11-30T05:30:00.000Z','2026-11-30T05:30:00.000Z','original-1','one@example.test','sent'),(3,'mother',1448,'2026-11-30',0,'2026-11-30T05:30:00.000Z','2026-11-30T05:30:00.000Z','original-3','pending@example.test','pending')");
      const token=await new SignJWT({kind:'session',sub:'owner',sid:'test-session'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.SESSION_SECRET));
      const call=(method:string,body?:unknown,cookie=token,origin=env.APP_ORIGIN)=>app.fetch(new Request('https://example.test/api/admin/mother-resend',{method,headers:{Origin:origin,Cookie:'session='+cookie,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
      expect((await call('GET',undefined,'invalid')).status).toBe(401);
      expect((await call('POST',{},token,'https://evil.test')).status).toBe(403);
      const preview=await (await call('GET')).json() as {count:number;recipientIds:number[];fixed:boolean};
      expect(preview).toMatchObject({count:1,recipientIds:[1],fixed:false});expect(rows('SELECT id FROM mother_resend_deliveries')).toHaveLength(0);expect(sends).toHaveLength(0);
      expect((await call('POST',{recipientIds:[1]})).status).toBe(400);
      expect((await call('POST',{confirm:'mother-resend-2026-11-30',recipientIds:[1,2]})).status).toBe(409);
      expect((await call('POST',{confirm:'mother-resend-2026-11-30',recipientIds:preview.recipientIds})).status).toBe(200);
      expect(sends).toHaveLength(1);expect(sends[0].to).toEqual(['one@example.test']);expect(sends[0].key).not.toBe('original-1');
      d.db.exec("UPDATE public_deliveries SET status='sent' WHERE user_id=3");
      expect(await (await call('GET')).json()).toMatchObject({fixed:true,count:1,recipientIds:[1]});
      expect((await call('POST',{confirm:'mother-resend-2026-11-30',recipientIds:[1]})).status).toBe(200);expect(sends).toHaveLength(1);
      expect(rows('SELECT status FROM public_deliveries ORDER BY user_id').map(x=>x.status)).toEqual(['sent','sent']);
      expect(rows('SELECT status FROM mother_resend_deliveries').map(x=>x.status)).toEqual(['sent']);
    } finally {globalThis.fetch=originalFetch;vi.useRealTimers();}
  });
  it('never sends an existing resend row without a successful original delivery to the same address',async()=>{
    d.db.exec("UPDATE users SET email='one@example.test'; INSERT INTO mother_resend_deliveries(user_id,occasion,occurrence_year,occurrence_date,days_before,due_at,next_attempt_at,idempotency_key,recipient) VALUES(1,'mother',1448,'2026-11-30',0,'2026-11-30T05:30:00.000Z','2026-11-30T05:30:00.000Z','resend-only','one@example.test')");
    let sends=0;await processPublic(env,10,new Date('2026-11-30T09:00:00Z'),{send:async()=>{sends++}},'mother_resend');
    expect(sends).toBe(0);expect(rows('SELECT status FROM mother_resend_deliveries')[0].status).toBe('pending');
  });
  it('retries a temporary failure with the same idempotency key',async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-30T09:00:00Z'));
    const originalFetch=globalThis.fetch;const keys:string[]=[];
    globalThis.fetch=async (_url,init)=>{keys.push(new Headers(init?.headers).get('Idempotency-Key')!);return keys.length===1?new Response('',{status:429}):Response.json({id:'sent'});};
    try {
      env.EMAIL_API_TOKEN='test-token';d.db.exec("UPDATE users SET email='one@example.test'; INSERT INTO public_deliveries(user_id,occasion,occurrence_year,occurrence_date,days_before,due_at,next_attempt_at,idempotency_key,recipient,status) VALUES(1,'mother',1448,'2026-11-30',0,'2026-11-30T05:30:00.000Z','2026-11-30T05:30:00.000Z','original-1','one@example.test','sent')");
      const token=await new SignJWT({kind:'session',sub:'owner',sid:'test-session'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.SESSION_SECRET));
      const call=()=>app.fetch(new Request('https://example.test/api/admin/mother-resend',{method:'POST',headers:{Origin:env.APP_ORIGIN,Cookie:'session='+token,'Content-Type':'application/json'},body:JSON.stringify({confirm:'mother-resend-2026-11-30',recipientIds:[1]})}),env);
      expect((await call()).status).toBe(200);expect(rows('SELECT status FROM mother_resend_deliveries')[0].status).toBe('pending');
      vi.setSystemTime(new Date('2026-11-30T09:01:00Z'));
      expect((await call()).status).toBe(200);expect(keys).toHaveLength(2);expect(keys[0]).toBe(keys[1]);expect(rows('SELECT status FROM mother_resend_deliveries')[0].status).toBe('sent');
    } finally {globalThis.fetch=originalFetch;vi.useRealTimers();}
  });
});
