import { SignJWT, jwtVerify, createRemoteJWKSet } from 'jose';
import type { Env } from './types';
const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const key = (env: Env) => new TextEncoder().encode(env.SESSION_SECRET);
const cookie = (name: string, value: string, maxAge: number, _secure: boolean) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const getCookie = (request: Request, name: string) => request.headers.get('Cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
const signed = (env: Env, payload: Record<string, unknown>, expires: string) => new SignJWT(payload).setProtectedHeader({alg:'HS256'}).setIssuedAt().setExpirationTime(expires).sign(key(env));
export async function session(request: Request, env: Env): Promise<string | null> {
  const token = getCookie(request,'session'); if (!token || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return null;
  try { const {payload} = await jwtVerify(token,key(env),{algorithms:['HS256']}); if (payload.kind !== 'session' || payload.sub !== env.GOOGLE_ALLOWED_SUB || typeof payload.sid !== 'string') return null; const active = await env.DB.prepare("SELECT s.session_id FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.session_id=? AND u.google_sub=? AND s.expires_at>?").bind(payload.sid,payload.sub,new Date().toISOString()).first(); return active ? payload.sub : null; } catch { return null; }
}
export async function authRoute(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url), secure = url.protocol === 'https:';
  if (url.pathname === '/auth/logout' && request.method === 'POST') { const token=getCookie(request,'session'); if (token && env.SESSION_SECRET?.length >= 32) { const verified = await jwtVerify(token,key(env),{algorithms:['HS256']}).catch(() => null); if (verified?.payload.kind === 'session' && typeof verified.payload.sid === 'string') await env.DB.prepare('DELETE FROM auth_sessions WHERE session_id=?').bind(verified.payload.sid).run(); } return new Response(null,{status:204,headers:{'Set-Cookie':cookie('session','',0,secure)}}); }
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_ALLOWED_SUB || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return new Response('Authentication is not configured', {status:503});
  if (url.origin !== env.APP_ORIGIN) return new Response('Invalid application origin',{status:400});
  if (url.pathname === '/auth/google') {
    const state = crypto.randomUUID(), nonce = crypto.randomUUID(), verifier = crypto.randomUUID() + crypto.randomUUID();
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
    const token = await signed(env,{kind:'oauth',state,nonce,verifier},'10m');
    const params = new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:env.APP_ORIGIN+'/auth/callback',response_type:'code',scope:'openid email',state,nonce,code_challenge:challenge,code_challenge_method:'S256'});
    return new Response(null,{status:302,headers:{Location:'https://accounts.google.com/o/oauth2/v2/auth?'+params,'Set-Cookie':cookie('oauth',token,600,secure)}});
  }
  if (url.pathname === '/auth/callback') {
    try {
      const token = getCookie(request,'oauth'); if (!token) throw Error();
      const {payload} = await jwtVerify(token,key(env),{algorithms:['HS256']});
      if (payload.kind !== 'oauth' || payload.state !== url.searchParams.get('state') || !url.searchParams.get('code')) throw Error();
      const result = await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:url.searchParams.get('code')!,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:env.APP_ORIGIN+'/auth/callback',grant_type:'authorization_code',code_verifier:String(payload.verifier)})});
      if (!result.ok) throw Error(); const data = await result.json() as {id_token:string};
      const verified = await jwtVerify(data.id_token,jwks,{issuer:['https://accounts.google.com','accounts.google.com'],audience:env.GOOGLE_CLIENT_ID});
      if (verified.payload.nonce !== payload.nonce || verified.payload.sub !== env.GOOGLE_ALLOWED_SUB) throw Error();
      await env.DB.prepare('INSERT OR IGNORE INTO users(google_sub) VALUES (?)').bind(verified.payload.sub).run();
      if (verified.payload.email_verified === true && typeof verified.payload.email === 'string' && verified.payload.email.trim())
        await env.DB.prepare('UPDATE users SET email=? WHERE google_sub=?').bind(verified.payload.email.trim(),verified.payload.sub).run();
      const sid = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO auth_sessions(session_id,user_id,expires_at) SELECT ?,id,? FROM users WHERE google_sub=?").bind(sid,new Date(Date.now()+604800000).toISOString(),verified.payload.sub).run();
      const sessionToken = await signed(env,{kind:'session',sub:verified.payload.sub,sid},'7d');
      const headers = new Headers({Location:'/'}); headers.append('Set-Cookie',cookie('oauth','',0,secure)); headers.append('Set-Cookie',cookie('session',sessionToken,604800,secure)); return new Response(null,{status:302,headers});
    } catch { return new Response(null,{status:302,headers:{Location:'/?error=auth','Set-Cookie':cookie('oauth','',0,secure)}}); }
  }
  return new Response('Not found',{status:404});
}
