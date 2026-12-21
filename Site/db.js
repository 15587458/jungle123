'use strict';
/*
 * База даних SQLite (вбудована в Node.js, нічого встановлювати не треба).
 * Файл: data/site.db. Таблиці: settings, themes, events, orders.
 *
 * Сервер тримає дані в пам'яті, а save() записує в базу лише змінені рядки
 * однією транзакцією: або зберігається все, або нічого.
 */
const fs = require('fs');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  console.error(`\nДля бази даних потрібен Node.js 22.13 або новіший, а у вас ${process.version}.\nОновіть Node.js: https://nodejs.org\n`);
  process.exit(1);
}

const J = { to: (v) => (v == null ? null : JSON.stringify(v)), from: (v) => (v == null ? null : JSON.parse(v)) };
const B = { to: (v) => (v ? 1 : 0), from: (v) => !!v };
const N = { to: (v) => Number(v) || 0, from: (v) => v };
const T = { to: (v) => (v == null ? '' : String(v)), from: (v) => v };
const O = { to: (v) => (v == null ? null : String(v)), from: (v) => v }; // текст або порожньо (null)

const TABLES = {
  settings: { key: 'TEXT PRIMARY KEY', cols: { key: T, value: J } },
  themes: { key: 'TEXT PRIMARY KEY', cols: { id: T, position: N, theme: J } },
  events: {
    key: 'TEXT PRIMARY KEY',
    cols: { id: T, position: N, title: T, subtitle: T, date: T, venue: T, description: T, price: N, total: N, sold: N, image: T, published: B,
      openInfo: T, lineup: T, dresscodeTitle: T, dresscodeText: T, rules: T, ticketNote: T, theme: J }
  },
  orders: {
    key: 'TEXT PRIMARY KEY',
    cols: { id: T, position: N, eventId: T, status: T, qty: N, amount: N, name: T, email: T, phone: T, code: O, createdAt: O, paidAt: O, checkedInAt: O, failReason: O, provider: T, pay: J, log: J }
  }
};
const sqlType = (c) => (c === N || c === B ? 'NUMERIC' : 'TEXT');

function open(file) {
  const sql = new DatabaseSync(file);
  sql.exec('PRAGMA busy_timeout = 4000');
  for (const [name, t] of Object.entries(TABLES)) {
    const cols = Object.entries(t.cols).map(([c, type], i) => `"${c}" ${i === 0 ? t.key : sqlType(type)}`);
    sql.exec(`CREATE TABLE IF NOT EXISTS ${name} (${cols.join(', ')})`);
    // нові колонки в базі, створеній старішою версією сайту
    const have = new Set(sql.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name));
    for (const [c, type] of Object.entries(t.cols)) if (!have.has(c)) sql.exec(`ALTER TABLE ${name} ADD COLUMN "${c}" ${sqlType(type)}`);
  }
  sql.exec('CREATE INDEX IF NOT EXISTS orders_event ON orders("eventId"); CREATE INDEX IF NOT EXISTS orders_code ON orders("code")');

  const st = {};
  const saved = {}; // що вже лежить у базі: таблиця -> id -> рядок
  for (const [name, t] of Object.entries(TABLES)) {
    const names = Object.keys(t.cols);
    const q = names.map((c) => `"${c}"`);
    st[name] = {
      put: sql.prepare(`INSERT INTO ${name} (${q.join(',')}) VALUES (${names.map(() => '?').join(',')})
        ON CONFLICT(${q[0]}) DO UPDATE SET ${q.slice(1).map((c) => `${c}=excluded.${c}`).join(',')}`),
      del: sql.prepare(`DELETE FROM ${name} WHERE ${q[0]} = ?`),
      all: sql.prepare(`SELECT ${q.join(',')} FROM ${name}${t.cols.position ? ' ORDER BY position' : ''}`)
    };
    saved[name] = new Map();
  }
  const encode = (name, row) => Object.entries(TABLES[name].cols).map(([c, type]) => type.to(row[c]));

  function toRows(db) {
    const pos = (list) => list.map((x, i) => Object.assign({}, x, { position: i }));
    return {
      settings: Object.entries(db.settings).map(([key, value]) => ({ key, value })),
      themes: [{ id: 'site', position: -1, theme: db.theme }, ...pos(db.customPresets)],
      events: pos(db.events),
      orders: pos(db.orders)
    };
  }

  function read() {
    const out = {};
    for (const [name, t] of Object.entries(TABLES)) {
      saved[name].clear();
      out[name] = st[name].all.all().map((r) => {
        const row = {};
        for (const [c, type] of Object.entries(t.cols)) row[c] = type.from(r[c]);
        saved[name].set(String(Object.values(r)[0]), JSON.stringify(encode(name, row)));
        return row;
      });
    }
    const strip = ({ position, ...x }) => x;
    const site = out.themes.find((t) => t.id === 'site');
    return {
      settings: Object.fromEntries(out.settings.map((r) => [r.key, r.value])),
      theme: site ? site.theme : null,
      customPresets: out.themes.filter((t) => t.id !== 'site').map(strip),
      events: out.events.map(strip),
      orders: out.orders.map(strip)
    };
  }

  function save(db) {
    const rows = toRows(db);
    const next = {};
    sql.exec('BEGIN IMMEDIATE');
    try {
      for (const name of Object.keys(TABLES)) {
        next[name] = new Map();
        for (const row of rows[name]) {
          const vals = encode(name, row), id = String(vals[0]), raw = JSON.stringify(vals);
          next[name].set(id, raw);
          if (saved[name].get(id) !== raw) st[name].put.run(...vals);
        }
        for (const id of saved[name].keys()) if (!next[name].has(id)) st[name].del.run(id);
      }
      sql.exec('COMMIT');
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
    Object.assign(saved, next);
  }

  return {
    read, save,
    isEmpty: () => sql.prepare('SELECT count(*) AS n FROM settings').get().n === 0,
    info: () => ({
      engine: 'SQLite ' + sql.prepare('SELECT sqlite_version() AS v').get().v,
      size: fs.statSync(file).size,
      tables: Object.fromEntries(Object.keys(TABLES).map((t) => [t, sql.prepare(`SELECT count(*) AS n FROM ${t}`).get().n])),
      ok: sql.prepare('PRAGMA quick_check').get().quick_check === 'ok'
    }),
    // цілісна копія бази, навіть якщо сайт саме працює
    backup(to) {
      fs.rmSync(to, { force: true });
      sql.prepare('VACUUM INTO ?').run(to);
    }
  };
}

module.exports = { open };
