'use strict';

/**
 * Unified multi-entity mode (the default): one Hajz front door at /
 * lists every active business grouped into sections, and each business
 * keeps its own full booking page + admin panel under /e/<slug> using
 * the exact same app/templates as single mode. The central owner panel
 * at /admin only adds/activates/suspends businesses and sets their
 * dashboard passwords; it never replaces a business panel.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const auth = require('./auth');
const A = require('./availability');
const B = require('./bookings');
const { Store } = require('./store');
const { loadSample } = require('./sample');
const { validTimezone } = require('./schedule');
const { hueFor } = require('./theme');
const { LANGS } = require('./i18n');

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const RESERVED = new Set(['admin', 'e', 'api', 'b', 'hub', 'uploads', 'www', 'app', 'mail', 'static', 'cdn', 'ftp', 'ns1', 'ns2', 'central']);
const CITY_TYPES = ['barber', 'salon', 'clinic', 'coach', 'other'];
const TYPE_LABELS = { barber: 'حلاق', salon: 'صالون تجميل', clinic: 'عيادة', coach: 'مدرب / كوتش', other: 'خدمات أخرى' };
const SECTIONS = [
  { key: 'salons', title: 'الصالونات', types: ['barber', 'salon'] },
  { key: 'clinics', title: 'العيادات', types: ['clinic'] },
  { key: 'training', title: 'مراكز التدريب', types: ['coach'] },
  { key: 'other', title: 'خدمات أخرى', types: ['other'] },
];
const CENTRAL_COOKIE = 'hajz_central_session';
const CENTRAL_DAYS = 30;

const clean = (v, max = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const initials = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();
const sectionFor = (type) => SECTIONS.find((s) => s.types.includes(type)) || SECTIONS[SECTIONS.length - 1];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Could not read ${file}: ${err.message}`);
  }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function copyFileIfExists(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyDirIfExists(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirIfExists(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createUnifiedApp(o = {}) {
  const dataDir = o.dataDir;
  if (!dataDir) throw new Error('createUnifiedApp: dataDir is required');
  const factory = o.createApp || require('./app').createApp;
  const clock = o.clock || null;
  const publicDir = o.publicDir || path.join(__dirname, '..', 'public');
  const centralPassword = o.centralPassword !== undefined ? String(o.centralPassword || '') : String(process.env.CENTRAL_ADMIN_PASSWORD || '');
  const seedDemo = o.seedDemo !== false;
  const nowOf = (timezone) => (clock ? clock() : A.nowIn(timezone));

  const registryFile = path.join(dataDir, 'unified.json');
  const tenantsDir = path.join(dataDir, 'tenants');
  const trashDir = path.join(dataDir, 'trash');
  fs.mkdirSync(tenantsDir, { recursive: true });

  const db = readJson(registryFile) || { version: 1, secret: crypto.randomBytes(32).toString('hex'), entities: [] };
  if (!db.secret) db.secret = crypto.randomBytes(32).toString('hex');
  if (!Array.isArray(db.entities)) db.entities = [];
  const save = () => writeJsonAtomic(registryFile, db);
  const bySlug = (slug) => db.entities.find((e) => e.slug === slug) || null;
  const byId = (id) => db.entities.find((e) => e.id === id) || null;
  const sortedEntities = () => [...db.entities].sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const nextSort = () => db.entities.reduce((m, e) => Math.max(m, e.sort || 0), 0) + 1;

  // ---------- one-time migration from the single-business layout ----------
  // Legacy files at the data root stay untouched as a backup; the salon
  // data is copied into its own tenant folder exactly once.
  if (!db.entities.length) {
    const legacyDb = path.join(dataDir, 'db.json');
    if (fs.existsSync(legacyDb)) {
      const legacy = readJson(legacyDb) || {};
      const s = legacy.settings || {};
      const nameStr = String(s.name || '');
      const type = /عيادة|clinic|dental|أسنان/i.test(nameStr)
        ? 'clinic'
        : /تدريب|coach|training|مدرب/i.test(nameStr)
          ? 'coach'
          : /صالون تجميل|صالون نسائي|salon/i.test(nameStr)
            ? 'salon'
            : 'barber';
      const id = 'salon-abood';
      const tenantDir = path.join(tenantsDir, id);
      fs.mkdirSync(path.join(tenantDir, 'uploads'), { recursive: true });
      copyFileIfExists(legacyDb, path.join(tenantDir, 'db.json'));
      copyFileIfExists(path.join(dataDir, 'bookings.json'), path.join(tenantDir, 'bookings.json'));
      copyFileIfExists(path.join(dataDir, 'stats.json'), path.join(tenantDir, 'stats.json'));
      copyDirIfExists(path.join(dataDir, 'uploads'), path.join(tenantDir, 'uploads'));
      db.entities.push({ id, slug: 'salon-abood', type, status: 'active', demo: false, createdAt: new Date().toISOString(), sort: 1 });
      save();
    }
  }

  // ---------- tenant apps (the existing single-business app, per entity) ----------
  const apps = new Map();
  function appFor(entity) {
    let app = apps.get(entity.id);
    if (!app) {
      app = factory({
        dataDir: path.join(tenantsDir, entity.id),
        quiet: true,
        clock,
        basePath: `/e/${entity.slug}`,
      });
      apps.set(entity.id, app);
    }
    return app;
  }
  const storeFor = (entity) => appFor(entity).locals.store;

  // ---------- clearly fictional demo entities (one per section) ----------
  // Seeded in base data, never through a live login. Their dashboard
  // password is random and discarded, so nobody can sign in until the
  // owner sets a password from the central panel.
  if (seedDemo) {
    const demos = [
      { slug: 'salon-tajribi', name: 'صالون تجريبي للعناية', type: 'salon', extraStaff: null },
      { slug: 'clinic-tajribi', name: 'عيادة أسنان تجريبية', type: 'clinic', extraStaff: null },
      { slug: 'training-tajribi', name: 'مركز تدريب تجريبي', type: 'coach', extraStaff: { name: 'مدرب تجريبي', title: 'مدرب لياقة' } },
      { slug: 'other-tajribi', name: 'استوديو تصوير تجريبي', type: 'other', extraStaff: { name: 'مصور تجريبي', title: 'تصوير مناسبات' } },
    ];
    for (const def of demos) {
      if (bySlug(def.slug)) continue;
      const id = `demo-${def.slug}`;
      const dir = path.join(tenantsDir, id);
      fs.mkdirSync(dir, { recursive: true });
      const store = new Store(dir);
      store.updateSettings({
        name: def.name,
        address: 'صنعاء (عنوان تجريبي)',
        whatsapp: '',
        currency: 'YER',
        lang: 'ar',
        timezone: 'Asia/Aden',
        acceptingBookings: true,
      });
      store.db.auth = auth.hashPassword(crypto.randomBytes(24).toString('hex'));
      store.db.setupDone = true;
      delete store.db.setupCode;
      store.save();
      loadSample(store, def.type, 'ar');
      if (def.extraStaff) store.add('staff', { name: def.extraStaff.name, title: def.extraStaff.title, photo: '', active: true, hours: null });
      db.entities.push({ id, slug: def.slug, type: def.type, status: 'active', demo: true, createdAt: new Date().toISOString(), sort: nextSort() });
      save();
    }
  }
  save();

  // ---------- public views of an entity ----------
  function openStatusFor(settings) {
    const n = nowOf(settings.timezone);
    const day = (settings.hours || [])[A.dayOfWeek(n.date)];
    if (!day || !day.open) return { open: false, text: 'مغلق ذلحين' };
    const from = A.toMin(day.from);
    let to = A.toMin(day.to);
    if (to <= from) to = 1440;
    const open = n.minutes >= from && n.minutes < to;
    const range = `${B.timeLabel(from, 'ar')} – ${B.timeLabel(to % 1440, 'ar')}`;
    return { open, text: `${open ? 'مفتوح ذلحين' : 'مغلق ذلحين'} · ${range}` };
  }

  function publicView(entity) {
    let store = null;
    try { store = storeFor(entity); } catch { store = null; }
    const s = store ? store.settings : { name: entity.slug, services: [] };
    const services = store ? store.sorted('services').filter((x) => x.active !== false) : [];
    const status = openStatusFor(s);
    return {
      id: entity.id,
      slug: entity.slug,
      type: entity.type,
      status: entity.status,
      demo: !!entity.demo,
      name: s.name || entity.slug,
      address: s.address || '',
      whatsapp: s.whatsapp || '',
      tagline: s.tagline || '',
      typeLabel: TYPE_LABELS[entity.type] || TYPE_LABELS.other,
      section: sectionFor(entity.type),
      url: `/e/${entity.slug}`,
      servicesCount: services.length,
      services: services.slice(0, 2).map((x) => x.name),
      open: status.open,
      statusText: status.text,
    };
  }

  function renderDirectory() {
    const views = sortedEntities().filter((e) => e.status !== 'suspended').map(publicView);
    const bySection = SECTIONS.map((sec) => ({ sec, items: views.filter((v) => v.section.key === sec.key) })).filter((g) => g.items.length);
    const chips = [{ key: 'all', title: 'الكل' }, ...SECTIONS.map((s) => ({ key: s.key, title: s.title }))];
    const sectionsHtml = bySection.map(({ sec, items }) => `
    <section class="dir-section" data-section="${esc(sec.key)}">
      <h2>${esc(sec.title)}</h2>
      <div class="cards">
        ${items.map((v) => {
          const search = `${v.name} ${v.address} ${v.typeLabel} ${v.services.join(' ')} ${v.tagline}`.toLowerCase();
          const sub = v.services.length ? v.services.join(' · ') : v.tagline;
          return `<a class="card" href="${esc(v.url)}" data-category="${esc(v.section.key)}" data-search="${esc(search)}">
          <span class="avatar" style="--h:${hueFor(v.name)}">${esc(initials(v.name))}</span>
          <span class="card-main">
            <b>${esc(v.name)}</b>
            <small class="type">${esc(v.typeLabel)}</small>
            ${v.address ? `<small>${esc(v.address)}</small>` : ''}
            ${sub ? `<small>${esc(sub)}</small>` : ''}
            <small class="status ${v.open ? 'open' : 'closed'}">${esc(v.statusText)}</small>
          </span>
          <span class="chev">‹</span>
        </a>`;
        }).join('')}
      </div>
    </section>`).join('');
    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>حجز</title>
<meta name="description" content="حجز — اختر الجهة واحجز موعدك">
<meta name="theme-color" content="#C2451E">
<link rel="icon" href="/img/icon.svg">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap">
<style>
*{box-sizing:border-box}body{margin:0;font-family:'Cairo',system-ui,sans-serif;background:#faf6f2;color:#2b211c}
.wrap{max-width:860px;margin:0 auto;padding:20px 16px 48px}
header{text-align:center;padding:24px 0 8px}header img{width:64px;height:64px}
h1{margin:8px 0 4px;font-size:30px;color:#C2451E}.sub{margin:0;color:#7a6a61}
.search{margin:18px 0 10px}.search input{width:100%;font:inherit;padding:13px 16px;border:1.5px solid #e5d9cf;border-radius:999px;background:#fff}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 4px}
.chip{font:inherit;font-weight:700;border:1.5px solid #e5d9cf;background:#fff;color:#5c4b41;border-radius:999px;padding:7px 16px;cursor:pointer}
.chip.on{background:#C2451E;border-color:#C2451E;color:#fff}
.dir-section h2{font-size:21px;margin:26px 0 10px;color:#3a2a21}
.cards{display:grid;gap:10px}
@media(min-width:640px){.cards{grid-template-columns:1fr 1fr}}
.card{display:flex;gap:12px;align-items:center;background:#fff;border:1.5px solid #eee0d3;border-radius:18px;padding:14px 16px;text-decoration:none;color:inherit}
.card:active{transform:scale(.99)}
.avatar{flex:0 0 auto;width:52px;height:52px;border-radius:16px;display:grid;place-items:center;font-size:23px;font-weight:800;color:#fff;background:hsl(var(--h) 62% 52%)}
.card-main{display:flex;flex-direction:column;gap:1px;min-width:0}.card-main b{font-size:17px}
.card-main small{color:#8a7768;font-size:13px}.card-main .type{color:#C2451E;font-weight:700}
.card-main .status.open{color:#1d8a4e;font-weight:700}.card-main .status.closed{color:#b06a00;font-weight:700}
.chev{margin-inline-start:auto;font-size:26px;color:#c9b3a2}
.empty{text-align:center;color:#8a7768;padding:28px 0}
footer{text-align:center;color:#a08b7c;font-size:13px;margin-top:36px}footer a{color:#C2451E}
</style>
</head>
<body><div class="wrap">
<header>
  <img src="/img/icon.svg" alt="">
  <h1>حجز</h1>
  <p class="sub">اختر الجهة اللي تبغى تحجز عندها</p>
</header>
<div class="search"><input id="q" type="search" placeholder="ابحث عن جهة أو خدمة..." aria-label="بحث"></div>
<div class="chips">${chips.map((c, i) => `<button type="button" class="chip${i === 0 ? ' on' : ''}" data-filter="${esc(c.key)}">${esc(c.title)}</button>`).join('')}</div>
${sectionsHtml || '<p class="empty">ما في جهات مفعّلة ذلحين</p>'}
<p class="empty" id="no-results" hidden>ما ظهرت أي جهة مطابقة لبحثك</p>
<footer>نظام حجز مجاني ومفتوح المصدر بواسطة <a href="https://github.com/tareqaa555-beep/hajz" target="_blank" rel="noopener">Hajz</a></footer>
</div>
<script>
(() => {
  const q = document.getElementById('q');
  const chips = [...document.querySelectorAll('[data-filter]')];
  let cat = 'all';
  function apply() {
    const needle = q.value.trim().toLowerCase();
    let anyVisible = false;
    document.querySelectorAll('.dir-section').forEach((sec) => {
      let visible = 0;
      sec.querySelectorAll('.card').forEach((card) => {
        const okCat = cat === 'all' || card.dataset.category === cat;
        const okQ = !needle || card.dataset.search.includes(needle);
        const show = okCat && okQ;
        card.style.display = show ? '' : 'none';
        if (show) { visible++; anyVisible = true; }
      });
      sec.hidden = visible === 0;
    });
    document.getElementById('no-results').hidden = anyVisible;
  }
  q.addEventListener('input', apply);
  chips.forEach((chip) => chip.addEventListener('click', () => {
    chips.forEach((c) => c.classList.remove('on'));
    chip.classList.add('on');
    cat = chip.dataset.filter;
    apply();
  }));
  apply();
})();
</script>
</body>
</html>`;
  }

  function simplePage(title, bodyHtml) {
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/img/icon.svg"><style>body{margin:0;font-family:system-ui,sans-serif;background:#faf6f2;color:#3a2a21;display:grid;place-items:center;min-height:90vh;text-align:center;padding:20px}h1{font-size:22px}a{color:#C2451E;font-weight:700}</style></head><body><div>${bodyHtml}</div></body></html>`;
  }

  function findByToken(token) {
    for (const entity of sortedEntities()) {
      try {
        const b = storeFor(entity).byToken(token);
        if (b) return { entity, booking: b };
      } catch { /* skip unreadable tenant */ }
    }
    return null;
  }

  // ---------- server ----------
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use(express.static(publicDir, { maxAge: '1h', index: false }));

  app.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(renderDirectory());
  });

  app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').send(JSON.stringify({
    name: 'حجز Hajz',
    short_name: 'حجز',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#C2451E',
    icons: [
      { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/img/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
  })));

  // Legacy single-business links keep working: /b/<token> → /e/<slug>/b/<token>
  app.get('/b/:token.ics', (req, res) => {
    const found = findByToken(req.params.token);
    if (!found) return res.status(404).type('text').send('Not found');
    return res.redirect(`/e/${found.entity.slug}/b/${encodeURIComponent(req.params.token)}.ics`);
  });
  app.get('/b/:token', (req, res) => {
    const found = findByToken(req.params.token);
    if (!found) return res.status(404).type('text').send('Not found');
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    return res.redirect(`/e/${found.entity.slug}/b/${encodeURIComponent(req.params.token)}${qs}`);
  });

  app.get('/admin/poster', (req, res) => {
    const first = sortedEntities().find((e) => e.status !== 'suspended') || sortedEntities()[0];
    if (!first) return res.status(404).type('text').send('Not found');
    return res.redirect(`/e/${first.slug}/admin/poster`);
  });

  // Legacy /uploads/<file> URLs: serve from whichever tenant owns the file.
  app.get('/uploads/:name', (req, res) => {
    const base = path.basename(String(req.params.name || ''));
    if (!base || base !== String(req.params.name || '') || !/^[\w.-]+$/.test(base)) return res.status(404).type('text').send('Not found');
    for (const entity of sortedEntities()) {
      const file = path.join(tenantsDir, entity.id, 'uploads', base);
      if (fs.existsSync(file)) {
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
        return res.sendFile(file);
      }
    }
    return res.status(404).type('text').send('Not found');
  });

  // Each entity: the full existing Hajz app for that business only.
  app.use('/e/:slug', (req, res, next) => {
    const entity = bySlug(req.params.slug);
    if (!entity) {
      return res.status(404).type('html').send(simplePage('حجز', `<h1>ما لقينا هذه الجهة</h1><p>تأكد من الرابط، أو ارجع إلى <a href="/">دليل حجز</a></p>`));
    }
    if (entity.status === 'suspended') {
      res.status(503).set('Retry-After', '3600').type('html');
      return res.send(simplePage('غير متاح', `<div style="font-size:52px">🔒</div><h1>هذه الصفحة غير متاحة ذلحين</h1><p>ارجع إلى <a href="/">دليل حجز</a></p>`));
    }
    // Bare /e/<slug> (no trailing slash): the remainder is '/', but
    // serve-static inside the tenant app keys its directory redirect off
    // originalUrl and 301s to /e/<slug>/. Canonicalize originalUrl here so
    // the entity page serves directly, with or without the slash.
    if (!req.url || req.url.startsWith('?')) req.url = `/${req.url || ''}`;
    const origPath = String(req.originalUrl || '').split('?')[0];
    if ((req.url === '/' || req.url.startsWith('/?')) && origPath && !origPath.endsWith('/')) {
      req.originalUrl = `${origPath}/${String(req.originalUrl).slice(origPath.length)}`;
      delete req._parsedUrl;
    }
    return appFor(entity)(req, res, next);
  });

  // ---------- central owner panel ----------
  const centralKey = () => `${db.secret}:${centralPassword}`;
  const centralSign = (payload) => crypto.createHmac('sha256', centralKey()).update(payload).digest('base64url');
  function centralAuthed(req) {
    if (!centralPassword) return false;
    const token = parseCookies(req.headers.cookie)[CENTRAL_COOKIE];
    if (!token) return false;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return false;
    const expected = centralSign(payload);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
    try {
      const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
      return typeof exp === 'number' && exp > Date.now();
    } catch {
      return false;
    }
  }
  function centralCookie(req) {
    const exp = Date.now() + CENTRAL_DAYS * 864e5;
    const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url');
    const token = `${payload}.${centralSign(payload)}`;
    return [`${CENTRAL_COOKIE}=${token}`, 'Path=/api/central', 'HttpOnly', 'SameSite=Strict', `Max-Age=${CENTRAL_DAYS * 86400}`, req.secure ? 'Secure' : ''].filter(Boolean).join('; ');
  }
  const clearCentralCookie = () => `${CENTRAL_COOKIE}=; Path=/api/central; HttpOnly; SameSite=Strict; Max-Age=0`;
  const loginLimited = auth.rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
  const sameSecret = (a, b) => {
    const ha = crypto.createHash('sha256').update(String(a || '')).digest();
    const hb = crypto.createHash('sha256').update(String(b || '')).digest();
    return crypto.timingSafeEqual(ha, hb);
  };

  const central = express.Router();
  central.use(express.json({ limit: '100kb' }));
  central.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get('x-hajz') !== '1') return res.status(403).json({ error: 'forbidden' });
    return next();
  });

  central.get('/state', (req, res) => res.json({ configured: !!centralPassword, authed: centralAuthed(req) }));

  central.post('/login', (req, res) => {
    if (!centralPassword) return res.status(503).json({ error: 'central_not_configured' });
    if (loginLimited(req.ip)) return res.status(429).json({ error: 'rate_limited' });
    if (!sameSecret((req.body || {}).password, centralPassword)) return res.status(401).json({ error: 'wrong_password' });
    res.setHeader('Set-Cookie', centralCookie(req));
    return res.json({ ok: true });
  });

  central.post('/logout', (req, res) => {
    res.setHeader('Set-Cookie', clearCentralCookie());
    return res.json({ ok: true });
  });

  central.use((req, res, next) => {
    if (!centralPassword) return res.status(503).json({ error: 'central_not_configured' });
    if (!centralAuthed(req)) return res.status(401).json({ error: 'unauthorized' });
    return next();
  });

  const validSlug = (slug, current) => {
    if (!SLUG_RE.test(slug) || RESERVED.has(slug)) return 'invalid_slug';
    const other = bySlug(slug);
    if (other && other !== current) return 'slug_taken';
    return '';
  };

  central.get('/entities', (req, res) => res.json({ entities: sortedEntities().map((e) => publicView(e)) }));

  central.post('/entities', (req, res) => {
    const b = req.body || {};
    const name = clean(b.name, 80);
    if (!name) return res.status(400).json({ error: 'name_required' });
    const type = clean(b.type, 20) || 'other';
    if (!CITY_TYPES.includes(type)) return res.status(400).json({ error: 'invalid_type' });
    if (typeof b.password !== 'string' || b.password.length < 8) return res.status(400).json({ error: 'weak_password' });
    let slug = clean(b.slug, 40).toLowerCase();
    if (slug) {
      const err = validSlug(slug, null);
      if (err) return res.status(400).json({ error: err });
    } else {
      do { slug = `shop-${crypto.randomBytes(3).toString('hex')}`; } while (bySlug(slug));
    }
    let id = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x');
    while (byId(id) || fs.existsSync(path.join(tenantsDir, id))) id = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x');
    const dir = path.join(tenantsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const store = new Store(dir);
    const lang = LANGS.includes(b.lang) ? b.lang : 'ar';
    store.updateSettings({
      name,
      address: clean(b.address, 200),
      whatsapp: clean(b.whatsapp, 30).replace(/[^\d+]/g, ''),
      currency: clean(b.currency, 12) || 'YER',
      lang,
      timezone: validTimezone(b.timezone),
      acceptingBookings: true,
    });
    store.db.auth = auth.hashPassword(b.password);
    store.db.setupDone = true;
    delete store.db.setupCode;
    store.save();
    if (b.sample !== false) loadSample(store, type, lang === 'ar' ? 'ar' : 'en');
    const entity = { id, slug, type, status: 'active', demo: false, createdAt: new Date().toISOString(), sort: nextSort() };
    db.entities.push(entity);
    save();
    appFor(entity);
    return res.status(201).json(publicView(entity));
  });

  central.put('/entities/:id', (req, res) => {
    const entity = byId(req.params.id);
    if (!entity) return res.status(404).json({ error: 'not_found' });
    const b = req.body || {};
    let slugChanged = false;
    if (b.slug !== undefined) {
      const slug = clean(b.slug, 40).toLowerCase();
      const err = validSlug(slug, entity);
      if (err) return res.status(400).json({ error: err });
      if (slug !== entity.slug) slugChanged = true;
      entity.slug = slug;
    }
    if (b.type !== undefined) {
      const type = clean(b.type, 20);
      if (!CITY_TYPES.includes(type)) return res.status(400).json({ error: err_type() });
      entity.type = type;
    }
    if (b.status !== undefined) {
      if (!['active', 'suspended'].includes(b.status)) return res.status(400).json({ error: 'invalid_status' });
      entity.status = b.status;
    }
    save();
    if (slugChanged) {
      const cached = apps.get(entity.id);
      if (cached && cached.locals.store.flushStats) cached.locals.store.flushStats();
      apps.delete(entity.id);
    }
    const patch = {};
    if (b.name !== undefined) patch.name = clean(b.name, 80) || storeFor(entity).settings.name;
    if (b.address !== undefined) patch.address = clean(b.address, 200);
    if (b.whatsapp !== undefined) patch.whatsapp = clean(b.whatsapp, 30).replace(/[^\d+]/g, '');
    if (Object.keys(patch).length) storeFor(entity).updateSettings(patch);
    return res.json(publicView(entity));
  });

  function err_type() { return 'invalid_type'; }

  central.post('/entities/:id/password', (req, res) => {
    const entity = byId(req.params.id);
    if (!entity) return res.status(404).json({ error: 'not_found' });
    const password = (req.body || {}).password;
    if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ error: 'weak_password' });
    const store = storeFor(entity);
    store.db.auth = auth.hashPassword(password); // new salt signs every session out
    store.db.setupDone = true;
    delete store.db.setupCode;
    store.save();
    return res.json({ ok: true });
  });

  central.delete('/entities/:id', (req, res) => {
    const entity = byId(req.params.id);
    if (!entity) return res.status(404).json({ error: 'not_found' });
    if ((req.body || {}).confirm !== entity.slug) return res.status(400).json({ error: 'confirm_mismatch' });
    const cached = apps.get(entity.id);
    if (cached && cached.locals.store.flushStats) cached.locals.store.flushStats();
    apps.delete(entity.id);
    db.entities = db.entities.filter((x) => x !== entity);
    save();
    const dir = path.join(tenantsDir, entity.id);
    if (fs.existsSync(dir)) {
      fs.mkdirSync(trashDir, { recursive: true });
      fs.renameSync(dir, path.join(trashDir, `${entity.slug}-${entity.id}-${Date.now()}`));
    }
    return res.json({ ok: true });
  });

  app.use('/api/central', central);
  app.get('/admin', (req, res) => res.sendFile(path.join(publicDir, 'central.html')));

  app.use((req, res) => res.status(404).type('text').send('Not found'));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    console.error(err);
    return res.status(500).json({ error: 'server_error' });
  });

  app.locals.unified = { db, bySlug, byId, appFor };
  app.locals.flushAll = () => {
    for (const tenantApp of apps.values()) if (tenantApp.locals.store.flushStats) tenantApp.locals.store.flushStats();
  };
  return app;
}

module.exports = { createUnifiedApp, SECTIONS, TYPE_LABELS };
