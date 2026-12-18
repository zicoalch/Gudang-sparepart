// Verifikasi ekspor Excel format SAP MIGO — server uji terpisah
// (DB /tmp/sap-export-test.db, port 3117). TIDAK menyentuh database utama.
// Jalankan: node test-sap-export.js
const fs = require('fs');
const { spawn } = require('child_process');
const XLSX = require('xlsx');

const BASE = 'http://localhost:3117';
const DB_PATH = '/tmp/sap-export-test.db';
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
    const ct = r.headers.get('content-type') || '';
    if (ct.includes('application/json')) return { status: r.status, json: await r.json(), headers: r.headers };
    const ab = await r.arrayBuffer();
    return { status: r.status, headers: r.headers, buf: Buffer.from(ab) };
  }
  j(path, body, method = 'POST') {
    return this.req(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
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
  const server = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: Object.assign({}, process.env, { PORT: '3117', DB_PATH }),
    stdio: 'ignore',
  });
  try {
    if (!(await waitUp())) { console.log('FAIL server uji tidak jalan'); process.exit(1); }

    const anon = new Jar();
    let r = await anon.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    check('setup admin', r.status === 200 && r.json.ok);
    const admin = new Jar();
    r = await admin.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login admin', r.status === 200 && r.json.role === 'admin');
    r = await admin.j('/api/accounts', { username: 'budi', password: 'user1234', role: 'user' });
    const user = new Jar();
    r = await user.j('/api/login', { username: 'budi', password: 'user1234' });
    check('login user', r.status === 200 && r.json.role === 'user');

    r = await admin.j('/api/items', { name: 'SEPATU SAFETY', fd_code: 'FD014184', stock: 10, unit: 'PCS', rack: 'RAK 1', category: 'PERLENGKAPAN KERJA' });
    const id1 = r.json.id;
    r = await admin.j('/api/items', { name: 'SARUNG TANGAN', fd_code: 'FD014185', stock: 10, unit: 'PSG', rack: 'RAK 1', category: 'PERLENGKAPAN KERJA' });
    const id2 = r.json.id;
    check('buat 2 barang contoh', !!id1 && !!id2);

    r = await admin.j('/api/take', { itemId: id1, qty: 1, machine: 'PERLENGKAPAN KERJA', takenBy: 'DIDIK' });
    check('pengambilan 1', r.status === 200, JSON.stringify(r.json));
    r = await admin.j('/api/take', { itemId: id2, qty: 2, machine: 'PERLENGKAPAN KERJA', takenBy: 'DIDIK' });
    check('pengambilan 2', r.status === 200, JSON.stringify(r.json));

    r = await admin.req('/api/takes/recent');
    const date = r.json.takes[0].date;
    check('tanggal pengambilan terbaca', /^\d{4}-\d{2}-\d{2}$/.test(date), date);

    r = await user.req('/api/history/export-sap?date=' + date);
    check('User ditolak (Admin saja)', r.status === 403, 'status=' + r.status);
    r = await anon.req('/api/history/export-sap?date=' + date);
    check('anon ditolak', r.status === 401, 'status=' + r.status);

    r = await admin.req('/api/history/export-sap?date=' + date);
    check('ekspor SAP 200 + xlsx', r.status === 200 && (r.headers.get('content-type') || '').includes('spreadsheetml'), 'status=' + r.status);
    check('nama file sap-migo-<tanggal>.xlsx', (r.headers.get('content-disposition') || '').includes('sap-migo-' + date + '.xlsx'), r.headers.get('content-disposition'));

    const wb = XLSX.read(r.buf, { type: 'buffer' });
    check('sheet SAP + Info', wb.SheetNames.join(',') === 'SAP,Info', wb.SheetNames.join(','));
    const rows = XLSX.utils.sheet_to_json(wb.Sheets.SAP, { header: 1, defval: '' });
    check('header persis format SAP dua kolom Nama|Kode FD',
      JSON.stringify(rows[0]) === JSON.stringify(['Line', 'Nama', 'Kode FD', 'Qty in UnE', 'EUn', 'Plnt', 'SLoc', 'Order', 'Cost Center', 'G/L Account', 'Text', 'Recipient']),
      JSON.stringify(rows[0]));
    check('baris 1 nilai benar (EUn kosong, B217/B017/B2170, Order & G/L kosong)',
      JSON.stringify(rows[1]) === JSON.stringify([1, 'SEPATU SAFETY', 'FD014184', 1, '', 'B217', 'B017', '', 'B2170', '', 'PERLENGKAPAN KERJA', 'DIDIK']),
      JSON.stringify(rows[1]));
    check('baris 2 qty benar, EUn tetap kosong (bukan satuan PSG)',
      JSON.stringify(rows[2]) === JSON.stringify([2, 'SARUNG TANGAN', 'FD014185', 2, '', 'B217', 'B017', '', 'B2170', '', 'PERLENGKAPAN KERJA', 'DIDIK']),
      JSON.stringify(rows[2]));
    check('hanya 2 baris data', rows.length === 3, 'rows=' + rows.length);

    const info = XLSX.utils.sheet_to_json(wb.Sheets.Info, { header: 1, defval: '' });
    const flat = info.map((x) => x.join(' ')).join('\n');
    const [y, mo, d] = date.split('-');
    check('Info: A07/R10/201 + tanggal SAP', flat.includes('A07 Goods Issue') && flat.includes('R10 Other') && flat.includes('201 (GI for cost center)') && flat.includes(d + '.' + mo + '.' + y), flat.slice(0, 300));

    r = await admin.req('/api/history/export-sap?date=2020-01-01');
    const wb2 = XLSX.read(r.buf, { type: 'buffer' });
    const rows2 = XLSX.utils.sheet_to_json(wb2.Sheets.SAP, { header: 1, defval: '' });
    check('tanggal kosong = header saja, tetap valid', r.status === 200 && rows2.length === 1, 'rows=' + rows2.length);

    console.log('\nHasil: ' + pass + ' PASS, ' + fail + ' FAIL');
    process.exit(fail ? 1 : 0);
  } finally {
    server.kill();
  }
})();
