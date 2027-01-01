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
const tg = require('./telegram');

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const RESERVED = new Set(['admin', 'e', 'api', 'b', 'hub', 'uploads', 'www', 'app', 'mail', 'static', 'cdn', 'ftp', 'ns1', 'ns2', 'central', 'join', 'm', 'telegram']);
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


  // ---------- Telegram bot + office subscriptions ----------
  const telegramToken = o.telegramBotToken !== undefined ? String(o.telegramBotToken || '') : String(process.env.TELEGRAM_BOT_TOKEN || '');
  const telegramClient = o.telegramClient || tg.createTelegramClient({ token: telegramToken });
  const hasCustomTelegramClient = !!o.telegramClient;
  const supervisorIds = tg.parseSupervisorIds(o.supervisorIds !== undefined ? o.supervisorIds : process.env.TELEGRAM_SUPERVISOR_IDS);
  const publicBaseUrl = String(o.publicBaseUrl !== undefined ? (o.publicBaseUrl || '') : (process.env.PUBLIC_URL || process.env.HAJZ_PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : ''))).replace(/\/+$/, '');
  const absUrl = (req, pth) => { if (publicBaseUrl) return publicBaseUrl + pth; try { return req ? (req.protocol + '://' + req.get('host') + pth) : pth; } catch { return pth; } };
  const isSupervisor = (id) => supervisorIds.has(String(id == null ? '' : id));
  const subNowMs = () => { try { const c = clock ? clock() : null; if (c && c.ms) return Number(c.ms); } catch { /* fall through */ } return Date.now(); };
  const addDaysIso = (baseIso, days) => { const t = baseIso ? Date.parse(baseIso) : NaN; const from = Number.isFinite(t) ? t : subNowMs(); return new Date(from + days * 864e5).toISOString(); };
  function generatePublicCode() {
    let code = '';
    do { code = 'm' + crypto.randomBytes(6).toString('hex'); } while (db.entities.some((e) => e.publicCode === code) || readJoinRequests().some((r) => r.publicCode === code));
    return code;
  }
  function ensureOfficeFields(entity) {
    let changed = false;
    if (!entity.publicCode) { entity.publicCode = generatePublicCode(); changed = true; }
    if (!entity.subscription || typeof entity.subscription !== 'object') { entity.subscription = { state: 'legacy_active' }; changed = true; }
    // Backfill the Telegram owner link for offices converted before the link was copied
    // onto the entity: the converted join request is the source of truth.
    const convertedReq = () => readJoinRequests().find((r) => r.convertedSlug === entity.slug);
    if (!entity.telegramOwnerId) {
      const owner = convertedReq();
      if (owner && owner.telegramOwnerId) {
        entity.telegramOwnerId = String(owner.telegramOwnerId);
        if (owner.telegramChatId) entity.telegramChatId = String(owner.telegramChatId);
        changed = true;
      }
    } else if (!entity.telegramChatId) {
      const owner = convertedReq();
      if (owner && owner.telegramChatId) { entity.telegramChatId = String(owner.telegramChatId); changed = true; }
    }
    return changed;
  }
  function subscriptionView(entity) {
    const sub = entity.subscription && typeof entity.subscription === 'object' ? entity.subscription : { state: 'legacy_active' };
    const now = subNowMs();
    let state = sub.state || 'legacy_active';
    const endsAt = sub.paidUntil || sub.trialEndsAt || '';
    const endsMs = endsAt ? Date.parse(endsAt) : NaN;
    if ((state === 'trial' || state === 'active' || state === 'legacy_active') && Number.isFinite(endsMs) && now >= endsMs) state = 'expired';
    const daysLeft = Number.isFinite(endsMs) ? Math.max(0, Math.ceil((endsMs - now) / 864e5)) : null;
    const labels = { legacy_active: 'مفعّل', active: 'اشتراك مفعّل', trial: 'تجربة مجانية', expired: 'منتهي', awaiting_payment: 'بانتظار مراجعة الدفع', paused: 'موقوف' };
    return { state, label: labels[state] || state, endsAt: endsAt || '', daysLeft, paymentReview: sub.paymentReview || '', trialEndsAt: sub.trialEndsAt || '', paidUntil: sub.paidUntil || '' };
  }
  function subscriptionVisible(entity) {
    if (entity.status === 'suspended') return false;
    const v = subscriptionView(entity);
    return v.state === 'legacy_active' || v.state === 'active' || v.state === 'trial';
  }
  function startTrial(entity) {
    const nowIso = new Date(subNowMs()).toISOString();
    entity.subscription = { state: 'trial', startedAt: nowIso, trialEndsAt: addDaysIso(nowIso, 14), paymentReview: '' };
  }
  function extendSubscription30(entity) {
    const v = subscriptionView(entity);
    const base = v.endsAt || new Date(subNowMs()).toISOString();
    const paidUntil = addDaysIso(base, 30);
    entity.subscription = { ...(entity.subscription || {}), state: 'active', paidUntil, paymentReview: 'approved', lastExtendedAt: new Date(subNowMs()).toISOString() };
    if (entity.status === 'suspended') entity.status = 'active';
    return paidUntil;
  }
  function entityByTelegramOwner(id) {
    if (id == null || id === '') return null;
    return db.entities.find((e) => String(e.telegramOwnerId || '') === String(id)) || null;
  }
  function entityByPublicCode(code) {
    return db.entities.find((e) => e.publicCode === code) || null;
  }
  async function notifyTelegram(chatId, text, opts) {
    if (!chatId || (!telegramClient.configured && !hasCustomTelegramClient)) return false;
    try { await telegramClient.sendMessage(chatId, text, opts || {}); return true; } catch { return false; }
  }
  function notifyOwnerNewBooking(entityRef, booking, settings) {
    let entity = entityRef;
    try { entity = byId(entityRef.id) || entityRef; } catch { /* use given entity */ }
    const target = entity.telegramChatId || entity.telegramOwnerId;
    if (!target || !booking || !entity) return;
    const lines = B.bookingMessage(booking, settings).replace(/\*/g, '').split('\n').slice(0, 14);
    const rows = [];
    const homeUrl = absUrl(null, '/');
    if (homeUrl.startsWith('https://')) rows.push([tg.webAppButton('لوحة مكتبي في حجز', absUrl(null, '/e/' + entity.slug)), tg.webAppButton('احجز الآن', homeUrl)]);
    if (booking.status === 'pending') rows.push([tg.callbackButton('✅ تأكيد الحجز #' + booking.no, 'bk_confirm:' + booking.no), tg.callbackButton('❌ رفض الحجز #' + booking.no, 'bk_reject:' + booking.no)]);
    rows.push([tg.callbackButton('مكتبي', 'owner_panel')]);
    notifyTelegram(target, 'حجز جديد وصل لمكتبك\n' + lines.join('\n'), { replyMarkup: tg.inlineKeyboard(rows) });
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
        telegramBotToken: telegramToken,
        telegramClient,
        requireOwnerConfirm: true,
        onBookingCreated: (booking, settings) => { try { notifyOwnerNewBooking(entity, booking, settings); } catch { /* never break booking */ } },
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
  let officeFieldsChanged = false;
  for (const entity of db.entities) { if (ensureOfficeFields(entity)) officeFieldsChanged = true; }
  if (officeFieldsChanged) save();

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
      officeUrl: `/m/${entity.publicCode || ''}`,
      publicCode: entity.publicCode || '',
      subscription: subscriptionView(entity),
      telegramLinked: !!entity.telegramOwnerId,
      servicesCount: services.length,
      services: services.slice(0, 2).map((x) => x.name),
      minPrice: (() => { const ps = services.map((x) => Number(x.price)).filter((n) => Number.isFinite(n) && n > 0); return ps.length ? Math.min(...ps) : null; })(),
      currency: s.currency || 'YER',
      logo: (() => { const l = String(s.logo || ''); if (!l) return ''; return l.startsWith('/uploads/') ? `/e/${entity.slug}${l}` : (/^https?:\/\//i.test(l) ? l : ''); })(),
      color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '',
      open: status.open,
      statusText: status.text,
    };
  }

  async function renderDirectory(req) {
    const views = sortedEntities().filter((e) => e.status !== 'suspended' && subscriptionVisible(e)).map(publicView);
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
          ${v.logo ? `<span class="avatar"><img src="${esc(v.logo)}" alt="" loading="lazy"></span>` : `<span class="avatar" style="--h:${hueFor(v.name)}${v.color ? `;background:${esc(v.color)}` : '' }">${esc(initials(v.name))}</span>`}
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
<meta name="theme-color" content="#0E515A">
<link rel="icon" href="/img/icon.svg?v=petrol2">
<link rel="manifest" href="/manifest.webmanifest">
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<script>try{if(window.Telegram&&window.Telegram.WebApp){window.Telegram.WebApp.ready();window.Telegram.WebApp.expand();}}catch(e){}</script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap">
<style>
*{box-sizing:border-box}:root{--hajz-petrol:#0E515A;--hajz-grad:linear-gradient(135deg,#1B7F89,#0E515A 55%,#07333A);--hajz-grad-text:linear-gradient(135deg,#062F35,#0E515A 45%,#136A74)}body{margin:0;font-family:'Cairo',system-ui,sans-serif;background:#F3F7F7;color:#1D2F35}
.wrap{max-width:860px;margin:0 auto;padding:12px 16px calc(96px + env(safe-area-inset-bottom))}
.topbar{position:sticky;top:0;z-index:50;height:60px;display:flex;align-items:center;gap:8px;padding:0 10px;margin:0 -4px 8px;border-radius:18px;background:rgba(244,246,248,.96);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);box-shadow:0 6px 18px rgba(14,81,90,.07);transition:box-shadow .2s ease}.topbar.scrolled{box-shadow:0 10px 26px rgba(14,81,90,.14)}.brand{display:flex;align-items:center;gap:8px;flex:0 0 auto}.brand-logo{width:38px;height:38px;border-radius:12px;display:block}.brand-name{font-size:20px;font-weight:800;line-height:1.1;white-space:nowrap;background:var(--hajz-grad-text);-webkit-background-clip:text;background-clip:text;color:transparent}.header-search{position:relative;display:flex;align-items:center;flex:1 1 auto;min-width:0}.header-search .search-icon{inset-inline-start:12px;width:19px;height:19px}.header-search input{width:100%;font:inherit;font-size:16px;min-height:44px;padding:9px 12px;border:1.5px solid #D7E3E5;border-radius:999px;background:#fff;color:#1D2F35;padding-inline-start:38px;padding-inline-end:100px;box-shadow:0 4px 14px rgba(14,81,90,.05)}@media (prefers-reduced-motion: reduce){.topbar{transition:none!important}}
.controls{margin:6px 0 0;padding:2px 0 4px;border-radius:16px;background:rgba(255,255,255,.72);border:1.5px solid #DFEAEB}
.search{position:relative;display:flex;align-items:center}.search-icon{position:absolute;inset-inline-start:16px;width:21px;height:21px;color:#52727B;pointer-events:none}.search input{width:100%;font:inherit;font-size:16px;padding:14px 16px;border:1.5px solid #D7E3E5;border-radius:999px;background:#fff;min-height:54px;padding-inline-start:46px;padding-inline-end:48px;box-shadow:0 4px 14px rgba(14,81,90,.05)}.clear-search{position:absolute;inset-inline-end:48px;width:44px;height:44px;border-radius:999px;border:0;background:#E9F3F4;color:#0E515A;font-size:16px;font-weight:800;cursor:pointer;display:grid;place-items:center}.clear-search[hidden]{display:none}
.chips{display:flex;gap:8px;flex-wrap:nowrap;overflow-x:auto;padding:2px 12px 4px;padding-inline:12px;scroll-padding-inline:12px;mask-image:linear-gradient(to left,#000 88%,transparent);-webkit-mask-image:linear-gradient(to left,#000 88%,transparent);scrollbar-width:none;-webkit-overflow-scrolling:touch}.chips::-webkit-scrollbar{display:none}
.chip{scroll-snap-align:start;font:inherit;font-size:13px;font-weight:700;border:1.5px solid #D7E3E5;background:#fff;color:#3D4E5E;border-radius:999px;padding:4px 12px;cursor:pointer;min-height:36px;flex:0 0 auto;white-space:nowrap;transition:background .15s ease,color .15s ease,border-color .15s ease}
.chip.on{background:var(--hajz-grad-text);border-color:#0E515A;color:#fff}
.dir-section{scroll-margin-top:76px}.cat-index{margin:14px 0 4px;scroll-margin-top:76px}.cat-title{font-size:20px;margin:18px 0 10px;color:#1F333A;text-align:center}.cat-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.cat-tile{position:relative;font:inherit;text-align:center;align-items:center;display:flex;flex-direction:column;background:#fff;border:1.5px solid #DFEAEB;border-radius:22px;padding:16px 14px 26px;min-height:134px;cursor:pointer;color:#1F333A;box-shadow:0 6px 18px rgba(14,81,90,.06);transition:transform .15s ease,border-color .15s ease,background .15s ease,box-shadow .15s ease}.cat-tile:active{transform:scale(.98)}.cat-tile.on{border-color:#0E515A;background:#EAF3F4;box-shadow:0 10px 24px rgba(14,81,90,.16)}.cat-ic{width:46px;height:46px;border-radius:14px;background:#E9F3F4;color:#0E515A;display:grid;place-items:center;margin-inline:auto;margin-bottom:8px}.cat-ic svg{width:24px;height:24px}.cat-tile.on .cat-ic{background:var(--hajz-grad);color:#fff}.cat-name{width:100%;text-align:center;font-size:16.5px;font-weight:800;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.cat-count{width:100%;text-align:center;color:#0E515A;font-size:12.5px;font-weight:800;margin-top:1px}.cat-hint{width:100%;text-align:center;color:#52727B;font-size:12.5px;line-height:1.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.cat-chev{position:absolute;left:50%;transform:translateX(-50%);bottom:9px;font-size:20px;line-height:1;color:#0E515A;font-weight:800}.cat-pick{position:absolute;top:10px;inset-inline-end:10px;background:var(--hajz-grad-text);color:#fff;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:800;line-height:1.4}.cat-pick[hidden]{display:none}@media(max-width:359px){.cat-list{grid-template-columns:1fr}}.dir-section h2{margin:30px 0 12px;font-size:20px;text-align:center}.sec-title{text-align:center}.sec-pill{display:inline-flex;align-items:center;justify-content:center;gap:9px;background:var(--hajz-grad-text);color:#fff;border-radius:999px;padding:8px 18px;padding-inline-end:10px;font-weight:800;box-shadow:0 8px 18px rgba(14,81,90,.25)}.sec-count{background:rgba(255,255,255,.24);border-radius:999px;min-width:26px;text-align:center;padding:1px 8px;font-size:14px}
.cards{display:grid;gap:10px}
@media(min-width:640px){.cards{grid-template-columns:1fr 1fr}}
.card{display:flex;gap:10px;align-items:stretch;background:#fff;border:1.5px solid #DFEAEB;border-radius:22px;padding:16px;color:inherit;box-shadow:0 6px 20px rgba(14,81,90,.06);transition:transform .15s ease,box-shadow .15s ease}
.card:active{transform:scale(.99)}
.card-link{display:flex;gap:12px;align-items:center;flex:1;min-width:0;text-decoration:none;color:inherit}
.avatar{flex:0 0 auto;width:58px;height:58px;border-radius:18px;display:grid;place-items:center;font-size:25px;font-weight:800;color:#fff;background:hsl(var(--h) 62% 52%);box-shadow:inset 0 -8px 16px rgba(0,0,0,.08);overflow:hidden}.avatar img{width:100%;height:100%;object-fit:cover;display:block}
.card-main{display:flex;flex-direction:column;gap:1px;min-width:0}.card-main b{font-size:17px}
.card-main small{color:#52727B;font-size:13px}.card-main .type{color:#0E515A;font-weight:700}.card-main .go{color:#0E515A;font-weight:800}
.status-badge{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;border-radius:999px;padding:3px 11px;font-size:12px;font-weight:800;margin-top:5px}.status-badge i{width:8px;height:8px;border-radius:50%;background:currentColor;display:inline-block}.status-badge.open{background:#e7f6ee;color:#146c43}.status-badge.closed{background:#fdf0e0;color:#8f5600}.svc-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}.svc-chip{background:#EDF2F6;border:1px solid #D9E3EB;border-radius:999px;padding:2px 11px;font-size:12.5px;font-weight:700;color:#43576A}.demo-badge{display:inline-block;background:#ffd23f;color:#1D2F35;border-radius:999px;padding:1px 9px;font-size:11px;font-weight:800;margin-inline-start:6px;vertical-align:2px}
.side-actions{display:flex;flex-direction:column;align-items:center;gap:8px;margin-inline-start:auto}
.fav-btn{width:44px;height:44px;border-radius:999px;border:1.5px solid #D7E3E5;background:#fff;color:#9AA9B5;font-size:24px;line-height:1;cursor:pointer;display:grid;place-items:center}
.fav-btn.on{background:#E9F3F4;border-color:#0E515A;color:#0E515A}
.chev{font-size:24px;color:#B4C0CA;line-height:1}
.share-btn{width:44px;height:44px;border-radius:999px;border:1.5px solid #D7E3E5;background:#fff;color:#0E515A;font-size:19px;line-height:1;cursor:pointer;display:grid;place-items:center}
.city-chips{padding-top:6px;flex-wrap:wrap;overflow-x:visible;overflow-y:visible;mask-image:none;-webkit-mask-image:none}
.open-chip{border-style:dashed}
.share-row{display:flex;gap:8px;flex-wrap:wrap;padding:10px 12px 2px}
.share-dir-btn,.install-btn{font:inherit;font-weight:800;border-radius:999px;min-height:44px;padding:9px 18px;cursor:pointer;border:1.5px solid #0E515A}
.share-dir-btn{background:var(--hajz-grad-text);color:#fff;border-color:#0E515A}
.install-btn{background:#fff;color:#0E515A}
.install-hint{margin:6px 6px 0;color:#607487;font-size:13px;line-height:1.7}
.share-overlay{position:fixed;inset:0;z-index:90;background:rgba(38,49,59,.45);display:grid;place-items:end center;padding:12px}
.share-overlay[hidden]{display:none}
.share-sheet-card{background:#fff;border-radius:26px;max-width:420px;width:100%;padding:20px 18px calc(18px + env(safe-area-inset-bottom));text-align:center;box-shadow:0 24px 60px rgba(38,49,59,.35);max-height:92vh;overflow:auto}
.share-sheet-card h2{margin:0 0 4px;font-size:21px;color:#1F333A}
.share-sub{margin:0 0 12px;color:#607487;font-weight:700}
.share-qr-box{display:grid;place-items:center;margin:8px auto}
.share-qr-box svg{width:170px;height:170px;max-width:70vw}
.share-hint{color:#52727B;font-size:13px;line-height:1.8;margin:4px 0 12px}
.share-link-label{display:grid;gap:6px;text-align:start;font-weight:700;font-size:14px;color:#1F333A}
.share-link-label input{font:inherit;font-size:14px;padding:11px 12px;border:1.5px solid #D7E3E5;border-radius:12px;background:#F3F7F7;width:100%}
.share-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;justify-content:center;align-items:center}
.share-wa{display:inline-flex;align-items:center;justify-content:center;font-weight:800;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:12px 20px;min-height:48px;text-decoration:none}
.share-status{color:#146c43;font-weight:700;min-height:24px;margin:8px 0 0}
.share-btn:focus-visible,.share-dir-btn:focus-visible,.install-btn:focus-visible{outline:3px solid #ffd23f;outline-offset:2px}
.panel h2{font-size:24px;margin:26px 0 8px;color:#1F333A}
.note{color:#607487;line-height:1.8}
.book-form{display:grid;gap:10px;margin:16px 0}
.book-form input{width:100%;font:inherit;padding:13px 16px;border:1.5px solid #D7E3E5;border-radius:14px;background:#fff}
.primary{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:12px 20px;cursor:pointer;min-height:48px}
.saved-list{display:grid;gap:10px}
.saved-item{display:flex;align-items:center;gap:10px;background:#fff;border:1.5px solid #DFE6EC;border-radius:16px;padding:12px 14px}
.saved-item a{flex:1;min-width:0;color:#0E515A;font-weight:800;text-decoration:none;overflow-wrap:anywhere}
.remove-btn{font:inherit;font-weight:700;border:1.5px solid #D7E3E5;background:#fff;color:#9C4228;border-radius:999px;padding:8px 14px;cursor:pointer}
.error{color:#b3261e;font-weight:700}
.empty{text-align:center;color:#52727B;padding:34px 18px}.empty-icon{display:grid;place-items:center;color:#0E515A;margin-bottom:12px}.empty-icon svg{width:38px;height:38px}.empty-action{margin-top:14px;font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:10px 22px;min-height:44px;cursor:pointer}
.join-cta{margin:26px 0 4px;background:#fff;border:1.5px solid #DFEAEB;border-radius:22px;padding:22px 18px;text-align:center;box-shadow:0 6px 20px rgba(14,81,90,.06)}
.join-cta h2{margin:0 0 8px;font-size:20px;color:#1F333A}
.join-cta p{margin:0 auto 16px;color:#607487;line-height:1.8;max-width:520px}
.join-btn{display:inline-flex;align-items:center;justify-content:center;font-weight:800;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:12px 26px;min-height:48px;text-decoration:none;box-shadow:0 8px 18px rgba(14,81,90,.25)}
footer{text-align:center;color:#84A3A8;font-size:13px;margin-top:16px}footer a{color:#0E515A}.hajz-footer{margin-top:12px;border-radius:14px;padding:8px 14px;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;justify-content:center;color:#fff;background:var(--hajz-grad-text);font-size:13px}.hajz-footer-brand{font-size:13.5px;font-weight:800;letter-spacing:.02em}.hajz-footer-phone{display:inline-flex;align-items:center;background:rgba(255,255,255,.16);border:1.5px solid rgba(255,255,255,.45);color:#fff;font-weight:800;text-decoration:none;border-radius:999px;padding:4px 10px;font-size:13px;line-height:1.5}.hajz-footer-phone:focus-visible{outline:3px solid #ffd23f;outline-offset:2px}
.install-bar{position:fixed;inset-inline:12px;bottom:calc(104px + env(safe-area-inset-bottom));z-index:65;max-width:560px;margin-inline:auto;display:flex;flex-wrap:wrap;align-items:center;gap:10px;background:#fff;border:1.5px solid #DFEAEB;border-radius:22px;box-shadow:0 16px 36px rgba(14,81,90,.22);padding:12px 14px}
.install-bar[hidden]{display:none}
.install-txt{flex:1 1 180px;min-width:0;display:grid;gap:1px;text-align:start}
.install-txt b{font-size:15px;color:#1F333A}
.install-txt span{font-size:13px;color:#607487;line-height:1.5}
.install-go{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:12px 18px;min-height:44px;cursor:pointer}
.install-x{font:inherit;width:36px;height:36px;flex:0 0 auto;border-radius:999px;border:1.5px solid #D7E3E5;background:#E9F3F4;color:#607487;font-size:20px;line-height:1;cursor:pointer}
.install-bar .install-hint{flex-basis:100%;margin:2px 0 0}
.install-go:focus-visible,.install-x:focus-visible{outline:3px solid #ffd23f;outline-offset:2px}
.bottom-nav{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:60;display:grid;grid-template-columns:repeat(4,1fr);gap:4px;max-width:560px;margin-inline:auto;background:rgba(255,255,255,.95);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1.5px solid #DFEAEB;border-radius:28px;box-shadow:0 16px 36px rgba(14,81,90,.18);padding:8px}
.bottom-nav button{font:inherit;font-size:12px;font-weight:800;color:#607487;background:transparent;border:0;border-radius:20px;min-height:56px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;cursor:pointer;position:relative;white-space:nowrap;transition:background .15s ease,color .15s ease}
.bottom-nav button svg{width:23px;height:23px}
.bottom-nav button.on{color:#fff;background:var(--hajz-grad-text);box-shadow:0 8px 18px rgba(14,81,90,.35)}.fav-count{position:absolute;top:5px;inset-inline-end:8px;min-width:21px;height:21px;padding:0 6px;border-radius:999px;background:#ffd23f;color:#1D2F35;font-size:11px;font-weight:800;display:grid;place-items:center}.fav-count[hidden]{display:none}
.bottom-nav button:focus-visible,.fav-btn:focus-visible,.chip:focus-visible,.cat-tile:focus-visible,.primary:focus-visible,.remove-btn:focus-visible,.clear-search:focus-visible,.join-btn:focus-visible,.empty-action:focus-visible,.search input:focus-visible{outline:3px solid #ffd23f;box-shadow:0 0 0 6px rgba(38,49,59,.85);outline-offset:2px}@media (prefers-reduced-motion: reduce){.card,.bottom-nav button,.chip,.fav-btn,.cat-tile{transition:none!important}.card:active,.cat-tile:active{transform:none!important}}
.search-share{position:absolute;inset-inline-end:0;width:44px;height:44px;border-radius:999px;border:1.5px solid #D7E3E5;background:#fff;color:#0E515A;font-size:18px;cursor:pointer;display:grid;place-items:center}
.stats-strip{display:flex;gap:6px;margin:6px 0 0;overflow-x:auto;padding:2px 2px 4px;scrollbar-width:none;-webkit-overflow-scrolling:touch}.stats-strip::-webkit-scrollbar{display:none}.stat{flex:0 0 auto;font:inherit;min-height:38px;border:1.5px solid #DFEAEB;background:#fff;border-radius:999px;color:#1F333A;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:5px 12px;white-space:nowrap}.stat b{font-size:15px;line-height:1.1;color:#0E515A}.stat span{font-size:12.5px;font-weight:700;color:#52727B}.stat.on{background:var(--hajz-grad-text);border-color:#0E515A;color:#fff}.stat.on b,.stat.on span{color:#fff}.stat:focus-visible{outline:3px solid #ffd23f;outline-offset:2px}
.slider-unit{position:relative;height:160px;border-radius:22px;overflow:hidden;margin:8px 0 0;background:var(--hajz-grad-text);color:#fff;box-shadow:0 10px 24px rgba(14,81,90,.18)}
.slider-unit[data-slider="ads"]{height:140px;background:linear-gradient(135deg,#6E8499,#475569 55%,#1F2A36)}
.slider-track{position:absolute;inset:0}
.slide{position:absolute;inset:0;padding:14px 18px 22px;opacity:0;visibility:hidden;transition:opacity .35s ease,visibility .35s;pointer-events:none;display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:12px}.slide-text{display:flex;flex-direction:column;align-items:flex-start;gap:1px;min-width:0}
.slide.on{opacity:1;visibility:visible;pointer-events:auto}.slide::before{content:"";position:absolute;width:180px;height:180px;border-radius:50%;background:rgba(255,255,255,.13);top:-100px;inset-inline-end:-46px}.slide::after{content:"";position:absolute;width:120px;height:120px;border-radius:50%;background:rgba(148,163,184,.30);bottom:-70px;inset-inline-start:-36px}.slide-deco{position:absolute;inset-inline-end:-12px;bottom:-18px;width:124px;height:124px;opacity:.16;transform:rotate(-8deg);pointer-events:none;z-index:0}.slide-deco svg{width:100%;height:100%}.slide-text{position:relative;z-index:1}.slide-cta{position:relative;z-index:1}
.slide-badge{align-self:flex-start;flex:0 0 auto;background:rgba(255,255,255,.26);border:1px solid rgba(255,255,255,.35);color:#fff;border-radius:999px;padding:1px 10px;font-size:11px;font-weight:800;line-height:1.6;margin-bottom:4px}
.slide-title{font-size:20px;font-weight:800;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.slide-sub{font-size:13px;font-weight:600;opacity:.95;line-height:1.5;min-height:39px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:100%}
.slide-cta{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;font:inherit;font-weight:800;font-size:14px;color:#0E515A;background:#fff;border:0;border-radius:999px;padding:8px 18px;min-height:40px;text-decoration:none;cursor:pointer}
.slide-img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.28;pointer-events:none}
.slider-dots{position:absolute;bottom:8px;left:50%;transform:translateX(-50%);display:flex;gap:6px;z-index:3}
.slider-dot{width:9px;height:9px;border-radius:999px;border:0;background:rgba(255,255,255,.55);cursor:pointer;padding:0;min-width:9px;min-height:9px}
.slider-dot.on{background:#fff;width:22px}
.unified-list{scroll-margin-top:76px}
.list-title{margin:22px 0 10px;font-size:20px;text-align:center}
.result-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;background:#EAF3F4;border:1.5px solid #C9DADD;color:#0E515A;border-radius:999px;padding:6px 8px 6px 16px;margin:0 0 12px;font-weight:800;font-size:14px}
.result-bar[hidden]{display:none}
.result-show-all{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:8px 18px;min-height:40px;cursor:pointer;flex:0 0 auto}
.home-footer-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:20px 0 0}
.mini-action{font:inherit;font-weight:800;font-size:14px;border-radius:999px;min-height:44px;padding:8px 18px;cursor:pointer;border:1.5px solid #D7E3E5;background:#fff;color:#0E515A}
.mini-action[hidden]{display:none}
.from-price{color:#52727B;font-weight:700}
[data-home-only][hidden]{display:none!important}
@media (prefers-reduced-motion: reduce){.slide{transition:none!important}}

</style>
</head>
<body><div class="wrap">
<header class="topbar" id="topbar">
  <span class="brand"><img class="brand-logo" src="/img/icon.svg?v=petrol2" alt=""><span class="brand-name">حجز</span></span>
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
<footer class="hajz-footer"><span class="hajz-footer-brand">Creative Media</span><a class="hajz-footer-phone" href="https://wa.me/967773201030" target="_blank" rel="noopener" dir="ltr">واتساب كريتيف ميديا 773201030</a></footer>
</div>
<div class="install-bar" id="install-bar" hidden role="region" aria-label="حمّل تطبيق حجز">
<div class="install-txt"><b>حمّل تطبيق حجز على جوالك</b><span>ثبّته من المتصفح مباشرة — بدون متجر، وافتحه كأي تطبيق.</span></div>
<button type="button" class="install-go" id="install-app">حمّل التطبيق</button>
<button type="button" class="install-x" id="install-close" aria-label="إغلاق رسالة التحميل">×</button>
<p class="install-hint" id="install-banner-hint" hidden></p>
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
  const installBar = document.getElementById('install-bar');
  const installAppBtn = document.getElementById('install-app');
  const installCloseBtn = document.getElementById('install-close');
  const installBannerHint = document.getElementById('install-banner-hint');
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
  const INSTALL_DISMISSED_KEY = 'hajz:install-dismissed-at';
  const APP_INSTALLED_KEY = 'hajz:app-installed';
  const isStandaloneApp = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  const installWasDismissed = () => { try { const at = Number(localStorage.getItem(INSTALL_DISMISSED_KEY) || 0); return !!at && (Date.now() - at < 30 * 24 * 60 * 60 * 1000); } catch { return false; } };
  const hideInstallBar = () => { if (installBar) installBar.hidden = true; };
  const showInstallBar = (force) => {
    if (!installBar || isStandaloneApp()) return;
    if (!force && installWasDismissed()) return;
    try { if (localStorage.getItem(APP_INSTALLED_KEY)) return; } catch { /* private mode */ }
    installBar.hidden = false;
  };
  const installHintText = () => {
    const ua = navigator.userAgent || '';
    const inTelegram = !!(window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData);
    if (inTelegram) return 'انت داخل تيليغرام — افتح الرابط في كروم أو سفاري عشان يثبّت معك.';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'في الآيفون (سفاري): اضغط زر المشاركة ↑ ثم «إضافة إلى الشاشة الرئيسية».';
    if (/Android/i.test(ua)) return 'في كروم أندرويد: افتح قائمة ⋮ ثم «تثبيت التطبيق».';
    return 'من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
  };
  const showInstallHint = () => {
    if (installBannerHint) { installBannerHint.textContent = installHintText(); installBannerHint.hidden = false; }
    if (installHint) installHint.hidden = false;
  };
  const runInstall = async () => {
    showInstallBar(true);
    if (deferredInstall) {
      try {
        deferredInstall.prompt();
        const choice = await deferredInstall.userChoice;
        if (choice && choice.outcome === 'accepted') {
          hideInstallBar();
          try { localStorage.setItem(APP_INSTALLED_KEY, '1'); } catch { /* ignore */ }
        } else showInstallHint();
      } catch { showInstallHint(); }
      deferredInstall = null;
      return;
    }
    showInstallHint();
  };
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
    if (installBtn) installBtn.hidden = false;
    if (installHint) installHint.hidden = true;
    if (installBannerHint) installBannerHint.hidden = true;
    showInstallBar(false);
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    hideInstallBar();
    try { localStorage.setItem(APP_INSTALLED_KEY, '1'); } catch { /* ignore */ }
  });
  if (installAppBtn) installAppBtn.addEventListener('click', () => { runInstall(); });
  if (installCloseBtn) installCloseBtn.addEventListener('click', () => {
    hideInstallBar();
    try { localStorage.setItem(INSTALL_DISMISSED_KEY, String(Date.now())); } catch { /* ignore */ }
  });
  if (installBtn) installBtn.addEventListener('click', () => { runInstall(); });
  if (installBar) setTimeout(() => showInstallBar(false), 1500);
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
    runInstall();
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
<meta name="theme-color" content="#0E515A">
<link rel="icon" href="/img/icon.svg?v=petrol2">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap">
<style>
*{box-sizing:border-box}:root{--hajz-petrol:#0E515A;--hajz-grad:linear-gradient(135deg,#1B7F89,#0E515A 55%,#07333A);--hajz-grad-text:linear-gradient(135deg,#062F35,#0E515A 45%,#136A74)}body{margin:0;font-family:'Cairo',system-ui,sans-serif;background:#F3F7F7;color:#1D2F35}
.wrap{max-width:640px;margin:0 auto;padding:14px 16px calc(36px + env(safe-area-inset-bottom))}
.topbar{display:flex;align-items:center;gap:10px;padding:6px 2px 14px}
.brand-logo{width:40px;height:40px}
.brand-name{font-size:22px;font-weight:800;background:var(--hajz-grad-text);-webkit-background-clip:text;background-clip:text;color:transparent}
.card{background:#fff;border:1.5px solid #DFEAEB;border-radius:24px;padding:24px 18px;box-shadow:0 6px 20px rgba(14,81,90,.06);text-align:center}
h1{font-size:24px;margin:4px 0 10px;color:#1F333A}
.note{color:#607487;line-height:1.9;margin:0 0 14px}
.join-form{display:grid;gap:14px;text-align:start;margin-top:8px}
.join-form label{display:grid;gap:6px;font-weight:700;font-size:14px;color:#1F333A}
.join-form input,.join-form select,.join-form textarea{width:100%;font:inherit;font-size:16px;padding:13px 16px;border:1.5px solid #D7E3E5;border-radius:14px;background:#fff;color:#1D2F35}
.join-form textarea{resize:vertical;line-height:1.7}
.join-form input:focus,.join-form select:focus,.join-form textarea:focus{outline:3px solid #ffd23f;outline-offset:2px;border-color:#0E515A}
.primary{font:inherit;font-weight:800;border:0;border-radius:999px;background:var(--hajz-grad-text);color:#fff;padding:13px 24px;cursor:pointer;min-height:52px;width:100%}
.primary:focus-visible,.back-link:focus-visible{outline:3px solid #ffd23f;outline-offset:3px}
.privacy{margin:0;color:#52727B;font-size:13px;line-height:1.8;background:#EDF2F6;border-radius:14px;padding:10px 14px}
.error{color:#b3261e;font-weight:700;background:#fdecea;border-radius:14px;padding:11px 14px;line-height:1.7}
.success-icon{width:64px;height:64px;margin:6px auto 10px;border-radius:999px;background:#e7f6ee;color:#146c43;display:grid;place-items:center;font-size:34px;font-weight:800}
.back-link{color:#0E515A;font-weight:800;text-decoration:none;display:inline-block;padding:10px}
</style>
</head>
<body><div class="wrap">
<header class="topbar"><img class="brand-logo" src="/img/icon.svg?v=petrol2" alt=""><span class="brand-name">حجز</span></header>
<main class="card">${body}</main>
</div></body>
</html>`;
  }

  function simplePage(title, bodyHtml) {
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/img/icon.svg?v=petrol2"><style>body{margin:0;font-family:system-ui,sans-serif;background:#F3F7F7;color:#1F333A;display:grid;place-items:center;min-height:90vh;text-align:center;padding:20px}h1{font-size:22px}a{color:#0E515A;font-weight:700}</style></head><body><div>${bodyHtml}</div></body></html>`;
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
      source: 'web',
      publicCode: generatePublicCode(),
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
    theme_color: '#0E515A',
    icons: [
      { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/img/icon.svg?v=petrol2', sizes: 'any', type: 'image/svg+xml' },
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

  app.get('/m/:code', (req, res) => {
    const entity = entityByPublicCode(req.params.code);
    if (!entity) return res.status(404).type('html').send(simplePage('حجز', '<h1>ما لقينا هذا المكتب</h1><p>تأكد من الرابط، أو ارجع إلى <a href="/">دليل حجز</a></p>'));
    if (entity.status === 'suspended' || !subscriptionVisible(entity)) {
      const v = subscriptionView(entity);
      res.status(503).set('Retry-After', '3600').type('html');
      return res.send(simplePage('غير متاح', '<h1>هذا المكتب غير متاح للزبائن ذلحين</h1><p>' + esc(v.label) + '</p><p>ارجع إلى <a href="/">دليل حجز</a></p>'));
    }
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    return res.redirect(302, `/e/${entity.slug}${qs}`);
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

  // First-client activation page: a clean shareable link for the clinic owner
  // (e.g. /e/awass-dental/activate) to send in a WhatsApp message. The page
  // itself lives in public/activate-awass.html; only that one entity's link
  // serves it, every other slug 404s so no other office gets a wrong page.
  app.get('/e/:slug/activate', (req, res) => {
    const entity = bySlug(req.params.slug);
    const file = path.join(publicDir, 'activate-awass.html');
    if (!entity || entity.status === 'suspended' || req.params.slug !== 'awass-dental' || !fs.existsSync(file)) {
      return res.status(404).type('html').send(simplePage('حجز', '<h1>ما لقينا هذه الصفحة</h1><p>تأكد من الرابط، أو ارجع إلى <a href="/">دليل حجز</a></p>'));
    }
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(file);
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
    if (!subscriptionVisible(entity)) {
      const rest = String(req.url || '/');
      const ownerPath = rest.startsWith('/admin') || rest.startsWith('/api/admin') || rest.startsWith('/api/state') || rest.startsWith('/api/login') || rest.startsWith('/api/logout') || rest.startsWith('/api/setup') || rest.startsWith('/api/i18n/') || rest.startsWith('/js/') || rest.startsWith('/css/') || rest.startsWith('/img/') || rest.startsWith('/uploads/') || rest.startsWith('/manifest');
      if (!ownerPath) {
        const v = subscriptionView(entity);
        res.status(503).set('Retry-After', '3600').type('html');
        return res.send(simplePage('غير متاح', '<h1>هذا المكتب غير متاح للزبائن ذلحين</h1><p>' + esc(v.label) + '</p><p>ارجع إلى <a href="/">دليل حجز</a></p>'));
      }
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

  // ---------- Telegram bot: customer door + office panel + supervisor ----------
  const telegramWebhookSecret = String(o.telegramWebhookSecret !== undefined ? (o.telegramWebhookSecret || '') : (process.env.TELEGRAM_WEBHOOK_SECRET || ''));
  const telegramStateFile = path.join(dataDir, 'telegram-state.json');
  function readTelegramState() {
    try { const d = readJson(telegramStateFile); if (d && typeof d === 'object') return d; } catch { /* start fresh */ }
    return { conversations: {}, offset: 0 };
  }
  const telegramState = readTelegramState();
  if (!telegramState.conversations || typeof telegramState.conversations !== 'object') telegramState.conversations = {};
  if (!telegramState.referrals || typeof telegramState.referrals !== 'object') telegramState.referrals = { byUser: {}, byCode: {} };
  if (!telegramState.referrals.byUser || typeof telegramState.referrals.byUser !== 'object') telegramState.referrals.byUser = {};
  if (!telegramState.referrals.byCode || typeof telegramState.referrals.byCode !== 'object') telegramState.referrals.byCode = {};
  if (!Number.isInteger(telegramState.offset)) telegramState.offset = 0;
  const saveTelegramState = () => { try { writeJsonAtomic(telegramStateFile, telegramState); } catch { /* best effort */ } };
  const convKey = (chatId, userId) => `${chatId}:${userId}`;
  const getConv = (key) => telegramState.conversations[key] || null;
  const setConv = (key, value) => { if (value) telegramState.conversations[key] = value; else delete telegramState.conversations[key]; saveTelegramState(); };
  // ---------- referral + points (50 points per approved office referral) ----------
  const REFERRAL_POINTS = 50;
  const botUsername = String(o.telegramBotUsername !== undefined ? (o.telegramBotUsername || '') : (process.env.TELEGRAM_BOT_USERNAME || 'Hajzye_bot')).replace(/^@/, '');
  // ---------- Telegram claim link for pre-created offices ----------
  // A supervisor-generated, single-use link that binds the office owner's
  // own Telegram account to an already-existing office (created from the
  // central panel / outreach list), so /start opens «مكتبي» directly
  // instead of the new-office registration flow. Only the token hash is
  // stored, the link is valid for 7 days, and generating a new one
  // replaces the old. The plaintext token is returned once, to the
  // supervisor, like office app passwords.
  const TELEGRAM_CLAIM_DAYS = 7;
  const hashTelegramClaim = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex');
  function createTelegramClaim(entity) {
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(subNowMs() + TELEGRAM_CLAIM_DAYS * 864e5).toISOString();
    entity.telegramClaim = { hash: hashTelegramClaim(token), expiresAt, createdAt: new Date(subNowMs()).toISOString() };
    save();
    return { token, payload: `claim_${token}`, url: botUsername ? `https://t.me/${botUsername}?start=claim_${token}` : '', expiresAt };
  }
  function entityByTelegramClaim(token) {
    const hash = Buffer.from(hashTelegramClaim(token), 'hex');
    for (const e of db.entities) {
      const stored = e.telegramClaim && e.telegramClaim.hash;
      if (!stored) continue;
      const b = Buffer.from(stored, 'hex');
      if (b.length === hash.length && crypto.timingSafeEqual(b, hash)) return e;
    }
    return null;
  }
  async function claimTelegramOffice(update, token) {
    const user = updateUser(update);
    const chatId = updateChatId(update);
    const entity = String(token || '').trim() ? entityByTelegramClaim(token) : null;
    if (!entity) return botReply(update, 'رابط ربط هذا المكتب غير صالح. اطلب من المشرف رابط ربط جديد.', { replyMarkup: mainKeyboard(user.id) });
    const expiresMs = Date.parse((entity.telegramClaim && entity.telegramClaim.expiresAt) || '');
    if (!Number.isFinite(expiresMs) || subNowMs() > expiresMs) {
      delete entity.telegramClaim; save();
      return botReply(update, 'انتهى رابط ربط هذا المكتب. اطلب من المشرف رابط ربط جديد.', { replyMarkup: mainKeyboard(user.id) });
    }
    if (entity.telegramOwnerId && String(entity.telegramOwnerId) !== String(user.id)) {
      delete entity.telegramClaim; save();
      return botReply(update, 'هذا المكتب مربوط بحساب تلغرام آخر. تواصل مع المشرف إذا تحب تغيير الربط.', { replyMarkup: mainKeyboard(user.id) });
    }
    entity.telegramOwnerId = String(user.id);
    entity.telegramChatId = String(chatId || user.id);
    delete entity.telegramClaim;
    save();
    awardReferralForOwner(user.id);
    notifySupervisors(`تم ربط مكتب «${publicView(entity).name}» بحساب مالكه في تلغرام عبر رابط الربط الخاص.`);
    return botReply(update, `تم ربط مكتب «${publicView(entity).name}» بحسابك في تلغرام ✅\nافتح لوحتك من زر مكتبي هنا، وتابع حجوزاتك وعدل بياناتك بدون تسجيل من جديد.`, { replyMarkup: ownerKeyboard(entity) });
  }
  function referralRecord(userId) {
    const id = String(userId || '');
    if (!id) return null;
    const byUser = telegramState.referrals.byUser;
    const byCode = telegramState.referrals.byCode;
    let rec = byUser[id];
    if (!rec) {
      let code = '';
      do { code = 'R' + crypto.randomBytes(4).toString('hex').toUpperCase(); } while (byCode[code]);
      rec = { code, points: 0, count: 0, referredBy: '', referralAwarded: false, referredUsers: [] };
      byUser[id] = rec;
      byCode[code] = id;
      saveTelegramState();
    }
    if (!rec.code) { rec.code = 'R' + crypto.randomBytes(4).toString('hex').toUpperCase(); byCode[rec.code] = id; }
    if (!Array.isArray(rec.referredUsers)) rec.referredUsers = [];
    return rec;
  }
  function recordReferralFromStart(userId, code) {
    const id = String(userId || '');
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!id || !/^R[0-9A-F]{6,}$/.test(cleanCode)) return false;
    const referrerId = String(telegramState.referrals.byCode[cleanCode] || '');
    if (!referrerId || referrerId === id) return false;
    const rec = referralRecord(id);
    if (!rec || rec.referredBy) return false;
    rec.referredBy = referrerId;
    saveTelegramState();
    return true;
  }
  function awardReferralForOwner(ownerTelegramId) {
    const ownerId = String(ownerTelegramId || '');
    if (!ownerId) return false;
    const referred = telegramState.referrals.byUser[ownerId];
    if (!referred || !referred.referredBy || referred.referralAwarded) return false;
    const referrerId = String(referred.referredBy);
    const referrer = referralRecord(referrerId);
    if (!referrer) return false;
    referred.referralAwarded = true;
    referred.referralAwardedAt = new Date(subNowMs()).toISOString();
    referrer.points = (Number(referrer.points) || 0) + REFERRAL_POINTS;
    referrer.count = (Number(referrer.count) || 0) + 1;
    if (!referrer.referredUsers.includes(ownerId)) referrer.referredUsers.push(ownerId);
    saveTelegramState();
    try { botSend(referrerId, `عندك إحالة جديدة معتمدة في حجز 🎁\nأضيفت لك ${REFERRAL_POINTS} نقطة.\nنقاطك الآن: ${referrer.points} نقطة · إحالات معتمدة: ${referrer.count}`, { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('نقاطي والإحالة', 'referral_panel')]]) }); } catch { /* best effort */ }
    return true;
  }
  async function sendReferralPanel(update) {
    const user = updateUser(update);
    const rec = referralRecord(user.id);
    const link = botUsername ? `https://t.me/${botUsername}?start=${rec.code}` : '';
    const lines = [
      'نقاطي والإحالة في حجز 🎁',
      `نقاطك: ${Number(rec.points) || 0} نقطة`,
      `إحالات معتمدة: ${Number(rec.count) || 0}`,
      `كود إحالتك: ${rec.code}`,
    ];
    if (link) lines.push(`رابط إحالتك: ${link}`);
    lines.push(`كل إحالة معتمدة = ${REFERRAL_POINTS} نقطة. تُحتسب النقاط عند اعتماد مكتب جديد سجّل عبر رابطك.`);
    const rows = [];
    if (ownerEntityFor(user.id, user.id)) rows.push([tg.callbackButton('مكتبي', 'owner_panel')]);
    rows.push([tg.callbackButton('الرئيسية', 'customer_home')]);
    return botReply(update, lines.join('\n'), { replyMarkup: tg.inlineKeyboard(rows) });
  }
  const botEnabled = () => !!telegramToken || hasCustomTelegramClient || !!(telegramClient && telegramClient.configured);
  const updateUser = (u) => (u && u.message && u.message.from) || (u && u.callback_query && u.callback_query.from) || {};
  const updateChatId = (u) => {
    try {
      return (u.message && u.message.chat && u.message.chat.id)
        || (u.callback_query && u.callback_query.message && u.callback_query.message.chat && u.callback_query.message.chat.id)
        || (u.callback_query && u.callback_query.from && u.callback_query.from.id)
        || (u.message && u.message.from && u.message.from.id) || null;
    } catch { return null; }
  };
  async function botSend(chatId, text, opts = {}) {
    if (!chatId) return false;
    try { await telegramClient.sendMessage(chatId, text, opts); return true; }
    catch (err) {
      console.error('telegram sendMessage failed:', err && err.description ? err.description : (err && err.message) || err);
      if (opts && opts.replyMarkup) {
        try { await telegramClient.sendMessage(chatId, text, {}); return true; }
        catch (err2) { console.error('telegram sendMessage retry failed:', err2 && err2.description ? err2.description : (err2 && err2.message) || err2); return false; }
      }
      return false;
    }
  }
  async function botEdit(chatId, messageId, text, opts = {}) {
    if (!chatId || !messageId || !telegramClient.editMessageText) return false;
    try { await telegramClient.editMessageText(chatId, messageId, text, opts); return true; }
    catch (err) { console.error('telegram editMessageText failed:', err && err.description ? err.description : (err && err.message) || err); return false; }
  }
  async function botAnswer(id, text) {
    if (!id || !telegramClient.answerCallbackQuery) return;
    try { await telegramClient.answerCallbackQuery(id, text); } catch { /* ignore */ }
  }
  async function botReply(update, text, opts = {}) {
    const cb = update && update.callback_query;
    const chatId = updateChatId(update);
    if (cb && cb.message && cb.message.message_id) {
      if (await botEdit(chatId, cb.message.message_id, text, opts)) return true;
    }
    return botSend(chatId, text, opts);
  }
  const shortDate = (iso) => String(iso || '').slice(0, 10);
  const BOOKING_STATUS_AR = { pending: 'بانتظار التأكيد', confirmed: 'مؤكد', completed: 'تم', noshow: 'لم يحضر', cancelled: 'ملغي' };
  const bookingLine = (b) => `#${b.no || ''} ${b.serviceName || 'خدمة'} · ${b.date || ''} ${B.timeLabel(Number(b.start) || 0, 'ar')} · ${BOOKING_STATUS_AR[b.status] || b.status || ''}${b.customer && b.customer.name ? ' · ' + b.customer.name : ''}`;
  const moneyLabel = (settings, amount) => `${Number(amount) || 0} ${settings.currency || 'YER'}`;
  const canWebApp = (url) => typeof url === 'string' && url.startsWith('https://');
  const homeAbs = () => absUrl(null, '/');
  const officeAbs = (entity) => absUrl(null, '/m/' + entity.publicCode);
  const pageAbs = (entity) => absUrl(null, '/e/' + entity.slug);
  const adminAbs = (entity) => absUrl(null, '/e/' + entity.slug + '/admin');
  function ownerEntityFor(userId, chatId) {
    return entityByTelegramOwner(userId) || entityByTelegramOwner(chatId)
      || db.entities.find((e) => String(e.telegramChatId || '') === String(chatId || '')) || null;
  }
  function ownerStore(entity) { try { return storeFor(entity); } catch { return null; } }
  function subscriptionText(entity) {
    const v = subscriptionView(entity);
    let s = v.label;
    if (v.endsAt) s += ` · ينتهي ${shortDate(v.endsAt)}`;
    if (v.daysLeft != null) s += ` · باقي ${v.daysLeft} يوم`;
    if (v.paymentReview === 'pending') s += ' · بانتظار مراجعة الدفع';
    return s;
  }
  function mainKeyboard(userId) {
    const rows = [];
    const home = homeAbs();
    if (canWebApp(home)) rows.push([tg.webAppButton('احجز الآن', home)]);
    rows.push([tg.callbackButton('حجوزاتي', 'customer_bookings'), tg.callbackButton('الأقسام', 'customer_sections')]);
    rows.push([tg.callbackButton('نقاطي والإحالة 🎁', 'referral_panel')]);
    const owned = ownerEntityFor(userId, userId);
    if (owned) rows.push([tg.callbackButton('📋 مكتبي: ' + String(publicView(owned).name || owned.slug).slice(0, 20), 'owner_panel')]);
    rows.push([tg.callbackButton('سجل مكتبك في حجز', 'register_office')]);
    if (isSupervisor(userId)) rows.push([tg.callbackButton('🛡️ لوحة المشرف', 'sup_menu')]);
    return tg.inlineKeyboard(rows);
  }
  async function sendMainMenu(update, intro) {
    const user = updateUser(update);
    const owned = ownerEntityFor(user.id, user.id);
    const ownedLine = owned ? `\nعندك مكتب مربوط بحسابك: «${publicView(owned).name}» — افتح لوحته من زر مكتبي.` : '';
    const text = (intro ? intro + '\n\n' : '') + 'أهلا بك في حجز\nاختر الجهة واحجز موعدك بدون تسجيل، أو افتح حجز كامل من زر احجز الآن.' + ownedLine;
    return botReply(update, text, { replyMarkup: mainKeyboard(user.id) });
  }
  async function sendCustomerBookings(update) {
    const user = updateUser(update);
    const uid = String(user.id || '');
    const found = [];
    if (uid) {
      for (const entity of sortedEntities()) {
        let store = null;
        try { store = storeFor(entity); } catch { continue; }
        for (const b of store.bookings || []) {
          if (String(b.telegramId || '') === uid) found.push({ entity, settings: store.settings, booking: b });
        }
      }
    }
    found.sort((x, y) => String(y.booking.date || '').localeCompare(String(x.booking.date || '')) || ((Number(y.booking.start) || 0) - (Number(x.booking.start) || 0)));
    if (!found.length) return botReply(update, 'ما عندك حجوزات مسجلة من تلغرام بعد.\nاحجز من زر احجز الآن وبيظهر حجزك هنا.', { replyMarkup: mainKeyboard(user.id) });
    const lines = found.slice(0, 10).map(({ entity, settings, booking }) => `${settings.name || entity.slug}\n${bookingLine(booking)}\n${absUrl(null, `/e/${entity.slug}/b/${booking.token}`)}`);
    return botReply(update, 'حجوزاتك من تلغرام:\n\n' + lines.join('\n\n'), { replyMarkup: mainKeyboard(user.id) });
  }
  async function sendSections(update) {
    const views = sortedEntities().filter((e) => e.status !== 'suspended' && subscriptionVisible(e)).map(publicView);
    const counts = {};
    for (const v of views) counts[v.section.title] = (counts[v.section.title] || 0) + 1;
    const lines = Object.keys(counts).map((k) => `${k}: ${counts[k]}`);
    const rows = [];
    const home = homeAbs();
    if (canWebApp(home)) rows.push([tg.webAppButton('شوف الجهات واحجز', home)]);
    rows.push([tg.callbackButton('حجوزاتي', 'customer_bookings')]);
    return botReply(update, 'أقسام حجز:\n' + (lines.length ? lines.join('\n') : 'ما في جهات ظاهرة ذلحين'), { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function sendOfficeDeepLink(update, code) {
    const entity = entityByPublicCode(String(code || ''));
    if (!entity || entity.status === 'suspended' || !subscriptionVisible(entity)) {
      return botReply(update, 'هذا المكتب غير متاح للزبائن ذلحين، أو الرابط غير صحيح.', { replyMarkup: mainKeyboard(updateUser(update).id) });
    }
    const store = ownerStore(entity);
    const name = store && store.settings ? store.settings.name : entity.slug;
    const rows = [];
    const url = officeAbs(entity);
    if (canWebApp(url)) rows.push([tg.webAppButton('احجز عند ' + name, url)]);
    rows.push([tg.callbackButton('حجوزاتي', 'customer_bookings')]);
    return botReply(update, `${name}\n${TYPE_LABELS[entity.type] || ''}\nافتح صفحة المكتب واحجز خدمتك بدون تسجيل.`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  function ownerKeyboard(entity) {
    const rows = [];
    const office = officeAbs(entity);
    if (canWebApp(office)) rows.push([tg.webAppButton('تطبيق مكتبي للزبائن', office)]);
    const admin = adminAbs(entity);
    if (canWebApp(admin)) rows.push([tg.webAppButton('لوحة الحجز الكاملة', admin)]);
    rows.push([tg.callbackButton('خدماتي', 'owner_services'), tg.callbackButton('خدمة جديدة', 'owner_add_service')]);
    rows.push([tg.callbackButton('آخر الحجوزات', 'owner_bookings'), tg.callbackButton('إعدادات المكتب', 'owner_settings')]);
    rows.push([tg.callbackButton('تخصيص المكتب 🎨', 'owner_custom'), tg.callbackButton('الإحالة والنقاط 🎁', 'referral_panel')]);
    rows.push([tg.callbackButton('رابط المكتب و QR', 'owner_app'), tg.callbackButton('الاشتراك', 'owner_subscription')]);
    rows.push([tg.callbackButton('🔑 كلمة مرور التطبيق', 'owner_password'), tg.callbackButton('الرئيسية', 'customer_home')]);
    return tg.inlineKeyboard(rows);
  }
  function sendOwnerPanel(update, entity) {
    const store = ownerStore(entity);
    const s = store ? store.settings : { name: entity.slug };
    const services = store ? store.sorted('services') : [];
    const bookings = store ? store.bookings : [];
    const pending = bookings.filter((b) => b.status === 'pending').length;
    const text = `${s.name || entity.slug}\n${TYPE_LABELS[entity.type] || ''} · ${subscriptionText(entity)}\nالخدمات: ${services.length} · الحجوزات الكلية: ${bookings.length} · بانتظار التأكيد: ${pending}\nرابط مكتبك المستقل: ${officeAbs(entity)}`;
    return botReply(update, text, { replyMarkup: ownerKeyboard(entity) });
  }
  function notifySupervisors(text, rows) {
    for (const id of supervisorIds) botSend(id, text, { replyMarkup: rows ? tg.inlineKeyboard(rows) : undefined });
  }
  const PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
  const appPassword = () => {
    const g = () => [...crypto.randomBytes(4)].map((b) => PW_ALPHABET[b % PW_ALPHABET.length]).join('');
    return `${g()}-${g()}-${g()}`;
  };
  // Issues a fresh readable app password for an office tenant store. The
  // plaintext is returned once (shown to the linked owner in the bot) and
  // only its hash is kept, exactly like every other dashboard password.
  function setOfficePassword(store) {
    const password = appPassword();
    store.db.auth = auth.hashPassword(password); // new salt signs every old session out
    store.db.setupDone = true;
    delete store.db.setupCode;
    store.save();
    return password;
  }
  async function notifyOfficeActivated(entity, intro, password) {
    const target = entity.telegramChatId || entity.telegramOwnerId;
    if (!target) return false;
    const rows = [];
    const office = officeAbs(entity);
    if (canWebApp(office)) rows.push([tg.webAppButton('تطبيق مكتبي', office)]);
    rows.push([tg.callbackButton('📋 مكتبي: ' + String(publicView(entity).name || entity.slug).slice(0, 20), 'owner_panel')]);
    const pwText = password ? `\nكلمة مرور لوحة تحكم تطبيقك: ${password}\nاحفظها: تدخل بها «لوحة الحجز الكاملة» من التطبيق أو من هنا، وتقدر تغيّرها من داخل اللوحة بعد الدخول. لوحتك هنا في تلغرام تشتغل بحسابك بلا كلمة سر.` : '';
    return botSend(target, `${intro || 'تم اعتماد مكتبك في حجز'}\nالحالة: ${subscriptionText(entity)}\nرابط تطبيق مكتبك المستقل: ${officeAbs(entity)}${pwText}\nافتح لوحتك من زر مكتبي هنا وتابع حجوزاتك وعدل بياناتك.`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  const digitsOnly = (v) => String(v || '').replace(/\D/g, '');
  const phoneKey = (v) => { let d = digitsOnly(v); if (d.startsWith('967')) d = d.slice(3); if (d.startsWith('0')) d = d.slice(1); return d; };
  const nameKey = (v) => clean(v, 120).toLowerCase();
  function pendingDuplicate(data) {
    const nk = nameKey(data.businessName);
    const pk = phoneKey(data.whatsapp);
    if (!nk && !pk) return null;
    return readJoinRequests().find((r) => (r.status === 'new' || r.status === 'reviewed') && ((nk && nameKey(r.businessName) === nk) || (pk && phoneKey(r.whatsapp) === pk))) || null;
  }
  function typeKeyboard() {
    const rows = [];
    for (let i = 0; CITY_TYPES.length > i; i += 2) rows.push(CITY_TYPES.slice(i, i + 2).map((t) => tg.callbackButton(TYPE_LABELS[t] || t, `reg_type:${t}`)));
    rows.push([tg.callbackButton('إلغاء', 'cancel_flow')]);
    return tg.inlineKeyboard(rows);
  }
  function notifySupervisorsNewRequest(item) {
    notifySupervisors(`طلب إضافة مكتب جديد في حجز\n${item.businessName} · ${TYPE_LABELS[item.type] || item.type}\n${item.city || ''} · واتساب ${item.whatsapp || ''}\nصاحب الطلب: ${item.requesterName || ''}\nالخدمات: ${item.services || ''}`, [[tg.callbackButton('اعتماد المكتب', 'sup_approve:' + item.id), tg.callbackButton('رفض', 'sup_reject:' + item.id)]]);
  }
  async function startRegistration(update) {
    const user = updateUser(update);
    const chatId = updateChatId(update);
    const nameHint = [user.first_name, user.last_name].filter(Boolean).join(' ');
    setConv(convKey(chatId, user.id), { kind: 'register', step: 'businessName', data: { requesterName: nameHint } });
    return botReply(update, 'تسجيل مكتب جديد في حجز\nاكتب اسم المكتب أو الجهة:', { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('إلغاء', 'cancel_flow')]]) });
  }
  async function finalizeRegistration(update, data) {
    const user = updateUser(update);
    const chatId = updateChatId(update);
    const key = convKey(chatId, user.id);
    const checked = validateJoinRequest(data);
    if (checked.error) {
      setConv(key, { kind: 'register', step: 'businessName', data: { requesterName: data.requesterName || '' } });
      return botReply(update, 'تعذر إكمال التسجيل: ' + checked.error + '\nاكتب اسم المكتب من جديد:');
    }
    if (pendingDuplicate(checked.value)) {
      setConv(key, null);
      return botReply(update, 'عندنا طلب معلق بنفس اسم المكتب أو رقم الواتساب، وبيتم مراجعته من المشرف. ما سوينا طلب ثاني.', { replyMarkup: mainKeyboard(user.id) });
    }
    const list = readJoinRequests();
    const item = {
      id: crypto.randomBytes(8).toString('hex'),
      ...checked.value,
      source: 'telegram',
      publicCode: generatePublicCode(),
      telegramOwnerId: String(user.id),
      telegramChatId: String(chatId),
      status: 'new',
      createdAt: new Date(subNowMs()).toISOString(),
    };
    list.push(item);
    saveJoinRequests(list);
    setConv(key, null);
    notifySupervisorsNewRequest(item);
    return botReply(update, `تم استلام طلب مكتبك «${item.businessName}» وهو بانتظار اعتماد المشرف.\nرابط تطبيق مكتبك المستقل بيجهز: ${absUrl(null, '/m/' + item.publicCode)}\nما يظهر للزبائن إلا بعد الاعتماد.`, { replyMarkup: mainKeyboard(user.id) });
  }
  const COLOR_PRESETS = [
    { label: 'البترولي الرسمي', color: '#0E515A', color2: '#1B7F89' },
    { label: 'العنابي والبنفسجي', color: '#7B1E3B', color2: '#7C3AED' },
    { label: 'الأزرق', color: '#1D4ED8', color2: '#0284C7' },
    { label: 'الأخضر', color: '#15803D', color2: '#16A34A' },
    { label: 'الأسود والذهبي', color: '#111827', color2: '#CA8A04' },
    { label: 'الوردي', color: '#BE185D', color2: '#EC4899' },
    { label: 'البرتقالي القديم', color: '#C2451E', color2: '#E4572E' },
  ];
  function onOff(v) { return v === false ? 'مخفي' : 'مفعّل ✓'; }
  function sendOwnerCustom(update, entity, store) {
    const s = store.settings;
    const rows = [
      [tg.callbackButton('تغيير الشعار 🖼', 'cust_logo'), tg.callbackButton('تغيير الصورة', 'cust_cover')],
      [tg.callbackButton('حذف الشعار 🗑', 'cust_del_logo'), tg.callbackButton('حذف الصورة 🗑', 'cust_del_cover')],
      [tg.callbackButton('ألوان المكتب 🎨', 'cust_colors'), tg.callbackButton('شريط الإعلان 📣', 'cust_announce')],
      [tg.callbackButton(`البحث: ${onOff(s.showSearch)}`, 'cust_tog_search'), tg.callbackButton(`الأقسام: ${onOff(s.showSections)}`, 'cust_tog_sections')],
      [tg.callbackButton(`الاتصال: ${onOff(s.showContact)}`, 'cust_tog_contact')],
      [tg.callbackButton('استعادة الافتراضي ♻️', 'cust_restore'), tg.callbackButton('إعدادات المكتب', 'owner_settings')],
      [tg.callbackButton('مكتبي', 'owner_panel')],
    ];
    return botReply(update, `تخصيص المكتب\nالشعار: ${s.logo ? 'موجود ✓' : 'غير موجود'}\nالصورة (الغلاف): ${s.cover ? 'موجودة ✓' : 'غير موجودة'}\nالألوان: الأساسي ${s.color || '#0E515A'} · الثاني ${s.color2 || '#1B7F89'}\nشريط الإعلان: ${s.announcement || 'فارغ'}\nالبحث في الخدمات: ${onOff(s.showSearch)}\nأقسام المعلومات: ${onOff(s.showSections)}\nأزرار الاتصال: ${onOff(s.showContact)}\n\nأرسل صورة بعد اختيار تغيير الشعار أو الصورة وبتتحدث فورا في صفحة مكتبك.`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  function sendOwnerColors(update, entity, store) {
    const s = store.settings;
    const rows = COLOR_PRESETS.map((pr, i) => [tg.callbackButton(`${pr.label} · ${pr.color}/${pr.color2}`, 'cust_color_' + i)]);
    rows.push([tg.callbackButton('لون مخصص برقم (#RRGGBB)', 'cust_color_custom')]);
    rows.push([tg.callbackButton('رجوع للتخصيص', 'cust_back')]);
    return botReply(update, `ألوان المكتب 🎨\nالحالية: الأساسي ${s.color || ''} · الثاني ${s.color2 || ''}\nاختر مزيج جاهز أو اكتب لونك.`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function handleOwnerPhoto(update) {
    const user = updateUser(update);
    const chatId = updateChatId(update);
    const key = convKey(chatId, user.id);
    const entity = ownerEntityFor(user.id, chatId);
    if (!entity) return botReply(update, 'حسابك هذا غير مربوط بمكتب معتمد في حجز بعد.', { replyMarkup: mainKeyboard(user.id) });
    const conv = getConv(key);
    if (!conv || conv.kind !== 'owner_photo' || !['logo', 'cover'].includes(conv.field)) {
      return botReply(update, 'اختر أولا من «تخصيص المكتب» تغيير الشعار أو تغيير الصورة، ثم أرسل الصورة هنا.', { replyMarkup: ownerKeyboard(entity) });
    }
    const store = ownerStore(entity);
    if (!store) { setConv(key, null); return botReply(update, 'تعذر فتح بيانات المكتب ذلحين.'); }
    if (!telegramClient.downloadFile) {
      setConv(key, null);
      return botReply(update, 'رفع الصور من تلغرام غير متاح ذلحين. تقدر ترفع الشعار والصورة من لوحة الحجز في المتصفح.', { replyMarkup: ownerKeyboard(entity) });
    }
    const photos = (update.message && update.message.photo) || [];
    const photo = photos[photos.length - 1];
    if (!photo || !photo.file_id) return botReply(update, 'أرسل الصورة كصورة (مو كملف) لو سمحت:');
    try {
      const file = await telegramClient.downloadFile(photo.file_id);
      if (!file || !file.buffer || !file.buffer.length) throw new Error('empty_file');
      if (file.buffer.length > 4 * 1024 * 1024) {
        setConv(key, null);
        return botReply(update, 'الصورة كبيرة جدا، اختصر حجمها أو ارفعها من لوحة الحجز في المتصفح.', { replyMarkup: ownerKeyboard(entity) });
      }
      const extMap = { jpg: 'jpg', jpeg: 'jpg', png: 'png', webp: 'webp' };
      const ext = extMap[String(file.ext || '').toLowerCase()] || (file.mimeType === 'image/png' ? 'png' : file.mimeType === 'image/webp' ? 'webp' : 'jpg');
      const name = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(store.uploadsDir, name), file.buffer);
      const before = store.settings[conv.field];
      const patch = {};
      patch[conv.field] = `/uploads/${name}`;
      store.updateSettings(patch);
      if (before) store.removeUploadIfUnused(before);
      setConv(key, null);
      await botSend(chatId, conv.field === 'logo' ? 'تم حفظ شعار مكتبك الجديد. يظهر في صفحة مكتبك وقائمته في حجز.' : 'تم حفظ صورة مكتبك الجديدة. تظهر في أعلى صفحة مكتبك.');
      return sendOwnerCustom(update, entity, store);
    } catch (err) {
      console.error('telegram photo download failed:', err && err.message ? err.message : err);
      setConv(key, null);
      return botReply(update, 'تعذر استلام الصورة ذلحين. حاول مرة ثانية، أو ارفعها من لوحة الحجز في المتصفح.', { replyMarkup: ownerKeyboard(entity) });
    }
  }
  async function handleConversation(update, conv) {
    const user = updateUser(update);
    const chatId = updateChatId(update);
    const key = convKey(chatId, user.id);
    const text = clean(update.message ? update.message.text : '', 600);
    if (conv.kind === 'register') {
      const data = { ...(conv.data || {}) };
      if (conv.step === 'businessName') {
        if (2 > text.length) return botReply(update, 'اكتب اسم المكتب لو سمحت:');
        data.businessName = text; conv.step = 'type'; conv.data = data; setConv(key, conv);
        return botReply(update, 'اختر نوع المكتب:', { replyMarkup: typeKeyboard() });
      }
      if (conv.step === 'type') {
        const type = normalizeEntityType(text) || CITY_TYPES.find((t) => TYPE_LABELS[t] === text) || null;
        if (!type) return botReply(update, 'اختر نوع المكتب من الأزرار:', { replyMarkup: typeKeyboard() });
        data.type = type; conv.step = 'city'; conv.data = data; setConv(key, conv);
        return botReply(update, 'اكتب المدينة أو العنوان:');
      }
      if (conv.step === 'city') {
        if (2 > text.length) return botReply(update, 'اكتب المدينة أو العنوان لو سمحت:');
        data.city = text; conv.step = 'whatsapp'; conv.data = data; setConv(key, conv);
        return botReply(update, 'اكتب رقم واتساب للتواصل:');
      }
      if (conv.step === 'whatsapp') {
        const whatsapp = text.replace(/[\s()-]/g, '');
        if (!/^\+?\d{8,15}$/.test(whatsapp)) return botReply(update, 'اكتب رقم واتساب صحيح للتواصل:');
        data.whatsapp = whatsapp; conv.step = 'requesterName'; conv.data = data; setConv(key, conv);
        return botReply(update, 'اكتب اسم صاحب الطلب، أو أرسل - لاستخدام اسمك من تلغرام:');
      }
      if (conv.step === 'requesterName') {
        data.requesterName = text === '-' ? (data.requesterName || [user.first_name, user.last_name].filter(Boolean).join(' ')) : text;
        if (2 > String(data.requesterName || '').length) return botReply(update, 'اكتب اسم صاحب الطلب لو سمحت:');
        conv.step = 'services'; conv.data = data; setConv(key, conv);
        return botReply(update, 'اكتب نبذة مختصرة عن الخدمات:');
      }
      if (conv.step === 'services') {
        if (3 > text.length) return botReply(update, 'اكتب نبذة مختصرة عن الخدمات:');
        data.services = text; conv.step = 'notes'; conv.data = data; setConv(key, conv);
        return botReply(update, 'ملاحظات اختيارية؟ اكتبها أو أرسل - بدون ملاحظات:');
      }
      data.notes = text === '-' ? '' : text;
      return finalizeRegistration(update, data);
    }
    const entity = conv.entityId ? byId(conv.entityId) : ownerEntityFor(user.id, chatId);
    if (!entity || String(entity.telegramOwnerId || '') !== String(user.id) && String(entity.telegramChatId || '') !== String(chatId) && String(entity.telegramOwnerId || '') !== String(chatId)) {
      setConv(key, null);
      return botReply(update, 'هذه اللوحة مربوطة بمكتب آخر أو انتهت جلستها. افتح مكتبي من جديد.', { replyMarkup: mainKeyboard(user.id) });
    }
    const store = ownerStore(entity);
    if (!store) { setConv(key, null); return botReply(update, 'تعذر فتح بيانات المكتب ذلحين.'); }
    if (conv.kind === 'owner_photo') {
      return botReply(update, conv.field === 'cover' ? 'أرسل صورة المكتب (الغلاف) الآن كصورة:' : 'أرسل شعار المكتب الآن كصورة:');
    }
    if (conv.kind === 'owner_color_custom') {
      const hexes = text.match(/#[0-9a-fA-F]{6}/g) || [];
      if (!hexes.length) return botReply(update, 'اكتب اللون بصيغة #RRGGBB مثل #0E515A أو لونين مفصولين بفاصلة: #0E515A,#1B7F89');
      const patch = { color: hexes[0].toUpperCase() };
      if (hexes[1]) patch.color2 = hexes[1].toUpperCase();
      store.updateSettings(patch);
      setConv(key, null);
      await botSend(chatId, 'تم حفظ ألوان مكتبك.');
      return sendOwnerCustom(update, entity, store);
    }
    if (conv.kind === 'owner_service_price' || conv.kind === 'owner_service_duration') {
      const svc = store.get('services', conv.serviceId);
      if (!svc) { setConv(key, null); return botReply(update, 'هذه الخدمة غير موجودة في مكتبك.'); }
      if (conv.kind === 'owner_service_price') {
        const n = Number(text.replace(/[^\d.]/g, ''));
        if (!Number.isFinite(n) || 0 > n || n > 1e9) return botReply(update, 'اكتب السعر رقما صحيحا:');
        store.update('services', svc.id, { price: Math.round(n * 100) / 100 });
        setConv(key, null);
        await botSend(chatId, 'تم حفظ سعر الخدمة.');
        return sendServiceEdit(update, entity, store, store.get('services', svc.id));
      }
      const mins = Number(text.replace(/[^\d]/g, ''));
      if (!Number.isInteger(mins) || 5 > mins || mins > 1440) return botReply(update, 'اكتب المدة بالدقائق بين 5 و 1440:');
      store.update('services', svc.id, { duration: mins });
      setConv(key, null);
      await botSend(chatId, 'تم حفظ مدة الخدمة.');
      return sendServiceEdit(update, entity, store, store.get('services', svc.id));
    }
    if (conv.kind === 'owner_add_service') {
      const data = { ...(conv.data || {}) };
      if (conv.step === 'name') {
        if (2 > text.length) return botReply(update, 'اكتب اسم الخدمة:');
        data.name = text; conv.step = 'price'; conv.data = data; setConv(key, conv);
        return botReply(update, 'اكتب سعر الخدمة رقما:');
      }
      if (conv.step === 'price') {
        const n = Number(text.replace(/[^\d.]/g, ''));
        if (!Number.isFinite(n) || 0 > n || n > 1e9) return botReply(update, 'اكتب سعر الخدمة رقما صحيحا:');
        data.price = Math.round(n * 100) / 100; conv.step = 'duration'; conv.data = data; setConv(key, conv);
        return botReply(update, 'اكتب مدة الخدمة بالدقائق:');
      }
      const mins = Number(text.replace(/[^\d]/g, ''));
      if (!Number.isInteger(mins) || 5 > mins || mins > 1440) return botReply(update, 'اكتب المدة بالدقائق بين 5 و 1440:');
      const created = store.add('services', { name: data.name, description: '', emoji: '✨', duration: mins, buffer: 0, price: data.price || 0, active: true, staffIds: [] });
      setConv(key, null);
      await botSend(chatId, `تمت إضافة الخدمة «${created.name}» إلى مكتبك.`);
      return sendServiceEdit(update, entity, store, created);
    }
    if (conv.kind === 'owner_setting') {
      const field = conv.field;
      if (field === 'name' && 2 > text.length) return botReply(update, 'اكتب اسم المكتب:');
      if (field === 'address' && 2 > text.length) return botReply(update, 'اكتب العنوان:');
      if (field === 'whatsapp' && !/^\+?\d{8,15}$/.test(text.replace(/[\s()-]/g, ''))) return botReply(update, 'اكتب رقم واتساب صحيح:');
      if (field === 'tagline' && text.length > 160) return botReply(update, 'النبذة طويلة، اختصرها:');
      if (field === 'announcement' && text.length > 200) return botReply(update, 'شريط الإعلان طويل، اختصره:');
      const patch = {};
      patch[field] = field === 'whatsapp' ? text.replace(/[^\d+]/g, '') : text;
      store.updateSettings(patch);
      setConv(key, null);
      await botSend(chatId, 'تم حفظ التعديل في بيانات مكتبك.');
      return sendOwnerSettings(update, entity, store);
    }
    setConv(key, null);
    return botReply(update, 'انتهت الجلسة. افتح مكتبي من جديد.', { replyMarkup: mainKeyboard(user.id) });
  }
  async function sendServiceEdit(update, entity, store, svc) {
    const rows = [
      [tg.callbackButton('السعر: ' + moneyLabel(store.settings, svc.price), 'svc_price:' + svc.id)],
      [tg.callbackButton('المدة: ' + (svc.duration || 30) + ' دقيقة', 'svc_duration:' + svc.id)],
      [tg.callbackButton(svc.active === false ? 'تفعيل الخدمة' : 'إيقاف الخدمة', 'svc_toggle:' + svc.id)],
      [tg.callbackButton('كل الخدمات', 'owner_services'), tg.callbackButton('مكتبي', 'owner_panel')],
    ];
    return botReply(update, `خدمة: ${svc.name}\nالسعر: ${moneyLabel(store.settings, svc.price)}\nالمدة: ${svc.duration || 30} دقيقة\nالحالة: ${svc.active === false ? 'متوقفة' : 'مفعلة'}`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  function sendOwnerSettings(update, entity, store) {
    const s = store.settings;
    const dayNames = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    const hoursText = (s.hours || []).map((h, i) => `${dayNames[i] || i}: ${h && h.open ? `${h.from} - ${h.to}` : 'مغلق'}`).join('\n');
    const rows = [
      [tg.callbackButton('الاسم', 'set_name'), tg.callbackButton('العنوان', 'set_address')],
      [tg.callbackButton('واتساب', 'set_whatsapp'), tg.callbackButton('النبذة', 'set_tagline')],
      [tg.callbackButton(s.acceptingBookings ? 'إيقاف استقبال الحجوزات' : 'تفعيل استقبال الحجوزات', 'set_toggle_accept')],
      [tg.callbackButton('كل الأيام 9ص - 8م', 'set_hours_all'), tg.callbackButton('الافتراضي 10ص - 8م', 'set_hours_default')],
      [tg.callbackButton('مكتبي', 'owner_panel')],
    ];
    return botReply(update, `إعدادات المكتب\nالاسم: ${s.name || ''}\nالعنوان: ${s.address || ''}\nواتساب: ${s.whatsapp || ''}\nالنبذة: ${s.tagline || ''}\nاستقبال الحجوزات: ${s.acceptingBookings ? 'مفعّل' : 'متوقف'}\n\nأوقات العمل:\n${hoursText}`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function sendOwnerApp(update, entity) {
    const store = ownerStore(entity);
    const name = store && store.settings ? store.settings.name : entity.slug;
    const visible = entity.status !== 'suspended' && subscriptionVisible(entity);
    const rows = [[tg.callbackButton('إرسال QR الرابط', 'owner_qr')]];
    const office = officeAbs(entity);
    if (canWebApp(office)) rows.push([tg.webAppButton('فتح تطبيق المكتب', office)]);
    const admin = adminAbs(entity);
    if (canWebApp(admin)) rows.push([tg.webAppButton('لوحة الحجز الكاملة', admin)]);
    rows.push([tg.callbackButton('مكتبي', 'owner_panel')]);
    return botReply(update, `تطبيق مكتبك المستقل\n${name}\nرابط المكتب: ${officeAbs(entity)}\nصفحة الحجز: ${pageAbs(entity)}\nالحالة: ${visible ? 'مفعّل للزبائن' : 'غير ظاهر للزبائن ذلحين'} · ${subscriptionText(entity)}\nأي تعديل تسويه هنا أو من لوحة الحجز يظهر فورا في نفس الرابط.`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function sendOwnerQr(update, entity) {
    const user = updateUser(update);
    const chatId = updateChatId(update);
    if (ensureOfficeFields(entity)) save();
    const store = ownerStore(entity);
    const name = store && store.settings ? store.settings.name : entity.slug;
    const url = officeAbs(entity);
    const visible = entity.status !== 'suspended' && subscriptionVisible(entity);
    try {
      const buf = await QRCode.toBuffer(url, { type: 'png', margin: 2, width: 720 });
      if (telegramClient.sendPhotoBuffer) {
        await telegramClient.sendPhotoBuffer(chatId, buf, { caption: `رابط تطبيق مكتب ${name} في حجز\n${url}${visible ? '' : '\nغير ظاهر للزبائن ذلحين: ' + subscriptionText(entity)}`, replyMarkup: ownerKeyboard(entity) });
        return true;
      }
    } catch { /* fall back to text */ }
    return sendOwnerApp(update, entity);
  }
  async function sendOwnerSubscription(update, entity) {
    const rows = [
      [tg.callbackButton('أرسلت التحويل، أبلغ المشرف', 'owner_paid')],
      [tg.callbackButton('مكتبي', 'owner_panel')],
    ];
    return botReply(update, `اشتراك مكتبك في حجز\nالحالة: ${subscriptionText(entity)}\nأول 14 يوم مجانًا بعد الاعتماد.\nبعدها الاشتراك 3000 ريال شهريًا.\nالتحويل عبر المحافظ برقم: 773201030\nبعد التحويل اضغط الزر تحت وبيوصل بلاغك للمشرف للمراجعة اليدوية. ما يتفعل شي تلقائيا.`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function handleOwnerCallback(update, data) {
    const user = updateUser(update);
    const chatId = updateChatId(update);
    const entity = ownerEntityFor(user.id, chatId);
    if (!entity) return botReply(update, 'حسابك هذا غير مربوط بمكتب معتمد في حجز بعد.', { replyMarkup: mainKeyboard(user.id) });
    const store = ownerStore(entity);
    if (!store) return botReply(update, 'تعذر فتح بيانات المكتب ذلحين.', { replyMarkup: mainKeyboard(user.id) });
    if (data === 'owner_panel') return sendOwnerPanel(update, entity);
    if (data === 'owner_custom') return sendOwnerCustom(update, entity, store);
    if (data.startsWith('cust_')) {
      const s = store.settings;
      if (data === 'cust_back') return sendOwnerCustom(update, entity, store);
      if (data === 'cust_logo') { setConv(convKey(chatId, user.id), { kind: 'owner_photo', entityId: entity.id, field: 'logo' }); return botReply(update, 'أرسل شعار المكتب الآن كصورة:\n', { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('إلغاء', 'cancel_flow')]]) }); }
      if (data === 'cust_cover') { setConv(convKey(chatId, user.id), { kind: 'owner_photo', entityId: entity.id, field: 'cover' }); return botReply(update, 'أرسل صورة المكتب (الغلاف) الآن كصورة:\n', { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('إلغاء', 'cancel_flow')]]) }); }
      if (data === 'cust_del_logo') { const before = s.logo; store.updateSettings({ logo: '' }); if (before) store.removeUploadIfUnused(before); await botSend(chatId, 'تم حذف شعار المكتب.'); return sendOwnerCustom(update, entity, store); }
      if (data === 'cust_del_cover') { const before = s.cover; store.updateSettings({ cover: '' }); if (before) store.removeUploadIfUnused(before); await botSend(chatId, 'تم حذف صورة المكتب.'); return sendOwnerCustom(update, entity, store); }
      if (data === 'cust_colors') return sendOwnerColors(update, entity, store);
      if (data.startsWith('cust_color_') && data !== 'cust_color_custom') { const pr = COLOR_PRESETS[Number(data.slice('cust_color_'.length))]; if (!pr) return sendOwnerCustom(update, entity, store); store.updateSettings({ color: pr.color, color2: pr.color2 }); await botSend(chatId, `تم حفظ ألوان المكتب: ${pr.label}.`); return sendOwnerCustom(update, entity, store); }
      if (data === 'cust_color_custom') { setConv(convKey(chatId, user.id), { kind: 'owner_color_custom', entityId: entity.id }); return botReply(update, 'اكتب لونك بصيغة #RRGGBB، أو لونين مفصولين بفاصلة:\nمثال: #0E515A,#1B7F89'); }
      if (data === 'cust_announce') { setConv(convKey(chatId, user.id), { kind: 'owner_setting', entityId: entity.id, field: 'announcement' }); return botReply(update, 'اكتب شريط إعلان مكتبك (يظهر أعلى صفحة المكتب)، مثال: خصم 20% هذا الأسبوع'); }
      if (data === 'cust_tog_search') { store.updateSettings({ showSearch: s.showSearch === false }); await botSend(chatId, 'تم حفظ حالة البحث في الخدمات.'); return sendOwnerCustom(update, entity, store); }
      if (data === 'cust_tog_sections') { store.updateSettings({ showSections: s.showSections === false }); await botSend(chatId, 'تم حفظ حالة أقسام المعلومات.'); return sendOwnerCustom(update, entity, store); }
      if (data === 'cust_tog_contact') { store.updateSettings({ showContact: s.showContact === false }); await botSend(chatId, 'تم حفظ حالة أزرار الاتصال.'); return sendOwnerCustom(update, entity, store); }
      if (data === 'cust_restore') {
        store.updateSettings({ color: '#0E515A', color2: '#1B7F89', theme: 'fresh', font: 'cairo', announcement: '', showSearch: true, showSections: true, showContact: true });
        await botSend(chatId, 'تمت استعادة مظهر المكتب الافتراضي (الألوان والعرض). الشعار والصورة وبيانات المكتب كما هي.');
        return sendOwnerCustom(update, entity, store);
      }
      return sendOwnerCustom(update, entity, store);
    }
    if (data === 'owner_services') {
      const services = store.sorted('services');
      const lines = services.length ? services.slice(0, 20).map((s, i) => `${i + 1}. ${s.emoji || ''} ${s.name} · ${moneyLabel(store.settings, s.price)} · ${s.duration || 30} دقيقة${s.active === false ? ' · متوقفة' : ''}`).join('\n') : 'ما في خدمات بعد. أضف أول خدمة.';
      const rows = services.slice(0, 10).map((s) => [tg.callbackButton('تعديل: ' + String(s.name).slice(0, 24), 'svc_edit:' + s.id)]);
      rows.push([tg.callbackButton('خدمة جديدة', 'owner_add_service'), tg.callbackButton('مكتبي', 'owner_panel')]);
      return botReply(update, 'خدمات مكتبك:\n' + lines, { replyMarkup: tg.inlineKeyboard(rows) });
    }
    if (data === 'owner_add_service') {
      setConv(convKey(chatId, user.id), { kind: 'owner_add_service', step: 'name', entityId: entity.id, data: {} });
      return botReply(update, 'خدمة جديدة\nاكتب اسم الخدمة:', { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('إلغاء', 'cancel_flow')]]) });
    }
    if (data.startsWith('bk_confirm:') || data.startsWith('bk_reject:')) {
      const no = Number(data.slice(data.indexOf(':') + 1));
      const b = (store.bookings || []).find((x) => x.no === no);
      if (!b) return botReply(update, 'هذا الحجز غير موجود في حجوزات مكتبك.');
      if (b.status !== 'pending') return botReply(update, `الحجز #${b.no} حالته ذلحين: ${BOOKING_STATUS_AR[b.status] || b.status} — ما عاد يحتاج إجراء.`, { replyMarkup: ownerKeyboard(entity) });
      if (data.startsWith('bk_confirm:')) {
        store.updateBooking(b.id, { status: 'confirmed' });
        try { const app = appFor(entity); if (app.locals.confirmBooking) app.locals.confirmBooking(b.id, pageAbs(entity) + '/'); } catch { /* the customer notice must never undo the owner's action */ }
        const updated = store.getBooking(b.id) || b;
        return botReply(update, `تم تأكيد الحجز #${updated.no} ووصل العميلَ إشعار التأكيد.\n${bookingLine(updated)}`, { replyMarkup: ownerKeyboard(entity) });
      }
      store.updateBooking(b.id, { status: 'cancelled' });
      const updated = store.getBooking(b.id) || b;
      if (updated.telegramId) await notifyTelegram(updated.telegramId, 'تم رفض حجزك في ' + store.settings.name + '\n' + updated.serviceName + ' · ' + updated.date + ' ' + B.timeLabel(Number(updated.start) || 0, 'ar') + '\nلإدارة الحجز افتح: ' + absUrl(null, `/e/${entity.slug}/b/${updated.token}`));
      return botReply(update, `تم رفض الحجز #${updated.no} ووصل العميلَ إشعار الرفض.`, { replyMarkup: ownerKeyboard(entity) });
    }
    if (data === 'owner_bookings') {
      const list = [...(store.bookings || [])].slice(-10).reverse();
      const text = list.length ? 'آخر حجوزات مكتبك:\n' + list.map((b) => bookingLine(b) + (b.customer && b.customer.phone ? ` · ${b.customer.phone}` : '')).join('\n') : 'ما في حجوزات لهذا المكتب بعد.';
      const rows = [];
      const admin = adminAbs(entity);
      if (canWebApp(admin)) rows.push([tg.webAppButton('لوحة الحجز الكاملة', admin)]);
      for (const pb of list.filter((x) => x.status === 'pending').slice(0, 5)) rows.push([tg.callbackButton('✅ تأكيد #' + pb.no, 'bk_confirm:' + pb.no), tg.callbackButton('❌ رفض #' + pb.no, 'bk_reject:' + pb.no)]);
      rows.push([tg.callbackButton('مكتبي', 'owner_panel')]);
      return botReply(update, text, { replyMarkup: tg.inlineKeyboard(rows) });
    }
    if (data === 'owner_settings') return sendOwnerSettings(update, entity, store);
    if (data === 'owner_app') return sendOwnerApp(update, entity);
    if (data === 'owner_qr') return sendOwnerQr(update, entity);
    if (data === 'owner_subscription') return sendOwnerSubscription(update, entity);
    if (data === 'owner_password') {
      const password = setOfficePassword(store);
      return botReply(update, `كلمة مرور جديدة للوحة تحكم تطبيق مكتبك: ${password}\nاحفظها ذلحين — بتظهر هنا مرة واحدة فقط وما نقدر نرجعها لك بعدها، والكلمة القديمة توقفت. تدخل بها من «لوحة الحجز الكاملة» هنا أو من رابط تطبيقك، وتقدر تغيّرها من داخل اللوحة (الإعدادات) بعد الدخول.`, { replyMarkup: ownerKeyboard(entity) });
    }
    if (data === 'owner_paid') {
      ensureOfficeFields(entity);
      entity.subscription = { ...(entity.subscription || {}), paymentReview: 'pending', paymentReviewAt: new Date(subNowMs()).toISOString() };
      save();
      notifySupervisors(`بلاغ تحويل اشتراك من مكتب\n${publicView(entity).name}\nالحالة: ${subscriptionText(entity)}\nراجع التحويل ثم فعّل 30 يوم من هنا أو من لوحة المشرف.`, [[tg.callbackButton('تفعيل 30 يوم بعد المراجعة', 'sup_extend:' + entity.id)]]);
      return botReply(update, 'تم تسجيل بلاغ التحويل عند المشرف.\nما يتفعل الاشتراك إلا بعد مراجعة التحويل يدويا. شكرا لك.', { replyMarkup: ownerKeyboard(entity) });
    }
    if (data.startsWith('svc_edit:')) {
      const svc = store.get('services', data.slice('svc_edit:'.length));
      if (!svc) return botReply(update, 'هذه الخدمة غير موجودة في مكتبك.');
      return sendServiceEdit(update, entity, store, svc);
    }
    if (data.startsWith('svc_price:')) {
      const svc = store.get('services', data.slice('svc_price:'.length));
      if (!svc) return botReply(update, 'هذه الخدمة غير موجودة في مكتبك.');
      setConv(convKey(chatId, user.id), { kind: 'owner_service_price', entityId: entity.id, serviceId: svc.id });
      return botReply(update, 'اكتب السعر الجديد رقما، مثال: 5000');
    }
    if (data.startsWith('svc_duration:')) {
      const svc = store.get('services', data.slice('svc_duration:'.length));
      if (!svc) return botReply(update, 'هذه الخدمة غير موجودة في مكتبك.');
      setConv(convKey(chatId, user.id), { kind: 'owner_service_duration', entityId: entity.id, serviceId: svc.id });
      return botReply(update, 'اكتب المدة الجديدة بالدقائق:');
    }
    if (data.startsWith('svc_toggle:')) {
      const svc = store.get('services', data.slice('svc_toggle:'.length));
      if (!svc) return botReply(update, 'هذه الخدمة غير موجودة في مكتبك.');
      const next = store.update('services', svc.id, { active: svc.active === false });
      await botSend(chatId, next && next.active === false ? 'تم إيقاف الخدمة.' : 'تم تفعيل الخدمة.');
      return sendServiceEdit(update, entity, store, store.get('services', svc.id));
    }
    if (data.startsWith('set_')) {
      if (data === 'set_toggle_accept') {
        store.updateSettings({ acceptingBookings: !store.settings.acceptingBookings });
        await botSend(chatId, 'تم حفظ حالة استقبال الحجوزات.');
        return sendOwnerSettings(update, entity, store);
      }
      if (data === 'set_hours_all') {
        store.updateSettings({ hours: Array.from({ length: 7 }, () => ({ open: true, from: '09:00', to: '20:00' })) });
        await botSend(chatId, 'تم ضبط أوقات العمل: كل الأيام 9ص - 8م.');
        return sendOwnerSettings(update, entity, store);
      }
      if (data === 'set_hours_default') {
        store.updateSettings({ hours: Array.from({ length: 7 }, (_, i) => ({ open: i !== 5, from: '10:00', to: '20:00' })) });
        await botSend(chatId, 'تم ضبط أوقات العمل الافتراضية.');
        return sendOwnerSettings(update, entity, store);
      }
      const prompts = { set_name: ['name', 'اكتب اسم المكتب الجديد:'], set_address: ['address', 'اكتب عنوان المكتب الجديد:'], set_whatsapp: ['whatsapp', 'اكتب رقم واتساب المكتب الجديد:'], set_tagline: ['tagline', 'اكتب نبذة المكتب الجديدة:'] };
      const picked = prompts[data];
      if (!picked) return sendOwnerSettings(update, entity, store);
      setConv(convKey(chatId, user.id), { kind: 'owner_setting', entityId: entity.id, field: picked[0] });
      return botReply(update, picked[1]);
    }
    return sendOwnerPanel(update, entity);
  }
  function supervisorStatsText() {
    const joins = readJoinRequests().filter((r) => r.status === 'new' || r.status === 'reviewed');
    const expiring = db.entities.filter((e) => { const v = subscriptionView(e); return (v.state === 'trial' || v.state === 'active') && v.daysLeft != null && 7 >= v.daysLeft; }).length;
    const expired = db.entities.filter((e) => subscriptionView(e).state === 'expired').length;
    const pendingPay = db.entities.filter((e) => e.subscription && e.subscription.paymentReview === 'pending').length;
    return `لوحة مشرف حجز\nالمكاتب الكلية: ${db.entities.length}\nطلبات بانتظار الاعتماد: ${joins.length}\nاشتراكات تنتهي خلال 7 أيام: ${expiring}\nاشتراكات منتهية: ${expired}\nبلاغات تحويل بانتظار المراجعة: ${pendingPay}`;
  }
  async function sendSupervisorMenu(update) {
    const rows = [
      [tg.callbackButton('طلبات الاعتماد', 'sup_joins'), tg.callbackButton('المكاتب', 'sup_offices')],
      [tg.callbackButton('الرئيسية', 'customer_home')],
    ];
    return botReply(update, supervisorStatsText(), { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function sendSupervisorJoins(update) {
    const pending = readJoinRequests().filter((r) => r.status === 'new' || r.status === 'reviewed').slice(-10).reverse();
    if (!pending.length) return botReply(update, 'ما في طلبات بانتظار الاعتماد ذلحين.\n\n' + supervisorStatsText(), { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('المكاتب', 'sup_offices'), tg.callbackButton('لوحة المشرف', 'sup_menu')]]) });
    const lines = pending.map((r) => `${r.businessName} · ${TYPE_LABELS[r.type] || r.type || ''}\n${r.city || ''} · واتساب ${r.whatsapp || ''} · من ${r.source === 'telegram' ? 'تلغرام' : 'الموقع'}\nالخدمات: ${r.services || ''}`);
    const rows = pending.map((r) => [tg.callbackButton('اعتماد: ' + String(r.businessName).slice(0, 18), 'sup_approve:' + r.id), tg.callbackButton('رفض', 'sup_reject:' + r.id)]);
    rows.push([tg.callbackButton('لوحة المشرف', 'sup_menu')]);
    return botReply(update, 'طلبات بانتظار الاعتماد:\n\n' + lines.join('\n\n'), { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function sendSupervisorOffices(update) {
    const list = sortedEntities().slice(0, 15);
    const lines = list.map((e) => `${publicView(e).name} · ${subscriptionText(e)}`);
    const rows = list.map((e) => [tg.callbackButton(String(publicView(e).name).slice(0, 26), 'sup_office:' + e.id)]);
    rows.push([tg.callbackButton('لوحة المشرف', 'sup_menu')]);
    return botReply(update, 'مكاتب حجز:\n' + (lines.length ? lines.join('\n') : 'ما في مكاتب بعد') + '\n\n' + supervisorStatsText(), { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function sendSupervisorOfficeDetail(update, entity) {
    const v = publicView(entity);
    const rows = [
      [tg.callbackButton('تفعيل 30 يوم بعد مراجعة الدفع', 'sup_extend:' + entity.id)],
      [tg.callbackButton(entity.status === 'suspended' ? 'تفعيل المكتب' : 'إيقاف المكتب', 'sup_toggle:' + entity.id)],
    ];
    const office = officeAbs(entity);
    if (canWebApp(office)) rows.push([tg.webAppButton('تطبيق المكتب', office)]);
    const admin = adminAbs(entity);
    if (canWebApp(admin)) rows.push([tg.webAppButton('لوحة الحجز الكاملة', admin)]);
    if (canWebApp(absUrl(null, '/admin'))) rows.push([tg.webAppButton('لوحة المالك المركزية', absUrl(null, '/admin'))]);
    const me = updateUser(update);
    if (entity.telegramOwnerId && String(entity.telegramOwnerId) === String(me.id)) rows.push([tg.callbackButton('📋 فتح لوحة المكتب كمالك', 'sup_open_owner:' + entity.id)]);
    else rows.push([tg.callbackButton('🔗 اربط هذا المكتب بحسابي كمالك', 'sup_link_self:' + entity.id)]);
    if (!entity.telegramOwnerId) rows.push([tg.callbackButton('🔗 رابط ربط المالك بتلغرام', 'sup_claim:' + entity.id)]);
    rows.push([tg.callbackButton('المكاتب', 'sup_offices'), tg.callbackButton('لوحة المشرف', 'sup_menu')]);
    return botReply(update, `${v.name}\n${v.typeLabel} · ${v.address || ''}\nالحالة: ${entity.status === 'suspended' ? 'موقوف' : 'مفعّل'} · ${subscriptionText(entity)}\nتلغرام مربوط: ${entity.telegramOwnerId ? 'نعم' : 'لا'}\nرابط تطبيق المكتب: ${officeAbs(entity)}\nصفحة الحجز: ${pageAbs(entity)}`, { replyMarkup: tg.inlineKeyboard(rows) });
  }
  async function provisionOfficeFromRequest(item) {
    if (item.convertedSlug) { const existing = bySlug(item.convertedSlug); if (existing) return existing; }
    let slug = '';
    do { slug = `office-${crypto.randomBytes(3).toString('hex')}`; } while (bySlug(slug) || RESERVED.has(slug));
    let id = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x');
    while (byId(id) || fs.existsSync(path.join(tenantsDir, id))) id = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x');
    const dir = path.join(tenantsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const store = new Store(dir);
    store.updateSettings({
      name: item.businessName,
      tagline: String(item.services || '').slice(0, 160),
      address: item.city || '',
      whatsapp: String(item.whatsapp || '').replace(/[^\d+]/g, ''),
      currency: 'YER', lang: 'ar', timezone: 'Asia/Aden', acceptingBookings: true,
    });
    const officePassword = setOfficePassword(store);
    try { loadSample(store, item.type, 'ar'); } catch { /* office still created */ }
    const entity = {
      id, slug, type: item.type, status: 'active', demo: false,
      createdAt: new Date(subNowMs()).toISOString(), sort: nextSort(),
      publicCode: item.publicCode || generatePublicCode(),
      telegramOwnerId: item.telegramOwnerId ? String(item.telegramOwnerId) : '',
      telegramChatId: item.telegramChatId ? String(item.telegramChatId) : '',
      subscription: {},
    };
    startTrial(entity);
    db.entities.push(entity);
    save();
    awardReferralForOwner(item.telegramOwnerId);
    item.status = 'converted';
    item.convertedSlug = slug;
    item.convertedAt = new Date(subNowMs()).toISOString();
    item.subscriptionStartedAt = entity.subscription.startedAt;
    try { appFor(entity); } catch { /* tenant app builds on first request */ }
    await notifyOfficeActivated(entity, null, officePassword);
    return entity;
  }
  async function handleSupervisorCallback(update, data) {
    const user = updateUser(update);
    if (!isSupervisor(user.id)) return botReply(update, 'هذه اللوحة للمشرف فقط.', { replyMarkup: mainKeyboard(user.id) });
    if (data === 'sup_menu') return sendSupervisorMenu(update);
    if (data === 'sup_joins') return sendSupervisorJoins(update);
    if (data === 'sup_offices') return sendSupervisorOffices(update);
    if (data.startsWith('sup_office:')) {
      const entity = byId(data.slice('sup_office:'.length));
      if (!entity) return botReply(update, 'المكتب غير موجود.');
      return sendSupervisorOfficeDetail(update, entity);
    }
    if (data.startsWith('sup_extend:')) {
      const entity = byId(data.slice('sup_extend:'.length));
      if (!entity) return botReply(update, 'المكتب غير موجود.');
      ensureOfficeFields(entity);
      const paidUntil = extendSubscription30(entity);
      save();
      await notifyOfficeActivated(entity, 'تم تفعيل اشتراك مكتبك في حجز لمدة 30 يوم بعد مراجعة التحويل. ينتهي ' + shortDate(paidUntil) + '.');
      return sendSupervisorOfficeDetail(update, entity);
    }
    if (data.startsWith('sup_toggle:')) {
      const entity = byId(data.slice('sup_toggle:'.length));
      if (!entity) return botReply(update, 'المكتب غير موجود.');
      entity.status = entity.status === 'suspended' ? 'active' : 'suspended';
      save();
      await notifyOfficeActivated(entity, entity.status === 'suspended' ? 'تم إيقاف مكتبك من لوحة مشرف حجز ذلحين. تواصل مع المشرف إذا تحب إعادة التفعيل.' : 'تم تفعيل مكتبك في حجز.');
      return sendSupervisorOfficeDetail(update, entity);
    }
    if (data.startsWith('sup_link_self:')) {
      const entity = byId(data.slice('sup_link_self:'.length));
      if (!entity) return botReply(update, 'المكتب غير موجود.');
      ensureOfficeFields(entity);
      entity.telegramOwnerId = String(user.id);
      entity.telegramChatId = String(updateChatId(update) || user.id);
      save();
      await notifyOfficeActivated(entity, 'تم ربط مكتب «' + publicView(entity).name + '» بحسابك في تلغرام.');
      return sendOwnerPanel(update, entity);
    }
    if (data.startsWith('sup_claim:')) {
      const entity = byId(data.slice('sup_claim:'.length));
      if (!entity) return botReply(update, 'المكتب غير موجود.');
      ensureOfficeFields(entity);
      if (entity.telegramOwnerId) return botReply(update, 'هذا المكتب مربوط بحساب تلغرام من قبل، ما يحتاج رابط ربط جديد.', { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('رجوع للمكتب', 'sup_office:' + entity.id)]]) });
      const claim = createTelegramClaim(entity);
      const warn = claim.url ? `\nرابط الربط (أرسله لمالك المكتب فقط، صالح حتى ${shortDate(claim.expiresAt)}):\n${claim.url}` : '\nرابط الربط غير متاح: اسم البوت غير مضبوط في الإعدادات.';
      return botReply(update, `رابط ربط «${publicView(entity).name}» بتلغرام مالكه جاهز.${warn}\nأول ما يفتحه المالك من تلغرامه، ينربط مكتبه بحسابه ويفتح لوحته من زر مكتبي مباشرة بدون تسجيل من جديد.`, { replyMarkup: tg.inlineKeyboard([[tg.callbackButton('رجوع للمكتب', 'sup_office:' + entity.id)], [tg.callbackButton('المكاتب', 'sup_offices')]]) });
    }
    if (data.startsWith('sup_open_owner:')) {
      const entity = byId(data.slice('sup_open_owner:'.length));
      if (!entity) return botReply(update, 'المكتب غير موجود.');
      return sendOwnerPanel(update, entity);
    }
    if (data.startsWith('sup_approve:')) {
      const requestId = data.slice('sup_approve:'.length);
      const list = readJoinRequests();
      const item = list.find((x) => x.id === requestId);
      if (!item || item.status === 'converted' || item.status === 'rejected') return botReply(update, 'هذا الطلب غير موجود أو تم حسمه من قبل.');
      const entity = await provisionOfficeFromRequest(item);
      saveJoinRequests(list);
      const approveRows = [];
      if (String(entity.telegramOwnerId || '') === String(user.id)) approveRows.push([tg.callbackButton('📋 مكتبي: ' + String(publicView(entity).name || entity.slug).slice(0, 20), 'owner_panel')]);
      await botSend(updateChatId(update), `تم اعتماد المكتب «${publicView(entity).name}» وبدأت تجربته المجانية 30 يوم.\nرابط تطبيق المكتب: ${officeAbs(entity)}`, approveRows.length ? { replyMarkup: tg.inlineKeyboard(approveRows) } : {});
      return sendSupervisorJoins(update);
    }
    if (data.startsWith('sup_reject:')) {
      const requestId = data.slice('sup_reject:'.length);
      const list = readJoinRequests();
      const item = list.find((x) => x.id === requestId);
      if (!item || item.status === 'converted') return botReply(update, 'هذا الطلب غير موجود أو تم اعتماده من قبل.');
      item.status = 'rejected';
      item.rejectedAt = new Date(subNowMs()).toISOString();
      saveJoinRequests(list);
      const target = item.telegramChatId || item.telegramOwnerId;
      if (target) botSend(target, `تم رفض طلب إضافة مكتبك «${item.businessName}» في حجز ذلحين.\nتقدر تتواصل معنا أو تعيد التقديم بعد تعديل البيانات.`, { replyMarkup: mainKeyboard(item.telegramOwnerId) });
      return sendSupervisorJoins(update);
    }
    return sendSupervisorMenu(update);
  }
  async function handleCallback(update) {
    const cb = update.callback_query || {};
    const user = cb.from || {};
    const chatId = updateChatId(update);
    const data = String(cb.data || '');
    await botAnswer(cb.id);
    if (data === 'cancel_flow') {
      setConv(convKey(chatId, user.id), null);
      return botReply(update, 'تم الإلغاء.', { replyMarkup: mainKeyboard(user.id) });
    }
    if (data === 'customer_home') return sendMainMenu(update);
    if (data === 'customer_bookings') return sendCustomerBookings(update);
    if (data === 'customer_sections') return sendSections(update);
    if (data === 'register_office') return startRegistration(update);
    if (data.startsWith('reg_type:')) {
      const key = convKey(chatId, user.id);
      const conv = getConv(key);
      if (!conv || conv.kind !== 'register') return botReply(update, 'افتح سجل مكتبك أولا ثم اختر النوع.', { replyMarkup: mainKeyboard(user.id) });
      const type = normalizeEntityType(data.slice('reg_type:'.length));
      if (!type) return botReply(update, 'اختر نوع المكتب من الأزرار:', { replyMarkup: typeKeyboard() });
      conv.data = { ...(conv.data || {}), type };
      conv.step = 'city';
      setConv(key, conv);
      return botReply(update, 'اكتب المدينة أو العنوان:');
    }
    if (data === 'referral_panel') return sendReferralPanel(update);
    if (data.startsWith('sup_')) return handleSupervisorCallback(update, data);
    if (data.startsWith('owner_') || data.startsWith('svc_') || data.startsWith('set_') || data.startsWith('cust_') || data.startsWith('bk_')) return handleOwnerCallback(update, data);
    return botReply(update, 'اختر من القائمة:', { replyMarkup: mainKeyboard(user.id) });
  }
  async function handleMessage(update) {
    const msg = update.message || {};
    const user = msg.from || {};
    const chatId = updateChatId(update);
    if (!chatId || !user.id) return;
    if (msg.chat && msg.chat.type && msg.chat.type !== 'private') return;
    if (Array.isArray(msg.photo) && msg.photo.length) return handleOwnerPhoto(update);
    const raw = String(msg.text || '').trim();
    const key = convKey(chatId, user.id);
    if (raw.startsWith('/start')) {
      setConv(key, null);
      const payload = raw.split(/\s+/)[1] || '';
      const lower = payload.toLowerCase();
      if (lower.startsWith('claim_')) return claimTelegramOffice(update, payload.slice('claim_'.length));
      if (lower.startsWith('office_') || lower.startsWith('office-')) return sendOfficeDeepLink(update, payload.slice('office_'.length));
      if (payload && entityByPublicCode(payload)) return sendOfficeDeepLink(update, payload);
      if (payload && recordReferralFromStart(user.id, payload)) return sendMainMenu(update, 'تم تسجيل إحالتك في حجز. إذا اعتمدنا مكتبا سجّل عبر رابطك، تُضاف للمحيل 50 نقطة.');
      return sendMainMenu(update);
    }
    if (raw === '/cancel') {
      setConv(key, null);
      return botReply(update, 'تم إلغاء الإجراء الحالي.', { replyMarkup: mainKeyboard(user.id) });
    }
    const conv = getConv(key);
    if (conv) return handleConversation(update, conv);
    if (raw === '/help') {
      return botReply(update, 'مساعدة حجز:\n- للزبائن: اضغط احجز الآن واختر الجهة والخدمة والموعد بدون تسجيل.\n- لأصحاب المكاتب: سجل مكتبك ثم تابع طلبك من نفس المحادثة بعد الاعتماد.\n- صاحب مكتب مربوط: أرسل /start واختر مكتبي.', { replyMarkup: mainKeyboard(user.id) });
    }
    return sendMainMenu(update, 'اختر من القائمة:');
  }
  async function handleTelegramUpdate(update) {
    if (!update || typeof update !== 'object') return;
    if (Number.isInteger(update.update_id)) {
      if (!Array.isArray(telegramState.processed)) telegramState.processed = [];
      if (telegramState.processed.includes(update.update_id)) return;
      telegramState.processed.push(update.update_id);
      if (telegramState.processed.length > 300) telegramState.processed = telegramState.processed.slice(-300);
      saveTelegramState();
    }
    if (update.callback_query) return handleCallback(update);
    if (update.message) return handleMessage(update);
  }
  app.post('/telegram/webhook', express.json({ limit: '1mb' }), async (req, res) => {
    const secret = req.get('x-telegram-bot-api-secret-token') || '';
    if (telegramWebhookSecret && secret !== telegramWebhookSecret) return res.status(401).json({ ok: false });
    try { await handleTelegramUpdate(req.body || {}); } catch (err) { console.error('telegram webhook:', err && err.message ? err.message : err); }
    return res.json({ ok: true });
  });
  app.post('/api/telegram/verify', express.json({ limit: '100kb' }), (req, res) => {
    const v = tg.validateInitData((req.body || {}).initData || '', telegramToken);
    if (!v) return res.status(401).json({ ok: false, error: 'invalid_init_data' });
    const entity = ownerEntityFor(v.user.id, v.user.id);
    return res.json({
      ok: true,
      user: { id: String(v.user.id), first_name: v.user.first_name || '', last_name: v.user.last_name || '', username: v.user.username || '' },
      supervisor: isSupervisor(v.user.id),
      office: entity ? { id: entity.id, slug: entity.slug, name: publicView(entity).name, subscription: subscriptionView(entity) } : null,
    });
  });
  app.get('/api/telegram/config', (req, res) => res.json({ enabled: botEnabled(), homeUrl: publicBaseUrl ? absUrl(req, '/') : null }));
  let telegramPollStopped = false;
  async function startTelegramTransport() {
    if (!botEnabled() || o.telegramPolling === false || o.telegramPollingEnabled === false) return;
    const webhookUrl = publicBaseUrl.startsWith('https://') ? publicBaseUrl + '/telegram/webhook' : '';
    if (webhookUrl && telegramClient.setWebhook) {
      try { await telegramClient.setWebhook(webhookUrl, telegramWebhookSecret || undefined); return; } catch { /* fall back to polling */ }
    }
    if (!telegramClient.getUpdates) return;
    while (!telegramPollStopped) {
      try {
        const updates = await telegramClient.getUpdates(telegramState.offset || 0, 30);
        if (Array.isArray(updates) && updates.length) {
          for (const u of updates) {
            try { await handleTelegramUpdate(u); } catch { /* keep polling */ }
            if (Number.isInteger(u.update_id)) telegramState.offset = Math.max(telegramState.offset || 0, u.update_id + 1);
          }
          saveTelegramState();
        }
      } catch {
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }
  if (botEnabled() && o.telegramPolling !== false && o.telegramPollingEnabled !== false) {
    startTelegramTransport().catch(() => {});
  }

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
    if (!['new', 'reviewed', 'converted', 'rejected'].includes(status)) return res.status(400).json({ error: 'invalid_status' });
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
        const entity = bySlug(slug);
        if (entity) {
          ensureOfficeFields(entity);
          if (item.publicCode) entity.publicCode = item.publicCode;
          if (item.telegramOwnerId) entity.telegramOwnerId = String(item.telegramOwnerId);
          if (item.telegramChatId) entity.telegramChatId = String(item.telegramChatId);
          if (!item.subscriptionStartedAt) { startTrial(entity); item.subscriptionStartedAt = entity.subscription.startedAt; }
          save();
          awardReferralForOwner(item.telegramOwnerId);
          const chatId = entity.telegramChatId || entity.telegramOwnerId;
          if (chatId) {
            const officeUrl = absUrl(req, '/m/' + entity.publicCode);
            const rows = [];
            if (canWebApp(officeUrl)) rows.push([tg.webAppButton('تطبيق مكتبي', officeUrl)]);
            rows.push([tg.callbackButton('📋 مكتبي: ' + String(publicView(entity).name || entity.slug).slice(0, 20), 'owner_panel')]);
            notifyTelegram(chatId, 'تم اعتماد مكتبك في حجز وبدأت تجربتك المجانية شهرا.\nرابط تطبيق مكتبك المستقل: ' + officeUrl + '\nللوحة الحجز الكاملة من التطبيق: افتح لوحتك من زر مكتبي هنا واضغط «🔑 كلمة مرور التطبيق» لاستلام كلمة المرور.\nافتح لوحتك من زر مكتبي هنا وتابع حجوزاتك وعدل بياناتك.', { replyMarkup: tg.inlineKeyboard(rows) });
          }
        }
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
    const entity = {
      id, slug, type, status: 'active', demo: false,
      createdAt: new Date().toISOString(), sort: nextSort(),
      publicCode: generatePublicCode(), subscription: { state: 'legacy_active' },
    };
    db.entities.push(entity);
    save();
    appFor(entity);
    return res.status(201).json(publicView(entity));
  });

  central.put('/entities/:id', (req, res) => {
    const entity = byId(req.params.id);
    if (!entity) return res.status(404).json({ error: 'not_found' });
    const b = req.body || {};
    if (b.subscriptionAction === 'extend30') {
      ensureOfficeFields(entity);
      const paidUntil = extendSubscription30(entity);
      save();
      return res.json({ ...publicView(entity), paidUntil });
    }
    if (b.subscriptionAction === 'startTrial') {
      ensureOfficeFields(entity);
      startTrial(entity);
      save();
      return res.json(publicView(entity));
    }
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

  central.post('/entities/:id/telegram-claim', (req, res) => {
    const entity = byId(req.params.id);
    if (!entity) return res.status(404).json({ error: 'not_found' });
    if (!botUsername) return res.status(503).json({ error: 'bot_not_configured' });
    ensureOfficeFields(entity);
    if (entity.telegramOwnerId) return res.status(409).json({ error: 'already_linked' });
    const claim = createTelegramClaim(entity);
    return res.json({ ok: true, url: claim.url, expiresAt: claim.expiresAt });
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

  app.locals.unified = { db, bySlug, byId, appFor, ensureOfficeFields, createTelegramClaim };
  app.locals.telegram = { client: telegramClient, handleUpdate: handleTelegramUpdate, isSupervisor, supervisorIds: [...supervisorIds], enabled: botEnabled() };
  app.locals.flushAll = () => {
    for (const tenantApp of apps.values()) if (tenantApp.locals.store.flushStats) tenantApp.locals.store.flushStats();
    try { saveTelegramState(); } catch { /* ignore */ }
  };
  return app;
}

module.exports = { createUnifiedApp, SECTIONS, TYPE_LABELS };
