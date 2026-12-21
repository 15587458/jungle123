/* Готові теми вечірок. Використовуються і на сервері, і в браузері. */
(function (root) {
  // Шрифти з підтримкою кирилиці (Google Fonts)
  const FONTS = [
    'Unbounded', 'Manrope', 'Montserrat', 'Inter', 'Oswald', 'Russo One', 'Dela Gothic One',
    'Yeseva One', 'Playfair Display', 'Prata', 'Lora', 'Old Standard TT', 'Cormorant Garamond',
    'EB Garamond', 'PT Serif', 'Kelly Slab', 'IBM Plex Mono', 'Press Start 2P', 'Lobster',
    'Amatic SC', 'Rubik Wet Paint', 'Rubik Mono One'
  ];

  const DECORS = {
    glow: 'Промені й туман',
    stars: 'Зоряне небо',
    bats: 'Кажани',
    none: 'Без ефектів (лише фото)'
  };

  // Листя в секціях (leaves.js)
  const FLOATS = {
    leaves: 'Листя джунглів',
    none: 'Без листя'
  };

  // Фото діджеїв у лайнапі
  const DJ_PICS = {
    themed: 'У стилі сайту (фото перефарбовуються самі)',
    plain: 'Як є, без обробки'
  };

  // Підписи кольорів для адмінки
  const COLOR_LABELS = {
    bg: 'Фон сайту', ink: 'Текст', muted: 'Другорядний текст', line: 'Тонкі лінії',
    accent: 'Акцент (кнопки, підсвітка)', accentInk: 'Текст на акценті',
    section: 'Фон блоку «Квитки»', sectionInk: 'Текст блоку «Квитки»',
    card: 'Картка квитка', cardInk: 'Текст картки'
  };

  const base = {
    decor: 'glow',
    floats: 'none',
    djPics: 'themed',
    fireflies: true,
    grain: true,
    uppercaseHeadings: true,
    customCss: ''
  };

  const PRESETS = {
    jungle: Object.assign({}, base, {
      name: 'Зелені джунглі',
      floats: 'leaves',
      colors: {
        bg: '#0a2e1b', ink: '#f0fbf3', muted: '#9ccbaa', line: '#f0fbf32e',
        accent: '#62df8d', accentInk: '#07210f',
        section: '#cbf2d6', sectionInk: '#0a2e1b', card: '#ffffff', cardInk: '#0a2e1b'
      },
      fontHeading: 'Unbounded', fontBody: 'Manrope'
    }),
    neon: Object.assign({}, base, {
      name: 'Неонова ніч',
      colors: {
        bg: '#09070f', ink: '#f4f0ff', muted: '#a49bc9', line: '#f4f0ff2e',
        accent: '#ff2bd6', accentInk: '#09070f',
        section: '#1b1133', sectionInk: '#f4f0ff', card: '#f4f0ff', cardInk: '#09070f'
      },
      fontHeading: 'Russo One', fontBody: 'IBM Plex Mono', decor: 'stars'
    }),
    disco: Object.assign({}, base, {
      name: 'Диско 70-х',
      colors: {
        bg: '#2a160b', ink: '#fbe9cc', muted: '#d1a982', line: '#fbe9cc2e',
        accent: '#f2b23c', accentInk: '#2a160b',
        section: '#d8521d', sectionInk: '#fff3e0', card: '#fff3e0', cardInk: '#2a160b'
      },
      fontHeading: 'Kelly Slab', fontBody: 'Lora', decor: 'stars'
    }),
    halloween: Object.assign({}, base, {
      name: 'Хелловін',
      colors: {
        bg: '#100c0c', ink: '#f2e4cc', muted: '#b59f86', line: '#f2e4cc2e',
        accent: '#ff7a18', accentInk: '#100c0c',
        section: '#3b1758', sectionInk: '#f2e4cc', card: '#f2e4cc', cardInk: '#100c0c'
      },
      fontHeading: 'Rubik Wet Paint', fontBody: 'PT Serif', decor: 'bats'
    }),
    white: Object.assign({}, base, {
      name: 'Біла вечірка',
      colors: {
        bg: '#f4f4f0', ink: '#121212', muted: '#6b6b6b', line: '#12121222',
        accent: '#121212', accentInk: '#ffffff',
        section: '#121212', sectionInk: '#ffffff', card: '#ffffff', cardInk: '#121212'
      },
      fontHeading: 'Prata', fontBody: 'EB Garamond', decor: 'none', fireflies: false, grain: false
    }),
    tiki: Object.assign({}, base, {
      name: 'Тікі / Гаваї',
      colors: {
        bg: '#0f3434', ink: '#fff4dc', muted: '#b9d3c9', line: '#fff4dc2e',
        accent: '#ffd166', accentInk: '#0f3434',
        section: '#ef4f54', sectionInk: '#fff4dc', card: '#fff4dc', cardInk: '#0f3434'
      },
      floats: 'leaves', fontHeading: 'Lobster', fontBody: 'Lora'
    })
  };

  const api = { FONTS, DECORS, FLOATS, DJ_PICS, COLOR_LABELS, PRESETS, DEFAULT_PRESET: 'jungle' };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.THEMES = api;
})(typeof window !== 'undefined' ? window : globalThis);
