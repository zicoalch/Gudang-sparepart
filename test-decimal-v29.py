# UI test v29-desimal: stok pecahan tampil dengan titik ("6.5"), bulat tanpa desimal ("6").
# Data: server 3132 sudah diimpor file master (FD006607 stok 6.5 -> diambil 0.5 = 6;
# FD014130 stok 498.5; FD014289 16.7 -> SO 16.2). argv: BASE, admin_cookie.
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

    def search_row(q):
        page.fill("#inv-search", q)
        page.wait_for_timeout(800)
        rows = page.query_selector_all("#inv-list .row")
        return rows[0].inner_text() if rows else ""

    # KABEL H07VK 1 X 6 MM GNYE 498.5 MTR tampil "498.5" (titik), bukan "498,5"
    t = search_row("KABEL H07VK 1 X 6 MM")
    check("daftar: 498.5 tampil dengan titik", "498.5" in t, t[:200])
    check("daftar: tidak ada koma desimal 498,5", "498,5" not in t, t[:200])

    # SELANG NILON 2 sudah diambil 0.5 -> stok 6 tampil "6" (tanpa .0)
    t = search_row("SELANG NILON 2")
    check("daftar: stok 6 tampil bulat", "6" in t and "6.0" not in t and "6,0" not in t, t[:200])

    # detail KABEL menampilkan 498.5
    page.fill("#inv-search", "KABEL H07VK 1 X 6 MM")
    page.wait_for_timeout(800)
    page.click("#inv-list .row >> nth=0")
    page.wait_for_selector("#detail-content .kv", timeout=10000)
    d = page.inner_text("#detail-content")
    check("detail: stok 498.5 tampil", "498.5" in d, d[:400])
    page.click("#btn-back-detail")
    page.wait_for_timeout(400)

    # detail OLI MEDITRAN (SO 16.2) tampil "16.2"
    page.fill("#inv-search", "MEDITRAN SAE 10")
    page.wait_for_timeout(800)
    page.click("#inv-list .row >> nth=0")
    page.wait_for_selector("#detail-content .kv", timeout=10000)
    d = page.inner_text("#detail-content")
    check("detail: stok SO 16.2 tampil", "16.2" in d, d[:400])
    page.click("#btn-back-detail")
    page.wait_for_timeout(400)
    page.fill("#inv-search", "")
    page.wait_for_timeout(500)

    # input jumlah menerima desimal (step=any) — cek atribut langsung (tanpa perlu terlihat)
    check("input #take-qty step=any",
          page.evaluate("() => { const el = document.querySelector('#take-qty'); return el ? el.getAttribute('step') : null; }") == "any")
    page.click("#topnav button[data-view='inventory']")
    page.wait_for_selector("#inv-search", timeout=10000)
    check("input #add-stock step=any",
          page.evaluate("() => { const el = document.querySelector('#add-stock'); return el ? el.getAttribute('step') : null; }") == "any")
    check("input #so-counted step=any",
          page.evaluate("() => { const el = document.querySelector('#so-counted'); return el ? el.getAttribute('step') : null; }") == "any")

    b.close()

print("\n%d FAIL" % len(fails) if fails else "\nSEMUA LOLOS")
sys.exit(1 if fails else 0)
