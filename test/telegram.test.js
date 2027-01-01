'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createUnifiedApp } = require('../src/unified');
const { createApp } = require('../src/app');
const { parseSupervisorIds, validateInitData } = require('../src/telegram');

const TOKEN = 'test-bot-token';
const SUPERVISOR = 999000111;
const OWNER = 555000111;
const CUSTOMER = 555001222;
const BASE_URL = 'https://hajz.example.test';

let server;
let base;
let dir;
let appU;
let clock = { date: '2026-11-02', minutes: 8 * 60, ms: Date.parse('2026-11-02T05:00:00Z') };

let seqNo = 0;
const sent = [];
const edits = [];
const photos = [];
const callbacks = [];
const webhookCalls = [];
const fakeClient = {
  configured: true,
  async sendMessage(chatId, text, opts = {}) { const m = { seq: ++seqNo, chatId: String(chatId), text: String(text), opts }; sent.push(m); return { message_id: 1000 + sent.length }; },
  async editMessageText(chatId, messageId, text, opts = {}) { edits.push({ seq: ++seqNo, chatId: String(chatId), messageId, text: String(text), opts }); return {}; },
  async answerCallbackQuery(id, text) { callbacks.push({ id, text }); return {}; },
  async sendPhotoBuffer(chatId, buffer, opts = {}) { photos.push({ chatId: String(chatId), caption: opts.caption || '', bytes: buffer.length }); return {}; },
  async getUpdates() { return []; },
  async downloadFile(fileId) { return { buffer: Buffer.from('fake-png-bytes'), filePath: 'photos/' + String(fileId || 'x') + '.png', mimeType: 'image/png', ext: 'png' }; },
  async setWebhook(url, secret) { webhookCalls.push({ url, secret }); return true; },
  async deleteWebhook() { return true; },
};

let mid = 0;
let cbSeq = 0;
const fromOf = (id) => (id === OWNER
  ? { id, first_name: 'أحمد', last_name: 'المالك', username: 'owner_test' }
  : { id, first_name: 'زائر', last_name: 'حجز' });
const msgUpdate = (userId, text) => {
  mid += 1;
  return { update_id: 5000 + mid, message: { message_id: mid, from: fromOf(userId), chat: { id: userId, type: 'private' }, text } };
};
const cbUpdate = (userId, data) => {
  cbSeq += 1;
  return { update_id: 9000 + cbSeq, callback_query: { id: 'cb-' + cbSeq, from: fromOf(userId), message: { message_id: 7000 + cbSeq, chat: { id: userId, type: 'private' } }, data } };
};
const handle = (u) => appU.locals.telegram.handleUpdate(u);
const mergedTo = (id) => [...sent, ...edits].filter((m) => m.chatId === String(id)).sort((a, b) => a.seq - b.seq);
const textsTo = (id) => mergedTo(id).map((m) => m.text).join('\n---\n');
const lastTextTo = (id) => { const all = mergedTo(id); return all.length ? all[all.length - 1].text : ''; };
const readRequests = () => JSON.parse(fs.readFileSync(path.join(dir, 'join-requests.json'), 'utf8')).requests;
const bySlug = (slug) => appU.locals.unified.bySlug(slug);
const entityStore = (entity) => appU.locals.unified.appFor(entity).locals.store;

function makeInitData(userId, opts = {}) {
  const authDate = opts.authDate != null ? opts.authDate : Math.floor(Date.now() / 1000);
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('query_id', 'AAEtest');
  params.set('user', JSON.stringify({ id: userId, first_name: 'Test', is_bot: false }));
  const keys = [...params.keys()].sort();
  const dataCheck = keys.map((k) => `${k}=${params.get(k)}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(opts.token || TOKEN).digest();
  const hash = crypto.createHmac('sha256', secret).update(dataCheck).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

async function http(pathname, init = {}) {
  const res = await fetch(base + pathname, { redirect: 'manual', ...init });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, text, json, headers: res.headers, location: res.headers.get('location') };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hajz-telegram-'));
  appU = createUnifiedApp({
    dataDir: dir,
    createApp,
    clock: () => clock,
    centralPassword: 'central-secret',
    seedDemo: false,
    quiet: true,
    telegramBotToken: TOKEN,
    telegramClient: fakeClient,
    supervisorIds: [String(SUPERVISOR)],
    publicBaseUrl: BASE_URL,
    telegramPolling: false,
    telegramWebhookSecret: 'whsec-test',
  });
  server = appU.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('initData validation accepts a correctly signed payload and rejects tampered or stale ones', () => {
  const good = validateInitData(makeInitData(CUSTOMER), TOKEN);
  assert.ok(good, 'valid initData accepted');
  assert.equal(good.user.id, CUSTOMER);
  assert.equal(validateInitData(makeInitData(CUSTOMER, { token: 'other-token' }), TOKEN), null, 'wrong token rejected');
  const old = makeInitData(CUSTOMER, { authDate: Math.floor(Date.now() / 1000) - 90000 });
  assert.equal(validateInitData(old, TOKEN), null, 'stale initData rejected');
  assert.equal(validateInitData('not-a-query', TOKEN), null);
  assert.deepEqual([...parseSupervisorIds('1, 2 3\n4')], ['1', '2', '3', '4']);
  assert.deepEqual([...parseSupervisorIds([5, '6'])], ['5', '6']);
});

test('bot flow: customer menu, office registration pending, supervisor approval, independent office link', async () => {
  assert.equal(appU.locals.telegram.enabled, true);

  await handle(msgUpdate(CUSTOMER, '/start'));
  const homeTextAll = textsTo(CUSTOMER);
  assert.ok(homeTextAll.includes('أهلا بك في حجز'), 'customer /start menu');
  const homeButtons = JSON.stringify([...sent, ...edits].filter((m) => m.chatId === String(CUSTOMER)));
  assert.ok(homeButtons.includes('"web_app"'), 'customer menu has a Mini App button');
  assert.ok(homeButtons.includes(BASE_URL + '/'), 'Mini App button opens Hajz home');

  // Office owner registers through Telegram: stays pending, prepared office link is issued.
  await handle(msgUpdate(OWNER, '/start'));
  await handle(cbUpdate(OWNER, 'register_office'));
  await handle(msgUpdate(OWNER, 'صالون النور التجريبي'));
  await handle(cbUpdate(OWNER, 'reg_type:women_salon'));
  await handle(msgUpdate(OWNER, 'صنعاء، شارع حدة'));
  await handle(msgUpdate(OWNER, '+967777000111'));
  await handle(msgUpdate(OWNER, '-'));
  await handle(msgUpdate(OWNER, 'قص وصبغة وعناية بالشعر'));
  await handle(msgUpdate(OWNER, '-'));
  assert.ok(lastTextTo(OWNER).includes('بانتظار اعتماد المشرف'), 'registration stays pending approval');
  let requests = readRequests().filter((r) => r.source === 'telegram');
  assert.equal(requests.length, 1);
  const reqItem = requests[0];
  assert.equal(reqItem.status, 'new');
  assert.match(reqItem.publicCode, /^m[0-9a-f]{12}$/, 'prepared independent office code');
  assert.equal(reqItem.telegramOwnerId, String(OWNER));
  assert.ok(textsTo(SUPERVISOR).includes('طلب إضافة مكتب جديد'), 'supervisor notified about the new request');
  assert.ok(JSON.stringify(sent).includes('sup_approve:' + reqItem.id), 'supervisor message has approve button');

  // Duplicate pending request with the same WhatsApp is refused.
  await handle(cbUpdate(OWNER, 'register_office'));
  await handle(msgUpdate(OWNER, 'صالون آخر بنفس الرقم'));
  await handle(cbUpdate(OWNER, 'reg_type:women_salon'));
  await handle(msgUpdate(OWNER, 'صنعاء'));
  await handle(msgUpdate(OWNER, '+967777000111'));
  await handle(msgUpdate(OWNER, 'صاحب ثاني'));
  await handle(msgUpdate(OWNER, 'خدمات أخرى كثيرة'));
  await handle(msgUpdate(OWNER, '-'));
  assert.ok(lastTextTo(OWNER).includes('طلب معلق'), 'duplicate pending registration refused');
  assert.equal(readRequests().filter((r) => r.source === 'telegram').length, 1, 'no duplicate request stored');

  // A non-supervisor cannot approve.
  await handle(cbUpdate(CUSTOMER, 'sup_approve:' + reqItem.id));
  assert.ok(lastTextTo(CUSTOMER).includes('للمشرف فقط'), 'non-supervisor approval refused');
  assert.equal(readRequests().find((r) => r.id === reqItem.id).status, 'new');

  // Supervisor approves: office provisioned with a 30-day trial and the prepared link.
  await handle(cbUpdate(SUPERVISOR, 'sup_joins'));
  assert.ok(lastTextTo(SUPERVISOR).includes('صالون النور التجريبي'), 'supervisor joins list shows the request');
  await handle(cbUpdate(SUPERVISOR, 'sup_approve:' + reqItem.id));
  const approved = readRequests().find((r) => r.id === reqItem.id);
  assert.equal(approved.status, 'converted');
  const entity = bySlug(approved.convertedSlug);
  assert.ok(entity, 'office entity created on approval');
  assert.equal(entity.publicCode, reqItem.publicCode, 'prepared code kept after approval');
  assert.equal(entity.telegramOwnerId, String(OWNER));
  assert.equal(entity.subscription.state, 'trial', 'one free month starts at approval');
  assert.ok(entity.subscription.trialEndsAt > entity.subscription.startedAt);
  assert.ok(textsTo(OWNER).includes('/m/' + entity.publicCode), 'owner receives independent office link');
  assert.ok(JSON.stringify(mergedTo(OWNER)).includes('"callback_data":"owner_panel"'), 'approval notification to owner carries the مكتبي button');
  // The approval notification also carries the office app password (shown
  // once); it opens the web dashboard, a wrong one does not.
  const pwMatch = textsTo(OWNER).match(/كلمة مرور لوحة تحكم تطبيقك: ([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})/);
  assert.ok(pwMatch, 'approval notification carries the office app password once');
  const issuedPassword = pwMatch[1];
  const pwLogin = await http('/e/' + entity.slug + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' }, body: JSON.stringify({ password: issuedPassword }) });
  assert.equal(pwLogin.status, 200, 'issued app password opens the office web dashboard: ' + pwLogin.text.slice(0, 160));
  const badPwLogin = await http('/e/' + entity.slug + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' }, body: JSON.stringify({ password: 'wrong-pass-123' }) });
  assert.equal(badPwLogin.status, 401, 'wrong app password rejected');
  assert.ok(entity.slug.startsWith('office-'), 'generated office slug');

  const officePage = await http('/m/' + entity.publicCode);
  assert.equal(officePage.status, 302);
  assert.equal(officePage.location, '/e/' + entity.slug);
  const page = await http('/e/' + entity.slug);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('صالون النور التجريبي'), 'office page serves after approval');
  assert.ok(page.text.includes('telegram-web-app.js'), 'booking page loads Telegram WebApp script');

  await handle(msgUpdate(CUSTOMER, '/start office_' + entity.publicCode));
  assert.ok(lastTextTo(CUSTOMER).includes('صالون النور التجريبي'), 'deep link opens the office for customers');

  // Owner panel isolation: linked owner gets the panel, a stranger does not.
  await handle(cbUpdate(OWNER, 'owner_panel'));
  assert.ok(lastTextTo(OWNER).includes('صالون النور التجريبي'), 'owner panel opens for the linked owner');
  await handle(cbUpdate(CUSTOMER, 'owner_panel'));
  assert.ok(lastTextTo(CUSTOMER).includes('غير مربوط بمكتب'), 'stranger has no office panel');

  // The linked owner can issue a fresh app password from the bot panel: the
  // new one opens the dashboard and the previous issued one stops working.
  await handle(cbUpdate(OWNER, 'owner_password'));
  const rotMatch = lastTextTo(OWNER).match(/كلمة مرور جديدة للوحة تحكم تطبيق مكتبك: ([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})/);
  assert.ok(rotMatch, 'owner panel issues a fresh app password');
  assert.notEqual(rotMatch[1], issuedPassword, 'fresh password differs from the issued one');
  const oldLogin = await http('/e/' + entity.slug + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' }, body: JSON.stringify({ password: issuedPassword }) });
  assert.equal(oldLogin.status, 401, 'previous app password stops working after rotation');
  const newLogin = await http('/e/' + entity.slug + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' }, body: JSON.stringify({ password: rotMatch[1] }) });
  assert.equal(newLogin.status, 200, 'fresh app password opens the dashboard');
  await handle(cbUpdate(CUSTOMER, 'owner_password'));
  assert.ok(lastTextTo(CUSTOMER).includes('غير مربوط بمكتب'), 'stranger cannot issue an app password');
  assert.ok(JSON.stringify(mergedTo(OWNER)).includes('"callback_data":"owner_password"'), 'owner keyboard carries the app password button');

  // Owner /start after approval: linked-office line + مكتبي button labelled with the office name.
  await handle(msgUpdate(OWNER, '/start'));
  assert.ok(lastTextTo(OWNER).includes('عندك مكتب مربوط بحسابك'), 'owner /start announces the linked office');
  assert.ok(JSON.stringify(mergedTo(OWNER).slice(-2)).includes('مكتبي: صالون النور'), 'owner /start shows مكتبي button with the office name');

  // Legacy unlinked office backfills its Telegram owner from the converted join request.
  entity.telegramOwnerId = '';
  entity.telegramChatId = '';
  appU.locals.unified.ensureOfficeFields(entity);
  assert.equal(entity.telegramOwnerId, String(OWNER), 'unlinked office backfills owner from converted join request');

  // Owner adds and edits a service from Telegram only for their own office.
  const store = entityStore(entity);
  await handle(cbUpdate(OWNER, 'owner_add_service'));
  await handle(msgUpdate(OWNER, 'خدمة اختبار البوت'));
  await handle(msgUpdate(OWNER, '1234'));
  await handle(msgUpdate(OWNER, '45'));
  const added = store.sorted('services').find((s) => s.name === 'خدمة اختبار البوت');
  assert.ok(added, 'service added from Telegram');
  assert.equal(added.price, 1234);
  assert.equal(added.duration, 45);
  await handle(cbUpdate(OWNER, 'svc_price:' + added.id));
  await handle(msgUpdate(OWNER, '2345'));
  assert.equal(store.get('services', added.id).price, 2345, 'service price edited from Telegram');

  // QR for the independent office link.
  const photosBefore = photos.length;
  await handle(cbUpdate(OWNER, 'owner_qr'));
  assert.equal(photos.length, photosBefore + 1, 'QR photo sent');
  assert.ok(photos[photos.length - 1].caption.includes('/m/' + entity.publicCode), 'QR caption carries the office link');
  assert.ok(photos[photos.length - 1].bytes > 0);

  // Booking from the Mini App: validated Telegram identity is stored, customer and owner are notified.
  const sentBefore = sent.length;
  const bookingRes = await http('/e/' + entity.slug + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' },
    body: JSON.stringify({
      serviceId: added.id,
      date: '2026-11-03',
      start: 600,
      customer: { name: 'زبون اختبار', phone: '+967777123456', email: '', notes: '' },
      telegramInitData: makeInitData(CUSTOMER),
    }),
  });
  assert.equal(bookingRes.status, 200, 'booking created: ' + bookingRes.text.slice(0, 200));
  const stored = store.bookings.find((b) => b.serviceId === added.id);
  assert.ok(stored, 'booking stored in the office tenant');
  assert.equal(stored.telegramId, String(CUSTOMER), 'validated Telegram id stored on the booking');
  assert.equal(stored.source, 'telegram');
  assert.equal(stored.status, 'pending', 'platform booking waits for owner confirmation instead of auto-confirming');
  assert.equal(bookingRes.json.status, 'pending', 'API reports the pending status to the customer page');
  const newTexts = sent.slice(sentBefore);
  const custTexts = newTexts.filter((m) => m.chatId === String(CUSTOMER));
  assert.ok(custTexts.some((m) => m.text.includes('تم استلام طلبك بانتظار التأكيد')), 'customer gets a received-pending receipt at creation');
  assert.ok(!custTexts.some((m) => m.text.includes('تم تأكيد حجزك')), 'customer is NOT told the booking is confirmed before the owner acts');
  const ownerAlert = newTexts.find((m) => m.chatId === String(OWNER) && m.text.includes('حجز جديد وصل لمكتبك'));
  assert.ok(ownerAlert, 'office owner Telegram alert sent');
  assert.ok(JSON.stringify(ownerAlert.opts).includes('"callback_data":"bk_confirm:' + stored.no + '"'), 'owner alert carries a confirm button');
  assert.ok(JSON.stringify(ownerAlert.opts).includes('"callback_data":"bk_reject:' + stored.no + '"'), 'owner alert carries a reject button');
  // The customer's WhatsApp button carries the full details to the office (link text only, nothing sent).
  const waText = decodeURIComponent(String(bookingRes.json.whatsappUrl).split('text=')[1] || '');
  assert.ok(waText.includes(store.settings.name), 'WhatsApp text names the office');
  assert.ok(waText.includes('خدمة اختبار البوت'), 'WhatsApp text names the service');
  assert.ok(waText.includes('45'), 'WhatsApp text includes the duration');
  assert.ok(waText.includes('2345'), 'WhatsApp text includes the price');
  assert.ok(waText.includes('زبون اختبار'), 'WhatsApp text includes the customer name');
  assert.ok(waText.includes('+967777123456'), 'WhatsApp text includes the customer phone');
  assert.ok(waText.includes('/b/' + stored.token), 'WhatsApp text includes the manage link');
  assert.ok(waText.includes('منتظر تأكيدك'), 'WhatsApp text wording stays pending-compatible before owner confirmation');
  // A stranger pressing confirm does nothing.
  await handle(cbUpdate(CUSTOMER, 'bk_confirm:' + stored.no));
  assert.equal(store.getBooking(stored.id).status, 'pending', 'non-owner cannot confirm the booking');
  // The owner confirms from Telegram: status flips and only then the customer is told.
  const beforeConfirm = sent.length;
  await handle(cbUpdate(OWNER, 'bk_confirm:' + stored.no));
  assert.equal(store.getBooking(stored.id).status, 'confirmed', 'owner Telegram confirm marks the booking confirmed');
  assert.ok(sent.slice(beforeConfirm).some((m) => m.chatId === String(CUSTOMER) && m.text.includes('تم تأكيد حجزك')), 'customer confirmation sent after owner confirm');
  assert.ok(lastTextTo(OWNER).includes('تم تأكيد الحجز #' + stored.no), 'owner sees the confirmation result in the bot panel');
  // Second booking, rejected by the owner from Telegram.
  const rejRes = await http('/e/' + entity.slug + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' },
    body: JSON.stringify({
      serviceId: added.id,
      date: '2026-11-03',
      start: 660,
      customer: { name: 'زبون مرفوض', phone: '+967777999888', email: '', notes: '' },
      telegramInitData: makeInitData(CUSTOMER),
    }),
  });
  assert.equal(rejRes.status, 200, 'second booking created: ' + rejRes.text.slice(0, 200));
  const rej = store.bookings.find((b) => b.no === rejRes.json.no);
  assert.ok(rej && rej.status === 'pending', 'second booking starts pending');
  const beforeReject = sent.length;
  await handle(cbUpdate(OWNER, 'bk_reject:' + rej.no));
  assert.equal(store.getBooking(rej.id).status, 'cancelled', 'owner Telegram reject cancels the booking');
  assert.ok(sent.slice(beforeReject).some((m) => m.chatId === String(CUSTOMER) && m.text.includes('تم رفض حجزك')), 'customer rejection sent after owner reject');
  await handle(cbUpdate(CUSTOMER, 'customer_bookings'));
  assert.ok(lastTextTo(CUSTOMER).includes('خدمة اختبار البوت'), 'customer sees their Telegram booking in chat');

  // Subscription: price and wallet shown, payment report stays pending until supervisor extends.
  await handle(cbUpdate(OWNER, 'owner_subscription'));
  const subText = lastTextTo(OWNER);
  assert.ok(subText.includes('3000 ريال'), 'subscription price shown');
  assert.ok(subText.includes('أول 14 يوم مجانًا'), '14-day trial shown');
  assert.ok(subText.includes('773201030'), 'wallet number shown');
  await handle(cbUpdate(OWNER, 'owner_paid'));
  assert.equal(bySlug(entity.slug).subscription.paymentReview, 'pending', 'payment report recorded as pending');
  assert.ok(textsTo(SUPERVISOR).includes('بلاغ تحويل اشتراك'), 'supervisor notified about payment report');
  await handle(cbUpdate(SUPERVISOR, 'sup_extend:' + entity.id));
  const afterExtend = bySlug(entity.slug);
  assert.equal(afterExtend.subscription.state, 'active', 'supervisor extension activates the office');
  assert.ok(afterExtend.subscription.paidUntil > afterExtend.subscription.trialEndsAt, 'paid period extends past the trial');
  assert.equal(afterExtend.subscription.paymentReview, 'approved');

  // Velid initData verify endpoint for Mini App pages.
  const verify = await http('/api/telegram/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: makeInitData(OWNER) }),
  });
  assert.equal(verify.status, 200);
  assert.equal(verify.json.ok, true);
  assert.equal(verify.json.office.slug, entity.slug);
  const badVerify = await http('/api/telegram/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: 'x=1' }),
  });
  assert.equal(badVerify.status, 401);

  // Webhook secret is enforced when configured.
  const noSecret = await http('/telegram/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(msgUpdate(SUPERVISOR, '/start')),
  });
  assert.equal(noSecret.status, 401, 'webhook without secret refused');
  const withSecret = await http('/telegram/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'whsec-test' },
    body: JSON.stringify(msgUpdate(SUPERVISOR, '/start')),
  });
  assert.equal(withSecret.status, 200);
  assert.ok(lastTextTo(SUPERVISOR).includes('أهلا بك في حجز'), 'webhook update handled');

  // Central manual conversion also starts the trial and keeps the prepared office link.
  const joinForm = await http('/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      businessName: 'عيادة المراجعة اليدوية', type: 'dental_clinic', city: 'صنعاء',
      requesterName: 'مالك العيادة', whatsapp: '+967777000222', services: 'معاينة وتنظيف', notes: '',
    }).toString(),
  });
  assert.equal(joinForm.status, 200);
  const webReq = readRequests().find((r) => r.businessName === 'عيادة المراجعة اليدوية');
  assert.ok(webReq && webReq.source === 'web' && webReq.publicCode, 'web request carries prepared office code');
  const login = await http('/api/central/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' },
    body: JSON.stringify({ password: 'central-secret' }),
  });
  assert.equal(login.status, 200);
  const centralCookie = (login.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(centralCookie, 'central session cookie issued');
  const created = await http('/api/central/entities', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hajz': '1', Cookie: centralCookie },
    body: JSON.stringify({ name: 'عيادة المراجعة اليدوية', type: 'dental_clinic', slug: 'clinic-manual-test', address: 'صنعاء', whatsapp: '+967777000222', password: 'office-pass-123', tagline: 'معاينة وتنظيف' }),
  });
  assert.equal(created.status, 201, 'central entity created: ' + created.text.slice(0, 200));
  assert.ok(created.json.publicCode && created.json.officeUrl === '/m/' + created.json.publicCode, 'central entity gets an office link');
  const converted = await http('/api/central/join-requests/' + webReq.id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Hajz': '1', Cookie: centralCookie },
    body: JSON.stringify({ status: 'converted', slug: 'clinic-manual-test' }),
  });
  assert.equal(converted.status, 200);
  const manual = bySlug('clinic-manual-test');
  assert.equal(manual.publicCode, webReq.publicCode, 'manual conversion keeps the prepared office code');
  assert.equal(manual.subscription.state, 'trial', 'manual conversion starts the free month');

  // Pause hides the office from customers; expiry hides it too, while the owner web panel still opens.
  await handle(cbUpdate(SUPERVISOR, 'sup_toggle:' + entity.id));
  assert.equal(bySlug(entity.slug).status, 'suspended');
  const pausedOffice = await http('/m/' + entity.publicCode);
  assert.equal(pausedOffice.status, 503, 'paused office link stops showing the office');
  await handle(cbUpdate(SUPERVISOR, 'sup_toggle:' + entity.id));
  assert.equal(bySlug(entity.slug).status, 'active');
  const paidUntilMs = Date.parse(bySlug(entity.slug).subscription.paidUntil);
  clock = { date: '2026-12-25', minutes: 8 * 60, ms: paidUntilMs + 864e5 };
  const expiredOffice = await http('/m/' + entity.publicCode);
  assert.equal(expiredOffice.status, 503, 'expired office link shows unavailable');
  const expiredPage = await http('/e/' + entity.slug);
  assert.equal(expiredPage.status, 503, 'expired office page hidden from customers');
  const expiredAdmin = await http('/e/' + entity.slug + '/admin');
  assert.equal(expiredAdmin.status, 200, 'owner web panel still opens after expiry');
  const home = await http('/');
  assert.ok(!home.text.includes('data-slug="' + entity.slug + '"'), 'expired office hidden from the directory');
});

test('office customization via Telegram, photo upload, and referral points', async () => {
  const REFERRER = 555002333;
  const REFERRED = 555003444;
  const ownerEntity = appU.locals.unified.db.entities.find((e) => String(e.telegramOwnerId || '') === String(OWNER));
  assert.ok(ownerEntity, 'owner entity from first test exists');
  const store = entityStore(ownerEntity);

  await handle(cbUpdate(OWNER, 'owner_custom'));
  assert.ok(lastTextTo(OWNER).includes('تخصيص المكتب'), 'customization panel opens');
  await handle(cbUpdate(OWNER, 'cust_color_0'));
  assert.equal(store.settings.color, '#0E515A', 'preset petrol color saved');
  assert.equal(store.settings.color2, '#1B7F89', 'preset petrol second color saved');
  await handle(cbUpdate(OWNER, 'cust_tog_search'));
  assert.equal(store.settings.showSearch, false, 'search hidden');
  await handle(cbUpdate(OWNER, 'cust_tog_search'));
  assert.equal(store.settings.showSearch, true, 'search shown again');
  await handle(cbUpdate(OWNER, 'cust_announce'));
  await handle(msgUpdate(OWNER, 'خصم الاختبار هذا الأسبوع'));
  assert.equal(store.settings.announcement, 'خصم الاختبار هذا الأسبوع', 'announcement saved');

  await handle(cbUpdate(OWNER, 'cust_logo'));
  mid += 1;
  await handle({ update_id: 500000 + mid, message: { message_id: mid, from: fromOf(OWNER), chat: { id: OWNER, type: 'private' }, photo: [{ file_id: 'logo1', width: 100, height: 100, file_size: 10 }] } });
  assert.ok(String(store.settings.logo || '').startsWith('/uploads/'), 'logo saved from Telegram photo: ' + store.settings.logo);
  assert.ok(fs.existsSync(path.join(store.uploadsDir, path.basename(store.settings.logo))), 'logo file written');
  await handle(cbUpdate(OWNER, 'cust_del_logo'));
  assert.equal(store.settings.logo, '', 'logo deleted');
  await handle(cbUpdate(OWNER, 'cust_restore'));
  assert.equal(store.settings.color, '#0E515A', 'restore defaults color');
  assert.equal(store.settings.color2, '#1B7F89', 'restore defaults second color');
  assert.equal(store.settings.announcement, '', 'restore defaults clears announcement');

  // A colour the office chose itself (and its announcement) survives a reload untouched.
  await handle(cbUpdate(OWNER, 'cust_color_custom'));
  await handle(msgUpdate(OWNER, '#123456,#654321'));
  assert.equal(store.settings.color, '#123456', 'custom colour saved');
  assert.equal(store.settings.color2, '#654321', 'custom second colour saved');
  await handle(cbUpdate(OWNER, 'cust_announce'));
  await handle(msgUpdate(OWNER, 'إعلان محفوظ للاختبار'));
  const ReloadedStore = require('../src/store').Store;
  const reloaded = new ReloadedStore(store.dir);
  assert.equal(reloaded.settings.color, '#123456', 'custom colour preserved after reload');
  assert.equal(reloaded.settings.color2, '#654321', 'custom second colour preserved after reload');
  assert.equal(reloaded.settings.announcement, 'إعلان محفوظ للاختبار', 'announcement preserved after reload');

  // Referral: code issued, no points before approval, 50 points after the referred office is approved.
  await handle(msgUpdate(REFERRER, '/start'));
  await handle(cbUpdate(REFERRER, 'referral_panel'));
  const panel = lastTextTo(REFERRER);
  assert.ok(panel.includes('نقاطي والإحالة'), 'referral panel opens');
  const code = (panel.match(/R[0-9A-F]{6,}/i) || [])[0];
  assert.ok(code, 'referral code issued: ' + panel);
  await handle(msgUpdate(REFERRED, '/start ' + code));
  await handle(cbUpdate(REFERRED, 'register_office'));
  await handle(msgUpdate(REFERRED, 'مكتب الإحالة التجريبي'));
  await handle(cbUpdate(REFERRED, 'reg_type:travel_tourism'));
  await handle(msgUpdate(REFERRED, 'صنعاء، التحرير'));
  await handle(msgUpdate(REFERRED, '+967777009999'));
  await handle(msgUpdate(REFERRED, '-'));
  await handle(msgUpdate(REFERRED, 'حجوزات سفر وسياحة'));
  await handle(msgUpdate(REFERRED, '-'));
  const reqItem = readRequests().find((r) => r.businessName === 'مكتب الإحالة التجريبي');
  assert.ok(reqItem, 'referred office request stored');
  await handle(cbUpdate(REFERRER, 'referral_panel'));
  assert.ok(lastTextTo(REFERRER).includes('نقاطك: 0 نقطة'), 'no points before approval');
  await handle(cbUpdate(SUPERVISOR, 'sup_approve:' + reqItem.id));
  await handle(cbUpdate(REFERRER, 'referral_panel'));
  assert.ok(lastTextTo(REFERRER).includes('نقاطك: 50 نقطة'), '50 points after approved referral: ' + lastTextTo(REFERRER));

  // The referred office customizes its own page from Telegram; rendering reflects it.
  const referredEntity = bySlug(readRequests().find((r) => r.id === reqItem.id).convertedSlug);
  assert.ok(referredEntity, 'referred office provisioned');
  const rstore = entityStore(referredEntity);
  await handle(cbUpdate(REFERRED, 'cust_announce'));
  await handle(msgUpdate(REFERRED, 'شريط اختبار الإحالة'));
  await handle(cbUpdate(REFERRED, 'cust_tog_contact'));
  assert.equal(rstore.settings.showContact, false, 'contact buttons hidden by owner toggle');
  const page = await http('/e/' + referredEntity.slug);
  assert.equal(page.status, 200, 'referred office page serves: ' + page.text.slice(0, 160));
  assert.ok(page.text.includes('شريط اختبار الإحالة'), 'announcement renders on office page');
  assert.ok(page.text.includes('id="svc-search"'), 'service search shown by default');
  assert.ok(page.text.includes('--brand2:'), 'second brand color variable rendered');
  const home = await http('/');
  assert.ok(home.text.includes('hajz-footer') && home.text.includes('Creative Media') && home.text.includes('773201030'), 'Creative Media footer on home');
});

test('supervisor can link an office to his own Telegram account and open its owner panel (dual role)', async () => {
  const referred = bySlug(readRequests().find((r) => r.businessName === 'مكتب الإحالة التجريبي').convertedSlug);
  assert.ok(referred, 'referred office exists');
  await handle(cbUpdate(SUPERVISOR, 'sup_office:' + referred.id));
  assert.ok(JSON.stringify(mergedTo(SUPERVISOR).slice(-2)).includes('sup_link_self:' + referred.id), 'supervisor office detail offers linking the office to his account');
  await handle(cbUpdate(CUSTOMER, 'sup_link_self:' + referred.id));
  assert.ok(lastTextTo(CUSTOMER).includes('للمشرف فقط'), 'non-supervisor cannot link an office to himself');
  await handle(cbUpdate(SUPERVISOR, 'sup_link_self:' + referred.id));
  assert.equal(referred.telegramOwnerId, String(SUPERVISOR), 'office linked to the supervisor Telegram account');
  assert.ok(lastTextTo(SUPERVISOR).includes('مكتب الإحالة التجريبي'), 'linking lands the supervisor in the owner panel');
  await handle(msgUpdate(SUPERVISOR, '/start'));
  assert.ok(lastTextTo(SUPERVISOR).includes('عندك مكتب مربوط بحسابك'), 'dual-role /start announces the owned office');
  const dualButtons = JSON.stringify(mergedTo(SUPERVISOR).slice(-2));
  assert.ok(dualButtons.includes('"callback_data":"owner_panel"'), 'dual-role account sees the مكتبي button');
  assert.ok(dualButtons.includes('"callback_data":"sup_menu"'), 'dual-role account still sees the supervisor button');
  await handle(cbUpdate(SUPERVISOR, 'sup_office:' + referred.id));
  await handle(cbUpdate(SUPERVISOR, 'sup_open_owner:' + referred.id));
  assert.ok(lastTextTo(SUPERVISOR).includes('الخدمات:'), 'supervisor opens the office owner panel as its owner');
});

test('telegram claim link binds a pre-created office to its owner on /start', async () => {
  const CLAIM_OWNER = 555009999;
  const OTHER = 555008888;
  const loginRes = await fetch(base + '/api/central/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1' }, body: JSON.stringify({ password: 'central-secret' }) });
  assert.equal(loginRes.status, 200, 'central login for claim test');
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie.startsWith('hajz_central_session='), 'central cookie set');
  const mk = async (slug, name) => {
    const r = await fetch(base + '/api/central/entities', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1', Cookie: cookie }, body: JSON.stringify({ name, type: 'dental_clinic', slug, password: 'clinic-pass-123', sample: true }) });
    const txt = await r.text();
    assert.equal(r.status, 201, 'entity created: ' + txt.slice(0, 200));
    return JSON.parse(txt);
  };

  const created = await mk('claim-clinic-tajribi', 'عيادة الربط التجريبية');
  assert.equal(created.telegramLinked, false, 'pre-created office starts unlinked');
  const entity = bySlug('claim-clinic-tajribi');
  assert.ok(entity && !entity.telegramOwnerId, 'office exists without a Telegram owner');

  // A wrong token changes nothing.
  await handle(msgUpdate(CLAIM_OWNER, '/start claim_deadbeefdeadbeef'));
  assert.ok(lastTextTo(CLAIM_OWNER).includes('غير صالح'), 'wrong claim token refused');
  assert.ok(!entity.telegramOwnerId, 'wrong token does not link');

  // Supervisor generates the claim link from the office detail.
  await handle(cbUpdate(SUPERVISOR, 'sup_office:' + entity.id));
  assert.ok(JSON.stringify(mergedTo(SUPERVISOR).slice(-2)).includes('sup_claim:' + entity.id), 'supervisor detail offers owner claim link');
  await handle(cbUpdate(SUPERVISOR, 'sup_claim:' + entity.id));
  const supText = lastTextTo(SUPERVISOR);
  const m = supText.match(/https:\/\/t\.me\/Hajzye_bot\?start=claim_([A-Za-z0-9_-]+)/);
  assert.ok(m, 'supervisor receives the claim link: ' + supText.slice(0, 200));
  const token = m[1];
  assert.ok(entity.telegramClaim && entity.telegramClaim.hash !== token, 'only the claim hash is stored');
  assert.ok(!JSON.stringify(entity).includes(token), 'plaintext claim token is not stored on the entity');

  // The owner opens the link: the office binds to his Telegram and his panel opens.
  await handle(msgUpdate(CLAIM_OWNER, '/start claim_' + token));
  assert.equal(entity.telegramOwnerId, String(CLAIM_OWNER), 'claim link binds the owner Telegram');
  assert.equal(entity.telegramChatId, String(CLAIM_OWNER), 'claim link binds the owner chat');
  assert.ok(!entity.telegramClaim, 'claim token is single-use');
  assert.ok(lastTextTo(CLAIM_OWNER).includes('تم ربط مكتب'), 'claim lands the owner in his panel');
  assert.ok(JSON.stringify(mergedTo(CLAIM_OWNER)).includes('owner_services'), 'owner keyboard shown after claiming');
  assert.ok(textsTo(SUPERVISOR).includes('تم ربط مكتب'), 'supervisors notified about the claim');

  // Reusing the consumed link from another account cannot steal the office.
  await handle(msgUpdate(OTHER, '/start claim_' + token));
  assert.ok(lastTextTo(OTHER).includes('غير صالح'), 'consumed claim link refused');
  assert.equal(entity.telegramOwnerId, String(CLAIM_OWNER), 'office stays with the claiming owner');

  // Plain /start afterwards announces the linked office and مكتبي, no re-registration.
  await handle(msgUpdate(CLAIM_OWNER, '/start'));
  assert.ok(lastTextTo(CLAIM_OWNER).includes('عندك مكتب مربوط بحسابك'), 'linked owner /start announces the office');
  assert.ok(JSON.stringify(mergedTo(CLAIM_OWNER).slice(-2)).includes('owner_panel'), 'linked owner /start shows the مكتبي button');

  // Central endpoint refuses an already-linked office.
  const linked = await fetch(base + `/api/central/entities/${entity.id}/telegram-claim`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1', Cookie: cookie }, body: '{}' });
  assert.equal(linked.status, 409, 'already-linked office cannot mint a new claim link');

  // Central endpoint mints links for unlinked offices; a newer link supersedes the older one.
  await mk('claim-clinic-two', 'عيادة الربط الثانية');
  const entity2 = bySlug('claim-clinic-two');
  const gen = async () => {
    const r = await fetch(base + `/api/central/entities/${entity2.id}/telegram-claim`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hajz': '1', Cookie: cookie }, body: '{}' });
    const txt = await r.text();
    assert.equal(r.status, 200, 'central claim link minted: ' + txt.slice(0, 200));
    return JSON.parse(txt);
  };
  const first = await gen();
  const second = await gen();
  assert.ok(first.url.includes('?start=claim_'), 'central claim url carries the payload');
  assert.notEqual(first.url, second.url, 'regenerating rotates the claim token');
  const tok1 = first.url.split('claim_')[1];
  const tok2 = second.url.split('claim_')[1];
  await handle(msgUpdate(OTHER, '/start claim_' + tok1));
  assert.ok(lastTextTo(OTHER).includes('غير صالح'), 'superseded claim link refused');
  assert.ok(!entity2.telegramOwnerId, 'superseded link does not link');
  await handle(msgUpdate(OTHER, '/start claim_' + tok2));
  assert.equal(entity2.telegramOwnerId, String(OTHER), 'fresh central claim link binds its owner');
});
