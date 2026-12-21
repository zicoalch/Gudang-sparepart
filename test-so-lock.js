// Verifikasi jumlah SO terkunci (v62): edit/hapus catatan & sesi ditolak.
const fs = require('fs');
const { spawn } = require('child_process');
const BASE = 'http://localhost:3111';
const DB_PATH = '/tmp/so-lock-test.db';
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
    await jar.j('/api/setup', { password: 'uji12345', confirm: 'uji12345' });
    await jar.j('/api/login', { username: 'zico', password: 'uji12345' });
    const item = await jar.j('/api/items', { name: 'PART A', fd_code: 'FD-A1', stock: 5, unit: 'PCS' });
    const itemId = (item.json.item || item.json).id;
    const sess = await jar.j('/api/so/sessions', { date: today, title: 'SO UJI KUNCI' });
    const sid = sess.json.session && sess.json.session.id;
    const so = await jar.j('/api/so', { itemId, counted: 2, date: today, session_id: sid });
    check('SO barang A jumlah 2 tercatat', so.status === 200 || so.status === 201, JSON.stringify(so.json));
    const list = await jar.req('/api/so?session_id=' + sid);
    const rec = (list.json.records || [])[0];
    check('catatan SO terbaca jumlah 2', !!rec && rec.counted === 2, JSON.stringify(list.json).slice(0, 200));
    const edit = await jar.j('/api/so/' + rec.id + '/edit', { counted: 99 });
    check('edit jumlah SO ditolak 403', edit.status === 403, edit.status + ' ' + JSON.stringify(edit.json));
    const del = await jar.j('/api/so/' + rec.id + '/delete', {});
    check('hapus catatan SO tetap bisa (menu Hapus)', del.status === 200, del.status + ' ' + JSON.stringify(del.json));
    const list2 = await jar.req('/api/so?session_id=' + sid);
    check('catatan terhapus dari history', (list2.json.records || []).length === 0);
    await jar.j('/api/so', { itemId, counted: 2, date: today, session_id: sid });
    // stok masuk 4 sesudah SO: history SO tetap jumlah & stok sistem saat SO
    await jar.j('/api/items/' + itemId + '/adjust', { qty: 4, kind: 'in', note: 'Stok masuk' });
    const list3 = await jar.req('/api/so?session_id=' + sid);
    const rec3 = (list3.json.records || [])[0];
    check('stok masuk 4 tidak mengubah history SO', !!rec3 && rec3.counted === 2 && rec3.system_stock === 5, JSON.stringify(rec3));
    const adj = await jar.j('/api/so/' + rec3.id + '/adjust', {});
    check('Sesuaikan stok ditolak 403', adj.status === 403, adj.status + ' ' + JSON.stringify(adj.json));
    const delSess = await jar.j('/api/so/sessions/' + sid + '/delete', {});
    check('hapus sesi SO tetap bisa (menu Hapus)', delSess.status === 200, delSess.status + ' ' + JSON.stringify(delSess.json));
  } finally {
    server.kill();
  }
  console.log(pass + '/' + (pass + fail) + ' PASS');
  process.exit(fail ? 1 : 0);
})();
