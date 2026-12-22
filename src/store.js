// Businesses, conversations, bookings and logs, kept in one JSON file (or in memory, for the demo).
import { newId } from './crypto.js';

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MAX = { messages: 200, logs: 500, ids: 5000 };

export class Store {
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
export async function fileStore(dir, opts = {}) {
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
