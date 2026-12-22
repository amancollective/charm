// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods.crypto = (function () {
// Random ids, hashes, and sealing the Meta access tokens, with WebCrypto, so the same
// code runs in Node and in the browser demo.
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A random id such as acc_k3j9x2m1q8w4. */
function newId(prefix, n = 12) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => ABC[b % 36]).join('');
}
/** A long random secret, as URL-safe base64. */
function newSecret(n = 32) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) { return hex(await subtle().digest('SHA-256', enc.encode(String(text)))); }

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle().sign('HMAC', key, enc.encode(String(text))));
}

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals and opens account secrets (the Meta access tokens) with AES-256-GCM. */
async function sealer(secret) {
  const raw = await subtle().digest('SHA-256', enc.encode(`charm-tokens:${secret}`));
  const key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(obj) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
      return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
    },
    async open(sealed) {
      const [v, iv, ct] = String(sealed ?? '').split('.');
      if (v !== 'v1') throw new Error('This token is in a format Charm doesn\'t know.');
      try {
        const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch { throw new Error('Charm couldn\'t open a saved token. Was CHARM_SECRET changed?'); }
    },
  };
}

return { newId, newSecret, sha256Hex, hmacHex, sealer };
})();
mods.store = (function () {
// Businesses, conversations, bookings and logs, kept in one JSON file (or in memory, for the demo).
const { newId } = mods.crypto;

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MAX = { messages: 200, logs: 500, ids: 5000 };

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, settings: { brandName: 'Charm' }, businesses: [], conversations: [], bookings: [], sent: [], seen: [], logs: [], ...(saved ?? {}) };
  }
  save() { this.persist?.save(this.data); }
  iso() { return new Date(this.now()).toISOString(); }

  get businesses() { return this.data.businesses; }
  business(id) { const b = this.data.businesses.find((x) => x.id === id); if (!b) throw new InputError('That business isn\'t here any more.', 404); return b; }
  addBusiness(b) { const biz = { id: newId('biz_'), createdAt: this.iso(), channels: [], ...b }; this.data.businesses.push(biz); this.save(); return biz; }
  updateBusiness(id, patch) { Object.assign(this.business(id), patch); this.save(); return this.business(id); }
  removeBusiness(id) {
    this.business(id);
    this.data.businesses = this.data.businesses.filter((x) => x.id !== id);
    this.data.conversations = this.data.conversations.filter((c) => c.business !== id);
    this.data.bookings = this.data.bookings.filter((b) => b.business !== id);
    this.save();
  }
  businessFor(channel, account) { return this.data.businesses.find((b) => b.channels.some((c) => c.channel === channel && c.account === String(account))) ?? null; }

  conversation(id) { const c = this.data.conversations.find((x) => x.id === id); if (!c) throw new InputError('That conversation isn\'t here any more.', 404); return c; }
  conversationWith(business, channel, contactId) { return this.data.conversations.find((c) => c.business === business && c.channel === channel && c.contact.id === contactId) ?? null; }
  addConversation(c) { const conv = { id: newId('cv_'), createdAt: this.iso(), updatedAt: this.iso(), stage: 'new', answers: {}, messages: [], needsYou: null, ...c }; this.data.conversations.unshift(conv); this.save(); return conv; }
  updateConversation(id, patch) { Object.assign(this.conversation(id), patch, { updatedAt: this.iso() }); this.save(); return this.conversation(id); }
  addMessage(id, m) {
    const c = this.conversation(id);
    c.messages.push({ at: this.iso(), ...m });
    if (c.messages.length > MAX.messages) c.messages.splice(0, c.messages.length - MAX.messages);
    c.updatedAt = this.iso();
    // Newest conversations first.
    this.data.conversations = [c, ...this.data.conversations.filter((x) => x !== c)];
    this.save();
  }

  addBooking(b) { const booking = { id: newId('bk_'), createdAt: this.iso(), status: 'booked', ...b }; this.data.bookings.push(booking); this.save(); return booking; }
  booking(id) { const b = this.data.bookings.find((x) => x.id === id); if (!b) throw new InputError('That booking isn\'t here any more.', 404); return b; }

  /** Meta message ids Charm sent, so an echo of one isn't mistaken for a person replying. */
  rememberSent(id) { if (!id) return; this.data.sent.push(id); if (this.data.sent.length > MAX.ids) this.data.sent.splice(0, this.data.sent.length - MAX.ids); }
  wasSent(id) { return Boolean(id) && this.data.sent.includes(id); }
  /** True the first time a message id is seen. Meta can deliver the same webhook more than once. */
  firstTime(id) { if (!id) return true; if (this.data.seen.includes(id)) return false; this.data.seen.push(id); if (this.data.seen.length > MAX.ids) this.data.seen.splice(0, this.data.seen.length - MAX.ids); return true; }

  log(level, business, text) {
    this.data.logs.unshift({ at: this.iso(), level, business, text: String(text).slice(0, 500) });
    if (this.data.logs.length > MAX.logs) this.data.logs.length = MAX.logs;
    this.save();
  }
}

/** Keeps the store in charm.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'charm.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, Store, fileStore };
})();
mods.script = (function () {
// Your setter script, and how Charm follows it.
// Charm doesn't write its own replies: every message it sends comes from your script.
// It works out what a lead meant with plain rules (a button, a number, a word from an
// option, a time), and passes anything it doesn't understand, or that you listed as
// needing a person, to you with the whole conversation.

const DEFAULT_SCRIPT = {
  name: '6-week program',
  host: 'Maya',
  greeting: 'Thanks for reaching out!',
  questions: [
    { id: 'goal', text: "So I point you the right way, what's your main goal right now?", kind: 'text' },
    { id: 'coached', text: 'Have you worked with a coach before?', kind: 'choice', options: [{ label: 'No, first time', fit: true }, { label: 'Yes', fit: true }] },
  ],
  offer: "Then the program's a good fit. Want a free 15-minute call with {host}?",
  times: 'Two times this week:',
  booked: 'Booked. {host} will call you {when}. Reply here if anything changes.',
  declined: 'No problem. If you change your mind, just message here.',
  notFit: "Thanks for telling me. It doesn't sound like the program is right for you just now, but you're welcome to message any time.",
  handoff: "Good question. I'll get {host} to answer that personally.",
  handoffWords: ['price', 'cost', 'how much', 'refund', 'injury', 'injured', 'pregnant', 'medical', 'doctor', 'pain', 'complaint'],
  disclosure: "I'm {host}'s automated assistant. I can book you a call, or ask {host} to reply. Which would you like?",
  stop: "Okay, I won't message again. Take care!",
  confused: "Sorry, I didn't catch that. Which of these is closest?",
  noTimes: "I'll ask {host} to suggest a time that suits you.",
};

const KINDS = ['text', 'choice', 'email', 'phone'];
const clean = (s, max = 600) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function checkScript(input = {}) {
  const s = { ...DEFAULT_SCRIPT, ...input };
  const out = {};
  for (const k of ['name', 'host', 'greeting', 'offer', 'times', 'booked', 'declined', 'notFit', 'handoff', 'disclosure', 'stop', 'confused', 'noTimes']) out[k] = clean(s[k]);
  // Saying it's automated, and stopping on "stop", can be reworded but not switched off.
  for (const k of ['disclosure', 'stop', 'confused', 'noTimes', 'times', 'handoff']) if (!out[k]) out[k] = DEFAULT_SCRIPT[k];
  if (!out.host) throw new Error('Say who the calls are with, such as Maya.');
  if (!out.offer) throw new Error('Write the offer: the message that asks if they want a call.');
  if (!out.booked.includes('{when}')) throw new Error('The booked message needs {when} in it, so the lead knows the time.');
  out.questions = (s.questions ?? []).slice(0, 10).map((q, i) => {
    const kind = KINDS.includes(q.kind) ? q.kind : q.options?.length ? 'choice' : 'text';
    const text = clean(q.text);
    if (!text) throw new Error(`Question ${i + 1} needs words.`);
    const o = { id: String(q.id || `q${i + 1}`).replace(/[^\w-]/g, '').slice(0, 30) || `q${i + 1}`, text, kind };
    if (kind === 'choice') {
      o.options = (q.options ?? []).map((x) => ({ label: clean(typeof x === 'string' ? x : x.label, 80), fit: typeof x === 'string' ? true : x.fit !== false })).filter((x) => x.label).slice(0, 10);
      if (o.options.length < 2) throw new Error(`Question ${i + 1} needs at least two answers to choose from.`);
    }
    return o;
  });
  if (!out.questions.length) throw new Error('Add at least one question.');
  out.handoffWords = (Array.isArray(s.handoffWords) ? s.handoffWords : String(s.handoffWords ?? '').split(',')).map((w) => clean(w, 40).toLowerCase()).filter(Boolean).slice(0, 50);
  return out;
}

const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
const norm = (s) => String(s ?? '').toLowerCase().replace(/[’']/g, "'").replace(/[^\p{L}\p{N}:' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const ORDINAL = { first: 1, '1st': 1, one: 1, second: 2, '2nd': 2, two: 2, third: 3, '3rd': 3, three: 3, fourth: 4, fifth: 5 };
const YES = /^(y|ya|yes|yeah|yep|yup|sure|ok|okay|sounds good|please|definitely|absolutely|let's do it|lets do it|i'd love that|id love that|go on|great|perfect)\b/;
const NO = /^(n|no|nope|nah|not now|not really|maybe later|no thanks|no thank you|not interested)\b/;
const STOP = /^(stop|unsubscribe|leave me alone|don't message me|dont message me|remove me)\b/;
const BOT = /\b(are you|is this|am i talking to) (a |an )?(bot|robot|ai|automated|real person|human|person|computer)\b|\b(bot|ai)\?/;
const THANKS = /^(thanks|thank you|thx|ty|great|perfect|awesome|cool|ok|okay|see you|👍|🙏)\b/;

/** Which option a reply means: by button, number, ordinal, or the option's words. Returns an index or -1. */
function matchOption(text, payload, labels) {
  if (payload && /^opt:\d+$/.test(payload)) { const i = Number(payload.slice(4)); return i < labels.length ? i : -1; }
  const t = norm(text);
  if (!t) return -1;
  const num = t.match(/^(\d{1,2})\b/);
  if (num && Number(num[1]) >= 1 && Number(num[1]) <= labels.length) return Number(num[1]) - 1;
  const ord = t.match(/\b(first|1st|second|2nd|third|3rd|fourth|fifth|one|two|three)\b/);
  if (ord && /^(the )?(first|1st|second|2nd|third|3rd|fourth|fifth|one|two|three)( one)?$/.test(t)) { const i = ORDINAL[ord[1]] - 1; if (i < labels.length) return i; }
  const L = labels.map(norm);
  let i = L.indexOf(t);
  if (i >= 0) return i;
  // The reply contains one option's words and no other's.
  const hits = L.map((l, k) => (l.length >= 2 && (` ${t} `.includes(` ${l} `) || (t.length >= 3 && l.includes(t))) ? k : -1)).filter((k) => k >= 0);
  if (hits.length === 1) return hits[0];
  // yes/no questions.
  if (L.length === 2 && L.some((l) => /^(yes|yeah)\b/.test(l)) && L.some((l) => /^(no|not)\b/.test(l))) {
    if (YES.test(t)) return L.findIndex((l) => /^(yes|yeah)\b/.test(l));
    if (NO.test(t)) return L.findIndex((l) => /^(no|not)\b/.test(l));
  }
  return -1;
}

/** Which offered time a reply means. times are ms; labelOf gives "Thu 2:30 PM". */
function matchTime(text, payload, times, labelOf) {
  if (payload && /^slot:\d+$/.test(payload)) { const t = Number(payload.slice(5)); return times.includes(t) ? t : null; }
  const i = matchOption(text, null, times.map(labelOf));
  if (i >= 0) return times[i];
  const t = norm(text);
  const m = t.match(/\b(\d{1,2})(?::|\.| )?(\d{2})?\s*(am|pm)?\b/);
  if (m) {
    const hits = times.filter((x) => {
      const l = norm(labelOf(x));
      const lm = l.match(/(\d{1,2})(?::(\d{2}))? (am|pm)/);
      if (!lm) return false;
      const sameHour = Number(lm[1]) === Number(m[1]) && (m[2] ?? '00') === (lm[2] ?? '00') && (!m[3] || m[3] === lm[3]);
      const dayWord = t.match(/\b(mon|tue|wed|thu|fri|sat|sun)/);
      return sameHour && (!dayWord || l.startsWith(dayWord[1]));
    });
    if (hits.length === 1) return hits[0];
  }
  return null;
}

const OTHER = /\b(none|neither|other|another|different|later|next week|doesn't work|doesnt work|can't|cant|busy)\b/;

/**
 * One step of a conversation: what Charm says back to the lead's message.
 * conv: { stage, q, answers, offered, rounds, retries }
 * ctx: { now, offerTimes(after) => [ms], label(ms) => 'Thu 2:30 PM', longLabel(ms) }
 * Returns { replies: [{ text, options? }], patch, book?, needsYou?, event? }.
 */
function step(script, conv, { text = '', payload = null }, ctx) {
  const vars = { host: script.host };
  const say = (t, options) => ({ text: fill(t, vars), ...(options?.length ? { options } : {}) });
  const t = norm(text);
  const stage = conv.stage ?? 'new';
  const out = { replies: [], patch: {} };
  if (['stopped', 'handoff', 'paused'].includes(stage)) return out;
  if (STOP.test(t)) return { replies: [say(script.stop)], patch: { stage: 'stopped' }, event: 'stopped' };
  const words = script.handoffWords.find((w) => ` ${t} `.includes(` ${w} `) || (w.includes(' ') && t.includes(w)));
  if (words) return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: `They asked about "${words}".`, event: 'handoff' };
  if (BOT.test(t)) return { replies: [say(script.disclosure, [{ id: 'bot:book', title: 'Book a call' }, { id: 'bot:person', title: `Talk to ${script.host}`.slice(0, 20) }])], patch: { stage: stage === 'new' ? 'q' : stage, q: conv.q ?? 0, asked: true } };
  if (payload === 'bot:person' || /^(talk to|speak to|real person|a person|human)\b/.test(t)) return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: 'They asked to talk to a person.', event: 'handoff' };

  const ask = (i, prefix) => {
    const q = script.questions[i];
    const opts = q.kind === 'choice' ? q.options.map((o, k) => ({ id: `opt:${k}`, title: o.label })) : null;
    return say(prefix ? `${prefix} ${q.text}` : q.text, opts);
  };
  const offerTimes = (after = 0) => {
    const times = ctx.offerTimes(after);
    if (!times.length) return { replies: [say(script.noTimes)], patch: { stage: 'handoff' }, needsYou: 'There were no free times to offer.', event: 'handoff' };
    return { replies: [say(script.times, [...times.map((x) => ({ id: `slot:${x}`, title: ctx.label(x) })), { id: 'slot:other', title: 'Another time' }])], patch: { stage: 'pick', offered: times } };
  };

  if (stage === 'new') return { replies: [ask(0, script.greeting)], patch: { stage: 'q', q: 0, answers: {}, retries: 0 }, event: 'started' };

  // After saying it's automated, carry on with the questions.
  if (stage === 'q' && conv.asked) return { replies: [ask(conv.q ?? 0)], patch: { asked: false } };

  if (stage === 'q') {
    const i = conv.q ?? 0;
    const q = script.questions[i];
    let value = null, fit = true;
    if (q.kind === 'choice') {
      const k = matchOption(text, payload, q.options.map((o) => o.label));
      if (k < 0) {
        if ((conv.retries ?? 0) >= 1) return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: `Charm didn't understand the answer to "${q.text}".`, event: 'handoff' };
        return { replies: [say(script.confused, q.options.map((o, n) => ({ id: `opt:${n}`, title: o.label })))], patch: { retries: (conv.retries ?? 0) + 1 } };
      }
      value = q.options[k].label;
      fit = q.options[k].fit;
    } else if (q.kind === 'email') {
      const m = String(text).match(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>.]+/);
      if (!m) { if ((conv.retries ?? 0) >= 1) return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: 'Charm couldn\'t get an email address.', event: 'handoff' }; return { replies: [say('Could you send that as an email address, like name@example.com?')], patch: { retries: (conv.retries ?? 0) + 1 } }; }
      value = m[0].toLowerCase();
    } else if (q.kind === 'phone') {
      const digits = String(text).replace(/[^\d+]/g, '');
      if (digits.replace(/\D/g, '').length < 7) { if ((conv.retries ?? 0) >= 1) return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: 'Charm couldn\'t get a phone number.', event: 'handoff' }; return { replies: [say('Could you send the number with its area code?')], patch: { retries: (conv.retries ?? 0) + 1 } }; }
      value = digits;
    } else {
      value = String(text).trim().slice(0, 500) || (payload ?? '');
      if (!value) return out;
    }
    const answers = { ...(conv.answers ?? {}), [q.id]: value };
    if (!fit) return { replies: [say(script.notFit)], patch: { stage: 'not_fit', answers }, event: 'not_fit' };
    if (i + 1 < script.questions.length) return { replies: [ask(i + 1)], patch: { q: i + 1, answers, retries: 0 } };
    return { replies: [say(script.offer, [{ id: 'offer:yes', title: 'Yes, please' }, { id: 'offer:no', title: 'Not now' }])], patch: { stage: 'offer', answers, retries: 0 }, event: 'qualified' };
  }

  if (stage === 'offer') {
    if (payload === 'offer:yes' || YES.test(t)) return { ...offerTimes(), event: 'offered' };
    if (payload === 'offer:no' || NO.test(t)) return { replies: [say(script.declined)], patch: { stage: 'closed' }, event: 'declined' };
    if ((conv.retries ?? 0) >= 1) return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: 'Charm couldn\'t tell if they want a call.', event: 'handoff' };
    return { replies: [say(script.offer, [{ id: 'offer:yes', title: 'Yes, please' }, { id: 'offer:no', title: 'Not now' }])], patch: { retries: (conv.retries ?? 0) + 1 } };
  }

  if (stage === 'pick') {
    const times = conv.offered ?? [];
    const chosen = payload === 'slot:other' ? null : matchTime(text, payload, times, ctx.label);
    if (chosen) {
      vars.when = ctx.longLabel(chosen);
      return { replies: [say(script.booked)], patch: { stage: 'booked', retries: 0 }, book: chosen, event: 'booked' };
    }
    if (payload === 'slot:other' || OTHER.test(t)) {
      if ((conv.rounds ?? 0) >= 2) return { replies: [say(script.noTimes)], patch: { stage: 'handoff' }, needsYou: 'None of the offered times worked.', event: 'handoff' };
      const r = offerTimes(Math.max(...times) + 1);
      r.patch.rounds = (conv.rounds ?? 0) + 1;
      return r;
    }
    if ((conv.retries ?? 0) >= 1) return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: 'Charm couldn\'t tell which time they meant.', event: 'handoff' };
    return { replies: [say(script.confused, [...times.map((x) => ({ id: `slot:${x}`, title: ctx.label(x) })), { id: 'slot:other', title: 'Another time' }])], patch: { retries: (conv.retries ?? 0) + 1 } };
  }

  // After a booking, a decline or a "not a fit", thanks needs nothing, and anything else goes to you.
  if (THANKS.test(t) && t.split(' ').length <= 4) return out;
  return { replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: stage === 'booked' ? 'They wrote again after booking.' : 'They wrote again after the conversation ended.', event: 'handoff' };
}

return { DEFAULT_SCRIPT, checkScript, matchOption, matchTime, step };
})();
mods.slots = (function () {
// Free times for calls: your working hours, minus bookings and anything busy in your
// own calendar (read from its private iCal address), and an iCal feed of the calls
// Charm books, to add to the calendar you already use.

const pad = (n) => String(n).padStart(2, '0');
const fmts = new Map();
function fmt(tz) {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }));
  return fmts.get(tz);
}
function validZone(tz) { try { fmt(tz); return true; } catch { return false; } }

/** The wall clock in a time zone. */
function local(ms, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** The moment a wall-clock date and time happens in a time zone. */
function at(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const l = local(guess, tz);
    const [ly, lm, ld] = l.date.split('-').map(Number);
    guess += want - Date.UTC(ly, lm - 1, ld, l.hour, l.minute);
  }
  return guess;
}
const addDay = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

const DEFAULT_HOURS = { tz: 'UTC', days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00', length: 15, buffer: 0, noticeHours: 2, horizonDays: 10 };

function checkHours(h = {}) {
  const out = { ...DEFAULT_HOURS, ...h };
  if (!validZone(out.tz)) throw new Error(`"${out.tz}" isn't a time zone. Use one like America/Toronto or Europe/London.`);
  for (const k of ['from', 'to']) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(out[k])) throw new Error('Write times as HH:MM, such as 09:00.');
  if (mins(out.to) <= mins(out.from)) throw new Error('The day has to end after it starts.');
  out.days = [...new Set((out.days ?? []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
  if (!out.days.length) throw new Error('Choose at least one day for calls.');
  for (const [k, lo, hi] of [['length', 5, 240], ['buffer', 0, 120], ['noticeHours', 0, 168], ['horizonDays', 1, 60]]) {
    const n = Number(out[k]);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`Choose ${k} from ${lo} to ${hi}.`);
    out[k] = n;
  }
  return out;
}

/** Every free start time, as ms, from now. busy is a list of { start, end } in ms. */
function freeSlots(hours, busy, now, { max = 200 } = {}) {
  const h = checkHours(hours);
  const step = Math.max(h.length, 15);
  const earliest = now + h.noticeHours * 3600e3;
  const out = [];
  const today = local(now, h.tz).date;
  for (let i = 0; i <= h.horizonDays && out.length < max; i++) {
    const date = addDay(today, i);
    const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (!h.days.includes(wd)) continue;
    for (let m = mins(h.from); m + h.length <= mins(h.to); m += step) {
      const start = at(date, `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, h.tz);
      const end = start + h.length * 60e3;
      if (start < earliest) continue;
      const pad0 = h.buffer * 60e3;
      if (busy.some((b) => start < b.end + pad0 && end > b.start - pad0)) continue;
      out.push(start);
    }
  }
  return out;
}

/** A few times to offer: the first free one, then the first that's at least 3 hours later, and so on. */
function pickOffer(free, count = 2, { after = 0 } = {}) {
  const list = free.filter((t) => t > after);
  const out = [];
  for (const t of list) {
    if (out.length >= count) break;
    if (!out.length || t - out[out.length - 1] >= 3 * 3600e3) out.push(t);
  }
  for (const t of list) { if (out.length >= count) break; if (!out.includes(t)) out.push(t); }
  return out.sort((a, b) => a - b);
}

/** "Thu 2:30 PM" in the business's time zone. */
function label(ms, tz, { long = false } = {}) {
  const o = long ? { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz } : { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz };
  return new Intl.DateTimeFormat('en-US', o).format(new Date(ms)).replace(/:00(?= [AP]M)/, '').replace(',', '');
}

/* ------------------------------------------------------------ iCal */

const unfold = (t) => String(t).replace(/\r?\n[ \t]/g, '');
function icsTime(v, params, defaultTz) {
  const tz = (params.match(/TZID=([^;:]+)/) ?? [])[1];
  if (/VALUE=DATE(?!-)/.test(params) || /^\d{8}$/.test(v)) {
    const d = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
    return { ms: at(d, '00:00', tz && validZone(tz) ? tz : defaultTz), allDay: true, date: d };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return null;
  if (m[7] === 'Z') return { ms: Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) };
  return { ms: at(`${m[1]}-${m[2]}-${m[3]}`, `${m[4]}:${m[5]}`, tz && validZone(tz) ? tz : defaultTz) };
}

/** Busy times from an iCal file. Repeating events aren't expanded; free and cancelled events are skipped. */
function parseBusy(text, { tz = 'UTC', from = 0, to = Infinity } = {}) {
  const out = [];
  for (const block of unfold(text).split('BEGIN:VEVENT').slice(1)) {
    const body = block.split('END:VEVENT')[0];
    const line = (name) => body.split(/\r?\n/).find((l) => l.toUpperCase().startsWith(name + ':') || l.toUpperCase().startsWith(name + ';'));
    const get = (name) => { const l = line(name); if (!l) return null; const i = l.indexOf(':'); return { params: l.slice(0, i), value: l.slice(i + 1).trim() }; };
    if (/^TRANSPARENT$/i.test(get('TRANSP')?.value ?? '') || /^CANCELLED$/i.test(get('STATUS')?.value ?? '')) continue;
    const s = get('DTSTART'), e = get('DTEND');
    if (!s) continue;
    const start = icsTime(s.value, s.params, tz);
    if (!start) continue;
    let end = e ? icsTime(e.value, e.params, tz) : null;
    if (!end) end = { ms: start.allDay ? start.ms + 86400e3 : start.ms + 3600e3 };
    if (end.ms <= from || start.ms >= to) continue;
    out.push({ start: start.ms, end: end.ms });
  }
  return out;
}

const icsStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const fold = (l) => { const out = []; let s = l; while (s.length > 74) { out.push(s.slice(0, 74)); s = ' ' + s.slice(74); } out.push(s); return out.join('\r\n'); };

/** An iCal feed of bookings. */
function feed(name, bookings, now = Date.now()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Charm//Bookings//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${icsText(name)}`];
  for (const b of bookings) {
    lines.push('BEGIN:VEVENT', `UID:${b.id}@charm`, `DTSTAMP:${icsStamp(now)}`, `DTSTART:${icsStamp(b.start)}`, `DTEND:${icsStamp(b.end)}`, `SUMMARY:${icsText(b.title)}`, `DESCRIPTION:${icsText(b.notes)}`, b.status === 'cancelled' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

return { validZone, local, at, DEFAULT_HOURS, checkHours, freeSlots, pickOffer, label, parseBusy, feed };
})();
mods.channels = (function () {
// Instagram and WhatsApp, through Meta's official APIs: reading the webhooks Meta sends,
// and sending replies with buttons where the app allows them.
//   WhatsApp: the WhatsApp Business Platform (Cloud API), from a business phone number.
//   Instagram: the Instagram API with Instagram Login, from a professional account.
// Both only allow free-form replies within 24 hours of the lead's last message, which
// is all Charm sends.

const GRAPH_VERSION = 'v25.0';

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
/** Checks Meta's X-Hub-Signature-256 header: sha256= and the HMAC of the raw body with your app secret. */
async function verifySignature(appSecret, rawBody, header) {
  if (!appSecret || !header || !String(header).startsWith('sha256=')) return false;
  const key = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hex(await globalThis.crypto.subtle.sign('HMAC', key, typeof rawBody === 'string' ? new TextEncoder().encode(rawBody) : rawBody));
  const got = String(header).slice(7);
  if (got.length !== want.length) return false;
  let d = 0;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return d === 0;
}

/** The messages in one webhook delivery, in one shape. */
function readWebhook(body) {
  const out = [];
  if (body?.object === 'whatsapp_business_account') {
    for (const e of body.entry ?? []) for (const c of e.changes ?? []) {
      const v = c.value ?? {};
      const account = String(v.metadata?.phone_number_id ?? '');
      const names = Object.fromEntries((v.contacts ?? []).map((x) => [x.wa_id, x.profile?.name ?? '']));
      for (const m of v.messages ?? []) {
        let text = '', payload = null;
        if (m.type === 'text') text = m.text?.body ?? '';
        else if (m.type === 'interactive') { const r = m.interactive?.button_reply ?? m.interactive?.list_reply ?? {}; text = r.title ?? ''; payload = r.id ?? null; } else if (m.type === 'button') { text = m.button?.text ?? ''; payload = m.button?.payload ?? null; } else text = '';
        out.push({ channel: 'whatsapp', account, from: String(m.from), name: names[m.from] ?? '', handle: `+${m.from}`, id: m.id, text, payload, kind: m.type, at: Number(m.timestamp) * 1000 || null });
      }
      for (const s of v.statuses ?? []) if (s.status === 'failed') out.push({ channel: 'whatsapp', account, from: String(s.recipient_id), id: s.id, failed: (s.errors ?? [])[0]?.title ?? 'The message couldn\'t be delivered.', kind: 'status' });
    }
  }
  if (body?.object === 'instagram') {
    for (const e of body.entry ?? []) for (const m of e.messaging ?? []) {
      if (!m.message) continue;
      const echo = Boolean(m.message.is_echo);
      out.push({ channel: 'instagram', account: String(e.id), from: String(echo ? m.recipient?.id : m.sender?.id), id: m.message.mid, text: m.message.text ?? '', payload: m.message.quick_reply?.payload ?? null, echo, kind: m.message.attachments ? 'attachment' : 'text', at: m.timestamp ?? null });
    }
  }
  return out;
}

/** The request body for a reply, with buttons where the app allows them, or a numbered list. */
function render(channel, to, reply) {
  const opts = reply.options ?? [];
  const numbered = () => `${reply.text}\n\n${opts.map((o, i) => `${i + 1}. ${o.title}`).join('\n')}\n\nReply with a number.`;
  if (channel === 'whatsapp') {
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
    if (!opts.length) return { ...base, type: 'text', text: { body: reply.text, preview_url: false } };
    if (opts.length <= 3 && opts.every((o) => o.title.length <= 20)) return { ...base, type: 'interactive', interactive: { type: 'button', body: { text: reply.text }, action: { buttons: opts.map((o) => ({ type: 'reply', reply: { id: o.id, title: o.title } })) } } };
    if (opts.length <= 10 && opts.every((o) => o.title.length <= 24)) return { ...base, type: 'interactive', interactive: { type: 'list', body: { text: reply.text }, action: { button: 'Choose', sections: [{ title: 'Choose one', rows: opts.map((o) => ({ id: o.id, title: o.title })) }] } } };
    return { ...base, type: 'text', text: { body: numbered(), preview_url: false } };
  }
  if (!opts.length) return { recipient: { id: to }, message: { text: reply.text } };
  if (opts.length <= 13 && opts.every((o) => o.title.length <= 20)) return { recipient: { id: to }, message: { text: reply.text, quick_replies: opts.map((o) => ({ content_type: 'text', title: o.title, payload: o.id })) } };
  return { recipient: { id: to }, message: { text: numbered() } };
}

/** What a reply sent as a numbered list maps back to: "2" is the second option's id. */
function numberedPayload(text, lastOptions) {
  const m = String(text ?? '').trim().match(/^(\d{1,2})\.?$/);
  if (!m || !lastOptions?.length) return null;
  return lastOptions[Number(m[1]) - 1]?.id ?? null;
}

class ChannelError extends Error {
  constructor(message, { code, window = false } = {}) { super(message); this.name = 'ChannelError'; this.code = code; this.window = window; }
}

/** Sends one reply. config: { channel, account, token }. Returns Meta's message id. */
async function send(config, to, reply, { fetch: f = globalThis.fetch, version = GRAPH_VERSION } = {}) {
  const url = config.channel === 'whatsapp' ? `https://graph.facebook.com/${version}/${encodeURIComponent(config.account)}/messages` : `https://graph.instagram.com/${version}/${encodeURIComponent(config.account)}/messages`;
  let res;
  try {
    res = await f(url, { method: 'POST', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(render(config.channel, to, reply)) });
  } catch (e) { throw new ChannelError(`Couldn't reach Meta: ${e.message}`, { code: 'NETWORK' }); }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (res.ok) return config.channel === 'whatsapp' ? data?.messages?.[0]?.id ?? null : data?.message_id ?? null;
  const err = data?.error ?? {};
  const window = err.code === 131047 || err.error_subcode === 2018278 || /24 hours|outside of allowed window|re-engagement/i.test(err.message ?? '');
  if (window) throw new ChannelError('More than 24 hours have passed since the lead last wrote, so Meta only allows a message template. Reply from the app instead.', { code: err.code, window: true });
  if (res.status === 401 || err.code === 190) throw new ChannelError(`Meta didn't accept the access token for this ${config.channel === 'whatsapp' ? 'WhatsApp number' : 'Instagram account'}. Make a new one and paste it in Channels.`, { code: 'AUTH' });
  throw new ChannelError(`Meta said: ${err.message ?? res.status}`, { code: err.code ?? res.status });
}

return { GRAPH_VERSION, verifySignature, readWebhook, render, numberedPayload, ChannelError, send };
})();
mods.core = (function () {
// Charm itself: businesses and their channels, answering new messages from the script,
// booking calls, handing conversations to a person, and the dashboard's routes.
// The server and the demo both use this.
const { InputError } = mods.store;
const { newSecret, sealer } = mods.crypto;
const { checkScript, step, DEFAULT_SCRIPT } = mods.script;
const { checkHours, freeSlots, pickOffer, label, parseBusy, feed, DEFAULT_HOURS } = mods.slots;
const { readWebhook, send, numberedPayload, GRAPH_VERSION } = mods.channels;

const ACTIVE = ['new', 'q', 'offer', 'pick'];
const LABEL = { whatsapp: 'WhatsApp', instagram: 'Instagram' };

class Charm {
  static async create(opts) { const c = new Charm(opts); c.box = await sealer(opts.secret); return c; }
  constructor({ store, fetch: f = globalThis.fetch, now = () => Date.now(), graphVersion = GRAPH_VERSION, sendFn = send, log = () => {}, lookupProfiles = false }) {
    Object.assign(this, { store, fetch: f, now, graphVersion, sendFn, logErr: log, lookupProfiles });
    this.busyCache = new Map();
    this.queue = new Map();
  }

  /* ------------------------------------------------------------ businesses and channels */

  addBusiness(input) {
    const name = String(input.name ?? '').trim().slice(0, 80);
    if (!name) throw new InputError('Name the business.');
    let script, hours;
    try { script = checkScript({ ...DEFAULT_SCRIPT, ...(input.script ?? {}), host: input.script?.host ?? input.host ?? DEFAULT_SCRIPT.host }); hours = checkHours({ ...DEFAULT_HOURS, ...(input.hours ?? {}) }); } catch (e) { throw new InputError(e.message); }
    return this.store.addBusiness({ name, script, hours, busyUrl: '', shareKey: newSecret(18) });
  }

  updateBusiness(id, input) {
    const b = this.store.business(id);
    const patch = {};
    try {
      if (input.name !== undefined) { patch.name = String(input.name).trim().slice(0, 80); if (!patch.name) throw new Error('Name the business.'); }
      if (input.script) patch.script = checkScript({ ...b.script, ...input.script });
      if (input.hours) patch.hours = checkHours({ ...b.hours, ...input.hours });
      if (input.busyUrl !== undefined) {
        const u = String(input.busyUrl).trim();
        if (u && !/^https:\/\//.test(u.replace(/^webcal:/, 'https:'))) throw new Error('Paste the calendar\'s private iCal address, starting with https:// or webcal://.');
        patch.busyUrl = u.replace(/^webcal:/, 'https:');
        this.busyCache.delete(id);
      }
    } catch (e) { throw new InputError(e.message); }
    return this.store.updateBusiness(id, patch);
  }

  /** Connects a WhatsApp number or an Instagram account, after checking the token with Meta. */
  async connect(id, { channel, account, token }) {
    const b = this.store.business(id);
    if (!LABEL[channel]) throw new InputError('Choose WhatsApp or Instagram.');
    account = String(account ?? '').trim();
    if (!/^\d{5,25}$/.test(account)) throw new InputError(channel === 'whatsapp' ? 'Paste the phone number id from WhatsApp Manager or the app dashboard (digits only, not the phone number).' : 'Paste the Instagram account id (digits only).');
    token = String(token ?? '').trim();
    if (token.length < 20) throw new InputError('Paste the whole access token.');
    const other = this.store.businessFor(channel, account);
    if (other && other.id !== id) throw new InputError(`That ${LABEL[channel]} account is already connected to ${other.name}.`, 409);
    const label = await this.checkToken(channel, account, token);
    const channels = b.channels.filter((c) => !(c.channel === channel && c.account === account));
    channels.push({ channel, account, label, sealed: await this.box.seal({ token }), connectedAt: this.store.iso() });
    this.store.updateBusiness(id, { channels });
    this.store.log('ok', b.id, `${LABEL[channel]} ${label} connected`);
    return label;
  }

  async checkToken(channel, account, token) {
    const url = channel === 'whatsapp' ? `https://graph.facebook.com/${this.graphVersion}/${account}?fields=display_phone_number,verified_name` : `https://graph.instagram.com/${this.graphVersion}/me?fields=user_id,username`;
    let res, data;
    try { res = await this.fetch(url, { headers: { Authorization: `Bearer ${token}` } }); data = await res.json(); } catch (e) { throw new InputError(`Couldn't reach Meta to check the token: ${e.message}`, 502); }
    if (!res.ok) throw new InputError(`Meta didn't accept that token: ${data?.error?.message ?? res.status}`);
    if (channel === 'instagram' && String(data.user_id ?? data.id) !== account) throw new InputError(`That token is for @${data.username}, whose id is ${data.user_id ?? data.id}, not ${account}.`);
    return channel === 'whatsapp' ? `${data.verified_name ?? ''} ${data.display_phone_number ?? ''}`.trim() : `@${data.username}`;
  }

  disconnect(id, channel, account) {
    const b = this.store.business(id);
    this.store.updateBusiness(id, { channels: b.channels.filter((c) => !(c.channel === channel && c.account === String(account))) });
  }

  /* ------------------------------------------------------------ times */

  async busy(b) {
    const own = this.store.data.bookings.filter((x) => x.business === b.id && x.status === 'booked').map((x) => ({ start: x.start, end: x.end }));
    if (!b.busyUrl) return own;
    const hit = this.busyCache.get(b.id);
    if (hit && this.now() - hit.at < 5 * 60e3) return own.concat(hit.busy);
    try {
      const res = await this.fetch(b.busyUrl, { headers: { Accept: 'text/calendar' } });
      if (!res.ok) throw new Error(`the calendar answered ${res.status}`);
      const busy = parseBusy(await res.text(), { tz: b.hours.tz, from: this.now(), to: this.now() + 62 * 86400e3 });
      this.busyCache.set(b.id, { at: this.now(), busy });
      return own.concat(busy);
    } catch (e) {
      this.store.log('warn', b.id, `couldn't read your calendar, so only Charm's own bookings count as busy: ${e.message}`);
      this.busyCache.set(b.id, { at: this.now(), busy: hit?.busy ?? [] });
      return own.concat(hit?.busy ?? []);
    }
  }

  async free(b) { return freeSlots(b.hours, await this.busy(b), this.now()); }

  /* ------------------------------------------------------------ messages from Meta */

  /** One webhook delivery from Meta. Messages from one lead are handled in order. */
  async webhook(body) {
    const items = readWebhook(body);
    const done = [];
    for (const m of items) {
      const b = this.store.businessFor(m.channel, m.account);
      if (!b) { this.store.log('warn', null, `a ${LABEL[m.channel]} message came for account ${m.account}, which isn't connected to a business`); continue; }
      const key = `${b.id}:${m.channel}:${m.from}`;
      const prev = this.queue.get(key) ?? Promise.resolve();
      const run = prev.then(() => this.handle(b, m)).catch((e) => { this.store.log('error', b.id, e.message); this.logErr(e); });
      this.queue.set(key, run);
      run.finally(() => { if (this.queue.get(key) === run) this.queue.delete(key); });
      done.push(run);
    }
    await Promise.all(done);
    return items.length;
  }

  /** Waits for messages being handled. */
  async idle() { while (this.queue.size) await Promise.all([...this.queue.values()]); }

  async handle(b, m) {
    if (m.kind === 'status') {
      const c = this.store.conversationWith(b.id, m.channel, m.from);
      if (c) this.store.updateConversation(c.id, { needsYou: `A message didn't arrive: ${m.failed}` });
      return;
    }
    if (!this.store.firstTime(m.id)) return;
    if (m.echo && this.store.wasSent(m.id)) return;
    let c = this.store.conversationWith(b.id, m.channel, m.from);
    if (m.echo) {
      // Someone replied from the Instagram app, so Charm steps back from this conversation.
      if (!c) return;
      this.store.addMessage(c.id, { dir: 'out', by: 'person', text: m.text });
      if (ACTIVE.includes(c.stage)) this.store.updateConversation(c.id, { pausedFrom: c.stage, stage: 'paused' });
      this.store.log('ok', b.id, `you replied to ${c.contact.handle || c.contact.id} in the app, so Charm stepped back`);
      return;
    }
    if (!c) {
      const contact = { id: m.from, name: m.name ?? '', handle: m.handle ?? '' };
      if (m.channel === 'instagram' && this.lookupProfiles) Object.assign(contact, await this.profile(b, m));
      c = this.store.addConversation({ business: b.id, channel: m.channel, account: m.account, contact });
    }
    else if (m.name && !c.contact.name) this.store.updateConversation(c.id, { contact: { ...c.contact, name: m.name } });
    this.store.addMessage(c.id, { dir: 'in', by: 'lead', text: m.text || (m.kind === 'attachment' ? '(a photo or file)' : `(${m.kind})`), payload: m.payload });
    this.store.updateConversation(c.id, { lastInboundAt: this.store.iso() });
    if (c.stage === 'paused' || c.stage === 'handoff') { if (c.stage === 'handoff' && !c.needsYou) this.store.updateConversation(c.id, { needsYou: 'They wrote again.' }); return; }
    const payload = m.payload ?? numberedPayload(m.text, c.lastOptions);
    await this.respond(b, c, { text: m.text, payload });
  }

  /** An Instagram lead's name and username, if Meta shares them. */
  async profile(b, m) {
    try {
      const ch = b.channels.find((x) => x.channel === 'instagram' && x.account === m.account);
      const { token } = await this.box.open(ch.sealed);
      const res = await this.fetch(`https://graph.instagram.com/${this.graphVersion}/${encodeURIComponent(m.from)}?fields=name,username`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return {};
      const p = await res.json();
      return { name: String(p.name ?? ''), handle: p.username ? `@${p.username}` : '' };
    } catch { return {}; }
  }

  async respond(b, c, input) {
    const tz = b.hours.tz;
    const free = await this.free(b);
    const ctx = { now: this.now(), offerTimes: (after) => pickOffer(free, 2, { after }), label: (ms) => label(ms, tz), longLabel: (ms) => label(ms, tz, { long: true }) };
    let r = step(b.script, c, input, ctx);
    if (r.book !== undefined) {
      // Check the time is still free; someone else may have just taken it.
      if (!free.includes(r.book)) {
        const again = pickOffer(free.filter((t) => t !== r.book), 2);
        r = again.length ? { replies: [{ text: 'Sorry, that time was just taken. These are still free:', options: [...again.map((x) => ({ id: `slot:${x}`, title: ctx.label(x) })), { id: 'slot:other', title: 'Another time' }] }], patch: { stage: 'pick', offered: again } } : step(b.script, { ...c, stage: 'pick', offered: [], rounds: 9 }, { text: 'none' }, ctx);
      } else {
        const contact = c.contact.name || c.contact.handle || c.contact.id;
        const notes = [`${LABEL[c.channel]}: ${c.contact.handle || c.contact.id}`, ...Object.entries({ ...(c.answers ?? {}), ...(r.patch.answers ?? {}) }).map(([k, v]) => `${b.script.questions.find((q) => q.id === k)?.text ?? k} ${v}`)].join('\n');
        const bk = this.store.addBooking({ business: b.id, conversation: c.id, start: r.book, end: r.book + b.hours.length * 60e3, title: `Call with ${contact}`, notes, contact });
        r.patch.bookingId = bk.id;
        this.store.log('ok', b.id, `booked ${contact} for ${label(r.book, tz, { long: true })}`);
      }
    }
    if (r.needsYou) r.patch.needsYou = r.needsYou;
    const last = r.replies[r.replies.length - 1];
    r.patch.lastOptions = last?.options ?? null;
    this.store.updateConversation(c.id, r.patch);
    for (const reply of r.replies) await this.deliver(b, this.store.conversation(c.id), reply, 'charm');
    return r;
  }

  async deliver(b, c, reply, by) {
    const ch = b.channels.find((x) => x.channel === c.channel && x.account === c.account);
    if (!ch) { this.store.updateConversation(c.id, { needsYou: `The ${LABEL[c.channel]} account was disconnected, so Charm couldn't reply.` }); return null; }
    const { token } = await this.box.open(ch.sealed);
    try {
      const id = await this.sendFn({ channel: c.channel, account: c.account, token }, c.contact.id, reply, { fetch: this.fetch, version: this.graphVersion });
      this.store.rememberSent(id);
      this.store.addMessage(c.id, { dir: 'out', by, text: reply.text, options: reply.options?.map((o) => o.title) });
      return id;
    } catch (e) {
      this.store.addMessage(c.id, { dir: 'out', by, text: reply.text, failed: e.message });
      this.store.updateConversation(c.id, { needsYou: `A reply didn't send: ${e.message}` });
      this.store.log('error', b.id, `couldn't reply to ${c.contact.handle || c.contact.id}: ${e.message}`);
      return null;
    }
  }

  /* ------------------------------------------------------------ you, in the dashboard */

  takeOver(id) { const c = this.store.conversation(id); if (c.stage !== 'paused') this.store.updateConversation(id, { pausedFrom: ACTIVE.includes(c.stage) ? c.stage : c.pausedFrom ?? null, stage: 'paused' }); return this.store.conversation(id); }

  handBack(id) {
    const c = this.store.conversation(id);
    const stage = c.pausedFrom && ACTIVE.includes(c.pausedFrom) ? c.pausedFrom : c.bookingId ? 'booked' : 'closed';
    return this.store.updateConversation(id, { stage, pausedFrom: null, needsYou: null, retries: 0 });
  }

  done(id) { return this.store.updateConversation(id, { needsYou: null }); }

  async reply(id, text) {
    text = String(text ?? '').trim();
    if (!text) throw new InputError('Write the message.');
    const c = this.takeOver(id);
    const b = this.store.business(c.business);
    const sent = await this.deliver(b, c, { text: text.slice(0, 4000) }, 'person');
    if (sent === null) throw new InputError(this.store.conversation(id).needsYou ?? 'It didn\'t send.', 502);
    this.store.updateConversation(id, { needsYou: null });
    return this.store.conversation(id);
  }

  cancelBooking(id) {
    const bk = this.store.booking(id);
    bk.status = 'cancelled';
    bk.cancelledAt = this.store.iso();
    this.store.save();
    this.store.log('ok', bk.business, `cancelled the call with ${bk.contact}; Charm didn't tell them, so message them yourself`);
    return bk;
  }

  feed(b) { return feed(`${b.name} calls`, this.store.data.bookings.filter((x) => x.business === b.id), this.now()); }

  /** What the dashboard shows. One business only, for a client's view. */
  state({ business } = {}) {
    const bizzes = business ? [this.store.business(business)] : this.store.businesses;
    const ids = new Set(bizzes.map((b) => b.id));
    const convs = this.store.data.conversations.filter((c) => ids.has(c.business));
    return {
      brand: this.store.data.settings.brandName,
      businesses: bizzes.map((b) => ({
        id: b.id, name: b.name, script: b.script, hours: b.hours, busyUrl: business ? undefined : b.busyUrl, shareKey: business ? undefined : b.shareKey,
        channels: b.channels.map((c) => ({ channel: c.channel, account: c.account, label: c.label, connectedAt: c.connectedAt })),
        counts: { conversations: convs.filter((c) => c.business === b.id).length, booked: this.store.data.bookings.filter((x) => x.business === b.id && x.status === 'booked').length, needsYou: convs.filter((c) => c.business === b.id && c.needsYou).length },
      })),
      conversations: convs.slice(0, 300),
      bookings: this.store.data.bookings.filter((x) => ids.has(x.business)).sort((a, b) => a.start - b.start),
      logs: business ? [] : this.store.data.logs.slice(0, 200),
    };
  }
}

/** The dashboard's routes. Returns { status, data } or null. */
async function dashboard(charm, method, path, body) {
  let m;
  const ok = (data, status = 200) => ({ status, data });
  try {
    if (path === '/api/state' && method === 'GET') return ok(charm.state());
    if (path === '/api/settings' && method === 'POST') { const n = String(body.brandName ?? '').trim().slice(0, 40); if (!n) throw new InputError('Name your dashboard.'); charm.store.data.settings.brandName = n; charm.store.save(); return ok(charm.state()); }
    if (path === '/api/businesses' && method === 'POST') { const b = charm.addBusiness(body); return ok({ ...charm.state(), business: b.id }, 201); }
    if ((m = path.match(/^\/api\/businesses\/(biz_[a-z0-9]+)$/))) {
      if (method === 'POST') { charm.updateBusiness(m[1], body); return ok({ ...charm.state(), message: 'Saved.' }); }
      if (method === 'DELETE') { charm.store.removeBusiness(m[1]); return ok(charm.state()); }
    }
    if ((m = path.match(/^\/api\/businesses\/(biz_[a-z0-9]+)\/channels$/))) {
      if (method === 'POST') { const label = await charm.connect(m[1], body); return ok({ ...charm.state(), message: `Connected ${label}.` }); }
      if (method === 'DELETE') { charm.disconnect(m[1], body.channel, body.account); return ok(charm.state()); }
    }
    if ((m = path.match(/^\/api\/businesses\/(biz_[a-z0-9]+)\/times$/)) && method === 'GET') {
      const b = charm.store.business(m[1]);
      const free = await charm.free(b);
      return ok({ times: pickOffer(free, 6).map((t) => ({ at: t, label: label(t, b.hours.tz, { long: true }) })), free: free.length });
    }
    if ((m = path.match(/^\/api\/conversations\/(cv_[a-z0-9]+)\/(takeover|handback|done|reply)$/)) && method === 'POST') {
      if (m[2] === 'takeover') charm.takeOver(m[1]);
      if (m[2] === 'handback') charm.handBack(m[1]);
      if (m[2] === 'done') charm.done(m[1]);
      if (m[2] === 'reply') await charm.reply(m[1], body.text);
      return ok(charm.state());
    }
    if ((m = path.match(/^\/api\/bookings\/(bk_[a-z0-9]+)\/cancel$/)) && method === 'POST') { charm.cancelBooking(m[1]); return ok({ ...charm.state(), message: 'Cancelled. Charm didn\'t tell them, so message them yourself.' }); }
  } catch (e) {
    if (e instanceof InputError) return ok({ error: e.message }, e.status);
    throw e;
  }
  return null;
}



return { Charm, dashboard };
})();
mods.sim = (function () {
// The demo's pretend Meta and leads: webhook bodies shaped like Meta's, a send function
// that keeps what Charm would have sent, and three businesses with a few conversations.

let n = 0;
/** A WhatsApp webhook body with one message from a lead. */
function waBody(account, from, name, { text, payload, title }) {
  const m = { from, id: `wamid.demo${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), ...(payload ? { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: payload, title: title ?? text } } } : { type: 'text', text: { body: text } }) };
  return { object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: account }, contacts: [{ profile: { name }, wa_id: from }], messages: [m] } }] }] };
}
/** An Instagram webhook body with one message from a lead. */
function igBody(account, from, { text, payload }) {
  return { object: 'instagram', entry: [{ id: account, time: Date.now(), messaging: [{ sender: { id: from }, recipient: { id: account }, timestamp: Date.now(), message: { mid: `ig.demo${++n}`, text, ...(payload ? { quick_reply: { payload } } : {}) } }] }] };
}

/** A send function for the demo: nothing leaves the browser. */
function demoSend(outbox) {
  return async (config, to, reply) => { const id = `demo.${++n}`; outbox.push({ channel: config.channel, account: config.account, to, reply, id }); return id; };
}

const DEMO = {
  maya: { wa: '109876543210', ig: '17841400000000001' },
  glow: { wa: '109876543299' },
  forge: { ig: '17841400000000077' },
};

/** Three businesses, with a few conversations already had. */
async function demoSetup(charm) {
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

return { waBody, igBody, demoSend, DEMO, demoSetup };
})();
window.CharmEngine = mods;
})();
