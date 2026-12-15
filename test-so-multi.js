// Verifikasi SO bisa lebih dari satu sesi terbuka bersamaan (v48).
// Server uji terpisah (DB /tmp/so-multi-test.db, port 3110). Jalankan: node test-so-multi.js
const fs = require('fs');
const { spawn } = require('child_process');
const BASE = 'http://localhost:3110';
const DB_PATH = '/tmp/so-multi-test.db';
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}
function todayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
class Jar {
  constructor() { this.cookie = ''; }
  async req(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (this.cookie) headers.Cookie = this.cookie;
    const r = await fetch(BASE + path, Object.assign({}, opts, { headers }));
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return { status: r.status, json: await r.json().catch(() => ({})) };
  }
  j(path, body) { return this.req(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
}
async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return true; } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
(async () => {
  for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) { try { fs.unlinkSync(f); } catch (_) {} }
  const server = spawn('node', ['server.js'], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '3110', DB_PATH }), stdio: 'ignore' });
  const today = todayStr();
  try {
    check('server uji naik', await waitUp());
    const jar = new Jar();
    // akun admin pertama (username zico tetap), lalu login
    await jar.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    let r = await jar.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login admin', r.status === 200 && r.json.role === 'admin', JSON.stringify(r.json));
    // dua barang
    const it1 = (await jar.j('/api/items', { name: 'BEARING TEST A', fd_code: 'FD-A1', stock: 10, unit: 'PCS' })).json;
    const it2 = (await jar.j('/api/items', { name: 'BEARING TEST B', fd_code: 'FD-B1', stock: 20, unit: 'PCS' })).json;
    check('barang dibuat', !!(it1.item || it1.id) && !!(it2.item || it2.id), JSON.stringify([it1, it2]));
    const id1 = (it1.item || it1).id, id2 = (it2.item || it2).id;
    // sesi 1 lalu sesi 2 — sesi 1 TIDAK boleh tertutup
    const s1 = (await jar.j('/api/so/sessions', { title: 'SO RAK A', date: today })).json.session;
    const s2 = (await jar.j('/api/so/sessions', { title: 'SO RAK B', date: today })).json.session;
    check('dua sesi dibuat', !!s1 && !!s2 && s1.id !== s2.id);
    let list = (await jar.req('/api/so/sessions?date=' + today)).json.sessions;
    check('keduanya terbuka bersamaan', list.filter((s) => s.status === 'open').length === 2,
      JSON.stringify(list.map((s) => [s.title, s.status])));
    // catat barang ke masing-masing sesi
    r = await jar.j('/api/so', { itemId: id1, counted: 9, date: today, session_id: s1.id });
    check('catat ke sesi 1', r.status === 200, JSON.stringify(r.json));
    r = await jar.j('/api/so', { itemId: id2, counted: 20, date: today, session_id: s2.id });
    check('catat ke sesi 2', r.status === 200, JSON.stringify(r.json));
    const rec1 = (await jar.req('/api/so?session_id=' + s1.id)).json.records;
    const rec2 = (await jar.req('/api/so?session_id=' + s2.id)).json.records;
    check('isi sesi terpisah benar', rec1.length === 1 && rec1[0].item_id === id1 && rec2.length === 1 && rec2[0].item_id === id2);
    // selesaikan sesi 1 — sesi 2 tetap terbuka dan masih bisa dicatat
    r = await jar.j('/api/so/sessions/' + s1.id + '/close', {});
    check('sesi 1 selesai', r.status === 200 && r.json.session.status === 'closed');
    list = (await jar.req('/api/so/sessions?date=' + today)).json.sessions;
    const open = list.filter((s) => s.status === 'open');
    check('sesi 2 tetap terbuka', open.length === 1 && open[0].id === s2.id);
    const it3 = (await jar.j('/api/items', { name: 'BEARING TEST C', fd_code: 'FD-C1', stock: 5, unit: 'PCS' })).json;
    const id3 = (it3.item || it3).id;
    r = await jar.j('/api/so', { itemId: id3, counted: 5, date: today, session_id: s2.id });
    check('sesi 2 masih bisa dicatat', r.status === 200, JSON.stringify(r.json));
    // barang sama dicatat lagi di sesi yang sama = ditolak + warning,
    // jumlah lama tidak berubah, tidak ada baris dobel
    r = await jar.j('/api/so', { itemId: id2, counted: 18, date: today, session_id: s2.id });
    check('catat ulang barang sama -> ditolak 400 + warning', r.status === 400 && /sudah diinput di SO ini/.test(r.json.error || ''), JSON.stringify(r.json));
    const rec2b = (await jar.req('/api/so?session_id=' + s2.id)).json.records;
    check('tidak dobel, jumlah lama tetap', rec2b.filter((x) => x.item_id === id2).length === 1
      && rec2b.find((x) => x.item_id === id2).counted === 20 && rec2b.length === 2,
      JSON.stringify(rec2b.map((x) => [x.item_id, x.counted])));
    // sesi ketiga juga bisa
    const s3 = (await jar.j('/api/so/sessions', { title: 'SO RAK C', date: today })).json.session;
    list = (await jar.req('/api/so/sessions?date=' + today)).json.sessions;
    check('sesi ketiga terbuka bareng sesi 2', list.filter((s) => s.status === 'open').length === 2 && !!s3);
    // barang sama, tanggal sama, sesi BEDA -> tetap ditolak + warning
    // (id2 sudah diinput hari ini di sesi 2)
    r = await jar.j('/api/so', { itemId: id2, counted: 5, date: today, session_id: s3.id });
    check('barang sama beda sesi tanggal sama -> ditolak + warning sesi asal',
      r.status === 400 && /sudah diinput di SO tanggal ini \(sesi "SO RAK B"\)/.test(r.json.error || ''), JSON.stringify(r.json));
    const rec3 = (await jar.req('/api/so?session_id=' + s3.id)).json.records;
    check('sesi 3 tetap kosong', rec3.length === 0);
  } finally {
    server.kill();
  }
  console.log('\nHasil: ' + pass + ' PASS, ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
