// @ts-nocheck -- intentionally minimal DOM doubles, executable as JS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parseRequest } from '../client/public/book/intent.js';

const read = file => readFileSync(new URL('../client/public/book/' + file, import.meta.url), 'utf8');
const html = read('index.html');
const client = read('booking.js').replace(/^import .*;$/gm, '');
const slots = [
  { date: '2027-01-05', time: '09:00' }, { date: '2027-01-05', time: '13:00' },
  { date: '2027-01-06', time: '10:30' }, { date: '2027-01-06', time: '14:00' }
];

function element() {
  return {
    hidden: false, disabled: false, value: '', children: [], dataset: {},
    get textContent() { return (this.text || '') + this.children.map(c => c.textContent).join(''); },
    set textContent(value) { this.text = String(value); this.children = []; },
    style: { setProperty() {} }, classList: { add() {}, remove() {} },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    add(item) { this.append(item); },
    setAttribute(key, value) { this[key] = value; },
    focus() {}, scrollIntoView() {}
  };
}

async function load(mode) {
  const nodes = {};
  for (const [tag, id] of html.matchAll(/<[^>]+?\bid="([^"]+)"[^>]*>/g)) {
    nodes[id] = Object.assign(element(), { hidden: /\bhidden\b/.test(tag) });
  }
  const controls = kind => [...html.matchAll(new RegExp('data-' + kind + '="([^"]+)"', 'g'))]
    .map(m => ({ ...element(), dataset: { [kind]: m[1] } }));
  const services = controls('service'), periods = controls('period');
  nodes.progress.children = [element(), element(), element()];
  nodes.closed.querySelector = () => element();
  const writes = [], requests = [], messages = [];
  const storage = {
    setItem(key) { writes.push(key); }, getItem() { return null; },
    removeItem(key) { writes.push(key); }, clear() { writes.push('clear'); }
  };
  const listeners = {};
  const document = {
    referrer:mode==="embed"?"https://airkingmechs.com/":mode==="untrusted"?"https://somewhere.invalid/":"",
    getElementById: id => nodes[id], createElement: element, addEventListener() {},
    querySelectorAll: selector => ({
      '[data-service]': services, '[data-period]': periods,
      '#reviewPane button,#text button': [nodes.edit, nodes.confirm, nodes.resetDraft]
    })[selector] || [],
    set cookie(value) { writes.push('cookie'); }
  };
  const location = { search: mode === 'owner' ? '?preview=owner' : ['embed','untrusted'].includes(mode)?'?embed=contact':'', origin: 'https://test.invalid' };
  const parent = {
    postMessage(message, target) {
      messages.push({ type: message.type, keys: Object.keys(message), target });
      if(message.type==='airking:service-note')return;
      // A reply from a different site must not replace the demo schedule.
      const data = { type: 'front-desk:availability', slots: [] };
      listeners.message({ source: parent, origin: 'https://wrong.invalid', data });
      listeners.message({ source: parent, origin: location.origin, data: { ...data, slots } });
    }
  };
  const sandbox = {
    document, location, parent, localStorage: storage, sessionStorage: storage,
    indexedDB: { open() { writes.push('indexedDB'); } },
    navigator: { sendBeacon() { writes.push('beacon'); } },
    AIR_KING_REVIEW: mode === 'offline' ? { slots, today: '2027-01-01', asOf: 'January 1' } : undefined,
    matchMedia: () => ({ matches: false }), Option: class {}, crypto: { randomUUID: () => 'test-ticket' },
    URL, URLSearchParams, AbortSignal, setTimeout, clearTimeout, parseRequest,
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type) { delete listeners[type]; },
    async fetch(url, init = {}) {
      requests.push({ url, method: init.method || 'GET', body: init.body });
      return { ok: true, json: async () => ({ enabled: false }) };
    }
  };
  sandbox.window = sandbox;
  await runInNewContext(client, sandbox, { filename: 'booking.js', timeout: 1000 });
  function type(id, value) {
    nodes[id].value = value;
    nodes[id].oninput({ target: nodes[id] });
    nodes[id].onchange?.();
  }
  return { nodes, services, periods, requests, messages, writes, type };
}

for (const mode of ['offline', 'owner']) {
  test(mode + ' preview reviews, corrects and simulates a visit without submitting or persisting it', async () => {
    const { nodes: n, services, periods, type, requests, messages, writes } = await load(mode);
    assert.equal(n.flow.hidden, false);
    assert.equal(n.preview.hidden, false);
    assert.equal(n.example.hidden, false);
    services[0].onclick();
    type('issue', 'Furnace makes a rattling sound');
    n.days.children[1].onclick();
    periods[1].onclick();
    assert.equal(n.slots.children[0].textContent, '2:00 PM');
    n.slots.children[0].onclick();
    n.continue.onclick();
    assert.equal(n.details.hidden, false);
    n.example.onclick();
    await n.review.onclick();
    assert.equal(n.reviewPane.hidden, false);
    assert.equal(n.confirm.textContent, 'Simulate booking');
    const contents = el => el.children.map(x => x.textContent).join(' ');
    assert.match(contents(n.summary), /Heating repair/);
    assert.match(contents(n.summary), /January 6, 2027 at 2:00 PM/);
    assert.match(contents(n.summary), /Jamie Sample/);
    assert.equal(n.result.hidden, true);
    n.edit.onclick();
    assert.equal(n.details.hidden, false);
    // A stale click after the edit cannot bypass a fresh review.
    await n.confirm.onclick();
    assert.equal(n.result.hidden, true);
    type('name', 'Taylor Example');
    n.change.onclick();
    n.days.children[0].onclick();
    periods[0].onclick();
    n.slots.children[0].onclick();
    n.continue.onclick();
    await n.review.onclick();
    assert.match(contents(n.summary), /Taylor Example/);
    assert.match(contents(n.summary), /January 5, 2027 at 9:00 AM/);
    assert.doesNotMatch(contents(n.summary), /Jamie Sample/);
    await n.confirm.onclick();
    assert.equal(n.result.hidden, false);
    assert.match(n.outcome.textContent, /Nothing was scheduled/i);
    assert.match(contents(n.receipt), /Taylor Example/);
    assert.doesNotMatch(contents(n.receipt), /Booking reference/);
    n.newVisit.onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(n.visit.hidden, false);
    for (const key of ['name', 'phone', 'street', 'city', 'zip', 'email', 'issue']) assert.equal(n[key].value, '');
    for (const key of ['summary', 'receipt', 'said', 'picked']) assert.equal(n[key].textContent, '');
    assert.deepEqual(requests, []);
    assert.deepEqual(writes, []);
    assert.equal(messages.length, mode === 'owner' ? 2 : 0);
    for (const message of messages) assert.deepEqual(message, {
      type: 'front-desk:read-availability', keys: ['type'], target: 'https://test.invalid'
    });
  });
}

test('public mode assists with a callback, keeping the calendar and submissions disabled', async () => {
  const { nodes: n, requests, messages, writes } = await load('public');
  assert.equal(n.flow.hidden, false);
  assert.equal(n.steps.hidden, true);
  assert.equal(n.serviceHelp.hidden, false);
  await n.pricing.onclick();
  assert.match(n.reply.textContent,/99 dollars/);
  await n.timing.onclick();
  assert.match(n.reply.textContent,/call to confirm/);
  await n.coverage.onclick();
  assert.match(n.reply.textContent,/town/);
  const type = async text => {
    n.prompt.value=text;
    await n.text.onsubmit({preventDefault(){}});
  };
  await type('Kearney');
  assert.match(n.reply.textContent,/serve Kearney/);
  await type('My furnace is rattling.');
  assert.match(n.serviceNote.value,/furnace/);
  assert.equal(n.notePanel.hidden,false);
  await type('Yes, confirm');
  assert.equal(n.steps.hidden,true);
  await type('I smell gas');
  assert.match(n.reply.textContent,/911/);
  assert.equal(n.serviceNote.value,'');
  assert.equal(n.contactBlock.hidden,true);
  await n.pricing.onclick();
  assert.equal(n.closed.hidden, false);
  assert.equal(n.example.hidden, true);
  assert.match(n.reason.textContent, /not open yet/i);
  assert.deepEqual(requests, [{ url: '/api/public/front-desk', method: 'GET', body: undefined }]);
  assert.deepEqual(messages, []);
  assert.deepEqual(writes, []);
});

test('only an intentional click inside the Air King site can transfer a service note', async()=>{
  for(const mode of ['embed','untrusted']){
    const {nodes:n,requests,messages,writes}=await load(mode);
    n.prompt.value="My heater won't start";
    await n.text.onsubmit({preventDefault(){}});
    assert.equal(messages.length,0);
    assert.equal(n.serviceNote.value,"My heater won't start");
    if(mode==='embed'){
      assert.equal(n.useNote.textContent,'Use note on service form');
      await n.useNote.onclick();
      assert.deepEqual(messages,[{type:'airking:service-note',keys:['type','note'],target:'https://airkingmechs.com'}]);
    }else{
      assert.equal(n.useNote.textContent,'Copy my note');
      assert.equal(n.callback.hidden,false);
    }
    assert.equal(requests.length,1);
    assert.equal(requests[0].method,'GET');
    assert.equal(writes.length,0);
  }
});
