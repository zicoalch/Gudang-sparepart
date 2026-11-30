# UI test v29: highlight merah barang belum lengkap (Playwright, sync API).
# Data sudah di-seed via API (6 barang). argv: BASE, admin_cookie (gs_session=...).
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1]
TOKEN = sys.argv[2]
fails = []


def check(name, cond, extra=""):
    print(("  PASS  " if cond else "  FAIL  ") + name + ("" if cond else " — " + extra))
    if not cond:
        fails.append(name)


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844})
    ctx.add_cookies([{"name": "gs_session", "value": TOKEN, "domain": "localhost",
                      "path": "/", "httpOnly": True}])
    page = ctx.new_page()
    page.goto(BASE + "/")
    page.wait_for_selector("#topnav", timeout=10000)
    page.click("#topnav button[data-view='inventory']")
    page.wait_for_selector("#inv-list .row", timeout=10000)
    page.wait_for_timeout(500)

    rows = page.query_selector_all("#inv-list .row")
    check("daftar: 6 baris tampil", len(rows) == 6, f"got {len(rows)}")
    badged = page.query_selector_all("#inv-list .row.incomplete .badge.red")
    check("badge merah: tepat 4 barang belum lengkap", len(badged) == 4, f"got {len(badged)}")
    check("badge bertuliskan 'Belum lengkap'",
          all("Belum lengkap" in (el.inner_text() or "") for el in badged))
    names_red = [el.inner_text() for el in page.query_selector_all("#inv-list .row.incomplete .r-name")]
    check("yang merah: TANPA RAK, TANPA KATEGORI, TANPA KEDUANYA, DASH LITERAL",
          all(any(n in t for t in names_red) for n in
              ["TANPA RAK", "TANPA KATEGORI", "TANPA KEDUANYA", "DASH LITERAL"]),
          str(names_red))
    check("LENGKAP dan SHAF JOLLY DASH tidak merah",
          not any("LENGKAP" in t or "SHAF JOLLY DASH" in t for t in names_red), str(names_red))

    # chip filter
    check("chip 'Belum lengkap' terlihat", page.is_visible("#btn-inv-incomplete"))
    check("chip menampilkan jumlah 4", "4" in page.inner_text("#btn-inv-incomplete"),
          page.inner_text("#btn-inv-incomplete"))
    page.click("#btn-inv-incomplete")
    page.wait_for_timeout(600)
    rows = page.query_selector_all("#inv-list .row")
    check("filter aktif: hanya 4 baris", len(rows) == 4, f"got {len(rows)}")
    check("filter aktif: semua baris merah",
          len(page.query_selector_all("#inv-list .row.incomplete")) == 4)
    check("chip mendapat class active",
          "active" in (page.get_attribute("#btn-inv-incomplete", "class") or ""))
    page.click("#btn-inv-incomplete")
    page.wait_for_timeout(600)
    check("filter dimatikan: kembali 6 baris",
          len(page.query_selector_all("#inv-list .row")) == 6)

    # detail barang tanpa rak
    page.click("#inv-list .row.incomplete >> nth=0")
    page.wait_for_selector("#detail-content .kv", timeout=10000)
    detail = page.inner_text("#detail-content")
    check("detail: catatan merah tampil", "Data belum lengkap" in detail, detail[:300])
    check("detail: menyebut kolom yang kosong",
          ("No Rak belum diisi" in detail) or ("Kategori Mesin belum diisi" in detail), detail[:300])
    check("detail: dd yang kosong bertanda merah",
          page.query_selector_all("#detail-content dd.missing").__len__() >= 1)

    # detail barang lengkap: tanpa catatan
    page.click("#btn-back-detail")
    page.wait_for_selector("#inv-list .row", timeout=10000)
    page.wait_for_timeout(400)
    page.fill("#inv-search", "BARANG LENGKAP")
    page.wait_for_timeout(800)
    page.click("#inv-list .row >> nth=0")
    page.wait_for_selector("#detail-content .kv", timeout=10000)
    check("detail lengkap: tanpa catatan merah",
          "Data belum lengkap" not in page.inner_text("#detail-content"))
    page.click("#btn-back-detail")
    page.wait_for_timeout(400)
    page.fill("#inv-search", "")
    page.wait_for_timeout(800)

    # edit TANPA KEDUANYA -> isi rak + kategori -> merah hilang otomatis
    page.fill("#inv-search", "TANPA KEDUANYA")
    page.wait_for_timeout(800)
    page.click("#inv-list .row >> nth=0")
    page.wait_for_selector("#detail-content .kv", timeout=10000)
    check("detail TANPA KEDUANYA: catatan menyebut kedua kolom",
          "No Rak belum diisi" in page.inner_text("#detail-content")
          and "Kategori Mesin belum diisi" in page.inner_text("#detail-content"))
    page.click("#btn-edit-item")
    page.wait_for_selector("#add-rack", timeout=10000)
    page.fill("#add-rack", "E")
    page.fill("#add-shelf", "E.5")
    page.fill("#add-category", "UMUM")
    page.click("#btn-save-item")
    page.wait_for_selector("#inv-list .row", timeout=10000)
    page.wait_for_timeout(700)
    check("setelah edit: chip jumlah turun jadi 3",
          "3" in page.inner_text("#btn-inv-incomplete"), page.inner_text("#btn-inv-incomplete"))
    page.fill("#inv-search", "TANPA KEDUANYA")
    page.wait_for_timeout(800)
    row = page.query_selector("#inv-list .row")
    check("setelah edit: baris TANPA KEDUANYA tidak merah lagi",
          row is not None and "incomplete" not in (row.get_attribute("class") or ""))
    page.fill("#inv-search", "")
    page.wait_for_timeout(800)

    # regresi: pencarian + Ambil tetap jalan
    page.fill("#inv-search", "SHAF JOLLY")
    page.wait_for_timeout(800)
    check("regresi pencarian: 1 hasil",
          len(page.query_selector_all("#inv-list .row")) == 1)
    page.fill("#inv-search", "")
    page.wait_for_timeout(500)
    page.click("#topnav button[data-view='take']")
    page.wait_for_selector("#take-code", timeout=10000)
    page.fill("#take-code", "FD900001")
    page.wait_for_timeout(1000)
    check("regresi Ambil: lookup FD900001 menemukan barang",
          "BARANG LENGKAP" in page.inner_text("body"))

    b.close()

print("\n%d FAIL" % len(fails) if fails else "\nSEMUA LOLOS")
sys.exit(1 if fails else 0)
