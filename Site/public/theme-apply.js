/* Застосування теми: кольори, шрифти, намальована сцена першого екрана, власний CSS. */
(function () {
  // ---------- кольори ----------
  function parse(hex) {
    let h = String(hex || '#000').replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const toHex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => { const x = parse(a), y = parse(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
  const rgba = (hex, a) => { const [r, g, b] = parse(hex); return `rgba(${r},${g},${b},${a})`; };
  const lum = (hex) => { const [r, g, b] = parse(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };

  // стабільний «випадок», щоб сцена не стрибала між перемальовками
  function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

  // ---------- сцена першого екрана ----------
  const glowScene = () => '<div class="rays"></div><div class="fog f1"></div><div class="fog f2"></div>';

  function starScene(c) {
    const r = rng(5);
    let s = '';
    for (let i = 0; i < 90; i++) {
      s += `<i style="left:${(r() * 100).toFixed(2)}%;top:${(r() * 80).toFixed(2)}%;--d:${(2 + r() * 4).toFixed(1)}s;--s:${(1 + r() * 2.5).toFixed(1)}px"></i>`;
    }
    return `<div class="rays"></div><div class="stars">${s}</div><div class="fog f1"></div>`;
  }

  function batScene(c) {
    const bat = `<svg viewBox="0 0 100 40"><path fill="${mix(c.bg, '#000', 0.6)}" d="M50 12 L46 4 L44 14 C34 8 22 8 10 16 C16 18 18 24 16 30 C24 24 32 26 38 32 C40 26 44 24 50 26 C56 24 60 26 62 32 C68 26 76 24 84 30 C82 24 84 18 90 16 C78 8 66 8 56 14 L54 4Z"/></svg>`;
    const r = rng(9);
    let s = '';
    for (let i = 0; i < 9; i++) s += `<div class="bat" style="left:${(r() * 90).toFixed(1)}%;top:${(5 + r() * 45).toFixed(1)}%;--w:${(40 + r() * 60).toFixed(0)}px;--d:${(5 + r() * 6).toFixed(1)}s">${bat}</div>`;
    return `<div class="rays"></div>${s}<div class="fog f1"></div><div class="fog f2"></div>`;
  }

  function fireflies(c) {
    const r = rng(13);
    let s = '';
    for (let i = 0; i < 28; i++) {
      s += `<i style="left:${(r() * 100).toFixed(1)}%;top:${(20 + r() * 70).toFixed(1)}%;--d:${(6 + r() * 9).toFixed(1)}s;--delay:-${(r() * 10).toFixed(1)}s;--x:${((r() - 0.5) * 80).toFixed(0)}px;--y:${(-30 - r() * 80).toFixed(0)}px"></i>`;
    }
    return `<div class="flies">${s}</div>`;
  }

  function sceneHtml(t) {
    const c = t.colors;
    let html = '';
    if (t.decor === 'glow') html = glowScene();
    else if (t.decor === 'stars') html = starScene(c);
    else if (t.decor === 'bats') html = batScene(c);
    if (t.fireflies) html += fireflies(c);
    return html;
  }

  // ---------- шрифти ----------
  const loadedFonts = new Set();
  function loadFont(name) {
    if (!name || loadedFonts.has(name)) return;
    loadedFonts.add(name);
    const fam = encodeURIComponent(name).replace(/%20/g, '+');
    // у кожного шрифту свій набір товщин; зайва товщина в запиті дає помилку 400
    const VARIABLE = ['Unbounded', 'Manrope', 'Montserrat', 'Inter', 'Oswald', 'Playfair Display', 'Lora', 'EB Garamond'];
    const TWO = ['Old Standard TT', 'PT Serif', 'IBM Plex Mono', 'Cormorant Garamond', 'Amatic SC'];
    const w = VARIABLE.includes(name) ? ':wght@400..700' : TWO.includes(name) ? ':wght@400;700' : '';
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${fam}${w}&display=swap`;
    document.head.appendChild(link);
  }

  function grainImage() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .06 0"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>`;
    return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
  }

  function applyTheme(t, opts = {}) {
    if (!t) return;
    const fallback = window.THEMES ? window.THEMES.PRESETS.jungle.colors : {};
    const c = Object.assign({}, fallback, t.colors);
    t = Object.assign({}, t, { colors: c });
    const r = document.documentElement.style;
    for (const k of Object.keys(c)) r.setProperty('--' + k, c[k]);
    r.setProperty('--accent-soft', rgba(c.accent, 0.14));
    r.setProperty('--accent-glow', rgba(c.accent, 0.45));
    r.setProperty('--bg-deep', mix(c.bg, '#000000', 0.35));
    r.setProperty('--bg-raise', mix(c.bg, lum(c.bg) > 0.5 ? '#000000' : '#ffffff', 0.05));
    // двоколірна обробка фото діджеїв: тіні — у темний колір теми, світло — у світлий з відтінком акценту
    const [dark, light] = lum(c.bg) < lum(c.ink) ? [c.bg, c.ink] : [c.ink, c.bg];
    r.setProperty('--duo-d', mix(dark, '#000000', 0.25));
    r.setProperty('--duo-l', lum(c.accent) > 0.3 ? mix(c.accent, light, 0.5) : light);
    r.setProperty('--font-h', `"${t.fontHeading}", "Arial Black", sans-serif`);
    r.setProperty('--font-b', `"${t.fontBody}", Arial, sans-serif`);
    r.setProperty('--h-transform', t.uppercaseHeadings ? 'uppercase' : 'none');
    r.setProperty('--grain', t.grain ? grainImage() : 'none');
    document.documentElement.classList.toggle('light-theme', lum(c.bg) > 0.5);
    loadFont(t.fontHeading);
    loadFont(t.fontBody);

    const target = opts.sceneTarget && document.querySelector(opts.sceneTarget);
    if (target) target.innerHTML = sceneHtml(t);
    if (target && window.LEAVES) window.LEAVES.mount(t);

    let st = document.getElementById('custom-css');
    if (!st) {
      st = document.createElement('style');
      st.id = 'custom-css';
      document.head.appendChild(st);
    }
    st.textContent = t.customCss || '';
  }

  window.applyTheme = applyTheme;
})();
