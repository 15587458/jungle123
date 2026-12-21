/* Вітрина: лендинг вечірки, інші вечірки, покупка квитка. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const app = $('#app');
  let site = null;
  let current = null; // вечірка на екрані
  let qty = 1;
  let t = window.TEXTS.make(); // тексти, які можна міняти в адмінці

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rich = (s) => esc(s).replace(/\*(.+?)\*/g, '<em>$1</em>'); // *слово* — виділення акцентом
  const safeUrl = (u) => (/^(\/|https?:\/\/)/.test(u || '') ? String(u).replace(/["'()\\\s]/g, encodeURIComponent) : '');
  const bgImg = (u) => (safeUrl(u) ? `background-image:url('${safeUrl(u)}')` : '');
  const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const paras = (s) => String(s || '').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  const cur = () => site.settings.currency;
  const money = (n) => `${Number(n || 0).toLocaleString('uk-UA')}${cur()}`;
  const pad2 = (n) => String(n).padStart(2, '0');
  const dt = (d) => { const t = new Date(d); return isNaN(t) ? null : t; };
  const fmtDay = (d) => { const t = dt(d); return t ? t.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' }) : esc(d || ''); };
  const fmtTime = (d) => { const t = dt(d); return t ? t.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }) : ''; };
  const themeOf = (ev) => (ev && ev.theme) || site.theme;
  const soldText = (ev) => (ev.past ? t('tickets.past') : site.settings.soldOutText);
  const colorsOf = (ev) => Object.assign({}, window.THEMES.PRESETS.jungle.colors, themeOf(ev).colors);

  // ---------- шапка і меню ----------
  const header = $('#header');
  const onScroll = () => header.classList.toggle('scrolled', scrollY > 40);
  addEventListener('scroll', onScroll, { passive: true });

  const menu = $('#menu');
  const setMenu = (open) => { menu.classList.toggle('open', open); menu.setAttribute('aria-hidden', String(!open)); document.body.style.overflow = open ? 'hidden' : ''; };
  $('#menu-open').onclick = () => setMenu(true);
  $('#menu-close').onclick = () => setMenu(false);
  menu.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') { setMenu(false); setSheet(false); } });

  function renderChrome(links) {
    const s = site.settings;
    window.TEXTS.apply(t, document);
    $('#logo-text').textContent = s.siteName;
    const img = $('#logo-img');
    if (safeUrl(s.logoImage)) { img.src = safeUrl(s.logoImage); img.classList.remove('hidden'); $('#logo-text').classList.add('hidden'); }
    else { img.classList.add('hidden'); $('#logo-text').classList.remove('hidden'); }
    $('#menu-nav').innerHTML = links.map(([href, label], i) => `<a href="${href}"><small>${pad2(i + 1)}</small>${esc(label)}</a>`).join('');
    $('#menu-foot').innerHTML = [
      safeUrl(s.instagram) && `<a href="${esc(safeUrl(s.instagram))}" target="_blank" rel="noopener">${esc(t('link.instagram'))}</a>`,
      safeUrl(s.telegram) && `<a href="${esc(safeUrl(s.telegram))}" target="_blank" rel="noopener">${esc(t('link.telegram'))}</a>`,
      `<span>${esc(s.tagline)}</span>`
    ].filter(Boolean).join('');
  }

  // ---------- розмітка секцій ----------
  function hero(ev) {
    const s = site.settings;
    const sold = ev.remaining <= 0;
    return `<section class="hero" id="top">
      <div class="hero-photo" style="${bgImg(ev.image || s.heroImage)}"></div>
      <div class="scene" id="scene"></div>
      <div class="hero-content">
        <div class="eyebrow reveal">${esc(s.siteName)} ✦ ${esc(s.tagline)}</div>
        <h1 class="reveal d1">${esc(ev.title)}</h1>
        ${ev.subtitle ? `<div class="sub reveal d2">${esc(ev.subtitle)}</div>` : ''}
        <div class="date reveal d2">${fmtDay(ev.date)}${fmtTime(ev.date) ? ', ' + fmtTime(ev.date) : ''}</div>
        <div class="venue reveal d2">${esc(ev.venue)}</div>
        <div class="cta reveal d3"><a class="btn" href="#tickets">${esc(sold ? soldText(ev) : s.buyButtonText)} <span class="arrow">→</span></a></div>
      </div>
      <div class="hero-bottom reveal d4">${esc(ev.openInfo)}<span class="scroll-hint"></span></div>
    </section>`;
  }

  function about(ev, n) {
    const p = paras(ev.description);
    if (!p.length) return '';
    return `<section class="section" id="about"><div class="leaves" data-leaves="about"></div><div class="container">
      <div class="sec-head reveal"><b>${n}</b> ${esc(t('head.about'))}</div>
      <h2 class="statement reveal">${rich(p[0])}</h2>
      ${p.length > 1 ? `<div class="about-text">${p.slice(1).map((x, i) => `<p class="reveal d${i + 1}">${rich(x)}</p>`).join('')}</div>` : ''}
    </div></section>`;
  }

  // Рядок лайнапу: «Ім'я» або «Ім'я | адреса фото»
  function parseAct(line) {
    const m = line.match(/^(.*?)\s*\|\s*((?:\/uploads\/|https?:\/\/)\S+)$/);
    return m ? { name: m[1], photo: m[2] } : { name: line, photo: '' };
  }
  // Платівка замість фото: літера артиста на етикетці, щоразу трохи інше положення
  function vinyl(name, i) {
    const x = [54, 42, 62][i % 3], y = [52, 50, 56][i % 3];
    const rings = [40, 36, 32, 28, 24].map((r) => `<circle cx="${x}" cy="${y}" r="${r}" class="ring"/>`).join('');
    return `<svg viewBox="0 0 100 125" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><circle cx="${x}" cy="${y}" r="44" class="disc"/>${rings}
      <path class="shine" d="M${x} ${y}L${x - 34} ${y - 28}A44 44 0 0 1 ${x - 16} ${y - 41}ZM${x} ${y}L${x + 34} ${y + 28}A44 44 0 0 1 ${x + 16} ${y + 41}Z"/>
      <circle cx="${x}" cy="${y}" r="17" class="lab"/><text x="${x}" y="${y}" dy=".36em" text-anchor="middle">${esc((name.trim()[0] || '✦').toUpperCase())}</text></svg>`;
  }
  function lineup(ev, n) {
    const acts = lines(ev.lineup).map(parseAct).filter((a) => a.name || a.photo);
    const th = themeOf(ev), themed = th.djPics !== 'plain';
    const photos = themed || acts.some((a) => a.photo);
    const img = (a) => `<img src="${esc(a.photo)}" alt="${esc(a.name)}" loading="lazy" decoding="async">`;
    const pic = (a, i) => {
      if (!photos) return '';
      if (!themed) return `<span class="pic">${a.photo ? img(a) : esc(a.name.slice(0, 1))}</span>`;
      // листя на кутах чергується, щоб рядки не були однаковими
      const leaf = th.floats !== 'leaves' ? '' : `<img class="pl pl${i % 3}" src="/leaves/${['monstera', 'palm', 'philodendron'][i % 3]}-s.webp" alt="" loading="lazy" decoding="async">`;
      return `<span class="pic themed">${a.photo ? `<span class="shot">${img(a)}</span>` : `<span class="shot art">${vinyl(a.name, i)}</span>`}${leaf}</span>`;
    };
    if (!acts.length) return '';
    const marquee = acts.filter((a) => a.name).map((a) => `<span>${esc(a.name)}</span><i>✦</i>`).join('');
    return `<section class="section" id="lineup" style="padding-bottom:0"><div class="leaves" data-leaves="lineup"></div><div class="container">
      <div class="sec-head reveal"><b>${n}</b> ${esc(t('head.lineup'))}</div>
      <div class="lineup-list${photos ? ' photos' : ''}">${acts.map((a, i) => `<div class="artist reveal"><span class="n">${pad2(i + 1)}</span>${pic(a, i)}<span class="name">${esc(a.name)}</span><span class="tag">${esc(t('lineup.tag'))}</span></div>`).join('')}</div>
    </div>
    <div class="marquee" aria-hidden="true"><div>${marquee.repeat(8)}</div></div></section>`;
  }

  function tickets(ev, n) {
    const s = site.settings;
    const sold = ev.remaining <= 0;
    const pct = ev.total ? Math.round((ev.remaining / ev.total) * 100) : 0;
    return `<section class="section tickets" id="tickets"><div class="leaves" data-leaves="tickets"></div><div class="container">
      <div class="sec-head reveal"><b>${n}</b> ${esc(t('head.tickets'))}</div>
      <div class="tickets-grid">
        <div class="reveal" style="position:relative">
          <div class="t-meta">${fmtDay(ev.date)}${fmtTime(ev.date) ? ' · ' + fmtTime(ev.date) : ''}${lines(ev.rules).includes('18+') ? ', 18+' : ''}</div>
          <h2 class="t-title">${esc(ev.title)}</h2>
          <div class="t-venue">${esc(ev.venue)}</div>
          ${ev.ticketNote ? `<div class="t-note">${esc(ev.ticketNote)}</div>` : ''}
        </div>
        <div class="ticket-card reveal d1">
          <div class="tc-row"><div class="tc-price">${money(ev.price)}</div><div class="tc-type">${esc(t('tickets.type')).replace(/\n/g, '<br>')}</div></div>
          ${s.showRemaining ? `<div class="meter"><div class="meter-top"><span>${ev.remaining}/${ev.total}</span><span>${esc(t('tickets.left'))}</span></div>
            <div class="meter-bar"><i style="width:0" data-w="${pct}%"></i></div></div>` : '<div style="height:30px"></div>'}
          ${sold ? `<span class="soldout">${esc(soldText(ev))}</span>` : `
          <div class="qty-row"><span>${esc(t('tickets.qty'))}</span>
            <div class="qty"><button type="button" data-q="-1" aria-label="Менше">−</button><output id="qty">1</output><button type="button" data-q="1" aria-label="Більше">+</button></div></div>
          <div class="tc-total"><span>${esc(t('tickets.total'))}</span><b id="tc-sum">${money(ev.price)}</b></div>
          <button class="btn solid" id="open-sheet">${esc(s.buyButtonText)} <span class="arrow">→</span></button>`}
        </div>
      </div>
    </div></section>`;
  }

  function dresscode(ev, n) {
    if (!ev.dresscodeTitle && !ev.dresscodeText) return '';
    const words = esc(ev.dresscodeTitle).split(' ');
    const title = words.length > 1 ? `${words.slice(0, -1).join(' ')}<span>${words[words.length - 1]}</span>` : words.join('');
    return `<section class="section" id="dresscode"><div class="leaves" data-leaves="dresscode"></div><div class="container">
      <div class="sec-head reveal"><b>${n}</b> ${esc(t('head.dresscode'))}</div>
      <div class="dress"><h2 class="reveal">${title}</h2><p class="reveal d1">${rich(ev.dresscodeText)}</p></div>
    </div></section>`;
  }

  function rules(ev, n) {
    const r = lines(ev.rules);
    if (!r.length) return '';
    return `<section class="section" id="rules" style="padding-top:0"><div class="leaves" data-leaves="rules"></div><div class="container">
      <div class="sec-head reveal"><b>${n}</b> ${esc(t('head.rules'))}</div>
      <div class="rules">${r.map((x, i) => `<div class="rule reveal"><b>${esc(x)}</b><span>${pad2(i + 1)}</span></div>`).join('')}</div>
    </div></section>`;
  }

  function others(list, n) {
    if (!list.length) return '';
    return `<section class="section" id="events" style="padding-top:0"><div class="container">
      <div class="sec-head reveal"><b>${n}</b> ${esc(t('head.events'))}</div>
      <div class="events-grid">${list.map((e, i) => {
        const c = colorsOf(e);
        return `<a class="ev-card reveal d${(i % 3) + 1}" href="/event/${esc(e.id)}">
          <div class="ev-img" style="${bgImg(e.image)}${e.image ? '' : `;background:radial-gradient(circle at 50% 30%, ${c.accent}55, ${c.bg} 70%)`}">${e.image ? '' : `<div class="mini" style="color:${c.ink}">${esc(e.title)}</div>`}</div>
          <div class="ev-body"><span class="d">${fmtDay(e.date)}</span><h3>${esc(e.title)}</h3><span class="v">${esc(e.venue)}</span>
            <div class="ev-foot"><span>${money(e.price)}</span><span>${e.remaining > 0 ? esc(t('events.more')) : esc(soldText(e))}</span></div></div></a>`;
      }).join('')}</div>
    </div></section>`;
  }

  function footer() {
    const s = site.settings;
    return `<footer class="footer" id="contacts"><div class="leaves" data-leaves="footer"></div><div class="container">
      <div class="footer-big">${esc(s.siteName)}</div>
      <div class="footer-grid">
        ${s.showAbout ? `<div><h4>${esc(s.aboutTitle)}</h4><p>${esc(s.aboutText)}</p></div>` : '<div></div>'}
        ${s.showContacts ? `<div><h4>${esc(s.contactsTitle)}</h4><p>${esc(s.contactsText)}</p></div>` : '<div></div>'}
        <div><h4>${esc(t('footer.social'))}</h4>
          ${safeUrl(s.instagram) ? `<a href="${esc(safeUrl(s.instagram))}" target="_blank" rel="noopener">${esc(t('link.instagram'))}</a>` : ''}
          ${safeUrl(s.telegram) ? `<a href="${esc(safeUrl(s.telegram))}" target="_blank" rel="noopener">${esc(t('link.telegram'))}</a>` : ''}
          ${!safeUrl(s.instagram) && !safeUrl(s.telegram) ? `<p style="opacity:.6">${esc(t('footer.soon'))}</p>` : ''}
        </div>
      </div>
      <div class="footer-bottom"><span>${esc(s.footerText)}</span>
        <span class="footer-legal"><a href="/oferta">${esc(t('footer.offer'))}</a><a href="/privacy">${esc(t('footer.privacy'))}</a><a href="/mytickets">${esc(t('footer.find'))}</a></span>
        <a href="#top" style="display:inline">${esc(t('footer.top'))}</a></div>
    </div></footer>`;
  }

  // Довгі назви зменшуємо, щоб слово не вилазило за край екрана
  const FIT = '.hero h1, .statement, .artist .name, .t-title, .dress h2, .rule b, .footer-big, .ev-img .mini, .ev-body h3, .tc-price';
  function fitText() {
    const els = $$(FIT);
    els.forEach((el) => (el.style.fontSize = ''));
    els.map((el) => [el, el.clientWidth / el.scrollWidth, parseFloat(getComputedStyle(el).fontSize)])
      .forEach(([el, k, size]) => { if (k < 1) el.style.fontSize = Math.max(16, Math.floor(size * k * 0.99)) + 'px'; });
  }
  let fitTimer, lastW = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth === lastW) return; // на телефоні висота міняється від панелі браузера
    lastW = innerWidth;
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitText, 100);
  });
  if (document.fonts) document.fonts.addEventListener('loadingdone', fitText);

  // ---------- сторінки ----------
  function renderLanding(ev, rest) {
    current = ev;
    qty = 1;
    let i = 0;
    const num = () => pad2(++i);
    const parts = [
      ['about', t('nav.about'), about], ['lineup', t('nav.lineup'), lineup], ['tickets', t('nav.tickets'), tickets],
      ['dresscode', t('nav.dresscode'), dresscode], ['rules', t('nav.rules'), rules]
    ];
    let html = hero(ev);
    const links = [];
    for (const [id, label, fn] of parts) {
      const out = fn(ev, pad2(i + 1));
      if (out) { num(); html += out; links.push(['#' + id, label]); }
    }
    const o = others(rest, pad2(i + 1));
    if (o) { html += o; links.push(['#events', t('nav.events')]); }
    html += footer();
    links.push(['#contacts', t('nav.contacts')]);
    app.innerHTML = html;
    renderChrome(links);
    document.title = `${ev.title} — ${site.settings.siteName}`;
    window.applyTheme(themeOf(ev), { sceneTarget: '#scene' });
    bindTickets(ev);
    afterRender();
  }

  function renderEmpty() {
    const s = site.settings, upcoming = site.events.filter((e) => !e.past), has = upcoming.length > 0;
    current = null;
    app.innerHTML = `<section class="hero" id="top"><div class="hero-photo" style="${bgImg(s.heroImage)}"></div><div class="scene" id="scene"></div>
      <div class="hero-content"><div class="eyebrow reveal">${esc(s.tagline)}</div><h1 class="reveal d1">${esc(s.siteName)}</h1>
      <div class="date reveal d2">${esc(s.heroTitle)}</div><div class="venue reveal d2">${esc(s.heroText)}</div></div></section>${has ? '<div style="height:clamp(60px,10vw,120px)"></div>' : ''}${others(upcoming, '01')}${footer()}`;
    renderChrome([...(has ? [['#events', t('nav.events')]] : []), ['#contacts', t('nav.contacts')]]);
    document.title = s.siteName;
    window.applyTheme(site.theme, { sceneTarget: '#scene' });
    afterRender();
  }

  // поява блоків при прокрутці
  let io;
  function afterRender() {
    onScroll();
    fitText();
    if (io) io.disconnect();
    io = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      $$('[data-w]', e.target).forEach((b) => (b.style.width = b.dataset.w));
      io.unobserve(e.target);
    }), { threshold: 0.12 });
    $$('.reveal').forEach((el) => io.observe(el));
    requestAnimationFrame(() => $$('.hero .reveal').forEach((el) => el.classList.add('in')));
    if (location.hash && location.hash.length > 1) { const t = document.getElementById(location.hash.slice(1)); if (t) setTimeout(() => t.scrollIntoView(), 50); }
  }

  // ---------- кількість і оформлення ----------
  function maxQty(ev) { return Math.max(1, Math.min(site.settings.maxPerOrder || 10, ev.remaining)); }

  function bindTickets(ev) {
    if (ev.remaining <= 0) return;
    const upd = () => { $('#qty').textContent = qty; $('#tc-sum').textContent = money(qty * ev.price); };
    $$('[data-q]').forEach((b) => (b.onclick = () => { qty = Math.min(maxQty(ev), Math.max(1, qty + Number(b.dataset.q))); upd(); }));
    $('#open-sheet').onclick = () => {
      $('#sheet-sub').textContent = `${ev.title} · ${fmtDay(ev.date)}`;
      $('#sheet-qty').textContent = `${qty} × ${money(ev.price)}`;
      $('#sheet-sum').textContent = money(qty * ev.price);
      $('#buy-err').textContent = '';
      setSheet(true);
    };
  }

  const sheet = $('#sheet');
  function setSheet(open) {
    sheet.classList.toggle('open', open);
    sheet.setAttribute('aria-hidden', String(!open));
    document.body.style.overflow = open ? 'hidden' : '';
    // на телефоні не відкриваємо клавіатуру самі: вона закриває суму й поля
    if (open && matchMedia('(pointer: fine)').matches) setTimeout(() => $('#f-name').focus(), 350);
  }
  $$('[data-close]', sheet).forEach((el) => (el.onclick = () => setSheet(false)));

  $('#buy-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isPreview || !current) return;
    const btn = $('#buy-submit');
    btn.disabled = true;
    $('#buy-err').textContent = '';
    if (!$('#f-agree').checked) {
      $('#buy-err').textContent = t('err.agree');
      btn.disabled = false;
      $('#f-agree').focus();
      return;
    }
    try {
      const r = await fetch('/api/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: current.id, qty, name: $('#f-name').value, email: $('#f-email').value, phone: $('#f-phone').value, agree: $('#f-agree').checked })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t('err.other'));
      location.href = d.payUrl;
    } catch (err) {
      $('#buy-err').textContent = err.message;
      btn.disabled = false;
    }
  });

  // ---------- маршрутизація ----------
  // «Я погоджуюсь з договором оферти та політикою конфіденційності»: посилання відкриваються в новій вкладці
  function agreeText() {
    const link = (href, key) => `<a href="${href}" target="_blank" rel="noopener">${esc(t(key))}</a>`;
    $('#agree-text').innerHTML = esc(t('order.agree'))
      .replace('{offer}', link('/oferta', 'order.offerLink'))
      .replace('{privacy}', link('/privacy', 'order.privacyLink'));
  }

  function route() {
    t = window.TEXTS.make(site.settings.texts);
    agreeText();
    const evs = site.events.filter((e) => !e.past);
    const m = location.pathname.match(/^\/event\/([a-f0-9]+)$/);
    if (m) {
      const ev = site.events.find((e) => e.id === m[1]);
      if (ev) return renderLanding(ev, evs.filter((e) => e !== ev));
    }
    if (!evs.length || site.settings.showStub) return renderEmpty();
    const featured = evs.find((e) => e.remaining > 0) || evs[0];
    renderLanding(featured, evs.filter((e) => e !== featured));
  }

  // Режим попереднього перегляду з адмінки
  const isPreview = new URLSearchParams(location.search).has('preview');
  if (isPreview) {
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || e.data.type !== 'preview') return;
      if (!site) return; // сайт ще вантажиться; адмінка повторить після preview-ready
      site = Object.assign({}, site, e.data.site);
      t = window.TEXTS.make(site.settings.texts);
      if (e.data.event) {
        const ev = Object.assign({ id: 'preview', remaining: Math.max(0, e.data.event.total - (e.data.event.sold || 0)) }, e.data.event);
        renderLanding(ev, site.events.filter((x) => x.id !== ev.id));
      } else route();
    });
  }

  fetch('/api/site').then((r) => r.json()).then((d) => {
    site = d;
    route();
    if (isPreview && window.parent !== window) window.parent.postMessage({ type: 'preview-ready' }, location.origin);
  });
})();
