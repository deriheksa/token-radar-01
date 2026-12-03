"""Re-shoot the board + filtered shots framed on the ranked table.

The board puts its evidence (KPI cards, accounting bar, chips, term tables) above the table,
so a top-of-page shot shows no ranked row at all. The kit's reference board shows the table.
The header is sticky, so scrolling to the search box keeps the page title visible while the
ranked table fills the shot. These two are the submitted 1-board.png and 3-filtered.png.
"""
from playwright.sync_api import sync_playwright

ROOT = '/home/hatch/workspace/makefun/token-radar/token-radar'
U = f'file://{ROOT}/out/dashboard/index.html'
OUT = f'{ROOT}/qa-shots'

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    errs = []
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(U)
    pg.wait_for_timeout(400)
    # board: scroll the search box to the top so the ranked table fills the shot
    pg.evaluate("document.querySelector('#q').scrollIntoView({block:'start'})")
    pg.wait_for_timeout(200)
    pg.screenshot(path=f'{OUT}/board-table.png')
    print('board rows text:', pg.evaluate("() => document.querySelector('#tbl').textContent.slice(0,100)"))
    # filtered: search Lending, then frame the same way
    pg.evaluate("document.querySelector('#q').scrollIntoView({block:'start'})")
    pg.fill('#q', 'Lending')
    pg.wait_for_timeout(200)
    pg.evaluate("document.querySelector('#q').scrollIntoView({block:'start'})")
    pg.wait_for_timeout(200)
    pg.screenshot(path=f'{OUT}/filtered-table.png')
    print('filtered rows text:', pg.evaluate("() => document.querySelector('#tbl').textContent.slice(0,100)"))
    print('errors', errs)
    b.close()
