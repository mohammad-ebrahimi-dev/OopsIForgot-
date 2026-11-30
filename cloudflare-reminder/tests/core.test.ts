import { describe, it, expect } from 'vitest';
import { addDays, fromJalali, occurrence, tehranDate, tehranDueAt, toJalali } from '../src/calendar';
import { nextRetryMs } from '../src/reminders';
import { validateEvent } from '../src/validation';
import { authRoute, session } from '../src/auth';
import { SignJWT } from 'jose';
describe('Persian dates', () => {
  it('converts Nowruz without local timezone', () => { expect(fromJalali(1405,1,1)).toBe('2026-03-21'); expect(toJalali('2026-03-21')).toMatchObject({jy:1405,jm:1,jd:1}); });
  it('maps leap Esfand 30 to Esfand 29 in common years', () => { const leap=fromJalali(1399,12,30); expect(occurrence(leap,true,1400)).toBe(fromJalali(1400,12,29)); expect(()=>fromJalali(1400,12,30)).toThrow(); });
  it('calculates offsets and Tehran day', () => { const date=fromJalali(1405,1,1); expect(addDays(date,-7)).toBe('2026-03-14'); expect(addDays(date,-2)).toBe('2026-03-19'); expect(tehranDate(new Date('2026-03-20T20:35:00Z'))).toBe('2026-03-21'); });
  it('maps 00:05 Tehran to UTC using both current and historical daylight offsets', () => { expect(tehranDueAt('2026-03-21')).toBe('2026-03-20T20:35:00.000Z'); expect(tehranDueAt('2022-06-01')).toBe('2022-05-31T19:35:00.000Z'); });
  it('uses the first valid Tehran minute when a historical DST transition skips 00:05', () => { expect(tehranDueAt('2022-03-22')).toBe('2022-03-21T20:30:00.000Z'); });
});
describe('validation and retry', () => {
  it('rejects invalid inputs', () => { expect(()=>validateEvent({title:' ',year:1405,month:1,day:1})).toThrow(); expect(()=>validateEvent({title:'x',category:'',annual:true,remindersEnabled:true,year:1400,month:12,day:30})).toThrow(); });
  it('bounds exponential retry', () => { expect(nextRetryMs(1)).toBe(60000); expect(nextRetryMs(2)).toBe(120000); expect(nextRetryMs(20)).toBeLessThanOrEqual(86400000); });
  it('denies requests without a session', async () => { expect(await session(new Request('https://example.test/api/events'), {SESSION_SECRET:'x'.repeat(40),GOOGLE_ALLOWED_SUB:'owner'} as never)).toBeNull(); });
  it('allows only the configured subject', async () => {
    const secret='x'.repeat(40), env={SESSION_SECRET:secret,GOOGLE_ALLOWED_SUB:'owner'} as never;
    const token = await new SignJWT({kind:'session',sub:'other'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    expect(await session(new Request('https://example.test/api/events',{headers:{Cookie:'session='+token}}),env)).toBeNull();
  });
  it('rejects callback without signed state', async () => {
    const env={SESSION_SECRET:'x'.repeat(40),GOOGLE_ALLOWED_SUB:'owner',GOOGLE_CLIENT_ID:'client',GOOGLE_CLIENT_SECRET:'secret',APP_ORIGIN:'https://example.test'} as never;
    const response=await authRoute(new Request('https://example.test/auth/callback?state=bad&code=bad'),env);
    expect(response.status).toBe(302); expect(response.headers.get('location')).toBe('/?error=auth');
  });
  it('rejects previously issued local test sessions', async () => {
    const secret='x'.repeat(40), env={SESSION_SECRET:secret,GOOGLE_ALLOWED_SUB:'owner',DEV_LOGIN_ENABLED:'true',APP_ORIGIN:'http://localhost:8787'} as never;
    const token=await new SignJWT({kind:'session',sub:'local-development-user'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    expect(await session(new Request('http://localhost:8787/api/events',{headers:{Cookie:'session='+token}}),env)).toBeNull();
  });
});
