/**
 * MH 記帳本：整理「明細」分頁，並讓它以後不再長出空白列。
 *
 * 為什麼需要：勾選框欄位（G 欄）的空白列也算「有資料」，所以每存一次帳，
 * 新的帳都會寫到分頁最底下，並多出大約 200 列空白。放著不管，App 會越開越慢。
 *
 * 安裝：Apps Script 左側 ＋ → 指令碼，檔名打 Tidy，貼上這整份，儲存。
 * 使用：上方函式選 tidyLedger → 執行一次。會先把「明細」複製成備份分頁再整理。
 *       可以重複執行；執行時兩人先不要記帳。
 */

var TIDY_SPARE_ROWS = 6000; // 預留的空白列（依目前用量大約可以用三年以上）

function tidyLedger() {
  var result = withLock_(function () {
    var ss = ss_();
    var sh = txSheet_();
    var n = HEAD.length;
    var before = sh.getMaxRows();
    var last = sh.getLastRow();
    var rows = last < 2 ? [] : sh.getRange(2, 1, last - 1, n).getValues().filter(tidyHasData_);
    if (!rows.length) throw new Error('「明細」沒有讀到任何帳，為了安全先不整理');
    var sumBefore = tidySum_(rows);

    // 1. 備份
    var stamp = Utilities.formatDate(new Date(), tz_(), 'yyyyMMdd-HHmmss');
    var backupName = '明細備份 ' + stamp;
    sh.copyTo(ss).setName(backupName);

    // 2. 依日期排好（同一天維持原本順序），從第 2 列開始連續寫回
    rows = rows.map(function (r, i) { return { r: r, i: i, d: toISO_(r[0]) }; })
      .sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : a.i - b.i; })
      .map(function (x) { return x.r; });
    var need = 1 + rows.length;
    sh.getRange(2, 1, rows.length, n).setValues(rows);
    if (before > need) {
      var rest = sh.getRange(need + 1, 1, before - need, n);
      rest.clearContent();
      sh.getRange(need + 1, COL.settled, before - need, 1).clearDataValidations();
    }

    // 3. 空白列留固定數量
    var target = need + TIDY_SPARE_ROWS;
    if (before > target) sh.deleteRows(target + 1, before - target);
    SpreadsheetApp.flush();

    // 4. 核對筆數和總金額
    var after = sh.getRange(2, 1, rows.length, n).getValues().filter(tidyHasData_);
    if (after.length !== rows.length || tidySum_(after) !== sumBefore || sh.getLastRow() !== need) {
      throw new Error('整理後的筆數或金額對不上，請不要再記帳，原本的資料在「' + backupName + '」');
    }
    return { count: rows.length, sum: sumBefore, before: before, after: sh.getMaxRows(), backup: backupName };
  });
  Logger.log('整理完成：' + result.count + ' 筆、合計 ' + result.sum + ' 元，整理前後相同。分頁從 ' +
    result.before + ' 列變成 ' + result.after + ' 列。備份在「' + result.backup + '」，確認沒問題後可以刪掉。');
  return result;
}

/** 讓有帳的列都有鐵盒勾選框（空白列不放）。Api.gs 每次新增後會呼叫。 */
function tidyCheckboxes_(count) {
  var sh = txSheet_();
  var last = sh.getLastRow();
  if (last < 2 || !count) return;
  var first = Math.max(2, last - count + 1);
  sh.getRange(first, COL.settled, last - first + 1, 1)
    .setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
}

function tidyHasData_(r) {
  return r.slice(0, 6).some(function (v) { return v !== '' && v !== null; });
}

function tidySum_(rows) {
  return rows.reduce(function (s, r) { return s + (Number(r[2]) || 0); }, 0);
}
