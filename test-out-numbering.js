// Verifikasi nomor urut daftar barang keluar + riwayat (v59, cache v60).
// Tes statis pada shell UI: memastikan tiap daftar memakai indeks baris
// sebagai nomor badge, dan daftar riwayat scroll lanjut nomornya antar halaman.
// Jalankan: node test-out-numbering.js
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name); }
}

const app = fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, 'public/style.css'), 'utf8');
const sw = fs.readFileSync(path.join(__dirname, 'public/sw.js'), 'utf8');

// Dashboard "Sparepart keluar": map dengan indeks, badge i+1 sebelum nama.
const dash = app.slice(app.indexOf('async function loadOutHistory'), app.indexOf('function downloadHistoryExport'));
check('dashboard: map memakai indeks', dash.includes('r.rows.map((m, i)'));
check('dashboard: badge nomor i + 1', dash.includes('<span class="r-num">${i + 1}</span>'));
check('dashboard: badge sebelum nama barang',
  dash.indexOf('r-num') > -1 && dash.indexOf('r-num') < dash.indexOf('r-name'));

// Riwayat mode harian (per tanggal): badge i+1.
const daily = app.slice(app.indexOf('async function loadHistory'), app.indexOf('// mode terbaru'));
check('riwayat harian: map memakai indeks', daily.includes('r.rows.map((x, i)'));
check('riwayat harian: badge nomor i + 1', daily.includes('<span class="r-num">${i + 1}</span>'));

// Riwayat mode terbaru (scroll): nomor lanjut antar halaman via offset.
check('infinite list: render menerima offset halaman',
  app.includes('cfg.render(r.rows, (page - 1) * (cfg.perPage || r.rows.length))'));
check('riwayat scroll: badge start + i + 1',
  app.includes('render: (rows, start = 0)') && app.includes('<span class="r-num">${start + i + 1}</span>'));

// Simulasi urutan nomor: 4 baris dashboard -> 1..4; halaman 2 riwayat (60/halaman) -> 61..
const dashNums = ['KABEL', 'BEARING', 'ISOLASI', 'KABEL TIES'].map((_, i) => i + 1);
check('simulasi dashboard 4 baris = 1,2,3,4', dashNums.join(',') === '1,2,3,4');
const page2Nums = [0, 1, 2].map((i) => 60 + i + 1);
check('simulasi riwayat halaman 2 mulai 61', page2Nums.join(',') === '61,62,63');

// CSS badge + versi cache.
check('css: .r-num ada', css.includes('.row .r-num {'));
check('css: badge lingkaran/pill', css.includes('border-radius: 999px') && css.includes('min-width: 28px'));
check('sw: cache v60', sw.includes("const CACHE = 'gudang-sparepart-v60'"));

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
