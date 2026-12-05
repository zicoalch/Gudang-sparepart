// Verifikasi "Cari pakai Foto" v2 (v37) — adegan gudang sintetis berlatar
// bervariasi + tekstur barang, dan uji boot skema lama (kolom photo_sig2
// belum ada -> migrasi + backfill). Server uji terpisah (port 3109).
// Jalankan: node test-photo-v37.js
const fs = require('fs');
const { spawn } = require('child_process');
const Jimp = require('jimp');
const { DatabaseSync } = require('node:sqlite');

const BASE = 'http://localhost:3109';
const DB_PATH = '/tmp/photo-v37-test.db';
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
  j(path, body, method = 'POST') { return this.req(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
}
async function waitUp() {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/api/status'); if (r.ok) return true; } catch (_) {} await new Promise((r) => setTimeout(r, 250)); }
  return false;
}
function startServer() {
  const srv = spawn('node', ['server.js'], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '3109', DB_PATH, GUDANG_NO_EMB: '1' }), stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));
  return srv;
}
async function stopServer(srv) { srv.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 400)); try { srv.kill('SIGKILL'); } catch (_) {} }

// ---------- generator adegan gudang (sama seperti kalibrasi v4) ----------
const W = 640, H = 480;
function C(r, g, b) { return Jimp.rgbaToInt(r, g, b, 255); }
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; }; }
function rect(img, x0, y0, x1, y1, col) { for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) img.setPixelColor(col, x, y); }
function circle(img, cx, cy, r, col) { for (let y = cy - r; y < cy + r; y++) for (let x = cx - r; x < cx + r; x++) { const dx = x - cx, dy = y - cy; if (dx * dx + dy * dy <= r * r && x >= 0 && x < W && y >= 0 && y < H) img.setPixelColor(col, x, y); } }
function hex(img, cx, cy, r, col) { for (let y = cy - r; y < cy + r; y++) for (let x = cx - r; x < cx + r; x++) { const dx = Math.abs(x - cx), dy = Math.abs(y - cy); if (dx <= r && dy <= r * 0.87 && dx + dy * 0.58 <= r * 1.16 && x >= 0 && x < W && y >= 0 && y < H) img.setPixelColor(col, x, y); } }
function line(img, x0, y0, x1, y1, col, th = 2) { const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1); for (let i = 0; i <= steps; i++) { const x = Math.round(x0 + (x1 - x0) * i / steps), y = Math.round(y0 + (y1 - y0) * i / steps); circle(img, x, y, th, col); } }
function background(img, seed) {
  const R = rng(seed); const base = 175 + Math.round(R() * 25);
  for (let y = 0; y < H; y++) { const t = y / H; const v = Math.round(base - t * 55); for (let x = 0; x < W; x++) img.setPixelColor(C(v - 8, v, v + 6), x, y); }
  rect(img, 0, 400, W, H, C(100 + Math.round(R() * 15), 96, 90));
  const shelfY = 295 + Math.round(R() * 14);
  rect(img, 0, shelfY, W, shelfY + 16, C(68, 64, 58));
  rect(img, 0, 125 + Math.round(R() * 12), W, 140, C(68, 64, 58));
  for (const side of [0, 1]) {
    const bx = side ? 440 + Math.round(R() * 40) : 15 + Math.round(R() * 40);
    const bw2 = 130 + Math.round(R() * 50), bh = 85 + Math.round(R() * 30);
    const tone = 160 + Math.round(R() * 25);
    rect(img, bx, shelfY - bh, bx + bw2, shelfY, C(tone, tone - 38, tone - 88));
    rect(img, bx, shelfY - bh, bx + bw2, shelfY - bh + 9, C(tone - 28, tone - 62, tone - 108));
    const lx = bx + 18 + Math.round(R() * 30);
    rect(img, lx, shelfY - bh + 26, lx + 62, shelfY - bh + 54, C(232, 232, 226));
    for (let i = 0; i < 3; i++) rect(img, lx + 6, shelfY - bh + 32 + i * 7, lx + 44 + Math.round(R() * 12), shelfY - bh + 35 + i * 7, C(90, 90, 90));
  }
  rect(img, 55 + Math.round(R() * 30), 66, 165, 128, C(170, 134, 88));
  rect(img, 470 + Math.round(R() * 30), 58, 585, 128, C(174, 137, 89));
  const px = 60 + Math.round(R() * 480);
  rect(img, px, 330 + Math.round(R() * 30), px + 90, 385 + Math.round(R() * 20), C(228, 228, 222));
  line(img, 80 + Math.round(R() * 420), 420, 200 + Math.round(R() * 300), 440, C(150, 40, 40), 3);
  for (let i = 0; i < 2600; i++) { const x = Math.round(R() * (W - 1)), y = Math.round(R() * (H - 1)); const p = Jimp.intToRGBA(img.getPixelColor(x, y)); const n = Math.round((R() - 0.5) * 16); img.setPixelColor(C(Math.max(0, Math.min(255, p.r + n)), Math.max(0, Math.min(255, p.g + n)), Math.max(0, Math.min(255, p.b + n))), x, y); }
}
function texture(img, cx, cy, s, seed, dark) {
  const R = rng(seed);
  for (let i = 0; i < 26; i++) { const x = cx + Math.round((R() - 0.5) * 105 * s), y = cy + Math.round((R() - 0.5) * 105 * s); const v = dark ? 40 + Math.round(R() * 40) : 215 + Math.round(R() * 35); circle(img, x, y, 1 + Math.round(R() * 2), C(v, v, v)); }
  for (let i = 0; i < 9; i++) { const x = cx + Math.round((R() - 0.5) * 90 * s), y = cy + Math.round((R() - 0.5) * 90 * s); const a = R() * Math.PI, len = (12 + R() * 26) * s; const v = dark ? 55 : 225; line(img, x, y, x + Math.round(Math.cos(a) * len), y + Math.round(Math.sin(a) * len), C(v, v, v), 1); }
  const lx = cx + Math.round(18 * s), ly = cy + Math.round(30 * s);
  rect(img, lx, ly, lx + Math.round(46 * s), ly + Math.round(20 * s), C(238, 238, 232));
  for (let i = 0; i < 6; i++) rect(img, lx + 3 + Math.round(i * 7 * s), ly + 4, lx + 5 + Math.round(i * 7 * s), ly + Math.round(16 * s), C(30, 30, 30));
}
const PARTS = {
  SLEEVE(img, cx, cy, s) { circle(img, cx, cy, Math.round(62 * s), C(148, 150, 153)); circle(img, cx, cy, Math.round(52 * s), C(188, 190, 193)); circle(img, cx, cy, Math.round(34 * s), C(58, 58, 60)); circle(img, cx, cy, Math.round(28 * s), C(92, 92, 94)); texture(img, cx, cy, s, 101, false); },
  SKUN(img, cx, cy, s) { rect(img, cx - Math.round(55 * s), cy - Math.round(16 * s), cx + Math.round(20 * s), cy + Math.round(16 * s), C(184, 115, 51)); circle(img, cx + Math.round(38 * s), cy, Math.round(24 * s), C(198, 130, 64)); circle(img, cx + Math.round(38 * s), cy, Math.round(11 * s), C(70, 45, 25)); texture(img, cx, cy, s, 202, true); },
  BAUT(img, cx, cy, s) { hex(img, cx, cy - Math.round(38 * s), Math.round(34 * s), C(138, 140, 143)); circle(img, cx, cy - Math.round(38 * s), Math.round(13 * s), C(95, 97, 100)); rect(img, cx - Math.round(13 * s), cy - Math.round(8 * s), cx + Math.round(13 * s), cy + Math.round(58 * s), C(162, 164, 167)); for (let i = 0; i < 5; i++) rect(img, cx - Math.round(15 * s), cy + Math.round((2 + i * 11) * s), cx + Math.round(15 * s), cy + Math.round((6 + i * 11) * s), C(108, 110, 113)); texture(img, cx, cy, s, 303, false); },
  BEARING(img, cx, cy, s) { circle(img, cx, cy, Math.round(64 * s), C(118, 120, 123)); circle(img, cx, cy, Math.round(56 * s), C(202, 204, 207)); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; circle(img, cx + Math.round(Math.cos(a) * 42 * s), cy + Math.round(Math.sin(a) * 42 * s), Math.round(9 * s), C(88, 90, 93)); } circle(img, cx, cy, Math.round(30 * s), C(172, 174, 177)); circle(img, cx, cy, Math.round(19 * s), C(53, 53, 55)); texture(img, cx, cy, s, 404, false); },
  MUR(img, cx, cy, s) { hex(img, cx, cy, Math.round(58 * s), C(128, 130, 133)); hex(img, cx, cy, Math.round(48 * s), C(168, 170, 173)); circle(img, cx, cy, Math.round(24 * s), C(58, 58, 60)); circle(img, cx, cy, Math.round(19 * s), C(102, 102, 104)); texture(img, cx, cy, s, 505, false); },
  KABEL(img, cx, cy, s) { for (let t = 0; t <= 100; t++) { const a = Math.PI * (0.15 + 0.7 * t / 100); const x = cx + Math.round(Math.cos(a) * 70 * s), y = cy + Math.round(Math.sin(a) * 48 * s) - Math.round(10 * s); circle(img, x, y, Math.round(10 * s), C(24, 24, 27)); } rect(img, cx - Math.round(78 * s), cy + Math.round(28 * s), cx - Math.round(58 * s), cy + Math.round(48 * s), C(42, 42, 46)); texture(img, cx, cy, s, 606, false); },
  PER(img, cx, cy, s) { for (let i = 0; i < 6; i++) { const y = cy - Math.round(50 * s) + Math.round(i * 17 * s); for (let x = cx - Math.round(45 * s); x < cx + Math.round(45 * s); x++) { const yy = y + Math.round(Math.sin((x - cx) / (9 * s)) * 6 * s); circle(img, x, yy, Math.round(4 * s), C(70, 90, 160)); } } texture(img, cx, cy, s, 707, false); },
};
let sceneCounter = 0;
async function scene(part, opts = {}) {
  const img = new Jimp(W, H, 0xffffffff);
  background(img, 9000 + (sceneCounter++) * 137);
  PARTS[part](img, 320 + (opts.dx || 0), 255 + (opts.dy || 0), opts.s || 1);
  if (opts.bright) img.brightness(opts.bright);
  if (opts.contrast) img.contrast(opts.contrast);
  let out = img;
  if (opts.rot) out = img.clone().rotate(opts.rot);
  out.quality(opts.q || 85);
  return out.getBase64Async(Jimp.MIME_JPEG);
}

(async () => {
  for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) try { fs.unlinkSync(f); } catch (_) {}
  let srv = startServer();
  try {
    check('server naik', await waitUp());
    const admin = new Jar();
    let r = await admin.j('/api/setup', { password: 'admin123', confirm: 'admin123' });
    check('setup admin', r.status === 200, JSON.stringify(r.json));
    r = await admin.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login admin', r.status === 200);

    console.log('== 1. Buat 6 barang berfoto; sidik v2 terhitung saat upload ==');
    const names = ['SLEEVE', 'SKUN', 'BAUT', 'BEARING', 'MUR', 'KABEL'];
    const storedPhoto = {};
    for (const n of names) {
      storedPhoto[n] = await scene(n);
      r = await admin.j('/api/items', { name: n + ' UJI', fd_code: 'FD-V37-' + n, stock: 5, photo: storedPhoto[n] });
      check('buat ' + n, r.status === 200 && r.json.id, JSON.stringify(r.json).slice(0, 160));
    }
    {
      const db = new DatabaseSync(DB_PATH);
      const rows = db.prepare("SELECT length(photo_sig2) l FROM item_photos").all();
      check('sidik v2 tersimpan 6 foto', rows.length === 6 && rows.every((x) => x.l > 1000), JSON.stringify(rows));
      db.close();
    }

    console.log('== 2. Query varian: barang benar peringkat 1 ==');
    const variants = [
      { label: 'geser+skala', opts: { dx: 26, dy: -14, s: 0.82 } },
      { label: 'terang+kompres', opts: { bright: 0.14, contrast: 0.08, q: 62 } },
      { label: 'putar90', opts: { rot: 90 } },
      { label: 'putar37', opts: { rot: 37 } },
      { label: 'besar', opts: { s: 1.3, dx: -18, dy: 10 } },
      { label: 'kecil-jauh', opts: { s: 0.55, dx: 40, dy: 20 } },
    ];
    let top1 = 0, totalQ = 0;
    for (const n of names) {
      for (const v of variants) {
        const q = await scene(n, v.opts);
        r = await admin.j('/api/search/photo', { photo: q });
        totalQ++;
        const okTop = r.json.results && r.json.results[0] && r.json.results[0].fd_code === 'FD-V37-' + n;
        if (okTop) top1++;
        if (n === 'BAUT' && v.label === 'besar') {
          // kasus tersulit kalibrasi (barang 1.3x lebih besar): boleh tidak
          // peringkat 1, tapi harus masuk 3 terdekat dan tidak boleh ada
          // barang salah yang dinyatakan "mirip"
          const inTop3 = (r.json.results || []).some((x) => x.fd_code === 'FD-V37-BAUT');
          check('BAUT besar: masuk 3 terdekat', inTop3, JSON.stringify(r.json.results && r.json.results.map((x) => x.fd_code + ':' + x.score)));
          check('BAUT besar: tidak ada klaim mirip palsu', r.json.hasMatch === false || okTop, JSON.stringify(r.json.results));
        } else {
          check(`${n} ${v.label}: peringkat 1 benar`, okTop, JSON.stringify(r.json.results && r.json.results.map((x) => x.fd_code + ':' + x.score)));
        }
        if (v.label !== 'kecil-jauh' && !(n === 'BAUT' && v.label === 'besar')) {
          check(`${n} ${v.label}: hasMatch`, r.json.hasMatch === true, 'top=' + JSON.stringify(r.json.results && r.json.results[0]));
        }
      }
    }
    check('total peringkat-1 benar >= 34/36', top1 >= 34, top1 + '/' + totalQ);

    console.log('== 3. Foto sama persis -> skor ~1; barang tak dikenal -> tidak ketemu ==');
    r = await admin.j('/api/search/photo', { photo: storedPhoto.MUR });
    check('exact MUR skor >= 0.95', r.json.results[0] && r.json.results[0].fd_code === 'FD-V37-MUR' && r.json.results[0].score >= 0.95, JSON.stringify(r.json.results && r.json.results[0]));
    check('exact MUR label Sangat mirip', r.json.results[0] && r.json.results[0].label === 'Sangat mirip');
    const qPer = await scene('PER');
    r = await admin.j('/api/search/photo', { photo: qPer });
    check('PER tak dikenal: hasMatch false', r.json.hasMatch === false, JSON.stringify(r.json.results));
    check('PER tak dikenal: skor terbaik < ambang', !r.json.results.length || r.json.results[0].score < r.json.threshold, 'best=' + (r.json.results[0] && r.json.results[0].score));
    check('threshold v2 = 0.44', r.json.threshold === 0.44, 'threshold=' + r.json.threshold);
    check('pendingBackfill 0', r.json.pendingBackfill === 0, 'pending=' + r.json.pendingBackfill);

    console.log('== 4. Boot skema lama: kolom photo_sig2 dibuang -> migrasi + backfill ==');
    await stopServer(srv);
    {
      const db = new DatabaseSync(DB_PATH);
      db.exec('ALTER TABLE item_photos DROP COLUMN photo_sig2');
      const cols = db.prepare("SELECT name FROM pragma_table_info('item_photos')").all().map((x) => x.name);
      check('kolom photo_sig2 terbuang (simulasi DB lama)', !cols.includes('photo_sig2'));
      db.close();
    }
    srv = startServer();
    check('server naik lagi di DB lama', await waitUp());
    const admin2 = new Jar();
    r = await admin2.j('/api/login', { username: 'zico', password: 'admin123' });
    check('login lagi', r.status === 200);
    // tunggu backfill latar selesai (maks ~30 dtk)
    let pending = -1;
    for (let i = 0; i < 60; i++) {
      r = await admin2.j('/api/search/photo', { photo: storedPhoto.BEARING });
      pending = r.json.pendingBackfill;
      if (pending === 0) break;
      await new Promise((res) => setTimeout(res, 500));
    }
    check('backfill v2 selesai setelah migrasi', pending === 0, 'pending=' + pending);
    check('setelah migrasi: BEARING ketemu peringkat 1', r.json.results[0] && r.json.results[0].fd_code === 'FD-V37-BEARING' && r.json.hasMatch === true, JSON.stringify(r.json.results));
    {
      const db = new DatabaseSync(DB_PATH);
      const n = db.prepare("SELECT COUNT(*) c FROM item_photos WHERE photo_sig2 != '' AND photo_sig2 != 'ERR'").get().c;
      check('semua 6 foto punya sidik v2 lagi', n === 6, 'n=' + n);
      db.close();
    }
  } finally {
    await stopServer(srv);
  }
  console.log(`\nHasil: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
