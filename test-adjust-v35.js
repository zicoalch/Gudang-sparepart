// Tes v35 Atur stok: tanggal back-date pada penyesuaian, ubah & hapus
// catatan penyesuaian dari kartu stok, penolakan tanggal masa depan,
// penolakan ubah/hapus catatan sistem (Pengambilan), dan penolakan
// hapus/ubah yang membuat stok minus.
// Jalankan: node test-adjust-v35.js
const fs = require('fs');
const { spawn } = require('child_process');

const DB = '/tmp/adjust-v35.db';
const PORT = 3115;
const BASE = 'http://127.0.0.1:' + PORT;
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : ''));
  if (!cond) failures++;
}

function boot() {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname, env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH: DB }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));
  return srv;
}
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/auth/status'); if (r.status) return; } catch (e) { /* belum */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server tidak naik');
}
let cookie = '';
async function api(method, path, body) {
  const r = await fetch(BASE + path, {
    method, headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j };
}
function todayWIB() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}
function shiftDate(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

(async () => {
  try { fs.unlinkSync(DB); } catch (e) { /* belum ada */ }
  const srv = boot();
  try {
    await waitUp();
    let r = await api('POST', '/api/setup', { password: 'test1234' });
    check('setup admin', r.status === 200, JSON.stringify(r.j));
    r = await api('POST', '/api/login', { username: 'zico', password: 'test1234' });
    check('login admin', r.status === 200, JSON.stringify(r.j));

    const today = todayWIB();
    const yesterday = shiftDate(today, -1);
    const tomorrow = shiftDate(today, 1);

    // barang stok awal 100
    r = await api('POST', '/api/items', { name: 'BEARING 6204', fd_code: 'FD-V35', stock: 100, unit: 'PCS' });
    check('buat barang', r.status === 200, JSON.stringify(r.j));
    const itemId = r.j.id;

    // 1) adjust masuk back-date kemarin
    r = await api('POST', '/api/items/' + itemId + '/adjust', { qty: 20, kind: 'in', note: 'opname', date: yesterday });
    check('adjust back-date diterima', r.status === 200 && r.j.balance === 120, JSON.stringify(r.j));

    // kartu stok: baris kemarin ada, editable true, note uppercase
    r = await api('GET', '/api/items/' + itemId);
    const card = r.j.card;
    const yDay = card.find((d) => d.date === yesterday);
    check('kartu stok punya grup kemarin', !!yDay, JSON.stringify(card.map((d) => d.date)));
    const adjRow = yDay && yDay.rows[0];
    check('baris penyesuaian editable + note OPNAME', adjRow && adjRow.editable === true && adjRow.note === 'OPNAME', JSON.stringify(adjRow));
    const awalRow = (card.find((d) => d.date === today) || { rows: [] }).rows.find((m) => m.note === 'Stok awal');
    check('baris Stok awal tidak editable', awalRow && awalRow.editable === false, JSON.stringify(awalRow));

    // 2) tanggal masa depan ditolak
    r = await api('POST', '/api/items/' + itemId + '/adjust', { qty: 5, kind: 'in', note: '', date: tomorrow });
    check('adjust tanggal masa depan ditolak', r.status === 400, JSON.stringify(r.j));

    // 3) ubah catatan: qty 20 -> 35, tanggal kemarin -> 2 hari lalu
    const twoAgo = shiftDate(today, -2);
    r = await api('PUT', '/api/moves/' + adjRow.id, { qty: 35, kind: 'in', note: 'opname ulang', date: twoAgo });
    check('ubah penyesuaian (qty+tanggal)', r.status === 200 && r.j.balance === 135, JSON.stringify(r.j));
    r = await api('GET', '/api/items/' + itemId);
    const moved = (r.j.card.find((d) => d.date === twoAgo) || { rows: [] }).rows[0];
    check('baris pindah ke 2 hari lalu, qty 35', moved && moved.qty === 35 && moved.note === 'OPNAME ULANG', JSON.stringify(moved));

    // 4) ubah jenis Masuk -> Keluar qty 10: efek +35 -> -10, stok 135 -> 90
    r = await api('PUT', '/api/moves/' + adjRow.id, { qty: 10, kind: 'out', note: 'koreksi', date: twoAgo });
    check('ubah jenis ke Keluar', r.status === 200 && r.j.balance === 90, JSON.stringify(r.j));

    // 5) pengambilan biasa lalu coba ubah lewat endpoint moves -> ditolak
    r = await api('POST', '/api/take', { itemId, qty: 5, machine: 'M1', takenBy: 'BUDI', date: today });
    check('pengambilan biasa', r.status === 200 && r.j.balance === 85, JSON.stringify(r.j));
    r = await api('GET', '/api/takes/recent');
    const takeId = r.j.takes[0].id;
    r = await api('PUT', '/api/moves/' + takeId, { qty: 1, kind: 'out', note: 'x', date: today });
    check('ubah catatan Pengambilan via moves ditolak', r.status === 400, JSON.stringify(r.j));
    r = await api('DELETE', '/api/moves/' + takeId);
    check('hapus catatan Pengambilan via moves ditolak', r.status === 400, JSON.stringify(r.j));

    // 6) hapus penyesuaian Keluar 10 -> stok kembali +10 = 95
    r = await api('DELETE', '/api/moves/' + adjRow.id);
    check('hapus penyesuaian', r.status === 200 && r.j.balance === 95, JSON.stringify(r.j));

    // 7) hapus yang membuat minus ditolak: adjust masuk 50 (stok 145),
    //    ambil 140 (stok 5), hapus adjust masuk 50 -> minus, harus ditolak
    r = await api('POST', '/api/items/' + itemId + '/adjust', { qty: 50, kind: 'in', note: 'masuk besar', date: today });
    check('adjust masuk 50', r.status === 200 && r.j.balance === 145, JSON.stringify(r.j));
    r = await api('GET', '/api/items/' + itemId);
    const bigRow = (r.j.card.find((d) => d.date === today) || { rows: [] }).rows.find((m) => m.note === 'MASUK BESAR');
    r = await api('POST', '/api/take', { itemId, qty: 140, machine: 'M1', takenBy: 'BUDI', date: today });
    check('ambil 140', r.status === 200 && r.j.balance === 5, JSON.stringify(r.j));
    r = await api('DELETE', '/api/moves/' + bigRow.id);
    check('hapus penyesuaian yang membuat minus ditolak', r.status === 400, JSON.stringify(r.j));
    r = await api('PUT', '/api/moves/' + bigRow.id, { qty: 200, kind: 'out', note: 'balik', date: today });
    check('ubah penyesuaian yang membuat minus ditolak', r.status === 400, JSON.stringify(r.j));

    // 8) tanpa tanggal = hari ini (perilaku lama tetap)
    r = await api('POST', '/api/items/' + itemId + '/adjust', { qty: 5, kind: 'in', note: '' });
    check('adjust tanpa tanggal = hari ini', r.status === 200 && r.j.balance === 10, JSON.stringify(r.j));
    r = await api('GET', '/api/items/' + itemId);
    const defRow = (r.j.card.find((d) => d.date === today) || { rows: [] }).rows.find((m) => m.note === 'Stok masuk');
    check('baris default Stok masuk di grup hari ini', !!defRow, JSON.stringify(defRow));
  } finally {
    srv.kill();
  }
  console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
