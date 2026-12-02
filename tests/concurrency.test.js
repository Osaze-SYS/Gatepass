// Many buyers at the same moment: stock and discount codes must never be oversold.
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');
const { coalesce, PictureCache } = require('../src/cache');

let t, org;
test.before(async () => { t = await boot(); org = await t.register('org@rush.test'); });
test.after(() => t.close());

const soldOf = async (typeId) => (await t.db.query('SELECT sold FROM ticket_types WHERE id = $1', [typeId])).rows[0].sold;

test('100 people buying the last 5 tickets at the same moment: exactly 5 succeed', async () => {
  const { typeId } = await t.makeEvent(org, { capacity: 5, priceNaira: 1000 });
  const results = await Promise.all(Array.from({ length: 100 }, (_, i) => t.buy(typeId, 1000 + i)));
  const won = results.filter((r) => r.body.reference);
  assert.strictEqual(won.length, 5);
  assert.ok(results.filter((r) => !r.body.reference).every((r) => r.status === 409));
  assert.strictEqual(await soldOf(typeId), 5);
  await Promise.all(won.map((r) => t.api('/api/mock/pay', { reference: r.body.reference })));
  const issued = (await t.db.query('SELECT COUNT(*) AS n FROM tickets WHERE ticket_type_id = $1', [typeId])).rows[0].n;
  assert.strictEqual(Number(issued), 5);
});

test('orders for several tickets each never push sold above capacity', async () => {
  const { typeId } = await t.makeEvent(org, { capacity: 7, priceNaira: 1000 });
  const results = await Promise.all(Array.from({ length: 40 }, (_, i) => t.buy(typeId, 2000 + i, 2)));
  assert.strictEqual(results.filter((r) => r.body.reference).length, 3);          // 3 orders x 2 = 6 of 7
  assert.strictEqual(await soldOf(typeId), 6);
});

test('a discount code with 3 uses is used by exactly 3 buyers when 30 try at once', async () => {
  const { eventId, typeId } = await t.makeEvent(org, { capacity: 100, priceNaira: 5000 });
  assert.strictEqual((await t.api(`/api/organizer/events/${eventId}/discounts`, { code: 'RUSH', kind: 'percent', value: 10, maxUses: 3 }, org)).status, 201);
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => t.buy(typeId, 3000 + i, 1, { code: 'RUSH' })));
  assert.strictEqual(results.filter((r) => r.body.reference).length, 3);
  const used = (await t.db.query("SELECT used_count FROM discount_codes WHERE code = 'RUSH' AND event_id = $1", [eventId])).rows[0].used_count;
  assert.strictEqual(used, 3);
  assert.strictEqual(await soldOf(typeId), 3);                                    // refused orders gave their stock back
});

test('many people loading the same event page at once all get the right answer', async () => {
  const { eventId, typeId } = await t.makeEvent(org, { capacity: 10, priceNaira: 1000 });
  const pages = await Promise.all(Array.from({ length: 200 }, () => t.api(`/api/events/${eventId}`)));
  assert.ok(pages.every((p) => p.status === 200 && p.body.ticketTypes[0].remaining === 10));
  await t.buy(typeId, 4000);
  assert.strictEqual((await t.api(`/api/events/${eventId}`)).body.ticketTypes[0].remaining, 9);     // nothing is kept stale afterwards
  const list = await Promise.all(Array.from({ length: 50 }, () => t.api('/api/events')));
  assert.ok(list.every((l) => l.status === 200 && Array.isArray(l.body)));
});

test('coalesce shares one run between simultaneous callers, then starts fresh', async () => {
  let runs = 0;
  const work = async () => { runs++; await new Promise((r) => setTimeout(r, 30)); return runs; };
  const first = await Promise.all([coalesce('k', work), coalesce('k', work), coalesce('k', work)]);
  assert.deepStrictEqual(first, [1, 1, 1]);
  assert.strictEqual(await coalesce('k', work), 2);
  await assert.rejects(Promise.all([coalesce('bad', async () => { throw new Error('boom'); }), coalesce('bad', async () => 1)]), /boom/);
  assert.strictEqual(await coalesce('bad', async () => 'ok'), 'ok');              // a failure is not remembered
});

test('the picture cache stays under its size limit and drops the least recently used picture', () => {
  const cache = new PictureCache(10);
  cache.set(1, 'image/png', Buffer.alloc(4)); cache.set(2, 'image/png', Buffer.alloc(4));
  assert.ok(cache.get(1));                                                         // 1 is now more recent than 2
  cache.set(3, 'image/png', Buffer.alloc(4));                                      // 12 bytes > 10: the oldest (2) goes
  assert.ok(cache.get(1) && cache.get(3));
  assert.strictEqual(cache.get(2), null);
  assert.ok(cache.bytes <= 10);
  cache.set(4, 'image/png', Buffer.alloc(50));                                     // bigger than the whole cache: not kept
  assert.strictEqual(cache.get(4), null);
  cache.delete(1);
  assert.strictEqual(cache.get(1), null);
  assert.strictEqual(cache.bytes, 4);
});
