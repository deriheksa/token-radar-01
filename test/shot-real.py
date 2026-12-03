"""Screenshot + smoke test for the REAL board (adapted from test/shot.py).

Differences from shot.py: the page is out/dashboard/index.html (the built output, which
loads ../data.js), the search is 'Lending' (like the kit's 3-filtered.png), and the shots are
viewport shots at 1440x900, not full-page: the gate caps each screenshot at 512 KiB with the
long side at most 1440 and the short side at least 800, and a full page of 213 rows breaks
both. Output goes to qa-shots/ for review; the three submitted shots are copied to
screenshots/ by hand after the comparison.
"""
import sys
from playwright.sync_api import sync_playwright

ROOT = '/home/hatch/workspace/makefun/token-radar/token-radar'
U = f'file://{ROOT}/out/dashboard/index.html'
OUT = f'{ROOT}/qa-shots'
import os
os.makedirs(OUT, exist_ok=True)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    errs = []
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('requestfailed', lambda r: errs.append('reqfail ' + r.url))
    pg.goto(U)
    pg.wait_for_timeout(400)
    print('chips', pg.eval_on_selector_all('.chip', 'e=>e.map(x=>(x.className.includes("f")?"FAIL ":"ok ")+x.textContent)'))
    print('kpi', pg.inner_text('#kpi')[:200].replace('\n', ' | '))
    pg.screenshot(path=f'{OUT}/board-dark.png')
    # filtered: the kit's reference is a search for "Lending"
    pg.fill('#q', 'Lending')
    pg.wait_for_timeout(200)
    print('lending rows shown:', pg.inner_text('#tbl').split('\n')[0][:80])
    pg.screenshot(path=f'{OUT}/filtered.png')
    pg.fill('#q', '')
    # verdict filter, like shot.py
    pg.click('[data-set="v"][data-val="FARM"]')
    pg.click('[data-set="D"][data-val="25000"]')
    pg.wait_for_timeout(200)
    pg.screenshot(path=f'{OUT}/filtered-farm.png')
    pg.click('#reset')
    # basket + compare (QA only)
    pg.click('[data-tab="tokens"]')
    pg.click('[data-tab="all"]')
    pg.select_option('#grp', 'wrapped')
    pg.click('[data-tab="notoken"]')
    pg.fill('#q', '')
    pg.check('[data-s]:nth-of-type(1) >> nth=0')
    pg.check('[data-s] >> nth=1')
    print('basket', pg.inner_text('.hl')[:120])
    pg.click('#cmp')
    pg.wait_for_timeout(200)
    pg.screenshot(path=f'{OUT}/compare.png')
    # detail: the top-ranked row
    slug = pg.evaluate('RADAR.rows[0].slug')
    print('top slug:', slug, '|', pg.evaluate('RADAR.rows[0].name'))
    pg.goto(U + '#/p/' + slug)
    pg.wait_for_timeout(200)
    pg.screenshot(path=f'{OUT}/detail-dark.png')
    # audit: re-run the whole term selection in the browser
    pg.goto(U + '#/audit')
    pg.wait_for_timeout(200)
    pg.click('#full')
    try:
        pg.wait_for_function("document.getElementById('fullout').textContent.includes('reproduced')||document.getElementById('fullout').textContent.includes('differences')", timeout=120000)
        print('full:', pg.inner_text('#fullout'))
    except Exception as e:
        print('full refit timed out:', e)
    pg.screenshot(path=f'{OUT}/audit-dark.png')
    # light theme
    pg.click('#theme')
    pg.goto(U)
    pg.wait_for_timeout(200)
    pg.screenshot(path=f'{OUT}/board-light.png')
    pg.goto(U + '#/p/' + slug)
    pg.wait_for_timeout(200)
    pg.screenshot(path=f'{OUT}/detail-light.png')
    pg.goto(U + '#/audit')
    pg.wait_for_timeout(200)
    print('contrast fails (light):', pg.eval_on_selector_all('td.no', 'e=>e.length'))
    m = b.new_page(viewport={'width': 380, 'height': 800})
    m.goto(U)
    pg.wait_for_timeout(200)
    print('mobile overflow', m.evaluate('document.documentElement.scrollWidth>innerWidth'))
    print('errors', errs)
    b.close()
