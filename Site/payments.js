'use strict';
/*
 * Оплата через monobank (plata by mono) або WayForPay.
 *
 * Головне правило: повідомленню, яке прийшло на сайт, ми не віримо на слово.
 * Отримавши його, сайт сам питає банк про стан платежу (за своїм ключем, по HTTPS)
 * і лише за відповіддю банку видає квиток. Тому підробити оплату запитом не вийде.
 *
 * Налаштування в .env (або в Environment на хостингу):
 *   MONO_TOKEN=...                       — токен monobank (тестовий або робочий)
 *   WFP_MERCHANT_ACCOUNT=... WFP_SECRET_KEY=...   — дані магазину WayForPay
 *   PAYMENT_PROVIDER=monobank|wayforpay|demo — якщо заповнено обидва банки
 *   PUBLIC_URL=https://ваш-сайт          — адреса сайту для повернення з банку
 */
const crypto = require('crypto');

const PAY_TTL_S = 20 * 60; // стільки часу покупець має на сторінці банку

const MONO_API = (process.env.MONO_API_URL || 'https://api.monobank.ua').replace(/\/$/, '');
const WFP_PAY = process.env.WFP_PAY_URL || 'https://secure.wayforpay.com/pay';
const WFP_API = process.env.WFP_API_URL || 'https://api.wayforpay.com/api';

async function call(url, opts = {}) {
  let r;
  try {
    r = await fetch(url, Object.assign({ signal: AbortSignal.timeout(15000) }, opts));
  } catch (e) {
    throw new Error('Банк не відповідає: ' + (e.name === 'TimeoutError' ? 'час очікування минув' : e.message));
  }
  const text = await r.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 300) }; }
  if (!r.ok) {
    const msg = data.errText || data.errorDescription || data.message || data.reason || data.raw || r.statusText;
    throw Object.assign(new Error(`Банк відповів помилкою ${r.status}: ${msg}`), { status: r.status, data });
  }
  return data;
}

// Сума в гривнях як рядок: 900 → "900", 99.5 → "99.50"
const uah = (n) => (Number.isInteger(Number(n)) ? String(Number(n)) : Number(n).toFixed(2));
const isPublic = (base) => {
  try {
    const u = new URL(base);
    return u.protocol === 'https:' && !/^(localhost|127\.|10\.|192\.168\.|0\.0\.0\.0|\[::1\])/.test(u.hostname) && !u.hostname.endsWith('.localhost');
  } catch { return false; }
};

// ---------- monobank ----------
function monobank(token) {
  const headers = { 'X-Token': token, 'Content-Type': 'application/json' };
  const STATES = { success: 'paid', failure: 'failed', expired: 'failed', reversed: 'refunded', created: 'pending', processing: 'pending', hold: 'pending' };
  return {
    id: 'monobank',
    label: 'monobank',
    test: false,
    async start(o, ev, base) {
      const body = {
        amount: Math.round(o.amount * 100), // у копійках
        ccy: 980,
        merchantPaymInfo: { reference: o.id, destination: `Квитки: ${ev.title} × ${o.qty}`.slice(0, 280) },
        redirectUrl: `${base}/api/pay/return/${o.id}`,
        validity: PAY_TTL_S,
        paymentType: 'debit'
      };
      // повідомлення від банку дійде лише на публічну https-адресу; без нього сайт перевіряє сам
      if (isPublic(base)) body.webHookUrl = `${base}/api/pay/mono/webhook`;
      const d = await call(`${MONO_API}/api/merchant/invoice/create`, { method: 'POST', headers, body: JSON.stringify(body) });
      if (!d.invoiceId || !d.pageUrl) throw new Error('monobank не повернув посилання на оплату');
      return { ref: d.invoiceId, url: d.pageUrl };
    },
    async status(o, ref = o.pay.ref) {
      const d = await call(`${MONO_API}/api/merchant/invoice/status?invoiceId=${encodeURIComponent(ref)}`, { headers });
      const p = d.paymentInfo || {};
      return {
        state: STATES[d.status] || 'pending',
        bankStatus: d.status,
        amount: typeof d.amount === 'number' ? d.amount / 100 : null,
        reason: d.failureReason || (d.errCode ? `код ${d.errCode}` : '') || (d.status === 'expired' ? 'час на оплату минув' : ''),
        info: {
          card: p.maskedPan, system: p.paymentSystem, method: { pan: 'картка', apple: 'Apple Pay', google: 'Google Pay', monobank: 'застосунок monobank', wallet: 'збережена картка', direct: 'картка' }[p.paymentMethod] || p.paymentMethod,
          bank: p.bank, approvalCode: p.approvalCode, rrn: p.rrn, fee: typeof p.fee === 'number' ? p.fee / 100 : undefined,
          errCode: d.errCode, modified: d.modifiedDate
        }
      };
    },
    // недійсний рахунок: щоб після скасування замовлення за ним не можна було заплатити
    async cancel(o) {
      await call(`${MONO_API}/api/merchant/invoice/remove`, { method: 'POST', headers, body: JSON.stringify({ invoiceId: o.pay.ref }) });
    },
    // перевірка токена: запит, який потребує правильного X-Token
    async check() {
      try {
        await call(`${MONO_API}/api/merchant/pubkey`, { headers });
      } catch (e) {
        if (e.status === 403 || e.status === 401) throw new Error('monobank не прийняв токен. Перевірте MONO_TOKEN.');
        throw e;
      }
      return 'Токен monobank правильний, банк відповідає.';
    },
    // у повідомленні банку шукаємо лише номер рахунку; стан усе одно питаємо в банку
    refFromWebhook: (body) => body && typeof body.invoiceId === 'string' ? body.invoiceId : null
  };
}

// ---------- WayForPay ----------
function wayforpay(account, secret, domain) {
  const sign = (parts) => crypto.createHmac('md5', secret).update(parts.join(';'), 'utf8').digest('hex');
  const STATES = { Approved: 'paid', Declined: 'failed', Expired: 'failed', Refunded: 'refunded', Voided: 'refunded', 'Refunded/Voided': 'refunded', RefundInProcessing: 'refunded' };
  const api = (body) => call(WFP_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    id: 'wayforpay',
    label: 'WayForPay',
    test: account === 'test_merch_n1',
    async start(o, ev, base) {
      // нова спроба після відмови банку отримує новий номер: WayForPay не приймає однакових
      const attempt = (o.pay && o.pay.attempt || 0) + 1;
      const ref = `${o.id}-${attempt}`;
      const name = `Квитки: ${ev.title}`.slice(0, 200);
      const f = {
        merchantAccount: account,
        merchantAuthType: 'SimpleSignature',
        merchantDomainName: domain || new URL(base).hostname,
        merchantTransactionSecureType: 'AUTO',
        orderReference: ref,
        orderDate: String(Math.floor(Date.parse(o.createdAt) / 1000)),
        amount: uah(o.amount),
        currency: 'UAH',
        'productName[]': name,
        'productCount[]': String(o.qty),
        'productPrice[]': uah(o.amount / o.qty),
        clientEmail: o.email,
        returnUrl: `${base}/api/pay/return/${o.id}`,
        language: 'UA',
        orderLifetime: String(PAY_TTL_S)
      };
      if (o.phone) f.clientPhone = o.phone.replace(/[^\d]/g, '').slice(-12);
      if (isPublic(base)) f.serviceUrl = `${base}/api/pay/wfp/callback`;
      f.merchantSignature = sign([f.merchantAccount, f.merchantDomainName, f.orderReference, f.orderDate, f.amount, f.currency,
        f['productName[]'], f['productCount[]'], f['productPrice[]']]);
      return { ref, attempt, form: { action: WFP_PAY, fields: f } };
    },
    async status(o, ref = o.pay.ref) {
      const d = await api({ transactionType: 'CHECK_STATUS', merchantAccount: account, orderReference: ref,
        merchantSignature: sign([account, ref]), apiVersion: 1 });
      const code = Number(d.reasonCode);
      if (code === 1113) throw new Error('WayForPay: неправильний підпис. Перевірте WFP_SECRET_KEY.');
      if (code === 1127 || !d.transactionStatus) return { state: 'pending', bankStatus: 'не розпочато', info: {} };
      return {
        state: STATES[d.transactionStatus] || 'pending',
        bankStatus: d.transactionStatus,
        amount: d.amount != null ? Number(d.amount) : null,
        reason: d.transactionStatus === 'Approved' ? '' : [d.reason, d.reasonCode && `код ${d.reasonCode}`].filter(Boolean).join(', '),
        info: {
          card: d.cardPan, system: d.cardType, bank: d.issuerBankName, approvalCode: d.authCode,
          fee: d.fee != null ? Number(d.fee) : undefined, reasonCode: d.reasonCode, refunded: d.refundAmount || undefined
        }
      };
    },
    async cancel() { /* рахунок WayForPay сам стає недійсним після orderLifetime */ },
    // перевірка даних магазину: статус неіснуючого замовлення.
    // «Не знайдено» (1127) означає, що банк прийняв і назву магазину, і підпис
    async check() {
      const ref = 'check-' + Date.now();
      const d = await api({ transactionType: 'CHECK_STATUS', merchantAccount: account, orderReference: ref,
        merchantSignature: sign([account, ref]), apiVersion: 1 }).catch((e) => e.data || { reason: e.message });
      if (Number(d.reasonCode) === 1113) throw new Error('WayForPay не прийняв підпис. Перевірте WFP_SECRET_KEY.');
      if (Number(d.reasonCode) === 1127 || d.transactionStatus) return 'Дані магазину WayForPay правильні, банк відповідає.';
      throw new Error(`WayForPay відповів: ${d.reason || 'невідома відповідь'}${d.reasonCode ? ` (код ${d.reasonCode})` : ''}`);
    },
    refFromWebhook: (body) => body && typeof body.orderReference === 'string' ? body.orderReference : null,
    // відповідь, яку WayForPay чекає на кожне повідомлення, інакше повторює його 4 дні
    accept(ref) {
      const time = Math.floor(Date.now() / 1000);
      return { orderReference: ref, status: 'accept', time, signature: sign([ref, 'accept', time]) };
    }
  };
}

function create(env) {
  const mono = env.MONO_TOKEN && env.MONO_TOKEN.trim();
  const wfp = env.WFP_MERCHANT_ACCOUNT && env.WFP_SECRET_KEY;
  let want = String(env.PAYMENT_PROVIDER || '').trim().toLowerCase();
  if (want === 'mono') want = 'monobank';
  if (want === 'demo') return null;
  if (want === 'wayforpay' && wfp) return wayforpay(env.WFP_MERCHANT_ACCOUNT.trim(), env.WFP_SECRET_KEY.trim(), (env.WFP_DOMAIN || '').trim());
  if (want === 'monobank' && mono) return monobank(mono);
  if (want) console.warn(`⚠  PAYMENT_PROVIDER=${want}, але дані цього банку в .env не заповнено.`);
  if (mono) return monobank(mono);
  if (wfp) return wayforpay(env.WFP_MERCHANT_ACCOUNT.trim(), env.WFP_SECRET_KEY.trim(), (env.WFP_DOMAIN || '').trim());
  return null;
}

module.exports = { create, isPublic, PAY_TTL_S };
