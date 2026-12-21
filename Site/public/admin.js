/* Адмін-панель /adminorganize */
(function () {
  const { PRESETS, FONTS, DECORS, FLOATS, COLOR_LABELS } = window.THEMES;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const main = $('#main');
  const preview = $('#preview');


  let S = null; // стан з сервера
  let tab = 'events';
  let ordersTimer = null;

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.add('hidden'), 2500);
  }

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && !url.endsWith('/login')) { showLogin(); throw new Error('Потрібен вхід'); }
    if (!r.ok) throw new Error(d.error || 'Помилка');
    return d;
  }

  // ---------- живий перегляд ----------
  let lastPreview = null;
  function sendPreview(msg) {
    lastPreview = msg;
    preview.contentWindow && preview.contentWindow.postMessage(msg, location.origin);
  }
  window.addEventListener('message', (e) => {
    if (e.origin === location.origin && e.data && e.data.type === 'preview-ready' && lastPreview) sendPreview(lastPreview);
  });
  function previewSite(settings = S.settings, theme = S.theme) {
    $('#preview-note').textContent = 'головна';
    sendPreview({ type: 'preview', site: { settings, theme } });
  }
  function previewEvent(ev) {
    $('#preview-note').textContent = 'сторінка вечірки';
    sendPreview({ type: 'preview', site: { settings: S.settings, theme: S.theme }, event: ev });
  }

  // ---------- вхід ----------
  function showLogin() {
    $('#panel').classList.add('hidden');
    $('#login').classList.remove('hidden');
    $('#password').focus();
  }
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#login-err').textContent = '';
    try {
      await api('POST', '/api/admin/login', { password: $('#password').value });
      $('#password').value = '';
      await boot();
    } catch (err) { $('#login-err').textContent = err.message; }
  });
  $('#logout').addEventListener('click', async () => { await api('POST', '/api/admin/logout'); showLogin(); });

  async function boot() {
    try { S = await api('GET', '/api/admin/state'); } catch { showLogin(); return; }
    $('#login').classList.add('hidden');
    $('#panel').classList.remove('hidden');
    render();
  }

  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    const bar = $('#tabs');
    bar.scrollTo({ left: b.offsetLeft - bar.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' });
    render();
  });

  function render() {
    clearInterval(ordersTimer);
    scrollTo(0, 0);
    $('.admin-layout').classList.toggle('no-preview', tab === 'orders' || tab === 'db' || tab === 'legal' || tab === 'pay');
    if (tab === 'events') renderEvents();
    if (tab === 'orders') { renderOrders(); ordersTimer = setInterval(refreshOrders, 10000); }
    if (tab === 'theme') renderTheme();
    if (tab === 'texts') renderTexts();
    if (tab === 'settings') renderSettings();
    if (tab === 'db') renderDatabase();
    if (tab === 'legal') renderLegal();
    if (tab === 'pay') renderIntegrations();
  }

  // ---------- завантаження картинок ----------
  function imageField(label, value, key) {
    return `<div class="field"><label>${label}</label><div class="img-field">
      <span class="img-thumb" data-thumb="${key}" style="${value ? `background-image:url('${esc(value)}')` : ''}"></span>
      <input type="text" data-k="${key}" value="${esc(value)}" placeholder="/uploads/... або https://...">
      <label class="btn ghost sm" style="cursor:pointer">Файл<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-upload="${key}" hidden></label>
    </div></div>`;
  }
  const readFile = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('Не вдалося прочитати файл')); r.readAsDataURL(f); });
  // Фото з телефона важить 5–15 МБ, а сайту стільки не треба: зменшуємо перед відправленням
  async function shrink(f, MAX = 2000) {
    const src = URL.createObjectURL(f);
    try {
      const img = new Image();
      await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('Цей формат фото не підтримується. Спробуйте JPG або PNG')); img.src = src; });
      const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
      if (f.type !== 'image/gif' && (k < 1 || f.size > 400 * 1024)) { // у GIF зникла б анімація
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        let out = c.toDataURL('image/webp', 0.82);
        if (!out.startsWith('data:image/webp')) out = c.toDataURL(f.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.85); // старі Safari не вміють WebP
        if (out.length * 0.75 < f.size) return out;
      }
    } finally { URL.revokeObjectURL(src); }
    if (f.size > 5.5 * 1024 * 1024) throw new Error('Файл завеликий (макс. 5,5 МБ)');
    return readFile(f);
  }
  function bindUploads(root, onSet) {
    $$('input[data-upload]', root).forEach((inp) => inp.addEventListener('change', () => {
      const f = inp.files[0];
      if (!f) return;
      toast('Завантажую…');
      (async () => {
        try {
          const { url } = await api('POST', '/api/admin/upload', { dataUrl: await shrink(f) });
          const k = inp.dataset.upload;
          $(`input[data-k="${k}"]`, root).value = url;
          $(`[data-thumb="${k}"]`, root).style.backgroundImage = `url('${url}')`;
          onSet(k, url);
          toast('Картинку завантажено. Не забудьте натиснути «Зберегти»');
        } catch (err) { toast(err.message); }
        inp.value = '';
      })();
    }));
  }

  // ---------- редактор теми ----------
  function themeEditor(root, draft, onChange) {
    const opts = (obj, val) => Object.entries(obj).map(([k, v]) => `<option value="${k}" ${k === val ? 'selected' : ''}>${esc(v)}</option>`).join('');
    const fontOpts = (val) => FONTS.map((f) => `<option ${f === val ? 'selected' : ''}>${esc(f)}</option>`).join('');
    const presetOpts = Object.entries(PRESETS).map(([k, p]) => `<option value="b:${k}">${esc(p.name)}</option>`).join('') +
      S.customPresets.map((p) => `<option value="c:${p.id}">★ ${esc(p.theme.name)}</option>`).join('');
    draft.colors = Object.assign({}, PRESETS.jungle.colors, draft.colors);
    const colorInput = (k) => k === 'line'
      ? `<label class="swatch-label">${COLOR_LABELS[k]}<input type="text" data-c="${k}" value="${esc(draft.colors[k])}" placeholder="#ffffff33"></label>`
      : `<label class="swatch-label">${COLOR_LABELS[k]}<input type="color" data-c="${k}" value="${esc(String(draft.colors[k]).slice(0, 7))}"></label>`;

    root.innerHTML = `
      <div class="row" style="margin-bottom:18px">
        <div class="field" style="flex:1"><label>Готова тема вечірки</label>
          <select data-preset><option value="">— обрати і застосувати —</option>${presetOpts}</select></div>
        <button type="button" class="btn ghost sm" data-del-preset style="align-self:flex-end">Видалити ★</button>
      </div>
      <div class="field" style="margin-bottom:14px"><label>Назва теми</label><input data-t="name" value="${esc(draft.name)}"></div>
      <div class="label" style="margin:10px 0">Кольори</div>
      <div class="grid4">${Object.keys(COLOR_LABELS).map(colorInput).join('')}</div>
      <div class="grid2" style="margin-top:16px">
        <div class="field"><label>Шрифт заголовків</label><select data-t="fontHeading">${fontOpts(draft.fontHeading)}</select></div>
        <div class="field"><label>Шрифт тексту</label><select data-t="fontBody">${fontOpts(draft.fontBody)}</select></div>
        <div class="field"><label>Листя</label><select data-t="floats">${opts(FLOATS, draft.floats)}</select>
          <small>З’являється в секціях під першим екраном і на сторінці оплати.</small></div>
        <div class="field"><label>Фото діджеїв</label><select data-t="djPics">${opts(window.THEMES.DJ_PICS, draft.djPics || 'themed')}</select>
          <small>У стилі сайту: будь-яке фото стає в кольорах теми, а без фото буде намальована платівка.</small></div>
        <div class="field"><label>Фон першого екрана</label><select data-t="decor">${opts(DECORS, draft.decor)}</select>
          <small>Якщо завантажити фото у вечірку, воно стане фоном під сценою.</small></div>
      </div>
      <div class="row" style="margin:16px 0">
        <label class="check"><input type="checkbox" data-t="fireflies" ${draft.fireflies ? 'checked' : ''}> Світлячки</label>
        <label class="check"><input type="checkbox" data-t="grain" ${draft.grain ? 'checked' : ''}> Плівкове зерно</label>
        <label class="check"><input type="checkbox" data-t="uppercaseHeadings" ${draft.uppercaseHeadings ? 'checked' : ''}> ЗАГОЛОВКИ ВЕЛИКИМИ</label>
      </div>
      <div class="field"><label>Власний CSS (для повного контролю)</label>
        <textarea class="code-area" data-t="customCss" placeholder=".hero h1 { font-size: 220px; }">${esc(draft.customCss)}</textarea>
        <small>Змінні: --bg --ink --muted --line --accent --accentInk --section --sectionInk --card --cardInk --font-h --font-b</small></div>
      <div class="row" style="margin-top:14px"><button type="button" class="btn ghost sm" data-save-preset>Зберегти як свою тему ★</button></div>`;

    const emit = () => onChange(draft);
    $('[data-preset]', root).addEventListener('change', (e) => {
      const v = e.target.value;
      if (!v) return;
      const src = v.startsWith('b:') ? PRESETS[v.slice(2)] : (S.customPresets.find((p) => p.id === v.slice(2)) || {}).theme;
      if (!src) return;
      Object.keys(draft).forEach((k) => delete draft[k]);
      Object.assign(draft, clone(src));
      themeEditor(root, draft, onChange);
      $('[data-preset]', root).value = v;
      emit();
    });
    $('[data-del-preset]', root).addEventListener('click', async () => {
      const v = $('[data-preset]', root).value;
      if (!v.startsWith('c:')) return toast('Оберіть свою тему (★) у списку');
      if (!(await askConfirm('Видалити цю збережену тему?', { ok: 'Видалити', danger: true }))) return;
      await api('DELETE', '/api/admin/presets/' + v.slice(2));
      S.customPresets = S.customPresets.filter((p) => p.id !== v.slice(2));
      themeEditor(root, draft, onChange);
      toast('Тему видалено');
    });
    $('[data-save-preset]', root).addEventListener('click', async () => {
      const p = await api('POST', '/api/admin/presets', draft);
      S.customPresets.push(p);
      themeEditor(root, draft, onChange);
      toast('Тему збережено у список ★');
    });
    $$('[data-c]', root).forEach((i) => i.addEventListener('input', () => { draft.colors[i.dataset.c] = i.value; emit(); }));
    $$('[data-t]', root).forEach((i) => i.addEventListener(i.tagName === 'TEXTAREA' || i.type === 'text' ? 'input' : 'input', () => {
      const k = i.dataset.t;
      draft[k] = i.type === 'checkbox' ? i.checked : i.value;
      emit();
    }));
    $$('select[data-t], input[type=checkbox][data-t]', root).forEach((i) => i.addEventListener('change', () => i.dispatchEvent(new Event('input'))));
  }

  // ---------- вкладка «Стиль сайту» ----------
  function renderTheme() {
    const draft = clone(S.theme);
    main.innerHTML = `<div class="frame panel"><div class="label">загальний стиль</div><h2>Стиль сайту</h2>
      <p style="color:var(--muted);margin-top:0">Діє на головну і на всі вечірки без власної теми. Зміни видно праворуч одразу, на сайті — після збереження.</p>
      <div id="te"></div>
      <div class="row" style="margin-top:22px"><button class="btn" id="save-theme">Зберегти стиль</button><button class="btn ghost" id="reset-theme">Скинути зміни</button></div></div>`;
    themeEditor($('#te'), draft, (d) => previewSite(S.settings, d));
    $('#save-theme').onclick = async () => { S.theme = await api('PUT', '/api/admin/theme', draft); toast('Стиль збережено'); };
    $('#reset-theme').onclick = () => renderTheme();
    previewSite(S.settings, draft);
  }

  // ---------- вкладка «Усі тексти» ----------
  function renderTexts() {
    const { GROUPS, DEFAULTS } = window.TEXTS;
    const d = Object.assign({}, DEFAULTS, S.settings.texts);
    const field = ([k, label, def]) => {
      const area = def.length > 60 || def.includes('\n');
      return `<div class="field text-item" data-key="${k}" ${area ? 'style="grid-column:1/-1"' : ''}><label>${esc(label)}</label>
        <div class="text-row">${area ? `<textarea data-x="${k}">${esc(d[k])}</textarea>` : `<input type="text" data-x="${k}" value="${esc(d[k])}">`}
        <button type="button" class="btn ghost sm" data-undo-text="${k}" title="Повернути стандартний текст: ${esc(def)}">↺</button></div></div>`;
    };
    main.innerHTML = `<div class="frame panel"><div class="label">кожен напис</div><h2>Усі тексти</h2>
        <p style="color:var(--muted);margin-top:0">Знайдіть напис, змініть і збережіть. Порожнє поле прибирає напис із сайту, ↺ повертає стандартний. Слова у фігурних дужках, як-от {max}, сайт замінює числом або назвою.</p>
        <p style="color:var(--muted)">Назва сайту, кнопка «Купити», «Про нас» і контакти — у вкладці «Налаштування». Тексти конкретної вечірки — у вкладці «Вечірки».</p>
        <div class="field"><label>Пошук</label><input type="text" id="text-q" placeholder="напр. Залишилося"></div></div>
      ${GROUPS.map((g) => `<div class="frame panel" data-group><h2>${esc(g.title)}</h2>${g.page ? '<p style="color:var(--muted);margin-top:0">Це окрема сторінка, у живому перегляді її не видно.</p>' : ''}
        <div class="grid2">${g.items.map(field).join('')}</div></div>`).join('')}
      <div class="row save-bar"><button class="btn" id="save-texts">Зберегти тексти</button></div>`;

    const mark = (k) => $(`[data-key="${k}"]`, main).classList.toggle('changed', d[k] !== DEFAULTS[k]);
    const upd = () => previewSite(Object.assign({}, S.settings, { texts: d }), S.theme);
    $$('[data-x]', main).forEach((i) => {
      mark(i.dataset.x);
      i.addEventListener('input', () => { d[i.dataset.x] = i.value; mark(i.dataset.x); upd(); });
    });
    $$('[data-undo-text]', main).forEach((b) => (b.onclick = () => {
      const k = b.dataset.undoText;
      d[k] = DEFAULTS[k];
      $(`[data-x="${k}"]`, main).value = d[k];
      mark(k); upd();
    }));
    $('#text-q').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      $$('[data-group]', main).forEach((g) => {
        let any = false;
        $$('.text-item', g).forEach((el) => {
          const hit = !q || (d[el.dataset.key] + ' ' + DEFAULTS[el.dataset.key] + ' ' + el.querySelector('label').textContent).toLowerCase().includes(q);
          el.classList.toggle('hidden', !hit);
          any = any || hit;
        });
        g.classList.toggle('hidden', !any);
      });
    });
    $('#save-texts').onclick = async () => {
      try { S.settings.texts = await api('PUT', '/api/admin/texts', d); toast('Тексти збережено'); } catch (err) { toast(err.message); }
    };
    upd();
  }

  // ---------- вкладка «База даних» ----------
  async function renderDatabase() {
    main.innerHTML = '<p>Завантаження…</p>';
    let i;
    try { i = await api('GET', '/api/admin/db'); } catch (err) { main.textContent = err.message; return; }
    if (tab !== 'db') return;
    const size = i.size < 1048576 ? Math.round(i.size / 1024) + ' КБ' : (i.size / 1048576).toFixed(1) + ' МБ';
    const stat = (l, v) => `<div class="stat"><span class="label">${l}</span><b>${esc(v)}</b></div>`;
    main.innerHTML = `<h2 style="margin-top:0">База даних</h2>
      <div class="stats">${stat('стан', i.ok ? 'працює' : 'пошкоджена')}${stat('вечірок', i.tables.events)}${stat('замовлень', i.tables.orders)}${stat('розмір', size)}</div>
      <div class="frame panel"><div class="label">${esc(i.engine)}</div><h2>Резервна копія</h2>
        <p style="color:var(--muted);margin-top:0">Один файл з усіма вечірками, замовленнями, текстами й темами. Завантажуйте його перед великими змінами й після продажів.</p>
        <p style="color:var(--muted)">У копії є імена, email і телефони покупців, тож зберігайте її в надійному місці. Картинки лежать окремо, в папці data/uploads.</p>
        <a class="btn" href="/api/admin/backup" download>Завантажити копію</a></div>
      <div class="frame panel"><h2>Відновити з копії</h2>
        <p style="color:var(--muted);margin:0">Зупиніть сайт, перейменуйте копію на site.db, покладіть у папку data замість поточного файлу й запустіть сайт знову.</p></div>`;
  }

  // ---------- вкладка «Налаштування» ----------
  function renderSettings() {
    const d = clone(S.settings);
    const t = (k, label, area) => `<div class="field"><label>${label}</label>${area
      ? `<textarea data-k="${k}">${esc(d[k])}</textarea>` : `<input type="text" data-k="${k}" value="${esc(d[k])}">`}</div>`;
    const c = (k, label) => `<label class="check"><input type="checkbox" data-b="${k}" ${d[k] ? 'checked' : ''}> ${label}</label>`;
    main.innerHTML = `
      <div class="frame panel"><div class="label">шапка</div><h2>Назва і лого</h2>
        <div class="grid2">${t('siteName', 'Назва сайту')}${t('tagline', 'Підзаголовок')}</div>
        ${imageField('Логотип', d.logoImage, 'logoImage')}</div>
      <div class="frame panel"><div class="label">перший екран</div><h2>Заглушка головної</h2>
        <div class="row">${c('showStub', 'Показувати заглушку на головній')}</div>
        <p style="color:var(--muted)">Увімкнено: на головній видно цей заголовок, текст і фото, а вечірки йдуть картками нижче. Вимкнено: на головній найближча вечірка, а заглушка з'являється, лише коли вечірок немає.</p>
        ${t('heroTitle', 'Заголовок')}${t('heroText', 'Текст', true)}${imageField('Фонове фото (воно ж стає фоном вечірки, якщо в неї немає свого)', d.heroImage, 'heroImage')}</div>
      <div class="frame panel" id="pay-status"><div class="label">оплата</div><h2>Банк</h2><p style="color:var(--muted);margin:0">Перевіряю…</p></div>
      <div class="frame panel"><div class="label">продаж</div><h2>Квитки</h2>
        <div class="grid2">${t('buyButtonText', 'Текст кнопки «Купити»')}${t('soldOutText', 'Текст «Розпродано»')}${t('currency', 'Валюта')}
        <div class="field"><label>Макс. квитків в одному замовленні</label><input type="number" min="1" data-n="maxPerOrder" value="${d.maxPerOrder}"></div></div>
        <div class="row" style="margin-top:14px">${c('showRemaining', 'Показувати, скільки квитків залишилось')}</div></div>
      <div class="frame panel"><div class="label">блоки</div><h2>Про нас і контакти</h2>
        <div class="row" style="margin-bottom:14px">${c('showAbout', 'Показувати «Про нас»')}${c('showContacts', 'Показувати «Контакти»')}</div>
        ${t('aboutTitle', 'Заголовок «Про нас»')}${t('aboutText', 'Текст «Про нас»', true)}
        ${t('contactsTitle', 'Заголовок контактів')}${t('contactsText', 'Контакти', true)}
        <div class="grid2">${t('instagram', 'Instagram (посилання)')}${t('telegram', 'Telegram (посилання)')}</div>
        ${t('footerText', 'Текст у підвалі')}</div>
      <div class="row"><button class="btn" id="save-settings">Зберегти</button></div>`;

    const upd = () => previewSite(d, S.theme);
    $$('[data-k]', main).forEach((i) => i.addEventListener('input', () => { d[i.dataset.k] = i.value; upd(); }));
    $$('[data-b]', main).forEach((i) => i.addEventListener('change', () => { d[i.dataset.b] = i.checked; upd(); }));
    $$('[data-n]', main).forEach((i) => i.addEventListener('input', () => { d[i.dataset.n] = Number(i.value); }));
    bindUploads(main, (k, url) => { d[k] = url; upd(); });
    payStatus();
    $('#save-settings').onclick = async () => { S.settings = await api('PUT', '/api/admin/settings', d); toast('Збережено'); };
    upd();
  }

  // ---------- вкладка «Вечірки» ----------
  const fmtDate = (d) => (d ? new Date(d).toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'без дати');

  // ---------- документи: договір оферти і політика конфіденційності ----------
  let legalProvider = null;
  function renderLegal() {
    const LG = window.LEGAL;
    const d = LG.data(S.settings.legal);
    const ctx = () => ({ siteName: S.settings.siteName, url: location.origin, provider: legalProvider || 'demo' });
    const field = (k) => {
      const f = LG.FIELDS[k];
      const label = `<label for="lg-${k}">${esc(f.label)}${f.req ? ' *' : ''}</label>`;
      if (f.type.startsWith('select:')) {
        const opts = f.type.slice(7).split('|').map((o) => o.split('='));
        return `<div class="field">${label}<select id="lg-${k}" data-l="${k}">${opts.map(([v, t]) => `<option value="${v}" ${d[k] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>`;
      }
      if (f.type === 'area') return `<div class="field">${label}<textarea id="lg-${k}" data-l="${k}" placeholder="${esc(f.hint)}">${esc(d[k])}</textarea></div>`;
      return `<div class="field" data-f="${k}">${label}<input id="lg-${k}" data-l="${k}" type="${f.type === 'number' ? 'number' : 'text'}" ${f.type === 'number' ? 'min="0"' : ''} value="${esc(d[k])}" placeholder="${esc(f.hint)}"></div>`;
    };
    const doc = (kind) => `<div class="frame panel" id="doc-${kind}"><div class="label">документ</div>
        <div class="row" style="justify-content:space-between"><h2 style="margin:0">${LG.DOCS[kind].title}</h2>
          <a class="btn ghost sm" href="${LG.DOCS[kind].path}" target="_blank" rel="noopener">Відкрити на сайті ↗</a></div>
        <div class="row" style="margin:16px 0 10px">
          <label class="check"><input type="radio" name="m-${kind}" value="auto" ${d[kind + 'Mode'] !== 'custom' ? 'checked' : ''}> Скласти з даних вище (рекомендовано)</label>
          <label class="check"><input type="radio" name="m-${kind}" value="custom" ${d[kind + 'Mode'] === 'custom' ? 'checked' : ''}> Свій текст</label></div>
        <div class="custom-box" hidden>
          <p style="color:var(--muted);margin:0 0 8px">Формат: <code># Назва</code>, <code>## Розділ</code>, <code>- пункт списку</code>, порожній рядок між абзацами. Дані з полів вище тут уже не підставляються: змінюйте їх прямо в тексті.</p>
          <textarea class="doc-text" spellcheck="true">${esc(d[kind + 'Custom'])}</textarea>
          <div class="row" style="margin-top:10px"><button type="button" class="btn ghost sm" data-reset="${kind}">Почати з автоматичного тексту</button></div></div>
        <details class="doc-preview"><summary>Показати, як виглядає документ</summary><div class="legal-preview"></div></details></div>`;

    main.innerHTML = `
      <div class="frame panel"><div class="label">юридичне</div><h2>Документи</h2>
        <p>Заповніть дані продавця й умови — вони одразу підставляються в <b>договір оферти</b> та <b>політику конфіденційності</b>.
        Документи відкриваються за адресами <a href="/oferta" target="_blank" rel="noopener">/oferta</a> і <a href="/privacy" target="_blank" rel="noopener">/privacy</a>.
        Посилання на них є в підвалі сайту, а перед оплатою покупець ставить позначку, що погоджується з ними. Без цих документів банк не підключить еквайринг.</p>
        <p style="color:var(--muted)">Це типовий шаблон для продажу квитків на вечірки. Перед стартом продажів бажано показати його юристу.</p>
        <div id="legal-missing"></div></div>
      ${LG.GROUPS.map((g) => `<div class="frame panel"><div class="label">дані</div><h2>${esc(g.title)}</h2>
        <p style="color:var(--muted);margin-top:0">${esc(g.note)}</p>
        <div class="grid2">${g.items.filter(([, , , type]) => type !== 'area').map(([k]) => field(k)).join('')}</div>
        ${g.items.filter(([, , , type]) => type === 'area').map(([k]) => field(k)).join('')}</div>`).join('')}
      <div class="frame panel"><div class="label">редакція</div><h2>Дата редакції</h2>
        <div class="grid2"><div class="field"><label for="lg-edition">Діє з</label><input type="date" id="lg-edition" data-l="edition" value="${esc(d.edition)}"></div></div>
        <p style="color:var(--muted);margin-bottom:0">Коли ви змінюєте умови й зберігаєте, дата ставиться сама (сьогоднішня). У кожному замовленні записується, з якою редакцією погодився покупець.</p></div>
      ${doc('offer')}${doc('privacy')}
      <div class="row save-bar"><button class="btn" id="save-legal">Зберегти документи</button></div>`;

    const sync = () => {
      const miss = LG.missing(d);
      $('#legal-missing').innerHTML = miss.length
        ? `<div class="warn">Ще не заповнено: ${miss.map(esc).join(', ')}. На сайті ці місця підсвічені жовтим.</div>`
        : '<p style="color:var(--accent);margin:0">✓ Усі обов\'язкові дані заповнено.</p>';
      $$('[data-f="signer"]', main).forEach((el) => (el.style.display = d.sellerType === 'tov' ? '' : 'none'));
      for (const f of ['refundHours', 'refundFee']) $$(`[data-f="${f}"]`, main).forEach((el) => (el.style.display = d.refundMode === 'none' ? 'none' : ''));
      for (const kind of ['offer', 'privacy']) {
        const box = $('#doc-' + kind);
        $('.custom-box', box).hidden = d[kind + 'Mode'] !== 'custom';
        const det = $('.doc-preview', box);
        if (det.open) $('.legal-preview', det).innerHTML = LG.html(LG.text(kind, d, ctx()));
      }
    };
    let tm;
    const later = () => { clearTimeout(tm); tm = setTimeout(sync, 250); };
    $$('[data-l]', main).forEach((i) => i.addEventListener('input', () => {
      const k = i.dataset.l;
      d[k] = typeof LG.DEFAULTS[k] === 'number' ? (i.value === '' ? '' : Number(i.value)) : i.value;
      k === 'sellerType' || k === 'refundMode' ? sync() : later();
    }));
    for (const kind of ['offer', 'privacy']) {
      const box = $('#doc-' + kind);
      $$(`input[name="m-${kind}"]`, box).forEach((r) => (r.onchange = () => {
        d[kind + 'Mode'] = r.value;
        // перший раз — підставляємо поточний автоматичний текст, щоб було що правити
        if (r.value === 'custom' && !String(d[kind + 'Custom']).trim()) {
          d[kind + 'Custom'] = LG.auto(kind, d, ctx());
          $('.doc-text', box).value = d[kind + 'Custom'];
        }
        sync();
      }));
      $('.doc-text', box).addEventListener('input', (e) => { d[kind + 'Custom'] = e.target.value; later(); });
      $('[data-reset]', box).onclick = async () => {
        if (String(d[kind + 'Custom']).trim() && !(await askConfirm('Замінити ваш текст автоматичним? Ваші правки в цьому документі зникнуть.', { ok: 'Замінити', cancel: 'Залишити' }))) return;
        d[kind + 'Custom'] = LG.auto(kind, d, ctx());
        $('.doc-text', box).value = d[kind + 'Custom'];
        sync();
      };
      $('.doc-preview', box).addEventListener('toggle', sync);
    }
    $('#save-legal').onclick = async (e) => {
      e.target.disabled = true;
      try {
        const saved = await api('PUT', '/api/admin/legal', d);
        S.settings.legal = saved;
        Object.assign(d, saved);
        $('#lg-edition').value = saved.edition;
        sync();
        toast('Документи збережено');
      } catch (err) { toast(err.message); }
      e.target.disabled = false;
    };
    sync();
    if (!legalProvider) api('GET', '/api/admin/payments').then((p) => { legalProvider = p.provider; if (tab === 'legal') sync(); }).catch(() => {});
  }

  // ---------- оплата і пошта ----------
  async function renderIntegrations() {
    main.innerHTML = '<div class="frame panel"><p style="margin:0;color:var(--muted)">Завантаження…</p></div>';
    let I;
    try { I = await api('GET', '/api/admin/integrations'); } catch (err) { main.innerHTML = `<div class="frame panel"><div class="warn">${esc(err.message)}</div></div>`; return; }
    if (tab !== 'pay') return;
    const pay = I.pay, mail = I.mail;
    const secret = (g, k, label, hint) => {
      const s = I[g][k];
      return `<div class="field"><label for="i-${g}-${k}">${label}</label>
        <div class="row" style="flex-wrap:nowrap"><input type="password" id="i-${g}-${k}" data-s="${g}.${k}" autocomplete="new-password" spellcheck="false"
          placeholder="${s.set ? `збережено (закінчується на …${esc(s.tail)}). Порожнє поле — не змінювати` : esc(hint || '')}" style="flex:1">
        ${s.set ? `<button type="button" class="btn ghost sm" data-clear="${g}.${k}">Прибрати</button>` : ''}</div></div>`;
    };
    const text = (g, k, label, hint, type = 'text') => `<div class="field"><label for="i-${g}-${k}">${label}</label><input type="${type}" id="i-${g}-${k}" data-v="${g}.${k}" value="${esc(I[g][k])}" placeholder="${esc(hint || '')}" spellcheck="false"></div>`;
    const envNote = (cond, what) => (cond ? `<p class="hint" style="margin-bottom:4px">Зараз також задано в .env (${what}). Те, що ви впишете тут, важливіше.</p>` : '');
    const ACTIVE = { demo: 'демо-оплата (без грошей)', monobank: 'monobank', wayforpay: 'WayForPay' };

    main.innerHTML = `
      <div class="frame panel"><div class="label">оплата</div><h2>Банк</h2>
        <p>Зараз працює: <b>${esc(ACTIVE[I.active] || I.active)}</b>.</p>
        ${I.active === 'demo' ? '<div class="warn">Поки банк не підключено, будь-хто отримає квиток без оплати. Не давайте посилання покупцям.</div>' : ''}
        <div class="field"><label for="i-pay-provider">Як приймати оплату</label><select id="i-pay-provider" data-v="pay.provider">
          <option value="">Як у файлі .env${I.env.PAYMENT_PROVIDER || I.env.MONO_TOKEN || I.env.WFP_MERCHANT_ACCOUNT ? '' : ' (там нічого — демо)'}</option>
          <option value="monobank">monobank</option><option value="wayforpay">WayForPay</option><option value="demo">Демо-оплата (без грошей, для перевірки)</option></select></div>
        <div data-for="monobank">
          <h3 class="sub">monobank</h3>
          ${secret('pay', 'monoToken', 'Токен (X-Token)', 'вставте токен з кабінету monobank')}
          ${envNote(I.env.MONO_TOKEN, 'MONO_TOKEN')}
          <p class="hint">Тестовий токен: api.monobank.ua → «Токен для тестування» (гроші не списуються). Робочий: застосунок monobank → ФОП → Інтернет-еквайринг.</p>
        </div>
        <div data-for="wayforpay">
          <h3 class="sub">WayForPay</h3>
          <div class="grid2">${text('pay', 'wfpAccount', 'Merchant login', 'наприклад my_shop_com')}${text('pay', 'wfpDomain', 'Домен магазину (необов\'язково)', 'my-shop.com')}</div>
          ${secret('pay', 'wfpSecret', 'Merchant secret key', 'секретний ключ з кабінету WayForPay')}
          ${envNote(I.env.WFP_MERCHANT_ACCOUNT || I.env.WFP_SECRET_KEY, 'WFP_…')}
          <p class="hint">Кабінет WayForPay → Налаштування магазину. <a href="#" id="wfp-test">Заповнити публічним тестовим магазином</a> (гроші не списуються).</p>
        </div>
        ${text('pay', 'publicUrl', 'Адреса сайту в інтернеті', I.env.PUBLIC_URL || 'https://my-party.com', 'url')}
        <p class="hint" style="margin-top:0">Куди банк повертає покупця й надсилає повідомлення про оплату, і які посилання стоять у листах. На Render визначається сама${I.env.PUBLIC_URL ? ` (зараз ${esc(I.env.PUBLIC_URL)})` : ''}. Зараз сайт відкрито як ${esc(I.base)}.</p>
        <div class="row"><button type="button" class="btn ghost" id="pay-check2">Перевірити з’єднання з банком</button><small style="color:var(--muted)">перевіряє збережені дані</small></div>
      </div>

      <div class="frame panel"><div class="label">пошта</div><h2>Квиток на email</h2>
        <p>Після оплати покупець отримує лист з QR-кодом, кодом квитка й посиланням на нього. Тексти листа змінюються у вкладці «Усі тексти» (розділ з листом).</p>
        <div class="field"><label for="i-mail-provider">Чим надсилати</label><select id="i-mail-provider" data-v="mail.provider">
          <option value="off">Не надсилати</option><option value="smtp">SMTP (Gmail, ukr.net, Zoho, своя пошта)</option>
          <option value="brevo">Brevo (API, 300 листів на день безкоштовно)</option><option value="resend">Resend (API)</option></select></div>
        <div data-mail="on">
          <div class="grid2">${text('mail', 'fromEmail', 'Адреса відправника', 'tickets@my-party.com', 'email')}${text('mail', 'fromName', 'Ім\'я відправника', 'Jungle Club')}</div>
          ${text('mail', 'replyTo', 'Куди приходять відповіді покупців (необов\'язково)', 'hello@my-party.com', 'email')}
          <label class="check" style="margin:10px 0 4px"><input type="checkbox" data-b="mail.sendOnPaid" ${mail.sendOnPaid ? 'checked' : ''}> Надсилати квиток одразу після оплати</label>
        </div>
        <div data-mail="smtp">
          <h3 class="sub">SMTP</h3>
          <div class="grid2">${text('mail', 'smtpHost', 'Сервер', 'smtp.gmail.com')}
            <div class="field"><label for="i-mail-smtpSecure">Шифрування</label><select id="i-mail-smtpSecure" data-v="mail.smtpSecure">
              <option value="ssl">SSL (зазвичай порт 465)</option><option value="starttls">STARTTLS (зазвичай порт 587)</option></select></div>
            ${text('mail', 'smtpPort', 'Порт', '465', 'number')}${text('mail', 'smtpUser', 'Логін', 'зазвичай ваша адреса')}</div>
          ${secret('mail', 'smtpPass', 'Пароль', 'для Gmail — «пароль застосунку», не звичайний')}
          <p class="hint">Gmail: smtp.gmail.com, SSL, 465, логін — ваша адреса, пароль — «пароль застосунку» (Обліковий запис Google → Безпека → Двоетапна перевірка → Паролі застосунків). Адреса відправника має збігатися з логіном. ukr.net: smtp.ukr.net, SSL, 465 (у налаштуваннях скриньки треба дозволити SMTP).</p>
        </div>
        <div data-mail="api">
          ${secret('mail', 'apiKey', 'API-ключ', 'ключ з кабінету сервісу')}
          <p class="hint">Brevo: brevo.com → SMTP &amp; API → API Keys; адресу відправника підтвердьте в Senders. Resend: resend.com → API Keys; домен відправника підтвердьте в Domains.</p>
        </div>
        <div data-mail="on" class="row" style="margin-top:12px">
          <input type="email" id="test-to" placeholder="ваш email для тесту" style="max-width:280px">
          <button type="button" class="btn ghost" id="mail-test">Надіслати тестовий лист</button><small style="color:var(--muted)">надсилає зі збережених даних</small></div>
      </div>
      <p style="color:var(--muted)">Ключі зберігаються в базі сайту й ніде не показуються: ні на сайті, ні тут. Щоб замінити ключ, просто впишіть новий.</p>
      <div class="row save-bar"><button class="btn" id="save-int">Зберегти</button></div>`;

    const dirty = { pay: {}, mail: {} };
    $('#i-pay-provider').value = pay.provider;
    $('#i-mail-provider').value = mail.provider;
    $('#i-mail-smtpSecure').value = mail.smtpSecure;
    const sync = () => {
      const p = $('#i-pay-provider').value, envP = I.env.PAYMENT_PROVIDER;
      const effective = p || envP || '';
      $$('[data-for]', main).forEach((el) => (el.hidden = !(effective === el.dataset.for || (!effective && !p))));
      const mp = $('#i-mail-provider').value;
      $$('[data-mail="on"]', main).forEach((el) => (el.hidden = mp === 'off'));
      $$('[data-mail="smtp"]', main).forEach((el) => (el.hidden = mp !== 'smtp'));
      $$('[data-mail="api"]', main).forEach((el) => (el.hidden = mp !== 'brevo' && mp !== 'resend'));
    };
    $$('[data-v]', main).forEach((el) => el.addEventListener('input', () => {
      const [g, k] = el.dataset.v.split('.');
      dirty[g][k] = el.value;
      if (k === 'smtpSecure') {
        const port = $('#i-mail-smtpPort');
        if (port.value === '465' || port.value === '587' || !port.value) { port.value = el.value === 'ssl' ? '465' : '587'; dirty.mail.smtpPort = port.value; }
      }
      sync();
    }));
    $$('[data-s]', main).forEach((el) => el.addEventListener('input', () => { const [g, k] = el.dataset.s.split('.'); dirty[g][k] = el.value; }));
    $$('[data-b]', main).forEach((el) => el.addEventListener('change', () => { const [g, k] = el.dataset.b.split('.'); dirty[g][k] = el.checked; }));
    $$('[data-clear]', main).forEach((b) => (b.onclick = async () => {
      if (!(await askConfirm('Прибрати збережений ключ? Після збереження він зникне з бази.', { ok: 'Прибрати', danger: true }))) return;
      const [g, k] = b.dataset.clear.split('.');
      dirty[g][k] = null;
      const inp = $(`[data-s="${g}.${k}"]`, main);
      inp.value = ''; inp.placeholder = 'буде прибрано після збереження';
      b.remove();
    }));
    $('#wfp-test').onclick = (e) => {
      e.preventDefault();
      $('#i-pay-wfpAccount').value = 'test_merch_n1'; dirty.pay.wfpAccount = 'test_merch_n1';
      $('#i-pay-wfpSecret').value = 'flk3409refn54t54t*FNJRET'; dirty.pay.wfpSecret = 'flk3409refn54t54t*FNJRET';
      $('#i-pay-provider').value = 'wayforpay'; dirty.pay.provider = 'wayforpay';
      sync();
      toast('Заповнено тестовим магазином. Натисніть «Зберегти»');
    };
    $('#save-int').onclick = async (e) => {
      e.target.disabled = true;
      try {
        const r = await api('PUT', '/api/admin/integrations', dirty);
        toast(r.active === 'demo' ? 'Збережено. Оплата: демо' : `Збережено. Оплата: ${ACTIVE[r.active]}`);
        renderIntegrations();
      } catch (err) { toast(err.message); e.target.disabled = false; }
    };
    $('#pay-check2').onclick = async (e) => {
      e.target.disabled = true;
      try { toast((await api('POST', '/api/admin/payments/check')).message); } catch (err) { toast(err.message); }
      e.target.disabled = false;
    };
    $('#mail-test').onclick = async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Надсилаю…';
      try { toast((await api('POST', '/api/admin/mail/test', { to: $('#test-to').value })).message); } catch (err) { toast(err.message); }
      e.target.disabled = false;
      e.target.textContent = 'Надіслати тестовий лист';
    };
    sync();
  }

  async function payStatus() {
    const box = $('#pay-status');
    let p;
    try { p = await api('GET', '/api/admin/payments'); } catch { return; }
    if (!box.isConnected) return;
    const tip = '<p style="color:var(--muted)">Банк і пошта налаштовуються у вкладці <a href="#" data-go-pay style="color:var(--accent)">«Оплата і пошта»</a>.</p>';
    box.innerHTML = `<div class="label">оплата</div><h2>Банк: ${esc(p.label)}${p.test ? ' (тестовий магазин)' : ''}</h2>
      ${p.provider === 'demo'
        ? '<div class="warn">Зараз оплата демонстраційна: квиток можна отримати без грошей. Не давайте посилання покупцям, доки не підключите банк.</div>' + tip
        : `<p>Покупці платять на сторінці ${esc(p.label)}. Демо-оплату вимкнено.</p>
          ${p.publicUrl ? '' : `<p style="color:var(--muted)">Сайт відкрито за адресою ${esc(p.base)}: банк не зможе надіслати сюди повідомлення про оплату. Це не страшно, сайт сам перевіряє оплату, коли покупець повертається з банку. На хостингу з https усе працює повністю.</p>`}
          ${p.currencyOk ? '' : '<div class="warn">Банк приймає оплату в гривнях, а валюта сайту інша. Ціни мають бути в гривнях.</div>'}
          <div class="row"><button type="button" class="btn ghost" id="pay-check">Перевірити з’єднання з банком</button></div>${tip}`}`;
    $$('[data-go-pay]', box).forEach((a) => (a.onclick = (e) => { e.preventDefault(); $('#tabs button[data-tab="pay"]').click(); }));
    if ($('#pay-check')) $('#pay-check').onclick = async (e) => {
      e.target.disabled = true;
      try { toast((await api('POST', '/api/admin/payments/check')).message); } catch (err) { toast(err.message); }
      e.target.disabled = false;
    };
  }

  function renderEvents() {
    main.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:20px">
        <h2 style="margin:0">Вечірки</h2><button class="btn" id="new-ev">+ Нова вечірка</button></div>
      ${S.events.length ? '' : '<p>Ще немає жодної вечірки.</p>'}
      ${S.events.map((e) => {
        const pct = e.total ? Math.round((e.sold / e.total) * 100) : 0;
        return `<div class="ev-item">
          <div><div class="label">${fmtDate(e.date)} · ${esc(e.venue)} ${e.published ? '' : '· <b>чернетка</b>'} ${e.theme ? '· своя тема' : ''}</div>
            <h3>${esc(e.title)}</h3>
            <div>Продано <b>${e.sold}</b> з ${e.total} · залишилось <b>${e.remaining}</b>${e.reserved ? ` (з них у резерві на оплату: ${e.reserved})` : ''} · зайшло <b>${e.checkedIn || 0}</b> · ${e.price} ${esc(S.settings.currency)}</div>
            <div class="bar"><i style="width:${pct}%"></i></div></div>
          <div class="row" style="align-items:flex-start"><button class="btn ghost sm" data-djs="${e.id}">Фото діджеїв</button><button class="btn ghost sm" data-edit="${e.id}">Редагувати</button></div>
        </div>`;
      }).join('')}`;
    $('#new-ev').onclick = () => editEvent(null);
    $$('[data-edit]').forEach((b) => (b.onclick = () => editEvent(S.events.find((e) => e.id === b.dataset.edit))));
    $$('[data-djs]').forEach((b) => (b.onclick = () => {
      editEvent(S.events.find((e) => e.id === b.dataset.djs));
      scrollTo(0, $('#djs').getBoundingClientRect().top + scrollY - $('.admin-top').offsetHeight - 14); // шапка закріплена
    }));
    previewSite();
  }

  // Лайнап зберігається текстом: рядок на артиста, «Ім'я» або «Ім'я | адреса фото»
  function lineupEditor(root, value, onChange) {
    const acts = String(value || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = l.match(/^(.*?)\s*\|\s*((?:\/uploads\/|https?:\/\/)\S+)$/);
      return m ? { name: m[1], photo: m[2] } : { name: l, photo: '' };
    });
    const emit = () => onChange(acts.filter((a) => a.name.trim() || a.photo).map((a) => a.name.trim() + (a.photo ? ' | ' + a.photo : '')).join('\n'));
    const draw = (focus) => {
      root.innerHTML = acts.map((a, i) => `<div class="act-row" data-i="${i}">
          <label class="act-pic" title="${a.photo ? 'Замінити фото' : 'Додати фото'}">${a.photo ? `<img src="${esc(a.photo)}" alt="">` : '+ фото'}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Фото артиста" hidden></label>
          <div class="act-body"><input type="text" value="${esc(a.name)}" placeholder="Ім'я артиста" aria-label="Ім'я артиста">
            <div class="row"><button type="button" class="btn ghost sm" data-a="up" aria-label="Вище" ${i ? '' : 'disabled'}>↑</button><button type="button" class="btn ghost sm" data-a="down" aria-label="Нижче" ${i < acts.length - 1 ? '' : 'disabled'}>↓</button>${a.photo ? '<button type="button" class="btn ghost sm" data-a="nopic">Без фото</button>' : ''}<button type="button" class="btn danger sm" data-a="del" aria-label="Прибрати артиста" title="Прибрати артиста">✕</button></div></div>
        </div>`).join('') + '<button type="button" class="btn ghost" data-a="add">+ Додати артиста</button>';
      if (focus != null) $(`[data-i="${focus}"] input[type=text]`, root).focus();
    };
    root.oninput = (e) => {
      if (e.target.type !== 'text') return;
      acts[e.target.closest('.act-row').dataset.i].name = e.target.value;
      emit();
    };
    // список імен можна вставити одразу, по одному в рядку
    root.onpaste = (e) => {
      const names = e.clipboardData.getData('text').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (e.target.type !== 'text' || names.length < 2) return;
      e.preventDefault();
      const i = Number(e.target.closest('.act-row').dataset.i);
      acts[i].name = names[0];
      acts.splice(i + 1, 0, ...names.slice(1).map((name) => ({ name, photo: '' })));
      draw(); emit();
    };
    root.onchange = async (e) => {
      const file = e.target.type === 'file' && e.target.files[0];
      if (!file) return;
      const act = acts[e.target.closest('.act-row').dataset.i]; // рядки можуть переставити, поки фото вантажиться
      toast('Завантажую…');
      try {
        act.photo = (await api('POST', '/api/admin/upload', { dataUrl: await shrink(file, 900) })).url;
        toast('Фото додано. Не забудьте зберегти вечірку');
        if (root.isConnected) { draw(); emit(); }
      } catch (err) { toast(err.message); e.target.value = ''; }
    };
    root.onclick = (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a, row = b.closest('.act-row'), i = row ? Number(row.dataset.i) : -1;
      if (a === 'add') { acts.push({ name: '', photo: '' }); return draw(acts.length - 1); }
      if (a === 'del') acts.splice(i, 1);
      if (a === 'nopic') acts[i].photo = '';
      if (a === 'up' || a === 'down') { const j = i + (a === 'up' ? -1 : 1); [acts[i], acts[j]] = [acts[j], acts[i]]; }
      draw(); emit();
    };
    draw();
  }

  function editEvent(ev) {
    scrollTo(0, 0);
    const isNew = !ev;
    const d = ev ? clone(ev) : { title: '', subtitle: '', date: '', venue: '', description: '', price: 0, total: 100, sold: 0, image: '', published: true, theme: null, openInfo: '', lineup: '', dresscodeTitle: '', dresscodeText: '', rules: '', ticketNote: '' };
    let themeDraft = d.theme ? d.theme : clone(S.theme);
    const f = (k, label, type = 'text') => `<div class="field"><label>${label}</label><input type="${type}" data-k="${k}" value="${esc(d[k])}"></div>`;

    main.innerHTML = `<a href="#" class="back" id="back">← до списку</a>
      <div class="frame panel"><div class="label">${isNew ? 'нова' : 'редагування'}</div><h2>${isNew ? 'Нова вечірка' : esc(d.title)}</h2>
        <div class="grid2">${f('title', 'Назва')}${f('subtitle', 'Підзаголовок / жанр')}${f('date', 'Дата і час', 'datetime-local')}${f('venue', 'Місце')}</div>
        <div class="field" style="margin-top:14px"><label>Про вечір</label><textarea data-k="description" style="min-height:140px">${esc(d.description)}</textarea>
          <small>Перший абзац — великий заголовок. Порожній рядок починає новий абзац. *Слова в зірочках* підсвічуються акцентом.</small></div>
        ${imageField('Фото на перший екран / афіша', d.image, 'image')}
        ${f('openInfo', 'Рядок унизу першого екрана (напр. «Відкриття дверей — 21:00»)')}
      </div>
      <div class="frame panel" id="djs"><div class="label">лайнап</div><h2>Діджеї та їхні фото</h2>
        <p style="color:var(--muted);margin-top:0">Натисніть на квадрат біля імені, щоб додати фото. Підійде будь-яке: сайт сам перефарбує його у свої кольори. Без фото буде платівка в тему.</p>
        <div id="acts"></div></div>
      <div class="frame panel"><div class="label">лендинг</div><h2>Секції сторінки</h2>
        <p style="color:var(--muted);margin-top:0">Порожня секція не показується.</p>
        <div class="grid2" style="margin-top:14px">${f('dresscodeTitle', 'Дрес-код: назва')}<div class="field"><label>Дрес-код: опис</label><textarea data-k="dresscodeText">${esc(d.dresscodeText)}</textarea></div></div>
        <div class="field" style="margin-top:14px"><label>Примітка в блоці квитків (напр. бронювання столів)</label><input type="text" data-k="ticketNote" value="${esc(d.ticketNote || '')}"></div>
        <div class="field" style="margin-top:14px"><label>Правила входу — по одному в рядку (18+, фейс-контроль…)</label><textarea data-k="rules">${esc(d.rules)}</textarea></div>
      </div>
      <div class="frame panel"><div class="label">продаж</div><h2>Квитки</h2>
        <div class="grid2">
          ${f('price', 'Ціна квитка', 'number')}
          <div class="field"><label>Загальна кількість квитків</label><input type="number" min="0" data-k="total" value="${d.total}">
            <small>Після кожної успішної оплати від неї віднімаються куплені квитки.</small></div>
          <div class="field"><label>Вже продано</label><input type="number" min="0" data-k="sold" value="${d.sold}">
            <small>Рахується автоматично. Міняйте вручну лише для корекції (напр. продажі на касі).</small></div>
          <div class="field"><label>Залишилось</label><input type="text" id="left" disabled></div>
        </div>
        <div class="row" style="margin-top:14px"><label class="check"><input type="checkbox" data-b="published" ${d.published ? 'checked' : ''}> Показувати на сайті</label></div>
      </div>
      <div class="frame panel"><div class="label">стиль</div><h2>Тема цієї вечірки</h2>
        <label class="check" style="margin-bottom:16px"><input type="checkbox" id="own-theme" ${d.theme ? 'checked' : ''}> Своя тема (інакше — загальний стиль сайту)</label>
        <div id="te" class="${d.theme ? '' : 'hidden'}"></div>
      </div>
      <div class="row"><button class="btn" id="save-ev">Зберегти</button>${isNew ? '' : '<button class="btn danger" id="del-ev">Видалити</button>'}</div>`;

    const left = () => { $('#left').value = Math.max(0, Number(d.total) - Number(d.sold)); };
    const upd = () => { left(); previewEvent(Object.assign({}, d, { id: d.id || 'preview', theme: $('#own-theme').checked ? themeDraft : null })); };
    $$('[data-k]', main).forEach((i) => i.addEventListener('input', () => { d[i.dataset.k] = i.type === 'number' ? Number(i.value) : i.value; upd(); }));
    $$('[data-b]', main).forEach((i) => i.addEventListener('change', () => { d[i.dataset.b] = i.checked; }));
    bindUploads(main, (k, url) => { d[k] = url; upd(); });
    lineupEditor($('#acts'), d.lineup, (v) => { d.lineup = v; upd(); });
    themeEditor($('#te'), themeDraft, upd);
    $('#own-theme').onchange = (e) => { $('#te').classList.toggle('hidden', !e.target.checked); upd(); };
    $('#back').onclick = (e) => { e.preventDefault(); renderEvents(); };
    $('#save-ev').onclick = async () => {
      const body = Object.assign({}, d, { theme: $('#own-theme').checked ? themeDraft : null });
      if (!isNew && d.sold === ev.sold) delete body.sold; // поки форма відкрита, хтось міг купити квитки
      try {
        await api(isNew ? 'POST' : 'PUT', isNew ? '/api/admin/events' : '/api/admin/events/' + d.id, body);
        S = await api('GET', '/api/admin/state');
        toast('Вечірку збережено');
        renderEvents();
      } catch (err) { toast(err.message); }
    };
    if (!isNew) $('#del-ev').onclick = async () => {
      const paid = S.orders.filter((o) => o.eventId === d.id && o.status === 'paid');
      const msg = paid.length
        ? `На вечірку «${d.title}» є оплачені замовлення (${paid.length}, квитків: ${paid.reduce((n, o) => n + o.qty, 0)}). Після видалення ці квитки не пройдуть на вході. Краще зняти вечірку з публікації. Видалити все одно?`
        : `Видалити вечірку «${d.title}»? Замовлення залишаться в історії.`;
      if (!(await askConfirm(msg, { ok: 'Видалити', danger: true }))) return;
      try { await api('DELETE', '/api/admin/events/' + d.id + (paid.length ? '?force=1' : '')); } catch (err) { toast(err.message); return; }
      S = await api('GET', '/api/admin/state');
      toast('Видалено');
      renderEvents();
    };
    upd();
  }

  // ---------- вкладка «Продажі» ----------
  const STATUS = { paid: 'оплачено', pending: 'очікує оплати', cancelled: 'скасовано', expired: 'прострочено', failed: 'не вдалося' };
  let orderFilter = '', orderQuery = '';

  async function refreshOrders() {
    try { S = await api('GET', '/api/admin/state'); if (tab === 'orders') renderOrders(); } catch { /* ignore */ }
  }

  function renderOrders() {
    const q = orderQuery.trim().toLowerCase();
    const list = S.orders.filter((o) => (!orderFilter || o.eventId === orderFilter) &&
      (!q || [o.name, o.email, o.phone, o.code, o.id].some((v) => String(v || '').toLowerCase().includes(q))));
    const paid = list.filter((o) => o.status === 'paid');
    const cur = esc(S.settings.currency);
    main.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:20px"><h2 style="margin:0">Продажі</h2>
        <div class="row" style="flex:1;justify-content:flex-end"><input type="search" id="oq" placeholder="Пошук: ім'я, email, телефон, код" value="${esc(orderQuery)}" style="max-width:320px">
        <a class="btn ghost sm" id="csv" href="#" style="white-space:nowrap">Експорт CSV</a>
        <select id="flt" style="max-width:320px"><option value="">Усі вечірки</option>${S.events.map((e) => `<option value="${e.id}" ${e.id === orderFilter ? 'selected' : ''}>${esc(e.title)}</option>`).join('')}</select></div></div>
      ${S.orders.some((o) => o.pay && o.pay.needsRefund && o.status !== 'cancelled') ? '<div class="warn">Є замовлення, за які банк списав гроші, а квиток видати не вдалося (закінчились квитки). Відкрийте їх і поверніть гроші покупцям у кабінеті банку.</div>' : ''}
      <div class="stats">
        <div class="stat"><span class="label">виручка</span><b>${paid.reduce((s, o) => s + o.amount, 0).toLocaleString('uk-UA')} ${cur}</b></div>
        <div class="stat"><span class="label">квитків продано</span><b>${paid.reduce((s, o) => s + o.qty, 0)}</b></div>
        <div class="stat"><span class="label">оплачених замовлень</span><b>${paid.length}</b></div>
        <div class="stat"><span class="label">зайшло людей</span><b>${paid.filter((o) => o.checkedInAt).reduce((s, o) => s + o.qty, 0)}</b></div>
        <div class="stat"><span class="label">очікують оплати</span><b>${list.filter((o) => o.status === 'pending').length}</b></div>
      </div>
      <div style="overflow:auto"><table class="orders">
        <thead><tr><th>Дата</th><th>Вечірка</th><th>Покупець</th><th>К-сть</th><th>Сума</th><th>Статус</th><th>Код</th><th>Вхід</th><th></th></tr></thead>
        <tbody>${list.length ? list.map((o) => `<tr data-open="${o.id}" tabindex="0" title="Деталі замовлення">
          <td data-l="Дата">${new Date(o.createdAt).toLocaleString('uk-UA')}</td>
          <td data-l="Вечірка">${esc(o.eventTitle)}</td>
          <td data-l="Покупець"><div>${esc(o.name)}<br><small>${esc(o.email)} ${esc(o.phone)}</small></div></td>
          <td data-l="К-сть">${o.qty}</td><td data-l="Сума">${o.amount} ${cur}</td>
          <td data-l="Статус"><span class="status ${o.status}">${STATUS[o.status] || o.status}</span></td>
          <td data-l="Код" style="font-family:monospace">${esc(o.code || '')}</td>
          <td data-l="Вхід">${o.checkedInAt ? new Date(o.checkedInAt).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }) : '—'}</td>
          <td class="act"><button class="btn ghost sm" data-open="${o.id}">Деталі</button></td>
        </tr>`).join('') : `<tr><td colspan="9" class="empty">${q ? 'Нічого не знайдено' : 'Поки немає замовлень'}</td></tr>`}</tbody></table></div>`;
    $('#flt').onchange = (e) => { orderFilter = e.target.value; renderOrders(); };
    $('#csv').onclick = (e) => { e.preventDefault(); location.href = '/api/admin/orders.csv' + (orderFilter ? '?eventId=' + encodeURIComponent(orderFilter) : ''); };
    $('#oq').oninput = (e) => {
      orderQuery = e.target.value;
      const pos = e.target.selectionStart;
      renderOrders();
      $('#oq').focus(); $('#oq').setSelectionRange(pos, pos);
    };
    $$('tr[data-open]').forEach((tr) => {
      tr.onclick = (e) => { if (!e.target.closest('button')) orderDetails(tr.dataset.open); };
      tr.onkeydown = (e) => { if (e.key === 'Enter') orderDetails(tr.dataset.open); };
    });
    $$('button[data-open]').forEach((b) => (b.onclick = () => orderDetails(b.dataset.open)));
  }

  // ---------- деталі замовлення ----------
  const BANKS = { monobank: 'monobank', wayforpay: 'WayForPay', demo: 'Демо-оплата (без грошей)' };
  const when = (d) => (d ? new Date(d).toLocaleString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
  function orderDetails(id) {
    const o = S.orders.find((x) => x.id === id);
    if (!o) return;
    const ev = S.events.find((e) => e.id === o.eventId);
    const cur = esc(S.settings.currency);
    const pay = o.pay || {}, info = pay.info || {};
    const row = (k, v) => (v == null || v === '' ? '' : `<div class="kv"><span>${k}</span><b>${v}</b></div>`);
    const money = (n) => `${Number(n).toLocaleString('uk-UA')} ${cur}`;
    // історія: у старих замовлень журналу немає, збираємо її з дат
    const log = (o.log && o.log.length ? o.log : [
      { at: o.createdAt, text: 'Створено замовлення' },
      o.paidAt && { at: o.paidAt, text: 'Оплачено' },
      o.checkedInAt && { at: o.checkedInAt, text: 'Вхід відмічено сканером' }
    ].filter(Boolean));
    const box = document.createElement('div');
    box.className = 'drawer-bg';
    box.innerHTML = `<aside class="drawer" role="dialog" aria-modal="true" aria-label="Деталі замовлення">
      <div class="drawer-head"><div><div class="label">замовлення</div><h2>${esc(o.name)}</h2>
        <span class="status ${o.status}">${STATUS[o.status] || o.status}</span></div>
        <button type="button" class="btn ghost sm" data-x>Закрити ✕</button></div>
      ${pay.needsRefund && o.status !== 'cancelled' ? '<div class="warn">Банк списав гроші, але квиток видати не вдалося. Поверніть кошти покупцю в кабінеті банку, потім скасуйте замовлення.</div>' : ''}
      ${pay.amountMismatch != null ? `<div class="warn">Сума в банку (${money(pay.amountMismatch)}) не збігається із замовленням. Квиток не видано.</div>` : ''}
      <section><h3>Покупець</h3>
        ${row("Ім'я", esc(o.name))}
        ${row('Email', `<a href="mailto:${esc(o.email)}">${esc(o.email)}</a>`)}
        ${row('Телефон', o.phone ? `<a href="tel:${esc(o.phone)}">${esc(o.phone)}</a>` : '')}</section>
      <section><h3>Покупка</h3>
        ${row('Вечірка', esc(o.eventTitle) + (ev && ev.date ? ` · ${esc(fmtDate(ev.date))}` : ''))}
        ${row('Квитків', o.qty)}
        ${row('Ціна квитка', money(o.amount / o.qty))}
        ${row('Сума', money(o.amount))}
        ${row('Створено', when(o.createdAt))}
        ${row('Оплачено', o.paidAt ? when(o.paidAt) : '')}
        ${row('Причина', o.status !== 'paid' && o.failReason ? esc(o.failReason) : '')}</section>
      <section><h3>Квиток</h3>
        ${row('Код', o.code ? `<code>${esc(o.code)}</code>` : 'з’явиться після оплати')}
        ${row('Вхід', o.checkedInAt ? when(o.checkedInAt) : (o.status === 'paid' ? 'ще не заходив' : ''))}
        ${row('Сторінка квитка', `<a href="/pay/${o.id}" target="_blank" rel="noopener">відкрити ↗</a>`)}
        ${row('Номер замовлення', `<code class="wrap">${esc(o.id)}</code>`)}</section>
      <section><h3>Лист із квитком</h3>
        ${row('Надіслано', o.mail && o.mail.sentAt ? `${when(o.mail.sentAt)} на ${esc(o.mail.to)}` : (o.status === 'paid' ? 'ще не надсилався' : 'надішлеться після оплати'))}
        ${row('Помилка', o.mail && o.mail.error && !(o.mail.sentAt && o.mail.sentAt > (o.mail.failedAt || '')) ? esc(o.mail.error) : '')}</section>
      <section><h3>Оплата</h3>
        ${row('Спосіб', esc(BANKS[o.provider || 'demo'] || o.provider))}
        ${row('Статус у банку', esc(pay.bankStatus || (pay.ref ? 'ще не перевірено' : (o.provider && o.provider !== 'demo' ? 'покупець не переходив до оплати' : ''))))}
        ${row('Номер платежу', pay.ref ? `<code class="wrap">${esc(pay.ref)}</code>` : '')}
        ${row('Картка', esc(info.card))}
        ${row('Платіжна система', esc(info.system))}
        ${row('Як оплатили', esc(info.method))}
        ${row('Банк картки', esc(info.bank))}
        ${row('Код авторизації', esc(info.approvalCode))}
        ${row('RRN', esc(info.rrn))}
        ${row('Комісія банку', info.fee != null ? money(info.fee) : '')}
        ${row('Повернено', info.refunded ? money(info.refunded) : '')}
        ${row('Перевірено', pay.checkedAt ? when(pay.checkedAt) : '')}
        ${row('Помилка зв’язку', pay.error ? esc(pay.error) : '')}</section>
      <section><h3>Історія</h3><ol class="log">${log.map((l) => `<li><time>${esc(when(l.at))}</time>${esc(l.text)}</li>`).join('')}</ol></section>
      <div class="row drawer-foot">
        ${o.status === 'paid' ? `<button type="button" class="btn ghost" data-email>${o.mail && o.mail.sentAt ? 'Надіслати квиток ще раз' : 'Надіслати квиток на email'}</button>` : ''}
        ${pay.ref && o.provider !== 'demo' ? '<button type="button" class="btn ghost" data-sync>Перевірити оплату в банку</button>' : ''}
        ${['paid', 'pending'].includes(o.status) ? '<button type="button" class="btn danger" data-cancel>Скасувати замовлення</button>' : ''}
      </div></aside>`;
    const prev = document.activeElement;
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); document.body.classList.remove('drawer-open'); if (prev && prev.focus) prev.focus(); };
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.ask-bg')) close(); };
    document.addEventListener('keydown', onKey);
    box.addEventListener('click', (e) => { if (e.target === box) close(); });
    $('[data-x]', box).onclick = close;
    const reopen = async (fn) => {
      try { await fn(); S = await api('GET', '/api/admin/state'); close(); if (tab === 'orders') renderOrders(); orderDetails(id); } catch (err) { toast(err.message); }
    };
    if ($('[data-sync]', box)) $('[data-sync]', box).onclick = (e) => { e.target.disabled = true; reopen(() => api('POST', `/api/admin/orders/${id}/sync`)).then(() => toast('Дані з банку оновлено')); };
    if ($('[data-email]', box)) $('[data-email]', box).onclick = (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Надсилаю…';
      reopen(() => api('POST', `/api/admin/orders/${id}/email`)).then(() => toast('Квиток надіслано на ' + o.email));
    };
    if ($('[data-cancel]', box)) $('[data-cancel]', box).onclick = async () => {
      const paidNote = o.provider && o.provider !== 'demo' ? ' Гроші покупцю треба повернути в кабінеті банку: сайт їх не повертає.' : '';
      if (!(await askConfirm(o.status === 'paid' ? `Скасувати оплачене замовлення? Квиток перестане діяти, квитки повернуться у продаж.${paidNote}` : 'Скасувати замовлення?', { ok: 'Скасувати замовлення', cancel: 'Залишити', danger: true }))) return;
      reopen(() => api('POST', `/api/admin/orders/${id}/cancel`)).then(() => toast('Замовлення скасовано'));
    };
    document.body.appendChild(box);
    document.body.classList.add('drawer-open');
    $('[data-x]', box).focus();
  }

  boot();
})();
