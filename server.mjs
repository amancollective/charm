// Runs Charm.
//   /webhooks/meta          where Meta sends new Instagram and WhatsApp messages
//   /calendar/<key>.ics     a business's bookings, to add to the calendar you already use
//   /app/                   the dashboard: conversations, bookings, scripts and channels
//   /app/#/client/<key>     a read-only view of one business, for an agency's client
// Settings:
//   PORT, HOST              where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   CHARM_PASSWORD          your dashboard password (needed when not on your own computer)
//   CHARM_SECRET            seals the Meta access tokens, and signs sign-ins. Keep it safe.
//   CHARM_VERIFY_TOKEN      the verify token you type in Meta's webhook settings
//   META_APP_SECRET         your Meta app's secret, to check that webhooks came from Meta
//   INSTAGRAM_APP_SECRET    your Instagram app secret, if Instagram webhooks are signed with it
//   META_GRAPH_VERSION      the Graph API version to call (default v25.0)
//   CHARM_PUBLIC_URL        the https address of this server, for the webhook and calendar links
//   CHARM_DATA_DIR          where everything is kept (default ./data)
//   CHARM_TRUST_PROXY       set to 1 behind a proxy such as Render's
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Charm, dashboard } from './src/core.js';
import { verifySignature } from './src/channels.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: f = globalThis.fetch } = {}) {
  const dir = dataDir ?? env.CHARM_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.CHARM_PASSWORD || '';
  const trustProxy = env.CHARM_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const charm = await Charm.create({ store, secret: secret.toString('base64'), fetch: f, now, graphVersion: env.META_GRAPH_VERSION || undefined, log, lookupProfiles: true });
  const appSecrets = [env.META_APP_SECRET, env.INSTAGRAM_APP_SECRET].filter(Boolean);

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readRaw(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.', 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  const readJson = async (req, max = 200000) => { const t = (await readRaw(req, max)).toString('utf8'); try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); } };
  const shareBiz = (key) => store.businesses.find((b) => b.shareKey && key.length >= 20 && sameText(b.shareKey, key)) ?? null;

  async function meta(req, res, url) {
    if (req.method === 'GET') {
      const q = url.searchParams;
      if (q.get('hub.mode') === 'subscribe' && env.CHARM_VERIFY_TOKEN && sameText(q.get('hub.verify_token') ?? '', env.CHARM_VERIFY_TOKEN)) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(String(q.get('hub.challenge') ?? '')); }
      return send(res, 403, { error: 'The verify token doesn\'t match CHARM_VERIFY_TOKEN.' });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
    const raw = await readRaw(req, 1e6);
    if (!appSecrets.length) { log('A webhook came, but META_APP_SECRET isn\'t set, so Charm can\'t check it came from Meta.'); return send(res, 503, { error: 'Not set up yet.' }); }
    let ok = false;
    for (const s of appSecrets) if (await verifySignature(s, raw, req.headers['x-hub-signature-256'])) ok = true;
    if (!ok) return send(res, 401, { error: 'The signature doesn\'t match.' });
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'Not JSON.' }); }
    // Answer Meta straight away, then reply to the lead.
    send(res, 200, { ok: true });
    charm.webhook(body).catch((e) => log(e));
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if ((m = route.match(/^\/api\/client\/([A-Za-z0-9_-]+)$/)) && method === 'GET') {
      const b = shareBiz(m[1]);
      if (!b) return send(res, 404, { error: 'That link isn\'t right, or was turned off.' });
      return send(res, 200, { client: true, ...charm.state({ business: b.id }) });
    }
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-charm'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set CHARM_PASSWORD to sign in from another device.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-charm'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' ? {} : await readJson(req);
    const r = await dashboard(charm, method, route, body);
    if (r) return send(res, r.status, { passwordSet: Boolean(password), publicUrl: env.CHARM_PUBLIC_URL || null, verifyTokenSet: Boolean(env.CHARM_VERIFY_TOKEN), appSecretSet: appSecrets.length > 0, ...r.data });
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let m;
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname === '/webhooks/meta') return await meta(req, res, url);
      if ((m = url.pathname.match(/^\/calendar\/([A-Za-z0-9_-]+)\.ics$/))) {
        const b = shareBiz(m[1]);
        if (!b) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(charm.feed(b));
      }
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => store.flush());
  Object.assign(server, { store, charm, password });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Charm is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No CHARM_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.META_APP_SECRET) console.log('  No META_APP_SECRET set, so Charm turns down webhooks until it is.');
  });
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
