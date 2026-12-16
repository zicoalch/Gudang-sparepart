// Verifikasi menu per rak di Inventaris (v54).
// Server uji terpisah (DB /tmp/inv-rack-test.db, port 3112). Jalankan: node test-inv-rack.js
const fs = require('fs');
const { spawn } = require('child_process');
const BASE = 'http://localhost:3112';
const DB_PATH = '/tmp/inv-rack-test.db';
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
  const server = spawn('node', ['server.js'], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '3112', DB_PATH }), stdio: 'ignore' });
  const today = todayStr();
  try {
    check('server uji naik', await waitUp());
    const jar = new Jar();
    await jar.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    let r = await jar.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login admin', r.status === 200 && r.json.role === 'admin');
    const mk = async (name, fd, rack, shelf) => (await jar.j('/api/items', { name, fd_code: fd, stock: 5, unit: 'PCS', rack, shelf })).json;
    await mk('RAKTEST B', 'FD-RB', 'A1', '2');
    await mk('RAKTEST A', 'FD-RA', 'A1', '1');
    await mk('RAKTEST C', 'FD-RC', 'B2', '1');
    await mk('RAKTEST D', 'FD-RD', '', '');
    r = await jar.req('/api/items');
    check('semua 4 + daftar rak', r.json.total === 4 && JSON.stringify(r.json.racks) === JSON.stringify([{rack:'-',c:1},{rack:'A1',c:2},{rack:'B2',c:1}]), JSON.stringify(r.json.racks));
    r = await jar.req('/api/items?rack=A1');
    check('rak A1 isi 2 urut shaf', r.json.total === 2 && r.json.items[0].fd_code === 'FD-RA' && r.json.items[1].fd_code === 'FD-RB', JSON.stringify(r.json.items.map(i=>i.fd_code)));
    r = await jar.req('/api/items?rack=-');
    check('rak kosong = -', r.json.total === 1 && r.json.items[0].fd_code === 'FD-RD', JSON.stringify(r.json.total));
    r = await jar.req('/api/items?rack=A1&search=RAKTEST B');
    check('rak + cari gabung', r.json.total === 1 && r.json.items[0].fd_code === 'FD-RB', JSON.stringify(r.json.total));
  } finally {
    server.kill();
  }
  console.log('\nHasil: ' + pass + ' PASS, ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
