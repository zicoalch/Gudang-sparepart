// Gudang Sparepart — frontend SPA
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
let ME = null;            // {username, role}
let IS_ADMIN = false;
let currentView = 'dashboard';
let invSearch = '', invFilter = 'all', invRack = '', invMachine = '';
let importJobId = null, importSheet = null;
let takeItem = null;
let soItem = null;
let detailId = null, detailBack = 'dashboard';
let loanDetailKind = 'loan', loanDetailBack = 'loan'; // detail peminjaman: 'loan' | 'supplier'
let takeDetailBack = 'take'; // kembali dari detail catatan pengambilan
let deferredPrompt = null;

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; });

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.add('hidden'), 3500);
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmt(n) { return Number(n || 0).toLocaleString('id-ID'); }
// v29-desimal: stok boleh pecahan (6.5 MTR). Bulat tampil tanpa desimal ('12'),
// pecahan tampil dengan TITIK desimal ('6.5', sama seperti file SAP). Ribuan
// tetap gaya Indonesia ('1.234') bila bulat; bila pecahan, tanpa pemisah ribuan.
function fmtQty(n) {
  const v = Math.round(Number(n || 0) * 1000) / 1000;
  if (Number.isInteger(v)) return v.toLocaleString('id-ID');
  return String(v);
}
function localDate(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function fmtDateID(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return d + '/' + m + '/' + y;
}
// YOI / MOI — MOI 1 desimal (4,0 bln), YOI 2 desimal (0,33 thn)
function fmtMoi(v) { return v == null ? '–' : v.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' bln'; }
function fmtYoi(v) { return v == null ? '–' : v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' thn'; }
function timeOf(iso) {
  // Jam (HH:MM) dalam WIB dari timestamp ISO (UTC). Mengiris langsung dari
  // ISO memberi jam UTC — 7 jam lebih lambat dari jam di HP pengguna (WIB).
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
}

// Thumbnail daftar yang gagal dimuat (mis. foto rusak) diganti placeholder
document.addEventListener('error', (e) => {
  const t = e.target;
  if (t && t.matches && t.matches('img.thumb')) {
    const ph = document.createElement('span');
    ph.className = 'thumb thumb-empty';
    ph.innerHTML = '📦<span>Belum ada foto</span>';
    t.replaceWith(ph);
  }
}, true);

async function api(path, opts) {
  const r = await fetch(path, Object.assign({ credentials: 'same-origin' }, opts || {}));
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Terjadi kesalahan.');
    return j;
  }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r;
}
function apiJSON(path, body, method) {
  return api(path, {
    method: method || 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// ---------- navigasi ----------
function showView(name) {
  if ((name === 'so' || name === 'history' || name === 'supplier') && !IS_ADMIN) {
    toast(name === 'so' ? 'Menu Stock Opname hanya untuk Admin.' : name === 'supplier' ? 'Menu Supplier hanya untuk Admin.' : 'Menu Riwayat hanya untuk Admin.');
    if (currentView !== 'dashboard') showView('dashboard');
    return;
  }
  currentView = name;
  $$('.view').forEach((v) => v.classList.add('hidden'));
  const el = $('#view-' + name);
  if (el) el.classList.remove('hidden');
  $$('#topnav button').forEach((b) => b.classList.toggle('active', b.dataset.view === name || (name === 'detail' && b.dataset.view === 'inventory') || (name === 'add' && b.dataset.view === 'inventory') || (name === 'loan-detail' && b.dataset.view === loanDetailKind) || (name === 'take-detail' && b.dataset.view === 'take')));
  window.scrollTo(0, 0);
  if (name === 'dashboard') loadDashboard();
  if (name === 'inventory') loadInventory();
  if (name === 'take') loadTakeRecent();
  if (name === 'loan') loadLoans();
  if (name === 'supplier') loadSupplierLoans();
  if (name === 'so') { setSoTab('form'); loadSo(); }
  if (name === 'history') loadHistory();
  if (name === 'account') loadAccount();
  if (name === 'photo-search') loadPhotoSearchNote();
}
$('#topnav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-view]');
  if (b) showView(b.dataset.view);
});
$$('.menu-card[data-goto]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.goto === 'add') openAddForm();
  else showView(b.dataset.goto);
}));

// ---------- auth ----------
async function boot() {
  try {
    const st = await api('/api/status');
    if (st.setupNeeded) {
      $('#view-login').classList.remove('hidden');
      $('#setup-box').classList.remove('hidden');
      return;
    }
    const me = await api('/api/me').catch(() => null);
    if (me) { enterApp(me); return; }
    $('#view-login').classList.remove('hidden');
    $('#login-box').classList.remove('hidden');
  } catch (e) {
    $('#view-login').classList.remove('hidden');
    $('#login-box').classList.remove('hidden');
    showLoginError('Tidak bisa terhubung ke server. Coba lagi.');
  }
}
function showLoginError(msg) {
  const el = $('#login-error');
  el.textContent = msg; el.classList.remove('hidden');
}
$('#btn-setup').addEventListener('click', async () => {
  const pw = $('#setup-password').value, cf = $('#setup-confirm').value;
  try {
    await apiJSON('/api/setup', { password: pw, confirm: cf });
    toast('Akun Admin zico dibuat. Silakan login.');
    $('#setup-box').classList.add('hidden');
    $('#login-box').classList.remove('hidden');
    $('#login-username').value = 'zico';
  } catch (e) { showLoginError(e.message); }
});
async function doLogin() {
  const username = $('#login-username').value.trim();
  const password = $('#login-password').value;
  try {
    const r = await apiJSON('/api/login', { username, password });
    enterApp(r);
  } catch (e) { showLoginError(e.message); }
}
$('#btn-login').addEventListener('click', doLogin);
$('#login-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });

function enterApp(me) {
  ME = me; IS_ADMIN = me.role === 'admin';
  $('#view-login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#role-chip').textContent = me.username + ' · ' + (IS_ADMIN ? 'Admin' : 'User');
  $('#menu-add').style.display = IS_ADMIN ? '' : 'none';
  $('#menu-so').style.display = IS_ADMIN ? '' : 'none';
  $('#btn-add-from-inv').style.display = IS_ADMIN ? '' : 'none';
  $('#btn-open-import').style.display = IS_ADMIN ? '' : 'none';
  $$('#topnav button[data-view="history"]').forEach((b) => { b.style.display = IS_ADMIN ? '' : 'none'; });
  $$('#topnav button[data-view="supplier"]').forEach((b) => { b.style.display = IS_ADMIN ? '' : 'none'; });
  $('#btn-print-qr').style.display = IS_ADMIN ? '' : 'none';
  $('#tool-add-row').style.display = IS_ADMIN ? '' : 'none';
  // ganti password sendiri hanya Admin — atur sejak login (loadAccount
  // mengulanginya saat menu Akun dibuka)
  $('#btn-change-pw').style.display = IS_ADMIN ? '' : 'none';
  $('#acc-pw-hint').classList.toggle('hidden', IS_ADMIN);
  $('#dash-out-section').style.display = IS_ADMIN ? '' : 'none';
  $('#dash-date-row').style.display = IS_ADMIN ? '' : 'none';
  $('#dash-date').value = localDate();
  $('#so-date').value = localDate();
  showView('dashboard');
}
$('#btn-logout').addEventListener('click', async () => {
  await apiJSON('/api/logout', {});
  location.reload();
});
$('#btn-change-pw').addEventListener('click', () => $('#pw-box').classList.toggle('hidden'));
$('#btn-pw-save').addEventListener('click', async () => {
  try {
    await apiJSON('/api/change-password', { oldPassword: $('#pw-old').value, newPassword: $('#pw-new').value });
    toast('Password berhasil diganti.');
    $('#pw-box').classList.add('hidden');
    $('#pw-old').value = ''; $('#pw-new').value = '';
  } catch (e) { toast(e.message); }
});

// ---------- dashboard ----------
async function loadDashboard() {
  try {
    const s = await api('/api/stats');
    $('#st-items').textContent = fmt(s.items);
    $('#st-units').textContent = fmtQty(s.units);
    $('#st-low').textContent = fmt(s.low);
    $('#st-out').textContent = fmt(s.out);
    // Angka "Stok habis" jadi merah bila ada yang habis — sekaligus tanda kartunya bisa dipencet.
    $('#stat-out').classList.toggle('alert', s.out > 0);
    $('#st-racks').textContent = fmt(s.racks);
    $('#st-boxes').textContent = fmt(s.boxes);
  } catch (e) { /* diam */ }
  loadLoanAlert();
  if (IS_ADMIN) { loadOutHistory(); loadSupplierAlert(); }
}
// Kartu "Stok habis" di dashboard bisa dipencet — buka Inventaris dengan
// filter stok habis, lengkap dengan kotak peringatan di atas daftar.
function openOutOfStock() {
  invFilter = 'out';
  invSearch = '';
  const s = $('#inv-search'); if (s) s.value = '';
  syncIncompleteChip();
  showView('inventory');
  loadInventory();
}
$('#stat-out').addEventListener('click', openOutOfStock);
$('#stat-out').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openOutOfStock(); } });
// Kartu peringatan peminjaman terlambat — terlihat untuk Admin DAN User
async function loadLoanAlert() {
  const box = $('#dash-loan-alert');
  box.classList.add('hidden');
  try {
    const r = await api('/api/loans?status=terlambat');
    if (!r.overdueCount) return;
    const lines = r.loans.slice(0, 3).map((l) => esc(l.tool_name) + ' — ' + esc(l.borrower) + ' (terlambat ' + fmt(l.overdue_days) + ' hari)').join('<br>');
    const more = r.overdueCount > 3 ? '<br>+' + fmt(r.overdueCount - 3) + ' lagi…' : '';
    box.innerHTML = '⚠️ Ada <b>' + fmt(r.overdueCount) + ' peminjaman</b> sudah lewat 2 hari belum dikembalikan.<br>' + lines + more + '<br><span class="muted small">Ketuk untuk melihat →</span>';
    box.classList.remove('hidden');
  } catch (e) { /* diam */ }
}
$('#dash-loan-alert').addEventListener('click', () => showView('loan'));
async function loadOutHistory() {
  const date = $('#dash-date').value || localDate();
  $('#out-date-label').textContent = fmtDateID(date);
  try {
    const r = await api('/api/out-history?date=' + date);
    $('#out-total').textContent = fmtQty(r.total);
    const list = $('#out-list');
    if (!r.rows.length) { list.innerHTML = '<p class="muted">Belum ada sparepart keluar pada tanggal ini.</p>'; return; }
    list.innerHTML = r.rows.map((m, i) => `
      <button class="row" data-item="${m.item_id}">
        <span class="r-num">${i + 1}</span>
        <span class="r-stock">−${fmtQty(m.qty)}</span>
        <span class="r-name">${esc(m.item_name)}</span>
        <div class="r-sub">${esc(m.fd_code || '')} • ${esc(m.machine || '-')} • ${esc(m.taken_by || '-')} • ${timeOf(m.created_at)} WIB</div>
      </button>`).join('');
    list.querySelectorAll('[data-item]').forEach((b) => b.addEventListener('click', () => openDetail(+b.dataset.item, 'dashboard')));
  } catch (e) { $('#out-list').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#dash-date').addEventListener('change', loadOutHistory);
function downloadHistoryExport(date) {
  const url = '/api/history/export' + (date ? '?date=' + encodeURIComponent(date) : '');
  const a = document.createElement('a');
  a.href = url;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
$('#btn-export-out').addEventListener('click', () => {
  downloadHistoryExport($('#dash-date').value || localDate());
});
function downloadSapExport(date) {
  const a = document.createElement('a');
  a.href = '/api/history/export-sap?date=' + encodeURIComponent(date || localDate());
  document.body.appendChild(a);
  a.click();
  a.remove();
}
$('#btn-export-sap').addEventListener('click', () => {
  downloadSapExport($('#dash-date').value || localDate());
});

// ---------- infinite scroll (muat saat scroll) ----------
// Satu pola untuk semua daftar panjang (Inventaris, Pengambilan terakhir,
// Riwayat): halaman pertama dimuat, lalu saat sentinel di bawah daftar
// masuk viewport, halaman berikutnya ditempel di bawah — tanpa tombol
// halaman, tanpa lompat posisi scroll, tanpa duplikat.
// cfg: { list (elemen atau () => elemen), sentinel, status, moreBtn,
//   perPage, fetchPage(page) -> Promise<{rows, pages}>, render(rows),
//   emptyText, endText }
// - reset(): kosongkan daftar, muat ulang dari halaman 1 (dipakai saat
//   ganti pencarian/filter/tanggal, atau saat tab dibuka ulang).
// - setVisible(v): sembunyikan sentinel/status/tombol (dipakai Riwayat
//   mode harian, yang ringkasannya per tanggal dan tidak memakai scroll
//   tak berujung).
// Bila IntersectionObserver tidak ada (browser sangat lama), tampilkan
// tombol "Muat lebih" sebagai cadangan.
function createInfiniteList(cfg) {
  const st = { page: 0, loading: false, hasMore: true, seq: 0 };
  let observer = null;
  const listEl = () => (typeof cfg.list === 'function' ? cfg.list() : cfg.list);
  function setStatus(t) { if (cfg.status) cfg.status.textContent = t || ''; }
  function showMoreBtn(show) { if (cfg.moreBtn) cfg.moreBtn.classList.toggle('hidden', !show); }
  function setupObserver() {
    if (!('IntersectionObserver' in window)) { showMoreBtn(st.hasMore); return; }
    if (observer) return;
    observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore();
    }, { rootMargin: '400px' });
    observer.observe(cfg.sentinel);
  }
  async function loadMore() {
    if (st.loading || !st.hasMore) return;
    st.loading = true;
    const seq = st.seq;
    const page = st.page + 1;
    showMoreBtn(false);
    setStatus('Memuat…');
    try {
      const r = await cfg.fetchPage(page);
      if (seq !== st.seq) return; // sudah di-reset (mis. ganti pencarian)
      st.page = page;
      if (page === 1 && !r.rows.length) {
        listEl().innerHTML = '<p class="muted">' + esc(cfg.emptyText) + '</p>';
        st.hasMore = false;
        setStatus('');
        return;
      }
      cfg.render(r.rows, (page - 1) * (cfg.perPage || r.rows.length));
      if (page >= r.pages) { st.hasMore = false; setStatus(cfg.endText); }
      else setStatus('');
      setupObserver();
    } catch (e) {
      setStatus('');
      toast(e.message);
      // hasMore tetap true: scroll berikutnya (atau tombol) mencoba lagi
      showMoreBtn(!('IntersectionObserver' in window));
    } finally {
      if (seq === st.seq) st.loading = false;
    }
  }
  function reset() {
    st.seq++;
    st.page = 0;
    st.hasMore = true;
    st.loading = false;
    const el = listEl();
    if (el) el.innerHTML = '';
    showMoreBtn(false);
    setStatus('Memuat…');
    loadMore();
  }
  function setVisible(v) {
    if (cfg.sentinel) cfg.sentinel.classList.toggle('hidden', !v);
    if (cfg.status) cfg.status.classList.toggle('hidden', !v);
    showMoreBtn(v && st.hasMore && !('IntersectionObserver' in window));
  }
  if (cfg.moreBtn) cfg.moreBtn.addEventListener('click', loadMore);
  return { reset, loadMore, setVisible };
}
// Tempel baris-baris HTML ke daftar dan ikat event kliknya (hanya baris baru).
function appendRows(list, html, bind) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const nodes = Array.from(tmp.children);
  nodes.forEach((n) => list.appendChild(n));
  nodes.forEach(bind);
  return nodes;
}

// ---------- inventaris ----------
// v29: barang belum lengkap = No Rak kosong/"-" ATAU Kategori Mesin kosong/"-".
// Dihitung saat render dari data (bukan flag tersimpan) — merah hilang otomatis
// begitu kedua kolom terisi. Shelf dan Jolly Box TIDAK ikut menentukan.
function missingField(v) { return !v || String(v).trim() === '' || String(v).trim() === '-'; }
function isIncomplete(it) { return missingField(it.rack) || missingField(it.category); }
function missingFields(it) {
  const m = [];
  if (missingField(it.rack)) m.push('No Rak');
  if (missingField(it.category)) m.push('Kategori Mesin');
  return m;
}
let invTimer = null;
$('#inv-search').addEventListener('input', (e) => {
  clearTimeout(invTimer);
  invTimer = setTimeout(() => { invSearch = e.target.value.trim(); loadInventory(); }, 350);
});
function syncIncompleteChip() {
  $('#btn-inv-incomplete').classList.toggle('active', invFilter === 'incomplete');
  $('#inv-filter').value = invFilter === 'incomplete' ? 'all' : invFilter;
}
$('#btn-inv-incomplete').addEventListener('click', () => {
  invFilter = invFilter === 'incomplete' ? 'all' : 'incomplete';
  syncIncompleteChip();
  loadInventory();
});
$('#inv-filter').addEventListener('change', (e) => { invFilter = e.target.value; syncIncompleteChip(); loadInventory(); });
$('#inv-rack').addEventListener('change', (e) => { invRack = e.target.value; loadInventory(); });
$('#inv-machine').addEventListener('change', (e) => { invMachine = e.target.value; loadInventory(); });

function invRowHtml(it) {
  const thumb = it.hasPhoto
    ? '<img class="thumb" src="/api/items/' + it.id + '/photo" alt="Foto ' + esc(it.name) + '" loading="lazy">'
    : '<span class="thumb thumb-empty">📦<span>Belum ada foto</span></span>';
  const sub = (it.fd_code ? esc(it.fd_code) + ' • ' : '') + 'Rak ' + esc(it.rack || '-') + ' • Shaf ' + esc(it.shelf || '-') + ' • Box ' + esc(it.jolly_box || '-');
  const inc = isIncomplete(it);
  return '<button class="row' + (inc ? ' incomplete' : '') + '" data-item="' + it.id + '">'
    + thumb
    + '<span class="r-stock ' + (it.stock <= 0 ? 'low' : '') + '">' + fmtQty(it.stock) + ' <small>' + esc(it.unit) + '</small></span>'
    + '<span class="r-name">' + esc(it.name) + (inc ? ' <span class="badge red">Belum lengkap</span>' : '') + '</span>'
    + '<div class="r-sub">' + sub + '</div>'
    + '</button>';
}
const invInfinite = createInfiniteList({
  list: $('#inv-list'),
  sentinel: $('#inv-sentinel'),
  status: $('#inv-status'),
  moreBtn: $('#inv-more'),
  perPage: 50,
  emptyText: 'Tidak ada barang yang cocok.',
  endText: 'Semua barang sudah ditampilkan.',
  fetchPage: async (page) => {
    const r = await api('/api/items?search=' + encodeURIComponent(invSearch) + '&filter=' + invFilter + '&rack=' + encodeURIComponent(invRack) + '&machine=' + encodeURIComponent(invMachine) + '&page=' + page + '&perPage=50');
    $('#inv-count').textContent = fmtQty(r.total) + ' barang' + (invRack ? ' di Rak ' + invRack : '') + (invMachine ? ' mesin ' + invMachine : '');
    // Menu per rak: pilihan rak + hitungan barangnya, pilihan user dipertahankan.
    if (r.racks) {
      const sel = $('#inv-rack');
      sel.innerHTML = '<option value="">Semua rak</option>' + r.racks.map((x) =>
        '<option value="' + esc(x.rack) + '">Rak ' + esc(x.rack) + ' (' + fmt(x.c) + ' barang)</option>').join('');
      sel.value = invRack;
    }
    // Menu per mesin: pilihan mesin + hitungan barangnya, pilihan user dipertahankan.
    if (r.machines) {
      const msel = $('#inv-machine');
      msel.innerHTML = '<option value="">Semua mesin</option>' + r.machines.map((x) =>
        '<option value="' + esc(x.machine) + '">Mesin ' + esc(x.machine) + ' (' + fmt(x.c) + ' barang)</option>').join('');
      msel.value = invMachine;
    }
    // Peringatan stok habis — tampil di atas daftar selama filter "Stok habis" aktif.
    const ob = $('#inv-out-alert');
    if (invFilter === 'out' && r.total > 0) {
      ob.innerHTML = '⚠️ <b>Peringatan: ada ' + fmt(r.total) + ' barang stok habis.</b> Segera pesan / restock supaya tidak mengganggu produksi.';
      ob.classList.remove('hidden');
    } else {
      ob.classList.add('hidden');
    }
    // v29: chip "Belum lengkap (N)" — N = total global; sembunyikan bila 0 (kecuali filter sedang aktif).
    $('#inv-incomplete-count').textContent = fmt(r.incomplete || 0);
    $('#btn-inv-incomplete').classList.toggle('hidden', !(r.incomplete > 0) && invFilter !== 'incomplete');
    return { rows: r.items, pages: r.pages };
  },
  render: (rows) => {
    appendRows($('#inv-list'), rows.map(invRowHtml).join(''),
      (b) => b.addEventListener('click', () => openDetail(+b.dataset.item, 'inventory')));
  },
});
function loadInventory() { invInfinite.reset(); }
// ---------- cetak QR ----------
// Ukuran QR cetak (mm) dipilih user di menu Cetak QR; tersimpan di localStorage. Default 10mm = 1x1 cm.
function qrPrintMm() {
  const sel = $('#qr-size');
  const v = parseInt((sel && sel.value) || localStorage.getItem('qrPrintMm') || '10', 10);
  return [10, 15, 20, 30].includes(v) ? v : 10;
}
// Ukuran kertas cetak QR: A4 (210x297mm) atau F4/Folio (210x330mm, kertas stiker).
// @page size disuntikkan sebelum print supaya PDF benar-benar seukuran kertasnya.
const QR_PAPER_SIZES = { a4: '210mm 297mm', f4: '210mm 330mm' };
function qrPaper() {
  const sel = $('#qr-paper');
  const v = (sel && sel.value) || localStorage.getItem('qrPaper') || 'a4';
  return QR_PAPER_SIZES[v] ? v : 'a4';
}
function applyQrPageSize() {
  let st = $('#qr-page-style');
  if (!st) { st = document.createElement('style'); st.id = 'qr-page-style'; document.head.appendChild(st); }
  st.textContent = '@page { size: ' + QR_PAPER_SIZES[qrPaper()] + '; margin: 8mm; }';
}
// Format keluaran Cetak QR: 'pdf' (dialog cetak), 'png' (gambar per halaman),
// atau 'ai' (file vektor Adobe Illustrator — AI modern berbasis PDF; QR digambar
// sebagai garis vektor dan teks tetap bisa diedit).
function qrFormat() {
  const sel = $('#qr-format');
  const v = (sel && sel.value) || localStorage.getItem('qrFormat') || 'pdf';
  return (v === 'png' || v === 'ai') ? v : 'pdf';
}
// --- Ekspor PNG: gambar digambar manual di canvas meniru tata letak cetak ---
const QR_PAPER_MM = { a4: [210, 297], f4: [210, 330] };
function qrLayoutCols(qrMm, paperKey) {
  const [pageW, pageH] = QR_PAPER_MM[paperKey] || QR_PAPER_MM.a4;
  const margin = 8, gap = 3;
  const contentW = pageW - margin * 2;
  const cardMinW = qrMm + 20;
  const cols = Math.max(1, Math.floor((contentW + gap) / (cardMinW + gap)));
  const cardW = (contentW - (cols - 1) * gap) / cols;
  return { pageW, pageH, margin, gap, contentW, cols, cardW };
}
function qrPaginate(cardHeights, cols, pageH, margin, gap, firstPageTop) {
  const pages = [];
  let rows = [], y = firstPageTop;
  for (let i = 0; i < cardHeights.length; i += cols) {
    const rowIdx = [];
    let rowH = 0;
    for (let j = i; j < Math.min(i + cols, cardHeights.length); j++) { rowIdx.push(j); rowH = Math.max(rowH, cardHeights[j]); }
    if (y + rowH > pageH - margin && rows.length) { pages.push(rows); rows = []; y = margin; }
    rows.push({ y, rowH, items: rowIdx });
    y += rowH + gap;
  }
  if (rows.length) pages.push(rows);
  return pages;
}
function wrapTextLines(ctx, text, maxW) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let cur = '';
  const pushLong = (w) => {
    let part = '';
    for (const ch of w) {
      if (ctx.measureText(part + ch).width > maxW && part) { lines.push(part); part = ch; } else part += ch;
    }
    return part;
  };
  for (const w of words) {
    const cand = cur ? cur + ' ' + w : w;
    if (ctx.measureText(cand).width <= maxW) { cur = cand; continue; }
    if (cur) lines.push(cur);
    cur = ctx.measureText(w).width <= maxW ? w : pushLong(w);
  }
  if (cur) lines.push(cur);
  return lines;
}
async function renderQrPng(items, title) {
  const hint = $('#qr-format-hint');
  const setHint = (t) => { if (hint) hint.textContent = t; };
  if (!items.length) { setHint('Tidak ada barang untuk dibuatkan PNG.'); return; }
  setHint('Membuat PNG…');
  const qrMm = qrPrintMm();
  const paperKey = qrPaper();
  const L = qrLayoutCols(qrMm, paperKey);
  const DPI = 200, pxPerMm = DPI / 25.4;
  const ptPx = (pt) => pt * DPI / 72;
  const nameFont = '700 ' + ptPx(7.5) + 'px sans-serif';
  const codeFont = ptPx(7) + 'px sans-serif';
  const titleFont = '700 ' + ptPx(13) + 'px sans-serif';
  const mm = (v) => v * pxPerMm;
  // muat gambar QR dulu (se-asal, canvas tidak terkontaminasi)
  const imgs = await Promise.all(items.map((it) => new Promise((res) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => res(null);
    im.src = '/api/items/' + it.id + '/qr';
  })));
  const meas = document.createElement('canvas').getContext('2d');
  const textW = mm(L.cardW - 3);
  const nameLineHmm = 7.5 * 25.4 / 72 * 1.15;
  const codeLineHmm = 7 * 25.4 / 72 * 1.15;
  const wrapped = items.map((it) => {
    meas.font = nameFont;
    const nameLines = wrapTextLines(meas, it.name, textW);
    meas.font = codeFont;
    const codeLines = wrapTextLines(meas, it.fd_code || it.barcode || '', textW);
    return { nameLines, codeLines };
  });
  const cardHeights = wrapped.map((w) => 2 + qrMm + 1.5 + w.nameLines.length * nameLineHmm + w.codeLines.length * codeLineHmm + 2);
  const titleBlockMm = 13 * 25.4 / 72 * 1.15 + 4;
  const pages = qrPaginate(cardHeights, L.cols, L.pageH, L.margin, L.gap, L.margin + titleBlockMm);
  for (let p = 0; p < pages.length; p++) {
    const cv = document.createElement('canvas');
    cv.width = Math.round(mm(L.pageW));
    cv.height = Math.round(mm(L.pageH));
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    if (p === 0) {
      ctx.font = titleFont;
      ctx.textBaseline = 'top';
      ctx.fillText(title || 'QR Code Sparepart', cv.width / 2, mm(L.margin));
    }
    for (const row of pages[p]) {
      row.items.forEach((idx, c) => {
        const it = items[idx];
        const x = mm(L.margin + c * (L.cardW + L.gap));
        const y = mm(row.y);
        const wpx = mm(L.cardW), hpx = mm(cardHeights[idx]);
        ctx.strokeStyle = '#999999';
        ctx.lineWidth = mm(0.3);
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, y, wpx, hpx, mm(2)); else ctx.rect(x, y, wpx, hpx);
        ctx.stroke();
        const qrPx = mm(qrMm);
        const img = imgs[idx];
        if (img) { ctx.imageSmoothingEnabled = false; ctx.drawImage(img, x + (wpx - qrPx) / 2, y + mm(2), qrPx, qrPx); }
        let ty = y + mm(2 + qrMm + 1.5);
        ctx.fillStyle = '#000000';
        ctx.font = nameFont;
        ctx.textBaseline = 'top';
        for (const ln of wrapped[idx].nameLines) { ctx.fillText(ln, x + wpx / 2, ty); ty += mm(nameLineHmm); }
        ctx.fillStyle = '#333333';
        ctx.font = codeFont;
        for (const ln of wrapped[idx].codeLines) { ctx.fillText(ln, x + wpx / 2, ty); ty += mm(codeLineHmm); }
      });
    }
    await new Promise((res) => cv.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'cetak-qr-' + paperKey + '-halaman-' + (p + 1) + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { URL.revokeObjectURL(a.href); res(); }, 350);
    }, 'image/png'));
  }
  setHint('PNG selesai: ' + pages.length + ' halaman (' + paperKey.toUpperCase() + ', 200 DPI). Bila unduhan berikutnya tertahan, izinkan unduhan banyak file untuk situs ini.');
}
// --- Ekspor AI (vektor): PDF vektor ditulis manual, disimpan sebagai .ai ---
function wrapLines(measure, text, maxW) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let cur = '';
  const pushLong = (w) => {
    let part = '';
    for (const ch of w) {
      if (measure(part + ch) > maxW && part) { lines.push(part); part = ch; } else part += ch;
    }
    return part;
  };
  for (const w of words) {
    const cand = cur ? cur + ' ' + w : w;
    if (measure(cand) <= maxW) { cur = cand; continue; }
    if (cur) lines.push(cur);
    cur = measure(w) <= maxW ? w : pushLong(w);
  }
  if (cur) lines.push(cur);
  return lines;
}
function pdfEscapeText(s) {
  return String(s || '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, (c) => { const code = c.charCodeAt(0); return code <= 255 ? '\\' + code.toString(8).padStart(3, '0') : '?'; });
}
function buildAiPdf(items, vectors, title, qrMm, paperKey, measure) {
  const L = qrLayoutCols(qrMm, paperKey);
  const pt = (mmv) => mmv * 72 / 25.4;
  const pageW = pt(L.pageW), pageH = pt(L.pageH);
  const namePt = 7.5, codePt = 7, titlePt = 13;
  const nameLineHmm = namePt * 25.4 / 72 * 1.15;
  const codeLineHmm = codePt * 25.4 / 72 * 1.15;
  const textWpt = pt(L.cardW - 3);
  const wrapped = items.map((it) => ({
    nameLines: wrapLines((t) => measure(t, true, namePt), it.name, textWpt),
    codeLines: wrapLines((t) => measure(t, false, codePt), it.fd_code || it.barcode || '', textWpt),
  }));
  const cardHeights = wrapped.map((w) => 2 + qrMm + 1.5 + w.nameLines.length * nameLineHmm + w.codeLines.length * codeLineHmm + 2);
  const titleBlockMm = titlePt * 25.4 / 72 * 1.15 + 4;
  const pages = qrPaginate(cardHeights, L.cols, L.pageH, L.margin, L.gap, L.margin + titleBlockMm);
  const f = (n) => String(Math.round(n * 100) / 100);
  const textOp = (txt, bold, sizePt, cx, topMm) => {
    const tw = measure(txt, bold, sizePt);
    return 'BT /' + (bold ? 'F1' : 'F2') + ' ' + sizePt + ' Tf ' + f(cx - tw / 2) + ' ' + f(pageH - pt(topMm) - sizePt * 0.8) + ' Td (' + pdfEscapeText(txt) + ') Tj ET\n';
  };
  const pageStreams = pages.map((rows, p) => {
    let s = '1 1 1 rg 0 0 ' + f(pageW) + ' ' + f(pageH) + ' re f\n';
    if (p === 0) { s += '0 0 0 rg ' + textOp(title || 'QR Code Sparepart', true, titlePt, pageW / 2, L.margin); }
    for (const row of rows) row.items.forEach((idx, c) => {
      const vec = vectors[idx];
      const xMm = L.margin + c * (L.cardW + L.gap), yMm = row.y, hMm = cardHeights[idx];
      const x = pt(xMm), w = pt(L.cardW), h = pt(hMm), yTop = pageH - pt(yMm), yBot = yTop - h;
      const r = pt(2), k = r * 0.5523;
      s += '0.6 0.6 0.6 RG ' + f(pt(0.3)) + ' w ';
      s += f(x + r) + ' ' + f(yBot) + ' m ' + f(x + w - r) + ' ' + f(yBot) + ' l ' + f(x + w - r + k) + ' ' + f(yBot) + ' ' + f(x + w) + ' ' + f(yBot + r - k) + ' ' + f(x + w) + ' ' + f(yBot + r) + ' c ';
      s += f(x + w) + ' ' + f(yTop - r) + ' l ' + f(x + w) + ' ' + f(yTop - r + k) + ' ' + f(x + w - r + k) + ' ' + f(yTop) + ' ' + f(x + w - r) + ' ' + f(yTop) + ' c ';
      s += f(x + r) + ' ' + f(yTop) + ' l ' + f(x + r - k) + ' ' + f(yTop) + ' ' + f(x) + ' ' + f(yTop - r + k) + ' ' + f(x) + ' ' + f(yTop - r) + ' c ';
      s += f(x) + ' ' + f(yBot + r) + ' l ' + f(x) + ' ' + f(yBot + r - k) + ' ' + f(x + r - k) + ' ' + f(yBot) + ' ' + f(x + r) + ' ' + f(yBot) + ' c S\n';
      if (vec && vec.size) {
        const N = vec.size, total = N + 4, mod = pt(qrMm) / total;
        const qx = x + (w - pt(qrMm)) / 2 + 2 * mod;
        const qTop = yTop - pt(2) - 2 * mod;
        s += '0 0 0 rg ';
        for (let ry = 0; ry < N; ry++) {
          const rowStr = vec.rows[ry] || '';
          let runStart = -1;
          for (let rx = 0; rx <= N; rx++) {
            const on = rx < N && rowStr[rx] === '1';
            if (on && runStart < 0) runStart = rx;
            if (!on && runStart >= 0) { s += f(qx + runStart * mod) + ' ' + f(qTop - (ry + 1) * mod) + ' ' + f((rx - runStart) * mod) + ' ' + f(mod) + ' re f '; runStart = -1; }
          }
        }
        s += '\n';
      }
      let tyMm = yMm + 2 + qrMm + 1.5;
      s += '0 0 0 rg ';
      for (const ln of wrapped[idx].nameLines) { s += textOp(ln, true, namePt, x + w / 2, tyMm); tyMm += nameLineHmm; }
      s += '0.2 0.2 0.2 rg ';
      for (const ln of wrapped[idx].codeLines) { s += textOp(ln, false, codePt, x + w / 2, tyMm); tyMm += codeLineHmm; }
    });
    return s;
  });
  const objs = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = '<< /Type /Pages /Kids [' + pages.map((_, p) => (5 + p * 2) + ' 0 R').join(' ') + '] /Count ' + pages.length + ' >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pageStreams.forEach((stream, p) => {
    objs[5 + p * 2] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + f(pageW) + ' ' + f(pageH) + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + (6 + p * 2) + ' 0 R >>';
    objs[6 + p * 2] = '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream';
  });
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let i = 1; i < objs.length; i++) { offsets[i] = out.length; out += i + ' 0 obj\n' + objs[i] + '\nendobj\n'; }
  const xrefPos = out.length;
  out += 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n';
  for (let i = 1; i < objs.length; i++) out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  out += 'trailer\n<< /Size ' + objs.length + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF';
  return out;
}
async function renderQrVector(items, title) {
  const hint = $('#qr-format-hint');
  const setHint = (t) => { if (hint) hint.textContent = t; };
  if (!items.length) { setHint('Tidak ada barang untuk dibuatkan file AI.'); return; }
  setHint('Membuat file AI (vektor)…');
  const vectors = await Promise.all(items.map(async (it) => {
    try { const r = await api('/api/items/' + it.id + '/qr-vector'); return { size: r.size, rows: r.rows }; }
    catch (e) { return null; }
  }));
  const meas = document.createElement('canvas').getContext('2d');
  const measure = (t, bold, sizePt) => {
    meas.font = (bold ? '700 ' : '400 ') + sizePt + 'px Helvetica, Arial, sans-serif';
    return meas.measureText(t).width;
  };
  const paperKey = qrPaper();
  const pdf = buildAiPdf(items, vectors, title, qrPrintMm(), paperKey, measure);
  const blob = new Blob([pdf], { type: 'application/pdf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'cetak-qr-' + paperKey + '.ai';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  setHint('File AI selesai: cetak-qr-' + paperKey + '.ai (vektor penuh — QR garis, teks bisa diedit di Illustrator).');
}
function printQrCodes(items, title) {
  if (qrFormat() === 'png') { renderQrPng(items, title); return; }
  if (qrFormat() === 'ai') { renderQrVector(items, title); return; }
  const area = $('#print-area');
  applyQrPageSize();
  area.style.setProperty('--qr-mm', String(qrPrintMm()));
  const cards = items.map((it) => {
    const code = it.fd_code || it.barcode || '';
    return '<div class="qr-print-card">'
      + '<img src="/api/items/' + it.id + '/qr" alt="QR ' + esc(code) + '">'
      + '<b>' + esc(it.name) + '</b>'
      + '<span>' + esc(code) + '</span>'
      + '</div>';
  }).join('');
  area.innerHTML = '<h1 class="qr-print-title">' + esc(title || 'QR Code Sparepart') + '</h1>'
    + '<div class="qr-print-grid">' + cards + '</div>';
  area.classList.remove('hidden');
  // tunggu semua gambar QR termuat dulu supaya tidak tercetak kosong
  const imgs = Array.from(area.querySelectorAll('img'));
  let done = 0, fired = false;
  const finish = () => { if (!fired) { fired = true; window.print(); } };
  if (!imgs.length) { finish(); return; }
  const fallback = setTimeout(finish, 5000);
  imgs.forEach((img) => {
    const step = () => { if (++done >= imgs.length) { clearTimeout(fallback); finish(); } };
    if (img.complete) step();
    else { img.onload = step; img.onerror = step; }
  });
}
window.addEventListener('afterprint', () => { $('#print-area').classList.add('hidden'); });

async function fetchAllFilteredItems() {
  const all = [];
  let page = 1;
  for (;;) {
    const r = await api('/api/items?search=' + encodeURIComponent(invSearch) + '&filter=' + invFilter + '&rack=' + encodeURIComponent(invRack) + '&machine=' + encodeURIComponent(invMachine) + '&page=' + page + '&perPage=100');
    all.push(...r.items);
    if (page >= r.pages) break;
    page++;
  }
  return all;
}
$('#btn-print-qr').addEventListener('click', () => {
  // Buka pilihan cetak: semua barang pada filter ini, atau sebagian yang dipilih user.
  const box = $('#qr-pick-box');
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) {
    $('#qr-all-label').textContent = 'Semua barang pada filter ini' + ($('#inv-count').textContent ? ' (' + $('#inv-count').textContent + ')' : '') + (invSearch ? ' — cari: ' + invSearch : '') + '.';
    const savedMm = localStorage.getItem('qrPrintMm');
    if (savedMm) $('#qr-size').value = savedMm;
    const savedPaper = localStorage.getItem('qrPaper');
    if (savedPaper && QR_PAPER_SIZES[savedPaper]) $('#qr-paper').value = savedPaper;
    const savedFormat = localStorage.getItem('qrFormat');
    if (savedFormat === 'png' || savedFormat === 'pdf' || savedFormat === 'ai') $('#qr-format').value = savedFormat;
    updateQrPickedUI();
  }
});
$('#qr-size').addEventListener('change', () => localStorage.setItem('qrPrintMm', $('#qr-size').value));
$('#qr-paper').addEventListener('change', () => localStorage.setItem('qrPaper', $('#qr-paper').value));
$('#qr-format').addEventListener('change', () => localStorage.setItem('qrFormat', $('#qr-format').value));
$('#btn-qr-pick-close').addEventListener('click', () => $('#qr-pick-box').classList.add('hidden'));
// ---------- cetak QR: pilih sebagian ----------
const qrPicked = new Map(); // id -> item (pilihan tersimpan walau ganti kata kunci)
let qrPickTimer = null;
let qrPickSeq = 0;
let lastQrPickQuery = '';
function updateQrPickedUI() {
  const n = qrPicked.size;
  $('#qr-picked-count').textContent = fmt(n) + ' dipilih';
  $('#btn-qr-print-picked').disabled = n === 0;
  $('#qr-picked-list').innerHTML = Array.from(qrPicked.values()).map((it) =>
    '<div class="row"><span class="r-stock">' + fmtQty(it.stock) + ' <small>' + esc(it.unit) + '</small></span>'
    + '<span class="r-name">' + esc(it.name) + '</span>'
    + '<div class="r-sub">' + esc(it.fd_code || it.barcode || '') + '</div>'
    + '<button class="btn btn-small" data-qr-unpick="' + it.id + '">✕</button></div>').join('');
  $('#qr-picked-list').querySelectorAll('[data-qr-unpick]').forEach((b) => b.addEventListener('click', () => {
    qrPicked.delete(+b.dataset.qrUnpick);
    updateQrPickedUI();
    const cb = $('#qr-pick-list').querySelector('[data-qr-pick="' + b.dataset.qrUnpick + '"]');
    if (cb) cb.checked = false;
  }));
}
async function qrPickSearch() {
  const q = $('#qr-pick-search').value.trim();
  const box = $('#qr-pick-list');
  if (!q) { box.innerHTML = ''; $('#qr-pick-hint').textContent = 'Ketik untuk mencari barang.'; return; }
  if (q === lastQrPickQuery) return;
  const seq = ++qrPickSeq;
  try {
    const r = await api('/api/items?search=' + encodeURIComponent(q) + '&filter=all&page=1&perPage=20');
    if (seq !== qrPickSeq) return;
    if ($('#qr-pick-search').value.trim() !== q) return;
    lastQrPickQuery = q;
    if (!r.items.length) { box.innerHTML = ''; $('#qr-pick-hint').textContent = 'Tidak ada barang yang cocok.'; return; }
    $('#qr-pick-hint').textContent = '';
    box.innerHTML = r.items.map((it) => '<label class="row"><input type="checkbox" data-qr-pick="' + it.id + '"' + (qrPicked.has(it.id) ? ' checked' : '') + '>'
      + '<span class="r-stock">' + fmtQty(it.stock) + ' <small>' + esc(it.unit) + '</small></span>'
      + '<span class="r-name">' + esc(it.name) + '</span>'
      + '<div class="r-sub">' + esc(it.fd_code || it.barcode || '') + ' • Rak ' + esc(it.rack || '-') + ' • Shaf ' + esc(it.shelf || '-') + '</div></label>').join('');
    box.querySelectorAll('[data-qr-pick]').forEach((cb) => cb.addEventListener('change', () => {
      const id = +cb.dataset.qrPick;
      const it = r.items.find((x) => x.id === id);
      if (cb.checked) qrPicked.set(id, it); else qrPicked.delete(id);
      updateQrPickedUI();
    }));
  } catch (_) { /* diam saat mengetik: jangan tampilkan error di tengah ketikan */ }
}
$('#qr-pick-search').addEventListener('input', () => { clearTimeout(qrPickTimer); qrPickTimer = setTimeout(qrPickSearch, 300); });
$('#btn-qr-print-picked').addEventListener('click', () => {
  const items = Array.from(qrPicked.values()).filter((it) => it.fd_code || it.barcode);
  const skipped = qrPicked.size - items.length;
  if (!items.length) { toast('Barang yang dipilih tidak ada yang punya Kode FD / barcode.'); return; }
  printQrCodes(items, 'QR Code Sparepart — ' + items.length + ' barang pilihan');
  if (skipped) toast('Mencetak ' + items.length + ' QR. ' + skipped + ' barang dilewati (tanpa Kode FD / barcode).');
});
$('#btn-qr-clear-picked').addEventListener('click', () => {
  qrPicked.clear();
  lastQrPickQuery = '';
  qrPickSearch();
  updateQrPickedUI();
});
$('#btn-qr-print-all').addEventListener('click', async () => {
  try {
    toast('Menyiapkan lembar QR…');
    const all = await fetchAllFilteredItems();
    const withCode = all.filter((it) => it.fd_code || it.barcode);
    const skipped = all.length - withCode.length;
    if (!withCode.length) { toast('Tidak ada barang dengan Kode FD / barcode pada filter ini.'); return; }
    const label = invFilter === 'low' ? 'Stok menipis' : invFilter === 'out' ? 'Stok habis' : 'Semua barang';
    printQrCodes(withCode, 'QR Code Sparepart — ' + label + (invSearch ? ' — cari: ' + invSearch : ''));
    if (skipped) toast('Mencetak ' + withCode.length + ' QR. ' + skipped + ' barang dilewati (tanpa Kode FD / barcode).');
  } catch (e) { toast(e.message); }
});

$('#btn-add-from-inv').addEventListener('click', openAddForm);

// ---------- tambah / ubah ----------
const MAX_PHOTOS = 8;
// v32: daftar foto di form — entri {id, url} = foto lama, {data} = foto baru.
// Urutan array = urutan tampil; foto pertama adalah foto utama.
let addPhotos = [];
function renderAddPhotos() {
  const grid = $('#add-photos-grid');
  $('#photo-count-label').textContent = '(' + addPhotos.length + '/' + MAX_PHOTOS + ')';
  if (!addPhotos.length) { grid.innerHTML = '<p class="muted small">Belum ada foto.</p>'; return; }
  grid.innerHTML = addPhotos.map((p, i) =>
    '<div class="photo-cell"><img src="' + (p.data || p.url) + '" alt="Foto ' + (i + 1) + '">'
    + (i === 0 ? '<span class="photo-main-badge">Utama</span>' : '')
    + '<button type="button" class="photo-remove" data-photo-remove="' + i + '" aria-label="Hapus foto ' + (i + 1) + '">✕</button></div>'
  ).join('');
  grid.querySelectorAll('[data-photo-remove]').forEach((b) => b.addEventListener('click', () => {
    addPhotos.splice(parseInt(b.dataset.photoRemove, 10), 1);
    renderAddPhotos();
  }));
}
let fdDupItem = null; // barang lain yang Kode FD-nya sama (peringatan duplikat)
let fdCheckSeq = 0;   // penanda urutan cek, supaya hasil basi tidak menimpa hasil baru
let fdCheckTimer = null;
function openAddForm() {
  if (!IS_ADMIN) { toast('Hanya Admin yang boleh menambah sparepart.'); return; }
  resetAddForm();
  $('#add-title').textContent = 'Tambah Sparepart';
  showView('add');
}
function resetAddForm() {
  $('#form-add').reset();
  $('#add-id').value = '';
  addPhotos = [];
  renderAddPhotos();
  $('#photo-error').classList.add('hidden');
  fdDupItem = null;
  $('#add-fd-warning').classList.add('hidden');
  $('#add-fd-warning').innerHTML = '';
  $('#add-stock').value = '0';
  $('#add-unit').value = 'PCS';
}
// Peringatan Kode FD duplikat: cek apakah ada barang LAIN dengan Kode FD yang sama
// (abaikan huruf besar/kecil + spasi ujung). Mengembalikan barang yang cocok, atau null.
// Di form Ubah, kode milik barang yang sedang diedit sendiri tidak dihitung duplikat.
async function checkFdDuplicate() {
  const code = $('#add-fd').value.trim();
  const warnEl = $('#add-fd-warning');
  const seq = ++fdCheckSeq;
  fdDupItem = null;
  warnEl.classList.add('hidden');
  warnEl.innerHTML = '';
  if (!code) return null;
  let item = null;
  try {
    const r = await api('/api/items/lookup?code=' + encodeURIComponent(code));
    item = r.item;
  } catch (e) { return null; } // 404 = kode belum dipakai
  if (seq !== fdCheckSeq) return null; // hasil basi (user sudah mengetik kode lain)
  const editingId = $('#add-id').value;
  if (editingId && item.id === parseInt(editingId, 10)) return null; // kode milik sendiri
  fdDupItem = item;
  warnEl.innerHTML = '⚠️ Kode FD sudah dipakai: <b>' + esc(item.name) + '</b> — stok ' + fmtQty(item.stock) + ', rak ' + esc(item.rack || '-') + '. Kalau ini barang yang sama, pakai \'Ubah data\' atau impor Excel (mode update), jangan tambah baru.';
  warnEl.classList.remove('hidden');
  return item;
}
$('#add-fd').addEventListener('input', () => {
  clearTimeout(fdCheckTimer);
  fdCheckTimer = setTimeout(() => { checkFdDuplicate(); }, 400);
});
$('#add-fd').addEventListener('blur', () => {
  clearTimeout(fdCheckTimer);
  checkFdDuplicate();
});
// Semua penginputan teks otomatis HURUF KAPITAL saat diketik (permintaan user
// 27 Nov 2026). Satu listener di document (fase capture) supaya berlaku juga
// untuk input yang dibuat dinamis (form edit catatan, adj-note) dan jalan
// SEBELUM handler live-search / cek-duplikat membaca nilainya.
// DIKECUALIKAN: password (sensitif huruf besar-kecil), username login/buat
// akun (identifier — server sudah menormalkan ke huruf kecil), dan
// number/date/file/hidden/radio (bukan teks).
document.addEventListener('input', (e) => {
  const t = e.target;
  if (!t || t.tagName !== 'INPUT') return;
  const type = (t.type || 'text').toLowerCase();
  if (type !== 'text' && type !== 'search') return;
  if (t.id === 'login-username' || t.id === 'new-user-name') return;
  const v = t.value;
  if (!v || v === v.toUpperCase()) return;
  const s = t.selectionStart, en = t.selectionEnd;
  t.value = v.toUpperCase();
  try { t.setSelectionRange(s, en); } catch (_) {}
}, true);
$('#btn-cancel-add').addEventListener('click', () => showView(detailBack === 'detail' ? 'inventory' : (detailId ? 'detail' : 'inventory')));
async function handlePhotoFiles(files) {
  const errEl = $('#photo-error');
  errEl.classList.add('hidden');
  if (!files || !files.length) return;
  for (const file of files) {
    if (addPhotos.length >= MAX_PHOTOS) {
      errEl.textContent = 'Maksimal ' + MAX_PHOTOS + ' foto per barang.';
      errEl.classList.remove('hidden');
      break;
    }
    if (!file.type.startsWith('image/')) { errEl.textContent = 'File harus berupa gambar.'; errEl.classList.remove('hidden'); continue; }
    try {
      const dataUrl = await downscaleImage(file);
      addPhotos.push({ data: dataUrl });
      renderAddPhotos();
    } catch (e) {
      errEl.textContent = 'Foto gagal diproses (' + e.message + '). Coba foto langsung dari kamera, bukan dari galeri.';
      errEl.classList.remove('hidden');
    }
  }
}
function downscaleImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        // v34: foto disimpan maks 800px, JPEG q72, target ≤260 rb char (~195 KB)
        // supaya disk 0,5 GB muat jauh lebih banyak foto.
        const MAX = 800, TARGET = 260000;
        let w = img.naturalWidth, h = img.naturalHeight;
        const scale = Math.min(1, MAX / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        const encode = (cw, ch) => {
          canvas.width = cw; canvas.height = ch;
          canvas.getContext('2d').drawImage(img, 0, 0, cw, ch);
          let q = 0.72, out = canvas.toDataURL('image/jpeg', q);
          while (out.length > TARGET && q > 0.45) { q -= 0.08; out = canvas.toDataURL('image/jpeg', q); }
          return out;
        };
        let out = encode(w, h);
        while (out.length > TARGET && Math.max(w, h) > 480) {
          w = Math.max(1, Math.round(w * 0.8)); h = Math.max(1, Math.round(h * 0.8));
          out = encode(w, h);
        }
        URL.revokeObjectURL(url);
        if (out.length > 1200000) { reject(new Error('foto terlalu besar setelah dikompres')); return; }
        resolve(out);
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('file gambar tidak bisa dibaca')); };
    img.src = url;
  });
}
$('#add-photo-camera').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; handlePhotoFiles(files); });
$('#add-photo-gallery').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; handlePhotoFiles(files); });

$('#form-add').addEventListener('submit', async (e) => {
  e.preventDefault();
  // cek duplikat segar sebelum simpan (jaga-jaga bila user mengetik lalu langsung Simpan)
  const dup = await checkFdDuplicate();
  if (dup) {
    const code = $('#add-fd').value.trim();
    const msg = $('#add-id').value
      ? 'Kode FD ' + code + ' sudah dipakai oleh ' + dup.name + '. Tetap simpan perubahan ini?'
      : 'Kode FD ' + code + ' sudah dipakai oleh ' + dup.name + '. Tetap simpan sebagai barang baru?';
    if (!confirm(msg)) return;
  }
  const btn = $('#btn-save-item');
  btn.disabled = true; btn.textContent = 'Menyimpan…';
  const id = $('#add-id').value;
  const body = {
    name: $('#add-name').value, fd_code: $('#add-fd').value, barcode: $('#add-barcode').value,
    stock: $('#add-stock').value, unit: $('#add-unit').value, rack: $('#add-rack').value,
    shelf: $('#add-shelf').value, jolly_box: $('#add-box').value,
    category: $('#add-category').value, notes: $('#add-notes').value,
    photos: addPhotos.map((p) => (p.id ? { id: p.id } : { data: p.data })),
  };
  try {
    if (id) { await apiJSON('/api/items/' + id, body, 'PUT'); toast('Perubahan tersimpan.'); }
    else { await apiJSON('/api/items', body); toast('Sparepart berhasil ditambahkan.'); }
    resetAddForm();
    showView('inventory');
  } catch (err) { toast(err.message); }
  btn.disabled = false; btn.textContent = '💾 Simpan sparepart';
});

// ---------- detail barang / kartu stok ----------
async function openDetail(id, back) {
  detailId = id; detailBack = back || 'inventory';
  showView('detail');
  const box = $('#detail-content');
  box.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/items/' + id);
    const it = r.item;
    let html = '<div class="card">';
    // v32: galeri foto — foto besar + strip thumbnail; ketuk thumbnail untuk
    // mengganti foto besar, ketuk foto besar untuk membuka ukuran penuh.
    const photoList = (it.photos && it.photos.length)
      ? it.photos.map((p) => '/api/items/' + it.id + '/photos/' + p.id)
      : (it.photo ? [it.photo] : []);
    if (photoList.length) {
      html += '<a href="' + photoList[0] + '" target="_blank" rel="noopener" id="detail-photo-main-link"><img class="detail-photo" id="detail-photo-main" src="' + photoList[0] + '" alt="Foto ' + esc(it.name) + '"></a>';
      if (photoList.length > 1) {
        html += '<div class="photo-strip">' + photoList.map((u, i) =>
          '<button type="button" class="photo-thumb' + (i === 0 ? ' active' : '') + '" data-photo-idx="' + i + '"><img src="' + u + '" alt="Foto ' + (i + 1) + '" loading="lazy"></button>'
        ).join('') + '</div>'
        + '<p class="muted small">' + photoList.length + ' foto — ketuk thumbnail untuk melihat, ketuk foto besar untuk ukuran penuh.</p>';
      }
    }
    html += '<h2 style="margin-top:0">' + esc(it.name) + '</h2>';
    // v29: catatan merah bila data belum lengkap (dihitung dari data — hilang otomatis saat terisi).
    const miss = missingFields(it);
    if (miss.length) {
      html += '<p class="incomplete-note">⚠️ Data belum lengkap: ' + miss.map((m) => esc(m) + ' belum diisi').join(', ')
        + '. Lengkapi lewat "Ubah data" — warna merah hilang otomatis setelah terisi.</p>';
    }
    html += '<dl class="kv">'
      + '<dt>Kode FD</dt><dd>' + esc(it.fd_code || '-') + '</dd>'
      + '<dt>Barcode</dt><dd>' + esc(it.barcode || '-') + '</dd>'
      + '<dt>Stok</dt><dd><b>' + fmtQty(it.stock) + ' ' + esc(it.unit) + '</b>' + (it.stock <= 0 ? ' <span class="badge red">Habis</span>' : it.stock <= 5 ? ' <span class="badge">Menipis</span>' : '') + '</dd>'
      + '<dt>No rak</dt><dd' + (missingField(it.rack) ? ' class="missing"' : '') + '>' + esc(it.rack || '-') + '</dd>'
      + '<dt>Shaf</dt><dd>' + esc(it.shelf || '-') + '</dd>'
      + '<dt>Jolly box</dt><dd>' + esc(it.jolly_box || '-') + '</dd>'
      + '<dt>Kategori</dt><dd' + (missingField(it.category) ? ' class="missing"' : '') + '>' + esc(it.category || '-') + '</dd>'
      + '<dt>Catatan</dt><dd>' + esc(it.notes || '-') + '</dd>'
      + '</dl>'
      + '<p><a class="btn" href="/api/items/' + it.id + '/export">⬇ Ekspor Excel kartu stok</a> '
      + '<button class="btn" id="btn-take-this">📤 Ambil barang ini</button></p>';
    // QR code barang — isinya Kode FD (atau barcode bila tanpa Kode FD); scan di tab Ambil langsung memilih barang ini
    const qrCode = it.fd_code || it.barcode || '';
    if (qrCode) {
      html += '<div class="card qr-box"><h3>QR Code</h3>'
        + '<img class="qr-img" src="/api/items/' + it.id + '/qr" alt="QR ' + esc(qrCode) + '">'
        + '<p><b>' + esc(it.name) + '</b><br><span class="muted">' + esc(qrCode) + '</span></p>'
        + '<p><a class="btn" href="/api/items/' + it.id + '/qr" download="qr-' + esc(qrCode) + '.png">⬇ Unduh PNG</a> '
        + (IS_ADMIN ? '<button class="btn" id="btn-print-qr-one">🖨 Cetak</button>' : '') + '</p>'
        + '<p class="muted small">Scan QR ini di tab Ambil untuk langsung memilih barang.</p></div>';
    } else {
      html += '<div class="card qr-box"><h3>QR Code</h3>'
        + '<p class="error small">Barang ini belum punya Kode FD / barcode, jadi QR belum bisa dibuat. Tambahkan Kode FD dulu lewat "Ubah data".</p></div>';
    }
    if (IS_ADMIN) {
      html += '<p><button class="btn" id="btn-edit-item">✏️ Ubah data</button> '
        + '<button class="btn" id="btn-adjust-item">🔧 Atur stok</button> '
        + '<button class="btn btn-danger" id="btn-del-item">🗑 Hapus</button></p>'
        + '<div id="adjust-box" class="hidden"><div class="grid2">'
        + '<label>Jumlah <input type="number" id="adj-qty" min="1" step="any" value="1"></label>'
        + '<label>Jenis <select id="adj-kind"><option value="in">Masuk</option><option value="out">Keluar</option></select></label>'
        + '</div><label>Tanggal <input type="date" id="adj-date" value="' + localDate() + '" max="' + localDate() + '"></label>'
        + '<label>Keterangan <input id="adj-note" placeholder="cth: Opname"></label>'
        + '<button class="btn btn-primary" id="btn-adjust-save">Simpan penyesuaian</button></div>'
        + '<div id="move-edit-box" class="hidden"><h4>✏️ Ubah catatan penyesuaian</h4><div class="grid2">'
        + '<label>Jumlah <input type="number" id="move-edit-qty" min="1" step="any"></label>'
        + '<label>Jenis <select id="move-edit-kind"><option value="in">Masuk</option><option value="out">Keluar</option></select></label>'
        + '</div><label>Tanggal <input type="date" id="move-edit-date" max="' + localDate() + '"></label>'
        + '<label>Keterangan <input id="move-edit-note"></label>'
        + '<p><button class="btn btn-primary" id="btn-move-edit-save">💾 Simpan perubahan</button> '
        + '<button class="btn" id="btn-move-edit-cancel">Batal</button></p></div>';
    }
    html += '</div>';
    // Kartu YOI / MOI — rata-rata pemakaian dari history pengambilan
    const u = it.usage;
    html += '<div class="card"><h3>📊 Pemakaian — YOI / MOI</h3>';
    if (!u || !u.hasHistory) {
      html += '<p class="muted">Belum ada data pemakaian — MOI dan YOI belum bisa dihitung. Catat pengambilan dulu lewat menu Ambil.</p>';
    } else {
      html += '<dl class="kv">'
        + '<dt>MOI</dt><dd><b>' + fmtMoi(u.moi) + '</b></dd>'
        + '<dt>YOI</dt><dd><b>' + fmtYoi(u.yoi) + '</b></dd>'
        + '<dt>Rata-rata pakai</dt><dd>' + fmtQty(u.avgPerMonth) + ' / bulan — total ' + fmtQty(u.totalOut) + ' dipakai sejak ' + fmtDateID(u.firstDate) + ' (' + fmt(u.months) + ' bulan)</dd>'
        + '</dl>';
    }
    html += '<p class="muted small">MOI = stok / rata-rata pakai per bulan (berapa bulan stok akan habis); YOI = stok / rata-rata pakai per tahun. Rata-rata dihitung dari total pengambilan dibagi jumlah bulan sejak pertama kali dipakai (1 bulan = 30 hari, minimal 1 bulan).</p></div>';
    html += '<h3>Kartu Stok</h3>';
    if (!r.card.length) html += '<p class="muted">Belum ada pergerakan.</p>';
    for (const day of r.card) {
      html += '<div class="day-group card"><h4>' + fmtDateID(day.date) + ' — Sisa akhir hari: <b>' + fmtQty(day.endBalance) + '</b></h4>'
        + '<table><thead><tr><th>Keterangan</th><th class="num">Masuk</th><th class="num">Keluar</th><th class="num">Sisa</th></tr></thead><tbody>';
      for (const m of day.rows) {
        const ket = esc(m.note || (m.kind === 'in' ? 'Stok masuk' : 'Pengambilan'))
          + (m.machine ? ' • ' + esc(m.machine) : '') + (m.taken_by ? ' • ' + esc(m.taken_by) : '');
        const moveBtns = (IS_ADMIN && m.editable)
          ? '<br><button class="btn btn-small" data-move-edit="' + m.id + '" data-date="' + day.date + '" data-kind="' + m.kind + '" data-qty="' + m.qty + '" data-note="' + esc(m.note || '') + '">✏️ Ubah</button> '
            + '<button class="btn btn-small btn-danger" data-move-del="' + m.id + '">🗑 Hapus</button>' : '';
        html += '<tr><td>' + ket + moveBtns + '</td><td class="num">' + (m.kind === 'in' ? fmtQty(m.qty) : '') + '</td>'
          + '<td class="num">' + (m.kind === 'out' ? fmtQty(m.qty) : '') + '</td><td class="num">' + fmtQty(m.balance) + '</td></tr>';
      }
      html += '</tbody></table></div>';
    }
    box.innerHTML = html;
    // galeri: ketuk thumbnail mengganti foto besar + tautan ukuran penuh
    box.querySelectorAll('[data-photo-idx]').forEach((b) => b.addEventListener('click', () => {
      const u = photoList[parseInt(b.dataset.photoIdx, 10)];
      $('#detail-photo-main').src = u;
      $('#detail-photo-main-link').href = u;
      box.querySelectorAll('[data-photo-idx]').forEach((x) => x.classList.toggle('active', x === b));
    }));
    $('#btn-take-this').addEventListener('click', () => {
      $('#take-code').value = it.fd_code || it.barcode || '';
      showView('take');
      lookupTake();
    });
    const btnQrOne = $('#btn-print-qr-one');
    if (btnQrOne) btnQrOne.addEventListener('click', () => printQrCodes(
      [{ id: it.id, name: it.name, fd_code: it.fd_code, barcode: it.barcode }], 'QR Code — ' + it.name));
    if (IS_ADMIN) {
      $('#btn-edit-item').addEventListener('click', () => fillEditForm(it));
      $('#btn-del-item').addEventListener('click', async () => {
        if (!confirm('Hapus "' + it.name + '" beserta seluruh riwayatnya?')) return;
        try { await apiJSON('/api/items/' + it.id, undefined, 'DELETE'); toast('Barang dihapus.'); showView('inventory'); }
        catch (err) { toast(err.message); }
      });
      $('#btn-adjust-item').addEventListener('click', () => $('#adjust-box').classList.toggle('hidden'));
      $('#btn-adjust-save').addEventListener('click', async () => {
        try {
          const res = await apiJSON('/api/items/' + it.id + '/adjust', { qty: $('#adj-qty').value, kind: $('#adj-kind').value, note: $('#adj-note').value, date: $('#adj-date').value });
          toast('Stok sekarang: ' + fmtQty(res.balance));
          openDetail(it.id, detailBack);
        } catch (err) { toast(err.message); }
      });
      // ubah/hapus catatan penyesuaian dari kartu stok
      let editingMoveId = null;
      box.querySelectorAll('[data-move-edit]').forEach((b) => b.addEventListener('click', () => {
        editingMoveId = b.dataset.moveEdit;
        $('#move-edit-qty').value = b.dataset.qty;
        $('#move-edit-kind').value = b.dataset.kind;
        $('#move-edit-date').value = b.dataset.date;
        $('#move-edit-note').value = b.dataset.note || '';
        $('#move-edit-box').classList.remove('hidden');
        $('#move-edit-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }));
      $('#btn-move-edit-cancel').addEventListener('click', () => { editingMoveId = null; $('#move-edit-box').classList.add('hidden'); });
      $('#btn-move-edit-save').addEventListener('click', async () => {
        if (!editingMoveId) return;
        try {
          const res = await apiJSON('/api/moves/' + editingMoveId, {
            qty: $('#move-edit-qty').value, kind: $('#move-edit-kind').value,
            note: $('#move-edit-note').value, date: $('#move-edit-date').value,
          }, 'PUT');
          toast('Catatan diubah. Stok sekarang: ' + fmtQty(res.balance));
          openDetail(it.id, detailBack);
        } catch (err) { toast(err.message); }
      });
      box.querySelectorAll('[data-move-del]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Hapus catatan penyesuaian ini? Stok akan disesuaikan kembali.')) return;
        try {
          const res = await apiJSON('/api/moves/' + b.dataset.moveDel, undefined, 'DELETE');
          toast(res.message || ('Stok sekarang: ' + fmtQty(res.balance)));
          openDetail(it.id, detailBack);
        } catch (err) { toast(err.message); }
      }));
    }
  } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#btn-back-detail').addEventListener('click', () => {
  const back = ['dashboard', 'inventory', 'take', 'take-detail', 'loan', 'supplier', 'history', 'photo-search'].includes(detailBack) ? detailBack : 'inventory';
  showView(back);
});
function fillEditForm(it) {
  resetAddForm();
  $('#add-title').textContent = 'Ubah Sparepart';
  $('#add-id').value = it.id;
  $('#add-name').value = it.name;
  $('#add-fd').value = it.fd_code || '';
  $('#add-barcode').value = it.barcode || '';
  $('#add-stock').value = it.stock;
  $('#add-unit').value = it.unit || 'PCS';
  $('#add-rack').value = it.rack || '';
  $('#add-shelf').value = it.shelf || '';
  $('#add-box').value = it.jolly_box || '';
  $('#add-category').value = it.category || '';
  $('#add-notes').value = it.notes || '';
  // v32: muat semua foto yang ada ke grid form (foto lama tampil lewat URL-nya)
  addPhotos = (it.photos && it.photos.length)
    ? it.photos.map((p) => ({ id: p.id, url: '/api/items/' + it.id + '/photos/' + p.id }))
    : (it.photo ? [{ data: it.photo }] : []);
  renderAddPhotos();
  showView('add');
}

// ---------- cari pakai foto ----------
let queryPhotoData = '';
async function loadPhotoSearchNote() {
  try {
    const s = await api('/api/stats');
    $('#photo-search-note').textContent = s.withPhoto > 0
      ? '📷 ' + fmt(s.withPhoto) + ' dari ' + fmt(s.items) + ' barang punya foto dan bisa ditemukan lewat cara ini.'
      : 'Belum ada barang yang punya foto — tambahkan foto pada barang dulu supaya bisa dicari lewat cara ini.';
  } catch (e) { /* diam */ }
}
$('#btn-photo-search-inv').addEventListener('click', () => showView('photo-search'));
$('#btn-back-photo-search').addEventListener('click', () => showView('dashboard'));

async function handleQueryPhotoFile(file) {
  const errEl = $('#query-photo-error');
  errEl.classList.add('hidden');
  $('#btn-run-photo-search').disabled = true;
  queryPhotoData = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) { errEl.textContent = 'File harus berupa gambar.'; errEl.classList.remove('hidden'); return; }
  try {
    const dataUrl = await downscaleImage(file);
    queryPhotoData = dataUrl;
    const img = $('#query-photo-preview');
    img.src = dataUrl; img.classList.remove('hidden');
    $('#btn-run-photo-search').disabled = false;
  } catch (e) {
    errEl.textContent = 'Foto gagal diproses (' + e.message + '). Coba foto langsung dari kamera, bukan dari galeri.';
    errEl.classList.remove('hidden');
  }
}
$('#query-photo-camera').addEventListener('change', (e) => handleQueryPhotoFile(e.target.files[0]));
$('#query-photo-gallery').addEventListener('change', (e) => handleQueryPhotoFile(e.target.files[0]));

$('#btn-run-photo-search').addEventListener('click', async () => {
  if (!queryPhotoData) { toast('Foto barangnya dulu.'); return; }
  const box = $('#photo-results');
  const btn = $('#btn-run-photo-search');
  btn.disabled = true; btn.textContent = 'Mencari…';
  box.innerHTML = '<p class="muted">Membandingkan foto dengan barang yang tersimpan…</p>';
  try {
    const r = await apiJSON('/api/search/photo', { photo: queryPhotoData });
    if (!r.results.length) {
      box.innerHTML = r.withPhoto === 0
        ? '<p class="error">Belum ada barang yang punya foto, jadi belum ada yang bisa dicari lewat foto. Tambahkan foto pada barang dulu lewat "Ubah data".</p>'
        : '<p class="error">Tidak ada barang yang mirip — coba foto lebih dekat dengan cahaya yang terang.</p>';
      return;
    }
    const pct = (s) => Math.round(s * 100) + '%';
    const simClass = (s) => (s >= 0.75 ? 'sim-high' : s >= (r.threshold || 0.44) ? 'sim-mid' : 'sim-low');
    let html = '';
    if (!r.hasMatch) {
      html += '<p class="error">Tidak ada barang yang mirip — coba foto lebih dekat dengan cahaya yang terang. Di bawah ini 3 yang paling mendekati:</p>';
    } else {
      html += '<p>Barang yang paling mirip, diurutkan dari yang paling cocok:</p>';
    }
    const shown = r.hasMatch ? r.results : r.results.slice(0, 3);
    html += '<div class="list">' + shown.map((it) => `
      <button class="row" data-item="${it.id}">
        <img class="thumb" src="/api/items/${it.id}/photo" alt="Foto ${esc(it.name)}" onerror="this.style.display='none'">
        <span class="r-stock">${fmtQty(it.stock)} <small>${esc(it.unit)}</small></span>
        <span class="r-name">${esc(it.name)}</span>
        <div class="r-sub">${esc(it.fd_code || '')} • Kemiripan <span class="sim-badge ${simClass(it.score)}">${pct(it.score)} — ${esc(it.label)}</span></div>
      </button>`).join('') + '</div>';
    if (r.pendingBackfill > 0) html += '<p class="muted small">Catatan: ' + fmt(r.pendingBackfill) + ' foto lama masih dihitung sidiknya — cari sekali lagi bila barang yang dicari belum muncul.</p>';
    box.innerHTML = html;
    box.querySelectorAll('[data-item]').forEach((b) => b.addEventListener('click', () => openDetail(+b.dataset.item, 'photo-search')));
  } catch (e) {
    box.innerHTML = '<p class="error">' + esc(e.message) + '</p>';
  }
  btn.disabled = false; btn.textContent = '🔍 Cari barang yang mirip';
});

// ---------- ambil ----------
// Tanggal hari ini (zona waktu perangkat = WIB di HP user) untuk field
// tanggal Ambil: default hari ini, dan tidak boleh pilih masa depan.
// Dipanggil tiap kali field Ambil ditampilkan — nilai yang sudah dipilih
// user (mis. kemarin) tidak ditimpa.
function setTakeDateDefault() {
  const d = $('#take-date');
  if (!d) return;
  const t = localDate();
  d.max = t;
  if (!d.value) d.value = t;
}
// Jam dicatat hanya relevan bila tanggal pengambilan = tanggal dicatat;
// untuk back-date, jam itu jam pencatatan (hari ini), bukan jam pengambilan.
function moveTime(m) {
  return localDate(new Date(m.created_at)) === m.date ? ' ' + timeOf(m.created_at) : '';
}
let lastTakeQuery = '';
function selectTakeItem(item) {
  takeItem = item;
  // batalkan pencarian live yang masih tertunda/in-flight: responsnya tidak
  // boleh menimpa pilihan yang baru saja dibuat
  clearTimeout(takeLiveTimer);
  takeLiveSeq++;
  // barang terpilih untuk teks ini: Enter/blur ulang dengan teks sama tidak
  // me-render ulang (dan tidak menyembunyikan field yang sudah tampil)
  lastTakeQuery = $('#take-code').value.trim();
  $('#take-suggestions').classList.add('hidden');
  $('#take-error').classList.add('hidden');
  $('#take-item').innerHTML = '<div class="row"><span class="r-stock">' + fmtQty(item.stock) + ' <small>' + esc(item.unit) + '</small></span>'
    + '<span class="r-name">' + esc(item.name) + '</span>'
    + '<div class="r-sub">' + esc(item.fd_code || '') + ' • Rak ' + esc(item.rack || '-') + ' • Shaf ' + esc(item.shelf || '-') + ' • Box ' + esc(item.jolly_box || '-') + '</div></div>';
  $('#take-item').classList.remove('hidden');
  $('#take-fields').classList.remove('hidden');
  setTakeDateDefault();
  $('#take-qty').focus();
}
// ---------- deteksi TAP vs SCROLL pada saran (HP) ----------
// Bug: pemilihan saran diikat ke touchstart — begitu jari menyentuh saran
// saat SCROLL, saran langsung terpilih. Sekarang touchstart hanya mencatat
// posisi; touchend memilih HANYA bila jari nyaris tidak bergeser (<=10px).
// Selama jari menyentuh saran, lookup (blur/change) DITAHAN lewat flag
// active supaya daftar tidak me-render ulang di tengah ketukan (pengganti
// preventDefault di touchstart, yang justru memblokir scroll).
const TAP_MOVE_PX = 10;
function makeTapTracker() {
  let start = null;
  let payload = null;
  let guardTimer = null;
  const pos = (e) => (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || null;
  return {
    get active() { return !!start; },
    start(e, p) {
      const t = pos(e);
      start = t ? { x: t.clientX, y: t.clientY, moved: false } : { x: 0, y: 0, moved: false };
      payload = p;
      clearTimeout(guardTimer);
      // pengaman: jangan kunci lookup selamanya bila touchend tidak datang
      guardTimer = setTimeout(() => { start = null; payload = null; }, 2000);
    },
    move(e) {
      if (!start) return;
      const t = pos(e);
      if (t && (Math.abs(t.clientX - start.x) > TAP_MOVE_PX || Math.abs(t.clientY - start.y) > TAP_MOVE_PX)) start.moved = true;
    },
    end(e) {
      if (!start) return null;
      const p = payload;
      const wasTap = !start.moved;
      start = null; payload = null;
      clearTimeout(guardTimer);
      if (wasTap) { if (e.cancelable) e.preventDefault(); return p; }
      return null;
    },
    cancel() { start = null; payload = null; clearTimeout(guardTimer); },
  };
}
const takeTap = makeTapTracker();
const soTap = makeTapTracker();

// Pemilihan saran harus idempotent: di HP, satu ketukan bisa memicu
// touchstart + mousedown + click sekaligus; ketukan kedua untuk barang yang
// sama (yang sudah terpilih) tidak boleh mengulang apa pun.
function pickTakeSuggestion(it) {
  const cur = $('#take-code').value.trim();
  if (takeItem && takeItem.id === it.id && cur === lastTakeQuery) return; // sudah terpilih
  selectTakeItem(it);
}
function renderTakeSuggestions(items) {
  const box = $('#take-suggestions');
  // batasi 8 saran (server men-clamp perPage minimal 10, jadi cap ada di client)
  const shown = items.slice(0, 8);
  // daftar yang sama persis (id + stok) sudah tampil: jangan render ulang,
  // supaya tombol yang sedang diketuk tidak hancur diganti di tengah ketukan
  const sig = shown.map((x) => x.id + ':' + x.stock).join(',');
  if (box.dataset.suggestSig === sig && !box.classList.contains('hidden')) return;
  box.dataset.suggestSig = sig;
  box.innerHTML = '<p class="muted small">Pilih barang berdasarkan nama:</p>' + shown.map((it) => '<button type="button" class="row" data-take-suggest="' + it.id + '">'
    + '<span class="r-stock">' + fmtQty(it.stock) + ' <small>' + esc(it.unit) + '</small></span>'
    + '<span class="r-name">' + esc(it.name) + '</span>'
    + '<div class="r-sub">' + esc(it.fd_code || it.barcode || '') + ' • Rak ' + esc(it.rack || '-') + ' • Shaf ' + esc(it.shelf || '-') + ' • Box ' + esc(it.jolly_box || '-') + '</div></button>').join('');
  box.classList.remove('hidden');
  // TAP (bukan touchstart) yang memilih: touchstart hanya mencatat posisi,
  // touchend memilih bila jari tidak bergeser (<=10px); geser = scroll,
  // abaikan. mousedown (desktop, scroll pakai roda) + click (keyboard)
  // tetap memilih langsung seperti dulu; ketiganya idempotent.
  box.querySelectorAll('[data-take-suggest]').forEach((b) => {
    const findIt = () => shown.find((x) => x.id === +b.dataset.takeSuggest);
    const pick = (e) => {
      e.preventDefault();
      const it = findIt();
      if (it) pickTakeSuggestion(it);
    };
    b.addEventListener('touchstart', (e) => { const it = findIt(); if (it) takeTap.start(e, it); }, { passive: true });
    b.addEventListener('touchmove', (e) => takeTap.move(e), { passive: true });
    b.addEventListener('touchend', (e) => { const it = takeTap.end(e); if (it) pickTakeSuggestion(it); });
    b.addEventListener('touchcancel', () => takeTap.cancel());
    b.addEventListener('mousedown', pick);
    b.addEventListener('click', pick);
  });
}
async function lookupTake() {
  const code = $('#take-code').value.trim();
  const errEl = $('#take-error');
  // Jari sedang menyentuh saran (tap/scroll): jangan sentuh state apa pun
  // dulu — blur/change dari sentuhan itu tidak boleh me-render ulang daftar
  // di tengah ketukan; pemilihan (atau pengabaian) diputuskan di touchend.
  if (takeTap.active) return;
  // PENTING: guard ini HARUS dicek SEBELUM penyembunyian apa pun. Barang yang
  // sudah terpilih untuk teks ini (mis. lewat ketuk saran) tidak boleh
  // dihapus oleh Enter/blur susulan — dulu guard dicek setelah field
  // disembunyikan + takeItem di-nol-kan, sehingga field Jumlah/Mesin/Nama
  // pemakai kadang hilang begitu user mengetuk field Jumlah.
  if (code && code === lastTakeQuery && takeItem) return;
  errEl.classList.add('hidden');
  $('#take-suggestions').classList.add('hidden');
  $('#take-item').classList.add('hidden');
  $('#take-fields').classList.add('hidden');
  takeItem = null;
  if (!code) { lastTakeQuery = ''; return; }
  lastTakeQuery = code;
  try {
    // jalur cepat: Kode FD / barcode persis
    const r = await api('/api/items/lookup?code=' + encodeURIComponent(code));
    // sementara fetch jalan, barang mungkin sudah terpilih (mis. lewat saran
    // dari pencarian live): jangan timpa pilihan itu
    if (takeItem && $('#take-code').value.trim() === lastTakeQuery) return;
    selectTakeItem(r.item);
  } catch (e) {
    // bukan kode: cari berdasarkan nama (sebagian, tanpa peduli huruf besar/kecil)
    try {
      const r = await api('/api/items?search=' + encodeURIComponent(code) + '&filter=all&page=1&perPage=8');
      // jangan tampilkan saran bila barang sudah terpilih sementara itu
      if (takeItem && $('#take-code').value.trim() === lastTakeQuery) return;
      if (r.items && r.items.length) { renderTakeSuggestions(r.items); return; }
    } catch (_) { /* jatuh ke pesan tidak ditemukan */ }
    errEl.textContent = 'Barang dengan kode atau nama "' + code + '" tidak ditemukan.';
    errEl.classList.remove('hidden');
  }
}
$('#take-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookupTake(); } });
$('#take-code').addEventListener('change', lookupTake);
// Pencarian LIVE saat mengetik: saran nama muncul tanpa tekan Enter (di HP,
// Enter sering hanya menutup keyboard, jadi saran tidak pernah terlihat).
// Debounce 250 ms supaya ketik cepat tidak membanjiri server; respons yang
// kedaluwarsa diabaikan supaya saran lama tidak menimpa saran baru.
let takeLiveTimer = null;
let takeLiveSeq = 0;
let lastLiveQuery = '';
async function liveTakeSearch() {
  const q = $('#take-code').value.trim();
  if (!q) {
    // input dikosongkan: sembunyikan saran + bersihkan pilihan (mirip lookupTake)
    $('#take-suggestions').classList.add('hidden');
    $('#take-error').classList.add('hidden');
    $('#take-item').classList.add('hidden');
    $('#take-fields').classList.add('hidden');
    takeItem = null;
    lastTakeQuery = '';
    lastLiveQuery = '';
    return;
  }
  // barang sudah terpilih untuk teks ini: jangan ganggu (field tetap tampil)
  if (q === lastTakeQuery) return;
  // teks ini sudah dicari live: jangan fetch ulang
  if (q === lastLiveQuery) return;
  // query berubah dari barang yang tadi terpilih: bersihkan pilihan lama
  // (pilih saran baru akan menampilkan field lagi via selectTakeItem).
  // lastTakeQuery ikut direset — kalau tidak, ketik kembali teks yang sama
  // dengan pilihan lama langsung return tanpa fetch dan saran jadi basi.
  if (takeItem) {
    takeItem = null;
    lastTakeQuery = '';
    $('#take-item').classList.add('hidden');
    $('#take-fields').classList.add('hidden');
  }
  const seq = ++takeLiveSeq;
  try {
    const r = await api('/api/items?search=' + encodeURIComponent(q) + '&filter=all&page=1&perPage=8');
    if (seq !== takeLiveSeq) return; // sudah kedaluwarsa: ada pencarian lebih baru
    if ($('#take-code').value.trim() !== q) return; // teks sudah berubah
    if (q === lastTakeQuery) return; // sementara itu sudah terpilih (mis. lewat Enter)
    lastLiveQuery = q;
    if (r.items && r.items.length) renderTakeSuggestions(r.items);
    else $('#take-suggestions').classList.add('hidden');
  } catch (_) { /* diam saat mengetik: jangan tampilkan error di tengah ketikan */ }
}
$('#take-code').addEventListener('input', () => {
  clearTimeout(takeLiveTimer);
  takeLiveTimer = setTimeout(liveTakeSearch, 250);
});
$('#btn-save-take').addEventListener('click', async () => {
  if (!takeItem) { toast('Pilih barang dulu (ketik Kode FD / barcode).'); return; }
  const btn = $('#btn-save-take');
  btn.disabled = true;
  try {
    const r = await apiJSON('/api/take', { itemId: takeItem.id, qty: $('#take-qty').value, machine: $('#take-machine').value, takenBy: $('#take-by').value, date: $('#take-date').value });
    toast('Pengambilan tersimpan. Stok "' + r.name + '" sisa ' + fmtQty(r.balance) + '.');
    $('#take-code').value = ''; $('#take-qty').value = '1'; $('#take-machine').value = ''; $('#take-by').value = '';
    $('#take-date').value = localDate(); // kembali ke hari ini untuk pengambilan berikutnya
    $('#take-item').classList.add('hidden'); $('#take-fields').classList.add('hidden');
    $('#take-suggestions').classList.add('hidden');
    lastTakeQuery = '';
    takeItem = null;
    loadTakeRecent();
  } catch (e) { toast(e.message); }
  btn.disabled = false;
});
const takeInfinite = createInfiniteList({
  list: $('#take-recent'),
  sentinel: $('#take-sentinel'),
  status: $('#take-status'),
  moreBtn: $('#take-more'),
  perPage: 20,
  emptyText: 'Belum ada pengambilan.',
  endText: 'Semua pengambilan sudah ditampilkan.',
  fetchPage: async (page) => {
    const r = await api('/api/takes/recent?page=' + page + '&perPage=20');
    return { rows: r.takes, pages: r.pages };
  },
  render: (rows) => {
    appendRows($('#take-recent'), rows.map((m) => `
      <button class="row" data-take="${m.id}">
        <span class="r-stock">−${fmtQty(m.qty)}</span>
        <span class="r-name">${esc(m.item_name)}</span>
        <div class="r-sub">${esc(m.fd_code || '')} • ${esc(m.machine || '-')} • ${esc(m.taken_by || '-')} • ${fmtDateID(m.date)}${moveTime(m)}</div>
      </button>`).join(''),
      (b) => b.addEventListener('click', () => openTakeDetail(+b.dataset.take, 'take')));
  },
});
function loadTakeRecent() { takeInfinite.reset(); }

// ---------- detail catatan pengambilan (Ambil) ----------
// Baris "Pengambilan terakhir" bisa diklik → tampilkan semua informasi catatan
// itu, dengan tombol Hapus (per catatan, bukan per barang) dan Ubah (Admin).
// Latar: dulu satu-satunya Hapus yang bisa dicapai dari baris pengambilan
// adalah hapus barang di detail barang — menghapus barang beserta SEMUA
// riwayatnya, jadi 2 catatan pengambilan yang sama ikut hilang semua.
async function openTakeDetail(id, back) {
  takeDetailBack = back || 'take';
  showView('take-detail');
  const box = $('#take-detail-content');
  box.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/takes/' + id);
    const t = r.take;
    let html = '<div class="card">'
      + '<h2 style="margin-top:0">' + esc(t.item_name) + '</h2>'
      + '<dl class="kv">'
      + '<dt>Kode FD</dt><dd>' + esc(t.fd_code || '-') + '</dd>'
      + '<dt>Jumlah</dt><dd><b>−' + fmtQty(t.qty) + ' pcs</b></dd>'
      + '<dt>Dipakai di mesin</dt><dd>' + esc(t.machine || '-') + '</dd>'
      + '<dt>Nama pemakai</dt><dd>' + esc(t.taken_by || '-') + '</dd>'
      + '<dt>Tanggal</dt><dd>' + fmtDateID(t.date) + (localDate(new Date(t.created_at)) === t.date ? ' ' + timeOf(t.created_at) + ' WIB' : ' <span class="muted small">(dicatat ' + fmtDateTimeLocal(t.created_at) + ' WIB)</span>') + '</dd>'
      + '<dt>Dicatat oleh</dt><dd>' + esc(t.created_by || '-') + '</dd>'
      + '<dt>Keterangan</dt><dd>' + esc(t.note || '-') + '</dd>'
      + '</dl>'
      + '<p><button class="btn" id="btn-take-detail-item">📦 Lihat detail barang</button></p>';
    if (IS_ADMIN && t.editable) {
      html += '<p><button class="btn" id="btn-edit-take">✏️ Ubah</button> '
        + '<button class="btn btn-danger" id="btn-del-take">🗑 Hapus catatan</button></p>'
        + '<div id="take-edit-box" class="hidden"><div class="grid2">'
        + '<label>Jumlah *<input type="number" id="take-edit-qty" min="1" step="any" value="' + t.qty + '"></label>'
        + '<label>Dipakai di mesin<input id="take-edit-machine" value="' + esc(t.machine || '') + '" autocomplete="off"></label>'
        + '</div><label>Nama pemakai *<input id="take-edit-by" value="' + esc(t.taken_by || '') + '" autocomplete="off"></label>'
        + '<label>Tanggal<input type="date" id="take-edit-date" value="' + t.date + '" max="' + localDate() + '"></label>'
        + '<p><button class="btn btn-primary" id="btn-save-take-edit">💾 Simpan perubahan</button> '
        + '<button class="btn" id="btn-cancel-take-edit">Batal</button></p></div>';
    } else if (!t.editable) {
      html += '<p class="muted small">Catatan ini (' + esc(t.note || 'penyesuaian') + ') bukan catatan pengambilan — hanya bisa dilihat di sini. Penyesuaian stok manual bisa diubah/dihapus Admin lewat tombol Ubah/Hapus di Kartu Stok pada detail barang.</p>';
    }
    html += '<p><button class="btn" id="btn-close-take-detail">‹ Kembali</button></p></div>';
    box.innerHTML = html;
    $('#btn-take-detail-item').addEventListener('click', () => openDetail(t.item_id, 'take-detail'));
    $('#btn-close-take-detail').addEventListener('click', () => showView(takeDetailBack));
    if (IS_ADMIN && t.editable) {
      $('#btn-edit-take').addEventListener('click', () => $('#take-edit-box').classList.toggle('hidden'));
      $('#btn-cancel-take-edit').addEventListener('click', () => $('#take-edit-box').classList.add('hidden'));
      $('#btn-save-take-edit').addEventListener('click', async () => {
        try {
          const res = await apiJSON('/api/takes/' + t.id, {
            qty: $('#take-edit-qty').value,
            taken_by: $('#take-edit-by').value,
            machine: $('#take-edit-machine').value,
            date: $('#take-edit-date').value,
          }, 'PUT');
          toast('Catatan diubah. Stok sekarang: ' + fmtQty(res.balance));
          loadTakeRecent();
          openTakeDetail(t.id, takeDetailBack);
        } catch (err) { toast(err.message); }
      });
      $('#btn-del-take').addEventListener('click', async () => {
        if (!confirm('Hapus catatan pengambilan "' + t.item_name + '" — ' + t.qty + ' pcs oleh ' + (t.taken_by || '-') + '?\nHanya catatan ini yang dihapus; stok akan dikembalikan sebanyak ' + t.qty + ' pcs. Catatan pengambilan lain dari barang yang sama TIDAK ikut terhapus.')) return;
        try {
          const res = await apiJSON('/api/takes/' + t.id, undefined, 'DELETE');
          toast(res.message || 'Catatan dihapus.');
          showView('take');
        } catch (err) { toast(err.message); }
      });
    }
  } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#btn-back-take-detail').addEventListener('click', () => showView(takeDetailBack));

// tanggal+jam ISO (UTC) -> tanggal lokal id-ID, cth: 27/11/2026 14:05
function fmtDateTimeLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return fmtDateID(localDate(d)) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

// ---------- peminjaman tools (berbasis nama tools, tanpa kode) ----------
let tools = [];
let selectedTool = null;
let loanFilter = 'all';
let loanToolQuery = '';

let toolFilterQuery = '';
// Ikon kecil menyesuaikan nama tools (permintaan user 10 Des 2026).
function toolIcon(name) {
  const n = String(name || '').toUpperCase();
  if (/AVOMETER|MULTIMETER|MULTITESTER|OHMMETER/.test(n)) return '📟';
  if (/TESTPEN|TES PEN/.test(n)) return '⚡';
  if (/KACAMATA|GOGGLES|SAFETY GLASSES/.test(n)) return '🥽';
  if (/KABEL|CABLE/.test(n)) return '🔌';
  if (/GERINDA|GRINDER/.test(n)) return '💿';
  if (/BOR|DRILL/.test(n)) return '🛠️';
  if (/OBENG|SCREWDRIVER/.test(n)) return '🪛';
  if (/PALU|HAMMER/.test(n)) return '🔨';
  if (/GERGAJI|SAW/.test(n)) return '🪚';
  if (/GUNTING/.test(n)) return '✂️';
  if (/TANG/.test(n)) return '🗜️';
  if (/METERAN|ROLL METER|METER ROL/.test(n)) return '📏';
  if (/JANGKA|SIGMAT|CALIPER/.test(n)) return '📐';
  if (/SENTER|LAMPU/.test(n)) return '🔦';
  if (/KOMPRESOR/.test(n)) return '💨';
  if (/LAS|WELD/.test(n)) return '🔥';
  if (/KUAS|BRUSH/.test(n)) return '🖌️';
  if (/CAT|PAINT/.test(n)) return '🎨';
  if (/BAUT|MUR|SEKRUP|SCREW|BOLT/.test(n)) return '🔩';
  if (/RANTAI|CHAIN/.test(n)) return '⛓️';
  if (/KUNCI|WRENCH|SPANNER/.test(n)) return '🔧';
  return '🔧';
}
function toolChipHtml(t) {
  const del = IS_ADMIN ? '<button class="tc-del" data-del-tool="' + t.id + '" data-name="' + esc(t.name) + '" title="Hapus tools">✕</button>' : '';
  const badge = t.active_loans ? '<span class="tc-badge">dipinjam ' + t.active_loans + '</span>' : '';
  return '<div class="tool-chip"><span class="tc-name">' + toolIcon(t.name) + ' ' + esc(t.name) + '</span><span class="tc-meta">Ditambah ' + esc(t.created_by || '-') + '</span>' + badge + del + '</div>';
}
function renderToolList() {
  const box = $('#tool-list');
  const q = toolFilterQuery.trim().toLowerCase();
  const list = tools.filter((t) => !q || t.name.toLowerCase().includes(q));
  $('#tool-count').textContent = tools.length
    ? (q ? 'Menampilkan ' + list.length + ' dari ' + tools.length + ' tools.' : tools.length + ' tools terdaftar.')
    : '';
  const tgl = $('#btn-toggle-tools');
  tgl.textContent = '📋 Daftar tools terdaftar (' + tools.length + ') ' + ($('#tool-list-wrap').classList.contains('hidden') ? '▸' : '▾');
  box.innerHTML = list.length ? list.map(toolChipHtml).join('')
    : '<p class="muted">' + (tools.length ? 'Tidak ada tools yang cocok dengan saringan.' : (IS_ADMIN ? 'Belum ada tools. Tambahkan dulu di atas.' : 'Belum ada tools. Minta Admin untuk menambahkan tools.')) + '</p>';
  box.querySelectorAll('[data-del-tool]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Hapus tools "' + b.dataset.name + '"?')) return;
    try { await apiJSON('/api/tools/' + b.dataset.delTool, undefined, 'DELETE'); toast('Tools dihapus.'); loadTools(); }
    catch (e) { toast(e.message); }
  }));
}
async function loadTools() {
  try {
    const r = await api('/api/tools');
    tools = r.tools || [];
    if (selectedTool) selectedTool = tools.find((t) => t.id === selectedTool.id) || null;
    renderToolList();
    renderLoanToolList();
  } catch (e) { $('#tool-list').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#tool-filter').addEventListener('input', (e) => { toolFilterQuery = e.target.value; renderToolList(); });
$('#btn-toggle-tools').addEventListener('click', () => {
  const wrap = $('#tool-list-wrap');
  const open = wrap.classList.toggle('hidden') === false;
  $('#btn-toggle-tools').textContent = '📋 Daftar tools terdaftar (' + tools.length + ') ' + (open ? '▾' : '▸');
});
function renderLoanToolList() {
  const box = $('#loan-tool-list');
  const q = loanToolQuery.trim().toLowerCase();
  // Daftar pilihan hanya tampil saat nama dicari (permintaan user 10 Des 2026).
  if (!q) { box.innerHTML = '<p class="muted">' + (tools.length ? 'Ketik nama tools untuk memilih.' : (IS_ADMIN ? 'Belum ada tools. Tambahkan dulu di atas.' : 'Belum ada tools. Minta Admin untuk menambahkan tools.')) + '</p>'; return; }
  const list = tools.filter((t) => t.name.toLowerCase().includes(q));
  if (!list.length) { box.innerHTML = '<p class="muted">Tidak ada tools yang cocok.</p>'; return; }
  box.innerHTML = list.map((t) => '<button class="tool-chip' + (selectedTool && selectedTool.id === t.id ? ' selected' : '') + '" data-tool="' + t.id + '"><span class="tc-name">' + toolIcon(t.name) + ' ' + esc(t.name) + '</span>' + (t.active_loans ? '<span class="tc-badge">dipinjam ' + t.active_loans + '</span>' : '') + '</button>').join('');
  box.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => selectTool(+b.dataset.tool)));
}
function selectTool(id) {
  selectedTool = tools.find((t) => t.id === id) || null;
  const sel = $('#loan-tool-selected');
  if (!selectedTool) { sel.classList.add('hidden'); $('#loan-fields').classList.add('hidden'); return; }
  sel.innerHTML = '<div class="row"><span class="r-name">' + toolIcon(selectedTool.name) + ' ' + esc(selectedTool.name) + '</span><div class="r-sub">Tools dipilih — isi jumlah dan nama peminjam di bawah.</div></div>';
  sel.classList.remove('hidden');
  $('#loan-fields').classList.remove('hidden');
  loanToolQuery = ''; $('#loan-tool-search').value = '';
  renderLoanToolList();
  $('#loan-qty').focus();
}
$('#loan-tool-search').addEventListener('input', (e) => { loanToolQuery = e.target.value; renderLoanToolList(); });
$('#btn-add-tool').addEventListener('click', async () => {
  const name = $('#tool-name').value.trim();
  const errEl = $('#tool-error');
  errEl.classList.add('hidden');
  if (!name) { errEl.textContent = 'Nama tools wajib diisi.'; errEl.classList.remove('hidden'); return; }
  const btn = $('#btn-add-tool');
  btn.disabled = true;
  try {
    const r = await apiJSON('/api/tools', { name });
    toast('Tools "' + r.tool.name + '" ditambahkan.');
    $('#tool-name').value = '';
    await loadTools();
    selectTool(r.tool.id);
  } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); }
  btn.disabled = false;
});
$('#tool-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#btn-add-tool').click(); } });
$('#btn-save-loan').addEventListener('click', async () => {
  if (!selectedTool) { toast('Pilih tools dulu dari daftar.'); return; }
  const btn = $('#btn-save-loan');
  btn.disabled = true;
  try {
    const r = await apiJSON('/api/loans', { toolId: selectedTool.id, qty: $('#loan-qty').value, borrower: $('#loan-borrower').value, machine: $('#loan-machine').value });
    toast('Peminjaman tersimpan. "' + r.loan.tool_name + '" ' + fmt(r.loan.qty) + ' pcs dipinjam ' + r.loan.borrower + '. Jatuh tempo ' + fmtDateTimeLocal(r.loan.due_at) + '.');
    $('#loan-qty').value = '1'; $('#loan-borrower').value = ''; $('#loan-machine').value = '';
    loanToolQuery = ''; $('#loan-tool-search').value = '';
    selectedTool = null;
    $('#loan-tool-selected').classList.add('hidden'); $('#loan-fields').classList.add('hidden');
    renderLoanToolList();
    loadLoans();
    loadLoanAlert();
  } catch (e) { toast(e.message); }
  btn.disabled = false;
});

function loanBadge(l) {
  if (l.status === 'dikembalikan') return '<span class="badge green">✅ Dikembalikan</span>';
  if (l.overdue) return '<span class="badge red">⚠️ Terlambat' + (l.overdue_days >= 1 ? ' ' + fmt(l.overdue_days) + ' hari' : '') + '</span>';
  return '<span class="badge">Dipinjam</span>';
}
function loanRowHtml(l, withReturnBtn) {
  let sub = 'Dipinjam ' + fmtDateTimeLocal(l.borrowed_at) + ' • Jatuh tempo ' + fmtDateTimeLocal(l.due_at) + ' • Oleh ' + esc(l.borrowed_by || '-');
  if (l.status === 'dikembalikan') {
    sub += '<br>Dikembalikan ' + fmtDateTimeLocal(l.returned_at) + ' • Oleh ' + esc(l.returned_by || '-');
  }
  let photoHtml = '';
  if (l.status === 'dikembalikan' && l.hasReturnPhoto) {
    photoHtml = '<a href="/api/loans/' + l.id + '/return-photo" target="_blank" rel="noopener"><img class="thumb" src="/api/loans/' + l.id + '/return-photo" alt="Bukti pengembalian" loading="lazy"></a>';
  }
  const btn = withReturnBtn && l.status === 'dipinjam'
    ? ' <button class="btn btn-small btn-primary" data-return="' + l.id + '" data-name="' + esc(l.tool_name) + '">✅ Kembalikan</button>' : '';
  return '<div class="row" data-loan-detail="' + l.id + '">' + photoHtml
    + '<span class="r-stock">−' + fmt(l.qty) + '</span>'
    + '<span class="r-name">' + toolIcon(l.tool_name) + ' ' + esc(l.tool_name) + ' ' + loanBadge(l) + '</span>'
    + '<div class="r-sub">' + esc(l.borrower) + (l.machine ? ' • Mesin ' + esc(l.machine) : '') + ' • ' + sub + btn + '</div></div>';
}
function bindLoanRows(box) {
  box.querySelectorAll('[data-loan-detail]').forEach((el) => el.addEventListener('click', (e) => {
    if (e.target.closest('[data-return]') || e.target.closest('a')) return;
    openLoanDetail('loan', +el.dataset.loanDetail, 'loan');
  }));
  box.querySelectorAll('[data-return]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    openReturnBox('loan', +b.dataset.return, b.dataset.name);
  }));
}

async function loadLoans() {
  loadTools();
  const alertBox = $('#loan-alert');
  alertBox.classList.add('hidden');
  try {
    const r = await api('/api/loans?status=terlambat');
    if (r.overdueCount) {
      const lines = r.loans.map((l) => esc(l.tool_name) + ' — ' + esc(l.borrower) + ' • terlambat ' + fmt(l.overdue_days) + ' hari (jatuh tempo ' + fmtDateTimeLocal(l.due_at) + ')').join('<br>');
      alertBox.innerHTML = '⚠️ Ada <b>' + fmt(r.overdueCount) + ' peminjaman</b> sudah lewat 2 hari belum dikembalikan:<br>' + lines;
      alertBox.classList.remove('hidden');
    }
  } catch (e) { /* diam */ }
  const activeBox = $('#loan-active');
  activeBox.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/loans?status=dipinjam');
    if (!r.loans.length) { activeBox.innerHTML = '<p class="muted">Tidak ada pinjaman aktif.</p>'; }
    else {
      activeBox.innerHTML = r.loans.map((l) => loanRowHtml(l, true)).join('');
      bindLoanRows(activeBox);
    }
  } catch (e) { activeBox.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
  loadLoanHistory();
}
async function loadLoanHistory() {
  const box = $('#loan-list');
  box.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/loans?status=' + loanFilter);
    if (!r.loans.length) { box.innerHTML = '<p class="muted">Belum ada peminjaman.</p>'; return; }
    box.innerHTML = r.loans.map((l) => loanRowHtml(l, false)).join('');
    bindLoanRows(box);
  } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#loan-filter').addEventListener('change', (e) => { loanFilter = e.target.value; loadLoanHistory(); });

// ---------- detail peminjaman (Pinjam tools & Supplier) ----------
// Baris history (Pinjam + Supplier) bisa diklik → tampilkan semua informasi
// pinjaman itu, termasuk foto bukti pengembalian ukuran besar (ketuk foto
// untuk membuka ukuran penuh di tab baru, seperti thumbnail di baris history).
async function openLoanDetail(kind, id, back) {
  loanDetailKind = kind;
  loanDetailBack = back || kind;
  showView('loan-detail');
  const box = $('#loan-detail-content');
  box.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const path = kind === 'supplier' ? '/api/supplier-loans/' + id : '/api/loans/' + id;
    const r = await api(path);
    const l = r.loan;
    let html = '<div class="card">';
    if (l.hasReturnPhoto) {
      const photoUrl = (kind === 'supplier' ? '/api/supplier-loans/' : '/api/loans/') + l.id + '/return-photo';
      html += '<a href="' + photoUrl + '" target="_blank" rel="noopener"><img class="detail-photo" src="' + photoUrl + '" alt="Foto bukti pengembalian"></a>'
        + '<p class="muted small" style="text-align:center">Foto bukti pengembalian — ketuk untuk melihat lebih besar.</p>';
    }
    if (kind === 'supplier') {
      html += '<h2 style="margin-top:0">' + esc(l.item_name) + ' ' + supplierBadge(l) + '</h2>'
        + '<dl class="kv">'
        + '<dt>Kode FD</dt><dd>' + esc(l.fd_code || '-') + (l.non_stock ? ' <span class="badge">Non-stok</span>' : '') + '</dd>'
        + '<dt>Jumlah</dt><dd><b>' + fmt(l.qty) + ' pcs</b></dd>'
        + '<dt>Supplier</dt><dd>' + esc(l.supplier) + '</dd>'
        + '<dt>Tujuan</dt><dd>' + (l.purpose === 'service' ? 'Service' : 'Contoh') + '</dd>'
        + '<dt>Dibawa oleh</dt><dd>' + esc(l.taken_by || '-') + '</dd>'
        + '<dt>Dibawa</dt><dd>' + fmtDateTimeLocal(l.taken_at) + '</dd>'
        + '<dt>Jatuh tempo</dt><dd>' + fmtDateTimeLocal(l.due_at) + ' (pengingat ' + fmt(l.reminder_days) + ' hari)' + (l.overdue ? ' — <span class="badge red">Terlambat ' + fmt(l.overdue_days) + ' hari</span>' : '') + '</dd>'
        + '<dt>Status</dt><dd>' + (l.status === 'dikembalikan' ? 'Dikembalikan ' + fmtDateTimeLocal(l.returned_at) + ' • Oleh ' + esc(l.returned_by || '-') : l.status === 'tidak_kembali' ? 'Ditandai tidak kembali ' + fmtDateTimeLocal(l.returned_at) + ' • Oleh ' + esc(l.returned_by || '-') : 'Dibawa — belum kembali') + '</dd>'
        + '</dl>';
    } else {
      html += '<h2 style="margin-top:0">' + toolIcon(l.tool_name) + ' ' + esc(l.tool_name) + ' ' + loanBadge(l) + '</h2>'
        + '<dl class="kv">'
        + '<dt>Jumlah</dt><dd><b>' + fmt(l.qty) + ' pcs</b></dd>'
        + '<dt>Dipinjam oleh</dt><dd>' + esc(l.borrower) + '</dd>'
        + '<dt>Dipakai di mesin</dt><dd>' + esc(l.machine || '-') + '</dd>'
        + '<dt>Dicatat oleh</dt><dd>' + esc(l.borrowed_by || '-') + '</dd>'
        + '<dt>Dipinjam</dt><dd>' + fmtDateTimeLocal(l.borrowed_at) + '</dd>'
        + '<dt>Jatuh tempo</dt><dd>' + fmtDateTimeLocal(l.due_at) + (l.overdue ? ' — <span class="badge red">Terlambat ' + fmt(l.overdue_days) + ' hari</span>' : '') + '</dd>'
        + '<dt>Status</dt><dd>' + (l.status === 'dikembalikan' ? 'Dikembalikan ' + fmtDateTimeLocal(l.returned_at) + ' • Oleh ' + esc(l.returned_by || '-') : 'Dipinjam — belum kembali') + '</dd>'
        + '</dl>';
    }
    html += '<p><button class="btn" id="btn-close-loan-detail">‹ Kembali</button></p></div>';
    box.innerHTML = html;
    $('#btn-close-loan-detail').addEventListener('click', () => showView(loanDetailBack));
  } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#btn-back-loan-detail').addEventListener('click', () => showView(loanDetailBack));

// ---------- kotak pengembalian (dipakai Pinjam tools & Supplier) ----------
const returnState = { loan: { id: null, photo: '' }, supplier: { id: null, photo: '' } };
const RETURN_BOX = {
  loan: { box: '#return-box', name: '#return-loan-name', preview: '#return-photo-preview', camera: '#return-photo-camera', gallery: '#return-photo-gallery', remove: '#btn-return-photo-remove', error: '#return-photo-error', save: '#btn-save-return', cancel: '#btn-cancel-return' },
  supplier: { box: '#return-box-supplier', name: '#return-supplier-name', preview: '#return-supplier-photo-preview', camera: '#return-supplier-photo-camera', gallery: '#return-supplier-photo-gallery', remove: '#btn-return-supplier-photo-remove', error: '#return-supplier-photo-error', save: '#btn-save-return-supplier', cancel: '#btn-cancel-return-supplier' },
};
function openReturnBox(kind, id, name) {
  const c = RETURN_BOX[kind];
  returnState[kind] = { id, photo: '' };
  $(c.name).textContent = name;
  $(c.preview).classList.add('hidden');
  $(c.preview).src = '';
  $(c.remove).classList.add('hidden');
  $(c.error).classList.add('hidden');
  $(c.save).disabled = true;
  $(c.box).classList.remove('hidden');
  $(c.box).scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function closeReturnBox(kind) {
  const c = RETURN_BOX[kind];
  returnState[kind] = { id: null, photo: '' };
  $(c.box).classList.add('hidden');
}
async function handleReturnPhotoFile(kind, file) {
  const c = RETURN_BOX[kind];
  const errEl = $(c.error);
  errEl.classList.add('hidden');
  $(c.save).disabled = true;
  returnState[kind].photo = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) { errEl.textContent = 'File harus berupa gambar.'; errEl.classList.remove('hidden'); return; }
  try {
    const dataUrl = await downscaleImage(file);
    returnState[kind].photo = dataUrl;
    const img = $(c.preview);
    img.src = dataUrl; img.classList.remove('hidden');
    $(c.remove).classList.remove('hidden');
    $(c.save).disabled = false;
  } catch (e) {
    errEl.textContent = 'Foto gagal diproses (' + e.message + '). Coba foto langsung dari kamera, bukan dari galeri.';
    errEl.classList.remove('hidden');
  }
}
function bindReturnBox(kind) {
  const c = RETURN_BOX[kind];
  $(c.camera).addEventListener('change', (e) => handleReturnPhotoFile(kind, e.target.files[0]));
  $(c.gallery).addEventListener('change', (e) => handleReturnPhotoFile(kind, e.target.files[0]));
  $(c.remove).addEventListener('click', () => {
    returnState[kind].photo = '';
    $(c.preview).classList.add('hidden');
    $(c.preview).src = '';
    $(c.remove).classList.add('hidden');
    $(c.save).disabled = true;
  });
  $(c.cancel).addEventListener('click', () => closeReturnBox(kind));
  $(c.save).addEventListener('click', async () => {
    const st = returnState[kind];
    if (!st.id) return;
    if (!st.photo) { toast('Foto bukti pengembalian wajib diisi.'); return; }
    const btn = $(c.save);
    btn.disabled = true;
    try {
      if (kind === 'loan') {
        const r = await apiJSON('/api/loans/' + st.id + '/return', { photo: st.photo });
        toast('Pengembalian tersimpan. "' + r.loan.tool_name + '" sudah kembali.');
        closeReturnBox(kind);
        loadLoans(); loadLoanAlert();
      } else {
        const r = await apiJSON('/api/supplier-loans/' + st.id + '/return', { photo: st.photo });
        toast('Pengembalian tersimpan. Stok "' + r.loan.item_name + '"' + (r.balance == null ? ' (part non-stok).' : ' kembali menjadi ' + fmtQty(r.balance) + '.'));
        closeReturnBox(kind);
        loadSupplierLoans(); loadSupplierAlert();
      }
    } catch (e) { toast(e.message); }
    btn.disabled = false;
  });
}
bindReturnBox('loan');
bindReturnBox('supplier');

// ---------- peminjaman dibawa supplier (KHUSUS ADMIN) ----------
let supplierItem = null;
let supplierNonStockCode = '';
let supplierFilter = 'all';

// Kartu peringatan part dibawa supplier yang terlambat — hanya Admin
async function loadSupplierAlert() {
  const box = $('#dash-supplier-alert');
  box.classList.add('hidden');
  if (!IS_ADMIN) return;
  try {
    const r = await api('/api/supplier-loans?status=terlambat');
    if (!r.overdueCount) return;
    const lines = r.loans.slice(0, 3).map((l) => esc(l.item_name) + ' — ' + esc(l.supplier) + ' (terlambat ' + fmt(l.overdue_days) + ' hari)').join('<br>');
    const more = r.overdueCount > 3 ? '<br>+' + fmt(r.overdueCount - 3) + ' lagi…' : '';
    box.innerHTML = '⚠️ Ada <b>' + fmt(r.overdueCount) + ' part dibawa supplier</b> sudah lewat batas pengingat belum dikembalikan.<br>' + lines + more + '<br><span class="muted small">Ketuk untuk melihat →</span>';
    box.classList.remove('hidden');
  } catch (e) { /* diam */ }
}
$('#dash-supplier-alert').addEventListener('click', () => showView('supplier'));

function supplierBadge(l) {
  if (l.status === 'dikembalikan') return '<span class="badge green">✅ Dikembalikan</span>';
  if (l.status === 'tidak_kembali') return '<span class="badge">❌ Tidak kembali</span>';
  if (l.overdue) return '<span class="badge red">⚠️ Terlambat' + (l.overdue_days >= 1 ? ' ' + fmt(l.overdue_days) + ' hari' : '') + '</span>';
  return '<span class="badge">Dibawa</span>';
}
function supplierRowHtml(l, withButtons) {
  const purpose = l.purpose === 'service' ? 'Service' : 'Contoh';
  const nonStock = l.non_stock ? ' • Non-stok' : '';
  let sub = esc(l.fd_code || '') + ' • ' + purpose + nonStock + ' • Dibawa ' + fmtDateTimeLocal(l.taken_at) + ' • Jatuh tempo ' + fmtDateTimeLocal(l.due_at) + ' • Oleh ' + esc(l.taken_by || '-');
  if (l.status === 'dikembalikan') {
    sub += '<br>Dikembalikan ' + fmtDateTimeLocal(l.returned_at) + ' • Oleh ' + esc(l.returned_by || '-');
  } else if (l.status === 'tidak_kembali') {
    sub += '<br>Ditandai tidak kembali ' + fmtDateTimeLocal(l.returned_at) + ' • Oleh ' + esc(l.returned_by || '-');
  }
  let photoHtml = '';
  if (l.status === 'dikembalikan' && l.hasReturnPhoto) {
    photoHtml = '<a href="/api/supplier-loans/' + l.id + '/return-photo" target="_blank" rel="noopener"><img class="thumb" src="/api/supplier-loans/' + l.id + '/return-photo" alt="Bukti pengembalian" loading="lazy"></a>';
  }
  let btns = '';
  if (withButtons && l.status === 'dibawa') {
    btns = ' <button class="btn btn-small btn-primary" data-return-supplier="' + l.id + '" data-name="' + esc(l.item_name) + '">✅ Kembalikan</button>'
      + ' <button class="btn btn-small" data-not-returned="' + l.id + '" data-name="' + esc(l.item_name) + '">Tidak kembali</button>';
  }
  return '<div class="row" data-supplier-detail="' + l.id + '">' + photoHtml
    + '<span class="r-stock">−' + fmt(l.qty) + '</span>'
    + '<span class="r-name">' + esc(l.item_name) + ' ' + supplierBadge(l) + '</span>'
    + '<div class="r-sub">' + esc(l.supplier) + ' • ' + sub + btns + '</div></div>';
}
function bindSupplierRows(box) {
  // Ketuk baris history → detail peminjaman supplier (bukan detail barang).
  // Tombol Kembalikan / Tidak kembali dan link foto dikecualikan.
  box.querySelectorAll('[data-supplier-detail]').forEach((el) => el.addEventListener('click', (e) => {
    if (e.target.closest('[data-return-supplier]') || e.target.closest('[data-not-returned]') || e.target.closest('a')) return;
    openLoanDetail('supplier', +el.dataset.supplierDetail, 'supplier');
  }));
  box.querySelectorAll('[data-return-supplier]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    openReturnBox('supplier', +b.dataset.returnSupplier, b.dataset.name);
  }));
  box.querySelectorAll('[data-not-returned]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm('Tandai "' + b.dataset.name + '" sebagai TIDAK KEMBALI? Stok tidak akan bertambah dan record ini ditutup.')) return;
    try {
      await apiJSON('/api/supplier-loans/' + b.dataset.notReturned + '/not-returned', {});
      toast('Peminjaman ditandai tidak kembali.');
      loadSupplierLoans(); loadSupplierAlert();
    } catch (err) { toast(err.message); }
  }));
}

async function lookupSupplier() {
  const code = $('#supplier-code').value.trim();
  const errEl = $('#supplier-error');
  errEl.classList.add('hidden');
  $('#supplier-item').classList.add('hidden');
  $('#supplier-manual').classList.add('hidden');
  $('#supplier-fields').classList.add('hidden');
  supplierItem = null;
  supplierNonStockCode = '';
  if (!code) return;
  try {
    const r = await api('/api/items/lookup?code=' + encodeURIComponent(code));
    supplierItem = r.item;
    $('#supplier-item').innerHTML = '<div class="row"><span class="r-stock">' + fmtQty(r.item.stock) + ' <small>' + esc(r.item.unit) + '</small></span>'
      + '<span class="r-name">' + esc(r.item.name) + '</span>'
      + '<div class="r-sub">' + esc(r.item.fd_code || '') + ' • Rak ' + esc(r.item.rack || '-') + ' • Shaf ' + esc(r.item.shelf || '-') + ' • Box ' + esc(r.item.jolly_box || '-') + '</div></div>';
    $('#supplier-item').classList.remove('hidden');
    $('#supplier-fields').classList.remove('hidden');
    $('#supplier-qty').focus();
  } catch (e) {
    // kode tidak ada di stok → jalur non-stok: isi nama part manual
    supplierNonStockCode = code;
    $('#supplier-manual').classList.remove('hidden');
    $('#supplier-fields').classList.remove('hidden');
    $('#supplier-manual-name').focus();
  }
}
$('#supplier-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookupSupplier(); } });
$('#supplier-code').addEventListener('change', lookupSupplier);
$('#btn-save-supplier').addEventListener('click', async () => {
  const btn = $('#btn-save-supplier');
  btn.disabled = true;
  try {
    const body = { qty: $('#supplier-qty').value, supplier: $('#supplier-name').value, purpose: $('#supplier-purpose').value };
    if (supplierItem) body.itemId = supplierItem.id;
    else if (supplierNonStockCode) { body.code = supplierNonStockCode; body.manualName = $('#supplier-manual-name').value; }
    else { toast('Pilih barang dulu (ketik Kode FD / barcode).'); btn.disabled = false; return; }
    const r = await apiJSON('/api/supplier-loans', body);
    toast('Peminjaman supplier tersimpan. "' + r.loan.item_name + '"' + (r.balance == null ? ' (part non-stok).' : ' — stok sisa ' + fmtQty(r.balance) + '.') + ' Jatuh tempo ' + fmtDateTimeLocal(r.loan.due_at) + '.');
    $('#supplier-code').value = ''; $('#supplier-qty').value = '1'; $('#supplier-name').value = ''; $('#supplier-manual-name').value = '';
    $('#supplier-item').classList.add('hidden'); $('#supplier-manual').classList.add('hidden'); $('#supplier-fields').classList.add('hidden');
    supplierItem = null; supplierNonStockCode = '';
    loadSupplierLoans();
    loadSupplierAlert();
  } catch (e) { toast(e.message); }
  btn.disabled = false;
});

async function loadSupplierReminderSetting() {
  try {
    const r = await api('/api/settings');
    $('#supplier-reminder-days').value = r.settings.supplier_reminder_days;
  } catch (e) { /* diam */ }
}
$('#btn-save-supplier-reminder').addEventListener('click', async () => {
  const days = parseInt($('#supplier-reminder-days').value, 10);
  const errEl = $('#supplier-reminder-error');
  errEl.classList.add('hidden');
  const btn = $('#btn-save-supplier-reminder');
  btn.disabled = true;
  try {
    const r = await apiJSON('/api/settings/supplier-reminder-days', { days }, 'PUT');
    toast('Pengingat supplier disimpan: ' + r.supplier_reminder_days + ' hari. Jatuh tempo semua pinjaman aktif dihitung ulang.');
    loadSupplierLoans();
    loadSupplierAlert();
  } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); }
  btn.disabled = false;
});

async function loadSupplierLoans() {
  loadSupplierReminderSetting();
  const alertBox = $('#supplier-alert');
  alertBox.classList.add('hidden');
  try {
    const r = await api('/api/supplier-loans?status=terlambat');
    if (r.overdueCount) {
      const lines = r.loans.map((l) => esc(l.item_name) + ' — ' + esc(l.supplier) + ' (' + (l.purpose === 'service' ? 'Service' : 'Contoh') + ') • terlambat ' + fmt(l.overdue_days) + ' hari (jatuh tempo ' + fmtDateTimeLocal(l.due_at) + ')').join('<br>');
      alertBox.innerHTML = '⚠️ Ada <b>' + fmt(r.overdueCount) + ' part dibawa supplier</b> sudah lewat batas pengingat belum dikembalikan:<br>' + lines;
      alertBox.classList.remove('hidden');
    }
  } catch (e) { /* diam */ }
  const activeBox = $('#supplier-active');
  activeBox.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/supplier-loans?status=dibawa');
    if (!r.loans.length) { activeBox.innerHTML = '<p class="muted">Tidak ada part yang sedang dibawa supplier.</p>'; }
    else {
      activeBox.innerHTML = r.loans.map((l) => supplierRowHtml(l, true)).join('');
      bindSupplierRows(activeBox);
    }
  } catch (e) { activeBox.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
  loadSupplierHistory();
}
async function loadSupplierHistory() {
  const box = $('#supplier-list');
  box.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/supplier-loans?status=' + supplierFilter);
    if (!r.loans.length) { box.innerHTML = '<p class="muted">Belum ada peminjaman supplier.</p>'; return; }
    box.innerHTML = r.loans.map((l) => supplierRowHtml(l, false)).join('');
    bindSupplierRows(box);
  } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#supplier-filter').addEventListener('change', (e) => { supplierFilter = e.target.value; loadSupplierHistory(); });

// ---------- stock opname (SO) ----------
// Pelajaran dari bug intermiten di form Ambil: di lookupSo, guard "teks sama
// dengan yang terakhir dipilih" dicek SEBELUM ada penyembunyian/pengubahan
// state apa pun. Kalau tidak, change/blur yang terpicu sesaat setelah
// pemilihan saran akan menyembunyikan field yang baru tampil (takeItem
// di-nol-kan dulu, guard baru dicek sesudahnya).
let lastSoQuery = '';
let soLiveTimer = null;
let soLiveSeq = 0;
let lastSoLiveQuery = '';
function selectSoItem(item) {
  soItem = item;
  // Pemilihan menang atas pencarian live yang tertunda/sedang berjalan:
  // batalkan timer debounce dan buat respons fetch lama kedaluwarsa, supaya
  // saran tidak me-render ulang saat user sedang mengetuk.
  clearTimeout(soLiveTimer);
  soLiveSeq++;
  // barang terpilih untuk teks ini: Enter/blur/change ulang dengan teks sama
  // tidak me-render ulang (dan tidak menyembunyikan field yang sudah tampil)
  lastSoQuery = $('#so-code').value.trim();
  $('#so-suggestions').classList.add('hidden');
  $('#so-error').classList.add('hidden');
  $('#so-item').innerHTML = '<div class="row"><span class="r-stock">' + fmtQty(item.stock) + ' <small>' + esc(item.unit) + '</small></span>'
    + '<span class="r-name">' + esc(item.name) + '</span>'
    + '<div class="r-sub">' + esc(item.fd_code || '') + ' • Rak ' + esc(item.rack || '-') + ' • Shaf ' + esc(item.shelf || '-') + ' • Box ' + esc(item.jolly_box || '-') + ' • Stok sistem: ' + fmtQty(item.stock) + '</div></div>';
  $('#so-item').classList.remove('hidden');
  $('#so-fields').classList.remove('hidden');
  $('#so-counted').focus();
}
function renderSoSuggestions(items) {
  const box = $('#so-suggestions');
  // batasi 8 saran (server men-clamp perPage minimal 10, jadi cap ada di client)
  const shown = items.slice(0, 8);
  box.innerHTML = '<p class="muted small">Pilih barang berdasarkan nama:</p>' + shown.map((it) => '<button type="button" class="row" data-so-suggest="' + it.id + '">'
    + '<span class="r-stock">' + fmtQty(it.stock) + ' <small>' + esc(it.unit) + '</small></span>'
    + '<span class="r-name">' + esc(it.name) + '</span>'
    + '<div class="r-sub">' + esc(it.fd_code || it.barcode || '') + ' • Rak ' + esc(it.rack || '-') + ' • Shaf ' + esc(it.shelf || '-') + ' • Box ' + esc(it.jolly_box || '-') + '</div></button>').join('');
  box.classList.remove('hidden');
  // Sama seperti saran Ambil: TAP yang memilih (touchstart catat posisi,
  // touchend memilih bila jari tidak bergeser <=10px); mousedown + click
  // tetap memilih langsung.
  box.querySelectorAll('[data-so-suggest]').forEach((b) => {
    const findIt = () => shown.find((x) => x.id === +b.dataset.soSuggest);
    b.addEventListener('touchstart', (e) => { const it = findIt(); if (it) soTap.start(e, it); }, { passive: true });
    b.addEventListener('touchmove', (e) => soTap.move(e), { passive: true });
    b.addEventListener('touchend', (e) => { const it = soTap.end(e); if (it) selectSoItem(it); });
    b.addEventListener('touchcancel', () => soTap.cancel());
    b.addEventListener('mousedown', (e) => { e.preventDefault(); const it = findIt(); if (it) selectSoItem(it); });
  });
}
async function liveSoSearch() {
  const q = $('#so-code').value.trim();
  if (!q) {
    // input dikosongkan: sembunyikan saran + bersihkan pilihan (mirip lookupSo)
    $('#so-suggestions').classList.add('hidden');
    $('#so-error').classList.add('hidden');
    $('#so-item').classList.add('hidden');
    $('#so-fields').classList.add('hidden');
    soItem = null;
    lastSoQuery = '';
    lastSoLiveQuery = '';
    return;
  }
  // barang sudah terpilih untuk teks ini: jangan ganggu (field tetap tampil)
  if (q === lastSoQuery) return;
  // teks ini sudah dicari live: jangan fetch ulang
  if (q === lastSoLiveQuery) return;
  // query berubah dari barang yang tadi terpilih: bersihkan pilihan lama
  // (pilih saran baru akan menampilkan field lagi via selectSoItem).
  // lastSoQuery ikut direset — kalau tidak, ketik kembali teks yang sama
  // dengan pilihan lama langsung return tanpa fetch dan saran jadi basi.
  if (soItem) {
    soItem = null;
    lastSoQuery = '';
    $('#so-item').classList.add('hidden');
    $('#so-fields').classList.add('hidden');
  }
  const seq = ++soLiveSeq;
  try {
    const r = await api('/api/items?search=' + encodeURIComponent(q) + '&filter=all&page=1&perPage=8');
    if (seq !== soLiveSeq) return; // sudah kedaluwarsa: ada pencarian lebih baru
    if ($('#so-code').value.trim() !== q) return; // teks sudah berubah
    if (q === lastSoQuery) return; // sementara itu sudah terpilih (mis. lewat Enter)
    lastSoLiveQuery = q;
    if (r.items && r.items.length) renderSoSuggestions(r.items);
    else $('#so-suggestions').classList.add('hidden');
  } catch (_) { /* diam saat mengetik: jangan tampilkan error di tengah ketikan */ }
}
async function lookupSo() {
  if (!soSession) { toast('Mulai SO dulu (isi judul SO).'); return; }
  const code = $('#so-code').value.trim();
  const errEl = $('#so-error');
  // Jari sedang menyentuh saran (tap/scroll): jangan sentuh state dulu.
  if (soTap.active) return;
  // GUARD DULU, sebelum menyembunyikan/mengubah apa pun: teks sama dengan
  // yang terakhir dipilih dan barang masih terpilih -> jangan sentuh state.
  // Ini yang membedakan dari bug Ambil (hide dulu, guard belakangan).
  if (code === lastSoQuery && soItem) return;
  if (!code) {
    lastSoQuery = '';
    lastSoLiveQuery = '';
    soItem = null;
    $('#so-suggestions').classList.add('hidden');
    $('#so-item').classList.add('hidden');
    $('#so-fields').classList.add('hidden');
    return;
  }
  errEl.classList.add('hidden');
  $('#so-suggestions').classList.add('hidden');
  $('#so-item').classList.add('hidden');
  $('#so-fields').classList.add('hidden');
  soItem = null;
  lastSoQuery = code;
  try {
    // jalur cepat: Kode FD / barcode persis
    const r = await api('/api/items/lookup?code=' + encodeURIComponent(code));
    selectSoItem(r.item);
  } catch (e) {
    // bukan kode: cari berdasarkan nama (sebagian, tanpa peduli huruf besar/kecil)
    try {
      const r = await api('/api/items?search=' + encodeURIComponent(code) + '&filter=all&page=1&perPage=8');
      if (r.items && r.items.length) { renderSoSuggestions(r.items); return; }
    } catch (_) { /* jatuh ke pesan tidak ditemukan */ }
    errEl.textContent = 'Barang dengan kode atau nama "' + code + '" tidak ditemukan.';
    errEl.classList.remove('hidden');
  }
}
$('#so-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookupSo(); } });
$('#so-code').addEventListener('change', lookupSo);
// Pencarian LIVE saat mengetik: saran nama muncul tanpa tekan Enter (di HP,
// Enter sering hanya menutup keyboard, jadi saran tidak pernah terlihat).
// Debounce 250 ms supaya ketik cepat tidak membanjiri server; respons yang
// kedaluwarsa diabaikan supaya saran lama tidak menimpa saran baru.
$('#so-code').addEventListener('input', () => {
  clearTimeout(soLiveTimer);
  soLiveTimer = setTimeout(liveSoSearch, 250);
});
$('#btn-lookup-so').addEventListener('click', lookupSo);
$('#btn-scan-so').addEventListener('click', () => openScanner('so'));
$('#btn-save-so').addEventListener('click', async () => {
  if (!soSession) { toast('Mulai SO dulu (isi judul SO).'); return; }
  if (!soItem) { toast('Pilih barang dulu (ketik Kode FD / barcode).'); return; }
  const btn = $('#btn-save-so');
  btn.disabled = true;
  try {
    const r = await apiJSON('/api/so', { itemId: soItem.id, counted: $('#so-counted').value, date: $('#so-date').value || localDate(), session_id: soSession.id });
    if (r.record.status === 'Sesuai') toast('SO tersimpan — jumlah sesuai dengan stok sistem.');
    else toast('SO tersimpan — selisih ' + (r.record.diff > 0 ? '+' : '') + fmtQty(r.record.diff) + ' dari stok sistem.');
    $('#so-code').value = ''; $('#so-counted').value = '';
    $('#so-item').classList.add('hidden'); $('#so-fields').classList.add('hidden');
    $('#so-suggestions').classList.add('hidden');
    lastSoQuery = '';
    soItem = null;
    loadSoCurrent();
  } catch (e) { toast(e.message); }
  btn.disabled = false;
});
// Tanggal SO dipakai buat sesi/progres/ekspor; History SO tampil semua sesi, tidak ikut tanggal.
$('#so-date').addEventListener('change', () => { loadSoSession(); });
let soTab = 'form';
let soSession = null;
function setSoTab(tab) {
  soTab = tab;
  $('#so-form-section').classList.toggle('hidden', tab !== 'form');
  $('#so-notes-section').classList.toggle('hidden', tab !== 'notes');
  $$('#so-tabs .filter-btn').forEach((b) => b.classList.toggle('active', b.dataset.soTab === tab));
  if (tab === 'form') loadSoSession();
  if (tab === 'notes') loadSo();
}
// Satu sesi SO = satu judul, berisi banyak barang. Boleh lebih dari satu
// sesi terbuka bersamaan: daftar "SO yang sedang berjalan" untuk pindah
// sesi, barang yang dicatat masuk ke sesi yang sedang dipilih.
let soOpenSessions = [];
function renderSoOpenList() {
  const wrap = $('#so-open-wrap');
  wrap.classList.toggle('hidden', !soOpenSessions.length);
  $('#so-open-list').innerHTML = soOpenSessions.map((s) => {
    const active = soSession && s.id === soSession.id;
    return '<button type="button" class="row" data-so-open="' + s.id + '">'
      + '<span class="r-stock">' + fmt(s.item_count) + ' <small>barang</small></span>'
      + '<span class="r-name">' + esc(s.title) + (active ? ' <span class="badge green">● Dipilih</span>' : '') + '</span>'
      + '<div class="r-sub">' + fmtDateID(s.date) + ' • dimulai ' + timeOf(s.created_at) + ' WIB'
      + (active ? ' • barang yang dicatat masuk ke sini' : ' • ketuk untuk pindah ke sesi ini') + '</div></button>';
  }).join('');
  $$('#so-open-list [data-so-open]').forEach((b) => b.addEventListener('click', () => {
    const sess = soOpenSessions.find((s) => s.id === +b.dataset.soOpen);
    if (sess && (!soSession || sess.id !== soSession.id)) selectSoSession(sess);
  }));
}
function selectSoSession(sess) {
  // Sesi yang sama dipilih ulang (mis. loadSoSession selesai SETELAH hasil
  // scan tampil): jangan bersihkan kolom kode/pilihan barang — itu yang
  // membuat hasil scan kadang hilang dan harus scan ulang sampai 3x.
  const sameSession = (!soSession && !sess)
    || (soSession && sess && soSession.id === sess.id);
  soSession = sess || null;
  if (sameSession) {
    $('#so-active').classList.toggle('hidden', !soSession);
    renderSoOpenList();
    if (soSession) {
      $('#so-session-title').textContent = soSession.title;
      $('#so-session-meta').textContent = fmtDateID(soSession.date) + ' • ' + soSession.item_count + ' barang • dimulai ' + timeOf(soSession.created_at) + ' WIB';
      loadSoCurrent();
    }
    return;
  }
  // ganti sesi = bersihkan pilihan barang yang sedang tampil
  soItem = null;
  lastSoQuery = '';
  lastSoLiveQuery = '';
  $('#so-code').value = '';
  $('#so-counted').value = '';
  $('#so-suggestions').classList.add('hidden');
  $('#so-item').classList.add('hidden');
  $('#so-fields').classList.add('hidden');
  $('#so-error').classList.add('hidden');
  $('#so-active').classList.toggle('hidden', !soSession);
  renderSoOpenList();
  if (soSession) {
    $('#so-session-title').textContent = soSession.title;
    $('#so-session-meta').textContent = fmtDateID(soSession.date) + ' • ' + soSession.item_count + ' barang • dimulai ' + timeOf(soSession.created_at) + ' WIB';
    loadSoCurrent();
  }
}
async function loadSoSession(preferId) {
  const date = $('#so-date').value || localDate();
  try {
    const r = await api('/api/so/sessions?date=' + date);
    soOpenSessions = r.sessions.filter((s) => s.status === 'open');
    // pilihan: sesi yang diminta (baru dibuat) > sesi yang sedang dipilih
    // bila masih terbuka > sesi terbuka terbaru
    const pick = soOpenSessions.find((s) => s.id === preferId)
      || (soSession && soOpenSessions.find((s) => s.id === soSession.id))
      || soOpenSessions[0] || null;
    selectSoSession(pick);
  } catch (e) { toast(e.message); }
}
$('#btn-start-so').addEventListener('click', async () => {
  const title = $('#so-title').value.trim();
  if (!title) { toast('Isi judul SO dulu.'); return; }
  const btn = $('#btn-start-so');
  btn.disabled = true;
  try {
    const r = await apiJSON('/api/so/sessions', { title, date: $('#so-date').value || localDate() });
    $('#so-title').value = '';
    await loadSoSession(r.session.id);
    toast('SO "' + r.session.title + '" dimulai.');
  } catch (e) { toast(e.message); }
  btn.disabled = false;
});
$('#btn-finish-so').addEventListener('click', async () => {
  if (!soSession) return;
  if (!confirm('Selesaikan SO "' + soSession.title + '"? SO ini pindah ke History SO. SO lain yang berjalan tetap terbuka.')) return;
  try {
    await apiJSON('/api/so/sessions/' + soSession.id + '/close', {});
    toast('SO "' + soSession.title + '" selesai — sudah masuk History SO.');
    soSession = null;
    await loadSoSession();
    loadSo();
  } catch (e) { toast(e.message); }
});
function soRecordRow(rec) {
  const diffTxt = (rec.diff > 0 ? '+' : '') + fmtQty(rec.diff);
  const badge = rec.status === 'Sesuai'
    ? '<span class="badge green">✅ Sesuai</span>'
    : '<span class="badge red">⚠️ Selisih</span>';
  const adjustBtn = (rec.diff !== 0 && !rec.adjusted && IS_ADMIN)
    ? ' <button class="btn btn-small" data-adjust="' + rec.id + '" data-name="' + esc(rec.item_name) + '" data-counted="' + rec.counted + '">Sesuaikan stok</button>' : '';
  const adjustedTag = rec.adjusted ? ' <span class="muted small">• Sudah disesuaikan</span>' : '';
  // Catatan yang sudah disesuaikan stoknya tidak bisa diubah jumlahnya lagi.
  const editBtn = (!rec.adjusted && IS_ADMIN)
    ? ' <button class="btn btn-small" data-edit-so="' + rec.id + '" data-name="' + esc(rec.item_name) + '" data-counted="' + rec.counted + '" data-system="' + rec.system_stock + '">✏️ Ubah</button>' : '';
  const delBtn = IS_ADMIN
    ? ' <button class="btn btn-small" data-del-so="' + rec.id + '" data-name="' + esc(rec.item_name) + '">🗑️ Hapus</button>' : '';
  return '<div class="row"><span class="r-stock">' + fmtQty(rec.counted) + '</span>'
    + '<span class="r-name">' + esc(rec.item_name) + ' ' + badge + '</span>'
    + '<div class="r-sub">' + esc(rec.fd_code || '') + ' • Sistem ' + fmtQty(rec.system_stock) + ' • SO ' + fmtQty(rec.counted) + ' • Selisih ' + diffTxt + adjustedTag + '<br>'
    + fmtDateID(rec.date) + ' • ' + esc(rec.username || '-') + ' • ' + timeOf(rec.created_at) + ' WIB' + adjustBtn + editBtn + delBtn + '</div></div>';
}
function bindSoAdjust(box, reloadFn) {
  box.querySelectorAll('[data-adjust]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const name = b.dataset.name, counted = b.dataset.counted;
    if (!confirm('Sesuaikan stok "' + name + '" menjadi ' + counted + ' sesuai hasil SO?')) return;
    try {
      const res = await apiJSON('/api/so/' + b.dataset.adjust + '/adjust', {});
      toast('Stok "' + name + '" disesuaikan menjadi ' + fmtQty(res.balance) + '.');
      reloadFn();
    } catch (err) { toast(err.message); }
  }));
  box.querySelectorAll('[data-edit-so]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const name = b.dataset.name, counted = b.dataset.counted, system = b.dataset.system;
    const val = prompt('Jumlah SO baru untuk "' + name + '" (stok sistem ' + system + ')?', counted);
    if (val === null) return;
    try {
      await apiJSON('/api/so/' + b.dataset.editSo + '/edit', { counted: val });
      toast('Jumlah SO "' + name + '" diubah menjadi ' + val + '.');
      reloadFn();
    } catch (err) { toast(err.message); }
  }));
  box.querySelectorAll('[data-del-so]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const name = b.dataset.name;
    if (!confirm('Hapus catatan SO "' + name + '"? Stok tidak berubah.')) return;
    try {
      await apiJSON('/api/so/' + b.dataset.delSo + '/delete', {});
      toast('Catatan SO "' + name + '" dihapus.');
      reloadFn();
    } catch (err) { toast(err.message); }
  }));
}
// Progres + daftar barang yang belum di-SO tanggal ini (semua sesi).
let soPendingPage = 1;
let soPendingItems = [];
let soPendingTimer = null;
async function loadSoPending(reset) {
  if (reset) { soPendingPage = 1; soPendingItems = []; }
  const date = $('#so-date').value || localDate();
  const q = $('#so-pending-search').value.trim();
  const rack = $('#so-pending-rack').value;
  try {
    const r = await api('/api/so/pending?date=' + encodeURIComponent(date)
      + '&search=' + encodeURIComponent(q) + '&rack=' + encodeURIComponent(rack)
      + '&page=' + soPendingPage + '&perPage=50');
    const pct = r.totalItems ? Math.round((r.doneCount / r.totalItems) * 100) : 0;
    $('#so-pending-meta').textContent = 'Sudah di-SO ' + fmt(r.doneCount) + ' dari ' + fmt(r.totalItems)
      + ' barang (' + pct + '%) • belum ' + fmt(r.pendingCount) + ' barang — dihitung semua sesi tanggal ini.';
    const sel = $('#so-pending-rack');
    const cur = sel.value;
    sel.innerHTML = '<option value="">Semua rak</option>' + r.racks.map((x) =>
      '<option value="' + esc(x.rack) + '">Rak ' + esc(x.rack) + ' (' + fmt(x.c) + ' belum)</option>').join('');
    sel.value = cur;
    soPendingItems = soPendingItems.concat(r.items);
    const box = $('#so-pending-list');
    if (!soPendingItems.length) {
      box.innerHTML = '<p class="muted">🎉 Semua barang sudah di-SO tanggal ini.</p>';
    } else {
      box.innerHTML = soPendingItems.map((it) => '<button type="button" class="row" data-so-pending="' + it.id + '">'
        + '<span class="r-stock">' + fmtQty(it.stock) + ' <small>' + esc(it.unit) + '</small></span>'
        + '<span class="r-name">' + esc(it.name) + '</span>'
        + '<div class="r-sub">' + esc(it.fd_code || it.barcode || '') + ' • Rak ' + esc(it.rack || '-') + ' • Shaf ' + esc(it.shelf || '-') + ' • Box ' + esc(it.jolly_box || '-') + '</div></button>').join('');
      box.querySelectorAll('[data-so-pending]').forEach((b) => b.addEventListener('click', () => {
        const it = soPendingItems.find((x) => x.id === +b.dataset.soPending);
        if (!it) return;
        $('#so-code').value = it.fd_code || it.name;
        selectSoItem(it);
        window.scrollTo(0, 0);
      }));
    }
    $('#btn-so-pending-more').classList.toggle('hidden', soPendingItems.length >= r.filtered);
  } catch (e) {
    $('#so-pending-meta').textContent = e.message;
  }
}
$('#btn-so-pending').addEventListener('click', () => {
  const wrap = $('#so-pending-wrap');
  const open = wrap.classList.toggle('hidden') === false;
  $('#btn-so-pending').textContent = open ? '📋 Sembunyikan yang belum di-SO' : '📋 Lihat yang belum di-SO';
  if (open) loadSoPending(true);
});
$('#so-pending-search').addEventListener('input', () => {
  clearTimeout(soPendingTimer);
  soPendingTimer = setTimeout(() => loadSoPending(true), 300);
});
$('#so-pending-rack').addEventListener('change', () => loadSoPending(true));
$('#btn-so-pending-more').addEventListener('click', () => { soPendingPage++; loadSoPending(false); });
async function loadSoCurrent() {
  if (!soSession) return;
  loadSoPending(true);
  const box = $('#so-current-list');
  box.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/so?session_id=' + soSession.id);
    if (!r.records.length) { box.innerHTML = '<p class="muted">Belum ada barang di SO ini.</p>'; return; }
    box.innerHTML = r.records.map(soRecordRow).join('');
    bindSoAdjust(box, loadSoCurrent);
    // Perbarui hitungan barang di judul sesi + daftar sesi berjalan.
    soSession.item_count = r.records.length;
    const inList = soOpenSessions.find((s) => s.id === soSession.id);
    if (inList) inList.item_count = r.records.length;
    renderSoOpenList();
    $('#so-session-meta').textContent = fmtDateID(soSession.date) + ' • ' + r.records.length + ' barang • dimulai ' + timeOf(soSession.created_at) + ' WIB';
  } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#so-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-so-tab]');
  if (b) setSoTab(b.dataset.soTab);
});
$('#btn-export-so').addEventListener('click', () => {
  const date = $('#so-date').value || localDate();
  const a = document.createElement('a');
  a.href = '/api/so/export?date=' + encodeURIComponent(date);
  document.body.appendChild(a);
  a.click();
  a.remove();
});
async function loadSo() {
  // History SO: semua sesi selesai dari semua tanggal, terbaru di atas.
  $('#so-date-label').textContent = 'semua sesi';
  const box = $('#so-list');
  box.innerHTML = '<p class="muted">Memuat…</p>';
  try {
    const r = await api('/api/so/sessions?all=1');
    const closed = r.sessions.filter((s) => s.status === 'closed');
    if (!closed.length) { box.innerHTML = '<p class="muted">Belum ada history SO.</p>'; return; }
    box.innerHTML = closed.map((s) => '<div class="row" data-so-session="' + s.id + '">'
      + '<span class="r-stock">' + fmt(s.item_count) + ' <small>barang</small></span>'
      + '<span class="r-name">' + esc(s.title) + '</span>'
      + '<div class="r-sub">' + fmtDateID(s.date) + ' • dimulai ' + timeOf(s.created_at) + ' WIB'
      + (s.closed_at ? ' • selesai ' + timeOf(s.closed_at) + ' WIB' : '') + ' • ketuk untuk lihat barang'
      + ' <button class="btn btn-small" data-edit-session="' + s.id + '" data-title="' + esc(s.title) + '">✏️ Ubah judul</button>'
      + ' <button class="btn btn-small" data-del-session="' + s.id + '" data-title="' + esc(s.title) + '" data-count="' + s.item_count + '">🗑️ Hapus sesi</button></div>'
      + '<div class="so-session-items hidden" id="so-items-' + s.id + '"></div></div>').join('');
    box.querySelectorAll('[data-edit-session]').forEach((b) => b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const val = prompt('Judul SO baru?', b.dataset.title);
      if (val === null) return;
      try {
        await apiJSON('/api/so/sessions/' + b.dataset.editSession + '/rename', { title: val });
        toast('Judul SO diubah.');
        loadSo();
      } catch (err) { toast(err.message); }
    }));
    box.querySelectorAll('[data-del-session]').forEach((b) => b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm('Hapus sesi SO "' + b.dataset.title + '" beserta ' + b.dataset.count + ' barang di dalamnya? Stok yang sudah disesuaikan tetap.')) return;
      try {
        await apiJSON('/api/so/sessions/' + b.dataset.delSession + '/delete', {});
        toast('Sesi SO "' + b.dataset.title + '" dihapus.');
        loadSo();
      } catch (err) { toast(err.message); }
    }));
    box.querySelectorAll('[data-so-session]').forEach((row) => row.addEventListener('click', async () => {
      const id = row.dataset.soSession;
      const itemsBox = $('#so-items-' + id);
      if (!itemsBox.classList.contains('hidden')) { itemsBox.classList.add('hidden'); return; }
      itemsBox.innerHTML = '<p class="muted">Memuat…</p>';
      itemsBox.classList.remove('hidden');
      try {
        const d = await api('/api/so/session/' + id);
        const exportBtn = '<p><button class="btn" data-export-session="' + id + '">⬇️ Ekspor Excel (sesi ini saja)</button></p>';
        itemsBox.innerHTML = exportBtn + (d.records.length ? d.records.map(soRecordRow).join('') : '<p class="muted">Tidak ada barang di SO ini.</p>');
        itemsBox.querySelector('[data-export-session]').addEventListener('click', (e) => {
          e.stopPropagation();
          const a = document.createElement('a');
          a.href = '/api/so/session/' + id + '/export';
          document.body.appendChild(a);
          a.click();
          a.remove();
        });
        bindSoAdjust(itemsBox, loadSo);
      } catch (e) { itemsBox.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
    }));
  } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}

// ---------- riwayat ----------
$('#btn-hist-clear').addEventListener('click', () => { $('#hist-date').value = ''; loadHistory(); });
$('#btn-export-history').addEventListener('click', () => {
  downloadHistoryExport($('#hist-date').value || '');
});
$('#btn-export-history-sap').addEventListener('click', () => {
  downloadSapExport($('#hist-date').value || localDate());
});
$('#hist-date').addEventListener('change', loadHistory);
let histKind = 'all';
$$('.filter-btn').forEach((b) => b.addEventListener('click', () => {
  histKind = b.dataset.kind;
  $$('.filter-btn').forEach((x) => x.classList.toggle('active', x === b));
  loadHistory();
}));
function ensureHistList() {
  let list = $('#hist-list');
  if (!list) {
    $('#hist-content').innerHTML = '<div class="list" id="hist-list"></div>';
    list = $('#hist-list');
  }
  return list;
}
const histInfinite = createInfiniteList({
  list: ensureHistList,
  sentinel: $('#hist-sentinel'),
  status: $('#hist-status'),
  moreBtn: $('#hist-more'),
  perPage: 60,
  emptyText: 'Belum ada pergerakan.',
  endText: 'Semua riwayat sudah ditampilkan.',
  fetchPage: async (page) => {
    const r = await api('/api/history?page=' + page + '&perPage=60' + (histKind !== 'all' ? '&kind=' + histKind : ''));
    return { rows: r.rows, pages: r.pages };
  },
  render: (rows, start = 0) => {
    appendRows(ensureHistList(), rows.map((m, i) => `
      <button class="row" data-item="${m.item_id}">
        <span class="r-num">${start + i + 1}</span>
        <span class="r-stock">${m.kind === 'in' ? '+' : '−'}${fmtQty(m.qty)}</span>
        <span class="r-name">${esc(m.item_name)}</span>
        <div class="r-sub">${esc(m.note || (m.kind === 'in' ? 'Stok masuk' : 'Pengambilan'))} • ${esc(m.machine || '')} ${esc(m.taken_by || '')} • ${fmtDateID(m.date)}${moveTime(m)} • Sisa ${fmtQty(m.balance)}</div>
      </button>`).join(''),
      (b) => b.addEventListener('click', () => openDetail(+b.dataset.item, 'history')));
  },
});
async function loadHistory() {
  const date = $('#hist-date').value;
  const box = $('#hist-content');
  if (date) {
    // mode harian: ringkasan per barang pada tanggal itu (tidak di-scroll
    // tak berujung — datanya sudah dibatasi satu tanggal).
    histInfinite.setVisible(false);
    box.innerHTML = '<p class="muted">Memuat…</p>';
    try {
      const r = await api('/api/history?date=' + date + (histKind !== 'all' ? '&kind=' + histKind : ''));
      if (!r.rows.length) { box.innerHTML = '<p class="muted">Tidak ada pergerakan pada ' + fmtDateID(date) + '.</p>'; return; }
      let html = '<p>Total masuk: <b>' + fmtQty(r.totalMasuk) + '</b> • Total keluar: <b>' + fmtQty(r.totalKeluar) + '</b></p>';
      html += '<div class="list">' + r.rows.map((x, i) => `
        <button class="row" data-item="${x.item_id}">
          <span class="r-num">${i + 1}</span>
          <span class="r-stock">${fmtQty(x.stok_akhir)}</span>
          <span class="r-name">${esc(x.item_name)}</span>
          <div class="r-sub">Masuk ${fmtQty(x.masuk)} • Keluar ${fmtQty(x.keluar)} • Stok akhir hari ${fmtQty(x.stok_akhir)}</div>
        </button>`).join('') + '</div>';
      box.innerHTML = html;
      box.querySelectorAll('[data-item]').forEach((b) => b.addEventListener('click', () => openDetail(+b.dataset.item, 'history')));
    } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
    return;
  }
  // mode terbaru: semua pergerakan, dimuat bertahap saat scroll ke bawah
  histInfinite.setVisible(true);
  histInfinite.reset();
}

// ---------- impor Excel ----------
$('#btn-open-import').addEventListener('click', () => {
  if (!IS_ADMIN) { toast('Hanya Admin yang boleh mengimpor Excel.'); return; }
  $('#import-panel').classList.toggle('hidden');
});
$('#btn-import-cancel').addEventListener('click', () => $('#import-panel').classList.add('hidden'));
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $('#import-sheets').classList.add('hidden');
  $('#import-preview').classList.add('hidden');
  $('#import-progress').classList.add('hidden');
  $('#import-report').classList.add('hidden');
  try {
    const buf = await file.arrayBuffer();
    const r = await fetch('/api/import/upload?filename=' + encodeURIComponent(file.name), {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream' }, body: buf,
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    importJobId = j.jobId;
    const sel = $('#import-sheet');
    sel.innerHTML = j.sheets.map((s) => `<option value="${esc(s.name)}">${esc(s.name)} (${s.rows} baris)</option>`).join('');
    importSheet = j.sheets[0].name;
    $('#import-sheets').classList.remove('hidden');
  } catch (err) { toast(err.message); }
});
$('#import-sheet').addEventListener('change', (e) => { importSheet = e.target.value; });
$('#btn-import-preview').addEventListener('click', async () => {
  try {
    const r = await apiJSON('/api/import/preview', { jobId: importJobId, sheet: importSheet });
    const p = $('#import-preview');
    p.innerHTML = '<h4>Preview — ' + esc(importSheet) + '</h4>'
      + '<p>Total baris: <b>' + fmtQty(r.total) + '</b> • Valid: <b>' + fmt(r.valid) + '</b> • Tidak valid: <b>' + fmt(r.invalid) + '</b> • Kosong: <b>' + fmt(r.empty) + '</b> • Duplikat Kode FD sudah ada: <b>' + fmt(r.duplicates) + '</b></p>'
      + (r.invalidSample.length ? '<p class="error">Contoh baris tidak valid: ' + r.invalidSample.map((x) => esc(x.error || 'tanpa nama')).join(', ') + '</p>' : '')
      + '<p>Duplikat Kode FD: <label><input type="radio" name="dup-mode" value="skip" checked> Lewati (dengan laporan)</label> '
      + '<label><input type="radio" name="dup-mode" value="update"> Update stok (mode opname, tercatat di history)</label></p>'
      + '<button class="btn btn-primary" id="btn-import-run">▶ Mulai impor ' + fmt(r.valid) + ' baris</button>';
    p.classList.remove('hidden');
    $('#btn-import-run').addEventListener('click', runImport);
  } catch (err) { toast(err.message); }
});
async function runImport() {
  const mode = (document.querySelector('input[name="dup-mode"]:checked') || {}).value || 'skip';
  $('#import-progress').classList.remove('hidden');
  $('#import-report').classList.add('hidden');
  let offset = 0, total = 0, ins = 0, upd = 0, skip = 0;
  try {
    for (;;) {
      const r = await apiJSON('/api/import/batch', { jobId: importJobId, mode, offset });
      total = r.total; ins += r.inserted; upd += r.updated; skip += r.skipped;
      offset = r.processed;
      const pct = total ? Math.round((offset / total) * 100) : 100;
      $('#import-bar').style.width = pct + '%';
      $('#import-status').textContent = 'Memproses ' + fmt(offset) + ' / ' + fmt(total) + ' baris…';
      if (r.done) break;
    }
    $('#import-status').textContent = 'Selesai.';
    const rep = $('#import-report');
    rep.innerHTML = '<p><b>Impor selesai.</b> Baru ditambahkan: <b>' + fmt(ins) + '</b> • Stok di-update: <b>' + fmt(upd) + '</b> • Dilewati: <b>' + fmt(skip) + '</b> (duplikat/tidak valid).</p>';
    rep.classList.remove('hidden');
    toast('Impor selesai: ' + fmt(ins) + ' baru, ' + fmt(upd) + ' update.');
    loadInventory();
  } catch (err) { toast(err.message); }
}

// ---------- akun ----------
async function loadAccount() {
  $('#acc-name').textContent = ME.username;
  $('#acc-role').textContent = IS_ADMIN ? 'Admin' : 'User';
  $('#acc-desc').textContent = IS_ADMIN
    ? 'Akses penuh — tambah, ubah & hapus sparepart, atur stok, impor Excel, kelola peminjaman tools, dan kelola akun User.'
    : 'Hanya melihat stok, mencari, mencatat pengambilan, dan meminjam tools. Tidak bisa tambah, ubah, hapus, atau impor.';
  // Ganti password sendiri hanya untuk Admin; User minta Admin mereset.
  $('#btn-change-pw').style.display = IS_ADMIN ? '' : 'none';
  $('#acc-pw-hint').classList.toggle('hidden', IS_ADMIN);
  if (!IS_ADMIN) $('#pw-box').classList.add('hidden');
  $('#admin-users-card').classList.toggle('hidden', !IS_ADMIN);
  $('#admin-backup-card').classList.toggle('hidden', !IS_ADMIN);
  if (IS_ADMIN) { loadUsers(); }
  if (!deferredPrompt) $('#install-guide').classList.remove('hidden');
}
$('#btn-recompress').addEventListener('click', async () => {
  if (!confirm('Kompres ulang semua foto lama yang masih besar?\n\nFoto diperkecil ke maks 800px — kualitas turun sedikit dan tidak bisa dibatalkan. Sebaiknya unduh Backup Lengkap dulu.')) return;
  const btn = $('#btn-recompress'), out = $('#recompress-result');
  btn.disabled = true; btn.textContent = 'Mengompres…';
  try {
    const r = await apiJSON('/api/admin/recompress-photos', {});
    const mb = (n) => (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
    out.textContent = r.shrunk > 0
      ? 'Selesai: ' + r.shrunk + ' foto diperkecil, hemat ' + mb(r.savedBytes) + ' (dari ' + mb(r.beforeBytes) + ' jadi ' + mb(r.afterBytes) + ').'
      : 'Tidak ada foto besar yang perlu dikompres — semua foto sudah kecil.';
    out.classList.remove('hidden');
    toast('Kompres foto selesai.');
  } catch (e) { toast(e.message); }
  btn.disabled = false; btn.textContent = '🗜 Kompres Ulang Foto Lama';
});
async function loadUsers() {
  try {
    const r = await api('/api/accounts');
    $('#user-list').innerHTML = r.accounts.map((a) => `
      <div class="row"><b>${esc(a.username)}</b> — ${a.role === 'admin' ? 'Admin' : 'User'}
        <span style="float:right">${a.role === 'admin' ? '' : `<button class="btn btn-small" data-reset="${a.id}">Ganti password</button> <button class="btn btn-small btn-danger" data-del="${a.id}">Hapus</button>`}</span>
      </div>`).join('');
    $$('#user-list [data-reset]').forEach((b) => b.addEventListener('click', async () => {
      const pw = prompt('Password baru untuk akun ini (minimal 4 karakter):');
      if (!pw) return;
      try { await apiJSON('/api/accounts/' + b.dataset.reset + '/password', { password: pw }); toast('Password diganti.'); }
      catch (e) { toast(e.message); }
    }));
    $$('#user-list [data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Hapus akun ini?')) return;
      try { await apiJSON('/api/accounts/' + b.dataset.del, undefined, 'DELETE'); toast('Akun dihapus.'); loadUsers(); }
      catch (e) { toast(e.message); }
    }));
  } catch (e) { $('#user-list').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('#btn-create-user').addEventListener('click', async () => {
  const username = $('#new-user-name').value.trim();
  const password = $('#new-user-pw').value;
  try {
    await apiJSON('/api/accounts', { username, password, role: 'user' });
    toast('Akun User "' + username + '" dibuat.');
    $('#new-user-name').value = ''; $('#new-user-pw').value = '';
    loadUsers();
  } catch (e) { toast(e.message); }
});
$('#btn-install').addEventListener('click', async () => {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === 'accepted') toast('Aplikasi dipasang.');
    deferredPrompt = null;
  } else {
    $('#install-guide').classList.remove('hidden');
    toast('Ikuti panduan di bawah ini.');
  }
});

// ---------- scanner barcode ----------
// Mesin pemindai: utamakan BarcodeDetector (Chrome Android), fallback ke
// ZXing (@zxing/browser, JavaScript murni) bila BarcodeDetector tidak ada.
// Bila kamera tidak bisa dibuka, tampilkan panel error yang jelas — jangan
// hanya toast yang hilang dalam beberapa detik.
let scanStream = null, scanTarget = 'take', scanZxingControls = null;
function scannerError(title, msg) {
  $('#scanner-error-title').textContent = title;
  $('#scanner-error-msg').textContent = msg;
  $('#scanner-view').classList.add('hidden');
  $('#scanner-status').classList.add('hidden');
  $('#scanner-error').classList.remove('hidden');
  $('#scanner').classList.remove('hidden');
}
function scannerErrorForCamera(e) {
  const name = (e && e.name) || '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Izin kamera ditolak atau diblokir. Ketuk ikon gembok di address bar, ubah Kamera menjadi "Izinkan", lalu coba scan lagi.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'Tidak ada kamera yang ditemukan di perangkat ini. Coba di HP lain, atau ketik kodenya manual.';
  if (name === 'NotReadableError')
    return 'Kamera sedang dipakai aplikasi lain. Tutup aplikasi lain yang memakai kamera, lalu coba lagi.';
  return 'Kamera tidak bisa dibuka (' + (e && e.message ? e.message : 'kesalahan tidak diketahui') + '). Pastikan memakai Chrome terbaru dan halaman dibuka lewat HTTPS atau localhost.';
}
async function openScanner(target) {
  scanTarget = target;
  $('#scanner-error').classList.add('hidden');
  $('#scanner-view').classList.remove('hidden');
  $('#scanner-status').classList.remove('hidden');
  $('#scanner-status').textContent = 'Membuka kamera…';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    scannerError('Kamera tidak tersedia', 'Browser ini tidak bisa mengakses kamera. Pakai Chrome terbaru di Android, atau ketik kodenya manual.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (e) {
    scannerError('Kamera tidak bisa dibuka', scannerErrorForCamera(e));
    return;
  }
  // HP yang kameranya kebuka di lensa ultrawide 0,6x (laporan user 16 Des
  // 2026, HP teman): QR jadi kecil/jauh dan susah terbaca. Tarik zoom
  // otomatis +-2x + fokus kontinu bila HP mendukung.
  try {
    const track = stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    const adv = {};
    if (caps.zoom && caps.zoom.max > 1) adv.zoom = Math.min(2, caps.zoom.max);
    if (caps.focusMode && caps.focusMode.includes('continuous')) adv.focusMode = 'continuous';
    if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
  } catch (_) { /* zoom/fokus opsional — scan tetap jalan tanpa ini */ }
  scanStream = stream;
  const useBarcodeDetector = ('BarcodeDetector' in window);
  const useZxing = !useBarcodeDetector && window.ZXingBrowser && window.ZXingBrowser.BrowserMultiFormatReader;
  if (!useBarcodeDetector && !useZxing) {
    closeScanner();
    scannerError('Scanner tidak didukung', 'Browser ini tidak mendukung pemindai barcode bawaan maupun cadangan. Pakai Chrome terbaru di Android, atau ketik kodenya manual.');
    return;
  }
  $('#scanner').classList.remove('hidden');
  $('#scanner-status').textContent = 'Memindai… arahkan kamera ke barcode / QR code';
  const video = $('#scanner-video');
  if (useBarcodeDetector) {
    try {
      video.srcObject = scanStream;
      await video.play();
    } catch (e) { closeScanner(); scannerError('Kamera tidak bisa dibuka', scannerErrorForCamera(e)); return; }
    const detector = new BarcodeDetector({ formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'qr_code', 'upc_a', 'upc_e'] });
    const loop = async () => {
      if (!scanStream) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length) { const code = codes[0].rawValue; closeScanner(); applyScan(code); return; }
      } catch (_) {}
      requestAnimationFrame(loop);
    };
    loop();
  } else {
    // Fallback ZXing: decode dari stream kamera yang sama
    try {
      const reader = new ZXingBrowser.BrowserMultiFormatReader();
      scanZxingControls = await reader.decodeFromStream(scanStream, video, (result) => {
        if (result) { const code = result.getText(); closeScanner(); applyScan(code); }
      });
    } catch (e) {
      closeScanner();
      scannerError('Scanner gagal dimulai', 'Pemindai cadangan gagal dimulai (' + (e && e.message ? e.message : 'kesalahan tidak diketahui') + '). Coba tutup lalu scan lagi, atau ketik kodenya manual.');
    }
  }
}
function closeScanner() {
  if (scanZxingControls) { try { const c = scanZxingControls; scanZxingControls = null; c.stop(); } catch (_) {} }
  if (scanStream) { scanStream.getTracks().forEach((t) => t.stop()); scanStream = null; }
  $('#scanner').classList.add('hidden');
}
async function applyScan(code) {
  if (scanTarget === 'take') { $('#take-code').value = code; showView('take'); lookupTake(); }
  else if (scanTarget === 'supplier') { $('#supplier-code').value = code; showView('supplier'); lookupSupplier(); }
  else if (scanTarget === 'so') { $('#so-code').value = code; showView('so'); lookupSo(); }
  else if (scanTarget === 'add') { $('#add-barcode').value = code; }
  else if (scanTarget === 'inv') {
    try {
      const r = await api('/api/items/lookup?code=' + encodeURIComponent(code));
      openDetail(r.item.id, 'inventory');
    } catch (e) {
      invSearch = code; $('#inv-search').value = code; showView('inventory'); loadInventory();
      toast('Barang dengan kode ' + code + ' tidak ditemukan.');
    }
  }
  toast('Kode terbaca: ' + code);
}
$('#btn-scan-take').addEventListener('click', () => openScanner('take'));
$('#btn-scan-supplier').addEventListener('click', () => openScanner('supplier'));
$('#btn-scan-add').addEventListener('click', () => openScanner('add'));
$('#btn-scan-inv').addEventListener('click', () => openScanner('inv'));
$('#btn-scan-close').addEventListener('click', closeScanner);
$('#btn-scan-manual').addEventListener('click', () => {
  closeScanner();
  if (scanTarget === 'take') { showView('take'); $('#take-code').focus(); }
  else if (scanTarget === 'supplier') { showView('supplier'); $('#supplier-code').focus(); }
  else if (scanTarget === 'so') { showView('so'); $('#so-code').focus(); }
  else if (scanTarget === 'add') { $('#add-barcode').focus(); }
  else { showView('inventory'); $('#inv-search').focus(); }
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
boot();
