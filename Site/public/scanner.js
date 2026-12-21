/* Сканер квитків для охорони: камера, сканер-пістолет або ручний код. */
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const time = (d) => new Date(d).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  let tr = window.TEXTS.make(); // тексти, які можна міняти в адмінці
  const plural = (n) => (n % 10 === 1 && n % 100 !== 11 ? tr('scan.p1') : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? tr('scan.p2') : tr('scan.p5'));

  // на телефоні не ставимо курсор у поле: щоразу вискакувала б клавіатура. Сканер-пістолет працює і так (див. keydown)
  const focusCode = () => { if (matchMedia('(pointer: fine)').matches) $('#code').focus(); };

  let events = [];
  let eventId = localStorage.getItem('scanner-event') || '';
  const log = [];
  let busy = false;
  let lastCode = '', lastAt = 0;

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && !url.endsWith('/login')) { showLogin(); throw new Error('Потрібен вхід'); }
    if (!r.ok) throw new Error(d.error || tr('scan.error'));
    return d;
  }

  // ---------- вхід ----------
  function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); stopCamera(); $('#password').focus(); }
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#login-err').textContent = '';
    try { await api('POST', '/api/scanner/login', { password: $('#password').value }); $('#password').value = ''; boot(); }
    catch (err) { $('#login-err').textContent = err.message; }
  });
  $('#logout').onclick = async () => { await api('POST', '/api/scanner/logout'); showLogin(); };

  async function boot() {
    try { events = await api('GET', '/api/scanner/events'); } catch { showLogin(); return; }
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
    if (!events.find((e) => e.id === eventId)) {
      const today = new Date().toISOString().slice(0, 10);
      eventId = (events.find((e) => String(e.date).slice(0, 10) >= today) || events[0] || {}).id || '';
    }
    $('#event').innerHTML = events.map((e) => `<option value="${esc(e.id)}" ${e.id === eventId ? 'selected' : ''}>${esc(e.title)} — ${esc(new Date(e.date).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short' }))}</option>`).join('');
    renderStats();
    focusCode();
  }
  $('#event').onchange = (e) => { eventId = e.target.value; localStorage.setItem('scanner-event', eventId); renderStats(); focusCode(); };

  function renderStats(stats) {
    const ev = events.find((e) => e.id === eventId);
    if (!ev) return;
    if (stats) { ev.checkedIn = stats.checkedIn; if (stats.sold != null) ev.sold = stats.sold; }
    $('#in').textContent = ev.checkedIn;
    $('#sold').textContent = ev.sold;
    $('#bar').style.width = ev.sold ? Math.min(100, (ev.checkedIn / ev.sold) * 100) + '%' : '0';
  }
  // лічильник оновлюється, навіть якщо сканують з кількох телефонів
  setInterval(async () => {
    if ($('#app').classList.contains('hidden')) return;
    try { events = await api('GET', '/api/scanner/events'); renderStats(); } catch { /* ignore */ }
  }, 15000);

  // ---------- перевірка ----------
  async function check(raw) {
    const code = String(raw || '').trim();
    if (!code || busy) return;
    const now = Date.now();
    if (code === lastCode && now - lastAt < 4000) return; // та сама картинка в кадрі
    lastCode = code; lastAt = now;
    busy = true;
    try {
      const r = await api('POST', '/api/scanner/check', { code, eventId });
      if (r.stats) renderStats(r.stats);
      show(r);
      addLog(r);
    } catch (err) {
      show({ result: 'error', message: err.message });
    } finally {
      busy = false;
    }
  }

  const VIEW = {
    ok: { cls: 'ok', icon: '✓', title: 'scan.ok' },
    already: { cls: 'warn', icon: '!', title: 'scan.already' },
    wrong_event: { cls: 'bad', icon: '✕', title: 'scan.other' },
    invalid: { cls: 'bad', icon: '✕', title: 'scan.unpaid' },
    not_found: { cls: 'bad', icon: '✕', title: 'scan.none' },
    error: { cls: 'bad', icon: '✕', title: 'scan.error' }
  };

  let hideTimer;
  function show(r) {
    const v = VIEW[r.result] || VIEW.error;
    const t = r.ticket;
    let meta = '';
    if (r.result === 'already') meta = esc(tr('scan.alreadyAt', { time: time(t.checkedInAt) }));
    if (r.result === 'wrong_event') meta = esc(tr('scan.otherName', { event: t.eventTitle }));
    if (r.result === 'error') meta = esc(r.message);
    $('#result').className = 'result ' + v.cls;
    $('#result').innerHTML = `<div class="icon">${v.icon}</div><h2>${esc(tr(v.title))}</h2>
      ${t ? `<div class="who">${esc(t.name)}</div>` : ''}
      ${t && r.result === 'ok' ? `<div class="persons">${t.qty} ${esc(plural(t.qty))}</div>` : ''}
      ${t && t.code ? `<div class="meta">${esc(tr('scan.codeWord', { code: t.code }))}</div>` : ''}
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      <div class="tap">${esc(tr('scan.tap'))}</div>`;
    feedback(r.result === 'ok');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideResult, r.result === 'ok' ? 2200 : 4000);
  }
  function hideResult() { $('#result').classList.add('hidden'); $('#code').value = ''; focusCode(); }
  $('#result').onclick = hideResult;

  // звук і вібрація: короткий високий — добре, два низькі — погано
  let actx;
  function feedback(good) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const beep = (f, at, dur) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.frequency.value = f; o.type = 'square';
        g.gain.setValueAtTime(0.12, actx.currentTime + at);
        g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + at + dur);
        o.connect(g).connect(actx.destination);
        o.start(actx.currentTime + at); o.stop(actx.currentTime + at + dur);
      };
      if (good) beep(1320, 0, 0.15); else { beep(220, 0, 0.18); beep(180, 0.22, 0.25); }
    } catch { /* без звуку */ }
    if (navigator.vibrate) navigator.vibrate(good ? 80 : [200, 80, 200]);
  }

  function addLog(r) {
    log.unshift({ r, at: new Date() });
    log.length = Math.min(log.length, 25);
    const color = { ok: 'var(--ok)', already: 'var(--warn)' };
    $('#log').innerHTML = log.map(({ r: x, at }, i) => {
      const t = x.ticket;
      return `<div class="log-item"><i style="background:${color[x.result] || 'var(--bad)'}"></i>
        <div><b>${esc(tr((VIEW[x.result] || VIEW.error).title))}</b>${t ? ` · ${esc(t.name)} · ${t.qty} ${esc(plural(t.qty))}` : ''}<small>${time(at)}${t ? ' · ' + esc(t.code) : ''}</small></div>
        ${x.result === 'ok' && !x.undone ? `<button class="btn ghost sm" data-undo="${i}">${esc(tr('scan.undo'))}</button>` : x.undone ? `<small>${esc(tr('scan.undone'))}</small>` : '<span></span>'}</div>`;
    }).join('');
    document.querySelectorAll('[data-undo]').forEach((b) => (b.onclick = async () => {
      const item = log[Number(b.dataset.undo)];
      if (!(await askConfirm(tr('scan.undoAsk', { name: item.r.ticket.name }), { ok: tr('scan.undo'), cancel: tr('scan.undoKeep'), danger: true }))) return;
      const d = await api('POST', '/api/scanner/undo/' + item.r.ticket.id);
      item.r.undone = true;
      renderStats(d.stats);
      lastCode = ''; // щоб цей квиток можна було одразу просканувати знову
      b.replaceWith(Object.assign(document.createElement('small'), { textContent: tr('scan.undone') }));
    }));
  }

  // ручний ввід і сканер-пістолет (він «друкує» код і натискає Enter)
  $('#manual').addEventListener('submit', (e) => { e.preventDefault(); lastCode = ''; check($('#code').value); });
  document.addEventListener('keydown', (e) => {
    if ($('#app').classList.contains('hidden')) return;
    if (!$('#result').classList.contains('hidden')) { if (e.key === 'Enter' || e.key === 'Escape') hideResult(); return; }
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag !== 'INPUT' && tag !== 'SELECT' && e.key.length === 1) $('#code').focus();
  });

  // ---------- камера ----------
  let stream = null, detector = null, loopTimer = null, canvas = null;

  async function getDetector() {
    if ('BarcodeDetector' in window) {
      try {
        const formats = await window.BarcodeDetector.getSupportedFormats();
        if (formats.includes('qr_code')) {
          const bd = new window.BarcodeDetector({ formats: ['qr_code'] });
          return async (video) => { const r = await bd.detect(video); return r[0] && r[0].rawValue; };
        }
      } catch { /* далі — запасний варіант */ }
    }
    // Запасний розпізнавач: якщо покласти бібліотеку jsQR у /vendor/jsQR.js, камера запрацює і на iPhone
    if (!window.jsQR) {
      await new Promise((res) => {
        const s = document.createElement('script');
        s.src = '/vendor/jsQR.js'; s.onload = res; s.onerror = res;
        document.head.appendChild(s);
      });
    }
    if (window.jsQR) {
      canvas = canvas || document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      return async (video) => {
        const w = Math.min(640, video.videoWidth), h = Math.round(video.videoHeight * (w / video.videoWidth));
        if (!w || !h) return null;
        canvas.width = w; canvas.height = h;
        ctx.drawImage(video, 0, 0, w, h);
        const r = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
        return r && r.data;
      };
    }
    return null;
  }

  async function startCamera() {
    if (!window.isSecureContext) {
      $('#cam-msg').textContent = tr('scan.camHttps');
      return;
    }
    detector = detector || await getDetector();
    if (!detector) {
      $('#cam-msg').textContent = tr('scan.camNo');
      $('#cam-start').classList.add('hidden');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    } catch (err) {
      $('#cam-msg').textContent = tr('scan.camDenied');
      return;
    }
    const video = $('#video');
    video.srcObject = stream;
    await video.play();
    ['#video', '#frame', '#cam-tools'].forEach((s) => $(s).classList.remove('hidden'));
    $('#cam-off').classList.add('hidden');
    if ('wakeLock' in navigator) navigator.wakeLock.request('screen').catch(() => {});
    const tick = async () => {
      if (!stream) return;
      if ($('#result').classList.contains('hidden') && !busy && video.readyState >= 2) {
        try { const v = await detector(video); if (v) await check(v); } catch { /* наступний кадр */ }
      }
      loopTimer = setTimeout(tick, 220);
    };
    tick();
  }
  function stopCamera() {
    clearTimeout(loopTimer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    ['#video', '#frame', '#cam-tools'].forEach((s) => $(s).classList.add('hidden'));
    $('#cam-off').classList.remove('hidden');
  }
  $('#cam-start').onclick = startCamera;
  $('#cam-stop').onclick = stopCamera;

  fetch('/api/site').then((r) => r.json()).then((s) => {
    tr = window.TEXTS.make(s.settings.texts);
    window.TEXTS.apply(tr, document);
    document.title = tr('title.scanner');
  }).catch(() => {}).then(boot);
})();
