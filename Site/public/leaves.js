/*
 * Листя джунглів у секціях сайту (на першому екрані його немає).
 * Картинки лежать у /leaves/*.webp. Листя погойдується (CSS) і зсувається при прокрутці.
 */
(function () {
  const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // [лист, x%, y%, розмір, поворот, дзеркально, далекий план, показувати на телефоні]
  const LAYOUT = {
    about: [['monstera', 98, 66, 1.25, 62, 0, 0, 1], ['banana', 62, 94, 0.34, 48, 0, 1, 0]],
    lineup: [['palm', 99, 22, 1.45, 8, 1, 0, 1], ['philodendron', 1, 82, 0.8, -58, 0, 0, 0]],
    tickets: [['monstera', 45, 9, 0.95, 14, 0, 0, 0], ['palm', 0, 100, 1.05, 6, 0, 0, 0], ['philodendron', 97, 5, 0.75, 40, 0, 0, 1]],
    dresscode: [['philodendron', 98, 22, 1.05, 56, 0, 0, 1], ['monstera', 44, 92, 0.36, -38, 0, 1, 0]],
    rules: [['palm', 93, 46, 1.6, -6, 1, 0, 1], ['banana', 56, 22, 0.36, -52, 0, 1, 0]],
    footer: [['monstera', 95, 40, 1.2, 48, 0, 0, 1], ['banana', 72, 34, 0.45, 30, 0, 1, 0]],
    pay: [['monstera', 3, 24, 1.3, -52, 0, 0, 1], ['palm', 95, 30, 1.6, -4, 1, 0, 1], ['philodendron', 97, 84, 1, 66, 0, 0, 0], ['banana', 5, 84, 0.9, -48, 0, 0, 0]]
  };

  let items = [], raf = 0, io = null;

  function frame() {
    raf = 0;
    const vis = items.filter((i) => i.visible);
    const tops = vis.map((i) => i.host.getBoundingClientRect().top); // спершу читаємо, потім змінюємо
    vis.forEach((i, n) => { i.el.style.transform = `translate3d(0, ${((tops[n] / innerHeight) * 90 * i.depth).toFixed(1)}px, 0)`; });
  }
  const kick = () => { if (!raf && !still) raf = requestAnimationFrame(frame); };
  addEventListener('scroll', kick, { passive: true });
  addEventListener('resize', kick);

  /** Розставляє листя в усіх блоках з атрибутом data-leaves. */
  function mount(theme) {
    if (io) io.disconnect();
    items = [];
    const small = matchMedia('(max-width: 860px)').matches; // телефону вистачає легших картинок
    document.querySelectorAll('[data-leaves]').forEach((host) => {
      host.innerHTML = '';
      if (theme.floats !== 'leaves') return;
      (LAYOUT[host.dataset.leaves] || []).forEach(([kind, x, y, s, rot, flip, far, mobile], n) => {
        const el = document.createElement('div');
        el.className = 'leaf' + (far ? ' far' : '') + (mobile ? '' : ' no-mobile');
        el.style.cssText = `--x:${x}%;--y:${y}%;--s:${s};--r:${rot}deg;--f:${flip ? -1 : 1};--t:${8 + ((n * 37 + x) % 5)}s;--dl:-${(n * 3.1).toFixed(1)}s`;
        el.innerHTML = `<div><img src="/leaves/${kind}${small ? '-s' : ''}.webp" alt="" loading="lazy" decoding="async"></div>`;
        host.appendChild(el);
        items.push({ host, el, depth: far ? -0.6 : 0.4 + s * 0.4, visible: false });
      });
    });
    if (still || !items.length) return;
    io = new IntersectionObserver((es) => {
      es.forEach((e) => items.forEach((i) => { if (i.host === e.target) i.visible = e.isIntersecting; }));
      kick();
    }, { rootMargin: '200px' });
    new Set(items.map((i) => i.host)).forEach((h) => io.observe(h));
  }

  window.LEAVES = { mount };
})();
