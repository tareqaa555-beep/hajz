'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUnifiedApp } = require('../src/unified');
const { createApp } = require('../src/app');
const auth = require('../src/auth');
const { defaultHours } = require('../src/store');

const H = { 'Content-Type': 'application/json', 'X-Hajz': '1' };
let server;
let base;
let dir;
let appU;
let salonCookie = '';
let centralCookie = '';
let salonToken = '';
// Monday 2 Nov 2026, 08:00 local
let clock = { date: '2026-11-02', minutes: 8 * 60 };

async function call(method, url, body, { cookie = '', headers = {}, baseUrl = base } = {}) {
  const res = await fetch(baseUrl + url, {
    method,
    headers: { ...(body === undefined ? {} : H), ...headers, ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, text, headers: res.headers, location: res.headers.get('location') };
}
const cookiePair = (setCookie) => (setCookie ? setCookie.split(';')[0] : '');
const entityStore = (slug) => {
  const e = appU.locals.unified.bySlug(slug);
  assert.ok(e, `entity ${slug} exists`);
  return appU.locals.unified.appFor(e).locals.store;
};
async function listen(app) {
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}` };
}
const closeServer = (srv) => new Promise((r) => srv.close(r));

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hajz-unified-'));
  // Legacy single-business data (pre-unified layout at the data root),
  // exactly like the live salon: old Egyptian demo texts still saved.
  const legacyDb = {
    version: 1,
    setupDone: true,
    secret: 'legacy-salon-secret',
    auth: auth.hashPassword('salon-secret'),
    publicUrl: 'https://hajz-production.up.railway.app/',
    settings: {
      name: 'صالون عبود',
      tagline: 'قصّات مظبوطة، فوطة سخنة، وجو حلو',
      address: 'صنعاء',
      whatsapp: '+967700000001',
      currency: 'YER',
      lang: 'ar',
      color: '#C2451E',
      theme: 'fresh',
      font: 'cairo',
      timezone: 'Asia/Aden',
      hours: defaultHours(),
      acceptingBookings: true,
      autoConfirm: true,
      slotStep: 30,
      minNotice: 60,
      maxDays: 30,
      cancelHours: 3,
      depositPercent: 0,
    },
    services: [
      { id: 'svc-cut', sort: 1, name: 'قص شعر', description: 'غسيل وقص وتسريحة', emoji: '💈', duration: 30, buffer: 5, price: 150, active: true, staffIds: [] },
      { id: 'svc-beard', sort: 2, name: 'تهذيب ذقن', description: 'تحديد وتظبيط', emoji: '🧔', duration: 20, buffer: 5, price: 80, active: true, staffIds: [] },
    ],
    staff: [
      { id: 'staff-omar', sort: 1, name: 'عمر', title: 'حلاق أول', photo: '', active: true, hours: null },
      { id: 'staff-karim', sort: 2, name: 'كريم', title: 'حلاق', photo: '', active: true, hours: null },
    ],
    blocks: [],
    nextBookingNo: 1001,
  };
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(legacyDb, null, 2));
  fs.writeFileSync(path.join(dir, 'bookings.json'), '[]');
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'uploads', 'legacy.txt'), 'legacy-upload-content');

  appU = createUnifiedApp({ dataDir: dir, createApp, clock: () => clock, centralPassword: 'central-secret', seedDemo: true, quiet: true });
  const started = await listen(appU);
  server = started.srv;
  base = started.url;
});

after(async () => {
  if (server) await closeServer(server);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('legacy salon migrates once and the directory groups entities into sections', async () => {
  const home = await call('GET', '/');
  assert.equal(home.status, 200);
  const order = ['الصالونات', 'العيادات', 'مراكز التدريب', 'خدمات أخرى'].map((h) => home.text.indexOf(`sec-pill">${h}`));
  assert.ok(order.every((i) => i >= 0), 'all four section headings visible');
  assert.ok(order[0] < order[1] && order[1] < order[2] && order[2] < order[3], 'sections in fixed order');
  const at = (s) => home.text.indexOf(s);
  assert.ok(at('صالون عبود') > order[0] && at('صالون عبود') < order[1], 'real salon under salons');
  assert.ok(at('صالون تجريبي للعناية') > order[0] && at('صالون تجريبي للعناية') < order[1], 'demo salon under salons');
  assert.ok(at('عيادة أسنان تجريبية') > order[1] && at('عيادة أسنان تجريبية') < order[2], 'demo clinic under clinics');
  assert.ok(at('مركز تدريب تجريبي') > order[2] && at('مركز التدريب تجريبي') < order[3], 'demo training center under training');
  assert.ok(at('استوديو تصوير تجريبي') > order[3], 'demo other entity under other services');
  assert.match(home.text, /مغلق ذلحين/);

  const store = entityStore('salon-abood');
  assert.equal(store.settings.name, 'صالون عبود');
  assert.deepEqual(store.sorted('services').map((s) => s.price), [150, 80]);
  assert.deepEqual(store.sorted('staff').map((s) => s.name), ['عمر', 'كريم']);
  assert.ok(auth.verifyPassword('salon-secret', store.db.auth), 'existing salon dashboard password preserved');
  assert.equal(new URL(store.db.publicUrl).pathname, '/e/salon-abood/');
  const slugs = appU.locals.unified.db.entities.map((e) => e.slug).sort();
  assert.deepEqual(slugs, ['clinic-tajribi', 'other-tajribi', 'salon-abood', 'salon-tajribi', 'training-tajribi']);
});

test('entity page keeps the current booking design and panel; legacy upload still serves', async () => {
  const page = await call('GET', '/e/salon-abood');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('قصات مضبوطة، فوطة حارة، وأجواء حلوة'), 'Yemeni migration applied on load');
  assert.ok(!page.text.includes('سخنة'), 'old Egyptian wording gone');
  assert.ok(page.text.includes('غسيل وقص وتصفيف'));
  assert.ok(page.text.includes('قص شعر') && page.text.includes('150 YER'));
  assert.ok(page.text.includes('/e/salon-abood/css/book.css'));
  assert.ok(page.text.includes('/e/salon-abood/js/book.js'));
  assert.ok(page.text.includes('"basePath":"/e/salon-abood"'));

  const manifest = await call('GET', '/e/salon-abood/manifest.webmanifest');
  assert.equal(manifest.json.start_url, '/e/salon-abood/');
  const rootManifest = await call('GET', '/manifest.webmanifest');
  assert.equal(rootManifest.json.name, 'حجز Hajz');

  const admin = await call('GET', '/e/salon-abood/admin');
  assert.equal(admin.status, 200);
  assert.ok(admin.text.includes('/js/admin.js'), 'the same Hajz Admin panel serves the entity');

  const upload = await call('GET', '/uploads/legacy.txt');
  assert.equal(upload.status, 200);
  assert.equal(upload.text.trim(), 'legacy-upload-content');
});

test('directory bottom navigation, sections, device favorites and device bookings are present only in the customer layer', async () => {
  const home = await call('GET', '/');
  assert.equal(home.status, 200);
  for (const tab of ['home', 'categories', 'favorites', 'bookings']) assert.ok(home.text.includes(`data-tab="${tab}"`), `bottom tab ${tab}`);
  for (const label of ['الرئيسية', 'الأقسام', 'المفضلة', 'حجوزاتي']) assert.ok(home.text.includes(`<span>${label}</span>`), label);
  assert.ok(home.text.includes('class="bottom-nav"'));
  assert.ok(home.text.includes('id="filters"'));
  assert.ok(home.text.includes('id="view-favorites"'));
  assert.ok(home.text.includes('id="view-bookings"'));
  assert.ok(home.text.includes('hajz:favorite-entities'));
  assert.ok(home.text.includes('hajz:my-bookings'));
  assert.ok(home.text.includes('احفظ في جوالي'));
  assert.ok(home.text.includes('data-slug="salon-abood"'));
  assert.ok(home.text.includes('data-fav="salon-abood"'));
  assert.ok(home.text.includes('data-filter="clinics"'));
  assert.ok(home.text.includes('border-radius:28px'), 'floating dock rounded');
  assert.ok(home.text.includes('backdrop-filter'), 'dock blur');
  assert.ok(home.text.includes('id="clear-search"'));
  assert.ok(home.text.includes('دوّر على صالون، عيادة، مركز تدريب...'), 'Yemeni search placeholder');
  assert.ok(home.text.includes('id="fav-count"'), 'favorites count badge');
  assert.ok(home.text.includes('sec-pill'), 'section title pill');
  assert.ok(home.text.includes('id="cat-index"'), 'categories index present for the categories tab');
  assert.ok(home.text.includes('data-cat-go="clinics"'), 'categories index button for clinics');
  assert.ok(home.text.includes('class="cat-tile"'), 'modern category tiles replace tall rows');
  assert.ok(home.text.includes('data-cat-tile="clinics"'), 'category tile for clinics');
  assert.ok(home.text.includes('cat-ic'), 'category tile icon area');
  assert.ok(home.text.includes('قص شعر · تهذيب ذقن'), 'salons tile hint from real services');
  assert.ok(home.text.includes('معاينة · تنظيف وتلميع'), 'clinics tile hint from real services');
  assert.ok(home.text.includes('جهتان'), 'two-entity count label');
  assert.ok(home.text.includes('جهة واحدة'), 'one-entity count label');
  assert.ok(home.text.includes('cat-chev'), 'tile chevron affordance');
  assert.ok(home.text.includes('data-cat-pick'), 'selected tile marker');
  assert.ok(home.text.includes("querySelector('[data-cat-pick]')"), 'tile selection syncs with chip filter');
  assert.ok(home.text.includes("tile.setAttribute('aria-pressed'"), 'tile pressed state syncs');
  assert.ok(!home.text.includes('cat-dot'), 'old meaningless dot removed');
  assert.ok(!home.text.includes('cat-item'), 'old tall category rows removed');
  assert.ok(home.text.includes('data-filter="all" aria-pressed="true"'), 'default chip pressed');
  assert.ok(home.text.includes('data-filter="clinics" aria-pressed="false"'), 'inactive chip not pressed');
  assert.ok(home.text.includes('scroll-margin-top:238px'), 'section headings clear the sticky topbar and filters');
  assert.ok(home.text.includes('class="topbar" id="topbar"'), 'compact sticky top bar replaces the hero');
  assert.ok(home.text.includes('brand-logo'), 'small brand logo in the top bar');
  assert.ok(home.text.includes('brand-name'), 'brand name beside the logo');
  assert.ok(home.text.includes('topbar{position:sticky'), 'top bar sticks');
  assert.ok(home.text.includes("addEventListener('scroll'"), 'top bar subtitle shrinks on scroll');
  assert.ok(home.text.includes('scroll-snap-type:x proximity'), 'chips snap while scrolling');
  assert.ok(home.text.includes('mask-image:linear-gradient(to left'), 'soft fade hints more chips');
  assert.ok(!home.text.includes('<h1>حجز</h1>'), 'no giant centered hero heading');
  assert.ok(home.text.includes("querySelectorAll('[data-cat-go]')"), 'categories index wired to chip filter');
  assert.ok(home.text.includes('scrollToSection'), 'section selection scrolls to its heading');
  assert.ok(home.text.includes('status-badge'));
  assert.ok(home.text.includes('svc-chip'));
  assert.ok(home.text.includes('شوف الخدمات واحجز'));
  assert.ok(home.text.includes('demo-badge'));
  assert.ok(home.text.includes('data-empty-home'));
  assert.ok(home.text.includes('prefers-reduced-motion'));
  assert.ok(!home.text.includes('data-tab="create"'), 'no central create button');
  const dirScript = home.text.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(dirScript), 'directory inline script parses');
  const page = await call('GET', '/e/salon-abood');
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes('bottom-nav'), 'entity page unchanged: no customer bottom nav');
  assert.ok(!page.text.includes('data-tab="favorites"'));
  const admin = await call('GET', '/e/salon-abood/admin');
  assert.equal(admin.status, 200);
  assert.ok(!admin.text.includes('bottom-nav'));
  assert.ok(!admin.text.includes('data-tab="bookings"'));
  assert.ok(!page.text.includes('sec-pill') && !page.text.includes('fav-count') && !page.text.includes('cat-index') && !page.text.includes('id="topbar"') && !page.text.includes('cat-tile'), 'entity page has no directory dock pieces');
  assert.ok(!admin.text.includes('sec-pill') && !admin.text.includes('clear-search') && !admin.text.includes('cat-index') && !admin.text.includes('id="topbar"') && !admin.text.includes('cat-tile'), 'admin panel has no directory dock pieces');
});

test('entities are isolated: bookings, slots, admin lists and passwords', async () => {
  const salonBook = await call('POST', '/e/salon-abood/api/bookings', {
    serviceId: 'svc-cut', staffId: 'staff-omar', date: '2026-11-02', start: 600,
    customer: { name: 'زبون الصالون', phone: '+967711111111' },
  });
  assert.equal(salonBook.status, 200, JSON.stringify(salonBook.json));
  salonToken = salonBook.json.token;
  assert.ok(salonBook.json.icsUrl.includes('/e/salon-abood/b/'), 'icsUrl is entity-prefixed');
  assert.ok(salonBook.json.manageUrl.includes('/e/salon-abood/b/'), 'manageUrl is entity-prefixed');

  const clinicStore = entityStore('clinic-tajribi');
  const clinicService = clinicStore.sorted('services')[0];
  const clinicBook = await call('POST', '/e/clinic-tajribi/api/bookings', {
    serviceId: clinicService.id, date: '2026-11-02', start: 600,
    customer: { name: 'زبون العيادة', phone: '+967722222222' },
  });
  assert.equal(clinicBook.status, 200, 'same time at another entity must not clash');

  const dup = await call('POST', '/e/salon-abood/api/bookings', {
    serviceId: 'svc-cut', staffId: 'staff-omar', date: '2026-11-02', start: 600,
    customer: { name: 'مكرر', phone: '+967733333333' },
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error, 'slot_taken');

  const clinicSlots = await call('GET', `/e/clinic-tajribi/api/slots?service=${clinicService.id}&date=2026-11-02`);
  assert.equal(clinicSlots.status, 200);
  assert.ok(clinicSlots.json.slots.some((s) => s.start === 600), 'clinic slot 600 still free after salon booking');

  const login = await call('POST', '/e/salon-abood/api/login', { password: 'salon-secret' });
  assert.equal(login.status, 200);
  salonCookie = cookiePair(login.headers.get('set-cookie'));
  assert.ok(salonCookie.startsWith('dk_session='));
  const mine = await call('GET', '/e/salon-abood/api/admin/bookings?from=2026-11-02&to=2026-11-02', undefined, { cookie: salonCookie });
  assert.equal(mine.status, 200);
  assert.ok(mine.text.includes('زبون الصالون'));
  assert.ok(!mine.text.includes('زبون العيادة'), 'salon admin must not see clinic bookings');

  const wrongClinic = await call('POST', '/e/clinic-tajribi/api/login', { password: 'salon-secret' });
  assert.equal(wrongClinic.status, 401, 'salon password must not open the clinic panel');

  const legacy = await call('GET', `/b/${salonToken}`);
  assert.equal(legacy.status, 302);
  assert.ok((legacy.location || '').includes(`/e/salon-abood/b/${salonToken}`), 'legacy manage link redirects to the entity page');
});

test('central owner panel: login, suspend hides entity, create and delete', async () => {
  const state0 = await call('GET', '/api/central/state');
  assert.deepEqual(state0.json, { configured: true, authed: false });
  const wrong = await call('POST', '/api/central/login', { password: 'not-the-secret' });
  assert.equal(wrong.status, 401);
  const ok = await call('POST', '/api/central/login', { password: 'central-secret' });
  assert.equal(ok.status, 200);
  const rawCookie = ok.headers.get('set-cookie') || '';
  assert.ok(rawCookie.startsWith('hajz_central_session='), 'central cookie set');
  assert.ok(rawCookie.includes('Path=/api/central'));
  centralCookie = cookiePair(rawCookie);

  const list = await call('GET', '/api/central/entities', undefined, { cookie: centralCookie });
  assert.equal(list.status, 200);
  const salon = list.json.entities.find((e) => e.slug === 'salon-abood');
  assert.ok(salon && salon.demo === false, 'migrated salon is the real entity');
  assert.ok(list.json.entities.find((e) => e.slug === 'clinic-tajribi').demo === true);
  const other = list.json.entities.find((e) => e.slug === 'other-tajribi');
  assert.ok(other, 'demo other entity listed centrally');

  const suspended = await call('PUT', `/api/central/entities/${other.id}`, { status: 'suspended' }, { cookie: centralCookie });
  assert.equal(suspended.status, 200, JSON.stringify(suspended.json));

  const home = await call('GET', '/');
  assert.ok(!home.text.includes('استوديو تصوير تجريبي'), 'suspended entity hidden from the directory');
  assert.equal((home.text.match(/خدمات أخرى/g) || []).length, 1, 'empty section hidden; only the filter chip remains');
  const gone = await call('GET', '/e/other-tajribi');
  assert.equal(gone.status, 503);
  assert.ok(gone.text.includes('غير متاحة ذلحين'));

  const created = await call('POST', '/api/central/entities', {
    name: 'مركز لياقة تجريبي', type: 'coach', slug: 'new-tajribi', password: 'new-secret-123', sample: true,
  }, { cookie: centralCookie });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.slug, 'new-tajribi');
  const newPage = await call('GET', '/e/new-tajribi');
  assert.ok(newPage.text.includes('مركز لياقة تجريبي'));
  const newLogin = await call('POST', '/e/new-tajribi/api/login', { password: 'new-secret-123' });
  assert.equal(newLogin.status, 200, 'owner-set password opens the new entity panel');

  const badDelete = await call('DELETE', `/api/central/entities/${created.json.id}`, { confirm: 'wrong' }, { cookie: centralCookie });
  assert.equal(badDelete.status, 400);
  const deleted = await call('DELETE', `/api/central/entities/${created.json.id}`, { confirm: 'new-tajribi' }, { cookie: centralCookie });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
  const afterDelete = await call('GET', '/e/new-tajribi');
  assert.equal(afterDelete.status, 404);
  assert.ok(fs.readdirSync(path.join(dir, 'trash')).length > 0, 'deleted tenant dir moved to trash, not hard-deleted');
});

test('join requests: public form, validation, central-only list, centered two-tone directory', async () => {
  const postForm = async (url, fields) => {
    const res = await fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
    return { status: res.status, text: await res.text() };
  };
  const readRequests = () => {
    const f = path.join(dir, 'join-requests.json');
    if (!fs.existsSync(f)) return [];
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    return Array.isArray(data) ? data : data.requests || [];
  };

  const home = await call('GET', '/');
  assert.equal(home.status, 200);
  assert.ok(home.text.includes('عندك جهة وتبغى تنضم لحجز؟'), 'directory join entry heading');
  assert.ok(home.text.includes('class="join-btn" href="/join"'), 'directory join entry links to /join');
  // Centered sections (directory layer only).
  assert.ok(home.text.includes('.cat-tile{position:relative;font:inherit;text-align:center;align-items:center;'), 'category tiles centered');
  assert.ok(home.text.includes('margin-inline:auto'), 'category icon centered');
  assert.ok(home.text.includes('.cat-name{width:100%;text-align:center;'), 'category name centered');
  assert.ok(home.text.includes('.cat-count{width:100%;text-align:center;'), 'category count centered');
  assert.ok(home.text.includes('.cat-hint{width:100%;text-align:center;'), 'category hint centered');
  assert.ok(home.text.includes('.cat-chev{position:absolute;left:50%;transform:translateX(-50%);'), 'category chevron centered below hint');
  assert.ok(home.text.includes('.cat-title{font-size:20px;margin:18px 0 10px;color:#3a2a21;text-align:center}'), 'categories heading centered');
  assert.ok(home.text.includes('.sec-title{text-align:center}'), 'home section headings centered');
  // Two-tone Hajz gradient: full pair for decorative icon, darkened first stop for white text.
  assert.ok(home.text.includes('--hajz-grad:linear-gradient(135deg,#FF8A3D,#C2451E)'), 'full two-tone gradient defined');
  assert.ok(home.text.includes('--hajz-grad-text:linear-gradient(135deg,#B95418,#C2451E)'), 'darkened text gradient defined for readable white text');
  assert.ok(home.text.includes('.chip.on{background:var(--hajz-grad-text);'), 'active chip uses two-tone gradient');
  assert.ok(home.text.includes('.sec-pill{display:inline-flex;align-items:center;justify-content:center;gap:9px;background:var(--hajz-grad-text);'), 'section pill uses two-tone gradient and centers');
  assert.ok(home.text.includes('.cat-tile.on .cat-ic{background:var(--hajz-grad);'), 'selected tile icon uses full gradient');
  assert.ok(home.text.includes('.bottom-nav button.on{color:#fff;background:var(--hajz-grad-text);'), 'active bottom tab uses two-tone gradient');
  assert.ok(home.text.includes('.join-btn{display:inline-flex;align-items:center;justify-content:center;font-weight:800;border-radius:999px;background:var(--hajz-grad-text);'), 'join button uses two-tone gradient');

  const form = await call('GET', '/join');
  assert.equal(form.status, 200);
  for (const field of ['businessName', 'type', 'city', 'requesterName', 'whatsapp', 'services', 'notes']) {
    assert.ok(form.text.includes('name="' + field + '"'), 'join form field ' + field);
  }
  assert.ok(form.text.includes('اطلب إضافة جهتك'), 'join form heading');
  assert.ok(form.text.includes('تُستخدم فقط لمراجعة طلب الإضافة'), 'join privacy notice');
  assert.ok(form.text.includes('--hajz-grad-text:linear-gradient(135deg,#B95418,#C2451E)'), 'join page uses two-tone gradient');
  assert.ok(form.text.includes('.primary{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);'), 'join submit button uses two-tone gradient');

  const beforeInvalid = readRequests().length;
  const invalid = await postForm('/join', {
    businessName: 'محل مرفوض تجريبي', type: 'salon', city: 'صنعاء',
    requesterName: 'صاحب الطلب', whatsapp: '123', services: 'خدمات قص وصبغة',
  });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.text.includes('اكتب رقم واتساب صحيح للتواصل'), 'invalid WhatsApp rejected with Arabic error');
  assert.equal(readRequests().length, beforeInvalid, 'invalid request is not saved');

  const evilName = '<script>alert(1)</script> محل آمن';
  const valid = await postForm('/join', {
    businessName: evilName, type: 'clinic', city: 'صنعاء، شارع حدة',
    requesterName: 'صاحب طلب تجريبي', whatsapp: '+967777000111',
    services: 'معاينة وتنظيف أسنان', notes: 'ملاحظة تجريبية محلية',
  });
  assert.equal(valid.status, 200);
  assert.ok(valid.text.includes('تم استلام طلبك'), 'Yemeni success page shown');
  const saved = readRequests();
  assert.equal(saved.length, beforeInvalid + 1, 'valid local request persisted under DATA_DIR');
  const item = saved.find((r) => r.whatsapp === '+967777000111');
  assert.ok(item && item.status === 'new' && item.businessName === evilName, 'valid request stored locally with new status');
  assert.ok(fs.existsSync(path.join(dir, 'join-requests.json')), 'join-requests.json created in temp data dir');

  const home2 = await call('GET', '/');
  assert.ok(!home2.text.includes(evilName) && !home2.text.includes('967777000111'), 'request data never appears on public directory');
  const page = await call('GET', '/e/salon-abood');
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes(evilName) && !page.text.includes('967777000111'), 'request data never appears on entity page');
  assert.ok(!page.text.includes('hajz-grad') && !page.text.includes('name="businessName"') && !page.text.includes('عندك جهة وتبغى تنضم'), 'entity page has no join or gradient pieces');
  const admin = await call('GET', '/e/salon-abood/admin');
  assert.equal(admin.status, 200);
  assert.ok(!admin.text.includes('hajz-grad') && !admin.text.includes('name="businessName"') && !admin.text.includes('join-request'), 'shop admin has no join or gradient pieces');

  const unauth = await call('GET', '/api/central/join-requests');
  assert.equal(unauth.status, 401, 'central join list requires owner login');
  const list = await call('GET', '/api/central/join-requests', undefined, { cookie: centralCookie });
  assert.equal(list.status, 200);
  assert.ok(list.json.requests.some((r) => r.id === item.id && r.status === 'new'), 'owner list shows the new request');

  const centralJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'central.js'), 'utf8');
  assert.ok(centralJs.includes('esc(v.businessName)'), 'central panel escapes business name before rendering');
  assert.ok(centralJs.includes('طلبات الإضافة'), 'central panel has join requests section');
  assert.ok(centralJs.includes('https://wa.me/'), 'owner-only WhatsApp link in central panel');

  const reviewed = await call('PUT', '/api/central/join-requests/' + item.id, { status: 'reviewed' }, { cookie: centralCookie });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.json));
  assert.equal(reviewed.json.status, 'reviewed');
  const afterReview = await call('GET', '/api/central/join-requests', undefined, { cookie: centralCookie });
  assert.ok(afterReview.json.requests.some((r) => r.id === item.id && r.status === 'reviewed'), 'status change persisted');

  const removed = await call('DELETE', '/api/central/join-requests/' + item.id, {}, { cookie: centralCookie });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  const afterDelete = await call('GET', '/api/central/join-requests', undefined, { cookie: centralCookie });
  assert.ok(!afterDelete.json.requests.some((r) => r.id === item.id), 'delete removes the request');
  assert.equal(readRequests().length, beforeInvalid, 'storage back to pre-test count after delete');
});

test('central panel stays locked when no central password is configured', async () => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hajz-unified-locked-'));
  const lockedApp = createUnifiedApp({ dataDir: dir2, createApp, clock: () => clock, centralPassword: '', seedDemo: false, quiet: true });
  const started = await listen(lockedApp);
  try {
    const state = await call('GET', '/api/central/state', undefined, { baseUrl: started.url });
    assert.deepEqual(state.json, { configured: false, authed: false });
    const login = await call('POST', '/api/central/login', { password: 'anything123' }, { baseUrl: started.url });
    assert.equal(login.status, 503);
    assert.equal(login.json.error, 'central_not_configured');
    const create = await call('POST', '/api/central/entities', { name: 'X', type: 'other', password: 'password123' }, { baseUrl: started.url });
    assert.equal(create.status, 503);
  } finally {
    await closeServer(started.srv);
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('reboot is idempotent: no duplicate migration, salon data preserved', async () => {
  const beforeSlugs = appU.locals.unified.db.entities.map((e) => e.slug).sort();
  appU.locals.flushAll();
  await closeServer(server);
  server = null;
  appU = createUnifiedApp({ dataDir: dir, createApp, clock: () => clock, centralPassword: 'central-secret', seedDemo: true, quiet: true });
  const started = await listen(appU);
  server = started.srv;
  base = started.url;
  const afterSlugs = appU.locals.unified.db.entities.map((e) => e.slug).sort();
  assert.deepEqual(afterSlugs, beforeSlugs);
  assert.equal(afterSlugs.filter((s) => s === 'salon-abood').length, 1, 'salon migrated exactly once');
  const store = entityStore('salon-abood');
  assert.deepEqual(store.sorted('services').map((s) => s.price), [150, 80]);
  const page = await call('GET', '/e/salon-abood');
  assert.ok(page.text.includes('قص شعر'));
});
