// Tes v33 Backup Lengkap (ZIP + foto): endpoint /api/admin/backup-zip
// menghasilkan ZIP berisi gudang.db (snapshot VACUUM INTO), foto/ per file,
// foto-pengembalian/, data.xlsx, README.txt. Jalankan: node test-backup-zip-v33.js
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const Jimp = require('jimp');
const XLSX = require('xlsx');

const DB = '/tmp/backup-zip-v33.db';
const PORT = 3198;
const BASE = 'http://127.0.0.1:' + PORT;
const ZIP_PATH = '/tmp/backup-v33-test.zip';
const OUT_DIR = '/tmp/backup-v33-out';
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : ''));
  if (!cond) failures++;
}

async function makePhoto(color, w, h) {
  const img = new Jimp(w || 120, h || 90, color);
  const buf = await img.getBufferAsync(Jimp.MIME_JPEG);
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}
function photoBytes(dataUri) {
  return Buffer.from(dataUri.split(',')[1], 'base64');
}
const PHOTO_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeJar() {
  let cookie = '';
  async function req(p, opts) {
    opts = opts || {};
    const r = await fetch(BASE + p, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'Content-Type': 'application/json', Cookie: cookie }, opts.headers || {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const setc = r.headers.get('set-cookie');
    if (setc) cookie = setc.split(';')[0];
    let json = null;
    try { json = await r.clone().json(); } catch (_) {}
    return { status: r.status, json, res: r };
  }
  return { req };
}

async function main() {
  for (const suf of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + suf); } catch (_) {} }
  try { fs.unlinkSync(ZIP_PATH); } catch (_) {}
  fs.rmSync(OUT_DIR, { recursive: true, force: true });

  const photoRed = await makePhoto(0xff0000ff);
  const photoGreen = await makePhoto(0x00ff00ff);
  const photoBlue = await makePhoto(0x0000ffff);
  const photoYellow = await makePhoto(0xffff00ff);

  const { spawn } = require('child_process');
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname, env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH: DB }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvLog = '';
  srv.stdout.on('data', (d) => { srvLog += d; });
  srv.stderr.on('data', (d) => { srvLog += d; });
  const cleanup = () => { try { srv.kill('SIGTERM'); } catch (_) {} };
  process.on('exit', cleanup);

  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    try { const r = await fetch(BASE + '/api/status'); up = r.ok; } catch (_) {}
    if (!up) await new Promise((r) => setTimeout(r, 250));
  }
  check('server boot', up, up ? '' : srvLog.slice(-500));
  if (!up) { cleanup(); process.exit(1); }

  const admin = makeJar();
  const user = makeJar();
  await admin.req('/api/setup', { method: 'POST', body: { password: 'test1234', confirm: 'test1234' } });
  const login = await admin.req('/api/login', { method: 'POST', body: { username: 'zico', password: 'test1234' } });
  check('login admin', login.status === 200, 'status ' + login.status);

  const mkUser = await admin.req('/api/accounts', { method: 'POST', body: { username: 'budi', password: 'budi1234', role: 'user' } });
  check('buat akun user', mkUser.status === 200, JSON.stringify(mkUser.json));
  const loginUser = await user.req('/api/login', { method: 'POST', body: { username: 'budi', password: 'budi1234' } });
  check('login user', loginUser.status === 200, 'status ' + loginUser.status);

  // --- data uji: 3 barang (2+1+1 foto), 1 pengambilan, 1 pinjaman + foto kembali ---
  const it1 = await admin.req('/api/items', { method: 'POST', body: { name: 'BEARING 6204', fd_code: 'FD001', stock: 10, unit: 'PCS', photos: [{ data: photoRed }, { data: photoGreen }] } });
  check('barang 1 (FD001, 2 foto)', it1.status === 200, JSON.stringify(it1.json));
  const it2 = await admin.req('/api/items', { method: 'POST', body: { name: 'SEAL OLI', fd_code: 'FD 002/x', stock: 5, unit: 'PCS', photos: [{ data: photoBlue }] } });
  check('barang 2 (kode FD aneh, 1 foto)', it2.status === 200, JSON.stringify(it2.json));
  const it3 = await admin.req('/api/items', { method: 'POST', body: { name: 'MUR TANPA KODE', stock: 7, unit: 'PCS', photos: [{ data: photoYellow }] } });
  check('barang 3 (tanpa kode FD, 1 foto)', it3.status === 200, JSON.stringify(it3.json));

  const take = await admin.req('/api/take', { method: 'POST', body: { itemId: it1.json.id, qty: 2, machine: 'BLOWMOULD', takenBy: 'Davin' } });
  check('pengambilan tercatat', take.status === 200, JSON.stringify(take.json));

  const tool = await admin.req('/api/tools', { method: 'POST', body: { name: 'KUNCI PAS 14' } });
  check('buat tool', tool.status === 200, JSON.stringify(tool.json));
  const loan = await admin.req('/api/loans', { method: 'POST', body: { toolId: tool.json.tool.id, qty: 1, borrower: 'Budi' } });
  check('pinjam tool', loan.status === 200 && loan.json.loan, JSON.stringify(loan.json));
  const loanId = loan.json.loan.id;
  const ret = await admin.req('/api/loans/' + loanId + '/return', { method: 'POST', body: { photo: PHOTO_PNG } });
  check('kembalikan tool + foto', ret.status === 200, JSON.stringify(ret.json));

  // --- unduh backup ZIP sebagai Admin ---
  const dl = await admin.req('/api/admin/backup-zip');
  check('backup-zip 200', dl.status === 200, 'status ' + dl.status);
  const ct = dl.res.headers.get('content-type') || '';
  check('content-type zip', ct.includes('application/zip'), ct);
  const cd = dl.res.headers.get('content-disposition') || '';
  check('nama file backup-gudang-lengkap-*.zip', /backup-gudang-lengkap-\d{4}-\d{2}-\d{2}\.zip/.test(cd), cd);
  const zipBuf = Buffer.from(await dl.res.arrayBuffer());
  check('ZIP tidak kosong', zipBuf.length > 1000, 'ukuran=' + zipBuf.length);
  fs.writeFileSync(ZIP_PATH, zipBuf);

  // ZIP harus lolos unzip standar (termasuk verifikasi CRC)
  let unzipTestOk = false;
  try {
    execSync('unzip -t ' + ZIP_PATH, { stdio: 'pipe' });
    unzipTestOk = true;
  } catch (e) { unzipTestOk = false; }
  check('unzip -t lolos (CRC valid)', unzipTestOk);
  execSync('unzip -o -q ' + ZIP_PATH + ' -d ' + OUT_DIR);

  const list = execSync('find ' + OUT_DIR + ' -type f | sort').toString().trim().split('\n')
    .map((p) => path.relative(OUT_DIR, p));
  const has = (name) => list.includes(name);
  check('ZIP berisi gudang.db', has('gudang.db'), list.join(', '));
  check('ZIP berisi data.xlsx', has('data.xlsx'));
  check('ZIP berisi README.txt', has('README.txt'));
  check('foto FD001-1.jpg ada', has('foto/FD001-1.jpg'));
  check('foto FD001-2.jpg ada', has('foto/FD001-2.jpg'));
  check('foto kode aneh tersanitasi FD-002-X-1.jpg', has('foto/FD-002-X-1.jpg'), list.join(', '));
  check('foto tanpa kode FD -> barang-<id>-1.jpg', has('foto/barang-' + it3.json.id + '-1.jpg'));
  check('foto pengembalian pinjaman-alat-' + loanId + '.png', has('foto-pengembalian/pinjaman-alat-' + loanId + '.png'));
  check('total file foto barang = 4', list.filter((f) => f.startsWith('foto/')).length === 4);

  // isi file foto harus persis byte foto yang diunggah
  const eq = (file, dataUri) => fs.readFileSync(path.join(OUT_DIR, file)).equals(photoBytes(dataUri));
  check('byte FD001-1 = foto merah', eq('foto/FD001-1.jpg', photoRed));
  check('byte FD001-2 = foto hijau', eq('foto/FD001-2.jpg', photoGreen));
  check('byte FD-002-X-1 = foto biru', eq('foto/FD-002-X-1.jpg', photoBlue));
  check('byte barang-' + it3.json.id + '-1 = foto kuning', eq('foto/barang-' + it3.json.id + '-1.jpg', photoYellow));
  check('byte foto pengembalian = PNG uji', eq('foto-pengembalian/pinjaman-alat-' + loanId + '.png', PHOTO_PNG));

  // gudang.db harus bisa dibuka mandiri dan isinya lengkap
  const snap = new DatabaseSync(path.join(OUT_DIR, 'gudang.db'), { readOnly: true });
  const integrity = snap.prepare('PRAGMA integrity_check').get();
  check('snapshot DB integrity ok', Object.values(integrity)[0] === 'ok', JSON.stringify(integrity));
  check('snapshot: 3 barang', snap.prepare('SELECT COUNT(*) c FROM items').get().c === 3);
  check('snapshot: 4 foto', snap.prepare('SELECT COUNT(*) c FROM item_photos').get().c === 4);
  check('snapshot: 4 riwayat (3 stok awal + 1 pengambilan)', snap.prepare('SELECT COUNT(*) c FROM moves').get().c === 4);
  check('snapshot: pengambilan keluar qty 2 ada', snap.prepare("SELECT COUNT(*) c FROM moves WHERE kind = 'out' AND qty = 2").get().c === 1);
  const snapLoan = snap.prepare('SELECT return_photo FROM loans WHERE id = ?').get(loanId);
  check('snapshot: foto pengembalian tersimpan', !!snapLoan && snapLoan.return_photo === PHOTO_PNG);
  snap.close();

  // data.xlsx harus bisa dibaca dan sheetnya lengkap
  const wb = XLSX.readFile(path.join(OUT_DIR, 'data.xlsx'));
  check('data.xlsx sheet Barang + Foto Barang + Riwayat',
    wb.SheetNames.includes('Barang') && wb.SheetNames.includes('Foto Barang') && wb.SheetNames.includes('Riwayat'),
    wb.SheetNames.join(', '));

  // README: hitungan benar + petunjuk restore
  const readme = fs.readFileSync(path.join(OUT_DIR, 'README.txt'), 'utf8');
  check('README hitungan barang 3', readme.includes('- Barang: 3'), readme.slice(0, 400));
  check('README hitungan foto 4', readme.includes('- Foto barang: 4'));
  check('README hitungan riwayat 4', readme.includes('- Riwayat keluar/masuk: 4'));
  check('README petunjuk restore via Jarvis', readme.includes('Kirim file ZIP ini ke Jarvis'));

  // --- otorisasi ---
  const asUser = await user.req('/api/admin/backup-zip');
  check('User ditolak 403', asUser.status === 403, 'status ' + asUser.status);
  const anon = await fetch(BASE + '/api/admin/backup-zip');
  check('tanpa login ditolak 401', anon.status === 401, 'status ' + anon.status);

  // endpoint Excel lama tetap bekerja
  const old = await admin.req('/api/admin/backup');
  check('backup Excel lama tetap 200', old.status === 200, 'status ' + old.status);

  cleanup();
  console.log(failures === 0 ? '\nSEMUA LULUS' : '\n' + failures + ' GAGAL');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('ERROR', e); process.exit(1); });
