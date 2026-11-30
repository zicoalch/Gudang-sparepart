// Verifikasi endpoint sekali pakai reset + backup + halaman tersembunyi
// /reset-sekali.html — server uji terpisah (DB /tmp/reset-once-test.db,
// port 3120). TIDAK menyentuh database utama.
// Jalankan: node test-reset-once.js
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const XLSX = require('xlsx');

const PORT = 3120 + (process.pid % 50);
const BASE = 'http://localhost:' + PORT;
const DB_PATH = '/tmp/reset-once-test-' + process.pid + '.db';
const PY = '/home/hatch/workspace/airdrop-agent/.venv/bin/python';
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
    return { status: r.status, text: Buffer.from(ab).toString('utf8'), headers: r.headers, buf: Buffer.from(ab) };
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

const PHOTO_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

(async () => {
  for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) { try { fs.unlinkSync(f); } catch (_) {} }
  const server = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH }),
    stdio: 'ignore',
  });
  try {
    if (!(await waitUp())) { console.log('FAIL server uji tidak jalan'); process.exit(1); }

    console.log('== 0. Halaman tersembunyi TIDAK ditautkan dari UI aplikasi ==');
    const idxHtml = fs.readFileSync('public/index.html', 'utf8');
    const appJs = fs.readFileSync('public/app.js', 'utf8');
    check('index.html tidak menyebut reset-sekali', !idxHtml.includes('reset-sekali'));
    check('app.js tidak menyebut reset-sekali', !appJs.includes('reset-sekali'));
    check('tidak ada sisa tombol reset di app/index', !/btn-download-backup|btn-reset-|admin-reset-card|loadResetStats/.test(idxHtml + appJs));
    check('tidak ada sisa route reset-all', !fs.readFileSync('server.js', 'utf8').includes('reset-all'));

    console.log('== 1. Setup & login Admin + User ==');
    const anon = new Jar();
    let r = await anon.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    check('setup admin zico', r.status === 200 && r.json.ok, JSON.stringify(r.json));
    const admin = new Jar();
    r = await admin.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login zico (admin)', r.status === 200 && r.json.role === 'admin');
    r = await admin.j('/api/accounts', { username: 'budi', password: 'user1234', role: 'user' });
    check('buat akun User budi', r.status === 200 && !!r.json.id, JSON.stringify(r.json).slice(0, 150));
    const user = new Jar();
    r = await user.j('/api/login', { username: 'budi', password: 'user1234' });
    check('login budi (user)', r.status === 200 && r.json.role === 'user');

    console.log('== 2. Seed data ==');
    r = await admin.j('/api/items', { name: 'BAUT M6', fd_code: 'FD000001', stock: 10, unit: 'PCS', rack: 'RAK 1', shelf: 'A.1', jolly_box: '1', category: 'BAUT', photo: PHOTO_1X1 });
    const idA = r.json && r.json.id;
    check('buat barang 1 (+foto)', r.status === 200 && !!idA, JSON.stringify(r.json).slice(0, 200));
    r = await admin.j('/api/items', { name: 'MUR M6', fd_code: 'FD000002', stock: 5, unit: 'PCS', rack: 'RAK 1', shelf: 'A.2', jolly_box: '1', category: 'BAUT' });
    const idB = r.json && r.json.id;
    check('buat barang 2', r.status === 200 && !!idB);
    r = await admin.j('/api/take', { itemId: idA, qty: 2, machine: 'BLOWMOULD', takenBy: 'Davin' });
    check('ambil 2 BAUT M6', r.status === 200 && r.json.ok, JSON.stringify(r.json).slice(0, 150));
    r = await admin.j('/api/tools', { name: 'KUNCI PAS 14' });
    const toolId = r.json && (r.json.tool && r.json.tool.id || r.json.id);
    check('buat tool', r.status === 200 && !!toolId, JSON.stringify(r.json).slice(0, 150));
    r = await admin.j('/api/loans', { toolId, qty: 1, borrower: 'Budi' });
    check('pinjam tool', r.status === 200 && r.json.ok, JSON.stringify(r.json).slice(0, 150));
    r = await admin.j('/api/supplier-loans', { itemId: idB, qty: 1, supplier: 'PT Maju', purpose: 'contoh' });
    check('pinjaman supplier', r.status === 200 && r.json.ok, JSON.stringify(r.json).slice(0, 150));
    r = await admin.j('/api/so/sessions', { title: 'SO TEST' });
    const soSession = r.json && r.json.session && r.json.session.id;
    check('buat sesi SO', r.status === 200 && !!soSession, JSON.stringify(r.json).slice(0, 150));
    r = await admin.j('/api/so', { itemId: idA, counted: 8 });
    check('catatan SO', r.status === 200 && r.json.ok, JSON.stringify(r.json).slice(0, 150));
    r = await admin.req('/api/stats');
    // pembuatan barang dengan stok awal ikut mencatat moves kind='in'
    // (2 barang = 2 moves) + 1 ambil + 1 pinjaman supplier = 4 moves
    check('stats sebelum reset: 2 barang, 4 riwayat, dst',
      r.json.items === 2 && r.json.moves === 4 && r.json.loans === 1 && r.json.supplierLoans === 1 && r.json.soRecords === 1 && r.json.tools === 1,
      JSON.stringify(r.json));

    console.log('== 3. Guard auth/role ==');
    r = await anon.j('/api/admin/reset-once', { confirm: 'HAPUS SEMUA' });
    check('reset-once tanpa login -> 401', r.status === 401, 'status=' + r.status);
    r = await user.j('/api/admin/reset-once', { confirm: 'HAPUS SEMUA' });
    check('reset-once sebagai User -> 403', r.status === 403, 'status=' + r.status);
    r = await user.req('/api/admin/backup');
    check('backup sebagai User -> 403', r.status === 403, 'status=' + r.status);
    r = await anon.req('/api/admin/backup');
    check('backup tanpa login -> 401', r.status === 401, 'status=' + r.status);
    r = await admin.j('/api/admin/reset-all', { confirm: 'HAPUS SEMUA' });
    check('route lama reset-all -> 404', r.status === 404, 'status=' + r.status);

    console.log('== 4. Backup Excel (Admin) ==');
    r = await admin.req('/api/admin/backup');
    check('backup 200 + xlsx', r.status === 200 && (r.headers.get('content-type') || '').includes('spreadsheetml'), 'status=' + r.status);
    const wb = XLSX.read(r.buf, { type: 'buffer' });
    check('backup punya 6 sheet', JSON.stringify(wb.SheetNames) === JSON.stringify(['Barang', 'Riwayat', 'Pinjaman Alat', 'Pinjaman Supplier', 'Stock Opname', 'Tools']), JSON.stringify(wb.SheetNames));
    const rows = (name) => XLSX.utils.sheet_to_json(wb.Sheets[name]).length;
    check('sheet Barang 2 baris', rows('Barang') === 2, 'n=' + rows('Barang'));
    check("sheet Riwayat 4 baris", rows("Riwayat") === 4, 'n=' + rows('Riwayat'));
    check('sheet Pinjaman Alat 1 baris', rows('Pinjaman Alat') === 1);
    check('sheet Pinjaman Supplier 1 baris', rows('Pinjaman Supplier') === 1);
    check('sheet Stock Opname 1 baris', rows('Stock Opname') === 1);
    check('sheet Tools 1 baris', rows('Tools') === 1);
    check('backup Barang berisi foto data URI', (XLSX.utils.sheet_to_json(wb.Sheets['Barang'])[0]['Foto (data URI)'] || '').startsWith('data:image/png'));

    console.log('== 5. Confirm salah -> 400, data utuh ==');
    r = await admin.j('/api/admin/reset-once', { confirm: 'hapus semua' });
    check('confirm salah -> 400', r.status === 400, 'status=' + r.status);
    r = await admin.req('/api/stats');
    check('data utuh setelah 400', r.json.items === 2 && r.json.moves === 4);

    console.log('== 6. UI halaman reset-sekali (Playwright) ==');
    const ui = spawnSync(PY, ['test-reset-once-ui.py', BASE, admin.cookie], { cwd: __dirname, encoding: 'utf8', timeout: 120000 });
    console.log(ui.stdout || '');
    if (ui.stderr) console.log('UI stderr: ' + ui.stderr.slice(0, 2000));
    check('Playwright UI reset-sekali lolos', ui.status === 0, 'exit=' + ui.status);

    console.log('== 7. Sesudah reset (via UI) ==');
    r = await admin.req('/api/stats');
    check('stats sesudah reset: semua 0', r.json.items === 0 && r.json.units === 0 && r.json.moves === 0 && r.json.loans === 0 && r.json.supplierLoans === 0 && r.json.soRecords === 0 && r.json.tools === 0, JSON.stringify(r.json));
    r = await admin.req('/api/me');
    check('Admin tetap login sesudah reset', r.status === 200 && r.json.role === 'admin', JSON.stringify(r.json));
    r = await admin.req('/api/accounts');
    check('akun tetap 2 (zico + budi)', r.status === 200 && r.json.accounts && r.json.accounts.length === 2, JSON.stringify(r.json).slice(0, 200));
    const user2 = new Jar();
    r = await user2.j('/api/login', { username: 'budi', password: 'user1234' });
    check('User budi masih bisa login', r.status === 200 && r.json.role === 'user');
    r = await admin.req('/api/settings');
    check('settings masih bisa dibaca', r.status === 200);
    r = await admin.j('/api/admin/reset-once', { confirm: 'HAPUS SEMUA' });
    check('reset kedua idempotent (semua 0)', r.status === 200 && r.json.deleted && r.json.deleted.items === 0 && r.json.deleted.moves === 0, JSON.stringify(r.json));
    r = await admin.req('/api/stats');
    check('stats tetap 0 setelah reset kedua', r.json.items === 0);

    console.log('\nHASIL: ' + pass + ' PASS, ' + fail + ' FAIL');
    process.exit(fail ? 1 : 0);
  } finally {
    server.kill();
  }
})();
