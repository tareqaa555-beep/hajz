'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { migrateBookingKinds } = require('../src/store');

const H = { 'Content-Type': 'application/json', 'X-Hajz': '1' };
let server; let base; let dir; let cookie = '';
const clock = { date: '2026-11-02', minutes: 8 * 60 }; // Monday

async function call(method, url, body, auth = false) {
  const res = await fetch(base + url, {
    method,
    headers: { ...H, ...(auth ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, text, headers: res.headers };
}
const book = (body) => call('POST', '/api/bookings', { customer: { name: 'Test Buyer', phone: '777777777' }, ...body });
const addSvc = async (body) => {
  const r = await call('POST', '/api/admin/services', { active: true, staffIds: [], buffer: 0, ...body }, true);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hajz-kinds-'));
  const app = createApp({ dataDir: dir, quiet: true, clock: () => clock });
  await new Promise((res) => (server = app.listen(0, '127.0.0.1', res)));
  base = `http://127.0.0.1:${server.address().port}`;
  const setup = await call('POST', '/api/setup', {
    setupCode: app.locals.setupCode, name: 'Kinds Lab', whatsapp: '+967773201030',
    currency: 'YER', lang: 'en', password: 'supersecret', sample: false, timezone: 'Asia/Aden',
  });
  assert.equal(setup.status, 200);
  cookie = setup.headers.get('set-cookie').split(';')[0];
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('legacy services migrate to booking kinds by name/duration', () => {
  const db = { services: [
    { name: 'غرفة مفردة', duration: 60 }, { name: 'شاليه ليوم كامل', duration: 480 },
    { name: 'مقعد نقل بين المحافظات', duration: 360 }, { name: 'قص شعر', duration: 30 },
  ] };
  migrateBookingKinds(db);
  assert.deepEqual(db.services.map((x) => x.bookingKind), ['nights', 'day', 'trip', 'hour']);
  assert.equal(db.services[2].capacity, 20);
  assert.equal(migrateBookingKinds(db), false, 'idempotent');
});

test('hour kind: booked start is shown taken with includeTaken, hidden by default', async () => {
  const cut = await addSvc({ name: 'HourCut', duration: 30, price: 100, bookingKind: 'hour' });
  const ok = await book({ serviceId: cut.id, date: '2026-11-03', start: 600 });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const all = (await call('GET', `/api/slots?service=${cut.id}&date=2026-11-03&includeTaken=1`)).json.slots;
  assert.equal(all.find((x) => x.start === 600).taken, true);
  assert.equal(all.find((x) => x.start === 630).taken, false);
  const free = (await call('GET', `/api/slots?service=${cut.id}&date=2026-11-03`)).json.slots;
  assert.ok(!free.some((x) => x.start === 600));
});

test('day kind: one booking per date, price is the day price', async () => {
  const chalet = await addSvc({ name: 'DayChalet', duration: 480, price: 15000, bookingKind: 'day' });
  const a = await book({ serviceId: chalet.id, date: '2026-11-03', start: 0 });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(a.json.deposit, 0);
  const dup = await book({ serviceId: chalet.id, date: '2026-11-03', start: 0 });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error, 'slot_taken');
  const per = (await call('GET', `/api/periods?service=${chalet.id}&from=2026-11-03&to=2026-11-04`)).json.periods;
  assert.deepEqual(per.map((x) => x.remaining), [0, 1]);
  const wa = decodeURIComponent(new URL(a.json.whatsappUrl).searchParams.get('text'));
  assert.match(wa, /Full-day/);
  assert.match(wa, /Test Buyer/);
});

test('nights kind: nightly price × nights and per-night inventory', async () => {
  const room = await addSvc({ name: 'NightRoom', duration: 60, price: 8000, bookingKind: 'nights', units: 1 });
  const a = await book({ serviceId: room.id, checkIn: '2026-11-03', checkOut: '2026-11-06', start: 0 });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  const wa = decodeURIComponent(new URL(a.json.whatsappUrl).searchParams.get('text'));
  assert.match(wa, /3 nights/);
  const overlap = await book({ serviceId: room.id, checkIn: '2026-11-05', checkOut: '2026-11-07', start: 0 });
  assert.equal(overlap.status, 409);
  const after = await book({ serviceId: room.id, checkIn: '2026-11-06', checkOut: '2026-11-07', start: 0 });
  assert.equal(after.status, 200, JSON.stringify(after.json));
});

test('trip kind: capacity, departure times, seats and per-seat price', async () => {
  const seat = await addSvc({ name: 'TripSeat', duration: 360, price: 6000, bookingKind: 'trip', capacity: 20, from: 'Sanaa', to: 'Aden', departureTimes: ['08:00', '14:00'] });
  const a = await book({ serviceId: seat.id, date: '2026-11-03', start: 480, qty: 15 });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  const wa = decodeURIComponent(new URL(a.json.whatsappUrl).searchParams.get('text'));
  assert.match(wa, /Sanaa/);
  assert.match(wa, /15 seats/);
  const per = (await call('GET', `/api/periods?service=${seat.id}&from=2026-11-03&to=2026-11-03&departure=480`)).json.periods;
  assert.equal(per[0].remaining, 5);
  const tooMany = await book({ serviceId: seat.id, date: '2026-11-03', start: 480, qty: 6 });
  assert.equal(tooMany.status, 409);
  const badTime = await book({ serviceId: seat.id, date: '2026-11-04', start: 999, qty: 1 });
  assert.equal(badTime.status, 400);
});
