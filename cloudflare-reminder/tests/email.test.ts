import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import app from '../src/index';
import type { Env } from '../src/types';

const secret = 'test-secret-'.repeat(4);
let ownerToken: string;
let otherToken: string;
let env: Env;
let queries: string[];

async function token(sub: string) {
  return new SignJWT({kind:'session',sub,sid:'test-session'}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(secret));
}
function request(options: {cookie?:string; origin?:string; method?:string} = {}) {
  const headers = new Headers();
  if (options.cookie) headers.set('Cookie',`session=${options.cookie}`);
  if (options.origin) headers.set('Origin',options.origin);
  return new Request('https://example.test/api/email/test',{method:options.method ?? 'POST',headers});
}
beforeEach(async () => {
  ownerToken=await token('owner'); otherToken=await token('other'); queries=[];
  const db={prepare(sql:string) { queries.push(sql); return {bind() { return {first:async()=>({id:1})}; }}; }};
  env={DB:db as unknown as D1Database,APP_ORIGIN:'https://example.test',SESSION_SECRET:secret,GOOGLE_ALLOWED_SUB:'owner',EMAIL_FROM:'sender@example.test',EMAIL_TO:'recipient@example.test',EMAIL_API_TOKEN:'test-secret-token'} as Env;
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({id:'test-message'})));
});
afterEach(()=>vi.unstubAllGlobals());

describe('POST /api/email/test', () => {
  it('requires the configured Origin before authentication',async()=>{
    const response=await app.fetch(request({cookie:ownerToken,origin:'https://other.test'}),env);
    expect(response.status).toBe(403); expect(fetch).not.toHaveBeenCalled(); expect(queries).toHaveLength(0);
  });
  it('rejects unauthenticated and unauthorized users',async()=>{
    expect((await app.fetch(request({origin:env.APP_ORIGIN}),env)).status).toBe(401);
    expect((await app.fetch(request({origin:env.APP_ORIGIN,cookie:otherToken}),env)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled(); expect(queries).toHaveLength(0);
  });
  it('requires the authorized user to exist in the database',async()=>{
    env.DB={prepare:()=>({bind:()=>({first:async()=>null})})} as unknown as D1Database;
    expect((await app.fetch(request({origin:env.APP_ORIGIN,cookie:ownerToken}),env)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('sends Persian UTF-8 text with configured addresses and a fresh key for each request without writing data',async()=>{
    for (let i=0;i<2;i++) expect((await app.fetch(request({origin:env.APP_ORIGIN,cookie:ownerToken}),env)).status).toBe(200);
    const calls=vi.mocked(fetch).mock.calls; expect(calls).toHaveLength(2);
    const first=calls[0][1] as RequestInit, second=calls[1][1] as RequestInit;
    const body=JSON.parse(first.body as string); expect(body.from).toBe(env.EMAIL_FROM); expect(body.to).toEqual([env.EMAIL_TO]);
    expect(body.subject).toBe('آزمایش ارسال ایمیل'); expect(body.text).toContain('ایمیل آزمایشی');
    expect(new Headers(first.headers).get('Idempotency-Key')).not.toBe(new Headers(second.headers).get('Idempotency-Key'));
    expect(queries).toHaveLength(4); expect(queries.every(q=>q.startsWith('SELECT'))).toBe(true);
  });
  it('returns a safe configuration error without sending when settings are missing',async()=>{
    env.EMAIL_API_TOKEN=''; const response=await app.fetch(request({origin:env.APP_ORIGIN,cookie:ownerToken}),env);
    expect(response.status).toBe(503); expect(await response.text()).not.toContain('test-secret-token'); expect(fetch).not.toHaveBeenCalled();
  });
  it('does not expose provider error content or credentials',async()=>{
    vi.mocked(fetch).mockResolvedValue(new Response('test-secret-token',{status:400}));
    const response=await app.fetch(request({origin:env.APP_ORIGIN,cookie:ownerToken}),env);
    expect(response.status).toBe(502); expect(await response.text()).not.toContain('test-secret-token');
  });
  it('rejects methods other than POST',async()=>{
    const response=await app.fetch(request({method:'GET',cookie:ownerToken}),env);
    expect(response.status).toBe(404); expect(fetch).not.toHaveBeenCalled();
  });
});
