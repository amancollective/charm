import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../server.mjs';

export const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
export const APP_SECRET = 'meta-app-secret-for-tests';

/** A pretend Meta: checks tokens, takes sent messages, and serves a busy calendar. */
export function fakeMeta() {
  const meta = { sent: [], n: 0, fail: null, ics: null };
  meta.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const auth = init.headers?.Authorization ?? '';
    const json = (s, d) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } });
    if (u.host === 'calendar.example') return meta.ics ? new Response(meta.ics, { status: 200 }) : new Response('nope', { status: 500 });
    if (!auth.endsWith('good-token-0123456789abcdef')) return json(401, { error: { message: 'Invalid OAuth access token.', code: 190 } });
    if (init.method !== 'POST') {
      if (u.host === 'graph.facebook.com') return json(200, { display_phone_number: '+44 7700 900123', verified_name: 'Coach Maya', id: u.pathname.split('/').pop() });
      if (u.pathname.endsWith('/me')) return json(200, { user_id: '17841400000000001', username: 'coach.maya' });
      return json(200, { name: 'Priya Shah', username: 'priya.moves' });
    }
    if (meta.fail) { const f = meta.fail; meta.fail = null; return json(400, { error: f }); }
    const body = JSON.parse(init.body);
    const id = `${u.host === 'graph.facebook.com' ? 'wamid' : 'mid'}.${++meta.n}`;
    meta.sent.push({ host: u.host, path: u.pathname, body, id });
    return u.host === 'graph.facebook.com' ? json(200, { messaging_product: 'whatsapp', contacts: [{ wa_id: body.to }], messages: [{ id }] }) : json(200, { recipient_id: body.recipient.id, message_id: id });
  };
  return meta;
}

let seq = 0;
/** A WhatsApp webhook body with one message from a lead. */
export function wa(from, { text, button, name = 'Priya' } = {}) {
  const m = { from, id: `wamid.in${++seq}`, timestamp: '1766059200', ...(button ? { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: button.id, title: button.title } } } : { type: 'text', text: { body: text } }) };
  return { object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '447700900123', phone_number_id: '109876543210' }, contacts: [{ profile: { name }, wa_id: from }], messages: [m] } }] }] };
}
/** An Instagram webhook body: a lead's message, or an echo of one the business sent. */
export function ig(from, { text, quick, echo = false, mid } = {}) {
  const account = '17841400000000001';
  return { object: 'instagram', entry: [{ id: account, time: 1766059200, messaging: [{ sender: { id: echo ? account : from }, recipient: { id: echo ? from : account }, timestamp: 1766059200000, message: { mid: mid ?? `ig.in${++seq}`, text, ...(quick ? { quick_reply: { payload: quick } } : {}), ...(echo ? { is_echo: true } : {}) } }] }] };
}

export async function start({ env = {}, at = '2026-12-14T15:00:00Z' } = {}) {
  const dir = tmp('charm-');
  const clock = { t: Date.parse(at) };
  const meta = fakeMeta();
  const logs = [];
  const server = await createServer({ env: { CHARM_SECRET: 'test-secret', META_APP_SECRET: APP_SECRET, CHARM_VERIFY_TOKEN: 'verify-me-please', ...env }, dataDir: dir, now: () => clock.t, fetch: meta.fetch, log: (x) => logs.push(String(x?.stack ?? x)) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dash = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Charm': '1' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  const post = async (body, secret = APP_SECRET) => {
    const raw = JSON.stringify(body);
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const res = await fetch(`${base}/webhooks/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body: raw });
    await new Promise((r) => setTimeout(r, 20));
    await server.charm.idle();
    return res.status;
  };
  /** Sets up Coach Maya with WhatsApp and Instagram connected. Hours in London, weekdays 9 to 5. */
  const setup = async () => {
    const b = await dash('POST', '/api/businesses', { name: 'Coach Maya', hours: { tz: 'Europe/London', days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00', length: 15, noticeHours: 2 } });
    const id = b.data.business;
    const w = await dash('POST', `/api/businesses/${id}/channels`, { channel: 'whatsapp', account: '109876543210', token: 'good-token-0123456789abcdef' });
    const i = await dash('POST', `/api/businesses/${id}/channels`, { channel: 'instagram', account: '17841400000000001', token: 'good-token-0123456789abcdef' });
    return { id, w, i };
  };
  const last = () => meta.sent[meta.sent.length - 1];
  const stop = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); };
  return { server, charm: server.charm, base, dash, post, setup, meta, last, clock, stop, logs };
}
