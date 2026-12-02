# Tes UI v32 multi-foto (Playwright, viewport HP 390x844)
import subprocess, time, os, signal, sys, json, urllib.request
from playwright.sync_api import sync_playwright

PORT = 3198
DB = "/tmp/ui-v32.db"
BASE = f"http://127.0.0.1:{PORT}"
ROOT = os.path.expanduser("~/workspace/gudang-sparepart-standalone")
fails = []
def check(name, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + name + ((" — " + extra) if extra else ""))
    if not cond: fails.append(name)

# buat 3 foto JPEG kecil via node/Jimp
subprocess.run(["node", "-e", """
const Jimp = require('jimp');
(async () => {
  const colors = [0xff0000ff, 0x00ff00ff, 0x0000ffff];
  for (let i = 0; i < 3; i++) {
    const img = new Jimp(200, 150, colors[i]);
    await img.writeAsync('/tmp/ui-photo-' + i + '.jpg');
  }
})();
"""], cwd=ROOT, check=True)

for suf in ["", "-wal", "-shm"]:
    try: os.unlink(DB + suf)
    except FileNotFoundError: pass

srv = subprocess.Popen(["node", "server.js"], cwd=ROOT,
                       env=dict(os.environ, PORT=str(PORT), DB_PATH=DB),
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
try:
    for _ in range(60):
        try:
            urllib.request.urlopen(BASE + "/api/status", timeout=2); break
        except Exception: time.sleep(0.25)

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 390, "height": 844})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(BASE)
        page.wait_for_selector("#setup-password", timeout=10000)
        page.fill("#setup-password", "test1234")
        page.fill("#setup-confirm", "test1234")
        page.click("#btn-setup")
        page.wait_for_selector("#login-username", timeout=10000)
        page.fill("#login-username", "zico")
        page.fill("#login-password", "test1234")
        page.click("#btn-login")
        page.wait_for_selector("#view-dashboard:not(.hidden)", timeout=10000)

        # tambah barang dengan 3 foto sekaligus dari galeri
        page.click("[data-view='inventory']")
        page.wait_for_selector("#view-inventory:not(.hidden)")
        page.click("#btn-add-from-inv")
        page.wait_for_selector("#view-add:not(.hidden)")
        page.fill("#add-name", "GEARBOX TEST")
        page.fill("#add-fd", "FD900")
        page.fill("#add-stock", "5")
        page.fill("#add-rack", "C1")
        page.fill("#add-category", "MESIN")
        page.set_input_files("#add-photo-gallery", ["/tmp/ui-photo-0.jpg", "/tmp/ui-photo-1.jpg", "/tmp/ui-photo-2.jpg"])
        page.wait_for_function("document.querySelectorAll('.photo-cell').length === 3", timeout=10000)
        check("grid form: 3 foto tampil", True)
        label = page.text_content("#photo-count-label")
        check("label hitungan (3/8)", label.strip() == "(3/8)", label)
        badge = page.text_content(".photo-main-badge")
        check("badge Utama di foto pertama", badge.strip() == "Utama")
        page.click("#btn-save-item")
        page.wait_for_selector("#view-inventory:not(.hidden)", timeout=10000)
        page.wait_for_function("document.body.textContent.includes('GEARBOX TEST')", timeout=10000)
        check("barang tersimpan & tampil di inventaris", True)
        thumb = page.query_selector("img.thumb")
        check("thumbnail inventaris tampil", thumb is not None)

        # buka detail: galeri 3 thumbnail, klik thumbnail ke-2 ganti foto besar
        page.click(".row[data-item]")
        page.wait_for_selector("#detail-photo-main", timeout=10000)
        thumbs = page.query_selector_all("[data-photo-idx]")
        check("detail: 3 thumbnail galeri", len(thumbs) == 3, f"jumlah={len(thumbs)}")
        src1 = page.get_attribute("#detail-photo-main", "src")
        thumbs[1].click()
        page.wait_for_function(f"document.querySelector('#detail-photo-main').getAttribute('src') !== {json.dumps(src1)}", timeout=5000)
        src2 = page.get_attribute("#detail-photo-main", "src")
        check("klik thumbnail mengganti foto besar", src2 != src1, f"{src1} -> {src2}")
        active = page.query_selector_all(".photo-thumb.active")
        check("thumbnail aktif berpindah", len(active) == 1 and active[0].get_attribute("data-photo-idx") == "1")

        # ubah: hapus 1 foto (yang pertama), simpan -> sisa 2, utama berubah
        page.click("#btn-edit-item")
        page.wait_for_selector("#view-add:not(.hidden)")
        page.wait_for_function("document.querySelectorAll('.photo-cell').length === 3", timeout=10000)
        page.click("[data-photo-remove='0']")
        page.wait_for_function("document.querySelectorAll('.photo-cell').length === 2", timeout=5000)
        check("form ubah: hapus 1 foto -> sisa 2", True)
        page.click("#btn-save-item")
        page.wait_for_selector("#view-inventory:not(.hidden)", timeout=10000)
        page.click(".row[data-item]")
        page.wait_for_selector("#detail-photo-main", timeout=10000)
        thumbs2 = page.query_selector_all("[data-photo-idx]")
        check("detail setelah hapus: 2 thumbnail", len(thumbs2) == 2, f"jumlah={len(thumbs2)}")
        main_src = page.get_attribute("#detail-photo-main", "src")
        check("foto utama sekarang foto kedua lama", main_src == src2, f"{main_src} vs {src2}")

        # tambah 1 foto lagi lewat kamera input (file tunggal) di form ubah
        page.click("#btn-edit-item")
        page.wait_for_function("document.querySelectorAll('.photo-cell').length === 2", timeout=10000)
        page.set_input_files("#add-photo-camera", "/tmp/ui-photo-0.jpg")
        page.wait_for_function("document.querySelectorAll('.photo-cell').length === 3", timeout=10000)
        check("tambah foto via kamera: jadi 3", True)
        page.click("#btn-save-item")
        page.wait_for_selector("#view-inventory:not(.hidden)", timeout=10000)

        # buat akun user, login sebagai user: galeri terlihat, tombol ubah tidak ada
        page.click("[data-view='account']")
        page.wait_for_selector("#new-user-name", timeout=5000)
        page.fill("#new-user-name", "karyawan1")
        page.fill("#new-user-pw", "user1234")
        page.click("#btn-create-user")
        page.wait_for_timeout(800)
        page.click("#btn-logout")
        page.wait_for_selector("#login-username", timeout=10000)
        page.fill("#login-username", "karyawan1")
        page.fill("#login-password", "user1234")
        page.click("#btn-login")
        page.wait_for_selector("#view-dashboard:not(.hidden)", timeout=10000)
        page.click("[data-view='inventory']")
        page.wait_for_function("document.body.textContent.includes('GEARBOX TEST')", timeout=10000)
        page.click(".row[data-item]")
        page.wait_for_selector("#detail-photo-main", timeout=10000)
        uthumbs = page.query_selector_all("[data-photo-idx]")
        check("user: galeri 3 foto terlihat", len(uthumbs) == 3, f"jumlah={len(uthumbs)}")
        check("user: tidak ada tombol Ubah data", page.query_selector("#btn-edit-item") is None)

        check("tidak ada pageerror", not errors, "; ".join(errors[:3]))
        browser.close()
finally:
    srv.send_signal(signal.SIGTERM)
    try: srv.wait(timeout=5)
    except Exception: srv.kill()

print("\n" + ("SEMUA LULUS" if not fails else f"{len(fails)} GAGAL: {fails}"))
sys.exit(0 if not fails else 1)
