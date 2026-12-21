/*
 * Вікно підтвердження всередині сторінки замість системного confirm():
 * системні вікна деякі браузери (зокрема вбудовані) закривають самі.
 * Використання: if (!(await askConfirm('Видалити?', { ok: 'Видалити', danger: true }))) return;
 */
(function () {
  const css = `
.ask-bg { position: fixed; inset: 0; z-index: 2000; background: rgba(0,0,0,.6); display: flex; align-items: center; justify-content: center; padding: 20px; animation: askfade .15s ease-out; }
.ask-box { width: min(440px, 100%); background: var(--panel, #162922); color: var(--ink, #eef8f2); border: 1px solid var(--line, #ffffff1f); padding: 26px; font-family: inherit; }
.ask-box p { margin: 0 0 22px; font-size: 16px; line-height: 1.5; }
.ask-row { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
.ask-row button { font: inherit; font-weight: 700; font-size: 14px; padding: 12px 18px; cursor: pointer; border: 1px solid var(--line, #ffffff1f); background: transparent; color: inherit; }
.ask-row .ask-ok { background: var(--accent, #9fe6c5); color: var(--accentInk, #0f1f19); border-color: var(--accent, #9fe6c5); }
.ask-row .ask-ok.danger { background: var(--danger, var(--bad, #e5484d)); border-color: var(--danger, var(--bad, #e5484d)); color: #fff; }
@keyframes askfade { from { opacity: 0; } }`;
  const st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);

  window.askConfirm = function (text, opts = {}) {
    return new Promise((resolve) => {
      const prev = document.activeElement;
      const bg = document.createElement('div');
      bg.className = 'ask-bg';
      bg.innerHTML = `<div class="ask-box" role="alertdialog" aria-modal="true">
        <p></p><div class="ask-row"><button type="button" class="ask-no"></button><button type="button" class="ask-ok"></button></div></div>`;
      bg.querySelector('p').textContent = text;
      bg.querySelector('.ask-no').textContent = opts.cancel || 'Ні';
      const ok = bg.querySelector('.ask-ok');
      ok.textContent = opts.ok || 'Так';
      if (opts.danger) ok.classList.add('danger');
      const done = (v) => {
        document.removeEventListener('keydown', onKey, true);
        bg.remove();
        if (prev && prev.focus) prev.focus();
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
      };
      bg.addEventListener('click', (e) => { if (e.target === bg) done(false); });
      bg.querySelector('.ask-no').onclick = () => done(false);
      ok.onclick = () => done(true);
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(bg);
      ok.focus();
    });
  };
})();
