// Your setter script, and how Charm follows it.
// Charm doesn't write its own replies: every message it sends comes from your script.
// It works out what a lead meant with plain rules (a button, a number, a word from an
// option, a time), and passes anything it doesn't understand, or that you listed as
// needing a person, to you with the whole conversation.

export const DEFAULT_SCRIPT = {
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

export function checkScript(input = {}) {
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
export function matchOption(text, payload, labels) {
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
export function matchTime(text, payload, times, labelOf) {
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
export function step(script, conv, { text = '', payload = null }, ctx) {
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
