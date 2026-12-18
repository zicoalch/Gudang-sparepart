// Verifikasi History SO menampilkan SEMUA sesi tanpa filter tanggal (v60).
// Server uji terpisah (DB /tmp/so-history-all-test.db, port 3118).
// Jalankan: node test-so-history-all.js
const fs = require('fs');
const { spawn } = require('child_process');
const BASE = 'http://localhost:3118';
const DB_PATH = '/tmp/so-history-all-test.db';
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? ' — ' + extra : '')); }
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
  const server = spawn('node', ['server.js'], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '3118', DB_PATH }), stdio: 'ignore' });
  try {
    check('server uji naik', await waitUp());
    const jar = new Jar();
    await jar.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    let r = await jar.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login admin', r.status === 200 && r.json.role === 'admin');
    // sesi selesai di dua tanggal berbeda + satu sesi masih berjalan
    const sOld = (await jar.j('/api/so/sessions', { title: 'SO TAHUNAN LAMA', date: '2026-12-15' })).json.session;
    const sNew = (await jar.j('/api/so/sessions', { title: 'SO TAHUNAN BARU', date: '2026-12-18' })).json.session;
    const sOpen = (await jar.j('/api/so/sessions', { title: 'SO MASIH JALAN', date: '2026-12-18' })).json.session;
    check('tiga sesi dibuat', !!(sOld && sNew && sOpen));
    await jar.j('/api/so/sessions/' + sOld.id + '/close', {});
    await jar.j('/api/so/sessions/' + sNew.id + '/close', {});
    // History: all=1 -> sesi dari tanggal berbeda tampil sekaligus, terbaru di atas
    const all = (await jar.req('/api/so/sessions?all=1')).json.sessions;
    const closed = all.filter((s) => s.status === 'closed');
    check('all=1: dua sesi selesai beda tanggal tampil sekaligus',
      closed.length === 2 && closed.some((s) => s.date === '2026-12-15') && closed.some((s) => s.date === '2026-12-18'),
      JSON.stringify(closed.map((s) => [s.title, s.date])));
    check('all=1: terbaru di atas', closed[0].id === sNew.id && closed[1].id === sOld.id,
      JSON.stringify(closed.map((s) => s.title)));
    // perilaku lama tetap: filter per tanggal untuk daftar sesi berjalan
    const byDate = (await jar.req('/api/so/sessions?date=2026-12-15')).json.sessions;
    check('date= tetap memfilter satu tanggal',
      byDate.length === 1 && byDate[0].id === sOld.id, JSON.stringify(byDate.map((s) => s.title)));
    const today = (await jar.req('/api/so/sessions?date=2026-12-18')).json.sessions;
    check('sesi berjalan tetap tampil di tanggalnya',
      today.some((s) => s.id === sOpen.id && s.status === 'open'));
    // UI: History tidak lagi memakai tanggal terpilih
    const app = fs.readFileSync(__dirname + '/public/app.js', 'utf8');
    const loadSo = app.slice(app.indexOf('async function loadSo()'), app.indexOf('// ---------- riwayat'));
    check('UI History memuat all=1', loadSo.includes("/api/so/sessions?all=1"));
    check('UI History label semua sesi', loadSo.includes("'semua sesi'"));
    check('ekspor SO tetap mengikuti tanggal terpilih',
      app.includes("a.href = '/api/so/export?date=' + encodeURIComponent(date)"));
    const sw = fs.readFileSync(__dirname + '/public/sw.js', 'utf8');
    check('sw cache v60', sw.includes("const CACHE = 'gudang-sparepart-v60'"));
  } finally {
    server.kill();
  }
  console.log(`\n${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
