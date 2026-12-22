/* Charm's dashboard: conversations, bookings, scripts and channels, and a client's view.
   On GitHub Pages (or with #demo) it runs a demo: the same code, with three pretend
   businesses, and a phone where you can message them as a lead. Nothing is sent. */
(function () {
  'use strict';
  var E = window.CharmEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('charm-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('charm-demo') === '1'; } catch (e) { return false; } })();
  var S = null, D = null, CLIENT = null;
  var ui = { busy: false, filter: 'needs', biz: '', open: null, draft: {}, phone: { biz: null, channel: 'whatsapp', n: 0 } };
  var CH = { whatsapp: 'WhatsApp', instagram: 'Instagram' };
  var STAGE = { new: 'New', q: 'Qualifying', offer: 'Offered a call', pick: 'Choosing a time', booked: 'Booked', handoff: 'Needs you', paused: 'You took over', closed: 'Said not now', not_fit: 'Not a fit', stopped: 'Asked to stop' };
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function ago(iso) { if (!iso) return ''; var s = Math.round((Date.now() - Date.parse(iso)) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min'; if (s < 86400) return Math.round(s / 3600) + ' h'; return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  function bizOf(id) { return S.businesses.filter(function (b) { return b.id === id; })[0] || null; }
  function when(ms, b) { return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: b ? b.hours.tz : undefined }).format(new Date(ms)); }
  var stageBadge = function (c) { return c.needsYou ? el('span', { class: 'badge wait', text: 'Needs you' }) : c.stage === 'booked' ? el('span', { class: 'badge ok', text: 'Booked' }) : el('span', { class: 'badge', text: STAGE[c.stage] || c.stage }); };
  var who = function (c) { return c.contact.name || c.contact.handle || c.contact.id; };

  /* ------------------------------------------------------------ the server, or the demo */
  async function call(method, path, body) {
    var r;
    if (DEMO) {
      r = await E.core.dashboard(D.charm, method, path, body || {});
      if (!r) r = { status: 404, data: { error: 'Not found.' } };
      r = JSON.parse(JSON.stringify(r));
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Charm': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(data.passwordSet); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    if (r.data.businesses) S = r.data;
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await call(method, path, body); if (!(r && r.businesses)) await call('GET', '/api/state'); if (typeof done === 'function') done = done(r); if (done) toast(done); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }

  /* ------------------------------------------------------------ the demo */
  async function demoSetup() {
    var store = new E.store.Store();
    var outbox = [];
    var charm = await E.core.Charm.create({ store: store, secret: 'demo-secret', sendFn: E.sim.demoSend(outbox) });
    D = { charm: charm, outbox: outbox };
    var b = await E.sim.demoSetup(charm);
    ui.phone.biz = b.maya.id;
    S = charm.state();
  }
  async function phoneSend(text, payload, title) {
    var b = bizOf(ui.phone.biz);
    var ch = b.channels.filter(function (c) { return c.channel === ui.phone.channel; })[0];
    if (!ch) { toast(b.name + ' has no ' + CH[ui.phone.channel] + ' connected.'); return; }
    if (!ui.phone.id) ui.phone.id = ui.phone.channel === 'whatsapp' ? '4477009' + String(10000 + Math.floor(Math.random() * 89999)) : '99' + Date.now();
    var body = ui.phone.channel === 'whatsapp' ? E.sim.waBody(ch.account, ui.phone.id, 'You', { text: title || text, payload: payload, title: title }) : E.sim.igBody(ch.account, ui.phone.id, { text: title || text, payload: payload });
    await D.charm.webhook(body);
    S = D.charm.state();
    render();
    var box = $('phone-chat'); if (box) box.scrollTop = box.scrollHeight;
  }
  function phone() {
    var b = bizOf(ui.phone.biz);
    var conv = ui.phone.id ? S.conversations.filter(function (c) { return c.business === b.id && c.contact.id === ui.phone.id; })[0] : null;
    var input = el('input', { id: 'phone-input', placeholder: 'Message ' + b.name, autocomplete: 'off' });
    var msgs = conv ? conv.messages : [];
    var lastOut = null;
    msgs.forEach(function (m) { if (m.dir === 'out') lastOut = m; });
    var rawLast = conv && conv.lastOptions;
    return el('div', { class: 'phone' }, [
      el('div', { class: 'top' }, [el('span', { text: 'You, as a new lead, to' }), el('select', { onchange: function (e) { ui.phone.biz = e.target.value; ui.phone.id = null; render(); } }, S.businesses.map(function (x) { return el('option', { value: x.id, selected: x.id === b.id, text: x.name }); })), el('select', { onchange: function (e) { ui.phone.channel = e.target.value; ui.phone.id = null; render(); } }, ['whatsapp', 'instagram'].map(function (c) { return el('option', { value: c, selected: ui.phone.channel === c, text: CH[c] }); }))]),
      el('div', { class: 'chat', id: 'phone-chat' }, msgs.length ? msgs.map(function (m) {
        var isLast = m === lastOut;
        return el('div', { class: 'bubble ' + (m.dir === 'in' ? 'out' : 'in') }, [m.text, m.options && m.options.length ? el('div', { class: 'opts' }, (isLast && rawLast ? rawLast : m.options.map(function (t) { return { title: t }; })).map(function (o) { return isLast && o.id ? el('button', { type: 'button', text: o.title, onclick: function () { phoneSend(o.title, o.id, o.title); } }) : el('span', { text: o.title }); })) : null]);
      }) : [el('p', { class: 'meta', text: 'Say hello, ask about prices, or ask if it\'s a bot.' })]),
      el('form', { class: 'inline', onsubmit: function (e) { e.preventDefault(); var v = input.value.trim(); if (v) phoneSend(v); } }, [input, el('button', { class: 'btn primary', type: 'submit', text: 'Send' })]),
      conv ? el('p', { class: 'meta' }, ['In the dashboard: ', stageBadge(conv), conv.needsYou ? ' ' + conv.needsYou : '']) : null,
      el('p', { class: 'meta' }, [el('a', { href: '#', onclick: function (e) { e.preventDefault(); ui.phone.id = null; render(); }, text: 'Start again as someone new' })]),
    ]);
  }

  /* ------------------------------------------------------------ views */
  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    document.querySelectorAll('.brand-name').forEach(function (n) { n.textContent = S.brand || 'Charm'; });
    var v = (location.hash.replace(/^#\/?/, '') || 'inbox').split('/');
    document.querySelectorAll('[data-nav]').forEach(function (a) { var n = a.getAttribute('data-nav'); a.classList.toggle('on', n === v[0]); a.hidden = (Boolean(CLIENT) && n !== 'inbox' && n !== 'bookings') || (n === 'try' && !DEMO); });
    var main = $('main');
    var keep = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    main.appendChild(v[0] === 'bookings' ? bookingsPage() : v[0] === 'setup' ? setupPage() : v[0] === 'logs' ? logsPage() : v[0] === 'try' && DEMO ? tryPage() : inboxPage());
    if (keep && $(keep)) $(keep).focus();
  }

  function inboxPage() {
    var list = S.conversations.filter(function (c) { return !ui.biz || c.business === ui.biz; });
    var counts = { needs: list.filter(function (c) { return c.needsYou; }).length, booked: list.filter(function (c) { return c.stage === 'booked'; }).length };
    var shown = list.filter(function (c) { return ui.filter === 'all' || (ui.filter === 'needs' ? c.needsYou : ui.filter === 'booked' ? c.stage === 'booked' : ['new', 'q', 'offer', 'pick'].indexOf(c.stage) >= 0); });
    if (!ui.open || !list.some(function (c) { return c.id === ui.open; })) ui.open = shown[0] ? shown[0].id : null;
    var tabs = el('div', { class: 'tabs' }, [['needs', 'Needs you (' + counts.needs + ')'], ['talking', 'Talking'], ['booked', 'Booked (' + counts.booked + ')'], ['all', 'All']].map(function (t) { return el('button', { type: 'button', class: ui.filter === t[0] ? 'on' : '', text: t[1], onclick: function () { ui.filter = t[0]; ui.open = null; render(); } }); }));
    var bizPick = S.businesses.length > 1 ? el('select', { onchange: function (e) { ui.biz = e.target.value; ui.open = null; render(); } }, [el('option', { value: '', text: 'Every business' })].concat(S.businesses.map(function (b) { return el('option', { value: b.id, selected: ui.biz === b.id, text: b.name }); }))) : null;
    var open = S.conversations.filter(function (c) { return c.id === ui.open; })[0];
    return el('div', {}, [
      head(CLIENT ? S.businesses[0].name : 'Conversations', [bizPick]),
      tabs,
      el('div', { class: 'inbox' }, [
        el('div', { class: 'card convs' }, shown.length ? shown.map(function (c) {
          var last = c.messages[c.messages.length - 1];
          return el('button', { type: 'button', class: 'conv' + (c.id === ui.open ? ' on' : ''), onclick: function () { ui.open = c.id; render(); } }, [el('div', { class: 'who' }, [el('span', { text: who(c) }), el('span', { class: 'meta', text: ago(c.updatedAt) })]), el('div', { class: 'meta' }, [CH[c.channel] + ' · ' + (bizOf(c.business) || {}).name + ' · ', stageBadge(c)]), last ? el('div', { class: 'last', text: last.text }) : null]);
        }) : [el('p', { class: 'meta', text: ui.filter === 'needs' ? 'Nothing needs you right now.' : 'No conversations here yet.' })]),
        open ? convView(open) : el('div', { class: 'card' }, [el('p', { class: 'meta', text: DEMO ? 'Message a business from the phone, under Try it as a lead.' : 'New Instagram and WhatsApp messages show here.' })]),
      ]),
    ]);
  }

  function convView(c) {
    var b = bizOf(c.business);
    var reply = el('textarea', { id: 'reply-' + c.id, value: ui.draft[c.id] || '', placeholder: 'Write as yourself. Charm steps back from this conversation when you send.', oninput: function (e) { ui.draft[c.id] = e.target.value; } });
    var booking = c.bookingId ? S.bookings.filter(function (x) { return x.id === c.bookingId; })[0] : null;
    var answers = Object.keys(c.answers || {});
    return el('div', { class: 'card stack' }, [
      el('div', { class: 'row' }, [el('div', {}, [el('h2', { text: who(c) }), el('div', { class: 'meta', text: CH[c.channel] + (c.contact.handle ? ' · ' + c.contact.handle : '') + ' · ' + b.name })]), CLIENT ? null : el('div', { class: 'acts' }, [
        c.stage === 'paused' || c.stage === 'handoff' ? el('button', { class: 'btn', type: 'button', text: 'Hand back to Charm', onclick: function () { act('POST', '/api/conversations/' + c.id + '/handback', {}, 'Charm will answer their next message.'); } }) : el('button', { class: 'btn', type: 'button', text: 'Take over', onclick: function () { act('POST', '/api/conversations/' + c.id + '/takeover', {}, 'Charm won\'t reply here until you hand it back.'); } }),
        c.needsYou ? el('button', { class: 'btn', type: 'button', text: 'Mark as done', onclick: function () { act('POST', '/api/conversations/' + c.id + '/done', {}, 'Done.'); } }) : null,
      ])]),
      c.needsYou ? el('div', { class: 'needs', text: c.needsYou }) : null,
      booking ? el('div', { class: 'note' }, [booking.status === 'cancelled' ? 'Cancelled: ' : 'Booked: ', when(booking.start, b)]) : null,
      answers.length ? el('dl', { class: 'answers' }, [].concat.apply([], answers.map(function (k) { var q = b.script.questions.filter(function (x) { return x.id === k; })[0]; return [el('dt', { text: q ? q.text : k }), el('dd', { text: c.answers[k] })]; }))) : null,
      el('div', { class: 'chat' }, c.messages.map(function (m) {
        return el('div', { class: 'bubble ' + (m.dir) + (m.by === 'person' ? ' person' : '') + (m.failed ? ' failed' : '') }, [el('span', { class: 'who', text: m.by === 'lead' ? who(c) : m.by === 'person' ? 'You' : 'Charm' }), m.text, m.options && m.options.length ? el('div', { class: 'opts' }, m.options.map(function (o) { return el('span', { text: o }); })) : null, m.failed ? el('span', { class: 'who', text: 'Didn\'t send: ' + m.failed }) : null]);
      })),
      CLIENT ? null : el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/conversations/' + c.id + '/reply', { text: reply.value }, function () { ui.draft[c.id] = ''; return 'Sent. Charm has stepped back from this conversation.'; }); } }, [reply, el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Send as you' })])]),
    ]);
  }

  function bookingsPage() {
    var now = Date.now();
    var up = S.bookings.filter(function (b) { return b.end > now - 86400e3; });
    return el('div', {}, [head('Bookings'), el('div', { class: 'card table-wrap' }, [up.length ? el('table', {}, [
      el('thead', {}, [el('tr', {}, ['When', 'Who', 'Business', 'From the chat', ''].map(function (h) { return el('th', { text: h }); }))]),
      el('tbody', {}, up.map(function (bk) {
        var b = bizOf(bk.business);
        return el('tr', {}, [el('td', { text: when(bk.start, b) }), el('td', {}, [el('b', { text: bk.contact })]), el('td', { text: b ? b.name : '' }), el('td', { class: 'meta', text: bk.notes }), el('td', {}, [bk.status === 'cancelled' ? el('span', { class: 'badge', text: 'Cancelled' }) : CLIENT ? el('span', { class: 'badge ok', text: 'Booked' }) : el('button', { class: 'btn small danger', type: 'button', text: 'Cancel', onclick: function () { act('POST', '/api/bookings/' + bk.id + '/cancel', {}, function (r) { return r.message; }); } })])]);
      })),
    ]) : el('p', { class: 'meta', text: 'No calls booked yet.' })])]);
  }

  function setupPage() {
    var kids = [head('Businesses and scripts', [el('button', { class: 'btn primary', type: 'button', text: 'Add a business', onclick: function () { act('POST', '/api/businesses', { name: 'New business ' + (S.businesses.length + 1) }, 'Added. Write its script, then connect its channels.'); } })])];
    S.businesses.forEach(function (b) { kids.push(bizCard(b)); });
    kids.push(el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/settings', { brandName: e.target.brand.value }, 'Saved.'); } }, [el('h2', { text: 'Your brand' }), field('Dashboard name', el('input', { name: 'brand', value: S.brand }), 'Agencies: your clients see this name on their view, and Charm isn\'t named.'), el('div', {}, [el('button', { class: 'btn', type: 'submit', text: 'Save' })])]));
    return el('div', {}, kids);
  }

  function bizCard(b) {
    var s = b.script;
    var f = {};
    var input = function (k, val, attrs) { f[k] = el(attrs && attrs.long ? 'textarea' : 'input', { value: val }); return f[k]; };
    var qs = s.questions.map(function (q, i) { return field('Question ' + (i + 1) + (q.kind === 'choice' ? ' (they choose)' : ''), input('q' + i, q.text + (q.kind === 'choice' ? '\n' + q.options.map(function (o) { return (o.fit ? '' : '[not a fit] ') + o.label; }).join('\n') : ''), { long: true }), q.kind === 'choice' ? 'The question on the first line, then one answer a line. Start an answer with [not a fit] to end politely.' : null); });
    var save = function (e) {
      e.preventDefault();
      var questions = s.questions.map(function (q, i) {
        var lines = f['q' + i].value.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
        return q.kind === 'choice' ? { id: q.id, kind: 'choice', text: lines[0], options: lines.slice(1).map(function (l) { return { label: l.replace(/^\[not a fit\]\s*/i, ''), fit: !/^\[not a fit\]/i.test(l) }; }) } : { id: q.id, kind: q.kind, text: lines.join(' ') };
      });
      var days = []; for (var d = 0; d < 7; d++) if (f['d' + d].checked) days.push(d);
      act('POST', '/api/businesses/' + b.id, { name: f.name.value, busyUrl: f.busy.value, script: { host: f.host.value, greeting: f.greeting.value, offer: f.offer.value, booked: f.booked.value, handoff: f.handoff.value, handoffWords: f.words.value, questions: questions }, hours: { tz: f.tz.value, from: f.from.value, to: f.to.value, length: Number(f.len.value), days: days } }, function (r) { return r.message; });
    };
    var days = el('div', { class: 'days' }, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (d, i) { f['d' + i] = el('input', { type: 'checkbox', checked: b.hours.days.indexOf(i) >= 0 }); return el('label', {}, [f['d' + i], d]); }));
    var channel = el('select', {}, [el('option', { value: 'whatsapp', text: 'WhatsApp' }), el('option', { value: 'instagram', text: 'Instagram' })]);
    var account = el('input', { placeholder: 'Phone number id, or Instagram account id', inputmode: 'numeric' });
    var token = el('input', { type: 'password', placeholder: 'Access token', autocomplete: 'off' });
    var base = DEMO ? 'https://charm.youragency.example' : location.origin;
    return el('div', { class: 'card' }, [
      el('div', { class: 'row' }, [el('h2', { text: b.name }), el('span', { class: 'meta', text: b.counts.conversations + ' conversations · ' + b.counts.booked + ' booked' })]),
      el('form', { class: 'stack', onsubmit: save }, [
        el('div', { class: 'two-col' }, [field('Business name', input('name', b.name)), field('Calls are with', input('host', s.host), 'Used as {host} in the messages.')]),
        field('First words', input('greeting', s.greeting)),
      ].concat(qs, [
        field('The offer', input('offer', s.offer, { long: true })),
        field('When booked', input('booked', s.booked, { long: true }), '{when} is the day and time.'),
        field('When it hands over to you', input('handoff', s.handoff, { long: true })),
        field('Words that hand over to you', input('words', s.handoffWords.join(', ')), 'If a message has one of these, Charm hands it to you instead of answering.'),
        el('fieldset', {}, [el('legend', { text: 'When calls can be booked' }), days, el('div', { class: 'inline' }, [field('From', input('from', b.hours.from)), field('To', input('to', b.hours.to)), field('Minutes', input('len', String(b.hours.length))), field('Time zone', input('tz', b.hours.tz))]), field('Your calendar\'s private iCal address (optional)', input('busy', b.busyUrl || ''), 'Charm won\'t offer times when this calendar is busy. In Google Calendar it\'s under Settings, Integrate calendar.')]),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      ])),
      el('h3', { text: 'Channels' }),
      b.channels.length ? el('ul', {}, b.channels.map(function (c) { return el('li', {}, [CH[c.channel] + ': ' + c.label + ' ', el('button', { class: 'btn small danger', type: 'button', text: 'Disconnect', onclick: function () { act('DELETE', '/api/businesses/' + b.id + '/channels', { channel: c.channel, account: c.account }, 'Disconnected.'); } })]); })) : el('p', { class: 'meta', text: 'Nothing connected yet.' }),
      el('form', { class: 'inline', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/businesses/' + b.id + '/channels', { channel: channel.value, account: account.value, token: token.value }, function (r) { return r.message; }); } }, [channel, account, token, el('button', { class: 'btn', type: 'submit', text: 'Connect' })]),
      el('p', { class: 'meta' }, ['Meta webhook address: ', el('code', { text: base + '/webhooks/meta' }), '. Add your calls to your own calendar with ', el('code', { text: base + '/calendar/' + b.shareKey.slice(0, 6) + '….ics' }), '. Client view: ', DEMO ? el('a', { href: '#', onclick: function (e) { e.preventDefault(); CLIENT = b.id; S = D.charm.state({ business: b.id }); location.hash = '#/inbox'; render(); toast('This is what ' + b.name + ' sees. Reload to go back.'); }, text: 'see what ' + b.name + ' sees' }) : el('a', { href: '/app/#/client/' + b.shareKey, text: 'the link for ' + b.name })]),
    ]);
  }

  function logsPage() { return el('div', {}, [head('Logs'), el('div', { class: 'card' }, [S.logs.length ? el('table', {}, [el('tbody', {}, S.logs.map(function (l) { var b = bizOf(l.business); return el('tr', {}, [el('td', { class: 'meta', text: ago(l.at) }), el('td', {}, [el('span', { class: 'badge ' + (l.level === 'ok' ? 'ok' : l.level === 'error' ? 'bad' : 'wait'), text: l.level })]), el('td', { text: b ? b.name : '' }), el('td', { text: l.text })]); }))]) : el('p', { class: 'meta', text: 'Nothing yet.' })])]); }

  function tryPage() { return el('div', {}, [head('Try it as a lead'), el('div', { class: 'two-col' }, [phone(), el('div', { class: 'card' }, [el('h2', { text: 'Things to try' }), el('ul', {}, ['Say hello, answer the questions, and pick a time.', 'Ask "how much is it?" and watch it hand over to a person.', 'Ask "are you a bot?"', 'Reply "stop".', 'Message Glow Dental about tooth pain.'].map(function (t) { return el('li', { text: t }); })), el('p', { class: 'meta', text: 'Charm answers with the business\'s script. Nothing here is sent to Instagram or WhatsApp.' })])])]); }

  /* ------------------------------------------------------------ sign-in and start */
  function showLogin(passwordSet) {
    $('shell').hidden = true;
    $('login').hidden = false;
    $('login-error').textContent = passwordSet ? '' : 'Set CHARM_PASSWORD on the server to sign in from here.';
  }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Charm': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  window.addEventListener('hashchange', function () { render(); $('main').focus(); });
  async function start() {
    try {
      var m = location.hash.match(/^#\/client\/([A-Za-z0-9_-]+)/);
      if (m && !DEMO) {
        var res = await fetch('/api/client/' + m[1]);
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'That link isn\'t right.');
        S = data; CLIENT = S.businesses[0].id; ui.filter = 'all';
        history.replaceState(null, '', location.pathname + '#/inbox');
        setInterval(async function () { var r = await fetch('/api/client/' + m[1]); if (r.ok) { S = await r.json(); render(); } }, 30000);
      } else if (DEMO) { await demoSetup(); if (!location.hash || location.hash === '#/') history.replaceState(null, '', location.pathname + '#/try'); } else await call('GET', '/api/state');
      render();
    } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
