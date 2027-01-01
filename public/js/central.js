(() => {
  'use strict';
  const app = document.getElementById('app');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const TYPE_LABELS = { men_salon: 'صالون تجميل رجالي', women_salon: 'صالون تجميل نسائي', dental_clinic: 'عيادة أسنان', doctor_clinic: 'عيادة أطباء', park_chalet: 'منتزه وشاليهات', hotel: 'فندق', travel_tourism: 'مكتب سفريات وسياحة', transport: 'خدمات نقل', coach: 'مدرب / كوتش', other: 'خدمات أخرى', barber: 'حلاق', salon: 'صالون تجميل', clinic: 'عيادة' };

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw Object.assign(new Error(data.error || 'error'), { code: data.error });
    return data;
  }

  function showError(err) {
    let el = document.getElementById('cerr');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cerr';
      el.className = 'err';
      app.prepend(el);
    }
    const messages = {
      slug_taken: 'رابط الجهة مستخدم من قبل، اختر رابطًا ثانيًا.',
      invalid_slug: 'رابط الجهة غير صالح، استخدم حروف إنجليزية صغيرة وأرقام وشرطات فقط.',
      weak_password: 'كلمة المرور قصيرة، لازم 8 أحرف على الأقل.',
      name_required: 'اكتب اسم الجهة لو سمحت.',
      invalid_type: 'اختار نوع الجهة من القائمة.',
      already_converted: 'هذا الطلب تحوّل لجهة من قبل.',
      entity_not_found: 'الجهة المرتبطة بالطلب غير موجودة.',
      invalid_target: 'رابط الشريحة لازم يكون داخلي في حجز فقط: اكتب رابطًا يبدأ بـ / أو رابط جهة مثل clinic-tajribi.',
      title_required: 'اكتب عنوان الشريحة لو سمحت.',
      invalid_kind: 'اختار نوع الشريحة من القائمة.',
      invalid_dates: 'تاريخ نهاية العرض لازم يكون بعد تاريخ البداية.',
      invalid_image: 'رابط الصورة لازم يكون رابط https كامل، أو اتركه فاضيًا.',
      already_linked: 'هذا المكتب مربوط بتلغرام مالكه من قبل.',
      bot_not_configured: 'اسم بوت تلغرام غير مضبوط في إعدادات الخادم.',
    };
    const code = err && (err.code || err.message);
    el.textContent = messages[code] || code || 'error';
    el.hidden = false;
  }

  function renderLocked() {
    app.innerHTML = `<div class="card locked">
      <div class="big">🔒</div>
      <h2>لوحة المالك مقفلة ذلحين</h2>
      <p class="muted">ضع متغير CENTRAL_ADMIN_PASSWORD في Railway Variables ثم أعد النشر، وافتح اللوحة من جديد. قيمة المتغير تُدخل في Railway فقط، ولا تُرسل في المحادثة.</p>
    </div>`;
  }

  function renderLogin() {
    app.innerHTML = `<div class="card">
      <h2>دخول لوحة المالك</h2>
      <form id="login" class="row">
        <label class="field">كلمة مرور لوحة المالك<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn" type="submit" style="flex:0 0 auto">دخول</button>
      </form>
    </div>`;
    document.getElementById('login').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/central/login', { password: e.target.password.value });
        boot();
      } catch (err) { showError(err); }
    });
  }

  function entityRow(v) {
    const name = esc(v.name);
    const sub = v.subscription || {};
    const subEnds = sub.endsAt ? String(sub.endsAt).slice(0, 10) : '';
    const subLine = `${esc(sub.label || '')}${sub.daysLeft != null ? ` · باقي ${esc(sub.daysLeft)} يوم` : (subEnds ? ` · ينتهي ${esc(subEnds)}` : '')}${v.telegramLinked ? ' · تلغرام مربوط' : ''}${sub.paymentReview === 'pending' ? ' · بانتظار مراجعة الدفع' : ''}`;
    const officeLine = v.officeUrl ? `<p style="margin:4px 0 10px"><span class="muted">الاشتراك:</span> ${subLine} · <span class="muted">رابط تطبيق المكتب المستقل:</span> <a href="${esc(v.officeUrl)}" target="_blank" rel="noopener" dir="ltr">${esc(v.officeUrl)}</a></p>` : '';
    return `<div class="entity" data-id="${esc(v.id)}">
      <div><b>${name}</b> <span class="muted">${esc(TYPE_LABELS[v.type] || v.type)}</span>
        ${v.demo ? '<span class="badge">تجريبي</span>' : ''}
        <span class="${v.status === 'suspended' ? 'status-off' : 'status-on'}">${v.status === 'suspended' ? 'موقوفة' : 'مفعّلة'}</span></div>
      <p class="muted" style="margin:4px 0 10px"><a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.url)}</a> · ${v.servicesCount} خدمة${v.address ? ` · ${esc(v.address)}` : ''}</p>${officeLine}
      <form class="edit row">
        <label class="field">اسم الجهة<input name="name" value="${name}"></label>
        <label class="field">العنوان<input name="address" value="${esc(v.address || '')}"></label>
        <label class="field">واتساب<input name="whatsapp" value="${esc(v.whatsapp || '')}" dir="ltr"></label>
        <button class="btn ghost sm" type="submit" style="flex:0 0 auto">حفظ</button>
      </form>
      <form class="pw row" style="margin-top:10px">
        <label class="field">كلمة مرور لوحة الجهة الجديدة<input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
        <button class="btn ghost sm" type="submit" style="flex:0 0 auto">حفظ كلمة المرور</button>
      </form>
      <div class="row" style="margin-top:10px">
        <button type="button" class="btn ghost sm" data-copy-link>نسخ رابط الجهة</button>
        <button type="button" class="btn ghost sm" data-copy-office>نسخ رابط تطبيق المكتب</button>
        ${v.telegramLinked ? '' : '<button type="button" class="btn ghost sm" data-act="claim">رابط ربط تلغرام المالك</button>'}
        <button type="button" class="btn ghost sm" data-act="extend">تفعيل 30 يوم بعد مراجعة الدفع</button>
        <button type="button" class="btn ghost sm" data-act="toggle">${v.status === 'suspended' ? 'تفعيل' : 'إيقاف'}</button>
        <button type="button" class="btn danger sm" data-act="delete">حذف الجهة</button>
      </div>
    </div>`;
  }

  function joinRequestRow(v) {
    const waDigits = String(v.whatsapp || '').replace(/[^\d]/g, '');
    const created = esc(String(v.createdAt || '').replace('T', ' ').slice(0, 16));
    const statusLabel = v.status === 'converted' ? 'تمت إضافتها كجهة' : (v.status === 'reviewed' ? 'تمت المراجعة' : (v.status === 'rejected' ? 'مرفوض' : 'جديد'));
        const sourceLine = `<p style="margin:4px 0"><span class="muted">المصدر:</span> ${v.source === 'telegram' ? 'تلغرام' : 'الموقع'}${v.publicCode ? ` · <span class="muted">رابط تطبيق المكتب الجاهز:</span> <span dir="ltr">/m/${esc(v.publicCode)}</span>` : ''}</p>`;
    const convertedLine = v.status === 'converted' && v.convertedSlug
      ? `<p style="margin:4px 0"><span class="muted">رابط الجهة:</span> <a href="/e/${esc(v.convertedSlug)}" target="_blank" rel="noopener" dir="ltr">/e/${esc(v.convertedSlug)}</a></p>`
      : '';
    const wa = waDigits.length >= 8
      ? ` · <a href="https://wa.me/${esc(waDigits)}" target="_blank" rel="noopener" dir="ltr">${esc(v.whatsapp)}</a>`
      : ` · ${esc(v.whatsapp || '')}`;
    return `<div class="entity join-request" data-join-id="${esc(v.id)}">
      <div><b>${esc(v.businessName)}</b> <span class="muted">${esc(TYPE_LABELS[v.type] || v.type || '')}</span> <span class="badge">${statusLabel}</span></div>
      <p class="muted" style="margin:4px 0 10px">${created}${v.city ? ` · ${esc(v.city)}` : ''}${wa}</p>
      <p style="margin:4px 0"><span class="muted">صاحب الطلب:</span> ${esc(v.requesterName || '')}</p>
      ${v.services ? `<p style="margin:4px 0"><span class="muted">الخدمات:</span> ${esc(v.services)}</p>` : ''}
      ${v.notes ? `<p style="margin:4px 0"><span class="muted">ملاحظات:</span> ${esc(v.notes)}</p>` : ''}
      ${sourceLine}
      ${convertedLine}
      <div class="row" style="margin-top:10px">
        ${v.status === 'converted' ? '' : `<button type="button" class="btn ghost sm" data-join-convert>حوّله لجهة</button><button type="button" class="btn ghost sm" data-join-toggle>${v.status === 'reviewed' ? 'إرجاع كجديد' : 'تعليم كتمت المراجعة'}</button>`}
        <button type="button" class="btn danger sm" data-join-delete>حذف الطلب</button>
      </div>
    </div>`;
  }

  function slideRow(v) {
    const kindLabel = v.kind === 'promo' ? 'ترويجية (لحجز)' : 'إعلانية';
    const windowLine = (v.startDate || v.endDate) ? ` · من ${esc(v.startDate || '…')} إلى ${esc(v.endDate || '…')}` : '';
    return `<div class="entity slide-row" data-slide-id="${esc(v.id)}">
      <div><b>${esc(v.title)}</b> <span class="muted">${kindLabel}</span> <span class="badge">${esc(v.badge || (v.kind === 'ad' ? 'إعلان' : 'من حجز'))}</span> <span class="${v.active === false ? 'status-off' : 'status-on'}">${v.active === false ? 'موقوفة' : 'مفعّلة'}</span></div>
      <p class="muted" style="margin:4px 0 10px">${esc(v.subtitle || '')}${windowLine} · الهدف: <span dir="ltr">${esc(v.target || '')}</span></p>
      <form class="slide-edit grid">
        <label class="field">نوع الشريحة<select name="kind"><option value="promo"${v.kind === 'promo' ? ' selected' : ''}>ترويجية لحجز نفسه</option><option value="ad"${v.kind === 'ad' ? ' selected' : ''}>إعلانية (لمن يريد الإعلان عندنا)</option></select></label>
        <label class="field">العنوان<input name="title" value="${esc(v.title || '')}" required></label>
        <label class="field">النص الصغير<input name="subtitle" value="${esc(v.subtitle || '')}"></label>
        <label class="field">الشارة<input name="badge" value="${esc(v.badge || '')}" placeholder="من حجز / إعلان"></label>
        <label class="field">زر الشريحة<input name="cta" value="${esc(v.cta || '')}"></label>
        <label class="field">الهدف (رابط داخلي / أو رابط جهة)<input name="target" dir="ltr" value="${esc(v.target || '')}" placeholder="/join أو clinic-tajribi" required></label>
        <label class="field">رابط صورة (اختياري)<input name="imageUrl" dir="ltr" type="url" value="${esc(v.imageUrl || '')}"></label>
        <label class="field">من تاريخ (اختياري)<input name="startDate" type="date" dir="ltr" value="${esc(v.startDate || '')}"></label>
        <label class="field">إلى تاريخ (اختياري)<input name="endDate" type="date" dir="ltr" value="${esc(v.endDate || '')}"></label>
        <label class="row" style="align-items:center"><input name="active" type="checkbox"${v.active === false ? '' : ' checked'} style="width:auto"> الشريحة مفعّلة وتظهر في الرئيسية</label>
        <div><button class="btn ghost sm" type="submit">حفظ الشريحة</button></div>
      </form>
      <div class="row" style="margin-top:10px">
        <button type="button" class="btn ghost sm" data-slide-toggle>${v.active === false ? 'تفعيل' : 'إيقاف'}</button>
        <button type="button" class="btn danger sm" data-slide-delete>حذف الشريحة</button>
      </div>
    </div>`;
  }

  async function renderPanel() {
    const [{ entities }, { requests, newCount }, { slides }] = await Promise.all([
      api('GET', '/api/central/entities'),
      api('GET', '/api/central/join-requests'),
      api('GET', '/api/central/slides'),
    ]);
    const slideList = Array.isArray(slides) ? slides : [];
    const joinRequests = Array.isArray(requests) ? requests : [];
    const newCountValue = typeof newCount === 'number' ? newCount : joinRequests.filter((x) => x.status === 'new').length;
    let convertingJoinId = '';
    app.innerHTML = `
    <div class="card">
      <h2>إضافة جهة جديدة</h2>
      <form id="create" class="grid">
        <p class="muted" id="convert-note" hidden style="margin:0"></p>
        <label class="field">اسم الجهة<input name="name" required></label>
        <label class="field">نوع الجهة<select name="type">
          <option value="men_salon">صالون تجميل رجالي</option><option value="women_salon">صالون تجميل نسائي</option>
          <option value="dental_clinic">عيادة أسنان</option><option value="doctor_clinic">عيادة أطباء</option><option value="park_chalet">منتزه وشاليهات</option><option value="hotel">فندق</option><option value="travel_tourism">مكتب سفريات وسياحة</option><option value="transport">خدمات نقل</option>
          <option value="coach">مدرب / كوتش</option><option value="other">خدمات أخرى</option>
        </select></label>
        <label class="field">رابط الجهة (اختياري، إنجليزي صغير)<input name="slug" dir="ltr" placeholder="my-shop"></label>
        <label class="field">العنوان<input name="address"></label>
        <label class="field">واتساب<input name="whatsapp" dir="ltr"></label>
        <label class="field">نبذة عن الجهة (تظهر في صفحتها)<input name="tagline" maxlength="160" placeholder="مثال: قص وصبغة وعناية بالشعر"></label>
        <label class="field">كلمة مرور لوحة الجهة<input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
        <label class="row" style="align-items:center"><input name="sample" type="checkbox" checked style="width:auto"> أضف خدمات تجريبية جاهزة</label>
        <div><button class="btn" type="submit">إضافة جهة</button></div>
      </form>
      <p class="muted">رابط صفحة كل جهة بيكون /e/&lt;slug&gt; ولوحتها /e/&lt;slug&gt;/admin</p>
    </div>
    <div class="card">
      <h2>طلبات الإضافة <span class="badge" data-new-count>طلبات جديدة: ${newCountValue}</span></h2>
      ${joinRequests.length ? joinRequests.map(joinRequestRow).join('') : '<p class="muted">ما في طلبات إضافة بعد</p>'}
    </div>
    <div class="card">
      <h2>شرائح الإعلانات</h2>
      <p class="muted">وحدة «ترويجية» لتسويق حجز نفسه وخدماته، ووحدة «إعلانية» لمن يريد الإعلان عندنا. الشريحة الموقوفة أو المنتهية ما تظهر في الرئيسية. الهدف لازم يكون رابطًا داخليًا في حجز فقط.</p>
      <form id="slide-create" class="grid">
        <label class="field">نوع الشريحة<select name="kind"><option value="promo">ترويجية لحجز نفسه</option><option value="ad">إعلانية (لمن يريد الإعلان عندنا)</option></select></label>
        <label class="field">العنوان<input name="title" required></label>
        <label class="field">النص الصغير<input name="subtitle"></label>
        <label class="field">الشارة<input name="badge" placeholder="من حجز / إعلان"></label>
        <label class="field">زر الشريحة<input name="cta" placeholder="مثال: احجز الآن"></label>
        <label class="field">الهدف (رابط داخلي / أو رابط جهة)<input name="target" dir="ltr" placeholder="/join أو clinic-tajribi" required></label>
        <label class="field">رابط صورة (اختياري)<input name="imageUrl" dir="ltr" type="url"></label>
        <label class="field">من تاريخ (اختياري)<input name="startDate" type="date" dir="ltr"></label>
        <label class="field">إلى تاريخ (اختياري)<input name="endDate" type="date" dir="ltr"></label>
        <label class="row" style="align-items:center"><input name="active" type="checkbox" checked style="width:auto"> الشريحة مفعّلة وتظهر في الرئيسية</label>
        <div><button class="btn" type="submit">إضافة شريحة</button></div>
      </form>
      ${slideList.length ? slideList.map(slideRow).join('') : '<p class="muted">ما في شرائح بعد</p>'}
    </div>
    <div class="card">
      <h2>الجهات</h2>
      ${entities.length ? entities.map(entityRow).join('') : '<p class="muted">ما في جهات بعد</p>'}
      <div class="row" style="margin-top:14px"><button type="button" class="btn ghost sm" id="logout" style="flex:0 0 auto">تسجيل الخروج</button></div>
    </div>`;

    document.getElementById('logout').addEventListener('click', async () => {
      try { await api('POST', '/api/central/logout', {}); } catch { /* ignore */ }
      boot();
    });

    document.getElementById('create').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const created = await api('POST', '/api/central/entities', {
          name: f.name.value, type: f.type.value, slug: f.slug.value.trim() || undefined,
          address: f.address.value, whatsapp: f.whatsapp.value, password: f.password.value,
          tagline: f.tagline ? f.tagline.value : '',
          sample: f.sample.checked,
        });
        if (convertingJoinId) {
          await api('PUT', `/api/central/join-requests/${encodeURIComponent(convertingJoinId)}`, { status: 'converted', slug: created.slug });
          convertingJoinId = '';
        }
        renderPanel();
      } catch (err) { showError(err); }
    });

    app.querySelectorAll('.entity[data-id]').forEach((row) => {
      const id = row.dataset.id;
      const view = entities.find((v) => v.id === id);
      if (!view) return;
      const copyBtn = row.querySelector('[data-copy-link]');
      if (copyBtn) copyBtn.addEventListener('click', async () => {
        const url = window.location.origin + view.url;
        try { await navigator.clipboard.writeText(url); copyBtn.textContent = 'نُسخ الرابط'; }
        catch { prompt('انسخ رابط الجهة:', url); }
      });
      const copyOfficeBtn = row.querySelector('[data-copy-office]');
      if (copyOfficeBtn) copyOfficeBtn.addEventListener('click', async () => {
        const url = window.location.origin + (view.officeUrl || view.url);
        try { await navigator.clipboard.writeText(url); copyOfficeBtn.textContent = 'نُسخ رابط التطبيق'; }
        catch { prompt('انسخ رابط تطبيق المكتب:', url); }
      });
      const claimBtn = row.querySelector('[data-act="claim"]');
      if (claimBtn) claimBtn.addEventListener('click', async () => {
        if (!confirm('إنشاء رابط ربط تلغرام جديد لمالك هذه الجهة؟ الرابط السابق (إن وجد) بيبطل. أرسل الرابط لمالك الجهة فقط.')) return;
        try {
          const claim = await api('POST', `/api/central/entities/${encodeURIComponent(id)}/telegram-claim`, {});
          const until = claim.expiresAt ? String(claim.expiresAt).slice(0, 10) : '';
          claimBtn.textContent = 'نُسخ رابط الربط';
          try { await navigator.clipboard.writeText(claim.url); }
          catch { prompt(`رابط ربط مالك «${view.name}» بتلغرام (صالح حتى ${until}) — انسخه وأرسله للمالك فقط:`, claim.url); }
        } catch (err) { showError(err); }
      });
      const extendBtn = row.querySelector('[data-act="extend"]');
      if (extendBtn) extendBtn.addEventListener('click', async () => {
        if (!confirm('تفعيل 30 يوم لهذا المكتب بعد مراجعة تحويل 3000 ريال يدويا؟')) return;
        try {
          await api('PUT', `/api/central/entities/${encodeURIComponent(id)}`, { subscriptionAction: 'extend30' });
          renderPanel();
        } catch (err) { showError(err); }
      });
      row.querySelector('.edit').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('PUT', `/api/central/entities/${encodeURIComponent(id)}`, { name: e.target.name.value, address: e.target.address.value, whatsapp: e.target.whatsapp.value });
          renderPanel();
        } catch (err) { showError(err); }
      });
      row.querySelector('.pw').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('POST', `/api/central/entities/${encodeURIComponent(id)}/password`, { password: e.target.password.value });
          renderPanel();
        } catch (err) { showError(err); }
      });
      row.querySelector('[data-act="toggle"]').addEventListener('click', async () => {
        try {
          await api('PUT', `/api/central/entities/${encodeURIComponent(id)}`, { status: view.status === 'suspended' ? 'active' : 'suspended' });
          renderPanel();
        } catch (err) { showError(err); }
      });
      row.querySelector('[data-act="delete"]').addEventListener('click', async () => {
        const typed = prompt(`لحذف هذه الجهة اكتب رابطها كاملًا كما هو: ${view.slug}`);
        if (typed === null) return;
        try {
          await api('DELETE', `/api/central/entities/${encodeURIComponent(id)}`, { confirm: typed.trim() });
          renderPanel();
        } catch (err) { showError(err); }
      });
    });

    app.querySelectorAll('.join-request').forEach((row) => {
      const id = row.dataset.joinId;
      const view = joinRequests.find((v) => v.id === id);
      if (!view) return;
      const convertBtn = row.querySelector('[data-join-convert]');
      if (convertBtn) convertBtn.addEventListener('click', () => {
        const f = document.getElementById('create');
        if (!f) return;
        convertingJoinId = id;
        f.name.value = view.businessName || '';
        f.type.value = view.type || 'other';
        f.slug.value = '';
        f.address.value = view.city || '';
        f.whatsapp.value = view.whatsapp || '';
        if (f.tagline) f.tagline.value = String(view.services || '').slice(0, 160);
        f.password.value = '';
        const note = document.getElementById('convert-note');
        if (note) {
          note.textContent = 'حوّلت طلب «' + (view.businessName || '') + '» — راجع البيانات، اكتب كلمة مرور لوحة الجهة بنفسك واضغط «إضافة جهة». ما بينشأ شي قبل ما تضغطها. بعد التفعيل تبدأ تجربة مجانية 30 يوم ويجهز رابط تطبيق المكتب المستقل.';
          note.hidden = false;
        }
        f.scrollIntoView({ behavior: 'smooth', block: 'start' });
        f.password.focus();
      });
      const toggleBtn = row.querySelector('[data-join-toggle]');
      if (toggleBtn) toggleBtn.addEventListener('click', async () => {
        try {
          await api('PUT', `/api/central/join-requests/${encodeURIComponent(id)}`, { status: view.status === 'reviewed' ? 'new' : 'reviewed' });
          renderPanel();
        } catch (err) { showError(err); }
      });
      const deleteBtn = row.querySelector('[data-join-delete]');
      if (deleteBtn) deleteBtn.addEventListener('click', async () => {
        if (!confirm('حذف طلب الإضافة هذا من اللوحة؟')) return;
        try {
          await api('DELETE', `/api/central/join-requests/${encodeURIComponent(id)}`);
          if (convertingJoinId === id) convertingJoinId = '';
          renderPanel();
        } catch (err) { showError(err); }
      });
    });
    const slidePayload = (f) => ({
      kind: f.kind.value, title: f.title.value, subtitle: f.subtitle.value,
      badge: f.badge.value, cta: f.cta.value, target: f.target.value,
      imageUrl: f.imageUrl.value, active: f.active.checked,
      startDate: f.startDate.value || '', endDate: f.endDate.value || '',
    });
    const slideCreate = document.getElementById('slide-create');
    if (slideCreate) slideCreate.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/central/slides', slidePayload(e.target));
        renderPanel();
      } catch (err) { showError(err); }
    });
    app.querySelectorAll('.slide-row').forEach((row) => {
      const id = row.dataset.slideId;
      const view = slideList.find((v) => v.id === id);
      if (!view) return;
      const form = row.querySelector('.slide-edit');
      if (form) form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('PUT', `/api/central/slides/${encodeURIComponent(id)}`, slidePayload(e.target));
          renderPanel();
        } catch (err) { showError(err); }
      });
      const toggleBtn = row.querySelector('[data-slide-toggle]');
      if (toggleBtn) toggleBtn.addEventListener('click', async () => {
        try {
          await api('PUT', `/api/central/slides/${encodeURIComponent(id)}`, { active: view.active === false });
          renderPanel();
        } catch (err) { showError(err); }
      });
      const deleteBtn = row.querySelector('[data-slide-delete]');
      if (deleteBtn) deleteBtn.addEventListener('click', async () => {
        if (!confirm('حذف هذه الشريحة من الرئيسية؟')) return;
        try {
          await api('DELETE', `/api/central/slides/${encodeURIComponent(id)}`);
          renderPanel();
        } catch (err) { showError(err); }
      });
    });
  }

  async function boot() {
    try {
      const state = await api('GET', '/api/central/state');
      if (!state.configured) return renderLocked();
      if (!state.authed) return renderLogin();
      return renderPanel();
    } catch (err) {
      app.innerHTML = '<div class="card"><p class="muted">تعذّر فتح لوحة المالك. حدّث الصفحة وحاول من جديد.</p></div>';
      return showError(err);
    }
  }

  boot();
})();
