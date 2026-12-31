'use strict';

const A = require('./availability');
const { strings } = require('./i18n');

const STATUSES = ['pending', 'confirmed', 'completed', 'noshow', 'cancelled'];

function round2(n) {
  return Math.round(n * 100) / 100;
}

const PREFIX_SYMBOLS = ['$', '€', '£', '¥', '₹', '₺', 'R$', 'US$', 'C$', 'A$'];
function formatMoney(amount, currency) {
  const n = round2(Number(amount) || 0);
  const str = Number.isInteger(n) ? String(n) : n.toFixed(2);
  if (!currency) return str;
  return PREFIX_SYMBOLS.includes(currency) ? `${currency}${str}` : `${str} ${currency}`;
}

const clean = (v, max = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// ---------- labels ----------
function dateLabel(date, lang, opts = { weekday: 'long', day: 'numeric', month: 'long' }) {
  try {
    return new Intl.DateTimeFormat(lang, { ...opts, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  } catch {
    return date;
  }
}

function timeLabel(minutes, lang) {
  const d = new Date(Date.UTC(2024, 0, 1, Math.floor(minutes / 60), minutes % 60));
  try {
    return new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(d);
  } catch {
    return A.fmtTime(minutes);
  }
}

function durationLabel(min, t) {
  if (min >= 1440 && min % 1440 === 0) return `${min / 1440} ${t.dayUnit || 'day'}`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} ${t.min}`;
  return m ? `${h} ${t.hr} ${m} ${t.min}` : `${h} ${t.hr}`;
}

// ---------- creating bookings ----------

/**
 * Validates a booking request against live availability.
 * Returns { booking } or { error }.
 * admin: true for bookings the owner adds by hand (no notice/horizon rules, status confirmed).
 */
function buildBooking(input, store, { now, admin = false, requireOwnerConfirm = false } = {}) {
  const s = store.settings;
  if (!admin && !s.acceptingBookings) return { error: 'closed' };
  const service = store.get('services', input && input.serviceId);
  if (!service || (!admin && service.active === false)) return { error: 'invalid_service' };
  const kind = A.kindOf(service);
  const staff = store.db.staff;
  const requested = clean(input.staffId, 20);
  const excluded = input.excludeBookingId || '';
  const periodArgs = (from, to, departure = null) =>
    A.periodAvailability({ settings: s, bookings: store.bookings, blocks: store.db.blocks, service, from, to, departure, excludeBookingId: excluded });
  const horizonOk = (date) => {
    if (!A.isDate(date)) return false;
    if (admin) return true;
    const ahead = A.daysBetween(now.date, date);
    return ahead >= 0 && ahead <= (Number(s.maxDays) || 30);
  };

  let slot = null;
  let date = input.date;
  let start = Number(input.start);
  let endDate = '';
  let nights = 0;
  let qty = 1;
  let end = null;
  let duration = Math.max(5, Number(service.duration) || 30);
  let unitPrice = Number(service.price) || 0;

  if (kind === 'hour') {
    if (!A.isDate(date)) return { error: 'invalid_date' };
    if (!Number.isInteger(start) || start < 0 || start >= 24 * 60) return { error: 'invalid_time' };
    const slots = A.slotsFor({
      settings: s, service, staff, bookings: store.bookings, blocks: store.db.blocks, services: store.db.services,
      date, now, staffId: requested, ignoreRules: admin, excludeBookingId: excluded,
    });
    slot = slots.find((x) => x.start === start);
    if (!slot) return { error: 'slot_taken' };
    end = start + duration;
  } else if (kind === 'day') {
    if (!horizonOk(date)) return { error: 'invalid_date' };
    const per = periodArgs(date, date)[0];
    if (!per || !per.available) return { error: 'slot_taken' };
    start = 0;
    duration = 1440;
    end = 1440;
    endDate = A.addDays(date, 1);
    nights = 1;
  } else if (kind === 'nights') {
    const checkIn = input.checkIn || date;
    const checkOut = input.checkOut || input.endDate || '';
    if (!horizonOk(checkIn) || !A.isDate(checkOut)) return { error: 'invalid_date' };
    nights = A.daysBetween(checkIn, checkOut);
    if (nights < 1 || nights > 30) return { error: 'invalid_date' };
    const lastNight = A.addDays(checkOut, -1);
    const per = periodArgs(checkIn, lastNight);
    if (per.length !== nights || per.some((x) => !x.available)) return { error: 'slot_taken' };
    date = checkIn;
    endDate = checkOut;
    start = 0;
    duration = nights * 1440;
    end = duration;
  } else if (kind === 'trip') {
    if (!horizonOk(date)) return { error: 'invalid_date' };
    qty = Math.round(Number(input.qty ?? input.passengers ?? input.seats) || 1);
    const capacity = A.unitsOf(service);
    if (qty < 1 || qty > capacity) return { error: 'invalid_qty' };
    const departures = Array.isArray(service.departureTimes) ? service.departureTimes.map(Number) : [];
    if (departures.length) {
      if (!departures.includes(start)) return { error: 'invalid_time' };
    } else if (!Number.isInteger(start) || start < 0 || start >= 24 * 60) return { error: 'invalid_time' };
    const per = periodArgs(date, date, start)[0];
    if (!per || per.remaining < qty) return { error: 'slot_taken' };
    end = start + duration;
    endDate = A.addDays(date, 1);
  }

  const staffId = kind === 'hour' ? requested || A.pickStaff(slot.staffIds, date, store.bookings) : requested && staff.some((m) => m.id === requested) ? requested : '';
  const member = staff.find((m) => m.id === staffId);

  const c = input.customer || {};
  const customer = { name: clean(c.name, 80), phone: clean(c.phone, 30), email: clean(c.email, 120).toLowerCase(), notes: clean(c.notes, 500) };
  if (!customer.name) return { error: 'name_required' };
  if (customer.email && !/^\S+@\S+\.\S+$/.test(customer.email)) return { error: 'invalid_email' };
  if (!admin && !customer.phone) return { error: 'phone_required' };

  const price = kind === 'nights' ? round2(unitPrice * nights) : kind === 'trip' ? round2(unitPrice * qty) : unitPrice;
  // Online bookings can require a deposit; they stay pending until the owner marks it received.
  const pct = admin ? 0 : Math.min(100, Math.max(0, Number(s.depositPercent) || 0));
  const deposit = pct && price ? round2((price * pct) / 100) : 0;
  const telegramId = !admin && /^\d{5,20}$/.test(String(input.telegramId || '')) ? String(input.telegramId) : '';
  return {
    booking: {
      serviceId: service.id,
      serviceName: service.name,
      emoji: service.emoji || '',
      kind,
      staffId: staffId || '',
      staffName: member ? member.name : '',
      date,
      start,
      end,
      duration,
      buffer: Number(service.buffer) || 0,
      endDate: endDate || undefined,
      nights: nights || undefined,
      qty: kind === 'trip' ? qty : undefined,
      unitPrice,
      routeFrom: kind === 'trip' ? String(service.from || '') : '',
      routeTo: kind === 'trip' ? String(service.to || '') : '',
      price,
      deposit,
      depositPaid: false,
      customer,
      status: !deposit && (admin || (s.autoConfirm && !requireOwnerConfirm)) ? 'confirmed' : 'pending',
      telegramId,
      source: admin ? 'admin' : (telegramId ? 'telegram' : 'online'),
    },
  };
}

/** Can the customer still cancel this booking themselves? */
function canCustomerCancel(b, settings, now) {
  if (!A.ACTIVE.includes(b.status)) return false;
  const minutesUntil = A.daysBetween(now.date, b.date) * 1440 + b.start - now.minutes;
  return minutesUntil >= (Number(settings.cancelHours) || 0) * 60;
}

// ---------- messages ----------
/** Human "when" text for any booking kind. */
function whenLabel(b, lang) {
  const t = strings(lang);
  const ar = lang === 'ar';
  const d = (x) => dateLabel(x, lang);
  if (b.kind === 'day') return `${d(b.date)} · ${t.fullDay || (ar ? 'يوم كامل' : 'Full day')}`;
  if (b.kind === 'nights') {
    const n = b.nights || Math.max(1, A.daysBetween(b.date, b.endDate || A.addDays(b.date, 1)));
    return `${d(b.date)} ← ${d(b.endDate || A.addDays(b.date, n))} · ${n} ${t.nightsUnit || (ar ? 'ليالٍ' : 'nights')}`;
  }
  if (b.kind === 'trip') {
    const route = b.routeFrom || b.routeTo ? `${b.routeFrom || ''} ← ${b.routeTo || ''} · ` : '';
    const seats = b.qty ? ` · ${b.qty} ${t.seatsUnit || (ar ? 'مقعد' : 'seats')}` : '';
    return `${route}${d(b.date)} · ${timeLabel(b.start, lang)}${seats}`;
  }
  return `${d(b.date)} · ${timeLabel(b.start, lang)}`;
}

function kindDetailLine(b, settings) {
  const t = strings(settings.lang);
  const ar = settings.lang === 'ar';
  if (b.kind === 'day') return `📆 ${t.msgFullDay || (ar ? 'حجز يوم كامل' : 'Full-day booking')}`;
  if (b.kind === 'nights') {
    const n = b.nights || 1;
    return `🌙 ${t.msgNights ? t.msgNights.replace('{n}', n) : `${n} ${ar ? 'ليالٍ' : 'nights'}`}`;
  }
  if (b.kind === 'trip') {
    const parts = [];
    if (b.routeFrom || b.routeTo) parts.push(`🧭 ${b.routeFrom || ''} ← ${b.routeTo || ''}`);
    parts.push(`${t.msgDeparture || (ar ? 'الانطلاق' : 'Departure')}: ${timeLabel(b.start, settings.lang)}`);
    if (b.qty) parts.push(`🎟️ ${t.msgSeats ? t.msgSeats.replace('{n}', b.qty) : `${b.qty} ${ar ? 'مقعد' : 'seats'}`}`);
    return parts.join(' · ');
  }
  return '';
}

function bookingMessage(b, settings, manageUrl) {
  const t = strings(settings.lang);
  const lang = settings.lang;
  const line = '━━━━━━━━━━';
  const out = [`📅 *${t.msgNewBooking} #${b.no}*`, `🏪 ${settings.name}`, line];
  out.push(`${b.emoji || '✨'} ${b.serviceName} · ${durationLabel(b.duration, t)}${b.price ? ` — ${formatMoney(b.price, settings.currency)}` : ''}`);
  if (b.staffName) out.push(`👤 ${t.msgWith}: ${b.staffName}`);
  out.push(`🗓️ ${whenLabel(b, lang)}`);
  const kd = kindDetailLine(b, settings);
  if (kd) out.push(kd);
  out.push(line);
  out.push(`🙋 ${t.msgCustomer}: ${b.customer.name}`);
  if (b.customer.phone) out.push(`📞 ${t.msgPhone}: ${b.customer.phone}`);
  if (b.customer.notes) out.push(`📝 ${t.msgNotes}: ${b.customer.notes}`);
  if (b.deposit) out.push(`💳 ${t.msgDeposit}: ${formatMoney(b.deposit, settings.currency)}${b.depositPaid ? ' ✓' : ` (${t.msgUnpaid})`}`);
  if (b.status === 'pending') out.push('', `⏳ ${t.msgPending}`);
  if (manageUrl) out.push('', `🔗 ${manageUrl}`);
  return out.join('\n');
}

function bookingWhatsAppText(b, settings, manageUrl) {
  const t = strings(settings.lang);
  const lang = settings.lang;
  const line = '━━━━━━━━━━';
  const head = b.status === 'pending' ? (t.msgWaRequest || t.msgNewBooking) : t.msgNewBooking;
  const out = [`📅 *${head} #${b.no}*`, `🏪 ${settings.name}`, line];
  out.push(`${b.emoji || '✨'} ${b.serviceName} · ${durationLabel(b.duration, t)}${b.price ? ` — ${formatMoney(b.price, settings.currency)}` : ''}`);
  if (b.staffName) out.push(`👤 ${t.msgWith}: ${b.staffName}`);
  out.push(`🗓️ ${whenLabel(b, lang)}`);
  const kd = kindDetailLine(b, settings);
  if (kd) out.push(kd);
  out.push(line);
  out.push(`🙋 ${t.msgCustomer}: ${b.customer.name}`);
  if (b.customer.phone) out.push(`📞 ${t.msgPhone}: ${b.customer.phone}`);
  if (b.customer.notes) out.push(`📝 ${t.msgNotes}: ${b.customer.notes}`);
  if (b.deposit) out.push(`💳 ${t.msgDeposit}: ${formatMoney(b.deposit, settings.currency)}${b.depositPaid ? ' ✓' : ` (${t.msgUnpaid})`}`);
  if (b.status === 'pending') out.push('', `⏳ ${t.msgPending}`);
  if (manageUrl) out.push('', `🔗 ${t.manageLink ? `${t.manageLink}: ` : ''}${manageUrl}`);
  return out.join('\n');
}

function cancelMessage(b, settings) {
  const t = strings(settings.lang);
  return [`❌ *${t.msgCancelledByCustomer} #${b.no}*`, `${b.emoji || '✨'} ${b.serviceName}${b.staffName ? ` · ${b.staffName}` : ''}`, `🗓️ ${whenLabel(b, settings.lang)}`, `🙋 ${b.customer.name}`].join('\n');
}

function reminderMessage(b, settings, manageUrl) {
  const t = strings(settings.lang);
  const lang = settings.lang;
  return t.msgReminder
    .replace('{name}', b.customer.name.split(' ')[0])
    .replace('{service}', b.serviceName)
    .replace('{shop}', settings.name)
    .replace('{date}', dateLabel(b.date, lang))
    .replace('{time}', timeLabel(b.start, lang))
    .replace(dateLabel(b.date, lang), whenLabel(b, lang))
    .concat(b.staffName ? `\n👤 ${b.staffName}` : '', settings.address ? `\n📍 ${settings.address}` : '', manageUrl ? `\n\n🔗 ${manageUrl}` : '');
}

function whatsappUrl(number, text) {
  const digits = String(number || '').replace(/\D/g, '');
  const q = `text=${encodeURIComponent(text)}`;
  return digits ? `https://wa.me/${digits}?${q}` : `https://wa.me/?${q}`;
}

// ---------- calendar file ----------

/** Converts a local wall-clock time in a time zone to a UTC Date. */
function zonedToUtc(date, minutes, timezone) {
  const [y, m, d] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const n = A.nowIn(timezone, new Date(guess));
    const [ny, nm, nd] = n.date.split('-').map(Number);
    const seen = Date.UTC(ny, nm - 1, nd, Math.floor(n.minutes / 60), n.minutes % 60);
    guess += wall - seen;
  }
  return new Date(guess);
}

const icsDate = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s) => String(s || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');

function ics(b, settings, manageUrl) {
  const start = zonedToUtc(b.date, b.start, settings.timezone);
  const end = new Date(start.getTime() + b.duration * 60000);
  const summary = `${b.serviceName} — ${settings.name}`;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Hajz//Booking//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${b.id}@hajz`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(summary)}`,
    `DESCRIPTION:${icsText([b.staffName, manageUrl].filter(Boolean).join('\n'))}`,
    settings.address ? `LOCATION:${icsText(settings.address)}` : '',
    'BEGIN:VALARM',
    'TRIGGER:-PT2H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsText(summary)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n');
}

module.exports = {
  STATUSES,
  formatMoney,
  dateLabel,
  timeLabel,
  durationLabel,
  buildBooking,
  whenLabel,
  kindDetailLine,
  canCustomerCancel,
  bookingMessage,
  bookingWhatsAppText,
  cancelMessage,
  reminderMessage,
  whatsappUrl,
  zonedToUtc,
  ics,
};
