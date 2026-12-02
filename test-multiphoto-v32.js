// Tes v32 multi-foto: DB skema lama (v31) -> boot server baru -> migrasi +
// CRUD foto + cari foto + cascade. Jalankan: node test-multiphoto-v32.js
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const Jimp = require('jimp');

const DB = '/tmp/old-v31-multiphoto.db';
const PORT = 3199;
const BASE = 'http://127.0.0.1:' + PORT;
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

async function main() {
  for (const suf of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + suf); } catch (_) {} }
  const photoA = await makePhoto(0xff0000ff); // merah
  const photoB = await makePhoto(0x00ff00ff); // hijau
  const photoC = await makePhoto(0x0000ffff); // biru
  const photoD = await makePhoto(0xffff00ff); // kuning

  // --- DB skema lama v31: hanya tabel items bentuk lama + 2 barang ---
  const old = new DatabaseSync(DB);
  old.exec(`CREATE TABLE items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, barcode TEXT DEFAULT '',
    fd_code TEXT DEFAULT '', stock REAL NOT NULL DEFAULT 0, rack TEXT DEFAULT '',
    unit TEXT DEFAULT 'PCS', shelf TEXT DEFAULT '', jolly_box TEXT DEFAULT '',
    category TEXT DEFAULT '', notes TEXT DEFAULT '', photo TEXT DEFAULT '',
    photo_hash TEXT DEFAULT '', photo_hist TEXT DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  const now = new Date().toISOString();
  old.prepare('INSERT INTO items (name, fd_code, stock, rack, unit, category, photo, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('BEARING LAMA', 'FD001', 10, 'A1', 'PCS', 'MESIN', photoA, now, now);
  old.prepare('INSERT INTO items (name, fd_code, stock, rack, unit, category, photo, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('SEAL TANPA FOTO', 'FD002', 3, 'A2', 'PCS', 'MESIN', '', now, now);
  old.close();

  // --- boot server baru di atas DB lama ---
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
  check('server boot di DB lama', up, up ? '' : srvLog.slice(-500));
  if (!up) { cleanup(); process.exit(1); }

  let cookie = '';
  async function api(path, opts) {
    opts = opts || {};
    const r = await fetch(BASE + path, {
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

  await api('/api/setup', { method: 'POST', body: { password: 'test1234', confirm: 'test1234' } });
  const login = await api('/api/login', { method: 'POST', body: { username: 'zico', password: 'test1234' } });
  check('login admin', login.status === 200, 'status ' + login.status);

  // migrasi: foto lama jadi foto pertama
  const d1 = await api('/api/items/1');
  check('migrasi: detail punya 1 foto', d1.json && d1.json.item.photos && d1.json.item.photos.length === 1, JSON.stringify(d1.json && d1.json.item.photos));
  check('migrasi: photoCount=1', d1.json && d1.json.item.photoCount === 1);
  check('migrasi: foto utama tetap ada', !!(d1.json && d1.json.item.photo));
  const migPhotoId = d1.json.item.photos[0].id;
  const bin = await api('/api/items/1/photos/' + migPhotoId);
  check('endpoint foto per-id 200', bin.status === 200 && (bin.res.headers.get('content-type') || '').includes('image'));
  const prim = await api('/api/items/1/photo');
  check('endpoint foto utama 200', prim.status === 200);

  const d2 = await api('/api/items/2');
  check('barang tanpa foto: photos kosong', d2.json && d2.json.item.photos.length === 0 && d2.json.item.photoCount === 0);

  // tambah 2 foto baru, pertahankan yang lama -> 3
  const base1 = { name: 'BEARING LAMA', fd_code: 'FD001', barcode: '', stock: 10, unit: 'PCS', rack: 'A1', shelf: '', jolly_box: '', category: 'MESIN', notes: '' };
  const put1 = await api('/api/items/1', { method: 'PUT', body: Object.assign({}, base1, { photos: [{ id: migPhotoId }, { data: photoB }, { data: photoC }] }) });
  check('PUT tambah foto ok', put1.status === 200, JSON.stringify(put1.json));
  const d1b = await api('/api/items/1');
  check('sekarang 3 foto', d1b.json.item.photos.length === 3 && d1b.json.item.photoCount === 3);
  check('foto utama tetap yang lama', d1b.json.item.photo === photoA);

  // ubah urutan: foto hijau jadi utama
  const ids = d1b.json.item.photos.map((p) => p.id);
  const put2 = await api('/api/items/1', { method: 'PUT', body: Object.assign({}, base1, { photos: [{ id: ids[1] }, { id: ids[0] }, { id: ids[2] }] }) });
  const d1c = await api('/api/items/1');
  check('urutan baru: utama = hijau', put2.status === 200 && d1c.json.item.photo === photoB);

  // hapus dua foto -> sisa 1 (biru)
  const put3 = await api('/api/items/1', { method: 'PUT', body: Object.assign({}, base1, { photos: [{ id: ids[2] }] }) });
  const d1d = await api('/api/items/1');
  check('hapus foto: sisa 1 biru', put3.status === 200 && d1d.json.item.photos.length === 1 && d1d.json.item.photo === photoC);

  // PUT tanpa field photos -> foto tidak hilang
  const put4 = await api('/api/items/1', { method: 'PUT', body: Object.assign({}, base1, { stock: 9 }) });
  const d1e = await api('/api/items/1');
  check('PUT tanpa photos: foto utuh', put4.status === 200 && d1e.json.item.photos.length === 1);

  // PUT photos [] -> semua foto terhapus (Admin sengaja menghapus)
  const put5 = await api('/api/items/1', { method: 'PUT', body: Object.assign({}, base1, { stock: 9, photos: [] }) });
  const d1f = await api('/api/items/1');
  check('PUT photos []: foto habis', put5.status === 200 && d1f.json.item.photos.length === 0 && !d1f.json.item.photo);
  const prim404 = await api('/api/items/1/photo');
  check('foto utama 404 setelah dihapus', prim404.status === 404);

  // POST barang baru dengan 3 foto
  const post1 = await api('/api/items', { method: 'POST', body: { name: 'MOTOR BARU', fd_code: 'FD003', stock: 2, unit: 'PCS', rack: 'B1', category: 'MESIN', photos: [{ data: photoD }, { data: photoA }, { data: photoB }] } });
  check('POST 3 foto ok', post1.status === 200, JSON.stringify(post1.json));
  const d3 = await api('/api/items/' + post1.json.id);
  check('barang baru 3 foto, utama kuning', d3.json.item.photos.length === 3 && d3.json.item.photo === photoD);

  // batas 8 foto
  const nine = Array.from({ length: 9 }, () => ({ data: photoA }));
  const post9 = await api('/api/items', { method: 'POST', body: { name: 'KEBANYAKAN', stock: 1, photos: nine } });
  check('9 foto ditolak', post9.status === 400);

  // id foto milik barang lain ditolak
  const foreign = await api('/api/items/1', { method: 'PUT', body: Object.assign({}, base1, { stock: 9, photos: [{ id: d3.json.item.photos[0].id }] }) });
  check('id foto barang lain ditolak', foreign.status === 400);

  // daftar: photoCount tampil
  const list = await api('/api/items?perPage=50');
  const motor = list.json.items.find((i) => i.name === 'MOTOR BARU');
  check('daftar: photoCount motor=3', motor && motor.photoCount === 3 && motor.hasPhoto === true);

  // cari pakai foto: query foto hijau (foto ke-3 motor) -> motor ketemu
  const search = await api('/api/search/photo', { method: 'POST', body: { photo: photoB } });
  check('cari foto: motor cocok via foto non-utama', search.status === 200 && search.json.results.length > 0 && search.json.results[0].id === post1.json.id, JSON.stringify(search.json && search.json.results));
  check('cari foto: withPhoto=1', search.json && search.json.withPhoto === 1);

  // backup memuat sheet Foto Barang
  const backup = await api('/api/admin/backup');
  check('backup 200', backup.status === 200);

  // hapus barang -> foto ikut hilang (cascade), stats withPhoto turun
  const del = await api('/api/items/' + post1.json.id, { method: 'DELETE' });
  const stats = await api('/api/stats');
  check('hapus barang: withPhoto=0', del.status === 200 && stats.json.withPhoto === 0);

  // boot ulang: migrasi tidak menduplikasi (barang 1 tetap 0 foto, tidak ada foto hantu)
  cleanup();
  await new Promise((r) => setTimeout(r, 600));
  const verify = new DatabaseSync(DB, { readOnly: true });
  const orphan = verify.prepare('SELECT COUNT(*) c FROM item_photos p LEFT JOIN items i ON i.id = p.item_id WHERE i.id IS NULL').get().c;
  const totalPhotos = verify.prepare('SELECT COUNT(*) c FROM item_photos').get().c;
  verify.close();
  check('tidak ada foto yatim', orphan === 0);
  check('total foto tersisa 0', totalPhotos === 0, 'total=' + totalPhotos);

  console.log(failures === 0 ? '\nSEMUA LULUS' : '\n' + failures + ' GAGAL');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('ERROR', e); process.exit(1); });
