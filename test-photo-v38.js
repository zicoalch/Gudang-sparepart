// Verifikasi "Cari pakai Foto" v3 (v38): embedding DINOv2 + chamfer bentuk
// + fitur zoom, pada adegan berlatar beton BERSAMA (semua foto memakai
// permukaan yang sama — kasus gagal v37 pada foto asli skun 5 Des 2026:
// barang difoto kecil tidak ketemu). Termasuk: query kecil/putar/gelap,
// barang tak dikenal, boot skema lama (kolom photo_sig3 belum ada ->
// migrasi + backfill), dan jalur cadangan v2 (GUDANG_NO_EMB=1).
// Server uji terpisah (port 3110). Jalankan: node test-photo-v38.js
// Catatan: run pertama mengunduh model embedding (~24 MB) ke /tmp/models.
const fs = require('fs');
const { spawn } = require('child_process');
const Jimp = require('jimp');
const { DatabaseSync } = require('node:sqlite');

const BASE = 'http://localhost:3110';
const DB_PATH = '/tmp/photo-v38-test.db';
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
    if (ct.includes('application/json')) return { status: r.status, json: await r.json() };
    return { status: r.status, text: await r.text() };
  }
  j(path, body, method = 'POST') { return this.req(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
}
async function waitUp() {
  for (let i = 0; i < 80; i++) { try { const r = await fetch(BASE + '/api/status'); if (r.ok) return true; } catch (_) {} await new Promise((r) => setTimeout(r, 250)); }
  return false;
}
async function waitEmb(timeoutMs = 240000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await (await fetch(BASE + '/api/status')).json(); if (r.embReady) return true; if (r.embState === 'failed') return false; } catch (_) {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
function startServer(extraEnv = {}) {
  const srv = spawn('node', ['server.js'], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '3110', DB_PATH }, extraEnv), stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => process.stdout.write('[srv] ' + d));
  srv.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));
  return srv;
}
async function stopServer(srv) { srv.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 400)); try { srv.kill('SIGKILL'); } catch (_) {} }

// ---------- generator adegan: satu tekstur beton bersama ----------
let seed = 424242;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
function makeTexture(size = 1400) {
  const img = new Jimp(size, size, Jimp.rgbaToInt(138, 127, 114, 255));
  const d = img.bitmap.data;
  for (let i = 0; i < size * size; i++) { const n = (rnd() - 0.5) * 30; d[i * 4] += n; d[i * 4 + 1] += n; d[i * 4 + 2] += n; }
  for (let k = 0; k < 60; k++) {
    const cx = rnd() * size, cy = rnd() * size, r = 40 + rnd() * 160, tone = (rnd() - 0.5) * 36;
    for (let y = Math.max(0, cy - r | 0); y < Math.min(size, cy + r); y++)
      for (let x = Math.max(0, cx - r | 0); x < Math.min(size, cx + r); x++) {
        const dist = Math.hypot(x - cx, y - cy) / r; if (dist > 1) continue;
        const a = (1 - dist) * 0.35, i = (y * size + x) * 4;
        d[i] += tone * a; d[i + 1] += tone * a; d[i + 2] += tone * a;
      }
  }
  for (let k = 0; k < 26000; k++) {
    const x = (rnd() * size) | 0, y = (rnd() * size) | 0, i = (y * size + x) * 4;
    const v = rnd() > 0.5 ? 26 : -26;
    d[i] += v; d[i + 1] += v; d[i + 2] += v;
  }
  for (let k = 0; k < 26; k++) {
    let x = rnd() * size, y = rnd() * size; const ang = rnd() * Math.PI * 2, len = 30 + rnd() * 160;
    for (let s = 0; s < len; s++) {
      x += Math.cos(ang); y += Math.sin(ang);
      const xi = x | 0, yi = y | 0;
      if (xi < 0 || yi < 0 || xi >= size || yi >= size) break;
      const i = (yi * size + xi) * 4;
      d[i] -= 22; d[i + 1] -= 22; d[i + 2] -= 22;
    }
  }
  return img;
}
function px(img, x, y, r, g, b) {
  if (x < 0 || y < 0 || x >= img.bitmap.width || y >= img.bitmap.height) return;
  const i = (y * img.bitmap.width + x) * 4, d = img.bitmap.data;
  d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
}
function fillCircle(img, cx, cy, r, col) {
  for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++)
    if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) px(img, x, y, col[0], col[1], col[2]);
}
function fillRect(img, x0, y0, w, h, col) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) px(img, x, y, col[0], col[1], col[2]);
}
function ring(img, cx, cy, rO, rI, col) {
  for (let y = cy - rO; y <= cy + rO; y++) for (let x = cx - rO; x <= cx + rO; x++) {
    const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
    if (d2 <= rO * rO && d2 >= rI * rI) px(img, x, y, col[0], col[1], col[2]);
  }
}
function partLayer(name) {
  const img = new Jimp(300, 300, 0x00000000);
  const silver = [196, 198, 202], silverD = [150, 152, 158], steel = [120, 122, 128], dark = [70, 70, 74];
  if (name === 'LUG') {
    ring(img, 150, 105, 52, 30, silver);
    fillRect(img, 98, 105, 104, 26, silver);
    for (let y = 131; y < 165; y++) { const wdt = 104 - (y - 131) * 1.1; fillRect(img, 150 - wdt / 2, y, wdt, 1, silver); }
    fillRect(img, 112, 165, 76, 80, silverD);
    fillRect(img, 112, 165, 76, 8, dark);
    fillRect(img, 128, 138, 44, 7, [160, 162, 166]);
  } else if (name === 'RECOIL') {
    fillRect(img, 105, 70, 90, 160, steel);
    for (let y = 76; y < 224; y += 11) fillRect(img, 105, y, 90, 4, dark);
    fillRect(img, 105, 70, 90, 10, silverD);
  } else if (name === 'NUT') {
    for (let y = 60; y < 240; y++) for (let x = 60; x < 240; x++) {
      const dx = Math.abs(x - 150), dy = Math.abs(y - 150);
      if (dx + dy * 0.577 < 88 && dx < 90 && dy < 90) px(img, x, y, steel[0], steel[1], steel[2]);
    }
    for (let y = 108; y < 192; y++) for (let x = 108; x < 192; x++)
      if ((x - 150) * (x - 150) + (y - 150) * (y - 150) < 42 * 42) { const i = (y * 300 + x) * 4; img.bitmap.data[i + 3] = 0; }
  } else if (name === 'MCB') {
    fillRect(img, 95, 45, 110, 210, [238, 238, 240]);
    fillRect(img, 95, 120, 110, 26, [240, 130, 30]);
    fillRect(img, 132, 160, 36, 44, dark);
    fillRect(img, 108, 62, 84, 10, [170, 175, 180]);
    fillRect(img, 108, 82, 60, 8, [170, 175, 180]);
  } else if (name === 'BEARING') {
    ring(img, 150, 150, 95, 78, silverD);
    ring(img, 150, 150, 48, 34, silverD);
    for (let k = 0; k < 7; k++) { const a = k / 7 * Math.PI * 2; fillCircle(img, 150 + Math.cos(a) * 63, 150 + Math.sin(a) * 63, 13, silver); }
  } else if (name === 'VALVE') {
    fillRect(img, 85, 150, 130, 70, [176, 138, 74]);
    fillRect(img, 140, 100, 20, 55, [150, 116, 62]);
    ring(img, 150, 78, 44, 34, [178, 44, 40]);
    fillRect(img, 106, 74, 88, 8, [178, 44, 40]);
    fillRect(img, 146, 34, 8, 88, [178, 44, 40]);
    fillRect(img, 85, 150, 130, 12, [150, 116, 62]);
  } else if (name === 'WRENCH') {
    fillRect(img, 135, 90, 30, 160, steel);
    ring(img, 150, 78, 36, 20, steel);
    for (let y = 40; y < 80; y++) for (let x = 150; x < 190; x++) { const i = (y * 300 + x) * 4; img.bitmap.data[i + 3] = 0; }
    fillCircle(img, 150, 262, 20, steel);
  }
  return img;
}
async function makePhoto(tex, name, frac, rotDeg, bright) {
  const S = 760;
  const ox = (rnd() * (1400 - S)) | 0, oy = (rnd() * (1400 - S)) | 0;
  const img = tex.clone().crop(ox, oy, S, S);
  let layer = partLayer(name);
  const targetW = Math.round(S * frac * 1.5);
  layer = layer.resize(targetW, targetW);
  if (rotDeg) layer = layer.rotate(rotDeg);
  const jx = Math.round((rnd() - 0.5) * 60), jy = Math.round((rnd() - 0.5) * 60);
  img.composite(layer, Math.round((S - layer.bitmap.width) / 2) + jx, Math.round((S - layer.bitmap.height) / 2) + jy);
  if (bright !== 1) img.brightness(bright - 1);
  img.quality(82);
  return img.getBase64Async(Jimp.MIME_JPEG);
}

(async () => {
  for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) try { fs.unlinkSync(f); } catch (_) {}
  const tex = makeTexture();
  const parts = ['LUG', 'RECOIL', 'NUT', 'MCB', 'BEARING', 'VALVE'];
  let srv = startServer();
  try {
    check('server naik', await waitUp());
    check('model embedding siap', await waitEmb());
    const admin = new Jar();
    let r = await admin.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    check('setup admin', r.status === 200, JSON.stringify(r.json));
    r = await admin.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login admin', r.status === 200);

    console.log('== 1. Buat 6 barang berfoto di latar beton bersama; sidik v3 terhitung ==');
    const storedPhoto = {};
    for (const p of parts) {
      storedPhoto[p] = await makePhoto(tex, p, 0.36, 6, 1.0);
      r = await admin.j('/api/items', { name: p + ' UJI', fd_code: 'FD-V38-' + p, stock: 5, photo: storedPhoto[p] });
      check('buat ' + p, r.status === 200 && r.json.id, JSON.stringify(r.json).slice(0, 160));
    }
    {
      const db = new DatabaseSync(DB_PATH);
      const rows = db.prepare('SELECT length(photo_sig3) l FROM item_photos').all();
      check('sidik v3 tersimpan 6 foto', rows.length === 6 && rows.every((x) => x.l > 5000), JSON.stringify(rows));
      db.close();
    }

    console.log('== 2. Query kecil/putar/gelap: barang benar peringkat 1 + hasMatch ==');
    const variants = [
      ['kecil', 0.15, 0, 1.0], ['kecil-putar90', 0.16, 90, 0.85],
      ['sedang-putar200', 0.24, 200, 1.15], ['kecil-gelap', 0.14, 0, 0.8],
    ];
    for (const p of parts) {
      for (const [vn, f, rot, b] of variants) {
        const q = await makePhoto(tex, p, f, rot, b);
        r = await admin.j('/api/search/photo', { photo: q });
        const top = r.json.results && r.json.results[0];
        check(`${p} ${vn}: peringkat 1 + hasMatch`, r.json.hasMatch === true && top && top.fd_code === 'FD-V38-' + p,
          JSON.stringify(r.json.results && r.json.results.map((x) => x.fd_code + ':' + x.score)));
      }
    }
    console.log('== 3. Foto persis sama + barang tak dikenal ==');
    r = await admin.j('/api/search/photo', { photo: storedPhoto.LUG });
    check('exact LUG: skor >= 0.9', r.json.results[0] && r.json.results[0].fd_code === 'FD-V38-LUG' && r.json.results[0].score >= 0.9,
      JSON.stringify(r.json.results && r.json.results[0]));
    r = await admin.j('/api/search/photo', { photo: await makePhoto(tex, 'WRENCH', 0.16, 20, 1.0) });
    check('WRENCH tak dikenal: hasMatch false', r.json.hasMatch === false, JSON.stringify(r.json.results && r.json.results.map((x) => x.fd_code + ':' + x.score)));
    check('ambang v3 = 0.55', r.json.threshold === 0.55, 'threshold=' + r.json.threshold);

    console.log('== 4. Boot skema lama: kolom photo_sig3 dihapus -> migrasi + backfill ==');
    await stopServer(srv);
    {
      const db = new DatabaseSync(DB_PATH);
      db.exec('ALTER TABLE item_photos DROP COLUMN photo_sig3');
      db.close();
    }
    srv = startServer();
    check('server naik lagi', await waitUp());
    check('model siap lagi', await waitEmb());
    const admin2 = new Jar();
    r = await admin2.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login lagi', r.status === 200);
    let recovered = false;
    for (let i = 0; i < 40 && !recovered; i++) {
      r = await admin2.j('/api/search/photo', { photo: await makePhoto(tex, 'LUG', 0.15, 0, 1.0) });
      recovered = r.json.hasMatch === true && r.json.results[0] && r.json.results[0].fd_code === 'FD-V38-LUG';
      if (!recovered) await new Promise((res) => setTimeout(res, 1500));
    }
    check('sesudah migrasi+backfill LUG kecil ketemu lagi', recovered, JSON.stringify(r.json.results && r.json.results.map((x) => x.fd_code + ':' + x.score)));
    {
      const db = new DatabaseSync(DB_PATH);
      const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('item_photos') WHERE name='photo_sig3'").get().c;
      const filled = db.prepare("SELECT COUNT(*) c FROM item_photos WHERE photo_sig3 != '' AND photo_sig3 != 'ERR'").get().c;
      check('kolom photo_sig3 kembali + 6 terisi', has === 1 && filled === 6, `has=${has} filled=${filled}`);
      db.close();
    }

    console.log('== 5. Jalur cadangan v2 (GUDANG_NO_EMB=1) tetap hidup ==');
    await stopServer(srv);
    srv = startServer({ GUDANG_NO_EMB: '1' });
    check('server naik (cadangan)', await waitUp());
    const admin3 = new Jar();
    await admin3.j('/api/login', { username: 'zico', password: 'admin123' });
    r = await admin3.j('/api/search/photo', { photo: storedPhoto.MCB });
    check('cadangan: ambang v2 0.44', r.json.threshold === 0.44, 'threshold=' + r.json.threshold);
    check('cadangan: MCB exact ketemu', r.json.hasMatch === true && r.json.results[0] && r.json.results[0].fd_code === 'FD-V38-MCB',
      JSON.stringify(r.json.results && r.json.results.map((x) => x.fd_code + ':' + x.score)));
  } finally {
    await stopServer(srv);
  }
  console.log(`\nHASIL: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
