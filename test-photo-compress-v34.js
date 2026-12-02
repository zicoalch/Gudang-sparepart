// Tes v34 kompres foto: foto besar diperkecil server sebelum disimpan,
// foto kecil utuh, cari-foto tetap cocok, kompres-ulang foto lama bekerja.
// Jalankan: node test-photo-compress-v34.js
const fs = require('fs');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const Jimp = require('jimp');

const DB = '/tmp/compress-v34.db';
const PORT = 3113;
const BASE = 'http://127.0.0.1:' + PORT;
const THRESHOLD = 300000;
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : ''));
  if (!cond) failures++;
}

// foto besar bertekstur (mirip foto kamera): gradasi + noise + blok label
async function makeBigPhoto() {
  const img = new Jimp(2400, 1600);
  img.scan(0, 0, 2400, 1600, function (x, y, idx) {
    const n = Math.random() * 60 - 30;
    this.bitmap.data[idx] = Math.max(0, Math.min(255, 90 + Math.sin(x / 130) * 45 + n));
    this.bitmap.data[idx + 1] = Math.max(0, Math.min(255, 115 + Math.cos(y / 160) * 40 + n));
    this.bitmap.data[idx + 2] = Math.max(0, Math.min(255, 75 + ((x + y) % 280 < 140 ? 20 : -10) + n));
    this.bitmap.data[idx + 3] = 255;
  });
  for (let i = 0; i < 22; i++) {
    const bx = Math.floor(Math.random() * 2000), by = Math.floor(Math.random() * 1400);
    img.scan(bx, by, 260, 100, function (x, y, idx) {
      const v = (x % 24 < 12) ? 235 : 30;
      this.bitmap.data[idx] = v; this.bitmap.data[idx + 1] = v; this.bitmap.data[idx + 2] = v;
    });
  }
  const buf = await img.quality(92).getBufferAsync(Jimp.MIME_JPEG);
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}
async function makeSmallPhoto() {
  const img = new Jimp(400, 300, 0xffffffff);
  for (let y = 60; y < 240; y++) for (let x = 80; x < 320; x++) img.setPixelColor(Jimp.rgbaToInt(220, 40, 40, 255), x, y);
  for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
    const dx = x - 200, dy = y - 150;
    if (dx * dx + dy * dy < 50 * 50) img.setPixelColor(Jimp.rgbaToInt(240, 210, 40, 255), x, y);
  }
  const buf = await img.quality(85).getBufferAsync(Jimp.MIME_JPEG);
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}
async function resizedCopy(dataUri, w) {
  const buf = Buffer.from(dataUri.split(',')[1], 'base64');
  const img = await Jimp.read(buf);
  const out = await img.resize(w, Jimp.AUTO).quality(80).getBufferAsync(Jimp.MIME_JPEG);
  return 'data:image/jpeg;base64,' + out.toString('base64');
}

function boot() {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname, env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH: DB }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  return { srv, log: () => log };
}
async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return true; } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
function jar() {
  let cookie = '';
  return {
    async api(path, opts) {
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
    },
  };
}

async function main() {
  for (const suf of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + suf); } catch (_) {} }
  const big = await makeBigPhoto();
  const small = await makeSmallPhoto();
  check('prasyarat: foto besar > ambang', big.length > THRESHOLD, big.length + ' char');
  check('prasyarat: foto kecil < ambang', small.length < THRESHOLD, small.length + ' char');

  let { srv, log } = boot();
  const stop = async () => { try { srv.kill('SIGTERM'); } catch (_) {} await new Promise((r) => setTimeout(r, 400)); };
  process.on('exit', () => { try { srv.kill('SIGTERM'); } catch (_) {} });
  check('server boot', await waitUp(), log().slice(-300));

  const admin = jar();
  await admin.api('/api/setup', { method: 'POST', body: { password: 'test1234', confirm: 'test1234' } });
  const login = await admin.api('/api/login', { method: 'POST', body: { username: 'zico', password: 'test1234' } });
  check('login admin', login.status === 200, 'status ' + login.status);

  // --- foto besar disimpan kecil ---
  const c1 = await admin.api('/api/items', { method: 'POST', body: { name: 'BEARING BESAR', fd_code: 'FD100', stock: 5, rack: 'A1', unit: 'PCS', category: 'MESIN', photos: [{ data: big }] } });
  check('buat barang foto besar', c1.status === 200 || c1.status === 201, 'status ' + c1.status + ' ' + JSON.stringify(c1.json).slice(0, 160));
  const id1 = c1.json && ((c1.json.item && c1.json.item.id) || c1.json.id);
  const d1 = await admin.api('/api/items/' + id1);
  const stored1 = d1.json && d1.json.item && d1.json.item.photo;
  check('foto besar tersimpan ≤ ambang', !!stored1 && stored1.length <= THRESHOLD, stored1 ? stored1.length + ' char' : 'kosong');
  check('foto besar benar-benar menyusut', !!stored1 && stored1.length < big.length / 2, (stored1 ? stored1.length : 0) + ' vs ' + big.length);

  // --- cari pakai foto tetap cocok dengan foto yang sudah diperkecil ---
  const query = await resizedCopy(big, 900);
  const s1 = await admin.api('/api/search/photo', { method: 'POST', body: { photo: query } });
  const hit1 = s1.json && s1.json.results && s1.json.results[0];
  check('cari foto: barang foto-besar ketemu', !!hit1 && hit1.id === id1 && hit1.score >= 0.6, JSON.stringify(hit1));

  // --- foto kecil tidak disentuh ---
  const c2 = await admin.api('/api/items', { method: 'POST', body: { name: 'SEAL KECIL', fd_code: 'FD200', stock: 3, rack: 'A2', unit: 'PCS', category: 'MESIN', photos: [{ data: small }] } });
  const id2 = c2.json && ((c2.json.item && c2.json.item.id) || c2.json.id);
  const d2 = await admin.api('/api/items/' + id2);
  check('foto kecil utuh byte-per-byte', d2.json && d2.json.item.photo === small);

  // --- foto bukti pengembalian pinjaman ikut diperkecil ---
  await admin.api('/api/tools', { method: 'POST', body: { name: 'KUNCI PAS' } });
  const tools = await admin.api('/api/tools');
  const toolId = tools.json && tools.json.tools && tools.json.tools[0] && tools.json.tools[0].id;
  const loan = await admin.api('/api/loans', { method: 'POST', body: { toolId, qty: 1, borrower: 'BUDI' } });
  const loanId = loan.json && loan.json.loan && loan.json.loan.id;
  const ret = await admin.api('/api/loans/' + loanId + '/return', { method: 'POST', body: { photo: big } });
  check('pengembalian pinjaman ok', ret.status === 200, 'status ' + ret.status);
  const rp = await admin.api('/api/loans/' + loanId + '/return-photo');
  const rpBuf = Buffer.from(await rp.res.arrayBuffer());
  check('foto pengembalian tersimpan kecil', (rp.res.headers.get('content-type') || '').startsWith('image/') && rpBuf.length > 1000 && rpBuf.length <= 230000, rpBuf.length + ' byte');

  // --- kompres ulang foto lama: sisipkan foto besar langsung ke DB ---
  await stop();
  const db = new DatabaseSync(DB);
  const ins = db.prepare('INSERT INTO item_photos (item_id, photo, photo_hash, photo_hist, sort, created_at) VALUES (?,?,NULL,NULL,1,?)')
    .run(id2, big, new Date().toISOString());
  db.prepare('UPDATE items SET photo = ? WHERE id = ?').run(big, id2);
  const oldPhotoId = ins.lastInsertRowid;
  db.close();
  ({ srv, log } = boot());
  check('server boot ulang', await waitUp(), log().slice(-300));
  const admin2 = jar();
  await admin2.api('/api/login', { method: 'POST', body: { username: 'zico', password: 'test1234' } });

  const anon = jar();
  const noAuth = await anon.api('/api/admin/recompress-photos', { method: 'POST', body: {} });
  check('kompres ulang tanpa login → 401', noAuth.status === 401, 'status ' + noAuth.status);
  await admin2.api('/api/accounts', { method: 'POST', body: { username: 'budi', password: 'budi1234', role: 'user' } });
  const userJar = jar();
  await userJar.api('/api/login', { method: 'POST', body: { username: 'budi', password: 'budi1234' } });
  const asUser = await userJar.api('/api/admin/recompress-photos', { method: 'POST', body: {} });
  check('kompres ulang sebagai User → 403', asUser.status === 403, 'status ' + asUser.status);

  const rc = await admin2.api('/api/admin/recompress-photos', { method: 'POST', body: {} });
  check('kompres ulang ok', rc.status === 200, 'status ' + rc.status + ' ' + JSON.stringify(rc.json).slice(0, 160));
  check('kompres ulang: ≥1 foto menyusut', rc.json && rc.json.shrunk >= 1, JSON.stringify(rc.json));
  check('kompres ulang: hemat > 0', rc.json && rc.json.savedBytes > 0, JSON.stringify(rc.json));
  const d2b = await admin2.api('/api/items/' + id2);
  const photos2 = (d2b.json && d2b.json.item && d2b.json.item.photos) || [];
  check('barang 2 kini punya 2 foto', photos2.length === 2, JSON.stringify(photos2.map((p) => p.id)));
  const oldServed = await admin2.api('/api/items/' + id2 + '/photos/' + oldPhotoId);
  const oldBuf = Buffer.from(await oldServed.res.arrayBuffer());
  check('foto lama terlayani kecil', (oldServed.res.headers.get('content-type') || '').startsWith('image/') && oldBuf.length > 1000 && oldBuf.length <= 230000, oldBuf.length + ' byte');
  const s2 = await admin2.api('/api/search/photo', { method: 'POST', body: { photo: query } });
  const ids = (s2.json && s2.json.results || []).map((r) => r.id);
  check('cari foto sesudah kompres ulang: kedua barang ketemu', ids.includes(id1) && ids.includes(id2), JSON.stringify(ids));

  await stop();
  console.log(failures === 0 ? '\nSEMUA LULUS' : '\n' + failures + ' GAGAL');
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
