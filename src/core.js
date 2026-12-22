// Charm itself: businesses and their channels, answering new messages from the script,
// booking calls, handing conversations to a person, and the dashboard's routes.
// The server and the demo both use this.
import { InputError } from './store.js';
import { newSecret, sealer } from './crypto.js';
import { checkScript, step, DEFAULT_SCRIPT } from './script.js';
import { checkHours, freeSlots, pickOffer, label, parseBusy, feed, DEFAULT_HOURS } from './slots.js';
import { readWebhook, send, numberedPayload, GRAPH_VERSION } from './channels.js';

const ACTIVE = ['new', 'q', 'offer', 'pick'];
const LABEL = { whatsapp: 'WhatsApp', instagram: 'Instagram' };

export class Charm {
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
export async function dashboard(charm, method, path, body) {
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

export { LABEL };
