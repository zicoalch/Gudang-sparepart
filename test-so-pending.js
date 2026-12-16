// Verifikasi daftar "belum di-SO tanggal ini (semua sesi)" + progres (v53).
// Server uji terpisah (DB /tmp/so-pending-test.db, port 3111). Jalankan: node test-so-pending.js
const fs = require('fs');
const { spawn } = require('child_process');
const BASE = 'http://localhost:3111';
const DB_PATH = '/tmp/so-pending-test.db';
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
  const server = spawn('node', ['server.js'], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '3111', DB_PATH }), stdio: 'ignore' });
  const today = todayStr();
  try {
    check('server uji naik', await waitUp());
    const jar = new Jar();
    await jar.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    let r = await jar.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login admin', r.status === 200 && r.json.role === 'admin');
    const mk = async (name, fd, rack) => (await jar.j('/api/items', { name, fd_code: fd, stock: 5, unit: 'PCS', rack })).json;
    const a = await mk('PENDING A', 'FD-PA', 'A1');
    const b = await mk('PENDING B', 'FD-PB', 'A1');
    const c = await mk('PENDING C', 'FD-PC', 'B2');
    const idA = (a.item || a).id, idB = (b.item || b).id, idC = (c.item || c).id;
    check('3 barang dibuat', !!(idA && idB && idC), JSON.stringify([a, b, c]));
    // awal: semua belum SO
    r = await jar.req('/api/so/pending?date=' + today);
    check('awal pending 3/3', r.json.totalItems === 3 && r.json.doneCount === 0 && r.json.pendingCount === 3 && r.json.items.length === 3, JSON.stringify(r.json));
    check('rak terhitung', JSON.stringify(r.json.racks) === JSON.stringify([{ rack: 'A1', c: 2 }, { rack: 'B2', c: 1 }]), JSON.stringify(r.json.racks));
    // SO barang A di sesi 1, B di sesi 2 (tanggal sama)
    const s1 = (await jar.j('/api/so/sessions', { title: 'SO SATU', date: today })).json.session;
    const s2 = (await jar.j('/api/so/sessions', { title: 'SO DUA', date: today })).json.session;
    await jar.j('/api/so', { itemId: idA, counted: 5, date: today, session_id: s1.id });
    await jar.j('/api/so', { itemId: idB, counted: 4, date: today, session_id: s2.id });
    r = await jar.req('/api/so/pending?date=' + today);
    check('sesudah 2 sesi: done 2 pending 1 (C)', r.json.doneCount === 2 && r.json.pendingCount === 1
      && r.json.items.length === 1 && r.json.items[0].id === idC, JSON.stringify(r.json));
    // saring rak A1 -> kosong; cari FD-PC -> ketemu
    r = await jar.req('/api/so/pending?date=' + today + '&rack=A1');
    check('saring rak A1 kosong', r.json.filtered === 0 && r.json.items.length === 0, JSON.stringify(r.json));
    r = await jar.req('/api/so/pending?date=' + today + '&search=FD-PC');
    check('cari kode ketemu C', r.json.filtered === 1 && r.json.items[0].fd_code === 'FD-PC', JSON.stringify(r.json));
    // tanggal lain: semua belum SO lagi
    r = await jar.req('/api/so/pending?date=2020-01-01');
    check('tanggal lain pending 3', r.json.doneCount === 0 && r.json.pendingCount === 3, JSON.stringify(r.json));
  } finally {
    server.kill();
  }
  console.log('\nHasil: ' + pass + ' PASS, ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
