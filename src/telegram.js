'use strict';

// Minimal Telegram Bot API client + WebApp initData validation.
// No external dependencies: uses global fetch/FormData in Node >= 18.
// The bot token is only read from the hosting environment by callers and
// is never logged or returned.

const crypto = require('node:crypto');

function parseSupervisorIds(value) {
  const out = new Set();
  const add = (v) => { const s = String(v == null ? '' : v).trim(); if (s) out.add(s); };
  if (value == null) return out;
  if (value instanceof Set || Array.isArray(value)) { for (const v of value) add(v); return out; }
  String(value).split(/[,\s]+/).forEach(add);
  return out;
}

function validateInitData(initData, botToken, opts) {
  const o = opts || {};
  const maxAgeSeconds = o.maxAgeSeconds != null ? o.maxAgeSeconds : 86400;
  const nowSeconds = o.nowSeconds != null ? o.nowSeconds : Math.floor(Date.now() / 1000);
  if (!botToken || typeof initData !== 'string' || !initData) return null;
  let params;
  try { params = new URLSearchParams(initData); } catch { return null; }
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  const entries = [...params.entries()]
    .filter((pair) => pair[0] !== 'hash')
    .sort((x, y) => x[0].localeCompare(y[0]))
    .map((pair) => pair[0] + '=' + pair[1])
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(String(botToken)).digest();
  const expected = crypto.createHmac('sha256', secret).update(entries).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(hash.toLowerCase(), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || nowSeconds - authDate > maxAgeSeconds || authDate - nowSeconds > 300) return null;
  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { return null; }
  if (!user || !user.id) return null;
  return { user, authDate, startParam: params.get('start_param') || '' };
}

function createTelegramClient(options) {
  const o = options || {};
  const token = String(o.token || '');
  const fetchFn = o.fetchFn || fetch;
  const configured = !!token || typeof o.fetchFn === 'function';
  const base = token ? 'https://api.telegram.org/bot' + token : '';

  async function call(method, payload) {
    if (!token) throw new Error('telegram_not_configured');
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, 10000) : null;
    let res;
    try {
      res = await fetchFn(base + '/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
        signal: ctrl ? ctrl.signal : undefined,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch { data = {}; }
    if (!res.ok || (data && data.ok === false)) {
      const err = new Error('telegram_api_error');
      err.status = res.status;
      err.description = data && data.description ? String(data.description) : '';
      throw err;
    }
    return data ? data.result : null;
  }

  async function sendMessage(chatId, text, opts) {
    const o2 = opts || {};
    const payload = { chat_id: chatId, text: String(text == null ? '' : text).slice(0, 4000) };
    if (o2.replyMarkup) payload.reply_markup = o2.replyMarkup;
    if (o2.parseMode) payload.parse_mode = o2.parseMode;
    if (o2.disableWebPagePreview) payload.link_preview_options = { is_disabled: true };
    return call('sendMessage', payload);
  }

  async function editMessageText(chatId, messageId, text, opts) {
    const o2 = opts || {};
    const payload = { chat_id: chatId, message_id: messageId, text: String(text == null ? '' : text).slice(0, 4000) };
    if (o2.replyMarkup) payload.reply_markup = o2.replyMarkup;
    return call('editMessageText', payload);
  }

  async function answerCallbackQuery(callbackQueryId, text) {
    const payload = { callback_query_id: callbackQueryId };
    if (text) payload.text = String(text).slice(0, 200);
    return call('answerCallbackQuery', payload);
  }

  async function sendPhotoBuffer(chatId, buffer, opts) {
    const o2 = opts || {};
    if (!token) throw new Error('telegram_not_configured');
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('photo', new Blob([buffer], { type: 'image/png' }), o2.filename || 'qr.png');
    if (o2.caption) form.append('caption', String(o2.caption).slice(0, 1000));
    if (o2.replyMarkup) form.append('reply_markup', JSON.stringify(o2.replyMarkup));
    const res = await fetchFn(base + '/sendPhoto', { method: 'POST', body: form });
    let data = null;
    try { data = await res.json(); } catch { data = {}; }
    if (!res.ok || (data && data.ok === false)) throw new Error('telegram_api_error');
    return data ? data.result : null;
  }

  async function downloadFile(fileId) {
    const info = await call('getFile', { file_id: fileId });
    const filePath = info && info.file_path ? String(info.file_path) : '';
    if (!filePath) throw new Error('telegram_file_missing');
    const res = await fetchFn('https://api.telegram.org/file/bot' + token + '/' + filePath);
    if (!res || !res.ok) throw new Error('telegram_file_download_failed');
    const buffer = Buffer.from(await res.arrayBuffer());
    const ext = (filePath.split('.').pop() || '').toLowerCase();
    const mimeType = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext] || '';
    return { buffer, filePath, mimeType, ext };
  }

  async function getUpdates(offset, timeoutSeconds) {
    const payload = { offset: offset || 0, timeout: timeoutSeconds != null ? timeoutSeconds : 30, allowed_updates: ['message', 'callback_query'] };
    return call('getUpdates', payload);
  }

  async function setWebhook(url, secretToken) {
    const payload = { url, allowed_updates: ['message', 'callback_query'], drop_pending_updates: false };
    if (secretToken) payload.secret_token = secretToken;
    return call('setWebhook', payload);
  }

  async function deleteWebhook() {
    return call('deleteWebhook', { drop_pending_updates: false });
  }

  return { configured, tokenPresent: !!token, call, sendMessage, editMessageText, answerCallbackQuery, sendPhotoBuffer, getUpdates, setWebhook, deleteWebhook, downloadFile, getFile: (fileId) => call('getFile', { file_id: fileId }) };
}

function callbackButton(text, data) { return { text, callback_data: String(data).slice(0, 64) }; }
function urlButton(text, url) { return { text, url }; }
function webAppButton(text, url) { return { text, web_app: { url } }; }
function inlineKeyboard(rows) {
  return {
    inline_keyboard: rows.map((row) => row.map((btn) => {
      if (btn.callback_data) return { text: btn.text, callback_data: btn.callback_data };
      if (btn.web_app) return { text: btn.text, web_app: btn.web_app };
      if (btn.url) return { text: btn.text, url: btn.url };
      return btn;
    })),
  };
}

module.exports = { parseSupervisorIds, validateInitData, createTelegramClient, callbackButton, urlButton, webAppButton, inlineKeyboard };
