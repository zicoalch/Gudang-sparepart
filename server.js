// Gudang Sparepart — standalone server (Node.js + SQLite)
// Jalankan:  PORT=3000 node server.js   (DB_PATH opsional, default ./data/gudang.db)
const express = require('express');
const path = require('path');
const fs = require('fs');
const https = require('https');
const os = require('os');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const XLSX = require('xlsx');
const QRCode = require('qrcode');
const Jimp = require('jimp');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'gudang.db');
const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','user')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  barcode TEXT DEFAULT '',
  fd_code TEXT DEFAULT '',
  stock REAL NOT NULL DEFAULT 0,
  rack TEXT DEFAULT '',
  unit TEXT DEFAULT 'PCS',
  shelf TEXT DEFAULT '',
  jolly_box TEXT DEFAULT '',
  category TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  photo TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_fd ON items(fd_code);
CREATE INDEX IF NOT EXISTS idx_items_barcode ON items(barcode);
CREATE INDEX IF NOT EXISTS idx_items_name ON items(name);
-- v32: satu barang boleh punya BEBERAPA foto (Admin menambah lewat form
-- Tambah/Ubah). Foto pertama (sort terkecil) adalah foto utama: disalin ke
-- items.photo/photo_hash/photo_hist supaya thumbnail inventaris, Cari pakai
-- Foto, dan backup lama tetap bekerja. Tabel baru + indeksnya aman dibuat
-- di blok skema karena tabel dan kolomnya lahir bersamaan.
CREATE TABLE IF NOT EXISTS item_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  photo TEXT NOT NULL,
  photo_hash TEXT DEFAULT '',
  photo_hist TEXT DEFAULT '',
  photo_sig2 TEXT DEFAULT '',
  photo_sig3 TEXT DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_photos_item ON item_photos(item_id, sort, id);
CREATE TABLE IF NOT EXISTS moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('in','out','adjust')),
  qty REAL NOT NULL,
  balance REAL NOT NULL,
  machine TEXT DEFAULT '',
  taken_by TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_moves_item ON moves(item_id, date, id);
CREATE INDEX IF NOT EXISTS idx_moves_date ON moves(date, id);
CREATE TABLE IF NOT EXISTS so_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  counted REAL NOT NULL,
  system_stock REAL NOT NULL,
  diff REAL NOT NULL,
  username TEXT DEFAULT '',
  adjusted INTEGER NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  session_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_so_date ON so_records(date, id);
CREATE INDEX IF NOT EXISTS idx_so_item ON so_records(item_id, date);
-- Satu sesi SO = satu judul/keterangan (diisi sekali saat Buat SO), berisi
-- banyak barang. Barang yang masih proses SO tersimpan di sesi yang masih
-- terbuka dan baru pindah ke History SO setelah sesi diselesaikan.
CREATE TABLE IF NOT EXISTS so_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  closed_at TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_so_sessions_date ON so_sessions(date, id);
CREATE INDEX IF NOT EXISTS idx_so_sessions_status ON so_sessions(status);
CREATE TABLE IF NOT EXISTS tools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS loans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_id INTEGER REFERENCES tools(id) ON DELETE SET NULL,
  qty INTEGER NOT NULL,
  borrower TEXT NOT NULL,
  borrowed_by TEXT NOT NULL DEFAULT '',
  machine TEXT DEFAULT '',
  borrowed_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  returned_at TEXT DEFAULT '',
  returned_by TEXT DEFAULT '',
  return_photo TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'dipinjam' CHECK (status IN ('dipinjam','dikembalikan'))
);
-- Indeks loans dibuat SETELAH migrasi di bawah (skema lama belum punya tool_id).
-- Peminjaman dibawa supplier: part inventaris dibawa keluar (contoh/service),
-- mengurangi stok sementara; kembali → stok pulih; bisa ditandai tidak kembali.
-- Bisa juga untuk part NON-STOK (kode tidak ada di inventaris): dicatat manual
-- dengan item_id NULL + manual_name/manual_code, tanpa perubahan stok.
-- Jatuh tempo TIDAK disimpan — dihitung dinamis dari taken_at + setting
-- pengingat aktif (supplier_reminder_days), supaya mengubah setting langsung
-- mengevaluasi ulang semua pinjaman supplier yang masih aktif.
CREATE TABLE IF NOT EXISTS supplier_loans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
  manual_name TEXT DEFAULT '',
  manual_code TEXT DEFAULT '',
  qty INTEGER NOT NULL,
  supplier TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'contoh' CHECK (purpose IN ('contoh','service')),
  taken_by TEXT NOT NULL DEFAULT '',
  taken_at TEXT NOT NULL,
  returned_at TEXT DEFAULT '',
  returned_by TEXT DEFAULT '',
  return_photo TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'dibawa' CHECK (status IN ('dibawa','dikembalikan','tidak_kembali'))
);
CREATE INDEX IF NOT EXISTS idx_supplier_loans_item ON supplier_loans(item_id);
CREATE INDEX IF NOT EXISTS idx_supplier_loans_status ON supplier_loans(status, taken_at);
-- Pengaturan aplikasi (key-value). Saat ini: supplier_reminder_days (1–30, default 2).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
`);

// migrasi: kolom sidik foto (perceptual hash + histogram warna) untuk "Cari pakai Foto"
for (const col of ['photo_hash TEXT DEFAULT \'\'', 'photo_hist TEXT DEFAULT \'\'']) {
  const name = col.split(' ')[0];
  const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('items') WHERE name = ?").get(name).c;
  if (!has) db.exec('ALTER TABLE items ADD COLUMN ' + col);
}

// migrasi v37: sidik foto generasi 2 (JSON: sidik global pHash/dHash/grid +
// deskriptor fitur FAST/BRIEF) untuk "Cari pakai Foto" yang lebih akurat.
// Kolom aditif saja; isinya di-backfill bertahap dari foto tersimpan.
{
  const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('item_photos') WHERE name = 'photo_sig2'").get().c;
  if (!has) db.exec("ALTER TABLE item_photos ADD COLUMN photo_sig2 TEXT DEFAULT ''");
}

// migrasi v38: sidik foto generasi 3 (embedding DINOv2 + peta tepi bentuk +
// deskriptor fitur zoom) untuk "Cari pakai Foto". Kolom aditif; di-backfill
// bertahap setelah model embedding siap diunduh saat boot.
{
  const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('item_photos') WHERE name = 'photo_sig3'").get().c;
  if (!has) db.exec("ALTER TABLE item_photos ADD COLUMN photo_sig3 TEXT DEFAULT ''");
}

// migrasi v32 multi-foto: foto lama di items.photo dipindah menjadi foto
// pertama di item_photos (sekali saja per barang — barang yang sudah punya
// baris item_photos dilewati, jadi boot ulang tidak menduplikasi).
{
  const rows = db.prepare(`SELECT i.id, i.photo, i.photo_hash, i.photo_hist FROM items i
    WHERE i.photo IS NOT NULL AND TRIM(i.photo) != ''
      AND NOT EXISTS (SELECT 1 FROM item_photos p WHERE p.item_id = i.id)`).all();
  const ins = db.prepare('INSERT INTO item_photos (item_id, photo, photo_hash, photo_hist, sort, created_at) VALUES (?,?,?,?,0,?)');
  for (const r of rows) ins.run(r.id, r.photo, r.photo_hash || '', r.photo_hist || '', new Date().toISOString());
}

// migrasi loans lama (item_id -> tool_id): peminjaman tools kini berbasis nama
// tools saja, bukan barang inventaris. Tabel loans saat ini kosong di semua DB,
// jadi skema lama bisa di-drop; bila ternyata berisi data, migrasikan dengan
// membuat satu tool per nama barang yang pernah dipinjam — tidak ada pinjaman
// yang hilang.
{
  const cols = db.prepare("SELECT name FROM pragma_table_info('loans')").all().map((r) => r.name);
  if (cols.includes('item_id')) {
    const n = db.prepare('SELECT COUNT(*) c FROM loans').get().c;
    const newLoansSql = `CREATE TABLE loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_id INTEGER REFERENCES tools(id) ON DELETE SET NULL,
      qty INTEGER NOT NULL,
      borrower TEXT NOT NULL,
      borrowed_by TEXT NOT NULL DEFAULT '',
      machine TEXT DEFAULT '',
      borrowed_at TEXT NOT NULL,
      due_at TEXT NOT NULL,
      returned_at TEXT DEFAULT '',
      returned_by TEXT DEFAULT '',
      return_photo TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'dipinjam' CHECK (status IN ('dipinjam','dikembalikan'))
    )`;
    if (n === 0) {
      db.exec('DROP TABLE loans');
      db.exec(newLoansSql);
    } else {
      db.exec(newLoansSql.replace('CREATE TABLE loans', 'CREATE TABLE loans_new'));
      const rows = db.prepare('SELECT * FROM loans').all();
      for (const r of rows) {
        const item = db.prepare('SELECT name FROM items WHERE id = ?').get(r.item_id);
        const toolName = (item && item.name) || ('Barang #' + r.item_id);
        let tool = db.prepare('SELECT id FROM tools WHERE name = ? COLLATE NOCASE').get(toolName);
        if (!tool) tool = { id: db.prepare('INSERT INTO tools (name, created_at, created_by) VALUES (?,?,?)').run(toolName, nowIso(), 'migrasi').lastInsertRowid };
        db.prepare(`INSERT INTO loans_new (id, tool_id, qty, borrower, borrowed_by, borrowed_at, due_at, returned_at, returned_by, return_photo, status)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(r.id, tool.id, r.qty, r.borrower, r.borrowed_by, r.borrowed_at, r.due_at, r.returned_at, r.returned_by, r.return_photo, r.status);
      }
      db.exec('DROP TABLE loans');
      db.exec('ALTER TABLE loans_new RENAME TO loans');
    }
    db.exec('DROP INDEX IF EXISTS idx_loans_item');
    db.exec('CREATE INDEX IF NOT EXISTS idx_loans_tool ON loans(tool_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_loans_status ON loans(status, due_at)');
  }
}

// migrasi: kolom mesin yang digunakan untuk peminjaman tools (opsional).
// ADD COLUMN saja — tabel loans kini berisi data user, jangan drop/recreate.
{
  const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('loans') WHERE name = 'machine'").get().c;
  if (!has) db.exec("ALTER TABLE loans ADD COLUMN machine TEXT DEFAULT ''");
}

// migrasi: kolom pencatat untuk pergerakan stok (dipakai detail catatan pengambilan).
// ADD COLUMN saja — tabel moves berisi data user, jangan drop/recreate.
{
  const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('moves') WHERE name = 'created_by'").get().c;
  if (!has) db.exec("ALTER TABLE moves ADD COLUMN created_by TEXT DEFAULT ''");
}

// migrasi: kolom keterangan untuk catatan SO (diisi user saat Buat SO).
// ADD COLUMN saja — tabel so_records berisi data user, jangan drop/recreate.
{
  const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('so_records') WHERE name = 'note'").get().c;
  if (!has) db.exec("ALTER TABLE so_records ADD COLUMN note TEXT DEFAULT ''");
}

// migrasi: sesi SO — satu judul untuk banyak barang. Catatan lama yang belum
// punya sesi disatukan per (tanggal, keterangan) menjadi satu sesi tertutup,
// supaya History SO menampilkan judul/keterangan seperti dulu.
// ADD COLUMN saja; pengelompokan hanya menyentuh catatan dengan session_id NULL.
{
  const has = db.prepare("SELECT COUNT(*) c FROM pragma_table_info('so_records') WHERE name = 'session_id'").get().c;
  if (!has) db.exec("ALTER TABLE so_records ADD COLUMN session_id INTEGER");
  const groups = db.prepare("SELECT date, note FROM so_records WHERE session_id IS NULL GROUP BY date, note").all();
  for (const g of groups) {
    const title = (g.note || '').trim() || 'SO TANPA JUDUL';
    const ins = db.prepare("INSERT INTO so_sessions (title, date, status, created_at) VALUES (?, ?, 'closed', ?)").run(title, g.date, new Date().toISOString());
    db.prepare("UPDATE so_records SET session_id = ? WHERE session_id IS NULL AND date = ? AND note = ?").run(ins.lastInsertRowid, g.date, g.note);
  }
  // Indeks session_id dibuat di sini (setelah kolom dijamin ada) — kalau
  // dibuat di blok skema di atas, boot gagal di DB lama: CREATE TABLE
  // IF NOT EXISTS tidak menambah kolom, jadi indeksnya menunjuk kolom
  // yang belum ada dan server crash sebelum migrasi jalan.
  db.exec('CREATE INDEX IF NOT EXISTS idx_so_session ON so_records(session_id, id)');
}

// Indeks loans — dibuat di sini (setelah migrasi) supaya DB lama yang skema
// loans-nya masih item_id tidak gagal saat blok CREATE TABLE di atas jalan.
db.exec('CREATE INDEX IF NOT EXISTS idx_loans_tool ON loans(tool_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_loans_status ON loans(status, due_at)');

// migrasi v29-desimal: stok boleh pecahan (6.5 MTR — data SAP) — items.stock,
// moves.qty/balance, so_records.counted/system_stock/diff dari INTEGER ke REAL.
// SQLite tidak bisa ALTER COLUMN type: rebuild tabel (baru → salin data → drop
// lama → rename), lalu buat ulang indeksnya DI SINI (bukan di blok skema —
// pelajaran insiden v24). Deteksi via pragma_table_info; DB yang sudah REAL
// dilewati. Data TIDAK berubah nilainya (INTEGER lama tetap tersimpan utuh).
{
  const needReal = (table, col) => {
    const row = db.prepare(`SELECT type FROM pragma_table_info('${table}') WHERE name = ?`).get(col);
    return row && String(row.type).toUpperCase() === 'INTEGER';
  };
  const rebuild = (table, createNewSql, indexSqls) => {
    const cols = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((r) => r.name);
    const colList = cols.join(', ');
    // PENTING: matikan foreign_keys SELAMA rebuild (di luar transaksi —
    // PRAGMA ini no-op di dalam transaksi). Kalau tidak, DROP TABLE items
    // menjalankan DELETE implisit yang memicu ON DELETE CASCADE dan
    // MENGHAPUS seluruh moves + so_records (terbukti di tes migrasi v29).
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(createNewSql);
      db.exec(`INSERT INTO ${table}_new (${colList}) SELECT ${colList} FROM ${table}`);
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`);
      for (const ix of indexSqls) db.exec(ix);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} db.exec('PRAGMA foreign_keys = ON'); throw e; }
    db.exec('PRAGMA foreign_keys = ON');
  };
  if (needReal('items', 'stock')) {
    rebuild('items', `CREATE TABLE items_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      barcode TEXT DEFAULT '',
      fd_code TEXT DEFAULT '',
      stock REAL NOT NULL DEFAULT 0,
      rack TEXT DEFAULT '',
      unit TEXT DEFAULT 'PCS',
      shelf TEXT DEFAULT '',
      jolly_box TEXT DEFAULT '',
      category TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      photo TEXT DEFAULT '',
      photo_hash TEXT DEFAULT '',
      photo_hist TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`, [
      'CREATE INDEX IF NOT EXISTS idx_items_fd ON items(fd_code)',
      'CREATE INDEX IF NOT EXISTS idx_items_barcode ON items(barcode)',
      'CREATE INDEX IF NOT EXISTS idx_items_name ON items(name)',
    ]);
  }
  if (needReal('moves', 'qty') || needReal('moves', 'balance')) {
    rebuild('moves', `CREATE TABLE moves_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('in','out','adjust')),
      qty REAL NOT NULL,
      balance REAL NOT NULL,
      machine TEXT DEFAULT '',
      taken_by TEXT DEFAULT '',
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      created_by TEXT DEFAULT ''
    )`, [
      'CREATE INDEX IF NOT EXISTS idx_moves_item ON moves(item_id, date, id)',
      'CREATE INDEX IF NOT EXISTS idx_moves_date ON moves(date, id)',
    ]);
  }
  if (needReal('so_records', 'counted') || needReal('so_records', 'system_stock') || needReal('so_records', 'diff')) {
    rebuild('so_records', `CREATE TABLE so_records_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      counted REAL NOT NULL,
      system_stock REAL NOT NULL,
      diff REAL NOT NULL,
      username TEXT DEFAULT '',
      adjusted INTEGER NOT NULL DEFAULT 0,
      note TEXT DEFAULT '',
      session_id INTEGER,
      created_at TEXT NOT NULL
    )`, [
      'CREATE INDEX IF NOT EXISTS idx_so_date ON so_records(date, id)',
      'CREATE INDEX IF NOT EXISTS idx_so_item ON so_records(item_id, date)',
      'CREATE INDEX IF NOT EXISTS idx_so_session ON so_records(session_id, id)',
    ]);
  }
}

// ---------- helpers ----------
const LOW_STOCK = 5; // stok <= 5 (dan > 0) dianggap menipis
function nowIso() { return new Date().toISOString(); }
function todayLocal() {
  // Tanggal kalender di WIB (Asia/Jakarta). Server jalan di UTC, sedangkan
  // pengguna di WIB — memakai tanggal server menggeser hari pada 00:00–07:00 WIB
  // sehingga catatan SO tersimpan di tanggal yang salah dan tidak muncul di daftar.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function parseMoveDate(input) {
  // Tanggal pengambilan BOLEH back-date (kemarin dst) — user sering mencatat
  // pengambilan kemarin pada hari ini. Kosong = hari ini (perilaku lama).
  // Yang tidak boleh: format bukan YYYY-MM-DD, tanggal kalender tidak valid,
  // dan tanggal di masa depan (dibandingkan dengan hari ini di WIB).
  if (input === undefined || input === null || String(input).trim() === '') return { date: todayLocal() };
  const s = String(input).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return { error: 'Tanggal tidak valid (format YYYY-MM-DD).' };
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return { error: 'Tanggal tidak valid.' };
  if (s > todayLocal()) return { error: 'Tanggal tidak boleh di masa depan.' };
  return { date: s };
}
function timeWIB(iso) {
  // Jam (HH:MM) dalam WIB dari timestamp ISO (UTC). Jangan iris langsung dari
  // ISO — itu jam UTC, 7 jam lebih lambat dari WIB.
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
}
function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');
}
function newSalt() { return crypto.randomBytes(16).toString('hex'); }
function newToken() { return crypto.randomBytes(32).toString('hex'); }
function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function withTx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
}
function ok(res, data) { return res.json(Object.assign({ ok: true }, data || {})); }
function fail(res, status, msg) { return res.status(status).json({ ok: false, error: msg }); }

function getSessionAccount(req) {
  const cookies = parseCookies(req);
  const token = cookies.gs_session;
  if (!token) return null;
  const row = db.prepare('SELECT s.*, a.username, a.role FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ?').get(token);
  if (!row) return null;
  if (row.expires_at < nowIso()) { db.prepare('DELETE FROM sessions WHERE id = ?').run(token); return null; }
  return { id: row.account_id, username: row.username, role: row.role };
}
function requireAuth(req, res, next) {
  const acc = getSessionAccount(req);
  if (!acc) return fail(res, 401, 'Belum login. Silakan login dulu.');
  req.account = acc;
  next();
}
function requireAdmin(req, res, next) {
  if (req.account.role !== 'admin') return fail(res, 403, 'Hanya Admin yang boleh melakukan ini.');
  next();
}
function upperName(s) { return String(s || '').trim().toUpperCase(); }
function cleanStr(s) { return String(s == null ? '' : s).trim(); }

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
// raw body untuk upload file impor (.xlsx/.csv)
app.use('/api/import/upload', express.raw({ type: '*/*', limit: '25mb' }));

// ---------- status / setup / auth ----------
app.get('/api/status', (req, res) => {
  const n = db.prepare('SELECT COUNT(*) c FROM accounts').get().c;
  // ukuran disk data (db + wal + file lain di folder data, termasuk model foto)
  let diskBytes = 0;
  try {
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else diskBytes += fs.statSync(p).size;
    } };
    walk(path.dirname(DB_PATH));
  } catch (_) {}
  let dbBytes = 0;
  try { dbBytes = fs.statSync(DB_PATH).size; } catch (_) {}
  ok(res, { setupNeeded: n === 0, loggedIn: !!getSessionAccount(req), embReady: embState === 'ready', embState, diskBytes, dbBytes });
});

app.post('/api/setup', (req, res) => {
  const n = db.prepare('SELECT COUNT(*) c FROM accounts').get().c;
  if (n > 0) return fail(res, 400, 'Admin sudah dibuat. Gunakan layar login.');
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm || password);
  if (password.length < 4) return fail(res, 400, 'Password minimal 4 karakter.');
  if (password !== confirm) return fail(res, 400, 'Konfirmasi password tidak cocok.');
  const salt = newSalt();
  db.prepare('INSERT INTO accounts (username, password_hash, salt, role, created_at) VALUES (?,?,?,? ,?)')
    .run('zico', hashPassword(password, salt), salt, 'admin', nowIso());
  ok(res, { message: 'Akun Admin zico berhasil dibuat. Silakan login.' });
});

app.post('/api/login', (req, res) => {
  const username = cleanStr(req.body.username).toLowerCase();
  const password = String(req.body.password || '');
  const acc = db.prepare('SELECT * FROM accounts WHERE lower(username) = ?').get(username);
  if (!acc || hashPassword(password, acc.salt) !== acc.password_hash) {
    return fail(res, 401, 'Username atau password salah.');
  }
  const token = newToken();
  const exp = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (id, account_id, created_at, expires_at) VALUES (?,?,?,?)')
    .run(token, acc.id, nowIso(), exp);
  res.cookie('gs_session', token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 30 * 24 * 3600 * 1000 });
  ok(res, { username: acc.username, role: acc.role });
});

app.post('/api/logout', requireAuth, (req, res) => {
  const token = parseCookies(req).gs_session;
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(token);
  res.clearCookie('gs_session', { path: '/' });
  ok(res, {});
});

app.get('/api/me', requireAuth, (req, res) => ok(res, { username: req.account.username, role: req.account.role }));

// ganti password sendiri — Admin saja (User tidak bisa ganti password
// sendiri; bila lupa, minta Admin mereset dari menu Akun Admin)
app.post('/api/change-password', requireAuth, requireAdmin, (req, res) => {
  const oldPw = String(req.body.oldPassword || '');
  const newPw = String(req.body.newPassword || '');
  if (newPw.length < 4) return fail(res, 400, 'Password baru minimal 4 karakter.');
  const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(req.account.id);
  if (hashPassword(oldPw, acc.salt) !== acc.password_hash) return fail(res, 400, 'Password lama salah.');
  const salt = newSalt();
  db.prepare('UPDATE accounts SET password_hash = ?, salt = ? WHERE id = ?').run(hashPassword(newPw, salt), salt, acc.id);
  // cabut semua sesi lain milik akun ini (sesi saat ini tetap jalan)
  const token = parseCookies(req).gs_session;
  db.prepare('DELETE FROM sessions WHERE account_id = ? AND id != ?').run(acc.id, token || '');
  ok(res, { message: 'Password berhasil diganti.' });
});

// ---------- manajemen akun (admin) ----------
app.get('/api/accounts', requireAuth, requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT id, username, role, created_at FROM accounts ORDER BY id').all();
  ok(res, { accounts: rows });
});

app.post('/api/accounts', requireAuth, requireAdmin, (req, res) => {
  const username = cleanStr(req.body.username).toLowerCase();
  const password = String(req.body.password || '');
  const role = req.body.role === 'admin' ? 'admin' : 'user';
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) return fail(res, 400, 'Username 3–30 karakter: huruf kecil, angka, titik, _ atau -.');
  if (password.length < 4) return fail(res, 400, 'Password minimal 4 karakter.');
  const exists = db.prepare('SELECT id FROM accounts WHERE lower(username) = ?').get(username);
  if (exists) return fail(res, 400, 'Username sudah dipakai.');
  const salt = newSalt();
  const r = db.prepare('INSERT INTO accounts (username, password_hash, salt, role, created_at) VALUES (?,?,?,?,?)')
    .run(username, hashPassword(password, salt), salt, role, nowIso());
  ok(res, { id: r.lastInsertRowid, username, role });
});

app.post('/api/accounts/:id/password', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const newPw = String(req.body.password || '');
  if (newPw.length < 4) return fail(res, 400, 'Password baru minimal 4 karakter.');
  const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
  if (!acc) return fail(res, 404, 'Akun tidak ditemukan.');
  const salt = newSalt();
  db.prepare('UPDATE accounts SET password_hash = ?, salt = ? WHERE id = ?').run(hashPassword(newPw, salt), salt, id);
  db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
  ok(res, { message: 'Password akun ' + acc.username + ' berhasil diganti.' });
});

app.delete('/api/accounts/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
  if (!acc) return fail(res, 404, 'Akun tidak ditemukan.');
  if (acc.role === 'admin') return fail(res, 400, 'Akun Admin tidak bisa dihapus.');
  if (acc.id === req.account.id) return fail(res, 400, 'Tidak bisa menghapus akun sendiri.');
  db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  ok(res, { message: 'Akun ' + acc.username + ' dihapus.' });
});

// ---------- dashboard / statistik ----------
app.get('/api/stats', requireAuth, (req, res) => {
  const items = db.prepare('SELECT COUNT(*) c FROM items').get().c;
  const units = db.prepare('SELECT COALESCE(SUM(stock),0) s FROM items').get().s;
  const low = db.prepare('SELECT COUNT(*) c FROM items WHERE stock > 0 AND stock <= ?').get(LOW_STOCK).c;
  const out = db.prepare('SELECT COUNT(*) c FROM items WHERE stock <= 0').get().c;
  const racks = db.prepare("SELECT COUNT(DISTINCT rack) c FROM items WHERE rack IS NOT NULL AND trim(rack) != ''").get().c;
  const boxes = db.prepare("SELECT COUNT(DISTINCT jolly_box) c FROM items WHERE jolly_box IS NOT NULL AND trim(jolly_box) != ''").get().c;
  const withPhoto = db.prepare('SELECT COUNT(DISTINCT item_id) c FROM item_photos').get().c;
  // jumlah per tabel lain — dipakai kartu konfirmasi "Hapus Semua Data"
  const moves = db.prepare('SELECT COUNT(*) c FROM moves').get().c;
  const loans = db.prepare('SELECT COUNT(*) c FROM loans').get().c;
  const supplierLoans = db.prepare('SELECT COUNT(*) c FROM supplier_loans').get().c;
  const soRecords = db.prepare('SELECT COUNT(*) c FROM so_records').get().c;
  const tools = db.prepare('SELECT COUNT(*) c FROM tools').get().c;
  ok(res, { items, units, low, out, racks, boxes, withPhoto, moves, loans, supplierLoans, soRecords, tools });
});

// ---------- YOI / MOI ----------
// MOI (Months of Inventory) = stok saat ini / rata-rata pemakaian per bulan.
// YOI (Years of Inventory) = MOI / 12.
// Rata-rata pemakaian = total pengambilan (kind='out') dibagi jumlah bulan sejak
// pengambilan pertama tercatat. 1 bulan = 30 hari, dibulatkan ke atas, minimal 1 bulan.
// Koreksi opname impor Excel bukan pemakaian, jadi tidak dihitung.
// Peminjaman tools bukan pemakaian (tools tidak tercatat di moves).
// Part yang dibawa supplier juga bukan pemakaian: "Dibawa supplier (…)"
// mengurangi stok sementara dan "Kembali dari supplier" mengembalikannya.
function usageStats(itemId, stock) {
  const row = db.prepare(`SELECT COALESCE(SUM(qty),0) AS total_out, MIN(date) AS first_date
    FROM moves WHERE item_id = ? AND kind = 'out' AND note != 'Opname impor Excel' AND note != 'Opname (SO)' AND note != 'Pinjam' AND note NOT LIKE 'Dibawa supplier%'`).get(itemId);
  const totalOut = row.total_out || 0;
  if (!totalOut || !row.first_date) {
    return { hasHistory: false, totalOut: 0, months: 0, avgPerMonth: 0, moi: null, yoi: null, firstDate: null };
  }
  const first = new Date(row.first_date + 'T00:00:00');
  const today = new Date(todayLocal() + 'T00:00:00');
  const days = Math.max(0, Math.round((today - first) / 86400000));
  const months = Math.max(1, Math.ceil(days / 30));
  const avgPerMonth = totalOut / months;
  const moi = avgPerMonth > 0 ? stock / avgPerMonth : null;
  return { hasHistory: true, totalOut, months, avgPerMonth, moi, yoi: moi == null ? null : moi / 12, firstDate: row.first_date };
}

// ---------- cari pakai foto (perceptual hash + histogram warna) ----------
// Sidik foto: dHash 64-bit (grayscale 9x8, bandingkan piksel bersebelahan) +
// histogram warna 64 bin (kuantisasi 4 level per kanal RGB, ternormalisasi).
// Skor kemiripan = 0.4 * (1 - hamming/64) + 0.6 * irisan histogram.
// Ambang "cukup mirip": 0.60 (dikalibrasi: foto sama persis = 1.00, foto sama
// di-crop/diputar ≈ 0.64–0.65, foto tak berhubungan ≈ 0.37–0.46).
const PHOTO_SIM_THRESHOLD = 0.6;
async function computePhotoSignature(buf) {
  const img = await Jimp.read(buf);
  const g = img.clone().resize(9, 8).grayscale();
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const a = Jimp.intToRGBA(g.getPixelColor(x, y)).r;
      const b = Jimp.intToRGBA(g.getPixelColor(x + 1, y)).r;
      hash = (hash << 1n) | (a > b ? 1n : 0n);
    }
  }
  const h = img.clone().resize(32, 32);
  const bins = new Array(64).fill(0);
  h.scan(0, 0, h.bitmap.width, h.bitmap.height, function (x, y, idx) {
    const r = this.bitmap.data[idx] >> 6, gg = this.bitmap.data[idx + 1] >> 6, b = this.bitmap.data[idx + 2] >> 6;
    bins[(r << 4) | (gg << 2) | b]++;
  });
  const total = h.bitmap.width * h.bitmap.height;
  return { hash: hash.toString(16).padStart(16, '0'), hist: bins.map((v) => v / total) };
}
function signatureFromDataUri(dataUri) {
  const m = /^data:image\/[a-zA-Z+]+;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUri || '').trim());
  if (!m) return null;
  return Buffer.from(m[1], 'base64');
}
async function signatureForPhoto(dataUri) {
  const buf = signatureFromDataUri(dataUri);
  if (!buf) return null;
  try { return await computePhotoSignature(buf); } catch (_) { return null; }
}
// v34: perkecil foto sebelum disimpan — maks 800px, JPEG q72 (turun ke q58
// bila masih besar). Hanya foto yang data URI-nya melewati ambang yang
// disentuh; foto kecil dibiarkan apa adanya. Gagal decode → foto asli.
const PHOTO_SHRINK_THRESHOLD = 300000; // panjang data URI (~225 KB biner)
async function shrinkPhoto(dataUri) {
  if (!dataUri || typeof dataUri !== 'string' || dataUri.length <= PHOTO_SHRINK_THRESHOLD) return dataUri;
  const buf = signatureFromDataUri(dataUri);
  if (!buf) return dataUri;
  try {
    const img = await Jimp.read(buf);
    const m = Math.max(img.bitmap.width, img.bitmap.height);
    if (m > 800) img.resize(Math.max(1, Math.round(img.bitmap.width * 800 / m)), Math.max(1, Math.round(img.bitmap.height * 800 / m)));
    img.quality(72);
    let out = await img.getBase64Async(Jimp.MIME_JPEG);
    if (out.length > PHOTO_SHRINK_THRESHOLD) { img.quality(58); out = await img.getBase64Async(Jimp.MIME_JPEG); }
    return out.length < dataUri.length ? out : dataUri;
  } catch (_) { return dataUri; }
}
function hammingHex(a, b) {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}
function photoScore(query, stored) {
  const ham = hammingHex(query.hash, stored.hash);
  const hist = JSON.parse(stored.hist);
  let inter = 0;
  for (let i = 0; i < 64; i++) inter += Math.min(query.hist[i], hist[i]);
  return 0.4 * (1 - ham / 64) + 0.6 * inter;
}
// ---------- cari pakai foto v2 (v37) ----------
// Algoritma lama (dHash 9x8 + histogram warna global) terlalu didominasi
// latar: barang berbeda yang difoto di rak/meja yang sama skornya tinggi
// sehingga hasil sering salah. v2 memakai dua lapis:
//  1) Sidik global pada potongan persegi tengah: pHash DCT 64-bit +
//     dHash 256-bit + grid warna 4x4 (spasial, sel tengah berbobot lebih).
//     Dipakai menyaring kandidat (query dicoba 4 rotasi x 2 potongan).
//  2) Pencocokan fitur lokal FAST + deskriptor BRIEF berorientasi, diveri-
//     fikasi RANSAC kemiripan (rotasi+skala+geser): menghitung titik khas
//     barang yang benar-benar cocok, bukan latarnya.
// Skor akhir = 0.66 * min(1, skorFitur*2.4) + 0.34 * skorGlobal.
// Ambang "cukup mirip" 0.44 (kalibrasi adegan gudang sintetis berlatar
// bervariasi: 35/36 query barang benar jadi peringkat 1; tak ada barang
// salah yang melewati ambang; barang tak dikenal skor 0.38).
const PHOTO2_THRESHOLD = 0.44;
function centerSquareImg(img) {
  const m = Math.min(img.bitmap.width, img.bitmap.height);
  const x = Math.round((img.bitmap.width - m) / 2), y = Math.round((img.bitmap.height - m) / 2);
  return img.clone().crop(x, y, m, m);
}
function dct2d32(m) {
  const N = 32;
  const tmp = Array.from({ length: N }, () => new Array(N).fill(0));
  const out = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let y = 0; y < N; y++) for (let u = 0; u < N; u++) { let s = 0; for (let x = 0; x < N; x++) s += m[y][x] * Math.cos((2 * x + 1) * u * Math.PI / (2 * N)); tmp[y][u] = s; }
  for (let x = 0; x < N; x++) for (let v = 0; v < N; v++) { let s = 0; for (let y = 0; y < N; y++) s += tmp[y][x] * Math.cos((2 * y + 1) * v * Math.PI / (2 * N)); out[v][x] = s; }
  return out;
}
function sigFromSquareV2(sq) {
  const g32 = sq.clone().resize(32, 32).grayscale();
  const m = [];
  for (let y = 0; y < 32; y++) { m.push([]); for (let x = 0; x < 32; x++) m[y].push(Jimp.intToRGBA(g32.getPixelColor(x, y)).r); }
  const d = dct2d32(m);
  const block = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) block.push(d[y][x]);
  const sorted = block.slice(1).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  let p = 0n;
  for (let i = 0; i < 64; i++) p = (p << 1n) | (block[i] > med ? 1n : 0n);
  const g17 = sq.clone().resize(17, 16).grayscale();
  let dh = 0n;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const a = Jimp.intToRGBA(g17.getPixelColor(x, y)).r, b = Jimp.intToRGBA(g17.getPixelColor(x + 1, y)).r;
    dh = (dh << 1n) | (a > b ? 1n : 0n);
  }
  // hash tepi: magnitudo gradien (Sobel sederhana) -> dHash 256-bit.
  // Membantu barang polos bertekstur minim yang kontur bentuknya kuat.
  const ge = sq.clone().resize(34, 32).grayscale();
  const mag = [];
  for (let y = 0; y < 32; y++) {
    mag.push([]);
    for (let x = 0; x < 32; x++) {
      const gx = Jimp.intToRGBA(ge.getPixelColor(x + 2, y)).r - Jimp.intToRGBA(ge.getPixelColor(x, y)).r;
      const gy = Jimp.intToRGBA(ge.getPixelColor(x + 1, Math.min(31, y + 1))).r - Jimp.intToRGBA(ge.getPixelColor(x + 1, Math.max(0, y - 1))).r;
      mag[y].push(Math.abs(gx) + Math.abs(gy));
    }
  }
  let eh = 0n;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    let a = 0, b = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) { a += mag[y * 2 + dy][x * 2 + dx]; b += mag[y * 2 + dy][x * 2 + dx + 1]; }
    eh = (eh << 1n) | (a > b ? 1n : 0n);
  }
  const c64 = sq.clone().resize(64, 64);
  const grid = [];
  for (let gy = 0; gy < 4; gy++) for (let gx = 0; gx < 4; gx++) {
    let r = 0, g = 0, b = 0;
    for (let y = gy * 16; y < gy * 16 + 16; y++) for (let x = gx * 16; x < gx * 16 + 16; x++) { const px = Jimp.intToRGBA(c64.getPixelColor(x, y)); r += px.r; g += px.g; b += px.b; }
    grid.push(Math.round(r / 256), Math.round(g / 256), Math.round(b / 256));
  }
  return { p: p.toString(16).padStart(16, '0'), d: dh.toString(16).padStart(64, '0'), e: eh.toString(16).padStart(64, '0'), c: grid };
}
function sigGlobalV2(img) {
  const sq = centerSquareImg(img);
  const m = sq.bitmap.width, cs = Math.round(m * 0.62), off = Math.round((m - cs) / 2);
  return { full: sigFromSquareV2(sq), center: sigFromSquareV2(sq.clone().crop(off, off, cs, cs)) };
}
function colorGridSim(a, b) {
  const wts = [1, 1.4, 1.4, 1, 1.4, 2, 2, 1.4, 1.4, 2, 2, 1.4, 1, 1.4, 1.4, 1];
  let sum = 0, ws = 0;
  for (let i = 0; i < 16; i++) {
    const dr = a[i * 3] - b[i * 3], dg = a[i * 3 + 1] - b[i * 3 + 1], db = a[i * 3 + 2] - b[i * 3 + 2];
    sum += wts[i] * Math.sqrt(dr * dr + dg * dg + db * db) / (255 * Math.sqrt(3)); ws += wts[i];
  }
  return 1 - sum / ws;
}
function sigScoreV2(q, s) {
  return 0.34 * (1 - hammingHex(q.p, s.p) / 64) + 0.30 * (1 - hammingHex(q.d, s.d) / 256)
    + 0.16 * (1 - hammingHex(q.e, s.e || s.d) / 256) + 0.2 * colorGridSim(q.c, s.c);
}
function globalScoreV2(qVars, sSig) {
  let best = 0;
  for (const q of qVars) for (const sv of [sSig.full, sSig.center]) { const sc = sigScoreV2(q, sv); if (sc > best) best = sc; }
  return best;
}
// --- fitur lokal: FAST + BRIEF berorientasi ---
function grayArray(img) {
  const w = img.bitmap.width, h = img.bitmap.height;
  const g = new Float32Array(w * h); const d = img.bitmap.data;
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return { g, w, h };
}
function blur3Arr({ g, w, h }) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && xx < w && yy >= 0 && yy < h) { s += g[yy * w + xx]; n++; } }
    out[y * w + x] = s / n;
  }
  return { g: out, w, h };
}
const FAST_CIRCLE = [[0,-3],[1,-3],[2,-2],[3,-1],[3,0],[3,1],[2,2],[1,3],[0,3],[-1,3],[-2,2],[-3,1],[-3,0],[-3,-1],[-2,-2],[-1,-3]];
function fastCorners({ g, w, h }, thresh = 14, arcMin = 9) {
  const corners = [];
  for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    const c = g[y * w + x];
    const vals = FAST_CIRCLE.map(([dx, dy]) => g[(y + dy) * w + x + dx]);
    let bright = 0, dark = 0;
    for (const i of [0, 4, 8, 12]) { if (vals[i] > c + thresh) bright++; else if (vals[i] < c - thresh) dark++; }
    if (bright < 3 && dark < 3) continue;
    const arc = (cmp) => { let best = 0, cur = 0; for (let i = 0; i < 32; i++) { if (cmp(vals[i % 16])) { cur++; best = Math.max(best, cur); } else cur = 0; } return best; };
    if (arc((v) => v > c + thresh) < arcMin && arc((v) => v < c - thresh) < arcMin) continue;
    let score = 0; for (const v of vals) score += Math.abs(v - c);
    corners.push({ x, y, score });
  }
  corners.sort((a, b) => b.score - a.score);
  const picked = []; const cellCount = new Map();
  for (const c of corners) {
    if (c.x < 17 || c.y < 17 || c.x >= w - 17 || c.y >= h - 17) continue;
    const gx = Math.floor(c.x / (w / 6)), gy = Math.floor(c.y / (h / 6));
    const cell = gx + ':' + gy;
    const cap = (gx >= 2 && gx <= 3 && gy >= 2 && gy <= 3) ? 80 : 26;
    if ((cellCount.get(cell) || 0) >= cap) continue;
    let ok = true;
    for (const p of picked) { const dx = p.x - c.x, dy = p.y - c.y; if (dx * dx + dy * dy < 25) { ok = false; break; } }
    if (ok) { picked.push(c); cellCount.set(cell, (cellCount.get(cell) || 0) + 1); }
    if (picked.length >= 520) break;
  }
  return picked;
}
const BRIEF_PATTERN = (() => {
  let seed = 1234567;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;
  const pairs = [];
  for (let i = 0; i < 256; i++) pairs.push([Math.round(gauss() * 15), Math.round(gauss() * 15), Math.round(gauss() * 15), Math.round(gauss() * 15)]);
  return pairs;
})();
function briefDescriptors(grayBlur, corners, scaleTag) {
  const { g, w } = grayBlur; const out = [];
  for (const c of corners) {
    let m10 = 0, m01 = 0;
    for (let dy = -15; dy <= 15; dy++) for (let dx = -15; dx <= 15; dx++) { if (dx * dx + dy * dy > 225) continue; const v = g[(c.y + dy) * w + c.x + dx]; m10 += dx * v; m01 += dy * v; }
    const a = Math.atan2(m01, m10); const cos = Math.cos(a), sin = Math.sin(a);
    const bits = new Uint8Array(32);
    for (let i = 0; i < 256; i++) {
      const [x1, y1, x2, y2] = BRIEF_PATTERN[i];
      const rx1 = Math.round(x1 * cos - y1 * sin), ry1 = Math.round(x1 * sin + y1 * cos);
      const rx2 = Math.round(x2 * cos - y2 * sin), ry2 = Math.round(x2 * sin + y2 * cos);
      if (g[(c.y + ry1) * w + c.x + rx1] < g[(c.y + ry2) * w + c.x + rx2]) bits[i >> 3] |= (1 << (i & 7));
    }
    out.push({ x: c.x * scaleTag, y: c.y * scaleTag, bits });
  }
  return out;
}
function featuresAtScale(img, maxDim) {
  const im = img.clone();
  const m = Math.max(im.bitmap.width, im.bitmap.height);
  if (m > maxDim) im.resize(Math.round(im.bitmap.width * maxDim / m), Math.round(im.bitmap.height * maxDim / m));
  const eff = Math.max(im.bitmap.width, im.bitmap.height);
  const gray = blur3Arr(grayArray(im));
  let corners = fastCorners(gray, 14, 9);
  if (corners.length < 30) {
    // foto miskin tekstur (permukaan polos): longgarkan FAST dan tambahkan
    // sudut Harris (menangkap sudut kontur bentuk, mis. sudut persegi/cincin
    // yang tidak lolos uji busur FAST)
    const extra = fastCorners(gray, 9, 6).concat(harrisCorners(gray));
    for (const c of extra) {
      let dup = false;
      for (const p of corners) { const dx = p.x - c.x, dy = p.y - c.y; if (dx * dx + dy * dy < 25) { dup = true; break; } }
      if (!dup) corners.push(c);
    }
  }
  return briefDescriptors(gray, corners, 480 / eff);
}
// Sudut Harris: respons R = det(M) - 0.04*trace(M)^2 dari tensor struktur
// Sobel yang dihaluskan 3x3; ambil maksimum lokal di atas 0.5% R maksimum.
function harrisCorners({ g, w, h }) {
  const ix = new Float32Array(w * h), iy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    ix[i] = (g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - 1] + g[i + w - 1]);
    iy[i] = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - w] + g[i - w + 1]);
  }
  const R = new Float32Array(w * h);
  let maxR = 0;
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    let sxx = 0, syy = 0, sxy = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const i = (y + dy) * w + x + dx; sxx += ix[i] * ix[i]; syy += iy[i] * iy[i]; sxy += ix[i] * iy[i]; }
    const det = sxx * syy - sxy * sxy, tr = sxx + syy;
    const r = det - 0.04 * tr * tr;
    R[y * w + x] = r;
    if (r > maxR) maxR = r;
  }
  if (maxR <= 0) return [];
  const cand = [];
  const thr = maxR * 0.005;
  for (let y = 17; y < h - 17; y++) for (let x = 17; x < w - 17; x++) {
    const r = R[y * w + x];
    if (r <= thr) continue;
    let isMax = true;
    for (let dy = -2; dy <= 2 && isMax; dy++) for (let dx = -2; dx <= 2; dx++) { if ((dx || dy) && R[(y + dy) * w + x + dx] > r) { isMax = false; break; } }
    if (isMax) cand.push({ x, y, score: r });
  }
  cand.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of cand) {
    let ok = true;
    for (const p of picked) { const dx = p.x - c.x, dy = p.y - c.y; if (dx * dx + dy * dy < 25) { ok = false; break; } }
    if (ok) picked.push(c);
    if (picked.length >= 160) break;
  }
  return picked;
}
function extractFeatures(img, scales) {
  const native = Math.max(img.bitmap.width, img.bitmap.height);
  const targets = [...new Set(scales.map((s) => Math.min(s, native)))];
  let out = [];
  for (const t of targets) out = out.concat(featuresAtScale(img, t));
  return out;
}
function hamBits32(a, b) { let n = 0; for (let i = 0; i < 32; i++) { let x = a[i] ^ b[i]; while (x) { n += x & 1; x >>= 1; } } return n; }
function mutualMatches(qd, sd) {
  const qBest = qd.map((q) => {
    let bi = -1, bd = 999, sd2 = 999;
    for (let i = 0; i < sd.length; i++) { const d = hamBits32(q.bits, sd[i].bits); if (d < bd) { sd2 = bd; bd = d; bi = i; } else if (d < sd2) sd2 = d; }
    return { bi, bd, sd2 };
  });
  const sBest = sd.map((s) => { let bi = -1, bd = 999; for (let i = 0; i < qd.length; i++) { const d = hamBits32(s.bits, qd[i].bits); if (d < bd) { bd = d; bi = i; } } return bi; });
  const pairs = [];
  qBest.forEach((mm, qi) => {
    if (mm.bd <= 60 && mm.bd < mm.sd2 * 0.88 && sBest[mm.bi] === qi) {
      pairs.push({ q: qd[qi], s: sd[mm.bi], qi });
    } else if (mm.bd <= 44) {
      // struktur berulang (mis. sudut L identik): terima semua kandidat
      // sangat dekat; RANSAC geometri yang memilah pasangan yang konsisten
      const cands = [];
      for (let i = 0; i < sd.length; i++) { const d = hamBits32(qd[qi].bits, sd[i].bits); if (d <= 44) cands.push([d, i]); }
      cands.sort((a, b) => a[0] - b[0]);
      for (const [, i] of cands.slice(0, 6)) pairs.push({ q: qd[qi], s: sd[i], qi });
    }
  });
  return pairs;
}
function ransacInliers(pairs) {
  if (pairs.length < 3) return new Set(pairs.map((p) => p.qi)).size;
  let best = 0; let seed = 987654;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let it = 0; it < 240; it++) {
    const i = Math.floor(rnd() * pairs.length); let j = Math.floor(rnd() * pairs.length); if (j === i) j = (j + 1) % pairs.length;
    const p1 = pairs[i], p2 = pairs[j];
    if (p1.qi === p2.qi) continue;
    const dqx = p2.q.x - p1.q.x, dqy = p2.q.y - p1.q.y, dsx = p2.s.x - p1.s.x, dsy = p2.s.y - p1.s.y;
    const lq = Math.hypot(dqx, dqy), ls = Math.hypot(dsx, dsy);
    if (lq < 18 || ls < 18) continue;
    const scale = ls / lq; if (scale < 0.45 || scale > 2.2) continue;
    const cos = (dqx * dsx + dqy * dsy) / (lq * ls), sin = (dqx * dsy - dqy * dsx) / (lq * ls);
    const inlSet = new Set();
    for (const p of pairs) {
      const px = p1.s.x + scale * (cos * (p.q.x - p1.q.x) - sin * (p.q.y - p1.q.y));
      const py = p1.s.y + scale * (sin * (p.q.x - p1.q.x) + cos * (p.q.y - p1.q.y));
      if (Math.hypot(px - p.s.x, py - p.s.y) <= 7) inlSet.add(p.qi);
    }
    if (inlSet.size > best) best = inlSet.size;
  }
  return best;
}
function featScore(qd, sd) {
  if (!qd.length || !sd.length) return { score: 0, inl: 0 };
  const pairs = mutualMatches(qd, sd);
  const inl = ransacInliers(pairs);
  return { score: inl / Math.min(qd.length, sd.length), inl };
}
async function computePhotoV2(buf) {
  const img = await Jimp.read(buf);
  const sig = sigGlobalV2(img);
  const feat = extractFeatures(img, [480, 360, 270]);
  return { v: 2, sig, feat: feat.map((f) => [Math.round(f.x), Math.round(f.y), Buffer.from(f.bits).toString('base64')]) };
}
async function v2ForPhoto(dataUri) {
  const buf = signatureFromDataUri(dataUri);
  if (!buf) return null;
  try { return await computePhotoV2(buf); } catch (_) { return null; }
}
function parsePhotoV2(json) {
  try {
    const o = JSON.parse(json);
    if (!o || o.v !== 2 || !o.sig) return null;
    o.feat = (o.feat || []).map(([x, y, b]) => ({ x, y, bits: new Uint8Array(Buffer.from(b, 'base64')) }));
    return o;
  } catch (_) { return null; }
}
async function queryPhotoV2(buf) {
  const img = await Jimp.read(buf);
  const vars = [];
  for (const rot of [0, 45, 90, 135, 180, 225, 270, 315]) { const r = rot ? img.clone().rotate(rot) : img; const s = sigGlobalV2(r); vars.push(s.full, s.center); }
  const feat = extractFeatures(img, [640, 480, 360]);
  return { vars, feat };
}
// ---------- cari pakai foto v3 (v38): embedding + bentuk + fitur ----------
// Uji foto asli 5 Des 2026 membuktikan v2 masih kalah oleh latar: semua foto
// gudang memakai permukaan beton yang sama, jadi sidik global dan fitur
// lokal ikut mencocokkan betonnya (barang benar bahkan tidak masuk 3 besar
// saat difoto kecil). v3 memakai tiga sinyal:
//  1) Embedding DINOv2-small (model ONNX 24 MB diunduh sekali saat boot ke
//     folder data): vektor makna bentuk barang; kosinus antar-foto barang
//     yang sama jauh lebih tinggi daripada barang lain meski latar sama.
//     Dihitung untuk foto penuh + potongan tengah 55% + 38% (query juga
//     rotasi 90/180/270 pada potongan 55%).
//  2) Chamfer bentuk: peta tepi kuat 256x256 (foto penuh + tengah 55%),
//     dicocokkan dua arah atas skala/rotasi/geser — membedakan siluet
//     (cincin skun vs ulir recoil vs kotak MCB).
//  3) Fitur lokal zoom (FAST tepi-kuat + BRIEF) dengan pencocokan ketat
//     (rasio + mutual) dan inlier berbobot terklaster — pembeda detail
//     (emboss, pola ulir) untuk barang yang bentuknya mirip.
// Skor akhir = 0.62 * embTerm + 0.38 * (0.55*chamfer + 0.45*fitur),
// embTerm = clamp((kosinus - 0.35) / 0.5). Ambang 0.55 (kalibrasi: adegan
// sintetis berlatar beton bersama 30/30 peringkat 1; kasus nyata skun
// 0.79 vs barang salah <= 0.32; barang tak dikenal 0.50).
// Bila model/runtime tidak tersedia (unduhan gagal), pencarian otomatis
// memakai jalur v2 lama — fitur tidak pernah mati total.
const PHOTO3_THRESHOLD = 0.55;
const EMB_MODEL_URL = 'https://huggingface.co/Xenova/dinov2-small/resolve/main/onnx/model_quantized.onnx';
const EMB_MEAN = [0.485, 0.456, 0.406], EMB_STD = [0.229, 0.224, 0.225];
let embSession = null;
let embState = process.env.GUDANG_NO_EMB === '1' ? 'off' : 'idle'; // idle|loading|ready|failed|off
let embReadyWaiters = [];
function embModelPath() { return path.join(path.dirname(DB_PATH), 'models', 'dinov2-small-q.onnx'); }
function embSetState(s) {
  embState = s;
  if (s === 'ready' || s === 'failed' || s === 'off') { const w = embReadyWaiters; embReadyWaiters = []; for (const r of w) r(s); }
}
function embWaitReady(timeoutMs) {
  if (embState === 'ready' || embState === 'failed' || embState === 'off') return Promise.resolve(embState);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(embState), timeoutMs);
    embReadyWaiters.push((s) => { clearTimeout(t); resolve(s); });
  });
}
async function downloadFile(url, dest) {
  // fetch global (Node 24): mengikuti redirect dan menghormati proxy
  // lingkungan (NODE_USE_ENV_PROXY) serta CA bundle — jalur manual
  // CONNECT+https.request lama gagal handshake TLS di belakang proxy
  // (TLS terbungkus dua kali). Di Railway tanpa proxy, fetch langsung.
  process.env.NODE_USE_ENV_PROXY = '1'; // wajib agar fetch menghormati proxy lingkungan
  const res = await fetch(url, {
    headers: { 'User-Agent': 'gudang-sparepart/1.0' },
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const { Readable } = require('stream');
  const { pipeline } = require('stream/promises');
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
}
async function initEmbedding() {
  if (embState === 'off' || embState === 'ready' || embState === 'loading') return;
  embSetState('loading');
  let ort;
  try { ort = require('onnxruntime-node'); } catch (e) {
    console.log('[emb] onnxruntime-node tidak tersedia, pakai jalur v2:', e.message);
    embSetState('failed'); return;
  }
  const modelPath = embModelPath();
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      fs.mkdirSync(path.dirname(modelPath), { recursive: true });
      let okSize = false;
      try { okSize = fs.statSync(modelPath).size >= 20000000; } catch (_) {}
      if (!okSize) {
        const tmp = modelPath + '.tmp';
        await downloadFile(EMB_MODEL_URL, tmp);
        if (fs.statSync(tmp).size < 20000000) throw new Error('model terunduh tidak utuh');
        fs.renameSync(tmp, modelPath);
      }
      embSession = await ort.InferenceSession.create(modelPath, { intraOpNumThreads: 2 });
      console.log('[emb] model DINOv2 siap');
      embSetState('ready');
      photoV3BackfillLoop();
      return;
    } catch (e) {
      console.log('[emb] percobaan ' + attempt + ' gagal:', e.message);
      if (attempt < 5) await new Promise((r) => setTimeout(r, 20000));
    }
  }
  embSetState('failed');
}
async function embedImg(img) {
  const w = img.bitmap.width, h = img.bitmap.height;
  const s = 256 / Math.min(w, h);
  const im = img.clone().resize(Math.round(w * s), Math.round(h * s));
  im.crop(Math.round((im.bitmap.width - 224) / 2), Math.round((im.bitmap.height - 224) / 2), 224, 224);
  const d = im.bitmap.data;
  const t = new Float32Array(3 * 224 * 224);
  for (let i = 0; i < 224 * 224; i++) for (let c = 0; c < 3; c++) t[c * 224 * 224 + i] = (d[i * 4 + c] / 255 - EMB_MEAN[c]) / EMB_STD[c];
  const ort = require('onnxruntime-node');
  const out = await embSession.run({ pixel_values: new ort.Tensor('float32', t, [1, 3, 224, 224]) });
  const v = Array.from(out.last_hidden_state.data.slice(0, 384));
  const n = Math.hypot(...v) || 1;
  return v.map((x) => Math.round((x / n) * 10000) / 10000);
}
function embCenterCrop(img, frac) {
  const m = Math.min(img.bitmap.width, img.bitmap.height);
  const cs = Math.round(m * frac);
  return img.clone().crop(Math.round((img.bitmap.width - cs) / 2), Math.round((img.bitmap.height - cs) / 2), cs, cs);
}
function embCos(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
function embScore(qEmbs, sEmbs) {
  let best = -1;
  for (const a of qEmbs) for (const b of sEmbs) { const c = embCos(a, b); if (c > best) best = c; }
  return best;
}
// --- peta tepi + chamfer bentuk ---
const EDGE_N = 256;
function edgeMapSq(sqImg) {
  const sq = sqImg.clone().resize(EDGE_N, EDGE_N);
  const { g, w, h } = blur3Arr(grayArray(sq));
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = (g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - 1] + g[i + w - 1]);
    const gy = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - w] + g[i - w + 1]);
    mag[i] = Math.abs(gx) + Math.abs(gy);
  }
  const vals = [];
  for (let i = 0; i < w * h; i++) if (mag[i] > 20) vals.push(mag[i]);
  vals.sort((a, b) => a - b);
  const p94 = vals.length ? vals[Math.floor(vals.length * 0.94)] : 9999;
  const thr = Math.max(80, Math.min(p94, 320));
  const edge = new Uint8Array(w * h); const pts = [];
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const m = mag[y * w + x];
    if (m >= thr && m >= mag[y * w + x - 1] && m >= mag[y * w + x + 1] && m >= mag[(y - 1) * w + x] && m >= mag[(y + 1) * w + x]) {
      edge[y * w + x] = 1; pts.push([x, y, Math.min(1, m / 320)]);
    }
  }
  return { edge, pts };
}
function packEdge(em) {
  const bytes = Buffer.alloc(Math.ceil(em.edge.length / 8));
  for (let i = 0; i < em.edge.length; i++) if (em.edge[i]) bytes[i >> 3] |= (1 << (i & 7));
  return { bits: bytes.toString('base64'), pts: em.pts.map(([x, y, w]) => [x, y, Math.round(w * 100)]) };
}
function unpackEdge(packed) {
  const bytes = Buffer.from(packed.bits, 'base64');
  const edge = new Uint8Array(EDGE_N * EDGE_N);
  for (let i = 0; i < edge.length; i++) edge[i] = (bytes[i >> 3] >> (i & 7)) & 1;
  return { edge, pts: packed.pts.map(([x, y, w]) => [x, y, w / 100]) };
}
function distanceTransform(edge) {
  const w = EDGE_N, h = EDGE_N, INF = 1e6;
  const dt = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) dt[i] = edge[i] ? 0 : INF;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let v = dt[i];
    if (x > 0) v = Math.min(v, dt[i - 1] + 3);
    if (y > 0) v = Math.min(v, dt[i - w] + 3);
    if (x > 0 && y > 0) v = Math.min(v, dt[i - w - 1] + 4);
    if (x < w - 1 && y > 0) v = Math.min(v, dt[i - w + 1] + 4);
    dt[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; let v = dt[i];
    if (x < w - 1) v = Math.min(v, dt[i + 1] + 3);
    if (y < h - 1) v = Math.min(v, dt[i + w] + 3);
    if (x < w - 1 && y < h - 1) v = Math.min(v, dt[i + w + 1] + 4);
    if (x > 0 && y < h - 1) v = Math.min(v, dt[i + w - 1] + 4);
    dt[i] = Math.min(v, 60);
  }
  for (let i = 0; i < w * h; i++) dt[i] /= 3;
  return dt;
}
function centroidW(pts) { let sx = 0, sy = 0, sw = 0; for (const [x, y, wgt] of pts) { sx += x * wgt; sy += y * wgt; sw += wgt; } return [sx / sw, sy / sw]; }
function chamferEvalW(qPts, sDt, qcx, qcy, scx, scy, s, deg, shx, shy) {
  const th = deg * Math.PI / 180, cos = Math.cos(th), sin = Math.sin(th);
  let sum = 0, cov = 0, sw = 0;
  for (const [x, y, wgt] of qPts) {
    const dx = x - qcx, dy = y - qcy;
    const px = Math.round(scx + shx + s * (cos * dx - sin * dy));
    const py = Math.round(scy + shy + s * (sin * dx + cos * dy));
    sw += wgt;
    if (px < 0 || py < 0 || px >= EDGE_N || py >= EDGE_N) { sum += 14 * wgt; continue; }
    const dv = Math.min(sDt[py * EDGE_N + px], 14);
    sum += dv * wgt; if (dv <= 3) cov += wgt;
  }
  return { mean: sum / sw, cov: cov / sw };
}
function chamferScore(qPtsAll, sDt, sPtsAll, qDt) {
  const lo = EDGE_N * 0.16, hi = EDGE_N * 0.84;
  const inC = ([x, y]) => x >= lo && x <= hi && y >= lo && y <= hi;
  let qPts = qPtsAll.filter(inC);
  let sPts = sPtsAll.filter(inC);
  if (qPts.length < 10) qPts = qPtsAll;
  if (sPts.length < 10) sPts = sPtsAll;
  const subsample = (pts, cap) => { if (pts.length <= cap) return pts; const step = pts.length / cap; const out = []; for (let i = 0; i < pts.length; i += step) out.push(pts[Math.floor(i)]); return out; };
  qPts = subsample(qPts, 700);
  const sSub = subsample(sPts, 700);
  if (qPts.length < 10 || sPts.length < 10) return 0;
  const [qcx, qcy] = centroidW(qPts);
  const [scx, scy] = centroidW(sPts);
  const evalBoth = (s, deg, shx, shy) => {
    const fwd = chamferEvalW(qPts, sDt, qcx, qcy, scx, scy, s, deg, shx, shy);
    const th = deg * Math.PI / 180, cos = Math.cos(th), sin = Math.sin(th);
    let sum = 0, cov = 0, sw = 0;
    for (const [x, y, wgt] of sSub) {
      const dx = x - scx - shx, dy = y - scy - shy;
      const px = Math.round(qcx + (cos * dx + sin * dy) / s);
      const py = Math.round(qcy + (-sin * dx + cos * dy) / s);
      sw += wgt;
      if (px < 0 || py < 0 || px >= EDGE_N || py >= EDGE_N) { sum += 14 * wgt; continue; }
      const dv = Math.min(qDt[py * EDGE_N + px], 14);
      sum += dv * wgt; if (dv <= 3) cov += wgt;
    }
    const invMean = sum / sw, invCov = cov / sw;
    return { mean: fwd.mean * 0.65 + invMean * 0.35, cov: fwd.cov * 0.65 + invCov * 0.35 };
  };
  let best = null;
  for (const s of [0.5, 0.65, 0.8, 0.95, 1.1, 1.3, 1.55, 1.85, 2.15])
    for (let deg = 0; deg < 360; deg += 30)
      for (const [shx, shy] of [[0,0],[-10,0],[10,0],[0,-10],[0,10]]) {
        const r = evalBoth(s, deg, shx, shy);
        if (!best || r.mean < best.mean) best = { ...r, s, deg, shx, shy };
      }
  const b0 = best;
  for (const fs of [0.9, 0.95, 1, 1.05, 1.1]) for (const dd of [-12, -6, 0, 6, 12]) for (const [shx, shy] of [[0,0],[-5,0],[5,0],[0,-5],[0,5]]) {
    const s = b0.s * fs; if (s < 0.45 || s > 2.3) continue;
    const r = evalBoth(s, b0.deg + dd, b0.shx + shx, b0.shy + shy);
    if (r.mean < best.mean) best = { ...r, s, deg: b0.deg + dd, shx: b0.shx + shx, shy: b0.shy + shy };
  }
  return (1 / (1 + best.mean / 2.2)) * 0.6 + best.cov * 0.4;
}
function centerCropSq(img, frac) {
  const sq = centerSquareImg(img);
  if (frac >= 1) return sq;
  const m = sq.bitmap.width, cs = Math.round(m * frac), off = Math.round((m - cs) / 2);
  return sq.clone().crop(off, off, cs, cs);
}
// --- fitur zoom: sudut tepi-kuat dari 3 potongan tengah (skala terjembatani) ---
function briefWithOffset(grayBlur, corners, coordScale, offX, offY) {
  const { g, w } = grayBlur; const out = [];
  for (const c of corners) {
    let m10 = 0, m01 = 0;
    for (let dy = -15; dy <= 15; dy++) for (let dx = -15; dx <= 15; dx++) { if (dx * dx + dy * dy > 225) continue; const v = g[(c.y + dy) * w + c.x + dx]; m10 += dx * v; m01 += dy * v; }
    const a = Math.atan2(m01, m10); const cos = Math.cos(a), sin = Math.sin(a);
    const bits = new Uint8Array(32);
    for (let i = 0; i < 256; i++) {
      const [x1, y1, x2, y2] = BRIEF_PATTERN[i];
      const rx1 = Math.round(x1 * cos - y1 * sin), ry1 = Math.round(x1 * sin + y1 * cos);
      const rx2 = Math.round(x2 * cos - y2 * sin), ry2 = Math.round(x2 * sin + y2 * cos);
      if (g[(c.y + ry1) * w + c.x + rx1] < g[(c.y + ry2) * w + c.x + rx2]) bits[i >> 3] |= (1 << (i & 7));
    }
    out.push({ x: c.x * coordScale + offX, y: c.y * coordScale + offY, bits });
  }
  return out;
}
function featuresFromSquare(sqImg, target, coordScale, offX, offY) {
  const im = sqImg.clone().resize(target, target);
  const gray = blur3Arr(grayArray(im));
  const { g: gg, w: gw, h: gh } = gray;
  const magAt = (x, y) => {
    let mx = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 1 || yy < 1 || xx >= gw - 1 || yy >= gh - 1) continue;
      const i = yy * gw + xx;
      const gx = (gg[i - gw + 1] + 2 * gg[i + 1] + gg[i + gw + 1]) - (gg[i - gw - 1] + 2 * gg[i - 1] + gg[i + gw - 1]);
      const gy = (gg[i + gw - 1] + 2 * gg[i + gw] + gg[i + gw + 1]) - (gg[i - gw - 1] + 2 * gg[i - gw] + gg[i - gw + 1]);
      const m = Math.abs(gx) + Math.abs(gy);
      if (m > mx) mx = m;
    }
    return mx;
  };
  let corners = fastCorners(gray, 14, 9).filter((c) => magAt(c.x, c.y) >= 120);
  if (corners.length < 30) {
    const extra = fastCorners(gray, 9, 6).concat(harrisCorners(gray)).filter((c) => magAt(c.x, c.y) >= 90);
    for (const c of extra) {
      let dup = false;
      for (const p of corners) { const dx = p.x - c.x, dy = p.y - c.y; if (dx * dx + dy * dy < 25) { dup = true; break; } }
      if (!dup) corners.push(c);
    }
  }
  return briefWithOffset(gray, corners.slice(0, 260), coordScale, offX, offY);
}
function extractZoomFeatures(img) {
  const sq = centerSquareImg(img);
  const m = sq.bitmap.width;
  let out = [];
  for (const f of [1.0, 0.62, 0.38]) {
    const cs = Math.round(m * f), off = Math.round((m - cs) / 2);
    const crop = f === 1 ? sq : sq.clone().crop(off, off, cs, cs);
    const offRef = off * 480 / m;
    out = out.concat(featuresFromSquare(crop, 480, f, offRef, offRef));
    out = out.concat(featuresFromSquare(crop, 340, f * 480 / 340, offRef, offRef));
  }
  return out;
}
const POPCOUNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCOUNT[i] = (i & 1) + POPCOUNT[i >> 1];
function descWords(bits) { const w = new Uint32Array(8); for (let i = 0; i < 8; i++) w[i] = bits[i * 4] | (bits[i * 4 + 1] << 8) | (bits[i * 4 + 2] << 16) | (bits[i * 4 + 3] << 24); return w; }
function hamWords(a, b) { let n = 0; for (let i = 0; i < 8; i++) { const x = a[i] ^ b[i]; n += POPCOUNT[x & 255] + POPCOUNT[(x >> 8) & 255] + POPCOUNT[(x >> 16) & 255] + POPCOUNT[(x >> 24) & 255]; } return n; }
function strictMatches(qd, sd) {
  const qw = qd.map((q) => descWords(q.bits)), sw = sd.map((s) => descWords(s.bits));
  const qBest = qw.map((q) => {
    let bi = -1, bd = 999, sd2 = 999;
    for (let i = 0; i < sw.length; i++) { const d = hamWords(q, sw[i]); if (d < bd) { sd2 = bd; bd = d; bi = i; } else if (d < sd2) sd2 = d; }
    return { bi, bd, sd2 };
  });
  const sBest = sw.map((s) => { let bi = -1, bd = 999; for (let i = 0; i < qw.length; i++) { const d = hamWords(s, qw[i]); if (d < bd) { bd = d; bi = i; } } return bi; });
  const pairs = [];
  qBest.forEach((mm, qi) => {
    if (mm.bd <= 56 && mm.bd < mm.sd2 * 0.85 && sBest[mm.bi] === qi) pairs.push({ q: qd[qi], s: sd[mm.bi], qi, bd: mm.bd });
    else if (mm.bd <= 34) {
      const cands = [];
      for (let i = 0; i < sw.length; i++) { const d = hamWords(qw[qi], sw[i]); if (d <= 34) cands.push([d, i]); }
      cands.sort((a, b) => a[0] - b[0]);
      for (const [d, i] of cands.slice(0, 3)) pairs.push({ q: qd[qi], s: sd[i], qi, bd: d });
    }
  });
  return pairs;
}
function ransacBestV3(pairs) {
  if (pairs.length < 3) return pairs.slice();
  let best = null; let seed = 987654;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let it = 0; it < 400; it++) {
    const i = Math.floor(rnd() * pairs.length); let j = Math.floor(rnd() * pairs.length); if (j === i) j = (j + 1) % pairs.length;
    const p1 = pairs[i], p2 = pairs[j];
    if (p1.qi === p2.qi) continue;
    const dqx = p2.q.x - p1.q.x, dqy = p2.q.y - p1.q.y, dsx = p2.s.x - p1.s.x, dsy = p2.s.y - p1.s.y;
    const lq = Math.hypot(dqx, dqy), ls = Math.hypot(dsx, dsy);
    if (lq < 18 || ls < 18) continue;
    const scale = ls / lq; if (scale < 0.4 || scale > 2.5) continue;
    const cos = (dqx * dsx + dqy * dsy) / (lq * ls), sin = (dqx * dsy - dqy * dsx) / (lq * ls);
    const inlMap = new Map();
    for (const p of pairs) {
      const px = p1.s.x + scale * (cos * (p.q.x - p1.q.x) - sin * (p.q.y - p1.q.y));
      const py = p1.s.y + scale * (sin * (p.q.x - p1.q.x) + cos * (p.q.y - p1.q.y));
      if (Math.hypot(px - p.s.x, py - p.s.y) <= 7) { const prev = inlMap.get(p.qi); if (!prev || p.bd < prev.bd) inlMap.set(p.qi, p); }
    }
    if (!best || inlMap.size > best.size) best = inlMap;
  }
  return best ? [...best.values()] : [];
}
function featScoreV3(qd, sd) {
  if (!qd.length || !sd.length) return 0;
  const pairs = strictMatches(qd, sd);
  const inl = ransacBestV3(pairs);
  let bestW = 0;
  const win = 170, step = 34;
  for (let wx = 0; wx <= 480 - win; wx += step) for (let wy = 0; wy <= 480 - win; wy += step) {
    let s = 0;
    for (const p of inl) if (p.q.x >= wx && p.q.x < wx + win && p.q.y >= wy && p.q.y < wy + win) s += Math.max(0, 1 - p.bd / 56);
    if (s > bestW) bestW = s;
  }
  return bestW / (bestW + 6);
}
async function computePhotoV3(buf) {
  const img = await Jimp.read(buf);
  const eFull = edgeMapSq(centerCropSq(img, 1));
  const eCrop = edgeMapSq(centerCropSq(img, 0.55));
  const feat = extractZoomFeatures(img);
  let emb = null;
  if (embState === 'ready') {
    emb = [await embedImg(img), await embedImg(embCenterCrop(img, 0.55)), await embedImg(embCenterCrop(img, 0.38))];
  }
  return {
    v: 3, emb,
    edgeF: packEdge(eFull), edgeC: packEdge(eCrop),
    feat: feat.map((f) => [Math.round(f.x), Math.round(f.y), Buffer.from(f.bits).toString('base64')]),
  };
}
async function v3ForPhoto(dataUri) {
  const buf = signatureFromDataUri(dataUri);
  if (!buf) return null;
  if (embState === 'loading' || embState === 'idle') await embWaitReady(8000);
  try {
    const v3 = await computePhotoV3(buf);
    return v3.emb ? v3 : null; // tanpa embedding -> biar backfill yang mengisi
  } catch (_) { return null; }
}
function parsePhotoV3(json) {
  try {
    const o = JSON.parse(json);
    if (!o || o.v !== 3 || !o.emb) return null;
    o.feat = (o.feat || []).map(([x, y, b]) => ({ x, y, bits: new Uint8Array(Buffer.from(b, 'base64')) }));
    return o;
  } catch (_) { return null; }
}
async function queryPhotoV3(buf) {
  const img = await Jimp.read(buf);
  const c55 = embCenterCrop(img, 0.55);
  const embs = [await embedImg(img), await embedImg(c55), await embedImg(embCenterCrop(img, 0.38)),
    await embedImg(c55.clone().rotate(90)), await embedImg(c55.clone().rotate(180)), await embedImg(c55.clone().rotate(270))];
  const eFull = edgeMapSq(centerCropSq(img, 1));
  const eCrop = edgeMapSq(centerCropSq(img, 0.55));
  return {
    embs,
    eFull: { dt: distanceTransform(eFull.edge), pts: eFull.pts },
    eCrop: { dt: distanceTransform(eCrop.edge), pts: eCrop.pts },
    feat: extractZoomFeatures(img),
  };
}
function handTermV3(query3, v3) {
  const sF = unpackEdge(v3.edgeF), sC = unpackEdge(v3.edgeC);
  const chamF = chamferScore(query3.eFull.pts, distanceTransform(sF.edge), sF.pts, query3.eFull.dt);
  const chamC = chamferScore(query3.eCrop.pts, distanceTransform(sC.edge), sC.pts, query3.eCrop.dt);
  const cham = 0.5 * chamF + 0.5 * chamC;
  const feat = featScoreV3(query3.feat, v3.feat);
  return 0.55 * cham + 0.45 * feat;
}
async function backfillPhotoV3Batch(limit) {
  if (embState !== 'ready') return 0;
  const rows = db.prepare("SELECT id, photo FROM item_photos WHERE photo_sig3 IS NULL OR photo_sig3 = '' LIMIT ?").all(limit);
  for (const r of rows) {
    const v3 = await v3ForPhoto(r.photo);
    db.prepare('UPDATE item_photos SET photo_sig3 = ? WHERE id = ?').run(v3 ? JSON.stringify(v3) : 'ERR', r.id);
  }
  return rows.length;
}
function pendingPhotoV3() {
  return db.prepare("SELECT COUNT(*) c FROM item_photos WHERE photo_sig3 IS NULL OR photo_sig3 = ''").get().c;
}
let photoV3LoopRunning = false;
async function photoV3BackfillLoop() {
  if (photoV3LoopRunning) return;
  photoV3LoopRunning = true;
  try {
    while (pendingPhotoV3() > 0) {
      if (embState === 'off' || embState === 'failed') break;
      if (embState !== 'ready') { await new Promise((r) => setTimeout(r, 3000)); continue; }
      await backfillPhotoV3Batch(4);
      await new Promise((r) => setTimeout(r, 60));
    }
  } catch (_) { /* backfill per-request tetap jalan sebagai cadangan */ }
  photoV3LoopRunning = false;
}
// ---------- foto barang (v32: beberapa foto per barang) ----------
const MAX_PHOTOS = 8; // batas foto per barang
function itemPhotos(itemId) {
  return db.prepare('SELECT id, photo, photo_hash, photo_hist FROM item_photos WHERE item_id = ? ORDER BY sort ASC, id ASC').all(itemId);
}
// Foto utama = foto pertama; items.photo/photo_hash/photo_hist selalu
// disamakan dengannya supaya thumbnail, Cari pakai Foto, dan backup lama
// tidak berubah perilaku. Tanpa foto -> ketiganya dikosongkan.
function syncPrimaryPhoto(itemId) {
  const first = db.prepare('SELECT photo, photo_hash, photo_hist FROM item_photos WHERE item_id = ? ORDER BY sort ASC, id ASC LIMIT 1').get(itemId);
  if (first) {
    db.prepare('UPDATE items SET photo = ?, photo_hash = ?, photo_hist = ? WHERE id = ?')
      .run(first.photo, first.photo_hash || '', first.photo_hist || '', itemId);
  } else {
    db.prepare("UPDATE items SET photo = '', photo_hash = '', photo_hist = '' WHERE id = ?").run(itemId);
  }
}
// Terapkan daftar foto dari form: entri {id} = foto lama yang dipertahankan
// (harus milik barang ini), entri {data} = foto baru (data URI). Urutan
// array = urutan tampil. Foto lama yang tidak disebut dihapus. Mengembalikan
// {error} bila ada entri tidak valid. Sidik foto baru dihitung di sini.
async function applyItemPhotos(itemId, photos) {
  if (!Array.isArray(photos)) return { error: 'Daftar foto tidak valid.' };
  if (photos.length > MAX_PHOTOS) return { error: 'Maksimal ' + MAX_PHOTOS + ' foto per barang.' };
  const existing = itemPhotos(itemId);
  const byId = new Map(existing.map((p) => [p.id, p]));
  const plan = [];
  for (const entry of photos) {
    if (entry && entry.id != null) {
      const old = byId.get(parseInt(entry.id, 10));
      if (!old) return { error: 'Foto lama tidak ditemukan untuk barang ini.' };
      plan.push({ keep: old });
    } else if (entry && typeof entry.data === 'string') {
      if (!entry.data.startsWith('data:image/')) return { error: 'Foto tidak valid.' };
      plan.push({ data: entry.data });
    } else {
      return { error: 'Foto tidak valid.' };
    }
  }
  // perkecil foto baru + hitung sidiknya SEBELUM transaksi (async tidak boleh di dalam tx)
  for (const p of plan) {
    if (p.data) {
      p.data = await shrinkPhoto(p.data);
      if (p.data.length > 1500000) return { error: 'Foto terlalu besar (maks ~1 MB setelah dikompres).' };
      const sig = await signatureForPhoto(p.data);
      p.hash = sig ? sig.hash : '';
      p.hist = sig ? JSON.stringify(sig.hist) : '';
      const v2 = await v2ForPhoto(p.data);
      p.sig2 = v2 ? JSON.stringify(v2) : 'ERR';
      const v3 = await v3ForPhoto(p.data);
      p.sig3 = v3 ? JSON.stringify(v3) : '';
    }
  }
  withTx(() => {
    const keepIds = new Set(plan.filter((p) => p.keep).map((p) => p.keep.id));
    for (const old of existing) {
      if (!keepIds.has(old.id)) db.prepare('DELETE FROM item_photos WHERE id = ?').run(old.id);
    }
    plan.forEach((p, i) => {
      if (p.keep) db.prepare('UPDATE item_photos SET sort = ? WHERE id = ?').run(i, p.keep.id);
      else db.prepare('INSERT INTO item_photos (item_id, photo, photo_hash, photo_hist, photo_sig2, photo_sig3, sort, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(itemId, p.data, p.hash, p.hist, p.sig2 || '', p.sig3 || '', i, nowIso());
    });
    syncPrimaryPhoto(itemId);
  });
  return {};
}

// Backfill bertahap: hitung sidik untuk foto yang belum punya hash.
// Dibatasi 25 per panggilan supaya satu request tidak terlalu lama; foto yang
// gagal di-decode ditandai 'ERR' agar tidak diulang terus. Kembalikan jumlah
// yang masih tertunda. (v32: bekerja di item_photos; foto utama yang baru
// ter-hash ikut disinkronkan ke items.)
// v37: sekalian backfill sidik v2 (batch lebih kecil, 8/panggilan, karena
// ekstraksi fitur lebih berat); nilai kembalian = foto yang belum punya v2.
async function backfillPhotoV2Batch(limit) {
  const rows = db.prepare("SELECT id, photo FROM item_photos WHERE photo_sig2 IS NULL OR photo_sig2 = '' LIMIT ?").all(limit);
  for (const r of rows) {
    const v2 = await v2ForPhoto(r.photo);
    db.prepare('UPDATE item_photos SET photo_sig2 = ? WHERE id = ?').run(v2 ? JSON.stringify(v2) : 'ERR', r.id);
  }
  return rows.length;
}
function pendingPhotoV2() {
  return db.prepare("SELECT COUNT(*) c FROM item_photos WHERE photo_sig2 IS NULL OR photo_sig2 = ''").get().c;
}
// Loop latar saat boot: selesaikan backfill v2 untuk semua foto lama tanpa
// memblokir request (istirahat singkat antar-batch).
let photoV2LoopRunning = false;
async function photoV2BackfillLoop() {
  if (photoV2LoopRunning) return;
  photoV2LoopRunning = true;
  try {
    while (pendingPhotoV2() > 0) {
      await backfillPhotoV2Batch(6);
      await new Promise((r) => setTimeout(r, 40));
    }
  } catch (_) { /* backfill per-request tetap jalan sebagai cadangan */ }
  photoV2LoopRunning = false;
}
async function backfillPhotoHashes() {
  // jaring pengaman: barang yang items.photo-nya terisi tapi belum punya
  // baris item_photos (mis. data lama yang masuk setelah boot) dipindah
  // dulu seperti migrasi v32, supaya ikut ter-hash dan terhitung.
  const legacy = db.prepare(`SELECT i.id, i.photo, i.photo_hash, i.photo_hist FROM items i
    WHERE i.photo IS NOT NULL AND TRIM(i.photo) != ''
      AND NOT EXISTS (SELECT 1 FROM item_photos p WHERE p.item_id = i.id)`).all();
  const insLegacy = db.prepare('INSERT INTO item_photos (item_id, photo, photo_hash, photo_hist, sort, created_at) VALUES (?,?,?,?,0,?)');
  for (const r of legacy) insLegacy.run(r.id, r.photo, r.photo_hash || '', r.photo_hist || '', nowIso());
  const rows = db.prepare("SELECT id, item_id, photo FROM item_photos WHERE photo_hash IS NULL OR photo_hash = '' LIMIT 25").all();
  for (const r of rows) {
    const sig = await signatureForPhoto(r.photo);
    if (sig) db.prepare('UPDATE item_photos SET photo_hash = ?, photo_hist = ? WHERE id = ?').run(sig.hash, JSON.stringify(sig.hist), r.id);
    else db.prepare("UPDATE item_photos SET photo_hash = 'ERR' WHERE id = ?").run(r.id);
    syncPrimaryPhoto(r.item_id);
  }
  await backfillPhotoV2Batch(8);
  await backfillPhotoV3Batch(4);
  return embState === 'ready' ? pendingPhotoV3() : pendingPhotoV2();
}

// ---------- barang ----------
function itemRow(r) {
  const photoCount = r.photo_count != null ? r.photo_count
    : db.prepare('SELECT COUNT(*) c FROM item_photos WHERE item_id = ?').get(r.id).c;
  return {
    id: r.id, name: r.name, barcode: r.barcode || '', fd_code: r.fd_code || '',
    stock: r.stock, rack: r.rack || '', unit: r.unit || 'PCS', shelf: r.shelf || '',
    jolly_box: r.jolly_box || '', category: r.category || '', notes: r.notes || '',
    hasPhoto: photoCount > 0, photoCount, created_at: r.created_at, updated_at: r.updated_at,
    usage: usageStats(r.id, r.stock),
  };
}

app.get('/api/items', requireAuth, (req, res) => {
  const q = cleanStr(req.query.search || '');
  const filter = req.query.filter || 'all'; // all | low | out | incomplete
  const rack = cleanStr(req.query.rack || ''); // menu per rak (permintaan user 16 Des 2026)
  const machine = cleanStr(req.query.machine || ''); // menu per mesin (permintaan user 17 Des 2026); mesin tersimpan di kolom category
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const perPage = Math.min(100, Math.max(10, parseInt(req.query.perPage || '50', 10)));
  const where = [];
  const params = [];
  if (q) {
    where.push('(name LIKE ? OR barcode LIKE ? OR fd_code LIKE ? OR rack LIKE ? OR jolly_box LIKE ? OR category LIKE ?)');
    const like = '%' + q + '%';
    params.push(like, like, like, like, like, like);
  }
  // v29: barang belum lengkap = No Rak kosong/"-" ATAU Kategori Mesin kosong/"-".
  // Dihitung dari data (bukan flag tersimpan) — merah hilang otomatis saat terisi.
  const INCOMPLETE_SQL = "(rack IS NULL OR TRIM(rack) = '' OR TRIM(rack) = '-' OR category IS NULL OR TRIM(category) = '' OR TRIM(category) = '-')";
  // jumlah chip "Belum lengkap (N)" = TOTAL global (abaikan pencarian) —
  // chip adalah pengingat berapa barang masih butuh dilengkapi.
  const incomplete = db.prepare('SELECT COUNT(*) c FROM items WHERE ' + INCOMPLETE_SQL).get().c;
  if (filter === 'low') where.push('stock > 0 AND stock <= ' + LOW_STOCK);
  if (filter === 'out') where.push('stock <= 0');
  if (filter === 'incomplete') where.push(INCOMPLETE_SQL);
  if (rack) { where.push("COALESCE(NULLIF(TRIM(rack), ''), '-') = ?"); params.push(rack); }
  if (machine) { where.push("COALESCE(NULLIF(TRIM(category), ''), '-') = ?"); params.push(machine); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare('SELECT COUNT(*) c FROM items ' + w).get(...params).c;
  const order = rack ? 'shelf ASC, name ASC' : machine ? 'rack ASC, shelf ASC, name ASC' : 'name ASC';
  const rows = db.prepare(`SELECT *, (SELECT COUNT(*) FROM item_photos p WHERE p.item_id = items.id) AS photo_count FROM items ${w} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, perPage, (page - 1) * perPage);
  const racks = db.prepare(`SELECT COALESCE(NULLIF(TRIM(rack), ''), '-') AS rack, COUNT(*) c FROM items GROUP BY rack ORDER BY rack`).all();
  const machines = db.prepare(`SELECT COALESCE(NULLIF(TRIM(category), ''), '-') AS machine, COUNT(*) c FROM items GROUP BY machine ORDER BY machine`).all();
  ok(res, { items: rows.map(itemRow), total, incomplete, racks, machines, page, perPage, pages: Math.max(1, Math.ceil(total / perPage)) });
});

app.get('/api/items/lookup', requireAuth, (req, res) => {
  const code = cleanStr(req.query.code || '');
  if (!code) return fail(res, 400, 'Kode kosong.');
  // cocokkan tanpa peduli huruf besar/kecil (dipakai Ambil/SO + cek duplikat Kode FD di form)
  const row = db.prepare('SELECT * FROM items WHERE UPPER(fd_code) = UPPER(?) OR UPPER(barcode) = UPPER(?) LIMIT 1').get(code, code);
  if (!row) return fail(res, 404, 'Barang dengan kode "' + code + '" tidak ditemukan.');
  ok(res, { item: itemRow(row) });
});

app.get('/api/items/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return fail(res, 404, 'Barang tidak ditemukan.');
  const item = itemRow(row);
  // v32: daftar foto (id saja — gambarnya diambil lewat
  // /api/items/:id/photos/:photoId supaya respons detail tetap ringan).
  // item.photo (foto utama) tetap disertakan untuk kompatibilitas lama.
  item.photos = itemPhotos(id).map((p) => ({ id: p.id }));
  if (row.photo) item.photo = row.photo;
  // kartu stok: pergerakan dikelompokkan per tanggal (terbaru dulu)
  const moves = db.prepare('SELECT * FROM moves WHERE item_id = ? ORDER BY date DESC, id DESC').all(id);
  const byDate = {};
  for (const m of moves) {
    if (!byDate[m.date]) byDate[m.date] = { date: m.date, rows: [], endBalance: null };
    byDate[m.date].rows.push({
      id: m.id, kind: m.kind, qty: m.qty, balance: m.balance,
      machine: m.machine || '', taken_by: m.taken_by || '', note: m.note || '', created_at: m.created_at,
      // catatan penyesuaian manual bisa diubah/dihapus Admin dari kartu stok
      editable: isAdjustMove(m),
    });
  }
  // saldo akhir hari = balance dari pergerakan pertama hari itu (id terbesar = terakhir terjadi)
  for (const d of Object.keys(byDate)) {
    const rows = byDate[d].rows;
    byDate[d].endBalance = rows.length ? rows[0].balance : 0;
    byDate[d].rows.sort((a, b) => b.id - a.id);
  }
  const card = Object.values(byDate).sort((a, b) => (a.date < b.date ? 1 : -1));
  ok(res, { item, card });
});

function validateItemInput(b) {
  const name = upperName(b.name);
  if (!name) return { error: 'Nama sparepart wajib diisi.' };
  const stock = parseQty(b.stock);
  if (isNaN(stock) || stock < 0) return { error: 'Stok harus angka 0 atau lebih.' };
  // v32: photos = daftar terurut [{id} foto lama | {data} foto baru].
  // Kompatibilitas: field lama `photo` (satu data URI) diperlakukan sebagai
  // satu foto baru. photos null = form tidak mengirim foto sama sekali
  // (PUT: foto lama dipertahankan; POST: tanpa foto).
  let photos = null;
  if (b.photos !== undefined) {
    if (!Array.isArray(b.photos)) return { error: 'Daftar foto tidak valid.' };
    if (b.photos.length > MAX_PHOTOS) return { error: 'Maksimal ' + MAX_PHOTOS + ' foto per barang.' };
    photos = [];
    for (const entry of b.photos) {
      if (entry && entry.id != null) {
        const pid = parseInt(entry.id, 10);
        if (isNaN(pid)) return { error: 'Foto tidak valid.' };
        photos.push({ id: pid });
      } else if (entry && typeof entry.data === 'string') {
        if (!entry.data.startsWith('data:image/')) return { error: 'Foto tidak valid.' };
        // batas kasar sebelum kompres server (v34); batas akhir dicek sesudah diperkecil
        if (entry.data.length > 8000000) return { error: 'Foto terlalu besar.' };
        photos.push({ data: entry.data });
      } else {
        return { error: 'Foto tidak valid.' };
      }
    }
  } else if (b.photo) {
    if (typeof b.photo !== 'string' || !b.photo.startsWith('data:image/')) return { error: 'Foto tidak valid.' };
    if (b.photo.length > 8000000) return { error: 'Foto terlalu besar.' };
    photos = [{ data: b.photo }];
  }
  return {
    data: {
      name, barcode: upperName(b.barcode), fd_code: upperName(b.fd_code),
      stock, rack: upperName(b.rack), unit: upperName(b.unit) || 'PCS',
      shelf: upperName(b.shelf), jolly_box: upperName(b.jolly_box),
      category: upperName(b.category), notes: upperName(b.notes), photos,
    },
  };
}

app.post('/api/items', requireAuth, requireAdmin, async (req, res) => {
  const v = validateItemInput(req.body);
  if (v.error) return fail(res, 400, v.error);
  const d = v.data;
  const r = withTx(() => {
    const ins = db.prepare(`INSERT INTO items (name, barcode, fd_code, stock, rack, unit, shelf, jolly_box, category, notes, photo, photo_hash, photo_hist, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(d.name, d.barcode, d.fd_code, d.stock, d.rack, d.unit, d.shelf, d.jolly_box, d.category, d.notes, '', '', '', nowIso(), nowIso());
    if (d.stock > 0) {
      db.prepare(`INSERT INTO moves (item_id, date, kind, qty, balance, machine, taken_by, note, created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(ins.lastInsertRowid, todayLocal(), 'in', d.stock, d.stock, '', '', 'Stok awal', nowIso());
    }
    return ins.lastInsertRowid;
  });
  if (d.photos && d.photos.length) {
    const pr = await applyItemPhotos(r, d.photos);
    if (pr.error) return fail(res, 400, pr.error);
  }
  ok(res, { id: r });
});

app.put('/api/items/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return fail(res, 404, 'Barang tidak ditemukan.');
  const v = validateItemInput(req.body);
  if (v.error) return fail(res, 400, v.error);
  const d = v.data;
  db.prepare(`UPDATE items SET name=?, barcode=?, fd_code=?, stock=?, rack=?, unit=?, shelf=?, jolly_box=?, category=?, notes=?, updated_at=? WHERE id=?`)
    .run(d.name, d.barcode, d.fd_code, d.stock, d.rack, d.unit, d.shelf, d.jolly_box, d.category, d.notes, nowIso(), id);
  // ATURAN PENTING: tanpa daftar foto dari form, foto lama TIDAK BOLEH hilang.
  // Bila daftar dikirim, daftar itu adalah keadaan akhir (foto lama yang
  // tidak disebut = dihapus Admin lewat tombol ✕ di form).
  if (d.photos !== null) {
    const pr = await applyItemPhotos(id, d.photos);
    if (pr.error) return fail(res, 400, pr.error);
  }
  ok(res, { id });
});

app.delete('/api/items/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return fail(res, 404, 'Barang tidak ditemukan.');
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
  ok(res, { message: 'Barang "' + row.name + '" dihapus.' });
});

// Catatan penyesuaian manual dari menu "Atur stok" (masuk/keluar dengan
// keterangan bebas). Catatan sistem lain (Pengambilan, Pinjam, Opname (SO),
// Stok awal, impor Excel, supplier) TIDAK termasuk — masing-masing diurus
// lewat menunya sendiri, mengubahnya dari sini bisa membuat data tidak sinkron.
const SYSTEM_MOVE_NOTES = ['Pengambilan', 'Pinjam', 'Kembali (Pinjam)', 'Opname (SO)',
  'Stok awal', 'Stok awal (impor Excel)', 'Opname impor Excel', 'Kembali dari supplier'];
function isAdjustMove(m) {
  if (!m || (m.kind !== 'in' && m.kind !== 'out')) return false;
  if (m.machine || m.taken_by) return false;
  const note = m.note || '';
  if (SYSTEM_MOVE_NOTES.includes(note)) return false;
  if (note.startsWith('Dibawa supplier')) return false;
  return true;
}
function moveEffect(kind, qty) { return kind === 'in' ? qty : -qty; }

// atur stok manual (masuk/keluar) — Admin saja. Tanggal BOLEH back-date
// (mis. stok masuk kemarin baru dicatat hari ini); tanggal masa depan ditolak.
app.post('/api/items/:id/adjust', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const qty = parseQty(req.body.qty);
  const kind = req.body.kind === 'out' ? 'out' : 'in';
  const note = upperName(req.body.note) || (kind === 'in' ? 'Stok masuk' : 'Stok keluar');
  if (isNaN(qty) || qty <= 0) return fail(res, 400, 'Jumlah harus angka lebih dari 0.');
  const parsed = parseMoveDate(req.body.date);
  if (parsed.error) return fail(res, 400, parsed.error);
  const r = withTx(() => {
    const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!row) return { error: 'Barang tidak ditemukan.' };
    const next = kind === 'in' ? round3(row.stock + qty) : round3(row.stock - qty);
    if (next < 0) return { error: 'Stok tidak cukup. Sisa ' + row.stock + ', diminta ' + qty + '.' };
    db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), id);
    db.prepare(`INSERT INTO moves (item_id, date, kind, qty, balance, machine, taken_by, note, created_at, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, parsed.date, kind, qty, next, '', '', note, nowIso(), req.account.username);
    return { balance: next };
  });
  if (r.error) return fail(res, 400, r.error);
  ok(res, { balance: r.balance });
});

// Ubah SATU catatan penyesuaian stok — Admin saja. Boleh ubah jumlah, jenis
// (Masuk/Keluar), keterangan, dan tanggal (termasuk back-date). Stok
// disesuaikan sebesar selisih efek lama vs baru; ditolak bila stok akhir < 0.
app.put('/api/moves/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const qty = parseQty(req.body.qty);
  const kind = req.body.kind === 'out' ? 'out' : 'in';
  const note = upperName(req.body.note) || (kind === 'in' ? 'Stok masuk' : 'Stok keluar');
  if (isNaN(qty) || qty <= 0) return fail(res, 400, 'Jumlah harus angka lebih dari 0.');
  let newDate = null;
  if (req.body.date !== undefined && req.body.date !== null && String(req.body.date).trim() !== '') {
    const parsed = parseMoveDate(req.body.date);
    if (parsed.error) return fail(res, 400, parsed.error);
    newDate = parsed.date;
  }
  const r = withTx(() => {
    const row = db.prepare('SELECT * FROM moves WHERE id = ?').get(id);
    if (!row) return { error: 'Catatan penyesuaian tidak ditemukan.', status: 404 };
    if (!isAdjustMove(row)) return { error: 'Catatan ini bukan penyesuaian stok manual, tidak bisa diubah dari sini.', status: 400 };
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(row.item_id);
    if (!item) return { error: 'Barang tidak ditemukan.', status: 404 };
    const delta = round3(moveEffect(kind, qty) - moveEffect(row.kind, row.qty));
    const next = round3(item.stock + delta);
    if (next < 0) return { error: 'Perubahan ini membuat stok minus. Sisa stok ' + item.stock + ', selisih perubahan ' + delta + '.', status: 400 };
    if (delta !== 0) {
      db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), row.item_id);
      db.prepare('UPDATE moves SET balance = balance + ? WHERE item_id = ? AND id > ?').run(delta, row.item_id, id);
    }
    db.prepare('UPDATE moves SET qty = ?, kind = ?, note = ?, balance = balance + ?, date = ? WHERE id = ?')
      .run(qty, kind, note, delta, newDate || row.date, id);
    return { balance: next };
  });
  if (r.error) return fail(res, r.status || 400, r.error);
  ok(res, { balance: r.balance });
});

// Hapus SATU catatan penyesuaian stok — Admin saja. Efeknya dibalik (catatan
// Masuk yang dihapus mengurangi stok); ditolak bila stok akhir < 0.
app.delete('/api/moves/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const r = withTx(() => {
    const row = db.prepare('SELECT * FROM moves WHERE id = ?').get(id);
    if (!row) return { error: 'Catatan penyesuaian tidak ditemukan.', status: 404 };
    if (!isAdjustMove(row)) return { error: 'Catatan ini bukan penyesuaian stok manual, tidak bisa dihapus dari sini.', status: 400 };
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(row.item_id);
    if (!item) return { error: 'Barang tidak ditemukan.', status: 404 };
    const delta = round3(-moveEffect(row.kind, row.qty));
    const next = round3(item.stock + delta);
    if (next < 0) return { error: 'Catatan ini tidak bisa dihapus: stok akan minus (sisa ' + item.stock + ', catatan ini menyumbang ' + moveEffect(row.kind, row.qty) + '). Ubah jumlahnya dulu bila perlu.', status: 400 };
    db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), row.item_id);
    db.prepare('UPDATE moves SET balance = balance + ? WHERE item_id = ? AND id > ?').run(delta, row.item_id, id);
    db.prepare('DELETE FROM moves WHERE id = ?').run(id);
    return { balance: next, item_name: item.name };
  });
  if (r.error) return fail(res, r.status || 400, r.error);
  ok(res, { balance: r.balance, message: 'Catatan penyesuaian "' + r.item_name + '" dihapus, stok sekarang ' + r.balance + '.' });
});

// ---------- pengambilan (Ambil) — semua peran yang login boleh ----------
app.post('/api/take', requireAuth, (req, res) => {
  const itemId = parseInt(req.body.itemId, 10);
  const qty = parseQty(req.body.qty);
  const machine = upperName(req.body.machine);
  const takenBy = upperName(req.body.takenBy);
  if (isNaN(itemId)) return fail(res, 400, 'Barang belum dipilih.');
  if (isNaN(qty) || qty <= 0) return fail(res, 400, 'Jumlah harus angka lebih dari 0.');
  if (!takenBy) return fail(res, 400, 'Nama pemakai wajib diisi.');
  const parsed = parseMoveDate(req.body.date);
  if (parsed.error) return fail(res, 400, parsed.error);
  const r = withTx(() => {
    const row = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
    if (!row) return { error: 'Barang tidak ditemukan.' };
    if (row.stock < qty) return { error: 'Stok tidak cukup. Sisa ' + row.stock + ', diminta ' + qty + '.' };
    const next = round3(row.stock - qty);
    db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), itemId);
    db.prepare(`INSERT INTO moves (item_id, date, kind, qty, balance, machine, taken_by, note, created_at, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(itemId, parsed.date, 'out', qty, next, machine, takenBy, 'Pengambilan', nowIso(), req.account.username);
    return { balance: next, name: row.name };
  });
  if (r.error) return fail(res, 400, r.error);
  ok(res, { balance: r.balance, name: r.name });
});

app.get('/api/takes/recent', requireAuth, (req, res) => {
  // hanya pengambilan biasa — pergerakan Pinjam / Kembali (Pinjam) punya
  // history sendiri di menu Pinjam, dan part yang dibawa supplier punya
  // history sendiri di menu Supplier, jadi tidak ikut di sini.
  // Mendukung page/perPage untuk infinite scroll di menu Ambil (tanpa
  // param = 20 pertama, sama seperti sebelum ada paginasi).
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const perPage = Math.min(100, Math.max(10, parseInt(req.query.perPage || '20', 10)));
  const w = `WHERE m.kind = 'out' AND m.note != 'Pinjam' AND m.note NOT LIKE 'Dibawa supplier%'`;
  const total = db.prepare(`SELECT COUNT(*) c FROM moves m JOIN items i ON i.id = m.item_id ${w}`).get().c;
  const rows = db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code FROM moves m
    JOIN items i ON i.id = m.item_id ${w} ORDER BY m.id DESC LIMIT ? OFFSET ?`).all(perPage, (page - 1) * perPage);
  ok(res, { takes: rows, total, page, perPage, pages: Math.max(1, Math.ceil(total / perPage)) });
});

// ---------- detail / hapus / ubah satu catatan pengambilan ----------
// Latar: hapus catatan pengambilan HARUS per id moves, bukan per barang.
// Dulu satu-satunya "Hapus" yang bisa dicapai dari baris pengambilan adalah
// hapus barang (DELETE /api/items/:id) yang menghapus barang beserta SEMUA
// riwayatnya — user menghapus 1 dari 2 catatan pengambilan yang sama, kedua
// catatan hilang bersama barangnya. Endpoint di bawah ini hanya menyentuh
// SATU baris moves (berdasarkan id moves) dan mengembalikan/menyesuaikan stok.
function takeById(id) {
  return db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code FROM moves m
    JOIN items i ON i.id = m.item_id WHERE m.id = ?`).get(id);
}
function takeListRow(id) {
  // catatan yang tampil di "Pengambilan terakhir": kind out, bukan Pinjam/supplier
  const r = takeById(id);
  if (!r) return null;
  if (r.kind !== 'out' || r.note === 'Pinjam' || r.note.startsWith('Dibawa supplier')) return null;
  return r;
}
function takeRow(r) {
  return {
    id: r.id, item_id: r.item_id, item_name: r.item_name, fd_code: r.fd_code || '',
    date: r.date, kind: r.kind, qty: r.qty, balance: r.balance,
    machine: r.machine || '', taken_by: r.taken_by || '', note: r.note || '',
    created_by: r.created_by || '', created_at: r.created_at,
    // hanya catatan 'Pengambilan' yang bisa diubah/dihapus dari sini;
    // penyesuaian stok manual ('Stok keluar') dan koreksi SO ('Opname (SO)')
    // hanya bisa dilihat — diurus lewat menu masing-masing.
    editable: r.kind === 'out' && r.note === 'Pengambilan',
  };
}

// Detail satu catatan pengambilan — semua peran yang login boleh melihat.
app.get('/api/takes/:id', requireAuth, (req, res) => {
  const r = takeListRow(parseInt(req.params.id, 10));
  if (!r) return fail(res, 404, 'Catatan pengambilan tidak ditemukan.');
  ok(res, { take: takeRow(r) });
});

// Hapus SATU catatan pengambilan — Admin saja. Stok dikembalikan sebesar qty
// catatan itu; catatan lain dari barang yang sama tidak tersentuh.
app.delete('/api/takes/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const r = withTx(() => {
    const row = db.prepare('SELECT * FROM moves WHERE id = ?').get(id);
    if (!row) return { error: 'Catatan pengambilan tidak ditemukan.', status: 404 };
    if (row.kind !== 'out' || row.note !== 'Pengambilan') return { error: 'Catatan ini bukan catatan pengambilan, tidak bisa dihapus dari sini.', status: 400 };
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(row.item_id);
    if (!item) return { error: 'Barang tidak ditemukan.', status: 404 };
    const next = round3(item.stock + row.qty);
    db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), row.item_id);
    db.prepare('DELETE FROM moves WHERE id = ?').run(id);
    // saldo (Sisa) pergerakan sesudahnya ikut bergeser sebesar qty yang dikembalikan,
    // supaya kartu stok tetap konsisten.
    db.prepare('UPDATE moves SET balance = balance + ? WHERE item_id = ? AND id > ?').run(row.qty, row.item_id, id);
    return { balance: next, item_name: item.name, qty: row.qty };
  });
  if (r.error) return fail(res, r.status || 400, r.error);
  ok(res, { balance: r.balance, message: 'Catatan pengambilan "' + r.item_name + '" (' + r.qty + ' pcs) dihapus, stok dikembalikan.' });
});

// Ubah SATU catatan pengambilan — Admin saja. Boleh ubah qty, nama pemakai,
// mesin, dan tanggal (untuk membetulkan back-date yang salah ketik).
// Stok disesuaikan sebesar selisih qty (lama − baru); qty baru yang
// lebih besar ditolak bila selisihnya melebihi stok tersedia. Id asli tetap
// (UPDATE pada baris moves itu, bukan hapus + buat baru).
app.put('/api/takes/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const qty = parseQty(req.body.qty);
  const takenBy = upperName(req.body.taken_by);
  const machine = upperName(req.body.machine);
  if (isNaN(qty) || qty <= 0) return fail(res, 400, 'Jumlah harus angka lebih dari 0.');
  if (!takenBy) return fail(res, 400, 'Nama pemakai wajib diisi.');
  // tanggal hanya diubah bila dikirim (dan tidak kosong); kosong = biarkan tanggal lama.
  let newDate = null;
  if (req.body.date !== undefined && req.body.date !== null && String(req.body.date).trim() !== '') {
    const parsed = parseMoveDate(req.body.date);
    if (parsed.error) return fail(res, 400, parsed.error);
    newDate = parsed.date;
  }
  const r = withTx(() => {
    const row = db.prepare('SELECT * FROM moves WHERE id = ?').get(id);
    if (!row) return { error: 'Catatan pengambilan tidak ditemukan.', status: 404 };
    if (row.kind !== 'out' || row.note !== 'Pengambilan') return { error: 'Catatan ini bukan catatan pengambilan, tidak bisa diubah dari sini.', status: 400 };
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(row.item_id);
    if (!item) return { error: 'Barang tidak ditemukan.', status: 404 };
    const delta = round3(row.qty - qty); // >0: qty mengecil -> stok bertambah; <0: qty membesar -> stok berkurang
    if (delta < 0 && item.stock < -delta) return { error: 'Stok tidak cukup. Sisa ' + item.stock + ', tambahan ' + (-delta) + ' melebihi stok.', status: 400 };
    const next = round3(item.stock + delta);
    if (delta !== 0) {
      db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), row.item_id);
      db.prepare('UPDATE moves SET balance = balance + ? WHERE item_id = ? AND id > ?').run(delta, row.item_id, id);
    }
    if (newDate) {
      db.prepare('UPDATE moves SET qty = ?, machine = ?, taken_by = ?, balance = balance + ?, date = ? WHERE id = ?').run(qty, machine, takenBy, delta, newDate, id);
    } else {
      db.prepare('UPDATE moves SET qty = ?, machine = ?, taken_by = ?, balance = balance + ? WHERE id = ?').run(qty, machine, takenBy, delta, id);
    }
    return { balance: next };
  });
  if (r.error) return fail(res, r.status || 400, r.error);
  ok(res, { balance: r.balance });
});

// ---------- daftar tools (nama saja, tanpa kode) ----------
// Tools diinput manual oleh Admin/User; peminjaman tools memilih dari daftar ini.
app.get('/api/tools', requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM loans l WHERE l.tool_id = t.id AND l.status = 'dipinjam') AS active_loans
    FROM tools t ORDER BY t.name COLLATE NOCASE ASC`).all();
  ok(res, { tools: rows.map((t) => ({ id: t.id, name: t.name, created_at: t.created_at, created_by: t.created_by || '', active_loans: t.active_loans || 0 })) });
});

app.post('/api/tools', requireAuth, requireAdmin, (req, res) => {
  const name = upperName(req.body.name);
  if (!name) return fail(res, 400, 'Nama tools wajib diisi.');
  const dup = db.prepare('SELECT id FROM tools WHERE name = ? COLLATE NOCASE').get(name);
  if (dup) return fail(res, 409, 'Tools "' + name + '" sudah ada di daftar.');
  const ins = db.prepare('INSERT INTO tools (name, created_at, created_by) VALUES (?,?,?)').run(name, nowIso(), req.account.username);
  ok(res, { tool: { id: ins.lastInsertRowid, name, created_by: req.account.username } });
});

app.delete('/api/tools/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const tool = db.prepare('SELECT * FROM tools WHERE id = ?').get(id);
  if (!tool) return fail(res, 404, 'Tools tidak ditemukan.');
  const active = db.prepare("SELECT COUNT(*) c FROM loans WHERE tool_id = ? AND status = 'dipinjam'").get(id).c;
  if (active) return fail(res, 400, 'Tools "' + tool.name + '" masih punya ' + active + ' pinjaman aktif, tidak bisa dihapus.');
  db.prepare('DELETE FROM tools WHERE id = ?').run(id);
  ok(res, { message: 'Tools "' + tool.name + '" dihapus.' });
});

// ---------- peminjaman tools — semua peran yang login boleh ----------
// Satu pinjaman = sejumlah pcs dari satu TOOLS (hanya nama, tanpa kode),
// dipinjam seseorang, wajib dikembalikan dalam 2 hari (48 jam). Foto bukti
// pengembalian WAJIB. Tools BUKAN stok sparepart: peminjaman TIDAK mengubah
// stok inventaris dan TIDAK mencatat move — murni catatan peminjaman.
const LOAN_DUE_MS = 48 * 3600 * 1000;
function loanById(id) {
  return db.prepare(`SELECT l.*, t.name AS tool_name
    FROM loans l LEFT JOIN tools t ON t.id = l.tool_id WHERE l.id = ?`).get(id);
}
function loanRow(r) {
  const due = new Date(r.due_at);
  const now = new Date();
  const overdueDays = r.status === 'dipinjam' && now > due ? Math.floor((now - due) / 86400000) : 0;
  return {
    id: r.id, tool_id: r.tool_id, tool_name: r.tool_name || '(tools dihapus)',
    qty: r.qty, borrower: r.borrower, borrowed_by: r.borrowed_by || '',
    machine: r.machine || '',
    borrowed_at: r.borrowed_at, due_at: r.due_at,
    returned_at: r.returned_at || '', returned_by: r.returned_by || '',
    status: r.status, overdue: r.status === 'dipinjam' && now > due,
    overdue_days: overdueDays, hasReturnPhoto: !!r.return_photo,
  };
}

app.post('/api/loans', requireAuth, (req, res) => {
  const qty = parseInt(req.body.qty, 10);
  const borrower = upperName(req.body.borrower);
  const machine = upperName(req.body.machine || ''); // opsional: mesin yang dipakai
  if (isNaN(qty) || qty <= 0) return fail(res, 400, 'Jumlah harus angka lebih dari 0.');
  if (!borrower) return fail(res, 400, 'Nama peminjam wajib diisi.');
  let tool = null;
  if (req.body.toolId !== undefined && req.body.toolId !== null && String(req.body.toolId) !== '') {
    const toolId = parseInt(req.body.toolId, 10);
    if (isNaN(toolId)) return fail(res, 400, 'Tools belum dipilih.');
    tool = db.prepare('SELECT * FROM tools WHERE id = ?').get(toolId);
    if (!tool) return fail(res, 404, 'Tools tidak ditemukan.');
  } else {
    const name = upperName(req.body.tool || req.body.name || '');
    if (!name) return fail(res, 400, 'Nama tools belum diisi.');
    tool = db.prepare('SELECT * FROM tools WHERE name = ? COLLATE NOCASE').get(name);
    if (!tool) return fail(res, 404, 'Tools "' + name + '" belum ada di daftar. Tambahkan dulu di menu Peminjaman Tools.');
  }
  const borrowedAt = nowIso();
  const dueAt = new Date(Date.now() + LOAN_DUE_MS).toISOString();
  const ins = db.prepare(`INSERT INTO loans (tool_id, qty, borrower, borrowed_by, machine, borrowed_at, due_at, status)
    VALUES (?,?,?,?,?,?,?,?)`).run(tool.id, qty, borrower, req.account.username, machine, borrowedAt, dueAt, 'dipinjam');
  const loan = loanById(ins.lastInsertRowid);
  ok(res, { loan: loanRow(loan) });
});

app.get('/api/loans', requireAuth, (req, res) => {
  const filter = req.query.status || 'all'; // all | dipinjam | dikembalikan | terlambat
  const rows = db.prepare(`SELECT l.*, t.name AS tool_name
    FROM loans l LEFT JOIN tools t ON t.id = l.tool_id ORDER BY l.borrowed_at DESC, l.id DESC`).all();
  const all = rows.map(loanRow);
  let loans = all;
  if (filter === 'dipinjam') loans = all.filter((l) => l.status === 'dipinjam');
  else if (filter === 'dikembalikan') loans = all.filter((l) => l.status === 'dikembalikan');
  else if (filter === 'terlambat') loans = all.filter((l) => l.overdue);
  const overdueCount = all.filter((l) => l.overdue).length;
  ok(res, { loans, overdueCount });
});

// Detail satu pinjaman tools (untuk tampilan detail dari history).
app.get('/api/loans/:id', requireAuth, (req, res) => {
  const loan = loanById(parseInt(req.params.id, 10));
  if (!loan) return fail(res, 404, 'Pinjaman tidak ditemukan.');
  ok(res, { loan: loanRow(loan) });
});

app.post('/api/loans/:id/return', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const photo = req.body.photo;
  if (!photo || typeof photo !== 'string' || !photo.startsWith('data:image/')) {
    return fail(res, 400, 'Foto bukti pengembalian wajib diisi.');
  }
  const shrunkPhoto = await shrinkPhoto(photo);
  if (shrunkPhoto.length > 1500000) return fail(res, 400, 'Foto terlalu besar (maks ~1 MB setelah dikompres).');
  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
  if (!loan) return fail(res, 404, 'Pinjaman tidak ditemukan.');
  if (loan.status === 'dikembalikan') return fail(res, 400, 'Pinjaman ini sudah dikembalikan pada ' + (loan.returned_at || '').slice(0, 10) + '.');
  db.prepare(`UPDATE loans SET status = 'dikembalikan', returned_at = ?, returned_by = ?, return_photo = ? WHERE id = ?`)
    .run(nowIso(), req.account.username, shrunkPhoto, id);
  const out = loanById(id);
  ok(res, { loan: loanRow(out) });
});

app.get('/api/loans/:id/return-photo', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT return_photo FROM loans WHERE id = ?').get(id);
  if (!row || !row.return_photo) return fail(res, 404, 'Pinjaman ini belum punya foto bukti pengembalian.');
  const buf = signatureFromDataUri(row.return_photo);
  if (!buf) return fail(res, 404, 'Foto tidak bisa dibaca.');
  const mime = /^data:(image\/[a-zA-Z+]+);base64,/.exec(row.return_photo);
  res.setHeader('Content-Type', (mime && mime[1]) || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(buf);
});

// ---------- pengaturan aplikasi ----------
// Pengingat supplier (hari) bisa diatur Admin 1–30, default 2. Dibaca semua
// peran yang login; diubah hanya Admin.
function supplierReminderDays() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'supplier_reminder_days'").get();
  const n = parseInt(row && row.value, 10);
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : 2;
}
app.get('/api/settings', requireAuth, (req, res) => {
  ok(res, { settings: { supplier_reminder_days: supplierReminderDays() } });
});
app.put('/api/settings/supplier-reminder-days', requireAuth, requireAdmin, (req, res) => {
  const days = parseInt(req.body.days, 10);
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    return fail(res, 400, 'Pengingat harus 1–30 hari.');
  }
  db.prepare("INSERT INTO settings (key, value) VALUES ('supplier_reminder_days', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(days));
  ok(res, { supplier_reminder_days: days });
});

// ---------- peminjaman dibawa supplier — KHUSUS ADMIN ----------
// Part inventaris dibawa supplier untuk contoh atau service, wajib kembali
// dalam N hari (setting pengingat, default 2 hari). Foto bukti pengembalian
// WAJIB saat kembali. Membawa part mengurangi stok (move keluar
// "Dibawa supplier (contoh/service)"); kembali menambah stok (move masuk
// "Kembali dari supplier"). Keduanya tercatat di kartu stok barang, tapi
// TIDAK dihitung sebagai pemakaian YOI/MOI.
// Kode yang TIDAK ada di inventaris tetap bisa dicatat sebagai part non-stok
// (nama part diisi manual): tanpa perubahan stok sama sekali.
// Contoh yang memang tidak kembali bisa ditandai "tidak kembali" — record
// ditutup tanpa perubahan stok.
function supplierLoanById(id) {
  return db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code, i.stock AS current_stock
    FROM supplier_loans s LEFT JOIN items i ON i.id = s.item_id WHERE s.id = ?`).get(id);
}
function supplierLoanRow(r) {
  // Jatuh tempo dihitung DINAMIS dari taken_at + setting pengingat saat ini —
  // mengubah setting langsung mengevaluasi ulang semua pinjaman aktif.
  const due = new Date(new Date(r.taken_at).getTime() + supplierReminderDays() * 86400000);
  const now = new Date();
  const overdueDays = r.status === 'dibawa' && now > due ? Math.floor((now - due) / 86400000) : 0;
  return {
    id: r.id, item_id: r.item_id == null ? null : r.item_id,
    item_name: r.item_name || r.manual_name || '(barang dihapus)',
    fd_code: r.fd_code || r.manual_code || '',
    manual_name: r.manual_name || '', manual_code: r.manual_code || '',
    non_stock: r.item_id == null,
    qty: r.qty, supplier: r.supplier, purpose: r.purpose, taken_by: r.taken_by || '',
    taken_at: r.taken_at, due_at: due.toISOString(),
    returned_at: r.returned_at || '', returned_by: r.returned_by || '',
    status: r.status, overdue: r.status === 'dibawa' && now > due,
    overdue_days: overdueDays, hasReturnPhoto: !!r.return_photo,
    current_stock: r.current_stock == null ? null : r.current_stock,
    reminder_days: supplierReminderDays(),
  };
}

app.post('/api/supplier-loans', requireAuth, requireAdmin, (req, res) => {
  const qty = parseInt(req.body.qty, 10);
  const supplier = upperName(req.body.supplier);
  const purpose = cleanStr(req.body.purpose);
  if (isNaN(qty) || qty <= 0) return fail(res, 400, 'Jumlah harus angka lebih dari 0.');
  if (!supplier) return fail(res, 400, 'Nama supplier wajib diisi.');
  if (purpose !== 'contoh' && purpose !== 'service') return fail(res, 400, 'Tujuan harus "Contoh" atau "Service".');
  let item = null;
  let manualName = '';
  let manualCode = '';
  if (req.body.itemId !== undefined && req.body.itemId !== null && String(req.body.itemId) !== '') {
    const itemId = parseInt(req.body.itemId, 10);
    if (isNaN(itemId)) return fail(res, 400, 'Barang belum dipilih.');
    item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
    if (!item) return fail(res, 404, 'Barang tidak ditemukan.');
  } else {
    const code = upperName(req.body.code || '');
    if (!code) return fail(res, 400, 'Kode FD / barcode belum diisi.');
    item = db.prepare('SELECT * FROM items WHERE UPPER(fd_code) = UPPER(?) OR UPPER(barcode) = UPPER(?) LIMIT 1').get(code, code);
    if (!item) {
      // jalur non-stok: kode tidak dikenal — catat manual, tanpa ubah stok
      manualName = upperName(req.body.manualName || req.body.manual_name || '');
      if (!manualName) return fail(res, 400, 'Kode tidak ada di stok — isi nama part secara manual.');
      manualCode = code;
    }
  }
  const r = withTx(() => {
    let next = null;
    if (item) {
      const row = db.prepare('SELECT * FROM items WHERE id = ?').get(item.id);
      if (row.stock < qty) return { error: 'Stok tidak cukup. Sisa ' + row.stock + ', diminta ' + qty + '.' };
      next = row.stock - qty;
      db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), item.id);
      db.prepare(`INSERT INTO moves (item_id, date, kind, qty, balance, machine, taken_by, note, created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(item.id, todayLocal(), 'out', qty, next, purpose, supplier, 'Dibawa supplier (' + purpose + ')', nowIso());
    }
    const takenAt = nowIso();
    const ins = db.prepare(`INSERT INTO supplier_loans (item_id, manual_name, manual_code, qty, supplier, purpose, taken_by, taken_at, status)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(item ? item.id : null, manualName, manualCode, qty, supplier, purpose, req.account.username, takenAt, 'dibawa');
    return { loanId: ins.lastInsertRowid, balance: next };
  });
  if (r.error) return fail(res, 400, r.error);
  const loan = supplierLoanById(r.loanId);
  ok(res, { loan: supplierLoanRow(loan), balance: r.balance });
});

app.get('/api/supplier-loans', requireAuth, requireAdmin, (req, res) => {
  const filter = req.query.status || 'all'; // all | dibawa | dikembalikan | tidak_kembali | terlambat
  const rows = db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code, i.stock AS current_stock
    FROM supplier_loans s LEFT JOIN items i ON i.id = s.item_id ORDER BY s.taken_at DESC, s.id DESC`).all();
  const all = rows.map(supplierLoanRow);
  let loans = all;
  if (filter === 'dibawa') loans = all.filter((l) => l.status === 'dibawa');
  else if (filter === 'dikembalikan') loans = all.filter((l) => l.status === 'dikembalikan');
  else if (filter === 'tidak_kembali') loans = all.filter((l) => l.status === 'tidak_kembali');
  else if (filter === 'terlambat') loans = all.filter((l) => l.overdue);
  const overdueCount = all.filter((l) => l.overdue).length;
  ok(res, { loans, overdueCount });
});

// Detail satu pinjaman supplier (untuk tampilan detail dari history).
app.get('/api/supplier-loans/:id', requireAuth, requireAdmin, (req, res) => {
  const loan = supplierLoanById(parseInt(req.params.id, 10));
  if (!loan) return fail(res, 404, 'Pinjaman supplier tidak ditemukan.');
  ok(res, { loan: supplierLoanRow(loan) });
});

app.post('/api/supplier-loans/:id/return', requireAuth, requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const photo = req.body.photo;
  if (!photo || typeof photo !== 'string' || !photo.startsWith('data:image/')) {
    return fail(res, 400, 'Foto bukti pengembalian wajib diisi.');
  }
  const shrunkPhoto = await shrinkPhoto(photo);
  if (shrunkPhoto.length > 1500000) return fail(res, 400, 'Foto terlalu besar (maks ~1 MB setelah dikompres).');
  const r = withTx(() => {
    const loan = db.prepare('SELECT * FROM supplier_loans WHERE id = ?').get(id);
    if (!loan) return { error: 'Peminjaman tidak ditemukan.', status: 404 };
    if (loan.status === 'dikembalikan') return { error: 'Part ini sudah dikembalikan pada ' + (loan.returned_at || '').slice(0, 10) + '.', status: 400 };
    if (loan.status === 'tidak_kembali') return { error: 'Peminjaman ini sudah ditandai tidak kembali.', status: 400 };
    let next = null;
    if (loan.item_id != null) {
      const item = db.prepare('SELECT * FROM items WHERE id = ?').get(loan.item_id);
      if (!item) return { error: 'Barang tidak ditemukan.', status: 404 };
      next = item.stock + loan.qty;
      db.prepare('UPDATE items SET stock = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), item.id);
      db.prepare(`INSERT INTO moves (item_id, date, kind, qty, balance, machine, taken_by, note, created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(item.id, todayLocal(), 'in', loan.qty, next, loan.purpose, loan.supplier, 'Kembali dari supplier', nowIso());
    }
    db.prepare(`UPDATE supplier_loans SET status = 'dikembalikan', returned_at = ?, returned_by = ?, return_photo = ? WHERE id = ?`)
      .run(nowIso(), req.account.username, shrunkPhoto, id);
    return { balance: next };
  });
  if (r.error) return fail(res, r.status || 400, r.error);
  const loan = supplierLoanById(id);
  ok(res, { loan: supplierLoanRow(loan), balance: r.balance });
});

app.post('/api/supplier-loans/:id/not-returned', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const loan = db.prepare('SELECT * FROM supplier_loans WHERE id = ?').get(id);
  if (!loan) return fail(res, 404, 'Peminjaman tidak ditemukan.');
  if (loan.status === 'dikembalikan') return fail(res, 400, 'Part ini sudah dikembalikan.');
  if (loan.status === 'tidak_kembali') return fail(res, 400, 'Peminjaman ini sudah ditandai tidak kembali.');
  db.prepare(`UPDATE supplier_loans SET status = 'tidak_kembali', returned_at = ?, returned_by = ? WHERE id = ?`)
    .run(nowIso(), req.account.username, id);
  const out = supplierLoanById(id);
  ok(res, { loan: supplierLoanRow(out) });
});

app.get('/api/supplier-loans/:id/return-photo', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT return_photo FROM supplier_loans WHERE id = ?').get(id);
  if (!row || !row.return_photo) return fail(res, 404, 'Peminjaman ini belum punya foto bukti pengembalian.');
  const buf = signatureFromDataUri(row.return_photo);
  if (!buf) return fail(res, 404, 'Foto tidak bisa dibaca.');
  const mime = /^data:(image\/[a-zA-Z+]+);base64,/.exec(row.return_photo);
  res.setHeader('Content-Type', (mime && mime[1]) || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(buf);
});

// ---------- stock opname (SO) — semua peran yang login boleh mencatat & ekspor ----------
// Satu catatan SO = jumlah fisik hasil hitungan manual untuk satu barang pada satu
// tanggal, lengkap dengan snapshot stok sistem saat dicatat dan selisihnya.
// Kolom date (tanggal lokal) mengikuti pola tabel moves: created_at disimpan UTC,
// sedangkan filter per tanggal harus memakai tanggal lokal pengguna.
function soStatus(diff) { return diff === 0 ? 'Sesuai' : 'Selisih'; }
function soRow(r) {
  return {
    id: r.id, item_id: r.item_id, item_name: r.item_name, fd_code: r.fd_code || '',
    date: r.date, counted: r.counted, system_stock: r.system_stock, diff: r.diff,
    note: r.note || '', session_id: r.session_id || null,
    status: soStatus(r.diff), current_stock: r.current_stock,
    username: r.username || '', adjusted: r.adjusted === 1, created_at: r.created_at,
  };
}
function soRecordById(id) {
  return db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code, i.stock AS current_stock
    FROM so_records s JOIN items i ON i.id = s.item_id WHERE s.id = ?`).get(id);
}
function soSessionRow(s, count) {
  return {
    id: s.id, title: s.title, date: s.date, status: s.status,
    created_at: s.created_at, closed_at: s.closed_at || '', item_count: count || 0,
  };
}

app.get('/api/so', requireAuth, requireAdmin, (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : todayLocal();
  const sid = parseInt(req.query.session_id || '', 10);
  let rows;
  if (!isNaN(sid)) {
    rows = db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code, i.stock AS current_stock
      FROM so_records s JOIN items i ON i.id = s.item_id WHERE s.session_id = ? ORDER BY s.created_at ASC, s.id ASC`).all(sid);
  } else {
    rows = db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code, i.stock AS current_stock
      FROM so_records s JOIN items i ON i.id = s.item_id WHERE s.date = ? ORDER BY s.created_at DESC, s.id DESC`).all(date);
  }
  ok(res, { date, records: rows.map(soRow) });
});

// barang yang BELUM di-SO pada tanggal itu (sesi mana pun) + progresnya.
// Permintaan user 16 Des 2026: biar tahu mana yang belum di-SO saat SO
// tahunan berjalan 2 sesi satu tanggal.
app.get('/api/so/pending', requireAuth, requireAdmin, (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : todayLocal();
  const q = cleanStr(req.query.search || '');
  const rack = cleanStr(req.query.rack || '');
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const perPage = Math.min(100, Math.max(10, parseInt(req.query.perPage || '50', 10)));
  const totalItems = db.prepare('SELECT COUNT(*) c FROM items').get().c;
  const doneCount = db.prepare('SELECT COUNT(DISTINCT item_id) c FROM so_records WHERE date = ?').get(date).c;
  const notDone = 'NOT EXISTS (SELECT 1 FROM so_records r WHERE r.date = ? AND r.item_id = i.id)';
  const racks = db.prepare(`SELECT COALESCE(NULLIF(TRIM(i.rack), ''), '-') AS rack, COUNT(*) c
    FROM items i WHERE ${notDone} GROUP BY rack ORDER BY rack`).all(date);
  let where = notDone;
  const params = [date];
  if (rack) { where += " AND COALESCE(NULLIF(TRIM(i.rack), ''), '-') = ?"; params.push(rack); }
  if (q) {
    where += ' AND (i.name LIKE ? OR i.fd_code LIKE ? OR i.barcode LIKE ?)';
    const like = '%' + q + '%';
    params.push(like, like, like);
  }
  const filtered = db.prepare(`SELECT COUNT(*) c FROM items i WHERE ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT i.id, i.name, i.fd_code, i.barcode, i.stock, i.unit, i.rack, i.shelf, i.jolly_box
    FROM items i WHERE ${where}
    ORDER BY COALESCE(NULLIF(TRIM(i.rack), ''), '-'), i.shelf, i.name
    LIMIT ? OFFSET ?`).all(...params, perPage, (page - 1) * perPage);
  ok(res, {
    date, totalItems, doneCount, pendingCount: totalItems - doneCount,
    racks, filtered, page, perPage,
    items: rows.map((r) => ({
      id: r.id, name: r.name, fd_code: r.fd_code || '', barcode: r.barcode || '',
      stock: r.stock, unit: r.unit || 'PCS', rack: r.rack || '', shelf: r.shelf || '',
      jolly_box: r.jolly_box || '',
    })),
  });
});

// daftar sesi SO, lengkap dengan jumlah barang per sesi.
// Default: satu tanggal (dipakai daftar sesi berjalan). ?all=1: SEMUA sesi
// semua tanggal, terbaru di atas (dipakai History SO — permintaan user
// 18 Des 2026, tidak lagi difilter per tanggal).
app.get('/api/so/sessions', requireAuth, requireAdmin, (req, res) => {
  if (req.query.all === '1') {
    const rows = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM so_records r WHERE r.session_id = s.id) AS cnt
      FROM so_sessions s ORDER BY s.date DESC, s.created_at DESC, s.id DESC`).all();
    return ok(res, { date: null, sessions: rows.map((s) => soSessionRow(s, s.cnt)) });
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : todayLocal();
  const rows = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM so_records r WHERE r.session_id = s.id) AS cnt
    FROM so_sessions s WHERE s.date = ? ORDER BY CASE WHEN s.status = 'open' THEN 0 ELSE 1 END, s.created_at DESC, s.id DESC`).all(date);
  ok(res, { date, sessions: rows.map((s) => soSessionRow(s, s.cnt)) });
});

// mulai sesi SO baru (judul diisi sekali saja); boleh lebih dari satu sesi
// terbuka bersamaan pada tanggal yang sama — sesi lain TIDAK ditutup,
// masing-masing selesai sendiri lewat tombol Selesai SO
app.post('/api/so/sessions', requireAuth, requireAdmin, (req, res) => {
  const title = String(req.body.title == null ? '' : req.body.title).trim().slice(0, 200);
  if (!title) return fail(res, 400, 'Judul SO (keterangan) harus diisi.');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body.date || '') ? req.body.date : todayLocal();
  const ins = db.prepare("INSERT INTO so_sessions (title, date, status, created_at) VALUES (?, ?, 'open', ?)").run(title, date, nowIso());
  const s = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(ins.lastInsertRowid);
  ok(res, { session: soSessionRow(s, 0) });
});

// selesaikan sesi SO — sesinya pindah ke History SO
app.post('/api/so/sessions/:id/close', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const sess = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(id);
  if (!sess) return fail(res, 404, 'Sesi SO tidak ditemukan.');
  if (sess.status !== 'open') return fail(res, 400, 'Sesi SO sudah selesai.');
  db.prepare("UPDATE so_sessions SET status = 'closed', closed_at = ? WHERE id = ?").run(nowIso(), id);
  const done = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(id);
  const cnt = db.prepare('SELECT COUNT(*) c FROM so_records WHERE session_id = ?').get(id).c;
  ok(res, { session: soSessionRow(done, cnt) });
});

// ubah judul sesi SO — judul di catatan barangnya ikut berubah supaya
// ekspor Excel tetap konsisten
app.post('/api/so/sessions/:id/rename', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const title = String(req.body.title == null ? '' : req.body.title).trim().slice(0, 200);
  if (!title) return fail(res, 400, 'Judul SO (keterangan) harus diisi.');
  const sess = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(id);
  if (!sess) return fail(res, 404, 'Sesi SO tidak ditemukan.');
  withTx(() => {
    db.prepare('UPDATE so_sessions SET title = ? WHERE id = ?').run(title, id);
    db.prepare('UPDATE so_records SET note = ? WHERE session_id = ?').run(title, id);
  });
  const done = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(id);
  const cnt = db.prepare('SELECT COUNT(*) c FROM so_records WHERE session_id = ?').get(id).c;
  ok(res, { session: soSessionRow(done, cnt) });
});

// hapus satu sesi SO beserta semua barang di dalamnya (menu Hapus tetap
// ada atas permintaan zico 21 Des 2026 buat coba-coba); stok yang sudah
// disesuaikan dari catatan SO tetap (tidak dikembalikan)
app.post('/api/so/sessions/:id/delete', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const sess = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(id);
  if (!sess) return fail(res, 404, 'Sesi SO tidak ditemukan.');
  const n = withTx(() => {
    const c = db.prepare('SELECT COUNT(*) c FROM so_records WHERE session_id = ?').get(id).c;
    db.prepare('DELETE FROM so_records WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM so_sessions WHERE id = ?').run(id);
    return c;
  });
  ok(res, { deleted: n });
});

// Jumlah SO terkunci (permintaan zico 21 Des 2026): sekali tercatat,
// jumlah part tidak bisa diubah. Menu Hapus tetap ada buat coba-coba.
app.post('/api/so/:id/edit', requireAuth, requireAdmin, (req, res) => {
  return fail(res, 403, 'Jumlah SO terkunci, tidak bisa diubah.');
});
app.post('/api/so/:id/delete', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const rec = db.prepare('SELECT * FROM so_records WHERE id = ?').get(id);
  if (!rec) return fail(res, 404, 'History SO tidak ditemukan.');
  db.prepare('DELETE FROM so_records WHERE id = ?').run(id);
  ok(res, { deleted: 1 });
});

// ekspor Excel satu sesi SO saja (bukan semua catatan tanggal itu)
app.get('/api/so/session/:id/export', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const sess = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(id);
  if (!sess) return fail(res, 404, 'Sesi SO tidak ditemukan.');
  const rows = db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code FROM so_records s
    JOIN items i ON i.id = s.item_id WHERE s.session_id = ? ORDER BY s.created_at ASC, s.id ASC`).all(id);
  const aoa = [
    ['Stock Opname — ' + sess.title + ' (' + sess.date + ')'],
    [],
    ['Kode FD', 'Nama Sparepart', 'Stok Sistem', 'Jumlah SO', 'Selisih', 'Status', 'Waktu', 'Diinput oleh', 'Keterangan'],
  ];
  for (const m of rows) {
    aoa.push([
      m.fd_code || '', m.item_name || '', m.system_stock, m.counted,
      m.diff, soStatus(m.diff), m.created_at ? timeWIB(m.created_at) : '', m.username || '', m.note || '',
    ]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 14 }, { wch: 34 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 8 }, { wch: 16 }, { wch: 24 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Stock Opname');
  const buf = XLSX.write(clampWorkbookCells(wb), { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="stock-opname-' + sess.date + '-sesi-' + id + '.xlsx"');
  res.send(buf);
});

// detail satu sesi SO beserta barang-barangnya (dipakai saat History SO dibuka)
app.get('/api/so/session/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const sess = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(id);
  if (!sess) return fail(res, 404, 'Sesi SO tidak ditemukan.');
  const rows = db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code, i.stock AS current_stock
    FROM so_records s JOIN items i ON i.id = s.item_id WHERE s.session_id = ? ORDER BY s.created_at ASC, s.id ASC`).all(id);
  ok(res, { session: soSessionRow(sess, rows.length), records: rows.map(soRow) });
});

app.post('/api/so', requireAuth, requireAdmin, (req, res) => {
  const countedRaw = req.body.counted;
  const counted = parseQty(countedRaw);
  if (countedRaw === undefined || countedRaw === null || String(countedRaw).trim() === '' || isNaN(counted) || counted < 0) {
    return fail(res, 400, 'Jumlah SO harus angka 0 atau lebih.');
  }
  let item = null;
  if (req.body.itemId !== undefined && req.body.itemId !== null && String(req.body.itemId) !== '') {
    const itemId = parseInt(req.body.itemId, 10);
    if (isNaN(itemId)) return fail(res, 400, 'Barang belum dipilih.');
    item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
    if (!item) return fail(res, 404, 'Barang tidak ditemukan.');
  } else {
    const code = upperName(req.body.code || '');
    if (!code) return fail(res, 400, 'Kode FD / barcode belum diisi.');
    item = db.prepare('SELECT * FROM items WHERE fd_code = ? OR barcode = ? LIMIT 1').get(code, code);
    if (!item) return fail(res, 404, 'Barang dengan kode "' + code + '" tidak ditemukan.');
  }
  const diff = round3(counted - item.stock);
  // Tanggal SO mengikuti tanggal yang sedang dipilih pengguna (dikirim client);
  // tanpa tanggal, pakai hari ini (WIB). Sebelumnya tanggal selalu hari ini
  // menurut server, sehingga SO yang dicatat sambil melihat tanggal lain
  // tidak muncul di daftar tanggal tersebut.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body.date || '') ? req.body.date : todayLocal();
  // Catatan SO selalu masuk ke satu sesi yang masih terbuka; keterangannya
  // mengikuti judul sesi (diisi sekali saat Buat SO), bukan per barang.
  let note = String(req.body.note == null ? '' : req.body.note).trim().slice(0, 200);
  let sessionId = null;
  if (req.body.session_id !== undefined && req.body.session_id !== null && String(req.body.session_id) !== '') {
    const sid = parseInt(req.body.session_id, 10);
    if (isNaN(sid)) return fail(res, 400, 'Sesi SO tidak valid.');
    const sess = db.prepare('SELECT * FROM so_sessions WHERE id = ?').get(sid);
    if (!sess) return fail(res, 404, 'Sesi SO tidak ditemukan.');
    if (sess.status !== 'open') return fail(res, 400, 'Sesi SO sudah selesai. Mulai SO baru.');
    sessionId = sid;
    note = sess.title;
  }
  // Barang yang sama sudah diinput pada tanggal SO yang sama — sesi mana
  // pun: DITOLAK dengan peringatan (permintaan user 15 Des 2026, SO
  // tahunan 2 sesi satu tanggal) — jumlah lama tidak diubah, tidak jadi
  // dobel antar-sesi. Jumlah SO terkunci (v62).
  if (sessionId !== null) {
    const dup = db.prepare(`SELECT r.*, s.title AS session_title FROM so_records r
      LEFT JOIN so_sessions s ON s.id = r.session_id
      WHERE r.date = ? AND r.item_id = ? ORDER BY r.id ASC LIMIT 1`).get(date, item.id);
    if (dup) {
      const where = dup.session_id === sessionId
        ? 'di SO ini'
        : 'di SO tanggal ini' + (dup.session_title ? ' (sesi "' + dup.session_title + '")' : '');
      return fail(res, 400, '⚠️ Barang ini sudah diinput ' + where + ' (jumlah SO ' + dup.counted + '). Tidak dicatat lagi supaya tidak dobel — jumlah SO terkunci dan tidak bisa diubah.');
    }
  }
  const r = db.prepare(`INSERT INTO so_records (item_id, date, counted, system_stock, diff, username, adjusted, note, session_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(item.id, date, counted, item.stock, diff, req.account.username, 0, note, sessionId, nowIso());
  const rec = soRecordById(r.lastInsertRowid);
  ok(res, { record: soRow(rec), item: itemRow(item) });
});

// ekspor Excel catatan SO — Admin saja
app.get('/api/so/export', requireAuth, requireAdmin, (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : todayLocal();
  const rows = db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code FROM so_records s
    JOIN items i ON i.id = s.item_id WHERE s.date = ? ORDER BY s.created_at ASC, s.id ASC`).all(date);
  const aoa = [
    ['Stock Opname — ' + date],
    [],
    ['Kode FD', 'Nama Sparepart', 'Stok Sistem', 'Jumlah SO', 'Selisih', 'Status', 'Waktu', 'Diinput oleh', 'Keterangan'],
  ];
  for (const m of rows) {
    aoa.push([
      m.fd_code || '', m.item_name || '', m.system_stock, m.counted,
      m.diff, soStatus(m.diff), m.created_at ? timeWIB(m.created_at) : '', m.username || '', m.note || '',
    ]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 14 }, { wch: 34 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 8 }, { wch: 16 }, { wch: 24 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Stock Opname');
  const buf = XLSX.write(clampWorkbookCells(wb), { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="stock-opname-' + date + '.xlsx"');
  res.send(buf);
});

// Menu Sesuaikan stok dihapus (permintaan zico 21 Des 2026 — salah pencet
// mengubah stok MASKER KAIN). SO hanya mencatat, tidak mengubah stok.
app.post('/api/so/:id/adjust', requireAuth, requireAdmin, (req, res) => {
  return fail(res, 403, 'Menu Sesuaikan stok sudah dihapus. SO hanya mencatat jumlah.');
});

// ---------- history ----------
app.get('/api/out-history', requireAuth, requireAdmin, (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : todayLocal();
  const rows = db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code FROM moves m
    JOIN items i ON i.id = m.item_id WHERE m.kind = 'out' AND m.date = ? ORDER BY m.id ASC`).all(date);
  const total = rows.reduce((s, r) => s + r.qty, 0);
  ok(res, { date, total, rows });
});

// ekspor Excel history pengambilan (keluar) — Admin saja
app.get('/api/history/export', requireAuth, requireAdmin, (req, res) => {
  const date = req.query.date || '';
  let rows, label;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    rows = db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code FROM moves m
      JOIN items i ON i.id = m.item_id WHERE m.kind = 'out' AND m.date = ? ORDER BY m.id ASC`).all(date);
    label = date;
  } else {
    rows = db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code FROM moves m
      JOIN items i ON i.id = m.item_id WHERE m.kind = 'out' ORDER BY m.id DESC LIMIT 60`).all();
    label = '60-terakhir';
  }
  const aoa = [
    ['History Pengambilan Sparepart' + (date ? ' — ' + date : ' — 60 terakhir')],
    [],
    ['Kode FD', 'Nama Sparepart', 'Jumlah', 'Mesin', 'Nama Pengambil', 'Tanggal', 'Jam'],
  ];
  for (const m of rows) {
    aoa.push([
      m.fd_code || '', m.item_name || '', m.qty, m.machine || '', m.taken_by || '',
      m.date, m.created_at ? m.created_at.slice(11, 16) : '',
    ]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 14 }, { wch: 34 }, { wch: 9 }, { wch: 16 }, { wch: 18 }, { wch: 12 }, { wch: 8 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Pengambilan');
  const buf = XLSX.write(clampWorkbookCells(wb), { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="history-pengambilan-' + label + '.xlsx"');
  res.send(buf);
});

// ekspor Excel format SAP MIGO (Issue Other / GI for cost center) — Admin saja.
// Sheet "SAP" = tabel saja siap copy-paste ke MIGO; header dokumen di sheet
// "Info" supaya tidak mengganggu copy tabel. Hanya catatan Pengambilan
// (note='Pengambilan') pada tanggal terpilih — koreksi SO/impor/supplier
// bukan goods issue pemakaian, jadi tidak ikut.
app.get('/api/history/export-sap', requireAuth, requireAdmin, (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : todayLocal();
  const rows = db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code, i.unit AS item_unit FROM moves m
    JOIN items i ON i.id = m.item_id
    WHERE m.kind = 'out' AND m.note = 'Pengambilan' AND m.date = ? ORDER BY m.id ASC`).all(date);
  const aoa = [['Line', 'Nama', 'Kode FD', 'Qty in UnE', 'EUn', 'Plnt', 'SLoc', 'Order', 'Cost Center', 'G/L Account', 'Text', 'Recipient']];
  rows.forEach((m, idx) => {
    aoa.push([
      idx + 1,
      String(m.item_name || '').toUpperCase(),
      m.fd_code || '',
      m.qty,
      '', // EUn dikosongkan atas permintaan zico (18 Des 2026)
      'B217', 'B017', '', 'B2170', '',
      String(m.machine || '').toUpperCase(),
      String(m.taken_by || '').toUpperCase(),
    ]);
  });
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 6 }, { wch: 36 }, { wch: 14 }, { wch: 11 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 12 }, { wch: 13 }, { wch: 13 }, { wch: 24 }, { wch: 18 }];
  ws['!freeze'] = { xSplit: 0, ySplit: 1 };
  const [y, mo, d] = date.split('-');
  const sapDate = d + '.' + mo + '.' + y;
  const info = XLSX.utils.aoa_to_sheet([
    ['SAP MIGO — Issue Other'],
    [],
    ['Transaksi', 'A07 Goods Issue'],
    ['Referensi', 'R10 Other'],
    ['Movement type', '201 (GI for cost center)'],
    ['Document Date', sapDate],
    ['Posting Date', sapDate],
    ['Material Slip', '1 Individual Slip'],
    ['Plnt', 'B217'],
    ['SLoc', 'B017'],
    ['Cost Center', 'B2170'],
    [],
    ['Cara pakai', 'Buka sheet SAP, blok baris data (tanpa header), copy, paste ke tabel MIGO. Kolom Nama hanya untuk cek visual — sesuaikan kolom awal paste di MIGO mulai Kode FD bila perlu.'],
    ['Jumlah baris pengambilan', rows.length],
  ]);
  info['!cols'] = [{ wch: 26 }, { wch: 90 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'SAP');
  XLSX.utils.book_append_sheet(wb, info, 'Info');
  const buf = XLSX.write(clampWorkbookCells(wb), { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="sap-migo-' + date + '.xlsx"');
  res.send(buf);
});

app.get('/api/history', requireAuth, requireAdmin, (req, res) => {
  const date = req.query.date || '';
  const kind = req.query.kind === 'in' || req.query.kind === 'out' ? req.query.kind : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    // ringkasan harian: per barang — total masuk, total keluar, stok akhir hari
    const rows = db.prepare(`SELECT m.item_id, i.name AS item_name, i.fd_code,
        SUM(CASE WHEN m.kind='in' THEN m.qty ELSE 0 END) AS masuk,
        SUM(CASE WHEN m.kind='out' THEN m.qty ELSE 0 END) AS keluar,
        MAX(m.balance) AS _b
      FROM moves m JOIN items i ON i.id = m.item_id WHERE m.date = ?${kind ? ' AND m.kind = ?' : ''} GROUP BY m.item_id ORDER BY i.name`).all(...(kind ? [date, kind] : [date]));
    // stok akhir hari = balance dari pergerakan terakhir hari itu per barang
    for (const r of rows) {
      const last = db.prepare('SELECT balance FROM moves WHERE item_id = ? AND date = ? ORDER BY id DESC LIMIT 1').get(r.item_id, date);
      r.stok_akhir = last ? last.balance : 0;
      delete r._b;
    }
    const totalMasuk = rows.reduce((s, r) => s + r.masuk, 0);
    const totalKeluar = rows.reduce((s, r) => s + r.keluar, 0);
    return ok(res, { date, mode: 'day', rows, totalMasuk, totalKeluar });
  }
  // mode recent: 60 terakhir — mendukung page/perPage untuk infinite
  // scroll di menu Riwayat (tanpa param = 60 pertama, sama seperti dulu).
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const perPage = Math.min(100, Math.max(10, parseInt(req.query.perPage || '60', 10)));
  const total = db.prepare(`SELECT COUNT(*) c FROM moves m JOIN items i ON i.id = m.item_id${kind ? ' WHERE m.kind = ?' : ''}`).get(...(kind ? [kind] : [])).c;
  const rows = db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code FROM moves m
    JOIN items i ON i.id = m.item_id${kind ? ' WHERE m.kind = ?' : ''} ORDER BY m.id DESC LIMIT ? OFFSET ?`).all(...(kind ? [kind] : []), perPage, (page - 1) * perPage);
  ok(res, { mode: 'recent', rows, total, page, perPage, pages: Math.max(1, Math.ceil(total / perPage)) });
});

// ---------- impor Excel ----------
const importJobs = new Map(); // jobId -> {rows, filename, sheet, createdAt}

function normHeader(h) {
  return String(h == null ? '' : h).toLowerCase().replace(/[\s._-]+/g, ' ').trim();
}
const HEADER_MAP = {
  'material description': 'name', 'nama': 'name', 'nama sparepart': 'name',
  'material': 'fd_code', 'kode fd': 'fd_code', 'fd code': 'fd_code',
  'kode fusion': 'notes', 'catatan': 'notes',
  'qty stok opname': 'stock', 'stok opname': 'stock', 'stok': 'stock', 'qty': 'stock', 'jumlah': 'stock',
  'unrestricted': 'stock_fallback',
  'location': 'rack', 'rak': 'rack', 'no rak': 'rack',
  'no rak': 'shelf', 'shaf': 'shelf', 'no shaf': 'shelf',
  'no jolly box': 'jolly_box', 'jolly box': 'jolly_box', 'no jollybox': 'jolly_box',
  'mesin': 'category', 'kategori': 'category',
  'base unit of measure': 'unit', 'satuan': 'unit', 'base unit': 'unit',
  'barcode': 'barcode',
};
function detectMapping(headers) {
  // kembalikan {field: colIndex}; 'No.Rak' di file user = shaf, 'Location' = rak
  const map = {};
  headers.forEach((h, i) => {
    const n = normHeader(h);
    if (!n) return;
    if (n === 'no rak') { map.shelf = i; return; } // No.Rak (F.1, G.1) = shaf
    const f = HEADER_MAP[n];
    if (f && map[f] === undefined) map[f] = i;
  });
  return map;
}
function parseCsvText(text) {
  const rows = [];
  let cur = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { cur.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      cur.push(field); field = ''; rows.push(cur); cur = [];
    } else field += c;
  }
  if (field !== '' || cur.length) { cur.push(field); rows.push(cur); }
  return rows;
}
// v29-desimal: bulatkan ke 3 desimal supaya aritmetika stok tidak berdebu
// floating point (0.1+0.2). Data SAP paling banyak 1 desimal; 3 memberi ruang.
function round3(n) { return Math.round(Number(n) * 1000) / 1000; }
// v29-desimal: parsing jumlah yang sadar-desimal. PERTAHANKAN heuristik ribuan
// lama: "1.234" = 1234 (titik diikuti tepat 3 digit sampai akhir), "6.5" = 6.5
// (titik diikuti 1 digit). Koma Indonesia juga didukung: "6,5" = 6.5,
// "1.234,5" = 1234.5. Kembalikan null bila bukan angka.
function toNum(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? round3(v) : null;
  let s = String(v).trim().replace(/\s/g, '');
  if (s === '') return null;
  if (s.includes(',')) {
    const parts = s.split(',');
    const dec = parts.pop();
    s = parts.join('').replace(/\./g, '') + '.' + dec;
  } else {
    s = s.replace(/\./g, (m, off, str) => (/\d{3}$/.test(str.slice(off + 1)) ? '' : m));
  }
  const n = parseFloat(s);
  if (isNaN(n)) return null;
  return round3(n);
}
// v29-desimal: parsing jumlah dari body API (string/number) — NaN bila invalid.
function parseQty(v) {
  if (v == null || v === '') return NaN;
  if (typeof v === 'number') return Number.isFinite(v) ? round3(v) : NaN;
  const n = toNum(v);
  return n == null ? NaN : n;
}
function mapImportRows(rawRows, mapping) {
  const out = [];
  for (const r of rawRows) {
    const get = (f) => (mapping[f] === undefined ? '' : (r[mapping[f]] ?? ''));
    const name = upperName(get('name'));
    const fd = upperName(get('fd_code'));
    let stock = toNum(get('stock'));
    if (stock == null) stock = toNum(get('stock_fallback'));
    if (stock == null) stock = 0;
    const row = {
      name, fd_code: fd, barcode: upperName(get('barcode')),
      stock: Math.max(0, stock), rack: upperName(get('rack')),
      unit: upperName(get('unit')) || 'PCS', shelf: upperName(get('shelf')),
      jolly_box: upperName(get('jolly_box')), category: upperName(get('category')),
      notes: upperName(get('notes')),
    };
    const empty = !row.name && !row.fd_code && !row.barcode;
    const valid = !!row.name;
    out.push(Object.assign(row, { valid, empty, error: valid ? '' : 'Nama kosong' }));
  }
  return out;
}

// langkah 1: upload file -> daftar sheet + header + mapping per sheet
app.post('/api/import/upload', requireAuth, requireAdmin, (req, res) => {
  const buf = req.body;
  if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) return fail(res, 400, 'File kosong.');
  const filename = cleanStr(req.query.filename || 'file');
  const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const isCsv = /\.csv$/i.test(filename) || !isZip;
  try {
    let sheets = [];
    if (isCsv) {
      const text = buf.toString('utf8');
      const rows = parseCsvText(text);
      const headers = rows[0] || [];
      sheets = [{ name: 'CSV', rows: rows.length, headers, mapping: detectMapping(headers) }];
      const jobId = newToken();
      importJobs.set(jobId, { rows: mapImportRows(rows.slice(1), sheets[0].mapping), filename, sheet: 'CSV', createdAt: Date.now() });
      return ok(res, { jobId, sheets, filename });
    }
    const wb = XLSX.read(buf, { type: 'buffer' });
    const jobId = newToken();
    const parsed = {};
    for (const s of wb.SheetNames) {
      const ws = wb.Sheets[s];
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
      const headers = (rows[0] || []).map((h) => (h == null ? '' : String(h)));
      const mapping = detectMapping(headers);
      parsed[s] = mapImportRows(rows.slice(1), mapping);
      sheets.push({ name: s, rows: rows.length, headers, mapping });
    }
    importJobs.set(jobId, { sheets: parsed, filename, createdAt: Date.now() });
    ok(res, { jobId, sheets, filename });
  } catch (e) {
    return fail(res, 400, 'File tidak bisa dibaca sebagai Excel/CSV: ' + e.message);
  }
});

// langkah 2: preview sheet yang dipilih
app.post('/api/import/preview', requireAuth, requireAdmin, (req, res) => {
  const { jobId, sheet } = req.body;
  const job = importJobs.get(jobId);
  if (!job) return fail(res, 400, 'Sesi impor tidak ditemukan. Upload ulang filenya.');
  let rows;
  if (job.sheets) {
    if (!job.sheets[sheet]) return fail(res, 400, 'Sheet tidak ditemukan.');
    rows = job.sheets[sheet];
    job.sheet = sheet;
  } else rows = job.rows;
  const valid = rows.filter((r) => r.valid).length;
  const invalid = rows.filter((r) => !r.valid && !r.empty).length;
  const empty = rows.filter((r) => r.empty).length;
  // hitung duplikat berdasarkan Kode FD yang sudah ada di database
  const fdSet = new Set(rows.filter((r) => r.valid && r.fd_code).map((r) => r.fd_code));
  let dup = 0;
  if (fdSet.size) {
    const placeholders = [...fdSet].map(() => '?').join(',');
    dup = db.prepare(`SELECT COUNT(*) c FROM items WHERE fd_code IN (${placeholders})`).get(...fdSet).c;
  }
  ok(res, {
    total: rows.length, valid, invalid, empty, duplicates: dup,
    sample: rows.filter((r) => r.valid).slice(0, 8),
    invalidSample: rows.filter((r) => !r.valid && !r.empty).slice(0, 5),
  });
});

// langkah 3: impor bertahap (batch) — dipanggil berulang oleh client sampai done
app.post('/api/import/batch', requireAuth, requireAdmin, (req, res) => {
  const { jobId, mode, offset } = req.body;
  const job = importJobs.get(jobId);
  if (!job) return fail(res, 400, 'Sesi impor tidak ditemukan. Upload ulang filenya.');
  const rows = job.sheets ? (job.sheets[job.sheet || Object.keys(job.sheets)[0]] || []) : job.rows;
  const off = Math.max(0, parseInt(offset || '0', 10));
  const BATCH = 200;
  const chunk = rows.slice(off, off + BATCH);
  const dupMode = mode === 'update' ? 'update' : 'skip';
  let inserted = 0, updated = 0, skipped = 0;
  withTx(() => {
    for (const r of chunk) {
      if (!r.valid) { skipped++; continue; }
      let existing = null;
      if (r.fd_code) existing = db.prepare('SELECT * FROM items WHERE fd_code = ?').get(r.fd_code);
      if (!existing && r.name) existing = db.prepare('SELECT * FROM items WHERE name = ? AND (fd_code IS NULL OR fd_code = ?)').get(r.name, '');
      if (existing) {
        if (dupMode === 'skip') { skipped++; continue; }
        // mode opname: update stok + catat selisih di history; foto TIDAK disentuh
        const diff = round3(r.stock - existing.stock);
        db.prepare(`UPDATE items SET stock=?, rack=?, unit=?, shelf=?, jolly_box=?, category=?, notes=?, updated_at=? WHERE id=?`)
          .run(r.stock, r.rack || existing.rack, r.unit, r.shelf || existing.shelf, r.jolly_box || existing.jolly_box, r.category || existing.category, r.notes || existing.notes, nowIso(), existing.id);
        if (diff !== 0) {
          db.prepare(`INSERT INTO moves (item_id, date, kind, qty, balance, machine, taken_by, note, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
            .run(existing.id, todayLocal(), diff > 0 ? 'in' : 'out', Math.abs(diff), r.stock, '', '', 'Opname impor Excel', nowIso());
        }
        updated++;
      } else {
        const ins = db.prepare(`INSERT INTO items (name, barcode, fd_code, stock, rack, unit, shelf, jolly_box, category, notes, photo, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?, ?,?)`)
          .run(r.name, r.barcode, r.fd_code, r.stock, r.rack, r.unit, r.shelf, r.jolly_box, r.category, r.notes, '', nowIso(), nowIso());
        if (r.stock > 0) {
          db.prepare(`INSERT INTO moves (item_id, date, kind, qty, balance, machine, taken_by, note, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
            .run(ins.lastInsertRowid, todayLocal(), 'in', r.stock, r.stock, '', '', 'Stok awal (impor Excel)', nowIso());
        }
        inserted++;
      }
    }
  });
  const done = off + chunk.length >= rows.length;
  if (done) importJobs.delete(jobId);
  ok(res, { done, processed: Math.min(off + chunk.length, rows.length), total: rows.length, inserted, updated, skipped });
});

// template kosong
app.get('/api/template', requireAuth, requireAdmin, (req, res) => {
  const headers = ['Plant', 'Storage location', 'Material', 'Kode Fusion', 'Material description', 'Base Unit of Measure', 'Unrestricted', 'Location', 'Mesin', 'Qty Stok Opname', 'No.Jolly Box', 'No.Rak'];
  const ws = XLSX.utils.aoa_to_sheet([headers]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const buf = XLSX.write(clampWorkbookCells(wb), { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="template-sparepart.xlsx"');
  res.send(buf);
});

// ekspor Excel kartu stok satu barang
app.get('/api/items/:id/export', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return fail(res, 404, 'Barang tidak ditemukan.');
  const moves = db.prepare('SELECT * FROM moves WHERE item_id = ? ORDER BY date ASC, id ASC').all(id);
  const aoa = [
    ['Kartu Stok Sparepart'],
    ['Nama', row.name],
    ['Kode FD', row.fd_code || ''],
    ['Barcode', row.barcode || ''],
    ['Lokasi', [row.rack, row.shelf, row.jolly_box].filter(Boolean).join(' / ')],
    [],
    ['Tanggal', 'Keterangan', 'Masuk', 'Keluar', 'Sisa', 'Mesin', 'Diambil oleh'],
  ];
  for (const m of moves) {
    const ket = m.note || (m.kind === 'in' ? 'Stok masuk' : m.kind === 'out' ? 'Pengambilan' : 'Penyesuaian');
    aoa.push([
      m.date, ket,
      m.kind === 'in' ? m.qty : '',
      m.kind === 'out' ? m.qty : '',
      m.balance, m.machine || '', m.taken_by || '',
    ]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 16 }, { wch: 18 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Kartu Stok');
  const buf = XLSX.write(clampWorkbookCells(wb), { type: 'buffer', bookType: 'xlsx' });
  const safeName = (row.name || 'barang').replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_').slice(0, 50);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="kartu-stok-' + safeName + '.xlsx"');
  res.send(buf);
});

// QR code barang — mengkodekan Kode FD (fallback ke barcode); dipakai di detail,
// lembar cetak, dan scan tab Ambil (BarcodeDetector membaca QR, lalu lookup kode)
app.get('/api/items/:id/qr', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return fail(res, 404, 'Barang tidak ditemukan.');
  const code = cleanStr(row.fd_code) || cleanStr(row.barcode);
  if (!code) return fail(res, 400, 'Barang ini belum punya Kode FD / barcode untuk dibuatkan QR.');
  try {
    const buf = await QRCode.toBuffer(code, { type: 'png', width: 512, margin: 2, errorCorrectionLevel: 'M' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', 'inline; filename="qr-' + code.replace(/[^\w\-]+/g, '_') + '.png"');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buf);
  } catch (e) {
    return fail(res, 500, 'QR gagal dibuat: ' + e.message);
  }
});

// matriks modul QR (vektor) — dipakai ekspor format AI/SVG di menu Cetak QR;
// klien menggambar modul sebagai garis vektor, bukan gambar raster
app.get('/api/items/:id/qr-vector', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return fail(res, 404, 'Barang tidak ditemukan.');
  const code = cleanStr(row.fd_code) || cleanStr(row.barcode);
  if (!code) return fail(res, 400, 'Barang ini belum punya Kode FD / barcode untuk dibuatkan QR.');
  try {
    const q = QRCode.create(code, { errorCorrectionLevel: 'M' });
    const size = q.modules.size;
    const rows = [];
    for (let y = 0; y < size; y++) {
      let s = '';
      for (let x = 0; x < size; x++) s += q.modules.data[y * size + x] ? '1' : '0';
      rows.push(s);
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    return ok(res, { size, rows });
  } catch (e) {
    return fail(res, 500, 'QR gagal dibuat: ' + e.message);
  }
});

// foto barang (thumbnail untuk hasil "Cari pakai Foto") — foto utama (pertama)
app.get('/api/items/:id/photo', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const p = db.prepare('SELECT photo FROM item_photos WHERE item_id = ? ORDER BY sort ASC, id ASC LIMIT 1').get(id);
  const dataUri = p ? p.photo : (db.prepare('SELECT photo FROM items WHERE id = ?').get(id) || {}).photo;
  if (!dataUri) return fail(res, 404, 'Barang ini belum punya foto.');
  const buf = signatureFromDataUri(dataUri);
  if (!buf) return fail(res, 404, 'Foto tidak bisa dibaca.');
  const mime = /^data:(image\/[a-zA-Z+]+);base64,/.exec(dataUri);
  res.setHeader('Content-Type', (mime && mime[1]) || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(buf);
});

// v32: satu foto tertentu dari galeri barang
app.get('/api/items/:id/photos/:photoId', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const photoId = parseInt(req.params.photoId, 10);
  const p = db.prepare('SELECT photo FROM item_photos WHERE id = ? AND item_id = ?').get(photoId, id);
  if (!p) return fail(res, 404, 'Foto tidak ditemukan.');
  const buf = signatureFromDataUri(p.photo);
  if (!buf) return fail(res, 404, 'Foto tidak bisa dibaca.');
  const mime = /^data:(image\/[a-zA-Z+]+);base64,/.exec(p.photo);
  res.setHeader('Content-Type', (mime && mime[1]) || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(buf);
});

// ---------- cari pakai foto ----------
// Terima foto query (data URI JPEG, sudah dikecilkan client-side), hitung
// sidik v2-nya (global + fitur lokal), saring kandidat dengan skor global,
// lalu peringkat akhir memakai pencocokan fitur (lihat blok v2 di atas).
// Foto lama yang belum punya sidik v2 di-backfill bertahap (loop boot +
// maks 8/panggilan di sini); selama belum ter-backfill, foto itu dinilai
// dari sidik lamanya dengan penalti kecil.
app.post('/api/search/photo', requireAuth, async (req, res) => {
  const photo = req.body && req.body.photo;
  if (!photo || typeof photo !== 'string' || !photo.startsWith('data:image/')) {
    return fail(res, 400, 'Foto tidak valid.');
  }
  if (photo.length > 1500000) return fail(res, 400, 'Foto terlalu besar (maks ~1 MB setelah dikompres).');
  const qbuf = signatureFromDataUri(photo);
  if (!qbuf) return fail(res, 400, 'Foto tidak bisa dibaca. Coba foto lain.');
  const pendingBackfill = await backfillPhotoHashes();
  const totalItems = db.prepare('SELECT COUNT(*) c FROM items').get().c;
  const withPhoto = db.prepare('SELECT COUNT(DISTINCT item_id) c FROM item_photos').get().c;
  // v38: jalur embedding bila model siap; selain itu jalur v2 lama.
  if (embState === 'loading' || embState === 'idle') await embWaitReady(10000);
  let query3 = null;
  if (embState === 'ready') { try { query3 = await queryPhotoV3(qbuf); } catch (_) { query3 = null; } }
  if (query3) {
    const hashed = db.prepare("SELECT COUNT(DISTINCT item_id) c FROM item_photos WHERE photo_sig3 IS NOT NULL AND photo_sig3 != '' AND photo_sig3 != 'ERR'").get().c;
    const rows = db.prepare(`SELECT p.item_id, p.photo_sig3, p.photo_sig2, p.photo_hash, p.photo_hist, i.name, i.fd_code, i.stock, i.unit
      FROM item_photos p JOIN items i ON i.id = p.item_id
      WHERE (p.photo_sig3 IS NOT NULL AND p.photo_sig3 != '' AND p.photo_sig3 != 'ERR')
         OR (p.photo_sig2 IS NOT NULL AND p.photo_sig2 != '' AND p.photo_sig2 != 'ERR')
         OR (p.photo_hash IS NOT NULL AND p.photo_hash != '' AND p.photo_hash != 'ERR')`).all();
    const byItem = new Map();
    for (const r of rows) {
      let it = byItem.get(r.item_id);
      if (!it) { it = { id: r.item_id, name: r.name, fd_code: r.fd_code || '', stock: r.stock, unit: r.unit || 'PCS', emb: -1, v3: null, v2rows: [] }; byItem.set(r.item_id, it); }
      const v3 = (r.photo_sig3 && r.photo_sig3 !== 'ERR') ? parsePhotoV3(r.photo_sig3) : null;
      if (v3) {
        const e = embScore(query3.embs, v3.emb);
        if (e > it.emb) { it.emb = e; it.v3 = v3; }
      } else {
        it.v2rows.push(r);
      }
    }
    const scored = [];
    const withV3 = [...byItem.values()].filter((it) => it.v3).sort((a, b) => b.emb - a.emb);
    withV3.forEach((it, idx) => {
      const embTerm = Math.max(0, Math.min(1, (it.emb - 0.35) / 0.5));
      let fin = 0.62 * embTerm;
      if (idx < 12) fin += 0.38 * handTermV3(query3, it.v3);
      scored.push({ id: it.id, name: it.name, fd_code: it.fd_code, stock: it.stock, unit: it.unit, score: fin });
    });
    // barang yang fotonya belum ter-backfill v3: nilai lewat jalur v2 (penalti kecil)
    const noV3 = [...byItem.values()].filter((it) => !it.v3 && it.v2rows.length);
    if (noV3.length) {
      let query2 = null;
      try { query2 = await queryPhotoV2(qbuf); } catch (_) {}
      const legacyQuery = await signatureForPhoto(photo);
      if (query2) {
        for (const it of noV3) {
          let best = 0;
          for (const r of it.v2rows) {
            let g = 0, v2 = null;
            if (r.photo_sig2 && r.photo_sig2 !== 'ERR') { v2 = parsePhotoV2(r.photo_sig2); if (v2) g = globalScoreV2(query2.vars, v2.sig); }
            if (!v2 && legacyQuery && r.photo_hash && r.photo_hash !== 'ERR') { try { g = photoScore(legacyQuery, { hash: r.photo_hash, hist: r.photo_hist }); } catch (_) { g = 0; } }
            let fin;
            if (v2) {
              const f = featScore(query2.feat, v2.feat);
              fin = 0.66 * Math.min(1, f.score * 2.4) + 0.34 * g;
              if (f.inl < 3 && g >= 0.92) fin = Math.max(fin, g * 0.9);
              else if (f.inl < 3 && g >= 0.90) fin = Math.max(fin, g * 0.72);
            } else fin = g * 0.6;
            if (fin > best) best = fin;
          }
          scored.push({ id: it.id, name: it.name, fd_code: it.fd_code, stock: it.stock, unit: it.unit, score: best * 0.92 });
        }
      }
    }
    for (const s of scored) {
      s.score = Math.round(s.score * 1000) / 1000;
      s.label = s.score >= 0.75 ? 'Sangat mirip' : s.score >= PHOTO3_THRESHOLD ? 'Mirip' : 'Kurang mirip';
    }
    scored.sort((a, b) => b.score - a.score);
    const matches = scored.filter((s) => s.score >= PHOTO3_THRESHOLD).slice(0, 5);
    return ok(res, {
      results: matches.length ? matches : scored.slice(0, 3),
      totalItems, withPhoto, hashed, pendingBackfill,
      threshold: PHOTO3_THRESHOLD,
      hasMatch: matches.length > 0,
    });
  }
  let query;
  try { query = await queryPhotoV2(qbuf); } catch (_) { return fail(res, 400, 'Foto tidak bisa dibaca. Coba foto lain.'); }
  const legacyQuery = await signatureForPhoto(photo);
  const hashed = db.prepare("SELECT COUNT(DISTINCT item_id) c FROM item_photos WHERE photo_sig2 IS NOT NULL AND photo_sig2 != '' AND photo_sig2 != 'ERR'").get().c;
  const rows = db.prepare(`SELECT p.item_id, p.photo_sig2, p.photo_hash, p.photo_hist, i.name, i.fd_code, i.stock, i.unit
    FROM item_photos p JOIN items i ON i.id = p.item_id
    WHERE (p.photo_sig2 IS NOT NULL AND p.photo_sig2 != '' AND p.photo_sig2 != 'ERR')
       OR (p.photo_hash IS NOT NULL AND p.photo_hash != '' AND p.photo_hash != 'ERR')`).all();
  // lapis 1: skor global per foto (v2 bila ada, sidik lama sebagai proksi)
  const byItem = new Map();
  for (const r of rows) {
    let g = 0, v2 = null;
    if (r.photo_sig2 && r.photo_sig2 !== 'ERR') {
      v2 = parsePhotoV2(r.photo_sig2);
      if (v2) g = globalScoreV2(query.vars, v2.sig);
    }
    if (!v2 && legacyQuery && r.photo_hash && r.photo_hash !== 'ERR') {
      try { g = photoScore(legacyQuery, { hash: r.photo_hash, hist: r.photo_hist }); } catch (_) { g = 0; }
    }
    let it = byItem.get(r.item_id);
    if (!it) { it = { id: r.item_id, name: r.name, fd_code: r.fd_code || '', stock: r.stock, unit: r.unit || 'PCS', bestG: 0, photos: [] }; byItem.set(r.item_id, it); }
    it.photos.push({ g, v2 });
    if (g > it.bestG) it.bestG = g;
  }
  // kandidat: 80 barang dengan skor global terbaik
  const candidates = [...byItem.values()].sort((a, b) => b.bestG - a.bestG).slice(0, 80);
  // lapis 2: skor akhir per barang = foto terbaiknya
  const scored = [];
  for (const it of candidates) {
    let best = 0;
    for (const ph of it.photos) {
      let fin;
      if (ph.v2) {
        const f = featScore(query.feat, ph.v2.feat);
        fin = 0.66 * Math.min(1, f.score * 2.4) + 0.34 * ph.g;
        // foto nyaris identik tapi miskin fitur (mis. permukaan polos):
        // sidik global yang sangat tinggi tetap dipercaya
        if (f.inl < 3 && ph.g >= 0.92) fin = Math.max(fin, ph.g * 0.9);
        else if (f.inl < 3 && ph.g >= 0.90) fin = Math.max(fin, ph.g * 0.72);
      } else {
        fin = ph.g * 0.6; // belum ter-backfill v2: penalti sementara
      }
      if (fin > best) best = fin;
    }
    scored.push({
      id: it.id, name: it.name, fd_code: it.fd_code, stock: it.stock, unit: it.unit,
      score: Math.round(best * 1000) / 1000,
      label: best >= 0.75 ? 'Sangat mirip' : best >= PHOTO2_THRESHOLD ? 'Mirip' : 'Kurang mirip',
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const matches = scored.filter((s) => s.score >= PHOTO2_THRESHOLD).slice(0, 5);
  const hasMatch = matches.length > 0;
  ok(res, {
    results: hasMatch ? matches : scored.slice(0, 3),
    totalItems, withPhoto, hashed, pendingBackfill,
    threshold: PHOTO2_THRESHOLD,
    hasMatch,
  });
});

// ---------- backup & hapus semua data (Admin) ----------
// Workbook Excel backup: semua data (barang, riwayat, pinjaman alat,
// pinjaman supplier, stock opname, tools). Dipakai endpoint .xlsx lama dan
// sebagai data.xlsx di dalam Backup Lengkap (ZIP, v33).
// v65: kolom foto TIDAK lagi berisi data URI — data URI foto normal saja
// puluhan KB, melewati batas sel Excel 32.767 karakter, sehingga seluruh
// backup gagal dibuat ("Text length must not exceed 32767 characters").
// Kolom foto sekarang merujuk nama file foto utuh di dalam ZIP
// (foto/<Kode FD>-<urutan>.jpg, foto-pengembalian/...). Sebagai pengaman
// terakhir, semua sel teks lain yang melewati batas dipotong dengan
// penanda; data utuhnya tetap ada di gudang.db pada ZIP yang sama.
const EXCEL_CELL_MAX = 32767;
function photoExtOf(dataUri) {
  const m = /^data:image\/([a-zA-Z0-9.+-]+);base64,/.exec(String(dataUri || '').trim());
  if (!m) return null;
  const mime = m[1].toLowerCase();
  return (mime === 'jpeg' || mime === 'jpg') ? 'jpg'
    : mime === 'png' ? 'png'
    : mime === 'webp' ? 'webp'
    : mime === 'gif' ? 'gif' : 'jpg';
}
function photoFileRef(dataUri, dir, base) {
  if (!dataUri) return '';
  const ext = photoExtOf(dataUri);
  if (!ext) return '(foto tidak terbaca — lihat gudang.db)';
  return dir + '/' + base + '.' + ext;
}
function clampWorkbookCells(wb) {
  const marker = '…[dipotong di Excel — data utuh di gudang.db]';
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    for (const addr of Object.keys(ws)) {
      if (addr[0] === '!') continue;
      const cell = ws[addr];
      if (cell && typeof cell.v === 'string' && cell.v.length > EXCEL_CELL_MAX) {
        cell.v = cell.v.slice(0, EXCEL_CELL_MAX - marker.length) + marker;
        if (typeof cell.w === 'string') delete cell.w;
      }
    }
  }
  return wb;
}
function buildBackupWorkbook() {
  const wb = XLSX.utils.book_new();

  const items = db.prepare('SELECT * FROM items ORDER BY id ASC').all();
  const itemsAoa = [['ID', 'Nama', 'Kode FD', 'Barcode', 'Stok', 'Satuan', 'Rak', 'Shelf', 'Jolly Box', 'Kategori', 'Catatan', 'Foto utama (file di ZIP)', 'Dibuat', 'Diubah']];
  for (const it of items) {
    const fotoRef = photoFileRef(it.photo, 'foto', sanitizeFileBase(it.fd_code, 'barang-' + it.id) + '-1');
    itemsAoa.push([it.id, it.name, it.fd_code || '', it.barcode || '', it.stock, it.unit || '', it.rack || '', it.shelf || '', it.jolly_box || '', it.category || '', it.notes || '', fotoRef, it.created_at || '', it.updated_at || '']);
  }
  const wsItems = XLSX.utils.aoa_to_sheet(itemsAoa);
  wsItems['!cols'] = [{ wch: 6 }, { wch: 34 }, { wch: 14 }, { wch: 16 }, { wch: 8 }, { wch: 8 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 14 }, { wch: 24 }, { wch: 20 }, { wch: 20 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsItems, 'Barang');

  // v32: semua foto barang (sheet Barang hanya memuat foto utama)
  const allPhotos = db.prepare(`SELECT p.id, p.item_id, p.sort, p.photo, i.name AS item_name, i.fd_code
    FROM item_photos p JOIN items i ON i.id = p.item_id ORDER BY p.item_id ASC, p.sort ASC, p.id ASC`).all();
  const photosAoa = [['ID Foto', 'ID Barang', 'Kode FD', 'Nama Sparepart', 'Urutan', 'Foto (file di ZIP)']];
  for (const p of allPhotos) {
    const fotoRef = photoFileRef(p.photo, 'foto', sanitizeFileBase(p.fd_code, 'barang-' + p.item_id) + '-' + (p.sort + 1));
    photosAoa.push([p.id, p.item_id, p.fd_code || '', p.item_name || '', p.sort + 1, fotoRef]);
  }
  const wsPhotos = XLSX.utils.aoa_to_sheet(photosAoa);
  wsPhotos['!cols'] = [{ wch: 9 }, { wch: 10 }, { wch: 14 }, { wch: 34 }, { wch: 8 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsPhotos, 'Foto Barang');

  const moves = db.prepare(`SELECT m.*, i.name AS item_name, i.fd_code FROM moves m
    JOIN items i ON i.id = m.item_id ORDER BY m.id ASC`).all();
  const movesAoa = [['ID', 'Tanggal', 'Jenis', 'Kode FD', 'Nama Sparepart', 'Jumlah', 'Sisa', 'Mesin', 'Diambil oleh', 'Keterangan', 'Dibuat']];
  for (const m of moves) {
    movesAoa.push([m.id, m.date, m.kind, m.fd_code || '', m.item_name || '', m.qty, m.balance, m.machine || '', m.taken_by || '', m.note || '', m.created_at || '']);
  }
  const wsMoves = XLSX.utils.aoa_to_sheet(movesAoa);
  wsMoves['!cols'] = [{ wch: 6 }, { wch: 12 }, { wch: 8 }, { wch: 14 }, { wch: 34 }, { wch: 8 }, { wch: 8 }, { wch: 16 }, { wch: 18 }, { wch: 24 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsMoves, 'Riwayat');

  const loans = db.prepare(`SELECT l.*, t.name AS tool_name FROM loans l
    LEFT JOIN tools t ON t.id = l.tool_id ORDER BY l.id ASC`).all();
  const loansAoa = [['ID', 'Tool', 'Jumlah', 'Peminjam', 'Dipinjam oleh', 'Mesin', 'Dipinjam', 'Jatuh tempo', 'Dikembalikan', 'Dikembalikan oleh', 'Status', 'Foto pengembalian (file di ZIP)']];
  for (const l of loans) {
    loansAoa.push([l.id, l.tool_name || '', l.qty, l.borrower || '', l.borrowed_by || '', l.machine || '', l.borrowed_at || '', l.due_at || '', l.returned_at || '', l.returned_by || '', l.status || '', photoFileRef(l.return_photo, 'foto-pengembalian', 'pinjaman-alat-' + l.id)]);
  }
  const wsLoans = XLSX.utils.aoa_to_sheet(loansAoa);
  wsLoans['!cols'] = [{ wch: 6 }, { wch: 24 }, { wch: 8 }, { wch: 18 }, { wch: 18 }, { wch: 16 }, { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 18 }, { wch: 12 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsLoans, 'Pinjaman Alat');

  const sloans = db.prepare(`SELECT s.*, i.name AS item_name, i.fd_code FROM supplier_loans s
    LEFT JOIN items i ON i.id = s.item_id ORDER BY s.id ASC`).all();
  const sloansAoa = [['ID', 'Kode FD', 'Nama Sparepart', 'Nama manual', 'Kode manual', 'Jumlah', 'Supplier', 'Tujuan', 'Dibawa oleh', 'Dibawa', 'Kembali', 'Dikembalikan oleh', 'Status', 'Foto pengembalian (file di ZIP)']];
  for (const s of sloans) {
    sloansAoa.push([s.id, s.fd_code || '', s.item_name || '', s.manual_name || '', s.manual_code || '', s.qty, s.supplier || '', s.purpose || '', s.taken_by || '', s.taken_at || '', s.returned_at || '', s.returned_by || '', s.status || '', photoFileRef(s.return_photo, 'foto-pengembalian', 'pinjaman-supplier-' + s.id)]);
  }
  const wsSloans = XLSX.utils.aoa_to_sheet(sloansAoa);
  wsSloans['!cols'] = [{ wch: 6 }, { wch: 14 }, { wch: 34 }, { wch: 24 }, { wch: 14 }, { wch: 8 }, { wch: 18 }, { wch: 10 }, { wch: 18 }, { wch: 20 }, { wch: 20 }, { wch: 18 }, { wch: 12 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsSloans, 'Pinjaman Supplier');

  const so = db.prepare(`SELECT r.*, s.title AS session_title, i.name AS item_name, i.fd_code FROM so_records r
    LEFT JOIN so_sessions s ON s.id = r.session_id
    JOIN items i ON i.id = r.item_id ORDER BY r.id ASC`).all();
  const soAoa = [['ID', 'Sesi SO', 'Tanggal', 'Kode FD', 'Nama Sparepart', 'Stok Sistem', 'Jumlah SO', 'Selisih', 'Disesuaikan', 'Diinput oleh', 'Keterangan']];
  for (const r of so) {
    soAoa.push([r.id, r.session_title || '', r.date, r.fd_code || '', r.item_name || '', r.system_stock, r.counted, r.diff, r.adjusted ? 'Ya' : 'Tidak', r.username || '', r.note || '']);
  }
  const wsSo = XLSX.utils.aoa_to_sheet(soAoa);
  wsSo['!cols'] = [{ wch: 6 }, { wch: 24 }, { wch: 12 }, { wch: 14 }, { wch: 34 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 11 }, { wch: 16 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, wsSo, 'Stock Opname');

  const tools = db.prepare('SELECT * FROM tools ORDER BY id ASC').all();
  const toolsAoa = [['ID', 'Nama Tool', 'Dibuat', 'Dibuat oleh']];
  for (const t of tools) toolsAoa.push([t.id, t.name, t.created_at || '', t.created_by || '']);
  const wsTools = XLSX.utils.aoa_to_sheet(toolsAoa);
  wsTools['!cols'] = [{ wch: 6 }, { wch: 30 }, { wch: 20 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, wsTools, 'Tools');

  return clampWorkbookCells(wb);
}

app.get('/api/admin/backup', requireAuth, requireAdmin, (req, res) => {
  const buf = XLSX.write(buildBackupWorkbook(), { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="backup-gudang-' + todayLocal() + '.xlsx"');
  res.send(buf);
});

// ---------- Backup Lengkap (ZIP + foto, v33) ----------
// Penulis ZIP mode "store" (tanpa kompresi): foto JPEG sudah terkompresi,
// jadi store cukup dan tidak perlu dependensi baru. ZIP ditulis ke file
// sementara per potongan supaya memori server tidak meledak.
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32Update(crc, buf) {
  let c = crc ^ -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}
function crc32(buf) { return crc32Update(0, buf) >>> 0; }
function dosDateTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | (Math.floor(d.getSeconds() / 2) & 31);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

class ZipWriter {
  constructor(fd) {
    this.fd = fd;
    this.offset = 0;
    this.entries = [];
    const now = dosDateTime(new Date());
    this.time = now.time;
    this.date = now.date;
  }
  write(buf) { fs.writeSync(this.fd, buf); this.offset += buf.length; }
  localHeader(nameBuf, crc, size) {
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);     // version needed
    h.writeUInt16LE(0x0800, 6); // flag: nama file UTF-8
    h.writeUInt16LE(0, 8);      // metode store
    h.writeUInt16LE(this.time, 10);
    h.writeUInt16LE(this.date, 12);
    h.writeUInt32LE(crc >>> 0, 14);
    h.writeUInt32LE(size >>> 0, 18);
    h.writeUInt32LE(size >>> 0, 22);
    h.writeUInt16LE(nameBuf.length, 26);
    h.writeUInt16LE(0, 28);     // extra field kosong
    this.write(h);
    this.write(nameBuf);
  }
  addBuffer(name, buf) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(buf);
    const offset = this.offset;
    this.localHeader(nameBuf, crc, buf.length);
    this.write(buf);
    this.entries.push({ nameBuf, crc, size: buf.length, offset });
  }
  addFile(name, filePath) {
    const nameBuf = Buffer.from(name, 'utf8');
    const size = fs.statSync(filePath).size;
    const inFd = fs.openSync(filePath, 'r');
    try {
      const chunk = Buffer.alloc(1024 * 1024);
      // lintasan 1: hitung CRC per potongan
      let crc = 0;
      let pos = 0;
      let n;
      while ((n = fs.readSync(inFd, chunk, 0, chunk.length, pos)) > 0) {
        crc = crc32Update(crc, chunk.subarray(0, n));
        pos += n;
      }
      crc = crc >>> 0;
      const offset = this.offset;
      this.localHeader(nameBuf, crc, size);
      // lintasan 2: salin isi file
      pos = 0;
      while ((n = fs.readSync(inFd, chunk, 0, chunk.length, pos)) > 0) {
        this.write(chunk.subarray(0, n));
        pos += n;
      }
      this.entries.push({ nameBuf, crc, size, offset });
    } finally { fs.closeSync(inFd); }
  }
  finish() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4);     // version made by
      h.writeUInt16LE(20, 6);     // version needed
      h.writeUInt16LE(0x0800, 8); // flag: nama file UTF-8
      h.writeUInt16LE(0, 10);     // metode store
      h.writeUInt16LE(this.time, 12);
      h.writeUInt16LE(this.date, 14);
      h.writeUInt32LE(e.crc >>> 0, 16);
      h.writeUInt32LE(e.size >>> 0, 20);
      h.writeUInt32LE(e.size >>> 0, 24);
      h.writeUInt16LE(e.nameBuf.length, 28);
      h.writeUInt32LE(0, 38);     // external attributes
      h.writeUInt32LE(e.offset >>> 0, 42);
      this.write(h);
      this.write(e.nameBuf);
    }
    const cdSize = this.offset - cdStart;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(cdSize >>> 0, 12);
    end.writeUInt32LE(cdStart >>> 0, 16);
    this.write(end);
  }
}

function decodePhotoDataUri(s) {
  const m = /^data:image\/([a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(s || '').trim());
  if (!m) return null;
  const mime = m[1].toLowerCase();
  const ext = (mime === 'jpeg' || mime === 'jpg') ? 'jpg'
    : mime === 'png' ? 'png'
    : mime === 'webp' ? 'webp'
    : mime === 'gif' ? 'gif' : 'jpg';
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) return null;
  return { buf, ext };
}
function sanitizeFileBase(s, fallback) {
  const clean = String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return clean || fallback;
}

function buildBackupReadme(counts, photoFiles, returnFiles, skipped) {
  const lines = [
    'BACKUP LENGKAP GUDANG SPAREPART',
    'Dibuat: ' + todayLocal() + ' pukul ' + new Date().toTimeString().slice(0, 8) + ' (waktu server)',
    '',
    'Isi backup ini:',
    '- gudang.db — salinan utuh database aplikasi (barang, stok, riwayat, pinjaman, stock opname, akun).',
    '- foto/ — semua foto barang sebagai file gambar terpisah (' + photoFiles + ' file). Nama file: <Kode FD>-<urutan>.jpg.',
    '- foto-pengembalian/ — foto bukti pengembalian pinjaman (' + returnFiles + ' file).',
    '- data.xlsx — data dalam bentuk Excel untuk dibaca/diperiksa. Kolom foto di Excel merujuk nama file foto utuh di folder foto/ dan foto-pengembalian/ pada ZIP ini.',
    '- README.txt — penjelasan ini.',
    '',
    'Jumlah data saat backup dibuat:',
    '- Barang: ' + counts.items,
    '- Foto barang: ' + counts.photos,
    '- Riwayat keluar/masuk: ' + counts.moves,
    '- Pinjaman alat: ' + counts.loans,
    '- Pinjaman supplier: ' + counts.sloans,
    '- Catatan stock opname: ' + counts.so,
    '- Tools: ' + counts.tools,
  ];
  if (skipped > 0) lines.push('- Foto yang dilewati karena formatnya tidak terbaca: ' + skipped);
  lines.push(
    '',
    'Cara memulihkan (restore):',
    'Kirim file ZIP ini ke Jarvis. Pemulihan dilakukan lewat halaman khusus Admin sekali pakai yang Jarvis siapkan, sama seperti pola halaman reset. Jangan menimpa file database sendiri.',
    '',
    'Penting: file ini berisi seluruh data gudang termasuk akun login. Simpan baik-baik dan jangan dibagikan ke orang lain.',
    ''
  );
  return lines.join('\n');
}

app.get('/api/admin/backup-zip', requireAuth, requireAdmin, (req, res) => {
  const stamp = crypto.randomBytes(6).toString('hex');
  const tmpDb = path.join(os.tmpdir(), 'gudang-backup-' + stamp + '.db');
  const tmpZip = path.join(os.tmpdir(), 'gudang-backup-' + stamp + '.zip');
  const cleanup = () => { for (const f of [tmpDb, tmpZip]) { try { fs.unlinkSync(f); } catch (_) {} } };
  try {
    // Snapshot database yang konsisten (isi WAL ikut terbawa). Path dibuat
    // sendiri dari hex acak, jadi aman ditulis ke pernyataan SQL.
    db.exec("VACUUM INTO '" + tmpDb.replace(/'/g, "''") + "'");

    const counts = {
      items: db.prepare('SELECT COUNT(*) c FROM items').get().c,
      photos: db.prepare('SELECT COUNT(*) c FROM item_photos').get().c,
      moves: db.prepare('SELECT COUNT(*) c FROM moves').get().c,
      loans: db.prepare('SELECT COUNT(*) c FROM loans').get().c,
      sloans: db.prepare('SELECT COUNT(*) c FROM supplier_loans').get().c,
      so: db.prepare('SELECT COUNT(*) c FROM so_records').get().c,
      tools: db.prepare('SELECT COUNT(*) c FROM tools').get().c,
    };

    let photoFiles = 0;
    let returnFiles = 0;
    let skipped = 0;
    const fd = fs.openSync(tmpZip, 'w');
    try {
      const zip = new ZipWriter(fd);
      zip.addFile('gudang.db', tmpDb);

      const photos = db.prepare(`SELECT p.item_id, p.sort, p.photo, i.fd_code
        FROM item_photos p JOIN items i ON i.id = p.item_id
        ORDER BY p.item_id ASC, p.sort ASC, p.id ASC`).all();
      const usedNames = new Set();
      for (const p of photos) {
        const dec = decodePhotoDataUri(p.photo);
        if (!dec) { skipped++; continue; }
        const base = sanitizeFileBase(p.fd_code, 'barang-' + p.item_id);
        let name = 'foto/' + base + '-' + (p.sort + 1) + '.' + dec.ext;
        if (usedNames.has(name)) name = 'foto/' + base + '-' + p.item_id + '-' + (p.sort + 1) + '.' + dec.ext;
        usedNames.add(name);
        zip.addBuffer(name, dec.buf);
        photoFiles++;
      }

      const loanPhotos = db.prepare("SELECT id, return_photo FROM loans WHERE return_photo IS NOT NULL AND return_photo != '' ORDER BY id ASC").all();
      for (const l of loanPhotos) {
        const dec = decodePhotoDataUri(l.return_photo);
        if (!dec) { skipped++; continue; }
        zip.addBuffer('foto-pengembalian/pinjaman-alat-' + l.id + '.' + dec.ext, dec.buf);
        returnFiles++;
      }
      const sloanPhotos = db.prepare("SELECT id, return_photo FROM supplier_loans WHERE return_photo IS NOT NULL AND return_photo != '' ORDER BY id ASC").all();
      for (const s of sloanPhotos) {
        const dec = decodePhotoDataUri(s.return_photo);
        if (!dec) { skipped++; continue; }
        zip.addBuffer('foto-pengembalian/pinjaman-supplier-' + s.id + '.' + dec.ext, dec.buf);
        returnFiles++;
      }

      zip.addBuffer('data.xlsx', XLSX.write(buildBackupWorkbook(), { type: 'buffer', bookType: 'xlsx' }));
      zip.addBuffer('README.txt', Buffer.from(buildBackupReadme(counts, photoFiles, returnFiles, skipped), 'utf8'));
      zip.finish();
    } finally { fs.closeSync(fd); }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="backup-gudang-lengkap-' + todayLocal() + '.zip"');
    const stream = fs.createReadStream(tmpZip);
    stream.on('error', () => {
      cleanup();
      if (!res.headersSent) fail(res, 500, 'Gagal membaca file backup.');
      else res.destroy();
    });
    res.on('close', cleanup);
    stream.pipe(res);
  } catch (e) {
    cleanup();
    return fail(res, 500, 'Gagal membuat backup lengkap: ' + e.message);
  }
});

// v34: kompres ulang foto lama yang masih besar (Admin). Foto barang +
// foto bukti pengembalian di atas ambang diperkecil ke maks 800px/q72;
// sidik foto dihitung ulang (dikosongkan → backfill mengisi lagi), foto
// utama disinkronkan, lalu VACUUM supaya file database benar-benar menyusut.
// Kualitas turun sedikit dan tidak bisa dibatalkan — UI meminta konfirmasi.
app.post('/api/admin/recompress-photos', requireAuth, requireAdmin, async (req, res) => {
  const rows = db.prepare('SELECT id, item_id, photo FROM item_photos WHERE LENGTH(photo) > ?').all(PHOTO_SHRINK_THRESHOLD);
  const loanRows = db.prepare("SELECT id, return_photo FROM loans WHERE return_photo IS NOT NULL AND LENGTH(return_photo) > ?").all(PHOTO_SHRINK_THRESHOLD);
  const sloanRows = db.prepare("SELECT id, return_photo FROM supplier_loans WHERE return_photo IS NOT NULL AND LENGTH(return_photo) > ?").all(PHOTO_SHRINK_THRESHOLD);
  let shrunk = 0, beforeBytes = 0, afterBytes = 0;
  const touchedItems = new Set();
  for (const r of rows) {
    const out = await shrinkPhoto(r.photo);
    if (out === r.photo) continue;
    beforeBytes += r.photo.length; afterBytes += out.length; shrunk++;
    db.prepare('UPDATE item_photos SET photo = ?, photo_hash = NULL, photo_hist = NULL, photo_sig2 = \'\', photo_sig3 = \'\' WHERE id = ?').run(out, r.id);
    touchedItems.add(r.item_id);
  }
  for (const itemId of touchedItems) syncPrimaryPhoto(itemId);
  for (const r of loanRows) {
    const out = await shrinkPhoto(r.return_photo);
    if (out === r.return_photo) continue;
    beforeBytes += r.return_photo.length; afterBytes += out.length; shrunk++;
    db.prepare('UPDATE loans SET return_photo = ? WHERE id = ?').run(out, r.id);
  }
  for (const r of sloanRows) {
    const out = await shrinkPhoto(r.return_photo);
    if (out === r.return_photo) continue;
    beforeBytes += r.return_photo.length; afterBytes += out.length; shrunk++;
    db.prepare('UPDATE supplier_loans SET return_photo = ? WHERE id = ?').run(out, r.id);
  }
  if (shrunk > 0) { try { db.exec('VACUUM'); } catch (_) {} }
  // isi ulang sidik foto yang baru dikosongkan (bertahap; sisa menyusul di request berikutnya)
  if (shrunk > 0) { try { await backfillPhotoHashes(); } catch (_) {} }
  ok(res, { shrunk, beforeBytes, afterBytes, savedBytes: beforeBytes - afterBytes });
});

// Hapus SEMUA data sekali pakai (fresh start) — Admin saja. Endpoint ini
// SEMENTARA: dipakai sekali lewat halaman tersembunyi /reset-sekali.html,
// lalu dihapus lagi. Akun, sesi login, dan pengaturan TIDAK dihapus supaya
// Admin tetap bisa login sesudah reset.
// Konfirmasi harus persis 'HAPUS SEMUA'; kalau tidak cocok: 400 dan
// TIDAK ADA satu baris pun yang dihapus.
app.post('/api/admin/reset-once', requireAuth, requireAdmin, (req, res) => {
  const confirm = String((req.body && req.body.confirm) || '');
  if (confirm !== 'HAPUS SEMUA') return fail(res, 400, 'Ketik "HAPUS SEMUA" untuk mengonfirmasi penghapusan semua data.');
  const deleted = withTx(() => {
    const count = (t) => db.prepare('SELECT COUNT(*) c FROM ' + t).get().c;
    const out = {
      supplier_loans: count('supplier_loans'),
      loans: count('loans'),
      so_records: count('so_records'),
      so_sessions: count('so_sessions'),
      moves: count('moves'),
      tools: count('tools'),
      items: count('items'),
    };
    db.prepare('DELETE FROM supplier_loans').run();
    db.prepare('DELETE FROM loans').run();
    db.prepare('DELETE FROM so_records').run();
    db.prepare('DELETE FROM so_sessions').run();
    db.prepare('DELETE FROM moves').run();
    db.prepare('DELETE FROM tools').run();
    db.prepare('DELETE FROM items').run();
    return out;
  });
  ok(res, { deleted });
});

// Perbaikan sekali pakai (21 Des 2026): kembalikan stok MASKER KAIN
// (FD004090) dari 100 ke 1.550 sesudah salah pencet Sesuaikan stok.
// Hanya jalan bila stok sekarang persis 100 dan ada move Opname (SO)
// keluar 1.450 tanggal 21/12/2026; move itu dihapus, stok jadi 1.550.
app.post('/api/admin/fix-masker-kain', requireAuth, requireAdmin, (req, res) => {
  const r = withTx(() => {
    const item = db.prepare("SELECT * FROM items WHERE fd_code = 'FD004090'").get();
    if (!item) return { error: 'MASKER KAIN (FD004090) tidak ditemukan.', status: 404 };
    if (item.stock !== 100) return { error: 'Stok MASKER KAIN sekarang ' + item.stock + ', bukan 100. Tidak diubah.', status: 400 };
    const mv = db.prepare("SELECT * FROM moves WHERE item_id = ? AND note = 'Opname (SO)' AND kind = 'out' AND qty = 1450 AND date = '2026-12-21' ORDER BY id DESC LIMIT 1").get(item.id);
    if (!mv) return { error: 'Catatan Opname keluar 1.450 tanggal 21/12/2026 tidak ditemukan. Tidak diubah.', status: 400 };
    db.prepare('DELETE FROM moves WHERE id = ?').run(mv.id);
    db.prepare('UPDATE items SET stock = 1550, updated_at = ? WHERE id = ?').run(nowIso(), item.id);
    return { balance: 1550, name: item.name };
  });
  if (r.error) return fail(res, r.status || 400, r.error);
  ok(res, { balance: r.balance, name: r.name });
});

// ---------- file statis + PWA ----------
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return fail(res, 404, 'API tidak ditemukan.');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Retensi riwayat peminjaman TOOLS saja (permintaan user 10 Des 2026; peminjaman
// supplier TIDAK ikut dihapus): catatan tools yang SUDAH DIKEMBALIKAN lebih dari
// 30 hari sejak tanggal kembali dihapus otomatis beserta foto bukti
// pengembaliannya (return_photo tersimpan di baris yang sama). Peminjaman yang
// masih berjalan (dipinjam) TIDAK pernah dihapus berapa pun umurnya.
function cleanupOldLoans() {
  try {
    const a = db.prepare(`DELETE FROM loans
      WHERE status = 'dikembalikan'
        AND datetime(COALESCE(NULLIF(returned_at, ''), borrowed_at)) < datetime('now', '-30 days')`).run();
    const n = Number(a.changes || 0);
    if (n > 0) console.log('Retensi peminjaman tools: ' + n + ' riwayat >30 hari dihapus.');
    return n;
  } catch (e) {
    console.log('Retensi peminjaman tools gagal: ' + e.message);
    return 0;
  }
}

app.listen(PORT, () => {
  console.log('Gudang Sparepart jalan di http://localhost:' + PORT);
  console.log('Database: ' + DB_PATH);
  photoV2BackfillLoop(); // v37: hitung sidik v2 foto lama di latar
  initEmbedding(); // v38: unduh model embedding + backfill sidik v3 di latar
  cleanupOldLoans(); // retensi riwayat peminjaman >30 hari
  setInterval(cleanupOldLoans, 12 * 60 * 60 * 1000).unref();
});
