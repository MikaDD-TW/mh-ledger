// node tests/e2e.js [截圖資料夾]
// 用 Playwright（Chromium，iPhone 尺寸）對假的 Apps Script 跑完整流程。
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { chromium, devices } = require('playwright');
const { start } = require('./server');
const { fakeEntries } = require('./gas-sim');

const SHOTS = process.argv[2] || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, '0');
const md = (iso) => Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8, 10));

async function waitFor(fn, what, ms = 8000) {
  const t0 = Date.now();
  for (;;) {
    let v; try { v = await fn(); } catch (e) { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('等太久：' + what);
    await sleep(100);
  }
}

(async () => {
  const srv = await start();
  const { sim, state } = srv;
  const today = sim.run("Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd')");
  const cur = today.slice(0, 7), dayNo = Number(today.slice(8, 10));
  const prev = dayNo && (Number(cur.slice(5, 7)) === 1 ? (Number(cur.slice(0, 4)) - 1) + '-12' : cur.slice(0, 5) + pad(Number(cur.slice(5, 7)) - 1));
  sim.api('add', { entries: fakeEntries(today) });
  // 每天都有記帳的樣子：這個月 4 號到昨天，每天 3 筆
  const bulk = [];
  for (let d = 4; d < dayNo; d++) {
    for (let i = 0; i < 3; i++) {
      bulk.push({ id: 'bulk' + d + '-' + i, date: cur + '-' + pad(d), desc: ['測試早點', '測試午飯', '測試晚飯'][i], amt: 60 + d * 5 + i * 40,
        pay: i === 1 ? '刷卡' : '現金', cat: '伙食', who: i === 1 ? '' : (d % 2 ? 'M' : 'H'), settled: d % 3 === 0, by: 'M' });
    }
  }
  if (bulk.length) sim.api('add', { entries: bulk });
  const link = (k = sim.key, me = 'M') => srv.webUrl + '?me=' + me + '&k=' + k + '&u=' + encodeURIComponent(srv.execUrl);
  const row = (desc) => sim.rows().find((r) => r[1] === desc);
  const unsettled = () => sim.api('load').data.entries.filter((e) => !e.settled).length;

  const browser = await chromium.launch();
  const phone = devices['iPhone 13'];
  const errors = [];
  const watch = (page, name) => {
    page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push(name + ' console: ' + m.text()); });
  };
  // 外部字型在測試環境連不到，直接擋掉，免得拖慢
  const noFonts = (ctx) => ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const noScrollX = async (p, n) => {
    const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(over <= 0, n + ' 有水平捲動 ' + over);
  };

  // ---------- 1. 用連結打開：只有今天展開 ----------
  const ctx = await browser.newContext({ ...phone, colorScheme: 'light' });
  await noFonts(ctx);
  // 測試用的假「分享」：記下要分享的文字
  await ctx.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'share', { configurable: true, value: (d) => { window.__shared = d.text; return Promise.resolve(); } });
  });
  const page = await ctx.newPage(); watch(page, 'main');
  await page.goto(link());
  await page.locator('#list .day').first().waitFor();
  assert.ok(await page.locator('#installTip').isVisible(), 'iPhone Safari 要顯示加入主畫面提示');
  assert.ok(await page.locator('#tabbar').isVisible(), '手機要有下方分頁');
  assert.ok(!(await page.locator('#sumCard').isVisible()), '記帳分頁不顯示本月');
  assert.strictEqual(await page.locator('#tinBadge').textContent(), String(Math.min(unsettled(), 99)) + (unsettled() > 99 ? '+' : ''));
  const openDays = await page.locator('#list .day.open').evaluateAll((els) => els.map((e) => e.dataset.d));
  assert.ok(openDays.every((d) => d === today), '一開始只展開今天：' + openDays);
  // 常用項目只有一排，金額、付款、分類不用捲動就看得到
  const tops = await page.locator('#picks .pick').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  assert.ok(tops.length >= 6 && new Set(tops).size === 1, '常用項目要排成一排：' + tops);
  assert.ok(await page.locator('#picks').evaluate((e) => e.scrollWidth > e.clientWidth), '常用項目要能左右滑');
  const barTop = (await page.locator('#tabbar').boundingBox()).y;
  for (const id of ['#amt', '#paySeg', '#catSeg']) {
    const b = await page.locator(id).boundingBox();
    assert.ok(b.y + b.height <= barTop, id + ' 被下方分頁擋住：' + JSON.stringify(b) + ' / ' + barTop);
  }
  await page.locator('#picks').evaluate((e) => { e.scrollLeft = 120; });
  await page.click('#paySeg button[data-v="刷卡"]');
  assert.ok(await page.locator('#picks').evaluate((e) => e.scrollLeft) > 60, '切換付款後常用項目不該跳回最左邊');
  await page.click('#paySeg button[data-v="現金"]');
  await page.locator('#picks').evaluate((e) => { e.scrollLeft = 0; });
  await page.screenshot({ path: path.join(SHOTS, 'phone-add.png') });
  await page.locator('#listSec').scrollIntoViewIfNeeded();
  await page.evaluate(() => document.getElementById('listSec').scrollIntoView());
  await page.screenshot({ path: path.join(SHOTS, 'phone-list-collapsed.png') });

  // 全部展開 / 全部收合
  await page.click('#expandAll');
  await page.locator('#list .entry', { hasText: '測試量販' }).waitFor();
  assert.strictEqual(await page.locator('#expandAll').textContent(), '全部收合');
  await page.click('#expandAll');
  assert.strictEqual(await page.locator('#list .entry').count(), 0, '全部收合後不該有明細');
  assert.ok(await page.locator('#list .day').count() >= 1);
  await page.evaluate(() => window.scrollTo(0, 0));

  // ---------- 2. 記一筆：那天會自動展開 ----------
  await page.fill('#desc', '測試 便當');
  await page.fill('#amt', '120');
  await page.click('#catSeg button[data-v="伙食"]');
  await page.click('#submitBtn');
  await page.locator('#toast', { hasText: '已加入：測試便當' }).waitFor();
  await page.locator(`#list .day.open[data-d="${today}"] .entry`, { hasText: '測試便當' }).waitFor();
  await waitFor(() => row('測試便當'), '新增寫進試算表');
  const r1 = row('測試便當');
  assert.deepStrictEqual([r1[2], r1[3], r1[4], r1[5], r1[7]], [120, '現金', '伙食', 'M', 'M']);
  await page.screenshot({ path: path.join(SHOTS, 'phone-added.png') });

  // ---------- 3. 修改 ----------
  await page.locator('.entry', { hasText: '測試便當' }).locator('.entry-main').click();
  assert.ok(await page.locator('#editFlag').isVisible());
  await page.fill('#amt', '130');
  await page.click('#submitBtn');
  await waitFor(() => row('測試便當') && row('測試便當')[2] === 130, '修改寫進試算表');

  // ---------- 4. 刪除再復原 ----------
  await page.locator('.entry', { hasText: '測試便當' }).locator('.del').click();
  await page.locator('#toastUndo').waitFor();
  await waitFor(() => !row('測試便當'), '刪除寫進試算表');
  await page.click('#toastUndo');
  await waitFor(() => row('測試便當'), '復原寫回試算表');
  await page.locator('.entry', { hasText: '測試便當' }).locator('.pill.sync').waitFor({ state: 'detached' });

  // ---------- 5. 鐵盒單筆結清 ----------
  await page.click('#expandAll');
  await page.locator('.entry', { hasText: '測試咖啡' }).locator('.tin').click();
  await waitFor(() => row('測試咖啡')[6] === true, '結清寫進試算表');

  // ---------- 5a. 點日期收合 / 展開 ----------
  const todayDay = page.locator(`#list .day[data-d="${today}"]`);
  await todayDay.locator('.day-tog').click();
  assert.strictEqual(await todayDay.locator('.entry').count(), 0);
  assert.match(await todayDay.locator('.day-tog').textContent(), /筆/);
  assert.strictEqual(await todayDay.locator('.day-tog').getAttribute('aria-expanded'), 'false');
  await todayDay.locator('.day-tog').click();
  await todayDay.locator('.entry', { hasText: '測試便當' }).waitFor();

  // ---------- 5b. 明細直接換月份 ----------
  await page.click('#lPrev');
  assert.strictEqual(await page.locator('#lTitle').textContent(), Number(prev.slice(5, 7)) + ' 月明細');
  assert.strictEqual(await page.locator('#list .day').count(), 4);
  assert.strictEqual(await page.locator('#list .entry').count(), 0, '其他月份預設全部收合');
  await page.locator(`#list .day[data-d="${prev}-12"] .day-tog`).click();
  await page.locator('#list .entry', { hasText: '測試加油' }).waitFor();
  await page.click('#lNext');
  assert.strictEqual(await page.locator('#lTitle').textContent(), Number(cur.slice(5, 7)) + ' 月明細');

  // ---------- 5c. 傳到 LINE ----------
  const expText = () => page.locator('#expText').inputValue();
  await page.click('#expOpen');
  await page.locator('#expBack').waitFor();
  assert.strictEqual(await page.locator('#expRange button[aria-pressed="true"]').getAttribute('data-v'), 'today');
  const todayText = await expText();
  assert.ok(todayText.startsWith(md(today) + '\n'), todayText);
  assert.ok(todayText.split('\n').includes('測試便當 130 現金 伙食 M'), todayText);
  await noScrollX(page, 'export sheet');
  await page.screenshot({ path: path.join(SHOTS, 'phone-export.png') });

  await page.click('#expRange button[data-v="month"]');
  const monthText = await expText();
  assert.ok(monthText.split('\n').includes('測試量販 4000 現金 伙食 H'));
  assert.ok(monthText.split('\n').includes('測試午餐 600 刷卡 伙食'), '刷卡的帳後面不帶人');
  assert.ok(!monthText.includes('測試加油'), '不含上個月');
  assert.ok(monthText.startsWith(md(cur + '-01') + '\n'), '日期由舊到新');
  // 匯出的文字要能原封不動貼回「從 LINE 文字匯入」
  const back = sim.api('parse', { text: monthText, today });
  assert.strictEqual(back.ok, true);
  assert.deepStrictEqual(back.data.errors, []);
  const inMonth = sim.api('load').data.entries.filter((e) => e.date.slice(0, 7) === cur);
  assert.strictEqual(back.data.entries.length, inMonth.length);
  assert.strictEqual(back.data.entries.reduce((a, e) => a + e.amt, 0), inMonth.reduce((a, e) => a + e.amt, 0));
  assert.match(await page.locator('#expInfo').textContent(), new RegExp(inMonth.length + ' 筆'));

  await page.check('#expTotal');
  assert.match(await expText(), /\n\n合計 [\d,]+（\d+ 筆）$/);
  await page.uncheck('#expTotal');

  await page.click('#expRange button[data-v="open"]');
  const openText = await expText();
  assert.ok(openText.includes('測試電影 500 現金 休閒 H'), '未結清不分月份');
  assert.ok(!openText.includes('測試晚餐'), '已結清的不在裡面');
  assert.ok(openText.startsWith(md(prev + '-20') + '\n'));

  await page.click('#expRange button[data-v="custom"]');
  assert.ok(await page.locator('#expCustom').isVisible());
  await page.fill('#expFrom', prev + '-01');
  await page.fill('#expTo', prev + '-15');
  const customText = await expText();
  assert.ok(customText.includes('測試加油 1000 刷卡 交通') && !customText.includes('測試電影'), customText);

  await page.click('#expRange button[data-v="today"]');
  await page.click('#expShare');
  await page.locator('#expBack').waitFor({ state: 'hidden' });
  assert.strictEqual(await page.evaluate(() => window.__shared), todayText);

  // 某一天旁邊的分享鈕：直接傳那一天
  await page.evaluate(() => { window.__shared = ''; });
  await page.locator(`#list .day[data-d="${today}"] .day-share`).click();
  assert.strictEqual(await page.evaluate(() => window.__shared), todayText);
  await page.evaluate(() => window.scrollTo(0, 0));

  // ---------- 6. 分頁 ----------
  for (const t of ['month', 'tin', 'more']) {
    await page.click(`#tabbar button[data-t="${t}"]`);
    await sleep(150);
    await page.screenshot({ path: path.join(SHOTS, 'phone-' + t + '.png') });
  }
  await page.click('#tabbar button[data-t="month"]');
  assert.ok(await page.locator('#sumCard').isVisible());
  assert.ok(!(await page.locator('#entry').isVisible()));
  await page.click('#tabbar button[data-t="tin"]');
  await page.click('#expOpenTin');
  assert.strictEqual(await page.locator('#expRange button[aria-pressed="true"]').getAttribute('data-v'), 'open');
  await page.click('#expClose');
  await page.locator('#expBack').waitFor({ state: 'hidden' });
  await page.click('#tabbar button[data-t="more"]');
  assert.match(await page.locator('#mConn').textContent(), /已連線/);
  assert.ok(await page.locator('#expOpenMore').isVisible());
  await page.click('#tabbar button[data-t="add"]');

  // ---------- 7. 斷線時記帳，恢復後自動補送 ----------
  state.fail = true;
  await page.fill('#desc', '晚餐');
  await page.fill('#amt', '200');
  await page.click('#catSeg button[data-v="伙食"]');
  await page.click('#submitBtn');
  await todayDay.locator('.entry', { hasText: /^晚餐/ }).locator('.pill.sync', { hasText: '未同步' }).waitFor();
  await page.locator('#banner', { hasText: '還沒存進試算表' }).waitFor();
  assert.ok(!row('晚餐'));
  await page.screenshot({ path: path.join(SHOTS, 'phone-offline-queue.png') });
  state.fail = false;
  await page.click('#bannerBtn');
  await waitFor(() => row('晚餐'), '補送寫進試算表');
  await todayDay.locator('.entry', { hasText: /^晚餐/ }).locator('.pill.sync').waitFor({ state: 'detached' });

  // ---------- 8. 不帶連結重開（像主畫面 App）：先秀快取，再更新 ----------
  sim.api('add', { entries: [{ id: 'fromH', date: today, desc: 'H記的早餐', amt: 80, pay: '現金', cat: '伙食', who: 'H', by: 'H' }] });
  state.delay = 2500;
  await page.goto(srv.webUrl);
  await page.locator('#list .entry', { hasText: '測試便當' }).waitFor({ timeout: 1500 }); // 快取，不用等試算表
  assert.ok(!(await page.locator('#list .entry', { hasText: 'H記的早餐' }).count()), '這時還是快取');
  await page.locator('#list .entry', { hasText: 'H記的早餐' }).waitFor({ timeout: 6000 });
  state.delay = 0;

  // ---------- 9. 完全離線重開：service worker 給畫面，頁面給快取 ----------
  await waitFor(() => page.evaluate(() => navigator.serviceWorker.controller !== null), 'service worker 接管');
  await ctx.setOffline(true);
  await page.reload();
  await page.locator('#list .entry', { hasText: '測試便當' }).waitFor({ timeout: 3000 });
  await page.locator('#banner', { hasText: '連不上試算表，先顯示' }).waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-offline-open.png') });
  await ctx.setOffline(false);
  await page.click('#bannerBtn');
  await page.locator('#banner').waitFor({ state: 'hidden' });

  // ---------- 9a. 回到最上面 ----------
  assert.ok(!(await page.locator('#toTop').isVisible()));
  await page.click('#expandAll');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  if (await page.evaluate(() => window.scrollY) >= 500) {
    await page.locator('#toTop').waitFor();
    await page.screenshot({ path: path.join(SHOTS, 'phone-bottom.png') });
    await page.click('#toTop');
    await waitFor(() => page.evaluate(() => window.scrollY < 5), '捲回最上面');
    await page.locator('#toTop').waitFor({ state: 'hidden' });
  }

  // ---------- 9b. 發佈新版：出現「有新版本」，按更新就換 ----------
  assert.ok(!(await page.locator('#updTip').isVisible()));
  state.stamp = 'next-version';
  await page.reload();
  // server 把記號加在 </html> 後面的註解裡
  const hasStamp = () => page.evaluate(() => [...document.childNodes].some((n) => n.nodeType === 8 && n.data.includes('next-version')));
  assert.ok(!(await hasStamp()), '這次還是快取裡的舊版');
  await page.locator('#updTip').waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-update.png') });
  await Promise.all([page.waitForNavigation(), page.click('#updGo')]);
  await page.locator('#list .day').first().waitFor();
  assert.ok(await hasStamp(), '按更新後是新版');
  await sleep(600);
  assert.ok(!(await page.locator('#updTip').isVisible()), '已經是新版就不再提示');
  state.stamp = '';

  // ---------- 10. 手機開深色模式：App 還是柔和的淺色 ----------
  const dctx = await browser.newContext({ ...phone, colorScheme: 'dark' });
  await noFonts(dctx);
  const dp = await dctx.newPage(); watch(dp, 'dark');
  await dp.goto(link(sim.key, 'H'));
  await dp.locator('#list .day').first().waitFor();
  assert.strictEqual(await dp.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(231, 229, 223)', '深色模式也要維持淺色底');
  await dp.evaluate(() => document.getElementById('listSec').scrollIntoView());
  await dp.screenshot({ path: path.join(SHOTS, 'phone-dark.png') });
  assert.strictEqual(await dp.locator('#whoSeg button[aria-pressed="true"]').getAttribute('data-v'), 'H');

  // ---------- 11. 通行碼錯 ----------
  const bctx = await browser.newContext(phone);
  await noFonts(bctx);
  const bp = await bctx.newPage(); watch(bp, 'badkey');
  await bp.goto(link('wrongkey'));
  await bp.locator('#badLink').waitFor();
  await bp.screenshot({ path: path.join(SHOTS, 'phone-badkey.png') });
  await bp.click('#badFix');
  assert.ok(await bp.locator('#setup').isVisible());

  // ---------- 12. 沒有連結：設定畫面，貼上連結 ----------
  const sctx = await browser.newContext(phone);
  await noFonts(sctx);
  const sp = await sctx.newPage(); watch(sp, 'setup');
  await sp.goto(srv.webUrl);
  assert.ok(await sp.locator('#setup').isVisible());
  assert.ok(!(await sp.locator('#tabbar').isVisible()));
  await sp.screenshot({ path: path.join(SHOTS, 'phone-setup.png') });
  await sp.fill('#setupIn', 'abc');
  await sp.click('#setupGo');
  assert.ok(await sp.locator('#setupErr').isVisible());
  await sp.fill('#setupIn', link());
  await sp.click('#setupGo');
  await sp.locator('#list .day').first().waitFor();

  // ---------- 13. 電腦版：沒有分享功能的瀏覽器改成複製 ----------
  const wctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  await noFonts(wctx);
  const wp = await wctx.newPage(); watch(wp, 'desktop');
  await wp.goto(link());
  await wp.locator('#list .day').first().waitFor();
  assert.ok(!(await wp.locator('#tabbar').isVisible()));
  assert.ok(await wp.locator('#sumCard').isVisible() && await wp.locator('#settleCard').isVisible() && await wp.locator('#moreCard').isVisible());
  await wp.screenshot({ path: path.join(SHOTS, 'desktop.png'), fullPage: true });
  await wp.click('#expOpenMore');
  await wp.click('#expRange button[data-v="today"]');
  assert.strictEqual(await wp.locator('#expShare').textContent(), '複製文字');
  const wText = await wp.locator('#expText').inputValue();
  assert.ok(wText.includes('H記的早餐 80 現金 伙食 H'));
  await wp.screenshot({ path: path.join(SHOTS, 'desktop-export.png') });
  await wp.click('#expShare');
  await wp.locator('#toast', { hasText: '已複製' }).waitFor();
  assert.strictEqual(await wp.evaluate(() => navigator.clipboard.readText()), wText);
  await wp.locator('#expBack').waitFor({ state: 'hidden' });

  // ---------- 14. 沒有水平捲動 ----------
  for (const [p, n] of [[page, 'main'], [dp, 'dark'], [sp, 'setup']]) await noScrollX(p, n);

  await browser.close();
  srv.close();
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  console.log('e2e passed; screenshots in ' + SHOTS);
})().catch((e) => { console.error(e); process.exit(1); });
