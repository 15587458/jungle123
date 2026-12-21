'use strict';
/*
 * Відправка листів без сторонніх бібліотек.
 *   smtp   — будь-яка пошта з SMTP (Gmail з паролем застосунку, ukr.net, Zoho, Brevo SMTP…)
 *   brevo  — API Brevo (300 листів на день безкоштовно)
 *   resend — API Resend
 * Налаштування: адмінка → «Оплата і пошта».
 */
const net = require('net');
const tls = require('tls');
const zlib = require('zlib');
const crypto = require('crypto');
const os = require('os');

const TIMEOUT = 20000;

// ---------- PNG з QR-кодом (для вкладення в лист) ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** Матриця QR → PNG (чорно-біла, з білою рамкою). */
function qrPng(matrix, scale = 8, quiet = 4) {
  const n = matrix.length, size = (n + quiet * 2) * scale;
  const raw = Buffer.alloc((size + 1) * size, 255);
  for (let y = 0; y < size; y++) {
    raw[y * (size + 1)] = 0; // без фільтра
    const my = Math.floor(y / scale) - quiet;
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - quiet;
      if (my >= 0 && my < n && mx >= 0 && mx < n && matrix[my][mx]) raw[y * (size + 1) + 1 + x] = 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 0; // 8 біт, відтінки сірого
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- лист у форматі MIME ----------
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const wrap = (s) => s.replace(/.{1,76}/g, '$&\r\n');
const addr = (name, email) => (name ? `${word(name.replace(/["\r\n]/g, ''))} <${email}>` : `<${email}>`);
const clean = (s) => String(s || '').replace(/[\r\n]/g, ' ').trim();
const validEmail = (s) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(String(s || ''));

function mime(m) {
  const id = () => crypto.randomBytes(12).toString('hex');
  const mixed = 'mx' + id(), alt = 'al' + id(), rel = 'rl' + id();
  const domain = m.from.split('@')[1] || 'localhost';
  const head = [
    `From: ${addr(m.fromName, m.from)}`,
    `To: ${addr(m.toName, m.to)}`,
    ...(m.replyTo ? [`Reply-To: <${m.replyTo}>`] : []),
    `Subject: ${word(clean(m.subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id()}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`
  ];
  const inline = (m.attachments || []).filter((a) => a.cid);
  const files = (m.attachments || []).filter((a) => !a.cid);
  const part = (type, body) => `Content-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(b64(body))}`;
  const att = (a, disp) => `Content-Type: ${a.type}; name="${a.filename}"\r\nContent-Transfer-Encoding: base64\r\n` +
    `Content-Disposition: ${disp}; filename="${a.filename}"\r\n${a.cid ? `Content-ID: <${a.cid}>\r\n` : ''}\r\n${wrap(a.content.toString('base64'))}`;
  const alternative = `Content-Type: multipart/alternative; boundary="${alt}"\r\n\r\n` +
    `--${alt}\r\n${part('text/plain', m.text)}\r\n--${alt}\r\n${part('text/html', m.html)}\r\n--${alt}--`;
  const related = inline.length
    ? `Content-Type: multipart/related; boundary="${rel}"\r\n\r\n--${rel}\r\n${alternative}\r\n${inline.map((a) => `--${rel}\r\n${att(a, 'inline')}`).join('\r\n')}\r\n--${rel}--`
    : alternative;
  const body = [`--${mixed}\r\n${related}`, ...files.map((a) => `--${mixed}\r\n${att(a, 'attachment')}`)].join('\r\n') + `\r\n--${mixed}--\r\n`;
  return head.join('\r\n') + '\r\n\r\n' + body;
}

// ---------- SMTP ----------
function smtpSend(cfg, m) {
  return new Promise((resolve, reject) => {
    const port = Number(cfg.smtpPort) || (cfg.smtpSecure === 'ssl' ? 465 : 587);
    const ssl = cfg.smtpSecure === 'ssl' || (cfg.smtpSecure !== 'starttls' && port === 465);
    let sock, buf = '', waiting = null, done = false;
    const replies = [];
    const fail = (e) => { if (done) return; done = true; try { sock.destroy(); } catch { /* */ } reject(e instanceof Error ? e : new Error(String(e))); };
    const timer = setTimeout(() => fail(new Error('Поштовий сервер не відповідає (час очікування минув). Перевірте сервер і порт.')), TIMEOUT);
    const onData = (d) => {
      buf += d.toString('utf8');
      // відповідь закінчується рядком «250 текст» (без дефіса після коду)
      let found = true;
      while (found) {
        found = false;
        const lines = buf.split('\r\n');
        for (let i = 0; i < lines.length - 1; i++) {
          if (/^\d{3}( |$)/.test(lines[i])) {
            replies.push(lines.slice(0, i + 1).join('\n'));
            buf = lines.slice(i + 1).join('\r\n');
            found = true;
            break;
          }
        }
      }
      if (waiting && replies.length) { const w = waiting; waiting = null; w(replies.shift()); }
    };
    const read = () => new Promise((r) => { if (replies.length) r(replies.shift()); else waiting = r; });
    const cmd = async (line, expect, hide) => {
      if (line != null) sock.write(line + '\r\n');
      const reply = await read();
      const code = Number(reply.slice(0, 3));
      if (!expect.includes(code)) {
        const what = hide || (line ? line.split(' ')[0] : 'підключення');
        throw new Error(`Поштовий сервер відхилив ${what}: ${reply.replace(/\n/g, ' ').slice(0, 200)}`);
      }
      return reply;
    };
    const attach = (s) => { sock = s; sock.on('data', onData); sock.on('error', (e) => fail(new Error('Помилка з’єднання з поштовим сервером: ' + e.message))); };
    const host = os.hostname().replace(/[^\w.-]/g, '') || 'localhost';
    // ім'я сервера для перевірки сертифіката (IP-адресу передавати не можна)
    const sni = net.isIP(cfg.smtpHost) ? undefined : cfg.smtpHost;

    const run = async () => {
      await cmd(null, [220]);
      let ehlo = await cmd(`EHLO ${host}`, [250]);
      if (!ssl) {
        if (!/STARTTLS/i.test(ehlo)) throw new Error('Сервер не підтримує шифрування STARTTLS. Оберіть SSL і порт 465.');
        await cmd('STARTTLS', [220]);
        sock.removeListener('data', onData);
        await new Promise((ok, bad) => {
          const t = tls.connect({ socket: sock, servername: sni }, ok);
          t.once('error', bad);
          attach(t);
        });
        ehlo = await cmd(`EHLO ${host}`, [250]);
      }
      if (cfg.smtpUser) {
        if (/AUTH[ =][^\n]*PLAIN/i.test(ehlo)) {
          await cmd('AUTH PLAIN ' + Buffer.from(`\0${cfg.smtpUser}\0${cfg.smtpPass || ''}`).toString('base64'), [235], 'логін або пароль');
        } else {
          await cmd('AUTH LOGIN', [334]);
          await cmd(Buffer.from(cfg.smtpUser).toString('base64'), [334], 'логін');
          await cmd(Buffer.from(cfg.smtpPass || '').toString('base64'), [235], 'логін або пароль');
        }
      }
      await cmd(`MAIL FROM:<${m.from}>`, [250]);
      await cmd(`RCPT TO:<${m.to}>`, [250, 251]);
      await cmd('DATA', [354]);
      const data = mime(m).replace(/\r\n\./g, '\r\n..');
      const reply = await cmd(data + '\r\n.', [250]);
      sock.write('QUIT\r\n');
      return reply;
    };

    const start = () => run().then((r) => { done = true; clearTimeout(timer); sock.end(); resolve({ id: r.slice(4, 120) }); }, (e) => { clearTimeout(timer); fail(e); });
    if (ssl) {
      const s = tls.connect({ host: cfg.smtpHost, port, servername: sni }, start);
      attach(s);
    } else {
      const s = net.connect({ host: cfg.smtpHost, port }, start);
      attach(s);
    }
  });
}

// ---------- API-сервіси ----------
async function post(url, headers, body) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json' }, headers), body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT) });
  } catch (e) { throw new Error('Поштовий сервіс не відповідає: ' + e.message); }
  const text = await r.text();
  let d = {}; try { d = JSON.parse(text); } catch { /* */ }
  if (!r.ok) throw new Error(`Поштовий сервіс відповів помилкою ${r.status}: ${d.message || d.error || text.slice(0, 200)}`);
  return d;
}
const API = {
  brevo: (cfg, m) => post(process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email', { 'api-key': cfg.apiKey }, {
    sender: { email: m.from, name: m.fromName || undefined },
    to: [{ email: m.to, name: m.toName || undefined }],
    replyTo: m.replyTo ? { email: m.replyTo } : undefined,
    subject: m.subject, htmlContent: m.html, textContent: m.text,
    attachment: (m.attachments || []).map((a) => ({ name: a.filename, content: a.content.toString('base64') }))
  }).then((d) => ({ id: d.messageId })),
  resend: (cfg, m) => post(process.env.RESEND_API_URL || 'https://api.resend.com/emails', { Authorization: 'Bearer ' + cfg.apiKey }, {
    from: m.fromName ? `${m.fromName.replace(/[<>"]/g, '')} <${m.from}>` : m.from,
    to: [m.to], reply_to: m.replyTo || undefined,
    subject: m.subject, html: m.html, text: m.text,
    attachments: (m.attachments || []).map((a) => ({ filename: a.filename, content: a.content.toString('base64') }))
  }).then((d) => ({ id: d.id }))
};

/** Чого не вистачає в налаштуваннях пошти (порожньо — все гаразд). */
function problems(cfg) {
  if (!cfg || !cfg.provider || cfg.provider === 'off') return ['відправку вимкнено'];
  const p = [];
  if (!validEmail(cfg.fromEmail)) p.push('адреса відправника');
  if (cfg.provider === 'smtp') { if (!cfg.smtpHost) p.push('SMTP-сервер'); if (!cfg.smtpUser) p.push('логін SMTP'); if (!cfg.smtpPass) p.push('пароль SMTP'); }
  else if (!cfg.apiKey) p.push('API-ключ');
  return p;
}

/**
 * Надіслати лист. cfg — налаштування з адмінки, m: { to, toName, subject, html, text, attachments:[{filename,type,content:Buffer,cid?}] }.
 * Для API-сервісів вбудовані картинки (cid) стають звичайними вкладеннями.
 */
async function send(cfg, m) {
  const p = problems(cfg);
  if (p.length) throw new Error('Пошту не налаштовано: ' + p.join(', '));
  if (!validEmail(m.to)) throw new Error('Неправильна адреса отримувача');
  const msg = Object.assign({ from: cfg.fromEmail.trim(), fromName: clean(cfg.fromName), replyTo: validEmail(cfg.replyTo) ? cfg.replyTo.trim() : '' }, m);
  if (cfg.provider === 'smtp') return smtpSend(cfg, msg);
  if (!API[cfg.provider]) throw new Error('Невідомий поштовий сервіс');
  return API[cfg.provider](cfg, msg);
}

module.exports = { send, problems, qrPng, mime, validEmail };
