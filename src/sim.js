// The demo's pretend Meta and leads: webhook bodies shaped like Meta's, a send function
// that keeps what Charm would have sent, and three businesses with a few conversations.

let n = 0;
/** A WhatsApp webhook body with one message from a lead. */
export function waBody(account, from, name, { text, payload, title }) {
  const m = { from, id: `wamid.demo${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), ...(payload ? { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: payload, title: title ?? text } } } : { type: 'text', text: { body: text } }) };
  return { object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: account }, contacts: [{ profile: { name }, wa_id: from }], messages: [m] } }] }] };
}
/** An Instagram webhook body with one message from a lead. */
export function igBody(account, from, { text, payload }) {
  return { object: 'instagram', entry: [{ id: account, time: Date.now(), messaging: [{ sender: { id: from }, recipient: { id: account }, timestamp: Date.now(), message: { mid: `ig.demo${++n}`, text, ...(payload ? { quick_reply: { payload } } : {}) } }] }] };
}

/** A send function for the demo: nothing leaves the browser. */
export function demoSend(outbox) {
  return async (config, to, reply) => { const id = `demo.${++n}`; outbox.push({ channel: config.channel, account: config.account, to, reply, id }); return id; };
}

export const DEMO = {
  maya: { wa: '109876543210', ig: '17841400000000001' },
  glow: { wa: '109876543299' },
  forge: { ig: '17841400000000077' },
};

/** Three businesses, with a few conversations already had. */
export async function demoSetup(charm) {
  const box = charm.box;
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
  const maya = charm.addBusiness({ name: 'Coach Maya', hours: { tz, days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00', length: 15, noticeHours: 2 } });
  const glow = charm.addBusiness({ name: 'Glow Dental', hours: { tz, days: [1, 2, 3, 4, 5, 6], from: '08:30', to: '18:00', length: 30, noticeHours: 4 }, script: {
    name: 'New patient consults', host: 'Dr Lee', greeting: 'Hi, thanks for messaging Glow Dental!',
    questions: [{ id: 'need', text: 'What would you like help with?', kind: 'choice', options: [{ label: 'Whitening' }, { label: 'Check-up' }, { label: 'Something else' }] }, { id: 'new', text: 'Have you been to Glow before?', kind: 'choice', options: [{ label: 'No, first time' }, { label: 'Yes' }] }],
    offer: 'Great. Would you like a free 30-minute consult with {host}?', handoffWords: ['pain', 'emergency', 'bleeding', 'swollen', 'price', 'cost', 'insurance'],
    booked: 'Booked. Your consult with {host} is on {when}. Reply here if anything changes.', disclosure: "I'm Glow Dental's automated assistant. I can book a consult, or get the team to reply. Which would you like?",
  } });
  const forge = charm.addBusiness({ name: 'Forge Gym', hours: { tz, days: [1, 2, 3, 4, 5, 6], from: '07:00', to: '20:00', length: 20, noticeHours: 1 }, script: {
    name: 'Trial week', host: 'Sam', greeting: 'Hey! Thanks for the message.',
    questions: [{ id: 'goal', text: 'What are you training for?', kind: 'text' }, { id: 'when', text: 'When do you usually like to train?', kind: 'choice', options: [{ label: 'Mornings' }, { label: 'Evenings' }, { label: 'Weekends' }] }],
    offer: 'Want to book a free intro session with {host}?', booked: "You're booked in with {host} on {when}. See you there!",
  } });
  const seal = async (token) => box.seal({ token });
  maya.channels.push({ channel: 'whatsapp', account: DEMO.maya.wa, label: 'Coach Maya +44 7700 900123', sealed: await seal('demo'), connectedAt: charm.store.iso() }, { channel: 'instagram', account: DEMO.maya.ig, label: '@coach.maya', sealed: await seal('demo'), connectedAt: charm.store.iso() });
  glow.channels.push({ channel: 'whatsapp', account: DEMO.glow.wa, label: 'Glow Dental +44 7700 900456', sealed: await seal('demo'), connectedAt: charm.store.iso() });
  forge.channels.push({ channel: 'instagram', account: DEMO.forge.ig, label: '@forge.gym', sealed: await seal('demo'), connectedAt: charm.store.iso() });
  charm.store.save();
  const wa = (acc, from, name, lines) => lines.reduce((p, l) => p.then(() => charm.webhook(waBody(acc, from, name, typeof l === 'string' ? { text: l } : l))), Promise.resolve());
  const ig = (acc, from, lines) => lines.reduce((p, l) => p.then(() => charm.webhook(igBody(acc, from, typeof l === 'string' ? { text: l } : l))), Promise.resolve());
  await wa(DEMO.maya.wa, '447700900111', 'Priya', ['Hi! Saw your reel about the 6-week program. How does it work?', "Get fit before my sister's wedding in March", { text: 'No, first time', payload: 'opt:0' }, { text: 'Yes, please', payload: 'offer:yes' }, '1']);
  await ig(DEMO.maya.ig, '6543210987654321', ['hey, is this program ok with a knee injury?']);
  await wa(DEMO.maya.wa, '447700900222', 'Tom', ['Hello, what does the program include?', 'build some muscle']);
  await wa(DEMO.glow.wa, '447700900333', 'Ana', ['Hi, I would like whiter teeth for my wedding', { text: 'Whitening', payload: 'opt:0' }, { text: 'No, first time', payload: 'opt:0' }, 'yes', 'the second one']);
  await wa(DEMO.glow.wa, '447700900444', 'Ben', ['I have a lot of pain in a back tooth, can you see me today?']);
  await ig(DEMO.forge.ig, '7777000011112222', ['how much is a membership?']);
  await ig(DEMO.forge.ig, '7777000011113333', ['hi! keen to try the gym', 'a half marathon', { text: 'Evenings', payload: 'opt:1' }, 'sure!', { text: 'x', payload: 'slot:other' }, '2']);
  const names = { '6543210987654321': ['Jess', '@jess.runs'], '7777000011112222': ['Omar', '@omar.lifts'], '7777000011113333': ['Kai', '@kai.k'] };
  for (const c of charm.store.data.conversations) if (names[c.contact.id]) { c.contact.name = names[c.contact.id][0]; c.contact.handle = names[c.contact.id][1]; }
  for (const bk of charm.store.data.bookings) { const c = charm.store.data.conversations.find((x) => x.id === bk.conversation); if (c && names[c.contact.id]) { bk.contact = c.contact.name; bk.title = `Call with ${c.contact.name}`; } }
  charm.store.save();
  return { maya, glow, forge };
}
