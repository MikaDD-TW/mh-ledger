// node tests/tidy.test.js — 重現「每存一次多 200 列」，並驗證 tidyLedger 修好它
const assert = require('assert');
const { createSim } = require('./gas-sim');
const sim = createSim();
const sh = sim.run("__ss.getSheetByName('明細')");
const mk = (id, date, amt, settled) => ({ id, date, desc: '測試' + id, amt, pay: '現金', cat: '伙食', who: 'M', settled: !!settled, by: 'M' });
const add = (...e) => { const r = sim.api('add', { entries: e }); assert.strictEqual(r.ok, true, JSON.stringify(r)); };
add(mk('a', '2026-12-03', 100, true)); add(mk('b', '2026-12-01', 50)); add(mk('c', '2026-12-03', 70), mk('d', '2026-12-31', 30));
for (let i = 0; i < 35; i++) add(mk('x' + i, '2026-12-10', 1, i % 2));
const bloated = sh.getMaxRows();
assert.ok(bloated > 7000, 'bug reproduced, rows=' + bloated);
const before = sim.api('load').data.entries;
const r = sim.run('tidyLedger()');
console.log('before/after rows', r.before, r.after, 'count', r.count, 'sum', r.sum);
assert.strictEqual(r.count, 39); assert.strictEqual(r.sum, 285);
const byId = (l) => Object.fromEntries(l.map((e) => [e.id, JSON.stringify(e)]));
assert.deepStrictEqual(byId(sim.api('load').data.entries), byId(before));
assert.strictEqual(sim.rows().slice(0, 3).map((x) => x[9]).join(), 'b,a,c');
const m = sh.getMaxRows();
for (let i = 0; i < 30; i++) add(mk('n' + i, '2027-01-0' + (1 + i % 9), 10));
assert.strictEqual(sh.getMaxRows(), m, 'no growth after tidy');
assert.strictEqual(sh.getLastRow(), 1 + 39 + 30);
assert.ok(sh.checks.has('70,7') && !sh.checks.has('71,7'));
assert.strictEqual(sim.api('settle', { ids: ['n3'], value: true }).ok, true);
assert.strictEqual(sim.api('remove', { id: 'n4' }).ok, true);
assert.strictEqual(sim.api('load').data.entries.length, 68);
assert.strictEqual(sim.run('tidyLedger()').count, 68); // 可重複執行
assert.ok(sim.run("__ss.getSheets().filter(function(s){return s.getName().indexOf('明細備份')===0}).length") >= 1);
console.log('tidy tests passed');
