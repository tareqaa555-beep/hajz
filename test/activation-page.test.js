'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUnifiedApp } = require('../src/unified');
const { createApp } = require('../src/app');

const H = { 'Content-Type': 'application/json', 'X-Hajz': '1' };
let server;
let base;
let dir;

async function call(method, url, body, { cookie = '' } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body === undefined ? {} : H), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, text, headers: res.headers };
}
const cookiePair = (setCookie) => (setCookie ? setCookie.split(';')[0] : '');

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hajz-activation-'));
  const app = createUnifiedApp({ dataDir: dir, createApp, centralPassword: 'central-secret', seedDemo: true, quiet: true });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const login = await call('POST', '/api/central/login', { password: 'central-secret' });
  assert.equal(login.status, 200);
  const cookie = cookiePair(login.headers.get('set-cookie'));
  const created = await call('POST', '/api/central/entities', {
    name: 'مجمع الدكتور عبدالسلام عواس لطب الأسنان', type: 'dental_clinic', slug: 'awass-dental', password: 'awass-secret-123', sample: true,
  }, { cookie });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.slug, 'awass-dental');
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('activation page serves on its own shareable Hajz link, clean for the clinic', async () => {
  const page = await call('GET', '/e/awass-dental/activate');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('حجز — تفعيل صفحة مجمع الدكتور عبدالسلام عواس لطب الأسنان'), 'clean activation title');
  assert.ok(page.text.includes('https://hajz-production.up.railway.app/e/awass-dental'), 'clinic page download link inside');
  assert.ok(page.text.includes('https://t.me/Hajzye_bot'), 'Telegram bot link inside');
  assert.ok(page.text.includes('معاينة حية'), 'live preview label inside');
  assert.ok(page.text.includes('<iframe class="live-frame" src="/e/awass-dental"'), 'live preview iframe of the real clinic page inside');
  assert.ok(!page.text.includes('كشف وفحص أول'), 'no static mock preview service');
  assert.ok(!page.text.includes('بانتظار تفعيلك — تظهر للزبائن بعد التفعيل'), 'no static waiting pill');
  for (const phrase of ['لمراجعة طارق', 'تجريبي', 'محاكاة', 'نموذج فعلي', 'أول عميل', 'مسودة مخفية', 'منظور المشرف', 'clinic-tajribi']) {
    assert.ok(!page.text.includes(phrase), `no internal phrase: ${phrase}`);
  }

  const other = await call('GET', '/e/clinic-tajribi/activate');
  assert.equal(other.status, 404, 'activation page is only for the awass-dental link');

  const missing = await call('GET', '/e/no-such-office/activate');
  assert.equal(missing.status, 404);
});
