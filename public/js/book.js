(() => {
  'use strict';

  const D = window.HAJZ;
  const t = D.t;
  const shop = D.shop;
  const API_PREFIX = D.basePath || '';
  const services = new Map(D.services.map((s) => [s.id, s]));
  const staff = new Map(D.staff.map((m) => [m.id, m]));
  const CUSTOMER_KEY = 'hajz-customer';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ic = (name, cls = 'i') => `<svg class="${cls}" aria-hidden="true"><use href="${D.icons}#i-${name}"/></svg>`;
  const PREFIX = ['$', '€', '£', '¥', '₹', '₺', 'R$', 'US$', 'C$', 'A$'];
  const money = (n) => {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    const s = Number.isInteger(v) ? String(v) : v.toFixed(2);
    return PREFIX.includes(shop.currency) ? `${shop.currency}${s}` : `${s} ${shop.currency || ''}`.trim();
  };
  const dur = (m) => {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return !h ? `${r} ${t.min}` : r ? `${h} ${t.hr} ${r} ${t.min}` : `${h} ${t.hr}`;
  };
  const fmt = (date, opts) => new Intl.DateTimeFormat(D.lang, { ...opts, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  const timeLabel = (min) => new Intl.DateTimeFormat(D.lang, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1, Math.floor(min / 60), min % 60)));
  const addDays = (date, n) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const storage = {
    get(k, f) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? f : v; } catch { return f; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  async function api(method, url, body) {
    const res = await fetch(url.startsWith('/') ? API_PREFIX + url : url, { method, headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'error'), { code: data.error });
    return data;
  }

  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.innerHTML = `${ic('check')}<span>${esc(msg)}</span>`;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  // ---------------------------------------------------------------- state
  const state = { service: null, staffId: '', date: '', start: null, days: [], result: null, endDate: '', qty: 1, periods: [] };
  const kindOf = () => (state.service && state.service.bookingKind) || 'hour';
  const STEPS = ['service', 'staff', 'time', 'details', 'done'];
  const eligibleStaff = () => {
    if (!state.service || !staff.size) return [];
    const ids = state.service.staffIds.length ? state.service.staffIds : [...staff.keys()];
    return ids.map((id) => staff.get(id)).filter(Boolean);
  };
  const needsStaffStep = () => eligibleStaff().length > 1;

  function show(step, push = true) {
    for (const s of STEPS) $(`#step-${s}`).hidden = s !== step;
    const idx = STEPS.indexOf(step);
    $$('#steps li').forEach((li, i) => {
      li.classList.toggle('on', i <= idx);
      li.classList.toggle('skip', li.dataset.step === 'staff' && !needsStaffStep());
    });
    $('#steps').hidden = step === 'done';
    if (push) history.pushState({ step }, '');
    renderBar(step);
    const top = $('#flow').getBoundingClientRect().top + scrollY - 12;
    if (scrollY > top) scrollTo({ top, behavior: 'smooth' });
  }
  addEventListener('popstate', (e) => {
    const step = (e.state && e.state.step) || 'service';
    if (step === 'done' || (state.result && step !== 'service')) return show('service', false);
    show(step, false);
  });
  history.replaceState({ step: 'service' }, '');

  const header = (title) => `<h2><button type="button" class="back" data-back aria-label="${esc(t.back)}">${ic('arrow-left')}</button>${esc(title)}</h2>`;
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-back]')) history.back();
  });

  // --------------------------------------------------------------- step 1
  function pickService(id) {
    state.service = services.get(id);
    if (!state.service) return;
    state.staffId = '';
    state.date = '';
    state.start = null;
    state.endDate = '';
    state.qty = 1;
    $$('.svc').forEach((b) => b.classList.toggle('sel', b.dataset.service === id));
    const people = eligibleStaff();
    if (people.length === 1) state.staffId = people[0].id;
    if (needsStaffStep()) renderStaff();
    else renderTime();
  }
  $('#step-service').addEventListener('click', (e) => {
    const b = e.target.closest('[data-service]');
    if (b) pickService(b.dataset.service);
  });

  // --------------------------------------------------------------- step 2
  function renderStaff() {
    const people = eligibleStaff();
    const el = $('#step-staff');
    el.innerHTML = `${header(t.chooseStaff)}
      <div class="people">
        <button type="button" class="person" data-staff=""><span class="avatar any">${ic('sparkles')}</span><b>${esc(t.anyone)}</b><small>${esc(t.anyoneHint)}</small></button>
        ${people.map((m) => `<button type="button" class="person" data-staff="${esc(m.id)}"><span class="avatar" style="--h:${m.hue}">${m.photo ? `<img src="${esc(m.photo)}" alt="">` : esc(m.name.charAt(0))}</span><b>${esc(m.name)}</b>${m.title ? `<small>${esc(m.title)}</small>` : ''}</button>`).join('')}
      </div>`;
    el.onclick = (e) => {
      const b = e.target.closest('[data-staff]');
      if (!b) return;
      state.staffId = b.dataset.staff;
      $$('.person', el).forEach((x) => x.classList.toggle('sel', x === b));
      renderTime();
    };
    show('staff');
  }

  // --------------------------------------------------------------- step 3
  const rangeDates = () => {
    const out = [];
    for (let i = 0; i <= (shop.maxDays || 30); i++) out.push(addDays(D.today, i));
    return out;
  };

  async function renderTime() {
    const el = $('#step-time');
    const kind = kindOf();
    if (kind === 'nights') return renderNights(el);
    if (kind === 'day' || kind === 'trip') return renderPeriodKind(el, kind);
    el.innerHTML = `${header(t.chooseTime)}<div class="dates" id="dates">${'<div class="skeleton" style="width:64px;height:76px;flex:none"></div>'.repeat(6)}</div><div id="slots"></div>`;
    show('time');
    try {
      const q = `service=${encodeURIComponent(state.service.id)}&staff=${encodeURIComponent(state.staffId)}`;
      state.days = (await api('GET', `/api/days?${q}`)).days;
    } catch {
      state.days = [];
    }
    const first = state.days.find((d) => d.available);
    $('#dates', el).innerHTML = state.days
      .map((d) => {
        const label = d.date === D.today ? t.today : d.date === addDays(D.today, 1) ? t.tomorrow : fmt(d.date, { weekday: 'short' });
        return `<button type="button" class="date" data-date="${d.date}" ${d.available ? '' : 'disabled'}><small>${esc(label)}</small><b>${esc(fmt(d.date, { day: 'numeric' }))}</b><i>${esc(fmt(d.date, { month: 'short' }))}</i>${d.available ? '' : `<em class="booked-tag">${esc(t.bookedWord || 'محجوز')}</em>`}</button>`;
      })
      .join('');
    $('#dates', el).onclick = (e) => {
      const b = e.target.closest('[data-date]');
      if (b && !b.disabled) selectDate(b.dataset.date);
    };
    if (first) selectDate(state.date && state.days.some((d) => d.date === state.date && d.available) ? state.date : first.date);
    else $('#slots', el).innerHTML = `<p class="empty">${ic('calendar')}<br>${esc(t.noSlots)}</p>`;
  }

  async function renderPeriodKind(el, kind) {
    el.innerHTML = `${header(t.chooseTime)}<div class="dates" id="dates">${'<div class="skeleton" style="width:64px;height:76px;flex:none"></div>'.repeat(6)}</div><div id="slots"></div>`;
    show('time');
    const dates = rangeDates();
    let periods = [];
    try {
      periods = (await api('GET', `/api/periods?service=${encodeURIComponent(state.service.id)}&from=${dates[0]}&to=${dates[dates.length - 1]}`)).periods;
    } catch { /* none */ }
    state.periods = periods;
    const byDate = new Map(periods.map((x) => [x.date, x]));
    $('#dates', el).innerHTML = dates
      .map((date) => {
        const per = byDate.get(date);
        const label = date === D.today ? t.today : date === addDays(D.today, 1) ? t.tomorrow : fmt(date, { weekday: 'short' });
        const sub = !per ? '' : kind === 'trip' ? `${per.remaining} ${esc(t.seatsUnit || '')}` : per.available ? '' : esc(t.bookedWord || 'محجوز');
        return `<button type="button" class="date" data-date="${date}" ${per && per.available ? '' : 'disabled'}><small>${esc(label)}</small><b>${esc(fmt(date, { day: 'numeric' }))}</b><i>${esc(fmt(date, { month: 'short' }))}</i>${sub ? `<em class="${per && per.available ? 'left-tag' : 'booked-tag'}">${sub}</em>` : ''}</button>`;
      })
      .join('');
    $('#dates', el).onclick = (e) => {
      const b = e.target.closest('[data-date]');
      if (b && !b.disabled) selectDate(b.dataset.date);
    };
    const first = dates.find((d) => (byDate.get(d) || {}).available);
    if (first) selectDate(state.date && (byDate.get(state.date) || {}).available ? state.date : first);
    else $('#slots', el).innerHTML = `<p class="empty">${ic('calendar')}<br>${esc(t.noSlots)}</p>`;
  }

  async function renderNights(el) {
    el.innerHTML = `${header(t.chooseTime)}
      <div class="nights-box">
        <label class="field"><span>${esc(t.checkInWord || 'تاريخ الوصول')}</span><input type="date" id="ci" min="${D.today}" value="${esc(state.date || D.today)}"></label>
        <label class="field"><span>${esc(t.checkOutWord || 'تاريخ المغادرة')}</span><input type="date" id="co" min="${addDays(D.today, 1)}" value="${esc(state.endDate || addDays(D.today, 2))}"></label>
        <p class="muted" id="nights-info"></p>
      </div><div id="slots"></div>`;
    show('time');
    const ci = $('#ci', el);
    const co = $('#co', el);
    const refresh = async () => {
      state.date = ci.value;
      state.endDate = co.value;
      state.start = null;
      renderBar('time');
      const info = $('#nights-info', el);
      const nightsN = ci.value && co.value ? Math.round((Date.parse(co.value) - Date.parse(ci.value)) / 864e5) : 0;
      if (!nightsN || nightsN < 1) { info.textContent = t.noSlots; return; }
      let per = [];
      try {
        per = (await api('GET', `/api/periods?service=${encodeURIComponent(state.service.id)}&from=${ci.value}&to=${addDays(co.value, -1)}`)).periods;
      } catch { /* none */ }
      const ok = per.length === nightsN && per.every((x) => x.available);
      const total = money((state.service.price || 0) * nightsN);
      info.innerHTML = ok
        ? `<b>${esc(nightsN)} ${esc(t.nightsUnit || '')}</b> · ${esc(total)}`
        : `${esc(t.noSlots)}`;
      if (ok) { state.start = 0; renderBar('time'); }
      else { state.start = null; renderBar('time'); }
    };
    ci.onchange = () => { if (co.value <= ci.value) co.value = addDays(ci.value, 1); refresh(); };
    co.onchange = refresh;
    refresh();
  }

  async function selectDate(date) {
    state.date = date;
    state.start = kindOf() === 'day' ? 0 : null;
    renderBar('time');
    $$('#dates .date').forEach((b) => b.classList.toggle('sel', b.dataset.date === date));
    const sel = $(`#dates [data-date="${date}"]`);
    if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    const box = $('#slots');
    if (kindOf() === 'day') {
      box.innerHTML = `<p class="empty">${ic('calendar')}<br>${esc(t.fullDay || '')} · ${esc(fmt(date, { weekday: 'long', day: 'numeric', month: 'long' }))}</p>`;
      renderBar('time');
      return;
    }
    if (kindOf() === 'trip') return selectTripDate(date, box);
    box.innerHTML = `<div class="slots">${'<div class="skeleton"></div>'.repeat(8)}</div>`;
    let slots = [];
    try {
      slots = (await api('GET', `/api/slots?service=${encodeURIComponent(state.service.id)}&staff=${encodeURIComponent(state.staffId)}&date=${date}&includeTaken=1`)).slots;
    } catch { /* show none */ }
    if (state.date !== date) return;
    if (!slots.length) {
      box.innerHTML = `<p class="empty">${ic('calendar')}<br>${esc(t.noSlots)}</p>`;
      return;
    }
    const groups = [
      ['morning', 'sun', slots.filter((s) => s.start < 720)],
      ['afternoon', 'sunset', slots.filter((s) => s.start >= 720 && s.start < 1020)],
      ['evening', 'moon', slots.filter((s) => s.start >= 1020)],
    ].filter((g) => g[2].length);
    box.innerHTML = groups
      .map(([k, icon, list]) => `<div class="slot-group"><h3>${ic(icon)}${esc(t[k])}</h3><div class="slots">${list.map((s) => s.taken ? `<button type="button" class="slot taken" disabled>${esc(timeLabel(s.start))} · ${esc(t.bookedWord || 'محجوز')}</button>` : `<button type="button" class="slot" data-start="${s.start}">${esc(timeLabel(s.start))}</button>`).join('')}</div></div>`)
      .join('');
    box.onclick = (e) => {
      const b = e.target.closest('[data-start]');
      if (!b) return;
      state.start = Number(b.dataset.start);
      $$('.slot', box).forEach((x) => x.classList.toggle('sel', x === b));
      if (navigator.vibrate) navigator.vibrate(8);
      renderBar('time');
    };
  }

  async function selectTripDate(date, box) {
    const deps = (state.service.departureTimes && state.service.departureTimes.length ? state.service.departureTimes : [480, 840]);
    box.innerHTML = `<div class="slots">${'<div class="skeleton"></div>'.repeat(4)}</div>`;
    const rows = [];
    for (const dep of deps) {
      let remaining = null;
      try {
        const per = (await api('GET', `/api/periods?service=${encodeURIComponent(state.service.id)}&from=${date}&to=${date}&departure=${dep}`)).periods;
        remaining = per.length ? per[0].remaining : 0;
      } catch { remaining = 0; }
      rows.push({ dep, remaining });
    }
    if (state.date !== date) return;
    const route = state.service.from || state.service.to ? `<p class="muted" style="text-align:center">${esc(state.service.from || '')} ← ${esc(state.service.to || '')}</p>` : '';
    box.innerHTML = `${route}<div class="slot-group"><h3>${ic('moon')}${esc(t.pickTime || t.chooseTime)}</h3><div class="slots">${rows.map((r) => r.remaining > 0 ? `<button type="button" class="slot" data-start="${r.dep}">${esc(timeLabel(r.dep))} · ${r.remaining} ${esc(t.seatsUnit || '')}</button>` : `<button type="button" class="slot taken" disabled>${esc(timeLabel(r.dep))} · ${esc(t.bookedWord || 'محجوز')}</button>`).join('')}</div></div>
      <label class="field" style="max-width:220px;margin:12px auto 0"><span>${esc(t.qtyWord || 'العدد؟')}</span><select id="qty">${Array.from({ length: 10 }, (_, i) => i + 1).map((n) => `<option value="${n}" ${n === state.qty ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
    box.onclick = (e) => {
      const b = e.target.closest('[data-start]');
      if (!b) return;
      state.start = Number(b.dataset.start);
      $$('.slot', box).forEach((x) => x.classList.toggle('sel', x === b));
      if (navigator.vibrate) navigator.vibrate(8);
      renderBar('time');
    };
    const q = $('#qty', box);
    if (q) q.onchange = () => { state.qty = Number(q.value) || 1; renderBar('time'); };
    renderBar('time');
  }

  function whenText() {
    const kind = kindOf();
    if (kind === 'day') return `${fmt(state.date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${esc(t.fullDay || '')}`;
    if (kind === 'nights') {
      const n = state.date && state.endDate ? Math.round((Date.parse(state.endDate) - Date.parse(state.date)) / 864e5) : 0;
      return `${fmt(state.date, { day: 'numeric', month: 'short' })} ← ${fmt(state.endDate, { day: 'numeric', month: 'short' })} · ${n} ${esc(t.nightsUnit || '')} · ${esc(money((state.service.price || 0) * n))}`;
    }
    if (kind === 'trip') {
      const route = state.service.from || state.service.to ? `${esc(state.service.from || '')} ← ${esc(state.service.to || '')} · ` : '';
      return `${route}${fmt(state.date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${esc(timeLabel(state.start))} · ${state.qty} ${esc(t.seatsUnit || '')}`;
    }
    return `${fmt(state.date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${esc(timeLabel(state.start))}`;
  }

  function renderBar(step) {
    const bar = $('#bar');
    const ready = step === 'time' && state.start !== null && state.date;
    bar.hidden = !ready;
    if (!ready) return;
    const who = state.staffId && staff.get(state.staffId) ? ` · ${staff.get(state.staffId).name}` : '';
    $('#bar-sum').innerHTML = `<b>${esc(state.service.name)}${esc(who)}</b><span>${whenText()}</span>`;
  }
  $('#bar-next').addEventListener('click', () => renderDetails());

  // --------------------------------------------------------------- step 4
  function summaryCard() {
    const s = state.service;
    const who = state.staffId && staff.get(state.staffId);
    return `<div class="summary-card">
      <div class="row"><span class="tile" style="--h:${s.hue}">${esc(s.emoji || s.name.charAt(0))}</span><div><b>${esc(s.name)}</b><span>${esc(kindOf() === 'nights' ? `${esc(money(s.price))} ${esc(t.perNight || '')}` : kindOf() === 'day' ? esc(t.fullDay || dur(s.duration)) : dur(s.duration))}${s.price ? ` · ${esc(money(kindOf() === 'trip' ? s.price * state.qty : s.price))}` : ''}</span></div></div>
      <div class="row">${ic('calendar')}<div><span>${esc(t.when)}</span><b>${whenText()}</b></div></div>
      ${who ? `<div class="row">${ic('user')}<div><span>${esc(t.with)}</span><b>${esc(who.name)}</b></div></div>` : ''}
    </div>`;
  }

  function renderDetails() {
    const saved = storage.get(CUSTOMER_KEY, {});
    const el = $('#step-details');
    el.innerHTML = `${header(t.yourDetails)}${summaryCard()}
      <form id="form" novalidate>
        <label class="field"><span>${esc(t.yourName)} *</span><input name="name" autocomplete="name" maxlength="80" value="${esc(saved.name || '')}" required></label>
        <label class="field"><span>${esc(t.yourPhone)} *</span><input name="phone" type="tel" autocomplete="tel" maxlength="30" value="${esc(saved.phone || '')}" required></label>
        <label class="field"><span>${esc(t.yourEmail)} <small class="muted">(${esc(t.optional)})</small></span><input name="email" type="email" autocomplete="email" maxlength="120" value="${esc(saved.email || '')}"><small class="muted">${esc(t.emailHint)}</small></label>
        <label class="field"><span>${esc(t.notes)}</span><textarea name="notes" rows="2" maxlength="500"></textarea></label>
        <button class="btn" type="submit" id="confirm" style="width:100%">${ic('check')}<span>${esc(t.confirmBooking)}</span></button>
        <p class="err" id="err" role="alert"></p>
        <p class="note">${ic('lock', 'i xs')} ${esc(t.rememberMe)}</p>
      </form>`;
    show('details');
    const form = $('#form', el);
    if (!form.name.value) form.name.focus({ preventScroll: true });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      const err = $('#err', el);
      const missing = ['name', 'phone'].find((k) => !String(f[k] || '').trim());
      if (missing) {
        err.textContent = `${t.required}: ${missing === 'name' ? t.yourName : t.yourPhone}`;
        form[missing].focus();
        return;
      }
      const btn = $('#confirm', el);
      btn.disabled = true;
      $('span', btn).textContent = t.booking;
      try {
        state.result = await api('POST', '/api/bookings', {
          serviceId: state.service.id,
          staffId: state.staffId,
          date: state.date,
          checkIn: kindOf() === 'nights' ? state.date : undefined,
          checkOut: kindOf() === 'nights' ? state.endDate : undefined,
          qty: kindOf() === 'trip' ? state.qty : undefined,
          start: state.start,
          customer: { name: f.name, phone: f.phone, email: f.email, notes: f.notes },
          telegramInitData: (window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData) || undefined,
        });
        storage.set(CUSTOMER_KEY, { name: f.name, phone: f.phone, email: f.email || '' });
        renderDone();
      } catch (ex) {
        btn.disabled = false;
        $('span', btn).textContent = t.confirmBooking;
        if (ex.code === 'slot_taken') {
          err.textContent = t.slotTaken;
          setTimeout(() => { renderTime(); }, 1400);
        } else err.textContent = ex.code === 'closed' ? t.closed : ex.code === 'invalid_email' ? t.invalidEmail : t.errorGeneric;
      }
    });
  }

  // --------------------------------------------------------------- done
  function confetti() {
    const colors = ['#f43f5e', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', getComputedStyle(document.documentElement).getPropertyValue('--brand')];
    let out = '';
    for (let i = 0; i < 28; i++) {
      out += `<i style="left:${10 + Math.random() * 80}%;background:${colors[i % colors.length]};--dx:${Math.round((Math.random() - 0.5) * 160)}px;--rot:${Math.round(Math.random() * 720 - 360)}deg;animation-delay:${(Math.random() * 0.25).toFixed(2)}s"></i>`;
    }
    return out;
  }

  function renderDone() {
    const r = state.result;
    const pending = r.status === 'pending';
    const el = $('#step-done');
    el.innerHTML = `<div class="done">
        <div class="confetti">${confetti()}</div>
        <svg class="check-anim" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44"/><path d="M30 52 l14 14 l27 -30"/></svg>
        <h2 style="justify-content:center">${esc(pending ? t.pendingTitle : t.booked)}</h2>
        <p class="muted">${esc((pending ? t.pendingHint : t.bookedHint).replace('{shop}', shop.name))}</p>
      </div>
      ${r.deposit ? `<div class="deposit-card">
        <b>${ic('cash')}${esc(t.depositTitle.replace('{amount}', money(r.deposit)))}</b>
        ${r.payOnline ? `<button class="btn" type="button" id="pay-online">${ic('cash')}${esc(t.payDepositOnline)}</button>` : ''}
        ${!r.payOnline && r.paymentInfo ? `<p class="pay-info">${esc(r.paymentInfo)}</p>` : ''}
        <p class="muted small">${esc(t.depositHint)}</p>
        ${!r.payOnline && r.paymentLink ? `<a class="btn" href="${esc(r.paymentLink)}" target="_blank" rel="noopener">${ic('cash')}${esc(t.payNow)}</a>` : ''}
      </div>` : ''}
      ${summaryCard().replace('class="summary-card"', 'class="summary-card ticket-lite"')}
      <div class="actions">
        ${shop.whatsapp ? `<a class="btn wa" href="${esc(r.whatsappUrl)}" target="_blank" rel="noopener">${ic('whatsapp')}${esc(t.sendWhatsApp)}</a>` : ''}
        <a class="btn" href="${esc(r.icsUrl)}" download>${ic('calendar-plus')}${esc(t.addCalendar)}</a>
        <div class="manage-link">${ic('link')}<span>${esc(r.manageUrl)}</span><button type="button" id="copy">${ic('copy')}${esc(t.copyLink)}</button></div>
        <a class="btn ghost" href="${esc(r.manageUrl)}">${ic('calendar')}${esc(t.manageLink)}</a>
        <button class="btn ghost" type="button" id="again">${ic('plus')}${esc(t.bookAnother)}</button>
      </div>`;
    show('done');
    const pay = $('#pay-online', el);
    if (pay) pay.addEventListener('click', async () => {
      pay.disabled = true;
      try {
        const x = await api('POST', `/api/bookings/${encodeURIComponent(r.token)}/checkout`, {});
        location.href = x.url;
      } catch {
        toast(t.payFailed);
        pay.disabled = false;
      }
    });
    $('#copy', el).addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(r.manageUrl); toast(t.linkCopied); } catch { /* ignore */ }
    });
    $('#again', el).addEventListener('click', () => {
      state.result = null;
      state.service = null;
      state.qty = 1;
      state.endDate = '';
      state.start = null;
      $$('.svc').forEach((b) => b.classList.remove('sel'));
      show('service');
    });
  }

  // ------------------------------------------------------------- extras
  // App install ("download the app" from the browser): show a dismissible
  // banner; the button triggers the browser's native install prompt when
  // available, otherwise it shows Add-to-Home-Screen steps for this device.
  const installBar = $('#install-bar');
  const installAppBtn = $('#install-app');
  const installCloseBtn = $('#install-close');
  const installHintEl = $('#install-hint');
  // Per-office install state: dismissing or installing the Hajz directory
  // app (or another office's page) must never hide this page's own install
  // bar. In the unified deployment API_PREFIX is '/e/<slug>', so each
  // office gets its own keys; a standalone business page keeps the legacy
  // keys (its origin has no directory page to clash with).
  const INSTALL_SCOPE = API_PREFIX ? `${API_PREFIX}/` : '/';
  const INSTALL_DISMISSED_KEY = API_PREFIX ? `hajz:install-dismissed-at:${INSTALL_SCOPE}` : 'hajz:install-dismissed-at';
  const APP_INSTALLED_KEY = API_PREFIX ? `hajz:app-installed:${INSTALL_SCOPE}` : 'hajz:app-installed';
  let deferredInstall = null;
  const isStandaloneApp = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  const installWasDismissed = () => { try { const at = Number(localStorage.getItem(INSTALL_DISMISSED_KEY) || 0); return !!at && (Date.now() - at < 30 * 24 * 60 * 60 * 1000); } catch { return false; } };
  const hideInstallBar = () => { if (installBar) installBar.hidden = true; };
  const showInstallBar = (force = false) => {
    if (!installBar || D.preview || isStandaloneApp()) return;
    if (!force && installWasDismissed()) return;
    try { if (localStorage.getItem(APP_INSTALLED_KEY)) return; } catch { /* private mode */ }
    installBar.hidden = false;
  };
  const installHintText = () => {
    const ua = navigator.userAgent || '';
    const inTelegram = !!(window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData);
    if (inTelegram) return t.installHintTelegram;
    if (/iPhone|iPad|iPod/i.test(ua)) return t.installHintIos;
    if (/Android/i.test(ua)) return t.installHintAndroid;
    return t.installHintGeneric;
  };
  const showInstallHint = () => {
    if (!installHintEl) return;
    installHintEl.textContent = installHintText();
    installHintEl.hidden = false;
  };
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
    if (installHintEl) installHintEl.hidden = true;
    showInstallBar();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    hideInstallBar();
    try { localStorage.setItem(APP_INSTALLED_KEY, '1'); } catch { /* private mode */ }
  });
  if (installAppBtn) installAppBtn.addEventListener('click', async () => {
    showInstallBar(true);
    if (deferredInstall) {
      try {
        deferredInstall.prompt();
        const choice = await deferredInstall.userChoice;
        if (choice && choice.outcome === 'accepted') {
          hideInstallBar();
          try { localStorage.setItem(APP_INSTALLED_KEY, '1'); } catch { /* private mode */ }
        } else showInstallHint();
      } catch { showInstallHint(); }
      deferredInstall = null;
      return;
    }
    showInstallHint();
  });
  if (installCloseBtn) installCloseBtn.addEventListener('click', () => {
    hideInstallBar();
    try { localStorage.setItem(INSTALL_DISMISSED_KEY, String(Date.now())); } catch { /* private mode */ }
  });
  if ('serviceWorker' in navigator) {
    // This office's own service worker, scoped to this office's page only,
    // so installing from here installs this office's interface — not the
    // Hajz directory app at '/'.
    try { navigator.serviceWorker.register(`${API_PREFIX}/entity-sw.js`, { scope: INSTALL_SCOPE }).catch(() => {}); } catch { /* ignore */ }
  }
  if (!D.preview && installBar) setTimeout(() => showInstallBar(), 1200);

  const shareBtn = $('#share');
  if (shareBtn) {
    shareBtn.addEventListener('click', async () => {
      const url = location.origin + location.pathname;
      try {
        if (navigator.share) await navigator.share({ title: shop.name, url });
        else { await navigator.clipboard.writeText(url); toast(t.linkCopied); }
      } catch { /* cancelled */ }
    });
  }
  const langSel = $('#lang');
  if (langSel) {
    langSel.addEventListener('change', () => {
      const url = new URL(location.href);
      url.searchParams.set('lang', langSel.value);
      location.href = url.toString();
    });
  }

  // Live preview from the admin's design screen (same origin only).
  if (D.preview) {
    addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || e.data.type !== 'hajz-preview') return;
      const d = e.data;
      if (d.theme) document.body.className = document.body.className.replace(/theme-\w+/, `theme-${d.theme}`);
      if (d.color) document.documentElement.style.setProperty('--brand', d.color);
      if (d.color2) document.documentElement.style.setProperty('--brand2', d.color2);
      if (d.fontStack) document.documentElement.style.setProperty('--font', d.fontStack);
      if (d.fontHref) $('#font-css').href = d.fontHref;
      if ('logo' in d) $('#logo').innerHTML = d.logo ? `<img src="${esc(d.logo)}" alt="">` : `<span>${esc((shop.name || '?').charAt(0).toUpperCase())}</span>`;
      if ('cover' in d) {
        const cover = $('#cover');
        cover.classList.toggle('has-img', !!d.cover);
        const img = $('img', cover);
        if (d.cover) {
          if (img) img.src = d.cover;
          else cover.insertAdjacentHTML('afterbegin', `<img src="${esc(d.cover)}" alt="">`);
        } else if (img) img.remove();
      }
    });
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (a && !a.getAttribute('href').startsWith('#')) e.preventDefault();
    }, true);
  }

  if (D.preselect && services.has(D.preselect)) pickService(D.preselect);
})();
