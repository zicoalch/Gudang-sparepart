// Verifikasi kontras mode gelap (v61): tidak ada putih-di-atas-putih.
// Cek aturan CSS + hitung rasio kontras WCAG pasangan warna kunci dua tema.
// Jalankan: node test-dark-contrast.js
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}
const css = fs.readFileSync(path.join(__dirname, 'public/style.css'), 'utf8');
const sw = fs.readFileSync(path.join(__dirname, 'public/sw.js'), 'utf8');

check('color-scheme light di :root', /:root \{\s*\n\s*color-scheme: light;/.test(css));
check('color-scheme dark di media gelap', css.includes('color-scheme: dark;'));
check('tidak ada latar putih hardcoded di btn/topbar',
  !css.includes('linear-gradient(180deg, #ffffff'));
check('btn memakai var surface', /\.btn \{[^}]*background: linear-gradient\(180deg, var\(--surface\), var\(--accent-soft\)\)/.test(css));
check('topbar memakai var surface', /\.topbar \{[^}]*background: linear-gradient\(180deg, var\(--surface\), var\(--accent-soft\)\)/.test(css));
check('option select ikut tema', css.includes('select option { background: var(--surface); color: var(--text); }'));
check('placeholder terbaca', css.includes('input::placeholder, textarea::placeholder { color: var(--muted); opacity: 1; }'));
check('input/select/textarea var surface+text',
  /input, select, textarea \{[^}]*background: var\(--surface\); color: var\(--text\);/.test(css));
check('nav label var text', /\.topnav button \{[^}]*color: var\(--text\);/.test(css));
check('sw cache v61', sw.includes("const CACHE = 'gudang-sparepart-v61'"));

// Rasio kontras WCAG
function lum(hex) {
  const c = hex.replace('#', '');
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(parseInt(c.slice(0, 2), 16)) + 0.7152 * f(parseInt(c.slice(2, 4), 16)) + 0.0722 * f(parseInt(c.slice(4, 6), 16));
}
function ratio(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const pairs = [
  ['gelap: teks form/nav #eaf4fc di surface #12263f', '#eaf4fc', '#12263f'],
  ['gelap: teks di accent-soft #0c2d4d', '#eaf4fc', '#0c2d4d'],
  ['gelap: badge accent-strong #7dd3fc di accent-soft #0c2d4d', '#7dd3fc', '#0c2d4d'],
  ['gelap: placeholder muted #8fb4d4 di surface #12263f', '#8fb4d4', '#12263f'],
  ['terang: teks #0c2d4d di surface #ffffff', '#0c2d4d', '#ffffff'],
  ['terang: badge #075985 di accent-soft #e0f2fe', '#075985', '#e0f2fe'],
  ['tombol aktif: putih di #075985', '#ffffff', '#075985'],
  ['tombol aktif: putih di #0369a1', '#ffffff', '#0369a1'],
];
for (const [name, fg, bg] of pairs) {
  const r = ratio(fg, bg);
  check(name + ' >= 4.5', r >= 4.5, 'rasio ' + r.toFixed(2));
}
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
