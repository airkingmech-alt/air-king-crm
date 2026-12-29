import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest } from '../client/public/book/intent.js';

const today = '2026-12-28'; // Monday in the business time zone
const context = { today, date: '2026-12-29', times: ['08:00', '10:30', '13:00', '14:00'] };
const parse = (text, extra = {}) => parseRequest(text, { ...context, ...extra });

test('intake extracts symptoms and time preferences without deciding a booking', () => {
  assert.deepEqual(parse('My furnace quit working. Can you come tomorrow morning?'), {
    service: 'Heating repair', issue: 'My furnace quit working', date: '2026-12-29', period: 'morning'
  });
  assert.deepEqual(parse('My AC is blowing hot air. Tomorrow at two thirty PM'), {
    service: 'Cooling repair', issue: 'My AC is blowing hot air', date: '2026-12-29', time: '14:30'
  });
  assert.deepEqual(parse('The heat pump is not working in Cameron'), {
    service: 'Heating repair', issue: 'The heat pump is not working', city: 'Cameron'
  });
  assert.deepEqual(parse('I have no heat, schedule me for Tuesday'), {
    service: 'Heating repair', issue: 'I have no heat', date: '2026-12-29'
  });
  assert.equal(parse('The house is not heating').service, 'Heating repair');
  assert.equal(parse('My air conditioner stopped').service, 'Cooling repair');
  assert.equal(parse('I need someone tomorrow. My AC is leaking').issue, 'My AC is leaking');
  assert.equal(parse('Fan spins but motor stalls', { field: 'issue' }).issue, 'Fan spins but motor stalls');
});

test('intake handles changed dates, year boundaries, periods, clock times and first available', () => {
  assert.deepEqual(parse('Next Monday at ten thirty'), { date: '2027-01-04', time: '10:30' });
  assert.deepEqual(parse('January 3rd at 1:30 p.m.'), { date: '2027-01-03', time: '13:30' });
  assert.deepEqual(parse('No, not Tuesday, Wednesday afternoon instead'), { date: '2026-12-30', period: 'afternoon' });
  assert.deepEqual(parse('tomorrow, first opening'), { date: '2026-12-29', time: '08:00' });
  assert.deepEqual(parse('first available in the afternoon'), { time: '13:00', period: 'afternoon' });
  assert.deepEqual(parse('first opening next Thursday'), { date: '2026-12-31', action: 'first' });
  assert.deepEqual(parse('earliest time', { times: [] }), { action: 'first' });
  assert.deepEqual(parse('any time'), { period: 'any' });
  assert.deepEqual(parse('Actually, cooling not heating'), { service: 'Cooling repair' });
  assert.deepEqual(parse('Actually, make it 3'), { time: '15:00' });
});

test('intake separates typed and dictated contact fields from times', () => {
  assert.deepEqual(parse('My name is Cameron Smith, 12345 N Main St, Lathrop MO 64465, +1 (816) 555-0123, cam@example.com'), {
    name: 'Cameron Smith', phone: '8165550123', email: 'cam@example.com', street: '12345 N Main St', city: 'Lathrop', zip: '64465'
  });
  assert.deepEqual(parse('Call me at eight one six five five five zero one two three'), { phone: '8165550123' });
  assert.deepEqual(parse('Dana O’Connor', { field: 'name' }), { name: "Dana O'Connor" });
  assert.deepEqual(parse('dana dot test at example dot com', { field: 'email' }), { email: 'dana.test@example.com' });
  assert.deepEqual(parse('I live at 101 NE 3rd St., Smithville, MO 64089'), { street: '101 NE 3rd St.', city: 'Smithville', zip: '64089' });
  assert.deepEqual(parse('203 County Road 12, Lawson, MO 64062'), { street: '203 County Road 12', city: 'Lawson', zip: '64062' });
  assert.deepEqual(parse('address is 7 Main, Plattsburg', { field: 'street' }), { street: '7 Main', city: 'Plattsburg' });
  assert.deepEqual(parse('six four zero six zero', { field: 'zip' }), { zip: '64060' });
  assert.equal(parse('My A/C is not cooling and I am in Kearney').name, undefined);
  for (const town of ['Lathrop', 'Plattsburg', 'Cameron', 'Gower', 'Kearney', 'Smithville', 'Lawson', 'Polo', 'Braymer', 'Turney', 'Trimble', 'Holt']) {
    assert.deepEqual(parse(town.toLowerCase(), { field: 'city' }), { city: town });
  }
});

test('intake urgent, potentially dangerous and unsupported requests do not proceed', () => {
  for (const phrase of ['I smell natural gas', 'Gas leak', 'My CO detector is beeping', 'Smoke in my furnace', 'My air conditioner is on fire', 'I suspect carbon monoxide', 'I smell gas, need help ASAP']) {
    assert.deepEqual(parse(phrase, { reviewing: true }), { action: 'emergency' }, phrase);
  }
  for (const phrase of ['Can someone come right now?', 'I need a technician now', 'urgent', 'Please come as soon as possible']) {
    assert.deepEqual(parse(phrase), { action: 'urgent' }, phrase);
  }
  for (const phrase of ['Duct cleaning', 'Replace my AC', 'Furnace tune-up', 'I need a quote', 'commercial refrigeration']) {
    assert.deepEqual(parse(phrase), { action: 'manual' }, phrase);
  }
});

test('intake confirms only standalone explicit approval while reviewing', () => {
  for (const phrase of ['Yes, confirm.', 'I confirm', 'Yes, book it please']) {
    assert.equal(parse(phrase, { reviewing: true }).action, 'confirm');
    assert.notEqual(parse(phrase).action, 'confirm');
  }
  for (const phrase of ['Yes, but Wednesday', 'Can you confirm?', 'yes?', 'Yes, confirm at 3', 'I think so', 'no', 'Okay', 'sounds good', 'Do not book it']) {
    assert.notEqual(parse(phrase, { reviewing: true }).action, 'confirm', phrase);
  }
  assert.deepEqual(parse('No thanks', { reviewing: true }), { action: 'cancel' });
  assert.deepEqual(parse('Thanks, goodbye'), { action: 'end' });
});
