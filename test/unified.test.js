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
  // Home is discovery only: ONE unified list, every active entity exactly once.
  assert.ok(home.text.includes('كل الجهات'), 'unified list heading');
  assert.ok(home.text.includes('id="unified-cards"'), 'unified list container');
  for (const slug of ['salon-abood', 'salon-tajribi', 'clinic-tajribi', 'doctor-tajribi', 'park-tajribi', 'hotel-tajribi', 'travel-tajribi', 'transport-tajribi', 'training-tajribi', 'other-tajribi']) {
    assert.equal((home.text.match(new RegExp(`data-slug="${slug}"`, 'g')) || []).length, 1, `entity ${slug} appears exactly once on home`);
  }
  for (const name of ['صالون عبود', 'صالون تجريبي للعناية', 'عيادة أسنان تجريبية', 'عيادة أطباء تجريبية', 'منتزه وشاليهات تجريبي', 'فندق تجريبي', 'مكتب سفريات وسياحة تجريبي', 'خدمات نقل تجريبية', 'مركز تدريب تجريبي', 'استوديو تصوير تجريبي']) {
    assert.ok(home.text.includes(name), `home lists ${name}`);
  }
  assert.ok(!home.text.includes('class="dir-section"'), 'no grouped section lists on home');
  assert.ok(!home.text.includes('sec-pill">الصالونات'), 'no per-section headings on home');
  assert.ok(home.text.indexOf('data-slug="salon-abood"') > home.text.indexOf('id="unified-cards"'), 'cards live inside the unified list');
  assert.match(home.text, /مغلق ذلحين/);

  const store = entityStore('salon-abood');
  assert.equal(store.settings.name, 'صالون عبود');
  assert.deepEqual(store.sorted('services').map((s) => s.price), [150, 80]);
  assert.deepEqual(store.sorted('staff').map((s) => s.name), ['عمر', 'كريم']);
  assert.ok(auth.verifyPassword('salon-secret', store.db.auth), 'existing salon dashboard password preserved');
  assert.equal(new URL(store.db.publicUrl).pathname, '/e/salon-abood/');
  const slugs = appU.locals.unified.db.entities.map((e) => e.slug).sort();
  assert.deepEqual(slugs, ['clinic-tajribi', 'doctor-tajribi', 'hotel-tajribi', 'other-tajribi', 'park-tajribi', 'salon-abood', 'salon-tajribi', 'training-tajribi', 'transport-tajribi', 'travel-tajribi']);
  const typeOf = (slug) => appU.locals.unified.bySlug(slug).type;
  assert.equal(typeOf('salon-abood'), 'men_salon', 'salon-abood classified as men salon');
  assert.equal(typeOf('salon-tajribi'), 'women_salon', 'salon-tajribi classified as women salon');
  assert.equal(typeOf('clinic-tajribi'), 'dental_clinic', 'clinic-tajribi classified as dental clinic by slug');
  assert.equal(typeOf('doctor-tajribi'), 'doctor_clinic', 'new doctor demo seeded');
  assert.equal(typeOf('park-tajribi'), 'park_chalet', 'new park/chalet demo seeded');
  assert.equal(typeOf('hotel-tajribi'), 'hotel', 'new hotel demo seeded');
  assert.equal(typeOf('travel-tajribi'), 'travel_tourism', 'travel demo seeded');
  assert.equal(typeOf('transport-tajribi'), 'transport', 'transport demo seeded');
  const hotelPage = await call('GET', '/e/hotel-tajribi');
  assert.equal(hotelPage.status, 200);
  assert.ok(hotelPage.text.includes('فندق تجريبي') && hotelPage.text.includes('غرفة مفردة'), 'hotel demo page shows rooms');
  assert.deepEqual(entityStore('hotel-tajribi').sorted('services').map((x) => x.price), [8000, 12000, 20000], 'hotel demo room prices in YER');
  const parkPage = await call('GET', '/e/park-tajribi');
  assert.ok(parkPage.text.includes('شاليه ليوم كامل'), 'park/chalet demo page shows chalet service');
  const doctorPage = await call('GET', '/e/doctor-tajribi');
  assert.ok(doctorPage.text.includes('معاينة عامة'), 'doctor demo page shows general consultation');
  const travelPage = await call('GET', '/e/travel-tajribi');
  assert.ok(travelPage.text.includes('مكتب سفريات وسياحة تجريبي') && travelPage.text.includes('استشارة سفر'), 'travel demo page shows travel consultation');
  const transportPage = await call('GET', '/e/transport-tajribi');
  assert.ok(transportPage.text.includes('خدمات نقل تجريبية') && transportPage.text.includes('مقعد نقل بين المحافظات'), 'transport demo page shows intercity seat');
});

test('entity page keeps the current booking design and panel; legacy upload still serves', async () => {
  const page = await call('GET', '/e/salon-abood');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('قصات مضبوطة، فوطة حارة، وأجواء حلوة'), 'Yemeni migration applied on load');
  assert.ok(!page.text.includes('سخنة'), 'old Egyptian wording gone');
  assert.ok(page.text.includes('غسيل وقص وتصفيف'));
  assert.ok(page.text.includes('قص شعر') && page.text.includes('150 YER'));
  assert.ok(page.text.includes('/e/salon-abood/css/book.css'));
  // Legacy salon still carried the old system-default orange: it moves to the
  // petrol defaults on load, and the page carries the Creative Media footer.
  assert.ok(page.text.includes('--brand:#0E515A') && page.text.includes('--brand2:#1B7F89'), 'legacy default colour migrated to petrol on the office page');
  assert.ok(page.text.includes('hajz-footer') && page.text.includes('Creative Media') && page.text.includes('773201030'), 'Creative Media footer on the office page');
  assert.ok(page.text.includes('واتساب كريتيف ميديا') && !page.text.includes('hajz-footer-sub'), 'office footer is a slim one-line Creative WhatsApp strip');
  assert.ok(!page.text.includes('class="powered">نظام حجز'), 'old open-source powered line gone from the office page');
  const bookCss = await call('GET', '/e/salon-abood/css/book.css');
  assert.ok(bookCss.text.includes('--bg: #F3F7F7'), 'office page uses the main app light petrol-tinted background');
  assert.ok(bookCss.text.includes('body:has(.install-bar:not([hidden]))'), 'office page trims bottom whitespace when no fixed bar is visible');
  assert.ok(!bookCss.text.includes('#0f1012') && !bookCss.text.includes('#18191c'), 'office page no longer goes black in phone dark mode');
  // Web dashboard login identity unified with the petrol app: petrol brand
  // default, no purple side panel, no black dark mode, Creative Media footer
  // in the auth shell, and the no-fees/no-commissions line removed.
  const adminCss = await call('GET', '/e/salon-abood/css/admin.css');
  assert.ok(adminCss.text.includes('--brand: #0E515A'), 'admin login defaults to the petrol brand colour');
  assert.ok(!adminCss.text.includes('#6d28d9') && !adminCss.text.includes('#6D28D9'), 'old purple gone from the admin login identity');
  assert.ok(!adminCss.text.includes('#0e0f11') && !adminCss.text.includes('prefers-color-scheme: dark'), 'admin login panel no longer goes black in phone dark mode');
  assert.ok(adminCss.text.includes('.hajz-footer'), 'admin auth shell carries the Creative Media footer styles');
  const adminJs = await call('GET', '/e/salon-abood/js/admin.js');
  assert.ok(adminJs.text.includes('hajz-footer') && adminJs.text.includes('Creative Media') && adminJs.text.includes('773201030'), 'admin auth shell shows the Creative Media footer');
  const i18nAr = await call('GET', '/e/salon-abood/api/i18n/ar');
  assert.equal(i18nAr.json.strings.authTagline, 'صفحة حجز خاصة بك.', 'no-fees/no-commissions line removed from the login tagline');
  const i18nEn = await call('GET', '/e/salon-abood/api/i18n/en');
  assert.equal(i18nEn.json.strings.authTagline, 'Your own booking page.', 'English login tagline matches');
  const tenantState = await call('GET', '/e/salon-abood/api/state');
  assert.equal(tenantState.json.color, '#0E515A', 'state exposes the office colour so the login page can adopt it');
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
  assert.ok(!home.text.includes('id="filters"'), 'no separate sticky search card under the header');
  // One merged sticky row: logo + name + search + share; chips scroll away in .controls.
  const topbarIdx = home.text.indexOf('id="topbar"');
  const controlsIdx = home.text.indexOf('class="controls"');
  const catIdxIdx = home.text.indexOf('id="cat-index"');
  assert.ok(topbarIdx > -1 && controlsIdx > topbarIdx && catIdxIdx > controlsIdx, 'merged topbar then controls then cat-index order');
  const topbarSeg = home.text.slice(topbarIdx, controlsIdx);
  const controlsSeg = home.text.slice(controlsIdx, catIdxIdx);
  assert.ok(topbarSeg.includes('class="search header-search"') && topbarSeg.includes('id="q"'), 'search lives inside the logo row');
  assert.ok(topbarSeg.includes('data-share-directory'), 'directory share sits in the merged header row');
  for (const piece of ['data-filter=', 'data-city-filter', 'data-open-now']) {
    assert.ok(!topbarSeg.includes(piece), 'merged header excludes ' + piece);
    assert.ok(controlsSeg.includes(piece), 'single scrolling chips row includes ' + piece);
  }
  assert.ok(!controlsSeg.includes('id="install-hajz"'), 'big install pill demoted out of controls');
  assert.ok(home.text.includes('id="install-hajz"'), 'demoted install still present');
  assert.ok(!topbarSeg.includes('id="install-hajz"'), 'merged header excludes the install button');
  assert.ok(home.text.includes('placeholder="دوّر على جهة…"'), 'short search placeholder never truncates mid-word');
  assert.ok(!home.text.includes('دوّر على صالون، عيادة، مركز تدريب...'), 'old long placeholder removed');
  assert.ok(home.text.includes('.controls{margin:6px 0 0;padding:2px 0 4px;'), 'controls strip is very slim and scrolls away');
  assert.ok(home.text.includes('min-height:36px'), 'slim filter chips');
  assert.ok(home.text.includes('class="chips main-chips"'), 'one combined chips row (categories + city + open)');
  assert.ok(home.text.includes('id="unified-cards"'), 'unified once-only list container');
  assert.ok(home.text.includes('id="result-bar"'), 'filter result bar present');
  assert.ok(home.text.includes('data-shown-count'), 'result bar shown count');
  assert.ok(home.text.includes('data-show-all'), 'show-all reset in result bar');
  assert.ok(home.text.includes('كل الجهات'), 'unified list heading');
  assert.ok(home.text.includes('class="stats-strip"'), 'compact stats strip');
  assert.ok(home.text.includes('data-slider="promo"'), 'promo slider unit (kind promo)');
  assert.ok(home.text.includes('data-slider="ads"'), 'ads slider unit (kind ad)');
  assert.ok(home.text.includes('data-home-only'), 'home-only blocks marked so the sections view is tiles only');
  assert.ok(!home.text.includes('scrollToSection'), 'old grouped-section scroll helper removed');
  assert.ok(home.text.includes('.controls{margin:'), 'controls card styling present');
  assert.ok(!home.text.includes('.controls{position:sticky'), 'controls are not sticky');
  assert.ok(home.text.includes('id="view-favorites"'));
  assert.ok(home.text.includes('id="view-bookings"'));
  assert.ok(home.text.includes('hajz:favorite-entities'));
  assert.ok(home.text.includes('hajz:my-bookings'));
  assert.ok(home.text.includes('احفظ في جوالي'));
  assert.ok(home.text.includes('data-slug="salon-abood"'));
  assert.ok(home.text.includes('data-fav="salon-abood"'));
  assert.ok(home.text.includes('data-filter="dental_clinic"'));
  assert.ok(home.text.includes('border-radius:28px'), 'floating dock rounded');
  assert.ok(home.text.includes('backdrop-filter'), 'dock blur');
  assert.ok(home.text.includes('id="clear-search"'));
  assert.ok(home.text.includes('id="fav-count"'), 'favorites count badge');
  assert.ok(home.text.includes('sec-pill'), 'section title pill');
  assert.ok(home.text.includes('id="cat-index"'), 'categories index present for the categories tab');
  assert.ok(home.text.includes('data-cat-go="dental_clinic"'), 'categories index button for clinics');
  assert.ok(home.text.includes('class="cat-tile"'), 'modern category tiles replace tall rows');
  assert.ok(home.text.includes('data-cat-tile="dental_clinic"'), 'category tile for clinics');
  assert.ok(home.text.includes('cat-ic'), 'category tile icon area');
  assert.ok(home.text.includes('قص شعر · تهذيب ذقن'), 'salons tile hint from real services');
  assert.ok(home.text.includes('معاينة · تنظيف وتلميع'), 'clinics tile hint from real services');
  assert.ok(home.text.includes('جهة واحدة'), 'one-entity Arabic count label per new section');
  assert.ok(!home.text.includes('جهتان'), 'no two-entity section in the ten-section taxonomy');
  assert.ok(home.text.includes('جهة واحدة'), 'one-entity count label');
  assert.ok(home.text.includes('cat-chev'), 'tile chevron affordance');
  assert.ok(home.text.includes('data-cat-pick'), 'selected tile marker');
  assert.ok(home.text.includes("querySelector('[data-cat-pick]')"), 'tile selection syncs with chip filter');
  assert.ok(home.text.includes("tile.setAttribute('aria-pressed'"), 'tile pressed state syncs');
  assert.ok(!home.text.includes('cat-dot'), 'old meaningless dot removed');
  assert.ok(!home.text.includes('cat-item'), 'old tall category rows removed');
  assert.ok(home.text.includes('data-filter="all" aria-pressed="true"'), 'default chip pressed');
  assert.ok(home.text.includes('data-filter="dental_clinic" aria-pressed="false"'), 'inactive chip not pressed');
  assert.ok(home.text.includes('scroll-margin-top:76px'), 'section headings clear the merged 60px sticky header');
  assert.ok(!home.text.includes('scroll-margin-top:170px'), 'old oversized scroll margin removed');
  assert.ok(home.text.includes('class="topbar" id="topbar"'), 'compact sticky top bar replaces the hero');
  assert.ok(home.text.includes('brand-logo'), 'small brand logo in the top bar');
  assert.ok(home.text.includes('/img/icon.svg?v=petrol2'), 'versioned petrol brand logo bypasses the stale cached orange icon');
  assert.ok(home.text.includes('brand-name'), 'brand name beside the logo');
  assert.ok(home.text.includes('topbar{position:sticky'), 'top bar sticks');
  assert.ok(topbarSeg.includes('id="q"') && topbarSeg.includes('class="brand-name"'), 'logo and search share one sticky row');
  assert.ok(!home.text.includes('class="sub"'), 'stacked subtitle removed from the merged header');
  assert.ok(!home.text.includes('scroll-snap-type:x proximity'), 'no scroll snap cuts the first chip');
  assert.ok(home.text.includes('padding-inline:12px'), 'chip rows pad both inline sides so the first chip is fully visible');
  assert.ok(home.text.includes('scroll-padding-inline:12px'), 'chip scroll padding matches inline padding');
  assert.ok(home.text.includes('mask-image:linear-gradient(to left'), 'soft fade hints more chips');
  assert.ok(!home.text.includes('<h1>حجز</h1>'), 'no giant centered hero heading');
  assert.ok(home.text.includes("querySelectorAll('[data-cat-go]')"), 'categories index wired to chip filter');
  assert.ok(home.text.includes('scrollToUnifiedList'), 'tile/chip selection scrolls to the unified list');
  assert.ok(!home.text.includes('function scrollToSection'), 'old grouped-section scroll helper removed');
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
  assert.ok(!page.text.includes('sec-pill') && !page.text.includes('fav-count') && !page.text.includes('cat-index') && !page.text.includes('id="topbar"') && !page.text.includes('cat-tile') && !page.text.includes('data-slider') && !page.text.includes('stats-strip') && !page.text.includes('result-bar') && !page.text.includes('unified-cards') && !page.text.includes('data-stat-cat') && !page.text.includes('slide-deco') && !page.text.includes('header-search'), 'entity page has no directory dock pieces');
  assert.ok(!admin.text.includes('sec-pill') && !admin.text.includes('clear-search') && !admin.text.includes('cat-index') && !admin.text.includes('id="topbar"') && !admin.text.includes('cat-tile') && !admin.text.includes('data-slider') && !admin.text.includes('stats-strip') && !admin.text.includes('result-bar') && !admin.text.includes('data-stat-cat') && !admin.text.includes('slide-deco') && !admin.text.includes('header-search'), 'admin panel has no directory dock pieces');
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
  assert.equal(salonBook.json.status, 'pending', 'platform bookings wait for owner confirmation');
  assert.ok(decodeURIComponent(salonBook.json.whatsappUrl.split('text=')[1]).includes('/e/salon-abood/b/' + salonToken), 'WhatsApp button text carries the manage link');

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
  assert.ok(!home.text.includes('data-cat-tile="other"'), 'empty category tile hidden when its only entity is suspended');
  assert.ok(!home.text.includes('data-filter="other"'), 'filter chip for the empty category is hidden');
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
  assert.ok(home.text.includes('عندك جهة وتحب تنضم لحجز؟'), 'directory join entry heading');
  assert.ok(home.text.includes('class="join-btn" href="/join"'), 'directory join entry links to /join');
  // Centered sections (directory layer only).
  assert.ok(home.text.includes('.cat-tile{position:relative;font:inherit;text-align:center;align-items:center;'), 'category tiles centered');
  assert.ok(home.text.includes('margin-inline:auto'), 'category icon centered');
  assert.ok(home.text.includes('.cat-name{width:100%;text-align:center;'), 'category name centered');
  assert.ok(home.text.includes('.cat-count{width:100%;text-align:center;'), 'category count centered');
  assert.ok(home.text.includes('.cat-hint{width:100%;text-align:center;'), 'category hint centered');
  assert.ok(home.text.includes('.cat-chev{position:absolute;left:50%;transform:translateX(-50%);'), 'category chevron centered below hint');
  assert.ok(home.text.includes('.cat-title{font-size:20px;margin:18px 0 10px;color:#1F333A;text-align:center}'), 'categories heading centered');
  assert.ok(home.text.includes('.sec-title{text-align:center}'), 'home section headings centered');
  // Formal petrol Hajz palette sampled from the owner swatch: calm gradient, darkened stops for white text.
  assert.ok(home.text.includes('--hajz-petrol:#0E515A'), 'petrol primary color defined');
  assert.ok(home.text.includes('--hajz-grad:linear-gradient(135deg,#1B7F89,#0E515A 55%,#07333A)'), 'petrol decorative gradient defined');
  const brandIconSvg = fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'icon.svg'), 'utf8');
  assert.ok(brandIconSvg.includes('#0E515A') && brandIconSvg.includes('#1B7F89') && brandIconSvg.includes('#07333A'), 'brand icon uses the petrol gradient');
  assert.ok(!brandIconSvg.includes('#FF8A3D') && !brandIconSvg.includes('#FFD23F'), 'old orange icon and yellow badge gone from brand icon');
  assert.ok(home.text.includes('--hajz-grad-text:linear-gradient(135deg,#062F35,#0E515A 45%,#136A74)'), 'petrol text gradient defined for readable white text');
  assert.ok(!home.text.includes('#6D28D9') && !home.text.includes('#57142F') && !home.text.includes('--hajz-purple') && !home.text.includes('--hajz-grad:linear-gradient(135deg,#6D28D9'), 'burgundy/purple palette gone from main app (office avatar colors are per-office data, not the main palette)');
  assert.ok(home.text.includes('hajz-footer') && home.text.includes('Creative Media') && home.text.includes('773201030'), 'Creative Media footer at the bottom of the app');
  assert.ok(home.text.includes('واتساب كريتيف ميديا') && !home.text.includes('hajz-footer-sub'), 'home footer is a slim one-line strip');
  assert.ok(home.text.includes('class="slide-deco"') && home.text.includes('.slide-deco{'), 'banner watermark decoration present');
  assert.ok(home.text.includes('min-height:39px'), 'slider subtitle reserves two-line height');
  assert.ok(!home.text.includes('white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%'), 'old single-line ellipsis subtitle removed');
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
  for (const t of ['men_salon', 'women_salon', 'dental_clinic', 'doctor_clinic', 'park_chalet', 'hotel', 'travel_tourism', 'transport', 'coach', 'other']) {
    assert.ok(form.text.includes(`value="${t}"`), 'join form type option ' + t);
  }
  assert.ok(!form.text.includes('value="barber"') && !form.text.includes('value="clinic"'), 'join form shows only new type codes');
  assert.ok(form.text.includes('تُستخدم فقط لمراجعة طلب الإضافة'), 'join privacy notice');
  assert.ok(form.text.includes('--hajz-grad-text:linear-gradient(135deg,#062F35,#0E515A 45%,#136A74)'), 'join page uses petrol text gradient');
  assert.ok(!form.text.includes('#7B1E3B') && !form.text.includes('#6D28D9'), 'join page has no burgundy/purple');
  assert.ok(form.text.includes('--hajz-petrol:#0E515A'), 'join page defines the petrol primary color');
  assert.ok(form.text.includes('.primary{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);'), 'join submit button uses two-tone gradient');

  const beforeInvalid = readRequests().length;
  const invalid = await postForm('/join', {
    businessName: 'محل مرفوض تجريبي', type: 'salon', city: 'صنعاء',
    requesterName: 'صاحب الطلب', whatsapp: '123', services: 'خدمات قص وصبغة',
  });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.text.includes('اكتب رقم واتساب صحيح للتواصل'), 'invalid WhatsApp rejected with Arabic error');
  assert.equal(readRequests().length, beforeInvalid, 'invalid request is not saved');
  const badType = await postForm('/join', {
    businessName: 'محل مرفوض النوع', type: 'unknown_type', city: 'صنعاء',
    requesterName: 'صاحب الطلب', whatsapp: '+967777000333', services: 'خدمات تجريبية',
  });
  assert.equal(badType.status, 400);
  assert.equal(readRequests().length, beforeInvalid, 'unknown type request is not saved');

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
  assert.equal(item.type, 'doctor_clinic', 'legacy clinic join type normalized to doctor clinic');
  assert.ok(fs.existsSync(path.join(dir, 'join-requests.json')), 'join-requests.json created in temp data dir');

  const home2 = await call('GET', '/');
  assert.ok(!home2.text.includes(evilName) && !home2.text.includes('967777000111'), 'request data never appears on public directory');
  const page = await call('GET', '/e/salon-abood');
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes(evilName) && !page.text.includes('967777000111'), 'request data never appears on entity page');
  assert.ok(!page.text.includes('hajz-grad') && !page.text.includes('name="businessName"') && !page.text.includes('عندك جهة وتحب تنضم'), 'entity page has no join or gradient pieces');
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
  assert.ok(centralJs.includes('<option value="hotel">') && centralJs.includes('<option value="dental_clinic">') && centralJs.includes('<option value="travel_tourism">') && centralJs.includes('<option value="transport">'), 'central create form shows new types');
  assert.ok(!centralJs.includes('<option value="barber">') && !centralJs.includes('<option value="clinic">'), 'central create form hides legacy type codes');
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

test('all-at-once additions: convert request, new counter, city/open filters, share+QR, installable directory', async () => {
  const postForm = async (fields) => {
    const res = await fetch(base + '/join', {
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
  clock.minutes = 10 * 60 + 30;
  try {
    const home = await call('GET', '/');
    assert.equal(home.status, 200);
    // City + open-now filters (directory layer only, real city values only).
    assert.ok(home.text.includes('data-city-filter="all"'), 'all-cities filter');
    assert.ok(home.text.includes('كل المدن'), 'all-cities label');
    assert.ok(home.text.includes('data-city-filter="صنعاء"'), 'city filter from real/demo addresses without the demo suffix');
    assert.ok(!home.text.includes('data-city-filter="صنعاء (عنوان تجريبي)"'), 'demo suffix stripped from city filter value');
    assert.ok(home.text.includes('data-city="صنعاء"'), 'card carries its city');
    assert.ok(home.text.includes('data-open-now'), 'open-now toggle present');
    assert.ok(home.text.includes('>مفتوح ذلحين</button>'), 'open-now label');
    assert.ok(home.text.includes('class="chips main-chips"'), 'city/open chips merged into the single chips row');
    const mainChipsSeg = home.text.slice(home.text.indexOf('class="chips main-chips"'), home.text.indexOf('id="cat-index"'));
    assert.ok(mainChipsSeg.includes('data-city-filter="صنعاء"') && mainChipsSeg.includes('data-open-now') && mainChipsSeg.includes('data-filter="dental_clinic"'), 'categories + city + open-now share ONE row');
    assert.ok(home.text.includes('.chips{display:flex;gap:8px;flex-wrap:nowrap;overflow-x:auto;padding:2px 12px 4px;padding-inline:12px'), 'single row scrolls horizontally with 12px inline padding so the first chip is never clipped');
    assert.ok(home.text.includes('data-open="true"'), 'salon is open at 10:30 Monday per its own hours');
    assert.ok(home.text.includes('card.dataset.city'), 'city filter wired in directory script');
    assert.ok(home.text.includes('card.dataset.open'), 'open-now filter wired in directory script');
    assert.ok(home.text.includes("chip.setAttribute('aria-pressed'"), 'filter chips keep pressed state');
    // Share + QR (directory layer only).
    assert.ok(home.text.includes('data-share-directory'), 'directory share button');
    assert.ok(home.text.includes('data-share-slug="salon-abood"'), 'per-entity share button on salon card');
    assert.ok(home.text.includes('id="share-sheet"'), 'share sheet present');
    assert.ok(home.text.includes('data-share-copy'), 'copy-link action in share sheet');
    assert.ok(home.text.includes('data-share-wa'), 'WhatsApp action in share sheet');
    assert.ok(home.text.includes('wa.me/?text='), 'WhatsApp share link built in script');
    assert.ok(home.text.includes('navigator.clipboard'), 'copy uses clipboard with fallback');
    assert.ok(home.text.includes('data-qr-for="salon-abood"'), 'QR bank entry for salon');
    assert.ok(home.text.includes('data-qr-for="__directory__"'), 'QR bank entry for whole directory');
    assert.ok(home.text.includes('<svg xmlns="http://www.w3.org/2000/svg"'), 'server-rendered QR SVG embedded');
    assert.ok(home.text.includes('share-qr-box'), 'share sheet QR box');
    assert.ok(home.text.includes('علّقه في المحل'), 'QR print/hang hint in Yemeni');
    // Installable single Hajz directory (PWA, no account).
    assert.ok(home.text.includes('id="install-hajz"'), 'install button in directory');
    assert.ok(home.text.includes('ثبّت حجز على جوالك'), 'install button label');
    assert.ok(home.text.includes('beforeinstallprompt'), 'install prompt handling');
    assert.ok(home.text.includes('id="install-bar"'), 'install banner message present');
    assert.ok(home.text.includes('حمّل التطبيق'), 'install banner CTA label');
    assert.ok(home.text.includes('deferredInstall.prompt()'), 'banner button triggers the native install prompt');
    assert.ok(home.text.includes("'appinstalled'"), 'appinstalled hides the banner');
    assert.ok(home.text.includes('إضافة إلى الشاشة الرئيسية'), 'iPhone fallback hint');
    assert.ok(home.text.includes("'/directory-sw.js'"), 'directory service worker registered from root page only');
    const dirScript = home.text.match(/<script>([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(() => new Function(dirScript), 'updated directory inline script parses');
    // Root manifest: scope/start at /, existing icons that really exist.
    const rootManifest = await call('GET', '/manifest.webmanifest');
    assert.equal(rootManifest.status, 200);
    assert.equal(rootManifest.json.name, 'حجز Hajz');
    assert.equal(rootManifest.json.start_url, '/');
    assert.equal(rootManifest.json.scope, '/');
    assert.equal(rootManifest.json.display, 'standalone');
    assert.ok(rootManifest.json.icons.some((i) => i.src === '/img/icon-192.png' && i.sizes === '192x192'), 'root manifest 192 icon');
    assert.ok(rootManifest.json.icons.some((i) => i.src === '/img/icon-512.png' && i.sizes === '512x512'), 'root manifest 512 icon');
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'img', 'icon-192.png')), '192 icon file exists');
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'img', 'icon-512.png')), '512 icon file exists');
    const entityManifest = await call('GET', '/e/salon-abood/manifest.webmanifest');
    assert.equal(entityManifest.json.start_url, '/e/salon-abood/', 'entity manifest unchanged');
    assert.equal(entityManifest.json.scope, '/e/salon-abood/', 'entity manifest scope is the office page only');
    assert.ok(entityManifest.json.icons.some((i) => i.src === '/img/icon-192.png' && i.sizes === '192x192'), 'entity manifest 192 icon for installability');
    assert.ok(entityManifest.json.icons.some((i) => i.src === '/img/icon-512.png' && i.sizes === '512x512'), 'entity manifest 512 icon for installability');
    const sw = await call('GET', '/directory-sw.js');
    assert.equal(sw.status, 200);
    assert.ok(sw.text.includes("addEventListener('fetch'"), 'directory SW has fetch handler');
    assert.ok(sw.text.includes("addEventListener('install'"), 'directory SW installs');
    assert.ok(!sw.text.includes('caches.open'), 'directory SW caches nothing (passthrough only)');
    const entitySw = await call('GET', '/e/salon-abood/entity-sw.js');
    assert.equal(entitySw.status, 200);
    assert.ok(entitySw.text.includes("addEventListener('fetch'"), 'entity SW has fetch handler');
    assert.ok(!entitySw.text.includes('caches.open'), 'entity SW caches nothing (passthrough only)');
    // Entity page carries its own install banner (download the app from the
    // browser); shop admin still carries none of the directory pieces.
    const page = await call('GET', '/e/salon-abood');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('id="install-bar"'), 'entity page install banner');
    assert.ok(page.text.includes('id="install-app"'), 'entity page install button');
    const bookJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'book.js'), 'utf8');
    assert.ok(bookJs.includes('beforeinstallprompt'), 'entity install prompt handling');
    assert.ok(bookJs.includes('deferredInstall.prompt()'), 'entity button triggers the native install prompt');
    assert.ok(bookJs.includes('/entity-sw.js'), 'entity page registers its own office service worker');
    assert.ok(!bookJs.includes("'/directory-sw.js'"), 'entity page does not register the directory service worker');
    assert.ok(bookJs.includes('hajz:install-dismissed-at:'), 'entity install dismissed key is per-office');
    assert.ok(bookJs.includes('hajz:app-installed:'), 'entity installed key is per-office');
    assert.ok(page.text.includes('صالون عبود —'), 'entity install bar names the office itself');
    for (const piece of ['data-share-slug', 'install-hajz', 'directory-sw', 'data-open-now', 'share-qr-box', 'data-city-filter']) {
      assert.ok(!page.text.includes(piece), 'entity page has no ' + piece);
    }
    const admin = await call('GET', '/e/salon-abood/admin');
    assert.equal(admin.status, 200);
    for (const piece of ['data-share-slug', 'install-hajz', 'directory-sw', 'data-open-now', 'share-qr-box', 'data-city-filter']) {
      assert.ok(!admin.text.includes(piece), 'shop admin has no ' + piece);
    }
    // Central panel ships convert + counter + per-entity copy-link (existing design).
    const centralJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'central.js'), 'utf8');
    assert.ok(centralJs.includes('حوّله لجهة'), 'convert button in central panel');
    assert.ok(centralJs.includes('data-join-convert'), 'convert wiring in central panel');
    assert.ok(centralJs.includes('طلبات جديدة:'), 'new-requests counter label');
    assert.ok(centralJs.includes('data-new-count'), 'new-requests counter badge');
    assert.ok(centralJs.includes('data-copy-link'), 'per-entity copy-link in central panel');
    assert.ok(centralJs.includes('convertingJoinId'), 'convert flow remembers the source request');
    assert.ok(centralJs.includes("status: 'converted'"), 'panel marks the request converted after creation');
    assert.ok(centralJs.includes('رابط الجهة مستخدم من قبل'), 'Arabic slug-taken message keeps owner input flow');
    assert.ok(centralJs.includes('f.tagline.value = String(view.services'), 'join services prefill the entity tagline');
    // Convert flow end-to-end (local temp data only, test password only).
    const listBefore = await call('GET', '/api/central/join-requests', undefined, { cookie: centralCookie });
    assert.equal(listBefore.status, 200);
    const newBefore = listBefore.json.newCount;
    assert.equal(typeof newBefore, 'number', 'central list reports newCount');
    assert.equal(newBefore, listBefore.json.requests.filter((r) => r.status === 'new').length, 'newCount matches new requests');
    const submitted = await postForm({
      businessName: 'محل تحويل تجريبي', type: 'salon', city: 'تعز، شارع جمال',
      requesterName: 'صاحب طلب التحويل', whatsapp: '+967777000222',
      services: 'قص وصبغة تجريبي', notes: 'طلب تحويل محلي للاختبار',
    });
    assert.equal(submitted.status, 200);
    const item = readRequests().find((r) => r.whatsapp === '+967777000222');
    assert.ok(item && item.status === 'new', 'conversion source request stored as new');
    const listNew = await call('GET', '/api/central/join-requests', undefined, { cookie: centralCookie });
    assert.equal(listNew.json.newCount, newBefore + 1, 'counter rises for the new request');
    const collision = await call('POST', '/api/central/entities', {
      name: 'محل تحويل تجريبي', type: 'salon', slug: 'salon-abood', address: 'تعز، شارع جمال',
      whatsapp: '+967777000222', tagline: 'قص وصبغة تجريبي', password: 'converted-secret-123', sample: true,
    }, { cookie: centralCookie });
    assert.equal(collision.status, 400);
    assert.equal(collision.json.error, 'slug_taken', 'slug collision blocked, nothing overwritten');
    const stillNew = await call('GET', '/api/central/join-requests', undefined, { cookie: centralCookie });
    assert.ok(stillNew.json.requests.some((r) => r.id === item.id && r.status === 'new'), 'request stays new after failed creation');
    const created = await call('POST', '/api/central/entities', {
      name: 'محل تحويل تجريبي', type: 'salon', slug: 'converted-tajribi', address: 'تعز، شارع جمال',
      whatsapp: '+967777000222', tagline: 'قص وصبغة تجريبي', password: 'converted-secret-123', sample: true,
    }, { cookie: centralCookie });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.slug, 'converted-tajribi');
    const converted = await call('PUT', '/api/central/join-requests/' + item.id, { status: 'converted', slug: 'converted-tajribi' }, { cookie: centralCookie });
    assert.equal(converted.status, 200, JSON.stringify(converted.json));
    assert.equal(converted.json.status, 'converted');
    assert.equal(converted.json.convertedSlug, 'converted-tajribi');
    const again = await call('PUT', '/api/central/join-requests/' + item.id, { status: 'converted', slug: 'converted-tajribi' }, { cookie: centralCookie });
    assert.equal(again.status, 200, 're-marking converted is idempotent');
    const revert = await call('PUT', '/api/central/join-requests/' + item.id, { status: 'reviewed' }, { cookie: centralCookie });
    assert.equal(revert.status, 400);
    assert.equal(revert.json.error, 'already_converted', 'converted request cannot revert or convert twice');
    const listAfter = await call('GET', '/api/central/join-requests', undefined, { cookie: centralCookie });
    assert.equal(listAfter.json.newCount, newBefore, 'counter drops after conversion');
    const convertedPage = await call('GET', '/e/converted-tajribi');
    assert.equal(convertedPage.status, 200);
    assert.ok(convertedPage.text.includes('محل تحويل تجريبي'), 'converted entity page shows the business name');
    assert.ok(convertedPage.text.includes('قص وصبغة تجريبي'), 'join services became the entity tagline');
    const convertedLogin = await call('POST', '/e/converted-tajribi/api/login', { password: 'converted-secret-123' });
    assert.equal(convertedLogin.status, 200, 'owner-set password from the form opens the converted entity panel');
    const removedEntity = await call('DELETE', '/api/central/entities/' + created.json.id, { confirm: 'converted-tajribi' }, { cookie: centralCookie });
    assert.equal(removedEntity.status, 200, JSON.stringify(removedEntity.json));
    const removedRequest = await call('DELETE', '/api/central/join-requests/' + item.id, {}, { cookie: centralCookie });
    assert.equal(removedRequest.status, 200);
    assert.ok(!readRequests().some((r) => r.id === item.id), 'test request cleaned out of temp storage');
  } finally {
    clock.minutes = 8 * 60;
  }
});

test('home IA + two sliders: unified list, result bar, stats, promo/ads units, central slides CRUD', async () => {
  const seg = (text, from, to) => { const a = text.indexOf(from); return text.slice(a, text.indexOf(to, a)); };
  clock.minutes = 8 * 60; // Monday 08:00 — every default-hours entity is closed
  const entsNow = await call('GET', '/api/central/entities', undefined, { cookie: centralCookie });
  const otherNow = entsNow.json.entities.find((e) => e.slug === 'other-tajribi');
  const reactivated = await call('PUT', `/api/central/entities/${otherNow.id}`, { status: 'active' }, { cookie: centralCookie });
  assert.equal(reactivated.status, 200, 'other-tajribi reactivated in temp data for the 10-entity asserts');
  const clinicStore = entityStore('clinic-tajribi');
  const savedHours = JSON.parse(JSON.stringify(clinicStore.settings.hours));
  const openHours = JSON.parse(JSON.stringify(clinicStore.settings.hours));
  openHours[1] = { open: true, from: '00:00', to: '23:59' }; // Monday only
  clinicStore.updateSettings({ hours: openHours });
  try {
    const home = await call('GET', '/');
    assert.equal(home.status, 200);
    // Unified list: each slug once; the only open entity (clinic) sorts first.
    for (const slug of ['salon-abood', 'salon-tajribi', 'clinic-tajribi', 'doctor-tajribi', 'park-tajribi', 'hotel-tajribi', 'travel-tajribi', 'transport-tajribi', 'training-tajribi', 'other-tajribi']) {
      assert.equal((home.text.match(new RegExp(`data-slug="${slug}"`, 'g')) || []).length, 1, `${slug} exactly once on home`);
    }
    const idxClinic = home.text.indexOf('data-slug="clinic-tajribi"');
    const idxSalon = home.text.indexOf('data-slug="salon-abood"');
    assert.ok(idxClinic > -1 && idxSalon > -1 && idxClinic < idxSalon, 'open-now entity sorts before closed ones');
    assert.ok(home.text.includes('data-open="true"'), 'clinic open at mocked Monday hours');
    assert.ok(home.text.includes('تبدأ من 80'), 'salon card shows starting-from price');
    assert.ok(home.text.includes('تبدأ من 300'), 'clinic card shows starting-from price');
    assert.ok(!home.text.includes('class="dir-section"'), 'no grouped section lists on home');
    // Stats: real active-only numbers at this mocked time.
    assert.ok(home.text.includes('data-stat-total-value>10<'), 'stats total = 10 active entities');
    for (const key of ['men_salon', 'women_salon', 'dental_clinic', 'doctor_clinic', 'park_chalet', 'hotel', 'travel_tourism', 'transport', 'training', 'other']) {
      assert.ok(home.text.includes(`data-stat-cat-value="${key}">1<`), `per-category stat: ${key} = 1`);
      assert.ok(home.text.includes(`data-stat-cat="${key}"`), `tappable stat for ${key}`);
      assert.ok(home.text.includes(`data-filter="${key}"`), `filter chip for ${key}`);
      assert.ok(home.text.includes(`data-cat-tile="${key}"`), `category tile for ${key}`);
    }
    assert.ok(home.text.includes('data-stat-open-value>1<'), 'stats open-now = 1 (clinic only, mocked)');
    assert.ok(home.text.includes('data-stat-total') && home.text.includes('data-stat-open'), 'total + open tappable stats present');
    assert.ok(home.text.includes("querySelectorAll('[data-stat-cat]')"), 'category stat tap applies the category filter');
    assert.ok(home.text.includes('function syncStats()'), 'stat active states sync with chips');
    assert.ok(!home.text.includes('تبغى'), 'directory shows zero تبغى');
    assert.ok(!home.text.includes('class="sub"'), 'merged header has no stacked subtitle');
    assert.ok(home.text.includes('عندك جهة وتحب تنضم لحجز؟'), 'join CTA heading uses تحب');
    const joinPageT = await call('GET', '/join');
    assert.equal(joinPageT.status, 200);
    assert.ok(!joinPageT.text.includes('تبغى'), 'join page shows zero تبغى');
    const rootManT = await call('GET', '/manifest.webmanifest');
    assert.ok(!rootManT.text.includes('تبغى') && rootManT.text.includes('تحب تحجز'), 'manifest description uses تحب');
    // Result bar contract (JS wiring).
    assert.ok(home.text.includes('id="result-bar"') && home.text.includes('data-show-all'), 'result bar + show-all present');
    assert.ok(home.text.includes('String(shown)'), 'result bar count updates from shown cards');
    // Sections view is navigation only.
    assert.ok(home.text.includes('data-home-only'), 'home-only blocks hidden in sections view');
    assert.ok(home.text.includes("setTab('home', { keepScroll: true })"), 'tile tap returns to home');
    // Two DISTINCT slider units.
    const promoSeg = seg(home.text, 'data-slider="promo"', 'data-slider="ads"');
    const adsSeg = seg(home.text, 'data-slider="ads" data-home-only', 'id="cat-index"');
    assert.ok((promoSeg.match(/data-slide[ >]/g) || []).length >= 3, 'promo unit seeds at least 3 own slides'); // eslint-disable-line
    assert.ok(promoSeg.includes('من حجز'), 'promo badge');
    assert.ok(promoSeg.includes('احجز موعدك من مكان واحد'), 'promo slide 1 title');
    assert.ok(promoSeg.includes('ثبّت حجز على جوالك'), 'promo slide 2 (install) title');
    assert.ok(promoSeg.includes('data-slide-install'), 'promo install CTA hook');
    assert.ok(promoSeg.includes('عندك جهة؟ انضم لحجز'), 'promo slide 3 (join) title');
    assert.ok(promoSeg.includes('href="/join"'), 'promo join slide links to /join');
    assert.ok(!promoSeg.includes('إعلان تجريبي'), 'no ad slide leaks into the promo unit');
    assert.ok(adsSeg.includes('إعلان تجريبي'), 'founding ad badge');
    assert.ok(adsSeg.includes('عيادة أسنان تجريبية'), 'founding ad title');
    assert.ok(adsSeg.includes('href="/e/clinic-tajribi"'), 'founding ad links to its entity page');
    assert.ok(!adsSeg.includes('احجز موعدك من مكان واحد'), 'no promo slide leaks into the ads unit');
    assert.ok(home.text.includes('data-slider-dots'), 'dots containers present');
    assert.ok(home.text.includes('pointerenter'), 'pause on hover hook');
    assert.ok(home.text.includes('touchstart'), 'pause on touch / swipe hook');
    assert.ok(home.text.includes('setInterval(() => go(idx + 1), 5000)'), 'auto-rotate every 5s');
    assert.ok(home.text.includes('reduceMotion || slides.length < 2'), 'reduced-motion / single slide disables auto-rotate');
    assert.ok(home.text.includes('.slider-unit[data-slider="ads"]{height:140px'), 'ads unit taller banner height');
    assert.ok(home.text.includes('class="slide-text"') && home.text.includes('min-height:39px'), 'slide subtitle reserves visible two-line space');
    assert.ok(home.text.includes('.slider-unit{position:relative;height:160px'), 'promo unit taller banner height');

    // --- Central slides API: auth + CRUD in this temp DATA_DIR only ---
    const unauth = await call('GET', '/api/central/slides');
    assert.equal(unauth.status, 401, 'slides list requires owner login');
    const list0 = await call('GET', '/api/central/slides', undefined, { cookie: centralCookie });
    assert.equal(list0.status, 200);
    const seeds = list0.json.slides;
    assert.ok(seeds.some((x) => x.kind === 'promo') && seeds.some((x) => x.kind === 'ad'), 'seed slides persisted');
    assert.ok(!JSON.stringify(seeds).includes('تبغى'), 'stored slide seeds show zero تبغى');
    const founding = seeds.find((x) => x.id === 'ad-clinic-founding');
    assert.ok(founding, 'founding ad seed exists');

    const badExt = await call('POST', '/api/central/slides', { kind: 'ad', title: 'إعلان خارجي', subtitle: 'x', cta: 'شوف', target: 'https://evil.example/x' }, { cookie: centralCookie });
    assert.equal(badExt.status, 400);
    assert.equal(badExt.json.error, 'invalid_target');
    const badJs = await call('POST', '/api/central/slides', { kind: 'promo', title: 'رابط خبيث', target: 'javascript:alert(1)' }, { cookie: centralCookie });
    assert.equal(badJs.status, 400);
    assert.equal(badJs.json.error, 'invalid_target');

    const created = await call('POST', '/api/central/slides', { kind: 'promo', title: '<script>alert(1)</script> عرض', subtitle: 'تجريبي محلي', cta: 'شوف', target: '/join' }, { cookie: centralCookie });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const createdId = created.json.id;
    const homeXss = await call('GET', '/');
    const promoSeg2 = seg(homeXss.text, 'data-slider="promo"', 'data-slider="ads"');
    assert.ok(promoSeg2.includes('&lt;script&gt;'), 'slide title escaped on public home');
    assert.ok(!promoSeg2.includes('<script>alert(1)</script>'), 'no raw script injection from slide title');

    const toggledOff = await call('PUT', `/api/central/slides/${createdId}`, { active: false }, { cookie: centralCookie });
    assert.equal(toggledOff.status, 200);
    assert.equal(toggledOff.json.active, false);
    const homeOff = await call('GET', '/');
    assert.ok(!seg(homeOff.text, 'data-slider="promo"', 'data-slider="ads"').includes('&lt;script&gt;'), 'deactivated promo slide hidden publicly');

    // Deactivate the founding ad -> house fallback («أعلن هنا») takes the ads unit.
    const off = await call('PUT', `/api/central/slides/${founding.id}`, { active: false }, { cookie: centralCookie });
    assert.equal(off.status, 200);
    const homeHouse = await call('GET', '/');
    const adsHouse = seg(homeHouse.text, 'data-slider="ads" data-home-only', 'id="cat-index"');
    assert.ok(adsHouse.includes('أعلن هنا'), 'house sales slide when no active ads');
    assert.ok(adsHouse.includes('تحب تعلن عندنا'), 'house slide uses تحب phrasing');
    assert.ok(!adsHouse.includes('تبغى'), 'house slide shows zero تبغى');
    assert.ok(adsHouse.includes('من حجز'), 'house slide badge is own, not ad');
    assert.ok(!adsHouse.includes('إعلان تجريبي'), 'founding ad hidden while deactivated');
    const on = await call('PUT', `/api/central/slides/${founding.id}`, { active: true }, { cookie: centralCookie });
    assert.equal(on.status, 200);
    assert.equal(on.json.active, true);

    const expired = await call('POST', '/api/central/slides', { kind: 'ad', title: 'إعلان منتهي تجريبي', target: 'clinic-tajribi', startDate: '2020-01-01', endDate: '2020-12-31' }, { cookie: centralCookie });
    assert.equal(expired.status, 201, JSON.stringify(expired.json));
    const homeExp = await call('GET', '/');
    assert.ok(!seg(homeExp.text, 'data-slider="ads" data-home-only', 'id="cat-index"').includes('إعلان منتهي تجريبي'), 'expired ad auto-hidden');
    const delExp = await call('DELETE', `/api/central/slides/${expired.json.id}`, {}, { cookie: centralCookie });
    assert.equal(delExp.status, 200);
    const delCreated = await call('DELETE', `/api/central/slides/${createdId}`, {}, { cookie: centralCookie });
    assert.equal(delCreated.status, 200);
    const listEnd = await call('GET', '/api/central/slides', undefined, { cookie: centralCookie });
    assert.ok(!listEnd.json.slides.some((x) => x.id === createdId), 'deleted slide removed from storage');

    // Central panel wiring (functional only, same design).
    const centralJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'central.js'), 'utf8');
    assert.ok(centralJs.includes('شرائح الإعلانات'), 'central panel has slides card');
    assert.ok(centralJs.includes('/api/central/slides'), 'central panel calls slides API');
    assert.ok(centralJs.includes('esc(v.title)'), 'central panel escapes slide title');
    assert.ok(fs.existsSync(path.join(dir, 'slides.json')), 'slides.json persisted under DATA_DIR');

    // Entity page + shop admin unchanged: no sliders/stats/result bar there.
    const page = await call('GET', '/e/salon-abood');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('صالون عبود') && page.text.includes('150 YER'), 'entity page intact');
    assert.ok(!page.text.includes('data-slider') && !page.text.includes('stats-strip') && !page.text.includes('أعلن هنا'), 'entity page has no home sliders');
    const admin = await call('GET', '/e/salon-abood/admin');
    assert.equal(admin.status, 200);
    assert.ok(!admin.text.includes('data-slider') && !admin.text.includes('شرائح الإعلانات'), 'shop admin has no slides pieces');
  } finally {
    clinicStore.updateSettings({ hours: savedHours });
    clock.minutes = 8 * 60;
  }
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
  for (const slug of ['doctor-tajribi', 'park-tajribi', 'hotel-tajribi', 'travel-tajribi', 'transport-tajribi']) {
    assert.equal(afterSlugs.filter((x) => x === slug).length, 1, `${slug} seeded exactly once after reboot`);
  }
  assert.equal(appU.locals.unified.bySlug('clinic-tajribi').type, 'dental_clinic', 'taxonomy migration is idempotent on reboot');
  assert.equal(appU.locals.unified.bySlug('salon-abood').type, 'men_salon', 'salon type stable on reboot');
  const store = entityStore('salon-abood');
  assert.deepEqual(store.sorted('services').map((s) => s.price), [150, 80]);
  const page = await call('GET', '/e/salon-abood');
  assert.ok(page.text.includes('قص شعر'));
});
