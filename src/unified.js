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
const QRCode = require('qrcode');

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const RESERVED = new Set(['admin', 'e', 'api', 'b', 'hub', 'uploads', 'www', 'app', 'mail', 'static', 'cdn', 'ftp', 'ns1', 'ns2', 'central', 'join']);
const CITY_TYPES = ['men_salon', 'women_salon', 'dental_clinic', 'doctor_clinic', 'park_chalet', 'hotel', 'travel_tourism', 'transport', 'coach', 'other'];
const TYPE_LABELS = { men_salon: 'صالون تجميل رجالي', women_salon: 'صالون تجميل نسائي', dental_clinic: 'عيادة أسنان', doctor_clinic: 'عيادة أطباء', park_chalet: 'منتزه وشاليهات', hotel: 'فندق', travel_tourism: 'مكتب سفريات وسياحة', transport: 'خدمات نقل', coach: 'مدرب / كوتش', other: 'خدمات أخرى' };
const LEGACY_TYPE_ALIASES = { barber: 'men_salon', salon: 'women_salon', clinic: 'doctor_clinic' };
const normalizeEntityType = (raw) => { const t = String(raw || '').trim(); if (CITY_TYPES.includes(t)) return t; return LEGACY_TYPE_ALIASES[t] || null; };
const SECTIONS = [
  { key: 'men_salon', title: 'صالونات تجميل رجالي', types: ['men_salon'], hint: 'قص شعر · تهذيب ذقن', icon: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8.2 7.8 20 19M8.2 16.2 20 5"/>' },
  { key: 'women_salon', title: 'صالونات تجميل نسائي', types: ['women_salon'], hint: 'سشوار · صبغة شعر', icon: '<path d="M12 4l1.8 4.2L18 10l-4.2 1.8L12 16l-1.8-4.2L6 10l4.2-1.8z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/>' },
  { key: 'dental_clinic', title: 'عيادات أسنان', types: ['dental_clinic'], hint: 'معاينة · تنظيف وتلميع', icon: '<path d="M7 4C4.8 4 3.5 6 3.8 8.2c.2 1.6.8 2.3 1 3.8.3 2 .6 6 2.2 6 1.4 0 1.2-3.2 3-3.2s1.6 3.2 3 3.2c1.6 0 1.9-4 2.2-6 .2-1.5.8-2.2 1-3.8C16.5 6 15.2 4 13 4c-.9 0-1.4.4-3 .4S7.9 4 7 4z"/>' },
  { key: 'doctor_clinic', title: 'عيادات أطباء', types: ['doctor_clinic'], hint: 'معاينة عامة · متابعة', icon: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>' },
  { key: 'park_chalet', title: 'منتزهات وشاليهات', types: ['park_chalet'], hint: 'شاليه ليوم كامل · جلسة عائلية', icon: '<path d="M12 3 7 10h3l-4 6h12l-4-6h3z"/><path d="M12 16v5M8 21h8"/>' },
  { key: 'hotel', title: 'فنادق', types: ['hotel'], hint: 'غرفة مفردة · جناح عائلي', icon: '<rect x="5" y="3" width="10" height="18" rx="1.5"/><path d="M15 9h4v12M9 7h2M9 11h2M9 15h2"/>' },
  { key: 'travel_tourism', title: 'مكاتب سفريات وسياحة', types: ['travel_tourism'], hint: 'استشارة سفر · برنامج رحلة', icon: '<path d="M10.5 13.5 3 11l1.5-1 6.5.5L14 4c.8-.8 2-.8 2.5-.3.5.5.5 1.7-.3 2.5l-6.5 3 .5 6.5-1 1.5z"/><path d="M3 21c3-2 6-2 9 0s6 2 9 0"/>' },
  { key: 'transport', title: 'خدمات نقل', types: ['transport'], hint: 'نقل بين المحافظات · نقل بضائع', icon: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M3 12h18M7 21v-4M17 21v-4"/><circle cx="7.5" cy="14.5" r=".6"/><circle cx="16.5" cy="14.5" r=".6"/>' },
  { key: 'training', title: 'مراكز التدريب', types: ['coach'], hint: 'جلسة تعارف · تدريب شخصي', icon: '<path d="M7 7v10M17 7v10M4 10v4M20 10v4M7 12h10"/>' },
  { key: 'other', title: 'خدمات أخرى', types: ['other'], hint: 'استشارة · جلسة كاملة', icon: '<path d="M4 8h2.6l1.8-2.4h7.2L17.4 8H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.2"/>' },
];
const CENTRAL_COOKIE = 'hajz_central_session';
const CENTRAL_DAYS = 30;

const clean = (v, max = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const initials = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();
const sectionFor = (type) => SECTIONS.find((s) => s.types.includes(type)) || SECTIONS[SECTIONS.length - 1];
const countLabel = (n) => (n === 0 ? '0 جهة' : n === 1 ? 'جهة واحدة' : n === 2 ? 'جهتان' : n + ' جهات');
const cityLabelFor = (address) => {
  const a = clean(address, 120).replace(/\s*\(عنوان تجريبي\)\s*$/, '').trim();
  if (!a) return '';
  return a.split(/[،,]/)[0].trim();
};
async function qrSvgFor(url) {
  try { return await QRCode.toString(url, { type: 'svg', margin: 1, width: 180 }); }
  catch { return ''; }
}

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

  // ---------- join requests (public form -> central owner panel only) ----------
  const joinFile = path.join(dataDir, 'join-requests.json');
  function readJoinRequests() {
    const data = readJson(joinFile);
    if (!data) return [];
    const list = Array.isArray(data) ? data : data.requests;
    return Array.isArray(list) ? list : [];
  }
  function saveJoinRequests(list) {
    fs.mkdirSync(dataDir, { recursive: true });
    writeJsonAtomic(joinFile, { version: 1, requests: list });
  }
  function validateJoinRequest(input) {
    const b = input || {};
    const businessName = clean(b.businessName, 80);
    const requesterName = clean(b.requesterName, 80);
    const city = clean(b.city, 120);
    const type = normalizeEntityType(clean(b.type, 20));
    const services = clean(b.services, 300);
    const notes = clean(b.notes, 500);
    const whatsapp = clean(b.whatsapp, 40).replace(/[\s()-]/g, '');
    const bad = (error) => ({ error });
    if (businessName.length < 2) return bad('اكتب اسم الجهة لو سمحت');
    if (!CITY_TYPES.includes(type)) return bad('اختار نوع الجهة من القائمة');
    if (city.length < 2) return bad('اكتب المدينة أو العنوان لو سمحت');
    if (requesterName.length < 2) return bad('اكتب اسم صاحب الطلب لو سمحت');
    if (!/^\+?\d{8,15}$/.test(whatsapp)) return bad('اكتب رقم واتساب صحيح للتواصل');
    if (services.length < 3) return bad('اكتب نبذة مختصرة عن الخدمات');
    return { value: { businessName, type, city, requesterName, whatsapp, services, notes } };
  }

  // ---------- home slides: promo (للحجز نفسه) + ads (لمن يريد الإعلان) ----------
  const slidesFile = path.join(dataDir, 'slides.json');
  const HOUSE_AD_SLIDE = {
    id: 'house-ad', kind: 'ad', badge: 'من حجز', title: 'أعلن هنا',
    subtitle: 'تحب تعلن عندنا؟ مساحتك الإعلانية تصل لزبائن حجز', cta: 'ابدأ إعلانك',
    target: '/join', imageUrl: '', active: true, startDate: '', endDate: '', sort: 999,
    createdAt: '',
  };
  function seedSlides() {
    const now = new Date().toISOString();
    return [
      { id: 'promo-main', kind: 'promo', badge: 'من حجز', title: 'احجز موعدك من مكان واحد', subtitle: 'صالونات وعيادات ومراكز تدريب وخدمات أخرى', cta: 'تصفح الجهات', target: '/', imageUrl: '', active: true, startDate: '', endDate: '', sort: 1, createdAt: now },
      { id: 'promo-install', kind: 'promo', badge: 'من حجز', title: 'ثبّت حجز على جوالك', subtitle: 'تطبيق واحد بدون متجر — يوصلك لكل الجهات بسرعة', cta: 'ثبّت التطبيق', target: '#install', imageUrl: '', active: true, startDate: '', endDate: '', sort: 2, createdAt: now },
      { id: 'promo-join', kind: 'promo', badge: 'من حجز', title: 'عندك جهة؟ انضم لحجز', subtitle: 'خلي زبائنك يحجزون عندك من نفس المكان', cta: 'اطلب إضافة جهتك', target: '/join', imageUrl: '', active: true, startDate: '', endDate: '', sort: 3, createdAt: now },
      { id: 'ad-clinic-founding', kind: 'ad', badge: 'إعلان تجريبي', title: 'عيادة أسنان تجريبية', subtitle: 'معاينة وتنظيف وتلميع — احجز موعدك ذلحين', cta: 'احجز الآن', target: 'clinic-tajribi', imageUrl: '', active: true, startDate: '', endDate: '', sort: 1, createdAt: now },
    ];
  }
  function readSlides() {
    const data = readJson(slidesFile);
    if (!data) {
      const seeds = seedSlides();
      saveSlides(seeds);
      return seeds;
    }
    const list = Array.isArray(data) ? data : data.slides;
    return Array.isArray(list) ? list : [];
  }
  function saveSlides(list) {
    fs.mkdirSync(dataDir, { recursive: true });
    writeJsonAtomic(slidesFile, { version: 1, slides: list });
  }
  function slideToday() {
    try { return clock ? clock().date : A.nowIn('Asia/Aden').date; } catch { return new Date().toISOString().slice(0, 10); }
  }
  function visibleSlides(kind) {
    const today = slideToday();
    return readSlides()
      .filter((x) => x && x.kind === kind && x.active !== false)
      .filter((x) => (!x.startDate || x.startDate <= today) && (!x.endDate || x.endDate >= today))
      .sort((a, b) => ((a.sort || 0) - (b.sort || 0)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }
  function validateSlideTarget(raw) {
    const target = clean(raw, 200);
    if (!target) return { error: 'invalid_target' };
    if (target === '#install') return { value: target };
    if (target.startsWith('/')) {
      if (target.startsWith('//') || target.includes('\\') || target.includes(':') || /[\s<>"]/.test(target)) return { error: 'invalid_target' };
      if (!/^\/[A-Za-z0-9\-_\/]*(#[A-Za-z0-9\-_]*)?$/.test(target)) return { error: 'invalid_target' };
      return { value: target };
    }
    if (SLUG_RE.test(target) && !RESERVED.has(target)) return { value: target };
    return { error: 'invalid_target' };
  }
  function validateSlide(input, partialItem) {
    const b = input || {};
    const bad = (error) => ({ error });
    const out = {};
    const kind = b.kind !== undefined ? clean(b.kind, 20) : (partialItem ? partialItem.kind : '');
    if (b.kind !== undefined || !partialItem) {
      if (!['promo', 'ad'].includes(kind)) return bad('invalid_kind');
      out.kind = kind;
    }
    if (b.title !== undefined || !partialItem) {
      const title = clean(b.title, 120);
      if (title.length < 2) return bad('title_required');
      out.title = title;
    }
    if (b.subtitle !== undefined) out.subtitle = clean(b.subtitle, 200);
    if (b.cta !== undefined) out.cta = clean(b.cta, 60);
    if (b.badge !== undefined) out.badge = clean(b.badge, 40);
    if (!partialItem && !out.badge) out.badge = kind === 'ad' ? 'إعلان' : 'من حجز';
    if (b.target !== undefined || !partialItem) {
      const t = validateSlideTarget(b.target);
      if (t.error) return bad(t.error);
      out.target = t.value;
    }
    if (b.imageUrl !== undefined) {
      const imageUrl = clean(b.imageUrl, 500);
      if (imageUrl) {
        let ok = false;
        try { const u = new URL(imageUrl); ok = u.protocol === 'https:'; } catch { ok = false; }
        if (!ok) return bad('invalid_image');
      }
      out.imageUrl = imageUrl;
    }
    if (b.active !== undefined) out.active = !!b.active;
    const startDate = b.startDate !== undefined ? clean(b.startDate, 20) : (partialItem ? (partialItem.startDate || '') : '');
    const endDate = b.endDate !== undefined ? clean(b.endDate, 20) : (partialItem ? (partialItem.endDate || '') : '');
    for (const d of [startDate, endDate]) {
      if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d + 'T00:00:00Z')))) return bad('invalid_dates');
    }
    if (startDate && endDate && endDate < startDate) return bad('invalid_dates');
    if (b.startDate !== undefined) out.startDate = startDate;
    if (b.endDate !== undefined) out.endDate = endDate;
    if (b.sort !== undefined) out.sort = Number.isFinite(Number(b.sort)) ? Number(b.sort) : 0;
    return { value: out };
  }

  // ---------- one-time migration from the single-business layout ----------
  // Legacy files at the data root stay untouched as a backup; the salon
  // data is copied into its own tenant folder exactly once.
  if (!db.entities.length) {
    const legacyDb = path.join(dataDir, 'db.json');
    if (fs.existsSync(legacyDb)) {
      const legacy = readJson(legacyDb) || {};
      const s = legacy.settings || {};
      const nameStr = String(s.name || '');
      const type = /أسنان|dental/i.test(nameStr)
        ? 'dental_clinic'
        : /عيادة|clinic/i.test(nameStr)
          ? 'doctor_clinic'
          : /تدريب|coach|training|مدرب/i.test(nameStr)
            ? 'coach'
            : /صالون نسائي|salon نسائي/i.test(nameStr)
              ? 'women_salon'
              : 'men_salon';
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

  // ---------- section taxonomy migration (idempotent, registry-level) ----------
  const SLUG_TYPE_OVERRIDES = { 'salon-abood': 'men_salon', 'salon-tajribi': 'women_salon', 'clinic-tajribi': 'dental_clinic' };
  let taxonomyChanged = false;
  for (const entity of db.entities) {
    const next = SLUG_TYPE_OVERRIDES[entity.slug] || normalizeEntityType(entity.type);
    if (next && next !== entity.type) {
      entity.type = next;
      taxonomyChanged = true;
      try {
        const st = storeFor(entity);
        if (st && st.settings && Object.prototype.hasOwnProperty.call(st.settings, 'type') && st.settings.type !== next) st.updateSettings({ type: next });
      } catch { /* tenant settings untouched when no type mirror exists */ }
    }
  }
  if (taxonomyChanged) save();

  // ---------- clearly fictional demo entities (one per section) ----------
  // Seeded in base data, never through a live login. Their dashboard
  // password is random and discarded, so nobody can sign in until the
  // owner sets a password from the central panel.
  if (seedDemo) {
    const demos = [
      { slug: 'salon-tajribi', name: 'صالون تجريبي للعناية', type: 'women_salon', extraStaff: null },
      { slug: 'clinic-tajribi', name: 'عيادة أسنان تجريبية', type: 'dental_clinic', extraStaff: null },
      { slug: 'doctor-tajribi', name: 'عيادة أطباء تجريبية', type: 'doctor_clinic', extraStaff: null },
      { slug: 'park-tajribi', name: 'منتزه وشاليهات تجريبي', type: 'park_chalet', extraStaff: null },
      { slug: 'hotel-tajribi', name: 'فندق تجريبي', type: 'hotel', extraStaff: null },
      { slug: 'travel-tajribi', name: 'مكتب سفريات وسياحة تجريبي', type: 'travel_tourism', extraStaff: null },
      { slug: 'transport-tajribi', name: 'خدمات نقل تجريبية', type: 'transport', extraStaff: null },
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
      city: cityLabelFor(s.address || ''),
      whatsapp: s.whatsapp || '',
      tagline: s.tagline || '',
      typeLabel: TYPE_LABELS[entity.type] || TYPE_LABELS.other,
      section: sectionFor(entity.type),
      url: `/e/${entity.slug}`,
      servicesCount: services.length,
      services: services.slice(0, 2).map((x) => x.name),
      minPrice: (() => { const ps = services.map((x) => Number(x.price)).filter((n) => Number.isFinite(n) && n > 0); return ps.length ? Math.min(...ps) : null; })(),
      currency: s.currency || 'YER',
      open: status.open,
      statusText: status.text,
    };
  }

  async function renderDirectory(req) {
    const views = sortedEntities().filter((e) => e.status !== 'suspended').map(publicView);
    const absoluteUrl = (pth) => {
      try { return `${req.protocol}://${req.get('host')}${pth}`; } catch { return pth; }
    };
    const directoryQr = await qrSvgFor(absoluteUrl('/'));
    for (const v of views) v.qrSvg = await qrSvgFor(absoluteUrl(v.url));
    const cities = [...new Set(views.map((v) => v.city).filter(Boolean))];
    const bySection = SECTIONS.map((sec) => ({ sec, items: views.filter((v) => v.section.key === sec.key) })).filter((g) => g.items.length);
    const chips = [{ key: 'all', title: 'الكل' }, ...bySection.map((g) => ({ key: g.sec.key, title: g.sec.title }))];
    const viewsSorted = views.map((v, i) => ({ v, i }))
      .sort((x, y) => ((y.v.open ? 1 : 0) - (x.v.open ? 1 : 0)) || (x.i - y.i))
      .map((x) => x.v);
    const totalEntities = views.length;
    const categoryCount = bySection.length;
    const openCount = views.filter((v) => v.open).length;
    function cardHtml(v) {
      const search = `${v.name} ${v.address} ${v.typeLabel} ${v.services.join(' ')} ${v.tagline}`.toLowerCase();
      return `<article class="card" data-category="${esc(v.section.key)}" data-search="${esc(search)}" data-slug="${esc(v.slug)}" data-name="${esc(v.name)}" data-city="${esc(v.city || '')}" data-open="${v.open ? 'true' : 'false'}">
          <a class="card-link" href="${esc(v.url)}" aria-label="احجز عند ${esc(v.name)}">
          <span class="avatar" style="--h:${hueFor(v.name)}">${esc(initials(v.name))}</span>
          <span class="card-main">
            <b>${esc(v.name)}${v.demo ? `<span class="demo-badge">تجريبي</span>` : ''}</b>
            <small class="type">${esc(v.typeLabel)}</small>
            ${v.address ? `<small>${esc(v.address)}</small>` : ''}
            ${v.services.length ? `<span class="svc-chips">${v.services.map((x) => `<span class="svc-chip">${esc(x)}</span>`).join('')}</span>` : (v.tagline ? `<small>${esc(v.tagline)}</small>` : '')}
            <span class="status-badge ${v.open ? 'open' : 'closed'}"><i aria-hidden="true"></i>${esc(v.statusText)}</span>
            ${v.minPrice != null ? `<small class="from-price">تبدأ من ${esc(v.minPrice)} ${esc(v.currency || 'YER')}</small>` : ''}
            <small class="go">شوف الخدمات واحجز</small>
          </span>
          </a>
          <span class="side-actions">
            <button type="button" class="fav-btn" data-fav="${esc(v.slug)}" aria-pressed="false" aria-label="أضف إلى المفضلة">☆</button>
            <button type="button" class="share-btn" data-share-slug="${esc(v.slug)}" data-share-name="${esc(v.name)}" data-share-url="${esc(v.url)}" aria-label="شارك ${esc(v.name)}">↗</button>
            <span class="chev">‹</span>
          </span>
        </article>`;
    }
    const unifiedCardsHtml = viewsSorted.map(cardHtml).join('');
    function slideHref(target) {
      const t = String(target || '/');
      if (t.startsWith('/')) return t;
      return `/e/${t}`;
    }
    function slideHtml(slide) {
      const badge = slide.badge || (slide.kind === 'ad' ? 'إعلان' : 'من حجز');
      const ctaLabel = esc(slide.cta || 'اعرف أكثر');
      const cta = slide.target === '#install'
        ? `<button type="button" class="slide-cta" data-slide-install>${ctaLabel}</button>`
        : `<a class="slide-cta" href="${esc(slideHref(slide.target))}">${ctaLabel}</a>`;
      const img = slide.imageUrl && String(slide.imageUrl).startsWith('https://')
        ? `<img class="slide-img" src="${esc(slide.imageUrl)}" alt="" loading="lazy">` : '';
      return `<div class="slide" data-slide aria-hidden="true"><span class="slide-deco" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${slide.kind === 'ad' ? '<path d="m3 11 18-6v12L3 13z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>' : '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M9 16l2 2 4-4"/>'}</svg></span><span class="slide-text"><span class="slide-badge">${esc(badge)}</span><b class="slide-title">${esc(slide.title || '')}</b><small class="slide-sub">${esc(slide.subtitle || '')}</small></span>${cta}${img}</div>`;
    }
    function sliderUnitHtml(kind, label, slides) {
      if (!slides.length) return '';
      return `<div class="slider-unit" data-slider="${kind}" data-home-only aria-roledescription="carousel" aria-label="${esc(label)}"><div class="slider-track">${slides.map(slideHtml).join('')}</div><div class="slider-dots" data-slider-dots></div></div>`;
    }
    const promoSlides = visibleSlides('promo');
    const adSlidesVisible = visibleSlides('ad');
    const adSlidesRender = adSlidesVisible.length ? adSlidesVisible : [HOUSE_AD_SLIDE];
    const promoUnitHtml = sliderUnitHtml('promo', 'عروض حجز', promoSlides);
    const adsUnitHtml = sliderUnitHtml('ads', 'إعلانات حجز', adSlidesRender);
    const statsHtml = `<div class="stats-strip" data-home-only aria-label="أرقام حجز الحقيقية">
<button type="button" class="stat" data-stat-total aria-pressed="true" aria-label="كل الجهات، ${totalEntities} جهة"><b data-stat-total-value>${totalEntities}</b><span>جهة</span></button>
${bySection.map(({ sec, items }) => `<button type="button" class="stat stat-cat" data-stat-cat="${esc(sec.key)}" aria-pressed="false" aria-label="${esc(sec.title)}، ${esc(countLabel(items.length))}"><b data-stat-cat-value="${esc(sec.key)}">${items.length}</b><span>${esc(sec.title)}</span></button>`).join('')}
<button type="button" class="stat" data-stat-open aria-pressed="false" aria-label="مفتوح ذلحين، ${openCount} جهة"><b data-stat-open-value>${openCount}</b><span>مفتوح ذلحين</span></button>
</div>`;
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
*{box-sizing:border-box}:root{--hajz-teal:#0F766E;--hajz-grad:linear-gradient(135deg,#0F766E,#FF8A3D 55%,#C2451E);--hajz-grad-text:linear-gradient(135deg,#0B5E57,#B95418 55%,#C2451E)}body{margin:0;font-family:'Cairo',system-ui,sans-serif;background:#faf6f2;color:#2b211c}
.wrap{max-width:860px;margin:0 auto;padding:12px 16px calc(132px + env(safe-area-inset-bottom))}
.topbar{position:sticky;top:0;z-index:50;height:60px;display:flex;align-items:center;gap:8px;padding:0 10px;margin:0 -4px 8px;border-radius:18px;background:rgba(250,246,242,.96);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);box-shadow:0 6px 18px rgba(90,45,20,.07);transition:box-shadow .2s ease}.topbar.scrolled{box-shadow:0 10px 26px rgba(90,45,20,.14)}.brand{display:flex;align-items:center;gap:8px;flex:0 0 auto}.brand-logo{width:38px;height:38px;border-radius:12px;display:block}.brand-name{font-size:20px;font-weight:800;line-height:1.1;white-space:nowrap;background:var(--hajz-grad-text);-webkit-background-clip:text;background-clip:text;color:transparent}.header-search{position:relative;display:flex;align-items:center;flex:1 1 auto;min-width:0}.header-search .search-icon{inset-inline-start:12px;width:19px;height:19px}.header-search input{width:100%;font:inherit;font-size:16px;min-height:44px;padding:9px 12px;border:1.5px solid #e5d9cf;border-radius:999px;background:#fff;color:#2b211c;padding-inline-start:38px;padding-inline-end:100px;box-shadow:0 4px 14px rgba(90,45,20,.05)}@media (prefers-reduced-motion: reduce){.topbar{transition:none!important}}
.controls{margin:6px 0 0;padding:2px 0 4px;border-radius:16px;background:rgba(255,255,255,.72);border:1.5px solid #f0e2d3}
.search{position:relative;display:flex;align-items:center}.search-icon{position:absolute;inset-inline-start:16px;width:21px;height:21px;color:#8a7768;pointer-events:none}.search input{width:100%;font:inherit;font-size:16px;padding:14px 16px;border:1.5px solid #e5d9cf;border-radius:999px;background:#fff;min-height:54px;padding-inline-start:46px;padding-inline-end:48px;box-shadow:0 4px 14px rgba(90,45,20,.05)}.clear-search{position:absolute;inset-inline-end:48px;width:44px;height:44px;border-radius:999px;border:0;background:#fff1e5;color:#8a4a2b;font-size:16px;font-weight:800;cursor:pointer;display:grid;place-items:center}.clear-search[hidden]{display:none}
.chips{display:flex;gap:8px;flex-wrap:nowrap;overflow-x:auto;padding:2px 12px 4px;padding-inline:12px;scroll-padding-inline:12px;mask-image:linear-gradient(to left,#000 88%,transparent);-webkit-mask-image:linear-gradient(to left,#000 88%,transparent);scrollbar-width:none;-webkit-overflow-scrolling:touch}.chips::-webkit-scrollbar{display:none}
.chip{scroll-snap-align:start;font:inherit;font-size:13px;font-weight:700;border:1.5px solid #e5d9cf;background:#fff;color:#5c4b41;border-radius:999px;padding:4px 12px;cursor:pointer;min-height:36px;flex:0 0 auto;white-space:nowrap;transition:background .15s ease,color .15s ease,border-color .15s ease}
.chip.on{background:var(--hajz-grad-text);border-color:#C2451E;color:#fff}
.dir-section{scroll-margin-top:76px}.cat-index{margin:14px 0 4px;scroll-margin-top:76px}.cat-title{font-size:20px;margin:18px 0 10px;color:#3a2a21;text-align:center}.cat-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.cat-tile{position:relative;font:inherit;text-align:center;align-items:center;display:flex;flex-direction:column;background:#fff;border:1.5px solid #f0e2d3;border-radius:22px;padding:16px 14px 26px;min-height:134px;cursor:pointer;color:#3a2a21;box-shadow:0 6px 18px rgba(90,45,20,.06);transition:transform .15s ease,border-color .15s ease,background .15s ease,box-shadow .15s ease}.cat-tile:active{transform:scale(.98)}.cat-tile.on{border-color:#C2451E;background:#fff5ee;box-shadow:0 10px 24px rgba(194,69,30,.16)}.cat-ic{width:46px;height:46px;border-radius:14px;background:#fff1e5;color:#C2451E;display:grid;place-items:center;margin-inline:auto;margin-bottom:8px}.cat-ic svg{width:24px;height:24px}.cat-tile.on .cat-ic{background:var(--hajz-grad);color:#fff}.cat-name{width:100%;text-align:center;font-size:16.5px;font-weight:800;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.cat-count{width:100%;text-align:center;color:#C2451E;font-size:12.5px;font-weight:800;margin-top:1px}.cat-hint{width:100%;text-align:center;color:#8a7768;font-size:12.5px;line-height:1.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.cat-chev{position:absolute;left:50%;transform:translateX(-50%);bottom:9px;font-size:20px;line-height:1;color:#C2451E;font-weight:800}.cat-pick{position:absolute;top:10px;inset-inline-end:10px;background:var(--hajz-grad-text);color:#fff;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:800;line-height:1.4}.cat-pick[hidden]{display:none}@media(max-width:359px){.cat-list{grid-template-columns:1fr}}.dir-section h2{margin:30px 0 12px;font-size:20px;text-align:center}.sec-title{text-align:center}.sec-pill{display:inline-flex;align-items:center;justify-content:center;gap:9px;background:var(--hajz-grad-text);color:#fff;border-radius:999px;padding:8px 18px;padding-inline-end:10px;font-weight:800;box-shadow:0 8px 18px rgba(194,69,30,.25)}.sec-count{background:rgba(255,255,255,.24);border-radius:999px;min-width:26px;text-align:center;padding:1px 8px;font-size:14px}
.cards{display:grid;gap:10px}
@media(min-width:640px){.cards{grid-template-columns:1fr 1fr}}
.card{display:flex;gap:10px;align-items:stretch;background:#fff;border:1.5px solid #f0e2d3;border-radius:22px;padding:16px;color:inherit;box-shadow:0 6px 20px rgba(90,45,20,.06);transition:transform .15s ease,box-shadow .15s ease}
.card:active{transform:scale(.99)}
.card-link{display:flex;gap:12px;align-items:center;flex:1;min-width:0;text-decoration:none;color:inherit}
.avatar{flex:0 0 auto;width:58px;height:58px;border-radius:18px;display:grid;place-items:center;font-size:25px;font-weight:800;color:#fff;background:hsl(var(--h) 62% 52%);box-shadow:inset 0 -8px 16px rgba(0,0,0,.08)}
.card-main{display:flex;flex-direction:column;gap:1px;min-width:0}.card-main b{font-size:17px}
.card-main small{color:#8a7768;font-size:13px}.card-main .type{color:#C2451E;font-weight:700}.card-main .go{color:#C2451E;font-weight:800}
.status-badge{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;border-radius:999px;padding:3px 11px;font-size:12px;font-weight:800;margin-top:5px}.status-badge i{width:8px;height:8px;border-radius:50%;background:currentColor;display:inline-block}.status-badge.open{background:#e7f6ee;color:#146c43}.status-badge.closed{background:#fdf0e0;color:#8f5600}.svc-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}.svc-chip{background:#faf1e8;border:1px solid #ecdcc9;border-radius:999px;padding:2px 11px;font-size:12.5px;font-weight:700;color:#6b5546}.demo-badge{display:inline-block;background:#ffd23f;color:#2b211c;border-radius:999px;padding:1px 9px;font-size:11px;font-weight:800;margin-inline-start:6px;vertical-align:2px}
.side-actions{display:flex;flex-direction:column;align-items:center;gap:8px;margin-inline-start:auto}
.fav-btn{width:44px;height:44px;border-radius:999px;border:1.5px solid #e5d9cf;background:#fff;color:#b39a86;font-size:24px;line-height:1;cursor:pointer;display:grid;place-items:center}
.fav-btn.on{background:#fff1e5;border-color:#C2451E;color:#C2451E}
.chev{font-size:24px;color:#c9b3a2;line-height:1}
.share-btn{width:44px;height:44px;border-radius:999px;border:1.5px solid #e5d9cf;background:#fff;color:#C2451E;font-size:19px;line-height:1;cursor:pointer;display:grid;place-items:center}
.city-chips{padding-top:6px;flex-wrap:wrap;overflow-x:visible;overflow-y:visible;mask-image:none;-webkit-mask-image:none}
.open-chip{border-style:dashed}
.share-row{display:flex;gap:8px;flex-wrap:wrap;padding:10px 12px 2px}
.share-dir-btn,.install-btn{font:inherit;font-weight:800;border-radius:999px;min-height:44px;padding:9px 18px;cursor:pointer;border:1.5px solid #C2451E}
.share-dir-btn{background:var(--hajz-grad-text);color:#fff;border-color:#C2451E}
.install-btn{background:#fff;color:#C2451E}
.install-hint{margin:6px 6px 0;color:#7a6a61;font-size:13px;line-height:1.7}
.share-overlay{position:fixed;inset:0;z-index:90;background:rgba(43,33,28,.45);display:grid;place-items:end center;padding:12px}
.share-overlay[hidden]{display:none}
.share-sheet-card{background:#fff;border-radius:26px;max-width:420px;width:100%;padding:20px 18px calc(18px + env(safe-area-inset-bottom));text-align:center;box-shadow:0 24px 60px rgba(43,33,28,.35);max-height:92vh;overflow:auto}
.share-sheet-card h2{margin:0 0 4px;font-size:21px;color:#3a2a21}
.share-sub{margin:0 0 12px;color:#7a6a61;font-weight:700}
.share-qr-box{display:grid;place-items:center;margin:8px auto}
.share-qr-box svg{width:170px;height:170px;max-width:70vw}
.share-hint{color:#8a7768;font-size:13px;line-height:1.8;margin:4px 0 12px}
.share-link-label{display:grid;gap:6px;text-align:start;font-weight:700;font-size:14px;color:#3a2a21}
.share-link-label input{font:inherit;font-size:14px;padding:11px 12px;border:1.5px solid #e5d9cf;border-radius:12px;background:#faf6f2;width:100%}
.share-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;justify-content:center;align-items:center}
.share-wa{display:inline-flex;align-items:center;justify-content:center;font-weight:800;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:12px 20px;min-height:48px;text-decoration:none}
.share-status{color:#146c43;font-weight:700;min-height:24px;margin:8px 0 0}
.share-btn:focus-visible,.share-dir-btn:focus-visible,.install-btn:focus-visible{outline:3px solid #ffd23f;outline-offset:2px}
.panel h2{font-size:24px;margin:26px 0 8px;color:#3a2a21}
.note{color:#7a6a61;line-height:1.8}
.book-form{display:grid;gap:10px;margin:16px 0}
.book-form input{width:100%;font:inherit;padding:13px 16px;border:1.5px solid #e5d9cf;border-radius:14px;background:#fff}
.primary{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:12px 20px;cursor:pointer;min-height:48px}
.saved-list{display:grid;gap:10px}
.saved-item{display:flex;align-items:center;gap:10px;background:#fff;border:1.5px solid #eee0d3;border-radius:16px;padding:12px 14px}
.saved-item a{flex:1;min-width:0;color:#C2451E;font-weight:800;text-decoration:none;overflow-wrap:anywhere}
.remove-btn{font:inherit;font-weight:700;border:1.5px solid #e5d9cf;background:#fff;color:#8a3b12;border-radius:999px;padding:8px 14px;cursor:pointer}
.error{color:#b3261e;font-weight:700}
.empty{text-align:center;color:#8a7768;padding:34px 18px}.empty-icon{display:grid;place-items:center;color:#C2451E;margin-bottom:12px}.empty-icon svg{width:38px;height:38px}.empty-action{margin-top:14px;font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:10px 22px;min-height:44px;cursor:pointer}
.join-cta{margin:26px 0 4px;background:#fff;border:1.5px solid #f0e2d3;border-radius:22px;padding:22px 18px;text-align:center;box-shadow:0 6px 20px rgba(90,45,20,.06)}
.join-cta h2{margin:0 0 8px;font-size:20px;color:#3a2a21}
.join-cta p{margin:0 auto 16px;color:#7a6a61;line-height:1.8;max-width:520px}
.join-btn{display:inline-flex;align-items:center;justify-content:center;font-weight:800;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:12px 26px;min-height:48px;text-decoration:none;box-shadow:0 8px 18px rgba(194,69,30,.25)}
footer{text-align:center;color:#a08b7c;font-size:13px;margin-top:36px}footer a{color:#C2451E}
.bottom-nav{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:60;display:grid;grid-template-columns:repeat(4,1fr);gap:4px;max-width:560px;margin-inline:auto;background:rgba(255,255,255,.95);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1.5px solid #f0e2d3;border-radius:28px;box-shadow:0 16px 36px rgba(90,45,20,.18);padding:8px}
.bottom-nav button{font:inherit;font-size:12px;font-weight:800;color:#7a6a61;background:transparent;border:0;border-radius:20px;min-height:56px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;cursor:pointer;position:relative;white-space:nowrap;transition:background .15s ease,color .15s ease}
.bottom-nav button svg{width:23px;height:23px}
.bottom-nav button.on{color:#fff;background:var(--hajz-grad-text);box-shadow:0 8px 18px rgba(194,69,30,.35)}.fav-count{position:absolute;top:5px;inset-inline-end:8px;min-width:21px;height:21px;padding:0 6px;border-radius:999px;background:#ffd23f;color:#2b211c;font-size:11px;font-weight:800;display:grid;place-items:center}.fav-count[hidden]{display:none}
.bottom-nav button:focus-visible,.fav-btn:focus-visible,.chip:focus-visible,.cat-tile:focus-visible,.primary:focus-visible,.remove-btn:focus-visible,.clear-search:focus-visible,.join-btn:focus-visible,.empty-action:focus-visible,.search input:focus-visible{outline:3px solid #ffd23f;box-shadow:0 0 0 6px rgba(43,33,28,.85);outline-offset:2px}@media (prefers-reduced-motion: reduce){.card,.bottom-nav button,.chip,.fav-btn,.cat-tile{transition:none!important}.card:active,.cat-tile:active{transform:none!important}}
.search-share{position:absolute;inset-inline-end:0;width:44px;height:44px;border-radius:999px;border:1.5px solid #e5d9cf;background:#fff;color:#C2451E;font-size:18px;cursor:pointer;display:grid;place-items:center}
.stats-strip{display:flex;gap:6px;margin:6px 0 0;overflow-x:auto;padding:2px 2px 4px;scrollbar-width:none;-webkit-overflow-scrolling:touch}.stats-strip::-webkit-scrollbar{display:none}.stat{flex:0 0 auto;font:inherit;min-height:38px;border:1.5px solid #f0e2d3;background:#fff;border-radius:999px;color:#3a2a21;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:5px 12px;white-space:nowrap}.stat b{font-size:15px;line-height:1.1;color:#0F766E}.stat span{font-size:12.5px;font-weight:700;color:#8a7768}.stat.on{background:var(--hajz-grad-text);border-color:#0F766E;color:#fff}.stat.on b,.stat.on span{color:#fff}.stat:focus-visible{outline:3px solid #ffd23f;outline-offset:2px}
.slider-unit{position:relative;height:160px;border-radius:22px;overflow:hidden;margin:8px 0 0;background:var(--hajz-grad-text);color:#fff;box-shadow:0 10px 24px rgba(194,69,30,.18)}
.slider-unit[data-slider="ads"]{height:140px;background:linear-gradient(135deg,#B95418,#C2451E 55%,#0B5E57)}
.slider-track{position:absolute;inset:0}
.slide{position:absolute;inset:0;padding:14px 18px 22px;opacity:0;visibility:hidden;transition:opacity .35s ease,visibility .35s;pointer-events:none;display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:12px}.slide-text{display:flex;flex-direction:column;align-items:flex-start;gap:1px;min-width:0}
.slide.on{opacity:1;visibility:visible;pointer-events:auto}.slide::before{content:"";position:absolute;width:180px;height:180px;border-radius:50%;background:rgba(255,255,255,.13);top:-100px;inset-inline-end:-46px}.slide::after{content:"";position:absolute;width:120px;height:120px;border-radius:50%;background:rgba(15,118,110,.28);bottom:-70px;inset-inline-start:-36px}.slide-deco{position:absolute;inset-inline-end:-12px;bottom:-18px;width:124px;height:124px;opacity:.16;transform:rotate(-8deg);pointer-events:none;z-index:0}.slide-deco svg{width:100%;height:100%}.slide-text{position:relative;z-index:1}.slide-cta{position:relative;z-index:1}
.slide-badge{align-self:flex-start;flex:0 0 auto;background:rgba(255,255,255,.26);border:1px solid rgba(255,255,255,.35);color:#fff;border-radius:999px;padding:1px 10px;font-size:11px;font-weight:800;line-height:1.6;margin-bottom:4px}
.slide-title{font-size:20px;font-weight:800;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.slide-sub{font-size:13px;font-weight:600;opacity:.95;line-height:1.5;min-height:39px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:100%}
.slide-cta{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;font:inherit;font-weight:800;font-size:14px;color:#C2451E;background:#fff;border:0;border-radius:999px;padding:8px 18px;min-height:40px;text-decoration:none;cursor:pointer}
.slide-img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.28;pointer-events:none}
.slider-dots{position:absolute;bottom:8px;left:50%;transform:translateX(-50%);display:flex;gap:6px;z-index:3}
.slider-dot{width:9px;height:9px;border-radius:999px;border:0;background:rgba(255,255,255,.55);cursor:pointer;padding:0;min-width:9px;min-height:9px}
.slider-dot.on{background:#fff;width:22px}
.unified-list{scroll-margin-top:76px}
.list-title{margin:22px 0 10px;font-size:20px;text-align:center}
.result-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;background:#fff5ee;border:1.5px solid #f0d9c8;color:#8a4a2b;border-radius:999px;padding:6px 8px 6px 16px;margin:0 0 12px;font-weight:800;font-size:14px}
.result-bar[hidden]{display:none}
.result-show-all{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:8px 18px;min-height:40px;cursor:pointer;flex:0 0 auto}
.home-footer-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:20px 0 0}
.mini-action{font:inherit;font-weight:800;font-size:14px;border-radius:999px;min-height:44px;padding:8px 18px;cursor:pointer;border:1.5px solid #e5d9cf;background:#fff;color:#C2451E}
.mini-action[hidden]{display:none}
.from-price{color:#8a7768;font-weight:700}
[data-home-only][hidden]{display:none!important}
@media (prefers-reduced-motion: reduce){.slide{transition:none!important}}

</style>
</head>
<body><div class="wrap">
<header class="topbar" id="topbar">
  <span class="brand"><img class="brand-logo" src="/img/icon.svg" alt=""><span class="brand-name">حجز</span></span>
  <div class="search header-search"><svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg><input id="q" type="search" placeholder="دوّر على جهة…" aria-label="بحث"><button type="button" class="search-share" data-share-directory aria-label="شارك دليل حجز" title="شارك دليل حجز">↗</button><button type="button" id="clear-search" class="clear-search" aria-label="امسح البحث" hidden>✕</button></div>
</header>
<main id="view-home">
<div class="controls">
<div class="chips main-chips">
${chips.map((c, i) => `<button type="button" class="chip${i === 0 ? ' on' : ''}" data-filter="${esc(c.key)}" aria-pressed="${i === 0 ? 'true' : 'false'}">${esc(c.title)}</button>`).join('')}
<button type="button" class="chip on" data-city-filter="all" aria-pressed="true">كل المدن</button>
${cities.map((c) => `<button type="button" class="chip" data-city-filter="${esc(c)}" aria-pressed="false">${esc(c)}</button>`).join('')}
<button type="button" class="chip open-chip" data-open-now aria-pressed="false">مفتوح ذلحين</button>
</div>
</div>
${statsHtml}
${promoUnitHtml}
${adsUnitHtml}
<div class="cat-index" id="cat-index" hidden>
<h2 class="cat-title">الأقسام</h2>
<div class="cat-list">${bySection.map(({ sec, items }) => `<button type="button" class="cat-tile" data-cat-go="${esc(sec.key)}" data-cat-tile="${esc(sec.key)}" aria-pressed="false" aria-label="${esc(sec.title)}، ${esc(countLabel(items.length))}"><span class="cat-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${sec.icon}</svg></span><span class="cat-pick" data-cat-pick hidden>مختار</span><span class="cat-name">${esc(sec.title)}</span><span class="cat-count">${esc(countLabel(items.length))}</span><span class="cat-hint">${esc(sec.hint)}</span><span class="cat-chev" aria-hidden="true">‹</span></button>`).join('')}</div>
</div>
<section class="unified-list" id="all-entities" data-home-only>
<h2 class="list-title sec-title"><span class="sec-pill">كل الجهات<span class="sec-count" data-total-count>${totalEntities}</span></span></h2>
<div class="result-bar" id="result-bar" hidden><span>يُعرض <b data-shown-count>${totalEntities}</b> من <b data-total-count-2>${totalEntities}</b></span><button type="button" class="result-show-all" data-show-all>إظهار الكل</button></div>
<div class="cards" id="unified-cards">${unifiedCardsHtml || '<p class="empty">ما في جهات مفعّلة ذلحين</p>'}</div>
</section>
<section class="join-cta" data-home-only aria-labelledby="join-cta-title">
<h2 id="join-cta-title">عندك جهة وتحب تنضم لحجز؟</h2>
<p>اطلب الإضافة وخلي جهاتك تظهر في الدليل والزبائن يحجزون عندك من نفس المكان. الطلب للمراجعة والتواصل فقط، وبدون حساب.</p>
<a class="join-btn" href="/join">اطلب إضافة جهتك</a>
</section>
<div class="home-footer-actions" data-home-only>
<button type="button" class="mini-action" data-share-directory>↗ شارك دليل حجز</button>
<button type="button" class="mini-action" id="install-hajz">ثبّت حجز على جوالك</button>
<p class="install-hint" id="install-hint" hidden style="flex-basis:100%">في الآيفون: افتح قائمة المشاركة ثم «إضافة إلى الشاشة الرئيسية». في كروم أندرويد: قائمة ⋮ ثم «تثبيت التطبيق».</p>
</div>
<div class="empty" id="no-results" data-home-only hidden><span class="empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg></span>ما ظهرت أي جهة مطابقة لبحثك<br><button type="button" class="empty-action" data-empty-home>تصفح كل الجهات</button></div>
</main>
<section class="panel" id="view-favorites" hidden>
<h2>المفضلة</h2>
<p class="note">الجهات اللي تعلمها بنجمة تنحفظ على هذا الجوال فقط.</p>
<div class="cards" id="favorites-list"></div>
<div class="empty" id="favorites-empty"><span class="empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3.5l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.9l6-.9z"/></svg></span>لسا ما علمت أي جهة كمفضلة. اضغط النجمة على بطاقة أي جهة وبتظهر هنا.<br><button type="button" class="empty-action" data-empty-home>تصفح كل الجهات</button></div>
</section>
<section class="panel" id="view-bookings" hidden>
<h2>حجوزاتي</h2>
<p class="note">حجوزاتك المحفوظة هنا على هذا الجوال فقط، بدون حساب وبدون مزامنة. بعد ما تحجز، انسخ رابط إدارة حجزك والصقه هنا عشان تلقاه بسرعة. هذا الرابط خاص بك، لا تشاركه مع أحد.</p>
<form class="book-form" id="booking-form">
<input id="booking-url" type="text" inputmode="url" dir="ltr" placeholder="الصق رابط إدارة الحجز هنا" aria-label="رابط إدارة الحجز">
<button class="primary" type="submit">احفظ في جوالي</button>
<p class="error" id="booking-error" hidden>هذا مو رابط إدارة حجز صحيح. الصق الرابط اللي ظهر لك بعد الحجز.</p>
</form>
<div class="saved-list" id="bookings-list"></div>
<div class="empty" id="bookings-empty"><span class="empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg></span>ما في حجوزات محفوظة على هذا الجوال ذلحين.<br><button type="button" class="empty-action" data-empty-home>تصفح كل الجهات</button></div>
</section>
<div hidden id="share-qr-bank">
<div class="share-qr" data-qr-for="__directory__">${directoryQr}</div>
${views.map((v) => `<div class="share-qr" data-qr-for="${esc(v.slug)}">${v.qrSvg || ''}</div>`).join('')}
</div>
<div class="share-overlay" id="share-sheet" hidden>
<div class="share-sheet-card" role="dialog" aria-modal="true" aria-labelledby="share-title">
<h2 id="share-title">شارك حجز</h2>
<p class="share-sub" id="share-subtitle"></p>
<div class="share-qr-box" id="share-qr-box" aria-label="رمز QR"></div>
<p class="share-hint">اعرض الرمز أو اطبعه وعلّقه في المحل، الزبائن يمسحونه ويوصلون لصفحة الحجز على طول.</p>
<label class="share-link-label">الرابط<input id="share-link" dir="ltr" readonly></label>
<div class="share-actions">
<button type="button" class="primary" data-share-copy>نسخ الرابط</button>
<a class="share-wa" data-share-wa href="https://wa.me/" target="_blank" rel="noopener">واتساب</a>
<button type="button" class="remove-btn" data-share-close>إغلاق</button>
</div>
<p class="share-status" id="share-status" role="status"></p>
</div>
</div>
<footer>نظام حجز مجاني ومفتوح المصدر بواسطة <a href="https://github.com/tareqaa555-beep/hajz" target="_blank" rel="noopener">Hajz</a></footer>
</div>
<nav class="bottom-nav" aria-label="التنقل السفلي">
<button type="button" data-tab="home" class="on" aria-current="page"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v11h14V9"/><path d="M9 20v-6h6v6"/></svg><span>الرئيسية</span></button>
<button type="button" data-tab="categories"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>الأقسام</span></button>
<button type="button" data-tab="favorites"><svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 3.5l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.9l6-.9z"/></svg><span>المفضلة</span><span class="fav-count" id="fav-count" hidden>0</span></button>
<button type="button" data-tab="bookings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4"/><path d="M16 3v4"/></svg><span>حجوزاتي</span></button>
</nav>
<script>
(() => {
  const q = document.getElementById('q');
  const chips = [...document.querySelectorAll('[data-filter]')];
  const catTiles = [...document.querySelectorAll('[data-cat-go]')];
  const tabs = [...document.querySelectorAll('[data-tab]')];
  const homeView = document.getElementById('view-home');
  const favoritesView = document.getElementById('view-favorites');
  const bookingsView = document.getElementById('view-bookings');
  const favoritesList = document.getElementById('favorites-list');
  const favoritesEmpty = document.getElementById('favorites-empty');
  const bookingsList = document.getElementById('bookings-list');
  const bookingsEmpty = document.getElementById('bookings-empty');
  const bookingForm = document.getElementById('booking-form');
  const bookingUrl = document.getElementById('booking-url');
  const bookingError = document.getElementById('booking-error');
  const clearSearch = document.getElementById('clear-search');
  const catIndex = document.getElementById('cat-index');
  const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const favCount = document.getElementById('fav-count');
  const topbar = document.getElementById('topbar');
  const cityChips = [...document.querySelectorAll('[data-city-filter]')];
  const openChip = document.querySelector('[data-open-now]');
  const installBtn = document.getElementById('install-hajz');
  const installHint = document.getElementById('install-hint');
  const shareSheet = document.getElementById('share-sheet');
  const shareTitle = document.getElementById('share-title');
  const shareSubtitle = document.getElementById('share-subtitle');
  const shareQrBox = document.getElementById('share-qr-box');
  const shareLink = document.getElementById('share-link');
  const shareWa = document.querySelector('[data-share-wa]');
  const shareStatus = document.getElementById('share-status');
  const shareCopyBtn = document.querySelector('[data-share-copy]');
  let deferredInstall = null;
  function updateTopbar() {
    if (topbar) topbar.classList.toggle('scrolled', window.scrollY > 36);
  }
  window.addEventListener('scroll', updateTopbar, { passive: true });
  updateTopbar();
  const FAV_KEY = 'hajz:favorite-entities';
  const BOOK_KEY = 'hajz:my-bookings';
  let cat = 'all';
  let city = 'all';
  let openNow = false;
  let tab = 'home';

  function readList(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(value) ? value : [];
    } catch { return []; }
  }
  function writeList(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: keep this page working */ }
  }
  function favorites() { return readList(FAV_KEY).filter((x) => typeof x === 'string'); }
  function savedBookings() { return readList(BOOK_KEY).filter((x) => x && typeof x.url === 'string'); }

  function syncStats() {
    const totalEl = document.querySelector('[data-stat-total]');
    if (totalEl) { const on = cat === 'all'; totalEl.classList.toggle('on', on); totalEl.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    document.querySelectorAll('[data-stat-cat]').forEach((el) => { const on = el.dataset.statCat === cat; el.classList.toggle('on', on); el.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    const openEl = document.querySelector('[data-stat-open]');
    if (openEl) { openEl.classList.toggle('on', openNow); openEl.setAttribute('aria-pressed', openNow ? 'true' : 'false'); }
  }

  function apply() {
    const needle = q.value.trim().toLowerCase();
    let shown = 0;
    const cards = [...document.querySelectorAll('#unified-cards .card')];
    cards.forEach((card) => {
      const okCat = cat === 'all' || card.dataset.category === cat;
      const okCity = city === 'all' || card.dataset.city === city;
      const okOpen = !openNow || card.dataset.open === 'true';
      const okQ = !needle || (card.dataset.search || '').includes(needle);
      const show = okCat && okCity && okOpen && okQ;
      card.style.display = show ? '' : 'none';
      if (show) shown++;
    });
    const shownEl = document.querySelector('[data-shown-count]');
    if (shownEl) shownEl.textContent = String(shown);
    const resultBar = document.getElementById('result-bar');
    const filtersActive = cat !== 'all' || city !== 'all' || openNow || !!needle;
    if (resultBar) resultBar.hidden = !filtersActive || tab === 'categories';
    const noRes = document.getElementById('no-results');
    if (noRes) noRes.hidden = shown > 0;
    if (clearSearch) clearSearch.hidden = !needle;
    syncStats();
    updateCatIndex();
  }

  function updateCatIndex() {
    const isCats = tab === 'categories';
    if (catIndex) catIndex.hidden = !isCats;
    document.querySelectorAll('[data-home-only]').forEach((el) => { el.hidden = isCats; });
  }

  function scrollToUnifiedList() {
    const el = document.getElementById('all-entities');
    if (el) el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  }

  function setChip(next, options) {
    cat = next;
    chips.forEach((chip) => {
      const on = chip.dataset.filter === cat;
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    catTiles.forEach((tile) => {
      const on = tile.dataset.catGo === cat;
      tile.classList.toggle('on', on);
      tile.setAttribute('aria-pressed', on ? 'true' : 'false');
      const pick = tile.querySelector('[data-cat-pick]');
      if (pick) pick.hidden = !on;
    });
    apply();
    if (options && options.scroll && next !== 'all') scrollToUnifiedList();
  }

  function setCity(next) {
    city = next;
    cityChips.forEach((chip) => {
      const on = chip.dataset.cityFilter === city;
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    apply();
  }

  function setOpenNow(next) {
    openNow = !!next;
    if (openChip) {
      openChip.classList.toggle('on', openNow);
      openChip.setAttribute('aria-pressed', openNow ? 'true' : 'false');
    }
    apply();
  }

  function refreshFavoriteButtons() {
    const favs = new Set(favorites());
    if (favCount) { favCount.textContent = String(favs.size); favCount.hidden = favs.size === 0; }
    document.querySelectorAll('[data-fav]').forEach((btn) => {
      const on = favs.has(btn.dataset.fav);
      btn.classList.toggle('on', on);
      btn.textContent = on ? '★' : '☆';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      const card = btn.closest('.card');
      const name = card && card.dataset.name ? card.dataset.name : btn.dataset.fav;
      btn.setAttribute('aria-label', (on ? 'أزل ' : 'أضف ') + name + (on ? ' من المفضلة' : ' إلى المفضلة'));
    });
  }

  function renderFavorites() {
    const favs = favorites();
    favoritesList.innerHTML = '';
    favs.forEach((slug) => {
      const source = homeView.querySelector('.card[data-slug="' + slug + '"]');
      if (!source) return;
      favoritesList.appendChild(source.cloneNode(true));
    });
    favoritesEmpty.hidden = favoritesList.children.length > 0;
    refreshFavoriteButtons();
  }

  function bookingLabel(url) {
    try {
      const parsed = new URL(url);
      const parts = parsed.pathname.split('/').filter(Boolean);
      const slug = parts[0] === 'e' && parts[1] ? parts[1] : '';
      return slug ? 'حجز عند ' + slug : 'رابط إدارة الحجز';
    } catch { return 'رابط إدارة الحجز'; }
  }

  function renderBookings() {
    const items = savedBookings();
    bookingsList.innerHTML = '';
    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'saved-item';
      const link = document.createElement('a');
      link.href = item.url;
      link.textContent = item.label || bookingLabel(item.url);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-btn';
      remove.textContent = 'حذف';
      remove.addEventListener('click', () => {
        writeList(BOOK_KEY, savedBookings().filter((x) => x.url !== item.url));
        renderBookings();
      });
      row.appendChild(link);
      row.appendChild(remove);
      bookingsList.appendChild(row);
    });
    bookingsEmpty.hidden = items.length > 0;
  }

  function setTab(next, options) {
    tab = next;
    const opts = options || {};
    tabs.forEach((btn) => {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('on', on);
      if (on) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });
    const isFavorites = tab === 'favorites';
    const isBookings = tab === 'bookings';
    favoritesView.hidden = !isFavorites;
    bookingsView.hidden = !isBookings;
    homeView.hidden = isFavorites || isBookings;
    updateCatIndex();
    if (isFavorites) renderFavorites();
    if (isBookings) renderBookings();
    if (!opts.keepScroll) {
      if (tab === 'categories') {
        const target = catIndex || document.getElementById('topbar');
        if (target) target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      } else {
        window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    }
  }

  function resetHome(nextTab) {
    q.value = '';
    setChip('all');
    setCity('all');
    setOpenNow(false);
    setTab(nextTab || 'home');
  }

  q.addEventListener('input', () => { if (tab === 'categories') setTab('home', { keepScroll: true }); apply(); });
  if (clearSearch) clearSearch.addEventListener('click', () => { q.value = ''; apply(); q.focus(); });
  document.querySelectorAll('[data-empty-home]').forEach((btn) => btn.addEventListener('click', () => resetHome('home')));
  chips.forEach((chip) => chip.addEventListener('click', () => setChip(chip.dataset.filter, { scroll: true })));
  document.querySelectorAll('[data-show-all]').forEach((btn) => btn.addEventListener('click', () => {
    q.value = '';
    setChip('all');
    setCity('all');
    setOpenNow(false);
  }));
  const statTotal = document.querySelector('[data-stat-total]');
  if (statTotal) statTotal.addEventListener('click', () => {
    q.value = '';
    setChip('all');
    setCity('all');
    setOpenNow(false);
  });
  document.querySelectorAll('[data-stat-cat]').forEach((el) => el.addEventListener('click', () => { if (tab === 'categories') setTab('home', { keepScroll: true }); setChip(el.dataset.statCat, { scroll: true }); }));
  const statOpen = document.querySelector('[data-stat-open]');
  if (statOpen) statOpen.addEventListener('click', () => setOpenNow(!openNow));
  document.querySelectorAll('[data-cat-go]').forEach((btn) => btn.addEventListener('click', () => { setTab('home', { keepScroll: true }); setChip(btn.dataset.catGo, { scroll: true }); }));
  cityChips.forEach((chip) => chip.addEventListener('click', () => { if (tab === 'categories') setTab('home', { keepScroll: true }); setCity(chip.dataset.cityFilter); }));
  if (openChip) openChip.addEventListener('click', () => { if (tab === 'categories') setTab('home', { keepScroll: true }); setOpenNow(!openNow); });

  tabs.forEach((btn) => btn.addEventListener('click', () => {
    const next = btn.dataset.tab;
    if (next === 'home') resetHome('home');
    else if (next === 'categories') resetHome('categories');
    else setTab(next);
  }));

  document.addEventListener('click', (event) => {
    const btn = event.target.closest ? event.target.closest('[data-fav]') : null;
    if (!btn) return;
    event.preventDefault();
    const slug = btn.dataset.fav;
    const favs = favorites();
    const next = favs.includes(slug) ? favs.filter((x) => x !== slug) : [...favs, slug];
    writeList(FAV_KEY, next);
    refreshFavoriteButtons();
    if (tab === 'favorites') renderFavorites();
  });

  bookingForm.addEventListener('submit', (event) => {
    event.preventDefault();
    bookingError.hidden = true;
    const raw = bookingUrl.value.trim();
    let parsed = null;
    try { parsed = new URL(raw, window.location.origin); } catch { parsed = null; }
    const parts = parsed ? parsed.pathname.split('/').filter(Boolean) : [];
    const okPath = !!parsed && parsed.origin === window.location.origin && ((parts.length === 4 && parts[0] === 'e' && /^[a-z0-9][a-z0-9-]*$/.test(parts[1]) && parts[2] === 'b' && /^[A-Za-z0-9_-]+$/.test(parts[3])) || (parts.length === 2 && parts[0] === 'b' && /^[A-Za-z0-9_-]+$/.test(parts[1])));
    if (!okPath) {
      bookingError.hidden = false;
      return;
    }
    const url = parsed.href;
    const items = savedBookings().filter((x) => x.url !== url);
    items.unshift({ url, label: bookingLabel(url), addedAt: new Date().toISOString() });
    writeList(BOOK_KEY, items);
    bookingUrl.value = '';
    renderBookings();
  });

  function shareTextFor(name, url) {
    return name ? ('احجز عند ' + name + ' عبر حجز: ' + url) : ('شوف دليل حجز واحجز عند الجهة اللي تناسبك: ' + url);
  }
  function openShare(name, path, qrKey) {
    if (!shareSheet) return;
    const url = window.location.origin + path;
    if (shareTitle) shareTitle.textContent = name ? ('شارك ' + name) : 'شارك دليل حجز';
    if (shareSubtitle) shareSubtitle.textContent = name || 'حجز — كل الجهات في مكان واحد';
    if (shareLink) shareLink.value = url;
    if (shareWa) shareWa.href = 'https://wa.me/?text=' + encodeURIComponent(shareTextFor(name, url));
    if (shareQrBox) {
      const src = document.querySelector('[data-qr-for="' + qrKey + '"]');
      shareQrBox.innerHTML = src ? src.innerHTML : '';
    }
    if (shareStatus) shareStatus.textContent = '';
    shareSheet.hidden = false;
    const closeBtn = shareSheet.querySelector('[data-share-close]');
    if (closeBtn) closeBtn.focus();
  }
  function closeShare() { if (shareSheet) shareSheet.hidden = true; }
  async function copyShareLink() {
    const url = shareLink ? shareLink.value : '';
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(url); ok = true; }
    } catch { ok = false; }
    if (!ok) {
      try {
        if (shareLink) { shareLink.focus(); shareLink.select(); document.execCommand('copy'); ok = true; }
      } catch { ok = false; }
    }
    if (shareStatus) shareStatus.textContent = ok ? 'نُسخ الرابط — الصقه وشاركه وين تبي.' : 'انسخ الرابط من الخانة فوق وشاركه.';
  }
  document.addEventListener('click', (event) => {
    const dirBtn = event.target.closest ? event.target.closest('[data-share-directory]') : null;
    if (dirBtn) { event.preventDefault(); openShare('', '/', '__directory__'); return; }
    const btn = event.target.closest ? event.target.closest('[data-share-slug]') : null;
    if (btn) { event.preventDefault(); openShare(btn.dataset.shareName || '', btn.dataset.shareUrl || '/', btn.dataset.shareSlug || '__directory__'); }
  });
  if (shareCopyBtn) shareCopyBtn.addEventListener('click', copyShareLink);
  const shareCloseBtn = document.querySelector('[data-share-close]');
  if (shareCloseBtn) shareCloseBtn.addEventListener('click', closeShare);
  if (shareSheet) shareSheet.addEventListener('click', (event) => { if (event.target === shareSheet) closeShare(); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeShare(); });
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
    if (installBtn) installBtn.hidden = false;
    if (installHint) installHint.hidden = true;
  });
  if (installBtn) installBtn.addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch { /* ignore */ }
      deferredInstall = null;
      return;
    }
    if (installHint) installHint.hidden = false;
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/directory-sw.js', { scope: '/' }).catch(() => {});
  }

  function initSlider(unit) {
    const slides = [...unit.querySelectorAll('[data-slide]')];
    if (!slides.length) return;
    const dotsBox = unit.querySelector('[data-slider-dots]');
    let idx = 0;
    let timer = null;
    let touchX = null;
    const dots = slides.map((slide, i) => {
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'slider-dot';
      d.setAttribute('aria-label', 'شريحة ' + (i + 1));
      d.addEventListener('click', () => { go(i); restart(); });
      if (dotsBox) dotsBox.appendChild(d);
      return d;
    });
    function go(i) {
      idx = (i + slides.length) % slides.length;
      slides.forEach((slide, j) => {
        slide.classList.toggle('on', j === idx);
        slide.setAttribute('aria-hidden', j === idx ? 'false' : 'true');
      });
      dots.forEach((d, j) => d.classList.toggle('on', j === idx));
    }
    function stop() { if (timer) { clearInterval(timer); timer = null; } }
    function restart() {
      stop();
      if (reduceMotion || slides.length < 2) return;
      timer = setInterval(() => go(idx + 1), 5000);
    }
    unit.addEventListener('pointerenter', stop);
    unit.addEventListener('pointerleave', restart);
    unit.addEventListener('focusin', stop);
    unit.addEventListener('focusout', restart);
    unit.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; stop(); }, { passive: true });
    unit.addEventListener('touchend', (e) => {
      if (touchX == null) return;
      const dx = e.changedTouches[0].clientX - touchX;
      if (Math.abs(dx) > 30) go(idx + (dx < 0 ? 1 : -1));
      touchX = null;
      restart();
    }, { passive: true });
    go(0);
    restart();
  }
  document.querySelectorAll('[data-slider]').forEach(initSlider);
  document.addEventListener('click', (event) => {
    const btn = event.target.closest ? event.target.closest('[data-slide-install]') : null;
    if (!btn) return;
    event.preventDefault();
    if (installBtn) {
      installBtn.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      installBtn.click();
    }
    if (installHint) installHint.hidden = false;
  });

  refreshFavoriteButtons();
  renderFavorites();
  renderBookings();
  apply();
})();
</script>
</body>
</html>`;
  }

  function renderJoinPage(opts = {}) {
    const v = opts.values || {};
    const selected = normalizeEntityType(v.type) || 'men_salon';
    const options = CITY_TYPES.map((t) => `<option value="${esc(t)}"${t === selected ? ' selected' : ''}>${esc(TYPE_LABELS[t] || t)}</option>`).join('');
    const body = opts.success ? `
      <div class="success-icon" aria-hidden="true">✓</div>
      <h1>تم استلام طلبك</h1>
      <p class="note">شكرًا لطلبك الانضمام إلى حجز.</p>
      <p class="note">بنراجع طلبك ونتواصل معك على رقم الواتساب اللي كتبته إذا احتجنا أي تفاصيل إضافية. ما نقدر نوعدك بموعد محدد للمراجعة ذلحين.</p>
      <p><a class="back-link" href="/">ارجع لدليل حجز</a></p>` : `
      <h1>اطلب إضافة جهتك</h1>
      <p class="note">عبّي البيانات التالية وسنراجع طلبك للانضمام إلى حجز. هذا الطلب لا يفتح حسابًا ولا يضيف جهتك تلقائيًا؛ الإضافة تتم بعد المراجعة والتواصل معك.</p>
      ${opts.error ? `<p class="error" role="alert">${esc(opts.error)}</p>` : ''}
      <form class="join-form" method="post" action="/join">
        <label>اسم الجهة<input name="businessName" required maxlength="80" value="${esc(v.businessName || '')}" autocomplete="organization" placeholder="مثال: صالون النور"></label>
        <label>نوع الجهة<select name="type" required>${options}</select></label>
        <label>المدينة أو العنوان<input name="city" required maxlength="120" value="${esc(v.city || '')}" autocomplete="address-level2" placeholder="مثال: صنعاء، شارع حدة"></label>
        <label>اسم صاحب الطلب<input name="requesterName" required maxlength="80" value="${esc(v.requesterName || '')}" autocomplete="name" placeholder="الاسم الكريم"></label>
        <label>رقم واتساب للتواصل<input name="whatsapp" required maxlength="40" value="${esc(v.whatsapp || '')}" type="tel" inputmode="tel" dir="ltr" autocomplete="tel" placeholder="+9677xxxxxxxx"></label>
        <label>نبذة مختصرة عن الخدمات<textarea name="services" required maxlength="300" rows="3" placeholder="مثال: قص وصبغة وعناية بالشعر">${esc(v.services || '')}</textarea></label>
        <label>ملاحظات (اختياري)<textarea name="notes" maxlength="500" rows="3" placeholder="أي شيء تحب تقوله لنا">${esc(v.notes || '')}</textarea></label>
        <p class="privacy">بياناتك تُستخدم فقط لمراجعة طلب الإضافة والتواصل معك بشأنه، ولا تظهر في أي صفحة عامة.</p>
        <button class="primary" type="submit">أرسل طلب الإضافة</button>
      </form>
      <p><a class="back-link" href="/">ارجع لدليل حجز</a></p>`;
    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>طلب إضافة جهة — حجز</title>
<meta name="description" content="اطلب إضافة جهتك إلى دليل حجز">
<meta name="theme-color" content="#C2451E">
<link rel="icon" href="/img/icon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap">
<style>
*{box-sizing:border-box}:root{--hajz-teal:#0F766E;--hajz-grad:linear-gradient(135deg,#0F766E,#FF8A3D 55%,#C2451E);--hajz-grad-text:linear-gradient(135deg,#0B5E57,#B95418 55%,#C2451E)}body{margin:0;font-family:'Cairo',system-ui,sans-serif;background:#faf6f2;color:#2b211c}
.wrap{max-width:640px;margin:0 auto;padding:14px 16px calc(36px + env(safe-area-inset-bottom))}
.topbar{display:flex;align-items:center;gap:10px;padding:6px 2px 14px}
.brand-logo{width:40px;height:40px}
.brand-name{font-size:22px;font-weight:800;background:var(--hajz-grad-text);-webkit-background-clip:text;background-clip:text;color:transparent}
.card{background:#fff;border:1.5px solid #f0e2d3;border-radius:24px;padding:24px 18px;box-shadow:0 6px 20px rgba(90,45,20,.06);text-align:center}
h1{font-size:24px;margin:4px 0 10px;color:#3a2a21}
.note{color:#7a6a61;line-height:1.9;margin:0 0 14px}
.join-form{display:grid;gap:14px;text-align:start;margin-top:8px}
.join-form label{display:grid;gap:6px;font-weight:700;font-size:14px;color:#3a2a21}
.join-form input,.join-form select,.join-form textarea{width:100%;font:inherit;font-size:16px;padding:13px 16px;border:1.5px solid #e5d9cf;border-radius:14px;background:#fff;color:#2b211c}
.join-form textarea{resize:vertical;line-height:1.7}
.join-form input:focus,.join-form select:focus,.join-form textarea:focus{outline:3px solid #ffd23f;outline-offset:2px;border-color:#C2451E}
.primary{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:13px 24px;cursor:pointer;min-height:52px;width:100%}
.primary:focus-visible,.back-link:focus-visible{outline:3px solid #ffd23f;outline-offset:3px}
.privacy{margin:0;color:#8a7768;font-size:13px;line-height:1.8;background:#faf1e8;border-radius:14px;padding:10px 14px}
.error{color:#b3261e;font-weight:700;background:#fdecea;border-radius:14px;padding:11px 14px;line-height:1.7}
.success-icon{width:64px;height:64px;margin:6px auto 10px;border-radius:999px;background:#e7f6ee;color:#146c43;display:grid;place-items:center;font-size:34px;font-weight:800}
.back-link{color:#C2451E;font-weight:800;text-decoration:none;display:inline-block;padding:10px}
</style>
</head>
<body><div class="wrap">
<header class="topbar"><img class="brand-logo" src="/img/icon.svg" alt=""><span class="brand-name">حجز</span></header>
<main class="card">${body}</main>
</div></body>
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

  app.get('/', async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(await renderDirectory(req));
    } catch (err) { return next(err); }
  });

  app.get('/join', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(renderJoinPage());
  });

  app.post('/join', express.urlencoded({ extended: false, limit: '20kb' }), (req, res) => {
    const checked = validateJoinRequest(req.body || {});
    if (checked.error) {
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(400).type('html').send(renderJoinPage({ values: req.body || {}, error: checked.error }));
    }
    const list = readJoinRequests();
    list.push({
      id: crypto.randomBytes(8).toString('hex'),
      ...checked.value,
      status: 'new',
      createdAt: new Date().toISOString(),
    });
    saveJoinRequests(list);
    res.setHeader('Cache-Control', 'no-cache');
    return res.type('html').send(renderJoinPage({ success: true }));
  });

  app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').send(JSON.stringify({
    id: '/',
    name: 'حجز Hajz',
    short_name: 'حجز',
    description: 'حجز — اختر الجهة اللي تحب تحجز عندها',
    lang: 'ar',
    dir: 'rtl',
    start_url: '/',
    scope: '/',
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

  central.get('/join-requests', (req, res) => {
    const requests = [...readJoinRequests()].reverse();
    return res.json({ requests, newCount: requests.filter((x) => x.status === 'new').length });
  });

  central.put('/join-requests/:id', (req, res) => {
    const status = clean((req.body || {}).status, 20);
    if (!['new', 'reviewed', 'converted'].includes(status)) return res.status(400).json({ error: 'invalid_status' });
    const list = readJoinRequests();
    const item = list.find((x) => x.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'not_found' });
    if (item.status === 'converted' && status !== 'converted') return res.status(400).json({ error: 'already_converted' });
    if (status === 'converted') {
      const slug = clean((req.body || {}).slug, 40).toLowerCase();
      if (slug) {
        if (!SLUG_RE.test(slug) || RESERVED.has(slug)) return res.status(400).json({ error: 'invalid_slug' });
        if (!bySlug(slug)) return res.status(400).json({ error: 'entity_not_found' });
        item.convertedSlug = slug;
      }
      item.convertedAt = new Date().toISOString();
    }
    item.status = status;
    saveJoinRequests(list);
    return res.json(item);
  });

  central.delete('/join-requests/:id', (req, res) => {
    const list = readJoinRequests();
    const next = list.filter((x) => x.id !== req.params.id);
    if (next.length === list.length) return res.status(404).json({ error: 'not_found' });
    saveJoinRequests(next);
    return res.json({ ok: true });
  });

  central.get('/slides', (req, res) => {
    const slides = [...readSlides()].sort((a, b) => ((a.sort || 0) - (b.sort || 0)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    return res.json({ slides });
  });

  central.post('/slides', (req, res) => {
    const v = validateSlide(req.body || {}, null);
    if (v.error) return res.status(400).json({ error: v.error });
    const list = readSlides();
    const item = {
      id: crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x'),
      kind: 'ad', badge: '', title: '', subtitle: '', cta: '', target: '/',
      imageUrl: '', active: true, startDate: '', endDate: '', sort: 0,
      ...v.value,
      createdAt: new Date().toISOString(),
    };
    if (!item.sort) item.sort = list.reduce((m, x) => Math.max(m, x.sort || 0), 0) + 1;
    list.push(item);
    saveSlides(list);
    return res.status(201).json(item);
  });

  central.put('/slides/:id', (req, res) => {
    const list = readSlides();
    const item = list.find((x) => x.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'not_found' });
    const v = validateSlide(req.body || {}, item);
    if (v.error) return res.status(400).json({ error: v.error });
    Object.assign(item, v.value);
    saveSlides(list);
    return res.json(item);
  });

  central.delete('/slides/:id', (req, res) => {
    const list = readSlides();
    const next = list.filter((x) => x.id !== req.params.id);
    if (next.length === list.length) return res.status(404).json({ error: 'not_found' });
    saveSlides(next);
    return res.json({ ok: true });
  });

  central.post('/entities', (req, res) => {
    const b = req.body || {};
    const name = clean(b.name, 80);
    if (!name) return res.status(400).json({ error: 'name_required' });
    const rawType = clean(b.type, 20);
    const type = rawType ? normalizeEntityType(rawType) : 'other';
    if (!type) return res.status(400).json({ error: 'invalid_type' });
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
      tagline: clean(b.tagline, 160),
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
      const type = normalizeEntityType(clean(b.type, 20));
      if (!type) return res.status(400).json({ error: err_type() });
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
