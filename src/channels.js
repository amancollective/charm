// Instagram and WhatsApp, through Meta's official APIs: reading the webhooks Meta sends,
// and sending replies with buttons where the app allows them.
//   WhatsApp: the WhatsApp Business Platform (Cloud API), from a business phone number.
//   Instagram: the Instagram API with Instagram Login, from a professional account.
// Both only allow free-form replies within 24 hours of the lead's last message, which
// is all Charm sends.

export const GRAPH_VERSION = 'v21.0';

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
/** Checks Meta's X-Hub-Signature-256 header: sha256= and the HMAC of the raw body with your app secret. */
export async function verifySignature(appSecret, rawBody, header) {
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
export function readWebhook(body) {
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
export function render(channel, to, reply) {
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
export function numberedPayload(text, lastOptions) {
  const m = String(text ?? '').trim().match(/^(\d{1,2})\.?$/);
  if (!m || !lastOptions?.length) return null;
  return lastOptions[Number(m[1]) - 1]?.id ?? null;
}

export class ChannelError extends Error {
  constructor(message, { code, window = false } = {}) { super(message); this.name = 'ChannelError'; this.code = code; this.window = window; }
}

/** Sends one reply. config: { channel, account, token }. Returns Meta's message id. */
export async function send(config, to, reply, { fetch: f = globalThis.fetch, version = GRAPH_VERSION } = {}) {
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
