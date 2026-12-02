// A simple load test with no extra packages. It pretends many people are using the site at the same moment.
//
//   node scripts/loadtest.js <site address> <event id> [people] [seconds] [buy]
//
// Examples:
//   node scripts/loadtest.js http://localhost:3000 1 200 20          200 people keep opening the event page for 20 seconds
//   node scripts/loadtest.js http://localhost:3000 1 100 20 buy      the same, but each person also tries to start a checkout
//
// "buy" only makes sense in practice mode (no Paystack key) and on a copy of your data, because it really
// reserves tickets (they are released after the 15-minute hold). Do not run "buy" against a live sale.
const [base, eventId, peopleArg, secondsArg, mode] = process.argv.slice(2);
if (!base || !eventId) { console.log('Usage: node scripts/loadtest.js <site address> <event id> [people] [seconds] [buy]'); process.exit(1); }
const people = Number(peopleArg || 100), seconds = Number(secondsArg || 15), buying = mode === 'buy';

const times = [], statuses = {};
let failed = 0, stopAt = 0;
const record = (ms, status) => { times.push(ms); statuses[status] = (statuses[status] || 0) + 1; };

async function timed(path, options) {
  const started = performance.now();
  try {
    const res = await fetch(base + path, options);
    await res.arrayBuffer();
    record(performance.now() - started, res.status);
    return res;
  } catch { failed++; return null; }
}

async function person(n) {
  let ticketTypeId = null;
  while (Date.now() < stopAt) {
    const res = await timed('/api/events/' + eventId);
    if (buying && res && res.ok && !ticketTypeId) {
      const ev = await fetch(base + '/api/events/' + eventId).then((r) => r.json()).catch(() => null);
      ticketTypeId = ev && ev.ticketTypes && ev.ticketTypes[0] && ev.ticketTypes[0].id;
    }
    if (buying && ticketTypeId) {
      await timed('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticketTypeId, quantity: 1, name: 'Load ' + n, email: `load${n}-${Date.now()}@example.com` }) });
    }
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 200));      // a real person pauses between clicks
  }
}

(async () => {
  console.log(`${people} people for ${seconds} seconds against ${base} (event ${eventId})${buying ? ', trying to buy' : ''}...`);
  stopAt = Date.now() + seconds * 1000;
  await Promise.all(Array.from({ length: people }, (_, i) => person(i)));
  times.sort((a, b) => a - b);
  const at = (p) => (times.length ? times[Math.min(times.length - 1, Math.floor(times.length * p))] : 0).toFixed(0);
  const bad = Object.entries(statuses).filter(([s]) => Number(s) >= 500).reduce((n, [, c]) => n + c, 0);
  console.log(`Requests answered: ${times.length}   (${(times.length / seconds).toFixed(0)} per second)`);
  console.log(`Could not connect or timed out: ${failed}`);
  console.log(`Answers by status: ${JSON.stringify(statuses)}`);
  console.log(`Time to answer (ms): median ${at(0.5)}, 95% under ${at(0.95)}, 99% under ${at(0.99)}, slowest ${at(1)}`);
  console.log(bad || failed ? 'RESULT: there were errors. Look at the numbers above and at the server log.' : 'RESULT: no server errors.');
  console.log('Note: 429 means the rate limit stopped people. Raise LIMIT_API / LIMIT_CHECKOUT if that is not what you want.');
})();
