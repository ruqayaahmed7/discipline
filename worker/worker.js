// Discipline OS push worker (Cloudflare Workers + KV)
// Bindings: KV (KV namespace). Secrets: VAPID_JWK (private JWK, from the app), APP_KEY (your own pass code).
// Cron trigger: * * * * *
const ORIGINS = ['https://ruqayaahmed7.github.io', 'http://localhost:8911'];
const SUBJECT = 'https://ruqayaahmed7.github.io/discipline/';
const MAX_PER_DAY = 40, LATE_MS = 10 * 60000;
const te = new TextEncoder();
const b64d = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
const b64e = u => btoa(String.fromCharCode(...new Uint8Array(u))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length } return o };

function cors(req) {
  const o = req.headers.get('Origin');
  return { 'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0], 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,X-Key', 'Vary': 'Origin' };
}
const J = (req, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(req) } });
function same(a, b) { a = te.encode(a || ''); b = te.encode(b || ''); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0 }

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
// RFC 8291 / 8188 aes128gcm
export async function encrypt(sub, text) {
  const ua = b64d(sub.keys.p256dh), auth = b64d(sub.keys.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const sec = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(auth, sec, cat(te.encode('WebPush: info\0'), ua, asPub), 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(te.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([65]), asPub, ct);
}
export async function vapid(env, endpoint) {
  const jwk = JSON.parse(env.VAPID_JWK);
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const h = b64e(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const c = b64e(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 4 * 3600, sub: SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(h + '.' + c));
  const pub = b64e(cat(new Uint8Array([4]), b64d(jwk.x), b64d(jwk.y)));
  return `vapid t=${h}.${c}.${b64e(sig)}, k=${pub}`;
}
export async function sendPush(env, sub, msg, fetchFn = fetch) {
  const body = await encrypt(sub, JSON.stringify(msg));
  const r = await fetchFn(sub.endpoint, { method: 'POST', body, headers: { Authorization: await vapid(env, sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '900', Urgency: msg.crit ? 'high' : 'normal', Topic: (msg.tag || 'disc').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'disc' } });
  return r.status;
}
const bagDay = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);

async function getDev(env, id) { return JSON.parse(await env.KV.get('dev:' + id) || 'null') }
async function putDev(env, id, d) { await env.KV.put('dev:' + id, JSON.stringify(d)) }

export async function runDue(env, now = Date.now(), fetchFn = fetch) {
  const idx = JSON.parse(await env.KV.get('idx') || '[]'); const out = [];
  for (const id of idx) {
    const d = await getDev(env, id); if (!d || !d.sub || d.gone) continue;
    const day = bagDay(); d.n = d.n && d.n.day === day ? d.n : { day, c: 0 }; d.sent = d.sent || {};
    let ch = false;
    for (const it of (d.items || [])) {
      if (it.at > now || now - it.at > LATE_MS || d.sent[it.id]) continue;
      if (d.n.c >= MAX_PER_DAY) break;
      d.sent[it.id] = now; d.n.c++; ch = true;
      const st = await sendPush(env, d.sub, { title: it.title, body: it.body, tag: it.tag, url: it.url, crit: it.crit }, fetchFn).catch(() => 0);
      out.push([id, it.id, st]); d.ls = st;
      if (st === 404 || st === 410) { d.gone = 1; break }
    }
    if (ch) { for (const k in d.sent) if (now - d.sent[k] > 2 * 86400000) delete d.sent[k]; await putDev(env, id, d) }
  }
  return out;
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(req) });
    const u = new URL(req.url);
    if (req.method === 'GET' && u.pathname === '/') return J(req, { ok: true, ready: !!(env.KV && env.VAPID_JWK && env.APP_KEY), kv: !!env.KV, vapid: !!env.VAPID_JWK, key: !!env.APP_KEY });
    if (req.method === 'GET' && u.pathname === '/health') {
      const idx = JSON.parse(await env.KV.get('idx') || '[]'), out = [];
      for (const id of idx) { const d = await getDev(env, id); if (!d) continue; out.push({ sub: !!d.sub, gone: !!d.gone, items: (d.items || []).length, synced: d.synced ? new Date(d.synced).toISOString() : null, sentToday: d.n ? d.n.c : 0, lastSent: Object.values(d.sent || {}).sort().slice(-1).map(t => new Date(t).toISOString())[0] || null, lastStatus: d.ls || null }) }
      return J(req, { devices: out.length, list: out });
    }
    if (req.method !== 'POST') return J(req, { error: 'method' }, 405);
    if (!same(req.headers.get('X-Key'), env.APP_KEY)) return J(req, { error: 'key' }, 401);
    if (u.pathname === '/ping') return J(req, { ok: true });
    let b; try { b = await req.json() } catch (e) { return J(req, { error: 'json' }, 400) }
    const id = String(b.id || ''); if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return J(req, { error: 'id' }, 400);
    if (u.pathname === '/sub') {
      const s = b.sub; if (!s || !/^https:\/\//.test(s.endpoint || '') || !s.keys || !s.keys.p256dh || !s.keys.auth) return J(req, { error: 'sub' }, 400);
      const idx = JSON.parse(await env.KV.get('idx') || '[]');
      if (!idx.includes(id)) { if (idx.length >= 4) return J(req, { error: 'full' }, 403); idx.push(id); await env.KV.put('idx', JSON.stringify(idx)) }
      const d = (await getDev(env, id)) || {}; d.sub = { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }; delete d.gone; await putDev(env, id, d);
      return J(req, { ok: true });
    }
    const d = await getDev(env, id); if (!d) return J(req, { error: 'nodev' }, 404);
    if (u.pathname === '/plan') {
      const now = Date.now();
      d.items = (Array.isArray(b.items) ? b.items : []).slice(0, 90).map(x => ({ id: String(x.id).slice(0, 60), at: +x.at, title: String(x.title || '').slice(0, 80), body: String(x.body || '').slice(0, 160), tag: String(x.tag || '').slice(0, 40), url: String(x.url || './').slice(0, 80), crit: !!x.crit })).filter(x => x.at > now - LATE_MS && x.at < now + 2 * 86400000);
      d.synced = now; await putDev(env, id, d); return J(req, { ok: true, n: d.items.length });
    }
    if (u.pathname === '/test') {
      if (!d.sub || d.gone) return J(req, { error: 'nosub' }, 410);
      const st = await sendPush(env, d.sub, { title: 'تجربة من الانضباط', body: 'وصل من Cloudflare والتطبيق مو شرط يكون مفتوح.', tag: 'test', url: './?r=test' }).catch(e => 'err:' + (e && e.message));
      if (st === 404 || st === 410) { d.gone = 1; await putDev(env, id, d) }
      return J(req, { ok: st === 201 || st === 200, status: st });
    }
    return J(req, { error: 'path' }, 404);
  },
  async scheduled(ev, env, ctx) { ctx.waitUntil(runDue(env)) }
};
