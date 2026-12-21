'use strict';
/*
 * Сайт продажу квитків на вечірки.
 * Без залежностей: лише вбудовані модулі Node.js.
 * Дані зберігаються в базі SQLite data/site.db (див. db.js), картинки — у data/uploads.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { PRESETS, DEFAULT_PRESET, DECORS, FLOATS } = require('./public/themes.js');
const TEXTS = require('./public/texts.js');
const store = require('./db.js');
const payments = require('./payments.js');
const LEGAL = require('./public/legal.js');
const mailer = require('./mailer.js');
const QR = require('./public/qr.js');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');

// ---------- .env ----------
function loadEnv() {
  // env.txt — те саме, що .env, але з видимою назвою (файли з крапкою Windows і Mac ховають)
  for (const name of ['.env', 'env.txt']) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}
loadEnv();

// Папка з даними. На хостингу — шлях до підключеного диска, напр. DATA_DIR=/var/data
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'site.db');
const OLD_JSON = path.join(DATA_DIR, 'db.json'); // дані з попередньої версії сайту

const PORT = Number(process.env.PORT) || 4091;
// Сайт стоїть за HTTPS-проксі хостингу (Render ставить RENDER=true сам; на інших — TRUST_PROXY=1)
const BEHIND_PROXY = process.env.RENDER === 'true' || process.env.TRUST_PROXY === '1';
const COOKIE_FLAGS = `HttpOnly; SameSite=Strict; Path=/${BEHIND_PROXY ? '; Secure' : ''}`;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SCANNER_PASSWORD = process.env.SCANNER_PASSWORD || '';
const TICKET_PREFIX = 'JC1:'; // вміст QR-коду: JC1:<id замовлення>
const ORDER_TTL_MS = 15 * 60 * 1000; // неоплачене замовлення живе 15 хв

if (!ADMIN_PASSWORD) {
  console.warn('⚠  ADMIN_PASSWORD не задано у .env — вхід в адмінку вимкнено.');
}
if (!SCANNER_PASSWORD) {
  console.warn('⚠  SCANNER_PASSWORD не задано у .env — сканер доступний лише з адмін-входом.');
}

// Банк для оплати (payments.js) і пошта (mailer.js).
// Налаштовуються в адмінці («Оплата і пошта»); якщо там порожньо — беруться з .env. Немає банку — демо-оплата
let PAY = null;
let PUBLIC_URL = '';
let lastBase = ''; // адреса сайту з останнього запиту: для посилань у листах

const INTEGRATION_DEFAULTS = {
  pay: { provider: '', monoToken: '', wfpAccount: '', wfpSecret: '', wfpDomain: '', publicUrl: '' },
  mail: { provider: 'off', fromEmail: '', fromName: '', replyTo: '', smtpHost: '', smtpPort: 465, smtpSecure: 'ssl', smtpUser: '', smtpPass: '', apiKey: '', sendOnPaid: true }
};
const SECRET_KEYS = { pay: ['monoToken', 'wfpSecret'], mail: ['smtpPass', 'apiKey'] };
function integrations() {
  const i = (db && db.settings.integrations) || {};
  return { pay: Object.assign({}, INTEGRATION_DEFAULTS.pay, i.pay), mail: Object.assign({}, INTEGRATION_DEFAULTS.mail, i.mail) };
}
// Те, що вписано в адмінці, важливіше за .env
function payEnv() {
  const a = integrations().pay, e = process.env;
  return {
    PAYMENT_PROVIDER: a.provider || e.PAYMENT_PROVIDER,
    MONO_TOKEN: a.monoToken || e.MONO_TOKEN,
    WFP_MERCHANT_ACCOUNT: a.wfpAccount || e.WFP_MERCHANT_ACCOUNT,
    WFP_SECRET_KEY: a.wfpSecret || e.WFP_SECRET_KEY,
    WFP_DOMAIN: a.wfpDomain || e.WFP_DOMAIN
  };
}
function applyIntegrations(quiet) {
  PAY = payments.create(payEnv());
  PUBLIC_URL = (integrations().pay.publicUrl || process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/$/, '');
  if (quiet) return;
  console.log(PAY ? `Оплата: ${PAY.label}${PAY.test ? ' (тестовий магазин)' : ''}` : 'Оплата: демо (справжній банк не підключено)');
  const mail = integrations().mail;
  console.log(mail.provider === 'off' ? 'Пошта: вимкнено (квитки на email не надсилаються)' : `Пошта: ${mail.provider}${mailer.problems(mail).length ? ' — не все заповнено' : ''}`);
  if (PAY && !PUBLIC_URL && BEHIND_PROXY) console.warn('⚠  PUBLIC_URL не задано: банк поверне покупця на адресу з запиту.');
}
// Налаштування для сайту й адмінки: без ключів банку й пошти
function publicSettings() {
  const { integrations: _, ...s } = db.settings;
  return s;
}

if (BEHIND_PROXY && !process.env.DATA_DIR) {
  console.warn('⚠  DATA_DIR не задано: без підключеного диска хостинг зітре замовлення при перезапуску!');
}

// ---------- База даних ----------
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function clone(o) { return JSON.parse(JSON.stringify(o)); }
function newId(bytes = 6) { return crypto.randomBytes(bytes).toString('hex'); }

function defaultDb() {
  const inMonth = (d) => {
    const t = new Date(Date.now() + d * 86400000);
    const p = (n) => String(n).padStart(2, '0');
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T22:00`;
  };
  return {
    settings: {
      siteName: 'Jungle Club',
      tagline: 'тематичні вечірки',
      heroTitle: 'Нові вечірки вже скоро',
      heroText: 'Слідкуйте за анонсами — квитки з’являться тут першими.',
      heroImage: '',
      logoImage: '',
      aboutTitle: 'Про нас',
      aboutText: 'Ми робимо тематичні вечірки: від тропічних джунглів до неонового рейву. Кожна вечірка — своя атмосфера, свій стиль, своя музика.',
      contactsTitle: 'Контакти',
      contactsText: 'Київ, вул. Пальмова, 1\n+380 00 000 00 00',
      instagram: '',
      telegram: '',
      footerText: '© Jungle Club. Усі права захищено.',
      currency: '₴',
      buyButtonText: 'Придбати квиток',
      soldOutText: 'Квитки розпродано',
      showRemaining: true,
      showAbout: true,
      showContacts: true,
      showStub: false,
      maxPerOrder: 10,
      texts: {}
    },
    theme: clone(PRESETS[DEFAULT_PRESET]),
    customPresets: [],
    events: [
      {
        id: newId(), title: 'Джунглі', subtitle: 'tropical night',
        date: inMonth(9), venue: 'Оранжерея «Пальміра», Київ',
        description: 'На одну ніч місто зникає — лишаються тільки *зарості, туман і ритм*.\n\nТропічна оранжерея, живі рослини, теплий світловий дизайн, екзотичні коктейлі й діджеї до ранку. Ми зібрали все, що любимо в літніх ночах, і сховали це серед пальм.',
        price: 900, total: 120, sold: 0, image: '', published: true, theme: null,
        openInfo: 'Відкриття дверей + welcome-коктейль — 21:00',
        lineup: 'Liana\nMonstera Sound\nPaporot b2b Selva',
        ticketNote: 'Бронювання столів: напишіть нам у Telegram',
        dresscodeTitle: 'Тропічний шик', dresscodeText: 'Льон, шовк, рослинні принти, квіти й дерево. Світлі та зелені тони вітаються. Без спортивного одягу і карнавальних костюмів.',
        rules: '18+\nФейс-контроль\nДрес-код'
      },
      {
        id: newId(), title: 'Neon Rave', subtitle: 'techno · electro',
        date: inMonth(23), venue: 'Склад №7, Київ',
        description: 'Лазери, дим і важкий саунд.\n\nЦілу ніч — техно й електро в індустріальному просторі.',
        price: 600, total: 300, sold: 0, image: '', published: true, theme: clone(PRESETS.neon),
        openInfo: 'Вхід з 23:00 до 02:00', lineup: 'Volt Kid\nSIGNAL/NOISE\nUltraviolet', ticketNote: '',
        dresscodeTitle: 'All black + неон', dresscodeText: 'Чорний одяг, світловідбивні та неонові деталі.', rules: '18+\nФейс-контроль\nNo photo'
      }
    ],
    orders: []
  };
}

let db, sqlite;
function loadDb() {
  sqlite = store.open(DB_FILE);
  let imported = false;
  if (!sqlite.isEmpty()) db = sqlite.read();
  else if (fs.existsSync(OLD_JSON)) { db = JSON.parse(fs.readFileSync(OLD_JSON, 'utf8')); imported = true; }
  else db = defaultDb();

  db.settings = Object.assign(defaultDb().settings, db.settings);
  if (imported) {
    db.theme = greener(cleanTheme(db.theme));
    (db.events || []).forEach((e) => { e.theme = greener(cleanTheme(e.theme)); });
  }
  db.theme = cleanTheme(db.theme) || clone(PRESETS[DEFAULT_PRESET]);
  db.customPresets = (db.customPresets || []).map((p) => ({ id: p.id, theme: cleanTheme(p.theme) }));
  db.events = (db.events || []).map((e) => Object.assign({}, e, { theme: cleanTheme(e.theme) }));
  db.orders = db.orders || [];
  saveDb();
  if (imported) {
    fs.renameSync(OLD_JSON, OLD_JSON + '.bak');
    console.log(`Дані перенесено в базу: вечірок ${db.events.length}, замовлень ${db.orders.length}. Стара копія: data/db.json.bak`);
  }
}
function saveDb() {
  try {
    sqlite.save(db);
  } catch (err) {
    if (!sqlite.isEmpty()) db = sqlite.read(); // запис не вдався — повертаємось до того, що справді збережено
    throw err;
  }
}
const t = (key, vars) => TEXTS.make(db.settings.texts)(key, vars);

// ---------- Квитки та оплата ----------
function remaining(ev) { return Math.max(0, (Number(ev.total) || 0) - (Number(ev.sold) || 0)); }

// Дати вечірок в адмінці вводяться за київським часом
function kyivOffsetMs(at) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Kyiv', timeZoneName: 'longOffset' }).formatToParts(new Date(at)).find((x) => x.type === 'timeZoneName');
  const m = part && part.value.match(/([+-])(\d{2}):?(\d{2})?/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) * 60000 : 0;
}
function eventStartMs(ev) {
  const m = String(ev.date || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return NaN;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 23, m[5] ? +m[5] : 59);
  return naive - kyivOffsetMs(naive);
}
const PAST_AFTER_MS = 12 * 3600 * 1000; // вечірка триває до ранку: продаж закриваємо через 12 годин після початку
function isPast(ev) { const st = eventStartMs(ev); return Number.isFinite(st) && Date.now() > st + PAST_AFTER_MS; }
// Квитки в неоплачених замовленнях (поки не минув час на оплату) тримаються за покупцем
function reserved(ev) {
  expireOldOrders();
  return db.orders.filter((o) => o.eventId === ev.id && o.status === 'pending').reduce((n, o) => n + o.qty, 0);
}
function available(ev) { return Math.max(0, remaining(ev) - reserved(ev)); }

// Простий ліміт запитів: key -> мітки часу
function rateLimited(map, key, max, windowMs) {
  const now = Date.now();
  if (map.size > 5000) map.clear();
  const hits = (map.get(key) || []).filter((x) => now - x < windowMs);
  if (hits.length >= max) { map.set(key, hits); return true; }
  hits.push(now);
  map.set(key, hits);
  return false;
}
const orderHits = new Map(), findHits = new Map(), findEmailHits = new Map();

function publicEvent(ev) {
  return {
    id: ev.id, title: ev.title, subtitle: ev.subtitle, date: ev.date, venue: ev.venue,
    description: ev.description, price: ev.price, image: ev.image, theme: ev.theme,
    openInfo: ev.openInfo || '', lineup: ev.lineup || '', dresscodeTitle: ev.dresscodeTitle || '', ticketNote: ev.ticketNote || '',
    dresscodeText: ev.dresscodeText || '', rules: ev.rules || '',
    total: ev.total, past: isPast(ev), remaining: isPast(ev) ? 0 : available(ev)
  };
}

// Журнал подій замовлення, видно в адмінці
function addLog(o, text) {
  o.log = Array.isArray(o.log) ? o.log : [];
  o.log.push({ at: new Date().toISOString(), text: String(text).slice(0, 300) });
  if (o.log.length > 60) o.log.splice(1, o.log.length - 60);
}

function publicOrder(o) {
  const ev = db.events.find((e) => e.id === o.eventId);
  return {
    provider: o.provider && o.provider !== 'demo' ? o.provider : 'demo',
    paying: !!(o.pay && o.pay.startedAt),
    id: o.id, status: o.status, qty: o.qty, amount: o.amount, name: o.name,
    code: o.status === 'paid' ? o.code : null, createdAt: o.createdAt, paidAt: o.paidAt,
    ticket: o.status === 'paid' ? TICKET_PREFIX + o.id : null, checkedInAt: o.checkedInAt || null,
    failReason: o.failReason || null,
    event: ev ? publicEvent(ev) : null
  };
}

function expireOldOrders() {
  const now = Date.now();
  let changed = false;
  for (const o of db.orders) {
    // поки покупець на сторінці банку, замовлення не згорає (+2 хв на повідомлення банку)
    const started = o.pay && o.pay.startedAt ? Date.parse(o.pay.startedAt) + payments.PAY_TTL_S * 1000 + 120000 : 0;
    if (o.status === 'pending' && now > Math.max(Date.parse(o.createdAt) + ORDER_TTL_MS, started)) {
      o.status = 'expired';
      addLog(o, 'Час на оплату минув');
      if (PAY && o.pay && o.pay.ref && o.provider === PAY.id) PAY.cancel(o).catch(() => {});
      changed = true;
    }
  }
  if (changed) saveDb();
}

/**
 * Єдина точка, де оплата вважається успішною.
 * Демо-оплата викликає її напряму. Коли підключите банк (Monobank, LiqPay, Stripe),
 * його вебхук після перевірки підпису має викликати саме цю функцію.
 * Квитки віднімаються від загальної кількості тільки тут.
 */
function confirmPayment(orderId, fromBank = false) {
  const o = db.orders.find((x) => x.id === orderId);
  if (!o) return { error: t('pay.notfound'), status: 404 };
  if (o.status === 'paid') return { order: o }; // повторне повідомлення — нічого не робимо
  // банк списав гроші: квиток видаємо, навіть якщо замовлення тим часом прострочилось
  if (o.status !== 'pending' && !(fromBank && ['expired', 'cancelled', 'failed'].includes(o.status))) {
    return { error: t('pay.inactive'), status: 409 };
  }
  const ev = db.events.find((e) => e.id === o.eventId);
  const refund = (reason) => {
    o.status = 'failed'; o.failReason = reason;
    if (fromBank) { o.pay = Object.assign({}, o.pay, { needsRefund: true }); addLog(o, 'Гроші списано, але квиток видати не можна. Поверніть кошти покупцю'); }
    else addLog(o, reason);
    saveDb();
    return { order: o };
  };
  if (!ev) return refund(t('pay.removed'));
  if (remaining(ev) < o.qty) return refund(t('pay.soldout'));
  ev.sold = (Number(ev.sold) || 0) + o.qty;
  o.status = 'paid';
  o.failReason = null;
  o.paidAt = new Date().toISOString();
  o.code = crypto.randomBytes(4).toString('hex').toUpperCase();
  addLog(o, `Оплачено${fromBank ? '' : ' (демо)'}. Квитків видано: ${o.qty}, код ${o.code}`);
  saveDb();
  autoSendTicket(o);
  return { order: o };
}

// Повертає квитки скасованого або поверненого замовлення у продаж
function releaseTickets(o) {
  const ev = db.events.find((e) => e.id === o.eventId);
  if (o.status === 'paid' && ev) ev.sold = Math.max(0, (Number(ev.sold) || 0) - o.qty);
}

// ---------- Справжній банк ----------
// Адреса сайту для повернення з банку
// ---------- Лист із квитком ----------
function mailBase() {
  return PUBLIC_URL || lastBase || `http://localhost:${PORT}`;
}
function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function ticketMail(o, ev) {
  const base = mailBase();
  const money = (n) => `${Number(n || 0).toLocaleString('uk-UA')}${db.settings.currency}`;
  const when = ev && ev.date ? new Date(ev.date).toLocaleString('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' }) : '';
  const vars = { event: ev ? ev.title : '', name: o.name, code: o.code, site: db.settings.siteName };
  const png = mailer.qrPng(QR.matrix(TICKET_PREFIX + o.id));
  const link = `${base}/pay/${o.id}`;
  const accent = (db.theme && db.theme.colors && /^#[0-9a-f]{6}$/i.test(db.theme.colors.accent)) ? db.theme.colors.accent : '#62df8d';
  const row = (k, v) => (v ? `<tr><td style="padding:9px 0;border-bottom:1px solid #e3e8e5;color:#5d6b64;font-size:14px">${escHtml(k)}</td><td style="padding:9px 0;border-bottom:1px solid #e3e8e5;text-align:right;font-weight:600;font-size:14px;color:#0f2219">${escHtml(v)}</td></tr>` : '');
  const html = `<!DOCTYPE html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#0f2a1e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0f2a1e"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;font-family:Arial,Helvetica,sans-serif">
<tr><td style="padding:0 4px 16px;color:#ffffff;font-size:15px;font-weight:bold;letter-spacing:3px;text-transform:uppercase">${escHtml(db.settings.siteName)}</td></tr>
<tr><td style="background:#ffffff;padding:32px 28px;border-top:6px solid ${accent}">
<div style="display:inline-block;background:#0f2a1e;color:${accent};font-size:11px;letter-spacing:2px;text-transform:uppercase;padding:5px 9px;font-weight:bold">${escHtml(t('ticket.paid'))}</div>
<h1 style="margin:14px 0 8px;font-size:28px;line-height:1.1;color:#0f2219;text-transform:uppercase">${escHtml(t('mail.title'))}</h1>
<p style="margin:0 0 6px;font-size:15px;color:#0f2219">${escHtml(t('mail.hello', vars))}</p>
<p style="margin:0 0 20px;font-size:15px;color:#0f2219">${escHtml(t('mail.text', vars))}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${row(t('pay.event'), ev ? ev.title : '')}${row(t('pay.when'), when)}${row(t('pay.where'), ev ? ev.venue : '')}${row(t('pay.buyer'), o.name)}${row(t('pay.qty'), String(o.qty))}${row(t('pay.sum'), money(o.amount))}
</table>
<div style="text-align:center;padding:26px 0 8px"><img src="cid:qr" width="220" height="220" alt="QR-код квитка" style="display:inline-block;width:220px;height:220px;border:0"></div>
<div style="text-align:center;font-family:'Courier New',monospace;font-size:30px;letter-spacing:6px;font-weight:bold;color:#0f2219">${escHtml(o.code)}</div>
<p style="text-align:center;margin:8px 0 24px;color:#5d6b64;font-size:13px">${escHtml(t('ticket.hint'))}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="background:#0f2a1e"><a href="${escHtml(link)}" style="display:block;padding:15px 18px;color:#ffffff;font-weight:bold;font-size:15px;text-decoration:none">${escHtml(t('mail.button'))} →</a></td></tr></table>
<p style="margin:22px 0 0;color:#5d6b64;font-size:12.5px;line-height:1.5">${escHtml(t('mail.footer', vars))}</p>
</td></tr>
<tr><td style="padding:16px 4px;color:#9db8ab;font-size:12px;line-height:1.5"><a href="${escHtml(base)}/oferta" style="color:#9db8ab">${escHtml(t('footer.offer'))}</a> · <a href="${escHtml(base)}/privacy" style="color:#9db8ab">${escHtml(t('footer.privacy'))}</a></td></tr>
</table></td></tr></table></body></html>`;
  const text = [t('mail.title'), '', t('mail.hello', vars), t('mail.text', vars), '',
    `${t('pay.event')}: ${vars.event}`, when && `${t('pay.when')}: ${when}`, ev && ev.venue && `${t('pay.where')}: ${ev.venue}`,
    `${t('pay.qty')}: ${o.qty}`, `${t('pay.sum')}: ${money(o.amount)}`, '', `Код квитка: ${o.code}`, `${t('mail.button')}: ${link}`, '', t('mail.footer', vars)]
    .filter((x) => typeof x === 'string').join('\n');
  return {
    to: o.email, toName: o.name, subject: t('mail.subject', vars), html, text,
    attachments: [{ filename: `ticket-${o.code}.png`, type: 'image/png', content: png, cid: 'qr' }]
  };
}

// Надіслати квиток покупцю. Помилка не заважає оплаті: її видно в історії замовлення
async function sendTicket(o, manual = false) {
  const cfg = integrations().mail;
  if (o.status !== 'paid') throw new Error('Квиток ще не оплачено');
  const ev = db.events.find((e) => e.id === o.eventId);
  try {
    await mailer.send(cfg, ticketMail(o, ev));
    o.mail = { sentAt: new Date().toISOString(), to: o.email, error: null };
    addLog(o, `Квиток надіслано на ${o.email}${manual ? ' (повторно, з адмінки)' : ''}`);
    saveDb();
  } catch (e) {
    o.mail = Object.assign({}, o.mail, { error: e.message, failedAt: new Date().toISOString() });
    addLog(o, 'Не вдалося надіслати квиток на email: ' + e.message);
    saveDb();
    console.warn('Пошта:', e.message);
    throw e;
  }
}
function autoSendTicket(o) {
  const cfg = integrations().mail;
  if (cfg.provider === 'off' || !cfg.sendOnPaid || mailer.problems(cfg).length) return;
  setImmediate(() => sendTicket(o).catch(() => {}));
}

async function findMail(email, list) {
  const base = mailBase();
  const vars = { site: db.settings.siteName };
  const when = (ev) => (ev.date ? new Date(eventStartMs(ev) || ev.date).toLocaleString('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' }) : '');
  const items = list.map(({ o, ev }) => ({ title: `${ev.title}, ${when(ev)}, ${o.qty} кв.`, link: `${base}/pay/${o.id}` }));
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f2219"><p>${escHtml(t('find.mailText'))}</p><ul>${items.map((i) => `<li style="margin:8px 0"><a href="${escHtml(i.link)}">${escHtml(i.title)}</a></li>`).join('')}</ul></div>`;
  const text = [t('find.mailText'), '', ...items.map((i) => `${i.title}\n${i.link}`)].join('\n');
  await mailer.send(integrations().mail, { to: email, toName: '', subject: t('find.mailSubject', vars), html, text });
}

function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = BEHIND_PROXY ? String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim() : 'http';
  return `${proto}://${req.headers.host}`;
}

// Відповідь банку → стан замовлення
function applyBank(o, r, ref = o.pay.ref) {
  // відповідь про давнішу спробу оплати: важлива лише якщо за нею таки заплатили
  if (ref !== o.pay.ref && r.state !== 'paid' && r.state !== 'refunded') return;
  if (ref !== o.pay.ref) { o.pay.ref = ref; addLog(o, `Оплата прийшла за попередньою спробою (${ref})`); }
  const before = o.pay && o.pay.bankStatus;
  o.pay = Object.assign({}, o.pay, { bankStatus: r.bankStatus, checkedAt: new Date().toISOString() });
  if (r.info) o.pay.info = Object.assign({}, o.pay.info, Object.fromEntries(Object.entries(r.info).filter(([, v]) => v != null && v !== '')));
  if (r.bankStatus !== before) addLog(o, `Банк: ${r.bankStatus}${r.reason ? ` (${r.reason})` : ''}`);
  if (r.state === 'paid') {
    // сума має збігатися до копійки, інакше квиток не видаємо
    if (r.amount != null && Math.abs(r.amount - o.amount) > 0.005) {
      if (r.bankStatus !== before) addLog(o, `Сума в банку (${r.amount}) не збігається із замовленням (${o.amount}). Квиток не видано`);
      o.pay.amountMismatch = r.amount;
    } else {
      confirmPayment(o.id, true);
    }
  } else if (r.state === 'failed' && o.status === 'pending') {
    o.status = 'failed';
    o.failReason = t('pay.declined') + (r.reason ? `: ${r.reason}` : '');
  } else if (r.state === 'refunded' && o.status === 'paid') {
    releaseTickets(o);
    o.status = 'cancelled';
    addLog(o, 'Гроші повернено через банк. Квиток більше не дійсний');
  }
  saveDb();
}

// Питаємо банк про стан платежу. Не частіше ніж раз на 3 с для одного замовлення
const syncing = new Map();
function syncOrder(o, force = false, ref = o.pay && o.pay.ref) {
  if (!PAY || !o.pay || !o.pay.ref || o.provider !== PAY.id) return Promise.resolve(o);
  if (!force && o.pay.checkedAt && Date.now() - Date.parse(o.pay.checkedAt) < 3000) return Promise.resolve(o);
  const key = o.id + ref;
  if (syncing.has(key)) return syncing.get(key);
  const job = PAY.status(o, ref)
    .then((r) => { applyBank(o, r, ref); return o; })
    .catch((e) => { o.pay = Object.assign({}, o.pay, { checkedAt: new Date().toISOString(), error: e.message }); console.warn('Оплата:', e.message); return o; })
    .finally(() => syncing.delete(key));
  syncing.set(key, job);
  return job;
}

// Повідомлення від банку: беремо з нього лише номер платежу, решту питаємо в банку
function readRaw(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { req.destroy(); reject(Object.assign(new Error('Завеликий запит'), { status: 413 })); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function parseLoose(raw) {
  try { return JSON.parse(raw); } catch { /* нижче */ }
  // деякі шлюзи шлють JSON як ключ форми
  try { const p = new URLSearchParams(raw); const k = [...p.keys()][0]; return k && k.trim().startsWith('{') ? JSON.parse(k) : Object.fromEntries(p); } catch { return {}; }
}
const orderByRef = (ref) => ref && db.orders.find((o) => o.pay && (o.pay.ref === ref || (o.pay.refs || []).includes(ref)));

// ---------- Адмін-сесії ----------
const sessions = new Map(); // token -> expiresAt
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const loginAttempts = new Map(); // ip -> {count, until}

function checkPassword(input, secret = ADMIN_PASSWORD) {
  if (!secret || typeof input !== 'string') return false;
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}
const scannerSessions = new Map(); // token -> expiresAt (окремо від адмінських)
function validSession(map, token) {
  const exp = token && map.get(token);
  if (!exp) return false;
  if (exp < Date.now()) { map.delete(token); return false; }
  return true;
}
// Сканувати може охорона (пароль сканера) або адміністратор
function isStaff(req) {
  return isAdmin(req) || validSession(scannerSessions, parseCookies(req).scanner_session);
}
// За проксі адреса відвідувача приходить у заголовку, а remoteAddress — це адреса хостингу
function clientIp(req) {
  const fwd = BEHIND_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (fwd || req.socket.remoteAddress || '').slice(0, 64);
}
// Заголовок можна підробити, тому є ще й загальний ліміт невдалих входів за хвилину
const GLOBAL_FAILS_PER_MIN = 60;
let globalFails = { count: 0, resetAt: 0 };
function tooManyAttempts(req) {
  const now = Date.now();
  if (globalFails.resetAt > now && globalFails.count >= GLOBAL_FAILS_PER_MIN) return true;
  const att = loginAttempts.get(clientIp(req));
  return !!att && att.until > now;
}
function failedAttempt(req) {
  const now = Date.now();
  if (globalFails.resetAt <= now) globalFails = { count: 0, resetAt: now + 60000 };
  globalFails.count += 1;
  if (loginAttempts.size > 5000) loginAttempts.clear();
  const ip = clientIp(req);
  const att = loginAttempts.get(ip) || { count: 0, until: 0 };
  att.count += 1;
  if (att.count >= 5) { att.count = 0; att.until = now + 60000; }
  loginAttempts.set(ip, att);
}
function checkedInCount(eventId) {
  return db.orders.filter((o) => o.eventId === eventId && o.status === 'paid' && o.checkedInAt).reduce((s, o) => s + o.qty, 0);
}
// Пошук квитка за вмістом QR (JC1:<id>) або за 8-значним кодом
function findTicket(input, eventId) {
  const raw = String(input || '').trim();
  const m = raw.match(/^JC1:([a-f0-9]{32})$/i) || raw.match(/\/pay\/([a-f0-9]{32})/i);
  if (m) return db.orders.find((o) => o.id === m[1].toLowerCase()) || null;
  const code = raw.toUpperCase().replace(/[^0-9A-F]/g, '');
  if (code.length !== 8) return null;
  const hits = db.orders.filter((o) => o.code === code);
  return hits.find((o) => o.eventId === eventId && o.status === 'paid') || hits.find((o) => o.status === 'paid') || hits[0] || null;
}
function scanView(o) {
  const ev = db.events.find((e) => e.id === o.eventId);
  return { id: o.id, name: o.name, qty: o.qty, code: o.code, status: o.status, checkedInAt: o.checkedInAt || null,
    eventId: o.eventId, eventTitle: ev ? ev.title : '(вечірку видалено)' };
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function isAdmin(req) {
  const t = parseCookies(req).admin_session;
  const exp = t && sessions.get(t);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(t); return false; }
  return true;
}

// ---------- HTTP-утиліти ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon'
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, Object.assign({ 'X-Content-Type-Options': 'nosniff' }, headers));
  res.end(body);
}
function json(res, status, data, headers = {}) {
  let body = JSON.stringify(data);
  const h = Object.assign({ 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' }, headers);
  if (body.length > 1400 && /\bgzip\b/.test(res.req.headers['accept-encoding'] || '')) {
    body = zlib.gzipSync(body);
    h['Content-Encoding'] = 'gzip';
    h.Vary = 'Accept-Encoding';
  }
  send(res, status, body, h);
}
// Текстові файли віддаємо стисненими, картинки — з довгим кешем: на мобільному інтернеті це помітно
const packed = new Map(); // файл -> { tag, br, gzip }
function serveFile(res, file) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return notFound(res);
    const ext = path.extname(file).toLowerCase();
    const tag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
    const h = { 'Content-Type': MIME[ext] || 'application/octet-stream', ETag: tag };
    // імена завантажених картинок випадкові й не повторюються; решту браузер звіряє за ETag
    h['Cache-Control'] = file.startsWith(UPLOAD_DIR) ? 'public, max-age=31536000, immutable' : ext === '.webp' ? 'public, max-age=604800' : 'no-cache';
    if (res.req.headers['if-none-match'] === tag) return send(res, 304, undefined, h);
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'Not found');
      if (!['.html', '.js', '.css', '.svg', '.json'].includes(ext)) return send(res, 200, buf, h);
      const accept = res.req.headers['accept-encoding'] || '';
      const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
      h.Vary = 'Accept-Encoding';
      if (!enc) return send(res, 200, buf, h);
      let p = packed.get(file);
      if (!p || p.tag !== tag) packed.set(file, (p = { tag }));
      p[enc] = p[enc] || (enc === 'br' ? zlib.brotliCompressSync(buf) : zlib.gzipSync(buf));
      h['Content-Encoding'] = enc;
      send(res, 200, p[enc], h);
    });
  });
}
function notFound(res) {
  fs.readFile(path.join(PUBLIC_DIR, '404.html'), (err, buf) => send(res, 404, err ? 'Not found' : buf,
    { 'Content-Type': err ? 'text/plain; charset=utf-8' : MIME['.html'], 'Cache-Control': 'no-cache' }));
}

// ---------- SEO ----------
const upcomingEvents = () => db.events.filter((e) => e.published && !isPast(e)).sort((a, b) => String(a.date).localeCompare(String(b.date)));
function featuredEvent() { const l = upcomingEvents(); return l.find((e) => available(e) > 0) || l[0] || null; }
const plain = (s) => String(s || '').replace(/\*(.+?)\*/g, '$1').replace(/\s+/g, ' ').trim();
function absUrl(base, u) { return !u ? '' : /^https?:\/\//.test(u) ? u : base + (u.startsWith('/') ? u : '/' + u); }

// Мета-теги вставляє сервер: Telegram, Instagram і Google не виконують скрипти сторінки
function renderIndex(req, evId) {
  const s = db.settings, base = baseUrl(req);
  const ev = evId ? db.events.find((e) => e.id === evId && e.published) : featuredEvent();
  const title = ev ? `${ev.title} — ${s.siteName}` : [s.siteName, s.tagline].filter(Boolean).join(' — ');
  const when = ev && Number.isFinite(eventStartMs(ev)) ? new Date(eventStartMs(ev)).toLocaleString('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' }) : '';
  const first = plain(String((ev ? ev.description : s.heroText || s.aboutText) || '').split(/\n\s*\n/)[0]);
  const desc = (ev ? [when, ev.venue, first].filter(Boolean).join(' · ') : first || s.aboutText).slice(0, 220);
  const image = absUrl(base, ev ? ev.image || s.heroImage : s.heroImage) || absUrl(base, s.logoImage);
  const url = base + (evId && ev ? '/event/' + ev.id : '/');
  const e = escHtml;
  const tags = [
    `<meta name="description" content="${e(desc)}">`,
    `<link rel="canonical" href="${e(url)}">`,
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`,
    `<meta name="theme-color" content="${e((db.theme.colors && db.theme.colors.bg) || '#0f2a1e')}">`,
    `<meta property="og:type" content="website">`, `<meta property="og:site_name" content="${e(s.siteName)}">`,
    `<meta property="og:title" content="${e(title)}">`, `<meta property="og:description" content="${e(desc)}">`, `<meta property="og:url" content="${e(url)}">`,
    image && `<meta property="og:image" content="${e(image)}">`,
    `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`
  ];
  if (ev && Number.isFinite(eventStartMs(ev))) {
    const ld = {
      '@context': 'https://schema.org', '@type': 'Event', name: ev.title, startDate: new Date(eventStartMs(ev)).toISOString(), description: desc,
      eventStatus: 'https://schema.org/EventScheduled', eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
      location: { '@type': 'Place', name: ev.venue, address: ev.venue }, image: image || undefined,
      offers: { '@type': 'Offer', price: String(Number(ev.price) || 0), priceCurrency: 'UAH', url, availability: available(ev) > 0 && !isPast(ev) ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut' }
    };
    tags.push(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`);
  }
  let html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  html = html.replace('<title>Квитки на вечірки</title>', () => `<title>${e(title)}</title>`).replace('<!--SEO-->', () => tags.filter(Boolean).join('\n  '));
  return html;
}
function sendIndex(req, res, evId) {
  send(res, 200, req.method === 'HEAD' ? undefined : renderIndex(req, evId), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
}

function safeJoin(dir, rel) {
  const p = path.normalize(path.join(dir, rel));
  return p.startsWith(dir + path.sep) ? p : null;
}
function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Завеликий запит'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('Некоректний JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

// ---------- Валідація ----------
const str = (v, max = 5000) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v, min = 0, max = 1e9) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

const SETTINGS_TEXT = ['siteName', 'tagline', 'heroTitle', 'heroText', 'heroImage', 'logoImage', 'aboutTitle',
  'aboutText', 'contactsTitle', 'contactsText', 'instagram', 'telegram', 'footerText', 'currency',
  'buyButtonText', 'soldOutText'];
const SETTINGS_BOOL = ['showRemaining', 'showAbout', 'showContacts', 'showStub'];

function cleanSettings(input) {
  const s = Object.assign({}, db.settings);
  for (const k of SETTINGS_TEXT) if (k in input) s[k] = str(input[k]);
  for (const k of SETTINGS_BOOL) if (k in input) s[k] = !!input[k];
  if ('maxPerOrder' in input) s.maxPerOrder = num(input.maxPerOrder, 1, 1000);
  return s;
}

// Дані для документів. Коли умови змінились, документ отримує нову дату редакції
function cleanLegal(input) {
  const prev = LEGAL.data(db.settings.legal);
  const out = {};
  for (const [k, def] of Object.entries(LEGAL.DEFAULTS)) {
    const v = input && k in input ? input[k] : prev[k];
    if (typeof def === 'number') out[k] = v === '' || v == null ? def : num(v, 0, 10000);
    else out[k] = String(v ?? '').slice(0, /Custom$/.test(k) ? 100000 : /^extra/.test(k) ? 5000 : 300);
  }
  if (!['fop', 'tov'].includes(out.sellerType)) out.sellerType = 'fop';
  if (!['until', 'none'].includes(out.refundMode)) out.refundMode = 'until';
  out.refundFee = Math.min(100, out.refundFee);
  for (const d of ['offer', 'privacy']) if (out[d + 'Mode'] !== 'custom') out[d + 'Mode'] = 'auto';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out.edition)) out.edition = '';
  const { edition: e1, ...a } = out, { edition: e2, ...b } = prev;
  const editionChanged = input && 'edition' in input && input.edition !== prev.edition;
  if (!out.edition || (!editionChanged && JSON.stringify(a) !== JSON.stringify(b))) out.edition = new Date().toISOString().slice(0, 10);
  return out;
}

// Зберігаємо лише тексти, що відрізняються від стандартних
function cleanTexts(input) {
  const out = {};
  for (const [k, def] of Object.entries(TEXTS.DEFAULTS)) {
    const v = input && input[k];
    if (typeof v === 'string' && v !== def) out[k] = v.slice(0, 1000);
  }
  return out;
}

const COLOR_KEYS = ['bg', 'ink', 'muted', 'line', 'accent', 'accentInk', 'section', 'sectionInk', 'card', 'cardInk'];
// М'ятна палітра першої версії: якщо її не міняли руками, сайт переходить на нову зелену
const OLD_MINT = { bg: '#12231d', ink: '#eef8f2', muted: '#9dbcae', line: '#eef8f22e', accent: '#9fe6c5', accentInk: '#0f1f19', section: '#dcf2e6', sectionInk: '#12231d', card: '#ffffff', cardInk: '#12231d' };
function greener(theme) {
  if (!theme || !COLOR_KEYS.every((k) => theme.colors[k] === OLD_MINT[k])) return theme;
  const next = PRESETS[DEFAULT_PRESET];
  return Object.assign(theme, { name: next.name, colors: clone(next.colors) });
}
function cleanTheme(t) {
  // 'jungle' — стара сцена з листям і людьми, тепер це промені й туман
  const decor = t && (t.decor === 'jungle' ? 'glow' : t.decor);
  if (!t || typeof t !== 'object') return null;
  const base = clone(PRESETS[DEFAULT_PRESET]);
  const out = {
    name: str(t.name, 80) || 'Своя тема',
    colors: {},
    fontHeading: str(t.fontHeading, 60) || base.fontHeading,
    fontBody: str(t.fontBody, 60) || base.fontBody,
    decor: decor in DECORS ? decor : 'none',
    floats: t.floats in FLOATS ? t.floats : (decor === 'glow' ? 'leaves' : 'none'),
    djPics: t.djPics === 'plain' ? 'plain' : 'themed',
    fireflies: !!t.fireflies,
    grain: !!t.grain,
    uppercaseHeadings: !!t.uppercaseHeadings,
    customCss: str(t.customCss, 20000)
  };
  for (const k of COLOR_KEYS) {
    const c = t.colors && t.colors[k];
    out.colors[k] = typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : base.colors[k];
  }
  return out;
}

function cleanEvent(input, existing = {}) {
  return {
    id: existing.id || newId(),
    title: str(input.title, 200) || 'Без назви',
    subtitle: str(input.subtitle, 200),
    date: str(input.date, 40),
    venue: str(input.venue, 200),
    description: str(input.description, 10000),
    price: num(input.price, 0, 1e7),
    total: num(input.total, 0, 1e6),
    sold: 'sold' in input ? num(input.sold, 0, 1e6) : (existing.sold || 0),
    image: str(input.image, 500),
    openInfo: str(input.openInfo, 300),
    lineup: str(input.lineup, 8000),
    dresscodeTitle: str(input.dresscodeTitle, 200),
    dresscodeText: str(input.dresscodeText, 3000),
    rules: str(input.rules, 1000),
    ticketNote: str(input.ticketNote, 300),
    published: !!input.published,
    theme: input.theme ? cleanTheme(input.theme) : null
  };
}

// ---------- Маршрути ----------
async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  // --- публічні ---
  if (m === 'GET' && p === '/api/site') {
    return json(res, 200, {
      settings: publicSettings(),
      theme: db.theme,
      payProvider: PAY ? PAY.id : 'demo',
      events: db.events.filter((e) => e.published)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
        .map(publicEvent)
    });
  }

  let mm;
  if (m === 'GET' && (mm = p.match(/^\/api\/events\/([a-f0-9]+)$/))) {
    const ev = db.events.find((e) => e.id === mm[1] && e.published);
    return ev ? json(res, 200, publicEvent(ev)) : json(res, 404, { error: t('err.event') });
  }

  if (m === 'POST' && p === '/api/orders') {
    const b = await readBody(req, 64 * 1024);
    const ev = db.events.find((e) => e.id === b.eventId && e.published);
    if (!ev) return json(res, 404, { error: t('err.event') });
    const qty = num(b.qty, 0, 1e6);
    const maxQty = db.settings.maxPerOrder || 10;
    const name = str(b.name, 120).trim();
    const email = str(b.email, 160).trim();
    const phone = str(b.phone, 40).trim();
    if (qty < 1) return json(res, 400, { error: t('err.qty') });
    if (qty > maxQty) return json(res, 400, { error: t('err.max', { max: maxQty }) });
    if (!name) return json(res, 400, { error: t('err.name') });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: t('err.email') });
    if (b.agree !== true) return json(res, 400, { error: t('err.agree') });
    if (isPast(ev)) return json(res, 409, { error: t('err.past') });
    // без цього бот міг би «забронювати» всі квитки неоплаченими замовленнями
    if (rateLimited(orderHits, clientIp(req), 8, 10 * 60000)) return json(res, 429, { error: t('err.many') });
    expireOldOrders();
    if (db.orders.filter((o) => o.status === 'pending' && o.email.toLowerCase() === email.toLowerCase()).length >= 3) return json(res, 429, { error: t('err.many') });
    const free = available(ev);
    if (free < qty) {
      return json(res, 409, { error: free ? t('err.left', { n: free }) : db.settings.soldOutText });
    }
    const order = {
      id: newId(16), eventId: ev.id, qty, name, email, phone,
      amount: qty * (Number(ev.price) || 0), status: 'pending',
      createdAt: new Date().toISOString(), paidAt: null, code: null,
      provider: PAY ? PAY.id : 'demo', pay: null, log: []
    };
    addLog(order, `Створено замовлення: ${qty} × ${Number(ev.price) || 0} = ${order.amount}`);
    addLog(order, `Покупець погодився з договором оферти та політикою конфіденційності (редакція від ${LEGAL.dateText(LEGAL.data(db.settings.legal).edition)})`);
    db.orders.push(order);
    saveDb();
    return json(res, 201, { id: order.id, payUrl: '/pay/' + order.id });
  }

  if (m === 'GET' && (mm = p.match(/^\/api\/orders\/([a-f0-9]{32})$/))) {
    const o = db.orders.find((x) => x.id === mm[1]);
    if (!o) return json(res, 404, { error: t('pay.notfound') });
    // покупець чекає на сторінці: питаємо банк, перш ніж відповісти
    if (url.searchParams.has('sync') && ['pending', 'expired'].includes(o.status)) await syncOrder(o);
    expireOldOrders();
    return json(res, 200, publicOrder(o));
  }

  // Перехід до оплати в банку
  if (m === 'POST' && (mm = p.match(/^\/api\/pay\/start\/([a-f0-9]{32})$/))) {
    expireOldOrders();
    const o = db.orders.find((x) => x.id === mm[1]);
    if (!o) return json(res, 404, { error: t('pay.notfound') });
    if (!PAY || o.provider !== PAY.id) return json(res, 409, { error: t('pay.inactive') });
    if (o.pay && o.pay.ref) await syncOrder(o, true);
    if (o.status !== 'pending') return json(res, 409, { error: t('pay.inactive'), order: publicOrder(o) });
    const ev = db.events.find((e) => e.id === o.eventId);
    if (!ev) return json(res, 409, { error: t('pay.removed') });
    // той самий рахунок, поки він дійсний: інакше можна випадково заплатити двічі
    const fresh = o.pay && o.pay.ref && !['failure', 'expired', 'Declined', 'Expired'].includes(o.pay.bankStatus) &&
      Date.now() - Date.parse(o.pay.startedAt) < (payments.PAY_TTL_S - 60) * 1000;
    if (!fresh) {
      let s;
      try { s = await PAY.start(o, ev, baseUrl(req)); } catch (e) {
        console.warn('Оплата:', e.message);
        addLog(o, 'Не вдалося створити платіж: ' + e.message);
        saveDb();
        return json(res, 502, { error: t('pay.bankError') });
      }
      const refs = [...((o.pay && o.pay.refs) || []), s.ref];
      o.pay = Object.assign({}, o.pay, { provider: PAY.id, ref: s.ref, refs, attempt: s.attempt || refs.length, url: s.url || null, form: s.form || null,
        startedAt: new Date().toISOString(), bankStatus: null, error: null });
      addLog(o, `Покупець перейшов до оплати (${PAY.label}, платіж ${s.ref})`);
      saveDb();
    }
    return json(res, 200, o.pay.url ? { url: o.pay.url } : { form: o.pay.form });
  }

  // Сюди банк повертає покупця. Питаємо банк і ведемо на сторінку квитка
  if ((mm = p.match(/^\/api\/pay\/return\/([a-f0-9]{32})$/))) {
    const o = db.orders.find((x) => x.id === mm[1]);
    if (o) await syncOrder(o, true);
    return send(res, 303, '', { Location: `/pay/${mm[1]}?back=1` });
  }

  // Повідомлення monobank про зміну платежу
  if (m === 'POST' && p === '/api/pay/mono/webhook') {
    const ref = PAY && PAY.id === 'monobank' ? PAY.refFromWebhook(parseLoose(await readRaw(req))) : null;
    const o = orderByRef(ref);
    if (o) await syncOrder(o, true, ref);
    return json(res, 200, { ok: true });
  }

  // Повідомлення WayForPay: обов'язково відповідаємо «accept», інакше банк повторює його
  if (m === 'POST' && p === '/api/pay/wfp/callback') {
    const ref = PAY && PAY.id === 'wayforpay' ? PAY.refFromWebhook(parseLoose(await readRaw(req))) : null;
    const o = orderByRef(ref);
    if (!o) return json(res, ref ? 200 : 400, ref ? PAY.accept(ref) : { error: 'Невідомий платіж' });
    await syncOrder(o, true, ref);
    return json(res, 200, PAY.accept(ref));
  }

  // Демо-оплата: замість справжнього банку. Тут сервер «дізнається», що оплата пройшла.
  // Коли банк підключено, вона вимкнена: інакше квиток можна було б отримати без оплати.
  if (m === 'POST' && (mm = p.match(/^\/api\/pay\/demo\/([a-f0-9]{32})$/))) {
    if (PAY) return json(res, 403, { error: t('pay.inactive') });
    expireOldOrders();
    const r = confirmPayment(mm[1]);
    if (r.error) return json(res, r.status, { error: r.error });
    return json(res, 200, publicOrder(r.order));
  }

  if (m === 'POST' && (mm = p.match(/^\/api\/pay\/demo\/([a-f0-9]{32})\/cancel$/))) {
    const o = db.orders.find((x) => x.id === mm[1]);
    if (!o) return json(res, 404, { error: t('pay.notfound') });
    if (o.status === 'pending') {
      if (o.pay && o.pay.ref) await syncOrder(o, true); // раптом уже оплатив
      if (o.status === 'pending') {
        o.status = 'cancelled';
        addLog(o, 'Покупець скасував замовлення');
        if (PAY && o.pay && o.pay.ref && o.provider === PAY.id) PAY.cancel(o).catch(() => {});
      }
      saveDb();
    }
    return json(res, 200, publicOrder(o));
  }

  // Загубили квиток: надсилаємо на email посилання на оплачені замовлення. Відповідь однакова, чи є такий email, чи ні
  if (m === 'POST' && p === '/api/tickets/find') {
    const b = await readBody(req, 4096);
    const email = str(b.email, 160).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: t('err.email') });
    const cfg = integrations().mail;
    if (cfg.provider === 'off' || mailer.problems(cfg).length) return json(res, 200, { sent: false });
    if (rateLimited(findHits, clientIp(req), 5, 10 * 60000)) return json(res, 429, { error: t('err.many') });
    if (!rateLimited(findEmailHits, email, 1, 2 * 60000)) {
      const list = db.orders.filter((o) => o.status === 'paid' && o.email.toLowerCase() === email)
        .map((o) => ({ o, ev: db.events.find((e) => e.id === o.eventId) })).filter((x) => x.ev && !isPast(x.ev));
      if (list.length) setImmediate(() => findMail(email, list).catch((e) => console.warn('Пошта:', e.message)));
    }
    return json(res, 200, { sent: true });
  }

  // --- сканер квитків ---
  if (m === 'POST' && p === '/api/scanner/login') {
    if (tooManyAttempts(req)) return json(res, 429, { error: t('scan.many') });
    const b = await readBody(req, 4096);
    const asScanner = checkPassword(b.password, SCANNER_PASSWORD);
    if (!asScanner && !checkPassword(b.password)) { failedAttempt(req); return json(res, 401, { error: t('scan.wrong') }); }
    const token = crypto.randomBytes(32).toString('hex');
    scannerSessions.set(token, Date.now() + SESSION_TTL_MS);
    return json(res, 200, { ok: true }, {
      'Set-Cookie': `scanner_session=${token}; ${COOKIE_FLAGS}; Max-Age=${SESSION_TTL_MS / 1000}`
    });
  }
  if (m === 'POST' && p === '/api/scanner/logout') {
    scannerSessions.delete(parseCookies(req).scanner_session);
    return json(res, 200, { ok: true }, { 'Set-Cookie': `scanner_session=; ${COOKIE_FLAGS}; Max-Age=0` });
  }
  if (p.startsWith('/api/scanner/')) {
    if (!isStaff(req)) return json(res, 401, { error: 'Потрібен вхід' });
    if (m === 'GET' && p === '/api/scanner/events') {
      return json(res, 200, db.events.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))).map((e) => ({
        id: e.id, title: e.title, date: e.date, sold: Number(e.sold) || 0, checkedIn: checkedInCount(e.id)
      })));
    }
    if (m === 'POST' && p === '/api/scanner/check') {
      const b = await readBody(req, 4096);
      const o = findTicket(b.code, b.eventId);
      const stats = (id) => ({ checkedIn: checkedInCount(id), sold: Number((db.events.find((e) => e.id === id) || {}).sold) || 0 });
      if (!o) return json(res, 200, { result: 'not_found' });
      const view = scanView(o);
      if (b.eventId && o.eventId !== b.eventId) return json(res, 200, { result: 'wrong_event', ticket: view });
      if (o.status !== 'paid') return json(res, 200, { result: 'invalid', ticket: view });
      if (o.checkedInAt) return json(res, 200, { result: 'already', ticket: view, stats: stats(o.eventId) });
      o.checkedInAt = new Date().toISOString();
      addLog(o, 'Вхід відмічено сканером');
      saveDb();
      return json(res, 200, { result: 'ok', ticket: scanView(o), stats: stats(o.eventId) });
    }
    let sm;
    if (m === 'POST' && (sm = p.match(/^\/api\/scanner\/undo\/([a-f0-9]{32})$/))) {
      const o = db.orders.find((x) => x.id === sm[1]);
      if (!o) return json(res, 404, { error: 'Не знайдено' });
      o.checkedInAt = null;
      addLog(o, 'Відмітку входу скасовано');
      saveDb();
      return json(res, 200, { ok: true, ticket: scanView(o), stats: { checkedIn: checkedInCount(o.eventId) } });
    }
    return json(res, 404, { error: 'Not found' });
  }

  // --- адмінка: вхід ---
  if (m === 'POST' && p === '/api/admin/login') {
    if (tooManyAttempts(req)) return json(res, 429, { error: t('scan.many') });
    const b = await readBody(req, 4096);
    if (!ADMIN_PASSWORD) return json(res, 503, { error: 'Пароль адміна не налаштовано (ADMIN_PASSWORD у .env)' });
    if (!checkPassword(b.password)) { failedAttempt(req); return json(res, 401, { error: 'Невірний пароль' }); }
    loginAttempts.delete(clientIp(req));
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + SESSION_TTL_MS);
    return json(res, 200, { ok: true }, {
      'Set-Cookie': `admin_session=${token}; ${COOKIE_FLAGS}; Max-Age=${SESSION_TTL_MS / 1000}`
    });
  }
  if (m === 'POST' && p === '/api/admin/logout') {
    sessions.delete(parseCookies(req).admin_session);
    return json(res, 200, { ok: true }, { 'Set-Cookie': `admin_session=; ${COOKIE_FLAGS}; Max-Age=0` });
  }

  if (!p.startsWith('/api/admin/')) return json(res, 404, { error: 'Not found' });
  if (!isAdmin(req)) return json(res, 401, { error: 'Потрібен вхід' });

  // --- адмінка: дані ---
  if (m === 'GET' && p === '/api/admin/state') {
    expireOldOrders();
    return json(res, 200, {
      settings: publicSettings(), theme: db.theme, customPresets: db.customPresets,
      events: db.events.map((e) => Object.assign({}, e, { remaining: remaining(e), reserved: reserved(e), checkedIn: checkedInCount(e.id) })),
      orders: db.orders.slice().reverse().map((o) => {
        const ev = db.events.find((e) => e.id === o.eventId);
        return Object.assign({}, o, { eventTitle: ev ? ev.title : '(видалено)' });
      })
    });
  }

  if (m === 'PUT' && p === '/api/admin/settings') {
    db.settings = cleanSettings(await readBody(req));
    saveDb();
    return json(res, 200, publicSettings());
  }

  if (m === 'PUT' && p === '/api/admin/legal') {
    db.settings = Object.assign({}, db.settings, { legal: cleanLegal(await readBody(req, 256 * 1024)) });
    saveDb();
    return json(res, 200, db.settings.legal);
  }

  if (m === 'PUT' && p === '/api/admin/texts') {
    db.settings.texts = cleanTexts(await readBody(req, 512 * 1024));
    saveDb();
    return json(res, 200, db.settings.texts);
  }

  if (m === 'GET' && p === '/api/admin/orders.csv') {
    const only = url.searchParams.get('eventId') || '';
    const STATUS_UA = { paid: 'оплачено', pending: 'очікує оплати', cancelled: 'скасовано', expired: 'прострочено', failed: 'не вдалося' };
    // комірка, що починається з = + - @, у Excel стала б формулою
    const cell = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return /[";,\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
    const rows = [['Дата', 'Вечірка', "Ім'я", 'Email', 'Телефон', 'Кількість', 'Сума', 'Статус', 'Код', 'Вхід відмічено', 'Оплата']];
    for (const o of db.orders.filter((x) => !only || x.eventId === only)) {
      const ev = db.events.find((e) => e.id === o.eventId);
      rows.push([o.createdAt, ev ? ev.title : '(видалено)', o.name, o.email, o.phone, o.qty, o.amount, STATUS_UA[o.status] || o.status, o.code || '', o.checkedInAt || '', o.provider === 'demo' ? 'демо' : o.provider]);
    }
    return send(res, 200, '\ufeff' + rows.map((r) => r.map(cell).join(';')).join('\r\n'), {
      'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.csv"`
    });
  }

  if (m === 'GET' && p === '/api/admin/db') return json(res, 200, sqlite.info());
  if (m === 'GET' && p === '/api/admin/backup') {
    const tmp = path.join(DATA_DIR, `backup-${newId(4)}.tmp`);
    let buf;
    try { sqlite.backup(tmp); buf = fs.readFileSync(tmp); } finally { fs.rmSync(tmp, { force: true }); }
    return send(res, 200, buf, {
      'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="site-${new Date().toISOString().slice(0, 10)}.db"`
    });
  }

  if (m === 'PUT' && p === '/api/admin/theme') {
    db.theme = cleanTheme(await readBody(req)) || db.theme;
    saveDb();
    return json(res, 200, db.theme);
  }

  if (m === 'POST' && p === '/api/admin/presets') {
    const t = cleanTheme(await readBody(req));
    if (!t) return json(res, 400, { error: 'Некоректна тема' });
    const preset = { id: newId(), theme: t };
    db.customPresets.push(preset);
    saveDb();
    return json(res, 201, preset);
  }
  if (m === 'DELETE' && (mm = p.match(/^\/api\/admin\/presets\/([a-f0-9]+)$/))) {
    db.customPresets = db.customPresets.filter((x) => x.id !== mm[1]);
    saveDb();
    return json(res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/admin/events') {
    const ev = cleanEvent(await readBody(req));
    db.events.push(ev);
    saveDb();
    return json(res, 201, ev);
  }
  if ((mm = p.match(/^\/api\/admin\/events\/([a-f0-9]+)$/))) {
    const idx = db.events.findIndex((e) => e.id === mm[1]);
    if (idx < 0) return json(res, 404, { error: t('err.event') });
    if (m === 'PUT') {
      db.events[idx] = cleanEvent(await readBody(req), db.events[idx]);
      saveDb();
      return json(res, 200, db.events[idx]);
    }
    if (m === 'DELETE') {
      // оплачені квитки на видалену вечірку не пройдуть на вході: без прямої згоди не видаляємо
      const paid = db.orders.filter((o) => o.eventId === db.events[idx].id && o.status === 'paid');
      if (paid.length && url.searchParams.get('force') !== '1') {
        return json(res, 409, { error: `На цю вечірку є оплачені замовлення (${paid.length}). Краще зняти її з публікації.`, paid: paid.length, tickets: paid.reduce((n, o) => n + o.qty, 0) });
      }
      db.events.splice(idx, 1);
      saveDb();
      return json(res, 200, { ok: true });
    }
  }

  // Скасування оплаченого замовлення повертає квитки у продаж
  if (m === 'POST' && (mm = p.match(/^\/api\/admin\/orders\/([a-f0-9]{32})\/cancel$/))) {
    const o = db.orders.find((x) => x.id === mm[1]);
    if (!o) return json(res, 404, { error: t('pay.notfound') });
    releaseTickets(o);
    if (['paid', 'pending'].includes(o.status)) {
      addLog(o, o.status === 'paid' ? 'Скасовано в адмінці, квитки повернуто в продаж' : 'Скасовано в адмінці');
      if (o.status === 'pending' && PAY && o.pay && o.pay.ref && o.provider === PAY.id) PAY.cancel(o).catch(() => {});
      o.status = 'cancelled';
    }
    saveDb();
    return json(res, 200, o);
  }

  // Перепитати банк про замовлення
  if (m === 'POST' && (mm = p.match(/^\/api\/admin\/orders\/([a-f0-9]{32})\/sync$/))) {
    const o = db.orders.find((x) => x.id === mm[1]);
    if (!o) return json(res, 404, { error: t('pay.notfound') });
    if (!PAY || !o.pay || !o.pay.ref || o.provider !== PAY.id) return json(res, 409, { error: 'Це замовлення не оплачувалось через підключений банк' });
    await syncOrder(o, true);
    if (o.pay.error && Date.now() - Date.parse(o.pay.checkedAt) < 5000) return json(res, 502, { error: o.pay.error });
    return json(res, 200, o);
  }

  // Ключі банку й пошти. Секрети назад не віддаються: лише «збережено, закінчується на …»
  if (m === 'GET' && p === '/api/admin/integrations') {
    const cur = integrations();
    const out = {};
    for (const g of ['pay', 'mail']) {
      out[g] = Object.assign({}, cur[g]);
      for (const k of SECRET_KEYS[g]) out[g][k] = cur[g][k] ? { set: true, tail: String(cur[g][k]).slice(-4) } : { set: false };
    }
    const e = process.env;
    out.env = { MONO_TOKEN: !!e.MONO_TOKEN, WFP_MERCHANT_ACCOUNT: !!e.WFP_MERCHANT_ACCOUNT, WFP_SECRET_KEY: !!e.WFP_SECRET_KEY, PAYMENT_PROVIDER: e.PAYMENT_PROVIDER || '', PUBLIC_URL: e.PUBLIC_URL || e.RENDER_EXTERNAL_URL || '' };
    out.active = PAY ? PAY.id : 'demo';
    out.base = baseUrl(req);
    return json(res, 200, out);
  }
  if (m === 'PUT' && p === '/api/admin/integrations') {
    const b = await readBody(req, 64 * 1024);
    const cur = integrations();
    const next = { pay: Object.assign({}, cur.pay), mail: Object.assign({}, cur.mail) };
    for (const g of ['pay', 'mail']) {
      const src = (b && b[g]) || {};
      for (const [k, def] of Object.entries(INTEGRATION_DEFAULTS[g])) {
        if (!(k in src)) continue;
        const v = src[k];
        if (SECRET_KEYS[g].includes(k)) {
          if (v === null) next[g][k] = ''; // «Прибрати»
          else if (typeof v === 'string' && v.trim()) next[g][k] = v.trim().slice(0, 500); // порожнє — лишаємо старе
        } else if (typeof def === 'boolean') next[g][k] = !!v;
        else if (typeof def === 'number') next[g][k] = num(v, 1, 65535);
        else next[g][k] = String(v ?? '').trim().slice(0, 300);
      }
    }
    if (!['', 'demo', 'monobank', 'wayforpay'].includes(next.pay.provider)) next.pay.provider = '';
    if (!['off', 'smtp', 'brevo', 'resend'].includes(next.mail.provider)) next.mail.provider = 'off';
    if (!['ssl', 'starttls'].includes(next.mail.smtpSecure)) next.mail.smtpSecure = 'ssl';
    if (next.pay.publicUrl && !/^https?:\/\/[^\s/]+/.test(next.pay.publicUrl)) return json(res, 400, { error: 'Адреса сайту має починатися з https://' });
    if (next.mail.fromEmail && !mailer.validEmail(next.mail.fromEmail)) return json(res, 400, { error: 'Неправильна адреса відправника' });
    const was = PAY ? PAY.id : 'demo';
    db.settings = Object.assign({}, db.settings, { integrations: next });
    saveDb();
    applyIntegrations(true);
    const now = PAY ? PAY.id : 'demo';
    if (was !== now) console.log(`Оплата: ${PAY ? PAY.label : 'демо'} (змінено в адмінці)`);
    return json(res, 200, { ok: true, active: now });
  }
  // Тестовий лист: зразок квитка на вказану адресу
  if (m === 'POST' && p === '/api/admin/mail/test') {
    const b = await readBody(req);
    const to = String(b.to || '').trim();
    if (!mailer.validEmail(to)) return json(res, 400, { error: 'Вкажіть email, куди надіслати тестовий лист' });
    const ev = db.events.find((e) => e.published) || db.events[0] || { title: 'Тестова вечірка', venue: '', date: '' };
    const sample = { id: '0'.repeat(32), name: 'Тестовий покупець', email: to, qty: 2, amount: 2 * (Number(ev.price) || 500), code: 'TEST1234' };
    try {
      const mail = ticketMail(sample, ev);
      mail.subject = '[Тест] ' + mail.subject;
      await mailer.send(integrations().mail, mail);
      return json(res, 200, { message: `Тестовий лист надіслано на ${to}. Перевірте також папку «Спам».` });
    } catch (e) { return json(res, 502, { error: e.message }); }
  }
  // Повторно надіслати квиток
  if (m === 'POST' && (mm = p.match(/^\/api\/admin\/orders\/([a-f0-9]{32})\/email$/))) {
    const o = db.orders.find((x) => x.id === mm[1]);
    if (!o) return json(res, 404, { error: t('pay.notfound') });
    try { await sendTicket(o, true); return json(res, 200, o); } catch (e) { return json(res, 502, { error: e.message }); }
  }

  // Стан підключення банку
  if (m === 'GET' && p === '/api/admin/payments') {
    const base = baseUrl(req);
    return json(res, 200, { provider: PAY ? PAY.id : 'demo', label: PAY ? PAY.label : 'Демо', test: !!(PAY && PAY.test),
      base, publicUrl: payments.isPublic(base), currencyOk: /^(₴|грн\.?|uah)$/i.test(String(db.settings.currency).trim()) });
  }
  if (m === 'POST' && p === '/api/admin/payments/check') {
    if (!PAY) return json(res, 409, { error: 'Банк не підключено' });
    try { return json(res, 200, { message: await PAY.check() }); } catch (e) { return json(res, 502, { error: e.message }); }
  }

  if (m === 'POST' && p === '/api/admin/upload') {
    const b = await readBody(req, 8 * 1024 * 1024);
    const mt = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(str(b.dataUrl, 12 * 1024 * 1024));
    if (!mt) return json(res, 400, { error: 'Підтримуються PNG, JPG, WEBP, GIF' });
    const ext = mt[1] === 'jpeg' ? 'jpg' : mt[1];
    const name = newId(8) + '.' + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), Buffer.from(mt[2], 'base64'));
    return json(res, 201, { url: '/uploads/' + name });
  }

  return json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.headers.host && !url.pathname.startsWith('/api/pay/')) lastBase = baseUrl(req);
  try {
    // QR-код оплаченого квитка картинкою (для листа)
    const qm = url.pathname.match(/^\/qr\/([a-f0-9]{32})\.png$/);
    if (qm) {
      const o = db.orders.find((x) => x.id === qm[1] && x.status === 'paid');
      if (!o) return send(res, 404, 'Not found');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' });
      return res.end(mailer.qrPng(QR.matrix(TICKET_PREFIX + o.id)));
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

    if (url.pathname === '/adminorganize' || url.pathname === '/adminorganize/') {
      return serveFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    }
    if (/^\/pay\/[a-f0-9]{32}$/.test(url.pathname)) return serveFile(res, path.join(PUBLIC_DIR, 'pay.html'));
    if (url.pathname === '/mytickets' || url.pathname === '/mytickets/') return serveFile(res, path.join(PUBLIC_DIR, 'mytickets.html'));
    if (url.pathname === '/favicon.ico') return serveFile(res, path.join(PUBLIC_DIR, 'favicon.svg'));
    if (url.pathname === '/robots.txt') {
      return send(res, 200, `User-agent: *\nDisallow: /adminorganize\nDisallow: /scanner\nDisallow: /pay/\nDisallow: /api/\nSitemap: ${baseUrl(req)}/sitemap.xml\n`, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
    }
    if (url.pathname === '/sitemap.xml') {
      const base = baseUrl(req);
      const urls = ['/', ...upcomingEvents().map((e) => '/event/' + e.id), '/oferta', '/privacy'];
      return send(res, 200, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${escHtml(base + u)}</loc></url>`).join('\n')}\n</urlset>\n`,
        { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-cache' });
    }
    if (url.pathname === '/scanner' || url.pathname === '/scanner/') return serveFile(res, path.join(PUBLIC_DIR, 'scanner.html'));
    if (/^\/(oferta|privacy)\/?$/.test(url.pathname)) return serveFile(res, path.join(PUBLIC_DIR, 'legal.html'));
    if (url.pathname === '/') return sendIndex(req, res, '');
    const em = url.pathname.match(/^\/event\/([a-f0-9]+)$/);
    if (em) return db.events.some((e) => e.id === em[1] && e.published) ? sendIndex(req, res, em[1]) : notFound(res);
    if (url.pathname.startsWith('/uploads/')) {
      const f = safeJoin(UPLOAD_DIR, decodeURIComponent(url.pathname.slice('/uploads/'.length)));
      return f ? serveFile(res, f) : notFound(res);
    }
    const f = safeJoin(PUBLIC_DIR, decodeURIComponent(url.pathname));
    if (!f || ['admin.html', '404.html'].includes(path.basename(f))) return notFound(res);
    return serveFile(res, f);
  } catch (err) {
    if (!res.headersSent) json(res, err.status || 500, { error: err.status ? err.message : 'Помилка сервера' });
    if (!err.status) console.error(err);
  }
});

loadDb();
applyIntegrations();
server.listen(PORT, BEHIND_PROXY ? '0.0.0.0' : undefined, () => {
  console.log(`Сайт:    http://localhost:${PORT}`);
  console.log(`Адмінка: http://localhost:${PORT}/adminorganize`);
});
