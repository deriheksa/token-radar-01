import sys
from playwright.sync_api import sync_playwright
U='file:///home/claude/token-radar/dashboard/index.html'
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(viewport={'width':1360,'height':1000}); errs=[]
    pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None); pg.on('pageerror',lambda e: errs.append(str(e))); pg.on('requestfailed',lambda r: errs.append('reqfail '+r.url))
    pg.goto(U); pg.wait_for_timeout(400)
    print('chips',pg.eval_on_selector_all('.chip','e=>e.map(x=>(x.className.includes("f")?"FAIL ":"ok ")+x.textContent)'))
    pg.screenshot(path='screenshots/board-dark.png',full_page=True)
    pg.click('[data-set="v"][data-val="FARM"]'); pg.click('[data-set="D"][data-val="25000"]'); pg.screenshot(path='screenshots/filtered.png')
    pg.click('#reset'); pg.fill('#q','synth 1'); pg.click('[data-tab="tokens"]'); pg.click('[data-tab="all"]'); pg.select_option('#grp','wrapped')
    pg.click('[data-tab="notoken"]'); pg.fill('#q','')
    pg.check('[data-s]:nth-of-type(1) >> nth=0'); pg.check('[data-s] >> nth=1'); print('basket', pg.inner_text('.hl')[:120])
    pg.click('#cmp'); pg.screenshot(path='screenshots/compare.png')
    slug=pg.evaluate('RADAR.rows[0].slug'); pg.goto(U+'#/p/'+slug); pg.wait_for_timeout(200); pg.screenshot(path='screenshots/detail-dark.png',full_page=True)
    pg.click('td.cell >> nth=3'); 
    pg.goto(U+'#/audit'); pg.wait_for_timeout(200); pg.click('#full'); pg.wait_for_function("document.getElementById('fullout').textContent.includes('reproduced')||document.getElementById('fullout').textContent.includes('differences')",timeout=120000); print('full:',pg.inner_text('#fullout'))
    pg.screenshot(path='screenshots/audit-dark.png',full_page=True)
    pg.click('#theme'); pg.goto(U); pg.wait_for_timeout(200); pg.screenshot(path='screenshots/board-light.png',full_page=True)
    pg.goto(U+'#/p/'+slug); pg.screenshot(path='screenshots/detail-light.png',full_page=True)
    pg.goto(U+'#/audit'); print('contrast fails (light):',pg.eval_on_selector_all('td.no','e=>e.length'))
    m=b.new_page(viewport={'width':380,'height':800}); m.goto(U); print('mobile overflow',m.evaluate('document.documentElement.scrollWidth>innerWidth'))
    print('errors',errs); b.close()
