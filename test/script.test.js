import { test } from 'node:test';
import assert from 'node:assert/strict';
import { step, checkScript, matchOption, matchTime, DEFAULT_SCRIPT } from '../src/script.js';
import { freeSlots, pickOffer, label, parseBusy, feed, at } from '../src/slots.js';
import { render, readWebhook, verifySignature, numberedPayload } from '../src/channels.js';

const S = checkScript(DEFAULT_SCRIPT);
const tz = 'Europe/London';
const ctx = (times) => ({ now: 0, offerTimes: (after = 0) => times.filter((t) => t > after).slice(0, 2), label: (ms) => label(ms, tz), longLabel: (ms) => label(ms, tz, { long: true }) });
const thu10 = at('2026-12-17', '10:00', tz), thu1430 = at('2026-12-17', '14:30', tz), fri9 = at('2026-12-18', '09:00', tz), fri15 = at('2026-12-18', '15:00', tz);

function talk(lines, times = [thu10, thu1430, fri9, fri15]) {
  let conv = { stage: 'new' };
  const said = [];
  for (const l of lines) {
    const r = step(S, conv, typeof l === 'string' ? { text: l } : l, ctx(times));
    conv = { ...conv, ...r.patch };
    said.push(r);
  }
  return { conv, said };
}

test('a lead goes from hello to a booked call', () => {
  const { conv, said } = talk(['Hi! Saw your reel about the 6-week program. How does it work?', "Get fit before my sister's wedding in March", 'No, first time', 'yes please', 'Thu 2:30 works!']);
  assert.equal(said[0].replies[0].text, "Thanks for reaching out! So I point you the right way, what's your main goal right now?");
  assert.deepEqual(said[2].replies[0].options.map((o) => o.title), ['Yes, please', 'Not now']);
  assert.deepEqual(said[3].replies[0].options.map((o) => o.title), ['Thu 10 AM', 'Thu 2:30 PM', 'Another time']);
  assert.equal(said[4].book, thu1430);
  assert.equal(said[4].replies[0].text, 'Booked. Maya will call you Thursday December 17 at 2:30 PM. Reply here if anything changes.');
  assert.equal(conv.stage, 'booked');
  assert.deepEqual(conv.answers, { goal: "Get fit before my sister's wedding in March", coached: 'No, first time' });
});

test('it understands buttons, numbers and plain words', () => {
  assert.equal(matchOption('2', null, ['No, first time', 'Yes']), 1);
  assert.equal(matchOption('the first one', null, ['No, first time', 'Yes']), 0);
  assert.equal(matchOption('yes I have', null, ['No, first time', 'Yes']), 1);
  assert.equal(matchOption('nope', null, ['Yes', 'No']), 1);
  assert.equal(matchOption('', 'opt:1', ['A', 'B']), 1);
  assert.equal(matchOption('banana', null, ['Yes', 'No']), -1);
  const l = (ms) => label(ms, tz);
  assert.equal(matchTime('2:30 is great', null, [thu10, thu1430], l), thu1430);
  assert.equal(matchTime('10am', null, [thu10, thu1430], l), thu10);
  assert.equal(matchTime('', `slot:${thu10}`, [thu10, thu1430], l), thu10);
  assert.equal(matchTime('whenever', null, [thu10, thu1430], l), null);
  assert.equal(numberedPayload('2', [{ id: 'a' }, { id: 'b' }]), 'b');
});

test('it hands tricky messages to you, says it is automated when asked, and stops when told', () => {
  let r = talk(['hi', 'how much does it cost?']);
  assert.equal(r.conv.stage, 'handoff');
  assert.match(r.said[1].needsYou, /"cost"/);
  assert.equal(r.said[1].replies[0].text, "Good question. I'll get Maya to answer that personally.");
  r = talk(['hi', 'are you a bot?', 'ok', 'lose weight']);
  assert.equal(r.said[1].replies[0].text, "I'm Maya's automated assistant. I can book you a call, or ask Maya to reply. Which would you like?");
  assert.equal(r.said[2].replies[0].text, "So I point you the right way, what's your main goal right now?");
  assert.equal(r.said[3].replies[0].text, 'Have you worked with a coach before?');
  r = talk(['hi', 'STOP']);
  assert.equal(r.conv.stage, 'stopped');
  assert.equal(talk(['hi', 'STOP', 'hello again']).said[2].replies.length, 0);
  r = talk(['hi', 'tone up', 'banana', 'still banana']);
  assert.equal(r.said[2].replies[0].text, "Sorry, I didn't catch that. Which of these is closest?");
  assert.equal(r.conv.stage, 'handoff');
  r = talk(['hi', 'tone up', 'no', 'yes', 'none of these work', 'neither', 'no']);
  assert.deepEqual(r.said[4].replies[0].options.map((o) => o.title), ['Fri 9 AM', 'Fri 3 PM', 'Another time']);
  r = talk(['hi', 'tone up', 'no', 'yes', 'none', 'none', 'none']);
  assert.equal(r.conv.stage, 'handoff');
  r = talk(['hi', 'tone up', 'no', 'not now']);
  assert.equal(r.conv.stage, 'closed');
  assert.equal(talk(['hi', 'tone up', 'no', 'not now', 'thanks!']).said[4].replies.length, 0);
});

test('free times skip bookings, busy calendar events and short notice', () => {
  const hours = { tz, days: [1, 2, 3, 4, 5], from: '09:00', to: '11:00', length: 30, buffer: 0, noticeHours: 2, horizonDays: 3 };
  const now = Date.parse('2026-12-14T08:00:00Z'); // Monday, 8 am in London
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;TZID=Europe/London:20261214T100000\r\nDTEND;TZID=Europe/London:20261214T103000\r\nSUMMARY:Gym\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:20261215T090000Z\r\nDTEND:20261215T100000Z\r\nTRANSP:TRANSPARENT\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261216\r\nDTEND;VALUE=DATE:20261217\r\nSUMMARY:Holiday\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  const busy = parseBusy(ics, { tz });
  assert.equal(busy.length, 2, 'free events are skipped');
  const free = freeSlots(hours, busy, now);
  const labels = free.map((t) => label(t, tz));
  assert.deepEqual(labels, ['Mon 10:30 AM', 'Tue 9 AM', 'Tue 9:30 AM', 'Tue 10 AM', 'Tue 10:30 AM', 'Thu 9 AM', 'Thu 9:30 AM', 'Thu 10 AM', 'Thu 10:30 AM']);
  assert.deepEqual(pickOffer(free, 2).map((t) => label(t, tz)), ['Mon 10:30 AM', 'Tue 9 AM']);
  const f = feed('Coach Maya calls', [{ id: 'bk_1', start: free[0], end: free[0] + 30 * 60e3, title: 'Call with Priya', notes: 'Goal: fit, by March', status: 'booked' }], now);
  assert.match(f, /DTSTART:20261214T103000Z\r\n/);
  assert.match(f, /DESCRIPTION:Goal: fit\\, by March/);
});

test('replies use buttons where Meta allows them, and lists where it doesn\'t', async () => {
  const two = render('whatsapp', '447700900111', { text: 'Pick one', options: [{ id: 'a', title: 'Yes, please' }, { id: 'b', title: 'Not now' }] });
  assert.equal(two.interactive.type, 'button');
  const four = render('whatsapp', '447700900111', { text: 'Pick one', options: [1, 2, 3, 4].map((n) => ({ id: `o${n}`, title: `Option ${n}` })) });
  assert.equal(four.interactive.type, 'list');
  const long = render('instagram', '123', { text: 'Pick one', options: [{ id: 'a', title: 'A very long answer that goes past twenty characters' }, { id: 'b', title: 'B' }] });
  assert.match(long.message.text, /1\. A very long answer/);
  const quick = render('instagram', '123', { text: 'Pick one', options: [{ id: 'a', title: 'Thu 2:30 PM' }] });
  assert.deepEqual(quick.message.quick_replies, [{ content_type: 'text', title: 'Thu 2:30 PM', payload: 'a' }]);
  const parsed = readWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: '1' }, contacts: [{ wa_id: '44', profile: { name: 'Priya' } }], messages: [{ from: '44', id: 'x', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'offer:yes', title: 'Yes, please' } } }] } }] }] });
  assert.deepEqual([parsed[0].payload, parsed[0].name, parsed[0].text], ['offer:yes', 'Priya', 'Yes, please']);
  assert.equal(await verifySignature('s', '{"a":1}', 'sha256=' + 'bad'), false);
});
