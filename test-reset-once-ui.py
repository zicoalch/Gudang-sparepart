# UI test halaman tersembunyi /reset-sekali.html (Playwright, sync API).
# Dipanggil dari test-reset-once.js: argv = BASE, admin_cookie (gs_session=...).
# Data sudah di-seed oleh pemanggil; skrip ini yang menekan tombol hapus.
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1]
COOKIE = sys.argv[2]  # "gs_session=<token>"
fails = []


def check(name, cond, extra=""):
    print(("  PASS  " if cond else "  FAIL  ") + name + ("" if cond else " — " + extra))
    if not cond:
        fails.append(name)


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844})
    page = ctx.new_page()

    # 1. Tanpa login -> kartu "Belum bisa dibuka"
    page.goto(BASE + "/reset-sekali.html")
    page.wait_for_selector("#card-noaccess:not(.hidden)", timeout=10000)
    check("tanpa login: kartu 'Belum bisa dibuka' tampil",
          "browser yang sama" in page.inner_text("#card-noaccess"))
    check("tanpa login: kartu admin tersembunyi",
          page.is_hidden("#card-main"))

    # 2. Login sebagai Admin lewat cookie, reload
    token = COOKIE.split("=", 1)[1]
    ctx.add_cookies([{"name": "gs_session", "value": token, "domain": "localhost",
                      "path": "/", "httpOnly": True}])
    page.goto(BASE + "/reset-sekali.html")
    page.wait_for_selector("#card-main:not(.hidden)", timeout=10000)
    check("admin: kartu hapus tampil", page.is_visible("#card-main"))
    check("admin: jumlah data tampil (2 barang)",
          "2 barang" in page.inner_text("#stats"), page.inner_text("#stats")[:200])
    check("admin: tombol hapus awalnya disabled",
          page.is_disabled("#btn-do"))

    # 3. Ketik salah -> tetap disabled
    page.fill("#confirm-input", "HAPUS")
    check("ketik 'HAPUS': tombol tetap disabled", page.is_disabled("#btn-do"))
    page.fill("#confirm-input", "hapus semua")
    check("ketik lowercase: tombol tetap disabled", page.is_disabled("#btn-do"))

    # 4. Ketik persis -> enabled, klik -> hasil tampil
    page.fill("#confirm-input", "HAPUS SEMUA")
    check("ketik 'HAPUS SEMUA': tombol aktif", page.is_enabled("#btn-do"))
    page.click("#btn-do")
    page.wait_for_selector("#result:not(.hidden)", timeout=10000)
    check("hasil 'Data sudah dihapus' tampil",
          "Data sudah dihapus" in page.inner_text("#result"))
    check("hasil menyebut 2 barang terhapus",
          "2 barang" in page.inner_text("#result-text"), page.inner_text("#result-text")[:200])

    b.close()

print("UI HASIL: %d FAIL" % len(fails))
sys.exit(1 if fails else 0)
