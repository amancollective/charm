import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, wa, ig, APP_SECRET } from './helpers.js';

test('Meta can check the webhook address, and only signed webhooks are read', async () => {
  const t = await start();
  try {
    const ok = await fetch(`${t.base}/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-me-please&hub.challenge=1158201444`);
    assert.equal(await ok.text(), '1158201444');
    const bad = await fetch(`${t.base}/webhooks/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`);
    assert.equal(bad.status, 403);
    await t.setup();
    assert.equal(await t.post(wa('447700900111', { text: 'hi' }), 'wrong-secret'), 401);
    assert.equal(t.meta.sent.length, 0);
  } finally { await t.stop(); }
});

test('a WhatsApp lead is answered, qualified and booked, with buttons', async () => {
  const t = await start();
  try {
    const s = await t.setup();
    assert.equal(s.w.status, 200, JSON.stringify(s.w.data));
    assert.equal(s.w.data.message, 'Connected Coach Maya +44 7700 900123.');
    assert.equal(JSON.stringify(s.w.data).includes('good-token'), false, 'tokens never go back to the browser');
    const lead = '447700900111';
    assert.equal(await t.post(wa(lead, { text: 'Hi! Saw your reel about the 6-week program. How does it work?' })), 200);
    assert.equal(t.last().path, '/v25.0/109876543210/messages');
    assert.equal(t.last().body.to, lead);
    assert.match(t.last().body.text.body, /^Thanks for reaching out! So I point you the right way/);
    await t.post(wa(lead, { text: "Get fit before my sister's wedding in March" }));
    assert.equal(t.last().body.interactive.type, 'button');
    await t.post(wa(lead, { button: { id: 'opt:0', title: 'No, first time' } }));
    await t.post(wa(lead, { button: { id: 'offer:yes', title: 'Yes, please' } }));
    // Monday 14 December, 3 pm in London: the first free times are Monday 5 pm (too late), so Tuesday.
    const buttons = t.last().body.interactive.action.buttons.map((b) => b.reply.title);
    assert.deepEqual(buttons, ['Tue 9 AM', 'Tue 12 PM', 'Another time']);
    await t.post(wa(lead, { text: '12 works' }));
    assert.match(t.last().body.text.body, /^Booked\. Maya will call you Tuesday December 15 at 12 PM\./);
    const st = (await t.dash('GET', '/api/state')).data;
    assert.equal(st.bookings.length, 1);
    assert.equal(st.bookings[0].title, 'Call with Priya');
    assert.match(st.bookings[0].notes, /Have you worked with a coach before\? No, first time/);
    assert.equal(st.conversations[0].stage, 'booked');
    assert.equal(st.conversations[0].messages.length, 10);
    // The same webhook twice is handled once.
    const before = t.meta.sent.length;
    const again = wa(lead, { text: 'hello?' });
    await t.post(again); await t.post(again);
    assert.equal(t.meta.sent.length, before + 1);
    assert.match((await t.dash('GET', '/api/state')).data.conversations[0].needsYou, /wrote again after booking/);
    // The calendar feed has the call.
    const key = st.businesses[0].shareKey;
    const ics = await (await fetch(`${t.base}/calendar/${key}.ics`)).text();
    assert.match(ics, /SUMMARY:Call with Priya/);
    assert.match(ics, /DTSTART:20261215T120000Z/);
    assert.equal((await fetch(`${t.base}/calendar/not-the-right-key-at-all.ics`)).status, 404);
  } finally { await t.stop(); }
});

test('two leads can\'t book the same time, and a busy calendar counts', async () => {
  const t = await start();
  try {
    const { id } = await t.setup();
    t.meta.ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261215T090000Z\r\nDTEND:20261215T091500Z\r\nSUMMARY:Dentist\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    await t.dash('POST', `/api/businesses/${id}`, { busyUrl: 'webcal://calendar.example/private.ics' });
    const go = async (lead) => { await t.post(wa(lead, { text: 'hi' })); await t.post(wa(lead, { text: 'tone up' })); await t.post(wa(lead, { text: '1' })); await t.post(wa(lead, { text: 'yes' })); };
    await go('447700900111');
    const first = t.last().body.interactive.action.buttons.map((b) => b.reply.title);
    assert.deepEqual(first, ['Tue 9:15 AM', 'Tue 12:15 PM', 'Another time'], 'the dentist at 9 is busy');
    await go('447700900222');
    await t.post(wa('447700900111', { text: '9:15' }));
    assert.match(t.meta.sent.filter((m) => m.body.to === '447700900111').pop().body.text.body, /Tuesday December 15 at 9:15 AM/);
    await t.post(wa('447700900222', { text: '9:15' }));
    const second = t.meta.sent.filter((m) => m.body.to === '447700900222').pop().body;
    assert.match(second.interactive.body.text, /just taken/);
    assert.equal((await t.dash('GET', '/api/state')).data.bookings.length, 1);
  } finally { await t.stop(); }
});

test('on Instagram, a reply from the app makes Charm step back', async () => {
  const t = await start();
  try {
    await t.setup();
    const lead = '6543210987654321';
    await t.post(ig(lead, { text: 'hey! how does the program work?' }));
    assert.equal(t.last().host, 'graph.instagram.com');
    assert.equal(t.last().body.recipient.id, lead);
    // Meta echoes what Charm sent; that changes nothing.
    await t.post(ig(lead, { text: t.last().body.message.text, echo: true, mid: t.last().id }));
    await t.post(ig(lead, { text: 'lose weight' }));
    assert.deepEqual(t.last().body.message.quick_replies.map((q) => q.title), ['No, first time', 'Yes']);
    await t.post(ig(lead, { text: 'Yes', quick: 'opt:1' }));
    // Maya answers in the Instagram app.
    const n = t.meta.sent.length;
    await t.post(ig(lead, { text: 'Hey! Maya here, I saw your message.', echo: true }));
    await t.post(ig(lead, { text: 'oh hi Maya!' }));
    assert.equal(t.meta.sent.length, n, 'Charm stays quiet');
    let c = (await t.dash('GET', '/api/state')).data.conversations[0];
    assert.equal(c.stage, 'paused');
    assert.deepEqual(c.contact, { id: lead, name: 'Priya Shah', handle: '@priya.moves' });
    assert.equal(c.messages.filter((m) => m.by === 'person').length, 1);
    // Hand it back from the dashboard; Charm carries on from where it was.
    await t.dash('POST', `/api/conversations/${c.id}/handback`);
    await t.post(ig(lead, { text: 'yes please' }));
    assert.match(t.last().body.message.text, /^Two times this week:/);
    // Reply as yourself from the dashboard.
    const r = await t.dash('POST', `/api/conversations/${c.id}/reply`, { text: 'Or pick any time that suits you.' });
    assert.equal(r.status, 200);
    c = r.data.conversations[0];
    assert.equal(c.stage, 'paused');
    assert.equal(t.last().body.message.text, 'Or pick any time that suits you.');
  } finally { await t.stop(); }
});

test('a lead past the 24-hour window is shown as needing you', async () => {
  const t = await start();
  try {
    await t.setup();
    t.meta.fail = { message: '(#131047) Re-engagement message', code: 131047 };
    await t.post(wa('447700900333', { text: 'hi' }));
    const c = (await t.dash('GET', '/api/state')).data.conversations[0];
    assert.match(c.needsYou, /24 hours/);
    const bad = await t.dash('POST', '/api/businesses/' + c.business + '/channels', { channel: 'instagram', account: '17841400000000001', token: 'wrong-token-0123456789abcdef' });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /didn't accept that token/);
  } finally { await t.stop(); }
});

test('an agency\'s client sees only their own business, without the dashboard password', async () => {
  const t = await start({ env: { CHARM_PASSWORD: 'correct horse battery' } });
  try {
    assert.equal((await t.dash('GET', '/api/state')).status, 401);
    const login = await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Charm': '1' }, body: JSON.stringify({ password: 'correct horse battery' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const h = { 'Content-Type': 'application/json', 'X-Charm': '1', Cookie: cookie };
    const a = await (await fetch(`${t.base}/api/businesses`, { method: 'POST', headers: h, body: JSON.stringify({ name: 'Glow Dental', script: { host: 'Dr Lee' } }) })).json();
    await fetch(`${t.base}/api/businesses`, { method: 'POST', headers: h, body: JSON.stringify({ name: 'Forge Gym' }) });
    const key = a.businesses.find((b) => b.name === 'Glow Dental').shareKey;
    const client = await (await fetch(`${t.base}/api/client/${key}`)).json();
    assert.deepEqual(client.businesses.map((b) => b.name), ['Glow Dental']);
    assert.equal(client.businesses[0].shareKey, undefined);
    assert.equal(client.logs.length, 0);
    assert.equal((await fetch(`${t.base}/api/client/${'x'.repeat(24)}`)).status, 404);
  } finally { await t.stop(); }
});
