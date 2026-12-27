// Tes v65: backup tidak boleh gagal karena sel Excel > 32.767 karakter.
// Foto barang normal (data URI puluhan KB) + catatan sangat panjang harus
// tetap menghasilkan backup-zip 200 dan backup Excel 200; foto utuh sebagai
// file terpisah di ZIP, data.xlsx merujuk nama file foto itu.
// Jalankan: node test-backup-longcell-v65.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync, spawn } = require('child_process');
const Jimp = require('jimp');
const XLSX = require('xlsx');

const DB = '/tmp/backup-longcell-v65.db';
const PORT = 3197;
const BASE = 'http://127.0.0.1:' + PORT;
const ZIP_PATH = '/tmp/backup-longcell-v65.zip';
const OUT_DIR = '/tmp/backup-longcell-v65-out';
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : ''));
  if (!cond) failures++;
}

async function makeNoisyPhoto() {
  // 400x300 noise: data URI > 32.767 tapi di bawah ambang kompres server
  // (300.000), jadi byte foto tersimpan persis seperti unggahan.
  const img = new Jimp(400, 300, 0x808080ff);
  img.scan(0, 0, 400, 300, function (x, y, idx) {
    this.bitmap.data[idx] = crypto.randomInt(256);
    this.bitmap.data[idx + 1] = crypto.randomInt(256);
    this.bitmap.data[idx + 2] = crypto.randomInt(256);
  });
  img.quality(85);
  const buf = await img.getBufferAsync(Jimp.MIME_JPEG);
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}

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

  const photo = await makeNoisyPhoto();
  check('foto uji > 32767 karakter', photo.length > 32767, 'panjang=' + photo.length);
  const longNote = 'CATATAN PANJANG '.repeat(3000); // 48.000 karakter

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
  for (let i = 0; i < 60 && !up; i++) {
    try { const r = await fetch(BASE + '/api/status'); up = r.ok; } catch (_) {}
    if (!up) await new Promise((r) => setTimeout(r, 250));
  }
  check('server boot', up, up ? '' : srvLog.slice(-500));
  if (!up) { cleanup(); process.exit(1); }

  const admin = makeJar();
  await admin.req('/api/setup', { method: 'POST', body: { password: 'test1234', confirm: 'test1234' } });
  const login = await admin.req('/api/login', { method: 'POST', body: { username: 'zico', password: 'test1234' } });
  check('login admin', login.status === 200, 'status ' + login.status);

  const it = await admin.req('/api/items', {
    method: 'POST',
    body: { name: 'BEARING BESAR', fd_code: 'FD999', stock: 3, unit: 'PCS', notes: longNote, photos: [{ data: photo }] },
  });
  check('barang foto besar + catatan panjang', it.status === 200, JSON.stringify(it.json));

  // endpoint Excel lama: dulu ikut gagal dengan error yang sama
  const old = await admin.req('/api/admin/backup');
  check('backup Excel 200 (bukan error 32767)', old.status === 200,
    'status ' + old.status + ' ' + JSON.stringify(old.json));

  const dl = await admin.req('/api/admin/backup-zip');
  check('backup-zip 200 (bukan error 32767)', dl.status === 200,
    'status ' + dl.status + ' ' + JSON.stringify(dl.json));
  if (dl.status !== 200) { cleanup(); console.log('\n' + (failures) + ' GAGAL'); process.exit(1); }

  const zipBuf = Buffer.from(await dl.res.arrayBuffer());
  fs.writeFileSync(ZIP_PATH, zipBuf);
  let unzipOk = false;
  try { execSync('unzip -t ' + ZIP_PATH, { stdio: 'pipe' }); unzipOk = true; } catch (_) {}
  check('unzip -t lolos (CRC valid)', unzipOk);
  execSync('unzip -o -q ' + ZIP_PATH + ' -d ' + OUT_DIR);

  const list = execSync('find ' + OUT_DIR + ' -type f | sort').toString().trim().split('\n')
    .map((p) => path.relative(OUT_DIR, p));
  check('ZIP berisi gudang.db + data.xlsx + README.txt',
    list.includes('gudang.db') && list.includes('data.xlsx') && list.includes('README.txt'), list.join(', '));
  check('foto utuh sebagai file foto/FD999-1.jpg', list.includes('foto/FD999-1.jpg'), list.join(', '));
  const photoFile = fs.readFileSync(path.join(OUT_DIR, 'foto/FD999-1.jpg'));
  check('byte foto utuh persis unggahan', photoFile.equals(Buffer.from(photo.split(',')[1], 'base64')),
    'file=' + photoFile.length);

  // data.xlsx: tidak ada sel > 32767, kolom foto merujuk nama file di ZIP
  const wb = XLSX.readFile(path.join(OUT_DIR, 'data.xlsx'));
  let maxCell = 0;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    for (const addr of Object.keys(ws)) {
      if (addr[0] === '!') continue;
      const v = ws[addr].v;
      if (typeof v === 'string') maxCell = Math.max(maxCell, v.length);
    }
  }
  check('semua sel data.xlsx <= 32767', maxCell <= 32767, 'maks=' + maxCell);
  const barang = XLSX.utils.sheet_to_json(wb.Sheets['Barang'], { header: 1 });
  const fotoCol = barang[0].findIndex((h) => String(h).startsWith('Foto'));
  check('kolom Foto Barang merujuk foto/FD999-1.jpg',
    fotoCol >= 0 && barang[1][fotoCol] === 'foto/FD999-1.jpg',
    'header=' + barang[0][fotoCol] + ' isi=' + barang[1][fotoCol]);
  const fotoSheet = XLSX.utils.sheet_to_json(wb.Sheets['Foto Barang'], { header: 1 });
  const fotoCol2 = fotoSheet[0].findIndex((h) => String(h).startsWith('Foto'));
  check('sheet Foto Barang merujuk foto/FD999-1.jpg',
    fotoCol2 >= 0 && fotoSheet[1][fotoCol2] === 'foto/FD999-1.jpg',
    'isi=' + (fotoSheet[1] && fotoSheet[1][fotoCol2]));

  const anon = await fetch(BASE + '/api/admin/backup-zip');
  check('tanpa login ditolak 401', anon.status === 401, 'status ' + anon.status);

  cleanup();
  console.log(failures === 0 ? '\nSEMUA LULUS' : '\n' + failures + ' GAGAL');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('ERROR', e); process.exit(1); });
