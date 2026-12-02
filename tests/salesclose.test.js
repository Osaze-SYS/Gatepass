// "Sales close": how long tickets stay on sale after an event starts.
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

let t, org;
test.before(async () => { t = await boot(); org = await t.register('org@salesclose.test'); });
test.after(() => t.close());

const HOUR = 1 / 24;                                    // makeEvent's `days` option, for one hour
const quote = (typeId) => t.api('/api/quote', { ticketTypeId: typeId, quantity: 1 });
const detail = async (eventId) => (await t.api(`/api/events/${eventId}`)).body;
const moveStart = (eventId, hoursAgo) => t.db.query("UPDATE events SET starts_at = NOW() - make_interval(hours => $2) WHERE id = $1", [eventId, hoursAgo]);

test('a new event that does not set it stops selling when it starts', async () => {
  const res = await t.api('/api/organizer/events', { title: 'Default Close', venue: 'Hall', category: 'Tech', startsAt: t.inDays(3), ticketTypes: [{ name: 'Regular', priceNaira: 1000, capacity: 5 }] }, org);
  assert.strictEqual(res.status, 201);
  const ev = await detail(res.body.id);
  assert.strictEqual(ev.salesCloseHours, 0);
  assert.strictEqual(ev.salesOpen, true);              // still upcoming, so it is on sale
});

test('with "when the event starts", checkout and quote are refused once it has started', async () => {
  const ev = await t.makeEvent(org, { days: -HOUR, salesCloseHours: 0 });      // started one hour ago
  const buy = await t.buy(ev.typeId, 1);
  assert.strictEqual(buy.status, 409);
  assert.strictEqual(buy.body.error, 'Sales for this event have ended.');
  assert.strictEqual((await quote(ev.typeId)).status, 409);
  assert.strictEqual((await detail(ev.eventId)).salesOpen, false);
  const stock = (await t.db.query('SELECT sold FROM ticket_types WHERE id = $1', [ev.typeId])).rows[0].sold;
  assert.strictEqual(stock, 0);                         // a refused order holds nothing
});

test('door sales: tickets keep selling for the chosen number of hours after the start, then stop', async () => {
  const ev = await t.makeEvent(org, { days: -2 * HOUR, salesCloseHours: 3 });  // started 2 hours ago, sells until 3 hours after the start
  const ok = await t.buy(ev.typeId, 1);
  assert.ok(ok.body.reference, JSON.stringify(ok.body));
  assert.strictEqual((await quote(ev.typeId)).status, 200);
  const open = await detail(ev.eventId);
  assert.strictEqual(open.salesOpen, true);
  assert.strictEqual(open.salesCloseHours, 3);
  await moveStart(ev.eventId, 4);                        // now it started 4 hours ago, past the 3-hour limit
  assert.strictEqual((await t.buy(ev.typeId, 2)).status, 409);
  assert.strictEqual((await quote(ev.typeId)).status, 409);
  assert.strictEqual((await detail(ev.eventId)).salesOpen, false);
});

test('free tickets follow the same rule', async () => {
  const ev = await t.makeEvent(org, { days: -HOUR, priceNaira: 0, salesCloseHours: 0 });
  assert.strictEqual((await t.buy(ev.typeId, 3)).status, 409);
});

test('an order that was started while sales were open can still be paid after they close', async () => {
  const ev = await t.makeEvent(org, { days: HOUR, salesCloseHours: 0 });        // starts in one hour
  const { body } = await t.buy(ev.typeId, 4);
  assert.ok(body.reference);
  await moveStart(ev.eventId, 1);                        // the event starts while the buyer is on the payment page
  await t.api('/api/mock/pay', { reference: body.reference });
  const order = (await t.api(`/api/orders/${body.reference}`)).body;
  assert.strictEqual(order.status, 'paid');
  assert.strictEqual(order.tickets.length, 1);
});

test('only the listed options are accepted', async () => {
  for (const bad of [-1, 2, 5, 25, 'abc']) {
    const res = await t.api('/api/organizer/events', { title: 'Bad', venue: 'Hall', category: 'Tech', startsAt: t.inDays(3), salesCloseHours: bad, ticketTypes: [{ name: 'Regular', priceNaira: 1000, capacity: 5 }] }, org);
    assert.strictEqual(res.status, 400, `value ${bad} should be refused`);
  }
  for (const good of [0, 1, 3, 6, 12, 24]) {
    const res = await t.api('/api/organizer/events', { title: 'Good', venue: 'Hall', category: 'Tech', startsAt: t.inDays(3), salesCloseHours: good, ticketTypes: [{ name: 'Regular', priceNaira: 1000, capacity: 5 }] }, org);
    assert.strictEqual(res.status, 201, `value ${good} should be accepted`);
  }
});

test('editing changes the setting, and an edit that leaves it out keeps what the event has', async () => {
  const ev = await t.makeEvent(org, { days: 4, salesCloseHours: 6 });
  const current = await detail(ev.eventId);
  const body = (extra) => ({ title: 'Edited', venue: 'Hall', category: 'Tech', startsAt: current.starts_at, refundCutoffHours: 48, ticketTypes: [{ id: ev.typeId, name: 'Regular', priceNaira: 1000, capacity: 10 }], ...extra });
  assert.strictEqual((await t.api(`/api/organizer/events/${ev.eventId}`, body(), org, 'PUT')).status, 200);
  assert.strictEqual((await detail(ev.eventId)).salesCloseHours, 6);               // left out: unchanged
  assert.strictEqual((await t.api(`/api/organizer/events/${ev.eventId}`, body({ salesCloseHours: 12 }), org, 'PUT')).status, 200);
  assert.strictEqual((await detail(ev.eventId)).salesCloseHours, 12);
  assert.strictEqual((await t.api(`/api/organizer/events/${ev.eventId}`, body({ salesCloseHours: 7 }), org, 'PUT')).status, 400);
  const mine = (await t.api('/api/organizer/events', null, org)).body.find((e) => e.id === ev.eventId);
  assert.strictEqual(mine.sales_close_hours, 12);                                    // the organizer list returns it for the edit form
});
